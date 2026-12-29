import { matchesFeedFilters } from '../../../../src/lib/threads/filter.js';
import { isHidden, type ChannelSel, type FeedFilterState, type FeedPost, type FeedResult, type ThreadDetail, type ThreadEntry } from './threadsModel';

/**
 * What the Threads window answers from the All list it already holds (pure): a channel or a filter,
 * and a post's page until the server's own arrives.
 */

/** The All list cut to a channel and its filters, by the server's own rule. */
export function feedFor(sel: ChannelSel, f: FeedFilterState): (all: FeedResult) => FeedResult {
  const filters = {
    channel: sel,
    unread: f.unreadOnly,
    priority: f.priorityOnly,
    ...(f.project ? { project: f.project } : {}),
    ...(f.from ? { from: f.from } : {}),
  };
  const plain = sel === 'all' && !f.unreadOnly && !f.priorityOnly && !f.project && !f.from;
  return (all) => (plain ? all : { ...all, posts: all.posts.filter((p) => matchesFeedFilters(p, filters)) });
}

/**
 * A post's page from its feed row: the post, its replies and hand-offs whole, and the words said
 * under it (the feed carries those without their files). His words keep the
 * hand-offs they carried (the same time stamp). When the feed cannot tell where they went (a
 * hand-off hidden from a phone), they are marked as handed on, so the page never says "reached no
 * one" of words that did.
 */
export function detailFromFeed(post: FeedPost): ThreadDetail {
  const entry = (n: number, kind: ThreadEntry['kind'], at: string, text: string): ThreadEntry =>
    ({ id: `feed:${String(n).padStart(5, '0')}`, runId: '', kind, at, text, via: '' });
  const someHidden = post.handed.some((h) => isHidden(h) && !h.failed);
  return {
    post,
    entries: [
      { ...entry(0, post.author.kind === 'owner' ? 'user' : 'agent', post.at, post.body), ...(post.cut ? { cut: true as const } : {}) },
      ...(post.said ?? []).map((s, i): ThreadEntry => {
        const e = { ...entry(i + 1, s.kind === 'owner' ? 'user' : 'agent', s.at, s.text ?? ''), ...(s.sayId ? { sayId: s.sayId } : {}), ...(s.cut ? { cut: true as const } : {}) };
        if (s.kind !== 'owner') return e;
        const handoffs = post.handed.flatMap((h) => (!isHidden(h) && h.at === s.at ? [{ id: h.id, target: h.target, intent: h.intent }] : []));
        if (handoffs.length === 0 && someHidden) return { ...e, handedAway: 1 };
        return handoffs.length > 0 ? { ...e, handoffs } : e;
      }),
    ],
    replies: post.replies,
    handed: post.handed,
  };
}

/** The own ids of his messages a view's data holds: one on its way is drawn until its id is here. */
export function sayIdsOf(rows: Iterable<{ sayId?: string }>): ReadonlySet<string> {
  const out = new Set<string>();
  for (const r of rows) if (r.sayId) out.add(r.sayId);
  return out;
}
