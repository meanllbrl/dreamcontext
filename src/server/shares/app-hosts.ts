/**
 * The App host store (app-sabit-pwa plan C3) and the one function that decides which App hosts
 * are live (C2 `desiredAppHosts`, with the widget input W-D3).
 *
 * One file per App: `<mac store>/app-hosts/<key>.json` (dir 0700, files 0600, lstat + realpath
 * containment + O_NOFOLLOW, atomic temp + rename). A `key` (8 chars base32) is minted once per
 * `appHash` and is the App's permanent host `<slug>-<key>.dreamcontext.app`; `cookiePrefix` is
 * fixed per key. Sessions and tickets are kept as `sha256` only: the cookie and the ticket hold 32
 * random bytes the Mac never writes down (D6). A revoked session or ticket is deleted, so
 * "unknown" and "revoked" are one state. Every write emits `onChange(key)` (C2's recompute).
 *
 * Removal happens only through {@link AppHostStore.remove}, called by the two App removal sites.
 */
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import {
  chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync,
  realpathSync, renameSync, rmSync, writeSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { ensureStoreDir, macStoreDir } from '../../lib/handsfree/mac/identity.js';
import { isValidVerifier, type ScryptVerifier } from '../handsfree-auth.js';
import { APP_KEY_RE, LIMITS } from '../../lib/handsfree/mac/edge-contract.js';
import { linkToken } from './link-token.js';

/** An App host key (C1 `APP_KEY_RE`, from the edge contract). */
export { APP_KEY_RE };
/** App hosts per Mac (C1 `appHostsPerSlug`, from the edge contract). */
export const APP_HOSTS_PER_SLUG: number = LIMITS.appHostsPerSlug;
export const GUEST_SESSION_TTL_MS = 90 * 24 * 60 * 60_000;
export const OWNER_SESSION_TTL_MS = 90 * 24 * 60 * 60_000;
/** A sliding session is extended (and its cookie re-sent) at most this often. */
export const SESSION_REFRESH_MS = 24 * 60 * 60_000;
/** `lastSeen` is written back at most this often (a session's first return is always written). */
export const LAST_SEEN_WRITE_MS = 60 * 60_000;
export const GUEST_INSTALL_TTL_MS = 24 * 60 * 60_000;
export const OWNER_INSTALL_TTL_MS = 60 * 60_000;
export const OWNER_OPEN_TTL_MS = 10 * 60_000;
/** Live tickets of one purpose a chain may hold (D8: a third drops the oldest). */
export const TICKETS_PER_CHAIN = 2;
/** The size guard (C3). */
export const SESSION_FILE_CAP = 2000;
export const RECENT_SESSION_MS = 7 * 24 * 60 * 60_000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const CHAIN_RE = /^[A-Za-z0-9_-]{12}$/;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const SCRYPT_PARAMS = { N: 1 << 15, r: 8, p: 1, keylen: 32 };
const SCRYPT_MAXMEM = 128 * 1024 * 1024;

export type SessionKind = 'guest' | 'owner';
export type TicketPurpose = 'install' | 'owner-open';
export type AppShareAccess = 'view' | 'edit';

export interface AppHostShare {
  /** 256 bits, 43 base62 chars (link-token.ts; an older link may be base64url): the link `/k/<token>` (it IS the link, so it is kept, 0600). */
  token: string;
  passwordVerifier: ScryptVerifier | null;
  access: AppShareAccess;
  ai: boolean;
  open: boolean;
  renewedAt: number;
}

export interface AppHostSession {
  idSha256: string;
  chain: string;
  kind: SessionKind;
  deviceId?: string;
  label: string;
  createdAt: number;
  lastSeen: number;
  expiresAt: number;
  installed: boolean;
}

export interface AppHostTicket {
  idSha256: string;
  chain: string;
  kind: SessionKind;
  purpose: TicketPurpose;
  deviceId?: string;
  createdAt: number;
  expiresAt: number;
}

export interface AppHostRecord {
  v: 1;
  key: string;
  appHash: string;
  cookiePrefix: string;
  share: AppHostShare | null;
  sessions: AppHostSession[];
  tickets: AppHostTicket[];
  /** The key of this App's home-screen tokens ({@link AppHostStore.homeToken}); made on first use. */
  homeSecret?: string;
}

export class AppHostStoreError extends Error {
  constructor(readonly code: 'store_full' | 'not_found' | 'bad_input' | 'unsafe_path', message: string) {
    super(message);
    this.name = 'AppHostStoreError';
  }
}

export const sha256Hex = (v: string): string => createHash('sha256').update(v, 'utf8').digest('hex');
const secret = (): string => randomBytes(32).toString('base64url');
const newChain = (): string => randomBytes(9).toString('base64url');
const homeMac = (homeSecret: string, key: string, chain: string): string => createHmac('sha256', homeSecret).update(`home|${key}|${chain}`, 'utf8').digest('base64url');

/** `n` chars of lowercase base32 (256 % 32 = 0: unbiased). */
export function randomBase32(n: number): string {
  const b = randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i++) out += BASE32[b[i] % 32];
  return out;
}

// ─── the share password (D7): an scrypt verifier with the hands-free passphrase's parameters ──

function scryptAsync(pass: string, salt: Buffer, keylen: number, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((res, rej) => {
    scrypt(pass, salt, keylen, { N, r, p, maxmem: SCRYPT_MAXMEM }, (err, key) => (err ? rej(err) : res(key)));
  });
}

/** The verifier of a share password (the password itself is never written; not normalised). */
export async function shareVerifier(password: string): Promise<ScryptVerifier> {
  const salt = randomBytes(16);
  const { N, r, p, keylen } = SCRYPT_PARAMS;
  const hash = await scryptAsync(password, salt, keylen, N, r, p);
  return { algo: 'scrypt', N, r, p, keylen, salt: salt.toString('base64'), hash: hash.toString('base64') };
}

export async function checkShareVerifier(password: string, v: ScryptVerifier): Promise<boolean> {
  if (!isValidVerifier(v) || password.length === 0 || password.length > 200) return false;
  const expected = Buffer.from(v.hash, 'base64');
  const got = await scryptAsync(password, Buffer.from(v.salt, 'base64'), v.keylen, v.N, v.r, v.p);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

// ─── device labels (D17) ────────────────────────────────────────────────────

const MONTHS_TR = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];

/** "iPhone · ilk 3 Ara": the device kind from the User-Agent at mint plus the first-seen date. */
export function deviceLabel(userAgent: string | undefined, now: number): string {
  const ua = String(userAgent ?? '');
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux|CrOS/.test(ua) ? 'Linux' : 'Cihaz';
  const d = new Date(now);
  return `${kind} · ilk ${d.getDate()} ${MONTHS_TR[d.getMonth()]}`;
}

// ─── record validation (the file is read back from disk: hostile input) ─────

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isKind = (v: unknown): v is SessionKind => v === 'guest' || v === 'owner';
const isDevice = (v: unknown): boolean => v === undefined || (typeof v === 'string' && v.length > 0 && v.length <= 128);

function validSession(v: unknown): v is AppHostSession {
  return isObj(v) && typeof v.idSha256 === 'string' && HEX64_RE.test(v.idSha256) && typeof v.chain === 'string' && CHAIN_RE.test(v.chain)
    && isKind(v.kind) && isDevice(v.deviceId) && (v.kind === 'guest' || typeof v.deviceId === 'string')
    && typeof v.label === 'string' && v.label.length <= 80 && isNum(v.createdAt) && isNum(v.lastSeen) && isNum(v.expiresAt)
    && typeof v.installed === 'boolean';
}

function validTicket(v: unknown): v is AppHostTicket {
  return isObj(v) && typeof v.idSha256 === 'string' && HEX64_RE.test(v.idSha256) && typeof v.chain === 'string' && CHAIN_RE.test(v.chain)
    && isKind(v.kind) && (v.purpose === 'install' || v.purpose === 'owner-open') && isDevice(v.deviceId)
    && (v.kind === 'guest' || typeof v.deviceId === 'string') && isNum(v.createdAt) && isNum(v.expiresAt);
}

function validShare(v: unknown): v is AppHostShare | null {
  if (v === null) return true;
  return isObj(v) && typeof v.token === 'string' && SECRET_RE.test(v.token)
    && (v.passwordVerifier === null || isValidVerifier(v.passwordVerifier))
    && (v.access === 'view' || v.access === 'edit') && typeof v.ai === 'boolean' && typeof v.open === 'boolean' && isNum(v.renewedAt);
}

/** A record as read from disk, or null when any field is off (the file is then left alone). */
export function parseAppHostRecord(v: unknown): AppHostRecord | null {
  if (!isObj(v) || v.v !== 1 || typeof v.key !== 'string' || !APP_KEY_RE.test(v.key)) return null;
  if (typeof v.appHash !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(v.appHash)) return null;
  if (typeof v.cookiePrefix !== 'string' || !/^[a-z2-7]{10}\.$/.test(v.cookiePrefix)) return null;
  if (!validShare(v.share)) return null;
  if (!Array.isArray(v.sessions) || !v.sessions.every(validSession)) return null;
  if (!Array.isArray(v.tickets) || !v.tickets.every(validTicket)) return null;
  if (v.homeSecret !== undefined && (typeof v.homeSecret !== 'string' || !SECRET_RE.test(v.homeSecret))) return null;
  return {
    v: 1, key: v.key, appHash: v.appHash, cookiePrefix: v.cookiePrefix,
    share: v.share as AppHostShare | null,
    sessions: v.sessions as AppHostSession[], tickets: v.tickets as AppHostTicket[],
    ...(v.homeSecret ? { homeSecret: v.homeSecret as string } : {}),
  };
}

// ─── the store ──────────────────────────────────────────────────────────────

export interface AppHostStoreDeps {
  home: () => string;
  now: () => number;
  /** Every write (C2's recompute event). */
  onChange?: (key: string) => void;
  /** The size guard's session cap (default {@link SESSION_FILE_CAP}; tests lower it). */
  sessionCap?: number;
}

export interface MintSessionInput {
  kind: SessionKind;
  /** The chain of a sibling session (install transfer); a new chain when absent. */
  chain?: string;
  deviceId?: string;
  label: string;
  installed?: boolean;
}

export interface GuestChain { chain: string; label: string; lastSeen: number }

const clone = (r: AppHostRecord): AppHostRecord => JSON.parse(JSON.stringify(r)) as AppHostRecord;

export class AppHostStore {
  private cache: Map<string, AppHostRecord> | null = null;

  constructor(private readonly deps: AppHostStoreDeps) {}

  /** `<mac store>/app-hosts` (made 0700 when missing; a symlinked folder is refused). */
  dir(): string {
    return join(macStoreDir(this.deps.home()), 'app-hosts');
  }

  private ensureDir(): string {
    ensureStoreDir(this.deps.home());
    const dir = this.dir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new AppHostStoreError('unsafe_path', 'the app-hosts store folder is not a plain folder');
    try { chmodSync(dir, 0o700); } catch { /* the files are 0600 regardless */ }
    return dir;
  }

  private fileOf(key: string): string {
    if (!APP_KEY_RE.test(key)) throw new AppHostStoreError('bad_input', 'bad app host key');
    return join(this.dir(), `${key}.json`);
  }

  private readFile(key: string): AppHostRecord | null {
    const dir = this.dir();
    const p = this.fileOf(key);
    let realDir: string;
    try {
      const dst = lstatSync(dir);
      if (dst.isSymbolicLink() || !dst.isDirectory()) return null;
      realDir = realpathSync(dir);
      const st = lstatSync(p);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
      if (!realpathSync(p).startsWith(realDir + sep)) return null;
    } catch { return null; }
    let fd: number;
    try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
      const buf = Buffer.alloc(st.size);
      let off = 0;
      while (off < st.size) { const n = readSync(fd, buf, off, st.size - off, off); if (n <= 0) break; off += n; }
      const rec = parseAppHostRecord(JSON.parse(buf.subarray(0, off).toString('utf8')));
      return rec && rec.key === key ? rec : null;
    } catch { return null; } finally { closeSync(fd); }
  }

  private writeFile(rec: AppHostRecord): void {
    const dir = this.ensureDir();
    const p = this.fileOf(rec.key);
    if (!realpathSync(dir).startsWith(realpathSync(macStoreDir(this.deps.home())) + sep)) throw new AppHostStoreError('unsafe_path', 'the app-hosts folder escapes the Mac store');
    try { if (lstatSync(p).isSymbolicLink()) throw new AppHostStoreError('unsafe_path', 'refusing to write over a symlink'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const tmp = `${p}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeSync(fd, JSON.stringify(rec)); } finally { closeSync(fd); }
    try { renameSync(tmp, p); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  }

  private all(): Map<string, AppHostRecord> {
    if (this.cache) return this.cache;
    const map = new Map<string, AppHostRecord>();
    let names: string[] = [];
    try {
      const st = lstatSync(this.dir());
      if (!st.isSymbolicLink() && st.isDirectory()) names = readdirSync(this.dir());
    } catch { names = []; }
    for (const n of names) {
      const m = /^([a-z2-7]{8})\.json$/.exec(n);
      if (!m) continue;
      const rec = this.readFile(m[1]);
      if (rec) map.set(rec.key, rec);
    }
    this.cache = map;
    return map;
  }

  /** Persist then publish (the cache moves only after the file did). */
  private commit(rec: AppHostRecord): AppHostRecord {
    this.writeFile(rec);
    this.all().set(rec.key, rec);
    this.deps.onChange?.(rec.key);
    return rec;
  }

  /** Expired sessions and tickets go on every write. */
  private pruned(rec: AppHostRecord, now: number): AppHostRecord {
    const r = clone(rec);
    r.sessions = r.sessions.filter((s) => s.expiresAt > now);
    r.tickets = r.tickets.filter((t) => t.expiresAt > now);
    return r;
  }

  private mutate(key: string, fn: (r: AppHostRecord, now: number) => void): AppHostRecord {
    const cur = this.all().get(key);
    if (!cur) throw new AppHostStoreError('not_found', `no app host ${key}`);
    const now = this.deps.now();
    const r = this.pruned(cur, now);
    fn(r, now);
    return this.commit(r);
  }

  /** Every record (copies). */
  list(): AppHostRecord[] {
    return [...this.all().values()].map(clone);
  }

  read(key: string): AppHostRecord | null {
    const r = APP_KEY_RE.test(key) ? this.all().get(key) : undefined;
    return r ? clone(r) : null;
  }

  byHash(appHash: string): AppHostRecord | null {
    for (const r of this.all().values()) if (r.appHash === appHash) return clone(r);
    return null;
  }

  /** The App's key, minted once (with its cookie prefix) the first time it is asked for. */
  ensureKey(appHash: string): string {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(appHash)) throw new AppHostStoreError('bad_input', 'bad app hash');
    const have = this.byHash(appHash);
    if (have) return have.key;
    const taken = this.all();
    let key = randomBase32(8);
    while (taken.has(key)) key = randomBase32(8);
    this.commit({ v: 1, key, appHash, cookiePrefix: `${randomBase32(10)}.`, share: null, sessions: [], tickets: [] });
    return key;
  }

  /** The App was removed (`retireAppRuntime`, `handleAppDelete`): its host store goes. */
  remove(appHash: string): string | null {
    const rec = this.byHash(appHash);
    if (!rec) return null;
    rmSync(this.fileOf(rec.key), { force: true });
    this.all().delete(rec.key);
    this.deps.onChange?.(rec.key);
    return rec.key;
  }

  // ─── the share ───

  /** Open the App's fixed share (a token is minted the first time; the same link afterwards). */
  openShare(key: string, opts: { access: AppShareAccess; ai: boolean }): AppHostRecord {
    return this.mutate(key, (r, now) => {
      r.share = r.share
        ? { ...r.share, access: opts.access, ai: opts.ai, open: true }
        : { token: linkToken(), passwordVerifier: null, access: opts.access, ai: opts.ai, open: true, renewedAt: now };
    });
  }

  /** "Linki kapat": the token, the verifier and the guests stay (D5). */
  closeShare(key: string): AppHostRecord {
    return this.mutate(key, (r) => { if (r.share) r.share.open = false; });
  }

  updateShare(key: string, patch: Partial<Pick<AppHostShare, 'access' | 'ai' | 'passwordVerifier'>>): AppHostRecord {
    return this.mutate(key, (r) => {
      if (!r.share) throw new AppHostStoreError('not_found', `app host ${key} has no share`);
      if (patch.access !== undefined) r.share.access = patch.access;
      if (patch.ai !== undefined) r.share.ai = patch.ai;
      if (patch.passwordVerifier !== undefined) r.share.passwordVerifier = patch.passwordVerifier;
    });
  }

  /** "Linki yenile": a new token; every guest session and guest ticket revoked (D5). */
  renew(key: string): AppHostRecord {
    return this.mutate(key, (r, now) => {
      if (!r.share) throw new AppHostStoreError('not_found', `app host ${key} has no share`);
      r.share.token = linkToken();
      r.share.renewedAt = now;
      r.sessions = r.sessions.filter((s) => s.kind !== 'guest');
      r.tickets = r.tickets.filter((t) => t.kind !== 'guest');
    });
  }

  // ─── sessions ───

  /** The live session a cookie value names (unexpired), or null. */
  findSession(key: string, cookieValue: string | null): AppHostSession | null {
    if (!cookieValue || !SECRET_RE.test(cookieValue)) return null;
    const r = this.all().get(key);
    if (!r) return null;
    const id = sha256Hex(cookieValue);
    const now = this.deps.now();
    const s = r.sessions.find((x) => x.idSha256 === id && x.expiresAt > now);
    return s ? { ...s } : null;
  }

  /** A session by its hash (any expiry), or null. */
  sessionById(key: string, idSha256: string): AppHostSession | null {
    const s = this.all().get(key)?.sessions.find((x) => x.idSha256 === idSha256);
    return s ? { ...s } : null;
  }

  /**
   * A new session (persisted at mint, D6). Past {@link SESSION_FILE_CAP} the never-returned guest
   * sessions go first, then the least recently seen guests not seen for 7 days; owner sessions and
   * recent ones never go. Nothing left to drop: `store_full` (the door's 429).
   */
  mintSession(key: string, input: MintSessionInput): { value: string; session: AppHostSession } {
    if (input.kind === 'owner' && !input.deviceId) throw new AppHostStoreError('bad_input', 'an owner session is bound to a device');
    if (input.chain !== undefined && !CHAIN_RE.test(input.chain)) throw new AppHostStoreError('bad_input', 'bad chain');
    const value = secret();
    let session!: AppHostSession;
    this.mutate(key, (r, now) => {
      while (r.sessions.length >= (this.deps.sessionCap ?? SESSION_FILE_CAP)) {
        const guests = r.sessions.filter((s) => s.kind === 'guest' && s.lastSeen < now - RECENT_SESSION_MS);
        const never = r.sessions.filter((s) => s.kind === 'guest' && s.lastSeen <= s.createdAt && s.lastSeen < now - RECENT_SESSION_MS);
        const pool = never.length ? never : guests;
        if (!pool.length) throw new AppHostStoreError('store_full', `app host ${key} holds ${r.sessions.length} sessions`);
        const drop = pool.reduce((a, b) => (b.lastSeen < a.lastSeen ? b : a));
        r.sessions = r.sessions.filter((s) => s !== drop);
      }
      session = {
        idSha256: sha256Hex(value),
        chain: input.chain ?? newChain(),
        kind: input.kind,
        ...(input.deviceId ? { deviceId: input.deviceId } : {}),
        label: input.label.slice(0, 80),
        createdAt: now,
        lastSeen: now,
        expiresAt: now + (input.kind === 'owner' ? OWNER_SESSION_TTL_MS : GUEST_SESSION_TTL_MS),
        installed: input.installed === true,
      };
      r.sessions.push(session);
    });
    return { value, session: { ...session } };
  }

  /**
   * A request with this session arrived: `lastSeen` moves (written on the first return and at most
   * hourly after), and once a day the expiry slides (`refreshed`: send a new Set-Cookie).
   */
  touchSession(key: string, idSha256: string): { refreshed: boolean } {
    const r = this.all().get(key);
    const s = r?.sessions.find((x) => x.idSha256 === idSha256);
    if (!r || !s) return { refreshed: false };
    const now = this.deps.now();
    const ttl = s.kind === 'owner' ? OWNER_SESSION_TTL_MS : GUEST_SESSION_TTL_MS;
    const refresh = now - (s.expiresAt - ttl) >= SESSION_REFRESH_MS;
    const firstReturn = s.lastSeen <= s.createdAt && now > s.createdAt;
    if (!refresh && !firstReturn && now - s.lastSeen < LAST_SEEN_WRITE_MS) return { refreshed: false };
    this.mutate(key, (rr) => {
      const t = rr.sessions.find((x) => x.idSha256 === idSha256);
      if (!t) return;
      t.lastSeen = now;
      if (refresh) t.expiresAt = now + ttl;
    });
    return { refreshed: refresh };
  }

  /** "Çıkar": the chain's sessions and tickets go. */
  revokeChain(key: string, chain: string): boolean {
    const r = this.all().get(key);
    if (!r) return false;
    if (!r.sessions.some((s) => s.chain === chain) && !r.tickets.some((t) => t.chain === chain)) return false;
    this.mutate(key, (rr) => {
      rr.sessions = rr.sessions.filter((s) => s.chain !== chain);
      rr.tickets = rr.tickets.filter((t) => t.chain !== chain);
    });
    return true;
  }

  /** A hands-free device was revoked: its owner sessions and tickets go in every App. Returns the keys changed. */
  revokeDevice(deviceId: string): string[] {
    const changed: string[] = [];
    for (const r of [...this.all().values()]) {
      if (!r.sessions.some((s) => s.deviceId === deviceId) && !r.tickets.some((t) => t.deviceId === deviceId)) continue;
      this.mutate(r.key, (rr) => {
        rr.sessions = rr.sessions.filter((s) => s.deviceId !== deviceId);
        rr.tickets = rr.tickets.filter((t) => t.deviceId !== deviceId);
      });
      changed.push(r.key);
    }
    return changed;
  }

  /** Guest chains that came back at least once (never ids or hashes), newest first (C7). */
  guests(key: string): GuestChain[] {
    const r = this.all().get(key);
    if (!r) return [];
    const now = this.deps.now();
    const by = new Map<string, { label: string; lastSeen: number; installed: boolean; returned: boolean }>();
    for (const s of r.sessions) {
      if (s.kind !== 'guest' || s.expiresAt <= now) continue;
      const c = by.get(s.chain) ?? { label: s.label, lastSeen: 0, installed: false, returned: false };
      c.lastSeen = Math.max(c.lastSeen, s.lastSeen);
      c.installed ||= s.installed;
      c.returned ||= s.lastSeen > s.createdAt;
      by.set(s.chain, c);
    }
    return [...by.entries()].filter(([, c]) => c.returned)
      .map(([chain, c]) => ({ chain, label: c.installed ? `${c.label} · ana ekranda` : c.label, lastSeen: c.lastSeen }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  // ─── tickets ───

  /** A single-use ticket of `chain` (TTLs of D8/D9); the chain keeps at most two live per purpose. */
  mintTicket(key: string, input: { chain: string; kind: SessionKind; purpose: TicketPurpose; deviceId?: string }): string {
    if (!CHAIN_RE.test(input.chain)) throw new AppHostStoreError('bad_input', 'bad chain');
    if (input.kind === 'owner' && !input.deviceId) throw new AppHostStoreError('bad_input', 'an owner ticket is bound to a device');
    const value = secret();
    this.mutate(key, (r, now) => {
      const mine = r.tickets.filter((t) => t.chain === input.chain && t.purpose === input.purpose).sort((a, b) => a.createdAt - b.createdAt);
      const over = mine.length - (TICKETS_PER_CHAIN - 1);
      if (over > 0) {
        const drop = new Set(mine.slice(0, over));
        r.tickets = r.tickets.filter((t) => !drop.has(t));
      }
      const ttl = input.purpose === 'owner-open' ? OWNER_OPEN_TTL_MS : input.kind === 'owner' ? OWNER_INSTALL_TTL_MS : GUEST_INSTALL_TTL_MS;
      r.tickets.push({
        idSha256: sha256Hex(value), chain: input.chain, kind: input.kind, purpose: input.purpose,
        ...(input.deviceId ? { deviceId: input.deviceId } : {}), createdAt: now, expiresAt: now + ttl,
      });
    });
    return value;
  }

  /**
   * The owner-open ticket "Telefonda aç" carries (C5 phone route; kept devices only, checked by the
   * caller). It rides the device's existing owner chain for this App, else a new one.
   */
  mintOwnerOpen(key: string, deviceId: string): string {
    const r = this.all().get(key);
    const chain = r?.sessions.find((s) => s.kind === 'owner' && s.deviceId === deviceId)?.chain
      ?? r?.tickets.find((t) => t.kind === 'owner' && t.deviceId === deviceId)?.chain
      ?? newChain();
    return this.mintTicket(key, { chain, kind: 'owner', purpose: 'owner-open', deviceId });
  }

  // ─── the home-screen token ───

  /**
   * The token an installed App's start_url carries (owner 2026-12-10: an App on the home screen opens
   * with no link, every time). A home-screen web app has its own cookie jar, so its first launch, and
   * any launch after iOS dropped that jar, needs a credential in the URL; an install ticket (an hour
   * for the owner, a day for a guest, single-use) is gone by then. This one is `<chain>.<hmac>`: no
   * write per use, stable for the chain, and it dies with the chain (Çıkar, Linki yenile for a guest,
   * a revoked device, 90 days unused), because {@link homeSession} needs a live session of the chain.
   */
  homeToken(key: string, chain: string): string {
    if (!CHAIN_RE.test(chain)) throw new AppHostStoreError('bad_input', 'bad chain');
    let r = this.all().get(key);
    if (!r) throw new AppHostStoreError('not_found', `no app host ${key}`);
    if (!r.homeSecret) r = this.mutate(key, (rr) => { rr.homeSecret ??= secret(); });
    return `${chain}.${homeMac(r.homeSecret!, key, chain)}`;
  }

  /** The newest live session of the chain a home token names (no write), or null. */
  homeSession(key: string, token: string | null): AppHostSession | null {
    const m = token ? /^([A-Za-z0-9_-]{12})\.([A-Za-z0-9_-]{43})$/.exec(token) : null;
    const r = m ? this.all().get(key) : undefined;
    if (!m || !r?.homeSecret) return null;
    const want = Buffer.from(homeMac(r.homeSecret, key, m[1]));
    const got = Buffer.from(m[2]);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    const now = this.deps.now();
    const s = r.sessions.filter((x) => x.chain === m[1] && x.expiresAt > now).sort((a, b) => b.lastSeen - a.lastSeen)[0];
    return s ? { ...s } : null;
  }

  /** The live ticket a value names (no write), or null. */
  peekTicket(key: string, value: string | null): AppHostTicket | null {
    if (!value || !SECRET_RE.test(value)) return null;
    const id = sha256Hex(value);
    const now = this.deps.now();
    const t = this.all().get(key)?.tickets.find((x) => x.idSha256 === id && x.expiresAt > now);
    return t ? { ...t } : null;
  }

  /** Use a ticket once: the live ticket (now deleted), or null (used, expired, revoked, unknown). */
  consumeTicket(key: string, value: string | null): AppHostTicket | null {
    const t = this.peekTicket(key, value);
    if (!t) return null;
    this.mutate(key, (r) => { r.tickets = r.tickets.filter((x) => x.idSha256 !== t.idSha256); });
    return t;
  }
}

// ─── desiredAppHosts (C2 + W-D3): pure over its inputs ─────────────────────

export interface DesiredAppHostsInput {
  records: readonly AppHostRecord[];
  /** Apps the owner stopped (supervisor `stoppedByOwner`). */
  stopped: ReadonlySet<string>;
  /** Apps whose stored project is exposed (`isMacExposed`). */
  exposed: ReadonlySet<string>;
  /** Apps whose phone widget is on and still declared (W-D3 input c). */
  widgetOn: ReadonlySet<string>;
  /** Hands-free devices that are known, kept and unexpired. */
  keptDevices: ReadonlySet<string>;
  now: number;
  /** `appHostsPerSlug`. */
  cap?: number;
}

/**
 * `warm`: an App in the host store of an exposed project (the root gives every phone-openable App
 * its key while a kept phone exists, telefon-app-acilis-hiz), kept live while a kept phone exists, so its next open finds a routed DNS name
 * instead of waiting ~60-90 s for a fresh one. It never takes a phone hold (only `owner` does).
 */
export type HostReason = 'share' | 'widget' | 'owner' | 'warm';

export interface DesiredAppHosts {
  /** The keys to hand to `setAppHosts`, in cut order. */
  keys: string[];
  reasons: Record<string, HostReason>;
  /** Keys that qualified but fell past the cap. */
  cut: string[];
}

/** The latest owner activity of a record on a kept device (session lastSeen or ticket creation), or null. */
function ownerActivity(r: AppHostRecord, kept: ReadonlySet<string>, now: number): number | null {
  let at: number | null = null;
  for (const s of r.sessions) {
    if (s.kind === 'owner' && s.expiresAt > now && s.deviceId && kept.has(s.deviceId)) at = Math.max(at ?? 0, s.lastSeen);
  }
  for (const t of r.tickets) {
    if (t.kind === 'owner' && t.expiresAt > now && t.deviceId && kept.has(t.deviceId)) at = Math.max(at ?? 0, t.createdAt);
  }
  return at;
}

/** The owner's latest touch of a record, expired or not (0 = never): the warm order. */
function lastTouch(r: AppHostRecord): number {
  let at = 0;
  for (const s of r.sessions) if (s.kind === 'owner') at = Math.max(at, s.lastSeen);
  for (const t of r.tickets) if (t.kind === 'owner') at = Math.max(at, t.createdAt);
  return at;
}

/**
 * The App keys whose host is live (D3, W-D3): open fixed shares, then widget-on Apps, then Apps of
 * exposed projects with a live owner session or owner ticket on a kept device (latest activity
 * first), then the rest of the stored Apps of exposed projects while a kept phone exists (`warm`,
 * the owner's latest touch first, then by key), cut at `appHostsPerSlug`. A stopped App leaves the set unless its widget is on.
 * Hands-free state is not an input.
 */
export function desiredAppHosts(input: DesiredAppHostsInput): DesiredAppHosts {
  const cap = input.cap ?? APP_HOSTS_PER_SLUG;
  const byKey = (a: AppHostRecord, b: AppHostRecord) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const shares: AppHostRecord[] = [];
  const widgets: AppHostRecord[] = [];
  const owners: Array<{ r: AppHostRecord; at: number }> = [];
  const warm: AppHostRecord[] = [];
  const anyKept = input.keptDevices.size > 0;
  for (const r of input.records) {
    const stopped = input.stopped.has(r.appHash);
    if (!stopped && r.share?.open) { shares.push(r); continue; }
    if (input.widgetOn.has(r.appHash)) { widgets.push(r); continue; }
    if (stopped || !input.exposed.has(r.appHash)) continue;
    const at = ownerActivity(r, input.keptDevices, input.now);
    if (at !== null) owners.push({ r, at });
    else if (anyKept) warm.push(r);
  }
  shares.sort(byKey);
  widgets.sort(byKey);
  // The Apps the owner used last stay warm first when the cap cuts (an expired session still counts).
  warm.sort((a, b) => lastTouch(b) - lastTouch(a) || byKey(a, b));
  owners.sort((a, b) => b.at - a.at || byKey(a.r, b.r));
  const ordered: Array<[string, HostReason]> = [
    ...shares.map((r): [string, HostReason] => [r.key, 'share']),
    ...widgets.map((r): [string, HostReason] => [r.key, 'widget']),
    ...owners.map(({ r }): [string, HostReason] => [r.key, 'owner']),
    ...warm.map((r): [string, HostReason] => [r.key, 'warm']),
  ];
  const reasons: Record<string, HostReason> = {};
  for (const [k, why] of ordered.slice(0, cap)) reasons[k] = why;
  return { keys: ordered.slice(0, cap).map(([k]) => k), reasons, cut: ordered.slice(cap).map(([k]) => k) };
}

/**
 * True when the OTHER Apps' open shares and widgets alone already fill the cap (the open route's
 * `409 host_cap`, "past the allowance"): only those are never cut for this App. Below that the App
 * enters and the coldest owner or warm App leaves.
 */
export function hostCapReached(input: DesiredAppHostsInput, appHash: string): boolean {
  const cap = input.cap ?? APP_HOSTS_PER_SLUG;
  const held = input.records.filter((r) => r.appHash !== appHash && ((r.share?.open && !input.stopped.has(r.appHash)) || input.widgetOn.has(r.appHash))).length;
  return held >= cap;
}
