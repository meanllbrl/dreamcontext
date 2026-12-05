/**
 * `builder test --merge` (speed audit unit 6): on an integration branch only what the merge itself
 * changed gets its related tests; what it brought is type-checked; each branch's own tests ran on
 * its branch. Real git repos, a fake check runner.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { builderTest, type SessionDeps } from '../../src/cli/commands/builder-sessions.js';
import { MergeScopeError, commitsOf, mergeScope } from '../../src/lib/builder-test.js';

const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
const lines = (n: number, tag = '') => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};${tag && i === 0 ? ` // ${tag}` : ''}`).join('\n') + '\n';

describe('builder test --merge', () => {
  let root: string;
  let out: string[];
  let checks: string[][];
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-bt-merge-')));
    out = []; checks = [];
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ devDependencies: { vitest: '4' } }));
    writeFileSync(join(root, 'tsconfig.json'), '{}');
    mkdirSync(join(root, 'src')); mkdirSync(join(root, 'tests')); mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'src/a.ts'), lines(3));
    writeFileSync(join(root, 'src/b.ts'), lines(3));
    writeFileSync(join(root, 'src/shared.ts'), lines(40));
    writeFileSync(join(root, 'src/gone.ts'), lines(2));
    writeFileSync(join(root, 'tests/shared.test.ts'), "import { v0 } from '../src/shared';\nvoid v0;\n");
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base');
    // Branch a: its own file, the TOP of shared.ts, and deletes gone.ts.
    git(root, 'checkout', '-qb', 'a');
    writeFileSync(join(root, 'src/a.ts'), lines(3, 'a'));
    writeFileSync(join(root, 'src/shared.ts'), lines(40).replace('export const v0 = 0;', 'export const v0 = 100;'));
    rmSync(join(root, 'src/gone.ts'));
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'a');
    // Branch b: its own file, a doc, and the BOTTOM of shared.ts (git combines the two).
    git(root, 'checkout', '-q', 'main'); git(root, 'checkout', '-qb', 'b');
    writeFileSync(join(root, 'src/b.ts'), lines(3, 'b'));
    writeFileSync(join(root, 'docs/x.md'), 'doc\n');
    writeFileSync(join(root, 'src/shared.ts'), lines(40).replace('export const v39 = 39;', 'export const v39 = 390;'));
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'b');
    // The integration branch: a, then b merged in.
    git(root, 'checkout', '-q', 'main'); git(root, 'checkout', '-qb', 'cut');
    git(root, 'merge', '-q', '--no-ff', '--no-edit', 'a');
    git(root, 'merge', '-q', '--no-ff', '--no-edit', 'b');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const deps = (): SessionDeps => ({
    root: () => root,
    now: () => Date.parse('2026-12-05T00:00:00Z'),
    print: (l: string) => out.push(l),
    printErr: (l: string) => out.push(`ERR ${l}`),
    runCheck: async (argv: string[], _cwd: string, log: string) => { checks.push(argv); writeFileSync(log, ''); return null; },
  } as unknown as SessionDeps);

  it('own = what neither parent had (the combined file); brought = what came into the first parent', () => {
    const s = mergeScope(root, ['HEAD']);
    expect(s.merges).toHaveLength(1);
    expect(s.own).toEqual(['src/shared.ts']);
    expect(s.brought).toEqual(['docs/x.md', 'src/b.ts', 'src/shared.ts']);
  });

  it('a range takes every merge in it, oldest first, and leaves out a file a merge deleted', () => {
    const s = mergeScope(root, ['main..HEAD']);
    expect(s.merges).toHaveLength(2);
    expect(s.direct).toEqual([]);
    // The first merge was a fast-forwardable --no-ff: nothing of its own; it brought a.ts and shared.ts, and gone.ts is gone.
    expect(s.own).toEqual(['src/shared.ts']);
    expect(s.brought).toEqual(['docs/x.md', 'src/a.ts', 'src/b.ts', 'src/shared.ts']);
    expect(s.brought).not.toContain('src/gone.ts');
  });

  it('a hand-resolved conflict is the merge\'s own', () => {
    git(root, 'checkout', '-q', 'main'); git(root, 'checkout', '-qb', 'c');
    writeFileSync(join(root, 'src/a.ts'), lines(3, 'c'));
    git(root, 'commit', '-qam', 'c');
    git(root, 'checkout', '-q', 'cut');
    expect(() => git(root, 'merge', '-q', '--no-edit', 'c')).toThrow();
    writeFileSync(join(root, 'src/a.ts'), lines(3, 'a and c'));
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'resolved');
    expect(mergeScope(root, ['HEAD']).own).toEqual(['src/a.ts']);
  });

  it('refuses a commit that is not a merge, a range with none, and anything that is not a revision', () => {
    expect(() => commitsOf(root, 'HEAD^2')).toThrow(MergeScopeError);
    expect(() => commitsOf(root, 'HEAD^2')).toThrow(/not a merge commit/);
    expect(() => commitsOf(root, 'HEAD^2..HEAD^2')).toThrow(/holds no commit/);
    expect(() => commitsOf(root, '--all')).toThrow(/not a commit or a range/);
    expect(() => commitsOf(root, 'nope-no-such-ref')).toThrow(/cannot read/);
  });

  it('the check: related tests of the merge\'s own files, the type-check of the brought package, and says so', async () => {
    await builderTest(deps(), 'demo', { wave: '1', merge: ['HEAD'] });
    expect(checks.some((a) => a[0] === 'tsc')).toBe(true);
    const related = checks.find((a) => a[0] === 'vitest' && a[1] === 'related');
    expect(related?.slice(-1)).toEqual(['src/shared.ts']);
    expect(related).not.toContain('src/b.ts');
    expect(out.join('\n')).toMatch(/--merge: 1 merge\(s\) \([0-9a-f]{9}\): 1 file\(s\) they made themselves get their related tests, 3 brought file\(s\) only their type-check \(\.\)/);
  });

  it('a clean merge with nothing of its own is a type-check only', async () => {
    git(root, 'checkout', '-q', 'main'); git(root, 'checkout', '-qb', 'd');
    writeFileSync(join(root, 'src/d.ts'), lines(1));
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'd');
    git(root, 'checkout', '-q', 'cut'); git(root, 'merge', '-q', '--no-ff', '--no-edit', 'd');
    await builderTest(deps(), 'demo', { wave: '1', merge: ['HEAD'] });
    expect(checks.map((a) => a[0])).toEqual(['tsc']);
  });

  it('a commit written straight on the cut between two merges is checked as the cut\'s own (review r1: cut-fit)', async () => {
    writeFileSync(join(root, 'src/fit.ts'), lines(2));
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'Cut-fit: a fix on the cut');
    git(root, 'checkout', '-q', 'main'); git(root, 'checkout', '-qb', 'e');
    writeFileSync(join(root, 'src/e.ts'), lines(1));
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'e');
    git(root, 'checkout', '-q', 'cut'); git(root, 'merge', '-q', '--no-ff', '--no-edit', 'e');
    const s = mergeScope(root, ['main..HEAD']);
    expect(s.merges).toHaveLength(3);
    expect(s.direct).toHaveLength(1);
    expect(s.own).toEqual(['src/fit.ts', 'src/shared.ts']);
    await builderTest(deps(), 'demo', { wave: '1', merge: ['main..HEAD'] });
    expect(checks.find((a) => a[0] === 'vitest' && a[1] === 'related')).toEqual(expect.arrayContaining(['src/fit.ts', 'src/shared.ts']));
    expect(out.join('\n')).toMatch(/and 1 commit\(s\) written on the cut itself \([0-9a-f]{9}\)/);
  });

  it('walks only the cut\'s first-parent line: a merge inside a merged branch was that branch\'s', () => {
    git(root, 'checkout', '-q', 'main'); git(root, 'checkout', '-qb', 'f');
    git(root, 'checkout', '-qb', 'f-sub'); writeFileSync(join(root, 'src/fsub.ts'), lines(1)); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'f-sub');
    git(root, 'checkout', '-q', 'f'); writeFileSync(join(root, 'src/f.ts'), lines(1)); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'f');
    git(root, 'merge', '-q', '--no-ff', '--no-edit', 'f-sub');
    git(root, 'checkout', '-q', 'cut'); git(root, 'merge', '-q', '--no-ff', '--no-edit', 'f');
    const s = mergeScope(root, ['main..HEAD']);
    expect(s.merges).toHaveLength(3);
    expect(s.direct).toEqual([]);
    expect(s.brought).toEqual(expect.arrayContaining(['src/f.ts', 'src/fsub.ts']));
    expect(s.own).toEqual(['src/shared.ts']);
  });

  it('a merge that made nothing of its own and brought no TypeScript says there is nothing to check', async () => {
    git(root, 'checkout', '-q', 'main'); git(root, 'checkout', '-qb', 'g');
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs/g.md'), 'doc\n');
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'g');
    git(root, 'checkout', '-q', 'cut'); git(root, 'merge', '-q', '--no-ff', '--no-edit', 'g');
    expect(await builderTest(deps(), 'demo', { wave: '1', merge: ['HEAD'] })).toBe(0);
    expect(checks).toEqual([]);
    expect(out.join('\n')).toMatch(/nothing to check/);
  });

  it('a cut-fit commit that only deletes a file still type-checks its package (review r2)', async () => {
    git(root, 'rm', '-q', 'src/a.ts'); git(root, 'commit', '-qm', 'Cut-fit: drop a.ts');
    const s = mergeScope(root, ['HEAD~1..HEAD']);
    expect(s.own).toEqual([]);
    expect(s.deleted).toEqual(['src/a.ts']);
    await builderTest(deps(), 'demo', { wave: '1', merge: ['HEAD~1..HEAD'] });
    expect(checks.map((a) => a[0])).toEqual(['tsc']);
  });

  it('needs a slug and is not a --failed rerun', async () => {
    await expect(builderTest(deps(), undefined, { failed: true, merge: ['HEAD'] })).rejects.toThrow(/needs the task slug/);
    await expect(builderTest(deps(), 'demo', { wave: '1', failed: true, merge: ['HEAD'] })).rejects.toThrow(/two different checks/);
  });
});
