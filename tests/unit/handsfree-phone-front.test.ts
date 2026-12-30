// Owner 2026-12-11: while the phone app is in front a notice arrives IN the app, never as an iOS
// notification on top of it; in the background (or a beat gone stale) the iOS notification stays.
// Driven through the real chat registry and the real PushNotifier, with a fake push service.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onChatChange, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { PushNotifier, type PushPayload } from '../../src/lib/handsfree/mac/push-notifier.js';
import { PushStore } from '../../src/lib/handsfree/mac/push-store.js';
import { PHONE_FRONT_TTL_MS, PhoneFront } from '../../src/lib/handsfree/mac/phone-front.js';
import { beatBelieved, NOTCH_STATE_TTL_MS } from '../../src/lib/notch-state.js';

const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const PHONE = 'a'.repeat(64);
const IPAD = 'b'.repeat(64);
const CONV = '11111111-2222-4333-8444-555555555555';

let dir: string;
let store: PushStore;
let sent: Array<{ endpoint: string; payload: PushPayload }>;
let showing: string | null;
let now: number;
let timers: Array<{ fn: () => void; at: number; live: boolean }>;
let front: PhoneFront;
let stop: () => void;
let pending: Promise<unknown>[];
let seq = 0;

const settle = async () => { await Promise.all(pending); pending = []; await new Promise((r) => setTimeout(r, 0)); };
/** Move the fake clock and fire the timers that came due. */
const advance = async (ms: number) => {
  now += ms;
  for (const t of timers) if (t.live && t.at <= now) { t.live = false; t.fn(); }
  await settle();
};
function finishedTurn(): ChatHandle {
  const h = registerChat({ sessionId: `s-front-${++seq}`, conversationId: CONV, vault: 'proj', mode: 'basic' });
  h.userSent('go');
  h.observe({ type: 'result', subtype: 'success' });
  return h;
}
const pushedTo = () => sent.map((s) => s.endpoint).sort();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'phone-front-'));
  store = new PushStore({ dir });
  store.put(PHONE, { endpoint: 'https://web.push.apple.com/phone', keys: KEYS });
  store.put(IPAD, { endpoint: 'https://web.push.apple.com/ipad', keys: KEYS });
  sent = [];
  showing = null;
  now = 1_000_000;
  timers = [];
  pending = [];
  front = new PhoneFront({
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, at: now + ms, live: true }; timers.push(t); return t as unknown as ReturnType<typeof setTimeout>; },
    clearTimer: (t) => { (t as unknown as { live: boolean }).live = false; },
  });
  const n = new PushNotifier({
    exposed: () => ['proj'],
    store: () => store,
    deviceValid: (h) => h === PHONE || h === IPAD,
    showingDevice: () => showing,
    front,
    now: () => now,
    send: async (sub, payload) => { sent.push({ endpoint: sub.endpoint, payload }); return { ok: true, status: 201, gone: false }; },
  });
  stop = onChatChange((c) => { pending.push(n.onChange(c)); });
});
afterEach(() => { stop(); rmSync(dir, { recursive: true, force: true }); });

describe('phone app in front: in-app, not iOS', () => {
  it('a device in front gets no push; the event waits for its next beat, in the push payload shape', async () => {
    front.beat(PHONE);
    finishedTurn();
    await settle();
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad']);
    const got = front.beat(PHONE);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'turn', vault: 'proj', conversationId: CONV, body: 'Turn finished' });
    expect(got[0].url).toContain('open=');
    // Drawn and acked on the next ask: nothing falls back to iOS later.
    expect(front.beat(PHONE, got[0].id)).toEqual([]);
    await advance(PHONE_FRONT_TTL_MS + 1);
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad']);
  });

  it('knows which thread the phone in front shows, until it leaves the thread or the app', () => {
    const ref = 'proj:scout:2026-12-06T10:00:00.000Z';
    front.beat(PHONE, null, ref);
    expect(front.readerOf(ref)).toBe(PHONE);
    expect(front.readerOf('proj:scout:2026-12-07T10:00:00.000Z')).toBeNull();
    front.beat(PHONE);
    expect(front.readerOf(ref)).toBeNull();
    front.beat(PHONE, null, ref);
    front.away(PHONE);
    expect(front.readerOf(ref)).toBeNull();
    front.beat(PHONE, null, ref);
    now += PHONE_FRONT_TTL_MS + 1;
    expect(front.readerOf(ref)).toBeNull();
  });

  it('a device in the background (never beat) gets the iOS notification as before', async () => {
    finishedTurn();
    await settle();
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad', 'https://web.push.apple.com/phone']);
  });

  it('a stale beat (frozen or killed app) counts as away: push', async () => {
    front.beat(PHONE);
    now += PHONE_FRONT_TTL_MS + 1;
    finishedTurn();
    await settle();
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad', 'https://web.push.apple.com/phone']);
  });

  it('hidden ("away") is away at once, and a notice it had not taken goes to iOS then', async () => {
    front.beat(PHONE);
    finishedTurn();
    await settle();
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad']);
    expect(front.away(PHONE)).toBe(1);
    await settle();
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad', 'https://web.push.apple.com/phone']);
    // And the next one pushes straight away.
    finishedTurn();
    await settle();
    expect(sent.filter((s) => s.endpoint.endsWith('/phone'))).toHaveLength(2);
  });

  it('never none: a queued notice not taken within the lease falls back to the iOS notification', async () => {
    front.beat(PHONE);
    finishedTurn();
    await settle();
    await advance(PHONE_FRONT_TTL_MS + 1);
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad', 'https://web.push.apple.com/phone']);
  });

  it('the chat on screen gets neither a push nor an in-app notice', async () => {
    front.beat(PHONE);
    showing = PHONE;
    finishedTurn();
    await settle();
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad']);
    expect(front.beat(PHONE)).toEqual([]);
  });

  it('a device in front without a push subscription still gets the in-app notice', async () => {
    store.remove(PHONE);
    front.beat(PHONE);
    finishedTurn();
    await settle();
    expect(front.beat(PHONE)).toHaveLength(1);
    await advance(PHONE_FRONT_TTL_MS + 1);
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad']);
  });

  it('the owner question counts an in-front device as reached', async () => {
    front.beat(PHONE);
    const n = new PushNotifier({
      exposed: () => ['proj'], store: () => store, deviceValid: () => true, showingDevice: () => null, front,
      send: async (sub, payload) => { sent.push({ endpoint: sub.endpoint, payload }); return { ok: true, status: 201, gone: false }; },
    });
    const r = n.pushOwnerQuestion({ vault: 'proj', sessionId: 'sup', key: 'q1', title: 'Super Agent', body: 'Hangisi?' });
    await r.done;
    expect(r.targeted).toBe(2);
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad']);
    expect(front.beat(PHONE)[0]).toMatchObject({ kind: 'question', title: 'Super Agent', body: 'Hangisi?' });
  });
});

describe('never lost: handed out until acked', () => {
  it('an answer lost on the way (never acked) is handed out again, then falls back to iOS after the lease', async () => {
    front.beat(PHONE);
    finishedTurn();
    await settle();
    const first = front.beat(PHONE);
    expect(first).toHaveLength(1);
    // The answer never reached the phone: the next ask carries no ack, the event comes again.
    expect(front.beat(PHONE).map((e) => e.id)).toEqual([first[0].id]);
    await advance(PHONE_FRONT_TTL_MS + 1);
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad', 'https://web.push.apple.com/phone']);
  });

  it('hidden while the answer was on its way: the unacked notice goes to iOS at once', async () => {
    front.beat(PHONE);
    finishedTurn();
    await settle();
    expect(front.beat(PHONE)).toHaveLength(1);
    expect(front.away(PHONE)).toBe(1);
    await settle();
    expect(pushedTo()).toEqual(['https://web.push.apple.com/ipad', 'https://web.push.apple.com/phone']);
  });

  it('an ask that was already on its way when the app said away does not bring it back to front', async () => {
    front.beat(PHONE);
    front.away(PHONE);
    now += 200;
    front.beat(PHONE);
    expect(front.inFront(PHONE)).toBe(false);
    now += 2_000;
    front.beat(PHONE);
    expect(front.inFront(PHONE)).toBe(true);
  });

  it('an ack covers only the ids it names: a newer notice stays', async () => {
    front.beat(PHONE);
    finishedTurn();
    await settle();
    const [a] = front.beat(PHONE);
    finishedTurn();
    await settle();
    const left = front.beat(PHONE, a.id);
    expect(left).toHaveLength(1);
    expect(left[0].id).toBeGreaterThan(a.id);
  });
});

describe('the shared beat rule (Mac notch and phone)', () => {
  it('believes a beat only inside its lease and never from the future', () => {
    expect(beatBelieved(100, 100 + NOTCH_STATE_TTL_MS, NOTCH_STATE_TTL_MS)).toBe(true);
    expect(beatBelieved(100, 101 + NOTCH_STATE_TTL_MS, NOTCH_STATE_TTL_MS)).toBe(false);
    expect(beatBelieved(100_000, 50_000, NOTCH_STATE_TTL_MS)).toBe(false);
    expect(beatBelieved(Number.NaN, 0, NOTCH_STATE_TTL_MS)).toBe(false);
  });
});

// Owner 2026-12-13: "Ben uygulama içindeyken neden bildirim almiyorum" (hands-free was off).
describe('hands-free off: the app in front still gets the notice, nothing is pushed', () => {
  let off: () => void;
  let notifier: PushNotifier;
  let missed: number;
  beforeEach(() => {
    stop();
    missed = 0;
    notifier = new PushNotifier({
      exposed: () => [],
      inAppVaults: () => ['proj'],
      inAppMissed: () => { missed++; },
      store: () => store,
      deviceValid: (h) => h === PHONE || h === IPAD,
      showingDevice: () => showing,
      front,
      now: () => now,
      send: async (sub, payload) => { sent.push({ endpoint: sub.endpoint, payload }); return { ok: true, status: 201, gone: false }; },
    });
    off = onChatChange((c) => { pending.push(notifier.onChange(c)); });
  });
  afterEach(() => off());

  it('queues in-app for the front app, with no push to any device, even when never acked', async () => {
    front.beat(PHONE);
    finishedTurn();
    await settle();
    expect(front.beat(PHONE)).toHaveLength(1);
    front.away(PHONE);
    await settle();
    await advance(PHONE_FRONT_TTL_MS + 1);
    expect(sent).toEqual([]);
    // Never taken: said once, so what Telegram held back can go there.
    expect(missed).toBe(1);
  });

  it('nothing for the chat on screen, for an app in the background, or for a project the phone does not carry', async () => {
    finishedTurn();
    await settle();
    expect(front.beat(PHONE)).toEqual([]);
    showing = PHONE;
    finishedTurn();
    await settle();
    expect(front.beat(PHONE)).toEqual([]);
    showing = null;
    expect(notifier.pushThreadPriority({ vault: 'other', author: 'A' }).targeted).toBe(0);
    expect(sent).toEqual([]);
  });

  it('the Super question reaches the front app; with no app in front it targets nobody', async () => {
    const q = { vault: 'proj', sessionId: 's-super', title: 'Super Agent asks', body: 'Which?' };
    expect(notifier.pushOwnerQuestion({ ...q, key: 'super-ask:1' }).targeted).toBe(0);
    front.beat(PHONE);
    expect(notifier.pushOwnerQuestion({ ...q, key: 'super-ask:2' }).targeted).toBe(1);
    expect(front.beat(PHONE)).toHaveLength(1);
    await settle();
    expect(sent).toEqual([]);
  });
});
