import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  CORPUS_TYPES,
  buildCorpus,
  buildCorpusWith,
  corpusSourceStamp,
  corpusBuildFingerprint,
  loadSkillDoc,
  loadSkillDocs,
  skillFiles,
  type BuildCorpusOptions,
  type CorpusDoc,
  type CorpusSourceEntry,
  type CorpusSourceMemo,
  type CorpusType,
} from './recall.js';
import { keyPath } from './real-path.js';
import { isMemoryV2 } from './memory-version.js';
import { corpusBuildFingerprint as corpusBuildFingerprintV1 } from './memory-v1/recall.js';
import { registerMemo, touchMemo } from './memo-clock.js';
import { SHARD_BUCKETS, fromRootRelative, openShardStore, releaseShardStores, toRootRelative, type ShardBucket, type ShardStore } from './shard-store.js';

/**
 * Disk cache of the BUILT corpus, so the per-prompt recall hook (a fresh process every
 * prompt) stops re-reading, re-parsing and re-tokenizing every markdown file.
 *
 * Measured on the 1449-doc dc brain: ~820 ms of the hook's ~1.7 s was `buildCorpus`,
 * ~85% of it tokenizing text that had not changed since the previous prompt.
 *
 * What is cached: the docs of the heavy source kinds — markdown files (every type
 * built by `loadMarkdownDocs`), `core/CHANGELOG.json`, and the session-digest group.
 * Everything else (memory sections, bookmarks, automation run output, whiteboards) is
 * cheap and volatile — `.sleep.json` is rewritten on nearly every prompt — so it is
 * rebuilt each time. One source file → its docs, validated by mtime + size, so an edit
 * re-parses ONE file (the digests are one entry, keyed by the whole directory listing). The cached and uncached corpora share one code path (`buildCorpusWith`); the
 * cache only stands in for the work on a file that has not changed.
 *
 * Layout (format 9): `<root>/.recall-cache/v9/`, a {@link ShardStore} of 32 buckets keyed by the source
 * entry's key, so an edit to one task rewrites one bucket (~1/32 of the cache) and the manifest instead of the
 * whole 57 MB. Each bucket's JSON holds its entries; the bucket's `.bin` holds every body and token sequence of
 * those entries, and a doc's offsets point into its own bucket's `.bin`. The old single-file format 5
 * (`corpus.json` + `corpus-*.text`) is never read, written or removed: an older CLI on the same vault keeps
 * its own file and neither rebuilds the other's on every prompt.
 *
 * A vault that is only READ — a connected peer in cross-vault recall — must never be written into: callers pass
 * `cacheDir` (see {@link peerCacheDir}) and the cache lives under the reader's own home instead. JSON, never a
 * binary serialization: the in-vault files can travel with a brain-sync repo, so they must stay safe to parse.
 * Docs are stored COLUMNAR — the `termFreq`/`fieldFreq` maps as parallel arrays SORTED by term, the token list
 * as one space-joined string of term indexes — which parses ~4x faster than per-entry pairs. A revived doc builds
 * nothing until it is read: BM25 answers `has / tf / field-tf` by binary search over the sorted columns
 * (`termColumns`, see recall.ts), and the `tokenSet` / `termFreq` / `fieldFreq` collections and the `tokens`
 * array materialise on first access (only reflection-style callers read them).
 *
 * A long-lived process (the dashboard server answering the prompt hook) keeps the parsed manifest and buckets in
 * memory (the shard store's own memo); a bucket file never changes under its name, so only a changed bucket is
 * parsed again.
 *
 * Invalidation: a different format version, a different {@link corpusBuildFingerprint}
 * (tokenizer / stemmer / loader changes), or a different context root discards the whole
 * store. A corrupt or unreadable store is treated as absent. Never throws into the caller:
 * on any cache failure the plain `buildCorpus` result is returned.
 */

const FORMAT_VERSION = 9; // 9: the sharded store (v9/) over format 8's folded tokens (ascii fold, a phone number one token); an 8 cache holds one corpus.json
const CACHE_DIR = '.recall-cache';
const STORE_DIR = 'v9';

/** Options of {@link buildCorpusCached}: the corpus options, plus where the cache lives. */
export interface CachedCorpusOptions extends BuildCorpusOptions {
  /** Directory holding the cache (its `v9/` store). Default: `<contextRoot>/.recall-cache`. */
  cacheDir?: string;
}

/**
 * Where the cache of a vault we only READ lives: under the reader's home, keyed by the
 * peer's real path, so reading a peer never writes a byte into the peer's tree.
 * `home` defaults to the OS home; callers that already carry a home override pass it so
 * tests stay hermetic.
 */
export function peerCacheDir(peerRoot: string, home: string = homedir()): string {
  let real: string;
  try {
    real = keyPath(peerRoot);
  } catch {
    real = resolve(peerRoot);
  }
  const key = createHash('sha256').update(real).digest('hex').slice(0, 16);
  return join(home, '.dreamcontext', 'recall-cache', key);
}

/** The four collections stored in columnar form instead of as part of the doc object (`body` lives in the bucket's bytes). */
const DERIVED_KEYS = new Set(['tokens', 'tokenSet', 'termFreq', 'fieldFreq']);

interface StoredDoc {
  /** Every other CorpusDoc field, verbatim. */
  [field: string]: unknown;
  terms: string[];
  tf: number[];
  ff: number[];
  /** Token count. */
  tc: number;
  /** Byte offset and length of the body (utf-8) in the bucket's `.bin`. */
  bo: number;
  bl: number;
  /** Byte offset and length of the token sequence (space-joined indexes into `terms`, ASCII) in the bucket's `.bin`. */
  to: number;
  tl: number;
}

/** A doc as `toStored` builds it, before its text has a place in a bucket's bytes. */
interface PendingDoc {
  stored: Omit<StoredDoc, 'bo' | 'bl' | 'to' | 'tl'>;
  body: string;
  tk: string;
}

/** One source entry as a bucket stores it (the key is the bucket map's key). */
interface StoredEntry {
  s: string;
  ix: boolean;
  docs: StoredDoc[];
}

function debug(message: string, err?: unknown): void {
  if (process.env.DREAMCONTEXT_DEBUG) {
    console.error(`[recall-cache] ${message}`, err instanceof Error ? err.message : err ?? '');
  }
}

// ── doc <-> stored form ──────────────────────────────────────────────────────

/** The stored form of a built doc, or null when it would not survive the round trip exactly. */
function toStored(doc: CorpusDoc): PendingDoc | null {
  if (!doc.fieldFreq) return null;
  const rows: Array<[string, number, number]> = [];
  for (const [term, count] of doc.termFreq) {
    const weighted = doc.fieldFreq.get(term);
    if (weighted === undefined || !doc.tokenSet.has(term)) return null;
    rows.push([term, count, weighted]);
  }
  // Sorted by UTF-16 code units (what `<` compares): revived docs binary-search these columns.
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const terms = rows.map((r) => r[0]);
  const tf = rows.map((r) => r[1]);
  const ff = rows.map((r) => r[2]);
  // The columnar form assumes one shared key set; anything else is stored uncached.
  if (doc.fieldFreq.size !== terms.length || doc.tokenSet.size !== terms.length) return null;
  // Every token is a key of termFreq (that is what termFreq counts), so the sequence is
  // stored as indexes into `terms`; anything that breaks that is left uncached.
  const index = new Map<string, number>();
  terms.forEach((term, i) => index.set(term, i));
  const tokens = doc.tokens;
  const ids: number[] = new Array(tokens.length);
  for (let i = 0; i < tokens.length; i++) {
    const id = index.get(tokens[i]);
    if (id === undefined) return null;
    ids[i] = id;
  }

  if (typeof doc.body !== 'string') return null;
  const stored: PendingDoc['stored'] = { terms, tf, ff, tc: tokens.length };
  for (const [field, value] of Object.entries(doc)) {
    if (!DERIVED_KEYS.has(field) && field !== 'body') stored[field] = value;
  }
  return { stored, body: doc.body, tk: ids.join(' ') };
}

/**
 * Define `key` as an own enumerable property computed on every read: a revived doc is shared by every
 * build that finds its bucket unchanged, so a read must not leave the decoded value behind on it (the
 * warm server would slowly hold every body and token list). Assigning turns it into a plain writable
 * value; assigning to a term collection first also drops the doc's `termColumns`, which would no longer describe it.
 */
function defineLazy<T>(doc: CorpusDoc, key: 'tokens' | 'tokenSet' | 'termFreq' | 'fieldFreq' | 'body', build: () => T): void {
  const settle = (value: T): T => {
    Object.defineProperty(doc, key, { value, enumerable: true, writable: true, configurable: true });
    return value;
  };
  Object.defineProperty(doc, key, {
    enumerable: true,
    configurable: true,
    get: build,
    set: (value: T) => {
      if (key !== 'tokens' && key !== 'body') {
        Object.defineProperty(doc, 'termColumns', { value: undefined, enumerable: false, writable: true, configurable: true });
      }
      settle(value);
    },
  });
}

function columnMap(terms: string[], values: number[]): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < terms.length; i++) map.set(terms[i], values[i]);
  return map;
}

/** Revive a stored doc: nothing is built or decoded until read; `termColumns` and `tokenCount` set (non-enumerable). */
function reviveDoc(stored: StoredDoc, text: Buffer, root: string): CorpusDoc {
  const { terms, tf, ff, tc, bo, bl, to, tl, ...rest } = stored;
  const doc = { ...rest } as unknown as CorpusDoc;
  if (typeof doc.path === 'string') doc.path = fromRootRelative(root, doc.path);
  // Non-enumerable: a revived doc must still compare equal to a freshly built one.
  Object.defineProperty(doc, 'termColumns', { value: { terms, tf, ff }, enumerable: false, writable: true, configurable: true });
  Object.defineProperty(doc, 'tokenCount', { value: tc, enumerable: false });
  defineLazy(doc, 'tokenSet', () => new Set(terms));
  defineLazy(doc, 'termFreq', () => columnMap(terms, tf));
  defineLazy(doc, 'fieldFreq', () => columnMap(terms, ff));
  defineLazy(doc, 'tokens', () => (tc === 0 ? [] : text.toString('latin1', to, to + tl).split(' ').map((id) => terms[Number(id)])));
  defineLazy(doc, 'body', () => text.toString('utf-8', bo, bo + bl));
  // Section-level search reads a sectioned doc's token ids on every search that matches it: decoded once and kept
  // (4 bytes a token, only the long files that carry sections: ~14 MB on a 4,000-file brain), never as strings.
  if (Array.isArray(doc.sections) && doc.sections.length >= 8) {
    let ids: Int32Array | null = null;
    Object.defineProperty(doc, 'tokenIds', {
      enumerable: false,
      value: (): Int32Array => {
        if (ids) return ids;
        const out = new Int32Array(tc);
        let n = 0;
        let v = 0;
        let inNum = false;
        for (let i = to; i < to + tl; i++) {
          const c = text[i];
          if (c === 32) { if (inNum) { out[n++] = v; v = 0; inNum = false; } continue; }
          v = v * 10 + (c - 48);
          inNum = true;
        }
        if (inNum && n < tc) out[n++] = v;
        ids = n === tc ? out : out.subarray(0, n);
        return ids;
      },
    });
  }
  return doc;
}

/** A stored doc whose offsets fit inside the bucket's bytes: anything else means the two files do not belong together. */
function offsetsFit(d: StoredDoc, size: number): boolean {
  const ok = (o: unknown, l: unknown): boolean =>
    Number.isInteger(o) && Number.isInteger(l) && (o as number) >= 0 && (l as number) >= 0 && (o as number) + (l as number) <= size;
  return ok(d.bo, d.bl) && ok(d.to, d.tl);
}

/** A stored entry as read from a bucket: shape and offsets checked, else unusable. */
function usableEntry(e: unknown, size: number): e is StoredEntry {
  const x = e as Partial<StoredEntry> | null;
  return !!x && typeof x.s === 'string' && Array.isArray(x.docs) && x.docs.every((d) => !!d && typeof d === 'object' && offsetsFit(d, size));
}

// ── the store ────────────────────────────────────────────────────────────────

function canonicalRoot(root: string): string {
  try { return keyPath(root); } catch { return root; }
}

function storeFor(cacheDir: string, contextRoot: string, fingerprint: string, guardRoot: string): ShardStore<StoredEntry> {
  return openShardStore<StoredEntry>({
    dir: join(cacheDir, STORE_DIR),
    version: FORMAT_VERSION,
    // The real path: every spelling of the vault (a symlinked folder, /var vs /private/var) shares one store.
    meta: { fp: fingerprint, root: canonicalRoot(contextRoot) },
    guardRoot,
  });
}

/**
 * The store's fingerprint with the engine in it (plan hafiza-v2-ayar): a V1 brain's docs come from 8a99127b4's
 * builder, so its cache is keyed by that builder and the engine; turning V2 on rebuilds the cache, never reads V1 docs.
 */
export function engineFingerprint(contextRoot: string): string {
  return isMemoryV2(contextRoot) ? `v2:${corpusBuildFingerprint()}` : `v1:${corpusBuildFingerprintV1()}`;
}

/** Forget every parsed cache (idle release; test seam). The next build reads the disk again. */
export function resetCorpusCacheMemo(): void {
  releaseShardStores();
}
// Released with the shard store's own registration too (the same call twice is harmless): the
// corpus cache is named on its own so a future memo of its own is released with it.
registerMemo('corpus-cache', () => { resetCorpusCacheMemo(); });

// ── the memo the loaders consult ─────────────────────────────────────────────

/**
 * Revived entries, kept as long as their parsed bucket record is: a warm server builds the corpus on
 * every request, and reviving all of it each time made ~14 MB of garbage per call that the heap
 * promoted before a full collection. Keyed by the record object itself, so a rewritten or released
 * bucket drops its revivals with it; the root's spelling is part of the key (doc paths are absolute).
 * Callers copy `docs` into their own arrays and never change a doc (its lazy fields never settle).
 */
const revivals = new WeakMap<StoredEntry, Map<string, CorpusSourceEntry>>();

function sharedRevival(stored: StoredEntry, bin: Buffer, root: string): CorpusSourceEntry {
  let byRoot = revivals.get(stored);
  if (!byRoot) { byRoot = new Map(); revivals.set(stored, byRoot); }
  let entry = byRoot.get(root);
  if (!entry) {
    entry = { indexable: stored.ix, docs: stored.docs.map((d) => reviveDoc(d, bin, root)) };
    byRoot.set(root, entry);
  }
  return entry;
}

class CorpusCacheStore implements CorpusSourceMemo {
  private readonly revived = new Map<string, CorpusSourceEntry>();
  private readonly fresh = new Map<string, { sig: string; entry: CorpusSourceEntry }>();
  private readonly touched = new Set<string>();

  constructor(private readonly store: ShardStore<StoredEntry>, private readonly root: string) {}

  /** The stored key: the source path relative to the vault, so every spelling of the root shares one record. */
  private stored(key: string): string {
    const cut = key.indexOf('\u0000');
    return cut < 0 ? key : key.slice(0, cut + 1) + toRootRelative(this.root, key.slice(cut + 1));
  }

  lookup(source: string, sig: string): CorpusSourceEntry | undefined {
    const key = this.stored(source);
    const bucket = this.store.bucket(this.store.bucketOf(key));
    const stored = bucket.entries.get(key);
    if (!stored || stored.s !== sig || !usableEntry(stored, bucket.bin.length)) return undefined;
    this.touched.add(key);
    let entry = this.revived.get(key);
    if (!entry) {
      entry = sharedRevival(stored, bucket.bin, this.root);
      this.revived.set(key, entry);
    }
    return entry;
  }

  record(source: string, sig: string, entry: CorpusSourceEntry): void {
    const key = this.stored(source);
    this.fresh.set(key, { sig, entry });
    this.touched.add(key);
  }

  /** Write back the buckets this run changed. `scanned` = the types this run walked. */
  flush(scanned: ReadonlySet<string>): void {
    const freshBy = new Map<number, string[]>();
    for (const key of this.fresh.keys()) {
      const b = this.store.bucketOf(key);
      const list = freshBy.get(b);
      if (list) list.push(key); else freshBy.set(b, [key]);
    }
    const changes = new Map<number, ShardBucket<StoredEntry>>();
    for (let b = 0; b < SHARD_BUCKETS; b++) {
      const bucket = this.store.bucket(b);
      const keep: Array<[string, StoredEntry]> = [];
      let dirty = false;
      for (const [key, stored] of bucket.entries) {
        if (this.fresh.has(key)) { dirty = true; continue; }       // replaced below
        if (!usableEntry(stored, bucket.bin.length)) { dirty = true; continue; }
        if (this.touched.has(key)) { keep.push([key, stored]); continue; } // unchanged, still there
        const type = key.slice(0, key.indexOf('\u0000'));
        if (scanned.has(type)) dirty = true;                        // its file is gone or unreadable
        else keep.push([key, stored]);                              // a type this run never walked
      }
      const freshKeys = freshBy.get(b) ?? [];
      if (!dirty && freshKeys.length === 0) continue;
      if (process.env.DREAMCONTEXT_DEBUG) {
        const gone = [...bucket.entries.keys()].filter((k) => !this.touched.has(k) && !this.fresh.has(k));
        debug(`bucket ${b} rewritten: ${freshKeys.length} fresh (${freshKeys.slice(0, 2).map((k) => k.replace('\u0000', ':')).join(', ')}), ${gone.length} gone (${gone.slice(0, 2).map((k) => k.replace('\u0000', ':')).join(', ')})`);
      }

      // One new bytes file for the bucket: the kept docs' bytes copied over, the fresh docs' text appended.
      const parts: Buffer[] = [];
      let size = 0;
      const place = (bytes: Buffer): [number, number] => {
        parts.push(bytes);
        size += bytes.length;
        return [size - bytes.length, bytes.length];
      };
      const entries = new Map<string, StoredEntry>();
      for (const [key, entry] of keep) {
        entries.set(key, {
          ...entry,
          docs: entry.docs.map((d) => {
            const [bo, bl] = place(bucket.bin.subarray(d.bo, d.bo + d.bl));
            const [to, tl] = place(bucket.bin.subarray(d.to, d.to + d.tl));
            return { ...d, bo, bl, to, tl };
          }),
        });
      }
      for (const key of freshKeys) {
        const { sig, entry } = this.fresh.get(key)!;
        const pending: PendingDoc[] = [];
        let storable = true;
        for (const doc of entry.docs) {
          const p = toStored(doc);
          if (!p) { storable = false; break; }
          pending.push(p);
        }
        if (!storable) continue;
        const docs: StoredDoc[] = pending.map((p) => {
          const [bo, bl] = place(Buffer.from(p.body, 'utf-8'));
          const [to, tl] = place(Buffer.from(p.tk, 'latin1'));
          const path = (p.stored as { path?: unknown }).path;
          return { ...p.stored, ...(typeof path === 'string' ? { path: toRootRelative(this.root, path) } : {}), bo, bl, to, tl } as StoredDoc;
        });
        entries.set(key, { s: sig, ix: entry.indexable, docs });
      }
      changes.set(b, { entries, bin: Buffer.concat(parts, size) });
    }
    this.store.commit(changes);
  }
}

/**
 * `buildCorpus` with unchanged source files served from the disk cache. Returns a corpus
 * deep-equal to `buildCorpus(contextRoot, opts)` (revived docs defer their `tokens`
 * array — see the header). Any cache failure falls back to the plain build.
 */
export function buildCorpusCached(contextRoot: string, opts: CachedCorpusOptions = {}): CorpusDoc[] {
  const { cacheDir: given, ...corpusOpts } = opts;
  const cacheDir = given ?? join(contextRoot, CACHE_DIR);
  // The store must sit inside the vault (its own cache) or inside the reader's peer-cache root.
  const guardRoot = given === undefined ? contextRoot : dirname(cacheDir);
  let store: ShardStore<StoredEntry> | null = null;
  touchMemo();
  try {
    store = storeFor(cacheDir, contextRoot, engineFingerprint(contextRoot), guardRoot);
    const memo = new CorpusCacheStore(store, contextRoot);
    const docs = buildCorpusWith(contextRoot, corpusOpts, memo);
    try {
      memo.flush(new Set<CorpusType>(corpusOpts.types ?? CORPUS_TYPES));
    } catch (err) {
      debug('could not write the corpus cache', err); // read-only vault, full disk: the corpus is still right
    }
    return docs;
  } catch (err) {
    debug('corpus cache failed, building without it', err);
    // A cache that cannot be revived would fail on every prompt: drop its manifest so the next build heals it.
    try { store?.discard(); } catch { /* already gone */ }
    return buildCorpus(contextRoot, corpusOpts);
  }
}

// ─── The project's skill list (the prompt hook's skills check) ─────────────────────────────────

const SKILLS_FORMAT = 1;

/** One SKILL.md as stored: its stat, and its doc (null: a file {@link loadSkillDoc} leaves out). */
interface StoredSkill {
  f: string;
  m: number;
  s: number;
  d: null | {
    slug: string; title: string; description: string; tags: string[]; body: string; relPath: string;
    tokens: string; tf: Array<[string, number]>; ff: Array<[string, number]>; fl: number; links: string[]; id: string[];
  };
}
interface SkillsCacheFile { v: number; fp: string; root: string; dm: number; skills: StoredSkill[] }

function skillsCachePath(cacheDir: string, skillsRoot: string): string {
  return join(cacheDir, `skills-${createHash('sha256').update(resolve(skillsRoot)).digest('hex').slice(0, 12)}.json`);
}

function storeSkill(file: string, m: number, s: number, doc: CorpusDoc | null): StoredSkill {
  if (!doc) return { f: file, m, s, d: null };
  return {
    f: file, m, s,
    d: {
      slug: doc.slug, title: doc.title, description: doc.description, tags: doc.tags, body: doc.body, relPath: doc.relPath,
      tokens: doc.tokens.join(' '), tf: [...doc.termFreq], ff: [...(doc.fieldFreq ?? new Map())], fl: doc.fieldLen ?? doc.tokens.length,
      links: doc.links ?? [], id: doc.identityTokens ?? [],
    },
  };
}

function reviveSkill(e: StoredSkill): CorpusDoc | null {
  const d = e.d;
  if (!d) return null;
  const tokens = d.tokens ? d.tokens.split(' ') : [];
  return {
    type: 'skill', path: e.f, relPath: d.relPath, slug: d.slug, title: d.title, description: d.description, tags: d.tags, body: d.body,
    tokens, tokenSet: new Set(tokens), termFreq: new Map(d.tf), fieldFreq: new Map(d.ff), fieldLen: d.fl, links: d.links, identityTokens: d.id,
  };
}

/**
 * `loadSkillDocs` with each unchanged SKILL.md served from a disk cache (measured on a 774-turn replay
 * 2026-11-20: the skills check re-read and re-tokenized every SKILL.md, ~0.75 s a turn). The folder's
 * mtime tells an added or removed skill; each file's mtime and size tell an edit inside a skill folder,
 * which the folder's mtime does not see. Written only when something changed, into the vault's own
 * self-ignoring `.recall-cache/`. Any cache failure falls back to the plain read.
 */
export function loadSkillDocsCached(skillsRoot: string, cacheDir: string): CorpusDoc[] {
  let dm: number;
  try { dm = statSync(skillsRoot).mtimeMs; } catch { return []; }
  try {
    const fp = `${corpusBuildFingerprint()}:${createHash('sha256').update(corpusSourceStamp() ?? String(loadSkillDoc)).digest('hex').slice(0, 12)}`;
    const path = skillsCachePath(cacheDir, skillsRoot);
    const root = resolve(skillsRoot);
    let prev: SkillsCacheFile | null = null;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf-8')) as SkillsCacheFile;
      if (raw && raw.v === SKILLS_FORMAT && raw.fp === fp && raw.root === root && Array.isArray(raw.skills)) prev = raw;
    } catch { /* absent or unreadable: built fresh */ }
    const byFile = new Map((prev?.skills ?? []).map((e) => [e.f, e]));
    let changed = prev === null || prev.dm !== dm;
    const stored: StoredSkill[] = [];
    const out: CorpusDoc[] = [];
    const files = skillFiles(skillsRoot);
    if (prev && files.length !== prev.skills.length) changed = true;
    for (const file of files) {
      const st = statSync(file);
      const old = byFile.get(file);
      if (old && old.m === st.mtimeMs && old.s === st.size) {
        stored.push(old);
        const doc = reviveSkill(old);
        if (doc) out.push(doc);
        continue;
      }
      changed = true;
      const doc = loadSkillDoc(skillsRoot, file);
      stored.push(storeSkill(file, st.mtimeMs, st.size, doc));
      if (doc) out.push(doc);
    }
    if (changed) {
      try {
        mkdirSync(cacheDir, { recursive: true });
        const ignorePath = join(cacheDir, '.gitignore');
        if (!existsSync(ignorePath)) writeFileSync(ignorePath, '*\n');
        const tmp = `${path}.${process.pid}.tmp`;
        const file: SkillsCacheFile = { v: SKILLS_FORMAT, fp, root, dm, skills: stored };
        writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
        renameSync(tmp, path);
      } catch (err) {
        debug('could not write the skills cache', err); // read-only vault, full disk: the list is still right
      }
    }
    return out;
  } catch (err) {
    debug('skills cache failed, reading without it', err);
    return loadSkillDocs(skillsRoot);
  }
}
