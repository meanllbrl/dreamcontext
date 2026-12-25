// Mac mode, client side of AC8: automatic reconnects are PASSIVE, a 4409 never shuts the screen
// out (owner 2026-12-20: both devices write to one chat; the server joins a second screen as a
// peer), and on the phone surface a restore is passive and a 4401 goes to the login page.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static all: FakeWebSocket[] = [];
  readonly OPEN = 1;
  readyState = 0;
  url: string;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(url: string) { this.url = url; FakeWebSocket.all.push(this); }
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  drop(code: number) { this.readyState = 3; this.onclose?.({ code }); }
}

const win = new EventTarget() as EventTarget & Record<string, unknown>;
const assign = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.all = [];
  assign.mockReset();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('window', win);
  vi.stubGlobal('location', { protocol: 'https:', host: 'quiet-lake-1234.trycloudflare.com', assign });
  vi.stubGlobal('document', {
    createElement: () => ({ className: '', remove() {}, style: {}, appendChild() {} }),
    addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', querySelector: () => null,
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ messages: [], items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
});

afterEach(async () => {
  const { setPhoneSurfaceForTests } = await import('../../dashboard/src/lib/phoneSurface');
  setPhoneSurfaceForTests(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(resume: boolean, reattach: '' | '1' | 'passive' = '') {
  const { createChatSession } = await import('../../dashboard/src/components/sleepy/chatSession');
  const s = createChatSession('demo', false, () => {}, '6f1c2e9a-a001-4a5b-8c9d-0123456789ab', resume, '', '', '', '', false, 'basic', '', '', null, reattach);
  return s;
}

describe('chat client takeover (AC8)', () => {
  it('a dropped socket reconnects PASSIVELY (never evicting a live holder)', async () => {
    const s = await open(false);
    FakeWebSocket.all[0].open();
    FakeWebSocket.all[0].drop(1006);
    await vi.advanceTimersByTimeAsync(1100);
    expect(FakeWebSocket.all).toHaveLength(2);
    expect(FakeWebSocket.all[1].url).toMatch(/[?&]reattach=passive(&|$)/);
    expect(FakeWebSocket.all[1].url).toMatch(/[?&]resume=6f1c2e9a/);
    s.dispose();
  });

  it('a chat joined before the phone read its roster reconnects, and says it runs, on the settings told to it after', async () => {
    const s = await open(true, '1');
    FakeWebSocket.all[0].open();
    s.adoptLaunch({ bypass: true, mode: 'develop', agent: 'doc', model: 'opus', effort: 'medium', account: 'acc-2' });
    expect(s).toMatchObject({ bypass: true, mode: 'develop', agent: 'doc', model: 'opus', effort: 'medium', accountId: 'acc-2' });
    expect(FakeWebSocket.all).toHaveLength(1); // the running process is not touched
    FakeWebSocket.all[0].drop(1006);
    await vi.advanceTimersByTimeAsync(1100);
    const q = new URL(FakeWebSocket.all[1].url).searchParams;
    expect(Object.fromEntries(['bypass', 'mode', 'chatAgent', 'model', 'effort', 'account', 'reattach'].map((k) => [k, q.get(k)])))
      .toEqual({ bypass: '1', mode: 'develop', chatAgent: 'doc', model: 'opus', effort: 'medium', account: 'acc-2', reattach: 'passive' });
    s.dispose();
  });

  it('a 4409 never shuts the screen out: no banner, the pane stays usable and reconnects passively', async () => {
    const s = await open(false);
    FakeWebSocket.all[0].open();
    FakeWebSocket.all[0].drop(4409);
    expect('takenOver' in s).toBe(false);
    expect(s.status).toBe('connecting');
    await vi.advanceTimersByTimeAsync(1100);
    expect(FakeWebSocket.all).toHaveLength(2);
    expect(FakeWebSocket.all[1].url).toMatch(/[?&]reattach=passive(&|$)/);
    s.dispose();
  });

  it('a plain resume (a respawn: account, mode, Resume) never reattaches, on any surface; an explicit tap sends reattach=1', async () => {
    const { setPhoneSurfaceForTests } = await import('../../dashboard/src/lib/phoneSurface');
    setPhoneSurfaceForTests('mac');
    const r = await open(true);
    expect(FakeWebSocket.all[0].url).not.toMatch(/reattach=/);
    r.dispose();
    FakeWebSocket.all = [];
    setPhoneSurfaceForTests(null);
    const a = await open(true);
    expect(FakeWebSocket.all[0].url).not.toMatch(/reattach=/);
    a.dispose();
    const b = await open(true, '1');
    expect(FakeWebSocket.all[1].url).toMatch(/[?&]resume=.*&reattach=1/);
    b.dispose();
  });

  it('a roster restore opens passive; on the Mac phone surface a 4401 goes to the login page', async () => {
    const { setPhoneSurfaceForTests } = await import('../../dashboard/src/lib/phoneSurface');
    setPhoneSurfaceForTests('mac');
    const s = await open(true, 'passive');
    expect(FakeWebSocket.all[0].url).toMatch(/[?&]reattach=passive(&|$)/);
    FakeWebSocket.all[0].open();
    FakeWebSocket.all[0].drop(4401);
    expect(assign).toHaveBeenCalledWith('/login?revoked=1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
    s.dispose();
  });

  it('on the Mac phone surface a 4411 (Return, the auto-close) reloads into the off page, never the login page, and stops reconnecting', async () => {
    const { setPhoneSurfaceForTests } = await import('../../dashboard/src/lib/phoneSurface');
    const { MAC_CLOSE_MODE_ENDED } = await import('../../dashboard/src/components/handsfree/macContract');
    setPhoneSurfaceForTests('mac');
    const reload = vi.fn();
    vi.stubGlobal('location', { protocol: 'https:', host: 'quiet-lake-1234.trycloudflare.com', assign, reload });
    const s = await open(true, 'passive');
    FakeWebSocket.all[0].open();
    FakeWebSocket.all[0].drop(MAC_CLOSE_MODE_ENDED);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
    s.dispose();
  });

  it('on the Mac phone surface a 4410 (a Super mirror ended: decide again) reconnects, it does not reload', async () => {
    const { setPhoneSurfaceForTests } = await import('../../dashboard/src/lib/phoneSurface');
    setPhoneSurfaceForTests('mac');
    const reload = vi.fn();
    vi.stubGlobal('location', { protocol: 'https:', host: 'quiet-lake-1234.trycloudflare.com', assign, reload });
    const s = await open(true, 'passive');
    FakeWebSocket.all[0].open();
    FakeWebSocket.all[0].drop(4410);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(FakeWebSocket.all.length).toBeGreaterThan(1);
    s.dispose();
  });
});

describe('the backoff climbs through an open-then-drop loop (2026-10-23)', () => {
  /** Drop the newest socket right after it opened, and measure how long until the next one. */
  async function waitForNext(): Promise<number> {
    const before = FakeWebSocket.all.length;
    let waited = 0;
    while (FakeWebSocket.all.length === before && waited < 60_000) { await vi.advanceTimersByTimeAsync(100); waited += 100; }
    return waited;
  }
  const last = () => FakeWebSocket.all[FakeWebSocket.all.length - 1];

  it('open-then-drop climbs 1 → 2 → 5 s instead of retrying every second', async () => {
    const s = await open(false);
    last().open(); last().drop(1005);
    expect(await waitForNext()).toBe(1000);
    last().open(); last().drop(1005);
    expect(await waitForNext()).toBe(2000);
    last().open(); last().drop(1005);
    expect(await waitForNext()).toBe(5000);
    s.dispose();
  });

  it('an open that lasts 5 s resets the ladder; a drop before 5 s cancels the reset', async () => {
    const { STABLE_OPEN_MS } = await import('../../dashboard/src/components/sleepy/chatSession');
    expect(STABLE_OPEN_MS).toBe(5000);
    const s = await open(false);
    last().open(); last().drop(1005);
    expect(await waitForNext()).toBe(1000);
    last().open(); last().drop(1005);
    expect(await waitForNext()).toBe(2000);
    last().open();
    await vi.advanceTimersByTimeAsync(4900);
    last().drop(1005);   // 4.9 s: not stable yet
    expect(await waitForNext()).toBe(5000);
    last().open();
    await vi.advanceTimersByTimeAsync(5000);
    last().drop(1005);   // stable: back to the first rung
    expect(await waitForNext()).toBe(1000);
    s.dispose();
  });

});

