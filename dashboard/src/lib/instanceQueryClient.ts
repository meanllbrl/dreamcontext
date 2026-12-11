import { QueryClient, type Query } from '@tanstack/react-query';
import { getWindowActivity, onWindowActivity, pollMs } from './windowActivity';
import { ChangeFeedHub, CHANGES_POLL_MS, FALLBACK_POLL_MS, getChangeHub, setHubFactory, stampFetchStart, type HubScope } from './changeFeedHub';
import { api } from '../api/client';
import { queryKindOf } from './queryKinds';
import type { ChangesWire } from '../../../src/lib/live-data/kinds.js';
import { inAppQuery, takeInAppFrom } from '../components/handsfree/phone/inAppNotices';

/**
 * One `QueryClient` per LIVE PROJECT, instead of one per window.
 *
 * The cache is keyed by query key alone, so a single window-wide client would serve project
 * B's `['tasks']` entry to project A the moment both are mounted — same key, different vault,
 * one cache. Giving every `ProjectInstance` its own client is what keeps N projects' page data
 * genuinely separate, and it also makes teardown total: closing a chip drops that project's
 * whole cache with it rather than leaving orphaned entries behind.
 */

/**
 * Page data no longer polls on a timer (plan yeniden-indirme-kok C4): the window's ONE change
 * hub (`changeFeedHub.ts`) asks `/api/changes` every 5 s while focused and refreshes a query only
 * when a kind it reads moved. The former 15 s interval survives only as the hub's fallback: a
 * kind whose rev is an error, or a hub whose own request fails.
 */
const ACTIVE_REFETCH_MS = FALLBACK_POLL_MS;

setHubFactory(() => {
  const hub = new ChangeFeedHub({
    // On the phone the same answer carries its in-app notices (owner 2026-12-11, inAppNotices.ts).
    fetchChanges: (vaults) => {
      const q = [vaults.length ? `vaults=${vaults.map(encodeURIComponent).join(',')}` : '', inAppQuery()].filter(Boolean).join('&');
      return api.get<ChangesWire>(`/changes${q ? `?${q}` : ''}`).then((a) => { takeInAppFrom(a); return a; });
    },
    now: () => Date.now(),
    nextDelay: () => pollMs(CHANGES_POLL_MS),
    visible: () => getWindowActivity().visible,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    warn: (msg) => console.warn(msg),
  });
  hub.onFallbackChange = rearmAll;
  return hub;
});

/** A fallback turned on or off (an error rev, the hub's request failing): every interval re-reads it. */
function rearmAll(): void { for (const qc of registered) rearm(qc); }

/** Whether the hub carries this client right now (bound, and its own request not failing). */
function hubCarries(qc: QueryClient): boolean {
  const hub = getChangeHub();
  return !!hub && hub.isRegistered(qc) && !hub.isFailing;
}

/** Whether this query keeps the former interval (hub failing, an error rev, a client the hub does not carry). */
function onFallback(qc: QueryClient, query: Query): boolean {
  const hub = getChangeHub();
  return !hub || !hub.isRegistered(qc) || hub.fallbackFor(qc, query);
}

/** Whether the hub vouches for this query (a table `endpoint` entry, or no entry = every kind of its scope). */
function hubBound(query: Query): boolean {
  const entry = queryKindOf(query.queryKey);
  return !entry || 'endpoint' in entry;
}

/** A window unfocused at least this long refetches its active project's stale data on refocus. */
export const REFOCUS_REFETCH_MS = 10_000;

/**
 * Per-client registry state. Set ONCE when the client is created and never deleted by a
 * registration cleanup, so StrictMode's effect replay cannot reset it and unbalance the
 * client's mount count. `subscribed` starts true because the client's `QueryClientProvider`
 * mounts it (subscribing it to `focusManager` / `onlineManager`).
 */
interface ClientState { active: boolean; subscribed: boolean }
const clientState = new WeakMap<QueryClient, ClientState>();
/** The clients a window currently shows or holds, iterable for refocus. */
const registered = new Set<QueryClient>();

function isActive(qc: QueryClient): boolean {
  return clientState.get(qc)?.active ?? true;
}

/**
 * Re-evaluate every observer's (function-form) interval now, without fetching: React Query
 * reads client defaults into each observer at render and only recomputes the interval on its
 * next update, so a flip of the active flag or of the window's focus would otherwise wait a
 * whole stale interval to take effect.
 */
function rearm(qc: QueryClient): void {
  for (const query of qc.getQueryCache().getAll()) {
    for (const observer of query.observers) observer.setOptions(observer.options);
  }
}

let refocusInstalled = false;
/** On every focus/visibility change: re-arm the window client and every ACTIVE instance; after
 *  ≥ 10 s unfocused, also run React Query's own focus refetch on those clients only (honours
 *  each query's `refetchOnWindowFocus`, staleness and in-flight dedupe). Hidden project tabs
 *  are never touched. */
function installRefocus(): void {
  if (refocusInstalled) return;
  refocusInstalled = true;
  onWindowActivity((next, prev, { unfocusedMs }) => {
    const clients = [...registered].filter(isActive);
    for (const qc of clients) rearm(qc);
    // Coming back into focus after ≥ 10 s away: the hub asks once for what it carries (C4);
    // React Query's own focus refetch still runs on every client, where the default
    // `refetchOnWindowFocus` is false only for the queries the hub vouches for.
    if (!(next.focused && !prev.focused && prev.visible && unfocusedMs >= REFOCUS_REFETCH_MS)) return;
    if (clients.some(hubCarries)) void getChangeHub()?.tickNow();
    for (const qc of clients) qc.getQueryCache().onFocus();
  });
}

/**
 * A fresh client with the defaults the app has always used — this is a MOVE of `App.tsx`'s
 * former module-level `queryClient`, not a new policy. The interval and the focus refetch are
 * FUNCTIONS of this client's active flag, evaluated by React Query at call time, so flipping
 * the flag reaches every mounted query (a `setDefaultOptions` would not: observers copy the
 * defaults once, at render).
 */
export function createInstanceQueryClient(): QueryClient {
  installRefocus();
  const qc: QueryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5000,
        retry: 1,
        // Focus return runs the change hub once (installRefocus) for the queries it vouches for;
        // an `outside` or `dispatch` query, or a client the hub does not carry, keeps the former
        // focus refetch.
        refetchOnWindowFocus: (query) => isActive(qc) && !(hubCarries(qc) && hubBound(query as Query)),
        // No timer: the hub refreshes a query when its kind moves (C4). Only a query the hub
        // cannot vouch for (its kind's rev is an error, the hub's request fails) keeps the
        // former 15 s interval while its project is shown.
        refetchInterval: (query) => (isActive(qc) && onFallback(qc, query) ? pollMs(ACTIVE_REFETCH_MS) : false),
        refetchIntervalInBackground: false,
        // Not a persister: React Query calls this around EVERY real network call, which is
        // where the hub's freshness rule stamps when a fetch began (`fetchStartedAt`).
        persister: (queryFn, context, query) => {
          stampFetchStart(query as Query);
          return queryFn(context as never) as Promise<unknown>;
        },
      },
      mutations: {
        retry: 0,
      },
    },
  });
  clientState.set(qc, { active: true, subscribed: true });
  return qc;
}

/**
 * Hold a client in the window's registry so refocus can reach it. Call from a mount effect
 * (never during render); the returned cleanup removes it, so a closed tab frees its cache.
 * The window client is registered at App boot and stays active for the window's life.
 */
export function isInstanceActive(qc: QueryClient): boolean { return isActive(qc); }

export function registerInstanceClient(qc: QueryClient): () => void {
  if (!clientState.has(qc)) clientState.set(qc, { active: true, subscribed: true });
  registered.add(qc);
  return () => { registered.delete(qc); };
}

/**
 * Follow one instance's visibility with its PAGE-DATA polling — and nothing else.
 *
 * A hidden instance is still mounted and still live: its chats keep streaming, its WebSockets
 * are never touched, its agent surface keeps its own polling. What stops is the react-query
 * work behind the pages the user cannot currently see:
 *   - the default 15 s interval (a function of the active flag, re-armed here at once);
 *   - every focus refetch, including the per-query `refetchOnWindowFocus: true` overrides —
 *     an inactive client is taken off the global focus signal with `qc.unmount()` and put
 *     back with `qc.mount()`, called only when the subscription must CHANGE (idempotent, so
 *     StrictMode's double effects and a tab restored hidden at launch stay balanced).
 * Queries that must keep polling in the background (a goal-skill run badge, say) set their own
 * `refetchInterval` at their call site and keep it.
 *
 * Coming forward (`false → true`), the tab refetches its STALE queries at once and resumes any
 * retry or mutation paused while it was hidden.
 */
export function setInstanceActive(qc: QueryClient, active: boolean): void {
  let s = clientState.get(qc);
  if (!s) { s = { active: true, subscribed: true }; clientState.set(qc, s); }
  const was = s.active;
  s.active = active;
  if (active && !s.subscribed) { qc.mount(); s.subscribed = true; }
  if (!active && s.subscribed) { qc.unmount(); s.subscribed = false; }
  rearm(qc);
  const hub = getChangeHub();
  hub?.setActive(qc, active);
  if (!was && active) {
    // Coming forward: the hub's ask (setActive) settles what it vouches for (C4); the focus
    // refetch re-pulls the rest (its default is false for hub-bound queries).
    void qc.resumePausedMutations().then(() => { qc.getQueryCache().onFocus(); });
  }
}

/**
 * Tie a client to the window's change hub for its life (C4). Every caller of
 * {@link createInstanceQueryClient} calls this in the same file (a test checks): a client the
 * hub does not know keeps the former 15 s interval.
 */
export function bindChangeFeed(qc: QueryClient, scope: HubScope): () => void {
  const hub = getChangeHub();
  if (!hub) return () => undefined;
  hub.onFallbackChange ??= rearmAll;
  const off = hub.register(qc, scope, isActive(qc));
  rearm(qc);
  return () => { off(); rearm(qc); };
}

/** Tests only: forget every registered client and re-install the refocus listener on the next
 *  client (`resetWindowActivityForTests` drops every activity listener). */
export function resetInstanceRegistryForTests(): void {
  registered.clear();
  refocusInstalled = false;
}
