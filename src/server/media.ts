import { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';

/**
 * Media types this server will stream. Kept separate from the static server's
 * MIME table because these are the extensions that MUST be range-served: a
 * `<video>`/`<audio>` element seeks by issuing Range requests, so the answer to
 * "is this streamable media?" and "what byte-range behaviour does it need?" are
 * the same question.
 */
export const MEDIA_MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};

/** The content type for a streamable media extension, or null if it isn't one. */
export function mediaContentType(ext: string): string | null {
  return MEDIA_MIME_TYPES[ext.toLowerCase()] ?? null;
}

/** The file's tag again, under our own name, and the phone's question about the copy it keeps.
 *  A phone reaches the Mac through a tunnel's edge, and an edge may drop `ETag` or `If-None-Match`:
 *  on the owner's fixed address no answer was a 304 (28-29 Dec, 12,000 requests), so his files
 *  came down again at every look. Nothing on the way touches a header it does not know. */
export const FILE_TAG_HEADER = 'X-Dreamcontext-File-Tag';
export const FILE_HAVE_HEADER = 'X-Dreamcontext-File-Have';

/** Answers "you hold these bytes already" when the request names `etag`; false = send the file.
 *  Asked by our own header it is a 204 carrying the tag (an edge that never saw a conditional
 *  request has no reason to pass a 304 on), asked by the browser's it is the plain 304. */
export function answerUnchanged(req: IncomingMessage, res: ServerResponse, etag: string, cacheControl: string): boolean {
  const ours = etagMatches(req.headers[FILE_HAVE_HEADER.toLowerCase()], etag);
  if (!ours && !etagMatches(req.headers['if-none-match'], etag)) return false;
  res.writeHead(ours ? 204 : 304, { ETag: etag, [FILE_TAG_HEADER]: etag, 'Cache-Control': cacheControl });
  res.end();
  return true;
}

/**
 * Stream `abs` with byte-range support. `<video>`/`<audio>` seek by issuing Range
 * requests, and a server that answers 200-with-everything makes a clip unseekable
 * — Safari (and therefore the desktop app's WKWebView) refuses to play it at all
 * — so `Accept-Ranges` and a correct 206 are load-bearing here, not an
 * optimisation. Streaming also keeps a 40MB capture off the heap.
 *
 * `cacheControl` differs by caller: a user's own files revalidate (`REVALIDATE` with
 * `etag` from {@link fileEtag}: his working tree changes under the same URL), announcement
 * clips are `no-cache` (authored between releases, same URL, new bytes — see
 * `cacheControlFor`).
 */
export function serveMedia(
  req: IncomingMessage,
  res: ServerResponse,
  abs: string,
  size: number,
  contentType: string,
  cacheControl = 'no-store',
  etag?: string,
): void {
  // A PDF is shown in a frame of the app's OWN page (PdfViewer): on the phone listener, which
  // stamps every response `frame-ancestors 'none'`, that frame was refused and no PDF opened on
  // the phone. Its own origin may frame it; any other site still may not.
  if (contentType === 'application/pdf' && /frame-ancestors 'none'/.test(String(res.getHeader?.('Content-Security-Policy') ?? ''))) {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }
  const common = { 'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Cache-Control': cacheControl, ...(etag ? { ETag: etag, [FILE_TAG_HEADER]: etag } : {}) };
  // A revalidation of bytes the browser already holds: no body (RFC 9110 13.1.2 evaluates
  // If-None-Match before Range, so a seeking clip revalidates the same way).
  if (etag && answerUnchanged(req, res, etag, cacheControl)) return;
  // The viewer went away while the caller was still deciding (a tile unmounted during a preview
  // conversion): a stream opened now would never see a close and keep its file open.
  if (res.destroyed || req.destroyed) return;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');

  let start = 0;
  let end = size - 1;
  if (range) {
    const [, rawStart, rawEnd] = range;
    // `bytes=-` names neither a start nor an end: unsatisfiable by definition.
    if (rawStart === '' && rawEnd === '') {
      res.writeHead(416, { ...common, 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    if (rawStart === '') {
      // `bytes=-N` — the trailing N bytes.
      start = Math.max(0, size - Number(rawEnd));
    } else {
      start = Number(rawStart);
      if (rawEnd !== '') end = Math.min(end, Number(rawEnd));
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { ...common, 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
  }

  const length = end - start + 1;
  res.writeHead(range ? 206 : 200, {
    ...common,
    'Content-Length': length,
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  });
  if (req.method === 'HEAD') { res.end(); return; }

  const stream = createReadStream(abs, { start, end });
  stream.on('error', () => { res.destroy(); });
  // A viewer that seeks away (or a closed pane) aborts the response — release the
  // fd rather than reading the rest of a large file into a socket nobody is
  // listening to.
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

/**
 * Cache headers for a file served from the user's own tree, which changes in place under the same
 * URL: the browser keeps the bytes but asks every time (`no-cache`), and an unchanged file answers
 * 304 with no body. The tag is the file's size and mtime (plus the variant, a downscaled preview),
 * so a file rewritten in place is a new tag at once. Before this the agent and vault routes sent
 * `no-store`, and every remount of a picture (a stage card moving, a filmstrip scrolling, a tab
 * coming back) downloaded and decoded a multi-megabyte screenshot again.
 */
export const REVALIDATE = 'private, no-cache';

export function fileEtag(st: { size: number; mtimeMs: number }, variant = ''): string {
  return `W/"${st.size.toString(36)}-${st.mtimeMs.toString(36)}${variant ? `-${variant}` : ''}"`;
}

/** Does an If-None-Match header name this tag? `*`, a list, and the weak form all count. */
export function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const want = etag.replace(/^W\//, '');
  const list = (Array.isArray(header) ? header.join(',') : header).split(',').map((s) => s.trim());
  return list.some((t) => t === '*' || t.replace(/^W\//, '') === want);
}
