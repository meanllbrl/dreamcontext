/**
 * The App host listener (app-sabit-pwa plan C4): ONE `http.Server` on `127.0.0.1:0`, the target
 * of the lease's wildcard ingress `*.dreamcontext.app`. Every socket is marked a share socket
 * before a byte is read, so no loopback trust check ever believes it.
 *
 * Every request and upgrade passes, in this order, before dispatch:
 *  - G-RES, the response filter, installed on `res` FIRST so every answer (the gate's own 421 and
 *    403 included) leaves through it;
 *  - G-HOST: `cf-connecting-ip` present and `Host` among the keeper's live App hosts, else `421`
 *    (a navigation gets the off page; a door-path navigation `303 /__share/off`). A host whose App
 *    the owner stopped is live only for its widget (W-HOST) and serves the widget rows alone;
 *  - G-REQ, the whole cross-site rule: cross-site only as a top-level GET navigation; everything
 *    else (every upgrade too) needs `Sec-Fetch-Site` same-origin/none when sent and no Origin or
 *    exactly this App's origin. Z1: a door document only as a navigation. Z4: the only service
 *    worker script is `/__share/sw.js`.
 * Then dispatch: the probe, the widget rows (W-ROWS), the door (app-door.ts), the session check
 * ({@link AppHostListener.sessionState}), the gateway with a {@link GuestContext}. It never calls
 * `makeRequestHandler` or a dashboard route.
 *
 * Upstream sockets are tracked per (App key, chain, session), so {@link AppHostListener.cutInvalid}
 * can cut every chain that stopped being valid (close, renew, Çıkar, device revoke, exposure, Stop,
 * removal) within the call.
 */
import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { markShareSocket } from '../phone-origin.js';
import { claimOwnedPort } from '../owned-ports.js';
import { EDGE_ZONE } from '../../lib/handsfree/mac/edge-contract.js';
import { SHARE_PROBE_HEADER, SHARE_PROBE_PATH } from '../../lib/shares/edge/contract.js';
import type { GuestContext } from '../apps/gateway.js';
import { clientIp, cookieOf } from './door.js';
import { sha256Hex, type AppHostRecord, type AppHostSession, type AppHostStore } from './app-hosts.js';
import {
  createAppDoor, isDoorDocument, isRootTouchIcon, sendClosedPage, sendOffPage, sendOpenOncePage, sessionCookie,
  MANIFEST_PATH, SESSION_COOKIE, type AppDoor, type AppDoorDeps, type DoorContext, type SessionState,
} from './app-door.js';

export const WIDGET_SUMMARY_PATH = '/__widget/summary.json';
export const WIDGET_INSTALL_PATH = '/__widget/install';
const WIDGET_TICKET_RE = /^[0-9a-f]{32}$/;
/** widget-coklu-gorsel D2: one widget's summary, and a converted image (the service checks id, key and name again). */
const WIDGET_ONE_RE = /^\/__widget\/([a-z][a-z0-9-]{0,23})\.json$/;
const WIDGET_IMG_PATH_RE = /^\/__widget\/img\/([0-9a-f]{16}\.jpg)$/;

/** What G-RES does to an answer. */
export type AnswerMode = 'door' | 'asset' | 'sw' | 'widget' | 'app';

export interface AppHostListenerDeps extends Omit<AppDoorDeps, 'store' | 'now' | 'log'> {
  store: AppHostStore;
  /** The keeper's live hostnames (`<slug>-<key>.dreamcontext.app`), lowercase. */
  liveHosts: () => ReadonlySet<string>;
  /** This Mac's slug (null: no fixed address). */
  macSlug: () => string | null;
  /** The keeper's probe nonce for `/__share/probe` (null: no probe answered). */
  probeNonce: () => string | null;
  /** The owner stopped the App (supervisor `stoppedByOwner`). */
  stoppedByOwner: (appHash: string) => boolean;
  /** The App's stored project is exposed (`isMacExposed`). */
  appExposed: (appHash: string) => boolean;
  /** An owner App request touched its device (hands-free `touchDevice`). */
  touchDevice: (deviceId: string) => void;
  /** W-ROWS: the widget service's summary for THIS host's App (`id` null = summary.json). JSON only, no cookies. */
  widgetSummary: (appHash: string, req: IncomingMessage, res: ServerResponse, id?: string | null) => void | Promise<void>;
  /** A converted widget image of THIS host's App (G4). No cookies. */
  widgetImage: (appHash: string, name: string, req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
  /** W-ROWS: the widget install page for THIS host's App (a ticket of another App gets the gone page). */
  widgetInstallPage: (appHash: string, ticket: string, req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
  /** The App's gateway: a guest request (the gateway's `serveGuest`). */
  serveGuest: (appHash: string, req: IncomingMessage, res: ServerResponse, ctx: GuestContext) => Promise<void>;
  /** The App's gateway: a guest upgrade (the gateway's `upgradeGuest`). */
  upgradeGuest: (appHash: string, req: IncomingMessage, sock: Duplex, head: Buffer, ctx: GuestContext) => void | Promise<void>;
  now: () => number;
  log: (line: string) => void;
}

// ─── G-RES ──────────────────────────────────────────────────────────────────

export interface ResponseFilter {
  mode: AnswerMode;
  /** Set-Cookie lines the gate adds (a refreshed session cookie). */
  addCookies: string[];
}

const FRAME_CSP = "frame-ancestors 'self'";

/** A raw header list (`[k, v, k, v]` or `[[k, v], ...]`) as name/value pairs. */
function pairsOf(headers: OutgoingHttpHeaders | readonly unknown[] | undefined): Array<[string, string | number | readonly string[]]> {
  if (!headers) return [];
  if (Array.isArray(headers)) {
    const out: Array<[string, string]> = [];
    if (headers.length && Array.isArray(headers[0])) for (const p of headers as Array<[string, string]>) out.push([String(p[0]), String(p[1])]);
    else for (let i = 0; i + 1 < headers.length; i += 2) out.push([String(headers[i]), String(headers[i + 1])]);
    return out;
  }
  return Object.entries(headers as OutgoingHttpHeaders).filter((e): e is [string, string | number | string[]] => e[1] !== undefined);
}

/** The App's own `Cache-Control` with `private` kept and `public` / `s-maxage` stripped, or the forced default. */
function appCacheControl(sent: string | null): string {
  if (!sent || !/(^|,)\s*private\s*(=|,|$)/i.test(sent)) return 'private, no-store';
  const kept = sent.split(',').map((d) => d.trim()).filter((d) => d && !/^public$/i.test(d) && !/^s-maxage\s*=/i.test(d));
  return kept.join(', ');
}

/** Apply G-RES to the headers already set on `res` (called inside the wrapped `writeHead`). */
export function filterHeaders(res: ServerResponse, f: ResponseFilter): void {
  for (const name of res.getHeaderNames()) {
    const n = name.toLowerCase();
    if (n.startsWith('access-control-') || n === 'cdn-cache-control' || n === 'cloudflare-cdn-cache-control' || n === 'surrogate-control') res.removeHeader(name);
    if (f.mode === 'app' && n === 'cross-origin-opener-policy') res.removeHeader(name);
    if (f.mode === 'widget' && n === 'set-cookie') res.removeHeader(name);
  }
  const cc = res.getHeader('cache-control');
  const sent = cc === undefined ? null : Array.isArray(cc) ? cc.join(', ') : String(cc);
  res.setHeader('Cache-Control', f.mode === 'app' ? appCacheControl(sent) : f.mode === 'sw' ? 'no-cache, private' : 'no-store');
  const csp = res.getHeader('content-security-policy');
  const list = csp === undefined ? [] : Array.isArray(csp) ? csp.map(String) : [String(csp)];
  res.setHeader('Content-Security-Policy', [...list, FRAME_CSP]);
  if (f.addCookies.length && f.mode !== 'widget') {
    const sc = res.getHeader('set-cookie');
    const have = sc === undefined ? [] : Array.isArray(sc) ? sc.map(String) : [String(sc)];
    res.setHeader('Set-Cookie', [...have, ...f.addCookies]);
  }
}

/** Installs G-RES on `res` (before anything can answer). The returned filter's mode may change until the head is written. */
export function installResponseFilter(res: ServerResponse): ResponseFilter {
  const f: ResponseFilter = { mode: 'door', addCookies: [] };
  const orig = res.writeHead.bind(res) as (status: number, message?: string) => ServerResponse;
  (res as unknown as { writeHead: (...a: unknown[]) => ServerResponse }).writeHead = (status: unknown, a?: unknown, b?: unknown): ServerResponse => {
    const message = typeof a === 'string' ? a : undefined;
    const headers = (typeof a === 'string' ? b : a) as OutgoingHttpHeaders | unknown[] | undefined;
    if (!res.headersSent) {
      for (const [k, v] of pairsOf(headers)) {
        const prev = res.getHeader(k);
        if (k.toLowerCase() === 'set-cookie' && prev !== undefined) {
          res.setHeader(k, [...(Array.isArray(prev) ? prev.map(String) : [String(prev)]), ...(Array.isArray(v) ? v.map(String) : [String(v)])]);
        } else {
          res.setHeader(k, v as string | number | readonly string[]);
        }
      }
      filterHeaders(res, f);
    }
    return orig(Number(status), message);
  };
  return f;
}

// ─── request classification ─────────────────────────────────────────────────

const header = (req: IncomingMessage, name: string): string | undefined => {
  const v = req.headers[name];
  return typeof v === 'string' ? v : Array.isArray(v) ? v[0] : undefined;
};

/**
 * A top-level navigation, any method: `Sec-Fetch-Mode: navigate` with `Sec-Fetch-Dest: document`,
 * or `empty` when our own service worker (`/__share/sw.js`, Z4) forwards it with fetch(): measured
 * in Chromium and WebKit, a forwarded navigation keeps mode `navigate` and drops its destination
 * to `empty`. Page script cannot send mode `navigate`. A frame's own navigation says `iframe`, but once
 * the worker controls the page it forwards frame navigations too (also `empty`), so for those pages
 * Z1 rests on this: no door page reachable without a secret (`/k/<token>`, `?i=`, `?link=`) holds one.
 */
export function isNavigation(req: IncomingMessage): boolean {
  const dest = header(req, 'sec-fetch-dest');
  return header(req, 'sec-fetch-mode') === 'navigate' && (dest === 'document' || dest === 'empty');
}

const isRead = (req: IncomingMessage): boolean => {
  const m = (req.method ?? 'GET').toUpperCase();
  return m === 'GET' || m === 'HEAD';
};

/** A page is asked for (a navigation; a request without Sec-Fetch-* by its Accept header). */
function wantsPage(req: IncomingMessage): boolean {
  if (header(req, 'sec-fetch-mode') !== undefined) return isNavigation(req);
  return isRead(req) && String(req.headers.accept ?? '').includes('text/html');
}

/** G-REQ's Origin rule: Sec-Fetch-Site same-origin/none when sent, and no Origin or exactly ours. */
function sameOriginOk(req: IncomingMessage, origin: string): boolean {
  const site = header(req, 'sec-fetch-site');
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const o = header(req, 'origin');
  return o === undefined || o === origin;
}

/** G-REQ for a request (not an upgrade): true = admitted. */
export function requestAdmitted(req: IncomingMessage, origin: string, path: string): boolean {
  const crossSiteNav = isRead(req) && isNavigation(req);
  if (!crossSiteNav && !sameOriginOk(req, origin)) return false;
  // Z1: a door document only as a top-level navigation (no Sec-Fetch-* at all: the Origin rule alone).
  const fetchMeta = header(req, 'sec-fetch-mode') !== undefined || header(req, 'sec-fetch-dest') !== undefined;
  if ((isDoorDocument(path) || path === '/__widget/install') && fetchMeta && !isNavigation(req)) return false;
  // Z4: the only service worker script is ours.
  const swFetch = header(req, 'sec-fetch-dest') === 'serviceworker' || header(req, 'service-worker') === 'script';
  if (swFetch && path !== '/__share/sw.js') return false;
  return true;
}

function pathOf(req: IncomingMessage): string | null {
  const raw = req.url ?? '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  return raw.split('?')[0].split('#')[0];
}

// ─── the listener ───────────────────────────────────────────────────────────

interface Target { key: string; host: string; origin: string; record: AppHostRecord; widgetOnly: boolean }

export interface AppHostListener {
  /** C5: what a session hash of `appKey` means right now (every input read per call). */
  sessionState(appKey: string, idSha256: string | null): SessionState;
  /** Cut the sockets of every chain of `appKey` that is no longer `valid`. Returns how many were cut. */
  cutInvalid(appKey: string): number;
  /** Cut the sockets of every GUEST session of `appKey` (the link's level changed; owners keep theirs). */
  cutGuests(appKey: string): number;
  handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void>;
  handleUpgrade(req: IncomingMessage, sock: Duplex, head: Buffer): void;
  start(): Promise<{ port: number }>;
  close(): Promise<void>;
  readonly port: number;
}

export function createAppHostListener(deps: AppHostListenerDeps): AppHostListener {
  const door: AppDoor = createAppDoor({ ...deps, now: deps.now, log: deps.log });
  /** appKey → chain → session hash → its upstream sockets. */
  const tracked = new Map<string, Map<string, Map<string, Set<Duplex>>>>();
  let server: http.Server | null = null;
  let release: (() => void) | null = null;
  let port = 0;

  const sessionStateOf = (rec: AppHostRecord | null, s: AppHostSession | null): SessionState => {
    const now = deps.now();
    if (!rec || !s || s.expiresAt <= now) return 'unknown';
    if (s.kind === 'owner') {
      if (!s.deviceId || !deps.deviceKept(s.deviceId)) return 'unknown';
      return !deps.appExposed(rec.appHash) || deps.stoppedByOwner(rec.appHash) ? 'paused' : 'valid';
    }
    return !rec.share?.open || deps.stoppedByOwner(rec.appHash) ? 'paused' : 'valid';
  };

  const sessionState = (appKey: string, idSha256: string | null): SessionState => {
    const rec = deps.store.read(appKey);
    return sessionStateOf(rec, idSha256 ? deps.store.sessionById(appKey, idSha256) : null);
  };

  const socketsOf = (key: string, chain: string, id: string): Set<Duplex> => {
    let byChain = tracked.get(key);
    if (!byChain) { byChain = new Map(); tracked.set(key, byChain); }
    let byId = byChain.get(chain);
    if (!byId) { byId = new Map(); byChain.set(chain, byId); }
    let set = byId.get(id);
    if (!set) { set = new Set(); byId.set(id, set); }
    return set;
  };

  const track = (set: Set<Duplex>, s: Duplex): void => {
    set.add(s);
    s.once('close', () => set.delete(s));
  };

  /** Destroy the tracked sockets of every session of `appKey` that `cut` names. The one socket cutter. */
  const cutWhere = (appKey: string, cut: (id: string) => boolean): number => {
    const byChain = tracked.get(appKey);
    if (!byChain) return 0;
    let n = 0;
    for (const [chain, byId] of byChain) {
      for (const [id, set] of byId) {
        if (set.size === 0) { byId.delete(id); continue; }
        if (!cut(id)) continue;
        for (const s of [...set]) { s.destroy(); n++; }
        set.clear();
        byId.delete(id);
      }
      if (byId.size === 0) byChain.delete(chain);
    }
    if (byChain.size === 0) tracked.delete(appKey);
    return n;
  };

  const cutInvalid = (appKey: string): number => cutWhere(appKey, (id) => sessionState(appKey, id) !== 'valid');

  // A session already gone from the store is a guest one or invalid either way: cut it too.
  const cutGuests = (appKey: string): number => cutWhere(appKey, (id) => deps.store.sessionById(appKey, id)?.kind !== 'owner');

  /** G-HOST: the App this Host names, if it came through Cloudflare and is live. */
  /** Why the last {@link targetOf} found no live App (the not-live line names it). */
  let missWhy = '';
  const miss = (why: string): null => { missWhy = why; return null; };
  const targetOf = (req: IncomingMessage): Target | null => {
    if (!clientIp(req)) return miss('no Cloudflare client address');
    const host = String(req.headers.host ?? '').toLowerCase();
    const slug = deps.macSlug();
    if (!slug) return miss('no fixed address');
    if (!deps.liveHosts().has(host)) return miss('host not in the lease');
    const prefix = `${slug}-`;
    const suffix = `.${EDGE_ZONE}`;
    if (!host.startsWith(prefix) || !host.endsWith(suffix)) return miss('host of another Mac');
    const key = host.slice(prefix.length, host.length - suffix.length);
    const record = deps.store.read(key);
    if (!record) return miss('no App for this host');
    return { key, host, origin: `https://${host}`, record, widgetOnly: deps.stoppedByOwner(record.appHash) };
  };

  /** One server line per host and reason a minute: a "Bu app şu an açılamıyor" can be told apart. */
  const notLiveSaid = new Map<string, number>();
  const sayNotLive = (req: IncomingMessage, why: string): void => {
    const host = String(req.headers.host ?? '').toLowerCase().slice(0, 120);
    const k = `${host}|${why}`;
    const now = deps.now();
    if ((notLiveSaid.get(k) ?? 0) > now - 60_000) return;
    if (notLiveSaid.size > 256) notLiveSaid.clear();
    notLiveSaid.set(k, now);
    deps.log(`[app-host] not live: ${host || 'no host'} (${why})`);
  };

  /** G-HOST's not-live answer. */
  const notLive = (req: IncomingMessage, res: ServerResponse, path: string | null, why = missWhy): void => {
    sayNotLive(req, why);
    req.resume();
    if (isNavigation(req) || (header(req, 'sec-fetch-mode') === undefined && wantsPage(req))) {
      if (path && isDoorDocument(path) && path !== '/__share/off') {
        res.writeHead(303, { Location: '/__share/off', 'Referrer-Policy': 'no-referrer', 'Content-Length': '0' });
        res.end();
        return;
      }
      sendOffPage(req, res, 421);
      return;
    }
    res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '0' });
    res.end();
  };

  const refuse = (req: IncomingMessage, res: ServerResponse): void => {
    req.resume();
    sendClosedPage(req, res, 403);
  };

  const sessionOf = (t: Target, req: IncomingMessage): AppHostSession | null => deps.store.findSession(t.key, cookieOf(req, SESSION_COOKIE));

  const contextOf = (t: Target, s: AppHostSession): GuestContext => ({
    id: `${t.key}:${s.chain}`,
    chain: s.chain,
    origin: t.origin,
    cookiePrefix: `__Host-${t.record.cookiePrefix}`,
    access: s.kind === 'owner' ? 'edit' : t.record.share?.access ?? 'view',
    owner: s.kind === 'owner',
    manifestHref: MANIFEST_PATH,
    upstream: socketsOf(t.key, s.chain, s.idSha256),
    live: () => sessionState(t.key, s.idSha256) === 'valid',
  });

  /** A valid session was used: lastSeen, the sliding cookie, the owner's device. */
  const touch = (t: Target, s: AppHostSession, f: ResponseFilter | null, cookie: string | null): void => {
    try {
      const { refreshed } = deps.store.touchSession(t.key, s.idSha256);
      if (refreshed && f && cookie) f.addCookies.push(sessionCookie(cookie));
    } catch (e) {
      deps.log(`[app-host] ${t.key} could not record a session's use: ${(e as Error).message}`);
    }
    if (s.kind === 'owner' && s.deviceId) deps.touchDevice(s.deviceId);
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const f = installResponseFilter(res);
    const path = pathOf(req);
    const t = targetOf(req);
    if (!t) { notLive(req, res, path); return; }
    if (path === null) { refuse(req, res); return; }
    if (!requestAdmitted(req, t.origin, path)) { refuse(req, res); return; }
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS') { req.resume(); res.writeHead(204, { 'Content-Length': '0' }); res.end(); return; }
    if (path === SHARE_PROBE_PATH) {
      req.resume();
      const nonce = deps.probeNonce();
      if (!isRead(req) || !nonce) { sendClosedPage(req, res, 404); return; }
      f.mode = 'asset';
      res.writeHead(204, { [SHARE_PROBE_HEADER]: nonce });
      res.end();
      return;
    }
    let url: URL;
    try { url = new URL(req.url ?? '/', t.origin); } catch { refuse(req, res); return; }
    // W-ROWS: after the gates, before door, session and gateway. No cookie is read or set.
    if (path === WIDGET_SUMMARY_PATH && isRead(req)) {
      f.mode = 'widget';
      await deps.widgetSummary(t.record.appHash, req, res);
      return;
    }
    if (path === WIDGET_INSTALL_PATH && isRead(req)) {
      const ticket = url.searchParams.get('t') ?? '';
      if (!WIDGET_TICKET_RE.test(ticket)) { req.resume(); sendClosedPage(req, res, 410); return; }
      f.mode = 'door';
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Referrer-Policy', 'strict-origin');
      await deps.widgetInstallPage(t.record.appHash, ticket, req, res);
      return;
    }
    const one = isRead(req) ? WIDGET_ONE_RE.exec(path) : null;
    if (one && one[1] !== 'summary' && one[1] !== 'install' && one[1] !== 'img') {
      f.mode = 'widget';
      await deps.widgetSummary(t.record.appHash, req, res, one[1]);
      return;
    }
    const img = isRead(req) ? WIDGET_IMG_PATH_RE.exec(path) : null;
    if (img) {
      f.mode = 'widget';
      await deps.widgetImage(t.record.appHash, img[1], req, res);
      return;
    }
    if (path.startsWith('/__widget/')) { req.resume(); sendClosedPage(req, res, 404); return; }
    // W-HOST: a stopped App's host is live only for its widget.
    if (t.widgetOnly) { notLive(req, res, path, 'the owner stopped the App'); return; }
    const cookie = cookieOf(req, SESSION_COOKIE);
    const s = sessionOf(t, req);
    const state = sessionStateOf(t.record, s);
    // The host-root touch icons are the door's too: iOS asks for them with no session, and the App
    // itself must never answer them with its login page.
    if (path.startsWith('/k/') || path.startsWith('/__share/') || (isRootTouchIcon(path) && isRead(req))) {
      f.mode = path === '/__share/sw.js' ? 'sw' : isDoorDocument(path) ? 'door' : 'asset';
      const ctx: DoorContext = { key: t.key, appHash: t.record.appHash, host: t.host, origin: t.origin, record: t.record, session: s, state };
      await door.handle(ctx, req, res, url);
      return;
    }
    if (state === 'paused') {
      req.resume();
      if (wantsPage(req)) sendOffPage(req, res); else sendClosedPage(req, res, 403);
      return;
    }
    if (state === 'unknown' || !s) {
      req.resume();
      // A home-screen launch arrives with Sec-Fetch-Site none, or same-origin once our service worker
      // forwards it (Z4): the open-once page. A link from another site, or no navigation: the closed page.
      const site = header(req, 'sec-fetch-site');
      if (isNavigation(req) && (site === 'none' || site === 'same-origin')) sendOpenOncePage(req, res);
      else sendClosedPage(req, res, 401);
      return;
    }
    touch(t, s, f, cookie);
    f.mode = 'app';
    await deps.serveGuest(t.record.appHash, req, res, contextOf(t, s));
  };

  const handleUpgrade = (req: IncomingMessage, sock: Duplex, head: Buffer): void => {
    const deny = (code: number, text: string): void => {
      try { sock.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { /* gone */ }
      sock.destroy();
    };
    sock.on('error', () => { /* the client went away */ });
    const t = targetOf(req);
    if (!t || t.widgetOnly) { deny(421, 'Misdirected Request'); return; }
    const path = pathOf(req);
    if (path === null || !sameOriginOk(req, t.origin)) { deny(403, 'Forbidden'); return; }
    if (path.startsWith('/k/') || path.startsWith('/__share/') || path.startsWith('/__widget/')) { deny(404, 'Not Found'); return; }
    const s = sessionOf(t, req);
    const state = sessionStateOf(t.record, s);
    if (state !== 'valid' || !s) { deny(state === 'paused' ? 403 : 401, state === 'paused' ? 'Forbidden' : 'Unauthorized'); return; }
    touch(t, s, null, null);
    const ctx = contextOf(t, s);
    track(ctx.upstream, sock);
    Promise.resolve(deps.upgradeGuest(t.record.appHash, req, sock, head, ctx)).catch((e) => {
      deps.log(`[app-host] ${t.key} upgrade failed: ${(e as Error).message}`);
      deny(502, 'Bad Gateway');
    });
  };

  return {
    sessionState,
    cutInvalid,
    cutGuests,
    handleRequest,
    handleUpgrade,
    get port() { return port; },
    async start() {
      if (server) return { port };
      const srv = http.createServer({ maxHeaderSize: 64 * 1024 });
      srv.on('connection', (socket) => markShareSocket(socket));
      srv.on('request', (req, res) => {
        handleRequest(req, res).catch((err) => {
          deps.log(`[app-host] request ${req.method ?? 'GET'} failed: ${(err as Error).message}`);
          if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '0' }); res.end(); } else res.destroy();
        });
      });
      srv.on('upgrade', (req, sock, head) => {
        try { handleUpgrade(req, sock as Duplex, head); } catch (err) {
          deps.log(`[app-host] upgrade failed: ${(err as Error).message}`);
          sock.destroy();
        }
      });
      srv.on('clientError', (_e, sock) => { try { sock.destroy(); } catch { /* gone */ } });
      srv.setTimeout(120_000);
      port = await new Promise<number>((resolvePort, reject) => {
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          srv.off('error', reject);
          const a = srv.address();
          resolvePort(a && typeof a === 'object' ? a.port : 0);
        });
      });
      srv.on('error', (e) => deps.log(`[app-host] listener: ${e.message}`));
      release = claimOwnedPort(port);
      server = srv;
      return { port };
    },
    async close() {
      const srv = server;
      server = null;
      for (const byChain of tracked.values()) for (const byId of byChain.values()) for (const set of byId.values()) for (const s of set) s.destroy();
      tracked.clear();
      if (srv) {
        srv.closeAllConnections();
        await new Promise<void>((r) => srv.close(() => r()));
      }
      release?.();
      release = null;
      port = 0;
    },
  };
}

/** Re-exported for the wiring (lane E) and the tests. */
export { sha256Hex };
export type { SessionState };
