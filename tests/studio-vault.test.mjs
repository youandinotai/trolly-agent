// TDD RED: PIN vault with idle timer for the in-house generation studio.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createVault } from '../src/lib/studio-vault.ts';

// Deterministic monotonic clock: the vault reads time only through now(),
// so tests advance it by hand instead of waiting on real timers.
function makeClock(startMs = 1_000_000) {
  let t = startMs;
  return {
    now: () => t,
    advance(ms) {
      t += ms;
      return t;
    },
  };
}

test('unlock works with the correct PIN', () => {
  const clock = makeClock();
  const vault = createVault({ idleMs: 120000, now: clock.now });
  vault.setPin('4321');
  assert.equal(vault.isUnlocked(), false);
  assert.equal(vault.unlock('4321'), true);
  assert.equal(vault.isUnlocked(), true);
});

test('unlock fails with a wrong PIN', () => {
  const vault = createVault({ idleMs: 120000, now: makeClock().now });
  vault.setPin('4321');
  assert.equal(vault.unlock('1111'), false);
  assert.equal(vault.isUnlocked(), false);
});

test('relocks after idleMs with zero activity', () => {
  const clock = makeClock();
  const vault = createVault({ idleMs: 120000, now: clock.now });
  vault.setPin('4321');
  assert.equal(vault.unlock('4321'), true);

  clock.advance(119999);
  assert.equal(vault.isUnlocked(), true);
  clock.advance(1); // exactly idleMs since the unlock, and no touch() in between
  assert.equal(vault.isUnlocked(), false); // a forgotten unlock does not survive
  // Nothing was deleted: the PIN still opens the vault again.
  assert.equal(vault.unlock('4321'), true);
});

test('lock() is immediate', () => {
  const clock = makeClock();
  const vault = createVault({ idleMs: 120000, now: clock.now });
  vault.setPin('4321');
  assert.equal(vault.unlock('4321'), true);
  vault.lock();
  assert.equal(vault.isUnlocked(), false); // immediately, with no clock advance
});

test('touch() keeps the vault open by extending the idle deadline', () => {
  const clock = makeClock();
  const vault = createVault({ idleMs: 120000, now: clock.now });
  vault.setPin('4321');
  assert.equal(vault.unlock('4321'), true);

  clock.advance(100000);
  vault.touch(); // activity resets the countdown
  clock.advance(100000); // only 100 s since the touch
  assert.equal(vault.isUnlocked(), true);
  clock.advance(20000); // now exactly idleMs since the touch
  assert.equal(vault.isUnlocked(), false);
});

test('setPin replaces the PIN and relocks fail-closed', () => {
  const vault = createVault({ idleMs: 120000, now: makeClock().now });
  vault.setPin('1111');
  assert.equal(vault.unlock('1111'), true);
  vault.setPin('2222');
  assert.equal(vault.isUnlocked(), false); // a new PIN has never been entered
  assert.equal(vault.unlock('1111'), false);
  assert.equal(vault.unlock('2222'), true);
});

test('unlock before any PIN is set fails closed, and an empty PIN is refused', () => {
  const vault = createVault({ idleMs: 120000, now: makeClock().now });
  assert.equal(vault.unlock(''), false);
  assert.equal(vault.isUnlocked(), false);
  assert.throws(() => vault.setPin(''), /PIN/);
});

test('touch() while locked cannot open the vault', () => {
  const vault = createVault({ idleMs: 120000, now: makeClock().now });
  vault.setPin('4321');
  vault.touch();
  assert.equal(vault.isUnlocked(), false);
});

test('touch() cannot revive an already-expired vault', () => {
  const clock = makeClock();
  const vault = createVault({ idleMs: 120000, now: clock.now });
  vault.setPin('4321');
  assert.equal(vault.unlock('4321'), true);

  clock.advance(120001); // idle elapsed with no reads and no activity
  vault.touch(); // a stray input after the deadline must not reopen the window
  assert.equal(vault.isUnlocked(), false);
  assert.equal(vault.unlock('4321'), true); // the PIN still works — nothing deleted
});

// --- unlock-while-open semantics -------------------------------------------

test('unlock while already open with the correct PIN refreshes the idle deadline', () => {
  const clock = makeClock();
  const vault = createVault({ idleMs: 120000, now: clock.now });
  vault.setPin('4321');
  assert.equal(vault.unlock('4321'), true); // open at t=0

  clock.advance(100000);
  assert.equal(vault.unlock('4321'), true); // correct PIN while open: activity
  clock.advance(100000); // only 100 s since the refresh
  assert.equal(vault.isUnlocked(), true);
  clock.advance(20000); // exactly idleMs since the refresh
  assert.equal(vault.isUnlocked(), false);
});

test('unlock while already open with a wrong PIN does not refresh the idle deadline', () => {
  const clock = makeClock();
  const vault = createVault({ idleMs: 120000, now: clock.now });
  vault.setPin('4321');
  assert.equal(vault.unlock('4321'), true); // open at t=0

  clock.advance(100000);
  assert.equal(vault.unlock('1111'), true); // wrong PIN: still "open", but no activity
  clock.advance(20000); // exactly idleMs since the real unlock — the typo extended nothing
  assert.equal(vault.isUnlocked(), false);
});
