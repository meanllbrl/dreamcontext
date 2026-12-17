/**
 * Section-level search (plan hafiza-iyilestirme, step 1).
 *
 * Root cause it fixes: BM25 scored a long file as ONE unit, so its length normalisation buried a file whose one
 * heading block answers the question under short files that only mention the words (the night measurement: search
 * reached the needed file on 53% of key questions, 33% of lineage ones; 1,021 files over 600 tokens hold 87% of the
 * brain's words). A long file is now split into its heading blocks at build time, each block is scored as a unit of
 * its own, and a file ranks by its best block. The spans are stored with the doc (the corpus cache keeps them), so
 * nothing is re-split or re-tokenized per prompt.
 *
 * Pure: the tokenizer is passed in, so this module never imports recall.ts.
 */

/** A body below this many tokens is one unit: splitting it changes nothing a file score does not already see. */
export const SECTION_DOC_MIN_TOKENS = 400;
/** A heading block below this many tokens joins the next one (a heading line alone is not a unit). */
export const SECTION_MIN_TOKENS = 40;
/** A heading block above this many tokens is cut at blank lines (a 20k-token changelog section is not a unit either). */
export const SECTION_MAX_TOKENS = 600;

const HEADING_RE = /^#{1,6}\s/;
const FENCE_RE = /^\s*(```|~~~)/;

/** Character spans [start, end) of a body's heading blocks (fence-aware: a `#` line inside a code fence is code). */
export function headingSpans(body: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let start = 0;
  let pos = 0;
  let inFence = false;
  while (pos <= body.length) {
    const nl = body.indexOf('\n', pos);
    const end = nl < 0 ? body.length : nl;
    const line = body.slice(pos, end);
    if (FENCE_RE.test(line)) inFence = !inFence;
    else if (!inFence && HEADING_RE.test(line) && pos > start) { spans.push([start, pos]); start = pos; }
    if (nl < 0) break;
    pos = nl + 1;
  }
  if (start < body.length) spans.push([start, body.length]);
  return spans;
}

/** Cut a span at blank lines into pieces of at most `max` tokens (a single huge paragraph stays whole). */
export function splitAtBlankLines(body: string, span: [number, number], tok: (s: string) => string[], max: number): Array<[number, number, string[]]> {
  const [s, e] = span;
  const out: Array<[number, number, string[]]> = [];
  const re = /\n[ \t]*\n/g;
  re.lastIndex = s;
  let curStart = s;
  let cur: string[] = [];
  let paraStart = s;
  const push = (end: number): void => { if (end > curStart) out.push([curStart, end, cur]); curStart = end; cur = []; };
  for (;;) {
    const m = re.exec(body);
    const paraEnd = !m || m.index >= e ? e : m.index + m[0].length;
    const t = tok(body.slice(paraStart, paraEnd));
    if (cur.length > 0 && cur.length + t.length > max) push(paraStart);
    cur = cur.concat(t);
    paraStart = paraEnd;
    if (paraEnd >= e) break;
  }
  push(e);
  return out;
}

export interface SectionedBody {
  /** The body's tokens: the concatenation of every span's tokens (so token offsets line up with the spans). */
  tokens: string[];
  /**
   * Flat [tokStart, tokEnd, charStart, charEnd, ...] per section, token offsets into `tokens`. Empty when the body
   * is one unit (short, or a single block).
   */
  spans: number[];
}

/**
 * Tokenize a body block by block. Returns its tokens (the same words a whole-body tokenize finds, block by block)
 * and, for a long body with two or more blocks, the blocks' token and character spans.
 */
export function sectionBody(body: string, tok: (s: string) => string[]): SectionedBody {
  const raw = headingSpans(body);
  const blocks: Array<[number, number, string[]]> = [];
  for (const span of raw) {
    const t = tok(body.slice(span[0], span[1]));
    if (t.length > SECTION_MAX_TOKENS) blocks.push(...splitAtBlankLines(body, span, tok, SECTION_MAX_TOKENS));
    else blocks.push([span[0], span[1], t]);
  }
  const tokens: string[] = [];
  for (const b of blocks) for (const x of b[2]) tokens.push(x);
  if (tokens.length < SECTION_DOC_MIN_TOKENS) return { tokens, spans: [] };
  // Merge runts forward (a trailing runt joins the block before it).
  const merged: Array<[number, number, number]> = []; // charStart, charEnd, tokenCount
  let pend: [number, number, number] | null = null;
  for (const [cs, ce, t] of blocks) {
    if (pend) { pend = [pend[0], ce, pend[2] + t.length]; } else pend = [cs, ce, t.length];
    if (pend[2] >= SECTION_MIN_TOKENS) { merged.push(pend); pend = null; }
  }
  if (pend) {
    if (merged.length > 0) { const last = merged[merged.length - 1]; merged[merged.length - 1] = [last[0], pend[1], last[2] + pend[2]]; } else merged.push(pend);
  }
  if (merged.length < 2) return { tokens, spans: [] };
  const spans: number[] = [];
  let at = 0;
  for (const [cs, ce, n] of merged) { spans.push(at, at + n, cs, ce); at += n; }
  return { tokens, spans };
}

/**
 * A newer block of the same file that matches at least this share of the best block's score is shown instead of
 * the best block (see {@link pickShownSection}).
 */
export const SECTION_NEWER_SHARE = 0.5;

const DATE_RE = /\b(20\d\d-[01]\d-[0-3]\d)\b/;

/**
 * The date a block is written on: the first ISO date in its first line (a `### 2026-12-16 - Handoff` heading),
 * else in its first 200 characters (a `- **[2026-12-14]**` decision bullet). Null for an undated block.
 */
export function blockDate(body: string, charStart: number, charEnd: number): string | null {
  const head = body.slice(charStart, Math.min(charEnd, charStart + 200));
  const nl = head.indexOf('\n');
  return DATE_RE.exec(nl < 0 ? head : head.slice(0, nl))?.[1] ?? DATE_RE.exec(head)?.[1] ?? null;
}

/**
 * Which of a file's blocks is shown (its snippet, the judge's passage). Root cause it fixes (16 Dec re-measure): a
 * file keeps its history (a task's changelog, a feature's dated decisions, newest first), and the block that matches
 * a question's words best is often an OLD entry of the same topic ("PR open, not merged") while a newer entry holds
 * the current value ("merged"); showing the best match served the superseded value. Rule: among the blocks that score
 * at least {@link SECTION_NEWER_SHARE} of the best block, the most recently dated one is shown when it is newer than
 * the best block. An undated best block (a task's Why, its criteria) stays: no date says it is old. Ranking is not
 * touched: the file still ranks by its best block's score.
 * `scores[i]` is block i's score; `date(i)` its date (lazy: only blocks that qualify are read).
 */
export function pickShownSection(scores: ArrayLike<number>, date: (i: number) => string | null): number {
  let best = -1;
  for (let i = 0; i < scores.length; i++) if (scores[i] > 0 && (best < 0 || scores[i] > scores[best])) best = i;
  if (best < 0) return -1;
  const bestDate = date(best);
  if (!bestDate) return best;
  let shown = best;
  let shownDate = bestDate;
  const floor = scores[best] * SECTION_NEWER_SHARE;
  for (let i = 0; i < scores.length; i++) {
    if (i === best || scores[i] < floor || scores[i] <= 0) continue;
    const d = date(i);
    if (d && d > shownDate) { shown = i; shownDate = d; }
  }
  return shown;
}

/** The heading path above `at` in `body` (`A > B`), fence-aware. */
export function headingPathAt(body: string, at: number): string {
  const path: string[] = [];
  let inFence = false;
  // The block's own heading line counts: read through the end of the line `at` starts.
  const nl = body.indexOf('\n', at);
  const upto = nl < 0 ? body.length : nl;
  for (const line of body.slice(0, upto).split('\n')) {
    if (FENCE_RE.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (!m) continue;
    path.length = Math.min(path.length, m[1].length - 1);
    path[m[1].length - 1] = m[2].trim();
  }
  return path.filter(Boolean).join(' > ');
}
