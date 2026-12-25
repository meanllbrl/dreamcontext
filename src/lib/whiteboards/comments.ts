import { createHash, randomBytes } from 'node:crypto';
import { settledMtime } from '../file-identity.js';
import { lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { agentText } from './text-guard.js';
import { safeChildPath } from '../../server/safe-path.js';
import { realPath } from '../real-path.js';
import { listWhiteboards, readWhiteboard, resolveWhiteboardPath, withBoardLock } from './store.js';
import { designRoleOf } from './design.js';
import { keepCommentPictures, readPictureIds } from './comment-pictures.js';
import { WhiteboardNotFoundError, WhiteboardTooLargeError, WhiteboardValidationError } from './errors.js';

/**
 * Board comments (whiteboard Tur 2, rapor §R2): a pin on the board or on one element, a thread
 * of replies, resolved or open. They live BESIDE the drawing, never inside it:
 * `whiteboards/<slug>/<slug>.comments.json`, so a comment never changes the board's bytes, its
 * rev or its sync. Every write goes through the board's own lock (the same lock the board and
 * the board exchange take), the file is never followed through a symlink and its realpath must
 * stay inside the board's folder. A two-sided edit is merged record by record by
 * {@link mergeCommentsJson}: two people commenting at once both keep theirs.
 */
export const COMMENTS_SUFFIX = '.comments.json';
/** One comment or reply. Long enough for a paragraph; a pasted document belongs in a note. */
export const COMMENT_TEXT_MAX = 4_000;
/** The whole file. Bounded by its bytes, never by how many comments a board holds. */
export const COMMENTS_FILE_MAX_BYTES = 2 * 1024 * 1024;
const AUTHOR_MAX = 80;
const ID_RE = /^c[0-9a-z]{6,24}$/;
const ELEMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COORD_MAX = 1e7;

/** Who wrote it: the owner from the app, an agent from the CLI, a live-link guest (wb-paylasim-yetki G9). */
export type CommentBy = 'owner' | 'agent' | 'guest';

export interface CommentReply {
  id: string;
  author: string;
  by: CommentBy;
  at: string;
  text: string;
  /** Pictures left with it: file ids in the board's `files/` (comment-pictures.ts). */
  pictures?: string[];
  /** An agent's note of what the owner answered in chat (it counts as his answer). */
  ownerAnswer?: true;
}

export interface BoardComment {
  id: string;
  author: string;
  by: CommentBy;
  at: string;
  /** Where the pin sits on the board (scene coordinates), and where it stays if its element goes. */
  x: number;
  y: number;
  /** The element the pin rides on: it sits at the element's top-left + (ox, oy). */
  elementId?: string;
  ox?: number;
  oy?: number;
  /** The device size a prototype comment was left at (the Design tab draws only that size's pins). */
  size?: CommentSize;
  /**
   * Studio assets only (C2 studio): a region box from (x, y) in the asset's own pixels, the second
   * of a video it was left at (ms), the version it was left on, and the layer it is about (P3).
   */
  w?: number;
  h?: number;
  t?: number;
  version?: number;
  layer?: string;
  /** Studio part and theme comments (C2 takvim): the specimen it was left on, the token row it is about. */
  scheme?: CommentScheme;
  token?: string;
  text: string;
  /** Pictures left with it: file ids in the board's `files/` (comment-pictures.ts). */
  pictures?: string[];
  resolvedAt?: string;
  /** When it was last reopened (a Studio version from before it settles nothing). */
  reopenedAt?: string;
  replies: CommentReply[];
}

/** The Studio fields of a comment (C2 studio): every one optional, each checked on read and write. */
export type CommentPlace = Pick<BoardComment, 'w' | 'h' | 't' | 'version' | 'layer' | 'scheme' | 'token'>;
export type CommentScheme = 'light' | 'dark';
const LAYER_RE = /^[a-z0-9_-]{1,64}$/;
const TOKEN_RE = /^[a-z0-9-]{1,64}$/;
/** Write-time bound of a Studio place on a flow or system board (C2 takvim): a design is never wider or taller. */
const PLACE_MAX = 20_000;
/** Every field a comment's place may carry; the role gate decides which a board takes. */
const PLACE_KEYS = ['w', 'h', 't', 'version', 'layer', 'scheme', 'token'] as const;
/** A day: no video is longer; a `t` past it is not a second of one. */
const T_MAX_MS = 24 * 3600 * 1000;

/** The Studio fields of `raw`, each kept only when valid (a size > 0, 0 ≤ t ≤ 24 h, version ≥ 1). */
export function readPlace(raw: Record<string, unknown>): CommentPlace {
  const out: CommentPlace = {};
  const pos = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= COORD_MAX ? v : null;
  const w = pos(raw.w);
  const h = pos(raw.h);
  if (w !== null && h !== null) { out.w = w; out.h = h; }
  if (typeof raw.t === 'number' && Number.isFinite(raw.t) && raw.t >= 0 && raw.t <= T_MAX_MS) out.t = Math.round(raw.t);
  if (typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version >= 1 && raw.version <= 1e6) out.version = raw.version;
  if (typeof raw.layer === 'string' && LAYER_RE.test(raw.layer)) out.layer = raw.layer;
  if (raw.scheme === 'light' || raw.scheme === 'dark') out.scheme = raw.scheme;
  if (typeof raw.token === 'string' && TOKEN_RE.test(raw.token)) out.token = raw.token;
  return out;
}

export const COMMENT_SIZES = ['phone', 'tablet', 'desktop'] as const;
export type CommentSize = (typeof COMMENT_SIZES)[number];
function readSize(raw: unknown): CommentSize | null {
  return typeof raw === 'string' && (COMMENT_SIZES as readonly string[]).includes(raw) ? raw as CommentSize : null;
}

// ─── reading ──────────────────────────────────────────────────────────────

function isoOr(raw: unknown, fallback: string | null): string | null {
  if (typeof raw !== 'string') return fallback;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback;
}

function num(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) <= COORD_MAX ? raw : null;
}

function cleanText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/\r\n?/g, '\n').trim();
  return t ? t.slice(0, COMMENT_TEXT_MAX) : null;
}

function cleanAuthor(raw: unknown): string {
  const t = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, AUTHOR_MAX) : '';
  return t || 'Someone';
}

function readBy(raw: unknown): CommentBy {
  return raw === 'agent' || raw === 'guest' ? raw : 'owner';
}

/** The field as it is stored: absent when there is none, so an old comment's bytes never change. */
const withPictures = (ids: string[]): { pictures?: string[] } => (ids.length ? { pictures: ids } : {});

function readReply(raw: unknown): CommentReply | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const text = cleanText(r.text);
  const at = isoOr(r.at, null);
  if (typeof r.id !== 'string' || !ID_RE.test(r.id) || text === null || at === null) return null;
  const by = readBy(r.by);
  return { id: r.id, author: cleanAuthor(r.author), by, at, text, ...(r.ownerAnswer === true && by === 'agent' ? { ownerAnswer: true as const } : {}), ...withPictures(readPictureIds(r.pictures)) };
}

function readComment(raw: unknown): BoardComment | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const text = cleanText(r.text);
  const at = isoOr(r.at, null);
  const x = num(r.x);
  const y = num(r.y);
  if (typeof r.id !== 'string' || !ID_RE.test(r.id) || text === null || at === null || x === null || y === null) return null;
  const out: BoardComment = { id: r.id, author: cleanAuthor(r.author), by: readBy(r.by), at, x, y, text, replies: [] };
  if (typeof r.elementId === 'string' && ELEMENT_ID_RE.test(r.elementId)) {
    out.elementId = r.elementId;
    out.ox = num(r.ox) ?? 0;
    out.oy = num(r.oy) ?? 0;
  }
  const size = readSize(r.size);
  if (size) out.size = size;
  Object.assign(out, readPlace(r), withPictures(readPictureIds(r.pictures)));
  const resolved = isoOr(r.resolvedAt, null);
  if (resolved) out.resolvedAt = resolved;
  const reopened = isoOr(r.reopenedAt, null);
  if (reopened) out.reopenedAt = reopened;
  const seen = new Set<string>();
  for (const rep of Array.isArray(r.replies) ? r.replies : []) {
    const clean = readReply(rep);
    if (clean && !seen.has(clean.id)) { seen.add(clean.id); out.replies.push(clean); }
  }
  out.replies.sort(byTime);
  return out;
}

function byTime(a: { at: string; id: string }, b: { at: string; id: string }): number {
  return a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The comments inside a file's text, oldest first; anything unreadable is dropped, never thrown. */
export function parseComments(text: string): BoardComment[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return []; }
  const list = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>).comments : null;
  if (!Array.isArray(list)) return [];
  const out: BoardComment[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const c = readComment(raw);
    if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); }
  }
  return out.sort(byTime);
}

export function serializeComments(comments: readonly BoardComment[]): string {
  return `${JSON.stringify({ comments: [...comments].sort(byTime) }, null, 2)}\n`;
}

/**
 * The comments file of an existing board, every hop checked: the board folder is resolved by
 * the store (plain, contained), the file must be absent or a plain file, never a link, and its
 * realpath must stay inside the folder.
 */
export function commentsPath(root: string, slug: string): string {
  const { dir } = resolveWhiteboardPath(root, slug);
  const file = safeChildPath(dir, `${slug}${COMMENTS_SUFFIX}`);
  const refuse = () => new WhiteboardValidationError(`whiteboards/${slug}/${slug}${COMMENTS_SUFFIX} is not a plain file; refusing it`);
  if (!file) throw refuse();
  try {
    const st = lstatSync(file);
    if (!st.isFile()) throw refuse();
    if (!realPath(file).startsWith(realPath(dir) + sep)) throw refuse();
  } catch (err) {
    if (err instanceof WhiteboardValidationError) throw err;
    // Not there yet: fine.
  }
  return file;
}

function readFileOf(file: string): BoardComment[] {
  let text: string;
  try { text = readFileSync(file, 'utf-8'); } catch { return []; }
  return parseComments(text);
}

/** A board's comments, oldest first. A missing file is no comments; a missing board is a 404. */
export function listComments(root: string, slug: string): BoardComment[] {
  return readFileOf(commentsPath(root, slug));
}

/** sha1 of the comments file's bytes ('' when there is none): the editor's poll re-reads on a change. */
export function commentsRev(root: string, slug: string): string {
  let file: string;
  try { file = commentsPath(root, slug); } catch { return ''; }
  try { return createHash('sha1').update(readFileSync(file)).digest('hex'); } catch { return ''; }
}

const openCache = new Map<string, { mtimeMs: number; size: number; open: number }>();

/** How many comments are open on a board: the explorer row's badge. Cached by mtime + size; never throws. */
export function openCommentCount(root: string, slug: string): number {
  let file: string;
  try { file = commentsPath(root, slug); } catch { return 0; }
  let st;
  try { st = statSync(file); } catch { openCache.delete(file); return 0; }
  const hit = openCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.open;
  const mtimeMs = settledMtime(st.mtimeMs);
  const open = readFileOf(file).filter((c) => !c.resolvedAt).length;
  openCache.set(file, { mtimeMs, size: st.size, open });
  return open;
}

// ─── writing ──────────────────────────────────────────────────────────────

export function newCommentId(): string {
  return `c${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
}

/**
 * The one locked write of a board's comments (W3 R-b): `fn` gets the list read under the board's
 * lock and returns the list to write (null: nothing) and its answer. The dashboard routes, the CLI
 * and the live-link guest routes all write through here. `maxBytes` lowers the file's cap for one
 * caller (a guest stops short of it, so the owner always has room).
 */
export async function mutateComments<T>(
  root: string,
  slug: string,
  fn: (list: BoardComment[]) => { list: BoardComment[] | null; out: T },
  opts: { maxBytes?: number } = {},
): Promise<T> {
  commentsPath(root, slug);
  const max = Math.min(opts.maxBytes ?? COMMENTS_FILE_MAX_BYTES, COMMENTS_FILE_MAX_BYTES);
  return withBoardLock(root, slug, () => {
    const file = commentsPath(root, slug);
    const { list, out } = fn(readFileOf(file));
    if (list === null) return out;
    const text = serializeComments(list);
    if (Buffer.byteLength(text, 'utf-8') > max) {
      throw new WhiteboardTooLargeError('this board\'s comments file is full (2 MB); delete resolved comments to make room');
    }
    const tmp = join(file, '..', `.${slug}${COMMENTS_SUFFIX}.${process.pid}.${Date.now()}.tmp`);
    try {
      writeFileSync(tmp, text, 'utf-8');
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    return out;
  });
}

function needText(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim().length > COMMENT_TEXT_MAX) {
    throw new WhiteboardValidationError(`a comment is at most ${COMMENT_TEXT_MAX} characters`);
  }
  const t = cleanText(raw);
  if (t === null) throw new WhiteboardValidationError('a comment needs some text');
  return t;
}

/** Pictures the owner's composer uploaded: their paths, and the project they must be inside. */
export interface CommentPicturesInput { pictures?: unknown; projectRoot?: string }

/** What a comment with only a picture says: an older version drops a comment with no words. */
export const PICTURE_ONLY_TEXT = 'See the picture.';

const picturePaths = (input: CommentPicturesInput): unknown[] => {
  if (input.pictures === undefined || input.pictures === null || !input.projectRoot) return [];
  if (!Array.isArray(input.pictures)) throw new WhiteboardValidationError('pictures is a list of file paths');
  return input.pictures;
};
const textOf = (input: { text: unknown } & CommentPicturesInput): string =>
  (picturePaths(input).length > 0 && cleanText(input.text) === null ? PICTURE_ONLY_TEXT : needText(input.text));
const keepPictures = (root: string, slug: string, input: CommentPicturesInput) => {
  const paths = picturePaths(input);
  return withPictures(paths.length ? keepCommentPictures(root, slug, input.projectRoot!, paths) : []);
};

function find(list: BoardComment[], id: unknown): BoardComment {
  const c = typeof id === 'string' ? list.find((x) => x.id === id) : undefined;
  if (!c) throw new WhiteboardNotFoundError(`no comment '${String(id)}' on this board`);
  return c;
}

export interface AddCommentInput extends CommentPicturesInput {
  text: unknown;
  x?: unknown;
  y?: unknown;
  elementId?: unknown;
  ox?: unknown;
  oy?: unknown;
  /** phone | tablet | desktop: a prototype comment's size; anything else is dropped. */
  size?: unknown;
  /** Studio assets only (C2 studio): region size, video second (ms), version, layer. */
  w?: unknown;
  h?: unknown;
  t?: unknown;
  version?: unknown;
  layer?: unknown;
  /** A design system part's specimen (light|dark) and a theme's token row (C2 takvim). */
  scheme?: unknown;
  token?: unknown;
  author: string;
  by: CommentBy;
  /** Where the global `.secrets.json` is looked for (tests point it away from the real one). */
  home?: string;
}

/**
 * An agent's words leave the brain (a live-link guest reads every comment, boards sync by git):
 * its text and its name are secret-masked and cleaned before they are written (tahta-yorum-ajana
 * G3). The owner's and a guest's words pass as they are.
 */
function outward<T extends { text: unknown; author: string; by: CommentBy; home?: string }>(root: string, input: T): T {
  if (input.by !== 'agent') return input;
  const home = input.home ?? homedir();
  const text = typeof input.text === 'string' ? agentText(root, input.text, home) : input.text;
  return { ...input, text, author: agentText(root, input.author, home) };
}

/**
 * The Studio fields of a new comment (C2 studio). Accepted only on a Studio asset board, `t` only
 * on a video; the point and the box are kept inside the asset's own size when it is known.
 */
function studioPlace(
  root: string,
  slug: string,
  input: AddCommentInput,
  x: number,
  y: number,
  anchor: { customData?: unknown } | null,
): { x: number; y: number; fields: CommentPlace } {
  const raw = input as unknown as Record<string, unknown>;
  const fields = readPlace(raw);
  const asked = PLACE_KEYS.filter((k) => raw[k] !== undefined && raw[k] !== null);
  const sized = readSize(input.size) !== null;
  let fm: Record<string, unknown> = {};
  let role: string | null = null;
  if (asked.length > 0 || sized) {
    try { fm = readWhiteboard(root, slug).board.frontmatter; } catch { /* checked below */ }
    role = typeof fm['design-role'] === 'string' ? fm['design-role'] as string : null;
    // A bare design board whose role the list infers (the system named by `theme-from`) counts as that role.
    if (!role) role = listWhiteboards(root).find((b) => b.slug === slug)?.role ?? null;
  }
  // The one role gate (C2 takvim): which place fields each board takes, decided from the board and
  // its cards, never from the client.
  if (role === 'flow' || role === 'system') {
    const allowed: readonly string[] = role === 'flow' ? ['w', 'h'] : ['w', 'h', 'scheme', 'token'];
    const extra = asked.find((k) => !allowed.includes(k));
    if (extra) throw new WhiteboardValidationError(`'${extra}' is not a field of a comment on a ${role} board`);
    if (asked.length > 0 || sized) {
      const inBox = (v: unknown, lo: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= PLACE_MAX;
      if (input.ox !== undefined && input.ox !== null && !inBox(input.ox, 0)) throw new WhiteboardValidationError(`ox is 0 to ${PLACE_MAX}`);
      if (input.oy !== undefined && input.oy !== null && !inBox(input.oy, 0)) throw new WhiteboardValidationError(`oy is 0 to ${PLACE_MAX}`);
    }
    if (asked.includes('w') || asked.includes('h')) {
      const okSide = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= PLACE_MAX;
      if (!okSide(raw.w) || !okSide(raw.h)) throw new WhiteboardValidationError(`a region needs w and h, each above 0 and at most ${PLACE_MAX}`);
    }
    const cardRole = anchor ? designRoleOf(anchor) : null;
    if (asked.includes('scheme')) {
      if (fields.scheme === undefined) throw new WhiteboardValidationError('scheme is light or dark');
      if (cardRole !== 'master') throw new WhiteboardValidationError('a scheme is only for a comment on a part of the design system');
    }
    if (asked.includes('token')) {
      if (fields.token === undefined) throw new WhiteboardValidationError('a token is a token key (a-z, 0-9, -)');
      if (cardRole !== 'theme') throw new WhiteboardValidationError('a token is only for a comment on a theme');
    }
    const kept: CommentPlace = {};
    if (fields.w !== undefined && fields.h !== undefined) { kept.w = fields.w; kept.h = fields.h; }
    if (fields.scheme !== undefined && allowed.includes('scheme')) kept.scheme = fields.scheme;
    if (fields.token !== undefined && allowed.includes('token')) kept.token = fields.token;
    return { x, y, fields: kept };
  }
  if (asked.length === 0) return { x, y, fields: {} };
  const studio = role === 'asset' && fm.studio && typeof fm.studio === 'object' ? fm.studio as Record<string, unknown> : null;
  if (!studio) throw new WhiteboardValidationError('a region, a second, a version or a layer is only for a Studio image or video, or a design flow or system');
  if (asked.includes('scheme') || asked.includes('token')) throw new WhiteboardValidationError('a scheme or a token is only for a part or theme of the design system');
  if (fields.t !== undefined && studio.kind !== 'video') throw new WhiteboardValidationError('a second (t) is only for a video');
  const size = Array.isArray(studio.size) && studio.size.length === 2 && studio.size.every((n) => typeof n === 'number' && n > 0) ? studio.size as [number, number] : null;
  let px = Math.max(0, x);
  let py = Math.max(0, y);
  if (size) {
    px = Math.min(px, size[0]);
    py = Math.min(py, size[1]);
    if (fields.w !== undefined && fields.h !== undefined) {
      fields.w = Math.max(1, Math.min(fields.w, size[0] - px));
      fields.h = Math.max(1, Math.min(fields.h, size[1] - py));
    }
  }
  return { x: px, y: py, fields };
}

/**
 * Leave a comment. With `elementId` the pin rides on that live element (refused if the board
 * has no such element); x, y default to the element's top-right corner. Without one, x and y
 * are required.
 */
export async function addComment(root: string, slug: string, raw: AddCommentInput): Promise<BoardComment> {
  const input = outward(root, raw);
  const text = textOf(input);
  let x = num(input.x);
  let y = num(input.y);
  let anchor: Pick<BoardComment, 'elementId' | 'ox' | 'oy'> = {};
  let anchorEl: { customData?: unknown } | null = null;
  if (input.elementId !== undefined && input.elementId !== null && input.elementId !== '') {
    if (typeof input.elementId !== 'string' || !ELEMENT_ID_RE.test(input.elementId)) throw new WhiteboardValidationError('elementId is not an element id');
    const el = readWhiteboard(root, slug).board.elements.find((e) => e.id === input.elementId && e.isDeleted !== true);
    if (!el) throw new WhiteboardValidationError(`this board has no element '${input.elementId}'`);
    anchorEl = el;
    const ex = num(el.x) ?? 0;
    const ey = num(el.y) ?? 0;
    const w = num(el.width) ?? 0;
    if (x === null || y === null) { x = ex + w; y = ey; }
    anchor = { elementId: input.elementId, ox: num(input.ox) ?? x - ex, oy: num(input.oy) ?? y - ey };
  }
  if (x === null || y === null) throw new WhiteboardValidationError('a comment needs a place: x and y, or an elementId');
  const place = studioPlace(root, slug, input, x, y, anchorEl);
  x = place.x;
  y = place.y;
  const comment: BoardComment = {
    id: newCommentId(),
    author: cleanAuthor(input.author),
    by: input.by,
    at: new Date().toISOString(),
    x,
    y,
    ...anchor,
    ...(readSize(input.size) ? { size: readSize(input.size)! } : {}),
    ...place.fields,
    text,
    ...keepPictures(root, slug, input),
    replies: [],
  };
  return mutateComments(root, slug, (list) => ({ list: [...list, comment], out: comment }));
}

export async function replyToComment(
  root: string,
  slug: string,
  id: unknown,
  raw: { text: unknown; author: string; by: CommentBy; home?: string; ownerAnswer?: boolean } & CommentPicturesInput,
): Promise<BoardComment> {
  const input = outward(root, raw);
  const text = textOf(input);
  // No picture is copied for a comment that is not there.
  find(listComments(root, slug), id);
  const pictures = keepPictures(root, slug, input);
  return mutateComments(root, slug, (list) => {
    const c = find(list, id);
    c.replies = [...c.replies, { id: newCommentId(), author: cleanAuthor(input.author), by: input.by, at: new Date().toISOString(), text, ...(input.ownerAnswer && input.by === 'agent' ? { ownerAnswer: true as const } : {}), ...pictures }];
    return { list, out: c };
  });
}

/** Resolve (true) or reopen (false). Already in that state: nothing written. */
export async function setCommentResolved(root: string, slug: string, id: unknown, resolved: boolean): Promise<BoardComment> {
  return mutateComments(root, slug, (list) => {
    const c = find(list, id);
    if (Boolean(c.resolvedAt) === resolved) return { list: null, out: c };
    if (resolved) c.resolvedAt = new Date().toISOString();
    else { delete c.resolvedAt; c.reopenedAt = new Date().toISOString(); }
    return { list, out: c };
  });
}

/** Delete a whole thread. */
export async function deleteComment(root: string, slug: string, id: unknown): Promise<void> {
  await mutateComments(root, slug, (list) => {
    const c = find(list, id);
    return { list: list.filter((x) => x !== c), out: undefined };
  });
}

// ─── merge ────────────────────────────────────────────────────────────────

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One field: ours when we changed it since the base, else theirs. */
function pick<T>(base: T | undefined, o: T, t: T): T {
  return same(o, base) ? t : o;
}

/**
 * Two machines edited one board's comments: merged record by record. A comment only one side
 * has is kept, unless the other side deleted it since the base without touching it. Both have
 * it: replies are a union by id (minus a reply one side deleted), every other field takes the
 * side that changed it (ours when both did). Never handed to an agent: comments are records.
 */
export function mergeCommentsJson(base: string, ours: string, theirs: string): string {
  const B = new Map(parseComments(base).map((c) => [c.id, c]));
  const O = new Map(parseComments(ours).map((c) => [c.id, c]));
  const T = new Map(parseComments(theirs).map((c) => [c.id, c]));
  const out: BoardComment[] = [];
  for (const id of new Set([...O.keys(), ...T.keys()])) {
    const b = B.get(id);
    const o = O.get(id);
    const t = T.get(id);
    if (o && t) { out.push(mergeOne(b, o, t)); continue; }
    const only = (o ?? t)!;
    // The other side deleted it since the base: stays deleted unless this side changed it since.
    if (b && same(b, only)) continue;
    out.push(only);
  }
  return serializeComments(out);
}

function mergeOne(b: BoardComment | undefined, o: BoardComment, t: BoardComment): BoardComment {
  const bRep = new Map((b?.replies ?? []).map((r) => [r.id, r]));
  const oRep = new Map(o.replies.map((r) => [r.id, r]));
  const tRep = new Map(t.replies.map((r) => [r.id, r]));
  const replies: CommentReply[] = [];
  for (const id of new Set([...oRep.keys(), ...tRep.keys()])) {
    const ro = oRep.get(id);
    const rt = tRep.get(id);
    if (ro && rt) { replies.push(ro); continue; }
    if (bRep.has(id)) continue; // one side deleted it
    replies.push((ro ?? rt)!);
  }
  replies.sort(byTime);
  const merged: BoardComment = {
    id: o.id,
    author: pick(b?.author, o.author, t.author),
    by: pick(b?.by, o.by, t.by),
    at: pick(b?.at, o.at, t.at),
    x: pick(b?.x, o.x, t.x),
    y: pick(b?.y, o.y, t.y),
    text: pick(b?.text, o.text, t.text),
    replies,
    ...withPictures(pick(b?.pictures ?? [], o.pictures ?? [], t.pictures ?? [])),
  };
  // The prototype size and the Studio place (C2 studio) take the side that changed them.
  const placeOf = (c: BoardComment | undefined) => (c ? { size: c.size, w: c.w, h: c.h, t: c.t, version: c.version, layer: c.layer, scheme: c.scheme, token: c.token } : null);
  const place = pick(placeOf(b), placeOf(o), placeOf(t));
  if (place) for (const [k, v] of Object.entries(place)) if (v !== undefined) (merged as unknown as Record<string, unknown>)[k] = v;
  const anchorOf = (c: BoardComment | undefined) => (c?.elementId ? { elementId: c.elementId, ox: c.ox ?? 0, oy: c.oy ?? 0 } : null);
  const anchor = pick(anchorOf(b), anchorOf(o), anchorOf(t));
  if (anchor) Object.assign(merged, anchor);
  const resolvedAt = pick(b?.resolvedAt ?? null, o.resolvedAt ?? null, t.resolvedAt ?? null);
  if (resolvedAt) merged.resolvedAt = resolvedAt;
  const reopenedAt = pick(b?.reopenedAt ?? null, o.reopenedAt ?? null, t.reopenedAt ?? null);
  if (reopenedAt) merged.reopenedAt = reopenedAt;
  return merged;
}
