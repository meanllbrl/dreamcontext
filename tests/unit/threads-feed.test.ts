/**
 * The Threads feed (plan threads C2, C7, settled r3-security-1): every registered vault's posts,
 * newest first; replies joined by replyTo; unread per post; the phone view. Invented projects.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildThreadsFeed, dropSameDayRepeats, PHONE_HIDDEN_LINE, readThreadDetail, unreadSummary } from '../../src/lib/threads/feed.js';
import { appendPostEntry, appendThreadEntry, postsDir, readPostRecord, threadDayPath } from '../../src/lib/automations/threads.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { writeChannel } from '../../src/lib/threads/channels.js';
import { markPostRead } from '../../src/lib/threads/read.js';

let tmp: string;
let home: string;
let orbit: string;
let lumen: string;
const prevHome = process.env.HOME;
const ORBIT = 'Orbit Garden';
const LUMEN = 'Lumen Bakery';
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000);

function project(name: string): string {
  const p = join(tmp, name.toLowerCase().replace(/\s+/g, '-'));
  mkdirSync(join(p, '_dream_context', 'automations'), { recursive: true });
  return join(p, '_dream_context');
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-threads-feed-'));
  home = join(tmp, 'home');
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  process.env.HOME = home;
  orbit = project(ORBIT);
  lumen = project(LUMEN);
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({
    vaults: [{ name: ORBIT, path: join(orbit, '..') }, { name: LUMEN, path: join(lumen, '..') }],
  }));
});

afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

const refOf = (vault: string, author: string, postId: string) => `${vault}:${author}:${postId}`;

describe('what is a post (C2)', () => {
  it('a Super, a member and a global agent post; all show newest first with their author kinds', () => {
    mkdirSync(join(home, '.dreamcontext', 'agents'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'agents', 'scout-nine.md'), '---\nname: Scout\n---\n');
    const s = appendPostEntry(orbit, '_super', { title: 'Release notes', text: 'v2', now: at(30), home });
    const m = appendPostEntry(lumen, 'scribe-zeta', { title: 'Copy draft', text: 'draft', now: at(20), home });
    const g = appendPostEntry(orbit, 'scout-nine', { title: 'Market scan', text: 'scan', now: at(10), home });
    const { posts, failed } = buildThreadsFeed({ home });
    expect(failed).toEqual([]);
    expect(posts.map((p) => p.ref)).toEqual([
      refOf(ORBIT, 'scout-nine', g.runId), refOf(LUMEN, 'scribe-zeta', m.runId), refOf(ORBIT, '_super', s.runId),
    ]);
    expect(posts.map((p) => p.author.kind)).toEqual(['global', 'member', 'super']);
    // A plain post that is not his, asks him nothing and is not Priority adds nothing (okunmadi-sayisi C9).
    expect(posts[2]).toMatchObject({ project: ORBIT, title: 'Release notes', body: 'v2', source: 'post', priority: 'normal', unread: false });
  });

  it('a reply post is not a post; it joins under the original, its author read from its own folder', () => {
    const s = appendPostEntry(orbit, '_super', { title: 'Need a logo', text: '', now: at(30), home });
    const ref = refOf(ORBIT, '_super', s.runId);
    appendPostEntry(lumen, 'scribe-zeta', { replyTo: ref, text: 'Here are three.', now: at(5), home });
    const { posts } = buildThreadsFeed({ home });
    expect(posts).toHaveLength(1);
    expect(posts[0].replies).toHaveLength(1);
    expect(posts[0].replies[0]).toMatchObject({ project: LUMEN, text: 'Here are three.', author: { kind: 'member', slug: 'scribe-zeta' } });
  });

  it('a legacy run post shows; a silent run and a thread the owner opened do not', () => {
    createAutomation(orbit, { slug: 'night-digest', title: 'Night digest', days: 'daily', at: '09:00', prompt: 'x' });
    const r1 = at(40).toISOString();
    appendThreadEntry(orbit, 'night-digest', { runId: r1, kind: 'system', event: 'started', text: '', via: 'runner', now: at(40) });
    appendThreadEntry(orbit, 'night-digest', { runId: r1, kind: 'agent', text: '**Sales** up', via: 'cli', title: 'Sales digest', now: at(39) });
    const r2 = at(30).toISOString();
    appendThreadEntry(orbit, 'night-digest', { runId: r2, kind: 'system', event: 'started', text: '', via: 'runner', now: at(30) });
    appendThreadEntry(orbit, 'night-digest', { runId: r2, kind: 'system', event: 'ok', text: '', via: 'runner', now: at(29) });
    const r3 = at(20).toISOString();
    appendThreadEntry(orbit, 'night-digest', { runId: r3, kind: 'user', text: 'hey', via: 'dashboard', now: at(20) });
    appendThreadEntry(orbit, 'night-digest', { runId: r3, kind: 'agent', text: 'hi', via: 'cli', now: at(19) });
    const { posts } = buildThreadsFeed({ home });
    expect(posts.map((p) => p.ref)).toEqual([refOf(ORBIT, 'night-digest', r1)]);
    expect(posts[0]).toMatchObject({ source: 'run', title: 'Sales digest', author: { kind: 'run', slug: 'night-digest' }, run: { slug: 'night-digest', runId: r1 } });
  });

  it('the same report twice in one day shows once, the newest; its counts agree (owner review, 16 Dec)', () => {
    const first = appendPostEntry(orbit, '_super', { title: 'Event guide is 107 KB', text: 'first', now: at(2), home });
    const again = appendPostEntry(orbit, '_super', { title: 'Event guide is 107 KB', text: 'again', now: at(1), home });
    appendPostEntry(orbit, '_super', { title: 'Another report', text: '', now: at(1), home });
    const { posts } = buildThreadsFeed({ home });
    const titled = posts.filter((p) => p.title === 'Event guide is 107 KB');
    expect(titled.map((p) => p.ref)).toEqual([refOf(ORBIT, '_super', again.runId)]);
    expect(posts.some((p) => p.ref === refOf(ORBIT, '_super', first.runId))).toBe(false);
    expect(unreadSummary({ home }).count).toBe(posts.filter((p) => p.unread).length);
    // Its own page (a link to the older one) still opens.
    expect(readThreadDetail(refOf(ORBIT, '_super', first.runId), { home })).not.toBeNull();
  });

  it('an older repeat he answered or handed on is never hidden', () => {
    const a = { source: 'post' as const, author: { kind: 'super' as const, slug: '_super', name: 'S' }, project: ORBIT, title: 'Same', said: [], handed: [] };
    const newer = { post: { ...a, ref: 'n', at: at(1).toISOString(), replies: [] } };
    const answered = { post: { ...a, ref: 'o', at: at(2).toISOString(), replies: [{ ref: 'r' }] } };
    const quiet = { post: { ...a, ref: 'q', at: at(3).toISOString(), replies: [] } };
    const out = dropSameDayRepeats([newer, answered, quiet] as never[]) as { post: { ref: string } }[];
    expect(out.map((b) => b.post.ref)).toEqual(['n', 'o']);
  });

  it('a post stored as a question (needs-yes, retired 25 Dec) reads as an ordinary post, whole and plain, even when it was marked Priority', () => {
    const post = appendPostEntry(orbit, '_super', { title: 'Raise the price?', text: 'Held 14 days.\n\nYes: it goes live.\nNo: it goes back.', postKind: 'report', priority: 'priority', now: at(3), home });
    const dir = postsDir(orbit);
    for (const f of readdirSync(join(dir, '_super'))) {
      const file = join(dir, '_super', f);
      writeFileSync(file, readFileSync(file, 'utf-8').replace('"postKind": "report"', '"postKind": "needs-yes"').replace('"postKind":"report"', '"postKind":"needs-yes"'));
      expect(readFileSync(file, 'utf-8')).toContain('needs-yes');
    }
    // The stored word stays on the entry: its content hash covers it.
    expect(readPostRecord(orbit, '_super', post.runId, home)[0].postKind).toBe('needs-yes');
    const shown = buildThreadsFeed({ home }).posts.find((p) => p.title === 'Raise the price?')!;
    expect(shown).toMatchObject({ postKind: null, priority: 'normal', unread: false });
    expect(shown.body).toContain('No: it goes back.');
    expect(unreadSummary({ home })).toMatchObject({ count: 0, priority: false });
    expect(readThreadDetail(refOf(ORBIT, '_super', post.runId), { home })!.post).toMatchObject({ postKind: null, priority: 'normal' });
    // Any other Priority post stays one.
    appendPostEntry(orbit, '_super', { title: 'Checkout is down', text: 'Since 10:05.', priority: 'priority', now: at(1), home });
    expect(buildThreadsFeed({ home }).posts.find((p) => p.title === 'Checkout is down')).toMatchObject({ priority: 'priority', unread: true });
    expect(unreadSummary({ home })).toMatchObject({ count: 1, priority: true });
  });

  it('a project whose folder is gone is skipped, never a load error (owner review, 16 Dec); the others still show', () => {
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({
      vaults: [{ name: ORBIT, path: join(orbit, '..') }, { name: 'Ghost Works', path: join(tmp, 'ghost-works') }],
    }));
    appendPostEntry(orbit, '_super', { title: 'Still here', text: '', home });
    const { posts, failed } = buildThreadsFeed({ home });
    expect(failed).toEqual([]);
    expect(posts).toHaveLength(1);
  });

  it('a brain that is there but cannot be read is reported; the others still show', () => {
    const locked = join(tmp, 'locked-works');
    const lockedPosts = postsDir(join(locked, '_dream_context'));
    mkdirSync(lockedPosts, { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({
      vaults: [{ name: ORBIT, path: join(orbit, '..') }, { name: 'Locked Works', path: locked }],
    }));
    appendPostEntry(orbit, '_super', { title: 'Still here', text: '', home });
    chmodSync(lockedPosts, 0o000);
    try {
      const { posts, failed } = buildThreadsFeed({ home });
      expect(failed).toEqual(['Locked Works']);
      expect(posts).toHaveLength(1);
    } finally {
      chmodSync(lockedPosts, 0o755);
    }
  });
});

describe('channels and filters', () => {
  it('a known channel shows (archived too, flagged); unknown reads as All only; filters narrow', () => {
    writeChannel('create', { name: 'Engineering' }, home);
    writeChannel('create', { name: 'Design' }, home);
    const e = appendPostEntry(orbit, '_super', { title: 'Build green', text: '', channel: 'engineering', priority: 'priority', now: at(30), home });
    const d = appendPostEntry(orbit, '_super', { title: 'Mockups', text: '', channel: 'design', now: at(20), home });
    const u = appendPostEntry(lumen, '_super', { title: 'Lost', text: '', channel: 'marketing', now: at(10), home });
    writeChannel('archive', { id: 'design' }, home);
    const all = buildThreadsFeed({ home }).posts;
    const byRef = new Map(all.map((p) => [p.ref, p]));
    expect(byRef.get(refOf(ORBIT, '_super', e.runId))).toMatchObject({ channel: 'engineering', channelArchived: false });
    expect(byRef.get(refOf(ORBIT, '_super', d.runId))).toMatchObject({ channel: 'design', channelArchived: true });
    expect(byRef.get(refOf(LUMEN, '_super', u.runId))).toMatchObject({ channel: null });
    expect(buildThreadsFeed({ home, filters: { channel: 'engineering' } }).posts.map((p) => p.title)).toEqual(['Build green']);
    expect(buildThreadsFeed({ home, filters: { channel: 'all' } }).posts).toHaveLength(3);
    expect(buildThreadsFeed({ home, filters: { priority: true } }).posts.map((p) => p.title)).toEqual(['Build green']);
    expect(buildThreadsFeed({ home, filters: { project: LUMEN } }).posts.map((p) => p.title)).toEqual(['Lost']);
    expect(buildThreadsFeed({ home, filters: { from: 'super' } }).posts).toHaveLength(3);
    expect(buildThreadsFeed({ home, filters: { from: 'scribe-zeta' } }).posts).toHaveLength(0);
  });
});

describe('unread (C7)', () => {
  it('the count, the Priority tint and each channel count read one rule; opening drops it; a reply raises it', () => {
    writeChannel('create', { name: 'Engineering' }, home);
    const p1 = appendPostEntry(orbit, '_super', { title: 'Urgent', text: '', priority: 'priority', channel: 'engineering', now: at(30), home });
    appendPostEntry(lumen, 'scribe-zeta', { title: 'FYI', text: '', now: at(20), home });
    let sum = unreadSummary({ home });
    // Only the Priority post counts; the plain FYI is not his (okunmadi-sayisi C9).
    expect(sum.count).toBe(1);
    expect(sum.priority).toBe(true);
    expect(sum.channels).toEqual([expect.objectContaining({ id: 'engineering', unread: 1, archived: false })]);
    // The channel's opening date rides with it, an ISO stamp ("You opened this channel on …").
    expect(Number.isNaN(Date.parse(sum.channels[0].createdAt))).toBe(false);
    const ref = refOf(ORBIT, '_super', p1.runId);
    markPostRead(ref, readThreadDetail(ref, { home })!.post.lastId, home);
    sum = unreadSummary({ home });
    expect(sum.count).toBe(0);
    expect(sum.priority).toBe(false);
    expect(buildThreadsFeed({ home, filters: { unread: true } }).posts.map((p) => p.title)).toEqual([]);
    // A reply under the Priority post raises it again.
    appendPostEntry(lumen, 'scribe-zeta', { replyTo: ref, text: 'On it', now: new Date(Date.now() + 1000), home });
    expect(unreadSummary({ home }).count).toBe(1);
  });

  it('the owner\'s own text under a post never raises its count', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Plan', text: '', now: at(30), home });
    const ref = refOf(ORBIT, '_super', p.runId);
    markPostRead(ref, p.id, home);
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'looks good', now: at(1), home });
    expect(unreadSummary({ home }).count).toBe(0);
  });

  it('his own act never raises a post: queued and on-it lines do not count; answered does, once', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Plan', text: '', now: at(30), home });
    const ref = refOf(ORBIT, '_super', p.runId);
    markPostRead(ref, p.id, home);
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'do it', handoffs: [{ id: 'h2', target: `super:${LUMEN}`, intent: 'job' }], now: at(10), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'queued', handoff: 'h2', text: 'Handed over', now: at(10), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'on-it', handoff: 'h2', text: 'on it', now: at(9), home });
    expect(unreadSummary({ home }).count).toBe(0);
    appendPostEntry(lumen, '_super', { replyTo: ref, text: 'Done', handoff: 'h2', now: at(5), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'answered', handoff: 'h2', text: 'answered', now: at(5), home });
    expect(unreadSummary({ home }).count).toBe(1);
  });

  it('a refused hand-off line is news', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Plan', text: '', now: at(30), home });
    markPostRead(refOf(ORBIT, '_super', p.runId), p.id, home);
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'ask them', handoffs: [{ id: 'h3', target: `super:${LUMEN}`, intent: 'job' }], now: at(6), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'refused', handoff: 'h3', text: 'Lumen Bakery\'s Super Agent is off', now: at(5), home });
    expect(unreadSummary({ home }).count).toBe(1);
  });

  it('hand-off lines show their newest state', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Plan', text: '', now: at(30), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'do it', handoffs: [{ id: 'h1', target: `super:${LUMEN}`, intent: 'job' }], now: at(10), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'queued', handoff: 'h1', text: 'Handed to Lumen Bakery\'s Super Agent as a job', now: at(10), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'on-it', handoff: 'h1', text: 'on it 10:02', now: at(9), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'answered', handoff: 'h1', text: 'answered 10:20', now: at(5), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'on-it', handoff: 'h1', text: 'late', now: at(4), home });
    const [post] = buildThreadsFeed({ home }).posts;
    expect(post.handed).toHaveLength(1);
    expect(post.handed[0]).toMatchObject({ id: 'h1', target: `super:${LUMEN}`, intent: 'job', state: 'answered', line: 'answered 10:20' });
  });
});

describe('phone view (settled r3-security-1)', () => {
  it('only exposed vaults\' posts; a reply or hand-off from a vault not on the phone is a bodyless line that never counts', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Launch plan', text: '', now: at(30), home });
    appendPostEntry(lumen, '_super', { title: 'Lumen only', text: '', now: at(25), home });
    const ref = refOf(ORBIT, '_super', p.runId);
    markPostRead(ref, p.id, home);
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'ask them', handoffs: [{ id: 'h9', target: `member:${LUMEN}/scribe-zeta`, intent: 'job' }], now: at(20), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'queued', handoff: 'h9', text: 'Handed to Scribe as a job', now: at(20), home });
    appendPostEntry(lumen, 'scribe-zeta', { replyTo: ref, text: 'secret lumen answer', handoff: 'h9', now: at(10), home });

    const phone = { exposed: [ORBIT] };
    const { posts } = buildThreadsFeed({ home, phone });
    expect(posts.map((x) => x.ref)).toEqual([ref]);
    expect(posts[0].replies).toEqual([{ hidden: true, line: PHONE_HIDDEN_LINE }]);
    expect(posts[0].handed).toEqual([{ hidden: true, line: PHONE_HIDDEN_LINE }]);
    expect(JSON.stringify(posts)).not.toContain('secret lumen answer');
    expect(JSON.stringify(posts)).not.toContain(LUMEN);
    expect(posts[0].unread).toBe(false);
    expect(unreadSummary({ home, phone }).count).toBe(0);
    // The desktop counts it (the Lumen-only post is not his: it adds nothing, okunmadi-sayisi C9).
    expect(unreadSummary({ home }).count).toBe(1);

    const detail = readThreadDetail(ref, { home, phone })!;
    expect(JSON.stringify(detail)).not.toContain('secret lumen answer');
    expect(JSON.stringify(detail)).not.toContain(LUMEN);
    expect(readThreadDetail(refOf(LUMEN, '_super', posts[0].at), { home, phone })).toBeNull();
    // His words still say they went somewhere (never "reached no one"), never where.
    const said = detail.entries.find((e) => e.kind === 'user');
    expect(said).toMatchObject({ handoffs: [], handedAway: 1 });
    // The desktop record carries no such field.
    expect(readThreadDetail(ref, { home })!.entries.find((e) => e.kind === 'user')).not.toHaveProperty('handedAway');
  });

  it('a refused hand-off to a project not on the phone is marked failed and never counts as handed away', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Ask', text: '', now: at(30), home });
    const ref = refOf(ORBIT, '_super', p.runId);
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'ask them', handoffs: [{ id: 'r1', target: `super:${LUMEN}`, intent: 'job' }], now: at(20), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'refused', handoff: 'r1', text: 'Lumen Bakery\'s Super Agent is off', now: at(19), home });
    const phone = { exposed: [ORBIT] };
    const [post] = buildThreadsFeed({ home, phone }).posts;
    expect(post.handed).toEqual([{ hidden: true, line: PHONE_HIDDEN_LINE, failed: true }]);
    const detail = readThreadDetail(ref, { home, phone })!;
    expect(detail.entries.find((e) => e.kind === 'user')).not.toHaveProperty('handedAway');
    expect(JSON.stringify(detail)).not.toContain(LUMEN);
  });

  it('a phone sees no hand-off to a global agent', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Scan', text: '', now: at(30), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'go', handoffs: [{ id: 'g1', target: 'global:scout-nine', intent: 'fyi' }], now: at(20), home });
    const [post] = buildThreadsFeed({ home, phone: { exposed: [ORBIT] } }).posts;
    expect(post.handed).toEqual([{ hidden: true, line: PHONE_HIDDEN_LINE }]);
  });
});

describe('readThreadDetail', () => {
  it('the post, its record as data, its replies and hand-offs; null for a reply ref or nothing', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Q4 report', text: 'body', now: at(30), home });
    const ref = refOf(ORBIT, '_super', p.runId);
    const r = appendPostEntry(lumen, 'scribe-zeta', { replyTo: ref, text: 'Read it', now: at(5), home });
    const d = readThreadDetail(ref, { home })!;
    expect(d.post.ref).toBe(ref);
    expect(d.entries.map((e) => e.id)).toEqual([p.id]);
    expect(d.replies).toHaveLength(1);
    expect(d.handed).toEqual([]);
    expect(readThreadDetail(refOf(LUMEN, 'scribe-zeta', r.runId), { home })).toBeNull();
    expect(readThreadDetail('nonsense', { home })).toBeNull();
  });
});

describe('run posts live as long as session posts (C2, C6)', () => {
  const DAY = 24 * 60;

  function oldRun(slug: string, daysAgo: number): { runId: string; first: ReturnType<typeof appendThreadEntry> } {
    const fired = at(daysAgo * DAY);
    const runId = fired.toISOString();
    appendThreadEntry(orbit, slug, { runId, kind: 'system', event: 'started', text: '', via: 'runner', now: fired });
    const first = appendThreadEntry(orbit, slug, { runId, kind: 'agent', text: 'Monthly numbers', via: 'cli', title: 'Monthly report', channel: 'engineering', now: new Date(fired.getTime() + 1) });
    return { runId, first };
  }

  it('a 30-day-old run post stays in All and its channel, seeded read; an answer under it raises it', () => {
    createAutomation(orbit, { slug: 'month-close', title: 'Month close', days: 'daily', at: '09:00', prompt: 'x' });
    writeChannel('create', { name: 'Engineering' }, home);
    const { runId } = oldRun('month-close', 30);
    const ref = refOf(ORBIT, 'month-close', runId);
    let feed = buildThreadsFeed({ home }).posts;
    expect(feed.map((p) => p.ref)).toEqual([ref]);
    expect(feed[0]).toMatchObject({ title: 'Monthly report', channel: 'engineering', unread: false });
    expect(buildThreadsFeed({ home, filters: { channel: 'engineering' } }).posts.map((p) => p.ref)).toEqual([ref]);
    expect(readThreadDetail(ref, { home })).not.toBeNull();
    appendPostEntry(lumen, '_super', { replyTo: ref, text: 'Checked the numbers', now: at(1), home });
    feed = buildThreadsFeed({ home }).posts;
    expect(feed[0].replies).toHaveLength(1);
    // A reply under a run post he never wrote in is not his (okunmadi-sayisi C9).
    expect(feed[0].unread).toBe(false);
    // He asks under it; the answer that follows raises it.
    appendThreadEntry(orbit, 'month-close', { runId, kind: 'user', text: 'Why?', via: 'dashboard', now: at(1) });
    appendPostEntry(lumen, '_super', { replyTo: ref, text: 'A refund batch.', now: new Date(Date.now() + 1000), home });
    feed = buildThreadsFeed({ home }).posts;
    expect(feed[0].unread).toBe(true);
  });

  it('a run resumed after day 15 is the same post, its first agent entry, never his reply', () => {
    createAutomation(orbit, { slug: 'month-close', title: 'Month close', days: 'daily', at: '09:00', prompt: 'x' });
    const { runId, first } = oldRun('month-close', 20);
    appendThreadEntry(orbit, 'month-close', { runId, kind: 'user', text: 'Why is March down?', via: 'dashboard', now: at(2 * 60) });
    appendThreadEntry(orbit, 'month-close', { runId, kind: 'agent', text: 'A refund batch.', via: 'cli', now: at(60) });
    const ref = refOf(ORBIT, 'month-close', runId);
    let [post] = buildThreadsFeed({ home }).posts;
    expect(post).toMatchObject({ ref, title: 'Monthly report', body: 'Monthly numbers', at: first.at });
    // His question and the run's later answer are the messages under it (the feed's reply count).
    expect(post.said.map((x) => x.kind)).toEqual(['owner', 'agent']);

    // The first day file is gone (pruned or never synced here): still the same post, from the
    // first surviving agent entry, not from the owner's reply.
    const dayOne = threadDayPath(orbit, 'month-close', new Date(runId));
    expect(existsSync(dayOne)).toBe(true);
    rmSync(dayOne);
    [post] = buildThreadsFeed({ home }).posts;
    expect(post.ref).toBe(ref);
    // No title of its own: its one line is the title, shown once (the body keeps the rest).
    expect(post).toMatchObject({ title: 'A refund batch.', body: '' });
    expect(post.title).not.toBe('Why is March down?');
  });
});

