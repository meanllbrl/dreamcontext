/**
 * The door of an App's fixed host (app-sabit-pwa plan C6, D8, D16, D19 Z2/Z3): every route under
 * `/k/` and `/__share/` on `<slug>-<key>.dreamcontext.app` except the probe (the listener answers
 * it). The listener has already passed G-RES, G-HOST, G-REQ and Z1 (door documents only as
 * navigations) and hands in the App's record and the request's session state, read per request.
 *
 * Door documents: `/k/*`, `/__share/login`, `/__share/install`, `/__share/open-once`,
 * `/__share/off`, `/__share/closed`, `/__share/busy`. Each sends COOP `same-origin`, a CSP with
 * `default-src 'none'; frame-ancestors 'none'; form-action 'self'` plus the hash of the ONE inline
 * script ({@link DOOR_SCRIPT}), `Referrer-Policy: strict-origin` (also in its meta tag), `no-store`.
 * Every door `303` sends `Referrer-Policy: no-referrer`.
 *
 * Z3: a door page keeps its token or ticket in its URL while it shows (so the browser's "open in
 * Safari/Chrome" and Add to Home Screen carry it) and strips it at every in-page exit: the
 * script's `strip()` runs only right before a form submit, an auto-submit or `location.replace`,
 * never on load. A token's URL only ever answers the password page or a `303`.
 *
 * Tickets are minted in exactly three places (D19): (a) the bounce after a new guest session,
 * (b) the bounce of `/k/<token>` with a valid guest session on a mobile User-Agent, (c) the `303`
 * of `POST /__share/install` that consumed an owner-open ticket. No GET consumes a ticket.
 * Tokens, tickets and passwords are never logged.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closedBody, DOOR_PAGE_STYLE, DOOR_WORDS, escapeHtml } from '../../lib/shares/edge/contract.js';
import { clientIp, cookieOf, limiterKey, LoginLimiter, LOGIN_PER_MINUTE, MINT_PER_IP_MINUTE, MINT_PER_SHARE_MINUTE, SHARE_LOGIN_PER_MINUTE, TICKET_CAP } from './door.js';
import {
  AppHostStoreError, checkShareVerifier, deviceLabel, GUEST_SESSION_TTL_MS,
  type AppHostRecord, type AppHostSession, type AppHostStore,
} from './app-hosts.js';
import { pageLang, type PageLang } from '../apps/widget-install-page.js';
import { opaqueIcon } from '../../lib/apps/png.js';

export const SESSION_COOKIE = '__Host-dcs';
/** The App's web manifest on its fixed host: the install page links it, and so does every page of the App itself. */
export const MANIFEST_PATH = '/__share/manifest.webmanifest';
export const PASSWORD_TICKET_COOKIE = '__Host-dct';
export const PASSWORD_TICKET_TTL_MS = 5 * 60_000;
const FORM_BODY_MAX = 4096;
const ICON_SIZES = new Set([180, 192, 512]);
/**
 * The host-root icons iOS asks for when the page it adds has no `apple-touch-icon` tag: an App's
 * own pages rarely carry one, so without these the home screen gets iOS's letter. iOS tries the
 * sized names first (measured on iOS 26: `-120x120-precomposed`, `-120x120`, then the plain one).
 */
const ROOT_TOUCH_ICON_RE = /^\/apple-touch-icon(?:-\d{2,3}x\d{2,3})?(?:-precomposed)?\.png$/;
export function isRootTouchIcon(path: string): boolean {
  return ROOT_TOUCH_ICON_RE.test(path);
}
const SIPS_TIMEOUT_MS = 10_000;
const ICON_CACHE_MAX = 96;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

/** C5: what a session cookie means right now (read per request, never cached at mint). */
export type SessionState = 'valid' | 'paused' | 'unknown';

/** The request as the listener hands it to the door. */
export interface DoorContext {
  key: string;
  appHash: string;
  /** This App's host (`<slug>-<key>.dreamcontext.app`) and origin (`https://<host>`). */
  host: string;
  origin: string;
  /** The App's record as stored now. */
  record: AppHostRecord;
  /** The session the request carries (null: none, or not in the store). */
  session: AppHostSession | null;
  state: SessionState;
}

export interface AppDoorDeps {
  store: AppHostStore;
  now: () => number;
  /** The App's name (manifest, install page), or null once it was removed. */
  appName: (appHash: string) => string | null;
  /** The App's icon file through `appIconSource` (owner logo, else its manifest icon; PNG/JPG/ICNS, confined), or null. */
  logoPath: (appHash: string) => string | null;
  /** The dreamcontext icon (PNG bytes), or null when it cannot be read. */
  defaultIcon: () => Buffer | null;
  /** A PNG of `size`x`size` from `src` (default: `sips` through `execFile`). */
  resize?: (src: string, size: number) => Promise<Buffer>;
  /** A hands-free device that is known, kept and unexpired. */
  deviceKept: (deviceId: string) => boolean;
  log: (line: string) => void;
}

// ─── the one inline script of the door pages ────────────────────────────────

/**
 * Every door page's only script. `strip()` (the Z3 history strip) runs only inside an exit: a form
 * submit, the auto-submit of branches 1 and 2, `location.replace('/')`, and leaving the page any other
 * way (beforeunload, pagehide); nothing strips on load, and a back/forward-cache restore puts it back.
 * It registers `/__share/sw.js` on the install pages and waits for it before a standalone launch
 * posts its ticket.
 */
export const DOOR_SCRIPT = [
  '(function(){',
  "var b=document.body,mode=b.getAttribute('data-mode')||'',to=b.getAttribute('data-strip')||'';",
  "var nav=window.navigator,mm=window.matchMedia;",
  "var ios=/iPhone|iPad|iPod/.test(nav.userAgent||'')||(nav.platform==='MacIntel'&&nav.maxTouchPoints>1);",
  "var standalone=nav.standalone===true||!!(mm&&mm('(display-mode: standalone)').matches);",
  "function strip(){if(to){try{history.replaceState(null,'',to);}catch(e){}}}",
  // Leaving by the address bar, a bookmark or Back is an exit too: beforeunload runs before Chromium
  // hands the next page its history, pagehide covers WebKit (measured in both). A page restored from
  // the back/forward cache shows again, so it gets its URL back for the hand-off.
  "var orig=location.pathname+location.search;",
  "window.addEventListener('beforeunload',strip);window.addEventListener('pagehide',strip);",
  "window.addEventListener('pageshow',function(e){if(e&&e.persisted&&to){try{history.replaceState(null,'',orig);}catch(x){}}});",
  "function mark(f){var s=f.querySelector('input[name=s]');if(s){s.value=standalone?'1':'0';}}",
  "var forms=document.querySelectorAll('form');",
  "for(var i=0;i<forms.length;i++){(function(f){f.addEventListener('submit',function(){mark(f);strip();});})(forms[i]);}",
  "if(ios&&!standalone){var h=document.querySelectorAll('[data-ios]');for(var j=0;j<h.length;j++){h[j].hidden=false;}}",
  "var add=document.getElementById('add');",
  "window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();if(add){add.hidden=false;add.addEventListener('click',function(){e.prompt();});}});",
  "function post(){var f=document.querySelector('form[data-auto]');if(!f){return;}mark(f);strip();f.submit();}",
  "function use(){strip();location.replace('/');}",
  "function worker(){var sw=nav.serviceWorker;if(!sw){return Promise.resolve();}return sw.register('/__share/sw.js',{scope:'/'}).then(function(){return sw.ready;});}",
  "if(mode==='auto'){post();}",
  "if(mode==='install-post'){var w=worker();if(standalone){w.then(post,post);}}",
  "if(mode==='install-session'){worker();var u=document.getElementById('use');if(u){u.addEventListener('click',use);}if(standalone){use();}}",
  '})();',
].join('');

const SCRIPT_HASH = `'sha256-${createHash('sha256').update(DOOR_SCRIPT, 'utf8').digest('base64')}'`;
const BASE_CSP = "default-src 'none'; frame-ancestors 'none'; form-action 'self'; style-src 'unsafe-inline'";
const INSTALL_CSP = "; manifest-src 'self'; img-src 'self'; worker-src 'self'";
const EXTRA_STYLE = '.lead{font-weight:600;color:var(--text);background:var(--bg2);border:1px solid var(--border);border-radius:9px;padding:10px 12px}'
  + '.icon{width:72px;height:72px;border-radius:16px;display:block;margin-top:12px}.btn2{background:var(--bg2);color:var(--text);border:1px solid var(--border)}'
  + '.warn{font-size:12px;color:var(--text2);margin-top:18px}a{color:var(--accent)}';

/** The CSP of a door document (Z2). */
export function doorCsp(opts: { script: boolean; install?: boolean }): string {
  return BASE_CSP + (opts.script ? `; script-src ${SCRIPT_HASH}` : '') + (opts.install ? INSTALL_CSP : '');
}

function docHeaders(length: number, opts: { script: boolean; install?: boolean; cookies?: string[] }): Record<string, string | string[]> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': String(length),
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'strict-origin',
    'Content-Security-Policy': doorCsp(opts),
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...(opts.cookies?.length ? { 'Set-Cookie': opts.cookies } : {}),
  };
}

interface ShellOpts { mode?: string; strip?: string; head?: string; script?: boolean }

function shell(lang: PageLang, title: string, body: string, o: ShellOpts = {}): string {
  return `<!doctype html><html lang="${lang}"><head>`
    + '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + `<meta name="referrer" content="strict-origin">${o.head ?? ''}<title>${escapeHtml(title)}</title><style>${DOOR_PAGE_STYLE}${EXTRA_STYLE}</style></head>`
    + `<body${o.mode ? ` data-mode="${escapeHtml(o.mode)}"` : ''}${o.strip ? ` data-strip="${escapeHtml(o.strip)}"` : ''}><main>${body}</main>`
    + `<footer>dreamcontext</footer>${o.script ? `<script>${DOOR_SCRIPT}</script>` : ''}</body></html>`;
}

function sendDoc(req: IncomingMessage, res: ServerResponse, status: number, html: string, opts: { script: boolean; install?: boolean; cookies?: string[]; extra?: Record<string, string> }): void {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { ...docHeaders(Buffer.byteLength(html), opts), ...(opts.extra ?? {}) });
  res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : html);
}

/** A door `303` (Z2: `no-referrer`, so the next document never gets a door URL as its referrer). */
function see(res: ServerResponse, location: string, cookies: string[] = []): void {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(303, {
    Location: location, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'Content-Length': '0',
    ...(cookies.length ? { 'Set-Cookie': cookies } : {}),
  });
  res.end();
}

// ─── the token-free pages ───────────────────────────────────────────────────

export const APP_DOOR_WORDS = {
  en: {
    offTitle: 'This app cannot be opened right now',
    offLine: 'The app is off, or the Mac cannot be reached right now. Try again in a while.',
    retry: 'Try again',
    offOwner: 'If it is yours: dreamcontext has to be open on the Mac.',
    busyTitle: 'Too many tries',
    busyLine: 'Too many visits to this link in a short time. Try again in a minute.',
    onceTitle: 'Open it once',
    onceLine: 'This app has not been opened on this device yet. If the icon on your Home Screen is old, delete it, open it from the dreamcontext app with "Open on phone" and add it to the Home Screen again; or paste the link you were sent here.',
    link: 'Link',
    open: 'Open',
    thisApp: 'This app',
    shared: 'This app was shared with you. Enter the password to open it.',
    password: 'Password',
    wrong: 'Wrong password.',
    tooMany: 'Too many tries. Try again in a minute.',
    inChrome: 'Open in Chrome (menu at the top right), then add to Home Screen.',
    inSafari: 'Open in Safari (compass at the bottom right), then add to Home Screen.',
    noAdd: 'No "Add to Home Screen"? Open in Safari (compass at the bottom right)',
    once: 'The icon on your Home Screen opens it straight away every time.',
    useNow: 'Use it now',
    addFirst: 'Add it to your Home Screen first',
    thenOpen: ', then open it from its icon.',
    iosShare: 'In Safari, tap the Share button, then "Add to Home Screen".',
    add: 'Add to Home Screen',
    warn: 'Do not share this page\'s address with anyone.',
    opening: 'Opening',
    openingHeading: 'Opening…',
    go: 'Continue',
  },
  tr: {
    offTitle: 'Bu app şu an açılamıyor',
    offLine: 'Uygulama kapalı ya da Mac şu an ulaşılamıyor. Biraz sonra yeniden dene.',
    retry: 'Yeniden dene',
    offOwner: 'Sahibiysen: Mac\'te dreamcontext açık olmalı.',
    busyTitle: 'Çok fazla deneme',
    busyLine: 'Bu linke kısa sürede çok fazla açılış geldi. Bir dakika sonra yeniden dene.',
    onceTitle: 'Bir kez aç',
    onceLine: 'Bu cihazda bu app henüz açılmadı. Ana ekrandaki simgesi eskiyse sil, dreamcontext uygulamasından "Telefonda aç" ile aç ve yeniden ana ekrana ekle; ya da sana gelen linki buraya yapıştır.',
    link: 'Bağlantı',
    open: 'Aç',
    thisApp: 'Bu app',
    shared: 'Bu app seninle paylaşıldı. Açmak için şifreyi gir.',
    password: 'Şifre',
    wrong: 'Şifre yanlış.',
    tooMany: 'Çok fazla deneme. Bir dakika sonra yeniden dene.',
    inChrome: 'Chrome\'da aç (sağ üstteki menü), sonra ana ekrana ekle.',
    inSafari: 'Safari\'de aç (sağ alttaki pusula), sonra ana ekrana ekle.',
    noAdd: 'Ana ekrana ekle görünmüyorsa: Safari\'de aç (sağ alttaki pusula)',
    once: 'Ana ekrandaki simgesi her seferinde doğrudan açılır.',
    useNow: 'Şimdi kullan',
    addFirst: 'Önce ana ekrana ekle',
    thenOpen: ', sonra simgesinden aç.',
    iosShare: 'Safari\'de Paylaş düğmesine dokun, sonra "Ana Ekrana Ekle".',
    add: 'Ana ekrana ekle',
    warn: 'Bu sayfanın adresini kimseyle paylaşma.',
    opening: 'Açılıyor',
    openingHeading: 'Açılıyor…',
    go: 'Devam',
  },
} as const;

/** The token-free pages of one language: the same words for every visitor who reads it. */
function staticPages(lang: PageLang): { off: string; closed: string; busy: string; openOnce: string } {
  const w = APP_DOOR_WORDS[lang];
  return {
    // The off page (D10): script-free, a retry link to `/`. The worker carries the same page.
    off: shell(lang, w.offTitle, `<h1>${w.offTitle}</h1><p class="sub">${w.offLine}</p>`
      + `<p><a href="/">${w.retry}</a></p><p class="warn">${w.offOwner}</p>`),
    closed: shell(lang, DOOR_WORDS[lang].closedTitle, closedBody(lang)),
    busy: shell(lang, w.busyTitle, `<h1>${w.busyTitle}</h1><p class="sub">${w.busyLine}</p>`),
    openOnce: shell(lang, w.onceTitle, `<h1>${w.onceTitle}</h1><p class="sub">${escapeHtml(w.onceLine)}</p>`
      + `<form method="get" action="/__share/open-once" autocomplete="off"><label for="l">${w.link}</label>`
      + `<input id="l" name="link" type="url" inputmode="url" required maxlength="300"><button type="submit">${w.open}</button></form>`,
    { mode: 'open-once', strip: '/__share/open-once', script: true }),
  };
}

const PAGES: Record<PageLang, ReturnType<typeof staticPages>> = { en: staticPages('en'), tr: staticPages('tr') };

/** The off page (paused session, a stopped App, a host that is not live). */
export function sendOffPage(req: IncomingMessage, res: ServerResponse, status = 503): void {
  sendDoc(req, res, status, PAGES[pageLang(req)].off, { script: false, extra: { 'Retry-After': '30' } });
}

/** The one closed page (no oracle). */
export function sendClosedPage(req: IncomingMessage, res: ServerResponse, status = 401): void {
  sendDoc(req, res, status, PAGES[pageLang(req)].closed, { script: false });
}

/** The open-once page (an installed App whose session is gone, or a first visit with no link). */
export function sendOpenOncePage(req: IncomingMessage, res: ServerResponse, status = 200): void {
  sendDoc(req, res, status, PAGES[pageLang(req)].openOnce, { script: true });
}

// ─── the service worker (D10) ───────────────────────────────────────────────

/**
 * `/__share/sw.js`: handles navigations only, network first; on a network error or a 421, 502, 530
 * or 1033 answer it shows the off page, a constant inside it. A failed navigation whose URL holds a
 * door credential (`/k/`, `/__share/install`, `?i=`, `?link=`) is redirected to `/__share/off`
 * instead, so no page without a strip ever sits at a door URL. No Cache Storage, no `message`
 * handler, no `clients` calls.
 */
function swScript(lang: PageLang): string {
  return [
  `var OFF=${JSON.stringify(PAGES[lang].off)};`,
  'var BAD=[421,502,530,1033];',
  'function off(req){var u=new URL(req.url);',
  "if(u.pathname.indexOf('/k/')===0||u.pathname==='/__share/install'||u.searchParams.has('i')||u.searchParams.has('link')){",
  "return Response.redirect(new URL('/__share/off',u.origin).href,303);}",
  "return new Response(OFF,{status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});}",
  "self.addEventListener('install',function(){self.skipWaiting();});",
  "self.addEventListener('fetch',function(e){var r=e.request;if(r.mode!=='navigate'){return;}",
  'e.respondWith(fetch(r).then(function(res){return BAD.indexOf(res.status)>=0?off(r):res;},function(){return off(r);}));});',
  ].join('\n');
}

/** The worker in each language: the phone that fetches it gets the off page it can read. */
export const SW_SCRIPTS: Record<PageLang, string> = { en: swScript('en'), tr: swScript('tr') };

// ─── request helpers ────────────────────────────────────────────────────────

const eqStr = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** "Mobile" only picks `/__share/install` vs `/` for the bounce (a wrong guess costs one page). */
export function isMobile(req: IncomingMessage): boolean {
  return req.headers['sec-ch-ua-mobile'] === '?1' || /\bMobile\b/.test(String(req.headers['user-agent'] ?? ''));
}

/** An in-app browser recognisable by its User-Agent: which hint line leads, nothing else. */
export function inAppBrowser(req: IncomingMessage): 'ios' | 'android' | null {
  const ua = String(req.headers['user-agent'] ?? '');
  if (!/Instagram|FBAN|FBAV|FB_IAB|; wv\)/.test(ua)) return null;
  return /Android/.test(ua) ? 'android' : 'ios';
}

export function sessionCookie(value: string, maxAgeMs = GUEST_SESSION_TTL_MS): string {
  return `${SESSION_COOKIE}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
}
const CLEAR_TICKET = `${PASSWORD_TICKET_COOKIE}=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;

function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let n = 0;
    let done = false;
    const finish = (v: URLSearchParams | null) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > FORM_BODY_MAX) { finish(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => finish(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', () => finish(null));
  });
}

/** `sips` through `execFile` (an argument array, never a shell): a PNG of `size`x`size`. */
export function sipsResize(src: string, size: number): Promise<Buffer> {
  if (!ICON_SIZES.has(size)) return Promise.reject(new Error(`icon size ${size} is not served`));
  const dir = mkdtempSync(join(tmpdir(), 'dc-icon-'));
  const out = join(dir, 'icon.png');
  return new Promise<Buffer>((resolve, reject) => {
    execFile('/usr/bin/sips', ['-s', 'format', 'png', '-z', String(size), String(size), src, '--out', out], { timeout: SIPS_TIMEOUT_MS }, (err) => {
      try {
        if (err) { reject(new Error(`sips could not resize the app logo to ${size}: ${err.message}`)); return; }
        resolve(readFileSync(out));
      } catch (e) {
        reject(new Error(`sips wrote no icon of ${size}: ${(e as Error).message}`));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

// ─── the door ───────────────────────────────────────────────────────────────

/** The error a wrong attempt left behind: a key, worded by the request that shows it. */
interface PasswordTicket { exp: number; error: 'wrong' | 'tooMany' | null }
interface Limiters { perIp: LoginLimiter; perShare: LoginLimiter; mintIp: LoginLimiter; mintShare: LoginLimiter }

export interface AppDoor {
  /** Answers one door request (`/k/*` or `/__share/*` but the probe). */
  handle(ctx: DoorContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void>;
}

/** True for a door DOCUMENT path (D19 Z1: navigations only). The manifest, icons, `sw.js` and the probe are not. */
export function isDoorDocument(path: string): boolean {
  return path.startsWith('/k/') || ['/__share/login', '/__share/install', '/__share/open-once', '/__share/off', '/__share/closed', '/__share/busy'].includes(path);
}

export function createAppDoor(deps: AppDoorDeps): AppDoor {
  const resize = deps.resize ?? sipsResize;
  const passwordTickets = new Map<string, Map<string, PasswordTicket>>();
  const limiters = new Map<string, Limiters>();

  const limitersOf = (key: string): Limiters => {
    let l = limiters.get(key);
    if (!l) {
      l = {
        perIp: new LoginLimiter(LOGIN_PER_MINUTE), perShare: new LoginLimiter(SHARE_LOGIN_PER_MINUTE),
        mintIp: new LoginLimiter(MINT_PER_IP_MINUTE), mintShare: new LoginLimiter(MINT_PER_SHARE_MINUTE),
      };
      limiters.set(key, l);
    }
    return l;
  };

  const ticketsOf = (key: string): Map<string, PasswordTicket> => {
    let m = passwordTickets.get(key);
    if (!m) { m = new Map(); passwordTickets.set(key, m); }
    return m;
  };

  const mintPasswordTicket = (key: string, now: number): string => {
    const m = ticketsOf(key);
    for (const [t, rec] of m) if (rec.exp < now) m.delete(t);
    const v = randomBytes(32).toString('base64url');
    m.set(v, { exp: now + PASSWORD_TICKET_TTL_MS, error: null });
    while (m.size > TICKET_CAP) m.delete(m.keys().next().value as string);
    return v;
  };

  /** The live `__Host-dct` ticket the request carries: its value and state, or null. */
  const livePasswordTicket = (key: string, req: IncomingMessage, now: number): { value: string; rec: PasswordTicket } | null => {
    const v = cookieOf(req, PASSWORD_TICKET_COOKIE);
    if (!v || !SECRET_RE.test(v)) return null;
    for (const [t, rec] of ticketsOf(key)) if (eqStr(v, t)) return rec.exp >= now ? { value: t, rec } : null;
    return null;
  };

  /** One slot of the per-address and per-App mint limits, or false (busy). */
  const admitMint = (key: string, ip: string, now: number): boolean => {
    const { mintIp, mintShare } = limitersOf(key);
    const ipKey = limiterKey(ip);
    const slot = mintIp.admit(ipKey, now);
    if (slot === null) return false;
    if (mintShare.admit('*', now) === null) { mintIp.refund(ipKey, slot); return false; }
    return true;
  };

  /** The password page; a detected in-app browser gets its "Safari'de aç" / "Chrome'da aç" line first (C6). */
  const passwordPage = (ctx: DoorContext, req: IncomingMessage, error: PasswordTicket['error']): string => {
    const lang = pageLang(req);
    const w = APP_DOOR_WORDS[lang];
    const name = deps.appName(ctx.appHash) ?? w.thisApp;
    return shell(lang, name, `${hintLine(req)}<h1>${escapeHtml(name)}</h1><p class="sub">${w.shared}</p>`
      + '<form method="post" action="/__share/login" autocomplete="off">'
      + `<label for="p">${w.password}</label><input id="p" name="p" type="password" autocomplete="current-password" autofocus required maxlength="200">`
      + (error ? `<p class="err" role="alert">${escapeHtml(w[error])}</p>` : '')
      + `<button type="submit">${w.open}</button></form>`,
    { mode: 'password', strip: '/__share/login', script: true });
  };

  const hintLine = (req: IncomingMessage): string => {
    const inApp = inAppBrowser(req);
    const w = APP_DOOR_WORDS[pageLang(req)];
    if (inApp === 'android') return `<p class="lead">${w.inChrome}</p>`;
    if (inApp === 'ios') return `<p class="lead">${w.inSafari}</p>`;
    return '';
  };

  /** Rule (a): a new guest session (and, on a mobile User-Agent, one install ticket of its chain). */
  const newGuest = (ctx: DoorContext, req: IncomingMessage, res: ServerResponse, now: number, extraCookies: string[] = []): void => {
    let minted: { value: string; session: AppHostSession };
    try {
      minted = deps.store.mintSession(ctx.key, { kind: 'guest', label: deviceLabel(req.headers['user-agent'], now) });
    } catch (e) {
      if (e instanceof AppHostStoreError && e.code === 'store_full') { see(res, '/__share/busy', extraCookies); return; }
      throw e;
    }
    const cookies = [sessionCookie(minted.value), ...extraCookies];
    if (isMobile(req)) {
      const t = deps.store.mintTicket(ctx.key, { chain: minted.session.chain, kind: 'guest', purpose: 'install' });
      see(res, `/__share/install?i=${t}`, cookies);
      return;
    }
    see(res, '/', cookies);
  };

  /** `GET /k/<token>` (also reached from open-once's pasted link). */
  const linkVisit = (ctx: DoorContext, req: IncomingMessage, res: ServerResponse, token: string): void => {
    const method = (req.method ?? 'GET').toUpperCase();
    req.resume();
    const now = deps.now();
    const share = ctx.record.share;
    if ((method !== 'GET' && method !== 'HEAD') || !share || !SECRET_RE.test(token) || !eqStr(token, share.token)) { see(res, '/__share/closed'); return; }
    if (ctx.state === 'valid' && ctx.session) {
      // D16: the bounce with no password page, no new session and no new chain.
      if (ctx.session.kind === 'guest' && isMobile(req)) {
        const t = deps.store.mintTicket(ctx.key, { chain: ctx.session.chain, kind: 'guest', purpose: 'install' }); // rule (b)
        see(res, `/__share/install?i=${t}`);
        return;
      }
      see(res, '/');
      return;
    }
    if (ctx.state === 'paused') { see(res, '/__share/off'); return; }
    if (!share.open) { see(res, '/__share/closed'); return; }
    const ip = clientIp(req);
    if (!ip) { see(res, '/__share/closed'); return; }
    if (share.passwordVerifier) {
      // A wrong password comes back here with its live ticket: no new mint, no slot taken.
      const live = livePasswordTicket(ctx.key, req, now);
      if (live) {
        const error = live.rec.error;
        live.rec.error = null;
        sendDoc(req, res, 200, passwordPage(ctx, req, error), { script: true });
        return;
      }
      if (!admitMint(ctx.key, ip, now)) { see(res, '/__share/busy'); return; }
      const t = mintPasswordTicket(ctx.key, now);
      sendDoc(req, res, 200, passwordPage(ctx, req, null), {
        script: true, cookies: [`${PASSWORD_TICKET_COOKIE}=${t}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${PASSWORD_TICKET_TTL_MS / 1000}`],
      });
      return;
    }
    if (!admitMint(ctx.key, ip, now)) { see(res, '/__share/busy'); return; }
    newGuest(ctx, req, res, now);
  };

  const login = async (ctx: DoorContext, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const now = deps.now();
    const share = ctx.record.share;
    if (!share?.open || !share.passwordVerifier) { req.resume(); see(res, '/__share/closed'); return; }
    if (method === 'GET' || method === 'HEAD') {
      req.resume();
      if (!livePasswordTicket(ctx.key, req, now)) { see(res, '/__share/closed'); return; }
      sendDoc(req, res, 200, passwordPage(ctx, req, null), { script: true });
      return;
    }
    if (method !== 'POST' || req.headers.origin !== ctx.origin) { req.resume(); see(res, '/__share/closed'); return; }
    const ip = clientIp(req);
    const live = livePasswordTicket(ctx.key, req, now);
    if (!ip || !live) { req.resume(); see(res, '/__share/closed'); return; }
    const back = `/k/${share.token}`;
    // The attempt takes its slots before the body is awaited: parallel posts see each other.
    const { perIp, perShare } = limitersOf(ctx.key);
    const ipKey = limiterKey(ip);
    const ipSlot = perIp.admit(ipKey, now);
    const shareSlot = ipSlot === null ? null : perShare.admit('*', now);
    if (ipSlot === null || shareSlot === null) {
      if (ipSlot !== null) perIp.refund(ipKey, ipSlot);
      req.resume();
      live.rec.error = 'tooMany';
      see(res, back);
      return;
    }
    const form = await readForm(req);
    const verifier = share.passwordVerifier;
    const right = await checkShareVerifier(form?.get('p') ?? '', verifier);
    // The share may have closed or been renewed while scrypt ran.
    const now2 = deps.now();
    const cur = deps.store.read(ctx.key)?.share;
    if (!cur?.open || cur.token !== share.token) { see(res, '/__share/closed'); return; }
    if (!right) {
      live.rec.error = 'wrong';
      see(res, back);
      return;
    }
    perIp.refund(ipKey, ipSlot);
    perShare.refund('*', shareSlot);
    ticketsOf(ctx.key).delete(live.value);
    newGuest(ctx, req, res, now2, [CLEAR_TICKET]);
  };

  /** The live session a home token stands for, while its chain may still come in (a kept device, an open share). */
  const homeOf = (ctx: DoorContext, h: string | null): AppHostSession | null => {
    const s = deps.store.homeSession(ctx.key, h);
    if (!s) return null;
    const ok = s.kind === 'owner' ? !!s.deviceId && deps.deviceKept(s.deviceId) : !!ctx.record.share?.open;
    return ok ? s : null;
  };

  /** "Açılıyor": the one page that submits a secret (`i` ticket or `h` home token) at once as a form POST. */
  const autoPost = (req: IncomingMessage, res: ServerResponse, field: 'i' | 'h', value: string): void => {
    const lang = pageLang(req);
    const w = APP_DOOR_WORDS[lang];
    const html = shell(lang, w.opening, `<h1>${w.openingHeading}</h1>`
      + `<form method="post" action="/__share/install" data-auto><input type="hidden" name="${field}" value="${escapeHtml(value)}"><input type="hidden" name="s" value="0">`
      + `<button type="submit">${w.go}</button></form>`, { mode: 'auto', strip: '/__share/install', script: true });
    sendDoc(req, res, 200, html, { script: true });
  };

  const installPage = (ctx: DoorContext, req: IncomingMessage, res: ServerResponse, ticket: string, _kind: 'guest' | 'owner', withSession: boolean): void => {
    const name = deps.appName(ctx.appHash) ?? 'dreamcontext';
    const q = `?i=${ticket}`;
    const head = `<link rel="manifest" href="${MANIFEST_PATH}${q}"><link rel="apple-touch-icon" href="/__share/icon-180.png${q}">`
      + `<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="${escapeHtml(name)}">`;
    const inApp = inAppBrowser(req) !== null;
    const lang = pageLang(req);
    const w = APP_DOOR_WORDS[lang];
    const safariLine = `<p data-ios${inApp ? ' class="lead"' : ' hidden'}>${w.noAdd}</p>`;
    const use = withSession
      ? `<button type="button" id="use" class="btn2">${w.useNow}</button>`
      : `<form method="post" action="/__share/install" data-auto><input type="hidden" name="i" value="${escapeHtml(ticket)}"><input type="hidden" name="s" value="0">`
        + `<button type="submit" class="btn2">${w.useNow}</button></form>`;
    const body = hintLine(req) + (inApp ? safariLine : '')
      + `<img class="icon" src="/__share/icon-180.png${q}" alt=""><h1>${escapeHtml(name)}</h1>`
      + `<p class="sub"><strong>${w.addFirst}</strong>${w.thenOpen}</p>`
      + `<p data-ios hidden>${w.iosShare}</p>`
      + (inApp ? '' : safariLine)
      + `<button type="button" id="add" hidden>${w.add}</button>`
      + `<p class="sub">${w.once}</p>${use}`
      + `<p class="warn">${w.warn}</p>`;
    sendDoc(req, res, 200, shell(lang, name, body, { mode: withSession ? 'install-session' : 'install-post', strip: '/__share/install', head, script: true }), { script: true, install: true });
  };

  /** `GET /__share/install[?i=]`: the four branches, decided before any page. */
  const installGet = (ctx: DoorContext, req: IncomingMessage, res: ServerResponse, url: URL): void => {
    req.resume();
    const h = url.searchParams.get('h');
    if (h !== null) {
      // An installed App's launch (its start_url): straight in with a session in this jar; a jar iOS
      // keeps apart from Safari (or emptied) gets one from the home token, with no link to paste.
      if (ctx.state === 'valid') { see(res, '/'); return; }
      if (homeOf(ctx, h)) { autoPost(req, res, 'h', h); return; }
      see(res, ctx.state === 'paused' ? '/__share/off' : '/__share/open-once');
      return;
    }
    const i = url.searchParams.get('i');
    const t = deps.store.peekTicket(ctx.key, i);
    const deviceOk = !t || t.kind === 'guest' || (!!t.deviceId && deps.deviceKept(t.deviceId));
    if (t && i && deviceOk && t.purpose === 'owner-open') {
      // Branch 1: submit it at once as a form POST (rule c follows).
      autoPost(req, res, 'i', i);
      return;
    }
    if (t && i && deviceOk && t.purpose === 'install') { installPage(ctx, req, res, i, t.kind, ctx.state === 'valid'); return; }
    // Branch 4: every later launch of an installed App.
    if (ctx.state === 'valid') { see(res, '/'); return; }
    if (ctx.state === 'paused') { see(res, '/__share/off'); return; }
    see(res, '/__share/open-once');
  };

  /** `POST /__share/install {i}`: consumes the ticket, a sibling session in this jar. */
  const installPost = async (ctx: DoorContext, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.headers.origin !== ctx.origin) { req.resume(); see(res, '/__share/closed'); return; }
    const ip = clientIp(req);
    const now = deps.now();
    if (!ip) { req.resume(); see(res, '/__share/closed'); return; }
    // The attempt costs only this address's slot; the App's shared mint slot is spent only once a
    // live ticket is known, so junk POSTs from anywhere never starve real visitors (G7).
    const { mintIp, mintShare } = limitersOf(ctx.key);
    if (mintIp.admit(limiterKey(ip), now) === null) { req.resume(); see(res, '/__share/busy'); return; }
    const form = await readForm(req);
    const i = form?.get('i') ?? null;
    const h = form?.get('h') ?? null;
    if (h !== null && i === null) {
      // An installed App's launch in a jar with no session: a sibling session of the token's chain.
      const hs = homeOf(ctx, h);
      if (!hs) { see(res, '/__share/open-once'); return; }
      if (mintShare.admit('*', now) === null) { see(res, '/__share/busy'); return; }
      try {
        const s = deps.store.mintSession(ctx.key, { kind: hs.kind, chain: hs.chain, deviceId: hs.deviceId, label: hs.label, installed: form?.get('s') === '1' });
        see(res, '/', [sessionCookie(s.value)]);
      } catch (e) {
        if (e instanceof AppHostStoreError && e.code === 'store_full') { see(res, '/__share/busy'); return; }
        throw e;
      }
      return;
    }
    if (!deps.store.peekTicket(ctx.key, i)) { see(res, '/__share/open-once'); return; }
    if (mintShare.admit('*', now) === null) { see(res, '/__share/busy'); return; }
    const t = deps.store.consumeTicket(ctx.key, i);
    if (!t || (t.kind === 'owner' && !(t.deviceId && deps.deviceKept(t.deviceId)))) { see(res, '/__share/open-once'); return; }
    const label = deps.store.read(ctx.key)?.sessions.find((s) => s.chain === t.chain)?.label ?? deviceLabel(req.headers['user-agent'], now);
    try {
      if (t.purpose === 'owner-open') {
        const s = deps.store.mintSession(ctx.key, { kind: 'owner', chain: t.chain, deviceId: t.deviceId, label: deviceLabel(req.headers['user-agent'], now) });
        const next = deps.store.mintTicket(ctx.key, { chain: t.chain, kind: 'owner', purpose: 'install', deviceId: t.deviceId }); // rule (c)
        see(res, `/__share/install?i=${next}`, [sessionCookie(s.value)]);
        return;
      }
      const s = deps.store.mintSession(ctx.key, { kind: t.kind, chain: t.chain, deviceId: t.deviceId, label, installed: form?.get('s') === '1' });
      see(res, '/', [sessionCookie(s.value)]);
    } catch (e) {
      if (e instanceof AppHostStoreError && e.code === 'store_full') { see(res, '/__share/busy'); return; }
      throw e;
    }
  };

  const manifest = (ctx: DoorContext, req: IncomingMessage, res: ServerResponse, url: URL): void => {
    req.resume();
    const i = url.searchParams.get('i');
    const t = deps.store.peekTicket(ctx.key, i);
    const name = deps.appName(ctx.appHash);
    // The installed App's start_url carries its chain's home token, never the short-lived ticket:
    // it opens straight in on every launch, the first one in its own jar included.
    const chain = t && i && t.purpose === 'install' ? t.chain : ctx.state === 'valid' ? ctx.session?.chain ?? null : null;
    const h = chain && name ? deps.store.homeToken(ctx.key, chain) : null;
    const body = h && name
      ? {
        id: '/', name, short_name: name.slice(0, 30), start_url: `/__share/install?h=${h}`, scope: '/', display: 'standalone',
        icons: [192, 512].map((n) => ({ src: `/__share/icon-${n}.png?h=${h}`, sizes: `${n}x${n}`, type: 'image/png' })),
      }
      : { id: '/', name: 'dreamcontext', short_name: 'dreamcontext', start_url: '/', scope: '/', display: 'standalone', icons: [192, 512].map((n) => ({ src: `/__share/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png' })) };
    const text = JSON.stringify(body);
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(text)), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : text);
  };

  /**
   * One resize per logo file version and size, shared by every request (the icon is open to anyone
   * who knows the host, so a burst of requests must never become a burst of `sips` processes). A
   * changed logo (new mtime or size) is resized again; a failed resize is not kept.
   */
  const resizedCache = new Map<string, Promise<Buffer>>();
  const resizedOnce = (logo: string, size: number): Promise<Buffer> => {
    let stamp = '';
    try { const st = statSync(logo); stamp = `${st.mtimeMs}:${st.size}`; } catch { /* resize reports the missing file */ }
    const k = `${logo}\0${stamp}\0${size}`;
    let p = resizedCache.get(k);
    if (!p) {
      if (resizedCache.size >= ICON_CACHE_MAX) resizedCache.clear();
      p = resize(logo, size);
      resizedCache.set(k, p);
      p.catch(() => { if (resizedCache.get(k) === p) resizedCache.delete(k); });
    }
    return p;
  };

  /** `png` (the logo's 180 resize, else the default icon) made opaque for iOS, once per picture. */
  const touched = new WeakMap<Buffer, Promise<Buffer>>();
  const touchIcon = (logo: string | null, png: Buffer): Promise<Buffer> => {
    let p = touched.get(png);
    if (!p) {
      p = (async () => {
        const opaque = opaqueIcon(png, 180);
        if (!opaque) return png;
        // Cut from the 512 resize when there is one: the 180 has too few pixels to cut and keep sharp.
        if (!logo) return opaque;
        try { return opaqueIcon(await resizedOnce(logo, 512), 180) ?? opaque; } catch { return opaque; }
      })();
      touched.set(png, p);
    }
    return p;
  };

  /**
   * This host's App icon, with or without a session: iOS fetches a home-screen icon without the
   * page's cookies (and long after a ticket expired), so a gated icon became iOS's letter. It only
   * ever answers this host's own App logo, else the dreamcontext icon.
   */
  const icon = async (ctx: DoorContext, req: IncomingMessage, res: ServerResponse, size: number): Promise<void> => {
    req.resume();
    let png: Buffer | null = null;
    const logo = deps.logoPath(ctx.appHash);
    if (logo) {
      try {
        png = await resizedOnce(logo, size);
      } catch (e) {
        deps.log(`[app-door] ${ctx.key} icon ${size}: ${(e as Error).message}; the dreamcontext icon instead`);
      }
    }
    // Whose picture this is: the default is one buffer for every App, so nothing of this App's goes with it.
    const own = png ? logo : null;
    png ??= deps.defaultIcon();
    // 180 is the size only iOS asks for (the manifest names 192 and 512): no see-through pixel.
    if (png && size === 180) png = await touchIcon(own, png);
    if (!png) { sendClosedPage(req, res, 404); return; }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(png.length), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : png);
  };

  const worker = (req: IncomingMessage, res: ServerResponse): void => {
    req.resume();
    const script = SW_SCRIPTS[pageLang(req)];
    res.writeHead(200, {
      'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': String(Buffer.byteLength(script)),
      'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache, private', 'X-Content-Type-Options': 'nosniff',
    });
    res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : script);
  };

  const openOnce = (ctx: DoorContext, req: IncomingMessage, res: ServerResponse, url: URL): void => {
    const link = url.searchParams.get('link');
    if (link) {
      let u: URL | null = null;
      try { u = new URL(link.trim()); } catch { u = null; }
      const m = u && u.protocol === 'https:' && u.host.toLowerCase() === ctx.host ? /^\/k\/([A-Za-z0-9_-]{43})$/.exec(u.pathname) : null;
      if (m) { linkVisit(ctx, req, res, m[1]); return; }
    }
    req.resume();
    sendOpenOncePage(req, res);
  };

  return {
    async handle(ctx, req, res, url) {
      const path = url.pathname;
      const method = (req.method ?? 'GET').toUpperCase();
      const read = method === 'GET' || method === 'HEAD';
      if (path.startsWith('/k/')) { linkVisit(ctx, req, res, path.slice(3)); return; }
      if (path === '/__share/login') { await login(ctx, req, res); return; }
      if (path === '/__share/install') {
        if (method === 'POST') { await installPost(ctx, req, res); return; }
        if (read) { installGet(ctx, req, res, url); return; }
      }
      if (read) {
        if (path === '/__share/off') { req.resume(); sendOffPage(req, res, 200); return; }
        if (path === '/__share/closed') { req.resume(); sendClosedPage(req, res); return; }
        if (path === '/__share/busy') { req.resume(); sendDoc(req, res, 429, PAGES[pageLang(req)].busy, { script: false, extra: { 'Retry-After': '60' } }); return; }
        if (path === '/__share/open-once') { openOnce(ctx, req, res, url); return; }
        if (path === MANIFEST_PATH) { manifest(ctx, req, res, url); return; }
        if (path === '/__share/sw.js') { worker(req, res); return; }
        const m = /^\/__share\/icon-(\d+)\.png$/.exec(path);
        if (m && ICON_SIZES.has(Number(m[1]))) { await icon(ctx, req, res, Number(m[1])); return; }
        if (isRootTouchIcon(path)) { await icon(ctx, req, res, 180); return; }
      }
      req.resume();
      sendClosedPage(req, res, 404);
    },
  };
}
