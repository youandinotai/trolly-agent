import type { IpcMain } from 'electron';

import type { AfterDarkSafetyInspector } from './after-dark-safety.ts';
import { LockerFileStore } from './locker-store.ts';
import { createLockerPreviewJudge } from './locker-preview.ts';
import { gatePreview } from '../../src/lib/locker-preview-gate.ts';

/**
 * The Locker IPC surface.
 *
 * Three calls, and nothing else: read one character's wardrobe, write it,
 * and judge a preview render. The store keeps the files outside the source
 * tree, and the judge is the app's own local safety inspector.
 */
export function registerLockerIpc(
  ipcMain: IpcMain,
  locker: LockerFileStore,
  safetyInspector: AfterDarkSafetyInspector,
): void {
  ipcMain.handle('trolly:locker:read', async (_e, characterName: string, fileName?: string) =>
    locker.read(String(characterName ?? 'Avatar'), fileName ? String(fileName) : undefined));

  ipcMain.handle('trolly:locker:write', async (_e, characterName: string, store: any, fileName?: string) =>
    locker.write(String(characterName ?? 'Avatar'), store, fileName ? String(fileName) : undefined));

  // The adult-lane preview judge. A flagged render is quarantined and Josh
  // is alerted by text; it is never shown and never deleted.
  ipcMain.handle('trolly:locker:judge-preview', async (_e, payload: { imageBase64?: string; prompt?: string }) => {
    const image = Buffer.from(String(payload?.imageBase64 ?? ''), 'base64');
    if (!image.length) return { pass: false, reason: 'judge-unavailable' };
    const judge = createLockerPreviewJudge(safetyInspector);
    return gatePreview({ lane: 'nsfw', image, judge, prompt: payload?.prompt });
  });
}
