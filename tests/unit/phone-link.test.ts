/**
 * The phone link (plan telefon-handsfree-ayir, D1-D3, D8, D9, C1; criteria 1, 5, 8, 9, 17):
 * up while `paired`, `pairing` or `run` holds, hands-free or not; ONE transport retry (60 s
 * doubling to 15 min) for the keeper lease and the own-domain supervisor; quick only for a run or
 * a pairing; the awake hold only for a kept device; the exposure epoch only on a real change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHONE_ACTIVITY_HOLD_MS, PHONE_LINK_HOLD_ID, PAIRING_WINDOW_MS, PhoneLink, type LinkSupervisor, type PhoneLinkDeps } from '../../src/lib/handsfree/mac/phone-link.js';
import { ensureIdentity, writeEdgeRecord } from '../../src/lib/handsfree/mac/identity.js';
import { EdgeError } from '../../src/lib/handsfree/mac/edge-client.js';
import { KEEPER_RETRY_MAX_MS, KEEPER_RETRY_MS } from '../../src/lib/handsfree/mac/lease-keeper.js';
import { fixedCredentialsPath, fixedRecordPath } from '../../src/lib/handsfree/mac/tunnel.js';

const SLUG = 'k7m2q6xw4b';
const HOST = `${SLUG}.dreamcontext.app`;
const BASE = `https://${HOST}`;
const QUICK = 'https://quiet-lake-1234.trycloudflare.com';
const OWN = 'phone.example.com';

type Ev = { up: Set<(e: { url: string; hosts: string[]; restarted: boolean }) => void>; down: Set<(e: { reason: string }) => void> };

/** The keeper as the link sees it: want/drop of its `handsfree` reason, and its up/down events. */
class FakeKeeper {
  fail: unknown = null;
  wants = 0;
  drops = 0;
  held = false;
  readonly ev: Ev = { up: new Set(), down: new Set() };
  want = vi.fn(async () => {
    this.wants++;
    if (this.fail) throw this.fail;
    this.held = true;
    return BASE;
  });
  drop = vi.fn(async () => { this.drops++; this.held = false; });
  on(event: keyof Ev, fn: never): () => void { (this.ev[event] as Set<unknown>).add(fn); return () => { (this.ev[event] as Set<unknown>).delete(fn); }; }
  emitDown(): void { for (const f of [...this.ev.down]) f({ reason: 'gave_up' }); }
  emitUp(restarted = false): void { for (const f of [...this.ev.up]) f({ url: BASE, hosts: [HOST], restarted }); }
}

class FakeStore {
  passphraseVerifier: unknown = { v: 1 };
  kept = new Set<string>(['kept-1']);
  session = new Set<string>(['session-1']);
  expiry: number | null = null;
  keptDeviceHashes(): Set<string> { return new Set(this.kept); }
  isKeptDeviceHash(h: string | null | undefined): boolean { return !!h && this.kept.has(h); }
  nextKeptExpiry(): number | null { return this.expiry; }
}

let home: string;
let keeper: FakeKeeper;
let store: FakeStore;
let events: string[];
let exposures: string[][];
let projects: string[];
let sups: Array<LinkSupervisor & { gaveUp: (why: string) => void; running: boolean }>;
let supFail: boolean;
let awake: { acquire: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> };

function supervisorFactory(): NonNullable<PhoneLinkDeps['makeSupervisor']> {
  return (o, e) => {
    const url = o.fixed ? `https://${o.fixed.hostname}` : QUICK;
    const s = {
      pid: 4242 as number | null,
      url,
      running: true,
      gaveUp: (why: string) => { s.running = false; e.onGiveUp?.(why as never); },
      start: vi.fn(async () => {
        events.push(`sup:start:${o.fixed ? 'own' : 'quick'}`);
        if (supFail) throw new Error('no cloudflared');
        return { child: null as never, url, mode: o.fixed ? 'fixed' as const : 'quick' as const };
      }),
      stop: vi.fn(async () => { s.running = false; events.push(`sup:stop:${o.fixed ? 'own' : 'quick'}`); }),
    };
    sups.push(s as never);
    return s as never;
  };
}

function link(over: Partial<PhoneLinkDeps> = {}): PhoneLink {
  return new PhoneLink({
    home,
    serverPid: 777,
    keeper: () => keeper as never,
    store: () => store,
    supported: () => true,
    listProjects: () => projects,
    startListener: async () => { events.push('listener:start'); return { port: 41234 }; },
    stopListener: async () => { events.push('listener:stop'); },
    setPublicOrigin: (o) => { events.push(`origin:${o}`); },
    setProbeNonce: () => {},
    setExposedVaults: (n) => { exposures.push([...n]); },
    ensureBinary: async () => '/bin/cloudflared',
    makeSupervisor: supervisorFactory(),
    probe: async () => true,
    notify: (t) => { events.push(`notify:${t}`); },
    lang: () => 'en',
    awake,
    releasePhoneSessions: () => { events.push('release'); return 1; },
    landPhoneTabs: async (v, o) => { events.push(`land:${v.join(',')}:${o.copy ? 'copy' : 'move'}`); return 1; },
    ...over,
  });
}

function lease(): void {
  ensureIdentity(home);
  writeEdgeRecord(home, SLUG, HOST);
}

function ownDomain(): void {
  const dir = join(home, '.dreamcontext', 'handsfree-mac');
  mkdirSync(dir, { recursive: true });
  writeFileSync(fixedRecordPath(dir), JSON.stringify({ hostname: OWN, tunnelId: 't-1', name: 'dc-phone' }));
  writeFileSync(fixedCredentialsPath(dir), '{}');
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'phone-link-'));
  keeper = new FakeKeeper();
  store = new FakeStore();
  events = [];
  exposures = [];
  projects = ['proj', 'other'];
  sups = [];
  supFail = false;
  awake = { acquire: vi.fn(), release: vi.fn() };
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

describe('reasons (D2, criterion 1)', () => {
  it('paired: a passphrase, a fixed address and a live kept device bring the link up on the lease, no run needed', async () => {
    lease();
    const l = link();
    await l.sync();
    expect(l.has('paired')).toBe(true);
    expect(l.status()).toEqual({ phase: 'up', url: BASE, mode: 'lease', reason: null });
    expect(keeper.want).toHaveBeenCalledWith('handsfree', { phonePort: 41234, probeNonce: expect.any(String) });
    expect(events).toContain('listener:start');
    expect(l.exposedVaults()).toEqual(['proj', 'other']);
  });

  it('no paired without a kept device, a passphrase, a fixed address or macOS', async () => {
    lease();
    store.kept.clear();
    const a = link();
    await a.sync();
    expect(a.status().phase).toBe('off');
    store.kept.add('kept-1');
    store.passphraseVerifier = null;
    await a.sync();
    expect(a.status().phase).toBe('off');
    store.passphraseVerifier = { v: 1 };
    const b = link({ supported: () => false });
    await b.sync();
    expect(b.status().phase).toBe('off');
    rmSync(join(home, '.dreamcontext'), { recursive: true, force: true });
    const c = link();
    await c.sync();
    expect(c.status().phase).toBe('off');
    expect(events).not.toContain('listener:start');
  });

  it('the last kept device revoked: the link goes down, the move form runs (release, then land) (G3, criterion 5)', async () => {
    lease();
    const l = link();
    await l.sync();
    events.length = 0;
    store.kept.clear();
    await l.sync();
    expect(l.status().phase).toBe('off');
    expect(keeper.drop).toHaveBeenCalledWith('handsfree');
    expect(events.indexOf('release')).toBeLessThan(events.indexOf('listener:stop'));
    expect(events).toContain('land:proj,other:move');
  });

  it('run on a Mac with no fixed address keeps today\'s coupling: quick, and down when it drops', async () => {
    const l = link();
    const st = await l.want('run');
    expect(st).toMatchObject({ phase: 'up', url: QUICK, mode: 'quick' });
    await l.drop('run');
    expect(l.status().phase).toBe('off');
    expect(events).toContain('sup:stop:quick');
  });

  it('a run on a paired link changes nothing on the transport (D4, criterion 2)', async () => {
    lease();
    const l = link();
    await l.sync();
    const before = [keeper.wants, events.filter((e) => e === 'listener:start').length];
    await l.want('run');
    await l.drop('run');
    expect([keeper.wants, events.filter((e) => e === 'listener:start').length]).toEqual(before);
    expect(l.status().phase).toBe('up');
    expect(keeper.drop).not.toHaveBeenCalled();
  });

  it('pairing holds the link for 10 minutes, then lets go (a cancelled QR closes it at once)', async () => {
    vi.useFakeTimers();
    lease();
    store.kept.clear();
    const l = link();
    await l.want('pairing');
    expect(l.status().phase).toBe('up');
    await vi.advanceTimersByTimeAsync(PAIRING_WINDOW_MS + 10);
    await l.settle();
    expect(l.has('pairing')).toBe(false);
    expect(l.status().phase).toBe('off');
    await l.want('pairing');
    await l.drop('pairing');
    expect(l.status().phase).toBe('off');
  });

  it('a kept device\'s expiry fires no store event: one timer recomputes paired', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    lease();
    store.expiry = 1_000_000 + 60_000;
    const l = link({ now: () => Date.now() });
    await l.sync();
    expect(l.status().phase).toBe('up');
    store.kept.clear();
    store.expiry = null;
    await vi.advanceTimersByTimeAsync(62_000);
    await l.settle();
    expect(l.status().phase).toBe('off');
  });

  it('shutdown lands and releases nothing; the keeper is not asked (its own shutdown ends the lease)', async () => {
    lease();
    const l = link();
    await l.sync();
    events.length = 0;
    await l.shutdown();
    expect(events).toEqual(['listener:stop']);
    expect(keeper.drop).not.toHaveBeenCalled();
  });
});

describe('one transport retry (D3, criterion 9)', () => {
  it('paired only and the lease failing: no quick tunnel, "retrying" with the reason, 60 s doubling to 15 min', async () => {
    vi.useFakeTimers();
    lease();
    keeper.fail = new EdgeError('edge_full', 503, 'full');
    const l = link();
    await l.sync();
    expect(l.status()).toMatchObject({ phase: 'retrying', url: null, reason: 'edge_full' });
    expect(events.some((e) => e.startsWith('sup:start'))).toBe(false);
    const at = (n: number) => keeper.wants === n;
    expect(at(1)).toBe(true);
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MS - 10);
    expect(at(1)).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    await l.settleRetry();
    expect(at(2)).toBe(true);
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MS * 2 + 10);
    await l.settleRetry();
    expect(at(3)).toBe(true);
    // The delay caps at 15 minutes.
    for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MAX_MS + 10); await l.settleRetry(); }
    const n = keeper.wants;
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MAX_MS + 10);
    await l.settleRetry();
    expect(keeper.wants).toBe(n + 1);
    keeper.fail = null;
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MAX_MS + 10);
    await l.settleRetry();
    expect(l.status()).toMatchObject({ phase: 'up', mode: 'lease', reason: null });
  });

  it('keeper down while paired: back up after the retry (drop then want), one notice per episode', async () => {
    vi.useFakeTimers();
    lease();
    const l = link();
    await l.sync();
    keeper.emitDown();
    expect(l.status().phase).toBe('retrying');
    expect(events.filter((e) => e === 'notify:The phone connection dropped')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MS + 10);
    await l.settleRetry();
    expect(keeper.drop).toHaveBeenCalled();
    expect(l.status()).toMatchObject({ phase: 'up', url: BASE });
  });

  it('a keeper up from its own App-host retry clears the link\'s timer: up, no extra want (no churn)', async () => {
    vi.useFakeTimers();
    lease();
    const l = link();
    await l.sync();
    keeper.fail = new EdgeError('edge_unreachable', 0, 'down');
    keeper.emitDown();
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MS + 10);
    await l.settleRetry();
    expect(l.status().phase).toBe('retrying');
    const wants = keeper.wants;
    // The keeper still holds our reason (wanted, not dropped): its own retry brings the base back.
    (l as unknown as { kHeld: boolean }).kHeld = true;
    keeper.emitUp(false);
    expect(l.status()).toMatchObject({ phase: 'up', mode: 'lease' });
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MAX_MS * 2);
    await l.settleRetry();
    expect(keeper.wants).toBe(wants);
  });

  it('own domain, paired only, the supervisor gives up: back after the retry with a fresh cloudflared', async () => {
    vi.useFakeTimers();
    ownDomain();
    const l = link();
    await l.sync();
    expect(l.status()).toMatchObject({ phase: 'up', url: `https://${OWN}`, mode: 'fixed' });
    expect(keeper.want).not.toHaveBeenCalled();
    sups[0].gaveUp('max_restarts');
    expect(l.status().phase).toBe('retrying');
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MS + 10);
    await l.settleRetry();
    expect(sups).toHaveLength(2);
    expect(l.status()).toMatchObject({ phase: 'up', mode: 'fixed' });
  });

  it('own domain: a tunnel the check finds stopped is retried', async () => {
    vi.useFakeTimers();
    ownDomain();
    const l = link({ checkMs: 1_000 });
    await l.sync();
    sups[0].running = false;
    await vi.advanceTimersByTimeAsync(1_010);
    expect(l.status().phase).toBe('retrying');
  });

  it('a pairing in the same failing state falls back to quick with today\'s reason line', async () => {
    lease();
    store.kept.clear();
    keeper.fail = new EdgeError('edge_unreachable', 0, 'down');
    const l = link();
    const st = await l.want('pairing');
    expect(st).toMatchObject({ phase: 'up', url: QUICK, mode: 'quick', reason: 'edge_unreachable' });
  });

  it('a run on a quick fallback that ends leaves only paired: the link moves back to the fixed address', async () => {
    lease();
    keeper.fail = new EdgeError('edge_unreachable', 0, 'down');
    const l = link();
    await l.want('run');
    expect(l.status().mode).toBe('quick');
    await l.sync();
    keeper.fail = null;
    await l.drop('run');
    await l.settle();
    expect(events).toContain('sup:stop:quick');
    expect(l.status()).toMatchObject({ phase: 'up', mode: 'lease', url: BASE });
  });

  // Moved from mac-session.test.ts (its lease-retry group, Superseded row D3): the same
  // expectations, now on the link's reasons.
  it('a run on the quick fallback wins its permanent address back by itself, with a growing wait; the quick tunnel stops', async () => {
    vi.useFakeTimers();
    lease();
    store.kept.clear();
    keeper.fail = new EdgeError('cf_error', 502, 'x');
    const l = link();
    await l.want('run');
    expect(l.status()).toMatchObject({ mode: 'quick', reason: 'edge_error' });
    keeper.fail = new EdgeError('edge_full', 503, 'x');
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MS + 10);
    await l.settleRetry();
    expect(l.status().mode).toBe('quick');
    keeper.fail = null;
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MS * 2 + 10);
    await l.settleRetry();
    expect(l.status()).toMatchObject({ phase: 'up', mode: 'lease', url: BASE, reason: null });
    expect(keeper.wants).toBe(3);
    expect(events).toContain('sup:stop:quick');
    expect(events).toContain('notify:Hands-free: permanent address back');
  });

  it('a banned address or a too-old client is never retried', async () => {
    vi.useFakeTimers();
    for (const e of [new EdgeError('banned', 403, 'x'), new EdgeError('client_too_old', 426, 'x')]) {
      lease();
      store.kept.clear();
      keeper = new FakeKeeper();
      keeper.fail = e;
      const l = link();
      await l.want('run');
      await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MAX_MS * 3);
      await l.settleRetry();
      expect(keeper.wants).toBe(1);
      expect(l.status().mode).toBe('quick');
      await l.drop('run');
    }
  });

  it('the last reason dropped before the next try: nothing is tried any more; a try in flight lets its lease go again', async () => {
    vi.useFakeTimers();
    lease();
    store.kept.clear();
    keeper.fail = new EdgeError('cf_error', 502, 'x');
    const l = link();
    await l.want('run');
    await l.drop('run');
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MAX_MS * 2);
    await l.settleRetry();
    expect(keeper.wants).toBe(1);
    expect(l.status().phase).toBe('off');
    // In flight: the want resolves after the drop was asked; the queue lets it go again.
    keeper.fail = null;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const slow = link({ probe: async () => true });
    keeper.want.mockImplementationOnce(async () => { keeper.wants++; keeper.fail = new EdgeError('cf_error', 502, 'x'); throw keeper.fail; });
    await slow.want('run');
    keeper.fail = null;
    keeper.want.mockImplementationOnce(async () => { keeper.wants++; await gate; keeper.held = true; return BASE; });
    await vi.advanceTimersByTimeAsync(KEEPER_RETRY_MS + 10);
    const dropped = slow.drop('run');
    release();
    await dropped;
    await slow.settleRetry();
    await slow.settle();
    expect(slow.status().phase).toBe('off');
    expect(keeper.held).toBe(false);
  });

  it('a wake while retrying tries now (D6): retryNow does not wait for the timer', async () => {
    vi.useFakeTimers();
    lease();
    keeper.fail = new EdgeError('edge_unreachable', 0, 'down');
    const l = link();
    await l.sync();
    keeper.fail = null;
    l.retryNow();
    await l.settleRetry();
    expect(l.status().phase).toBe('up');
  });
});

describe('the awake hold (D8, criterion 8)', () => {
  it('a kept device holds caffeinate for 10 minutes after its last request; a session or unknown device never', async () => {
    vi.useFakeTimers();
    lease();
    const l = link();
    await l.sync();
    l.touch('session-1');
    l.touch('nobody');
    l.touch(null);
    expect(awake.acquire).not.toHaveBeenCalled();
    l.touch('kept-1');
    l.touch('kept-1');
    expect(awake.acquire).toHaveBeenCalledTimes(1);
    expect(awake.acquire).toHaveBeenCalledWith(PHONE_LINK_HOLD_ID);
    expect(PHONE_LINK_HOLD_ID).toBe('handsfree:phone-link');
    await vi.advanceTimersByTimeAsync(PHONE_ACTIVITY_HOLD_MS - 1_000);
    l.touch('kept-1');
    await vi.advanceTimersByTimeAsync(PHONE_ACTIVITY_HOLD_MS - 1_000);
    expect(awake.release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(awake.release).toHaveBeenCalledWith(PHONE_LINK_HOLD_ID);
  });

  it('nothing is held with no phone activity, or while the link is down', async () => {
    const l = link();
    l.touch('kept-1');
    expect(awake.acquire).not.toHaveBeenCalled();
  });
});

describe('exposure (D9, criterion 17)', () => {
  it('a device change that keeps the set bumps nothing; link up and down do; a registry change does', async () => {
    lease();
    const l = link();
    await l.sync();
    expect(exposures).toEqual([['proj', 'other']]);
    store.kept.add('kept-2');
    await l.sync();
    l.check();
    expect(exposures).toHaveLength(1);
    projects = ['proj', 'other', 'third'];
    l.check();
    expect(exposures.at(-1)).toEqual(['proj', 'other', 'third']);
    store.kept.clear();
    await l.sync();
    expect(exposures.at(-1)).toEqual([]);
  });
});
