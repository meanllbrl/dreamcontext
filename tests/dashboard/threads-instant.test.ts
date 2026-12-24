/**
 * Threads never opens on "Loading…" what it already holds (owner, 24 Dec): a channel and a filter
 * are cut from the All list in the same render, by the server's own rule, and a thread is drawn
 * from its feed row until its own page arrives. Invented projects only.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { QueryClient, QueryClientProvider } from '../../dashboard/node_modules/@tanstack/react-query/build/modern/index.js';
import { appendPostEntry, appendThreadEntry } from '../../src/lib/automations/threads.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { writeChannel } from '../../src/lib/threads/channels.js';
import { buildThreadsFeed, readThreadDetail } from '../../src/lib/threads/feed.js';
import { feedFilters } from '../../src/server/routes/threads.js';

const get = vi.hoisted(() => vi.fn(() => new Promise(() => {})));
vi.mock('../../dashboard/src/api/client.js', () => ({ api: { get, ownerPost: vi.fn() } }));

const { threadsKeys, useThreadDetail, useThreadsFeed } = await import('../../dashboard/src/hooks/useThreads.js');
const { EMPTY_FILTERS, feedPath, threadsLines } = await import('../../dashboard/src/components/threads/threadsModel.js');
type Filters = import('../../dashboard/src/components/threads/threadsModel.js').FeedFilterState;

const ORBIT = 'Orbit Garden';
const LUMEN = 'Lumen Bakery';
const prevHome = process.env.HOME;
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000);
let tmp: string;
let home: string;
let orbit: string;
let lumen: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-threads-instant-'));
  home = join(tmp, 'home');
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  process.env.HOME = home;
  orbit = join(tmp, 'orbit-garden', '_dream_context');
  lumen = join(tmp, 'lumen-bakery', '_dream_context');
  for (const r of [orbit, lumen]) mkdirSync(join(r, 'automations'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: ORBIT, path: join(orbit, '..') }, { name: LUMEN, path: join(lumen, '..') }] }));
  writeChannel('create', { name: 'Engineering' }, home);
  appendPostEntry(orbit, '_super', { title: 'Urgent', text: 'a', priority: 'priority', channel: 'engineering', now: at(50), home });
  appendPostEntry(orbit, '_super', { title: 'Report', text: 'b', channel: 'engineering', now: at(40), home });
  appendPostEntry(orbit, '_super', { title: 'Report', text: 'again', channel: 'engineering', now: at(39), home });
  appendPostEntry(lumen, 'scribe-zeta', { title: 'Copy', text: 'c', priority: 'priority', now: at(30), home });
  createAutomation(orbit, { slug: 'night-digest', title: 'Night digest', days: 'daily', at: '09:00', prompt: 'x' });
});
afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

/** What a hook answers on its FIRST render, over a window that holds only the All list. */
function firstRender<T>(hook: () => T): T {
  const qc = new QueryClient();
  qc.setQueryData(threadsKeys.feed('/threads'), JSON.parse(JSON.stringify(buildThreadsFeed({ home }))));
  let out: T | undefined;
  const Probe = () => { out = hook(); return null; };
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  return out as T;
}

const views: [string, Partial<Filters>][] = [
  ['all', {}], ['engineering', {}], ['nowhere', {}], ['engineering', { unreadOnly: true }], ['all', { unreadOnly: true }],
  ['all', { priorityOnly: true }], ['all', { project: LUMEN }], ['all', { from: 'super' }], ['all', { from: `member:scribe-zeta@${LUMEN}` }],
  ['all', { from: `agent:scribe-zeta@${ORBIT}` }], ['all', { priorityOnly: true, project: ORBIT, unreadOnly: true }],
];

describe('a channel and a filter show at once', () => {
  it.each(views)('%s %o: the first render has the very posts the server answers for it', (sel, over) => {
    const filters = { ...EMPTY_FILTERS, ...over };
    const q = firstRender(() => useThreadsFeed(sel, filters));
    expect(q.isPending).toBe(false);
    const server = buildThreadsFeed({ home, filters: feedFilters(new URL(feedPath(sel, filters), 'http://x').searchParams) });
    expect(q.data!.posts.map((p) => p.ref)).toEqual(server.posts.map((p) => p.ref));
    expect(q.data!.failed).toEqual(server.failed);
  });
});

describe('a thread opens on the post the feed holds', () => {
  /** What the panel draws, without the ids and the parts only the page carries. */
  const drawn = (lines: ReturnType<typeof threadsLines>) => lines.map(({ key: _k, ...l }) => l);

  it('a post with his words, a hand-off and an answer: the same lines as its own page', () => {
    const p = appendPostEntry(orbit, '_super', { title: 'Plan', text: 'body', now: at(20), home });
    const ref = `${ORBIT}:_super:${p.runId}`;
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'do it', handoffs: [{ id: 'h1', target: `super:${LUMEN}`, intent: 'job' }], now: at(15), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'system', event: 'queued', handoff: 'h1', text: 'Handed over', now: at(15), home });
    appendPostEntry(lumen, '_super', { replyTo: ref, text: 'Done', handoff: 'h1', now: at(10), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'nobody hears this', now: at(5), home });
    const q = firstRender(() => useThreadDetail(ref));
    expect(q.data?.post.title).toBe('Plan');
    expect(q.isPlaceholderData).toBe(true);
    expect(drawn(threadsLines(q.data!))).toEqual(drawn(threadsLines(JSON.parse(JSON.stringify(readThreadDetail(ref, { home }))))));
  });

  it('a run he answered: his words went to the run, as on its page', () => {
    const runId = at(20).toISOString();
    appendThreadEntry(orbit, 'night-digest', { runId, kind: 'agent', text: 'Numbers', via: 'cli', title: 'Digest', now: at(19) });
    appendThreadEntry(orbit, 'night-digest', { runId, kind: 'user', text: 'Why?', via: 'dashboard', now: at(10) });
    appendThreadEntry(orbit, 'night-digest', { runId, kind: 'agent', text: 'Because.', via: 'cli', now: at(9) });
    const ref = `${ORBIT}:night-digest:${runId}`;
    const q = firstRender(() => useThreadDetail(ref));
    expect(drawn(threadsLines(q.data!))).toEqual(drawn(threadsLines(JSON.parse(JSON.stringify(readThreadDetail(ref, { home }))))));
  });

  it('a phone: words handed to a hidden project never read as "reached no one"', async () => {
    const { detailFromFeed } = await import('../../dashboard/src/components/threads/threadsLocal.js');
    const p = appendPostEntry(orbit, '_super', { title: 'Plan', text: '', now: at(20), home });
    appendPostEntry(orbit, '_super', { postId: p.runId, role: 'user', text: 'ask them', handoffs: [{ id: 'h2', target: `super:${LUMEN}`, intent: 'job' }], now: at(15), home });
    const post = buildThreadsFeed({ home, phone: { exposed: [ORBIT] } }).posts.find((x) => x.title === 'Plan')!;
    const detail = detailFromFeed(JSON.parse(JSON.stringify(post)));
    expect(JSON.stringify(detail)).not.toContain(LUMEN);
    expect(threadsLines(detail).find((l) => l.kind === 'owner')).toMatchObject({ text: 'ask them', went: { to: 'away' } });
  });

  it('a post the feed does not hold still waits for its page', () => {
    const q = firstRender(() => useThreadDetail(`${ORBIT}:_super:gone`));
    expect(q.isPending).toBe(true);
    expect(q.data).toBeUndefined();
  });
});
