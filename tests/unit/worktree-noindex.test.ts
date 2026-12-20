import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NEVER_INDEX, keepSpotlightOff } from '../../src/lib/worktree-noindex.js';

describe('keepSpotlightOff', () => {
  let dir: string;
  let repo: string;
  let root: string;
  const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf-8' }).trim();

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'noindex-')));
    repo = join(dir, 'repo');
    root = join(dir, 'worktrees');
    mkdirSync(repo);
    mkdirSync(root);
    git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@e.st'); git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('marks the worktree and its root, and git never sees the marker', async () => {
    const wt = join(root, 'repo-super-x');
    git(repo, 'worktree', 'add', '-q', '-b', 'super/x', wt);
    await keepSpotlightOff(wt, root);
    await keepSpotlightOff(wt, root); // idempotent
    expect(existsSync(join(wt, NEVER_INDEX))).toBe(true);
    expect(existsSync(join(root, NEVER_INDEX))).toBe(true);
    expect(git(wt, 'status', '--porcelain')).toBe('');
    git(wt, 'add', '-A');
    expect(git(wt, 'diff', '--cached', '--name-only')).toBe('');
    const exclude = readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude.split('\n').filter((l) => l === `/${NEVER_INDEX}`)).toHaveLength(1);
    // The main checkout is not marked: only what dreamcontext creates.
    expect(existsSync(join(repo, NEVER_INDEX))).toBe(false);
  });

  it('writes no marker where git cannot ignore it', async () => {
    const plain = join(dir, 'plain');
    mkdirSync(plain);
    await keepSpotlightOff(plain);
    expect(existsSync(join(plain, NEVER_INDEX))).toBe(false);
  });
});
