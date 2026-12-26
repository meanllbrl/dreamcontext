// The resume seed tells when it has landed (historyPending): the Super pane's first landing judges
// the whole transcript, and live frames can arrive before the history (end review r2).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {}
  send() {}
  close() { this.readyState = 3; }
}

/** The chat-history reply, held until the test lets it go. */
let release: (items: unknown[]) => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('location', { protocol: 'http:', host: '127.0.0.1:4000', assign: vi.fn() });
  vi.stubGlobal('document', {
    createElement: () => ({ className: '', remove() {}, style: {}, appendChild() {} }),
    addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', querySelector: () => null,
  });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (!String(url).includes('/agent/chat-history')) return json({ messages: [], items: [] });
    return new Promise<Response>((resolve) => { release = (items) => resolve(json({ items })); });
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(resume: boolean, claudeId = '6f1c2e9a-a001-4a5b-8c9d-0123456789ab') {
  const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
  return createChatSession('demo', false, () => {}, claudeId, resume, '', '', '', '', false, 'basic', '', '', null, '');
}

describe('the resume seed says when it has landed', () => {
  it('pending from the start of a resumed session until the history arrives', async () => {
    const s = await open(true);
    expect(s.getModel().historyPending).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getModel().historyPending).toBe(true);
    release([{ kind: 'text', text: 'Durum A: bugünkü durum', ts: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getModel().historyPending).toBeUndefined();
    expect(s.getModel().history.length).toBe(1);
    s.dispose();
  });

  it('an empty transcript is a seed too, once it stayed empty past the retries (Mutation: cleared only when items came)', async () => {
    const { RESUME_EMPTY_RETRY_MS } = await import('../../dashboard/src/components/sleepy/chatSession');
    // Its own conversation: nothing kept from an earlier test is drawn (a kept copy settles at once).
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789b1');
    await vi.advanceTimersByTimeAsync(0);
    release([]);
    await vi.advanceTimersByTimeAsync(0);
    for (const ms of RESUME_EMPTY_RETRY_MS) {
      // C1: never "Say something to start" while the resumed chat's past may still be on its way.
      expect(s.getModel().historyPending).toBe(true);
      await vi.advanceTimersByTimeAsync(ms);
      release([]);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(s.getModel().historyPending).toBeUndefined();
    s.dispose();
  });

  it('a resumed chat read empty right after its resume shows its past once the Mac has written it (C1/D3)', async () => {
    const { RESUME_EMPTY_RETRY_MS } = await import('../../dashboard/src/components/sleepy/chatSession');
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789b2');
    await vi.advanceTimersByTimeAsync(0);
    release([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getModel().historyPending).toBe(true);
    await vi.advanceTimersByTimeAsync(RESUME_EMPTY_RETRY_MS[0]);
    release([{ kind: 'text', text: 'Durum A: bugünkü durum', ts: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getModel().historyPending).toBeUndefined();
    expect(s.getModel().history.length).toBe(1);
    s.dispose();
  });

  it('words written while an empty past is asked again show once, not from the history and live both (owner 2026-12-24)', async () => {
    const { RESUME_EMPTY_RETRY_MS } = await import('../../dashboard/src/components/sleepy/chatSession');
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor(url: string) { super(url); sockets.push(this); } });
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789b3');
    await vi.advanceTimersByTimeAsync(0);
    release([]);
    await vi.advanceTimersByTimeAsync(0);
    const live = (text: string) => sockets[0].onmessage?.({ data: JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }) });
    sockets[0].readyState = 1;
    sockets[0].onopen?.();
    live('ECHO merhaba');
    await vi.advanceTimersByTimeAsync(RESUME_EMPTY_RETRY_MS[0]);
    live('not written down yet');
    release([{ kind: 'text', text: 'ECHO merhaba', ts: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    const m = s.getModel();
    expect(m.historyPending).toBeUndefined();
    expect([...m.history, ...m.items].map((it) => (it as { text?: string }).text)).toEqual(['ECHO merhaba', 'not written down yet']);
    s.dispose();
  });

  it('a chat with a past keeps the words written during its first read, even said before (review 0792eae82)', async () => {
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor(url: string) { super(url); sockets.push(this); } });
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789b4');
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].readyState = 1;
    sockets[0].onopen?.();
    sockets[0].onmessage?.({ data: JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Tamam' }] } }) });
    release([{ kind: 'text', text: 'Tamam', ts: 1 }, { kind: 'text', text: 'older end', ts: 2 }]);
    await vi.advanceTimersByTimeAsync(0);
    const m = s.getModel();
    expect([...m.history, ...m.items].map((it) => (it as { text?: string }).text)).toEqual(['Tamam', 'older end', 'Tamam']);
    s.dispose();
  });

  it('a fresh session has nothing pending', async () => {
    const s = await open(false);
    expect(s.getModel().historyPending).toBeUndefined();
    s.dispose();
  });
});

describe('the Super chat draws its kept tail before the history arrives (masaustu-super-anlik)', () => {
  const CID = '6f1c2e9a-a001-4a5b-8c9d-0123456789ab';
  async function openSuper() {
    const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
    return createChatSession('demo', false, () => {}, CID, true, '', '', '', '', false, 'super', '', '', null, '');
  }
  // The window's own kept store (memory, never localStorage), seeded and read through its API.
  async function kept() {
    const k = await import('../../dashboard/src/components/sleepy/super/superKept');
    k.resetSuperPrefetchForTests();
    return k;
  }
  const text = (t: string, ts: number) => ({ kind: 'text', text: t, ts }) as never;

  it('the kept tail shows at once, still pending; the server answer replaces it and is kept', async () => {
    const k = await kept();
    k.keepSuperTranscript('demo', CID, [text('kept answer', 1)]);
    const s = await openSuper();
    expect(s.getModel().history.length).toBe(1);
    expect(s.getModel().historyPending).toBe(true);
    release([{ kind: 'text', text: 'server one', ts: 2 }, { kind: 'text', text: 'server two', ts: 3 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getModel().history.length).toBe(2);
    expect(s.getModel().historyPending).toBeUndefined();
    expect(k.readKeptSuperTranscript('demo', CID)).toHaveLength(2);
    s.dispose();
  });

  it('another project\'s or an older conversation\'s kept tail is never drawn', async () => {
    const k = await kept();
    k.keepSuperTranscript('other', CID, [text('not mine', 1)]);
    k.keepSuperTranscript('demo', 'an-older-session', [text('old', 1)]);
    const s = await openSuper();
    expect(s.getModel().history.length).toBe(0);
    s.dispose();
  });
});

describe('a history answer that comes late (brief bos-sohbet, 2026-12-26)', () => {
  const [HEAD, P1, P2] = ['1', '2', '3'].map((n) => `${n.repeat(8)}-1111-4111-8111-111111111111`);
  const LATE = 9000;
  const pages: Record<string, unknown> = {
    [HEAD]: { items: [{ kind: 'text', text: 'newest', at: 3 }], session: HEAD, older: P1 },
    [P1]: { items: [{ kind: 'text', text: 'middle', at: 2 }], session: P1, older: P2 },
    [P2]: { items: [{ kind: 'text', text: 'oldest', at: 1 }], session: P2 },
  };
  /** Each history answer takes `ms`; `status` is what the server says. */
  function serve(answer: () => { ms: number; status?: number }) {
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>((resolve) => {
      const { ms, status = 200 } = answer();
      const want = /[?&]session=([0-9a-f-]+)/.exec(String(url))?.[1] ?? HEAD;
      const body = status === 200 ? pages[want] : { error: 'busy', message: 'busy' };
      setTimeout(() => resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })), ms);
    })));
  }
  const texts = (s: { getModel(): { history: unknown[]; items: unknown[] } }) => [...s.getModel().history, ...s.getModel().items].map((i) => (i as { text?: string }).text);

  it('shows with the first late answer; the conversations before it join above, no wait on top', async () => {
    serve(() => ({ ms: LATE }));
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789c1');
    await vi.advanceTimersByTimeAsync(LATE - 1);
    expect(s.getModel().historyPending).toBe(true);
    await vi.advanceTimersByTimeAsync(501);
    // Red before: nothing until every earlier conversation had its own 9 s.
    expect(texts(s)).toEqual(['newest']);
    expect(s.getModel().historyPending).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * LATE);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest']);
    expect(s.getModel().historyMore).toBeUndefined();
    s.dispose();
  });

  it('another read of the same conversation that answers first is drawn at once', async () => {
    const { keepChatTranscript } = await import('../../dashboard/src/components/sleepy/super/superKept');
    serve(() => ({ ms: LATE }));
    const id = '6f1c2e9a-a001-4a5b-8c9d-0123456789c4';
    const s = await open(true, id);
    await vi.advanceTimersByTimeAsync(1000);
    keepChatTranscript('other', id, [{ kind: 'text', text: 'not mine', at: 3 }] as never);
    expect(texts(s)).toEqual([]);
    keepChatTranscript('demo', id, [{ kind: 'text', text: 'newest', at: 3 }] as never);
    expect(texts(s)).toEqual(['newest']);
    await vi.advanceTimersByTimeAsync(3 * LATE);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest']);
    s.dispose();
  });

  it('a reconnect\'s replay keeps the ids of the rows on screen (the view follows them)', async () => {
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor(url: string) { super(url); sockets.push(this); } });
    serve(() => ({ ms: 0 }));
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789c6');
    const up = () => { const w = sockets.at(-1)!; w.readyState = 1; w.onopen?.(); };
    up();
    await vi.advanceTimersByTimeAsync(300);
    const ids = s.getModel().history.map((i) => i.id);
    expect(ids).toHaveLength(3);
    const asked = vi.mocked(fetch).mock.calls.length;
    sockets.at(-1)!.readyState = 3;
    sockets.at(-1)!.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(sockets.length).toBeGreaterThan(1);
    up();
    await vi.advanceTimersByTimeAsync(300);
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(asked);
    expect(s.getModel().history.map((i) => i.id)).toEqual(ids);
    s.dispose();
  });

  it('a kept copy with the earlier conversations never loses them while they are read again', async () => {
    const { keepChatTranscript } = await import('../../dashboard/src/components/sleepy/super/superKept');
    const id = '6f1c2e9a-a001-4a5b-8c9d-0123456789c5';
    keepChatTranscript('demo', id, ['oldest', 'middle', 'newest'].map((t, i) => ({ kind: 'text', text: t, at: i + 1 })) as never);
    serve(() => ({ ms: LATE }));
    const s = await open(true, id);
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(LATE / 2);
      expect(texts(s)).toEqual(['oldest', 'middle', 'newest']);
    }
    await vi.advanceTimersByTimeAsync(LATE);
    expect(s.getModel().historyPending).toBeUndefined();
    s.dispose();
  });

  it('a history that does not come is said, never an empty chat; Retry brings it', async () => {
    let status = 500;
    serve(() => ({ ms: 0, status }));
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789c2');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.getModel()).toMatchObject({ historyPending: true, historyFailed: true });
    status = 200;
    s.retryHistory?.();
    expect(s.getModel().historyFailed).toBeUndefined();
    await vi.advanceTimersByTimeAsync(300);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest']);
    expect(s.getModel().historyPending).toBeUndefined();
    s.dispose();
  });

  it('an answer that hangs past the client\'s own deadline is said by 20 s, and lands when it comes', async () => {
    // The client gives a request up at 25 s: each read below ends in that, as in the app.
    let hang = true;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      const want = /[?&]session=([0-9a-f-]+)/.exec(String(url))?.[1] ?? HEAD;
      if (!hang) { resolve(new Response(JSON.stringify(pages[want]), { status: 200, headers: { 'Content-Type': 'application/json' } })); return; }
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })));
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789c3');
    await vi.advanceTimersByTimeAsync(20_100);
    expect(s.getModel()).toMatchObject({ historyPending: true, historyFailed: true });
    hang = false;
    await vi.advanceTimersByTimeAsync(7_000);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest']);
    expect(s.getModel().historyFailed).toBeUndefined();
    s.dispose();
  });

  it('a new answer shows over a kept copy as it comes; the kept earlier ones stay, once', async () => {
    const { keepChatTranscript } = await import('../../dashboard/src/components/sleepy/super/superKept');
    const id = '6f1c2e9a-a001-4a5b-8c9d-0123456789c7';
    keepChatTranscript('demo', id, [{ kind: 'text', text: 'oldest', at: 1 }, { kind: 'text', text: 'middle', at: 2 }] as never);
    serve(() => ({ ms: LATE }));
    const s = await open(true, id);
    await vi.advanceTimersByTimeAsync(LATE + 500);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest']);
    await vi.advanceTimersByTimeAsync(3 * LATE);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest']);
    s.dispose();
  });

  /** A kept copy of the earlier conversations, a first read out, and a socket that drops and comes
   *  back at `dropAt`: its replay answers `replayMs` later with `replay`. */
  async function reconnected(id: string, dropAt: number, replayMs: number, replay: unknown[]) {
    const { keepChatTranscript } = await import('../../dashboard/src/components/sleepy/super/superKept');
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor(url: string) { super(url); sockets.push(this); } });
    keepChatTranscript('demo', id, [{ kind: 'text', text: 'oldest', at: 1 }, { kind: 'text', text: 'middle', at: 2 }] as never);
    let heads = 0;
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>((resolve) => {
      const want = /[?&]session=([0-9a-f-]+)/.exec(String(url))?.[1];
      const again = !want && heads++ > 0;
      const body = again ? { ...pages[HEAD], items: replay } : pages[want ?? HEAD];
      setTimeout(() => resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })), again ? replayMs : LATE);
    })));
    const s = await open(true, id);
    const up = () => { const w = sockets.at(-1)!; w.readyState = 1; w.onopen?.(); };
    up();
    await vi.advanceTimersByTimeAsync(dropAt);
    sockets.at(-1)!.readyState = 3;
    sockets.at(-1)!.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(sockets.length).toBeGreaterThan(1);
    up();
    return s;
  }
  const NEWEST = { kind: 'text', text: 'newest', at: 3 };
  const SINCE = { kind: 'text', text: 'said since', at: 4 };

  it('a replay that lands just after the first late answer: each row once, the newer read kept (review 6da8bdd62)', async () => {
    // Asked at 7.5 s, answered at 9.1 s: inside the 250 ms the first answer (9 s) waits.
    const s = await reconnected('6f1c2e9a-a001-4a5b-8c9d-0123456789d1', 6_000, 1_600, [NEWEST, SINCE]);
    for (const ms of [1_550, 100, 300, LATE, LATE, LATE]) {
      await vi.advanceTimersByTimeAsync(ms);
      const now = texts(s);
      expect(now.slice(0, 2)).toEqual(['oldest', 'middle']);
      expect(new Set(now).size).toBe(now.length);
    }
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest', 'said since']);
    expect(s.getModel().historyPending).toBeUndefined();
    s.dispose();
  });

  it('a reconnect while the earlier conversations are read again keeps the kept ones on screen', async () => {
    const s = await reconnected('6f1c2e9a-a001-4a5b-8c9d-0123456789d2', LATE + 1_000, 100, [NEWEST, SINCE]);
    await vi.advanceTimersByTimeAsync(200);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest', 'said since']);
    await vi.advanceTimersByTimeAsync(3 * LATE);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest', 'said since']);
    s.dispose();
  });

  // ── One rule for which answer is the newer one: the read asked last (review 4fa856b74) ──
  const row = (text: string, at: number) => ({ kind: 'text', text, at });
  /** The current conversation's reads answer in the order they are ASKED, each `ms` after it; an
   *  earlier conversation's page takes `olderMs`. `drop()`: the socket goes and comes back 1.5 s later. */
  async function scripted(id: string, heads: { ms: number; body?: unknown; status?: number }[], olderMs: number, extra: Record<string, unknown> = {}, resume = true) {
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor(url: string) { super(url); sockets.push(this); } });
    let asked = 0;
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>((resolve) => {
      const want = /[?&]session=([0-9a-f-]+)/.exec(String(url))?.[1];
      const isHead = String(url).includes('/agent/chat-history') && !want;
      const a = isHead ? heads[Math.min(asked++, heads.length - 1)] : { ms: olderMs, body: extra[want ?? ''] ?? pages[want ?? ''] ?? { items: [] } };
      setTimeout(() => resolve(new Response(JSON.stringify(a.body ?? { error: 'busy' }), { status: a.status ?? 200, headers: { 'Content-Type': 'application/json' } })), a.ms);
    })));
    const s = await open(resume, id);
    const up = () => { const w = sockets.at(-1)!; w.readyState = 1; w.onopen?.(); };
    up();
    const drop = async () => {
      const n = sockets.length;
      sockets.at(-1)!.readyState = 3;
      sockets.at(-1)!.onclose?.({ code: 1006 });
      await vi.advanceTimersByTimeAsync(1500);
      expect(sockets.length).toBeGreaterThan(n);
      up();
    };
    const frame = (o: unknown) => sockets.at(-1)!.onmessage?.({ data: JSON.stringify(o) });
    const say = (text: string) => frame({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
    return { s, drop, say, frame };
  }

  it('a handoff during the first read\'s wait: the older conversation\'s late answer changes nothing', async () => {
    const B = '55555555-1111-4111-8111-111111111111';
    const { s, drop } = await scripted('6f1c2e9a-a001-4a5b-8c9d-0123456789e1', [
      { ms: LATE, body: pages[HEAD] },
      { ms: 100, body: { items: [row('fresh', 4)], session: B, older: HEAD } },
    ], 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await drop();
    await vi.advanceTimersByTimeAsync(4000);
    const all = ['oldest', 'middle', 'newest', 'fresh'];
    expect(texts(s)).toEqual(all);
    for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(1500); expect(texts(s)).toEqual(all); }
    expect(s.getModel().historyPending).toBeUndefined();
    s.dispose();
  });

  it('a kept tail that is written after a replay drew the chat never replaces it', async () => {
    const { keepChatTranscript } = await import('../../dashboard/src/components/sleepy/super/superKept');
    const id = '6f1c2e9a-a001-4a5b-8c9d-0123456789e2';
    const whole = [row('one', 1), row('two', 2), row('three', 3)];
    const { s, drop } = await scripted(id, [{ ms: LATE, body: { items: whole } }, { ms: 100, body: { items: whole } }], 0);
    await vi.advanceTimersByTimeAsync(1000);
    await drop();
    await vi.advanceTimersByTimeAsync(500);
    expect(texts(s)).toEqual(['one', 'two', 'three']);
    keepChatTranscript('demo', id, [row('three', 3)] as never);
    expect(texts(s)).toEqual(['one', 'two', 'three']);
    await vi.advanceTimersByTimeAsync(LATE);
    expect(texts(s)).toEqual(['one', 'two', 'three']);
    s.dispose();
  });

  it('a long conversation whose newest rows moved on: its own rows never jump above the earlier one', async () => {
    const span = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(`r${from + i}`, 10 + from + i));
    const { s, drop } = await scripted('6f1c2e9a-a001-4a5b-8c9d-0123456789e3', [
      { ms: 0, body: { items: span(0, 70), session: HEAD, older: P1 } },
      { ms: 0, body: { items: span(20, 90), session: HEAD, older: P1 } },
    ], 0);
    await vi.advanceTimersByTimeAsync(400);
    s.loadOlderHistory?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(texts(s).slice(0, 2)).toEqual(['middle', 'r0']);
    await drop();
    await vi.advanceTimersByTimeAsync(400);
    expect(texts(s).slice(0, 2)).toEqual(['middle', 'r20']);
    expect(texts(s).at(-1)).toBe('r89');
    s.dispose();
  });

  it('a replay still waiting for the earlier conversations never goes back over a newer answer', async () => {
    const { s, drop, say } = await scripted('6f1c2e9a-a001-4a5b-8c9d-0123456789e4', [
      { ms: 3000, status: 500 },
      { ms: 1400, body: { items: [row('newest', 3)], session: HEAD, older: P1 } },
      { ms: 100, body: { items: [row('newest', 3), row('line', Date.now() + 5000)], session: HEAD, older: P1 } },
    ], LATE);
    await vi.advanceTimersByTimeAsync(500);
    await drop();
    say('line');
    await vi.advanceTimersByTimeAsync(3500);
    expect(texts(s)).toEqual(['newest', 'line']);
    await vi.advanceTimersByTimeAsync(3 * LATE);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest', 'line']);
    s.dispose();
  });

  it('live words of a fresh chat, then a handoff while the socket was away: once, in order', async () => {
    const { s, drop, say } = await scripted('6f1c2e9a-a001-4a5b-8c9d-0123456789e6', [{ ms: 100, body: pages[HEAD] }],
      1000, { [P1]: { items: [row('middle', 2)], session: P1 } }, false);
    await vi.advanceTimersByTimeAsync(100);
    say('middle');
    await drop();
    await vi.advanceTimersByTimeAsync(600);
    expect(texts(s)).toEqual(['middle']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(texts(s)).toEqual(['middle', 'newest']);
    s.dispose();
  });

  it('a kept copy older than a long conversation\'s answer never puts its rows above the earlier one', async () => {
    const { keepChatTranscript } = await import('../../dashboard/src/components/sleepy/super/superKept');
    const id = '6f1c2e9a-a001-4a5b-8c9d-0123456789e7';
    const span = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(`r${from + i}`, 10 + from + i));
    keepChatTranscript('demo', id, span(50, 70) as never);
    const { s, drop } = await scripted(id, [{ ms: LATE, body: { items: span(60, 130), session: HEAD, older: P1 } }, { ms: 100, body: { items: span(60, 130), session: HEAD, older: P1 } }], 0);
    await vi.advanceTimersByTimeAsync(1000);
    await drop();
    await vi.advanceTimersByTimeAsync(500);
    expect(texts(s)[0]).toBe('r60');
    s.loadOlderHistory?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(texts(s).slice(0, 2)).toEqual(['middle', 'r60']);
    s.dispose();
  });

  it('words written while the first answer is late, and in it, show once', async () => {
    const { s, say } = await scripted('6f1c2e9a-a001-4a5b-8c9d-0123456789e5', [
      { ms: LATE, body: { items: [row('before', 1), row('merhaba', Date.now() + 2000)] } },
    ], 0);
    await vi.advanceTimersByTimeAsync(2000);
    say('merhaba');
    await vi.advanceTimersByTimeAsync(LATE);
    expect(texts(s)).toEqual(['before', 'merhaba']);
    s.dispose();
  });

  it('his words written into a running turn while the first answer is late stay on screen, once', async () => {
    const at = Date.now() + 2000;
    const t1 = { kind: 'tool', toolUseId: 't1', name: 'Bash', input: {}, status: 'done', at };
    const { s, drop, say, frame } = await scripted('6f1c2e9a-a001-4a5b-8c9d-0123456789e8', [
      { ms: LATE, body: { items: [row('old', 1), row('working', at), t1] } },
      { ms: 100, body: { items: [row('old', 1), row('working', at), t1, { kind: 'user', text: 'use the other file', at }] } },
    ], 0);
    await vi.advanceTimersByTimeAsync(2000);
    say('working');
    s.busy = true;
    expect(s.steer('use the other file')).toBe(true);
    frame({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } });
    const rows = () => [...s.getModel().history, ...s.getModel().items].map((it) => (it.kind === 'tool' ? it.toolUseId : 'text' in it ? it.text : it.kind));
    expect(rows()).toEqual(['working', 'use the other file', 't1']);
    await vi.advanceTimersByTimeAsync(LATE);
    expect(rows()).toEqual(['old', 'working', 't1', 'use the other file']);
    await drop();
    await vi.advanceTimersByTimeAsync(500);
    expect(rows()).toEqual(['old', 'working', 't1', 'use the other file']);
    s.dispose();
  });

  it('a kept copy that ends partway through an earlier conversation is completed in order', async () => {
    const { keepChatTranscript } = await import('../../dashboard/src/components/sleepy/super/superKept');
    const id = '6f1c2e9a-a001-4a5b-8c9d-0123456789c9';
    const row = (text: string, at: number) => ({ kind: 'text', text, at });
    const was = pages[P1];
    pages[P1] = { items: [row('middle', 2), row('middle end', 2.5)], session: P1, older: P2 };
    keepChatTranscript('demo', id, [row('oldest', 1), row('middle', 2)] as never);
    serve(() => ({ ms: LATE }));
    const s = await open(true, id);
    await vi.advanceTimersByTimeAsync(LATE + 500);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest']);
    await vi.advanceTimersByTimeAsync(LATE);
    expect(texts(s)).toEqual(['oldest', 'middle', 'middle end', 'newest']);
    await vi.advanceTimersByTimeAsync(LATE);
    expect(texts(s)).toEqual(['oldest', 'middle', 'middle end', 'newest']);
    pages[P1] = was;
    s.dispose();
  });

  it('live words said before a handoff show once when the fresh conversation is still empty', async () => {
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor(url: string) { super(url); sockets.push(this); } });
    const NEXT = '44444444-1111-4111-8111-111111111111';
    const was = pages[HEAD];
    serve(() => ({ ms: 0 }));
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789ca');
    const up = () => { const w = sockets.at(-1)!; w.readyState = 1; w.onopen?.(); };
    up();
    await vi.advanceTimersByTimeAsync(300);
    sockets[0].onmessage?.({ data: JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'said live' }] } }) });
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest', 'said live']);
    // The handoff: the pane's current page is the fresh, still empty conversation.
    const before = { items: [{ kind: 'text', text: 'newest', at: 3 }, { kind: 'text', text: 'said live', at: 4 }], session: HEAD, older: P1 };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const want = /[?&]session=([0-9a-f-]+)/.exec(String(url))?.[1];
      const body = !want ? { items: [], session: NEXT, older: HEAD } : want === HEAD ? before : pages[want];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    sockets.at(-1)!.readyState = 3;
    sockets.at(-1)!.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1500);
    up();
    await vi.advanceTimersByTimeAsync(300);
    s.loadOlderHistory?.();
    await vi.advanceTimersByTimeAsync(300);
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest', 'said live']);
    pages[HEAD] = was;
    s.dispose();
  });

  it('a repeated word written while a failed read is asked again stays on screen', async () => {
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends FakeWebSocket { constructor(url: string) { super(url); sockets.push(this); } });
    let status = 500;
    serve(() => ({ ms: 0, status }));
    const s = await open(true, '6f1c2e9a-a001-4a5b-8c9d-0123456789c8');
    await vi.advanceTimersByTimeAsync(100);
    sockets[0].readyState = 1;
    sockets[0].onopen?.();
    sockets[0].onmessage?.({ data: JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'newest' }] } }) });
    status = 200;
    await vi.advanceTimersByTimeAsync(3000);
    // The transcript's 'newest' is an old one: the live one is not it.
    expect(texts(s)).toEqual(['oldest', 'middle', 'newest', 'newest']);
    s.dispose();
  });
});
