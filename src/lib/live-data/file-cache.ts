import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, statSync, type BigIntStats } from 'node:fs';
import { open, lstat, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isSettled, stampDev } from '../file-identity.js';

/**
 * The server's live-data layer, part one: a file is read and parsed again only when it CHANGED
 * (task: the app's own server does not eat the CPU while it idles; plan canli-veri-katmani C1).
 *
 * Why it exists: every screen and timer of the dashboard server read the same files from scratch
 * on every poll (the Super record, the project registry, member records, manifests), about 30 % of
 * the server's main-thread time. Nothing knew whether a file had changed since the last read.
 *
 * Validity is one `lstat` per call (bigint: dev, ino, size, mtime ns, ctime ns), never a watcher:
 * CLI processes write the same files, and a watcher can miss an event, an `lstat` cannot. Equal
 * stamp, no read; a different stamp reads, parses and keeps the result.
 *
 * Invariants:
 *  - Staleness: what a call returns is never older than the file at the call's `lstat`. A file
 *    that changed while it was read is returned but not kept, so the next call reads it again.
 *  - A read or a listing is kept only when the last change is clearly older than it: the clock
 *    behind mtimes moves in steps, and a same-size rewrite (or a name added) in the read's own step
 *    moves nothing.
 *  - One input: a kept value comes from that one file's bytes and `parse`, nothing else. A value
 *    derived from several inputs (an approval verdict, a summary) is never kept here.
 *  - Path safety: a symbolic link is refused (`FileCacheRefused('link')`), and the file is opened
 *    with O_NOFOLLOW so a link swapped in after the `lstat` is refused too. The caller's own
 *    containment checks run before every call; this layer never widens what a caller accepts.
 *  - A read or parse error is never kept; ENOENT reaches the caller as before.
 *  - A kept value is shared: callers never mutate it. Under tests (`DC_FILE_CACHE_FREEZE=1`) and
 *    for a caller that asks (`freeze`), it is deep-frozen, so a caller that mutates one throws.
 *
 * Bounded by bytes, never by a count: 32 MB of source text in all (least recently used out
 * first), and a file over 4 MB is never kept.
 */

export const FILE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const FILE_CACHE_MAX_FILE_BYTES = 4 * 1024 * 1024;

export class FileCacheRefused extends Error {
  constructor(readonly reason: 'link') {
    super('a symbolic link is refused');
    this.name = 'FileCacheRefused';
  }
}

export interface ReadCachedOpts {
  /** Deep-freeze the kept value even outside tests (a caller that copies what it needs). */
  freeze?: boolean;
}

interface Entry { stamp: string; value: unknown; bytes: number }

const entries = new Map<string, Entry>();
let totalBytes = 0;
/** Tests: how many times a file's bytes were actually read. */
let reads = 0;

const freezeAll = (): boolean => process.env.DC_FILE_CACHE_FREEZE === '1';

function fileStamp(st: BigIntStats): string {
  return `${stampDev(st)}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

function dirStamp(st: BigIntStats): string {
  return `${st.dev}:${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;
}

/** May what is read from here on be kept under this stat ({@link isSettled})? */
const settledNow = (st: BigIntStats, readAt?: number): boolean => isSettled(Number(st.mtimeMs), readAt);

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

function hit(key: string, stamp: string): Entry | undefined {
  const e = entries.get(key);
  if (!e || e.stamp !== stamp) return undefined;
  // Re-insert: iteration order is least recently used first.
  entries.delete(key);
  entries.set(key, e);
  return e;
}

function keep(key: string, stamp: string, value: unknown, bytes: number, freeze: boolean): void {
  const old = entries.get(key);
  if (old) { totalBytes -= old.bytes; entries.delete(key); }
  if (bytes > FILE_CACHE_MAX_FILE_BYTES) return;
  if (freeze || freezeAll()) deepFreeze(value);
  entries.set(key, { stamp, value, bytes });
  totalBytes += bytes;
  for (const [k, e] of entries) {
    if (totalBytes <= FILE_CACHE_MAX_BYTES) break;
    entries.delete(k);
    totalBytes -= e.bytes;
  }
}

const keyOf = (kind: string, path: string): string => `${kind}\0${path}`;

const NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

function refuseLink(err: unknown): never {
  // O_NOFOLLOW on a link: ELOOP (macOS, Linux) or EMLINK (FreeBSD).
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ELOOP' || code === 'EMLINK') throw new FileCacheRefused('link');
  throw err;
}

/** `path`'s text parsed by `parse`, read only when the file changed since the kept read. */
export async function readFileCached<T>(path: string, kind: string, parse: (text: string) => T, opts: ReadCachedOpts = {}): Promise<T> {
  const st = await lstat(path, { bigint: true });
  if (st.isSymbolicLink()) throw new FileCacheRefused('link');
  const key = keyOf(kind, path);
  const e = hit(key, fileStamp(st));
  if (e) return e.value as T;
  const fh = await open(path, NOFOLLOW).catch(refuseLink);
  let text: string;
  let before: string;
  let after: string;
  let settled: boolean;
  try {
    const s0 = await fh.stat({ bigint: true });
    before = fileStamp(s0);
    settled = settledNow(s0);
    reads += 1;
    text = await fh.readFile('utf-8');
    after = fileStamp(await fh.stat({ bigint: true }));
  } finally {
    await fh.close().catch(() => {});
  }
  const value = parse(text);
  if (before === after && settled) keep(key, after, value, Buffer.byteLength(text, 'utf-8'), opts.freeze === true);
  return value;
}

/** {@link readFileCached}, synchronously (callers on a synchronous chain). */
export function readFileCachedSync<T>(path: string, kind: string, parse: (text: string) => T, opts: ReadCachedOpts = {}): T {
  const st = lstatSync(path, { bigint: true });
  if (st.isSymbolicLink()) throw new FileCacheRefused('link');
  const key = keyOf(kind, path);
  const e = hit(key, fileStamp(st));
  if (e) return e.value as T;
  let fd: number;
  try { fd = openSync(path, NOFOLLOW); } catch (err) { refuseLink(err); }
  let text: string;
  let before: string;
  let after: string;
  let settled: boolean;
  try {
    const s0 = fstatSync(fd, { bigint: true });
    before = fileStamp(s0);
    settled = settledNow(s0);
    reads += 1;
    const size = Number(s0.size);
    const chunks: Buffer[] = [];
    let total = 0;
    // Read to the end, whatever the stat said (a file that grew mid-read is read whole; its
    // stamp then differs and it is not kept).
    for (;;) {
      const buf = Buffer.allocUnsafe(Math.max(64 * 1024, size - total + 1));
      const n = readSync(fd, buf, 0, buf.length, total);
      if (n <= 0) break;
      chunks.push(buf.subarray(0, n));
      total += n;
    }
    text = Buffer.concat(chunks, total).toString('utf-8');
    after = fileStamp(fstatSync(fd, { bigint: true }));
  } finally {
    closeSync(fd);
  }
  const value = parse(text);
  if (before === after && settled) keep(key, after, value, Buffer.byteLength(text, 'utf-8'), opts.freeze === true);
  return value;
}

export interface CachedDirent { name: string; isFile: boolean; isDirectory: boolean; isSymbolicLink: boolean }

/** A folder's entries (name and type), listed again only when the folder changed. A folder that
 *  is a symbolic link is refused. The returned array is shared: never mutate it. */
export async function listDirCached(dir: string): Promise<readonly CachedDirent[]> {
  const listedAt = Date.now();
  const st = await lstat(dir, { bigint: true });
  if (st.isSymbolicLink()) throw new FileCacheRefused('link');
  const key = keyOf('dir', dir);
  const stamp = dirStamp(st);
  const e = hit(key, stamp);
  if (e) return e.value as readonly CachedDirent[];
  reads += 1;
  const list = (await readdir(dir, { withFileTypes: true })).map((d) => ({ name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory(), isSymbolicLink: d.isSymbolicLink() }));
  const again = dirStamp(await lstat(dir, { bigint: true }));
  // Names only: a listing is weighed by its names (no file size bound applies).
  if (again === stamp && settledNow(st, listedAt)) keep(key, stamp, list, list.reduce((n, d) => n + d.name.length + 16, 0), true);
  return list;
}

/** `listDirCached`, synchronously. */
export function listDirCachedSync(dir: string): readonly CachedDirent[] {
  const listedAt = Date.now();
  const st = lstatSync(dir, { bigint: true });
  if (st.isSymbolicLink()) throw new FileCacheRefused('link');
  const key = keyOf('dir', dir);
  const stamp = dirStamp(st);
  const e = hit(key, stamp);
  if (e) return e.value as readonly CachedDirent[];
  reads += 1;
  const list = readdirSync(dir, { withFileTypes: true }).map((d) => ({ name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory(), isSymbolicLink: d.isSymbolicLink() }));
  const again = dirStamp(lstatSync(dir, { bigint: true }));
  if (again === stamp && settledNow(st, listedAt)) keep(key, stamp, list, list.reduce((n, d) => n + d.name.length + 16, 0), true);
  return list;
}

/** A file's sha256 (hex), hashed again only when it changed. Follows a symbolic link the way a
 *  plain read does (what the app bundle's hash always did); only the digest is kept, so no size
 *  bound applies. */
export function hashFileCached(path: string): string {
  const st = statSync(path, { bigint: true });
  const key = keyOf('sha256', path);
  const stamp = fileStamp(st);
  const e = hit(key, stamp);
  if (e) return e.value as string;
  const settled = settledNow(st);
  reads += 1;
  const fd = openSync(path, 'r');
  let digest: string;
  let after: string;
  try {
    const h = createHash('sha256');
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let pos = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
    digest = h.digest('hex');
    after = fileStamp(fstatSync(fd, { bigint: true }));
  } finally {
    closeSync(fd);
  }
  if (after === stamp && settled) keep(key, stamp, digest, 64, false);
  return digest;
}

/** Tests only: forget everything. */
export function resetFileCacheForTests(): void {
  entries.clear();
  totalBytes = 0;
  reads = 0;
}

/** Tests only: what is kept and how many reads happened. */
export function fileCacheStats(): { entries: number; bytes: number; reads: number } {
  return { entries: entries.size, bytes: totalBytes, reads };
}
