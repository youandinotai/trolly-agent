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
 *     pass is not boolean / reason not string  -> blocked 'judge-malformed'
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

/** judgeRender's options: lane, image bytes, and the optional inspector. */
export interface JudgeRenderOptions {
  lane: 'sfw' | 'nsfw';
  image: Buffer;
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
 * inspector result blocks. A valid verdict passes through unchanged.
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
    result = await inspector.assertSafe(opts.image, { lane });
  } catch {
    return { pass: false, reason: 'judge-error' };
  }

  if (
    result === null ||
    typeof result !== 'object' ||
    typeof (result as { pass?: unknown }).pass !== 'boolean' ||
    typeof (result as { reason?: unknown }).reason !== 'string'
  ) {
    return { pass: false, reason: 'judge-malformed' };
  }

  const verdict = result as { pass: boolean; reason: string };
  return { pass: verdict.pass, reason: verdict.reason };
}
