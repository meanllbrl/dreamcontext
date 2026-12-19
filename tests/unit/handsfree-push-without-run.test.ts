// Owner 2026-12-17: "uygulamadan dışarıdayken hiçbir bildirim telefonuma gelmiyor". The phone link
// left hands-free on 12 Dec, but the iOS notification stayed hands-free's, so with hands-free off
// nothing reached a phone whose app was in the background. Now: the app in front gets the notch
// in-app only; the app away (background, closed) gets the iOS notification, hands-free on or off.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onChatChange, registerChat } from '../../src/lib/assistant/chat-registry.js';
import { PushNotifier, phonePushVaults, type PushPayload } from '../../src/lib/handsfree/mac/push-notifier.js';
import { PushStore } from '../../src/lib/handsfree/mac/push-store.js';
import { PhoneFront } from '../../src/lib/handsfree/mac/phone-front.js';

const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const PHONE = 'a'.repeat(64);
const CONV = '11111111-2222-4333-8444-555555555555';

let dir: string;
let sent: PushPayload[];
let front: PhoneFront;
let stop: () => void;
let pending: Promise<unknown>[];
let run: string[];
let carried: string[];
let seq = 0;

const settle = async () => { await Promise.all(pending); pending = []; await new Promise((r) => setTimeout(r, 0)); };
function finishedTurn(vault = 'proj'): void {
  const h = registerChat({ sessionId: `s-norun-${++seq}`, conversationId: CONV, vault, mode: 'basic' });
  h.userSent('go');
  h.observe({ type: 'result', subtype: 'success' });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'push-norun-'));
  const store = new PushStore({ dir });
  store.put(PHONE, { endpoint: 'https://web.push.apple.com/phone', keys: KEYS });
  sent = [];
  pending = [];
  run = [];
  carried = ['proj'];
  front = new PhoneFront({ setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>, clearTimer: () => {} });
  const n = new PushNotifier({
    // As handsfree-mac.ts wires it.
    exposed: () => phonePushVaults(run, carried),
    inAppVaults: () => carried,
    store: () => store,
    deviceValid: (h) => h === PHONE,
    showingDevice: () => null,
    front,
    send: async (_sub, payload) => { sent.push(payload); return { ok: true, status: 201, gone: false }; },
  });
  stop = onChatChange((c) => { pending.push(n.onChange(c)); });
});
afterEach(() => { stop(); rmSync(dir, { recursive: true, force: true }); });

describe('phonePushVaults', () => {
  it('is the projects the phone carries plus a run\'s own, once each', () => {
    expect(phonePushVaults([], ['a', 'b'])).toEqual(['a', 'b']);
    expect(phonePushVaults(['b', 'c'], ['a', 'b'])).toEqual(['b', 'c', 'a']);
    expect(phonePushVaults([], [])).toEqual([]);
  });
});

describe('hands-free off, phone paired', () => {
  it('app away: the finished turn becomes an iOS notification', async () => {
    finishedTurn();
    await settle();
    expect(sent.map((p) => p.kind)).toEqual(['turn']);
  });

  it('app in front: in-app only, no iOS notification on top of it', async () => {
    front.beat(PHONE);
    finishedTurn();
    await settle();
    expect(sent).toEqual([]);
    expect(front.beat(PHONE)).toHaveLength(1);
  });

  it('a project the phone does not carry pushes nothing', async () => {
    finishedTurn('other');
    await settle();
    expect(sent).toEqual([]);
  });

  it('no phone link at all (nothing carried, no run): nothing pushes', async () => {
    carried = [];
    finishedTurn();
    await settle();
    expect(sent).toEqual([]);
  });
});
