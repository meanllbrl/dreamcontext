/**
 * Guest writes on a board live link (wb-paylasim-yetki G2, G3, G5, G6, G10). Every one passes ONE
 * gate, {@link guestWriteGate}, BEFORE its body is read, in this order: the share is open; a live
 * session; `Origin` = the share's public origin; `Content-Type: application/json`; the level allows
 * the write (403 `read_only` at View, `access_changed` otherwise); the session has a name (409
 * `name_required`, but for the name route itself); a client address; three request limits (per
 * session 120, per address 300, per share 600 a minute). Then the body is read with its cap, and
 * INSIDE the board lock {@link recheck} repeats open / session / level, so a level lowered or a
 * link closed while the body was read or the lock awaited writes nothing.
 *
 *   POST /__share/name   {name}       the session's name (D2), Comment and Edit only
 *   PUT  /__share/board  {elements}   an Edit-level save: guestFilter, merge, guest-text marks, the
 *                                     round's undo record (written before the board), 5 MB cap
 *   POST /__share/comments            a comment (G9, Comment and Edit), author stamped by the server
 *   POST /__share/comments/:id        reply, resolve or reopen (never delete)
 *   POST /__share/files/:id  bytes    an Edit-level picture (a picture's Content-Type, 10 MB, 100 MB
 *                                     per link), stored in this board's `files/` folder
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { guestFilter, GuestEditRefusal } from '../../lib/whiteboards/guest-edit.js';
import { GUEST_NAME_MAX, GuestRecordInvalidError, guestNameLength, openGuestRound, recordGuestWrite, writeGuestRecord, type GuestRecord } from '../../lib/whiteboards/guest-journal.js';
import { guestScene } from '../../lib/whiteboards/guest-view.js';
import { actOnGuestComment, addGuestComment, GuestCommentRefusal, type GuestCommentInput } from '../../lib/whiteboards/guest-comments.js';
import { mergeElements } from '../../lib/whiteboards/merge.js';
import { elementRecallText, GUEST_TEXT_KEY, readGuestMarks, recallTextHash } from '../../lib/whiteboards/recall-text.js';
import { mutateWhiteboard, whiteboardRev } from '../../lib/whiteboards/store.js';
import { readFileSync, statSync } from 'node:fs';
import { IMAGE_TYPES, isValidFileId, locateBoardFile, writeBoardFile } from '../../lib/whiteboards/files.js';
import {
  WhiteboardCorruptError, WhiteboardLockError, WhiteboardNotFoundError, WhiteboardTooLargeError, WhiteboardValidationError,
} from '../../lib/whiteboards/errors.js';
import type { WhiteboardElement } from '../../lib/whiteboards/widgets.js';
import { clientIp, limiterKey, LoginLimiter, sessionOf } from './door.js';
import { accessAllows, allShares, shareDeps, type GuestSession, type Share } from './registry.js';

export const GUEST_BODY_MAX = 1024 * 1024;
/** A guest's writes never grow a board past this (the owner's own saves have no cap). */
export const GUEST_BOARD_MAX_BYTES = 5 * 1024 * 1024;
/** What one guest write may still grow a board already over {@link GUEST_BOARD_MAX_BYTES}. */
export const GUEST_GROW_SLACK = 4096;
export const GUEST_NAME_BODY_MAX = 4096;
export { GUEST_NAME_MAX };
/** The board's `guest-text` list may not grow past this through guest writes (bytes, as JSON). */
export const GUEST_TEXT_MAX_BYTES = 256 * 1024;
export const WRITES_PER_SESSION_MINUTE = 120;
export const WRITES_PER_IP_MINUTE = 300;
export const WRITES_PER_SHARE_MINUTE = 600;

export type GuestNeed = 'comment' | 'edit';

/** A typed refusal: its status and code are the answer, nothing was written. */
export class GuestRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message = code) { super(message); }
}

export function sendGuestJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) { res.destroy(); return; }
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Length': String(Buffer.byteLength(text)) });
  res.end(text);
}

interface WriteLimiters { session: LoginLimiter; ip: LoginLimiter; share: LoginLimiter }
const limiters = new WeakMap<Share, WriteLimiters>();
function limitersOf(share: Share): WriteLimiters {
  let l = limiters.get(share);
  if (!l) {
    l = { session: new LoginLimiter(WRITES_PER_SESSION_MINUTE), ip: new LoginLimiter(WRITES_PER_IP_MINUTE), share: new LoginLimiter(WRITES_PER_SHARE_MINUTE) };
    limiters.set(share, l);
  }
  return l;
}

export interface GuestPass { key: string; session: GuestSession; ip: string }

/** G2: the one gate, before any body byte is read. Throws {@link GuestRefusal}. */
export function guestWriteGate(share: Share, req: IncomingMessage, need: GuestNeed, opts: { nameRoute?: boolean; types?: readonly string[] } = {}): GuestPass {
  if (share.state !== 'open') throw new GuestRefusal(410, 'share_closed');
  const live = sessionOf(share, req);
  if (!live) throw new GuestRefusal(401, 'share_unavailable');
  if (!share.origin || req.headers.origin !== share.origin) throw new GuestRefusal(403, 'bad_origin');
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (opts.types ? !opts.types.includes(type) : type !== 'application/json') throw new GuestRefusal(415, opts.types ? 'type_refused' : 'json_only');
  if (!accessAllows(share.access, need)) throw new GuestRefusal(403, share.access === 'view' ? 'read_only' : 'access_changed');
  if (!opts.nameRoute && !live.session.name) throw new GuestRefusal(409, 'name_required');
  const ip = clientIp(req);
  if (!ip) throw new GuestRefusal(403, 'no_client');
  const now = shareDeps().now();
  const l = limitersOf(share);
  const ipKey = limiterKey(ip);
  const a = l.session.admit(live.key, now);
  const b = a === null ? null : l.ip.admit(ipKey, now);
  const c = b === null ? null : l.share.admit('*', now);
  if (a === null || b === null || c === null) {
    if (a !== null) l.session.refund(live.key, a);
    if (b !== null) l.ip.refund(ipKey, b);
    throw new GuestRefusal(429, 'too_many');
  }
  return { key: live.key, session: live.session, ip };
}

/**
 * G2's second check, inside the board lock: open, the same session alive, the level still allows.
 * A level that changed while this write waited is `access_changed`, whatever it changed to.
 */
export function recheck(share: Share, key: string, need: GuestNeed): void {
  if (share.state !== 'open') throw new GuestRefusal(410, 'share_closed');
  if (!share.sessions.has(key)) throw new GuestRefusal(410, 'share_closed');
  if (!accessAllows(share.access, need)) throw new GuestRefusal(403, 'access_changed');
}

/**
 * The body as JSON, capped; a body over the cap is 413 (read and thrown away up to 4x the cap, so
 * the browser reads the answer, then the socket is cut), a broken one 400.
 */
export async function readGuestJson(req: IncomingMessage, max: number): Promise<unknown> {
  const raw = await readGuestBody(req, max);
  try { return JSON.parse(raw.toString('utf8')); } catch { throw new GuestRefusal(400, 'bad_body'); }
}

/** The raw body, capped as {@link readGuestJson} caps it. */
export function readGuestBody(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    let over = false;
    let done = false;
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > max * 4) { done = true; req.destroy(); reject(new GuestRefusal(413, 'too_large')); return; }
    req.on('data', (c: Buffer) => {
      if (done) return;
      n += c.length;
      if (n > max * 4) { done = true; req.destroy(); reject(new GuestRefusal(413, 'too_large')); return; }
      if (n > max) { over = true; chunks.length = 0; return; }
      if (!over) chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (over) { reject(new GuestRefusal(413, 'too_large')); return; }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', () => { if (!done) { done = true; reject(new GuestRefusal(400, 'bad_body')); } });
  });
}

// Control characters, line/paragraph separators, bidi overrides and isolates (D2).
const NAME_BAD = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** A guest name (D2): 1-40 characters after trim, one line, no bidi override. Null: refused. */
export function checkGuestName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const name = v.normalize('NFC').trim();
  if (!name || guestNameLength(name) > GUEST_NAME_MAX || NAME_BAD.test(name)) return null;
  return name;
}

function refusalOf(e: unknown): GuestRefusal | null {
  if (e instanceof GuestRefusal) return e;
  if (e instanceof GuestEditRefusal || e instanceof WhiteboardCorruptError || e instanceof WhiteboardValidationError) return new GuestRefusal(400, 'bad_element', (e as Error).message);
  if (e instanceof GuestRecordInvalidError) return new GuestRefusal(400, 'bad_element', e.message);
  // A body nested past what structuredClone / JSON walk (a guest's own bytes): refused, not a 500.
  if (e instanceof RangeError) return new GuestRefusal(400, 'bad_element', 'too deeply nested');
  if (e instanceof WhiteboardTooLargeError) return new GuestRefusal(413, 'too_large');
  if (e instanceof WhiteboardLockError) return new GuestRefusal(503, 'busy');
  if (e instanceof WhiteboardNotFoundError) return new GuestRefusal(404, 'board_gone');
  return null;
}

function sendRefusal(res: ServerResponse, e: unknown): void {
  const r = refusalOf(e);
  if (!r) throw e;
  sendGuestJson(res, r.status, { error: r.code });
}

/** POST /__share/name (G6). */
export async function handleGuestName(share: Share, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let pass: GuestPass;
  try { pass = guestWriteGate(share, req, 'comment', { nameRoute: true }); } catch (e) { req.resume(); sendRefusal(res, e); return; }
  try {
    const body = await readGuestJson(req, GUEST_NAME_BODY_MAX);
    recheck(share, pass.key, 'comment');
    const name = checkGuestName(body && typeof body === 'object' ? (body as { name?: unknown }).name : undefined);
    if (!name) throw new GuestRefusal(400, 'bad_name');
    pass.session.name = name;
    sendGuestJson(res, 200, { me: { name } });
  } catch (e) { sendRefusal(res, e); }
}

/** The hosts a guest link may never point at: every live link's own public host. */
function selfHosts(): string[] {
  return allShares().map((s) => s.host).filter((h): h is string => typeof h === 'string' && h !== '');
}

/**
 * G10: the marks one guest write adds. An element whose guest copy won gets `<id>:<hash>` when its
 * recall text is non-empty and new or different from the disk copy's. Not when the guest typed back
 * exactly this round's unmarked `before` text (the owner's own words), so a guest cannot push the
 * owner's text out of recall that way.
 */
export function guestMarksFor(won: readonly WhiteboardElement[], diskBefore: ReadonlyMap<string, WhiteboardElement>, rec: GuestRecord, marks: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const el of won) {
    const text = elementRecallText(el);
    if (!text) continue;
    const disk = diskBefore.get(el.id);
    if (disk && elementRecallText(disk) === text) continue;
    const mark = `${el.id}:${recallTextHash(text)}`;
    const prev = rec.before[el.id];
    if (prev && elementRecallText(prev) === text && !marks.has(mark)) continue;
    out.push(mark);
  }
  return out;
}

// ─── comments (G9, W2) ───────────────────────────────────────────────────────

/** A guest comment body: the words (2000 characters at most) and a place, nothing else. */
export const GUEST_COMMENT_BODY_MAX = 16 * 1024;

function commentRefusal(e: unknown): GuestRefusal | null {
  if (e instanceof GuestCommentRefusal) return new GuestRefusal(e.code === 'not_found' ? 404 : 400, e.code);
  return refusalOf(e);
}

function sendCommentRefusal(res: ServerResponse, e: unknown): void {
  const r = commentRefusal(e);
  if (!r) throw e;
  sendGuestJson(res, r.status, { error: r.code });
}

/**
 * POST /__share/comments `{text, x, y, elementId?, ox?, oy?}` (Comment and Edit): a new comment,
 * its author the session's name with `by: 'guest'`. 201 `{comment}`.
 */
export async function handleGuestCommentAdd(share: Share, req: IncomingMessage, res: ServerResponse, root: string): Promise<void> {
  let pass: GuestPass;
  try { pass = guestWriteGate(share, req, 'comment'); } catch (e) { req.resume(); sendCommentRefusal(res, e); return; }
  try {
    const body = await readGuestJson(req, GUEST_COMMENT_BODY_MAX);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new GuestRefusal(400, 'bad_body');
    recheck(share, pass.key, 'comment');
    const name = pass.session.name!;
    const comment = await addGuestComment(root, share.slug, body as GuestCommentInput, { name, access: share.access, owner: share.ownerName }, () => recheck(share, pass.key, 'comment'));
    sendGuestJson(res, 201, { comment });
  } catch (e) { sendCommentRefusal(res, e); }
}

/** POST /__share/comments/:id `{action: reply|resolve|reopen, text?}`: never delete. 200 `{comment}`. */
export async function handleGuestCommentAction(share: Share, req: IncomingMessage, res: ServerResponse, root: string, id: string): Promise<void> {
  let pass: GuestPass;
  try { pass = guestWriteGate(share, req, 'comment'); } catch (e) { req.resume(); sendCommentRefusal(res, e); return; }
  try {
    const body = await readGuestJson(req, GUEST_COMMENT_BODY_MAX);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new GuestRefusal(400, 'bad_body');
    recheck(share, pass.key, 'comment');
    const comment = await actOnGuestComment(root, share.slug, id, body as { action?: unknown; text?: unknown }, { name: pass.session.name!, access: share.access, owner: share.ownerName }, () => recheck(share, pass.key, 'comment'));
    sendGuestJson(res, 200, { comment });
  } catch (e) { sendCommentRefusal(res, e); }
}

// ─── pictures (owner, 2 Dec: an Edit guest pastes, drops and inserts pictures) ──

/** One picture a guest sends (Excalidraw itself refuses a file over 4 MB before it gets here). */
export const GUEST_FILE_MAX_BYTES = 10 * 1024 * 1024;
/** What all of one link's guests may store, together, over its life. */
export const GUEST_FILES_PER_SHARE_BYTES = 100 * 1024 * 1024;
/** The Content-Types the upload route takes; the bytes decide the type again (files.ts). */
export const GUEST_FILE_TYPES: readonly string[] = Object.keys(IMAGE_TYPES);

interface GuestUploads { ids: Set<string>; bytes: number }
const uploads = new WeakMap<Share, GuestUploads>();
function uploadsOf(share: Share): GuestUploads {
  let u = uploads.get(share);
  if (!u) { u = { ids: new Set(), bytes: 0 }; uploads.set(share, u); }
  return u;
}

/** The picture ids this link's guests stored: a new image naming one of them may land (guestFilter). */
export function guestUploadedIds(share: Share): ReadonlySet<string> {
  return uploadsOf(share).ids;
}

/**
 * POST /__share/files/:id, the picture's raw bytes (Edit only) → `{id, mimeType}`. Behind the same
 * gate as every guest write, with a picture's Content-Type instead of JSON. Stored in THIS board's
 * `files/` folder by files.ts (type read from the bytes, never SVG, no symlinked folder or file,
 * the id a bare file id: the guest names no path). An id already stored is accepted only when the
 * bytes are the same picture, so a guest never reaches a picture the board hides by naming its id.
 */
export async function handleGuestFilePost(share: Share, req: IncomingMessage, res: ServerResponse, root: string, id: string): Promise<void> {
  let pass: GuestPass;
  try { pass = guestWriteGate(share, req, 'edit', { types: GUEST_FILE_TYPES }); } catch (e) { req.resume(); sendRefusal(res, e); return; }
  try {
    if (!isValidFileId(id)) throw new GuestRefusal(400, 'bad_picture');
    const bytes = await readGuestBody(req, GUEST_FILE_MAX_BYTES);
    recheck(share, pass.key, 'edit');
    const mine = uploadsOf(share);
    whiteboardRev(root, share.slug);
    let stored: { file: string; mimeType: string } | null = null;
    try { stored = locateBoardFile(root, share.slug, id); } catch (e) { if (!(e instanceof WhiteboardNotFoundError)) throw e; }
    if (stored) {
      // The size first: a guest naming a big picture with a small body never makes the Mac read it.
      if (statSync(stored.file).size !== bytes.byteLength || !readFileSync(stored.file).equals(bytes)) throw new GuestRefusal(400, 'bad_picture');
      mine.ids.add(id);
      sendGuestJson(res, 200, { id, mimeType: stored.mimeType });
      return;
    }
    if (mine.bytes + bytes.byteLength > GUEST_FILES_PER_SHARE_BYTES) throw new GuestRefusal(413, 'too_large');
    const out = writeBoardFile(root, share.slug, id, bytes);
    mine.bytes += bytes.byteLength;
    mine.ids.add(id);
    sendGuestJson(res, 200, { id, mimeType: out.mimeType });
  } catch (e) {
    // Not a picture by its bytes, an empty one, a symlinked `files/` folder: refused, never followed.
    if (e instanceof WhiteboardValidationError) { sendGuestJson(res, 400, { error: 'bad_picture' }); return; }
    sendRefusal(res, e);
  }
}

/** PUT /__share/board (G3, G5, G10). `root` is the board's context root. */
export async function handleGuestBoardPut(share: Share, req: IncomingMessage, res: ServerResponse, root: string): Promise<void> {
  let pass: GuestPass;
  try { pass = guestWriteGate(share, req, 'edit'); } catch (e) { req.resume(); sendRefusal(res, e); return; }
  try {
    const body = await readGuestJson(req, GUEST_BODY_MAX);
    const incoming = body && typeof body === 'object' && !Array.isArray(body) ? (body as { elements?: unknown }).elements : undefined;
    if (!Array.isArray(incoming)) throw new GuestRefusal(400, 'bad_body');
    const sentIds = incoming.map((e) => (e && typeof e === 'object' ? (e as { id?: unknown }).id : undefined)).filter((id): id is string => typeof id === 'string');
    const now = shareDeps().now();
    let dropped: string[] = [];
    let record: GuestRecord | null = null;
    const result = await mutateWhiteboard(root, share.slug, (board) => {
      recheck(share, pass.key, 'edit');
      const disk = board.elements;
      const outcome = guestFilter(disk, incoming, { selfHosts: selfHosts(), guestFiles: guestUploadedIds(share) });
      dropped = outcome.dropped;
      if (outcome.accepted.length === 0) return;
      const diskBefore = new Map(disk.map((e) => [e.id, e]));
      const merged = mergeElements(disk, outcome.accepted, { purged: board.purged });
      board.elements = merged.elements;
      // A stale copy of a purged deletion did not land: it is dropped (the page lets go of it)
      // and is no part of the round, its record or its marks.
      if (merged.refused.length) {
        const refused = new Set(merged.refused);
        dropped = [...dropped, ...merged.refused];
        outcome.accepted = outcome.accepted.filter((e) => !refused.has(e.id));
        if (outcome.accepted.length === 0) return;
      }
      const round = openGuestRound(root, share.slug, share.id, now);
      const marks = readGuestMarks(board.frontmatter[GUEST_TEXT_KEY]);
      const add = guestMarksFor(outcome.accepted, diskBefore, round, marks);
      if (add.length) {
        const list = [...new Set([...marks, ...add])].sort();
        if (Buffer.byteLength(JSON.stringify(list)) > GUEST_TEXT_MAX_BYTES) throw new GuestRefusal(413, 'too_large');
        board.frontmatter = { ...board.frontmatter, [GUEST_TEXT_KEY]: list };
      }
      record = recordGuestWrite(round, diskBefore, outcome.accepted, pass.session.name, now);
    }, {
      maxBytes: GUEST_BOARD_MAX_BYTES,
      growSlack: GUEST_GROW_SLACK,
      // The undo record lands BEFORE the board: a guest change is never on disk without it.
      beforeRename: () => { if (record) writeGuestRecord(root, share.slug, record, now); },
    });
    const scene = guestScene(result.board.elements, 'edit');
    const want = new Set(sentIds);
    sendGuestJson(res, 200, { rev: result.rev, access: share.access, elements: scene.filter((e) => want.has(e.id)), dropped });
  } catch (e) { sendRefusal(res, e); }
}
