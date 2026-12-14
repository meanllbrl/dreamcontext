import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import fg from '../glob.js';
import { docKey, type CorpusDoc, type CorpusType } from '../recall.js';
import { chunkDoc, type Chunk } from './chunker.js';
import { EMBED_MODEL, embedPassages } from './embedder.js';
import { recordVaultBroken, recordVaultOk } from './health.js';
import { acquireFileLockWithin, releaseFileLock } from '../file-lock.js';
import { registerMemo, touchMemo } from '../memo-clock.js';
import { openShardStore, SHARD_BUCKETS, fnv1a32, fromRootRelative, toRootRelative, type ShardBucket, type ShardStore } from '../shard-store.js';

/**
 * Content-hash-addressed embedding cache — the "embed on change" engine.
 *
 * On every refresh: re-chunk (mtime pre-filter skips unchanged files), embed
 * ONLY chunks whose content hash has no cached vector, evict vectors no chunk
 * references any more. CPU cost scales with the size of the CHANGE, not the
 * corpus (LlamaIndex IngestionPipeline / Continue.dev getComputeDeleteAddRemove
 * pattern). The content hash is the source of truth — it survives git checkout;
 * mtime is only ever a cheap pre-filter.
 *
 * Storage: `<contextRoot>/.embeddings/e5/`, a 32-bucket shard store (`shard-store.ts`) keyed by docKey: a
 * document's entry and its chunk vectors sit in one bucket (`.json` records + a `.bin` of float32 vectors),
 * so changing one document rewrites one bucket and the manifest, not the whole cache (perf sweep K4: the old
 * single `cache.json` was 38 MB, rewritten whole on every change and parsed whole by every process). A vault
 * that only has the old `cache.json` is answered from it unchanged until the first refresh imports it once
 * (vectors copied as they are, never re-embedded); `cache.json` itself is never written or deleted again.
 * Vectors are partially invertible → credential-class: both directories ship with a `.gitignore`
 * containing `*` so no repo (project or brain) can ever commit them, and they stay out of the npm files list.
 */

const CACHE_VERSION = 1;
const CACHE_DIR = '.embeddings';
const CACHE_FILE = 'cache.json';
const STORE_DIR = 'e5';
const STORE_VERSION = 1;

interface CacheDocEntry {
  path: string;
  mtimeMs: number;
  /** File size at index time — second pre-filter signal alongside mtime (an
   *  mtime collision with a DIFFERENT size still triggers re-chunking). */
  sizeBytes?: number;
  hashes: string[]; // chunk content hashes in seq order
}

/** The old single-file cache (`cache.json`), read only to answer and import a vault that has nothing else. */
interface LegacyCacheFile {
  version: number;
  model: string;
  docs: Record<string, CacheDocEntry>; // keyed by docKey
  vectors: Record<string, string>;     // contentHash → base64 Float32Array
}

/** One record of the shard store: the doc entry plus, per hash, the byte offset of its vector in the bucket's `.bin` (-1: none yet). */
interface StoredDoc extends CacheDocEntry {
  v: number[];
  /** Vector length in floats. */
  d: number;
}

/** What the manifest's `counts` carries, so the readiness gates answer without reading a bucket. */
interface StoreCounts {
  docs: number;
  chunks: number;
  vectors: number;
  /** `task` docs (no capture docs) whose every chunk has a vector: {@link embeddingCacheCoversType}. */
  coveredTask: number;
}

/** The cache as one process sees it: docs by key, vectors by content hash. */
interface CacheView {
  docs: Record<string, CacheDocEntry>;
  vectors: Map<string, Float32Array>;
  /** Where it came from: the shard store, the old `cache.json`, or nothing. */
  source: 'e5' | 'legacy' | 'empty';
}

/** One embedded chunk in the in-memory dense index. */
export interface IndexedChunk {
  docKey: string;
  seq: number;
  hash: string;
  vector: Float32Array;
}

export interface DenseIndex {
  chunks: IndexedChunk[];
  dims: number;
}

export interface RefreshStats {
  embedded: number; // chunks newly embedded this refresh
  reused: number;   // chunks served from cache
  evicted: number;  // stale vectors dropped
  /** Chunks left un-embedded because `maxInlineEmbed` capped this refresh (absent when nothing was capped). */
  deferred?: number;
}

function decodeVector(b64: string): Float32Array {
  const buf = Buffer.from(b64, 'base64');
  // A copy: a Float32Array over a pooled Buffer may sit at an unaligned offset. A ragged tail is dropped,
  // as the old reader's `byteLength / 4` view did (a malformed vector never throws into a gate).
  const usable = buf.byteLength - (buf.byteLength % 4);
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + usable));
}

function cachePath(contextRoot: string): string {
  return join(contextRoot, CACHE_DIR, CACHE_FILE);
}

function storeDir(contextRoot: string): string {
  return join(contextRoot, CACHE_DIR, STORE_DIR);
}

function openStore(contextRoot: string): ShardStore<StoredDoc> {
  return openShardStore<StoredDoc>({
    dir: storeDir(contextRoot),
    version: STORE_VERSION,
    meta: { version: CACHE_VERSION, model: EMBED_MODEL },
    guardRoot: contextRoot,
    bucketOf: (key) => fnv1a32(key) % SHARD_BUCKETS,
  });
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The old `cache.json` when it is a plain file inside the vault (a symlink is never read or imported). */
function legacyStat(contextRoot: string): { mtimeMs: number; size: number } | null {
  const path = cachePath(contextRoot);
  try {
    const st = lstatSync(path);
    if (!st.isFile()) return null;
    if (!isInside(realpathSync(path), realpathSync(contextRoot))) return null;
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

function readLegacy(contextRoot: string): LegacyCacheFile | null {
  if (legacyStat(contextRoot) === null) return null;
  let fd: number;
  try {
    fd = openSync(cachePath(contextRoot), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    if (!fstatSync(fd).isFile()) return null;
    const parsed = JSON.parse(readFileSync(fd, 'utf-8')) as LegacyCacheFile;
    // A version or model change invalidates every vector (different spaces
    // must never be mixed in one index).
    if (parsed.version !== CACHE_VERSION || parsed.model !== EMBED_MODEL) return null;
    if (!parsed.docs || !parsed.vectors) return null;
    return parsed;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

const emptyView = (): CacheView => ({ docs: {}, vectors: new Map(), source: 'empty' });

function legacyView(contextRoot: string): CacheView {
  const legacy = readLegacy(contextRoot);
  if (legacy === null) return emptyView();
  const vectors = new Map<string, Float32Array>();
  for (const [h, b64] of Object.entries(legacy.vectors)) vectors.set(h, decodeVector(b64));
  return { docs: legacy.docs, vectors, source: 'legacy' };
}

/**
 * A bucket's `.bin` as floats, kept as long as the bucket is. An aligned buffer (every file big enough
 * to own its ArrayBuffer) is viewed in place, so a warm server holds the vector bytes once; only an
 * unaligned one is copied. A length that is not a multiple of 4 (a damaged or foreign file) is cut to
 * whole floats: the offset check in {@link storeView} drops any vector past the end, nothing throws.
 */
const binFloats = new WeakMap<Buffer, Float32Array>();
function floatsOf(bin: Buffer): Float32Array {
  let f = binFloats.get(bin);
  if (!f) {
    const n = Math.floor(bin.byteLength / 4);
    f = bin.byteOffset % 4 === 0
      ? new Float32Array(bin.buffer, bin.byteOffset, n)
      : new Float32Array(bin.buffer.slice(bin.byteOffset, bin.byteOffset + n * 4));
    binFloats.set(bin, f);
  }
  return f;
}

function storeView(store: ShardStore<StoredDoc>, contextRoot: string): CacheView {
  const docs: Record<string, CacheDocEntry> = {};
  const vectors = new Map<string, Float32Array>();
  for (let b = 0; b < SHARD_BUCKETS; b++) {
    const bucket = store.bucket(b);
    const floats = bucket.bin.length > 0 ? floatsOf(bucket.bin) : null;
    for (const [key, rec] of bucket.entries) {
      docs[key] = { path: fromRootRelative(contextRoot, rec.path), mtimeMs: rec.mtimeMs, ...(rec.sizeBytes !== undefined ? { sizeBytes: rec.sizeBytes } : {}), hashes: rec.hashes };
      if (!floats) continue;
      for (let i = 0; i < rec.hashes.length; i++) {
        const off = rec.v[i];
        const h = rec.hashes[i];
        if (off < 0 || vectors.has(h) || off % 4 !== 0 || off + rec.d * 4 > bucket.bin.length) continue;
        vectors.set(h, floats.subarray(off / 4, off / 4 + rec.d));
      }
    }
  }
  return { docs, vectors, source: 'e5' };
}

// The per-prompt hook is a fresh process, but the server and a long `embed refresh` call this many
// times against one unchanged cache. A READ-ONLY view is memoised by the manifest's stamp (or, for the old
// file, its mtime and size); anything that mutates the result must ask for `fresh` (the locked reload in
// refreshEmbeddings). Released whole by {@link releaseEmbeddingMemos}.
const viewMemo = new Map<string, { stamp: string; view: CacheView }>();
// The dashboard server releases the views, usable and coverage memos after its quiet window (memo-clock.ts).
registerMemo('e5-store', () => { releaseEmbeddingMemos(); });
const VIEW_MEMO_MAX = 4;

function remember(key: string, stamp: string, view: CacheView): void {
  viewMemo.delete(key);
  viewMemo.set(key, { stamp, view });
  if (viewMemo.size > VIEW_MEMO_MAX) {
    const oldest = viewMemo.keys().next().value;
    if (oldest !== undefined) viewMemo.delete(oldest);
  }
}

function loadCache(contextRoot: string, o: { fresh?: boolean } = {}): CacheView {
  touchMemo();
  const store = openStore(contextRoot);
  if (store.valid) {
    const stamp = `e5:${store.stamp}`;
    const hit = viewMemo.get(contextRoot);
    if (!o.fresh && hit && hit.stamp === stamp) return hit.view;
    const view = storeView(store, contextRoot);
    if (!store.valid) return loadCache(contextRoot, o); // a bucket vanished and the manifest went with it
    if (!o.fresh) remember(contextRoot, stamp, view);
    return view;
  }
  const st = legacyStat(contextRoot);
  if (st === null) return emptyView();
  const stamp = `legacy:${st.mtimeMs}:${st.size}`;
  const hit = viewMemo.get(contextRoot);
  if (!o.fresh && hit && hit.stamp === stamp) return hit.view;
  const view = legacyView(contextRoot);
  if (!o.fresh) remember(contextRoot, stamp, view);
  return view;
}

function countsOf(view: CacheView): StoreCounts {
  let chunks = 0;
  for (const d of Object.values(view.docs)) chunks += d.hashes.length;
  return { docs: Object.keys(view.docs).length, chunks, vectors: view.vectors.size, coveredTask: countCoveredDocsInCache(view, 'task') };
}

function hasVectorAt(rec: StoredDoc, i: number): boolean {
  return rec.v[i] !== undefined && rec.v[i] >= 0;
}

/** The record on disk already says what `view` says about this doc (entry and which chunks have a vector). */
function sameStored(rec: StoredDoc | undefined, entry: CacheDocEntry, view: CacheView): boolean {
  if (!sameEntry(rec, entry) || rec!.v.length !== entry.hashes.length) return false;
  return entry.hashes.every((h, i) => hasVectorAt(rec!, i) === view.vectors.has(h));
}

/**
 * Persist `view`: only the buckets whose docs differ from the store on disk are written (each under a new
 * name), then the manifest with the counts. Without a usable store (first write, the import of `cache.json`,
 * a model change) every bucket is written, so the new manifest names the whole cache.
 */
function saveCache(contextRoot: string, view: CacheView): void {
  const dir = join(contextRoot, CACHE_DIR);
  mkdirSync(dir, { recursive: true });
  // Self-ignoring directory: works for BOTH the project repo and a brain-sync
  // git repo rooted at _dream_context/ without touching either .gitignore.
  const ignorePath = join(dir, '.gitignore');
  if (!existsSync(ignorePath)) writeFileSync(ignorePath, '*\n');

  const store = openStore(contextRoot);
  const full = !store.valid;
  const byBucket: [string, CacheDocEntry][][] = Array.from({ length: SHARD_BUCKETS }, () => []);
  for (const [key, entry] of Object.entries(view.docs)) byBucket[store.bucketOf(key)].push([key, entry]);

  const changes = new Map<number, ShardBucket<StoredDoc>>();
  for (let b = 0; b < SHARD_BUCKETS; b++) {
    const docs = byBucket[b];
    if (!full) {
      const disk = store.bucket(b).entries;
      if (disk.size === docs.length && docs.every(([key, entry]) => sameStored(disk.get(key), { ...entry, path: toRootRelative(contextRoot, entry.path) }, view))) continue;
    }
    const entries = new Map<string, StoredDoc>();
    const parts: Buffer[] = [];
    const offsetOf = new Map<string, number>();
    let size = 0;
    for (const [key, entry] of docs) {
      let d = 0;
      const v = entry.hashes.map((h) => {
        const vec = view.vectors.get(h);
        if (!vec) return -1;
        d = vec.length;
        let off = offsetOf.get(h);
        if (off === undefined) {
          off = size;
          offsetOf.set(h, off);
          const bytes = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
          parts.push(Buffer.from(bytes)); // a copy: the view may be a subarray of a bucket that is about to be dropped
          size += bytes.length;
        }
        return off;
      });
      entries.set(key, { path: toRootRelative(contextRoot, entry.path), mtimeMs: entry.mtimeMs, ...(entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes } : {}), hashes: entry.hashes, v, d });
    }
    changes.set(b, { entries, bin: Buffer.concat(parts, size) });
  }
  if (changes.size === 0 && !full) return;
  store.commit(changes, countsOf(view));
  viewMemo.delete(contextRoot);
}

/** The manifest's counts, or null without a usable store (the caller then asks the old `cache.json`). */
function storeCounts(contextRoot: string): StoreCounts | null {
  const store = openStore(contextRoot);
  if (!store.valid) return null;
  const c = store.counts as Partial<StoreCounts> | undefined;
  if (!c || typeof c.docs !== 'number' || typeof c.chunks !== 'number' || typeof c.vectors !== 'number' || typeof c.coveredTask !== 'number') {
    return countsOf(loadCache(contextRoot));
  }
  return c as StoreCounts;
}

/** A read-only summary for `embed status`: where the cache lives, its model and sizes. Null when there is none. */
export function embeddingCacheSummary(contextRoot: string): { source: 'e5' | 'legacy'; model: string; docs: number; vectors: number; chunks: number } | null {
  const counts = storeCounts(contextRoot);
  if (counts) return { source: 'e5', model: EMBED_MODEL, docs: counts.docs, vectors: counts.vectors, chunks: counts.chunks };
  const view = loadCache(contextRoot);
  if (view.source !== 'legacy') return null;
  const c = countsOf(view);
  return { source: 'legacy', model: EMBED_MODEL, docs: c.docs, vectors: c.vectors, chunks: c.chunks };
}

/** Forget every parsed view and gate memo (idle release, C4): the next call reads the disk again. */
export function releaseEmbeddingMemos(): void {
  viewMemo.clear();
  usableMemo.clear();
  coverageMemo.clear();
}

function statOf(path: string): { mtimeMs: number; sizeBytes: number } {
  try {
    const s = statSync(path);
    return { mtimeMs: s.mtimeMs, sizeBytes: s.size };
  } catch {
    return { mtimeMs: -1, sizeBytes: -1 };
  }
}

/** True when a vault has an embedding cache on disk — i.e. the hybrid layer has
 *  been used here at least once. Gate for EAGER refresh triggers (sleep): they
 *  must never cold-start a 113 MB model download on a vault that never opted in. */
export function embeddingCacheExists(contextRoot: string): boolean {
  try {
    if (lstatSync(join(storeDir(contextRoot), 'manifest.json')).isFile()) return true;
  } catch { /* no store */ }
  return legacyStat(contextRoot) !== null;
}

/**
 * Number of indexed chunk-slots in the vault's embedding cache (sum of each
 * doc's chunk hashes — matches the materialized DenseIndex size), or 0 when
 * there's no readable cache. Cheap enough for an occasional status read; used to
 * show "N sections indexed" without running a build.
 */
export function embeddingCacheChunkCount(contextRoot: string): number {
  try {
    const counts = storeCounts(contextRoot);
    if (counts) return counts.chunks;
    const cache = loadCache(contextRoot);
    let n = 0;
    for (const doc of Object.values(cache.docs)) n += doc.hashes.length;
    return n;
  } catch {
    return 0;
  }
}

// Memoize the (relatively expensive) validity parse of the old cache file by its
// mtime so `embeddingCacheUsable` stays cheap when called per-keystroke on the live
// search path — a re-parse happens only when the cache file actually changes.
// Keyed per-vault (bounded) so multiple concurrently-open vaults don't thrash.
const usableMemo = new Map<string, { mtimeMs: number; usable: boolean }>();
const USABLE_MEMO_MAX = 32;

/**
 * True when the vault's embedding cache is present AND USABLE for hybrid recall
 * RIGHT NOW: it exists, its `model`/`version` still match the current build, and
 * it holds vectors. This is stronger than {@link embeddingCacheExists} on
 * purpose — a cache left over from a previous EMBED_MODEL/CACHE_VERSION still
 * exists on disk, but `loadCache` would discard it and `refreshEmbeddings` would
 * re-embed the WHOLE corpus inline. Gating hybrid on THIS (not mere existence)
 * keeps that multi-minute rebuild off the keystroke/prompt path — it falls back
 * to BM25 until the index is explicitly rebuilt.
 */
export function embeddingCacheUsable(contextRoot: string): boolean {
  const counts = storeCounts(contextRoot);
  if (counts) return counts.vectors > 0;
  const path = cachePath(contextRoot);
  const st = legacyStat(contextRoot);
  if (st === null) {
    usableMemo.delete(path);
    return false; // no cache file
  }
  touchMemo();
  const memo = usableMemo.get(path);
  if (memo && memo.mtimeMs === st.mtimeMs) return memo.usable;
  // loadCache returns an EMPTY cache on a version/model mismatch (or parse error),
  // so a non-empty vector set proves the on-disk cache is valid for this build.
  const usable = loadCache(contextRoot).vectors.size > 0;
  usableMemo.set(path, { mtimeMs: st.mtimeMs, usable });
  if (usableMemo.size > USABLE_MEMO_MAX) {
    const oldest = usableMemo.keys().next().value;
    if (oldest !== undefined) usableMemo.delete(oldest);
  }
  return usable;
}

// ─── Per-TYPE coverage (the "is this corpus warm?" gate) ────────────────────

/**
 * Fraction of a type's corpus that must already be vectorised before a caller
 * may treat an inline additive refresh as an INCREMENT rather than a cold build.
 */
export const TYPE_COVERAGE_MIN = 0.8;

/**
 * Cached per-type covered-doc count of the old cache file, keyed by vault+type and invalidated by its
 * mtime — parsing a multi-MB cache is the expensive half (the shard store carries the count in its
 * manifest). The ON-DISK file count is deliberately re-read on EVERY call and never memoised,
 * so a task file written since the last refresh can never be masked by a stale
 * memo into reporting a warm corpus.
 */
const coverageMemo = new Map<string, { mtimeMs: number; cached: number }>();
const COVERAGE_MEMO_MAX = 32;

/**
 * Docs that make up the `task` corpus ON DISK. The SAME glob the corpus loader
 * uses for that type (recall.ts `loadMarkdownDocs(join(root, 'state'), 'task')`):
 * recursive, so `state/archive/` counts, and fast-glob's default `dot: false`
 * keeps `state/.session-digests/` out — matching the capture docs excluded on the
 * cache side, so both halves of the ratio describe the same population.
 */
function countTaskDocsOnDisk(contextRoot: string): number {
  const dir = join(contextRoot, 'state');
  if (!existsSync(dir)) return 0;
  try {
    return fg.sync('**/*.md', { cwd: dir, onlyFiles: true }).length;
  } catch {
    return 0;
  }
}

/** Docs of `type` in the cache whose every chunk still has a vector, EXCLUDING
 *  capture docs (`<type>/digest#…`) — they are not part of the on-disk count. */
function countCoveredDocsInCache(cache: CacheView, type: CorpusType): number {
  const prefix = `${type}/`;
  const capturePrefix = `${type}/digest#`;
  let covered = 0;
  for (const [key, entry] of Object.entries(cache.docs)) {
    if (!key.startsWith(prefix) || key.startsWith(capturePrefix)) continue;
    // A doc with no chunk hashes contributes no vectors — it is not "covered".
    if (entry.hashes.length === 0) continue;
    if (entry.hashes.every((h) => cache.vectors.has(h))) covered++;
  }
  return covered;
}

/**
 * True when the cache ALREADY covers (nearly) the whole `type` corpus, so a
 * caller may run an inline additive refresh without paying a cold build.
 *
 * WHY THIS IS NOT {@link embeddingCacheUsable}. That one answers "does this cache
 * match the current model/version" — it is satisfied by a cache holding ONLY
 * knowledge+feature vectors, which every hybrid-recall path can produce on its
 * own (recall refreshes a TYPE-SCOPED corpus in `additive` mode, and additive
 * never prunes). A caller that gated on `usable` alone and then dedup'd against
 * the `task` corpus would embed that whole corpus INLINE: measured on this brain,
 * 3,501 task chunk slots at ~89 ms/chunk ≈ 310 s inside a single `tasks create`,
 * past the Bash timeout of the sleep sub-agent that invoked it. This gate is what
 * makes that path unreachable: false → the caller skips the semantic work and says
 * so, instead of hanging.
 *
 * Two honesty notes about the ratio:
 *  - `docKey` is `type/slug`, so a slug present in BOTH `state/` and
 *    `state/archive/` collapses to ONE cache key while counting as TWO files on
 *    disk. That is a small under-report, harmless at a 0.8 bar.
 *  - additive refreshes never prune, so cache entries for DELETED tasks linger
 *    and make this OPTIMISTIC. It can therefore over-report coverage on a vault
 *    that deleted many tasks — never under-report one that is genuinely warm.
 *
 * Only the `task` layout is implemented; every other type answers `false` rather
 * than guessing a directory, so a future caller gets a conservative "not warm",
 * never a wrong "warm".
 */
export function embeddingCacheCoversType(
  contextRoot: string,
  type: CorpusType,
  minCoverage: number = TYPE_COVERAGE_MIN,
): boolean {
  if (type !== 'task') return false;

  const expected = countTaskDocsOnDisk(contextRoot);
  if (expected === 0) return false; // nothing on disk to compare against → nothing to trust

  let covered: number;
  const counts = storeCounts(contextRoot);
  if (counts) {
    covered = counts.coveredTask;
  } else {
    const memoKey = `${contextRoot}|${type}`;
    const st = legacyStat(contextRoot);
    if (st === null) {
      coverageMemo.delete(memoKey);
      return false; // no cache file at all
    }
    touchMemo();
    const memo = coverageMemo.get(memoKey);
    if (memo && memo.mtimeMs === st.mtimeMs) {
      covered = memo.cached;
    } else {
      // loadCache returns an EMPTY cache on a model/version mismatch, so a stale
      // cache scores 0 here exactly as it scores unusable above.
      covered = countCoveredDocsInCache(loadCache(contextRoot), type);
      coverageMemo.set(memoKey, { mtimeMs: st.mtimeMs, cached: covered });
      if (coverageMemo.size > COVERAGE_MEMO_MAX) {
        const oldest = coverageMemo.keys().next().value;
        if (oldest !== undefined) coverageMemo.delete(oldest);
      }
    }
  }

  // ZERO covered docs is never "warm", whatever ratio the caller asked for — a
  // minCoverage of 0 must not turn the cold-build guard off.
  if (covered === 0) return false;
  const bar = Math.max(0, Math.min(1, minCoverage));
  return covered >= Math.ceil(expected * bar);
}


export interface RefreshOptions {
  /**
   * Bypass the mtime+size pre-filter and re-chunk EVERY doc, making the
   * content hash fully authoritative. Vectors for unchanged content are still
   * reused (hash-keyed), so force costs CPU for chunking only, not embedding.
   * Used by eager triggers (sleep, `dreamcontext embed refresh --force`) to
   * catch the pre-filter's one blind spot: an edit that lands within the same
   * mtime granularity AND the same byte size.
   */
  force?: boolean;
  /**
   * Fires as chunks are embedded (`done` of `total` this refresh) so a long
   * first-time index build can report progress. Only meaningful with the
   * default embedder; ignored otherwise.
   */
  onProgress?: (done: number, total: number) => void;
  /**
   * ADD-ONLY reconcile: merge the given docs in and NEVER evict. Set this on the
   * recall path (which may pass a type-scoped corpus) so a partial view can't
   * delete out-of-scope vectors and force a full inline re-embed later. Leave it
   * false for the authoritative full-corpus refreshers (`embed refresh`, the
   * index-build endpoint, sleep), which SHOULD prune deleted docs.
   */
  additive?: boolean;
  /**
   * How a writer that finds the vault's cache lock held behaves. `true` (default — the
   * index build, sleep, `embed refresh`, dedup): spin up to {@link lockWaitMs}, then throw
   * {@link EmbeddingLockBusyError} and write nothing. `false` (the recall hook's additive
   * refresh, which must never block a prompt): one try; busy → its freshly computed vectors
   * are not persisted (a later prompt recomputes them) and it searches what it loaded.
   */
  waitForLock?: boolean;
  /**
   * Cap on chunks embedded by THIS refresh. The per-prompt hook passes a small number so a prompt
   * can never pay for a cold build; the rest stay un-embedded (their docs simply have no vector yet)
   * and a later, uncapped refresh fills them. Undefined = no cap.
   */
  maxInlineEmbed?: number;
  /** Bounded-spin budget for `waitForLock`. Default {@link EMBED_LOCK_WAIT_MS}; tests shorten it. */
  lockWaitMs?: number;
}

/** Bounded spin a waiting writer gives the cache lock before it gives up. */
export const EMBED_LOCK_WAIT_MS = 30_000;
/** A lock older than this belongs to a crashed holder. The critical section is a reload,
 *  a merge and a rename — milliseconds — because embedding happens OUTSIDE the lock, so a
 *  slow first build can never hold it anywhere near this long. */
export const EMBED_LOCK_STALE_MS = 60_000;

/** The bounded spin ran out: another writer held the vault's cache lock. Nothing was written. */
export class EmbeddingLockBusyError extends Error {
  constructor() {
    super('Another embedding-index write is in progress for this vault — try again shortly.');
    this.name = 'EmbeddingLockBusyError';
  }
}

/** `<contextRoot>/.embeddings/cache.lock` — one writer per vault, across processes. */
export function embeddingCacheLockPath(contextRoot: string): string {
  return join(contextRoot, CACHE_DIR, 'cache.lock');
}

function sameEntry(a: CacheDocEntry | undefined, b: CacheDocEntry): boolean {
  return !!a && a.path === b.path && a.mtimeMs === b.mtimeMs && a.sizeBytes === b.sizeBytes
    && a.hashes.length === b.hashes.length && a.hashes.every((h, i) => h === b.hashes[i]);
}

/**
 * Bring the embedding cache up to date with `corpus` and return the in-memory
 * dense index. Incremental: unchanged chunks reuse cached vectors; only
 * new/changed chunk hashes are embedded; vectors and doc entries that no longer
 * correspond to any corpus chunk are evicted.
 *
 * WRITES ARE SERIALIZED PER VAULT. Several processes refresh one cache (a hook per prompt,
 * the server's index build, sleep, `embed refresh`), and a plain load → modify → save lets
 * the later save drop the earlier one's vectors. So: embeddings are COMPUTED outside the
 * lock against a snapshot; then, under `<cache>/cache.lock`, the cache is RELOADED from
 * disk, the new vectors merged in (add-only; a prune may also evict, but only what was
 * already in the snapshot — a vector another writer added mid-refresh is never pruned by a
 * stale view), saved by tmp + rename, and the lock released.
 *
 * Returns null when the embedding model is unavailable (caller falls back to
 * BM25-only). `embed` is injectable for tests. Throws {@link EmbeddingLockBusyError} when a
 * waiting writer's bounded spin runs out.
 */
export async function refreshEmbeddings(
  contextRoot: string,
  corpus: CorpusDoc[],
  embed: (texts: string[], onProgress?: (done: number, total: number) => void) => Promise<Float32Array[] | null> = embedPassages,
  opts: RefreshOptions = {},
): Promise<{ index: DenseIndex; stats: RefreshStats } | null> {
  // The vault's e5 health (health.ts, plan anlamca-arama-geri C2), recorded here so every refresher
  // (the hook, the index build, sleep, `embed refresh`, dedup) feeds it: a result is `ok`; a throw while
  // loading or saving the index is `broken`. A null result and a throw from the model are model facts
  // the embedder already recorded; a busy lock says nothing.
  let embedThrew = false;
  const tracked: typeof embed = async (texts, onProgress) => {
    try {
      return await embed(texts, onProgress);
    } catch (err) {
      embedThrew = true;
      throw err;
    }
  };
  try {
    const res = await refreshEmbeddingsUnrecorded(contextRoot, corpus, tracked, opts);
    if (res !== null) recordVaultOk(contextRoot);
    return res;
  } catch (err) {
    if (!embedThrew && !(err instanceof EmbeddingLockBusyError)) recordVaultBroken(contextRoot, err);
    throw err;
  }
}

async function refreshEmbeddingsUnrecorded(
  contextRoot: string,
  corpus: CorpusDoc[],
  embed: (texts: string[], onProgress?: (done: number, total: number) => void) => Promise<Float32Array[] | null>,
  opts: RefreshOptions,
): Promise<{ index: DenseIndex; stats: RefreshStats } | null> {
  // The snapshot this refresh computes against. Never written back as-is.
  const cache = loadCache(contextRoot);

  // 1. Chunk every corpus doc. mtime+size pre-filter: when a doc's file stat is
  //    unchanged AND every cached hash still has a vector, reuse the cached
  //    hashes without re-chunking. (Several docKeys can share one path — memory
  //    sections, changelog entries — each keeps its own entry.) The content
  //    hash stays the source of truth: any stat mismatch or missing vector
  //    falls through to re-chunking, and `force` skips the pre-filter entirely.
  const wanted = new Map<string, { entry: CacheDocEntry; chunks: Chunk[] | null }>();
  const chunkTextByHash = new Map<string, string>();
  const statByPath = new Map<string, { mtimeMs: number; sizeBytes: number }>();

  for (const doc of corpus) {
    const key = docKey(doc);
    let stat = statByPath.get(doc.path);
    if (stat === undefined) {
      stat = statOf(doc.path);
      statByPath.set(doc.path, stat);
    }

    const prior = cache.docs[key];
    if (
      !opts.force &&
      prior &&
      prior.path === doc.path &&
      prior.mtimeMs === stat.mtimeMs &&
      prior.sizeBytes === stat.sizeBytes &&
      stat.mtimeMs >= 0 &&
      prior.hashes.every((h) => cache.vectors.has(h))
    ) {
      wanted.set(key, { entry: prior, chunks: null });
      continue;
    }

    const chunks = chunkDoc(doc.title, doc.body, doc.description);
    for (const c of chunks) chunkTextByHash.set(c.hash, c.text);
    wanted.set(key, {
      entry: {
        path: doc.path,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.sizeBytes,
        hashes: chunks.map((c) => c.hash),
      },
      chunks,
    });
  }

  // 2. Compute the missing set: hashes referenced by the wanted docs that have
  //    no cached vector yet.
  const missing: string[] = [];
  const missingSet = new Set<string>();
  for (const { entry } of wanted.values()) {
    for (const h of entry.hashes) {
      if (!cache.vectors.has(h) && !missingSet.has(h)) {
        missingSet.add(h);
        missing.push(h);
      }
    }
  }

  // 3. Embed only the missing chunks — OUTSIDE the lock, so a multi-minute first
  //    build never holds it.
  let embeddedCount = 0;
  let deferredCount = 0;
  const added = new Map<string, Float32Array>();
  if (missing.length > 0) {
    const cap = opts.maxInlineEmbed;
    const todo = cap !== undefined && missing.length > cap ? missing.slice(0, Math.max(0, cap)) : missing;
    deferredCount = missing.length - todo.length;
    if (todo.length > 0) {
      const texts = todo.map((h) => chunkTextByHash.get(h) ?? '');
      const vectors = await embed(texts, opts.onProgress);
      if (vectors === null) return null; // model unavailable → BM25-only fallback
      for (let i = 0; i < todo.length; i++) {
        added.set(todo[i], vectors[i]);
      }
      embeddedCount = todo.length;
    }
  }

  // 4. Reconcile.
  //
  // ADDITIVE mode (recall time): merge the wanted docs in and keep everything
  // else. Recall may be handed a TYPE-SCOPED corpus (the dashboard's Knowledge
  // search asks only for knowledge+feature), and evicting "unreferenced" vectors
  // then would delete every task/memory/changelog vector — so the next FULL-corpus
  // query would re-embed the whole corpus inline on a keystroke. Recall must never
  // shrink the cache; only add.
  //
  // PRUNE mode (default — explicit `embed refresh`, the index-build endpoint,
  // sleep): the corpus is authoritative and whole, so drop docs/vectors that no
  // longer exist. This is the only place the cache is allowed to shrink.
  //
  // `apply` is run against a cache and mutates it; it is run first against the
  // snapshot as a dry run (nothing changed → no lock, no write — the common prompt
  // case), then for real against the cache RELOADED under the lock.
  const snapshotDocKeys = new Set(Object.keys(cache.docs));
  const snapshotVectorKeys = new Set(cache.vectors.keys());
  const apply = (target: CacheView): { changed: boolean; evicted: number } => {
    let changed = false;
    for (const [h, v] of added) {
      if (!target.vectors.has(h)) { target.vectors.set(h, v); changed = true; }
    }
    for (const [key, { entry }] of wanted) {
      if (!sameEntry(target.docs[key], entry)) { target.docs[key] = entry; changed = true; }
      // A reused hash another writer's prune dropped meanwhile comes back from the snapshot.
      for (const h of entry.hashes) {
        if (!target.vectors.has(h) && cache.vectors.has(h)) {
          target.vectors.set(h, cache.vectors.get(h)!);
          changed = true;
        }
      }
    }
    let evictedHere = 0;
    if (!opts.additive) {
      // Only what THIS refresh saw before it started may be pruned.
      for (const key of Object.keys(target.docs)) {
        if (!wanted.has(key) && snapshotDocKeys.has(key)) { delete target.docs[key]; changed = true; }
      }
      const referenced = new Set<string>();
      for (const d of Object.values(target.docs)) for (const h of d.hashes) referenced.add(h);
      for (const h of [...target.vectors.keys()]) {
        if (!referenced.has(h) && snapshotVectorKeys.has(h)) { target.vectors.delete(h); evictedHere++; changed = true; }
      }
    }
    return { changed, evicted: evictedHere };
  };

  const dry: CacheView = { source: cache.source, docs: { ...cache.docs }, vectors: new Map(cache.vectors) };
  let { changed, evicted } = apply(dry);
  // A vault with only the old cache.json: the first refresh that can take the lock imports it into the
  // shard store (every bucket, vectors copied as they are), even when nothing else changed.
  if (cache.source === 'legacy') changed = true;
  let final = dry;
  if (changed) {
    const lockPath = embeddingCacheLockPath(contextRoot);
    const waitForLock = opts.waitForLock ?? true;
    const held = await acquireFileLockWithin(lockPath, {
      waitMs: waitForLock ? (opts.lockWaitMs ?? EMBED_LOCK_WAIT_MS) : 0,
      staleMs: EMBED_LOCK_STALE_MS,
    });
    if (!held) {
      if (waitForLock) throw new EmbeddingLockBusyError();
      // Hook path: never waits. Nothing is persisted; the index below is built from the
      // snapshot plus this refresh's vectors, held in memory for this one search.
      evicted = 0;
    } else {
      try {
        const fresh = loadCache(contextRoot, { fresh: true });
        ({ changed, evicted } = apply(fresh));
        if (changed || fresh.source === 'legacy') saveCache(contextRoot, fresh);
        final = fresh;
      } finally {
        releaseFileLock(lockPath);
      }
    }
  }

  // 5. Materialize the in-memory index (brute-force cosine downstream — exact
  //    and sub-millisecond at this corpus scale; ANN only pays past ~50k chunks).
  const chunks: IndexedChunk[] = [];
  let dims = 0;
  for (const [key, { entry }] of wanted) {
    for (let seq = 0; seq < entry.hashes.length; seq++) {
      const hash = entry.hashes[seq];
      const vector = final.vectors.get(hash);
      if (vector === undefined) continue;
      if (dims === 0) dims = vector.length;
      chunks.push({ docKey: key, seq, hash, vector });
    }
  }

  // reused = distinct referenced chunk hashes now in the index minus the ones we
  // just embedded (computed from the index so it holds in both reconcile modes).
  const distinctHashes = new Set(chunks.map((c) => c.hash)).size;
  return {
    index: { chunks, dims },
    stats: {
      embedded: embeddedCount,
      reused: Math.max(0, distinctHashes - embeddedCount),
      evicted,
      ...(deferredCount > 0 ? { deferred: deferredCount } : {}),
    },
  };
}

/**
 * How many corpus docs the index does not cover as they are now: no entry, a changed file, or a chunk
 * without a vector (`doctor`'s backlog, plan anlamca-arama-geri D13). Reads the index; embeds nothing.
 */
export function embeddingBacklog(contextRoot: string, corpus: CorpusDoc[]): number {
  const cache = loadCache(contextRoot);
  let n = 0;
  for (const doc of corpus) {
    const e = cache.docs[docKey(doc)];
    const st = statOf(doc.path);
    if (!e || e.path !== doc.path || e.mtimeMs !== st.mtimeMs || e.sizeBytes !== st.sizeBytes || !e.hashes.every((h) => cache.vectors.has(h))) n++;
  }
  return n;
}
