/**
 * Per-message recall, the measured "combined setting" (owner, 16 Nov: "Tamam bunu da uygula"):
 *
 *   1. Candidates, free, on this Mac: BM25 + a dense ranking (local e5; the cloud index when the vault
 *      opted into a cloud tier), the union of each one's top 25 over the turn, plus each one's top 10
 *      over the turn and the owner's previous turn.
 *   2. Passage: per candidate, the section the dense search ranks best (e5 first), else the words' best.
 *   3. Judge: ONE Haiku call reads the previous turn, the turn, every candidate with its "needed when"
 *      lines, and writes a reason per pick; must (2) and confident (1) picks are delivered.
 *   4. A judge that fails or passes {@link JUDGE_TIMEOUT_MS} never blocks: the caller falls back.
 *
 * Files already delivered into this session's context are not delivered again, and are not shown to the
 * judge; when the turn's strongest candidates are all files the context already holds or the judge
 * already passed over, the judge is not called at all (owner, 16 Nov: "her birinde tekrar tekrar aynı
 * şey yüklensin istemem").
 *
 * Measured on super/hafiza-uc-ayar (scripts/memory-eval/free-path/settings.ts, list u25p10, e5 passage,
 * confidence prompt, deliver >= 1): 34-35/57 owner must files, 79-81% precision, silent 7-8/9.
 */
import type { RecallTier } from './recall-cloud-config.js';
import { bm25Search, docKey, queryTermCount, strongRecallHit, tokenize, type CorpusDoc, type QuestionField } from './recall.js';
import { blockDate, headingPathAt } from './recall-sections.js';
import { loadStatuses } from './overrides.js';
import { isTerminal, type StatusDef } from './task-status.js';
import type { E5State } from './embeddings/health.js';
import { chunkDoc, type Chunk } from './embeddings/chunker.js';
import { pickBestChunkLexical } from './embeddings/egress-rules.js';
import { embedQuery } from './embeddings/embedder.js';
import { DENSE_EXCLUDED_TYPES, HOOK_MAX_INLINE_EMBED, cloudTierReady, localReady } from './embeddings/hybrid.js';
import { isNanoDownloaded, nanoEmbedQuery } from './embeddings/nano.js';
import { embeddingCacheUsable, refreshEmbeddings, type DenseIndex } from './embeddings/store.js';
import { loadVectorIndex } from './embeddings/vector-store.js';
import {
  DELIVER_MIN, JUDGE_TIMEOUT_MS, decide, pickPrompt, runJudge, searchPrompt,
  type JudgeCandidate, type JudgeDecision, type LateJudgeCall, type PickLevel, type RunJudgeOpts, type WhenLinesOf,
} from './recall-judge.js';
import { eventsForTurn, isLineageTurn, scopeIndexOf, scopedShortlist } from './recall-scope.js';
import { hasRecordsStore, loadFold, type Fold } from './records-store.js';
import { isMemoryV2 } from './memory-version.js';
import * as v1 from './memory-v1/recall-judged.js';

/** The shortlist rule, as measured (u25p10). */
export const LIST_MAIN = 25;
export const LIST_PREV = 10;
/** A channel's top this many over the turn (and over turn + previous) are the "strong" candidates of the skip rule. */
export const STRONG_PER_CHANNEL = 3;
/** The passage the judge reads is cut here (the prompt cuts it again at 500). */
const PASSAGE_CHARS = 600;
/** BM25 depth before the pattern filter (as the eval ranked). */
const BM25_DEPTH = 450;

export type DenseChannel = 'e5' | 'voyage' | 'none';

export interface ShortlistOpts {
  /** The vault's prompt tier: a cloud tier ranks the dense channel from the cloud index when it is ready. */
  tier?: RecallTier;
  home?: string;
  now?: Date;
  /** Leaves a file out of the candidates (the eval's turn-time rule; the hook passes none). */
  exclude?: (doc: CorpusDoc) => boolean;
  /** The keyword channel's question field (doc2query, behind `recall_questions`); absent = off. */
  questions?: QuestionField;
  /**
   * An agent's own search (`memory recall --judge`): patterns are candidates too (the turn's list leaves
   * them to their own block, but an agent that searches is often looking for one).
   */
  withPatterns?: boolean;
  /**
   * A per-message turn: set ONLY by the turn callers (the hook in-process, the dashboard's shortlist route,
   * the recall worker). It is the e5 gate (plan anlamca-arama-geri C1, D5): without it (an agent's judged
   * search) or on a cloud tier, the shortlist is the keyword-only one the installed cut built since 30 Nov,
   * with no model loaded.
   */
  turn?: boolean;
  /**
   * Plan hafiza-yeni-yon C5 (read by the event scope, Lane R): the event path served last in this session
   * (`guide-served` `last`), and the record ids its session-start core already carried (`core-served`).
   */
  lastEvent?: string | null;
  coreIds?: ReadonlySet<string>;
}

/**
 * e5's few additions to a turn's list (plan anlamca-arama-geri D1, D7). e5 never re-orders or replaces the
 * keyword list: union of keywords and e5 grew the judge's list from 24 to 45 and cost the second repo 4-5 pts of useful
 * share, and capping a fused list lost needed files. Replayed offline on both repos (15 Dec), 5 additions on
 * every turn held 2 more needed dreamcontext files and 14 more useful second-repo files than keywords alone, at +5
 * candidates; adding only when keywords found nothing strong changed nothing (1-2 such turns in 80).
 */
export const E5_TURN_ADD = 5;

/**
 * e5 on the per-message turn (plan anlamca-arama-geri D9/D10): on only when the paid measurement on both
 * repos showed it catches more needed files without costing useful share, tokens or time. Off, every
 * `judgeShortlist` path is the installed cut's keyword-only shortlist and no model loads on a turn.
 * Off since the 15 Dec measurement (tmp/olcum/anlamca-arama/RESULTS.md): the second repo caught more right files, but
 * its child and member turns grew past +15 % recall tokens and dreamcontext caught no more needed files.
 */
export const HOOK_DENSE_E5: boolean = false;

/** Test seam: the turn rule's tests run it with the gate on (it ships off). Never read from env. */
let denseE5ForTest: boolean | null = null;
export function setHookDenseE5ForTest(on: boolean | null): void {
  denseE5ForTest = on;
}

/** The three raw ranked lists of one turn. */
export interface TurnLists {
  /** Keyword (BM25) keys over the turn. */
  words: string[];
  /** Keyword keys over the turn + the previous turn. */
  wordsPrev: string[];
  /** e5 keys over the turn (empty when e5 did not run). */
  dense: string[];
}

/**
 * The turn's candidate keys: the keyword lists exactly as shipped (turn top 25, then turn + previous top 10,
 * in that order), then up to {@link E5_TURN_ADD} e5 keys neither list holds and that are not a finished
 * task (36 finished tasks delivered, 0 needed). The keyword channel keeps finished tasks.
 */
export function turnCandidateKeys(l: TurnLists, isTerminalKey: (key: string) => boolean, add: number = E5_TURN_ADD): string[] {
  const out = [...new Set([...l.words.slice(0, LIST_MAIN), ...l.wordsPrev.slice(0, LIST_PREV)])];
  const have = new Set(out);
  let added = 0;
  for (const key of l.dense) {
    if (added >= add) break;
    if (have.has(key) || isTerminalKey(key)) continue;
    out.push(key);
    have.add(key);
    added++;
  }
  return out;
}

/**
 * What the judge and the hook read of one candidate: no body, no tokens. The same object whether the
 * shortlist was built in this process or by the dashboard server (POST /api/recall/prompt `kind: 'shortlist'`),
 * so the judge's prompt and the delivered block cannot tell the two apart.
 */
export interface ShortlistDoc {
  type: CorpusDoc['type'];
  path: string;
  relPath: string;
  slug: string;
  title: string;
  description: string;
  tags: string[];
  /** The body's length in UTF-16 code units (what `body.length` was). */
  bodyChars: number;
  /** The passage the judge reads ({@link passageOf}); a record with a chain reads its chain here. */
  section: { heading: string; text: string };
  /** A live record's confidence (0-1) and last confirmation (C5); absent on files and from an older server. */
  confidence?: number;
  lastConfirmedAt?: string;
  /** A record's chain (D17), newest first, one line per link; absent when it replaced nothing. */
  chain?: string[];
  /**
   * The day the shown passage was written (YYYY-MM-DD): the date of its heading block, else the file's updated date.
   * The judge reads it to keep a newer value over an older one of the same thing. Absent from an older server.
   */
  writtenAt?: string;
}

/** How the turn's candidates were scoped (C5): the event paths, the code's confidence, and whether they narrowed it. */
export interface ShortlistScope {
  paths: string[];
  confidence: number;
  scoped: boolean;
}

export interface Shortlist {
  /**
   * Candidate keys in judge order. A turn: BM25 turn top 25, BM25 prev top 10, then e5's few additions
   * ({@link turnCandidateKeys}). A cloud tier: dense turn top 25, BM25 turn top 25, dense prev top 10,
   * BM25 prev top 10.
   */
  keys: string[];
  /** Strong candidates (each channel's top 3, turn and turn + previous; never an e5 addition). */
  strong: string[];
  channel: DenseChannel;
  /** e5's state on this call (embeddings/health.ts); absent on a shortlist from an older server. */
  e5?: E5State;
  /** Every key's doc and passage, in `keys` order (pairs, so it survives JSON with its order). */
  docs: [string, ShortlistDoc][];
  ms: number;
  /** The event scope of a turn (C5); absent off a turn and from an older server. */
  scope?: ShortlistScope;
  /**
   * A per-message turn with nothing worth a judge: no keyword hit passes the injection gate (a status or greeting
   * turn: "devam et", "ne durumdayız", "selam"), no cloud channel and no record chain. The judge is skipped
   * ({@link judgedRecall}). Absent off a turn and from an older server (the judge then runs, as before).
   */
  weak?: boolean;
}

/** The longest event path and the most core ids a shortlist request may carry (C5). */
export const SCOPE_EVENT_MAX_CHARS = 200;
export const SCOPE_CORE_IDS_MAX = 5_000;

/**
 * A shortlist request's scope fields (C5) as the server and the recall worker read them: a string event path
 * and a list of string ids, each bounded. Anything else reads as absent (an older hook sends neither).
 */
export function scopeArgsFromWire(body: Record<string, unknown>): { lastEvent?: string; coreIds?: Set<string> } {
  const out: { lastEvent?: string; coreIds?: Set<string> } = {};
  if (typeof body.lastEvent === 'string' && body.lastEvent.trim() && body.lastEvent.length <= SCOPE_EVENT_MAX_CHARS) out.lastEvent = body.lastEvent;
  if (Array.isArray(body.coreIds)) {
    const ids = body.coreIds.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 300).slice(0, SCOPE_CORE_IDS_MAX);
    if (ids.length > 0) out.coreIds = new Set(ids);
  }
  return out;
}

const WRITTEN_RE = /^20\d\d-[01]\d-[0-3]\d$/;

/** The day a doc's shown passage was written: its block's date for a section passage, else the file's updated day. */
export function writtenAtOf(doc: CorpusDoc, section: [number, number] | null): string | undefined {
  const d = (section ? blockDate(doc.body, section[0], section[1]) : null) ?? doc.updatedAt?.slice(0, 10) ?? null;
  return d && WRITTEN_RE.test(d) ? d : undefined;
}

/** Parse a shortlist that came over the wire; null when anything is off (the caller then builds its own). */
export function shortlistFromWire(raw: unknown): Shortlist | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (!strs(s.keys) || !strs(s.strong) || !Array.isArray(s.docs)) return null;
  if (s.channel !== 'e5' && s.channel !== 'voyage' && s.channel !== 'none') return null;
  const docs: [string, ShortlistDoc][] = [];
  for (const pair of s.docs) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string') return null;
    const d = pair[1] as Record<string, unknown> | null;
    const sec = d?.section as Record<string, unknown> | undefined;
    if (!d || typeof d.type !== 'string' || typeof d.path !== 'string' || typeof d.relPath !== 'string'
      || typeof d.slug !== 'string' || typeof d.title !== 'string' || typeof d.description !== 'string'
      || !strs(d.tags) || typeof d.bodyChars !== 'number' || !sec || typeof sec.heading !== 'string' || typeof sec.text !== 'string') return null;
    // C5's fields: a server older than them sends none, and a field of the wrong type is read as absent.
    const confidence = typeof d.confidence === 'number' && Number.isFinite(d.confidence) ? { confidence: d.confidence } : {};
    const lastConfirmedAt = typeof d.lastConfirmedAt === 'string' && !Number.isNaN(Date.parse(d.lastConfirmedAt)) ? { lastConfirmedAt: d.lastConfirmedAt } : {};
    const chain = strs(d.chain) && d.chain.length > 0 ? { chain: d.chain } : {};
    const writtenAt = typeof d.writtenAt === 'string' && WRITTEN_RE.test(d.writtenAt) ? { writtenAt: d.writtenAt } : {};
    docs.push([pair[0], {
      type: d.type as CorpusDoc['type'], path: d.path, relPath: d.relPath, slug: d.slug, title: d.title,
      description: d.description, tags: d.tags, bodyChars: d.bodyChars, section: { heading: sec.heading, text: sec.text },
      ...confidence, ...lastConfirmedAt, ...chain, ...writtenAt,
    }]);
  }
  // A server older than the e5 health guard sends no `e5`: left absent, the hook labels it out of date (D12).
  const e5 = s.e5 === 'ok' || s.e5 === 'broken' || s.e5 === 'off' ? { e5: s.e5 as E5State } : {};
  const sc = s.scope as Record<string, unknown> | undefined;
  const scope = sc && typeof sc === 'object' && strs(sc.paths) && typeof sc.confidence === 'number' && typeof sc.scoped === 'boolean'
    ? { scope: { paths: sc.paths, confidence: sc.confidence, scoped: sc.scoped } }
    : {};
  return { keys: s.keys, strong: s.strong, channel: s.channel, ...e5, docs, ms: typeof s.ms === 'number' ? s.ms : 0, ...scope, ...(s.weak === true ? { weak: true } : {}) };
}

/** Best-section similarity per doc over one dense index. */
function denseSims(index: DenseIndex | null, qv: Float32Array | null): Map<string, { sim: number; seq: number }> {
  const best = new Map<string, { sim: number; seq: number }>();
  if (!index || !qv || qv.length !== index.dims) return best;
  for (const c of index.chunks) {
    let dot = 0;
    const v = c.vector;
    for (let i = 0; i < v.length; i++) dot += v[i] * qv[i];
    const cur = best.get(c.docKey);
    if (!cur || dot > cur.sim) best.set(c.docKey, { sim: dot, seq: c.seq });
  }
  return best;
}

/** Patterns arrive through their own block; never a recall candidate. */
export function isPattern(doc: CorpusDoc): boolean {
  return doc.relPath.replace(/\\/g, '/').startsWith('knowledge/patterns/');
}

/**
 * A rule record (memory v5: one corpus doc per rule, `rule#<id>`). Rules arrive through their own blocks
 * (the session start lists every rule in force, a turn its matching ones), so on a turn's list a rule is
 * a copy of what the context already holds: measured after the migration, the owner's personal and person
 * rule files the judge delivered were graded 0 by the blind grader every time (16 of 16). An agent's own
 * search ({@link ShortlistOpts.withPatterns}) still finds them.
 */
export function isRuleRecord(doc: CorpusDoc): boolean {
  return doc.slug.startsWith('rule#');
}

/**
 * Bookkeeping, never a recall candidate: the sleep bookmark file, the changelog and the session digests.
 * On a 774-turn replay they filled the judge's list on most turns (changelog 69 of 78, digests 55 of 57)
 * and were never the file a turn needed. `memory recall` and `memory search` still find them; only the
 * turn's candidate list leaves them out.
 *
 * An automation's run output (`automations/output/<slug>/<date>.md`, `run#…`) is NOT bookkeeping: it is
 * the run's product, the readable report an agenda line or a "what was this?" points at. Left out, the
 * judge saw only the same run's thread log (raw JSON entries, no title) and picked nothing (memory gate,
 * 2 Dec: zero recall on the "4 pending replies since 17 Nov" agenda turn, which 0.41.23 answered from it).
 */
export function isRecallNoise(doc: CorpusDoc): boolean {
  const p = doc.relPath.replace(/\\/g, '/');
  return p === 'state/.sleep.json' || p === 'core/CHANGELOG.json' || doc.type === 'changelog'
    || p.startsWith('state/.session-digests/') || doc.slug.startsWith('digest#');
}

/** What {@link judgeTurnLists} found: the turn's lists, the cloud channel's own lists, passages and e5's state. */
export interface TurnParts {
  lists: TurnLists;
  /** The cloud index's ranking over the turn and over turn + previous (a cloud tier only). */
  cloud: string[];
  cloudPrev: string[];
  channel: DenseChannel;
  /** The best chunk per doc (cloud first, then e5): the passage the judge reads. */
  seq: Map<string, number>;
  e5: E5State;
  /** A finished task (done- or cancelled-kind under the vault's own statuses): never an e5 addition. */
  isTerminalKey: (key: string) => boolean;
  /** The keyword channel's raw score per key over the turn (the event scope's relevance floor reads it). */
  wordScores: Map<string, number>;
  /** Section-level search: the best-matching heading block per key over the turn (a sectioned file's passage). */
  sections: Map<string, [number, number]>;
  /** At least one keyword hit of the turn passes the injection gate ({@link strongRecallHit}). */
  wordStrong: boolean;
}

/**
 * The raw lists of one turn. e5 runs (refresh, query embed, ranking, passages) only when the e5 gate holds:
 * a turn caller's `turn`, {@link HOOK_DENSE_E5} and the local tier (plan anlamca-arama-geri D5). Every
 * other call is the installed cut's keyword-only search, with no model loaded.
 */
export async function judgeTurnLists(query: string, prev: string | null, corpus: CorpusDoc[], root: string, o: ShortlistOpts = {}): Promise<TurnParts> {
  const byKey = new Map(corpus.map((d) => [docKey(d), d]));
  const ok = (d: CorpusDoc | undefined): d is CorpusDoc => !!d && (o.withPatterns || (!isPattern(d) && !isRuleRecord(d))) && !isRecallNoise(d) && !(o.exclude?.(d) ?? false);
  const q2 = prev && prev.trim() ? `${query}\n${prev}` : null;
  const now = o.now ?? new Date();

  const search = (q: string) => bm25Search(q, corpus, BM25_DEPTH, { now, collapseFamilies: true, snippets: false, ...(o.questions ? { questions: o.questions } : {}) })
    .filter((h) => ok(h.doc));
  const wordHits = search(query);
  const words = wordHits.map((h) => docKey(h.doc));
  const wordScores = new Map<string, number>();
  const sections = new Map<string, [number, number]>();
  for (const h of wordHits) {
    const k = docKey(h.doc);
    if (!wordScores.has(k)) wordScores.set(k, h.score);
    if (h.section && !sections.has(k)) sections.set(k, h.section);
  }
  const wordsPrev = q2 ? search(q2).map((h) => docKey(h.doc)) : [];
  const qTerms = queryTermCount(query);
  // A long file is judged by its best block too: its whole-file score is diluted by its length (section-level search).
  const wordStrong = wordHits.some((h) => strongRecallHit({ ...h, score: Math.max(h.score, h.sectionScore ?? 0) }, qTerms));

  const excluded = new Set(DENSE_EXCLUDED_TYPES);
  const ranked = (sims: Map<string, { sim: number; seq: number }>): string[] => [...sims]
    .filter(([k]) => { const d = byKey.get(k); return ok(d) && !excluded.has(d.type); })
    .sort((x, y) => y[1].sim - x[1].sim).map(([k]) => k);
  let channel: DenseChannel = 'none';
  let cloud: string[] = [];
  let cloudPrev: string[] = [];
  let dense: string[] = [];
  const seq = new Map<string, number>();
  const tier = o.tier ?? 'local';

  // The cloud channel, as shipped.
  if (tier !== 'local' && cloudTierReady(tier, root, false, o.home) && isNanoDownloaded(o.home)) {
    const index = loadVectorIndex(root, 'voyage-4');
    const qv = index ? await nanoEmbedQuery(query, { home: o.home }).catch(() => null) : null;
    if (index && qv) {
      const sims = denseSims(index, qv);
      cloud = ranked(sims);
      for (const [k, sim] of sims) seq.set(k, sim.seq);
      if (q2) {
        const qv2 = await nanoEmbedQuery(q2, { home: o.home }).catch(() => null);
        if (qv2) cloudPrev = ranked(denseSims(index, qv2));
      }
      channel = 'voyage';
    }
  }

  // e5, behind its gate. Its state on this call comes from this call's own result.
  let e5: E5State = 'off';
  if (o.turn && (denseE5ForTest ?? HOOK_DENSE_E5) && tier === 'local') {
    if (localReady(root)) {
      const [refreshed, qv] = await Promise.all([
        refreshEmbeddings(root, corpus, undefined, { additive: true, waitForLock: false, maxInlineEmbed: HOOK_MAX_INLINE_EMBED }).catch(() => null),
        embedQuery(query).catch(() => null),
      ]);
      e5 = refreshed && qv ? 'ok' : 'broken';
      if (refreshed && refreshed.index.chunks.length && qv) {
        const sims = denseSims(refreshed.index, qv);
        dense = ranked(sims);
        // The passage: e5's best chunk (measured: as good as voyage's).
        for (const [k, sim] of sims) seq.set(k, sim.seq);
        channel = 'e5';
      }
    } else if (embeddingCacheUsable(root)) {
      // An index and no usable model: the model files are missing or damaged.
      e5 = 'broken';
    }
  }

  let defs: StatusDef[] | null = null;
  const isTerminalKey = (key: string): boolean => {
    const d = byKey.get(key);
    if (!d || d.type !== 'task') return false;
    defs ??= loadStatuses(root);
    return isTerminal(defs, d.status);
  };
  return { lists: { words, wordsPrev, dense }, cloud, cloudPrev, channel, seq, e5, isTerminalKey, wordScores, sections, wordStrong };
}

/**
 * The candidates of one turn. Free: no network (a cloud tier's query runs on the local nano model), no
 * download, no full index build (an e5 refresh embeds at most {@link HOOK_MAX_INLINE_EMBED} chunks).
 */
export async function judgeShortlist(query: string, prev: string | null, corpus: CorpusDoc[], root: string, o: ShortlistOpts = {}): Promise<Shortlist> {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's shortlist (no event scope, no chains, no weak-turn skip).
  if (!isMemoryV2(root)) return await v1.judgeShortlist(query, prev, corpus as unknown as Parameters<typeof v1.judgeShortlist>[2], root, o as unknown as v1.ShortlistOpts) as unknown as Shortlist;
  const t0 = Date.now();
  const p = await judgeTurnLists(query, prev, corpus, root, o);
  const { words, wordsPrev } = p.lists;
  const top = (lists: string[][]): string[] => [...new Set(lists.flatMap((l) => l.slice(0, STRONG_PER_CHANNEL)))];
  let keys: string[];
  let strong: string[];
  if (p.channel === 'voyage') {
    keys = [...new Set([...p.cloud.slice(0, LIST_MAIN), ...words.slice(0, LIST_MAIN), ...p.cloudPrev.slice(0, LIST_PREV), ...wordsPrev.slice(0, LIST_PREV)])];
    strong = top([p.cloud, words, p.cloudPrev, wordsPrev]);
  } else {
    // The keyword lists as shipped, then e5's few additions (never "strong": the skip rule stays the keywords').
    keys = p.channel === 'e5' && o.turn
      ? turnCandidateKeys(p.lists, p.isTerminalKey)
      : [...new Set([...words.slice(0, LIST_MAIN), ...wordsPrev.slice(0, LIST_PREV)])];
    strong = top([words, wordsPrev]);
  }
  const byKey = new Map(corpus.map((d) => [docKey(d), d]));
  // Plan hafiza-yeni-yon C5: a turn's candidates are scoped by its event paths (all three turn callers come
  // through here); with no confident scope they are the list above minus superseded and core ids.
  let chains = new Map<string, string[]>();
  let scope: ShortlistScope | undefined;
  if (o.turn) {
    let fold: Fold | null = null;
    try { fold = hasRecordsStore(root) ? loadFold(root).fold : null; } catch { fold = null; }
    const turnScope = eventsForTurn(query, o.lastEvent ?? null, scopeIndexOf(corpus));
    const s = scopedShortlist({
      base: { keys, strong }, scores: p.wordScores, docs: byKey, scope: turnScope, fold,
      coreIds: o.coreIds ?? new Set<string>(), lineage: isLineageTurn(query), now: o.now ?? new Date(),
    });
    keys = s.keys;
    strong = s.strong;
    chains = s.chains;
    // Only a turn that found a path says so: a vault with no tagged record sends the base list's exact wire.
    if (turnScope.paths.length > 0) scope = { paths: turnScope.paths, confidence: turnScope.confidence, scoped: s.scoped };
  }
  const docs: [string, ShortlistDoc][] = [];
  for (const k of keys) {
    const d = byKey.get(k);
    if (!d) continue;
    const chain = chains.get(k);
    const m = d.memory;
    const seq = p.seq.get(k) ?? null;
    const sec = seq === null ? p.sections.get(k) ?? null : null;
    const writtenAt = chain ? undefined : writtenAtOf(d, sec);
    docs.push([k, {
      type: d.type, path: d.path, relPath: d.relPath, slug: d.slug, title: d.title,
      description: d.description ?? '', tags: d.tags, bodyChars: d.body.length,
      // A record with a chain is read as its chain (D17): the current value, then what it replaced and why.
      section: chain ? { heading: '', text: chain.join('\n').slice(0, PASSAGE_CHARS) } : passageOf(d, query, seq, sec),
      ...(writtenAt ? { writtenAt } : {}),
      ...(typeof m?.confidence === 'number' ? { confidence: m.confidence } : {}),
      ...(m?.lastConfirmedAt ? { lastConfirmedAt: m.lastConfirmedAt } : {}),
      ...(chain ? { chain } : {}),
    }]);
  }
  // The judge-skip rule (plan hafiza-iyilestirme step 2): measured on 190 real owner turns of 7 days it held on 22
  // (12%), every one a status or greeting turn, each saving the ~5 s judge call; on the bench's 244 memory
  // questions it held on 4: the judge picked nothing on three and one file on the fourth ("devam et düzenlemelere").
  const weak = !!o.turn && p.channel !== 'voyage' && !p.wordStrong && chains.size === 0;
  return { keys, strong, channel: p.channel, e5: p.e5, docs, ms: Date.now() - t0, ...(scope ? { scope } : {}), ...(weak ? { weak } : {}) };
}

/** The search text of a turn: his words, then the subject the turn points at (judgedRecall's rule). */
export function judgedSearchOf(query: string, about: string | null | undefined): { search: string; about: string | null } {
  const a = about && about.trim() ? about.trim() : null;
  return { search: a ? (query.trim() ? `${query}\n${a}` : a) : query, about: a };
}

/**
 * The section of `doc` the judge reads: the dense channel's chunk at `seq` when given, else the heading block the
 * keyword search ranked it by (`section`, section-level search), else the query's best word match.
 */
export function passageOf(doc: CorpusDoc, query: string, seq: number | null, section: [number, number] | null = null): { heading: string; text: string } {
  if (seq === null && section) return sectionPassage(doc, query, section);
  const chunks: Chunk[] = chunkDoc(doc.title, doc.body, doc.description);
  const chunk = (seq !== null ? chunks.find((c) => c.seq === seq) : undefined) ?? pickBestChunkLexical(chunks, query);
  let text = chunk?.text ?? doc.body;
  if (doc.title && text.startsWith(doc.title)) text = text.slice(doc.title.length).replace(/^[\s:—-]+/, '');
  const firstLine = text.split('\n').map((l) => l.trim()).find((l) => l.length > 8) ?? '';
  const at = firstLine ? doc.body.indexOf(firstLine) : -1;
  const path: string[] = [];
  if (at >= 0) {
    for (const line of doc.body.slice(0, at).split('\n')) {
      const m = /^(#{1,6})\s+(.*)$/.exec(line.trim());
      if (!m) continue;
      path.length = Math.min(path.length, m[1].length - 1);
      path[m[1].length - 1] = m[2].trim();
    }
  }
  return { heading: path.filter(Boolean).join(' > '), text: text.replace(/\s+/g, ' ').trim().slice(0, PASSAGE_CHARS) };
}

/**
 * A heading block as the judge's passage: its heading path, then its text; a block longer than the passage starts
 * at the window of lines that holds the most query words (the answer is rarely the block's first line).
 */
export function sectionPassage(doc: CorpusDoc, query: string, section: [number, number]): { heading: string; text: string } {
  const heading = headingPathAt(doc.body, section[0]);
  const lines = doc.body.slice(section[0], section[1]).split('\n');
  if (lines.length && /^#{1,6}\s/.test(lines[0].trim())) lines.shift();
  let from = 0;
  const flat = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (flat.length > PASSAGE_CHARS) {
    const q = new Set(tokenize(query));
    const hitsOf = lines.map((l) => tokenize(l).filter((t) => q.has(t)).length);
    let best = -1;
    for (let i = 0; i < lines.length; i++) {
      let n = 0;
      let chars = 0;
      for (let j = i; j < lines.length && chars < PASSAGE_CHARS; j++) { n += hitsOf[j]; chars += lines[j].length + 1; }
      if (n > best) { best = n; from = i; }
    }
  }
  return { heading, text: lines.slice(from).join(' ').replace(/\s+/g, ' ').trim().slice(0, PASSAGE_CHARS) };
}

/** One delivered file. */
export interface JudgedHit {
  /** The candidate's key (`docKey` of its corpus doc). */
  key: string;
  doc: ShortlistDoc;
  level: PickLevel;
  reason: string;
  section: { heading: string; text: string };
}

export type JudgedOutcome = JudgeDecision['outcome'] | 'nothing_new' | 'no_candidates';

export interface JudgedRecall {
  outcome: JudgedOutcome;
  /** Delivered files: must first, then confident, each in shortlist order. Already-delivered files never appear. */
  hits: JudgedHit[];
  /** The keys the judge was shown (empty when it was not called). */
  shown: string[];
  channel: DenseChannel;
  /** e5's state on this search (the shortlist's; absent = an older server built it). */
  e5?: E5State;
  /** The skip rule held (with `forceJudge` the judge ran anyway). */
  wouldSkip: boolean;
  usd: number;
  searchMs: number;
  judgeMs: number;
  cause?: string;
  /**
   * `judge_late`: the judge still running past the hand-off, and the candidates it was shown, in its
   * prompt's order (its `c<i>` ids name them), so a later hook can read its answer (recall-late.ts).
   */
  late?: { call: LateJudgeCall; cands: [string, ShortlistDoc][] };
}

export interface JudgedRecallOpts extends ShortlistOpts {
  /** Files this session's context already holds (delivered since the last reset). */
  inContext?: ReadonlySet<string>;
  /** Files the judge was already shown in this context and did not pick. */
  passedOver?: ReadonlySet<string>;
  /** The candidates' "needed when" lines. */
  whenLines?: WhenLinesOf;
  /** Epoch ms the judge must finish by; default now + {@link JUDGE_TIMEOUT_MS}. */
  deadlineAt?: number;
  /**
   * Stop waiting for the judge this long after it starts and leave it running to its deadline, its answer
   * written to files in `dir` (POSIX; the outcome is then `judge_late`). Unset: wait to the deadline.
   */
  handOff?: { afterMs: number; dir: string };
  /** The judge runner (tests; the Codex judge). */
  judge?: RunJudgeOpts & { run?: typeof runJudge };
  /** Run the judge even when the skip rule holds (the eval measures what a skip would lose). */
  forceJudge?: boolean;
  /** What the turn points at (team-roster.ts `recallTurn`): searched with the turn, shown to the judge as `<about>`. */
  about?: string | null;
  /** The shortlist of this search, already built (by the dashboard server): `corpus` is then not read. */
  shortlist?: Shortlist;
  /** The query is an agent's own search, judged with {@link searchPrompt} (no previous turn, no subject). */
  search?: boolean;
  /** Lowest pick level returned in `hits`; default {@link DELIVER_MIN} (an agent search also lists the 0.5 picks). */
  deliverMin?: PickLevel;
}

/**
 * The skip rule: every strong candidate is already in this context or was already passed over by the
 * judge in it, so the judge would see nothing new where it matters. A turn with no strong candidate at
 * all is not a skip (it has no candidates either, and is reported as such).
 */
export function nothingNew(strong: readonly string[], inContext: ReadonlySet<string>, passedOver: ReadonlySet<string>): boolean {
  return strong.length > 0 && strong.every((k) => inContext.has(k) || passedOver.has(k));
}

/** Judge one turn. Never throws: a failed judge comes back as its outcome with no hits. */
export async function judgedRecall(query: string, prev: string | null, corpus: CorpusDoc[], root: string, o: JudgedRecallOpts = {}): Promise<JudgedRecall> {
  if (!isMemoryV2(root)) return await v1.judgedRecall(query, prev, corpus as unknown as Parameters<typeof v1.judgedRecall>[2], root, o as unknown as v1.JudgedRecallOpts) as unknown as JudgedRecall;
  const inContext = o.inContext ?? new Set<string>();
  const passedOver = o.passedOver ?? new Set<string>();
  // The local search runs on his words, then the subject the turn points at; the judge reads them apart.
  const { search, about } = judgedSearchOf(query, o.about);
  // A shortlist the dashboard server built for this very search (the hook's warm path), else our own.
  const sl = o.shortlist ?? await judgeShortlist(search, prev, corpus, root, o);
  const base = { channel: sl.channel, ...(sl.e5 ? { e5: sl.e5 } : {}), usd: 0, searchMs: sl.ms, judgeMs: 0 };
  const wouldSkip = nothingNew(sl.strong, inContext, passedOver);
  const keys = sl.keys.filter((k) => !inContext.has(k));
  if (keys.length === 0) return { ...base, outcome: sl.keys.length ? 'nothing_new' : 'no_candidates', hits: [], shown: [], wouldSkip: sl.keys.length > 0 };
  // A turn no keyword hit answers (a status or greeting turn): nothing to judge, no model call.
  if (sl.weak && !o.search && !o.forceJudge) return { ...base, outcome: 'no_candidates', hits: [], shown: [], wouldSkip: false, cause: 'weak_turn' };
  if (wouldSkip && !o.forceJudge) return { ...base, outcome: 'nothing_new', hits: [], shown: [], wouldSkip };

  const byKey = new Map(sl.docs);
  const cands: JudgeCandidate[] = [];
  for (const k of keys) {
    const doc = byKey.get(k);
    if (!doc) continue;
    cands.push({
      key: k, relPath: doc.relPath, title: doc.title, description: doc.description, section: doc.section,
      ...(typeof doc.confidence === 'number' ? { confidence: doc.confidence } : {}),
      ...(doc.lastConfirmedAt ? { lastConfirmedAt: doc.lastConfirmedAt } : {}),
      ...(doc.writtenAt ? { writtenAt: doc.writtenAt } : {}),
    });
  }
  const prompt = o.search
    ? searchPrompt(query, cands, o.whenLines ?? (() => null))
    : pickPrompt({ text: query, prev, about }, cands, o.whenLines ?? (() => null));
  const startedAt = Date.now();
  const d = await decide(prompt, cands, o.deadlineAt ?? startedAt + JUDGE_TIMEOUT_MS, {
    ...(o.judge ?? {}),
    ...(o.handOff ? { handOff: { at: startedAt + o.handOff.afterMs, dir: o.handOff.dir } } : {}),
  });
  const order = new Map(cands.map((c, i) => [c.key, i]));
  const hits: JudgedHit[] = Object.entries(d.picks)
    .filter(([, v]) => v >= (o.deliverMin ?? DELIVER_MIN))
    .sort((a, b) => (b[1] - a[1]) || (order.get(a[0])! - order.get(b[0])!))
    .map(([k, level]) => {
      const c = cands[order.get(k)!]!;
      return { key: k, doc: byKey.get(k)!, level, reason: d.reasons[k] ?? '', section: c.section };
    });
  const late = d.outcome === 'judge_late' && d.late
    ? { call: d.late, cands: cands.map((c): [string, ShortlistDoc] => [c.key, byKey.get(c.key)!]) }
    : null;
  return {
    ...base, outcome: d.outcome, hits, shown: cands.map((c) => c.key), wouldSkip, usd: d.usd, judgeMs: d.ms,
    ...(d.cause ? { cause: d.cause } : {}), ...(late ? { late } : {}),
  };
}
