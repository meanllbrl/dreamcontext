/**
 * The Mac's identity without an account (D3), and the safe store helpers every new Mac-store
 * file uses (C3): `identity.json` (Ed25519, made on the first registration), `edge.json` (the
 * permanent address). Dir 0700, files 0600, atomic temp + rename, and every read and write
 * refuses a symlink (lstat + realpath containment + O_NOFOLLOW). The private key never leaves
 * this module: no route, log or print carries it (G7).
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { SLUG_RE } from './edge-contract.js';

export function macStoreDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'handsfree-mac');
}

const MAX_STORE_FILE = 256 * 1024;

/** The store folder, made 0700 when missing; refuses a symlinked folder. */
export function ensureStoreDir(home: string = homedir()): string {
  const dir = macStoreDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('the hands-free store folder is not a plain folder');
  try { chmodSync(dir, 0o700); } catch { /* the files are 0600 regardless */ }
  return dir;
}

/** `name` inside the store, refusing anything that escapes it or is a symlink. */
function storePath(home: string, name: string): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name)) throw new Error('bad store file name');
  const dir = macStoreDir(home);
  const p = join(dir, name);
  let realDir: string;
  try { realDir = realpathSync(dir); } catch { return p; }
  if (resolve(realDir, name) !== join(realDir, name) || !join(realDir, name).startsWith(realDir + sep)) throw new Error('store path escapes the folder');
  return p;
}

/** Read a store file's text, or null when missing; a symlink or a non-file is refused (null). */
export function readStoreText(home: string, name: string): string | null {
  let p: string;
  try { p = storePath(home, name); } catch { return null; }
  try {
    const st = lstatSync(p);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_STORE_FILE) return null;
  } catch { return null; }
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_STORE_FILE) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) { const n = readSync(fd, buf, off, st.size - off, off); if (n <= 0) break; off += n; }
    return buf.subarray(0, off).toString('utf8');
  } catch { return null; } finally { closeSync(fd); }
}

export function readStoreJson<T = unknown>(home: string, name: string): T | null {
  const t = readStoreText(home, name);
  if (t === null) return null;
  try { return JSON.parse(t) as T; } catch { return null; }
}

/** Atomic 0600 write (temp + rename; the temp is opened O_EXCL | O_NOFOLLOW). Throws on failure. */
export function writeStoreText(home: string, name: string, text: string): void {
  ensureStoreDir(home);
  const p = storePath(home, name);
  try { if (lstatSync(p).isSymbolicLink()) throw new Error('refusing to write over a symlink'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const tmp = `${p}.${process.pid}.${Date.now().toString(36)}.tmp`;
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeSync(fd, text); } finally { closeSync(fd); }
  try { renameSync(tmp, p); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

export function writeStoreJson(home: string, name: string, value: unknown): void {
  writeStoreText(home, name, JSON.stringify(value));
}

export function removeStoreFile(home: string, name: string): void {
  try { rmSync(storePath(home, name), { force: true }); } catch { /* gone */ }
}

// ─── identity.json ──────────────────────────────────────────────────────────

export const IDENTITY_FILE = 'identity.json';
export const EDGE_FILE = 'edge.json';

interface IdentityFile { v: 1; pub: string; priv: string }

/** The Mac's key pair. `pub` is the raw 32-byte Ed25519 key in base64url (what the edge stores). */
export interface MacIdentity {
  pub: string;
  /** Ed25519 over UTF-8, base64url (64 bytes). */
  sign(message: string): string;
}

function fromFile(f: IdentityFile): MacIdentity | null {
  try {
    const key = createPrivateKey({ key: Buffer.from(f.priv, 'base64url'), format: 'der', type: 'pkcs8' });
    const pub = createPublicKey(key).export({ format: 'jwk' }).x;
    if (typeof pub !== 'string' || pub !== f.pub) return null;
    return { pub, sign: (m: string) => cryptoSign(null, Buffer.from(m, 'utf8'), key).toString('base64url') };
  } catch { return null; }
}

/** The stored identity, or null (none yet, unreadable, or not ours). */
export function readIdentity(home: string = homedir()): MacIdentity | null {
  const f = readStoreJson<IdentityFile>(home, IDENTITY_FILE);
  if (!f || f.v !== 1 || typeof f.pub !== 'string' || typeof f.priv !== 'string') return null;
  return fromFile(f);
}

/** The stored identity, made (and written 0600) when there is none. */
export function ensureIdentity(home: string = homedir()): MacIdentity {
  const have = readIdentity(home);
  if (have) return have;
  const { privateKey } = generateKeyPairSync('ed25519');
  const priv = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
  const pub = createPublicKey(privateKey).export({ format: 'jwk' }).x as string;
  writeStoreJson(home, IDENTITY_FILE, { v: 1, pub, priv } satisfies IdentityFile);
  const made = readIdentity(home);
  if (!made) throw new Error('the Mac identity could not be stored');
  return made;
}

/** "Adresi bırak" only: the identity goes with the address (D13). */
export function deleteIdentity(home: string = homedir()): void {
  removeStoreFile(home, IDENTITY_FILE);
}

// ─── edge.json: the permanent address ────────────────────────────────────────

export interface EdgeRecord { v: 1; slug: string; hostname: string; registeredAt: string }

export function readEdgeRecord(home: string = homedir()): EdgeRecord | null {
  const r = readStoreJson<EdgeRecord>(home, EDGE_FILE);
  if (!r || r.v !== 1 || typeof r.slug !== 'string' || !SLUG_RE.test(r.slug) || typeof r.hostname !== 'string' || typeof r.registeredAt !== 'string') return null;
  // The hostname is the slug's own label under a zone, nothing else.
  if (!r.hostname.startsWith(`${r.slug}.`) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(r.hostname.slice(r.slug.length + 1))) return null;
  return r;
}

export function writeEdgeRecord(home: string, slug: string, hostname: string): EdgeRecord {
  const rec: EdgeRecord = { v: 1, slug, hostname, registeredAt: new Date().toISOString() };
  writeStoreJson(home, EDGE_FILE, rec);
  return rec;
}

export function deleteEdgeRecord(home: string = homedir()): void {
  removeStoreFile(home, EDGE_FILE);
}
