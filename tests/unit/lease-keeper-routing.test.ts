// Zero-record App routing on the Mac (plan app-adres-sicaklik C3/C4, criteria 3 and 9): the keeper
// asks for more than 10 keys only behind the edge's `routes` capability, lists routed keys as live
// while the base record is, takes its one cap (liveCap) from the edge's validated allowance, and
// falls back to 10 on an old edge's 400 or an answer without routing.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LeaseKeeper, type AppListenerLink, type LeaseKeeperDeps } from '../../src/lib/handsfree/mac/lease-keeper.js';
import { EdgeError, assertHostsWant, parseRouting, type EdgeClient, type LeaseHostsWant } from '../../src/lib/handsfree/mac/edge-client.js';
import { ensureIdentity, writeEdgeRecord } from '../../src/lib/handsfree/mac/identity.js';
import { withRouted } from '../../src/lib/handsfree/mac/lease.js';
import { desiredAppHosts, hostCapReached, type AppHostRecord, type DesiredAppHostsInput } from '../../src/server/shares/app-hosts.js';

const SLUG = 'abcdefghij';
const BASE = `${SLUG}.dreamcontext.app`;
const TUNNEL = '11111111-2222-3333-4444-555555555555';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const key = (n: number): string => { let s = ''; let v = n; for (let i = 0; i < 8; i++) { s = B32[v % 32] + s; v = Math.floor(v / 32); } return s; };
const keys = (n: number): string[] => Array.from({ length: n }, (_, i) => key(1000 + i));
const host = (k: string) => `${SLUG}-${k}.dreamcontext.app`;

let home: string;
let calls: string[];
/** The fake edge: does it route, its allowance, which keys it routes (null = all asked within the allowance). */
let edge: { routes: boolean; allowance: unknown; routedKeys: string[] | null; oldEdge400: boolean };

function answer(want: LeaseHostsWant): { hosts: string[]; routed?: string[]; allowance?: unknown } {
  if (!edge.routes || edge.oldEdge400) return { hosts: [...(want.base ? [BASE] : []), ...want.apps.slice(0, 10).map(host)] };
  const cap = typeof edge.allowance === 'number' && Number.isInteger(edge.allowance) ? edge.allowance : 25;
  const within = want.apps.slice(0, cap);
  const routed = within.filter((k) => edge.routedKeys === null || edge.routedKeys.includes(k));
  const records = within.filter((k) => !routed.includes(k)).slice(0, 10);
  return { hosts: [...(want.base ? [BASE] : []), ...records.map(host)], routed, allowance: edge.allowance };
}

function fakeClient(): EdgeClient {
  let n = 0;
  return {
    routesAppHosts: async () => { calls.push('health'); return edge.routes; },
    lease: async (_id: unknown, _slug: string, want: LeaseHostsWant) => {
      calls.push(`lease ${want.base} ${want.apps.length}`);
      assertHostsWant(want);
      if (edge.oldEdge400 && want.apps.length > 10) throw new EdgeError('bad_request', 400);
      const a = answer(want);
      n += 1;
      return { leaseId: `lease${String(n).padStart(11, '0')}`, hostname: BASE, accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's', hosts: a.hosts, ...parseRouting(a, want.apps) };
    },
    putHosts: async (_id: unknown, _slug: string, _leaseId: string, want: LeaseHostsWant) => {
      calls.push(`put ${want.base} ${want.apps.length}`);
      if (edge.oldEdge400 && want.apps.length > 10) throw new EdgeError('bad_request', 400);
      const a = answer(want);
      return { hosts: a.hosts, ...parseRouting(a, want.apps) };
    },
    unlease: async () => { calls.push('unlease'); },
    servesAppHosts: async () => true,
  } as unknown as EdgeClient;
}

const client = fakeClient();
function deps(): LeaseKeeperDeps {
  return {
    home, serverPid: 777, client: () => client,
    ensureBinary: async () => join(home, 'cloudflared'),
    makeSupervisor: (opts, events) => ({
      pid: 5001, url: `https://${opts.lease!.hostname}`,
      start: async () => { events.onUrl(`https://${opts.lease!.hostname}`, false); return { child: new EventEmitter() as never, url: `https://${opts.lease!.hostname}`, mode: 'lease' as const }; },
      stop: async () => undefined,
    }),
    probe: async () => true, lastOutsideRequestAt: () => null, isAlive: () => false, commandOf: () => '', kill: vi.fn(), retryMs: 20,
  };
}
const listener: AppListenerLink = { port: 45000, setProbeNonce: () => undefined };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'lease-keeper-routing-'));
  ensureIdentity(home);
  writeEdgeRecord(home, SLUG, BASE);
  calls = [];
  edge = { routes: true, allowance: 25, routedKeys: null, oldEdge400: false };
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('the keeper with zero-record routing (C3)', () => {
  it('15 Apps all routed: one lease with the base, 15 live App hosts, liveCap 25, no RangeError', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener);
    await k.setAppHosts(keys(15));
    expect(calls).toEqual(['health', 'lease true 15']);
    expect(k.liveCap()).toBe(25);
    for (const a of keys(15)) expect(k.appHost(a)).toBe(host(a));
    expect(k.hosts()).toContain(BASE);
  });

  it('a routed key with no base record is not listed (withRouted)', () => {
    expect(withRouted([host(key(1))], SLUG, BASE, [key(2)])).toEqual([host(key(1))]);
    expect(withRouted([BASE], SLUG, BASE, [key(2)])).toEqual([BASE, host(key(2))]);
  });

  it('no capability: never more than 10 keys asked, liveCap 10, no base for Apps', async () => {
    edge.routes = false;
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener);
    await k.setAppHosts(keys(15));
    expect(calls).toEqual(['health', 'lease false 10']);
    expect(k.liveCap()).toBe(10);
  });

  it('an older edge answering 400 to 11+ keys: the lease opens with 10, no retry loop', async () => {
    edge.oldEdge400 = true;
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener);
    await k.setAppHosts(keys(15));
    expect(calls).toEqual(['health', 'lease true 15', 'lease false 10']);
    expect(k.liveCap()).toBe(10);
    expect(k.state().phase).toBe('up');
  });

  it('a reply without routing or with a bad allowance → cut to 10', async () => {
    for (const bad of [-1, 1.5, 1000, '20', undefined]) {
      calls = [];
      edge.allowance = bad;
      const k = new LeaseKeeper(deps());
      await k.setAppListener(listener);
      await k.setAppHosts(keys(3));
      expect(k.liveCap(), String(bad)).toBe(10);
      await k.shutdown();
    }
  });

  it('flip unrouted→routed on a later answer: the record is dropped only once `routed` names the key', async () => {
    edge.routedKeys = [];
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener);
    await k.setAppHosts(keys(3));
    expect(k.appHost(key(1000))).toBe(host(key(1000)));
    edge.routedKeys = keys(3);
    await k.setAppHosts(keys(4));
    for (const a of keys(4)) expect(k.appHost(a)).toBe(host(a));
  });
});

describe('heat and the allowance in the App host set (C4, criteria 9 and 10)', () => {
  const rec = (i: number, o: Partial<AppHostRecord> = {}): AppHostRecord => ({ v: 1, key: key(2000 + i), appHash: `h${i}`, cookiePrefix: 'c', share: null, sessions: [], tickets: [], ...o });
  const input = (records: AppHostRecord[], cap: number, widgetOn: string[] = []): DesiredAppHostsInput => ({
    records, stopped: new Set(), exposed: new Set(records.map((r) => r.appHash)), widgetOn: new Set(widgetOn),
    keptDevices: new Set(['d1']), now: Date.now(), cap,
  });

  it('below the allowance nothing leaves; past it the cut is at the cap', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => rec(i));
    expect(desiredAppHosts(input(twelve, 25)).keys).toHaveLength(12);
    const thirty = Array.from({ length: 30 }, (_, i) => rec(i));
    const d = desiredAppHosts(input(thirty, 25));
    expect(d.keys).toHaveLength(25);
    expect(d.cut).toHaveLength(5);
  });

  it('allowance 5: 5 open shares refuse a 6th App; 3 shares + 2 widgets refuse too; 3 shares + 2 warm Apps let it in', () => {
    const share = (i: number) => rec(i, { share: { open: true } as AppHostRecord['share'] });
    const five = [0, 1, 2, 3, 4].map(share);
    expect(hostCapReached(input([...five, rec(5)], 5), 'h5')).toBe(true);
    const mixed = [share(0), share(1), share(2), rec(3), rec(4)];
    expect(hostCapReached(input([...mixed, rec(5)], 5, ['h3', 'h4']), 'h5')).toBe(true);
    expect(hostCapReached(input([...mixed, rec(5)], 5), 'h5')).toBe(false);
  });

  it('allowance 25 with 25 open shares: a 26th share is refused', () => {
    const shares = Array.from({ length: 25 }, (_, i) => rec(i, { share: { open: true } as AppHostRecord['share'] }));
    expect(hostCapReached(input([...shares, rec(25)], 25), 'h25')).toBe(true);
  });
});
