/**
 * The Super panel's own browser (src/server/panel-browser.ts, task super-sag-panel W3): the typed
 * address rule (G2), the input check (C5, G6), the CDP mapping, the idle close (C17), the lazy
 * CDP door (C3, G4) and the route's op dispatcher. Chrome, its port and its mirror are stand-ins.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  KILL_GRACE_MS, OPENED_MS, PANEL_IDLE_MS, SUPER_BUSY_MS, cdpOf, checkInput, closePanelBrowser, handleLazyHit, idleDue, mintPanelToken,
  PANEL_CAPTURE_QUALITY, openPanelBrowser, panelBrowserOp, panelChromeArgv, panelHref, panelScale, panelState, resetPanelForTests,
  noteSuperBrowserCall, noteSuperTurnEnd, openAgentTab, panelAttachWanted, panelFrameAck, setPanelDepsForTests, startPanelEndpoint, subscribePanel, watchPanel,
} from '../../src/server/panel-browser.js';

const ROOT = '/tmp/dc-panel-browser-test-root';

afterEach(() => {
  resetPanelForTests();
  setPanelDepsForTests(null);
});

describe('panelHref (G2)', () => {
  const owned = new Set([4949]);
  it.each([
    ['localhost:5173', 'http://localhost:5173/'],
    ['example.com', 'https://example.com/'],
    ['http://example.com', 'http://example.com/'],
    ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:3000/'],
  ])('opens %s as %s', (raw, href) => {
    expect(panelHref(raw, owned)).toEqual({ ok: true, href });
  });
  it.each([
    'javascript:alert(1)', 'file:///etc/passwd', 'about:blank', 'chrome://settings', 'data:text/html,x',
    'http://127.1', 'http://0.0.0.0', 'http://foo.localhost', 'http://[::ffff:127.0.0.1]',
    'localhost:4949', 'http://localhost:4949', 'foo.html', '', '   ', 'a b.com',
  ])('refuses %s', (raw) => {
    expect(panelHref(raw, owned).ok).toBe(false);
  });
  it('refuses a non-string', () => {
    expect(panelHref(42, owned).ok).toBe(false);
  });
});

describe('checkInput (C5)', () => {
  const click = { t: 'mouse', kind: 'down', x: 10, y: 20, button: 'left', clicks: 1, mods: 0 };
  it('passes a good batch through', () => {
    const r = checkInput([click, { t: 'key', kind: 'down', key: 'a', code: 'KeyA', mods: 8 }, { t: 'text', text: 'hi' }, { t: 'wheel', x: 1, y: 2, dx: 0, dy: 120, mods: 0 }]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.events).toHaveLength(4);
  });
  it('refuses an empty batch and one over 64 events', () => {
    expect(checkInput([])).toEqual({ ok: false, op: 'input', field: 'events' });
    expect(checkInput(Array.from({ length: 65 }, () => click))).toEqual({ ok: false, op: 'input', field: 'events' });
    expect(checkInput(Array.from({ length: 64 }, () => click)).ok).toBe(true);
  });
  it('names the op and field, never the value', () => {
    expect(checkInput([{ ...click, mods: 16 }])).toEqual({ ok: false, op: 'mouse', field: 'mods' });
    expect(checkInput([{ ...click, x: Number.NaN }])).toEqual({ ok: false, op: 'mouse', field: 'x' });
    expect(checkInput([{ t: 'key', kind: 'down', key: 'x'.repeat(33), code: 'KeyA', mods: 0 }])).toEqual({ ok: false, op: 'key', field: 'key' });
    expect(checkInput([{ t: 'wheel', x: 1, y: 2, dx: 0, dy: 20000, mods: 0 }])).toEqual({ ok: false, op: 'wheel', field: 'dx' });
    expect(checkInput([{ t: 'eval', code: 'x' }])).toEqual({ ok: false, op: 'input', field: 't' });
  });
});

describe('cdpOf', () => {
  it('maps a click to a pressed mouse event clamped to the viewport', () => {
    expect(cdpOf({ t: 'mouse', kind: 'down', x: 900, y: -5, button: 'left', clicks: 1, mods: 0 }, { width: 800, height: 600 }))
      .toEqual({ method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 800, y: 0, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 } });
  });
  it('a printable key carries its text; a modified one does not', () => {
    const a = cdpOf({ t: 'key', kind: 'down', key: 'a', code: 'KeyA', mods: 0 }, null);
    expect(a.params).toMatchObject({ type: 'keyDown', text: 'a', windowsVirtualKeyCode: 65 });
    const cmdA = cdpOf({ t: 'key', kind: 'down', key: 'a', code: 'KeyA', mods: 4 }, null);
    expect(cmdA.params.type).toBe('rawKeyDown');
    expect(cmdA.params.text).toBeUndefined();
    expect(cdpOf({ t: 'key', kind: 'down', key: 'Enter', code: 'Enter', mods: 0 }, null).params).toMatchObject({ text: '\r', windowsVirtualKeyCode: 13 });
  });
  it('every character a layout produces is typed, whatever ⌥/⇧ made it (Turkish Q, Mac)', () => {
    // [key, code, mods]: ⌥=1, ⇧=8. The owner's "⌥Q does not give @, and . does not type".
    const cases: Array<[string, string, number]> = [
      ['@', 'KeyQ', 1], ['.', 'Slash', 0], [',', 'Backslash', 0], [':', 'Slash', 8], [';', 'Backslash', 8],
      ["'", 'Digit2', 8], ['"', 'Backquote', 0], ['{', 'Digit8', 9], ['}', 'Digit9', 9], ['[', 'Digit8', 1], [']', 'Digit9', 1],
      ['ğ', 'BracketLeft', 0], ['ş', 'Semicolon', 0], ['ı', 'KeyI', 0], ['İ', 'Quote', 8], ['%', 'Digit5', 8], ['€', 'KeyE', 3],
    ];
    for (const [key, code, mods] of cases) {
      const p = cdpOf({ t: 'key', kind: 'down', key, code, mods }, null).params;
      expect(p, key).toMatchObject({ type: 'keyDown', text: key, unmodifiedText: key });
    }
  });
  it('the key code is the physical key, never the character read as one (. was Delete, \' was ArrowRight)', () => {
    const vk = (key: string, code: string) => cdpOf({ t: 'key', kind: 'down', key, code, mods: 0 }, null).params.windowsVirtualKeyCode;
    expect(vk('.', 'Period')).toBe(190);
    expect(vk("'", 'Quote')).toBe(222);
    expect(vk('%', 'Digit5')).toBe(53);
    expect(vk('ç', 'Period')).toBe(190);
    expect(vk('ı', 'KeyI')).toBe(73);
    expect(vk('.', '')).toBeUndefined();
    expect(vk('5', 'Numpad5')).toBe(101);
    expect(vk('a', 'KeyQ')).toBe(65); // AZERTY: the letter typed is the key code
    expect(vk('x', 'constructor')).toBe(88);
    expect(vk('é', 'constructor')).toBeUndefined();
    expect(vk('Backspace', 'Backspace')).toBe(8);
  });
  it('⌘ and Ctrl alone stay shortcuts; ⌘A/Z carry their editing command, ⌘C/X none (no hidden clipboard)', () => {
    const down = (key: string, code: string, mods: number) => cdpOf({ t: 'key', kind: 'down', key, code, mods }, null).params;
    expect(down('a', 'KeyA', 2)).toMatchObject({ type: 'rawKeyDown' });
    expect(down('a', 'KeyA', 2).commands).toBeUndefined();
    expect(down('a', 'KeyA', 4)).toMatchObject({ type: 'rawKeyDown', commands: ['selectAll'] });
    expect(down('z', 'KeyZ', 4).commands).toEqual(['undo']);
    expect(down('z', 'KeyZ', 12).commands).toEqual(['redo']);
    expect(down('c', 'KeyC', 4).commands).toBeUndefined();
    expect(down('x', 'KeyX', 4).commands).toBeUndefined();
    expect(down('r', 'KeyR', 4).commands).toBeUndefined();
    expect(cdpOf({ t: 'key', kind: 'up', key: 'a', code: 'KeyA', mods: 4 }, null).params.commands).toBeUndefined();
  });
  it('a mouse event names the buttons held, so a drag across text selects it', () => {
    const m = (kind: 'down' | 'up' | 'move', button: 'left' | 'right' | 'middle' | 'none') => cdpOf({ t: 'mouse', kind, x: 10, y: 10, button, clicks: kind === 'move' ? 0 : 1, mods: 0 }, null).params;
    expect(m('down', 'left')).toMatchObject({ type: 'mousePressed', button: 'left', buttons: 1 });
    expect(m('move', 'left')).toMatchObject({ type: 'mouseMoved', button: 'left', buttons: 1 });
    expect(m('move', 'none')).toMatchObject({ type: 'mouseMoved', buttons: 0 });
    expect(m('up', 'left')).toMatchObject({ type: 'mouseReleased', buttons: 0 });
    expect(m('down', 'right')).toMatchObject({ buttons: 2 });
  });
  it('pasted text is inserted', () => {
    expect(cdpOf({ t: 'text', text: 'merhaba' }, null)).toEqual({ method: 'Input.insertText', params: { text: 'merhaba' } });
  });
});

describe('panelChromeArgv (G3)', () => {
  it('is headless on its own profile and never allows remote origins', () => {
    const argv = panelChromeArgv('/p', 9333, 'm'.repeat(32));
    expect(argv).toContain('--headless=new');
    expect(argv).toContain('--user-data-dir=/p');
    expect(argv).toContain('--remote-debugging-port=9333');
    expect(argv.some((a) => a.startsWith('--remote-allow-origins'))).toBe(false);
    // A 1x screen: no scale switch; a Retina one draws on a 2x surface.
    expect(argv.some((a) => a.startsWith('--force-device-scale-factor'))).toBe(false);
    expect(panelChromeArgv('/p', 9333, 'm'.repeat(32), 2)).toContain('--force-device-scale-factor=2');
  });
});

/** A started panel Chrome whose mirror attaches at once. */
function standIns(now: { t: number }) {
  const commands: Array<{ method: string; params: unknown }> = [];
  const killed: number[] = [];
  setPanelDepsForTests({
    chromePath: () => '/fake/chrome',
    profileDir: () => '/tmp/fake-profile',
    freePort: async () => 47123,
    spawnChrome: () => Object.assign(new EventEmitter(), { pid: 4242, unref: () => {} }) as never,
    killGroup: (pgid) => { killed.push(pgid); },
    now: () => now.t,
    createMirror: (() => ({
      attachNow: async () => true,
      command: async (method: string, params: unknown) => {
        commands.push({ method, params });
        // A slow press, as a real page's focus change is: a batch behind it must wait.
        if ((params as { type?: string } | null)?.type === 'mousePressed') await new Promise((r) => setTimeout(r, 20));
        return {};
      },
      shownPage: () => ({ url: 'https://example.com/', title: 'Example' }),
      setPaused: () => {},
      setFast: () => {}, setFluid: () => {}, setCapture: () => {}, tabs: () => [], shownTab: () => null, selectTab: () => false, newTab: async () => null, closeTab: async () => false,
      replay: () => {},
      dispose: () => {},
    })) as never,
  });
  return { commands, killed };
}

describe('start, idle close and state (C2, C7, C17)', () => {
  it('starts once for parallel callers, tells subscribers, and closes when idle', async () => {
    const now = { t: 1_000_000 };
    const { killed, commands } = standIns(now);
    const sent: Array<Record<string, unknown>> = [];
    subscribePanel(ROOT, (f) => sent.push(f));
    expect(sent[0]).toMatchObject({ source: 'panel', state: 'idle' });
    const [a, b] = await Promise.all([openPanelBrowser(ROOT), openPanelBrowser(ROOT)]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(panelState(ROOT)).toBe('live');
    expect(commands.some((c) => c.method === 'Browser.setDownloadBehavior')).toBe(true);
    expect(sent.at(-1)).toMatchObject({ state: 'live', title: 'Example', url: 'https://example.com/' });

    expect(idleDue(ROOT, now.t + PANEL_IDLE_MS - 1)).toBe(false);
    watchPanel(ROOT, true);
    expect(idleDue(ROOT, now.t + PANEL_IDLE_MS * 2)).toBe(false); // the tab is shown
    watchPanel(ROOT, false);
    expect(idleDue(ROOT, now.t + PANEL_IDLE_MS)).toBe(true);

    closePanelBrowser(ROOT, 'idle');
    expect(panelState(ROOT)).toBe('closed');
    // Chrome is asked to close itself (its cookie store is written); a kill only if it outlives the grace.
    expect(commands.some((c) => c.method === 'Browser.close')).toBe(true);
    expect(killed).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ state: 'closed' });
  });

  it('a Super restarted in place while the tab is shown: its new socket gets frames, the screencast never stays paused', async () => {
    const now = { t: 2_000_000 };
    standIns(now);
    let emit: ((f: Record<string, unknown>) => void) | null = null;
    const paused: boolean[] = [];
    setPanelDepsForTests({
      chromePath: () => '/fake/chrome', profileDir: () => '/tmp/fake-profile', freePort: async () => 47124,
      spawnChrome: () => Object.assign(new EventEmitter(), { pid: 4343, unref: () => {} }) as never,
      killGroup: () => {}, now: () => now.t,
      createMirror: ((o: { send: (f: Record<string, unknown>) => void }) => {
        emit = o.send;
        return {
          attachNow: async () => true, command: async () => ({}),
          shownPage: () => ({ url: 'https://example.com/', title: 'Example' }),
          setPaused: (on: boolean) => { paused.push(on); }, setFast: () => {}, setFluid: () => {}, setCapture: () => {}, tabs: () => [], shownTab: () => null, selectTab: () => false, newTab: async () => null, closeTab: async () => false, replay: () => {}, dispose: () => {},
        };
      }) as never,
    });
    const oldSent: Array<Record<string, unknown>> = [];
    const offOld = subscribePanel(ROOT, (f) => oldSent.push(f));
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    watchPanel(ROOT, true);
    // The respawn: the old socket goes first, the new one comes after (the worse order).
    offOld();
    expect(paused.at(-1)).toBe(true);
    const newSent: Array<Record<string, unknown>> = [];
    subscribePanel(ROOT, (f) => newSent.push(f));
    expect(paused.at(-1)).toBe(false);
    emit!({ subtype: 'browser_frame', source: 'panel', data: 'x' });
    expect(newSent.some((f) => f.subtype === 'browser_frame')).toBe(true);
    expect(idleDue(ROOT, now.t + PANEL_IDLE_MS * 2)).toBe(false);
    // The tab hidden: no frames, idle runs again.
    watchPanel(ROOT, false);
    const n = newSent.length;
    emit!({ subtype: 'browser_frame', source: 'panel', data: 'y' });
    expect(newSent.slice(n).some((f) => f.subtype === 'browser_frame')).toBe(false);
    expect(idleDue(ROOT, now.t + PANEL_IDLE_MS)).toBe(true);
  });

  it('reports no Chrome as a failed start with its reason', async () => {
    setPanelDepsForTests({ chromePath: () => null });
    expect(await openPanelBrowser(ROOT)).toEqual({ ok: false, reason: 'no_chrome' });
    expect(panelState(ROOT)).toBe('failed');
  });
});

describe('panelBrowserOp (C6)', () => {
  it('refuses a bad op or field naming it, never echoing the value', async () => {
    const r = await panelBrowserOp(ROOT, { op: 'input', events: [{ t: 'key', kind: 'down', key: 'SECRET-'.repeat(10), code: 'x', mods: 0 }] });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ ok: false, error: 'invalid_args', op: 'key', field: 'key' });
    expect(JSON.stringify(r.body)).not.toContain('SECRET');
    expect((await panelBrowserOp(ROOT, { op: 'rm' })).body).toMatchObject({ error: 'invalid_args', op: 'browser', field: 'op' });
    expect((await panelBrowserOp(ROOT, { op: 'nav', to: 'up' })).status).toBe(400);
  });
  it('a refused address is invalid_url and starts nothing', async () => {
    const spawn = vi.fn();
    setPanelDepsForTests({ spawnChrome: spawn as never });
    const r = await panelBrowserOp(ROOT, { op: 'navigate', url: 'file:///etc/passwd' });
    expect(r).toMatchObject({ status: 400, body: { ok: false, error: 'invalid_url' } });
    expect(spawn).not.toHaveBeenCalled();
  });
  it('open with no address starts Chrome (Reopen)', async () => {
    standIns({ t: 5 });
    const r = await panelBrowserOp(ROOT, { op: 'open' });
    expect(r).toMatchObject({ status: 200, body: { ok: true, state: 'live' } });
  });
  it('two input batches in flight reach Chrome in arrival order', async () => {
    const { commands } = standIns({ t: 5 });
    await openPanelBrowser(ROOT);
    commands.length = 0;
    const click = panelBrowserOp(ROOT, { op: 'input', events: [{ t: 'mouse', kind: 'down', x: 1, y: 1, button: 'left', clicks: 1, mods: 0 }, { t: 'mouse', kind: 'up', x: 1, y: 1, button: 'left', clicks: 1, mods: 0 }] });
    const keys = panelBrowserOp(ROOT, { op: 'input', events: [{ t: 'text', text: 'm' }] });
    await Promise.all([click, keys]);
    expect(commands.map((c) => (c.params as { type?: string }).type ?? c.method)).toEqual(['mousePressed', 'mouseReleased', 'Input.insertText']);
  });
  it('input while Chrome is not live is dropped, not queued', async () => {
    const r = await panelBrowserOp(ROOT, { op: 'input', events: [{ t: 'text', text: 'x' }] });
    expect(r).toMatchObject({ status: 200, body: { ok: false, state: 'idle' } });
  });
});

/** A request/response pair for the lazy door. */
function hit(url: string, host: string, method = 'GET') {
  const req = { method, url, headers: { host } } as unknown as IncomingMessage;
  const out = { status: 0 };
  const res = { writeHead: (s: number) => { out.status = s; return res; }, end: () => {}, headersSent: false } as unknown as ServerResponse;
  return { req, res, out };
}

describe('the lazy CDP door (C3, G4)', () => {
  it('answers 404 to a wrong token, a wrong Host, a wrong path and a retired token', async () => {
    const port = await startPanelEndpoint();
    expect(port).toBeTypeOf('number');
    const door = mintPanelToken(ROOT);
    expect(door).not.toBeNull();
    const token = door!.endpoint.split('/').pop()!;
    const host = `127.0.0.1:${port}`;

    const wrong = hit(`/${'0'.repeat(64)}/json/version`, host);
    await handleLazyHit(wrong.req, wrong.res, port!);
    expect(wrong.out.status).toBe(404);

    const badHost = hit(`/${token}/json/version`, `evil.test:${port}`);
    await handleLazyHit(badHost.req, badHost.res, port!);
    expect(badHost.out.status).toBe(404);

    const badPath = hit(`/${token}/json/list`, host);
    await handleLazyHit(badPath.req, badPath.res, port!);
    expect(badPath.out.status).toBe(404);

    const post = hit(`/${token}/json/version`, host, 'POST');
    await handleLazyHit(post.req, post.res, port!);
    expect(post.out.status).toBe(404);

    door!.retire();
    const retired = hit(`/${token}/json/version`, host);
    await handleLazyHit(retired.req, retired.res, port!);
    expect(retired.out.status).toBe(404);
  });

  it('a good token starts Chrome; no Chrome answers 503', async () => {
    setPanelDepsForTests({ chromePath: () => null });
    const port = await startPanelEndpoint();
    const door = mintPanelToken(ROOT)!;
    const token = door.endpoint.split('/').pop()!;
    const h = hit(`/${token}/json/version`, `127.0.0.1:${port}`);
    await handleLazyHit(h.req, h.res, port!);
    expect(h.out.status).toBe(503);
    expect(panelState(ROOT)).toBe('failed');
  });

  it('mints nothing before the endpoint runs', () => {
    expect(mintPanelToken(ROOT)).toBeNull();
  });
});


describe('the owner closing the Browser tab (owner 2026-11-27: a closed browser frees its RAM)', () => {
  function closeStandIns(now: { t: number }, opts: { mirror?: boolean } = {}) {
    const kills: Array<[number, string]> = [];
    const commands: string[] = [];
    const proc = Object.assign(new EventEmitter(), { pid: 5151, unref: () => {}, exitCode: null, signalCode: null });
    setPanelDepsForTests({
      chromePath: () => '/fake/chrome',
      profileDir: () => '/tmp/fake-profile',
      freePort: async () => 47125,
      spawnChrome: () => proc as never,
      killGroup: (pgid, signal) => { kills.push([pgid, signal]); },
      now: () => now.t,
      createMirror: (() => ({
        attachNow: async () => opts.mirror !== false,
        command: async (method: string) => { commands.push(method); return {}; },
        shownPage: () => ({ url: 'https://example.com/', title: 'Example' }),
        setPaused: () => {}, setFast: () => {}, setFluid: () => {}, setCapture: () => {}, tabs: () => [], shownTab: () => null, selectTab: () => false, newTab: async () => null, closeTab: async () => false, replay: () => {}, dispose: () => {},
      })) as never,
    });
    return { kills, commands, proc };
  }

  it('asks Chrome to close itself at once (only that writes a fresh login to the profile); SIGKILL only if it outlives the grace', async () => {
    const now = { t: 3_000_000 };
    const { kills, commands } = closeStandIns(now);
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    vi.useFakeTimers();
    try {
      const r = await panelBrowserOp(ROOT, { op: 'close' });
      expect(r.body).toEqual({ ok: true, state: 'closed' });
      expect(panelState(ROOT)).toBe('closed');
      expect(commands).toContain('Browser.close');
      expect(kills).toEqual([]);
      vi.advanceTimersByTime(KILL_GRACE_MS);
      expect(kills).toEqual([[5151, 'SIGKILL']]);
    } finally { vi.useRealTimers(); }
  });

  it('no kill at all when Chrome exits on its own close', async () => {
    const now = { t: 3_100_000 };
    const { kills, proc } = closeStandIns(now);
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    vi.useFakeTimers();
    try {
      await panelBrowserOp(ROOT, { op: 'close' });
      proc.emit('exit', 0, null);
      vi.advanceTimersByTime(KILL_GRACE_MS * 2);
      expect(kills).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it('a start that never attached (no CDP to ask through) is killed at once', async () => {
    const now = { t: 3_200_000 };
    const { kills } = closeStandIns(now, { mirror: false });
    expect((await openPanelBrowser(ROOT)).ok).toBe(false);
    expect(kills).toEqual([[5151, 'SIGKILL']]);
  });

  it('while the Super is using the browser the close waits until it has been quiet, never cutting its job', async () => {
    const now = { t: 4_000_000 };
    const { commands } = closeStandIns(now);
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    noteSuperBrowserCall(ROOT, 'browser_click');
    vi.useFakeTimers();
    try {
      const r = await panelBrowserOp(ROOT, { op: 'close' });
      expect(r.body).toEqual({ ok: true, state: 'live', closing: 'after_super' });
      expect(commands).not.toContain('Browser.close');
      now.t += SUPER_BUSY_MS - 1000;
      noteSuperBrowserCall(ROOT, 'browser_type');
      vi.advanceTimersByTime(10_000);
      expect(panelState(ROOT)).toBe('live');
      // Its turn still runs (a long step with no browser call): still open, past SUPER_BUSY_MS.
      now.t += SUPER_BUSY_MS * 3;
      vi.advanceTimersByTime(10_000);
      expect(panelState(ROOT)).toBe('live');
      // The turn ends: it closes.
      noteSuperTurnEnd(ROOT);
      vi.advanceTimersByTime(5000);
      expect(panelState(ROOT)).toBe('closed');
      expect(commands).toContain('Browser.close');
    } finally { vi.useRealTimers(); }
  });

  it('a turn that never reports its end holds the close at most PANEL_IDLE_MS after its last call', async () => {
    const now = { t: 4_500_000 };
    closeStandIns(now);
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    noteSuperBrowserCall(ROOT, 'browser_click');
    vi.useFakeTimers();
    try {
      await panelBrowserOp(ROOT, { op: 'close' });
      now.t += PANEL_IDLE_MS;
      vi.advanceTimersByTime(5000);
      expect(panelState(ROOT)).toBe('closed');
    } finally { vi.useRealTimers(); }
  });

  it('the owner showing the tab again cancels a close still waiting for the Super', async () => {
    const now = { t: 5_000_000 };
    closeStandIns(now);
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    noteSuperBrowserCall(ROOT, 'browser_navigate');
    vi.useFakeTimers();
    try {
      await panelBrowserOp(ROOT, { op: 'close' });
      await panelBrowserOp(ROOT, { op: 'watch', on: true });
      noteSuperTurnEnd(ROOT);
      now.t += SUPER_BUSY_MS * 3;
      vi.advanceTimersByTime(30_000);
      expect(panelState(ROOT)).toBe('live');
    } finally { vi.useRealTimers(); }
  });

  it('a close with no Chrome running is a no-op answer', async () => {
    const r = await panelBrowserOp(ROOT, { op: 'close' });
    expect(r.body).toMatchObject({ ok: true });
  });
});

/** A panel Chrome whose mirror keeps tabs, as the real one does (follow: owner). */
function tabStandIns(now: { t: number }) {
  const pace: Array<{ paused?: boolean; fast?: boolean; fluid?: boolean; acked?: boolean }> = [];
  const captures: unknown[] = [];
  const spawned: string[][] = [];
  const commands: Array<{ method: string; params: unknown }> = [];
  const killed: number[] = [];
  let tabs = [{ id: 'T1', url: 'about:blank', title: '' }];
  let shown: string | null = 'T1';
  let seq = 1;
  let onTabs: (() => void) | undefined;
  const mirror = {
    attachNow: async () => true,
    command: async (method: string, params: unknown) => {
      commands.push({ method, params });
      if (method === 'Page.navigate') tabs = tabs.map((t) => (t.id === shown ? { ...t, url: (params as { url: string }).url } : t));
      return {};
    },
    shownPage: () => { const t = tabs.find((x) => x.id === shown); return t ? { url: t.url, title: t.title } : null; },
    setPaused: (on: boolean) => { pace.push({ paused: on }); },
    setFast: (on: boolean) => { pace.push({ fast: on }); },
    setFluid: (on: boolean) => { pace.push({ fluid: on }); },
    setCapture: (c: unknown) => { captures.push(c); },
    frameAck: () => { pace.push({ acked: true }); },
    tabs: () => tabs,
    shownTab: () => shown,
    selectTab: (id: string) => { if (!tabs.some((t) => t.id === id)) return false; shown = id; onTabs?.(); return true; },
    newTab: async (url: string) => { seq += 1; const id = `T${seq}`; tabs = [...tabs, { id, url, title: '' }]; shown = id; onTabs?.(); return id; },
    closeTab: async (id: string) => { tabs = tabs.filter((t) => t.id !== id); if (shown === id) shown = tabs[0]?.id ?? null; onTabs?.(); return true; },
    replay: () => {}, dispose: () => {},
  };
  setPanelDepsForTests({
    chromePath: () => '/fake/chrome', profileDir: () => '/tmp/fake-profile', freePort: async () => 47130,
    spawnChrome: ((_c: string, argv: string[]) => { spawned.push(argv); return Object.assign(new EventEmitter(), { pid: 6161, unref: () => {} }); }) as never,
    killGroup: (pgid) => { killed.push(pgid); }, now: () => now.t,
    createMirror: ((o: { follow?: string; onTabs?: () => void }) => { expect(o.follow).toBe('owner'); onTabs = o.onTabs; return mirror; }) as never,
  });
  return { pace, captures, spawned, commands, killed, tabsNow: () => tabs, shownNow: () => shown };
}

describe('a sharp picture on a Retina pane (owner 2026-11-30: "çok pixel pixel")', () => {
  it('panelScale keeps 1 to 2 in halves; anything else is 1', () => {
    expect(panelScale(2)).toBe(2);
    expect(panelScale(3)).toBe(2);
    expect(panelScale(1.25)).toBe(1.5);
    expect(panelScale(0.5)).toBe(1);
    expect(panelScale('2')).toBe(1);
    expect(panelScale(Number.NaN)).toBe(1);
    expect(panelScale(undefined)).toBe(1);
  });

  it('Chrome starts on a 2x surface unless the window said it is 1x', async () => {
    const now = { t: 6_700_000 };
    const { spawned } = tabStandIns(now);
    subscribePanel(ROOT, () => {});
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    expect(spawned.at(-1)).toContain('--force-device-scale-factor=2');
    resetPanelForTests();
    const again = tabStandIns(now);
    await panelBrowserOp(ROOT, { op: 'viewport', width: 560, height: 700, scale: 1 });
    subscribePanel(ROOT, () => {});
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    expect(again.spawned.at(-1)?.some((a) => a.startsWith('--force-device-scale-factor'))).toBe(false);
  });

  it('the page is drawn at the window\'s pixel ratio and captured at the pane\'s device size', async () => {
    const now = { t: 6_800_000 };
    const { captures, commands } = tabStandIns(now);
    subscribePanel(ROOT, () => {});
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    expect((await panelBrowserOp(ROOT, { op: 'viewport', width: 560, height: 700, scale: 2 })).body).toMatchObject({ ok: true });
    const metrics = commands.filter((c) => c.method === 'Emulation.setDeviceMetricsOverride').at(-1);
    expect(metrics?.params).toEqual({ width: 560, height: 700, deviceScaleFactor: 2, mobile: false });
    expect(captures.at(-1)).toEqual({ width: 1120, height: 1400, quality: PANEL_CAPTURE_QUALITY, moving: { width: 560, height: 700 } });
    // An older window that sends no ratio: 1x, captured at the pane's size.
    await panelBrowserOp(ROOT, { op: 'viewport', width: 560, height: 700 });
    expect(commands.filter((c) => c.method === 'Emulation.setDeviceMetricsOverride').at(-1)?.params).toMatchObject({ deviceScaleFactor: 1 });
    expect(captures.at(-1)).toEqual({ width: 560, height: 700, quality: PANEL_CAPTURE_QUALITY });
  });
});

describe('tabs, fluid mode and agent-opened addresses (owner 2026-11-27)', () => {
  it('the window\'s frame ack reaches the panel\'s mirror; a project with no panel browser ignores it', async () => {
    const now = { t: 6_900_000 };
    const { pace } = tabStandIns(now);
    panelFrameAck('/tmp/no-such-panel-project');
    subscribePanel(ROOT, () => {});
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    panelFrameAck(ROOT);
    expect(pace.filter((p) => 'acked' in p)).toHaveLength(1);
  });

  it('fluid is the owner\'s switch and runs only while the tab is watched; nothing is painted unwatched', async () => {
    const now = { t: 7_000_000 };
    const { pace } = tabStandIns(now);
    subscribePanel(ROOT, () => {});
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    expect((await panelBrowserOp(ROOT, { op: 'fluid', on: true })).body).toMatchObject({ ok: true });
    // Not watched: paused, and fluid stays off at the mirror even though he chose it.
    expect(pace.filter((p) => 'fluid' in p).at(-1)).toEqual({ fluid: false });
    expect(pace.filter((p) => 'paused' in p).at(-1)).toEqual({ paused: true });
    watchPanel(ROOT, true);
    expect(pace.filter((p) => 'fluid' in p).at(-1)).toEqual({ fluid: true });
    expect(pace.filter((p) => 'paused' in p).at(-1)).toEqual({ paused: false });
    watchPanel(ROOT, false);
    expect(pace.filter((p) => 'fluid' in p).at(-1)).toEqual({ fluid: false });
    expect(pace.filter((p) => 'paused' in p).at(-1)).toEqual({ paused: true });
    expect((await panelBrowserOp(ROOT, { op: 'fluid', on: 'yes' })).status).toBe(400);
  });

  it('the state names every tab, the shown one and the fluid choice', async () => {
    const now = { t: 7_100_000 };
    tabStandIns(now);
    const sent: Array<Record<string, unknown>> = [];
    subscribePanel(ROOT, (f) => sent.push(f));
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    await panelBrowserOp(ROOT, { op: 'tab', do: 'new', url: 'example.com' });
    expect(sent.at(-1)).toMatchObject({ tabs: [{ id: 'T1' }, { id: 'T2', url: 'https://example.com/' }], tab: 'T2', fluid: false });
    await panelBrowserOp(ROOT, { op: 'tab', do: 'select', id: 'T1' });
    expect(sent.at(-1)).toMatchObject({ tab: 'T1' });
  });

  it('closing a tab closes its page; the last tab closes the browser itself', async () => {
    const now = { t: 7_200_000 };
    const { commands, tabsNow } = tabStandIns(now);
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    await panelBrowserOp(ROOT, { op: 'tab', do: 'new' });
    expect(tabsNow()).toHaveLength(2);
    expect((await panelBrowserOp(ROOT, { op: 'tab', do: 'close', id: 'T2' })).body).toMatchObject({ ok: true, state: 'live' });
    expect(tabsNow().map((t) => t.id)).toEqual(['T1']);
    const last = await panelBrowserOp(ROOT, { op: 'tab', do: 'close', id: 'T1' });
    expect(last.body).toMatchObject({ ok: true, state: 'closed' });
    expect(commands.some((c) => c.method === 'Browser.close')).toBe(true);
  });

  it('refuses a bad tab op, a bad id and a refused address, naming the field', async () => {
    const now = { t: 7_300_000 };
    tabStandIns(now);
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    expect((await panelBrowserOp(ROOT, { op: 'tab', do: 'nuke' })).body).toMatchObject({ error: 'invalid_args', field: 'do' });
    expect((await panelBrowserOp(ROOT, { op: 'tab', do: 'select', id: '../x' })).body).toMatchObject({ error: 'invalid_args', field: 'id' });
    expect((await panelBrowserOp(ROOT, { op: 'tab', do: 'new', url: 'javascript:alert(1)' })).body).toMatchObject({ error: 'invalid_url' });
    expect((await panelBrowserOp(ROOT, { op: 'tab', do: 'select', id: 'T9' })).body).toMatchObject({ ok: false, reason: 'unknown_tab' });
  });

  it('an agent\'s address reuses the first blank tab, then opens new tabs, and shows a twin instead of opening it again', async () => {
    const now = { t: 7_400_000 };
    const { tabsNow, shownNow } = tabStandIns(now);
    const sent: Array<Record<string, unknown>> = [];
    subscribePanel(ROOT, (f) => sent.push(f));
    expect(await openAgentTab(ROOT, 'https://funnel.example.com/a')).toEqual({ ok: true });
    expect(tabsNow()).toEqual([{ id: 'T1', url: 'https://funnel.example.com/a', title: '' }]);
    expect(sent.at(-1)).toMatchObject({ opened: { show: true } });
    expect(await openAgentTab(ROOT, 'http://localhost:5173', { show: false })).toEqual({ ok: true });
    expect(tabsNow()).toHaveLength(2);
    expect(sent.at(-1)).toMatchObject({ opened: { show: false } });
    expect(await openAgentTab(ROOT, 'https://funnel.example.com/a#top')).toEqual({ ok: true });
    expect(tabsNow()).toHaveLength(2);
    expect(shownNow()).toBe('T1');
    expect((await openAgentTab(ROOT, 'file:///etc/passwd')).ok).toBe(false);
  });

  it('an agent\'s `opened` is an event: a window subscribing later never acts on it, and a close clears it', async () => {
    const now = { t: 7_500_000 };
    tabStandIns(now);
    expect(await openAgentTab(ROOT, 'https://funnel.example.com/a')).toEqual({ ok: true });
    const fresh: Array<Record<string, unknown>> = [];
    subscribePanel(ROOT, (f) => fresh.push(f));
    expect(fresh.at(-1)).toMatchObject({ opened: { show: true } });
    now.t += OPENED_MS;
    const late: Array<Record<string, unknown>> = [];
    subscribePanel(ROOT, (f) => late.push(f));
    expect(late.at(-1)).toBeDefined();
    expect(late.at(-1)).not.toHaveProperty('opened');
    expect(await openAgentTab(ROOT, 'https://funnel.example.com/b')).toEqual({ ok: true });
    closePanelBrowser(ROOT, 'test');
    const afterClose: Array<Record<string, unknown>> = [];
    subscribePanel(ROOT, (f) => afterClose.push(f));
    expect(afterClose.at(-1)).not.toHaveProperty('opened');
  });

  it('two agent addresses at once each get their own tab', async () => {
    const now = { t: 7_600_000 };
    const { tabsNow } = tabStandIns(now);
    const [a, b] = await Promise.all([openAgentTab(ROOT, 'https://a.example.com/'), openAgentTab(ROOT, 'https://b.example.com/')]);
    expect([a, b]).toEqual([{ ok: true }, { ok: true }]);
    expect(tabsNow().map((t) => t.url)).toEqual(['https://a.example.com/', 'https://b.example.com/']);
  });

  it('an agent\'s address cancels the owner\'s close still waiting for the Super', async () => {
    const now = { t: 7_700_000 };
    tabStandIns(now);
    expect((await openPanelBrowser(ROOT)).ok).toBe(true);
    noteSuperBrowserCall(ROOT, 'browser_navigate');
    vi.useFakeTimers();
    try {
      await panelBrowserOp(ROOT, { op: 'close' });
      expect(await openAgentTab(ROOT, 'https://funnel.example.com/a')).toEqual({ ok: true });
      noteSuperTurnEnd(ROOT);
      now.t += SUPER_BUSY_MS * 3;
      vi.advanceTimersByTime(30_000);
      expect(panelState(ROOT)).toBe('live');
    } finally { vi.useRealTimers(); }
  });

  it('an agent\'s address with no Chrome on this Mac is refused, so the caller opens a card instead', async () => {
    setPanelDepsForTests({ chromePath: () => null });
    expect(await openAgentTab(ROOT, 'https://example.com/')).toEqual({ ok: false, reason: 'no_chrome' });
  });
});

describe('panelAttachWanted (owner 2026-11-28: the main Super always drives the panel browser)', () => {
  it('needs no panel profile opened first; a server the owner pointed elsewhere still keeps him out', async () => {
    const { mkdtempSync, writeFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const home = mkdtempSync(join(tmpdir(), 'dc-panel-home-'));
    const project = mkdtempSync(join(tmpdir(), 'dc-panel-proj-'));
    const was = process.env.HOME;
    process.env.HOME = home;
    try {
      // No Super profile exists and none is made by asking.
      expect(panelAttachWanted(project)).toBe(true);
      expect(existsSync(join(home, '.dreamcontext', 'browsers'))).toBe(false);
      writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest', '--extension'] } } }));
      expect(panelAttachWanted(project)).toBe(false);
    } finally {
      process.env.HOME = was;
    }
  });
});
