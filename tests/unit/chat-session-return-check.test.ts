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
  said(): Array<{ type: string; text: string; sayId: string }> { return this.sent.map((s) => JSON.parse(s)).filter((f) => f.type === 'user' || f.type === 'user_again'); }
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

  it('a silent socket gets a rival beside it, and the held message goes out on the rival', async () => {
    const s = await openChat();
    const dead = FakeWebSocket.all[0];
    dead.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(60_000);
    goVisible();
    expect(s.send('kayboldu mu')).toBe(true);
    await vi.advanceTimersByTimeAsync(700);
    expect(FakeWebSocket.all).toHaveLength(2);
    // Not proven dead, only silent: still open, and nothing is said on screen.
    expect(dead.closed).toBe(false);
    expect(s.status).toBe('open');
    const fresh = FakeWebSocket.all[1];
    expect(fresh.url).toContain('reattach=passive');
    fresh.open();
    expect(dead.closed).toBe(true);
    expect(dead.users()).toEqual([]);
    expect(fresh.users()).toEqual(['kayboldu mu']);
    expect(s.status).toBe('open');
    s.dispose();
  });

  it('a LIVE socket that answers late (3 s) is kept, its rival dropped, and nothing is said', async () => {
    const s = await openChat();
    const slow = FakeWebSocket.all[0];
    slow.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    expect(s.send('yavaş ama canlı')).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(slow.closed).toBe(false);
    slow.onmessage?.({ data: JSON.stringify({ type: '_meta', subtype: 'app_pong', n: slow.pings()[0].n }) });
    expect(slow.users()).toEqual(['yavaş ama canlı']);
    expect(FakeWebSocket.all[1].closed).toBe(true);
    expect(s.status).toBe('open');
    expect(!!s.linkLost).toBe(false);
    s.dispose();
  });

  it('the old socket closing while its rival is on the way hands the chat to that rival, no third one', async () => {
    const s = await openChat();
    const old = FakeWebSocket.all[0];
    old.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    s.send('tek sefer');
    await vi.advanceTimersByTimeAsync(700);
    old.drop(1006);
    await vi.advanceTimersByTimeAsync(1500);
    expect(FakeWebSocket.all).toHaveLength(2);
    FakeWebSocket.all[1].open();
    expect(FakeWebSocket.all[1].users()).toEqual(['tek sefer']);
    s.dispose();
  });

  it('a rival that fails never closes a live link: the late answer still carries the chat', async () => {
    const s = await openChat();
    const slow = FakeWebSocket.all[0];
    slow.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    s.send('hala burada');
    await vi.advanceTimersByTimeAsync(700);
    FakeWebSocket.all[1].drop(1006);
    await vi.advanceTimersByTimeAsync(400);
    expect(slow.closed).toBe(false);
    slow.onmessage?.({ data: JSON.stringify({ type: '_meta', subtype: 'app_pong', n: slow.pings()[0].n }) });
    expect(slow.users()).toEqual(['hala burada']);
    expect(s.status).toBe('open');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.all).toHaveLength(2);
    expect(!!s.linkLost).toBe(false);
    s.dispose();
  });

  it('a really dead link keeps trying, is said after 4 s, and the message goes out once', async () => {
    const s = await openChat();
    FakeWebSocket.all[0].open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    s.send('sonunda');
    await vi.advanceTimersByTimeAsync(700);
    FakeWebSocket.all[1].drop(1006);
    await vi.advanceTimersByTimeAsync(1100);
    FakeWebSocket.all[2].drop(1006);
    await vi.advanceTimersByTimeAsync(2500);
    expect(s.linkLost).toBe(true);
    const n = FakeWebSocket.all.length;
    if (FakeWebSocket.all[n - 1].readyState === 0) FakeWebSocket.all[n - 1].drop(1006);
    // The Mac answered something else: the next try goes now, not on the 5 s rung.
    s.retryIfWaiting?.();
    const last = FakeWebSocket.all[FakeWebSocket.all.length - 1];
    last.open();
    expect(s.linkLost).toBe(false);
    expect(s.status).toBe('open');
    expect(FakeWebSocket.all.flatMap((w) => w.users())).toEqual(['sonunda']);
    s.dispose();
  });

  it('Stop during the check waits for the socket that carries the chat', async () => {
    const s = await openChat();
    const dead = FakeWebSocket.all[0];
    dead.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    s.interrupt();
    expect(dead.sent.some((f) => f.includes('interrupt'))).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    FakeWebSocket.all[1].open();
    const frames = FakeWebSocket.all[1].sent.map((f) => JSON.parse(f).type);
    // The page speaks first on the socket it picked: that is what moves the chat to it.
    expect(frames[0]).toBe('app_ping');
    expect(frames.filter((t) => t === 'interrupt')).toHaveLength(1);
    s.dispose();
  });

  it.each(['return', 'on screen'] as const)('Stop pressed while the link is taken up again (%s) goes out once, and the queue waits', async (how) => {
    const s = await openChat();
    const old = FakeWebSocket.all[0];
    old.open();
    await vi.advanceTimersByTimeAsync(6000);
    if (how === 'return') { goHidden(); await vi.advanceTimersByTimeAsync(10_000); goVisible(); }
    old.drop(1006);
    s.enqueue('sırada');
    s.interrupt();
    expect(s.getModel().queuePaused).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    const next = FakeWebSocket.all[1];
    next.open();
    expect(next.sent.filter((f) => f.includes('"interrupt"'))).toHaveLength(1);
    expect(next.users()).toEqual([]);
    s.dispose();
  });

  it('Stop on one background command waits the same way and goes out once', async () => {
    const s = await openChat();
    const old = FakeWebSocket.all[0];
    old.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    s.stopTask('b1');
    s.stopTask('b1');
    expect(old.sent.some((f) => f.includes('stopTask'))).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    FakeWebSocket.all[1].open();
    expect(FakeWebSocket.all.flatMap((w) => w.sent).filter((f) => f.includes('stopTask'))).toEqual([JSON.stringify({ type: 'stopTask', taskId: 'b1' })]);
    s.dispose();
  });

  it('a Stop held through a long outage never ends a later turn', async () => {
    const s = await openChat();
    FakeWebSocket.all[0].open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    s.interrupt();
    await vi.advanceTimersByTimeAsync(9000);
    FakeWebSocket.all[1].open();
    expect(FakeWebSocket.all[1].sent.some((f) => f.includes('interrupt'))).toBe(false);
    s.dispose();
  });

  it('two messages typed on an open card during the check are both kept, in the queue he sees', async () => {
    const { armTypedSend, disarmTypedSend } = await import('../../dashboard/src/components/sleepy/chat/composerScratch');
    const s = await openChat();
    const ws = FakeWebSocket.all[0];
    ws.open();
    ws.onmessage?.({ data: JSON.stringify({ type: 'control_request', request_id: 'q-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Hangisi?', header: 'Seç', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] } } }) });
    expect(s.getModel().pending).toHaveLength(1);
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    for (const text of ['evet, ilki', 'bir de şunu değiştir']) { armTypedSend(text, text); s.send(text); disarmTypedSend(); }
    expect(s.getModel().queued.map((q) => q.text)).toEqual(['evet, ilki', 'bir de şunu değiştir']);
    s.dispose();
  });

  it('once a rival failed a card is not answered into the air: the card keeps the answer', async () => {
    const s = await openChat();
    FakeWebSocket.all[0].open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    await vi.advanceTimersByTimeAsync(700);
    FakeWebSocket.all[1].drop(1006);
    expect(s.answer('req-2', { behavior: 'allow' })).toBe(false);
    s.dispose();
  });

  it('a card answered during the check is written once, on the socket that carries the chat', async () => {
    const s = await openChat();
    const dead = FakeWebSocket.all[0];
    dead.open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    expect(s.answer('req-1', { behavior: 'allow' })).toBe(true);
    expect(dead.sent.some((f) => f.includes('req-1'))).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    FakeWebSocket.all[1].open();
    expect(FakeWebSocket.all[1].sent.filter((f) => f.includes('req-1'))).toHaveLength(1);
    s.dispose();
  });

  it('a changed answer replaces the held one, even after a rival failed', async () => {
    const s = await openChat();
    FakeWebSocket.all[0].open();
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    s.answer('req-3', { behavior: 'allow' });
    await vi.advanceTimersByTimeAsync(700);
    FakeWebSocket.all[1].drop(1006);
    expect(s.answer('req-3', { behavior: 'deny' })).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    FakeWebSocket.all[2].open();
    const frames = FakeWebSocket.all[2].sent.filter((f) => f.includes('req-3')).map((f) => JSON.parse(f).behavior);
    expect(frames).toEqual(['deny']);
    s.dispose();
  });

  it.each([500, 600_000])('locked again (%i ms) during the check: the old answer proves nothing, the new one does', async (awayMs) => {
    const s = await openChat();
    const ws = FakeWebSocket.all[0];
    ws.open();
    const pong = (n: number) => ws.onmessage?.({ data: JSON.stringify({ type: '_meta', subtype: 'app_pong', n }) });
    goHidden();
    await vi.advanceTimersByTimeAsync(10_000);
    goVisible();
    s.send('bekleyen');
    const first = ws.pings()[0].n;
    goHidden();
    vi.setSystemTime(Date.now() + awayMs);
    pong(first);
    expect(ws.users()).toEqual([]);
    goVisible();
    pong(first);
    expect(ws.users()).toEqual([]);
    expect(ws.pings()).toHaveLength(2);
    pong(ws.pings()[1].n);
    expect(ws.users()).toEqual(['bekleyen']);
    s.dispose();
  });

  it('a drop on screen is said after 4 s, never before, and failed tries do not push that back', async () => {
    const s = await openChat();
    FakeWebSocket.all[0].open();
    await vi.advanceTimersByTimeAsync(6000);
    FakeWebSocket.all[0].drop(1006);
    await vi.advanceTimersByTimeAsync(1100);
    FakeWebSocket.all[1].drop(1006);
    await vi.advanceTimersByTimeAsync(2100);
    FakeWebSocket.all[2].drop(1006);
    expect(!!s.linkLost).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.linkLost).toBe(true);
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

  it('a message written into a socket that opened and died while the app was frozen still arrives', async () => {
    const s = await openChat();
    FakeWebSocket.all[0].open();
    FakeWebSocket.all[0].onmessage?.({ data: JSON.stringify({ type: '_meta', subtype: 'said' }) });
    await vi.advanceTimersByTimeAsync(6000);
    FakeWebSocket.all[0].drop(1006);
    await vi.advanceTimersByTimeAsync(1100);
    const frozen = FakeWebSocket.all[1];
    expect(s.send('donmadan önce')).toBe(true); // held: this one is still opening
    goHidden();
    vi.setSystemTime(Date.now() + 60_000); // iOS froze the page; the socket opened and died unheard
    frozen.open(); // the open is told first on the way back, and the queue drains into it
    goVisible();
    await vi.advanceTimersByTimeAsync(700);
    const last = FakeWebSocket.all[FakeWebSocket.all.length - 1];
    expect(last).not.toBe(frozen);
    last.open();
    const [first] = frozen.said();
    expect(last.said()).toEqual([{ ...first, type: 'user_again' }]);
    // Answered: it is never said a third time.
    last.onmessage?.({ data: JSON.stringify({ type: '_meta', subtype: 'said', id: first.sayId }) });
    last.drop(1006);
    await vi.advanceTimersByTimeAsync(2100);
    const third = FakeWebSocket.all[FakeWebSocket.all.length - 1];
    expect(third).not.toBe(last);
    third.open();
    expect(third.said()).toEqual([]);
    s.dispose();
  });

  it('what a server that never answers took is not said again to the one that replaces it', async () => {
    vi.resetModules(); // a page of its own
    const s = await openChat();
    FakeWebSocket.all[0].open();
    s.send('eski sunucu aldı');
    expect(FakeWebSocket.all[0].said()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6000);
    FakeWebSocket.all[0].drop(1006);
    await vi.advanceTimersByTimeAsync(1100);
    const next = FakeWebSocket.all[1];
    next.open();
    next.onmessage?.({ data: JSON.stringify({ type: '_meta', subtype: 'said' }) });
    expect(next.said()).toEqual([]);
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
