/**
 * The edge copy's Worker (plan tahta-uyku-kopya C1-ROUTES, D2, D3, D4, D16-D19, G5-G7), deployed
 * as `dreamcontext-share` on the owner's workers.dev subdomain. Bundled alone by
 * scripts/build-edge-copy.mjs; it imports contract.ts and nothing else.
 *
 *   GET  /k/<token>                    record missing: the closed page (401). Probe valid: 302 to
 *                                      the live share. Else a password page, or the cookie entry
 *                                      and a same-origin bounce to /c/<cid>/#t=<token>.
 *   POST /k/<token>                    the password (limited before the body is read, 1 KB max)
 *   GET  /c/<cid>/                     the viewer HTML (static asset share.html)
 *   GET  /c/<cid>/__share/board        s:<cid> streamed as stored, never parsed
 *   GET  /c/<cid>/__share/files/<id>   an image the copy's file index lists
 *   GET  /c/<cid>/__edge/alive         {live, savedAt}, the same probe as /k/
 *   GET  /__edge/health                {v, version}: no KV read, no cookie
 *
 * Every /c/ request needs a cookie entry whose MAC verifies and whose record still exists with
 * that cid: a deleted record closes the copy at once (D15, D19). Every other path is a 404 and
 * every other method a 409 `mac_offline`: the Worker has no write path (G7). The only redirect
 * target is a trycloudflare origin that answered the record's probe nonce (G6).
 */
import {
  CID_RE, closedPage, langOf, WORKER_WORDS, type DoorLang, COPY_COOKIE, COPY_COOKIE_MAX_ENTRIES, COPY_COOKIE_TTL_S, COPY_LOGIN_PER_CLIENT_MINUTE, COPY_LOGIN_PER_SHARE_MINUTE,
  copyKey, DOOR_CSP, doorPage, escapeHtml, filesKey, fromHex, imageKey, limiterKey, parseRecord, PASSWORD_FORM_MAX_BYTES, PROBE_TIMEOUT_MS,
  QUICK_ORIGIN_RE, recordKey, SHA_RE, SHARE_PROBE_HEADER, SHARE_PROBE_PATH, SHARE_TOKEN_RE, toHex, VIEWER_CSP, type EdgeRecord, type FileIndex,
} from './contract.js';

/** Set by the build: false in the deployed bundle (every test branch is cut), true in the test bundle. */
declare const __EDGE_TEST__: boolean;

interface KvLike {
  get(key: string, opts: { type: 'json'; cacheTtl?: number }): Promise<unknown>;
  get(key: string, opts: { type: 'stream'; cacheTtl?: number }): Promise<ReadableStream | null>;
}
interface AssetsLike { fetch(req: Request): Promise<Response> }
export interface EdgeEnv {
  KV: KvLike;
  ASSETS: AssetsLike;
  K?: string;
  VERSION?: string;
  /** Test bundle only: a wider origin pattern for the verify harness. Ignored when deployed. */
  TEST_ORIGIN_RE?: string;
  /** Test bundle only: a fixed clock. */
  TEST_NOW?: number;
}

const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const RECORD_CACHE_TTL_S = 60;
const enc = new TextEncoder();

// ─── answers ────────────────────────────────────────────────────────────────

function secure(h: Headers, csp: string = VIEWER_CSP): Headers {
  if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', csp);
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', h.get('Referrer-Policy') ?? 'no-referrer');
  h.set('X-Frame-Options', 'DENY');
  return h;
}

function json(status: number, body: unknown, head = false): Response {
  const h = secure(new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }));
  return new Response(head ? null : JSON.stringify(body), { status, headers: h });
}

function html(status: number, page: string, head = false, extra: Record<string, string> = {}, cookies: string[] = []): Response {
  const h = secure(new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...extra }), DOOR_CSP);
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(head ? null : page, { status, headers: h });
}

const wantsHtml = (req: Request): boolean => (req.headers.get('accept') ?? '').includes('text/html');

/** The same answer for an unknown token, a closed share and a missing session (no oracle). */
function closed(req: Request, head: boolean): Response {
  return wantsHtml(req) ? html(401, closedPage(reqLang(req)), head) : json(401, { error: 'share_unavailable' }, head);
}

// ─── crypto ─────────────────────────────────────────────────────────────────

async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

/** K, or null (fail closed, D19): missing or shorter than 32 bytes. */
function secretOf(env: EdgeEnv): Uint8Array<ArrayBuffer> | null {
  const k = typeof env.K === 'string' ? fromHex(env.K) : null;
  return k && k.length >= 32 ? k : null;
}

async function hmacHex(k: Uint8Array<ArrayBuffer>, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

function eq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function pbkdf2Hex(password: string, saltHex: string, iter: number): Promise<string | null> {
  const salt = fromHex(saltHex);
  if (!salt || salt.length < 16) return null;
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}

// ─── the cookie (D19): up to 8 entries `cid.th.exp.mac`, joined by `-` ─────

interface Entry { cid: string; th: string; exp: number; mac: string }
const ENTRY_RE = /^([0-9a-f]{32})\.([0-9a-f]{64})\.(\d{1,12})\.([0-9a-f]{64})$/;

function cookieEntries(req: Request): Entry[] {
  const raw = req.headers.get('cookie') ?? '';
  const part = raw.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${COPY_COOKIE}=`));
  if (!part) return [];
  return part.slice(COPY_COOKIE.length + 1).split('-').slice(0, COPY_COOKIE_MAX_ENTRIES * 2).flatMap((e) => {
    const m = ENTRY_RE.exec(e);
    return m ? [{ cid: m[1], th: m[2], exp: Number(m[3]), mac: m[4] }] : [];
  });
}

async function addEntry(req: Request, k: Uint8Array<ArrayBuffer>, cid: string, th: string, nowS: number): Promise<string> {
  const exp = nowS + COPY_COOKIE_TTL_S;
  const mac = await hmacHex(k, `${cid}|${th}|${exp}`);
  const kept = cookieEntries(req).filter((e) => e.exp > nowS && e.cid !== cid).slice(-(COPY_COOKIE_MAX_ENTRIES - 1));
  const value = [...kept, { cid, th, exp, mac }].map((e) => `${e.cid}.${e.th}.${e.exp}.${e.mac}`).join('-');
  return `${COPY_COOKIE}=${value}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COPY_COOKIE_TTL_S}`;
}

/** The record behind a verified cookie entry for this cid, or null (G5). */
async function sessionRecord(req: Request, env: EdgeEnv, cid: string, nowS: number): Promise<EdgeRecord | null> {
  const k = secretOf(env);
  if (!k) return null;
  for (const e of cookieEntries(req)) {
    if (e.cid !== cid || e.exp <= nowS) continue;
    if (!eq(await hmacHex(k, `${e.cid}|${e.th}|${e.exp}`), e.mac)) continue;
    const rec = await readRecord(env, e.th);
    if (rec && rec.cid === cid) return rec;
  }
  return null;
}

async function readRecord(env: EdgeEnv, th: string): Promise<EdgeRecord | null> {
  try { return parseRecord(await env.KV.get(recordKey(th), { type: 'json', cacheTtl: RECORD_CACHE_TTL_S })); } catch { return null; }
}

// ─── the probe (D2, D3, G6) ────────────────────────────────────────────────

function originAllowed(origin: string, env: EdgeEnv): boolean {
  if (__EDGE_TEST__ && typeof env.TEST_ORIGIN_RE === 'string') return new RegExp(env.TEST_ORIGIN_RE).test(origin);
  return QUICK_ORIGIN_RE.test(origin);
}

/** Live when the record's origin answers 204 with the record's nonce, within 3 s, without a redirect. */
async function probe(rec: EdgeRecord, env: EdgeEnv): Promise<boolean> {
  if (!originAllowed(rec.origin, env)) return false;
  try {
    const r = await fetch(`${rec.origin}${SHARE_PROBE_PATH}`, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    try { await r.body?.cancel(); } catch { /* no body */ }
    return r.status === 204 && eq(r.headers.get(SHARE_PROBE_HEADER) ?? '', rec.probeNonce);
  } catch {
    return false;
  }
}

// ─── the password limiter (D18): in-isolate, best effort, like today's door ─

const tries = new Map<string, { start: number; n: number }>();
function take(key: string, limit: number, now: number): boolean {
  if (tries.size > 10_000) tries.clear();
  const t = tries.get(key);
  if (!t || now - t.start >= 60_000) { tries.set(key, { start: now, n: 1 }); return true; }
  if (t.n >= limit) return false;
  t.n += 1;
  return true;
}
function giveBack(key: string): void {
  const t = tries.get(key);
  if (t && t.n > 0) t.n -= 1;
}

/** The form body, at most 1 KB; null when larger or unreadable. */
async function readForm(req: Request): Promise<URLSearchParams | null> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(len) && len > PASSWORD_FORM_MAX_BYTES) return null;
  const reader = req.body?.getReader();
  if (!reader) return new URLSearchParams();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > PASSWORD_FORM_MAX_BYTES) { try { await reader.cancel(); } catch { /* gone */ } return null; }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new URLSearchParams(new TextDecoder().decode(all));
}

// ─── pages ──────────────────────────────────────────────────────────────────

const reqLang = (req: Request): DoorLang => langOf(req.headers.get('accept-language'));

function passwordPage(rec: EdgeRecord, lang: DoorLang, error: 'tooMany' | 'wrong' | null): string {
  const w = WORKER_WORDS[lang];
  return doorPage(rec.name, `<h1>${escapeHtml(rec.name)}</h1><p class="sub">${w.offline}</p>`
    + '<form method="post" autocomplete="off">'
    + `<label for="p">${w.password}</label><input id="p" name="password" type="password" autocomplete="current-password" autofocus required maxlength="200">`
    + (error ? `<p class="err" role="alert">${escapeHtml(w[error])}</p>` : '')
    + `<button type="submit">${w.open}</button></form>`, 'same-origin', lang);
}

function bouncePage(cid: string, token: string, lang: DoorLang): string {
  const to = `/c/${cid}/#t=${token}`;
  const w = WORKER_WORDS[lang];
  return doorPage(w.opening, `<h1>${w.openingHeading}</h1><p class="sub"><a href="${to}">${w.tapIfNot}</a></p>`, 'no-referrer', lang)
    .replace('<meta name="referrer"', `<meta http-equiv="refresh" content="0;url=${to}"><meta name="referrer"`);
}

// ─── routes ─────────────────────────────────────────────────────────────────

const now = (env: EdgeEnv): number => (__EDGE_TEST__ && typeof env.TEST_NOW === 'number' ? env.TEST_NOW : Date.now());

async function door(req: Request, env: EdgeEnv, token: string, method: string): Promise<Response> {
  const head = method === 'HEAD';
  if (!SHARE_TOKEN_RE.test(token)) return closed(req, head);
  const th = await sha256Hex(token);
  const rec = await readRecord(env, th);
  if (!rec) return closed(req, head);
  const t = now(env);
  if (method === 'POST') {
    const origin = req.headers.get('origin');
    if (origin !== null && origin !== new URL(req.url).origin) return closed(req, false);
    if (!rec.pw) return closed(req, false);
    const ip = req.headers.get('cf-connecting-ip') ?? '';
    const clientKey = `c:${th}:${ip ? limiterKey(ip) : 'none'}`;
    const shareKey = `s:${th}`;
    if (!take(clientKey, COPY_LOGIN_PER_CLIENT_MINUTE, t)) return html(429, passwordPage(rec, reqLang(req), 'tooMany'), false, { 'Retry-After': '60', 'Referrer-Policy': 'same-origin' });
    if (!take(shareKey, COPY_LOGIN_PER_SHARE_MINUTE, t)) { giveBack(clientKey); return html(429, passwordPage(rec, reqLang(req), 'tooMany'), false, { 'Retry-After': '60', 'Referrer-Policy': 'same-origin' }); }
    const form = await readForm(req);
    const password = form?.get('password') ?? '';
    const got = password ? await pbkdf2Hex(password, rec.pw.salt, rec.pw.iter) : null;
    if (!got || !eq(got, rec.pw.hash)) return html(200, passwordPage(rec, reqLang(req), 'wrong'), false, { 'Referrer-Policy': 'same-origin' });
    giveBack(clientKey); giveBack(shareKey);
    const k = secretOf(env);
    if (!k) return closed(req, false);
    return html(200, bouncePage(rec.cid, token, reqLang(req)), false, {}, [await addEntry(req, k, rec.cid, th, Math.floor(t / 1000))]);
  }
  if (await probe(rec, env)) {
    const h = secure(new Headers({ Location: `${rec.origin}/k/${token}`, 'Cache-Control': 'no-store' }), DOOR_CSP);
    return new Response(null, { status: 302, headers: h });
  }
  if (rec.pw) return html(200, passwordPage(rec, reqLang(req), null), head, { 'Referrer-Policy': 'same-origin' });
  const k = secretOf(env);
  if (!k) return closed(req, head);
  return html(200, bouncePage(rec.cid, token, reqLang(req)), head, {}, [await addEntry(req, k, rec.cid, th, Math.floor(t / 1000))]);
}

async function copyRoute(req: Request, env: EdgeEnv, cid: string, rest: string, head: boolean): Promise<Response> {
  const rec = await sessionRecord(req, env, cid, Math.floor(now(env) / 1000));
  if (!rec) return closed(req, head);
  if (rest === '' || rest === 'index.html') {
    const asset = await env.ASSETS.fetch(new Request(new URL('/share.html', req.url).toString()));
    if (!asset.ok) return json(503, { error: 'viewer_missing' }, head);
    const h = secure(new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }));
    return new Response(head ? null : asset.body, { status: 200, headers: h });
  }
  if (rest === '__share/board') {
    const body = await env.KV.get(copyKey(cid), { type: 'stream' });
    if (!body) return json(404, { error: 'board_gone' }, head);
    const h = secure(new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }));
    if (head) { try { await body.cancel(); } catch { /* fine */ } }
    return new Response(head ? null : body, { status: 200, headers: h });
  }
  if (rest.startsWith('__share/files/')) {
    let id: string;
    try { id = decodeURIComponent(rest.slice('__share/files/'.length)); } catch { return json(404, { error: 'not_found' }, head); }
    let index: FileIndex | null = null;
    try { index = (await env.KV.get(filesKey(cid), { type: 'json' })) as FileIndex | null; } catch { index = null; }
    const entry = index && typeof index === 'object' && Object.prototype.hasOwnProperty.call(index, id) ? index[id] : undefined;
    if (!entry || typeof entry.sha256 !== 'string' || !SHA_RE.test(entry.sha256) || !IMAGE_MIME.has(entry.mime)) return json(404, { error: 'not_found' }, head);
    const bytes = await env.KV.get(imageKey(entry.sha256), { type: 'stream' });
    if (!bytes) return json(404, { error: 'not_found' }, head);
    const h = secure(new Headers({ 'Content-Type': entry.mime, 'Cache-Control': 'no-store' }), "default-src 'none'; sandbox");
    if (head) { try { await bytes.cancel(); } catch { /* fine */ } }
    return new Response(head ? null : bytes, { status: 200, headers: h });
  }
  if (rest === '__edge/alive') return json(200, { live: await probe(rec, env), savedAt: rec.savedAt }, head);
  return json(404, { error: 'not_found' }, head);
}

const COPY_PATH = /^\/c\/([^/]+)\/(.*)$/;
const DOOR_PATH = /^\/k\/([^/]+)$/;

export async function handle(req: Request, env: EdgeEnv): Promise<Response> {
  const url = new URL(req.url);
  const method = req.method.toUpperCase();
  const read = method === 'GET' || method === 'HEAD';
  const head = method === 'HEAD';
  const path = url.pathname;

  if (path === '/__edge/health') {
    if (!read) return json(409, { error: 'mac_offline' });
    const r = json(200, { v: 1, version: env.VERSION ?? '' }, head);
    r.headers.set('Access-Control-Allow-Origin', '*');
    return r;
  }
  const d = DOOR_PATH.exec(path);
  if (d) {
    if (!read && method !== 'POST') return json(409, { error: 'mac_offline' });
    return door(req, env, d[1], method);
  }
  const c = COPY_PATH.exec(path);
  if (c) {
    if (!CID_RE.test(c[1])) return json(404, { error: 'not_found' }, head);
    if (!read) return json(409, { error: 'mac_offline' });
    return copyRoute(req, env, c[1], c[2], head);
  }
  if (path.startsWith('/assets/') || path.startsWith('/excalidraw-assets/')) {
    if (!read) return json(409, { error: 'mac_offline' });
    const r = await env.ASSETS.fetch(req);
    const h = secure(new Headers(r.headers));
    return new Response(head ? null : r.body, { status: r.status, headers: h });
  }
  return json(404, { error: 'not_found' }, head);
}

export default {
  async fetch(req: Request, env: EdgeEnv): Promise<Response> {
    try { return await handle(req, env); } catch { return json(500, { error: 'edge_error' }); }
  },
};
