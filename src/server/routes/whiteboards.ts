import { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { parseJsonBody, sendJson, sendError } from '../middleware.js';
import { readCappedBody as readCappedBodyShared } from '../capped-body.js';
import { isSameOriginAsHost } from '../remote-access.js';
import {
  boardName,
  createWhiteboard,
  DEFAULT_WHITEBOARD,
  ensureDefaultWhiteboard,
  listTrashedWhiteboards,
  listWhiteboards,
  mutateWhiteboard,
  readWhiteboard,
  patchWhiteboardMeta,
  renameWhiteboard,
  renameWhiteboardGroup,
  restoreWhiteboard,
  TRASH_DIR,
  trashWhiteboard,
  whiteboardSlugs,
  whiteboardBytes,
  whiteboardRev,
  trashedEntryOf,
  GUEST_SHARE_ID_RE,
} from '../../lib/whiteboards/store.js';
import { boardDesignOf, definitionRefs, designElementsOf, designRoleOf, libraryRefs, themeFromOf } from '../../lib/whiteboards/design.js';
import { libraryUsers } from '../../lib/whiteboards/design-libraries.js';
import { WhiteboardCorruptError, WhiteboardNotFoundError } from '../../lib/whiteboards/errors.js';
import { mergeElements } from '../../lib/whiteboards/merge.js';
import {
  ELEMENT_ID_RE, latestUndoable, rebaseAfterUndo, QUICK_SCOPE_MAX, QUICK_TEXT_MAX, QUICK_THREAD_CHARS, readArea, readThread, readJournal, undoQuickEdit, writeJournal,
  type QuickArea,
} from '../../lib/whiteboards/quick-edit.js';
import { quickEditStatus, readQuickJob, startQuickEdit, stopQuickJob } from '../../lib/whiteboards/quick-edit-jobs.js';
import { QUICK_ATTACH_MAX } from '../../lib/whiteboards/quick-attachments.js';
import { onDefaultTool, readQuickPick } from '../../lib/whiteboards/quick-edit-tools.js';
import type { WhiteboardElement } from '../../lib/whiteboards/widgets.js';
import { boardFileRelPath, locateBoardFile, readBoardFile, WHITEBOARD_MAX_FILE_BYTES, writeBoardFile } from '../../lib/whiteboards/files.js';
import { readSmallCopy, smallCopyFor } from '../../lib/whiteboards/picture-copies.js';
import { assertPicturesHeld } from '../../lib/whiteboards/ops.js';
import { searchPages } from '../../lib/whiteboards/pages.js';
import type { PageKind } from '../../lib/whiteboards/widgets.js';
import { isValidWhiteboardSlug, parseGroupInput, readGroup } from '../../lib/whiteboards/validate.js';
import { editEmptyFolders, readGroupsFile, writeGroupOrder } from '../../lib/whiteboards/group-order.js';
import { closeBoardShares } from '../shares/board-kind.js';
import { getShare } from '../shares/registry.js';
import { elementLabel, GUEST_RECORD_KEEP_MS, listGuestRecords, undoGuestRound, writeGuestRecord, type GuestRecord } from '../../lib/whiteboards/guest-journal.js';
import { addComment, commentsRev, deleteComment, listComments, openCommentCount, replyToComment, setCommentResolved } from '../../lib/whiteboards/comments.js';
import { projectRootOf } from './agent-spawn-shared.js';
import { resolveActivePerson } from '../../lib/people-resolve.js';
import { userInfo } from 'node:os';
import {
  WhiteboardConflictError,
  WhiteboardError,
  WhiteboardTooLargeError,
  WhiteboardValidationError,
  validatePutBody,
} from '../../lib/whiteboards/validate.js';

// ─── Whiteboards (D1–D15, Lane C) ───────────────────────────────────────────
//
// Every read and write goes through `src/lib/whiteboards/store.ts`: the slug pattern, the
// symlink refusal and the realpath containment live there, and so does the one write path
// (`mutateWhiteboard`: lock, read, merge, validate, strip tombstones, write only on a byte
// change). This file maps HTTP onto it and adds the two things only a request knows: the
// body cap and the dashboard's own origin (D7).

/** Typed store errors carry their own status; anything else is a real 500. */
export function sendWhiteboardError(res: ServerResponse, err: unknown): void {
  if (!(err instanceof WhiteboardError)) throw err;
  if (err instanceof WhiteboardConflictError) { sendError(res, 409, err.code, err.message); return; }
  const code = err.status === 404 ? 'not_found'
    : err.status === 413 ? 'too_large'
    : err.status === 422 ? 'corrupt'
    : err.status === 503 ? 'busy'
    : 'invalid';
  sendError(res, err.status, code, err.message);
}

/**
 * The origin this request's page is served from, so a web widget pointing back at the
 * dashboard is refused (D7). A same-origin browser write names it outright, scheme included:
 * that is the only way to see `https:` when a TLS proxy (`tailscale serve`) fronts this
 * plain-http server. Otherwise, the scheme this socket actually speaks plus the dialed Host.
 * Note (jarvis plan r9): behind `tailscale serve` the chat, terminal, Super Agent owner and
 * loopback-grant doors are now CLOSED on purpose (`isSameOriginStrict` wants a loopback Host from
 * a loopback peer); this route is not one of them and still answers there.
 */
export function requestSelfOrigin(req: IncomingMessage): string | undefined {
  const origin = req.headers.origin;
  if (origin && isSameOriginAsHost(req)) {
    try { return new URL(origin).origin; } catch { /* fall through */ }
  }
  const host = req.headers.host;
  if (!host) return undefined;
  const scheme = (req.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http';
  return `${scheme}://${host}`;
}

/**
 * The shared capped reader ({@link readCappedBodyShared}) with the whiteboard 413 shape: the page
 * treats 413 as a terminal "Not saved: too large" rather than a retryable failure (D11). A board
 * save passes no cap (Infinity): a board's size never stops it saving (owner, 2026-11-28); only
 * a picture keeps one.
 */
function readCappedBody(req: IncomingMessage, res: ServerResponse, cap: number): Promise<Buffer | null> {
  return readCappedBodyShared(req, cap, (bytes) => {
    sendWhiteboardError(res, new WhiteboardTooLargeError(`request body is over ${bytes} bytes (max ${cap})`));
  });
}

/** True when a sent element's id is held, after the merge, by a different copy than the one sent. */
function lostToDisk(sent: readonly WhiteboardElement[], merged: readonly WhiteboardElement[]): boolean {
  if (sent.length === 0) return false;
  const byId = new Map(merged.map((el) => [el.id, el]));
  return sent.some((el) => {
    const won = byId.get(el.id);
    return !won || won.version !== el.version || (won.versionNonce ?? 0) !== (el.versionNonce ?? 0);
  });
}

/** GET /api/whiteboards → `{ whiteboards: WhiteboardSummary[] }`. Symlinked folders are skipped by the store. */
export async function handleWhiteboardsList(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // Each row carries its open comment count (the explorer's badge); 0 is left out.
  sendJson(res, 200, {
    whiteboards: listWhiteboards(contextRoot).map((b) => {
      const open = openCommentCount(contextRoot, b.slug);
      return open > 0 ? { ...b, comments: open } : b;
    }),
  });
}

/**
 * GET /api/whiteboards/default → `{slug}` (A15): the "Control Panel" board the rail opens,
 * created under the store lock the first time anyone asks. Registered before `:slug`.
 */
export async function handleWhiteboardDefault(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const { slug } = await ensureDefaultWhiteboard(contextRoot);
    sendJson(res, 200, { slug });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** POST /api/whiteboards `{name, description?}` → 201 `{slug, name, description, rev}`. */
export async function handleWhiteboardsCreate(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  const name = body?.name;
  const description = body?.description ?? '';
  if (typeof name !== 'string' || !name.trim() || name.length > 200) {
    sendError(res, 400, 'invalid', 'A whiteboard needs a name (1-200 characters).');
    return;
  }
  if (typeof description !== 'string' || description.length > 2000) {
    sendError(res, 400, 'invalid', 'description must be a string of at most 2000 characters.');
    return;
  }
  try {
    // The dashboard is the owner's hand: a group given here is his placement.
    const group = body && 'group' in body ? parseGroupInput(body.group) : undefined;
    const { slug } = createWhiteboard(contextRoot, name, description, { group, by: 'owner' });
    const { board, rev } = readWhiteboard(contextRoot, slug);
    const placed = readGroup(board.frontmatter.group);
    sendJson(res, 201, { slug, name: boardName(board, slug), description: board.frontmatter.description ?? '', rev, ...(placed ? { group: placed } : {}) });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * GET /api/whiteboards/:slug → `{slug, name, description, elements, rev, themeFrom?}`; 422 when the
 * file does not parse (D12). `themeFrom`: the board its themes come from (frontmatter, atomik zincir).
 */
export async function handleWhiteboardGet(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const { slug, board, rev } = readWhiteboard(contextRoot, params.slug);
    const description = typeof board.frontmatter.description === 'string' ? board.frontmatter.description : '';
    // Tombstones included: the client needs them so a stale local copy cannot resurrect a delete.
    const themeFrom = themeFromOf(board.frontmatter);
    sendJson(res, 200, { slug, name: boardName(board, slug), description, elements: board.elements, rev, bytes: whiteboardBytes(contextRoot, slug), ...(themeFrom ? { themeFrom } : {}) });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * GET /api/whiteboards/pages?q=&limit=&kind=md|pdf|html[,…]&source=knowledge|file →
 * `{pages: [{ref, kind, source, title, path}], truncated}`: knowledge entries and project
 * .md/.pdf/.html files a page widget or a wiki card's page can point at. Registered before
 * `:slug` (`pages` is a reserved board slug).
 */
export async function handleWhiteboardPages(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const url = new URL(req.url || '/', 'http://localhost');
  const q = (url.searchParams.get('q') || '').slice(0, 200);
  const rawLimit = Number.parseInt(url.searchParams.get('limit') || '', 10);
  const rawKind = url.searchParams.get('kind');
  const kinds = rawKind ? rawKind.split(',') : [];
  if (!kinds.every((k): k is PageKind => k === 'md' || k === 'pdf' || k === 'html')) {
    sendError(res, 400, 'invalid', 'kind must be one of md, pdf, html.');
    return;
  }
  const rawSource = url.searchParams.get('source');
  const source = rawSource === 'knowledge' || rawSource === 'file' ? rawSource : undefined;
  if (rawSource && !source) {
    sendError(res, 400, 'invalid', 'source must be knowledge or file.');
    return;
  }
  sendJson(res, 200, searchPages(contextRoot, q, {
    limit: Number.isFinite(rawLimit) ? rawLimit : undefined,
    ...(kinds.length ? { kind: kinds } : {}),
    source,
  }));
}

/**
 * GET /api/whiteboards/:slug/rev → `{rev, boards}` — the D5 poll, cached by mtime + size in the
 * store. `boards` is every board's slug, so the open page learns at once that a board was
 * deleted or made elsewhere, without re-pulling the list every 2 s.
 */
export async function handleWhiteboardRev(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const rev = whiteboardRev(contextRoot, params.slug);
    const body: Record<string, unknown> = { rev, bytes: whiteboardBytes(contextRoot, params.slug), boards: whiteboardSlugs(contextRoot), commentsRev: commentsRev(contextRoot, params.slug) };
    const libs = libraryRevs(contextRoot, params.slug, rev);
    if (libs) body.libs = libs;
    sendJson(res, 200, body);
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** At most this many libraries ride one poll (a board can hold more refs only by hand). */
const MAX_POLL_LIBS = 64;

/** Per board slug: the library slugs it reaches by itself, keyed by the board's rev (parsed once per change). */
const libraryRefCache = new Map<string, { rev: string; refs: string[]; asLibrary: string[] }>();

/** A board's own library refs (as a page: instances too) and as a library (theme and master cards only). */
function refsAt(root: string, slug: string, rev: string): { refs: string[]; asLibrary: string[] } {
  let hit = libraryRefCache.get(slug);
  if (!hit || hit.rev !== rev) {
    let refs: string[] = [];
    let asLibrary: string[] = [];
    try {
      const { board } = readWhiteboard(root, slug);
      const elements = designElementsOf(board);
      refs = [...libraryRefs(elements, slug)].sort();
      asLibrary = [...definitionRefs(elements, slug)].sort();
    } catch (err) {
      if (!(err instanceof WhiteboardError)) throw err;
    }
    hit = { rev, refs, asLibrary };
    libraryRefCache.set(slug, hit);
  }
  return hit;
}

/**
 * L5/D7: the rev of each library the board reaches, at ANY depth (atomik zincir: an atom edited on
 * the Atoms board moves the rev a screen's poll sees), or `missing` / `trashed`. The list is the
 * SERVER's, derived from the boards themselves (never from the request), so a poll can never be
 * used to probe arbitrary slugs. Null when the board reaches no library.
 */
function libraryRevs(root: string, slug: string, rev: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  const todo = [...refsAt(root, slug, rev).refs];
  while (todo.length && Object.keys(out).length < MAX_POLL_LIBS) {
    const lib = todo.shift()!;
    if (lib === slug || lib in out) continue;
    try {
      out[lib] = whiteboardRev(root, lib);
      todo.push(...refsAt(root, lib, out[lib]).asLibrary);
    } catch (err) {
      if (!(err instanceof WhiteboardNotFoundError)) throw err;
      out[lib] = trashedEntryOf(root, lib) ? 'trashed' : 'missing';
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * GET /api/whiteboards/:slug/design → `{slug, name, rev, elements}` (L5): ONLY the board's live
 * theme and master cards, each reduced to `id`, `index`, `isDeleted`, `customData.dc`: what a board
 * using it as a library draws from. Never another element, geometry or text. A library that cannot
 * be drawn answers 404 `{state: 'trashed', trashId}` or `{state: 'missing', reason}` (a board that
 * does not parse is missing, with its reason). Owner routes only.
 */
export async function handleWhiteboardDesign(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const { slug, board, rev } = readWhiteboard(contextRoot, params.slug);
    // The frontmatter theme source rides along as its (virtual) source card: a board using this one
    // follows its theme chain (atomik zincir).
    const elements = designElementsOf(board)
      .filter((el) => el.isDeleted !== true)
      .filter((el) => { const r = designRoleOf(el); return r === 'theme' || r === 'master'; })
      .map((el) => ({ id: el.id, index: el.index ?? null, isDeleted: false, customData: { dc: (el.customData as { dc: unknown }).dc } }));
    sendJson(res, 200, { slug, name: boardName(board, slug), rev, elements });
  } catch (err) {
    if (err instanceof WhiteboardNotFoundError) {
      const trashId = isValidWhiteboardSlug(params.slug) ? trashedEntryOf(contextRoot, params.slug) : null;
      sendJson(res, 404, trashId
        ? { error: 'not_found', state: 'trashed', trashId, message: `whiteboard '${params.slug}' is in the trash` }
        : { error: 'not_found', state: 'missing', reason: err.message, message: err.message });
      return;
    }
    if (err instanceof WhiteboardCorruptError) {
      // `corrupt` and the file's rev: the app's poll then refetches only when the file changes.
      let rev: string | undefined;
      try { rev = whiteboardRev(contextRoot, params.slug); } catch { rev = undefined; }
      sendJson(res, 404, { error: 'not_found', state: 'missing', corrupt: true, ...(rev ? { rev } : {}), reason: `does not parse: ${err.message}`, message: err.message });
      return;
    }
    sendWhiteboardError(res, err);
  }
}

/**
 * GET /api/whiteboards/:slug/design-users → `{masters: {[name]: [{slug, name, cards}]}, boards}`
 * (L5, D14): who draws this board's masters, from the list's rev-keyed summary cache.
 */
export async function handleWhiteboardDesignUsers(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const { board } = readWhiteboard(contextRoot, params.slug);
    sendJson(res, 200, libraryUsers(contextRoot, params.slug, boardDesignOf(board.elements, null, params.slug)));
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * PUT /api/whiteboards/:slug `{elements, base?}` → `{rev, elements?}` (D11).
 *
 * The body is strict-picked by `validatePutBody` (a `files` key or an image without a valid
 * file id is a 400; no size cap) and merged with disk per element under the board's lock;
 * with `base` the page sends only the elements changed since that rev (the dashboard does);
 * a live picture whose file is neither stored nor already on the board is a 400. `elements` comes
 * back only when disk contributed something the browser did not have, so a CLI write landing
 * between a poll and this PUT is never hidden behind the new rev. A missing board is a 404
 * and is never re-created; a corrupt one is a 422 and is never written over.
 */
export async function handleWhiteboardPut(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const raw = await readCappedBody(req, res, Infinity);
  if (!raw) {
    if (!res.headersSent) sendError(res, 400, 'invalid', 'Could not read the request body.');
    return;
  }
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf-8'));
    } catch {
      throw new WhiteboardValidationError('body is not valid JSON');
    }
    const selfOrigin = requestSelfOrigin(req);
    const { elements, base } = validatePutBody(parsed, { selfOrigin });
    let diskContributed = false;
    let lost = false;
    let refused: string[] = [];
    const slug = params.slug;
    const result = await mutateWhiteboard(contextRoot, slug, (board) => {
      // Under the lock: the board this save merges into is the one its pictures are checked against.
      assertPicturesHeld(elements, board.elements, (fileId) => boardFileRelPath(contextRoot, slug, fileId) !== null);
      const merged = mergeElements(board.elements, elements, { purged: board.purged });
      diskContributed = merged.diskContributed;
      refused = merged.refused;
      lost = lostToDisk(elements, merged.elements);
      board.elements = merged.elements;
    }, { selfOrigin });
    // A delta save (`base`) names only what changed, so the ids it leaves out are not "disk had
    // something": disk contributed exactly when the file moved since `base` (another writer) or
    // one of the sent elements lost the merge to a newer disk copy. A write that purged old
    // tombstones contributed too: the page lets go of them only from a whole-file answer.
    const contributed = (base !== undefined ? result.before !== base || lost : diskContributed) || result.purged > 0;
    // `gone`: sent ids refused as stale copies of a purged deletion; the page drops them.
    const body: Record<string, unknown> = contributed ? { rev: result.rev, elements: result.board.elements } : { rev: result.rev };
    if (refused.length) body.gone = refused;
    sendJson(res, 200, body);
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * PATCH /api/whiteboards/:slug `{name?, group?, expectGroup?}` → `{slug, name, group, rev}`.
 * Keys are read by PRESENCE: a missing `group` leaves the group alone, `group: null` takes the
 * board out of its group; a missing `expectGroup` skips the stale check, `null` expects it
 * ungrouped. Name and group land in one write. 409 `stale_group` when the board moved since
 * the dashboard looked.
 */
export async function handleWhiteboardRename(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  const hasName = !!body && 'name' in body;
  const hasGroup = !!body && 'group' in body;
  if (!hasName && !hasGroup) {
    sendError(res, 400, 'invalid', 'Send a name, a group, or both.');
    return;
  }
  // Trimmed, length and characters are the store's to judge, so the CLI and this route refuse
  // the same names.
  if (hasName && typeof body.name !== 'string') {
    sendError(res, 400, 'invalid', 'A whiteboard needs a name (1-200 characters).');
    return;
  }
  const expect = body && 'expectGroup' in body ? body.expectGroup : undefined;
  if (expect !== undefined && expect !== null && typeof expect !== 'string') {
    sendError(res, 400, 'invalid', 'expectGroup is a group name or null.');
    return;
  }
  try {
    if (!hasGroup) {
      sendJson(res, 200, await renameWhiteboard(contextRoot, params.slug, body.name as string));
      return;
    }
    sendJson(res, 200, await patchWhiteboardMeta(contextRoot, params.slug, {
      ...(hasName ? { name: body.name as string } : {}),
      group: body.group,
      ...(expect !== undefined ? { expectGroup: expect === null ? null : readGroup(expect) ?? expect } : {}),
      by: 'owner',
    }));
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * DELETE /api/whiteboards/:slug → moves the board folder to `whiteboards/.trash/<slug>-<ms>/`
 * (store.ts `trashWhiteboard`). The trash is gitignored: a deleted board stays on this machine,
 * restorable, and never travels to teammates through brain sync.
 */
export async function handleWhiteboardDelete(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const slug = params.slug;
  if (slug === DEFAULT_WHITEBOARD.slug) {
    sendError(res, 409, 'conflict', `"${DEFAULT_WHITEBOARD.name}" is the default board and cannot be deleted; clear it instead.`);
    return;
  }
  try {
    const { id } = await trashWhiteboard(contextRoot, slug);
    // Its live link ends with it (tunel-paylasim C5 `board_gone`).
    closeBoardShares(contextRoot, slug);
    sendJson(res, 200, { ok: true, slug, trashed: `${TRASH_DIR}/${id}`, id });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** GET /api/whiteboards/trash → `{trash: [{id, slug, name, elements, deletedAt}]}`, newest first. */
export async function handleWhiteboardTrashList(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  sendJson(res, 200, { trash: listTrashedWhiteboards(contextRoot) });
}

/** POST /api/whiteboards/trash/:id/restore → `{slug}`: the board is back, under that slug. */
export async function handleWhiteboardRestore(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    sendJson(res, 200, await restoreWhiteboard(contextRoot, params.id));
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * POST /api/whiteboards/:slug/files/:id, the picture's raw bytes → `{id, mimeType}`. A picture
 * on the board is stored beside it (`files.ts`): the type is read from the bytes (PNG, JPEG,
 * GIF, WebP; never SVG), over 100MB (GitHub's file limit) is a 413, a missing board a 404. Writing an id that is
 * already stored is a no-op, so the page can retry an upload freely.
 */
export async function handleWhiteboardFilePost(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const raw = await readCappedBody(req, res, WHITEBOARD_MAX_FILE_BYTES);
  if (!raw) {
    if (!res.headersSent) sendError(res, 400, 'invalid', 'Could not read the request body.');
    return;
  }
  try {
    // The board must exist: a picture is never stored for a board that is not there.
    whiteboardRev(contextRoot, params.slug);
    const { id, mimeType, file } = writeBoardFile(contextRoot, params.slug, params.id, raw);
    // Its small copy is made now, in the background, for the next time the board opens.
    smallCopyFor({ file, mimeType });
    sendJson(res, 200, { id, mimeType });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * GET /api/whiteboards/:slug/files/:id → the picture's bytes, typed by what they are. Served
 * `nosniff` under a CSP that runs nothing, and cached for good: an id never changes its picture.
 *
 * `?size=small` → the picture's small copy (`picture-copies.ts`) with `X-Picture-Copy: small` and
 * the ORIGINAL's size in `X-Picture-Width`/`X-Picture-Height`; while there is none (not made
 * yet, never made for this picture or this machine) the original itself, `X-Picture-Copy: full`.
 * Revalidated on every use (`no-cache` + ETag): the same URL answers with the copy once it exists.
 */
export async function handleWhiteboardFileGet(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const safe = {
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
  try {
    const small = new URL(req.url ?? '/', 'http://localhost').searchParams.get('size') === 'small';
    if (!small) {
      const { bytes, mimeType } = readBoardFile(contextRoot, params.slug, params.id);
      res.writeHead(200, {
        'Content-Type': mimeType,
        'Content-Length': String(bytes.length),
        ...safe,
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
      res.end(bytes);
      return;
    }
    const src = locateBoardFile(contextRoot, params.slug, params.id);
    const copy = smallCopyFor(src);
    const bytes = copy.kind === 'small' ? readSmallCopy(copy.file) : null;
    const etag = `"${copy.tag}-${bytes ? 'small' : 'full'}"`;
    const head: Record<string, string> = { ...safe, 'Cache-Control': 'private, no-cache', ETag: etag, 'X-Picture-Copy': bytes ? 'small' : 'full' };
    if (bytes && copy.kind === 'small') {
      head['X-Picture-Width'] = String(copy.width);
      head['X-Picture-Height'] = String(copy.height);
    }
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, head);
      res.end();
      return;
    }
    const body = bytes ?? readBoardFile(contextRoot, params.slug, params.id).bytes;
    const mimeType = bytes && copy.kind === 'small' ? copy.mimeType : src.mimeType;
    res.writeHead(200, { ...head, 'Content-Type': mimeType, 'Content-Length': String(body.length) });
    res.end(body);
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * POST /api/whiteboards/groups/rename `{from, to}` → `{from, to, moved, skipped, failed}`.
 * `to: null` takes every board out of the group. Boards are matched by fold, each moved under
 * its own lock; a retry moves what is left (renameWhiteboardGroup).
 */
export async function handleWhiteboardGroupRename(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body || !('from' in body) || !('to' in body)) {
    sendError(res, 400, 'invalid', 'Send {from, to}: the group to rename and its new name (or null).');
    return;
  }
  try {
    sendJson(res, 200, await renameWhiteboardGroup(contextRoot, body.from, body.to, { by: 'owner' }));
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** GET /api/whiteboards/groups/order → `{order, empty}`: the explorer's group order, top first,
 *  and the empty folders the owner made (group-order.ts). */
export async function handleWhiteboardGroupOrderGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  sendJson(res, 200, readGroupsFile(contextRoot));
}

/** PUT /api/whiteboards/groups/order `{order}` → `{order}`. Replaces the whole order. */
export async function handleWhiteboardGroupOrderPut(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body || !('order' in body)) {
    sendError(res, 400, 'invalid', 'Send {order}: the group names, top first.');
    return;
  }
  try {
    sendJson(res, 200, { order: await writeGroupOrder(contextRoot, body.order) });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** POST /api/whiteboards/groups/empty `{add}` | `{remove}` → `{empty}`: make an empty folder, or
 *  forget one and the empty folders inside it (a folder with boards is renamed or deleted
 *  through /groups/rename, which moves its empty folders too). */
export async function handleWhiteboardEmptyFolders(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body || (!('add' in body) && !('remove' in body))) {
    sendError(res, 400, 'invalid', 'Send {add} or {remove}: a folder path.');
    return;
  }
  try {
    sendJson(res, 200, { empty: await editEmptyFolders(contextRoot, { add: body.add, remove: body.remove }) });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

// ─── Comments (whiteboard Tur 2, rapor §R2) ─────────────────────────────────
//
// Stored beside the board (`<slug>.comments.json`, comments.ts), never in it: a comment does not
// change the board's rev. The app writes as the owner, named by the people layer.

function ownerName(contextRoot: string): string {
  const name = resolveActivePerson(contextRoot).name;
  if (name) return name;
  try { return userInfo().username || 'Owner'; } catch { return 'Owner'; }
}

/** GET /api/whiteboards/:slug/comments → `{comments, rev}`, oldest first. */
export async function handleWhiteboardCommentsList(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    sendJson(res, 200, { comments: listComments(contextRoot, params.slug), rev: commentsRev(contextRoot, params.slug) });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** POST /api/whiteboards/:slug/comments `{text, x, y, elementId?, ox?, oy?, pictures?}` → `{comment}`;
 *  `pictures`: the paths the composer uploaded (comment-pictures.ts). */
export async function handleWhiteboardCommentAdd(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) { sendError(res, 400, 'invalid', 'Send {text, x, y} or {text, elementId}.'); return; }
  try {
    const comment = await addComment(contextRoot, params.slug, {
      text: body.text, x: body.x, y: body.y, elementId: body.elementId, ox: body.ox, oy: body.oy, size: body.size,
      w: body.w, h: body.h, t: body.t, version: body.version, layer: body.layer, scheme: body.scheme, token: body.token,
      pictures: body.pictures, projectRoot: projectRootOf(contextRoot),
      author: ownerName(contextRoot), by: 'owner',
    });
    sendJson(res, 201, { comment });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * POST /api/whiteboards/:slug/comments/:id `{action}`: `reply` (with `text`), `resolve`, `reopen`
 * → `{comment}`; `delete` → `{ok:true}`.
 */
export async function handleWhiteboardCommentAction(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  const action = body?.action;
  try {
    if (action === 'reply') {
      sendJson(res, 200, { comment: await replyToComment(contextRoot, params.slug, params.id, { text: body!.text, pictures: body!.pictures, projectRoot: projectRootOf(contextRoot), author: ownerName(contextRoot), by: 'owner' }) });
    } else if (action === 'resolve' || action === 'reopen') {
      sendJson(res, 200, { comment: await setCommentResolved(contextRoot, params.slug, params.id, action === 'resolve') });
    } else if (action === 'delete') {
      await deleteComment(contextRoot, params.slug, params.id);
      sendJson(res, 200, { ok: true });
    } else {
      sendError(res, 400, 'invalid', 'Send {action}: reply, resolve, reopen or delete.');
    }
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

// ─── Quick edit (plan tahta-hizli-duzenle C1) ───────────────────────────────
//
// One headless no-tool `claude -p` answers one JSON edit; the store applies it under the board's
// lock (quick-edit.ts). Main listener only for the laptop; the phone has its rows in
// ROUTE_POLICY; an app's page and backend are refused by `deniedForEveryone`.

const QUICK_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** GET /api/whiteboards/quick-edit/status → `{ok:true}` or `{ok:false, reason:'no_claude', text}`. */
export async function handleQuickEditStatus(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string,
): Promise<void> {
  sendJson(res, 200, quickEditStatus());
}

/** POST /api/whiteboards/:slug/quick-edit `{text, scope?, area?, attachments?, tool?, model?}` → 202 `{job}`.
 *  `attachments`: paths the composer's upload returned (the job reads only those, quick-attachments.ts).
 *  `tool` / `model`: the composer's model pick (quick-edit-tools.ts); absent = Claude Sonnet. */
export async function handleQuickEditStart(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > QUICK_TEXT_MAX) {
    sendError(res, 400, 'invalid', `Say what to change (1-${QUICK_TEXT_MAX} characters).`);
    return;
  }
  let scope: { ids: string[]; identities: Record<string, string> } | null = null;
  if (body?.scope !== undefined && body.scope !== null) {
    const s = body.scope as { ids?: unknown; identities?: unknown };
    if (!Array.isArray(s.ids) || !s.ids.every((id) => typeof id === 'string' && ELEMENT_ID_RE.test(id))) {
      sendError(res, 400, 'invalid', 'scope.ids are element ids.');
      return;
    }
    if (s.ids.length > QUICK_SCOPE_MAX) {
      sendError(res, 413, 'scope_too_big', `A quick edit takes at most ${QUICK_SCOPE_MAX} shapes; select fewer or ask the Super.`);
      return;
    }
    const identities: Record<string, string> = {};
    const raw = s.identities && typeof s.identities === 'object' && !Array.isArray(s.identities) ? s.identities as Record<string, unknown> : {};
    for (const id of s.ids as string[]) {
      const v = raw[id];
      if (typeof v === 'string' && /^-?\d{1,15}:-?\d{1,15}$/.test(v)) identities[id] = v;
    }
    scope = { ids: s.ids as string[], identities };
  }
  let area: QuickArea | null = null;
  if (body?.area !== undefined && body.area !== null) {
    area = readArea(body.area);
    if (!area) {
      sendError(res, 400, 'invalid', 'area is {x, y, w, h}: finite numbers, w and h from 8 to 20000.');
      return;
    }
  }
  let attachments: string[] = [];
  if (body?.attachments !== undefined && body.attachments !== null) {
    const a = body.attachments as unknown;
    if (!Array.isArray(a) || a.length > QUICK_ATTACH_MAX || !a.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 4096)) {
      sendError(res, 400, 'invalid', `attachments are up to ${QUICK_ATTACH_MAX} uploaded file paths.`);
      return;
    }
    attachments = a as string[];
  }
  const thread = readThread(body?.thread);
  if (!thread.ok) {
    if (thread.code === 'thread_too_big') sendError(res, 413, 'thread_too_big', `A chat's earlier turns are at most ${QUICK_THREAD_CHARS} characters.`);
    else sendError(res, 400, 'invalid', 'thread is a list of {ask, reply} strings.');
    return;
  }
  const pick = readQuickPick(body?.tool, body?.model);
  if (!pick) {
    sendError(res, 400, 'invalid', 'tool is claude, codex or antigravity; model is that tool\'s model name.');
    return;
  }
  try {
    whiteboardRev(contextRoot, params.slug);
  } catch (err) {
    sendWhiteboardError(res, err);
    return;
  }
  // Claude's sign-in is checked here; Codex and Antigravity say so from their own run (`tool`).
  const status = onDefaultTool(pick) ? quickEditStatus() : { ok: true as const };
  if (!status.ok) {
    sendJson(res, 412, { error: 'no_claude', message: status.text });
    return;
  }
  const started = startQuickEdit(contextRoot, params.slug, { text, scope, area, attachments, pick, selfOrigin: requestSelfOrigin(req), ...(thread.thread ? { thread: thread.thread } : {}) });
  if (!started.ok) {
    sendError(res, started.status, started.error, started.message);
    return;
  }
  sendJson(res, 202, { job: started.job });
}

/** GET /api/whiteboards/:slug/quick-edit/last → `{edit?: {id, reply, at, undone}}` (registered before `:job`). */
export async function handleQuickEditLast(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    whiteboardRev(contextRoot, params.slug);
  } catch (err) {
    sendWhiteboardError(res, err);
    return;
  }
  const rec = latestUndoable(readJournal(contextRoot, params.slug, requestSelfOrigin(req)));
  sendJson(res, 200, rec ? { edit: { id: rec.id, reply: rec.reply, at: rec.at, undone: rec.undone } } : {});
}

/** GET /api/whiteboards/:slug/quick-edit/:job → the job's view; 404 for another board or vault. */
export async function handleQuickEditJob(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const view = QUICK_ID_RE.test(params.job) ? readQuickJob(contextRoot, params.slug, params.job) : null;
  if (!view) { sendError(res, 404, 'not_found', 'No such quick edit on this board.'); return; }
  sendJson(res, 200, view);
}

/** POST /api/whiteboards/:slug/quick-edit/:job/stop → the job's state after the stop. */
export async function handleQuickEditStop(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const view = QUICK_ID_RE.test(params.job) ? stopQuickJob(contextRoot, params.slug, params.job) : null;
  if (!view) { sendError(res, 404, 'not_found', 'No such quick edit on this board.'); return; }
  sendJson(res, 200, view);
}

/**
 * POST /api/whiteboards/:slug/quick-edit/:edit/undo → `{elements, skipped}`: the forward inverse
 * write (C4) under the board's lock. 409 `not_latest` when a newer edit on this board is in force.
 */
export async function handleQuickEditUndo(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (!QUICK_ID_RE.test(params.edit)) { sendError(res, 404, 'not_found', 'No such quick edit on this board.'); return; }
  const selfOrigin = requestSelfOrigin(req);
  let refusal: { status: number; error: string; message: string } | null = null;
  let undo: { written: WhiteboardElement[]; skipped: string[] } | null = null;
  try {
    let records: ReturnType<typeof readJournal> = [];
    await mutateWhiteboard(contextRoot, params.slug, (board) => {
      records = readJournal(contextRoot, params.slug, selfOrigin);
      const rec = records.find((r) => r.id === params.edit);
      if (!rec || rec.undone) { refusal = { status: 404, error: 'not_found', message: 'No such quick edit to undo on this board.' }; return; }
      if (latestUndoable(records)?.id !== rec.id) { refusal = { status: 409, error: 'not_latest', message: 'A newer quick edit is in force; undo that one first.' }; return; }
      undo = undoQuickEdit(board, rec);
    }, {
      selfOrigin,
      onCommitted: () => {
        if (refusal || !undo) return;
        const rec = records.find((r) => r.id === params.edit)!;
        writeJournal(contextRoot, params.slug, rebaseAfterUndo(records, rec, (undo as { written: WhiteboardElement[] }).written));
      },
    });
    if (refusal) { const r = refusal as { status: number; error: string; message: string }; sendError(res, r.status, r.error, r.message); return; }
    const done = undo as { written: WhiteboardElement[]; skipped: string[] } | null;
    const ids = new Set((done?.written ?? []).map((e) => e.id));
    const fresh = readWhiteboard(contextRoot, params.slug).board.elements.filter((e) => ids.has(e.id));
    sendJson(res, 200, { elements: fresh, skipped: done?.skipped ?? [] });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

// ─── guest changes (wb-paylasim-yetki D5, G8) ─────────────────────────────

/**
 * `GET /api/whiteboards/:slug/guest-changes`: the board's guest rounds younger than 30 days (share
 * id, round, guest names, how many elements, when, undone, whether its link is open). Never a
 * guest's address or session.
 */
export async function handleWhiteboardGuestChanges(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    readWhiteboard(contextRoot, params.slug);
    const now = Date.now();
    const rounds = listGuestRecords(contextRoot, params.slug)
      .filter((r) => now - Date.parse(r.at) <= GUEST_RECORD_KEEP_MS && r.added.length + r.changed.length > 0)
      .map((r) => {
        const live = getShare(r.share);
        return {
          share: r.share, round: r.round, names: r.names, count: r.added.length + r.changed.length,
          at: r.at, undone: r.undoneAt !== null, open: !!live && (live.state === 'open' || live.state === 'starting'),
        };
      });
    sendJson(res, 200, { rounds });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/**
 * `POST /api/whiteboards/:slug/guest-undo {share, round}`: "Undo all" of one guest round, under the
 * board lock like every guest write; the round is marked undone in the same locked step. Elements
 * someone changed since are left and named in `skipped`. Never touches `guest-text` (G10).
 */
export async function handleWhiteboardGuestUndo(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await parseJsonBody(req);
  const share = body?.share;
  const round = body?.round;
  if (typeof share !== 'string' || !GUEST_SHARE_ID_RE.test(share) || typeof round !== 'number' || !Number.isInteger(round) || round < 1 || round > 1_000_000) {
    sendError(res, 400, 'bad_round', 'share (a live link id) and round (a positive integer) are required.');
    return;
  }
  const now = Date.now();
  let refusal: { status: number; error: string; message: string } | null = null;
  let rec: GuestRecord | null = null;
  let undo: { written: WhiteboardElement[]; skipped: string[] } | null = null;
  let labels: string[] = [];
  const markUndone = (): void => {
    if (refusal || !rec) return;
    writeGuestRecord(contextRoot, params.slug, { ...rec, undoneAt: new Date(now).toISOString() }, now);
  };
  try {
    const result = await mutateWhiteboard(contextRoot, params.slug, (board) => {
      rec = listGuestRecords(contextRoot, params.slug).find((r) => r.share === share && r.round === round) ?? null;
      if (!rec) { refusal = { status: 404, error: 'not_found', message: 'No such guest round on this board.' }; return; }
      if (rec.undoneAt !== null) { refusal = { status: 409, error: 'already_undone', message: 'These guest changes were already undone.' }; return; }
      const byId = new Map(board.elements.map((e) => [e.id, e]));
      undo = undoGuestRound(board, rec, now);
      labels = undo.skipped.map((id) => elementLabel(byId.get(id), id));
    }, {
      selfOrigin: requestSelfOrigin(req),
      // Marked once the board is written (or nothing changed): a failed rename leaves the round
      // offered, and undoing it again only skips what is already back.
      onCommitted: markUndone,
    });
    if (refusal) { const r = refusal as { status: number; error: string; message: string }; sendError(res, r.status, r.error, r.message); return; }
    const done = undo as { written: WhiteboardElement[]; skipped: string[] } | null;
    sendJson(res, 200, { rev: result.rev, undone: done?.written.length ?? 0, skipped: done?.skipped ?? [], skippedLabels: labels });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}
