/**
 * A small job never waits behind the machine or re-proves what passed (2026-12-20, the widget
 * hold fix: 4 files, 65 minutes). Each case below is one cause measured in that run:
 *   - its worktree started from the code checkout's 19 Nov HEAD, not the installed cut;
 *   - `builder lane` read its diff against `main`, so it was `full`, never simple;
 *   - its `npm ci` stood 16 min in the heavy line behind another job's 38-min full suite;
 *   - a job branch could run that full suite with no release named;
 *   - its install ran 48 path guards, 44 of them folder walkers.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { linkedReposFilePath } from '../../src/lib/linked-repos.js';
import { canonicalRemote } from '../../src/lib/git-sync/origin-setup.js';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { installedCutSha } from '../../src/lib/installed-cut.js';
import { defaultBase, laneFromGit } from '../../src/lib/run-lane.js';
import { queueOf } from '../../src/lib/heavy-queue.js';
import { suiteNeedsRelease } from '../../src/cli/commands/builder.js';
import { guardTestsFor } from '../../src/lib/path-guard-tests.js';
import { createChildWorktree } from '../../src/lib/super/worktrees.js';

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

let dir: string;
let repo: string;
let pkg: string;
function commit(name: string, body = name): string {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), body);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', name);
  return git(repo, 'rev-parse', 'HEAD');
}
function stamp(sha: string): void {
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(join(pkg, 'dist', 'build-commit.json'), JSON.stringify({ sha, branch: 'x', dirty: false, builtAt: '2026-12-20T00:00:00Z' }));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-small-job-'));
  repo = join(dir, 'repo');
  pkg = join(dir, 'pkg');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'commit.gpgsign', 'false');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('the installed cut', () => {
  it('is the running build\'s stamp, only when that commit is in the repo', () => {
    const a = commit('a.txt');
    expect(installedCutSha(repo, pkg)).toBeNull();
    stamp(a);
    expect(installedCutSha(repo, pkg)).toBe(a);
    stamp('f'.repeat(40));
    expect(installedCutSha(repo, pkg)).toBeNull();
  });
});

describe('a job\'s own diff starts at the installed cut', () => {
  it('reads 1 file, not the weeks of installed work since main', () => {
    const onMain = commit('base.txt');
    git(repo, 'checkout', '-q', '-b', 'dev');
    for (let i = 0; i < 5; i++) commit(`.github/workflows/ci${i}.yml`, 'x');
    const installed = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '-b', 'super/job');
    commit('src/widget.css', 'a { color: red }\n');
    expect(defaultBase(repo, null)).toBe(onMain);
    expect(defaultBase(repo, installed)).toBe(installed);
  });

  it('keeps main when main is the newer fork point', () => {
    const old = commit('base.txt');
    const newer = commit('more.txt');
    git(repo, 'checkout', '-q', '-b', 'super/job');
    commit('src/x.css', 'x');
    expect(defaultBase(repo, old)).toBe(newer);
  });

  it('a 1-file css change on top of the installed cut is a simple job', () => {
    commit('base.txt');
    git(repo, 'checkout', '-q', '-b', 'super/job');
    commit('src/widget.css', 'a { color: red }\n');
    expect(laneFromGit(repo).simple).toBe(true);
  });
});

describe('a new worktree starts from the installed cut', () => {
  it('when no base is named, not from the checkout\'s HEAD', async () => {
    const installed = commit('a.txt');
    git(repo, 'checkout', '-q', '-b', 'old-fix');
    git(repo, 'reset', '-q', '--hard', installed);
    commit('stale.txt');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'reset', '-q', '--hard', installed);
    commit('newer-in-checkout.txt');
    const home = realpathSync(dir);
    const URL_ = 'https://github.com/acme/product.git';
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(linkedReposFilePath(home), JSON.stringify({ repos: { [canonicalRemote(URL_) ?? URL_]: realpathSync(repo) } }));
    const project = join(home, 'vault');
    mkdirSync(join(project, '_dream_context', 'state'), { recursive: true });
    writeFileSync(join(project, '_dream_context', 'state', '.config.json'), JSON.stringify({ platforms: [], packs: [], setupVersion: '1', linkedRepos: [{ name: 'product', gitRemoteUrl: URL_ }] }));
    const head = git(repo, 'rev-parse', 'HEAD');
    const mk = (slug: string, o: { base?: string; installed: string | null }) =>
      createChildWorktree({ projectRoot: project, repo: 'product', slug, home, ...(o.base ? { base: o.base } : {}), installedCut: () => o.installed });
    expect((await mk('job-a', { installed })).base).toBe(installed);
    // No installed cut in this repo (another product): HEAD, as before.
    expect((await mk('job-b', { installed: null })).base).toBe(head);
    // A base the caller names still wins.
    expect((await mk('job-c', { base: 'old-fix', installed })).base).toBe(git(repo, 'rev-parse', 'old-fix'));
  });
});

describe('the lines', () => {
  it('a dependency install takes the fast line', () => {
    expect(queueOf('npm ci --no-audit --no-fund --ignore-scripts 2>&1 | tail -3').line).toBe('fast');
    expect(queueOf('npm install').line).toBe('fast');
    expect(queueOf('npm i -g dreamcontext').line).toBe('heavy');
    expect(queueOf('npm install left-pad').line).toBe('heavy');
    expect(queueOf('npm ci && sleep 900').line).toBe('heavy');
  });
});

describe('the full suite is a release step', () => {
  it('a job branch needs --release; a release cut and dev do not', () => {
    commit('a.txt');
    expect(suiteNeedsRelease(repo)).toBe(false);
    git(repo, 'checkout', '-q', '-b', 'super/widget-uzun-basma');
    expect(suiteNeedsRelease(repo)).toBe(true);
    git(repo, 'checkout', '-q', '-b', 'super/yerel-0412');
    expect(suiteNeedsRelease(repo)).toBe(false);
  });
});

describe('a job\'s install runs its related tests only', () => {
  it('named: the guards that name a changed file, never the folder walkers', () => {
    const index = {
      files: new Map([['tests/unit/phone-widgets.test.ts', new Set(['dashboard/src/components/phone/phoneWidgets.css'])]]),
      dirs: new Map([['tests/unit/css-motion-guard.test.ts', new Set(['dashboard/src/components'])]]),
    };
    const changed = ['dashboard/src/components/phone/phoneWidgets.css'];
    expect(guardTestsFor(index, changed)).toEqual(['tests/unit/css-motion-guard.test.ts', 'tests/unit/phone-widgets.test.ts']);
    expect(guardTestsFor(index, changed, { named: true })).toEqual(['tests/unit/phone-widgets.test.ts']);
  });
});
