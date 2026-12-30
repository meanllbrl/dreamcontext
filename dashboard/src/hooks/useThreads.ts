import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { getChangeHub } from '../lib/changeFeedHub';
import { detailFromFeed, feedFor } from '../components/threads/threadsLocal';
import {
  detailPath, EMPTY_FILTERS, feedPath, targetsPath,
  withCreatedChannel, withSeenCounted,
  type ChannelSel, type FeedFilterState, type FeedResult, type HandoffIntent, type ThreadDetail,
  type ThreadTarget, type UnreadSummary,
} from '../components/threads/threadsModel';

/**
 * Threads (plan threads C4) from the dashboard: every read is a plain GET through the app's `api`
 * client, and every write is an OWNER POST (`api.ownerPost`), which carries the shell's owner key.
 * The server refuses a threads POST without that proof (403 `owner_page_only`, nothing written or
 * queued), so a write that skipped this file would fail for the owner himself. The phone rides
 * the same client: its device session is the proof there, and the server answers its phone view.
 */

/** Every POST the window makes, in one place so a test can pin that each one is an owner POST. */
export const threadsWrite = {
  /** `lastId` is the newest entry he was shown: an answer landing after it stays unread. */
  read: (ref: string, lastId?: string) => api.ownerPost<{ ok: boolean; ref: string; read: string }>('/threads/read', lastId ? { ref, lastId } : { ref }),
  /** Posts he SAW in the feed, in one request: each up to the newest entry the feed showed. */
  seen: (items: { ref: string; lastId: string }[]) =>
    api.ownerPost<{ ok: boolean; read: { ref: string; read: string }[] }>('/threads/read', { items }),
  /** `intent` rides every say, a plain reply included: the server hands a reply with no mention
   *  to the post's author with THIS intent (Send as FYI is FYI there too). */
  /** `channel` with no `ref`: his own message in that channel (null = All). */
  /** `sayId`: the message's own id; the server takes it once, however often it is sent. */
  say: (body: ({ ref: string } | { channel: string | null }) & { sayId?: string; text: string; intent: HandoffIntent; files?: string[]; mentions?: { target: string; intent: HandoffIntent }[] }) =>
    api.ownerPost<{ ok: boolean; ref?: string; handoffs: { id: string; target: string; state: string }[] }>('/threads/say', body),
  channels: (body: { op: ChannelOp; id?: string; name?: string; purpose?: string; member?: { project: string; slug: string } | null }) =>
    api.ownerPost<{ ok: boolean; channel: { id: string; name: string; purpose: string; archived: boolean; createdAt?: string } }>('/threads/channels', body),
};

export type ChannelOp = 'create' | 'rename' | 'purpose' | 'archive' | 'unarchive' | 'member';

/** Fired on `window` whenever the count may have moved (a read, a say, a channel change), so the
 *  drawer row, which lives outside the Threads window's query cache, refetches at once. */
export const THREADS_CHANGED_EVENT = 'dc-threads-changed';

export function announceThreadsChanged(): void {
  try { window.dispatchEvent(new Event(THREADS_CHANGED_EVENT)); } catch { /* no window (tests) */ }
}

/**
 * The former interval of the window and the drawer row. Now only the fallback while the change
 * hub fails: otherwise a new answer raises the count when the global `threads` kind moves (C5).
 */
export const THREADS_POLL_MS = 15_000;

const keys = {
  unread: ['threads', 'unread'] as const,
  feed: (path: string) => ['threads', 'feed', path] as const,
  detail: (ref: string) => ['threads', 'detail', ref] as const,
  targets: (ref: string) => ['threads', 'targets', ref] as const,
};
export const threadsKeys = keys;

export function useThreadsUnreadQuery() {
  return useQuery({
    queryKey: keys.unread,
    queryFn: () => api.get<UnreadSummary>('/threads/unread'),
    retry: false,
  });
}

/** The one feed the window holds: All, no filter. */
const ALL_PATH = feedPath('all', EMPTY_FILTERS);

/**
 * The feed of a channel and its filters, cut from the ONE All list the window holds (owner 24 Dec:
 * a channel opened on "Loading…" each time, one request and one cache entry per channel and
 * filter). A channel shows in the same frame it is chosen, by the server's own rule
 * (`src/lib/threads/filter.ts`), and the All list refreshes behind it: the change hub asks when
 * something moved, and choosing another view asks again when the list is past its stale time. The
 * list is kept for the window's life (one entry, whatever he visits).
 */
export function useThreadsFeed(sel: ChannelSel, filters: FeedFilterState, enabled = true) {
  const qc = useQueryClient();
  const { unreadOnly, priorityOnly, from, project } = filters;
  const select = useMemo(() => feedFor(sel, { unreadOnly, priorityOnly, from, project }), [sel, unreadOnly, priorityOnly, from, project]);
  useEffect(() => {
    if (enabled) void qc.refetchQueries({ queryKey: keys.feed(ALL_PATH), exact: true, stale: true }, { cancelRefetch: false });
  }, [qc, enabled, select]);
  return useQuery({
    queryKey: keys.feed(ALL_PATH),
    queryFn: () => api.get<FeedResult>(ALL_PATH),
    select,
    enabled,
    retry: false,
    gcTime: Infinity,
  });
}

/** One post's page. Until the server answers it is drawn from the post the feed already holds. */
export function useThreadDetail(ref: string | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.detail(ref ?? ''),
    queryFn: () => api.get<ThreadDetail>(detailPath(ref ?? '')),
    placeholderData: () => {
      const post = qc.getQueryData<FeedResult>(keys.feed(ALL_PATH))?.posts.find((p) => p.ref === ref);
      return post && detailFromFeed(post);
    },
    enabled: !!ref,
    retry: false,
  });
}

export function useThreadTargets(ref: string | null) {
  return useQuery({
    queryKey: keys.targets(ref ?? ''),
    // `replyTo`: who a reply with no `@` reaches (an older server sends none); `author`: that is the post's own author.
    queryFn: () => api.get<{ targets: ThreadTarget[]; replyTo?: { target: string; name: string; author?: boolean } | null }>(targetsPath(ref ?? '')),
    enabled: !!ref,
    staleTime: 30_000,
    retry: false,
  });
}

/** The channel box's `@` targets: every one he may name, with no post of its own. `project`: the one
 *  a global agent (in many projects) is meant in; its row names it. */
export function useChannelTargets(project: string | null = null) {
  return useQuery({
    queryKey: keys.targets(project ? `@${project}` : ''),
    queryFn: () => api.get<{ targets: ThreadTarget[] }>(`/threads/targets${project ? `?project=${encodeURIComponent(project)}` : ''}`),
    staleTime: 30_000,
    retry: false,
  });
}

/** Everything a write can move: the feed, the counts, the open thread. */
function useInvalidateThreads() {
  const qc = useQueryClient();
  return useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['threads'] });
    announceThreadsChanged();
  }, [qc]);
}

/** "Retry" on a project whose threads could not load: the feed asks again. Kept here, beside
 *  every other request the window makes, so no Threads component calls the client itself. */
export function useRetryThreadsFeed() {
  const qc = useQueryClient();
  return useCallback(() => { void qc.invalidateQueries({ queryKey: ['threads', 'feed'] }); }, [qc]);
}

/** "Retry" on the channel column when the counts could not load. */
export function useRetryThreadsUnread() {
  const qc = useQueryClient();
  return useCallback(() => { void qc.invalidateQueries({ queryKey: keys.unread }); }, [qc]);
}

/** "Retry" on the thread panel when its @ targets could not load. */
export function useRetryThreadTargets(ref: string | null) {
  const qc = useQueryClient();
  return useCallback(() => { void qc.invalidateQueries({ queryKey: keys.targets(ref ?? '') }); }, [qc, ref]);
}

/** Opening a post marks it read: the count drops at once (the unread query is refetched, and
 *  the drawer row hears the change event), never after a reload. */
export function useMarkThreadRead() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationFn: (v: { ref: string; lastId?: string }) => threadsWrite.read(v.ref, v.lastId),
    onSuccess: invalidate,
  });
}

/**
 * Posts SEEN in the feed (on screen long enough, see `useSeenPosts`) are read without a click.
 * The feed's own rows go read in place (their dot and bold clear, an Unreads-only list keeps
 * them while he is reading), and every count refetches at once: the window's channel column,
 * the drawer row and the phone's Threads row all read the same `GET /threads/unread`.
 */
export function useMarkThreadsSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: threadsWrite.seen,
    // The mark clears the moment the rows are seen, not a server round trip later: the rows go
    // read in every cached feed and the window's counts drop by what went read (owner 2026-12-16,
    // "Threads benim ekranda gördüklerim kadar okunmadığı işaretini güncellemeli").
    onMutate: (items) => {
      const fresh = markSeenInCache(qc, items);
      if (fresh.length) qc.setQueryData<UnreadSummary>(keys.unread, (u) => withSeenCounted(u, fresh));
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.unread });
      announceThreadsChanged();
    },
    // Not written: the server's own copy comes back (the rows stay unread there).
    onError: () => {
      void qc.invalidateQueries({ queryKey: ['threads', 'feed'] });
      void qc.invalidateQueries({ queryKey: keys.unread });
    },
  });
}

/** The seen rows go read in every cached feed; returns the posts that were unread (one per ref). */
function markSeenInCache(qc: ReturnType<typeof useQueryClient>, items: readonly { ref: string; lastId: string }[]): { ref: string; channel: string | null }[] {
  const seen = new Map(items.map((i) => [i.ref, i.lastId]));
  const went = new Map<string, string | null>();
  qc.setQueriesData<FeedResult>({ queryKey: ['threads', 'feed'] }, (f) => (f ? {
    ...f,
    posts: f.posts.map((p) => {
      if (!p.unread || !seen.has(p.ref) || p.lastId > (seen.get(p.ref) ?? '')) return p;
      went.set(p.ref, p.channel ?? null);
      return { ...p, unread: false };
    }),
  } : f));
  return [...went].map(([ref, channel]) => ({ ref, channel }));
}

export function useThreadSay() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationFn: threadsWrite.say,
    // With no signal it fails at once and says so (the outbox keeps it), never waits unsaid.
    networkMode: 'always',
    onSettled: invalidate,
  });
}

export function useChannelOp() {
  const qc = useQueryClient();
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationFn: threadsWrite.channels,
    onSuccess: (res, body) => {
      // A new channel is in the cache BEFORE the caller selects it: the window's "selected
      // channel went away" fallback must never see the id missing from a stale summary.
      if (body.op === 'create' && res?.channel?.id) {
        qc.setQueryData<UnreadSummary>(keys.unread, (s) => withCreatedChannel(s, res.channel));
      }
      invalidate();
    },
  });
}

/**
 * The drawer row's count, outside any query cache (the drawer is the window's, not a project's):
 * `GET /threads/unread` now, whenever the change hub sees the global `threads` kind move, and
 * whenever the Threads window says something moved. Only while the hub fails does it ask every
 * {@link THREADS_POLL_MS}. A failure keeps the last answer (a dropped poll never zeroes the badge).
 */
export function useThreadsUnread(enabled = true): UnreadSummary | null {
  const [summary, setSummary] = useState<UnreadSummary | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    if (!enabled) return () => { live.current = false; };
    const load = () => {
      api.get<UnreadSummary>('/threads/unread').then(
        (s) => { if (live.current) setSummary(s); },
        () => { /* keep the last answer */ },
      );
    };
    load();
    const hub = getChangeHub();
    const off = hub?.subscribe({ global: ['threads', 'agents', 'vaults'] }, load) ?? (() => undefined);
    const timer = window.setInterval(() => { if (!hub || hub.isFailing) load(); }, THREADS_POLL_MS);
    window.addEventListener(THREADS_CHANGED_EVENT, load);
    return () => {
      live.current = false;
      off();
      window.clearInterval(timer);
      window.removeEventListener(THREADS_CHANGED_EVENT, load);
    };
  }, [enabled]);
  return summary;
}
