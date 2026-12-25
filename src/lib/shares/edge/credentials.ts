/**
 * The share-edge store (plan tahta-uyku-kopya D12, G1): `~/.dreamcontext/share-edge/`, a 0700
 * folder of 0600 files, never read or written through a symlink.
 *
 *   credentials.json  {v: 2, sealed, accountId, accountName, subdomain, namespaceId, connectedAt}
 *   seal.key          32 raw random bytes: the AES-256-GCM key `sealed` is encrypted with
 *   install.json      {v, inst}     this install's id (D5), minted at first connect, kept after
 *                                  a disconnect so a later connect still owns its old keys
 *   usage.json        usage.ts      the KV write count of the UTC day
 *
 * The token is never on disk as text: a read that reaches the folder without naming it (a wide
 * `grep -r`, `cat ~/.dreamcontext/*\/*`, a path through a link) gets ciphertext and raw key bytes,
 * never the token (review r1, G1). The deny rules and the hook below stay as the first wall; a
 * same-user process that sets out to decrypt the file can still do it (stated in §15's addendum).
 *
 * The token leaves this file only into the Cloudflare API's Authorization header (cloudflare-api.ts).
 * No route, log line, CLI output, child env or error message carries it: {@link EdgeCredentials}
 * is never serialised anywhere but here, and {@link publicCredentials} is the only view handed on.
 * Every Claude Code process dreamcontext starts is denied this folder (claude-settings.ts
 * SHARE_EDGE_DENY, claude-launch.ts); the hook refuses shell calls naming it (hook.ts).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { openToOthers } from '../../file-identity.js';
import { EDGE_SCRIPT_NAME } from './contract.js';

export const SHARE_EDGE_DIRNAME = 'share-edge';
const CREDENTIALS = 'credentials.json';
const INSTALL = 'install.json';
const SEAL_KEY = 'seal.key';
const MAX_FILE_BYTES = 64 * 1024;

export interface EdgeCredentials {
  v: 1;
  token: string;
  accountId: string;
  accountName: string;
  subdomain: string;
  namespaceId: string;
  connectedAt: number;
}

export class EdgeStoreError extends Error {
  constructor(readonly code: 'unsafe_store' | 'unreadable', message: string) { super(message); this.name = 'EdgeStoreError'; }
}

/** `<home>/.dreamcontext/share-edge` (not created). */
export function shareEdgeDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', SHARE_EDGE_DIRNAME);
}

/**
 * The folder, made 0700 when missing. Refused when it, or `.dreamcontext`, is a symlink, is not a
 * directory, or resolves outside `home` (lstat + realpath containment, never followed).
 */
export function ensureShareEdgeDir(home: string = homedir()): string {
  const parent = join(home, '.dreamcontext');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = shareEdgeDir(home);
  try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  checkDir(home, dir);
  try { chmodSync(dir, 0o700); } catch { /* checked below */ }
  if (openToOthers(lstatSync(dir).mode)) throw new EdgeStoreError('unsafe_store', 'The share-edge folder is open to other users.');
  return dir;
}

function checkDir(home: string, dir: string): void {
  for (const p of [join(home, '.dreamcontext'), dir]) {
    const st = lstatSync(p);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new EdgeStoreError('unsafe_store', 'The share-edge folder is a link or not a folder.');
  }
  const realHome = realpathSync(home);
  const r = relative(realHome, realpathSync(dir));
  if (!r || r.startsWith('..') || r.startsWith(sep) || r !== join('.dreamcontext', SHARE_EDGE_DIRNAME)) {
    throw new EdgeStoreError('unsafe_store', 'The share-edge folder resolves outside its place.');
  }
}

/** A file of the store as text, read only when it is a plain 0600 file of this user (never a symlink). */
export function readStoreFile(home: string, name: string): string | null {
  const b = readStoreBytes(home, name);
  return b === null ? null : b.toString('utf8');
}

/** {@link readStoreFile}'s bytes. */
function readStoreBytes(home: string, name: string): Buffer | null {
  const dir = shareEdgeDir(home);
  let st;
  try { st = lstatSync(dir); } catch { return null; }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new EdgeStoreError('unsafe_store', 'The share-edge folder is a link or not a folder.');
  checkDir(home, dir);
  const path = join(dir, name);
  let fst;
  try { fst = lstatSync(path); } catch { return null; }
  if (fst.isSymbolicLink() || !fst.isFile()) throw new EdgeStoreError('unsafe_store', `share-edge/${name} is a link or not a file.`);
  if (fst.size > MAX_FILE_BYTES) throw new EdgeStoreError('unreadable', `share-edge/${name} is too large.`);
  // O_NOFOLLOW: a symlink swapped in after the lstat is refused by the open itself.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const now = fstatSync(fd);
    if (typeof process.getuid === 'function' && now.uid !== process.getuid()) throw new EdgeStoreError('unsafe_store', `share-edge/${name} belongs to another user.`);
    if ((now.mode & 0o077) !== 0) { try { chmodSync(path, 0o600); } catch { /* best effort */ } }
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

/** Atomic 0600 write (temp file + rename) inside the checked folder. */
export function writeStoreFile(home: string, name: string, body: string | Uint8Array): void {
  const dir = ensureShareEdgeDir(home);
  const target = join(dir, name);
  try {
    if (lstatSync(target).isSymbolicLink()) throw new EdgeStoreError('unsafe_store', `share-edge/${name} is a link.`);
  } catch (e) { if (e instanceof EdgeStoreError) throw e; }
  const tmp = join(dir, `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(tmp, body, { mode: 0o600, flag: 'wx' });
  try { renameSync(tmp, target); } catch (err) {
    try { unlinkSync(tmp); } catch { /* gone */ }
    throw err;
  }
}

const str = (v: unknown, max = 400): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The seal key, or null when there is none (and `mint` is false). 32 raw bytes, never text. */
function sealKey(home: string, mint: boolean): Buffer | null {
  const b = readStoreBytes(home, SEAL_KEY);
  if (b && b.length === 32) return b;
  if (!mint) return null;
  const key = randomBytes(32);
  writeStoreFile(home, SEAL_KEY, key);
  return key;
}

/** AES-256-GCM: base64url of iv(12) | tag(16) | ciphertext. */
function seal(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}

function unseal(key: Buffer, sealed: string): string | null {
  try {
    const b = Buffer.from(sealed, 'base64url');
    if (b.length < 29) return null;
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}

/** The saved connection, or null when there is none. A file off its shape, or one that does not unseal, counts as none. */
export function readCredentials(home: string = homedir()): EdgeCredentials | null {
  const text = readStoreFile(home, CREDENTIALS);
  if (text === null) return null;
  let v: Record<string, unknown>;
  try { v = JSON.parse(text) as Record<string, unknown>; } catch { return null; }
  if (!v || v.v !== 2 || !str(v.sealed, 1_000) || !str(v.accountId, 64) || !str(v.accountName) || !str(v.subdomain, 63) || !str(v.namespaceId, 64)) return null;
  const key = sealKey(home, false);
  const token = key ? unseal(key, v.sealed) : null;
  if (!str(token, 400)) return null;
  return {
    v: 1, token, accountId: v.accountId, accountName: v.accountName, subdomain: v.subdomain, namespaceId: v.namespaceId,
    connectedAt: typeof v.connectedAt === 'number' ? v.connectedAt : 0,
  };
}

export function writeCredentials(c: EdgeCredentials, home: string = homedir()): void {
  const key = sealKey(home, true) as Buffer;
  writeStoreFile(home, CREDENTIALS, JSON.stringify({
    v: 2, sealed: seal(key, c.token), accountId: c.accountId, accountName: c.accountName, subdomain: c.subdomain, namespaceId: c.namespaceId, connectedAt: c.connectedAt,
  }));
}

/** Disconnect's last step: the token leaves the Mac. */
export function deleteCredentials(home: string = homedir()): void {
  const path = join(shareEdgeDir(home), CREDENTIALS);
  try {
    if (lstatSync(path).isSymbolicLink()) { unlinkSync(path); return; }
  } catch { return; }
  unlinkSync(path);
}

/** This install's id (D5): read, or minted and saved once. 16 random bytes, hex. */
export function installId(home: string = homedir()): string {
  const text = readStoreFile(home, INSTALL);
  if (text !== null) {
    try {
      const v = JSON.parse(text) as { inst?: unknown };
      if (typeof v.inst === 'string' && /^[0-9a-f]{32}$/.test(v.inst)) return v.inst;
    } catch { /* minted again below */ }
  }
  const inst = randomBytes(16).toString('hex');
  writeStoreFile(home, INSTALL, JSON.stringify({ v: 1, inst }));
  return inst;
}

/** What may leave this module: never the token, the account id or the namespace id (C1-WIRE). */
export function publicCredentials(c: EdgeCredentials): { account: { name: string }; address: string } {
  return { account: { name: c.accountName }, address: edgeAddress(c.subdomain) };
}

/** The Worker's address on the account's workers.dev subdomain. */
export function edgeAddress(subdomain: string): string {
  return `https://${EDGE_SCRIPT_NAME}.${subdomain}.workers.dev`;
}
