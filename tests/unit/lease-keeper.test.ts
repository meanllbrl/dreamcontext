// The lease keeper (C2, D4, D15): one lease, one cloudflared per Mac; App hosts with hands-free off.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEEPER_FILE, KEEPER_OUTSIDE_PROOF_MS, LeaseKeeper, fitSlackHost, readKeeperRecord, type AppListenerLink, type LeaseKeeperDeps, type SlackHostLink } from '../../src/lib/handsfree/mac/lease-keeper.js';
import { EdgeError, assertHostsWant, type EdgeClient, type LeaseGrant, type LeaseHostsWant } from '../../src/lib/handsfree/mac/edge-client.js';
import { SLACK_HOST_START_BUDGET_MS, slackHostViewOf } from '../../src/lib/slack/contract.js';
import { ensureIdentity, macStoreDir, writeEdgeRecord, writeStoreJson } from '../../src/lib/handsfree/mac/identity.js';
import { LEASE_CONFIG_FILE, LEASE_FILE, readLeaseRecord, writeLeaseFiles } from '../../src/lib/handsfree/mac/lease.js';
import type { ProbeTarget, SupervisorEvents, SupervisorOptions } from '../../src/lib/handsfree/mac/tunnel.js';

const SLUG = 'abcdefghij';
const BASE = `${SLUG}.dreamcontext.app`;
const K1 = 'abcd2345';
const K2 = 'wxyz2345';
const host = (k: string) => `${SLUG}-${k}.dreamcontext.app`;
const TUNNEL = '11111111-2222-3333-4444-555555555555';

let home: string;
let calls: string[];
let leaseN: number;
let leaseAnswer: ((want: LeaseHostsWant) => LeaseGrant) | null;
let putAnswer: ((want: LeaseHostsWant) => string[]) | null;
let sups: Array<{ opts: SupervisorOptions; events: SupervisorEvents; stopped: boolean }>;
let probes: ProbeTarget[];
let nonces: Array<string | null>;
/** What the fake edge's health says about App hosts (`hosts: true`). */
let servesHosts = false;

const hostsFor = (w: LeaseHostsWant) => [...(w.base ? [BASE] : []), ...w.apps.map(host)];

function fakeClient(): EdgeClient {
  return {
    lease: async (_id: unknown, _slug: string, want: LeaseHostsWant) => {
      calls.push(`lease ${JSON.stringify(want)}`);
      assertHostsWant(want); // the real client refuses a malformed set before it leaves the Mac
      if (leaseAnswer) return leaseAnswer(want);
      leaseN += 1;
      return { leaseId: `lease${String(leaseN).padStart(11, '0')}`, hostname: BASE, hosts: hostsFor(want), accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' };
    },
    putHosts: async (_id: unknown, _slug: string, leaseId: string, want: LeaseHostsWant) => {
      calls.push(`put ${leaseId} ${JSON.stringify(want)}`);
      assertHostsWant(want);
      return putAnswer ? putAnswer(want) : hostsFor(want);
    },
    unlease: async (_id: unknown, _slug: string, leaseId: string) => { calls.push(`unlease ${leaseId}`); },
    servesAppHosts: async () => { calls.push('health'); return servesHosts; },
  } as unknown as EdgeClient;
}

function deps(over: Partial<LeaseKeeperDeps> = {}): LeaseKeeperDeps {
  return {
    home,
    serverPid: 777,
    client: fakeClient,
    ensureBinary: async () => join(home, '.dreamcontext', 'bin', 'cloudflared-2026.10.1'),
    makeSupervisor: (opts, events) => {
      const rec = { opts, events, stopped: false };
      sups.push(rec);
      const pid = 5000 + sups.length;
      return {
        pid,
        url: `https://${opts.lease!.hostname}`,
        start: async () => {
          calls.push('tunnel:start');
          const url = `https://${opts.lease!.hostname}`;
          events.onUrl(url, false);
          return { child: new EventEmitter() as never, url, mode: 'lease' as const };
        },
        stop: async () => { rec.stopped = true; calls.push('tunnel:stop'); },
      };
    },
    probe: async (t) => { probes.push(t); return true; },
    lastOutsideRequestAt: () => null,
    isAlive: () => false,
    commandOf: () => '',
    kill: vi.fn(),
    retryMs: 20,
    ...over,
  };
}

const listener = (port = 45000): AppListenerLink => ({ port, setProbeNonce: (n) => { nonces.push(n); } });
const config = () => readFileSync(join(macStoreDir(home), LEASE_CONFIG_FILE), 'utf8');
const starts = () => calls.filter((c) => c === 'tunnel:start').length;
const edgeCalls = () => calls.filter((c) => !c.startsWith('tunnel:'));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'lease-keeper-'));
  ensureIdentity(home);
  writeEdgeRecord(home, SLUG, BASE);
  calls = [];
  leaseN = 0;
  leaseAnswer = null;
  putAnswer = null;
  sups = [];
  probes = [];
  nonces = [];
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('an Apps-only lease (D4, D20: hands-free off)', () => {
  it('leases {base:false, apps}, routes the wildcard to the App listener, probes /__share/probe, records keeper.json', async () => {
    const k = new LeaseKeeper(deps());
    const ups: string[][] = [];
    k.on('hostsChanged', (e) => ups.push(e.hosts));
    await k.setAppListener(listener());
    expect(edgeCalls()).toEqual([]);
    await k.setAppHosts([K1]);
    expect(edgeCalls()).toEqual([`lease {"base":false,"apps":["${K1}"]}`]);
    expect(starts()).toBe(1);
    expect(k.hosts()).toEqual([host(K1)]);
    expect(k.appHost(K1)).toBe(host(K1));
    expect(k.appHost(K2)).toBeNull();
    expect(k.state()).toMatchObject({ phase: 'up', reasons: { handsfree: false, apps: [K1] } });
    const yaml = config();
    expect(yaml).toContain('  - hostname: "*.dreamcontext.app"\n    service: http://127.0.0.1:45000\n  - service: http_status:404\n');
    expect(yaml).not.toContain(`hostname: ${BASE}`);
    expect(probes).toEqual([{ url: `https://${host(K1)}`, path: '/__share/probe', header: expect.any(String), nonce: nonces[0] }]);
    expect(readKeeperRecord(home)).toEqual({ serverPid: 777, pid: 5001, leaseId: 'lease00000000001' });
    expect(readLeaseRecord(home)?.hosts).toEqual([host(K1)]);
    expect(ups).toEqual([[host(K1)]]);
  });

  it('the probe of a starting lease passes a Host gate fed by routedHosts (hands-free off; hosts() is still empty then)', async () => {
    let k!: LeaseKeeper;
    const seen: { routed: string[]; live: string[] }[] = [];
    // The probe answers like the App host listener: G-HOST admits the Host only if the keeper routes it.
    k = new LeaseKeeper(deps({
      probe: async (t) => {
        const h = new URL(t.url).host;
        seen.push({ routed: k.routedHosts(), live: k.hosts() });
        return k.routedHosts().includes(h);
      },
    }));
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    expect(seen).toEqual([{ routed: [host(K1)], live: [] }]);
    expect(k.state().phase).toBe('up');
    expect(k.hosts()).toEqual([host(K1)]);
    expect(k.routedHosts()).toEqual([host(K1)]);
  });

  it('App hosts wait for their listener: no edge call before it is known', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppHosts([K1]);
    expect(edgeCalls()).toEqual([]);
    await k.setAppListener(listener());
    expect(edgeCalls()).toEqual([`lease {"base":false,"apps":["${K1}"]}`]);
  });

  it('an equal set (any order) makes no edge call and no event; a changed set is one PUT and never a restart', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1, K2]);
    const reasons = vi.fn();
    k.on('reasonsChanged', reasons);
    calls = [];
    await k.setAppHosts([K2, K1]);
    await k.setAppHosts([K1, K2, K1]);
    expect(calls).toEqual([]);
    expect(reasons).not.toHaveBeenCalled();
    await k.setAppHosts([K1]);
    expect(calls).toEqual([`put lease00000000001 {"base":false,"apps":["${K1}"]}`]);
    expect(k.hosts()).toEqual([host(K1)]);
    expect(readLeaseRecord(home)?.hosts).toEqual([host(K1)]);
  });

  it('refuses a bad key or more than APP_KEYS_MAX; past the live cap it cuts (no edge routing: 10 asked)', async () => {
    const k = new LeaseKeeper(deps());
    await expect(k.setAppHosts(['NOPE'])).rejects.toBeInstanceOf(TypeError);
    const B = 'abcdefghijklmnopqrstuvwxyz234567';
    const many = Array.from({ length: 101 }, (_, i) => `${B[Math.floor(i / 32) % 32]}${B[i % 32]}cd2345`);
    await expect(k.setAppHosts(many)).rejects.toBeInstanceOf(RangeError);
    await k.setAppListener(listener());
    await k.setAppHosts(many.slice(0, 11));
    expect(edgeCalls().at(-1)).toBe(`lease ${JSON.stringify({ base: false, apps: many.slice(0, 10) })}`);
  });

  it('an empty set with hands-free off drops the lease: records, tunnel, files and keeper.json', async () => {
    const k = new LeaseKeeper(deps());
    const down = vi.fn();
    k.on('down', down);
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    await k.setAppHosts([]);
    expect(edgeCalls()).toContain('unlease lease00000000001');
    expect(sups[0].stopped).toBe(true);
    expect(existsSync(join(macStoreDir(home), LEASE_FILE))).toBe(false);
    expect(existsSync(join(macStoreDir(home), KEEPER_FILE))).toBe(false);
    expect(k.hosts()).toEqual([]);
    expect(down).toHaveBeenCalledWith({ reason: 'not_wanted' });
  });
});

describe('the hands-free reason (D4, C2)', () => {
  it('want then Return on an Apps lease: the base record is PUT on and off, cloudflared restarts once each way, App hosts and the tunnel stay', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    calls = [];
    probes = [];
    const url = await k.want('handsfree', { phonePort: 41234, probeNonce: 'phone-nonce' });
    expect(url).toBe(`https://${BASE}`);
    expect(calls).toEqual([`put lease00000000001 {"base":true,"apps":["${K1}"]}`, 'tunnel:stop', 'tunnel:start']);
    expect(config()).toContain(`  - hostname: ${BASE}\n    service: http://127.0.0.1:41234\n  - hostname: "*.dreamcontext.app"`);
    expect(probes).toEqual([{ url: `https://${BASE}`, path: '/api/health', header: 'X-Dreamcontext-Mac-Probe', nonce: 'phone-nonce' }]);
    expect(k.hosts()).toEqual([BASE, host(K1)]);
    // Adding an App key while hands-free is on: still no restart.
    calls = [];
    await k.setAppHosts([K1, K2]);
    expect(calls).toEqual([`put lease00000000001 {"base":true,"apps":["${K1}","${K2}"]}`]);
    // Return.
    calls = [];
    await k.drop('handsfree');
    expect(calls[0]).toBe(`put lease00000000001 {"base":false,"apps":["${K1}","${K2}"]}`);
    await vi.waitFor(() => expect(starts()).toBe(1));
    expect(calls).toEqual([`put lease00000000001 {"base":false,"apps":["${K1}","${K2}"]}`, 'tunnel:stop', 'tunnel:start']);
    expect(calls.some((c) => c.startsWith('unlease'))).toBe(false);
    expect(config()).not.toContain(`hostname: ${BASE}`);
    expect(k.hosts()).toEqual([host(K1), host(K2)]);
    expect(k.state().phase).toBe('up');
  });

  it('hands-free alone: one {base:true} lease; Return is today\'s full dropLease', async () => {
    const k = new LeaseKeeper(deps());
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    expect(edgeCalls()).toEqual(['lease {"base":true,"apps":[]}']);
    expect(config()).toContain(`  - hostname: ${BASE}\n    service: http://127.0.0.1:41234\n  - service: http_status:404\n`);
    await k.drop('handsfree');
    expect(edgeCalls()).toEqual(['lease {"base":true,"apps":[]}', 'unlease lease00000000001']);
    expect(existsSync(join(macStoreDir(home), LEASE_FILE))).toBe(false);
  });

  it('a full base pool never takes the App hosts down: they are leased without it and want rejects', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    let first = true;
    leaseAnswer = (want) => {
      if (want.base && first) { first = false; throw new EdgeError('edge_full', 503, undefined, 'base'); }
      return { leaseId: 'lease00000000009', hostname: BASE, hosts: hostsFor(want), accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' };
    };
    await k.setAppHosts([K1]);
    // Already up for the App: the base goes through a PUT, which the full pool refuses.
    putAnswer = (want) => { if (want.base) throw new EdgeError('edge_full', 409, undefined, 'base'); return hostsFor(want); };
    await expect(k.want('handsfree', { phonePort: 41234, probeNonce: 'n' })).rejects.toMatchObject({ code: 'edge_full', pool: 'base' });
    expect(k.hosts()).toEqual([host(K1)]);
    await k.drop('handsfree');
    expect(k.hosts()).toEqual([host(K1)]);
  });

  it('a lease opened for both whose base pool is full comes up for the Apps alone', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    leaseAnswer = (want) => {
      if (want.base) throw new EdgeError('edge_full', 503, undefined, 'base');
      return { leaseId: 'lease00000000009', hostname: BASE, hosts: hostsFor(want), accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' };
    };
    putAnswer = (want) => { if (want.base) throw new EdgeError('edge_full', 409, undefined, 'base'); return hostsFor(want); };
    const wanted = k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    void k.setAppHosts([K1]);
    await expect(wanted).rejects.toMatchObject({ code: 'edge_full' });
    await vi.waitFor(() => expect(k.hosts()).toEqual([host(K1)]));
  });
});

describe('the wake standby holds the base record (telefon-uyandirma-hiz: a wake creates no DNS record)', () => {
  it('standby on an Apps lease: the base is PUT once with a 503 rule; a wake and a Return make no edge call, only a restart', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    calls = [];
    await k.setStandby(true);
    expect(calls).toEqual([`put lease00000000001 {"base":true,"apps":["${K1}"]}`, 'tunnel:stop', 'tunnel:start']);
    expect(config()).toContain(`  - hostname: ${BASE}\n    service: http_status:503\n  - hostname: "*.dreamcontext.app"`);
    // The wake: the record is already live at the edge, so no PUT, one restart to the phone port, one probe.
    calls = [];
    probes = [];
    const url = await k.want('handsfree', { phonePort: 41234, probeNonce: 'phone-nonce' });
    expect(url).toBe(`https://${BASE}`);
    expect(calls).toEqual(['tunnel:stop', 'tunnel:start']);
    expect(config()).toContain(`  - hostname: ${BASE}\n    service: http://127.0.0.1:41234\n`);
    expect(probes).toEqual([{ url: `https://${BASE}`, path: '/api/health', header: 'X-Dreamcontext-Mac-Probe', nonce: 'phone-nonce' }]);
    // Return: the base stays held and answers 503 again; no edge call.
    calls = [];
    await k.drop('handsfree');
    await vi.waitFor(() => expect(starts()).toBe(1));
    expect(edgeCalls()).toEqual([]);
    expect(config()).toContain(`  - hostname: ${BASE}\n    service: http_status:503\n`);
    expect(k.hosts()).toEqual([BASE, host(K1)]);
    // Standby off: the base record goes, the App hosts stay.
    calls = [];
    await k.setStandby(false);
    expect(calls).toEqual([`put lease00000000001 {"base":false,"apps":["${K1}"]}`, 'tunnel:stop', 'tunnel:start']);
    expect(config()).not.toContain(`hostname: ${BASE}`);
    expect(k.hosts()).toEqual([host(K1)]);
  });

  it('standby alone: a {base:true} lease with only the 503 rule, no probe; standby off ends the lease', async () => {
    const k = new LeaseKeeper(deps());
    await k.setStandby(true);
    expect(edgeCalls()).toEqual(['lease {"base":true,"apps":[]}']);
    expect(config()).toContain(`ingress:\n  - hostname: ${BASE}\n    service: http_status:503\n  - service: http_status:404\n`);
    expect(probes).toEqual([]);
    expect(k.state().phase).toBe('up');
    // An equal value does nothing.
    calls = [];
    await k.setStandby(true);
    expect(calls).toEqual([]);
    await k.setStandby(false);
    expect(edgeCalls()).toEqual(['unlease lease00000000001']);
    expect(existsSync(join(macStoreDir(home), LEASE_FILE))).toBe(false);
  });
});

describe('the standby base, review r1 (telefon-uyandirma-hiz)', () => {
  it('a reaped lease re-leased while only the standby holds the base keeps its 503 rule (with and without an App listener)', async () => {
    const k = new LeaseKeeper(deps());
    await k.setStandby(true);
    calls = [];
    const next = await sups[0].opts.refreshLease!();
    expect(next).toMatchObject({ hostname: BASE });
    expect(calls).toEqual(['lease {"base":true,"apps":[]}']);
    expect(config()).toContain(`  - hostname: ${BASE}\n    service: http_status:503\n`);
    // With Apps: the base rule still comes before the wildcard, so the phone address never reaches the App listener.
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    await sups[sups.length - 1].opts.refreshLease!();
    expect(config()).toContain(`  - hostname: ${BASE}\n    service: http_status:503\n  - hostname: "*.dreamcontext.app"`);
    await k.shutdown();
  });

  it('a standby lease that failed (no network yet) is retried until it holds, with no App host wanted', async () => {
    let fail = true;
    leaseAnswer = (want) => {
      if (fail) throw new Error('fetch failed');
      return { leaseId: 'lease00000000007', hostname: BASE, hosts: hostsFor(want), accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' };
    };
    const k = new LeaseKeeper(deps());
    await k.setStandby(true);
    expect(k.state().phase).not.toBe('up');
    fail = false;
    await vi.waitFor(() => expect(k.state().phase).toBe('up'));
    expect(config()).toContain(`  - hostname: ${BASE}\n    service: http_status:503\n`);
    await k.shutdown();
  });

  it('warm keys give way no more than the refused growth needs: 3 live warm + 1 new owner key leaves 2 warm + the owner key', async () => {
    const W = ['aaaa2345', 'bbbb2345', 'cccc2345'];
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts(W, W);
    expect(k.hosts()).toEqual(W.map(host));
    // The pool holds the slug's current count: any growth is refused, keeping or shrinking is not.
    putAnswer = (want) => { if (want.apps.length > 3) throw new EdgeError('rate_limited', 429, 900, 'apps'); return hostsFor(want); };
    await k.setAppHosts([K1, ...W], W);
    // The lowest-priority warm key (last in cut order) gave way; the other two stay live.
    expect(k.hosts()).toEqual([host(K1), host(W[0]), host(W[1])]);
    expect(k.refusal(K1)).toBeNull();
    await k.shutdown();
  });

  it('a refusal caused only by a new warm key keeps every live warm host', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1], [K1]);
    putAnswer = (want) => { if (want.apps.length > 1) throw new EdgeError('edge_full', 409, undefined, 'apps'); return hostsFor(want); };
    await k.setAppHosts([K1, K2], [K1, K2]);
    expect(k.hosts()).toEqual([host(K1)]);
    await k.shutdown();
  });

  it('warm App keys give way first when the App pool refuses: the key asked for its own sake gets the slot', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1], [K1]);
    expect(k.hosts()).toEqual([host(K1)]);
    // The pool has room for one App host: the new share (K2) is refused while warm K1 holds the slot.
    putAnswer = (want) => { if (want.apps.length > 1) throw new EdgeError('rate_limited', 429, 900, 'apps'); return hostsFor(want); };
    await k.setAppHosts([K1, K2], [K1]);
    expect(k.hosts()).toEqual([host(K2)]);
    expect(k.refusal(K2)).toBeNull();
    // A new key set asks for the warm keys again.
    putAnswer = null;
    await k.setAppHosts([K2, K1], []);
    await vi.waitFor(() => expect(k.hosts()).toEqual([host(K2), host(K1)]));
    await k.shutdown();
  });
});

describe('edge answers of C1 (lane A)', () => {
  it('a base lease granted without App keys that did not fit: they count as refused and the retry adds them', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    leaseAnswer = (want) => ({ leaseId: 'lease00000000007', hostname: BASE, hosts: want.base ? [BASE] : hostsFor(want), accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' });
    void k.setAppHosts([K1]);
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    await vi.waitFor(() => expect(k.hosts()).toEqual([BASE, host(K1)]));
    expect(calls).toContain(`put lease00000000007 {"base":true,"apps":["${K1}"]}`);
    await k.shutdown();
  });

  it('a Return whose PUT also adds an App hit by the per-net ceiling (429, pool apps) still removes the base', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    putAnswer = (want) => { if (want.apps.includes(K2)) throw new EdgeError('rate_limited', 429, 900, 'apps'); return hostsFor(want); };
    void k.setAppHosts([K1, K2]);
    await k.drop('handsfree');
    expect(k.hosts()).toEqual([host(K1)]);
    expect(calls).toContain(`put lease00000000001 {"base":false,"apps":["${K1}"]}`);
    await k.shutdown();
  });

  it('an App pool refusal on a live lease stays visible per key, makes no second PUT for the set already held, and clears once the key is live or unwanted', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    putAnswer = (want) => { if (want.apps.includes(K2)) throw new EdgeError('edge_full', 409, undefined, 'apps'); return hostsFor(want); };
    calls = [];
    await k.setAppHosts([K1, K2]);
    expect(k.refusal(K2)).toBe('edge_full');
    expect(k.refusal(K1)).toBeNull();
    expect(k.state().refused).toEqual({ [K2]: 'edge_full' });
    expect(k.state().phase).toBe('up');
    // Only the refused PUT: {K1} is what the edge holds already.
    expect(edgeCalls()[0]).toBe(`put lease00000000001 {"base":false,"apps":["${K1}","${K2}"]}`);
    expect(edgeCalls()).not.toContain(`put lease00000000001 {"base":false,"apps":["${K1}"]}`);
    putAnswer = null;
    await k.setAppHosts([K1]);
    expect(k.refusal(K2)).toBeNull();
    await k.shutdown();
  });

  it('an edge answer that leaves a wanted key out counts as an App pool refusal until the retry adds it', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    let room = false;
    leaseAnswer = (want) => ({ leaseId: 'lease00000000009', hostname: BASE, hosts: hostsFor({ base: want.base, apps: room ? want.apps : want.apps.slice(0, 1) }), accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' });
    putAnswer = (want) => hostsFor({ base: want.base, apps: room ? want.apps : want.apps.slice(0, 1) });
    await k.setAppHosts([K1, K2]);
    expect(k.hosts()).toEqual([host(K1)]);
    expect(k.refusal(K2)).toBe('edge_full');
    room = true;
    await vi.waitFor(() => expect(k.hosts()).toEqual([host(K1), host(K2)]));
    expect(k.refusal(K2)).toBeNull();
    await k.shutdown();
  });
});

describe('a reaped lease and a give-up (D15)', () => {
  it('the supervisor\'s one re-lease asks for the current {base, apps}, no phone port needed, and keeper.json follows', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    calls = [];
    const next = await sups[0].opts.refreshLease!();
    expect(next).toMatchObject({ hostname: BASE, tunnelId: TUNNEL });
    expect(calls).toEqual([`lease {"base":false,"apps":["${K1}"]}`]);
    expect(readKeeperRecord(home)?.leaseId).toBe('lease00000000002');
    expect(config()).toContain('"*.dreamcontext.app"');
  });

  it('asks the edge whether the lease stands: only its `not_found` or a ban means gone, and nothing is leased or ended', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    calls = [];
    const ask = sups[0].opts.leaseStands!;
    expect(await ask()).toBe('stands');
    expect(calls).toEqual([`put lease00000000001 {"base":false,"apps":["${K1}"]}`]);
    for (const [code, status, verdict] of [['not_found', 404, 'gone'], ['banned', 403, 'gone'], ['client_too_old', 426, 'unknown'], ['edge_unreachable', 0, 'unknown'], ['rate_limited', 429, 'unknown'], ['edge_full', 409, 'stands']] as const) {
      putAnswer = () => { throw new EdgeError(code, status); };
      expect(await ask()).toBe(verdict);
    }
    expect(edgeCalls().every((c) => c.startsWith('put '))).toBe(true);
    expect(k.hosts()).toEqual([host(K1)]);
    await k.shutdown();
  });

  it('answers during a start too, while the start itself holds the queue', async () => {
    let said = '';
    const base = deps();
    const k = new LeaseKeeper(deps({
      makeSupervisor: (opts, events) => {
        const sup = base.makeSupervisor!(opts, events);
        return { ...sup, start: async () => { said = await opts.leaseStands!(); return sup.start(); } };
      },
    }));
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    expect(said).toBe('stands');
    expect(k.state().phase).toBe('up');
    // Hands-free joins: the tunnel is started again inside the queue while the lease is already up.
    said = '';
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    expect(said).toBe('stands');
    await k.shutdown();
  });

  it('a give-up with Apps wanted ends the lease, tells `down`, and leases again on the retry', async () => {
    const k = new LeaseKeeper(deps());
    const down = vi.fn();
    k.on('down', down);
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    sups[0].events.onGiveUp('restart_budget');
    await vi.waitFor(() => expect(down).toHaveBeenCalledWith({ reason: 'restart_budget' }));
    await vi.waitFor(() => expect(k.hosts()).toEqual([host(K1)]));
    expect(edgeCalls().filter((c) => c.startsWith('lease '))).toHaveLength(2);
    expect(edgeCalls()).toContain('unlease lease00000000001');
    await k.shutdown();
  });

  it('an edge that cannot be reached is retried while App hosts are wanted', async () => {
    const k = new LeaseKeeper(deps());
    let fail = true;
    leaseAnswer = (want) => {
      if (fail) { fail = false; throw new EdgeError('edge_unreachable', 0); }
      return { leaseId: 'lease00000000003', hostname: BASE, hosts: hostsFor(want), accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' };
    };
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    expect(k.state()).toMatchObject({ phase: 'retrying', lastError: 'edge_unreachable' });
    await vi.waitFor(() => expect(k.hosts()).toEqual([host(K1)]));
    await k.shutdown();
  });

  it('shutdown drops the lease and nothing restarts it', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    await k.shutdown();
    expect(edgeCalls()).toContain('unlease lease00000000001');
    await k.setAppHosts([K2]);
    expect(edgeCalls().filter((c) => c.startsWith('lease '))).toHaveLength(1);
  });
});

describe('boot recovery from keeper.json (C2 crash records)', () => {
  function plantCrash(serverPid: number, pid: number) {
    writeLeaseFiles(home, { leaseId: 'crashed000000001', hostname: BASE, hosts: [host(K1)], accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' }, { phonePort: null, appPort: 45000 });
    writeStoreJson(home, KEEPER_FILE, { serverPid, pid, leaseId: 'crashed000000001' });
  }
  const ours = () => `${join(home, '.dreamcontext', 'bin', 'cloudflared-2026.10.1')} tunnel --no-autoupdate`;

  it('a crashed Apps-only run: its cloudflared ends (ours only), its lease drops, once per process', async () => {
    plantCrash(99999, 5150);
    const kill = vi.fn();
    const k = new LeaseKeeper(deps({ isAlive: (p) => p === 5150, commandOf: ours, kill }));
    expect(await k.recoverOnBoot()).toEqual({ recovered: true, killedPids: [5150] });
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(5150, 'SIGTERM');
    expect(edgeCalls()).toEqual(['unlease crashed000000001']);
    expect(existsSync(join(macStoreDir(home), KEEPER_FILE))).toBe(false);
    expect(existsSync(join(macStoreDir(home), LEASE_FILE))).toBe(false);
    await k.recoverOnBoot();
    expect(kill).toHaveBeenCalledTimes(1);
  });

  it('never kills a pid that is not our cloudflared, and leaves a live server\'s record alone', async () => {
    plantCrash(99999, 5151);
    const kill = vi.fn();
    expect((await new LeaseKeeper(deps({ isAlive: (p) => p === 5151, commandOf: () => '/usr/bin/vim', kill })).recoverOnBoot()).killedPids).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
    plantCrash(4444, 5152);
    const r = await new LeaseKeeper(deps({ isAlive: (p) => p === 4444 || p === 5152, commandOf: ours, kill })).recoverOnBoot();
    expect(r).toEqual({ recovered: false, killedPids: [] });
    expect(kill).not.toHaveBeenCalled();
    expect(existsSync(join(macStoreDir(home), KEEPER_FILE))).toBe(true);
  });

  it('a legacy lease.json with no keeper.json is dropped; nothing at all = nothing recovered', async () => {
    expect(await new LeaseKeeper(deps()).recoverOnBoot()).toEqual({ recovered: false, killedPids: [] });
    writeLeaseFiles(home, { leaseId: 'legacy0000000001', hostname: BASE, accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' }, 41234);
    expect(await new LeaseKeeper(deps()).recoverOnBoot()).toEqual({ recovered: true, killedPids: [] });
    expect(edgeCalls()).toEqual(['unlease legacy0000000001']);
  });
});

describe('a second server of the same Mac', () => {
  it('asks the edge for nothing and leaves the running app\'s lease, files and cloudflared alone', async () => {
    const app = new LeaseKeeper(deps());
    await app.want('handsfree', { phonePort: 41234 });
    const before = calls.length;
    const kill = vi.fn();
    const second = new LeaseKeeper(deps({ serverPid: 888, mayHold: () => false, kill }));
    await second.recoverOnBoot();
    await second.setStandby(true);
    await second.setAppListener(listener(46000));
    await second.setAppHosts([K1]);
    await expect(second.want('handsfree', { phonePort: 45678 })).rejects.toThrow('not_the_app_server');
    await second.shutdown();
    expect(calls.slice(before)).toEqual([]);
    expect(kill).not.toHaveBeenCalled();
    expect(readLeaseRecord(home)?.leaseId).toBe(app.state().leaseId);
    expect(readKeeperRecord(home)?.serverPid).toBe(777);
    expect(app.state().phase).toBe('up');
  });
});

describe('the address (D13)', () => {
  it('an own domain or no registration holds no App hosts; addressChanged decides again', async () => {
    rmSync(join(macStoreDir(home), 'edge.json'));
    const k = new LeaseKeeper(deps());
    expect(k.available()).toBe(false);
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    expect(edgeCalls()).toEqual([]);
    writeEdgeRecord(home, SLUG, BASE);
    await k.addressChanged();
    expect(k.hosts()).toEqual([host(K1)]);
    writeFileSync(join(macStoreDir(home), 'fixed.json'), JSON.stringify({ hostname: 'phone.example.com', tunnelId: TUNNEL, name: 'x' }));
    writeFileSync(join(macStoreDir(home), 'tunnel.json'), '{}');
    await k.addressChanged();
    expect(k.hosts()).toEqual([]);
    expect(edgeCalls()).toContain('unlease lease00000000001');
  });
});

describe('an edge built before App hosts (its grant has no `hosts`, it has no PUT)', () => {
  const legacy = (): void => {
    leaseAnswer = () => { leaseN += 1; return { leaseId: `lease${String(leaseN).padStart(11, '0')}`, hostname: BASE, accountTag: 'acct', tunnelId: TUNNEL, tunnelSecret: 's' }; };
    putAnswer = () => { throw new EdgeError('not_found', 404); };
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const asks = () => edgeCalls().filter((c) => c.startsWith('lease') || c.startsWith('put'));

  it('hands-free asked with Apps wanting hosts: the base comes up (the 5 Dec edge_error), the Apps are never asked again', async () => {
    legacy();
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    // Apps wanted while hands-free holds nothing: the Apps-only try is refused and ended.
    await k.setAppHosts([K1, K2]);
    expect(edgeCalls()).toEqual([`lease {"base":false,"apps":["${K1}","${K2}"]}`, 'unlease lease00000000001']);
    expect(k.state().phase).toBe('off');
    const url = await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    expect(url).toBe(`https://${BASE}`);
    expect(k.hosts()).toEqual([BASE]);
    await wait(150); // several retry periods (retryMs 20): no further edge call
    expect(asks()).toEqual([`lease {"base":false,"apps":["${K1}","${K2}"]}`, 'lease {"base":true,"apps":[]}']);
  });

  it('the first lease asks base + Apps: the grant holds the base alone, the run is up, nothing retries', async () => {
    legacy();
    const k2 = new LeaseKeeper(deps());
    // All three set before the queue runs: the first lease asks {base, apps}.
    const a = k2.setAppHosts([K1]);
    const b = k2.setAppListener(listener());
    const wanted = k2.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    await Promise.all([a, b]);
    expect(asks()[0]).toBe(`lease {"base":true,"apps":["${K1}"]}`);
    await expect(wanted).resolves.toBe(`https://${BASE}`);
    expect(k2.hosts()).toEqual([BASE]);
    await wait(150);
    expect(asks().filter((c) => c.startsWith('put'))).toEqual([]);
    expect(k2.state().phase).toBe('up');
  });

  it('a live legacy lease never PUTs App hosts (the edge would 404 and the lease would be cut)', async () => {
    legacy();
    const k = new LeaseKeeper(deps());
    const url = await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    expect(url).toBe(`https://${BASE}`);
    await k.setAppListener(listener());
    calls = [];
    await k.setAppHosts([K1]);
    await wait(150);
    expect(asks()).toEqual([]);
    expect(edgeCalls()).not.toContain('unlease lease00000000001');
    expect(k.hosts()).toEqual([BASE]);
    expect(k.state().phase).toBe('up');
  });

  it('a live legacy lease with Apps wanted says so (appHostsMissing), and a recheck on the same old edge changes nothing', async () => {
    legacy();
    servesHosts = false;
    const k = new LeaseKeeper(deps());
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    expect(k.appHostsMissing()).toBe(false);
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    expect(k.appHostsMissing()).toBe(true);
    expect(k.state().appHostsMissing).toBe(true);
    expect(k.edgeWithoutAppHosts()).toBe(true);
    calls = [];
    await expect(k.recheckAppHosts({ force: true })).resolves.toBe(false);
    expect(edgeCalls()).toEqual(['health']);
    expect(k.appHostsMissing()).toBe(true);
    // Throttled: a second tap right after makes no edge call.
    await expect(k.recheckAppHosts()).resolves.toBe(false);
    expect(edgeCalls()).toEqual(['health']);
    await k.shutdown();
  });

  it('the edge redeployed under a live legacy lease: the recheck PUTs the App hosts onto that lease, no restart', async () => {
    legacy();
    servesHosts = false;
    const k = new LeaseKeeper(deps());
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    expect(k.hosts()).toEqual([BASE]);
    // The owner ran go-live: health says `hosts: true`, PUT answers.
    putAnswer = null;
    servesHosts = true;
    calls = [];
    await expect(k.recheckAppHosts({ force: true })).resolves.toBe(true);
    expect(edgeCalls()).toEqual(['health', `put lease00000000001 {"base":true,"apps":["${K1}"]}`]);
    expect(k.hosts()).toEqual([BASE, host(K1)]);
    expect(k.appHostsMissing()).toBe(false);
    expect(k.edgeWithoutAppHosts()).toBe(false);
    servesHosts = false;
    await k.shutdown();
  });

  it('once the edge answers with `hosts` again, the App hosts are asked for again', async () => {
    legacy();
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    leaseAnswer = null;
    putAnswer = null;
    calls = [];
    const url = await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    expect(url).toBe(`https://${BASE}`);
    await wait(60);
    expect(asks()).toEqual(['lease {"base":true,"apps":[]}', `put lease00000000002 {"base":true,"apps":["${K1}"]}`]);
    expect(k.hosts()).toEqual([BASE, host(K1)]);
  });
});

describe('a probe miss never closes a tunnel the phone is using (owner report 2026-12-13)', () => {
  afterEach(() => { vi.useRealTimers(); });

  /** A probe that misses after its 90 s budget; the phone may come in for `phoneHost` meanwhile. */
  function world(o: { phoneHost?: string | null; phoneBeforeRun?: boolean } = {}) {
    const w = { t: 1_000_000, arrivals: new Map<string, number>(), asked: 0, probeOk: false };
    if (o.phoneBeforeRun) w.arrivals.set(BASE, w.t - 30_000);
    const d = deps({
      now: () => w.t,
      lastOutsideRequestAt: (h) => w.arrivals.get(h) ?? null,
      probe: async () => {
        w.asked += 1;
        if (o.phoneHost) w.arrivals.set(o.phoneHost, w.t + 20_000);
        w.t += 90_000;
        return w.probeOk;
      },
    });
    return { w, d };
  }

  it('the phone came in through this run while the probe missed: the run stays up, nothing is unleased or stopped', async () => {
    const { d } = world({ phoneHost: BASE });
    const k = new LeaseKeeper(d);
    await expect(k.want('handsfree', { phonePort: 41234, probeNonce: 'n' })).resolves.toBe(`https://${BASE}`);
    expect(k.state().phase).toBe('up');
    expect(k.hosts()).toEqual([BASE]);
    expect(calls.some((c) => c.startsWith('unlease') || c === 'tunnel:stop')).toBe(false);
  });

  it('no phone request: the miss ends the run as before', async () => {
    const { d } = world();
    const k = new LeaseKeeper(d);
    await expect(k.want('handsfree', { phonePort: 41234, probeNonce: 'n' })).rejects.toThrow('lease_unreachable');
    expect(calls).toContain('unlease lease00000000001');
  });

  it('a request through the quick fallback (another host) proves nothing about the lease', async () => {
    const { d } = world({ phoneHost: 'random-words.trycloudflare.com' });
    const k = new LeaseKeeper(d);
    await expect(k.want('handsfree', { phonePort: 41234, probeNonce: 'n' })).rejects.toThrow('lease_unreachable');
  });

  it('a request through an earlier run of the same host proves nothing about this run', async () => {
    const { d } = world({ phoneBeforeRun: true });
    const k = new LeaseKeeper(d);
    await expect(k.want('handsfree', { phonePort: 41234, probeNonce: 'n' })).rejects.toThrow('lease_unreachable');
  });

  it('the run kept on proof is probed again later: it stays while the phone keeps coming, ends once probe and phone both go quiet', async () => {
    vi.useFakeTimers();
    const { w, d } = world({ phoneHost: BASE });
    const k = new LeaseKeeper(d);
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    expect(w.asked).toBe(1);
    // The recheck misses, but the phone came in during it: kept up again.
    w.t += KEEPER_OUTSIDE_PROOF_MS;
    await vi.advanceTimersByTimeAsync(KEEPER_OUTSIDE_PROOF_MS);
    expect(w.asked).toBe(2);
    expect(k.state().phase).toBe('up');
    expect(calls.some((c) => c.startsWith('unlease'))).toBe(false);
    // The phone goes quiet and the next recheck misses: the run ends.
    d.probe = async () => { w.asked += 1; w.t += 90_000; return false; };
    w.t += KEEPER_OUTSIDE_PROOF_MS;
    await vi.advanceTimersByTimeAsync(KEEPER_OUTSIDE_PROOF_MS);
    expect(w.asked).toBe(3);
    expect(calls).toContain('unlease lease00000000001');
    expect(k.state().lastError).toBe('lease_unreachable');
    await k.shutdown();
  });

  it('the proof recheck dies with the lease: a shutdown before it fires never probes again', async () => {
    vi.useFakeTimers();
    const { w, d } = world({ phoneHost: BASE });
    const k = new LeaseKeeper(d);
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    await k.shutdown();
    await vi.advanceTimersByTimeAsync(KEEPER_OUTSIDE_PROOF_MS * 2);
    expect(w.asked).toBe(1);
  });
});

describe('the proof recheck never ends an App-only lease (review note 2026-12-13)', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('Return inside the 5 min: the recheck neither probes nor unleases the App hosts left', async () => {
    vi.useFakeTimers();
    let t = 1_000_000;
    let asked = 0;
    const arrivals = new Map<string, number>();
    const d = deps({
      now: () => t,
      lastOutsideRequestAt: (h) => arrivals.get(h) ?? null,
      probe: async () => { asked += 1; arrivals.set(BASE, t + 1_000); t += 90_000; return false; },
    });
    const k = new LeaseKeeper(d);
    await k.setAppListener(listener());
    await k.want('handsfree', { phonePort: 41234, probeNonce: 'n' });
    await k.setAppHosts([K1]);
    await k.drop('handsfree');
    await vi.waitFor(() => expect(k.hosts()).toEqual([host(K1)]));
    const afterDrop = asked;
    t += KEEPER_OUTSIDE_PROOF_MS;
    await vi.advanceTimersByTimeAsync(KEEPER_OUTSIDE_PROOF_MS);
    expect(asked).toBe(afterDrop);
    expect(calls.some((c) => c.startsWith('unlease'))).toBe(false);
    expect(k.hosts()).toEqual([host(K1)]);
    await k.shutdown();
  });
});

describe('the Slack host never waits behind the App cap (owner 2026-12-13: an hour on "Starting")', () => {
  const SK = 'sssslack';
  const slackLink = (): SlackHostLink => ({ key: SK, port: 46000, setProbeNonce: () => undefined });
  const keys = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `k${'abcdefghijklmnop'[i + from]}${'abcdefghijklmnop'[i + from]}a2345`);

  it('fitSlackHost: the Slack key takes a place; warm keys give way last-first; keys asked for their own sake never do', () => {
    const req = keys(8);
    const warm = keys(2, 8);
    const fit = fitSlackHost([...req, ...warm], SK, new Set(warm), 10);
    expect(fit).toEqual({ apps: [...req, warm[0], SK], noRoom: false });
    expect(fitSlackHost(keys(3), SK, new Set(), 10)).toEqual({ apps: [...keys(3), SK], noRoom: false });
    // Ten keys asked for their own sake: no room, and the set sent stays within the cap.
    const full = fitSlackHost(keys(10), SK, new Set(), 10);
    expect(full.noRoom).toBe(true);
    expect(full.apps).toEqual(keys(10));
    // Already in the set: never twice.
    expect(fitSlackHost([SK, ...keys(2)], SK, new Set(), 10).apps).toEqual([...keys(2), SK]);
  });

  it('ten App hosts live (two warm): wanting Slack PUTs ten keys, a warm one giving way, and the host comes up', async () => {
    const req = keys(8);
    const warm = keys(2, 8);
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts([...req, ...warm], warm);
    expect(k.hosts()).toHaveLength(10);
    calls = [];
    await k.setSlack(slackLink());
    // Before the fix the eleventh key was refused by the client itself, every pass, forever.
    expect(edgeCalls()).toHaveLength(1);
    const put = JSON.parse(edgeCalls()[0].replace(/^put \S+ /, '')) as LeaseHostsWant;
    expect(put.apps).toHaveLength(10);
    expect(put.apps).toContain(SK);
    expect(put.apps).not.toContain(warm[1]);
    await vi.waitFor(() => expect(k.slackHost()).toMatchObject({ up: true, error: null, step: null, host: host(SK) }));
    expect(k.state().lastError).toBeNull();
    await k.shutdown();
  });

  it('ten Apps asked for their own sake: the page is told "no room" at once, no edge call fails, nothing loops', async () => {
    const k = new LeaseKeeper(deps());
    await k.setAppListener(listener());
    await k.setAppHosts(keys(10));
    calls = [];
    await k.setSlack(slackLink());
    expect(edgeCalls()).toEqual([]);
    expect(k.slackHost()).toMatchObject({ up: false, error: 'no_room', step: 'address' });
    expect(slackHostViewOf(k.slackHost() as Parameters<typeof slackHostViewOf>[0], Date.now())).toMatchObject({ why: 'failed', error: 'no_room' });
    // One share stops: the Slack host takes the freed place.
    await k.setAppHosts(keys(9));
    await vi.waitFor(() => expect(k.slackHost().up).toBe(true));
    await k.shutdown();
  });

  it('a failed start names its failure and step; Try again starts anew at once and comes up', async () => {
    const k = new LeaseKeeper(deps({ retryMs: 60_000 }));
    leaseAnswer = () => { throw new EdgeError('edge_unreachable', 0); };
    await k.setSlack(slackLink());
    const s = k.slackHost();
    expect(s).toMatchObject({ up: false, step: 'address', error: 'edge_unreachable' });
    expect(s.since).toEqual(expect.any(Number));
    leaseAnswer = null;
    await k.retrySlack();
    expect(k.slackHost()).toMatchObject({ up: true, error: null });
    await k.shutdown();
  });

  it('a probe miss is named lease_unreachable (the check step failed)', async () => {
    const k = new LeaseKeeper(deps({ retryMs: 60_000, probe: async () => false }));
    await k.setSlack(slackLink());
    expect(k.slackHost()).toMatchObject({ up: false, error: 'lease_unreachable' });
    await k.shutdown();
  });

  it('joined to a live lease, the Slack host is Ready only once its own probe answered through the tunnel (A0CRZ6QMXAP)', async () => {
    let slackAnswers = false;
    const asked: string[] = [];
    const k = new LeaseKeeper(deps({ retryMs: 60_000, probe: async (t) => { asked.push(t.path); return t.path === '/slack/probe' ? slackAnswers : true; } }));
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    await k.setSlack(slackLink());
    // Granted at the edge and routed, but not answering yet: not Ready, the check step named.
    await vi.waitFor(() => expect(k.slackHost()).toMatchObject({ up: false, step: 'tunnel', error: 'lease_unreachable' }));
    expect(asked).toContain('/slack/probe');
    slackAnswers = true;
    await k.retrySlack();
    await vi.waitFor(() => expect(k.slackHost()).toMatchObject({ up: true, error: null }));
    // The proof never held the queue: a share change right after answers at once.
    const t0 = Date.now();
    await k.setAppHosts([K1, K2]);
    expect(Date.now() - t0).toBeLessThan(1000);
    await k.shutdown();
  });

  it('a Slack probe still in flight never holds the queue: a share and a Return go through at once (review r1)', async () => {
    let release: (v: boolean) => void = () => undefined;
    const k = new LeaseKeeper(deps({ retryMs: 60_000, probe: (t) => (t.path === '/slack/probe' ? new Promise<boolean>((r) => { release = r; }) : Promise.resolve(true)) }));
    await k.setAppListener(listener());
    await k.setAppHosts([K1]);
    await k.setSlack(slackLink());
    await vi.waitFor(() => expect(k.slackHost()).toMatchObject({ up: false, step: 'check' }));
    await k.setAppHosts([K1, K2]);
    expect(k.hosts()).toContain(host(K2));
    release(true);
    await vi.waitFor(() => expect(k.slackHost().up).toBe(true));
    await k.shutdown();
  });

  it('slackHostViewOf: starting within the budget, "slow" past it, a named failure at once, never "starting" forever', () => {
    const base = { up: false, refused: false, step: 'tunnel' as const, since: 1_000, error: null };
    expect(slackHostViewOf(base, 1_000 + 30_000)).toMatchObject({ why: 'starting', step: 'tunnel', error: null });
    expect(slackHostViewOf(base, 1_000 + SLACK_HOST_START_BUDGET_MS + 1)).toMatchObject({ why: 'failed', error: 'slow' });
    expect(slackHostViewOf({ ...base, error: 'tunnel_failed' }, 2_000)).toMatchObject({ why: 'failed', error: 'tunnel_failed' });
    expect(slackHostViewOf({ ...base, since: null }, 2_000)).toMatchObject({ why: 'failed', error: 'other' });
    expect(slackHostViewOf({ ...base, refused: true }, 2_000)).toMatchObject({ why: 'refused' });
    expect(slackHostViewOf({ ...base, up: true }, 2_000)).toMatchObject({ up: true, why: null, error: null });
  });
});
