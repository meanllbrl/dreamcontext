/**
 * G1/G6: the ONLY module that writes or deletes DNS records and tunnels. Every path (a Mac's lease,
 * its hosts reconcile and Return, release, the ban, the cron's orphan reaper) goes through
 * `writeLease`, `reconcileHosts` and `deleteLease`, which touch nothing but the authenticated
 * slug's own names (`<slug>`, `<slug>-<key>`) and the tunnels its leases row holds, plus the
 * leftovers of a cut lease of a registered slug (a `dc-lease:` record on one of its own names, a
 * `dc-<slug>-…` tunnel no row holds).
 *
 * D11/C1: `lease_hosts` is the source of truth for every record a lease holds, for counting the
 * two pools (base, apps) and for deleting. Every record change of one invocation is ONE call to
 * Cloudflare's DNS batch endpoint, so a 10-App lease, a reconcile and a reaper run each stay inside
 * the subrequest budget.
 */
import { CfError, createTunnel, deleteTunnel, dnsBatch, listLeaseRecords, listTunnels, type CfRecord, type CnameSpec } from './cf.js';
import {
  APP_KEY_RE, LEASE_RECORD_COMMENT_PREFIX, LEASE_TUNNEL_RE, PARK_TUNNEL_NAME, REAP_ZERO_GAP_S, SLUG_RE, appHostLabel, leaseTunnelName,
  type HostPool,
} from './contract.js';
import { bytesToB64, randomBytes, randomId } from './crypto.js';
import { count, nowS, poolLimits } from './db.js';
import type { Env } from './env.js';
import { appAllowance, isRouted } from './route.js';

/** Labels no lease ever writes, whatever a caller sends. */
const RESERVED = new Set(['', '@', '*', 'edge', 'www', 'mail', 'abuse']);

/**
 * `leases.record_id` is `TEXT NOT NULL` (0001); a lease without a base record (`base: false`)
 * stores this there. Nothing reads it as a record id: `lease_hosts` holds the records.
 */
export const NO_BASE_RECORD = '-';

export class LeaseRefused extends Error {
  constructor(readonly code: 'bad_request' | 'rate_limited' | 'edge_full' | 'not_found', readonly pool?: HostPool) {
    super(code);
    this.name = 'LeaseRefused';
  }
}

export interface LeaseRow { slug: string; lease_id: string; tunnel_id: string; record_id: string; net: string; created_at: number; zero_seen_at: number | null }
export interface HostRow { label: string; slug: string; lease_id: string; record_id: string; pool: HostPool; created_at: number }

/** The hosts a Mac asks for: its base record or not, and its App keys (validated, unique). */
export interface HostSet { base: boolean; apps: string[] }

/** What every grant and reconcile answers on top of its record hosts (C2): routed keys and the allowance. */
export interface Routing { routed: string[]; allowance: number }

export interface LeaseGrant extends Routing { leaseId: string; hostname: string; hosts: string[]; accountTag: string; tunnelId: string; tunnelSecret: string }

/**
 * C2: split an asked set. Only the first `allowance` keys are live at all; of those, the routed
 * ones need no record, and the unrouted ones get records for the first `appHostsPerSlug` in asked
 * order. Pools are judged on the record set only.
 */
export function splitAsked(env: Env, slug: string, asked: HostSet): { records: HostSet; routing: Routing } {
  // With routing off (ROUTE_KEYS empty) only records make an App live: the allowance can be no
  // more than they hold, so a Mac never counts on addresses it cannot have.
  const routingOn = (env.ROUTE_KEYS ?? '').trim() !== '';
  const allowance = routingOn ? appAllowance(slug, env) : Math.min(appAllowance(slug, env), poolLimits(env).appHostsPerSlug);
  const within = asked.apps.slice(0, allowance);
  const routed = within.filter((k) => isRouted(appHostLabel(slug, k), env));
  const routedSet = new Set(routed);
  const unrouted = within.filter((k) => !routedSet.has(k)).slice(0, poolLimits(env).appHostsPerSlug);
  return { records: { base: asked.base, apps: unrouted }, routing: { routed, allowance } };
}

/** The one base hostname a slug may own. Throws for anything that is not a registered-slug label. */
export function leaseHostname(env: Env, slug: string): string {
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) throw new LeaseRefused('bad_request');
  return `${slug}.${env.ZONE_NAME}`;
}

/**
 * Parse `{base, apps}` from a request body. `baseDefault` is the value of a missing `base`
 * (`POST /v1/lease`: true) or null when it is required (`PUT /v1/lease/hosts`). Null for anything
 * malformed: a non-boolean base, apps not unique APP_KEY_RE keys, more than `max` (APP_KEYS_MAX),
 * or an empty set (a lease always holds at least one host; with none wanted the Mac drops it).
 */
export function parseHostSet(body: Record<string, unknown>, baseDefault: boolean | null, max: number): HostSet | null {
  const base = body.base === undefined && baseDefault !== null ? baseDefault : body.base;
  if (typeof base !== 'boolean') return null;
  const raw = body.apps === undefined ? [] : body.apps;
  if (!Array.isArray(raw) || raw.length > max) return null;
  if (!raw.every((k): k is string => typeof k === 'string' && APP_KEY_RE.test(k))) return null;
  if (new Set(raw).size !== raw.length) return null;
  if (!base && raw.length === 0) return null;
  return { base, apps: [...raw] };
}

const fqdn = (env: Env, label: string): string => `${label}.${env.ZONE_NAME}`;

/** The labels (with their pool) of a host set, base first then the apps in the order asked. */
function labelsOf(slug: string, set: HostSet): Array<{ label: string; pool: HostPool }> {
  return [
    ...(set.base ? [{ label: slug, pool: 'base' as const }] : []),
    ...set.apps.map((k) => ({ label: appHostLabel(slug, k), pool: 'apps' as const })),
  ];
}

/** G6: a record name this slug may own (its base name or one of its App host names), nothing else. */
function isOwnName(env: Env, slug: string, name: string): boolean {
  if (name === fqdn(env, slug)) return true;
  const prefix = `${slug}-`;
  const suffix = `.${env.ZONE_NAME}`;
  return name.startsWith(prefix) && name.endsWith(suffix) && APP_KEY_RE.test(name.slice(prefix.length, name.length - suffix.length));
}

const isLeaseRecord = (r: CfRecord): boolean => typeof r.comment === 'string' && r.comment.startsWith(LEASE_RECORD_COMMENT_PREFIX);

/** A record with no live row younger than this may be another run's in flight (DNS done, D1 not yet). */
export const IN_FLIGHT_RECORD_S = 120;

/**
 * The race invariant, in one place: of a slug's listed lease records, the ones this run may delete.
 * A record of one of `own` lease ids, or an orphan (its lease has no row) old enough not to be a
 * concurrent run's in flight; NEVER a record of another live lease (a lost race must not take the
 * winner's hosts down).
 */
async function deletableRecords(env: Env, slug: string, listed: CfRecord[], own: ReadonlySet<string>): Promise<CfRecord[]> {
  const live = new Set(((await env.DB.prepare('SELECT lease_id FROM leases WHERE slug = ?1').bind(slug).all<{ lease_id: string }>()).results ?? []).map((r) => r.lease_id));
  const now = Date.now();
  return listed.filter((r) => {
    if (!isLeaseRecord(r)) return false;
    const id = (r.comment as string).slice(LEASE_RECORD_COMMENT_PREFIX.length);
    if (own.has(id)) return true;
    if (live.has(id)) return false;
    const born = r.created_on ? Date.parse(r.created_on) : Number.NaN;
    return !(Number.isFinite(born) && now - born < IN_FLIGHT_RECORD_S * 1000);
  });
}

export async function leaseOf(env: Env, slug: string): Promise<LeaseRow | null> {
  return env.DB.prepare('SELECT * FROM leases WHERE slug = ?1').bind(slug).first<LeaseRow>();
}

async function hostRowsOf(env: Env, slug: string): Promise<HostRow[]> {
  return (await env.DB.prepare('SELECT * FROM lease_hosts WHERE slug = ?1').bind(slug).all<HostRow>()).results ?? [];
}

/** The base and App records every OTHER slug holds, and the App records of other slugs on `net`. */
async function poolCounts(env: Env, slug: string, net: string): Promise<{ base: number; apps: number; appsOnNet: number }> {
  const [pools, onNet] = await env.DB.batch<{ pool?: string; n: number }>([
    env.DB.prepare('SELECT pool, COUNT(*) AS n FROM lease_hosts WHERE slug != ?1 GROUP BY pool').bind(slug),
    env.DB.prepare("SELECT COUNT(*) AS n FROM lease_hosts h JOIN leases l ON l.slug = h.slug WHERE h.pool = 'apps' AND l.net = ?1 AND h.slug != ?2").bind(net, slug),
  ]);
  const by = new Map((pools.results ?? []).map((r) => [r.pool, r.n]));
  return { base: by.get('base') ?? 0, apps: by.get('apps') ?? 0, appsOnNet: onNet.results?.[0]?.n ?? 0 };
}

type PoolVerdict = { base: 'ok' | 'full'; apps: 'ok' | 'full' | 'net' };

/**
 * D11: may this slug hold `set`, given what it holds now? A base record is decided on the base
 * pool only (App hosts never take a base slot); App hosts on the App pool and the per-net ceiling,
 * and only when the slug's App count GROWS (keeping or shrinking is never refused, even past a
 * lowered limit).
 */
async function judgePools(env: Env, slug: string, net: string, set: HostSet, held: HostRow[]): Promise<PoolVerdict> {
  const limits = poolLimits(env);
  const c = await poolCounts(env, slug, net);
  const heldBase = held.some((r) => r.pool === 'base');
  const heldApps = held.filter((r) => r.pool === 'apps').length;
  const base = set.base && !heldBase && c.base >= limits.liveLeasesFull ? 'full' : 'ok';
  let apps: PoolVerdict['apps'] = 'ok';
  if (set.apps.length > heldApps) {
    if (c.apps + set.apps.length > limits.appHostsFull) apps = 'full';
    else if (c.appsOnNet + set.apps.length > limits.appHostsPerNet) apps = 'net';
  }
  return { base, apps };
}

/** The refusal of a pool verdict (and its stats counter): the base pool, the App pool, the per-net ceiling. */
async function refuse(env: Env, which: 'base' | 'apps-full' | 'apps-net'): Promise<LeaseRefused> {
  if (which === 'base') { await count(env, 'hosts_full_base'); return new LeaseRefused('edge_full', 'base'); }
  if (which === 'apps-full') { await count(env, 'hosts_full_apps'); return new LeaseRefused('edge_full', 'apps'); }
  return new LeaseRefused('rate_limited', 'apps');
}

/** A batch error worth one retry: Cloudflare refused the batch's content (a stale record id), not the token, the rate or itself. */
const staleBatch = (e: unknown): boolean => e instanceof CfError && e.status >= 400 && e.status < 500 && ![401, 403, 429].includes(e.status);

/**
 * A fresh lease for an ACTIVE slug the caller authenticated. Lists the slug's lease records once
 * (the previous lease's and any a cut run left), makes a new tunnel (new secret, returned once,
 * never stored), then ONE batch deletes every listed record and posts the wanted ones, then the
 * rows land in one D1 batch, then the previous lease's tunnel goes. A base lease whose App hosts
 * do not fit is granted without them; any failure after the tunnel exists deletes what this run
 * made.
 */
export async function writeLease(env: Env, slug: string, net: string, whole: HostSet): Promise<LeaseGrant> {
  const hostname = leaseHostname(env, slug);
  const mac = await env.DB.prepare("SELECT slug FROM macs WHERE slug = ?1 AND status = 'active'").bind(slug).first();
  if (!mac) throw new LeaseRefused('bad_request');
  const { records: asked, routing } = splitAsked(env, slug, whole);
  const old = await leaseOf(env, slug);
  const verdict = await judgePools(env, slug, net, asked, await hostRowsOf(env, slug));
  if (verdict.base === 'full') throw await refuse(env, 'base');
  let set = asked;
  if (verdict.apps !== 'ok') {
    const why = await refuse(env, verdict.apps === 'full' ? 'apps-full' : 'apps-net');
    // A base lease is never refused for its App hosts: it is granted without them.
    if (!asked.base) throw why;
    set = { base: true, apps: [] };
  }
  const wanted = labelsOf(slug, set);
  const listed = (await listLeaseRecords(env, slug)).filter((r) => isLeaseRecord(r) && isOwnName(env, slug, r.name));
  const leaseId = randomId(16);
  const secret = bytesToB64(randomBytes(32));
  const tunnel = await createTunnel(env, leaseTunnelName(slug, leaseId), secret);
  const comment = `${LEASE_RECORD_COMMENT_PREFIX}${leaseId}`;
  let made: Map<string, string> | null = null;
  try {
    // Another lease of this slug landed since we read `old`: we lost, before deleting anything.
    if ((await leaseOf(env, slug))?.lease_id !== old?.lease_id) throw new LeaseRefused('rate_limited');
    const doomed = await deletableRecords(env, slug, listed, new Set(old ? [old.lease_id] : []));
    made = await dnsBatch(env, doomed.map((r) => r.id), wanted.map((w) => ({ name: fqdn(env, w.label), target: `${tunnel.id}.cfargotunnel.com`, comment })));
    const ids = made;
    const rows = wanted.map((w) => ({ ...w, recordId: ids.get(fqdn(env, w.label))! }));
    const base = rows.find((r) => r.pool === 'base');
    const now = nowS();
    const stmts = [
      ...(old ? [env.DB.prepare('DELETE FROM leases WHERE slug = ?1 AND lease_id = ?2').bind(slug, old.lease_id)] : []),
      env.DB.prepare('INSERT INTO leases (slug, lease_id, tunnel_id, record_id, net, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (slug) DO NOTHING')
        .bind(slug, leaseId, tunnel.id, base?.recordId ?? NO_BASE_RECORD, net, now),
      env.DB.prepare('DELETE FROM lease_hosts WHERE slug = ?1 AND lease_id NOT IN (SELECT lease_id FROM leases WHERE slug = ?1)').bind(slug),
      ...rows.map((r) => env.DB.prepare(
        'INSERT INTO lease_hosts (label, slug, lease_id, record_id, pool, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM leases WHERE slug = ?2 AND lease_id = ?3)',
      ).bind(r.label, slug, leaseId, r.recordId, r.pool, now)),
    ];
    const res = await env.DB.batch(stmts);
    // Another lease of this slug landed in between: ours must not outlive the race.
    if ((res[old ? 1 : 0].meta?.changes ?? 0) === 0) throw new LeaseRefused('rate_limited');
  } catch (e) {
    if (made) await dnsBatch(env, [...made.values()], []).catch(() => undefined);
    await deleteTunnel(env, tunnel.id).catch(() => undefined);
    throw e;
  }
  // The previous lease's records are gone and its row replaced. A failure here is counted by
  // cf.ts and the cron's leftover sweep deletes that tunnel (a `dc-<slug>-…` no row holds).
  if (old) await deleteTunnel(env, old.tunnel_id).catch(() => undefined);
  return { leaseId, hostname, hosts: wanted.map((w) => fqdn(env, w.label)), accountTag: env.ACCOUNT_ID, tunnelId: tunnel.id, tunnelSecret: secret, ...routing };
}

/**
 * `PUT /v1/lease/hosts`: reconcile the live lease `leaseId` to exactly `asked`, in ONE batch
 * (deletes and posts). When the batch fails on a stale record id, the slug's lease records are
 * listed once and the batch is rebuilt from what exists and retried once. A refused App set while
 * the base record is being added keeps the base (it is never refused for its App hosts) with the
 * App hosts already held. Returns every record hostname now live, with the routed keys and the
 * allowance (C2).
 */
export async function reconcileHosts(env: Env, slug: string, leaseId: string, whole: HostSet): Promise<{ hosts: string[] } & Routing> {
  leaseHostname(env, slug);
  const { records: asked, routing } = splitAsked(env, slug, whole);
  const lease = await leaseOf(env, slug);
  if (!lease || lease.lease_id !== leaseId) throw new LeaseRefused('not_found');
  const held = await hostRowsOf(env, slug);
  const verdict = await judgePools(env, slug, lease.net, asked, held);
  if (verdict.base === 'full') throw await refuse(env, 'base');
  let set = asked;
  if (verdict.apps !== 'ok') {
    const why = await refuse(env, verdict.apps === 'full' ? 'apps-full' : 'apps-net');
    const addingBase = asked.base && !held.some((r) => r.pool === 'base');
    if (!addingBase) throw why;
    const heldLabels = new Set(held.map((r) => r.label));
    set = { base: true, apps: asked.apps.filter((k) => heldLabels.has(appHostLabel(slug, k))) };
  }
  const wanted = labelsOf(slug, set);
  const wantedNames = new Set(wanted.map((w) => fqdn(env, w.label)));
  const target = `${lease.tunnel_id}.cfargotunnel.com`;
  const comment = `${LEASE_RECORD_COMMENT_PREFIX}${leaseId}`;
  const post = (names: Set<string>): CnameSpec[] => [...wantedNames].filter((n) => !names.has(n)).map((name) => ({ name, target, comment }));

  // Fast path: from the rows. Kept = this lease's rows still wanted; this lease's other rows go. A
  // row of another lease id is never touched here (a newer lease may have landed since `held`).
  let kept = new Map(held.filter((r) => r.lease_id === leaseId && wantedNames.has(fqdn(env, r.label))).map((r) => [fqdn(env, r.label), r.record_id]));
  const deletes = held.filter((r) => r.lease_id === leaseId && !kept.has(fqdn(env, r.label))).map((r) => r.record_id);
  let made: Map<string, string>;
  try {
    made = await dnsBatch(env, deletes, post(new Set(kept.keys())));
  } catch (e) {
    if (deletes.length === 0 || !staleBatch(e)) throw e;
    const listed = (await listLeaseRecords(env, slug)).filter((r) => isLeaseRecord(r) && isOwnName(env, slug, r.name));
    kept = new Map();
    for (const r of listed) if (r.comment === comment && wantedNames.has(r.name) && !kept.has(r.name)) kept.set(r.name, r.id);
    const keptIds = new Set(kept.values());
    const gone = (await deletableRecords(env, slug, listed, new Set([leaseId]))).filter((r) => !keptIds.has(r.id)).map((r) => r.id);
    made = await dnsBatch(env, gone, post(new Set(kept.keys())));
  }
  const rows = wanted.map((w) => {
    const name = fqdn(env, w.label);
    return { ...w, recordId: kept.get(name) ?? made.get(name)! };
  });
  const base = rows.find((r) => r.pool === 'base');
  const now = nowS();
  const res = await env.DB.batch([
    // Only this lease's rows (and rows no live lease holds): never a newer lease's.
    env.DB.prepare('DELETE FROM lease_hosts WHERE slug = ?1 AND (lease_id = ?2 OR lease_id NOT IN (SELECT lease_id FROM leases WHERE slug = ?1))').bind(slug, leaseId),
    ...rows.map((r) => env.DB.prepare(
      'INSERT INTO lease_hosts (label, slug, lease_id, record_id, pool, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM leases WHERE slug = ?2 AND lease_id = ?3)',
    ).bind(r.label, slug, leaseId, r.recordId, r.pool, now)),
    env.DB.prepare('UPDATE leases SET record_id = ?1 WHERE slug = ?2 AND lease_id = ?3').bind(base?.recordId ?? NO_BASE_RECORD, slug, leaseId),
  ]);
  if ((res[res.length - 1].meta?.changes ?? 0) === 0) {
    // The lease was replaced while we worked: what we posted belongs to nobody, so it goes.
    if (made.size) await dnsBatch(env, [...made.values()], []).catch(() => undefined);
    throw new LeaseRefused('not_found');
  }
  return { hosts: rows.map((r) => fqdn(env, r.label)), ...routing };
}

/**
 * Would reconciling `leaseId` to `whole` change nothing? True when the lease is live and its rows
 * are exactly the record set `whole` asks for. The Mac's 15-min refresh re-PUTs an unchanged set;
 * it costs no Cloudflare call and must not spend the slug's host updates of the day.
 */
export async function hostsUnchanged(env: Env, slug: string, leaseId: string, whole: HostSet): Promise<boolean> {
  const lease = await leaseOf(env, slug);
  if (!lease || lease.lease_id !== leaseId) return false;
  const wanted = labelsOf(slug, splitAsked(env, slug, whole).records).map((w) => w.label).sort();
  const held = (await hostRowsOf(env, slug)).filter((r) => r.lease_id === leaseId).map((r) => r.label).sort();
  return wanted.length === held.length && wanted.every((l, i) => l === held[i]);
}

/**
 * Delete leases: EVERY record of each (its `lease_hosts` rows) in ONE batch, then each tunnel,
 * then its row. Only ids the rows hold are deleted; when the batch fails on a stale id, the zone's
 * lease records are listed once and every record of these leases that still exists is deleted in
 * one retry. A tunnel that fails stays with its row (the next run retries it); the first such
 * error is returned with the count of leases fully gone.
 */
async function deleteLeases(env: Env, leases: LeaseRow[]): Promise<{ deleted: number; error: unknown }> {
  if (leases.length === 0) return { deleted: 0, error: null };
  const ids = JSON.stringify(leases.map((l) => l.lease_id));
  const hosts = (await env.DB.prepare('SELECT * FROM lease_hosts WHERE lease_id IN (SELECT value FROM json_each(?1))').bind(ids).all<HostRow>()).results ?? [];
  const deletes = hosts.map((h) => h.record_id);
  try {
    await dnsBatch(env, deletes, []);
  } catch (e) {
    if (deletes.length === 0 || !staleBatch(e)) throw e;
    const ofLease = new Map(leases.map((l) => [`${LEASE_RECORD_COMMENT_PREFIX}${l.lease_id}`, l.slug]));
    const listed = leases.length === 1 ? await listLeaseRecords(env, leases[0].slug) : await listLeaseRecords(env);
    const still = listed.filter((r) => {
      const slug = typeof r.comment === 'string' ? ofLease.get(r.comment) : undefined;
      return slug !== undefined && isOwnName(env, slug, r.name);
    });
    await dnsBatch(env, still.map((r) => r.id), []);
  }
  await env.DB.prepare('DELETE FROM lease_hosts WHERE lease_id IN (SELECT value FROM json_each(?1))').bind(ids).run();
  let deleted = 0;
  let error: unknown = null;
  for (const l of leases) {
    try {
      await deleteTunnel(env, l.tunnel_id);
      await env.DB.prepare('DELETE FROM leases WHERE slug = ?1 AND lease_id = ?2').bind(l.slug, l.lease_id).run();
      deleted++;
    } catch (e) {
      error ??= e;
    }
  }
  return { deleted, error };
}

/**
 * Delete a slug's live lease: every record it holds first, then its tunnel, then the row.
 * `leaseId`, when given, must match (a Mac's stale Return never deletes a newer lease). True when
 * nothing of the lease is left.
 */
export async function deleteLease(env: Env, slug: string, leaseId?: string): Promise<boolean> {
  if (!SLUG_RE.test(slug)) return true;
  const row = await leaseOf(env, slug);
  if (!row) return true;
  if (leaseId !== undefined && row.lease_id !== leaseId) return true;
  const { error } = await deleteLeases(env, [row]);
  if (error) throw error;
  return true;
}

export async function liveLeaseCount(env: Env): Promise<number> {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM leases').first<{ n: number }>();
  return r?.n ?? 0;
}

/** The records of each pool (stats). */
export async function hostCounts(env: Env): Promise<{ base: number; apps: number }> {
  const rows = (await env.DB.prepare('SELECT pool, COUNT(*) AS n FROM lease_hosts GROUP BY pool').all<{ pool: string; n: number }>()).results ?? [];
  const by = new Map(rows.map((r) => [r.pool, r.n]));
  return { base: by.get('base') ?? 0, apps: by.get('apps') ?? 0 };
}

/** The reaper's Cloudflare budget per run (C1: ≤ 40 of the Free plan's 50 subrequests). */
export const REAP_SUBREQUESTS = 40;
/** A tunnel delete: its connections, then the tunnel. */
const TUNNEL_DELETE_COST = 2;
/** The one DNS batch of a run, plus its list and its one retry. */
const DNS_BATCH_RESERVE = 3;
const LIST_MAX_PAGES = 3;

/**
 * The cron (every 15 min): a lease whose tunnel shows zero connections on two checks at least
 * {@link REAP_ZERO_GAP_S} apart is deleted with every record it holds (one DNS batch for all of
 * this run's leases); any connection on the park tunnel is counted as `park_connected` (the alert).
 * The only other tunnels ever touched are a cut lease's leftovers: named `dc-<slug>-<leaseId>` for
 * a slug registered here, held by no row, with no connection, made at least
 * {@link REAP_ZERO_GAP_S} ago. The run caps itself by Cloudflare calls spent
 * ({@link REAP_SUBREQUESTS}), not by a count of leases; what does not fit waits for the next run.
 */
export async function reapOrphans(env: Env): Promise<{ reaped: number; parkConnected: boolean }> {
  const listed = new Map<string, number>();
  const strays: Array<{ id: string; slug: string }> = [];
  let parkConnected = false;
  let complete = false;
  let room = REAP_SUBREQUESTS;
  const now = nowS();
  for (let page = 1; page <= LIST_MAX_PAGES; page++) {
    room--;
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
  const due: LeaseRow[] = [];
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
    if (now - row.zero_seen_at >= REAP_ZERO_GAP_S) due.push(row);
  }
  let reaped = 0;
  const reap: LeaseRow[] = [];
  if (due.length > 0 && room >= DNS_BATCH_RESERVE + TUNNEL_DELETE_COST) {
    room -= DNS_BATCH_RESERVE;
    for (const row of due) {
      if (room < TUNNEL_DELETE_COST) break;
      reap.push(row);
      room -= TUNNEL_DELETE_COST;
    }
    try {
      reaped += (await deleteLeases(env, reap)).deleted;
    } catch { /* counted by cf.ts; the next run retries */ }
  }
  const held = new Set(rows.map((r) => r.tunnel_id));
  for (const s of strays) {
    if (room < TUNNEL_DELETE_COST) break;
    if (held.has(s.id)) continue;
    if (!(await env.DB.prepare('SELECT 1 FROM macs WHERE slug = ?1').bind(s.slug).first())) continue;
    room -= TUNNEL_DELETE_COST;
    try { await deleteTunnel(env, s.id); reaped++; } catch { /* counted by cf.ts; the next run retries */ }
  }
  return { reaped, parkConnected };
}
