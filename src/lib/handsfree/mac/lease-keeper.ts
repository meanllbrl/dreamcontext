/**
 * The lease keeper (C2): ONE dreamcontext.app lease, ONE cloudflared and ONE TunnelSupervisor per
 * Mac, owned here and nowhere else. The lease is wanted iff the `handsfree` reason is held or the
 * App host set is not empty (D4); the edge's records always equal `{base iff handsfree} ∪ apps`.
 *
 *   want('handsfree')   base record + the phone rule in the ingress (one cloudflared restart)
 *   drop('handsfree')   Return: the phone rule goes (the base answers 503 while the standby holds
 *                       it, else the record goes, bounded, the 5 s AC); the tunnel and every App
 *                       host stay; with nothing left it is today's full dropLease
 *   setStandby(on)      the wake standby runs: the base record is held with a 503 rule, so a
 *                       phone's wake only restarts cloudflared (~5 s) instead of waiting for a
 *                       fresh record to route at Cloudflare (measured 66 s, 7 Dec; 150-200 s on
 *                       the phone)
 *   setAppHosts(keys)   PUT /v1/lease/hosts; never a restart (the wildcard rule routes them all);
 *                       an equal set does nothing at all (no edge call)
 *
 * Crash record, one owner per fact: `keeper.json {serverPid, pid, leaseId}` (0600, Mac store)
 * names the fixed tunnel's cloudflared; `state.json`'s `tunnelPid` is the hands-free quick
 * fallback's only (session.ts). {@link LeaseKeeper.recoverOnBoot} ends what `keeper.json` names.
 *
 * Every state change runs through one serial queue, so a Return racing a share open never
 * interleaves two edge calls or two restarts.
 */
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { MAC_PROBE_HEADER } from './contract.js';
import { appHostname, EdgeError, type EdgeClient, type Routing } from './edge-client.js';
import { APP_KEY_RE, APP_KEYS_MAX, LIMITS } from './edge-contract.js';
import { macStoreDir, readEdgeRecord, readIdentity, readStoreJson, removeStoreFile, writeStoreJson, type EdgeRecord, type MacIdentity } from './identity.js';
import {
  acquireLease, dropLease, DROP_LEASE_TIMEOUT_MS, EdgeLacksAppHosts, leaseTunnelOf, readLeaseRecord, removeLeaseFiles, updateLeaseFiles, withRouted,
  type LeaseIngress, type LeaseRecord, type LeaseTunnel,
} from './lease.js';
import * as tunnel from './tunnel.js';
import { lastPhoneRequestAt } from '../../phone-request-log.js';

/** The keeper's crash record in the Mac store. */
export const KEEPER_FILE = 'keeper.json';
/** A lease run must reach its probe target within this (D9 `lease_unreachable`). A fresh record
 *  can take over a minute to route at Cloudflare (go-live saw 90 s); at 30 s the start fell back
 *  to a random quick address while the permanent one was still coming up (7 Dec). */
export const KEEPER_PROBE_BUDGET_MS = 90_000;
/** A phone request this recent proves the tunnel reaches this Mac from outside: a probe miss then
 *  keeps the run up (owner 2026-12-13: a tunnel the phone used minutes ago is never closed over
 *  the Mac's own failed probe). The run is probed again after this long, and ends only when that
 *  probe misses too and no phone request came in meanwhile. */
export const KEEPER_OUTSIDE_PROOF_MS = 5 * 60_000;
/** D13: a wanted lease that could not come up is tried again after this, doubling up to the max. */
export const KEEPER_RETRY_MS = 60_000;
export const KEEPER_RETRY_MAX_MS = 15 * 60_000;
/** While the edge lacks App hosts and some are wanted, its health is asked this often: a redeployed
 *  edge then brings the fixed App links up with no restart of the Mac app. */
export const KEEPER_EDGE_RECHECK_MS = 15 * 60_000;
/** An on-demand recheck (a phone tap) asks the edge at most this often. */
export const KEEPER_EDGE_RECHECK_MIN_MS = 10_000;
/** Zero-record routing (plan app-adres-sicaklik D6): while a lease is up the keeper re-PUTs its set
 *  this often (an unchanged set costs the edge nothing), so a key the edge stops routing gets its
 *  record back, and an edge that starts routing is noticed. */
export const KEEPER_ROUTE_REFRESH_MS = 15 * 60_000;

/** The edge's answer to "does this lease still stand" is waited for at most this long. */
const LEASE_ASK_TIMEOUT_MS = 6000;

export type KeeperReason = 'handsfree' | 'slack';
export type KeeperPhase = 'off' | 'starting' | 'up' | 'retrying';

export interface KeeperRecord { serverPid: number; pid: number | null; leaseId: string }

export interface KeeperState {
  phase: KeeperPhase;
  /** This Mac has a dreamcontext.app address the keeper can lease (registered, no own domain). */
  available: boolean;
  reasons: { handsfree: boolean; apps: string[] };
  leaseId: string | null;
  /** Every hostname live now (empty unless `up`). */
  hosts: string[];
  /** The last failure's code (an edge code, or `lease_unreachable` / `tunnel_failed`). */
  lastError: string | null;
  /** App keys the edge's App pool refused (`edge_full`, or the per-net ceiling's `rate_limited`),
   *  wanted and not live; survives a partly successful reconcile. Empty when none. */
  refused: Record<string, 'edge_full' | 'rate_limited'>;
  /** App hosts are wanted but the edge is a build without them: no App host comes up until it is
   *  redeployed (the keeper rechecks its health and asks again by itself). */
  appHostsMissing: boolean;
}

/** An App-pool refusal (D11): `edge_full` or `rate_limited` naming the `apps` pool. */
const appPoolRefusal = (e: unknown): 'edge_full' | 'rate_limited' | null =>
  e instanceof EdgeError && e.pool === 'apps' && (e.code === 'edge_full' || e.code === 'rate_limited') ? e.code : null;

/** The App host listener as the keeper needs it (lane C builds it, index.ts hands it over). */
export interface AppListenerLink {
  port: number;
  /** The header `/__share/probe` answers the nonce in; defaults to {@link MAC_PROBE_HEADER}. */
  probeHeader?: string;
  /** The keeper's probe nonce for `/__share/probe` (null = answer none). */
  setProbeNonce(nonce: string | null): void;
}

/**
 * Where a wanted Slack host's start stands (Settings › Slack shows it step by step): `address` =
 * the edge is asked for its DNS record, `tunnel` = cloudflared is (re)started with its rule,
 * `check` = the keeper probes that the tunnel reaches this Mac.
 */
export type SlackHostStep = 'address' | 'tunnel' | 'check';

/** A Slack host start's failure in words the page can name (never the raw message). */
export type SlackHostError = 'no_room' | 'edge_unreachable' | 'rate_limited' | 'edge_full' | 'lease_unreachable' | 'tunnel_failed' | 'other';

export interface SlackHostState {
  host: string | null;
  up: boolean;
  /** The edge refused the key, or is a build without App hosts. */
  refused: boolean;
  step: SlackHostStep | null;
  /** When this start began (ms; the want, or the last Try again). Null when not wanted. */
  since: number | null;
  /** The last failure while the host was wanted and not live; null while none (or up). */
  error: SlackHostError | null;
}

/**
 * The App keys a lease asks for once the Slack host takes its place. The edge holds at most
 * `cap` App-shaped hosts per Mac and the Slack host is one of them, so it never waits behind the
 * Apps: warm keys (kept live only ahead of need, `optional`) give way, the last in cut order first.
 * Keys asked for their own sake (a share, a widget, an App the owner opened) never do; only when
 * they alone fill the cap is there no room (`noRoom`), which the Slack page then says.
 */
export function fitSlackHost(apps: readonly string[], slackKey: string, optional: ReadonlySet<string>, cap: number = LIMITS.appHostsPerSlug): { apps: string[]; noRoom: boolean } {
  const out = apps.filter((k) => k !== slackKey);
  while (out.length >= cap) {
    let i = out.length - 1;
    while (i >= 0 && !optional.has(out[i])) i--;
    if (i < 0) break;
    out.splice(i, 1);
  }
  if (out.length >= cap) return { apps: out.slice(0, cap), noRoom: true };
  return { apps: [...out, slackKey], noRoom: false };
}

const slackErrorOf = (e: unknown): SlackHostError => {
  if (e instanceof EdgeError) {
    if (e.code === 'edge_unreachable' || e.code === 'rate_limited' || e.code === 'edge_full') return e.code;
    return 'other';
  }
  const m = (e as Error)?.message ?? String(e);
  if (m === 'lease_unreachable') return 'lease_unreachable';
  if (m.startsWith('tunnel_failed') || m.startsWith('cloudflared')) return 'tunnel_failed';
  return 'other';
};

/** The Slack ingress as the keeper needs it (slack-uye-botlari C3 H1). */
export interface SlackHostLink {
  /** The Slack host's own key (`config.json` hostKey, App key shape). */
  key: string;
  /** The ingress port; null = not listening (the rule answers 503). */
  port: number | null;
  /** The keeper's probe nonce for `/slack/probe` (null = answer none). */
  setProbeNonce(nonce: string | null): void;
}

export interface KeeperEvents {
  /** The tunnel is up (`restarted` = cloudflared restarted inside a live lease). */
  up: { url: string; hosts: string[]; restarted: boolean };
  /** A lease that was up ended: `not_wanted`, `shutdown`, `address`, or a give-up reason. */
  down: { reason: string };
  hostsChanged: { hosts: string[] };
  reasonsChanged: { handsfree: boolean; apps: string[] };
}

export type SupervisorLike = Pick<tunnel.TunnelSupervisor, 'start' | 'stop' | 'pid' | 'url'>;

export interface LeaseKeeperDeps {
  home?: string;
  serverPid?: number;
  client: () => EdgeClient;
  ensureBinary?: () => Promise<string>;
  makeSupervisor?: (o: tunnel.SupervisorOptions, e: tunnel.SupervisorEvents) => SupervisorLike;
  /**
   * This server is the app's own (default yes). The edge keeps ONE lease per Mac and a new one
   * deletes the last, so a second server of the same Mac (an agent's `dreamcontext dashboard`) that
   * leased too took the running app's address down (26 Dec, four times). False = this keeper asks
   * the edge for nothing and leaves the store's files alone.
   */
  mayHold?: () => boolean;
  /** Asked when cloudflared says the tunnel is gone; defaults to {@link tunnel.askAddress}. */
  askAddress?: (target: tunnel.ProbeTarget) => Promise<tunnel.AddressAnswer>;
  /** The reachability probe (C2): true once `target` answers its nonce. */
  probe?: (target: tunnel.ProbeTarget) => Promise<boolean>;
  /** When the phone last reached this Mac through the tunnel for `host` (ms, null = never); defaults
   *  to the phone listener's own record ({@link lastPhoneRequestAt}). */
  lastOutsideRequestAt?: (host: string) => number | null;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  commandOf?: (pid: number) => string;
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  /** First retry delay (tests); doubles up to {@link KEEPER_RETRY_MAX_MS}. */
  retryMs?: number;
}

const defaultAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const defaultCommandOf = (pid: number): string => {
  try { return execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
};

const codeOf = (e: unknown): string => (e instanceof EdgeError ? e.code : (e as Error)?.message ?? String(e));
const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

export function readKeeperRecord(home: string): KeeperRecord | null {
  const r = readStoreJson<Partial<KeeperRecord>>(home, KEEPER_FILE);
  if (!r || !Number.isInteger(r.serverPid) || typeof r.leaseId !== 'string' || !(r.pid === null || Number.isInteger(r.pid))) return null;
  return { serverPid: r.serverPid as number, pid: r.pid as number | null, leaseId: r.leaseId };
}

/** The server pid of a hands-free state another process may still own (a legacy lease.json). */
function statePidOf(home: string): number | null {
  try {
    const s = JSON.parse(readFileSync(join(macStoreDir(home), 'state.json'), 'utf8')) as { on?: unknown; serverPid?: unknown };
    return s.on === true && Number.isInteger(s.serverPid) ? s.serverPid as number : null;
  } catch { return null; }
}

/** What a boot recovery did: the cloudflared pids it ended (so nobody ends them twice). */
export interface KeeperRecovery { recovered: boolean; killedPids: number[] }

export class LeaseKeeper {
  private readonly home: string;
  private readonly serverPid: number;
  private hf: { phonePort: number; probeNonce: string | null } | null = null;
  /** The Slack host (slack-uye-botlari C3 H1): its App-shaped key and its ingress (port null = 503). */
  private slack: SlackHostLink | null = null;
  private slackNonce: string | null = null;
  /** When the current Slack host start began (the want, or the last Try again); 0 = not wanted. */
  private slackSince = 0;
  /** The last failure of a pass that wanted the Slack host while it was not live. */
  private slackError: unknown = null;
  /** The keeper is probing its run now (the Slack page's `check` step). */
  private probing = false;
  /** A supervisor is being started, inside the queue. */
  private starting = false;
  /** The last direct ask of {@link leaseStands}; it never rejects. */
  private asking: Promise<void> | null = null;
  /** The Slack host that answered its own probe through this lease's tunnel (null = not yet). */
  private slackProven: string | null = null;
  private slackProofTimer: NodeJS.Timeout | null = null;
  private slackProving = false;
  private slackProofMs = KEEPER_RETRY_MS;
  /** The host was live at the page's last look: a drop starts a fresh start clock (never "slow" at once). */
  private slackWasUp = false;
  /** The wake standby runs: the base record is held with hands-free off (see setStandby). */
  private standby = false;
  private apps: string[] = [];
  /** App keys kept live only ahead of need (`warm`): the first to give way when the App pool refuses. */
  private optional = new Set<string>();
  /** Warm keys left out after an App pool refusal, no more than the refused growth needed; asked
   *  again when the key set changes. */
  private shed = new Set<string>();
  private listener: AppListenerLink | null = null;
  private appNonce: string | null = null;
  private lease: LeaseRecord | null = null;
  private ingress: LeaseIngress | null = null;
  private sup: SupervisorLike | null = null;
  private bin: string | null = null;
  private runUrl: string | null = null;
  /** When this run's cloudflared was started: only a phone request after it proves THIS run. */
  private runStartedAt = 0;
  private baseLive = false;
  private phase: KeeperPhase = 'off';
  private lastError: unknown = null;
  private baseError: unknown = null;
  /** App key -> the App pool's refusal; the one place the share layer learns a key was refused. */
  private readonly refused = new Map<string, 'edge_full' | 'rate_limited'>();
  private queue: Promise<void> = Promise.resolve();
  private retryTimer: NodeJS.Timeout | null = null;
  private backoffMs: number;
  private paused = false;
  private closed = false;
  /** The edge granted a lease without `hosts` (built before App hosts): App hosts are not asked
   *  for again until a grant carries `hosts` or the address changes. Asking anyway spends a lease
   *  of the daily budget on every retry and costs nothing but that. */
  private edgeLacksAppHosts = false;
  /** The live lease came from such an edge: it has no `PUT /v1/lease/hosts` either. */
  private leaseFromLegacyEdge = false;
  /** Zero-record routing (C3): the edge routes App hosts with no record (null = not asked yet).
   *  Only then are more than `appHostsPerSlug` keys asked for. */
  private edgeRoutes: boolean | null = null;
  /** The last answer's validated `allowance`: null = the answer had none (cap 10), undefined = no
   *  answer since routing was learned from health (every wanted key is asked; the edge cuts). */
  private allowance: number | null | undefined = undefined;
  private refreshTimer: NodeJS.Timeout | null = null;
  private recheckTimer: NodeJS.Timeout | null = null;
  /** A run kept up on the phone's proof after a probe miss is probed again on this timer. */
  private proofTimer: NodeJS.Timeout | null = null;
  private lastRecheck = 0;
  private recovery: Promise<KeeperRecovery> | null = null;
  private readonly subs: { [K in keyof KeeperEvents]: Set<(e: KeeperEvents[K]) => void> } = {
    up: new Set(), down: new Set(), hostsChanged: new Set(), reasonsChanged: new Set(),
  };

  constructor(private readonly d: LeaseKeeperDeps) {
    this.home = d.home ?? homedir();
    this.serverPid = d.serverPid ?? process.pid;
    this.backoffMs = d.retryMs ?? KEEPER_RETRY_MS;
    this.slackProofMs = d.retryMs ?? KEEPER_RETRY_MS;
  }

  // ─── Events ──────────────────────────────────────────────────────────────────

  on<K extends keyof KeeperEvents>(event: K, fn: (e: KeeperEvents[K]) => void): () => void {
    this.subs[event].add(fn);
    return () => { this.subs[event].delete(fn); };
  }

  private emit<K extends keyof KeeperEvents>(event: K, e: KeeperEvents[K]): void {
    // One line per lease change (never the reason bookkeeping): the server log says when a host came and went.
    if (event === 'down') console.warn(`[lease-keeper] down (${(e as KeeperEvents['down']).reason})`);
    else if (event === 'up' || event === 'hostsChanged') console.warn(`[lease-keeper] ${event}: ${(e as KeeperEvents['hostsChanged']).hosts.length} host(s)`);
    for (const fn of [...this.subs[event]]) {
      try { fn(e); } catch (err) { console.warn(`[lease-keeper] a ${event} listener failed: ${(err as Error)?.message ?? String(err)}`); }
    }
  }

  private emitReasons(): void { this.emit('reasonsChanged', { handsfree: !!this.hf, apps: [...this.apps] }); }

  // ─── The API ─────────────────────────────────────────────────────────────────

  /**
   * Hold the `handsfree` reason: the base record live and routed to `phonePort`, probed with the
   * phone listener's `probeNonce` (null = not probed). Resolves with the run's URL; rejects (an
   * {@link EdgeError}, or `lease_unreachable`) when the base could not come up. The caller then
   * drops the reason and falls back to quick (sabit-link D9); App hosts are never affected.
   */
  async want(reason: KeeperReason, o: { phonePort: number; probeNonce?: string | null }): Promise<string> {
    if (reason !== 'handsfree') throw new TypeError(`unknown keeper reason: ${String(reason)}`);
    if (this.closed) throw new Error('lease keeper is shut down');
    if (!Number.isInteger(o.phonePort) || o.phonePort <= 0 || o.phonePort > 65535) throw new RangeError('invalid phone port');
    if (!this.mayHold()) throw new Error('not_the_app_server');
    const had = !!this.hf;
    this.hf = { phonePort: o.phonePort, probeNonce: o.probeNonce ?? null };
    this.baseError = null;
    if (!had) this.emitReasons();
    await this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
    if (this.baseLive && this.runUrl && this.phase === 'up') return this.runUrl;
    throw this.baseError ?? this.lastError ?? new Error('lease_unreachable');
  }

  /**
   * The wake standby (session.syncStandby): while on, the base record stays live with a 503 rule,
   * so a wake creates no DNS record. Off drops it unless hands-free holds it. An equal value does
   * nothing.
   */
  async setStandby(on: boolean): Promise<void> {
    if (this.closed || this.standby === on) return;
    this.standby = on;
    // The boot recovery runs first (memoized): a lease opened before it would overwrite the dead
    // server's keeper record and leave its cloudflared behind.
    if (on) { try { await this.recoverOnBoot(); } catch { /* its own log */ } }
    await this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
  }

  /** Let go of `handsfree` (Return). Resolves once the base record is gone at the edge (bounded by
   *  {@link DROP_LEASE_TIMEOUT_MS}) or, with no App host left, once the whole lease ended. */
  async drop(reason: KeeperReason): Promise<void> {
    if (reason !== 'handsfree' || !this.hf) return;
    this.hf = null;
    this.baseLive = false;
    this.baseError = null;
    this.emitReasons();
    await this.enqueue(() => this.reconcileEdge());
    void this.enqueue(() => this.applyIngress());
  }

  /**
   * The App keys whose hosts should be live (only `src/server/index.ts` calls this, with
   * `desiredAppHosts()`). An equal set (any order) does nothing: no edge call, no event.
   * Resolves once the edge holds the new set (or the attempt failed and a retry is scheduled).
   */
  async setAppHosts(keys: readonly string[], optional: readonly string[] = []): Promise<void> {
    const next = [...new Set(keys)];
    if (!next.every((k) => typeof k === 'string' && APP_KEY_RE.test(k))) throw new TypeError('setAppHosts: bad App key');
    // The cut to liveCap() is desired()'s: the cap can fall between the caller's read and this call.
    if (next.length > APP_KEYS_MAX) throw new RangeError(`setAppHosts: at most ${APP_KEYS_MAX} App keys`);
    const opt = new Set(optional.filter((k) => next.includes(k)));
    const optChanged = opt.size !== this.optional.size || [...opt].some((k) => !this.optional.has(k));
    if (optChanged) {
      // A key that is now asked for its own sake was maybe refused or shed only as a warm one: ask again.
      for (const k of this.optional) if (!opt.has(k)) { this.refused.delete(k); this.shed.delete(k); }
      this.optional = opt;
    }
    if (sameSet(next, this.apps) && !optChanged) return;
    if (!sameSet(next, this.apps)) this.shed.clear();
    this.apps = next;
    this.emitReasons();
    if (this.closed) return;
    await this.enqueue(() => this.reconcileEdge());
    void this.enqueue(() => this.applyIngress());
  }

  /** The App host listener (null = gone). App hosts are leased only while it is known: the
   *  wildcard rule has nowhere to point without it. A new port restarts cloudflared once. */
  async setAppListener(l: AppListenerLink | null): Promise<void> {
    if (l === this.listener) return;
    this.listener?.setProbeNonce(null);
    this.listener = l;
    this.appNonce = l ? randomBytes(16).toString('hex') : null;
    l?.setProbeNonce(this.appNonce);
    if (this.closed) return;
    await this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
  }

  /**
   * The Slack host wanted (from the moment the configuration token is saved until Disconnect) or
   * let go (null). It needs no phone port and no App listener, is never shed, and its rule goes
   * only to the Slack ingress (503 while `port` is null).
   */
  async setSlack(s: SlackHostLink | null): Promise<void> {
    if (s && !APP_KEY_RE.test(s.key)) throw new TypeError('setSlack: bad key');
    if (s && s.port !== null && (!Number.isInteger(s.port) || s.port <= 0 || s.port > 65535)) throw new RangeError('setSlack: bad port');
    const same = (!s && !this.slack) || (!!s && !!this.slack && s.key === this.slack.key && s.port === this.slack.port);
    if (same) return;
    this.slack?.setProbeNonce(null);
    if (this.slack && (!s || s.key !== this.slack.key)) this.refused.delete(this.slack.key);
    if (!s || !this.slack || s.key !== this.slack.key) { this.slackSince = s ? (this.d.now ?? Date.now)() : 0; this.slackError = null; this.slackProven = null; }
    this.slack = s;
    this.slackNonce = s ? randomBytes(16).toString('hex') : null;
    s?.setProbeNonce(this.slackNonce);
    if (this.closed) return;
    await this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
  }

  /**
   * The Slack host as a page shows it: its name, whether it is live, whether the edge refused it,
   * the step its start is on, when that start began and its last failure (so the page never says
   * "starting" without saying how far, and names a failure instead of waiting forever).
   */
  slackHost(): SlackHostState {
    if (!this.slack) return { host: null, up: false, refused: false, step: null, since: null, error: null };
    const edge = readEdgeRecord(this.home);
    const host = edge ? appHostname(edge.slug, this.slack.key) : null;
    // Live = granted at the edge AND answered its own probe through this tunnel (see proveSlack).
    const up = !!host && this.hosts().includes(host) && this.slackProven === host;
    const refused = this.refused.has(this.slack.key) || this.edgeLacksAppHosts;
    const routed = !!host && !!this.lease && this.lease.hosts.includes(host);
    if (this.slackWasUp && !up) { this.slackSince = (this.d.now ?? Date.now)(); this.slackError = null; }
    this.slackWasUp = up;
    const step: SlackHostStep | null = up ? null : !routed ? 'address' : this.probing || this.slackProving ? 'check' : 'tunnel';
    const noRoom = !up && !this.edgeLacksAppHosts && fitSlackHost(this.wantedApps(), this.slack.key, this.optional, this.liveCap()).noRoom;
    const error: SlackHostError | null = up ? null : noRoom ? 'no_room' : this.slackError ? slackErrorOf(this.slackError) : null;
    return { host, up, refused, step, since: this.slackSince || null, error };
  }

  /**
   * Try again (the Slack page's button): a fresh start now, its clock and failure reset, no
   * backoff wait. An edge once found without App hosts is asked again first.
   */
  async retrySlack(): Promise<void> {
    if (!this.slack || this.closed) return;
    this.slackSince = (this.d.now ?? Date.now)();
    this.slackError = null;
    this.slackProven = null;
    this.slackProofMs = this.d.retryMs ?? KEEPER_RETRY_MS;
    if (this.slackProofTimer) clearTimeout(this.slackProofTimer);
    this.slackProofTimer = null;
    this.refused.delete(this.slack.key);
    this.clearRetry();
    this.backoffMs = this.d.retryMs ?? KEEPER_RETRY_MS;
    if (this.paused) return;
    if (this.edgeLacksAppHosts) { await this.recheckAppHosts({ force: true }); return; }
    await this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
  }

  private slackIngress(): { host: string; port: number | null } | null {
    if (!this.slack) return null;
    const edge = readEdgeRecord(this.home);
    return edge ? { host: appHostname(edge.slug, this.slack.key), port: this.slack.port } : null;
  }

  /**
   * How many App addresses this Mac may hold live (C4, the ONE cap of every site): the edge's last
   * validated `allowance` while it routes App hosts with no record; otherwise `appHostsPerSlug`.
   */
  liveCap(): number {
    if (this.edgeRoutes !== true || this.allowance === null) return LIMITS.appHostsPerSlug;
    return this.allowance === undefined ? APP_KEYS_MAX : this.allowance;
  }

  /** Every hostname live now (base included while hands-free holds it); empty unless up. */
  hosts(): string[] { return this.phase === 'up' && this.lease ? [...this.lease.hosts] : []; }

  /**
   * Every hostname this Mac's lease routes to its listeners now, including while the lease is
   * still `starting` (its own probe in flight). The listeners' Host gate (G-HOST) reads THIS, never
   * {@link hosts}: a gate that only knows `up` hosts refuses the very probe that makes them `up`.
   * "Is this host live for the share layer" stays {@link hosts} / {@link appHost}.
   */
  routedHosts(): string[] { return this.lease ? [...this.lease.hosts] : []; }

  /** The live hostname of App `key`, or null when its host is not live now. */
  appHost(key: string): string | null {
    const edge = readEdgeRecord(this.home);
    if (!edge || !APP_KEY_RE.test(key)) return null;
    const h = appHostname(edge.slug, key);
    return this.hosts().includes(h) ? h : null;
  }

  /** This Mac can hold App hosts: registered on dreamcontext.app, no own domain (D13). */
  available(): boolean { return !!this.address(); }

  state(): KeeperState {
    return {
      phase: this.phase,
      available: this.available(),
      reasons: { handsfree: !!this.hf, apps: [...this.apps] },
      leaseId: this.lease?.leaseId ?? null,
      hosts: this.hosts(),
      lastError: this.lastError ? codeOf(this.lastError) : null,
      // The Slack host is never shown as a shared App's refusal.
      refused: Object.fromEntries([...this.refused].filter(([k]) => k !== this.slack?.key)),
      appHostsMissing: this.appHostsMissing(),
    };
  }

  /** The edge answered as a build without App hosts (known once any App host was asked for). */
  edgeWithoutAppHosts(): boolean { return this.edgeLacksAppHosts; }

  /** App hosts are wanted (with their listener) and the edge is a build without them. */
  appHostsMissing(): boolean { return this.edgeLacksAppHosts && this.apps.length > 0 && !!this.listener; }

  /**
   * Ask the edge again whether it serves App hosts (its health's `hosts: true`). When it does now
   * (the owner redeployed it), forget the old answer and reconcile: the App hosts come up on this
   * lease, or on a new one, with no restart. Resolves true when App hosts are supported. At most
   * one edge call per {@link KEEPER_EDGE_RECHECK_MIN_MS} unless `force`.
   */
  async recheckAppHosts(o: { force?: boolean } = {}): Promise<boolean> {
    if (!this.edgeLacksAppHosts) return true;
    if (this.closed || this.paused) return false;
    const now = Date.now();
    if (!o.force && now - this.lastRecheck < KEEPER_EDGE_RECHECK_MIN_MS) return false;
    this.lastRecheck = now;
    let serves = false;
    try { serves = await this.d.client().servesAppHosts(); } catch { serves = false; }
    if (!serves || !this.edgeLacksAppHosts || this.closed) return !this.edgeLacksAppHosts;
    console.warn('[lease-keeper] the edge serves App hosts now: asking for them again');
    this.edgeLacksAppHosts = false;
    // `0002_lease_hosts` gave the live lease its base row, so `PUT /v1/lease/hosts` reaches it.
    this.leaseFromLegacyEdge = false;
    await this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
    return true;
  }

  /** Why the edge refused App `key`'s host (D11), or null when it was not refused. */
  refusal(key: string): 'edge_full' | 'rate_limited' | null { return this.refused.get(key) ?? null; }

  /**
   * Boot recovery, at most once per process (C2): `keeper.json` → end that cloudflared (only if
   * it is still OUR pinned binary) and drop its lease, whether or not hands-free was on. A
   * `keeper.json` of a server that still runs is left alone. A legacy `lease.json` with no
   * `keeper.json` (written before the keeper) is dropped the same way.
   */
  recoverOnBoot(): Promise<KeeperRecovery> {
    if (!this.recovery) {
      this.recovery = new Promise<KeeperRecovery>((resolveRec, reject) => {
        void this.enqueue(async () => { try { resolveRec(await this.recover()); } catch (e) { reject(e); } });
      });
    }
    return this.recovery;
  }

  /** "Adresi bırak" is about to run: end the lease and hold everything until {@link addressChanged}. */
  async suspend(): Promise<void> {
    this.paused = true;
    this.clearRetry();
    this.syncRecheck();
    await this.enqueue(() => this.endLease('address'));
  }

  /** The address changed (registered, released, own domain set up or removed): decide again. */
  async addressChanged(): Promise<void> {
    this.paused = false;
    this.edgeLacksAppHosts = false;
    this.edgeRoutes = null;
    this.allowance = undefined;
    if (this.closed) return;
    await this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
  }

  /** Server shutdown: the lease drops (App hosts go dark, the off page shows); nothing restarts it. */
  async shutdown(): Promise<void> {
    this.closed = true;
    this.clearRetry();
    this.syncRecheck();
    await this.enqueue(() => this.endLease('shutdown'));
  }

  // ─── Internals ───────────────────────────────────────────────────────────────

  private enqueue(op: () => Promise<void>): Promise<void> {
    // A direct ask still on its way must not land after a newer host set (see leaseStands).
    const run = this.queue.then(() => (this.asking ? this.asking.then(op) : op()));
    this.queue = run.catch((err: unknown) => { console.warn(`[lease-keeper] ${codeOf(err)}`); });
    return run;
  }

  private mayHold(): boolean { return this.d.mayHold?.() ?? true; }

  private address(): { identity: MacIdentity; edge: EdgeRecord } | null {
    const identity = readIdentity(this.home);
    const edge = identity ? readEdgeRecord(this.home) : null;
    if (!identity || !edge || tunnel.readFixedRecord(macStoreDir(this.home))) return null;
    return { identity, edge };
  }

  /** What should be live: App hosts only while their listener is known and the edge has them. */
  private desired(): { base: boolean; apps: string[] } {
    let apps = this.wantedApps();
    // The Slack host needs no App listener and is never shed (its own exact rule routes it). It
    // takes its place among the edge's App-shaped hosts first: appended to an already full set it
    // made every lease call fail before it left this Mac (owner 2026-12-13, an hour on "Starting").
    const cap = this.liveCap();
    if (this.slack && !this.edgeLacksAppHosts) apps = fitSlackHost(apps, this.slack.key, this.optional, cap).apps;
    else apps = apps.slice(0, cap);
    // Routed App hosts reach this Mac through the base record's tunnel: it lives while any App does (D2).
    return { base: !!this.hf || this.standby || (this.edgeRoutes === true && apps.length > 0), apps };
  }

  /** The App keys that would be live without the Slack host (listener known, edge has them, not shed). */
  private wantedApps(): string[] {
    return this.listener && !this.edgeLacksAppHosts ? this.apps.filter((k) => !this.shed.has(k)) : [];
  }

  private desiredIngress(hosts: readonly string[], baseHostname: string): LeaseIngress {
    const baseHere = hosts.includes(baseHostname);
    return { phonePort: this.hf && baseHere ? this.hf.phonePort : null, appPort: this.listener?.port ?? null, baseOff: !this.hf && baseHere, slack: this.slackIngress() };
  }

  /** The edge half: open, reconcile or end the lease. Never throws: a failure is recorded, and a
   *  retry is scheduled while App hosts are wanted. */
  private async reconcileEdge(): Promise<void> {
    if (this.closed || this.paused || !this.mayHold()) return;
    let addr = this.address();
    // The capability gate (D5): asked once, the first time an App or the Slack host is wanted, so
    // the lease asks for the base and its routed keys from the start.
    if (addr && this.edgeRoutes === null && (this.wantedApps().length > 0 || this.slack)) {
      try { this.edgeRoutes = await this.d.client().routesAppHosts(); } catch { this.edgeRoutes = false; }
      if (this.closed || this.paused) return;
      addr = this.address();
    }
    const d = this.desired();
    try {
      if ((!d.base && d.apps.length === 0) || !addr) {
        this.clearRetry();
        await this.endLease('not_wanted');
        return;
      }
      if (!this.lease) await this.openLease(d, addr);
      else await this.reconcileHosts(d, addr);
      this.lastError = null;
    } catch (e) {
      if (e instanceof EdgeLacksAppHosts) this.edgeLacksAppHosts = true;
      this.lastError = e;
      if (d.base) this.baseError = this.baseError ?? e;
      console.warn(`[lease-keeper] the lease did not reach its hosts (${codeOf(e)})`);
    }
    // An edge without App hosts found in this pass: what is wanted now no longer counts them.
    this.afterReconcile(this.edgeLacksAppHosts ? this.desired() : d);
  }

  private afterReconcile(d: { base: boolean; apps: string[] }): void {
    this.syncRecheck();
    const live = this.lease && this.phase === 'up' ? this.lease.hosts : [];
    const edge = readEdgeRecord(this.home);
    // A refusal lasts while its key is wanted and not live.
    for (const k of [...this.refused.keys()]) {
      if (!d.apps.includes(k) || (edge && live.includes(appHostname(edge.slug, k)))) this.refused.delete(k);
    }
    // The Slack page names this pass's failure (none once a pass went through or the host is live).
    if (this.slack) this.slackError = edge && live.includes(appHostname(edge.slug, this.slack.key)) ? null : this.lastError;
    const liveApps = edge ? live.filter((h) => h !== edge.hostname) : [];
    const appsShort = d.apps.length > 0 && (!this.lease || !d.apps.every((k) => edge && live.includes(appHostname(edge.slug, k))));
    const stale = !!edge && ((live.includes(edge.hostname) && !d.base) || liveApps.some((h) => !d.apps.some((k) => appHostname(edge.slug, k) === h)));
    const standbyShort = this.standby && !this.hf && d.base && !!edge && !live.includes(edge.hostname);
    if (appsShort || stale || standbyShort) {
      if (!this.lease) this.phase = 'retrying';
      this.scheduleRetry(this.lastError instanceof EdgeError && this.lastError.retryAfter ? this.lastError.retryAfter * 1000 : undefined);
    } else {
      this.clearRetry();
      this.backoffMs = this.d.retryMs ?? KEEPER_RETRY_MS;
    }
  }

  /**
   * An App pool refusal met a request holding warm keys: shed no more of them than the refused growth
   * needs (the edge never refuses keeping or shrinking the App count). Warm keys not live yet go
   * first; then, only while the keys asked for their own sake would still grow the count past the
   * App hosts live now (`room`), the lowest-priority live warm keys, one for one. True when a key was
   * newly shed (the caller asks again), false when there is nothing left to give.
   */
  private shedOptional(e: unknown, d: { apps: string[] }, liveKeys: readonly string[], room: number): boolean {
    if (!(e instanceof EdgeError) || e.pool !== 'apps' || !appPoolRefusal(e)) return false;
    const required = d.apps.filter((k) => !this.optional.has(k));
    const warm = d.apps.filter((k) => this.optional.has(k)); // priority order: this.apps is in cut order
    const warmLive = warm.filter((k) => liveKeys.includes(k));
    const give = new Set(warm.filter((k) => !liveKeys.includes(k)));
    const over = required.length + warmLive.length - room;
    if (over > 0) for (const k of [...warmLive].reverse().slice(0, over)) give.add(k);
    const fresh = [...give].filter((k) => !this.shed.has(k));
    if (!fresh.length) return false;
    for (const k of fresh) this.shed.add(k);
    console.warn(`[lease-keeper] the App pool is short: ${fresh.length} warm App host(s) give way`);
    return true;
  }

  private async openLease(d: { base: boolean; apps: string[] }, addr: { identity: MacIdentity; edge: EdgeRecord }): Promise<void> {
    this.phase = 'starting';
    const client = this.d.client();
    const acquire = (base: boolean): Promise<LeaseTunnel> => acquireLease({
      home: this.home, client, identity: addr.identity, edge: addr.edge, want: { base, apps: d.apps },
      ingress: { phonePort: base && this.hf ? this.hf.phonePort : null, appPort: this.listener?.port ?? null, baseOff: base && !this.hf, slack: this.slackIngress() },
    });
    let lt: LeaseTunnel;
    try {
      lt = await acquire(d.base);
    } catch (e) {
      if (this.routingRefused(e, d)) {
        // An edge rolled back to a build without routing: ONE retry with the first 10 keys.
        this.phase = 'off';
        const nd = this.desired();
        if (nd.base || nd.apps.length) await this.openLease(nd, addr);
        return;
      }
      if (this.shedOptional(e, d, [], 0)) {
        this.phase = 'off';
        const nd = this.desired();
        if (nd.base || nd.apps.length) await this.openLease(nd, addr);
        return;
      }
      // The base pool is full: App hosts are leased without it (hands-free falls back to quick).
      const refusal = appPoolRefusal(e);
      if (refusal) for (const k of d.apps) this.refused.set(k, refusal);
      if (!(d.base && d.apps.length && e instanceof EdgeError && e.code === 'edge_full' && e.pool === 'base')) { this.phase = 'off'; throw e; }
      this.baseError = e;
      try { lt = await acquire(false); } catch (e2) {
        // Both pools full: the App refusal of the second try is the one the share layer reads.
        const refusal2 = appPoolRefusal(e2);
        if (refusal2) for (const k of d.apps) this.refused.set(k, refusal2);
        this.phase = 'off'; throw e2;
      }
    }
    const rec = readLeaseRecord(this.home);
    if (!rec) { this.phase = 'off'; throw new Error('lease files unreadable'); }
    this.leaseFromLegacyEdge = !!lt.edgeLacksAppHosts;
    if (lt.edgeLacksAppHosts) {
      if (d.apps.length) {
        this.edgeLacksAppHosts = true;
        console.warn('[lease-keeper] the edge has no App hosts yet: the lease holds the base record only');
      }
    } else if (this.edgeLacksAppHosts) {
      // The edge was updated: the App hosts are asked for again once this lease is up.
      this.edgeLacksAppHosts = false;
      void this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
    }
    this.noteRouting(lt.edgeLacksAppHosts ? undefined : lt.routing);
    this.noteGranted(this.edgeLacksAppHosts ? [] : d.apps, rec.hosts, addr.edge.slug);
    this.lease = rec;
    this.writeKeeper(null);
    try {
      try { this.bin = this.bin ?? await (this.d.ensureBinary ?? (() => tunnel.ensureCloudflared({ home: this.home })))(); }
      catch (e) { throw new tunnel.TunnelProgramError(e); }
      const ingress = this.desiredIngress(rec.hosts, rec.hostname);
      const url = await this.startSupervisor(lt, ingress);
      this.ingress = ingress;
      this.runUrl = url;
      if (!(await this.probeRun(rec))) throw new Error('lease_unreachable');
    } catch (e) {
      await this.endLease('tunnel_failed', { quiet: true });
      throw e;
    }
    this.phase = 'up';
    this.syncRefresh();
    this.emit('up', { url: this.runUrl!, hosts: [...rec.hosts], restarted: false });
    this.emit('hostsChanged', { hosts: [...rec.hosts] });
  }

  /** PUT the live lease's records to the desired set; `edge_full` keeps what fits. */
  private async reconcileHosts(d: { base: boolean; apps: string[] }, addr: { identity: MacIdentity; edge: EdgeRecord }, force = false): Promise<void> {
    const lease = this.lease!;
    if (this.leaseFromLegacyEdge && d.apps.length) {
      // No App hosts on that edge: asking would be a 404 that ends the live lease for nothing.
      this.edgeLacksAppHosts = true;
      d = { base: d.base, apps: [] };
      if (!d.base) { await this.endLease('not_wanted'); return; }
    }
    const wantHosts = [...(d.base ? [addr.edge.hostname] : []), ...d.apps.map((k) => appHostname(addr.edge.slug, k))];
    if (!force && sameSet(wantHosts, lease.hosts)) return;
    const client = this.d.client();
    const removingBase = lease.hosts.includes(addr.edge.hostname) && !d.base;
    let routing: Routing | undefined;
    const put = async (base: boolean, apps: string[]): Promise<string[]> => {
      const r = await client.putHosts(addr.identity, addr.edge.slug, lease.leaseId, { base, apps }, removingBase ? { timeoutMs: DROP_LEASE_TIMEOUT_MS } : {});
      // An older client double answered the bare host list.
      const ans = Array.isArray(r) ? { hosts: r as string[] } : r;
      routing = { ...(ans.routed ? { routed: ans.routed } : {}), ...(ans.allowance !== undefined ? { allowance: ans.allowance } : {}) };
      return withRouted(ans.hosts, addr.edge.slug, addr.edge.hostname, ans.routed);
    };
    let hosts: string[];
    try {
      hosts = await put(d.base, d.apps);
    } catch (e) {
      if (this.routingRefused(e, d)) {
        // An edge rolled back to a build without routing: ONE retry with the first 10 keys.
        await this.reconcileHosts(this.desired(), addr);
        return;
      }
      if (e instanceof EdgeError && e.code === 'not_found') {
        // The edge no longer knows this lease (reaped): a fresh one with the current set.
        console.warn(`[lease-keeper] ${new Date().toISOString()} the address service no longer knows this lease: a fresh one is asked`);
        await this.endLease('lease_gone', { quiet: true, noUnlease: true });
        await this.openLease(d, addr);
        return;
      }
      // A pool refusal (full, or the per-net App ceiling's 429) names its pool: keep what fits, no
      // new record in that pool, every removal still made (a Return's base removal included).
      const poolRefusal = e instanceof EdgeError && !!e.pool && (e.code === 'edge_full' || e.code === 'rate_limited');
      if (!poolRefusal) throw e;
      // Warm keys give way first: the keys asked for their own sake are asked again without them.
      const liveKeys = d.apps.filter((k) => lease.hosts.includes(appHostname(addr.edge.slug, k)));
      const room = lease.hosts.filter((h) => h !== addr.edge.hostname).length;
      if (this.shedOptional(e, d, liveKeys, room)) {
        const nd = this.desired();
        // `{base: false, apps: []}` is a 400 at the edge: nothing left to hold ends the lease.
        if (!nd.base && nd.apps.length === 0) { await this.endLease('not_wanted'); return; }
        await this.reconcileHosts(nd, addr);
        return;
      }
      const keptApps = d.apps.filter((k) => lease.hosts.includes(appHostname(addr.edge.slug, k)));
      if (e.pool === 'base') this.baseError = e;
      this.lastError = e;
      const refusal = appPoolRefusal(e);
      if (refusal) for (const k of d.apps) if (!keptApps.includes(k)) this.refused.set(k, refusal);
      const base = e.pool === 'base' ? false : d.base;
      const apps = e.pool === 'apps' ? keptApps : d.apps;
      // `{base: false, apps: []}` is a 400 at the edge: nothing left to hold ends the lease.
      if (!base && apps.length === 0) { await this.endLease('not_wanted'); return; }
      const keptHosts = [...(base ? [addr.edge.hostname] : []), ...apps.map((k) => appHostname(addr.edge.slug, k))];
      // The kept set is what the edge holds already: no second PUT (each one counts toward the daily cap).
      if (sameSet(keptHosts, lease.hosts)) return;
      hosts = await put(base, apps);
    }
    const capBefore = this.liveCap();
    this.noteRouting(routing);
    this.noteGranted(d.apps, hosts, addr.edge.slug);
    const same = sameSet(hosts, lease.hosts) && capBefore === this.liveCap();
    this.lease = { ...lease, hosts };
    if (!hosts.includes(addr.edge.hostname)) this.baseLive = false;
    updateLeaseFiles(this.home, this.lease, this.ingress ?? this.desiredIngress(hosts, lease.hostname));
    // A refresh that changed nothing is not news (every listener would recompute for nothing).
    if (!same) this.emit('hostsChanged', { hosts: [...hosts] });
  }

  /**
   * An answer's routing, noted (C3): `routed` present = the edge routes; `allowance` validated by the
   * client (absent = none, so {@link liveCap} falls back to 10). No routing info = no routing.
   */
  private noteRouting(r: Routing | undefined): void {
    if (!r) return;
    this.edgeRoutes = !!r.routed;
    this.allowance = r.routed && r.allowance !== undefined ? r.allowance : null;
  }

  /** A `400` to more than `appHostsPerSlug` keys: the edge does not route (rolled back). True =
   *  routing is off now (until its health says `routes` again) and the caller asks once more. */
  private routingRefused(e: unknown, d: { apps: string[] }): boolean {
    if (!(e instanceof EdgeError) || e.code !== 'bad_request' || e.status !== 400 || d.apps.length <= LIMITS.appHostsPerSlug) return false;
    console.warn('[lease-keeper] the edge refused more than 10 App keys: no zero-record routing, back to 10');
    this.edgeRoutes = false;
    this.allowance = null;
    return true;
  }

  /** While a lease is up: every {@link KEEPER_ROUTE_REFRESH_MS} the set is re-PUT (routing) or the
   *  edge's health asked whether it routes now (no routing). */
  private syncRefresh(): void {
    const want = !!this.lease && !this.closed && !this.paused && !this.leaseFromLegacyEdge;
    if (!want) {
      if (this.refreshTimer) clearInterval(this.refreshTimer);
      this.refreshTimer = null;
      return;
    }
    if (this.refreshTimer) return;
    this.refreshTimer = setInterval(() => {
      void this.enqueue(async () => {
        const addr = this.address();
        if (this.closed || this.paused || !this.lease || this.phase !== 'up' || !addr) return;
        if (this.edgeRoutes !== true) {
          let routes = false;
          try { routes = await this.d.client().routesAppHosts(); } catch { routes = false; }
          if (!routes) return;
          // Learned from health; the next answer carries the allowance. The caller recomputes on the event.
          this.edgeRoutes = true;
          this.allowance = undefined;
        }
        const capBefore = this.liveCap();
        try { await this.reconcileHosts(this.desired(), addr, true); this.lastError = null; }
        catch (e) { this.lastError = e; console.warn(`[lease-keeper] the route refresh failed (${codeOf(e)})`); }
        if (capBefore !== this.liveCap() && this.lease) this.emit('hostsChanged', { hosts: [...this.lease.hosts] });
        await this.applyIngress();
      });
    }, KEEPER_ROUTE_REFRESH_MS);
    this.refreshTimer.unref?.();
  }

  /** An edge answer that left a wanted App key out refused it (the pool had no room): recorded
   *  unless a more precise refusal is already known. */
  private noteGranted(wanted: readonly string[], granted: readonly string[], slug: string): void {
    for (const k of wanted) if (!granted.includes(appHostname(slug, k)) && !this.refused.has(k)) this.refused.set(k, 'edge_full');
  }

  /** The ingress half: cloudflared restarts only when its rules change (the hands-free reason, or
   *  the listener's port); a newly routed base is probed. Never throws. */
  private async applyIngress(): Promise<void> {
    if (this.closed || this.paused || !this.lease || !this.sup) return;
    const rec = this.lease;
    const next = this.desiredIngress(rec.hosts, rec.hostname);
    const baseRouted = next.phonePort !== null;
    try {
      const slackChanged = (next.slack?.host ?? null) !== (this.ingress?.slack?.host ?? null) || (next.slack?.port ?? null) !== (this.ingress?.slack?.port ?? null);
      if (!this.ingress || next.phonePort !== this.ingress.phonePort || next.appPort !== this.ingress.appPort || !!next.baseOff !== !!this.ingress.baseOff || slackChanged) {
        if (next.phonePort === null && next.appPort === null && !next.baseOff && !next.slack) return;
        updateLeaseFiles(this.home, rec, next);
        const old = this.sup;
        this.sup = null;
        try { await old.stop(); } catch { /* gone */ }
        this.slackProven = null;
        this.runUrl = await this.startSupervisor(leaseTunnelOf(this.home, rec), next);
        this.ingress = next;
        this.emit('up', { url: this.runUrl, hosts: [...rec.hosts], restarted: true });
      }
      if (baseRouted && !this.baseLive) {
        if (!(await this.probeRun(rec))) throw new Error('lease_unreachable');
      }
      this.proveSlack(rec);
    } catch (e) {
      this.lastError = e;
      if (this.hf) this.baseError = this.baseError ?? e;
      if (this.slack) this.slackError = e;
      if (!this.sup) {
        // The restart itself failed: the lease has no tunnel any more.
        await this.endLease('tunnel_failed');
        this.afterReconcile(this.desired());
      }
    }
  }

  private probeFn(): (t: tunnel.ProbeTarget) => Promise<boolean> {
    // The last answer is logged on a miss: a run that "did not reach its hosts" while the host
    // answered from outside (owner report 2026-12-13) could not be told apart from a dead route.
    return this.d.probe ?? ((t: tunnel.ProbeTarget) => tunnel.probeReachable(t.url, t.nonce, {
      header: t.header, path: t.path, budgetMs: KEEPER_PROBE_BUDGET_MS,
      onMiss: (m) => console.warn(`[lease-keeper] probe ${new URL(t.url).hostname}${t.path} missed after ${m.asks} asks; last: ${m.last}`),
    }));
  }

  /**
   * The Slack host is live only once it answered its own probe from outside, through this tunnel.
   * A record PUT onto a live lease used to count as live at once: the page said Ready while the
   * fresh DNS record and cloudflared's new rule were still on their way, so the Add to Slack that
   * followed had Slack verify an address that did not answer yet, and the app stayed half made
   * (owner 2026-12-13, A0CRZ6QMXAP). A miss is named and asked again shortly; never throws.
   */
  private proveSlack(rec: LeaseRecord): void {
    const sl = this.slackIngress();
    // The host left the lease (no room, a re-lease): its next grant is proven anew.
    if (sl && !rec.hosts.includes(sl.host) && this.slackProven === sl.host) this.slackProven = null;
    if (!sl || !this.slackNonce || !this.sup || !rec.hosts.includes(sl.host) || this.slackProven === sl.host || this.slackProving) return;
    const target: tunnel.ProbeTarget = { url: `https://${sl.host}`, path: tunnel.SLACK_HOST_PROBE_PATH, header: MAC_PROBE_HEADER, nonce: this.slackNonce };
    // OUTSIDE the keeper's queue (review r1): a probe may take its whole 90 s budget, and the
    // queue also carries hands-free, shares and Return, which must never wait on it.
    this.slackProving = true;
    void (async () => {
      let ok = false;
      try { ok = await this.probeFn()(target); } catch { ok = false; } finally { this.slackProving = false; }
      if (this.closed || this.slackIngress()?.host !== sl.host || this.lease?.leaseId !== rec.leaseId) return;
      if (ok) { this.slackProven = sl.host; this.slackError = null; this.slackProofMs = this.d.retryMs ?? KEEPER_RETRY_MS; return; }
      this.slackError = new Error('lease_unreachable');
      this.scheduleSlackProof();
    })();
  }

  /** The next proof after a miss, the wait doubling up to {@link KEEPER_RETRY_MAX_MS} (Try again resets it). */
  private scheduleSlackProof(): void {
    if (this.slackProofTimer || this.closed) return;
    const ms = this.slackProofMs;
    this.slackProofMs = Math.min(this.slackProofMs * 2, KEEPER_RETRY_MAX_MS);
    this.slackProofTimer = setTimeout(() => {
      this.slackProofTimer = null;
      if (this.lease && !this.closed && !this.paused) this.proveSlack(this.lease);
    }, ms);
    this.slackProofTimer.unref?.();
  }

  /** Probe the run: the phone (sets `baseLive`) or the App host listener. */
  private async probeRun(rec: LeaseRecord): Promise<boolean> {
    const { target, slack } = this.probeTargetOf(rec);
    let ok = true;
    if (target) {
      this.probing = true;
      try { ok = await this.probeFn()(target); } finally { this.probing = false; }
      // The run's probe went to the Slack host itself (nothing else to ask): that proves it too.
      if (ok && slack && target.url === `https://${slack.host}`) this.slackProven = slack.host;
    }
    const baseHere = !!this.hf && rec.hosts.includes(rec.hostname);
    if (!ok && baseHere) {
      // The probe is the Mac asking itself; the phone reaching the listener is the real thing.
      const ago = this.phoneProofAgoMs(rec.hostname);
      if (ago !== null) {
        console.warn(`[lease-keeper] probe missed, but the phone reached this Mac ${Math.round(ago / 1000)} s ago: the tunnel stays up and is probed again in ${KEEPER_OUTSIDE_PROOF_MS / 60_000} min`);
        this.scheduleProofRecheck(rec);
        ok = true;
      }
    }
    this.baseLive = ok && baseHere;
    return ok;
  }

  /** What proves this run from outside, and the Slack host's own part of it. */
  private probeTargetOf(rec: LeaseRecord): { target: tunnel.ProbeTarget | null; slack: { host: string; nonce: string; header: string } | null } {
    const phone = this.hf && this.hf.probeNonce ? { nonce: this.hf.probeNonce, header: MAC_PROBE_HEADER } : null;
    const apps = this.listener && this.appNonce ? { nonce: this.appNonce, header: this.listener.probeHeader ?? MAC_PROBE_HEADER } : null;
    const sl = this.slackIngress();
    const slack = sl && this.slackNonce ? { host: sl.host, nonce: this.slackNonce, header: MAC_PROBE_HEADER } : null;
    const target = tunnel.leaseProbeTarget({ hosts: rec.hosts, baseHostname: rec.hostname, phone, apps, slack });
    return { target, slack };
  }

  /** How long ago the phone last came in for `host` through THIS run, when within
   *  {@link KEEPER_OUTSIDE_PROOF_MS}; else null. A request through the quick fallback (another host)
   *  or through an earlier run proves nothing about this one. */
  private phoneProofAgoMs(host: string): number | null {
    const at = (this.d.lastOutsideRequestAt ?? lastPhoneRequestAt)(host);
    if (at === null || at < this.runStartedAt) return null;
    const ago = (this.d.now ?? Date.now)() - at;
    return ago >= 0 && ago <= KEEPER_OUTSIDE_PROOF_MS ? ago : null;
  }

  /** A run kept up on the phone's proof is probed again later; it ends only when that probe misses
   *  AND the phone has not come in since (probeRun keeps it up again otherwise). */
  private scheduleProofRecheck(rec: LeaseRecord): void {
    if (this.proofTimer) clearTimeout(this.proofTimer);
    this.proofTimer = setTimeout(() => {
      this.proofTimer = null;
      void this.enqueue(async () => {
        if (this.closed || this.paused || this.lease?.leaseId !== rec.leaseId || !this.sup || this.phase !== 'up') return;
        // Only the phone run kept on proof is rechecked: once hands-free went (Return) or the base
        // record left the lease, an App-only lease is not ended over this timer.
        if (!this.hf || !this.lease.hosts.includes(this.lease.hostname)) return;
        if (await this.probeRun(this.lease)) return;
        if (this.closed || this.lease?.leaseId !== rec.leaseId) return;
        this.lastError = new Error('lease_unreachable');
        await this.endLease('lease_unreachable');
        this.afterReconcile(this.desired());
      });
    }, KEEPER_OUTSIDE_PROOF_MS);
    this.proofTimer.unref?.();
  }

  private async startSupervisor(lt: LeaseTunnel, ingress: LeaseIngress): Promise<string> {
    const make = this.d.makeSupervisor ?? ((so, e) => new tunnel.TunnelSupervisor(so, e));
    this.runStartedAt = (this.d.now ?? Date.now)();
    let sup: SupervisorLike | null = null;
    const events: tunnel.SupervisorEvents = {
      onUrl: (url, restarted) => {
        if (!sup || this.sup !== sup) return;
        this.runUrl = url;
        if (this.lease) this.writeKeeper(sup.pid);
        if (restarted && this.phase === 'up') this.emit('up', { url, hosts: this.hosts(), restarted: true });
      },
      onGiveUp: (why) => {
        if (!sup || this.sup !== sup) return;
        console.warn(`[lease-keeper] the tunnel gave up (${why})`);
        this.sup = null;
        this.lastError = new Error(why);
        void this.enqueue(async () => { await this.endLease(why); this.afterReconcile(this.desired()); });
      },
    };
    sup = make({
      bin: this.bin!, macDir: macStoreDir(this.home), phonePort: ingress.phonePort ?? ingress.appPort ?? ingress.slack?.port ?? 0, fixed: null,
      lease: { hostname: lt.hostname, tunnelId: lt.tunnelId, credentialsFile: lt.credentialsFile, configFile: lt.configFile },
      serverPid: this.serverPid, refreshLease: () => this.refreshLease(), leaseStands: () => this.leaseStands(),
      checkAddress: async () => {
        const target = this.lease ? this.probeTargetOf(this.lease).target : null;
        return target ? (this.d.askAddress ?? tunnel.askAddress)(target) : { alive: false, saw: 'nothing to ask' };
      },
    }, events);
    this.sup = sup;
    try {
      let run: tunnel.RunningTunnel;
      this.starting = true;
      try { run = await sup.start(); } finally { this.starting = false; }
      this.writeKeeper(sup.pid);
      return run.url;
    } catch (e) {
      if (this.sup === sup) this.sup = null;
      try { await sup.stop(); } catch { /* gone */ }
      throw new Error(`tunnel_failed: ${(e as Error).message}`, { cause: e });
    }
  }

  /**
   * Does the edge still hold this lease? Asked with the refresh's own idempotent PUT (an unchanged
   * set costs the edge nothing): its `not_found` (or a ban) means gone. The ask takes its turn in the
   * queue, so it never crosses a change of the App hosts; a start or a probe holds the queue itself
   * (up to 90 s), so there it goes out directly and the queue's next step waits for it instead.
   */
  private async leaseStands(): Promise<tunnel.LeaseVerdict> {
    let verdict: tunnel.LeaseVerdict = 'unknown';
    const asked = this.lease?.leaseId;
    const ask = async (): Promise<void> => {
      const addr = this.address();
      const d = this.desired();
      // An edge from before App hosts has no such PUT: the address alone decides there.
      if (this.closed || this.leaseFromLegacyEdge || !addr || !this.lease || this.lease.leaseId !== asked || (!d.base && d.apps.length === 0)) return;
      try {
        await this.d.client().putHosts(addr.identity, addr.edge.slug, this.lease.leaseId, d, { timeoutMs: LEASE_ASK_TIMEOUT_MS });
        verdict = 'stands';
      } catch (e) {
        // A full pool is refused only after the edge found the lease.
        if (e instanceof EdgeError) verdict = e.code === 'not_found' || e.code === 'unknown_slug' || e.code === 'banned' ? 'gone' : e.code === 'edge_full' ? 'stands' : 'unknown';
      }
    };
    if (this.starting || this.probing) {
      const asking = ask().finally(() => { if (this.asking === asking) this.asking = null; });
      this.asking = asking;
      await asking;
    } else await this.enqueue(ask);
    return verdict;
  }

  /** The supervisor's one re-lease of a reaped lease (D15): the current `{base, apps}`, no phone
   *  port needed when hands-free is off. */
  private async refreshLease(): Promise<tunnel.LeaseTunnelOptions | null> {
    const addr = this.address();
    const d = this.desired();
    if (!addr || this.closed || (!d.base && d.apps.length === 0)) return null;
    try {
      const ingress: LeaseIngress = { phonePort: d.base && this.hf ? this.hf.phonePort : null, appPort: this.listener?.port ?? null, baseOff: d.base && !this.hf, slack: this.slackIngress() };
      const lt = await acquireLease({ home: this.home, client: this.d.client(), identity: addr.identity, edge: addr.edge, want: d, ingress });
      this.lease = readLeaseRecord(this.home);
      this.leaseFromLegacyEdge = !!lt.edgeLacksAppHosts;
      this.noteRouting(lt.routing);
      // What was written, so applyIngress rewrites the config when the wanted rules differ.
      this.ingress = this.lease ? ingress : null;
      if (this.lease) { this.writeKeeper(null); this.emit('hostsChanged', { hosts: [...this.lease.hosts] }); }
      return { hostname: lt.hostname, tunnelId: lt.tunnelId, credentialsFile: lt.credentialsFile, configFile: lt.configFile };
    } catch (e) {
      console.warn(`[lease-keeper] re-lease failed (${codeOf(e)})`);
      return null;
    }
  }

  /** The tunnel stops, the edge deletes every record (bounded), the files and keeper.json go. */
  private async endLease(reason: string, o: { quiet?: boolean; noUnlease?: boolean } = {}): Promise<void> {
    if (!this.mayHold()) return;
    const wasUp = this.phase === 'up';
    if (this.proofTimer) clearTimeout(this.proofTimer);
    this.proofTimer = null;
    const sup = this.sup;
    this.sup = null;
    try { await sup?.stop(); } catch { /* gone */ }
    if (this.lease || readLeaseRecord(this.home)) {
      if (o.noUnlease) removeLeaseFiles(this.home);
      else {
        const addr = this.address();
        const identity = addr?.identity ?? readIdentity(this.home);
        const edge = addr?.edge ?? readEdgeRecord(this.home);
        try { await dropLease({ home: this.home, client: identity && edge ? this.d.client() : null, identity, edge }); }
        catch { removeLeaseFiles(this.home); }
      }
    }
    removeStoreFile(this.home, KEEPER_FILE);
    this.lease = null;
    this.leaseFromLegacyEdge = false;
    this.syncRefresh();
    this.ingress = null;
    this.runUrl = null;
    this.slackProven = null;
    if (this.slackProofTimer) clearTimeout(this.slackProofTimer);
    this.slackProofTimer = null;
    this.baseLive = false;
    this.phase = 'off';
    if (wasUp && !o.quiet) {
      this.emit('down', { reason });
      this.emit('hostsChanged', { hosts: [] });
    }
  }

  private writeKeeper(pid: number | null): void {
    if (!this.lease) return;
    try { writeStoreJson(this.home, KEEPER_FILE, { serverPid: this.serverPid, pid, leaseId: this.lease.leaseId } satisfies KeeperRecord); }
    catch (e) { console.warn(`[lease-keeper] could not write ${KEEPER_FILE}: ${(e as Error).message}`); }
  }

  private async recover(): Promise<KeeperRecovery> {
    if (!this.mayHold()) return { recovered: false, killedPids: [] };
    const rec = readKeeperRecord(this.home);
    const alive = this.d.isAlive ?? defaultAlive;
    const killedPids: number[] = [];
    if (rec && rec.serverPid === this.serverPid) return { recovered: false, killedPids };
    if (rec && alive(rec.serverPid)) return { recovered: false, killedPids };
    if (this.lease) return { recovered: false, killedPids };
    if (!rec) {
      const other = statePidOf(this.home);
      if (other !== null && other !== this.serverPid && alive(other)) return { recovered: false, killedPids };
    }
    if (rec?.pid && alive(rec.pid) && tunnel.isOurCloudflared((this.d.commandOf ?? defaultCommandOf)(rec.pid), this.home)) {
      try { (this.d.kill ?? ((p, sig) => process.kill(p, sig)))(rec.pid, 'SIGTERM'); killedPids.push(rec.pid); } catch { /* gone */ }
    }
    const hadLease = !!readLeaseRecord(this.home);
    if (hadLease) {
      const identity = readIdentity(this.home);
      const edge = readEdgeRecord(this.home);
      try { await dropLease({ home: this.home, client: identity && edge ? this.d.client() : null, identity, edge }); }
      catch { removeLeaseFiles(this.home); }
    }
    removeStoreFile(this.home, KEEPER_FILE);
    return { recovered: !!rec || hadLease, killedPids };
  }

  private scheduleRetry(afterMs?: number): void {
    if (this.retryTimer || this.closed || this.paused) return;
    const ms = afterMs ?? this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, KEEPER_RETRY_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.enqueue(async () => { await this.reconcileEdge(); await this.applyIngress(); });
    }, ms);
    this.retryTimer.unref?.();
  }

  /** A recheck of the edge's health runs every {@link KEEPER_EDGE_RECHECK_MS} exactly while the
   *  edge is known to lack App hosts; nothing else asks for them again then. */
  private syncRecheck(): void {
    const want = this.edgeLacksAppHosts && !this.closed && !this.paused;
    if (!want) {
      if (this.recheckTimer) clearInterval(this.recheckTimer);
      this.recheckTimer = null;
      return;
    }
    if (this.recheckTimer) return;
    this.recheckTimer = setInterval(() => { void this.recheckAppHosts({ force: true }); }, KEEPER_EDGE_RECHECK_MS);
    this.recheckTimer.unref?.();
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }
}
