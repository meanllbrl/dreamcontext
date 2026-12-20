/**
 * Threads posts never sync in phase 1 (plan threads C1, settled r3-critic-1, criterion 17): after a
 * Super, a private member and a shared member each post, `git status` shows no
 * `automations/posts` file, on a fresh vault and on one upgraded from before Threads.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { appendPostEntry } from '../../src/lib/automations/threads.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { migratePostsIgnoreBlocks, shareAutomation } from '../../src/lib/automations/sharing.js';

let tmp: string;
let home: string;
let project: string;
let root: string;
const prevHome = process.env.HOME;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: project, encoding: 'utf-8' });
}

function untrackedPosts(): string[] {
  return git('status', '--porcelain', '--untracked-files=all')
    .split('\n')
    .filter((l) => l.includes('automations/posts'));
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-threads-private-'));
  home = join(tmp, 'home');
  project = join(tmp, 'harbor-kite');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'automations'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  process.env.HOME = home;
  git('init', '-q');
});

afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

function postAll(): void {
  appendPostEntry(root, '_super', { title: 'Super report', text: 'body', home });
  appendPostEntry(root, 'tide-notes', { title: 'Private member report', text: 'body', home });
  appendPostEntry(root, 'harbor-log', { title: 'Shared member report', text: 'body', home });
}

describe('posts stay on this Mac', () => {
  it('a fresh vault with no automations block: nothing under automations/posts shows in git status', () => {
    postAll();
    expect(untrackedPosts()).toEqual([]);
    // The rule is in the project-root file too (whichever governs).
    expect(readFileSync(join(project, '.gitignore'), 'utf-8')).toContain('_dream_context/automations/posts/*/*');
  });

  it('a vault with a shared member (negations in the block) still keeps every post private', () => {
    createAutomation(root, { slug: 'tide-notes', title: 'Tide notes', days: 'daily', at: '09:00', prompt: 'x' });
    createAutomation(root, { slug: 'harbor-log', title: 'Harbor log', days: 'daily', at: '09:00', prompt: 'x' });
    shareAutomation(root, 'harbor-log');
    postAll();
    expect(untrackedPosts()).toEqual([]);
  });

  it('an install from before Threads gains the rule from the upgrade step, idempotently', () => {
    // A pre-Threads automations block, written by hand (no posts entry).
    writeFileSync(join(root, '.gitignore'), 'automations/*.md\nautomations/threads/*/*\n');
    writeFileSync(join(project, '.gitignore'), '_dream_context/automations/*.md\n_dream_context/automations/threads/*/*\n');
    const first = migratePostsIgnoreBlocks(root);
    expect(first.map((r) => r.added).flat()).toEqual(['automations/posts/*/*', '_dream_context/automations/posts/*/*']);
    expect(migratePostsIgnoreBlocks(root)).toEqual([]);
    postAll();
    expect(untrackedPosts()).toEqual([]);
  });

  it('the upgrade step leaves a vault with no automations block and no posts alone', () => {
    expect(migratePostsIgnoreBlocks(root)).toEqual([]);
  });
});
