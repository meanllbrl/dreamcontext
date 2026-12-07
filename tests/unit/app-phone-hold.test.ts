// app-sabit-pwa D20, D3 b, C2: an App live for the owner's own phone (an owner session on a kept
// device, no window open on the Mac) keeps its backend across sweeps through one runtime phone hold;
// the owner's Stop releases the hold, takes its host out of the set and cuts its sockets; Start
// brings both back. The App host root runs on fakes, the runtime is a real AppRuntime.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { registerApp, updateApp, type AppRecord } from '../../src/lib/apps/registry.js';
import { onOwnerStopChange, runtimeFor, stopAllRuntimes, type AppRuntime } from '../../src/lib/apps/supervisor.js';
import { AppHostStore } from '../../src/server/shares/app-hosts.js';
import { createAppHostRoot, exposedProjects, type AppHostRoot, type KeeperView } from '../../src/server/shares/app-host-root.js';

const FIXTURE = join(__dirname, '..', 'fixtures', 'apps', 'echo-backend');
const PATH = [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin'].join(delimiter);
const DEVICE = 'a1'.repeat(32);
const HOUR = 60 * 60_000;
const cleanup: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); cleanup.push(d); return d; };

let home: string;
let project: string;
let rec: AppRecord;
let rt: AppRuntime;
let clock = Date.now();
let store: AppHostStore;
let keys: string[] = [];
let cuts: string[] = [];
let refused: string | null = null;
/** The keeper's phase and last error as the root reads them; `dark`: no host comes up. */
let kState: { phase: string; lastError: string | null } = { phase: 'idle', lastError: null };
let dark = false;
/** The live edge is a pre-App-hosts build; `redeployed`: the recheck finds it updated. */
let oldEdge = false;
let redeployed = false;
let rechecks = 0;
let root: AppHostRoot;
let offStop: () => void = () => {};

function keeper(): KeeperView {
  return {
    setAppHosts: async (next) => { keys = [...next]; },
    appHost: (key) => (!dark && keys.includes(key) && key !== refused ? `demo-mac-${key}.dreamcontext.app` : null),
    available: () => true,
    state: () => kState,
    refusal: (key) => (key === refused ? 'edge_full' : null),
    appHostsMissing: () => oldEdge,
    recheckAppHosts: async () => { rechecks += 1; if (redeployed) oldEdge = false; return !oldEdge; },
    on: () => () => {},
  };
}

beforeAll(async () => {
  home = tmp('dc-phold-home-');
  project = join(realpathSync(tmp('dc-phold-proj-')), 'acme');
  mkdirSync(join(project, '_dream_context'), { recursive: true });
  const root0 = join(`${project}-apps`, 'echo');
  mkdirSync(dirname(root0), { recursive: true });
  cpSync(FIXTURE, root0, { recursive: true });
  writeFileSync(join(root0, 'dreamcontext-app.json'), JSON.stringify({ slug: 'echo', name: 'App echo', backend: { command: 'node server.mjs', health: '/health' } }));
  rec = registerApp(home, { projectRoot: project, vault: 'acme', slug: 'echo', name: 'App echo', root: root0 });
  rt = runtimeFor(rec, { home, loginPath: async () => PATH, noWatch: true, now: () => clock });
  await rt.ensureRunning();

  store = new AppHostStore({ home: () => home, now: () => clock, onChange: () => {} });
  const key = store.ensureKey(rec.hash);
  store.mintSession(key, { kind: 'owner', deviceId: DEVICE, label: 'Telefon' });
  root = createAppHostRoot({
    store,
    keeper: keeper(),
    apps: () => [rec],
    projectOf: () => 'acme',
    projectExposed: exposedProjects([], () => ['acme']),
    widgetOn: () => new Set(),
    keptDevices: () => new Set([DEVICE]),
    phoneHold: (r) => runtimeFor(r).acquirePhone(),
    holder: () => rt,
    cutInvalid: (k) => { cuts.push(k); return 0; },
    probeHost: async () => true,
    now: () => clock,
    log: () => {},
  });
  offStop = onOwnerStopChange((hash, stopped) => root.ownerStopChanged(hash, stopped));
}, 60_000);

afterAll(() => {
  offStop();
  root?.stop();
  stopAllRuntimes();
  for (const d of cleanup) rmSync(d, { recursive: true, force: true });
});

const keyOf = (): string => store.byHash(rec.hash)!.key;

function setStopped(stopped: boolean): void {
  const next = updateApp(home, rec.projectRoot, rec.slug, { stoppedByOwner: stopped });
  if (!next) throw new Error('the App record did not update');
  rec = next;
  // The supervisor's record change is what tells the root (noteOwnerStop inside setRecord).
  rt.setRecord(next);
}

describe('the phone hold (D20)', () => {
  it('an owner-only App keeps its backend across sweeps with no window open', async () => {
    await root.recompute();
    expect(keys).toEqual([keyOf()]);
    expect(root.desired().reasons[keyOf()]).toBe('owner');
    expect(rt.phoneLeaseCount()).toBe(1);
    expect(rt.liveWindows()).toBe(0);
    for (let i = 0; i < 3; i++) {
      clock += 30_000;
      expect(rt.sweep()).toBe(false);
    }
    expect(rt.status().state).toBe('running');
    // A second pass keeps the one hold (no second lease).
    await root.recompute();
    expect(rt.phoneLeaseCount()).toBe(1);
    expect(root.liveHostOf(rec.hash)).toBe(`demo-mac-${keyOf()}.dreamcontext.app`);
  }, 30_000);

  it('Stop releases the hold, takes the host out and cuts its sockets; the sweep stops the backend', async () => {
    cuts = [];
    setStopped(true);
    await root.recompute();
    expect(cuts).toContain(keyOf());
    expect(keys).toEqual([]);
    expect(rt.phoneLeaseCount()).toBe(0);
    expect(root.stopped(rec.hash)).toBe(true);
    expect(rt.sweep()).toBe(true);
    const open = await root.openForPhone(rec.hash, DEVICE);
    expect(open).toMatchObject({ ok: false, status: 409, code: 'app_stopped' });
  }, 30_000);

  it('Start brings the host and the hold back', async () => {
    setStopped(false);
    await root.recompute();
    expect(keys).toEqual([keyOf()]);
    expect(rt.phoneLeaseCount()).toBe(1);
    expect(root.stopped(rec.hash)).toBe(false);
    clock += HOUR;
    const open = await root.openForPhone(rec.hash, DEVICE);
    expect(open.ok).toBe(true);
    if (open.ok) expect(open.url).toMatch(new RegExp(`^https://demo-mac-${keyOf()}\\.dreamcontext\\.app/__share/install\\?i=`));
  }, 30_000);

  it('a lease that failed with the App in the set answers address_down at once, never a 5 s "try again" (telefon-akici 11)', async () => {
    await root.recompute();
    dark = true;
    kState = { phase: 'retrying', lastError: 'lease_unreachable' };
    try {
      const t0 = Date.now();
      const open = await root.openForPhone(rec.hash, DEVICE);
      expect(open).toMatchObject({ ok: false, status: 503, code: 'address_down' });
      expect(Date.now() - t0).toBeLessThan(1_000);
    } finally { dark = false; kState = { phase: 'idle', lastError: null }; }
  }, 30_000);

  it('a retrying keeper with this key refused by the App pool still answers edge_full, never address_down', async () => {
    await root.recompute();
    refused = keyOf();
    kState = { phase: 'retrying', lastError: 'edge_full' };
    try {
      const open = await root.openForPhone(rec.hash, DEVICE);
      expect(open).toMatchObject({ ok: false, status: 409, code: 'edge_full' });
    } finally { refused = null; kState = { phase: 'idle', lastError: null }; }
  }, 30_000);

  it('a lease still starting answers host_not_ready, so the phone asks again', async () => {
    dark = true;
    kState = { phase: 'starting', lastError: null };
    // The root's wait runs on this test's clock: move it on so the 5 s budget runs out.
    const tick = setInterval(() => { clock += 1_000; }, 20);
    try {
      const open = await root.openForPhone(rec.hash, DEVICE);
      expect(open).toMatchObject({ ok: false, status: 503, code: 'host_not_ready' });
    } finally { clearInterval(tick); dark = false; kState = { phase: 'idle', lastError: null }; }
  }, 30_000);

  it('Telefonda aç on a key the App pool refused answers edge_full at once (D11), not host_not_ready', async () => {
    refused = keyOf();
    try {
      const open = await root.openForPhone(rec.hash, DEVICE);
      expect(open).toMatchObject({ ok: false, status: 409, code: 'edge_full' });
    } finally { refused = null; }
  }, 30_000);

  it('on a pre-App-hosts edge Telefonda aç answers edge_outdated at once, never 40 s of "try again" (7 Dec)', async () => {
    await root.recompute();
    dark = true;
    oldEdge = true;
    rechecks = 0;
    try {
      const t0 = Date.now();
      const open = await root.openForPhone(rec.hash, DEVICE);
      expect(open).toMatchObject({ ok: false, status: 503, code: 'edge_outdated' });
      expect(Date.now() - t0).toBeLessThan(1_000);
      expect(rechecks).toBe(1);
    } finally { dark = false; oldEdge = false; }
  }, 30_000);

  it('the tap after the edge was redeployed rechecks it and opens the App on its fixed host', async () => {
    await root.recompute();
    oldEdge = true;
    redeployed = true;
    try {
      const open = await root.openForPhone(rec.hash, DEVICE);
      expect(open.ok).toBe(true);
      if (open.ok) expect(open.url).toMatch(new RegExp(`^https://demo-mac-${keyOf()}\\.dreamcontext\\.app/__share/install\\?i=`));
    } finally { oldEdge = false; redeployed = false; }
  }, 30_000);
});
