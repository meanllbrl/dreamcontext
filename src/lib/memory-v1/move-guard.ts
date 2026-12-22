import { acquireFileLock, lockHolderPid, reclaimDeadHolderLock, releaseFileLock } from '../file-lock.js';
import { memoryV2LockPath } from '../memory-version.js';

/**
 * `sleep start` and a press of "Move to V2" never overlap (plan hafiza-v2-ayar D6.2, Build notes).
 * The press holds `state/.locks/memory-v2.lock` for its whole run; `sleep start` refuses while a
 * live process holds it, and holds it itself (no wait) only while it stamps the epoch, so the
 * press's re-check of "is a sleep running" can never miss an epoch being written. Both memory
 * versions run this (a press starts on a V1 brain).
 */

/** What `sleep start` says while a press runs. */
export const MEMORY_MOVING_LINE = 'The memory is moving to V2; try again in a minute.';

/** A press runs longer than this only when its process died (a live holder is never reclaimed). */
const MOVE_LOCK_STALE_MS = 10 * 60_000;

/** A live process holds the move lock now (a dead holder's lock is cleared on the way). Never throws. */
export function memoryMoveInProgress(contextRoot: string): boolean {
  const lock = memoryV2LockPath(contextRoot);
  try {
    if (reclaimDeadHolderLock(lock)) return false;
    return lockHolderPid(lock) !== null || isHeldWithoutPid(lock);
  } catch {
    return false;
  }
}

function isHeldWithoutPid(lock: string): boolean {
  // A lock file with no readable pid is held until it ages out (the same rule every lock follows).
  try {
    if (!acquireFileLock(lock, Date.now(), MOVE_LOCK_STALE_MS, { verifyPidLiveness: true })) return true;
    releaseFileLock(lock);
    return false;
  } catch {
    return false;
  }
}

/**
 * Take the move lock without waiting, for the epoch stamp. Returns its release, or null when a press
 * holds it (the caller refuses with {@link MEMORY_MOVING_LINE}). The release frees only what this
 * call took, once.
 */
export function holdMemoryMoveGuard(contextRoot: string): (() => void) | null {
  const lock = memoryV2LockPath(contextRoot);
  try {
    reclaimDeadHolderLock(lock);
    if (!acquireFileLock(lock, Date.now(), MOVE_LOCK_STALE_MS, { verifyPidLiveness: true })) return null;
  } catch {
    // The lock folder cannot be written (a read-only brain): nothing can hold it either.
    return () => {};
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (lockHolderPid(lock) === process.pid) releaseFileLock(lock);
  };
}
