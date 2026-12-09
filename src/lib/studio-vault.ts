/**
 * PIN-gated lock state machine for the in-house generation studio.
 *
 * The vault stores nothing itself — this module is only the lock. A forgotten
 * unlock must never survive a kid or coworker walking by: every read of the
 * lock state applies the idle check first and relocks once `idleMs` has
 * passed with no touch() (or successful unlock). Time is read only through an
 * injectable monotonic clock, so tests drive the idle timer deterministically
 * instead of waiting on real timers.
 *
 * While the vault is open, a repeated unlock reports success, but only the
 * correct PIN refreshes the idle deadline — a mistyped PIN never extends
 * the open window.
 *
 * Nothing is ever deleted: locking only flips state. The PIN survives lock()
 * and idle relocks and keeps opening the vault.
 */

export interface StudioVault {
  /** Attempts to open with the PIN. True when the vault is unlocked after the call. */
  unlock(pin: string): boolean;
  /** Locks immediately — no timer involved. */
  lock(): void;
  /** Records activity, pushing the idle relock deadline out by `idleMs`. */
  touch(): void;
  /** Lock state, with the idle check applied first. */
  isUnlocked(): boolean;
  /** Sets (or replaces) the PIN. Replacing relocks: a new PIN has never been entered. */
  setPin(pin: string): void;
}

export interface StudioVaultOptions {
  /** Milliseconds of idleness that relock the vault. Wired to 120000 (2 min) in studio-core. */
  idleMs: number;
  /** Monotonic clock in milliseconds. Injectable for tests; defaults to Date.now. */
  now?: () => number;
}

export function createVault(opts: StudioVaultOptions): StudioVault {
  const idleMs = Number(opts?.idleMs);
  if (!Number.isFinite(idleMs) || idleMs < 0) {
    throw new Error('Studio vault idleMs must be a non-negative finite number of milliseconds.');
  }
  const clock = opts?.now;
  const now = typeof clock === 'function' ? clock : Date.now;

  let pin: string | null = null;
  let unlocked = false;
  let lastActivity = 0;

  const relockIfIdle = (): void => {
    if (unlocked && now() - lastActivity >= idleMs) {
      unlocked = false;
      lastActivity = 0;
    }
  };

  return {
    setPin(next: string): void {
      const value = String(next ?? '');
      if (value.length === 0) {
        throw new Error('Studio PIN must not be empty.');
      }
      pin = value;
      // Fail-closed: a fresh PIN has never been entered, so the vault relocks.
      unlocked = false;
      lastActivity = 0;
    },
    unlock(candidate: string): boolean {
      relockIfIdle();
      if (unlocked) {
        // Already open. Unlocking again still reports success, but only the
        // correct PIN counts as activity: a mistyped PIN must never refresh
        // the idle deadline and silently extend the open window.
        if (String(candidate ?? '') === pin) {
          lastActivity = now();
        }
        return true;
      }
      if (pin !== null && String(candidate ?? '') === pin) {
        unlocked = true;
        lastActivity = now();
        return true;
      }
      return false;
    },
    lock(): void {
      unlocked = false;
      lastActivity = 0;
    },
    touch(): void {
      // The idle check runs first: activity after the deadline cannot revive
      // an expired vault, and activity while locked cannot open it.
      relockIfIdle();
      if (unlocked) lastActivity = now();
    },
    isUnlocked(): boolean {
      relockIfIdle();
      return unlocked;
    },
  };
}
