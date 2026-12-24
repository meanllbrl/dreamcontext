import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cleanUp, deadPid, fakeGit, git, temp } from '../setup/two-macs.js';
import * as gitLib from '../../src/lib/git-sync/git.js';
import {
  FOREIGN_GRACE_MS, RUN_LIMIT_MS, ensureSyncStateDir, extendLease, gitChildPath, holdRun, inFreshScope, judgeLock, leftoverPath, liveGitChild, processInfo, readSyncLock, runGit,
  syncLockPath, syncLogPath, syncStateDir, tryHold,
  type LockInfo, type ProcInfo,
} from '../../src/lib/git-sync/sync-run.js';
import { tryHoldSync, withSyncRun } from '../../src/lib/git-sync/sync-hold.js';

const SRC = join(__dirname, '../../src/lib');
const children: ChildProcess[] = [];

afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  delete process.env.DREAMCONTEXT_SYNC_LIMIT_MS;
  cleanUp();
});

/** A repo with a brain folder. */
function brain(): { repo: string; root: string } {
  const repo = temp('dc-run-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'a@dreamcontext.local');
  git(repo, 'config', 'user.name', 'A');
  const root = join(repo, '_dream_context');
  mkdirSync(join(root, 'state', '.brain-merge'), { recursive: true });
  ensureSyncStateDir(root);
  writeFileSync(join(repo, 'x.txt'), 'x\n');
  return { repo, root };
}

function putLock(root: string, l: Partial<LockInfo>): LockInfo {
  const lock = { pid: deadPid(), at: Date.now() - 1000, runId: 'dead0001', startedAt: Date.now() - 1000, leaseUntil: Date.now() + 60_000, stage: 'landing', kind: 'sync auto', ...l } as LockInfo;
  writeFileSync(syncLockPath(root), JSON.stringify(lock));
  return lock;
}

const announce = (root: string, pid: number, runId: string, at = Date.now()): void => writeFileSync(gitChildPath(root), JSON.stringify({ pid, runId, at }));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** A real git that stays until it is ended. */
async function longGit(repo: string): Promise<ChildProcess> {
  const c = spawn('git', ['cat-file', '--batch'], { cwd: repo, stdio: ['pipe', 'ignore', 'ignore'] });
  children.push(c);
  await new Promise((r) => { setTimeout(r, 300); });
  return c;
}

describe('the lock: who may take it (C2, every row)', () => {
  const now = 1_800_000_000_000;
  const lease = (l: Partial<LockInfo> = {}): LockInfo => ({ pid: 4242, at: now - 1000, runId: 'r', startedAt: now - 1000, leaseUntil: now + 1000, ...l });
  const proc = (p: Partial<ProcInfo> = {}): ProcInfo => ({ alive: true, startedAt: now - 5_000_000_000, command: 'node /x/dist/index.js brain sync', ...p });
  const old = (at: number): LockInfo => ({ pid: 4242, at });

  it('a dead pid, or a pid that started after the lock was taken: taken at once, at any age', () => {
    expect(judgeLock(lease(), proc({ alive: false }), now)).toEqual({ do: 'take' });
    expect(judgeLock(lease({ startedAt: now - 60_000 }), proc({ startedAt: now - 10_000 }), now)).toEqual({ do: 'take' });
    expect(judgeLock(old(now - 1000), proc({ alive: false }), now)).toEqual({ do: 'take' });
  });
  it('alive inside its lease: refused, whatever it is', () => {
    expect(judgeLock(lease(), proc(), now)).toEqual({ do: 'refuse' });
    expect(judgeLock(lease(), proc({ command: 'dreamcontext-server' }), now)).toEqual({ do: 'refuse' });
  });
  it('a sync command over its lease: a second look, then ended', () => {
    for (const command of ['node i.js brain sync --json', 'node i.js brain team-fetch', 'node i.js sleep sync-after']) {
      expect(judgeLock(lease({ leaseUntil: now - 1 }), proc({ command }), now)).toEqual({ do: 'take-after-look', end: true });
    }
  });
  it('any other process over its lease (the desktop server): never ended, taken 10 minutes later', () => {
    const p = proc({ command: 'node i.js dashboard' });
    expect(judgeLock(lease({ leaseUntil: now - 1 }), p, now)).toEqual({ do: 'refuse' });
    expect(judgeLock(lease({ leaseUntil: now - FOREIGN_GRACE_MS - 1 }), p, now)).toEqual({ do: 'take-after-look', end: false });
    expect(judgeLock(lease({ leaseUntil: now - FOREIGN_GRACE_MS - 1 }), proc({ command: null }), now)).toEqual({ do: 'take-after-look', end: false });
  });
  it('an older version\'s lock: refused for an hour; then a sync is ended, the app never', () => {
    expect(judgeLock(old(now - RUN_LIMIT_MS + 1000), proc(), now)).toEqual({ do: 'refuse' });
    expect(judgeLock(old(now - RUN_LIMIT_MS - 1000), proc(), now)).toEqual({ do: 'take-after-look', end: true });
    expect(judgeLock(old(now - RUN_LIMIT_MS - 1000), proc({ command: 'node i.js dashboard' }), now)).toEqual({ do: 'refuse', oldApp: true });
  });
});

describe('the lock: taking and losing it', () => {
  it('names the holder when refused, and leaves its lock alone', async () => {
    const { root } = brain();
    const c = spawn('sleep', ['60']); children.push(c);
    putLock(root, { pid: c.pid!, startedAt: Date.now() + 1000, stage: 'merge', command: 'show', file: 'a.md' });
    const r = await withSyncRun(root, { kind: 'test' }, () => 1);
    expect(r).toMatchObject({ ok: false });
    expect((r as { note: string }).note).toMatch(new RegExp(`pid ${c.pid}, since .*at merge \\(git show a\\.md\\)`));
    expect(readSyncLock(root)?.runId).toBe('dead0001');
    expect(alive(c.pid!)).toBe(true);
  });

  it('two takers of one dead lock: one works, the other is refused', async () => {
    const { root } = brain();
    putLock(root, {});
    let inside = 0; let most = 0;
    const work = async (): Promise<void> => { inside += 1; most = Math.max(most, inside); await new Promise((r) => { setTimeout(r, 100); }); inside -= 1; };
    const rs = await Promise.all([1, 2, 3, 4].map(() => withSyncRun(root, { kind: 'test' }, work)));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(most).toBe(1);
    expect(existsSync(syncLockPath(root))).toBe(false);
    expect(readdirSync(join(root, 'state', '.brain-merge')).filter((n) => /^\.lock/.test(n))).toEqual([]);
  });

  it('a run whose lock was taken over stops at its next call and never removes the new lock', async () => {
    const { repo, root } = brain();
    const r = withSyncRun(root, { kind: 'test' }, () => {
      runGit(repo, ['add', 'x.txt']);
      putLock(root, { runId: 'other001', pid: process.pid });
      // A swallower must not read the loss as "nothing there".
      expect(() => gitLib.listConflictedFiles(repo)).toThrow(/lock/i);
      runGit(repo, ['commit', '-qm', 'x']);
    });
    await expect(r).rejects.toThrow(/lock/i);
    expect(readSyncLock(root)?.runId).toBe('other001');
    expect(() => git(repo, 'rev-parse', '--verify', 'HEAD')).toThrow();
  });

  it('a git child that starts after a takeover writes nothing', async () => {
    const { repo, root } = brain();
    const r = withSyncRun(root, { kind: 'test' }, () => {
      runGit(repo, ['add', 'x.txt'], {
        // Read after the run checked its lock and just before git starts: the takeover falls in between.
        get env() { putLock(root, { runId: 'other001', pid: process.pid }); return process.env; },
      });
    });
    await expect(r).rejects.toThrow(/lock/i);
    expect(git(repo, 'ls-files')).toBe('');
  });

  it('a model that thinks for 170 s keeps the lock: the step announces its own limit', async () => {
    const { repo, root } = brain();
    await withSyncRun(root, { kind: 'sync auto' }, () => {
      runGit(repo, ['status', '--porcelain']);
      extendLease('notes', 180_000);
      const lock = readSyncLock(root)!;
      const me = processInfo(process.pid);
      expect(lock.stage).toBe('notes');
      expect(judgeLock(lock, me, Date.now() + 170_000, -1).do).toBe('refuse');
      // Long past it, a process that is no sync command of ours is taken over, never ended.
      const over = judgeLock(lock, { ...me, command: '/Applications/dreamcontext.app' }, Date.now() + 180_000 + FOREIGN_GRACE_MS + 120_000, -1);
      expect(over).toEqual({ do: 'take-after-look', end: false });
    });
  });

  it('waits a holder out when it may', async () => {
    const { root } = brain();
    const first = withSyncRun(root, { kind: 'one' }, () => new Promise((r) => { setTimeout(r, 400); }));
    const second = await withSyncRun(root, { kind: 'two', waitMs: 10_000 }, () => 'ran');
    expect(second).toEqual({ ok: true, value: 'ran' });
    await first;
  });

  it('a server process never waits for the second look; its next try after it takes the lock', async () => {
    const { root } = brain();
    const c = spawn('sleep', ['60']); children.push(c);
    putLock(root, { pid: c.pid!, startedAt: Date.now() + 1000, leaseUntil: Date.now() - FOREIGN_GRACE_MS - 1000 });
    // The look is ten minutes away: a try that waited for it would never come back here. (A short one,
    // 300 ms, could fall due between two tries: each asks `ps`, which alone may take longer.)
    const far = { kind: 'button', mayWait: false, lookMs: 600_000 };
    expect((await withSyncRun(root, far, () => 1)).ok).toBe(false);
    expect((await withSyncRun(root, far, () => 1)).ok).toBe(false);
    expect(tryHoldSync(root, far, () => 1)).toBeNull();
    // Once it is due, the next try takes the lock.
    expect((await withSyncRun(root, { ...far, lookMs: 0 }, () => 1)).ok).toBe(true);
    expect(alive(c.pid!)).toBe(true); // never signalled
  });
});

describe('the lock covers the holder\'s git child (settled: r3-critic-4, r3-edge-cases-4)', () => {
  it('a dead run\'s git still writing is waited for until its limit, then ended, before anything runs', async () => {
    const { repo, root } = brain();
    const c = await longGit(repo);
    announce(root, c.pid!, 'dead0001');
    putLock(root, { leaseUntil: Date.now() + 1200 });
    const t0 = Date.now();
    let during = true;
    const r = await withSyncRun(root, { kind: 'test' }, () => { during = alive(c.pid!) && c.exitCode === null && c.signalCode === null; return Date.now() - t0; });
    expect(r.ok).toBe(true);
    expect((r as { value: number }).value).toBeGreaterThan(900);
    expect(during).toBe(false);
  });

  it('one that ends by itself is not waited for longer', async () => {
    const { repo, root } = brain();
    const c = await longGit(repo);
    announce(root, c.pid!, 'dead0001');
    putLock(root, { leaseUntil: Date.now() + 60_000 });
    setTimeout(() => c.stdin!.end(), 400);
    expect((await withSyncRun(root, { kind: 'test' }, () => 1)).ok).toBe(true);
    expect(c.signalCode).toBeNull();
  });

  it('a caller that may not wait answers busy, ends nothing and gives the dead lock back', async () => {
    const { repo, root } = brain();
    const c = await longGit(repo);
    announce(root, c.pid!, 'dead0001');
    putLock(root, {});
    expect((await withSyncRun(root, { kind: 'button', mayWait: false }, () => 1)).ok).toBe(false);
    expect(tryHoldSync(root, { kind: 'app data' }, () => 1)).toBeNull();
    expect(readSyncLock(root)?.runId).toBe('dead0001');
    expect(alive(c.pid!)).toBe(true);
  });

  it('whatever is not proven to be that run\'s git is neither waited for nor signalled', async () => {
    const { repo, root } = brain();
    const other = spawn('sleep', ['60']); children.push(other);
    const g = await longGit(repo);
    const cases: [string, () => void][] = [
      ['a living program that is not git', () => announce(root, other.pid!, 'dead0001')],
      ['the git of another run', () => announce(root, g.pid!, 'other001')],
      ['a git that started long after the announcement', () => announce(root, g.pid!, 'dead0001', Date.now() - 60_000)],
      ['a text nobody can read', () => writeFileSync(gitChildPath(root), '{"pid":')],
    ];
    for (const [what, put] of cases) {
      putLock(root, { leaseUntil: Date.now() + 30_000 });
      put();
      const t0 = Date.now();
      expect((await withSyncRun(root, { kind: 'test' }, () => 1)).ok, what).toBe(true);
      expect(Date.now() - t0, what).toBeLessThan(5_000);
    }
    expect(alive(other.pid!)).toBe(true);
    expect(alive(g.pid!)).toBe(true);
  });

  it('unknown is "not ours" (no start time, no command)', () => {
    const { root } = brain();
    announce(root, 4242, 'dead0001');
    const probe = (p: Partial<ProcInfo>) => (): ProcInfo => ({ alive: true, startedAt: Date.now() - 1000, command: '/usr/bin/git add', ...p });
    expect(liveGitChild(root, 'dead0001', probe({}))).toBe(4242);
    expect(liveGitChild(root, 'dead0001', probe({ command: "/bin/sh -c printf … dc-git /x" }))).toBe(4242);
    expect(liveGitChild(root, 'dead0001', probe({ startedAt: null }))).toBeNull();
    expect(liveGitChild(root, 'dead0001', probe({ command: null }))).toBeNull();
    expect(liveGitChild(root, 'dead0001', probe({ command: '/opt/gitea/gitea web' }))).toBeNull();
    expect(liveGitChild(root, undefined, probe({}))).toBeNull();
  });
});

describe('what a cut run leaves behind is always written down', () => {
  /** A git that is ended by its limit while it holds `index.lock`. */
  const stuck = (repo: string): ReturnType<typeof fakeGit> => fakeGit(`if [ "$sub" = add ]; then : > "${join(repo, '.git/index.lock')}"; exec sleep 60; fi`);
  const from = (root: string): number => (JSON.parse(readFileSync(leftoverPath(root), 'utf-8')) as { from: number }).from;
  const add = (repo: string) => (): string => runGit(repo, ['add', 'x.txt']);

  it.each([
    ['the opening recovery', async (repo: string, root: string) => { await holdRun(root, { kind: 'test' }, () => { add(repo)(); return { done: true }; }, () => 1); }],
    ['the opening recovery of a holder that never waits', async (repo: string, root: string) => { tryHold(root, { kind: 'test' }, () => { add(repo)(); return { done: true }; }, () => 1); }],
    ['the work of a holder that never waits', async (repo: string, root: string) => { tryHold(root, { kind: 'test' }, () => ({ done: true }), add(repo)); }],
    ['a scope of its own, in a run that ends well', async (repo: string, root: string) => { await holdRun(root, { kind: 'test' }, () => ({ done: true }), () => { try { inFreshScope('boards', add(repo)); } catch { /* reported on its own */ } }); }],
  ] as const)('%s', async (_n, run) => {
    const { repo, root } = brain();
    const fake = stuck(repo);
    process.env.DREAMCONTEXT_SYNC_LIMIT_MS = '700';
    fake.on();
    const t0 = Date.now();
    try {
      await run(repo, root).catch(() => {});
      expect(existsSync(syncLockPath(root))).toBe(false);
      expect(from(root)).toBeGreaterThanOrEqual(t0 - 1_000);
      expect(from(root)).toBeLessThanOrEqual(Date.now());
      // An earlier run's mark is older still: that one counts.
      writeFileSync(leftoverPath(root), JSON.stringify({ from: t0 - 5_000 }));
      await run(repo, root).catch(() => {});
      expect(from(root)).toBe(t0 - 5_000);
    } finally { fake.off(); delete process.env.DREAMCONTEXT_SYNC_LIMIT_MS; }
    // The next holder clears it, once it rests.
    const old = new Date(Date.now() - 60_000);
    writeFileSync(leftoverPath(root), JSON.stringify({ from: old.getTime() - 1_000 }));
    utimesSync(join(repo, '.git/index.lock'), old, old);
    expect((await withSyncRun(root, { kind: 'test' }, () => runGit(repo, ['add', 'x.txt']))).ok).toBe(true);
    expect(git(repo, 'ls-files').trim()).toBe('x.txt');
    expect(existsSync(leftoverPath(root))).toBe(false);
  });

  it('a lock with times no sync writes holds nothing', () => {
    const now = 1_800_000_000_000;
    const launchd: ProcInfo = { alive: true, startedAt: now - 5_000_000_000, command: '/sbin/launchd' };
    for (const l of [{ at: now, startedAt: now, leaseUntil: now + 1e12 }, { at: now + 1e12, startedAt: now + 1e12, leaseUntil: now + 1000 }, { at: now + 1e12 }]) {
      expect(judgeLock({ pid: 1, ...l } as LockInfo, launchd, now)).toEqual({ do: 'take-after-look', end: false });
    }
  });

  it('its own state is in the checkout\'s git folder: no commit writes there, it moves with the folder, a linked worktree has its own', () => {
    const { repo: made } = brain();
    const repo = realpathSync(made);
    const root = join(repo, '_dream_context');
    expect(syncStateDir(root)).toBe(join(repo, '.git', 'dreamcontext-sync'));
    git(repo, 'add', 'x.txt'); git(repo, 'commit', '-qm', 'x');
    const wt = join(temp('dc-wt-'), 'w');
    git(repo, 'worktree', 'add', '-q', wt);
    const own = join(git(wt, 'rev-parse', '--absolute-git-dir').trim(), 'dreamcontext-sync');
    expect(realpathSync(dirname(syncStateDir(join(wt, '_dream_context'))))).toBe(realpathSync(dirname(own)));
    // A brain in a folder of the repo, and one in no repo at all.
    mkdirSync(join(repo, 'sub'));
    expect(syncStateDir(join(repo, 'sub', '_dream_context'))).toBe(join(repo, '.git', 'dreamcontext-sync'));
    expect(syncStateDir(join(temp('dc-none-'), '_dream_context'))).toContain(join('.dreamcontext', 'local'));
  });
});

describe('runGit: every call has an end', () => {
  it('a git that never answers fails the whole run: no later call of it works, the lock goes, the log names it', async () => {
    const { repo, root } = brain();
    const fake = fakeGit('[ "$sub" = status ] && exec sleep 60');
    process.env.DREAMCONTEXT_SYNC_LIMIT_MS = '700';
    fake.on();
    try {
      const r = withSyncRun(root, { kind: 'test' }, () => {
        expect(() => runGit(repo, ['status', '--porcelain'], { file: 'the folder' })).toThrow(/timed out/);
        expect(() => gitLib.listConflictedFiles(repo)).toThrow(/timed out/);
        expect(() => runGit(repo, ['add', 'x.txt'])).toThrow(/timed out/);
        return 'swallowed';
      });
      await expect(r).rejects.toThrow(/timed out/);
    } finally { fake.off(); }
    expect(git(repo, 'ls-files')).toBe('');
    expect(existsSync(syncLockPath(root))).toBe(false);
    expect(readFileSync(syncLogPath(root), 'utf-8')).toMatch(/TIMEOUT at start: git status the folder/);
  });

  it('a scope of its own fails alone (the board exchange beside a waiting merge)', async () => {
    const { repo, root } = brain();
    const fake = fakeGit('[ "$sub" = hash-object ] && exec sleep 60');
    process.env.DREAMCONTEXT_SYNC_LIMIT_MS = '700';
    fake.on();
    try {
      const r = await withSyncRun(root, { kind: 'test' }, () => {
        expect(() => inFreshScope('boards', () => runGit(repo, ['hash-object', 'x.txt']))).toThrow(/timed out/);
        return runGit(repo, ['rev-parse', '--is-inside-work-tree']).trim();
      });
      expect(r).toEqual({ ok: true, value: 'true' });
    } finally { fake.off(); }
  });

  it('bytes reach git through a file, whatever their size, and leave nothing behind', () => {
    const { repo } = brain();
    const big = Buffer.alloc(3 * 1024 * 1024, 'a');
    expect(runGit(repo, ['hash-object', '--stdin'], { stdin: big }).trim()).toMatch(/^[0-9a-f]{40}$/);
  });

  it('a run log over 1 MB rotates', async () => {
    const { root } = brain();
    writeFileSync(syncLogPath(root), 'x'.repeat(1024 * 1024 + 1));
    await withSyncRun(root, { kind: 'test' }, () => 1);
    expect(statSync(`${syncLogPath(root)}.1`).size).toBeGreaterThan(1024 * 1024);
    expect(statSync(syncLogPath(root)).size).toBeLessThan(4096);
  });

  it('an old lock nobody can read is taken, a fresh one is not', async () => {
    const { root } = brain();
    writeFileSync(syncLockPath(root), 'garbage');
    expect((await withSyncRun(root, { kind: 'test' }, () => 1)).ok).toBe(false);
    const t = new Date(Date.now() - 60 * 60_000);
    utimesSync(syncLockPath(root), t, t);
    expect((await withSyncRun(root, { kind: 'test' }, () => 1)).ok).toBe(true);
  });
});

describe('one door to git (criterion 17)', () => {
  it('no file of the sync starts a process of its own or feeds one through `input`', () => {
    for (const f of readdirSync(join(SRC, 'git-sync')).filter((n) => n.endsWith('.ts'))) {
      const text = readFileSync(join(SRC, 'git-sync', f), 'utf-8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '');
      if (!/from 'node:child_process'/.test(text)) continue;
      expect(['git.ts', 'sync-run.ts']).toContain(f);
      expect(text, f).not.toMatch(/\binput:/);
      // Outside a sync, each with an end of its own: the dashboard's polled read, "is git here", and the clone.
      if (f === 'git.ts') expect(text.match(/\b(?:execFileSync|spawnSync|execFile|spawn)\(\s*'git'/g)).toHaveLength(3);
    }
  });
});
