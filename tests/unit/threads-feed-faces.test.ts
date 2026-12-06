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
