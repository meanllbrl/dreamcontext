/**
 * The Cloudflare API calls the edge makes, and nothing else. Only `lease.ts` calls the writes
 * (G1). A failed call is counted (`cf_auth` for a refused token, `cf_error` otherwise) and never
 * logged with its body or token.
 */
import { LEASE_RECORD_COMMENT_PREFIX } from './contract.js';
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

/** A DNS record as listed; `created_on` (ISO) is what Cloudflare sends, absent in some fakes. */
export interface CfRecord { id: string; name: string; comment?: string | null; created_on?: string }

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

/** A proxied CNAME the batch call creates. */
export interface CnameSpec { name: string; target: string; comment: string }

/**
 * Every DNS change of one invocation in ONE call (C1 subrequest budget): Cloudflare runs the
 * deletes, then the posts, as one transaction, so a delete of a record id that is already gone
 * fails the whole batch (the caller's one retry handles that). Returns the created records' ids
 * by name. A batch with nothing in it makes no call.
 */
export async function dnsBatch(env: Env, deletes: readonly string[], posts: readonly CnameSpec[]): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  if (deletes.length === 0 && posts.length === 0) return ids;
  const r = await call<{ posts?: Array<{ id?: unknown; name?: unknown }> }>(env, 'dns_batch', 'POST', `/zones/${env.ZONE_ID}/dns_records/batch`, {
    deletes: deletes.map((id) => ({ id })),
    posts: posts.map((p) => ({ type: 'CNAME', name: p.name, content: p.target, proxied: true, comment: p.comment, ttl: 1 })),
  });
  const made = Array.isArray(r?.posts) ? r.posts : [];
  for (const m of made) if (typeof m.id === 'string' && typeof m.name === 'string') ids.set(m.name, m.id);
  if (posts.some((p) => !ids.has(p.name))) throw new CfError(500, 'dns_batch');
  return ids;
}

/**
 * Every lease record (`dc-lease:` comment) in one call: those whose name starts with `slug`, or
 * the whole zone's (at most its 200 records) without one. Callers keep only the names that are a
 * slug's own (`<slug>.<zone>`, `<slug>-<key>.<zone>`).
 */
export async function listLeaseRecords(env: Env, slug?: string): Promise<CfRecord[]> {
  const byName = slug === undefined ? '' : `name.startswith=${encodeURIComponent(slug)}&`;
  const q = `${byName}comment.startswith=${encodeURIComponent(LEASE_RECORD_COMMENT_PREFIX)}&match=all&per_page=500`;
  const r = await call<CfRecord[]>(env, 'dns_list', 'GET', `/zones/${env.ZONE_ID}/dns_records?${q}`);
  return Array.isArray(r) ? r : [];
}

/** One page of the account's live tunnels, with their connections. */
export async function listTunnels(env: Env, page: number): Promise<CfTunnel[]> {
  const r = await call<CfTunnel[]>(env, 'tunnel_list', 'GET', `/accounts/${env.ACCOUNT_ID}/cfd_tunnel?is_deleted=false&per_page=100&page=${page}`);
  return Array.isArray(r) ? r : [];
}
