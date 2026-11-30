import { createHash } from 'node:crypto';
import {
  closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { registerMemo, touchMemo } from './memo-clock.js';

/**
 * A keyed cache split into a fixed number of bucket files, so changing one record rewrites one bucket and a
 * small manifest instead of the whole file (perf sweep K4: the recall corpus cache was 57 MB and the e5
 * embedding cache 38 MB, both rewritten whole on any change, and parsed whole by every process).
 *
 * Layout of `dir`:
 *   manifest.json   `{ v, meta, buckets, shards: (name | null)[], counts?, dropped? }`, replaced by tmp + rename
 *   s<b>-<pid36>-<time36>-<hash8>.json   one bucket's records (`{ entries: [key, record][] }`)
 *   s<b>-…-<hash8>.bin                   the same bucket's bytes (optional; offsets are the caller's)
 *
 * A bucket file is written once under a fresh name and never changes, so a reader that parsed an older
 * manifest still finds the files it names, and a bucket parsed once is valid for as long as it is named.
 * Files a manifest stopped naming are swept 10 minutes after they were dropped.
 *
 * Path safety: `dir`, the manifest and every bucket file must be plain files and directories (no symlink,
 * opened with O_NOFOLLOW), `dir`'s real path must sit inside `guardRoot`, and a manifest naming anything
 * outside the strict name pattern is treated as absent. No path is ever joined from a manifest field that
 * did not pass that pattern. Every failure reads as "no cache" (the caller rebuilds): nothing here throws
 * into a reader.
 */

export const SHARD_BUCKETS = 32;
const MANIFEST = 'manifest.json';
/** Bucket file names (and only these are ever read, written or swept). */
export const SHARD_NAME_RE = /^s\d{1,2}-[a-z0-9]{1,13}-[a-z0-9]{1,13}-[0-9a-f]{8}\.(json|bin)$/;
/** A file the manifest dropped stays this long, for readers of the manifest before (the old `.text` rule). */
export const SHARD_SWEEP_MS = 10 * 60_000;

export interface ShardBucket<R> {
  entries: Map<string, R>;
  bin: Buffer;
}

interface Manifest {
  v: number;
  meta: unknown;
  buckets: number;
  shards: (string | null)[];
  counts?: unknown;
  dropped?: Record<string, number>;
}

interface DirState {
  stamp: string | null;
  manifest: Manifest | null;
  /** The version and `meta` the manifest was validated against (another one must validate it again). */
  validatedFor: string;
  /** Parsed buckets by file name (a name never changes content). */
  parsed: Map<string, ShardBucket<unknown>>;
}

/** Per directory: the manifest and the buckets this process has parsed. */
const dirs = new Map<string, DirState>();
// The dashboard server releases every parsed manifest and bucket after its quiet window (memo-clock.ts).
registerMemo('shard-store', () => { releaseShardStores(); });

function debug(message: string, err?: unknown): void {
  if (process.env.DREAMCONTEXT_DEBUG) console.error(`[shard-store] ${message}`, err instanceof Error ? err.message : err ?? '');
}

/**
 * A path as stored in a vault's own cache: relative to `root` when it lies under it, else as given.
 * Two processes can spell one vault differently (`/var/...` and `/private/var/...`, a symlinked
 * project folder): a stored absolute path would make each treat the other's records as foreign and
 * rewrite the whole cache on every turn. {@link fromRootRelative} spells it back with the reader's root.
 */
export function toRootRelative(root: string, p: string): string {
  return root && p.length > root.length + 1 && p.startsWith(root) && (p[root.length] === '/' || p[root.length] === '\\')
    ? ROOT_MARK + p.slice(root.length) // keeps the separator, so the round trip is byte-exact
    : p;
}

/** The reader's spelling of a path {@link toRootRelative} stored (any other value is kept). */
export function fromRootRelative(root: string, p: string): string {
  return p.startsWith(ROOT_MARK) ? root + p.slice(ROOT_MARK.length) : p;
}

/** Marks a stored path as relative to the reader's root; never the first character of a real path. */
const ROOT_MARK = '\u0001';

/** FNV-1a over UTF-16 code units: the same key lands in the same bucket in every process. */
export function fnv1a32(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function stampOf(path: string): string | null {
  try {
    const st = lstatSync(path, { bigint: true });
    if (!st.isFile()) return null;
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return null;
  }
}

/** Read a plain file without following a symlink at its last component. Null when absent or not a plain file. */
function readPlain(path: string): Buffer | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    if (!fstatSync(fd).isFile()) return null;
    return readFileSync(fd);
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Our writer emits pure ASCII (non-ASCII as `\uXXXX`); anything else is read as utf-8 so a foreign write is never misread. */
function textOf(bytes: Buffer): string {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] > 0x7f) return bytes.toString('utf-8');
  return bytes.toString('latin1');
}

/** JSON with every non-ASCII character escaped, so it reads back as a one-byte string. */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export interface ShardStoreOptions {
  /** The store's directory (created on the first commit). */
  dir: string;
  /** Format version: a manifest with another `v` is absent. */
  version: number;
  /** What the records were built for (fingerprint, root, model): a manifest with other `meta` is absent. */
  meta: unknown;
  /** `dir` must resolve inside this directory (the vault, or the reader's own peer-cache root). */
  guardRoot: string;
  /** The bucket of a key; default `fnv1a32(key) % 32`. */
  bucketOf?: (key: string) => number;
}

export class ShardStore<R> {
  readonly dir: string;
  private readonly opts: ShardStoreOptions;
  private readonly state: DirState;
  private readonly bucketFn: (key: string) => number;
  private readonly metaJson: string;
  /** Memo key: a manifest validated for another version or meta is validated again. */
  private readonly validatedFor: string;

  constructor(opts: ShardStoreOptions) {
    this.opts = opts;
    this.dir = opts.dir;
    this.metaJson = JSON.stringify(opts.meta);
    this.validatedFor = `${opts.version}:${this.metaJson}`;
    this.bucketFn = opts.bucketOf ?? ((k) => fnv1a32(k) % SHARD_BUCKETS);
    touchMemo();
    let st = dirs.get(opts.dir);
    if (!st) {
      st = { stamp: null, manifest: null, validatedFor: '', parsed: new Map() };
      dirs.set(opts.dir, st);
    }
    this.state = st;
    this.refreshManifest();
  }

  bucketOf(key: string): number {
    return this.bucketFn(key);
  }

  /** The directory is a plain directory inside the guard root (false when it does not exist yet). */
  private dirSafe(): boolean {
    try {
      const st = lstatSync(this.dir);
      if (!st.isDirectory() || st.isSymbolicLink()) return false;
      return isInside(realpathSync(this.dir), realpathSync(this.opts.guardRoot));
    } catch {
      return false;
    }
  }

  private validManifest(raw: unknown): Manifest | null {
    const m = raw as Partial<Manifest> | null;
    if (!m || typeof m !== 'object' || m.v !== this.opts.version || m.buckets !== SHARD_BUCKETS) return null;
    if (JSON.stringify(m.meta) !== this.metaJson || !Array.isArray(m.shards) || m.shards.length !== SHARD_BUCKETS) return null;
    for (let b = 0; b < m.shards.length; b++) {
      const s = m.shards[b];
      if (s === null) continue;
      if (typeof s !== 'string' || !SHARD_NAME_RE.test(s) || !s.endsWith('.json') || !s.startsWith(`s${b}-`)) return null;
    }
    const dropped: Record<string, number> = {};
    if (m.dropped && typeof m.dropped === 'object') {
      for (const [name, at] of Object.entries(m.dropped)) if (SHARD_NAME_RE.test(name) && typeof at === 'number') dropped[name] = at;
    }
    return { v: m.v, meta: m.meta, buckets: m.buckets, shards: m.shards as (string | null)[], counts: m.counts, dropped };
  }

  /** Re-read the manifest when its lstat stamp changed; a bad one reads as none. */
  private refreshManifest(): void {
    const path = join(this.dir, MANIFEST);
    const stamp = this.dirSafe() ? stampOf(path) : null;
    if (stamp !== null && stamp === this.state.stamp && this.state.manifest !== null && this.state.validatedFor === this.validatedFor) return;
    this.state.stamp = stamp;
    this.state.manifest = null;
    this.state.validatedFor = this.validatedFor;
    if (stamp !== null) {
      const bytes = readPlain(path);
      if (bytes) {
        try {
          this.state.manifest = this.validManifest(JSON.parse(textOf(bytes)));
        } catch (err) {
          debug('unreadable manifest', err);
        }
      }
    }
    // Forget parsed buckets the manifest no longer names.
    const named = new Set(this.state.manifest?.shards.filter((s): s is string => s !== null) ?? []);
    for (const name of this.state.parsed.keys()) if (!named.has(name)) this.state.parsed.delete(name);
  }

  /** A usable manifest is on disk for this version and meta. */
  get valid(): boolean {
    return this.state.manifest !== null;
  }

  /** The manifest's lstat stamp (null without a usable manifest): a view derived from the buckets is valid while it holds. */
  get stamp(): string | null {
    return this.state.manifest === null ? null : this.state.stamp;
  }

  /** The manifest's `counts` (whatever the writer stored), or undefined. */
  get counts(): unknown {
    return this.state.manifest?.counts;
  }

  private parseBucket(name: string): ShardBucket<R> | null {
    const json = readPlain(join(this.dir, name));
    if (json === null) return null;
    try {
      const parsed = JSON.parse(textOf(json)) as { entries?: unknown };
      if (!Array.isArray(parsed.entries)) return null;
      const entries = new Map<string, R>();
      for (const pair of parsed.entries) {
        if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string') entries.set(pair[0], pair[1] as R);
      }
      const binName = name.replace(/\.json$/, '.bin');
      const bin = existsSync(join(this.dir, binName)) ? readPlain(join(this.dir, binName)) : Buffer.alloc(0);
      if (bin === null) return null;
      return { entries, bin };
    } catch (err) {
      debug(`unreadable bucket ${name}`, err);
      return null;
    }
  }

  /** One bucket's records (empty when it has none, or its file is gone after one manifest re-read). */
  bucket(b: number): ShardBucket<R> {
    touchMemo();
    for (let attempt = 0; attempt < 2; attempt++) {
      const name = this.state.manifest?.shards[b] ?? null;
      if (name === null) return { entries: new Map(), bin: Buffer.alloc(0) };
      const hit = this.state.parsed.get(name) as ShardBucket<R> | undefined;
      if (hit) return hit;
      const parsed = this.parseBucket(name);
      if (parsed) {
        this.state.parsed.set(name, parsed as ShardBucket<unknown>);
        return parsed;
      }
      // Named but missing: another writer swept it after a newer manifest. Read the manifest once more.
      if (attempt === 0) {
        this.state.stamp = null;
        this.refreshManifest();
      }
    }
    return { entries: new Map(), bin: Buffer.alloc(0) };
  }

  /** The record of `key`, reading only its bucket. */
  get(key: string): R | undefined {
    return this.bucket(this.bucketOf(key)).entries.get(key);
  }

  /**
   * Write the given buckets (each under a fresh name) and a new manifest. The manifest is re-read just
   * before, so a bucket another process wrote since is kept, not reverted. A bucket another process
   * updates in the window between that re-read and our rename is lost to the next rebuild (it is a cache).
   */
  commit(changes: Map<number, ShardBucket<R>>, counts?: unknown): void {
    if (changes.size === 0 && counts === undefined) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!this.dirSafe()) throw new Error(`refusing an unsafe cache directory: ${this.dir}`);
    // Self-ignoring: neither the project repo nor a brain-sync repo ever sees it.
    const ignorePath = join(this.dir, '.gitignore');
    if (!existsSync(ignorePath)) writeFileSync(ignorePath, '*\n');

    const now = Date.now();
    const written = new Map<number, string>();
    const writtenFiles: string[] = [];
    try {
      for (const [b, bucket] of changes) {
        if (!Number.isInteger(b) || b < 0 || b >= SHARD_BUCKETS) throw new Error(`bad bucket ${b}`);
        const json = asciiJson({ entries: [...bucket.entries] });
        const hash = createHash('sha256').update(json).update(bucket.bin).digest('hex').slice(0, 8);
        const base = `s${b}-${process.pid.toString(36)}-${now.toString(36)}-${hash}`;
        if (bucket.bin.length > 0) {
          this.writeNew(`${base}.bin`, bucket.bin);
          writtenFiles.push(`${base}.bin`);
        }
        this.writeNew(`${base}.json`, json);
        writtenFiles.push(`${base}.json`);
        written.set(b, `${base}.json`);
      }
      // Rebase on the manifest on disk now: buckets we did not write keep whatever another writer put there.
      this.state.stamp = null;
      this.refreshManifest();
      const disk = this.state.manifest;
      const shards: (string | null)[] = Array.from({ length: SHARD_BUCKETS }, (_, b) => written.get(b) ?? disk?.shards[b] ?? null);
      const dropped: Record<string, number> = { ...(disk?.dropped ?? {}) };
      for (const [b] of written) {
        const old = disk?.shards[b];
        if (old) {
          dropped[old] = now;
          dropped[old.replace(/\.json$/, '.bin')] = now;
        }
      }
      for (const name of Object.keys(dropped)) if (!existsSync(join(this.dir, name))) delete dropped[name];
      const manifest: Manifest = { v: this.opts.version, meta: this.opts.meta, buckets: SHARD_BUCKETS, shards, ...(counts !== undefined ? { counts } : {}), dropped };
      const tmp = join(this.dir, `.${MANIFEST}.${process.pid}.${now.toString(36)}.tmp`);
      try {
        writeFileSync(tmp, asciiJson(manifest), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, join(this.dir, MANIFEST));
      } catch (err) {
        try { unlinkSync(tmp); } catch { /* never written */ }
        throw err;
      }
      this.state.manifest = manifest;
      this.state.validatedFor = this.validatedFor;
      this.state.stamp = stampOf(join(this.dir, MANIFEST));
      // What we wrote stays parsed: this process never reads its own buckets back.
      for (const [b, name] of written) this.state.parsed.set(name, changes.get(b) as ShardBucket<unknown>);
    } catch (err) {
      for (const f of writtenFiles) { try { unlinkSync(join(this.dir, f)); } catch { /* gone */ } }
      for (const name of written.values()) this.state.parsed.delete(name);
      throw err;
    }
    this.sweep(now);
  }

  /** A fresh file under a name nobody else uses: tmp in the same directory, 0600, then rename. */
  private writeNew(name: string, data: string | Buffer): void {
    const tmp = join(this.dir, `.${name}.${process.pid}.tmp`);
    try {
      writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
      renameSync(tmp, join(this.dir, name));
    } catch (err) {
      try { unlinkSync(tmp); } catch { /* never written */ }
      throw err;
    }
  }

  /**
   * Remove bucket files the manifest does not name: 10 minutes after the manifest dropped them, or, for a
   * pattern-matching file it never named (a writer that died before its manifest), when the file is 10
   * minutes old. This directory's own level only; plain files matching the bucket pattern only.
   */
  private sweep(now: number): void {
    const m = this.state.manifest;
    if (!m) return;
    try {
      const named = new Set<string>();
      for (const s of m.shards) if (s) { named.add(s); named.add(s.replace(/\.json$/, '.bin')); }
      for (const name of readdirSync(this.dir)) {
        if (named.has(name) || !SHARD_NAME_RE.test(name)) continue;
        const path = join(this.dir, name);
        const st = lstatSync(path);
        if (!st.isFile()) continue;
        const droppedAt = m.dropped?.[name];
        const since = droppedAt ?? st.mtimeMs;
        if (now - since >= SHARD_SWEEP_MS) unlinkSync(path);
      }
    } catch (err) {
      debug('could not sweep old bucket files', err);
    }
  }

  /** Drop the manifest so the next open reads as "no cache" (a store that cannot be revived heals itself). */
  discard(): void {
    try {
      if (this.dirSafe()) unlinkSync(join(this.dir, MANIFEST));
    } catch { /* already gone */ }
    this.state.manifest = null;
    this.state.stamp = null;
    this.state.parsed.clear();
  }
}

/** Open (or reuse) the store of `opts.dir`; its manifest is re-checked by lstat stamp on every open. */
export function openShardStore<R>(opts: ShardStoreOptions): ShardStore<R> {
  return new ShardStore<R>(opts);
}

/** Forget every parsed manifest and bucket (idle release; tests). The next open reads the disk again. */
export function releaseShardStores(dirPrefix?: string): void {
  if (dirPrefix === undefined) { dirs.clear(); return; }
  for (const d of [...dirs.keys()]) if (d.startsWith(dirPrefix)) dirs.delete(d);
}
