/**
 * Threads rows wear the faces the app already gives their authors, an untitled run post shows its
 * first line once, and his own lines carry his name when it is known. Invented projects only.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildThreadsFeed, ownerName, titleOfUntitled } from '../../src/lib/threads/feed.js';
import { appendPostEntry, appendThreadEntry } from '../../src/lib/automations/threads.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { createQuestion } from '../../src/lib/automations/hitl.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { THREAD_POST_TITLE_MAX_CHARS } from '../../src/lib/automations/types.js';

let tmp: string;
let home: string;
let orbit: string;
const prevHome = process.env.HOME;
const ORBIT = 'Orbit Garden';
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-threads-faces-'));
  home = join(tmp, 'home');
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  process.env.HOME = home;
  orbit = join(tmp, 'orbit-garden', '_dream_context');
  mkdirSync(join(orbit, 'automations'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: ORBIT, path: join(orbit, '..') }] }));
});

afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

describe('an untitled run post shows its first line once', () => {
  it('a first line that fits becomes the title and leaves the body', () => {
    expect(titleOfUntitled('**Gate** is cut at 5 s\n\n- one\n- two')).toEqual({ title: 'Gate is cut at 5 s', body: '- one\n- two', titleInBody: false });
  });

  it('a first line too long for a title stays in the body, the row draws no title', () => {
    const long = 'x'.repeat(THREAD_POST_TITLE_MAX_CHARS + 10);
    const out = titleOfUntitled(`${long}\nrest`);
    expect(out.titleInBody).toBe(true);
    expect(out.body).toBe(`${long}\nrest`);
    expect(out.title.endsWith('…')).toBe(true);
  });

  it('a body opening on code keeps it whole', () => {
    expect(titleOfUntitled('```sh\nls\n```\nafter')).toMatchObject({ body: '```sh\nls\n```\nafter', titleInBody: true });
  });

  it('the feed carries the split for a run post with no title of its own', () => {
    createAutomation(orbit, { slug: 'night-digest', title: 'Night digest', days: 'daily', at: '09:00', prompt: 'x' });
    const r1 = at(40).toISOString();
    appendThreadEntry(orbit, 'night-digest', { runId: r1, kind: 'agent', text: 'Sales up 4%\n- north\n- south', via: 'cli', now: at(39) });
    const [p] = buildThreadsFeed({ home }).posts;
    expect(p).toMatchObject({ source: 'run', title: 'Sales up 4%', body: '- north\n- south' });
    expect(p.titleInBody).toBeUndefined();
  });
});

describe('faces', () => {
  it('a member and a run carry their figure; the Super carries its logo stamp only when there is one', () => {
    createAutomation(orbit, { slug: 'night-digest', title: 'Night digest', days: 'daily', at: '09:00', prompt: 'x' });
    appendThreadEntry(orbit, 'night-digest', { runId: at(40).toISOString(), kind: 'agent', text: 'hi', via: 'cli', title: 'Digest', now: at(39) });
    appendPostEntry(orbit, '_super', { title: 'Release notes', text: 'v2', now: at(30), home });
    appendPostEntry(orbit, 'scribe-zeta', { title: 'Copy draft', text: 'draft', now: at(20), home });
    const posts = buildThreadsFeed({ home }).posts;
    const by = (kind: string) => posts.find((p) => p.author.kind === kind)!.author;
    expect(by('member').face).toEqual({ shape: expect.any(Number), color: expect.any(Number) });
    expect(by('run').face).toEqual({ shape: expect.any(Number), color: expect.any(Number) });
    expect(by('member').photo).toBeUndefined();
    expect(by('super').face).toBeUndefined();
    expect(by('super').logo).toBeUndefined();

    mkdirSync(join(orbit, 'assets'), { recursive: true });
    writeFileSync(join(orbit, 'assets', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const again = buildThreadsFeed({ home }).posts.find((p) => p.author.kind === 'super')!.author;
    expect(typeof again.logo).toBe('number');
    // Only a stamp leaves the server, never a path.
    expect(JSON.stringify(again)).not.toContain(orbit);
  });
});

describe('From: one agent, whichever automation it ran as (owner 8 Dec: Doc, Doc, Muse x3)', () => {
  it('a run carries its agent, and agent:<slug>@<project> finds the member and all its runs', () => {
    createAgent(orbit, { slug: 'doc', title: 'Doc', prompt: 'Help.' }, { approve: { now: new Date() } });
    createAutomation(orbit, { slug: 'doc-night', title: 'Night', agent: 'doc', days: 'daily', at: '01:00' });
    createAutomation(orbit, { slug: 'doc-morning', title: 'Morning', agent: 'doc', days: 'daily', at: '09:00' });
    createAutomation(orbit, { slug: 'plain', title: 'Plain', days: 'daily', at: '09:00', prompt: 'x' });
    appendThreadEntry(orbit, 'doc-night', { runId: at(50).toISOString(), kind: 'agent', text: 'a', via: 'cli', title: 'Night run', now: at(49) });
    appendThreadEntry(orbit, 'doc-morning', { runId: at(40).toISOString(), kind: 'agent', text: 'b', via: 'cli', title: 'Morning run', now: at(39) });
    appendThreadEntry(orbit, 'plain', { runId: at(35).toISOString(), kind: 'agent', text: 'c', via: 'cli', title: 'Plain run', now: at(34) });
    appendPostEntry(orbit, 'doc', { title: 'Doc post', text: 'd', now: at(30), home });
    const titles = (from: string) => buildThreadsFeed({ home, filters: { from } }).posts.map((p) => p.title).sort();
    expect(buildThreadsFeed({ home }).posts.filter((p) => p.author.kind === 'run' && p.author.agent === 'doc')).toHaveLength(2);
    expect(titles(`agent:doc@${ORBIT}`)).toEqual(['Doc post', 'Morning run', 'Night run']);
    expect(titles('agent:doc@Elsewhere')).toEqual([]);
    expect(titles('agent:doc')).toEqual(['Doc post', 'Morning run', 'Night run']);
    expect(titles(`run:plain@${ORBIT}`)).toEqual(['Plain run']);
    // The older ids still filter.
    expect(titles('run:doc-night')).toEqual(['Night run']);
  });
});

describe('his name', () => {
  it('the active person of the project names his lines; with none known the post carries no name', () => {
    appendPostEntry(orbit, '_super', { title: 'Release notes', text: 'v2', now: at(30), home });
    const before = buildThreadsFeed({ home }).posts[0];
    // No people roster and no git name in this fake home: "You" stays.
    if (ownerName(orbit, 0) === null) expect(before.ownerName).toBeUndefined();

    const fresh = join(tmp, 'pine-hall', '_dream_context');
    mkdirSync(join(fresh, 'people'), { recursive: true });
    writeFileSync(join(fresh, 'people', 'people.json'), JSON.stringify({ version: 1, people: { 'ada-vale': { name: 'Ada Vale', emails: ['ada@example.test'] } } }));
    expect(ownerName(fresh, 0)).toBe('Ada Vale');
  });
});

describe('noAgent: no real agent stands behind the post (the phone files it under the Super)', () => {
  it('a scheduled job names itself as its agent and is none; a member, its runs and an on-call agent are', () => {
    createAgent(orbit, { slug: 'doc', title: 'Doc', prompt: 'Help.' }, { approve: { now: new Date() } });
    createAutomation(orbit, { slug: 'doc-night', title: 'Night', agent: 'doc', days: 'daily', at: '01:00' });
    createAutomation(orbit, { slug: 'super-is-1000-aaaaaa', title: "Owner: 'every hour'", days: 'daily', at: '10:00', prompt: 'x', target: 'super' });
    createAutomation(orbit, { slug: 'super-is-1100-bbbbbb', title: "Owner: 'headless'", days: 'daily', at: '11:00', prompt: 'x' });
    createAutomation(orbit, { slug: 'plain', title: 'Plain', days: 'daily', at: '09:00', prompt: 'x' });
    createAutomation(orbit, { slug: 'oncall', title: 'On call', mode: 'call', prompt: 'x' });
    ['doc-night', 'super-is-1000-aaaaaa', 'super-is-1100-bbbbbb', 'plain', 'oncall'].forEach((slug, i) => {
      appendThreadEntry(orbit, slug, { runId: at(60 - i).toISOString(), kind: 'agent', text: 'hi', via: 'cli', title: slug, now: at(59 - i) });
    });
    appendPostEntry(orbit, 'doc', { title: 'Doc post', text: 'a', now: at(5), home });
    const none = () => buildThreadsFeed({ home }).posts.filter((p) => p.author.noAgent).map((p) => p.author.slug).sort();
    expect(none()).toEqual(['plain', 'super-is-1000-aaaaaa', 'super-is-1100-bbbbbb']);
    expect(buildThreadsFeed({ home }).posts).toHaveLength(6);
  });

  it('a scheduled run that still waits for his answer says so; a finished one does not', () => {
    createAutomation(orbit, { slug: 'plain', title: 'Plain', days: 'daily', at: '09:00', prompt: 'x' });
    const [asks, done] = [at(40).toISOString(), at(30).toISOString()];
    appendThreadEntry(orbit, 'plain', { runId: asks, kind: 'agent', text: 'Publish it?', via: 'cli', title: 'Asks', now: at(39) });
    appendThreadEntry(orbit, 'plain', { runId: done, kind: 'agent', text: 'ok', via: 'cli', title: 'Done', now: at(29) });
    createQuestion(orbit, { slug: 'plain', runFiredAt: asks, kind: 'approval', question: 'Publish it?', sessionId: null } as Parameters<typeof createQuestion>[1]);
    const posts = buildThreadsFeed({ home }).posts;
    expect(posts.map((p) => [p.title, p.runWaits])).toEqual([['Done', undefined], ['Asks', true]]);
  });

  it("a deleted agent's old posts stay in the feed, marked; so does what he handed to it", () => {
    appendPostEntry(orbit, 'ghost', { title: 'Old report', text: 'a', now: at(20), home });
    appendPostEntry(orbit, '_owner', { title: 'Check this', text: 'Check this', now: at(10), home, role: 'user', handoffs: [{ id: 'handoff1', target: `member:${ORBIT}/ghost`, intent: 'job' }] });
    const posts = buildThreadsFeed({ home }).posts;
    expect(posts.find((p) => p.author.slug === 'ghost')?.author.noAgent).toBe(true);
    expect(posts.find((p) => p.author.kind === 'owner')?.handed[0]).toMatchObject({ target: `member:${ORBIT}/ghost`, noAgent: true });
  });
});
