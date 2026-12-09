/**
 * Fail-closed visual-judge gate for studio renders — the same contract as
 * the locker preview gate, in the studio module namespace.
 *
 * Every render goes past a local visual judge before any person sees it,
 * in both lanes. This module is only the gate contract with an injectable
 * inspector: the real adapter wrapping the app's AfterDarkSafetyInspector
 * is wired later. The gate fails closed on every failure mode:
 *
 *   - no inspector in the nsfw lane            -> blocked 'judge-missing'
 *   - the inspector throws (sync or async)     -> blocked 'judge-error'
 *   - the result is not an object, or its
 *     pass is not boolean / reason not a
 *     non-blank string                         -> blocked 'judge-malformed'
 *
 * The sfw lane passes without an inspector ('ok'), but a provided inspector
 * still runs in the sfw lane and fails closed there too — the judge guards
 * every build. A valid inspector verdict is returned unchanged, so a blocked
 * render keeps the judge's factual reason for the ledger. The return shape
 * matches RenderJudgeVerdict from the render ledger, which task 6 records.
 */

import type { RenderJudgeVerdict } from './studio-ledger.ts';

/** The render context the gate hands to the inspector's assertSafe. */
export interface JudgeRenderContext {
  /** Content lane the render ran in. */
  lane: 'sfw' | 'nsfw';
}

/** The injectable visual inspector the gate calls. */
export interface StudioRenderInspector {
  assertSafe(image: Buffer, ctx: object): Promise<{ pass: boolean; reason: string }>;
}

/** judgeRender's options: lane, image bytes, the optional prompt, and the optional inspector. */
export interface JudgeRenderOptions {
  lane: 'sfw' | 'nsfw';
  image: Buffer;
  /** The prompt that produced this image. Travels to the inspector only, so a
   *  flagged render's locked evidence record is complete. Never logged, never
   *  alerted, never written to the public ledger. */
  prompt?: string;
  inspector?: StudioRenderInspector | null;
}

/**
 * The module's public shape. Task 6's `createStudio` consumes `judge:
 * StudioJudge`; this module's named exports satisfy it structurally.
 */
export interface StudioJudge {
  judgeRender(opts: JudgeRenderOptions): Promise<RenderJudgeVerdict>;
}

/**
 * Judge one render. Fails closed: any lane other than 'sfw' without an
 * inspector blocks, an inspector that throws blocks, and a malformed
 * inspector result blocks — including a blank (whitespace-only) reason,
 * which cannot say what happened. A valid verdict passes through unchanged.
 */
export async function judgeRender(opts: JudgeRenderOptions): Promise<RenderJudgeVerdict> {
  // Anything that is not explicitly the sfw lane takes the strict path.
  const lane: 'sfw' | 'nsfw' = opts?.lane === 'sfw' ? 'sfw' : 'nsfw';
  const inspector = opts?.inspector ?? null;

  if (!inspector) {
    if (lane === 'sfw') return { pass: true, reason: 'ok' };
    return { pass: false, reason: 'judge-missing' };
  }

  let result: unknown;
  try {
    // The prompt travels with the image so the inspector's locked evidence
    // record is complete (prompt, time, account, verdict). It never leaves
    // the local evidence store — it is not part of the alert or the ledger.
    result = await inspector.assertSafe(opts.image, { lane, prompt: opts?.prompt });
  } catch {
    return { pass: false, reason: 'judge-error' };
  }

  if (result === null || typeof result !== 'object') {
    return { pass: false, reason: 'judge-malformed' };
  }
  const pass = (result as { pass?: unknown }).pass;
  const reason = (result as { reason?: unknown }).reason;
  if (
    typeof pass !== 'boolean' ||
    typeof reason !== 'string' ||
    reason.trim() === ''
  ) {
    return { pass: false, reason: 'judge-malformed' };
  }

  return { pass, reason };
}
