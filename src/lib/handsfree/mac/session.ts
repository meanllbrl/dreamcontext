/**
 * Hands-free's orchestrator: one per desktop server process.
 *
 *   start  = preflight (setup done, `sudo -n` works) → the phone link's `run` reason → power → state
 *   stop   = (Return) session devices signed out → the phone's open chats are COPIED to the desktop
 *            while the link stays (a kept phone keeps its socket) → power restored → state cleared
 *
 * Hands-free is power (lid-closed awake, Low Power Mode, battery floor, thermal governor, Bag
 * mode), push notifications and Telegram (plan telefon-handsfree-ayir D4). The phone half (the
 * listener, the address, the exposed projects) is the {@link PhoneLink}'s: up whenever a phone is
 * paired and the app runs, hands-free on or off. `state.json` lets the next boot clean up after a
 * crash (sleep still disabled, LPM still forced).
 */
import { HF_MAC, macOwnerLang } from './words.js';
import type { RoomLang } from '../../telegram/room-lines.js';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import {
  HEAT_HOT, MAC_BATTERY_FLOOR_PERCENT, MAC_BATTERY_POLL_MS, MAC_LOGIN_TOKEN_PARAM,
  type MacAddressInfo, type MacAddressReason, type MacDevice, type MacErrorCode, type MacOpenedBy, type MacPhase, type MacPhonePayload,
  type MacStatus, type MacThermalState, type MacTunnelMode,
} from './contract.js';
import type { FallbackReason } from './address.js';
import { EdgeClient, EdgeError, type WakeKeyPublic } from './edge-client.js';
import { deleteEdgeRecord, deleteIdentity, EDGE_FILE, ensureIdentity, IDENTITY_FILE, IdentityUnreadableError, readEdgeRecord, readIdentity, removeStoreFile, storeFileExists, writeEdgeRecord } from './identity.js';
import { removeLeaseFiles } from './lease.js';
import { KEEPER_PROBE_BUDGET_MS, LeaseKeeper } from './lease-keeper.js';
import { MacModeError } from './errors.js';
import { PhoneLink, recoverLinkTunnel } from './phone-link.js';
import * as power from './power.js';
import { readMacPrefs, writeMacPrefs } from './prefs.js';
import { StandbySocket, type StandbyOptions } from './standby.js';
import * as thermal from './thermal.js';
import * as tunnel from './tunnel.js';
import { checkWake, WAKE_NONCES_FILE } from './wake.js';
import type { HandsfreeChannel, HandsfreeEvent, StartedVia } from '../../telegram/contract.js';

export { MacModeError };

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

/** How often the phone link checks its own tunnel (quick, or the owner's domain). */
export { PHONE_LINK_CHECK_MS as MAC_TUNNEL_CHECK_MS } from './phone-link.js';

/** The phone link's own tunnel; `running` is false once it was stopped or gave up. */
type RunSupervisor = Pick<tunnel.TunnelSupervisor, 'start' | 'stop' | 'pid' | 'url'> & { readonly running?: boolean };

/** The auth store's surface the session needs (the Mac HandsfreeAuth). */
export interface MacAuthLike {
  store: {
    passphraseVerifier: unknown;
    /** Live kept devices (the phone link's `paired`); derived from `listDevices` when absent. */
    keptDeviceHashes?(): Set<string>;
    isKeptDeviceHash?(h: string | null | undefined): boolean;
    nextKeptExpiry?(): number | null;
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
  /** `keepOwnerMinted`: an owner's "Telefon ekle" QR survives (Return clears only a run's own). */
  clearLoginToken(o?: { keepOwnerMinted?: boolean }): void;
}

/** The standby socket as the session drives it (standby.ts). */
export type StandbyLike = Pick<StandbySocket, 'start' | 'stop' | 'running'>;

export interface MacSessionDeps {
  home?: string;
  serverPid?: number;
  auth: () => MacAuthLike;
  /** Every registered project whose folder exists, read at start (D18). */
  listProjects?: () => string[];
  /** This server is the app's own and may hold the phone connection (desktop.ts); default yes. */
  ownsPhone?: boolean;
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
  /** The phone's chip source while a run is on; null = the link's own (hands-free off). */
  setPhoneSource: (src: (() => MacPhonePayload) | null) => void;
  /** The projects the phone may see and reach (phone-origin.ts), set by the phone link. */
  setExposedVaults?: (names: readonly string[]) => void;
  /** The link going down for good: phone-held sessions let go (4411), nothing cut. */
  releasePhoneSessions: () => number;
  /** The phone's tabs of each project into the desktop's tab list (agent-sessions.ts
   *  `landPhoneRosterOnDesktop`): MOVED when the link goes down, COPIED at Return (D5). */
  landPhoneTabs?: (vaults: readonly string[], o: { waitMs: number; copy?: boolean }) => Promise<number>;
  /** The phone reaches this Mac but its chat does not open: said in the line to copy, else null. */
  phoneChatNote?: () => string | null;
  /** The process's one awake hold (shares/awake.ts): a phone in use keeps an awake Mac awake (D8). */
  awake?: { acquire(id: string): void; release(id: string): void };
  notify: (title: string, body: string) => void;
  /** The owner's language for those banners (words.ts `macOwnerLang`). */
  lang?: () => RoomLang;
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
  /** First wait before the phone link tries its transport again (tests); doubles up to
   *  `KEEPER_RETRY_MAX_MS`. Defaults to `KEEPER_RETRY_MS`. */
  leaseRetryMs?: number;
  /** How often the phone link checks its own tunnel (tests). Defaults to {@link MAC_TUNNEL_CHECK_MS}. */
  tunnelCheckMs?: number;
}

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
 * A run the app's own going-away ended (a quit, an update relaunch, a crash), to be started again
 * by the next boot. Written by the SIGTERM path; a crash leaves `state.json`, which says the same.
 * A Return the owner pressed (or any other end) removes it: only he turns it off. Only a run he
 * opened on the Mac (`openedBy: 'mac'`) comes back (D13, C6): resume once existed to keep a
 * phone-opened run's link across restarts, and the phone link now carries itself.
 */
export function resumePathOf(home: string = homedir()): string { return join(macDirOf(home), 'resume.json'); }

interface ResumeIntent { exposedVaults: string[]; bagMode?: boolean; openedBy?: MacOpenedBy }

/** A run the next boot may start again: a full run (not power-only, not one a Telegram tap
 *  started, whose bot is told it ended) that no Return or other end had begun to close. */
function resumable(s: MacState): boolean {
  return (s.channel ?? 'full') === 'full' && !s.startedVia && s.ending !== true;
}

/** D13: a phone-opened or pairing run (the auto-start this plan retired) is repaired, never resumed. */
function openedOnMac(by: MacOpenedBy | undefined): boolean { return by === 'mac'; }

function writeResume(home: string, r: ResumeIntent): void {
  try {
    const p = resumePathOf(home);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ exposedVaults: r.exposedVaults, ...(typeof r.bagMode === 'boolean' ? { bagMode: r.bagMode } : {}), ...(r.openedBy ? { openedBy: r.openedBy } : {}) }), { mode: 0o600 });
    renameSync(tmp, p);
  } catch (err) { console.warn(`[handsfree-mac] could not remember to resume: ${(err as Error)?.message ?? err}`); }
}

function readResume(home: string): ResumeIntent | null {
  try {
    const r = JSON.parse(readFileSync(resumePathOf(home), 'utf8')) as Partial<ResumeIntent> | null;
    if (r && Array.isArray(r.exposedVaults)) {
      const by = r.openedBy === 'mac' || r.openedBy === 'phone' || r.openedBy === 'pairing' ? r.openedBy : undefined;
      return { exposedVaults: r.exposedVaults.filter((v): v is string => typeof v === 'string'), ...(typeof r.bagMode === 'boolean' ? { bagMode: r.bagMode } : {}), ...(by ? { openedBy: by } : {}) };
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

export function endedBody(lead: string, end: MacEnd, lang: RoomLang = 'en'): string {
  const W = HF_MAC[lang];
  // The phone link is not hands-free's (D4): it stays while a phone is paired, so no end closes it.
  const done: string[] = [];
  const failed: string[] = [];
  if (end.revoked) done.push(end.keptStay ? W.keptSignedOut : W.allSignedOut);
  else failed.push(W.notSignedOut);
  if (end.powerRestored) done.push(W.sleepAllowed);
  else failed.push(W.sleepNotAllowed);
  const list = done.length > 1 ? `${done.slice(0, -1).join(', ')}${W.and}${done[done.length - 1]}` : (done[0] ?? '');
  const said = list ? ` ${list[0].toLocaleUpperCase(lang)}${list.slice(1)}.` : '';
  return `${lead}${said}${failed.length ? `${W.but}${failed.join(`,${W.and}`)}.` : ''}`;
}

const defaultAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const defaultCommandOf = (pid: number): string => {
  try { return execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return ''; }
};

export class MacSession {
  private phase: MacPhase = 'off';
  private battery: power.BatteryWatch | null = null;
  private governor: thermal.ThermalGovernor | null = null;
  /** The Return in progress: a second stop (Return, then quitting the app) waits for it. */
  private stopping: Promise<void> | null = null;
  private state: MacState | null = null;
  private lastError: MacErrorCode | null = null;
  /** The projects this run's push notifications and Telegram cover (chosen at start, D9); the
   *  phone itself sees what the link exposes. */
  private vaults: string[] = [];
  /** This run's Bag mode (chosen at start); null while off. */
  private bagMode: boolean | null = null;
  /** What the last end did, for the notification that reports it. */
  private lastEnd: MacEnd = { revoked: true, powerRestored: true };
  /** This run's very-hot push went out to at least one phone (reset at every start). */
  private heatPushed = false;
  private heatWarned = false;
  private readonly home: string;
  /** Hands-free events for the Telegram hub (D2, E3, E4): `ended` for EVERY channel. */
  private listeners = new Set<(e: HandsfreeEvent) => void>();
  /** A boot recovery's `ended`, held until a listener is there (the hub starts after it, D2). */
  private heldEvents: HandsfreeEvent[] = [];
  /** Why the next stop happens, and whether it carried the owner key (set by the caller). */
  private stopWhy: { reason: string; keyed: boolean } | null = null;
  /** Who is opening the run being started (G12), before its state exists. */
  private openingBy: MacOpenedBy | null = null;
  private standby: StandbyLike | null = null;
  private edge: EdgeClient | null = null;
  /** The keeper (C2): it owns the dreamcontext.app lease and its cloudflared. */
  private keeperInst: LeaseKeeper | null = null;
  /** The phone half (C1): the one owner of the listener, the address and the exposure. */
  private readonly link: PhoneLink;

  constructor(private readonly d: MacSessionDeps) {
    this.home = d.home ?? homedir();
    const store = () => {
      const s = this.d.auth().store;
      return {
        passphraseVerifier: s.passphraseVerifier,
        keptDeviceHashes: () => s.keptDeviceHashes?.() ?? new Set(s.listDevices().filter((x) => x.kept).map((x) => x.id)),
        isKeptDeviceHash: (h: string | null | undefined) => s.isKeptDeviceHash?.(h) ?? false,
        nextKeptExpiry: () => s.nextKeptExpiry?.() ?? null,
      };
    };
    this.link = new PhoneLink({
      home: this.home, serverPid: d.serverPid, keeper: () => this.leaseKeeper(), store, supported: () => this.supported && this.ownsPhone,
      listProjects: () => this.d.listProjects?.() ?? [],
      startListener: d.startListener, stopListener: d.stopListener,
      setPublicOrigin: d.setPublicOrigin, setProbeNonce: d.setProbeNonce, setHostMode: d.setHostMode, setExposedVaults: d.setExposedVaults,
      ensureBinary: d.ensureBinary, makeSupervisor: d.makeSupervisor, probe: d.probe, notify: d.notify, lang: d.lang, awake: d.awake,
      releasePhoneSessions: d.releasePhoneSessions, landPhoneTabs: d.landPhoneTabs,
      now: d.now, retryMs: d.leaseRetryMs, checkMs: d.tunnelCheckMs,
    });
    // The link's address moved inside a run (a restart, quick → fixed): the bot that started it hears the bare origin.
    this.link.on('url', (e) => { if (this.state?.startedVia) this.emit({ type: 'url', origin: new URL(e.url).origin, startedVia: this.state.startedVia }); });
    this.link.on('up', (s) => { if (this.state?.startedVia && s.url) this.emit({ type: 'url', origin: new URL(s.url).origin, startedVia: this.state.startedVia }); });
  }

  /** The phone half (C1). */
  phoneLink(): PhoneLink { return this.link; }

  /** G6: a session (non-kept) device is admitted only while a full run holds the link. */
  runHeld(): boolean { return this.link.has('run'); }

  /** A kept device's authenticated phone request or socket (D8). */
  touchPhone(deviceHash: string | null | undefined): void { this.link.touch(deviceHash); }

  /** The projects a run's push notifications cover (D9): empty while off. */
  runVaults(): string[] { return this.phase === 'off' ? [] : [...this.vaults]; }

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
      mayHold: () => this.ownsPhone,
    });
    // The keeper's `down`/`up` are the phone link's (it holds the `handsfree` reason, C1).
    this.keeperInst = k;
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
    this.assertOwnsPhone();
  }

  /** False in a second server of this Mac: the phone connection is the running app's. */
  private get ownsPhone(): boolean { return this.d.ownsPhone !== false; }

  private assertOwnsPhone(): void {
    if (!this.ownsPhone) throw new MacModeError('mac_unsupported_platform', 'The phone connection belongs to the dreamcontext app; use it there.');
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
    // The link's URL and mode whenever it is up, run or no run (D11; the Telegram hub reads `url`).
    const link = this.link.status();
    return {
      supported: this.supported,
      phase: this.phase,
      setup: { sudoers: this.sudoersInstalled(), passphrase: !!store.passphraseVerifier, passphraseKept: !!store.passphraseVerifier && store.passphraseOwnerMinted === true },
      mode: link.mode ?? (fixed ? 'fixed' : edge ? 'lease' : 'quick'),
      openedBy: on ? this.state!.openedBy ?? 'mac' : this.phase === 'starting' ? this.openingBy : null,
      ...(on && this.state!.wokenBy ? { wokenBy: { ...this.state!.wokenBy } } : {}),
      address: edge ? { slug: edge.slug, hostname: edge.hostname } : null,
      addressReason: link.phase === 'up' && link.mode === 'quick' ? link.reason as MacAddressReason | null : null,
      fixedHostname: fixed?.hostname ?? null,
      url: link.url,
      phone: { phase: link.phase, url: link.url, mode: link.mode, reason: link.reason, pairing: this.link.has('pairing'), failed: this.link.failedReason(), detail: this.link.detail(this.d.phoneChatNote?.() ?? null) },
      startedAt: this.state?.startedAt ?? null,
      battery: { percent: b.percent, charging: b.charging },
      sleepAllowed: this.battery?.sleepAllowed ?? false,
      deviceCount: this.d.auth().store.deviceCount(),
      lastError: this.lastError,
      exposedVaults: this.link.exposedVaults(),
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

  private lang(): RoomLang { return this.d.lang?.() ?? macOwnerLang(); }
  private words(): (typeof HF_MAC)[RoomLang] { return HF_MAC[this.lang()]; }

  /** A pending file that must not be applied: kept under a new name, logged, and the owner told
   *  what was not restored and what to do by hand. True when it is no longer pending. */
  private setPendingPowerAside(path: string, why: 'corrupt' | 'stale', nowMs: number, at?: string): boolean {
    const aside = setPowerPendingAside(path, why, nowMs);
    const kept = aside ? `kept as ${aside}` : 'and it could not be moved aside, so the next start asks again';
    const W = this.words();
    const lead = why === 'corrupt' ? W.oldSleepCorrupt : W.oldSleepStale((at ?? '').slice(0, 10));
    console.warn(`[handsfree-mac] ${why === 'corrupt' ? 'unreadable' : 'stale (over 7 days)'} power-pending.json not applied, ${kept}`);
    try { this.d.notify(W.oldSleepTitle, `${lead} ${W.powerByHand}`); } catch { /* logged above */ }
    return aside !== null;
  }

  devices(): MacDevice[] {
    return this.d.auth().store.listDevices().map((x) => ({
      id: x.id, label: x.label, createdAt: new Date(x.createdAt).toISOString(),
      kept: x.kept, pairedVia: x.pairedVia, lastSeen: new Date(x.lastSeen).toISOString(), wake: x.wake,
    }));
  }

  /** "Çıkar" on one device (by the list's short id). How many went. */
  revokeDevice(listId: string): number {
    this.assertOwnsPhone();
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
    this.assertOwnsPhone();
    const p = this.d.generatePassphrase();
    this.d.auth().store.setPassphrase(await this.d.hashPassphrase(p) as never, { ownerMinted: o.ownerMinted === true });
    // Every device was signed out: `paired` is decided again (the link goes down with no kept phone).
    void this.link.sync();
    return p;
  }

  /**
   * The QR's URL: the link's address + a fresh one-time token (older tokens die). A run's QR
   * (any caller) needs a full run (G6 b); the owner's own QR also rides an open "Telefon ekle"
   * window (`pairing`, D10), never `paired` alone, so it never outlives that window.
   */
  mintQr(o: { ownerMinted?: boolean } = {}): string {
    const owner = o.ownerMinted === true;
    const link = this.link.status();
    const allowed = this.link.has('run') || (owner && this.link.has('pairing'));
    if (!allowed || link.phase !== 'up' || !link.url) throw new MacModeError('mac_not_on', 'Mac mode is not on.');
    return `${link.url}/login?${MAC_LOGIN_TOKEN_PARAM}=${this.d.auth().issueLoginToken({ ownerMinted: owner })}`;
  }

  /**
   * "Telefonu bağla" / "Telefon ekle" (D10, an owner act the route gates): a passphrase is minted
   * ONLY when none exists (a new one signs every phone out), the address is registered when the
   * Mac has none and the edge offers one, the link holds `pairing` (10 minutes), and an
   * owner-minted QR comes back. Never arms power, never needs the sleep permission.
   */
  async pair(): Promise<{ url: string; passphrase: string | null; addressNote: boolean }> {
    this.assertMacOs();
    let passphrase: string | null = null;
    // The permanent address could not be had now (the edge down or refusing): this pairing goes on
    // a temporary address and the panel says so in one line (D9 of sabit-link, as before D10).
    let addressNote = false;
    if (!readEdgeRecord(this.home) && !tunnel.readFixedRecord(this.macDir)) {
      const offer = await this.address().catch(() => ({ offer: false } as MacAddressInfo));
      if (offer.offer) {
        try { passphrase = (await this.register()).passphrase; } catch { addressNote = true; }
      } else if (offer.edgeDown) addressNote = true;
    }
    if (!this.d.auth().store.passphraseVerifier) passphrase = await this.setPassword({ ownerMinted: true });
    // A new passphrase queued its own look at the link: let it find nothing wanted first, or it takes
    // `pairing` for its own and a start that fails runs twice (his wait doubles).
    await this.link.settle();
    const st = await this.link.want('pairing');
    if (st.phase !== 'up' || !st.url) {
      await this.link.drop('pairing');
      throw new MacModeError(this.link.lastError ?? 'mac_tunnel_failed', 'The phone link did not come up.');
    }
    return { url: this.mintQr({ ownerMinted: true }), passphrase, addressNote };
  }

  /** "Vazgeç" on the QR (D10): `pairing` goes and the QR can no longer be used. */
  async cancelPair(): Promise<void> {
    this.d.auth().clearLoginToken();
    await this.link.drop('pairing');
  }

  /** "Hepsini çıkar": every Mac device signed out (phone sockets 4401, phone-held turns cut). */
  revokeAll(): number {
    this.assertOwnsPhone();
    this.d.auth().clearLoginToken();
    const n = this.d.auth().store.revokeAll();
    void this.link.sync();
    return n;
  }

  /** Start hands-free (power, push, Telegram) and hold the link's `run` reason. `vaults` omitted
   *  = every registered project whose folder exists (D18); given = a narrowing of THIS run's push
   *  notifications and Telegram, checked by the route (D9). `bagMode` (omitted = the remembered
   *  choice) is remembered once the preflight passes. Every run is opened on the Mac (`mac`); no
   *  wake opens one (D6). The gate is synchronous: a second start while one is in its preflight
   *  is refused, never run twice. */
  async start(opts: { vaults?: string[]; bagMode?: boolean; startedVia?: StartedVia } = {}): Promise<MacStatus> {
    if (this.phase !== 'off' || this.openingBy) throw new MacModeError('mac_already_on', 'Mac mode is already on.');
    this.openingBy = 'mac';
    try {
      return await this.startRun(opts);
    } finally {
      this.openingBy = null;
    }
  }

  private async startRun(opts: { vaults?: string[]; bagMode?: boolean; startedVia?: StartedVia }): Promise<MacStatus> {
    const openedBy: MacOpenedBy = 'mac';
    await this.releasePendingThermal();
    await this.releasePendingPower();
    const vaults = this.exposedList(opts.vaults);
    this.assertMacOs();
    if (!this.d.auth().store.passphraseVerifier || !this.sudoersInstalled()) throw new MacModeError('mac_not_setup', 'Set Mac mode up first.');
    const run = this.d.powerRun;
    if (!(await power.sudoWorks(run))) throw new MacModeError('mac_sudo_missing', 'The sleep permission is missing; run setup again.');
    const bagMode = typeof opts.bagMode === 'boolean' ? opts.bagMode : readMacPrefs(this.home).bagMode;
    writeMacPrefs(this.home, { bagMode });
    this.phase = 'starting';
    this.lastError = null;
    let armed: power.LpmBySource | null = null;
    let sleepDisabled = false;
    try {
      this.vaults = vaults;
      this.bagMode = bagMode;
      // The link's `run` reason (D4): on a paired Mac the link is already up and nothing restarts;
      // a Mac with no fixed address (D14) still needs the link up for the run, as before.
      const link = await this.link.want('run');
      if (link.phase !== 'up' && !this.link.has('paired')) throw new MacModeError(this.link.lastError ?? 'mac_tunnel_failed', 'The phone link did not come up.');
      this.heatPushed = false;
      this.heatWarned = false;
      // State BEFORE power, so a crash right after arming is still repaired at the next boot.
      this.state = {
        on: true, serverPid: this.d.serverPid ?? process.pid, tunnelPid: null, tunnelBin: null,
        startedAt: new Date().toISOString(), priorLpm: null, sleepDisabledByUs: true, url: link.url, mode: link.mode ?? 'quick',
        openedBy,
        ...(link.mode === 'quick' && link.reason ? { addressReason: link.reason as FallbackReason } : {}),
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
          this.d.notify(this.words().batteryTitle, this.words().battery(String(r.percent ?? '?')));
          this.emit({ type: 'batteryFloor', ...(this.state?.startedVia ? { startedVia: this.state.startedVia } : {}) });
        },
      });
      this.battery.start();
      this.setPhoneSource(bagMode);
      this.phase = 'on';
      this.emit({ type: 'started', channel: 'full', ...(this.state?.startedVia ? { startedVia: this.state.startedVia } : {}) });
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

  /** The phone's chip while a run is on (D11): hands-free on, its battery, heat and Bag mode.
   *  With no run the chip is the route's default (`handsfree: false`, no battery reading). */
  private setPhoneSource(bagMode: boolean): void {
    this.d.setPhoneSource(() => ({
      mode: 'mac', handsfree: true, battery: { ...(this.battery?.last ?? { percent: null, charging: true }) }, sleepAllowed: this.battery?.sleepAllowed ?? false,
      thermal: this.governor?.snapshot() ?? { state: null, slowed: 0 },
      bagMode, startedAt: this.state?.startedAt ?? null,
    }));
  }

  // ─── Who the run belongs to ───────────────────────────────────────────────────

  /*
   * Writing on the Mac closes no run (7 Dec), and no phone opens one any more (D6): every run is
   * the owner's, opened on the Mac or from Telegram, and ends on Return (or a Telegram end).
   */

  /**
   * A phone signed in (`onMacSignIn`, subscribed once by the route module): the "Telefon ekle"
   * QR was used, so the pairing window closes; the new kept phone holds the link from here
   * (`paired`, recomputed by the device events). On a quick fallback the window stays open:
   * `paired` alone never keeps a quick tunnel, so closing it now would take away the temporary
   * address the phone just signed in on; it ends with the window or "Vazgeç" (criterion 9).
   */
  phoneSignedIn(): void {
    void this.link.sync();
    if (this.link.has('pairing') && this.link.has('paired') && this.link.status().mode !== 'quick') void this.link.drop('pairing');
  }

  // ─── Wake, standby, the address (D7, D13) ─────────────────────────────────────

  /**
   * A wake frame from the standby socket: the Mac's own checks first (wake.ts, never trusting
   * the edge), then the LINK (D6): a wake means "connect", never "turn hands-free on". Resolves to
   * the ack's `result` (strings unchanged, C3): `already_on` when the link is up, `on_quick` on a
   * quick fallback, `starting` when it is down and `paired` holds (its retry fires now).
   */
  async handleWake(raw: unknown): Promise<string> {
    const edge = readEdgeRecord(this.home);
    if (!edge) return 'refused:wake_foreign_slug';
    const store = this.d.auth().store;
    const nowS = this.d.now ? Math.floor(this.d.now() / 1000) : undefined;
    const v = checkWake(raw, { home: this.home, slug: edge.slug, lookup: (kid) => store.wakeKeyByKid(kid), nowS });
    if (!v.ok) return `refused:${v.code}`;
    // No passphrase, no link: the sleep permission is no longer asked (it is hands-free's, not the phone's).
    if (!this.supported || !store.passphraseVerifier) return 'refused:wake_not_setup';
    const link = this.link.status();
    if (link.phase === 'up') return link.mode === 'quick' ? 'on_quick' : 'already_on';
    if (link.phase === 'starting') return 'starting';
    await this.link.sync();
    const now = this.link.status();
    if (now.phase === 'up') return now.mode === 'quick' ? 'on_quick' : 'already_on';
    if (!this.link.has('paired')) return 'refused:wake_not_setup';
    this.link.retryNow();
    return 'starting';
  }

  /**
   * The standby socket (D7): on while this Mac has an address, no own domain, and at least one
   * kept device with a wake key; off otherwise. Called at boot, after register/release, and
   * whenever the wake keys change.
   */
  syncStandby(): void {
    if (!this.ownsPhone) return;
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
    if (!this.ownsPhone) return false;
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
    this.assertOwnsPhone();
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
      // No address, no `paired`: the link goes down (G3).
      await this.link.sync();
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
      // Hands-free is on: the phone's chip says so (the phone itself rides the link either way).
      this.setPhoneSource(false);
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
    // The app going away is not the owner's Return: a run he opened on the Mac comes back at the
    // next boot (D13). Any other end is on disk before the first await, so a kill mid-teardown
    // never brings it back.
    if (o.shutdown && this.phase === 'on' && this.state && resumable(this.state)) writeResume(this.home, { exposedVaults: [...this.vaults], bagMode: this.bagMode ?? undefined, openedBy: this.state.openedBy ?? 'mac' });
    else {
      clearResume(this.home);
      if (this.state) { this.state = { ...this.state, ending: true }; writeState(this.home, this.state); }
    }
    // The shutdown budget counts from here (SIGTERM), not from the release itself.
    const releaseDeadlineAt = o.shutdown ? Date.now() + MAC_SHUTDOWN_RELEASE_DEADLINE_MS : undefined;
    this.phase = 'stopping';
    this.stopping = (async () => {
      // D5: Return no longer cuts the phone. The link stays while a phone is paired (or the QR shows):
      // a kept phone keeps its socket and its chats. Quitting the app lands and releases nothing for
      // kept devices: the phone reconnects at the next boot.
      const linkStays = this.link.has('paired') || this.link.has('pairing');
      // The link goes down with this run (a Mac with no fixed address): phone-held chats let go
      // FIRST (4411 mode ended, detach), so the revocation cuts nothing; the link lands them.
      if (!linkStays && !o.shutdown) { try { this.d.releasePhoneSessions(); } catch { /* best-effort */ } }
      let revoked = true;
      let keptStay = false;
      // Session devices only (C4, G6 c): their sockets close 4401; a kept device stays paired.
      // An owner's "Telefon ekle" QR survives; a run's own QR goes with the run.
      try {
        this.d.auth().clearLoginToken({ keepOwnerMinted: true });
        this.d.auth().store.revokeSessionDevices();
        keptStay = this.d.auth().store.listDevices().some((x) => x.kept);
      } catch { revoked = false; }
      // His 18 Oct fix, as a COPY: the phone's open chats also open on the desktop and stay on
      // the phone (D5). While the phone holds one, the desktop tab shows "Buraya al".
      if (linkStays && !o.shutdown) {
        try { await this.d.landPhoneTabs?.(this.link.exposedVaults(), { waitMs: 2_000, copy: true }); } catch { /* best-effort */ }
      }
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
    // Hands-free off: the phone's chip goes back to the link's own (no battery reading, D11).
    this.d.setPhoneSource(null);
    this.vaults = [];
    // The run's link reason goes beside the power restore, never ahead of it. The link stays
    // while a phone is paired (D5). A shutdown does not wait for it and lands nothing: the link's
    // own shutdown follows (the next boot, or the edge's cron, ends what is left).
    const linkDrop = this.link.drop('run', { gone: releaseDeadlineAt === undefined });
    // G6 c: `run` is gone now, so no new session device can be made; one made between the first
    // revocation and here (a sign-in that passed its run check meanwhile) goes too.
    try {
      const store = this.d.auth().store;
      if (store.listDevices().some((x) => !x.kept)) store.revokeSessionDevices();
    } catch { /* best-effort */ }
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
    if (releaseDeadlineAt === undefined) await linkDrop;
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
   * crash. Kill its cloudflared ONLY if that pid still runs one of OUR pinned binaries, sign the
   * session devices out, restore power, clear the state. Then the phone link comes up from
   * `paired` (after the keeper's own recovery, D13), and a run the owner opened on the Mac that a
   * restart ended comes back; a phone-opened, pairing or legacy run is never reopened (one notice
   * says so). True when it repaired or resumed.
   */
  async recoverOnBoot(): Promise<boolean> {
    await this.releasePendingThermal();
    await this.releasePendingPower();
    const s = readMacState(this.home);
    if (s) {
      const alive = this.d.isAlive ?? defaultAlive;
      if (s.serverPid !== (this.d.serverPid ?? process.pid) && alive(s.serverPid)) return false;
    }
    // A run the app's going-away ended (SIGTERM's marker, or a crash's state).
    const marker = readResume(this.home);
    const crashIntent: ResumeIntent | null = s && resumable(s) ? { exposedVaults: s.exposedVaults ?? [], bagMode: s.bagMode, openedBy: s.openedBy ?? 'mac' } : null;
    const intent = marker ?? crashIntent;
    clearResume(this.home);
    const repaired = s ? await this.repairCrash(s) : null;
    // The keeper's crash record first (memoized), the link's own cloudflared a dead server left
    // (quick or own domain, link-tunnel.json), then the link from `paired`.
    let keeperKilled: number[] = [];
    try { keeperKilled = (await this.leaseKeeper().recoverOnBoot()).killedPids; } catch { /* its own log */ }
    try {
      recoverLinkTunnel(this.home, {
        serverPid: this.d.serverPid ?? process.pid, isAlive: this.d.isAlive ?? defaultAlive,
        commandOf: this.d.commandOf ?? defaultCommandOf, kill: this.d.kill ?? ((p, sig) => process.kill(p, sig)),
        skip: [...keeperKilled, ...(s?.tunnelPid ? [s.tunnelPid] : [])],
      });
    } catch (e) { console.warn(`[handsfree-mac] ending the phone link's old tunnel failed (${(e as Error)?.message ?? String(e)})`); }
    await this.link.sync();
    if (intent && !openedOnMac(intent.openedBy)) {
      // D13: resume existed to keep a phone-opened run's link; the link carries itself now.
      try { this.d.notify(this.words().notResumedTitle, this.words().notResumed); } catch { /* best-effort */ }
      return true;
    }
    if (intent && (await this.resumeRun(intent))) return true;
    const W = this.words();
    if (repaired) this.d.notify(W.endedTitle, endedBody(W.closedWhileOn, repaired, this.lang()));
    else if (marker) this.d.notify(W.didNotReturnTitle, W.didNotReturn);
    return s !== null;
  }

  /**
   * Start again the run a restart ended, as the app's own start does (the projects it had that
   * are still registered). Only while a kept device (the installed phone app) is paired, as
   * before. A start that fails stays off, logged.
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
    // Nothing lands for kept devices (D5): the phone reconnects to its own chats at this boot.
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
      void this.link.sync();
      return rec;
    } catch (e) {
      if (e instanceof tunnel.HostnameInUseError) throw new MacModeError('mac_hostname_in_use', `${e.hostname} already points somewhere. Setting it up would replace that DNS record.`);
      throw e;
    }
  }

  removeFixed(): void {
    this.assertOwnsPhone();
    if (this.phase !== 'off') throw new MacModeError('mac_already_on', 'Press Return before changing the address.');
    tunnel.removeFixedTunnel(this.macDir);
    this.syncStandby();
    void this.leaseKeeper().addressChanged().catch(() => undefined);
    void this.link.sync();
  }

  /** Uninstall: Return if on, remove the drop-in (one admin prompt), then the Mac dir, sparing
   *  the identity and the address (`identity.json`, `edge.json`, D13): only "Adresi bırak"
   *  ends those. The device store and `push.json` go, so every phone pairs again. */
  async uninstall(): Promise<void> {
    this.assertOwnsPhone();
    await this.stop();
    // While the sleep permission still exists: the Mac folder (and its pending file) goes below.
    await this.releasePendingPower();
    if (this.sudoersInstalled()) {
      const r = await (this.d.removeSudoers ?? (() => power.removeSudoers(this.d.powerRun)))();
      if (r === 'cancelled') throw new MacModeError('mac_admin_cancelled', 'The administrator prompt was cancelled.');
      if (r !== 'ok') throw new MacModeError('mac_sudo_missing', 'Could not remove the sleep permission.');
    }
    try { this.d.auth().clearLoginToken(); this.d.auth().store.revokeAll(); } catch { /* gone */ }
    // No device, no `paired`: the link goes down (and lands the phone's tabs) before its files go.
    await this.link.sync();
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
