/**
 * threads-sohbet-listesi C6 (AC6): the phone's Threads as one conversation per agent (D7), waiting
 * rows first then newest (D8), the unread total equal to the Threads tab's count, and a
 * conversation drawn as WhatsApp does (D9: day pills, one "N unread" divider, his words as bubbles).
 */
import { describe, it, expect } from 'vitest';
import {
  conversationItems, conversationOf, filterRows, replyTarget, snippetOf, threadsByAgent, unreadMark, SNIPPET_MAX,
} from '../../dashboard/src/components/threads/phoneThreadsModel.js';
import type { FeedAuthor, FeedPost } from '../../dashboard/src/components/threads/threadsModel.js';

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
    expect(conversationOf(post(GLOBAL, '2026-12-15T09:00:00Z', { project: 'tilki' }))?.id).toBe('global:atlas');
    expect(conversationOf(post(RUN_DOC, '2026-12-15T09:00:00Z'))?.id).toBe('member:darwin@orchard');
    expect(conversationOf(post(RUN_BARE, '2026-12-15T09:00:00Z'))?.id).toBe('super@orchard');
  });
  it('his own message joins the first agent he tagged; one that reached no one has no row', () => {
    const handed = (target: string) => [{ id: 'h', target, intent: 'job' as const, at: '2026-12-15T09:00:00Z', state: 'sent' as const, events: [] }];
    expect(conversationOf(post(OWNER, '2026-12-15T09:00:00Z', { handed: handed('member:orchard/darwin') }))?.id).toBe('member:darwin@orchard');
    expect(conversationOf(post(OWNER, '2026-12-15T09:00:00Z', { handed: handed('super:tilki') }))?.id).toBe('super@tilki');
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
    post(SUPER, '2026-12-14T12:00:00Z', { project: 'tilki' }),
  ];
  const { rows, total } = threadsByAgent(posts);

  it('one row per agent: a run with an agent goes to it, one without to its project Super', () => {
    expect(rows.map((r) => r.id).sort()).toEqual(['global:atlas', 'member:darwin@orchard', 'super@orchard', 'super@tilki']);
    const doc = rows.find((r) => r.id === 'member:darwin@orchard')!;
    expect(doc.posts.map((p) => p.at)).toEqual(['2026-12-15T03:05:00Z', '2026-12-15T07:15:00Z']);
    expect(doc).toMatchObject({ name: 'Doc', unread: 2, kind: 'member', slug: 'darwin', vault: 'orchard', last: { file: true } });
    expect(doc.face).toBe(DOC);
  });
  it('waiting on his yes first, then newest; the Super row is named by its project', () => {
    expect(rows[0]).toMatchObject({ id: 'super@orchard', asking: true, name: 'orchard', unread: 2 });
    expect(rows.slice(1).map((r) => r.id)).toEqual(['member:darwin@orchard', 'super@tilki', 'global:atlas']);
  });
  it('the unread total equals the unread posts the Threads tab counts', () => {
    expect(total).toBe(posts.filter((p) => p.unread).length);
    expect(rows.reduce((s, r) => s + r.unread, 0)).toBe(total);
  });
  it('a needs-yes he already answered no longer waits', () => {
    const answered = threadsByAgent([post(SUPER, '2026-12-15T13:20:00Z', { postKind: 'needs-yes', said: [{ kind: 'owner', at: '2026-12-15T13:30:00Z', text: 'Yes' }] })]);
    expect(answered.rows[0].asking).toBe(false);
  });
  it('the strip picks a project; the search reads name, title and body', () => {
    expect(filterRows(rows, 'tilki', []).map((r) => r.id)).toEqual(['super@tilki']);
    expect(filterRows(rows, null, ['doc']).map((r) => r.id)).toEqual(['member:darwin@orchard']);
    expect(filterRows(rows, null, ['nothing-like-this'])).toEqual([]);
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

  it('day pills, his words as his bubble at its time, one "N unread" divider above the first unread post', () => {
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
