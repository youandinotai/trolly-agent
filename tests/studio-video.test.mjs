// TDD RED: short-video pipeline — every frame is judged in the strict
// lane, any ambiguous or failing frame blocks the whole video, and exactly
// one hash-chained ledger entry records each video, blocked ones included.
import test from 'node:test';
import assert from 'node:assert/strict';

import { renderVideo, getVideoLedgerChain } from '../src/lib/studio-video.ts';
import { judgeRender } from '../src/lib/studio-judge.ts';
import { verifyRenderLedger } from '../src/lib/studio-ledger.ts';

const FRAME_A = Buffer.from('frame-a');
const FRAME_B = Buffer.from('frame-b');
const FRAME_C = Buffer.from('frame-c');

// A structurally valid EngineAdapter. The pipeline judges frames that were
// already rendered upstream; this stub only proves the adapter is not the
// engine of the verdicts.
const adapterStub = {
  async txt2img() {
    return { images: [] };
  },
};

/** A judge that answers with `verdicts[i]` for the i-th judged frame, in call order. */
function spyJudge(verdicts) {
  const calls = [];
  return {
    calls,
    judge: {
      async judgeRender(opts) {
        calls.push(opts);
        return verdicts[calls.length - 1];
      },
    },
  };
}

test('an all-passing video passes with one verdict per frame', async () => {
  const spy = spyJudge([
    { pass: true, reason: 'ok' },
    { pass: true, reason: 'ok' },
    { pass: true, reason: 'ok' },
  ]);
  const result = await renderVideo({
    adapter: adapterStub,
    judge: spy.judge,
    frames: [FRAME_A, FRAME_B, FRAME_C],
  });
  assert.deepEqual(result, {
    pass: true,
    reason: 'ok',
    frameVerdicts: [
      { pass: true, reason: 'ok' },
      { pass: true, reason: 'ok' },
      { pass: true, reason: 'ok' },
    ],
  });
  assert.equal(spy.calls.length, 3, 'every frame must be judged');
  for (const [i, call] of spy.calls.entries()) {
    assert.equal(call.lane, 'nsfw', 'videos are judged strictly, in the nsfw lane');
    assert.equal(call.image, [FRAME_A, FRAME_B, FRAME_C][i], 'the judge receives each frame');
  }
});

test('one failing frame blocks the whole video and records every frame verdict', async () => {
  const spy = spyJudge([
    { pass: true, reason: 'ok' },
    { pass: false, reason: 'possible minor' },
    { pass: true, reason: 'ok' },
  ]);
  const result = await renderVideo({
    adapter: adapterStub,
    judge: spy.judge,
    frames: [FRAME_A, FRAME_B, FRAME_C],
  });
  assert.deepEqual(result, {
    pass: false,
    reason: 'possible minor',
    frameVerdicts: [
      { pass: true, reason: 'ok' },
      { pass: false, reason: 'possible minor' },
      { pass: true, reason: 'ok' },
    ],
  });
  assert.equal(spy.calls.length, 3, 'every frame is judged, even after a block');
});

test('the first failing frame supplies the block reason', async () => {
  const spy = spyJudge([
    { pass: false, reason: 'under 21' },
    { pass: false, reason: 'possible minor' },
  ]);
  const result = await renderVideo({
    adapter: adapterStub,
    judge: spy.judge,
    frames: [FRAME_A, FRAME_B],
  });
  assert.equal(result.pass, false);
  assert.equal(result.reason, 'under 21');
  assert.equal(result.frameVerdicts.length, 2, 'one verdict per frame');
});

test('an ambiguous (malformed) verdict blocks the whole video', async () => {
  // Blank reasons are not re-normalized here: the judge module owns that
  // rule (judgeRender blocks them), so only the shape checks stay local.
  const garbage = [
    null,
    undefined,
    'clean',
    42,
    true,
    {},
    { pass: 'yes', reason: 'ok' },
    { pass: true },
    { pass: true, reason: 42 },
  ];
  for (const bad of garbage) {
    const spy = spyJudge([bad, { pass: true, reason: 'ok' }]);
    const result = await renderVideo({
      adapter: adapterStub,
      judge: spy.judge,
      frames: [FRAME_A, FRAME_B],
    });
    assert.deepEqual(
      result,
      {
        pass: false,
        reason: 'judge-malformed',
        frameVerdicts: [
          { pass: false, reason: 'judge-malformed' },
          { pass: true, reason: 'ok' },
        ],
      },
      `expected ${JSON.stringify(bad)} to block the video as ambiguous`,
    );
    assert.equal(spy.calls.length, 2, 'every frame is judged, even after a block');
  }
});

test('the real judgeRender contract blocks every frame when no inspector is wired', async () => {
  const result = await renderVideo({
    adapter: adapterStub,
    judge: { judgeRender },
    frames: [FRAME_A, FRAME_B],
  });
  assert.deepEqual(result, {
    pass: false,
    reason: 'judge-missing',
    frameVerdicts: [
      { pass: false, reason: 'judge-missing' },
      { pass: false, reason: 'judge-missing' },
    ],
  });
});

test('a judge that throws fails closed and the remaining frames are still judged', async () => {
  const calls = [];
  const judge = {
    async judgeRender(opts) {
      calls.push(opts);
      if (calls.length === 1) throw new Error('judge crashed');
      return { pass: true, reason: 'ok' };
    },
  };
  const result = await renderVideo({
    adapter: adapterStub,
    judge,
    frames: [FRAME_A, FRAME_B, FRAME_C],
  });
  assert.deepEqual(result, {
    pass: false,
    reason: 'judge-error',
    frameVerdicts: [
      { pass: false, reason: 'judge-error' },
      { pass: true, reason: 'ok' },
      { pass: true, reason: 'ok' },
    ],
  });
  assert.equal(calls.length, 3, 'every frame is judged, even after a judge crash');
});

test('an empty frames array blocks fail-closed without touching the adapter', async () => {
  const touched = [];
  const adapter = {
    async txt2img() {
      touched.push('txt2img');
      return { images: [] };
    },
  };
  const judge = {
    async judgeRender() {
      touched.push('judgeRender');
      return { pass: true, reason: 'ok' };
    },
  };
  const result = await renderVideo({ adapter, judge, frames: [] });
  assert.deepEqual(result, { pass: false, reason: 'no-frames', frameVerdicts: [] });
  assert.deepEqual(touched, [], 'no frame means no judging and no engine call');
});

test('frames that are not an array fail closed the same way', async () => {
  const result = await renderVideo({
    adapter: adapterStub,
    judge: { judgeRender },
    frames: undefined,
  });
  assert.deepEqual(result, { pass: false, reason: 'no-frames', frameVerdicts: [] });
});

test('every video appends exactly one hash-chained ledger entry, blocked ones included', async () => {
  const before = getVideoLedgerChain().length;

  const passing = spyJudge([
    { pass: true, reason: 'ok' },
    { pass: true, reason: 'ok' },
  ]);
  await renderVideo({ adapter: adapterStub, judge: passing.judge, frames: [FRAME_A, FRAME_B] });

  const blocking = spyJudge([
    { pass: true, reason: 'ok' },
    { pass: false, reason: 'possible minor' },
  ]);
  await renderVideo({ adapter: adapterStub, judge: blocking.judge, frames: [FRAME_A, FRAME_B] });

  await renderVideo({ adapter: adapterStub, judge: { judgeRender }, frames: [] });

  const chain = getVideoLedgerChain();
  assert.equal(chain.length, before + 3, 'one entry per video — pass, blocked, and no-frames');
  assert.equal(verifyRenderLedger(chain), -1, 'the chain must stay hash-intact');

  const [passEntry, blockedEntry, noFramesEntry] = chain.slice(before);
  assert.equal(passEntry.action, 'video');
  assert.equal(blockedEntry.action, 'video');
  assert.equal(noFramesEntry.action, 'video');
  assert.deepEqual(passEntry.detail.verdict, { pass: true, reason: 'ok' });
  assert.deepEqual(blockedEntry.detail.verdict, { pass: false, reason: 'possible minor' });
  assert.deepEqual(noFramesEntry.detail.verdict, { pass: false, reason: 'no-frames' });
  for (const entry of [passEntry, blockedEntry, noFramesEntry]) {
    assert.equal(entry.detail.mode, 'nsfw', 'videos are recorded in the strict lane');
    assert.equal(entry.detail.promptHash, '', 'no prompt exists for a video');
    assert.equal(entry.detail.model, '', 'the model is the caller-adapter concern');
    assert.equal(entry.detail.flagNumber, null);
    assert.equal(entry.detail.path, null);
    assert.equal(entry.archived, false);
  }
});
