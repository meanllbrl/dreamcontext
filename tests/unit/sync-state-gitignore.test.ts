/**
 * Plan dev-json-bolme acceptance 8: the ledger's temp files, a crashed writer's leftover and a moved-aside
 * corrupt ledger all live under state/.conflicts/, which both git lists already exclude: the project repo
 * (`ensureRemoteBackendGitignore`) and the brain-sync repo (`ensureBrainGitignore`). `git status` stays clean.
 * Fixture vault: fictional.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureRemoteBackendGitignore } from '../../src/lib/task-backend/paths.js';
import { ensureBrainGitignore } from '../../src/lib/git-sync/brain-repo.js';
import { SyncLedger, movedCorruptLedgers, resetSyncStateMemo, setLedgerWaitForTests } from '../../src/lib/task-backend/sync-state.js';

let root: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf-8' });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-ledger-git-')));
  resetSyncStateMemo();
  setLedgerWaitForTests(() => {});
});
afterEach(() => {
  setLedgerWaitForTests(null);
  resetSyncStateMemo();
  rmSync(root, { recursive: true, force: true });
});

/** Ledger writes, a crash-left temp file, and a corrupt ledger moved aside. */
function exercise(ctx: string): void {
  const ledger = new SyncLedger(ctx);
  ledger.updateTaskSync('orbit-tile-1', { localHash: 'a' });
  ledger.updateTaskSync('orbit-tile-1', { localHash: 'b' });
  ledger.enqueue({ id: 'op1', kind: 'push', slug: 'orbit-tile-1', ts: 1 });
  // A writer that died between its temp write and its rename.
  writeFileSync(join(ctx, 'state', '.conflicts', `..tasks-sync.json.${process.pid}.deadbeef.tmp`), '{"watermark":');
  // A dead corrupt queue, moved aside by the next strict read.
  const q = join(ctx, 'state', '.tasks-queue.json');
  writeFileSync(q, '[{"id": "op1"');
  const old = (Date.now() - 5 * 60_000) / 1000;
  utimesSync(q, old, old);
  ledger.enqueue({ id: 'op2', kind: 'push', slug: 'orbit-tile-2', ts: 2 });
  expect(movedCorruptLedgers(ctx)).toHaveLength(1);
}

describe('ledger files never reach git', () => {
  it('the project repo, after ensureRemoteBackendGitignore', () => {
    const ctx = join(root, '_dream_context');
    mkdirSync(join(ctx, 'state'), { recursive: true });
    writeFileSync(join(ctx, 'state', 'README.txt'), 'tracked\n');
    git(root, 'init', '-q');
    ensureRemoteBackendGitignore(root);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'init');
    exercise(ctx);
    expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('the brain-sync repo, after ensureBrainGitignore', () => {
    const ctx = join(root, '_dream_context');
    mkdirSync(join(ctx, 'state'), { recursive: true });
    mkdirSync(join(ctx, 'core'), { recursive: true });
    writeFileSync(join(ctx, 'core', '0.soul.md'), '# Orbit\n');
    git(ctx, 'init', '-q');
    ensureBrainGitignore(ctx, 'github');
    git(ctx, 'add', '-A');
    git(ctx, 'commit', '-q', '-m', 'init');
    exercise(ctx);
    expect(git(ctx, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });
});
