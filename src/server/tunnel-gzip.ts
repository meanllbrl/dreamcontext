import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import { createGzip, gzip, gzipSync, constants, type Gzip } from 'node:zlib';
import { isTunnelSocket } from './phone-origin.js';
import { isTailnetAddress } from './remote-access.js';

/**
 * Gzip for answers that leave this Mac over a network (super/telefon-hiz).
 *
 * WHY. A phone reaches the Mac through a Cloudflare tunnel: every byte goes UP the Mac's own
 * uplink to the edge, and only the edge compresses it for the phone. The server sent everything
 * raw, so opening the phone app pushed the 7.8 MB dashboard script up the tunnel uncompressed:
 * 9.3 s for that one file on a good connection, measured (scripts/verify/phone-speed.mjs).
 * Compressed at the source the same file is 2.4 MB and arrives in a quarter of the time.
 *
 * WHO. Only a request that came over a tunnel (the phone listener, a live link, an App's fixed
 * host) or from a tailnet address, and only when it accepts gzip. The laptop's own loopback
 * answers stay byte for byte as before: compressing there costs CPU and saves nothing.
 *
 * WHAT. A buffered body of a text type, 1 KB or more ({@link gzipBody}); a static file through a
 * small cache of its compressed bytes ({@link gzipStatic}): the dashboard's files are
 * content-hashed and immutable, so each is compressed once, off the event loop.
 */

/** Below this a gzip header costs more than it saves. */
export const MIN_GZIP_BYTES = 1024;

/** The cache of compressed static files never holds more than this. */
export const STATIC_CACHE_MAX_BYTES = 48 * 1024 * 1024;

const TEXT_TYPE = /^(text\/|application\/(json|javascript|manifest\+json|xml|wasm)|image\/svg\+xml)/i;

/** Is this content type worth compressing? Text and JSON yes; images, audio, video, fonts no
 *  (already compressed), and never a stream (`text/event-stream` must reach the client as it is
 *  written, a gzip stream would hold it back). */
export function compressibleType(contentType: string | number | readonly string[] | undefined): boolean {
  const t = typeof contentType === 'string' ? contentType : '';
  return TEXT_TYPE.test(t) && !/event-stream/i.test(t);
}

/** Does the client accept gzip? (`gzip;q=0` refuses it.) */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(',') : header ?? '';
  return raw.split(',').some((part) => {
    const [name, ...params] = part.trim().split(';').map((s) => s.trim());
    if (name.toLowerCase() !== 'gzip' && name !== '*') return false;
    const q = params.find((p) => p.startsWith('q='));
    return !q || Number(q.slice(2)) > 0;
  });
}

/** Should this request's answer be gzipped: it came over a tunnel or a tailnet, and accepts it. */
export function gzipWanted(req: IncomingMessage | undefined | null): boolean {
  if (!req || req.method === 'HEAD') return false;
  if (!acceptsGzip(req.headers?.['accept-encoding'])) return false;
  return isTunnelSocket(req) || isTailnetAddress(req.socket?.remoteAddress);
}

/** Add `Accept-Encoding` to a `Vary` header value, keeping what it had. */
function withVary(v: string | number | readonly string[] | undefined): string {
  const have = (Array.isArray(v) ? v.join(',') : typeof v === 'string' ? v : '').split(',').map((s) => s.trim()).filter(Boolean);
  if (have.some((s) => s === '*' || s.toLowerCase() === 'accept-encoding')) return have.join(', ');
  return [...have, 'Accept-Encoding'].join(', ');
}

/** An answer never gzipped by its status: no body (1xx, 204, 304) or a byte range (206), whose
 *  `Content-Range` names bytes of the plain body. */
function keepsItsBody(status: number): boolean {
  return status < 200 || status === 204 || status === 206 || status === 304;
}

/**
 * A buffered answer, gzipped when {@link gzipWanted}, the type is text, it is big enough and it
 * is not already encoded. Returns the body and headers to send (the same objects when nothing
 * changed); `Content-Length` follows the body.
 */
export function gzipBody(
  req: IncomingMessage | undefined | null,
  status: number,
  body: string | Buffer,
  headers: OutgoingHttpHeaders,
): { body: string | Buffer; headers: OutgoingHttpHeaders } {
  if (keepsItsBody(status) || headers['Content-Range'] || headers['content-range']) return { body, headers };
  const ct = headers['Content-Type'] ?? headers['content-type'];
  if (headers['Content-Encoding'] || headers['content-encoding']) return { body, headers };
  const size = typeof body === 'string' ? Buffer.byteLength(body) : body.length;
  if (size < MIN_GZIP_BYTES || !compressibleType(ct) || !gzipWanted(req)) return { body, headers };
  const out = gzipSync(body, { level: constants.Z_DEFAULT_COMPRESSION });
  const next: OutgoingHttpHeaders = { ...headers };
  delete next['content-length'];
  next['Content-Length'] = out.length;
  next['Content-Encoding'] = 'gzip';
  next.Vary = withVary(headers.Vary ?? headers.vary);
  delete next.vary;
  return { body: out, headers: next };
}

/**
 * A STREAMED answer (an App's file, an App backend's response): when it should be gzipped, the
 * headers to send and the gzip stream to pipe the body through; null leaves it as it is. Each
 * chunk is flushed as it comes (`Z_SYNC_FLUSH`), so a response written bit by bit still
 * arrives bit by bit. A body of unknown or tiny length is gzipped only when it is text.
 */
export function gzipStream(
  req: IncomingMessage | undefined | null,
  status: number,
  headers: OutgoingHttpHeaders,
): { headers: OutgoingHttpHeaders; gz: Gzip } | null {
  if (keepsItsBody(status)) return null;
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (lower['content-encoding'] || lower['content-range'] || !compressibleType(lower['content-type'] as string | undefined)) return null;
  const len = Number(lower['content-length']);
  if (Number.isFinite(len) && len < MIN_GZIP_BYTES) return null;
  if (!gzipWanted(req)) return null;
  const next: OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    const l = k.toLowerCase();
    if (l === 'content-length' || l === 'vary') continue;
    // Another encoding of the same content: a strong tag becomes weak, so a revalidation still hits.
    next[k] = l === 'etag' && typeof v === 'string' && !v.startsWith('W/') ? `W/${v}` : v;
  }
  next['Content-Encoding'] = 'gzip';
  next.Vary = withVary(lower.vary as string | undefined);
  return { headers: next, gz: createGzip({ flush: constants.Z_SYNC_FLUSH }) };
}

// ─── Static files: compressed once, cached by path, size and mtime ─────────────

interface CacheEntry { key: string; gz: Promise<Buffer>; bytes: number }
const staticCache = new Map<string, CacheEntry>();
let staticBytes = 0;

function evictTo(max: number): void {
  for (const [path, e] of staticCache) {
    if (staticBytes <= max) break;
    staticCache.delete(path);
    staticBytes -= e.bytes;
  }
}

/**
 * The gzipped bytes of a static file, compressed off the event loop and kept (least recently
 * used first out) up to {@link STATIC_CACHE_MAX_BYTES}. The same file asked twice at once is
 * compressed once. A changed file (other size or mtime) is compressed again.
 */
export function gzipStatic(path: string, raw: Buffer, mtimeMs: number): Promise<Buffer> {
  const key = `${raw.length}:${mtimeMs}`;
  const hit = staticCache.get(path);
  if (hit && hit.key === key) {
    // Touch: most recently used goes last.
    staticCache.delete(path);
    staticCache.set(path, hit);
    return hit.gz;
  }
  if (hit) { staticCache.delete(path); staticBytes -= hit.bytes; }
  const entry: CacheEntry = { key, bytes: 0, gz: Promise.resolve(Buffer.alloc(0)) };
  entry.gz = new Promise<Buffer>((resolve, reject) => {
    gzip(raw, { level: constants.Z_BEST_COMPRESSION }, (err, out) => {
      if (err) { if (staticCache.get(path) === entry) staticCache.delete(path); reject(err); return; }
      if (staticCache.get(path) === entry) {
        entry.bytes = out.length;
        staticBytes += out.length;
        evictTo(STATIC_CACHE_MAX_BYTES);
      }
      resolve(out);
    });
  });
  staticCache.set(path, entry);
  return entry.gz;
}

/** The headers of a gzipped static answer: the plain ones plus the encoding. */
export function gzipHeaders(headers: OutgoingHttpHeaders, length: number): OutgoingHttpHeaders {
  return { ...headers, 'Content-Length': length, 'Content-Encoding': 'gzip', Vary: withVary(headers.Vary) };
}

/** Tests only. */
export function resetGzipCacheForTests(): void {
  staticCache.clear();
  staticBytes = 0;
}

/** Tests only: what the static cache holds. */
export function gzipCacheStats(): { files: number; bytes: number } {
  return { files: staticCache.size, bytes: staticBytes };
}
