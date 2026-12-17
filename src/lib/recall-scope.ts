/**
 * Event-first retrieval (plan hafiza-yeni-yon D5, D17, contract C5). Pure, on data the caller already holds.
 *
 * 1. {@link eventsForTurn}: the turn maps to 0-2 event paths by code. Each event path of the tree is one small
 *    document made of the titles and keys of the records tagged on it; the turn is scored against those
 *    documents with BM25 (the corpus tokenizer, so stems and folding match recall's), and the session's last
 *    guided event (`guide-served` `last`) raises the confidence of a path it agrees with.
 * 2. {@link scopedShortlist}: a confident scope takes its candidates from that subtree, every one above a
 *    relevance floor (no count cap), re-ranked by confidence and recency, plus the turn's few strongest
 *    keyword candidates. No confident scope: the base shortlist exactly, minus superseded and core ids
 *    (the fallback invariant). Superseded records and records the session's core already carried are never
 *    candidates on either path.
 * 3. Lineage (D17): a lineage turn ("why", "neden", "nasıl vardık", "önce ne denedik") or a decision record
 *    gets its chain from the store's fold, newest first, one line per link, each id visited once.
 *
 * Heat (D19) is not read here: ranking uses confidence and recency only.
 */
import { foldAscii } from './fold-ascii.js';
import { MEMORY_TREE, normalizePath, pathCovers } from './memory-paths.js';
import { docMemory, tokenize, type CorpusDoc } from './recall.js';
import { bulletSuperseded, chainOf, type Fold, type LiveRecord } from './records-store.js';

// ─── Event paths of a turn ──────────────────────────────────────────────────

/** What {@link eventsForTurn} reads of one indexed record: its title, key and event paths. */
export interface ScopeRecord {
  id: string;
  title: string;
  key?: string;
  paths: readonly string[];
  /** Records whose status is not active add nothing to a path. */
  status?: string;
}

export interface TurnScope {
  /** 0-2 known event paths, best first. */
  paths: string[];
  /** 0-1: how sure the code is that the turn is about these paths. */
  confidence: number;
}

/** A scope at or above this confidence narrows the candidates; below it the base shortlist stands. */
export const SCOPE_CONFIDENT = 0.5;
/** A second path joins the first when it scores at least this share of the first's score. */
export const SECOND_PATH_RATIO = 0.75;
/** Distinct turn terms a path must match for full coverage (fewer scale the confidence down). */
export const FULL_COVERAGE_TERMS = 3;
/** The confidence the session's last guided event adds to a path it agrees with. */
export const LAST_EVENT_BOOST = 0.25;
/** The confidence of a scope that only the last guided event names (never enough to narrow alone). */
export const LAST_EVENT_ONLY = 0.25;

const NO_SCOPE: TurnScope = Object.freeze({ paths: [], confidence: 0 }) as TurnScope;

/** Every leaf of the event tree, `root/leaf`, in tree order, in its normalized form. */
const LEAVES: readonly string[] = Object.entries(MEMORY_TREE)
  .flatMap(([root, leaves]) => Object.keys(leaves).map((l) => normalizePath(`${root}/${l}`)))
  .filter((p): p is string => p !== null);

interface PathDoc { path: string; tf: Map<string, number>; len: number }
interface PathIndex { docs: PathDoc[]; df: Map<string, number>; avgLen: number }

/** `pathCovers` for two paths already normalized: no re-parse per pair. The index build runs
 *  leaves × records of these, and normalizing each pair again made it most of the turn's cost. */
function coversNormalized(parent: string, child: string): boolean {
  return parent === child || child.startsWith(`${parent}/`);
}

/** Is any of the records' paths on `path` (one covers the other)? Every argument is normalized. */
function onPath(recordPaths: readonly string[], path: string): boolean {
  return recordPaths.some((p) => coversNormalized(p, path) || coversNormalized(path, p));
}

/** One document per leaf that holds at least one active record: its records' titles and keys. */
export function buildPathIndex(index: readonly ScopeRecord[]): PathIndex {
  const docs: PathDoc[] = [];
  const recs = index
    .filter((r) => (r.status === undefined || r.status === 'active') && r.paths.length > 0)
    .map((r) => ({ paths: r.paths.map((p) => normalizePath(p)).filter((p): p is string => p !== null), terms: tokenize(`${r.title} ${(r.key ?? '').replace(/[-:_]+/g, ' ')}`) }))
    .filter((r) => r.paths.length > 0 && r.terms.length > 0);
  for (const leaf of LEAVES) {
    const tf = new Map<string, number>();
    let len = 0;
    for (const r of recs) {
      if (!onPath(r.paths, leaf)) continue;
      for (const t of r.terms) { tf.set(t, (tf.get(t) ?? 0) + 1); len += 1; }
    }
    if (len > 0) docs.push({ path: leaf, tf, len });
  }
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const avgLen = docs.length ? docs.reduce((s, d) => s + d.len, 0) / docs.length : 1;
  return { docs, df, avgLen };
}

function bm25(terms: readonly string[], d: PathDoc, ix: PathIndex): { score: number; matched: Set<string> } {
  const N = ix.docs.length;
  const k1 = 1.2;
  const b = 0.75;
  let score = 0;
  const matched = new Set<string>();
  for (const t of terms) {
    const f = d.tf.get(t);
    if (!f) continue;
    matched.add(t);
    const n = ix.df.get(t) ?? 0;
    const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
    score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / ix.avgLen)));
  }
  return { score, matched };
}

const pathIndexMemo = new WeakMap<readonly ScopeRecord[], PathIndex>();

/**
 * The event paths one turn is about (C5): 0-2 paths, best first, and how sure the code is. Pure and cheap:
 * a few hundred titles in at most 19 small documents. A vault with no tagged record has no path.
 */
export function eventsForTurn(turn: string, lastEvent: string | null | undefined, index: readonly ScopeRecord[]): TurnScope {
  const ix: PathIndex = pathIndexMemo.get(index) ?? buildPathIndex(index);
  pathIndexMemo.set(index, ix);
  const last = lastEvent ? normalizePath(lastEvent) : null;
  const terms = [...new Set(tokenize(turn))];
  const ranked = terms.length === 0 ? [] : ix.docs
    .map((d) => ({ path: d.path, ...bm25(terms, d, ix) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => (b.score - a.score) || (a.path < b.path ? -1 : 1));
  if (ranked.length === 0) {
    return last && ix.docs.some((d) => onPath([last], d.path)) ? { paths: [last], confidence: LAST_EVENT_ONLY } : NO_SCOPE;
  }
  const top = ranked[0]!;
  const chosen = [top];
  if (ranked[1] && ranked[1].score >= SECOND_PATH_RATIO * top.score) chosen.push(ranked[1]);
  const next = ranked[chosen.length]?.score ?? 0;
  const matched = new Set<string>();
  for (const c of chosen) for (const t of c.matched) matched.add(t);
  const margin = (top.score - next) / top.score;
  let confidence = margin * Math.min(1, matched.size / FULL_COVERAGE_TERMS);
  let paths = chosen.map((c) => c.path);
  // Two leaves of one root: the turn is about the root.
  if (paths.length === 2 && paths[0]!.split('/')[0] === paths[1]!.split('/')[0]) paths = [paths[0]!.split('/')[0]!];
  if (last) {
    if (paths.some((p) => pathCovers(p, last) || pathCovers(last, p))) confidence += LAST_EVENT_BOOST;
    else if (paths.length < 2) paths.push(last);
  }
  return { paths, confidence: Math.round(Math.min(1, confidence) * 1000) / 1000 };
}

const scopeIndexMemo = new WeakMap<readonly CorpusDoc[], ScopeRecord[]>();

/** The tagged records of a corpus as {@link ScopeRecord}s (records, soul bullets, rules and tagged files). */
export function scopeIndexOf(corpus: readonly CorpusDoc[]): ScopeRecord[] {
  const hit = scopeIndexMemo.get(corpus);
  if (hit) return hit;
  const out: ScopeRecord[] = [];
  for (const d of corpus) {
    const m = docMemory(d);
    if (!m || m.paths.length === 0) continue;
    out.push({ id: m.id, title: d.title, paths: m.paths });
  }
  scopeIndexMemo.set(corpus, out);
  return out;
}

// ─── Lineage ────────────────────────────────────────────────────────────────

/** A turn that asks how something came to be (D17), in his languages. Matched on ASCII-folded text. */
const LINEAGE_RE = /\b(why|neden|niye|nicin|how did we|what did we try|how come|nasil vardik|nasil geldik|once ne denedik|ne denedik|neden boyle|neden degisti)\b/i;

export function isLineageTurn(turn: string): boolean {
  return LINEAGE_RE.test(foldAscii(turn).toLowerCase());
}

const day = (iso: string | undefined): string => (iso && !Number.isNaN(Date.parse(iso)) ? iso.slice(0, 10) : '');
const firstLine = (t: string): string => t.split('\n', 1)[0]!.replace(/\s+/g, ' ').trim().slice(0, 160);

/**
 * A record's chain as lines, newest first, one line per link (D17): the current value, then each value it
 * replaced and why that one was dropped. Each id once. Empty when the record replaced nothing.
 */
export function chainLines(fold: Fold, id: string): string[] {
  const chain = chainOf(fold, id);
  if (chain.length < 2) return [];
  const lines: string[] = [];
  chain.forEach((r: LiveRecord, i: number) => {
    if (i === 0) {
      lines.push(`now: ${firstLine(r.text)}${day(r.writtenAt) ? ` (since ${day(r.writtenAt)})` : ''}`);
      return;
    }
    const replacedBy = chain[i - 1]!;
    const why = replacedBy.because ?? r.supersededBecause;
    lines.push(`before: ${firstLine(r.text)}${why ? ` (dropped: ${firstLine(why)})` : ''}${day(r.writtenAt) ? ` [${day(r.writtenAt)}]` : ''}`);
  });
  return lines;
}

// ─── The scoped shortlist ───────────────────────────────────────────────────

/** A subtree candidate must score at least this share of the subtree's best keyword score. */
export const SCOPE_FLOOR_RATIO = 0.3;
/** The turn's strongest keyword candidates kept beside a scoped list (they also drive the skip rule). */
export const SCOPE_KEEP_STRONG = 3;
/** Recency half-life of a record's last confirmation, in days. */
export const RECENCY_HALF_LIFE_DAYS = 30;
/** The confidence a doc that is not a live record is ranked at (a record's own start). */
const NEUTRAL_CONFIDENCE = 0.6;

export interface ScopeInput {
  /** The base shortlist (D15): keys in judge order and the strong ones of the skip rule. */
  base: { keys: readonly string[]; strong: readonly string[] };
  /** The keyword channel's raw score per key over the turn (only keys it found). */
  scores: ReadonlyMap<string, number>;
  /** Every corpus doc by key. */
  docs: ReadonlyMap<string, CorpusDoc>;
  scope: TurnScope;
  /** The store's fold, when the vault has one. */
  fold: Fold | null;
  /** Record ids (and `file:<rel>` ids) the session's core already carried. */
  coreIds: ReadonlySet<string>;
  /** The turn asks how something came to be (D17). */
  lineage: boolean;
  now: Date;
}

export interface ScopedList {
  keys: string[];
  strong: string[];
  /** True when the confident scope narrowed the list; false = the fallback (base minus excluded). */
  scoped: boolean;
  /** Chain lines per key (lineage turns and decision records), newest first. */
  chains: Map<string, string[]>;
}

/** The record id of a doc, when it is a record: a live record's, a bullet's, a rule's or a tagged file's. */
function idsOf(doc: CorpusDoc): string[] {
  const rel = doc.relPath.replace(/\\/g, '/');
  const ids = [`file:${rel}`];
  const m = doc.memory?.id;
  if (m) ids.unshift(m);
  return ids;
}

/** A superseded record or bullet (by the fold), or one the session's core already holds: never a candidate. */
export function excludedDoc(doc: CorpusDoc, fold: Fold | null, coreIds: ReadonlySet<string>): boolean {
  const id = doc.memory?.id;
  if (id && fold) {
    const r = fold.records.get(id);
    if (r && r.status === 'superseded') return true;
    if (bulletSuperseded(fold, id, doc.body)) return true;
  }
  if (coreIds.size > 0 && idsOf(doc).some((x) => coreIds.has(x))) return true;
  return false;
}

/** A doc's rank weight from its confidence and its last confirmation's age. */
export function rankWeight(doc: CorpusDoc, now: Date): number {
  const conf = typeof doc.memory?.confidence === 'number' ? doc.memory.confidence : NEUTRAL_CONFIDENCE;
  const at = doc.memory?.lastConfirmedAt ? Date.parse(doc.memory.lastConfirmedAt) : NaN;
  const recency = Number.isNaN(at) ? 0.5 : Math.pow(2, -Math.max(0, now.getTime() - at) / (RECENCY_HALF_LIFE_DAYS * 86_400_000));
  return (0.7 + 0.3 * Math.min(1, Math.max(0, conf))) * (0.8 + 0.2 * recency);
}

function inScope(doc: CorpusDoc, paths: readonly string[]): boolean {
  const m = docMemory(doc);
  if (!m || m.paths.length === 0) return false;
  return m.paths.some((p) => paths.some((q) => pathCovers(q, p) || pathCovers(p, q)));
}

/**
 * The candidates of one turn under its scope (C5). Fallback invariant: with no confident scope (or a scope
 * whose subtree holds nothing above the floor), the keys are the base keys in base order minus superseded
 * and core ids, and nothing else changes.
 */
export function scopedShortlist(i: ScopeInput): ScopedList {
  const keep = (k: string): boolean => {
    const d = i.docs.get(k);
    return !d || !excludedDoc(d, i.fold, i.coreIds);
  };
  const baseKeys = i.base.keys.filter(keep);
  const baseStrong = i.base.strong.filter(keep);
  let keys = baseKeys;
  let strong = baseStrong;
  let scoped = false;

  if (i.scope.paths.length > 0 && i.scope.confidence >= SCOPE_CONFIDENT) {
    const sub: { key: string; score: number }[] = [];
    for (const [k, s] of i.scores) {
      const d = i.docs.get(k);
      if (!d || s <= 0 || !inScope(d, i.scope.paths) || excludedDoc(d, i.fold, i.coreIds)) continue;
      sub.push({ key: k, score: s });
    }
    const best = sub.reduce((m, x) => Math.max(m, x.score), 0);
    const above = sub.filter((x) => x.score >= SCOPE_FLOOR_RATIO * best);
    if (above.length > 0) {
      const ranked = above
        .map((x) => ({ key: x.key, rank: (x.score / best) * rankWeight(i.docs.get(x.key)!, i.now) }))
        .sort((a, b) => (b.rank - a.rank) || (a.key < b.key ? -1 : 1))
        .map((x) => x.key);
      const strongKept = baseStrong.slice(0, SCOPE_KEEP_STRONG);
      keys = [...new Set([...ranked, ...strongKept])];
      strong = [...new Set([...strongKept, ...ranked.slice(0, SCOPE_KEEP_STRONG)])];
      scoped = true;
    }
  }

  const chains = new Map<string, string[]>();
  if (i.fold) {
    for (const k of keys) {
      const d = i.docs.get(k);
      const id = d?.memory?.id;
      if (!d || !id || !i.fold.records.has(id)) continue;
      if (!i.lineage && d.memory?.type !== 'decision') continue;
      const lines = chainLines(i.fold, id);
      if (lines.length > 0) chains.set(k, lines);
    }
  }
  return { keys, strong, scoped, chains };
}
