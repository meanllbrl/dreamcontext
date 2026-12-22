/**
 * The new shell's gate (task codex-tarzi-yeni-kabuk W1, D2): settled ONCE per window from the
 * server, then frozen; classic when the server cannot answer. A device shell (the phone, Mac
 * mode's tunnel) opens the new shell whatever the switch says, with no server read, and keeps
 * its layout in memory only. The layout writes are server-only and debounced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const env = vi.hoisted(() => ({
  stored: {} as Record<string, unknown>,
  gets: 0,
  posts: [] as unknown[],
  failGet: false,
  mobile: false,
  macPhone: false,
}));

vi.mock('../../dashboard/src/api/client.js', () => ({
  api: {
    get: async () => { env.gets += 1; if (env.failGet) throw new Error('offline'); return { view: 'list', ...env.stored }; },
    post: async (_p: string, body: Record<string, unknown>) => { env.posts.push(body); env.stored = { ...env.stored, ...body }; return { view: 'list', ...env.stored }; },
  },
}));
vi.mock('../../dashboard/src/hooks/useIsMobile.js', () => ({ readIsMobile: () => env.mobile }));
vi.mock('../../dashboard/src/lib/phoneSurface.js', () => ({ isMacPhoneSurface: () => env.macPhone }));

const prefs = await import('../../dashboard/src/lib/launcherPrefs.js');
const ux = await import('../../dashboard/src/lib/uxMode.js');

beforeEach(() => {
  (globalThis as any).window = globalThis;
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
  Object.assign(env, { stored: {}, gets: 0, posts: [], failGet: false, mobile: false, macPhone: false });
  prefs.resetLauncherPrefsForTests();
  ux.resetShellModeForTests();
});
afterEach(() => { vi.useRealTimers(); });

describe('shell gate', () => {
  it('is unsettled (null) until the server answers, then frozen', async () => {
    env.stored = { shell: 'new' };
    expect(ux.readShellModeFrozen()).toBeNull();
    expect(await ux.settleShellMode()).toBe('new');
    env.stored = { shell: 'classic' };
    expect(await ux.settleShellMode()).toBe('new');
    expect(ux.readShellModeFrozen()).toBe('new');
    expect(env.gets).toBe(1);
  });

  it('never chosen = the default: the new shell since W3 (a fresh HOME opens in it)', async () => {
    expect(ux.DEFAULT_SHELL).toBe('new');
    expect(await ux.settleShellMode()).toBe('new');
  });

  it('an explicit classic stays classic after the default flip', async () => {
    env.stored = { shell: 'classic' };
    expect(await ux.settleShellMode()).toBe('classic');
  });

  it("Settings' row reads a never-chosen switch as ON, an explicit classic as OFF", async () => {
    expect(await prefs.fetchShellMode()).toBe('new');
    env.stored = { shell: 'classic' };
    expect(await prefs.fetchShellMode()).toBe('classic');
  });

  it('a failed read settles classic', async () => {
    env.stored = { shell: 'new' };
    env.failGet = true;
    expect(await ux.settleShellMode()).toBe('classic');
  });

  it('a server that never answers settles classic after the cap, never a blank window', async () => {
    vi.useFakeTimers();
    env.stored = { shell: 'new' };
    const hang = vi.spyOn((await import('../../dashboard/src/api/client.js')).api, 'get').mockImplementation(() => new Promise(() => {}));
    const settled = ux.settleShellMode();
    await vi.advanceTimersByTimeAsync(ux.SETTLE_CAP_MS + 10);
    expect(await settled).toBe('classic');
    hang.mockRestore();
  });

  it('the new shell on a phone, without asking the server, whatever the switch says', async () => {
    env.stored = { shell: 'classic' };
    env.mobile = true;
    expect(await ux.settleShellMode()).toBe('new');
    expect(ux.readDeviceShell()).toBe(true);
    expect(env.gets).toBe(0);
  });

  it('the new shell on Mac mode\'s tunnel (the Mac phone surface, a remote computer included)', async () => {
    env.stored = { shell: 'classic' };
    env.macPhone = true;
    expect(await ux.settleShellMode()).toBe('new');
    expect(env.gets).toBe(0);
  });

  it('a device shell is read once and frozen: a phone that rotates wide keeps it', async () => {
    env.mobile = true;
    expect(ux.readDeviceShell()).toBe(true);
    env.mobile = false;
    expect(ux.readDeviceShell()).toBe(true);
    ux.resetShellModeForTests();
    expect(ux.readDeviceShell()).toBe(false);
  });

  it('a Mac window is no device shell: the stored switch decides', async () => {
    env.stored = { shell: 'classic' };
    expect(await ux.settleShellMode()).toBe('classic');
    expect(ux.readDeviceShell()).toBe(false);
  });

  it('no provider (notch, viewer, inbox, checklist windows) reads classic', () => {
    const Probe = () => createElement('i', null, ux.useShellMode());
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<i>classic</i>');
    expect(renderToStaticMarkup(createElement(ux.ShellModeContext.Provider, { value: 'new' }, createElement(Probe)))).toBe('<i>new</i>');
  });

  it('the provider draws nothing while pending, so no window paints one shell then swaps', () => {
    expect(renderToStaticMarkup(createElement(ux.ShellModeProvider, null, createElement('b', null, 'x')))).toBe('');
  });

  it('on a device shell the provider draws the app in its first render (no empty frame, no server read)', () => {
    env.stored = { shell: 'classic' };
    env.macPhone = true;
    const Probe = () => createElement('i', null, ux.useShellMode());
    expect(renderToStaticMarkup(createElement(ux.ShellModeProvider, null, createElement(Probe)))).toBe('<i>new</i>');
    expect(env.gets).toBe(0);
  });
});

describe('the Settings switch and the layout writes', () => {
  it('writeShellMode returns what the server stored', async () => {
    expect(await prefs.writeShellMode('new')).toBe('new');
    expect(env.posts).toEqual([{ shell: 'new' }]);
  });

  it('layout writes are debounced into one POST that carries only layout keys', async () => {
    vi.useFakeTimers();
    prefs.writeLayoutPrefs({ lastVault: 'acme' });
    prefs.writeLayoutPrefs({ lastVault: 'globex' });
    prefs.writeLayoutPrefs({ drawerOpen: false });
    expect(env.posts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(prefs.LAYOUT_WRITE_DEBOUNCE_MS + 10);
    expect(env.posts).toEqual([{ lastVault: 'globex', drawerOpen: false }]);
    expect(env.posts[0]).not.toHaveProperty('shell');
    expect(prefs.readLayoutPrefs().lastVault).toBe('globex');
  });

  it('a device shell keeps its layout in memory: only the shared project order is posted, no beacon, nothing read', async () => {
    vi.useFakeTimers();
    env.macPhone = true;
    expect(await ux.settleShellMode()).toBe('new');
    const beacons: unknown[] = [];
    // Node 21+ has a getter-only `navigator` on globalThis: redefine it, and put it back after.
    const hadNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { sendBeacon: (...a: unknown[]) => { beacons.push(a); return true; } }, configurable: true, writable: true });
    const listeners: Array<() => void> = [];
    (globalThis as any).addEventListener = (ev: string, fn: () => void) => { if (ev === 'pagehide') listeners.push(fn); };
    prefs.writeLayoutPrefs({ lastVault: 'acme', drawerExpanded: ['acme'], projectOrder: ['acme', 'globex'], drawerWidth: 300 });
    await vi.advanceTimersByTimeAsync(prefs.LAYOUT_WRITE_DEBOUNCE_MS + 10);
    for (const fn of listeners) fn();
    // The project order is the one key a device shell shares with the Mac (telefon-proje-sirala,
    // 2026-12-05): it alone goes out; the rest of its layout never leaves memory.
    expect(env.posts).toEqual([{ projectOrder: ['acme', 'globex'] }]);
    expect(beacons).toEqual([]);
    expect(env.gets).toBe(0);
    expect(prefs.readLayoutPrefs()).toMatchObject({ lastVault: 'acme', drawerExpanded: ['acme'], drawerWidth: 300 });
    if (hadNavigator) Object.defineProperty(globalThis, 'navigator', hadNavigator); else delete (globalThis as any).navigator;
  });
});

// masaustu-proje-hiz: a window opened on a busy server settles on the kept answer at once
// (never the 3 s fall-back to classic), and the kept copy never goes stale.
describe('the kept launcher answer', () => {
  function memStorage() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
  }

  it('a reload settles on the kept shell and layout, then the live answer fills what it did not write', async () => {
    (globalThis as any).localStorage = memStorage();
    env.stored = { shell: 'new', hiddenProjects: ['a'], drawerWidth: 200 };
    await prefs.initLauncherPrefsFromServer();
    // A second window (a reload): the kept copy settles it; this window drags the drawer first.
    prefs.resetLauncherPrefsForTests(); ux.resetShellModeForTests();
    env.stored = { shell: 'new', hiddenProjects: ['a', 'b'], drawerWidth: 200 };
    expect(await ux.settleShellMode()).toBe('new');
    prefs.writeLayoutPrefs({ drawerWidth: 320 });
    await Promise.resolve(); await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(prefs.readLayoutPrefs()).toMatchObject({ hiddenProjects: ['a', 'b'], drawerWidth: 320 });
  });

  it('a layout write reaches the kept copy, so the next window opens on it', async () => {
    (globalThis as any).localStorage = memStorage();
    env.stored = { shell: 'new', hiddenProjects: [] };
    await prefs.initLauncherPrefsFromServer();
    prefs.resetLauncherPrefsForTests();
    await prefs.initLauncherPrefsFromServer();
    prefs.writeLayoutPrefs({ hiddenProjects: ['x'] });
    prefs.resetLauncherPrefsForTests();
    env.failGet = true;
    await prefs.initLauncherPrefsFromServer();
    expect(prefs.readLayoutPrefs().hiddenProjects).toEqual(['x']);
  });
});
