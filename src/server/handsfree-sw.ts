import { createHash } from 'node:crypto';
import { MAC_SURFACE_HEADER } from '../lib/handsfree/mac/contract.js';

/**
 * Hands-free Mac mode's service worker, served at `/handsfree-sw.js` on the phone listener by
 * `handsfree-login.ts` and registered by the phone's chat surface (phoneState.ts).
 *
 *  - A response carrying our `X-Dreamcontext-Surface: mac` passes through untouched, whatever
 *    its status: the Mac answered.
 *  - Only a 404/502/503/504/530 or a network error WITHOUT our header means "the Mac is not
 *    reachable" (the tunnel's edge answers those when the Mac is off), and only after retries.
 *  - The offline page is cached at install (versioned, old caches deleted).
 *  - Content-hashed build files (`/assets/<name>-<hash>.<ext>`) are served cache-first from their
 *    own cache: iOS drops a Home Screen app's HTTP cache between launches, so without this every
 *    re-open fetched the whole app (2.3 MB) from the Mac again. A new build has new URLs, so two
 *    builds never mix; only the Mac's own 200 is kept, and the oldest entries are trimmed.
 *  - Navigations stay network-first (/login too: it is the installed app's launch URL); never
 *    /api/* or the WebSocket. The first try is the browser's navigation preload when it has one:
 *    the page's request leaves while the worker is still starting (iOS spent ~200 ms waking it
 *    before the request went out, telefon-premium-cita F1), judged exactly like any other try.
 *  - A push is always shown (iOS revokes a subscription whose pushes show nothing); a tap opens
 *    the push's own chat link, same-origin paths only.
 */

export const SURFACE_HEADER = MAC_SURFACE_HEADER;
export const OFFLINE_PATH = '/handsfree-offline.html';
export const SW_PATH = '/handsfree-sw.js';
/** Answered by the phone listener itself (a fixed host's install carries the token, C5). */
export const MANIFEST_PATH = '/manifest.webmanifest';
/** Per-attempt timeouts: one try plus two retries. */
export const ATTEMPT_TIMEOUTS_MS: readonly number[] = [8000, 5000, 5000];

export type SwVerdict = 'pass' | 'retry' | 'offline';

export interface SwAttempt {
  /** 1-based attempt number. */
  attempt: number;
  maxAttempts: number;
  /** null for a network error (fetch threw, or the attempt timed out). */
  status: number | null;
  /** The response carried `X-Dreamcontext-Surface: mac`. */
  hasSurfaceHeader: boolean;
}

/**
 * Pure: what the SW does with one attempt's outcome. Self-contained on purpose: its source is
 * embedded verbatim into the service worker script (no imports, no outer constants).
 */
export function swDecide(a: SwAttempt): SwVerdict {
  if (a.status !== null && a.hasSurfaceHeader) return 'pass';
  const asleep = a.status === null || a.status === 404 || a.status === 502 || a.status === 503 || a.status === 504 || a.status === 530;
  if (!asleep) return 'pass';
  return a.attempt < a.maxAttempts ? 'retry' : 'offline';
}

/** Pure: does the SW handle this request at all? Only same-origin top-level navigations. */
export function swIntercepts(mode: string, url: string, origin: string): boolean {
  if (mode !== 'navigate') return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.origin !== origin) return false;
  const p = u.pathname;
  if (p === '/api' || p.startsWith('/api/')) return false;
  // /login IS taken: the installed app's launch URL is /login?t=<token> (its install carried
  // the token, C5), so a launch while the Mac is off must also land on the off page. The Mac's
  // own answer (its surface header) still passes untouched, so pairing is unchanged.
  if (p === '/handsfree-sw.js' || p === '/handsfree-offline.html' || p === '/manifest.webmanifest') return false;
  return true;
}

/** The build-file cache: unversioned on purpose (hashed URLs never go stale), trimmed past this. */
export const ASSET_CACHE = 'dc-hf-assets';
export const ASSET_CACHE_MAX = 400;

/** Pure: is this request a content-hashed build file the SW may serve cache-first? Same-origin
 *  GET of `/assets/<name>-<8+ char hash>.<js|css|font|image>` only; media (Range requests) and
 *  anything unhashed go to the network. Self-contained: embedded verbatim into the SW. */
export function swCachesAsset(method: string, url: string, origin: string): boolean {
  if (method !== 'GET') return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.origin !== origin || u.search) return false;
  return /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|svg|png|webp|jpe?g|avif)$/.test(u.pathname);
}

/** Pure: where a notification tap may land. Only a same-origin path (the push's own D10 link);
 *  anything else, or nothing, lands on `/`. Self-contained: embedded verbatim into the SW. */
export function swLandingUrl(url: unknown, origin: string): string {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return '/';
  let u: URL;
  try { u = new URL(url, origin); } catch { return '/'; }
  return u.origin === origin && !u.pathname.startsWith('//') ? u.pathname + u.search : '/';
}

/** The service worker script. `version` names the cache (the offline page's hash). */
export function serviceWorkerSource(version: string): string {
  return `// dreamcontext hands-free service worker. Generated by the Mac's phone listener.
'use strict';
const CACHE = ${JSON.stringify(`dc-hf-offline-${version}`)};
const OFFLINE = ${JSON.stringify(OFFLINE_PATH)};
const SURFACE = ${JSON.stringify(SURFACE_HEADER)};
const TIMEOUTS = ${JSON.stringify(ATTEMPT_TIMEOUTS_MS)};
const decide = (${swDecide.toString()});
const intercepts = (${swIntercepts.toString()});
const landingUrl = (${swLandingUrl.toString()});
const cachesAsset = (${swCachesAsset.toString()});
const ASSETS = ${JSON.stringify(ASSET_CACHE)};
const ASSET_MAX = ${JSON.stringify(ASSET_CACHE_MAX)};

async function attempt(url, accept, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const headers = {};
    if (accept) headers.Accept = accept;
    // redirect 'manual': a navigation may only be answered with an unfollowed redirect.
    return await fetch(url, { headers, credentials: 'include', cache: 'no-store', redirect: 'manual', signal: ctl.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// The navigation preload as the first try: its answer; undefined when the browser made none
// (preload off: the first try fetches as usual); null when it failed or took longer than the
// first try may (a network error).
async function preloaded(preload, timeoutMs) {
  if (!preload) return undefined;
  let timer;
  try {
    return await Promise.race([preload, new Promise((r) => { timer = setTimeout(() => r(null), timeoutMs); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function navigate(request, preload) {
  const accept = request.headers.get('Accept') || 'text/html';
  let last = null;
  for (let i = 1; i <= TIMEOUTS.length; i++) {
    // With a preload, it IS the first try (a failed or slow one counts as a network error); a
    // preload the browser never made (it resolves undefined) is no try at all.
    const pre = i === 1 ? await preloaded(preload, TIMEOUTS[0]) : undefined;
    const res = pre === undefined ? await attempt(request.url, accept, TIMEOUTS[i - 1]) : pre;
    if (res) last = res;
    const verdict = decide({
      attempt: i,
      maxAttempts: TIMEOUTS.length,
      status: res ? res.status : null,
      hasSurfaceHeader: !!(res && res.headers.get(SURFACE) === 'mac'),
    });
    if (verdict === 'pass') return res;
    if (verdict === 'offline') break;
    await new Promise((r) => setTimeout(r, 400 * i));
  }
  const cached = await caches.match(OFFLINE, { cacheName: CACHE });
  return cached || last || Response.error();
}

// A hashed build file: the kept copy, else the network (kept only when the Mac itself answered
// 200, never a tunnel edge's page). A miss behaves exactly as without the SW.
async function asset(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request.url);
  if (hit) return hit;
  const res = await fetch(request);
  if (res && res.ok && res.status === 200 && res.headers.get(SURFACE) === 'mac') {
    cache.put(request.url, res.clone()).then(async () => {
      const keys = await cache.keys();
      for (let i = 0; i < keys.length - ASSET_MAX; i++) await cache.delete(keys[i]);
    }).catch(() => {});
  }
  return res;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (let i = 0; i < 3; i++) {
      const res = await attempt(OFFLINE, '*/*', 10000);
      if (res && res.ok && res.headers.get(SURFACE) === 'mac') { await cache.put(OFFLINE, res); return; }
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
    throw new Error('offline page unavailable');
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE && key !== ASSETS) await caches.delete(key);
    try { if (self.registration && self.registration.navigationPreload) await self.registration.navigationPreload.enable(); } catch {}
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const r = event.request;
  if (cachesAsset(r.method || 'GET', r.url, self.location.origin)) { event.respondWith(asset(r)); return; }
  if (!intercepts(r.mode, r.url, self.location.origin)) {
    // A navigation left to the browser: let its preload settle rather than be cancelled.
    if (r.mode === 'navigate' && event.preloadResponse) event.waitUntil(event.preloadResponse.catch(() => {}));
    return;
  }
  event.respondWith(navigate(r, event.preloadResponse));
});

// Push: ALWAYS show what arrives (iOS revokes a subscription whose pushes show nothing); the
// server already skipped a phone that has this chat on screen.
self.addEventListener('push', (event) => {
  let p = {};
  try { p = event.data ? event.data.json() : {}; } catch { p = {}; }
  const title = typeof p.title === 'string' && p.title ? p.title : 'dreamcontext';
  const url = landingUrl(p.url, self.location.origin);
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof p.body === 'string' ? p.body : '',
    tag: String(p.conversationId || 'dreamcontext') + ':' + String(p.kind || ''),
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url, kind: typeof p.kind === 'string' ? p.kind : '' },
  }));
});

// The open app takes the tap itself (no reload): it lands the chat as a tap on its row does.
// It answers on the port; an app that does not within this long is sent there by navigation.
const LAND_ACK_MS = 1500;
function askToLand(w, url, kind) {
  return new Promise((resolve) => {
    let done = false;
    const end = (ok) => { if (!done) { done = true; resolve(ok); } };
    try {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => end(!!(e.data && e.data.landed));
      setTimeout(() => end(false), LAND_ACK_MS);
      w.postMessage({ type: 'dc-land', url, kind }, [ch.port2]);
    } catch { end(false); }
  });
}

// A tap opens that chat: an open app window is focused and lands it in place (owner 2026-12-11:
// a reload there opened a duplicate session), else it is sent there, else one opens.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = landingUrl(event.notification.data && event.notification.data.url, self.location.origin);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin !== self.location.origin) continue;
      try { await w.focus(); } catch {}
      if (await askToLand(w, url, (event.notification.data && event.notification.data.kind) || '')) return;
      try { await w.navigate(url); return; } catch {}
    }
    await self.clients.openWindow(url);
  })());
});
`;
}

/** A short content hash, used to version the offline cache. */
export function shortHash(...parts: string[]): string {
  const h = createHash('sha256');
  for (const p of parts) h.update(p).update('\0');
  return h.digest('hex').slice(0, 12);
}
