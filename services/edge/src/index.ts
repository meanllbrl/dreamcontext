/**
 * dc-edge: the dreamcontext.app edge Worker. Gives each Mac, without an account, a permanent
 * `<slug>.<zone>` address plus one `<slug>-<key>.<zone>` host per App it serves, and leases it a
 * Cloudflare tunnel only while it wants one (hands-free on, or any App host); relays a paired
 * phone's signed wake to the Mac's standby socket. The lease's CNAMEs point at the Mac's own
 * tunnel; an App host the edge ROUTES (route.ts) has no record and passes this Worker untouched,
 * re-resolved to its slug's base name, only when a Worker route covers it (none by default).
 *
 * G8: the `Cookie` header is deleted before any handling; nothing logs an IP, a body or a token
 * (Workers Logs and tail are off in wrangler.toml); IP-keyed rows hold day-salted hashes only.
 */
import { apexPage } from './apex.js';
import { verifyMacCall, versionBelow } from './auth.js';
import { MacBox } from './box.js';
import { CfError } from './cf.js';
import {
  APP_KEYS_MAX, EDGE_API_VERSION, KID_RE, LEASE_ID_RE, LIMITS, NONCE_RE, SIG_SKEW_S, SLUG_LENGTH, SLUG_RE, WAKE_FIELDS, wakeString, type EdgeErrorCode,
} from './contract.js';
import { b64urlToBytes, isP256PublicJwk, safeEqual, verifyP256, type P256Jwk } from './crypto.js';
import { clientIp, count, dayOf, hashClient, hit, netOf, nowS, peek, poolLimits, prune, takeNonce, unhit } from './db.js';
import type { Env } from './env.js';
import { LeaseRefused, deleteLease, hostCounts, hostsUnchanged, liveLeaseCount, parseHostSet, reapOrphans, reconcileHosts, writeLease } from './lease.js';
import { routeHost } from './route.js';
import { issueSlug } from './slug.js';

export { MacBox };

const MAX_MAC_BODY = 16 * 1024;
const MAX_WAKE_BODY = 1024;

type Extra = Record<string, unknown>;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { ...(body === null ? {} : { 'Content-Type': 'application/json' }), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...headers },
  });
}

async function fail(env: Env, status: number, error: EdgeErrorCode, extra: Extra = {}, headers: Record<string, string> = {}): Promise<Response> {
  await count(env, error);
  const retry = typeof extra.retryAfter === 'number' ? { 'Retry-After': String(extra.retryAfter) } : {};
  return json(status, { error, ...extra }, { ...retry, ...headers });
}

const secondsToUtcMidnight = (): number => 86400 - (nowS() % 86400);

async function readBody(req: Request, max: number): Promise<string | null> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > max) return null;
  const text = await req.text();
  return text.length > max ? null : text;
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
}

/** Strip what the edge must never read: cookies (G8). */
function scrub(req: Request): Request {
  const headers = new Headers(req.headers);
  headers.delete('cookie');
  return new Request(req, { headers });
}

// ─── Mac routes (signed) ────────────────────────────────────────────────────

async function register(env: Env, req: Request): Promise<Response> {
  const raw = await readBody(req, MAX_MAC_BODY);
  const body = raw === null ? null : parseObject(raw);
  const pub = typeof body?.pub === 'string' ? body.pub : '';
  const pubBytes = b64urlToBytes(pub);
  if (!body || !pubBytes || pubBytes.length !== 32) return fail(env, 400, 'bad_request');
  const v = await verifyMacCall(env, req, '/v1/register', raw!, { pub });
  if (!v.ok) return fail(env, v.status, v.error);
  if (env.MIN_CLIENT_VERSION && versionBelow(v.clientVersion, env.MIN_CLIENT_VERSION)) return fail(env, 426, 'client_too_old');
  const existing = await env.DB.prepare('SELECT slug, status FROM macs WHERE pub = ?1').bind(pub).first<{ slug: string; status: string }>();
  if (existing) {
    if (existing.status === 'banned') return fail(env, 403, 'banned');
    if (existing.status === 'active') return json(201, { slug: existing.slug, hostname: `${existing.slug}.${env.ZONE_NAME}` });
    return fail(env, 400, 'bad_request'); // a released key never comes back: the Mac makes a new one
  }
  const day = dayOf();
  if (await peek(env, 'register:global', day) >= LIMITS.registerGlobalDay) return fail(env, 503, 'edge_closed');
  const who = await hashClient(env, netOf(clientIp(req), 'register'));
  if (await hit(env, `register:${who}`, day, 86400) > LIMITS.registerPerIpDay) return fail(env, 429, 'rate_limited', { retryAfter: secondsToUtcMidnight() });
  if (await hit(env, 'register:global', day, 86400) > LIMITS.registerGlobalDay) return fail(env, 503, 'edge_closed');
  for (let i = 0; i < 5; i++) {
    const slug = issueSlug();
    // A slug is never issued twice: the macs row of a released or banned slug stays.
    const r = await env.DB.prepare('INSERT INTO macs (slug, pub, status, created_at, client_version) VALUES (?1, ?2, \'active\', ?3, ?4) ON CONFLICT DO NOTHING')
      .bind(slug, pub, nowS(), v.clientVersion || null).run();
    if ((r.meta?.changes ?? 0) > 0) return json(201, { slug, hostname: `${slug}.${env.ZONE_NAME}` });
  }
  return fail(env, 503, 'edge_closed');
}

async function signed(env: Env, req: Request, path: string): Promise<{ raw: string; body: Record<string, unknown>; slug: string; status: string; clientVersion: string } | Response> {
  const raw = await readBody(req, MAX_MAC_BODY);
  if (raw === null) return fail(env, 413, 'bad_request');
  const body = raw === '' ? {} : parseObject(raw);
  if (!body) return fail(env, 400, 'bad_request');
  const v = await verifyMacCall(env, req, path, raw);
  if (!v.ok) return fail(env, v.status, v.error);
  return { raw, body, slug: v.slug, status: v.status, clientVersion: v.clientVersion };
}

/**
 * The answer to a refused lease or reconcile. A pool refusal names its pool: the base pool is
 * `503` on `POST /v1/lease` (as before App hosts) and `409` on a reconcile; the App pool is `409`;
 * the per-net App ceiling is `429` like `liveLeasesPerNet`. A lost race is `429` (retry in 5 s).
 */
async function leaseFailure(env: Env, e: unknown, route: 'lease' | 'hosts'): Promise<Response> {
  if (e instanceof LeaseRefused) {
    if (e.code === 'edge_full') return fail(env, e.pool === 'base' && route === 'lease' ? 503 : 409, 'edge_full', { pool: e.pool });
    if (e.code === 'rate_limited') return fail(env, 429, 'rate_limited', e.pool ? { pool: e.pool, retryAfter: 900 } : { retryAfter: 5 });
    return fail(env, e.code === 'not_found' ? 404 : 400, e.code);
  }
  if (e instanceof CfError) return fail(env, 502, 'cf_error');
  throw e;
}

async function lease(env: Env, req: Request): Promise<Response> {
  const s = await signed(env, req, '/v1/lease');
  if (s instanceof Response) return s;
  if (s.status === 'banned') return fail(env, 403, 'banned');
  if (s.status !== 'active') return fail(env, 404, 'unknown_slug');
  if (env.MIN_CLIENT_VERSION && versionBelow(s.clientVersion, env.MIN_CLIENT_VERSION)) return fail(env, 426, 'client_too_old');
  const set = parseHostSet(s.body, true, APP_KEYS_MAX);
  if (!set) return fail(env, 400, 'bad_request');
  const net = await hashClient(env, netOf(clientIp(req), 'lease'));
  const onNet = await env.DB.prepare('SELECT COUNT(*) AS n FROM leases WHERE net = ?1 AND slug != ?2').bind(net, s.slug).first<{ n: number }>();
  if ((onNet?.n ?? 0) >= LIMITS.liveLeasesPerNet) return fail(env, 429, 'rate_limited', { retryAfter: 900 });
  const day = dayOf();
  if (await hit(env, `lease:${s.slug}`, day, 86400) > LIMITS.leasesPerSlugDay) return fail(env, 429, 'rate_limited', { retryAfter: secondsToUtcMidnight() });
  try {
    return json(200, await writeLease(env, s.slug, net, set));
  } catch (e) {
    // A full pool spends no lease of the day: a Mac retrying every 60 s (D13) is not locked out once it frees.
    if (e instanceof LeaseRefused && e.code === 'edge_full') await unhit(env, `lease:${s.slug}`, day);
    return leaseFailure(env, e, 'lease');
  }
}

/** `PUT /v1/lease/hosts` (signed): reconcile the live lease's records to exactly `{base, apps}`. */
async function leaseHosts(env: Env, req: Request): Promise<Response> {
  const s = await signed(env, req, '/v1/lease/hosts');
  if (s instanceof Response) return s;
  if (s.status === 'banned') return fail(env, 403, 'banned');
  if (s.status !== 'active') return fail(env, 404, 'unknown_slug');
  if (env.MIN_CLIENT_VERSION && versionBelow(s.clientVersion, env.MIN_CLIENT_VERSION)) return fail(env, 426, 'client_too_old');
  const limits = poolLimits(env);
  const leaseId = typeof s.body.leaseId === 'string' && LEASE_ID_RE.test(s.body.leaseId) ? s.body.leaseId : null;
  const set = parseHostSet(s.body, null, APP_KEYS_MAX);
  if (!leaseId || !set) return fail(env, 400, 'bad_request');
  // The Mac's 15-min refresh of an unchanged set is not an update: it spends nothing of the day.
  if (!(await hostsUnchanged(env, s.slug, leaseId, set)) && await hit(env, `hosts:${s.slug}`, dayOf(), 86400) > limits.hostUpdatesPerSlugDay) return fail(env, 429, 'rate_limited', { retryAfter: secondsToUtcMidnight() });
  try {
    return json(200, await reconcileHosts(env, s.slug, leaseId, set));
  } catch (e) {
    return leaseFailure(env, e, 'hosts');
  }
}

async function unlease(env: Env, req: Request): Promise<Response> {
  const s = await signed(env, req, '/v1/lease');
  if (s instanceof Response) return s;
  const leaseId = typeof s.body.leaseId === 'string' ? s.body.leaseId : undefined;
  try { await deleteLease(env, s.slug, leaseId); } catch (e) { if (e instanceof CfError) return fail(env, 502, 'cf_error'); throw e; }
  return json(204, null);
}

async function devices(env: Env, req: Request): Promise<Response> {
  const s = await signed(env, req, '/v1/devices');
  if (s instanceof Response) return s;
  if (s.status !== 'active') return fail(env, s.status === 'banned' ? 403 : 404, s.status === 'banned' ? 'banned' : 'unknown_slug');
  const v = s.body.v;
  const keys = s.body.keys;
  if (!Number.isInteger(v) || (v as number) < 0 || !Array.isArray(keys) || keys.length > LIMITS.devicesMaxKeys) return fail(env, 400, 'bad_request');
  const seen = new Set<string>();
  const clean: Array<{ kid: string; jwk: P256Jwk }> = [];
  for (const k of keys as unknown[]) {
    const o = k as Record<string, unknown> | null;
    if (!o || typeof o.kid !== 'string' || !KID_RE.test(o.kid) || seen.has(o.kid) || !isP256PublicJwk(o.jwk)) return fail(env, 400, 'bad_request');
    seen.add(o.kid);
    const j = o.jwk as P256Jwk;
    clean.push({ kid: o.kid, jwk: { kty: 'EC', crv: 'P-256', x: j.x, y: j.y } });
  }
  await env.DB.prepare('INSERT INTO devices (slug, v, keys, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (slug) DO UPDATE SET v = ?2, keys = ?3, updated_at = ?4')
    .bind(s.slug, v, JSON.stringify(clean), nowS()).run();
  return json(204, null);
}

async function closeBox(env: Env, slug: string): Promise<void> {
  try { await env.MAC_BOX.get(env.MAC_BOX.idFromName(slug)).fetch('https://box/close', { method: 'POST' }); } catch { /* no socket */ }
}

/** Release and ban share this: lease gone, wake keys gone, standby closed, the slug tombstoned. */
async function retire(env: Env, slug: string, status: 'released' | 'banned'): Promise<void> {
  await deleteLease(env, slug);
  await env.DB.prepare('DELETE FROM devices WHERE slug = ?1').bind(slug).run();
  await closeBox(env, slug);
  await env.DB.prepare('UPDATE macs SET status = ?1 WHERE slug = ?2').bind(status, slug).run();
}

async function release(env: Env, req: Request): Promise<Response> {
  const s = await signed(env, req, '/v1/release');
  if (s instanceof Response) return s;
  if (s.status === 'active') {
    try { await retire(env, s.slug, 'released'); } catch (e) { if (e instanceof CfError) return fail(env, 502, 'cf_error'); throw e; }
  }
  return json(204, null);
}

async function box(env: Env, req: Request, url: URL): Promise<Response> {
  const slug = url.searchParams.get('slug') ?? '';
  if (req.headers.get('Upgrade') !== 'websocket') return fail(env, 426, 'bad_request');
  if (!SLUG_RE.test(slug)) return fail(env, 400, 'bad_request');
  const row = await env.DB.prepare("SELECT slug FROM macs WHERE slug = ?1 AND status = 'active'").bind(slug).first();
  if (!row) return fail(env, 404, 'unknown_slug');
  return env.MAC_BOX.get(env.MAC_BOX.idFromName(slug)).fetch(`https://box/connect?slug=${slug}`, { headers: { Upgrade: 'websocket' } });
}

// ─── The phone's wake (browser, CORS to its own address only) ───────────────

const zoneRe = (env: Env): RegExp => new RegExp(`^https://([a-z2-7]{${SLUG_LENGTH}})\\.${env.ZONE_NAME.replace(/\./g, '\\.')}$`);

function wakePreflight(env: Env, req: Request): Response {
  const origin = req.headers.get('Origin') ?? '';
  if (!zoneRe(env).test(origin)) return json(403, { error: 'unauthorized' }, { Vary: 'Origin' });
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600', Vary: 'Origin',
    },
  });
}

async function wake(env: Env, req: Request): Promise<Response> {
  const origin = req.headers.get('Origin') ?? '';
  let cors: Record<string, string> = { Vary: 'Origin' };
  const hour = String(Math.floor(nowS() / 3600));
  const who = await hashClient(env, clientIp(req));
  if (await hit(env, `wake-ip:${who}`, hour, 3600) > LIMITS.wakePerIpHour) return fail(env, 429, 'rate_limited', { retryAfter: 3600 - (nowS() % 3600) }, cors);
  const raw = await readBody(req, MAX_WAKE_BODY);
  const body = raw === null ? null : parseObject(raw);
  const keys = body ? Object.keys(body) : [];
  if (!body || keys.length !== WAKE_FIELDS.length || !WAKE_FIELDS.every((f) => keys.includes(f))) return fail(env, 400, 'bad_request', {}, cors);
  const { slug, kid, ts, nonce, sig } = body as { slug: unknown; kid: unknown; ts: unknown; nonce: unknown; sig: unknown };
  if (typeof slug !== 'string' || !SLUG_RE.test(slug) || typeof kid !== 'string' || !KID_RE.test(kid) || !Number.isInteger(ts)
    || typeof nonce !== 'string' || !NONCE_RE.test(nonce) || typeof sig !== 'string' || sig.length > 128) return fail(env, 400, 'bad_request', {}, cors);
  // The answer is readable only by the slug's own address.
  if (origin === `https://${slug}.${env.ZONE_NAME}`) cors = { ...cors, 'Access-Control-Allow-Origin': origin };
  const dev = await env.DB.prepare("SELECT d.keys FROM devices d JOIN macs m ON m.slug = d.slug WHERE d.slug = ?1 AND m.status = 'active'").bind(slug).first<{ keys: string }>();
  let list: Array<{ kid: string; jwk: P256Jwk }> = [];
  try { list = dev ? JSON.parse(dev.keys) : []; } catch { list = []; }
  const key = list.find((k) => k.kid === kid);
  if (!key) return fail(env, 403, 'not_paired', {}, cors);
  if (!(await verifyP256(key.jwk, wakeString(slug, kid, ts as number, nonce), sig))) return fail(env, 401, 'bad_signature', {}, cors);
  if (Math.abs(nowS() - (ts as number)) > SIG_SKEW_S) return fail(env, 400, 'clock_skew', {}, cors);
  if (!(await takeNonce(env, `w:${nonce}`))) return fail(env, 409, 'replay', {}, cors);
  // Only verified wakes count toward the slug's limits: a stranger cannot spend them.
  const minute = String(Math.floor(nowS() / 60));
  if (await hit(env, `wake-slug:${slug}`, minute, 120) > LIMITS.wakePerSlugMinute) return fail(env, 429, 'rate_limited', { retryAfter: 60 - (nowS() % 60) }, cors);
  if (await hit(env, `wake-day:${slug}`, dayOf(), 86400) > LIMITS.wakePerSlugDay) return fail(env, 429, 'rate_limited', { retryAfter: secondsToUtcMidnight() }, cors);
  const res = await env.MAC_BOX.get(env.MAC_BOX.idFromName(slug)).fetch('https://box/wake', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, kid, ts, nonce, sig }),
  });
  const out = await res.json<{ result?: string; error?: EdgeErrorCode }>();
  if (res.status === 200 && typeof out.result === 'string') return json(200, { result: out.result }, cors);
  return fail(env, res.status === 409 ? 409 : 504, out.error === 'mac_offline' ? 'mac_offline' : 'no_ack', {}, cors);
}

// ─── Admin ──────────────────────────────────────────────────────────────────

function bearer(req: Request): string {
  const h = req.headers.get('Authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7) : '';
}

async function ban(env: Env, req: Request): Promise<Response> {
  if (!(await safeEqual(bearer(req), env.ADMIN_KEY))) return fail(env, 401, 'unauthorized');
  const raw = await readBody(req, 1024);
  const slug = raw ? parseObject(raw)?.slug : undefined;
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return fail(env, 400, 'bad_request');
  const row = await env.DB.prepare('SELECT slug FROM macs WHERE slug = ?1').bind(slug).first();
  if (!row) return fail(env, 404, 'unknown_slug');
  try { await retire(env, slug, 'banned'); } catch (e) { if (e instanceof CfError) return fail(env, 502, 'cf_error'); throw e; }
  return json(204, null);
}

async function stats(env: Env, req: Request): Promise<Response> {
  if (!(await safeEqual(bearer(req), env.STATS_KEY))) return fail(env, 401, 'unauthorized');
  const day = dayOf();
  const rows = (await env.DB.prepare('SELECT code, n FROM counters WHERE day = ?1').bind(day).all<{ code: string; n: number }>()).results ?? [];
  return json(200, {
    day,
    counters: Object.fromEntries(rows.map((r) => [r.code, r.n])),
    liveLeases: await liveLeaseCount(env),
    // D11: records held per pool (`hosts_full_base` / `hosts_full_apps` counters name each refusal).
    hosts: await hostCounts(env),
    registrationsToday: await peek(env, 'register:global', day),
  });
}

// ─── Entry ──────────────────────────────────────────────────────────────────

async function route(env: Env, req: Request): Promise<Response> {
  const url = new URL(req.url);
  const host = url.hostname.toLowerCase();
  if (host === env.ZONE_NAME) {
    if (req.method === 'GET' && url.pathname === '/') {
      return new Response(apexPage(env.ZONE_NAME), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Referrer-Policy': 'no-referrer' } });
    }
    return new Response('Not found', { status: 404 });
  }
  const p = url.pathname;
  const m = req.method;
  // `hosts`: this build serves App hosts (`PUT /v1/lease/hosts`). A Mac whose lease came from an older
  // edge reads it to learn the redeploy happened and asks for its App hosts again. `routes`: this
  // build takes up to APP_KEYS_MAX keys and answers `routed` + `allowance` (zero-record routing).
  if (m === 'GET' && p === '/v1/health') return json(200, { ok: true, v: EDGE_API_VERSION, hosts: true, routes: true });
  if (m === 'POST' && p === '/v1/register') return register(env, req);
  if (m === 'POST' && p === '/v1/lease') return lease(env, req);
  if (m === 'DELETE' && p === '/v1/lease') return unlease(env, req);
  if (m === 'PUT' && p === '/v1/lease/hosts') return leaseHosts(env, req);
  if (m === 'POST' && p === '/v1/devices') return devices(env, req);
  if (m === 'POST' && p === '/v1/release') return release(env, req);
  if (m === 'GET' && p === '/v1/box') return box(env, req, url);
  if (m === 'OPTIONS' && p === '/v1/wake') return wakePreflight(env, req);
  if (m === 'POST' && p === '/v1/wake') return wake(env, req);
  if (m === 'POST' && p === '/v1/admin/ban') return ban(env, req);
  if (m === 'GET' && p === '/v1/admin/stats') return stats(env, req);
  return fail(env, 404, 'not_found');
}

/** C1: the edge's own API lives on the apex and `edge.<zone>` only. */
function isApiHost(env: Env, req: Request): boolean {
  const host = new URL(req.url).hostname.toLowerCase();
  return host === env.ZONE_NAME || host === `edge.${env.ZONE_NAME}`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // S1: a user-content host never reaches scrub, the API router or D1; its request goes on as is.
    if (!isApiHost(env, request)) return routeHost(request, env);
    return route(env, scrub(request));
  },
  async scheduled(_c: ScheduledController, env: Env): Promise<void> {
    await prune(env);
    await reapOrphans(env);
  },
} satisfies ExportedHandler<Env>;
