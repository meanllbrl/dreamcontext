import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename, dirname, relative } from 'node:path';
import { homedir } from 'node:os';
import { appArgs, macAppTools, toolDocId } from './apps/tools.js';
import { relPosix } from './paths.js';
import fg from './glob.js';
import { frontmatterList, readFrontmatter } from './frontmatter.js';
import { splitPaths } from './memory-paths.js';
import { hasRecordsStore, loadFold, RECORDS_REL } from './records-store.js';
import { isMemorySeverity, type MemoryRecord, type MemoryScope, type MemorySeverity, type MemoryType } from './memory-record.js';
import {
  alertWhoOf, corpusGate, frontmatterHasTaggedRecord, isGeneratedViewRel, liveIndexRecords, soulBulletRecords, soulOrMemoryBulletTexts, storeHasTaggedRecord, SOUL_REL,
} from './memory-index.js';
import { readRuleRecords } from './memory-rules-channel.js';
import { AGENT_CORE_SKILL } from './catalog.js';
import { readJsonArray } from './json-file.js';
import { expandQueryTerms } from './recall-synonyms.js';
import { foldAscii } from './fold-ascii.js';
import { loadDigestDocs } from './session-digest.js';
import { tagIndexValue } from './taxonomy.js';
import { SECTION_DOC_MIN_TOKENS, SECTION_MAX_TOKENS, SECTION_MIN_TOKENS, blockDate, headingPathAt, headingSpans, pickShownSection, sectionBody, splitAtBlankLines } from './recall-sections.js';
import { featuresDir, featureProductFromRelPath } from './features-path.js';
import {
  isExcalidrawPath,
  extractExcalidrawText,
  diagramFolderDirs,
  isDarkDiagramSibling,
} from './excalidraw-text.js';
import { parseWhiteboard } from './whiteboards/format.js';
import { GUEST_TEXT_KEY, readGuestMarks, whiteboardRecallText } from './whiteboards/recall-text.js';
import { resolveWhiteboardPath, whiteboardsDir } from './whiteboards/store.js';
import { isMemoryV2 } from './memory-version.js';
import * as v1 from './memory-v1/recall.js';

// 'skill' docs are produced ONLY by loadSkillDocs (called directly by the hook);
// intentionally excluded from buildCorpus defaults so they never pollute the recall corpus.
// 'media' docs (picture records) are built ONLY by media/recall.ts for its own Pictures list.
export type CorpusType = 'knowledge' | 'feature' | 'task' | 'memory' | 'changelog' | 'skill' | 'objective' | 'insight' | 'thesis' | 'automation' | 'agent' | 'whiteboard' | 'core' | 'app' | 'media';

/**
 * Every corpus type `buildCorpus` can produce, in snapshot/report order. The
 * single source of truth for "which channels does recall span" — the CLI's
 * `--types` parser, the HTTP route's filter, `memory list`/`memory status`, and
 * the dedup allow-list all derive from this instead of re-listing the union
 * (each re-listing was a place a new channel got silently dropped: `objective`,
 * `insight` and `thesis` were live in the engine for weeks while
 * `/api/recall` still filtered them out).
 */
export const CORPUS_TYPES: readonly CorpusType[] = [
  'knowledge', 'feature', 'task', 'memory', 'changelog',
  'objective', 'insight', 'thesis', 'automation', 'agent', 'whiteboard', 'core', 'app',
];

/**
 * Derived importance of a doc, 1–3, mirroring the project's own ★/★★/★★★
 * salience convention:
 *
 *   3 = explicitly marked important (pinned knowledge, ★★/★★★ decisions,
 *       high-priority tasks, high-impact objectives, a settled thesis,
 *       an insight wired to a roadmap KR, a salience-3 bookmark)
 *   2 = normal curated content (the default — most knowledge, features, tasks)
 *   1 = low-signal pointers and logs (changelog entries, automation run outputs,
 *       draft/retired theses, low-priority tasks, disabled automations)
 *
 * A FILTER signal only (`--level`/`?level=`), never a ranking input: the
 * score/rankScore decoupling invariant means nothing derived may touch
 * `hit.score`, and level would be a second, undocumented re-ranker if it fed
 * `rankScore`. Filtering happens on the corpus before scoring — exactly like
 * `--types` — so a level-scoped search is an honest search of a smaller corpus.
 */
export type DocLevel = 1 | 2 | 3;

/** The level assigned when a doc carries no explicit importance marker. */
export const DEFAULT_DOC_LEVEL: DocLevel = 2;

export interface CorpusDoc {
  type: CorpusType;
  path: string;          // absolute path on disk
  relPath: string;       // path relative to context root
  slug: string;          // basename without .md
  title: string;         // human-readable
  description: string;   // frontmatter description (if any)
  tags: string[];        // frontmatter tags (if any)
  body: string;          // raw body text
  tokens: string[];      // tokenized body+title+description+tags
  /**
   * Token count. Set (non-enumerable) only on docs revived from the corpus cache,
   * whose `tokens` array is rebuilt lazily — read it through {@link tokenCountOf}.
   */
  tokenCount?: number;
  /**
   * Set (non-enumerable) only on docs revived from the corpus cache: the doc's terms as sorted parallel
   * columns, so BM25 can answer `has / tf / field-tf` without building the three per-doc collections below
   * (they materialise lazily on first access). Read through {@link docHasTerm} / {@link docTermFreq} /
   * {@link docFieldTermFreq}, which fall back to the collections when absent.
   */
  termColumns?: TermColumns;
  tokenSet: Set<string>; // for DF lookup
  termFreq: Map<string, number>;
  // ── B1/B2/B3/B5 ranking metadata (all optional so external CorpusDoc
  //    literals stay valid). Defaults keep behaviour identical to pre-uplift. ──
  product?: string;                       // B1: path-derived — knowledge/products/<name>/… or knowledge/features/<product>/…
  fieldFreq?: Map<string, number>;        // B2: BM25F field-weighted term frequency (for rankScore)
  fieldLen?: number;                      // B2: unweighted union token length (dl for BM25F)
  status?: string;                        // B3: frontmatter status (e.g. completed/in_progress)
  updatedAt?: string;                     // B3: ISO-ish date string (updated/updated_at/date)
  links?: string[];                       // B5: slugs referenced via [[slug]] wikilinks
  identityTokens?: string[];              // stemmed slug+title tokens (exact-identity boost)
  // C2/C3 continuous-capture guard: auto-generated session digests + bookmarks
  // are flagged so the CAPTURE_RANK_PENALTY can down-weight them in rankScore
  // ONLY (never the raw `score` the hook gates on). Default/absent = false =
  // curated knowledge, no penalty.
  capture?: boolean;
  // Federation (issue #25): set from frontmatter `federated: true` on docs that
  // were INGESTED from a peer vault's inbox. Such docs are first-class LOCALLY
  // (still surfaced by single-vault recall, OQ3) but are EXCLUDED from BOTH
  // cross-vault recall serving AND digest computation — so a third vault never
  // sees content that merely passed through this one (transitive-leak guard).
  // Default/absent = false = native local doc.
  federated?: boolean;
  // Frontmatter `cloud: false`: the doc opts out of ANY cloud egress (index, rerank text),
  // whatever tier the vault runs. Read by egress-rules `isCloudEligibleDoc` only; never a
  // ranking input. Default/absent = eligible (subject to the type allow-list).
  cloudOptOut?: boolean;
  // Derived importance 1–3 (see DocLevel). Optional so external CorpusDoc
  // literals stay valid; absent reads as DEFAULT_DOC_LEVEL everywhere.
  level?: DocLevel;
  // Memory v5 (plan decision 4): frontmatter `paths` / `severity` as written, set ONLY when the
  // file carries them (so an untagged vault's docs are unchanged). Never a ranking input.
  memPaths?: string[];
  memSeverity?: string;
  /** Section-level search: a long body's heading blocks, flat [tokStart, tokEnd, charStart, charEnd, ...] with
   *  token offsets into `tokens` (see recall-sections.ts). Absent for a doc that is one unit. Ranking only. */
  sections?: number[];
  /**
   * Set (non-enumerable) only on docs revived from the corpus cache: the token sequence as ids into
   * `termColumns.terms`, decoded once (section-level search reads it without building string tokens).
   */
  tokenIds?: () => Int32Array;
  // Memory v5: the record fields of a doc built from a record (a soul bullet, a rule), set only
  // once the vault holds a tagged record. Never a ranking input. See {@link docMemory}.
  memory?: DocMemory;
}

/** The record fields a corpus doc carries (memory v5, decision 4). */
export interface DocMemory {
  id: string;
  type: MemoryType;
  scope: MemoryScope;
  paths: string[];
  severity: MemorySeverity;
  /** A live record's confidence and last confirmation (plan hafiza-yeni-yon C4/C5); absent elsewhere. */
  confidence?: number;
  lastConfirmedAt?: string;
}

/**
 * A doc's record fields: those of the record it was built from, else (a markdown file) its own
 * frontmatter's known `paths` and `severity`. Null when the doc carries neither.
 */
export function docMemory(doc: CorpusDoc): DocMemory | null {
  if (doc.memory) return doc.memory;
  if (!doc.memPaths && !doc.memSeverity) return null;
  const rel = doc.relPath.replace(/\\/g, '/');
  const type: MemoryType = rel.startsWith('knowledge/patterns/') ? 'pattern' : 'reference';
  const severity: MemorySeverity = isMemorySeverity(doc.memSeverity) ? doc.memSeverity
    : rel.startsWith('knowledge/archive/') ? 'low' : 'normal';
  return { id: `file:${rel}`, type, scope: 'project', paths: splitPaths(doc.memPaths).known, severity };
}

/** A doc's importance level, defaulting when the loader set none. */
export function docLevel(doc: CorpusDoc): DocLevel {
  return doc.level ?? DEFAULT_DOC_LEVEL;
}

// ─── Importance level derivation ────────────────────────────────────────────

/**
 * The project's own salience notation, used in `2.memory.md` decisions, bookmark
 * summaries and knowledge bodies: `★★★` critical, `★★` reusable, `★` noted.
 * Read the HIGHEST marker present, so one ★★★ bullet lifts the whole section.
 */
function starLevel(text: string): DocLevel | undefined {
  if (text.includes('★★★')) return 3;
  if (text.includes('★★')) return 3;
  if (text.includes('★')) return 2;
  return undefined;
}

/**
 * Task priority as a level signal — it can only DEMOTE (`low` → 1), never
 * promote. Measured on this project's own brain: 151 of 340 tasks carry
 * `priority: high`, so mapping high → 3 turned `--level 3` into a high-priority
 * task list (151 of 172 level-3 docs) and buried the 12 pinned/starred knowledge
 * docs the filter exists to surface. Priority is scheduling urgency — "do this
 * next" — not durable importance, and the two are not the same axis. A task that
 * IS durably important still reaches level 3 through a ★★/★★★ marker in its body.
 */
function priorityLevel(value: unknown): DocLevel | undefined {
  if (typeof value !== 'string') return undefined;
  return value.trim().toLowerCase() === 'low' ? 1 : undefined;
}

/**
 * Importance level for a frontmatter-bearing markdown doc, from the markers the
 * brain ALREADY stores — nothing new to maintain, and no guessing: a doc with no
 * marker stays at the default rather than being invented up or down.
 *
 * Per type, highest-confidence signal first:
 *  - any type      `level: 1|2|3` frontmatter — an explicit override always wins
 *  - knowledge     `pinned: true` → 3 (it loads in full every session by choice)
 *  - task          `priority: low` → 1 (priority NEVER promotes — see priorityLevel)
 *  - objective     `impact: 5` → 3, ≤ 1 → 1 (the PO's own RICE impact score)
 *  - thesis        `status`: validated/invalidated → 3 (settled learning is the
 *                  point of the layer), open → 2, draft/retired → 1
 *  - insight       bound to an objective's KR → 3 (it moves the roadmap)
 *  - automation    enabled → 2, disabled → 1
 *  - feature       no marker → default
 *  - whiteboard    no marker → default
 *  - core          no marker → default
 *
 * Level 3 is meant to be RARE — "someone deliberately marked this", not "this
 * type is usually important". Any signal that fires on most docs of its type
 * makes the filter useless, so type-wide promotions are deliberately absent.
 * Then, for every type, a ★ marker in title/description/body can only RAISE the
 * result — a ★★★ note inside an unpinned knowledge file is still a ★★★ note.
 */
function deriveLevel(
  type: CorpusType,
  data: Record<string, unknown>,
  text: string,
): DocLevel {
  const explicit = data.level;
  if (explicit === 1 || explicit === 2 || explicit === 3) return explicit;

  let base: DocLevel | undefined;
  switch (type) {
    case 'knowledge':
      if (data.pinned === true) base = 3;
      break;
    case 'task':
      base = priorityLevel(data.priority);
      break;
    case 'objective': {
      // Top of the PO's 1-5 impact scale only. `>= 4` promoted 4 of this
      // project's 7 objectives — a majority, which is the dilution this scale
      // must avoid.
      const impact = typeof data.impact === 'number' ? data.impact : undefined;
      if (impact !== undefined) base = impact >= 5 ? 3 : impact <= 1 ? 1 : 2;
      break;
    }
    case 'thesis': {
      const status = typeof data.status === 'string' ? data.status.trim().toLowerCase() : '';
      if (status === 'validated' || status === 'invalidated') base = 3;
      else if (status === 'open') base = 2;
      else if (status === 'draft' || status === 'retired') base = 1;
      break;
    }
    case 'insight': {
      const binding = data.binding;
      const bound = !!binding && typeof binding === 'object'
        && typeof (binding as Record<string, unknown>).objective === 'string'
        && ((binding as Record<string, unknown>).objective as string).trim() !== '';
      if (bound) base = 3;
      break;
    }
    case 'automation':
      base = data.enabled === false ? 1 : 2;
      break;
    default:
      break;
  }

  const stars = starLevel(text);
  const resolved = base ?? DEFAULT_DOC_LEVEL;
  // Stars raise, never lower: a disabled automation whose playbook holds a ★★★
  // lesson is still worth surfacing at --level 3.
  return stars !== undefined && stars > resolved ? stars : resolved;
}

/**
 * Shared predicate for the federation serving + digest exclusion. A doc counts
 * as federated iff its frontmatter set `federated: true`. Used by BOTH the
 * cross-vault recall serving path and the digest computation path so the two
 * can never drift (one source of truth for the transitive-leak invariant).
 */
export function isFederated(doc: CorpusDoc): boolean {
  return doc.federated === true;
}

export interface RecallHit {
  doc: CorpusDoc;
  // RAW flat-haystack BM25 score — SAME SCALE as the pre-uplift implementation.
  // The hook gates on this (BM25 fallback `>= 2.0`, skill gate `>= 1.0`); field
  // weighting / recency / synonyms must NEVER touch it. Do not sort by this.
  score: number;
  // DERIVED ranking signal: BM25F (field-weighted) × status × recency, plus
  // synonym + (optional) link contributions. This is what hits are SORTED by.
  // Higher = more relevant. Not threshold-compatible with `score`.
  rankScore: number;
  snippet: string;       // ~3 lines around the best match
  // Share of the query's IDF mass this doc matched (0..1) and how many distinct query terms it
  // matched. Set by bm25Search; absent on a hit built elsewhere (Haiku, an older server), where
  // the injection gate falls back to the raw score alone (see strongRecallHit).
  coverage?: number;
  matched?: number;
  // Other files of the same task folded under this hit by collapseTaskFamilies (assets, archive).
  family?: number;
  // Section-level search: the character span [start, end) of the doc's best-matching heading block, when the doc
  // is split into sections and one of them matched. The snippet and the delivered passage come from it.
  section?: [number, number];
  // That block's raw BM25 (the same scale as `score`, over the block instead of the whole file).
  sectionScore?: number;
}

/** A doc's distinct terms, sorted by UTF-16 code units, with their flat and field-weighted frequencies. */
export interface TermColumns {
  terms: string[];
  tf: number[];
  ff: number[];
}

/** Index of `term` in the sorted `terms` column, or -1. Same ordering as the default `Array#sort`. */
function termIndex(terms: string[], term: string): number {
  let lo = 0;
  let hi = terms.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const t = terms[mid];
    if (t === term) return mid;
    if (t < term) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

/** `doc.tokenSet.has(term)` without materialising the set of a cache-revived doc. */
export function docHasTerm(doc: CorpusDoc, term: string): boolean {
  const cols = doc.termColumns;
  return cols ? termIndex(cols.terms, term) >= 0 : doc.tokenSet.has(term);
}

/** `doc.termFreq.get(term) ?? 0` without materialising the map of a cache-revived doc. */
export function docTermFreq(doc: CorpusDoc, term: string): number {
  const cols = doc.termColumns;
  if (!cols) return doc.termFreq.get(term) ?? 0;
  const i = termIndex(cols.terms, term);
  return i < 0 ? 0 : cols.tf[i];
}

/**
 * Section-level search: how often each query term occurs in each of the doc's sections, flat
 * `[section][term]` (sections × terms). A cache-revived doc answers from its token ids (an Int32Array decoded
 * once and kept with the doc), a freshly built one from its token list. Null for a doc without sections.
 */
export function sectionTermCounts(doc: CorpusDoc, terms: readonly string[]): Int32Array | null {
  const spans = doc.sections;
  if (!spans || spans.length < 8) return null;
  const nSec = spans.length / 4;
  const out = new Int32Array(nSec * terms.length);
  const cols = doc.termColumns;
  const ids = cols && doc.tokenIds ? doc.tokenIds() : null;
  if (ids && cols) {
    const want = new Map<number, number>();
    terms.forEach((t, j) => { const i = termIndex(cols.terms, t); if (i >= 0) want.set(i, j); });
    if (want.size === 0) return out;
    for (let s = 0; s < nSec; s++) {
      const end = Math.min(spans[s * 4 + 1], ids.length);
      for (let k = spans[s * 4]; k < end; k++) {
        const j = want.get(ids[k]);
        if (j !== undefined) out[s * terms.length + j]++;
      }
    }
    return out;
  }
  const want = new Map<string, number>();
  terms.forEach((t, j) => want.set(t, j));
  const toks = doc.tokens;
  for (let s = 0; s < nSec; s++) {
    const end = Math.min(spans[s * 4 + 1], toks.length);
    for (let k = spans[s * 4]; k < end; k++) {
      const j = want.get(toks[k]);
      if (j !== undefined) out[s * terms.length + j]++;
    }
  }
  return out;
}

/** `doc.fieldFreq?.get(term) ?? doc.termFreq.get(term) ?? 0`, likewise without the maps. */
export function docFieldTermFreq(doc: CorpusDoc, term: string): number {
  const cols = doc.termColumns;
  if (!cols) return doc.fieldFreq?.get(term) ?? doc.termFreq.get(term) ?? 0;
  const i = termIndex(cols.terms, term);
  return i < 0 ? 0 : cols.ff[i];
}

/**
 * Stable, UNIQUE identity for a corpus doc: `type/slug` (e.g. `knowledge/haiku-recall-architecture`).
 * A task's side files are the exception: every task's `state/assets/<task>/plan-r1.md` has the slug
 * `plan-r1`, and `state/archive/<slug>.md` shares its card's slug, so `type/slug` named up to 14 files
 * with one key. Every keyed map kept only the last, the dense indexes evicted the rest each build and
 * re-embedded them the next (the "churn" that froze the cloud index, 2026-11-01). They are keyed by
 * their path under `state/` instead: `task/assets/<task>/plan-r1`, `task/archive/<slug>`. A card slug
 * never contains `/`, so neither can collide with a card.
 */
export function docKey(doc: CorpusDoc): string {
  if (doc.type === 'task') {
    const side = /^state\/((?:assets|archive)\/.+?)(?:\.md)?$/.exec(doc.relPath.replace(/\\/g, '/'));
    if (side) return `task/${side[1]}`;
  }
  return `${doc.type}/${doc.slug}`;
}

/** A doc's token count without forcing a cache-revived doc to materialise `tokens`. */
export function tokenCountOf(doc: CorpusDoc): number {
  return doc.tokenCount ?? doc.tokens.length;
}

// ─── Tokenization ──────────────────────────────────────────────────────────

const STOPWORDS = new Set([
  // English
  'the','a','an','is','are','was','were','be','been','being','to','of','in','on',
  'at','for','with','by','from','as','that','this','it','its','and','or','but',
  'if','then','else','so','not','no','yes','do','does','did','have','has','had',
  'will','would','could','should','can','may','might','must','i','you','he','she',
  'we','they','them','their','our','your','my','me','us','him','her',
  // Turkish (light)
  've','veya','ile','bir','bu','şu','o','ne','ki','de','da','mı','mi','mu','mü',
  'için','gibi','ama','ya','ben','sen','biz','siz','onlar',
  // Turkish question/filler words — carry no content signal but inflect freely,
  // so they survive suffix folding as noise terms in natural TR queries
  // ("güvenlik açıkları NELERDİ", "NASIL hesaplanıyor"). Filtering them keeps
  // TR query vectors as clean as their EN equivalents (where "what/how" are
  // already stopwords).
  'nasıl','neden','niye','nedir','neler','nelerdi','nelerdir','hangi','hangisi',
  'nerede','nereye','nereden','şey','şeyi','eden','olan','olarak','bunu','bunun',
  'şunu','onun','yapan','midir','mıdır',
  // Turn fillers (audit MM-5): "tamam devam et lütfen", "ok looks good, continue" scored 9-12 raw
  // on whatever doc said "devam" or "good" and injected recall on content-free turns.
  'tamam','tamamdır','devam','evet','hayır','lütfen','peki','hadi','haydi','et','edelim','olur',
  'olsun','teşekkürler','teşekkür','sağol','sağolun','aynen','öyle','böyle','şöyle','yap','yapalım',
  'başla','başlayalım',
  'ok','okay','yeah','yep','sure','please','thanks','thank','lgtm','go','ahead','continue',
  'looks','good','great','fine','nice','just','let','lets',
].flatMap((w) => [w, foldAscii(w)]));

// ── B4: conservative morphological folding ──────────────────────────────────
// Applied to BOTH index and query (so the base flat-haystack BM25 also benefits
// — this only collapses inflections to a shared stem, it does NOT change the
// MEANING of the hard `.score` thresholds the hook reads; identical text still
// scores identically, we just merge `databases`→`database`-class variants).
//
// Turkish suffix folding (agglutinative): strip up to TWO common case/plural/
// possessive suffixes from long tokens (e.g. `sunucusunda` → `sunucusu` →
// `sunucu`). Kept conservative (len gate > 4, stripped base must stay > 2
// chars, second hop only fires when the first stripped) to protect precision.
// The list is sorted longest-first at module load so `lerinden` wins over `den`.
const TR_SUFFIXES = [
  'lerinden', 'larından', 'lerinde', 'larında', 'lerine', 'larına',
  'leri', 'ları', 'ler', 'lar',
  // locative (+possessive buffer): oturumda / başında / içinde / sunucusunda
  'ında', 'inde', 'unda', 'ünde', 'nda', 'nde', 'de', 'da',
  // ablative: sunucudan / sistemden (+ voiceless variants)
  'den', 'dan', 'ten', 'tan',
  // genitive: projenin / sunucunun
  'nin', 'nın', 'nun', 'nün',
  // 3sg possessive after vowel: sunucusu / kutusu / seviyesi
  'sı', 'si', 'su', 'sü',
  // possessive+locative / +genitive / +accusative compounds: sunucusunda /
  // kutusunun / seviyesini. Listed as compounds because the bare locative
  // ('unda') would otherwise eat into the possessive and strand an orphan 's'.
  'sında', 'sinde', 'sunda', 'sünde',
  'sının', 'sinin', 'sunun', 'sünün',
  'sını', 'sini', 'sunu', 'sünü',
  // accusative after vowel (y buffer): makaleyi / kapıyı. (Bare-n buffer
  // variants 'nı/ni/nu/nü' were tried and removed: they mis-segment
  // consonant-final loanwords — `konsolidasyonu` → `konsolidasyo` — and their
  // only wins are already covered by synonym surface forms.)
  'yi', 'yı', 'yu', 'yü',
  // relative -ki on locative: oturumdaki / eldeki
  'daki', 'deki', 'taki', 'teki',
  // instrumental: hook'la → hookla / sunucuyla
  'yla', 'yle',
].map(foldAscii).filter((v, i, all) => all.indexOf(v) === i).sort((a, b) => b.length - a.length);
// Folded to ascii (step I3), as every token is before it is stemmed: `adımında` and `adiminda` lose the
// same suffix, so a Turkish word typed without its letters finds the doc that has them, and back.

// English suffix strip: only the safest plural/verb inflections, len gate > 4.
// v3 fix: the old `-es` rule made e-final words unfindable from their plural
// (`databases`→`databas` vs `database`→`database` NEVER matched; same for
// releases/release, features/feature). Now: strip `-s` first, then fold a
// trailing `-e` on long tokens, so the whole family merges on one stem
// (`databases`→`database`→`databas` ←`database`). Tech vocabulary is dominated
// by e-final nouns, which is why `-e` folding wins over sibilant `-es` plurals
// (only ≤4-char bases like box/boxes lose, and they never matched before either).
function stemEn(token: string): string {
  if (token.length <= 4) return token;
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 4) return token.slice(0, -2);
  let t = token;
  if (t.endsWith('s') && !t.endsWith('ss') && t.length > 4) t = t.slice(0, -1);
  if (t.endsWith('e') && t.length > 5) t = t.slice(0, -1);
  return t;
}

function stemTrOnce(token: string): string {
  if (token.length <= 4) return token;
  for (const suf of TR_SUFFIXES) {
    if (token.length - suf.length > 2 && token.endsWith(suf)) {
      return token.slice(0, -suf.length);
    }
  }
  return token;
}

function stemTr(token: string): string {
  // Up to two hops: agglutination stacks plural/possessive/case suffixes
  // (`seviye-ler-i`, `sunucu-su-nda`). The second hop only fires when the first
  // actually stripped, so plain English tokens take at most the one (pre-existing)
  // strip and never get double-mangled.
  const once = stemTrOnce(token);
  if (once === token) return token;
  return stemTrOnce(once);
}

/**
 * Fold a single already-lowercased token to its conservative stem. Exported so
 * the synonym expander can stem its surface terms through the SAME pipeline used
 * for the index/query, keeping them aligned.
 */
export function stemToken(token: string): string {
  const f = foldAscii(token);
  const t = stemTr(stemEn(f));
  // If the TR strip exposed a trailing `e`, apply the same final-e fold stemEn
  // applies to uninflected forms — otherwise `seviyeleri` → `seviye` while the
  // doc's `seviye` → `seviy`, splitting the family across index and query.
  if (t !== f && t.endsWith('e') && t.length > 5) return t.slice(0, -1);
  return t;
}

/**
 * The candidate shape of a phone number as people write it: with a country code (`+44 20 7946 0000`,
 * `0044 …`), with a trunk 0 (`020 7946 0000`), or a mobile in its bare grouping (`5xx xxx xx xx`).
 * A candidate is a phone number only when `isPhoneNumber` says so; the tokenizer and the skill check
 * both read this one shape.
 */
const PHONE_SHAPE_RE = /(?<![\w+])(?:(?:\+|00)\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}|0\(?\d{2,4}\)?(?:[\s.-]?\d{2,4}){2,4}|5\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2})(?![\w])/g;
/** Digits a phone number keeps as its one token: the last ten (country code and trunk 0 dropped). */
export const PHONE_TOKEN_DIGITS = 10;
/** The most digits a phone number has (E.164 is 15 with the country code; written ones stop at 14 here). */
const PHONE_MAX_DIGITS = 14;
/** A national mobile written without spaces, trunk 0 included (`05xxxxxxxxx`): a phone number with no group. */
const UNGROUPED_MOBILE_RE = /^05\d{9}$/;

/**
 * A candidate from PHONE_SHAPE_RE is a phone number: 10 to 14 digits, and written in groups unless it
 * starts with `+` or is a national mobile with its trunk 0 (`+905xxxxxxxxx` and `05xxxxxxxxx` are
 * one; a bare `5000000000` or an order id `0012345678901` is not). So `+150 ms`, `+200 users`, a
 * date or a version is never one.
 */
export function isPhoneNumber(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, '').length;
  if (digits < PHONE_TOKEN_DIGITS || digits > PHONE_MAX_DIGITS) return false;
  return candidate.startsWith('+') || /[\s.()-]/.test(candidate) || UNGROUPED_MOBILE_RE.test(candidate);
}

/** The turn holds a phone number (the shape the tokenizer folds into one token). */
export function hasPhoneNumber(text: string): boolean {
  for (const m of text.matchAll(PHONE_SHAPE_RE)) if (isPhoneNumber(m[0])) return true;
  return false;
}

/**
 * Every phone number in a text as ONE token in its digit form (step I3): `+44 20 7946 0000` and
 * `020 7946 0000` are the same `2079460000` on both sides; written apart, its groups matched any
 * number that shared a `0000`. A match with fewer than ten digits is left as it was.
 */
export function phoneTokens(text: string): string {
  return text.replace(PHONE_SHAPE_RE, (m) => (isPhoneNumber(m) ? ` ${m.replace(/\D/g, '').slice(-PHONE_TOKEN_DIGITS)} ` : m));
}

export function tokenize(text: string): string[] {
  // Folded to ascii first (step I3): `Çınar` and `Cinar`, `seçeneği` and `secenegi` are one token.
  return phoneTokens(foldAscii(text))
    .replace(/[^a-z0-9_\-\s]/g, ' ')
    .split(/[\s_\-]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stemToken)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

// ─── Field weighting (B2: BM25F) ─────────────────────────────────────────────
// Title/tags/description are short, high-signal fields → up-weight them. The
// weighted frequencies feed the DERIVED `rankScore` (sorting), NOT the raw
// `.score` field the hook's hard thresholds read.
export const FIELD_WEIGHTS = { title: 3, tags: 2, description: 2, body: 1 } as const;

export interface DocFields {
  slug?: string;
  title: string;
  description: string;
  tags: string[];
  body: string;
}

export interface BuiltFields {
  tokens: string[];                 // flat union tokens (unweighted) — base BM25 `.score` source
  termFreq: Map<string, number>;    // unweighted tf — base BM25 `.score` source (unchanged scale)
  fieldFreq: Map<string, number>;   // B2: field-weighted tf — feeds rankScore (BM25F numerator)
  fieldLen: number;                 // B2: unweighted union token count — dl for BM25F
  links: string[];                  // B5: [[slug]] references parsed from body
  identityTokens: string[];         // stemmed slug+title tokens — exact-identity boost
  /** Section-level search: a long body's heading blocks as flat [tokStart, tokEnd, charStart, charEnd, ...] (token
   *  offsets into `tokens`); empty for a body that is one unit. See recall-sections.ts. */
  sections: number[];
}

const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

function parseLinks(body: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(body)) !== null) {
    const slug = m[1].trim().split('|')[0].split('#')[0].trim();
    if (slug) out.push(slug);
  }
  return out;
}

/**
 * Shared field-building helper used by ALL corpus loaders (DRY).
 *
 * - `tokens` / `termFreq` are the UNWEIGHTED flat union (title+desc+tags+body),
 *   IDENTICAL in shape/scale to the pre-uplift loaders. These drive the raw
 *   BM25 `.score` the hook thresholds against — that scale must NOT change.
 * - `fieldFreq` is the BM25F field-weighted term frequency: each term's count in
 *   a field is multiplied by FIELD_WEIGHTS[field] and summed. This feeds the
 *   DERIVED `rankScore` only.
 * - `fieldLen` is the unweighted union token length — used as the document
 *   length `dl` for BM25F normalisation (documented choice: union length keeps
 *   short high-weight fields from arbitrarily shrinking the effective dl).
 */
export function buildFields(f: DocFields): BuiltFields {
  const titleToks = tokenize(f.title);
  const descToks = tokenize(f.description);
  // Index tags by value only: strip known-facet prefixes (topic:recall→recall)
  // so high-df prefix tokens ('topic', 'domain') don't pollute BM25 DF counts.
  const tagToks = tokenize(f.tags.map(tagIndexValue).join(' '));
  const body = sectionBody(f.body, tokenize);
  const bodyToks = body.tokens;

  const tokens = [...titleToks, ...descToks, ...tagToks, ...bodyToks];
  const prefix = tokens.length - bodyToks.length;
  const sections = body.spans.map((v, i) => (i % 4 < 2 ? v + prefix : v));

  const termFreq = new Map<string, number>();
  for (const t of tokens) termFreq.set(t, (termFreq.get(t) ?? 0) + 1);

  const fieldFreq = new Map<string, number>();
  const addWeighted = (toks: string[], w: number): void => {
    for (const t of toks) fieldFreq.set(t, (fieldFreq.get(t) ?? 0) + w);
  };
  addWeighted(titleToks, FIELD_WEIGHTS.title);
  addWeighted(descToks, FIELD_WEIGHTS.description);
  addWeighted(tagToks, FIELD_WEIGHTS.tags);
  addWeighted(bodyToks, FIELD_WEIGHTS.body);

  // Identity = stemmed tokens from the slug + title (deduped). The slug carries
  // the canonical hyphenated identity (`context-snapshot`); the title often
  // mirrors it. Used by the field-match identity boost in bm25Search.
  const identityTokens = Array.from(
    new Set([...tokenize(f.slug ?? ''), ...titleToks]),
  );

  return {
    tokens,
    termFreq,
    fieldFreq,
    fieldLen: tokens.length,
    links: parseLinks(f.body),
    identityTokens,
    sections,
  };
}

/** Normalise a frontmatter date-ish field to a string, or undefined. */
function readUpdatedAt(data: Record<string, unknown>): string | undefined {
  const v = data.updated_at ?? data.updated ?? data.date;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function readStatus(data: Record<string, unknown>): string | undefined {
  const v = data.status;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** Memory v5 frontmatter fields of a markdown doc, only those the file carries. */
function memFrontmatter(data: Record<string, unknown>): { memPaths?: string[]; memSeverity?: string } {
  const paths = frontmatterList(data, 'paths');
  const severity = typeof data.severity === 'string' && data.severity.trim() ? data.severity.trim() : undefined;
  return { ...(paths ? { memPaths: paths } : {}), ...(severity ? { memSeverity: severity } : {}) };
}

/** Extract `<name>` from a path under `knowledge/products/<name>/…` (B1). */
function productFromRelPath(relPath: string): string | undefined {
  const m = relPath.replace(/\\/g, '/').match(/(?:^|\/)knowledge\/products\/([^/]+)\//);
  return m ? m[1] : undefined;
}

// ─── Corpus Loader ─────────────────────────────────────────────────────────

/**
 * What the corpus cache remembers about one source file (see recall-corpus-cache.ts).
 * `docs` is empty for a file that was read but kept out of the index (a dark diagram
 * sibling); `indexable` records the one frontmatter fact that exclusion depends on.
 */
export interface CorpusSourceEntry {
  indexable: boolean;
  docs: CorpusDoc[];
}

/**
 * Per-source memo the loaders consult so an UNCHANGED file skips its read, frontmatter
 * parse and tokenization. `sig` is {@link fileSignature}; a lookup only hits when it
 * matches what was recorded. Passing no memo (the default) is the plain, uncached build.
 */
export interface CorpusSourceMemo {
  lookup(key: string, sig: string): CorpusSourceEntry | undefined;
  record(key: string, sig: string, entry: CorpusSourceEntry): void;
}

/** Identity of a source file's content for the corpus cache: mtime + size, or null when unreadable. */
export function fileSignature(path: string): string | null {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

/** Memo key for one source file; the doc type is part of it so a path never serves two channels. */
export function sourceKey(type: CorpusType, path: string): string {
  return `${type}\u0000${path}`;
}

function loadMarkdownDocs(
  dir: string,
  type: CorpusType,
  contextRoot: string,
  ignore?: string[],
  memo?: CorpusSourceMemo,
): CorpusDoc[] {
  if (!existsSync(dir)) return [];
  // B1: recurse into nested dirs (e.g. knowledge/products/<name>/…).
  // `ignore` (e.g. ['features/**']) excludes typed subtrees that are loaded as
  // their own corpus type, so they are never double-counted (feature vs knowledge).
  const files = fg.sync('**/*.md', { cwd: dir, absolute: true, ignore });
  // Compute dark-sibling set once for the whole directory scan.
  // Dark siblings: non-board .md files inside a diagram folder that should
  // not enter the BM25 corpus (generator scripts, spec notes, etc.).
  const boardDirs = diagramFolderDirs(files);
  const out: CorpusDoc[] = [];
  for (const file of files) {
    const sig = memo ? fileSignature(file) : null;
    const key = sig !== null ? sourceKey(type, file) : '';
    if (memo && sig !== null) {
      const cached = memo.lookup(key, sig);
      if (cached) {
        // The file is unchanged, but whether it is a dark sibling can still change
        // (a board appearing or vanishing beside it), so that check runs every time.
        if (isDarkDiagramSibling(file, boardDirs, cached.indexable)) continue;
        if (cached.docs.length > 0) {
          out.push(...cached.docs);
          continue;
        }
        // Cached as dark, no longer dark: it has never been built — fall through.
      }
    }
    try {
      const { data, content } = readFrontmatter(file);
      // Exclude dark siblings — tooling beside a board — UNLESS the .md declares
      // itself as knowledge via `name:` frontmatter (a co-located teardown).
      const isIndexableKnowledge =
        typeof data.name === 'string' && data.name.trim() !== '';
      if (isDarkDiagramSibling(file, boardDirs, isIndexableKnowledge)) {
        if (memo && sig !== null) memo.record(key, sig, { indexable: isIndexableKnowledge, docs: [] });
        continue;
      }

      const slug = basename(file, '.md');
      // `claim` is the thesis identity field (theses/<slug>.md have no name/title) —
      // additive fallback so a thesis indexes under its claim text.
      const baseTitle = String(data.name ?? data.title ?? data.claim ?? slug);
      // What an app reported (knowledge/apps/<slug>.md, `source: app:<slug>`) says so in every
      // surface that shows the title: it is the app's lesson, distilled by sleep, not the owner's.
      const title = typeof data.source === 'string' && data.source.startsWith('app:') ? `${baseTitle} (app bildirdi)` : baseTitle;
      const description = String(data.description ?? data.summary ?? '');
      const tags = Array.isArray(data.tags) ? data.tags.map(String) : [];
      // For Excalidraw boards: extract only Text Elements text for the BM25
      // corpus (body). This covers the BM25 scoring path (buildFields tokenizes
      // body) AND transitively the reflection corpus. The raw scene JSON is
      // never tokenized, so JSON-only terms never score.
      // BOTH this path (BM25 corpus) AND knowledge-index.ts (entry.content)
      // apply extraction — neither alone closes all memory surfaces.
      const body = isExcalidrawPath(file)
        ? extractExcalidrawText(content)
        : content.trim();
      const relPath = relPosix(contextRoot, file);
      const fields = buildFields({ slug, title, description, tags, body });
      const built: CorpusDoc = {
        type,
        path: file,
        relPath,
        slug,
        title,
        description,
        tags,
        body,
        tokens: fields.tokens,
        tokenSet: new Set(fields.tokens),
        termFreq: fields.termFreq,
        fieldFreq: fields.fieldFreq,
        fieldLen: fields.fieldLen,
        links: fields.links,
        identityTokens: fields.identityTokens,
        ...(fields.sections.length ? { sections: fields.sections } : {}),
        status: readStatus(data as Record<string, unknown>),
        updatedAt: readUpdatedAt(data as Record<string, unknown>),
        // Product facet is path-derived (single source of truth): a per-product
        // knowledge file (knowledge/products/<name>/…) or a feature nested under
        // knowledge/features/<product>/… . Never read from frontmatter.
        product: productFromRelPath(relPath) ?? featureProductFromRelPath(relPath),
        // Federation: a doc ingested from a peer carries `federated: true`.
        federated: data.federated === true,
        ...(data.cloud === false ? { cloudOptOut: true } : {}),
        level: deriveLevel(type, data as Record<string, unknown>, `${title} ${description} ${body}`),
        // Memory v5: only a file that carries them gains these (an untagged vault's docs are unchanged).
        ...memFrontmatter(data as Record<string, unknown>),
      };
      out.push(built);
      if (memo && sig !== null) memo.record(key, sig, { indexable: isIndexableKnowledge, docs: [built] });
    } catch {
      // skip malformed
    }
  }
  return out;
}

function loadChangelogEntries(contextRoot: string, memo?: CorpusSourceMemo): CorpusDoc[] {
  const path = join(contextRoot, 'core', 'CHANGELOG.json');
  if (!existsSync(path)) return [];
  const sig = memo ? fileSignature(path) : null;
  const key = sourceKey('changelog', path);
  if (memo && sig !== null) {
    const cached = memo.lookup(key, sig);
    if (cached) return cached.docs;
  }
  let entries: Array<Record<string, unknown>> = [];
  try {
    // Via readJsonArray, so a vault whose CHANGELOG.json was scaffolded as
    // `{"entries": [...]}` still indexes. This loader used to drop such a file
    // to zero docs in silence — `memory recall --types changelog` answered "no
    // hits" on a full changelog, with nothing surfaced to say why.
    entries = readJsonArray<Record<string, unknown>>(path);
  } catch {
    return [];
  }
  const out: CorpusDoc[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const date = String(e.date ?? '');
    const type = String(e.type ?? '');
    const scope = String(e.scope ?? '');
    const description = String(e.description ?? '');
    const summary = typeof e.summary === 'string' ? e.summary : '';
    const refs = Array.isArray(e.references) ? e.references.map(String) : [];
    const authors = Array.isArray(e.authors) ? e.authors.map(String) : [];
    if (!description && !summary) continue;
    const slug = `changelog#${date}-${scope || type}-${i}`;
    const title = `${date} [${type}] ${scope}${summary ? ` — ${summary}` : ''}`.trim();
    // description-field carries summary; tags carry type/scope/authors; refs fold
    // into body. Indexing `authors` as a tag (field-weight 2) makes person
    // attribution searchable — recall surfaces an entry by the person's name.
    const tags = [type, scope, ...authors].filter(Boolean);
    // No slug passed: a changelog's `changelog#…` slug + date-prefixed title are
    // synthetic, not a canonical identity — excluding them keeps the identity
    // boost from spuriously lifting changelogs on field-match queries.
    const fields = buildFields({
      title,
      description: summary,
      tags,
      body: [description, refs.join(' ')].join(' ').trim(),
    });
    out.push({
      type: 'changelog',
      path,
      relPath: 'core/CHANGELOG.json',
      slug,
      title,
      description: summary || description.slice(0, 200),
      tags,
      body: description,
      tokens: fields.tokens,
      tokenSet: new Set(fields.tokens),
      termFreq: fields.termFreq,
      fieldFreq: fields.fieldFreq,
      fieldLen: fields.fieldLen,
      links: fields.links,
      identityTokens: [],
      updatedAt: date || undefined,
      // A changelog entry is a one-line POINTER to work whose canonical doc sits
      // elsewhere (same reasoning as CHANGELOG_RANK_FACTOR) — level 1, unless the
      // entry itself is star-marked.
      level: starLevel(`${summary} ${description}`) ?? 1,
    });
  }
  if (memo && sig !== null) memo.record(key, sig, { indexable: false, docs: out });
  return out;
}

function loadMemoryFile(contextRoot: string): CorpusDoc[] {
  const path = join(contextRoot, 'core', '2.memory.md');
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf-8');
  // Split LIFO sections by H2 headings; each becomes its own doc.
  const sections = raw.split(/^##\s+/m).slice(1); // skip preamble
  const out: CorpusDoc[] = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const firstNl = sec.indexOf('\n');
    const heading = (firstNl >= 0 ? sec.slice(0, firstNl) : sec).trim();
    const body = (firstNl >= 0 ? sec.slice(firstNl + 1) : '').trim();
    if (!body) continue;
    const title = heading || `memory entry ${i + 1}`;
    const fields = buildFields({ title, description: '', tags: [], body });
    out.push({
      type: 'memory',
      path,
      relPath: 'core/2.memory.md',
      slug: `memory#${i}`,
      title,
      description: '',
      tags: [],
      body,
      tokens: fields.tokens,
      tokenSet: new Set(fields.tokens),
      termFreq: fields.termFreq,
      fieldFreq: fields.fieldFreq,
      fieldLen: fields.fieldLen,
      links: fields.links,
      identityTokens: fields.identityTokens,
      // `2.memory.md` sections hold the ★/★★/★★★ technical decisions — the
      // highest marker in the section sets its level.
      level: starLevel(`${title} ${body}`) ?? DEFAULT_DOC_LEVEL,
    });
  }
  return out;
}

/**
 * Load `.sleep.json` bookmarks as corpus docs (type `memory`, slug
 * `bookmark#<id>`) so salient moments tagged during a session are recallable
 * BEFORE the next sleep consolidation folds them into knowledge/tasks. Reads the
 * raw JSON directly (no commander dependency) and reuses `buildFields` so the
 * field/termFreq construction matches the other loaders exactly.
 */
export function loadBookmarkDocs(contextRoot: string): CorpusDoc[] {
  const path = join(contextRoot, 'state', '.sleep.json');
  if (!existsSync(path)) return [];
  let bookmarks: Array<Record<string, unknown>> = [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).bookmarks)) {
      bookmarks = (parsed as Record<string, unknown>).bookmarks as Array<Record<string, unknown>>;
    }
  } catch {
    return [];
  }
  const out: CorpusDoc[] = [];
  for (const b of bookmarks) {
    const id = typeof b.id === 'string' ? b.id : '';
    const message = typeof b.message === 'string' ? b.message.trim() : '';
    if (!id || !message) continue;
    const slug = `bookmark#${id}`;
    const title = message.length > 80 ? message.slice(0, 80) : message;
    const tags = typeof b.task_slug === 'string' && b.task_slug ? [b.task_slug] : [];
    const fields = buildFields({ title, description: '', tags, body: message });
    out.push({
      type: 'memory',
      path,
      relPath: 'state/.sleep.json',
      slug,
      title,
      description: '',
      tags,
      body: message,
      tokens: fields.tokens,
      tokenSet: new Set(fields.tokens),
      termFreq: fields.termFreq,
      fieldFreq: fields.fieldFreq,
      fieldLen: fields.fieldLen,
      links: fields.links,
      // Synthetic `bookmark#…` slug is not a canonical identity — exclude from
      // the identity boost (mirrors the changelog loader's choice).
      identityTokens: [],
      updatedAt: typeof b.created_at === 'string' ? b.created_at : undefined,
      // C2/C3: auto/explicit bookmarks are continuous captures → rank-penalised.
      capture: true,
      // A bookmark's `salience` (1 noted / 2 decision / 3 critical) IS the level
      // signal this scale was modelled on — read it straight through.
      level: b.salience === 1 || b.salience === 2 || b.salience === 3
        ? b.salience
        : starLevel(message) ?? DEFAULT_DOC_LEVEL,
    });
  }
  return out;
}

/**
 * Only the N most-recent automation run outputs are indexed per corpus build.
 * Mirrors MAX_INDEXED_DIGESTS (session-digest.ts): a daily automation writes one
 * output file per run forever, so without a cap the corpus grows without bound
 * and old run logs dilute IDF against the curated brain. The newest runs are the
 * ones a session asks about ("what did the digest find yesterday?"); older ones
 * stay on disk and remain readable by path, just not indexed.
 */
export const MAX_INDEXED_AUTOMATION_RUNS = 30;

/**
 * Load automation run outputs (`automations/output/<slug>/<date>.md`) as
 * `automation` corpus docs so "what did the daily digest actually find?" is
 * recallable — the output IS the automation's product, and before this it was
 * write-only: a file the notifier pointed at and nothing ever read back.
 *
 * Flagged `capture: true` (like session digests and auto-bookmarks): a run log is
 * machine-generated, unreviewed output, so on an equal content match the curated
 * manifest or knowledge file must win. Level 1 for the same reason.
 *
 * Newest-first by mtime, capped at MAX_INDEXED_AUTOMATION_RUNS.
 */
function loadAutomationRunDocs(contextRoot: string): CorpusDoc[] {
  const outputRoot = join(contextRoot, 'automations', 'output');
  if (!existsSync(outputRoot)) return [];
  let files: string[];
  try {
    files = fg.sync('*/*.md', { cwd: outputRoot, absolute: true });
  } catch {
    return [];
  }
  // Sort newest-first before the cap so the cap keeps the RECENT runs.
  const dated = files
    .map((file) => {
      try { return { file, mtime: statSync(file).mtimeMs }; } catch { return null; }
    })
    .filter((e): e is { file: string; mtime: number } => e !== null)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, MAX_INDEXED_AUTOMATION_RUNS);

  const out: CorpusDoc[] = [];
  for (const { file, mtime } of dated) {
    try {
      const { data, content } = readFrontmatter(file);
      const body = content.trim();
      if (!body) continue;
      const automationSlug = basename(dirname(file));
      const runId = basename(file, '.md');
      // Synthetic `run#<automation>-<date>` slug, namespaced like `digest#…` so
      // the capture-free eval baselines can recognise and strip it.
      const slug = `run#${automationSlug}-${runId}`;
      const title = String(data.title ?? `${automationSlug} run ${runId}`);
      const fields = buildFields({ title, description: '', tags: [automationSlug], body });
      out.push({
        type: 'automation',
        path: file,
        relPath: relPosix(contextRoot, file),
        slug,
        title,
        description: '',
        tags: [automationSlug],
        body,
        tokens: fields.tokens,
        tokenSet: new Set(fields.tokens),
        termFreq: fields.termFreq,
        fieldFreq: fields.fieldFreq,
        fieldLen: fields.fieldLen,
        links: fields.links,
        // Synthetic slug is not a canonical identity (mirrors changelog/bookmark).
        identityTokens: [],
        updatedAt: readUpdatedAt(data as Record<string, unknown>) ?? new Date(mtime).toISOString(),
        capture: true,
        level: 1,
      });
    } catch {
      // skip malformed
    }
  }
  return out;
}

/**
 * Load whiteboards (`whiteboards/<slug>/<slug>.excalidraw.md`) as `whiteboard`
 * corpus docs. A board is curated brain content — git-tracked, synced, edited
 * by hand — so it gets full standing (no capture penalty, default level).
 *
 * The body is {@link whiteboardRecallText}: text elements PLUS every widget's
 * `customData.dc` words (note markdown, todo items, wiki pages, HTML block
 * text), never the scene JSON. A board that does not parse (Obsidian's
 * compressed-json) falls back to its `## Text Elements` via
 * extractExcalidrawText, so it is still findable by its labels.
 *
 * Board folders are resolved through the store's `resolveWhiteboardPath`:
 * a symlinked folder or file is never followed, and `.trash/` (dot-prefixed,
 * machine-local) never enters the corpus.
 */
function loadWhiteboardDocs(contextRoot: string): CorpusDoc[] {
  let slugs: string[];
  try {
    slugs = readdirSync(whiteboardsDir(contextRoot)).filter((s) => !s.startsWith('.')).sort();
  } catch {
    return [];
  }
  const out: CorpusDoc[] = [];
  for (const slug of slugs) {
    try {
      const { file } = resolveWhiteboardPath(contextRoot, slug);
      const raw = readFileSync(file, 'utf-8');
      const { data, content } = readFrontmatter(file);
      let body: string;
      let refs: string[] = [];
      // Text a live-link guest wrote is left out (wb-paylasim-yetki G10): its mark travels in the
      // board file itself, so every copy of the brain leaves it out too.
      const guestMarks = readGuestMarks(data[GUEST_TEXT_KEY]);
      try {
        ({ body, refs } = whiteboardRecallText(parseWhiteboard(raw).elements, guestMarks));
      } catch {
        // A board that does not parse cannot tell guest text from the owner's: no body then.
        const marked = data[GUEST_TEXT_KEY];
        body = guestMarks.size > 0 || (marked !== undefined && marked !== null && !(Array.isArray(marked) && marked.length === 0))
          ? ''
          : extractExcalidrawText(content);
      }
      const title = String(data.name ?? slug);
      const description = String(data.description ?? '');
      // `excalidraw` is the format marker every board carries, not a topic.
      const tags = Array.isArray(data.tags)
        ? data.tags.map(String).filter((t) => t !== 'excalidraw')
        : [];
      const fields = buildFields({ slug, title, description, tags, body });
      out.push({
        type: 'whiteboard',
        path: file,
        relPath: relPosix(contextRoot, file),
        slug,
        title,
        description,
        tags,
        body,
        tokens: fields.tokens,
        tokenSet: new Set(fields.tokens),
        termFreq: fields.termFreq,
        fieldFreq: fields.fieldFreq,
        fieldLen: fields.fieldLen,
        links: [...new Set([...fields.links, ...refs])],
        identityTokens: fields.identityTokens,
        // Boards carry no date in their frontmatter (byte-deterministic writes).
        updatedAt: statSync(file).mtime.toISOString(),
        federated: data.federated === true,
        ...(data.cloud === false ? { cloudOptOut: true } : {}),
        level: deriveLevel('whiteboard', data as Record<string, unknown>, `${title} ${description} ${body}`),
      });
    } catch {
      // not a board folder, a symlink, or unreadable — skip
    }
  }
  return out;
}

/**
 * Load the top-level installed skills as corpus docs for related-skill recall.
 *
 * Only scans `<pack>/SKILL.md` (the `*\/SKILL.md` glob does NOT recurse into
 * nested sub-skill dirs). Skills with `alwaysApply: true` are excluded — they're
 * already loaded, so surfacing them is noise. Produces `type: 'skill'` docs that
 * are intentionally NOT part of buildCorpus (recall results must stay unchanged).
 */
export function loadSkillDocs(skillsRoot: string): CorpusDoc[] {
  if (!existsSync(skillsRoot)) return [];
  const out: CorpusDoc[] = [];
  for (const file of skillFiles(skillsRoot)) {
    const doc = loadSkillDoc(skillsRoot, file);
    if (doc) out.push(doc);
  }
  return out;
}

/** Every `<dir>/SKILL.md` under a skills folder, absolute (what {@link loadSkillDocs} reads). */
export function skillFiles(skillsRoot: string): string[] {
  return fg.sync('*/SKILL.md', { cwd: skillsRoot, absolute: true });
}

/**
 * One SKILL.md as a corpus doc, or null when it is left out: an always-apply skill (already loaded,
 * surfacing it is noise), the sub-agent core skill (a trimmed copy of the dreamcontext skill the main
 * session already carries) or a malformed file.
 */
export function loadSkillDoc(skillsRoot: string, file: string): CorpusDoc | null {
  try {
    const { data, content } = readFrontmatter(file);
    if (data.alwaysApply === true) return null;
    const slug = (typeof data.name === 'string' && data.name) ? data.name : basename(dirname(file));
    if (slug === AGENT_CORE_SKILL) return null;
    const title = slug;
    const description = (typeof data.description === 'string') ? data.description : '';
    const tags = Array.isArray(data.tags) ? data.tags.map(String) : [];
    const body = content.trim();
    const fields = buildFields({ slug, title, description, tags, body });
    return {
      type: 'skill',
      path: file,
      relPath: relPosix(skillsRoot, file),
      slug,
      title,
      description,
      tags,
      body,
      tokens: fields.tokens,
      tokenSet: new Set(fields.tokens),
      termFreq: fields.termFreq,
      fieldFreq: fields.fieldFreq,
      fieldLen: fields.fieldLen,
      links: fields.links,
      identityTokens: fields.identityTokens,
    };
  } catch {
    return null;
  }
}

/**
 * A project skill the prompt hook NAMES (`→ SKILL: <name>`, hook.ts) scores at least this on its
 * own name, description and tags. The body is left out: a long SKILL.md matched every turn (a
 * 40k-char reel skill scored 11.7 on "kurum paneline yeni bir filtre ekle"); the description is
 * the trigger its author wrote. Measured on one project's skills 2026-11-20: true matches 3.8-8.6, the
 * strongest false one 2.7.
 */
export const SKILL_NAME_MIN_SCORE = 3.5;
/** ...and at least this share of the turn's best such score: what qualifies, never a count. */
export const SKILL_NAME_NEAR_TOP = 0.75;

/**
 * A word names a skill on its own only when at most this many skills carry it (name, description,
 * tags): "video" in one skill is a sign, "ekran" in six is not.
 */
export const SKILL_DISTINCT_MAX_DF = 2;
/** Name words too generic to name a skill on their own ("social-media-manager" is not named by "media"). */
const GENERIC_SKILL_WORDS = new Set(['manager', 'maker', 'generator', 'helper', 'tool', 'tools', 'skill', 'kit', 'setup',
  'standard', 'builder', 'writer', 'runner', 'pipeline', 'flow', 'social', 'media', 'verify', 'check', 'kontrol', 'test',
  'new', 'yeni', 'app', 'web', 'data', 'api', 'hatti', 'hattı']);
/** A skill whose description names phone numbers or messenger contacts, as whole words (never iPhone or headphones). */
const PHONE_SKILL_RE = /\b(?:tele)?phones?\b|\btelefon|\bnumara|\bnumbers?\b|\bwhatsapp/i;
/** A request for a video (any inflection: "video", "videoya", "a reel"). */
const VIDEO_TURN_RE = /\bvideo|\breels?\b/i;
/**
 * A skill that MAKES videos: video or reel in its name, or in its description beside a making word.
 * Each starts a word (`promo-video`, `videomaker`, `tanitim-videosu`); reel is a whole word, so
 * `freelance-invoices` is none.
 */
const VIDEO_SKILL_NAME_RE = /(?:^|[^a-z])(?:video|reels?(?![a-z]))/i;
const VIDEO_SKILL_DESC_RE = /\bvideo|\breels?\b/i;
const MAKING_RE = /produc|üret|render|\bmake|\byap|promo|tanıtım|reklam|\bedit/i;

/** The words a skill's author wrote as its triggers: tags, and the text after "Triggers:" / "Tetikleyici:". */
function triggerTokens(d: CorpusDoc): Set<string> {
  const out = new Set(tokenize(d.tags.map(tagIndexValue).join(' ')));
  const re = /(?:triggers?|tetikleyici(?:ler)?|tetik)\s*:\s*([^\n]*)/gi;
  for (let m = re.exec(d.description); m; m = re.exec(d.description)) for (const t of tokenize(m[1])) out.add(t);
  return out;
}

/**
 * A strong, specific match (774-turn replay, 2026-11-20: about 38 of 101 named skills were noise, a
 * paywall skill on calendar and SQL turns, one common word each): a distinctive word of the turn is in
 * the skill's NAME or its written triggers, or two distinctive words of the turn are in its description.
 * Distinctive: at most {@link SKILL_DISTINCT_MAX_DF} skills carry it.
 */
function specificSkillMatch(q: ReadonlySet<string>, d: CorpusDoc, df: ReadonlyMap<string, number>): boolean {
  const distinct = (t: string): boolean => t.length >= 3 && (df.get(t) ?? 0) <= SKILL_DISTINCT_MAX_DF;
  const named = new Set([...tokenize(d.slug), ...tokenize(basename(dirname(d.path)))]);
  const triggers = triggerTokens(d);
  for (const t of q) {
    if (!distinct(t) || GENERIC_SKILL_WORDS.has(t)) continue;
    if (named.has(t) || triggers.has(t)) return true;
  }
  const desc = new Set(tokenize(d.description));
  let n = 0;
  for (const t of q) if (distinct(t) && desc.has(t) && ++n >= 2) return true;
  return false;
}

/**
 * The project skills a turn's words fall in, by name, strongest first. Three ways in:
 *  - the lexical way: the skill's name, description and tags clear {@link SKILL_NAME_MIN_SCORE}, come
 *    near the best one ({@link SKILL_NAME_NEAR_TOP}) AND match specifically ({@link specificSkillMatch});
 *  - the turn says the skill's own name (a distinctive, non-generic word of it, four letters or more);
 *  - the shape way: a phone number in the turn names a skill whose description names phone numbers or
 *    messenger contacts; a video request names a skill that makes videos.
 * Skills dreamcontext installs (`owned`, by folder name) are left out: the skill list and the gate's
 * review line already carry them; this names the project's own (owner 2026-11-20: a video turn missed
 * the project's reel skill, a bare phone number missed its messenger skill).
 */
export function namedProjectSkills(query: string, docs: readonly CorpusDoc[], owned: ReadonlySet<string>): Array<{ name: string; dir: string }> {
  const isOwned = (d: CorpusDoc): boolean => owned.has(basename(dirname(d.path))) || owned.has(d.slug);
  const own = docs.filter((d) => !isOwned(d));
  if (own.length === 0) return [];
  // Scored over every installed skill (a steadier word weight), then dreamcontext's own are dropped.
  const heads = docs.map((d) => {
    const f = buildFields({ slug: d.slug, title: d.title, description: d.description, tags: d.tags, body: '' });
    return { ...d, body: '', tokens: f.tokens, tokenSet: new Set(f.tokens), termFreq: f.termFreq, fieldFreq: f.fieldFreq, fieldLen: f.fieldLen, links: f.links, identityTokens: f.identityTokens };
  });
  const df = new Map<string, number>();
  for (const h of heads) for (const t of h.tokenSet) df.set(t, (df.get(t) ?? 0) + 1);
  const q = new Set(tokenize(query));
  const picked: CorpusDoc[] = [];
  const hits = bm25Search(query, heads, heads.length).filter((h) => !isOwned(h.doc) && h.score >= SKILL_NAME_MIN_SCORE);
  if (hits.length > 0) {
    const top = Math.max(...hits.map((h) => h.score));
    for (const h of hits.filter((x) => x.score >= top * SKILL_NAME_NEAR_TOP).sort((a, b) => b.score - a.score)) {
      if (specificSkillMatch(q, h.doc, df)) picked.push(h.doc);
    }
  }
  // His turn says the skill's own name (a distinctive, non-generic word of it): named at any score.
  for (const d of own) {
    const named = [...tokenize(d.slug), ...tokenize(basename(dirname(d.path)))];
    if (named.some((t) => t.length >= 4 && q.has(t) && !GENERIC_SKILL_WORDS.has(t) && (df.get(t) ?? 0) <= SKILL_DISTINCT_MAX_DF)) picked.push(d);
  }
  if (hasPhoneNumber(query)) for (const d of own) if (PHONE_SKILL_RE.test(d.description)) picked.push(d);
  if (VIDEO_TURN_RE.test(query)) {
    for (const d of own) {
      if (VIDEO_SKILL_NAME_RE.test(d.slug) || VIDEO_SKILL_NAME_RE.test(basename(dirname(d.path))) || (VIDEO_SKILL_DESC_RE.test(d.description) && MAKING_RE.test(d.description))) picked.push(d);
    }
  }
  const seen = new Set<string>();
  const out: Array<{ name: string; dir: string }> = [];
  for (const d of picked) {
    if (seen.has(d.path)) continue;
    seen.add(d.path);
    out.push({ name: d.slug, dir: basename(dirname(d.path)) });
  }
  return out;
}

/** One doc per tool of every app on this Mac (`app:<slug>/<id>`; a duplicate slug `app:<vault>/<slug>/<id>`), one per catalog app not on this Mac. An app chat sees only its own project's (tools.ts). */
function loadAppDocs(contextRoot: string): CorpusDoc[] {
  try {
    const list = macAppTools(homedir(), contextRoot);
    const out: CorpusDoc[] = [];
    const push = (id: string, title: string, description: string, tags: string[], body: string) => {
      const f = buildFields({ slug: id, title, description, tags, body });
      out.push({
        type: 'app', path: `app:${id}`, relPath: `app:${id}`, slug: id, title, description, tags, body,
        tokens: f.tokens, tokenSet: new Set(f.tokens), termFreq: f.termFreq, fieldFreq: f.fieldFreq, fieldLen: f.fieldLen,
        links: f.links, identityTokens: f.identityTokens, cloudOptOut: true,
      });
    };
    for (const a of list.installed) {
      for (const t of a.tools) {
        push(toolDocId(a, t.id), `${a.name} › ${t.title}${a.project ? ` (project ${a.project})` : ''}`, t.does ?? '', [...(t.topics ?? []), a.slug], `${t.effect === 'read' ? 'Reads' : 'Changes'}: dreamcontext apps do ${appArgs(a)} ${t.id}${t.effect === 'change' ? ' --confirm (after the owner says yes)' : ''}. ${t.output ?? ''}`);
      }
    }
    for (const a of list.notInstalled) {
      push(a.slug, `${a.name} (not installed on this Mac)`, a.does, [a.slug], a.tools.map((t) => t.title).join('. '));
    }
    return out;
  } catch {
    return [];
  }
}

export interface BuildCorpusOptions {
  types?: CorpusType[];
  /**
   * Keep only docs whose derived importance is >= this (see DocLevel). Applied to
   * the corpus BEFORE scoring, exactly like `types` — so a level-scoped query is
   * an honest BM25 search of a smaller corpus, not a re-ranked full one, and the
   * score/rankScore decoupling invariant is untouched.
   *
   * Undefined (the default) = no filter, so every existing caller — including the
   * hook's `score >= 2.0` gate and the eval harness — is byte-identical.
   */
  minLevel?: number;
}

export function buildCorpus(
  contextRoot: string,
  opts: BuildCorpusOptions = {},
): CorpusDoc[] {
  return buildCorpusWith(contextRoot, opts);
}

/**
 * Where session-digest.ts keeps its digests (its own `digestsDir` is private; the corpus
 * cache test writes a digest through `writeDigest` and would catch the two drifting).
 */
const DIGESTS_DIR_PARTS = ['state', '.session-digests'] as const;

/**
 * {@link loadDigestDocs} through the memo. The digests are loaded and capped as a GROUP
 * (newest MAX_INDEXED_DIGESTS of them), so the memo entry is the whole group, keyed by the
 * name + mtime + size of every digest file: any digest added, edited or removed rebuilds it.
 */
function loadDigestDocsMemo(contextRoot: string, memo?: CorpusSourceMemo): CorpusDoc[] {
  const dir = join(contextRoot, ...DIGESTS_DIR_PARTS);
  if (!memo || !existsSync(dir)) return loadDigestDocs(contextRoot);
  const files = fg.sync('*.md', { cwd: dir, absolute: true }).sort();
  const sig = createHash('sha1')
    .update(files.map((file) => `${basename(file)}:${fileSignature(file) ?? 'unreadable'}`).join('\n'))
    .digest('hex');
  const key = sourceKey('task', join(dir, '*.md'));
  const cached = memo.lookup(key, sig);
  if (cached) return cached.docs;
  const docs = loadDigestDocs(contextRoot);
  memo.record(key, sig, { indexable: false, docs });
  return docs;
}

/**
 * {@link buildCorpus} with an optional per-source memo (recall-corpus-cache.ts). The
 * memo only ever stands in for read + parse + tokenize of a file that has not changed;
 * with none this IS buildCorpus, so the cached and uncached corpora share one code path.
 */
export function buildCorpusWith(
  contextRoot: string,
  opts: BuildCorpusOptions,
  memo?: CorpusSourceMemo,
): CorpusDoc[] {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's corpus (no records, no sections); its docs rank through this file's search as they did there.
  if (!isMemoryV2(contextRoot)) {
    return v1.buildCorpusWith(contextRoot, opts as unknown as v1.BuildCorpusOptions, memo as unknown as v1.CorpusSourceMemo | undefined) as unknown as CorpusDoc[];
  }
  const types = new Set(opts.types ?? CORPUS_TYPES);
  const docs: CorpusDoc[] = [];
  if (types.has('knowledge')) {
    // Exclude knowledge/features/** — features are their own corpus type and are
    // loaded below, so a migrated feature is never double-counted as knowledge.
    docs.push(...loadMarkdownDocs(join(contextRoot, 'knowledge'), 'knowledge', contextRoot, ['features/**'], memo));
  }
  if (types.has('feature')) {
    docs.push(...loadMarkdownDocs(featuresDir(contextRoot), 'feature', contextRoot, undefined, memo));
  }
  if (types.has('objective')) {
    // PO-authored roadmap objectives (core/objectives/*.md) — first-class recall
    // docs so "what are we driving toward" surfaces in per-prompt recall too.
    docs.push(...loadMarkdownDocs(join(contextRoot, 'core', 'objectives'), 'objective', contextRoot, undefined, memo));
  }
  if (types.has('insight')) {
    // Lab insight manifests (lab/insights/*.md) — the `## Meaning` prose is
    // first-class recall so "what do we measure / what does <metric> mean"
    // surfaces the curated insight, not raw numbers.
    docs.push(...loadMarkdownDocs(join(contextRoot, 'lab', 'insights'), 'insight', contextRoot, undefined, memo));
  }
  if (types.has('thesis')) {
    // Proactive-learning-layer theses (theses/<slug>.md) — the claim prose is
    // first-class recall so "what are we testing / do we have a thesis about X"
    // surfaces the hypothesis, not just its downstream evidence.
    docs.push(...loadMarkdownDocs(join(contextRoot, 'theses'), 'thesis', contextRoot, undefined, memo));
  }
  if (types.has('task')) {
    // `state/journal/` holds the reverted 0.33.0 task journals. A brain that syncs through
    // git keeps them there after their history is folded onto the cards (task-journal-fold.ts):
    // each is a copy of a card's history, never a task of its own.
    docs.push(...loadMarkdownDocs(join(contextRoot, 'state'), 'task', contextRoot, ['journal/**'], memo));
    // Session digests fold under the task channel (continuous capture, C1/C3).
    docs.push(...loadDigestDocsMemo(contextRoot, memo));
  }
  if (types.has('memory')) {
    docs.push(...loadMemoryFile(contextRoot));
    // Auto/explicit bookmarks fold under the memory channel (C2/C3) so salient
    // moments are recallable before the next sleep consolidation.
    docs.push(...loadBookmarkDocs(contextRoot));
  }
  if (types.has('changelog')) {
    docs.push(...loadChangelogEntries(contextRoot, memo));
  }
  if (types.has('automation')) {
    // Automation manifests are FLAT at `automations/<slug>.md` — the sibling
    // `cache/` (machine-local run state) and `output/` (run products, loaded
    // separately below with a recency cap) are excluded so a manifest is never
    // double-counted and raw JSON cache never enters the corpus.
    docs.push(...loadMarkdownDocs(
      join(contextRoot, 'automations'),
      'automation',
      contextRoot,
      ['cache/**', 'output/**'],
      memo,
    ));
    docs.push(...loadAutomationRunDocs(contextRoot));
  }
  if (types.has('agent')) {
    // Agent files are FLAT at `agents/<slug>.md`. LOCAL ONLY: a body IS the
    // prompt a run executes, so the channel is not in the cloud allow-list
    // (`CLOUD_ELIGIBLE_TYPES`) and the federation paths drop it for peers.
    docs.push(...loadMarkdownDocs(join(contextRoot, 'agents'), 'agent', contextRoot, undefined, memo));
  }
  if (types.has('whiteboard')) {
    docs.push(...loadWhiteboardDocs(contextRoot));
  }
  if (types.has('app')) {
    // The tools of the apps installed on THIS Mac, and the project's apps not installed here
    // (app-araclari §3c). LOCAL ONLY: not in the cloud allow-list, and a peer never reads them.
    docs.push(...loadAppDocs(contextRoot));
  }
  if (types.has('core')) {
    // The rest of core — soul, style guide, tech stack, system flow, any 3-9 —
    // one doc per file. Extended core (3+) reaches the snapshot only as an
    // index line, so before this its content was findable by nothing. Flat
    // files only: `objectives/` is its own channel, and `2.memory.md` is split
    // into LIFO entries by the memory channel.
    docs.push(...loadMarkdownDocs(
      join(contextRoot, 'core'),
      'core',
      contextRoot,
      ['*/**', '2.memory.md'],
      memo,
    ));
  }
  const all = applyMemoryLayer(contextRoot, docs, types);
  if (opts.minLevel !== undefined) {
    const floor = opts.minLevel;
    return all.filter((doc) => docLevel(doc) >= floor);
  }
  return all;
}

// ─── Memory v5: one record per memory, once a record is tagged (decision 4) ──

/**
 * Whether this vault's corpus runs the memory v5 layer: it holds at least one record with a known
 * event path. The docs already built answer for their files; the sidecar and the gated rule stores
 * answer for the rest; a build that skipped the knowledge or core channel reads the frontmatter heads.
 */
function memoryLayerOn(contextRoot: string, docs: readonly CorpusDoc[], types: ReadonlySet<CorpusType>, gate: () => string | null): boolean {
  if (docs.some((d) => d.memPaths && splitPaths(d.memPaths).known.length > 0)) return true;
  // A vault with live records (plan hafiza-yeni-yon C4) runs the layer: its records are docs of their own.
  if (hasRecordsStore(contextRoot) && loadFold(contextRoot).fold.records.size > 0) return true;
  if (storeHasTaggedRecord(contextRoot, { gate: gate() })) return true;
  if (types.has('knowledge') && types.has('core')) return false;
  return frontmatterHasTaggedRecord(contextRoot);
}

function recordDoc(r: MemoryRecord, type: CorpusType, path: string, relPath: string, slug: string, description: string): CorpusDoc {
  const fields = buildFields({ title: r.title, description, tags: [], body: r.text });
  return {
    type, path, relPath, slug,
    title: r.title,
    description,
    tags: [],
    body: r.text,
    tokens: fields.tokens,
    tokenSet: new Set(fields.tokens),
    termFreq: fields.termFreq,
    fieldFreq: fields.fieldFreq,
    fieldLen: fields.fieldLen,
    links: fields.links,
    identityTokens: fields.identityTokens,
    level: starLevel(`${r.title} ${r.text}`) ?? (r.severity === 'critical' ? 3 : DEFAULT_DOC_LEVEL),
    // A person's own rule (or one from this Mac's personal store) never leaves the machine.
    ...(r.scope !== 'project' ? { cloudOptOut: true } : {}),
    memory: {
      id: r.id, type: r.type, scope: r.scope, paths: r.paths, severity: r.severity,
      ...(typeof r.confidence === 'number' ? { confidence: r.confidence } : {}),
      ...(r.lastConfirmedAt ? { lastConfirmedAt: r.lastConfirmedAt } : {}),
    },
  };
}

/** A `2.memory.md` section doc with the bullets a live record superseded taken out (C4); null when nothing is left. */
function withoutSupersededBullets(doc: CorpusDoc, gone: readonly string[]): CorpusDoc | null {
  let body = doc.body;
  for (const t of gone) {
    const first = t.split('\n', 1)[0]!.trim();
    if (!first) continue;
    body = body.split('\n').filter((l) => !l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim().startsWith(first)).join('\n');
  }
  if (body === doc.body) return doc;
  if (!body.trim()) return null;
  const fields = buildFields({ title: doc.title, description: doc.description, tags: doc.tags, body });
  const { sections: _stale, ...rest } = doc;
  return {
    ...rest, body,
    tokens: fields.tokens, tokenSet: new Set(fields.tokens), termFreq: fields.termFreq, fieldFreq: fields.fieldFreq,
    fieldLen: fields.fieldLen, links: fields.links, identityTokens: fields.identityTokens,
    ...(fields.sections.length ? { sections: fields.sections } : {}),
  };
}

/**
 * Decision 4, gated on the first tagged record (zero tagged records: `docs` is returned as it is,
 * so an upgraded vault's recall is byte-identical): the soul is indexed per bullet, the generated
 * rule views leave the corpus, and every active rule of the gated layers that is not `always`
 * (an `always` rule rides session start, never per-message recall) is one doc of its own. No
 * other person's file or store is read (the gate). Never throws: on any failure the docs stay as built.
 */
function applyMemoryLayer(contextRoot: string, docs: CorpusDoc[], types: ReadonlySet<CorpusType>): CorpusDoc[] {
  try {
    let gateValue: string | null | undefined;
    const gate = (): string | null => (gateValue === undefined ? (gateValue = corpusGate(contextRoot)) : gateValue);
    if (!memoryLayerOn(contextRoot, docs, types, gate)) return docs;
    // A soul with no bullet keeps its one file doc (nothing of it is lost).
    const bullets = types.has('core') ? soulBulletRecords(contextRoot, gate()) : [];
    const out = docs.filter((d) => {
      const rel = d.relPath.replace(/\\/g, '/');
      if (isGeneratedViewRel(rel)) return false;
      return !(d.type === 'core' && rel === SOUL_REL && bullets.length > 0);
    });
    const soul = join(contextRoot, SOUL_REL);
    for (const r of bullets) {
      if (r.status !== 'active') continue;
      out.push(recordDoc(r, 'core', soul, SOUL_REL, `0.soul#${r.id}`, r.source.anchor ?? ''));
    }
    // Live records (C4): every live fact, value and decision of this vault is one doc; a superseded
    // one, a check and an alert never are (checks feed sleep, alerts the core).
    if (types.has('knowledge') && hasRecordsStore(contextRoot)) {
      const { fold } = loadFold(contextRoot);
      const recFile = join(contextRoot, RECORDS_REL);
      for (const r of liveIndexRecords(fold, gate(), alertWhoOf(contextRoot))) {
        if (r.status !== 'active' || r.type === 'check') continue;
        out.push(recordDoc(r, 'knowledge', recFile, RECORDS_REL, `record#${r.id}`, ''));
      }
      // A 2.memory.md bullet a record replaced leaves its section's doc (its bullet text, not the section).
      if (fold.supersededBullets.size > 0 && types.has('memory')) {
        const gone = soulOrMemoryBulletTexts(contextRoot, gate(), new Set(fold.supersededBullets.keys()), fold);
        if (gone.length > 0) {
          for (let i = out.length - 1; i >= 0; i--) {
            const d = out[i]!;
            if (d.type !== 'memory' || d.relPath.replace(/\\/g, '/') !== 'core/2.memory.md') continue;
            const next = withoutSupersededBullets(d, gone);
            if (next === null) out.splice(i, 1); else out[i] = next;
          }
        }
      }
    }
    if (types.has('knowledge')) {
      for (const r of readRuleRecords(contextRoot, gate())) {
        // A member's rules reach only that member's sessions (rules-delivery SG5): never shared recall.
        if (r.status !== 'active' || r.always || r.scope === 'member') continue;
        const rel = r.source.file.replace(/\\/g, '/');
        const abs = rel.startsWith('/') || rel.startsWith('~') ? rel : join(contextRoot, rel);
        out.push(recordDoc(r, 'knowledge', abs, rel, `rule#${r.id}`, ''));
      }
    }
    return out;
  } catch {
    return docs;
  }
}

/**
 * The build's hash of the corpus builder's source files (scripts/corpus-source.mjs, stamped by tsup),
 * or null running from src/. The CLI (dist/cli.js) and the recall worker (dist/recall-worker.js) are
 * separate bundles and the bundler renames identifiers per bundle (`text` -> `text4`), so `String(fn)`
 * differed between them and each rebuilt and rewrote the other's corpus cache. The stamp is one
 * literal in every bundle of a build, and any edit to those files changes it.
 */
export function corpusSourceStamp(): string | null {
  const stamp = process.env.DREAMCONTEXT_CORPUS_SOURCE;
  return typeof stamp === 'string' && stamp.length > 0 ? stamp : null;
}

/**
 * Fingerprint of everything that decides what a built CorpusDoc looks like: the
 * tokenizer's tables, the stemmers, the field weights and the source text of the
 * loaders and helpers that assemble a doc. The corpus cache stores it and discards
 * itself on any difference, so changing how docs are built can never leave stale
 * cached docs behind. (Function source text, not a hand-bumped version number — a
 * forgotten bump is the failure this exists to rule out.)
 */
export function corpusBuildFingerprint(): string {
  const parts: string[] = [
    [...STOPWORDS].sort().join(','),
    TR_SUFFIXES.join(','),
    JSON.stringify(FIELD_WEIGHTS),
    PHONE_SHAPE_RE.source,
    UNGROUPED_MOBILE_RE.source,
    `phone digits ${PHONE_TOKEN_DIGITS}-${PHONE_MAX_DIGITS}`,
    `sections ${SECTION_DOC_MIN_TOKENS}/${SECTION_MIN_TOKENS}/${SECTION_MAX_TOKENS}`,
  ];
  const sources: Array<(...args: never[]) => unknown> = [
    stemEn, stemTrOnce, stemTr, stemToken, tokenize, foldAscii, phoneTokens, isPhoneNumber, buildFields, sectionBody, headingSpans, splitAtBlankLines, parseLinks, tagIndexValue,
    starLevel, priorityLevel, deriveLevel, readUpdatedAt, readStatus, productFromRelPath,
    loadMarkdownDocs, loadChangelogEntries, loadDigestDocs, readFrontmatter, featureProductFromRelPath, memFrontmatter, frontmatterList,
    extractExcalidrawText, isDarkDiagramSibling, diagramFolderDirs, isExcalidrawPath,
  ];
  const stamp = corpusSourceStamp();
  if (stamp !== null) parts.push(`source ${stamp}`);
  else for (const fn of sources) parts.push(String(fn));
  return createHash('sha1').update(parts.join('\u0000')).digest('hex');
}

// ─── BM25 Scoring ──────────────────────────────────────────────────────────

const K1 = 1.5;
const B = 0.75;

// ── Rank composition weights (tuned on the eval harness, see eval/BASELINE) ──
// FIELD_WEIGHT_BONUS scales the EXTRA signal BM25F adds over flat BM25 — kept
// modest so the ranking stays anchored to the proven raw ordering (precision).
const FIELD_WEIGHT_BONUS = 0.5;
// IDENTITY_BOOST rewards query-term coverage of a doc's slug/title (restores
// field-match precision: a query that IS the slug should win decisively).
const IDENTITY_BOOST = 1.5;

// ── C2/C3: continuous-capture rank penalty ──────────────────────────────────
// Auto-generated session digests (type `task`, slug `digest#…`) and bookmarks
// (type `memory`, slug `bookmark#…`) are indexed with EQUAL raw-BM25 standing to
// curated knowledge. Measured (tests/unit/recall-capture-stress.test.ts): a flood
// of 200 each degraded recall@3 by ~3.3pts and recall@1 by ~8.3pts vs a
// capture-free corpus — mediocre auto-captures were crowding out real knowledge.
//
// This 0.4× multiplier applies to capture docs in the DERIVED `rankScore` ONLY
// (NEVER the raw `score` the hook thresholds against — the decoupling is sacred).
// Effect: on an equal content match a curated doc beats a capture doc, but a
// capture doc whose match is clearly the strongest/only one still wins (0.4× of a
// big number still tops 1× of a small one — the e2e loop test proves a genuine
// captured decision still surfaces in the top-3). The GUARD PROOF
// (recall-capture-stress.test.ts) verifies that under a worst-case capture flood,
// ZERO gold targets that ranked in the top-3 on the capture-free corpus are
// knocked out of it by a capture. (A weak-match gold doc that already missed the
// top-3 without any captures is not "displaced" — that is a recall limit of the
// query itself, not capture crowding.)
//
// Tuned 0.5 → 0.4 (task capture-guard-q030): at 0.5× a 400-doc flood whose bodies
// are stuffed with the Turkish gold-query vocabulary out-ranked knowledge/positioning
// for q030 ("projenin ürün konumlandırması ve sloganı") — an English doc that scores
// raw-BM25 0 on that query and therefore holds a fragile rank-3 on derived signals
// alone. A displacement sweep showed the guard holds at every p ≤ 0.45; 0.4 sits
// just below that cliff with a ~16% margin so the proof stays green across the IDF
// wobble from buildCorpus reading a live, dogfooded working tree. Lowering the
// penalty is monotonically safe for the guard and for the recall@3 degradation
// bound (it only pushes captures down, toward the capture-free baseline).
export const CAPTURE_RANK_PENALTY = 0.4;

// ── B3: recency + status ranking multipliers ────────────────────────────────
// Down-rank completed/archived docs (still findable, just not top of the pile).
// Tuned to 0.85 (not 0.6): a 0.6 penalty was burying completed tasks that were
// the CLEAR raw-BM25 winner for topical queries (R3 — "recency/status burying
// decisions"). 0.85 still breaks ties toward active work without overriding a
// strong content match.
export const STATUS_PENALTY: Record<string, number> = { completed: 0.85 };

// ── Canonical-first type factor ──────────────────────────────────────────────
// Changelog entries are one-line POINTERS to work; knowledge/feature/task docs
// are the canonical context. Because entries are short, BM25F length
// normalisation systematically over-ranks them: measured on BOTH gold sets
// (train q027/q039, held-out h001/h006/h010/h026), changelog summaries were
// outranking the canonical doc that actually answers the query. This modest
// rankScore-only factor (raw `score` untouched — decoupling invariant) breaks
// near-ties toward the canonical doc while a changelog whose match is clearly
// strongest still surfaces.
export const CHANGELOG_RANK_FACTOR = 0.85;

// ── Boards are labels, not prose ─────────────────────────────────────────────
// A board's indexed text is only the labels drawn on it (extractExcalidrawText /
// whiteboardRecallText), so it is short and dense with the topic's vocabulary —
// BM25F length normalisation over-ranks it exactly as it does a changelog line.
// Measured on the frozen corpus: label-only boards (knowledge/sleep-debt.excalidraw,
// knowledge/memory-uplift-comparison.excalidraw) took top-1 from the canonical feature
// doc on six train queries. Same rankScore-only treatment as CHANGELOG_RANK_FACTOR (raw
// `score` untouched — decoupling invariant), only stronger because a board never IS the
// canonical doc: a board whose labels clearly match best still surfaces, just not over a
// prose doc on a near-tie. Query-side only, so it is not part of corpusBuildFingerprint.
export const BOARD_RANK_FACTOR = 0.6;

/** True for docs whose body is board labels: a whiteboard, or a knowledge `*.excalidraw` board. */
export function isBoardDoc(doc: CorpusDoc): boolean {
  return doc.type === 'whiteboard' || doc.slug.endsWith('.excalidraw');
}

// ── A task's side files rank below its card (audit MM-8) ─────────────────────
// `state/assets/<slug>/**` (plan drafts, briefs, review rounds) and `state/archive/**` are indexed
// as `task` and held 5.8 MB of the 16.2 MB task channel: 25% of injected hits were assets, opened in
// 2 of 40 sessions. Same rankScore-only treatment as a board (raw `score` untouched); an asset whose
// match is clearly the strongest still surfaces. Query-side only, not part of corpusBuildFingerprint.
export const TASK_SIDE_RANK_FACTOR = 0.6;

/** Canonical-first multiplier for the doc's kind (rankScore only): pointers, label-only boards and a task's side files rank below prose. */
function kindRankFactor(doc: CorpusDoc): number {
  if (doc.type === 'changelog') return CHANGELOG_RANK_FACTOR;
  if (isTaskSideFile(doc)) return TASK_SIDE_RANK_FACTOR;
  return isBoardDoc(doc) ? BOARD_RANK_FACTOR : 1;
}

/**
 * Multiply `base` by every query-independent rank prior of a doc, in the SAME left-to-right
 * order the scoring loop always used (status, recency, capture, kind). Floating-point
 * multiplication is not associative, so the order is part of the contract: `bm25Search`
 * scores stay bit-identical to before this helper existed (decoupling invariant, AC-I1).
 */
export function applyDocRankPrior(base: number, doc: CorpusDoc, now: Date): number {
  return base
    * statusMultiplier(doc.status)
    * recencyMultiplier(doc.updatedAt, now)
    * (doc.capture ? CAPTURE_RANK_PENALTY : 1)
    * kindRankFactor(doc);
}

/** The query-independent prior alone: status × recency × capture × kind. rankScore-side only. */
export function docRankPrior(doc: CorpusDoc, now: Date): number {
  return applyDocRankPrior(1, doc, now);
}

/**
 * Recency multiplier in [minMult, 1] from an exponential half-life decay.
 * A doc updated `halfLifeDays` ago scores ~0.875 (midway), older docs floor at
 * `minMult` (0.75) so recency is a tie-breaker, NOT a content override.
 */
export function recencyMultiplier(
  updatedAt: string | undefined,
  now: Date,
  halfLifeDays = 120,
): number {
  // Floor 0.85 (a gentle tie-breaker). A wider [0.75,1] spread let recent docs
  // override strong-but-older content matches on topical queries (R3); 0.85
  // keeps recency as a nudge, not a content override.
  const minMult = 0.85;
  if (!updatedAt) return minMult + (1 - minMult) * 0.5; // unknown date → neutral
  const t = Date.parse(updatedAt);
  if (Number.isNaN(t)) return minMult + (1 - minMult) * 0.5;
  const ageDays = Math.max(0, (now.getTime() - t) / 86_400_000);
  const decay = Math.pow(0.5, ageDays / halfLifeDays); // 1 (fresh) → 0 (ancient)
  return minMult + (1 - minMult) * decay;
}

function statusMultiplier(status: string | undefined): number {
  if (!status) return 1;
  return STATUS_PENALTY[status.toLowerCase()] ?? 1;
}

// ── B5: link-aware 2-hop boost (DEFAULT OFF) ────────────────────────────────
const LINK_DECAY = 0.3; // per-hop boost factor applied to a neighbour's rankScore

/** Map slug → adjacency (1-hop neighbour slugs) from [[slug]] wikilinks. */
export function buildLinkAdjacency(corpus: CorpusDoc[]): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const present = new Set(corpus.map((d) => d.slug));
  for (const d of corpus) {
    const set = adj.get(d.slug) ?? new Set<string>();
    for (const target of d.links ?? []) {
      if (present.has(target) && target !== d.slug) set.add(target);
    }
    adj.set(d.slug, set);
  }
  return adj;
}

export interface Bm25Options {
  /** Reference time for the recency multiplier. Defaults to `new Date()`. */
  now?: Date;
  /** Enable the B5 link-aware 2-hop boost. DEFAULT OFF (does not affect benchmark). */
  linkAware?: boolean;
  /** Alias groups from project taxonomy for query expansion (memory recall path only). */
  aliasGroups?: string[][];
  /** Fold a task's assets and archive copies under its best hit (collapseTaskFamilies). OFF by
   *  default: only a surface that prints the folded count asks for it (the prompt hook, `memory
   *  recall`), so no other list ever loses a matching file without a trace. */
  collapseFamilies?: boolean;
  /** Skip the per-hit `snippet` (the best line of each body, the costliest part of a search): for callers that
   *  read only the ranked docs. The hits then carry an empty snippet. */
  snippets?: false;
  /**
   * The question field (doc2query): per doc, the questions it answers (sleep's Haiku "needed when"
   * lines), scored as a field of its own and added to `rankScore` only, times its weight. A doc that
   * matches only there is a hit with raw `score` 0, so no threshold on `.score` ever moves. Absent = off.
   */
  questions?: QuestionField;
}

/** One doc's question field, tokenized. */
export interface QuestionTerms { tf: Map<string, number>; len: number }

/** A field word this long or longer also matches a query word it starts (Turkish case endings). */
export const QUESTION_PREFIX_MIN = 5;
/** At most this many letters past the field word (`güncelleme` meets `güncellemeye`, not `güncellemelerimizden`). */
export const QUESTION_PREFIX_EXTRA = 4;

/**
 * A query word's count in one doc's question field: its exact count, else the count of the field words it
 * starts with. The field's words are written in the dictionary form (`güncelleme`, the bilingual keywords),
 * and the tokenizer does not strip every Turkish ending a message carries (`güncellemeye`), so an exact match
 * alone misses them. The body's own search is unchanged.
 */
export function questionTermFreq(q: QuestionTerms, term: string): number {
  const exact = q.tf.get(term);
  if (exact) return exact;
  // The field words it can start with are its own prefixes 1-4 letters shorter: at most 4 lookups, never a scan.
  let n = 0;
  for (let k = Math.max(QUESTION_PREFIX_MIN, term.length - QUESTION_PREFIX_EXTRA); k < term.length; k++) n += q.tf.get(term.slice(0, k)) ?? 0;
  return n;
}

/** The question field of a search: each doc's tokenized questions (null = none) and the field's weight. */
export interface QuestionField { of: (doc: CorpusDoc) => QuestionTerms | null; weight: number }

/** The question field's default weight against the body's raw BM25 (`DREAMCONTEXT_RECALL_QUESTIONS_WEIGHT` overrides it in the hook). */
export const QUESTION_WEIGHT = 1;

/**
 * A question field over a lookup of each doc's questions, tokenized once per doc (the same tokenizer
 * and stemmer as the body, so a question's words meet the query's).
 */
export function questionField(lookup: (doc: CorpusDoc) => readonly string[] | null, weight: number = QUESTION_WEIGHT): QuestionField {
  const memo = new Map<CorpusDoc, QuestionTerms | null>();
  return {
    weight,
    of: (doc) => {
      if (memo.has(doc)) return memo.get(doc)!;
      const qs = lookup(doc);
      let v: QuestionTerms | null = null;
      if (qs && qs.length) {
        const toks = tokenize(qs.join('\n'));
        if (toks.length) {
          const tf = new Map<string, number>();
          for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
          v = { tf, len: toks.length };
        }
      }
      memo.set(doc, v);
      return v;
    },
  };
}

/** Raw BM25 score a printed hit must reach for the prompt hook's block to be injected (threshold
 *  unchanged by K=5). Here, not in the hook, so lib code (team-roster.ts) reads the same number. */
export const RECALL_STRONG_SCORE = 2.0;

export function bm25Search(
  query: string,
  corpus: CorpusDoc[],
  topK = 10,
  opts: Bm25Options = {},
): RecallHit[] {
  if (corpus.length === 0) return [];
  const now = opts.now ?? new Date();
  const queryTerms = Array.from(new Set(tokenize(query)));
  if (queryTerms.length === 0) return [];

  // B4: query-time synonym expansion (rankScore only). Weighted < 1.
  const synonymTerms = expandQueryTerms(queryTerms, stemToken, opts.aliasGroups ?? []);
  // Union of terms whose DF we need (primary + synonyms).
  const allTerms = new Set<string>(queryTerms);
  for (const t of synonymTerms.keys()) allTerms.add(t);

  const N = corpus.length;
  const avgdl = corpus.reduce((s, d) => s + tokenCountOf(d), 0) / N;
  // B2: separate avg document length for the field-weighted (BM25F) channel.
  const avgFieldLen = corpus.reduce((s, d) => s + (d.fieldLen ?? tokenCountOf(d)), 0) / N;

  const df: Record<string, number> = {};
  for (const term of allTerms) {
    let count = 0;
    for (const d of corpus) if (docHasTerm(d, term)) count++;
    df[term] = count;
  }

  const idfOf = (term: string): number => {
    const dfT = df[term] ?? 0;
    // BM25+ style epsilon to keep IDF non-negative.
    return Math.log(1 + (N - dfT + 0.5) / (dfT + 0.5));
  };

  // Score one term against a doc on the FIELD-WEIGHTED (BM25F) channel.
  const bm25fTerm = (doc: CorpusDoc, term: string, dl: number): number => {
    const tf = docFieldTermFreq(doc, term);
    if (tf === 0) return 0;
    const num = tf * (K1 + 1);
    const den = tf + K1 * (1 - B + B * (dl / avgFieldLen));
    return idfOf(term) * (num / den);
  };

  // The question field (doc2query), when asked for: its own document frequency and length, so a
  // question word every file's questions share weighs little, and a long list does not win by length.
  const qField = opts.questions && opts.questions.weight > 0 ? opts.questions : null;
  let questionScore: ((doc: CorpusDoc) => number) | null = null;
  if (qField) {
    const qdf = new Map<string, number>();
    let qLenSum = 0;
    let qDocs = 0;
    for (const d of corpus) {
      const q = qField.of(d);
      if (!q) continue;
      qDocs++;
      qLenSum += q.len;
      for (const term of queryTerms) if (questionTermFreq(q, term) > 0) qdf.set(term, (qdf.get(term) ?? 0) + 1);
    }
    if (qDocs > 0 && qdf.size > 0) {
      const avgQLen = qLenSum / qDocs;
      questionScore = (doc) => {
        const q = qField.of(doc);
        if (!q) return 0;
        let s = 0;
        for (const term of queryTerms) {
          const tf = questionTermFreq(q, term);
          if (tf === 0) continue;
          const dfT = qdf.get(term) ?? 0;
          const idf = Math.log(1 + (N - dfT + 0.5) / (dfT + 0.5));
          s += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + B * (q.len / avgQLen))));
        }
        return qField.weight * s;
      };
    }
  }

  // The query's whole IDF mass: a hit's `coverage` is the share of it the hit matched.
  let queryIdf = 0;
  for (const term of queryTerms) queryIdf += idfOf(term);

  // Pre-tokenise the (stemmed) slug + title token sets per doc once, for the
  // exact-identity boost below. Field-match queries target a doc's identity
  // (its slug/title), which BM25F term-spread alone under-rewards.
  const queryTermSet = new Set(queryTerms);

  interface Scratch { hit: RecallHit; rawRank: number; }
  const scored: Scratch[] = [];

  for (const doc of corpus) {
    // ── RAW BM25 on the flat unweighted haystack — UNCHANGED SCALE. ──
    // This is the `.score` the hook thresholds against. NONE of the B2/B3/B4/B5
    // signals may leak into this value (decoupling constraint).
    let rawScore = 0;
    let matchedIdf = 0;
    let matched = 0;
    const dlFlat = tokenCountOf(doc) || 1;
    for (const term of queryTerms) {
      const tf = docTermFreq(doc, term);
      if (tf === 0) continue;
      matched++;
      matchedIdf += idfOf(term);
      const num = tf * (K1 + 1);
      const den = tf + K1 * (1 - B + B * (dlFlat / avgdl));
      rawScore += idfOf(term) * (num / den);
    }

    // ── DERIVED rankScore — ANCHORED on raw BM25 (precision), with bounded
    //    additive signals so it cannot drift far from the proven ordering:
    //    rank = ( raw + FIELD_BONUS·(bm25f − rawFieldTerms)  [B2]
    //                 + synonym contribution                 [B4]
    //                 + identity boost (slug/title coverage)
    //           ) × status × recency                          [B3]
    // Section-level search: a long file also scores each heading block as a unit of its own (same idf, the
    // corpus's avgdl), and ranks by the better of the file and its best block, so one answering block is not
    // buried by the file's length. rankScore only: `.score` (the hook's gates) stays the whole file's.
    let sectionRaw = 0;
    let section: [number, number] | undefined;
    if (rawScore > 0 && doc.sections) {
      const counts = sectionTermCounts(doc, queryTerms);
      if (counts) {
        const spans = doc.sections;
        const nT = queryTerms.length;
        const nSec = spans.length / 4;
        const scores = new Float64Array(nSec);
        for (let si = 0; si < nSec; si++) {
          const dl = Math.max(1, spans[si * 4 + 1] - spans[si * 4]);
          let sc = 0;
          for (let j = 0; j < nT; j++) {
            const tf = counts[si * nT + j];
            if (tf === 0) continue;
            sc += idfOf(queryTerms[j]) * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + B * (dl / avgdl))));
          }
          scores[si] = sc;
          if (sc > sectionRaw) sectionRaw = sc;
        }
        // The file ranks by its best block; the block it SHOWS is the newest one that still matches well
        // (a file's old history entry must not stand in for its current value: pickShownSection).
        const shown = sectionRaw > 0 ? pickShownSection(scores, (i) => blockDate(doc.body, spans[i * 4 + 2], spans[i * 4 + 3])) : -1;
        if (shown >= 0) section = [spans[shown * 4 + 2], spans[shown * 4 + 3]];
      }
    }
    const sectionBonus = Math.max(0, sectionRaw - rawScore);

    const dlField = doc.fieldLen ?? dlFlat;
    // Field-weighted primary-term score and its flat-equivalent on the SAME
    // terms; the difference is the *extra* signal field weighting contributes.
    let fieldPrimary = 0;
    for (const term of queryTerms) fieldPrimary += bm25fTerm(doc, term, dlField || 1);
    const fieldBonus = FIELD_WEIGHT_BONUS * Math.max(0, fieldPrimary - rawScore);

    // B4: synonym contribution (field-weighted, already < 1 per term).
    let synonymContrib = 0;
    for (const [term, w] of synonymTerms) synonymContrib += w * bm25fTerm(doc, term, dlField || 1);

    // Identity boost: reward how completely a doc's slug/title IS the query.
    // Keyed on COVERAGE-OF-IDENTITY (idHits / identityTokens.length), not of the
    // query: a short query that exactly spells a doc's slug covers ~100% of that
    // doc's identity and wins decisively (field-match). A long topical query
    // that merely shares 1-2 words with some doc's slug covers little of that
    // doc's identity AND little of its own length, so the boost stays small —
    // this stops long natural-language queries from being hijacked by docs whose
    // slug coincidentally contains a couple of the query words (topical guard).
    const idToks = doc.identityTokens ?? [];
    let idHits = 0;
    for (const t of idToks) if (queryTermSet.has(t)) idHits++;
    const qCoverage = queryTerms.length > 0 ? idHits / queryTerms.length : 0; // how much of the query the identity covers
    // Square the coverage so it SATURATES: a query that fully spells a slug
    // (coverage 1.0) earns the full boost (field-match wins decisively), while a
    // long topical query incidentally sharing 1-2 slug words (coverage ~0.25)
    // earns only ~0.06× — too little to hijack the genuine content match
    // (topical guard) yet enough partial credit to help paraphrase.
    const identityBoost = IDENTITY_BOOST * qCoverage * qCoverage * Math.max(rawScore, 1);

    // The question field (rankScore only; 0 when off).
    const questionContrib = questionScore ? questionScore(doc) : 0;

    const rankBase = rawScore + sectionBonus + fieldBonus + synonymContrib + identityBoost + questionContrib;

    // A doc that matched nothing on either channel is not a hit.
    if (rankBase <= 0) continue;

    // B3: status + recency multipliers apply to the DERIVED rank only.
    // C2/C3: down-weight auto-captures (digests/bookmarks) on rankScore ONLY so
    // a curated doc beats a capture on an equal match (raw `score` untouched).
    const rankScore = applyDocRankPrior(rankBase, doc, now);

    scored.push({
      // Snippet is filled for the returned topK only, below: extracting one re-tokenizes
      // every line of the doc, which dominated search time when run for every match.
      hit: { doc, score: rawScore, rankScore, snippet: '', coverage: queryIdf > 0 ? matchedIdf / queryIdf : 0, matched, ...(section ? { section, sectionScore: sectionRaw } : {}) },
      rawRank: rankBase,
    });
  }

  // B5: optional bounded 2-hop link boost on rankScore (DEFAULT OFF).
  if (opts.linkAware) {
    const adj = buildLinkAdjacency(corpus);
    // Snapshot pre-boost rank so 2nd-hop boosts derive from 1st-hop seed values.
    const seed = new Map<string, number>();
    for (const s of scored) seed.set(s.hit.doc.slug, s.rawRank);
    for (const s of scored) {
      let boost = 0;
      const neighbours = adj.get(s.hit.doc.slug) ?? new Set();
      for (const n1 of neighbours) {
        boost += LINK_DECAY * (seed.get(n1) ?? 0);
        for (const n2 of adj.get(n1) ?? new Set<string>()) {
          if (n2 === s.hit.doc.slug) continue;
          boost += LINK_DECAY * LINK_DECAY * (seed.get(n2) ?? 0);
        }
      }
      if (boost > 0) {
        s.hit.rankScore += applyDocRankPrior(boost, s.hit.doc, now);
      }
    }
  }

  // Sort by the DERIVED rankScore (the eval harness reads this order); `.score`
  // is returned unchanged for the hook's threshold checks.
  const hits = scored.map((s) => s.hit);
  hits.sort((a, b) => b.rankScore - a.rankScore);
  const top = opts.collapseFamilies === true ? collapseTaskFamilies(hits, topK) : hits.slice(0, topK);
  if (opts.snippets !== false) for (const hit of top) lazySnippet(hit, queryTerms);
  return top;
}

/**
 * The snippet is worked out the first time it is read, then kept. Picking it tokenizes every line of
 * the doc, and most callers read only a few hits' snippets or none (the judge's shortlist asks 450
 * hits for their keys): done eagerly it was ~95% of a shortlist on a 2,400-doc brain (7.6 of 7.9 s
 * per prompt, 22 Nov profile). Same text as before, an own enumerable property, and still writable.
 */
function lazySnippet(hit: RecallHit, queryTerms: string[]): void {
  let v: string | undefined;
  Object.defineProperty(hit, 'snippet', {
    enumerable: true,
    configurable: true,
    get: () => (v ??= extractSnippet(hit.doc, queryTerms, hit.section)),
    set: (x: string) => { v = x; },
  });
}

// ─── Task families (audit MM-8) ──────────────────────────────────────────────

/**
 * The task a `state/` doc belongs to: `state/<slug>.md`, `state/archive/<slug>.md` and anything
 * under `state/assets/<slug>/` all name `<slug>`. Null for every other doc (a digest, knowledge).
 */
export function taskFamilyOf(doc: CorpusDoc): string | null {
  if (doc.type !== 'task') return null;
  const m = /^state\/(?:assets\/([^/]+)\/.+|(?:archive\/)?([^/]+)\.md)$/.exec(doc.relPath);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/** True for a task's side files (its assets folder, an archived copy): ranked below the card. */
export function isTaskSideFile(doc: CorpusDoc): boolean {
  return doc.type === 'task' && /^state\/(assets|archive)\//.test(doc.relPath);
}

/**
 * The first `topK` hits of a ranked list with one hit per task: a task's later hits (its plan
 * drafts, briefs, an archived copy) fold into its best one, which counts them in `family`. 82 of
 * 200 real prompts had two or more slots from one task (audit MM-8). Order is kept; nothing else
 * is touched.
 */
export function collapseTaskFamilies(hits: readonly RecallHit[], topK: number): RecallHit[] {
  const out: RecallHit[] = [];
  const byFamily = new Map<string, RecallHit>();
  for (const h of hits) {
    const fam = taskFamilyOf(h.doc);
    const kept = fam === null ? undefined : byFamily.get(fam);
    if (kept) { kept.family = (kept.family ?? 0) + 1; continue; }
    if (out.length >= topK) {
      // Past the window only a family already shown still counts its folded files.
      continue;
    }
    if (fam !== null) { if (h.family !== undefined) delete h.family; byFamily.set(fam, h); }
    out.push(h);
  }
  return out;
}

// ─── The prompt hook's injection gate (audit MM-5) ───────────────────────────

/**
 * Share of the query's IDF mass a hit must match. Low on purpose: on the live brain a correct gold hit
 * can match one word of four (4.9%, found by the dense channel), so the share does not separate signal
 * from noise; the filler stopwords and the short-query rule below do.
 */
export const RECALL_GATE_MIN_COVERAGE = 0.04;

/** Distinct query terms below which a hit must match two of them (a one- or two-word turn). */
export const RECALL_GATE_SHORT_QUERY_TERMS = 3;

/**
 * A hit strong enough for the prompt hook to inject on its own: raw BM25 ≥ RECALL_STRONG_SCORE, at
 * least RECALL_GATE_MIN_COVERAGE of the query's IDF mass, and, for a query of fewer than three
 * distinct terms, two of them matched. Measured on 309 real owner prompts: the raw score alone
 * injected on 306 ("ne durumdayız", "bekliyorum", "devam et şimdi" scored 9-12 on one common word);
 * this rule blocks those 18 status turns and keeps every gold query the old gate let through
 * (148 of 150). A hit without coverage (Haiku, an older server) keeps the raw rule.
 */
export function strongRecallHit(h: Pick<RecallHit, 'score' | 'coverage' | 'matched'>, queryTerms: number): boolean {
  if (h.score < RECALL_STRONG_SCORE) return false;
  if (typeof h.coverage !== 'number' || typeof h.matched !== 'number') return true;
  if (h.coverage < RECALL_GATE_MIN_COVERAGE) return false;
  return h.matched >= 2 || queryTerms >= RECALL_GATE_SHORT_QUERY_TERMS;
}

/** Distinct query terms, as BM25 counts them (the gate's short-query rule, the dense gate's scale). */
export function queryTermCount(query: string): number {
  return new Set(tokenize(query)).size;
}

// ─── Snippet Extraction ────────────────────────────────────────────────────

/**
 * The snippet `bm25Search` attaches to a returned hit, for callers that build a hit
 * themselves (dense-only candidates): the same tokenizer and line-picking rule over the whole
 * file. A BM25 hit on a sectioned file carries its best block (`§ heading` + lines) instead.
 */
export function snippetFor(doc: CorpusDoc, query: string): string {
  return extractSnippet(doc, Array.from(new Set(tokenize(query))));
}

function extractSnippet(doc: CorpusDoc, queryTerms: string[], section?: [number, number]): string {
  // A hit with a best section: its snippet comes from that block, under the block's heading path.
  if (section) {
    const heading = headingPathAt(doc.body, section[0]);
    const inner = snippetOfLines(doc.body.slice(section[0], section[1]).split('\n'), queryTerms);
    return heading ? `§ ${heading}\n${inner}` : inner;
  }
  return snippetOfLines(doc.body.split('\n'), queryTerms);
}

function snippetOfLines(lines: string[], queryTerms: string[]): string {
  if (lines.length === 0) return '';

  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < lines.length; i++) {
    const lineTokens = tokenize(lines[i]);
    if (lineTokens.length === 0) continue;
    const lineSet = new Set(lineTokens);
    let hits = 0;
    for (const term of queryTerms) if (lineSet.has(term)) hits++;
    if (hits > bestScore) {
      bestScore = hits;
      bestIdx = i;
    }
  }

  const start = Math.max(0, bestIdx - 1);
  const end = Math.min(lines.length, bestIdx + 2);
  return lines.slice(start, end).join('\n').trim();
}
