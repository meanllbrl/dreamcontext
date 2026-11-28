/**
 * The agent cursor's server half (plan tarayici-anlasilir B): the page's listener reports where
 * the agent clicked or typed, and the mirror forwards it as `browser_pointer`. The listener's
 * behaviour in a real Chrome (trusted events only, a password flagged, Page + Runtime enabled)
 * was measured on 2026-11-28; here the payload's strict reading and the mirror's wiring.
 */
import { describe, it, expect } from 'vitest';
import { POINTER_BINDING, POINTER_SCRIPT, readPointerPayload } from '../../src/server/browser-pointer.js';
import { createBrowserMirror, MIRROR_COMMANDS, type BrowserMetaFrame, type CdpSocket } from '../../src/server/browser-mirror.js';

const PORT = 45002;
const MARKER = 'abc123def456abc123def456abc12345';
const LINE = `/Applications/Google Chrome --headless --remote-debugging-port=${PORT} --dc-spawn=${MARKER}`;
const WS = `ws://127.0.0.1:${PORT}/devtools/browser/abc-123`;
const browserCall = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__playwright__browser_click', input: {} }] } };
const flush = () => new Promise((r) => setTimeout(r, 0));

function fake() {
  const handlers: Record<string, Array<(d?: unknown) => void>> = {};
  const sent: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }> = [];
  const emit = (event: string, data?: unknown) => { for (const fn of handlers[event] ?? []) fn(data); };
  const sock: CdpSocket = {
    send: (data) => {
      const msg = JSON.parse(data);
      sent.push(msg);
      const result = msg.method === 'SystemInfo.getInfo' ? { commandLine: LINE } : msg.method === 'Target.attachToTarget' ? { sessionId: `s-${msg.params.targetId}` } : {};
      queueMicrotask(() => emit('message', JSON.stringify({ id: msg.id, result })));
    },
    close: () => emit('close'),
    on: (event, fn) => { (handlers[event] ??= []).push(fn); },
  };
  const event = (method: string, params: Record<string, unknown>, sessionId?: string) => emit('message', JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) }));
  return { sock, sent, emit, event };
}

async function mirrorOn(source?: 'panel') {
  const f = fake();
  const frames: BrowserMetaFrame[] = [];
  const mirror = createBrowserMirror({
    port: PORT, server: 'playwright', marker: MARKER, send: (x) => frames.push(x), ...(source ? { source } : {}),
    fetchJson: async () => ({ webSocketDebuggerUrl: WS }),
    connect: () => { queueMicrotask(() => f.emit('open')); return f.sock; },
  });
  if (source) await mirror.attachNow(); else mirror.observe(browserCall);
  await flush(); await flush();
  f.event('Target.targetCreated', { targetInfo: { targetId: 'P1', type: 'page', url: 'https://example.test/', title: 'Example' } });
  for (let i = 0; i < 6; i += 1) await flush();
  return { f, frames, mirror };
}

const payload = (o: Record<string, unknown>) => JSON.stringify({ k: 'click', x: 10, y: 20, b: [1, 2, 30, 40], vw: 800, vh: 600, s: false, ...o });

describe('readPointerPayload', () => {
  it('reads a click and a typing report', () => {
    expect(readPointerPayload(payload({}))).toEqual({ kind: 'click', x: 10, y: 20, box: [1, 2, 30, 40], vw: 800, vh: 600, secret: false });
    expect(readPointerPayload(payload({ k: 'type', s: true }))?.secret).toBe(true);
  });
  it('drops what the page could forge or break: unknown kinds, bad numbers, no viewport, oversized', () => {
    expect(readPointerPayload(payload({ k: 'scroll' }))).toBeNull();
    expect(readPointerPayload(payload({ x: 'NaN' }))).toBeNull();
    expect(readPointerPayload(payload({ x: 1e9 }))).toBeNull();
    expect(readPointerPayload(payload({ vw: 0 }))).toBeNull();
    expect(readPointerPayload('{not json')).toBeNull();
    expect(readPointerPayload(42)).toBeNull();
    expect(readPointerPayload(payload({ pad: 'x'.repeat(2000) }))).toBeNull();
  });
  it('a malformed box is dropped, the point kept; secret only for a literal true', () => {
    expect(readPointerPayload(payload({ b: [1, 2, -3, 4] }))?.box).toBeNull();
    expect(readPointerPayload(payload({ b: 'x' }))?.box).toBeNull();
    expect(readPointerPayload(payload({ s: 'true' }))?.secret).toBe(false);
  });
  it('the listener only reads: trusted events, capture phase, never the typed value sent', () => {
    expect(POINTER_SCRIPT).toContain('e.isTrusted');
    // The top document only (an iframe's coordinates are not the page's); secret unless positively plain.
    expect(POINTER_SCRIPT).toContain('window !== window.top');
    expect(POINTER_SCRIPT).toMatch(/const secret = !plain/);
    expect(POINTER_SCRIPT).not.toMatch(/preventDefault|stopPropagation/);
    // The payload carries only kind, point, box, viewport and the secret flag.
    expect(POINTER_SCRIPT).toMatch(/JSON\.stringify\(\{ k, x, y, b, vw: innerWidth, vh: innerHeight, s \}\)/);
  });
});

describe('the mirror and the agent cursor', () => {
  it("a chat's browser listens on the shown page: Page + Runtime enabled, the binding, the script", async () => {
    const { f, mirror } = await mirrorOn();
    const on = f.sent.filter((m) => m.sessionId === 's-P1').map((m) => m.method);
    expect(on).toEqual(expect.arrayContaining(['Page.enable', 'Runtime.enable', 'Runtime.addBinding', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.evaluate']));
    expect(f.sent.find((m) => m.method === 'Runtime.addBinding')?.params).toEqual({ name: POINTER_BINDING });
    mirror.dispose();
  });

  it('forwards a report from the shown page as browser_pointer, and nothing else', async () => {
    const { f, frames, mirror } = await mirrorOn();
    f.event('Runtime.bindingCalled', { name: POINTER_BINDING, payload: payload({}) }, 's-P1');
    f.event('Runtime.bindingCalled', { name: 'somethingElse', payload: payload({}) }, 's-P1');
    f.event('Runtime.bindingCalled', { name: POINTER_BINDING, payload: payload({}) }, 's-OTHER');
    f.event('Runtime.bindingCalled', { name: POINTER_BINDING, payload: '{bad' }, 's-P1');
    const pointers = frames.filter((x) => x.subtype === 'browser_pointer');
    expect(pointers).toEqual([expect.objectContaining({ subtype: 'browser_pointer', kind: 'click', x: 10, y: 20, box: [1, 2, 30, 40] })]);
    mirror.dispose();
  });

  it("the owner's own input through his Browser tab is never drawn as the agent's cursor", async () => {
    const { f, frames, mirror } = await mirrorOn();
    await mirror.command('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1, button: 'left', clickCount: 1 });
    f.event('Runtime.bindingCalled', { name: POINTER_BINDING, payload: payload({}) }, 's-P1');
    expect(frames.some((x) => x.subtype === 'browser_pointer')).toBe(false);
    mirror.dispose();
  });

  it('a page calling the binding in a loop is held to a pace; a click right after typing still goes', async () => {
    const { f, frames, mirror } = await mirrorOn();
    for (let i = 0; i < 20; i += 1) f.event('Runtime.bindingCalled', { name: POINTER_BINDING, payload: payload({ k: 'type' }) }, 's-P1');
    f.event('Runtime.bindingCalled', { name: POINTER_BINDING, payload: payload({}) }, 's-P1');
    const sent = frames.filter((x) => x.subtype === 'browser_pointer') as Array<{ kind: string }>;
    expect(sent.map((x) => x.kind)).toEqual(['type', 'click']);
    mirror.dispose();
  });

  it("the panel's browser never listens (the owner's clicks are not the agent's)", async () => {
    const { f, frames, mirror } = await mirrorOn('panel');
    expect(f.sent.some((m) => m.method === 'Runtime.addBinding')).toBe(false);
    f.event('Runtime.bindingCalled', { name: POINTER_BINDING, payload: payload({}) }, 's-P1');
    expect(frames.some((x) => x.subtype === 'browser_pointer')).toBe(false);
    mirror.dispose();
  });

  it('the listener stays internal: the owner route cannot add bindings or scripts', () => {
    for (const m of ['Runtime.addBinding', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.enable', 'Page.enable']) expect(MIRROR_COMMANDS.has(m)).toBe(false);
  });
});
