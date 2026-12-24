/**
 * A worktree removal that started always finishes (field 2026-12-24: git was killed half way and
 * every retry refused `dirty`). Scratch repositories only, never a real worktree.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finishPendingRemovals, pendingRemoval, removeWorktreeDurably } from '../../src/lib/super/worktree-removal.js';
import { removeChildWorktree } from '../../src/lib/super/worktrees.js';

let base: string;
let home: string;
let repo: string;
let wt: string;

const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim();

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-removal-')));
  home = join(base, 'home');
  repo = join(base, 'repo');
  mkdirSync(join(home, '.claude-worktrees'), { recursive: true });
  mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.email', 't@t');
  g(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
  for (const f of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(repo, f), f);
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'init');
  wt = join(home, '.claude-worktrees', 'repo-super-x');
  g(repo, 'worktree', 'add', '-q', '-b', 'super/x', wt);
});

afterEach(() => { rmSync(base, { recursive: true, force: true }); });

const listed = () => g(repo, 'worktree', 'list', '--porcelain').includes(wt);

/** git killed half way: some tracked files gone, the rest (and maybe `.git`) still there. */
const cutOff = (...gone: string[]) => async () => {
  for (const f of gone) unlinkSync(join(wt, f));
  return { code: 1, stdout: '', stderr: '' };
};

const remove = () => removeChildWorktree({ repoPath: repo, worktree: wt, branch: 'super/x', home });

describe('a removal that was cut off', () => {
  it.each([
    ['tracked files gone', ['a.txt', 'b.txt']],
    ['the ignore file gone, so ignored files read as untracked', ['.gitignore', 'a.txt']],
    ['its .git gone', ['.git', 'a.txt']],
  ])('is finished when asked again: %s', async (_label, gone) => {
    mkdirSync(join(wt, 'node_modules'));
    writeFileSync(join(wt, 'node_modules', 'dep.js'), 'x');
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: cutOff(...gone) })).rejects.toThrow(/git worktree remove/);
    expect(pendingRemoval(wt, home)).toBe(true);
    await removeWorktreeDurably({ repoPath: repo, path: wt, home });
    expect(existsSync(wt)).toBe(false);
    expect(listed()).toBe(false);
    expect(pendingRemoval(wt, home)).toBe(false);
    expect(g(repo, 'rev-parse', '--verify', 'super/x')).toMatch(/^[0-9a-f]{40}$/);
  });

  it('is finished by the round that looks for them, unless something runs in it', async () => {
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: cutOff('a.txt') })).rejects.toThrow();
    const kept = await finishPendingRemovals({ home, busy: async () => 'a running process works in it' });
    expect(kept.removed).toEqual([]);
    expect(existsSync(wt)).toBe(true);
    const done = await finishPendingRemovals({ home, busy: async () => null });
    expect(done).toEqual({ removed: [wt], failed: [] });
    expect(listed()).toBe(false);
  });

  it('a record finished while the round waited never deletes the new worktree at that path', async () => {
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: cutOff('a.txt') })).rejects.toThrow();
    await finishPendingRemovals({ home, busy: async () => {
      await removeWorktreeDurably({ repoPath: repo, path: wt, home });
      g(repo, 'worktree', 'add', '-q', wt, 'super/x');
      return null;
    } });
    expect(existsSync(join(wt, 'a.txt'))).toBe(true);
    expect(listed()).toBe(true);
  });

  it('a hard-linked build file under an ignored folder is not new work', async () => {
    mkdirSync(join(wt, 'sub', 'target'), { recursive: true });
    writeFileSync(join(wt, 'sub', '.gitignore'), 'target\n');
    g(wt, 'add', 'sub/.gitignore');
    g(wt, 'commit', '-q', '-m', 'sub');
    writeFileSync(join(wt, 'sub', 'target', 'a.o'), 'o');
    linkSync(join(wt, 'sub', 'target', 'a.o'), join(wt, 'sub', 'target', 'b.o'));
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: async () => {
      await new Promise((r) => setTimeout(r, 20));
      return cutOff('sub/target/b.o', 'sub/.gitignore')();
    } })).rejects.toThrow();
    await removeWorktreeDurably({ repoPath: repo, path: wt, home });
    expect(existsSync(wt)).toBe(false);
  });

  it('keeps a file written after it was cut off', async () => {
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: cutOff('a.txt') })).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(join(wt, 'b.txt'), 'new work');
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home })).rejects.toMatchObject({ code: 'dirty' });
    expect(existsSync(join(wt, 'b.txt'))).toBe(true);
    // Moved out as the refusal asks, it finishes.
    execFileSync('mv', [join(wt, 'b.txt'), join(base, 'saved.txt')]);
    await removeWorktreeDurably({ repoPath: repo, path: wt, home });
    expect(existsSync(wt)).toBe(false);
  });

  it('keeps a file moved in with its old times', async () => {
    const old = join(base, 'old.txt');
    writeFileSync(old, 'old work');
    utimesSync(old, new Date(0), new Date(0));
    await new Promise((r) => setTimeout(r, 20));
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: cutOff('a.txt') })).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    execFileSync('mv', [old, join(wt, 'old.txt')]);
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home })).rejects.toMatchObject({ code: 'dirty' });
    expect(existsSync(join(wt, 'old.txt'))).toBe(true);
  });

  it('a git that ended having deleted nothing leaves no record behind', async () => {
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: cutOff() })).rejects.toThrow();
    expect(pendingRemoval(wt, home)).toBe(false);
  });
});

describe('a folder with real unsaved work', () => {
  it('is refused as before, and leaves no record that would let a later call delete it', async () => {
    writeFileSync(join(wt, 'new.txt'), 'work');
    await expect(remove()).rejects.toMatchObject({ code: 'dirty' });
    // git's own refusal too (a file that appeared after our check).
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home })).rejects.toThrow(/git worktree remove/);
    expect(pendingRemoval(wt, home)).toBe(false);
    expect(existsSync(join(wt, 'new.txt'))).toBe(true);
  });

  it('a new worktree at the same path is not the old removal', async () => {
    await expect(removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: cutOff('a.txt') })).rejects.toThrow();
    // Another folder takes the path; the old one is moved aside so its inode is not reused.
    execFileSync('mv', [wt, `${wt}-old`]);
    mkdirSync(wt);
    writeFileSync(join(wt, 'mine.txt'), 'm');
    expect(pendingRemoval(wt, home)).toBe(false);
    await finishPendingRemovals({ home });
    expect(existsSync(join(wt, 'mine.txt'))).toBe(true);
    expect(readdirSync(join(home, '.dreamcontext', 'super-removals'))).toEqual([]);
  });
});

describe('one removal per folder', () => {
  it('a second call while it runs waits for the same one', async () => {
    let calls = 0;
    const slow = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 50));
      g(repo, 'worktree', 'remove', wt);
      return { code: 0, stdout: '', stderr: '' };
    };
    const first = removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: slow });
    expect(pendingRemoval(wt, home)).toBe(true);
    await Promise.all([first, removeWorktreeDurably({ repoPath: repo, path: wt, home, remove: slow })]);
    expect(calls).toBe(1);
    expect(existsSync(wt)).toBe(false);
  });
});
