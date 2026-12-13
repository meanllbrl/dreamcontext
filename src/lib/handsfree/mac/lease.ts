/**
 * The Mac side of a dreamcontext.app lease (D2, C3): a tunnel and its DNS records. The base
 * record is held while hands-free is on or the wake standby runs (a wake then needs no fresh
 * record, which took 60-90 s to route at Cloudflare). At a start the edge grants one (`POST /v1/lease`) and we write three
 * store files, all 0600 through the safe store helpers (O_NOFOLLOW, atomic):
 *
 *   lease.json            {leaseId, tunnelId, accountTag, hostname, hosts}   (never the secret)
 *   tunnel-lease.json     cloudflared's credentials file (the secret lives only here)
 *   cloudflared-lease.yml the ingress: the phone port (only while the base record is live), the
 *                         `*.dreamcontext.app` App host rule (C4), then a 404 catch-all
 *
 * The lease keeper (lease-keeper.ts) is the one caller: a lease now also lives for App hosts with
 * hands-free off (D4); `hostname` is always the base `<slug>` hostname, `hosts` what is live.
 *
 * Every Return and every boot recovery calls {@link dropLease}: the edge deletes the record, then
 * the tunnel (best effort, bounded), and the three files go whatever the edge answered.
 */
import { join } from 'node:path';
import { appHostname, EdgeError, hostsOf, type EdgeClient, type LeaseGrant, type LeaseHostsWant, type Routing } from './edge-client.js';
import { macStoreDir, readStoreJson, readStoreText, removeStoreFile, writeStoreText, type EdgeRecord, type MacIdentity } from './identity.js';
import { LEASE_ID_RE } from './edge-contract.js';
import { fixedConfigYaml } from './tunnel.js';

export const LEASE_FILE = 'lease.json';
export const LEASE_CREDENTIALS_FILE = 'tunnel-lease.json';
export const LEASE_CONFIG_FILE = 'cloudflared-lease.yml';

export interface LeaseRecord { leaseId: string; tunnelId: string; accountTag: string; hostname: string; hosts: string[] }

/** What `startTunnel` needs for a lease run, and the hostnames the edge made live for it. */
export interface LeaseTunnel {
  hostname: string; tunnelId: string; credentialsFile: string; configFile: string; leaseId: string; hosts: string[];
  /** The grant had no `hosts`: an edge built before App hosts granted it (base record only). */
  edgeLacksAppHosts?: true;
  /** The grant's zero-record routing (`routed`, `allowance`), as the edge sent it well-formed. */
  routing?: Routing;
}

/**
 * The hosts live on a lease: its record hosts plus every routed App key's host, the routed part
 * only while the base record is live (a routed key reaches this Mac through the base record's
 * tunnel; plan app-adres-sicaklik C3). `lease.json` and the keeper hold this merged list.
 */
export function withRouted(records: readonly string[], slug: string, baseHostname: string, routed: readonly string[] | undefined): string[] {
  const out = [...records];
  if (!routed?.length || !records.includes(baseHostname)) return out;
  for (const k of routed) { const h = appHostname(slug, k); if (!out.includes(h)) out.push(h); }
  return out;
}

/** An App-hosts-only lease answered by an edge built before App hosts (it granted the base
 *  record only, which was not asked for). The grant is ended; App hosts cannot be had there. */
export class EdgeLacksAppHosts extends Error {
  constructor() { super('edge_lacks_app_hosts'); this.name = 'EdgeLacksAppHosts'; }
}

/** Where cloudflared sends a lease's traffic: the phone listener (base rule, null = none) and the
 *  App host listener (wildcard rule, null = none). */
/** `baseOff`: the base record is held with no phone listener (the standby keeps it so a wake
 *  needs no fresh DNS record): its hostname answers 503, "the Mac is off". */
export interface LeaseIngress { phonePort: number | null; appPort: number | null; baseOff?: boolean; slack?: { host: string; port: number | null } | null }

export function leasePaths(home: string): { credentialsFile: string; configFile: string } {
  const dir = macStoreDir(home);
  return { credentialsFile: join(dir, LEASE_CREDENTIALS_FILE), configFile: join(dir, LEASE_CONFIG_FILE) };
}

export function readLeaseRecord(home: string): LeaseRecord | null {
  const r = readStoreJson<Partial<LeaseRecord>>(home, LEASE_FILE);
  if (!r || typeof r.leaseId !== 'string' || !LEASE_ID_RE.test(r.leaseId) || typeof r.tunnelId !== 'string' || !/^[0-9a-f-]{36}$/i.test(r.tunnelId)
    || typeof r.accountTag !== 'string' || typeof r.hostname !== 'string') return null;
  // A lease.json written before App hosts (no `hosts`) held the base record only.
  const hosts = Array.isArray(r.hosts) && r.hosts.every((h) => typeof h === 'string') ? [...r.hosts] : [r.hostname];
  return { leaseId: r.leaseId, tunnelId: r.tunnelId, accountTag: r.accountTag, hostname: r.hostname, hosts };
}

/** The ingress for a lease whose live records are `hosts`: the base rule only while the base
 *  record is live, the wildcard rule whenever the App host listener is known. */
function ingressYaml(rec: { hostname: string; tunnelId: string; leaseId: string; hosts: readonly string[] }, credentialsFile: string, ingress: LeaseIngress): string {
  const baseHere = rec.hosts.includes(rec.hostname);
  const phonePort = baseHere ? ingress.phonePort : null;
  const slack = ingress.slack && rec.hosts.includes(ingress.slack.host) ? ingress.slack : null;
  return fixedConfigYaml({ hostname: rec.hostname, tunnelId: rec.tunnelId, name: `lease-${rec.leaseId}` }, credentialsFile, phonePort, { appPort: ingress.appPort, baseOff: baseHere && ingress.baseOff === true, slack });
}

/** Write the lease's three files. `ingress` a bare number = the phone port only (as before C4). */
export function writeLeaseFiles(home: string, grant: LeaseGrant, ingress: LeaseIngress | number): LeaseTunnel {
  const paths = leasePaths(home);
  const ing: LeaseIngress = typeof ingress === 'number' ? { phonePort: ingress, appPort: null } : ingress;
  const hosts = grant.hosts ? [...grant.hosts] : [grant.hostname];
  // The config is built (and validated) first: a bad grant writes nothing.
  const yaml = ingressYaml({ ...grant, hosts }, paths.credentialsFile, ing);
  writeStoreText(home, LEASE_FILE, JSON.stringify({ leaseId: grant.leaseId, tunnelId: grant.tunnelId, accountTag: grant.accountTag, hostname: grant.hostname, hosts } satisfies LeaseRecord));
  writeStoreText(home, LEASE_CREDENTIALS_FILE, JSON.stringify({ AccountTag: grant.accountTag, TunnelSecret: grant.tunnelSecret, TunnelID: grant.tunnelId }));
  writeStoreText(home, LEASE_CONFIG_FILE, yaml);
  return { hostname: grant.hostname, tunnelId: grant.tunnelId, leaseId: grant.leaseId, hosts, ...paths };
}

/**
 * A live lease's records changed (`PUT /v1/lease/hosts`) or its ingress did: `lease.json` gets the
 * new `hosts` and the config is rewritten. True when the config text changed (cloudflared reads
 * it only at start, so the caller restarts it).
 */
export function updateLeaseFiles(home: string, rec: LeaseRecord, ingress: LeaseIngress): boolean {
  const paths = leasePaths(home);
  const yaml = ingressYaml(rec, paths.credentialsFile, ingress);
  writeStoreText(home, LEASE_FILE, JSON.stringify({ leaseId: rec.leaseId, tunnelId: rec.tunnelId, accountTag: rec.accountTag, hostname: rec.hostname, hosts: [...rec.hosts] } satisfies LeaseRecord));
  const before = readStoreText(home, LEASE_CONFIG_FILE);
  if (before === yaml) return false;
  writeStoreText(home, LEASE_CONFIG_FILE, yaml);
  return true;
}

/** The `LeaseTunnel` of a lease already on disk (a restart with a new ingress). */
export function leaseTunnelOf(home: string, rec: LeaseRecord): LeaseTunnel {
  return { hostname: rec.hostname, tunnelId: rec.tunnelId, leaseId: rec.leaseId, hosts: [...rec.hosts], ...leasePaths(home) };
}

/**
 * The grant answers what was asked (C1): `hostname` is this Mac's base hostname (also for a
 * `base: false` lease), the base record is live iff it was asked for, and every other live host is
 * one of the asked App hosts (the edge may leave out App hosts that do not fit). Throws a 502
 * `bad_request` {@link EdgeError} otherwise.
 *
 * A grant with no `hosts` comes from an edge built before App hosts: it ignores `apps` and makes
 * exactly the base record live. Asked with the base, that is the base alone (the App hosts left
 * out, as if they did not fit); asked for App hosts only, it holds nothing that was asked:
 * {@link EdgeLacksAppHosts}. Refusing it outright would cost the phone its permanent address
 * whenever an App wants a host.
 */
export function checkGrantHosts(grant: LeaseGrant, edge: EdgeRecord, want: LeaseHostsWant): string[] {
  if (grant.hostname !== edge.hostname) throw new EdgeError('bad_request', 502);
  if (!grant.hosts && !want.base) throw new EdgeLacksAppHosts();
  const hosts = grant.hosts ?? [grant.hostname];
  const asked = new Set(hostsOf(edge.slug, want));
  if (hosts.includes(edge.hostname) !== want.base || !hosts.every((h) => asked.has(h))) throw new EdgeError('bad_request', 502);
  return hosts;
}

export function removeLeaseFiles(home: string): void {
  for (const f of [LEASE_CREDENTIALS_FILE, LEASE_CONFIG_FILE, LEASE_FILE]) removeStoreFile(home, f);
}

/**
 * A fresh lease for this Mac's address, its files written. A `clock_skew` answer is retried once
 * (D9); any other refusal throws the {@link EdgeError} (the caller falls back to quick).
 */
export async function acquireLease(o: { home: string; client: EdgeClient; identity: MacIdentity; edge: EdgeRecord; want: LeaseHostsWant; ingress: LeaseIngress }): Promise<LeaseTunnel> {
  let grant: LeaseGrant;
  try {
    grant = await o.client.lease(o.identity, o.edge.slug, o.want);
  } catch (e) {
    if (!(e instanceof EdgeError) || e.code !== 'clock_skew') throw e;
    grant = await o.client.lease(o.identity, o.edge.slug, o.want);
  }
  let hosts: string[];
  try { hosts = checkGrantHosts(grant, o.edge, o.want); } catch (e) {
    // A grant we refuse is still a live lease at the edge: end it (bounded, best effort).
    // (the client's own timeout bounds it; the edge's reaper ends it otherwise).
    void o.client.unlease(o.identity, o.edge.slug, grant.leaseId).catch((err: unknown) => {
      console.warn(`[handsfree-mac] ending a refused lease grant failed (${err instanceof EdgeError ? err.code : (err as Error).message})`);
    });
    throw e;
  }
  const routing: Routing = { ...(grant.routed ? { routed: grant.routed } : {}), ...(grant.allowance !== undefined ? { allowance: grant.allowance } : {}) };
  const lt = writeLeaseFiles(o.home, { ...grant, hosts: withRouted(hosts, o.edge.slug, o.edge.hostname, grant.routed) }, o.ingress);
  return grant.hosts ? { ...lt, routing } : { ...lt, edgeLacksAppHosts: true };
}

/** Return's budget for the edge's delete (AC2: record and tunnel gone within 5 s). */
export const DROP_LEASE_TIMEOUT_MS = 4_500;

/**
 * End the lease: the edge deletes its record, then its tunnel (best effort, bounded by
 * {@link DROP_LEASE_TIMEOUT_MS}); the local files go in every case. True when the edge confirmed.
 * Nothing to do (no lease file) = true.
 */
export async function dropLease(o: { home: string; client: EdgeClient | null; identity: MacIdentity | null; edge: EdgeRecord | null }): Promise<boolean> {
  const rec = readLeaseRecord(o.home);
  let ok = true;
  if (rec && o.client && o.identity && o.edge) {
    ok = await Promise.race([
      o.client.unlease(o.identity, o.edge.slug, rec.leaseId).then(() => true, () => false),
      new Promise<boolean>((r) => { const t = setTimeout(() => r(false), DROP_LEASE_TIMEOUT_MS); t.unref?.(); }),
    ]);
  } else if (rec) ok = false;
  removeLeaseFiles(o.home);
  return ok;
}
