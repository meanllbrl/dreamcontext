/**
 * C1 / D11 / G6: App hosts on a lease. `POST /v1/lease {base?, apps?}`, the signed
 * `PUT /v1/lease/hosts` reconcile, the two record pools and the App host ceilings, delete by lease,
 * the one-batch subrequest budget (asserted with the fake's call counter) and the batch retry
 * after a stale record id.
 */
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { reapOrphans } from '../src/lease.js';
import { cfControl, cfState, freshIp, nowS, registeredMac, seedRate, signedCall, stats, today, type Mac } from './helpers.js';

// The fake Cloudflare state is reset before each test (apply-migrations.ts); D1's lease rows are
// cleared with it so the pool and per-net counts start from zero.
beforeEach(async () => {
  await env.DB.batch([env.DB.prepare('DELETE FROM lease_hosts'), env.DB.prepare('DELETE FROM leases')]);
});

interface Grant { leaseId: string; hostname: string; hosts: string[]; accountTag: string; tunnelId: string; tunnelSecret: string }

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** A valid App key (APP_KEY_RE) per number. */
const key = (n: number): string => {
  let s = '';
  let v = n;
  for (let i = 0; i < 8; i++) { s = B32[v % 32] + s; v = Math.floor(v / 32); }
  return s;
};
const keys = (from: number, n: number): string[] => Array.from({ length: n }, (_, i) => key(from + i));
const host = (label: string): string => `${label}.dreamcontext.app`;
const appHost = (mac: Mac, k: string): string => host(`${mac.slug}-${k}`);

let netSeq = 0;
/** A /24 no other test uses (per-net counts key on it). */
const freshNet = (): string => `100.${64 + (Math.floor(Date.now() / 1000) % 50)}.${(++netSeq * 37) % 250}`;

const lease = (mac: Mac, body: Record<string, unknown>, ip?: string): Promise<Response> => signedCall(mac, 'POST', '/v1/lease', body, ip ? { ip } : {});
const putHosts = (mac: Mac, body: Record<string, unknown>): Promise<Response> => signedCall(mac, 'PUT', '/v1/lease/hosts', body);

async function calls(): Promise<number> { return (await cfState()).callCount; }
async function batchCalls(since: number): Promise<number> {
  return (await cfState()).calls.slice(since).filter((c) => c.method === 'POST' && c.path.endsWith('/dns_records/batch')).length;
}
async function rowsOf(slug: string): Promise<Array<{ label: string; pool: string; lease_id: string; record_id: string }>> {
  return (await env.DB.prepare('SELECT label, pool, lease_id, record_id FROM lease_hosts WHERE slug = ?1 ORDER BY label').bind(slug).all<{ label: string; pool: string; lease_id: string; record_id: string }>()).results ?? [];
}
async function poolCount(pool: 'base' | 'apps'): Promise<number> {
  return (await env.DB.prepare('SELECT COUNT(*) AS n FROM lease_hosts WHERE pool = ?1').bind(pool).first<{ n: number }>())?.n ?? 0;
}

/** Fill a pool to exactly `total` with rows of no Mac; returns the cleanup. */
async function fillPool(pool: 'base' | 'apps', total: number): Promise<() => Promise<void>> {
  const tag = `fill${Math.random().toString(36).slice(2, 8)}`;
  const need = Math.max(0, total - await poolCount(pool));
  if (need > 0) {
    await env.DB.batch(Array.from({ length: need }, (_, i) => env.DB.prepare(
      'INSERT INTO lease_hosts (label, slug, lease_id, record_id, pool, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
    ).bind(`${tag}${i}`, tag, `${tag}lease`, `${tag}rec${i}`, pool, nowS())));
  }
  return async () => { await env.DB.prepare('DELETE FROM lease_hosts WHERE slug = ?1').bind(tag).run(); };
}

describe('POST /v1/lease with App hosts (C1)', () => {
  it('a 10-App lease: one tunnel, ONE DNS batch with all 11 records, rows for each, within 40 subrequests', async () => {
    const mac = await registeredMac();
    const apps = keys(1000, 10);
    const r = await lease(mac, { apps });
    expect(r.status).toBe(200);
    const g = await r.json<Grant>();
    expect(g.hostname).toBe(host(mac.slug!));
    expect(g.hosts).toEqual([host(mac.slug!), ...apps.map((k) => appHost(mac, k))]);
    const s = await cfState();
    expect(s.callCount).toBeLessThanOrEqual(40);
    expect(await batchCalls(0)).toBe(1);
    for (const name of g.hosts) {
      expect(s.records.find((x) => x.name === name)).toMatchObject({ type: 'CNAME', content: `${g.tunnelId}.cfargotunnel.com`, proxied: true, comment: `dc-lease:${g.leaseId}` });
    }
    const rows = await rowsOf(mac.slug!);
    expect(rows).toHaveLength(11);
    expect(rows.filter((x) => x.pool === 'base').map((x) => x.label)).toEqual([mac.slug]);
    expect(rows.every((x) => x.lease_id === g.leaseId)).toBe(true);
    const lrow = await env.DB.prepare('SELECT record_id FROM leases WHERE slug = ?1').bind(mac.slug).first<{ record_id: string }>();
    expect(lrow?.record_id).toBe(rows.find((x) => x.pool === 'base')!.record_id);
  });

  it('base:false: no base record, `hostname` stays the base hostname, leases.record_id holds the sentinel', async () => {
    const mac = await registeredMac();
    const r = await lease(mac, { base: false, apps: [key(7)] });
    expect(r.status).toBe(200);
    const g = await r.json<Grant>();
    expect(g.hostname).toBe(host(mac.slug!));
    expect(g.hosts).toEqual([appHost(mac, key(7))]);
    expect((await cfState()).records.find((x) => x.name === host(mac.slug!))).toBeUndefined();
    const lrow = await env.DB.prepare('SELECT record_id FROM leases WHERE slug = ?1').bind(mac.slug).first<{ record_id: string }>();
    expect(lrow?.record_id).toBe('-');
  });

  it('a body without base or apps is today\'s base lease', async () => {
    const mac = await registeredMac();
    const g = await (await lease(mac, {})).json<Grant>();
    expect(g.hosts).toEqual([host(mac.slug!)]);
  });

  it('refuses malformed host sets (400)', async () => {
    const mac = await registeredMac();
    for (const body of [
      { base: 'yes' },
      { apps: 'abcdefgh' },
      { apps: ['ABCDEFGH'] },
      { apps: ['abcdefg1'] },
      { apps: ['abcdefgh', 'abcdefgh'] },
      { apps: keys(50, 101) },
      { base: false, apps: [] },
    ]) {
      const r = await lease(mac, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('a new lease deletes every record of the previous one (and a cut run\'s leftover App record) in its one batch', async () => {
    const mac = await registeredMac();
    const g1 = await (await lease(mac, { apps: keys(10, 3) })).json<Grant>();
    // A run cut after its batch but before its rows: a lease record on one of the slug's own names.
    await cfControl('__seed', { kind: 'record', name: appHost(mac, key(99)), comment: 'dc-lease:0123456789abcdef' });
    // Not the slug's own name (not an App key): never touched.
    await cfControl('__seed', { kind: 'record', name: host(`${mac.slug}-notakey1`), comment: 'dc-lease:0123456789abcdef' });
    const before = await calls();
    const g2 = await (await lease(mac, { apps: [key(10)] })).json<Grant>();
    expect(await calls() - before).toBeLessThanOrEqual(40);
    expect(await batchCalls(before)).toBe(1);
    const s = await cfState();
    const own = s.records.filter((x) => x.name.startsWith(`${mac.slug}`)).map((x) => x.name).sort();
    expect(own).toEqual([host(mac.slug!), host(`${mac.slug}-notakey1`), appHost(mac, key(10))].sort());
    expect(s.records.filter((x) => g2.hosts.includes(x.name)).every((x) => x.comment === `dc-lease:${g2.leaseId}`)).toBe(true);
    expect(s.tunnels.find((t) => t.id === g1.tunnelId)?.deleted).toBe(true);
    expect((await rowsOf(mac.slug!)).map((x) => x.lease_id)).toEqual([g2.leaseId, g2.leaseId]);
  });

  it('a fresh record of another lease in flight (r1 lost-race) survives a new lease; an old orphan still goes', async () => {
    const mac = await registeredMac();
    await (await lease(mac, { apps: [key(20)] })).json<Grant>();
    // A racing lease just wrote this record and has not written its row yet: never ours to delete.
    await cfControl('__seed', { kind: 'record', name: appHost(mac, key(21)), comment: 'dc-lease:fedcba9876543210', created_on: new Date().toISOString() });
    // A cut run's leftover from long ago: still reaped.
    await cfControl('__seed', { kind: 'record', name: appHost(mac, key(22)), comment: 'dc-lease:0123456789abcdef', created_on: new Date(Date.now() - 600_000).toISOString() });
    const g2 = await (await lease(mac, { apps: [key(20)] })).json<Grant>();
    const names = (await cfState()).records.map((x) => x.name);
    expect(names).toContain(appHost(mac, key(21)));
    expect(names).not.toContain(appHost(mac, key(22)));
    expect(names).toContain(appHost(mac, key(20)));
    expect((await rowsOf(mac.slug!)).every((x) => x.lease_id === g2.leaseId)).toBe(true);
  });

  it('a failed batch deletes the tunnel it made and leaves the previous lease whole', async () => {
    const mac = await registeredMac();
    const g1 = await (await lease(mac, { apps: [key(1)] })).json<Grant>();
    await cfControl('__fail', { op: 'dns_batch', status: 500 });
    const r = await lease(mac, { apps: [key(2)] });
    expect(r.status).toBe(502);
    const s = await cfState();
    expect(s.tunnels.filter((t) => t.id !== g1.tunnelId && t.name.startsWith(`dc-${mac.slug}-`)).every((t) => t.deleted)).toBe(true);
    expect((await rowsOf(mac.slug!)).every((x) => x.lease_id === g1.leaseId)).toBe(true);
  });
});

describe('PUT /v1/lease/hosts (C1 reconcile)', () => {
  it('reconciles to exactly the set in ONE batch, within 40; an equal set makes no Cloudflare call', async () => {
    const mac = await registeredMac();
    const g = await (await lease(mac, { base: false, apps: keys(200, 4) })).json<Grant>();
    const want = [key(200), key(201), ...keys(300, 8)];
    const before = await calls();
    const r = await putHosts(mac, { leaseId: g.leaseId, base: true, apps: want });
    expect(r.status).toBe(200);
    const { hosts } = await r.json<{ hosts: string[] }>();
    expect(hosts).toEqual([host(mac.slug!), ...want.map((k) => appHost(mac, k))]);
    expect(await calls() - before).toBeLessThanOrEqual(40);
    expect(await batchCalls(before)).toBe(1);
    const s = await cfState();
    const own = s.records.filter((x) => x.name.startsWith(`${mac.slug}`)).map((x) => x.name).sort();
    expect(own).toEqual([...hosts].sort());
    expect(s.records.filter((x) => own.includes(x.name)).every((x) => x.content === `${g.tunnelId}.cfargotunnel.com` && x.comment === `dc-lease:${g.leaseId}`)).toBe(true);
    const rows = await rowsOf(mac.slug!);
    expect(rows.map((x) => x.label).sort()).toEqual(hosts.map((h) => h.split('.')[0]).sort());
    const lrow = await env.DB.prepare('SELECT record_id FROM leases WHERE slug = ?1').bind(mac.slug).first<{ record_id: string }>();
    expect(lrow?.record_id).toBe(rows.find((x) => x.pool === 'base')!.record_id);

    const idle = await calls();
    const again = await putHosts(mac, { leaseId: g.leaseId, base: true, apps: want });
    expect(again.status).toBe(200);
    expect((await again.json<{ hosts: string[] }>()).hosts).toEqual(hosts);
    expect(await calls()).toBe(idle);

    // Dropping the base again puts the sentinel back.
    expect((await putHosts(mac, { leaseId: g.leaseId, base: false, apps: [key(200)] })).status).toBe(200);
    expect((await env.DB.prepare('SELECT record_id FROM leases WHERE slug = ?1').bind(mac.slug).first<{ record_id: string }>())?.record_id).toBe('-');
    expect((await cfState()).records.filter((x) => x.name.startsWith(`${mac.slug}`)).map((x) => x.name)).toEqual([appHost(mac, key(200))]);
  });

  it('retries once after a stale record id: lists the lease\'s records and rebuilds the batch, within 40', async () => {
    const mac = await registeredMac();
    const g = await (await lease(mac, { apps: keys(400, 3) })).json<Grant>();
    // Gone on Cloudflare's side but still in the rows: the first batch's delete of it fails the whole batch.
    await cfControl('__drop', { name: appHost(mac, key(400)) });
    const before = await calls();
    const r = await putHosts(mac, { leaseId: g.leaseId, base: true, apps: [key(401), key(500)] });
    expect(r.status).toBe(200);
    expect(await calls() - before).toBeLessThanOrEqual(40);
    expect(await batchCalls(before)).toBe(2);
    const own = (await cfState()).records.filter((x) => x.name.startsWith(`${mac.slug}`)).map((x) => x.name).sort();
    expect(own).toEqual([host(mac.slug!), appHost(mac, key(401)), appHost(mac, key(500))].sort());
    expect((await rowsOf(mac.slug!)).map((x) => x.label).sort()).toEqual(own.map((n) => n.split('.')[0]).sort());
  });

  it('404 for another lease id, 400 for a malformed body, 429 past hostUpdatesPerSlugDay', async () => {
    const mac = await registeredMac();
    const g = await (await lease(mac, {})).json<Grant>();
    const nf = await putHosts(mac, { leaseId: 'zzzzzzzzzzzzzzzz', base: true, apps: [] });
    expect(nf.status).toBe(404);
    expect((await nf.json<{ error: string }>()).error).toBe('not_found');
    for (const body of [
      { base: true, apps: [] },
      { leaseId: g.leaseId, apps: [] },
      { leaseId: g.leaseId, base: true, apps: keys(1, 101) },
      { leaseId: g.leaseId, base: true, apps: ['nope'] },
      { leaseId: g.leaseId, base: false, apps: [] },
    ]) expect((await putHosts(mac, body)).status, JSON.stringify(body)).toBe(400);
    await seedRate(`hosts:${mac.slug}`, today(), 200);
    // A changed set spends an update; an unchanged one (the Mac's 15-min refresh) never does.
    expect((await putHosts(mac, { leaseId: g.leaseId, base: true, apps: [] })).status).toBe(200);
    const r = await putHosts(mac, { leaseId: g.leaseId, base: true, apps: keys(1, 1) });
    expect(r.status).toBe(429);
    expect((await r.json<{ error: string }>()).error).toBe('rate_limited');
  });

  it('a slug touches only its own names (G6): every record it posts is <slug> or <slug>-<key>', async () => {
    const mac = await registeredMac();
    const g = await (await lease(mac, { apps: [key(3)] })).json<Grant>();
    await putHosts(mac, { leaseId: g.leaseId, base: true, apps: [key(4), key(5)] });
    const posted = (await cfState()).calls
      .filter((c) => c.path.endsWith('/dns_records/batch'))
      .flatMap((c) => ((c.body?.posts ?? []) as Array<{ name: string }>).map((p) => p.name));
    expect(posted.length).toBeGreaterThan(0);
    const own = new RegExp(`^${mac.slug}(-[a-z2-7]{8})?\\.dreamcontext\\.app$`);
    for (const n of posted) expect(n).toMatch(own);
  });
});

describe('the two pools and the App host ceilings (D11)', () => {
  it('App pool full: a base lease is still granted (without its App hosts); Apps-only is 409 apps; growing is refused, shrinking is not', async () => {
    const mac = await registeredMac();
    const held = await (await lease(mac, { base: false, apps: keys(600, 2) })).json<Grant>();
    const cleanup = await fillPool('apps', 40);
    try {
      const other = await registeredMac();
      const r = await lease(other, { apps: [key(700)] });
      expect(r.status).toBe(200);
      expect((await r.json<Grant>()).hosts).toEqual([host(other.slug!)]);

      const third = await registeredMac();
      const r2 = await lease(third, { base: false, apps: [key(701)] });
      expect(r2.status).toBe(409);
      expect(await r2.json()).toEqual({ error: 'edge_full', pool: 'apps' });

      const grow = await putHosts(mac, { leaseId: held.leaseId, base: false, apps: keys(600, 3) });
      expect(grow.status).toBe(409);
      expect(await grow.json()).toEqual({ error: 'edge_full', pool: 'apps' });
      // Adding the base while the App set cannot grow keeps the base and the App hosts already held.
      const addBase = await putHosts(mac, { leaseId: held.leaseId, base: true, apps: [...keys(600, 2), key(650)] });
      expect(addBase.status).toBe(200);
      expect((await addBase.json<{ hosts: string[] }>()).hosts).toEqual([host(mac.slug!), appHost(mac, key(600)), appHost(mac, key(601))]);
      const shrink = await putHosts(mac, { leaseId: held.leaseId, base: true, apps: [key(600)] });
      expect(shrink.status).toBe(200);
      expect((await shrink.json<{ hosts: string[] }>()).hosts).toEqual([host(mac.slug!), appHost(mac, key(600))]);

      const st = await (await stats()).json<{ counters: Record<string, number>; hosts: { base: number; apps: number } }>();
      expect(st.counters.hosts_full_apps).toBeGreaterThanOrEqual(3);
      // 38 filler rows + the 1 App host `mac` kept after shrinking.
      expect(st.hosts.apps).toBe(39);
      expect(st.hosts.apps).toBe(await poolCount('apps'));
    } finally {
      await cleanup();
    }
  });

  it('base pool full: App hosts never need a base slot, a base lease is 503 pool base, adding the base is 409 pool base', async () => {
    const appsOnly = await registeredMac();
    const g = await (await lease(appsOnly, { base: false, apps: [key(800)] })).json<Grant>();
    const cleanup = await fillPool('base', 150);
    try {
      const mac = await registeredMac();
      const ok = await lease(mac, { base: false, apps: [key(801)] });
      expect(ok.status).toBe(200);
      const full = await lease(await registeredMac(), {});
      expect(full.status).toBe(503);
      expect(await full.json()).toEqual({ error: 'edge_full', pool: 'base' });
      const add = await putHosts(appsOnly, { leaseId: g.leaseId, base: true, apps: [key(800)] });
      expect(add.status).toBe(409);
      expect(await add.json()).toEqual({ error: 'edge_full', pool: 'base' });
      expect((await (await stats()).json<{ counters: Record<string, number> }>()).counters.hosts_full_base).toBeGreaterThanOrEqual(2);
    } finally {
      await cleanup();
    }
  });

  it('a full pool does not spend the slug\'s leases of the day', async () => {
    const mac = await registeredMac();
    const cleanup = await fillPool('base', 150);
    try {
      expect((await lease(mac, {})).status).toBe(503);
      const n = await env.DB.prepare('SELECT n FROM rates WHERE k = ?1 AND w = ?2').bind(`lease:${mac.slug}`, today()).first<{ n: number }>();
      expect(n?.n ?? 0).toBe(0);
    } finally {
      await cleanup();
    }
  });

  it('per network: App hosts past appHostsPerNet are 429 (an Apps-only lease) or left out (a base lease)', async () => {
    const net = freshNet();
    const [a, b, c] = await Promise.all([registeredMac(), registeredMac(), registeredMac()]);
    expect((await lease(a, { base: false, apps: keys(900, 6) }, `${net}.1`)).status).toBe(200);
    const gb = await (await lease(b, { apps: keys(910, 4) }, `${net}.2`)).json<Grant>();
    expect(gb.hosts).toHaveLength(5);
    const r = await lease(c, { base: false, apps: [key(920)] }, `${net}.3`);
    expect(r.status).toBe(429);
    expect(await r.json()).toMatchObject({ error: 'rate_limited', pool: 'apps' });
    const rc = await lease(c, { apps: [key(920)] }, `${net}.3`);
    expect(rc.status).toBe(200);
    expect((await rc.json<Grant>()).hosts).toEqual([host(c.slug!)]);
    // Another network is not counted.
    expect((await lease(await registeredMac(), { base: false, apps: [key(921)] }, freshIp())).status).toBe(200);
  });
});

describe('delete by lease and the reaper budget (C1)', () => {
  it('DELETE /v1/lease removes every record of the lease in one batch, then the tunnel', async () => {
    const mac = await registeredMac();
    const g = await (await lease(mac, { apps: keys(1100, 10) })).json<Grant>();
    const before = await calls();
    expect((await signedCall(mac, 'DELETE', '/v1/lease', { leaseId: g.leaseId })).status).toBe(204);
    expect(await calls() - before).toBeLessThanOrEqual(40);
    expect(await batchCalls(before)).toBe(1);
    const s = await cfState();
    expect(s.records.filter((x) => x.name.startsWith(`${mac.slug}`))).toEqual([]);
    expect(s.tunnels.find((t) => t.id === g.tunnelId)?.deleted).toBe(true);
    expect(await rowsOf(mac.slug!)).toEqual([]);
  });

  it('a delete whose record is already gone retries once and still removes the rest', async () => {
    const mac = await registeredMac();
    const g = await (await lease(mac, { apps: keys(1200, 3) })).json<Grant>();
    await cfControl('__drop', { name: appHost(mac, key(1201)) });
    expect((await signedCall(mac, 'DELETE', '/v1/lease', { leaseId: g.leaseId })).status).toBe(204);
    expect((await cfState()).records.filter((x) => x.name.startsWith(`${mac.slug}`))).toEqual([]);
    expect(await env.DB.prepare('SELECT 1 FROM leases WHERE slug = ?1').bind(mac.slug).first()).toBeNull();
  });

  it('the reaper deletes every record of each orphan in ONE batch and caps itself by subrequests (<= 40)', async () => {
    const N = 25;
    const tag = Math.random().toString(36).replace(/[^a-z]/g, '').padEnd(4, 'q').slice(0, 4);
    const slugs = Array.from({ length: N }, (_, i) => `${tag}${key(i).slice(2)}`);
    const leaseIds = slugs.map((_, i) => `rp${tag}${String(i).padStart(10, '0')}`);
    for (let i = 0; i < N; i++) {
      for (const name of [host(slugs[i]), host(`${slugs[i]}-${key(i)}`)]) {
        await cfControl('__seed', { kind: 'record', name, comment: `dc-lease:${leaseIds[i]}` });
      }
    }
    const recs = (await cfState()).records;
    const old = nowS() - 20 * 60;
    await env.DB.batch(slugs.flatMap((slug, i) => [
      env.DB.prepare("INSERT INTO macs (slug, pub, status, created_at) VALUES (?1, ?2, 'active', ?3)").bind(slug, `reappub${tag}${i}`, old),
      env.DB.prepare('INSERT INTO leases (slug, lease_id, tunnel_id, record_id, net, created_at, zero_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
        .bind(slug, leaseIds[i], `reaptunnel${tag}${i}`, recs.find((r) => r.name === host(slug))!.id, `reapnet${i}`, old, old),
      env.DB.prepare("INSERT INTO lease_hosts (label, slug, lease_id, record_id, pool, created_at) VALUES (?1, ?2, ?3, ?4, 'base', ?5)")
        .bind(slug, slug, leaseIds[i], recs.find((r) => r.name === host(slug))!.id, old),
      env.DB.prepare("INSERT INTO lease_hosts (label, slug, lease_id, record_id, pool, created_at) VALUES (?1, ?2, ?3, ?4, 'apps', ?5)")
        .bind(`${slug}-${key(i)}`, slug, leaseIds[i], recs.find((r) => r.name === host(`${slug}-${key(i)}`))!.id, old),
    ]));
    const left = async (): Promise<number> => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM leases WHERE lease_id LIKE 'rp${tag}%'`).first<{ n: number }>())?.n ?? 0;

    const before = await calls();
    const run1 = await reapOrphans(env);
    expect(await calls() - before).toBeLessThanOrEqual(40);
    expect(await batchCalls(before)).toBe(1);
    // 40 - 1 tunnel list page - 3 for the DNS batch = 36: 18 tunnel deletes of 2 calls.
    expect(run1.reaped).toBe(18);
    expect(await left()).toBe(N - 18);

    const mid = await calls();
    await reapOrphans(env);
    expect(await calls() - mid).toBeLessThanOrEqual(40);
    expect(await left()).toBe(0);
    const s = await cfState();
    for (const slug of slugs) expect(s.records.filter((r) => r.name.startsWith(slug))).toEqual([]);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM lease_hosts WHERE lease_id LIKE 'rp${tag}%'`).first<{ n: number }>())?.n).toBe(0);
    await env.DB.batch(slugs.map((slug) => env.DB.prepare('DELETE FROM macs WHERE slug = ?1').bind(slug)));
  });
});
