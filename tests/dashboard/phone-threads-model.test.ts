/**
 * The phone's Threads model (threads-telefon-slack C1-C3 over threads-sohbet-listesi D7): one
 * conversation per agent, the home's rows and badges (one unread post, one badge), the posts of a
 * place, the search, and a conversation as one stream with one New line.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  chatOf, conversationItems, conversationOf, globalSlugs, hitSnippet, homeModel, matchesWords, placePosts, replyRoute, replyTarget, searchPosts, snippetOf, superInstead, threadsByAgent, unreadMark, yesNoMeans, SNIPPET_MAX,
} from '../../dashboard/src/components/threads/phoneThreadsModel.js';
import type { ChannelSummary, FeedAuthor, FeedPost } from '../../dashboard/src/components/threads/threadsModel.js';

const src = (f: string) => readFileSync(new URL(`../../dashboard/src/components/threads/${f}`, import.meta.url), 'utf-8');

let n = 0;
function post(author: FeedAuthor, at: string, over: Partial<FeedPost> = {}): FeedPost {
  n += 1;
  return {
    ref: `r${n}`, project: 'orchard', author, source: 'post', title: `Title ${n}`, body: `Body ${n}`, priority: 'normal', postKind: null,
    channel: null, channelArchived: false, at, unread: false, replies: [], handed: [], last: at, lastId: `m${n}`, ...over,
  };
}
const SUPER: FeedAuthor = { kind: 'super', slug: '_super', name: 'Super Agent' };
const DOC: FeedAuthor = { kind: 'member', slug: 'darwin', name: 'Doc', photo: { slug: 'darwin', stamp: 3 } };
const RUN_DOC: FeedAuthor = { kind: 'run', slug: 'darwin-gece', name: 'Doc', agent: 'darwin' };
const RUN_BARE: FeedAuthor = { kind: 'run', slug: 'nightly', name: 'Nightly' };
const GLOBAL: FeedAuthor = { kind: 'global', slug: 'atlas', name: 'Atlas' };
const OWNER: FeedAuthor = { kind: 'owner', slug: '_owner', name: 'Deniz' };

describe('conversationOf (D7)', () => {
  it('Super, member, global, a run with its agent and a run with none', () => {
    expect(conversationOf(post(SUPER, '2026-12-15T09:00:00Z'))?.id).toBe('super@orchard');
    expect(conversationOf(post(DOC, '2026-12-15T09:00:00Z'))?.id).toBe('member:darwin@orchard');
    expect(conversationOf(post(GLOBAL, '2026-12-15T09:00:00Z', { project: 'harbor' }))?.id).toBe('global:atlas');
    expect(conversationOf(post(RUN_DOC, '2026-12-15T09:00:00Z'))?.id).toBe('member:darwin@orchard');
    expect(conversationOf(post(RUN_BARE, '2026-12-15T09:00:00Z'))?.id).toBe('super@orchard');
  });
  it('his own message joins the first agent he tagged; one that reached no one has no row', () => {
    const handed = (target: string) => [{ id: 'h', target, intent: 'job' as const, at: '2026-12-15T09:00:00Z', state: 'sent' as const, events: [] }];
    expect(conversationOf(post(OWNER, '2026-12-15T09:00:00Z', { handed: handed('member:orchard/darwin') }))?.id).toBe('member:darwin@orchard');
    expect(conversationOf(post(OWNER, '2026-12-15T09:00:00Z', { handed: handed('super:harbor') }))?.id).toBe('super@harbor');
    expect(conversationOf(post(OWNER, '2026-12-15T09:00:00Z', { handed: [{ hidden: true, line: 'away' }] }))).toBeNull();
    expect(conversationOf(post(OWNER, '2026-12-15T09:00:00Z'))).toBeNull();
  });
});

describe('threadsByAgent (AC6)', () => {
  const posts = [
    post(DOC, '2026-12-15T07:15:00Z', { unread: true, files: ['a.patch'] }),
    post(RUN_DOC, '2026-12-15T03:05:00Z', { unread: true }),
    post(SUPER, '2026-12-15T13:20:00Z', { postKind: 'needs-yes', unread: true }),
    post(GLOBAL, '2026-12-14T10:00:00Z'),
    post(RUN_BARE, '2026-12-15T08:00:00Z', { unread: true }),
    post(SUPER, '2026-12-14T12:00:00Z', { project: 'harbor' }),
  ];
  const { rows, total } = threadsByAgent(posts);

  it('one row per agent: a run with an agent goes to it, one without to its project Super', () => {
    expect(rows.map((r) => r.id).sort()).toEqual(['global:atlas', 'member:darwin@orchard', 'super@harbor', 'super@orchard']);
    const doc = rows.find((r) => r.id === 'member:darwin@orchard')!;
    expect(doc.posts.map((p) => p.at)).toEqual(['2026-12-15T03:05:00Z', '2026-12-15T07:15:00Z']);
    expect(doc).toMatchObject({ name: 'Doc', unread: 2, kind: 'member', slug: 'darwin', vault: 'orchard', last: { file: true } });
    expect(doc.face).toBe(DOC);
  });
  it('newest activity first; the Super row is named by its project', () => {
    expect(rows[0]).toMatchObject({ id: 'super@orchard', asking: true, name: 'orchard', unread: 2 });
    expect(rows.slice(1).map((r) => r.id)).toEqual(['member:darwin@orchard', 'super@harbor', 'global:atlas']);
  });
  it('the unread total equals the unread posts the Threads tab counts', () => {
    expect(total).toBe(posts.filter((p) => p.unread).length);
    expect(rows.reduce((s, r) => s + r.unread, 0)).toBe(total);
  });
  it('a needs-yes he already answered no longer waits', () => {
    const answered = threadsByAgent([post(SUPER, '2026-12-15T13:20:00Z', { postKind: 'needs-yes', said: [{ kind: 'owner', at: '2026-12-15T13:30:00Z', text: 'Yes' }] })]);
    expect(answered.rows[0].asking).toBe(false);
  });
  it('a row that waits on his yes keeps its place by time (the card on top is what calls him)', () => {
    const { rows: r } = threadsByAgent([post(SUPER, '2026-12-14T13:20:00Z', { postKind: 'needs-yes' }), post(DOC, '2026-12-15T09:00:00Z')]);
    expect(r.map((x) => [x.id, x.asking])).toEqual([['member:darwin@orchard', false], ['super@orchard', true]]);
  });
});

describe('no real agent behind a post: the project Super row', () => {
  const words = "Owner: 'every hour from 10'";
  const SELF_NAMED: FeedAuthor = { kind: 'run', slug: 'super-is-1000-aa', name: words, agent: 'super-is-1000-aa', noAgent: true };
  const GONE: FeedAuthor = { kind: 'member', slug: 'scribe', name: 'scribe', noAgent: true };
  const handedGone = [{ id: 'h', target: 'member:harbor/scribe', intent: 'job' as const, at: '2026-12-15T09:00:00Z', state: 'sent' as const, events: [], noAgent: true as const }];

  it('scheduled runs, a deleted agent and a message handed to one share the Super row; no post is lost', () => {
    const posts = [
      post(SELF_NAMED, '2026-12-15T10:00:00Z'), post({ ...SELF_NAMED, slug: 'super-is-1100-bb', agent: 'super-is-1100-bb' }, '2026-12-15T11:00:00Z'),
      post(GONE, '2026-12-15T08:00:00Z'), post(DOC, '2026-12-15T07:00:00Z'),
      post(OWNER, '2026-12-15T09:00:00Z', { handed: handedGone }),
    ];
    const { rows } = threadsByAgent(posts);
    expect(rows.map((r) => [r.id, r.name, r.posts.length])).toEqual([['super@orchard', 'orchard', 3], ['super@harbor', 'harbor', 1], ['member:darwin@orchard', 'Doc', 1]]);
    expect(rows.reduce((n2, r) => n2 + r.posts.length, 0)).toBe(posts.length);
    expect(rows.some((r) => r.name.includes(words))).toBe(false);
  });
  it('a reply under such a post goes to the Super by name; under a real author, to that author', () => {
    const { rows } = threadsByAgent([post(SUPER, '2026-12-15T09:00:00Z'), post(SELF_NAMED, '2026-12-15T10:00:00Z')]);
    expect(superInstead(replyTarget(rows[0].posts)!)).toBe('super:orchard');
    expect(superInstead(post(SUPER, '2026-12-15T09:00:00Z'))).toBeUndefined();
    // A job that stopped to ask him gets his answer itself.
    expect(superInstead(post(SELF_NAMED, '2026-12-15T09:00:00Z', { runWaits: true }))).toBeUndefined();
    expect(superInstead(post(RUN_DOC, '2026-12-15T09:00:00Z'))).toBeUndefined();
    // Not loaded or failed: nothing is guessed, the reply is held. A real author needs no answer.
    expect(replyRoute(post(SELF_NAMED, '2026-12-15T09:00:00Z'), undefined)).toEqual({ to: undefined, holds: true });
    expect(replyRoute(post(SUPER, '2026-12-15T09:00:00Z'), undefined)).toEqual({ to: undefined, holds: false });
    expect(replyRoute(post(SELF_NAMED, '2026-12-15T09:00:00Z'), { replyTo: null })).toEqual({ to: 'super:orchard', holds: false });
    expect(replyRoute(post(SELF_NAMED, '2026-12-15T09:00:00Z'), { replyTo: { author: false } })).toEqual({ to: undefined, holds: false });
    for (const f of ['PhoneThreadsChat.tsx', 'ThreadPanel.tsx']) expect(src(f)).toContain('holds={route?.holds}');
    expect(src('ThreadSendBox.tsx')).toMatch(/live\.current\.to \? \[\{ target: live\.current\.to, intent \}\]/);
    expect(src('PhoneThreadsChat.tsx')).toContain('to={to}');
  });
});

const ch = (id: string, over: Partial<ChannelSummary> = {}): ChannelSummary => ({ id, name: id, purpose: '', archived: false, unread: 0, ...over });
const sum = (channels: ChannelSummary[], count = 0) => ({ count, priority: false, channels });
const job = (state: 'sent' | 'queued' | 'on-it' | 'answered' | 'refused', target = 'member:orchard/darwin') => ({ id: `h-${state}`, target, intent: 'job' as const, at: '2026-12-15T09:00:00Z', state, events: [] });

describe('homeModel (C1): one unread post, one badge', () => {
  const now = new Date('2026-12-15T15:00:00Z');
  const posts = [
    post(DOC, '2026-12-15T07:00:00Z', { channel: 'growth', unread: true }),
    post(DOC, '2026-12-15T08:00:00Z', { unread: true }),
    post(GLOBAL, '2026-12-15T09:00:00Z', { channel: 'old', channelArchived: true, unread: true }),
    post(SUPER, '2026-12-14T09:00:00Z', { channel: 'growth', unread: true }),
    post(SUPER, '2026-12-14T12:00:00Z', { project: 'harbor' }),
    post(OWNER, '2026-12-15T10:00:00Z', { channel: 'growth', handed: [job('on-it'), job('answered')] }),
    post(OWNER, '2026-12-15T11:00:00Z', { unread: true }),
  ];
  const summary = sum([ch('growth', { unread: 9 }), ch('old', { archived: true, unread: 1 }), ch('design')], 5);
  const h = homeModel(posts, summary, undefined, now);

  it('a channel post counts on its channel; one with no open channel on its agent', () => {
    expect(h.channels).toEqual([{ id: 'growth', name: 'growth', unread: 2 }, { id: 'design', name: 'design', unread: 0 }]);
    expect(h.unreadDms.map((d) => [d.id, d.badge, d.unread])).toEqual([['member:darwin@orchard', 1, 2], ['global:atlas', 1, 1]]);
  });
  it('the badges add up to the unread posts that have a row, and the tile to every one of them', () => {
    const badges = h.channels.reduce((s, c) => s + c.unread, 0) + h.unreadDms.reduce((s, d) => s + d.badge, 0);
    // His message that reached no one has no row: it shows in Unreads and All posts only.
    expect(badges).toBe(posts.filter((p) => p.unread && !(p.author.kind === 'owner' && !p.channel)).length);
    expect(h.tiles.unread).toBe(posts.filter((p) => p.unread).length);
  });
  it('an agent is drawn once: in Unread DMs, or under Direct messages', () => {
    const ids = [...h.unreadDms, ...h.dms].map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(h.dms.map((d) => d.id).sort()).toEqual(['super@harbor', 'super@orchard']);
  });
  it('Sent counts the jobs still on it, All posts the day', () => {
    expect(h.tiles.onIt).toBe(1);
    expect(h.tiles.today).toBe(posts.filter((p) => p.at.startsWith('2026-12-15')).length);
  });
  it('before the feed comes the channels stand with the server counts', () => {
    const cold = homeModel(null, summary, undefined, now);
    expect(cold.channels[0].unread).toBe(9);
    expect(cold.tiles.unread).toBe(5);
    expect(cold.dms).toEqual([]);
    // A request that has not answered claims nothing: never "0 today" or "All read".
    expect(cold.tiles).toEqual({ unread: 5, today: null, onIt: null });
    expect(homeModel(null, undefined, undefined, now).tiles.unread).toBeNull();
  });
});

describe('placePosts (C2)', () => {
  const a = post(DOC, '2026-12-15T07:00:00Z', { channel: 'growth', unread: true });
  const b = post(DOC, '2026-12-15T08:00:00Z');
  const c = post(OWNER, '2026-12-15T09:00:00Z', { channel: 'growth', handed: [job('sent')] });
  const d = post(GLOBAL, '2026-12-15T10:00:00Z');
  const refs = (l: FeedPost[]) => l.map((p) => p.ref);
  it('a channel, Sent, All and one agent are slices of the one feed', () => {
    const all = [a, b, c, d];
    expect(refs(placePosts(all, { kind: 'channel', id: 'growth' }))).toEqual([a.ref, c.ref]);
    expect(refs(placePosts(all, { kind: 'sent' }))).toEqual([c.ref]);
    expect(refs(placePosts(all, { kind: 'all' }))).toEqual(refs(all));
    expect(refs(placePosts(all, { kind: 'agent', id: 'member:darwin@orchard' }))).toEqual([a.ref, b.ref, c.ref]);
  });
  it('Unreads keeps what this visit showed, as the LIVE post: read now, with its new reply', () => {
    const live = { ...a, unread: false, replies: [{ ref: 'rr', project: 'orchard', author: OWNER, id: 'e', at: '2026-12-15T11:00:00Z', text: 'ok', entries: [] }] };
    expect(placePosts([live, b], { kind: 'unreads' })).toEqual([]);
    const kept = placePosts([live, b], { kind: 'unreads' }, new Set([a.ref]));
    expect(refs(kept)).toEqual([a.ref]);
    expect(kept[0].replies).toHaveLength(1);
  });
});

describe('the search (C3)', () => {
  const old = post(DOC, '2026-12-01T07:00:00Z', { title: 'Weekly', body: `${'filler words '.repeat(30)}and the plan **kaldı** there.` });
  const city = post(GLOBAL, '2026-12-05T07:00:00Z', { title: 'İstanbul depot', body: 'Opened.' });
  const light = post(SUPER, '2026-12-06T07:00:00Z', { title: 'IŞIK', body: 'x', channel: 'growth' });
  const posts = [old, city, light];
  const find = (...w: string[]) => searchPosts(posts, w, [ch('growth')]).map((p) => p.ref);
  it('finds Turkish words whatever case they were written or typed in', () => {
    expect(find('kaldı')).toEqual([old.ref]);
    expect(find('KALDI')).toEqual([old.ref]);
    expect(find('istanbul')).toEqual([city.ref]);
    expect(find('İstanbul')).toEqual([city.ref]);
    expect(find('ışık')).toEqual([light.ref]);
    expect(matchesWords('ışık', ['IŞIK'])).toBe(true);
  });
  it('reads author, project and channel, every word, newest first; no words, nothing', () => {
    expect(find('growth')).toEqual([light.ref]);
    expect(find('doc', 'weekly')).toEqual([old.ref]);
    expect(find('doc', 'depot')).toEqual([]);
    expect(find('orchard')).toEqual([light.ref, city.ref, old.ref]);
    expect(find()).toEqual([]);
  });
  it('the result line is cut around the word it found', () => {
    const line = hitSnippet(old, ['kaldi']);
    expect(line.startsWith('…')).toBe(true);
    expect(line.indexOf('kaldı')).toBeGreaterThan(-1);
    expect(line.indexOf('kaldı')).toBeLessThan(60);
  });
});

describe("chatOf: the menu's Open chat", () => {
  it('the agent that wrote it; a job with no real agent its Super; his own words none', () => {
    expect(chatOf(DOC, 'orchard')).toEqual({ vault: 'orchard', slug: 'darwin' });
    expect(chatOf(RUN_DOC, 'orchard')).toEqual({ vault: 'orchard', slug: 'darwin' });
    expect(chatOf({ ...RUN_BARE, noAgent: true }, 'orchard')).toEqual({ vault: 'orchard', slug: null });
    expect(chatOf(OWNER, 'orchard')).toBeNull();
    expect(globalSlugs([post(GLOBAL, '2026-12-15T09:00:00Z')])).toEqual(new Set(['atlas']));
  });
});

describe('snippetOf', () => {
  it('drops markdown and the repeated title, cut to the row', () => {
    const p = post(DOC, '2026-12-15T09:00:00Z', { title: 'Report ready', body: `Report ready. **Cost** [link](http://x) ${'x'.repeat(300)}` });
    const s = snippetOf(p);
    expect(s.title).toBe('Report ready');
    expect(s.snippet.startsWith('Cost link')).toBe(true);
    expect(s.snippet.length).toBeLessThanOrEqual(SNIPPET_MAX);
  });
});

describe('conversationItems (D9)', () => {
  const a = post(DOC, '2026-12-14T03:04:00Z', { said: [{ kind: 'owner', at: '2026-12-14T08:10:00Z', text: 'Tamam, kapat.' }] });
  const b = post(DOC, '2026-12-15T03:05:00Z', { unread: true });
  const c = post(DOC, '2026-12-15T07:15:00Z', { unread: true, replies: [{ ref: 'rx', project: 'orchard', author: DOC, id: 'e1', at: '2026-12-15T07:20:00Z', text: 'Done.', entries: [] }] });

  it('a day line, his words at their time, one New line above the first unread post', () => {
    const items = conversationItems([a, b, c]);
    expect(items.map((i) => i.kind)).toEqual(['day', 'post', 'mine', 'day', 'unread', 'post', 'post', 'reply']);
    expect(items.find((i) => i.kind === 'unread')).toMatchObject({ count: 2 });
    expect(items.find((i) => i.kind === 'mine')).toMatchObject({ text: 'Tamam, kapat.', ref: a.ref });
  });
  it('a pinned divider stays where it was when he opened it, after the posts go read', () => {
    const pin = unreadMark([a, b, c]);
    const read = [a, { ...b, unread: false }, { ...c, unread: false }];
    expect(conversationItems(read, pin).find((i) => i.kind === 'unread')).toMatchObject({ count: 2 });
    expect(conversationItems(read).some((i) => i.kind === 'unread')).toBe(false);
  });
  it('the composer answers the newest agent post', () => {
    const mine = post(OWNER, '2026-12-15T09:00:00Z');
    expect(replyTarget([a, c, mine])?.ref).toBe(c.ref);
  });
});

describe('review r1 fixes', () => {
  const ADA: FeedAuthor = { kind: 'member', slug: 'ada', name: 'Ada' };
  const BOB: FeedAuthor = { kind: 'member', slug: 'bob', name: 'Bob' };
  const handed = (target: string) => [{ id: 'h', target, intent: 'job' as const, at: '2026-12-15T09:00:00Z', state: 'answered' as const, events: [] }];

  it('one-agent-one-conversation-key: a global agent and a run that calls it are ONE row', () => {
    const runAtlas: FeedAuthor = { kind: 'run', slug: 'atlas-weekly', name: 'Atlas', agent: 'atlas', agentGlobal: true };
    const oldServerRun: FeedAuthor = { kind: 'run', slug: 'atlas-daily', name: 'Atlas', agent: 'atlas' };
    const { rows } = threadsByAgent([post(GLOBAL, '2026-12-14T10:00:00Z'), post(runAtlas, '2026-12-15T03:00:00Z', { unread: true }), post(oldServerRun, '2026-12-15T04:00:00Z')]);
    expect(rows.map((r) => r.id)).toEqual(['global:atlas']);
    expect(rows[0]).toMatchObject({ unread: 1, kind: 'global' });
    expect(rows[0].posts).toHaveLength(3);
    // A member run stays the member's.
    expect(conversationOf(post(RUN_DOC, '2026-12-15T03:00:00Z'))?.id).toBe('member:darwin@orchard');
  });

  it('phone-read-path: his unread post (tagged an agent, it answered) has ONE marking bubble and the divider counts it', () => {
    const mine = post(OWNER, '2026-12-15T09:00:00Z', {
      handed: handed('member:orchard/ada'), unread: true,
      replies: [{ ref: 'ry', project: 'orchard', author: ADA, id: 'e9', at: '2026-12-15T09:30:00Z', text: 'On it.', entries: [] }],
    });
    const older = post(ADA, '2026-12-15T08:00:00Z');
    const { rows } = threadsByAgent([older, mine]);
    expect(rows[0]).toMatchObject({ id: 'member:ada@orchard', unread: 1 });
    const items = conversationItems(rows[0].posts);
    const marked = items.filter((i) => (i.kind === 'mine' || i.kind === 'reply') && i.seen);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ kind: 'reply', text: 'On it.', seen: { ref: mine.ref, last: mine.lastId } });
    // The divider sits right above the answer, and counts the same set as the row's pill.
    const at = items.findIndex((i) => i.kind === 'unread');
    expect(items[at]).toMatchObject({ count: 1 });
    expect(items[at + 1]).toBe(marked[0]);
    // His post opens its thread from his bubble.
    expect(items.find((i) => i.kind === 'mine' && i.post)).toMatchObject({ ref: mine.ref });
  });

  it('phone-read-path: a refused hand-off (nothing drawn under it) marks read on his own bubble', () => {
    const mine = post(OWNER, '2026-12-15T09:00:00Z', { handed: handed('member:orchard/ada'), unread: true });
    const items = conversationItems([mine]);
    expect(items.filter((i) => (i.kind === 'mine' || i.kind === 'reply') && i.seen)).toMatchObject([{ kind: 'mine', ref: mine.ref, seen: { ref: mine.ref } }]);
    expect(unreadMark([mine])).toEqual({ ref: mine.ref, count: 1 });
  });

  it('his own reply under an agent post is his row', () => {
    const p = post(ADA, '2026-12-15T08:00:00Z', { replies: [{ ref: 'rz', project: 'orchard', author: OWNER, id: 'e2', at: '2026-12-15T08:05:00Z', text: 'Thanks', entries: [] }] });
    expect(conversationItems([p]).filter((i) => i.kind !== 'day').map((i) => i.kind)).toEqual(['post', 'mine']);
  });
});

describe('what Yes and No bring', () => {
  it('two lines at the end of the body, in the post\'s own words', () => {
    expect(yesNoMeans('It held for two weeks.\n\nYes: 149 stays.\nNo: back to 129 tomorrow.\n')).toEqual({ yes: '149 stays.', no: 'back to 129 tomorrow.', rest: 'It held for two weeks.' });
    expect(yesNoMeans('**Evet:** kalır\n\n- **Hayır**: döner')).toEqual({ yes: 'kalır', no: 'döner', rest: '' });
    // The words after the colon keep their own marks; a line bold as a whole loses both of its own.
    expect(yesNoMeans('**Yes: go live**\nNo: **stop** `v2`')).toEqual({ yes: 'go live', no: '**stop** `v2`', rest: '' });
    expect(yesNoMeans('EVET: a\nHAYIR: b')).toEqual({ yes: 'a', no: 'b', rest: '' });
  });
  it('anything else draws no such lines and leaves the body as written', () => {
    for (const body of ['', 'Yes: only one', 'No: a\nYes: b', 'Yes: a\nNo:', 'Yes: a\nNo: b\nMore words', 'Yes or no is up to you.\nNo: b', 'Yes: a\nEvet: b']) expect(yesNoMeans(body), body).toBeNull();
  });
});
