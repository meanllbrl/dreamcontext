import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { migration0502 } from '../../src/migrations/0.50.2.js';
import { pendingMigrations } from '../../src/migrations/index.js';

/**
 * The 0.50.2 Threads posts ignore migration (plan threads C1, criterion 17 "upgraded from before
 * Threads"), proved by GIT (`git check-ignore`), not by reading the `.gitignore` back. Invented
 * project names only.
 */

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' });
}

/** True when git ignores `rel` (exit 0), false when it does not (exit 1). */
function ignored(cwd: string, rel: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', rel], { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const POST_FILE = '_dream_context/automations/posts/_super/2026-12-01-0123456789ab.md';
const MEMBER_POST_FILE = '_dream_context/automations/posts/harbor-log/2026-12-01-0123456789ab.md';

let projectRoot: string;
let contextRoot: string;

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-posts-mig-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'automations'), { recursive: true });
  git(projectRoot, ['init', '-q']);
});

afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
});

/** A vault as 0.50.1 left it: an automations block with a shared slug, no posts rule. */
function seedPreThreadsVault(): void {
  writeFileSync(join(projectRoot, '.gitignore'), [
    '_dream_context/automations/*.md',
    '_dream_context/automations/cache/*.json',
    '_dream_context/automations/output/*/*',
    '_dream_context/automations/threads/*/*',
    '!_dream_context/automations/harbor-log.md',
    '!_dream_context/automations/threads/harbor-log/*',
    '',
  ].join('\n'));
  writeFileSync(join(contextRoot, '.gitignore'), 'automations/*.md\n');
}

describe('migration 0.50.2 — Threads posts never sync', () => {
  it('is registered and pending for an upgrade from 0.50.1', () => {
    expect(pendingMigrations('0.50.1', '0.50.2').map((m) => m.version)).toContain('0.50.2');
  });

  it('an upgraded vault ignores every post file afterwards (the shared slug included)', () => {
    seedPreThreadsVault();
    expect(ignored(projectRoot, POST_FILE)).toBe(false);
    const [result] = migration0502.steps.map((s) => s(contextRoot));
    expect(result.detected).toBe(false);
    expect(result.filesTouched.sort()).toEqual([join(contextRoot, '.gitignore'), join(projectRoot, '.gitignore')].sort());
    expect(ignored(projectRoot, POST_FILE)).toBe(true);
    expect(ignored(projectRoot, MEMBER_POST_FILE)).toBe(true);
    // The shared slug's own channel still publishes: the migration touched nothing else.
    expect(ignored(projectRoot, '_dream_context/automations/threads/harbor-log/2026-12-01.md')).toBe(false);
    expect(readFileSync(join(contextRoot, '.gitignore'), 'utf-8')).toContain('automations/posts/*/*');
  });

  it('is idempotent: a second run is detected and writes nothing', () => {
    seedPreThreadsVault();
    migration0502.steps[0](contextRoot);
    const before = readFileSync(join(projectRoot, '.gitignore'), 'utf-8');
    const again = migration0502.steps[0](contextRoot);
    expect(again.detected).toBe(true);
    expect(again.filesTouched).toEqual([]);
    expect(readFileSync(join(projectRoot, '.gitignore'), 'utf-8')).toBe(before);
  });

  it('a vault with no automations block and no posts is left alone', () => {
    const r = migration0502.steps[0](contextRoot);
    expect(r.detected).toBe(true);
    expect(existsSync(join(projectRoot, '.gitignore'))).toBe(false);
    expect(existsSync(join(contextRoot, '.gitignore'))).toBe(false);
  });

  it('a vault that already holds a posts folder but no block still gains the rule', () => {
    mkdirSync(join(contextRoot, 'automations', 'posts', '_super'), { recursive: true });
    const r = migration0502.steps[0](contextRoot);
    expect(r.detected).toBe(false);
    expect(ignored(projectRoot, POST_FILE)).toBe(true);
  });
});
