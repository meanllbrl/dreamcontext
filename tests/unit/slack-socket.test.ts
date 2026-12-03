/**
 * Slack Socket Mode (slack-izin-profili C3, build notes): every envelope is acked before any work;
 * `hello` connects (the hub then catches up); refresh and a close reconnect; `link_disabled` and a
 * refused token stop.
 */
import { describe, expect, it, vi } from 'vitest';
import { SlackSocket, type WsLike } from '../../src/server/slack/socket.js';
import type { SlackWeb } from '../../src/lib/slack/web.js';

class FakeWs implements WsLike {
  sent: string[] = [];
  closed = false;
  private fns: Record<string, ((ev: { data?: unknown }) => void)[]> = {};
  constructor(readonly url: string) {}
  send(d: string): void { this.sent.push(d); }
  close(): void { this.closed = true; }
  addEventListener(type: string, fn: (ev: { data?: unknown }) => void): void { (this.fns[type] ??= []).push(fn); }
  emit(type: string, data?: unknown): void { for (const f of this.fns[type] ?? []) f({ data: typeof data === 'string' || data === undefined ? data : JSON.stringify(data) }); }
}

function rig(open: () => { ok: true; url: string } | { ok: false; error: string } = () => ({ ok: true, url: 'wss://fake/1' })) {
  const sockets: FakeWs[] = [];
  const order: string[] = [];
  const onEvent = vi.fn(() => { order.push('event'); });
  const onConnected = vi.fn();
  const states: string[] = [];
  const web = { connectionsOpen: vi.fn(async () => open()) } as unknown as SlackWeb;
  const s = new SlackSocket({
    web, appToken: () => 'xapp-x', onEvent, onConnected, onState: (x) => states.push(x),
    ws: (url) => { const w = new FakeWs(url); const send = w.send.bind(w); w.send = (d) => { order.push('ack'); send(d); }; sockets.push(w); return w; },
    backoff: () => 5,
  });
  return { s, sockets, onEvent, onConnected, states, web, order };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('SlackSocket', () => {
  it('acks an envelope before handing the event on; hello means connected', async () => {
    const r = rig();
    r.s.start();
    await tick();
    const ws = r.sockets[0];
    ws.emit('message', { type: 'hello' });
    expect(r.onConnected).toHaveBeenCalledTimes(1);
    expect(r.s.state).toBe('open');
    ws.emit('message', { type: 'events_api', envelope_id: 'env-1', payload: { type: 'event_callback' } });
    expect(JSON.parse(ws.sent[0])).toEqual({ envelope_id: 'env-1' });
    expect(r.order).toEqual(['ack', 'event']);
    expect(r.onEvent).toHaveBeenCalledWith({ type: 'event_callback' });
  });

  it('a throwing handler does not stop the socket; garbage frames are dropped', async () => {
    const r = rig();
    r.onEvent.mockImplementation(() => { throw new Error('boom'); });
    r.s.start();
    await tick();
    r.sockets[0].emit('message', 'not json');
    r.sockets[0].emit('message', { type: 'events_api', envelope_id: 'e', payload: {} });
    expect(r.s.state).not.toBe('stopped');
  });

  it('refresh_requested and a close reconnect; events of the old socket are ignored', async () => {
    const r = rig();
    r.s.start();
    await tick();
    r.sockets[0].emit('message', { type: 'disconnect', reason: 'refresh_requested' });
    await tick();
    expect(r.sockets).toHaveLength(2);
    expect(r.sockets[0].closed).toBe(true);
    r.sockets[0].emit('message', { type: 'events_api', envelope_id: 'old', payload: {} });
    expect(r.onEvent).not.toHaveBeenCalled();
    r.sockets[1].emit('close');
    await tick(40);
    expect(r.sockets).toHaveLength(3);
    expect(r.states).toContain('down');
  });

  it('link_disabled stops for good', async () => {
    const r = rig();
    r.s.start();
    await tick();
    r.sockets[0].emit('message', { type: 'disconnect', reason: 'link_disabled' });
    await tick(40);
    expect(r.s.state).toBe('disabled');
    expect(r.sockets).toHaveLength(1);
  });

  it('a refused token stops; a network error retries', async () => {
    const bad = rig(() => ({ ok: false, error: 'invalid_auth' }));
    bad.s.start();
    await tick(40);
    expect(bad.s.state).toBe('bad_token');
    expect(bad.web.connectionsOpen).toHaveBeenCalledTimes(1);
    let n = 0;
    const flaky = rig(() => (n++ === 0 ? { ok: false, error: 'network' } : { ok: true, url: 'wss://fake/2' }));
    flaky.s.start();
    await tick(60);
    expect(flaky.sockets).toHaveLength(1);
  });

  it('stop closes and never reconnects', async () => {
    const r = rig();
    r.s.start();
    await tick();
    r.s.stop();
    r.sockets[0].emit('close');
    await tick(40);
    expect(r.s.state).toBe('stopped');
    expect(r.sockets).toHaveLength(1);
  });
});
