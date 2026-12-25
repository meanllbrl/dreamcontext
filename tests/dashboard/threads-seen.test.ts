/**
 * Threads "seen = read" (owner, 15 Dec): a post on screen long enough counts read with no click,
 * the writes go in batches, the "New" line never moves under him, and an Unreads-only list keeps
 * what he just saw.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEEN_DWELL_MS, SEEN_FLUSH_MS, SEEN_RETRIES, SEEN_RETRY_MS, SEEN_STEPS, SeenBatcher, inViewEnough } from '../../dashboard/src/hooks/useSeenPosts.js';
import { feedInFront, firstUnreadRef, isNewView, kindLabel, streamItems, unreadSignature, withSeenCounted, withSeenHeld, type FeedPost } from '../../dashboard/src/components/threads/threadsModel.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(here, '../../dashboard/src', rel), 'utf8');

function p(ref: string, at: string, unread: boolean, lastId = `m0000000${ref.slice(-1)}_x`): FeedPost {
  return {
    ref, project: 'orchard', author: { kind: 'super', slug: '_super', name: 'Orchard' } as FeedPost['author'], source: 'post',
    title: ref, body: '', priority: 'normal', postKind: null, channel: null, channelArchived: false, at, unread,
    replies: [], handed: [], last: at, lastId,
  };
}
const t = (k: string) => k;

describe('SeenBatcher', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('a row in view for the dwell joins ONE batch; a row that left early never does', () => {
    const sent: { ref: string; lastId: string }[][] = [];
    const b = new SeenBatcher((items) => sent.push(items));
    b.show('a', 'id1');
    b.show('b', 'id2');
    b.show('c', 'id3');
    vi.advanceTimersByTime(SEEN_DWELL_MS / 2);
    b.hide('c');
    vi.advanceTimersByTime(SEEN_DWELL_MS / 2);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(SEEN_FLUSH_MS);
    expect(sent).toEqual([[{ ref: 'a', lastId: 'id1' }, { ref: 'b', lastId: 'id2' }]]);
  });

  it('a row reported again keeps its running dwell; a sent row is not sent twice, a newer entry is', () => {
    const sent: { ref: string; lastId: string }[][] = [];
    const b = new SeenBatcher((items) => sent.push(items));
    b.show('a', 'id1');
    vi.advanceTimersByTime(SEEN_DWELL_MS - 100);
    b.show('a', 'id1');
    vi.advanceTimersByTime(100);
    b.flush();
    expect(sent).toEqual([[{ ref: 'a', lastId: 'id1' }]]);
    b.show('a', 'id1');
    vi.advanceTimersByTime(SEEN_DWELL_MS + SEEN_FLUSH_MS);
    expect(sent.length).toBe(1);
    b.show('a', 'id2');
    vi.advanceTimersByTime(SEEN_DWELL_MS + SEEN_FLUSH_MS);
    expect(sent[1]).toEqual([{ ref: 'a', lastId: 'id2' }]);
  });

  it('hideAll (window in the background) stops every dwell; dispose sends what waits; a failed send can retry', () => {
    const sent: { ref: string; lastId: string }[][] = [];
    const b = new SeenBatcher((items) => sent.push(items));
    b.show('a', 'id1');
    b.hideAll();
    vi.advanceTimersByTime(SEEN_DWELL_MS * 3);
    expect(sent).toEqual([]);
    b.show('b', 'id2');
    vi.advanceTimersByTime(SEEN_DWELL_MS);
    b.dispose();
    expect(sent).toEqual([[{ ref: 'b', lastId: 'id2' }]]);
    b.forget(sent[0]!);
    vi.advanceTimersByTime(SEEN_RETRY_MS);
    b.show('b', 'id2');
    vi.advanceTimersByTime(SEEN_DWELL_MS + SEEN_FLUSH_MS);
    expect(sent.length).toBe(2);
  });

  it('a read that keeps failing is retried 3 times with a growing wait, then left unread (review: no loop)', () => {
    const sent: { ref: string; lastId: string }[][] = [];
    const b = new SeenBatcher((items) => sent.push(items));
    const round = () => { b.show('x', 'i1'); vi.advanceTimersByTime(SEEN_DWELL_MS + SEEN_FLUSH_MS); };
    round();
    expect(sent.length).toBe(1);
    for (let n = 1; n <= SEEN_RETRIES; n++) {
      b.forget(sent[sent.length - 1]!);
      b.hide('x');
      round();
      expect(sent.length).toBe(n); // not yet: the wait is still running
      vi.advanceTimersByTime(SEEN_RETRY_MS * 2 ** (n - 1));
      b.hide('x');
      round();
      expect(sent.length).toBe(n + 1);
    }
    b.forget(sent[sent.length - 1]!);
    vi.advanceTimersByTime(60_000);
    b.hide('x');
    round();
    expect(sent.length).toBe(SEEN_RETRIES + 1);
  });
});

describe('inViewEnough', () => {
  it('most of a row, or most of the view for a row taller than it', () => {
    expect(inViewEnough(0.6, 60, 800)).toBe(true);
    expect(inViewEnough(0.3, 30, 800)).toBe(false);
    expect(inViewEnough(0.4, 600, 800)).toBe(true);
    expect(inViewEnough(0.1, 10, 0)).toBe(false);
  });
  it('a post of any height gets an observer step where it counts as seen (the phone draws posts in full)', () => {
    const view = 700;
    for (const views of [0.3, 1, 1.6, 2.2, 3, 5]) {
      // The steps its share of the row on screen can cross: never more than one view of it shows.
      const reached = SEEN_STEPS.filter((s) => s > 0 && s * views <= 1);
      expect(reached.some((s) => inViewEnough(s, s * views * view, view)), `${views} views`).toBe(true);
    }
  });
});

describe('the feed model', () => {
  const posts = [p('r1', '2026-12-15T09:00:00Z', false), p('r2', '2026-12-15T10:00:00Z', true), p('r3', '2026-12-15T11:00:00Z', true)];

  it('the New line stays at its anchor when the rows go read', () => {
    expect(firstUnreadRef(posts)).toBe('r2');
    const read = posts.map((x) => ({ ...x, unread: false }));
    const keys = (items: ReturnType<typeof streamItems>) => items.filter((i) => i.kind !== 'day').map((i) => i.key);
    expect(keys(streamItems(read, new Date('2026-12-15T12:00:00Z'), t, 'en', 'r2'))).toEqual(['r1', 'new', 'r2', 'r3']);
    expect(keys(streamItems(read, new Date('2026-12-15T12:00:00Z'), t))).toEqual(['r1', 'r2', 'r3']);
    expect(keys(streamItems(posts, new Date('2026-12-15T12:00:00Z'), t, 'en', null))).toEqual(['r1', 'r2', 'r3']);
  });

  it('the signature changes exactly when the unread set does', () => {
    const s = unreadSignature(posts);
    expect(unreadSignature([...posts].reverse())).toBe(s);
    expect(unreadSignature(posts.map((x) => (x.ref === 'r2' ? { ...x, unread: false } : x)))).not.toBe(s);
  });

  it('an Unreads-only list keeps a seen row (read) after the server drops it', () => {
    const held = new Map(posts.map((x) => [x.ref, x]));
    const out = withSeenHeld([posts[2]!], held, new Set(['r2']));
    expect(out.map((x) => [x.ref, x.unread])).toEqual([['r3', true], ['r2', false]]);
  });
});

describe('feedInFront', () => {
  const base = { shown: true, phone: false, step: 'feed', openRef: null as string | null, narrow: false };
  it('nothing counts while the feed is covered or in the background', () => {
    expect(feedInFront(base)).toBe(true);
    expect(feedInFront({ ...base, shown: false })).toBe(false);
    // A wide desktop window shows the thread beside the feed; a narrow one lays it over the feed.
    expect(feedInFront({ ...base, openRef: 'r1' })).toBe(true);
    expect(feedInFront({ ...base, openRef: 'r1', narrow: true })).toBe(false);
    expect(feedInFront({ ...base, narrow: true })).toBe(true);
    expect(feedInFront({ ...base, phone: true, step: 'thread' })).toBe(false);
    expect(feedInFront({ ...base, phone: true, step: 'feed', openRef: 'r1' })).toBe(true);
  });
});

describe('isNewView', () => {
  it('an opening or a fresh press starts a new view; staying open or closing does not', () => {
    expect(isNewView({ shown: false, nonce: 1 }, { shown: true, nonce: 1 })).toBe(true);
    expect(isNewView({ shown: true, nonce: 1 }, { shown: true, nonce: 2 })).toBe(true);
    expect(isNewView({ shown: true, nonce: 1 }, { shown: true, nonce: 1 })).toBe(false);
    expect(isNewView({ shown: true, nonce: 1 }, { shown: false, nonce: 1 })).toBe(false);
  });
});

describe('the wiring', () => {
  it('the feed watches unread rows and the window marks them through one batch write', () => {
    const feed = src('components/threads/ThreadsFeed.tsx');
    expect(feed).toContain('useSeenPosts(scrollRef');
    expect(feed).toContain('seen={{ ref: post.ref, lastId: post.lastId }}');
    const inst = src('components/threads/ThreadsInstance.tsx');
    expect(inst).toContain('onSeen={markSeen.mutateAsync}');
    expect(inst).toContain('viewEpoch={viewEpoch}');
    // A new view drops the old New anchor, the held rows and the seen set.
    expect(feed).toMatch(/if \(epochRef\.current !== viewEpoch\) \{[^}]*seenRefs\.current\.clear\(\);[^}]*held\.current\.clear\(\);[^}]*newRef\.current = null;/);
    expect(inst).toContain('watching={feedInFront({ shown, phone, step, openRef, narrow: overlayNarrow || !!panelEdge?.over })}');
    const hooks = src('hooks/useThreads.ts');
    expect(hooks).toMatch(/seen: \(items[^]*api\.ownerPost[^]*'\/threads\/read', \{ items \}/);
  });
});

describe('the mark clears the moment a row is seen (owner 2026-12-16, "okunduğu işareti çok geç değişiyor")', () => {
  it('a glance is enough and rows seen together go in one quick request', () => {
    expect(SEEN_DWELL_MS).toBeLessThanOrEqual(400);
    expect(SEEN_FLUSH_MS).toBeLessThanOrEqual(200);
  });
  it('the counts drop by what went read, before the server answers', () => {
    const u = { count: 5, priority: false, channels: [
      { id: 'design', name: 'design', purpose: '', archived: false, unread: 3 },
      { id: 'growth', name: 'growth', purpose: '', archived: false, unread: 1 },
    ] };
    const next = withSeenCounted(u, [{ channel: 'design' }, { channel: 'design' }, { channel: null }]);
    expect(next?.count).toBe(2);
    expect(next?.channels.map((c) => c.unread)).toEqual([1, 1]);
    expect(withSeenCounted(u, [{ channel: 'design' }, { channel: 'design' }, { channel: 'design' }, { channel: 'design' }])?.channels[0].unread).toBe(0);
  });
  it('the hook marks the cache on mutate, and restores from the server on a failed write', () => {
    const src = readFileSync(join(here, '..', '..', 'dashboard', 'src', 'hooks', 'useThreads.ts'), 'utf8');
    expect(src).toMatch(/onMutate: \(items\) => \{\s+const fresh = markSeenInCache\(qc, items\);/);
    expect(src).toMatch(/onError: \(\) => \{\s+void qc\.invalidateQueries\(\{ queryKey: \['threads', 'feed'\] \}\);/);
  });
});

describe('a post names only the kind he can act on (owner review, 16 Dec)', () => {
  it('"Needs your yes" stays; Report, Announcement and Routine say nothing', () => {
    const t = (k: string) => k;
    expect(kindLabel('needs-yes', t)).toBe('threads.kind.needs-yes');
    for (const k of ['report', 'announcement', 'routine'] as const) expect(kindLabel(k, t)).toBeNull();
    expect(kindLabel(null, t)).toBeNull();
  });
});
