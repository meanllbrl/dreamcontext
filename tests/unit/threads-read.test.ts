/**
 * Threads read marks (plan threads C6, C7): per post, per machine, monotonic, with legacy seeding.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isPostUnread, markPostRead, markPostsRead, postReadMark, threadsReadPath } from '../../src/lib/threads/read.js';
import {
  appendPostEntry, appendThreadEntry, markThreadRead, newThreadEntryId, threadReadWatermark,
} from '../../src/lib/automations/threads.js';

let tmp: string;
let home: string;
let project: string;
let root: string;
const prevHome = process.env.HOME;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-threads-read-'));
  home = join(tmp, 'home');
  project = join(tmp, 'lumen-bakery');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'automations'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  process.env.HOME = home;
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'Lumen Bakery', path: project }] }));
});

afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

describe('markPostRead / postReadMark', () => {
  it('marks a real post, monotonic', () => {
    const e = appendPostEntry(root, '_super', { title: 'Report', text: '', home });
    const ref = `Lumen Bakery:_super:${e.runId}`;
    expect(postReadMark(ref, home)).toBeNull();
    expect(markPostRead(ref, e.id, home)).toBe(true);
    expect(postReadMark(ref, home)).toBe(e.id);
    const older = newThreadEntryId(Date.now() - 60_000);
    expect(markPostRead(ref, older, home)).toBe(false);
    expect(postReadMark(ref, home)).toBe(e.id);
  });

  it('refuses a ref that names nothing or a bad id, writing nothing', () => {
    expect(markPostRead('Lumen Bakery:_super:2026-01-01T00:00:00.000Z', newThreadEntryId(), home)).toBe(false);
    expect(markPostRead('junk', newThreadEntryId(), home)).toBe(false);
    const e = appendPostEntry(root, '_super', { title: 'Report', text: '', home });
    expect(markPostRead(`Lumen Bakery:_super:${e.runId}`, 'not-an-id', home)).toBe(false);
  });

  it('a corrupt file reads as nothing read', () => {
    writeFileSync(threadsReadPath(home), '[[[');
    expect(postReadMark('x', home)).toBeNull();
  });

  it('opening a legacy run post also advances that agent\'s old watermark to the run\'s own newest entry', () => {
    const runId = new Date(Date.now() - 3600_000).toISOString();
    const a = appendThreadEntry(root, 'night-digest', { runId, kind: 'agent', text: 'news', via: 'cli' });
    const ref = `Lumen Bakery:night-digest:${runId}`;
    // A reply post elsewhere is newer than the run: the agent watermark stops at the run's entry.
    const newer = newThreadEntryId(Date.now() + 1000);
    markPostRead(ref, newer, home);
    expect(postReadMark(ref, home)).toBe(newer);
    expect(threadReadWatermark(root, 'night-digest', home)).toBe(a.id);
  });
});

describe('markPostsRead (rows seen in the feed)', () => {
  it('marks each seen post, writes nothing for a bad item, and never moves the agent watermark', () => {
    const olderRun = new Date(Date.now() - 2 * 3600_000).toISOString();
    const newerRun = new Date(Date.now() - 3600_000).toISOString();
    const older = appendThreadEntry(root, 'night-digest', { runId: olderRun, kind: 'agent', text: 'old news', via: 'cli' });
    const newer = appendThreadEntry(root, 'night-digest', { runId: newerRun, kind: 'agent', text: 'news', via: 'cli' });
    const newerRef = `Lumen Bakery:night-digest:${newerRun}`;
    const olderRef = `Lumen Bakery:night-digest:${olderRun}`;
    expect(markPostsRead([{ ref: newerRef, lastId: newer.id }, { ref: 'junk', lastId: newer.id }], home)).toEqual([newerRef]);
    expect(postReadMark(newerRef, home)).toBe(newer.id);
    expect(threadReadWatermark(root, 'night-digest', home)).toBeNull();
    // The older run he never saw is still unread.
    expect(isPostUnread({ ref: olderRef, newestCountedId: older.id, newestCountedAt: older.at, legacy: { root, slug: 'night-digest' } }, { home })).toBe(true);
  });
});

describe('isPostUnread (C7 with C6 seeding)', () => {
  const now = Date.parse('2026-12-06T12:00:00.000Z');
  const idAt = (iso: string) => newThreadEntryId(Date.parse(iso));

  it('a new post with no mark is unread until marked; a later entry raises it again', () => {
    const id1 = idAt('2026-11-01T10:00:00.000Z');
    const q = { ref: 'Lumen Bakery:_super:2026-11-01T10:00:00.000Z', newestCountedId: id1, newestCountedAt: '2026-11-01T10:00:00.000Z' };
    expect(isPostUnread(q, { home, nowMs: now, marks: {} })).toBe(true); // never seeded, even when old
    expect(isPostUnread(q, { home, nowMs: now, marks: { [q.ref]: id1 } })).toBe(false);
    const id2 = idAt('2026-12-06T11:00:00.000Z');
    expect(isPostUnread({ ...q, newestCountedId: id2 }, { home, nowMs: now, marks: { [q.ref]: id1 } })).toBe(true);
  });

  it('nothing counted is never unread', () => {
    expect(isPostUnread({ ref: 'r', newestCountedId: null, newestCountedAt: null }, { home, marks: {} })).toBe(false);
  });

  it('a legacy post seeds read at or below the old watermark, or when older than 14 days', () => {
    const legacy = { root, slug: 'night-digest' };
    const recent = idAt('2026-12-05T10:00:00.000Z');
    const q = { ref: 'Lumen Bakery:night-digest:2026-12-05T09:00:00.000Z', newestCountedId: recent, newestCountedAt: '2026-12-05T10:00:00.000Z', legacy };
    expect(isPostUnread(q, { home, nowMs: now, marks: {} })).toBe(true);
    markThreadRead(root, 'night-digest', recent, home, now);
    expect(isPostUnread(q, { home, nowMs: now, marks: {} })).toBe(false);
    const old = idAt('2026-11-10T10:00:00.000Z');
    const qOld = { ...q, legacy: { root, slug: 'other-agent' }, newestCountedId: old, newestCountedAt: '2026-11-10T10:00:00.000Z' };
    expect(isPostUnread(qOld, { home, nowMs: now, marks: {} })).toBe(false);
    // An explicit mark always wins over seeding.
    expect(isPostUnread(q, { home, nowMs: now, marks: { [q.ref]: idAt('2026-12-01T00:00:00.000Z') } })).toBe(true);
  });
});
