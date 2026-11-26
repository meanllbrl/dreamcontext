/**
 * Comments by a live-link guest (wb-paylasim-yetki G9, W2). The board's comments file is the one
 * W3 keeps beside the board (`<slug>.comments.json`, comments.ts); a guest writes it only through
 * {@link mutateComments}, under the board lock, with a `guard` the server route passes in that
 * re-checks the link (open, session alive, level allows) INSIDE the lock, so a level lowered or a
 * link closed while the body was read writes nothing.
 *
 * What a guest may do: leave a comment (on the board or on an element it sees), reply in a
 * thread, resolve and reopen. Never delete or edit any comment (its own included), never name an
 * author: the server stamps `{author: <session name>, by: 'guest'}`. Text is plain: one paragraph
 * of 1-2000 characters, control and bidi-override characters taken out (a guest's words reach the
 * owner's terminal through `whiteboard comments list`). A guest write stops at
 * {@link GUEST_COMMENTS_MAX_BYTES}, half the file's cap, so the owner always has room.
 *
 * What a guest reads: {@link guestCommentView}, field by field (never a whole record), so a field a
 * later version adds to a comment never reaches a guest by default. The owner is named as the
 * share names them (the first name the guest page already shows), never the brain's full name or
 * the Mac's login name; a pin on an element the guest's scene does not show keeps its place but
 * not the element's id.
 */
import { readWhiteboard } from './store.js';
import { guestScene, type GuestAccess } from './guest-view.js';
import { mutateComments, newCommentId, type BoardComment, type CommentReply } from './comments.js';

export const GUEST_COMMENT_TEXT_MAX = 2_000;
/** A guest write may not take the comments file past this (the file's own cap is 2 MB). */
export const GUEST_COMMENTS_MAX_BYTES = 1024 * 1024;
const COMMENT_ID_RE = /^c[0-9a-z]{6,24}$/;
const ELEMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COORD_MAX = 1e7;
/** Code point ranges taken out of a guest's words: C0 but tab and newline, DEL, C1, the line and
 *  paragraph separators, bidi marks (the Arabic letter mark too), overrides and isolates, and the
 *  invisible zero-width space, word joiner and BOM (by number, so no editor eats them). ZWJ and
 *  ZWNJ stay: emoji and some scripts need them. */
const TEXT_BAD: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f], [0x061c, 0x061c], [0x200b, 0x200b], [0x200e, 0x200f], [0x2028, 0x2029],
  [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x2069], [0xfeff, 0xfeff],
];
const textOk = (ch: string): boolean => {
  const cp = ch.codePointAt(0)!;
  return !TEXT_BAD.some(([a, b]) => cp >= a && cp <= b);
};

/** A guest comment's words, cleaned; null when nothing is left or it is over the cap. */
export function cleanGuestText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const kept = [...raw.normalize('NFC').replace(/\r\n?/g, '\n')].filter(textOk).join('');
  const t = kept.replace(/\n{3,}/g, '\n\n').trim();
  if (!t || [...t].length > GUEST_COMMENT_TEXT_MAX) return null;
  return t;
}

/** A guest's refusal: 400 with the code as the answer (404 for `not_found`). */
export class GuestCommentRefusal extends Error {
  constructor(readonly code: 'bad_comment' | 'bad_place' | 'bad_action' | 'not_found') { super(code); }
}

export interface GuestReplyView { id: string; author: string; by: BoardComment['by']; at: string; text: string }
export interface GuestCommentView {
  id: string; author: string; by: BoardComment['by']; at: string; x: number; y: number;
  elementId?: string; ox?: number; oy?: number; text: string; resolvedAt?: string; replies: GuestReplyView[];
}

/** What the projection needs beside a comment: the owner's name as the share shows it, the element ids the guest sees. */
export interface GuestViewContext { owner: string | null; visible: ReadonlySet<string> }

/** The name a guest reads for the owner when the share carries none. */
export const GUEST_OWNER_FALLBACK = 'Pano sahibi';

/** The guest's view context for one board at one level (reads the board once). */
export function guestViewContext(root: string, slug: string, access: GuestAccess, owner: string | null): GuestViewContext {
  const visible = new Set(guestScene(readWhiteboard(root, slug).board.elements, access).filter((e) => e.isDeleted !== true).map((e) => e.id));
  return { owner, visible };
}

const authorFor = (m: { author: string; by: BoardComment['by'] }, ctx: GuestViewContext): string =>
  (m.by === 'owner' ? ctx.owner || GUEST_OWNER_FALLBACK : m.author);

const replyView = (r: CommentReply, ctx: GuestViewContext): GuestReplyView => ({ id: r.id, author: authorFor(r, ctx), by: r.by, at: r.at, text: r.text });

/** What a guest sees of one comment: named fields only. */
export function guestCommentView(c: BoardComment, ctx: GuestViewContext): GuestCommentView {
  const out: GuestCommentView = { id: c.id, author: authorFor(c, ctx), by: c.by, at: c.at, x: c.x, y: c.y, text: c.text, replies: c.replies.map((r) => replyView(r, ctx)) };
  if (c.elementId && ctx.visible.has(c.elementId)) { out.elementId = c.elementId; out.ox = c.ox ?? 0; out.oy = c.oy ?? 0; }
  if (c.resolvedAt) out.resolvedAt = c.resolvedAt;
  return out;
}

const coord = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= COORD_MAX ? v : null);

export interface GuestCommentInput { text?: unknown; x?: unknown; y?: unknown; elementId?: unknown; ox?: unknown; oy?: unknown }

/**
 * Leave a guest comment. A pin on an element needs an element the guest's own scene shows at this
 * level (never a hidden or deleted one); its place is then the element's top-left + (ox, oy).
 * `guard` runs inside the lock before anything is written.
 */
export async function addGuestComment(
  root: string, slug: string, input: GuestCommentInput, who: { name: string; access: GuestAccess; owner: string | null }, guard: () => void,
): Promise<GuestCommentView> {
  const text = cleanGuestText(input.text);
  if (text === null) throw new GuestCommentRefusal('bad_comment');
  let x = coord(input.x);
  let y = coord(input.y);
  let anchor: Pick<BoardComment, 'elementId' | 'ox' | 'oy'> = {};
  if (input.elementId !== undefined && input.elementId !== null && input.elementId !== '') {
    if (typeof input.elementId !== 'string' || !ELEMENT_ID_RE.test(input.elementId)) throw new GuestCommentRefusal('bad_place');
    const id = input.elementId;
    const el = guestScene(readWhiteboard(root, slug).board.elements, who.access).find((e) => e.id === id && e.isDeleted !== true);
    if (!el) throw new GuestCommentRefusal('bad_place');
    const ex = coord(el.x) ?? 0;
    const ey = coord(el.y) ?? 0;
    if (x === null || y === null) { x = ex + (coord(el.width) ?? 0); y = ey; }
    anchor = { elementId: id, ox: coord(input.ox) ?? x - ex, oy: coord(input.oy) ?? y - ey };
  }
  if (x === null || y === null) throw new GuestCommentRefusal('bad_place');
  const comment: BoardComment = { id: newCommentId(), author: who.name, by: 'guest', at: new Date().toISOString(), x, y, ...anchor, text, replies: [] };
  const ctx: GuestViewContext = { owner: who.owner, visible: new Set(anchor.elementId ? [anchor.elementId] : []) };
  return mutateComments(root, slug, (list) => {
    guard();
    return { list: [...list, comment], out: guestCommentView(comment, ctx) };
  }, { maxBytes: GUEST_COMMENTS_MAX_BYTES });
}

export type GuestCommentAction = 'reply' | 'resolve' | 'reopen';

/** Reply, resolve or reopen one comment. An unknown id is `not_found`. */
export async function actOnGuestComment(
  root: string, slug: string, id: string, body: { action?: unknown; text?: unknown }, who: { name: string; access: GuestAccess; owner: string | null }, guard: () => void,
): Promise<GuestCommentView> {
  if (!COMMENT_ID_RE.test(id)) throw new GuestCommentRefusal('not_found');
  const action = body.action;
  if (action !== 'reply' && action !== 'resolve' && action !== 'reopen') throw new GuestCommentRefusal('bad_action');
  const text = action === 'reply' ? cleanGuestText(body.text) : null;
  if (action === 'reply' && text === null) throw new GuestCommentRefusal('bad_comment');
  const ctx = guestViewContext(root, slug, who.access, who.owner);
  return mutateComments(root, slug, (list) => {
    guard();
    const c = list.find((x) => x.id === id);
    if (!c) throw new GuestCommentRefusal('not_found');
    if (action === 'reply') {
      c.replies = [...c.replies, { id: newCommentId(), author: who.name, by: 'guest', at: new Date().toISOString(), text: text! }];
      return { list, out: guestCommentView(c, ctx) };
    }
    const resolve = action === 'resolve';
    if (Boolean(c.resolvedAt) === resolve) return { list: null, out: guestCommentView(c, ctx) };
    if (resolve) c.resolvedAt = new Date().toISOString();
    else delete c.resolvedAt;
    return { list, out: guestCommentView(c, ctx) };
  }, { maxBytes: GUEST_COMMENTS_MAX_BYTES });
}

