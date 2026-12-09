import type { AfterDarkSafetyInspector } from './after-dark-safety.ts';
import { judgeFromInspector, type PreviewJudge } from '../../src/lib/locker-preview-gate.ts';

/**
 * The adult-lane preview judge for The Locker.
 *
 * The real inspector lives in Electron main: it talks to the local vision
 * model, quarantines a flagged render in the locked evidence folder, and
 * alerts Josh by text. A flagged render is never shown and never deleted.
 *
 * The renderer only ever sees a promise that resolves on "safe" and rejects
 * on "refused", so the fail-closed rule lives in one place.
 */
export function createLockerPreviewJudge(inspector: AfterDarkSafetyInspector): PreviewJudge {
  return judgeFromInspector({
    assertSafe: async (image, context) => {
      await inspector.assertSafe(Buffer.from(image), { prompt: context?.prompt });
    },
  });
}
