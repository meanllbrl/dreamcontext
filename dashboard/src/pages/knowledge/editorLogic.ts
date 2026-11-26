/**
 * The Knowledge editor's pure rules (knowledge-jakob W3): blocks, the `/` menu, the `[[` picker.
 * No CodeMirror and no DOM here, so `tests/unit/knowledge-editor-logic.test.ts` proves them.
 */
import { foldSameLength, withinOneEdit } from './knowledgeSearch';

/** A block: lines between blank lines, a fenced code block kept whole. `[from, to)` in the text. */
export interface Block { from: number; to: number }

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** Every block of `text`, in order. Blank lines belong to no block. */
export function blocksOf(text: string): Block[] {
  const out: Block[] = [];
  let start = -1;
  let end = 0; // where the last non-blank line of the open block ends
  let fence: string | null = null;
  let pos = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineFrom = pos;
    const lineTo = pos + line.length;
    pos = lineTo + 1;
    const m = FENCE.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      end = lineTo;
      continue;
    }
    if (m) {
      if (start < 0) start = lineFrom;
      fence = m[1];
      end = lineTo;
      continue;
    }
    if (line.trim() === '') {
      if (start >= 0) { out.push({ from: start, to: end }); start = -1; }
      continue;
    }
    if (start < 0) start = lineFrom;
    end = lineTo;
  }
  if (start >= 0) out.push({ from: start, to: end });
  return out;
}

/** The block holding `pos` (or the nearest one before it, on a blank line); null when none. */
export function blockAt(text: string, pos: number): Block | null {
  let prev: Block | null = null;
  for (const b of blocksOf(text)) {
    if (pos >= b.from && pos <= b.to) return b;
    if (b.from > pos) return prev ?? b;
    prev = b;
  }
  return prev;
}

/**
 * Move block `src` before or after block `dst` (drag from the block handle). Blocks keep their
 * own bytes; one blank line separates the moved block from its new neighbour. Returns the new
 * text and where the moved block now starts; null when the move changes nothing.
 */
export function moveBlock(text: string, src: Block, dst: Block, place: 'before' | 'after'):
  { text: string; at: number } | null {
  if (src.from === dst.from) return null;
  const chunk = text.slice(src.from, src.to);
  // Take the block out with the blank lines that follow it (or, for the last block, precede it).
  let cutFrom = src.from;
  let cutTo = src.to;
  while (cutTo < text.length && text[cutTo] === '\n') cutTo++;
  if (cutTo === text.length) {
    // The last block: take the blank lines before it instead, and keep the file's final newline.
    cutTo = src.to;
    while (cutFrom > 0 && text[cutFrom - 1] === '\n') cutFrom--;
  }
  const without = text.slice(0, cutFrom) + text.slice(cutTo);
  const shift = (p: number) => (p >= cutTo ? p - (cutTo - cutFrom) : p);
  const dFrom = shift(dst.from);
  const dTo = shift(dst.to);
  if (place === 'before') {
    const out = without.slice(0, dFrom) + chunk + '\n\n' + without.slice(dFrom);
    return out === text ? null : { text: out, at: dFrom };
  }
  const out = without.slice(0, dTo) + '\n\n' + chunk + without.slice(dTo);
  return out === text ? null : { text: out, at: dTo + 2 };
}

/** One row of the `/` menu (S4): what it inserts at the line, and where the caret lands. */
export interface SlashItem {
  id: 'heading' | 'bullets' | 'todo' | 'table' | 'code' | 'link' | 'image';
  group: 'blocks' | 'insert';
  /** Words the typed query matches (English and Turkish). */
  words: string[];
  insert: string;
  /** Caret offset inside `insert` after inserting. */
  caret: number;
}

export const SLASH_ITEMS: readonly SlashItem[] = [
  { id: 'heading', group: 'blocks', words: ['heading', 'title', 'baslik', 'h2'], insert: '## ', caret: 3 },
  { id: 'bullets', group: 'blocks', words: ['bulleted list', 'list', 'liste', 'madde'], insert: '- ', caret: 2 },
  { id: 'todo', group: 'blocks', words: ['to-do list', 'todo', 'task', 'checkbox', 'yapilacak'], insert: '- [ ] ', caret: 6 },
  { id: 'table', group: 'blocks', words: ['table', 'tablo'], insert: '| Column | Column |\n| --- | --- |\n|  |  |', caret: 2 },
  { id: 'code', group: 'blocks', words: ['code', 'kod'], insert: '```\n\n```', caret: 4 },
  { id: 'link', group: 'insert', words: ['link to page', 'link', 'page', 'baglanti', 'sayfa'], insert: '[[', caret: 2 },
  { id: 'image', group: 'insert', words: ['image', 'picture', 'resim', 'gorsel'], insert: '![]()', caret: 4 },
];

/** The `/` menu opens at the start of a line: the text before the caret on that line is `/q`. */
export function slashQuery(lineBeforeCaret: string): string | null {
  const m = /^\s*\/([\p{L}\p{N}-]*)$/u.exec(lineBeforeCaret);
  return m ? m[1] : null;
}

export function filterSlash(query: string, items: readonly SlashItem[] = SLASH_ITEMS): SlashItem[] {
  const q = foldSameLength(query.trim());
  if (!q) return [...items];
  return items.filter((it) => it.words.some((w) => foldSameLength(w).split(/\s+/).some((p) => p.startsWith(q)) || foldSameLength(w).startsWith(q)));
}

/** The `[[` picker opens while the caret sits after an unclosed `[[` on its line. */
export function linkQuery(lineBeforeCaret: string): string | null {
  const i = lineBeforeCaret.lastIndexOf('[[');
  if (i < 0) return null;
  const rest = lineBeforeCaret.slice(i + 2);
  if (rest.includes(']') || rest.includes('[') || rest.length > 80) return null;
  return rest;
}

/** Something the `[[` picker can link (S5). */
export interface LinkTarget {
  kind: 'page' | 'feature' | 'task' | 'board';
  slug: string;
  name: string;
  pinned?: boolean;
}

/**
 * Picker rows for `query`: name or slug matches, prefix first, then words, then one typo (4+
 * letters); pinned pages first among equals. No cap: the list scrolls.
 */
export function pickLinks(targets: readonly LinkTarget[], query: string): LinkTarget[] {
  const q = foldSameLength(query.trim());
  const scored: Array<{ t: LinkTarget; s: number }> = [];
  for (const t of targets) {
    const name = foldSameLength(t.name || t.slug);
    const slug = foldSameLength(t.slug);
    let s = -1;
    if (!q) s = 1;
    else if (name.startsWith(q) || slug.startsWith(q)) s = 4;
    else if (name.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q))) s = 3;
    else if (name.includes(q) || slug.includes(q)) s = 2;
    else if (q.length >= 4 && name.split(/[^\p{L}\p{N}]+/u).some((w) => withinOneEdit(w.slice(0, q.length + 1), q) || withinOneEdit(w, q))) s = 1;
    if (s < 0) continue;
    if (t.pinned) s += 0.5;
    scored.push({ t, s });
  }
  const kindOrder = { page: 0, feature: 1, task: 2, board: 3 } as const;
  scored.sort((a, b) => b.s - a.s || kindOrder[a.t.kind] - kindOrder[b.t.kind] || (a.t.name || a.t.slug).localeCompare(b.t.name || b.t.slug));
  return scored.map((x) => x.t);
}

/** The text a pick puts in place of `[[query`: a closed link to the slug. */
export function linkInsert(slug: string): string {
  return `[[${slug}]]`;
}

/**
 * One clash of S7 drawn inside the page (the approved frame): the page shows Claude's text, the
 * words only Claude has are marked (`marks`, offsets in `theirs`), the words only the owner had
 * are shown struck through where they stood (`strikes`, each before offset `at` in `theirs`).
 */
export interface ClashSpans { marks: Block[]; strikes: Array<{ at: number; text: string }> }

/** Past this many word pairs the diff is not worth its cost: the whole of each side is shown. */
export const CLASH_MAX_PAIRS = 250_000;

/** A word-level diff of the owner's and Claude's versions of one clashing block (LCS over words and spaces). */
export function clashSpans(mine: string, theirs: string): ClashSpans {
  const a = mine.match(/\s+|\S+/g) ?? [];
  const b = theirs.match(/\s+|\S+/g) ?? [];
  if (a.length * b.length > CLASH_MAX_PAIRS) {
    return {
      marks: theirs ? [{ from: 0, to: theirs.length }] : [],
      strikes: mine ? [{ at: 0, text: mine }] : [],
    };
  }
  // lcs[i][j] = common length of a[i..] and b[j..]
  const w = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const marks: Block[] = [];
  const strikes: Array<{ at: number; text: string }> = [];
  let i = 0; let j = 0; let pos = 0;
  const mark = (from: number, to: number) => {
    const last = marks[marks.length - 1];
    if (last && last.to === from) last.to = to; else marks.push({ from, to });
  };
  const strike = (at: number, text: string) => {
    const last = strikes[strikes.length - 1];
    if (last && last.at === at) last.text += text; else strikes.push({ at, text });
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { pos += b[j].length; i += 1; j += 1; continue; }
    // On a tie the owner's word goes first: struck through, then Claude's (as the frame draws "30 45").
    if (i < a.length && (j >= b.length || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
      strike(pos, a[i]); i += 1;
    } else {
      mark(pos, pos + b[j].length); pos += b[j].length; j += 1;
    }
  }
  // A space alone is not a change worth drawing.
  return {
    marks: marks.filter((m) => theirs.slice(m.from, m.to).trim() !== ''),
    strikes: strikes.filter((s) => s.text.trim() !== '').map((s) => ({ at: s.at, text: s.text.trim() })),
  };
}
