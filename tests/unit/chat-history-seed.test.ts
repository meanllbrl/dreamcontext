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
