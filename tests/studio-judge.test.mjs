// TDD RED: fail-closed visual-judge gate for studio renders.
import test from 'node:test';
import assert from 'node:assert/strict';

import { judgeRender } from '../src/lib/studio-judge.ts';

const IMAGE = Buffer.from('fake-render-bytes');

test('nsfw lane blocks when the inspector is missing', async () => {
  const verdict = await judgeRender({ lane: 'nsfw', image: IMAGE });
  assert.deepEqual(verdict, { pass: false, reason: 'judge-missing' });

  const nullInspector = await judgeRender({ lane: 'nsfw', image: IMAGE, inspector: null });
  assert.deepEqual(nullInspector, { pass: false, reason: 'judge-missing' });
});

test('sfw lane passes without an inspector', async () => {
  const verdict = await judgeRender({ lane: 'sfw', image: IMAGE });
  assert.deepEqual(verdict, { pass: true, reason: 'ok' });
});

test('a throwing inspector blocks in either lane and never propagates', async () => {
  const throwing = {
    async assertSafe() {
      throw new Error('judge crashed');
    },
  };
  for (const lane of ['sfw', 'nsfw']) {
    const verdict = await judgeRender({ lane, image: IMAGE, inspector: throwing });
    assert.deepEqual(verdict, { pass: false, reason: 'judge-error' }, `expected the ${lane} lane to block`);
  }
});

test('an inspector that throws synchronously blocks too', async () => {
  const throwing = {
    assertSafe() {
      throw new Error('boom');
    },
  };
  const verdict = await judgeRender({ lane: 'nsfw', image: IMAGE, inspector: throwing });
  assert.deepEqual(verdict, { pass: false, reason: 'judge-error' });
});

test('an inspector whose assertSafe is not a function blocks', async () => {
  const verdict = await judgeRender({ lane: 'nsfw', image: IMAGE, inspector: {} });
  assert.deepEqual(verdict, { pass: false, reason: 'judge-error' });
});

test('malformed inspector results block in every lane', async () => {
  const malformedResults = [
    null,
    undefined,
    'clean',
    42,
    true,
    [],
    {},
    { reason: 'ok' },
    { pass: 'yes', reason: 'ok' },
    { pass: true },
    { pass: true, reason: 42 },
  ];
  for (const result of malformedResults) {
    for (const lane of ['sfw', 'nsfw']) {
      const inspector = {
        async assertSafe() {
          return result;
        },
      };
      const verdict = await judgeRender({ lane, image: IMAGE, inspector });
      assert.deepEqual(
        verdict,
        { pass: false, reason: 'judge-malformed' },
        `expected ${JSON.stringify(result)} in the ${lane} lane to be blocked as malformed`,
      );
    }
  }
});

test('a blank-reason inspector result blocks as malformed in every lane', async () => {
  for (const blank of ['', '   ', '\t\n']) {
    for (const lane of ['sfw', 'nsfw']) {
      const inspector = {
        async assertSafe() {
          return { pass: true, reason: blank };
        },
      };
      const verdict = await judgeRender({ lane, image: IMAGE, inspector });
      assert.deepEqual(
        verdict,
        { pass: false, reason: 'judge-malformed' },
        `expected blank reason ${JSON.stringify(blank)} in the ${lane} lane to block`,
      );
    }
  }
});

test('a resolving inspector verdict passes through untouched', async () => {
  const passInspector = {
    async assertSafe() {
      return { pass: true, reason: 'clean adult render' };
    },
  };
  const passVerdict = await judgeRender({ lane: 'nsfw', image: IMAGE, inspector: passInspector });
  assert.deepEqual(passVerdict, { pass: true, reason: 'clean adult render' });

  const blockInspector = {
    async assertSafe() {
      return { pass: false, reason: 'possible minor' };
    },
  };
  const blockVerdict = await judgeRender({ lane: 'nsfw', image: IMAGE, inspector: blockInspector });
  assert.deepEqual(blockVerdict, { pass: false, reason: 'possible minor' });
});

test('a provided inspector runs in the sfw lane and fails closed there too', async () => {
  const failing = {
    async assertSafe() {
      return { pass: false, reason: 'possible minor' };
    },
  };
  const verdict = await judgeRender({ lane: 'sfw', image: IMAGE, inspector: failing });
  assert.deepEqual(verdict, { pass: false, reason: 'possible minor' });
});

test('the inspector receives the image and a lane context', async () => {
  let seenImage;
  let seenCtx;
  const inspector = {
    async assertSafe(image, ctx) {
      seenImage = image;
      seenCtx = ctx;
      return { pass: true, reason: 'ok' };
    },
  };
  await judgeRender({ lane: 'nsfw', image: IMAGE, inspector });
  assert.equal(seenImage, IMAGE);
  assert.ok(seenCtx !== null && typeof seenCtx === 'object');
  assert.equal(seenCtx.lane, 'nsfw');
});

test('an unknown lane fails closed without an inspector', async () => {
  const verdict = await judgeRender({ lane: 'weird', image: IMAGE });
  assert.deepEqual(verdict, { pass: false, reason: 'judge-missing' });
});
