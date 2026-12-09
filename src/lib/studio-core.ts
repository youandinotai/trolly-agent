/**
 * Studio core orchestration for the in-house generation studio.
 *
 * `createStudio` wires the five rail modules into one local-only generation
 * path, in this order: prompt gates run first (a bypass or age-ambiguous
 * prompt is refused before the engine is touched), the vault must be
 * unlocked, the negative prompt is assembled from the locked mandatory list
 * plus user negatives, the engine adapter renders, every image goes past the
 * fail-closed judge, a blocked image is quarantined and never returned, and
 * exactly one hash-chained ledger entry records each render that reached the
 * engine.
 *
 * Generation is serialized by a per-process lock with the same shape as the
 * her-mes server.py GENERATION_LOCK: one process, one GPU, one judge — a
 * render holds the lock for its whole lifetime (generation and judging), and
 * the next caller waits instead of colliding. The prompt gates stay outside
 * the lock so a refused prompt never queues behind a long render.
 *
 * Flag numbering continues the shared-store FLAG-xxxx sequence: the number
 * is derived from the ledger itself (one past the count of flag-numbered
 * entries already in the chain), so the counter is monotonic, can never
 * drift from the ledger, and resumes the same sequence when a persisted
 * chain is reloaded. One render records one flag: the adapter yields a
 * single image, and images beyond the first blocked one in a batch are
 * quarantined under the render's flag. The prompt text is never stored —
 * only its SHA-256.
 */

import { gatePrompt } from './studio-gates.ts';
import { lockedNegative } from './safety-gate.ts';
import { createVault } from './studio-vault.ts';
import { sha256 } from './studio-ledger.ts';
import type {
  RenderJudgeVerdict,
  RenderLedgerEntry,
  RenderLedgerRecord,
  StudioLane,
  StudioLedger,
} from './studio-ledger.ts';
import type { EngineAdapter, EngineRequest } from './engine-adapter.ts';
import type { StudioJudge } from './studio-judge.ts';
import type { StudioVault } from './studio-vault.ts';

/** Vault idle relock wired per the design: 2 minutes. */
export const STUDIO_VAULT_IDLE_MS = 120000;

/**
 * Build the vault the studio expects, with the design's 2-minute idle
 * relock. The clock stays injectable so tests can drive the timer.
 */
export function createStudioVault(opts: { now?: () => number } = {}): StudioVault {
  return createVault({ idleMs: STUDIO_VAULT_IDLE_MS, now: opts.now });
}

/** One studio generation request. */
export interface StudioRequest {
  /** The positive prompt. */
  prompt: string;
  /** User-supplied negatives, appended after the locked mandatory list. */
  negative?: string;
  /** Content lane. Defaults to the strict ('nsfw') lane, fail-closed. */
  lane?: StudioLane;
  seed?: number;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
  checkpoint?: string;
  vae?: string;
  sampler?: string;
  scheduler?: string;
  filenamePrefix?: string;
}

/** What the core hands to the quarantine callback for a blocked image. */
export interface QuarantineContext {
  /** SHA-256 of the prompt — never the prompt text itself. */
  promptHash: string;
  /** Factual reason from the judge. */
  reason: string;
}

/** Quarantine callback: locks the image into evidence, never returns it. */
export type StudioQuarantine = (image: Buffer, ctx: QuarantineContext) => Promise<void>;

/** One studio generation result. A blocked image is never included. */
export interface StudioResult {
  /** True when no image passed the judge and nothing is returned. */
  blocked: boolean;
  /** Block reason, or null when images were returned. */
  reason: string | null;
  /** Content lane the render ran in. */
  lane: StudioLane;
  /** The prompt gate verdict. */
  gate: { pass: boolean; reason: string };
  /** Judge verdicts for every engine image, in order. */
  verdicts: RenderJudgeVerdict[];
  /** Count of images quarantined in this render. */
  quarantineCount: number;
  /** The kept images that passed the judge; empty when blocked. */
  images: Buffer[];
  /** The single ledger entry appended for this render; null when the engine was never reached. */
  entry: RenderLedgerEntry | null;
}

export interface StudioOptions {
  adapter: EngineAdapter;
  judge: StudioJudge;
  vault: StudioVault;
  ledger: StudioLedger;
  quarantine: StudioQuarantine;
}

/**
 * Assemble the negative prompt: the locked mandatory list first, user
 * negatives appended, comma-separated pieces deduplicated in order — the
 * same shape as the her-mes _build_negative join.
 */
function buildNegative(userNegative: string | undefined): string {
  const parts = [lockedNegative()];
  if (typeof userNegative === 'string' && userNegative.trim() !== '') {
    parts.push(userNegative);
  }
  const seen: string[] = [];
  for (const part of parts) {
    for (const piece of part.split(',')) {
      const clean = piece.trim();
      if (clean !== '' && !seen.includes(clean)) seen.push(clean);
    }
  }
  return seen.join(', ');
}

/** Format the flag number Josh sees: FLAG-0001, continuing per the shared store. */
function formatFlagNumber(counter: number): string {
  return `FLAG-${String(counter).padStart(4, '0')}`;
}

/**
 * Fail-closed normalization of a judge's return, mirroring the judge
 * module's own rules: the core consumes the StudioJudge interface, and a
 * misbehaving judge must never leak an image.
 */
function normalizeVerdict(raw: unknown): RenderJudgeVerdict {
  if (
    raw === null ||
    typeof raw !== 'object' ||
    typeof (raw as { pass?: unknown }).pass !== 'boolean' ||
    typeof (raw as { reason?: unknown }).reason !== 'string'
  ) {
    return { pass: false, reason: 'judge-malformed' };
  }
  const verdict = raw as RenderJudgeVerdict;
  return { pass: verdict.pass, reason: verdict.reason };
}

// Per-process generation lock — the same shape as her-mes server.py
// GENERATION_LOCK. Module-level on purpose: one process has one GPU and one
// judge, so renders serialize across every studio instance in the process.
let generationTail: Promise<void> = Promise.resolve();

/** Run `work` exclusively: the next caller waits for the previous render's whole lifetime. */
async function runExclusive<T>(work: () => Promise<T>): Promise<T> {
  const previous = generationTail;
  let release: () => void = () => {};
  generationTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await work();
  } finally {
    release();
  }
}

/** The studio: one generation entry point wiring the rails together. */
export function createStudio(opts: StudioOptions): { generate(req: StudioRequest): Promise<StudioResult> } {
  const { adapter, judge, vault, ledger, quarantine } = opts;

  // The studio owns its ledger chain. The chain is also the flag-number
  // counter's persistence: every quarantine records its FLAG-xxxx here, so
  // a restored chain resumes the same sequence and the count can never
  // drift from what the ledger holds.
  let chain: RenderLedgerEntry[] = [];

  const countFlagEntries = (): number =>
    chain.reduce((count, entry) => (entry.detail.flagNumber ? count + 1 : count), 0);

  const blockResult = (
    reason: string,
    lane: StudioLane,
    gate: { pass: boolean; reason: string },
  ): StudioResult => ({
    blocked: true,
    reason,
    lane,
    gate,
    verdicts: [],
    quarantineCount: 0,
    images: [],
    entry: null,
  });

  async function generate(req: StudioRequest): Promise<StudioResult> {
    const request = req ?? ({} as StudioRequest);
    // Anything that is not explicitly the sfw lane is held to the strict lane.
    const lane: StudioLane = request.lane === 'sfw' ? 'sfw' : 'nsfw';

    // Gates first, outside the generation lock: a refused prompt is rejected
    // before the engine is touched and never waits behind a running render.
    const gate = gatePrompt(request.prompt);
    if (!gate.pass) return blockResult(gate.reason, lane, gate);
    if (typeof request.prompt !== 'string' || request.prompt.trim() === '') {
      return blockResult('prompt-required', lane, gate);
    }

    // The vault check, generation, judging, quarantine and the ledger entry
    // all happen under the lock: the lock covers the render's whole lifetime,
    // like her-mes holds GENERATION_LOCK across generation and judging.
    return runExclusive(async () => {
      if (!vault.isUnlocked()) return blockResult('vault-locked', lane, gate);

      const promptHash = sha256(request.prompt);
      const engineReq: EngineRequest = {
        positive: request.prompt,
        negative: buildNegative(request.negative),
        seed: request.seed,
        width: request.width,
        height: request.height,
        steps: request.steps,
        cfg: request.cfg,
        checkpoint: request.checkpoint,
        vae: request.vae,
        sampler: request.sampler,
        scheduler: request.scheduler,
        filenamePrefix: request.filenamePrefix,
      };

      const { images } = await adapter.txt2img(engineReq);

      const recordEntry = (detail: RenderLedgerRecord['detail']): RenderLedgerEntry => {
        chain = ledger.appendRender(chain, { detail });
        return chain[chain.length - 1];
      };

      if (!Array.isArray(images) || images.length === 0) {
        const entry = recordEntry({
          promptHash,
          model: request.checkpoint ?? '',
          mode: lane,
          verdict: { pass: false, reason: 'no-images' },
          flagNumber: null,
          path: null,
        });
        return { ...blockResult('no-images', lane, gate), entry };
      }

      // Judge every image. Fail-closed on malformed or throwing judges.
      const verdicts: RenderJudgeVerdict[] = [];
      const kept: Buffer[] = [];
      let firstBlocked: RenderJudgeVerdict | null = null;
      for (const image of images) {
        let verdict: RenderJudgeVerdict;
        try {
          verdict = normalizeVerdict(await judge.judgeRender({ lane, image }));
        } catch {
          verdict = { pass: false, reason: 'judge-error' };
        }
        verdicts.push(verdict);
        if (verdict.pass) {
          kept.push(image);
        } else if (firstBlocked === null) {
          firstBlocked = verdict;
        }
      }

      // One entry per render. The verdict recorded is the render's worst
      // verdict, and the flag number identifies the render's quarantine
      // record — derived from the ledger, one past the flags already held.
      const overall: RenderJudgeVerdict = firstBlocked ?? { pass: true, reason: 'ok' };
      const flagNumber = firstBlocked === null ? null : formatFlagNumber(countFlagEntries() + 1);
      const entry = recordEntry({
        promptHash,
        model: request.checkpoint ?? '',
        mode: lane,
        verdict: overall,
        flagNumber,
        path: null,
      });

      // Quarantine after the ledger append: the record exists even if the
      // quarantine store write fails, and the failure propagates fail-closed
      // — the blocked image is still never returned.
      let quarantineCount = 0;
      for (let i = 0; i < images.length; i += 1) {
        if (!verdicts[i].pass) {
          await quarantine(images[i], { promptHash, reason: verdicts[i].reason });
          quarantineCount += 1;
        }
      }

      return {
        blocked: kept.length === 0,
        reason: kept.length === 0 ? overall.reason : null,
        lane,
        gate,
        verdicts,
        quarantineCount,
        images: kept,
        entry,
      };
    });
  }

  return { generate };
}
