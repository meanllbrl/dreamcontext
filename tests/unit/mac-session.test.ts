// Mac mode's orchestrator (AC2 setup, AC3 start, AC10 Return, AC12 crash recovery, AC13, AC15).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MacSession, MacModeError, powerPendingPathOf, readMacState, resumePathOf, statePathOf, type MacSessionDeps } from '../../src/lib/handsfree/mac/session.js';
import { HandsfreeAuth, ensureMacHandsfreeDir, generatePassphrase, hashPassphrase, onDeviceSessionsChanged, sha256Hex } from '../../src/server/handsfree-auth.js';
import type { PowerRunner } from '../../src/lib/handsfree/mac/power.js';
import { MAC_LOGIN_TOKEN_PARAM } from '../../src/lib/handsfree/mac/contract.js';
import { ThermalGovernor, thermalPendingPathOf, type LedgerEntry } from '../../src/lib/handsfree/mac/thermal.js';
import { BG_PRI, NORMAL_PRI, T0, World, lstartOf } from '../helpers/thermal-world.js';
import { macPrefsPathOf, readMacPrefs } from '../../src/lib/handsfree/mac/prefs.js';
import { ensureIdentity, macStoreDir, writeEdgeRecord, writeStoreJson } from '../../src/lib/handsfree/mac/identity.js';
import { KEEPER_FILE, LeaseKeeper, readKeeperRecord } from '../../src/lib/handsfree/mac/lease-keeper.js';
import { TunnelProgramError } from '../../src/lib/handsfree/mac/tunnel.js';
import { LINK_TUNNEL_FILE } from '../../src/lib/handsfree/mac/phone-link.js';
import { EdgeError, type EdgeClient, type LeaseHostsWant } from '../../src/lib/handsfree/mac/edge-client.js';

const CUSTOM = 'Battery Power:\n lowpowermode         0\nAC Power:\n lowpowermode         1\n';

let home: string;
/** The owner's language the banners take; a test that reads a Turkish one sets it. */
let said: 'tr' | 'en';
let auth: HandsfreeAuth;
let events: string[];
let battText: string;
let origin: string | null;
let notes: Array<[string, string]>;
let world: World;

function powerRun(): PowerRunner {
  return async (file, args) => {
    const line = [file, ...args].join(' ');
    events.push(line);
    if (line === '/usr/bin/pmset -g custom') return { code: 0, stdout: CUSTOM, stderr: '' };
    if (line === '/usr/bin/pmset -g batt') return { code: 0, stdout: battText, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
}

function fakeSupervisor(url = 'https://quiet-lake-1234.trycloudflare.com') {
  return () => ({
    pid: 4242 as number | null,
    url,
    start: vi.fn(async () => { events.push('tunnel:start'); return { child: new EventEmitter() as never, url, mode: 'quick' as const }; }),
    stop: vi.fn(async () => { events.push('tunnel:stop'); }),
  });
}

function deps(over: Partial<MacSessionDeps> = {}): MacSessionDeps {
  return {
    home,
    serverPid: 777,
    platform: 'darwin',
    auth: () => auth as never,
    hashPassphrase: (p) => hashPassphrase(p),
    generatePassphrase: () => generatePassphrase(),
    startListener: async () => { events.push('listener:start'); return { port: 41234 }; },
    stopListener: async () => { events.push('listener:stop'); },
    setPublicOrigin: (o) => { origin = o; events.push(`origin:${o}`); },
    setProbeNonce: () => {},
    setPhoneSource: () => {},
    releasePhoneSessions: () => { events.push('release'); return 1; },
    notify: (t, b) => { notes.push([t, b]); },
    lang: () => said,
    powerRun: powerRun(),
    ensureBinary: async () => join(home, '.dreamcontext', 'bin', 'cloudflared-2026.10.1'),
    makeSupervisor: (_o, e) => { const s = fakeSupervisor()(); const start = s.start; s.start = vi.fn(async () => { const r = await start(); e.onUrl(r.url, false); return r; }); return s; },
    probe: async () => true,
    sudoersInstalled: () => true,
    installSudoers: async () => 'ok',
    isAlive: () => false,
    commandOf: () => '',
    kill: vi.fn(),
    // Never the real osascript/ps/taskpolicy: a fake process table.
    thermalRun: world.run,
    readThermal: world.readThermal,
    thermalPollMs: 60_000,
    ...over,
  };
}

beforeEach(() => { said = 'en'; });
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'mac-session-'));
  const dir = ensureMacHandsfreeDir(home);
  auth = new HandsfreeAuth({ dir });
  events = [];
  notes = [];
  world = new World();
  origin = null;
  battText = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t80%; charging;";
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('setup (AC2)', () => {
  it('installs the drop-in once and shows the passphrase once; only its verifier is stored, 0700/0600', async () => {
    let installed = false;
    const install = vi.fn(async () => { installed = true; return 'ok' as const; });
    const s = new MacSession(deps({ sudoersInstalled: () => installed, installSudoers: install }));
    const r = await s.setup();
    expect(install).toHaveBeenCalledTimes(1);
    expect(r.passphrase).toMatch(/^[a-z-]+( [a-z-]+){5}$/);
    const dir = join(home, '.dreamcontext', 'handsfree-mac');
    if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700); // Windows has no POSIX mode bits
    const file = join(dir, 'auth.json');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600); // Windows has no POSIX mode bits
    expect(readFileSync(file, 'utf8')).not.toContain(r.passphrase!);
    // A second setup keeps the passphrase (null = not shown again) and prompts no more.
    expect((await s.setup()).passphrase).toBeNull();
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('a dismissed admin prompt is mac_admin_cancelled', async () => {
    const s = new MacSession(deps({ sudoersInstalled: () => false, installSudoers: async () => 'cancelled' }));
    await expect(s.setup()).rejects.toMatchObject({ code: 'mac_admin_cancelled' });
  });
});

describe('start (AC3) and Return (AC10)', () => {
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });

  it('start: listener → tunnel → probe → state → power; URL + QR; prior LPM recorded per source', async () => {
    const s = new MacSession(deps());
    const st = await s.start({ vaults: ['proj'] });
    expect(st.phase).toBe('on');
    expect(st.url).toBe('https://quiet-lake-1234.trycloudflare.com');
    expect(origin).toBe('https://quiet-lake-1234.trycloudflare.com');
    const order = events.filter((e) => /listener:start|tunnel:start|pmset -g custom|disablesleep 1/.test(e) && !e.includes(' -l '));
    expect(order).toEqual(['listener:start', 'tunnel:start', '/usr/bin/pmset -g custom', '/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 1']);
    expect(events).toContain('/usr/bin/sudo -n /usr/bin/pmset -b lowpowermode 1');
    expect(events).toContain('/usr/bin/sudo -n /usr/bin/pmset -c lowpowermode 1');
    const state = readMacState(home)!;
    // telefon-handsfree-ayir C1 (Superseded row "start: listener → tunnel → probe…"): the run's
    // state no longer holds the tunnel; the link's own crash record does.
    expect(state).toMatchObject({ on: true, serverPid: 777, tunnelPid: null, priorLpm: { battery: 0, ac: 1 }, sleepDisabledByUs: true, mode: 'quick' });
    expect(JSON.parse(readFileSync(join(macStoreDir(home), LINK_TUNNEL_FILE), 'utf8'))).toEqual({ serverPid: 777, pid: 4242 });
    if (process.platform !== 'win32') expect(statSync(statePathOf(home)).mode & 0o777).toBe(0o600); // Windows has no POSIX mode bits
    expect(s.mintQr()).toMatch(/^https:\/\/quiet-lake-1234\.trycloudflare\.com\/login\?t=[A-Za-z0-9_-]{43}$/);
    await s.stop();
    // The link went down with the run (no fixed address): its record goes with it.
    expect(existsSync(join(macStoreDir(home), LINK_TUNNEL_FILE))).toBe(false);
  });

  // telefon-handsfree-ayir D9 (Superseded row "D18: start exposes the narrowing…"): the link exposes
  // every registered project; a start's narrowing is the run's own (state, push, Telegram).
  it('D18/D9: the link exposes every registered project; a narrowing is only the run\'s (state, runVaults); stop clears them', async () => {
    let exposed: readonly string[] = [];
    const all = new MacSession(deps({ setExposedVaults: (n) => { exposed = n; }, listProjects: () => ['proj', 'other'] }));
    expect((await all.start({})).exposedVaults).toEqual(['proj', 'other']);
    expect(exposed).toEqual(['proj', 'other']);
    await all.stop();
    const s = new MacSession(deps({ setExposedVaults: (n) => { exposed = n; }, listProjects: () => ['proj', 'other', 'third'] }));
    const st = await s.start({ vaults: ['proj', 'other', 'proj'] });
    expect(st.exposedVaults).toEqual(['proj', 'other', 'third']);
    expect(exposed).toEqual(['proj', 'other', 'third']);
    expect(readMacState(home)!.exposedVaults).toEqual(['proj', 'other']);
    expect(s.runVaults()).toEqual(['proj', 'other']);
    await s.stop();
    expect(exposed).toEqual([]);
    expect(s.status().exposedVaults).toEqual([]);
  });

  it('Return: phone sessions let go BEFORE devices are revoked, tunnel + listener stop, sleep and LPM restored per source, state cleared', async () => {
    const s = new MacSession(deps());
    await s.start({ vaults: ['proj'] });
    const id = auth.store.createDevice('iPhone');
    events = [];
    await s.stop();
    expect(events.indexOf('release')).toBe(0);
    expect(auth.store.isValidDevice(id)).toBe(false);
    expect(events).toEqual(expect.arrayContaining(['tunnel:stop', 'listener:stop', 'origin:null',
      '/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0',
      '/usr/bin/sudo -n /usr/bin/pmset -b lowpowermode 0',
      '/usr/bin/sudo -n /usr/bin/pmset -c lowpowermode 1']));
    expect(events.indexOf('tunnel:stop')).toBeLessThan(events.indexOf('listener:stop'));
    expect(existsSync(statePathOf(home))).toBe(false);
    expect(s.status().phase).toBe('off');
    expect(origin).toBeNull();
  });

  it('a failed probe rolls everything back: no power change, nothing left running, no state', async () => {
    const s = new MacSession(deps({ probe: async () => false }));
    await expect(s.start({ vaults: ['proj'] })).rejects.toMatchObject({ code: 'mac_probe_failed' });
    expect(events.some((e) => e.includes('disablesleep 1') && !e.includes(' -l '))).toBe(false);
    expect(events).toEqual(expect.arrayContaining(['tunnel:stop', 'listener:stop']));
    expect(existsSync(statePathOf(home))).toBe(false);
    expect(s.status()).toMatchObject({ phase: 'off', lastError: 'mac_probe_failed' });
  });

  it('preflight: not set up / sudo missing are refused before anything starts', async () => {
    const fresh = new HandsfreeAuth({ dir: mkdtempSync(join(tmpdir(), 'mac-fresh-')) });
    await expect(new MacSession(deps({ auth: () => fresh as never })).start({ vaults: ['proj'] })).rejects.toMatchObject({ code: 'mac_not_setup' });
    const noSudo: PowerRunner = async (file) => ({ code: file === '/usr/bin/sudo' ? 1 : 0, stdout: '', stderr: '' });
    await expect(new MacSession(deps({ powerRun: noSudo })).start({ vaults: ['proj'] })).rejects.toMatchObject({ code: 'mac_sudo_missing' });
    expect(events).not.toContain('listener:start');
  });

  it('AC13: discharging at <=15% → sleep allowed again, the phone chip says so, a notification; no re-arm', async () => {
    battText = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t12%; discharging;";
    const s = new MacSession(deps());
    await s.start({ vaults: ['proj'] });
    await new Promise((r) => setTimeout(r, 20));
    expect(s.status().sleepAllowed).toBe(true);
    expect(notes.some(([t]) => /battery low/i.test(t))).toBe(true);
    expect(events.filter((e) => e.endsWith('disablesleep 0'))).toHaveLength(1);
    expect(readMacState(home)!.sleepDisabledByUs).toBe(false);
    await s.stop();
  });

  it('a tunnel restart with a new quick URL updates the origin and posts a notification', async () => {
    let ev: Parameters<NonNullable<MacSessionDeps['makeSupervisor']>>[1] | null = null;
    const s = new MacSession(deps({ makeSupervisor: (_o, e) => { ev = e; const f = fakeSupervisor()(); const st = f.start; f.start = vi.fn(async () => { const r = await st(); e.onUrl(r.url, false); return r; }); return f; } }));
    await s.start({ vaults: ['proj'] });
    ev!.onUrl('https://new-name-9.trycloudflare.com', true);
    expect(origin).toBe('https://new-name-9.trycloudflare.com');
    expect(s.status().url).toBe('https://new-name-9.trycloudflare.com');
    expect(notes.some(([t]) => /new address/.test(t))).toBe(true);
    await s.stop();
  });

  // telefon-handsfree-ayir D5 (Superseded rows "Return lands the phone's tabs…" and "quitting the
  // app with Mac mode on lands them…"): Return COPIES the tabs while a phone stays paired and the
  // tunnel stays; the move form runs only when the link goes down with the run (no fixed address).
  it('Return with a kept phone on the permanent address COPIES its tabs; the phone keeps its socket and the tunnel stays', async () => {
    ensureIdentity(home);
    writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app');
    const kept = auth.store.createDevice('iPhone', { kept: true });
    const session = auth.store.createDevice('Tablet');
    const landed: Array<[readonly string[], number, boolean]> = [];
    let late = '';
    const keeper = { want: vi.fn(async () => 'https://abcdefghij.dreamcontext.app'), drop: vi.fn(async () => {}), on: () => () => {}, recoverOnBoot: async () => ({ killedPids: [] }), setStandby: async () => {} };
    const s = new MacSession(deps({
      keeper: keeper as never,
      listProjects: () => ['proj', 'other'],
      // A sign-in that passed its run check while Return was landing tabs (security r1 Minor).
      landPhoneTabs: async (vaults, o) => { late = auth.store.createDevice('Late'); landed.push([vaults, o.waitMs, o.copy === true]); events.push('land'); return 2; },
    }));
    await s.recoverOnBoot();
    expect(s.status().phone).toMatchObject({ phase: 'up', mode: 'lease' });
    await s.start({ vaults: ['proj'] });
    events = [];
    await s.stop();
    expect(landed).toEqual([[['proj', 'other'], 2_000, true]]);
    expect(events).not.toContain('release');
    expect(events).not.toContain('listener:stop');
    expect(keeper.drop).not.toHaveBeenCalled();
    expect(auth.store.isValidDevice(kept)).toBe(true);
    expect(auth.store.isValidDevice(session)).toBe(false);
    expect(auth.store.isValidDevice(late)).toBe(false);
    expect(s.status()).toMatchObject({ phase: 'off', phone: { phase: 'up' } });
    expect(events).toContain('/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0');
  });

  it('Return on a Mac with no fixed address: the link goes with the run, its tabs MOVE after the listener stopped', async () => {
    const landed: Array<[readonly string[], boolean]> = [];
    let validAtLanding: boolean | null = null;
    let id = '';
    const s = new MacSession(deps({
      listProjects: () => ['proj', 'other'],
      landPhoneTabs: async (vaults, o) => { validAtLanding = auth.store.isValidDevice(id); landed.push([vaults, o.copy === true]); events.push('land'); return 2; },
    }));
    await s.start({ vaults: ['proj'] });
    id = auth.store.createDevice('iPhone');
    events = [];
    await s.stop();
    expect(landed).toEqual([[['proj', 'other'], false]]);
    expect(validAtLanding).toBe(false);
    expect(events.indexOf('release')).toBe(0);
    expect(events.indexOf('tunnel:stop')).toBeLessThan(events.indexOf('land'));
  });

  it('quitting the app with Mac mode on lands and releases nothing; a landing never blocks the end', async () => {
    const waits: number[] = [];
    const s = new MacSession(deps({ landPhoneTabs: async (_v, o) => { waits.push(o.waitMs); throw new Error('the desktop roster is locked'); } }));
    await s.start({ vaults: ['proj'] });
    events = [];
    await s.stop({ shutdown: true });
    expect(waits).toEqual([]);
    expect(events).not.toContain('release');
    expect(s.status().phase).toBe('off');
    expect(existsSync(statePathOf(home))).toBe(false);
  });
});

describe('crash recovery (AC12)', () => {
  // telefon-handsfree-ayir D5 (Superseded row "boot recovery lands a crashed run's phone tabs…"):
  // crash repair lands nothing for kept devices; the phone reconnects to its own chats at this boot.
  it('boot recovery of a crashed run lands no phone tabs', async () => {
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid: null, tunnelBin: null, startedAt: 'x', priorLpm: null, sleepDisabledByUs: false, url: null, mode: 'quick', exposedVaults: ['proj'] }), { mode: 0o600 });
    const landed: Array<readonly string[]> = [];
    const s = new MacSession(deps({ landPhoneTabs: async (vaults) => { landed.push(vaults); return 1; } }));
    expect(await s.recoverOnBoot()).toBe(true);
    expect(landed).toEqual([]);
  });

  function plantState(tunnelPid: number) {
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid, tunnelBin: 'x', startedAt: 'x', priorLpm: { battery: 1, ac: 0 }, sleepDisabledByUs: true, url: 'https://a.trycloudflare.com', mode: 'quick' }), { mode: 0o600 });
  }

  it('state.on + dead serverPid: kills a MATCHING orphan cloudflared, revokes every Mac device, restores power, clears state', async () => {
    auth.store.setPassphrase(await hashPassphrase('a b c d e f'));
    const id = auth.store.createDevice();
    plantState(5150);
    const kill = vi.fn();
    const s = new MacSession(deps({ isAlive: (pid) => pid === 5150, commandOf: () => `${join(home, '.dreamcontext', 'bin', 'cloudflared-2026.10.1')} tunnel --no-autoupdate`, kill }));
    expect(await s.recoverOnBoot()).toBe(true);
    expect(kill).toHaveBeenCalledWith(5150, 'SIGTERM');
    expect(auth.store.isValidDevice(id)).toBe(false);
    expect(events).toEqual(expect.arrayContaining(['/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0', '/usr/bin/sudo -n /usr/bin/pmset -b lowpowermode 1', '/usr/bin/sudo -n /usr/bin/pmset -c lowpowermode 0']));
    expect(existsSync(statePathOf(home))).toBe(false);
    expect(notes).toHaveLength(1);
  });

  it('never kills a pid that is not our cloudflared', async () => {
    plantState(5151);
    const kill = vi.fn();
    const s = new MacSession(deps({ isAlive: (pid) => pid === 5151, commandOf: () => '/usr/bin/vim notes.txt', kill }));
    expect(await s.recoverOnBoot()).toBe(true);
    expect(kill).not.toHaveBeenCalled();
  });

  it('the link\'s own cloudflared a crash left (link-tunnel.json, no run state) is ended at the next boot, only if ours', async () => {
    const bin = `${join(home, '.dreamcontext', 'bin', 'cloudflared-2026.10.1')} tunnel --no-autoupdate`;
    writeStoreJson(home, LINK_TUNNEL_FILE, { serverPid: 99999, pid: 5160 });
    const kill = vi.fn();
    await new MacSession(deps({ isAlive: (pid) => pid === 5160, commandOf: () => bin, kill })).recoverOnBoot();
    expect(kill).toHaveBeenCalledWith(5160, 'SIGTERM');
    expect(existsSync(join(macStoreDir(home), LINK_TUNNEL_FILE))).toBe(false);
    // Not our binary: never killed. A live server's record: left alone.
    writeStoreJson(home, LINK_TUNNEL_FILE, { serverPid: 99999, pid: 5161 });
    const kill2 = vi.fn();
    await new MacSession(deps({ isAlive: (pid) => pid === 5161, commandOf: () => '/usr/bin/vim notes.txt', kill: kill2 })).recoverOnBoot();
    expect(kill2).not.toHaveBeenCalled();
    writeStoreJson(home, LINK_TUNNEL_FILE, { serverPid: 99999, pid: 5162 });
    const kill3 = vi.fn();
    await new MacSession(deps({ isAlive: (pid) => pid === 99999 || pid === 5162, commandOf: () => bin, kill: kill3 })).recoverOnBoot();
    expect(kill3).not.toHaveBeenCalled();
    expect(existsSync(join(macStoreDir(home), LINK_TUNNEL_FILE))).toBe(true);
  });

  it('leaves a state alone while its server still lives (another app instance)', async () => {
    plantState(5152);
    const s = new MacSession(deps({ isAlive: (pid) => pid === 99999 }));
    expect(await s.recoverOnBoot()).toBe(false);
    expect(existsSync(statePathOf(home))).toBe(true);
  });

  // telefon-handsfree-ayir D5/D13 (Superseded row "the phone link comes back by itself after an app
  // restart … a Return keeps it off"): the link comes back from `paired`, not from a resumed run;
  // a run the owner opened on the Mac still resumes; a Return leaves the link on.
  it('the phone link comes back from paired after an app restart; the owner\'s own run resumes; a Return leaves the link on', async () => {
    auth.store.setPassphrase(await hashPassphrase('a b c d e f'));
    const phone = auth.store.createDevice('iPhone', { kept: true });
    ensureIdentity(home);
    writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app');
    const keeper = { want: vi.fn(async () => 'https://abcdefghij.dreamcontext.app'), drop: vi.fn(async () => {}), on: () => () => {}, recoverOnBoot: async () => ({ killedPids: [] }), setStandby: async () => {} };
    const projects = () => ['proj', 'other'];
    const mk = () => new MacSession(deps({ keeper: keeper as never, listProjects: projects }));
    // A quit (the SIGTERM path): the next boot brings the link up and starts the owner's run again.
    const first = mk();
    await first.recoverOnBoot();
    await first.start({ vaults: ['proj', 'gone'] });
    await first.stop({ shutdown: true });
    expect(first.status().phase).toBe('off');
    const second = mk();
    expect(await second.recoverOnBoot()).toBe(true);
    expect(second.status()).toMatchObject({ phase: 'on', phone: { phase: 'up', mode: 'lease' } });
    expect(auth.store.isValidDevice(phone)).toBe(true);
    expect(notes).toEqual([]);
    // The owner's Return: the run ends, the link stays, and the next boot brings only the link.
    await second.stop();
    expect(second.status()).toMatchObject({ phase: 'off', phone: { phase: 'up' } });
    const third = mk();
    await third.recoverOnBoot();
    expect(third.status()).toMatchObject({ phase: 'off', phone: { phase: 'up' } });
    expect(events.filter((e) => e.endsWith('disablesleep 1') && !e.includes(' -l ')).length).toBe(2);
  });

  it('D13: a legacy resume.json (no openedBy) or a crashed phone-opened run is not resumed; one notice; power never armed (criterion 15)', async () => {
    auth.store.setPassphrase(await hashPassphrase('a b c d e f'));
    auth.store.createDevice('iPhone', { kept: true });
    ensureIdentity(home);
    writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app');
    const keeper = { want: vi.fn(async () => 'https://abcdefghij.dreamcontext.app'), drop: vi.fn(async () => {}), on: () => () => {}, recoverOnBoot: async () => ({ killedPids: [] }), setStandby: async () => {} };
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    writeFileSync(resumePathOf(home), JSON.stringify({ exposedVaults: ['proj'] }), { mode: 0o600 });
    said = 'tr';
    const a = new MacSession(deps({ keeper: keeper as never, listProjects: () => ['proj'] }));
    expect(await a.recoverOnBoot()).toBe(true);
    expect(a.status()).toMatchObject({ phase: 'off', phone: { phase: 'up' } });
    expect(notes.map((n) => n[0])).toEqual(['Eller serbest yeniden açılmadı']);
    said = 'en';
    expect(events.some((e) => e.endsWith('disablesleep 1') && !e.includes(' -l '))).toBe(false);
    // A crash state of a phone-opened run: repaired (power restored), never resumed.
    notes = [];
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid: null, tunnelBin: null, startedAt: 'x', priorLpm: { battery: 1, ac: 0 }, sleepDisabledByUs: true, url: null, mode: 'lease', exposedVaults: ['proj'], openedBy: 'phone' }), { mode: 0o600 });
    const b = new MacSession(deps({ keeper: keeper as never, listProjects: () => ['proj'] }));
    expect(await b.recoverOnBoot()).toBe(true);
    expect(b.status().phase).toBe('off');
    expect(events).toContain('/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0');
    expect(events.some((e) => e.endsWith('disablesleep 1') && !e.includes(' -l '))).toBe(false);
  });

  it('a Return the app dies in the middle of never comes back at the next boot', async () => {
    auth.store.setPassphrase(await hashPassphrase('a b c d e f'));
    auth.store.createDevice('iPhone', { kept: true });
    // The Return hangs in its tab landing; the process dies there, state.json still on disk.
    const first = new MacSession(deps({ listProjects: () => ['proj'], landPhoneTabs: () => new Promise<number>(() => {}) }));
    await first.start({ vaults: ['proj'] });
    void first.stop();
    void first.stop({ shutdown: true });
    expect(readMacState(home)).toMatchObject({ on: true, ending: true });
    const next = new MacSession(deps({ listProjects: () => ['proj'] }));
    expect(await next.recoverOnBoot()).toBe(true);
    expect(next.status().phase).toBe('off');
    expect(notes.map((n) => n[0])).toEqual(['Hands-free ended']);
  });

  it('nothing to recover without a state file', async () => {
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    expect(await new MacSession(deps()).recoverOnBoot()).toBe(false);
    void sha256Hex;
  });
});

describe('the thermal governor in the session (AC6, AC7)', () => {
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });
  const pendingPath = () => thermalPendingPathOf(home);
  const entry = (pid: number): LedgerEntry => ({ pid, lstart: lstartOf(T0), clampedAt: T0 + 1000, kind: 'root', state: 'clamped' });

  async function hotSession(over: Partial<MacSessionDeps> = {}, burners = [10]) {
    for (const pid of burners) world.add({ pid });
    world.steady = 'serious';
    let phone: (() => { thermal: { state: string | null; slowed: number } }) | null = null;
    const s = new MacSession(deps({ thermalPollMs: 5, setPhoneSource: (src) => { phone = src as typeof phone; }, ...over }));
    await s.start({ vaults: ['proj'] });
    await vi.waitFor(() => expect(s.status().thermal.slowed).toBe(burners.length), { timeout: 2000 });
    return { s, phone: () => phone };
  }

  it('the ledger is written to state.json; status and the phone payload carry thermal', async () => {
    const { s, phone } = await hotSession();
    expect(readMacState(home)!.clamped).toEqual([expect.objectContaining({ pid: 10, kind: 'root', state: 'clamped' })]);
    expect(s.status().thermal).toEqual({ state: 'serious', slowed: 1 });
    expect(s.status().bagMode).toBe(true);   // no choice made: Bag mode (the default) clamps
    expect(phone()!().thermal).toEqual({ state: 'serious', slowed: 1 });
    await s.stop();
  });

  it('Return releases every slowed process; no pending file, state cleared', async () => {
    const { s } = await hotSession();
    expect(world.procs.get(10)!.pri).toBe(BG_PRI);
    await s.stop();
    expect(world.procs.get(10)!.pri).toBe(NORMAL_PRI);
    expect(existsSync(pendingPath())).toBe(false);
    expect(existsSync(statePathOf(home))).toBe(false);
    expect(s.status().thermal).toEqual({ state: null, slowed: 0 });
  });

  it('sleep and Low Power Mode are restored BEFORE the release starts (a slow release never delays power)', async () => {
    const { s } = await hotSession();
    const spy = vi.spyOn(ThermalGovernor.prototype, 'releaseAll').mockImplementation(async () => {
      events.push('releaseAll:start');
      await new Promise((r) => setTimeout(r, 50));
      return [];
    });
    try {
      events = [];
      await s.stop();
      const power = events.indexOf('/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0');
      expect(power).toBeGreaterThanOrEqual(0);
      expect(power).toBeLessThan(events.indexOf('releaseAll:start'));
    } finally { spy.mockRestore(); }
  });

  it('stop({shutdown:true}) returns within the 800 ms deadline + slack; what it could not release waits in the pending file', async () => {
    const burners = Array.from({ length: 10 }, (_, i) => 10 + i);
    const { s } = await hotSession({}, burners);
    world.onTaskpolicy = async (flag) => { if (flag === '-B') await new Promise((r) => setTimeout(r, 150)); };
    const t = Date.now();
    await s.stop({ shutdown: true });
    const took = Date.now() - t;
    expect(took).toBeLessThan(800 + 400);
    const pending = JSON.parse(readFileSync(pendingPath(), 'utf8')) as LedgerEntry[];
    const stillSlow = burners.filter((p) => world.procs.get(p)!.pri === BG_PRI);
    expect(stillSlow.length).toBeGreaterThan(0);
    expect(pending.map((e) => e.pid).sort()).toEqual(stillSlow.sort());
    if (process.platform !== 'win32') expect(statSync(pendingPath()).mode & 0o777).toBe(0o600); // Windows has no POSIX mode bits
    expect(existsSync(statePathOf(home))).toBe(false);
  });

  it('Return then quitting the app (a second, overlapping stop) waits for the first release: nothing is left slowed unrecorded', async () => {
    const burners = [10, 11, 12];
    const { s } = await hotSession({}, burners);
    world.onTaskpolicy = async (flag) => { if (flag === '-B') await new Promise((r) => setTimeout(r, 150)); };
    const first = s.stop();
    await new Promise((r) => setTimeout(r, 20));
    // The server exits as soon as the SIGTERM path's stop resolves: judge the world at THAT moment.
    await s.stop({ shutdown: true });
    const pending = existsSync(pendingPath()) ? (JSON.parse(readFileSync(pendingPath(), 'utf8')) as LedgerEntry[]).map((e) => e.pid) : [];
    const recorded = new Set([...pending, ...(readMacState(home)?.clamped ?? []).map((e) => e.pid)]);
    const stillSlow = burners.filter((p) => world.procs.get(p)!.pri === BG_PRI);
    expect(stillSlow.filter((p) => !recorded.has(p))).toEqual([]);   // nothing slowed without a record
    expect(stillSlow).toEqual([]);   // the second stop waited for the first, unbounded release
    expect(s.status().phase).toBe('off');
    await first;
  });

  // telefon-handsfree-ayir D5 (Superseded row "the shutdown deadline counts from stop()…"): a
  // shutdown's stop() no longer stops the tunnel (the link's own shutdown follows), so the slow
  // step ahead of the release is the power restore.
  it('the shutdown deadline counts from stop(), not from the release: a slow power restore leaves less time', async () => {
    const burners = [10, 11, 12, 13, 14];
    const base = powerRun();
    const slowRestore: PowerRunner = async (file, args) => {
      if (args.join(' ') === '-n /usr/bin/pmset -a disablesleep 0') await new Promise((r) => setTimeout(r, 600));
      return base(file, args);
    };
    const { s } = await hotSession({ powerRun: slowRestore }, burners);
    world.onTaskpolicy = async (flag) => { if (flag === '-B') await new Promise((r) => setTimeout(r, 150)); };
    const t = Date.now();
    await s.stop({ shutdown: true });
    expect(Date.now() - t).toBeLessThan(800 + 300);
    const pending = (JSON.parse(readFileSync(pendingPath(), 'utf8')) as LedgerEntry[]).map((e) => e.pid).sort();
    const stillSlow = burners.filter((p) => world.procs.get(p)!.pri === BG_PRI).sort();
    expect(stillSlow.length).toBeGreaterThan(0);
    expect(pending).toEqual(stillSlow);
  });

  it('a ps failure at Return leaves the entry in the pending file; the next start releases it and deletes the file', async () => {
    const { s } = await hotSession();
    world.psFails = true;
    await s.stop();
    expect(JSON.parse(readFileSync(pendingPath(), 'utf8')).map((e: LedgerEntry) => e.pid)).toEqual([10]);
    expect(world.procs.get(10)!.pri).toBe(BG_PRI);
    world.psFails = false;
    world.steady = 'nominal';
    await s.start({ vaults: ['proj'] });
    expect(world.procs.get(10)!.pri).toBe(NORMAL_PRI);
    expect(existsSync(pendingPath())).toBe(false);
    await s.stop();
  });

  it('the SIGTERM path passes shutdown: true', () => {
    const src = readFileSync(join(__dirname, '../../src/server/index.ts'), 'utf8');
    expect(src).toContain('macSession().stop({ shutdown: true })');
  });

  it('boot recovery releases a crashed run\'s state.clamped and the pending file', async () => {
    world.add({ pid: 30, pri: BG_PRI });
    world.add({ pid: 31, pri: BG_PRI });
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid: null, tunnelBin: null, startedAt: 'x', priorLpm: null, sleepDisabledByUs: true, url: null, mode: 'quick', clamped: [entry(30)] }));
    writeFileSync(pendingPath(), JSON.stringify([entry(31)]));
    expect(await new MacSession(deps()).recoverOnBoot()).toBe(true);
    expect(world.procs.get(30)!.pri).toBe(NORMAL_PRI);
    expect(world.procs.get(31)!.pri).toBe(NORMAL_PRI);
    expect(existsSync(pendingPath())).toBe(false);
    expect(existsSync(statePathOf(home))).toBe(false);
  });

  it('the pending file is released at the top of boot recovery, even with no state to recover', async () => {
    world.add({ pid: 32, pri: BG_PRI });
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    writeFileSync(pendingPath(), JSON.stringify([entry(32)]));
    expect(await new MacSession(deps()).recoverOnBoot()).toBe(false);
    expect(world.procs.get(32)!.pri).toBe(NORMAL_PRI);
    expect(existsSync(pendingPath())).toBe(false);
  });

  it('uninstall releases the pending file before it empties the Mac folder, sparing only the identity and edge record (D13)', async () => {
    world.add({ pid: 33, pri: BG_PRI });
    const dir = join(home, '.dreamcontext', 'handsfree-mac');
    mkdirSync(dir, { recursive: true });
    writeFileSync(pendingPath(), JSON.stringify([entry(33)]));
    writeFileSync(join(dir, 'identity.json'), '{}');
    writeFileSync(join(dir, 'edge.json'), '{}');
    await new MacSession(deps({ removeSudoers: async () => 'ok' })).uninstall();
    expect(world.procs.get(33)!.pri).toBe(NORMAL_PRI);
    expect(readdirSync(dir).sort()).toEqual(['edge.json', 'identity.json']);
  });
});

describe('bag mode', () => {
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });
  const taskpolicyCalls = () => world.calls.filter((c) => c.includes('taskpolicy'));

  it('normal mode never slows: hot readings, no ps, no taskpolicy, no ledger; keep-awake and LPM still armed', async () => {
    world.add({ pid: 10 });
    world.steady = 'serious';
    // The real reader through the fake runner, so every reading is an osascript call we can count.
    const s = new MacSession(deps({ thermalPollMs: 5, readThermal: undefined }));
    await s.start({ vaults: ['proj'], bagMode: false });
    await vi.waitFor(() => expect(s.status().thermal.state).toBe('serious'), { timeout: 2000 });
    await vi.waitFor(() => expect(world.count('/usr/bin/osascript')).toBeGreaterThanOrEqual(3), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(world.count('/bin/ps')).toBe(0);
    expect(taskpolicyCalls()).toEqual([]);
    expect(world.procs.get(10)!.pri).toBe(NORMAL_PRI);
    expect(readMacState(home)!.clamped).toBeUndefined();
    expect(readMacState(home)!.bagMode).toBe(false);
    expect(s.status()).toMatchObject({ bagMode: false, thermal: { state: 'serious', slowed: 0 } });
    expect(events).toEqual(expect.arrayContaining([
      '/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 1',
      '/usr/bin/sudo -n /usr/bin/pmset -b lowpowermode 1',
      '/usr/bin/sudo -n /usr/bin/pmset -c lowpowermode 1',
    ]));
    await s.stop();
    expect(world.count('/bin/ps')).toBe(0);
    expect(taskpolicyCalls()).toEqual([]);
    expect(existsSync(thermalPendingPathOf(home))).toBe(false);
    expect(world.procs.get(10)!.pri).toBe(NORMAL_PRI);
  });

  it('never chosen: Bag mode on (today\'s behaviour), and it clamps', async () => {
    world.add({ pid: 10 });
    world.steady = 'serious';
    const s = new MacSession(deps({ thermalPollMs: 5 }));
    expect(s.status().bagMode).toBe(true);
    await s.start({ vaults: ['proj'] });
    expect(s.status().bagMode).toBe(true);
    await vi.waitFor(() => expect(s.status().thermal.slowed).toBe(1), { timeout: 2000 });
    expect(world.procs.get(10)!.pri).toBe(BG_PRI);
    await s.stop();
    expect(world.procs.get(10)!.pri).toBe(NORMAL_PRI);
  });

  it('the choice is remembered across Return and a restart; a start without it uses the last one', async () => {
    const s = new MacSession(deps());
    await s.start({ vaults: ['proj'], bagMode: false });
    await s.stop();
    expect(readMacPrefs(home).bagMode).toBe(false);
    if (process.platform !== 'win32') expect(statSync(macPrefsPathOf(home)).mode & 0o777).toBe(0o600); // Windows has no POSIX mode bits
    expect(existsSync(statePathOf(home))).toBe(false);
    expect(s.status()).toMatchObject({ phase: 'off', bagMode: false });

    // A new process (the app restarted): the choice is still there, and a start without it uses it.
    world.add({ pid: 10 });
    world.steady = 'serious';
    const again = new MacSession(deps({ thermalPollMs: 5 }));
    expect(again.status().bagMode).toBe(false);
    await again.start({ vaults: ['proj'] });
    expect(again.status().bagMode).toBe(false);
    await vi.waitFor(() => expect(again.status().thermal.state).toBe('serious'), { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(taskpolicyCalls()).toEqual([]);
    await again.stop();

    // And back: an explicit true is remembered too.
    await again.start({ vaults: ['proj'], bagMode: true });
    expect(again.status().bagMode).toBe(true);
    await again.stop();
    expect(readMacPrefs(home).bagMode).toBe(true);
  });

  it('the choice is remembered even when the tunnel then fails', async () => {
    const s = new MacSession(deps({ probe: async () => false }));
    await expect(s.start({ vaults: ['proj'], bagMode: false })).rejects.toMatchObject({ code: 'mac_probe_failed' });
    expect(readMacPrefs(home).bagMode).toBe(false);
    expect(s.status()).toMatchObject({ phase: 'off', bagMode: false });
  });

  it('a start refused before the preflight passes remembers nothing', async () => {
    const noSudo: PowerRunner = async (file) => ({ code: file === '/usr/bin/sudo' ? 1 : 0, stdout: '', stderr: '' });
    await expect(new MacSession(deps({ powerRun: noSudo })).start({ vaults: ['proj'], bagMode: false })).rejects.toMatchObject({ code: 'mac_sudo_missing' });
    expect(existsSync(macPrefsPathOf(home))).toBe(false);
  });

  it('boot recovery releases a crashed run\'s clamps whatever its bag mode says', async () => {
    world.add({ pid: 30, pri: BG_PRI });
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true });
    const entry: LedgerEntry = { pid: 30, lstart: lstartOf(T0), clampedAt: T0 + 1000, kind: 'root', state: 'clamped' };
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid: null, tunnelBin: null, startedAt: 'x', priorLpm: null, sleepDisabledByUs: true, url: null, mode: 'quick', bagMode: false, clamped: [entry] }));
    expect(await new MacSession(deps()).recoverOnBoot()).toBe(true);
    expect(world.procs.get(30)!.pri).toBe(NORMAL_PRI);
    expect(existsSync(statePathOf(home))).toBe(false);
  });
});

describe('fixed address: an existing DNS record is never replaced unasked', () => {
  it('a hostname in use is mac_hostname_in_use; the confirmed retry passes overwriteDns through', async () => {
    const { HostnameInUseError } = await import('../../src/lib/handsfree/mac/tunnel.js');
    const seen: Array<boolean | undefined> = [];
    const s = new MacSession(deps({
      setupFixedTunnel: async (o) => {
        seen.push(o.overwriteDns);
        if (!o.overwriteDns) throw new HostnameInUseError(o.hostname);
        return { hostname: o.hostname, tunnelId: 'x', name: 'dreamcontext-hf' };
      },
    }));
    const err = await s.setupFixed('www.example.com').catch((e) => e);
    expect(err).toBeInstanceOf(MacModeError);
    expect(err.code).toBe('mac_hostname_in_use');
    expect((await s.setupFixed('www.example.com', undefined, { overwriteDns: true })).hostname).toBe('www.example.com');
    expect(seen).toEqual([false, true]);
  });
});

// telefon-handsfree-ayir D3 (Superseded rows "ends it the way Return does…" and the rest of this
// group, the upgrade one deleted with D7): a run no longer depends on the phone. A supervisor
// give-up or a stopped tunnel arms the LINK's retry; the run, its power and its phones stay.
describe('the tunnel gives up: the run stays on and the phone link retries (D3)', () => {
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });

  type Events = Parameters<NonNullable<MacSessionDeps['makeSupervisor']>>[1];
  const capturing = (sink: { ev: Events[] }) => (_o: unknown, e: Events) => {
    sink.ev.push(e);
    const f = fakeSupervisor()();
    const st = f.start;
    f.start = vi.fn(async () => { const r = await st(); e.onUrl(r.url, false); return r; });
    return f;
  };

  it('a give-up leaves hands-free on (power armed, phones signed in), says so once, and the link comes back after its retry', async () => {
    const sink: { ev: Events[] } = { ev: [] };
    const s = new MacSession(deps({ makeSupervisor: capturing(sink) as never, leaseRetryMs: 20 }));
    await s.start({ vaults: ['proj'] });
    const id = auth.store.createDevice('iPhone');
    events = [];
    sink.ev[0].onGiveUp('restart_budget');
    expect(s.status()).toMatchObject({ phase: 'on', phone: { phase: 'retrying' } });
    expect(auth.store.isValidDevice(id)).toBe(true);
    expect(events).not.toContain('/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0');
    expect(notes.map((n) => n[0])).toEqual(['The phone connection dropped']);
    await vi.waitFor(() => expect(s.status().phone?.phase).toBe('up'), { timeout: 2000 });
    expect(sink.ev).toHaveLength(2);
    expect(s.status().phase).toBe('on');
    await s.stop();
  });

  it('a run whose own tunnel stopped (no exit seen) is retried by the link\'s check, never ended', async () => {
    let running = true;
    const s = new MacSession(deps({
      tunnelCheckMs: 5,
      leaseRetryMs: 60_000,
      makeSupervisor: (_o, e) => {
        const f = fakeSupervisor()();
        const st = f.start;
        f.start = vi.fn(async () => { const r = await st(); e.onUrl(r.url, false); return r; });
        return Object.defineProperty(f, 'running', { get: () => running });
      },
    }));
    await s.start({ vaults: ['proj'] });
    running = false;
    await vi.waitFor(() => expect(s.status().phone?.phase).toBe('retrying'));
    expect(s.status().phase).toBe('on');
    expect(existsSync(statePathOf(home))).toBe(true);
    await s.stop();
    expect(s.status()).toMatchObject({ phase: 'off', phone: { phase: 'off' } });
  });
});

describe('a power-pending.json that must not be applied is set aside, never retried forever and never deleted', () => {
  const NOW = Date.parse('2026-10-20T12:00:00.000Z');
  const DAY = 24 * 60 * 60 * 1000;
  const macDir = () => join(home, '.dreamcontext', 'handsfree-mac');
  const aside = (why: string) => readdirSync(macDir()).filter((f) => f.startsWith(`power-pending.${why}-`)).sort();
  const pmsetWrites = () => events.filter((e) => e.startsWith('/usr/bin/sudo -n /usr/bin/pmset'));
  const pending = (raw: string) => writeFileSync(powerPendingPathOf(home), raw, { mode: 0o600 });
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { warn.mockRestore(); });

  it('corrupt or wrong-shape: moved aside with its bytes kept, logged, nothing applied, and the next boot does not ask again', async () => {
    const bad = [
      '{"priorLpm": {"batt',
      '[]',
      '{"priorLpm":{"battery":"x","ac":1},"at":"2026-10-19T00:00:00.000Z"}',
      '{"priorLpm":null}',
    ];
    const s = new MacSession(deps({ now: () => NOW }));
    for (const raw of bad) {
      pending(raw);
      expect(await s.releasePendingPower()).toBe(true);
      expect(existsSync(powerPendingPathOf(home))).toBe(false);
    }
    expect(pmsetWrites()).toEqual([]);
    // Same clock, four files: none overwrote another.
    const kept = aside('corrupt');
    expect(kept).toHaveLength(4);
    expect(kept.map((f) => readFileSync(join(macDir(), f), 'utf8')).sort()).toEqual([...bad].sort());
    expect(warn).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[handsfree-mac\] unreadable power-pending\.json not applied, kept as .*power-pending\.corrupt-2026-10-20T12-00-00-000Z\.json/));
    expect(notes.every(([t, b]) => t === 'Hands-free: old sleep settings not restored' && /could not read, so nothing was restored\. .*sudo pmset -a disablesleep 0/.test(b))).toBe(true);
    // The next boot: nothing pending, nothing said again.
    const said = notes.length;
    expect(await s.recoverOnBoot()).toBe(false);
    expect(notes).toHaveLength(said);
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('older than 7 days (by the file\'s own "at"): not applied, moved aside, and the owner told what to do by hand', async () => {
    pending(JSON.stringify({ priorLpm: { battery: 1, ac: 0 }, at: new Date(NOW - 8 * DAY).toISOString() }));
    const s = new MacSession(deps({ now: () => NOW }));
    expect(await s.releasePendingPower()).toBe(true);
    expect(pmsetWrites()).toEqual([]);
    expect(existsSync(powerPendingPathOf(home))).toBe(false);
    expect(aside('stale')).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(macDir(), aside('stale')[0]), 'utf8')).priorLpm).toEqual({ battery: 1, ac: 0 });
    expect(notes).toHaveLength(1);
    expect(notes[0][0]).toBe('Hands-free: old sleep settings not restored');
    expect(notes[0][1]).toMatch(/over a week ago \(2026-10-12\), so they were not restored now\. If this Mac does not sleep .*sudo pmset -a disablesleep 0.*Low Power Mode/);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/stale \(over 7 days\) power-pending\.json not applied, kept as .*power-pending\.stale-/));
  });

  it('a fresh one (6 days old) is still restored and removed as before, with no notice', async () => {
    pending(JSON.stringify({ priorLpm: { battery: 1, ac: 0 }, at: new Date(NOW - 6 * DAY).toISOString() }));
    const s = new MacSession(deps({ now: () => NOW }));
    expect(await s.releasePendingPower()).toBe(true);
    expect(pmsetWrites()).toEqual([
      '/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0',
      '/usr/bin/sudo -n /usr/bin/pmset -b lowpowermode 1',
      '/usr/bin/sudo -n /usr/bin/pmset -c lowpowermode 0',
    ]);
    expect(readdirSync(macDir()).filter((f) => f.startsWith('power-pending'))).toEqual([]);
    expect(notes).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('an end that could not restore power or sign the phones out says so, and retries', () => {
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });

  const refusing = (o: { refuse: boolean }): PowerRunner => {
    const base = powerRun();
    return async (file, args) => {
      if (o.refuse && args.join(' ') === '-n /usr/bin/pmset -a disablesleep 0') { events.push('restore:refused'); return { code: 1, stdout: '', stderr: 'sudo: a password is required' }; }
      return base(file, args);
    };
  };

  it('a failed restore at Return leaves power-pending.json (state still cleared); the next start restores it first and deletes it', async () => {
    const o = { refuse: true };
    const s = new MacSession(deps({ powerRun: refusing(o) }));
    await s.start({ vaults: ['proj'] });
    await s.stop();
    expect(events).toContain('restore:refused');
    expect(existsSync(statePathOf(home))).toBe(false);
    expect(JSON.parse(readFileSync(powerPendingPathOf(home), 'utf8')).priorLpm).toEqual({ battery: 0, ac: 1 });
    if (process.platform !== 'win32') expect(statSync(powerPendingPathOf(home)).mode & 0o777).toBe(0o600); // Windows has no POSIX mode bits
    expect(s.status().lastError).toBe('mac_sudo_missing');

    o.refuse = false;
    events = [];
    await s.start({ vaults: ['proj'] });
    expect(existsSync(powerPendingPathOf(home))).toBe(false);
    expect(events.indexOf('/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0'))
      .toBeLessThan(events.indexOf('/usr/bin/sudo -n /usr/bin/pmset -a disablesleep 1'));
    await s.stop();
  });

  it('boot recovery names what failed instead of claiming every phone signed out and sleep allowed', async () => {
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid: null, tunnelBin: 'x', startedAt: 'x', priorLpm: { battery: 1, ac: 0 }, sleepDisabledByUs: true, url: null, mode: 'quick' }), { mode: 0o600 });
    vi.spyOn(auth.store, 'revokeSessionDevices').mockImplementation(() => { throw new Error('devices.json is locked'); });
    const s = new MacSession(deps({ powerRun: refusing({ refuse: true }) }));
    expect(await s.recoverOnBoot()).toBe(true);
    expect(notes).toHaveLength(1);
    const [, body] = notes[0];
    expect(body).not.toMatch(/every phone is signed out/);
    expect(body).not.toMatch(/sleep is allowed again/);
    expect(body).toMatch(/could not be signed out/);
    expect(body).toMatch(/retries the next time it starts/);
    expect(JSON.parse(readFileSync(powerPendingPathOf(home), 'utf8')).priorLpm).toEqual({ battery: 1, ac: 0 });
  });

  it('a clean boot recovery still says everything it did', async () => {
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid: null, tunnelBin: 'x', startedAt: 'x', priorLpm: { battery: 1, ac: 0 }, sleepDisabledByUs: true, url: null, mode: 'quick' }), { mode: 0o600 });
    const s = new MacSession(deps());
    expect(await s.recoverOnBoot()).toBe(true);
    // telefon-handsfree-ayir D4 (Superseded row "a clean boot recovery still says everything it did"): the
    // tunnel is the phone link's, not hands-free's, so an end no longer claims it closed.
    expect(notes[0][1]).toBe('dreamcontext closed while Mac mode was on. Every phone is signed out and sleep is allowed again.');
    expect(existsSync(powerPendingPathOf(home))).toBe(false);
  });
});

describe('the heat push in the session (the heat task, AC6, AC9)', () => {
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });

  function heatSession(level: { v: 'nominal' | 'fair' | 'serious' | 'critical' | null }, onHeat: MacSessionDeps['onHeat'], over: Partial<MacSessionDeps> = {}) {
    let phone: (() => unknown) | null = null;
    const s = new MacSession(deps({
      thermalPollMs: 5, readThermal: async () => level.v, onHeat,
      setPhoneSource: (src) => { phone = src; }, ...over,
    }));
    return { s, phone: () => phone?.() as Record<string, unknown> };
  }
  const ticks = (n = 6) => new Promise((r) => setTimeout(r, 5 * n + 20));

  it('never at fair; a hot reading with 0 targeted consumes nothing and the next one retries; once targeted, never again this run', async () => {
    const level = { v: 'fair' as const as 'fair' | 'serious' };
    let targeted = 0;
    const calls: Array<{ s: string; bagMode: boolean; startedAt: string }> = [];
    const { s } = heatSession(level, (st, run) => { calls.push({ s: st, ...run }); return targeted; });
    await s.start({ vaults: ['proj'], bagMode: false });
    await ticks();
    expect(calls).toEqual([]);
    level.v = 'serious';
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2), { timeout: 2000 });
    expect(calls[0]).toMatchObject({ s: 'serious', bagMode: false, startedAt: s.status().startedAt });
    targeted = 1;
    const before = calls.length;
    await vi.waitFor(() => expect(calls.length).toBe(before + 1), { timeout: 2000 });
    await ticks();
    expect(calls.length).toBe(before + 1);
    // A new run pushes again.
    await s.stop();
    await s.start({ vaults: ['proj'], bagMode: false });
    await vi.waitFor(() => expect(calls.length).toBe(before + 2), { timeout: 2000 });
    await s.stop();
  });

  it('an onHeat that throws: the tick goes on, warned once per run', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let n = 0;
    const { s } = heatSession({ v: 'critical' }, () => { n++; throw new Error('push broke'); });
    await s.start({ vaults: ['proj'], bagMode: false });
    await vi.waitFor(() => expect(n).toBeGreaterThanOrEqual(3), { timeout: 2000 });
    expect(s.status().thermal.state).toBe('critical');
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('heat push failed'))).toHaveLength(1);
    warn.mockRestore();
    await s.stop();
  });

  it('the phone payload carries bagMode and startedAt', async () => {
    const { s, phone } = heatSession({ v: 'nominal' }, () => 0);
    await s.start({ vaults: ['proj'], bagMode: true });
    expect(phone()).toMatchObject({ mode: 'mac', bagMode: true, startedAt: s.status().startedAt });
    expect(typeof phone().startedAt).toBe('string');
    await s.stop();
  });
});

describe('the verify thermal seam (the heat task, AC8)', () => {
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });

  it('reads <POWER_LOG>.thermal (four states only, else nominal); with its filter, Bag on + serious runs no taskpolicy -b', async () => {
    const { verifyPowerSeam, verifyThermalReading } = await import('../../src/server/routes/handsfree-mac.js');
    const log = join(home, 'power.log');
    expect(verifyThermalReading(log)).toBe('nominal');
    for (const [text, want] of [['serious', 'serious'], ['critical\n', 'critical'], ['hot', 'nominal'], ['serious; rm -rf', 'nominal']] as const) {
      writeFileSync(`${log}.thermal`, text);
      expect(verifyThermalReading(log)).toBe(want);
    }
    // Outside a scratch HOME, or without POWER_LOG, the seam gives nothing.
    const oldLog = process.env.DREAMCONTEXT_MAC_VERIFY_POWER_LOG;
    const oldHome = process.env.HOME;
    try {
      delete process.env.DREAMCONTEXT_MAC_VERIFY_POWER_LOG;
      expect(verifyPowerSeam()).toEqual({});
      process.env.DREAMCONTEXT_MAC_VERIFY_POWER_LOG = log;
      process.env.HOME = '/Users/someone';
      expect(verifyPowerSeam()).toEqual({});
      process.env.HOME = home;
      const seam = verifyPowerSeam();
      expect(seam.thermalFilter?.({} as never)).toBe(false);
      writeFileSync(`${log}.thermal`, 'serious');
      expect(await seam.readThermal!()).toBe('serious');
      // The seam's filter in a real session: Bag on, serious, a burner — never a -b.
      world.add({ pid: 10 });
      const s = new MacSession(deps({ thermalPollMs: 5, readThermal: seam.readThermal, thermalFilter: seam.thermalFilter }));
      await s.start({ vaults: ['proj'], bagMode: true });
      await vi.waitFor(() => expect(s.status().thermal.state).toBe('serious'), { timeout: 2000 });
      await new Promise((r) => setTimeout(r, 60));
      expect(world.calls.filter((c) => c.includes('taskpolicy -b'))).toEqual([]);
      await s.stop();
    } finally {
      if (oldLog === undefined) delete process.env.DREAMCONTEXT_MAC_VERIFY_POWER_LOG; else process.env.DREAMCONTEXT_MAC_VERIFY_POWER_LOG = oldLog;
      process.env.HOME = oldHome;
    }
  });
});

describe('a clean Mac whose first pairing fails (24 Dec)', () => {
  it('tries once per press, says why, and has one line to copy', async () => {
    const ensureBinary = vi.fn(async (): Promise<string> => { throw new Error('github.com stopped answering.'); });
    const s = new MacSession(deps({ ensureBinary, edgeClient: () => ({ health: async () => false }) as never, phoneChatNote: () => null }));
    // As the server wires it: the new passphrase queues its own look at the link.
    const off = onDeviceSessionsChanged(() => { void s.phoneLink().sync(); });
    await expect(s.pair()).rejects.toMatchObject({ code: 'mac_binary_failed' });
    expect(ensureBinary).toHaveBeenCalledTimes(1);
    expect(s.status().phone).toMatchObject({ phase: 'off', reason: null, failed: 'program_download' });
    expect(s.status().phone.detail).toMatch(/program_download.*1 failed since.*stopped answering/);
    off();
  });

  it('with the permanent address up, a program that cannot be downloaded is not asked for twice', async () => {
    auth.store.setPassphrase(await hashPassphrase('a b c d e f'));
    ensureIdentity(home);
    writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app');
    const keeper = { want: vi.fn(async () => { throw new TunnelProgramError(new Error('github.com stopped answering.')); }), drop: vi.fn(async () => {}), on: () => () => {}, recoverOnBoot: async () => ({ killedPids: [] }), setStandby: async () => {} };
    const ensureBinary = vi.fn(async (): Promise<string> => { throw new Error('github.com stopped answering.'); });
    const s = new MacSession(deps({ keeper: keeper as never, ensureBinary, phoneChatNote: () => null }));
    await expect(s.pair()).rejects.toMatchObject({ code: 'mac_binary_failed' });
    expect(keeper.want).toHaveBeenCalledTimes(1);
    expect(ensureBinary).not.toHaveBeenCalled();
    expect(s.status().phone).toMatchObject({ failed: 'program_download' });
  });
});

describe('AC27: writing on the Mac closes no run (C7, 7 Dec)', () => {
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });

  // 7 Dec: he used the phone and the Mac at once; every message on the Mac closed the run the
  // phone had opened, the phone woke it again and ran into the edge's one-wake-a-minute limit;
  // a pairing waiting for its permanent address vanished under him. Only Return ends a run.
  it('the session has no Mac-message close, and the route module never subscribes one', () => {
    const s = new MacSession(deps());
    expect((s as unknown as Record<string, unknown>).ownerAtMac).toBeUndefined();
    const route = readFileSync(join(__dirname, '..', '..', 'src', 'server', 'routes', 'handsfree-mac.ts'), 'utf8');
    expect(route).not.toMatch(/onOwnerAtMac/);
  });

  // telefon-handsfree-ayir D10 (Superseded rows "a pairing whose phone signed in becomes the
  // owner's own run" and "a sign-in never touches a phone-opened run"): pairing opens no run and
  // no wake opens one; a sign-in closes the pairing window once the kept phone holds the link.
  it('pairing opens no run and arms no power; the kept phone\'s sign-in closes the pairing window, the link stays on paired', async () => {
    ensureIdentity(home);
    writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app');
    const keeper = { want: vi.fn(async () => 'https://abcdefghij.dreamcontext.app'), drop: vi.fn(async () => {}), on: () => () => {}, recoverOnBoot: async () => ({ killedPids: [] }), setStandby: async () => {} };
    const s = new MacSession(deps({ keeper: keeper as never, sudoersInstalled: () => false, installSudoers: vi.fn(async () => 'ok' as const) }));
    const out = await s.pair();
    expect(out.url).toMatch(/^https:\/\/abcdefghij\.dreamcontext\.app\/login\?t=/);
    expect(out.passphrase).toBeNull();
    expect(s.status()).toMatchObject({ phase: 'off', phone: { phase: 'up', mode: 'lease' } });
    expect(events.some((e) => e.includes('pmset') && !e.includes(' -g '))).toBe(false);
    const token = new URL(out.url).searchParams.get(MAC_LOGIN_TOKEN_PARAM)!;
    expect(auth.loginWithToken(token, 'phone', 'iPhone').ok).toBe(true);
    s.phoneSignedIn();
    await s.phoneLink().settle();
    expect(s.phoneLink().has('pairing')).toBe(false);
    expect(s.phoneLink().has('paired')).toBe(true);
    expect(s.status()).toMatchObject({ phase: 'off', phone: { phase: 'up' } });
    // A second "Telefon ekle" never re-mints the passphrase: the first phone stays signed in (criterion 7).
    const again = await s.pair();
    expect(again.passphrase).toBeNull();
    expect(auth.store.listDevices().filter((d) => d.kept)).toHaveLength(1);
  });

  // End review r1 (quick-fallback-torn-down-by-its-own-pairing, criterion 9): a phone that signs
  // in on the temporary address keeps it until the window ends; then the link goes back to the
  // fixed address's retry, never a quick tunnel for `paired` alone.
  it('a pairing on the quick fallback: the sign-in keeps the window and the temporary address; the window end goes back to the fixed retry', async () => {
    ensureIdentity(home);
    writeEdgeRecord(home, 'abcdefghij', 'abcdefghij.dreamcontext.app');
    const keeper = { want: vi.fn(async () => { throw new EdgeError('edge_unreachable', 0, 'down'); }), drop: vi.fn(async () => {}), on: () => () => {}, recoverOnBoot: async () => ({ killedPids: [] }), setStandby: async () => {} };
    const s = new MacSession(deps({ keeper: keeper as never }));
    const out = await s.pair();
    expect(out.url).toMatch(/^https:\/\/quiet-lake-1234\.trycloudflare\.com\/login\?t=/);
    expect(s.status().phone).toMatchObject({ phase: 'up', mode: 'quick', pairing: true });
    const token = new URL(out.url).searchParams.get(MAC_LOGIN_TOKEN_PARAM)!;
    expect(auth.loginWithToken(token, 'phone', 'iPhone').ok).toBe(true);
    s.phoneSignedIn();
    await s.phoneLink().settle();
    expect(s.phoneLink().has('pairing')).toBe(true);
    expect(s.phoneLink().has('paired')).toBe(true);
    expect(s.status().phone).toMatchObject({ phase: 'up', mode: 'quick' });
    expect(events).not.toContain('tunnel:stop');
    // The window ends (its timer, or "Vazgeç"): only `paired` is left, which never keeps quick.
    await s.phoneLink().drop('pairing');
    await s.phoneLink().settle();
    expect(s.status().phone).toMatchObject({ phase: 'retrying', pairing: false });
  });
});

// telefon-handsfree-ayir D7 (Superseded row "an upgraded run…", "a failed upgrade…", "only a
// power-only run upgrades…": deleted): the phone works beside a Telegram power-only run.
describe('a Telegram power-only run beside the phone link (D7, criterion 6)', () => {
  const VIA = { scope: 'ba9e7119eaab8c22', target: 'super' } as const;
  beforeEach(async () => { auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });

  it('no upgrade exists; a wake to an up link answers already_on and the run stays telegram, power untouched', async () => {
    const s = new MacSession(deps({ listProjects: () => ['proj'] }));
    expect((s as unknown as Record<string, unknown>).upgrade).toBeUndefined();
    await s.startPowerOnly({ ...VIA, auto: true } as never);
    expect(s.channel).toBe('telegram');
    const before = events.filter((e) => e.includes('disablesleep')).length;
    await s.phoneLink().want('pairing');
    expect(s.status().phone?.phase).toBe('up');
    expect(s.channel).toBe('telegram');
    expect(s.startedVia).toMatchObject({ auto: true });
    expect(events.filter((e) => e.includes('disablesleep')).length).toBe(before);
    await s.phoneLink().drop('pairing');
    expect(s.status().phase).toBe('on');
    await s.stop();
  });
});

describe('the lease goes through the keeper (C2, D4)', () => {
  const SLUG = 'abcdefghij';
  const BASE = `${SLUG}.dreamcontext.app`;
  const KEY = 'abcd2345';
  const APP = `${SLUG}-${KEY}.dreamcontext.app`;
  let edgeCalls: string[];
  let n: number;
  /** The next leases the edge refuses, in order (empty = granted). */
  let refusals: EdgeError[] = [];
  beforeEach(async () => { refusals = []; auth.store.setPassphrase(await hashPassphrase('a b c d e f')); });

  function leaseDeps(over: Partial<MacSessionDeps> = {}): MacSessionDeps {
    ensureIdentity(home);
    writeEdgeRecord(home, SLUG, BASE);
    edgeCalls = [];
    n = 0;
    const hosts = (w: LeaseHostsWant) => [...(w.base ? [BASE] : []), ...w.apps.map((k) => `${SLUG}-${k}.dreamcontext.app`)];
    const client = {
      lease: async (_i: unknown, _s: string, w: LeaseHostsWant) => {
        edgeCalls.push(`lease ${JSON.stringify(w)}`);
        const no = refusals.shift();
        if (no) throw no;
        n += 1;
        return { leaseId: `lease${String(n).padStart(11, '0')}`, hostname: BASE, hosts: hosts(w), accountTag: 'a', tunnelId: '11111111-2222-3333-4444-555555555555', tunnelSecret: 's' };
      },
      putHosts: async (_i: unknown, _s: string, id: string, w: LeaseHostsWant) => { edgeCalls.push(`put ${id} ${JSON.stringify(w)}`); return hosts(w); },
      unlease: async (_i: unknown, _s: string, id: string) => { edgeCalls.push(`unlease ${id}`); },
    } as unknown as EdgeClient;
    let pid = 6000;
    return deps({
      edgeClient: () => client,
      makeSupervisor: (o, e) => {
        const p = ++pid;
        const url = o.lease ? `https://${o.lease.hostname}` : 'https://quiet-lake-1234.trycloudflare.com';
        return {
          pid: p, url,
          start: vi.fn(async () => { events.push('tunnel:start'); e.onUrl(url, false); return { child: new EventEmitter() as never, url, mode: o.lease ? 'lease' as const : 'quick' as const }; }),
          stop: vi.fn(async () => { events.push('tunnel:stop'); }),
        };
      },
      ...over,
    });
  }

  it('a hands-free run on the address holds the keeper\'s reason: mode lease, no tunnelPid in state.json, keeper.json names the tunnel', async () => {
    const s = new MacSession(leaseDeps());
    const st = await s.start({ vaults: ['proj'] });
    expect(st.mode).toBe('lease');
    expect(st.url).toBe(`https://${BASE}`);
    expect(origin).toBe(`https://${BASE}`);
    expect(edgeCalls).toEqual(['lease {"base":true,"apps":[]}']);
    expect(readMacState(home)!.tunnelPid).toBeNull();
    expect(readKeeperRecord(home)).toMatchObject({ serverPid: 777, pid: 6001, leaseId: 'lease00000000001' });
    expect(s.leaseKeeper().state().reasons.handsfree).toBe(true);
    await s.stop();
    expect(edgeCalls).toEqual(['lease {"base":true,"apps":[]}', 'unlease lease00000000001']);
    expect(existsSync(join(macStoreDir(home), KEEPER_FILE))).toBe(false);
  });

  it('Return with an App host live: only the base record goes (one PUT), the tunnel and the App host stay', async () => {
    const s = new MacSession(leaseDeps());
    const k = s.leaseKeeper();
    await k.setAppListener({ port: 45000, setProbeNonce: () => {} });
    await k.setAppHosts([KEY]);
    await s.start({ vaults: ['proj'] });
    expect(k.hosts()).toEqual([BASE, APP]);
    edgeCalls = [];
    await s.stop();
    expect(edgeCalls).toEqual([`put lease00000000001 {"base":false,"apps":["${KEY}"]}`]);
    await vi.waitFor(() => expect(k.state().phase).toBe('up'));
    expect(k.hosts()).toEqual([APP]);
    expect(s.status().phase).toBe('off');
    await k.shutdown();
  });

  it('the wake standby holds the base record in the keeper (telefon-uyandirma-hiz) and lets it go when it stops', async () => {
    const calls: boolean[] = [];
    const keeper = { setStandby: async (on: boolean) => { calls.push(on); }, on: () => () => {} } as unknown as LeaseKeeper;
    const stand = { start: vi.fn(), stop: vi.fn(), running: false };
    const fake = { store: { wakeKeys: () => [{ kid: 'k', jwk: {} }] } } as never;
    const s = new MacSession(leaseDeps({ keeper, auth: () => fake, makeStandby: () => stand as never, edgeClient: () => ({ boxUrl: () => 'wss://edge.example/v1/box' }) as never }));
    s.syncStandby();
    expect(calls).toEqual([true]);
    expect(stand.start).toHaveBeenCalled();
    s.shutdownStandby();
    expect(calls).toEqual([true, false]);
  });

  it('a keeper given in the deps is the one the session uses', () => {
    const shared = new LeaseKeeper({ home, client: () => { throw new Error('unused'); } });
    expect(new MacSession(leaseDeps({ keeper: shared })).leaseKeeper()).toBe(shared);
  });

  // telefon-handsfree-ayir D3 (Superseded row "ends it the way Return does…"): the keeper's lease
  // ending no longer ends hands-free; the link retries it.
  it('a lease whose tunnel gives up leaves hands-free on; the phone link retries', async () => {
    let giveUp: (() => void) | null = null;
    const base = leaseDeps({ leaseRetryMs: 60_000 });
    const s = new MacSession({ ...base, makeSupervisor: (o, e) => { giveUp = () => e.onGiveUp('restart_budget'); return base.makeSupervisor!(o, e); } });
    await s.start({ vaults: ['proj'] });
    giveUp!();
    await vi.waitFor(() => expect(s.status().phone?.phase).toBe('retrying'));
    expect(s.status().phase).toBe('on');
    expect(notes.some(([t]) => /tunnel stopped/.test(t))).toBe(false);
    await s.stop();
  });

  it('boot recovery: keeper.json and state.json each end their own cloudflared, and one pid is never ended twice', async () => {
    const bin = `${join(home, '.dreamcontext', 'bin', 'cloudflared-2026.10.1')} tunnel --no-autoupdate`;
    mkdirSync(macStoreDir(home), { recursive: true });
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid: 5150, tunnelBin: 'x', startedAt: 'x', priorLpm: null, sleepDisabledByUs: false, url: null, mode: 'quick' }), { mode: 0o600 });
    writeStoreJson(home, KEEPER_FILE, { serverPid: 99999, pid: 5160, leaseId: 'crashed000000001' });
    const end = vi.fn();
    const s = new MacSession(leaseDeps({ isAlive: (p) => p === 5150 || p === 5160, commandOf: () => bin, kill: end }));
    expect(await s.recoverOnBoot()).toBe(true);
    expect(end.mock.calls).toEqual([[5160, 'SIGTERM'], [5150, 'SIGTERM']]);
    expect(existsSync(join(macStoreDir(home), KEEPER_FILE))).toBe(false);

    // The same pid in both records (a state written before the keeper): ended once.
    writeFileSync(statePathOf(home), JSON.stringify({ on: true, serverPid: 99999, tunnelPid: 5170, tunnelBin: 'x', startedAt: 'x', priorLpm: null, sleepDisabledByUs: false, url: null, mode: 'lease' }), { mode: 0o600 });
    writeStoreJson(home, KEEPER_FILE, { serverPid: 99999, pid: 5170, leaseId: 'crashed000000002' });
    const end2 = vi.fn();
    const s2 = new MacSession(leaseDeps({ isAlive: (p) => p === 5170, commandOf: () => bin, kill: end2 }));
    expect(await s2.recoverOnBoot()).toBe(true);
    expect(end2.mock.calls).toEqual([[5170, 'SIGTERM']]);
  });

  // telefon-handsfree-ayir D3 (Superseded row: the lease-retry group, "the edge refused at
  // start…", "keeps trying…", "a banned address…", "Return before the next try…", "Return while a
  // try is in flight…", "Return then a new start…"): moved to tests/unit/phone-link.test.ts, the
  // same expectations on the link's reasons (the retry is the link's now, not the run's).
});

describe('the permanent address never changes by itself (6 Dec: wtlftede24 became f4ezxzhb3w)', () => {
  // A fake edge with the real one's rule: the same key gets the same slug, a new key a new slug.
  function edgeDeps() {
    const slugs = new Map<string, string>();
    const registered: string[] = [];
    const client = {
      health: async () => true,
      register: async (id: { pub: string }) => {
        let slug = slugs.get(id.pub);
        if (!slug) { slug = `slugabcde${'abcdefghijklmnopqrstuvwxyz'[slugs.size]}`; slugs.set(id.pub, slug); }
        registered.push(slug);
        return { slug, hostname: `${slug}.dreamcontext.app` };
      },
      release: async () => {},
      boxUrl: () => 'wss://edge.example/v1/box',
    } as unknown as EdgeClient;
    return { registered, d: deps({ edgeClient: () => client }) };
  }
  const idPath = () => join(macStoreDir(home), 'identity.json');
  const edgePath = () => join(macStoreDir(home), 'edge.json');

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a key that cannot be read this instant is kept: no offer, no new address, the file untouched', async () => {
    const { registered, d } = edgeDeps();
    const s = new MacSession(d);
    const first = await s.register();
    expect(await s.address()).toMatchObject({ registered: true, slug: first.slug });
    const keyBefore = readFileSync(idPath(), 'utf8');
    // What the server saw on 6 Dec: the key file there but unreadable (EACCES here; EMFILE live).
    chmodSync(idPath(), 0o000);
    try {
      expect(await s.address()).toEqual({ registered: false, offer: false });
      await expect(s.register()).rejects.toMatchObject({ code: 'mac_register_failed', detail: 'address_kept' });
    } finally { chmodSync(idPath(), 0o600); }
    expect(readFileSync(idPath(), 'utf8')).toBe(keyBefore);
    expect(JSON.parse(readFileSync(edgePath(), 'utf8')).slug).toBe(first.slug);
    expect(registered).toEqual([first.slug]);
    expect(await s.address()).toMatchObject({ registered: true, slug: first.slug });
  });

  it('edge.json without its key: the address is kept, never replaced by a fresh one', async () => {
    const { registered, d } = edgeDeps();
    const s = new MacSession(d);
    const first = await s.register();
    rmSync(idPath());
    expect(await s.address()).toEqual({ registered: false, offer: false });
    await expect(s.register()).rejects.toMatchObject({ detail: 'address_kept' });
    expect(existsSync(idPath())).toBe(false);
    expect(JSON.parse(readFileSync(edgePath(), 'utf8')).slug).toBe(first.slug);
    expect(registered).toEqual([first.slug]);
  });

  it('a readable key whose edge.json went gets the SAME address back', async () => {
    const { d } = edgeDeps();
    const s = new MacSession(d);
    const first = await s.register();
    rmSync(edgePath());
    expect((await s.address()).offer).toBe(true);
    expect((await s.register()).slug).toBe(first.slug);
  });

  it('"Adresi bırak" is the one way to a new address', async () => {
    const { registered, d } = edgeDeps();
    const s = new MacSession(d);
    const first = await s.register();
    await s.release();
    expect((await s.address()).offer).toBe(true);
    const second = await s.register();
    expect(second.slug).not.toBe(first.slug);
    expect(registered).toEqual([first.slug, second.slug]);
  });
});
