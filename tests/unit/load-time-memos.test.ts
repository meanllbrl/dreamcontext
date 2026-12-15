import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFrontmatterText, readTaskHead, readTaskHeads, readTaskHeadsOf, resetTaskHeadsForTests } from '../../src/lib/task-heads.js';
import { readFrontmatter } from '../../src/lib/frontmatter.js';
import { SyncLedger, MEMBERS_LIVE_MS, membersStale } from '../../src/lib/task-backend/sync-state.js';
import { getTaskSyncStatus } from '../../src/lib/task-backend/index.js';

// Task: opening the app is slow (2026-11-23). The scans that run on every app open read each
// task file's head and the sync state once per file stamp; a write anywhere is seen at once.

let root: string;
let ctx: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-load-memos-'));
  ctx = join(root, '_dream_context');
  mkdirSync(join(ctx, 'state'), { recursive: true });
  resetTaskHeadsForTests();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Rewrite a file and move its mtime, so the stamp changes even within one clock tick. */
function rewrite(path: string, text: string, at: number): void {
  writeFileSync(path, text);
  utimesSync(path, at, at);
}

describe('task heads memo', () => {
  it('reads every task head, and a rewritten file is read again', () => {
    const a = join(ctx, 'state', 'alpha.md');
    rewrite(a, '---\nname: Alpha\nagent: scout\n---\nbody\n', 1_000);
    writeFileSync(join(ctx, 'state', 'beta.md'), '---\nname: Beta\n---\n');
    writeFileSync(join(ctx, 'state', 'NOT-a-task.md'), '---\nname: X\n---\n');
    expect(readTaskHeads(ctx).map((h) => [h.slug, h.data.agent])).toEqual([['alpha', 'scout'], ['beta', undefined]]);
    // Same stamp: the same object comes back (no re-read).
    expect(readTaskHead(ctx, 'alpha.md')).toBe(readTaskHead(ctx, 'alpha.md'));
    rewrite(a, '---\nname: Alpha\nagent: other\n---\nbody\n', 2_000);
    expect(readTaskHead(ctx, 'alpha.md')?.data.agent).toBe('other');
  });

  it('a task file that will not parse is marked broken, and a symlink is never read', () => {
    writeFileSync(join(ctx, 'state', 'bad.md'), '---\nname: [unclosed\n---\n');
    const outside = join(root, 'secret.md');
    writeFileSync(outside, '---\nagent: scout\n---\n');
    symlinkSync(outside, join(ctx, 'state', 'link.md'));
    const heads = readTaskHeads(ctx);
    expect(heads.map((h) => [h.slug, h.broken])).toEqual([['bad', true]]);
    expect(readTaskHead(ctx, 'link.md')).toBeNull();
  });

  it('a file swapped for a symlink after it was cached is refused, not served from the memo', () => {
    const p = join(ctx, 'state', 'swap.md');
    writeFileSync(p, '---\nagent: scout\n---\n');
    expect(readTaskHead(ctx, 'swap.md')?.data.agent).toBe('scout');
    rmSync(p);
    const outside = join(root, 'other.md');
    writeFileSync(outside, '---\nagent: thief\n---\n');
    symlinkSync(outside, p);
    expect(readTaskHead(ctx, 'swap.md')).toBeNull();
  });
});

describe('sync state peek', () => {
  it('parses once per stamp, and a write through the ledger is seen by the next peek', () => {
    const ledger = new SyncLedger(ctx);
    ledger.writeSyncState({ watermark: null, tasks: { a: { last_synced_at: 1, pendingPush: true } } });
    expect(getTaskSyncStatus(ctx, null).pendingPush).toBe(1);
    expect(ledger.peekSyncState()).toBe(ledger.peekSyncState());
    ledger.writeSyncState({ watermark: 5, tasks: { a: { last_synced_at: 1 }, b: { last_synced_at: 1, pendingPush: true }, c: { last_synced_at: 1, pendingPush: true } } });
    const status = getTaskSyncStatus(ctx, null);
    expect(status.pendingPush).toBe(2);
    expect(status.watermark).toBe(5);
  });

  it('readMembers hands out a copy: a caller changing it never reaches the memo', () => {
    const ledger = new SyncLedger(ctx);
    ledger.writeMembers({ alice: { id: 'alice', name: 'alice' } });
    const m = ledger.readMembers();
    delete m.alice;
    expect(Object.keys(ledger.readMembers())).toEqual(['alice']);
  });

  it('a member roster is refreshed behind its answer only once it is older than the live window', () => {
    expect(membersStale(null, 10)).toBe(true);
    expect(membersStale(1_000, 1_000 + MEMBERS_LIVE_MS - 1)).toBe(false);
    expect(membersStale(1_000, 1_000 + MEMBERS_LIVE_MS)).toBe(true);
  });
});

describe('readFrontmatterText reads the head only', () => {
  it('stops at the closing line of the frontmatter, never reading a long body', () => {
    const p = join(ctx, 'state', 'long.md');
    writeFileSync(p, `---\nname: Long\nagent: scout\n---\n${'log line\n'.repeat(200_000)}`);
    expect(readFrontmatterText(p)).toBe('---\nname: Long\nagent: scout\n---\n');
    expect(readTaskHead(ctx, 'long.md')?.data).toEqual({ name: 'Long', agent: 'scout' });
  });

  it('a frontmatter longer than one chunk, with Turkish text across the boundary, reads whole', () => {
    const p = join(ctx, 'state', 'wide.md');
    const desc = 'çğış'.repeat(6000);
    writeFileSync(p, `---\nname: Geniş\ndescription: '${desc}'\nagent: scout\n---\nbody\n`);
    const head = readTaskHead(ctx, 'wide.md');
    expect(head?.data.description).toBe(desc);
    expect(head?.data.agent).toBe('scout');
  });

  it('a file without frontmatter, or with a dash rule in the body, parses the same as before', () => {
    const p = join(ctx, 'state', 'plain.md');
    writeFileSync(p, 'no frontmatter here\n---\nagent: scout\n');
    expect(readTaskHead(ctx, 'plain.md')?.data).toEqual({});
    const q = join(ctx, 'state', 'rule.md');
    writeFileSync(q, '---\nname: R\n---\nbody\n---\nagent: thief\n---\n');
    expect(readTaskHead(ctx, 'rule.md')?.data).toEqual({ name: 'R' });
  });
});

describe('a scan never reads through a symlinked task folder', () => {
  it('state/ as a symlink to a folder outside the brain reads nothing', () => {
    const outside = join(root, 'elsewhere');
    mkdirSync(outside);
    writeFileSync(join(outside, 'stolen.md'), '---\nagent: thief\n---\n');
    rmSync(join(ctx, 'state'), { recursive: true });
    symlinkSync(outside, join(ctx, 'state'));
    expect(readTaskHeads(ctx)).toEqual([]);
  });
});

// Task: dreamcontext slowness audit (2026-12-05), Unit 3. The session-start snapshot and the roadmap
// read every task file whole to take its frontmatter; they now read the head only.
describe('readTaskHeadsOf: the heads of a listing, as the whole-file reader saw them', () => {
  it('keeps the given order and files, and the data a whole-file read gives', () => {
    const s = join(ctx, 'state');
    writeFileSync(join(s, 'b-task.md'), `---\nname: B\nstatus: todo\nobjectives:\n  - x\n---\n## Why\nb\n${'log\n'.repeat(50_000)}`);
    writeFileSync(join(s, 'Odd_Name.md'), '---\nname: Odd\nstatus: completed\n---\nbody\n');
    writeFileSync(join(s, 'a-task.md'), '---\nname: A\nstatus: in_progress\ntags: [p]\n---\nbody\n');
    const files = [join(s, 'b-task.md'), join(s, 'Odd_Name.md'), join(s, 'a-task.md')];
    const heads = readTaskHeadsOf(ctx, files);
    expect(heads.map((h) => h?.slug)).toEqual(['b-task', 'Odd_Name', 'a-task']);
    for (const [i, f] of files.entries()) expect(heads[i]?.data).toEqual(readFrontmatter(f).data);
  });

  it('broken YAML, a symlink and a vanished file are null (the old reader skipped them too)', () => {
    const s = join(ctx, 'state');
    writeFileSync(join(s, 'broken.md'), '---\nname: [unclosed\n---\nbody\n');
    const outside = join(root, 'outside.md');
    writeFileSync(outside, '---\nname: Thief\nstatus: todo\n---\n');
    symlinkSync(outside, join(s, 'link.md'));
    expect(readTaskHeadsOf(ctx, [join(s, 'broken.md'), join(s, 'link.md'), join(s, 'gone.md')])).toEqual([null, null, null]);
  });
});
