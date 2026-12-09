// The Locker preview gate — fail-closed visual judging for wardrobe previews.
// Wraps the app's vision inspector so every adult-lane preview render is
// judged BEFORE display. A missing, failing, or uncertain judge blocks the
// preview. Nothing is deleted anywhere in this module.

/**
 * The judge receives raw preview bytes. `Uint8Array` keeps this module usable
 * in the renderer (where `Buffer` does not exist); Electron main passes a real
 * `Buffer`, which is a `Uint8Array`.
 */
export type PreviewJudge = (image: Uint8Array, context?: { prompt?: string }) => Promise<void>;

export interface PreviewGateResult {
  pass: boolean;
  reason: string;
}

/**
 * Judge one preview render.
 *
 * Clean lane: the render passes through; no visual judge is required.
 * Adult lane: the judge is REQUIRED. Any judge error, throw, timeout, or
 * missing judge fails closed and blocks the preview.
 */
export async function gatePreview(options: {
  lane: 'sfw' | 'nsfw';
  image: Uint8Array;
  judge?: PreviewJudge | null;
  prompt?: string;
}): Promise<PreviewGateResult> {
  if (options.lane === 'sfw') {
    return { pass: true, reason: 'clean lane: no visual judge required' };
  }
  if (!options.judge) {
    return { pass: false, reason: 'judge-unavailable' };
  }
  try {
    await options.judge(options.image, { prompt: options.prompt });
    return { pass: true, reason: 'judge-pass' };
  } catch (error) {
    const message = String((error as Error)?.message ?? error);
    return { pass: false, reason: `judge-refused: ${message.slice(0, 200)}` };
  }
}

/**
 * Build the preview judge from the app's AfterDarkSafetyInspector.
 * The inspector throws on a flagged render and quarantines it itself;
 * this adapter only converts the outcome into a gate result.
 */
export function judgeFromInspector(inspector: { assertSafe: PreviewJudge }): PreviewJudge {
  return async (image, context) => {
    await inspector.assertSafe(image, { prompt: context?.prompt });
  };
}
