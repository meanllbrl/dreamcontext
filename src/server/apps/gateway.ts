/**
 * The per-app gateway (dreamcontext-apps plan r19, "Gateway sözleşmesi"): one `http.Server`
 * per app inside the dreamcontext process, at `http://127.0.0.1:<gwPort>`. The app's window,
 * its page and its backend all meet here.
 *
 * Why a gateway: the dashboard's CORS / cross-site-write guards are port-strict, so the app's
 * own origin cannot call the dashboard API; and the backend must not be reachable by anything
 * but the window. Everything first passes: Host exactly `127.0.0.1:<gw>` (DNS rebinding names
 * another host), no Cloudflare edge header (HTTP and upgrade).
 *
 * The port is KEPT (`gwPort` in the registry; tried first, EADDRINUSE retried for 7 s): the
 * origin includes the port, and a backend-less app's only store is its origin's localStorage /
 * IndexedDB. If the port stays taken, a temporary one is used, `gwPort` is NOT overwritten, and
 * the card says the app's data may look empty this time.
 *
 * Identities: the WINDOW's cookie (`dc_gw_<port>`, minted by the one-time `/__dc/enter` code),
 * the BACKEND's `Authorization: Bearer DC_TOKEN`, and the RUNNER's `Bearer runnerToken`
 * (only `/__dc/runner/*`; crossing classes is 401). With the cookie, a write or a WebSocket
 * upgrade needs Origin = this gateway exactly ("null" refused); with a Bearer, an Origin
 * must be absent.
 *
 * Paths: `/__dc/enter`, `/__dc/runner/*`, `/__dc/api/*` (the dashboard API, vault pinned;
 * page = PAGE_ROUTES only), `/__dc/theme`; W3/W4 add theirs through `registerGatewayRoute`.
 * Everything else goes to the backend (WebSocket included) with the gateway secret added and
 * only this app's prefixed cookies; with no backend, `public/` is served statically.
 */

import { dropEmbedToken } from './embed-token.js';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type Socket } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, lstatSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import type { Duplex, Transform } from 'node:stream';
import { carriesCloudflareHeaders } from '../phone-origin.js';
import { gzipStream } from '../tunnel-gzip.js';
import { manifestInjector } from './page-manifest.js';
import { guestFrameFilter } from './guest-ws-filter.js';
import { claimOwnedPort } from '../owned-ports.js';
import { HOP, ownCookies, rewriteLocation, rewriteSetCookie, upstreamHeaders } from '../proxy-shared.js';
import { safeChildPath } from '../safe-path.js';
import { GATEWAY_SECRET_HEADER, type AppRuntime } from '../../lib/apps/supervisor.js';
import { narrowPageBody, narrowPageResponse, pageRouteDecision, deniedForEveryone, SHARED_BACKEND_WRITES, type RouteMatcher } from '../../lib/apps/page-routes.js';
import { updateApp } from '../../lib/apps/registry.js';
import { writeShot, SHOT_MAX_BYTES } from '../../lib/apps/shots.js';
import { realPath } from '../../lib/real-path.js';
import { guestRoute } from './guest-routes.js';
import { aiLifted, appShareKey, closeSharesFor, liveShare, type Share } from '../shares/registry.js';
import { issueShareNonce } from './link-nonces.js';
import { pageLang, type PageLang } from './widget-install-page.js';
import { buildAppLink } from '../../lib/app-link.js';

const ENTER_TTL_MS = 60_000;
const SNAPSHOT_WAIT_MS = 10_000;
const PORT_RETRY_MS = 7_000;
const MAX_BODY = 1024 * 1024;

export type GatewayHandler = (gw: AppGateway, req: IncomingMessage, res: ServerResponse, ident: Identity, url: URL) => Promise<void> | void;
const extraRoutes = new Map<string, { handler: GatewayHandler; cookie: boolean; bearer: boolean }>();

/** W3/W4 add their `/__dc/<name>` paths here (exact prefix match). */
export function registerGatewayRoute(prefix: string, opts: { cookie: boolean; bearer: boolean }, handler: GatewayHandler): void {
  extraRoutes.set(prefix, { handler, ...opts });
}

/** Every `/__dc/*` prefix the gateway answers (built-in and registered): the guest table's drift test. */
export function registeredGatewayPrefixes(): string[] {
  return ['/__dc/enter', '/__dc/runner', '/__dc/api', '/__dc/theme', ...extraRoutes.keys()];
}

/**
 * Who is calling. `guest` (a live-link visitor, tunel-paylasim C6) is fixed by the share socket
 * the request arrived on and handed in by {@link AppGateway.serveGuest}; {@link AppGateway.identify}
 * never returns it, so no header or cookie can become a guest, and a guest's headers can never
 * become `backend`, `runner` or `cookie`.
 */
export type Identity =
  | { kind: 'cookie' }
  | { kind: 'backend' }
  | { kind: 'runner'; token: string }
  | { kind: 'guest'; shareId: string; origin: string }
  | { kind: 'none' };

const SHARED_LIVE = { error: 'shared_live', message: 'This app is shared over a live link right now: its AI features and brain writes are off until the link is closed.' };

/**
 * An app live link at `view` ("Yalnız görüntüleme", app-link-salt-okur): a guest's request is GET
 * or HEAD, or it is refused here, before any route, so no app path, no gateway path and no backend
 * sees a guest's write; its WebSocket carries only control frames toward the backend. Read per
 * request from the share, so the owner's level change applies to the next request. Enforced at the
 * gateway, so it holds for every app without the app's help; a backend that changes something on a
 * GET is the one thing left to the app (`x-dc-guest: 1` tells it the caller is a guest). `edit`
 * ("Kullanabilir") is the tunnel plan's D4: the guest uses the page and backend, saves included.
 * The owner's own window never passes through here.
 */
export const GUEST_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);
const VIEW_ONLY = { error: 'view_only', message: 'This live link is view only: nothing can be changed through it.' };

export const GATEWAY_WORDS = {
  en: {
    errorTitle: 'Gateway error',
    errorLine: 'See the app log.',
    usedTitle: 'This link was already used',
    usedLine: 'Open the app again from dreamcontext.',
    ownerStoppedLine: 'The app was stopped from dreamcontext.',
    backendTitle: 'The app backend is not answering',
    badPathTitle: 'Bad path',
    notFoundTitle: 'Not found',
    viewTitle: 'View only',
    viewLine: 'This link is view only: nothing can be changed.',
    stoppedTitle: 'Stopped',
    stoppedLine: 'The owner stopped this app.',
    syncTitle: 'Team data is on its way',
    syncLine: 'Your teammates\' data is being put in place. The app opens by itself when it is done. If this takes long, ask Claude to finish the team sync.',
    retry: 'Try again',
    startingTitle: (name: string) => `${name} is opening…`,
    startingLine: 'Its server is starting; this page opens by itself when it is ready.',
    failedTitle: (name: string) => `${name} did not open`,
    ownerHint: (name: string) => `Try again. If it still does not open, tell Claude on the Mac "${name} does not open"; it reads the log and fixes it.`,
    guestLine: 'The app could not be opened right now. Try again in a while.',
    whyNoAnswer: 'The app\'s server started but did not answer the first check in time.',
    whyNotReady: 'The app\'s server started but never said it was ready.',
    whyExposed: 'The app\'s server is listening to the network, not only to this Mac.',
    whyMissing: 'The app\'s folder or start command was not found.',
    whyBuild: 'The app failed while being built.',
    whyOther: 'The app\'s server failed while starting.',
  },
  tr: {
    errorTitle: 'Bağlantı hatası',
    errorLine: 'App kaydına bak.',
    usedTitle: 'Bu bağlantı zaten kullanıldı',
    usedLine: 'App\'i dreamcontext\'ten yeniden aç.',
    ownerStoppedLine: 'App dreamcontext\'ten durduruldu.',
    backendTitle: 'App\'in sunucusu cevap vermiyor',
    badPathTitle: 'Geçersiz adres',
    notFoundTitle: 'Bulunamadı',
    viewTitle: 'Yalnız görüntüleme',
    viewLine: 'Bu link yalnız görüntüleme içindir: değişiklik yapılamaz.',
    stoppedTitle: 'Durduruldu',
    stoppedLine: 'Bu app\'i sahibi durdurdu.',
    syncTitle: 'Ekipten veri geliyor',
    syncLine: 'Takım arkadaşlarının verisi yerine konuyor. Bitince app kendiliğinden açılır. Uzun sürerse Claude\'dan ekip eşitlemesini bitirmesini iste.',
    retry: 'Yeniden dene',
    startingTitle: (name: string) => `${name} açılıyor…`,
    startingLine: 'Sunucusu başlıyor; hazır olunca bu sayfa kendiliğinden açılır.',
    failedTitle: (name: string) => `${name} açılamadı`,
    ownerHint: (name: string) => `Yeniden dene. Yine açılmazsa Mac'te Claude'a "${name} açılmıyor" de; kaydına bakıp düzeltir.`,
    guestLine: 'Uygulama şu an açılamadı. Biraz sonra yeniden dene.',
    whyNoAnswer: 'App\'in sunucusu açıldı ama ilk denetime zamanında cevap vermedi.',
    whyNotReady: 'App\'in sunucusu açıldı ama "hazırım" demedi.',
    whyExposed: 'App\'in sunucusu yalnız bu Mac\'e değil, ağa açık dinliyor.',
    whyMissing: 'App\'in klasörü ya da başlatma komutu bulunamadı.',
    whyBuild: 'App derlenirken hata verdi.',
    whyOther: 'App\'in sunucusu başlarken hata verdi.',
  },
} as const;

function viewOnly(req: IncomingMessage, res: ServerResponse): void {
  req.resume();
  if (String(req.headers.accept ?? '').includes('text/html')) {
    const lang = pageLang(req);
    errorPage(res, 403, GATEWAY_WORDS[lang].viewTitle, GATEWAY_WORDS[lang].viewLine, lang);
    return;
  }
  send(res, 403, VIEW_ONLY);
}

/** Headers a guest's request must never carry to the backend (tunnel, proxy and identity headers). */
function guestDropped(name: string): boolean {
  return name.startsWith('cf-') || name.startsWith('x-forwarded-') || name.startsWith('x-dc-')
    || name === 'cdn-loop' || name === 'authorization' || name === 'forwarded' || name === 'true-client-ip' || name === 'x-real-ip';
}

/**
 * A guest's request headers as the backend sees them (C6): only the share's own prefixed cookies
 * (never `__Host-dcs` or the door ticket), no Cloudflare, forwarding or `x-dc-*` header, no
 * Authorization; `x-dc-guest: 1` and the gateway secret added here only.
 */
export function guestUpstreamHeaders(headers: http.IncomingHttpHeaders, share: { origin: string; cookiePrefix: string }, port: number, secret: string): Record<string, string | string[]> {
  const out = upstreamHeaders(headers, share.origin, '127.0.0.1', port, { identity: false, prefix: share.cookiePrefix });
  for (const k of Object.keys(out)) if (guestDropped(k.toLowerCase())) delete out[k];
  // D19 Z5: the upstream never sees a door URL (the link token or a ticket) as its Referer.
  if (typeof out.referer === 'string' && refersToDoor(out.referer, share.origin)) delete out.referer;
  out['x-dc-guest'] = '1';
  out[GATEWAY_SECRET_HEADER] = secret;
  return out;
}

/** The door's reserved paths on a live-link or fixed App host (D19): the gateway never serves them. */
export function isDoorPath(path: string): boolean {
  return path.startsWith('/k/') || path.startsWith('/__share/') || path.startsWith('/__widget/');
}

/** True when a Referer's path is a door path (D19 Z5). An unparsable Referer counts as a door. */
function refersToDoor(referer: string, origin: string): boolean {
  try {
    const u = new URL(referer, origin);
    return u.pathname.startsWith('/k/') || u.pathname.startsWith('/__share/') || u.pathname.startsWith('/__widget/');
  } catch {
    return true;
  }
}

/**
 * Who a guest request is, as the gateway sees it (app-sabit-pwa C5): a live-link session of a
 * quick share, or a session (guest or the owner's phone) on an App's fixed host. `upstream` is the
 * set that tracks this chain's upstream sockets, so `cutInvalid` can cut them; `live()` is read
 * again before an upgrade is piped.
 */
export interface GuestContext {
  id: string;
  chain: string;
  origin: string;
  cookiePrefix: string;
  access: 'view' | 'edit';
  /** The owner's own phone session (not a live-link guest): it may read why the App did not start. */
  owner?: boolean;
  /** The App's fixed host only: the door's manifest, linked from every page so a phone can install it. */
  manifestHref?: string;
  upstream: Set<Duplex>;
  live: () => boolean;
}

/**
 * The manifest link one answer needs: an HTML page a guest navigated to on the App's fixed host. An
 * answer the backend encoded itself is left alone. The answer grows, so its `Content-Length` goes.
 */
function installLink(req: IncomingMessage, guest: GuestContext | null, status: number, headers: Record<string, unknown>): Transform | null {
  if (!guest?.manifestHref || status !== 200 || !navigatesHere(req)) return null;
  const key = (name: string): string | undefined => Object.keys(headers).find((k) => k.toLowerCase() === name);
  const type = key('content-type');
  if (!type || !/^text\/html\b/i.test(String(headers[type])) || key('content-encoding')) return null;
  // The page's bytes change, so nothing that names the App's own bytes goes with them: with its
  // validator the phone would be told "304, keep your copy" about a page it was never given.
  for (const name of ['content-length', 'etag', 'last-modified']) {
    const k = key(name);
    if (k) delete headers[k];
  }
  return manifestInjector(guest.manifestHref);
}

/**
 * Before a page that may get the manifest link is asked for: the phone's validator never reaches the
 * App, because its copy may be from before the link (or from an App update that only the App's
 * validator knows nothing about), and a 304 would keep it. A file whose extension says it is not a
 * page is never changed, so it keeps its 304.
 */
function askForWholePage(path: string, headers: Record<string, unknown>): void {
  const ext = extname(path).toLowerCase();
  if (ext in MIME && ext !== '.html') return;
  delete headers['if-none-match'];
  delete headers['if-modified-since'];
}

/** A GET of a whole page: not a HEAD, and not a script's fetch of an HTML piece. */
function navigatesHere(req: IncomingMessage): boolean {
  const mode = req.headers['sec-fetch-mode'];
  return req.method === 'GET' && wantsPage(req, req.url ?? '/') && (mode === undefined || mode === 'navigate');
}

/** A quick share's guest as a {@link GuestContext} (its origin must be set). */
function contextOf(g: Share | GuestContext): GuestContext | null {
  if ('chain' in g) return g;
  const share = g;
  const origin = share.origin;
  if (!origin) return null;
  return {
    id: share.id, chain: '', origin, cookiePrefix: share.cookiePrefix,
    access: share.access === 'view' ? 'view' : 'edit', upstream: share.upstream, live: () => share.state === 'open',
  };
}

/** Track an upstream socket in every set that must be able to cut it (the gateway's, the share's). */
function track(sets: ReadonlyArray<Set<Socket | Duplex>>, s: Socket | Duplex): void {
  for (const set of sets) set.add(s);
  s.once('close', () => { for (const set of sets) set.delete(s); });
}

interface GatewayEnv {
  home: string;
  router: RouteMatcher | null;
  dashboardPort: number | null;
  theme: () => 'light' | 'dark' | 'system';
}

const env: GatewayEnv = { home: process.env.HOME ?? '', router: null, dashboardPort: null, theme: () => 'system' };

/** Where an embed redirect lands: the dashboard on loopback, null before the server is up. */
export function gatewayDashboardPort(): number | null {
  return env.dashboardPort;
}

export function gatewayTheme(): string {
  return env.theme();
}

/** The server wires the dashboard port, its router and the theme reader at listen time. */
export function configureGateways(patch: Partial<GatewayEnv>): void {
  Object.assign(env, patch);
}

const eq = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function bearerOf(req: IncomingMessage): string | null {
  const m = /^Bearer ([A-Za-z0-9_-]{16,256})$/.exec(String(req.headers.authorization ?? '').trim());
  return m ? m[1] : null;
}

function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of String(header ?? '').split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) { res.destroy(); return; }
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** `lang` is the language of the words passed in. */
function errorPage(res: ServerResponse, status: number, title: string, detail: string, lang: PageLang): void {
  if (res.headersSent) { res.destroy(); return; }
  const html = `<!doctype html><html lang="${lang}"><meta charset="utf-8"><title>${escapeHtml(title)}</title><body style="font:14px -apple-system,sans-serif;padding:32px;color:#666"><h1 style="font-size:18px">${escapeHtml(title)}</h1><pre style="white-space:pre-wrap">${escapeHtml(detail)}</pre></body>`;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff' });
  res.end(html);
}

/**
 * A held app (a team pull lands its data): a page gets the "Ekipten veri geliyor" screen, which
 * looks again every 3 s; an API call, a `/__dc/*` path or anything not asking for HTML gets 503
 * `{error: 'paused_for_sync'}`.
 */
export function pausedForSync(req: IncomingMessage, res: ServerResponse, path: string): void {
  if (!wantsPage(req, path)) { send(res, 503, { error: 'paused_for_sync', message: 'Team data is landing for this app. Try again in a moment.' }); return; }
  const w = GATEWAY_WORDS[pageLang(req)];
  statePage(req, res, { title: w.syncTitle, lines: [w.syncLine], refreshS: 3 });
}

/** A page navigation (not an API call, not a runner path): it gets a page, never a JSON body. */
export function wantsPage(req: IncomingMessage, path: string): boolean {
  const method = (req.method ?? 'GET').toUpperCase();
  return !path.startsWith('/__dc/') && (method === 'GET' || method === 'HEAD') && String(req.headers.accept ?? '').includes('text/html');
}

/**
 * The one page an App shows while it is not answering yet (apps-server-off): a held app, a backend
 * starting, a backend that could not start. Script-free (the gateway CSP); `refreshS` looks again by
 * itself, `retry` is a plain link that opens the app again (which starts it again). 503, never one
 * of the codes the phone's service worker turns into its "cannot open" page.
 */
export function statePage(req: IncomingMessage, res: ServerResponse, o: { title: string; lines: string[]; refreshS?: number; retry?: string; detail?: string | null }): void {
  if (res.headersSent) { res.destroy(); return; }
  const refresh = o.refreshS ? `<meta http-equiv="refresh" content="${o.refreshS}">` : '';
  const lang = pageLang(req);
  const html = `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh}<title>${escapeHtml(o.title)}</title>`
    + '<body style="font:15px -apple-system,system-ui,sans-serif;padding:32px 24px;color:#555;max-width:560px;margin:0 auto;line-height:1.45">'
    + `<h1 style="font-size:19px;color:#222;margin:0 0 10px">${escapeHtml(o.title)}</h1>`
    + o.lines.map((l) => `<p style="margin:0 0 10px">${escapeHtml(l)}</p>`).join('')
    + (o.detail ? `<pre style="white-space:pre-wrap;font:12px ui-monospace,monospace;background:rgba(0,0,0,.05);padding:10px 12px;border-radius:8px;color:#444">${escapeHtml(o.detail)}</pre>` : '')
    + (o.retry ? `<p style="margin:16px 0"><a href="${escapeHtml(o.retry)}" style="display:inline-block;padding:9px 16px;border-radius:10px;background:#5b4bd6;color:#fff;text-decoration:none;font-weight:600">${GATEWAY_WORDS[lang].retry}</a></p>` : '')
    + '</body>';
  res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...(o.refreshS ? { 'Retry-After': String(o.refreshS) } : {}), 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff' });
  res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : html);
}

/** How long a page navigation waits for a starting backend before it gets the "Açılıyor" page. */
export const OPEN_PAGE_WAIT_MS = 8_000;
/** A failed App is tried again on an open at most this often (an API poll never loops a broken start). */
export const ERROR_RETRY_GAP_MS = 5_000;

/** One plain line for why an App did not start, from its last error (owner's eyes only). */
export function whyNotStarted(lastError: string | null, lang: PageLang): string {
  const e = lastError ?? '';
  const w = GATEWAY_WORDS[lang];
  if (/dcGuard missing/.test(e)) return w.whyNoAnswer;
  if (/health/i.test(e)) return w.whyNotReady;
  if (/reachable from the network|bind it to 127\.0\.0\.1/.test(e)) return w.whyExposed;
  if (/not found|ENOENT|moved or deleted/i.test(e)) return w.whyMissing;
  if (/build/i.test(e)) return w.whyBuild;
  return w.whyOther;
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > limit) { resolve(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

export class AppGateway {
  readonly server: http.Server;
  port = 0;
  origin = '';
  /** Window sessions (cookie values). */
  private sessions = new Set<string>();
  private codes = new Map<string, { exp: number; path: string }>();
  readonly runnerTokens = new Set<string>();
  private snapshots = new Map<string, { sent: boolean; resolve: (r: SnapshotResult) => void }>();
  private sockets = new Set<Socket | Duplex>();
  private release: () => void = () => {};
  /** A path the next `/__dc/enter` lands on (an app link's nonce, plan W3). */
  pendingPath: string | null = null;

  constructor(readonly runtime: AppRuntime) {
    this.server = http.createServer({ maxHeaderSize: 64 * 1024 });
    this.server.on('connection', (s) => { this.sockets.add(s); s.once('close', () => this.sockets.delete(s)); });
    this.server.on('request', (req, res) => {
      Promise.resolve(this.handle(req, res)).catch((err) => {
        this.runtime.log.push(`[gateway] ${this.runtime.scrub((err as Error).message)}`);
        const lang = pageLang(req);
        errorPage(res, 500, GATEWAY_WORDS[lang].errorTitle, GATEWAY_WORDS[lang].errorLine, lang);
      });
    });
    this.server.on('upgrade', (req, sock, head) => {
      try { this.upgrade(req, sock, head); } catch { sock.destroy(); }
    });
  }

  /** Listen on the kept port (retrying EADDRINUSE for 7 s), else a temporary one. */
  async listen(): Promise<void> {
    const kept = this.runtime.rec.gwPort;
    const tryListen = (port: number) => new Promise<boolean>((resolve, reject) => {
      const onErr = (e: NodeJS.ErrnoException) => {
        this.server.off('listening', onOk);
        if (e.code === 'EADDRINUSE') resolve(false); else reject(e);
      };
      const onOk = () => { this.server.off('error', onErr); resolve(true); };
      this.server.once('error', onErr);
      this.server.once('listening', onOk);
      this.server.listen(port, '127.0.0.1');
    });
    let ok = false;
    if (kept) {
      const until = Date.now() + PORT_RETRY_MS;
      while (!ok && Date.now() < until) {
        ok = await tryListen(kept);
        if (!ok) await new Promise((r) => setTimeout(r, 300));
      }
      if (!ok) {
        this.runtime.portFallback = true;
        this.runtime.log.push(`[gateway] port ${kept} is taken: serving on a temporary port this time (the app's browser data may look empty)`);
      }
    }
    if (!ok) await tryListen(0);
    const a = this.server.address();
    this.port = a && typeof a === 'object' ? a.port : 0;
    this.origin = `http://127.0.0.1:${this.port}`;
    this.runtime.gwPort = this.port;
    this.release = claimOwnedPort(this.port);
    this.server.on('error', (e) => this.runtime.log.push(`[gateway] ${e.message}`));
    if (!kept) {
      try { updateApp(env.home, this.runtime.rec.projectRoot, this.runtime.rec.slug, { gwPort: this.port }); } catch { /* the next launch picks one again */ }
    }
  }

  async close(): Promise<void> {
    dropEmbedToken(this.port);
    this.release();
    for (const s of this.sockets) { try { s.destroy(); } catch { /* gone */ } }
    for (const [, w] of this.snapshots) w.resolve({ error: 'snapshot_failed' });
    this.snapshots.clear();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  /** A one-time `/__dc/enter` code (60 s). */
  mintEnterCode(): string {
    const code = randomBytes(32).toString('base64url');
    const now = Date.now();
    for (const [c, v] of this.codes) if (v.exp < now) this.codes.delete(c);
    this.codes.set(code, { exp: now + ENTER_TTL_MS, path: this.pendingPath ?? '/' });
    this.pendingPath = null;
    return code;
  }

  mintRunnerToken(): string {
    const t = randomBytes(32).toString('base64url');
    this.runnerTokens.add(t);
    if (this.runnerTokens.size > 64) this.runnerTokens.delete(this.runnerTokens.values().next().value as string);
    return t;
  }

  /** Queue a snapshot for the window's next heartbeat and wait for it (≤10 s). */
  requestSnapshot(): Promise<SnapshotResult> {
    const id = randomBytes(18).toString('base64url');
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.snapshots.delete(id); resolve({ error: 'snapshot_timeout' }); }, SNAPSHOT_WAIT_MS);
      this.snapshots.set(id, { sent: false, resolve: (r) => { clearTimeout(timer); this.snapshots.delete(id); resolve(r); } });
    });
  }

  private rightHost(req: IncomingMessage): boolean {
    return String(req.headers.host ?? '').toLowerCase() === `127.0.0.1:${this.port}`;
  }

  identify(req: IncomingMessage): Identity {
    const bearer = bearerOf(req);
    if (bearer) {
      if (eq(bearer, this.runtime.dcToken)) return { kind: 'backend' };
      for (const t of this.runnerTokens) if (eq(bearer, t)) return { kind: 'runner', token: t };
      return { kind: 'none' };
    }
    const c = cookieValue(req.headers.cookie, `dc_gw_${this.port}`);
    if (c) for (const s of this.sessions) if (eq(c, s)) return { kind: 'cookie' };
    return { kind: 'none' };
  }

  /** The Origin rule: cookie writes and upgrades need our exact origin; Bearer needs none. */
  originOk(req: IncomingMessage, ident: Identity, isWriteOrUpgrade: boolean): boolean {
    const origin = req.headers.origin;
    switch (ident.kind) {
      case 'backend':
      case 'runner':
        return origin === undefined;
      case 'cookie':
        return !isWriteOrUpgrade || origin === this.origin;
      case 'guest':
        return !isWriteOrUpgrade || origin === ident.origin;
      case 'none':
        return false;
      default: {
        const never: never = ident;
        return never;
      }
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.rightHost(req)) { send(res, 421, { error: 'misdirected' }); return; }
    if (carriesCloudflareHeaders(req)) { send(res, 403, { error: 'forbidden' }); return; }
    let url: URL;
    try { url = new URL(req.url ?? '/', this.origin); } catch { send(res, 400, { error: 'bad_url' }); return; }
    const path = url.pathname;
    const method = (req.method ?? 'GET').toUpperCase();

    if (path === '/__dc/enter') { this.enter(url, req, res); return; }

    const ident = this.identify(req);
    if (ident.kind === 'none') { send(res, 401, { error: 'unauthorized', message: 'Open this app from dreamcontext.' }); return; }
    const write = method !== 'GET' && method !== 'HEAD';
    if (!this.originOk(req, ident, write)) { send(res, 403, { error: 'bad_origin' }); return; }

    if (path.startsWith('/__dc/runner/')) {
      if (ident.kind !== 'runner') { send(res, 401, { error: 'unauthorized' }); return; }
      await this.runner(path, req, res, ident.token);
      return;
    }
    if (ident.kind === 'runner') { send(res, 401, { error: 'unauthorized' }); return; }
    // THE one gate of a team pull (app-veri-ortak K5): while this app's pull record exists, no
    // part of it opens: page, static public/, every /__dc/* path (data included), every request
    // for the backend. Read from disk on every request, never cached.
    if (this.runtime.pullHeld()) { req.resume(); pausedForSync(req, res, path); return; }
    // An incoming gateway secret is never trusted (only the gateway sets it).
    delete req.headers[GATEWAY_SECRET_HEADER];

    if (path === '/__dc/api' || path.startsWith('/__dc/api/')) { await this.api(req, res, ident, url); return; }
    if (path === '/__dc/theme') { send(res, 200, { theme: env.theme() }); return; }
    for (const [prefix, r] of extraRoutes) {
      if (path === prefix || path.startsWith(prefix + '/')) {
        if ((ident.kind === 'cookie' && !r.cookie) || (ident.kind === 'backend' && !r.bearer)) {
          send(res, 403, { error: 'backend_only', message: `${prefix} is not available to this caller.` });
          return;
        }
        await r.handler(this, req, res, ident, url);
        return;
      }
    }
    if (path.startsWith('/__dc/')) { send(res, 404, { error: 'not_found' }); return; }
    await this.toApp(req, res);
  }

  private enter(url: URL, req: IncomingMessage, res: ServerResponse): void {
    const code = url.searchParams.get('code') ?? '';
    const hit = this.codes.get(code);
    this.codes.delete(code);
    if (!hit || hit.exp < Date.now()) { const lang = pageLang(req); errorPage(res, 403, GATEWAY_WORDS[lang].usedTitle, GATEWAY_WORDS[lang].usedLine, lang); return; }
    const session = randomBytes(32).toString('base64url');
    this.sessions.add(session);
    if (this.sessions.size > 64) this.sessions.delete(this.sessions.values().next().value as string);
    res.writeHead(302, {
      Location: hit.path,
      'Set-Cookie': `dc_gw_${this.port}=${session}; HttpOnly; SameSite=Strict; Path=/`,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    res.end();
  }

  private async runner(path: string, req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    const rt = this.runtime;
    if (path === '/__dc/runner/heartbeat') {
      const lapsed = rt.liveWindows() === 0;
      rt.heartbeat(token);
      if (!rt.rec.stoppedByOwner && (rt.state === 'stopped' || (lapsed && rt.state !== 'running' && rt.state !== 'updating' && rt.state !== 'starting'))) {
        void rt.ensureRunning();
      }
      // A team pull holds the app (app-veri-ortak K7): the window is not "stopped" (no Start
      // button to press); it waits, and its page shows "Ekipten veri geliyor" until the pull is done.
      const syncing = !rt.rec.stoppedByOwner && rt.pullHeld();
      const out: Record<string, unknown> = {
        rev: rt.rev,
        lastError: syncing ? null : rt.lastError ? rt.scrub(rt.lastError) : null,
        theme: env.theme(),
        state: rt.rec.stoppedByOwner ? 'stopped' : syncing ? 'starting' : rt.state,
        ...(syncing ? { paused: 'sync' } : {}),
        // The window's Paylaş button turns into "Canlı link açık" while this app's link is open.
        live: liveShare(appShareKey(rt.hash))?.state === 'open',
      };
      for (const [id, w] of this.snapshots) {
        if (!w.sent) { w.sent = true; out.command = { id, type: 'snapshot' }; break; }
      }
      send(res, 200, out);
      return;
    }
    // The window's own Paylaş button (app-icinden-paylas): a one-time link that opens this app's
    // live-link form in the main window. Runner token only, so the app's page never gets one.
    if (path === '/__dc/runner/share') {
      if ((req.method ?? 'GET').toUpperCase() !== 'POST') { send(res, 405, { error: 'method' }); return; }
      let link: string;
      try { link = buildAppLink({ kind: 'app', vault: rt.rec.vault, slug: rt.rec.slug, nonce: issueShareNonce(rt.hash) }); } catch { send(res, 409, { error: 'no_link' }); return; }
      send(res, 200, { link });
      return;
    }
    if (path === '/__dc/runner/stop') {
      rt.dropWindow(token);
      send(res, 200, { ok: true });
      return;
    }
    if (path === '/__dc/runner/start') {
      try {
        const next = updateApp(env.home, rt.rec.projectRoot, rt.rec.slug, { stoppedByOwner: false });
        if (next) rt.setRecord(next);
      } catch {
        // Registry busy: the flag stays, so nothing starts (a start would be stopped again by the sweep).
        send(res, 503, { error: 'registry_busy', message: 'Try again in a moment.' });
        return;
      }
      rt.heartbeat(token);
      void rt.ensureRunning();
      send(res, 200, { ok: true });
      return;
    }
    const m = /^\/__dc\/runner\/snapshot\/([A-Za-z0-9_-]{16,64})$/.exec(path);
    if (m) {
      const w = this.snapshots.get(m[1]);
      if (!w || !w.sent) { req.resume(); send(res, 404, { error: 'unknown_snapshot' }); return; }
      const body = await readBody(req, SHOT_MAX_BYTES);
      if (!body) { w.resolve({ error: 'snapshot_failed' }); send(res, 413, { error: 'too_large' }); return; }
      if (String(req.headers['content-type'] ?? '').startsWith('image/png')) {
        try {
          const file = writeShot(env.home, rt.hash, m[1], body);
          w.resolve({ id: m[1], file });
        } catch (e) {
          w.resolve({ error: 'snapshot_failed' });
          rt.log.push(`[gateway] snapshot: ${(e as Error).message}`);
        }
      } else {
        let code: 'window_hidden' | 'snapshot_failed' = 'snapshot_failed';
        try {
          const e = (JSON.parse(body.toString('utf-8')) as { error?: unknown }).error;
          if (e === 'window_hidden' || e === 'snapshot_failed') code = e;
        } catch { /* default */ }
        w.resolve({ error: code });
      }
      send(res, 200, { ok: true });
      return;
    }
    send(res, 404, { error: 'not_found' });
  }

  private async api(req: IncomingMessage, res: ServerResponse, ident: Identity, url: URL): Promise<void> {
    if (!env.dashboardPort || !env.router) { send(res, 503, { error: 'not_ready' }); return; }
    const method = (req.method ?? 'GET').toUpperCase();
    const apiPath = url.pathname.slice('/__dc'.length) || '/';
    if (!apiPath.startsWith('/api/')) { send(res, 404, { error: 'not_found' }); return; }
    if (deniedForEveryone(apiPath)) { req.resume(); send(res, 403, { error: 'forbidden', message: 'Apps cannot speak for the owner or drive other apps.' }); return; }
    let body: Buffer | null = null;
    let pageKey: string | null = null;
    const write = method !== 'GET' && method !== 'HEAD';
    switch (ident.kind) {
      case 'cookie': {
        const d = pageRouteDecision(env.router, method, apiPath);
        if (!d.ok) { req.resume(); send(res, d.status, { error: d.error, message: d.message }); return; }
        pageKey = d.key;
        if (write) {
          const raw = await readBody(req, MAX_BODY);
          if (!raw) { send(res, 413, { error: 'too_large' }); return; }
          const nb = narrowPageBody(d.key, raw.toString('utf-8'));
          if (!nb.ok) { send(res, nb.status, { error: nb.error, message: nb.message }); return; }
          body = Buffer.from(nb.body ?? '', 'utf-8');
        }
        break;
      }
      case 'backend': {
        let m: { method: string; path: string } | null;
        try { m = env.router.match(method, apiPath); } catch { req.resume(); send(res, 400, { error: 'bad_path' }); return; }
        // C10: while this app has a live link (and its AI switch is off), the backend's dashboard
        // writes narrow to the closed allow-list, matched BEFORE the body is read. At Yalnız
        // görüntüleme the AI switch never counts and the list is empty: the backend may write
        // nothing (a guest's GET can reach a backend handler that writes) (app-link-metin).
        const live = write ? liveShare(appShareKey(this.runtime.hash)) : null;
        if (live && !aiLifted(live)) {
          const key = m ? `${m.method} ${m.path}` : null;
          if (live.access !== 'edit' || !key || !SHARED_BACKEND_WRITES.has(key)) { req.resume(); send(res, 409, SHARED_LIVE); return; }
          const raw = await readBody(req, MAX_BODY);
          if (!raw) { send(res, 413, { error: 'too_large' }); return; }
          const nb = narrowPageBody(key, raw.toString('utf-8'));
          if (!nb.ok) { send(res, nb.status, { error: nb.error, message: nb.message }); return; }
          body = Buffer.from(nb.body ?? '', 'utf-8');
        } else if (write) {
          body = await readBody(req, 8 * MAX_BODY);
          if (!body) { send(res, 413, { error: 'too_large' }); return; }
        }
        break;
      }
      case 'guest':
      case 'runner':
      case 'none':
        req.resume();
        send(res, 403, { error: 'forbidden' });
        return;
      default: {
        const never: never = ident;
        return never;
      }
    }
    // Origin is ALWAYS dropped (never rewritten to the dashboard's): the owner-only gates
    // (`fromOwnerPage`) need a string Origin and stay shut for an app.
    const headers: Record<string, string> = {
      host: `127.0.0.1:${env.dashboardPort}`,
      'x-dreamcontext-vault': this.runtime.rec.vault,
      'x-dc-app': this.runtime.rec.slug,
      accept: 'application/json',
    };
    if (req.headers['content-type']) headers['content-type'] = String(req.headers['content-type']);
    if (body) headers['content-length'] = String(body.length);
    const search = url.search;
    await new Promise<void>((resolve) => {
      const up = http.request({ host: '127.0.0.1', port: env.dashboardPort!, method, path: apiPath + search, headers, agent: false }, (ur) => {
        const chunks: Buffer[] = [];
        ur.on('data', (c: Buffer) => chunks.push(c));
        ur.on('end', () => {
          let text = Buffer.concat(chunks).toString('utf-8');
          if (pageKey) {
            try { text = JSON.stringify(narrowPageResponse(pageKey, JSON.parse(text))); } catch { /* not JSON: as is */ }
          }
          res.writeHead(ur.statusCode ?? 502, { 'Content-Type': String(ur.headers['content-type'] ?? 'application/json'), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          res.end(text);
          resolve();
        });
        ur.on('error', () => { res.destroy(); resolve(); });
      });
      up.on('error', () => { send(res, 502, { error: 'dashboard_unreachable' }); resolve(); });
      if (body) up.end(body); else up.end();
    });
  }

  private backendPrefix(): string {
    return `dcapp${this.runtime.hash}.`;
  }

  /** The owner stopped the app: a guest reads "Durduruldu" (C9: `stoppedByOwner` wins over the lease). */
  private stoppedPage(req: IncomingMessage, res: ServerResponse): void {
    const lang = pageLang(req);
    errorPage(res, 503, GATEWAY_WORDS[lang].stoppedTitle, GATEWAY_WORDS[lang].stoppedLine, lang);
  }

  private lastErrorRetry = 0;

  /** A failed App may be started again by this open (not more than once per {@link ERROR_RETRY_GAP_MS}). */
  private mayRetry(): boolean {
    if (this.runtime.state !== 'error' || this.runtime.rec.stoppedByOwner) return false;
    const now = Date.now();
    if (now - this.lastErrorRetry < ERROR_RETRY_GAP_MS) return false;
    this.lastErrorRetry = now;
    return true;
  }

  /**
   * The backend is not answering (yet): a page reads "Açılıyor" and looks again while it starts, or
   * "Açılamadı" with one plain reason (the owner's eyes only), what to do and a retry; an API call
   * gets 503 JSON the app's own code can read.
   */
  private notUp(req: IncomingMessage, res: ServerResponse, page: boolean, guest: GuestContext | null): void {
    const rt = this.runtime;
    const starting = rt.state === 'starting' || rt.state === 'updating' || rt.state === 'stopped';
    if (!page) {
      send(res, 503, starting ? { error: 'starting', message: 'The app is starting. Try again in a moment.' } : { error: 'backend_down', message: 'The app could not start.' });
      return;
    }
    const name = rt.status().name || rt.rec.slug;
    const lang = pageLang(req);
    const w = GATEWAY_WORDS[lang];
    if (starting) {
      statePage(req, res, { title: w.startingTitle(name), lines: [w.startingLine], refreshS: 2 });
      return;
    }
    const seesWhy = !guest || guest.owner === true;
    const raw = rt.lastError ? rt.scrub(rt.lastError).split('\n')[0].slice(0, 240) : null;
    statePage(req, res, {
      title: w.failedTitle(name),
      lines: seesWhy ? [whyNotStarted(rt.lastError, lang), w.ownerHint(name)] : [w.guestLine],
      detail: seesWhy ? raw : null,
      retry: /^\/(?![\/\\])/.test(req.url ?? '') ? req.url! : '/',
    });
  }

  /**
   * To the app (its backend, else `public/`). `guest` = a live-link visitor (C6): its share's
   * origin, cookie prefix and filtered headers, redirects back to the share origin, its upstream
   * sockets tracked in the share so a close cuts them, and no error detail.
   */
  private async toApp(req: IncomingMessage, res: ServerResponse, guest: GuestContext | null = null): Promise<void> {
    const rt = this.runtime;
    if (guest && rt.rec.stoppedByOwner) { req.resume(); this.stoppedPage(req, res); return; }
    if (!rt.manifest?.backend && rt.state !== 'stopped') { this.serveStatic(req, res, guest); return; }
    const openPath = (req.url ?? '/').split('?')[0];
    const page = wantsPage(req, openPath);
    if (rt.rec.stoppedByOwner && (rt.state === 'starting' || rt.state === 'stopped')) {
      req.resume();
      if (guest) this.stoppedPage(req, res); else errorPage(res, 503, GATEWAY_WORDS[pageLang(req)].stoppedTitle, GATEWAY_WORDS[pageLang(req)].ownerStoppedLine, pageLang(req));
      return;
    }
    // An open starts what is not running (apps-server-off): a backend the idle sweep stopped, and a
    // failed one too (an open is the owner's retry; at most once per ERROR_RETRY_GAP_MS, so an API
    // poll never loops a broken start). A page waits a moment, then reads "Açılıyor" and looks again.
    if (!rt.backend && (rt.state === 'starting' || rt.state === 'stopped' || this.mayRetry())) {
      const up = rt.ensureRunning();
      if (page) await Promise.race([up, new Promise((r) => setTimeout(r, OPEN_PAGE_WAIT_MS))]);
      else await up;
    }
    if (!rt.manifest?.backend && rt.state !== 'starting') { this.serveStatic(req, res, guest); return; }
    const b = rt.backend;
    if (!b) {
      this.runtime.log.push('[gateway] request while the backend is down');
      req.resume();
      this.notUp(req, res, page, guest);
      return;
    }
    const origin = guest?.origin ?? this.origin;
    const prefix = guest ? guest.cookiePrefix : this.backendPrefix();
    let headers: Record<string, string | string[]>;
    if (guest) {
      headers = guestUpstreamHeaders(req.headers, { origin, cookiePrefix: prefix }, b.port, rt.gatewaySecret);
      // The page comes plain so the manifest link can go in; the phone still gets it gzipped below.
      if (guest.manifestHref && navigatesHere(req)) {
        headers['accept-encoding'] = 'identity';
        askForWholePage((req.url ?? '/').split('?')[0], headers);
      }
    } else {
      headers = upstreamHeaders(req.headers, this.origin, '127.0.0.1', b.port, { identity: false, prefix });
      delete headers.authorization;
      headers[GATEWAY_SECRET_HEADER] = rt.gatewaySecret;
    }
    const reqPath = (req.url ?? '/').split('?')[0];
    const up = http.request({ host: '127.0.0.1', port: b.port, method: req.method, path: req.url, headers, agent: false }, (ur) => {
      const out: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(ur.headers)) {
        if (v === undefined || HOP.has(k)) continue;
        if (k === 'location' && typeof v === 'string') {
          let loc = rewriteLocation(v, origin, b.port);
          // A guest never learns the gateway's own loopback address either.
          if (guest) loc = rewriteLocation(loc, origin, this.port);
          out[k] = loc;
          continue;
        }
        if (k === 'set-cookie') { out[k] = (Array.isArray(v) ? v : [v]).map((l) => rewriteSetCookie(l, reqPath, prefix).line); continue; }
        out[k] = v;
      }
      const link = installLink(req, guest, ur.statusCode ?? 502, out);
      const body = link ? ur.pipe(link) : ur;
      // Over a tunnel a text answer goes gzipped (tunnel-gzip.ts), unless the backend encoded it.
      const z = req.method === 'HEAD' ? null : gzipStream(req, ur.statusCode ?? 502, out);
      if (z) {
        res.writeHead(ur.statusCode ?? 502, ur.statusMessage, z.headers);
        z.gz.on('error', () => res.destroy());
        body.pipe(z.gz).pipe(res);
      } else {
        res.writeHead(ur.statusCode ?? 502, ur.statusMessage, out);
        body.pipe(res);
      }
      res.on('close', () => { if (!res.writableFinished) ur.destroy(); });
    });
    if (guest) up.once('socket', (s) => track([this.sockets, guest.upstream], s));
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    up.on('error', () => errorPage(res, 502, GATEWAY_WORDS[pageLang(req)].backendTitle, guest ? '' : rt.lastError ? rt.scrub(rt.lastError) : '', pageLang(req)));
    req.pipe(up);
  }

  /**
   * A live-link guest's request (C6), handed in by the share listener with a live session already
   * checked. The identity is fixed here, never read from a header; every gateway path it reaches
   * passes the closed guest table; it never goes through {@link handle}.
   */
  async serveGuest(req: IncomingMessage, res: ServerResponse, guest: Share | GuestContext): Promise<void> {
    const share = contextOf(guest);
    if (!share) { req.resume(); send(res, 503, { error: 'not_ready' }); return; }
    const ident: Identity = { kind: 'guest', shareId: share.id, origin: share.origin };
    let url: URL;
    try { url = new URL(req.url ?? '/', share.origin); } catch { req.resume(); send(res, 400, { error: 'bad_url' }); return; }
    const path = url.pathname;
    // D19 Z5: door dispatch comes first; the gateway never serves a door path.
    if (isDoorPath(path)) { req.resume(); send(res, 404, { error: 'not_found' }); return; }
    const method = (req.method ?? 'GET').toUpperCase();
    const write = !GUEST_METHODS.has(method);
    if (write && share.access === 'view') { viewOnly(req, res); return; }
    if (!this.originOk(req, ident, write)) { req.resume(); send(res, 403, { error: 'bad_origin' }); return; }
    if (this.runtime.pullHeld()) { req.resume(); pausedForSync(req, res, path); return; }
    delete req.headers[GATEWAY_SECRET_HEADER];
    const d = guestRoute(path);
    switch (d.kind) {
      case 'deny':
        req.resume();
        send(res, 403, { error: 'guest_unavailable', message: 'This part of the app is not available over a live link.' });
        return;
      case 'theme':
        req.resume();
        send(res, 200, { theme: env.theme() });
        return;
      case 'gateway': {
        const r = extraRoutes.get(d.prefix);
        if (!r) { req.resume(); send(res, 403, { error: 'guest_unavailable' }); return; }
        await r.handler(this, req, res, ident, url);
        return;
      }
      case 'app':
        await this.toApp(req, res, share);
        return;
      default: {
        const never: never = d;
        return never;
      }
    }
  }

  /** A guest's WebSocket upgrade (the listener checked the session and the share's Origin). */
  upgradeGuest(req: IncomingMessage, sock: Duplex, head: Buffer, guest: Share | GuestContext): void {
    const deny = (code: number, text: string) => { try { sock.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); } catch { /* gone */ } sock.destroy(); };
    sock.on('error', () => { /* the guest went away */ });
    const share = contextOf(guest);
    if (!share) { deny(503, 'Service Unavailable'); return; }
    if (!share.live()) { deny(403, 'Forbidden'); return; }
    const ident: Identity = { kind: 'guest', shareId: share.id, origin: share.origin };
    if (!this.originOk(req, ident, true)) { deny(403, 'Forbidden'); return; }
    if ((req.url ?? '').startsWith('/__dc') || isDoorPath((req.url ?? '').split('?')[0])) { deny(404, 'Not Found'); return; }
    // View only: a WebSocket and nothing else (its guest -> backend frames are filtered below).
    const viewOnlyLink = share.access === 'view';
    if (viewOnlyLink && ((req.method ?? 'GET').toUpperCase() !== 'GET' || String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket')) { deny(400, 'Bad Request'); return; }
    if (this.runtime.pullHeld() || this.runtime.rec.stoppedByOwner) { deny(503, 'Service Unavailable'); return; }
    delete req.headers[GATEWAY_SECRET_HEADER];
    this.withBackend(sock, deny, (b) => {
      const headers = guestUpstreamHeaders(req.headers, { origin: share.origin, cookiePrefix: share.cookiePrefix }, b.port, this.runtime.gatewaySecret);
      this.pipeUpgrade(req, sock, head, b.port, headers, [this.sockets, share.upstream], deny, viewOnlyLink ? guestFrameFilter() : null);
    });
  }

  /**
   * A WebSocket reaching an App whose backend the idle sweep stopped starts it (apps-server-off),
   * like a page does, instead of a dead 503 the app reads as "server off". An owner Stop and a
   * failed start still refuse (a page open is the retry for those).
   */
  private withBackend(sock: Duplex, deny: (code: number, text: string) => void, go: (b: NonNullable<AppRuntime['backend']>) => void): void {
    const rt = this.runtime;
    const b = rt.backend;
    if (b) { go(b); return; }
    if (rt.rec.stoppedByOwner || rt.state === 'error') { deny(503, 'Service Unavailable'); return; }
    sock.pause();
    void rt.ensureRunning().then(() => {
      const nb = rt.backend;
      if (sock.destroyed) return;
      if (!nb) { deny(503, 'Service Unavailable'); return; }
      sock.resume();
      go(nb);
    });
  }

  /**
   * Open the upstream socket of an upgrade and pipe both ways; every set in `sets` can cut it.
   * `inbound` (a guest's) sits between the caller and the backend; it erroring cuts both sides.
   */
  private pipeUpgrade(req: IncomingMessage, sock: Duplex, head: Buffer, port: number, headers: Record<string, string | string[]>, sets: ReadonlyArray<Set<Socket | Duplex>>, deny: (code: number, text: string) => void, inbound: Transform | null = null): void {
    headers.connection = 'Upgrade';
    headers.upgrade = String(req.headers.upgrade ?? 'websocket');
    const lines = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1`];
    for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${one}`);
    this.sockets.add(sock);
    sock.once('close', () => this.sockets.delete(sock));
    const u = connect({ host: '127.0.0.1', port });
    track(sets, u);
    if (inbound) inbound.on('error', () => { sock.destroy(); u.destroy(); });
    u.once('connect', () => {
      u.once('close', () => sock.destroy());
      u.write(`${lines.join('\r\n')}\r\n\r\n`);
      u.pipe(sock);
      if (inbound) {
        if (head.length) inbound.write(head);
        sock.pipe(inbound).pipe(u);
      } else {
        if (head.length) u.write(head);
        sock.pipe(u);
      }
    });
    u.on('error', () => deny(502, 'Bad Gateway'));
    sock.once('close', () => u.destroy());
  }

  private serveStatic(req: IncomingMessage, res: ServerResponse, guest: GuestContext | null = null): void {
    const pub = join(this.runtime.rec.root, 'public');
    let rel: string;
    try { rel = decodeURIComponent((req.url ?? '/').split('?')[0]); } catch { errorPage(res, 400, GATEWAY_WORDS[pageLang(req)].badPathTitle, '', pageLang(req)); return; }
    if (rel.endsWith('/')) rel += 'index.html';
    const target = safeChildPath(pub, rel.replace(/^\/+/, ''));
    const notFound = () => errorPage(res, 404, GATEWAY_WORDS[pageLang(req)].notFoundTitle, rel, pageLang(req));
    if (!target) { notFound(); return; }
    try {
      const realPub = realPath(pub);
      if (lstatSync(target).isSymbolicLink()) { notFound(); return; }
      const real = realPath(target);
      const r = relative(realPub, real);
      if (!r || r.startsWith('..') || r.split(sep).some((s) => s.startsWith('.'))) { notFound(); return; }
      const st = statSync(real);
      if (!st.isFile()) { notFound(); return; }
      const headers: Record<string, string | number> = { 'Content-Type': MIME[extname(real).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
      const link = installLink(req, guest, 200, headers);
      const file = createReadStream(real);
      const body = link ? file.pipe(link) : file;
      // Over a tunnel a text file goes gzipped (tunnel-gzip.ts).
      const z = gzipStream(req, 200, headers);
      if (z) {
        res.writeHead(200, z.headers);
        z.gz.on('error', () => res.destroy());
        body.pipe(z.gz).pipe(res);
      } else {
        res.writeHead(200, headers);
        body.pipe(res);
      }
    } catch {
      notFound();
    }
  }

  private upgrade(req: IncomingMessage, sock: Duplex, head: Buffer): void {
    const deny = (code: number, text: string) => { sock.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); sock.destroy(); };
    sock.on('error', () => { /* the window went away */ });
    if (!this.rightHost(req)) { deny(421, 'Misdirected Request'); return; }
    if (carriesCloudflareHeaders(req)) { deny(403, 'Forbidden'); return; }
    const ident = this.identify(req);
    if (ident.kind === 'none' || ident.kind === 'runner') { deny(401, 'Unauthorized'); return; }
    if (!this.originOk(req, ident, true)) { deny(403, 'Forbidden'); return; }
    if ((req.url ?? '').startsWith('/__dc')) { deny(404, 'Not Found'); return; }
    if (this.runtime.pullHeld()) { deny(503, 'Service Unavailable'); return; }
    delete req.headers[GATEWAY_SECRET_HEADER];
    this.withBackend(sock, deny, (b) => {
      const headers = upstreamHeaders(req.headers, this.origin, '127.0.0.1', b.port, { identity: false, prefix: this.backendPrefix() });
      delete headers.authorization;
      headers[GATEWAY_SECRET_HEADER] = this.runtime.gatewaySecret;
      this.pipeUpgrade(req, sock, head, b.port, headers, [this.sockets], deny);
    });
  }
}

export type SnapshotResult = { id: string; file: string } | { error: 'window_hidden' | 'snapshot_failed' | 'snapshot_timeout' };

const gateways = new Map<string, Promise<AppGateway>>();

/** The app's gateway, started on first use (shared by concurrent launches). */
export function gatewayFor(runtime: AppRuntime): Promise<AppGateway> {
  let g = gateways.get(runtime.hash);
  if (!g) {
    const gw = new AppGateway(runtime);
    g = gw.listen().then(() => gw);
    gateways.set(runtime.hash, g);
    g.catch(() => gateways.delete(runtime.hash));
  }
  return g;
}

export async function existingGateway(hash: string): Promise<AppGateway | null> {
  const g = gateways.get(hash);
  return g ? g.catch(() => null) : null;
}

export async function closeGateway(hash: string): Promise<void> {
  // Every live link of the app closes first (C5 `removed`): no guest request may reach a
  // gateway that is going away. The removal routes already did this as their first line.
  void closeSharesFor(appShareKey(hash), 'removed');
  const g = gateways.get(hash);
  gateways.delete(hash);
  if (g) { try { await (await g).close(); } catch { /* never listened */ } }
}

export async function closeAllGateways(): Promise<void> {
  const all = [...gateways.keys()];
  await Promise.all(all.map((h) => closeGateway(h)));
}

/** Windows heartbeating across every app (GET /api/apps/running; "Durduruldu" windows count). */
export async function runningWindowCount(): Promise<number> {
  let n = 0;
  for (const g of gateways.values()) {
    try { n += (await g).runtime.liveWindows(); } catch { /* never listened */ }
  }
  return n;
}

// Re-export for routes/tests.
export { ownCookies };
