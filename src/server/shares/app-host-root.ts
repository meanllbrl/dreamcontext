/**
 * The App host set's one decision point (app-sabit-pwa C2, D3, D20, W-D3), created once by the
 * composition root (`src/server/index.ts`) and nowhere else.
 *
 * {@link AppHostRoot.recompute} reads every input of `desiredAppHosts()` fresh (the App host
 * store, the owner's Stop, the exposed projects, the widgets that are on, the kept devices), hands
 * the keys to the lease keeper (`setAppHosts`: an equal set makes no edge call), and keeps one
 * runtime phone hold (`acquirePhone`) on every App that is live for the owner's own phone (D3 b),
 * for as long as it stays in the set. Every input's change event calls {@link AppHostRoot.schedule};
 * calls that arrive while one runs coalesce into one more pass.
 *
 * It also answers the questions the App host listener, the open route and the widget address ask
 * per request (stopped, exposed, the live host of an App), from the state the last pass read.
 */
import type { AppRecord } from '../../lib/apps/registry.js';
import { desiredAppHosts, hostCapReached, type AppHostStore, type DesiredAppHosts, type DesiredAppHostsInput } from './app-hosts.js';

/** "Telefonda aç" waits at most this long for the App's host to answer (C5). */
export const OPEN_WAIT_MS = 5_000;
/** How often the set is decided again with no event (expiry of sessions and devices, a forgotten runtime). */
export const RECOMPUTE_EVERY_MS = 60_000;

/** The lease keeper as the root needs it. */
export interface KeeperView {
  /** `optional`: the warm keys, the first to give way when the edge's App pool refuses. */
  setAppHosts(keys: readonly string[], optional?: readonly string[]): Promise<void>;
  /** The live hostname of App `key`, or null. */
  appHost(key: string): string | null;
  /** This Mac can hold App hosts (registered, no own domain). */
  available(): boolean;
  state(): { phase: string; lastError: string | null };
  /** Why the edge's App pool refused App `key`'s host (D11), or null. */
  refusal(key: string): string | null;
  /** App hosts are wanted but the live edge is a build without them (no `PUT /v1/lease/hosts`). */
  appHostsMissing(): boolean;
  /** Ask the edge again whether it serves App hosts now; true when it does (bounded, throttled). */
  recheckAppHosts(): Promise<boolean>;
  on(event: 'hostsChanged', fn: (e: { hosts: string[] }) => void): () => void;
}

export interface AppHostRootDeps {
  store: AppHostStore;
  keeper: KeeperView;
  /** Every registered App now. */
  apps: () => AppRecord[];
  /** The registered name of an App's project (null: not on this Mac). */
  projectOf: (rec: AppRecord) => string | null;
  /** A project the phone side may reach (see {@link exposedProjects}). */
  projectExposed: (name: string) => boolean;
  /** Apps whose phone widget is on and still declared (W-D3 input c), by hash. */
  widgetOn: () => ReadonlySet<string>;
  /** sha256 of every known, kept, unexpired hands-free device. */
  keptDevices: () => ReadonlySet<string>;
  /** A runtime phone hold on the App (`acquirePhone`); returns its release. */
  phoneHold: (rec: AppRecord) => () => void;
  /** The App's runtime as it is now (a hold on an older one is taken again). */
  holder: (rec: AppRecord) => unknown;
  /** C5 `cutInvalid` of the App host listener. */
  cutInvalid: (key: string) => number;
  /** True once `/__share/probe` on `host` answers this run's nonce (bounded by `budgetMs`). */
  probeHost: (host: string, budgetMs: number) => Promise<boolean>;
  now: () => number;
  log: (line: string) => void;
}

export type OpenResult =
  | { ok: true; url: string }
  | { ok: false; status: number; code: 'not_found' | 'no_fixed_address' | 'app_stopped' | 'host_cap' | 'edge_full' | 'edge_outdated' | 'host_not_ready' | 'address_down'; message: string };

export interface AppHostRoot {
  /** Decide the set again now (coalesced); resolves once the keeper has the result. */
  recompute(): Promise<void>;
  /** An input changed: decide again soon (never throws, never awaited). */
  schedule(): void;
  /** `cutInvalid` on every App (an exposure change). */
  cutAll(): void;
  /** The last decision. */
  desired(): DesiredAppHosts;
  stopped(appHash: string): boolean;
  exposed(appHash: string): boolean;
  /** The App's live permanent host now, or null. */
  liveHostOf(appHash: string): string | null;
  /** Put the App's host in the set and wait until it answers (≤ `budgetMs`); the host, or null. */
  waitLive(appHash: string, budgetMs?: number): Promise<string | null>;
  /** "Telefonda aç" (C5) for a kept device. */
  openForPhone(appHash: string, deviceId: string): Promise<OpenResult>;
  /** An App's owner Stop changed (the supervisor's event): its sockets are checked at once. */
  ownerStopChanged(appHash: string, stopped: boolean): void;
  /** Phone holds released, timers stopped (server shutdown). */
  stop(): void;
}

const EMPTY: DesiredAppHosts = { keys: [], reasons: {}, cut: [] };

/** The Mac's permanent address could not be brought up (its lease failed); the keeper retries it. */
const ADDRESS_DOWN: OpenResult = {
  ok: false, status: 503, code: 'address_down',
  message: "Mac'in kalıcı adresi şu an açılmıyor; dreamcontext kendisi yeniden deniyor.",
};

/** The live dreamcontext.app edge is a build without App hosts: they come up once it is redeployed. */
const EDGE_OUTDATED: OpenResult = {
  ok: false, status: 503, code: 'edge_outdated',
  message: 'Sabit App adresleri dreamcontext.app tarafında henüz açık değil; açılınca App kendiliğinden bu adreste çalışır.',
};

export function createAppHostRoot(d: AppHostRootDeps): AppHostRoot {
  let last: DesiredAppHosts = EMPTY;
  let byHash = new Map<string, AppRecord>();
  const stoppedNow = new Map<string, boolean>();
  const holds = new Map<string, { release: () => void; on: unknown }>();
  let queue: Promise<void> = Promise.resolve();
  let pending: Promise<void> | null = null;
  let stopped = false;
  const timer = setInterval(() => { void recompute(); }, RECOMPUTE_EVERY_MS);
  timer.unref?.();

  const exposedOf = (rec: AppRecord | undefined): boolean => {
    if (!rec) return false;
    const name = d.projectOf(rec);
    return !!name && d.projectExposed(name);
  };

  /** Every input of desiredAppHosts, read now. */
  const inputs = (): DesiredAppHostsInput => {
    const apps = d.apps();
    byHash = new Map(apps.map((a) => [a.hash, a]));
    stoppedNow.clear();
    const stoppedSet = new Set<string>();
    const exposed = new Set<string>();
    for (const a of apps) {
      stoppedNow.set(a.hash, !!a.stoppedByOwner);
      if (a.stoppedByOwner) stoppedSet.add(a.hash);
      if (exposedOf(a)) exposed.add(a.hash);
    }
    // A record whose App is gone is in no set (its host store goes at the removal site).
    return {
      records: d.store.list().filter((r) => byHash.has(r.appHash)),
      stopped: stoppedSet, exposed, widgetOn: d.widgetOn(), keptDevices: d.keptDevices(), now: d.now(),
    };
  };

  /** D20: one phone hold per App live for the owner's phone (D3 b), on its current runtime. */
  const applyHolds = (next: DesiredAppHosts): void => {
    const want = new Map<string, AppRecord>();
    for (const r of d.store.list()) {
      if (next.reasons[r.key] !== 'owner') continue;
      const rec = byHash.get(r.appHash);
      if (rec && !rec.stoppedByOwner) want.set(rec.hash, rec);
    }
    for (const [hash, h] of holds) {
      const rec = want.get(hash);
      if (!rec || d.holder(rec) !== h.on) { try { h.release(); } catch { /* gone */ } holds.delete(hash); }
    }
    for (const [hash, rec] of want) {
      if (holds.has(hash)) continue;
      try { holds.set(hash, { release: d.phoneHold(rec), on: d.holder(rec) }); }
      catch (e) { d.log(`[app-hosts] phone hold of ${rec.slug} failed: ${(e as Error).message}`); }
    }
  };

  const run = async (): Promise<void> => {
    if (stopped) return;
    let next: DesiredAppHosts;
    try {
      next = desiredAppHosts(inputs());
    } catch (e) {
      d.log(`[app-hosts] could not read the App host inputs: ${(e as Error).message}`);
      return;
    }
    if (next.keys.join(',') !== last.keys.join(',')) d.log(`[app-hosts] set: ${next.keys.map((k) => `${k}(${next.reasons[k]})`).join(' ') || 'none'}`);
    last = next;
    applyHolds(next);
    try { await d.keeper.setAppHosts(next.keys, next.keys.filter((k) => next.reasons[k] === 'warm')); }
    catch (e) { d.log(`[app-hosts] the keeper refused the App host set: ${(e as Error).message}`); }
  };

  const recompute = (): Promise<void> => {
    if (pending) return pending;
    const p = queue.then(() => { pending = null; return run(); });
    pending = p;
    queue = p.catch(() => undefined);
    return p;
  };

  const keyOf = (appHash: string): string | null => d.store.byHash(appHash)?.key ?? null;

  const liveHostOf = (appHash: string): string | null => {
    const key = keyOf(appHash);
    return key ? d.keeper.appHost(key) : null;
  };

  /** Resolves on the keeper's next host change, or after `ms`. */
  const nextHosts = (ms: number): Promise<void> => new Promise((resolve) => {
    let off: () => void = () => {};
    const t = setTimeout(() => { off(); resolve(); }, Math.max(0, ms));
    off = d.keeper.on('hostsChanged', () => { clearTimeout(t); off(); resolve(); });
  });

  const waitLive = async (appHash: string, budgetMs = OPEN_WAIT_MS): Promise<string | null> => {
    const until = d.now() + budgetMs;
    // The keeper's edge call is awaited only within the budget (a first lease probes for longer).
    void recompute();
    while (d.now() < until) {
      const host = liveHostOf(appHash);
      if (host) return (await d.probeHost(host, Math.max(1, until - d.now()))) ? host : null;
      // The edge's App pool refused this key (D11): waiting will not bring it up.
      const key = keyOf(appHash);
      if (key && d.keeper.refusal(key)) return null;
      // Nor will it on an edge without App hosts.
      if (d.keeper.appHostsMissing()) return null;
      await nextHosts(Math.min(250, until - d.now()));
    }
    return null;
  };

  /** The edge's App pool refused this key (D11): its own answer, never "try again". */
  const refusedOpen = (key: string): OpenResult | null => {
    const err = d.keeper.refusal(key);
    return err === 'edge_full' || err === 'rate_limited'
      ? { ok: false, status: 409, code: 'edge_full', message: 'dreamcontext.app şu an dolu, biraz sonra yeniden dene.' }
      : null;
  };

  /** The lease is not coming up by itself soon: it failed and sits in the keeper's retry wait. */
  const leaseDown = (): boolean => {
    const st = d.keeper.state();
    return st.phase === 'retrying' || (st.phase === 'off' && st.lastError !== null);
  };

  const openForPhone = async (appHash: string, deviceId: string): Promise<OpenResult> => {
    let rec = byHash.get(appHash);
    if (!rec) { inputs(); rec = byHash.get(appHash); }
    if (!rec || !exposedOf(rec)) return { ok: false, status: 404, code: 'not_found', message: 'No such app on the projects this phone reaches.' };
    if (!d.keeper.available()) return { ok: false, status: 409, code: 'no_fixed_address', message: "Bu Mac'in kalıcı adresi yok." };
    if (rec.stoppedByOwner) return { ok: false, status: 409, code: 'app_stopped', message: 'Bu app Mac\'te durduruldu; önce Mac\'te başlat.' };
    const input = inputs();
    if (hostCapReached(input, appHash)) return { ok: false, status: 409, code: 'host_cap', message: 'Bu Mac\'te aynı anda en fazla 10 app telefona açık olur.' };
    const key = d.store.ensureKey(appHash);
    // The newest ticket puts this App first among the owner's Apps (C2), then the host comes up.
    const ticket = d.store.mintOwnerOpen(key, deviceId);
    // The lease already failed with this App in the set and waits for its own retry: no wait here
    // brings the host up (an equal set makes no edge call), so the phone hears why at once instead
    // of "try again" after 5 s, again and again (telefon-akici 11). A key new to the set still tries.
    // A refusal of this key (the App pool is full) is the truer reason and always wins (D11).
    if (d.keeper.state().phase === 'retrying' && last.keys.includes(key)) return refusedOpen(key) ?? ADDRESS_DOWN;
    // The live edge has no App hosts (7 Dec: a pre-App-hosts build): no wait brings this host up,
    // so the phone hears why at once instead of 40 s of "Açılıyor" and "try again". The edge is
    // asked again first, so the tap after a redeploy opens the App.
    if (d.keeper.appHostsMissing() && !(await d.keeper.recheckAppHosts()) && d.keeper.appHostsMissing()) return EDGE_OUTDATED;
    const host = await waitLive(appHash, OPEN_WAIT_MS);
    if (!host) {
      const refused = refusedOpen(key);
      if (refused) return refused;
      if (d.keeper.appHostsMissing()) return EDGE_OUTDATED;
      if (leaseDown()) return ADDRESS_DOWN;
      // Still starting (a cold lease: edge call, cloudflared, its probe): the phone asks again.
      return { ok: false, status: 503, code: 'host_not_ready', message: 'Birkaç saniye sonra tekrar dene.' };
    }
    return { ok: true, url: `https://${host}/__share/install?i=${encodeURIComponent(ticket)}` };
  };

  const cutAll = (): void => {
    for (const r of d.store.list()) {
      try { d.cutInvalid(r.key); } catch (e) { d.log(`[app-hosts] cut ${r.key}: ${(e as Error).message}`); }
    }
  };

  return {
    recompute,
    schedule() { void recompute().catch((e) => d.log(`[app-hosts] recompute failed: ${(e as Error).message}`)); },
    cutAll,
    desired: () => last,
    stopped: (appHash) => {
      if (!stoppedNow.has(appHash)) inputs();
      return stoppedNow.get(appHash) ?? false;
    },
    exposed: (appHash) => {
      if (!byHash.has(appHash)) inputs();
      return exposedOf(byHash.get(appHash));
    },
    liveHostOf,
    waitLive,
    openForPhone,
    ownerStopChanged(appHash, isStopped) {
      d.log(`[app-hosts] ${keyOf(appHash) ?? 'no key'}: the owner ${isStopped ? 'stopped' : 'started'} the App`);
      stoppedNow.set(appHash, isStopped);
      const rec = byHash.get(appHash);
      if (rec) byHash.set(appHash, { ...rec, stoppedByOwner: isStopped || undefined });
      const key = keyOf(appHash);
      if (key) { try { d.cutInvalid(key); } catch (e) { d.log(`[app-hosts] cut ${key}: ${(e as Error).message}`); } }
      void recompute();
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      for (const h of holds.values()) { try { h.release(); } catch { /* gone */ } }
      holds.clear();
    },
  };
}

/**
 * The projects the App hosts treat as exposed (D3 b, C5). While hands-free runs, exactly the ones
 * that run exposed (`exposedNow`, the CLI's narrowing included). With hands-free off the owner's
 * Apps stay reachable (D20: "fark yok benim gözümde"), so every registered project whose folder
 * exists counts, the same set a hands-free start exposes by default (D18).
 */
export function exposedProjects(exposedNow: readonly string[], registered: () => readonly string[]): (name: string) => boolean {
  if (exposedNow.length) return (name) => exposedNow.includes(name);
  const all = new Set(registered());
  return (name) => all.has(name);
}
