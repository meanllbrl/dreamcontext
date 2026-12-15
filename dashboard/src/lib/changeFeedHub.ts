/**
 * The window's ONE change hub (plan yeniden-indirme-kok C4). Instead of every query client
 * re-downloading every list every 15 s, the hub asks the server one small question every 5 s
 * while focused, `GET /api/changes?vaults=<the shown projects>`, and refreshes a query only when
 * a kind it reads (`queryKinds.ts`) moved.
 *
 * The freshness rule (Decision 7): for each kind the hub keeps the last rev and `seenAt`, the time
 * the answer that FIRST carried it arrived. A query whose latest fetch started before the
 * `seenAt` of one of its kinds owes a fetch: an idle one is fetched at once, one in flight is
 * fetched again once that fetch ends (the cache subscription below). The owed fetch starts after
 * `seenAt`, so the rule never loops. Data can therefore never stay older than a rev the window
 * has seen, even when the data request started before the rev request and ended after it.
 *
 * `fetchStartedAt` is stamped by `instanceQueryClient.ts`'s wrapper around every real network
 * call (React Query's `persister` hook runs on every fetchFn call), never on the cache's `fetch`
 * event (not dispatched for a query already in flight).
 *
 * A kind whose rev reads `error:` and a hub whose own request fails fall back to the former 15 s
 * interval for the queries concerned (see {@link ChangeFeedHub.fallbackFor}).
 */
import type { Query, QueryClient, QueryCacheNotifyEvent } from '@tanstack/react-query';
import type { ChangesWire, KindSet } from '../../../src/lib/live-data/kinds.js';
import { VAULT_KINDS, GLOBAL_KINDS } from '../../../src/lib/live-data/kinds.js';
import { queryKindOf } from './queryKinds';
import { endpointKinds } from '../../../src/lib/live-data/endpoint-kinds.js';

/** The focused cadence of the hub's one request (slowed by `pollMs` when unfocused or Light). */
export const CHANGES_POLL_MS = 5_000;
/** The least gap between two asks, however slow the last answer was (a slow server is never hammered). */
export const CHANGES_MIN_GAP_MS = 1_000;
/** The former page-data interval, kept for a kind whose rev is an error or a failing hub. */
export const FALLBACK_POLL_MS = 15_000;

/** When each query's latest real network call started (set by the client wrapper). */
const fetchStarted = new WeakMap<Query, number>();
export function stampFetchStart(query: Query, at: number = Date.now()): void { fetchStarted.set(query, at); }
export function fetchStartedAt(query: Query): number | undefined { return fetchStarted.get(query); }

export type HubScope = 'global' | string;

export interface HubDeps {
  fetchChanges(vaults: readonly string[]): Promise<ChangesWire>;
  now(): number;
  /** The interval to wait before the next ask (`pollMs(CHANGES_POLL_MS)` in the app). */
  nextDelay(): number;
  /** False while the page cannot be seen: the hub asks nothing then. */
  visible(): boolean;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
  warn(msg: string): void;
}

interface ClientEntry { scope: HubScope; active: boolean; unsub: () => void }
/** A plain listener on some kinds (a count kept outside any query cache). */
interface KindListener { kinds: KindSet; vault: string | null; cb: () => void }
interface Seen { rev: string; seenAt: number }

const gKey = (kind: string): string => `g:${kind}`;
const vKey = (vault: string, kind: string): string => `v:${vault}:${kind}`;

export class ChangeFeedHub {
  private readonly clients = new Map<QueryClient, ClientEntry>();
  private readonly seen = new Map<string, Seen>();
  private readonly warned = new Set<string>();
  private readonly listeners = new Set<KindListener>();
  private timer: unknown = null;
  private inflight: Promise<void> | null = null;
  private again = false;
  private failing = false;
  private started = false;
  /** Clients that came forward since the last answer: each settles every query once, moved or not. */
  private owed = new Set<QueryClient>();
  /** When the latest ask began: the cadence counts from the ask, not its answer, so a slow answer
   *  does not stretch the gap (a write right after an ask began is seen one interval later). */
  private askedAt: number | null = null;
  /** Called when a fallback (error rev or failing hub) turns on or off: the client re-arms its intervals. */
  onFallbackChange: (() => void) | null = null;

  constructor(private readonly deps: HubDeps) {}

  /** Hold a client; returns the cleanup. Scope is `'global'` or the client's vault NAME. */
  register(client: QueryClient, scope: HubScope, active = true): () => void {
    const prev = this.clients.get(client);
    prev?.unsub();
    const unsub = client.getQueryCache().subscribe((e) => this.onCacheEvent(client, e));
    this.clients.set(client, { scope, active, unsub });
    this.started = true;
    // A shown client is asked for at once (its project's kinds); a hidden one waits for setActive.
    if (active) void this.tickNow();
    else if (this.timer === null && this.inflight === null) this.schedule();
    return () => {
      const cur = this.clients.get(client);
      if (cur && cur.unsub === unsub) { cur.unsub(); this.clients.delete(client); }
      if (this.clients.size === 0 && this.listeners.size === 0) this.stop();
    };
  }

  isRegistered(client: QueryClient): boolean { return this.clients.has(client); }

  /**
   * Call `cb` when one of `kinds` moves (for `vault` kinds: in project `vault`, which the hub
   * then asks for). For state kept outside a query cache; returns the cleanup.
   */
  subscribe(kinds: KindSet, cb: () => void, vault: string | null = null): () => void {
    const l: KindListener = { kinds, vault, cb };
    this.listeners.add(l);
    this.started = true;
    if (this.timer === null && this.inflight === null) this.schedule();
    return () => { this.listeners.delete(l); };
  }

  /** Follow a client's visibility. Coming forward asks the server at once. */
  setActive(client: QueryClient, active: boolean): void {
    const c = this.clients.get(client);
    if (!c) return;
    const was = c.active;
    c.active = active;
    if (active && !was) {
      // Hidden, it missed the settles of kinds that moved meanwhile (seen already holds them).
      this.owed.add(client);
      void this.tickNow();
    }
  }

  /** Whether a hub-bound query must keep the former interval (its kind's rev is an error, or the hub fails). */
  fallbackFor(client: QueryClient, query: Query): boolean {
    const entry = queryKindOf(query.queryKey);
    if (entry && !('endpoint' in entry)) return false;
    if (this.failing) return true;
    const c = this.clients.get(client);
    if (!c) return true; // a client the hub does not know keeps the former behaviour
    return this.keysOf(c.scope, entry ? entry.kinds : null, this.namedVault(query)).some((k) => this.seen.get(k)?.rev.startsWith('error:'));
  }

  get isFailing(): boolean { return this.failing; }

  /** Ask now (focus return, a tab coming forward), sharing a request already in flight. */
  tickNow(): Promise<void> {
    if (this.inflight) { this.again = true; return this.inflight; }
    this.clearTimer();
    this.askedAt = this.deps.now();
    this.inflight = this.ask().finally(() => {
      this.inflight = null;
      if (this.again) { this.again = false; void this.tickNow(); return; }
      this.schedule();
    });
    return this.inflight;
  }

  /** Tests and teardown. */
  stop(): void { this.clearTimer(); this.started = false; }

  // ─── internals ────────────────────────────────────────────────────────────────────────

  private clearTimer(): void {
    if (this.timer !== null) { this.deps.clearTimer(this.timer); this.timer = null; }
  }

  private schedule(): void {
    this.clearTimer();
    if (!this.started || (this.clients.size === 0 && this.listeners.size === 0)) return;
    const spent = this.askedAt === null ? 0 : Math.max(0, this.deps.now() - this.askedAt);
    const wait = Math.max(CHANGES_MIN_GAP_MS, this.deps.nextDelay() - spent);
    this.timer = this.deps.setTimer(() => { this.timer = null; void this.tickNow(); }, wait);
  }

  /** The vault names the shown clients read. */
  private askedVaults(): string[] {
    const names = new Set<string>();
    for (const [client, c] of this.clients) {
      if (!c.active) continue;
      if (c.scope !== 'global') { names.add(c.scope); continue; }
      // A window-level query naming its project in its key (`vaultAt`): that project is asked too.
      for (const q of client.getQueryCache().getAll()) {
        if (q.getObserversCount() === 0) continue;
        const name = this.namedVault(q);
        if (name) names.add(name);
      }
    }
    for (const l of this.listeners) if (l.vault) names.add(l.vault);
    return [...names].sort();
  }

  private namedVault(query: Query): string | null {
    const at = queryKindOf(query.queryKey)?.vaultAt;
    const v = at === undefined ? undefined : query.queryKey[at];
    return typeof v === 'string' && v ? v : null;
  }

  private async ask(): Promise<void> {
    if (!this.deps.visible()) return;
    const vaults = this.askedVaults();
    let answer: ChangesWire;
    try {
      answer = await this.deps.fetchChanges(vaults);
    } catch {
      this.setFailing(true);
      return;
    }
    const at = this.deps.now();
    this.setFailing(false);
    const moved = new Set<string>();
    let errorFlip = false;
    const take = (key: string, rev: string): void => {
      const prev = this.seen.get(key);
      if (prev && prev.rev === rev) return;
      if ((prev?.rev.startsWith('error:') ?? false) !== rev.startsWith('error:')) errorFlip = true;
      this.seen.set(key, { rev, seenAt: at });
      moved.add(key);
    };
    for (const [kind, rev] of Object.entries(answer.global ?? {})) take(gKey(kind), rev);
    for (const name of vaults) {
      const revs = answer.vaults?.[name];
      if (!revs) {
        if (!this.warned.has(name)) { this.warned.add(name); this.deps.warn(`[changes] project "${name}" is no longer registered; its pages keep their last data`); }
        continue;
      }
      for (const [kind, rev] of Object.entries(revs)) take(vKey(name, kind), rev);
    }
    if (errorFlip) this.onFallbackChange?.();
    const owed = this.owed;
    this.owed = new Set();
    if (moved.size === 0 && owed.size === 0) return;
    if (moved.size > 0) {
      for (const l of [...this.listeners]) {
        if (this.keysOf(l.vault ?? 'global', l.kinds).some((k) => moved.has(k))) l.cb();
      }
    }
    for (const [client, c] of this.clients) {
      if (!c.active) continue;
      if (moved.size === 0 && !owed.has(client)) continue;
      for (const query of client.getQueryCache().getAll()) this.settle(client, c, query);
    }
  }

  private setFailing(on: boolean): void {
    if (this.failing === on) return;
    this.failing = on;
    this.onFallbackChange?.();
  }

  /** The `seen` keys a query of `scope` depends on; `null` kinds (no table entry) = every kind of the scope. */
  private keysOf(scope: HubScope, kinds: KindSet | null, named: string | null = null): string[] {
    if (scope === 'global' && named) scope = named;
    const vaultKinds = kinds ? kinds.vault ?? [] : VAULT_KINDS;
    const globalKinds = kinds ? kinds.global ?? [] : GLOBAL_KINDS;
    const keys = globalKinds.map(gKey);
    if (scope !== 'global') keys.push(...vaultKinds.map((k) => vKey(scope, k)));
    else if (vaultKinds.length) {
      // A window-level query of vault data (rare): any shown project's move of that kind.
      for (const key of this.seen.keys()) if (key.startsWith('v:') && vaultKinds.some((k) => key.endsWith(`:${k}`))) keys.push(key);
    }
    return keys;
  }

  /** The newest `seenAt` among a query's kinds, or null when it is not hub-bound. */
  private debtLine(c: ClientEntry, query: Query): number | null {
    const entry = queryKindOf(query.queryKey);
    if (entry && !('endpoint' in entry)) return null;
    let line = -Infinity;
    for (const k of this.keysOf(c.scope, entry ? entry.kinds : null, this.namedVault(query))) {
      const s = this.seen.get(k);
      if (s && s.seenAt > line) line = s.seenAt;
    }
    return line === -Infinity ? null : line;
  }

  /** Fetch a query that owes one (idle), or leave it for its in-flight fetch's end. */
  private settle(client: QueryClient, c: ClientEntry, query: Query): void {
    const started = fetchStarted.get(query);
    if (started === undefined) return; // never fetched (disabled, or its first fetch has not begun)
    const line = this.debtLine(c, query);
    if (line === null || started >= line) return;
    if (query.state.fetchStatus !== 'idle') return; // its fetch's end settles it (onCacheEvent)
    if (query.getObserversCount() === 0) { void client.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: 'none' }); return; }
    if (query.isDisabled()) return;
    void query.fetch().catch(() => undefined);
  }

  private onCacheEvent(client: QueryClient, e: QueryCacheNotifyEvent): void {
    if (e.type !== 'updated') return;
    const t = e.action.type;
    if (t !== 'success' && t !== 'error') return;
    const c = this.clients.get(client);
    if (!c || !c.active) return;
    // Defer: the cache is mid-dispatch, and the query's fetchStatus turns idle in this same dispatch.
    queueMicrotask(() => this.settle(client, c, e.query));
  }
}

// ─── reads outside a query cache ──────────────────────────────────────────────────────────

/** The union of the kinds the GETs of `paths` read (`endpoint-kinds.ts`); every kind when one is unknown. */
export function kindsOfEndpoints(...paths: string[]): KindSet {
  const vault = new Set<string>();
  const global = new Set<string>();
  for (const p of paths) {
    const k = endpointKinds(p);
    if (!k) return { vault: [...VAULT_KINDS], global: [...GLOBAL_KINDS] };
    for (const x of k.vault ?? []) vault.add(x);
    for (const x of k.global ?? []) global.add(x);
  }
  return { vault: [...vault].sort() as KindSet['vault'], global: [...global].sort() as KindSet['global'] };
}

/**
 * Call `cb` when one of `kinds` moves (vault kinds in project `vault`, which the hub then asks
 * for even when no shown client reads it: a folded drawer row, a hidden tab's team). While the
 * hub is absent or failing, the former `fallbackMs` cadence calls it instead; otherwise there is
 * no timer at all (plan yeniden-indirme-kok W2 C10). Returns the cleanup.
 */
export function onKindsMoved(kinds: KindSet, vault: string | null, cb: () => void, fallbackMs: number): () => void {
  const hub = getChangeHub();
  const off = hub ? hub.subscribe(kinds, cb, vault) : () => undefined;
  const timer = setInterval(() => {
    const h = getChangeHub();
    if (!h || h.isFailing) cb();
  }, fallbackMs);
  return () => { off(); clearInterval(timer); };
}

// ─── the window's one hub ─────────────────────────────────────────────────────────────────

let windowHub: ChangeFeedHub | null = null;
let hubFactory: (() => ChangeFeedHub) | null = null;

/** Installed once by `instanceQueryClient.ts` (which knows the API and the window's activity). */
export function setHubFactory(f: () => ChangeFeedHub): void { hubFactory = f; }

export function getChangeHub(): ChangeFeedHub | null {
  if (!windowHub && hubFactory) windowHub = hubFactory();
  return windowHub;
}

/** Tests only. */
export function resetChangeHubForTests(hub: ChangeFeedHub | null = null): void {
  windowHub?.stop();
  windowHub = hub;
}
