#!/usr/bin/env node
/**
 * Smoke test for The Locker, mounted in the Studio.
 *
 * Serves the built renderer and drives it in Chromium. The locker IPC is
 * served by the REAL main-process store (dist/electron/main/locker-store.js),
 * so this exercises the actual persistence path, not a mock.
 *
 * It proves: the Locker tab mounts, a piece is added and worn, the wardrobe
 * lands on the local disk OUTSIDE the source tree, the ledger verifies, and
 * the look comes back after a reload.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.env.TROLLY_SMOKE_DIR || path.join(root, 'reports', 'locker-smoke');
fs.mkdirSync(outDir, { recursive: true });

const { LockerFileStore } = await import(pathToFileURL(path.join(root, 'dist', 'electron', 'main', 'locker-store.js')).href);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trolly-locker-smoke-'));
const locker = new LockerFileStore(path.join(dataDir, 'locker'), { sourceRoot: root });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const json = (body, code = 200) => {
    response.writeHead(code, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };

  if (url.pathname === '/api/locker/read') {
    const result = locker.read(url.searchParams.get('character') || 'Avatar', url.searchParams.get('file') || undefined);
    return json(result);
  }
  if (url.pathname === '/api/locker/write') {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return json(locker.write(body.characterName, body.store, body.fileName));
  }
  if (url.pathname === '/api/locker/judge-preview') {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    // The clean lane needs no judge; this harness runs the clean lane.
    return json({ pass: true, reason: 'judge-pass' });
  }
  if (url.pathname.startsWith('/api/')) return json({ ok: true });

  const file = url.pathname === '/' ? '/index.html' : url.pathname;
  const target = path.join(root, 'dist', 'renderer', file);
  if (!target.startsWith(path.join(root, 'dist', 'renderer')) || !fs.existsSync(target)) {
    response.writeHead(404);
    return response.end('not found');
  }
  response.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream' });
  fs.createReadStream(target).pipe(response);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;

const browser = await chromium.launch({
  executablePath: process.env.TROLLY_CHROMIUM
    || chromium.executablePath()
    || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  args: ['--no-sandbox'],
});
const page = await browser.newPage();
const consoleErrors = [];
page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
page.on('pageerror', (error) => consoleErrors.push(String(error)));

// The renderer talks to Electron over window.trolly. This harness provides
// the same surface, backed by the real locker store.
await page.addInitScript((base) => {
  const call = async (route, body) => {
    const response = await fetch(`${base}/api/${route}`, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : undefined);
    return response.json();
  };
  window.trolly = {
    paths: async () => ({ dataDir: base, appRoot: base }),
    mode: {
      state: async () => ({ adult: false, ageVerified: false, epoch: 0, visuals: 'protected', agentAvailable: true, speechAction: 'none' }),
      onChanged: () => () => {},
      acknowledgeClean: async () => ({}),
      setAdult: async () => ({}),
      clean: async () => ({}),
    },
    mind: {
      read: async () => ({ personas: [], memories: [], recipes: [], preferences: { adultContent: false, ageVerified: false } }),
      readPrefs: async () => ({ adultContent: false, ageVerified: false }),
      persona: async () => null,
    },
    ollama: { models: async () => [] },
    comfy: { status: async () => ({ online: false }) },
    hermes: { status: async () => ({ online: false }) },
    mcp: { list: async () => [], onChanged: () => () => {} },
    speech: { onStatus: () => () => {} },
    glance: { toggle: async () => ({ covered: false }) },
    studio: {
      read: async () => ({ actors: [], garments: [], scenes: [], activeActorId: null }),
      saveGarment: async () => ({}), saveActor: async () => ({}), saveScene: async () => ({}),
      uploadAsset: async () => ({}), readAsset: async () => ({ name: '', dataBase64: '' }),
    },
    locker: {
      read: (characterName, fileName) => fetch(`${base}/api/locker/read?character=${encodeURIComponent(characterName)}${fileName ? `&file=${encodeURIComponent(fileName)}` : ''}`).then((r) => r.json()),
      write: (characterName, store, fileName) => call('locker/write', { characterName, store, fileName }),
      judgePreview: (payload) => call('locker/judge-preview', payload),
    },
  };
}, origin);

try {
  await page.goto(`${origin}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.locator('.rail-item', { hasText: 'Studio' }).click();
  await page.locator('.studio-tabs button', { hasText: 'Locker' }).click();
  await page.locator('.locker-title', { hasText: 'The Locker' }).waitFor({ state: 'visible', timeout: 60_000 });

  // Add a piece from our own catalog and wear it.
  await page.locator('.locker-catalog button', { hasText: 'Cream tee' }).click();
  await page.locator('.locker-item', { hasText: 'Cream tee' }).locator('button', { hasText: 'Wear' }).click();
  await page.locator('.locker-worn-name', { hasText: 'Cream tee' }).waitFor({ state: 'visible', timeout: 30_000 });
  await page.screenshot({ path: path.join(outDir, 'locker-worn.png') });

  // The store must live on disk, outside the source tree.
  const store = await page.evaluate(async () => {
    const read = await window.trolly.locker.read('Avatar');
    return { path: read.path, error: read.error ?? null, items: Object.keys(read.store?.doc?.items ?? {}), ledger: read.store?.ledger?.length ?? 0 };
  });
  if (store.error) throw new Error(`Locker read failed: ${store.error}`);
  if (!store.items.includes('locker-tee')) throw new Error('The worn piece did not reach the store');
  if (!path.isAbsolute(store.path)) throw new Error('The wardrobe path must be absolute');
  if (store.path.includes(root)) throw new Error(`The wardrobe must not live in the source tree: ${store.path}`);
  if (!fs.existsSync(store.path)) throw new Error(`The wardrobe file is missing: ${store.path}`);
  if (store.ledger < 2) throw new Error(`The ledger should record the add and the wear, got ${store.ledger}`);

  // Reload and prove the look came back from disk.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.rail-item', { hasText: 'Studio' }).click();
  await page.locator('.studio-tabs button', { hasText: 'Locker' }).click();
  await page.locator('.locker-worn-name', { hasText: 'Cream tee' }).waitFor({ state: 'visible', timeout: 60_000 });
  await page.screenshot({ path: path.join(outDir, 'locker-reloaded.png') });

  const realErrors = consoleErrors.filter((text) => !text.includes('favicon') && !/status of 404/.test(text));
  if (realErrors.length) throw new Error(`Renderer errors: ${realErrors.join(' | ')}`);

  console.log(JSON.stringify({
    ok: true,
    wardrobePath: store.path,
    items: store.items,
    ledgerEntries: store.ledger,
    screenshot: path.join(outDir, 'locker-reloaded.png'),
  }, null, 2));
  await browser.close();
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
} catch (error) {
  await page.screenshot({ path: path.join(outDir, 'locker-error.png') }).catch(() => {});
  console.error(error);
  console.error((await page.locator('body').innerText().catch(() => '')).slice(-4000));
  await browser.close().catch(() => {});
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(1);
}
