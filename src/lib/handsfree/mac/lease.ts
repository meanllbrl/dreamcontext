/**
 * The Mac side of a dreamcontext.app lease (D2, C3): a tunnel and its DNS record that exist only
 * while hands-free is on. At a start the edge grants one (`POST /v1/lease`) and we write three
 * store files, all 0600 through the safe store helpers (O_NOFOLLOW, atomic):
 *
 *   lease.json            {leaseId, tunnelId, accountTag, hostname}   (never the secret)
 *   tunnel-lease.json     cloudflared's credentials file (the secret lives only here)
 *   cloudflared-lease.yml the ingress: the phone port, then a 404 catch-all
 *
 * Every Return and every boot recovery calls {@link dropLease}: the edge deletes the record, then
 * the tunnel (best effort, bounded), and the three files go whatever the edge answered.
 */
import { join } from 'node:path';
import { EdgeError, type EdgeClient, type LeaseGrant } from './edge-client.js';
import { macStoreDir, readStoreJson, removeStoreFile, writeStoreText, type EdgeRecord, type MacIdentity } from './identity.js';
import { LEASE_ID_RE } from './edge-contract.js';
import { fixedConfigYaml } from './tunnel.js';

export const LEASE_FILE = 'lease.json';
export const LEASE_CREDENTIALS_FILE = 'tunnel-lease.json';
export const LEASE_CONFIG_FILE = 'cloudflared-lease.yml';

export interface LeaseRecord { leaseId: string; tunnelId: string; accountTag: string; hostname: string }

/** What `startTunnel` needs for a lease run. */
export interface LeaseTunnel { hostname: string; tunnelId: string; credentialsFile: string; configFile: string }

export function leasePaths(home: string): { credentialsFile: string; configFile: string } {
  const dir = macStoreDir(home);
  return { credentialsFile: join(dir, LEASE_CREDENTIALS_FILE), configFile: join(dir, LEASE_CONFIG_FILE) };
}

export function readLeaseRecord(home: string): LeaseRecord | null {
  const r = readStoreJson<Partial<LeaseRecord>>(home, LEASE_FILE);
  if (!r || typeof r.leaseId !== 'string' || !LEASE_ID_RE.test(r.leaseId) || typeof r.tunnelId !== 'string' || !/^[0-9a-f-]{36}$/i.test(r.tunnelId)
    || typeof r.accountTag !== 'string' || typeof r.hostname !== 'string') return null;
  return { leaseId: r.leaseId, tunnelId: r.tunnelId, accountTag: r.accountTag, hostname: r.hostname };
}

/** Write the lease's three files for a phone listener on `phonePort`. */
export function writeLeaseFiles(home: string, grant: LeaseGrant, phonePort: number): LeaseTunnel {
  const paths = leasePaths(home);
  // The config is built (and validated) first: a bad grant writes nothing.
  const yaml = fixedConfigYaml({ hostname: grant.hostname, tunnelId: grant.tunnelId, name: `lease-${grant.leaseId}` }, paths.credentialsFile, phonePort);
  writeStoreText(home, LEASE_FILE, JSON.stringify({ leaseId: grant.leaseId, tunnelId: grant.tunnelId, accountTag: grant.accountTag, hostname: grant.hostname } satisfies LeaseRecord));
  writeStoreText(home, LEASE_CREDENTIALS_FILE, JSON.stringify({ AccountTag: grant.accountTag, TunnelSecret: grant.tunnelSecret, TunnelID: grant.tunnelId }));
  writeStoreText(home, LEASE_CONFIG_FILE, yaml);
  return { hostname: grant.hostname, tunnelId: grant.tunnelId, ...paths };
}

export function removeLeaseFiles(home: string): void {
  for (const f of [LEASE_CREDENTIALS_FILE, LEASE_CONFIG_FILE, LEASE_FILE]) removeStoreFile(home, f);
}

/**
 * A fresh lease for this Mac's address, its files written. A `clock_skew` answer is retried once
 * (D9); any other refusal throws the {@link EdgeError} (the caller falls back to quick).
 */
export async function acquireLease(o: { home: string; client: EdgeClient; identity: MacIdentity; edge: EdgeRecord; phonePort: number }): Promise<LeaseTunnel> {
  let grant: LeaseGrant;
  try {
    grant = await o.client.lease(o.identity, o.edge.slug);
  } catch (e) {
    if (!(e instanceof EdgeError) || e.code !== 'clock_skew') throw e;
    grant = await o.client.lease(o.identity, o.edge.slug);
  }
  if (grant.hostname !== o.edge.hostname) throw new EdgeError('bad_request', 502);
  return writeLeaseFiles(o.home, grant, o.phonePort);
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
