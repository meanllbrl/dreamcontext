/**
 * The Threads widget's model (plan threads-widget T2, D3-D6) over REAL posts: its count and
 * Priority flag equal the Threads tab badge (`unreadSummary`) on the same view, faces group by
 * author and project, Priority first then newest, 8 faces then "more", the snippet is plain text
 * of at most 140 characters, and an attachment is its kind only. Invented projects.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildThreadsFeed, readThreadDetail, threadsViewOpts, unreadSummary, type FeedPost } from '../../src/lib/threads/feed.js';
import { appendPostEntry } from '../../src/lib/automations/threads.js';
import { markPostRead } from '../../src/lib/threads/read.js';
import { attachOf, faceSlots, plainSnippet, threadsWidgetModel, MAX_FACES } from '../../src/lib/threads/widget-rows.js';

let tmp: string;
let home: string;
let orbit: string;
let lumen: string;
const prevHome = process.env.HOME;
const ORBIT = 'Orbit Garden';
const LUMEN = 'Lumen Bakery';
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000);
const refOf = (vault: string, author: string, postId: string) => `${vault}:${author}:${postId}`;

function project(name: string): string {
  const p = join(tmp, name.toLowerCase().replace(/\s+/g, '-'));
  mkdirSync(join(p, '_dream_context', 'automations'), { recursive: true });
  return join(p, '_dream_context');
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-threads-widget-'));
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

/** The widget's model in a view, from one scan, as the board builds it. */
const modelIn = (exposed: string[] | null) => threadsWidgetModel(buildThreadsFeed({ ...threadsViewOpts(exposed), home, filters: { unread: true } }).posts);
const summaryIn = (exposed: string[] | null) => unreadSummary({ ...threadsViewOpts(exposed), home });

/** A normal-priority post he wrote under: since okunmadi-sayisi (dd02fa3ba, owner 18 Dec) only his
 *  posts and Priority ones count, and the badge is what these tests compare. */
function talkedPost(root: string, author: string, input: { title: string; text: string; now: Date }) {
  const post = appendPostEntry(root, author, { ...input, home });
  appendPostEntry(root, author, { postId: post.runId, role: 'user', text: 'Noted', now: input.now, home });
  return post;
}

describe('threads-widget T2: the model equals the Threads badge', () => {
  it('count and Priority equal unreadSummary on the same view, a hidden project included; a reply makes a read post count again', () => {
    const urgent = appendPostEntry(orbit, '_super', { title: 'Urgent', text: 'now', priority: 'priority', now: at(30), home });
    talkedPost(lumen, 'scribe-zeta', { title: 'FYI', text: 'a', now: at(20) });
    const read = talkedPost(lumen, 'scribe-zeta', { title: 'Old', text: 'b', now: at(40) });
    const readRef = refOf(LUMEN, 'scribe-zeta', read.runId);
    markPostRead(readRef, readThreadDetail(readRef, { home })!.post.lastId, home);
    for (const view of [null, [LUMEN], [ORBIT, LUMEN]]) {
      const m = modelIn(view);
      const s = summaryIn(view);
      expect([m.count, m.priority]).toEqual([s.count, s.priority]);
      expect(m.faces.reduce((n, f) => n + f.n, 0) + 0).toBe(m.count);
    }
    // The phone that does not see Orbit gets no Priority flag and no Orbit face.
    expect(modelIn([LUMEN])).toMatchObject({ count: 1, priority: false });
    expect(modelIn([LUMEN]).faces.map((f) => f.project)).toEqual([LUMEN]);
    // A reply under the read post makes it unread again: the model follows the badge.
    appendPostEntry(orbit, '_super', { replyTo: readRef, text: 'One more thing', now: new Date(Date.now() + 1000), home });
    expect(modelIn(null).count).toBe(summaryIn(null).count);
    expect(modelIn(null).count).toBe(3);
    expect(modelIn(null).faces[0]).toMatchObject({ who: expect.any(String), project: ORBIT, priority: true, open: refOf(ORBIT, '_super', urgent.runId) });
  });

  it('one face per author and project; badge = that author\'s unread; Priority first, then newest; a face opens its newest post', () => {
    const a1 = talkedPost(lumen, 'scribe-zeta', { title: 'One', text: 'x', now: at(50) });
    const a2 = talkedPost(lumen, 'scribe-zeta', { title: 'Two', text: 'x', now: at(10) });
    talkedPost(orbit, 'scribe-zeta', { title: 'Same agent, other project', text: 'x', now: at(5) });
    appendPostEntry(orbit, '_super', { title: 'Big', text: 'x', priority: 'priority', now: at(60), home });
    const m = modelIn(null);
    expect(m.faces.map((f) => [f.project, f.n, f.priority])).toEqual([
      [ORBIT, 1, true], [ORBIT, 1, false], [LUMEN, 2, false],
    ]);
    const lumenFace = m.faces.find((f) => f.project === LUMEN)!;
    expect(lumenFace.open).toBe(refOf(LUMEN, 'scribe-zeta', a2.runId));
    expect(lumenFace.open).not.toBe(refOf(LUMEN, 'scribe-zeta', a1.runId));
    // Posts: Priority first, then newest, at most 3.
    expect(m.posts.map((p) => p.title)).toEqual(['Big', 'Same agent, other project', 'Two']);
  });
});

describe('threads-widget T2: sizes, snippet, attachments', () => {
  const fake = (i: number, o: Partial<FeedPost> = {}): FeedPost => ({
    ref: `P:a${i}:2026-12-12T10:00:00.000Z`, project: 'P', author: { kind: 'member', slug: `a${i}`, name: `Agent ${i}` },
    source: 'post', title: `T${i}`, body: 'b', priority: 'normal', postKind: null, channel: null, channelArchived: false,
    at: new Date(Date.parse('2026-12-12T10:00:00.000Z') + i * 1000).toISOString(), unread: true, replies: [], handed: [], said: [],
    last: new Date(Date.parse('2026-12-12T10:00:00.000Z') + i * 1000).toISOString(), lastId: 'x', ...o,
  } as FeedPost);

  it('8 faces then "more"; faces sum to the count past the cut too', () => {
    const m = threadsWidgetModel(Array.from({ length: 11 }, (_, i) => fake(i)));
    expect(m.faces).toHaveLength(MAX_FACES);
    expect(m.more).toBe(3);
    expect(m.faces[0].who).toBe('Agent 10');
    expect(faceSlots(m, 'medium')).toMatchObject({ plus: 4, empty: 0 });
    expect(faceSlots(m, 'medium').shown).toHaveLength(7);
    expect(faceSlots(m, 'small')).toMatchObject({ plus: 8, empty: 0 });
    expect(faceSlots(m, 'large').shown).toHaveLength(3);
  });

  it('a few faces leave empty circles; none leaves all empty', () => {
    const two = threadsWidgetModel([fake(1), fake(2)]);
    expect(faceSlots(two, 'small')).toMatchObject({ plus: 0, empty: 2 });
    expect(faceSlots(two, 'medium')).toMatchObject({ plus: 0, empty: 6 });
    expect(faceSlots(threadsWidgetModel([]), 'medium')).toMatchObject({ shown: [], plus: 0, empty: 8 });
    // Exactly the slots: no "+N".
    expect(faceSlots(threadsWidgetModel([1, 2, 3, 4].map((i) => fake(i))), 'small')).toMatchObject({ plus: 0, empty: 0 });
  });

  it('the snippet is plain text, one line, at most 140 characters', () => {
    const s = plainSnippet('# Head\n**Bold** and `code` with [a link](https://secret.example/x) ![pic](a.png)\n```\nconst x = 1;\n```\n<b>tag</b> ' + 'long '.repeat(60));
    expect(s.startsWith('Head Bold and code with a link')).toBe(true);
    expect(s).not.toMatch(/secret\.example|\*\*|`|<b>|const x|\n/);
    expect(Array.from(s).length).toBeLessThanOrEqual(140);
    expect(s.endsWith('…')).toBe(true);
    expect(plainSnippet('short')).toBe('short');
  });

  it('an attachment is a picture by extension, else a file with its extension; the first picture wins', () => {
    expect(attachOf({ project: 'P', files: ['a/notes.pdf', 'b/shot.PNG'] })).toEqual({ kind: 'image', vault: 'P', path: '_dream_context/b/shot.PNG' });
    // A post stores brain-relative paths; the file routes read from the project root.
    expect(attachOf({ project: 'P', files: ['./state/assets/x.png'] })).toMatchObject({ path: '_dream_context/state/assets/x.png' });
    expect(attachOf({ project: 'P', files: ['_dream_context/state/x.png'] })).toMatchObject({ path: '_dream_context/state/x.png' });
    expect(attachOf({ project: 'P', files: ['a/clip.mp4'] })).toEqual({ kind: 'file', ext: 'mp4' });
    expect(attachOf({ project: 'P', files: ['a/README'] })).toEqual({ kind: 'file', ext: '' });
    expect(attachOf({ project: 'P', files: [] })).toBeUndefined();
    const m = threadsWidgetModel([fake(1, { files: ['x/report.pdf'] })]);
    expect(m.faces[0].attach).toEqual({ kind: 'file', ext: 'pdf' });
    expect(m.posts[0].attach).toEqual({ kind: 'file', ext: 'pdf' });
  });

  it('a run groups under the agent it ran as; a read post is never counted', () => {
    const run = fake(1, { source: 'run', author: { kind: 'run', slug: 'night-digest', name: 'Darwin', agent: 'a2' } as FeedPost['author'], ref: 'P:night-digest:2026-12-12T09:00:00.000Z' });
    const m = threadsWidgetModel([fake(2), run, fake(3, { unread: false })]);
    expect(m.count).toBe(2);
    expect(m.faces).toHaveLength(1);
    expect(m.faces[0].n).toBe(2);
  });
});
