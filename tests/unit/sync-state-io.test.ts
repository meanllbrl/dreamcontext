/**
 * Plan dev-json-bolme C5: the task sync ledger (`state/.tasks-sync.json`, `state/.tasks-queue.json`) is read
 * strictly and written atomically. A torn file (changed in the last 60 s, not parsing) makes every writer
 * throw `corrupt_ledger` and write nothing; a writer that finishes inside the 3 s wait wins; a dead corrupt
 * file (older) is moved aside with its bytes; the same content is never written twice; N reads = 1 parse.
 * Fixture vault: fictional.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LEDGER_CORRUPT_KEEP, SyncLedger, movedCorruptLedgers, resetSyncStateMemo, setLedgerWaitForTests,
  type QueueOp, type SyncStateFile,
} from '../../src/lib/task-backend/sync-state.js';
import { foldTaskJournals } from '../../src/lib/task-journal-fold.js';
import { _resetMemoClock, memoClockTick, memoLastUsedAt } from '../../src/lib/memo-clock.js';
import { TaskBackendError } from '../../src/lib/task-backend/types.js';

let ctx: string;
const statePath = () => join(ctx, 'state');
const syncPath = () => join(ctx, 'state', '.tasks-sync.json');
const queuePath = () => join(ctx, 'state', '.tasks-queue.json');
const conflicts = () => join(ctx, 'state', '.conflicts');
const text = (data: unknown) => JSON.stringify(data, null, 2) + '\n';

/** A ledger shaped like the real one: many tasks with merge bases, a container and a pending remap. */
function bigState(n = 948): SyncStateFile {
  const tasks: SyncStateFile['tasks'] = {};
  for (let i = 0; i < n; i++) {
    const body = `## Why\n\nOrbit tile ${i} must stay square.\n`.repeat(4);
    tasks[`orbit-tile-${i}`] = { last_synced_at: 1_700_000_000_000 + i, localHash: `h${i}`, base_snapshot: { hash: `b${i}`, body } };
  }
  return { watermark: 1_700_000_500_000, tasks, container: 'list-1', pendingContainerRemap: true } as SyncStateFile;
}

const QUEUE: QueueOp[] = [
  { id: 'op1', kind: 'delete', slug: 'orbit-gone', ts: 10, remoteId: 'R-gone' },
  { id: 'op2', kind: 'push', slug: 'orbit-tile-1', ts: 11 },
];

function writeFull(): { sync: string; queue: string } {
  const sync = text(bigState());
  const queue = text(QUEUE);
  writeFileSync(syncPath(), sync);
  writeFileSync(queuePath(), queue);
  return { sync, queue };
}

/** Half of the full file, written just now: what a reader sees in the middle of an in-place write. */
function tear(path: string, full: string): string {
  const half = full.slice(0, Math.floor(full.length / 2));
  writeFileSync(path, half);
  return half;
}

function age(path: string, ms: number): void {
  const t = (Date.now() - ms) / 1000;
  utimesSync(path, t, t);
}

function expectCorrupt(fn: () => unknown): void {
  let thrown: unknown;
  try { fn(); } catch (err) { thrown = err; }
  expect(thrown).toBeInstanceOf(TaskBackendError);
  expect((thrown as TaskBackendError).code).toBe('corrupt_ledger');
}

let waits = 0;
beforeEach(() => {
  ctx = realpathSync(mkdtempSync(join(tmpdir(), 'dc-ledger-io-')));
  mkdirSync(statePath(), { recursive: true });
  resetSyncStateMemo();
  waits = 0;
  setLedgerWaitForTests(() => { waits++; });
});
afterEach(() => {
  setLedgerWaitForTests(null);
  resetSyncStateMemo();
  vi.restoreAllMocks();
  rmSync(ctx, { recursive: true, force: true });
});

const writers: Array<[string, (l: SyncLedger) => unknown]> = [
  ['updateTaskSync', (l) => l.updateTaskSync('orbit-tile-2', { localHash: 'changed' })],
  ['removeTaskSync', (l) => l.removeTaskSync('orbit-tile-2')],
  ['adoptContainer', (l) => l.adoptContainer('list-2')],
];
const queueWriters: Array<[string, (l: SyncLedger) => unknown]> = [
  ['enqueue', (l) => l.enqueue({ id: 'op9', kind: 'push', slug: 'orbit-tile-9', ts: 20 })],
  ['dequeueFor', (l) => l.dequeueFor('orbit-tile-1', 100)],
];

describe('a torn ledger (changed in the last 60 s, half written)', () => {
  for (const [name, call] of writers) {
    it(`${name} throws corrupt_ledger and writes nothing`, () => {
      const { sync } = writeFull();
      const half = tear(syncPath(), sync);
      expectCorrupt(() => call(new SyncLedger(ctx)));
      expect(readFileSync(syncPath(), 'utf-8')).toBe(half);
      expect(waits).toBeGreaterThan(0);
      expect(existsSync(conflicts()) ? readdirSync(conflicts()) : []).toEqual([]);
    });
  }

  for (const [name, call] of queueWriters) {
    it(`${name} throws corrupt_ledger on a torn queue and writes nothing`, () => {
      const { queue } = writeFull();
      const half = tear(queuePath(), queue);
      expectCorrupt(() => call(new SyncLedger(ctx)));
      expect(readFileSync(queuePath(), 'utf-8')).toBe(half);
    });
  }

  it('pendingDeleteRemoteIds throws on a torn queue, never an empty set (a deleted task must not come back)', () => {
    const { queue } = writeFull();
    tear(queuePath(), queue);
    expectCorrupt(() => new SyncLedger(ctx).pendingDeleteRemoteIds());
  });

  it('the fold leaves the torn ledger and the journal as they are', () => {
    const { sync } = writeFull();
    mkdirSync(join(statePath(), 'journal'), { recursive: true });
    writeFileSync(join(statePath(), 'orbit-tile-2.md'), '---\nid: task_orbit2\nname: Orbit tile 2\nstatus: todo\n---\n## Why\n\nSquare.\n');
    writeFileSync(join(statePath(), 'journal', 'orbit-tile-2.md'), '### 2026-09-03 - Session Update\n- measured the tile grid\n');
    const half = tear(syncPath(), sync);
    const r = foldTaskJournals(ctx, { keepJournals: false });
    expect(r.failed.some((f) => /sync ledger not updated/.test(f.reason))).toBe(true);
    expect(readFileSync(syncPath(), 'utf-8')).toBe(half);
    expect(existsSync(join(statePath(), 'journal', 'orbit-tile-2.md'))).toBe(true);
  });

  it('the status surfaces answer as before and write or move nothing', () => {
    const { sync, queue } = writeFull();
    const halfSync = tear(syncPath(), sync);
    const halfQueue = tear(queuePath(), queue);
    const l = new SyncLedger(ctx);
    expect(l.peekSyncStatus()).toEqual({ watermark: null, tasks: {} });
    expect(l.peekQueueLength()).toBe(0);
    expect(l.peekQueue()).toEqual([]);
    expect(readFileSync(syncPath(), 'utf-8')).toBe(halfSync);
    expect(readFileSync(queuePath(), 'utf-8')).toBe(halfQueue);
    expect(existsSync(conflicts())).toBe(false);
    expect(waits).toBe(0);
  });

  it('a writer finishing inside the wait wins: result = the full file + the one change (bases and remap kept)', () => {
    const { sync } = writeFull();
    tear(syncPath(), sync);
    setLedgerWaitForTests(() => {
      waits++;
      if (waits === 3) writeFileSync(syncPath(), sync);
    });
    new SyncLedger(ctx).updateTaskSync('orbit-tile-2', { localHash: 'changed' });
    const after = JSON.parse(readFileSync(syncPath(), 'utf-8')) as SyncStateFile;
    const want = bigState();
    want.tasks['orbit-tile-2'] = { ...want.tasks['orbit-tile-2'], localHash: 'changed' };
    expect(after).toEqual(want);
    expect(Object.keys(after.tasks)).toHaveLength(948);
    expect(after.pendingContainerRemap).toBe(true);
  });

  it('the same on the queue: an enqueue during the wait lands on the full queue', () => {
    const { queue } = writeFull();
    tear(queuePath(), queue);
    setLedgerWaitForTests(() => { waits++; if (waits === 2) writeFileSync(queuePath(), queue); });
    new SyncLedger(ctx).enqueue({ id: 'op9', kind: 'push', slug: 'orbit-tile-9', ts: 20 });
    expect(JSON.parse(readFileSync(queuePath(), 'utf-8'))).toEqual([...QUEUE, { id: 'op9', kind: 'push', slug: 'orbit-tile-9', ts: 20 }]);
  });
});

describe('a fresh 0-byte ledger', () => {
  for (const [name, call] of [...writers.slice(0, 2), queueWriters[0]]) {
    it(`${name} throws and writes nothing; a full file put in during the wait wins`, () => {
      const { sync, queue } = writeFull();
      const isQueue = name === 'enqueue';
      const path = isQueue ? queuePath() : syncPath();
      writeFileSync(path, '');
      expectCorrupt(() => call(new SyncLedger(ctx)));
      expect(statSync(path).size).toBe(0);

      resetSyncStateMemo();
      waits = 0;
      setLedgerWaitForTests(() => { waits++; if (waits === 2) writeFileSync(path, isQueue ? queue : sync); });
      call(new SyncLedger(ctx));
      if (isQueue) {
        expect(JSON.parse(readFileSync(path, 'utf-8'))).toHaveLength(QUEUE.length + 1);
      } else {
        const after = JSON.parse(readFileSync(path, 'utf-8')) as SyncStateFile;
        expect(Object.keys(after.tasks).length).toBe(name === 'removeTaskSync' ? 947 : 948);
        expect(after.pendingContainerRemap).toBe(true);
      }
    });
  }

  it('only a missing file reads as empty', () => {
    const l = new SyncLedger(ctx);
    expect(l.readSyncState()).toEqual({ watermark: null, tasks: {} });
    expect(l.readQueue()).toEqual([]);
    expect(l.pendingDeleteRemoteIds().size).toBe(0);
  });
});

describe('a dead corrupt ledger (older than 60 s)', () => {
  it('is moved under state/.conflicts with its bytes, and the process starts empty and writes', () => {
    const bad = '{"watermark": 5, "tasks": {"orbit-tile-1": ';
    writeFileSync(syncPath(), bad);
    age(syncPath(), 5 * 60_000);
    const l = new SyncLedger(ctx);
    l.updateTaskSync('orbit-tile-1', { localHash: 'fresh' });
    const moved = movedCorruptLedgers(ctx);
    expect(moved).toHaveLength(1);
    expect(readFileSync(join(conflicts(), moved[0]), 'utf-8')).toBe(bad);
    expect(JSON.parse(readFileSync(syncPath(), 'utf-8'))).toEqual({ watermark: null, tasks: { 'orbit-tile-1': { last_synced_at: 0, localHash: 'fresh' } } });
    expect(waits).toBe(0);
  });

  it('at most 3 moved copies are kept', () => {
    for (let i = 0; i < LEDGER_CORRUPT_KEEP + 2; i++) {
      writeFileSync(queuePath(), `[{"id": "${i}"`);
      age(queuePath(), 5 * 60_000);
      // A distinct millisecond per move (the copy is named by time).
      const until = Date.now() + 2;
      while (Date.now() < until) { /* spin */ }
      new SyncLedger(ctx).enqueue({ id: `op${i}`, kind: 'push', slug: `s${i}`, ts: i });
      rmSync(queuePath());
    }
    expect(readdirSync(conflicts()).filter((f) => f.startsWith('..tasks-queue.json.corrupt-'))).toHaveLength(LEDGER_CORRUPT_KEEP);
  });

  it('is not moved while another sync holds the lock: the call throws', () => {
    const bad = '[{"id": "x"';
    writeFileSync(queuePath(), bad);
    age(queuePath(), 5 * 60_000);
    const rival = new SyncLedger(ctx);
    expect(rival.acquireSyncLock(Date.now(), 3 * 60_000)).toBe(true);
    try {
      expectCorrupt(() => new SyncLedger(ctx).enqueue({ id: 'op9', kind: 'push', slug: 's', ts: 1 }));
      expect(readFileSync(queuePath(), 'utf-8')).toBe(bad);
      expect(movedCorruptLedgers(ctx)).toEqual([]);
    } finally {
      rival.releaseSyncLock();
    }
  });

  it('an old 0-byte file reads as empty and is replaced by the next write, never moved', () => {
    writeFileSync(syncPath(), '');
    age(syncPath(), 5 * 60_000);
    new SyncLedger(ctx).updateTaskSync('orbit-tile-1', { localHash: 'x' });
    expect(movedCorruptLedgers(ctx)).toEqual([]);
    expect(JSON.parse(readFileSync(syncPath(), 'utf-8')).tasks['orbit-tile-1'].localHash).toBe('x');
  });
});

describe('writes and reads of a healthy ledger', () => {
  it('the same content writes nothing (same inode); a change is one atomic write (a new inode, never half a file)', () => {
    const { sync } = writeFull();
    const l = new SyncLedger(ctx);
    const ino = statSync(syncPath()).ino;
    l.updateTaskSync('orbit-tile-2', { localHash: 'h2' }); // same value as on disk
    expect(statSync(syncPath()).ino).toBe(ino);
    expect(readFileSync(syncPath(), 'utf-8')).toBe(sync);

    l.updateTaskSync('orbit-tile-2', { localHash: 'changed' });
    expect(statSync(syncPath()).ino).not.toBe(ino);
    expect(JSON.parse(readFileSync(syncPath(), 'utf-8')).tasks['orbit-tile-2'].localHash).toBe('changed');
    // The temp file went through state/.conflicts and is gone.
    expect(readdirSync(conflicts()).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    const qIno = statSync(queuePath()).ino;
    l.enqueue(QUEUE[0]); // already queued: no write
    l.dequeueFor('nothing-queued', 1_000); // nothing to drop: no write
    expect(statSync(queuePath()).ino).toBe(qIno);
  });

  it('N taskSync calls in a pull loop parse the file once', () => {
    writeFull();
    const l = new SyncLedger(ctx);
    const parse = vi.spyOn(JSON, 'parse');
    for (let i = 0; i < 50; i++) l.taskSync(`orbit-tile-${i}`);
    l.pendingContainerRemap();
    l.peekSyncState();
    const bigParses = parse.mock.calls.filter(([s]) => typeof s === 'string' && s.length > 100_000);
    expect(bigParses).toHaveLength(1);
  });

  it('copies are isolated: editing what a read returned never changes the memo or the file', () => {
    const { sync } = writeFull();
    const l = new SyncLedger(ctx);
    const e = l.taskSync('orbit-tile-3')!;
    e.localHash = 'scribbled';
    const s = l.readSyncState();
    s.tasks['orbit-tile-4'].localHash = 'scribbled';
    s.watermark = 1;
    expect(l.taskSync('orbit-tile-3')!.localHash).toBe('h3');
    expect(l.peekSyncState().tasks['orbit-tile-4'].localHash).toBe('h4');
    expect(l.peekSyncState().watermark).toBe(1_700_000_500_000);
    expect(readFileSync(syncPath(), 'utf-8')).toBe(sync);
  });

  it('a file renamed over by another writer is read again (the stamp changed)', () => {
    writeFull();
    const l = new SyncLedger(ctx);
    expect(l.taskSync('orbit-tile-1')!.localHash).toBe('h1');
    const other = bigState();
    other.tasks['orbit-tile-1'].localHash = 'other-writer';
    writeFileSync(join(statePath(), 'next.json'), text(other));
    // Renamed over, like an atomic writer.
    renameSync(join(statePath(), 'next.json'), syncPath());
    expect(l.taskSync('orbit-tile-1')!.localHash).toBe('other-writer');
  });
});

describe('the parsed ledger is released by the memo clock (hafiza-sureci, idle b1)', () => {
  afterEach(() => { _resetMemoClock(); });

  it('a parse stamps the clock, a hit does not; the quiet-window tick drops it and the next read parses again', () => {
    writeFull();
    _resetMemoClock();
    const l = new SyncLedger(ctx);
    const parse = vi.spyOn(JSON, 'parse');
    const big = () => parse.mock.calls.filter(([s]) => typeof s === 'string' && s.length > 100_000).length;
    l.peekSyncState();
    expect(big()).toBe(1);
    const filled = memoLastUsedAt();
    expect(filled).toBeGreaterThan(0);
    l.taskSync('orbit-tile-1');
    l.peekSyncStatus();
    expect(memoLastUsedAt()).toBe(filled); // polling an unchanged ledger never holds the clock open
    expect(big()).toBe(1);
    expect(memoClockTick(filled + 31 * 60_000)).toBe(true);
    expect(l.taskSync('orbit-tile-1')!.localHash).toBe('h1');
    expect(big()).toBe(2);
  });

  it('after a release the same content still writes nothing (the digest is rebuilt from the re-read)', () => {
    const { sync } = writeFull();
    _resetMemoClock();
    const l = new SyncLedger(ctx);
    l.peekSyncState();
    memoClockTick(memoLastUsedAt() + 31 * 60_000);
    const ino = statSync(syncPath()).ino;
    l.updateTaskSync('orbit-tile-2', { localHash: 'h2' });
    expect(statSync(syncPath()).ino).toBe(ino);
    expect(readFileSync(syncPath(), 'utf-8')).toBe(sync);
  });
});
