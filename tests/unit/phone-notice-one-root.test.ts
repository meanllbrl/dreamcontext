// Owner 2026-12-11, three complaints about the phone's notifications, one root (the server's one
// decision of WHERE and WHETHER an event reaches him, and the phone's one way into a chat):
//   1. "mobil uygulamayı kullanıyorum ama bildirimler hala telegramdan geliyor": the phone app in
//      front wins over Telegram; his words from the phone end the automatic Telegram part.
//   2. "sadece notch seviyesi bildirimler olacak": the phone gets exactly what the notch shows
//      (a Tilki Super child's "Turn finished" reached it; the notch kept it quiet).
//   3. "duplicate session açıyor": a tap lands on the chat's own row (the Super's mirror), never
//      a second resume of the conversation.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onChatChange, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { PushNotifier, type PushPayload } from '../../src/lib/handsfree/mac/push-notifier.js';
import { PushStore } from '../../src/lib/handsfree/mac/push-store.js';
import { finishIsOwnerNews } from '../../src/lib/assistant/notch-inbox.js';
import { TelegramHub, type ActiveBinding } from '../../src/server/telegram/hub.js';
import { ownerAwayNow, writeAwayState } from '../../src/lib/telegram/away-state.js';
import { noteOwnerChannelKey, ownerChannelOfKey, resetOwnerChannels } from '../../src/lib/owner-channel.js';
import { noteOwnerAtMac, noteOwnerOnPhone, onOwnerAtMac, setPhoneCarriesAgent } from '../../src/lib/telegram/back-at-mac.js';
import { linkedHomeRow, type HomeRow } from '../../dashboard/src/components/sleepy/phoneHome.js';
import { parseLandMessage } from '../../dashboard/src/components/handsfree/phone/inAppNotices.js';

const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const PHONE = 'b'.repeat(64);
const TILKI_SUPER = '22222222-2222-4333-8444-000000000001';
const TILKI_CHILD = '22222222-2222-4333-8444-000000000002';
const MINE = '22222222-2222-4333-8444-000000000003';

describe('2. the phone gets only what the notch shows', () => {
  let dir: string;
  let sent: PushPayload[];
  let pending: Promise<unknown>[];
  let stop: () => void;
  let news: (id: string) => boolean;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'phone-one-root-'));
    const store = new PushStore({ dir });
    store.put(PHONE, { endpoint: 'https://web.push.apple.com/phone', keys: KEYS });
    sent = [];
    pending = [];
    news = () => true;
    const n = new PushNotifier({
      exposed: () => ['Tilki'],
      store: () => store,
      deviceValid: () => true,
      showingDevice: () => null,
      // The project's main Super is NOT found from the vault (the screenshot's case): the old rule
      // then let every chat push, children included.
      superSession: () => null,
      superChild: () => false,
      childSuper: (id) => (id === TILKI_CHILD ? { session: TILKI_SUPER } : null),
      turnIsNews: (e) => news(e.sessionId),
      send: async (_s, p) => { sent.push(p); return { ok: true, status: 201, gone: false }; },
    });
    stop = onChatChange((c) => { pending.push(n.onChange(c)); });
  });
  afterEach(() => { stop(); rmSync(dir, { recursive: true, force: true }); });
  const chat = (id: string): ChatHandle => registerChat({ sessionId: id, conversationId: id, vault: 'Tilki', mode: 'basic' });
  const turn = (h: ChatHandle) => { h.userSent('go'); h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] }, parent_tool_use_id: null }); h.observe({ type: 'result', subtype: 'success' }); };
  const settle = async () => { await Promise.all(pending); pending = []; };

  it('a Super child\'s "Turn finished" and question never reach the phone, whatever the project\'s main Super reads', async () => {
    const child = chat(TILKI_CHILD);
    turn(child);
    child.userSent('again');
    child.observe({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [{ label: 'a' }] }] } } });
    await settle();
    expect(sent).toEqual([]);
  });

  it('a child\'s permission still reaches him, and lands in ITS OWN Super\'s chat', async () => {
    const child = chat(TILKI_CHILD);
    child.userSent('go');
    child.observe({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } });
    await settle();
    expect(sent.map((p) => [p.kind, p.conversationId])).toEqual([['permission', TILKI_SUPER]]);
  });

  it('a finished turn goes only when the notch\'s own rule calls it news', async () => {
    news = (id) => id !== MINE;
    turn(chat(MINE));
    await settle();
    expect(sent).toEqual([]);
    news = () => true;
    turn(chat('22222222-2222-4333-8444-000000000009'));
    await settle();
    expect(sent.map((p) => p.kind)).toEqual(['turn']);
  });

  it('the notch\'s rule: the Assistant\'s own runs are never his news, his chats are', () => {
    expect(finishIsOwnerNews({ sessionId: 'x1', conversationId: 'x1', origin: 'assistant' })).toBe(false);
    expect(finishIsOwnerNews({ sessionId: 'x2', conversationId: 'x2' })).toBe(true);
  });
});

describe('1. the phone app in front wins over Telegram', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'phone-one-root-tg-')); resetOwnerChannels(); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  function hubWith(front: { on: boolean }) {
    const hub = new TelegramHub({ home, phoneInFront: () => front.on, handsfree: { streamsTo: () => true, isOn: () => true } });
    const ab = {
      key: 'fedcba9876543210/super', scope: 'fedcba9876543210', target: 'super',
      binding: { v: 1, token: 't', botId: 1, botUsername: 'b', chatId: 7, userId: 7, boundAt: '' },
      transport: {}, poller: null, done: Promise.resolve(), chain: Promise.resolve(), contextRoot: null, projectName: 'X',
    } as unknown as ActiveBinding;
    hub.active.set(ab.key, ab);
    noteOwnerChannelKey(hub.agentKeyOf(ab), 'telegram');
    return { hub, ab };
  }

  it('Mac mode on and his last word on Telegram: Telegram carries it, until he opens the phone app', () => {
    const front = { on: false };
    const { hub, ab } = hubWith(front);
    expect([hub.ownerAway(), hub.awayFor(ab), hub.onTelegram(ab), hub.streams(ab)]).toEqual([true, true, true, true]);
    front.on = true;
    expect([hub.ownerAway(), hub.awayFor(ab), hub.awayForProject(ab), hub.onTelegram(ab), hub.streams(ab)]).toEqual([false, false, false, false, false]);
    // Put down: today's rule is back at once.
    front.on = false;
    expect(hub.awayFor(ab)).toBe(true);
  });

  it('a project the phone does not carry keeps Telegram while the app is in front (never none)', () => {
    const hub = new TelegramHub({ home, phoneInFront: (v) => v === undefined || v === 'X', handsfree: { streamsTo: () => true, isOn: () => true } });
    const mk = (key: string, projectName: string) => ({
      key, scope: key.slice(0, 16), target: 'super',
      binding: { v: 1, token: 't', botId: 1, botUsername: 'b', chatId: 7, userId: 7, boundAt: '' },
      transport: {}, poller: null, done: Promise.resolve(), chain: Promise.resolve(), contextRoot: null, projectName,
    } as unknown as ActiveBinding);
    const carried = mk('aaaaaaaaaaaaaaaa/super', 'X');
    const other = mk('bbbbbbbbbbbbbbbb/super', 'Tilki');
    hub.active.set(carried.key, carried);
    hub.active.set(other.key, other);
    expect([hub.awayFor(carried), hub.streams(carried)]).toEqual([false, false]);
    expect([hub.awayFor(other), hub.streams(other), hub.ownerAway()]).toEqual([true, true, true]);
    hub.active.delete(other.key);
    expect(hub.ownerAway()).toBe(false);
  });

  it('hands-free off: an answer that comes later (a routine) still goes to Telegram, no push would follow him', () => {
    const hub = new TelegramHub({ home, phoneInFront: () => true, handsfree: { streamsTo: () => false, isOn: () => false } });
    const ab = {
      key: 'cccccccccccccccc/super', scope: 'cccccccccccccccc', target: 'super',
      binding: { v: 1, token: 't', botId: 1, botUsername: 'b', chatId: 7, userId: 7, boundAt: '' },
      transport: {}, poller: null, done: Promise.resolve(), chain: Promise.resolve(), contextRoot: null, projectName: 'X',
    } as unknown as ActiveBinding;
    hub.active.set(ab.key, ab);
    noteOwnerChannelKey(hub.agentKeyOf(ab), 'telegram');
    expect([hub.ownerAway(), hub.ownerAway({ resultLater: true })]).toEqual([false, true]);
  });

  it('his words from the phone app never write "at the Mac" into the away file (a lapsed lease would leave it there)', () => {
    const hub = new TelegramHub({ home, phoneInFront: () => true, handsfree: { streamsTo: () => true, isOn: () => true } });
    writeAwayState(true, home, Date.now());
    (hub as unknown as { backAtMac: (at: number, where: string) => void }).backAtMac(Date.now(), 'phone');
    expect(ownerAwayNow(home, Date.now(), () => true)).toBe(true);
    (hub as unknown as { backAtMac: (at: number, where: string) => void }).backAtMac(Date.now(), 'mac');
    expect(ownerAwayNow(home, Date.now(), () => true)).toBe(false);
  });

  it('his words from the phone app end the automatic Telegram part, as on the Mac, and keep the phone agents on the phone', () => {
    resetOwnerChannels();
    const heard: string[] = [];
    const off = onOwnerAtMac((_at, where) => { heard.push(where); });
    noteOwnerChannelKey('tg-agent', 'telegram');
    noteOwnerChannelKey('phone-agent', 'phone');
    // A project the phone does not carry: he stays on Telegram with it (end review).
    noteOwnerChannelKey('other-project-agent', 'telegram');
    setPhoneCarriesAgent((k) => k !== 'other-project-agent');
    noteOwnerOnPhone();
    expect(ownerChannelOfKey('tg-agent')?.via).toBe('mac');
    expect(ownerChannelOfKey('other-project-agent')?.via).toBe('telegram');
    expect(ownerChannelOfKey('phone-agent')?.via).toBe('phone');
    noteOwnerAtMac();
    expect(ownerChannelOfKey('phone-agent')?.via).toBe('mac');
    expect(heard).toEqual(['phone', 'mac']);
    setPhoneCarriesAgent(() => false);
    off();
  });
});

describe('3. a tap lands on the chat\'s own row, never a second session', () => {
  const superRow = (vault: string, conversationId: string, childIds: string[] = []): HomeRow => ({
    key: `super:${vault}`, vault, kind: 'super', title: '', line: '', section: 'idle', updatedAt: null,
    row: { conversationId, vault, title: null, busy: false, state: 'idle', lastLine: null, updatedAt: null, live: true, jobs: [], runningIds: [], childIds } as never,
  });
  const tabRow = (vault: string, cids: string[]): HomeRow => ({
    key: `${vault}:tab:t1`, vault, kind: 'open', title: '', line: '', section: 'idle', updatedAt: null,
    row: { kind: 'tab', key: 'tab:t1', id: 't1', paneId: 'p1', title: 'x', dot: 'idle', stateKey: null, label: '', waiting: false, rank: 2, cids },
  });
  const macRow = (vault: string, id: string): HomeRow => ({
    key: `${vault}:mac:${id}`, vault, kind: 'open', title: '', line: '', section: 'idle', updatedAt: null,
    row: { kind: 'mac', key: `mac:${id}`, id, chat: { conversationId: id } as never, title: null, dot: 'ready', stateKey: '', waiting: false, rank: 2, lastLine: '' },
  });

  it('the Super\'s conversation, and any child of it, land on the Super\'s row (its mirror, never a resume)', () => {
    const rows = [tabRow('dc', ['aaa']), superRow('dc', 'SUP-1', ['kid-1']), macRow('dc', 'mac-1')];
    expect(linkedHomeRow(rows, 'dc', 'sup-1')?.key).toBe('super:dc');
    expect(linkedHomeRow(rows, 'dc', 'kid-1')?.key).toBe('super:dc');
  });

  it('a tab here holding it is that tab; a chat the Mac runs is its row; another project or nothing is null', () => {
    const rows = [tabRow('dc', ['aaa', 'bbb']), macRow('dc', 'mac-1'), superRow('other', 'zzz')];
    expect(linkedHomeRow(rows, 'dc', 'bbb')?.key).toBe('dc:tab:t1');
    expect(linkedHomeRow(rows, 'dc', 'mac-1')?.key).toBe('dc:mac:mac-1');
    expect(linkedHomeRow(rows, 'dc', 'zzz')).toBeNull();
    expect(linkedHomeRow(rows, 'dc', 'gone')).toBeNull();
  });

  it('the service worker\'s tap message is read strictly', () => {
    expect(parseLandMessage({ type: 'dc-land', url: '/?vault=dc&open=x', kind: 'question' })).toEqual({ kind: 'question', url: '/?vault=dc&open=x', vault: 'dc' });
    expect(parseLandMessage({ type: 'dc-land', url: '/?vault=dc', kind: 'bogus' })?.kind).toBe('turn');
    for (const bad of [null, 'x', { type: 'other', url: '/' }, { type: 'dc-land', url: 7 }]) expect(parseLandMessage(bad)).toBeNull();
  });
});
