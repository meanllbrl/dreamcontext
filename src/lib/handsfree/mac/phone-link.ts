/**
 * The phone link (plan telefon-handsfree-ayir, D1-D3, C1): the ONE owner of the phone half of
 * hands-free. It starts the phone listener, holds the lease keeper's `handsfree` reason (the
 * dreamcontext.app base record routed to the listener), or runs the owner's-domain / quick
 * cloudflared, exposes every registered project, and retries the transport when it is lost.
 *
 * Up while at least one REASON holds:
 *   `paired`  = macOS, a passphrase, a fixed address and a live kept device (recomputed by sync())
 *   `pairing` = the owner's "Telefon ekle" QR is showing (10 minutes at most)
 *   `run`     = a full hands-free run is on (a Mac with no fixed address keeps today's coupling)
 * Hands-free itself (power, Telegram, push) is the session's; this link never needs sudo.
 * `paired` alone never opens or keeps a quick tunnel: an installed app knows only the fixed address.
 */
import { HF_MAC, macOwnerLang } from './words.js';
import type { RoomLang } from '../../telegram/room-lines.js';
import { randomBytes } from 'node:crypto';
import { arch, homedir, platform, release } from 'node:os';
import { join } from 'node:path';
import { MAC_PROBE_HEADER, type MacAddressReason, type MacErrorCode, type MacTunnelMode } from './contract.js';
import { reasonOfEdgeCode, type FallbackReason } from './address.js';
import { EdgeError } from './edge-client.js';
import { readEdgeRecord, readIdentity, readStoreJson, removeStoreFile, writeStoreJson } from './identity.js';
import { KEEPER_RETRY_MAX_MS, KEEPER_RETRY_MS, type LeaseKeeper } from './lease-keeper.js';
import { MacModeError } from './errors.js';
import * as tunnel from './tunnel.js';
import { dreamcontextVersion } from '../../manifest.js';

export type PhoneLinkReason = 'paired' | 'pairing' | 'run';
export type PhoneLinkPhase = 'off' | 'starting' | 'up' | 'retrying';

export interface PhoneLinkStatus {
  phase: PhoneLinkPhase;
  url: string | null;
  mode: MacTunnelMode | null;
  /** Why the link is on a quick fallback, or why it cannot come up (the panel's one line). */
  reason: MacAddressReason | null;
}

/** The awake holder a phone in use keeps (D8); prefixed so it never meets a share id. */
export const PHONE_LINK_HOLD_ID = 'handsfree:phone-link';
/** How long after the last authenticated phone request the awake hold stays (D8). */
export const PHONE_ACTIVITY_HOLD_MS = 10 * 60_000;
/** How long the owner's "Telefon ekle" QR keeps the link up by itself (D2 `pairing`). */
export const PAIRING_WINDOW_MS = 10 * 60_000;
/** How often an up link checks its own tunnel and the registered projects. */
export const PHONE_LINK_CHECK_MS = 15_000;
/** The first try may say "Connecting" for this long; past it the link says it cannot connect and
 *  why, while the same try goes on. */
export const CONNECTING_MAX_MS = 2 * 60_000;
/** setTimeout's ceiling: a longer device expiry is re-armed when this fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The crash record of the link's own cloudflared (quick or own domain; the lease's is keeper.json). */
export const LINK_TUNNEL_FILE = 'link-tunnel.json';
export interface LinkTunnelRecord { serverPid: number; pid: number }

/**
 * Boot: end the cloudflared a dead server's link left running (the watchdog's backstop), only
 * while it is still OUR pinned binary and not one another recovery already ended. A record of a
 * server that still runs is left alone. Returns the pid it ended, or null.
 */
export function recoverLinkTunnel(home: string, o: {
  serverPid: number; isAlive: (pid: number) => boolean; commandOf: (pid: number) => string;
  kill: (pid: number, sig: NodeJS.Signals) => void; skip?: readonly number[];
}): number | null {
  const r = readStoreJson<Partial<LinkTunnelRecord>>(home, LINK_TUNNEL_FILE);
  if (!r || !Number.isInteger(r.pid) || !Number.isInteger(r.serverPid)) { try { removeStoreFile(home, LINK_TUNNEL_FILE); } catch { /* absent */ } return null; }
  const rec = r as LinkTunnelRecord;
  if (rec.serverPid !== o.serverPid && o.isAlive(rec.serverPid)) return null;
  let ended: number | null = null;
  if (!(o.skip ?? []).includes(rec.pid) && o.isAlive(rec.pid) && tunnel.isOurCloudflared(o.commandOf(rec.pid), home)) {
    try { o.kill(rec.pid, 'SIGTERM'); ended = rec.pid; } catch { /* gone */ }
  }
  try { removeStoreFile(home, LINK_TUNNEL_FILE); } catch { /* absent */ }
  return ended;
}

/** Fallback reasons a later try cannot change while this dreamcontext runs: no retry. */
const NO_RETRY: readonly FallbackReason[] = ['banned', 'client_too_old'];

/** The link's own tunnel as it holds it; `running` false once it was stopped or gave up. */
export type LinkSupervisor = Pick<tunnel.TunnelSupervisor, 'start' | 'stop' | 'pid' | 'url'> & { readonly running?: boolean };

export interface PhoneLinkStore {
  passphraseVerifier: unknown;
  keptDeviceHashes(): Set<string>;
  isKeptDeviceHash(h: string | null | undefined): boolean;
  /** The soonest expiry (epoch ms) of a live kept device, or null. */
  nextKeptExpiry?(): number | null;
}

export interface PhoneLinkDeps {
  home?: string;
  serverPid?: number;
  keeper: () => LeaseKeeper;
  store: () => PhoneLinkStore;
  supported: () => boolean;
  /** Every registered project whose folder exists (D18): what the link exposes. */
  listProjects: () => string[];
  startListener: () => Promise<{ port: number }>;
  stopListener: () => Promise<void>;
  setPublicOrigin: (origin: string | null) => void;
  setProbeNonce: (nonce: string | null) => void;
  setHostMode?: (mode: MacTunnelMode | null) => void;
  setExposedVaults?: (names: readonly string[]) => void;
  ensureBinary?: () => Promise<string>;
  makeSupervisor?: (o: ConstructorParameters<typeof tunnel.TunnelSupervisor>[0], e: tunnel.SupervisorEvents) => LinkSupervisor;
  probe?: (url: string, nonce: string, o?: { mode: MacTunnelMode }) => Promise<boolean>;
  notify: (title: string, body: string) => void;
  lang?: () => RoomLang;
  /** The process's one awake hold (shares/awake.ts), for D8. */
  awake?: { acquire(id: string): void; release(id: string): void };
  /** The link went down for good: phone-held chats let go (4411), then (after the listener
   *  stopped) the phone's tabs MOVE to the desktop (D5's link-down form). */
  releasePhoneSessions?: () => number;
  landPhoneTabs?: (vaults: readonly string[], o: { waitMs: number; copy?: boolean }) => Promise<number>;
  now?: () => number;
  retryMs?: number;
  checkMs?: number;
}

type Transport = 'lease' | 'own' | 'quick';
type Events = { up: PhoneLinkStatus; down: PhoneLinkStatus; url: { url: string; restarted: boolean } };

/** Why a try failed, from the error it threw (or what caused it). */
function reasonOf(e: unknown): FallbackReason {
  for (let x: unknown = e, i = 0; x && i < 5; x = (x as Error).cause, i++) {
    if (x instanceof EdgeError) return reasonOfEdgeCode(x.code, x.status);
    if (x instanceof tunnel.TunnelProgramError) return 'program_download';
    if (x instanceof tunnel.TunnelBlockedError) return 'tunnel_blocked';
    if (x instanceof MacModeError && x.code === 'mac_tunnel_failed' && !x.cause) return 'tunnel_failed';
  }
  return /^tunnel_failed|did not start/.test((e as Error)?.message ?? '') ? 'tunnel_failed' : 'lease_unreachable';
}

const codeOf = (e: unknown): string => (e instanceof EdgeError ? e.code : (e as Error)?.message ?? String(e));

export class PhoneLink {
  private readonly home: string;
  private reasons = new Set<PhoneLinkReason>();
  private phase: PhoneLinkPhase = 'off';
  private port: number | null = null;
  /** The last lease try found no tunnel program. */
  private programMissing = false;
  private nonce: string | null = null;
  private url: string | null = null;
  private mode: MacTunnelMode | null = null;
  private transport: Transport | null = null;
  private reason: FallbackReason | null = null;
  private _sup: LinkSupervisor | null = null;
  /** The link's own cloudflared (quick or own domain). Every change is written to
   *  {@link LINK_TUNNEL_FILE}, so a crash's orphan is ended at the next boot ({@link recoverLinkTunnel}). */
  private get sup(): LinkSupervisor | null { return this._sup; }
  private set sup(s: LinkSupervisor | null) { this._sup = s; this.recordPid(); }
  /** The keeper's `handsfree` reason is ours (wanted, not dropped), live or not. */
  private kHeld = false;
  /** A bring-up is asking the keeper: its own `up` events are the attempt's, not a recovery. */
  private attempting = false;
  private exposed: string[] = [];
  private queue: Promise<void> = Promise.resolve();
  private retryTimer: NodeJS.Timeout | null = null;
  private retryDelay = 0;
  private retrying: Promise<void> | null = null;
  private checkTimer: NodeJS.Timeout | null = null;
  private expiryTimer: NodeJS.Timeout | null = null;
  private pairingTimer: NodeJS.Timeout | null = null;
  private touchTimer: NodeJS.Timeout | null = null;
  private awakeHeld = false;
  private lostNoticed = false;
  private closed = false;
  private keeperSubbed = false;
  private lastErrorCode: MacErrorCode | null = null;
  /** The last failed try, kept until the link is up: its reason, its words, how many in a row. */
  private failure: { reason: FallbackReason; text: string; tries: number; since: number } | null = null;
  private slowTimer: NodeJS.Timeout | null = null;
  /** A bring-up runs now (a retry's says "Cannot connect" all along). */
  private bringing = false;
  private readonly subs: { [K in keyof Events]: Set<(e: Events[K]) => void> } = { up: new Set(), down: new Set(), url: new Set() };

  constructor(private readonly d: PhoneLinkDeps) {
    this.home = d.home ?? homedir();
  }

  private get macDir(): string { return join(this.home, '.dreamcontext', 'handsfree-mac'); }

  // ─── API (C1) ────────────────────────────────────────────────────────────────

  on<K extends keyof Events>(event: K, fn: (e: Events[K]) => void): () => void {
    this.subs[event].add(fn);
    return () => { this.subs[event].delete(fn); };
  }

  private emit<K extends keyof Events>(event: K, e: Events[K]): void {
    for (const fn of [...this.subs[event]]) { try { fn(e); } catch { /* a listener's failure is its own */ } }
  }

  has(r: PhoneLinkReason): boolean { return this.reasons.has(r); }

  status(): PhoneLinkStatus {
    const up = this.phase === 'up';
    return { phase: this.phase, url: up ? this.url : null, mode: up ? this.mode : null, reason: this.reason };
  }

  /** Why the last try failed, until the link is up. */
  failedReason(): FallbackReason | null { return this.phase === 'up' ? null : this.failure?.reason ?? this.reason; }

  /** The one line to copy while the link is not up: never an address, a name or a home folder. */
  detail(extra: string | null = null): string | null {
    const f = this.phase === 'up' ? null : this.failure;
    const reason = this.phase === 'retrying' ? this.reason ?? 'unknown' : f?.reason ?? null;
    if (!reason && !extra) return null;
    const since = f ? `${f.tries} failed since ${new Date(f.since).toISOString().slice(0, 16)}Z` : null;
    const text = f?.text.split(this.home).join('~')
      .replace(/[\w-]+\.(?:dreamcontext\.app|trycloudflare\.com)/g, '<address>')
      .replace(this.fixedRecord()?.hostname ?? /$^/, '<address>').replace(/\s+/g, ' ').slice(0, 160);
    return [`dreamcontext ${dreamcontextVersion()}`, `${platform()} ${release()} ${arch()}`, `phone link ${this.phase}${reason ? ` (${reason})` : ''}`, since, text, extra].filter(Boolean).join(' · ');
  }

  private failed(e: unknown, reason: FallbackReason = reasonOf(e)): FallbackReason {
    const p = this.failure;
    this.failure = { reason, text: codeOf(e), tries: (p?.tries ?? 0) + 1, since: p?.since ?? (this.d.now ?? Date.now)() };
    return reason;
  }

  /** The projects the link exposes now (empty while it is down). */
  exposedVaults(): string[] { return [...this.exposed]; }

  /** Why the last bring-up failed (a start that needs the link reports it). */
  get lastError(): MacErrorCode | null { return this.lastErrorCode; }

  async want(r: PhoneLinkReason): Promise<PhoneLinkStatus> {
    this.reasons.add(r);
    if (r === 'pairing') this.armPairing();
    await this.enqueue(() => this.reconcile());
    return this.status();
  }

  /** `gone: false` (the app quitting): a link that goes down lands and releases nothing. */
  async drop(r: PhoneLinkReason, o: { gone?: boolean } = {}): Promise<void> {
    if (r === 'pairing') this.clearPairing();
    if (!this.reasons.delete(r)) return;
    await this.enqueue(() => this.reconcile(o.gone !== false));
  }

  /** Recompute `paired` (boot, a device change, register/release, own domain, uninstall). */
  sync(): Promise<void> {
    if (this.closed) return Promise.resolve();
    const p = this.pairedHolds();
    this.armExpiry();
    const had = this.reasons.has('paired');
    if (p) this.reasons.add('paired'); else this.reasons.delete('paired');
    if (p === had && this.phase !== 'off' && this.phase !== 'up') return Promise.resolve();
    return this.enqueue(() => this.reconcile());
  }

  /** A verified wake found the link down while `paired` holds: try the transport now (D6). */
  retryNow(): void {
    if (this.closed || this.phase === 'up' || this.phase === 'starting' || this.bringing) return;
    this.clearRetry();
    this.retrying = this.retry().finally(() => { this.retrying = null; });
  }

  /** Tests: the retry in flight, if any. */
  settleRetry(): Promise<void> { return this.retrying ?? Promise.resolve(); }
  /** Every step queued so far is done. */
  settle(): Promise<void> { return this.queue; }

  /** An authenticated request or socket of a KEPT device (D8): the Mac stays awake 10 more minutes. */
  touch(deviceHash: string | null | undefined): void {
    if (this.closed || this.phase === 'off' || !deviceHash || !this.d.awake) return;
    let kept = false;
    try { kept = this.d.store().isKeptDeviceHash(deviceHash); } catch { kept = false; }
    if (!kept) return;
    if (!this.awakeHeld) { this.awakeHeld = true; try { this.d.awake.acquire(PHONE_LINK_HOLD_ID); } catch { /* best-effort */ } }
    if (this.touchTimer) clearTimeout(this.touchTimer);
    this.touchTimer = setTimeout(() => { this.touchTimer = null; this.releaseAwake(); }, PHONE_ACTIVITY_HOLD_MS);
    this.touchTimer.unref?.();
  }

  /** Server shutdown: the listener and the link's own tunnel stop; nothing lands, nothing is
   *  released (the phone reconnects at the next boot). The keeper's own shutdown ends the lease. */
  async shutdown(): Promise<void> {
    this.closed = true;
    this.clearRetry();
    this.clearCheck();
    this.clearSlow();
    this.clearPairing();
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    this.releaseAwake();
    this.kHeld = false;
    const sup = this.sup;
    this.sup = null;
    try { await sup?.stop(); } catch { /* gone */ }
    if (this.port !== null) { try { await this.d.stopListener(); } catch { /* gone */ } }
    this.port = null;
    this.phase = 'off';
  }

  // ─── Reasons ─────────────────────────────────────────────────────────────────

  private words(): (typeof HF_MAC)[RoomLang] { return HF_MAC[this.d.lang?.() ?? macOwnerLang()]; }

  private fixedRecord(): tunnel.FixedTunnelRecord | null { return tunnel.readFixedRecord(this.macDir); }

  private hasFixedAddress(): boolean {
    if (this.fixedRecord()) return true;
    return !!readIdentity(this.home) && !!readEdgeRecord(this.home);
  }

  private pairedHolds(): boolean {
    try {
      if (!this.d.supported()) return false;
      const store = this.d.store();
      return !!store.passphraseVerifier && this.hasFixedAddress() && store.keptDeviceHashes().size > 0;
    } catch { return false; }
  }

  private quickAllowed(): boolean { return this.reasons.has('run') || this.reasons.has('pairing'); }

  private armPairing(): void {
    this.clearPairing();
    this.pairingTimer = setTimeout(() => { this.pairingTimer = null; void this.drop('pairing'); }, PAIRING_WINDOW_MS);
    this.pairingTimer.unref?.();
  }

  private clearPairing(): void {
    if (this.pairingTimer) clearTimeout(this.pairingTimer);
    this.pairingTimer = null;
  }

  /** A kept device's expiry fires no store event: one timer to the next one recomputes `paired`. */
  private armExpiry(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    let at: number | null = null;
    try { at = this.d.store().nextKeptExpiry?.() ?? null; } catch { at = null; }
    if (at === null) return;
    const ms = Math.min(MAX_TIMER_MS, Math.max(1_000, at - (this.d.now ?? Date.now)() + 1_000));
    this.expiryTimer = setTimeout(() => { this.expiryTimer = null; void this.sync(); }, ms);
    this.expiryTimer.unref?.();
  }

  // ─── The state machine ───────────────────────────────────────────────────────

  private enqueue(op: () => Promise<void>): Promise<void> {
    const run = this.queue.then(op);
    this.queue = run.catch((err: unknown) => { console.warn(`[phone-link] ${codeOf(err)}`); });
    return this.queue;
  }

  private async reconcile(gone = true): Promise<void> {
    if (this.closed) return;
    if (!this.reasons.size) { if (this.phase !== 'off' || this.port !== null) await this.bringDown(gone); return; }
    if (this.phase === 'up') {
      // A quick fallback only a run or a pairing may keep: back to the fixed address (D3).
      if (this.transport === 'quick' && !this.quickAllowed() && this.hasFixedAddress()) {
        await this.stopSupervisor();
        this.markLost();
        await this.bringUp();
        return;
      }
      this.syncExposure();
      return;
    }
    // Retrying with only `paired`: the timer brings it (a wake calls retryNow); a run or a
    // pairing tries now and may fall back to quick.
    if (this.phase === 'retrying' && !this.quickAllowed()) { this.scheduleRetry(); return; }
    await this.bringUp();
  }

  /** The listener, then the fixed transport (lease or own domain), then quick only for a person in front of it. */
  private async bringUp(): Promise<void> {
    this.bringing = true;
    // Only the first try says "Connecting". A retry keeps "Cannot connect" and its reason until it
    // works: before, every retry wiped the reason for as long as it ran (Ekrem, 24 Dec).
    if (this.phase !== 'retrying') {
      this.phase = 'starting';
      this.clearSlow();
      this.slowTimer = setTimeout(() => {
        this.slowTimer = null;
        if (this.phase !== 'starting') return;
        this.phase = 'retrying';
        this.reason ??= this.failure?.reason ?? 'slow';
      }, CONNECTING_MAX_MS);
      this.slowTimer.unref?.();
    }
    try { await this.bringUpNow(this.phase === 'retrying'); }
    finally { this.bringing = false; this.clearSlow(); }
  }

  private clearSlow(): void {
    if (this.slowTimer) clearTimeout(this.slowTimer);
    this.slowTimer = null;
  }

  private async bringUpNow(wasRetrying: boolean): Promise<void> {
    try { await this.ensureListener(); }
    catch (e) {
      this.lastErrorCode = e instanceof MacModeError ? e.code : 'mac_tunnel_failed';
      this.reason = this.failed(e, 'listener_failed');
      console.warn(`[phone-link] the phone listener did not start (${codeOf(e)})`);
      this.toRetrying();
      return;
    }
    if (this.kHeld) await this.dropKeeper();
    const fixed = await this.tryFixed(false);
    if (fixed) { this.setUp(fixed.url, fixed.mode, fixed.transport, null); return; }
    if (!this.quickAllowed() || this.fixedRecord()) { this.toRetrying(wasRetrying); return; }
    // The quick tunnel runs the same program: with no program it would only download, and wait, again.
    if (this.programMissing) { this.lastErrorCode = 'mac_binary_failed'; this.toRetrying(wasRetrying); return; }
    const quick = await this.tryQuick();
    if (quick) { this.setUp(quick.url, 'quick', 'quick', this.hasFixedAddress() ? this.reason : null); this.sup = quick.sup; this.armWinBack(); return; }
    this.toRetrying(wasRetrying);
  }

  private async ensureListener(): Promise<void> {
    if (this.port !== null) return;
    const nonce = randomBytes(16).toString('hex');
    this.nonce = nonce;
    this.d.setProbeNonce(nonce);
    this.setExposure(this.projects());
    const { port } = await this.d.startListener();
    this.port = port;
  }

  /** The fixed transport once: the owner's domain, else the dreamcontext.app lease. Null when it
   *  did not come up (`this.reason` says why for a lease). Never touches a quick tunnel serving now. */
  private async tryFixed(onQuick: boolean): Promise<{ url: string; mode: MacTunnelMode; transport: Transport; sup?: LinkSupervisor } | null> {
    this.programMissing = false;
    const fixed = this.fixedRecord();
    if (fixed) {
      try {
        const r = await this.runTunnel(fixed, 'fixed');
        if (!onQuick) this.sup = r.sup;
        return { url: r.url, mode: 'fixed', transport: 'own', sup: r.sup };
      } catch (e) {
        this.lastErrorCode = e instanceof MacModeError ? e.code : 'mac_tunnel_failed';
        this.reason = this.failed(e);
        console.warn(`[phone-link] the own-domain tunnel did not come up (${codeOf(e)})`);
        return null;
      }
    }
    const identity = readIdentity(this.home);
    const edge = identity ? readEdgeRecord(this.home) : null;
    if (!identity || !edge || this.port === null) return null;
    this.attempting = true;
    try {
      if (!onQuick) this.d.setPublicOrigin(`https://${edge.hostname}`);
      this.kHeld = true;
      const url = await this.keeper().want('handsfree', { phonePort: this.port, probeNonce: this.nonce });
      this.reason = null;
      return { url, mode: 'lease', transport: 'lease' };
    } catch (e) {
      this.reason = this.failed(e);
      this.programMissing = this.reason === 'program_download';
      this.lastErrorCode = 'mac_tunnel_failed';
      // The edge's code is logged, never shown raw (address.ts).
      console.warn(`[phone-link] the dreamcontext.app address did not open (${codeOf(e)})`);
      if (!onQuick) this.d.setPublicOrigin(null);
      await this.dropKeeper();
      return null;
    } finally {
      this.attempting = false;
    }
  }

  private async tryQuick(): Promise<{ url: string; sup: LinkSupervisor } | null> {
    try { return await this.runTunnel(null, 'quick'); }
    catch (e) {
      this.lastErrorCode = e instanceof MacModeError ? e.code : 'mac_tunnel_failed';
      // With a permanent address its own reason stays: that is the one the phone needs back.
      if (!this.hasFixedAddress()) this.reason = this.failed(e);
      console.warn(`[phone-link] the quick tunnel did not come up (${codeOf(e)})`);
      return null;
    }
  }

  /** One supervised cloudflared (quick, or the owner's domain) and the reachability probe. */
  private async runTunnel(fixed: tunnel.FixedTunnelRecord | null, mode: MacTunnelMode): Promise<{ url: string; sup: LinkSupervisor }> {
    let bin: string;
    try { bin = await (this.d.ensureBinary ?? (() => tunnel.ensureCloudflared({ home: this.home })))(); }
    catch (e) { throw Object.assign(new MacModeError('mac_binary_failed', `Could not get cloudflared: ${(e as Error).message}`), { cause: new tunnel.TunnelProgramError(e) }); }
    const make = this.d.makeSupervisor ?? ((so, ev) => new tunnel.TunnelSupervisor(so, ev));
    let current = false;
    let sup: LinkSupervisor | null = null;
    sup = make({ bin, macDir: this.macDir, phonePort: this.port!, fixed, lease: null, confirm: true, serverPid: this.d.serverPid ?? process.pid }, {
      onUrl: (url, restarted) => {
        if (!current || this.sup !== sup || !restarted) return;
        this.recordPid();
        this.url = url;
        this.d.setPublicOrigin(new URL(url).origin);
        this.emit('url', { url, restarted: true });
        // A quick restart is a new address: the phone signs in again from a new QR.
        if (mode === 'quick') { try { this.d.notify(this.words().newAddressTitle, this.words().newAddress); } catch { /* best-effort */ } }
      },
      onGiveUp: (why) => { if (current && this.sup === sup) this.lost(`the ${mode} tunnel gave up (${why})`); },
    });
    let url: string;
    try { url = (await sup.start()).url; }
    catch (e) { try { await sup.stop(); } catch { /* gone */ } throw Object.assign(new MacModeError('mac_tunnel_failed', `The tunnel did not start: ${(e as Error).message}`), { cause: e }); }
    const quick = { firstAskAfterMs: tunnel.QUICK_DNS_GRACE_MS, budgetMs: tunnel.QUICK_PROBE_BUDGET_MS };
    const probe = this.d.probe ?? ((u: string, n: string) => tunnel.probeReachable(u, n, { header: MAC_PROBE_HEADER, ...(mode === 'quick' ? quick : {}) }));
    if (!(await probe(url, this.nonce ?? '', { mode }))) {
      try { await sup.stop(); } catch { /* gone */ }
      throw new MacModeError('mac_probe_failed', 'The tunnel did not reach the phone listener.');
    }
    current = true;
    return { url, sup };
  }

  private setUp(url: string, mode: MacTunnelMode, transport: Transport, reason: FallbackReason | null): void {
    this.url = url;
    this.mode = mode;
    this.transport = transport;
    this.reason = transport === 'quick' ? reason : null;
    this.phase = 'up';
    this.lastErrorCode = null;
    this.failure = null;
    this.lostNoticed = false;
    this.d.setPublicOrigin(new URL(url).origin);
    this.d.setHostMode?.(mode);
    if (transport !== 'quick') { this.clearRetry(); this.retryDelay = 0; }
    this.syncExposure();
    this.armCheck();
    this.emit('up', this.status());
  }

  /** A run or pairing on a quick fallback of its dreamcontext.app address tries it again. */
  private armWinBack(): void {
    if (this.transport !== 'quick' || !this.reason || NO_RETRY.includes(this.reason)) return;
    if (this.fixedRecord() || !readIdentity(this.home) || !readEdgeRecord(this.home)) return;
    this.retryDelay = 0;
    this.scheduleRetry();
  }

  private toRetrying(keepDelay = false): void {
    this.phase = 'retrying';
    this.url = null;
    this.mode = null;
    this.transport = null;
    if (!keepDelay && !this.retryTimer) this.retryDelay = 0;
    if (this.reason && NO_RETRY.includes(this.reason) && !this.fixedRecord()) return;
    this.scheduleRetry();
  }

  private markLost(): void {
    this.clearCheck();
    this.transport = null;
    this.url = null;
    this.mode = null;
    this.d.setPublicOrigin(null);
  }

  /** The transport reported lost (keeper `down`, supervisor give-up, the check): retry (D3). */
  private lost(why: string): void {
    if (this.closed || this.phase === 'off') return;
    console.warn(`[phone-link] ${why}; trying again`);
    if (this.transport !== 'lease') this.sup = null;
    this.markLost();
    if (!this.reasons.size) { void this.enqueue(() => this.reconcile()); return; }
    this.phase = 'retrying';
    if (!this.lostNoticed) {
      this.lostNoticed = true;
      try { this.d.notify(this.words().linkLostTitle, this.words().linkLost); } catch { /* best-effort */ }
    }
    this.retryDelay = 0;
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.closed || !this.reasons.size) return;
    const ms = this.retryDelay || (this.d.retryMs ?? KEEPER_RETRY_MS);
    this.retryDelay = Math.min(ms * 2, KEEPER_RETRY_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retrying = this.retry().finally(() => { this.retrying = null; });
    }, ms);
    this.retryTimer.unref?.();
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /** One attempt: the same transport again (keeper: drop then want; own domain: a fresh
   *  cloudflared). On a quick fallback the quick tunnel serves until the fixed one is up. */
  private retry(): Promise<void> {
    return this.enqueue(async () => {
      if (this.closed || !this.reasons.size) return;
      if (this.phase === 'up' && this.transport !== 'quick') return;
      if (this.port === null || this.phase !== 'up') { await this.bringUp(); return; }
      // On quick: win the fixed address back.
      if (this.kHeld) await this.dropKeeper();
      const fixed = await this.tryFixed(true);
      if (!fixed) { this.scheduleRetry(); return; }
      const old = this.sup;
      this.sup = fixed.sup ?? null;
      try { await old?.stop(); } catch { /* gone */ }
      this.setUp(fixed.url, fixed.mode, fixed.transport, null);
      console.warn('[phone-link] the permanent address is open again; the quick tunnel stopped');
      try { this.d.notify(this.words().addressBackTitle, this.words().addressBack(new URL(fixed.url).hostname)); } catch { /* best-effort */ }
    });
  }

  private armCheck(): void {
    this.clearCheck();
    this.checkTimer = setInterval(() => this.check(), this.d.checkMs ?? PHONE_LINK_CHECK_MS);
    this.checkTimer.unref?.();
  }

  private clearCheck(): void {
    if (this.checkTimer) clearInterval(this.checkTimer);
    this.checkTimer = null;
  }

  /** An up link's own tunnel must run under it; the registered projects follow the registry. */
  check(): void {
    if (this.phase !== 'up') return;
    this.syncExposure();
    if (this.transport === 'lease') return;
    const sup = this.sup;
    if (sup && sup.running !== false) return;
    this.lost(`the ${this.mode} tunnel is gone (${sup ? 'stopped' : 'no supervisor'})`);
  }

  /** The crash record of the link's own cloudflared: its pid, or no file. Best-effort. */
  private recordPid(): void {
    const pid = this._sup?.pid ?? null;
    try {
      if (pid) writeStoreJson(this.home, LINK_TUNNEL_FILE, { serverPid: this.d.serverPid ?? process.pid, pid } satisfies LinkTunnelRecord);
      else removeStoreFile(this.home, LINK_TUNNEL_FILE);
    } catch (e) { console.warn(`[phone-link] the tunnel's crash record was not written (${(e as Error)?.message ?? String(e)})`); }
  }

  private async stopSupervisor(): Promise<void> {
    const sup = this.sup;
    this.sup = null;
    try { await sup?.stop(); } catch { /* gone */ }
  }

  private async dropKeeper(): Promise<void> {
    if (!this.kHeld) return;
    this.kHeld = false;
    if (this.transport === 'lease') this.transport = null;
    try { await this.keeper().drop('handsfree'); }
    catch (e) { console.warn(`[phone-link] letting go of the lease failed (${codeOf(e)})`); }
  }

  private keeper(): LeaseKeeper {
    const k = this.d.keeper();
    if (!this.keeperSubbed) {
      this.keeperSubbed = true;
      k.on('down', () => { if (this.kHeld && this.transport === 'lease') this.lost('the lease ended'); });
      k.on('up', (e) => {
        if (!this.kHeld || this.attempting) return;
        if (this.transport === 'lease') {
          if (!e.restarted) return;
          this.url = e.url;
          this.d.setPublicOrigin(new URL(e.url).origin);
          this.emit('url', { url: e.url, restarted: true });
          return;
        }
        // The keeper's own (App-host) retry brought the base back while the link waited: up, no churn.
        if (this.phase === 'retrying') this.setUp(e.url, 'lease', 'lease', null);
      });
    }
    return k;
  }

  private projects(): string[] {
    try { return [...new Set(this.d.listProjects().filter((v) => typeof v === 'string' && v))]; } catch { return []; }
  }

  private setExposure(names: string[]): void {
    this.exposed = [...names];
    this.d.setExposedVaults?.(names);
  }

  /** Only a real change bumps the exposure epoch (it cuts App owner sessions and file grants, D9). */
  private syncExposure(): void {
    if (this.port === null) return;
    const now = this.projects();
    if (now.length === this.exposed.length && now.every((v) => this.exposed.includes(v))) return;
    this.setExposure(now);
  }

  private releaseAwake(): void {
    if (this.touchTimer) clearTimeout(this.touchTimer);
    this.touchTimer = null;
    if (!this.awakeHeld) return;
    this.awakeHeld = false;
    try { this.d.awake?.release(PHONE_LINK_HOLD_ID); } catch { /* best-effort */ }
  }

  /** No reason left: everything the link added goes. `gone`: phone-held chats let go and the
   *  phone's tabs move to the desktop (D5's link-down form). */
  private async bringDown(gone: boolean): Promise<void> {
    this.clearRetry();
    this.clearCheck();
    this.clearPairing();
    const wasUp = this.port !== null;
    const vaults = [...this.exposed];
    if (gone && wasUp) { try { this.d.releasePhoneSessions?.(); } catch { /* best-effort */ } }
    await this.stopSupervisor();
    await this.dropKeeper();
    if (this.port !== null) { try { await this.d.stopListener(); } catch { /* gone */ } }
    this.port = null;
    this.nonce = null;
    this.url = null;
    this.mode = null;
    this.transport = null;
    this.reason = null;
    this.phase = 'off';
    this.d.setPublicOrigin(null);
    this.d.setProbeNonce(null);
    this.d.setHostMode?.(null);
    if (wasUp) this.setExposure([]); else this.exposed = [];
    this.releaseAwake();
    this.emit('down', this.status());
    if (gone && wasUp && vaults.length) {
      try { await this.d.landPhoneTabs?.(vaults, { waitMs: 2_000 }); } catch { /* best-effort */ }
    }
  }
}
