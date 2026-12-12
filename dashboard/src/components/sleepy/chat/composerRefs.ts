/**
 * Inline reference chips in the Super composer (owner 2026-10-24: several references in one
 * message, each dropped INTO the text at the caret with his words after it).
 *
 * ── Why a token in a string, not contenteditable ────────────────────────────────────
 * The composer is one textarea shared by every chat, the agents channel, AI Team and the phone,
 * and everything it does (caret math, the `/` and `@` menus, ↑ recall, voice takes inserted at
 * the caret, IME, the draft carried across a respawn as a string) reads `selectionStart` and a
 * string. So a reference is a TOKEN in that string, drawn as a chip by the existing mirror:
 *
 *   FSI PAD <glyph> NBSP <name> PAD <id digits> PDI
 *
 * - glyph `●` for an agenda line, `↩` for a reply, `▦` for a whiteboard reference: the KIND (the hue, by order, is the identity);
 *   two EM SPACEs for a picture (owner 2026-10-27: each photo a chip with his words after it),
 *   blank in the textarea so the mirror's thumbnail behind them shows through; every other
 *   attachment (a file, a folder, a picked element, a board item) wears the same room, its
 *   thumbnail or its icon painted there (owner 2026-10-30: nothing staged sits above the text);
 * - FSI/PDI (U+2068/U+2069) are zero-width isolates, NBSPs keep the token from wrapping inside;
 * - PAD (U+00A0, a no-break space) on each side inside the isolates is the chip's own air
 *   (owner 2026-10-30: more room between a chip and the words beside it): the textarea lays it
 *   out like any character, the mirror leaves it untinted. The closing one stands BEFORE the id
 *   digits, never last: WebKit's textarea lets a no-break space at the end of a line hang past
 *   the edge and its mirror does not, so a chip ending in one wrapped differently in each.
 *   Optional when parsing, so a token written before it was added still reads;
 * - the id digits are the staged ref's id (this run's nonce + its attachment sequence) in base 4,
 *   written with the invisible format characters U+2061..U+2064, so labels may repeat freely
 *   and a token from another run, window or device never matches a ref of this one.
 *
 * React-free and DOM-free, so root vitest loads it directly (composer-refs.test.ts).
 */
import { ABOUT_AGENDA_RE, ABOUT_CARD_RE, MAX_MESSAGE_REFS, REPLY_TO_RE, aboutHeads } from '../../../lib/superTypes';
import { splitAbout, type MessageAbout } from '../super/superHandover';
import { cardMentions } from '../../../lib/cardMention';
import type { Attachment } from './composerScratch';

const FSI = '\u2068';
const PDI = '\u2069';
const NBSP = '\u00A0';
/** The chip's air on each side, inside its isolates: a NO-BREAK space, so the line never breaks
 *  between a chip and its air. (U+202F, the narrow one, is under 2 px in the system font.) */
const PAD = NBSP;
const DIGITS = ['\u2061', '\u2062', '\u2063', '\u2064'] as const;
const DIGIT_RE = /[\u2061-\u2064]/;
export const GLYPH_NOTE = '●';
export const GLYPH_REPLY = '↩';
/** A whiteboard reference's glyph: the textarea paints it as the chip's board icon. */
export const GLYPH_BOARD = '▦';
/** A picture's glyph: two EM SPACEs, the room its thumbnail is painted in (behind the textarea),
 *  each followed by a WORD JOINER: an EM SPACE is a break opportunity (even before the NBSP after
 *  it, UAX #14 LB12a), and a line that broke inside the room split the chip in two (and the
 *  textarea and its mirror did not always break alike). */
export const GLYPH_IMAGE = '\u2003\u2060\u2003\u2060';
const EMSP = '\u2003';
/** The chip's name in the box, at most this many graphemes (measured at 390 px, W2). */
export const REF_LABEL_MAX = 24;
/** How far the remains of a damaged token may reach when its id digits are gone too. */
const DAMAGE_REACH = 40;

/** A well-formed token: `[start, end)` in the draft, its glyph, its name and its id (base 4).
 *  `lead`/`tail`: how many characters before its glyph and after its name (the isolates, the
 *  chip's air and the id digits), the part the mirror leaves untinted. */
export interface RefTokenSpan { start: number; end: number; glyph: string; label: string; id: string; lead: number; tail: number }

const TOKEN_RE = /\u2068\u00A0?([●↩▦]|\u2003\u2060?\u2003\u2060?)\u00A0([^\u2068\u2069\n\u2061-\u2064]*?)\u00A0?([\u2061-\u2064]+)\u2069/g;

const toBase4 = (n: number, width = 1): string => {
  let s = Math.max(0, Math.floor(n)).toString(4);
  while (s.length < width) s = `0${s}`;
  return s;
};

/** This run's nonce: four base-4 digits from crypto random, fixed at module load. */
const RUN_NONCE = (() => {
  let n = 0;
  try {
    const a = new Uint8Array(1);
    globalThis.crypto.getRandomValues(a);
    n = a[0];
  } catch { n = Math.floor(Math.random() * 256); }
  return toBase4(n, 4);
})();

/** A staged ref's token id (base-4 string): the run nonce + its attachment sequence. */
export function refTokenId(att: Pick<Attachment, 'id'>): string {
  const seq = Number(/(\d+)$/.exec(att.id)?.[1] ?? 0);
  return `${RUN_NONCE}${toBase4(seq)}`;
}

const encodeId = (id: string) => Array.from(id, (d) => DIGITS[Number(d)] ?? '').join('');
const decodeId = (digits: string) => Array.from(digits, (c) => String(c.charCodeAt(0) - 0x2061)).join('');

/** A staged attachment drawn as a token in the draft: an About line (or a chat's reply quote), or
 *  anything staged `inline` (a picture, a file, a folder, a picked element, a board item). The
 *  page the Super dock is open on is context, never a chip in the text. */
export function isTokenRef(a: Pick<Attachment, 'kind' | 'inline'>): boolean {
  return a.kind === 'about' || (!!a.inline && a.kind !== 'page');
}

/** An inline chip that is not an About line: drawn in the picture's room (a thumbnail or an icon). */
export function isMediaRef(a: Pick<Attachment, 'kind' | 'inline'>): boolean {
  return isTokenRef(a) && a.kind !== 'about';
}

/** A normal chat's ↩ on a message: an About ref whose block is the quote itself (`> …`). */
export function isChatReply(a: Pick<Attachment, 'kind' | 'text'>): boolean {
  return a.kind === 'about' && (a.text ?? '').startsWith('> ');
}

/** The block a whiteboard element's chip carries: `[Board element <id> on <board>: …]`. */
export const BOARD_ELEMENT_RE = /^\[Board element ([^\s\]]+) on ([^\s:\]]+):/;

/** The block ONE chip carries for several board elements picked together (a box drag, shift, a
 *  group): `[Board elements on <board>: <id>=<label>; <id>=<label> "37 shapes"]`. Every id and its
 *  words stay in the block, so the agent loses nothing; the chip reads the quoted count. */
export const BOARD_GROUP_RE = /^\[Board elements on ([^\s:\]]+): /;

/** The elements a group block names, in its order (null: not a group block). */
export function boardGroupItems(text: string): { id: string; label: string }[] | null {
  const head = BOARD_GROUP_RE.exec(text);
  if (!head) return null;
  const end = text.lastIndexOf(' "');
  const body = text.slice(head[0].length, end > head[0].length ? end : text.length);
  const out: { id: string; label: string }[] = [];
  for (const part of body.split('; ')) {
    const eq = part.indexOf('=');
    if (eq > 0) out.push({ id: part.slice(0, eq), label: part.slice(eq + 1) });
  }
  return out;
}

/** One `[Board …]` tag as the chip reads it: the board, the element ids it names (none for
 *  comments) and the human name ('' for comments, whose chip says how many). */
export interface BoardTag { kind: 'element' | 'group' | 'comments'; board: string; ids: string[]; name: string; start: number; end: number }

const SLUG = '[a-z0-9][a-z0-9-]{0,63}';
// Each tag opens a line of its own (`composeOutgoing`), so a tag quoted mid-sentence stays words.
const BOARD_TAG_RE = new RegExp(
  `^(?:\\[Board element ([^\\s\\]]+) on (${SLUG}): [^"\\n]*"([^"\\n]*)"\\]`
  + `|\\[Board elements on (${SLUG}): ([^"\\n]*) "([^"\\n]*)"\\]`
  + `|\\[Board comments board=(${SLUG}) ids=(c[0-9a-z]{6,24}(?:,c[0-9a-z]{6,24})*) · read: [^\\]\\n]*\\])`,
  'gm',
);

/** Every board tag in a text, in order. Read-only: what is sent is never rewritten. */
export function boardTags(text: string): BoardTag[] {
  return [...(text ?? '').matchAll(BOARD_TAG_RE)].map((m) => {
    const at = { start: m.index ?? 0, end: (m.index ?? 0) + m[0].length };
    if (m[1]) return { kind: 'element', board: m[2], ids: [m[1]], name: m[3], ...at };
    if (m[4]) return { kind: 'group', board: m[4], ids: (boardGroupItems(m[0]) ?? []).map((x) => x.id), name: m[6], ...at };
    return { kind: 'comments', board: m[7], ids: m[8].split(','), name: '', ...at };
  });
}

/** The element or group tag a staged chip's block is, else null. */
export function boardRefOf(att: { text?: string; kind?: Attachment['kind'] }): BoardTag | null {
  if (att.kind && att.kind !== 'about') return null;
  const tag = boardTags(att.text ?? '')[0];
  return tag && tag.start === 0 && tag.kind !== 'comments' ? tag : null;
}

/** A text with each board tag read as its name (a strip's one-line quote). */
export function boardTagsAsWords(text: string): string {
  let out = '';
  let pos = 0;
  for (const t of boardTags(text)) {
    out += `${text.slice(pos, t.start)}${GLYPH_BOARD} ${t.name || t.board}`;
    pos = t.end;
  }
  return out + (text ?? '').slice(pos);
}

/** What a ref names, for "the same target twice": `note:n7`, `item:q-1`, `reply:k3f9q0`, a chat
 *  reply's `quote:> …`. */
export function refKey(att: Pick<Attachment, 'text'>): string | null {
  const text = att.text ?? '';
  const a = ABOUT_AGENDA_RE.exec(text);
  if (a) return `${a[1]}:${a[2]}`;
  // A reply or a card names its passage too: two selections in one message are two chips, and a
  // ↩ always quotes the same first words, so the same message twice is still one.
  const r = REPLY_TO_RE.exec(text);
  if (r) return `reply:${r[1]}${text.slice(r[0].length)}`;
  const c = ABOUT_CARD_RE.exec(text);
  if (c) return `card:${c[1]}${text.slice(c[0].length)}`;
  // A whiteboard element the owner selected (the board's composer): the element is the target.
  const el = BOARD_ELEMENT_RE.exec(text);
  if (el) return `el:${el[2]}/${el[1]}`;
  const grp = BOARD_GROUP_RE.exec(text);
  if (grp) return `els:${grp[1]}/${(boardGroupItems(text) ?? []).map((x) => x.id).sort().join(',')}`;
  // A normal chat's ↩: the quote is the target (the same message twice is one chip).
  return text.startsWith('> ') ? `quote:${text}` : null;
}

function graphemes(s: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
  if (Seg) return Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment);
  return Array.from(s);
}

/**
 * The chip's name as the token carries it: format characters gone (so pad text can never break
 * parsing), one line, clipped to REF_LABEL_MAX graphemes with `…`, spaces as NBSP. `fits` (the
 * composer's measure: the chip at most 60% of its field, plan criterion 8) clips it further, so a
 * label of wide letters still fits the phone. A ref whose token is already in the box answers
 * with the name it was drawn with (`chip`), so a paste's label check matches it.
 */
export function refLabel(att: Pick<Attachment, 'name' | 'chip'> & { text?: string }, fits?: (label: string) => boolean): string {
  if (att.chip) return att.chip;
  const flat = (att.name ?? '').replace(/[\p{Cf}\u0000-\u001f\u007f\u2028\u2029]/gu, '').replace(/\s+/g, ' ').trim();
  const g = graphemes(flat);
  // A board reference names its board after its own name; the name is what gets clipped.
  const board = boardRefOf(att)?.board;
  const where = board ? `${NBSP}·${NBSP}${board.length > REF_LABEL_MAX ? `${board.slice(0, REF_LABEL_MAX - 1)}…` : board}` : '';
  const clip = (n: number) => `${(g.length > n ? `${g.slice(0, n - 1).join('').trimEnd()}…` : flat).replace(/ /g, NBSP)}${where}`;
  let n = Math.min(g.length, REF_LABEL_MAX);
  while (fits && n > 2 && !fits(clip(n))) n -= 1;
  return clip(Math.max(n, Math.min(g.length, 2)));
}

/** The glyph a ref's chip opens with: ↩ for a reply, ● for an agenda line, a picture's room (any
 *  inline attachment). */
export function refGlyph(att: Pick<Attachment, 'text'> & { kind?: Attachment['kind'] }): string {
  if (att.kind && att.kind !== 'about') return GLYPH_IMAGE;
  if (boardRefOf(att)) return GLYPH_BOARD;
  return REPLY_TO_RE.test(att.text ?? '') || ABOUT_CARD_RE.test(att.text ?? '') || (att.text ?? '').startsWith('> ') ? GLYPH_REPLY : GLYPH_NOTE;
}

/** The token a staged ref is drawn as in the draft (`fits`: see {@link refLabel}). */
export function refToken(att: Pick<Attachment, 'id' | 'name' | 'text' | 'chip'> & { kind?: Attachment['kind'] }, fits?: (label: string) => boolean): string {
  return `${FSI}${PAD}${refGlyph(att)}${NBSP}${refLabel(att, fits)}${PAD}${encodeId(refTokenId(att))}${PDI}`;
}

/** Every well-formed token in the draft, in order. */
export function parseRefTokens(draft: string): RefTokenSpan[] {
  const out: RefTokenSpan[] = [];
  for (const m of (draft ?? '').matchAll(TOKEN_RE)) {
    const start = m.index ?? 0;
    const lead = m[0][1] === PAD ? 2 : 1;
    const tail = 1 + m[3].length + (m[0][m[0].length - 2 - m[3].length] === PAD ? 1 : 0);
    // A room written before the joiner was added reads as today's.
    const glyph = m[1].startsWith(EMSP) ? GLYPH_IMAGE : m[1];
    out.push({ start, end: start + m[0].length, glyph, label: m[2], id: decodeId(m[3]), lead, tail });
  }
  return out;
}

/** A token read as plain text: its glyph and name, delimiters and id gone. */
const asText = (t: Pick<RefTokenSpan, 'glyph' | 'label'>) => `${t.glyph === GLYPH_IMAGE ? '🖼' : t.glyph} ${t.label.replace(/\u00A0/g, ' ')}`;
/**
 * The ONE place a token no chip claims is decided (reconcile and paste both come here). With
 * `mint`, a picture's token (any inline chip: picture, file, folder…) becomes a new chip that
 * says it is not attached, never its glyph and name as his words: "🖼 Screenshot…" once went to
 * the Super as text with no picture (owner report 2026-11-24). The send refuses that chip, so he
 * is told. Without `mint`, or for an About line, it reads as text as before.
 */
function unclaimed(t: RefTokenSpan, mint?: () => string): { rep: string; chip?: Attachment } {
  if (!mint || t.glyph !== GLYPH_IMAGE) return { rep: asText(t) };
  const name = t.label.replace(/\u00A0/g, ' ');
  // An attached thing lives on the row above the text (owner 2026-12-12): its token leaves the
  // words and the not-attached chip stands on the row.
  const chip: Attachment = { id: mint(), kind: LOST_FILE_RE.test(name) ? 'file' : 'image', name, failed: true };
  return { rep: '', chip };
}

/** A lost chip's name that ends in a non-picture extension is a file; anything else (a clipped
 *  name included) reads as a picture. */
const LOST_FILE_RE = /\.(?!(?:png|jpe?g|gif|webp|bmp|svg|heic)$)[A-Za-z0-9]{1,8}$/i;

/** Stray token characters (a delimiter or id digit outside any token) never reach the wire. */
const stripStray = (s: string) => s.replace(/[\u2068\u2069\u2061-\u2064]/g, '');

/** The draft without its tokens (and without any stray token characters): what send gating,
 *  the slash test and every commit path read. */
export function stripTokens(draft: string): string {
  return stripStray((draft ?? '').replace(TOKEN_RE, ''));
}

/** Only the draft's tokens, space-separated with a trailing space: what stays in the box after
 *  a slash command (the chips are for the next message). '' when there are none. `keep` limits
 *  it to the tokens it accepts. */
export function tokensOnly(draft: string, keep?: (t: RefTokenSpan) => boolean): string {
  const spans = parseRefTokens(draft).filter((t) => !keep || keep(t));
  return spans.length ? `${spans.map((t) => draft.slice(t.start, t.end)).join(' ')} ` : '';
}

/**
 * A caret strictly inside a token goes to its FAR edge in the direction of travel (`prevCaret`
 * at or before the token's start → its end; otherwise → its start). A selection whose start or
 * end lies strictly inside a token grows to cover all of it.
 */
export function snapSelection(draft: string, start: number, end: number, prevCaret: number): { start: number; end: number } {
  const spans = parseRefTokens(draft);
  const inside = (p: number) => spans.find((t) => t.start < p && p < t.end);
  if (start === end) {
    const t = inside(start);
    if (!t) return { start, end };
    const c = prevCaret <= t.start ? t.end : t.start;
    return { start: c, end: c };
  }
  const a = inside(start);
  const b = inside(end);
  return { start: a ? a.start : start, end: b ? b.end : end };
}

/**
 * Backspace at a token's end (or Delete at its start) removes the whole token plus one adjacent
 * space (the one before it for Backspace, after it for Delete, else the other). null when the
 * caret is at no token edge, so the key does what it always did.
 */
export function deleteTokenAt(draft: string, caret: number, dir: 'backward' | 'forward'): { draft: string; caret: number; id: string } | null {
  const t = parseRefTokens(draft).find((x) => (dir === 'backward' ? x.end === caret : x.start === caret));
  if (!t) return null;
  let s = t.start;
  let e = t.end;
  const before = draft[s - 1] === ' ';
  const after = draft[e] === ' ';
  if (dir === 'backward' ? before : !after && before) s -= 1;
  else if (after) e += 1;
  return { draft: draft.slice(0, s) + draft.slice(e), caret: s, id: t.id };
}

/** Insert a token at the caret, padded with a space where the neighbour is not one; the caret
 *  lands after the token and its trailing space. */
export function insertTokenAt(draft: string, caret: number, token: string): { draft: string; caret: number } {
  const c = Math.max(0, Math.min(caret, draft.length));
  const before = draft.slice(0, c);
  const after = draft.slice(c);
  const left = before && !/\s$/.test(before) ? ' ' : '';
  const right = after.startsWith(' ') ? '' : ' ';
  const next = `${before}${left}${token}${right}${after}`;
  return { draft: next, caret: before.length + left.length + token.length + 1 };
}

/**
 * A voice take into a draft that holds chips (plan R2-2): INSERTED at `caret` (after a ↩ that is
 * right after the new chip), never replacing the draft, so the chips and any words typed before
 * the take stay. A caret that is unknown or inside a token goes after the last token. Padded with
 * a space on each side where the neighbour is not one; the caret lands after the take.
 */
export function insertTakeAt(draft: string, caret: number | null, take: string): { draft: string; caret: number } {
  const spans = parseRefTokens(draft);
  let c = caret == null ? (spans.length ? spans[spans.length - 1].end : draft.length) : Math.max(0, Math.min(caret, draft.length));
  const inside = spans.find((t) => t.start < c && c < t.end);
  if (inside) c = inside.end;
  const words = take.trim();
  if (!words) return { draft, caret: c };
  const before = draft.slice(0, c);
  const after = draft.slice(c);
  const left = before && !/\s$/.test(before) ? ' ' : '';
  const right = after && !/^\s/.test(after) ? ' ' : '';
  return { draft: `${before}${left}${words}${right}${after}`, caret: before.length + left.length + words.length };
}

interface Edit { s: number; e: number; rep: string }

function applyEdits(text: string, edits: Edit[], caret: number): { text: string; caret: number } {
  let out = '';
  let pos = 0;
  let c = caret;
  for (const ed of [...edits].sort((x, y) => x.s - y.s)) {
    out += text.slice(pos, ed.s);
    // The caret moves with the text: past an edit it shifts by the edit's delta, inside one it
    // lands after the replacement.
    if (caret >= ed.e) c += ed.rep.length - (ed.e - ed.s);
    else if (caret > ed.s) c = out.length + ed.rep.length;
    out += ed.rep;
    pos = ed.e;
  }
  out += text.slice(pos);
  return { text: out, caret: Math.max(0, Math.min(c, out.length)) };
}

/**
 * The remains of damaged tokens in a stretch with no well-formed token (autocorrect or a
 * spellcheck replace took a delimiter or digits). Starting at an FSI they reach the PDI, else the
 * last id digit, else DAMAGE_REACH characters; never past another FSI or a newline. A PDI with no
 * FSI reaches back over its digits and, within DAMAGE_REACH, to its `glyph NBSP`. Any other
 * stray token character goes on its own. Each edit names the ids its digits carried.
 */
function damageEdits(text: string, from: number, to: number): Array<Edit & { ids: string[] }> {
  const out: Array<Edit & { ids: string[] }> = [];
  const idsIn = (s: string) => (s.match(/[\u2061-\u2064]+/g) ?? []).map(decodeId);
  let i = from;
  while (i < to) {
    const ch = text[i];
    if (ch === FSI) {
      let bound = to;
      for (let j = i + 1; j < to; j++) if (text[j] === FSI || text[j] === '\n') { bound = j; break; }
      const pdi = text.indexOf(PDI, i + 1);
      let end: number;
      if (pdi >= 0 && pdi < bound) end = pdi + 1;
      else {
        let lastDigit = -1;
        for (let j = i + 1; j < bound; j++) if (DIGIT_RE.test(text[j])) lastDigit = j;
        end = lastDigit >= 0 ? lastDigit + 1 : Math.min(bound, i + DAMAGE_REACH);
      }
      out.push({ s: i, e: end, rep: '', ids: idsIn(text.slice(i, end)) });
      i = end;
      continue;
    }
    if (ch === PDI) {
      let s = i;
      while (s > from && DIGIT_RE.test(text[s - 1])) s -= 1;
      for (let j = s - 1; j >= Math.max(from, i - DAMAGE_REACH); j--) {
        if (text[j] === '\n' || text[j] === PDI || text[j] === FSI) break;
        if ((text[j] === GLYPH_NOTE || text[j] === GLYPH_REPLY || text[j] === GLYPH_BOARD) && text[j + 1] === NBSP) { s = j; break; }
        if ((text[j] === EMSP || text[j] === '\u2060') && text[j + 1] === NBSP) {
          s = j;
          while (s > from && (text[s - 1] === EMSP || text[s - 1] === '\u2060')) s -= 1;
          break;
        }
      }
      // The chip's air before its glyph goes with it.
      if (s > from && s < i && text[s - 1] === PAD) s -= 1;
      // Never reach back over an edit already made.
      const prev = out[out.length - 1];
      if (prev && s < prev.e) s = prev.e;
      out.push({ s, e: i + 1, rep: '', ids: idsIn(text.slice(s, i + 1)) });
      i += 1;
      continue;
    }
    if (DIGIT_RE.test(ch)) {
      let e = i;
      while (e < to && DIGIT_RE.test(text[e])) e += 1;
      // Digits right before a PDI belong to that PDI's remains.
      if (text[e] === PDI) { i = e; continue; }
      out.push({ s: i, e, rep: '', ids: [decodeId(text.slice(i, e))] });
      i = e;
      continue;
    }
    i += 1;
  }
  return out;
}

/**
 * The draft as the chips must stand after any edit the composer did not make itself (cut, drag,
 * autocorrect, a paste already sanitised, an external adoption). Each well-formed token is matched
 * by id to a staged token ref, an About line or an inline picture (`pending` ones are skipped:
 * their tokens are not in yet); a token
 * no ref claims becomes plain text, except a picture's token when `mint` is given: that one
 * becomes a new not-attached chip (`lost`, for the caller to stage); a damaged token's remains go whole (and its ref with them);
 * a staged ref with no token is `dropped` (the caller keeps it in `recent`). `caret` follows.
 */
export function reconcileRefs(
  draft: string, staged: readonly Attachment[], caret = draft.length, opts: { mint?: () => string; recent?: readonly Attachment[] } = {},
): { draft: string; caret: number; keep: Attachment[]; dropped: Attachment[]; lost: Attachment[]; restore: Attachment[] } {
  const abouts = staged.filter((a) => isTokenRef(a) && !a.pending);
  const byId = new Map(abouts.map((a) => [refTokenId(a), a] as const));
  const spans = parseRefTokens(draft);
  const edits: Edit[] = [];
  const keep: Attachment[] = [];
  const lost: Attachment[] = [];
  const restore: Attachment[] = [];
  const pendingIds = new Set(staged.filter((a) => isTokenRef(a) && a.pending).map(refTokenId));
  const recentById = new Map((opts.recent ?? []).filter(isTokenRef).map((a) => [refTokenId(a), a] as const));
  let pos = 0;
  for (const t of spans) {
    edits.push(...damageEdits(draft, pos, t.start));
    const att = byId.get(t.id);
    const back = !att && !pendingIds.has(t.id) ? recentById.get(t.id) : undefined;
    if (att && !keep.includes(att)) keep.push(att);
    // A chip cut and brought back (an undo) is staged again whole, path included.
    else if (back && !restore.includes(back)) restore.push(back);
    else if (!att && !pendingIds.has(t.id) && !recentById.has(t.id) && opts.mint) {
      // A picture's token whose chip is gone (its text was carried to another conversation, or
      // put back without it): a not-attached chip, never words (`unclaimed`).
      const u = unclaimed(t, opts.mint);
      if (u.chip) lost.push(u.chip);
      edits.push({ s: t.start, e: t.end, rep: u.rep });
    } else edits.push({ s: t.start, e: t.end, rep: asText(t) });
    pos = t.end;
  }
  edits.push(...damageEdits(draft, pos, draft.length));
  const dropped = abouts.filter((a) => !keep.includes(a));
  if (!edits.length) return { draft, caret, keep, dropped, lost, restore };
  const done = applyEdits(draft, edits, caret);
  return { draft: done.text, caret: done.caret, keep, dropped, lost, restore };
}

/** What a paste does to the chips. */
export interface PasteResult {
  /** The text to insert: restored tokens kept, every other token as plain text. */
  text: string;
  /** Refs whose tokens the paste brings back (from `recent`, or staged within the replaced range). */
  restore: Attachment[];
  /** Ids of staged refs to flash: a pasted copy of a chip already in the box became text. */
  flash: string[];
  /** A pasted chip would have passed the hidden MAX_MESSAGE_REFS ceiling: it became text (no notice). */
  max: boolean;
  /** Not-attached chips for pictures from another conversation (`mint` given): the caller stages them. */
  lost: Attachment[];
}

/**
 * A paste never forges a chip (plan R2-4, R3-1). A pasted token stays a chip only when (a) its
 * id and label name a ref staged in, or in `recent` for, this conversation; (b) that id is not
 * in the draft outside the replaced range `[selStart, selEnd)`, nor earlier in this paste;
 * (c) no other staged ref outside that range names the same target; (d) the chip count after
 * the paste is at most the hidden MAX_MESSAGE_REFS ceiling (About chips only: pictures have their own cap). Evaluated
 * token by token, in order.
 */
export function sanitizePaste(
  pasted: string,
  ctx: { draft: string; selStart: number; selEnd: number; staged: readonly Attachment[]; recent: readonly Attachment[]; mint?: () => string },
): PasteResult {
  const spans = parseRefTokens(pasted);
  const outsideSpans = parseRefTokens(ctx.draft).filter((t) => t.end <= ctx.selStart || t.start >= ctx.selEnd);
  const outsideIds = new Set(outsideSpans.map((t) => t.id));
  const abouts = ctx.staged.filter(isTokenRef);
  const outsideRefs = abouts.filter((a) => a.pending || outsideIds.has(refTokenId(a)));
  const takenKeys = new Set(outsideRefs.map(refKey).filter(Boolean) as string[]);
  const candidates = [...abouts, ...ctx.recent.filter(isTokenRef)];
  const isAbout = new Set(abouts.filter((a) => a.kind === 'about').map(refTokenId));
  let count = outsideSpans.filter((t) => isAbout.has(t.id)).length + abouts.filter((a) => a.kind === 'about' && a.pending).length;
  const seen = new Set<string>();
  const restore: Attachment[] = [];
  const lost: Attachment[] = [];
  const flash: string[] = [];
  let max = false;
  let text = '';
  let pos = 0;
  for (const t of spans) {
    text += stripStray(pasted.slice(pos, t.start));
    pos = t.end;
    const cand = candidates.find((a) => refTokenId(a) === t.id && refLabel(a) === t.label);
    const key = cand ? refKey(cand) : null;
    const dup = !cand || outsideIds.has(t.id) || seen.has(t.id) || (!!key && takenKeys.has(key));
    if (dup) {
      const same = abouts.find((a) => refTokenId(a) === t.id) ?? (key ? outsideRefs.find((a) => refKey(a) === key) : undefined);
      if (same && !flash.includes(same.id)) flash.push(same.id);
      // A chip from no ref of this conversation (cut in another chat) and not a copy of one
      // already here: a picture stays a not-attached chip (`unclaimed`), never words. A copy of a
      // chip already in the box reads as text: its picture goes once.
      if (!cand && !same && !outsideIds.has(t.id) && !seen.has(t.id)) {
        const u = unclaimed(t, ctx.mint);
        if (u.chip) { lost.push(u.chip); seen.add(t.id); }
        text += u.rep;
        continue;
      }
      text += asText(t);
      continue;
    }
    if (cand.kind === 'about' && count + 1 > MAX_MESSAGE_REFS) { max = true; text += asText(t); continue; }
    if (cand.kind === 'about') count += 1;
    seen.add(t.id);
    if (key) takenKeys.add(key);
    restore.push(cand);
    text += pasted.slice(t.start, t.end);
  }
  text += stripStray(pasted.slice(pos));
  return { text, restore, flash, max, lost };
}

/** What a chip reads for a ref the window reads back from a sent message. */
export interface RefLabelWords {
  /** An open question's row ("a question"); `label` may name it better. */
  question: string;
  /** Before a reply to the Super's message ("Super:"). */
  super: string;
  /** Before a reply to his own message ("You:"). */
  own: string;
  /** Before a passage of a stage card ("Card:"). */
  card: string;
}
export const REF_LABEL_WORDS_EN: RefLabelWords = { question: 'a question', super: 'Super:', own: 'You:', card: 'Card:' };

/** The chip's name for what a sent part is about (the words, before `refLabel` clips them). */
export function refNameFor(about: MessageAbout, words: RefLabelWords = REF_LABEL_WORDS_EN): string {
  if (about.kind === 'reply') return `${about.from === 'super' ? words.super : words.own} ${about.quote}`;
  if (about.kind === 'card') return `${words.card} ${about.quote}`;
  if (about.kind === 'note') return about.line ?? '';
  return words.question;
}

/** A line he typed that would read as a header carries a leading U+200B on the wire; read back,
 *  the mark goes, and the next send puts it back. */
const NEUTRALISED_RE = /(^|\n)\u200B(?=\[(?:About agenda line |About card @card:|Reply to message ref=))/g;

/**
 * A sent message back as a draft with chips (the inverse of `composeOutgoing`, D3): ↑ recall and
 * the rewind prefill, so raw header text never appears in the box. Every header becomes a staged
 * ref (`mint` gives its attachment id) and its token stands where the header stood; the words keep
 * their place. Idempotent: a draft with tokens and no header lines comes back unchanged.
 */
export function draftFromMessage(
  message: string,
  opts: {
    mint: () => string; words?: RefLabelWords; label?: (about: MessageAbout) => string | undefined; fits?: (label: string) => boolean;
    /** What the stage knows of a card (its kind, a picture card's picture), for its chip. */
    card?: (id: string) => { kind: string; img?: string } | null;
  },
): { draft: string; refs: Attachment[] } {
  const raw = typeof message === 'string' ? message : '';
  // A stage card he named comes back as its chip too (owner 2026-10-31), never its raw words.
  const cards = cardChipsIn(raw, opts);
  const text = cards.draft;
  const heads = aboutHeads(text);
  if (!heads.length) return { draft: text.replace(NEUTRALISED_RE, '$1'), refs: cards.refs };
  const refs: Attachment[] = [];
  const pieces: string[] = [];
  const pre = text.slice(0, heads[0].at).replace(/\n+$/, '');
  if (pre.trim()) pieces.push(pre);
  heads.forEach((h, i) => {
    const block = text.slice(h.at, h.end);
    const about = splitAbout(block).about;
    const next = i + 1 < heads.length ? heads[i + 1].at : text.length;
    const words = text.slice(h.end, next).replace(/^\n+/, '').replace(/\n+$/, '');
    if (about) {
      const named: Attachment = { id: opts.mint(), kind: 'about', name: opts.label?.(about) ?? refNameFor(about, opts.words), text: block };
      const att: Attachment = { ...named, chip: refLabel(named, opts.fits) };
      refs.push(att);
      pieces.push(refToken(att));
    } else pieces.push(block);
    if (words.trim()) pieces.push(words);
  });
  return { draft: pieces.join(' ').replace(NEUTRALISED_RE, '$1'), refs: [...cards.refs, ...refs] };
}

/** Each `@card:<id> “<title>”` in a sent text as a card chip's token (its words kept as the chip's
 *  `text`, so a send writes them back unchanged). */
function cardChipsIn(
  text: string,
  opts: { mint: () => string; fits?: (label: string) => boolean; card?: (id: string) => { kind: string; img?: string } | null },
): { draft: string; refs: Attachment[] } {
  // Never inside a reference block (a reply's quote may hold a card's words): those stay as sent.
  const heads = aboutHeads(text);
  const found = cardMentions(text).filter((m) => !heads.some((h) => m.start < h.end && m.end > h.at));
  if (!found.length) return { draft: text, refs: [] };
  const refs: Attachment[] = [];
  let draft = '';
  let pos = 0;
  for (const m of found) {
    const info = opts.card?.(m.id) ?? null;
    const named: Attachment = {
      id: opts.mint(), kind: 'card', name: m.title || m.id, text: text.slice(m.start, m.end), inline: true,
      ...(info ? { cardKind: info.kind } : {}), ...(info?.img ? { url: info.img } : {}),
    };
    const att: Attachment = { ...named, chip: refLabel(named, opts.fits) };
    refs.push(att);
    draft += text.slice(pos, m.start) + refToken(att);
    pos = m.end;
  }
  return { draft: draft + text.slice(pos), refs };
}

// ── Copy and cut between composers ──────────────────────────────────────────────────────
// A chip is an invisible token in the text; WHAT it is (path, block, kind) lives in the
// conversation's scratch store. A plain-text copy carried only the token, which no other
// conversation can read: it came back as words, or as a "not attached" chip. So a copy that
// holds chips also writes this MIME type (the selected text plus the refs behind its tokens),
// and a paste in another composer stages them again. `text/plain` stays readable for anywhere
// else (Notes, Slack): the chips as their glyph and name, never invisible characters.

const COPY_KINDS: readonly string[] = ['image', 'video', 'voice', 'file', 'folder', 'ref', 'element', 'about', 'card'];
const COPY_FIELDS = ['kind', 'name', 'url', 'path', 'text', 'size', 'note', 'inline', 'chip', 'cardKind', 'comment', 'ms'] as const;
/** The kinds drawn on the row above the words (composerScratch `isRowChip`, kept here without
 *  the import: the scratch module imports this one). */
const ROW_KINDS: readonly string[] = ['image', 'video', 'voice', 'file', 'folder'];
/** Only the fields a chip is made of, whatever else the payload held. A voice chip only with its
 *  words (its take by ref when it has one): a copy never carries a recording still on its way. */
const pick = (src: Attachment): Attachment => {
  const out: Record<string, unknown> = {};
  for (const f of COPY_FIELDS) if (src[f] !== undefined) out[f] = src[f];
  if (typeof out.comment === 'string') out.comment = (out.comment as string).slice(0, 2000);
  const v = src.voice;
  if (src.kind === 'voice' && v && v.state === 'done' && typeof v.words === 'string' && v.words.trim()) {
    out.voice = { ms: typeof v.ms === 'number' && Number.isFinite(v.ms) ? v.ms : 0, state: 'done', words: v.words, ...(typeof v.ref === 'string' ? { ref: v.ref } : {}) };
  }
  return out as unknown as Attachment;
};
/** A row chip a copy can carry: it reached disk (a path), or a voice note with its words. */
const rowCopyable = (a: Attachment): boolean =>
  ROW_KINDS.includes(a.kind) && (a.kind === 'voice' ? a.voice?.state === 'done' && !!a.voice.words?.trim() : !!a.path);

const STASH = 'dreamcontext-clip';
/** The copy's content stays in THIS origin's storage; the clipboard carries only its one-time id. A
 *  page of another origin can write the clipboard type but never this storage, so no chip is forged. */
export function stashCopy(stash: string): void { try { localStorage.setItem(STASH, stash); } catch { /* storage refused: the plain words still travel */ } }
/** The stash a clipboard payload names, or null (another origin's, an old one, none). */
export function readStash(data: string): string | null {
  try {
    const id = (JSON.parse(data) as { id?: unknown })?.id;
    const st = localStorage.getItem(STASH);
    return typeof id === 'string' && st && (JSON.parse(st) as { id?: unknown }).id === id ? st : null;
  } catch { return null; }
}

/** The clipboard type only a dreamcontext composer reads. */
export const COMPOSER_CLIP_TYPE = 'application/x-dreamcontext-composer';

/** What a copy of `[start, end)` puts on the clipboard; null when the range holds no chip (the
 *  browser's own copy is then right). `row`: the chips on the row above the words, carried when
 *  the selection is the whole message (they are not in its text). */
export function copyPayload(
  draft: string, start: number, end: number, known: readonly Attachment[], row: readonly Attachment[] = [],
): { plain: string; data: string; stash: string } | null {
  const raw = draft.slice(start, end);
  const spans = parseRefTokens(raw);
  const rowRefs = row.filter(rowCopyable);
  if (!spans.length && !rowRefs.length) return null;
  const byId = new Map(known.filter(isTokenRef).map((a) => [refTokenId(a), a] as const));
  const refs: Attachment[] = [];
  let plain = '';
  let pos = 0;
  for (const t of spans) {
    plain += stripStray(raw.slice(pos, t.start));
    const att = byId.get(t.id);
    // A picture or file carries its path in the words too: where the dreamcontext type cannot be
    // read (another origin, another app), the agent still reaches the file.
    plain += att ? `${t.glyph === GLYPH_IMAGE ? '🖼' : t.glyph} ${(att.name || t.label).replace(/\s+/g, ' ')}${att.path && att.kind !== 'about' ? ` (${att.path})` : ''}` : asText(t);
    if (att && !refs.includes(att)) refs.push(att);
    pos = t.end;
  }
  plain += stripStray(raw.slice(pos));
  // The row's chips in the readable words too, one a line after his words (a voice note: its words).
  for (const a of rowRefs) {
    const line = a.kind === 'voice'
      ? `🎙 ${(a.voice?.words ?? '').replace(/\s+/g, ' ')}`
      : `${a.kind === 'image' ? '🖼' : a.kind === 'video' ? '🎞' : a.kind === 'folder' ? '📁' : '📄'} ${(a.name || '').replace(/\s+/g, ' ')} (${a.path})`;
    plain += `${plain.trim() ? '\n' : ''}${line}${a.comment ? `\n${a.comment}` : ''}`;
  }
  // A blob: preview dies with its conversation; the path is what a paste draws from.
  // `tid`: the token id as THIS window wrote it (the id's nonce differs per window).
  const clean = refs.map(({ url, uploading, pending, flash, ...rest }) => ({ ...rest, tid: refTokenId(rest), ...(url && !url.startsWith('blob:') ? { url } : {}) }));
  const rowClean = rowRefs.map((a) => { const out = pick(a); delete (out as { url?: string }).url; return out; });
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  return { plain, data: JSON.stringify({ v: 2, id }), stash: JSON.stringify({ v: 2, id, raw, refs: clean, ...(rowClean.length ? { row: rowClean } : {}) }) };
}

/**
 * A copied payload read in THIS conversation: every token this conversation does not know (staged
 * or in `recent`) gets a new attachment under a new id, its token rewritten to match, so the paste
 * path takes it like a chip that was cut here. A picture or file with no path (its bytes never
 * landed) is left as it is: it reads as a "not attached" chip. Null: not a payload.
 */
export function adoptCopied(
  data: string, known: readonly Attachment[], mint: () => string,
): { text: string; adopted: Attachment[] } | null {
  // `data` is the stash (`readStash`), never the clipboard's own bytes.
  let p: { v?: number; raw?: unknown; refs?: unknown; row?: unknown };
  try { p = JSON.parse(data); } catch { return null; }
  if (p?.v !== 2 || typeof p.raw !== 'string' || !Array.isArray(p.refs)) return null;
  const raw = p.raw;
  const have = new Set(known.filter(isTokenRef).map(refTokenId));
  const srcById = new Map<string, Attachment>();
  for (const r of p.refs as Array<Attachment & { tid?: string }>) {
    if (r && typeof r.tid === 'string' && COPY_KINDS.includes(r.kind)) srcById.set(r.tid, r);
  }
  const adopted: Attachment[] = [];
  const made = new Map<string, Attachment>();
  let text = '';
  let pos = 0;
  for (const t of parseRefTokens(raw)) {
    text += raw.slice(pos, t.start);
    pos = t.end;
    const src = srcById.get(t.id);
    const usable = src && !have.has(t.id) && (src.kind === 'about' || src.kind === 'card' || !!src.path || !!src.text);
    if (!usable) { text += raw.slice(t.start, t.end); continue; }
    let att = made.get(t.id);
    // A photo, a video, a file or a folder (a copy from before the row): a chip on the row, its
    // token out of the words.
    const row = src.kind === 'image' || src.kind === 'video' || src.kind === 'file' || src.kind === 'folder';
    if (!att) {
      att = row
        ? { ...pick(src), id: mint(), inline: undefined, pending: false }
        : { ...pick(src), id: mint(), inline: src.kind === 'about' ? src.inline : true, pending: false, chip: t.label };
      made.set(t.id, att);
      adopted.push(att);
    }
    if (!row) text += refToken(att);
  }
  text += raw.slice(pos);
  // The row's chips (a whole message copied): each on this row under a new id, its note with it;
  // one this box already holds (same file, same take) is not added twice.
  if (Array.isArray(p.row)) {
    for (const r of p.row as Attachment[]) {
      if (!r || typeof r !== 'object' || typeof r.kind !== 'string' || typeof r.name !== 'string') continue;
      const att = pick(r);
      if (!rowCopyable(att)) continue;
      const dup = known.some((k) => k.kind === att.kind && (att.kind === 'voice'
        ? !!k.voice && k.voice.words === att.voice?.words && k.voice.ref === att.voice?.ref
        : k.path === att.path));
      if (dup) continue;
      const made2: Attachment = { ...att, id: mint(), pending: false };
      delete made2.url;
      adopted.push(made2);
    }
  }
  return { text, adopted };
}
