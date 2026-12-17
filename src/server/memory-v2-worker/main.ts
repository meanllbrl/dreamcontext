/**
 * The memory V2 activation worker's entry (plan hafiza-v2-ayar C5): its own bundle,
 * dist/memory-v2-worker.js (tsup.config.ts), forked by the dashboard server for ONE press and gone
 * when it answers. Its own pid holds the press's locks, so a worker killed mid-press leaves locks
 * the server (and the next press) reclaim by pid liveness.
 */

import { lockHolderPid, releaseFileLock } from '../../lib/file-lock.js';
import { memoryV2LockPath } from '../../lib/memory-version.js';
import { autoSleepLockPath } from '../../lib/auto-sleep-runner.js';
import { activateMemoryV2, stoppedMessage } from '../../lib/memory-v2-activate.js';
import { isActivateArgs, type FromWorker, type ToWorker } from './protocol.js';

/** The brain this worker is pressing, once it has one. */
let pressing: string | null = null;

/**
 * Give back the locks THIS process holds before it exits outside the press's own `finally` (the
 * server went away). Left behind, the auto-sleep lock would read as held for up to its age limit
 * (70 min) with nobody left to reclaim it. A lock another pid holds is never touched.
 */
function releaseOwnLocks(): void {
  if (!pressing) return;
  for (const lock of [autoSleepLockPath(pressing), memoryV2LockPath(pressing)]) {
    try { if (lockHolderPid(lock) === process.pid) releaseFileLock(lock); } catch { /* the pid rule reclaims it */ }
  }
}

// The server went away (any way at all): never outlive it. A press stopped here is finished by
// the next press (D6: every pre-mark write is inert, the post-mark steps heal).
process.on('disconnect', () => { releaseOwnLocks(); process.exit(0); });

function post(msg: FromWorker): void {
  if (!process.connected) return;
  try { process.send?.(msg); } catch { /* the channel closed: the disconnect handler ends us */ }
}

let busy = false;

process.on('message', (raw: ToWorker) => {
  if (!raw || typeof raw !== 'object') return;
  if (raw.t === 'shutdown') { releaseOwnLocks(); process.exit(0); }
  if (raw.t !== 'activate' || busy) return;
  busy = true;
  if (!isActivateArgs(raw.args)) {
    post({ t: 'result', result: { ok: false, code: 'failed', message: stoppedMessage('bad arguments') } });
    setImmediate(() => process.exit(0));
    return;
  }
  const a = raw.args;
  pressing = a.root;
  void activateMemoryV2(a.root, { by: a.by, press: a.press, ...(a.home ? { home: a.home } : {}), ...(a.now ? { now: new Date(a.now) } : {}) })
    .then((result) => { post({ t: 'result', result }); })
    .catch((err: unknown) => {
      post({ t: 'result', result: { ok: false, code: 'failed', message: stoppedMessage(err instanceof Error ? err.name : 'error') } });
    })
    .finally(() => { setImmediate(() => process.exit(0)); });
});

post({ t: 'ready', pid: process.pid });
