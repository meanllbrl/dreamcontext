import { existsSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Acquire an exclusive on-disk lock at `lockPath` via an atomic O_EXCL create
 * (`wx`). At most one holder can succeed across processes — this is the
 * cross-process mutex that an advisory check-then-write on a JSON field cannot
 * provide (two writers can both pass the check before either writes).
 *
 * A crashed holder cannot wedge things forever: a lock whose recorded age
 * exceeds `staleMs` is broken and re-raced (the JSON `at` timestamp first; the
 * file mtime as the fallback for garbage/partial content). This mirrors
 * `SyncLedger.acquireSyncLock`, generalized so the sleep-consolidation start
 * path can reuse the same proven primitive.
 *
 * @returns true if the lock is now held by THIS process; false if a live holder
 *   owns it. `nowMs` is injected so callers and tests stay deterministic.
 *
 * `opts.verifyPidLiveness` (amendment 3, git-sync brain lock) is OPT-IN and
 * additive: when unset, every existing caller keeps today's timestamp-only
 * staleness semantics byte-for-byte. When set, a lock past `staleMs` is only
 * reclaimed after probing the recorded holder PID with `process.kill(pid, 0)`:
 * a slow-but-ALIVE holder (a long real fetch/merge) must never have its lock
 * stolen just because a timer elapsed.
 *   - `ESRCH` (no such process) → holder is dead → proceed to reclaim.
 *   - no throw, or `EPERM` (exists, not ours to signal) → holder is alive →
 *     return false (do NOT reclaim), regardless of age.
 *   - `pid` missing/non-numeric (garbage/mtime-fallback lock) → fall back to
 *     the timestamp-only reclaim so a garbage lock still can't wedge forever.
 */
export function acquireFileLock(
  lockPath: string,
  nowMs: number,
  staleMs: number,
  /** `meta`: extra fields the lock file carries for whoever reads who holds it. */
  /** `throwRefused`: a create refused with no lock file there (EPERM, EACCES, EROFS: a read-only
   *  folder, a sandbox) throws that error instead of reading as "held", so a writer that waits
   *  never reports a refused write as another process writing. Opt-in; every other caller is unchanged. */
  opts?: { verifyPidLiveness?: boolean; meta?: Record<string, string>; throwRefused?: boolean },
): boolean {
  mkdirSync(dirname(lockPath), { recursive: true });
  const tryCreate = (): boolean => {
    try {
      writeFileSync(lockPath, JSON.stringify({ ...opts?.meta, pid: process.pid, at: nowMs }) + '\n', { flag: 'wx' });
      return true;
    } catch (err) {
      if (opts?.throwRefused && (err as NodeJS.ErrnoException)?.code !== 'EEXIST' && !existsSync(lockPath)) throw err;
      return false;
    }
  };
  if (tryCreate()) return true;

  // Lock exists — genuinely held, or left behind by a dead process?
  let heldSince: number | null = null;
  let heldPid: number | null = null;
  try {
    const info = JSON.parse(readFileSync(lockPath, 'utf-8'));
    if (typeof info.at === 'number') heldSince = info.at;
    if (typeof info.pid === 'number' && Number.isFinite(info.pid)) heldPid = info.pid;
  } catch { /* unreadable → fall back to mtime below */ }
  if (heldSince === null) {
    try {
      heldSince = statSync(lockPath).mtimeMs;
    } catch {
      return tryCreate(); // vanished between checks — race resolved by wx
    }
  }
  if (nowMs - heldSince <= staleMs) return false; // genuinely held

  // Stale by age. With verifyPidLiveness + a real PID, don't reclaim out from
  // under a live-but-slow holder — probe it first.
  if (opts?.verifyPidLiveness && heldPid !== null) {
    try {
      process.kill(heldPid, 0); // no throw, or EPERM → process exists → alive
      return false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') return false; // EPERM etc → alive → don't reclaim
      // ESRCH → dead → fall through to reclaim below.
    }
  }

  // Stale: break it, then re-race atomically.
  try { rmSync(lockPath, { force: true }); } catch { /* best-effort */ }
  return tryCreate();
}

/**
 * {@link acquireFileLock} with a bounded spin: retry every `pollMs` until the lock is held or
 * `waitMs` has passed. `waitMs: 0` is a single try — the caller that must NEVER wait (the
 * recall hook's embedding refresh) and the caller that waits (an index build) share one
 * primitive. Resolves true when THIS process now holds the lock.
 */
export async function acquireFileLockWithin(
  lockPath: string,
  opts: {
    waitMs: number;
    staleMs: number;
    pollMs?: number;
    now?: () => number;
    verifyPidLiveness?: boolean;
    /**
     * Wait out a queue that moves: `waitMs` then counts from the last time the lock changed hands
     * (one holder released it and another took it), never longer than `maxWaitMs` in all. Many
     * writers taking turns on one file keep each other waiting longer than `waitMs` without any of
     * them being stuck; a holder that sits still is still given up on after `waitMs`.
     */
    whileMoving?: { maxWaitMs: number };
  },
): Promise<boolean> {
  const now = opts.now ?? Date.now;
  const pollMs = opts.pollMs ?? 25;
  const start = now();
  const waitMs = Math.max(0, opts.waitMs);
  const hardStop = opts.whileMoving ? start + Math.max(waitMs, opts.whileMoving.maxWaitMs) : start + waitMs;
  let deadline = start + waitMs;
  let holder = opts.whileMoving ? lockHolder(lockPath) : null;
  const lockOpts = opts.verifyPidLiveness ? { verifyPidLiveness: true } : undefined;
  for (;;) {
    if (acquireFileLock(lockPath, now(), opts.staleMs, lockOpts)) return true;
    if (opts.whileMoving) {
      const seen = lockHolder(lockPath);
      if (seen !== holder) {
        holder = seen;
        deadline = Math.min(hardStop, now() + waitMs);
      }
    }
    if (now() >= deadline) return false;
    await new Promise((r) => { setTimeout(r, pollMs); });
  }
}

/** Who holds the lock right now, as its file's bytes (pid and time); null when there is none. */
function lockHolder(lockPath: string): string | null {
  try { return readFileSync(lockPath, 'utf-8'); } catch { return null; }
}

/**
 * Release a lock acquired by {@link acquireFileLock}. Best-effort and idempotent
 * — safe to call if the lock is already gone (e.g. a stale-break handed it off).
 */
export function releaseFileLock(lockPath: string): void {
  try { rmSync(lockPath, { force: true }); } catch { /* already gone */ }
}

/**
 * Run `fn` under a short cross-process mutex: a read-modify-write of one JSON or markdown file
 * that parallel runs share. A synchronous bounded wait, then `fn` anyway when `failOpen` (a run's
 * own record must not fail for a lock), else a throw. Always released.
 */
export function withFileLockSync<T>(lockPath: string, fn: () => T, opts: { waitMs?: number; staleMs?: number; failOpen?: boolean } = {}): T {
  const staleMs = opts.staleMs ?? 30_000;
  const deadline = Date.now() + (opts.waitMs ?? 3_000);
  const attempt = (): boolean => acquireFileLock(lockPath, Date.now(), staleMs, { verifyPidLiveness: true });
  let held = attempt();
  while (!held && Date.now() < deadline) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    held = attempt();
  }
  if (!held && !opts.failOpen) throw new Error(`Busy: another process holds ${lockPath}. Try again in a moment.`);
  try {
    return fn();
  } finally {
    if (held) releaseFileLock(lockPath);
  }
}

/**
 * Reclaim a lock whose recorded holder pid is DEAD (ESRCH), whatever its age (AI Team v2 C1-4).
 * Today's staleness is age-first, so a task host killed mid-run would otherwise hold its agent's
 * run lock for the run's whole budget. A live holder (no throw, EPERM), or a lock with no
 * readable pid, is never touched. Returns true when the lock is gone now.
 */
export function reclaimDeadHolderLock(lockPath: string, probe: (pid: number) => void = (pid) => { process.kill(pid, 0); }): boolean {
  let pid: number | null = null;
  try {
    const info = JSON.parse(readFileSync(lockPath, 'utf-8'));
    if (typeof info.pid === 'number' && Number.isFinite(info.pid)) pid = info.pid;
  } catch {
    // missing (already gone) or unreadable (left to the age rule)
    try { statSync(lockPath); } catch { return true; }
    return false;
  }
  if (pid === null) return false;
  try {
    probe(pid);
    return false;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') return false;
  }
  try { rmSync(lockPath, { force: true }); } catch { /* raced */ }
  return true;
}

/** The pid recorded in a lock file, or null (missing, unreadable, no pid). */
export function lockHolderPid(lockPath: string): number | null {
  try {
    const info = JSON.parse(readFileSync(lockPath, 'utf-8'));
    return typeof info.pid === 'number' && Number.isFinite(info.pid) ? info.pid : null;
  } catch {
    return null;
  }
}
