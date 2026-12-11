/**
 * Mac mode's orchestrator: one per desktop server process.
 *
 *   start  = preflight (setup done, `sudo -n` works)
 *            → phone listener → cloudflared (pinned) → reachability probe → power → state
 *   stop   = (Return) phone sessions let go (4401, children detach) → every Mac device revoked
 *            → the phone's tabs land on the desktop → tunnel + watchdog stop → phone listener
 *            stop → power restored → state cleared
 *
 * Nothing transfers and nothing locks: the work never leaves this laptop. The tunnel never
 * closes on its own (owner decision); only Return closes it. `state.json` lets the next boot
 * clean up after a crash (an orphaned cloudflared, sleep still disabled, LPM still forced).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import {
  HEAT_HOT, MAC_BATTERY_FLOOR_PERCENT, MAC_BATTERY_POLL_MS, MAC_LOGIN_TOKEN_PARAM, MAC_PROBE_HEADER,
  type MacAddressInfo, type MacAddressReason, type MacBattery, type MacDevice, type MacErrorCode, type MacOpenedBy, type MacPhase, type MacPhonePayload,
  type MacStatus, type MacThermal, type MacThermalState, type MacTunnelMode,
} from './contract.js';
import { chooseAddress, reasonOfEdgeCode, type FallbackReason } from './address.js';
import { EdgeClient, EdgeError, type WakeKeyPublic } from './edge-client.js';
import { deleteEdgeRecord, deleteIdentity, EDGE_FILE, ensureIdentity, IDENTITY_FILE, IdentityUnreadableError, readEdgeRecord, readIdentity, removeStoreFile, storeFileExists, writeEdgeRecord } from './identity.js';
import { removeLeaseFiles } from './lease.js';
import { KEEPER_PROBE_BUDGET_MS, KEEPER_RETRY_MAX_MS, KEEPER_RETRY_MS, LeaseKeeper } from './lease-keeper.js';
import * as power from './power.js';
import { readMacPrefs, writeMacPrefs } from './prefs.js';
import { StandbySocket, type StandbyOptions } from './standby.js';
import * as thermal from './thermal.js';
import * as tunnel from './tunnel.js';
import { checkWake, WAKE_NONCES_FILE } from './wake.js';
import type { HandsfreeChannel, HandsfreeEvent, StartedVia } from '../../telegram/contract.js';

export class MacModeError extends Error {
  /** `detail`: the edge's own code on a register/release refusal (never shown raw). */
  constructor(readonly code: MacErrorCode, message: string, readonly detail?: string) { super(message); this.name = 'MacModeError'; }
}

/** The lease tunnel must reach the phone listener within this (D9 `lease_unreachable`). */
export const LEASE_PROBE_BUDGET_MS = KEEPER_PROBE_BUDGET_MS;

export interface MacState {
  on: boolean;
  serverPid: number;
  tunnelPid: number | null;
  tunnelBin: string | null;
  startedAt: string;
  priorLpm: power.LpmBySource | null;
  sleepDisabledByUs: boolean;
  url: string | null;
  mode: MacTunnelMode;
  /** Who opened the run (G12); absent = `mac` (a state written before this field). */
  openedBy?: MacOpenedBy;
  /** A phone-opened run: the device that woke it. */
  wokenBy?: { deviceLabel: string };
  /** The dreamcontext.app path failed in this start and it runs on quick (D9). */
  addressReason?: FallbackReason;
  /** The exposed projects (every registered one at start, D18), for REPORTING (`status`) and for
   *  boot recovery to land their phone tabs on the desktop. Never re-exposed: a crash ends it. */
  exposedVaults?: string[];
  /** The thermal governor's ledger: a crash leaves it here and boot recovery releases it. */
  clamped?: thermal.LedgerEntry[];
  /** The run's Bag mode, for REPORTING only: boot recovery releases `clamped` whatever it says. */
  bagMode?: boolean;
  /** `telegram` = power only (no listener, no tunnel), started from a Telegram tap; absent/`full`
   *  = today's hands-free (W2, plan "Hands-free from Telegram"). */
  channel?: HandsfreeChannel;
  /** Written ONLY when the hub started this run after an authorized Telegram tap (E3): streaming
   *  to that bot is derived from it while the live session is on. Never from an HTTP body. */
  startedVia?: StartedVia;
  /** An end that is not the app going away (the owner's Return, a give-up, a Telegram end) began:
   *  written before its first await, so a boot that finds this state never starts the run again. */
  ending?: true;
}

/** The tick's marker (F4): it announced this run's end after a dead server (`{startedAt}`). */
export function telegramEndedPathOf(home: string = homedir()): string { return join(macDirOf(home), 'telegram-ended.json'); }

/** The SIGTERM path's release budget: the desktop shell SIGKILLs the server 1.5 s after SIGTERM. */
export const MAC_SHUTDOWN_RELEASE_DEADLINE_MS = 800;

/** How often a run on its own tunnel (quick, or the owner's domain) checks that it still runs. */
export const MAC_TUNNEL_CHECK_MS = 15_000;

/** The run's own tunnel as the session holds it; `running` (a real supervisor has it) is false
 *  once that tunnel was stopped or gave up. */
type RunSupervisor = Pick<tunnel.TunnelSupervisor, 'start' | 'stop' | 'pid' | 'url'> & { readonly running?: boolean };

/** The auth store's surface the session needs (the Mac HandsfreeAuth). */
export interface MacAuthLike {
  store: {
    passphraseVerifier: unknown;
    /** The passphrase was minted by the owner's tap (C4): a device it pairs is kept. */
    passphraseOwnerMinted: boolean;
    setPassphrase(v: never, o?: { ownerMinted?: boolean }): { generation: number };
    /** Every device (release, registration, "Hepsini çıkar", a passphrase change). */
    revokeAll(): number;
    /** Session devices only (every Return, boot recovery): kept devices stay paired (C4). */
    revokeSessionDevices(): number;
    revokeDeviceByListId(listId: string): number;
    listDevices(): Array<{ id: string; label: string; createdAt: number; lastSeen: number; kept: boolean; pairedVia: 'qr' | 'passphrase'; wake: boolean }>;
    deviceCount(): number;
    wakeKeys(): WakeKeyPublic[];
    wakeKeyByKid(kid: string): { jwk: WakeKeyPublic['jwk']; label: string } | null;
  };
  issueLoginToken(o?: { ownerMinted?: boolean }): string;
  clearLoginToken(): void;
}

/** The standby socket as the session drives it (standby.ts). */
export type StandbyLike = Pick<StandbySocket, 'start' | 'stop' | 'running'>;

export interface MacSessionDeps {
  home?: string;
  serverPid?: number;
  auth: () => MacAuthLike;
  /** Every registered project whose folder exists, read at start (D18). */
  listProjects?: () => string[];
  /** The edge client (edge-client.ts); the verify seam points it at a local fake edge. */
  edgeClient?: () => EdgeClient;
  /** The process's lease keeper (C2). Absent = the session builds one from its own seams
   *  (`edgeClient`, `ensureBinary`, `makeSupervisor`, `probe`, the pid seams); read it back with
   *  {@link MacSession.leaseKeeper} so the process still has exactly one. */
  keeper?: LeaseKeeper;
  makeStandby?: (o: StandbyOptions) => StandbyLike;
  /** The phone listener's host mode (the login page's branch, C5): null while off. */
  setHostMode?: (mode: MacTunnelMode | null) => void;
  hashPassphrase: (p: string) => Promise<unknown>;
  generatePassphrase: () => string;
  startListener: () => Promise<{ port: number }>;
  stopListener: () => Promise<void>;
  /** The phone listener's public origin / probe value / chip source (phone-origin.ts). */
  setPublicOrigin: (origin: string | null) => void;
  setProbeNonce: (nonce: string | null) => void;
  setPhoneSource: (src: (() => MacPhonePayload) | null) => void;
  /** The project the phone may see and reach (phone-origin.ts); null when Mac mode is off. */
  setExposedVaults?: (names: readonly string[]) => void;
  /** Return semantics on the chat registry: phone-held sessions let go, nothing cut. */
  releasePhoneSessions: () => number;
  /** Return semantics on the rosters: the phone's tabs of each exposed project move into the
   *  desktop's tab list (agent-sessions.ts `landPhoneRosterOnDesktop`). How many landed. */
  landPhoneTabs?: (vaults: readonly string[], o: { waitMs: number }) => Promise<number>;
  notify: (title: string, body: string) => void;
  powerRun?: power.PowerRunner;
  /** Battery poll interval; defaults to MAC_BATTERY_POLL_MS (the verify seam shortens it). */
  batteryPollMs?: number;
  /** Thermal governor seams: the spawn runner (osascript, ps, taskpolicy), the poll interval,
   *  the thermal reading, and a filter on which processes may be slowed (the verify's burners). */
  thermalRun?: thermal.ThermalRun;
  thermalPollMs?: number;
  readThermal?: () => Promise<MacThermalState | null>;
  thermalFilter?: (row: thermal.HeavyRow) => boolean;
  /** The first very-hot reading of a run (serious/critical): the phone push. Returns how many
   *  devices it targeted; 0 (no phone subscribed yet) consumes nothing, the next one retries. */
  onHeat?: (s: MacThermalState, run: { bagMode: boolean; startedAt: string }) => number;
  ensureBinary?: () => Promise<string>;
  setupFixedTunnel?: typeof tunnel.setupFixedTunnel;
  makeSupervisor?: (o: ConstructorParameters<typeof tunnel.TunnelSupervisor>[0], e: tunnel.SupervisorEvents) => RunSupervisor;
  probe?: (url: string, nonce: string, o?: { mode: MacTunnelMode }) => Promise<boolean>;
  installSudoers?: (user: string) => Promise<'ok' | 'cancelled' | 'failed'>;
  removeSudoers?: () => Promise<'ok' | 'cancelled' | 'failed'>;
  sudoersInstalled?: () => boolean;
  /** `ps -o command= -p <pid>` (crash recovery's kill-match). */
  commandOf?: (pid: number) => string;
  isAlive?: (pid: number) => boolean;
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  platform?: NodeJS.Platform;
  /** The clock (epoch ms): how old a `power-pending.json` is. Defaults to Date.now. */
  now?: () => number;
  /** First wait before a run on a quick fallback tries its permanent address again (tests);
   *  doubles up to {@link KEEPER_RETRY_MAX_MS}. Defaults to {@link KEEPER_RETRY_MS}. */
  leaseRetryMs?: number;
  /** How often an on run checks its own tunnel (tests). Defaults to {@link MAC_TUNNEL_CHECK_MS}. */
  tunnelCheckMs?: number;
}

/** Fallback reasons a later try cannot change while this dreamcontext runs: no retry. */
const NO_LEASE_RETRY: readonly FallbackReason[] = ['banned', 'client_too_old'];

function macDirOf(home: string): string { return join(home, '.dreamcontext', 'handsfree-mac'); }
export function statePathOf(home: string = homedir()): string { return join(macDirOf(home), 'state.json'); }

export function readMacState(home: string = homedir()): MacState | null {
  try {
    const s = JSON.parse(readFileSync(statePathOf(home), 'utf8')) as Partial<MacState>;
    if (s && s.on === true && Number.isInteger(s.serverPid)) return s as MacState;
  } catch { /* none */ }
  return null;
}

function writeState(home: string, s: MacState): void {
  const p = statePathOf(home);
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  renameSync(tmp, p);
}

function clearState(home: string): void {
  rmSync(statePathOf(home), { force: true });
  rmSync(telegramEndedPathOf(home), { force: true });
}

/**
 * A phone run the app's own going-away ended (a quit, an update relaunch, a crash), to be started
 * again by the next boot: the installed phone app's fixed link keeps working across restarts
 * (owner 8 Dec, rule 4xdphrpy7v). Written by the SIGTERM path; a crash leaves `state.json`, which
 * says the same. A Return the owner pressed (or any other end) removes it: only he turns it off.
 */
export function resumePathOf(home: string = homedir()): string { return join(macDirOf(home), 'resume.json'); }

interface ResumeIntent { exposedVaults: string[]; bagMode?: boolean }

/** A run the next boot may start again: a phone run (not power-only, not one a Telegram tap
 *  started, whose bot is told it ended) that no Return or other end had begun to close. */
function resumable(s: MacState): boolean {
  return (s.channel ?? 'full') === 'full' && !s.startedVia && s.ending !== true;
}

function writeResume(home: string, r: ResumeIntent): void {
  try {
    const p = resumePathOf(home);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ exposedVaults: r.exposedVaults, ...(typeof r.bagMode === 'boolean' ? { bagMode: r.bagMode } : {}) }), { mode: 0o600 });
    renameSync(tmp, p);
  } catch (err) { console.warn(`[handsfree-mac] could not remember to resume: ${(err as Error)?.message ?? err}`); }
}

function readResume(home: string): ResumeIntent | null {
  try {
    const r = JSON.parse(readFileSync(resumePathOf(home), 'utf8')) as Partial<ResumeIntent> | null;
    if (r && Array.isArray(r.exposedVaults)) {
      return { exposedVaults: r.exposedVaults.filter((v): v is string => typeof v === 'string'), ...(typeof r.bagMode === 'boolean' ? { bagMode: r.bagMode } : {}) };
    }
  } catch { /* none */ }
  return null;
}

function clearResume(home: string): void {
  try { rmSync(resumePathOf(home), { force: true }); } catch { /* gone */ }
}

/** The tick's marker for this state, if it already announced its end (F4, F6). */
export function readTelegramEnded(home: string = homedir()): string | null {
  try {
    const v = JSON.parse(readFileSync(telegramEndedPathOf(home), 'utf8')) as { startedAt?: unknown };
    return typeof v.startedAt === 'string' ? v.startedAt : null;
  } catch { return null; }
}

/**
 * Power an end could not restore (sudo refused, pmset failed): kept here, like the thermal
 * pending file, and retried at the next start and the next boot. Without it a failed restore
 * was swallowed, the state cleared, and the Mac stayed sleepless with nothing left to retry.
 */
export function powerPendingPathOf(home: string = homedir()): string { return join(macDirOf(home), 'power-pending.json'); }

interface PowerPending { priorLpm: power.LpmBySource | null; at: string }

/** A pending restore older than this is never re-applied: a week on, the Mac's power settings
 *  are whatever its owner has lived with (or set by hand) since, and forcing a week-old Low
 *  Power Mode back would be a surprise, not a repair. */
export const POWER_PENDING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const isLpmValue = (v: unknown): boolean => v === 0 || v === 1 || v === null || v === undefined;

/** The writer's shape (`writePowerPending`), or null: anything else is never guessed at. */
function parsePowerPending(raw: string): PowerPending | null {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { priorLpm, at } = v as Record<string, unknown>;
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return null;
  if (priorLpm === null || priorLpm === undefined) return { priorLpm: null, at };
  if (typeof priorLpm !== 'object' || Array.isArray(priorLpm)) return null;
  const { battery, ac } = priorLpm as Record<string, unknown>;
  if (!isLpmValue(battery) || !isLpmValue(ac)) return null;
  return { priorLpm: { battery: (battery ?? null) as 0 | 1 | null, ac: (ac ?? null) as 0 | 1 | null }, at };
}

/** `power-pending.json` → `power-pending.<why>-<stamp>.json` in the same folder: kept and
 *  named, never deleted, so nothing retries it and the owner can still read it. Null when the
 *  rename failed (the file then stays where it was). */
function setPowerPendingAside(path: string, why: 'corrupt' | 'stale', nowMs: number): string | null {
  const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-');
  // A rename onto an earlier set-aside would overwrite it: the next free name instead.
  let aside = join(dirname(path), `power-pending.${why}-${stamp}.json`);
  for (let n = 2; existsSync(aside); n++) aside = join(dirname(path), `power-pending.${why}-${stamp}-${n}.json`);
  try { renameSync(path, aside); return aside; } catch { return null; }
}

const POWER_BY_HAND = 'If this Mac does not sleep with its lid closed, run "sudo pmset -a disablesleep 0" in Terminal, and set Low Power Mode back in System Settings > Battery.';

function writePowerPending(home: string, priorLpm: power.LpmBySource | null): void {
  try {
    const p = powerPendingPathOf(home);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ priorLpm, at: new Date().toISOString() } satisfies PowerPending), { mode: 0o600 });
    renameSync(tmp, p);
  } catch { /* the state file still carries it until it is cleared */ }
}

/** What an end did: a step that failed is said, never claimed. */
export interface MacEnd { revoked: boolean; powerRestored: boolean; /** Kept devices stay paired (C4). */ keptStay?: boolean }

export function endedBody(lead: string, end: MacEnd): string {
  const done = ['the tunnel is closed'];
  const failed: string[] = [];
  if (end.revoked) done.push(end.keptStay ? 'phones paired for this session only are signed out (the installed app stays paired)' : 'every phone is signed out');
  else failed.push('the phones could not be signed out: open Hands-free on this Mac and press Revoke all');
  if (end.powerRestored) done.push('sleep is allowed again');
  else failed.push('sleep could not be allowed again yet: dreamcontext retries the next time it starts');
  const list = done.length > 1 ? `${done.slice(0, -1).join(', ')} and ${done[done.length - 1]}` : done[0];
  return `${lead} ${list[0].toUpperCase()}${list.slice(1)}.${failed.length ? ` But ${failed.join(', and ')}.` : ''}`;
}

const defaultAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const defaultCommandOf = (pid: number): string => {
  try { return execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
};

export class MacSession {
  private phase: MacPhase = 'off';
  private supervisor: RunSupervisor | null = null;
  private tunnelCheckTimer: NodeJS.Timeout | null = null;
  private battery: power.BatteryWatch | null = null;
  private governor: thermal.ThermalGovernor | null = null;
  /** The Return in progress: a second stop (Return, then quitting the app) waits for it. */
  private stopping: Promise<void> | null = null;
  private state: MacState | null = null;
  private lastError: MacErrorCode | null = null;
  /** The projects this run exposes (chosen at start). */
  private vaults: string[] = [];
  /** This run's Bag mode (chosen at start); null while off. */
  private bagMode: boolean | null = null;
  /** What the last end did, for the notification that reports it. */
  private lastEnd: MacEnd = { revoked: true, powerRestored: true };
  /** This run's very-hot push went out to at least one phone (reset at every start). */
  private heatPushed = false;
  private heatWarned = false;
  /** The tunnel gave up while start was still arming: start ends Mac mode once it is on. */
  private gaveUpWhileStarting = false;
  private readonly home: string;
  /** Hands-free events for the Telegram hub (D2, E3, E4): `ended` for EVERY channel. */
  private listeners = new Set<(e: HandsfreeEvent) => void>();
  /** A boot recovery's `ended`, held until a listener is there (the hub starts after it, D2). */
  private heldEvents: HandsfreeEvent[] = [];
  /** Why the next stop happens, and whether it carried the owner key (set by the caller). */
  private stopWhy: { reason: string; keyed: boolean } | null = null;
  /** Who is opening the run being started (G12), before its state exists. */
  private openingBy: MacOpenedBy | null = null;
  /** A power-only run is being upgraded in place to a phone-opened one (C7). */
  private upgrading: Promise<string> | null = null;
  /** The `startedVia` a running upgrade replaced (auto dropped): restored if it fails, and
   *  what a give-up of the upgraded run falls back to (a power-only run again). */
  private upgradedFrom: StartedVia | null = null;
  private standby: StandbyLike | null = null;
  private edge: EdgeClient | null = null;
  /** The phone listener's port while a run is up. */
  private phonePort: number | null = null;
  /** The keeper (C2): it owns the dreamcontext.app lease and its cloudflared. */
  private keeperInst: LeaseKeeper | null = null;
  /** This run holds the keeper's `handsfree` reason (its address is the lease). */
  private leaseHeld = false;
  /** This run's phone probe nonce (the listener answers it), for a later lease try. */
  private runNonce: string | null = null;
  /** Bumped by every phone bring-up: a lease try of an earlier run never touches a later one's reason. */
  private runGen = 0;
  /** The next try of the permanent address while the run is on its quick fallback. */
  private leaseRetryTimer: NodeJS.Timeout | null = null;
  private leaseRetryDelay = 0;
  /** A lease try in flight (tests await it). */
  private leaseRetrying: Promise<void> | null = null;

  constructor(private readonly d: MacSessionDeps) {
    this.home = d.home ?? homedir();
  }

  private client(): EdgeClient {
    if (!this.edge) this.edge = this.d.edgeClient ? this.d.edgeClient() : new EdgeClient({});
    return this.edge;
  }

  get macDir(): string { return macDirOf(this.home); }

  /** The process's lease keeper (C2): the one owner of the dreamcontext.app lease. */
  leaseKeeper(): LeaseKeeper {
    if (this.keeperInst) return this.keeperInst;
    const probe = this.d.probe;
    const k = this.d.keeper ?? new LeaseKeeper({
      home: this.home, serverPid: this.d.serverPid ?? process.pid, client: () => this.client(),
      ensureBinary: this.d.ensureBinary, makeSupervisor: this.d.makeSupervisor,
      ...(probe ? { probe: (t: tunnel.ProbeTarget) => probe(t.url, t.nonce, { mode: 'lease' }) } : {}),
      isAlive: this.d.isAlive, commandOf: this.d.commandOf, kill: this.d.kill,
    });
    this.keeperInst = k;
    // The lease of a hands-free run ended under it (the tunnel gave up): as the supervisor's give-up.
    k.on('down', () => { if (this.leaseHeld) { this.leaseHeld = false; this.tunnelGaveUp(); } });
    // cloudflared restarted inside the lease (an ingress change): the address is the same.
    k.on('up', (e) => {
      if (!this.leaseHeld || !e.restarted) return;
      this.d.setPublicOrigin(new URL(e.url).origin);
      if (this.state) { this.state = { ...this.state, url: e.url }; writeState(this.home, this.state); }
      if (this.state?.startedVia) this.emit({ type: 'url', origin: new URL(e.url).origin, startedVia: this.state.startedVia });
    });
    return k;
  }
  isOn(): boolean { return this.phase !== 'off'; }

  /** The live run's `startedVia`, only while it is ON (F3): never read from disk. */
  get startedVia(): StartedVia | null {
    return this.phase === 'on' ? this.state?.startedVia ?? null : null;
  }
  get channel(): HandsfreeChannel | null {
    return this.phase === 'off' ? null : this.state?.channel ?? 'full';
  }

  /** Subscribe to hands-free events; a held boot `ended` is delivered at once. */
  onEvent(fn: (e: HandsfreeEvent) => void): () => void {
    this.listeners.add(fn);
    for (const e of this.heldEvents.splice(0)) this.emit(e);
    return () => { this.listeners.delete(fn); };
  }

  private emit(e: HandsfreeEvent): void {
    if (!this.listeners.size) { this.heldEvents.push(e); return; }
    for (const fn of [...this.listeners]) {
      try { fn(e); } catch { /* a listener's failure is its own */ }
    }
  }
  /** The thermal governor's last reading (`null` while it is not running). Read by dictation to
   *  unload its model while the Mac is hot, without taking a second reading. */
  thermalState(): string | null { return this.governor?.snapshot().state ?? null; }

  /** Mac mode runs on macOS only: `status().supported` tells the panel, and setup, start and
   *  the fixed address refuse anywhere else before they touch sudo, a tunnel or cloudflared. */
  get supported(): boolean { return (this.d.platform ?? process.platform) === 'darwin'; }

  private assertMacOs(): void {
    if (!this.supported) throw new MacModeError('mac_unsupported_platform', 'Mac mode runs on macOS only.');
  }

  private sudoersInstalled(): boolean {
    return this.d.sudoersInstalled ? this.d.sudoersInstalled() : existsSync(power.SUDOERS_PATH);
  }

  status(): MacStatus {
    const fixed = tunnel.readFixedRecord(this.macDir);
    const edge = readEdgeRecord(this.home);
    const b = this.battery?.last ?? { percent: null, charging: true };
    const store = this.d.auth().store;
    const on = this.phase !== 'off' && this.state;
    return {
      supported: this.supported,
      phase: this.phase,
      setup: { sudoers: this.sudoersInstalled(), passphrase: !!store.passphraseVerifier, passphraseKept: !!store.passphraseVerifier && store.passphraseOwnerMinted === true },
      mode: this.state?.mode ?? (fixed ? 'fixed' : edge ? 'lease' : 'quick'),
      openedBy: on ? this.state!.openedBy ?? 'mac' : this.phase === 'starting' ? this.openingBy : null,
      ...(on && this.state!.wokenBy ? { wokenBy: { ...this.state!.wokenBy } } : {}),
      address: edge ? { slug: edge.slug, hostname: edge.hostname } : null,
      addressReason: on ? (this.state!.addressReason ?? null) as MacAddressReason | null : null,
      fixedHostname: fixed?.hostname ?? null,
      url: this.state?.url ?? null,
      startedAt: this.state?.startedAt ?? null,
      battery: { percent: b.percent, charging: b.charging },
      sleepAllowed: this.battery?.sleepAllowed ?? false,
      deviceCount: this.d.auth().store.deviceCount(),
      lastError: this.lastError,
      exposedVaults: [...this.vaults],
      thermal: this.governor?.snapshot() ?? { state: null, slowed: 0 },
      // While on: the run's own mode, not the file it was started from.
      bagMode: this.phase !== 'off' && this.bagMode !== null ? this.bagMode : readMacPrefs(this.home).bagMode,
    };
  }

  /** Every governor reading: the first very-hot one of a run pushes the phone (once a device
   *  was actually targeted). Never throws: the governor's tick goes on. */
  private onHeatReading(level: MacThermalState | null): void {
    if (this.heatPushed || !this.d.onHeat || !this.state || !level || !(HEAT_HOT as readonly string[]).includes(level)) return;
    let targeted = 0;
    try {
      targeted = this.d.onHeat(level, { bagMode: this.bagMode === true, startedAt: this.state.startedAt });
    } catch (err) {
      if (!this.heatWarned) { this.heatWarned = true; console.warn('[handsfree-mac] heat push failed:', (err as Error)?.message ?? err); }
      targeted = 0;
    }
    this.heatPushed = targeted > 0;
  }

  private thermalReleaseOpts(): Omit<thermal.ReleaseOpts, 'deadline'> {
    return { run: this.d.thermalRun ?? thermal.defaultThermalRun, uid: process.getuid?.() ?? -1, home: this.home, serverPid: this.d.serverPid ?? process.pid };
  }

  /** Release what an earlier run could not (`thermal-pending.json`). Never throws. */
  async releasePendingThermal(): Promise<void> {
    try { await thermal.releasePendingThermal({ ...this.thermalReleaseOpts(), path: thermal.thermalPendingPathOf(this.home) }); } catch { /* never blocks */ }
  }

  /** Restore what an earlier end could not (`power-pending.json`). True when nothing is left
   *  pending. A file that is not the writer's shape, or older than {@link POWER_PENDING_MAX_AGE_MS},
   *  is never applied: it is set aside (renamed, never deleted) and reported, so no boot retries
   *  it forever. Never throws. */
  async releasePendingPower(): Promise<boolean> {
    const path = powerPendingPathOf(this.home);
    try {
      let raw = '';
      try { raw = readFileSync(path, 'utf8'); } catch { if (!existsSync(path)) return true; }
      const nowMs = (this.d.now ?? Date.now)();
      const pending = parsePowerPending(raw);
      if (!pending) return this.setPendingPowerAside(path, 'corrupt', nowMs);
      if (nowMs - Date.parse(pending.at) > POWER_PENDING_MAX_AGE_MS) return this.setPendingPowerAside(path, 'stale', nowMs, pending.at);
      await power.restorePower(pending.priorLpm, this.d.powerRun);
      rmSync(path, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  /** A pending file that must not be applied: kept under a new name, logged, and the owner told
   *  what was not restored and what to do by hand. True when it is no longer pending. */
  private setPendingPowerAside(path: string, why: 'corrupt' | 'stale', nowMs: number, at?: string): boolean {
    const aside = setPowerPendingAside(path, why, nowMs);
    const kept = aside ? `kept as ${aside}` : 'and it could not be moved aside, so the next start asks again';
    const lead = why === 'corrupt'
      ? 'An earlier Mac mode end left power settings dreamcontext could not read, so nothing was restored.'
      : `An earlier Mac mode end could not restore this Mac's power settings, and that was over a week ago (${(at ?? '').slice(0, 10)}), so they were not restored now.`;
    console.warn(`[handsfree-mac] ${why === 'corrupt' ? 'unreadable' : 'stale (over 7 days)'} power-pending.json not applied, ${kept}`);
    try { this.d.notify('Hands-free: old sleep settings not restored', `${lead} ${POWER_BY_HAND}`); } catch { /* logged above */ }
    return aside !== null;
  }

  /** The tunnel gave up: nothing on the phone can press Return, so end Mac mode as Return does. */
  private endAfterGiveUp(): void {
    // Neither branch may reject: an unhandled rejection takes the whole server down with it.
    void this.stop({ reason: 'tunnel', keyed: true }).then(() => {
      this.lastError = 'mac_tunnel_failed';
      try {
        this.d.notify('Hands-free ended: the tunnel stopped', endedBody('Your phone could not reach this Mac any more, so Mac mode ended.', this.lastEnd));
      } catch (err) { console.warn(`[handsfree-mac] could not post the tunnel give-up notice: ${(err as Error)?.message ?? String(err)}`); }
    }, (err: unknown) => {
      this.lastError = 'mac_tunnel_failed';
      console.warn(`[handsfree-mac] the tunnel gave up and ending Mac mode failed: ${(err as Error)?.message ?? String(err)}`);
      try {
        this.d.notify('Hands-free: Mac mode did not fully end', 'The tunnel stopped, but ending Mac mode failed part way, so this Mac may still be kept awake. Press Return in Hands-free on this Mac, or quit and reopen dreamcontext to finish ending it.');
      } catch { /* logged above */ }
    });
  }

  devices(): MacDevice[] {
    return this.d.auth().store.listDevices().map((x) => ({
      id: x.id, label: x.label, createdAt: new Date(x.createdAt).toISOString(),
      kept: x.kept, pairedVia: x.pairedVia, lastSeen: new Date(x.lastSeen).toISOString(), wake: x.wake,
    }));
  }

  /** "Çıkar" on one device (by the list's short id). How many went. */
  revokeDevice(listId: string): number {
    return this.d.auth().store.revokeDeviceByListId(listId);
  }

  /** "Çanta modu" under "Gelişmiş": the remembered choice the next start uses (a wake
   *  included). A running run keeps its own until Return. */
  setBagPref(bagMode: boolean): void {
    writeMacPrefs(this.home, { bagMode });
  }

  /**
   * Setup: the sudoers drop-in (ONE admin prompt, skipped when already there) and, unless one
   * exists or `newPassphrase`, a fresh passphrase. Returns the passphrase ONCE (only its scrypt
   * verifier is stored), or null when an existing one was kept.
   */
  async setup(o: { newPassphrase?: boolean; ownerMinted?: boolean } = {}): Promise<{ passphrase: string | null }> {
    this.assertMacOs();
    if (!this.sudoersInstalled()) {
      const user = userInfo().username;
      const r = await (this.d.installSudoers ?? ((u: string) => power.installSudoers(u, this.d.powerRun)))(user);
      if (r === 'cancelled') throw new MacModeError('mac_admin_cancelled', 'The administrator prompt was cancelled.');
      if (r !== 'ok') throw new MacModeError('mac_sudo_missing', 'Could not install the sleep permission.');
    }
    let passphrase: string | null = null;
    if (o.newPassphrase || !this.d.auth().store.passphraseVerifier) passphrase = await this.setPassword({ ownerMinted: o.ownerMinted === true });
    return { passphrase };
  }

  /** A new passphrase (shown once): bumps the generation and signs every Mac device out.
   *  `ownerMinted` only from the owner's tap (the route's D16 gate): a device it pairs is kept. */
  async setPassword(o: { ownerMinted?: boolean } = {}): Promise<string> {
    const p = this.d.generatePassphrase();
    this.d.auth().store.setPassphrase(await this.d.hashPassphrase(p) as never, { ownerMinted: o.ownerMinted === true });
    return p;
  }

  /** The QR's URL: the tunnel address + a fresh one-time token (older tokens die). */
  mintQr(o: { ownerMinted?: boolean } = {}): string {
    const url = this.state?.url;
    if (this.phase !== 'on' || !url) throw new MacModeError('mac_not_on', 'Mac mode is not on.');
    return `${url}/login?${MAC_LOGIN_TOKEN_PARAM}=${this.d.auth().issueLoginToken({ ownerMinted: o.ownerMinted === true })}`;
  }

  /** "Hepsini çıkar": every Mac device signed out (phone sockets 4401, phone-held turns cut). */
  revokeAll(): number {
    this.d.auth().clearLoginToken();
    return this.d.auth().store.revokeAll();
  }

  /** Start Mac mode. `vaults` omitted = every registered project whose folder exists, read now
   *  (D18); given = a narrowing the route already checked against the registry. `bagMode`
   *  (omitted = the remembered choice) is remembered once the preflight passes, even when the
   *  tunnel then fails. `openedBy` is `mac` unless the caller is the wake (`phone`) or the owner's
   *  pairing tap (`pairing`) (G12). The gate is synchronous: a second start (a re-sent wake, two
   *  taps) while one is still in its preflight is refused, never run twice. */
  async start(opts: { vaults?: string[]; bagMode?: boolean; startedVia?: StartedVia; openedBy?: MacOpenedBy; wokenBy?: { deviceLabel: string } } = {}): Promise<MacStatus> {
    if (this.phase !== 'off' || this.openingBy) throw new MacModeError('mac_already_on', 'Mac mode is already on.');
    const openedBy: MacOpenedBy = opts.openedBy === 'phone' || opts.openedBy === 'pairing' ? opts.openedBy : 'mac';
    this.openingBy = openedBy;
    try {
      return await this.startRun(opts, openedBy);
    } finally {
      this.openingBy = null;
    }
  }

  private async startRun(opts: { vaults?: string[]; bagMode?: boolean; startedVia?: StartedVia; wokenBy?: { deviceLabel: string } }, openedBy: MacOpenedBy): Promise<MacStatus> {
    await this.releasePendingThermal();
    await this.releasePendingPower();
    this.gaveUpWhileStarting = false;
    const vaults = this.exposedList(opts.vaults);
    this.assertMacOs();
    if (!this.d.auth().store.passphraseVerifier || !this.sudoersInstalled()) throw new MacModeError('mac_not_setup', 'Set Mac mode up first.');
    const run = this.d.powerRun;
    if (!(await power.sudoWorks(run))) throw new MacModeError('mac_sudo_missing', 'The sleep permission is missing; run setup again.');
    const bagMode = typeof opts.bagMode === 'boolean' ? opts.bagMode : readMacPrefs(this.home).bagMode;
    writeMacPrefs(this.home, { bagMode });
    this.phase = 'starting';
    this.lastError = null;
    const nonce = randomBytes(16).toString('hex');
    let armed: power.LpmBySource | null = null;
    let sleepDisabled = false;
    try {
      this.vaults = vaults;
      this.bagMode = bagMode;
      const up = await this.bringUpPhone(nonce, vaults);
      this.d.setHostMode?.(up.mode);
      this.heatPushed = false;
      this.heatWarned = false;
      // State BEFORE power, so a crash right after arming is still repaired at the next boot.
      this.state = {
        on: true, serverPid: this.d.serverPid ?? process.pid, tunnelPid: this.supervisor?.pid ?? null, tunnelBin: up.bin,
        startedAt: new Date().toISOString(), priorLpm: null, sleepDisabledByUs: true, url: up.url, mode: up.mode,
        openedBy, ...(openedBy === 'phone' && opts.wokenBy ? { wokenBy: { deviceLabel: opts.wokenBy.deviceLabel } } : {}),
        ...(up.reason ? { addressReason: up.reason } : {}),
        exposedVaults: [...vaults], bagMode, channel: 'full',
        ...(opts.startedVia ? { startedVia: { scope: opts.startedVia.scope, target: opts.startedVia.target } } : {}),
      };
      writeState(this.home, this.state);
      this.governor = this.fullGovernor(bagMode);
      this.governor.start();
      sleepDisabled = true;
      armed = await power.armPower(run);
      this.state = { ...this.state, priorLpm: armed };
      writeState(this.home, this.state);
      this.battery = new power.BatteryWatch({
        floorPercent: MAC_BATTERY_FLOOR_PERCENT, intervalMs: this.d.batteryPollMs ?? MAC_BATTERY_POLL_MS, run,
        onFloor: (r) => {
          if (this.state) { this.state = { ...this.state, sleepDisabledByUs: false }; writeState(this.home, this.state); }
          this.d.notify('Hands-free: battery low', `Battery at ${r.percent ?? '?'}%. This Mac may sleep again when its lid is closed.`);
          this.emit({ type: 'batteryFloor', ...(this.state?.startedVia ? { startedVia: this.state.startedVia } : {}) });
        },
      });
      this.battery.start();
      this.setPhoneSource(bagMode);
      this.phase = 'on';
      if (this.gaveUpWhileStarting) {
        this.gaveUpWhileStarting = false;
        this.endAfterGiveUp();
      } else {
        this.emit({ type: 'started', channel: 'full', ...(this.state?.startedVia ? { startedVia: this.state.startedVia } : {}) });
        this.armLeaseRetry();
        this.armTunnelCheck();
      }
      return this.status();
    } catch (e) {
      this.lastError = e instanceof MacModeError ? e.code : 'mac_tunnel_failed';
      await this.teardown(armed, sleepDisabled);
      throw e;
    }
  }

  /** The projects a run exposes: the given narrowing, else every registered project (D18). */
  private exposedList(given?: string[]): string[] {
    const src = Array.isArray(given) ? given : (this.d.listProjects?.() ?? []);
    return [...new Set(src.filter((v) => typeof v === 'string' && v))];
  }

  /** The full run's thermal governor (Bag mode clamps; Normal only reads). */
  private fullGovernor(bagMode: boolean): thermal.ThermalGovernor {
    return new thermal.ThermalGovernor({
      serverPid: this.d.serverPid ?? process.pid, home: this.home, run: this.d.thermalRun,
      readThermal: this.d.readThermal, pollMs: this.d.thermalPollMs, filter: this.d.thermalFilter,
      clamp: bagMode,
      onState: (level) => this.onHeatReading(level),
      onChange: (clamped) => { if (this.state) { this.state = { ...this.state, clamped }; writeState(this.home, this.state); } },
    });
  }

  private setPhoneSource(bagMode: boolean): void {
    this.d.setPhoneSource(() => ({
      mode: 'mac', battery: { ...(this.battery?.last ?? { percent: null, charging: true }) }, sleepAllowed: this.battery?.sleepAllowed ?? false,
      thermal: this.governor?.snapshot() ?? { state: null, slowed: 0 },
      bagMode, startedAt: this.state?.startedAt ?? null,
    }));
  }

  /** The supervisor's events, the same for every run (a start, an upgrade, a re-lease). */
  private supervisorEvents(): tunnel.SupervisorEvents {
    return {
      onUrl: (url, restarted) => {
        this.d.setPublicOrigin(new URL(url).origin);
        if (this.state) { this.state = { ...this.state, url, tunnelPid: this.supervisor?.pid ?? null }; writeState(this.home, this.state); }
        // The BARE origin, never a login token (plan "Telegram + link").
        if (restarted && this.state?.startedVia) this.emit({ type: 'url', origin: new URL(url).origin, startedVia: this.state.startedVia });
        // A lease or an own domain keeps its hostname across a restart: nothing to sign in again.
        if (restarted && this.state?.mode === 'quick') this.d.notify('Hands-free: new address', 'The tunnel restarted. Show the new QR on your Mac to sign the phone in again.');
      },
      onGiveUp: () => this.tunnelGaveUp(),
    };
  }

  /** The run's tunnel (its own, or the keeper's lease) gave up for good. */
  private tunnelGaveUp(): void {
    // Handled once, whichever path brought it (the supervisor, the keeper's `down`, the check):
    // the check must not fire again while the end or the power-only fallback is under way.
    this.clearTunnelCheck();
    this.lastError = 'mac_tunnel_failed';
    this.d.setPublicOrigin(null);
    if (this.state) { this.state = { ...this.state, url: null, tunnelPid: null }; writeState(this.home, this.state); }
    // Left armed, the Mac would stay sleepless with Low Power Mode forced and the
    // governor running, and the phone that could press Return can no longer reach it.
    // An upgraded run falls back to the power-only run it was (C7 build note).
    if (this.upgrading || this.phase === 'starting') this.gaveUpWhileStarting = true;
    else if (this.phase === 'on') {
      if (this.upgradedFrom) this.fallBackToPowerOnly();
      else this.endAfterGiveUp();
    }
  }

  /**
   * The phone half of a run (shared by `start` and `upgrade`): the listener, cloudflared, then
   * the address D9 picks. The dreamcontext.app path's failure (any edge refusal, the lease tunnel
   * not up and reachable within {@link LEASE_PROBE_BUDGET_MS}) falls back to quick inside the
   * same call, with its reason; an own domain or quick failure throws as today.
   */
  private async bringUpPhone(nonce: string, vaults: string[]): Promise<{ url: string; mode: MacTunnelMode; bin: string; reason: FallbackReason | null }> {
    this.d.setExposedVaults?.(vaults);
    this.d.setProbeNonce(nonce);
    this.runNonce = nonce;
    const { port } = await this.d.startListener();
    this.phonePort = port;
    let bin: string;
    try { bin = await (this.d.ensureBinary ?? (() => tunnel.ensureCloudflared({ home: this.home })))(); }
    catch (e) { throw new MacModeError('mac_binary_failed', `Could not get cloudflared: ${(e as Error).message}`); }
    const fixed = tunnel.readFixedRecord(this.macDir);
    const identity = fixed ? null : readIdentity(this.home);
    const edge = identity ? readEdgeRecord(this.home) : null;
    let choice = chooseAddress({ fixed, edge });
    let reason: FallbackReason | null = null;
    if (choice.kind === 'lease' && identity) {
      // The keeper owns the lease and its cloudflared (C2): this run only holds its reason. From
      // here the reason is this run's: an earlier run's lease try no longer drops it.
      this.runGen += 1;
      try {
        this.d.setPublicOrigin(`https://${choice.edge.hostname}`);
        const url = await this.leaseKeeper().want('handsfree', { phonePort: port, probeNonce: nonce });
        this.leaseHeld = true;
        this.d.setPublicOrigin(new URL(url).origin);
        return { url, mode: 'lease', bin, reason: null };
      } catch (e) {
        reason = e instanceof EdgeError ? reasonOfEdgeCode(e.code, e.status) : 'lease_unreachable';
        // The edge's code is logged, never shown raw (address.ts).
        console.warn(`[handsfree-mac] the dreamcontext.app address did not open (${e instanceof EdgeError ? e.code : (e as Error).message}); a quick tunnel instead`);
        this.d.setPublicOrigin(null);
        await this.releaseLease(true);
        this.gaveUpWhileStarting = false;
        choice = chooseAddress({ fixed, edge, failed: reason });
      }
    }
    const own = choice.kind === 'own' ? choice.fixed : null;
    const mode: MacTunnelMode = own ? 'fixed' : 'quick';
    const url = await this.runTunnel({ bin, port, fixed: own }, nonce, mode);
    return { url, mode, bin, reason };
  }

  /** One supervised cloudflared of the run's own (quick, or the owner's domain) and the
   *  reachability probe; throws a {@link MacModeError}. A lease's tunnel is the keeper's. */
  private async runTunnel(o: { bin: string; port: number; fixed: tunnel.FixedTunnelRecord | null }, nonce: string, mode: MacTunnelMode): Promise<string> {
    const make = this.d.makeSupervisor ?? ((so, e) => new tunnel.TunnelSupervisor(so, e));
    this.supervisor = make({
      bin: o.bin, macDir: this.macDir, phonePort: o.port, fixed: o.fixed, lease: null, serverPid: this.d.serverPid ?? process.pid,
    }, this.supervisorEvents());
    let url: string;
    try { url = (await this.supervisor.start()).url; }
    catch (e) { throw new MacModeError('mac_tunnel_failed', `The tunnel did not start: ${(e as Error).message}`); }
    // An own domain's record exists since setup; a quick one appears seconds after its URL.
    const quick = { firstAskAfterMs: tunnel.QUICK_DNS_GRACE_MS, budgetMs: tunnel.QUICK_PROBE_BUDGET_MS };
    const budget = mode === 'quick' ? quick : {};
    const probe = this.d.probe ?? ((u: string, n: string) => tunnel.probeReachable(u, n, { header: MAC_PROBE_HEADER, ...budget }));
    if (!(await probe(url, nonce, { mode }))) throw new MacModeError('mac_probe_failed', 'The tunnel did not reach the phone listener.');
    return url;
  }

  private async stopSupervisor(): Promise<void> {
    try { await this.supervisor?.stop(); } catch { /* gone */ }
    this.supervisor = null;
  }

  /**
   * This run lets go of the keeper's `handsfree` reason (D4): the base record goes at the edge
   * (bounded, the Return AC); the tunnel and every App host stay while Apps want them, else the
   * whole lease ends as before. `force` drops it even before the run held it (a failed start).
   * Never rejects.
   */
  private async releaseLease(force = false): Promise<void> {
    if (!this.leaseHeld && !force) return;
    this.leaseHeld = false;
    if (!this.keeperInst && !force) return;
    try { await this.leaseKeeper().drop('handsfree'); }
    catch (e) { console.warn(`[handsfree-mac] letting go of the lease failed (${(e as Error)?.message ?? String(e)})`); }
  }

  // ─── The permanent address won back while the run is on (quick fallback) ───────

  /** The run is on a quick fallback of its dreamcontext.app address for a reason a later try can
   *  change: the address is worth trying again. */
  private leaseRetryWanted(): boolean {
    const s = this.state;
    return this.phase === 'on' && !this.upgrading && s?.channel === 'full' && s.mode === 'quick'
      && !!s.addressReason && !NO_LEASE_RETRY.includes(s.addressReason) && this.phonePort !== null
      && !tunnel.readFixedRecord(this.macDir) && !!readIdentity(this.home) && !!readEdgeRecord(this.home);
  }

  /** A run that came up on its quick fallback tries the permanent address again by itself, the
   *  wait doubling from {@link KEEPER_RETRY_MS} to {@link KEEPER_RETRY_MAX_MS}. A failed lease
   *  must never need a Return to come back: the phone holds the permanent address. */
  private armLeaseRetry(): void {
    this.clearLeaseRetry();
    if (!this.leaseRetryWanted()) return;
    this.leaseRetryDelay = this.d.leaseRetryMs ?? KEEPER_RETRY_MS;
    this.scheduleLeaseRetry();
  }

  private scheduleLeaseRetry(): void {
    if (this.leaseRetryTimer || !this.leaseRetryWanted()) return;
    const ms = this.leaseRetryDelay;
    this.leaseRetryDelay = Math.min(ms * 2, KEEPER_RETRY_MAX_MS);
    this.leaseRetryTimer = setTimeout(() => {
      this.leaseRetryTimer = null;
      this.leaseRetrying = this.retryLease().finally(() => { this.leaseRetrying = null; });
    }, ms);
    this.leaseRetryTimer.unref?.();
  }

  private clearLeaseRetry(): void {
    if (this.leaseRetryTimer) clearTimeout(this.leaseRetryTimer);
    this.leaseRetryTimer = null;
  }

  /** Tests: the lease try in flight, if any. */
  settleLeaseRetry(): Promise<void> { return this.leaseRetrying ?? Promise.resolve(); }

  /**
   * One try: the keeper leases the base record and probes the phone listener through it while
   * the quick tunnel keeps serving. Up: the run moves onto the permanent address (the quick
   * tunnel stops; no phone is signed out, the permanent host's cookies were never touched).
   * Not up: the reason is let go again and the next try waits longer. Never rejects.
   */
  private async retryLease(): Promise<void> {
    if (!this.leaseRetryWanted()) return;
    const phonePort = this.phonePort!;
    const gen = this.runGen;
    let url: string;
    try {
      url = await this.leaseKeeper().want('handsfree', { phonePort, probeNonce: this.runNonce });
    } catch (e) {
      console.warn(`[handsfree-mac] the dreamcontext.app address is still not open (${e instanceof EdgeError ? e.code : (e as Error)?.message ?? String(e)}); trying again later`);
      // A newer run holds the keeper's one reason now: its own, never this try's to drop.
      if (gen !== this.runGen) return;
      await this.releaseLease(true);
      this.scheduleLeaseRetry();
      return;
    }
    // A newer run started meanwhile: the reason (and the lease) are its own now.
    if (gen !== this.runGen) return;
    // Return (or anything else) came while the lease was being made: it is not this run's any more.
    if (!this.leaseRetryWanted() || this.phonePort !== phonePort) { await this.releaseLease(true); return; }
    this.leaseHeld = true;
    await this.stopSupervisor();
    const origin = new URL(url).origin;
    this.d.setPublicOrigin(origin);
    this.d.setHostMode?.('lease');
    if (this.state) {
      const { addressReason: _r, ...rest } = this.state;
      this.state = { ...rest, url, mode: 'lease', tunnelPid: null };
      writeState(this.home, this.state);
    }
    console.warn('[handsfree-mac] the dreamcontext.app address is open again; the quick tunnel stopped');
    if (this.state?.startedVia) this.emit({ type: 'url', origin, startedVia: this.state.startedVia });
    try { this.d.notify('Hands-free: permanent address back', `${new URL(url).hostname} works again. The temporary address is closed.`); } catch { /* best-effort */ }
  }

  // ─── The run's own tunnel must run while the run says on ─────────────────────

  private armTunnelCheck(): void {
    this.clearTunnelCheck();
    const t = setInterval(() => this.checkTunnel(), this.d.tunnelCheckMs ?? MAC_TUNNEL_CHECK_MS);
    t.unref?.();
    this.tunnelCheckTimer = t;
  }

  private clearTunnelCheck(): void {
    if (this.tunnelCheckTimer) clearInterval(this.tunnelCheckTimer);
    this.tunnelCheckTimer = null;
  }

  /**
   * A run that says on must have its own tunnel (quick, or the owner's domain) running under it.
   * One left on with that tunnel stopped (7 Dec: the panel and the phone kept a trycloudflare
   * address that answered 530, its cloudflared gone) ends as a give-up does, so the owner sees
   * the truth and the next start gets a working address. A lease is the keeper's (its `down`
   * covers it); a power-only run has no tunnel; an upgrade or a lease switch is mid-change.
   */
  checkTunnel(): void {
    const s = this.state;
    // Disarmed = a give-up is already being handled (or the run's phone half is gone).
    if (!this.tunnelCheckTimer) return;
    if (this.phase !== 'on' || this.upgrading || this.stopping || this.leaseHeld || !s || s.channel === 'telegram' || s.mode === 'lease') return;
    const sup = this.supervisor;
    if (sup && sup.running !== false) return;
    console.warn(`[handsfree-mac] the run's ${s.mode} tunnel is gone while the run was on (${sup ? 'stopped' : 'no supervisor'}); ending the run`);
    this.tunnelGaveUp();
  }

  /** What `bringUpPhone` added (the power half untouched): the listener, the tunnel, the exposure. */
  private async teardownPhone(): Promise<void> {
    this.clearLeaseRetry();
    this.clearTunnelCheck();
    this.runNonce = null;
    this.d.setPhoneSource(null);
    await this.stopSupervisor();
    try { await this.d.stopListener(); } catch { /* gone */ }
    this.phonePort = null;
    this.d.setPublicOrigin(null);
    this.d.setProbeNonce(null);
    this.d.setHostMode?.(null);
    this.d.setExposedVaults?.([]);
    this.vaults = [];
  }

  // ─── The power-only run upgraded in place (C7) ────────────────────────────────

  /**
   * A wake while a Telegram power-only run is on: the SAME run becomes a full phone-opened one.
   * No stop, no teardown, no `restorePower` (G14): the power stays armed, the battery watch runs.
   * Resolves to the wake's ack (`starting`, or `refused:<code>` when the upgrade failed, the
   * power-only run then exactly as it was, `auto` restored). Awaited only by tests: the wake
   * acks `starting` at once.
   */
  upgrade(o: { openedBy: 'phone'; wokenBy?: { deviceLabel: string } }): Promise<string> {
    if (this.upgrading) return this.upgrading;
    if (this.phase !== 'on' || this.state?.channel !== 'telegram') return Promise.resolve('refused:mac_not_on');
    const p = this.runUpgrade(o).finally(() => { this.upgrading = null; });
    this.upgrading = p;
    return p;
  }

  private async runUpgrade(o: { wokenBy?: { deviceLabel: string } }): Promise<string> {
    const via = this.state?.startedVia ?? null;
    this.upgradedFrom = via;
    // First: Telegram's own auto rule (autoRun) no longer applies to this run.
    if (this.state && via) { this.state = { ...this.state, startedVia: { scope: via.scope, target: via.target } }; writeState(this.home, this.state); }
    this.gaveUpWhileStarting = false;
    const nonce = randomBytes(16).toString('hex');
    try {
      if (!this.d.auth().store.passphraseVerifier) throw new MacModeError('mac_not_setup', 'Set Mac mode up first.');
      const vaults = this.exposedList();
      const bagMode = readMacPrefs(this.home).bagMode;
      this.vaults = vaults;
      const up = await this.bringUpPhone(nonce, vaults);
      if (this.phase !== 'on' || !this.state) throw new MacModeError('mac_not_on', 'The run ended during the upgrade.');
      this.d.setHostMode?.(up.mode);
      if (bagMode) {
        // The power-only governor only reads; Bag mode's clamping governor replaces it.
        const old = this.governor;
        this.governor = this.fullGovernor(true);
        old?.halt();
        if (old) void old.releaseAll({}).then((left) => thermal.addPendingThermal(thermal.thermalPendingPathOf(this.home), left), () => {});
        this.governor.start();
      }
      this.bagMode = bagMode;
      const { addressReason: _r, wokenBy: _w, ...rest } = this.state;
      this.state = {
        ...rest, channel: 'full', url: up.url, mode: up.mode, tunnelPid: this.supervisor?.pid ?? null, tunnelBin: up.bin,
        exposedVaults: [...vaults], bagMode, openedBy: 'phone',
        ...(o.wokenBy ? { wokenBy: { deviceLabel: o.wokenBy.deviceLabel } } : {}),
        ...(up.reason ? { addressReason: up.reason } : {}),
      };
      writeState(this.home, this.state);
      this.setPhoneSource(bagMode);
      this.emit({ type: 'started', channel: 'full', ...(this.state.startedVia ? { startedVia: this.state.startedVia } : {}) });
      if (this.gaveUpWhileStarting) { this.gaveUpWhileStarting = false; this.fallBackToPowerOnly(); }
      else { this.armLeaseRetry(); this.armTunnelCheck(); }
      return 'starting';
    } catch (e) {
      const code = e instanceof MacModeError ? e.code : 'mac_tunnel_failed';
      await this.teardownPhone();
      await this.releaseLease();
      this.upgradedFrom = null;
      this.lastError = code;
      // The power-only run stays exactly as it was, `auto` restored.
      if (this.state) {
        const { startedVia: _s, ...rest } = this.state;
        this.state = { ...rest, ...(via ? { startedVia: via } : {}) };
        writeState(this.home, this.state);
      }
      return `refused:${code}`;
    }
  }

  /** An upgraded run's tunnel gave up: back to the power-only run it was (never a full end). */
  private fallBackToPowerOnly(): void {
    void (async () => {
      try { this.d.releasePhoneSessions(); } catch { /* best-effort */ }
      try { this.d.auth().clearLoginToken(); this.d.auth().store.revokeSessionDevices(); } catch { /* best-effort */ }
      try { await this.d.landPhoneTabs?.(this.vaults, { waitMs: 2_000 }); } catch { /* best-effort */ }
      await this.teardownPhone();
      await this.releaseLease();
      const via = this.upgradedFrom;
      this.upgradedFrom = null;
      if (this.state) {
        const { openedBy: _o, wokenBy: _w, addressReason: _r, startedVia: _s, ...rest } = this.state;
        this.state = { ...rest, channel: 'telegram', url: null, tunnelPid: null, tunnelBin: null, mode: 'quick', exposedVaults: [], ...(via ? { startedVia: via } : {}) };
        writeState(this.home, this.state);
      }
      this.d.notify('Hands-free: phone link closed', 'The tunnel stopped, so the phone link closed. This Mac stays awake for Telegram as before.');
    })().catch((err: unknown) => {
      console.warn(`[handsfree-mac] falling back to the power-only run failed: ${(err as Error)?.message ?? String(err)}`);
      this.endAfterGiveUp();
    });
  }

  // ─── Who the run belongs to (C7) ──────────────────────────────────────────────

  /*
   * Writing on the Mac closes no run (7 Dec). It used to close a run the phone or the pairing
   * tap opened; he uses the phone and the Mac at once, so every message on the Mac shut the
   * phone out, the phone woke it again and ran into the edge's one-wake-a-minute limit ("çok
   * sık denendi"), and a pairing waiting for its permanent address vanished under him. Only
   * Return (or "Vazgeç" in the panel) ends a run.
   */

  /**
   * A phone signed in (`onMacSignIn`, subscribed once by the route module). A pairing run whose
   * phone is now linked is the owner's own run from here on (`mac`). A phone-opened run is left
   * as it is.
   */
  phoneSignedIn(): void {
    if (this.phase !== 'on' || this.state?.openedBy !== 'pairing') return;
    this.state = { ...this.state, openedBy: 'mac' };
    writeState(this.home, this.state);
  }

  // ─── Wake, standby, the address (D7, D13) ─────────────────────────────────────

  /**
   * A wake frame from the standby socket: the Mac's own checks first (wake.ts, never trusting
   * the edge), then by state. Resolves to the ack's `result`.
   */
  async handleWake(raw: unknown): Promise<string> {
    const edge = readEdgeRecord(this.home);
    if (!edge) return 'refused:wake_foreign_slug';
    const store = this.d.auth().store;
    const nowS = this.d.now ? Math.floor(this.d.now() / 1000) : undefined;
    const v = checkWake(raw, { home: this.home, slug: edge.slug, lookup: (kid) => store.wakeKeyByKid(kid), nowS });
    if (!v.ok) return `refused:${v.code}`;
    if (!this.supported || !store.passphraseVerifier || !this.sudoersInstalled()) return 'refused:wake_not_setup';
    const wokenBy = { deviceLabel: v.label };
    if (this.stopping) { try { await this.stopping; } catch { /* ended either way */ } }
    if (this.upgrading || this.openingBy || this.phase === 'starting') return 'starting';
    if (this.phase === 'on') {
      if (this.state?.channel === 'telegram') {
        this.notifyPhoneOpened(v.label);
        void this.upgrade({ openedBy: 'phone', wokenBy });
        return 'starting';
      }
      return this.state?.mode === 'lease' ? 'already_on' : 'on_quick';
    }
    if (this.phase !== 'off') return 'starting';
    this.notifyPhoneOpened(v.label);
    void this.start({ openedBy: 'phone', wokenBy }).catch((e: unknown) => {
      console.warn(`[handsfree-mac] a phone-opened start failed: ${e instanceof MacModeError ? e.code : (e as Error)?.message ?? String(e)}`);
    });
    return 'starting';
  }

  /** Every phone open is told on the Mac (D7). */
  private notifyPhoneOpened(label: string): void {
    try { this.d.notify(`Hands-free telefondan açıldı: ${label}`, "Kapatmak için Mac'te Dönüş'e bas."); } catch { /* best-effort */ }
  }

  /**
   * The standby socket (D7): on while this Mac has an address, no own domain, and at least one
   * kept device with a wake key; off otherwise. Called at boot, after register/release, and
   * whenever the wake keys change.
   */
  syncStandby(): void {
    const identity = readIdentity(this.home);
    const edge = readEdgeRecord(this.home);
    const want = !!identity && !!edge && !tunnel.readFixedRecord(this.macDir) && this.d.auth().store.wakeKeys().length > 0;
    if (!want || !identity || !edge) { void this.shutdownStandby(); return; }
    // The base record is held while the standby runs: a phone's wake then only restarts
    // cloudflared instead of waiting for a fresh record to route (66 s measured, 150-200 s seen).
    void this.leaseKeeper().setStandby?.(true).catch(() => undefined);
    if (this.standby?.running) return;
    const o: StandbyOptions = {
      url: this.client().boxUrl(edge.slug), slug: edge.slug, identity,
      onWake: (frame) => this.handleWake(frame),
      onReady: () => { void this.publishDevices(); },
    };
    this.standby = (this.d.makeStandby ?? ((so: StandbyOptions) => new StandbySocket(so)))(o);
    this.standby.start();
  }

  /** Stops the standby; resolves once the keeper let go of the base record (callers may ignore it). */
  shutdownStandby(): Promise<void> {
    try { this.standby?.stop(); } catch { /* gone */ }
    this.standby = null;
    return this.keeperInst?.setStandby?.(false).catch(() => undefined) ?? Promise.resolve();
  }

  /** The kept devices' wake keys to the edge (the whole list; an empty one clears it). */
  async publishDevices(): Promise<boolean> {
    const identity = readIdentity(this.home);
    const edge = readEdgeRecord(this.home);
    if (!identity || !edge) return false;
    try { await this.client().publishDevices(identity, edge.slug, Date.now(), this.d.auth().store.wakeKeys()); return true; }
    catch (e) { console.warn(`[handsfree-mac] publishing the wake keys failed (${e instanceof EdgeError ? e.code : (e as Error).message})`); return false; }
  }

  /** A wake key was set or a device holding one went: publish, then decide the standby again. */
  wakeKeysChanged(): void {
    void this.publishDevices();
    this.syncStandby();
  }

  /** GET address: registered, and the registration offer (D13). */
  async address(): Promise<MacAddressInfo> {
    const edge = readEdgeRecord(this.home);
    const identity = readIdentity(this.home);
    if (edge && identity) return { registered: true, slug: edge.slug, hostname: edge.hostname, offer: false };
    if (!this.supported || tunnel.readFixedRecord(this.macDir)) return { registered: false, offer: false };
    // An address this Mac already holds is never offered again: the pairing tap would register it
    // without asking (MacPanel), and a fresh key is a fresh address (6 Dec). Offered only when its
    // key is readable (the edge answers the same slug again) or nothing was ever registered.
    if (!identity && this.heldAddressUnreadable()) return { registered: false, offer: false };
    const up = await this.client().health(3_000);
    return up ? { registered: false, offer: true } : { registered: false, offer: false, edgeDown: true };
  }

  /**
   * Register this Mac (D13, an owner act the route gates): the identity, `register`, `edge.json`,
   * every earlier device out, a new owner-minted passphrase shown once. A repeat returns the
   * existing address without a passphrase. A refusal keeps no new identity and leaves the
   * passphrase alone (`mac_register_failed`, `detail` = the edge's code).
   */
  async register(): Promise<{ slug: string; hostname: string; passphrase: string | null }> {
    this.assertMacOs();
    const existing = readEdgeRecord(this.home);
    if (existing && readIdentity(this.home)) return { slug: existing.slug, hostname: existing.hostname, passphrase: null };
    if (tunnel.readFixedRecord(this.macDir)) throw new MacModeError('mac_register_failed', 'An own domain is set up: remove it under "Gelişmiş" first.', 'own_domain');
    // The address this Mac holds stays; only "Adresi bırak" may end it (owner rule 4xdphrpy7v).
    if (!readIdentity(this.home) && this.heldAddressUnreadable()) {
      console.warn('[handsfree-mac] register refused: this Mac holds an address whose key cannot be read; it is kept');
      throw new MacModeError('mac_register_failed', 'This Mac already has a permanent address; it is kept. Use "Adresi bırak" to get a new one.', 'address_kept');
    }
    // On disk, not "readable now": a refused register deletes only a key it made itself.
    const hadIdentity = storeFileExists(this.home, IDENTITY_FILE);
    let identity;
    try { identity = ensureIdentity(this.home); }
    catch (e) {
      if (e instanceof IdentityUnreadableError) throw new MacModeError('mac_register_failed', 'This Mac already has a permanent address; it is kept.', 'address_kept');
      throw e;
    }
    let r: { slug: string; hostname: string };
    try { r = await this.client().register(identity); }
    catch (e) {
      if (!hadIdentity) deleteIdentity(this.home);
      const code = e instanceof EdgeError ? e.code : 'edge_error';
      throw new MacModeError('mac_register_failed', 'The permanent address could not be had right now.', code);
    }
    writeEdgeRecord(this.home, r.slug, r.hostname);
    // App hosts wanted before the address existed can be leased now.
    void this.leaseKeeper().addressChanged().catch(() => undefined);
    // Their cookies belong to a quick host and are dead anyway.
    try { this.d.auth().clearLoginToken(); this.d.auth().store.revokeAll(); } catch { /* the passphrase change below signs them out too */ }
    // Once the edge answered 201 the address stays even if this step fails (its own error).
    const passphrase = await this.setPassword({ ownerMinted: true });
    this.syncStandby();
    return { slug: r.slug, hostname: r.hostname, passphrase };
  }

  /**
   * This Mac once got an address it cannot use right now: `identity.json` is there but unreadable,
   * or `edge.json` is there without its key. Registering then would mint a NEW address by itself,
   * so both the offer and `register` refuse; "Adresi bırak" is the one way to a new address.
   */
  private heldAddressUnreadable(): boolean {
    return storeFileExists(this.home, IDENTITY_FILE) || storeFileExists(this.home, EDGE_FILE);
  }

  /** "Adresi bırak" (an owner act): the edge releases the slug (tombstoned), then the identity,
   *  `edge.json`, the lease files, the nonces and every device go. The edge must confirm. */
  async release(): Promise<void> {
    if (this.phase !== 'off' || this.openingBy) throw new MacModeError('mac_already_on', 'Press Return before changing the address.');
    const identity = readIdentity(this.home);
    const edge = readEdgeRecord(this.home);
    // App hosts live on this address: their lease ends first, and nothing re-leases until it is decided again.
    const keeper = this.leaseKeeper();
    await keeper.suspend();
    try {
      if (identity && edge) {
        try { await this.client().release(identity, edge.slug); }
        catch (e) {
          const code = e instanceof EdgeError ? e.code : 'edge_error';
          // Already gone at the edge (released or banned): nothing left to release there.
          if (code !== 'banned' && code !== 'not_found') throw new MacModeError('mac_release_failed', 'The address could not be released right now.', code);
        }
      }
      void this.shutdownStandby();
      removeLeaseFiles(this.home);
      removeStoreFile(this.home, WAKE_NONCES_FILE);
      deleteEdgeRecord(this.home);
      deleteIdentity(this.home);
      try { this.d.auth().clearLoginToken(); this.d.auth().store.revokeAll(); } catch { /* best-effort */ }
    } finally {
      void keeper.addressChanged().catch(() => undefined);
    }
  }

  /**
   * Telegram-only hands-free (W2): power only, started after an authorized Telegram tap. Needs the
   * sleep permission (not the passphrase); no listener, no tunnel, nothing exposed. State BEFORE
   * power, like `start`; thermal and battery watch as usual; `isOn()` consumers stay correct.
   */
  async startPowerOnly(startedVia: StartedVia): Promise<MacStatus> {
    if (this.phase !== 'off' || this.openingBy) throw new MacModeError('mac_already_on', 'Mac mode is already on.');
    await this.releasePendingThermal();
    await this.releasePendingPower();
    this.assertMacOs();
    if (!this.sudoersInstalled()) throw new MacModeError('mac_not_setup', 'Set Mac mode up first.');
    const run = this.d.powerRun;
    if (!(await power.sudoWorks(run))) throw new MacModeError('mac_sudo_missing', 'The sleep permission is missing; run setup again.');
    this.phase = 'starting';
    this.lastError = null;
    let armed: power.LpmBySource | null = null;
    let sleepDisabled = false;
    try {
      this.vaults = [];
      this.bagMode = false;
      this.heatPushed = false;
      this.heatWarned = false;
      this.state = {
        on: true, serverPid: this.d.serverPid ?? process.pid, tunnelPid: null, tunnelBin: null,
        startedAt: new Date().toISOString(), priorLpm: null, sleepDisabledByUs: true, url: null, mode: 'quick',
        exposedVaults: [], bagMode: false, channel: 'telegram',
        startedVia: { scope: startedVia.scope, target: startedVia.target, ...(startedVia.auto ? { auto: true as const } : {}) },
      };
      writeState(this.home, this.state);
      this.governor = new thermal.ThermalGovernor({
        serverPid: this.d.serverPid ?? process.pid, home: this.home, run: this.d.thermalRun,
        readThermal: this.d.readThermal, pollMs: this.d.thermalPollMs, filter: this.d.thermalFilter, clamp: false,
        onState: (level) => { this.onHeatReading(level); if (!this.heatWarned && level && (HEAT_HOT as readonly string[]).includes(level)) { this.heatWarned = true; this.emit({ type: 'heat', level, startedVia: this.state?.startedVia }); } },
        onChange: (clamped) => { if (this.state) { this.state = { ...this.state, clamped }; writeState(this.home, this.state); } },
      });
      this.governor.start();
      sleepDisabled = true;
      armed = await power.armPower(run);
      this.state = { ...this.state, priorLpm: armed };
      writeState(this.home, this.state);
      this.battery = new power.BatteryWatch({
        floorPercent: MAC_BATTERY_FLOOR_PERCENT, intervalMs: this.d.batteryPollMs ?? MAC_BATTERY_POLL_MS, run,
        onFloor: () => {
          if (this.state) { this.state = { ...this.state, sleepDisabledByUs: false }; writeState(this.home, this.state); }
          this.emit({ type: 'batteryFloor', ...(this.state?.startedVia ? { startedVia: this.state.startedVia } : {}) });
        },
      });
      this.battery.start();
      this.phase = 'on';
      this.emit({ type: 'started', channel: 'telegram', startedVia });
      return this.status();
    } catch (e) {
      this.lastError = e instanceof MacModeError ? e.code : 'mac_sudo_missing';
      this.stopWhy = { reason: 'failed', keyed: true };
      await this.teardown(armed, sleepDisabled);
      throw e;
    }
  }

  /** Return. Safe to call twice; every step runs even when an earlier one failed. `shutdown`
   *  (the server's SIGTERM path) bounds the thermal release by
   *  {@link MAC_SHUTDOWN_RELEASE_DEADLINE_MS}; what it could not release waits in the pending file. */
  async stop(o: { shutdown?: boolean; reason?: string; keyed?: boolean } = {}): Promise<void> {
    if (this.phase === 'off') return;
    if (!this.stopWhy) this.stopWhy = { reason: o.reason ?? (o.shutdown ? 'shutdown' : 'mac'), keyed: o.keyed ?? true };
    // A second stop never runs teardown again: the first one holds the governor and its ledger.
    if (this.stopping) return this.stopping;
    // The app going away is not the owner's Return: a phone run comes back at the next boot. Any
    // other end is on disk before the first await, so a kill mid-teardown never brings it back.
    if (o.shutdown && this.phase === 'on' && this.state && resumable(this.state)) writeResume(this.home, { exposedVaults: [...this.vaults], bagMode: this.bagMode ?? undefined });
    else {
      clearResume(this.home);
      if (this.state) { this.state = { ...this.state, ending: true }; writeState(this.home, this.state); }
    }
    // The shutdown budget counts from here (SIGTERM), not from the release itself.
    const releaseDeadlineAt = o.shutdown ? Date.now() + MAC_SHUTDOWN_RELEASE_DEADLINE_MS : undefined;
    this.phase = 'stopping';
    this.stopping = (async () => {
      // Planned: phone-held chats let go FIRST (4411 mode ended, detach), so the revocation cuts nothing.
      try { this.d.releasePhoneSessions(); } catch { /* best-effort */ }
      let revoked = true;
      let keptStay = false;
      // Session devices only (C4): a kept device (the installed app) stays paired across Returns.
      try {
        this.d.auth().clearLoginToken();
        this.d.auth().store.revokeSessionDevices();
        keptStay = this.d.auth().store.listDevices().some((x) => x.kept);
      } catch { revoked = false; }
      // Signed out, so no phone save can race it: what the phone had open lands on the desktop.
      try { await this.d.landPhoneTabs?.(this.vaults, { waitMs: o.shutdown ? 200 : 2_000 }); } catch { /* best-effort */ }
      const powerRestored = await this.teardown(this.state?.priorLpm ?? null, this.state?.sleepDisabledByUs ?? false, releaseDeadlineAt);
      this.lastEnd = { revoked, powerRestored, keptStay };
    })().finally(() => { this.stopping = null; });
    return this.stopping;
  }

  /** True when power is as it was before Mac mode (or was never touched). */
  private async teardown(prior: power.LpmBySource | null, sleepDisabled: boolean, releaseDeadlineAt?: number): Promise<boolean> {
    // No new clamp from here on; the release itself waits until power is restored.
    const governor = this.governor;
    this.governor = null;
    governor?.halt();
    this.battery?.stop();
    this.battery = null;
    await this.teardownPhone();
    this.upgradedFrom = null;
    // The lease ends at the edge beside the power restore, never ahead of it: a shutdown does
    // not wait for it (the next boot, or the edge's cron, ends what is left).
    const leaseDrop = this.releaseLease();
    this.bagMode = null;
    let powerRestored = true;
    if (sleepDisabled || prior) {
      try { await power.restorePower(prior, this.d.powerRun); } catch {
        powerRestored = false;
        this.lastError = this.lastError ?? 'mac_sudo_missing';
        // BEFORE clearState, like the thermal leftovers: the next start and boot retry it.
        writePowerPending(this.home, prior);
      }
    }
    if (governor) {
      let leftover: thermal.LedgerEntry[] = [];
      const deadlineMs = releaseDeadlineAt === undefined ? undefined : Math.max(0, releaseDeadlineAt - Date.now());
      try { leftover = await governor.releaseAll({ deadlineMs }); } catch { leftover = governor.entries(); }
      // BEFORE clearState: a kill between the two still leaves state.clamped for boot recovery.
      thermal.addPendingThermal(thermal.thermalPendingPathOf(this.home), leftover);
    }
    if (releaseDeadlineAt === undefined) await leaseDrop;
    const ended = this.state;
    clearState(this.home);
    this.state = null;
    this.phase = 'off';
    // EVERY end is announced (E3): the hub tells the bot that started it, if any.
    if (ended) {
      const why = this.stopWhy ?? { reason: 'failed', keyed: true };
      this.emit({ type: 'ended', channel: ended.channel ?? 'full', reason: why.reason, keyed: why.keyed, ...(ended.startedVia ? { startedVia: ended.startedVia } : {}) });
    }
    this.stopWhy = null;
    return powerRestored;
  }

  /**
   * Boot recovery (a desktop server start): a state left `on` by a server that is gone means a
   * crash. Kill its cloudflared ONLY if that pid still runs one of OUR pinned binaries, revoke
   * every Mac device, restore power, clear the state. Then a phone run the restart ended (a crash,
   * or the SIGTERM path's `resume.json`) starts again while a kept phone is paired; otherwise the
   * owner is told it ended. True when it repaired or resumed.
   */
  async recoverOnBoot(): Promise<boolean> {
    await this.releasePendingThermal();
    await this.releasePendingPower();
    const s = readMacState(this.home);
    if (s) {
      const alive = this.d.isAlive ?? defaultAlive;
      if (s.serverPid !== (this.d.serverPid ?? process.pid) && alive(s.serverPid)) return false;
    }
    // A phone run the app's going-away ended (SIGTERM's marker, or a crash's state) comes back.
    const marker = readResume(this.home);
    const intent = marker ?? (s && resumable(s) ? { exposedVaults: s.exposedVaults ?? [], bagMode: s.bagMode } : null);
    clearResume(this.home);
    const repaired = s ? await this.repairCrash(s) : null;
    if (intent && (await this.resumeRun(intent))) return true;
    if (repaired) this.d.notify('Hands-free ended', endedBody('dreamcontext closed while Mac mode was on.', repaired));
    else if (marker) this.d.notify('Hands-free did not come back', 'Mac mode was on when dreamcontext quit, and it could not start again. Press Start in Hands-free on this Mac.');
    return s !== null;
  }

  /**
   * Start again the phone run a restart ended, as the app's own start does (same address, the
   * projects it had that are still registered). Only while a kept device (the installed phone
   * app) is paired: with none, nobody could reach it. A start that fails stays off, logged.
   */
  private async resumeRun(intent: ResumeIntent): Promise<boolean> {
    if (this.phase !== 'off') return false;
    let kept = false;
    try { kept = this.d.auth().store.listDevices().some((x) => x.kept); } catch { /* none */ }
    if (!kept) return false;
    const registered = this.d.listProjects ? new Set(this.d.listProjects()) : null;
    const vaults = intent.exposedVaults.filter((v) => !registered || registered.has(v));
    if (!vaults.length) return false;
    try {
      // The dead server's keeper record is ended first (memoized): a lease opened before it would
      // overwrite that record and leave its cloudflared behind.
      try { await this.leaseKeeper().recoverOnBoot(); } catch { /* its own log */ }
      return (await this.start({ vaults, ...(typeof intent.bagMode === 'boolean' ? { bagMode: intent.bagMode } : {}) })).phase === 'on';
    } catch (e) {
      console.warn(`[handsfree-mac] resuming the phone run after the restart failed (${e instanceof MacModeError ? e.code : (e as Error)?.message ?? String(e)})`);
      return false;
    }
  }

  /** A crashed run's leftovers: its tunnel, session devices, phone tabs, power, thermal clamps, state. */
  private async repairCrash(s: MacState): Promise<{ revoked: boolean; powerRestored: boolean; keptStay: boolean }> {
    const alive = this.d.isAlive ?? defaultAlive;
    // The keeper's own record first (keeper.json: the fixed tunnel and its lease, C2); state.json's
    // tunnelPid is the quick fallback's. One recovery per record: a pid is never ended twice.
    let keeperKilled: number[] = [];
    try { keeperKilled = (await this.leaseKeeper().recoverOnBoot()).killedPids; }
    catch (e) { console.warn(`[handsfree-mac] the lease keeper's boot recovery failed (${(e as Error)?.message ?? String(e)})`); }
    if (s.tunnelPid && !keeperKilled.includes(s.tunnelPid) && alive(s.tunnelPid) && tunnel.isOurCloudflared((this.d.commandOf ?? defaultCommandOf)(s.tunnelPid), this.home)) {
      try { (this.d.kill ?? ((p, sig) => process.kill(p, sig)))(s.tunnelPid, 'SIGTERM'); } catch { /* gone */ }
    }
    let revoked = true;
    let keptStay = false;
    try {
      this.d.auth().store.revokeSessionDevices();
      keptStay = this.d.auth().store.listDevices().some((x) => x.kept);
    } catch { revoked = false; }
    // The crashed run's phone tabs land too: the next launch resumes them on the desktop.
    try { await this.d.landPhoneTabs?.(s.exposedVaults ?? [], { waitMs: 2_000 }); } catch { /* best-effort */ }
    let powerRestored = true;
    if (s.sleepDisabledByUs || s.priorLpm) {
      try { await power.restorePower(s.priorLpm, this.d.powerRun); } catch { powerRestored = false; writePowerPending(this.home, s.priorLpm); }
    }
    const clamped = (s.clamped ?? []).filter(thermal.isLedgerEntry);
    if (clamped.length) {
      const r = await thermal.releaseLedger(clamped, this.thermalReleaseOpts());
      thermal.addPendingThermal(thermal.thermalPendingPathOf(this.home), r.leftover);
    }
    // The tick may have announced this end already (F1, F4): then no second Telegram message.
    const announced = readTelegramEnded(this.home) === s.startedAt;
    clearState(this.home);
    if (s.startedVia && !announced) {
      this.emit({ type: 'ended', channel: s.channel ?? 'full', reason: 'crash', keyed: true, startedVia: s.startedVia });
    }
    return { revoked, powerRestored, keptStay };
  }

  /** `overwriteDns` only after the owner confirmed replacing a record the hostname already has. */
  async setupFixed(hostname: string, onLoginUrl?: (url: string) => void, opts: { overwriteDns?: boolean } = {}): Promise<tunnel.FixedTunnelRecord> {
    // Before the download: the pinned cloudflared is a macOS binary.
    this.assertMacOs();
    if (this.phase !== 'off') throw new MacModeError('mac_already_on', 'Press Return before changing the address.');
    const bin = await (this.d.ensureBinary ?? (() => tunnel.ensureCloudflared({ home: this.home })))();
    try {
      const rec = await (this.d.setupFixedTunnel ?? tunnel.setupFixedTunnel)({ bin, macDir: this.macDir, hostname, onLoginUrl, overwriteDns: opts.overwriteDns === true });
      // An own domain has no Wake (D7): the standby goes; and no App hosts (D13): their lease ends.
      this.syncStandby();
      void this.leaseKeeper().addressChanged().catch(() => undefined);
      return rec;
    } catch (e) {
      if (e instanceof tunnel.HostnameInUseError) throw new MacModeError('mac_hostname_in_use', `${e.hostname} already points somewhere. Setting it up would replace that DNS record.`);
      throw e;
    }
  }

  removeFixed(): void {
    if (this.phase !== 'off') throw new MacModeError('mac_already_on', 'Press Return before changing the address.');
    tunnel.removeFixedTunnel(this.macDir);
    this.syncStandby();
    void this.leaseKeeper().addressChanged().catch(() => undefined);
  }

  /** Uninstall: Return if on, remove the drop-in (one admin prompt), then the Mac dir, sparing
   *  the identity and the address (`identity.json`, `edge.json`, D13): only "Adresi bırak"
   *  ends those. The device store and `push.json` go, so every phone pairs again. */
  async uninstall(): Promise<void> {
    await this.stop();
    // While the sleep permission still exists: the Mac folder (and its pending file) goes below.
    await this.releasePendingPower();
    if (this.sudoersInstalled()) {
      const r = await (this.d.removeSudoers ?? (() => power.removeSudoers(this.d.powerRun)))();
      if (r === 'cancelled') throw new MacModeError('mac_admin_cancelled', 'The administrator prompt was cancelled.');
      if (r !== 'ok') throw new MacModeError('mac_sudo_missing', 'Could not remove the sleep permission.');
    }
    try { this.d.auth().clearLoginToken(); this.d.auth().store.revokeAll(); } catch { /* gone */ }
    await this.releasePendingThermal();
    // The base record's end needs lease.json: it is deleted only after the keeper let go.
    await this.shutdownStandby();
    let names: string[] = [];
    try { names = readdirSync(this.macDir); } catch { return; }
    const keep = new Set([IDENTITY_FILE, EDGE_FILE]);
    // rmSync on a symlink removes the link itself, never what it points at.
    for (const name of names) if (!keep.has(name)) rmSync(join(this.macDir, name), { recursive: true, force: true });
  }
}
