import { createHash } from 'node:crypto';
import { widgetPayloadOf, pageRefKind, type WhiteboardElement } from './widgets.js';

/**
 * What memory recall reads from a board: the words a person put on it, never the scene.
 *
 * `## Text Elements` (what {@link extractExcalidrawText} indexes for a knowledge-folder board)
 * only carries live text and widget TITLES — a note's markdown, a todo's items, a wiki card's
 * pages and an HTML block's prose all live in `customData.dc` and would stay unsearchable.
 * This walks the parsed elements instead:
 *
 *   - text elements: `originalText` (pre-wrap), frames: their `name`
 *   - every widget: title, tag, ref, url
 *   - note: markdown · todo: item texts · wiki: section titles + page labels/refs
 *   - html: the visible text (script/style dropped, tags stripped), capped per block
 *
 * Deleted elements (tombstones are kept forever) are skipped — an erased card must not be
 * what recall finds. Coordinates, ids, colours and sizes never enter: JSON-only terms must not
 * score, the same rule the knowledge-board extractor holds.
 */

/** One HTML block's text cap: an embedded report must not drown the board's own words. */
export const MAX_HTML_TEXT = 1500;
/** Whole-board cap, so one huge board cannot dominate document length stats. */
export const MAX_BOARD_TEXT = 20_000;

export interface WhiteboardRecallText {
  body: string;
  /** Knowledge/task/insight slugs the board's cards and wiki pages point at — fed to recall as [[links]]. */
  refs: string[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Visible text of an HTML block: no script/style bodies, no tags, entities decoded, whitespace folded. */
export function htmlVisibleText(html: string): string {
  return html
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** What one element gives recall: its lines in order, its group tag and its recall identities. */
export interface ElementRecall {
  lines: string[];
  tag: string | null;
  refs: string[];
}

/**
 * The ONE definition of what recall reads from an element (wb-paylasim-yetki G10): the board's
 * recall body and the guest-text mark are both built from it, so a mark covers exactly the text
 * recall would read, whatever the element's type.
 */
export function elementRecall(el: WhiteboardElement): ElementRecall {
  const lines: string[] = [];
  const refs: string[] = [];
  let tag: string | null = null;
  const push = (s: string) => { if (s) lines.push(s); };
  if (el.isDeleted === true) return { lines, tag, refs };
  if (el.type === 'text') {
    push(str(el.originalText) || str(el.text));
    return { lines, tag, refs };
  }
  if (el.type === 'frame' || el.type === 'magicframe') push(str(el.name));

  const dc = widgetPayloadOf(el);
  if (!dc) return { lines, tag, refs };
  push(str(dc.title));
  if (str(dc.tag)) tag = str(dc.tag);
  const ref = str(dc.ref);
  if (ref) {
    push(ref);
    // Only a bare slug is a recall identity; a page card's file path is not.
    if (dc.kind === 'task' || dc.kind === 'insight' || (dc.kind === 'knowledge' && pageRefKind(ref) === 'knowledge')) {
      refs.push(ref);
    }
  }
  push(str(dc.url));
  push(str(dc.markdown));
  if (Array.isArray(dc.items)) {
    for (const item of dc.items) push(str(item?.text));
  }
  if (Array.isArray(dc.sections)) {
    for (const section of dc.sections) {
      push(str(section?.title));
      for (const page of Array.isArray(section?.pages) ? section.pages : []) {
        push(str(page?.label));
        const pageRef = str(page?.ref);
        push(pageRef);
        if (pageRefKind(pageRef) === 'knowledge') refs.push(pageRef);
      }
    }
  }
  if (typeof dc.html === 'string') push(htmlVisibleText(dc.html).slice(0, MAX_HTML_TEXT));
  return { lines, tag, refs };
}

/** An element's recall text as one string (its lines, then its tag). Empty: nothing to read. */
export function elementRecallText(el: WhiteboardElement): string {
  const r = elementRecall(el);
  return (r.tag ? [...r.lines, r.tag] : r.lines).join('\n');
}

/** The first 16 hex of sha256 of a recall text: the `<h>` of a `<id>:<h>` guest-text mark. */
export function recallTextHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

/** The frontmatter key holding the guest-text marks (G10). */
export const GUEST_TEXT_KEY = 'guest-text';
export const GUEST_MARK_RE = /^[A-Za-z0-9_-]{1,64}:[0-9a-f]{16}$/;

/** The board's guest-text marks, read from its frontmatter value (anything off shape is ignored). */
export function readGuestMarks(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const m of raw) if (typeof m === 'string' && GUEST_MARK_RE.test(m)) out.add(m);
  return out;
}

/** True when the element's current recall text is one a guest wrote (its id and hash are marked). */
export function isGuestText(el: WhiteboardElement, marks: ReadonlySet<string>): boolean {
  if (marks.size === 0) return false;
  const text = elementRecallText(el);
  return text !== '' && marks.has(`${el.id}:${recallTextHash(text)}`);
}

/**
 * The board's recall body. `guestMarks` (the board's `guest-text`) leaves out every element whose
 * current text a guest wrote, with its tag and refs; without marks the output is today's.
 */
export function whiteboardRecallText(elements: readonly WhiteboardElement[], guestMarks: ReadonlySet<string> = new Set()): WhiteboardRecallText {
  const lines: string[] = [];
  const refs = new Set<string>();
  // A group tag rides on every card in the group; written once so it does not inflate tf.
  const tags = new Set<string>();

  for (const el of elements) {
    if (el.isDeleted === true) continue;
    if (isGuestText(el, guestMarks)) continue;
    const r = elementRecall(el);
    lines.push(...r.lines);
    if (r.tag) tags.add(r.tag);
    for (const ref of r.refs) refs.add(ref);
  }

  lines.push(...tags);
  let body = lines.join('\n');
  if (body.length > MAX_BOARD_TEXT) body = body.slice(0, MAX_BOARD_TEXT);
  return { body, refs: [...refs] };
}
