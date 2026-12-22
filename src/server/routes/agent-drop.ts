import type { IncomingMessage, ServerResponse } from 'node:http';
import { closeSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, statfsSync, unlinkSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { readFile } from 'node:fs/promises';
import { sendJson, sendError } from '../middleware.js';
import { ensureTmpGitignored, pruneDrops } from '../../lib/agent-drops.js';
import { isDesktop } from '../desktop.js';
import { sanitizeDropFilename } from '../../lib/filename.js';
import { sniffImageType as sniffImage, EXT_BY_IMAGE_TYPE, type ImageMimeType } from '../../lib/image-sniff.js';
import { randomBytes } from 'node:crypto';
import { isPhoneSocket } from '../phone-origin.js';
import { isLoopbackPeer } from '../network-auth.js';
import { projectRootOf } from './agent-spawn-shared.js';
import { authFor, deviceIdHash } from '../handsfree-auth.js';
import {
  PHONE_DROPS_MAX_BYTES, PHONE_MAX_PHOTO_BYTES, PHONE_PHOTO_PREFIX, acquirePhonePhoto, releasePhonePhoto,
} from '../../lib/handsfree/mac/photo-limits.js';

/**
 * POST /api/agent/drop — receive ANY file dropped, pasted or picked in the composer, write it
 * under the vault's `_dream_context/tmp/agent-drops/`, and return its absolute path so the chat
 * quotes it into the message (the agent reads it by path).
 *
 * NO SIZE LIMIT ON THE FILE (owner, 2026-12-06: "video size limiti mi var varsa olmasın"). One
 * REQUEST is bounded instead ({@link DROP_CHUNK_MAX_BYTES}): a file larger than one part comes as
 * PARTS of one upload (`X-Dreamcontext-Upload: <id>`, `-Offset`, `-Total`, `-Last: 1`), appended
 * to `upload-<id>.part` in the drop folder and renamed to its final name on the last part. Why
 * parts and not one stream: the phone reaches the Mac through a Cloudflare tunnel, which refuses
 * a request body over 100 MB, and a part is also all the server ever holds in memory.
 * What still refuses: a write that would leave the Mac's disk under {@link DROP_DISK_FLOOR_BYTES},
 * and the phone's own ceilings (photo-limits.ts).
 *
 * Hardened as before: basename-only filename sanitize, images recognised by their BYTES, the
 * gitignored temp dir, the 7-day prune (which also clears an abandoned part).
 */

/** The most one REQUEST may carry (a whole small file, or one part of a large one). Under the
 *  tunnel's 100 MB body limit; the client sends {@link DROP_CHUNK_BYTES}-sized parts. */
export const DROP_CHUNK_MAX_BYTES = 64 * 1024 * 1024;
/** Back-compat name: the per-request bound, no longer a file size limit. */
export const MAX_DROP_BYTES = DROP_CHUNK_MAX_BYTES;
/** A drop never leaves the Mac's disk with less than this free. */
export const DROP_DISK_FLOOR_BYTES = 2 * 1024 * 1024 * 1024;

/** Re-exported for back-compat with callers/tests that import from this route. */
export type DropImageType = ImageMimeType;

const EXT_BY_TYPE = EXT_BY_IMAGE_TYPE;

/**
 * Identify an image by its MAGIC BYTES (not a trusted header). Returns the canonical
 * content-type, or null for anything outside the allow-list. Thin re-export of the
 * shared {@link sniffImage} so the drop route and the GitHub image bridge agree.
 */
export function sniffImageType(buf: Buffer): DropImageType | null {
  return sniffImage(buf);
}

/** Moved to `src/lib/filename.ts` (shared with task attachments); re-exported for callers/tests. */
export { sanitizeDropFilename };

/** Decode the URI-encoded filename header (the client encodes to keep it ASCII-safe). */
function decodeFilenameHeader(h: string | string[] | undefined): string {
  const v = Array.isArray(h) ? h[0] : h;
  if (!v) return '';
  try { return decodeURIComponent(v); } catch { return v; }
}

/**
 * Stream the request body with a per-chunk size cap. Resolves the assembled buffer, or
 * null if the cap was exceeded (413 already sent), the stream errored, or the client went away
 * before the end (an aborted phone upload must free its gate slot, so `close` settles it too).
 */
function readCappedBody(
  req: IncomingMessage,
  res: ServerResponse,
  limit: number = DROP_CHUNK_MAX_BYTES,
  tooLarge = 'One request carries at most 64 MB; a larger file is sent in parts.',
): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: Buffer | null) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        sendError(res, 413, 'too_large', tooLarge);
        req.destroy();
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
    req.on('close', () => finish(null));
  });
}

/** A phone file's sanitized name, kept under the file system's 255-byte limit with its extension. */
export function clampName(name: string, max = 120): string {
  if (name.length <= max) return name;
  const ext = /\.[A-Za-z0-9]{1,12}$/.exec(name)?.[0] ?? '';
  return `${name.slice(0, max - ext.length)}${ext}`;
}

/** Bytes of phone uploads (and their unfinished parts) already in the drop folder. */
function phoneDropBytes(dir: string): number {
  let total = 0;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(PHONE_PHOTO_PREFIX)) continue;
      try { total += statSync(join(dir, name)).size; } catch { /* gone meanwhile */ }
    }
  } catch { /* no folder yet */ }
  return total;
}

/** Free bytes on the disk holding `dir`, or null when the platform cannot say. */
function freeBytes(dir: string): number | null {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch { return null; }
}

/** One part of a multi-part upload, read from its headers. `null`: a whole file in one request. */
export interface DropPart { id: string; offset: number; total: number | null; last: boolean }

const header = (req: IncomingMessage, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/** Parse the part headers, pure over the header map: `null` for a single-request file, `'bad'`
 *  for a malformed one (an id that is not 16-64 hex, a negative or non-integer offset). */
export function readDropPart(req: Pick<IncomingMessage, 'headers'>): DropPart | null | 'bad' {
  const id = header(req as IncomingMessage, 'x-dreamcontext-upload');
  if (id === undefined) return null;
  if (!/^[a-f0-9]{16,64}$/.test(id)) return 'bad';
  const offset = Number(header(req as IncomingMessage, 'x-dreamcontext-offset') ?? '0');
  if (!Number.isSafeInteger(offset) || offset < 0) return 'bad';
  const rawTotal = header(req as IncomingMessage, 'x-dreamcontext-total');
  const total = rawTotal === undefined || rawTotal === '' ? null : Number(rawTotal);
  if (total !== null && (!Number.isSafeInteger(total) || total < 0)) return 'bad';
  return { id, offset, total, last: header(req as IncomingMessage, 'x-dreamcontext-last') === '1' };
}

/** The first bytes of a file (enough to sniff an image). */
function headBytes(path: string): Buffer {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(32);
    const n = readSync(fd, b, 0, 32, 0);
    return b.subarray(0, n);
  } finally { closeSync(fd); }
}

/**
 * Land one request's bytes: a whole file, or one part of a multi-part upload. Shared by the
 * desktop and the phone; `phone` adds the server-chosen name, the photo cap and the project's
 * phone ceiling. Sends the response itself.
 */
function landDrop(req: IncomingMessage, res: ServerResponse, contextRoot: string, buf: Buffer, phone: boolean): void {
  const part = readDropPart(req);
  if (part === 'bad') { sendError(res, 400, 'bad_part', 'Malformed upload part headers.'); return; }
  if (!part && buf.length === 0) { sendError(res, 400, 'empty', 'No file data was received.'); return; }

  // contextRoot is ALREADY <vault>/_dream_context — write to its tmp dir, no re-nest.
  const dropDir = join(contextRoot, 'tmp', 'agent-drops');
  try {
    mkdirSync(dropDir, { recursive: true });
    ensureTmpGitignored(contextRoot);
    if (!part || part.offset === 0) pruneDrops(dropDir);
  } catch (err) {
    console.error('[agent-drop] could not prepare drop dir', err);
    sendError(res, 500, 'mkdir_failed', 'Could not prepare the drop directory.');
    return;
  }

  // Room is decided once, before the first byte of a file lands (its declared total when sent).
  if (!part || part.offset === 0) {
    const incoming = part?.total ?? buf.length;
    if (phone && phoneDropBytes(dropDir) + incoming > PHONE_DROPS_MAX_BYTES) {
      sendError(res, 507, 'drops_full', 'Too many phone uploads are waiting in this project; older ones are removed after a week.');
      return;
    }
    const free = freeBytes(dropDir);
    if (free !== null && free - incoming < DROP_DISK_FLOOR_BYTES) {
      sendError(res, 507, 'disk_full', 'The Mac does not have enough free disk space for this file.');
      return;
    }
  }

  const rawName = decodeFilenameHeader(req.headers['x-dreamcontext-filename']);
  const finalPathFor = (sniffed: ImageMimeType | null): string => {
    if (!phone) return join(dropDir, `${Date.now()}-${sanitizeDropFilename(rawName, sniffed ? EXT_BY_TYPE[sniffed] : '')}`);
    const stem = `${PHONE_PHOTO_PREFIX}${Date.now()}-${randomBytes(4).toString('hex')}`;
    return join(dropDir, sniffed ? `${stem}${EXT_BY_TYPE[sniffed]}` : `${stem}-${clampName(sanitizeDropFilename(rawName, '.bin'))}`);
  };
  const photoTooLarge = (sniffed: ImageMimeType | null, size: number) => phone && sniffed !== null && size > PHONE_MAX_PHOTO_BYTES;

  if (!part) {
    // Any file type is accepted. An image is verified by magic bytes so we can give it a canonical
    // extension; a NON-image is saved verbatim and its PATH handed to the agent.
    const sniffed = sniffImageType(buf);
    if (photoTooLarge(sniffed, buf.length)) { sendError(res, 413, 'too_large', 'A photo from the phone can be at most 10 MB.'); return; }
    const finalPath = finalPathFor(sniffed);
    try {
      writeFileSync(finalPath, buf, { flag: phone ? 'wx' : 'w' });
    } catch (err) {
      console.error('[agent-drop] could not write drop', err);
      sendError(res, 500, 'write_failed', 'Could not save the file.');
      return;
    }
    sendJson(res, 200, { path: finalPath, contentType: sniffed });
    return;
  }

  // A part: appended in order to `upload-<id>.part`; an out-of-order part answers where it stands.
  const partPath = join(dropDir, `${phone ? PHONE_PHOTO_PREFIX : ''}upload-${part.id}.part`);
  let have = 0;
  try {
    const st = lstatSync(partPath);
    if (!st.isFile()) { sendError(res, 400, 'bad_part', 'The upload part is not a file.'); return; }
    have = st.size;
  } catch { /* no part yet */ }
  if (part.offset !== have) { sendJson(res, 409, { error: 'offset', received: have }); return; }
  try {
    if (buf.length) writeFileSync(partPath, buf, { flag: part.offset === 0 ? 'wx' : 'a' });
  } catch (err) {
    console.error('[agent-drop] could not write upload part', err);
    sendError(res, 500, 'write_failed', 'Could not save the file.');
    return;
  }
  const size = have + buf.length;
  if (!part.last) { sendJson(res, 200, { received: size }); return; }
  if (size === 0) { try { unlinkSync(partPath); } catch { /* gone */ } sendError(res, 400, 'empty', 'No file data was received.'); return; }
  let sniffed: ImageMimeType | null = null;
  try { sniffed = sniffImageType(headBytes(partPath)); } catch { /* unreadable: a plain file */ }
  if (photoTooLarge(sniffed, size)) {
    try { unlinkSync(partPath); } catch { /* gone */ }
    sendError(res, 413, 'too_large', 'A photo from the phone can be at most 10 MB.');
    return;
  }
  const finalPath = finalPathFor(sniffed);
  try {
    renameSync(partPath, finalPath);
  } catch (err) {
    console.error('[agent-drop] could not finish upload', err);
    sendError(res, 500, 'write_failed', 'Could not save the file.');
    return;
  }
  sendJson(res, 200, { path: finalPath, contentType: sniffed });
}

/**
 * The hands-free PHONE's photo or file (task hands-free-phone-shows-every-picture…, D5; any file
 * type since the owner's 2026-10-27 report, "zip ve dosya da yükleyebilelim"; any SIZE since
 * 2026-12-06): the one remote caller this route takes, decided per socket (the tunnel dials from
 * 127.0.0.1, so never by address), with caps of its own (lib/handsfree/mac/photo-limits.ts):
 *   • one request at most {@link DROP_CHUNK_MAX_BYTES}; a larger file arrives in parts;
 *   • a body that turns out to be an image is held to the photo cap (10 MB);
 *   • the device's gate is taken BEFORE each request's body (2 in flight, a minute's budget) and
 *     always released;
 *   • an image is recognised by its BYTES and named by the server alone; anything else keeps its
 *     sanitized basename behind the server's own unique prefix. The client's content type is ignored;
 *   • the bytes are written as they came: never decoded, never extracted (a zip stays a zip);
 *   • it lands only in this project's gitignored tmp, under the project's phone ceiling.
 * The answer is the absolute path the chat quotes into the message, exactly as a desktop drop's.
 */
async function handlePhoneDrop(req: IncomingMessage, res: ServerResponse, contextRoot: string): Promise<void> {
  const device = authFor(req) ? deviceIdHash(req) : null;
  if (!device) { sendError(res, 401, 'unauthenticated', 'Sign in first.'); return; }
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > DROP_CHUNK_MAX_BYTES) {
    sendError(res, 413, 'too_large', 'One request carries at most 64 MB; a larger file is sent in parts.');
    req.destroy();
    return;
  }
  const verdict = acquirePhonePhoto(device);
  if (verdict !== 'ok') {
    sendJson(res, 429, {
      error: 'photo_busy',
      message: verdict === 'busy' ? 'Another photo is still uploading.' : 'Too many photos in the last minute.',
    });
    req.resume();
    return;
  }
  try {
    const buf = await readCappedBody(req, res);
    if (!buf) return;
    landDrop(req, res, contextRoot, buf, true);
  } finally {
    releasePhonePhoto(device);
  }
}

export async function handleAgentDrop(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // The phone first: `isDesktop()` is process-wide, so it says nothing about who is asking.
  if (isPhoneSocket(req)) { await handlePhoneDrop(req, res, contextRoot); return; }
  if (!isDesktop()) {
    sendError(res, 403, 'desktop_only', 'Agent file drop is only available in the desktop app.');
    return;
  }
  const buf = await readCappedBody(req, res);
  if (!buf) return; // 413 already sent, or read error (response left to the caller's 500 path)
  landDrop(req, res, contextRoot, buf, false);
}

/**
 * POST /api/agent/drop-path `{ path }` — a picture the owner picked with the composer's
 * "Attach files…" (owner 2026-10-28). The native picker hands back a PATH, and a path outside the
 * project is something the page can neither show nor read; a pasted picture's bytes, though, land
 * in this project's drop folder, where its chip shows a thumbnail and the sent bubble draws it.
 * So a picked picture is copied there too, and from then on it IS a pasted picture: one chip, one
 * message line, one bubble.
 *
 * Desktop only and never the phone (whose socket the tunnel dials from 127.0.0.1). The path must
 * be absolute and literal (no climb, no null byte, no `//host` spelling on Windows), a regular
 * file within the drop cap, and a picture by its BYTES (PNG/JPEG/WebP/GIF): anything else is
 * refused, so this copies nothing a paste could not have. A picture already inside the project is
 * not copied: its own path comes back, so the agent edits the real file. The copy gets the server's canonical
 * extension and lands only in the gitignored temp dir, pruned after a week like every drop.
 */
export async function handleAgentDropPath(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // A loopback peer only: a server bound off loopback (`--host`) must not let a token holder stage
  // any picture on the Mac into the project, where `/api/agent/file` would serve it ungranted.
  if (isPhoneSocket(req) || !isDesktop() || !isLoopbackPeer(req)) {
    sendError(res, 403, 'desktop_only', 'Attaching a picked file is only available in the desktop app.');
    return;
  }
  const raw = await readCappedBody(req, res, 16 * 1024, 'Request too large.');
  if (!raw) return;
  let target = '';
  try {
    const body = JSON.parse(raw.toString('utf-8')) as { path?: unknown };
    if (typeof body.path === 'string') target = body.path;
  } catch { /* invalid body → the guard below */ }
  const win = process.platform === 'win32';
  const absolute = win ? /^[A-Za-z]:[\\/]/.test(target) : target.startsWith('/');
  const climb = win ? /(^|[\\/])\.\.([\\/]|$)/ : /(^|\/)\.\.(\/|$)/;
  if (!absolute || target.includes('\0') || climb.test(target)) {
    sendError(res, 400, 'invalid_path', 'An absolute, literal file path is required.');
    return;
  }
  let st: ReturnType<typeof statSync>;
  try { st = statSync(target); } catch { sendError(res, 404, 'not_found', 'File not found.'); return; }
  if (!st.isFile()) { sendError(res, 400, 'not_a_file', 'Only a file can be attached here.'); return; }
  if (st.size > MAX_DROP_BYTES) { sendError(res, 413, 'too_large', 'The picture is too large to copy; its own path is used.'); return; }
  let buf: Buffer;
  try { buf = await readFile(target); } catch { sendError(res, 404, 'not_found', 'File could not be read.'); return; }
  const sniffed = sniffImageType(buf);
  if (!sniffed) { sendError(res, 415, 'not_a_picture', 'Only a picture can be attached as a chip.'); return; }
  // A picture already inside the project is not copied: the agent must get THAT file (to edit,
  // resize, use), and the page can already show it from where it is.
  // Real paths on both sides, as `/api/agent/file` decides inside/outside (a symlinked project).
  const real = (p: string) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
  const root = real(projectRootOf(contextRoot));
  if (real(target).startsWith(root + sep)) { sendJson(res, 200, { path: target, contentType: sniffed }); return; }

  const dropDir = join(contextRoot, 'tmp', 'agent-drops');
  try {
    mkdirSync(dropDir, { recursive: true });
    ensureTmpGitignored(contextRoot);
    pruneDrops(dropDir);
  } catch (err) {
    console.error('[agent-drop] could not prepare drop dir', err);
    sendError(res, 500, 'mkdir_failed', 'Could not prepare the drop directory.');
    return;
  }
  const safeName = clampName(sanitizeDropFilename(basename(target), EXT_BY_TYPE[sniffed]));
  const finalPath = join(dropDir, `${Date.now()}-${randomBytes(3).toString('hex')}-${safeName}`);
  try {
    writeFileSync(finalPath, buf, { flag: 'wx' });
  } catch (err) {
    console.error('[agent-drop] could not copy picked picture', err);
    sendError(res, 500, 'write_failed', 'Could not save the picture.');
    return;
  }
  sendJson(res, 200, { path: finalPath, contentType: sniffed });
}
