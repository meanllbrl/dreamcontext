import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import { LeaseRefused, deleteLease, leaseHostname, reapOrphans } from '../src/lease.js';
import { ban, cfControl, cfState, freshIp, newPhone, nowS, publishPhones, registeredMac, seedRate, signedCall, stats, today } from './helpers.js';

interface Grant { leaseId: string; hostname: string; accountTag: string; tunnelId: string; tunnelSecret: string }

async function takeLease(mac: Awaited<ReturnType<typeof registeredMac>>, ip?: string): Promise<Response> {
  return signedCall(mac, 'POST', '/v1/lease', {}, ip ? { ip } : {});
}

describe('lease (AC2, AC10, AC11)', () => {
  it('creates the tunnel, then the proxied CNAME to it, and returns the secret once', async () => {
    const mac = await registeredMac();
    const r = await takeLease(mac);
    expect(r.status).toBe(200);
    const g = await r.json<Grant>();
    expect(g.hostname).toBe(`${mac.slug}.dreamcontext.app`);
    expect(g.accountTag).toBe('acct-test');
    const s = await cfState();
    const t = s.tunnels.find((x) => x.id === g.tunnelId)!;
    expect(t.name).toBe(`dc-${mac.slug}-${g.leaseId}`);
    expect(t.config_src).toBe('local');
    expect(t.secret).toBe(g.tunnelSecret);
    const rec = s.records.find((x) => x.name === g.hostname)!;
    expect(rec).toMatchObject({ type: 'CNAME', content: `${g.tunnelId}.cfargotunnel.com`, proxied: true, comment: `dc-lease:${g.leaseId}` });
    const ops = s.calls.map((c) => `${c.method} ${c.path.replace(/\/[^/]+$/, '')}`);
    // The record lands through the one DNS batch call, after the tunnel exists.
    expect(ops.indexOf('POST /client/v4/zones/zone-test/dns_records')).toBeGreaterThan(-1);
    expect(ops.indexOf('POST /client/v4/accounts/acct-test')).toBeLessThan(ops.indexOf('POST /client/v4/zones/zone-test/dns_records'));
    // The secret is never stored in D1.
    const row = await env.DB.prepare('SELECT * FROM leases WHERE slug = ?1').bind(mac.slug).first<Record<string, unknown>>();
    expect(JSON.stringify(row)).not.toContain(g.tunnelSecret);
  });

  it('DELETE /v1/lease removes the record, then the tunnel', async () => {
    const mac = await registeredMac();
    const g = await (await takeLease(mac)).json<Grant>();
    const before = (await cfState()).calls.length;
    const t0 = Date.now();
    expect((await signedCall(mac, 'DELETE', '/v1/lease', { leaseId: g.leaseId })).status).toBe(204);
    expect(Date.now() - t0).toBeLessThan(5000);
    const s = await cfState();
    const ops = s.calls.slice(before).map((c) => c.path);
    const recIdx = ops.findIndex((p) => p.includes('/dns_records/'));
    const tunIdx = ops.findIndex((p) => p.endsWith(`/cfd_tunnel/${g.tunnelId}`));
    expect(recIdx).toBeGreaterThanOrEqual(0);
    expect(tunIdx).toBeGreaterThan(recIdx);
    expect(s.records.find((x) => x.name === g.hostname)).toBeUndefined();
    expect(s.tunnels.find((x) => x.id === g.tunnelId)?.deleted).toBe(true);
    expect(await env.DB.prepare('SELECT 1 FROM leases WHERE slug = ?1').bind(mac.slug).first()).toBeNull();
  });

  it('a stale Return (old leaseId) never deletes the newer lease', async () => {
    const mac = await registeredMac();
    const g1 = await (await takeLease(mac)).json<Grant>();
    const g2 = await (await takeLease(mac)).json<Grant>();
    expect(g2.leaseId).not.toBe(g1.leaseId);
    const s1 = await cfState();
    // The new lease deleted the old one first.
    expect(s1.tunnels.find((x) => x.id === g1.tunnelId)?.deleted).toBe(true);
    expect(s1.records.filter((x) => x.name === g2.hostname)).toHaveLength(1);
    expect((await signedCall(mac, 'DELETE', '/v1/lease', { leaseId: g1.leaseId })).status).toBe(204);
    const s2 = await cfState();
    expect(s2.tunnels.find((x) => x.id === g2.tunnelId)?.deleted).toBe(false);
  });

  it('refuses every hostname that is not a registered slug label', () => {
    for (const bad of ['', '*', 'edge', 'www', 'abcdefghij.evil', 'ABCDEFGHIJ', 'abcdefgh1j']) {
      expect(() => leaseHostname(env, bad)).toThrow(LeaseRefused);
    }
    expect(leaseHostname(env, 'abcdefghij')).toBe('abcdefghij.dreamcontext.app');
  });

  it('the 4th live lease from one /24 is refused; another /24 is fine', async () => {
    const net = `203.0.${Math.floor(Math.random() * 200) + 20}`;
    const macs = await Promise.all([1, 2, 3, 4].map(() => registeredMac()));
    for (let i = 0; i < 3; i++) expect((await takeLease(macs[i], `${net}.${10 + i}`)).status).toBe(200);
    const r = await takeLease(macs[3], `${net}.99`);
    expect(r.status).toBe(429);
    expect((await r.json<{ error: string }>()).error).toBe('rate_limited');
    expect((await takeLease(macs[3], freshIp())).status).toBe(200);
    // A Mac renewing its own lease is not counted against itself.
    expect((await takeLease(macs[0], `${net}.10`)).status).toBe(200);
  });

  it('the 61st lease of a slug in a day is 429', async () => {
    const mac = await registeredMac();
    await seedRate(`lease:${mac.slug}`, today(), 60);
    const r = await takeLease(mac);
    expect(r.status).toBe(429);
    expect((await r.json<{ error: string }>()).error).toBe('rate_limited');
  });

  it('answers edge_full at 150 live base records (and counts it)', async () => {
    const seeded = Array.from({ length: 150 }, (_, i) => `seed${String(i).padStart(6, '0')}`);
    await env.DB.batch(seeded.flatMap((slug, i) => [
      env.DB.prepare("INSERT INTO macs (slug, pub, status, created_at) VALUES (?1, ?2, 'active', ?3)").bind(slug, `seedpub${i}`, nowS()),
      env.DB.prepare('INSERT INTO leases (slug, lease_id, tunnel_id, record_id, net, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(slug, `seedlease${String(i).padStart(7, '0')}`, `seedtunnel${i}`, `seedrec${i}`, `net${i}`, nowS()),
      env.DB.prepare("INSERT INTO lease_hosts (label, slug, lease_id, record_id, pool, created_at) VALUES (?1, ?1, ?2, ?3, 'base', ?4)").bind(slug, `seedlease${String(i).padStart(7, '0')}`, `seedrec${i}`, nowS()),
    ]));
    try {
      const mac = await registeredMac();
      const r = await takeLease(mac);
      expect(r.status).toBe(503);
      expect(await r.json<{ error: string; pool: string }>()).toEqual({ error: 'edge_full', pool: 'base' });
      const st = await (await stats()).json<{ counters: Record<string, number>; liveLeases: number }>();
      expect(st.counters.edge_full).toBeGreaterThanOrEqual(1);
      expect(st.counters.hosts_full_base).toBeGreaterThanOrEqual(1);
      expect(st.liveLeases).toBeGreaterThanOrEqual(150);
    } finally {
      await env.DB.batch(seeded.flatMap((slug) => [
        env.DB.prepare('DELETE FROM lease_hosts WHERE slug = ?1').bind(slug),
        env.DB.prepare('DELETE FROM leases WHERE slug = ?1').bind(slug),
        env.DB.prepare('DELETE FROM macs WHERE slug = ?1').bind(slug),
      ]));
    }
  });

  it('a failed record create deletes the tunnel it just made', async () => {
    const mac = await registeredMac();
    await cfControl('__fail', { op: 'dns_create', status: 500 });
    const r = await takeLease(mac);
    expect(r.status).toBe(502);
    expect((await r.json<{ error: string }>()).error).toBe('cf_error');
    const s = await cfState();
    expect(s.tunnels.filter((t) => t.name.startsWith(`dc-${mac.slug}-`)).every((t) => t.deleted)).toBe(true);
    expect(await env.DB.prepare('SELECT 1 FROM leases WHERE slug = ?1').bind(mac.slug).first()).toBeNull();
  });

  it('a record a cut lease left on the slug\'s hostname never blocks the slug: the next lease clears it (a non-lease record there is never deleted)', async () => {
    const mac = await registeredMac();
    const host = `${mac.slug}.dreamcontext.app`;
    // A run cut after its CNAME landed but before its row: a lease record with no row.
    await cfControl('__seed', { kind: 'record', name: host, comment: 'dc-lease:0123456789abcdef' });
    const r = await takeLease(mac);
    expect(r.status).toBe(200);
    const g = await r.json<Grant>();
    const recs = (await cfState()).records.filter((x) => x.name === host);
    expect(recs).toHaveLength(1);
    expect(recs[0].comment).toBe(`dc-lease:${g.leaseId}`);

    // Something that is not a lease record on that name is left alone (the create then fails closed).
    const other = await registeredMac();
    const otherHost = `${other.slug}.dreamcontext.app`;
    await cfControl('__seed', { kind: 'record', name: otherHost, comment: 'owner record' });
    expect((await takeLease(other)).status).toBe(502);
    expect((await cfState()).records.find((x) => x.name === otherHost)?.comment).toBe('owner record');
  });
});

describe('the cron and G1 (AC10, AC17)', () => {
  it('never touches records or tunnels it did not lease', async () => {
    for (const name of ['dreamcontext.app', 'edge.dreamcontext.app', '*.dreamcontext.app', 'otherslug2.dreamcontext.app']) {
      await cfControl('__seed', { kind: 'record', name });
    }
    await cfControl('__seed', { kind: 'tunnel', name: 'dc-park' });
    await cfControl('__seed', { kind: 'tunnel', name: 'owner-own-tunnel' });
    await cfControl('__seed', { kind: 'tunnel', name: 'dc-abcdefghij-0123456789abcdef' });
    const mac = await registeredMac();
    const g = await (await takeLease(mac)).json<Grant>();
    // Make the lease an orphan: zero connections seen 15 minutes ago.
    await env.DB.prepare('UPDATE leases SET zero_seen_at = ?1 WHERE slug = ?2').bind(nowS() - 15 * 60, mac.slug).run();
    await deleteLease(env, 'otherslug2');
    await reapOrphans(env);
    const s = await cfState();
    for (const name of ['dreamcontext.app', 'edge.dreamcontext.app', '*.dreamcontext.app', 'otherslug2.dreamcontext.app']) {
      expect(s.records.find((r) => r.name === name)).toBeDefined();
    }
    for (const name of ['dc-park', 'owner-own-tunnel', 'dc-abcdefghij-0123456789abcdef']) {
      expect(s.tunnels.find((t) => t.name === name)?.deleted).toBe(false);
    }
    expect(s.tunnels.find((t) => t.id === g.tunnelId)?.deleted).toBe(true);
    expect(s.records.find((r) => r.name === g.hostname)).toBeUndefined();
    // Every write the edge made targeted only the leased slug's own ids.
    const writes = s.calls.filter((c) => c.method !== 'GET');
    for (const w of writes) {
      if (w.method === 'POST' && w.path.endsWith('/dns_records')) expect(w.body?.name).toBe(g.hostname);
    }
  });

  it('a tunnel a cut lease left behind (no row) is reaped once old enough, only for a registered slug, never a young or connected one', async () => {
    const mac = await registeredMac();
    const old = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const young = new Date().toISOString();
    await cfControl('__seed', { kind: 'tunnel', name: `dc-${mac.slug}-aaaaaaaaaaaaaaaa`, created_at: old });
    await cfControl('__seed', { kind: 'tunnel', name: `dc-${mac.slug}-bbbbbbbbbbbbbbbb`, created_at: young });
    await cfControl('__seed', { kind: 'tunnel', name: `dc-${mac.slug}-cccccccccccccccc`, created_at: old });
    await cfControl('__connect', { name: `dc-${mac.slug}-cccccccccccccccc`, n: 1 });
    await cfControl('__seed', { kind: 'tunnel', name: 'dc-zzzzzzzzzz-dddddddddddddddd', created_at: old });
    const g = await (await takeLease(mac)).json<Grant>();
    await reapOrphans(env);
    const s = await cfState();
    const deleted = (name: string) => s.tunnels.find((t) => t.name === name)?.deleted;
    expect(deleted(`dc-${mac.slug}-aaaaaaaaaaaaaaaa`)).toBe(true);
    expect(deleted(`dc-${mac.slug}-bbbbbbbbbbbbbbbb`)).toBe(false);
    expect(deleted(`dc-${mac.slug}-cccccccccccccccc`)).toBe(false);
    expect(deleted('dc-zzzzzzzzzz-dddddddddddddddd')).toBe(false);
    // The live lease (held by its row) is untouched by the leftover sweep.
    expect(s.tunnels.find((t) => t.id === g.tunnelId)?.deleted).toBe(false);
  });

  it('reaps only after zero connections on two checks 15 minutes apart, and a connection resets it', async () => {
    const mac = await registeredMac();
    const g = await (await takeLease(mac)).json<Grant>();
    await reapOrphans(env);
    let row = await env.DB.prepare('SELECT zero_seen_at FROM leases WHERE slug = ?1').bind(mac.slug).first<{ zero_seen_at: number | null }>();
    expect(row?.zero_seen_at).not.toBeNull();
    await reapOrphans(env); // a second check right away: too soon
    expect((await cfState()).tunnels.find((t) => t.id === g.tunnelId)?.deleted).toBe(false);
    await cfControl('__connect', { id: g.tunnelId, n: 2 });
    await reapOrphans(env);
    row = await env.DB.prepare('SELECT zero_seen_at FROM leases WHERE slug = ?1').bind(mac.slug).first<{ zero_seen_at: number | null }>();
    expect(row?.zero_seen_at).toBeNull();
  });

  it('counts a park-tunnel connection and a Cloudflare failure in stats', async () => {
    await cfControl('__seed', { kind: 'tunnel', name: 'dc-park' });
    await cfControl('__connect', { name: 'dc-park', n: 1 });
    const res = await reapOrphans(env);
    expect(res.parkConnected).toBe(true);
    const mac = await registeredMac();
    await cfControl('__fail', { op: 'tunnel_create', status: 500 });
    expect((await takeLease(mac)).status).toBe(502);
    const st = await (await stats()).json<{ counters: Record<string, number> }>();
    expect(st.counters.park_connected).toBeGreaterThanOrEqual(1);
    expect(st.counters.cf_error).toBeGreaterThanOrEqual(1);
  });

  it('the scheduled handler prunes and reaps without throwing', async () => {
    const ctrl = { scheduledTime: Date.now(), cron: '*/15 * * * *', noRetry() {} } as unknown as ScheduledController;
    await expect(worker.scheduled(ctrl, env)).resolves.toBeUndefined();
  });
});

describe('admin (AC17, ban)', () => {
  it('stats refuses ADMIN_KEY and no key', async () => {
    expect((await stats(env.ADMIN_KEY)).status).toBe(401);
    expect((await SELF.fetch('https://edge.dreamcontext.app/v1/admin/stats')).status).toBe(401);
    expect((await stats()).status).toBe(200);
  });

  it('ban needs ADMIN_KEY, deletes the lease and refuses every later call; unknown slug is 404', async () => {
    const mac = await registeredMac();
    const g = await (await takeLease(mac)).json<Grant>();
    expect((await publishPhones(mac, [await newPhone()])).status).toBe(204);
    expect((await ban(mac.slug!, env.STATS_KEY)).status).toBe(401);
    expect((await ban(mac.slug!)).status).toBe(204);
    const s = await cfState();
    expect(s.tunnels.find((t) => t.id === g.tunnelId)?.deleted).toBe(true);
    expect(await env.DB.prepare('SELECT 1 FROM devices WHERE slug = ?1').bind(mac.slug).first()).toBeNull();
    const again = await takeLease(mac);
    expect(again.status).toBe(403);
    expect((await again.json<{ error: string }>()).error).toBe('banned');
    expect((await ban('zzzzzzzzzz')).status).toBe(404);
  });

  it('release deletes the lease and the device list', async () => {
    const mac = await registeredMac();
    const g = await (await takeLease(mac)).json<Grant>();
    expect((await publishPhones(mac, [await newPhone()])).status).toBe(204);
    expect((await signedCall(mac, 'POST', '/v1/release', {})).status).toBe(204);
    const s = await cfState();
    expect(s.records.find((r) => r.name === g.hostname)).toBeUndefined();
    expect(await env.DB.prepare('SELECT 1 FROM devices WHERE slug = ?1').bind(mac.slug).first()).toBeNull();
  });
});
