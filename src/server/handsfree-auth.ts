import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isPhoneSocket, macOnFixedHost } from './phone-origin.js';
import { MAC_LOGIN_TOKEN_TTL_MS, WIDGET_GRANTS_PER_KEY, WIDGET_GRANT_HEADER, WIDGET_GRANT_TTL_MS } from '../lib/handsfree/mac/contract.js';
import { parseJsonBody, sendJson } from './middleware.js';

/**
 * Phone auth for hands-free Mac mode (the phone listener behind the tunnel).
 *
 * The phone credential is a generated 6-word EFF passphrase (only its scrypt verifier is kept)
 * or the QR's single-use login token. A successful login mints a device session (256-bit id,
 * only its sha256 stored, 30 days). Everything persists in the 0700
 * `~/.dreamcontext/handsfree-mac` dir, so failed-login backoff survives a restart; the limiter
 * runs BEFORE scrypt and never closes the door outright, so a stranger cannot lock the owner out.
 */

export const DEVICE_COOKIE = '__Host-dc_hf_session';
export const DEVICE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_DEVICES = 50;

// ─── Passphrase ─────────────────────────────────────────────────────────────

export interface ScryptVerifier {
  algo: 'scrypt';
  N: number;
  r: number;
  p: number;
  keylen: number;
  salt: string; // base64
  hash: string; // base64
}

const SCRYPT_DEFAULT = { N: 1 << 15, r: 8, p: 1, keylen: 32 };
const SCRYPT_MAXMEM = 128 * 1024 * 1024;

/** Six words from the EFF large list (7776 words): ~77.5 bits. Shown once, never stored. */
export function generatePassphrase(words = 6): string {
  const list = effWords();
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(list[randomInt(list.length)]);
  return out.join(' ');
}

/** Phone keyboards capitalise, double-space and swap in hyphens; all spell the same words. */
export function normalizePassphrase(raw: string): string {
  return raw.normalize('NFKC').toLowerCase().replace(/[\s-]+/g, ' ').trim();
}

function scryptAsync(pass: string, salt: Buffer, keylen: number, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((res, rej) => {
    scrypt(pass, salt, keylen, { N, r, p, maxmem: SCRYPT_MAXMEM }, (err, key) => (err ? rej(err) : res(key)));
  });
}

/** The scrypt verifier of a passphrase (only the verifier is stored). */
export async function hashPassphrase(passphrase: string): Promise<ScryptVerifier> {
  const salt = randomBytes(16);
  const { N, r, p, keylen } = SCRYPT_DEFAULT;
  const hash = await scryptAsync(normalizePassphrase(passphrase), salt, keylen, N, r, p);
  return { algo: 'scrypt', N, r, p, keylen, salt: salt.toString('base64'), hash: hash.toString('base64') };
}

/** A verifier with sane parameters only; a hostile one must not turn a login into a DoS. */
export function isValidVerifier(v: unknown): v is ScryptVerifier {
  if (!v || typeof v !== 'object') return false;
  const x = v as Record<string, unknown>;
  const pow2 = typeof x.N === 'number' && Number.isInteger(x.N) && x.N >= 1 << 14 && x.N <= 1 << 17 && (x.N & (x.N - 1)) === 0;
  return x.algo === 'scrypt' && pow2
    && x.r === 8 && (x.p === 1 || x.p === 2)
    && typeof x.keylen === 'number' && x.keylen >= 32 && x.keylen <= 64
    && typeof x.salt === 'string' && Buffer.from(x.salt, 'base64').length >= 16
    && typeof x.hash === 'string' && Buffer.from(x.hash, 'base64').length === x.keylen;
}

export async function verifyPassphrase(passphrase: string, v: ScryptVerifier): Promise<boolean> {
  if (!isValidVerifier(v)) return false;
  const expected = Buffer.from(v.hash, 'base64');
  const got = await scryptAsync(normalizePassphrase(passphrase), Buffer.from(v.salt, 'base64'), v.keylen, v.N, v.r, v.p);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

// ─── Persistence ────────────────────────────────────────────────────────────

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
}

/** temp + rename, 0600. A failed write is logged (never its content) and the in-memory state
 *  stays authoritative until the next successful write. */
function writeJsonAtomic(path: string, data: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    console.warn(`[handsfree-auth] could not persist ${path}: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
  }
}

// ─── Verifier + device store ────────────────────────────────────────────────

/** A published wake key (D7): a P-256 public JWK (never `d`) and its id. */
export interface WakeKey { kid: string; jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string } }

/**
 * A device record (store v2, C4). `kept`: signed in with a secret the owner's own page minted
 * (D5): it survives Return and boot recovery, its expiry slides (`lastSeen + 30 d`), and only it
 * may register a wake key. A session device (`kept: false`) is signed out at Return, as before.
 */
export interface DeviceRecord {
  idSha256: string;
  createdAt: number;
  expiresAt: number;
  /** A coarse device label from the signing-in browser ("iPhone · Safari"); Mac store only. */
  label?: string;
  pairedVia?: 'qr' | 'passphrase';
  kept?: boolean;
  lastSeen?: number;
  wakeKey?: WakeKey;
}

interface AuthState {
  generation: number;
  passphrase: ScryptVerifier | null;
  /** The current passphrase was set by the owner's own page (D5); its own field, absent = false. */
  passphraseOwnerMinted?: boolean;
  devices: DeviceRecord[];
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
/** A kept device's expiry and cookie are refreshed at most this often. */
export const KEPT_REFRESH_MS = 24 * 60 * 60 * 1000;

/** A P-256 public JWK of the expected shape (32-byte coordinates), or null. Never keeps `d`. */
export function cleanWakeKey(v: unknown): WakeKey | null {
  if (!v || typeof v !== 'object') return null;
  const { kid, jwk } = v as { kid?: unknown; jwk?: unknown };
  if (typeof kid !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(kid) || !jwk || typeof jwk !== 'object') return null;
  const j = jwk as Record<string, unknown>;
  if (j.kty !== 'EC' || j.crv !== 'P-256' || 'd' in j || typeof j.x !== 'string' || typeof j.y !== 'string') return null;
  if (!B64URL_RE.test(j.x) || !B64URL_RE.test(j.y) || Buffer.from(j.x, 'base64url').length !== 32 || Buffer.from(j.y, 'base64url').length !== 32) return null;
  return { kid, jwk: { kty: 'EC', crv: 'P-256', x: j.x, y: j.y } };
}

/** One device as the Mac lists it (never the session id). */
export interface DeviceListing { id: string; label: string; createdAt: number; lastSeen: number; kept: boolean; pairedVia: 'qr' | 'passphrase'; wake: boolean }

// ─── Device revocation side effects (G6) ────────────────────────────────────
//
// `revokeDevice` is THE one path that signs one device out: its sockets are cut (the sessions
// listener below), and these listeners delete its push subscription and republish the edge's
// wake-key list. Module-level, like the sessions listeners.

const revokedListeners = new Set<(idSha256: string) => void>();

export function onDeviceRevoked(listener: (idSha256: string) => void): () => void {
  revokedListeners.add(listener);
  return () => { revokedListeners.delete(listener); };
}

function notifyDeviceRevoked(idSha256: string): void {
  for (const l of revokedListeners) {
    try { l(idSha256); } catch (err) { console.warn(`[handsfree-auth] revoke listener failed: ${(err as Error).message}`); }
  }
}

/** A kept device's wake key changed (set or gone): the Mac republishes the edge list. */
const wakeKeyListeners = new Set<() => void>();
export function onWakeKeysChanged(listener: () => void): () => void {
  wakeKeyListeners.add(listener);
  return () => { wakeKeyListeners.delete(listener); };
}
function notifyWakeKeysChanged(): void {
  for (const l of wakeKeyListeners) {
    try { l(); } catch (err) { console.warn(`[handsfree-auth] wake-key listener failed: ${(err as Error).message}`); }
  }
}

/**
 * The set of kept devices changed (one paired as kept, or a kept one signed out): the owner's App
 * sessions on fixed hosts are bound to kept devices (app-sabit-pwa D6, C2), so the App host set is
 * decided again and their sockets checked.
 */
const keptListeners = new Set<() => void>();
export function onKeptDevicesChanged(listener: () => void): () => void {
  keptListeners.add(listener);
  return () => { keptListeners.delete(listener); };
}
function notifyKeptDevicesChanged(): void {
  for (const l of keptListeners) {
    try { l(); } catch (err) { console.warn(`[handsfree-auth] kept-device listener failed: ${(err as Error).message}`); }
  }
}

export interface AuthStoreOptions {
  dir: string;
  now?: () => number;
}

/**
 * G6 (plan telefon-handsfree-ayir): a session (non-kept) device exists only during a full
 * hands-free run. The Mac session injects whether its run holds the phone link; the default (no
 * session wired, every test that does not set it) keeps today's behaviour.
 */
let macRunHeld: () => boolean = () => true;

/** The Mac session's "a full run holds the phone link" (G6). Null restores the default. */
export function setMacRunHeld(fn: (() => boolean) | null): void {
  macRunHeld = fn ?? (() => true);
}

function runHeldNow(): boolean {
  try { return macRunHeld(); } catch { return false; }
}

export class HandsfreeAuthStore {
  private readonly file: string;
  private readonly now: () => number;
  private state: AuthState;

  constructor(opts: AuthStoreOptions) {
    this.file = join(opts.dir, 'auth.json');
    this.now = opts.now ?? Date.now;
    this.state = HandsfreeAuthStore.load(this.file);
  }

  /** A corrupt or missing file reads as "no verifiers": nothing logs in (fail closed). v1
   *  records read as v2 session devices (`kept: false`, `pairedVia: 'qr'`, `lastSeen = createdAt`). */
  private static load(file: string): AuthState {
    const raw = readJson(file) as Partial<AuthState> | null;
    const empty: AuthState = { generation: 0, passphrase: null, passphraseOwnerMinted: false, devices: [] };
    if (!raw || typeof raw !== 'object') return empty;
    const passphrase = isValidVerifier(raw.passphrase) ? raw.passphrase : null;
    return {
      generation: Number.isInteger(raw.generation) && (raw.generation as number) >= 0 ? raw.generation as number : 0,
      passphrase,
      // Its own field beside the verifier, never inside the object isValidVerifier checks.
      passphraseOwnerMinted: !!passphrase && raw.passphraseOwnerMinted === true,
      devices: Array.isArray(raw.devices)
        ? raw.devices.filter((d): d is DeviceRecord => !!d && typeof d.idSha256 === 'string' && SHA256_HEX_RE.test(d.idSha256)
          && typeof d.createdAt === 'number' && typeof d.expiresAt === 'number'
          && (d.label === undefined || (typeof d.label === 'string' && d.label.length <= 64)))
          .map((d) => {
            const kept = d.kept === true;
            const wakeKey = kept ? cleanWakeKey(d.wakeKey) : null;
            return {
              idSha256: d.idSha256, createdAt: d.createdAt, expiresAt: d.expiresAt,
              ...(d.label !== undefined ? { label: d.label } : {}),
              pairedVia: d.pairedVia === 'passphrase' ? 'passphrase' as const : 'qr' as const,
              kept,
              lastSeen: typeof d.lastSeen === 'number' ? d.lastSeen : d.createdAt,
              ...(wakeKey ? { wakeKey } : {}),
            };
          })
        : [],
    };
  }

  private save(): void {
    writeJsonAtomic(this.file, this.state);
  }

  get generation(): number {
    return this.state.generation;
  }

  get passphraseVerifier(): ScryptVerifier | null {
    return this.state.passphrase;
  }

  /** The current passphrase was set by the owner's own page (`status().setup.passphraseKept`). */
  get passphraseOwnerMinted(): boolean {
    return !!this.state.passphrase && this.state.passphraseOwnerMinted === true;
  }

  /**
   * A new passphrase (POST /api/handsfree/mac/password, setup, registration). Bumps the
   * generation and signs every device out, each through {@link revokeDevice} (G6).
   */
  setPassphrase(verifier: ScryptVerifier, o: { ownerMinted?: boolean } = {}): { generation: number } {
    if (!isValidVerifier(verifier)) throw new Error('setPassphrase: invalid verifier');
    for (const h of this.state.devices.map((d) => d.idSha256)) this.revokeDeviceHash(h);
    this.signOutAllEpoch++;
    const generation = this.state.generation + 1;
    this.state = { generation, passphrase: verifier, passphraseOwnerMinted: o.ownerMinted === true, devices: [] };
    this.save();
    notifyDeviceSessionsChanged();
    return { generation };
  }

  /** Bumped (in memory) whenever EVERY device is signed out (revoke-all, a new passphrase): a
   *  widget grant minted before it is dead. Return's session-only sign-out leaves it alone. */
  signOutAllEpoch = 0;

  /** Every device signed out, each through {@link revokeDevice}; the generation bumped. */
  revokeAll(): number {
    this.signOutAllEpoch++;
    return this.revokeWhere(() => true);
  }

  /** Return and boot recovery (C4): only SESSION devices are signed out; kept ones stay. */
  revokeSessionDevices(): number {
    return this.revokeWhere((d) => d.kept !== true);
  }

  /** @deprecated the old name of {@link revokeAll}. */
  revokeAllLocal(): number {
    return this.revokeAll();
  }

  private revokeWhere(pick: (d: DeviceRecord) => boolean): number {
    const gone = this.state.devices.filter(pick).map((d) => d.idSha256);
    for (const h of gone) this.revokeDeviceHash(h);
    this.state = { ...this.state, generation: this.state.generation + 1 };
    this.save();
    notifyDeviceSessionsChanged();
    return gone.length;
  }

  private live(d: DeviceRecord, now: number): boolean {
    return d.expiresAt > now;
  }

  /** The live devices, newest first (the sheet's list; never an id). */
  listDevices(): DeviceListing[] {
    const now = this.now();
    return this.state.devices
      .filter((d) => this.live(d, now))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((d) => ({
        id: d.idSha256.slice(0, 8), label: d.label ?? 'device', createdAt: d.createdAt, lastSeen: d.lastSeen ?? d.createdAt,
        kept: d.kept === true, pairedVia: d.pairedVia ?? 'qr', wake: !!d.wakeKey,
      }));
  }

  /** Mint a device session; returns the raw id (cookie value), only its sha256 is kept. */
  createDevice(label?: string, o: { kept?: boolean; pairedVia?: 'qr' | 'passphrase' } = {}): string {
    const id = randomBytes(32).toString('base64url');
    const now = this.now();
    const live = this.state.devices.filter((d) => this.live(d, now));
    live.push({
      idSha256: sha256Hex(id), createdAt: now, expiresAt: now + DEVICE_TTL_MS, ...(label ? { label: label.slice(0, 64) } : {}),
      pairedVia: o.pairedVia ?? 'qr', kept: o.kept === true, lastSeen: now,
    });
    const evicted: DeviceRecord[] = [];
    while (live.length > MAX_DEVICES) evicted.push(live.shift()!);
    this.state = { ...this.state, devices: live };
    this.save();
    if (evicted.length) {
      for (const d of evicted) notifyDeviceRevoked(d.idSha256);
      if (evicted.some((d) => d.wakeKey)) notifyWakeKeysChanged();
      notifyDeviceSessionsChanged(); // the oldest device was signed out
    }
    if (o.kept === true || evicted.some((d) => d.kept === true)) notifyKeptDevicesChanged();
    return id;
  }

  private findByHash(idSha256: string): DeviceRecord | null {
    if (!SHA256_HEX_RE.test(idSha256)) return null;
    const h = Buffer.from(idSha256, 'hex');
    const now = this.now();
    let found: DeviceRecord | null = null;
    for (const d of this.state.devices) {
      if (!this.live(d, now)) continue;
      if (timingSafeEqual(h, Buffer.from(d.idSha256, 'hex'))) found = d;
    }
    return found;
  }

  /** The sha256 of every known, kept, unexpired device (app-sabit-pwa: the owner's App sessions bind to these). */
  keptDeviceHashes(): Set<string> {
    const now = this.now();
    return new Set(this.state.devices.filter((d) => d.kept === true && this.live(d, now)).map((d) => d.idSha256));
  }

  /** Is this device kept (D5)? False for an unknown or expired one. */
  isKeptDeviceHash(idSha256: string | null | undefined): boolean {
    return typeof idSha256 === 'string' && this.findByHash(idSha256)?.kept === true;
  }

  /**
   * A device-session request was seen: a kept device's `lastSeen` and expiry slide, at most once
   * a day. True when they moved (the caller then sends a fresh cookie with the new Max-Age).
   * A wake never calls this (C4).
   */
  touchDevice(idSha256: string | null | undefined): boolean {
    if (typeof idSha256 !== 'string') return false;
    const d = this.findByHash(idSha256);
    const now = this.now();
    if (!d || d.kept !== true || now - (d.lastSeen ?? d.createdAt) < KEPT_REFRESH_MS) return false;
    const devices = this.state.devices.map((x) => x === d ? { ...x, lastSeen: now, expiresAt: now + DEVICE_TTL_MS } : x);
    this.state = { ...this.state, devices };
    this.save();
    return true;
  }

  /** A kept device's wake key, set ONCE (G10). */
  setWakeKey(idSha256: string, key: unknown): 'ok' | 'wake_key_set' | 'not_kept' | 'unknown' | 'bad_key' {
    const d = this.findByHash(idSha256);
    if (!d) return 'unknown';
    if (d.kept !== true) return 'not_kept';
    if (d.wakeKey) return 'wake_key_set';
    const clean = cleanWakeKey(key);
    if (!clean) return 'bad_key';
    if (this.state.devices.some((x) => x.wakeKey?.kid === clean.kid)) return 'wake_key_set';
    this.state = { ...this.state, devices: this.state.devices.map((x) => x === d ? { ...x, wakeKey: clean } : x) };
    this.save();
    notifyWakeKeysChanged();
    return 'ok';
  }

  /** Does this (unexpired) device hold a wake key? The phone asks so it can post its own once. */
  hasWakeKey(idSha256: string | null | undefined): boolean {
    return typeof idSha256 === 'string' && !!this.findByHash(idSha256)?.wakeKey;
  }

  /** The unexpired kept devices' wake keys (what the Mac publishes to the edge). */
  wakeKeys(): WakeKey[] {
    const now = this.now();
    return this.state.devices.filter((d) => d.kept === true && d.wakeKey && this.live(d, now)).map((d) => d.wakeKey!);
  }

  /** The wake key of an unexpired kept device by kid, with its label (wake.ts G3); else null. */
  wakeKeyByKid(kid: string): { jwk: WakeKey['jwk']; label: string } | null {
    const now = this.now();
    const d = this.state.devices.find((x) => x.kept === true && x.wakeKey?.kid === kid && this.live(x, now));
    return d ? { jwk: d.wakeKey!.jwk, label: d.label ?? 'device' } : null;
  }

  /**
   * THE cookie check (`hasValidDeviceSession`, every phone door: the HTTP gate, the chat upgrade,
   * the read-only callers). A session (non-kept) device is a valid session only while a full run
   * holds the phone link (G6 d): a leftover from a crash or a quit is never admitted by a link that
   * stays up for a paired phone. {@link isValidDeviceHash} stays run-blind (push prune, file
   * grants and the live-socket recheck read it).
   */
  isValidDevice(id: string | null | undefined): boolean {
    if (!id || id.length > 128) return false;
    const d = this.findByHash(sha256Hex(id));
    return d !== null && (d.kept === true || runHeldNow());
  }

  /** The soonest expiry (epoch ms) of a live kept device, or null: the phone link's `paired`
   *  ends then and no store event says so (D2). */
  nextKeptExpiry(): number | null {
    const now = this.now();
    let at: number | null = null;
    for (const d of this.state.devices) {
      if (d.kept !== true || !this.live(d, now)) continue;
      if (at === null || d.expiresAt < at) at = d.expiresAt;
    }
    return at;
  }

  /** The same check by the id's sha256 (what a live socket keeps; never the raw cookie). */
  isValidDeviceHash(idSha256: string | null | undefined): boolean {
    return typeof idSha256 === 'string' && this.findByHash(idSha256) !== null;
  }

  /**
   * THE one path that signs ONE device out (G6): the record and its wake key go, its sockets are
   * cut (sessions listener), its push subscription is deleted and the edge list republished
   * (revoked listeners). `id` is the raw cookie value (a phone's own logout).
   */
  revokeDevice(id: string): void {
    this.revokeDeviceHash(sha256Hex(id));
  }

  /** "Çıkar": by the list's short id (the first 8 hex of the hash). How many went. */
  revokeDeviceByListId(listId: string): number {
    if (!/^[0-9a-f]{8}$/.test(listId)) return 0;
    const hits = this.state.devices.filter((d) => d.idSha256.startsWith(listId)).map((d) => d.idSha256);
    for (const h of hits) this.revokeDeviceHash(h);
    return hits.length;
  }

  private revokeDeviceHash(h: string): void {
    const gone = this.state.devices.find((d) => d.idSha256 === h);
    if (!gone) return;
    this.state = { ...this.state, devices: this.state.devices.filter((d) => d !== gone) };
    this.save();
    notifyDeviceSessionsChanged();
    notifyDeviceRevoked(h);
    if (gone.wakeKey) notifyWakeKeysChanged();
    if (gone.kept === true) notifyKeptDevicesChanged();
  }

  deviceCount(): number {
    const now = this.now();
    return this.state.devices.filter((d) => d.expiresAt > now).length;
  }
}

// ─── Live device connections follow the store (AC3) ─────────────────────────
//
// A device session is checked when a socket opens; a socket that is already open must not
// outlive its device. Every change that signs a device out (revoke-all, a password change,
// one device's logout, an eviction) notifies these listeners, which close the sockets of
// devices that are no longer valid and end what they started (agent-chat.ts). Module-level,
// so a store swapped in by a test or rebuilt by the service keeps notifying the same way.

const deviceListeners = new Set<() => void>();

export function onDeviceSessionsChanged(listener: () => void): () => void {
  deviceListeners.add(listener);
  return () => { deviceListeners.delete(listener); };
}

function notifyDeviceSessionsChanged(): void {
  for (const l of deviceListeners) {
    try { l(); } catch (err) { console.warn(`[handsfree-auth] device listener failed: ${(err as Error).message}`); }
  }
}

/** The sha256 of the device id a request carries (what a live socket is tagged with), or null. */
export function deviceIdHash(req: IncomingMessage): string | null {
  const id = deviceCookieValue(req);
  return id && id.length <= 128 ? sha256Hex(id) : null;
}

// ─── Login limiter ──────────────────────────────────────────────────────────

const CLIENT_FREE_FAILURES = 5;
const CLIENT_BASE_LOCK_MS = 60_000;
const CLIENT_MAX_LOCK_MS = 60 * 60_000;
const CLIENT_FORGET_MS = 24 * 60 * 60_000;
const MAX_CLIENTS = 1000;
const GLOBAL_WINDOW_MS = 60 * 60_000;
const GLOBAL_FREE = 30;
const GLOBAL_STEP_MS = 500;
const GLOBAL_MAX_DELAY_MS = 10_000;
const GLOBAL_MAX_ENTRIES = 2000;

interface ClientEntry { failures: number; lockedUntil: number; lastAt: number }
interface LimiterState { clients: Record<string, ClientEntry>; global: number[] }

export type LimiterVerdict = { allowed: true; delayMs: number } | { allowed: false; retryAfterMs: number };

export class LoginLimiter {
  private readonly file: string;
  private readonly now: () => number;
  private state: LimiterState;

  constructor(opts: AuthStoreOptions) {
    this.file = join(opts.dir, 'login-limiter.json');
    this.now = opts.now ?? Date.now;
    const raw = readJson(this.file) as Partial<LimiterState> | null;
    this.state = {
      clients: raw && raw.clients && typeof raw.clients === 'object' ? { ...raw.clients } : {},
      global: raw && Array.isArray(raw.global) ? raw.global.filter((t) => typeof t === 'number') : [],
    };
  }

  private prune(): void {
    const now = this.now();
    this.state.global = this.state.global.filter((t) => t > now - GLOBAL_WINDOW_MS).slice(-GLOBAL_MAX_ENTRIES);
    const entries = Object.entries(this.state.clients).filter(([, c]) => c.lastAt > now - CLIENT_FORGET_MS);
    entries.sort((a, b) => a[1].lastAt - b[1].lastAt);
    this.state.clients = Object.fromEntries(entries.slice(-MAX_CLIENTS));
  }

  /**
   * Checked BEFORE any scrypt. A locked client waits; past 30 failures an hour EVERY attempt
   * gets a growing delay instead of a refusal, so the owner can always still get in.
   */
  check(clientKey: string): LimiterVerdict {
    this.prune();
    const now = this.now();
    const c = this.state.clients[clientKey];
    if (c && c.lockedUntil > now) return { allowed: false, retryAfterMs: c.lockedUntil - now };
    const over = this.state.global.length - GLOBAL_FREE;
    const delayMs = over > 0 ? Math.min(GLOBAL_MAX_DELAY_MS, over * GLOBAL_STEP_MS) : 0;
    return { allowed: true, delayMs };
  }

  /** 5 free failures, then 60 s, doubling per further failure, capped at 1 h. */
  recordFailure(clientKey: string): void {
    const now = this.now();
    const prev = this.state.clients[clientKey];
    const failures = (prev?.failures ?? 0) + 1;
    const extra = failures - CLIENT_FREE_FAILURES;
    const lockMs = extra >= 0 ? Math.min(CLIENT_MAX_LOCK_MS, CLIENT_BASE_LOCK_MS * 2 ** Math.min(extra, 20)) : 0;
    this.state.clients[clientKey] = { failures, lockedUntil: lockMs ? now + lockMs : 0, lastAt: now };
    this.state.global.push(now);
    this.prune();
    writeJsonAtomic(this.file, this.state);
  }

  recordSuccess(clientKey: string): void {
    if (!this.state.clients[clientKey]) return;
    delete this.state.clients[clientKey];
    writeJsonAtomic(this.file, this.state);
  }
}

/**
 * The per-client limiter key. On a Mac-mode phone socket it is `cf-connecting-ip`, which Cloudflare's edge OVERWRITES with
 * the real client; X-Forwarded-For is ignored there because Cloudflare APPENDS to it, so its
 * first entry is whatever the client sent.
 */
export function loginClientKey(req: IncomingMessage): string {
  if (isPhoneSocket(req)) {
    const cf = req.headers['cf-connecting-ip'];
    const v = (Array.isArray(cf) ? cf[0] : cf ?? '').trim();
    return v ? `cf:${v.slice(0, 64)}` : 'cf:unknown';
  }
  const xff = req.headers['x-forwarded-for'];
  const v = (Array.isArray(xff) ? xff[0] : xff ?? '').trim();
  if (v) return `xff:${v.slice(0, 64)}`;
  return `direct:${req.socket?.remoteAddress ?? 'unknown'}`;
}

// ─── scrypt concurrency ─────────────────────────────────────────────────────

export const MAX_SCRYPT = 2;
const MAX_SCRYPT_QUEUE = 16;

class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private readonly max: number, private readonly maxQueue: number) {}

  /** Null when the queue is full: the caller answers 429 rather than piling up. */
  async acquire(): Promise<(() => void) | null> {
    if (this.active >= this.max) {
      if (this.waiters.length >= this.maxQueue) return null;
      await new Promise<void>((r) => this.waiters.push(r));
    } else {
      this.active++;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next();
      else this.active--;
    };
  }
}

// ─── The service: one per process ───────────────────────────────────────────

export type LoginOutcome =
  | { ok: true; deviceId: string }
  | { ok: false; status: 401 | 403 | 429 | 503; error: 'invalid_passphrase' | 'invalid_token' | 'rate_limited' | 'busy' | 'not_configured' | 'mac_not_on'; retryAfterMs?: number };

export interface HandsfreeAuthOptions extends AuthStoreOptions {
  sleep?: (ms: number) => Promise<void>;
  /** Tests only: stands in for the scrypt verification (to observe its concurrency). */
  verify?: (passphrase: string, v: ScryptVerifier) => Promise<boolean>;
}

export type LoginTokenOutcome = 'ok' | 'invalid' | 'expired';

export class HandsfreeAuth {
  readonly store: HandsfreeAuthStore;
  readonly limiter: LoginLimiter;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly scryptGate = new Semaphore(MAX_SCRYPT, MAX_SCRYPT_QUEUE);
  private readonly verify: (passphrase: string, v: ScryptVerifier) => Promise<boolean>;
  /** The one outstanding QR login token (Mac mode): its sha256 and expiry, never the token, and
   *  whether the owner's own page minted it (D5: decides kept vs session). */
  private loginToken: { sha256: string; expiresAt: number; ownerMinted: boolean } | null = null;
  /** Outstanding widget sign-in grants by sha256 (insertion order = oldest first). */
  private readonly widgetGrants = new Map<string, { expiresAt: number; source: string; epoch: number }>();

  constructor(opts: HandsfreeAuthOptions) {
    this.store = new HandsfreeAuthStore(opts);
    this.limiter = new LoginLimiter(opts);
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.verify = opts.verify ?? verifyPassphrase;
  }

  /**
   * Mac mode's QR: a 256-bit single-use login token, valid {@link MAC_LOGIN_TOKEN_TTL_MS}.
   * Only its sha256 is kept, in memory. Minting a new one invalidates every older one.
   */
  issueLoginToken(o: { ownerMinted?: boolean } = {}): string {
    const token = randomBytes(32).toString('base64url');
    this.loginToken = { sha256: sha256Hex(token), expiresAt: this.now() + MAC_LOGIN_TOKEN_TTL_MS, ownerMinted: o.ownerMinted === true };
    return token;
  }

  /** Is a QR token outstanding (not used, not expired)? The sheet hides the QR otherwise. */
  hasLiveLoginToken(): boolean {
    return !!this.loginToken && this.loginToken.expiresAt > this.now();
  }

  /** Forget the outstanding token (revoke-all, a cancelled pairing). `keepOwnerMinted` (Return):
   *  an owner's "Telefon ekle" QR survives; a run's own QR goes with the run. */
  clearLoginToken(o: { keepOwnerMinted?: boolean } = {}): void {
    if (o.keepOwnerMinted && this.loginToken?.ownerMinted) return;
    this.loginToken = null;
  }

  /**
   * Consume a QR token. SYNCHRONOUS on purpose — lookup and delete happen before any await, so
   * two requests racing with the same token yield exactly one 'ok'.
   */
  consumeLoginToken(token: string | null | undefined): LoginTokenOutcome {
    return this.consumeLoginTokenFor(token).outcome;
  }

  /** {@link consumeLoginToken} plus whether the spent token was owner-minted. */
  consumeLoginTokenFor(token: string | null | undefined): { outcome: LoginTokenOutcome; ownerMinted: boolean } {
    const cur = this.loginToken;
    if (!cur || typeof token !== 'string' || token.length < 16 || token.length > 128) return { outcome: 'invalid', ownerMinted: false };
    const a = Buffer.from(sha256Hex(token), 'hex');
    const b = Buffer.from(cur.sha256, 'hex');
    if (!timingSafeEqual(a, b)) return { outcome: 'invalid', ownerMinted: false };
    this.loginToken = null;
    return { outcome: cur.expiresAt > this.now() ? 'ok' : 'expired', ownerMinted: cur.ownerMinted };
  }

  /**
   * `POST /api/handsfree/login {token}` (D6): THE one path that consumes a QR token. A failure
   * counts toward the per-client limiter like a wrong passphrase. The device is kept when the
   * token was owner-minted (D5).
   */
  loginWithToken(token: string, clientKey: string, label?: string): LoginOutcome {
    const verdict = this.limiter.check(clientKey);
    if (!verdict.allowed) return { ok: false, status: 429, error: 'rate_limited', retryAfterMs: verdict.retryAfterMs };
    // G6 a: a session device is made only during a run. Refused BEFORE the token is looked at, so
    // a run's QR is not spent by the refusal; counted like a wrong token.
    const cur = this.loginToken;
    if (!runHeldNow() && !(cur?.ownerMinted && cur.expiresAt > this.now())) {
      this.limiter.recordFailure(clientKey);
      return { ok: false, status: 403, error: 'mac_not_on' };
    }
    const r = this.consumeLoginTokenFor(token);
    if (r.outcome !== 'ok') {
      this.limiter.recordFailure(clientKey);
      return { ok: false, status: 401, error: 'invalid_token' };
    }
    this.limiter.recordSuccess(clientKey);
    return { ok: true, deviceId: this.store.createDevice(label, { kept: r.ownerMinted, pairedVia: 'qr' }) };
  }

  /**
   * A Home Screen widget's sign-in grant ({@link WIDGET_GRANT_HEADER}): 256 bits, single use,
   * {@link WIDGET_GRANT_TTL_MS}, only its sha256 kept in memory, minted only for a caller that
   * just showed a valid widget key (`source` = that key's sha256). The widget key was made by
   * the owner's own install page, so a grant is owner-minted: it signs in a KEPT device at any
   * time, like the owner's own QR. Each key keeps its newest {@link WIDGET_GRANTS_PER_KEY}.
   */
  issueWidgetGrant(source: string): string {
    const now = this.now();
    for (const [k, g] of this.widgetGrants) if (g.expiresAt <= now) this.widgetGrants.delete(k);
    const mine = [...this.widgetGrants].filter(([, g]) => g.source === source).map(([k]) => k);
    for (const k of mine.slice(0, Math.max(0, mine.length - (WIDGET_GRANTS_PER_KEY - 1)))) this.widgetGrants.delete(k);
    const token = randomBytes(32).toString('base64url');
    this.widgetGrants.set(sha256Hex(token), { expiresAt: now + WIDGET_GRANT_TTL_MS, source, epoch: this.store.signOutAllEpoch });
    return token;
  }

  /** `POST /api/handsfree/login {grant}`: spends a widget grant (synchronous lookup and delete, so
   *  a double tap signs in once). A miss counts toward the limiter like a wrong token. */
  loginWithWidgetGrant(grant: string, clientKey: string, label?: string): LoginOutcome {
    const verdict = this.limiter.check(clientKey);
    if (!verdict.allowed) return { ok: false, status: 429, error: 'rate_limited', retryAfterMs: verdict.retryAfterMs };
    const h = typeof grant === 'string' && grant.length >= 16 && grant.length <= 128 ? sha256Hex(grant) : '';
    const g = h ? this.widgetGrants.get(h) : undefined;
    if (g) this.widgetGrants.delete(h);
    if (!g || g.expiresAt <= this.now() || g.epoch !== this.store.signOutAllEpoch) {
      this.limiter.recordFailure(clientKey);
      return { ok: false, status: 401, error: 'invalid_token' };
    }
    this.limiter.recordSuccess(clientKey);
    return { ok: true, deviceId: this.store.createDevice(label, { kept: true, pairedVia: 'qr' }) };
  }

  async attemptLogin(passphrase: string, clientKey: string, label?: string): Promise<LoginOutcome> {
    const verifier = this.store.passphraseVerifier;
    if (!verifier) return { ok: false, status: 503, error: 'not_configured' };
    const verdict = this.limiter.check(clientKey);
    if (!verdict.allowed) return { ok: false, status: 429, error: 'rate_limited', retryAfterMs: verdict.retryAfterMs };
    // G6 a: a passphrase that is not the owner's own makes a session device, only during a run.
    // Refused BEFORE the scrypt verify (a 403 never tells a guesser the passphrase was right).
    if (!runHeldNow() && !this.store.passphraseOwnerMinted) {
      this.limiter.recordFailure(clientKey);
      return { ok: false, status: 403, error: 'mac_not_on' };
    }
    if (verdict.delayMs > 0) await this.sleep(verdict.delayMs);
    const release = await this.scryptGate.acquire();
    if (!release) return { ok: false, status: 429, error: 'busy', retryAfterMs: 1000 };
    let ok: boolean;
    try {
      ok = typeof passphrase === 'string' && passphrase.length <= 512 && await this.verify(passphrase, verifier);
    } finally {
      release();
    }
    if (!ok) {
      this.limiter.recordFailure(clientKey);
      return { ok: false, status: 401, error: 'invalid_passphrase' };
    }
    // The run may have ended during the scrypt wait: read it again before a session device exists.
    if (!runHeldNow() && !this.store.passphraseOwnerMinted) return { ok: false, status: 403, error: 'mac_not_on' };
    this.limiter.recordSuccess(clientKey);
    return { ok: true, deviceId: this.store.createDevice(label, { kept: this.store.passphraseOwnerMinted, pairedVia: 'passphrase' }) };
  }
}

// ─── The Mac store ──────────────────────────────────────────────────────────

/** `~/.dreamcontext/handsfree-mac` — 0700; every file in it 0600. */
export function macHandsfreeDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'handsfree-mac');
}

/** Create the Mac dir 0700 (and tighten it if it already existed looser). */
export function ensureMacHandsfreeDir(home: string = homedir()): string {
  const dir = macHandsfreeDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best-effort: the files are 0600 regardless */ }
  return dir;
}

let macService: HandsfreeAuth | null = null;

/** The process's Mac-mode auth service over `~/.dreamcontext/handsfree-mac` (first use creates
 *  the dir 0700). */
export function macHandsfreeAuth(): HandsfreeAuth {
  if (!macService) macService = new HandsfreeAuth({ dir: ensureMacHandsfreeDir() });
  return macService;
}

/**
 * Every keyed Home Screen widget answer calls this once its key checked out (the agents, Waiting,
 * Now and insight widgets in widget-board, an App's widgets in widget-service): a fresh sign-in
 * grant rides the answer, so the widget's next drawing links signed in. Only while the phone has
 * its fixed address (the widget's links point there); never fails the answer.
 */
export function attachWidgetGrant(res: ServerResponse, widgetKey: string): void {
  if (!macOnFixedHost() || !widgetKey) return;
  try { res.setHeader(WIDGET_GRANT_HEADER, macHandsfreeAuth().issueWidgetGrant(sha256Hex(widgetKey))); } catch { /* no grant: the tap asks once */ }
}

/** Tests only. */
export function setMacHandsfreeAuthForTests(next: HandsfreeAuth | null): void {
  macService = next;
}

/**
 * THE auth resolver: a Mac-mode phone socket is judged against the Mac store; anything else has
 * no device store (the desktop is trusted by peer address, never by a device cookie).
 */
export function authFor(req: { socket?: object | null } | null | undefined): HandsfreeAuth | null {
  return isPhoneSocket(req) ? macHandsfreeAuth() : null;
}

// ─── Mac sign-ins (AC14: every new phone sign-in posts a notification) ──────

const macSignInListeners = new Set<(label: string) => void>();

export function onMacSignIn(listener: (label: string) => void): () => void {
  macSignInListeners.add(listener);
  return () => { macSignInListeners.delete(listener); };
}

export function notifyMacSignIn(label: string): void {
  for (const l of macSignInListeners) {
    try { l(label); } catch (err) { console.warn(`[handsfree-auth] sign-in listener failed: ${(err as Error).message}`); }
  }
}

/** A coarse label from the User-Agent, kept with the device so the sheet can list it. */
export function deviceLabel(req: Pick<IncomingMessage, 'headers'>): string {
  const ua = String(req.headers['user-agent'] || '');
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'device';
  const browser = /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${device} · ${browser}` : device;
}

// ─── Request helpers ────────────────────────────────────────────────────────

export function deviceCookieValue(req: IncomingMessage): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === DEVICE_COOKIE) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

export function deviceCookieHeader(id: string): string {
  return `${DEVICE_COOKIE}=${id}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${Math.floor(DEVICE_TTL_MS / 1000)}`;
}

export function clearDeviceCookieHeader(): string {
  return `${DEVICE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

/** True when a Mac-mode phone socket carries a live device session cookie of the Mac store.
 *  Never true off a phone socket (the desktop has no device sessions). */
export function hasValidDeviceSession(req: IncomingMessage): boolean {
  return isPhoneSocket(req) && macHandsfreeAuth().store.isValidDevice(deviceCookieValue(req));
}

/** The owner's phone (widget-ekleme-2 G0): a Mac-mode phone socket with a live device session. */
export function fromOwnerPhone(req: IncomingMessage): boolean {
  return hasValidDeviceSession(req);
}

/** The owner's KEPT phone (widget-ekleme-2 G1): the installed, paired app, not a browser session. */
export function fromKeptPhone(req: IncomingMessage): boolean {
  return fromOwnerPhone(req) && macHandsfreeAuth().store.isKeptDeviceHash(deviceIdHash(req));
}

// ─── Route handlers ─────────────────────────────────────────────────────────

/**
 * POST /api/handsfree/login {passphrase} | {token}, each with an optional `wakeKey: {kid, jwk}`.
 * The body is never logged.
 *
 * The wake key rides the sign-in itself (D7): on an address that never changes, the page makes
 * the device's key BEFORE it signs in and the Mac sets it on the device this request creates, in
 * the same step. Posted afterwards from the app instead, it lost a race: a pairing run closes as
 * soon as the token is spent and the owner wrote on the Mac, often before the app had loaded, and
 * the phone was left paired but unable to open the Mac. The key is set only as the device-key
 * route would set it (a kept device, once; `setWakeKey`); a refused key never refuses the sign-in.
 */
export async function handleHandsfreeLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const auth = authFor(req);
  if (!auth) { sendJson(res, 404, { error: 'not_found', message: 'No route: POST /api/handsfree/login' }); return; }
  const body = await parseJsonBody(req);
  const mac = isPhoneSocket(req);
  const label = mac ? deviceLabel(req) : undefined;
  // `{token}` (the QR, D6) or `{passphrase}`; the token path is the one place a token is spent.
  const token = body && typeof body.token === 'string' ? body.token : null;
  // `{grant}`: a Home Screen widget's tap (Mac phone host only).
  const grant = body && typeof body.grant === 'string' ? body.grant : null;
  const passphrase = body && typeof body.passphrase === 'string' ? body.passphrase : '';
  const outcome = grant !== null && mac
    ? auth.loginWithWidgetGrant(grant, loginClientKey(req), label)
    : token !== null && mac
      ? auth.loginWithToken(token, loginClientKey(req), label)
      : await auth.attemptLogin(passphrase, loginClientKey(req), label);
  if (outcome.ok) {
    // The device exists and the token is spent: a key that cannot be saved never costs the cookie.
    let wake = false;
    if (mac && macOnFixedHost() && body && body.wakeKey !== undefined) {
      try { wake = auth.store.setWakeKey(sha256Hex(outcome.deviceId), body.wakeKey) === 'ok'; } catch { wake = false; }
    }
    if (mac) notifyMacSignIn(label ?? 'device');
    res.setHeader('Set-Cookie', deviceCookieHeader(outcome.deviceId));
    sendJson(res, 200, { ok: true, wake });
    return;
  }
  if (outcome.retryAfterMs) res.setHeader('Retry-After', String(Math.ceil(outcome.retryAfterMs / 1000)));
  sendJson(res, outcome.status, { error: outcome.error, retryAfterMs: outcome.retryAfterMs });
}

/** POST /api/handsfree/logout: forget this device. */
export function handleHandsfreeLogout(req: IncomingMessage, res: ServerResponse): void {
  const id = deviceCookieValue(req);
  const auth = authFor(req);
  if (id && auth) auth.store.revokeDevice(id);
  res.setHeader('Set-Cookie', clearDeviceCookieHeader());
  sendJson(res, 200, { ok: true });
}

// ─── EFF large wordlist ─────────────────────────────────────────────────────

let wordsCache: string[] | null = null;

/** The EFF large wordlist (eff.org, 2016-07-18; sha256 of the .txt addd3553…b903e), 7776 words. */
export function effWords(): string[] {
  if (!wordsCache) wordsCache = EFF_LARGE_WORDS.split(' ');
  return wordsCache;
}

const EFF_LARGE_WORDS =
  'abacus abdomen abdominal abide abiding ability ablaze able abnormal abrasion abrasive abreast abridge abroad ' +
  'abruptly absence absentee absently absinthe absolute absolve abstain abstract absurd accent acclaim acclimate ' +
  'accompany account accuracy accurate accustom acetone achiness aching acid acorn acquaint acquire acre acrobat ' +
  'acronym acting action activate activator active activism activist activity actress acts acutely acuteness aeration ' +
  'aerobics aerosol aerospace afar affair affected affecting affection affidavit affiliate affirm affix afflicted ' +
  'affluent afford affront aflame afloat aflutter afoot afraid afterglow afterlife aftermath aftermost afternoon aged ' +
  'ageless agency agenda agent aggregate aghast agile agility aging agnostic agonize agonizing agony agreeable ' +
  'agreeably agreed agreeing agreement aground ahead ahoy aide aids aim ajar alabaster alarm albatross album alfalfa ' +
  'algebra algorithm alias alibi alienable alienate aliens alike alive alkaline alkalize almanac almighty almost aloe ' +
  'aloft aloha alone alongside aloof alphabet alright although altitude alto aluminum alumni always amaretto amaze ' +
  'amazingly amber ambiance ambiguity ambiguous ambition ambitious ambulance ambush amendable amendment amends amenity ' +
  'amiable amicably amid amigo amino amiss ammonia ammonium amnesty amniotic among amount amperage ample amplifier ' +
  'amplify amply amuck amulet amusable amused amusement amuser amusing anaconda anaerobic anagram anatomist anatomy ' +
  'anchor anchovy ancient android anemia anemic aneurism anew angelfish angelic anger angled angler angles angling ' +
  'angrily angriness anguished angular animal animate animating animation animator anime animosity ankle annex ' +
  'annotate announcer annoying annually annuity anointer another answering antacid antarctic anteater antelope ' +
  'antennae anthem anthill anthology antibody antics antidote antihero antiquely antiques antiquity antirust antitoxic ' +
  'antitrust antiviral antivirus antler antonym antsy anvil anybody anyhow anymore anyone anyplace anything anytime ' +
  'anyway anywhere aorta apache apostle appealing appear appease appeasing appendage appendix appetite appetizer ' +
  'applaud applause apple appliance applicant applied apply appointee appraisal appraiser apprehend approach approval ' +
  'approve apricot april apron aptitude aptly aqua aqueduct arbitrary arbitrate ardently area arena arguable arguably ' +
  'argue arise armadillo armband armchair armed armful armhole arming armless armoire armored armory armrest army ' +
  'aroma arose around arousal arrange array arrest arrival arrive arrogance arrogant arson art ascend ascension ascent ' +
  'ascertain ashamed ashen ashes ashy aside askew asleep asparagus aspect aspirate aspire aspirin astonish astound ' +
  'astride astrology astronaut astronomy astute atlantic atlas atom atonable atop atrium atrocious atrophy attach ' +
  'attain attempt attendant attendee attention attentive attest attic attire attitude attractor attribute atypical ' +
  'auction audacious audacity audible audibly audience audio audition augmented august authentic author autism ' +
  'autistic autograph automaker automated automatic autopilot available avalanche avatar avenge avenging avenue ' +
  'average aversion avert aviation aviator avid avoid await awaken award aware awhile awkward awning awoke awry axis ' +
  'babble babbling babied baboon backache backboard backboned backdrop backed backer backfield backfire backhand ' +
  'backing backlands backlash backless backlight backlit backlog backpack backpedal backrest backroom backshift ' +
  'backside backslid backspace backspin backstab backstage backtalk backtrack backup backward backwash backwater ' +
  'backyard bacon bacteria bacterium badass badge badland badly badness baffle baffling bagel bagful baggage bagged ' +
  'baggie bagginess bagging baggy bagpipe baguette baked bakery bakeshop baking balance balancing balcony balmy ' +
  'balsamic bamboo banana banish banister banjo bankable bankbook banked banker banking banknote bankroll banner ' +
  'bannister banshee banter barbecue barbed barbell barber barcode barge bargraph barista baritone barley barmaid ' +
  'barman barn barometer barrack barracuda barrel barrette barricade barrier barstool bartender barterer bash ' +
  'basically basics basil basin basis basket batboy batch bath baton bats battalion battered battering battery batting ' +
  'battle bauble bazooka blabber bladder blade blah blame blaming blanching blandness blank blaspheme blasphemy blast ' +
  'blatancy blatantly blazer blazing bleach bleak bleep blemish blend bless blighted blimp bling blinked blinker ' +
  'blinking blinks blip blissful blitz blizzard bloated bloating blob blog bloomers blooming blooper blot blouse ' +
  'blubber bluff bluish blunderer blunt blurb blurred blurry blurt blush blustery boaster boastful boasting boat ' +
  'bobbed bobbing bobble bobcat bobsled bobtail bodacious body bogged boggle bogus boil bok bolster bolt bonanza ' +
  'bonded bonding bondless boned bonehead boneless bonelike boney bonfire bonnet bonsai bonus bony boogeyman boogieman ' +
  'book boondocks booted booth bootie booting bootlace bootleg boots boozy borax boring borough borrower borrowing ' +
  'boss botanical botanist botany botch both bottle bottling bottom bounce bouncing bouncy bounding boundless ' +
  'bountiful bovine boxcar boxer boxing boxlike boxy breach breath breeches breeching breeder breeding breeze breezy ' +
  'brethren brewery brewing briar bribe brick bride bridged brigade bright brilliant brim bring brink brisket briskly ' +
  'briskness bristle brittle broadband broadcast broaden broadly broadness broadside broadways broiler broiling broken ' +
  'broker bronchial bronco bronze bronzing brook broom brought browbeat brownnose browse browsing bruising brunch ' +
  'brunette brunt brush brussels brute brutishly bubble bubbling bubbly buccaneer bucked bucket buckle buckshot ' +
  'buckskin bucktooth buckwheat buddhism buddhist budding buddy budget buffalo buffed buffer buffing buffoon buggy ' +
  'bulb bulge bulginess bulgur bulk bulldog bulldozer bullfight bullfrog bullhorn bullion bullish bullpen bullring ' +
  'bullseye bullwhip bully bunch bundle bungee bunion bunkbed bunkhouse bunkmate bunny bunt busboy bush busily busload ' +
  'bust busybody buzz cabana cabbage cabbie cabdriver cable caboose cache cackle cacti cactus caddie caddy cadet ' +
  'cadillac cadmium cage cahoots cake calamari calamity calcium calculate calculus caliber calibrate calm caloric ' +
  'calorie calzone camcorder cameo camera camisole camper campfire camping campsite campus canal canary cancel candied ' +
  'candle candy cane canine canister cannabis canned canning cannon cannot canola canon canopener canopy canteen ' +
  'canyon capable capably capacity cape capillary capital capitol capped capricorn capsize capsule caption captivate ' +
  'captive captivity capture caramel carat caravan carbon cardboard carded cardiac cardigan cardinal cardstock ' +
  'carefully caregiver careless caress caretaker cargo caring carless carload carmaker carnage carnation carnival ' +
  'carnivore carol carpenter carpentry carpool carport carried carrot carrousel carry cartel cartload carton cartoon ' +
  'cartridge cartwheel carve carving carwash cascade case cash casing casino casket cassette casually casualty ' +
  'catacomb catalog catalyst catalyze catapult cataract catatonic catcall catchable catcher catching catchy caterer ' +
  'catering catfight catfish cathedral cathouse catlike catnap catnip catsup cattail cattishly cattle catty catwalk ' +
  'caucasian caucus causal causation cause causing cauterize caution cautious cavalier cavalry caviar cavity cedar ' +
  'celery celestial celibacy celibate celtic cement census ceramics ceremony certainly certainty certified certify ' +
  'cesarean cesspool chafe chaffing chain chair chalice challenge chamber chamomile champion chance change channel ' +
  'chant chaos chaperone chaplain chapped chaps chapter character charbroil charcoal charger charging chariot charity ' +
  'charm charred charter charting chase chasing chaste chastise chastity chatroom chatter chatting chatty cheating ' +
  'cheddar cheek cheer cheese cheesy chef chemicals chemist chemo cherisher cherub chess chest chevron chevy chewable ' +
  'chewer chewing chewy chief chihuahua childcare childhood childish childless childlike chili chill chimp chip ' +
  'chirping chirpy chitchat chivalry chive chloride chlorine choice chokehold choking chomp chooser choosing choosy ' +
  'chop chosen chowder chowtime chrome chubby chuck chug chummy chump chunk churn chute cider cilantro cinch cinema ' +
  'cinnamon circle circling circular circulate circus citable citadel citation citizen citric citrus city civic civil ' +
  'clad claim clambake clammy clamor clamp clamshell clang clanking clapped clapper clapping clarify clarinet clarity ' +
  'clash clasp class clatter clause clavicle claw clay clean clear cleat cleaver cleft clench clergyman clerical clerk ' +
  'clever clicker client climate climatic cling clinic clinking clip clique cloak clobber clock clone cloning closable ' +
  'closure clothes clothing cloud clover clubbed clubbing clubhouse clump clumsily clumsy clunky clustered clutch ' +
  'clutter coach coagulant coastal coaster coasting coastland coastline coat coauthor cobalt cobbler cobweb cocoa ' +
  'coconut cod coeditor coerce coexist coffee cofounder cognition cognitive cogwheel coherence coherent cohesive coil ' +
  'coke cola cold coleslaw coliseum collage collapse collar collected collector collide collie collision colonial ' +
  'colonist colonize colony colossal colt coma come comfort comfy comic coming comma commence commend comment commerce ' +
  'commode commodity commodore common commotion commute commuting compacted compacter compactly compactor companion ' +
  'company compare compel compile comply component composed composer composite compost composure compound compress ' +
  'comprised computer computing comrade concave conceal conceded concept concerned concert conch concierge concise ' +
  'conclude concrete concur condense condiment condition condone conducive conductor conduit cone confess confetti ' +
  'confidant confident confider confiding configure confined confining confirm conflict conform confound confront ' +
  'confused confusing confusion congenial congested congrats congress conical conjoined conjure conjuror connected ' +
  'connector consensus consent console consoling consonant constable constant constrain constrict construct consult ' +
  'consumer consuming contact container contempt contend contented contently contents contest context contort contour ' +
  'contrite control contusion convene convent copartner cope copied copier copilot coping copious copper copy coral ' +
  'cork cornball cornbread corncob cornea corned corner cornfield cornflake cornhusk cornmeal cornstalk corny coronary ' +
  'coroner corporal corporate corral correct corridor corrode corroding corrosive corsage corset cortex cosigner ' +
  'cosmetics cosmic cosmos cosponsor cost cottage cotton couch cough could countable countdown counting countless ' +
  'country county courier covenant cover coveted coveting coyness cozily coziness cozy crabbing crabgrass crablike ' +
  'crabmeat cradle cradling crafter craftily craftsman craftwork crafty cramp cranberry crane cranial cranium crank ' +
  'crate crave craving crawfish crawlers crawling crayfish crayon crazed crazily craziness crazy creamed creamer ' +
  'creamlike crease creasing creatable create creation creative creature credible credibly credit creed creme creole ' +
  'crepe crept crescent crested cresting crestless crevice crewless crewman crewmate crib cricket cried crier crimp ' +
  'crimson cringe cringing crinkle crinkly crisped crisping crisply crispness crispy criteria critter croak crock ' +
  'crook croon crop cross crouch crouton crowbar crowd crown crucial crudely crudeness cruelly cruelness cruelty crumb ' +
  'crummiest crummy crumpet crumpled cruncher crunching crunchy crusader crushable crushed crusher crushing crust crux ' +
  'crying cryptic crystal cubbyhole cube cubical cubicle cucumber cuddle cuddly cufflink culinary culminate culpable ' +
  'culprit cultivate cultural culture cupbearer cupcake cupid cupped cupping curable curator curdle cure curfew curing ' +
  'curled curler curliness curling curly curry curse cursive cursor curtain curtly curtsy curvature curve curvy cushy ' +
  'cusp cussed custard custodian custody customary customer customize customs cut cycle cyclic cycling cyclist ' +
  'cylinder cymbal cytoplasm cytoplast dab dad daffodil dagger daily daintily dainty dairy daisy dallying dance ' +
  'dancing dandelion dander dandruff dandy danger dangle dangling daredevil dares daringly darkened darkening darkish ' +
  'darkness darkroom darling darn dart darwinism dash dastardly data datebook dating daughter daunting dawdler dawn ' +
  'daybed daybreak daycare daydream daylight daylong dayroom daytime dazzler dazzling deacon deafening deafness dealer ' +
  'dealing dealmaker dealt dean debatable debate debating debit debrief debtless debtor debug debunk decade decaf ' +
  'decal decathlon decay deceased deceit deceiver deceiving december decency decent deception deceptive decibel ' +
  'decidable decimal decimeter decipher deck declared decline decode decompose decorated decorator decoy decrease ' +
  'decree dedicate dedicator deduce deduct deed deem deepen deeply deepness deface defacing defame default defeat ' +
  'defection defective defendant defender defense defensive deferral deferred defiance defiant defile defiling define ' +
  'definite deflate deflation deflator deflected deflector defog deforest defraud defrost deftly defuse defy degraded ' +
  'degrading degrease degree dehydrate deity dejected delay delegate delegator delete deletion delicacy delicate ' +
  'delicious delighted delirious delirium deliverer delivery delouse delta deluge delusion deluxe demanding demeaning ' +
  'demeanor demise democracy democrat demote demotion demystify denatured deniable denial denim denote dense density ' +
  'dental dentist denture deny deodorant deodorize departed departure depict deplete depletion deplored deploy deport ' +
  'depose depraved depravity deprecate depress deprive depth deputize deputy derail deranged derby derived desecrate ' +
  'deserve deserving designate designed designer designing deskbound desktop deskwork desolate despair despise despite ' +
  'destiny destitute destruct detached detail detection detective detector detention detergent detest detonate ' +
  'detonator detoxify detract deuce devalue deviancy deviant deviate deviation deviator device devious devotedly ' +
  'devotee devotion devourer devouring devoutly dexterity dexterous diabetes diabetic diabolic diagnoses diagnosis ' +
  'diagram dial diameter diaper diaphragm diary dice dicing dictate dictation dictator difficult diffused diffuser ' +
  'diffusion diffusive dig dilation diligence diligent dill dilute dime diminish dimly dimmed dimmer dimness dimple ' +
  'diner dingbat dinghy dinginess dingo dingy dining dinner diocese dioxide diploma dipped dipper dipping directed ' +
  'direction directive directly directory direness dirtiness disabled disagree disallow disarm disarray disaster ' +
  'disband disbelief disburse discard discern discharge disclose discolor discount discourse discover discuss disdain ' +
  'disengage disfigure disgrace dish disinfect disjoin disk dislike disliking dislocate dislodge disloyal dismantle ' +
  'dismay dismiss dismount disobey disorder disown disparate disparity dispatch dispense dispersal dispersed disperser ' +
  'displace display displease disposal dispose disprove dispute disregard disrupt dissuade distance distant distaste ' +
  'distill distinct distort distract distress district distrust ditch ditto ditzy dividable divided dividend dividers ' +
  'dividing divinely diving divinity divisible divisibly division divisive divorcee dizziness dizzy doable docile dock ' +
  'doctrine document dodge dodgy doily doing dole dollar dollhouse dollop dolly dolphin domain domelike domestic ' +
  'dominion dominoes donated donation donator donor donut doodle doorbell doorframe doorknob doorman doormat doornail ' +
  'doorpost doorstep doorstop doorway doozy dork dormitory dorsal dosage dose dotted doubling douche dove down dowry ' +
  'doze drab dragging dragonfly dragonish dragster drainable drainage drained drainer drainpipe dramatic dramatize ' +
  'drank drapery drastic draw dreaded dreadful dreadlock dreamboat dreamily dreamland dreamless dreamlike dreamt ' +
  'dreamy drearily dreary drench dress drew dribble dried drier drift driller drilling drinkable drinking dripping ' +
  'drippy drivable driven driver driveway driving drizzle drizzly drone drool droop drop-down dropbox dropkick droplet ' +
  'dropout dropper drove drown drowsily drudge drum dry dubbed dubiously duchess duckbill ducking duckling ducktail ' +
  'ducky duct dude duffel dugout duh duke duller dullness duly dumping dumpling dumpster duo dupe duplex duplicate ' +
  'duplicity durable durably duration duress during dusk dust dutiful duty duvet dwarf dweeb dwelled dweller dwelling ' +
  'dwindle dwindling dynamic dynamite dynasty dyslexia dyslexic each eagle earache eardrum earflap earful earlobe ' +
  'early earmark earmuff earphone earpiece earplugs earring earshot earthen earthlike earthling earthly earthworm ' +
  'earthy earwig easeful easel easiest easily easiness easing eastbound eastcoast easter eastward eatable eaten eatery ' +
  'eating eats ebay ebony ebook ecard eccentric echo eclair eclipse ecologist ecology economic economist economy ' +
  'ecosphere ecosystem edge edginess edging edgy edition editor educated education educator eel effective effects ' +
  'efficient effort eggbeater egging eggnog eggplant eggshell egomaniac egotism egotistic either eject elaborate ' +
  'elastic elated elbow eldercare elderly eldest electable election elective elephant elevate elevating elevation ' +
  'elevator eleven elf eligible eligibly eliminate elite elitism elixir elk ellipse elliptic elm elongated elope ' +
  'eloquence eloquent elsewhere elude elusive elves email embargo embark embassy embattled embellish ember embezzle ' +
  'emblaze emblem embody embolism emboss embroider emcee emerald emergency emission emit emote emoticon emotion ' +
  'empathic empathy emperor emphases emphasis emphasize emphatic empirical employed employee employer emporium empower ' +
  'emptier emptiness empty emu enable enactment enamel enchanted enchilada encircle enclose enclosure encode encore ' +
  'encounter encourage encroach encrust encrypt endanger endeared endearing ended ending endless endnote endocrine ' +
  'endorphin endorse endowment endpoint endurable endurance enduring energetic energize energy enforced enforcer ' +
  'engaged engaging engine engorge engraved engraver engraving engross engulf enhance enigmatic enjoyable enjoyably ' +
  'enjoyer enjoying enjoyment enlarged enlarging enlighten enlisted enquirer enrage enrich enroll enslave ensnare ' +
  'ensure entail entangled entering entertain enticing entire entitle entity entomb entourage entrap entree entrench ' +
  'entrust entryway entwine enunciate envelope enviable enviably envious envision envoy envy enzyme epic epidemic ' +
  'epidermal epidermis epidural epilepsy epileptic epilogue epiphany episode equal equate equation equator equinox ' +
  'equipment equity equivocal eradicate erasable erased eraser erasure ergonomic errand errant erratic error erupt ' +
  'escalate escalator escapable escapade escapist escargot eskimo esophagus espionage espresso esquire essay essence ' +
  'essential establish estate esteemed estimate estimator estranged estrogen etching eternal eternity ethanol ether ' +
  'ethically ethics euphemism evacuate evacuee evade evaluate evaluator evaporate evasion evasive even everglade ' +
  'evergreen everybody everyday everyone evict evidence evident evil evoke evolution evolve exact exalted example ' +
  'excavate excavator exceeding exception excess exchange excitable exciting exclaim exclude excluding exclusion ' +
  'exclusive excretion excretory excursion excusable excusably excuse exemplary exemplify exemption exerciser exert ' +
  'exes exfoliate exhale exhaust exhume exile existing exit exodus exonerate exorcism exorcist expand expanse ' +
  'expansion expansive expectant expedited expediter expel expend expenses expensive expert expire expiring explain ' +
  'expletive explicit explode exploit explore exploring exponent exporter exposable expose exposure express expulsion ' +
  'exquisite extended extending extent extenuate exterior external extinct extortion extradite extras extrovert ' +
  'extrude extruding exuberant fable fabric fabulous facebook facecloth facedown faceless facelift faceplate faceted ' +
  'facial facility facing facsimile faction factoid factor factsheet factual faculty fade fading failing falcon fall ' +
  'false falsify fame familiar family famine famished fanatic fancied fanciness fancy fanfare fang fanning fantasize ' +
  'fantastic fantasy fascism fastball faster fasting fastness faucet favorable favorably favored favoring favorite fax ' +
  'feast federal fedora feeble feed feel feisty feline felt-tip feminine feminism feminist feminize femur fence ' +
  'fencing fender ferment fernlike ferocious ferocity ferret ferris ferry fervor fester festival festive festivity ' +
  'fetal fetch fever fiber fiction fiddle fiddling fidelity fidgeting fidgety fifteen fifth fiftieth fifty figment ' +
  'figure figurine filing filled filler filling film filter filth filtrate finale finalist finalize finally finance ' +
  'financial finch fineness finer finicky finished finisher finishing finite finless finlike fiscally fit five flaccid ' +
  'flagman flagpole flagship flagstick flagstone flail flakily flaky flame flammable flanked flanking flannels flap ' +
  'flaring flashback flashbulb flashcard flashily flashing flashy flask flatbed flatfoot flatly flatness flatten ' +
  'flattered flatterer flattery flattop flatware flatworm flavored flavorful flavoring flaxseed fled fleshed fleshy ' +
  'flick flier flight flinch fling flint flip flirt float flock flogging flop floral florist floss flounder flyable ' +
  'flyaway flyer flying flyover flypaper foam foe fog foil folic folk follicle follow fondling fondly fondness fondue ' +
  'font food fool footage football footbath footboard footer footgear foothill foothold footing footless footman ' +
  'footnote footpad footpath footprint footrest footsie footsore footwear footwork fossil foster founder founding ' +
  'fountain fox foyer fraction fracture fragile fragility fragment fragrance fragrant frail frame framing frantic ' +
  'fraternal frayed fraying frays freckled freckles freebase freebee freebie freedom freefall freehand freeing ' +
  'freeload freely freemason freeness freestyle freeware freeway freewill freezable freezing freight french frenzied ' +
  'frenzy frequency frequent fresh fretful fretted friction friday fridge fried friend frighten frightful frigidity ' +
  'frigidly frill fringe frisbee frisk fritter frivolous frolic from front frostbite frosted frostily frosting ' +
  'frostlike frosty froth frown frozen fructose frugality frugally fruit frustrate frying gab gaffe gag gainfully ' +
  'gaining gains gala gallantly galleria gallery galley gallon gallows gallstone galore galvanize gambling game gaming ' +
  'gamma gander gangly gangrene gangway gap garage garbage garden gargle garland garlic garment garnet garnish garter ' +
  'gas gatherer gathering gating gauging gauntlet gauze gave gawk gazing gear gecko geek geiger gem gender generic ' +
  'generous genetics genre gentile gentleman gently gents geography geologic geologist geology geometric geometry ' +
  'geranium gerbil geriatric germicide germinate germless germproof gestate gestation gesture getaway getting getup ' +
  'giant gibberish giblet giddily giddiness giddy gift gigabyte gigahertz gigantic giggle giggling giggly gigolo ' +
  'gilled gills gimmick girdle giveaway given giver giving gizmo gizzard glacial glacier glade gladiator gladly ' +
  'glamorous glamour glance glancing glandular glare glaring glass glaucoma glazing gleaming gleeful glider gliding ' +
  'glimmer glimpse glisten glitch glitter glitzy gloater gloating gloomily gloomy glorified glorifier glorify glorious ' +
  'glory gloss glove glowing glowworm glucose glue gluten glutinous glutton gnarly gnat goal goatskin goes goggles ' +
  'going goldfish goldmine goldsmith golf goliath gonad gondola gone gong good gooey goofball goofiness goofy google ' +
  'goon gopher gore gorged gorgeous gory gosling gossip gothic gotten gout gown grab graceful graceless gracious ' +
  'gradation graded grader gradient grading gradually graduate graffiti grafted grafting grain granddad grandkid ' +
  'grandly grandma grandpa grandson granite granny granola grant granular grape graph grapple grappling grasp grass ' +
  'gratified gratify grating gratitude gratuity gravel graveness graves graveyard gravitate gravity gravy gray grazing ' +
  'greasily greedily greedless greedy green greeter greeting grew greyhound grid grief grievance grieving grievous ' +
  'grill grimace grimacing grime griminess grimy grinch grinning grip gristle grit groggily groggy groin groom groove ' +
  'grooving groovy grope ground grouped grout grove grower growing growl grub grudge grudging grueling gruffly grumble ' +
  'grumbling grumbly grumpily grunge grunt guacamole guidable guidance guide guiding guileless guise gulf gullible ' +
  'gully gulp gumball gumdrop gumminess gumming gummy gurgle gurgling guru gush gusto gusty gutless guts gutter guy ' +
  'guzzler gyration habitable habitant habitat habitual hacked hacker hacking hacksaw had haggler haiku half halogen ' +
  'halt halved halves hamburger hamlet hammock hamper hamster hamstring handbag handball handbook handbrake handcart ' +
  'handclap handclasp handcraft handcuff handed handful handgrip handgun handheld handiness handiwork handlebar ' +
  'handled handler handling handmade handoff handpick handprint handrail handsaw handset handsfree handshake handstand ' +
  'handwash handwork handwoven handwrite handyman hangnail hangout hangover hangup hankering hankie hanky haphazard ' +
  'happening happier happiest happily happiness happy harbor hardcopy hardcore hardcover harddisk hardened hardener ' +
  'hardening hardhat hardhead hardiness hardly hardness hardship hardware hardwired hardwood hardy harmful harmless ' +
  'harmonica harmonics harmonize harmony harness harpist harsh harvest hash hassle haste hastily hastiness hasty ' +
  'hatbox hatchback hatchery hatchet hatching hatchling hate hatless hatred haunt haven hazard hazelnut hazily ' +
  'haziness hazing hazy headache headband headboard headcount headdress headed header headfirst headgear heading ' +
  'headlamp headless headlock headphone headpiece headrest headroom headscarf headset headsman headstand headstone ' +
  'headway headwear heap heat heave heavily heaviness heaving hedge hedging heftiness hefty helium helmet helper ' +
  'helpful helping helpless helpline hemlock hemstitch hence henchman henna herald herbal herbicide herbs heritage ' +
  'hermit heroics heroism herring herself hertz hesitancy hesitant hesitate hexagon hexagram hubcap huddle huddling ' +
  'huff hug hula hulk hull human humble humbling humbly humid humiliate humility humming hummus humongous humorist ' +
  'humorless humorous humpback humped humvee hunchback hundredth hunger hungrily hungry hunk hunter hunting huntress ' +
  'huntsman hurdle hurled hurler hurling hurray hurricane hurried hurry hurt husband hush husked huskiness hut hybrid ' +
  'hydrant hydrated hydration hydrogen hydroxide hyperlink hypertext hyphen hypnoses hypnosis hypnotic hypnotism ' +
  'hypnotist hypnotize hypocrisy hypocrite ibuprofen ice iciness icing icky icon icy idealism idealist idealize ' +
  'ideally idealness identical identify identity ideology idiocy idiom idly igloo ignition ignore iguana illicitly ' +
  'illusion illusive image imaginary imagines imaging imbecile imitate imitation immature immerse immersion imminent ' +
  'immobile immodest immorally immortal immovable immovably immunity immunize impaired impale impart impatient impeach ' +
  'impeding impending imperfect imperial impish implant implement implicate implicit implode implosion implosive imply ' +
  'impolite important importer impose imposing impotence impotency impotent impound imprecise imprint imprison ' +
  'impromptu improper improve improving improvise imprudent impulse impulsive impure impurity iodine iodize ion ipad ' +
  'iphone ipod irate irk iron irregular irrigate irritable irritably irritant irritate islamic islamist isolated ' +
  'isolating isolation isotope issue issuing italicize italics item itinerary itunes ivory ivy jab jackal jacket ' +
  'jackknife jackpot jailbird jailbreak jailer jailhouse jalapeno jam janitor january jargon jarring jasmine jaundice ' +
  'jaunt java jawed jawless jawline jaws jaybird jaywalker jazz jeep jeeringly jellied jelly jersey jester jet jiffy ' +
  'jigsaw jimmy jingle jingling jinx jitters jittery job jockey jockstrap jogger jogging john joining jokester ' +
  'jokingly jolliness jolly jolt jot jovial joyfully joylessly joyous joyride joystick jubilance jubilant judge ' +
  'judgingly judicial judiciary judo juggle juggling jugular juice juiciness juicy jujitsu jukebox july jumble jumbo ' +
  'jump junction juncture june junior juniper junkie junkman junkyard jurist juror jury justice justifier justify ' +
  'justly justness juvenile kabob kangaroo karaoke karate karma kebab keenly keenness keep keg kelp kennel kept ' +
  'kerchief kerosene kettle kick kiln kilobyte kilogram kilometer kilowatt kilt kimono kindle kindling kindly kindness ' +
  'kindred kinetic kinfolk king kinship kinsman kinswoman kissable kisser kissing kitchen kite kitten kitty kiwi ' +
  'kleenex knapsack knee knelt knickers knoll koala kooky kosher krypton kudos kung labored laborer laboring laborious ' +
  'labrador ladder ladies ladle ladybug ladylike lagged lagging lagoon lair lake lance landed landfall landfill ' +
  'landing landlady landless landline landlord landmark landmass landmine landowner landscape landside landslide ' +
  'language lankiness lanky lantern lapdog lapel lapped lapping laptop lard large lark lash lasso last latch late ' +
  'lather latitude latrine latter latticed launch launder laundry laurel lavender lavish laxative lazily laziness lazy ' +
  'lecturer left legacy legal legend legged leggings legible legibly legislate lego legroom legume legwarmer legwork ' +
  'lemon lend length lens lent leotard lesser letdown lethargic lethargy letter lettuce level leverage levers levitate ' +
  'levitator liability liable liberty librarian library licking licorice lid life lifter lifting liftoff ligament ' +
  'likely likeness likewise liking lilac lilly lily limb limeade limelight limes limit limping limpness line lingo ' +
  'linguini linguist lining linked linoleum linseed lint lion lip liquefy liqueur liquid lisp list litigate litigator ' +
  'litmus litter little livable lived lively liver livestock lividly living lizard lubricant lubricate lucid luckily ' +
  'luckiness luckless lucrative ludicrous lugged lukewarm lullaby lumber luminance luminous lumpiness lumping lumpish ' +
  'lunacy lunar lunchbox luncheon lunchroom lunchtime lung lurch lure luridness lurk lushly lushness luster lustfully ' +
  'lustily lustiness lustrous lusty luxurious luxury lying lyrically lyricism lyricist lyrics macarena macaroni macaw ' +
  'mace machine machinist magazine magenta maggot magical magician magma magnesium magnetic magnetism magnetize ' +
  'magnifier magnify magnitude magnolia mahogany maimed majestic majesty majorette majority makeover maker makeshift ' +
  'making malformed malt mama mammal mammary mammogram manager managing manatee mandarin mandate mandatory mandolin ' +
  'manger mangle mango mangy manhandle manhole manhood manhunt manicotti manicure manifesto manila mankind manlike ' +
  'manliness manly manmade manned mannish manor manpower mantis mantra manual many map marathon marauding marbled ' +
  'marbles marbling march mardi margarine margarita margin marigold marina marine marital maritime marlin marmalade ' +
  'maroon married marrow marry marshland marshy marsupial marvelous marxism mascot masculine mashed mashing massager ' +
  'masses massive mastiff matador matchbook matchbox matcher matching matchless material maternal maternity math ' +
  'mating matriarch matrimony matrix matron matted matter maturely maturing maturity mauve maverick maximize maximum ' +
  'maybe mayday mayflower moaner moaning mobile mobility mobilize mobster mocha mocker mockup modified modify modular ' +
  'modulator module moisten moistness moisture molar molasses mold molecular molecule molehill mollusk mom monastery ' +
  'monday monetary monetize moneybags moneyless moneywise mongoose mongrel monitor monkhood monogamy monogram ' +
  'monologue monopoly monorail monotone monotype monoxide monsieur monsoon monstrous monthly monument moocher ' +
  'moodiness moody mooing moonbeam mooned moonlight moonlike moonlit moonrise moonscape moonshine moonstone moonwalk ' +
  'mop morale morality morally morbidity morbidly morphine morphing morse mortality mortally mortician mortified ' +
  'mortify mortuary mosaic mossy most mothball mothproof motion motivate motivator motive motocross motor motto ' +
  'mountable mountain mounted mounting mourner mournful mouse mousiness moustache mousy mouth movable move movie ' +
  'moving mower mowing much muck mud mug mulberry mulch mule mulled mullets multiple multiply multitask multitude ' +
  'mumble mumbling mumbo mummified mummify mummy mumps munchkin mundane municipal muppet mural murkiness murky ' +
  'murmuring muscular museum mushily mushiness mushroom mushy music musket muskiness musky mustang mustard muster ' +
  'mustiness musty mutable mutate mutation mute mutilated mutilator mutiny mutt mutual muzzle myself myspace mystified ' +
  'mystify myth nacho nag nail name naming nanny nanometer nape napkin napped napping nappy narrow nastily nastiness ' +
  'national native nativity natural nature naturist nautical navigate navigator navy nearby nearest nearly nearness ' +
  'neatly neatness nebula nebulizer nectar negate negation negative neglector negligee negligent negotiate nemeses ' +
  'nemesis neon nephew nerd nervous nervy nest net neurology neuron neurosis neurotic neuter neutron never next nibble ' +
  'nickname nicotine niece nifty nimble nimbly nineteen ninetieth ninja nintendo ninth nuclear nuclei nucleus nugget ' +
  'nullify number numbing numbly numbness numeral numerate numerator numeric numerous nuptials nursery nursing nurture ' +
  'nutcase nutlike nutmeg nutrient nutshell nuttiness nutty nuzzle nylon oaf oak oasis oat obedience obedient obituary ' +
  'object obligate obliged oblivion oblivious oblong obnoxious oboe obscure obscurity observant observer observing ' +
  'obsessed obsession obsessive obsolete obstacle obstinate obstruct obtain obtrusive obtuse obvious occultist ' +
  'occupancy occupant occupier occupy ocean ocelot octagon octane october octopus ogle oil oink ointment okay old ' +
  'olive olympics omega omen ominous omission omit omnivore onboard oncoming ongoing onion online onlooker only ' +
  'onscreen onset onshore onslaught onstage onto onward onyx oops ooze oozy opacity opal open operable operate ' +
  'operating operation operative operator opium opossum opponent oppose opposing opposite oppressed oppressor opt ' +
  'opulently osmosis other otter ouch ought ounce outage outback outbid outboard outbound outbreak outburst outcast ' +
  'outclass outcome outdated outdoors outer outfield outfit outflank outgoing outgrow outhouse outing outlast outlet ' +
  'outline outlook outlying outmatch outmost outnumber outplayed outpost outpour output outrage outrank outreach ' +
  'outright outscore outsell outshine outshoot outsider outskirts outsmart outsource outspoken outtakes outthink ' +
  'outward outweigh outwit oval ovary oven overact overall overarch overbid overbill overbite overblown overboard ' +
  'overbook overbuilt overcast overcoat overcome overcook overcrowd overdraft overdrawn overdress overdrive overdue ' +
  'overeager overeater overexert overfed overfeed overfill overflow overfull overgrown overhand overhang overhaul ' +
  'overhead overhear overheat overhung overjoyed overkill overlabor overlaid overlap overlay overload overlook ' +
  'overlord overlying overnight overpass overpay overplant overplay overpower overprice overrate overreach overreact ' +
  'override overripe overrule overrun overshoot overshot oversight oversized oversleep oversold overspend overstate ' +
  'overstay overstep overstock overstuff oversweet overtake overthrow overtime overtly overtone overture overturn ' +
  'overuse overvalue overview overwrite owl oxford oxidant oxidation oxidize oxidizing oxygen oxymoron oyster ozone ' +
  'paced pacemaker pacific pacifier pacifism pacifist pacify padded padding paddle paddling padlock pagan pager paging ' +
  'pajamas palace palatable palm palpable palpitate paltry pampered pamperer pampers pamphlet panama pancake pancreas ' +
  'panda pandemic pang panhandle panic panning panorama panoramic panther pantomime pantry pants pantyhose paparazzi ' +
  'papaya paper paprika papyrus parabola parachute parade paradox paragraph parakeet paralegal paralyses paralysis ' +
  'paralyze paramedic parameter paramount parasail parasite parasitic parcel parched parchment pardon parish parka ' +
  'parking parkway parlor parmesan parole parrot parsley parsnip partake parted parting partition partly partner ' +
  'partridge party passable passably passage passcode passenger passerby passing passion passive passivism passover ' +
  'passport password pasta pasted pastel pastime pastor pastrami pasture pasty patchwork patchy paternal paternity ' +
  'path patience patient patio patriarch patriot patrol patronage patronize pauper pavement paver pavestone pavilion ' +
  'paving pawing payable payback paycheck payday payee payer paying payment payphone payroll pebble pebbly pecan ' +
  'pectin peculiar peddling pediatric pedicure pedigree pedometer pegboard pelican pellet pelt pelvis penalize penalty ' +
  'pencil pendant pending penholder penknife pennant penniless penny penpal pension pentagon pentagram pep perceive ' +
  'percent perch percolate perennial perfected perfectly perfume periscope perish perjurer perjury perkiness perky ' +
  'perm peroxide perpetual perplexed persecute persevere persuaded persuader pesky peso pessimism pessimist pester ' +
  'pesticide petal petite petition petri petroleum petted petticoat pettiness petty petunia phantom phobia phoenix ' +
  'phonebook phoney phonics phoniness phony phosphate photo phrase phrasing placard placate placidly plank planner ' +
  'plant plasma plaster plastic plated platform plating platinum platonic platter platypus plausible plausibly ' +
  'playable playback player playful playgroup playhouse playing playlist playmaker playmate playoff playpen playroom ' +
  'playset plaything playtime plaza pleading pleat pledge plentiful plenty plethora plexiglas pliable plod plop plot ' +
  'plow ploy pluck plug plunder plunging plural plus plutonium plywood poach pod poem poet pogo pointed pointer ' +
  'pointing pointless pointy poise poison poker poking polar police policy polio polish politely polka polo polyester ' +
  'polygon polygraph polymer poncho pond pony popcorn pope poplar popper poppy popsicle populace popular populate ' +
  'porcupine pork porous porridge portable portal portfolio porthole portion portly portside poser posh posing ' +
  'possible possibly possum postage postal postbox postcard posted poster posting postnasal posture postwar pouch ' +
  'pounce pouncing pound pouring pout powdered powdering powdery power powwow pox praising prance prancing pranker ' +
  'prankish prankster prayer praying preacher preaching preachy preamble precinct precise precision precook precut ' +
  'predator predefine predict preface prefix preflight preformed pregame pregnancy pregnant preheated prelaunch prelaw ' +
  'prelude premiere premises premium prenatal preoccupy preorder prepaid prepay preplan preppy preschool prescribe ' +
  'preseason preset preshow president presoak press presume presuming preteen pretended pretender pretense pretext ' +
  'pretty pretzel prevail prevalent prevent preview previous prewar prewashed prideful pried primal primarily primary ' +
  'primate primer primp princess print prior prism prison prissy pristine privacy private privatize prize proactive ' +
  'probable probably probation probe probing probiotic problem procedure process proclaim procreate procurer prodigal ' +
  'prodigy produce product profane profanity professed professor profile profound profusely progeny prognosis program ' +
  'progress projector prologue prolonged promenade prominent promoter promotion prompter promptly prone prong ' +
  'pronounce pronto proofing proofread proofs propeller properly property proponent proposal propose props prorate ' +
  'protector protegee proton prototype protozoan protract protrude proud provable proved proven provided provider ' +
  'providing province proving provoke provoking provolone prowess prowler prowling proximity proxy prozac prude ' +
  'prudishly prune pruning pry psychic public publisher pucker pueblo pug pull pulmonary pulp pulsate pulse pulverize ' +
  'puma pumice pummel punch punctual punctuate punctured pungent punisher punk pupil puppet puppy purchase pureblood ' +
  'purebred purely pureness purgatory purge purging purifier purify purist puritan purity purple purplish purposely ' +
  'purr purse pursuable pursuant pursuit purveyor pushcart pushchair pusher pushiness pushing pushover pushpin pushup ' +
  'pushy putdown putt puzzle puzzling pyramid pyromania python quack quadrant quail quaintly quake quaking qualified ' +
  'qualifier qualify quality qualm quantum quarrel quarry quartered quarterly quarters quartet quench query quicken ' +
  'quickly quickness quicksand quickstep quiet quill quilt quintet quintuple quirk quit quiver quizzical quotable ' +
  'quotation quote rabid race racing racism rack racoon radar radial radiance radiantly radiated radiation radiator ' +
  'radio radish raffle raft rage ragged raging ragweed raider railcar railing railroad railway raisin rake raking ' +
  'rally ramble rambling ramp ramrod ranch rancidity random ranged ranger ranging ranked ranking ransack ranting rants ' +
  'rare rarity rascal rash rasping ravage raven ravine raving ravioli ravishing reabsorb reach reacquire reaction ' +
  'reactive reactor reaffirm ream reanalyze reappear reapply reappoint reapprove rearrange rearview reason reassign ' +
  'reassure reattach reawake rebalance rebate rebel rebirth reboot reborn rebound rebuff rebuild rebuilt reburial ' +
  'rebuttal recall recant recapture recast recede recent recess recharger recipient recital recite reckless reclaim ' +
  'recliner reclining recluse reclusive recognize recoil recollect recolor reconcile reconfirm reconvene recopy record ' +
  'recount recoup recovery recreate rectal rectangle rectified rectify recycled recycler recycling reemerge reenact ' +
  'reenter reentry reexamine referable referee reference refill refinance refined refinery refining refinish reflected ' +
  'reflector reflex reflux refocus refold reforest reformat reformed reformer reformist refract refrain refreeze ' +
  'refresh refried refueling refund refurbish refurnish refusal refuse refusing refutable refute regain regalia ' +
  'regally reggae regime region register registrar registry regress regretful regroup regular regulate regulator rehab ' +
  'reheat rehire rehydrate reimburse reissue reiterate rejoice rejoicing rejoin rekindle relapse relapsing relatable ' +
  'related relation relative relax relay relearn release relenting reliable reliably reliance reliant relic relieve ' +
  'relieving relight relish relive reload relocate relock reluctant rely remake remark remarry rematch remedial remedy ' +
  'remember reminder remindful remission remix remnant remodeler remold remorse remote removable removal removed ' +
  'remover removing rename renderer rendering rendition renegade renewable renewably renewal renewed renounce renovate ' +
  'renovator rentable rental rented renter reoccupy reoccur reopen reorder repackage repacking repaint repair repave ' +
  'repaying repayment repeal repeated repeater repent rephrase replace replay replica reply reporter repose repossess ' +
  'repost repressed reprimand reprint reprise reproach reprocess reproduce reprogram reps reptile reptilian repugnant ' +
  'repulsion repulsive repurpose reputable reputably request require requisite reroute rerun resale resample rescuer ' +
  'reseal research reselect reseller resemble resend resent reset reshape reshoot reshuffle residence residency ' +
  'resident residual residue resigned resilient resistant resisting resize resolute resolved resonant resonate resort ' +
  'resource respect resubmit result resume resupply resurface resurrect retail retainer retaining retake retaliate ' +
  'retention rethink retinal retired retiree retiring retold retool retorted retouch retrace retract retrain retread ' +
  'retreat retrial retrieval retriever retry return retying retype reunion reunite reusable reuse reveal reveler ' +
  'revenge revenue reverb revered reverence reverend reversal reverse reversing reversion revert revisable revise ' +
  'revision revisit revivable revival reviver reviving revocable revoke revolt revolver revolving reward rewash rewind ' +
  'rewire reword rework rewrap rewrite rhyme ribbon ribcage rice riches richly richness rickety ricotta riddance ' +
  'ridden ride riding rifling rift rigging rigid rigor rimless rimmed rind rink rinse rinsing riot ripcord ripeness ' +
  'ripening ripping ripple rippling riptide rise rising risk risotto ritalin ritzy rival riverbank riverbed riverboat ' +
  'riverside riveter riveting roamer roaming roast robbing robe robin robotics robust rockband rocker rocket rockfish ' +
  'rockiness rocking rocklike rockslide rockstar rocky rogue roman romp rope roping roster rosy rotten rotting rotunda ' +
  'roulette rounding roundish roundness roundup roundworm routine routing rover roving royal rubbed rubber rubbing ' +
  'rubble rubdown ruby ruckus rudder rug ruined rule rumble rumbling rummage rumor runaround rundown runner running ' +
  'runny runt runway rupture rural ruse rush rust rut sabbath sabotage sacrament sacred sacrifice sadden saddlebag ' +
  'saddled saddling sadly sadness safari safeguard safehouse safely safeness saffron saga sage sagging saggy said ' +
  'saint sake salad salami salaried salary saline salon saloon salsa salt salutary salute salvage salvaging salvation ' +
  'same sample sampling sanction sanctity sanctuary sandal sandbag sandbank sandbar sandblast sandbox sanded sandfish ' +
  'sanding sandlot sandpaper sandpit sandstone sandstorm sandworm sandy sanitary sanitizer sank santa sapling ' +
  'sappiness sappy sarcasm sarcastic sardine sash sasquatch sassy satchel satiable satin satirical satisfied satisfy ' +
  'saturate saturday sauciness saucy sauna savage savanna saved savings savior savor saxophone say scabbed scabby ' +
  'scalded scalding scale scaling scallion scallop scalping scam scandal scanner scanning scant scapegoat scarce ' +
  'scarcity scarecrow scared scarf scarily scariness scarring scary scavenger scenic schedule schematic scheme ' +
  'scheming schilling schnapps scholar science scientist scion scoff scolding scone scoop scooter scope scorch ' +
  'scorebook scorecard scored scoreless scorer scoring scorn scorpion scotch scoundrel scoured scouring scouting ' +
  'scouts scowling scrabble scraggly scrambled scrambler scrap scratch scrawny screen scribble scribe scribing ' +
  'scrimmage script scroll scrooge scrounger scrubbed scrubber scruffy scrunch scrutiny scuba scuff sculptor sculpture ' +
  'scurvy scuttle secluded secluding seclusion second secrecy secret sectional sector secular securely security sedan ' +
  'sedate sedation sedative sediment seduce seducing segment seismic seizing seldom selected selection selective ' +
  'selector self seltzer semantic semester semicolon semifinal seminar semisoft semisweet senate senator send senior ' +
  'senorita sensation sensitive sensitize sensually sensuous sepia september septic septum sequel sequence sequester ' +
  'series sermon serotonin serpent serrated serve service serving sesame sessions setback setting settle settling ' +
  'setup sevenfold seventeen seventh seventy severity shabby shack shaded shadily shadiness shading shadow shady shaft ' +
  'shakable shakily shakiness shaking shaky shale shallot shallow shame shampoo shamrock shank shanty shape shaping ' +
  'share sharpener sharper sharpie sharply sharpness shawl sheath shed sheep sheet shelf shell shelter shelve shelving ' +
  'sherry shield shifter shifting shiftless shifty shimmer shimmy shindig shine shingle shininess shining shiny ship ' +
  'shirt shivering shock shone shoplift shopper shopping shoptalk shore shortage shortcake shortcut shorten shorter ' +
  'shorthand shortlist shortly shortness shorts shortwave shorty shout shove showbiz showcase showdown shower showgirl ' +
  'showing showman shown showoff showpiece showplace showroom showy shrank shrapnel shredder shredding shrewdly shriek ' +
  'shrill shrimp shrine shrink shrivel shrouded shrubbery shrubs shrug shrunk shucking shudder shuffle shuffling shun ' +
  'shush shut shy siamese siberian sibling siding sierra siesta sift sighing silenced silencer silent silica silicon ' +
  'silk silliness silly silo silt silver similarly simile simmering simple simplify simply sincere sincerity singer ' +
  'singing single singular sinister sinless sinner sinuous sip siren sister sitcom sitter sitting situated situation ' +
  'sixfold sixteen sixth sixties sixtieth sixtyfold sizable sizably size sizing sizzle sizzling skater skating ' +
  'skedaddle skeletal skeleton skeptic sketch skewed skewer skid skied skier skies skiing skilled skillet skillful ' +
  'skimmed skimmer skimming skimpily skincare skinhead skinless skinning skinny skintight skipper skipping skirmish ' +
  'skirt skittle skydiver skylight skyline skype skyrocket skyward slab slacked slacker slacking slackness slacks ' +
  'slain slam slander slang slapping slapstick slashed slashing slate slather slaw sled sleek sleep sleet sleeve slept ' +
  'sliceable sliced slicer slicing slick slider slideshow sliding slighted slighting slightly slimness slimy slinging ' +
  'slingshot slinky slip slit sliver slobbery slogan sloped sloping sloppily sloppy slot slouching slouchy sludge slug ' +
  'slum slurp slush sly small smartly smartness smasher smashing smashup smell smelting smile smilingly smirk smite ' +
  'smith smitten smock smog smoked smokeless smokiness smoking smoky smolder smooth smother smudge smudgy smuggler ' +
  'smuggling smugly smugness snack snagged snaking snap snare snarl snazzy sneak sneer sneeze sneezing snide sniff ' +
  'snippet snipping snitch snooper snooze snore snoring snorkel snort snout snowbird snowboard snowbound snowcap ' +
  'snowdrift snowdrop snowfall snowfield snowflake snowiness snowless snowman snowplow snowshoe snowstorm snowsuit ' +
  'snowy snub snuff snuggle snugly snugness speak spearfish spearhead spearman spearmint species specimen specked ' +
  'speckled specks spectacle spectator spectrum speculate speech speed spellbind speller spelling spendable spender ' +
  'spending spent spew sphere spherical sphinx spider spied spiffy spill spilt spinach spinal spindle spinner spinning ' +
  'spinout spinster spiny spiral spirited spiritism spirits spiritual splashed splashing splashy splatter spleen ' +
  'splendid splendor splice splicing splinter splotchy splurge spoilage spoiled spoiler spoiling spoils spoken ' +
  'spokesman sponge spongy sponsor spoof spookily spooky spool spoon spore sporting sports sporty spotless spotlight ' +
  'spotted spotter spotting spotty spousal spouse spout sprain sprang sprawl spray spree sprig spring sprinkled ' +
  'sprinkler sprint sprite sprout spruce sprung spry spud spur sputter spyglass squabble squad squall squander squash ' +
  'squatted squatter squatting squeak squealer squealing squeamish squeegee squeeze squeezing squid squiggle squiggly ' +
  'squint squire squirt squishier squishy stability stabilize stable stack stadium staff stage staging stagnant ' +
  'stagnate stainable stained staining stainless stalemate staleness stalling stallion stamina stammer stamp stand ' +
  'stank staple stapling starboard starch stardom stardust starfish stargazer staring stark starless starlet starlight ' +
  'starlit starring starry starship starter starting startle startling startup starved starving stash state static ' +
  'statistic statue stature status statute statutory staunch stays steadfast steadier steadily steadying steam steed ' +
  'steep steerable steering steersman stegosaur stellar stem stench stencil step stereo sterile sterility sterilize ' +
  'sterling sternness sternum stew stick stiffen stiffly stiffness stifle stifling stillness stilt stimulant stimulate ' +
  'stimuli stimulus stinger stingily stinging stingray stingy stinking stinky stipend stipulate stir stitch stock ' +
  'stoic stoke stole stomp stonewall stoneware stonework stoning stony stood stooge stool stoop stoplight stoppable ' +
  'stoppage stopped stopper stopping stopwatch storable storage storeroom storewide storm stout stove stowaway stowing ' +
  'straddle straggler strained strainer straining strangely stranger strangle strategic strategy stratus straw stray ' +
  'streak stream street strength strenuous strep stress stretch strewn stricken strict stride strife strike striking ' +
  'strive striving strobe strode stroller strongbox strongly strongman struck structure strudel struggle strum strung ' +
  'strut stubbed stubble stubbly stubborn stucco stuck student studied studio study stuffed stuffing stuffy stumble ' +
  'stumbling stump stung stunned stunner stunning stunt stupor sturdily sturdy styling stylishly stylist stylized ' +
  'stylus suave subarctic subatomic subdivide subdued subduing subfloor subgroup subheader subject sublease sublet ' +
  'sublevel sublime submarine submerge submersed submitter subpanel subpar subplot subprime subscribe subscript ' +
  'subsector subside subsiding subsidize subsidy subsoil subsonic substance subsystem subtext subtitle subtly subtotal ' +
  'subtract subtype suburb subway subwoofer subzero succulent such suction sudden sudoku suds sufferer suffering ' +
  'suffice suffix suffocate suffrage sugar suggest suing suitable suitably suitcase suitor sulfate sulfide sulfite ' +
  'sulfur sulk sullen sulphate sulphuric sultry superbowl superglue superhero superior superjet superman supermom ' +
  'supernova supervise supper supplier supply support supremacy supreme surcharge surely sureness surface surfacing ' +
  'surfboard surfer surgery surgical surging surname surpass surplus surprise surreal surrender surrogate surround ' +
  'survey survival survive surviving survivor sushi suspect suspend suspense sustained sustainer swab swaddling ' +
  'swagger swampland swan swapping swarm sway swear sweat sweep swell swept swerve swifter swiftly swiftness swimmable ' +
  'swimmer swimming swimsuit swimwear swinger swinging swipe swirl switch swivel swizzle swooned swoop swoosh swore ' +
  'sworn swung sycamore sympathy symphonic symphony symptom synapse syndrome synergy synopses synopsis synthesis ' +
  'synthetic syrup system t-shirt tabasco tabby tableful tables tablet tableware tabloid tackiness tacking tackle ' +
  'tackling tacky taco tactful tactical tactics tactile tactless tadpole taekwondo tag tainted take taking talcum ' +
  'talisman tall talon tamale tameness tamer tamper tank tanned tannery tanning tantrum tapeless tapered tapering ' +
  'tapestry tapioca tapping taps tarantula target tarmac tarnish tarot tartar tartly tartness task tassel taste ' +
  'tastiness tasting tasty tattered tattle tattling tattoo taunt tavern thank that thaw theater theatrics thee theft ' +
  'theme theology theorize thermal thermos thesaurus these thesis thespian thicken thicket thickness thieving thievish ' +
  'thigh thimble thing think thinly thinner thinness thinning thirstily thirsting thirsty thirteen thirty thong thorn ' +
  'those thousand thrash thread threaten threefold thrift thrill thrive thriving throat throbbing throng throttle ' +
  'throwaway throwback thrower throwing thud thumb thumping thursday thus thwarting thyself tiara tibia tidal tidbit ' +
  'tidiness tidings tidy tiger tighten tightly tightness tightrope tightwad tigress tile tiling till tilt timid timing ' +
  'timothy tinderbox tinfoil tingle tingling tingly tinker tinkling tinsel tinsmith tint tinwork tiny tipoff tipped ' +
  'tipper tipping tiptoeing tiptop tiring tissue trace tracing track traction tractor trade trading tradition traffic ' +
  'tragedy trailing trailside train traitor trance tranquil transfer transform translate transpire transport transpose ' +
  'trapdoor trapeze trapezoid trapped trapper trapping traps trash travel traverse travesty tray treachery treading ' +
  'treadmill treason treat treble tree trekker tremble trembling tremor trench trend trespass triage trial triangle ' +
  'tribesman tribunal tribune tributary tribute triceps trickery trickily tricking trickle trickster tricky tricolor ' +
  'tricycle trident tried trifle trifocals trillion trilogy trimester trimmer trimming trimness trinity trio tripod ' +
  'tripping triumph trivial trodden trolling trombone trophy tropical tropics trouble troubling trough trousers trout ' +
  'trowel truce truck truffle trump trunks trustable trustee trustful trusting trustless truth try tubby tubeless ' +
  'tubular tucking tuesday tug tuition tulip tumble tumbling tummy turban turbine turbofan turbojet turbulent turf ' +
  'turkey turmoil turret turtle tusk tutor tutu tux tweak tweed tweet tweezers twelve twentieth twenty twerp twice ' +
  'twiddle twiddling twig twilight twine twins twirl twistable twisted twister twisting twisty twitch twitter tycoon ' +
  'tying tyke udder ultimate ultimatum ultra umbilical umbrella umpire unabashed unable unadorned unadvised unafraid ' +
  'unaired unaligned unaltered unarmored unashamed unaudited unawake unaware unbaked unbalance unbeaten unbend unbent ' +
  'unbiased unbitten unblended unblessed unblock unbolted unbounded unboxed unbraided unbridle unbroken unbuckled ' +
  'unbundle unburned unbutton uncanny uncapped uncaring uncertain unchain unchanged uncharted uncheck uncivil unclad ' +
  'unclaimed unclamped unclasp uncle unclip uncloak unclog unclothed uncoated uncoiled uncolored uncombed uncommon ' +
  'uncooked uncork uncorrupt uncounted uncouple uncouth uncover uncross uncrown uncrushed uncured uncurious uncurled ' +
  'uncut undamaged undated undaunted undead undecided undefined underage underarm undercoat undercook undercut ' +
  'underdog underdone underfed underfeed underfoot undergo undergrad underhand underline underling undermine undermost ' +
  'underpaid underpass underpay underrate undertake undertone undertook undertow underuse underwear underwent ' +
  'underwire undesired undiluted undivided undocked undoing undone undrafted undress undrilled undusted undying ' +
  'unearned unearth unease uneasily uneasy uneatable uneaten unedited unelected unending unengaged unenvied unequal ' +
  'unethical uneven unexpired unexposed unfailing unfair unfasten unfazed unfeeling unfiled unfilled unfitted ' +
  'unfitting unfixable unfixed unflawed unfocused unfold unfounded unframed unfreeze unfrosted unfrozen unfunded ' +
  'unglazed ungloved unglue ungodly ungraded ungreased unguarded unguided unhappily unhappy unharmed unhealthy unheard ' +
  'unhearing unheated unhelpful unhidden unhinge unhitched unholy unhook unicorn unicycle unified unifier uniformed ' +
  'uniformly unify unimpeded uninjured uninstall uninsured uninvited union uniquely unisexual unison unissued unit ' +
  'universal universe unjustly unkempt unkind unknotted unknowing unknown unlaced unlatch unlawful unleaded unlearned ' +
  'unleash unless unleveled unlighted unlikable unlimited unlined unlinked unlisted unlit unlivable unloaded unloader ' +
  'unlocked unlocking unlovable unloved unlovely unloving unluckily unlucky unmade unmanaged unmanned unmapped ' +
  'unmarked unmasked unmasking unmatched unmindful unmixable unmixed unmolded unmoral unmovable unmoved unmoving ' +
  'unnamable unnamed unnatural unneeded unnerve unnerving unnoticed unopened unopposed unpack unpadded unpaid ' +
  'unpainted unpaired unpaved unpeeled unpicked unpiloted unpinned unplanned unplanted unpleased unpledged unplowed ' +
  'unplug unpopular unproven unquote unranked unrated unraveled unreached unread unreal unreeling unrefined unrelated ' +
  'unrented unrest unretired unrevised unrigged unripe unrivaled unroasted unrobed unroll unruffled unruly unrushed ' +
  'unsaddle unsafe unsaid unsalted unsaved unsavory unscathed unscented unscrew unsealed unseated unsecured unseeing ' +
  'unseemly unseen unselect unselfish unsent unsettled unshackle unshaken unshaved unshaven unsheathe unshipped ' +
  'unsightly unsigned unskilled unsliced unsmooth unsnap unsocial unsoiled unsold unsolved unsorted unspoiled unspoken ' +
  'unstable unstaffed unstamped unsteady unsterile unstirred unstitch unstopped unstuck unstuffed unstylish unsubtle ' +
  'unsubtly unsuited unsure unsworn untagged untainted untaken untamed untangled untapped untaxed unthawed unthread ' +
  'untidy untie until untimed untimely untitled untoasted untold untouched untracked untrained untreated untried ' +
  'untrimmed untrue untruth unturned untwist untying unusable unused unusual unvalued unvaried unvarying unveiled ' +
  'unveiling unvented unviable unvisited unvocal unwanted unwarlike unwary unwashed unwatched unweave unwed unwelcome ' +
  'unwell unwieldy unwilling unwind unwired unwitting unwomanly unworldly unworn unworried unworthy unwound unwoven ' +
  'unwrapped unwritten unzip upbeat upchuck upcoming upcountry update upfront upgrade upheaval upheld uphill uphold ' +
  'uplifted uplifting upload upon upper upright uprising upriver uproar uproot upscale upside upstage upstairs upstart ' +
  'upstate upstream upstroke upswing uptake uptight uptown upturned upward upwind uranium urban urchin urethane ' +
  'urgency urgent urging urologist urology usable usage useable used uselessly user usher usual utensil utility ' +
  'utilize utmost utopia utter vacancy vacant vacate vacation vagabond vagrancy vagrantly vaguely vagueness valiant ' +
  'valid valium valley valuables value vanilla vanish vanity vanquish vantage vaporizer variable variably varied ' +
  'variety various varmint varnish varsity varying vascular vaseline vastly vastness veal vegan veggie vehicular ' +
  'velcro velocity velvet vendetta vending vendor veneering vengeful venomous ventricle venture venue venus verbalize ' +
  'verbally verbose verdict verify verse version versus vertebrae vertical vertigo very vessel vest veteran veto ' +
  'vexingly viability viable vibes vice vicinity victory video viewable viewer viewing viewless viewpoint vigorous ' +
  'village villain vindicate vineyard vintage violate violation violator violet violin viper viral virtual virtuous ' +
  'virus visa viscosity viscous viselike visible visibly vision visiting visitor visor vista vitality vitalize vitally ' +
  'vitamins vivacious vividly vividness vixen vocalist vocalize vocally vocation voice voicing void volatile volley ' +
  'voltage volumes voter voting voucher vowed vowel voyage wackiness wad wafer waffle waged wager wages waggle wagon ' +
  'wake waking walk walmart walnut walrus waltz wand wannabe wanted wanting wasabi washable washbasin washboard ' +
  'washbowl washcloth washday washed washer washhouse washing washout washroom washstand washtub wasp wasting watch ' +
  'water waviness waving wavy whacking whacky wham wharf wheat whenever whiff whimsical whinny whiny whisking whoever ' +
  'whole whomever whoopee whooping whoops why wick widely widen widget widow width wieldable wielder wife wifi ' +
  'wikipedia wildcard wildcat wilder wildfire wildfowl wildland wildlife wildly wildness willed willfully willing ' +
  'willow willpower wilt wimp wince wincing wind wing winking winner winnings winter wipe wired wireless wiring wiry ' +
  'wisdom wise wish wisplike wispy wistful wizard wobble wobbling wobbly wok wolf wolverine womanhood womankind ' +
  'womanless womanlike womanly womb woof wooing wool woozy word work worried worrier worrisome worry worsening ' +
  'worshiper worst wound woven wow wrangle wrath wreath wreckage wrecker wrecking wrench wriggle wriggly wrinkle ' +
  'wrinkly wrist writing written wrongdoer wronged wrongful wrongly wrongness wrought xbox xerox yahoo yam yanking ' +
  'yapping yard yarn yeah yearbook yearling yearly yearning yeast yelling yelp yen yesterday yiddish yield yin yippee ' +
  'yo-yo yodel yoga yogurt yonder yoyo yummy zap zealous zebra zen zeppelin zero zestfully zesty zigzagged zipfile ' +
  'zipping zippy zips zit zodiac zombie zone zoning zookeeper zoologist zoology zoom';
