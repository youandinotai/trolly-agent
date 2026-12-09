// TDD RED: hash-chained, never-delete render ledger for the in-house generation studio.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GENESIS_PREV_HASH,
  appendRender,
  archiveRender,
  sha256,
  verifyRenderLedger,
} from '../src/lib/studio-ledger.ts';

// Real SHA-256 test vectors pin the chain hash to the actual algorithm.
const SHA256_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA256_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function renderRecord(overrides = {}) {
  return {
    at: '2026-12-09T10:00:00.000Z',
    detail: {
      promptHash: sha256('mid 20s woman, studio portrait'),
      model: 'z-image-turbo',
      mode: 'sfw',
      verdict: { pass: true, reason: 'ok' },
      flagNumber: null,
      path: 'C:\\studio\\renders\\0001.png',
      ...overrides,
    },
  };
}

test('sha256 is the real SHA-256', () => {
  assert.equal(sha256(''), SHA256_EMPTY);
  assert.equal(sha256('abc'), SHA256_ABC);
});

test('appendRender builds the first entry linked to the genesis hash', () => {
  const chain = appendRender([], renderRecord());
  assert.equal(chain.length, 1);
  const entry = chain[0];
  assert.equal(entry.index, 0);
  assert.equal(entry.at, '2026-12-09T10:00:00.000Z');
  assert.equal(entry.actor, 'studio-core');
  assert.equal(entry.action, 'render');
  assert.equal(entry.prevHash, GENESIS_PREV_HASH);
  assert.equal(entry.archived, false);
  assert.match(entry.hash, /^[0-9a-f]{64}$/);
  assert.equal(verifyRenderLedger(chain), -1);
});

test('appendRender chains each entry to the previous hash and verify passes', () => {
  const chain = appendRender([], renderRecord());
  const longer = appendRender(chain, renderRecord());
  assert.equal(longer.length, 2);
  assert.equal(longer[1].index, 1);
  assert.equal(longer[1].prevHash, longer[0].hash);
  assert.equal(verifyRenderLedger(longer), -1);
  // Append-only: the input chain is never mutated, nothing is dropped.
  assert.equal(chain.length, 1);
});

test('appendRender defaults actor, action, and at for live appends', () => {
  const chain = appendRender([], { detail: renderRecord().detail });
  const entry = chain[0];
  assert.equal(entry.actor, 'studio-core');
  assert.equal(entry.action, 'render');
  assert.ok(!Number.isNaN(Date.parse(entry.at)), 'at must be an ISO timestamp');
});

test('a blocked render is recorded too: flag number set, path null', () => {
  const chain = appendRender([], renderRecord({
    mode: 'nsfw',
    verdict: { pass: false, reason: 'ambiguous-age' },
    flagNumber: 'FLAG-0007',
    path: null,
  }));
  assert.equal(chain.length, 1);
  assert.equal(verifyRenderLedger(chain), -1);
});

test('tampering one entry detail breaks verification at that index', () => {
  const chain = appendRender(
    appendRender(appendRender([], renderRecord()), renderRecord()),
    renderRecord(),
  );
  const tampered = chain.map((entry, i) => (
    i === 1 ? { ...entry, detail: { ...entry.detail, model: 'pony-diffusion' } } : entry
  ));
  assert.equal(verifyRenderLedger(chain), -1);
  assert.equal(verifyRenderLedger(tampered), 1);
});

test('rehashing a tampered entry cannot hide the edit — the chain link still breaks', () => {
  const chain = appendRender(
    appendRender(appendRender([], renderRecord()), renderRecord()),
    renderRecord(),
  );
  const tampered = chain.map((entry, i) => {
    if (i !== 1) return entry;
    const detail = { ...entry.detail, verdict: { pass: true, reason: 'tampered' } };
    const hash = sha256(JSON.stringify({
      index: entry.index,
      at: entry.at,
      actor: entry.actor,
      action: entry.action,
      detail,
      prevHash: entry.prevHash,
    }));
    return { ...entry, detail, hash };
  });
  // Entry 1 now hashes to itself, but entry 2's prevHash no longer matches it.
  assert.equal(verifyRenderLedger(tampered), 2);
});

test('a broken index or prevHash link breaks verification', () => {
  const chain = appendRender(
    appendRender(appendRender([], renderRecord()), renderRecord()),
    renderRecord(),
  );
  const badIndex = chain.map((entry, i) => (i === 1 ? { ...entry, index: 5 } : entry));
  assert.equal(verifyRenderLedger(badIndex), 1);
  const badPrev = chain.map((entry, i) => (i === 2 ? { ...entry, prevHash: 'deadbeef' } : entry));
  assert.equal(verifyRenderLedger(badPrev), 2);
});

test('dropping an entry breaks verification — the ledger never deletes', () => {
  const chain = appendRender(
    appendRender(appendRender([], renderRecord()), renderRecord()),
    renderRecord(),
  );
  const dropped = [chain[0], chain[2]];
  assert.equal(verifyRenderLedger(dropped), 1);
});

test('archive flags never delete an entry and never break the chain', () => {
  const chain = appendRender(
    appendRender(appendRender([], renderRecord()), renderRecord()),
    renderRecord(),
  );
  const archived = archiveRender(chain, 1);
  assert.equal(archived.length, 3); // nothing removed
  assert.equal(archived[0].archived, false);
  assert.equal(archived[1].archived, true); // flagged, not deleted
  assert.equal(archived[2].archived, false);
  assert.equal(verifyRenderLedger(archived), -1); // archive is metadata, not tampering
  assert.equal(chain[1].archived, false); // the original chain is untouched
});

test('archiveRender refuses an index outside the chain', () => {
  const chain = appendRender([], renderRecord());
  assert.throws(() => archiveRender(chain, 1), /index/i);
  assert.throws(() => archiveRender(chain, -1), /index/i);
});

test('verifyRenderLedger accepts an empty chain', () => {
  assert.equal(verifyRenderLedger([]), -1);
});
