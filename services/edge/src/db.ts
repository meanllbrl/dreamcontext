/** D1 helpers: the clock, rate windows, nonces, alert counters, the day salt and the pool config. */
import { LIMITS, NONCE_TTL_S } from './contract.js';
import { bytesToB64url, randomBytes, sha256Hex } from './crypto.js';
import type { Env } from './env.js';

export const nowS = (): number => Math.floor(Date.now() / 1000);
export const dayOf = (s: number = nowS()): string => new Date(s * 1000).toISOString().slice(0, 10);

/** Count one hit in window `w` of key `k`; returns the count AFTER this hit. */
export async function hit(env: Env, k: string, w: string, ttlS: number): Promise<number> {
  const row = await env.DB.prepare(
    'INSERT INTO rates (k, w, n, expires_at) VALUES (?1, ?2, 1, ?3) ON CONFLICT (k, w) DO UPDATE SET n = n + 1 RETURNING n',
  ).bind(k, w, nowS() + ttlS).first<{ n: number }>();
  return row?.n ?? 1;
}

/** The current count of a window without counting. */
export async function peek(env: Env, k: string, w: string): Promise<number> {
  const row = await env.DB.prepare('SELECT n FROM rates WHERE k = ?1 AND w = ?2').bind(k, w).first<{ n: number }>();
  return row?.n ?? 0;
}

/** Take back one hit (a call that was counted and then refused for another reason). */
export async function unhit(env: Env, k: string, w: string): Promise<void> {
  await env.DB.prepare('UPDATE rates SET n = n - 1 WHERE k = ?1 AND w = ?2 AND n > 0').bind(k, w).run();
}

/** True when the nonce was unseen (and now is seen); false = a replay. */
export async function takeNonce(env: Env, nonce: string): Promise<boolean> {
  const r = await env.DB.prepare('INSERT INTO nonces (nonce, expires_at) VALUES (?1, ?2) ON CONFLICT (nonce) DO NOTHING')
    .bind(nonce, nowS() + NONCE_TTL_S).run();
  return (r.meta?.changes ?? 0) > 0;
}

/** An alert counter: one more `code` today. Never throws (alerting must not break an answer). */
export async function count(env: Env, code: string): Promise<void> {
  try {
    await env.DB.prepare('INSERT INTO counters (code, day, n) VALUES (?1, ?2, 1) ON CONFLICT (code, day) DO UPDATE SET n = n + 1')
      .bind(code.slice(0, 40), dayOf()).run();
  } catch { /* counted nowhere: still answer */ }
}

/** Today's random salt for client hashes (made on first use; old days are pruned by the cron). */
export async function daySalt(env: Env): Promise<string> {
  const day = dayOf();
  const fresh = bytesToB64url(randomBytes(32));
  await env.DB.prepare('INSERT INTO salts (day, salt) VALUES (?1, ?2) ON CONFLICT (day) DO NOTHING').bind(day, fresh).run();
  const row = await env.DB.prepare('SELECT salt FROM salts WHERE day = ?1').bind(day).first<{ salt: string }>();
  return row?.salt ?? fresh;
}

/** The client's address as the edge sees it (Cloudflare sets it; never stored raw). */
export function clientIp(req: Request): string {
  return (req.headers.get('cf-connecting-ip') ?? '').trim().slice(0, 64) || 'unknown';
}

function expandV6(ip: string): string[] | null {
  if (!ip.includes(':')) return null;
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  if (!ip.includes('::') && h.length !== 8) return null;
  const fill = Array(Math.max(0, 8 - h.length - t.length)).fill('0');
  return [...h, ...fill, ...t].map((x) => x.toLowerCase().padStart(4, '0'));
}

/** A network prefix of the client: `v4` /24 or /32-free full, `v6` /48 or /64. */
export function netOf(ip: string, kind: 'lease' | 'register'): string {
  const v6 = expandV6(ip);
  if (v6) return v6.slice(0, kind === 'lease' ? 3 : 4).join(':');
  const parts = ip.split('.');
  if (parts.length === 4) return kind === 'lease' ? parts.slice(0, 3).join('.') : ip;
  return ip;
}

/** The day-salted hash of a client value (what every IP-keyed row stores instead of the IP). */
export async function hashClient(env: Env, value: string): Promise<string> {
  return (await sha256Hex(`${await daySalt(env)}|${value}`)).slice(0, 32);
}

/** The D11 pools and App host ceilings in force: the wrangler.toml vars, else the contract's LIMITS. */
export interface PoolLimits { liveLeasesFull: number; appHostsFull: number; appHostsPerSlug: number; appHostsPerNet: number; hostUpdatesPerSlugDay: number }

const POOL_VARS = {
  liveLeasesFull: 'LIVE_LEASES_FULL',
  appHostsFull: 'APP_HOSTS_FULL',
  appHostsPerSlug: 'APP_HOSTS_PER_SLUG',
  appHostsPerNet: 'APP_HOSTS_PER_NET',
  hostUpdatesPerSlugDay: 'HOST_UPDATES_PER_SLUG_DAY',
} as const satisfies Record<keyof PoolLimits, keyof Env>;

/**
 * Unset = the default. A var that is set but not a positive integer is a deploy mistake: it
 * throws (the request answers 500) instead of silently running on a default. `appHostsPerSlug`
 * never exceeds the contract's, which the Mac cuts its set at.
 */
export function poolLimits(env: Env): PoolLimits {
  const out = {} as PoolLimits;
  for (const [k, name] of Object.entries(POOL_VARS) as Array<[keyof PoolLimits, keyof Env]>) {
    const raw = env[name];
    if (raw === undefined || raw === '') { out[k] = LIMITS[k]; continue; }
    const n = Number(raw);
    if (typeof raw !== 'string' || !/^\d{1,6}$/.test(raw) || n < 1) throw new Error(`edge config: ${name} must be a positive integer`);
    out[k] = n;
  }
  out.appHostsPerSlug = Math.min(out.appHostsPerSlug, LIMITS.appHostsPerSlug);
  return out;
}

/** Housekeeping (the cron): expired nonces, rate windows, old salts. */
export async function prune(env: Env): Promise<void> {
  const now = nowS();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM nonces WHERE expires_at < ?1').bind(now),
    env.DB.prepare('DELETE FROM rates WHERE expires_at < ?1').bind(now),
    env.DB.prepare('DELETE FROM salts WHERE day < ?1').bind(dayOf(now - 2 * 86400)),
  ]);
}
