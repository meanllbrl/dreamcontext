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
import { bm25Search, docKey, queryTermCount, strongRecallHit, type CorpusDoc, type QuestionField } from './recall.js';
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
   * The turn's candidate rule, passed ONLY by the per-message turn callers (the hook in-process, the
   * dashboard's shortlist route, the recall worker). It is the e5 gate (plan anlamca-arama-geri C1, D5):
   * without it (an agent's judged search) or on a cloud tier, the shortlist is the keyword-only one the
   * installed cut built since 30 Nov, with no model loaded.
   */
  turnRule?: TurnRule;
}

/**
 * The turn rules measured offline (plan anlamca-arama-geri D7). e5 never re-orders or replaces the keyword
 * list: it ADDS at most K files no keyword list holds (union of keywords and e5 grew the judge's list from
 * 24 to 45 and cost Tilki 4-5 pts of useful share; capping a fused list lost needed files).
 *   R1 = 5 additions on a gap turn only, R2 = 5 on every turn, R3 = 10 on a gap turn only.
 */
export type TurnRule = 'R1' | 'R2' | 'R3';
export const TURN_RULE_ADD: Readonly<Record<TurnRule, { k: number; gapOnly: boolean }>> = {
  R1: { k: 5, gapOnly: true },
  R2: { k: 5, gapOnly: false },
  R3: { k: 10, gapOnly: true },
};

/**
 * e5 on the per-message turn (plan anlamca-arama-geri D9/D10): on only when the paid measurement on both
 * repos showed it catches more needed files without costing useful share, tokens or time. Off, every
 * `judgeShortlist` path is the installed cut's keyword-only shortlist and no model loads on a turn.
 */
export const HOOK_DENSE_E5: boolean = true;
/** The rule the turn callers pass (the offline replay's winner). */
export const TURN_RULE: TurnRule = 'R1';

/** The keyword hits a gap is read over: the window the model-free gate (`recallGatePasses`) reads, its top 5. */
const GAP_WINDOW = 5;

/** The three raw ranked lists of one turn and whether it is a gap turn (the replay dumps the same). */
export interface TurnLists {
  /** Keyword (BM25) keys over the turn. */
  words: string[];
  /** Keyword keys over the turn + the previous turn. */
  wordsPrev: string[];
  /** e5 keys over the turn (empty when e5 did not run). */
  dense: string[];
  /** No keyword hit in the gate's window is strong, and the turn has at least 2 query terms. */
  gap: boolean;
}

/**
 * The turn's candidate keys under `rule`: the keyword lists exactly as shipped (turn top 25, then turn +
 * previous top 10, in that order), then up to K e5 keys neither list holds and that are not a finished
 * task (36 finished tasks delivered, 0 needed). K is 0 on a non-gap turn under a gap-only rule.
 */
export function turnCandidateKeys(l: TurnLists, rule: TurnRule, isTerminalKey: (key: string) => boolean): string[] {
  const out = [...new Set([...l.words.slice(0, LIST_MAIN), ...l.wordsPrev.slice(0, LIST_PREV)])];
  const { k, gapOnly } = TURN_RULE_ADD[rule];
  const room = gapOnly && !l.gap ? 0 : k;
  if (room === 0) return out;
  const have = new Set(out);
  let added = 0;
  for (const key of l.dense) {
    if (added >= room) break;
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
  /** The passage the judge reads ({@link passageOf}). */
  section: { heading: string; text: string };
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
    docs.push([pair[0], {
      type: d.type as CorpusDoc['type'], path: d.path, relPath: d.relPath, slug: d.slug, title: d.title,
      description: d.description, tags: d.tags, bodyChars: d.bodyChars, section: { heading: sec.heading, text: sec.text },
    }]);
  }
  // A server older than the e5 health guard sends no `e5`: left absent, the hook labels it out of date (D12).
  const e5 = s.e5 === 'ok' || s.e5 === 'broken' || s.e5 === 'off' ? { e5: s.e5 as E5State } : {};
  return { keys: s.keys, strong: s.strong, channel: s.channel, ...e5, docs, ms: typeof s.ms === 'number' ? s.ms : 0 };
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
}

/**
 * The raw lists of one turn. e5 runs (refresh, query embed, ranking, passages) only when the e5 gate holds:
 * a turn caller's `turnRule`, {@link HOOK_DENSE_E5} and the local tier (plan anlamca-arama-geri D5). Every
 * other call is the installed cut's keyword-only search, with no model loaded.
 */
export async function judgeTurnLists(query: string, prev: string | null, corpus: CorpusDoc[], root: string, o: ShortlistOpts = {}): Promise<TurnParts> {
  const byKey = new Map(corpus.map((d) => [docKey(d), d]));
  const ok = (d: CorpusDoc | undefined): d is CorpusDoc => !!d && (o.withPatterns || (!isPattern(d) && !isRuleRecord(d))) && !isRecallNoise(d) && !(o.exclude?.(d) ?? false);
  const q2 = prev && prev.trim() ? `${query}\n${prev}` : null;
  const now = o.now ?? new Date();

  const search = (q: string) => bm25Search(q, corpus, BM25_DEPTH, { now, collapseFamilies: true, snippets: false, ...(o.questions ? { questions: o.questions } : {}) })
    .filter((h) => ok(h.doc));
  const turnHits = search(query);
  const words = turnHits.map((h) => docKey(h.doc));
  const wordsPrev = q2 ? search(q2).map((h) => docKey(h.doc)) : [];
  // A gap: no keyword hit in the gate's window is strong (an empty list is a gap), on a turn of 2+ terms.
  const terms = queryTermCount(query);
  const gap = terms >= 2 && !turnHits.slice(0, GAP_WINDOW).some((h) => strongRecallHit(h, terms));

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
  if (o.turnRule && HOOK_DENSE_E5 && tier === 'local') {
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
  return { lists: { words, wordsPrev, dense, gap }, cloud, cloudPrev, channel, seq, e5, isTerminalKey };
}

/**
 * The candidates of one turn. Free: no network (a cloud tier's query runs on the local nano model), no
 * download, no full index build (an e5 refresh embeds at most {@link HOOK_MAX_INLINE_EMBED} chunks).
 */
export async function judgeShortlist(query: string, prev: string | null, corpus: CorpusDoc[], root: string, o: ShortlistOpts = {}): Promise<Shortlist> {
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
    keys = p.channel === 'e5' && o.turnRule
      ? turnCandidateKeys(p.lists, o.turnRule, p.isTerminalKey)
      : [...new Set([...words.slice(0, LIST_MAIN), ...wordsPrev.slice(0, LIST_PREV)])];
    strong = top([words, wordsPrev]);
  }
  const byKey = new Map(corpus.map((d) => [docKey(d), d]));
  const docs: [string, ShortlistDoc][] = [];
  for (const k of keys) {
    const d = byKey.get(k);
    if (!d) continue;
    docs.push([k, {
      type: d.type, path: d.path, relPath: d.relPath, slug: d.slug, title: d.title,
      description: d.description ?? '', tags: d.tags, bodyChars: d.body.length,
      section: passageOf(d, query, p.seq.get(k) ?? null),
    }]);
  }
  return { keys, strong, channel: p.channel, e5: p.e5, docs, ms: Date.now() - t0 };
}

/** The search text of a turn: his words, then the subject the turn points at (judgedRecall's rule). */
export function judgedSearchOf(query: string, about: string | null | undefined): { search: string; about: string | null } {
  const a = about && about.trim() ? about.trim() : null;
  return { search: a ? (query.trim() ? `${query}\n${a}` : a) : query, about: a };
}

/** The section of `doc` the judge reads: the chunk at `seq` when given, else the query's best word match. */
export function passageOf(doc: CorpusDoc, query: string, seq: number | null): { heading: string; text: string } {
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
  if (wouldSkip && !o.forceJudge) return { ...base, outcome: 'nothing_new', hits: [], shown: [], wouldSkip };

  const byKey = new Map(sl.docs);
  const cands: JudgeCandidate[] = [];
  for (const k of keys) {
    const doc = byKey.get(k);
    if (!doc) continue;
    cands.push({ key: k, relPath: doc.relPath, title: doc.title, description: doc.description, section: doc.section });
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
