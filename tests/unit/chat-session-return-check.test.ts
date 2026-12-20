// The phone drops its connection to the Mac on every return from the background (2026-12-11,
// task baglanti-kopuyor): iOS freezes the app, its socket dies while still saying OPEN, and a
// message written into it was lost. Coming back, the client now asks the socket (app_ping),
// holds every send in the queue until it answers, and replaces a silent one at once.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeWebSocket[] = [];
  readonly OPEN = 1;
  readyState = 0;
  url: string;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  closed = false;
  constructor(url: string) { this.url = url; FakeWebSocket.all.push(this); }
  send(d: string) { this.sent.push(d); }
  close() { this.closed = true; }
  open() { this.readyState = 1; this.onopen?.(); }
  drop(code: number) { this.readyState = 3; this.onclose?.({ code }); }
  pings(): Array<{ type: string; n: number }> { return this.sent.map((s) => JSON.parse(s)).filter((f) => f.type === 'app_ping'); }
  users(): string[] { return this.sent.map((s) => JSON.parse(s)).filter((f) => f.type === 'user').map((f) => f.text); }
}

const win = new EventTarget() as EventTarget & Record<string, unknown>;
const doc = new EventTarget() as EventTarget & Record<string, unknown>;

function goHidden() { doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange')); }
function goVisible() { doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange')); }

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.all = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('window', win);
  vi.stubGlobal('location', { protocol: 'https:', host: 'wtl.dreamcontext.app', assign: () => {}, reload: () => {} });
  Object.assign(doc, {
    createElement: () => ({ className: '', remove() {}, style: {}, appendChild() {} }),
    visibilityState: 'visible', querySelector: () => null,
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ messages: [], items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openChat() {
  const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
  return createChatSession('demo', false, () => {}, '6f1c2e9a-a001-4a5b-8c9d-0123456789ab', true, '', '', '', '', false, 'basic', '', '', null, 'passive');
}

describe('returnAction (pure)', () => {
  it('checks an open socket after a real absence, never after a glance', async () => {
    const { returnAction } = await import('../../dashboard/src/components/sleepy/chatSession');
    const base = { forced: false, socket: 'open' as const, timerPending: false, sinceAttemptMs: 60_000 };
    expect(returnAction({ ...base, hiddenMs: 500 })).toBe('none');
    expect(returnAction({ ...base, hiddenMs: 2000 })).toBe('verify');
    expect(returnAction({ ...base, hiddenMs: 0, forced: true })).toBe('verify');
    expect(returnAction({ ...base, hiddenMs: 30_000, timerPending: true, socket: 'closed' })).toBe('reconnect');
    expect(returnAction({ ...base, hiddenMs: 30_000, socket: 'connecting', sinceAttemptMs: 4000 })).toBe('replace');
    expect(returnAction({ ...base, hiddenMs: 30_000, socket: 'connecting', sinceAttemptMs: 1000 })).toBe('none');
    // An end state (taken over, exited) has its own banner: no reconnect behind its back.
    expect(returnAction({ ...base, hiddenMs: 30_000, socket: 'closed' })).toBe('none');
  });
});

describe('the chat client coming back to the screen', () => {
  it('a socket that answers the check is kept; a message sent meanwhile goes out on the answer', async () => {
    const s = await openChat();
    const ws = FakeWebSocket.all[0];
    ws.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    expect(ws.pings()).toHaveLength(1);
    // Typed during the check: held, not written into a socket that may be dead.
    expect(s.send('selam')).toBe(true);
    expect(ws.users()).toEqual([]);
    ws.onmessage?.({ data: JSON.stringify({ type: '_meta', subtype: 'app_pong', n: ws.pings()[0].n }) });
    expect(ws.users()).toEqual(['selam']);
    expect(FakeWebSocket.all).toHaveLength(1);
    expect(s.status).toBe('open');
    s.dispose();
  });

  // sohbet-anlik-acilis: held, but drawn as HIS bubble from the tap (outbox), and once sent it is
  // his own send, never a queue drain's item.
  it('a message sent during the check is his outbox bubble at once, then his own sent bubble', async () => {
    const { isOwnSend } = await import('../../dashboard/src/components/sleepy/chat/ownSend');
    const s = await openChat();
    const ws = FakeWebSocket.all[0];
    ws.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    expect(s.send('hemen görünsün')).toBe(true);
    const held = s.getModel().queued;
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ text: 'hemen görünsün', outbox: true });
    ws.onmessage?.({ data: JSON.stringify({ type: '_meta', subtype: 'app_pong', n: ws.pings()[0].n }) });
    expect(ws.users()).toEqual(['hemen görünsün']);
    const m = s.getModel();
    expect(m.queued).toEqual([]);
    const last = m.items[m.items.length - 1];
    expect(last).toMatchObject({ kind: 'user', text: 'hemen görünsün' });
    expect(isOwnSend(last as never)).toBe(true);
    s.dispose();
  });

  // r1 outbox-no-takeback: his bubble waiting on the wire is his bubble only while the wire may
  // come back soon; past the connect timeout it is an ordinary strip row he can edit or drop.
  it('a send whose wire never comes back becomes a strip row at the connect timeout, still queued', async () => {
    const { CONNECT_TIMEOUT_MS } = await import('../../dashboard/src/components/sleepy/chatSession');
    const { visibleQueued, outboxBubbles } = await import('../../dashboard/src/components/sleepy/chat/chatQueue');
    const s = await openChat();
    FakeWebSocket.all[0].open();
    goHidden();
    await vi.advanceTimersByTimeAsync(60_000);
    goVisible();
    expect(s.send('geri alabileyim')).toBe(true);
    expect(s.getModel().queued[0]).toMatchObject({ text: 'geri alabileyim', outbox: true });
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS - 1000);
    expect(s.getModel().queued[0].outbox).toBe(true);
    await vi.advanceTimersByTimeAsync(1500);
    const q = s.getModel().queued;
    expect(q).toHaveLength(1);
    expect(q[0].text).toBe('geri alabileyim');
    expect(q[0].outbox).toBeUndefined();
    expect(outboxBubbles(q, { autoDrainable: true })).toEqual([]);
    expect(visibleQueued(q, { autoDrainable: true }).map((r) => r.text)).toEqual(['geri alabileyim']);
    s.dispose();
  });

  it('a silent socket is replaced at once and the held message goes out on the new one', async () => {
    const s = await openChat();
    const dead = FakeWebSocket.all[0];
    dead.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(60_000);
    goVisible();
    expect(s.send('kayboldu mu')).toBe(true);
    await vi.advanceTimersByTimeAsync(2600);
    expect(dead.closed).toBe(true);
    expect(FakeWebSocket.all).toHaveLength(2);
    expect(dead.users()).toEqual([]);
    const fresh = FakeWebSocket.all[1];
    expect(fresh.url).toContain('reattach=passive');
    fresh.open();
    expect(fresh.users()).toEqual(['kayboldu mu']);
    s.dispose();
  });

  it('a socket that closes right after the return reconnects with no backoff wait', async () => {
    const s = await openChat();
    const ws = FakeWebSocket.all[0];
    ws.open();
    await vi.advanceTimersByTimeAsync(6000); // stable: the backoff is back at its first rung
    goHidden();
    await vi.advanceTimersByTimeAsync(20_000);
    goVisible();
    ws.drop(1006);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.all).toHaveLength(2);
    s.dispose();
  });

  it('a glance away (under 2 s) sends nothing at all', async () => {
    const s = await openChat();
    const ws = FakeWebSocket.all[0];
    ws.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(800);
    goVisible();
    expect(ws.pings()).toHaveLength(0);
    s.dispose();
  });
});
