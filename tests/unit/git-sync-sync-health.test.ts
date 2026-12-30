import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkBrainSync } from '../../src/cli/commands/doctor.js';
import { readSyncHealth, syncProblems, syncSnapshotLine, waitsToSync } from '../../src/lib/git-sync/sync-health.js';
import { syncLockPath } from '../../src/lib/git-sync/sync-run.js';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { writeBrainLocal } from '../../src/lib/setup-config.js';
import { CODE, bothChanged, cleanUp, cli, ctx, git, noNetwork, openOldMerge, sync, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** What `brain status`, `doctor` and the snapshot say of the sync (criterion 14). */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

const HOUR = 60 * 60_000;
const codes = (repo: string, now?: number): string[] => syncProblems(readSyncHealth(repo, now), now).map((p) => p.code);
const doctor = (repo: string, now?: number): string[] => checkBrainSync(ctx(repo), now).map((r) => `${r.status} ${r.code}`);

/** A living process that is not a sync of ours, over its lease: this test's own parent. */
function stuckLock(m: Macs): void {
  mkdirSync(dirname(syncLockPath(ctx(m.b))), { recursive: true });
  const at = Date.now() - 3 * HOUR;
  writeFileSync(syncLockPath(ctx(m.b)), JSON.stringify({ pid: process.ppid, at, runId: 'stuck001', startedAt: Date.now() - 1000, leaseUntil: Date.now() - HOUR, stage: 'boards', command: 'hash-object', kind: 'sync auto' }));
}

describe('a healthy brain', () => {
  it('nothing is wrong, nothing is said, not even days later when nothing waits', async () => {
    const m = await twoMacs();
    await sync(m.b);
    expect(codes(m.b)).toEqual([]);
    expect(doctor(m.b)).toEqual([]);
    expect(syncSnapshotLine(m.b)).toBeNull();
    const later = Date.now() + 9 * 24 * HOUR;
    expect(codes(m.b, later)).toEqual([]);
    expect(syncSnapshotLine(m.b, later)).toBeNull();
    expect(waitsToSync(m.b)).toBe(false);
  });
});

describe('held files are information, never a problem', () => {
  it('counted in `brain status` and `doctor`; the snapshot is silent and nothing "waits"', async () => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]);
    await sync(m.b);
    expect(readSyncHealth(m.b)).toMatchObject({ held: { count: 1, keptOut: 0 }, unmerged: 0, waits: false });
    expect(codes(m.b)).toEqual([]);
    expect(doctor(m.b)).toEqual(['info doctor/brain-sync-held']);
    expect(syncSnapshotLine(m.b, Date.now() + 9 * 24 * HOUR)).toBeNull();
    expect(cli(m.b, ['brain', 'status']).out).toMatch(/Held files: 1, oldest .* \(the next sleep joins them\)/);
  });
});

describe('a sync that stopped says so', () => {
  it('a stuck lock: who, how long, the way out', async () => {
    const m = await twoMacs();
    stuckLock(m);
    expect(codes(m.b)).toContain('lock');
    expect(doctor(m.b)).toContain('warn doctor/brain-sync-lock');
    expect(syncSnapshotLine(m.b)).toMatch(/^> ⚠ Brain sync: The brain lock is stuck: .*pid \d+/);
    expect(cli(m.b, ['brain', 'status']).out).toContain(`pid ${process.ppid}`);
  });

  it('an open merge an older version left', async () => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]);
    openOldMerge(m.b, { hours: 60 });
    expect(readSyncHealth(m.b)).toMatchObject({ oldMerge: true, unmerged: 1 });
    expect(codes(m.b)).toContain('old-merge');
    expect(doctor(m.b)).toContain('warn doctor/brain-sync-old-merge');
    expect(syncSnapshotLine(m.b)).toContain('A team merge an older version left waits (1 file unmerged)');
  });

  it('something waits and nothing went through for a day', async () => {
    const m = await twoMacs();
    await sync(m.b);
    write(m.b, 'src/x.ts', 'x\n');
    expect(codes(m.b)).toEqual([]);
    const later = Date.now() + 30 * HOUR;
    expect(codes(m.b, later)).toEqual(['not-through']);
    expect(syncSnapshotLine(m.b, later)).toContain('has not gone through for 30 hours');
  });

  it('auto sleep: V1 waiting for its approval again, V2 over its trigger with no sleep for a day', async () => {
    const m = await twoMacs();
    await sync(m.b);
    writeBrainLocal(m.b, { autoSleep: { enabled: true, trigger: 'sleepy', approvedAt: '2026-11-01T00:00:00.000Z', approvedFingerprint: 'an older setup' } } as Parameters<typeof writeBrainLocal>[1]);
    expect(codes(m.b)).toEqual(['auto-sleep']);
    expect(syncSnapshotLine(m.b)).toContain('Auto sleep is on but waits for its approval again');

    writeMemoryV2Mark(ctx(m.b), { by: 'test' });
    writeBrainLocal(m.b, { autoSleep: { enabled: true } } as Parameters<typeof writeBrainLocal>[1]);
    const state = (days: number, score: number): void => writeFileSync(join(ctx(m.b), 'state', '.sleep.json'), JSON.stringify({
      debt: score, sleep_score: score, sessions: Array.from({ length: score }, (_, i) => ({ session_id: `s${i}`, stopped_at: new Date().toISOString(), score: 3 })), bookmarks: [],
      last_consolidated_at: new Date(Date.now() - days * 24 * HOUR).toISOString(),
    }));
    state(0, 200);
    expect(codes(m.b)).toEqual([]);
    state(8, 0);
    expect(codes(m.b)).toEqual([]);
    state(8, 200);
    expect(codes(m.b)).toEqual(['auto-sleep']);
    expect(syncSnapshotLine(m.b)).toContain('no sleep ran for over a day');
  });

  it('what git cannot answer is unknown, never fine', async () => {
    const m = await twoMacs();
    git(m.b, 'update-ref', '-d', 'refs/remotes/origin/main');
    expect(readSyncHealth(m.b)).toMatchObject({ ahead: null, behind: null });
    writeFileSync(join(m.b, '.git/HEAD'), 'garbage\n');
    expect(readSyncHealth(m.b)).toMatchObject({ unmerged: null, waits: null });
  });
});
