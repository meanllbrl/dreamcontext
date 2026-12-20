// telefon-app-acilis-hiz: every App the owner's phone can open has its permanent host (and so its
// DNS record) live before the first tap, a host that stops qualifying for a moment is held instead
// of deleted, and a still-coming open tells the phone which step it is in.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppRecord } from '../../src/lib/apps/registry.js';
import { AppHostStore, desiredAppHosts } from '../../src/server/shares/app-hosts.js';
import { createAppHostRoot, HOST_GRACE_MS, RETIRE_HOLD_MS, type AppHostRoot, type KeeperView } from '../../src/server/shares/app-host-root.js';

const DEVICE = 'b2'.repeat(32);

let home: string;
let clock: number;
/** Real time since the test began rides on the fake clock: the open's 5 s wait ends. */
let t0: number;
const now = (): number => clock + (Date.now() - t0);
let store: AppHostStore;
let apps: AppRecord[];
let exposed: Set<string>;
let kept: Set<string>;
let keys: string[];
let live: boolean;
let answers: boolean;
let root: AppHostRoot;

const app = (slug: string, hash: string, extra: Partial<AppRecord> = {}): AppRecord => ({ slug, hash, name: slug, vault: 'acme', projectRoot: '/p/acme', root: `/p/acme-apps/${slug}`, ...extra } as unknown as AppRecord);

function keeper(): KeeperView {
  return {
    setAppHosts: async (next) => { keys = [...next]; },
    appHost: (key) => (live && keys.includes(key) ? `mac-${key}.dreamcontext.app` : null),
    available: () => true,
    state: () => ({ phase: 'starting', lastError: null }),
    refusal: () => null,
    appHostsMissing: () => false,
    recheckAppHosts: async () => true,
    on: () => () => {},
  };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-warm-'));
  clock = 1_800_000_000_000;
  t0 = Date.now();
  store = new AppHostStore({ home: () => home, now: () => clock, onChange: () => {} });
  apps = [app('one', 'h1'), app('two', 'h2'), app('three', 'h3')];
  exposed = new Set(['acme']);
  kept = new Set([DEVICE]);
  keys = [];
  live = true;
  answers = true;
  root = createAppHostRoot({
    store,
    keeper: keeper(),
    apps: () => apps,
    projectOf: (r) => (r as unknown as { vault: string }).vault,
    projectExposed: (name) => exposed.has(name),
    widgetOn: () => new Set(),
    keptDevices: () => kept,
    phoneHold: () => () => {},
    holder: () => null,
    cutInvalid: () => 0,
    probeHost: async () => answers,
    now,
    log: () => {},
  });
});

afterEach(() => {
  root.stop();
  rmSync(home, { recursive: true, force: true });
});

describe('warm hosts for every phone-openable App', () => {
  it('an App never opened on the phone gets its key and its host before any tap', async () => {
    expect(store.list()).toHaveLength(0);
    await root.recompute();
    const minted = apps.map((a) => store.byHash(a.hash)?.key);
    expect(minted.every(Boolean)).toBe(true);
    expect([...keys].sort()).toEqual([...minted].sort());
    for (const k of keys) expect(root.desired().reasons[k]).toBe('warm');
  });

  it('no kept phone: no key is minted and no host is made', async () => {
    kept = new Set();
    await root.recompute();
    expect(store.list()).toHaveLength(0);
    expect(keys).toEqual([]);
  });

  it('an App the owner stopped or whose project is not exposed gets no key', async () => {
    apps = [app('one', 'h1', { stoppedByOwner: true }), app('two', 'h2', { vault: 'other' } as Partial<AppRecord>)];
    await root.recompute();
    expect(store.list()).toHaveLength(0);
  });
});

describe('removing an App', () => {
  it('a recompute between the host record going and the unregister mints no key again', async () => {
    await root.recompute();
    const k = store.byHash('h1')!.key;
    root.appRemoved('h1');
    store.remove('h1');
    await root.recompute(); // the App is still registered here (unregister comes last)
    expect(store.byHash('h1')).toBeNull();
    expect(keys).not.toContain(k);
    apps = apps.filter((a) => a.hash !== 'h1');
    await root.recompute();
    expect(store.byHash('h1')).toBeNull();
  });

  it('an App restored with the same hash before any pass saw it gone is warm again after the hold', async () => {
    await root.recompute();
    root.appRemoved('h1');
    store.remove('h1');
    await root.recompute();
    expect(store.byHash('h1')).toBeNull();
    expect(await root.openForPhone('h1', DEVICE)).toMatchObject({ ok: false, code: 'not_found' });
    clock += RETIRE_HOLD_MS; // restored (still registered, same hash): the hold runs out
    await root.recompute();
    expect(store.byHash('h1')).not.toBeNull();
  });
});

describe('a host is held through a flicker (its DNS record is not deleted)', () => {
  it('an exposure flicker keeps every host; past the grace they go', async () => {
    await root.recompute();
    const before = [...keys].sort();
    expect(before).toHaveLength(3);
    exposed = new Set();
    clock += 60_000;
    await root.recompute();
    expect([...keys].sort()).toEqual(before);
    clock += HOST_GRACE_MS;
    await root.recompute();
    expect(keys).toEqual([]);
  });

  it('the owner Stop still takes its App host out at once', async () => {
    await root.recompute();
    const k = store.byHash('h1')!.key;
    expect(keys).toContain(k);
    apps = apps.map((a) => (a.hash === 'h1' ? { ...a, stoppedByOwner: true } : a));
    root.ownerStopChanged('h1', true);
    await root.recompute();
    expect(keys).not.toContain(k);
  });
});

describe('warm order', () => {
  it('the App the owner touched last stays warm first when the cap cuts', () => {
    const s = new AppHostStore({ home: () => home, now: () => clock, onChange: () => {} });
    const ka = s.ensureKey('ha');
    const kb = s.ensureKey('hb');
    s.mintOwnerOpen(kb, DEVICE);
    clock += 10 * 24 * 60 * 60_000; // the ticket expired long ago: still the latest touch
    const d = desiredAppHosts({ records: s.list(), stopped: new Set(), exposed: new Set(['ha', 'hb']), widgetOn: new Set(), keptDevices: new Set([DEVICE]), now: clock, cap: 1 });
    expect(d.keys).toEqual([kb]);
    expect(d.cut).toEqual([ka]);
  });
});

describe('the open says where it stands', () => {
  it('no host yet: host_not_ready with step address; routed but not answering: step reach', async () => {
    live = false;
    const r1 = await root.openForPhone('h1', DEVICE);
    expect(r1).toMatchObject({ ok: false, code: 'host_not_ready', step: 'address' });
    live = true;
    answers = false;
    await root.recompute();
    const r2 = await root.openForPhone('h1', DEVICE);
    expect(r2).toMatchObject({ ok: false, code: 'host_not_ready', step: 'reach' });
  }, 20_000);

  it('the host answers: the install page', async () => {
    await root.recompute();
    const r = await root.openForPhone('h2', DEVICE);
    expect(r.ok).toBe(true);
  });
});
