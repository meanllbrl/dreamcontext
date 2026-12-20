/**
 * Knowledge search (knowledge-jakob C12): instant, client-side, over the list API's entries.
 * Title first, then tags, then body; the Turkish-safe fold shared with the board switcher; one
 * typo forgiven in a word of 4+ characters ("pricng" finds "Pricing"). Pure: no React, no DOM, so
 * the explorer, the phone list and the ⌘K group rank the same way and the unit test reads it.
 */
import { fold } from '../whiteboards/boardSwitcherLogic';

export interface SearchablePage {
  slug: string;
  name: string;
  description?: string;
  tags: string[];
  content?: string;
  /** The list's first 200 body characters, when the body itself was not fetched (C3). */
  excerpt?: string;
  pinned?: boolean;
}

/** Where the page matched: its title, a tag, or its text. */
export type HitField = 'title' | 'tags' | 'body';

export interface SearchHit<T extends SearchablePage = SearchablePage> {
  page: T;
  field: HitField;
  /** The line the match sits in, cut around it: drawn as text with `mark` lit (never HTML). */
  snippet: { before: string; mark: string; after: string } | null;
  score: number;
}

/** At most one insertion, deletion, substitution or adjacent swap between `a` and `b`. */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i += 1;
  if (la === lb) {
    // substitution, or an adjacent swap
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

const WORD = /[\p{L}\p{N}]+/gu;

/** The distinct words of a folded text, each with where it first starts in it. */
export function wordsOf(text: string): Array<{ w: string; at: number }> {
  const seen = new Map<string, number>();
  for (const m of text.matchAll(WORD)) if (!seen.has(m[0])) seen.set(m[0], m.index ?? 0);
  return [...seen].map(([w, at]) => ({ w, at }));
}

/**
 * Where query word `q` matches in folded `text`: an exact substring first; else (4+ chars) a word
 * of the text whose prefix of q's length is within one edit of q (so "pricng" hits "pricing" and
 * "pricng" hits "pricing's"). Returns the [start, end) in `text`, or null.
 */
export function matchWord(text: string, q: string, words: () => ReadonlyArray<{ w: string; at: number }> = () => wordsOf(text)): [number, number] | null {
  if (!q) return null;
  const at = text.indexOf(q);
  if (at >= 0) return [at, at + q.length];
  if (q.length < 4) return null;
  for (const { w, at: wAt } of words()) {
    for (const len of [q.length, q.length + 1, q.length - 1]) {
      if (len < 3 || len > w.length) continue;
      if (withinOneEdit(w.slice(0, len), q)) return [wAt, wAt + len];
    }
  }
  return null;
}

/**
 * Fold that keeps the length of the input string, so an index in the folded text is the same
 * index in the original (needed to cut the snippet from the text as written). `fold` drops
 * combining marks after NFKD; for the rare character whose fold is not one code unit we fall back
 * to its lowercase.
 */
export function foldSameLength(s: string): string {
  // One pass over the whole text first: when the fold keeps the length (nearly always), its
  // indices are the original's. Only a text whose length changes is folded per character.
  const whole = fold(s);
  if (whole.length === s.length) return whole;
  let out = '';
  for (const ch of s) {
    const f = fold(ch);
    out += f.length === ch.length ? f : ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
  }
  return out;
}

const SNIPPET_RADIUS = 48;

function snippetAround(text: string, start: number, end: number): SearchHit['snippet'] {
  const lineStart = text.lastIndexOf('\n', start) + 1;
  const nl = text.indexOf('\n', end);
  const lineEnd = nl < 0 ? text.length : nl;
  const from = Math.max(lineStart, start - SNIPPET_RADIUS);
  const to = Math.min(lineEnd, end + SNIPPET_RADIUS);
  const before = (from > lineStart ? '…' : '') + text.slice(from, start).replace(/^[#>*\-\s]+/, '');
  const after = text.slice(end, to) + (to < lineEnd ? '…' : '');
  return { before, mark: text.slice(start, end), after };
}

/**
 * A page's folded fields, computed once per page object. The list query keeps an unchanged
 * page's object across polls (structural sharing), so a keystroke folds nothing it folded before;
 * a changed page is a new object and is folded again; a dropped one is freed with it.
 */
interface Folded { title: string; titleF: string; tagText: string; tagF: string; body: string; bodyF: string; bodyWords?: Array<{ w: string; at: number }> }
const foldedCache = new WeakMap<object, Folded>();
function foldedOf(page: SearchablePage): Folded {
  const hit = foldedCache.get(page);
  if (hit) return hit;
  const title = page.name || page.slug;
  const tagText = page.tags.join(' ');
  // A board page's text is its scene JSON: not words anyone reads, so only its title and tags.
  const body = page.slug.endsWith('.excalidraw') ? (page.description ?? '') : [page.description ?? '', page.content ?? page.excerpt ?? ''].filter(Boolean).join('\n');
  const out = { title, titleF: foldSameLength(title), tagText, tagF: foldSameLength(tagText), body, bodyF: foldSameLength(body) };
  foldedCache.set(page, out);
  return out;
}

/** Every query word must match the field (AND); the first word's place is the one lit. */
function matchAll(textFolded: string, qs: string[], words?: () => ReadonlyArray<{ w: string; at: number }>): [number, number] | null {
  let first: [number, number] | null = null;
  for (const q of qs) {
    const m = matchWord(textFolded, q, words);
    if (!m) return null;
    first ??= m;
  }
  return first;
}

/**
 * Rank `pages` for `query`. Empty query → []. A page matches when every query word is found in
 * its title, its tags or its text (each field tried whole, title first); the field decides the
 * rank (title 300, tags 200, body 100), an exact hit beats a typo by 50, a pinned page gets +5,
 * then the shorter title wins.
 */
export function searchKnowledge<T extends SearchablePage>(pages: readonly T[], query: string): SearchHit<T>[] {
  const qs = (fold(query).match(WORD) ?? []).filter(Boolean);
  if (qs.length === 0) return [];
  const hits: SearchHit<T>[] = [];
  for (const page of pages) {
    const { title, titleF, tagText, tagF, body, bodyF } = foldedOf(page);
    const exactIn = (f: string) => qs.every((q) => f.includes(q));
    let hit: SearchHit<T> | null = null;
    const t = matchAll(titleF, qs);
    if (t) {
      hit = { page, field: 'title', snippet: { before: title.slice(0, t[0]), mark: title.slice(t[0], t[1]), after: title.slice(t[1]) }, score: 300 + (exactIn(titleF) ? 50 : 0) };
    } else {
      const g = matchAll(tagF, qs);
      if (g) {
        hit = { page, field: 'tags', snippet: { before: tagText.slice(0, g[0]), mark: tagText.slice(g[0], g[1]), after: tagText.slice(g[1]) }, score: 200 + (exactIn(tagF) ? 50 : 0) };
      } else {
        const folded = foldedOf(page);
        const b = matchAll(bodyF, qs, () => (folded.bodyWords ??= wordsOf(bodyF)));
        if (b) hit = { page, field: 'body', snippet: snippetAround(body, b[0], b[1]), score: 100 + (exactIn(bodyF) ? 50 : 0) };
      }
    }
    if (hit) {
      if (page.pinned) hit.score += 5;
      hits.push(hit);
    }
  }
  return hits.sort((a, b) => b.score - a.score || (a.page.name || a.page.slug).length - (b.page.name || b.page.slug).length);
}
