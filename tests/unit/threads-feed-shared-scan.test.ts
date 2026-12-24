/**
 * The Threads feed reads only what changed (owner, 24 Dec: Threads opened on "Loading…" every time):
 * the feed, the counts and a post's page share one scan, an unchanged project is not read again, and
 * nothing is ever answered stale or across views. Invented projects only.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildThreadsFeed, ownerName, readThreadDetail, unreadSummary, type FeedReply } from '../../src/lib/threads/feed.js';
import { appendPostEntry, appendThreadEntry, postsDir } from '../../src/lib/automations/threads.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { createQuestion } from '../../src/lib/automations/hitl.js';
import { writeChannel } from '../../src/lib/threads/channels.js';
import { markPostRead } from '../../src/lib/threads/read.js';
import { globalKindRev } from '../../src/lib/live-data/change-stamps.js';

const ORBIT = 'Orbit Garden';
const LUMEN = 'Lumen Bakery';
const prevHome = process.env.HOME;
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000);
const refOf = (vault: string, author: string, postId: string) => `${vault}:${author}:${postId}`;
let tmp: string;
let home: string;
let orbit: string;
let lumen: string;

function register(names: Record<string, string>): void {
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: Object.entries(names).map(([name, root]) => ({ name, path: join(root, '..') })) }));
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-threads-shared-'));
  home = join(tmp, 'home');
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  process.env.HOME = home;
  orbit = join(tmp, 'orbit-garden', '_dream_context');
  lumen = join(tmp, 'lumen-bakery', '_dream_context');
  for (const r of [orbit, lumen]) mkdirSync(join(r, 'automations'), { recursive: true });
  register({ [ORBIT]: orbit, [LUMEN]: lumen });
});

afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

const feed = () => buildThreadsFeed({ home }).posts;
const titles = () => feed().map((p) => p.title);

describe('one scan, shared', () => {
  it('nothing changed: the feed, a channel and a post\'s page are the same posts, not built again', () => {
    writeChannel('create', { name: 'Engineering' }, home);
    const p = appendPostEntry(orbit, '_super', { title: 'Build green', text: '', channel: 'engineering', now: at(30), home });
    const [first] = feed();
    expect(feed()[0]).toBe(first);
    expect(buildThreadsFeed({ home, filters: { channel: 'engineering' } }).posts[0]).toBe(first);
    unreadSummary({ home });
    expect(readThreadDetail(refOf(ORBIT, '_super', p.runId), { home })!.post).toBe(first);
  });

  it('a new post in one project does not read the other one again', () => {
    const p = appendPostEntry(lumen, '_super', { title: 'Oven plan', text: '', now: at(30), home });
    appendPostEntry(lumen, 'scribe-zeta', { replyTo: refOf(LUMEN, '_super', p.runId), text: 'Fine by me', now: at(20), home });
    const entries = () => (feed().find((x) => x.title === 'Oven plan')!.replies[0] as FeedReply).entries;
    const before = entries();
    appendPostEntry(orbit, '_super', { title: 'New one', text: '', now: at(1), home });
    expect(titles()).toEqual(['New one', 'Oven plan']);
    expect(entries()).toBe(before);
  });
});

describe('never stale: each change shows in the very next answer', () => {
  it('a post, its follow-up, a reply, a read mark and a channel change', () => {
    writeChannel('create', { name: 'Engineering' }, home);
    const p = appendPostEntry(orbit, '_super', { title: 'Plan', text: '', priority: 'priority', channel: 'engineering', now: at(30), home });
    const ref = refOf(ORBIT, '_super', p.runId);
    expect(titles()).toEqual(['Plan']);
    expect(unreadSummary({ home })).toMatchObject({ count: 1, channels: [{ id: 'engineering', unread: 1 }] });

    markPostRead(ref, p.id, home);
    expect(feed()[0].unread).toBe(false);
    expect(unreadSummary({ home }).count).toBe(0);

    appendPostEntry(lumen, 'scribe-zeta', { replyTo: ref, text: 'Done', now: at(5), home });
    expect(feed()[0].replies).toHaveLength(1);
    expect(unreadSummary({ home }).count).toBe(1);

    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'thanks', now: at(4), home });
    expect(feed()[0].said.map((s) => s.text)).toEqual(['thanks']);
    expect(readThreadDetail(ref, { home })!.entries).toHaveLength(2);

    writeChannel('archive', { id: 'engineering' }, home);
    expect(feed()[0].channelArchived).toBe(true);
    writeChannel('rename', { id: 'engineering', name: 'Build' }, home);
    expect(unreadSummary({ home }).channels[0].name).toBe('Build');
  });

  it('a member\'s first post, a run, its question and its automation\'s new title', () => {
    appendPostEntry(orbit, '_super', { title: 'Plan', text: '', now: at(60), home });
    expect(titles()).toEqual(['Plan']);
    appendPostEntry(lumen, 'scribe-zeta', { title: 'First words', text: '', now: at(50), home });
    expect(titles()).toEqual(['First words', 'Plan']);

    createAutomation(orbit, { slug: 'night-digest', title: 'Night digest', days: 'daily', at: '09:00', prompt: 'x' });
    const runId = at(40).toISOString();
    appendThreadEntry(orbit, 'night-digest', { runId, kind: 'agent', text: 'hi', via: 'cli', title: 'Digest', now: at(39) });
    expect(feed()[0]).toMatchObject({ title: 'Digest', author: { name: 'Night digest' } });
    expect(feed()[0].runWaits).toBeUndefined();

    createQuestion(orbit, { slug: 'night-digest', kind: 'question', runFiredAt: runId, title: 'Go?', body: 'Go?', sessionId: null } as never);
    expect(feed()[0].runWaits).toBe(true);

    const file = join(orbit, 'automations', 'night-digest.md');
    execFileSync('sed', ['-i.bak', 's/Night digest/Dawn digest/', file]);
    expect(feed()[0].author.name).toBe('Dawn digest');
  });

  it('a project leaves the registry, comes back, and one that moves behind a link is not followed', () => {
    appendPostEntry(orbit, '_super', { title: 'Orbit post', text: '', now: at(20), home });
    appendPostEntry(lumen, '_super', { title: 'Lumen post', text: '', now: at(10), home });
    expect(titles()).toEqual(['Lumen post', 'Orbit post']);
    register({ [ORBIT]: orbit });
    expect(titles()).toEqual(['Orbit post']);
    register({ [ORBIT]: orbit, [LUMEN]: lumen });
    expect(titles()).toEqual(['Lumen post', 'Orbit post']);
    // The very same files, now reached through a link: refused, though no file changed.
    renameSync(postsDir(lumen), join(tmp, 'elsewhere'));
    symlinkSync(join(tmp, 'elsewhere'), postsDir(lumen));
    expect(titles()).toEqual(['Orbit post']);
  });

  it('the owner\'s git name, the moment it changes', () => {
    execFileSync('git', ['init', '-q', join(orbit, '..')]);
    const set = (name: string) => execFileSync('git', ['-C', join(orbit, '..'), 'config', 'user.name', name]);
    set('Ada Vale');
    appendPostEntry(orbit, '_super', { title: 'Plan', text: '', now: at(30), home });
    expect(feed()[0].ownerName).toBe('Ada Vale');
    set('Ada Vale Moss');
    expect(ownerName(orbit)).toBe('Ada Vale Moss');
    expect(feed()[0].ownerName).toBe('Ada Vale Moss');
  });

  it('a channel change moves the `threads` number every open window watches', async () => {
    const before = await globalKindRev('threads', [orbit, lumen], { home });
    writeChannel('create', { name: 'Design' }, home);
    expect(await globalKindRev('threads', [orbit, lumen], { home })).not.toBe(before);
  });
});

describe('the phone view is never answered from another view\'s list', () => {
  it('the Mac, a phone, and a phone whose projects changed each get their own', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Orbit post', text: '', now: at(20), home });
    appendPostEntry(lumen, '_super', { title: 'Lumen post', text: '', now: at(10), home });
    appendPostEntry(lumen, 'scribe-zeta', { replyTo: refOf(ORBIT, '_super', p.runId), text: 'secret lumen answer', now: at(5), home });
    const phone = (...exposed: string[]) => JSON.stringify([
      buildThreadsFeed({ home, phone: { exposed } }), unreadSummary({ home, phone: { exposed } }), readThreadDetail(refOf(ORBIT, '_super', p.runId), { home, phone: { exposed } }),
    ]);
    for (let round = 0; round < 2; round++) {
      expect(titles()).toEqual(['Lumen post', 'Orbit post']);
      expect(phone(ORBIT, LUMEN)).toContain('secret lumen answer');
      const narrowed = phone(ORBIT);
      expect(narrowed).toContain('Orbit post');
      expect(narrowed).not.toMatch(/Lumen|secret/);
      expect(phone()).not.toMatch(/Orbit post|Lumen|secret/);
    }
  });
});

it('a copied project folder is its own project (two folders, the same files)', () => {
  appendPostEntry(orbit, '_super', { title: 'Orbit post', text: '', now: at(20), home });
  feed();
  const copy = join(tmp, 'orbit-copy', '_dream_context');
  cpSync(join(orbit, '..'), join(copy, '..'), { recursive: true });
  register({ [ORBIT]: orbit, 'Orbit Copy': copy });
  expect(feed().map((p) => p.project).sort()).toEqual(['Orbit Copy', ORBIT]);
});

it('one folder registered under two names answers for both, as a hand-edited registry can have it', () => {
  appendPostEntry(orbit, '_super', { title: 'Orbit post', text: '', now: at(20), home });
  register({ [ORBIT]: orbit, 'Orbit Again': orbit });
  for (let i = 0; i < 2; i++) expect(feed().map((p) => p.project).sort()).toEqual(['Orbit Again', ORBIT]);
});

it('the same registry line twice is one project, not a crash', () => {
  appendPostEntry(orbit, '_super', { title: 'Orbit post', text: '', now: at(20), home });
  const reg = join(home, '.dreamcontext', 'vaults.json');
  register({ [ORBIT]: orbit });
  const one = JSON.parse(readFileSync(reg, 'utf-8'));
  writeFileSync(reg, JSON.stringify({ ...one, vaults: [...one.vaults, ...one.vaults] }));
  for (let i = 0; i < 2; i++) expect(feed().map((p) => p.project)).toEqual([ORBIT]);
});
