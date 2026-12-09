/**
 * Studio core orchestration for the in-house generation studio.
 *
 * `createStudio` wires the six rail modules into one local-only generation
 * path, in this order: prompt gates run first (a bypass or age-ambiguous
 * prompt is refused before the engine is touched), the vault must be
 * unlocked, the negative prompt is assembled from the locked mandatory list
 * plus user negatives, the engine adapter renders, every image goes past the
 * fail-closed judge, a blocked image is quarantined and never returned,
 * the operator gets one text-only alert per flagged render (the flag number
 * and the time — never the image, never the prompt), and exactly one
 * hash-chained ledger entry records each render that reached the engine —
 * including an engine that throws, which is recorded with the synthetic
 * 'engine-error' verdict before the error propagates. An entry appended on
 * a rejected path rides the propagated error as `error.studioEntry` so the
 * persistence layer can save it.
 *
 * Generation is serialized by a per-process lock with the same shape as the
 * her-mes server.py GENERATION_LOCK: one process, one GPU, one judge — a
 * render holds the lock for its whole lifetime (generation and judging), and
 * the next caller waits instead of colliding. The prompt gates stay outside
 * the lock so a refused prompt never queues behind a long render.
 * Quarantine and the alert also run inside the lock: the evidence write is
 * serialized with the render itself, so the flag number derived from the
 * ledger can never race another render and the evidence exists before the
 * lock releases. The tradeoff is that a slow evidence write holds the lock
 * and delays the next render — the design accepts that cost, because
 * evidence must land before the next render starts and a queued caller
 * still gets exactly one ordered entry. The waits inside the lock that
 * would otherwise be unbounded are capped: the judge runs under a deadline
 * (`judgeTimeoutMs`, default 3 minutes, the inspector's own budget) and
 * the alert channel under its own send deadline, so a hung inspector or a
 * hung hermes-send child can never wedge every future generate.
 *
 * Flag numbering continues the shared-store FLAG-xxxx sequence: the number
 * is derived from the ledger itself (one past the highest FLAG number
 * already recorded in the chain), so the counter is monotonic, can never
 * collide with a number already held, and resumes the same sequence when a
 * persisted chain is reloaded — `StudioOptions.initialChain` seeds that
 * chain and is verified with `verifyRenderLedger` before it is trusted.
 * One render records one flag: the adapter yields a single image, and
 * images beyond the first blocked one in a batch are quarantined under the
 * render's flag. The prompt text is never stored — only its SHA-256.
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
import type {
  JudgeRenderOptions,
  StudioJudge,
  StudioRenderInspector,
} from './studio-judge.ts';
import type { StudioVault } from './studio-vault.ts';
import { createStudioAlert, type StudioAlert } from './studio-alert.ts';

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
  /**
   * Text-only quarantine alert: fired once per flagged render with the flag
   * number. Defaults to the hermes-send channel when configured, a silent
   * placeholder otherwise.
   */
  alert?: StudioAlert;
  /**
   * The real vision-judge inspector, passed through to the judge on every
   * render. Missing stays fail-closed: the judge blocks without one.
   */
  inspector?: StudioRenderInspector | null;
  /**
   * Deadline for one judge call, in milliseconds. A judge that does not
   * answer in time yields a blocked 'judge-timeout' verdict and follows the
   * normal blocked path (quarantine, ledger, alert) instead of holding the
   * generation lock forever. Defaults to 180000 (3 minutes) — the real
   * inspector's own budget.
   */
  judgeTimeoutMs?: number;
  /**
   * A persisted ledger chain to seed FLAG numbering across restarts. It is
   * verified with `verifyRenderLedger` before use; a broken chain refuses
   * to start the studio instead of silently restarting the counter.
   */
  initialChain?: RenderLedgerEntry[];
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

/** Format the flag number the operator sees: FLAG-0001, continuing per the shared store. */
function formatFlagNumber(counter: number): string {
  return `FLAG-${String(counter).padStart(4, '0')}`;
}

/**
 * Attach the render's ledger entry to an error propagating out of
 * `generate`, so the persistence layer can save the entry on the rejection
 * path too — a rejected flagged render must still record its FLAG number
 * durably or the shared-store sequence breaks across restarts. Best effort:
 * a frozen or exotic thrown value is returned unchanged, so persistence
 * treats the entry as "when present".
 */
function attachStudioEntry(error: unknown, entry: RenderLedgerEntry): unknown {
  if (error !== null && (typeof error === 'object' || typeof error === 'function')) {
    try {
      Object.assign(error, { studioEntry: entry });
      return error;
    } catch {
      return error;
    }
  }
  const wrapped = new Error(String(error));
  (wrapped as { studioEntry?: RenderLedgerEntry }).studioEntry = entry;
  return wrapped;
}

/**
 * Fail-closed normalization of a judge's return, mirroring the judge
 * module's own shape rules: the core consumes the StudioJudge interface,
 * and a misbehaving judge must never leak an image. Shape checks only —
 * the judge module owns the verdict contract, including the blank-reason
 * rule.
 */
function normalizeVerdict(raw: unknown): RenderJudgeVerdict {
  if (raw === null || typeof raw !== 'object') {
    return { pass: false, reason: 'judge-malformed' };
  }
  const pass = (raw as { pass?: unknown }).pass;
  const reason = (raw as { reason?: unknown }).reason;
  if (
    typeof pass !== 'boolean' ||
    typeof reason !== 'string'
  ) {
    return { pass: false, reason: 'judge-malformed' };
  }
  return { pass, reason };
}

// Per-process generation lock — the same shape as her-mes server.py
// GENERATION_LOCK. Module-level on purpose: one process has one GPU and one
// judge, so renders serialize across every studio instance in the process.
let generationTail: Promise<void> = Promise.resolve();

/** Default judge deadline: 3 minutes, the real inspector's own budget. */
const DEFAULT_JUDGE_TIMEOUT_MS = 180000;

/**
 * Race one judge call against a deadline. The judge never holds the
 * generation lock forever: a call that does not settle in time resolves to
 * a blocked 'judge-timeout' verdict, which flows through the normal blocked
 * path (quarantine, ledger entry, alert) like any other blocked verdict.
 */
async function judgeWithDeadline(
  call: Promise<RenderJudgeVerdict>,
  timeoutMs: number,
): Promise<RenderJudgeVerdict> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<RenderJudgeVerdict>((resolve) => {
    timer = setTimeout(() => resolve({ pass: false, reason: 'judge-timeout' }), timeoutMs);
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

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

  // An explicitly wired alerter wins; otherwise the hermes-send channel is
  // the default when configured, and a silent placeholder otherwise.
  const alert: StudioAlert = opts.alert ?? createStudioAlert();
  const inspector: StudioRenderInspector | null = opts.inspector ?? null;
  const judgeTimeoutMs: number =
    typeof opts.judgeTimeoutMs === 'number'
      && Number.isFinite(opts.judgeTimeoutMs)
      && opts.judgeTimeoutMs > 0
      ? opts.judgeTimeoutMs
      : DEFAULT_JUDGE_TIMEOUT_MS;

  // The studio owns its ledger chain. The chain is also the flag-number
  // counter's persistence: every quarantine records its FLAG-xxxx here, so
  // a restored chain resumes the same sequence and the count can never
  // drift from what the ledger holds. A persisted chain may seed the
  // studio, but only after it verifies: a tampered chain refuses to start
  // instead of silently restarting the flag counter.
  let chain: RenderLedgerEntry[] = [];
  if (opts.initialChain !== undefined) {
    const brokenAt = ledger.verifyRenderLedger(opts.initialChain);
    if (brokenAt !== -1) {
      throw new Error(`studio initialChain failed ledger verification at index ${brokenAt}`);
    }
    chain = [...opts.initialChain];
  }

  // The next FLAG number continues from the highest flag number already
  // recorded in the chain — not from the entry count. The persisted chain
  // may begin anywhere in the shared store's sequence (the spec continues
  // the existing her-mes numbering), and only the maximum can never collide
  // with a number already held.
  const nextFlagCounter = (): number => {
    let max = 0;
    for (const entry of chain) {
      const flag = entry.detail.flagNumber;
      if (typeof flag !== 'string') continue;
      const match = /^FLAG-(\d+)$/.exec(flag);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return max + 1;
  };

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
      // Only DEFINED values travel to the engine. The engine spreads the
      // request over its own defaults, so an explicit `undefined` would
      // shadow a default and arrive at the engine as a missing input. This
      // was found by the live matrix run, not by a unit test.
      for (const key of Object.keys(engineReq) as (keyof EngineRequest)[]) {
        if (engineReq[key] === undefined) delete engineReq[key];
      }

      const recordEntry = (detail: RenderLedgerRecord['detail']): RenderLedgerEntry => {
        chain = ledger.appendRender(chain, { detail });
        return chain[chain.length - 1];
      };

      // The engine was reached, so the render must be recorded even when it
      // throws: one entry per render that reached the engine. The synthetic
      // 'engine-error' verdict marks the failed render in the chain, then
      // the original error propagates fail-closed — no image, no quarantine
      // — with the entry attached so persistence can save it.
      let images: Buffer[];
      try {
        images = (await adapter.txt2img(engineReq)).images;
      } catch (error) {
        const engineErrorEntry = recordEntry({
          promptHash,
          model: request.checkpoint ?? '',
          mode: lane,
          verdict: { pass: false, reason: 'engine-error' },
          flagNumber: null,
          path: null,
        });
        throw attachStudioEntry(error, engineErrorEntry);
      }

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

      // Judge every image. Fail-closed on malformed or throwing judges. The
      // wired inspector (when one exists) is passed through so the real
      // vision judge runs; without one the judge itself fails closed. A
      // judge that never settles is cut off by the deadline with a blocked
      // 'judge-timeout' verdict, so the lock always releases.
      const verdicts: RenderJudgeVerdict[] = [];
      const kept: Buffer[] = [];
      let firstBlocked: RenderJudgeVerdict | null = null;
      for (const image of images) {
        let verdict: RenderJudgeVerdict;
        try {
          const judgeOpts: JudgeRenderOptions = { lane, image, prompt: req.prompt };
          if (inspector) judgeOpts.inspector = inspector;
          verdict = normalizeVerdict(await judgeWithDeadline(judge.judgeRender(judgeOpts), judgeTimeoutMs));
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
      // record — derived from the ledger, one past the highest flag already
      // held.
      const overall: RenderJudgeVerdict = firstBlocked ?? { pass: true, reason: 'ok' };
      const flagNumber = firstBlocked === null ? null : formatFlagNumber(nextFlagCounter());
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
      // — the blocked image is still never returned. Quarantine runs inside
      // the generation lock (see the module header): the evidence write is
      // serialized with the render, so the flag number can never race
      // another render, at the accepted cost that a slow write delays the
      // next queued render. A quarantine failure rejects with the appended
      // entry attached, so the flag number is still persistable.
      let quarantineCount = 0;
      try {
        for (let i = 0; i < images.length; i += 1) {
          if (!verdicts[i].pass) {
            await quarantine(images[i], { promptHash, reason: verdicts[i].reason });
            quarantineCount += 1;
          }
        }
      } catch (error) {
        throw attachStudioEntry(error, entry);
      }

      // One render, one flag, one alert: the alert fires after the
      // quarantine writes so its text can truthfully say the image was
      // locked away. It carries the flag number and the time — never image
      // bytes and never the prompt text. The alert never fires for a render
      // that produced no flag. An alert failure rejects with the appended
      // entry attached, so the flag number is still persistable.
      if (flagNumber !== null) {
        try {
          await alert.alertQuarantine(flagNumber);
        } catch (error) {
          throw attachStudioEntry(error, entry);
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
