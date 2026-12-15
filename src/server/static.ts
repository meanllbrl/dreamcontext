import { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { mediaContentType, serveMedia } from './media.js';
import { isPhoneSocket } from './phone-origin.js';
import { findRetainedAsset, retainBuildAssets } from './retained-assets.js';
import { MIN_GZIP_BYTES, compressibleType, gzipBody, gzipHeaders, gzipStatic, gzipWanted } from './tunnel-gzip.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

/** Long-lived immutable caching is only correct for content-hashed assets. */
export function cacheControlFor(pathname: string, ext: string): string {
  if (ext === '.html') return 'no-cache';
  // The phone splash files keep fixed names (iOS links them by name): a day, never a year.
  if (pathname.startsWith('/splash/')) return 'public, max-age=86400';
  return 'public, max-age=31536000, immutable';
}

/** The flag the dashboard reads synchronously before its first render
 *  (`dashboard/src/lib/phoneSurface.ts`): a Mac-mode phone socket. */
export const MAC_SURFACE_META = '<meta name="dreamcontext-surface" content="mac" />';

export type IndexSurface = 'mac' | null;

/** Which surface marker one request's index.html carries. */
export function indexSurfaceFor(req: IncomingMessage): IndexSurface {
  return isPhoneSocket(req) ? 'mac' : null;
}

/**
 * The SPA's index.html as served: on a Mac-mode phone socket it carries {@link MAC_SURFACE_META},
 * so the page knows it is the phone surface before its first render. The SPA index has no CSP
 * (only the phone's own login/offline pages do), so a plain meta tag is safe.
 */
export function indexHtmlFor(content: Buffer, surface: IndexSurface = null): Buffer {
  const meta = surface === 'mac' ? MAC_SURFACE_META : null;
  if (!meta) return content;
  const html = content.toString('utf8');
  const at = html.search(/<head[^>]*>/i);
  if (at < 0) return Buffer.from(meta + html, 'utf8');
  const end = html.indexOf('>', at) + 1;
  return Buffer.from(html.slice(0, end) + meta + html.slice(end), 'utf8');
}

/**
 * Serve static files from a directory. Falls back to index.html for SPA routing.
 */
export function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  staticDir: string,
): void {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  let filePath = join(staticDir, url.pathname);

  // Prevent directory traversal
  if (!filePath.startsWith(staticDir)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  // If path is a directory, try index.html
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = join(filePath, 'index.html');
  }

  // A chunk an older build named, still open in a tab, survives the rebuild that
  // removed it (see retained-assets.ts).
  if (!existsSync(filePath)) filePath = findRetainedAsset(url.pathname) ?? filePath;

  // Serve the file if it exists
  const stat = existsSync(filePath) ? statSync(filePath) : null;
  if (stat?.isFile()) {
    const ext = extname(filePath);
    const cacheControl = cacheControlFor(url.pathname, ext);

    // Video and audio are STREAMED with byte ranges, never read whole. A
    // `<video>` seeks by issuing Range requests, and a 200-with-everything
    // answer leaves the clip unseekable — WKWebView (the desktop app's engine)
    // refuses to play it at all. A clip that shows a dead player is exactly the
    // silent failure this avoids.
    const mediaType = mediaContentType(ext);
    if (mediaType) {
      serveMedia(req, res, filePath, stat.size, mediaType, cacheControl);
      return;
    }

    const raw = readFileSync(filePath);
    const isIndex = filePath === join(staticDir, 'index.html');
    if (isIndex) retainBuildAssets(staticDir, raw);
    const content = isIndex ? indexHtmlFor(raw, indexSurfaceFor(req)) : raw;
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': content.length,
      'Cache-Control': cacheControl,
    };
    // Over a tunnel a hashed asset goes gzipped, compressed once and kept (tunnel-gzip.ts);
    // index.html changes per request (the surface marker), so it is compressed as it goes.
    if (!isIndex && content.length >= MIN_GZIP_BYTES && compressibleType(headers['Content-Type']) && gzipWanted(req)) {
      gzipStatic(filePath, content, stat.mtimeMs).then(
        (gz) => { res.writeHead(200, gzipHeaders(headers, gz.length)); res.end(gz); },
        () => { res.writeHead(200, headers); res.end(content); },
      ).catch(() => { if (!res.writableEnded) res.destroy(); });
      return;
    }
    const out = gzipBody(req, 200, content, headers);
    res.writeHead(200, out.headers);
    res.end(out.body);
    return;
  }

  // SPA fallback — but ONLY for navigation requests, never for missing asset
  // files. A request that targets a real file (it has an extension, e.g. a
  // content-hashed `.js`/`.css`/`.mjs` chunk) that no longer exists on disk —
  // typical after a continuous app update, when a stale document or a lazy
  // `import()` references the previous build's hashes — MUST 404. Serving
  // index.html here returns HTML under a `<script type="module">` request and
  // trips the browser's "'text/html' is not a valid JavaScript MIME type"
  // module-load error. Discriminate on the Accept header (document navigations
  // send `text/html`; subresource fetches send `*/*`) OR an extensionless path.
  const acceptsHtml = (req.headers.accept ?? '').includes('text/html');
  const looksLikeFile = extname(url.pathname) !== '';
  if (acceptsHtml || !looksLikeFile) {
    const indexPath = join(staticDir, 'index.html');
    if (existsSync(indexPath)) {
      const raw = readFileSync(indexPath);
      retainBuildAssets(staticDir, raw);
      const content = indexHtmlFor(raw, indexSurfaceFor(req));
      const out = gzipBody(req, 200, content, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': content.length,
        'Cache-Control': 'no-cache',
      });
      res.writeHead(200, out.headers);
      res.end(out.body);
      return;
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
}
