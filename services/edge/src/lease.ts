/**
 * G1: the ONLY module that writes or deletes DNS records and tunnels. Every path (a Mac's lease
 * and Return, release, the ban, the cron's orphan reaper) goes through `writeLease` and
 * `deleteLease`, which touch nothing but the authenticated slug's own CNAME and the tunnels its
 * leases table row holds, plus the leftovers of a cut lease of a registered slug (a `dc-lease:`
 * record on its own hostname, a `dc-<slug>-…` tunnel no row holds): see `clearStrayRecords`.
 */
import { createCname, createTunnel, deleteRecord, deleteTunnel, listRecordsByName, listTunnels } from './cf.js';
import { LEASE_TUNNEL_RE, PARK_TUNNEL_NAME, REAP_ZERO_GAP_S, SLUG_RE, leaseTunnelName } from './contract.js';
import { bytesToB64, randomBytes, randomId } from './crypto.js';
import { count, nowS } from './db.js';
import type { Env } from './env.js';

/** Labels no lease ever writes, whatever a caller sends. */
const RESERVED = new Set(['', '@', '*', 'edge', 'www', 'mail', 'abuse']);

export class LeaseRefused extends Error {
  constructor(readonly code: 'bad_request' | 'rate_limited') { super(code); this.name = 'LeaseRefused'; }
}

export interface LeaseRow { slug: string; lease_id: string; tunnel_id: string; record_id: string; net: string; created_at: number; zero_seen_at: number | null }

export interface LeaseGrant { leaseId: string; hostname: string; accountTag: string; tunnelId: string; tunnelSecret: string }

/** The one hostname a slug may own. Throws for anything that is not a registered-slug label. */
export function leaseHostname(env: Env, slug: string): string {
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) throw new LeaseRefused('bad_request');
  return `${slug}.${env.ZONE_NAME}`;
}

export async function leaseOf(env: Env, slug: string): Promise<LeaseRow | null> {
  return env.DB.prepare('SELECT * FROM leases WHERE slug = ?1').bind(slug).first<LeaseRow>();
}

/** The comment every lease record carries; the only records {@link clearStrayRecords} may delete. */
const LEASE_COMMENT_PREFIX = 'dc-lease:';

/**
 * Every object a lease creates stays reachable by a later run, even when the run that made it
 * was cut between two writes (a D1 error, a lost response, a cancelled request): the RECORD's
 * name is the slug's own hostname, so the next lease of the slug deletes any leftover lease
 * record there first (this one); a leftover TUNNEL carries the slug in its name and the cron's
 * {@link reapOrphans} deletes it. Only `dc-lease:` records on the slug's own hostname are
 * touched, never the live row's record (G1).
 */
async function clearStrayRecords(env: Env, slug: string, hostname: string): Promise<void> {
  const live = await leaseOf(env, slug);
  for (const r of await listRecordsByName(env, hostname)) {
    if (r.name !== hostname || typeof r.comment !== 'string' || !r.comment.startsWith(LEASE_COMMENT_PREFIX)) continue;
    if (live && r.id === live.record_id) continue;
    await deleteRecord(env, r.id);
  }
}

/**
 * A fresh lease for an ACTIVE slug the caller authenticated: the previous lease is deleted
 * first, then any record a cut run left on the slug's hostname, then a new tunnel (new secret,
 * made here and returned once, never stored), then its proxied CNAME and its row. Any failure
 * after the tunnel exists deletes what this run made.
 */
export async function writeLease(env: Env, slug: string, net: string): Promise<LeaseGrant> {
  const hostname = leaseHostname(env, slug);
  const mac = await env.DB.prepare("SELECT slug FROM macs WHERE slug = ?1 AND status = 'active'").bind(slug).first();
  if (!mac) throw new LeaseRefused('bad_request');
  await deleteLease(env, slug);
  await clearStrayRecords(env, slug, hostname);
  const leaseId = randomId(16);
  const secret = bytesToB64(randomBytes(32));
  const tunnel = await createTunnel(env, leaseTunnelName(slug, leaseId), secret);
  let recordId: string | null = null;
  try {
    recordId = (await createCname(env, hostname, `${tunnel.id}.cfargotunnel.com`, `${LEASE_COMMENT_PREFIX}${leaseId}`)).id;
    const ins = await env.DB.prepare(
      'INSERT INTO leases (slug, lease_id, tunnel_id, record_id, net, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (slug) DO NOTHING',
    ).bind(slug, leaseId, tunnel.id, recordId, net, nowS()).run();
    // Another lease of this slug landed in between: ours must not outlive the race.
    if ((ins.meta?.changes ?? 0) === 0) throw new LeaseRefused('rate_limited');
  } catch (e) {
    if (recordId) await deleteRecord(env, recordId).catch(() => undefined);
    await deleteTunnel(env, tunnel.id).catch(() => undefined);
    throw e;
  }
  return { leaseId, hostname, accountTag: env.ACCOUNT_ID, tunnelId: tunnel.id, tunnelSecret: secret };
}

/**
 * Delete a slug's live lease: its record first, then its tunnel, then the row. Only the ids the
 * row holds are ever deleted. `leaseId`, when given, must match (a Mac's stale Return never
 * deletes a newer lease). True when nothing of the lease is left.
 */
export async function deleteLease(env: Env, slug: string, leaseId?: string): Promise<boolean> {
  if (!SLUG_RE.test(slug)) return true;
  const row = await leaseOf(env, slug);
  if (!row) return true;
  if (leaseId !== undefined && row.lease_id !== leaseId) return true;
  await deleteRecord(env, row.record_id);
  await deleteTunnel(env, row.tunnel_id);
  await env.DB.prepare('DELETE FROM leases WHERE slug = ?1 AND lease_id = ?2').bind(slug, row.lease_id).run();
  return true;
}

export async function liveLeaseCount(env: Env): Promise<number> {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM leases').first<{ n: number }>();
  return r?.n ?? 0;
}

/** At most this many orphans per run: each costs 3 subrequests, inside the Free plan's 50. */
const REAP_MAX_DELETES = 12;
const LIST_MAX_PAGES = 3;

/**
 * The cron (every 15 min): a lease whose tunnel shows zero connections on two checks at least
 * {@link REAP_ZERO_GAP_S} apart is deleted through {@link deleteLease}; any connection on the
 * park tunnel is counted as `park_connected` (the alert). The only other tunnels ever touched
 * are a cut lease's leftovers (see {@link clearStrayRecords}): named `dc-<slug>-<leaseId>` for a
 * slug registered here, held by no row, with no connection, made at least
 * {@link REAP_ZERO_GAP_S} ago. Anything else is never touched.
 */
export async function reapOrphans(env: Env): Promise<{ reaped: number; parkConnected: boolean }> {
  const listed = new Map<string, number>();
  const strays: Array<{ id: string; slug: string }> = [];
  let parkConnected = false;
  let complete = false;
  const now = nowS();
  for (let page = 1; page <= LIST_MAX_PAGES; page++) {
    const tunnels = await listTunnels(env, page);
    for (const t of tunnels) {
      const conns = Array.isArray(t.connections) ? t.connections.length : 0;
      if (t.name === PARK_TUNNEL_NAME && conns > 0) parkConnected = true;
      const m = LEASE_TUNNEL_RE.exec(t.name);
      if (!m) continue;
      listed.set(t.id, conns);
      const made = typeof t.created_at === 'string' ? Date.parse(t.created_at) / 1000 : NaN;
      if (conns === 0 && Number.isFinite(made) && now - made >= REAP_ZERO_GAP_S) strays.push({ id: t.id, slug: m[1] });
    }
    if (tunnels.length < 100) { complete = true; break; }
  }
  if (parkConnected) await count(env, 'park_connected');
  const rows = (await env.DB.prepare('SELECT * FROM leases').all<LeaseRow>()).results ?? [];
  let reaped = 0;
  const held = new Set(rows.map((r) => r.tunnel_id));
  for (const s of strays) {
    if (reaped >= REAP_MAX_DELETES || held.has(s.id)) continue;
    if (!(await env.DB.prepare('SELECT 1 FROM macs WHERE slug = ?1').bind(s.slug).first())) continue;
    try { await deleteTunnel(env, s.id); reaped++; } catch { /* counted by cf.ts; the next run retries */ }
  }
  for (const row of rows) {
    const conns = listed.get(row.tunnel_id);
    // Not listed on a complete listing = gone on Cloudflare's side: zero connections.
    const zero = conns === 0 || (conns === undefined && complete);
    if (!zero) {
      if (row.zero_seen_at !== null && conns !== undefined) await env.DB.prepare('UPDATE leases SET zero_seen_at = NULL WHERE slug = ?1').bind(row.slug).run();
      continue;
    }
    if (row.zero_seen_at === null) {
      await env.DB.prepare('UPDATE leases SET zero_seen_at = ?1 WHERE slug = ?2 AND lease_id = ?3').bind(now, row.slug, row.lease_id).run();
      continue;
    }
    if (now - row.zero_seen_at >= REAP_ZERO_GAP_S && reaped < REAP_MAX_DELETES) {
      try { await deleteLease(env, row.slug, row.lease_id); reaped++; } catch { /* counted by cf.ts; the next run retries */ }
    }
  }
  return { reaped, parkConnected };
}
