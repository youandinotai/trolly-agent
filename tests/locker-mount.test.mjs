// The Locker mounted in the studio: local persistence, avatar wiring, and
// the adult-lane preview judge.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LockerFileStore, lockerFileName, lockerSlug, resolveLockerPath } from '../electron/main/locker-store.ts';
import { registerLockerIpc } from '../electron/main/locker-ipc.ts';
import { createLockerPreviewJudge } from '../electron/main/locker-preview.ts';
import { resolveTrollyDataPaths } from '../electron/main/data-paths.ts';
import { lockerGarments } from '../src/lib/locker-avatar.ts';
import { addItem, emptyStore, sha256, verifyLedger } from '../src/lib/locker.ts';
import { lockerCatalogItems } from '../src/lib/locker-catalog.ts';
import { gatePreview } from '../src/lib/locker-preview-gate.ts';
import { createHash } from 'node:crypto';

const temporaryPaths = [];

function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trolly-locker-'));
  temporaryPaths.push(dir);
  return dir;
}

test.afterEach(() => {
  for (const dir of temporaryPaths.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ */
/* The ledger digest                                                   */
/* ------------------------------------------------------------------ */

test('the portable ledger digest is byte-identical to the node crypto digest', () => {
  // The renderer and Electron main must produce the SAME chain, so the
  // portable digest has to match node:crypto exactly, at every length.
  for (let length = 0; length <= 130; length += 1) {
    const text = 'a'.repeat(length);
    assert.equal(
      sha256(text),
      createHash('sha256').update(text, 'utf8').digest('hex'),
      `length ${length}`,
    );
  }
  const unicode = 'unicode: éü中文🎽';
  assert.equal(sha256(unicode), createHash('sha256').update(unicode, 'utf8').digest('hex'));
});

/* ------------------------------------------------------------------ */
/* IPC path resolution                                                 */
/* ------------------------------------------------------------------ */

test('the locker lives outside the source tree, under the local data directory', () => {
  const userData = path.join(path.parse(process.cwd()).root, 'users', 'tester', 'Trolly');
  const paths = resolveTrollyDataPaths(userData, {});
  assert.equal(paths.lockerDir, path.join(path.join(userData, 'data'), 'locker'));
  assert.ok(!paths.lockerDir.startsWith(process.cwd()), 'the locker must never sit in the repo');
});

test('the locker refuses a data directory inside the application source tree', () => {
  const sourceRoot = process.cwd();
  assert.throws(
    () => new LockerFileStore(path.join(sourceRoot, 'data', 'locker'), { sourceRoot }),
    /outside/i,
  );
});

test('each character gets its own wardrobe file', () => {
  const dir = tmpDir();
  const store = new LockerFileStore(dir, { sourceRoot: process.cwd() });
  const first = store.pathFor('Trolly Ember');
  const second = store.pathFor('Ash');
  assert.notEqual(first, second, 'two characters must not share a file');
  assert.equal(path.dirname(first), path.resolve(dir));
  assert.ok(first.endsWith('.json'));
});

test('a character name can never escape the locker folder', () => {
  const dir = tmpDir();
  const store = new LockerFileStore(dir, { sourceRoot: process.cwd() });
  const escaped = store.pathFor('../../evil');
  assert.equal(path.dirname(escaped), path.resolve(dir));
  assert.ok(!path.basename(escaped).includes('..'));
  assert.equal(lockerFileName('../../evil'), 'evil.json');
  assert.equal(lockerSlug('  '), 'character');
  assert.equal(lockerSlug('CON'), 'character-con', 'reserved device names are avoided');
});

/* ------------------------------------------------------------------ */
/* Slot -> category -> avatar                                         */
/* ------------------------------------------------------------------ */

test('worn locker slots become avatar garments with the locker colors', () => {
  const items = {};
  for (const item of lockerCatalogItems()) items[item.id] = item;
  const worn = { torso: 'locker-tee', head: 'locker-beanie', feet: 'locker-boots' };

  const garments = lockerGarments(worn, items);
  const byCategory = Object.fromEntries(garments.map((g) => [g.category, g]));

  assert.equal(byCategory.top.color, items['locker-tee'].primaryColor);
  assert.equal(byCategory.hat.color, items['locker-beanie'].primaryColor);
  assert.equal(byCategory.shoes.color, items['locker-boots'].primaryColor);
  assert.equal(byCategory.top.id, 'locker:locker-tee', 'garment ids are namespaced');
});

test('one garment per category, and slots with no geometry are skipped', () => {
  const items = {};
  for (const item of lockerCatalogItems()) items[item.id] = item;
  // neck, torso, and arms all map onto a top: the torso wins.
  const garments = lockerGarments(
    { neck: 'locker-scarf', torso: 'locker-tee', arms: 'locker-gloves', back: 'locker-satchel' },
    items,
  );
  const tops = garments.filter((g) => g.category === 'top');
  assert.equal(tops.length, 1);
  assert.equal(tops[0].id, 'locker:locker-tee');
  assert.ok(!garments.some((g) => g.id.includes('satchel')), 'the back slot has no avatar geometry');
});

test('an archived piece is never sent to the avatar', () => {
  const items = { 'locker-tee': { ...lockerCatalogItems().find((i) => i.id === 'locker-tee'), archived: true } };
  assert.deepEqual(lockerGarments({ torso: 'locker-tee' }, items), []);
});

/* ------------------------------------------------------------------ */
/* Store round-trip through the IPC boundary                           */
/* ------------------------------------------------------------------ */

test('a wardrobe round-trips through the store boundary with an intact chain', () => {
  const dir = tmpDir();
  const store = new LockerFileStore(dir, { sourceRoot: process.cwd() });

  let built = emptyStore('Trolly');
  built = addItem(built, 'user', { ...lockerCatalogItems().find((i) => i.id === 'locker-tee') });
  built = addItem(built, 'user', { ...lockerCatalogItems().find((i) => i.id === 'locker-boots') });

  const written = store.write('Trolly', built);
  assert.ok(written.bytes > 0);
  assert.equal(path.dirname(written.path), path.resolve(dir));

  const read = store.read('Trolly');
  assert.equal(read.error, undefined);
  assert.equal(verifyLedger(read.store.ledger), -1, 'the chain must verify after a round trip');
  assert.equal(read.store.doc.items['locker-tee'].name, built.doc.items['locker-tee'].name);
  assert.equal(read.store.ledger.length, built.ledger.length);
});

test('a missing wardrobe reads as empty rather than failing', () => {
  const dir = tmpDir();
  const store = new LockerFileStore(dir, { sourceRoot: process.cwd() });
  const read = store.read('Nobody');
  assert.equal(read.store, null);
  assert.equal(read.error, undefined);
});

test('a tampered wardrobe file is reported and never overwritten', () => {
  const dir = tmpDir();
  const store = new LockerFileStore(dir, { sourceRoot: process.cwd() });
  let built = emptyStore('Trolly');
  built = addItem(built, 'user', { ...lockerCatalogItems().find((i) => i.id === 'locker-tee') });
  const written = store.write('Trolly', built);

  const parsed = JSON.parse(fs.readFileSync(written.path, 'utf8'));
  parsed.ledger[0].detail = { id: 'forged' };
  fs.writeFileSync(written.path, JSON.stringify(parsed), 'utf8');

  const read = store.read('Trolly');
  assert.equal(read.store, null);
  assert.match(read.error, /ledger/i);
  assert.ok(fs.existsSync(written.path), 'the file is preserved, never deleted');
});

test('a broken chain is refused before it reaches the disk', () => {
  const dir = tmpDir();
  const store = new LockerFileStore(dir, { sourceRoot: process.cwd() });
  const built = emptyStore('Trolly');
  built.ledger.push({ index: 0, at: '2026-01-01T00:00:00.000Z', actor: 'user', action: 'item_add', detail: {}, prevHash: 'genesis', hash: 'forged' });
  assert.throws(() => store.write('Trolly', built), /ledger/i);
  assert.ok(!fs.existsSync(store.pathFor('Trolly')), 'nothing is written when the chain is broken');
});

/* ------------------------------------------------------------------ */
/* The adult-lane judge                                                */
/* ------------------------------------------------------------------ */

test('the preview judge calls the local inspector and refuses on a flag', async () => {
  let seen = null;
  const judge = createLockerPreviewJudge({
    assertSafe: async (image) => { seen = image; },
  });
  const image = Buffer.from('fake-png-bytes');
  await judge(image, { prompt: 'a look' });
  assert.equal(seen.length, image.length);

  const refusing = createLockerPreviewJudge({
    assertSafe: async () => { throw new Error('BLOCKED: flagged'); },
  });
  const result = await gatePreview({ lane: 'nsfw', image, judge: refusing });
  assert.equal(result.pass, false, 'a flagged preview never passes');
  assert.match(result.reason, /judge-refused/);
});

test('the clean lane needs no judge at all', async () => {
  const result = await gatePreview({ lane: 'sfw', image: Buffer.from('bytes'), judge: null });
  assert.equal(result.pass, true);
});

/* ------------------------------------------------------------------ */
/* The IPC surface itself                                              */
/* ------------------------------------------------------------------ */

test('the registered IPC handlers round-trip a wardrobe and judge a preview', async () => {
  const dir = tmpDir();
  const store = new LockerFileStore(dir, { sourceRoot: process.cwd() });
  const handlers = new Map();
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  const inspector = { assertSafe: async () => {} };
  registerLockerIpc(ipcMain, store, inspector);

  assert.deepEqual(
    [...handlers.keys()].sort(),
    ['trolly:locker:judge-preview', 'trolly:locker:read', 'trolly:locker:write'],
  );

  const read = handlers.get('trolly:locker:read');
  const write = handlers.get('trolly:locker:write');
  const judge = handlers.get('trolly:locker:judge-preview');

  let built = emptyStore('Trolly');
  built = addItem(built, 'user', { ...lockerCatalogItems().find((i) => i.id === 'locker-tee') });
  const written = await write({}, 'Trolly', built, undefined);
  assert.ok(written.bytes > 0);

  const loaded = await read({}, 'Trolly', undefined);
  assert.equal(loaded.error, undefined);
  assert.equal(verifyLedger(loaded.store.ledger), -1);
  assert.equal(loaded.store.doc.items['locker-tee'].name, built.doc.items['locker-tee'].name);
  assert.ok(!loaded.path.includes(process.cwd()), 'the wardrobe stays out of the source tree');

  const verdict = await judge({}, { imageBase64: Buffer.from('png-bytes').toString('base64') });
  assert.equal(verdict.pass, true);
  assert.equal(verdict.reason, 'judge-pass');

  const empty = await judge({}, { imageBase64: '' });
  assert.equal(empty.pass, false, 'an empty render never passes');
});
