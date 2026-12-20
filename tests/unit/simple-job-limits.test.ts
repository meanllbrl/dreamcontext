import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builderHeavy, builderLane, runBase, type BuilderDeps } from '../../src/cli/commands/builder.js';
import { runShots } from '../../src/cli/commands/shots.js';
import { heavySlotPaths } from '../../src/lib/builder-tools.js';
import { reviewOpen, reviewPacket, reviewRecord, reviewStatus, SIMPLE_REVIEW_ROUNDS, type ReviewDeps } from '../../src/cli/commands/review-loop.js';
import { reviewLoopDir } from '../../src/lib/plan-store.js';
import {
  FAST_BROWSER_TARGET, HEAVY_OVER_BUDGET_EXIT, PROOF_DEFERRED_NEXT, SIMPLE_BROWSER_LIMIT, simpleProofNoWait, browserBudgetScope, budgetPath, currentScope, isCutOrIntegration, markPhase, readBudget, recordRed, recordStart, refusal, type BudgetScope,
} from '../../src/lib/run-budget.js';
import { SIMPLE_MAX_FILES, SIMPLE_MAX_LINES, pickLane, type LanePick } from '../../src/lib/run-lane.js';

/**
 * A simple job (slowness audit, 2026-12-05): one browser run per run, its own tests, no full
 * suite, ONE reviewer and its review plus one fix round, each counted by the command; past
 * that it is a normal job (no owner card), and a cut or merge branch keeps its full suite.
 */
describe('a simple job is read off the diff', () => {
  it('light with at most 3 files and 150 lines is simple; tests and lockfiles do not count', () => {
    const files = [{ path: 'src/a.ts', lines: 20 }, { path: 'src/b.ts', lines: 20 }, { path: 'dashboard/src/C.tsx', lines: 20 }, { path: 'tests/unit/a.test.ts', lines: 40 }, { path: 'package-lock.json', lines: 900 }];
    expect(pickLane(files)).toMatchObject({ lane: 'light', simple: true });
    expect(pickLane([...files, { path: 'src/d.ts', lines: 1 }]).simple).toBe(false);
    expect(pickLane([{ path: 'src/a.ts', lines: SIMPLE_MAX_LINES + 1 }])).toMatchObject({ lane: 'light', simple: false });
    expect(SIMPLE_MAX_FILES).toBe(3);
  });

  it('money, security and migration paths are never simple: they keep the whole review', () => {
    for (const path of ['src/billing/invoice.ts', 'src/server/auth/login.ts', 'migrations/001.sql']) {
      expect(pickLane([{ path, lines: 3 }])).toMatchObject({ lane: 'full' });
      expect(pickLane([{ path, lines: 3 }]).simple).toBeFalsy();
    }
  });

  it('nothing changed yet is no verdict: never simple', () => {
    expect(pickLane([]).simple).toBe(false);
  });

  it('the fast lane is simple', () => {
    expect(pickLane([{ path: 'dashboard/src/x.css', lines: 2, after: 'a{color:red}', plus: ['a{color:red}'], minus: [] }], 'fast')).toMatchObject({ lane: 'fast', simple: true });
  });
});

describe('the browser and the full suite of a simple job', () => {
  let dir: string; let path: string;
  const NOW = Date.parse('2026-12-05T10:00:00Z');
  const simple: LanePick = { lane: 'light', reason: '20 lines, no guarded path, a simple job', lines: 20, visible: true, customScripts: [], simple: true };
  const open: BudgetScope = { branch: 'super/x', run: 'x', phase: 'w1' };
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-simple-')); path = join(dir, 'budget.json'); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('one browser run per run, whatever the tree or the script; a red earns one more', () => {
    const a = browserBudgetScope({ pick: simple, intentBase: null, top: '/w', open, tree: 'a'.repeat(40), target: 'scripts/verify/look.mjs' });
    const b = browserBudgetScope({ pick: simple, intentBase: null, top: '/w', open, tree: 'b'.repeat(40), target: 'shots http://localhost:5173' });
    expect(a).toEqual(b);
    expect(a.target).toBe(FAST_BROWSER_TARGET);
    expect(SIMPLE_BROWSER_LIMIT).toBe(1);
    expect(refusal(readBudget(path), a.scope!, 'browser', a.target, NOW, simple)).toBeNull();
    recordStart(path, a.scope!, 'browser', a.target, NOW);
    expect(refusal(readBudget(path), b.scope!, 'browser', b.target, NOW, simple)).toMatch(/simple job and it already took its 1 browser run/);
    recordRed(path, a.scope!, a.target, NOW, '/x/look.log');
    expect(refusal(readBudget(path), b.scope!, 'browser', b.target, NOW, simple)).toBeNull();
    recordStart(path, b.scope!, 'browser', b.target, NOW);
    expect(refusal(readBudget(path), b.scope!, 'browser', b.target, NOW, simple)).toMatch(/limit 2, the extra run after a red included\).*its last red log: \/x\/look\.log/);
  });

  it('a job that is not simple keeps the per-tree count', () => {
    const light = { ...simple, simple: false };
    const a = browserBudgetScope({ pick: light, intentBase: null, top: '/w', open, tree: 'a'.repeat(40), target: 'scripts/verify/look.mjs' });
    expect(a).toEqual({ scope: { ...open, tree: 'a'.repeat(40) }, target: 'scripts/verify/look.mjs' });
  });

  it('a simple job with no open run counts on the worktree\'s recorded base', () => {
    const a = browserBudgetScope({ pick: simple, intentBase: 'c'.repeat(40), top: '/w', open: null, tree: 'a'.repeat(40), target: 'x' });
    expect(a).toEqual({ scope: { branch: 'lane:/w', run: 'c'.repeat(12), phase: 'simple' }, target: FAST_BROWSER_TARGET });
  });

  it('a script the simple job wrote for itself is still refused by its own name', () => {
    const own = 'scripts/verify/mine.mjs';
    const a = browserBudgetScope({ pick: { ...simple, customScripts: [own] }, intentBase: null, top: '/w', open, tree: null, target: own });
    expect(refusal(readBudget(path), a.scope!, 'browser', a.target, NOW, { ...simple, customScripts: [own] }, own)).toMatch(/look\.mjs/);
  });

  it('the full suite is refused, and the refusal names the tests of the diff', () => {
    expect(refusal(readBudget(path), open, 'suite', 'test', NOW, simple)).toMatch(/runs no full suite.*builder test <run> --wave final --related/);
    expect(refusal(readBudget(path), open, 'suite', 'test', NOW, { ...simple, simple: false })).toBeNull();
  });
});

describe('builder heavy counts a simple job in a real repo', () => {
  let repo: string; let err: string[]; let out: string[]; let deps: BuilderDeps;
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
  const put = (rel: string, text: string) => { mkdirSync(join(repo, rel, '..'), { recursive: true }); writeFileSync(join(repo, rel), text); };
  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'dc-simple-heavy-')));
    git('init', '-q', '-b', 'work');
    put('package.json', '{"name":"x","scripts":{"test":"node -e 0"}}\n');
    put('scripts/verify/look.mjs', 'process.exit(0)\n');
    put('dashboard/src/A.tsx', 'export const A = 1;\n');
    put('.gitignore', 'tmp/\n.slots/\n');
    git('add', '-A'); git('-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '-m', 'i');
    err = []; out = [];
    deps = { cwd: () => repo, print: (l) => out.push(l), printErr: (l) => err.push(l), ps: () => '', kill: () => {}, heavySlotDir: () => join(repo, '.slots'), heavyLimit: async () => 2 };
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('`builder open` records the base, so the lane reads this run, not the default branch', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).trim();
    markPhase(repo, 'build', 'job', Date.now(), head);
    markPhase(repo, 'w1', 'job', Date.now());
    expect(currentScope(repo)).toMatchObject({ run: 'job', phase: 'w1', base: head });
    markPhase(repo, 'build', 'other', Date.now());
    expect(currentScope(repo)?.base).toBeUndefined();
  });

  it('a re-open of the same run keeps its base, so work committed since still counts; a new run takes HEAD', () => {
    const first = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).trim();
    markPhase(repo, 'build', 'job', Date.now(), runBase(repo, 'job') ?? undefined);
    put('src/paid.ts', 'export const p = 1;\n');
    git('add', '-A'); git('-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '-m', 'work');
    expect(runBase(repo, 'job')).toBe(first);
    markPhase(repo, 'end', 'job', Date.now(), runBase(repo, 'job') ?? undefined);
    expect(currentScope(repo)?.base).toBe(first);
    expect(runBase(repo, 'next')).not.toBe(first);
  });

  it('a run paused past 12 h keeps its base; a rewritten history drops it for good (the default branch is read)', () => {
    const first = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).trim();
    markPhase(repo, 'build', 'job', Date.now() - 13 * 3600_000, runBase(repo, 'job') ?? undefined);
    expect(currentScope(repo)).toBeNull();
    put('src/paid.ts', 'export const p = 1;\n');
    git('add', '-A'); git('-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '-m', 'work');
    expect(runBase(repo, 'job')).toBe(first);
    git('-c', 'user.email=a@b.c', '-c', 'user.name=a', 'rebase', '-q', '--root', '--exec', 'git -c user.email=a@b.c -c user.name=a commit -q --amend --no-edit --date=now --allow-empty -m rewritten');
    expect(runBase(repo, 'job')).toBe('');
    markPhase(repo, 'end', 'job', Date.now(), runBase(repo, 'job') ?? undefined);
    expect(currentScope(repo)?.base).toBeUndefined();
    expect(runBase(repo, 'job')).toBe('');
  });

  it('a base that is no commit id is dropped when read back', () => {
    markPhase(repo, 'build', 'job', Date.now(), '--output=/tmp/x');
    expect(currentScope(repo)?.base).toBeUndefined();
  });

  it('a second browser run on edited code is refused, and a full suite is refused', async () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).trim();
    markPhase(repo, 'w1', 'job', Date.now(), head);
    put('dashboard/src/A.tsx', 'export const A = 2;\n');
    expect(await builderHeavy(deps, ['node', 'scripts/verify/look.mjs'], {})).toBe(0);
    put('dashboard/src/A.tsx', 'export const A = 3;\n');
    err.length = 0;
    expect(await builderHeavy(deps, ['node', 'scripts/verify/look.mjs'], {})).toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(err.join('\n')).toMatch(/simple job and it already took its 1 browser run/);
    err.length = 0;
    expect(await builderHeavy(deps, ['npm', 'test'], {})).toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(err.join('\n')).toMatch(/runs no full suite/);
    expect(Object.keys(readBudget(budgetPath(repo)).buckets)).toEqual([`work job simple ${FAST_BROWSER_TARGET}`]);
  });

  it('a simple job\'s browser run never waits in line: no free slot = PROOF DEFERRED at once, nothing ran (owner 2026-12-13)', async () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).trim();
    markPhase(repo, 'w1', 'job', Date.now(), head);
    put('dashboard/src/A.tsx', 'export const A = 2;\n');
    mkdirSync(join(repo, '.slots'), { recursive: true });
    writeFileSync(join(repo, '.slots', 'slot-0.lock'), JSON.stringify({ pid: process.pid }));
    const one: BuilderDeps = { ...deps, heavyLimit: async () => 1 };
    const t0 = Date.now();
    expect(await builderHeavy(one, ['node', 'scripts/verify/look.mjs'], {})).toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(err.join('\n')).toMatch(/PROOF DEFERRED, this is a simple job/);
    expect(err.join('\n')).toContain(PROOF_DEFERRED_NEXT);
  }, 30_000);

  it('a simple job\'s `shots` never waits in line either: every slot busy = PROOF DEFERRED at once', async () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).trim();
    markPhase(repo, 'w1', 'job', Date.now(), head);
    put('dashboard/src/A.tsx', 'export const A = 2;\n');
    mkdirSync(join(repo, '.slots'), { recursive: true });
    for (const f of heavySlotPaths(join(repo, '.slots'))) writeFileSync(f, JSON.stringify({ pid: process.pid }));
    const t0 = Date.now();
    const code = await runShots({ cwd: () => repo, env: {}, print: () => {}, printErr: (l) => err.push(l), slotDir: () => join(repo, '.slots'), findPlaywright: () => '/x/playwright/index.js' }, 'http://localhost:5173/', {});
    expect(code).toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(err.join('\n')).toMatch(/shots: PROOF DEFERRED, this is a simple job/);
  }, 30_000);

  it('only a simple job\'s build or browser run skips the line; the owner\'s card, a --because and a bigger job keep it', () => {
    expect(simpleProofNoWait('browser', { simple: true }, null, undefined)).toBe(true);
    expect(simpleProofNoWait('build', { simple: true }, null, undefined)).toBe(true);
    expect(simpleProofNoWait('suite', { simple: true }, null, undefined)).toBe(false);
    expect(simpleProofNoWait('browser', { simple: false }, null, undefined)).toBe(false);
    expect(simpleProofNoWait('browser', undefined, null, undefined)).toBe(false);
    expect(simpleProofNoWait('browser', { simple: true }, { why: 'owner' }, undefined)).toBe(false);
    expect(simpleProofNoWait('browser', { simple: true }, null, 'criterion 2 is what he sees on the phone')).toBe(false);
  });

  it('a cut or integration branch is read by its name or a merge HEAD', () => {
    expect(isCutOrIntegration('super/yerel-5aralik-g', 1)).toBe(true);
    expect(isCutOrIntegration('super/hiz-basit-hat', 2)).toBe(true);
    expect(isCutOrIntegration('super/hiz-basit-hat', 1)).toBe(false);
    expect(isCutOrIntegration(null, 1)).toBe(false);
    expect(isCutOrIntegration('feature/super/yerel-x', 1)).toBe(false);
  });

  const suiteNotRefused = async () => {
    err.length = 0;
    expect(await builderHeavy(deps, ['npm', 'test'], {})).not.toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(err.join('\n')).not.toMatch(/runs no full suite/);
  };

  it('a cut branch (super/yerel-*) keeps its one full suite though its diff is simple', async () => {
    git('checkout', '-q', '-b', 'super/yerel-5aralik-z');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).trim();
    markPhase(repo, 'final', 'cut', Date.now(), head);
    put('dashboard/src/A.tsx', 'export const A = 2;\n');
    await suiteNotRefused();
  });

  it('a HEAD that is a merge commit keeps its one full suite though its diff is simple', async () => {
    const c = (...a: string[]) => git('-c', 'user.email=a@b.c', '-c', 'user.name=a', ...a);
    git('checkout', '-q', '-b', 'side');
    put('src/b.ts', 'export const b = 1;\n');
    git('add', '-A'); c('commit', '-q', '-m', 'side');
    git('checkout', '-q', 'work');
    put('src/c.ts', 'export const c = 1;\n');
    git('add', '-A'); c('commit', '-q', '-m', 'main side');
    c('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
    const head = execFileSync('git', ['rev-parse', 'HEAD~1'], { cwd: repo, encoding: 'utf-8' }).trim();
    markPhase(repo, 'final', 'job', Date.now(), head);
    await suiteNotRefused();
    // The same small diff on a plain commit is still refused (control).
    git('reset', '-q', '--hard', 'HEAD~1');
    put('src/c.ts', 'export const c = 2;\n');
    err.length = 0;
    expect(await builderHeavy(deps, ['npm', 'test'], {})).toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(err.join('\n')).toMatch(/runs no full suite/);
  });

  it('`builder lane` says what a simple job gets', () => {
    put('src/a.ts', 'export const a = 1;\n');
    builderLane(deps, { from: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).trim() });
    expect(out.join('\n')).toMatch(/a simple job \(at most 3 files and 150 lines, no guarded path\): ONE reviewer, its review and one fix round \(a FAIL after that: not simple, the normal loop goes on\)/);
  });
});

describe('the review of a simple job', () => {
  const T = 'simple-task';
  const START = 'aaaaaaa1';
  const tree = (n: number): string => `bbbbbb${String(n).padStart(2, '0')}`;
  let repo: string; let deps: ReviewDeps;
  const simple: LanePick = { lane: 'light', reason: '10 lines, a simple job', lines: 10, visible: false, customScripts: [], simple: true };
  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'dc-simple-review-')));
    let tick = Date.parse('2026-12-05T10:00:00Z');
    deps = { repo, now: () => new Date((tick += 1000)), brain: () => { throw new Error('no brain'); }, diffNames: () => ['a.ts'], lane: () => simple };
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));
  const fail = (cls: string, closes?: string) => `FAIL\n\n1. [Major] id: new | class: ${cls} | origin: new | harm: a user loses the row of ${cls}\n   a.ts:1 \`x\`\n${closes ? `closed: ${closes} | fixed\n` : ''}\nNon-blocking\n- none\n`;
  const record = async (text: string) => {
    const f = join(repo, `in-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(f, text, 'utf-8');
    return reviewRecord(deps, T, 'end', 'reviewer', { file: f });
  };
  const note = (cls: string) => writeFileSync(join(reviewLoopDir(repo, T, 'end'), 'changes.md'), `sweep: ${cls} | a.ts | one place\nfix ${Math.random()}\n`, 'utf-8');

  it('gets ONE reviewer: a team is refused', async () => {
    await expect(reviewOpen(deps, T, 'end', { lenses: 'reviewer,review-edge-cases', start: START, goal: 'x' })).rejects.toThrow(/simple job.*ONE reviewer/);
  });

  it('the review and one fix round; a second FAIL asks nobody: no longer simple, the normal loop goes on uncapped', async () => {
    const opened = await reviewOpen(deps, T, 'end', { lenses: 'reviewer', start: START, goal: 'the title typo is fixed' });
    expect(opened).toMatch(/a simple job: the review and ONE fix round; a FAIL after that means it was not simple/);
    expect(SIMPLE_REVIEW_ROUNDS).toBe(2);
    await reviewPacket(deps, T, 'end', 'reviewer', { tree: tree(1), paths: ['a.ts'] });
    await record(fail('first'));
    note('first');
    await reviewPacket(deps, T, 'end', 'reviewer', { tree: tree(2), paths: ['a.ts'] });
    await record(fail('second', 'r1-reviewer-1'));
    note('second');
    const status = reviewStatus(deps, T, 'end').text;
    expect(status).not.toMatch(/Next: STOP/);
    expect(status).toMatch(/This job is no longer simple: round 2 still FAILs after the review and one fix round\. No owner card/);
    // Rounds 3 and 4 open: no cap; still ONE reviewer.
    for (const n of [3, 4]) {
      const p = await reviewPacket(deps, T, 'end', 'reviewer', { tree: tree(n), paths: ['a.ts'] });
      expect(p.round).toBe(n);
      await record(fail(`class ${n}`, `r${n - 1}-reviewer-1`));
      note(`class ${n}`);
    }
    expect(reviewStatus(deps, T, 'end').text).not.toMatch(/Next: STOP/);
  });

  it('a simple loop that passes on the fix round is done, with no "no longer simple" line', async () => {
    await reviewOpen(deps, T, 'end', { lenses: 'reviewer', start: START, goal: 'x' });
    await reviewPacket(deps, T, 'end', 'reviewer', { tree: tree(1), paths: ['a.ts'] });
    await record(fail('first'));
    note('first');
    await reviewPacket(deps, T, 'end', 'reviewer', { tree: tree(2), paths: ['a.ts'] });
    await record('PASS\n\nclosed: r1-reviewer-1 | fixed\n\nNon-blocking\n- none\n');
    const status = reviewStatus(deps, T, 'end').text;
    expect(status).toMatch(/Next: done/);
    expect(status).not.toMatch(/no longer simple/);
  });

  it('a fan-out wave\'s loop sees one slice: it keeps a team and uncapped rounds', async () => {
    await reviewOpen(deps, T, 'w1', { lenses: 'reviewer,review-edge-cases', start: START, goal: 'x' });
    expect(JSON.parse(readFileSync(join(reviewLoopDir(repo, T, 'w1'), 'ledger.json'), 'utf-8')).budget.base).toBe(0);
  });

  it('a job that is not simple keeps uncapped rounds', async () => {
    deps.lane = () => ({ ...simple, simple: false });
    await reviewOpen(deps, T, 'end', { lenses: 'reviewer', start: START, goal: 'x' });
    for (let n = 1; n <= 3; n += 1) {
      await reviewPacket(deps, T, 'end', 'reviewer', { tree: tree(n), paths: ['a.ts'] });
      await record(fail(`class ${n}`, n > 1 ? `r${n - 1}-reviewer-1` : undefined));
      note(`class ${n}`);
    }
    const p = await reviewPacket(deps, T, 'end', 'reviewer', { tree: tree(4), paths: ['a.ts'] });
    expect(p.round).toBe(4);
    expect(JSON.parse(readFileSync(join(reviewLoopDir(repo, T, 'end'), 'ledger.json'), 'utf-8')).budget.base).toBe(0);
  });
});
