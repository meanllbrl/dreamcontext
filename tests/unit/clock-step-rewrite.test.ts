import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWhiteboard, listWhiteboards, resolveWhiteboardPath, whiteboardRev } from '../../src/lib/whiteboards/store.js';
import { isSettled, mtimeStamp, settledMtime } from '../../src/lib/file-identity.js';
import { fileCacheStats, readFileCached, readFileCachedSync, resetFileCacheForTests } from '../../src/lib/live-data/file-cache.js';
import { vaultKindRev } from '../../src/lib/live-data/change-stamps.js';
import { resolveAgentSession } from '../../src/lib/agent-session-map.js';
import { readTaskHead } from '../../src/lib/task-heads.js';
import { fileEtag } from '../../src/server/media.js';
import { backupAppData } from '../../src/lib/apps/data-backup.js';

// A file rewritten with the same size inside one step of the clock behind file times keeps its
// (mtime, size). The clock is frozen here: no test depends on how fast the machine is.
const T = Date.parse('2026-01-02T03:04:05.000Z');
let root: string;

/** Write `text` as if it landed in the clock step at T. */
function put(file: string, text: string): void {
  writeFileSync(file, text);
  utimesSync(file, new Date(T), new Date(T));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-clock-step-'));
  mkdirSync(join(root, 'state'), { recursive: true });
  vi.useFakeTimers({ toFake: ['Date'], now: T + 5 });
});
afterEach(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); });

describe('a same-size rewrite in one clock step is seen', () => {
  it('board list and board rev', () => {
    const { slug } = createWhiteboard(root, 'one', '', { group: 'tilki' });
    const { file } = resolveWhiteboardPath(root, slug);
    const before = readFileSync(file, 'utf-8');
    put(file, before);
    expect(listWhiteboards(root)[0].group).toBe('tilki');
    const rev = whiteboardRev(root, slug);
    put(file, before.replace('tilki', 'Tilki'));
    expect(listWhiteboards(root)[0].group).toBe('Tilki');
    expect(whiteboardRev(root, slug)).not.toBe(rev);
  });

  it('a pane moved to another conversation (kept by time alone)', () => {
    const tab = '11111111-1111-4111-8111-111111111111';
    const dir = join(root, 'state', '.agent-session-map');
    mkdirSync(dir, { recursive: true });
    const at = (id: string): string => JSON.stringify({ current: id, updated: '2026-01-02' });
    const a = '22222222-2222-4222-8222-222222222222';
    const b = '33333333-3333-4333-8333-333333333333';
    put(join(dir, `${tab}.json`), at(a));
    expect(resolveAgentSession(root, tab)).toBe(a);
    put(join(dir, `${tab}.json`), at(b));
    expect(resolveAgentSession(root, tab)).toBe(b);
  });

  it('an App\'s data backup: a save right after the copy is backed up too, and an unchanged folder once', async () => {
    const data = join(root, 'data');
    mkdirSync(data);
    const f = join(data, 'state.json');
    put(f, '{"n":5}');
    const backup = () => backupAppData(root, 'hash1', data, { reason: 'interval' });
    expect(await backup()).toMatchObject({ ok: true });
    put(f, '{"n":6}');
    expect(await backup()).toMatchObject({ ok: true });
    vi.setSystemTime(T + 1000);
    expect(await backup()).toMatchObject({ ok: true });
    expect(await backup()).toMatchObject({ skipped: 'unchanged' });
  });

  it('an ETag, and a list\'s change number: the tag of the step is never given again', async () => {
    const st = { size: 10, mtimeMs: T };
    const inStep = fileEtag(st);
    expect(fileEtag(st)).not.toBe(inStep);
    put(join(root, 'state', 't.md'), '---\nstatus: todo\n---\n');
    const rev = await vaultKindRev(root, 'tasks', { home: root });
    vi.setSystemTime(T + 1000);
    expect(fileEtag(st)).not.toBe(inStep);
    expect(fileEtag(st)).toBe(fileEtag(st));
    const settled = await vaultKindRev(root, 'tasks', { home: root });
    expect(settled).not.toBe(rev);
    expect(await vaultKindRev(root, 'tasks', { home: root })).toBe(settled);
  });
});

describe('what the rule costs', () => {
  it('a read in the step is taken once more after it, then kept', async () => {
    resetFileCacheForTests();
    const p = join(root, 'a.json');
    put(p, '{"n":1}');
    for (const read of [() => readFileCached(p, 'async', JSON.parse), async () => readFileCachedSync(p, 'sync', JSON.parse)]) {
      vi.setSystemTime(T + 5);
      const from = fileCacheStats().reads;
      await read();
      vi.setSystemTime(T + 1000);
      await read();
      expect(fileCacheStats().reads - from).toBe(2);
      await read();
      expect(fileCacheStats().reads - from).toBe(2);
    }
  });

  it('a task\'s head read in the step is not kept, read after it is', () => {
    put(join(root, 'state', 't.md'), '---\nstatus: todo\n---\n');
    const first = readTaskHead(root, 't.md');
    expect(readTaskHead(root, 't.md')).not.toBe(first);
    vi.setSystemTime(T + 1000);
    const kept = readTaskHead(root, 't.md');
    expect(readTaskHead(root, 't.md')).toBe(kept);
  });

  it('the rule itself: too close either way is not settled, far is, ahead of the clock is', () => {
    expect([T, T + 16, T + 40, T - 16].map((at) => isSettled(T, at))).toEqual([false, false, false, false]);
    expect([T + 41, T - 5000].map((at) => isSettled(T, at))).toEqual([true, true]);
    expect(settledMtime(T, T + 1)).toBeNaN();
    expect(settledMtime(T, T + 100)).toBe(T);
    expect(mtimeStamp(T, T + 1)).not.toBe(mtimeStamp(T, T + 1));
    expect(mtimeStamp(T, T + 100)).toBe(String(T));
  });
});
