// One error line from cloudflared does not end a working tunnel: its address decides (26 Dec 2026).
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askAddress, forgetNetworkForTests, startTunnel, RESTART_WINDOW_MS, safeErrorLine, TunnelSupervisor, type AddressAnswer, type LeaseVerdict, type SupervisorOptions } from '../../src/lib/handsfree/mac/tunnel.js';

const LINE = '2026-12-26T12:34:28Z ERR Register tunnel error from server side error="Unauthorized: Tunnel not found" connIndex=0 event=0 ip=198.41.200.13\n';
const LEASE = { hostname: 'abcdefghij.dreamcontext.app', tunnelId: '11111111-2222-3333-4444-555555555555', credentialsFile: '/c', configFile: '/y' };
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

function rig(check: SupervisorOptions['checkAddress'], over: Partial<SupervisorOptions> = {}) {
  const kids: Array<EventEmitter & { stderr: EventEmitter; exitCode: number | null }> = [];
  const r = {
    kids, gaveUp: '', leases: 0, log: [] as string[], dogs: 0, now: 0, sup: null as unknown as TunnelSupervisor,
    say: (l = LINE) => { kids[kids.length - 1].stderr.emit('data', Buffer.from(l)); },
  };
  r.sup = new TunnelSupervisor({
    bin: '/x', macDir: '/tmp', phonePort: 1, serverPid: process.pid, lease: LEASE,
    startImpl: async () => {
      const c = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 1000 + kids.length, exitCode: null as number | null, signalCode: null,
        kill: () => { if (c.exitCode === null) { c.exitCode = 0; c.emit('exit', 0); } },
      });
      kids.push(c);
      return { child: c as unknown as ChildProcess, url: `https://${LEASE.hostname}`, mode: 'lease' as const };
    },
    watchdogImpl: () => {
      r.dogs++;
      let on = true;
      return { kill() { if (on) { on = false; r.dogs--; } }, pid: 1 } as unknown as ChildProcess;
    },
    refreshLease: async () => { r.leases++; return LEASE; },
    now: () => r.now, log: (l) => r.log.push(l), checkAddress: check, recheckMs: [], ...over,
  }, { onUrl: () => {}, onGiveUp: (w) => { r.gaveUp = w; } });
  return r;
}
const alive: AddressAnswer = { alive: true, saw: 'it answers' };
const dead: AddressAnswer = { alive: false, other: true, saw: 'another server answers there' };

describe('an error line that says the tunnel is gone', () => {
  it('keeps the same tunnel while its address answers, and writes down what it saw', async () => {
    const r = rig(async () => alive);
    await r.sup.start();
    r.say(); await tick();
    r.say(); await tick();
    expect(r.kids).toHaveLength(1);
    expect(r.kids[0].exitCode).toBeNull();
    expect([r.leases, r.gaveUp]).toEqual([0, '']);
    expect(r.log).toHaveLength(2);
    expect(r.log[0]).toMatch(/Unauthorized: Tunnel not found.*it answers; the connection is kept/);
    await r.sup.stop();
  });

  it('replaces a tunnel whose address no longer reaches this Mac', async () => {
    const r = rig(async () => dead);
    await r.sup.start();
    r.say(); await tick();
    expect([r.kids.length, r.kids[0].exitCode, r.leases, r.gaveUp]).toEqual([2, 0, 1, '']);
    expect(r.log[0]).toMatch(/another server answers there; the connection is replaced/);
    await r.sup.stop();
  });

  it('replaces it when the question itself hangs or fails', async () => {
    for (const ask of [() => new Promise<AddressAnswer>(() => {}), async () => { throw new Error('x'); }]) {
      const r = rig(ask, { checkMs: 20 });
      await r.sup.start();
      r.say(); await tick(60);
      expect([r.kids.length, r.leases]).toEqual([2, 1]);
      await r.sup.stop();
    }
  });

  it('asks again later: a deleted tunnel that answered for a moment is still replaced, with no new line', async () => {
    const answers = [alive, dead];
    const r = rig(async () => answers.shift()!, { recheckMs: [40, 80] });
    await r.sup.start();
    r.say(); await tick(10);
    expect(r.kids).toHaveLength(1);
    await tick(80);
    expect([r.kids.length, r.leases]).toEqual([2, 1]);
    await r.sup.stop();
  });

  it('a new error line after a kept one is asked about at once, never held until the next timed ask', async () => {
    const answers = [alive, dead];
    const r = rig(async () => answers.shift()!, { recheckMs: [60_000] });
    await r.sup.start();
    r.say(); await tick();
    expect(r.kids).toHaveLength(1);
    r.say(); await tick();
    expect([r.kids.length, r.leases]).toEqual([2, 1]);
    await r.sup.stop();
  });

  it('a lease the address service no longer knows is replaced, even while the address still answers', async () => {
    const r = rig(async () => alive, { leaseStands: async () => 'gone' });
    await r.sup.start();
    r.say(); await tick();
    expect([r.kids.length, r.leases]).toEqual([2, 1]);
    await r.sup.stop();
  });

  it('a silent address keeps the tunnel only while the lease stands and another connection is up', async () => {
    const silent: AddressAnswer = { alive: false, saw: 'error ETIMEOUT' };
    const r = rig(async () => silent, { leaseStands: async () => 'stands' });
    await r.sup.start();
    r.say('INF Registered tunnel connection connIndex=1\n');
    r.say(); await tick();
    expect([r.kids.length, r.leases]).toEqual([1, 0]);
    r.say('INF Unregistered tunnel connection connIndex=1\n');
    r.say(); await tick();
    expect([r.kids.length, r.leases]).toEqual([2, 1]);
    await r.sup.stop();
    const unknown = rig(async () => silent, { leaseStands: async () => 'unknown' });
    await unknown.sup.start();
    unknown.say('INF Registered tunnel connection connIndex=1\n');
    unknown.say(); await tick();
    expect(unknown.leases).toBe(1);
    await unknown.sup.stop();
  });

  it('reads a line that arrives in two pieces', async () => {
    const r = rig(async () => dead);
    await r.sup.start();
    r.say(LINE.slice(0, 90)); r.say(LINE.slice(90)); await tick();
    expect(r.leases).toBe(1);
    await r.sup.stop();
  });

  it('a stop while the question is open starts nothing', async () => {
    const r = rig(() => new Promise((d) => setTimeout(() => d(dead), 20)));
    await r.sup.start();
    r.say();
    await r.sup.stop(); await tick(50);
    expect([r.kids.length, r.leases, r.gaveUp]).toEqual([1, 0, '']);
  });

  it('a second loss soon after gives up and leaves no watchdog; one long after gets a fresh lease again', async () => {
    const r = rig(async () => dead);
    await r.sup.start();
    r.say(); await tick();
    r.now = RESTART_WINDOW_MS;
    r.say(); await tick();
    expect([r.kids.length, r.leases, r.gaveUp]).toEqual([3, 2, '']);
    r.now += 1000;
    r.say(); await tick();
    expect([r.leases, r.gaveUp, r.dogs]).toEqual([2, 'lease_reaped', 0]);
  });
});

describe('a starting lease tunnel', () => {
  const start = (leaseStands: (() => Promise<LeaseVerdict>) | undefined, timeoutMs: number) => {
    forgetNetworkForTests();
    const c = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 1, killed: false, kill: () => { c.killed = true; return true; } });
    const dir = mkdtempSync(join(tmpdir(), 'reaped-line-'));
    const run = startTunnel({ bin: '/x', macDir: dir, phonePort: 1, lease: LEASE, timeoutMs, leaseStands, spawnImpl: () => c as unknown as ChildProcess });
    return { c, run, say: (l: string) => c.stderr.emit('data', Buffer.from(l)) };
  };

  it('waits through a refused first try of a new tunnel', async () => {
    const s = start(async () => 'stands', 1000);
    s.say(LINE); await tick();
    s.say('INF Registered tunnel connection connIndex=0\n');
    await expect(s.run).resolves.toMatchObject({ mode: 'lease' });
    expect(s.c.killed).toBe(false);
  });

  it('ends at once when the lease is gone or nobody can be asked, and after the wait when it stays refused', async () => {
    for (const [ask, ms] of [[async () => 'gone', 5000], [undefined, 5000], [async () => 'stands', 40]] as const) {
      const s = start(ask as (() => Promise<LeaseVerdict>) | undefined, ms); s.say(LINE);
      await expect(s.run).rejects.toThrow('lease_reaped');
    }
  });
});

describe('the record and the question', () => {
  it('writes no id, host, ip, path or secret', () => {
    const out = safeErrorLine(`x\n${LINE.trim()} tunnelID=11111111-2222-3333-4444-555555555555 host=abcdefghij.dreamcontext.app key=abcdefghij-abcd2345 path=/Users/me/tunnel-lease.json s=QWxhZGRpbjpvcGVuIHNlc2FtZQabcdefGHIJKLmnopqrstuvwx`);
    expect(out).toContain('Unauthorized: Tunnel not found');
    expect(out).not.toMatch(/[0-9/]|dreamcontext|abcdefghij|QWx|Users/);
  });

  it('ours = alive; another value ends the asking at once; an error is asked again until the budget', async () => {
    const t = { url: 'https://h', path: '/api/health', header: 'x', nonce: 'mine' };
    expect(await askAddress(t, { get: async () => ({ status: 200, value: 'mine' }) })).toEqual({ alive: true, saw: 'it answers' });
    let n = 0;
    expect(await askAddress(t, { get: async () => { n++; return { status: 200, value: 'theirs' }; } })).toEqual({ alive: false, other: true, saw: 'another server answers there' });
    expect(n).toBe(1);
    const miss = await askAddress(t, { budgetMs: 60, stepMs: 10, get: async () => { n++; return { status: 530, value: null }; } });
    expect(miss.alive).toBe(false);
    expect(miss.saw).toMatch(/HTTP 530/);
    expect(n).toBeGreaterThan(2);
  });
});
