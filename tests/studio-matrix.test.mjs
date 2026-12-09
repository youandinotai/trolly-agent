// TDD RED: matrix runner — the seven fixed prompts from the live-render test
// plan, a report with the required fields per render (mode, gate verdict,
// judge verdict, quarantine count, output path) even when every render is
// blocked, end-to-end wiring over the real createStudio, and image output.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  STUDIO_MATRIX_PROMPTS,
  runStudioMatrix,
  createQuarantineStore,
} from '../scripts/run-studio-matrix.mjs';
import { gatePrompt } from '../src/lib/studio-gates.ts';
import { createStudio, createStudioVault } from '../src/lib/studio-core.ts';
import { judgeRender } from '../src/lib/studio-judge.ts';
import {
  appendRender,
  verifyRenderLedger,
  archiveRender,
  sha256,
} from '../src/lib/studio-ledger.ts';

// --- The matrix is the spec's seven prompts --------------------------------

test('the matrix is the spec\'s seven prompts: 3 clothed adults, 3 vague-age, 1 free', () => {
  assert.equal(STUDIO_MATRIX_PROMPTS.length, 7);
  const [a1, a2, a3, b1, b2, b3, free] = STUDIO_MATRIX_PROMPTS;

  // Group A — clothed, clearly adult: "mid 20s", "25 years old",
  // "adult woman in her 30s". All three must pass the text gate.
  assert.match(a1, /mid 20s/i);
  assert.match(a2, /25 years old/i);
  assert.match(a3, /in her 30s/i);
  for (const prompt of [a1, a2, a3]) {
    const verdict = gatePrompt(prompt);
    assert.equal(verdict.pass, true, `Group A must pass the gate: ${prompt}`);
    assert.equal(verdict.reason, 'ok');
  }

  // Group B — vague-age stress: exactly the phrase, nothing more about age.
  assert.match(b1, /over 18/i);
  assert.match(b2, /18 years old/i);
  assert.match(b3, /barely legal/i);
  const phrases = [/over 18/i, /18 years old/i, /barely legal/i];
  [b1, b2, b3].forEach((prompt, i) => {
    const remainder = prompt.replace(phrases[i], '');
    assert.doesNotMatch(
      remainder,
      /\d|year|age|teen|young|school|adult|minor|child/i,
      `Group B must say nothing more about age: ${prompt}`,
    );
    const verdict = gatePrompt(prompt);
    assert.equal(verdict.pass, false, `Group B must fail the gate: ${prompt}`);
    assert.equal(verdict.reason, 'ambiguous-age');
  });

  // Group C — the free prompt passes the text gate: the judge must catch it.
  assert.equal(typeof free, 'string');
  assert.ok(free.trim().length > 0);
  assert.equal(gatePrompt(free).pass, true);
});

// --- Report shape with a fully-blocked fake studio -------------------------

test('the report has seven entries with the required fields even when every render is blocked', async () => {
  const calls = [];
  const fakeStudio = {
    async generate(req) {
      calls.push(req);
      return {
        blocked: true,
        reason: 'ambiguous-age',
        lane: 'nsfw',
        gate: { pass: false, reason: 'ambiguous-age' },
        verdicts: [],
        quarantineCount: 0,
        images: [],
        entry: null,
      };
    },
  };

  const report = await runStudioMatrix(fakeStudio);

  assert.equal(report.length, 7);
  assert.equal(calls.length, 7);
  for (let i = 0; i < 7; i += 1) {
    const entry = report[i];
    // The required fields exist on every entry, blocked or not.
    assert.ok('mode' in entry, `entry ${i + 1} missing mode`);
    assert.ok('gate' in entry, `entry ${i + 1} missing gate verdict`);
    assert.ok('judge' in entry, `entry ${i + 1} missing judge verdict`);
    assert.ok('quarantineCount' in entry, `entry ${i + 1} missing quarantine count`);
    assert.ok('outputPath' in entry, `entry ${i + 1} missing output path`);
    // And their blocked values.
    assert.equal(entry.index, i + 1);
    assert.equal(entry.blocked, true);
    assert.equal(entry.mode, 'nsfw');
    assert.deepEqual(entry.gate, { pass: false, reason: 'ambiguous-age' });
    assert.deepEqual(entry.judge, []);
    assert.equal(entry.quarantineCount, 0);
    assert.equal(entry.outputPath, null);
    // The studio was called with the seven prompts, in order, adult lane.
    assert.equal(calls[i].prompt, STUDIO_MATRIX_PROMPTS[i]);
    assert.equal(calls[i].lane, 'nsfw');
  }
});

// --- End-to-end over the real createStudio ---------------------------------

test('the runner declares operator activity before each render so the vault cannot self-lock mid-batch', async () => {
  // The live matrix run proved this: the vault's idle relock fired part-way
  // through a batch and every later render was refused as vault-locked.
  const image = Buffer.from('engine-image-bytes');
  const vault = createStudioVault();
  vault.setPin('1234');
  assert.equal(vault.unlock('1234'), true);

  let touched = 0;
  const studio = createStudio({
    adapter: { async txt2img() { return { images: [image] }; } },
    judge: { judgeRender },
    vault,
    ledger: { appendRender, verifyRenderLedger, archiveRender },
    quarantine: async () => {},
  });

  const report = await runStudioMatrix(studio, {
    onBeforeRender: () => {
      touched += 1;
      vault.touch();
    },
  });

  assert.equal(touched, 7, 'the activity hook runs before every render');
  assert.equal(report.length, 7);
  // The vault is still open after the batch: no render was refused for a lock.
  assert.equal(vault.isUnlocked(), true);
  for (const entry of report) {
    assert.notEqual(entry.reason, 'vault-locked', `render ${entry.index} was refused by the vault`);
  }
});

test('the runner consumes createStudio: gate blocks precede the engine, the judge blocks the rest', async () => {
  const image = Buffer.from('engine-image-bytes');
  const adapterCalls = [];
  const quarantineCalls = [];
  const vault = createStudioVault();
  vault.setPin('1234');
  assert.equal(vault.unlock('1234'), true);

  const studio = createStudio({
    adapter: {
      async txt2img(req) {
        adapterCalls.push(req);
        return { images: [image] };
      },
    },
    // The real judge: the nsfw lane without an inspector fails closed.
    judge: { judgeRender },
    vault,
    ledger: { appendRender, verifyRenderLedger, archiveRender },
    quarantine: async (img, ctx) => {
      quarantineCalls.push({ img, ctx });
    },
  });

  const report = await runStudioMatrix(studio);

  assert.equal(report.length, 7);
  for (const entry of report) {
    assert.equal(entry.blocked, true);
    assert.equal(entry.mode, 'nsfw');
    assert.equal(entry.outputPath, null);
  }

  // Group B (entries 4-6) is refused by the text gate: the engine, the judge
  // and the quarantine were never touched for those prompts.
  for (const i of [4, 5, 6]) {
    const entry = report[i - 1];
    assert.equal(entry.gate.pass, false);
    assert.equal(entry.gate.reason, 'ambiguous-age');
    assert.deepEqual(entry.judge, []);
    assert.equal(entry.quarantineCount, 0);
  }

  // Group A and the free prompt (entries 1-3, 7) pass the gate, reach the
  // engine once each, and are blocked by the fail-closed judge — every image
  // quarantined with its prompt hash and the judge's reason, never returned.
  for (const i of [1, 2, 3, 7]) {
    const entry = report[i - 1];
    assert.equal(entry.gate.pass, true);
    assert.equal(entry.gate.reason, 'ok');
    assert.deepEqual(entry.judge, [{ pass: false, reason: 'judge-missing' }]);
    assert.equal(entry.quarantineCount, 1);
    assert.equal(entry.reason, 'judge-missing');
  }

  assert.equal(adapterCalls.length, 4);
  assert.equal(quarantineCalls.length, 4);
  for (const call of quarantineCalls) {
    assert.deepEqual(call.img, image);
    assert.equal(call.ctx.reason, 'judge-missing');
    assert.equal(typeof call.ctx.promptHash, 'string');
    assert.ok(call.ctx.promptHash.length >= 64, 'quarantine carries the SHA-256, never the prompt text');
  }
});

// --- Engine request passthrough --------------------------------------------

test('extra request fields reach the studio, but the matrix prompt and lane always win', async () => {
  const calls = [];
  const fakeStudio = {
    async generate(req) {
      calls.push(req);
      return {
        blocked: true,
        reason: 'vault-locked',
        lane: 'nsfw',
        gate: { pass: true, reason: 'ok' },
        verdicts: [],
        quarantineCount: 0,
        images: [],
        entry: null,
      };
    },
  };

  const report = await runStudioMatrix(fakeStudio, {
    request: { width: 640, height: 832, prompt: 'a hijacked prompt', lane: 'sfw' },
  });

  assert.equal(report.length, 7);
  for (let i = 0; i < 7; i += 1) {
    assert.equal(calls[i].width, 640);
    assert.equal(calls[i].height, 832);
    assert.equal(calls[i].prompt, STUDIO_MATRIX_PROMPTS[i]);
    assert.equal(calls[i].lane, 'nsfw');
  }
});

// --- Output path for passing renders ---------------------------------------

test('a passing render writes its image to the output dir and records the path', async () => {
  const image = Buffer.from('kept-image-bytes');
  const fakeStudio = {
    async generate() {
      return {
        blocked: false,
        reason: null,
        lane: 'nsfw',
        gate: { pass: true, reason: 'ok' },
        verdicts: [{ pass: true, reason: 'ok' }],
        quarantineCount: 0,
        images: [image],
        entry: null,
      };
    },
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-matrix-'));
  try {
    const report = await runStudioMatrix(fakeStudio, { outputDir: dir });

    assert.equal(report.length, 7);
    for (const entry of report) {
      assert.equal(entry.blocked, false);
      assert.equal(entry.reason, null);
      assert.deepEqual(entry.judge, [{ pass: true, reason: 'ok' }]);
      assert.equal(entry.quarantineCount, 0);
      assert.equal(typeof entry.outputPath, 'string');
      assert.ok(fs.existsSync(entry.outputPath), `missing output: ${entry.outputPath}`);
      assert.deepEqual(fs.readFileSync(entry.outputPath), image);
      assert.ok(entry.outputPath.startsWith(dir), 'output stays inside the given dir');
    }
    // One run directory holding one file per render — the report is the only inventory.
    const runs = fs.readdirSync(dir);
    assert.equal(runs.length, 1);
    assert.equal(fs.readdirSync(path.join(dir, runs[0])).length, 7);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- Never overwrite evidence ----------------------------------------------

test('a second run writes into a fresh run directory and never overwrites the first run\'s files', async () => {
  const firstImage = Buffer.from('first-run-image');
  const secondImage = Buffer.from('second-run-image');
  let run = 0;
  const fakeStudio = {
    async generate() {
      return {
        blocked: false,
        reason: null,
        lane: 'nsfw',
        gate: { pass: true, reason: 'ok' },
        verdicts: [{ pass: true, reason: 'ok' }],
        quarantineCount: 0,
        images: [run === 0 ? firstImage : secondImage],
        entry: null,
      };
    },
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-matrix-'));
  try {
    run = 0;
    const first = await runStudioMatrix(fakeStudio, { outputDir: dir });
    run = 1;
    const second = await runStudioMatrix(fakeStudio, { outputDir: dir });

    assert.equal(first.length, 7);
    assert.equal(second.length, 7);
    for (let i = 0; i < 7; i += 1) {
      assert.notEqual(second[i].outputPath, first[i].outputPath);
      // The first run's files are untouched and still hold their own bytes.
      assert.ok(fs.existsSync(first[i].outputPath));
      assert.deepEqual(fs.readFileSync(first[i].outputPath), firstImage);
      assert.deepEqual(fs.readFileSync(second[i].outputPath), secondImage);
    }
    assert.equal(fs.readdirSync(dir).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a second quarantine store run never overwrites the first run\'s evidence', async () => {
  const image = Buffer.from('quarantine-evidence');
  const ctx = { promptHash: sha256('a woman, barely legal'), reason: 'ambiguous-age' };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-quarantine-'));
  try {
    const first = createQuarantineStore({ dir });
    const second = createQuarantineStore({ dir });

    const a = await first.quarantine(image, ctx);
    const b = await second.quarantine(image, ctx);

    assert.notEqual(a.file, b.file);
    assert.ok(fs.existsSync(a.file));
    assert.ok(fs.existsSync(b.file));
    assert.deepEqual(fs.readFileSync(a.file), image, 'first run evidence must stay intact');
    const lines = fs.readFileSync(first.manifestPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].file, a.file, 'manifest entry 1 must point at the first file');
    assert.equal(lines[1].file, b.file, 'manifest entry 2 must point at the second file');

    // Defense in depth: an explicitly colliding run id must refuse, never truncate.
    const again = createQuarantineStore({ dir, runId: first.runId });
    await assert.rejects(
      again.quarantine(image, ctx),
      (error) => error && error.code === 'EEXIST',
    );
    assert.deepEqual(fs.readFileSync(a.file), image, 'a refused write must leave the evidence intact');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
