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
  BUNDLE_KEEP_MS, applyBranchPrune, branchBackupDir, classifyBranch, planBranchPrune, pruneOldBundles,
} from '../../src/lib/super/branch-prune.js';
import {
  AUTO_CLEAN_EVERY_MS, LOW_FREE_BYTES, LOW_RECHECK_MS, autoCleanDue, autoCleanLine, heldBranches, oldRunScratch, runScratchRoot,
} from '../../src/lib/super/auto-clean.js';

const DAY = 86_400_000;
const NOW = Date.now();

describe('classifyBranch', () => {
  const g = { checkedOut: new Set(['wt-branch']), held: new Map([['super/live', 'child a is not ended']]) };
  const b = (name: string, ageDays: number, home: boolean | null) => ({ name, sha: 'a'.repeat(40), lastActive: NOW - ageDays * DAY, home });
  it.each([
    ['dev', 30, true, 'keep'],
    ['main', 30, false, 'keep'],
    ['wt-branch', 30, true, 'keep'],
    ['super/live', 30, false, 'keep'],
    ['super/fresh', 0.2, true, 'keep'],
    ['super/unknown', 30, null, 'keep'],
    ['super/home', 2, true, 'delete'],
    ['super/old', 8, false, 'backup-delete'],
    ['super/recent', 3, false, 'keep'],
  ] as const)('%s (%sd, home %s) → %s', (name, age, home, want) => {
    expect(classifyBranch(b(name, age, home), g, NOW).action).toBe(want);
  });
});

describe('autoCleanDue', () => {
  it('runs hourly, and at once (at most every ten minutes) when space is low', () => {
    const plenty = LOW_FREE_BYTES * 2;
    const low = LOW_FREE_BYTES / 2;
    expect(autoCleanDue(null, plenty, NOW)).toBe('hourly');
    expect(autoCleanDue(NOW - AUTO_CLEAN_EVERY_MS, plenty, NOW)).toBe('hourly');
    expect(autoCleanDue(NOW - AUTO_CLEAN_EVERY_MS + 1000, plenty, NOW)).toBeNull();
    expect(autoCleanDue(NOW - LOW_RECHECK_MS, low, NOW)).toBe('low-space');
    expect(autoCleanDue(NOW - LOW_RECHECK_MS + 1000, low, NOW)).toBeNull();
    expect(autoCleanDue(NOW - 1000, null, NOW)).toBeNull();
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
    expect(plan.items.find((i) => i.branch === 'super/installed')?.action).toBe('delete');
  });

  it('removes bundles past the keep time', async () => {
    const dir = join(branchBackupDir(home), 'repo');
    mkdirSync(dir, { recursive: true });
    const oldB = join(dir, 'x.bundle');
    const newB = join(dir, 'y.bundle');
    writeFileSync(oldB, ''); writeFileSync(newB, '');
    const t = (NOW - BUNDLE_KEEP_MS - DAY) / 1000; utimesSync(oldB, t, t);
    expect(await pruneOldBundles(home, NOW)).toBe(1);
    expect(readdirSync(dir)).toEqual(['y.bundle']);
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
