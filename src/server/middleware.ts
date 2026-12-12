import { createHash } from 'node:crypto';
import { embedFrameGrant } from './apps/embed-token.js';
import { IncomingMessage, ServerResponse, type OutgoingHttpHeaders } from 'node:http';
import { gzipBody } from './tunnel-gzip.js';
import { isSameOriginAsHost, remoteAccessEnabled } from './remote-access.js';
import { isMacOriginAllowed, macProbeNonce } from './phone-origin.js';
import { MAC_PROBE_HEADER, MAC_SURFACE_HEADER, MAC_WS_PATHS } from '../lib/handsfree/mac/contract.js';
import { classifyMacRoute, type MacRouteClass, type RouteMatcher } from '../lib/handsfree/mac/route-policy.js';
import { deviceCookieValue, hasValidDeviceSession, clearDeviceCookieHeader, deviceCookieHeader, macHandsfreeAuth, sha256Hex } from './handsfree-auth.js';
import { notePhoneActivity } from './phone-activity.js';
import { redirectToMacChat } from './handsfree-login.js';

const MAX_BODY_SIZE = 1_048_576; // 1MB

/**
 * Parse JSON body from request. Returns parsed object or null.
 */
export async function parseJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(null);
        return;
      }
      try {
        const body = Buffer.concat(chunks).toString('utf-8');
        const parsed: unknown = JSON.parse(body);
        // Only an object is a body: a bare `5`, `"x"` or `[...]` is no body (every route answers
        // 400), never a value an `'x' in body` check throws on.
        resolve(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
    // A body cut off mid-way (the client went away) settles too, so no caller waits for good
    // holding a gate slot. After `end` this is a no-op: the promise is already resolved.
    req.on('close', () => resolve(null));
  });
}

/**
 * Send JSON response.
 *
 * GET with a 200 body carries a weak ETag (size + content hash); a request whose `If-None-Match`
 * matches is answered 304 with no body, so a poll of an unchanged list costs headers only.
 * Pass `req` to enable it; callers that omit it get the plain response.
 *
 * A body bound for a tunnel or a tailnet is gzipped (tunnel-gzip.ts); the request is read off
 * the response itself, so every caller gets it, with or without `req`.
 */
export function sendJson(res: ServerResponse, statusCode: number, data: unknown, req?: IncomingMessage): void {
  const body = JSON.stringify(data);
  const headers: OutgoingHttpHeaders = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  };
  // Every GET 200 carries an ETag, whether or not the caller passed `req` (plan yeniden-indirme-kok
  // C3): an unchanged list then costs a 304 and no body.
  const r = req ?? res.req;
  if (r && r.method === 'GET' && statusCode === 200) {
    const etag = `W/"${Buffer.byteLength(body).toString(16)}-${createHash('sha1').update(body).digest('base64url').slice(0, 22)}"`;
    headers.ETag = etag;
    headers['Cache-Control'] = 'no-cache';
    if (etagMatches(r.headers['if-none-match'], etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
      res.end();
      return;
    }
  }
  const out = gzipBody(r, statusCode, body, headers);
  res.writeHead(statusCode, out.headers);
  res.end(out.body);
}

/** Weak comparison of an `If-None-Match` header against our tag (`*` and lists included). */
function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(',') : header;
  return raw.split(',').some((t) => {
    const v = t.trim();
    return v === '*' || v.replace(/^W\//, '') === etag.replace(/^W\//, '');
  });
}

/**
 * Send error response.
 */
export function sendError(res: ServerResponse, statusCode: number, error: string, message: string): void {
  sendJson(res, statusCode, { error, message });
}

/** Origins allowed to call the local dashboard API — loopback only. */
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * A WebSocket upgrade from a BROWSER page on another origin. Browsers send `Origin` on every
 * WS handshake and CORS does not apply to WebSockets, so without this a web page the owner
 * merely visits could open `ws://127.0.0.1:<port>/…` — it IS loopback from the server's view.
 * No `Origin` (a CLI, a test, a native client) is not a browser page and is not refused here.
 */
export function isForeignOriginUpgrade(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return !!origin && !LOCAL_ORIGIN_RE.test(origin);
}

/** `Sec-Fetch-Dest` values of a document loaded into a frame. */
const FRAME_DESTS = new Set(['iframe', 'frame', 'embed', 'object', 'fencedframe']);

/**
 * A navigation of a FRAME into this server, started by a page of another origin (T1b): an
 * approved web card redirecting its own frame here, or any site embedding the dashboard to
 * clickjack an "allow" button. `Sec-Fetch-Site: same-site` is refused too: a dev server on
 * `localhost:5173` is the same site as `localhost:4173`, and `frame-ancestors 'self'` would not
 * catch it. The dashboard's own frames are `srcdoc` or its own `src` (same-origin), so they pass.
 * An old WebKit sends no Fetch Metadata: the SPA's own fallback (`main.tsx`) draws nothing in a
 * foreign parent.
 */
export function isForeignFrameNavigation(req: Pick<IncomingMessage, 'headers'>): boolean {
  const dest = req.headers['sec-fetch-dest'];
  if (typeof dest !== 'string' || !FRAME_DESTS.has(dest.trim().toLowerCase())) return false;
  const site = req.headers['sec-fetch-site'];
  return typeof site !== 'string' || site.trim().toLowerCase() !== 'same-origin';
}

/**
 * The ONE gate on what an embedded screen can reach (plan r9, security review): nothing it draws,
 * whichever block or renderer, can load or navigate anywhere but this server. A list of filters
 * per format never closes this class; a document policy does. Inline script stays allowed: a
 * `dream-html` block is a sandboxed srcdoc frame, which INHERITS this policy, and its scripts (its
 * own, and the height bridge) are what make it work; scripts were never the way out, loads and
 * navigations are, and every one of those is held to this server here. The app runner holds the
 * same line for subframe navigations (`subframe_allowed`, model.rs). Preconnect, DNS prefetch and
 * WebRTC reach a host with no load a policy can name: the app chat draws no assistant-written HTML
 * at all (`appChatContext.ts`), and the runner switches those off in its engine (model.rs).
 */
export function embedCsp(gwPort: number, host: string | undefined): string {
  const ws = typeof host === 'string' && /^(127\.0\.0\.1|localhost):\d{1,5}$/.test(host) ? ` ws://${host}` : '';
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    `connect-src 'self'${ws}`,
    "frame-src 'self'",
    "worker-src 'self' blob:",
    // No `object-src` of its own: it falls back to 'self', so a PDF of this server still draws in
    // its frame (WebKit's viewer is a plugin) and nothing remote does.
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors http://127.0.0.1:${gwPort}`,
  ].join('; ');
}

/** {@link isForeignFrameNavigation} as a gate: sends the 403, true when refused. */
export function refuseForeignFrame(req: IncomingMessage, res: ServerResponse): boolean {
  if (!isForeignFrameNavigation(req)) return false;
  // The one exception: an app's own window embedding a dreamcontext screen, on a live token.
  // `frame-ancestors` then names that app's gateway, so the document holds nowhere else.
  const grant = embedFrameGrant(req);
  if (grant) {
    res.setHeader('Content-Security-Policy', embedCsp(grant.gwPort, req.headers.host));
    return false;
  }
  sendError(res, 403, 'forbidden', 'This page cannot be shown inside another site.');
  return true;
}

/**
 * True for a state-changing request issued from a cross-site origin.
 * Browsers always attach Origin on POST/PUT/PATCH/DELETE; a non-browser
 * client (curl, the CLI itself) sends none and is not a CSRF vector.
 * Used to block drive-by writes from a malicious page in the user's browser.
 */
/**
 * Owner-only card writes (sahip-karti-yerinde K4, G1): a secret's submit and every card action.
 * A no-Origin request is NOT "a CLI, so no CSRF vector" here: it is exactly the shape an agent's
 * own `curl` takes to act as the owner, so the no-Origin pass is closed for these paths. The
 * routes ask `fromOwnerPage` themselves too; this is the listener-wide backstop.
 */
export const OWNER_CARD_WRITE_PATHS: readonly string[] = ['/api/agent/secret', '/api/agent/card-ticket', '/api/agent/cards/checklist-submit', '/api/agent/cards/not-needed'];
export function isOwnerCardWrite(req: IncomingMessage): boolean {
  let path = '';
  try { path = new URL(req.url || '/', 'http://x').pathname; } catch { return false; }
  return OWNER_CARD_WRITE_PATHS.includes(path);
}

export function isCrossSiteWrite(req: IncomingMessage): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const origin = req.headers.origin;
  if (!origin) return isOwnerCardWrite(req);
  // Port-strict on loopback (T3): a page on another loopback port (an approved dev server in
  // a web card, any localhost tab) is another origin. A loopback-spelled Origin passes only
  // when it IS the dialed host; then Host is loopback too, so a rebinding page (whose Origin
  // is its own name) never takes this branch.
  if (LOCAL_ORIGIN_RE.test(origin)) return !isSameOriginAsHost(req);
  // Remote access (see `remote-access.ts`): the dashboard now answers on a tailnet address,
  // so a phone's own writes carry `Origin: http://100.x.y.z:4173` — same-origin in every
  // sense a browser means it, but not a spelling `LOCAL_ORIGIN_RE` can enumerate. Accept it
  // only when the origin IS the host that was dialed; a drive-by page still sends its own
  // origin and stays blocked, and with remote access off nothing here changes at all.
  return !(remoteAccessEnabled() && isSameOriginAsHost(req));
}

/**
 * CORS for the local dashboard. Reflects ONLY this server's own loopback origin — or, with remote access
 * on, the host this request was sent to — never a wildcard, so a third-party web page
 * cannot read API responses.
 * Returns true if the request was a handled OPTIONS preflight.
 */
export function handleCors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  // Same widening as `isCrossSiteWrite`, and for the same reason: with remote access on, a
  // reflectable origin is either a loopback spelling or the host this very request was sent
  // to. Never a wildcard, and never a third-party origin.
  // Loopback is port-strict, like the write guard: only this very origin is reflected, so a
  // page on another loopback port cannot read API responses (the vault list, a transcript).
  const reflectable = !!origin && (LOCAL_ORIGIN_RE.test(origin)
    ? isSameOriginAsHost(req)
    : remoteAccessEnabled() && isSameOriginAsHost(req));
  if (origin && reflectable) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Dreamcontext-Vault');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

// ─── Mac mode's phone listener (hands-free) ─────────────────────────────────
//
// cloudflared connects on loopback, so on the phone listener NOTHING is trusted for being
// loopback. A request passes on exactly one credential for its route class: none (public) or
// a Mac device cookie (the phone).

function isWriteMethod(method: string): boolean {
  const m = method.toUpperCase();
  return m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
}

function phonePathname(req: IncomingMessage): string {
  try {
    return new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    return '/';
  }
}

/** HTML navigations without a session go to the login page instead of a JSON 401. */
function wantsHtml(req: IncomingMessage): boolean {
  return /text\/html/.test(String(req.headers.accept || ''));
}

/** What the phone gate needs to know about its surface (Mac mode's phone listener). */
export interface PhoneGateCtx {
  /** Stamped on every response, refusals included. */
  headers: Readonly<Record<string, string>>;
  classify: (method: string, pathname: string) => MacRouteClass;
  /** The Origin a write must carry (a missing Origin is refused too). */
  originAllowed: (req: IncomingMessage) => boolean;
  /** A public route passed (the Mac probe value). */
  onPublic: (req: IncomingMessage, res: ServerResponse, pathname: string) => void;
  /** A signed-in HTML navigation to `/`: true when it answered (a redirect into a chat). */
  landing: (req: IncomingMessage, res: ServerResponse) => boolean;
  /** `/__widget/*` (widget-ekleme-2 G6): answered before any session check; true = answered. */
  widgetRows?: (req: IncomingMessage, res: ServerResponse, pathname: string) => boolean;
}

type WidgetRows = NonNullable<PhoneGateCtx['widgetRows']>;
let widgetRows: WidgetRows | null = null;

/** index.ts hands in the board module's G6 rows (a setter: that module imports this one). */
export function setPhoneWidgetRows(next: WidgetRows | null): void {
  widgetRows = next;
}

/** The Mac phone listener's context; `match` is the main server's router (route-policy.ts). */
export function macGateCtx(match: RouteMatcher): PhoneGateCtx {
  return {
  headers: {
    [MAC_SURFACE_HEADER]: 'mac',
    // Nothing on the phone listener may be framed by another site (clickjacking a chat).
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'",
    // No response is ever sniffed into another type (D9a), public ones included.
    'X-Content-Type-Options': 'nosniff',
  },
  classify: (m, p) => classifyMacRoute(m, p, match),
  originAllowed: (req) => isMacOriginAllowed(req),
  onPublic: (_req, res, pathname) => {
    const nonce = macProbeNonce();
    if (pathname === '/api/health' && nonce) res.setHeader(MAC_PROBE_HEADER, nonce);
    if (pathname === '/login') {
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cache-Control', 'no-store');
    }
  },
  landing: (req, res) => redirectToMacChat(req, res),
  widgetRows: (req, res, pathname) => {
    if (pathname !== '/__widget' && !pathname.startsWith('/__widget/')) return false;
    // Nothing else answers under /__widget: no hook = the same 404 a wrong key gets.
    if (widgetRows?.(req, res, pathname)) return true;
    sendError(res, 404, 'not_found', 'Not found.');
    return true;
  },
  };
}

/** Mac mode's phone listener gate: the route policy, a MAC device session. */
export function macPhoneGate(req: IncomingMessage, res: ServerResponse, match: RouteMatcher): boolean {
  return phoneGate(req, res, macGateCtx(match));
}

/** The phone gate, by `ctx`. */
export function phoneGate(req: IncomingMessage, res: ServerResponse, ctx: PhoneGateCtx): boolean {
  for (const [name, value] of Object.entries(ctx.headers)) res.setHeader(name, value);
  const method = (req.method || 'GET').toUpperCase();
  // No CORS at all: the phone is same-origin, and a preflight answered without
  // Access-Control-Allow-Origin makes the browser refuse any cross-site caller.
  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return false;
  }
  const pathname = phonePathname(req);
  // G6 (widget-ekleme-2): the Home Screen copy's keyed rows, before the origin and session checks,
  // no cookie read or set; any method but GET there is the same 404.
  if (ctx.widgetRows?.(req, res, pathname)) return false;
  if (isWriteMethod(method) && !ctx.originAllowed(req)) {
    sendError(res, 403, 'forbidden', 'Cross-site request blocked.');
    return false;
  }

  // D9b: an API request another site's page made is refused, GETs included (SameSite=Lax would
  // still carry the cookie on a cross-site top-level GET). A request without the header is
  // judged by the Origin rule above.
  const site = req.headers['sec-fetch-site'];
  if ((pathname === '/api' || pathname.startsWith('/api/')) && typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
    sendError(res, 403, 'forbidden', 'Cross-site request blocked.');
    return false;
  }
  const cls = ctx.classify(method, pathname);
  if (cls === 'unavailable') {
    sendError(res, 403, 'phone_unavailable', 'This is not available on the phone.');
    return false;
  }
  if (cls === 'public') {
    ctx.onPublic(req, res, pathname);
    return true;
  }
  // Device class: the phone's UI and its allowed API.
  const htmlNavigation = !pathname.startsWith('/api/') && (method === 'GET' || method === 'HEAD') && wantsHtml(req);
  if (!hasValidDeviceSession(req)) {
    if (htmlNavigation) {
      // A cookie the server no longer accepts (revoked, password changed, expired): the login
      // page says this device was signed out. No cookie: a plain first visit.
      const stale = deviceCookieValue(req) !== null;
      res.writeHead(302, {
        Location: stale ? '/login?revoked=1' : '/login',
        'Cache-Control': 'no-store',
        ...(stale ? { 'Set-Cookie': clearDeviceCookieHeader() } : {}),
      });
      res.end();
      return false;
    }
    sendError(res, 401, 'unauthorized', 'Sign in on this device first.');
    return false;
  }
  // A kept device's expiry slides with use, at most once a day, with a fresh cookie (C4).
  const id = deviceCookieValue(req);
  if (id && macHandsfreeAuth().store.touchDevice(sha256Hex(id)) && !res.headersSent) res.setHeader('Set-Cookie', deviceCookieHeader(id));
  // D8: a phone in use keeps an awake Mac awake (only here, after the session check passed).
  notePhoneActivity(req);
  // `/` on the phone opens a chat, never the launcher.
  if (htmlNavigation && ctx.landing(req, res)) return false;
  return true;
}

/**
 * The Mac phone listener's WebSocket gate: only the chat socket, only the tunnel's own Origin
 * (none until the URL is known), and a MAC device session.
 */
export function macUpgradeRefusal(req: IncomingMessage): number | null {
  if (!MAC_WS_PATHS.includes(phonePathname(req))) return 403;
  if (!isMacOriginAllowed(req)) return 403;
  if (!hasValidDeviceSession(req)) return 401;
  // D8: an authenticated phone socket opening keeps an awake Mac awake.
  notePhoneActivity(req);
  return null;
}

/** Answer a refused Mac phone upgrade on the raw socket (never framed, never cached). */
export function rejectMacUpgrade(socket: import('node:stream').Duplex, code: number): void {
  const text = code === 401 ? 'Unauthorized' : 'Forbidden';
  socket.write(`HTTP/1.1 ${code} ${text}\r\n${MAC_SURFACE_HEADER}: mac\r\nX-Frame-Options: DENY\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

