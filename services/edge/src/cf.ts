/**
 * The Cloudflare API calls the edge makes, and nothing else. Only `lease.ts` calls the writes
 * (G1). A failed call is counted (`cf_auth` for a refused token, `cf_error` otherwise) and never
 * logged with its body or token.
 */
import { count } from './db.js';
import type { Env } from './env.js';

export class CfError extends Error {
  constructor(readonly status: number, readonly op: string) { super(`cloudflare ${op} failed (${status})`); this.name = 'CfError'; }
}

export interface CfTunnel {
  id: string;
  name: string;
  status?: string;
  connections?: unknown[];
  deleted_at?: string | null;
  created_at?: string;
}

export interface CfRecord { id: string; name: string; comment?: string | null }

const base = (env: Env): string => (env.CF_API_BASE || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');

/** One Cloudflare call never hangs a request: well under the Mac's 15 s client timeout. */
export const CF_CALL_TIMEOUT_MS = 6000;

async function call<T>(env: Env, op: string, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base(env)}${path}`, {
      method,
      headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(CF_CALL_TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    await count(env, 'cf_error');
    throw new CfError(0, op);
  }
  // A delete of something already gone is the outcome we wanted.
  if (method === 'DELETE' && res.status === 404) return null as T;
  let json: { success?: boolean; result?: T } | null = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !json || json.success === false) {
    await count(env, res.status === 401 || res.status === 403 ? 'cf_auth' : 'cf_error');
    throw new CfError(res.status, op);
  }
  return json.result as T;
}

export async function createTunnel(env: Env, name: string, secretB64: string): Promise<{ id: string }> {
  const r = await call<{ id: string }>(env, 'tunnel_create', 'POST', `/accounts/${env.ACCOUNT_ID}/cfd_tunnel`, { name, tunnel_secret: secretB64, config_src: 'local' });
  if (!r || typeof r.id !== 'string') throw new CfError(500, 'tunnel_create');
  return { id: r.id };
}

/** Its connections first (a connected tunnel cannot be deleted), then the tunnel. */
export async function deleteTunnel(env: Env, id: string): Promise<void> {
  await call(env, 'tunnel_cleanup', 'DELETE', `/accounts/${env.ACCOUNT_ID}/cfd_tunnel/${encodeURIComponent(id)}/connections`);
  await call(env, 'tunnel_delete', 'DELETE', `/accounts/${env.ACCOUNT_ID}/cfd_tunnel/${encodeURIComponent(id)}`);
}

export async function createCname(env: Env, name: string, target: string, comment: string): Promise<{ id: string }> {
  const r = await call<{ id: string }>(env, 'dns_create', 'POST', `/zones/${env.ZONE_ID}/dns_records`, { type: 'CNAME', name, content: target, proxied: true, comment, ttl: 1 });
  if (!r || typeof r.id !== 'string') throw new CfError(500, 'dns_create');
  return { id: r.id };
}

/** The zone's records with exactly this name (a slug's one hostname). */
export async function listRecordsByName(env: Env, name: string): Promise<CfRecord[]> {
  const r = await call<CfRecord[]>(env, 'dns_list', 'GET', `/zones/${env.ZONE_ID}/dns_records?name=${encodeURIComponent(name)}&per_page=50`);
  return Array.isArray(r) ? r : [];
}

export async function deleteRecord(env: Env, id: string): Promise<void> {
  await call(env, 'dns_delete', 'DELETE', `/zones/${env.ZONE_ID}/dns_records/${encodeURIComponent(id)}`);
}

/** One page of the account's live tunnels, with their connections. */
export async function listTunnels(env: Env, page: number): Promise<CfTunnel[]> {
  const r = await call<CfTunnel[]>(env, 'tunnel_list', 'GET', `/accounts/${env.ACCOUNT_ID}/cfd_tunnel?is_deleted=false&per_page=100&page=${page}`);
  return Array.isArray(r) ? r : [];
}
