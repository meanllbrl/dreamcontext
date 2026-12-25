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
import type { DoorLang } from '../../lib/shares/edge/contract.js';
import type { AppRecord } from '../../lib/apps/registry.js';
import { APP_HOSTS_PER_SLUG, desiredAppHosts, hostCapReached, type AppHostStore, type DesiredAppHosts, type DesiredAppHostsInput } from './app-hosts.js';

/** "Telefonda aç" waits at most this long for the App's host to answer (C5). */
export const OPEN_WAIT_MS = 5_000;
/** How often the set is decided again with no event (expiry of sessions and devices, a forgotten runtime). */
export const RECOMPUTE_EVERY_MS = 60_000;
/**
 * A host that was live stays live this long after it stops qualifying (an exposure or kept-device
 * flicker), unless its App was stopped by the owner or removed. Dropping it deletes its DNS record;
 * a phone or resolver that asks in the gap caches the NXDOMAIN for the zone's negative TTL (1800 s
 * on dreamcontext.app), and a re-added record takes 60-200 s to route (telefon-app-acilis-hiz).
 */
export const HOST_GRACE_MS = 30 * 60_000;
/** A removal in flight holds back the warm-key mint for its App this long at most: a removal ends in
 *  seconds, and an App restored (same hash) or a removal that failed is warm again after it. */
export const RETIRE_HOLD_MS = 2 * 60_000;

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
  /** How many App addresses may be live (the edge's allowance while it routes, else 10; C4). */
  liveCap?(): number;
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
  /**
   * The owner opens the App from his phone (apps-server-off): like his Open on the Mac, it clears an
   * owner Stop and starts the backend now, beside the host coming up. Returns the record as it is
   * after (the cleared one). Absent: the open only brings the host up (tests).
   */
  ownerOpen?: (rec: AppRecord) => AppRecord;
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
  | { ok: false; status: number; code: 'not_found' | 'no_fixed_address' | 'app_stopped' | 'host_cap' | 'edge_full' | 'edge_outdated' | 'host_not_ready' | 'address_down'; message: string; step?: OpenStep };

/**
 * Where a `host_not_ready` open stands, for the phone's progress line: `address` = the edge has not
 * routed the App's host yet (the lease or its host record is still being made); `reach` = the host
 * is routed and the Mac waits for it to answer through Cloudflare.
 */
export type OpenStep = 'address' | 'reach';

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
  openForPhone(appHash: string, deviceId: string, lang?: DoorLang): Promise<OpenResult>;
  /** An App's owner Stop changed (the supervisor's event): its sockets are checked at once. */
  ownerStopChanged(appHash: string, stopped: boolean): void;
  /** An App is being removed (its host record goes next): no warm key is minted for it again. */
  appRemoved(appHash: string): void;
  /** Phone holds released, timers stopped (server shutdown). */
  stop(): void;
}

const EMPTY: DesiredAppHosts = { keys: [], reasons: {}, cut: [] };

export const APP_OPEN_WORDS = {
  en: {
    addressDown: "The Mac's permanent address does not open right now; dreamcontext is trying again by itself.",
    edgeOutdated: 'Permanent App addresses are not on at dreamcontext.app yet; once they are, the App runs at this address by itself.',
    edgeFull: 'dreamcontext.app is full right now, try again in a while.',
    noFixedAddress: 'This Mac has no permanent address.',
    appStopped: 'This app was stopped on the Mac; start it on the Mac first.',
    hostCap: (cap: number) => `All ${cap} live App addresses of this Mac are taken by open shares and widgets; this one is past the limit.`,
    notReady: 'Try again in a few seconds.',
  },
  tr: {
    addressDown: "Mac'in kalıcı adresi şu an açılmıyor; dreamcontext kendisi yeniden deniyor.",
    edgeOutdated: 'Sabit App adresleri dreamcontext.app tarafında henüz açık değil; açılınca App kendiliğinden bu adreste çalışır.',
    edgeFull: 'dreamcontext.app şu an dolu, biraz sonra yeniden dene.',
    noFixedAddress: "Bu Mac'in kalıcı adresi yok.",
    appStopped: "Bu app Mac'te durduruldu; önce Mac'te başlat.",
    hostCap: (cap: number) => `Bu Mac'in ${cap} canlı App adresinin hepsi açık paylaşım ve widget'larda; sınırın ötesinde.`,
    notReady: 'Birkaç saniye sonra tekrar dene.',
  },
} as const;

/** The Mac's permanent address could not be brought up (its lease failed); the keeper retries it. */
const addressDown = (lang: DoorLang): OpenResult => ({ ok: false, status: 503, code: 'address_down', message: APP_OPEN_WORDS[lang].addressDown });

/** The live dreamcontext.app edge is a build without App hosts: they come up once it is redeployed. */
const edgeOutdated = (lang: DoorLang): OpenResult => ({ ok: false, status: 503, code: 'edge_outdated', message: APP_OPEN_WORDS[lang].edgeOutdated });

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
      cap: d.keeper.liveCap?.() ?? APP_HOSTS_PER_SLUG,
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

  /**
   * Every App the owner's phone can open gets its host key as soon as a kept phone exists, so its
   * host is in the set (warm) and its DNS record routed long before the first tap. Without a key an
   * App was not warm: its first "Telefonda aç" minted one and waited for a brand-new record
   * (60-200 s at Cloudflare), past the phone's patience (telefon-app-acilis-hiz).
   */
  /** Apps being removed: their host record went first and their registry entry goes last, so the
   *  mint must skip them in between or it writes the record back for good. Forgotten once gone. */
  const retired = new Map<string, number>();
  const retiring = (hash: string): boolean => {
    const at = retired.get(hash);
    if (at === undefined) return false;
    if (d.now() - at < RETIRE_HOLD_MS) return true;
    retired.delete(hash);
    return false;
  };
  const mintWarmKeys = (): void => {
    const apps = d.apps();
    for (const h of [...retired.keys()]) if (!apps.some((a) => a.hash === h)) retired.delete(h);
    if (d.keptDevices().size === 0) return;
    for (const a of apps) {
      if (a.stoppedByOwner || retiring(a.hash) || d.store.byHash(a.hash) || !exposedOf(a)) continue;
      try { d.store.ensureKey(a.hash); } catch (e) { d.log(`[app-hosts] no host key for ${a.slug}: ${(e as Error).message}`); }
    }
  };

  /** When each key was last in the set: a host that stops qualifying is held for {@link HOST_GRACE_MS}. */
  const lastWanted = new Map<string, number>();
  const withGrace = (next: DesiredAppHosts, cap: number): DesiredAppHosts => {
    const now = d.now();
    const keys = [...next.keys];
    const reasons = { ...next.reasons };
    for (const [key, at] of lastWanted) {
      if (keys.length >= cap) break;
      if (reasons[key] || now - at >= HOST_GRACE_MS) continue;
      const r = d.store.list().find((x) => x.key === key);
      const rec = r ? byHash.get(r.appHash) : undefined;
      // An owner Stop or a removed App takes its host down at once, as before.
      if (!rec || rec.stoppedByOwner) continue;
      keys.push(key);
      reasons[key] = 'warm';
    }
    // Only phone hosts are held (owner, warm): a closed share or a widget turned off goes at once, as before.
    for (const k of keys) if (next.reasons[k] === 'owner' || next.reasons[k] === 'warm') lastWanted.set(k, now);
    for (const [k, at] of lastWanted) if (now - at >= HOST_GRACE_MS || !d.store.list().some((x) => x.key === k)) lastWanted.delete(k);
    return { keys, reasons, cut: next.cut.filter((k) => !reasons[k]) };
  };

  const run = async (): Promise<void> => {
    if (stopped) return;
    let next: DesiredAppHosts;
    try {
      mintWarmKeys();
      const input = inputs();
      next = withGrace(desiredAppHosts(input), input.cap ?? APP_HOSTS_PER_SLUG);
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
  const refusedOpen = (key: string, lang: DoorLang): OpenResult | null => {
    const err = d.keeper.refusal(key);
    return err === 'edge_full' || err === 'rate_limited'
      ? { ok: false, status: 409, code: 'edge_full', message: APP_OPEN_WORDS[lang].edgeFull }
      : null;
  };

  /** The lease is not coming up by itself soon: it failed and sits in the keeper's retry wait. */
  const leaseDown = (): boolean => {
    const st = d.keeper.state();
    return st.phase === 'retrying' || (st.phase === 'off' && st.lastError !== null);
  };

  const openForPhone = async (appHash: string, deviceId: string, lang: DoorLang = 'en'): Promise<OpenResult> => {
    let rec = byHash.get(appHash);
    if (!rec) { inputs(); rec = byHash.get(appHash); }
    // An App being removed is not opened (its host record would be written back for good).
    if (!rec || !exposedOf(rec) || retiring(appHash)) return { ok: false, status: 404, code: 'not_found', message: 'No such app on the projects this phone reaches.' };
    if (!d.keeper.available()) return { ok: false, status: 409, code: 'no_fixed_address', message: APP_OPEN_WORDS[lang].noFixedAddress };
    // Opening it IS the owner's start (apps-server-off): a Stop he gave on the Mac is cleared and the
    // backend starts now, so the page answers once the host is live, never "stopped, start it there".
    if (d.ownerOpen) {
      try { rec = d.ownerOpen(rec); } catch (e) { d.log(`[app-hosts] the owner's open of ${rec.slug} could not start it: ${(e as Error).message}`); }
    }
    if (rec.stoppedByOwner) return { ok: false, status: 409, code: 'app_stopped', message: APP_OPEN_WORDS[lang].appStopped };
    const input = inputs();
    if (hostCapReached(input, appHash)) return { ok: false, status: 409, code: 'host_cap', message: APP_OPEN_WORDS[lang].hostCap(input.cap ?? APP_HOSTS_PER_SLUG) };
    const key = d.store.ensureKey(appHash);
    // The newest ticket puts this App first among the owner's Apps (C2), then the host comes up.
    const ticket = d.store.mintOwnerOpen(key, deviceId);
    // The lease already failed with this App in the set and waits for its own retry: no wait here
    // brings the host up (an equal set makes no edge call), so the phone hears why at once instead
    // of "try again" after 5 s, again and again (telefon-akici 11). A key new to the set still tries.
    // A refusal of this key (the App pool is full) is the truer reason and always wins (D11).
    if (d.keeper.state().phase === 'retrying' && last.keys.includes(key)) return refusedOpen(key, lang) ?? addressDown(lang);
    // The live edge has no App hosts (7 Dec: a pre-App-hosts build): no wait brings this host up,
    // so the phone hears why at once instead of 40 s of "Açılıyor" and "try again". The edge is
    // asked again first, so the tap after a redeploy opens the App.
    if (d.keeper.appHostsMissing() && !(await d.keeper.recheckAppHosts()) && d.keeper.appHostsMissing()) return edgeOutdated(lang);
    const host = await waitLive(appHash, OPEN_WAIT_MS);
    if (!host) {
      const refused = refusedOpen(key, lang);
      if (refused) return refused;
      if (d.keeper.appHostsMissing()) return edgeOutdated(lang);
      if (leaseDown()) return addressDown(lang);
      // Still starting (a cold lease: edge call, cloudflared, its probe): the phone asks again.
      // Its step rides along, so the phone shows where the open stands instead of a bare wait.
      return { ok: false, status: 503, code: 'host_not_ready', message: APP_OPEN_WORDS[lang].notReady, step: liveHostOf(appHash) ? 'reach' : 'address' };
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
    appRemoved(appHash) {
      retired.set(appHash, d.now());
      const key = keyOf(appHash);
      if (key) lastWanted.delete(key);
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
