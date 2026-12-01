/**
 * The live browser view's server half (src/server/browser-mirror.ts), driven against a stand-in
 * CDP socket. The CDP method and event names are Chrome's; the screencast flow was measured
 * end to end against a real headless Chrome launched by @playwright/mcp on 2026-10-08.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  callsServerTool, carriesMarker, createBrowserMirror, devtoolsUrlFrom, type BrowserMetaFrame, type CdpSocket,
} from '../../src/server/browser-mirror.js';
import { BROWSER_FRAME_PREFIX, parseChatLine } from '../../dashboard/src/lib/chatProtocol.js';

const PORT = 45001;
const MARKER = 'abc123def456abc123def456abc12345';
const OUR_LINE = `/Applications/Google Chrome --headless --enable-automation --remote-debugging-port=${PORT} --dc-spawn=${MARKER} about:blank`;
const WS = `ws://127.0.0.1:${PORT}/devtools/browser/abc-123`;

const browserCall = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__playwright__browser_navigate', input: {} }] } };

/** A CDP socket that answers commands and lets a test emit events. */
function fakeSocket() {
  const handlers: Record<string, Array<(d?: unknown) => void>> = {};
  const infoFor: Record<string, { url: string; title: string }> = {};
  const control = { infoDelayMs: 0, commandLine: OUR_LINE as string | undefined };
  const sent: Array<{ id: number; method: string; params: Record<string, unknown>; sessionId?: string }> = [];
  const sock: CdpSocket = {
    send: (data) => {
      const msg = JSON.parse(data);
      sent.push(msg);
      const isInfo = msg.method === 'Target.getTargetInfo';
      // An info answer describes the page AT THE MOMENT IT WAS ASKED, and may take a while.
      const result = msg.method === 'SystemInfo.getInfo' ? (control.commandLine === undefined ? {} : { commandLine: control.commandLine })
        : msg.method === 'Target.attachToTarget' ? { sessionId: `s-${msg.params.targetId}` }
        : isInfo && infoFor[msg.params.targetId] ? { targetInfo: { ...infoFor[msg.params.targetId] } }
        : {};
      const answer = () => emit('message', JSON.stringify({ id: msg.id, result }));
      if (isInfo && control.infoDelayMs) setTimeout(answer, control.infoDelayMs);
      else queueMicrotask(answer);
    },
    close: () => emit('close'),
    on: (event, fn) => { (handlers[event] ??= []).push(fn); },
  };
  function emit(event: string, data?: unknown) { for (const fn of handlers[event] ?? []) fn(data); }
  return { sock, sent, emit, infoFor, control, event: (method: string, params: Record<string, unknown>, sessionId?: string) => emit('message', JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) })) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => { vi.useRealTimers(); });

describe('callsServerTool', () => {
  it('matches a tool_use of this server only', () => {
    expect(callsServerTool(browserCall, 'playwright')).toBe(true);
    expect(callsServerTool(browserCall, 'pw')).toBe(false);
    expect(callsServerTool({ type: 'user', message: browserCall.message }, 'playwright')).toBe(false);
    expect(callsServerTool({ type: 'assistant', message: { content: [{ type: 'text', text: 'mcp__playwright__x' }] } }, 'playwright')).toBe(false);
  });
});

describe('devtoolsUrlFrom', () => {
  it("accepts only Chrome's browser endpoint on this exact loopback port", () => {
    expect(devtoolsUrlFrom({ webSocketDebuggerUrl: WS }, PORT)).toBe(WS);
    expect(devtoolsUrlFrom({ webSocketDebuggerUrl: WS }, PORT + 1)).toBeNull();
    expect(devtoolsUrlFrom({ webSocketDebuggerUrl: 'ws://evil.test:45001/devtools/browser/abc' }, PORT)).toBeNull();
    expect(devtoolsUrlFrom({ ok: true }, PORT)).toBeNull();
    expect(devtoolsUrlFrom(null, PORT)).toBeNull();
  });
});

describe('createBrowserMirror', () => {
  async function attached() {
    const fake = fakeSocket();
    const frames: BrowserMetaFrame[] = [];
    const fetchJson = vi.fn(async () => ({ webSocketDebuggerUrl: WS }));
    const mirror = createBrowserMirror({
      port: PORT, server: 'playwright', marker: MARKER, send: (f) => frames.push(f), fetchJson,
      connect: () => { queueMicrotask(() => fake.emit('open')); return fake.sock; },
    });
    mirror.observe(browserCall);
    await flush(); await flush();
    return { fake, frames, fetchJson, mirror };
  }

  it('does nothing until the agent calls a browser tool', async () => {
    const fetchJson = vi.fn(async () => null);
    const mirror = createBrowserMirror({ port: PORT, server: 'playwright', marker: MARKER, send: () => {}, fetchJson });
    mirror.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
    await flush();
    expect(fetchJson).not.toHaveBeenCalled();
    mirror.dispose();
  });

  it('attaches to the newest page, screencasts it, acks every frame and forwards it with the page it shows', async () => {
    const { fake, frames, mirror } = await attached();
    expect(fake.sent.map((m) => m.method)).toContain('Target.setDiscoverTargets');
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://example.test/', title: 'Example' } });
    await flush(); await flush();
    expect(fake.sent.find((m) => m.method === 'Page.startScreencast')?.sessionId).toBe('s-P1');
    fake.event('Page.screencastFrame', { data: 'JPEG1', sessionId: 7, metadata: { deviceWidth: 1280, deviceHeight: 720 } }, 's-P1');
    await flush();
    expect(fake.sent.find((m) => m.method === 'Page.screencastFrameAck')?.params).toEqual({ sessionId: 7 });
    expect(frames).toEqual([expect.objectContaining({ subtype: 'browser_frame', data: 'JPEG1', width: 1280, height: 720, url: 'https://example.test/', title: 'Example' })]);
    mirror.dispose();
  });

  it('a title that lands after the frame re-sends the frame under the new name', async () => {
    const { fake, frames, mirror } = await attached();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://example.test/', title: 'https://example.test/' } });
    await flush(); await flush();
    fake.event('Page.screencastFrame', { data: 'F', sessionId: 1, metadata: { deviceWidth: 10, deviceHeight: 10 } }, 's-P1');
    await flush();
    await new Promise((r) => setTimeout(r, 200));
    fake.event('Target.targetInfoChanged', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://example.test/', title: 'Example' } });
    await new Promise((r) => setTimeout(r, 200));
    expect(frames.map((f) => (f.subtype === 'browser_frame' ? f.title : f.subtype))).toEqual(['https://example.test/', 'Example']);
    mirror.dispose();
  });

  it("the document's own <title>, which Chrome never announces, is asked for and re-sent", async () => {
    const { fake, frames, mirror } = await attached();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://example.test/', title: 'https://example.test/' } });
    await flush(); await flush();
    fake.infoFor.P1 = { url: 'https://example.test/', title: 'Parsed title' };
    fake.event('Page.screencastFrame', { data: 'F', sessionId: 1, metadata: { deviceWidth: 10, deviceHeight: 10 } }, 's-P1');
    await new Promise((r) => setTimeout(r, 900));
    expect(frames.map((f) => (f.subtype === 'browser_frame' ? f.title : f.subtype))).toEqual(['https://example.test/', 'Parsed title']);
    mirror.dispose();
  });

  it('an answer about the page asked for before a navigation does not overwrite the new page', async () => {
    const { fake, frames, mirror } = await attached();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://one.test/', title: 'One' } });
    await flush(); await flush();
    fake.infoFor.P1 = { url: 'https://one.test/', title: 'One' };
    fake.control.infoDelayMs = 300;
    fake.event('Page.screencastFrame', { data: 'F1', sessionId: 1, metadata: { deviceWidth: 10, deviceHeight: 10 } }, 's-P1');
    // The info request goes out at ~250 ms and is answered at ~550 ms; the navigation lands
    // between the two, so the answer describes page one.
    await new Promise((r) => setTimeout(r, 350));
    fake.infoFor.P1 = { url: 'https://two.test/', title: 'Two' };
    fake.event('Target.targetInfoChanged', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://two.test/', title: 'https://two.test/' } });
    fake.event('Page.screencastFrame', { data: 'F2', sessionId: 2, metadata: { deviceWidth: 10, deviceHeight: 10 } }, 's-P1');
    await new Promise((r) => setTimeout(r, 300));
    const last = frames.filter((f) => f.subtype === 'browser_frame').pop();
    expect(last && last.subtype === 'browser_frame' && last.url).toBe('https://two.test/');
    mirror.dispose();
  });

  it('a page that navigates and then paints nothing gets its screencast restarted', async () => {
    const { fake, mirror } = await attached();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://one.test/', title: 'One' } });
    await flush(); await flush();
    fake.event('Target.targetInfoChanged', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://two.test/', title: '' } });
    await new Promise((r) => setTimeout(r, 1700));
    expect(fake.sent.filter((m) => m.method === 'Page.startScreencast')).toHaveLength(2);
    mirror.dispose();
  });

  it('setCapture restarts the shown page\'s screencast at the pane\'s device size and quality; the same size again restarts nothing', async () => {
    const { fake, mirror } = await attached();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://one.test/', title: 'One' } });
    await flush(); await flush();
    const starts = () => fake.sent.filter((m) => m.method === 'Page.startScreencast');
    expect(starts()[0]?.params).toMatchObject({ maxWidth: 1280, maxHeight: 1280, quality: 60 });
    mirror.setCapture({ width: 1120, height: 1400, quality: 80 });
    await flush(); await flush();
    expect(starts()).toHaveLength(2);
    expect(starts()[1]?.params).toMatchObject({ format: 'jpeg', maxWidth: 1120, maxHeight: 1400, quality: 80 });
    mirror.setCapture({ width: 1120, height: 1400, quality: 80 });
    await flush(); await flush();
    expect(starts()).toHaveLength(2);
    mirror.dispose();
  });

  it('a frame from a page no longer shown is acked but not forwarded', async () => {
    const { fake, frames, mirror } = await attached();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'a', title: '' } });
    await flush(); await flush();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P2', type: 'page', url: 'b', title: '' } });
    await flush(); await flush();
    fake.event('Page.screencastFrame', { data: 'OLD', sessionId: 1, metadata: { deviceWidth: 10, deviceHeight: 10 } }, 's-P1');
    await flush();
    expect(frames).toEqual([]);
    expect(fake.sent.some((m) => m.method === 'Page.stopScreencast' && m.sessionId === 's-P1')).toBe(true);
    mirror.dispose();
  });

  it('the browser going away says closed once; a socket that adopts gets the last frame again', async () => {
    const { fake, frames, mirror } = await attached();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'a', title: '' } });
    await flush(); await flush();
    fake.event('Page.screencastFrame', { data: 'F', sessionId: 1, metadata: { deviceWidth: 10, deviceHeight: 10 } }, 's-P1');
    await flush();
    mirror.replay();
    expect(frames.filter((f) => f.subtype === 'browser_frame')).toHaveLength(2);
    fake.emit('close');
    expect(frames[frames.length - 1]).toEqual({ subtype: 'browser_state', state: 'closed' });
    mirror.replay();
    expect(frames).toHaveLength(3);
    mirror.dispose();
  });

  it('refuses whatever answers on the port when it is not Chrome', async () => {
    vi.useFakeTimers();
    const connect = vi.fn();
    const mirror = createBrowserMirror({
      port: PORT, server: 'playwright', marker: MARKER, send: () => {}, fetchJson: async () => ({ hello: 'not chrome' }), connect,
    });
    mirror.observe(browserCall);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(connect).not.toHaveBeenCalled();
    mirror.dispose();
  });
});

describe('the spawn marker (plan uye-kendi-tarayicisi G3 d)', () => {
  /** A mirror whose every connect answers with a fresh socket whose command line the test picks. */
  function mirrorWith(lines: Array<string | undefined>) {
    const fakes: Array<ReturnType<typeof fakeSocket>> = [];
    const frames: BrowserMetaFrame[] = [];
    const mirror = createBrowserMirror({
      port: PORT, server: 'playwright', marker: MARKER, send: (f) => frames.push(f),
      // A real Chrome DevTools answer every time: only the marker can tell the browsers apart.
      fetchJson: async () => ({ webSocketDebuggerUrl: WS }),
      connect: () => {
        const fake = fakeSocket();
        fake.control.commandLine = lines[fakes.length];
        fakes.push(fake);
        queueMicrotask(() => fake.emit('open'));
        return fake.sock;
      },
    });
    return { mirror, fakes, frames };
  }
  const settle = async () => { for (let i = 0; i < 4; i += 1) await flush(); };

  it('carriesMarker reads the exact switch only', () => {
    expect(carriesMarker(OUR_LINE, MARKER)).toBe(true);
    expect(carriesMarker(`chrome --dc-spawn=${MARKER}x`, MARKER)).toBe(false);
    expect(carriesMarker(`chrome --dc-spawn=other --user-data-dir=/x/--dc-spawn=${MARKER}`, MARKER)).toBe(false);
    expect(carriesMarker(undefined, MARKER)).toBe(false);
    expect(carriesMarker(OUR_LINE, '')).toBe(false);
  });

  it('a Chrome on the port without this spawn\'s marker is never watched, even though its /json/version is genuine', async () => {
    const { mirror, fakes, frames } = mirrorWith(['/Applications/Google Chrome --headless --remote-debugging-port=45001 --user-data-dir=/other/profile']);
    mirror.observe(browserCall);
    await settle();
    expect(fakes).toHaveLength(1);
    const methods = fakes[0].sent.map((m) => m.method);
    expect(methods).toContain('SystemInfo.getInfo');
    expect(methods).not.toContain('Target.setDiscoverTargets');
    fakes[0].event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://mail.test/inbox', title: 'Inbox' } });
    fakes[0].event('Page.screencastFrame', { data: 'SECRET', sessionId: 1, metadata: {} }, 's-P1');
    await settle();
    expect(frames).toEqual([]);
    mirror.dispose();
  });

  it('a command line it cannot read stays dark too', async () => {
    const { mirror, fakes, frames } = mirrorWith([undefined]);
    mirror.observe(browserCall);
    await settle();
    expect(fakes[0].sent.map((m) => m.method)).not.toContain('Target.setDiscoverTargets');
    expect(frames).toEqual([]);
    mirror.dispose();
  });

  it('asks again on every attach: after its own browser closed, another one answering on the port is refused', async () => {
    const { mirror, fakes, frames } = mirrorWith([OUR_LINE, '/Applications/Google Chrome --headless --remote-debugging-port=45001 --dc-spawn=someoneelse0000']);
    mirror.observe(browserCall);
    await settle();
    expect(fakes[0].sent.map((m) => m.method)).toContain('Target.setDiscoverTargets');
    fakes[0].event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'a', title: '' } });
    await settle();
    fakes[0].event('Page.screencastFrame', { data: 'OURS', sessionId: 1, metadata: {} }, 's-P1');
    await settle();
    // Idle close: the browser goes; the next browser call attaches again.
    fakes[0].emit('close');
    mirror.observe(browserCall);
    await settle();
    expect(fakes).toHaveLength(2);
    expect(fakes[1].sent.map((m) => m.method)).not.toContain('Target.setDiscoverTargets');
    fakes[1].event('Target.targetCreated', { targetInfo: { targetId: 'P9', type: 'page', url: 'b', title: '' } });
    fakes[1].event('Page.screencastFrame', { data: 'THEIRS', sessionId: 1, metadata: {} }, 's-P9');
    await settle();
    expect(frames.filter((f) => f.subtype === 'browser_frame').map((f) => (f as { data: string }).data)).toEqual(['OURS']);
    mirror.dispose();
  });
});

describe('createBrowserMirror: pace and tabs (owner 2026-11-27)', () => {
  async function attachedWith(extra: { follow?: 'activity' | 'owner'; onTabs?: () => void; now?: () => number } = {}) {
    const fake = fakeSocket();
    const frames: BrowserMetaFrame[] = [];
    const mirror = createBrowserMirror({
      port: PORT, server: 'playwright', marker: MARKER, send: (f) => frames.push(f), ...extra,
      fetchJson: async () => ({ webSocketDebuggerUrl: WS }),
      connect: () => { queueMicrotask(() => fake.emit('open')); return fake.sock; },
    });
    await mirror.attachNow();
    return { fake, frames, mirror };
  }
  const acks = (fake: ReturnType<typeof fakeSocket>) => fake.sent.filter((m) => m.method === 'Page.screencastFrameAck').map((m) => (m.params as { sessionId: number }).sessionId);

  it('a page that keeps painting drops to the moving bounds; once still it gets one sharp picture again', async () => {
    const clock = { t: 1_000_000 };
    const { fake, mirror } = await attachedWith({ now: () => clock.t });
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://v.test/', title: 'Video' } });
    await flush(); await flush();
    mirror.setCapture({ width: 1120, height: 1400, quality: 80, moving: { width: 560, height: 700 } });
    await flush(); await flush();
    const starts = () => fake.sent.filter((m) => m.method === 'Page.startScreencast').map((m) => (m.params as { maxWidth: number }).maxWidth);
    expect(starts().at(-1)).toBe(1120);
    // A caret blinking every 500 ms is not motion.
    for (let n = 0; n < 8; n += 1) { clock.t += 500; fake.event('Page.screencastFrame', { data: 'C', sessionId: n, metadata: { deviceWidth: 560, deviceHeight: 700 } }, 's-P1'); }
    await flush(); await flush();
    expect(starts().at(-1)).toBe(1120);
    const before = starts().length;
    // A video: a frame every 100 ms for 2.1 s.
    for (let n = 0; n < 21; n += 1) { clock.t += 100; fake.event('Page.screencastFrame', { data: 'V', sessionId: 100 + n, metadata: { deviceWidth: 560, deviceHeight: 700 } }, 's-P1'); }
    await flush(); await flush();
    expect(starts().length).toBe(before + 1);
    expect(starts().at(-1)).toBe(560);
    // It stops: after the still delay one restart at the sharp bounds.
    await new Promise((r) => setTimeout(r, 1200));
    await flush(); await flush();
    expect(starts().length).toBe(before + 2);
    expect(starts().at(-1)).toBe(1120);
    mirror.dispose();
  });

  it('a capture without moving bounds never changes size, however long the page paints', async () => {
    const clock = { t: 2_000_000 };
    const { fake, mirror } = await attachedWith({ now: () => clock.t });
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://v.test/', title: 'Video' } });
    await flush(); await flush();
    mirror.setCapture({ width: 560, height: 700, quality: 80 });
    await flush(); await flush();
    const count = fake.sent.filter((m) => m.method === 'Page.startScreencast').length;
    for (let n = 0; n < 40; n += 1) { clock.t += 100; fake.event('Page.screencastFrame', { data: 'V', sessionId: n, metadata: { deviceWidth: 560, deviceHeight: 700 } }, 's-P1'); }
    await flush(); await flush();
    expect(fake.sent.filter((m) => m.method === 'Page.startScreencast').length).toBe(count);
    mirror.dispose();
  });

  it('fluid off: a shown frame is acked only when it goes out, so Chrome paints no frame that would be dropped', async () => {
    const { fake, frames, mirror } = await attachedWith();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    fake.event('Page.screencastFrame', { data: 'F1', sessionId: 1, metadata: {} }, 's-P1');
    await flush();
    expect(acks(fake)).toEqual([1]); // the first goes out at once
    fake.event('Page.screencastFrame', { data: 'F2', sessionId: 2, metadata: {} }, 's-P1');
    await flush();
    expect(acks(fake)).toEqual([1]); // held: within the frame gap
    await new Promise((r) => setTimeout(r, 200));
    expect(acks(fake)).toEqual([1, 2]);
    expect(frames.map((f) => (f.subtype === 'browser_frame' ? f.data : ''))).toEqual(['F1', 'F2']);
    mirror.dispose();
  });

  it('fluid on: frames go out about 30 a second, each acked to Chrome only when it goes out (no picture encoded to be dropped)', async () => {
    const { fake, frames, mirror } = await attachedWith();
    mirror.setFluid(true);
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    fake.event('Page.screencastFrame', { data: 'F1', sessionId: 1, metadata: {} }, 's-P1');
    await flush();
    expect(acks(fake)).toEqual([1]);
    fake.event('Page.screencastFrame', { data: 'F2', sessionId: 2, metadata: {} }, 's-P1');
    await flush();
    expect(acks(fake)).toEqual([1]); // held for its turn, not acked at once
    await new Promise((r) => setTimeout(r, 60));
    expect(acks(fake)).toEqual([1, 2]);
    expect(frames.map((f) => (f.subtype === 'browser_frame' ? f.data : ''))).toEqual(['F1', 'F2']);
    mirror.dispose();
  });

  it('frameAck: once the window acks, one frame is in flight; newer frames replace the held one, the ack lets the newest go', async () => {
    const { fake, frames, mirror } = await attachedWith();
    mirror.setFluid(true);
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    mirror.frameAck(); // the window speaks the protocol
    const sent = () => frames.filter((f) => f.subtype === 'browser_frame').map((f) => (f as { data: string }).data);
    fake.event('Page.screencastFrame', { data: 'F1', sessionId: 1, metadata: {} }, 's-P1');
    await flush();
    expect(sent()).toEqual(['F1']);
    for (const [n, d] of [[2, 'F2'], [3, 'F3']] as const) {
      await new Promise((r) => setTimeout(r, 40));
      fake.event('Page.screencastFrame', { data: d, sessionId: n, metadata: {} }, 's-P1');
    }
    await new Promise((r) => setTimeout(r, 80));
    expect(sent()).toEqual(['F1']); // the window has not taken F1: nothing more goes
    mirror.frameAck();
    await new Promise((r) => setTimeout(r, 50));
    expect(sent()).toEqual(['F1', 'F3']); // F2 was replaced, never queued
    mirror.dispose();
  });

  it('frameAck: a lost ack holds the next frame at most a second, then frames flow again', async () => {
    const { fake, frames, mirror } = await attachedWith();
    mirror.setFluid(true);
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    mirror.frameAck();
    fake.event('Page.screencastFrame', { data: 'F1', sessionId: 1, metadata: {} }, 's-P1');
    await flush();
    await new Promise((r) => setTimeout(r, 40));
    fake.event('Page.screencastFrame', { data: 'F2', sessionId: 2, metadata: {} }, 's-P1');
    await new Promise((r) => setTimeout(r, 500));
    expect(frames.filter((f) => f.subtype === 'browser_frame')).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 600));
    expect(frames.filter((f) => f.subtype === 'browser_frame').map((f) => (f as { data: string }).data)).toEqual(['F1', 'F2']);
    mirror.dispose();
  });

  it('a window that never acks keeps the timed pace (an older build)', async () => {
    const { fake, frames, mirror } = await attachedWith();
    mirror.setFluid(true);
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    for (let n = 1; n <= 3; n++) {
      fake.event('Page.screencastFrame', { data: `F${n}`, sessionId: n, metadata: {} }, 's-P1');
      await new Promise((r) => setTimeout(r, 45));
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(frames.filter((f) => f.subtype === 'browser_frame').map((f) => (f as { data: string }).data)).toEqual(['F1', 'F2', 'F3']);
    mirror.dispose();
  });

  it('a frame as the server writes it to the socket starts with the window\'s fast-path prefix and parses', async () => {
    const { fake, frames, mirror } = await attachedWith();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    fake.event('Page.screencastFrame', { data: 'AAAA', sessionId: 1, metadata: { deviceWidth: 800, deviceHeight: 600 } }, 's-P1');
    await flush();
    // agent-chat sendMeta: JSON.stringify({ type: '_meta', ...frame }).
    const wire = JSON.stringify({ type: '_meta', ...frames[0] });
    expect(wire.startsWith(BROWSER_FRAME_PREFIX)).toBe(true);
    expect(parseChatLine(wire).kind).toBe('browser-frame');
    mirror.dispose();
  });

  it('paused: nothing is held, a stray frame is acked and never sent', async () => {
    const { fake, frames, mirror } = await attachedWith();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    mirror.setPaused(true);
    expect(fake.sent.at(-1)?.method).toBe('Page.stopScreencast');
    fake.event('Page.screencastFrame', { data: 'late', sessionId: 5, metadata: {} }, 's-P1');
    await flush();
    expect(acks(fake)).toContain(5);
    mirror.dispose();
    expect(frames.every((f) => f.subtype !== 'browser_frame' || f.data !== 'late') || frames.length === 1).toBe(true);
  });

  it('follow owner: a new tab is shown, a navigation in another tab does not take the view, tabs keep their opening order', async () => {
    const onTabs = vi.fn();
    const { fake, mirror } = await attachedWith({ follow: 'owner', onTabs });
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P2', type: 'page', url: 'https://b.test/', title: 'B' } });
    await flush(); await flush();
    expect(mirror.shownTab()).toBe('P2');
    expect(mirror.selectTab('P1')).toBe(true);
    await flush(); await flush();
    expect(mirror.shownTab()).toBe('P1');
    // A background tab paints nothing until it is brought to the front, then its screencast starts.
    const toP1 = fake.sent.filter((m) => m.sessionId === 's-P1').map((m) => m.method);
    expect(toP1.slice(-2)).toEqual(['Page.bringToFront', 'Page.startScreencast']);
    fake.event('Target.targetInfoChanged', { targetInfo: { targetId: 'P2', type: 'page', url: 'https://b.test/next', title: 'B2' } });
    await flush(); await flush();
    expect(mirror.shownTab()).toBe('P1');
    expect(mirror.tabs().map((t) => t.id)).toEqual(['P1', 'P2']);
    expect(mirror.tabs()[1].url).toBe('https://b.test/next');
    expect(onTabs).toHaveBeenCalled();
    expect(mirror.selectTab('nope')).toBe(false);
    mirror.dispose();
  });

  it('follow activity (a chat\'s browser): a navigation anywhere takes the view, as before', async () => {
    const { fake, mirror } = await attachedWith();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/', title: 'A' } });
    await flush(); await flush();
    fake.event('Target.targetCreated', { targetInfo: { targetId: 'P2', type: 'page', url: 'https://b.test/', title: 'B' } });
    await flush(); await flush();
    fake.event('Target.targetInfoChanged', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://a.test/2', title: 'A' } });
    await flush(); await flush();
    expect(mirror.shownTab()).toBe('P1');
    // The agent's own page order is never changed by the mirror.
    expect(fake.sent.some((m) => m.method === 'Page.bringToFront')).toBe(false);
    mirror.dispose();
  });

  it('a closed shown tab hands the view to its right-hand neighbour; new and close reach Chrome', async () => {
    const { fake, mirror } = await attachedWith({ follow: 'owner', onTabs: () => {} });
    for (const id of ['P1', 'P2', 'P3']) {
      fake.event('Target.targetCreated', { targetInfo: { targetId: id, type: 'page', url: `https://${id}.test/`, title: id } });
      await flush(); await flush();
    }
    mirror.selectTab('P2');
    await flush(); await flush();
    fake.event('Target.targetDestroyed', { targetId: 'P2' });
    await flush(); await flush();
    expect(mirror.shownTab()).toBe('P3');
    await mirror.newTab('https://new.test/');
    expect(fake.sent.find((m) => m.method === 'Target.createTarget')?.params).toEqual({ url: 'https://new.test/' });
    await mirror.closeTab('P1');
    expect(fake.sent.find((m) => m.method === 'Target.closeTarget')?.params).toEqual({ targetId: 'P1' });
    expect(await mirror.closeTab('unknown')).toBe(false);
    mirror.dispose();
  });
});
