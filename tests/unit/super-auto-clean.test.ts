/**
 * Leftovers clean themselves (task biten-super-isi-diski-geri-verir-…, owner yhay77 and
 * 2026-12-20): old branches go (home ones deleted, unmerged old ones bundled first), run scratch
 * under the known root goes, a round is due hourly or at once on low space.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyBranchPrune, branchBackupDir, classifyBranch, planBranchPrune, pruneHomeBundles, restoreBranchFromBundle,
} from '../../src/lib/super/branch-prune.js';
import {
  AUTO_CLEAN_EVERY_MS, LOW_FREE_BYTES, LOW_HELP_BYTES, LOW_RECHECK_MS, autoCleanDue, autoCleanOn, startAutoClean, _stopAutoClean, startCleanJob, readCleanJob, _cleanJobSettled, autoCleanLine, heldBranches, oldRunScratch, runScratchRoot,
} from '../../src/lib/super/auto-clean.js';
import { toRealSpelling } from '../../src/lib/super/worktree-sweep.js';

const DAY = 86_400_000;
const NOW = Date.now();

describe('classifyBranch', () => {
  const g = { checkedOut: new Set(['wt-branch']), held: new Map([['super/live', 'child a is not ended']]) };
  const b = (name: string, ageDays: number, home: 'local' | 'elsewhere' | 'none' | null) => ({ name, sha: 'a'.repeat(40), lastActive: NOW - ageDays * DAY, home });
  it.each([
    ['dev', 30, 'local', 'keep'],
    ['main', 30, 'none', 'keep'],
    ['wt-branch', 30, 'local', 'keep'],
    ['super/live', 30, 'none', 'keep'],
    ['super/fresh', 0.2, 'local', 'keep'],
    ['super/unknown', 30, null, 'keep'],
    ['super/home', 2, 'local', 'delete'],
    // Only a remote or the installed build holds it: never deleted without a copy (review r1).
    ['super/remote-only', 2, 'elsewhere', 'backup-delete'],
    ['super/old', 8, 'none', 'backup-delete'],
    ['super/recent', 3, 'none', 'keep'],
  ] as const)('%s (%sd, home %s) → %s', (name, age, home, want) => {
    expect(classifyBranch(b(name, age, home), g, NOW).action).toBe(want);
  });
});

describe('toRealSpelling (the in-use guard reads lsof\'s real paths)', () => {
  it('turns the root into its real spelling and leaves real-spelled paths alone', () => {
    const root = '/var/folders/ab/T';
    const realRoot = '/private/var/folders/ab/T';
    expect(toRealSpelling('/private/var/folders/ab/T/dreamcontext-runs/x/f', root, realRoot)).toBe('/private/var/folders/ab/T/dreamcontext-runs/x/f');
    expect(toRealSpelling('/var/folders/ab/T/dreamcontext-runs/x/f', root, realRoot)).toBe('/private/var/folders/ab/T/dreamcontext-runs/x/f');
    expect(toRealSpelling('node run.mjs /var/folders/ab/T/a /private/var/folders/ab/T/b', root, realRoot)).toBe('node run.mjs /private/var/folders/ab/T/a /private/var/folders/ab/T/b');
    expect(toRealSpelling('/same/x', '/same', '/same')).toBe('/same/x');
  });
});

describe('autoCleanDue', () => {
  const rec = (agoMs: number, freed = 0, freeAfter: number | null = LOW_FREE_BYTES / 2) => ({ at: NOW - agoMs, bytesFreed: freed, freeAfter });
  it('runs hourly, and early on low space only when a round can help', () => {
    const plenty = LOW_FREE_BYTES * 2;
    const low = LOW_FREE_BYTES / 2;
    expect(autoCleanDue(null, plenty, NOW)).toBe('hourly');
    expect(autoCleanDue(rec(AUTO_CLEAN_EVERY_MS), plenty, NOW)).toBe('hourly');
    expect(autoCleanDue(rec(AUTO_CLEAN_EVERY_MS - 1000), plenty, NOW)).toBeNull();
    // The last round freed something: low space runs again after ten minutes.
    expect(autoCleanDue(rec(LOW_RECHECK_MS, 2 * LOW_HELP_BYTES), low, NOW)).toBe('low-space');
    expect(autoCleanDue(rec(LOW_RECHECK_MS - 1000, 2 * LOW_HELP_BYTES), low, NOW)).toBeNull();
    // It freed nothing and space did not fall: no loop, the hourly round only.
    expect(autoCleanDue(rec(LOW_RECHECK_MS, 0, low), low, NOW)).toBeNull();
    // Space fell since: again.
    expect(autoCleanDue(rec(LOW_RECHECK_MS, 0, low), low - 2 * LOW_HELP_BYTES, NOW)).toBe('low-space');
    expect(autoCleanDue(rec(1000), null, NOW)).toBeNull();
    // A failed round waits for the hourly one, low space or not.
    expect(autoCleanDue({ ...rec(LOW_RECHECK_MS, 0, null), failed: true }, low, NOW)).toBeNull();
    expect(autoCleanDue({ ...rec(AUTO_CLEAN_EVERY_MS, 0, null), failed: true }, low, NOW)).toBe('hourly');
  });
});

describe('the background clean job', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'super-auto-job-')); });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  it('answers at once, refuses a second start while it runs, and writes its result', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => { finish = r; });
    const [a, b] = await Promise.all([
      startCleanJob({ apply: false, home, run: async () => { await gate; return { ok: 1 }; } }),
      startCleanJob({ apply: true, home, run: async () => ({ ok: 2 }) }),
    ]);
    expect([a.started, b.started].sort()).toEqual([false, true]);
    expect((await readCleanJob(home))?.state).toBe('running');
    finish();
    await _cleanJobSettled();
    const j = await readCleanJob(home);
    expect(j?.state).toBe('done');
    expect(j?.result).toEqual({ ok: 1 });
  });
});

describe('heldBranches', () => {
  it('holds the branches of children not ended, asking or live; frees an ended one', () => {
    const records = [{
      vault: 'v', own: true, superId: 'main' as const,
      state: {
        children: {
          a: { branch: 'super/a' },
          b: { branch: 'super/b', lastBranch: 'super/b2', endedAt: 1 },
          c: { branch: 'super/c', endedAt: 1 },
          d: { branch: 'super/d', endedAt: 1 },
        },
        queue: [{ sessionId: 'b', state: 'open' }],
      },
    }];
    const held = heldBranches(records as never, new Map([['d', 'child d runs right now']]));
    expect([...held.keys()].sort()).toEqual(['super/a', 'super/b', 'super/b2', 'super/d']);
  });
});

describe('the branch prune on a real repo', () => {
  let base: string;
  let repo: string;
  let home: string;
  const sh = (args: string[], env: Record<string, string> = {}) => execFileSync('git', args, { cwd: repo, env: { ...process.env, ...env }, encoding: 'utf-8' }).trim();
  const old = (days: number) => { const d = new Date(NOW - days * DAY).toISOString(); return { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d }; };
  const commit = (file: string, days: number) => { writeFileSync(join(repo, file), file); sh(['add', file]); sh(['commit', '-q', '-m', file], old(days)); };
  const ageRef = (branch: string, days: number) => { const t = (NOW - days * DAY) / 1000; utimesSync(join(repo, '.git', 'logs', 'refs', 'heads', ...branch.split('/')), t, t); };

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'super-auto-clean-'));
    repo = join(base, 'repo');
    home = join(base, 'home');
    mkdirSync(repo); mkdirSync(home);
    sh(['init', '-q', '-b', 'main']);
    sh(['config', 'user.email', 't@t']); sh(['config', 'user.name', 't']);
    commit('a', 30);
    sh(['branch', 'dev']);
    // Home: merged into dev, old.
    sh(['checkout', '-q', '-b', 'super/merged', 'main']); commit('m', 20);
    sh(['checkout', '-q', 'dev']); sh(['merge', '-q', '--ff-only', 'super/merged']);
    // Unmerged and old: bundled, then deleted.
    sh(['checkout', '-q', '-b', 'super/old', 'main']); commit('o', 20);
    // Unmerged and recent: kept.
    sh(['checkout', '-q', '-b', 'super/recent', 'main']); commit('r', 3);
    // Checked out in a worktree: kept.
    sh(['checkout', '-q', '-b', 'super/in-tree', 'main']); commit('t', 20);
    sh(['checkout', '-q', 'main']);
    sh(['worktree', 'add', '-q', join(base, 'wt'), 'super/in-tree']);
    // Held by a live child: kept.
    sh(['checkout', '-q', '-b', 'super/held', 'main']); commit('h', 20);
    sh(['checkout', '-q', 'main']);
    for (const b of ['super/merged', 'super/old', 'super/recent', 'super/in-tree', 'super/held', 'dev', 'main']) ageRef(b, b === 'super/recent' ? 3 : 20);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('deletes the home branch, bundles then deletes the old unmerged one, keeps the rest', async () => {
    const held = new Map([['super/held', 'child h is not ended']]);
    const plan = await planBranchPrune({ repos: [repo], held, now: NOW });
    expect(plan.items.map((i) => `${i.branch}:${i.action}`).sort()).toEqual(['super/merged:delete', 'super/old:backup-delete']);
    expect(plan.kept.map((k) => k.branch).sort()).toEqual(['dev', 'main', 'super/held', 'super/in-tree', 'super/recent']);

    const oldSha = sh(['rev-parse', 'super/old']);
    const r = await applyBranchPrune(plan, { home, now: NOW });
    expect(r.failed).toEqual([]);
    expect(r.deleted.sort()).toEqual(['repo:super/merged', 'repo:super/old']);
    expect(r.backedUp).toHaveLength(1);
    const left = sh(['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').sort();
    expect(left).toEqual(['dev', 'main', 'super/held', 'super/in-tree', 'super/recent']);

    // Nothing lost: the bundle brings the old branch back.
    const file = r.backedUp[0].file;
    expect(file.startsWith(branchBackupDir(home))).toBe(true);
    sh(['fetch', '-q', file, 'super/old:super/old']);
    expect(sh(['rev-parse', 'super/old'])).toBe(oldSha);
    const index = readFileSync(join(branchBackupDir(home), 'index.jsonl'), 'utf-8');
    expect(index).toContain('"branch":"super/old"');
  });

  it('re-checks before acting: a branch that moved since the plan stays', async () => {
    const plan = await planBranchPrune({ repos: [repo], held: new Map(), now: NOW });
    sh(['checkout', '-q', 'super/old']); commit('o2', 0); sh(['checkout', '-q', 'main']);
    const r = await applyBranchPrune(plan, { home, now: NOW });
    expect(r.failed.map((f) => f.branch)).toContain('super/old');
    expect(sh(['for-each-ref', '--format=%(refname:short)', 'refs/heads/super/old'])).toBe('super/old');
  });

  it('counts the installed build\'s commit as home', async () => {
    sh(['checkout', '-q', '-b', 'super/installed', 'main']); commit('i', 20); sh(['checkout', '-q', 'main']);
    ageRef('super/installed', 20);
    const sha = sh(['rev-parse', 'super/installed']);
    // super/installed's tip is only in itself; named as the installed build it is home.
    sh(['branch', 'cut-holder', sha]);
    const plan = await planBranchPrune({ repos: [repo], held: new Map(), now: NOW, installedSha: sha });
    // The installed build is no ref: its commits are bundled before the branch goes (review r1).
    expect(plan.items.find((i) => i.branch === 'super/installed')?.action).toBe('backup-delete');
  });

  it('keeps a bundle until its commits reach local home, and a resume restores the branch from it', async () => {
    const plan = await planBranchPrune({ repos: [repo], held: new Map(), now: NOW });
    const r = await applyBranchPrune(plan, { home, now: NOW });
    const file = r.backedUp.find((x) => x.branch === 'super/old')!.file;
    expect(await pruneHomeBundles(home)).toBe(0);
    expect(existsSync(file)).toBe(true);
    // Brought back by name, the way a resume does it.
    expect(await restoreBranchFromBundle(repo, 'super/old', home)).toBe(true);
    expect(sh(['for-each-ref', '--format=%(refname:short)', 'refs/heads/super/old'])).toBe('super/old');
    // Its work reaches dev: the bundle is no longer the only copy and goes.
    sh(['checkout', '-q', 'dev']); sh(['merge', '-q', '--no-edit', 'super/old']); sh(['checkout', '-q', 'main']);
    expect(await pruneHomeBundles(home)).toBe(1);
    expect(existsSync(file)).toBe(false);
  });
});

describe('oldRunScratch', () => {
  let base: string;
  beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'super-auto-scratch-')); });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('lists run scratch and the bench\'s scratch and clones older than a day, never its frozen data', async () => {
    const tmp = join(base, 'tmp');
    const home = join(base, 'home');
    const mk = (p: string, days: number) => { mkdirSync(p, { recursive: true }); const t = (NOW - days * DAY) / 1000; utimesSync(p, t, t); return p; };
    const oldRun = mk(join(runScratchRoot(tmp), 'dc-verify-look-1-after'), 2);
    mk(join(runScratchRoot(tmp), 'dc-verify-look-2-after'), 0.1);
    const frozen = join(home, '.dreamcontext', 'eval-frozen', 'bench-x');
    const oldScratch = mk(join(frozen, 'scratch', 'run-1'), 3);
    const oldClone = mk(join(frozen, 'clones', 'c-1'), 3);
    mk(join(frozen, 'transcripts', 'keep'), 30);
    const got = (await oldRunScratch(home, tmp, NOW)).sort();
    expect(got).toEqual([oldRun, oldClone, oldScratch].sort());
    expect(existsSync(join(frozen, 'transcripts', 'keep'))).toBe(true);
  });
});

describe('autoCleanLine', () => {
  it('says what went in one line', () => {
    const plan = {
      root: '/w', kept: [], keptTotals: {}, warnings: [], bytes: 0,
      totals: {} as never,
      items: [
        { category: 'child-worktree', path: '/w/a', bytes: 1, why: '' },
        { category: 'build-output', path: '/w/b', bytes: 1, why: '', remove: ['/w/b/node_modules'] },
        { category: 'test-tmp', path: '/t', bytes: 1, why: '', remove: ['/t/x', '/t/y'], count: 2 },
      ],
    };
    const line = autoCleanLine({ removed: ['/w/a', '/w/b', '/t/x', '/t/y'], failed: [], bytesFreed: 3 * 1024 ** 3 }, plan as never, { deleted: ['r:a', 'r:b'], backedUp: [{ repo: 'r', branch: 'b', file: 'f' }], failed: [], bundlesRemoved: 0 });
    expect(line).toBe('3.0 GB freed, 1 worktrees removed, 1 build outputs stripped, 2 temp folders, 2 branches deleted (1 bundled first)');
  });
});

describe('stable cut 2026-12-21: automatic rounds are off by default', () => {
  it('no DREAMCONTEXT_AUTO_CLEAN = off, and the server clock never starts; on/1 turn it on', () => {
    expect(autoCleanOn({})).toBe(false);
    expect(autoCleanOn({ DREAMCONTEXT_AUTO_CLEAN: 'off' })).toBe(false);
    expect(autoCleanOn({ DREAMCONTEXT_AUTO_CLEAN: 'on' })).toBe(true);
    expect(autoCleanOn({ DREAMCONTEXT_AUTO_CLEAN: '1' })).toBe(true);
    let asked = 0;
    startAutoClean(() => { asked++; return { contextRoot: () => null }; }, {});
    _stopAutoClean();
    expect(asked).toBe(0);
  });
});
