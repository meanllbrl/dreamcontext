// Owner 2026-12-22: "I work entirely on the computer and everything still arrives on my phone".
// While he is at the Mac the phone gets no iOS notification; what is still open and unseen follows
// him, once, when he leaves. Real chat registry, real PushNotifier, real phone-front; a fake push
// service, a fake clock and a fake "is he at the Mac".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getChat, isBackgroundStep, onChatChange, registerChat } from '../../src/lib/assistant/chat-registry.js';
import { AT_MAC_IDLE_MS, parseMacActivity, type MacActivity } from '../../src/lib/handsfree/mac/at-mac.js';
import { PushNotifier, type PushPayload } from '../../src/lib/handsfree/mac/push-notifier.js';
import { watchMacSleep } from '../../src/lib/handsfree/mac/sleep-watch.js';
import { PushStore } from '../../src/lib/handsfree/mac/push-store.js';
import { PhoneFront } from '../../src/lib/handsfree/mac/phone-front.js';
import { lookedAtSince, setLastInputProbe, setPresence } from '../../src/lib/assistant/notch-inbox.js';
import { chatAnswersPhone, noteChatChannel, noteRefChannel, resetOwnerChannels } from '../../src/lib/owner-channel.js';
import { announceOwnerHead, setOwnerQuestionSinks, type OwnerQuestionPush } from '../../src/lib/super/owner-question.js';

const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const PHONE = 'a'.repeat(64);

let dir: string;
let store: PushStore;
let sent: PushPayload[];
let service: 'ok' | 'down' | 'gone';
let front: PhoneFront;
let expire: Array<() => void>;
let n: PushNotifier;
let stop: () => void;
let pending: Promise<unknown>[];
let mac: MacActivity | null;
let clock: number;
let seq = 0;
let minute = 0;

const here = (): void => { mac = { atMac: true, lastInputAt: clock }; };
const gone = (): void => { mac = { atMac: false, lastInputAt: clock - AT_MAC_IDLE_MS }; };
const settle = async () => { await Promise.all(pending); pending = []; };
const kinds = () => sent.map((p) => p.kind);

function chat(vault = 'proj') {
  const sessionId = `s-atmac-${++seq}`;
  const h = registerChat({ sessionId, conversationId: `c-${seq}`, vault, mode: 'basic' });
  return {
    sessionId,
    finish: () => { h.userSent('go'); h.observe({ type: 'result', subtype: 'success' }); },
    ask: (id: string, tool = 'AskUserQuestion') => {
      h.userSent('go');
      h.observe({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, input: tool === 'AskUserQuestion' ? { questions: [{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] } : { command: 'ls' } } });
    },
    answer: (id: string) => h.answered(id),
    h,
  };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), 'push-atmac-'));
  store = new PushStore({ dir });
  store.put(PHONE, { endpoint: 'https://web.push.apple.com/phone', keys: KEYS });
  service = 'ok';
  sent = []; pending = []; expire = [];
  // Each test a minute later: what an earlier one looked at is before its notices.
  clock = Date.now() + ++minute * 60_000;
  here();
  front = new PhoneFront({ setTimer: (fn) => { expire.push(fn); return 0 as unknown as ReturnType<typeof setTimeout>; }, clearTimer: () => {} });
  n = new PushNotifier({
    exposed: () => ['proj', 'other'], inAppVaults: () => ['proj', 'other'], store: () => store,
    deviceValid: (h) => h === PHONE, showingDevice: () => null, front,
    macActivity: () => mac, pollMacActivity: async () => mac,
    seenOnMac: (w, since, input) => lookedAtSince(w, since, input, clock),
    answersPhone: (sid) => chatAnswersPhone(sid, null),
    setTimer: () => ({ unref() {} }) as unknown as ReturnType<typeof setTimeout>,
    now: () => clock,
    send: async (_s, p) => {
      if (service !== 'ok') return { ok: false, status: service === 'gone' ? 410 : null, gone: service === 'gone' };
      sent.push(p); return { ok: true, status: 201, gone: false }; },
  });
  stop = onChatChange((c) => { pending.push(n.onChange(c)); });
});
afterEach(() => {
  setLastInputProbe(null); stop(); setPresence('w', null); resetOwnerChannels(); vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('1. he is at the Mac: no iOS notification, whatever the kind', () => {
  it('turn, question, permission, Threads priority, an agent question and notify --owner all wait', async () => {
    chat().finish();
    chat().ask('q1');
    chat().ask('p1', 'Bash');
    await settle();
    expect(n.pushThreadPriority({ vault: 'proj', author: 'Scout', key: 'r1' }).targeted).toBe(0);
    expect(n.pushOwnerQuestion({ vault: 'proj', sessionId: 'sup', key: 'super-ask:1', title: 'proj', body: '?', open: () => true }).targeted).toBe(0);
    expect(n.pushOwnerNotice({ vault: 'proj', conversationId: null, title: 'Rapor', body: 'Hazır' })).toMatchObject({ push: 0, inApp: 0, held: true, why: null });
    await n.checkHeld();
    expect(sent).toEqual([]);
  });

  it('a hot Mac keeps its one push for when he is away', () => {
    const heat = { key: 'heat:1', title: 'Mac is very hot', body: '' };
    expect(n.pushMacHeat(heat).targeted).toBe(0);
    gone();
    expect(n.pushMacHeat(heat).targeted).toBe(1);
  });
});

describe('2. he leaves: what is open and unseen goes, once', () => {
  it('one waiting notice goes as itself, and only once', async () => {
    chat().finish();
    await settle();
    gone();
    await n.checkHeld();
    await n.checkHeld();
    expect(kinds()).toEqual(['turn']);
  });

  it('several go as one, led by what waits on his answer', async () => {
    chat('other').finish();
    const c = chat();
    c.ask('q2');
    chat('other').finish();
    await settle();
    gone();
    await n.checkHeld();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'notice', vault: 'proj', title: '3 things are waiting for you' });
    expect(sent[0].conversationId).toBe(getChat(c.sessionId)!.conversationId);
  });

  it('an answered question and permission never go; an unanswered one does, even if he saw it', async () => {
    const a = chat(); a.ask('q3');
    const b = chat(); b.ask('p3', 'Bash');
    const c = chat(); c.ask('q4');
    await settle();
    clock += 1_000;
    setPresence('w', 'proj', c.sessionId, clock);
    a.answer('q3'); b.answer('p3');
    gone();
    await n.checkHeld();
    expect(kinds()).toEqual(['question']);
  });

  it('a reply he turned to never goes', async () => {
    const c = chat(); c.finish();
    await settle();
    clock += 1_000;
    setPresence('w', 'proj', c.sessionId, clock);
    gone();
    await n.checkHeld();
    expect(sent).toEqual([]);
  });

  it('a reply that arrived in the chat in front of him is seen only if he touched the Mac after it', async () => {
    const c = chat();
    setPresence('w', 'proj', c.sessionId, clock - 5_000);
    c.finish();
    await settle();
    // He had walked off with the window open: no input since.
    mac = { atMac: false, lastInputAt: clock - 1_000 };
    await n.checkHeld();
    expect(kinds()).toEqual(['turn']);

    sent = []; here();
    setPresence('w', 'proj', c.sessionId, clock);
    c.finish();
    await settle();
    clock += 1_000;
    here();
    await n.checkHeld();
    gone();
    await n.checkHeld();
    expect(sent).toEqual([]);
  });

  it('a reply he read before switching away never goes, though no look caught him in the chat', async () => {
    setLastInputProbe(async () => mac!.lastInputAt);
    const c = chat();
    setPresence('w', 'proj', c.sessionId, clock - 5_000);
    c.finish();
    await settle();
    // Read, then a click into another app, before the next look.
    clock += 6_000; here();
    setPresence('w', null, null, clock);
    await Promise.resolve();
    gone();
    await n.checkHeld();
    expect(sent).toEqual([]);
  });

  it('a window that lost the front by itself after he walked off proves nothing', async () => {
    setLastInputProbe(async () => mac!.lastInputAt);
    const c = chat();
    setPresence('w', 'proj', c.sessionId, clock - 5_000);
    mac = { atMac: true, lastInputAt: clock - 1_000 };
    c.finish();
    await settle();
    clock += 60_000;
    setPresence('w', null, null, clock);
    await Promise.resolve();
    mac = { atMac: false, lastInputAt: clock - 61_000 };
    await n.checkHeld();
    expect(kinds()).toEqual(['turn']);
  });

  it('the Mac going to sleep sends what waits at once; it is his again only when he touches it', async () => {
    chat().ask('p5', 'Bash');
    await settle();
    expect(sent).toEqual([]);
    expect(await n.macSleeps()).toBe(1);
    expect(kinds()).toEqual(['permission']);
    // A notice landing between that and the sleep itself.
    chat().finish();
    await settle();
    expect(kinds()).toEqual(['permission', 'turn']);
    clock += 1_000; here();
    chat().finish();
    await settle();
    expect(kinds()).toEqual(['permission', 'turn']);
  });

  it('a chat replying twice while he works is one notice', async () => {
    const c = chat(); c.finish(); c.finish();
    await settle();
    gone();
    await n.checkHeld();
    expect(kinds()).toEqual(['turn']);
  });

  it('a read Threads post and an opened project end their notices', async () => {
    let read = false;
    n.pushThreadPriority({ vault: 'other', author: 'Scout', key: 'r2', seen: () => read });
    n.pushOwnerNotice({ vault: 'proj', conversationId: null, title: 'Rapor', body: 'Hazır' });
    read = true;
    clock += 1_000;
    setPresence('w', 'proj', null, clock);
    gone();
    await n.checkHeld();
    expect(sent).toEqual([]);
  });

  it("the agent's own question is dropped once its record closes it, across a fresh session", () => {
    const got: OwnerQuestionPush[] = [];
    setOwnerQuestionSinks({ push: (q) => { got.push(q); return 0; } });
    const item = { id: 'ask-atmac', kind: 'ask', state: 'escalated', sessionId: 'sup', createdAt: 1, ownerText: 'Ship it?' } as never;
    announceOwnerHead(() => 'proj', { enabled: true, session: 'sup', queue: [item] }, item);
    expect(got).toHaveLength(1);
    expect(got[0].open?.()).toBe(true);
    announceOwnerHead(() => 'other', { enabled: true, session: 'x', queue: [] }, null);
    expect(got[0].open?.()).toBe(true);
    announceOwnerHead(() => 'proj', { enabled: true, session: 'sup-2', queue: [] }, null);
    expect(got[0].open?.()).toBe(false);
    setOwnerQuestionSinks({ push: () => 0 });
  });

  it('notify --owner with no phone goes another way when he leaves, not before', async () => {
    store.remove(PHONE);
    const instead = vi.fn();
    expect(n.pushOwnerNotice({ vault: 'proj', conversationId: null, title: 'Rapor', body: '', instead }).held).toBe(true);
    await n.checkHeld();
    expect(instead).not.toHaveBeenCalled();
    gone();
    await n.checkHeld();
    expect(instead).toHaveBeenCalledTimes(1);
  });
});

describe('a held notice is dropped only once it landed', () => {
  it('no network at release (a Mac just woken): tried again until it lands, and once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    chat().finish();
    chat().ask('q9');
    await settle();
    gone(); service = 'down';
    expect(await n.checkHeld()).toBe(0);
    service = 'ok';
    expect(await n.checkHeld()).toBe(0); // too soon
    clock += 10_000;
    expect(await n.checkHeld()).toBe(1);
    clock += 600_000;
    await n.checkHeld();
    expect(sent.map((p) => p.title)).toEqual(['2 things are waiting for you']);
  });

  it('the phone subscription is dead: notify --owner goes the other way', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const instead = vi.fn();
    n.pushOwnerNotice({ vault: 'proj', conversationId: null, title: 'Rapor', body: '', instead });
    gone(); service = 'gone';
    await n.checkHeld();
    clock += 600_000;
    await n.checkHeld();
    expect(instead).toHaveBeenCalledTimes(1);
  });
});

describe.runIf(process.platform === 'darwin')('the real sleep listener', () => {
  it('hears the notice macOS posts before sleep', async () => {
    let stopWatch = () => {};
    await new Promise<void>((resolve) => { stopWatch = watchMacSleep(async () => { resolve(); }, true); });
    stopWatch();
  }, 20_000);
});

describe('3. he is away: as before', () => {
  it('every notice goes at once', async () => {
    gone();
    chat().finish();
    chat().ask('q5');
    await settle();
    expect(n.pushOwnerNotice({ vault: 'proj', conversationId: null, title: 'Rapor', body: 'Hazır' })).toMatchObject({ push: 1, held: false });
    expect(kinds()).toEqual(['turn', 'question', 'notice']);
  });
});

describe('4. the phone he writes from is answered there', () => {
  it('a message written from the phone rings the phone while the Mac is in use', async () => {
    const c = chat();
    noteChatChannel(c.sessionId, 'phone');
    c.finish();
    await settle();
    expect(kinds()).toEqual(['turn']);
    // His next words from the Mac end that.
    noteChatChannel(c.sessionId, 'mac');
    c.finish();
    await settle();
    expect(kinds()).toEqual(['turn']);
  });

  it("a Super's turn follows the messages it answers, not his newest one", () => {
    noteRefChannel('ph0001', 'phone');
    noteRefChannel('mac001', 'mac');
    noteChatChannel('sup', 'mac');
    expect(chatAnswersPhone('sup', ['ph0001'])).toBe(true);
    expect(chatAnswersPhone('sup', ['mac001'])).toBe(false);
    noteChatChannel('sup', 'phone');
    // An event turn answers nobody.
    expect(chatAnswersPhone('sup', [])).toBe(false);
  });

  it('a notice he asked for from the phone is not held; one asked for on the Mac is', () => {
    const c = chat();
    const ask = () => n.pushOwnerNotice({ vault: 'proj', conversationId: null, title: 'Rapor', body: '', from: [c.sessionId] });
    noteChatChannel(c.sessionId, 'phone');
    expect(ask()).toMatchObject({ push: 1, held: false });
    noteChatChannel(c.sessionId, 'mac');
    expect(ask()).toMatchObject({ push: 0, held: true });
  });

  it("a turn's text says which message it answers, for that turn only", () => {
    const c = chat();
    const say = (text: string) => c.h.observe({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
    c.h.userSent('event');
    say('<!-- re:ph0001 -->\nX is done.');
    expect(getChat(c.sessionId)!.turnMarks).toEqual(['ph0001']);
    c.h.observe({ type: 'result', subtype: 'success' });
    expect(getChat(c.sessionId)!.lastTurn!.marks).toEqual(['ph0001']);
    c.h.userSent('event');
    say('Nothing for him.');
    c.h.observe({ type: 'result', subtype: 'success' });
    expect(getChat(c.sessionId)!.lastTurn!.marks).toBeUndefined();
  });

  it('a result owed to a phone message is never held', () => {
    expect(n.pushPhoneResult({ vault: 'proj', sessionId: 's', conversationId: null, ref: 'r', title: 'proj' }).targeted).toBe(1);
  });

  it('the app in front gets it in-app; closed undrawn while he is at the Mac, it waits', async () => {
    front.beat(PHONE);
    chat().finish();
    await settle();
    expect(front.beat(PHONE)).toHaveLength(1);
    front.away(PHONE);
    expect(sent).toEqual([]);
    gone();
    await n.checkHeld();
    expect(kinds()).toEqual(['turn']);
  });
});

describe('5. the Mac cannot be read: send', () => {
  it('unknown at the notice, and unknown while one waits', async () => {
    mac = null;
    chat().finish();
    await settle();
    expect(kinds()).toEqual(['turn']);
    here();
    chat().finish();
    await settle();
    mac = null;
    await n.checkHeld();
    expect(kinds()).toEqual(['turn', 'turn']);
  });
});

describe('6. reading the Mac', () => {
  const session = (o: { locked?: boolean; onConsole?: boolean; uid?: number }) => `  "IOConsoleLocked" = ${o.locked ? 'Yes' : 'No'}\n  "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=${o.onConsole === false ? 'No' : 'Yes'},"kCGSSessionUserNameKey"="me","kCGSSessionUserIDKey"=${o.uid ?? 501}})\n`;
  const input = (ms: number) => `  |   "HIDIdleTime" = ${ms * 1e6}\n`;
  const now = 1_000_000_000;

  it('unlocked with recent input is at the Mac', () => {
    expect(parseMacActivity(session({}), input(5_000), 501, now)).toEqual({ atMac: true, lastInputAt: now - 5_000 });
  });
  it('locked, idle, or another person on the screen is not', () => {
    expect(parseMacActivity(session({ locked: true }), input(5_000), 501, now)?.atMac).toBe(false);
    expect(parseMacActivity(session({}), input(AT_MAC_IDLE_MS), 501, now)?.atMac).toBe(false);
    expect(parseMacActivity(session({ onConsole: false }), input(5_000), 501, now)?.atMac).toBe(false);
    expect(parseMacActivity(session({ uid: 5010 }), input(5_000), 501, now)?.atMac).toBe(false);
  });
  it('anything unexpected is unknown', () => {
    expect(parseMacActivity('', input(1), 501, now)).toBeNull();
    expect(parseMacActivity(session({}), 'nothing', 501, now)).toBeNull();
  });
});

describe('a background step is not a finished job', () => {
  const bg = (...ids: string[]) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: ids.map((id) => ({ task_id: id, task_type: 'local_agent', description: id })) });
  it('a turn that answers him is never a step, jobs running or not', () => {
    // He answered a question the woken turn asked.
    const a = chat();
    a.h.userSent('run both');
    a.h.observe(bg('one', 'two'));
    a.h.observe({ type: 'result', subtype: 'success' });
    a.h.observe(bg('two'));
    a.h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'one is done' }] } });
    a.h.observe({ type: 'control_request', request_id: 'w1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Go on?', options: [{ label: 'A' }, { label: 'B' }] }] } } });
    a.h.answered('w1');
    a.h.observe({ type: 'result', subtype: 'success' });
    expect(isBackgroundStep(getChat(a.sessionId)!)).toBe(false);
    // He wrote just as a turn was ending: the CLI answers in a turn of its own.
    const b = chat();
    b.h.userSent('run it');
    b.h.observe(bg('one'));
    b.h.userSent('and tell me the time');
    b.h.observe({ type: 'result', subtype: 'success' });
    b.h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'it is noon' }] } });
    b.h.observe({ type: 'result', subtype: 'success' });
    expect(isBackgroundStep(getChat(b.sessionId)!)).toBe(false);
  });

  it('a wake with other jobs still running is a step; the last one is the end', () => {
    const c = chat();
    c.h.userSent('run both');
    c.h.observe(bg('one', 'two'));
    c.h.observe({ type: 'result', subtype: 'success' });
    // His own message was answered: news, jobs running or not.
    expect(isBackgroundStep(getChat(c.sessionId)!)).toBe(false);
    c.h.observe(bg('two'));
    c.h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'one is done' }] } });
    c.h.observe({ type: 'result', subtype: 'success' });
    expect(isBackgroundStep(getChat(c.sessionId)!)).toBe(true);
    c.h.observe(bg());
    c.h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'both done' }] } });
    c.h.observe({ type: 'result', subtype: 'success' });
    expect(isBackgroundStep(getChat(c.sessionId)!)).toBe(false);
  });
});
