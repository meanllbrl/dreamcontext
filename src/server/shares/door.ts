/**
 * The door of a live link (plan C2, C3, D6, D7): the only routes a request without a guest session
 * reaches. `GET /k/<token>` (the link), `GET|POST /__share/login` (the optional password),
 * `GET /__share/closed`. Every answer here: `no-store`, no referrer to another site, a CSP that runs no script,
 * and no request input echoed. An unknown token, a wrong token and a closed share all get the SAME
 * page (no oracle).
 *
 * Session: `__Host-dcs` (Secure, HttpOnly, SameSite=Strict, Path=/, no Domain), set on a small
 * same-origin page that then opens `/`, so Strict holds on the first navigation from a chat app.
 * With a password: a 5-minute single-use door ticket (`__Host-dct`) first, consumed only by the
 * right password. Every try takes a slot of a per-IP limiter (5 per minute, an IPv6 address by
 * its /64) and of a per-share one (30 per minute) BEFORE its body is read; the right password
 * gives both back. The IP is `cf-connecting-ip` (Cloudflare sets it; a client-sent one is refused
 * at the edge, spike S1). The password page alone is `same-origin` (a form POST from a
 * `no-referrer` page carries `Origin: null`); every other door page is `no-referrer`.
 * The token, the ticket and the password are never logged.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GuestSession, Share } from './registry.js';
import { shareDeps } from './registry.js';
import { closedBody, DOOR_CSP, DOOR_WORDS, doorPage as page, escapeHtml, limiterKey, type DoorReferrer } from '../../lib/shares/edge/contract.js';
import { pageLang, type PageLang } from '../apps/widget-install-page.js';

export { DOOR_CSP, limiterKey };

export const SESSION_COOKIE = '__Host-dcs';
export const TICKET_COOKIE = '__Host-dct';
export const TICKET_TTL_MS = 5 * 60_000;
export const SESSION_CAP = 200;
export const TICKET_CAP = 200;
export const LOGIN_PER_MINUTE = 5;
/** New sessions (and door tickets) one address may mint per minute at `/k/` (G2). */
export const MINT_PER_IP_MINUTE = 30;
/** New sessions a whole share mints per minute, whatever the addresses. */
export const MINT_PER_SHARE_MINUTE = 60;
const LOGIN_BODY_MAX = 4096;

const eqStr = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function cookieOf(req: IncomingMessage, name: string): string | null {
  for (const part of String(req.headers.cookie ?? '').split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

/**
 * The live guest session a request carries (touched: `seen` = now, moved to the LRU end), or null.
 * `key` is the server's own map key, never the cookie string the request sent.
 */
export function sessionOf(share: Share, req: IncomingMessage, now: number = shareDeps().now()): { key: string; session: GuestSession } | null {
  if (share.state !== 'open') return null;
  const v = cookieOf(req, SESSION_COOKIE);
  if (!v || !/^[A-Za-z0-9_-]{43}$/.test(v)) return null;
  for (const [s, rec] of share.sessions) {
    if (eqStr(v, s)) {
      // LRU: the touched session moves to the end.
      share.sessions.delete(s);
      rec.seen = now;
      share.sessions.set(s, rec);
      return { key: s, session: rec };
    }
  }
  return null;
}

/** True (and the session touched) when the request carries a live guest session of `share`. */
export function hasSession(share: Share, req: IncomingMessage, now: number = shareDeps().now()): boolean {
  return sessionOf(share, req, now) !== null;
}

function mintSession(share: Share, now: number): string {
  const v = randomBytes(32).toString('base64url');
  share.sessions.set(v, { seen: now, name: null });
  // Over the cap the least recently used goes, an unnamed one first: link-preview bots cannot
  // grow memory, and many fresh visits cannot push out a guest who is drawing.
  while (share.sessions.size > SESSION_CAP) {
    let drop: string | null = null;
    for (const [k, rec] of share.sessions) if (rec.name === null) { drop = k; break; }
    share.sessions.delete(drop ?? (share.sessions.keys().next().value as string));
  }
  return v;
}

function mintTicket(share: Share, now: number): string {
  for (const [t, exp] of share.tickets) if (exp < now) share.tickets.delete(t);
  const v = randomBytes(32).toString('base64url');
  share.tickets.set(v, now + TICKET_TTL_MS);
  while (share.tickets.size > TICKET_CAP) share.tickets.delete(share.tickets.keys().next().value as string);
  return v;
}

function liveTicket(share: Share, req: IncomingMessage, now: number): string | null {
  const v = cookieOf(req, TICKET_COOKIE);
  if (!v || !/^[A-Za-z0-9_-]{43}$/.test(v)) return null;
  for (const [t, exp] of share.tickets) {
    if (eqStr(v, t)) return exp >= now ? t : null;
  }
  return null;
}

// ─── The per-IP password limiter ────────────────────────────────────────────

/** Wrong tries a whole share takes per minute, whatever the addresses (an IPv6 block has many). */
export const SHARE_LOGIN_PER_MINUTE = 30;
const LIMITER_KEYS_MAX = 10_000;

/**
 * A sliding one-minute window per key. An attempt takes its slot when it is ADMITTED, before any
 * await, so parallel attempts see each other; the right password gives its slot back.
 */
export class LoginLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly perMinute = LOGIN_PER_MINUTE) {}
  /** Takes a slot for `key` and returns its stamp, or null when the minute's slots are spent. */
  admit(key: string, now: number): number | null {
    const h = (this.hits.get(key) ?? []).filter((t) => t > now - 60_000);
    if (h.length >= this.perMinute) { this.hits.set(key, h); return null; }
    h.push(now);
    this.hits.delete(key);
    this.hits.set(key, h);
    while (this.hits.size > LIMITER_KEYS_MAX) this.hits.delete(this.hits.keys().next().value as string);
    return now;
  }
  /** Gives back a slot `admit` took (the password was right). */
  refund(key: string, stamp: number): void {
    const h = this.hits.get(key);
    if (!h) return;
    const i = h.lastIndexOf(stamp);
    if (i >= 0) h.splice(i, 1);
  }
}

interface ShareLimiters { perIp: LoginLimiter; perShare: LoginLimiter; mintIp: LoginLimiter; mintShare: LoginLimiter }
const limiters = new WeakMap<Share, ShareLimiters>();
function limitersOf(share: Share): ShareLimiters {
  let l = limiters.get(share);
  if (!l) {
    l = {
      perIp: new LoginLimiter(), perShare: new LoginLimiter(SHARE_LOGIN_PER_MINUTE),
      mintIp: new LoginLimiter(MINT_PER_IP_MINUTE), mintShare: new LoginLimiter(MINT_PER_SHARE_MINUTE),
    };
    limiters.set(share, l);
  }
  return l;
}

/** The limiter key: Cloudflare's own client address. Absent = refused (never x-forwarded-for). */
export function clientIp(req: IncomingMessage): string | null {
  const v = req.headers['cf-connecting-ip'];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}


// ─── Pages ──────────────────────────────────────────────────────────────────



function doorHeaders(extra: Record<string, string | string[]> = {}, referrer: DoorReferrer = 'no-referrer'): Record<string, string | string[]> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': referrer,
    'Content-Security-Policy': DOOR_CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...extra,
  };
}

/** True when the request asks for a page (a navigation), not data. */
export function wantsHtml(req: IncomingMessage): boolean {
  const m = (req.method ?? 'GET').toUpperCase();
  return (m === 'GET' || m === 'HEAD') && String(req.headers.accept ?? '').includes('text/html');
}


/**
 * The one page for an unknown token, a wrong token, no session and a closed share: the same body
 * for every case (no oracle). HTML for a navigation, JSON otherwise.
 */
export function sendUnavailable(req: IncomingMessage, res: ServerResponse, status: 401 | 410 = 401): void {
  if (res.headersSent) { res.destroy(); return; }
  if (wantsHtml(req)) {
    const lang = pageLang(req);
    const html = page(DOOR_WORDS[lang].closedTitle, closedBody(lang), 'no-referrer', lang);
    res.writeHead(status, doorHeaders({ 'Content-Length': String(Buffer.byteLength(html)) }));
    res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : html);
    return;
  }
  const body = JSON.stringify({ error: status === 410 ? 'share_closed' : 'share_unavailable' });
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Length': String(Buffer.byteLength(body)) });
  res.end(body);
}

export const QUICK_DOOR_WORDS = {
  en: {
    busyTitle: 'Too many tries',
    busyLine: 'Too many visits to this link in a short time. Try again in a minute.',
    sharedBy: (owner: string, app: boolean) => `${owner} shared this ${app ? 'app' : 'board'} with you.`,
    shared: (app: boolean) => `This ${app ? 'app' : 'board'} was shared with you.`,
    enter: 'Enter the password to open it.',
    password: 'Password',
    open: 'Open',
    opening: 'Opening',
    openingHeading: 'Opening…',
    tapIfNot: 'If it does not open, tap here.',
    tooMany: 'Too many tries. Try again in a minute.',
    wrong: 'Wrong password.',
  },
  tr: {
    busyTitle: 'Çok fazla deneme',
    busyLine: 'Bu linke kısa sürede çok fazla açılış geldi. Bir dakika sonra yeniden dene.',
    // Active voice takes the object case ("Mehmet bu app'i paylaştı"), the passive the subject case.
    sharedBy: (owner: string, app: boolean) => `${owner} ${app ? 'bu app\'i' : 'bu panoyu'} seninle paylaştı.`,
    shared: (app: boolean) => `${app ? 'Bu app' : 'Bu pano'} seninle paylaşıldı.`,
    enter: 'Açmak için şifreyi gir.',
    password: 'Şifre',
    open: 'Aç',
    opening: 'Açılıyor',
    openingHeading: 'Açılıyor…',
    tapIfNot: 'Açılmazsa buraya dokun.',
    tooMany: 'Çok fazla deneme. Bir dakika sonra yeniden dene.',
    wrong: 'Şifre yanlış.',
  },
} as const;

/** 429 for a `/k/` visit past the mint limits (G2). */
function sendBusy(req: IncomingMessage, res: ServerResponse): void {
  if (res.headersSent) { res.destroy(); return; }
  const lang = pageLang(req);
  const w = QUICK_DOOR_WORDS[lang];
  const html = page(w.busyTitle, `<h1>${w.busyTitle}</h1><p class="sub">${w.busyLine}</p>`, 'no-referrer', lang);
  res.writeHead(429, doorHeaders({ 'Content-Length': String(Buffer.byteLength(html)), 'Retry-After': '60' }));
  res.end((req.method ?? 'GET').toUpperCase() === 'HEAD' ? undefined : html);
}

type DoorError = 'tooMany' | 'wrong';

function passwordPage(share: Share, lang: PageLang, error: DoorError | null): string {
  const w = QUICK_DOOR_WORDS[lang];
  const who = share.ownerName
    ? w.sharedBy(escapeHtml(share.ownerName), share.kind === 'app')
    : w.shared(share.kind === 'app');
  return page(share.name, `<h1>${escapeHtml(share.name)}</h1><p class="sub">${who} ${w.enter}</p>`
    + '<form method="post" action="/__share/login" autocomplete="off">'
    + `<label for="p">${w.password}</label><input id="p" name="p" type="password" autocomplete="current-password" autofocus required maxlength="200">`
    + (error ? `<p class="err" role="alert">${escapeHtml(w[error])}</p>` : '')
    + `<button type="submit">${w.open}</button></form>`, 'same-origin', lang);
}

function sendPasswordPage(req: IncomingMessage, res: ServerResponse, share: Share, status: number, error: DoorError | null, setCookie?: string): void {
  const html = passwordPage(share, pageLang(req), error);
  res.writeHead(status, doorHeaders({ 'Content-Length': String(Buffer.byteLength(html)), ...(setCookie ? { 'Set-Cookie': setCookie } : {}) }, 'same-origin'));
  res.end(html);
}

/** The same-origin bounce: the session cookie is set here and the page opens `/` itself. */
function sendBounce(req: IncomingMessage, res: ServerResponse, session: string, clearTicket: boolean): void {
  const lang = pageLang(req);
  const w = QUICK_DOOR_WORDS[lang];
  const html = page(w.opening, `<h1>${w.openingHeading}</h1><p class="sub"><a href="/">${w.tapIfNot}</a></p>`, 'no-referrer', lang)
    .replace('<meta name="referrer"', '<meta http-equiv="refresh" content="0;url=/"><meta name="referrer"');
  const cookies = [`${SESSION_COOKIE}=${session}; Secure; HttpOnly; SameSite=Strict; Path=/`];
  if (clearTicket) cookies.push(`${TICKET_COOKIE}=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  res.writeHead(200, doorHeaders({ 'Content-Length': String(Buffer.byteLength(html)), 'Set-Cookie': cookies }));
  res.end(html);
}

function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > LOGIN_BODY_MAX) { resolve(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

const digest = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();

/**
 * The door routes. True when the request was one of them (and answered); false for every other
 * path (the listener then requires a session).
 */
export async function handleDoor(share: Share, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const method = (req.method ?? 'GET').toUpperCase();
  const now = shareDeps().now();
  if (path.startsWith('/k/')) {
    req.resume();
    if (method !== 'GET' && method !== 'HEAD') { sendUnavailable(req, res); return true; }
    const candidate = path.slice(3);
    if (share.state !== 'open' || !eqStr(candidate, share.token)) { sendUnavailable(req, res); return true; }
    // Every visit that mints (a session or a door ticket) needs Cloudflare's client address and a
    // slot of the per-address and per-share mint limits: no session minted, none evicted, past them.
    const ip = clientIp(req);
    if (!ip) { sendUnavailable(req, res); return true; }
    const { mintIp, mintShare } = limitersOf(share);
    const ipKey = limiterKey(ip);
    const ipSlot = mintIp.admit(ipKey, now);
    if (ipSlot === null || mintShare.admit('*', now) === null) {
      if (ipSlot !== null) mintIp.refund(ipKey, ipSlot);
      sendBusy(req, res);
      return true;
    }
    if (share.passwordDigest) {
      const ticket = mintTicket(share, now);
      sendPasswordPage(req, res, share, 200, null, `${TICKET_COOKIE}=${ticket}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TICKET_TTL_MS / 1000}`);
      return true;
    }
    sendBounce(req, res, mintSession(share, now), false);
    return true;
  }
  if (path === '/__share/closed') {
    req.resume();
    sendUnavailable(req, res, share.state === 'open' ? 401 : 410);
    return true;
  }
  if (path === '/__share/login') {
    if (!share.passwordDigest || share.state !== 'open') { req.resume(); sendUnavailable(req, res); return true; }
    if (method === 'GET' || method === 'HEAD') {
      req.resume();
      if (!liveTicket(share, req, now)) { sendUnavailable(req, res); return true; }
      sendPasswordPage(req, res, share, 200, null);
      return true;
    }
    if (method !== 'POST') { req.resume(); sendUnavailable(req, res); return true; }
    // A write to the door carries the share's own public origin.
    if (!share.origin || req.headers.origin !== share.origin) { req.resume(); sendUnavailable(req, res); return true; }
    const ip = clientIp(req);
    if (!ip) { req.resume(); sendUnavailable(req, res); return true; }
    const ticket = liveTicket(share, req, now);
    if (!ticket) { req.resume(); sendUnavailable(req, res); return true; }
    // The attempt takes its slots NOW, before the body is awaited: parallel posts see each other.
    const { perIp, perShare } = limitersOf(share);
    const key = limiterKey(ip);
    const ipSlot = perIp.admit(key, now);
    const shareSlot = ipSlot === null ? null : perShare.admit('*', now);
    if (ipSlot === null || shareSlot === null) {
      if (ipSlot !== null) perIp.refund(key, ipSlot);
      req.resume();
      sendPasswordPage(req, res, share, 429, 'tooMany');
      return true;
    }
    const form = await readForm(req);
    if (share.state !== 'open') { sendUnavailable(req, res); return true; }
    const given = form?.get('p') ?? '';
    const right = given.length > 0 && given.length <= 200 && timingSafeEqual(digest(given), share.passwordDigest);
    if (!right) {
      sendPasswordPage(req, res, share, 401, 'wrong');
      return true;
    }
    perIp.refund(key, ipSlot);
    perShare.refund('*', shareSlot);
    share.tickets.delete(ticket);
    sendBounce(req, res, mintSession(share, now), true);
    return true;
  }
  return false;
}
