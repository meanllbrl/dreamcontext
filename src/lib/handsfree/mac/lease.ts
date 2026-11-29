/**
 * The Mac's side of a lease (D2, C3): while hands-free is on at the dreamcontext.app address,
 * the edge lends this Mac a fresh Cloudflare tunnel. Its credentials file, `lease.json` (no
 * secret) and the generated `cloudflared-lease.yml` live in the Mac store, 0600, and are deleted
 * at EVERY Return and at boot recovery (T13: a credentials file read from disk dies then).
 */
import { join } from 'node:path';
import type { MacIdentity } from './identity.js';
import { macStoreDir, readStoreJson, removeStoreFile, writeStoreJson } from './identity.js';
import type { EdgeClient, LeaseGrant } from './edge-client.js';
import { LEASE_ID_RE } from './edge-contract.js';

export const LEASE_FILE = 'lease.json';
export const LEASE_CREDENTIALS_FILE = 'lease-tunnel.json';
export const LEASE_CONFIG_FILE = 'cloudflared-lease.yml';

export interface LeaseRecord { leaseId: string; tunnelId: string; accountTag: string; hostname: string }

/** What startTunnel's lease branch needs. */
export interface LeaseTunnel { hostname: string; tunnelId: string; credentialsPath: string; configPath: string }

export function readLeaseRecord(home: string): LeaseRecord | null {
  const r = readStoreJson<LeaseRecord>(home, LEASE_FILE);
  if (!r || typeof r.leaseId !== 'string' || !LEASE_ID_RE.test(r.leaseId) || typeof r.tunnelId !== 'string' || typeof r.hostname !== 'string') return null;
  return r;
}

/** Write the grant's files (the secret only into the cloudflared credentials file). */
export function writeLeaseFiles(home: string, g: LeaseGrant): LeaseTunnel {
  // cloudflared's own credentials format.
  writeStoreJson(home, LEASE_CREDENTIALS_FILE, { AccountTag: g.accountTag, TunnelSecret: g.tunnelSecret, TunnelID: g.tunnelId });
  writeStoreJson(home, LEASE_FILE, { leaseId: g.leaseId, tunnelId: g.tunnelId, accountTag: g.accountTag, hostname: g.hostname } satisfies LeaseRecord);
  const dir = macStoreDir(home);
  return { hostname: g.hostname, tunnelId: g.tunnelId, credentialsPath: join(dir, LEASE_CREDENTIALS_FILE), configPath: join(dir, LEASE_CONFIG_FILE) };
}

export function clearLeaseFiles(home: string): void {
  for (const f of [LEASE_CREDENTIALS_FILE, LEASE_CONFIG_FILE, LEASE_FILE]) removeStoreFile(home, f);
}

/**
 * One run's lease: `acquire` (a clock skew is retried once with the edge's clock moved on by
 * the Mac's own retry) and `release` (best effort: the edge's cron reaps what a lost Return
 * leaves). The files go whatever the edge answers.
 */
export class MacLease {
  private current: LeaseRecord | null = null;

  constructor(private readonly d: { home: string; client: EdgeClient; identity: MacIdentity; slug: string }) {}

  get record(): LeaseRecord | null { return this.current; }

  async acquire(): Promise<LeaseTunnel> {
    let grant: LeaseGrant;
    try {
      grant = await this.d.client.lease(this.d.identity, this.d.slug);
    } catch (e) {
      if ((e as { code?: string }).code !== 'clock_skew') throw e;
      grant = await this.d.client.lease(this.d.identity, this.d.slug);
    }
    const t = writeLeaseFiles(this.d.home, grant);
    this.current = { leaseId: grant.leaseId, tunnelId: grant.tunnelId, accountTag: grant.accountTag, hostname: grant.hostname };
    return t;
  }

  /** Delete the lease at the edge (record, then tunnel), then the local files. Never throws. */
  async release(): Promise<boolean> {
    const rec = this.current ?? readLeaseRecord(this.d.home);
    this.current = null;
    let ok = true;
    if (rec) {
      try { await this.d.client.unlease(this.d.identity, this.d.slug, rec.leaseId); } catch { ok = false; }
    }
    clearLeaseFiles(this.d.home);
    return ok;
  }
}
