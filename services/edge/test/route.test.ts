/**
 * Zero-record App routing (plan app-adres-sicaklik C1/C2, criteria 1, 2, 9): the Worker entry sends
 * every host but the apex and `edge.<zone>` past the API; `routeHost` overrides only a routed
 * `<slug>-<key>` and only to its own slug; grants and reconciles answer `routed` + `allowance`, and
 * a key past the allowance gets neither a record nor `routed`.
 */
import { SELF, env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/env.js';
import { appAllowance, isRouted, routeHost } from '../src/route.js';
import { splitAsked } from '../src/lease.js';
import { cfState, registeredMac, signedCall, type Mac } from './helpers.js';

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare('DELETE FROM lease_hosts'), env.DB.prepare('DELETE FROM leases')]);
});

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const key = (n: number): string => {
  let s = '';
  let v = n;
  for (let i = 0; i < 8; i++) { s = B32[v % 32] + s; v = Math.floor(v / 32); }
  return s;
};
const keys = (from: number, n: number): string[] => Array.from({ length: n }, (_, i) => key(from + i));
const SLUG = 'abcdefghij';
const ZONE = 'dreamcontext.app';

/** A fetcher that records what routeHost passed on. */
function spy(): { fetcher: typeof fetch; calls: Array<{ url: string; cookie: string | null; auth: string | null; override?: string }> } {
  const calls: Array<{ url: string; cookie: string | null; auth: string | null; override?: string }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input as Request;
    const cf = (init as { cf?: { resolveOverride?: string } } | undefined)?.cf;
    calls.push({ url: req.url, cookie: req.headers.get('cookie'), auth: req.headers.get('authorization'), ...(cf?.resolveOverride ? { override: cf.resolveOverride } : {}) });
    return new Response('origin');
  }) as typeof fetch;
  return { fetcher, calls };
}

const cfg = (routeKeys: string): Pick<Env, 'ZONE_NAME' | 'ROUTE_KEYS'> => ({ ZONE_NAME: ZONE, ROUTE_KEYS: routeKeys });

describe('routeHost (C1, S1, S2)', () => {
  const label = `${SLUG}-${key(1)}`;

  it('a routed <slug>-<key> is overridden to its own slug\'s base name, Cookie and Authorization byte for byte', async () => {
    const { fetcher, calls } = spy();
    const cookie = 'dc_app=a%20b; other="x;y"';
    await routeHost(new Request(`https://${label}.${ZONE}/x?y=1`, { headers: { cookie, authorization: 'Bearer t' } }), cfg(label), fetcher);
    expect(calls).toEqual([{ url: `https://${label}.${ZONE}/x?y=1`, cookie, auth: 'Bearer t', override: `${SLUG}.${ZONE}` }]);
  });

  it('an unrouted key, the base host, and look-alike labels go to the origin with no override', async () => {
    const { fetcher, calls } = spy();
    for (const host of [`${SLUG}-${key(2)}`, SLUG, `a.${label}`, `${label}-x`, `${label}x`]) {
      await routeHost(new Request(`https://${host}.${ZONE}/`), cfg(label), fetcher);
    }
    expect(calls.every((c) => c.override === undefined)).toBe(true);
    expect(calls).toHaveLength(5);
  });

  it('ROUTE_KEYS: empty = none, `*` = every well-formed label, a list = exactly those', () => {
    expect(isRouted(label, { ROUTE_KEYS: '' })).toBe(false);
    expect(isRouted(label, {})).toBe(false);
    expect(isRouted(label, { ROUTE_KEYS: '*' })).toBe(true);
    expect(isRouted(`${SLUG}-${key(9)}`, { ROUTE_KEYS: `${label}, ${SLUG}-${key(9)}` })).toBe(true);
    expect(isRouted(`${SLUG}-${key(8)}`, { ROUTE_KEYS: label })).toBe(false);
    expect(isRouted(SLUG, { ROUTE_KEYS: '*' })).toBe(false);
    expect(isRouted(`${label}-x`, { ROUTE_KEYS: '*' })).toBe(false);
  });

  it('appAllowance: unset = 25, a valid var wins, a bad var throws', () => {
    expect(appAllowance(SLUG, {})).toBe(25);
    expect(appAllowance(SLUG, { APP_ALLOWANCE: '5' })).toBe(5);
    expect(() => appAllowance(SLUG, { APP_ALLOWANCE: '101' })).toThrow();
    expect(() => appAllowance(SLUG, { APP_ALLOWANCE: '1.5' })).toThrow();
  });
});

describe('the Worker entry (C1)', () => {
  it('the API answers only on the apex and edge host (any case); any other host reaches the origin, Cookie intact', async () => {
    const health = await SELF.fetch('https://EDGE.dreamcontext.app/v1/health');
    expect(await health.json()).toMatchObject({ ok: true, routes: true });
    for (const host of [`${SLUG}-${key(1)}`, SLUG]) {
      for (const path of ['/v1/admin/stats', '/v1/register']) {
        const r = await SELF.fetch(`https://${host}.${ZONE}${path}`, { method: path === '/v1/register' ? 'POST' : 'GET', headers: { cookie: 'dc_app=s3cret' } });
        expect(r.headers.get('x-fake-origin'), `${host}${path}`).toBe('1');
        expect(await r.json()).toEqual({ origin: `${host}.${ZONE}`, path, cookie: 'dc_app=s3cret', authorization: null });
      }
    }
  });
});

interface Grant { leaseId: string; hosts: string[]; routed?: string[]; allowance?: number }
const lease = (mac: Mac, body: Record<string, unknown>): Promise<Response> => signedCall(mac, 'POST', '/v1/lease', body);
const appNames = async (slug: string): Promise<string[]> => (await cfState()).records.map((r) => r.name).filter((n) => n.startsWith(`${slug}-`));

describe('routed + allowance on grants and reconciles (C2, criteria 2 and 9)', () => {
  it('splitAsked: 15 keys, 1 routed → records for the first 10 unrouted, routed = that key', () => {
    const asked = keys(100, 15);
    const routedLabel = `${SLUG}-${asked[3]}`;
    const out = splitAsked({ ...env, ROUTE_KEYS: routedLabel } as Env, SLUG, { base: true, apps: asked });
    expect(out.routing).toEqual({ routed: [asked[3]], allowance: 25 });
    expect(out.records.apps).toEqual(asked.filter((k) => k !== asked[3]).slice(0, 10));
  });

  it('splitAsked: ROUTE_KEYS=* → no App record, every key routed; 30 asked with the default 25 → keys 26-30 nowhere', () => {
    const asked = keys(200, 30);
    const all = splitAsked({ ...env, ROUTE_KEYS: '*', APP_ALLOWANCE: '' } as Env, SLUG, { base: true, apps: asked.slice(0, 15) });
    expect(all.records).toEqual({ base: true, apps: [] });
    expect(all.routing).toEqual({ routed: asked.slice(0, 15), allowance: 25 });
    const past = splitAsked({ ...env, ROUTE_KEYS: '*', APP_ALLOWANCE: '' } as Env, SLUG, { base: true, apps: asked });
    expect(past.routing.routed).toEqual(asked.slice(0, 25));
    expect(past.records.apps).toEqual([]);
    const unrouted = splitAsked({ ...env, ROUTE_KEYS: '', APP_ALLOWANCE: '5' } as Env, SLUG, { base: true, apps: asked });
    expect(unrouted.records.apps).toEqual(asked.slice(0, 5));
    expect(unrouted.routing.routed).toEqual([]);
  });

  it('an edge with routing off: 15 asked → records for the first 10, routed [], allowance cut to 10; a 101-key set is 400', async () => {
    const mac = await registeredMac();
    const asked = keys(300, 15);
    const r = await lease(mac, { apps: asked });
    expect(r.status).toBe(200);
    const g = await r.json<Grant>();
    expect(g.routed).toEqual([]);
    expect(g.allowance).toBe(10);
    expect(g.hosts).toHaveLength(11);
    expect((await appNames(mac.slug!)).sort()).toEqual(asked.slice(0, 10).map((k) => `${mac.slug}-${k}.${ZONE}`).sort());
    const put = await signedCall(mac, 'PUT', '/v1/lease/hosts', { leaseId: g.leaseId, base: true, apps: asked });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ routed: [], allowance: 10 });
    expect((await signedCall(mac, 'PUT', '/v1/lease/hosts', { leaseId: g.leaseId, base: true, apps: keys(400, 101) })).status).toBe(400);
  });

  it('an unchanged re-PUT spends no host update of the day and makes no Cloudflare call', async () => {
    const mac = await registeredMac();
    const asked = keys(500, 3);
    const g = await (await lease(mac, { apps: asked })).json<Grant>();
    const before = (await cfState()).callCount;
    for (let i = 0; i < 3; i++) expect((await signedCall(mac, 'PUT', '/v1/lease/hosts', { leaseId: g.leaseId, base: true, apps: asked })).status).toBe(200);
    expect((await cfState()).callCount).toBe(before);
    const used = await env.DB.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM rates WHERE k = ?1').bind(`hosts:${mac.slug}`).first<{ n: number }>();
    expect(used?.n ?? 0).toBe(0);
  });
});
