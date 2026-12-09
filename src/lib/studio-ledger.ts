/**
 * Render ledger for the in-house generation studio: an append-only,
 * SHA-256 hash chain that records every render — prompt hash, model, mode,
 * judge verdict, flag number, and path — so nothing is ever lost or
 * silently rewritten.
 *
 * The chain follows the locker ledger pattern: each entry carries
 * index / at / actor / action / detail / prevHash / hash, the hash covers
 * everything except the archive flag, and the first entry links to the
 * genesis marker. Three rules, straight from the studio constraints:
 *
 *   1. Never delete. `appendRender` only ever adds entries; nothing in this
 *      module removes one. The prompt text itself is never stored — only its
 *      SHA-256, so the ledger can prove a render's prompt without carrying it.
 *   2. Tamper-evident. `verifyRenderLedger` recomputes every hash and every
 *      prevHash link and returns the index of the first broken entry, or -1
 *      when the chain is intact. Editing a middle entry breaks the next
 *      entry's link even when the edit is rehashed.
 *   3. Archive, don't delete. `archiveRender` flips the per-entry `archived`
 *      flag on a new chain. The flag is metadata outside the hash, so an
 *      archived entry stays in place and keeps verifying.
 */

import { createHash } from 'node:crypto';

/** SHA-256 hex digest — the ledger's hash function, and the hash used for prompts. */
export function sha256(text: string): string {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/** `prevHash` of the first entry in every chain. */
export const GENESIS_PREV_HASH = 'genesis';

/** The lane a render ran in. The same two lanes the studio judge uses. */
export type StudioLane = 'sfw' | 'nsfw';

/** Judge verdict recorded for the render. Fail-closed judge errors block before this. */
export interface RenderJudgeVerdict {
  pass: boolean;
  /** Factual reason from the judge. */
  reason: string;
}

/** The render facts one entry records. The prompt itself is never stored. */
export interface RenderLedgerDetail {
  /** SHA-256 hex of the prompt text. */
  promptHash: string;
  /** Model / checkpoint that rendered it. */
  model: string;
  /** Content lane the render ran in. */
  mode: StudioLane;
  /** Judge verdict. Blocked renders are recorded, never skipped. */
  verdict: RenderJudgeVerdict;
  /** Quarantine flag number (e.g. FLAG-0007) when the judge blocked; null when it passed. */
  flagNumber: string | null;
  /** Output path of the kept render; null when blocked (evidence lives only under quarantine). */
  path: string | null;
}

/** One immutable chain entry. The hash covers index/at/actor/action/detail/prevHash only. */
export interface RenderLedgerEntry {
  /** Zero-based position in the chain; must equal the array index. */
  index: number;
  /** ISO timestamp of the record. */
  at: string;
  /** Who recorded the entry (defaults to 'studio-core'). */
  actor: string;
  /** What happened: 'render' by default; the video task can use 'video'. */
  action: string;
  /** The render facts. */
  detail: RenderLedgerDetail;
  /** Hash of the previous entry; GENESIS_PREV_HASH for the first entry. */
  prevHash: string;
  /** SHA-256 of index/at/actor/action/detail/prevHash. */
  hash: string;
  /** Archive flag. Excluded from the hash: archiving marks, never removes. */
  archived: boolean;
}

/** The parts of an entry the caller supplies; the chain machinery is computed. */
export interface RenderLedgerRecord {
  /** Optional override; defaults to 'studio-core'. */
  actor?: string;
  /** Optional override; defaults to 'render'. */
  action?: string;
  /** Optional ISO timestamp override for deterministic tests; defaults to now. */
  at?: string;
  detail: RenderLedgerDetail;
}

/**
 * The module's public shape. Task 6's `createStudio` consumes `ledger:
 * StudioLedger`; this module's named exports satisfy it structurally.
 */
export interface StudioLedger {
  appendRender(chain: RenderLedgerEntry[], entry: RenderLedgerRecord): RenderLedgerEntry[];
  verifyRenderLedger(chain: RenderLedgerEntry[]): number;
  archiveRender(chain: RenderLedgerEntry[], index: number): RenderLedgerEntry[];
}

/** Canonical serialization hashed into an entry's `hash`. */
function hashEntry(
  index: number,
  at: string,
  actor: string,
  action: string,
  detail: RenderLedgerDetail,
  prevHash: string,
): string {
  return sha256(JSON.stringify({ index, at, actor, action, detail, prevHash }));
}

/**
 * Append one render record to the chain and return the new chain.
 * The input chain is never mutated and nothing is ever removed.
 */
export function appendRender(
  chain: RenderLedgerEntry[],
  entry: RenderLedgerRecord,
): RenderLedgerEntry[] {
  const entries = Array.isArray(chain) ? chain : [];
  const index = entries.length;
  const at = typeof entry?.at === 'string' ? entry.at : new Date().toISOString();
  const actor = typeof entry?.actor === 'string' ? entry.actor : 'studio-core';
  const action = typeof entry?.action === 'string' ? entry.action : 'render';
  const prevHash = index === 0 ? GENESIS_PREV_HASH : entries[index - 1].hash;
  const hash = hashEntry(index, at, actor, action, entry.detail, prevHash);
  return [...entries, {
    index,
    at,
    actor,
    action,
    detail: entry.detail,
    prevHash,
    hash,
    archived: false,
  }];
}

/**
 * Verify the whole chain. Returns -1 when it is intact (an empty chain is
 * vacuously intact), otherwise the index of the first broken entry: a hash
 * that does not match, an index that does not match its position, or a
 * prevHash that does not match the previous entry's hash. The archive flag
 * is not part of the hash, so archived entries keep verifying.
 */
export function verifyRenderLedger(chain: RenderLedgerEntry[]): number {
  if (!Array.isArray(chain)) return 0;
  for (let i = 0; i < chain.length; i += 1) {
    const entry = chain[i];
    if (entry === null || typeof entry !== 'object') return i;
    if (entry.index !== i) return i;
    const expectedPrev = i === 0 ? GENESIS_PREV_HASH : chain[i - 1].hash;
    if (entry.prevHash !== expectedPrev) return i;
    if (entry.hash !== hashEntry(entry.index, entry.at, entry.actor, entry.action, entry.detail, entry.prevHash)) {
      return i;
    }
  }
  return -1;
}

/**
 * Archive-flag one entry: returns a new chain with `archived` set on the
 * entry at `index`, everything else identical. The entry is never removed
 * and the chain keeps verifying. Throws when the index is outside the chain.
 */
export function archiveRender(chain: RenderLedgerEntry[], index: number): RenderLedgerEntry[] {
  if (!Array.isArray(chain)) {
    throw new Error('archiveRender chain must be an array of ledger entries.');
  }
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= chain.length) {
    throw new Error(`archiveRender index out of range: ${index}`);
  }
  return chain.map((entry, pos) => (pos === i ? { ...entry, archived: true } : entry));
}
