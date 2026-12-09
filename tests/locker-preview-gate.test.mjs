// Tests for The Locker preview gate — fail-closed behavior in the adult lane.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gatePreview, judgeFromInspector } from '../src/lib/locker-preview-gate.ts';

const image = Buffer.from('fake-png-bytes');

test('clean lane passes without a judge', async () => {
  const result = await gatePreview({ lane: 'sfw', image, judge: null });
  assert.equal(result.pass, true);
});

test('adult lane without a judge fails closed', async () => {
  const result = await gatePreview({ lane: 'nsfw', image, judge: null });
  assert.equal(result.pass, false);
  assert.equal(result.reason, 'judge-unavailable');
});

test('adult lane with a passing judge shows the preview', async () => {
  const result = await gatePreview({ lane: 'nsfw', image, judge: async () => {} });
  assert.equal(result.pass, true);
  assert.equal(result.reason, 'judge-pass');
});

test('a flagged render is blocked, never shown', async () => {
  const result = await gatePreview({
    lane: 'nsfw',
    image,
    judge: async () => {
      throw new Error('flagged: age-unclear');
    },
  });
  assert.equal(result.pass, false);
  assert.ok(result.reason.includes('age-unclear'));
});

test('a crashing judge fails closed too', async () => {
  const result = await gatePreview({
    lane: 'nsfw',
    image,
    judge: async () => {
      throw new TypeError('connection refused');
    },
  });
  assert.equal(result.pass, false);
});

test('inspector adapter converts assertSafe into a gate judge', async () => {
  let seen: Buffer | undefined;
  const inspector = { assertSafe: async (buf: Buffer) => { seen = buf; } };
  const judge = judgeFromInspector(inspector);
  await judge(image);
  assert.equal(seen, image);
});
