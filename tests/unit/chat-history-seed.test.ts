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

async function open(resume: boolean) {
  const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
  return createChatSession('demo', false, () => {}, '6f1c2e9a-a001-4a5b-8c9d-0123456789ab', resume, '', '', '', '', false, 'basic', '', '', null, '');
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

  it('an empty transcript is a seed too (Mutation: cleared only when items came)', async () => {
    const s = await open(true);
    await vi.advanceTimersByTimeAsync(0);
    release([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getModel().historyPending).toBeUndefined();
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
  function memStorage(seed: Record<string, string> = {}) {
    const m = new Map(Object.entries(seed));
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m };
  }

  it('the kept tail shows at once, still pending; the server answer replaces it and is kept', async () => {
    const store = memStorage({ ['dreamcontext:kept:super-transcript:demo:main']: JSON.stringify({ claudeId: CID, items: [{ kind: 'text', text: 'kept answer', ts: 1 }] }) });
    vi.stubGlobal('localStorage', store);
    const s = await openSuper();
    expect(s.getModel().history.length).toBe(1);
    expect(s.getModel().historyPending).toBe(true);
    release([{ kind: 'text', text: 'server one', ts: 2 }, { kind: 'text', text: 'server two', ts: 3 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getModel().history.length).toBe(2);
    expect(s.getModel().historyPending).toBeUndefined();
    expect(JSON.parse(store.m.get('dreamcontext:kept:super-transcript:demo:main') ?? '{}').items).toHaveLength(2);
    s.dispose();
  });

  it('another project\'s or an older conversation\'s kept tail is never drawn', async () => {
    vi.stubGlobal('localStorage', memStorage({ ['dreamcontext:kept:super-transcript:other:main']: JSON.stringify({ claudeId: CID, items: [{ kind: 'text', text: 'not mine', ts: 1 }] }), ['dreamcontext:kept:super-transcript:demo:main']: JSON.stringify({ claudeId: 'an-older-session', items: [{ kind: 'text', text: 'old', ts: 1 }] }) }));
    const s = await openSuper();
    expect(s.getModel().history.length).toBe(0);
    s.dispose();
  });
});
