// TDD RED: text-only quarantine alerts — one alert per flag, carrying the
// flag number and the time, never the image bytes and never the prompt body.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createStudio } from '../src/lib/studio-core.ts';
import { createStudioAlert } from '../src/lib/studio-alert.ts';
import {
  appendRender,
  archiveRender,
  verifyRenderLedger,
} from '../src/lib/studio-ledger.ts';

// The real ledger functions stand in as the ledger dependency, so the wired
// studio under test appends real, verifiable entries.
const realLedger = { appendRender, verifyRenderLedger, archiveRender };

// Minimal behavior-testing studio: by default every render produces two
// judge-blocked images, so one generate() equals one quarantine.
function makeStudio(overrides = {}) {
  const quarantineCalls = [];
  const parts = {
    adapter: {
      async txt2img() {
        return {
          images: [Buffer.from('blocked-render-one'), Buffer.from('blocked-render-two')],
        };
      },
    },
    judge: {
      async judgeRender() {
        return { pass: false, reason: 'depiction appears under 21' };
      },
    },
    vault: {
      unlock() { return true; },
      lock() {},
      touch() {},
      isUnlocked() { return true; },
      setPin() {},
    },
    quarantine: {
      calls: quarantineCalls,
      async fn(image, ctx) {
        quarantineCalls.push({ image, ctx });
      },
    },
  };
  const merged = { ...parts, ...overrides };
  return createStudio({
    adapter: merged.adapter,
    judge: merged.judge,
    vault: merged.vault,
    ledger: realLedger,
    quarantine: merged.quarantine.fn,
    alert: merged.alert,
  });
}

// --- The wiring the studio core depends on ----------------------------------

test('a quarantine fires the alert exactly once with the flag number — never the image, never the prompt', async () => {
  const sent = [];
  const studio = makeStudio({
    alert: createStudioAlert(async (text) => {
      sent.push(text);
    }),
  });
  const prompt = 'a portrait of an adult model';

  const result = await studio.generate({ prompt, lane: 'nsfw' });

  assert.equal(result.blocked, true);
  assert.equal(result.quarantineCount, 2);
  assert.equal(sent.length, 1, 'two quarantined images share one flag and one alert');
  assert.ok(sent[0].includes('FLAG-0001'), 'the alert carries the flag number');
  assert.ok(!sent[0].includes('adult model'), 'the prompt body must never appear in the alert');
  assert.ok(!sent[0].includes('blocked-render'), 'the image bytes must never appear in the alert');
});

test('a passing render fires no alert', async () => {
  const sent = [];
  const studio = makeStudio({
    alert: createStudioAlert(async (text) => {
      sent.push(text);
    }),
    adapter: {
      async txt2img() {
        return { images: [Buffer.from('good-render')] };
      },
    },
    judge: {
      async judgeRender() {
        return { pass: true, reason: 'ok' };
      },
    },
  });

  const result = await studio.generate({ prompt: 'a calm landscape', lane: 'sfw' });

  assert.equal(result.blocked, false);
  assert.equal(sent.length, 0);
});

// --- The alert module itself ------------------------------------------------

test('the alert text carries the flag number and the time, and states the image was kept', async () => {
  const sent = [];
  const alert = createStudioAlert(async (text) => {
    sent.push(text);
  });

  await alert.alertQuarantine('FLAG-0004');

  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes('FLAG-0004'));
  assert.ok(!sent[0].includes('FLAG FLAG'), 'the flag number must appear exactly once');
  assert.match(sent[0], /time: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.match(sent[0], /not shown, shared, or deleted/i);
});

test('without a channel and without hermes configuration the alerter is a silent placeholder', async () => {
  const savedBin = process.env.TROLLY_HERMES_BIN;
  delete process.env.TROLLY_HERMES_BIN;
  try {
    let spawned = false;
    const alert = createStudioAlert({
      spawnImpl: () => {
        spawned = true;
        throw new Error('the placeholder must never spawn');
      },
    });

    await alert.alertQuarantine('FLAG-0001'); // must not throw

    assert.equal(spawned, false);
  } finally {
    if (savedBin !== undefined) process.env.TROLLY_HERMES_BIN = savedBin;
  }
});

test('the hermes-send channel is the default when configured', async () => {
  const calls = [];
  const alert = createStudioAlert({
    hermesBin: 'hermes',
    hermesTarget: 'discord',
    spawnImpl: (bin, args) => {
      calls.push({ bin, args });
      return {
        stderr: { on() {} },
        on(event, cb) {
          if (event === 'close') cb(0);
        },
      };
    },
  });

  await alert.alertQuarantine('FLAG-0002');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, 'hermes');
  assert.equal(calls[0].args[0], 'send');
  assert.equal(calls[0].args[1], '--to');
  assert.equal(calls[0].args[2], 'discord');
  assert.ok(calls[0].args[3].includes('FLAG-0002'));
});

test('TROLLY_HERMES_BIN configures the hermes-send default', async () => {
  const savedBin = process.env.TROLLY_HERMES_BIN;
  const savedTarget = process.env.TROLLY_SAFETY_ALERT_TARGET;
  process.env.TROLLY_HERMES_BIN = 'hermes';
  process.env.TROLLY_SAFETY_ALERT_TARGET = 'telegram';
  try {
    const calls = [];
    const alert = createStudioAlert({
      spawnImpl: (bin, args) => {
        calls.push({ bin, args });
        return {
          stderr: { on() {} },
          on(event, cb) {
            if (event === 'close') cb(0);
          },
        };
      },
    });

    await alert.alertQuarantine('FLAG-0005');

    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, 'hermes');
    assert.equal(calls[0].args[2], 'telegram');
    assert.ok(calls[0].args[3].includes('FLAG-0005'));
  } finally {
    if (savedBin !== undefined) process.env.TROLLY_HERMES_BIN = savedBin;
    if (savedTarget !== undefined) process.env.TROLLY_SAFETY_ALERT_TARGET = savedTarget;
  }
});

test('a failing hermes-send surfaces the failure instead of silently dropping it', async () => {
  const alert = createStudioAlert({
    hermesBin: 'hermes',
    spawnImpl: () => ({
      stderr: { on() {} },
      on(event, cb) {
        if (event === 'error') cb(new Error('spawn EPERM'));
      },
    }),
  });

  await assert.rejects(alert.alertQuarantine('FLAG-0003'), /EPERM/);
});

test('a hermes-send that never settles fails on the send deadline instead of hanging', async () => {
  const alert = createStudioAlert({
    hermesBin: 'hermes',
    hermesTimeoutMs: 25,
    // 'error' and 'close' never fire: without the deadline this would hang.
    spawnImpl: () => ({
      stderr: { on() {} },
      on() {},
    }),
  });

  await assert.rejects(alert.alertQuarantine('FLAG-0006'), /timed out after 25ms/);
});

test('a hermes-send that times out rejects generate() with the ledger entry attached', async () => {
  const studio = makeStudio({
    alert: createStudioAlert({
      hermesBin: 'hermes',
      hermesTimeoutMs: 25,
      spawnImpl: () => ({
        stderr: { on() {} },
        on() {},
      }),
    }),
  });

  const thrown = await studio
    .generate({ prompt: 'a portrait of an adult model', lane: 'nsfw' })
    .catch((error) => error);

  assert.ok(thrown instanceof Error, 'the timeout must reject the generate');
  assert.match(thrown.message, /timed out after 25ms/);
  assert.ok(thrown.studioEntry, 'the rejection must carry the ledger entry for persistence');
  assert.equal(thrown.studioEntry.detail.flagNumber, 'FLAG-0001');
});
