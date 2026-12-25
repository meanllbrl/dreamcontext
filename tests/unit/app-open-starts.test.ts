// apps-server-off: opening an App starts it. The phone's open clears an owner Stop and starts the
// backend (like his Open on the Mac), never "stopped, start it on the Mac"; an idle App reads
// "Açınca başlar", never "Durduruldu"; a failed start says why in one plain line.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { registerApp, updateApp, getApp, type AppRecord } from '../../src/lib/apps/registry.js';
import { onOwnerStopChange, runtimeFor, stopAllRuntimes, type AppRuntime } from '../../src/lib/apps/supervisor.js';
import { AppHostStore } from '../../src/server/shares/app-hosts.js';
import { createAppHostRoot, exposedProjects, type AppHostRoot, type KeeperView } from '../../src/server/shares/app-host-root.js';
import { whyNotStarted } from '../../src/server/apps/gateway.js';
import { stateOf } from '../../dashboard/src/components/apps/AppCard.js';

const FIXTURE = join(__dirname, '..', 'fixtures', 'apps', 'echo-backend');
const PATH = [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin'].join(delimiter);
const DEVICE = 'b2'.repeat(32);
const cleanup: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); cleanup.push(d); return d; };

let home: string;
let rec: AppRecord;
let rt: AppRuntime;
let keys: string[] = [];
let root: AppHostRoot;
let offStop: () => void = () => {};

function keeper(): KeeperView {
  return {
    setAppHosts: async (next) => { keys = [...next]; },
    appHost: (key) => (keys.includes(key) ? `demo-mac-${key}.dreamcontext.app` : null),
    available: () => true,
    state: () => ({ phase: 'idle', lastError: null }),
    refusal: () => null,
    appHostsMissing: () => false,
    recheckAppHosts: async () => true,
    on: () => () => {},
  };
}

beforeAll(() => {
  home = tmp('dc-openstart-home-');
  const project = join(realpathSync(tmp('dc-openstart-proj-')), 'acme');
  mkdirSync(join(project, '_dream_context'), { recursive: true });
  const appRoot = join(`${project}-apps`, 'echo');
  mkdirSync(dirname(appRoot), { recursive: true });
  cpSync(FIXTURE, appRoot, { recursive: true });
  writeFileSync(join(appRoot, 'dreamcontext-app.json'), JSON.stringify({ slug: 'echo', name: 'App echo', backend: { command: 'node server.mjs', health: '/health' } }));
  rec = registerApp(home, { projectRoot: project, vault: 'acme', slug: 'echo', name: 'App echo', root: appRoot });
  rt = runtimeFor(rec, { home, loginPath: async () => PATH, noWatch: true });
  const store = new AppHostStore({ home: () => home, now: () => Date.now(), onChange: () => {} });
  store.ensureKey(rec.hash);
  root = createAppHostRoot({
    store,
    keeper: keeper(),
    apps: () => [getApp(home, rec.projectRoot, rec.slug) ?? rec],
    projectOf: () => 'acme',
    projectExposed: exposedProjects([], () => ['acme']),
    widgetOn: () => new Set(),
    keptDevices: () => new Set([DEVICE]),
    phoneHold: (r) => runtimeFor(r).acquirePhone(),
    ownerOpen: (r) => {
      const next = r.stoppedByOwner ? updateApp(home, r.projectRoot, r.slug, { stoppedByOwner: false }) ?? r : r;
      const run = runtimeFor(next);
      run.holdForLaunch();
      void run.ensureRunning();
      return next;
    },
    holder: () => rt,
    cutInvalid: () => 0,
    probeHost: async () => true,
    now: () => Date.now(),
    log: () => {},
  });
  offStop = onOwnerStopChange((hash, stopped) => root.ownerStopChanged(hash, stopped));
});

afterAll(() => {
  offStop();
  root?.stop();
  stopAllRuntimes();
  for (const d of cleanup) rmSync(d, { recursive: true, force: true });
});

describe('opening an App starts it (apps-server-off)', () => {
  it('the phone opens an App the owner stopped: the Stop is cleared and the backend comes up', async () => {
    const stopped = updateApp(home, rec.projectRoot, rec.slug, { stoppedByOwner: true })!;
    rt.setRecord(stopped);
    expect(rt.status().state).toBe('stopped');
    const open = await root.openForPhone(rec.hash, DEVICE);
    expect(open.ok).toBe(true);
    expect(getApp(home, rec.projectRoot, rec.slug)?.stoppedByOwner).toBeUndefined();
    await rt.ensureRunning();
    expect(rt.status().state).toBe('running');
  }, 30_000);

  it('an idle App reads "starts when opened"; only the owner Stop reads "stopped"', () => {
    expect(stateOf({ state: 'stopped' })).toBe('idle');
    expect(stateOf({ state: 'stopped', stoppedByOwner: true })).toBe('stopped');
    expect(stateOf({ state: 'running' })).toBe('running');
    expect(stateOf({ state: 'error' })).toBe('error');
  });

  it('a failed start gets one plain reason', () => {
    expect(whyNotStarted('dcGuard missing: /health answered nothing without the gateway secret', 'tr')).toMatch(/zamanında cevap vermedi/);
    expect(whyNotStarted(null, 'tr')).toMatch(/hata verdi/);
  });
});
