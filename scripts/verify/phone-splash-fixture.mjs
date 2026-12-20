#!/usr/bin/env node
/**
 * A static stand-in for the phone app, for the iOS Simulator (which cannot sign in to a loopback
 * phone listener: iOS Safari drops the Secure device cookie over http). It serves the BUILT
 * dashboard/index.html unchanged except: the surface marker and "standalone" are set the way the
 * phone listener and a home-screen launch set them, and the app's module script is replaced by a
 * stub that "draws the first screen" after DELAY ms and calls the page's own `__dcSplashDone`.
 * The splash markup, CSS, script, clip and stills are the real ones.
 *   node scripts/verify/phone-splash-fixture.mjs [port] [delayMs]
 */
import http from 'node:http';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'dashboard');
const PORT = Number(process.argv[2] || 7391);
const DELAY = Number(process.argv[3] || 1500);
const TYPES = { '.html': 'text/html; charset=utf-8', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png' };

const page = () => readFileSync(join(DIR, 'index.html'), 'utf8')
  .replace('<head>', '<head><meta name="dreamcontext-surface" content="mac"><script>Object.defineProperty(navigator,"standalone",{get:function(){return true}})</script>')
  .replace(/<script type="module"[^>]*><\/script>/, `<script>setTimeout(function(){document.getElementById('root').innerHTML='<div style="font:600 22px -apple-system,system-ui;padding:120px 24px;color:#888">first screen</div>';requestAnimationFrame(function(){requestAnimationFrame(function(){window.__dcSplashDone&&window.__dcSplashDone()})})},${DELAY})</script>`);

http.createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path === '/' ) { const b = Buffer.from(page()); res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Content-Length': b.length, 'Cache-Control': 'no-cache' }); res.end(b); return; }
  if (!path.startsWith('/splash/') || path.includes('..')) { res.writeHead(404); res.end(); return; }
  const f = join(DIR, path);
  try {
    const size = statSync(f).size;
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1] || 0); const end = range[2] ? Number(range[2]) : size - 1;
      res.writeHead(206, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      createReadStream(f, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { 'Content-Type': TYPES[extname(f)] || 'application/octet-stream', 'Content-Length': size, 'Accept-Ranges': 'bytes' });
      createReadStream(f).pipe(res);
    }
  } catch { res.writeHead(404); res.end(); }
}).listen(PORT, '127.0.0.1', () => console.log(`fixture on http://127.0.0.1:${PORT}/ (first screen after ${DELAY} ms)`));
