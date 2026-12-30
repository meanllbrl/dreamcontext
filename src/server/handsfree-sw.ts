import { createHash } from 'node:crypto';
import { MAC_SURFACE_HEADER } from '../lib/handsfree/mac/contract.js';
import { FILE_HAVE_HEADER, FILE_TAG_HEADER } from './media.js';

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
 *  - `/`, `/?vault=…` and `/login` open from the kept app shell when there is one (W5, owner rule:
 *    loading is near instant); the Mac is asked behind it (stale-while-revalidate: a new build
 *    on the next open, an unaccepted session back to sign-in, an unreachable Mac to the offline
 *    page). Without a kept shell, and for every other path, navigations stay network-first
 *    (/login too: it is the installed app's launch URL); never
 *    /api/* or the WebSocket. The first try is the browser's navigation preload when it has one:
 *    the page's request leaves while the worker is still starting (iOS spent ~200 ms waking it
 *    before the request went out, telefon-premium-cita F1), judged exactly like any other try.
 *  - A picture, voice note, clip or PDF of his (`swCachesFile`) is downloaded once and kept on this
 *    phone; each later look asks the Mac only whether it changed (no body when it did not).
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

/** The AI Team's faces the phone has seen (owner 2026-12-26): iOS drops a Home Screen app's HTTP
 *  cache between launches, so an address the Mac calls immutable is kept here, on this phone only. */
export const PHOTO_CACHE = 'dc-hf-photos';
export const PHOTO_CACHE_MAX = 200;

/** Pure: a member photo's versioned address (`v=`), which the SW may serve cache-first. Self-contained:
 *  embedded verbatim into the SW. */
export function swCachesPhoto(method: string, url: string, origin: string): boolean {
  if (method !== 'GET') return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  return u.origin === origin && !!u.searchParams.get('v') && /^\/api\/(?:agents|automations)\/[a-z0-9-]+\/photo$/.test(u.pathname);
}

/** His files the phone has downloaded (owner 2026-12-27: every open of a post fetched its pictures
 *  and voice notes again). Kept on this phone only, and gone when the Mac ends its session. */
export const FILE_CACHE = 'dc-hf-files';
export const FILE_CACHE_MAX = 400;
export const FILE_CACHE_BYTES = 300 * 1024 * 1024;
/** One file past this is played from the Mac as before. */
export const FILE_MAX_BYTES = 25 * 1024 * 1024;
/** What the kept files weigh, oldest first (`[[url, bytes]]`), in their own cache: reading it never
 *  opens a file. */
export const FILE_INDEX_KEY = '/__dc-kept-files';
/** One play makes several range requests: a copy checked this recently is not asked about for the
 *  next one. A picture is asked about every time. */
export const FILE_CHECK_MS = 5000;

/** Pure: is this the bytes of one file of his (never a text preview, a size probe or a page)?
 *  Self-contained: embedded verbatim into the SW. */
export function swCachesFile(method: string, url: string, origin: string): boolean {
  if (method !== 'GET') return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.origin !== origin) return false;
  if (/^\/api\/agent\/voice\/take\/[A-Za-z0-9_-]+\/audio$/.test(u.pathname)) return true;
  return u.pathname === '/api/agent/file' && u.searchParams.get('raw') === '1' && !u.searchParams.has('probe') && !u.searchParams.has('page');
}

/** Pure: the bytes a Range header asks of `size` bytes: null = the whole file (no range, or one this
 *  does not read), 'none' = outside the file. Self-contained: embedded verbatim into the SW. */
export function swRange(header: string | null, size: number): { start: number; end: number } | 'none' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : 'none';
}

/** The kept app shell's cache (telefon-premium-cita W5): the SPA's index.html as the Mac last
 *  served it, plus the last landing (`/?vault=<name>`). Unversioned: each open refreshes it. */
export const SHELL_CACHE = 'dc-hf-shell';
export const SHELL_KEY = '/__dc-kept-shell';
export const LANDING_KEY = '/__dc-kept-landing';
/** After a background check finds the Mac unreachable, the next navigation within this long is
 *  answered with the offline page straight away (the checks already ran their retries). */
export const MAC_DOWN_FRESH_MS = 15000;

/**
 * Pure: may a navigation open from the kept shell, and how? `landing` = `/` without a vault or
 * the installed app's `/login` launch (answered with a redirect to the last landing); `shell` =
 * `/?vault=…` (the kept index.html itself); null = the network as before (any other path, the
 * offline page's own files). Self-contained: embedded verbatim into the SW.
 */
export function swShellRoute(url: string, origin: string): 'landing' | 'shell' | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.origin !== origin) return null;
  if (u.pathname === '/login') return 'landing';
  if (u.pathname !== '/') return null;
  if (u.searchParams.get('vault')) return 'shell';
  // `/` with another query (a test page like `?haptik=1`): the Mac keeps that query in its own
  // redirect, the kept landing would drop it, so it goes to the network as before.
  return u.search ? null : 'landing';
}

/** Pure: the landing kept from a shell URL: only its vault (`/?vault=<name>`), else null.
 *  Self-contained: embedded verbatim into the SW. */
export function swLandingOf(url: string, origin: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.origin !== origin || u.pathname !== '/') return null;
  const v = u.searchParams.get('vault');
  return v ? '/?vault=' + encodeURIComponent(v) : null;
}

/** The phone's kept-build lists (telefon-kucuk-paket C5), in the shell cache: the list of the
 *  kept shell's build is read from its own HTML; the previous build's list sits under this key. */
export const PREV_LIST_KEY = '/__dc/phone-assets-prev';

/**
 * Pure: the whole-build list a built index.html carries (`dc-phone-assets`, written by
 * dashboard/vite.phoneAssets.ts): `{entry, files}` with every boot file, then every part's files in
 * order (`chat` first), each once. `undefined` = the HTML has no list (a build before the split:
 * kept as before); null = a list that does not match the HTML's own script (a half-written rebuild)
 * or cannot be read: keep nothing. Self-contained: embedded verbatim into the SW.
 */
export function swPhoneList(html: string): { entry: string; files: string[] } | null | undefined {
  const m = /<script type="application\/json" id="dc-phone-assets">([\s\S]*?)<\/script>/.exec(html);
  if (!m) return undefined;
  let raw: { entry?: unknown; boot?: unknown; parts?: unknown };
  try { raw = JSON.parse(m[1]); } catch { return null; }
  const entry = raw && typeof raw.entry === 'string' ? raw.entry : '';
  if (!/^\/assets\/[^/"]+\.js$/.test(entry) || html.indexOf('src="' + entry + '"') < 0) return null;
  const files: string[] = [];
  const add = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const f of list) if (typeof f === 'string' && f.indexOf('/assets/') === 0 && files.indexOf(f) < 0) files.push(f);
  };
  add(raw.boot);
  if (raw.parts && typeof raw.parts === 'object') for (const k of Object.keys(raw.parts)) add((raw.parts as Record<string, unknown>)[k]);
  return { entry, files };
}

/** Pure: at a switch, the names of the build that falls out (`out`) that neither the new current
 *  nor the new previous list holds. Self-contained: embedded verbatim into the SW. */
export function swPurgeNames(out: readonly string[], cur: readonly string[], prev: readonly string[]): string[] {
  return out.filter((f) => cur.indexOf(f) < 0 && prev.indexOf(f) < 0);
}

/** Pure: where a notification tap may land. Only a same-origin path (the push's own D10 link);
 *  anything else, or nothing, lands on `/`. Self-contained: embedded verbatim into the SW. */
export function swLandingUrl(url: unknown, origin: string): string {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return '/';
  let u: URL;
  try { u = new URL(url, origin); } catch { return '/'; }
  return u.origin === origin && !u.pathname.startsWith('//') ? u.pathname + u.search + u.hash : '/';
}

/** Pure: the picture a notification shows. Only the Mac's own two picture routes; anything else,
 *  or nothing, is the app's icon. Self-contained: embedded verbatim into the SW. */
export function swNoticeIcon(icon: unknown): string {
  return typeof icon === 'string' && /^\/api\/(project-logo|agents\/[a-z0-9-]+\/photo)\?[^#\s]*$/.test(icon) ? icon : '/icons/icon-192.png';
}

/** The service worker script. `version` names the cache (the offline page's hash). */
export function serviceWorkerSource(version: string): string {
  return `// dreamcontext hands-free service worker. Generated by the Mac's phone listener.
'use strict';
const CACHE = ${JSON.stringify(`dc-hf-offline-${version}`)};
const OFFLINE = ${JSON.stringify(OFFLINE_PATH)};
const SURFACE = ${JSON.stringify(SURFACE_HEADER)};
const TAG = ${JSON.stringify(FILE_TAG_HEADER)};
const HAVE = ${JSON.stringify(FILE_HAVE_HEADER)};
const TIMEOUTS = ${JSON.stringify(ATTEMPT_TIMEOUTS_MS)};
// How many files of a kept list download at once (a browser opens about six per host).
const KEEP_AT_ONCE = 6;
const decide = (${swDecide.toString()});
const intercepts = (${swIntercepts.toString()});
const landingUrl = (${swLandingUrl.toString()});
const noticeIcon = (${swNoticeIcon.toString()});
const cachesAsset = (${swCachesAsset.toString()});
const cachesPhoto = (${swCachesPhoto.toString()});
const PHOTOS = ${JSON.stringify(PHOTO_CACHE)};
const PHOTO_MAX = ${JSON.stringify(PHOTO_CACHE_MAX)};
const cachesFile = (${swCachesFile.toString()});
const rangeOf = (${swRange.toString()});
const FILES = ${JSON.stringify(FILE_CACHE)};
const FILES_MAX = ${JSON.stringify(FILE_CACHE_MAX)};
const FILES_BYTES = ${JSON.stringify(FILE_CACHE_BYTES)};
const FILE_MAX = ${JSON.stringify(FILE_MAX_BYTES)};
const FILE_INDEX = ${JSON.stringify(FILE_INDEX_KEY)};
const FILE_CHECK = ${JSON.stringify(FILE_CHECK_MS)};
const ASSETS = ${JSON.stringify(ASSET_CACHE)};
const ASSET_MAX = ${JSON.stringify(ASSET_CACHE_MAX)};
const shellRoute = (${swShellRoute.toString()});
const landingOf = (${swLandingOf.toString()});
const SHELL = ${JSON.stringify(SHELL_CACHE)};
const SHELL_KEY = ${JSON.stringify(SHELL_KEY)};
const LANDING_KEY = ${JSON.stringify(LANDING_KEY)};
const DOWN_MS = ${JSON.stringify(MAC_DOWN_FRESH_MS)};
const phoneList = (${swPhoneList.toString()});
const purgeNames = (${swPurgeNames.toString()});
const PREV_KEY = ${JSON.stringify(PREV_LIST_KEY)};
// The last background check found the Mac unreachable (ms); the next app navigation shows the
// offline page at once and clears it. A check started this recently covers a follow-up navigation.
let macDownAt = 0;
let checkedAt = 0;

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

async function networkFirst(request, preload) {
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

// ── The kept app shell (telefon-premium-cita W5): an open never waits on the tunnel ──────────
// The SPA's index.html is the same for every open of a build (only the surface marker the phone
// listener adds), so the last one the Mac served opens the app at once and the Mac is asked
// behind it: a new build is kept for the next open (stale-while-revalidate), a session the Mac
// no longer accepts sends the page back through the network (sign-in), and an unreachable Mac
// sends it to the offline page.
function isShellAnswer(res) {
  return !!res && res.status === 200 && res.headers.get(SURFACE) === 'mac' && (res.headers.get('Content-Type') || '').toLowerCase().indexOf('text/html') >= 0;
}
async function keepShell(res, url) {
  const landing = landingOf(url, self.location.origin);
  if (!landing || !isShellAnswer(res)) return;
  const body = await res.clone().text();
  const headers = new Headers(res.headers);
  headers.delete('Set-Cookie');
  // The body is kept decoded: a tunnel's gzip headers would no longer describe it.
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  headers.delete('Transfer-Encoding');
  // A fresh Response: a followed redirect's own response may not answer a navigation.
  const write = async (cache) => {
    await cache.put(SHELL_KEY, new Response(body, { status: 200, headers }));
    await cache.put(LANDING_KEY, new Response(landing));
  };
  const list = phoneList(body);
  if (list === null) return;
  const cache = await caches.open(SHELL);
  const kept = await keptList(cache);
  // A build before the split (no list): kept as before. Never over a whole build with a list:
  // a list-less page (a build half written, say) would replace it with files the phone lacks.
  if (list === undefined) { if (!kept) await write(cache); return; }
  // The same build: refresh its HTML and landing only (no fetch, no purge).
  if (kept && kept.entry === list.entry) { await write(cache); return; }
  await switchTo(list, write);
}

// ── A whole build, and only a whole build (telefon-kucuk-paket C5) ───────────────────────────
// A new build is kept only once every file of its list (the phone's first screen, then each part,
// the chat first) is in the asset cache: until then the previous complete shell stays, so opening
// it and any part never needs the Mac. One run per build; only the newest-started build switches.
const switching = new Map();
// The file list of each build being kept right now (the trim leaves them alone).
const switchingFiles = new Map();
let switchGen = 0;
async function keptList(cache) {
  try {
    const html = await cache.match(SHELL_KEY);
    return html ? phoneList(await html.text()) || null : null;
  } catch { return null; }
}
async function readPrev(cache) {
  try {
    const r = await cache.match(PREV_KEY);
    const v = r ? await r.json() : null;
    return v && typeof v.entry === 'string' && Array.isArray(v.files) ? v : null;
  } catch { return null; }
}
// A file's answer within the first try's time to its headers; the body is never cut.
async function headersWithin(url, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, { credentials: 'include', signal: ctl.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
function switchTo(list, write) {
  const running = switching.get(list.entry);
  if (running) return running;
  const gen = ++switchGen;
  const run = (async () => {
    const assets = await caches.open(ASSETS);
    // Several files at once, as a browser loads a page: one by one over a tunnel the list
    // took seconds, and an app closed early left its tail for the next open.
    let next = 0;
    let whole = true;
    const worker = async () => {
      while (whole && next < list.files.length) {
        const url = new URL(list.files[next++], self.location.origin).href;
        if (!cachesAsset('GET', url, self.location.origin)) continue;
        if (await assets.match(url)) continue;
        const res = await headersWithin(url, TIMEOUTS[0]);
        // Incomplete: never switch to it (the next keep tries again, skipping what is here).
        if (!res || res.status !== 200 || res.headers.get(SURFACE) !== 'mac') { whole = false; return; }
        await assets.put(url, res);
      }
    };
    await Promise.all(Array.from({ length: KEEP_AT_ONCE }, worker));
    if (!whole) return false;
    // Still whole right before the switch: a file kept early must not have left the cache since.
    for (const f of list.files) {
      const url = new URL(f, self.location.origin).href;
      if (cachesAsset('GET', url, self.location.origin) && !(await assets.match(url))) return false;
    }
    if (gen !== switchGen) return false;
    const shell = await caches.open(SHELL);
    const cur = await keptList(shell);
    const oldPrev = await readPrev(shell);
    // The outgoing list becomes the previous one, then the new shell (its HTML holds its list).
    if (cur) await shell.put(PREV_KEY, new Response(JSON.stringify(cur)));
    await write(shell);
    // The build that falls out of the two kept lists, and only it.
    if (oldPrev && cur && oldPrev.entry !== list.entry && oldPrev.entry !== cur.entry) {
      for (const f of purgeNames(oldPrev.files, list.files, cur.files)) await assets.delete(new URL(f, self.location.origin).href);
    }
    return true;
  })().catch(() => false).finally(() => { switching.delete(list.entry); });
  switching.set(list.entry, run);
  switchingFiles.set(list.entry, list.files);
  run.finally(() => { switchingFiles.delete(list.entry); });
  return run;
}
// Names in the two kept lists and in a build being kept: today's trim never drops them.
async function keptNames() {
  const out = new Set();
  for (const files of switchingFiles.values()) for (const f of files) out.add(new URL(f, self.location.origin).href);
  try {
    const shell = await caches.open(SHELL);
    for (const l of [await keptList(shell), await readPrev(shell)]) if (l) for (const f of l.files) out.add(new URL(f, self.location.origin).href);
  } catch {}
  return out;
}
async function keptShell() {
  try {
    const cache = await caches.open(SHELL);
    const html = await cache.match(SHELL_KEY);
    const landing = await cache.match(LANDING_KEY);
    if (!html || !landing) return null;
    return { html, landing: await landing.text() };
  } catch { return null; }
}
async function windowFor(id) {
  for (let i = 0; i < 30; i++) {
    const c = id ? await self.clients.get(id) : null;
    if (c) return c;
    if (i >= 10 || !id) {
      const all = await self.clients.matchAll({ type: 'window' });
      const w = all.find((x) => new URL(x.url).origin === self.location.origin);
      if (w) return w;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}
async function attemptFollow(url, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, { headers: { Accept: 'text/html' }, credentials: 'include', cache: 'no-store', redirect: 'follow', signal: ctl.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
async function revalidate(url, clientId) {
  checkedAt = Date.now();
  let res = null;
  let verdict = 'offline';
  for (let i = 1; i <= TIMEOUTS.length; i++) {
    res = await attemptFollow(url, TIMEOUTS[i - 1]);
    verdict = decide({ attempt: i, maxAttempts: TIMEOUTS.length, status: res ? res.status : null, hasSurfaceHeader: !!(res && res.headers.get(SURFACE) === 'mac') });
    if (verdict !== 'retry') break;
    await new Promise((r) => setTimeout(r, 400 * i));
  }
  if (verdict === 'offline') {
    macDownAt = Date.now();
    const w = await windowFor(clientId);
    if (w) { try { await w.navigate(w.url); } catch {} }
    return;
  }
  if (res && isShellAnswer(res) && landingOf(res.url, self.location.origin)) { await keepShell(res, res.url); return; }
  if (res && res.headers.get(SURFACE) === 'mac') {
    // The Mac answered something else (its sign-in page): the kept shell is no longer the app.
    await caches.delete(SHELL);
    await caches.delete(PHOTOS);
    await caches.delete(FILES);
    const w = await windowFor(clientId);
    if (w) { try { await w.navigate(url); } catch {} }
  }
}

async function navigate(event) {
  const request = event.request;
  const route = (request.method || 'GET') === 'GET' ? shellRoute(request.url, self.location.origin) : null;
  if (route && macDownAt && Date.now() - macDownAt < DOWN_MS) {
    macDownAt = 0;
    const off = await caches.match(OFFLINE, { cacheName: CACHE });
    if (off) return off;
  }
  if (route) {
    const kept = await keptShell();
    if (kept) {
      if (event.preloadResponse) event.waitUntil(event.preloadResponse.catch(() => {}));
      // A landing's redirect is followed by a shell navigation: one check covers both.
      if (route === 'landing' || Date.now() - checkedAt > 5000) {
        event.waitUntil(revalidate(request.url, event.resultingClientId || event.clientId).catch(() => {}));
      }
      if (route === 'landing') return Response.redirect(new URL(kept.landing, self.location.origin).href, 302);
      return kept.html;
    }
  }
  const res = await networkFirst(request, event.preloadResponse);
  // Copied before the page reads the body; kept only when it is the Mac's own app page.
  if (route === 'shell' && isShellAnswer(res)) event.waitUntil(keepShell(res.clone(), request.url).catch(() => {}));
  return res;
}

// A hashed build file: the kept copy, else the network (kept only when the Mac itself answered
// 200, never a tunnel edge's page). A miss behaves exactly as without the SW.
async function asset(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request.url);
  if (hit) return hit;
  // Never hangs: a Mac that does not answer within the first try's time fails this one import
  // (the page's reload-once path takes it, main.tsx / lib/parts.ts).
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUTS[0]);
  let res;
  try {
    res = await fetch(request, { signal: ctl.signal });
  } catch {
    return Response.error();
  } finally {
    clearTimeout(timer);
  }
  if (res && res.ok && res.status === 200 && res.headers.get(SURFACE) === 'mac') {
    cache.put(request.url, res.clone()).then(async () => {
      const keys = await cache.keys();
      let over = keys.length - ASSET_MAX;
      if (over <= 0) return;
      const keep = await keptNames();
      for (let i = 0; i < keys.length && over > 0; i++) {
        if (keep.has(keys[i].url || keys[i])) continue;
        await cache.delete(keys[i]);
        over--;
      }
    }).catch(() => {});
  }
  return res;
}

// A member's photo at a versioned address: this phone's copy, else the Mac's, kept only when the Mac
// itself says the address never changes.
async function photo(request) {
  const cache = await caches.open(PHOTOS);
  const hit = await cache.match(request.url);
  if (hit) return hit;
  const res = await fetch(request);
  if (res && res.status === 200 && res.headers.get(SURFACE) === 'mac' && (res.headers.get('Cache-Control') || '').indexOf('immutable') >= 0) {
    cache.put(request.url, res.clone()).then(async () => {
      const keys = await cache.keys();
      for (let i = 0; i < keys.length - PHOTO_MAX; i++) await cache.delete(keys[i]);
    }).catch(() => {});
  }
  return res;
}

// ── His files: downloaded once, then only asked about ──────────────────────
// iOS drops a Home Screen app's HTTP cache between launches and its media player never revalidates,
// so the copy lives here. It is never older than the Mac's: each look asks with the copy's tag.
const fileChecked = new Map();

// Our own name first: the way here may drop an ETag (media.ts FILE_TAG_HEADER).
const tagOf = (res) => res.headers.get(TAG) || res.headers.get('ETag') || '';

// The whole file in this answer: a 200, or the 206 a player gets when it asks for all of it.
function wholeSize(res) {
  if (!res || res.headers.get(SURFACE) !== 'mac' || !tagOf(res)) return 0;
  if (res.status === 200) return Number(res.headers.get('Content-Length')) || -1;
  if (res.status !== 206) return 0;
  const m = /^bytes 0-(\\d+)\\/(\\d+)$/.exec(res.headers.get('Content-Range') || '');
  return m && Number(m[1]) + 1 === Number(m[2]) ? Number(m[2]) : 0;
}

// Answers the page and keeps a copy of what it reads. A clip goes through at the player's own pace
// (one drawn but never played is not downloaded for the copy's sake); one left halfway is not kept.
function answerAndKeep(event, url, res) {
  const size = wholeSize(res);
  if (!size || size > FILE_MAX) return res;
  const type = res.headers.get('Content-Type') || '';
  if (type.indexOf('video/') !== 0 || !res.body) {
    const copy = res.clone();
    event.waitUntil(copy.blob().then((b) => keepFile(url, copy.headers, b, size)).catch(() => {}));
    return res;
  }
  const reader = res.body.getReader();
  const parts = [];
  let finish;
  event.waitUntil(new Promise((r) => { finish = r; }).then((whole) => (whole ? keepFile(url, res.headers, new Blob(parts, { type }), size) : undefined)).catch(() => {}));
  const body = new ReadableStream({
    async pull(ctl) {
      try {
        const got = await reader.read();
        if (got.done) { ctl.close(); finish(true); return; }
        parts.push(got.value);
        ctl.enqueue(got.value);
      } catch (err) { finish(false); throw err; }
    },
    cancel(why) { finish(false); return reader.cancel(why); },
  }, { highWaterMark: 0 });
  return new Response(body, { status: res.status, headers: res.headers });
}

async function keepFile(url, from, blob, size) {
  // A download that was cut short is not the file.
  if (!blob.size || blob.size > FILE_MAX || (size > 0 && !from.get('Content-Encoding') && blob.size !== size)) return;
  const headers = new Headers(from);
  for (const h of ['Set-Cookie', 'Content-Encoding', 'Transfer-Encoding', 'Content-Range']) headers.delete(h);
  headers.set('Content-Length', String(blob.size));
  // One at a time: two keeps that read the index together would lose one of the two.
  const turn = fileTurn.then(() => storeFile(url, new Response(blob, { status: 200, headers }), blob.size));
  fileTurn = turn.catch(() => {});
  await turn;
}

let fileTurn = Promise.resolve();
async function storeFile(url, res, bytes) {
  let list = null;
  try { list = await (await (await caches.open(FILES)).match(FILE_INDEX)).json(); } catch {}
  // Files whose sizes are not known are dropped once: they could never be trimmed.
  if (!Array.isArray(list)) { await caches.delete(FILES); list = []; }
  const cache = await caches.open(FILES);
  list = list.filter((e) => e[0] !== url);
  list.push([url, bytes]);
  let total = 0;
  for (const e of list) total += e[1];
  // Oldest first out, past the count or the room, before the new one comes in.
  while (list.length > 1 && (list.length > FILES_MAX || total > FILES_BYTES)) {
    const old = list.shift();
    total -= old[1];
    await cache.delete(old[0]);
  }
  // The index first: a worker stopped in between leaves a name with no file, never a file with no name.
  await cache.put(FILE_INDEX, new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json' } }));
  await cache.put(url, res);
}

async function fromKept(kept, range) {
  const blob = await kept.blob();
  const headers = new Headers(kept.headers);
  const part = rangeOf(range, blob.size);
  if (part === 'none') return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + blob.size } });
  if (!part) return new Response(blob, { status: 200, headers });
  headers.set('Content-Range', 'bytes ' + part.start + '-' + part.end + '/' + blob.size);
  headers.set('Content-Length', String(part.end - part.start + 1));
  return new Response(blob.slice(part.start, part.end + 1, headers.get('Content-Type') || ''), { status: 206, headers });
}

async function file(event) {
  const request = event.request;
  const url = request.url;
  const range = request.headers.get('Range');
  const cache = await caches.open(FILES);
  const kept = await cache.match(url);
  if (kept) {
    if (range && Date.now() - (fileChecked.get(url) || 0) < FILE_CHECK) return fromKept(kept, range);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUTS[0]);
    let res = null;
    try {
      res = await fetch(url, { headers: { 'If-None-Match': tagOf(kept), [HAVE]: tagOf(kept) }, credentials: 'same-origin', cache: 'no-store', signal: ctl.signal });
    } catch {} finally { clearTimeout(timer); }
    const mac = !!res && res.headers.get(SURFACE) === 'mac';
    // A 204 is sent only for the tag it was asked about (media.ts answerUnchanged).
    const same = mac && (res.status === 304 || res.status === 204);
    // The same file, or a Mac that cannot be asked right now: this phone's copy.
    if (!mac || same || res.status >= 500) {
      if (same) {
        if (fileChecked.size > 1000) fileChecked.clear();
        fileChecked.set(url, Date.now());
      }
      return fromKept(kept, range);
    }
    // Changed, gone, or no longer his to see here: the copy goes, the Mac answers. A phone the Mac no
    // longer knows keeps none of his files.
    fileChecked.delete(url);
    if (res.status === 401) await caches.delete(FILES);
    else await cache.delete(url);
    if (!range) return answerAndKeep(event, url, res);
    try { if (res.body) await res.body.cancel(); } catch {}
  }
  return answerAndKeep(event, url, await fetch(request));
}

// The page (a window of this origin only) asks: keep the shell of the open it is on (the first
// open after sign-in goes to the network, the SW keeps it here), or forget it (its entry failed to
// load twice: the next navigation goes to the network as on a fresh install).
self.addEventListener('message', (event) => {
  const src = event.source;
  const d = event.data;
  if (!src || src.type !== 'window' || !d || typeof d !== 'object') return;
  try { if (new URL(src.url).origin !== self.location.origin) return; } catch { return; }
  if (d.type === 'dc-keep' && typeof d.url === 'string') {
    if (shellRoute(d.url, self.location.origin) !== 'shell') return;
    event.waitUntil((async () => {
      const cache = await caches.open(SHELL);
      const landing = await cache.match(LANDING_KEY);
      const kept = await keptList(cache);
      if (landing && kept && typeof d.entry === 'string' && kept.entry === d.entry && (await landing.text()) === landingOf(d.url, self.location.origin)) return;
      const res = await attemptFollow(d.url, TIMEOUTS[0]);
      if (res && isShellAnswer(res) && landingOf(res.url, self.location.origin)) await keepShell(res, res.url);
    })().catch(() => {}));
    return;
  }
  if (d.type === 'dc-drop-shell') {
    const port = event.ports && event.ports[0];
    event.waitUntil((async () => {
      try {
        const cache = await caches.open(SHELL);
        await cache.delete(SHELL_KEY);
        await cache.delete(LANDING_KEY);
      } catch {}
      if (port) port.postMessage('dropped');
    })());
  }
});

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
    for (const key of await caches.keys()) if (key !== CACHE && key !== ASSETS && key !== SHELL && key !== PHOTOS && key !== FILES) await caches.delete(key);
    try { if (self.registration && self.registration.navigationPreload) await self.registration.navigationPreload.enable(); } catch {}
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const r = event.request;
  if (cachesAsset(r.method || 'GET', r.url, self.location.origin)) { event.respondWith(asset(r)); return; }
  if (cachesPhoto(r.method || 'GET', r.url, self.location.origin)) { event.respondWith(photo(r)); return; }
  if (r.mode !== 'navigate' && cachesFile(r.method || 'GET', r.url, self.location.origin)) { event.respondWith(file(event)); return; }
  if (!intercepts(r.mode, r.url, self.location.origin)) {
    // A navigation left to the browser: let its preload settle rather than be cancelled.
    if (r.mode === 'navigate' && event.preloadResponse) event.waitUntil(event.preloadResponse.catch(() => {}));
    return;
  }
  event.respondWith(navigate(event));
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
    // An agent's notice (dreamcontext notify --owner) never replaces the one before it: each stays.
    // A Threads notice replaces only one about the same post.
    tag: String(p.conversationId || 'dreamcontext') + ':' + String(p.kind || '') + (p.kind === 'notice' ? ':' + Date.now() : p.kind === 'thread' ? ':' + url : ''),
    // Who it is from. iOS draws the app's own icon whatever is sent (WebKit bug 280162).
    icon: noticeIcon(p.icon),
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
