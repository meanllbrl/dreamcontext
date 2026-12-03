/**
 * Slack channels as rooms of the shared room runner (slack-izin-profili C1, C3; criteria 2, 11, 12)
 * against a fake Slack Web API and socket, a fake Telegram (the agent's bot, D2), a fake room agent
 * and stub judges. Never the real Slack. Fictional people and project only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram, textUpdate } from '../helpers/fake-telegram.js';
import { FakeSlack, SLACK_APP_TOKEN, SLACK_BOT_TOKEN } from '../helpers/fake-slack.js';
import { TelegramHub, keyOf, type ActiveBinding } from '../../src/server/telegram/hub.js';
import { wireTelegramRooms, type RoomRunner } from '../../src/server/telegram/room-agent.js';
import { SlackHubs, type SlackHub } from '../../src/server/slack/hub.js';
import * as reg from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { readRoom, scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { _resetAccessMemory, writeAccess } from '../../src/lib/access/profiles.js';
import { openCards } from '../../src/server/access/cards.js';
import { readCursor, updateCursor, writeSlackApp } from '../../src/lib/slack/store.js';
import { displayNameFor } from '../../src/server/telegram/identity.js';
import type { SlackApp } from '../../src/lib/slack/contract.js';
import type { EgressResult, ScopeResult } from '../../src/lib/access/judge.js';
import type { AccessJudge, EgressAsk, ScopeAsk } from '../../src/server/access/judge-run.js';
import type { ClaudeExecOptions, ClaudeExecution } from '../../src/lib/automations/runner.js';

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BOT = 'acme_super_bot';
const OWNER_TG = 777;
const SID = '11111111-2222-4333-8444-555555555555';
const ROOM_SID = '33333333-2222-4333-8444-555555555555';
const CH = 'C0URUN';
const REVENUE = 'Bu ay gelir 12.400 TL.';

let home: string; let project: string; let root: string; let scope: string;
let tg: FakeTelegram; let hub: TelegramHub; let rooms: RoomRunner;
let slack: FakeSlack; let hubs: SlackHubs; let sh: SlackHub;
let answers: unknown[];
let calls: { args: string[]; opts: ClaudeExecOptions }[];
let scopeSays: (a: ScopeAsk) => ScopeResult;
let egressSays: (a: EgressAsk) => EgressResult;
/** Slack timestamps after the catch-up's "start now" cursor. */
let base: number;
const ts = (n: number) => `${base + n}.000100`;

const judge: AccessJudge = {
  scope: async (a) => scopeSays(a),
  egress: async (a) => egressSays(a),
};
const revenueFails = (a: EgressAsk): EgressResult => (/gelir|TL/i.test(a.draft) ? { pass: false, why: 'gelir rakamı var' } : { pass: true, why: '' });

const quiet = () => new Promise((r) => setTimeout(r, 80));
const ab = () => hub.active.get(keyOf(scope, 'super'))!;

function fakeExec(args: string[], opts: ClaudeExecOptions): Promise<ClaudeExecution> {
  calls.push({ args, opts });
  const a = answers.shift() ?? { say: 'Bilmiyorum.' };
  const out = JSON.stringify({ type: 'result', is_error: false, session_id: ROOM_SID, structured_output: a });
  return Promise.resolve({ spawned: true, timedOut: false, exitCode: 0, stdout: out, stderrTail: '', startedAt: new Date(), finishedAt: new Date(), result: null });
}

const app = (over: Partial<SlackApp> = {}): SlackApp => ({
  v: 1, botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN, teamId: 'T0ACME', teamName: 'Acme', appId: 'A0APP', botUserId: 'U0BOT', botId: 'B0BOT',
  ownerUserId: 'U0DENIZ', ownerLabel: 'Deniz', agents: { super: { on: true, channels: [{ id: CH, name: 'urun' }] } }, ...over,
});

const mention = (user: string, text: string, t: string, extra: Record<string, unknown> = {}) => ({ type: 'app_mention', channel: CH, user, text: `<@U0BOT> ${text}`, ts: t, ...extra });
const posts = () => slack.posts().filter((p) => p.channel === CH);
function lastCard() { return [...tg.calls].reverse().find((x) => x.method === 'sendMessage' && x.params.reply_markup)!; }
function labelsOf(card: ReturnType<typeof lastCard>): string[] {
  return (card.params.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard.flat().map((b) => b.text);
}
function press(card: ReturnType<typeof lastCard>, label: string): void {
  const kb = (card.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard.flat();
  const b = kb.find((x) => x.text.startsWith(label));
  expect(b, label).toBeDefined();
  const text = String(card.params.text).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  tg.push(TOKEN, { callback_query: { id: `cb${Math.random()}`, data: b!.callback_data, from: { id: OWNER_TG }, message: { message_id: card.result!.message_id, chat: { id: OWNER_TG, type: 'private' }, text } } });
}

/** The owner allowed a Slack person with these lines (as his page would, with the owner key). */
function allow(user: string, label: string, lines: string[]): void {
  const person = `slack:T0ACME:${user}`;
  writeAccess(scope, { op: 'seen', person, label, carrier: 'slack', where: '#urun' }, { owner: false, via: 'observed' }, home);
  for (const l of lines) expect(writeAccess(scope, { op: 'add-line', person, kind: 'grant', text: l }, { owner: true, via: 'page' }, home).ok).toBe(true);
}

function superListens(): string[] {
  const sent: string[] = [];
  reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
  reg.registerChatInjector(SID, { sessionId: SID, chatRegistryId: SID, sendOwnerText: vi.fn(async (t: string) => { sent.push(t); return { ok: true as const }; }), interrupt: vi.fn() });
  return sent;
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'slk-home-'));
  project = mkdtempSync(join(tmpdir(), 'slk-proj-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: project }] }));
  scope = scopeOfContextRoot(root);
  reg._resetChatRegistry();
  resetWindowControl();
  _resetAccessMemory();
  tg = new FakeTelegram();
  tg.addBot(TOKEN, BOT);
  answers = []; calls = [];
  scopeSays = () => ({ kind: 'info', topic: 'uygulama metrikleri', verdict: 'inside' });
  egressSays = () => ({ pass: true, why: '' });
  hub = new TelegramHub({ home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, vaults: () => [{ name: 'acme', contextRoot: root }], openLink: () => {}, injectorWaitMs: 300 });
  rooms = wireTelegramRooms(hub, { exec: fakeExec, brain: (r) => realpathSync(r), memory: async () => '', env: () => ({}), cli: { execPath: process.execPath, entry: join(project, 'cli.js') }, judge, fileRoots: () => [project], isGitIgnored: () => false, mcpServers: () => new Map() });
  await hub.start();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SID, enabled: true }));
  resetSuperIndex();
  await readSuperState(root);
  const start = await hub.beginPairing({ scope, target: 'super', token: TOKEN, projectName: 'acme', contextRoot: root });
  await quiet();
  tg.push(TOKEN, textUpdate(OWNER_TG, `/start ${new URL(start.deepLink).searchParams.get('start')}`));
  await vi.waitFor(() => expect(hub.pairingPreview(start.pairingId)).not.toBeNull(), { timeout: 5000 });
  expect(await hub.confirmPairing(start.pairingId, { botId: 123456, userId: OWNER_TG })).toBe('ok');
  await quiet();

  slack = new FakeSlack();
  slack.users = { U0DENIZ: { name: 'Deniz' }, U0CAN: { name: 'Can' }, U0ECE: { name: 'Ece' } };
  writeSlackApp(scope, app(), home);
  hubs = new SlackHubs(hub, { fetch: slack.fetch, ws: slack.ws, backoff: () => 5 });
  hubs.start();
  sh = hubs.of(scope);
  await vi.waitFor(() => expect(slack.sockets).toHaveLength(1), { timeout: 5000 });
  base = Math.floor(Date.now() / 1000) + 5;
  slack.hello();
  await quiet();
});

afterEach(async () => {
  hubs.stop();
  await hub.stop();
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('a new person in a Slack channel (criterion 2, Slack half)', () => {
  it('the first mention gets only "<Sahip>\'e soruyorum." in its thread; ONE access card reaches his Telegram and the Mac store; no room turn', async () => {
    const sent = superListens();
    slack.envelope(mention('U0CAN', 'DAU ne?', ts(1)));
    await vi.waitFor(() => expect(posts()).toHaveLength(1), { timeout: 5000 });
    expect(posts()[0].text.endsWith(' soruyorum.')).toBe(true);
    expect(posts()[0].thread).toBe(ts(1));
    const cards = openCards(scope, home);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ card: 'access', person: 'slack:T0ACME:U0CAN', isNew: true });
    expect(labelsOf(lastCard())).toEqual(expect.arrayContaining([expect.stringMatching(/^Yalnız bu soruya/), expect.stringMatching(/^Cevap verme/)]));
    expect(calls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('his press answers in the thread, under the agent\'s name', async () => {
    slack.envelope(mention('U0CAN', 'DAU ne?', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    answers.push({ say: 'DAU 1.240.' });
    press(lastCard(), 'Yalnız bu soruya');
    await vi.waitFor(() => expect(posts().map((p) => p.text)).toContain('DAU 1.240.'), { timeout: 5000 });
    const p = posts().find((x) => x.text === 'DAU 1.240.')!;
    expect(p.thread).toBe(ts(1));
    expect(p.username).toBe(displayNameFor({ scope, target: 'super', contextRoot: root, projectName: 'acme' }, home));
  });
});

describe('catch-up (criterion 11)', () => {
  it('mentions made while the socket was down, in the channel and in an answered thread, are answered once after the reconnect; a live copy adds no turn', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    allow('U0ECE', 'Ece', ['uygulama metrikleri']);
    answers.push({ say: 'Bir.' });
    const m1 = mention('U0CAN', 'DAU?', ts(1));
    slack.envelope(m1);
    await vi.waitFor(() => expect(posts().map((p) => p.text)).toContain('Bir.'), { timeout: 5000 });
    expect(readCursor(scope, home).channels[CH]).toBe(ts(1));
    expect(readCursor(scope, home).threads[`${CH}:${ts(1)}`]).toBeGreaterThan(0);

    // Down: what is said meanwhile is only in Slack's history.
    slack.socket.emit('close');
    const m2 = mention('U0CAN', 'retention?', ts(2));
    const m3 = mention('U0ECE', 'bu thread\'de bir soru', ts(3), { thread_ts: ts(1) });
    const noise = { type: 'message', channel: CH, user: 'U0ECE', text: 'etiketsiz bir mesaj', ts: ts(4) };
    slack.history[CH] = [noise, m2, m1];
    slack.replies[`${CH}:${ts(1)}`] = [m1, m3];
    answers.push({ say: 'İki.' }, { say: 'Üç.' });
    await vi.waitFor(() => expect(slack.sockets).toHaveLength(2), { timeout: 5000 });
    slack.hello();
    await vi.waitFor(() => expect(calls).toHaveLength(3), { timeout: 5000 });
    // Slack redelivers the live copy of a caught-up message: no second turn.
    slack.envelope(m2);
    slack.envelope(m1);
    await quiet();
    expect(calls).toHaveLength(3);
    const texts = posts().map((p) => `${p.text}@${p.thread}`);
    expect(texts).toEqual(expect.arrayContaining([`Bir.@${ts(1)}`, `İki.@${ts(2)}`, `Üç.@${ts(1)}`]));
    expect(posts()).toHaveLength(3);
    // Each person's own turn: Ece's prompt never holds Can's words.
    const prompts = calls.map((c) => c.args.join(' '));
    expect(prompts.find((p) => p.includes('bu thread'))).not.toContain('retention');
    // A second hello reads nothing new.
    slack.hello();
    await quiet();
    expect(calls).toHaveLength(3);
  });

  it('a window longer than one page is read whole: every mention in it is caught up, the oldest too', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.socket.emit('close');
    slack.pageSize = 2;
    const ms = [2, 3, 4, 5, 6].map((n) => mention('U0CAN', `soru ${n}`, ts(n)));
    slack.history[CH] = [...ms].reverse();
    for (let i = 0; i < ms.length; i++) answers.push({ say: `Cevap ${i}.` });
    expect(await sh.catchUp()).toBe(5);
    const pages = slack.calls.filter((c) => c.method === 'conversations.history');
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(pages.some((c) => c.params.cursor)).toBe(true);
  });

  it('a window whose read fails midway stays in the cursor and is read again; a live mention moving the cursor on never skips it', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.socket.emit('close');
    const past = (n: number) => `${base - 100 + n}.000100`;
    updateCursor(scope, (c) => { c.channels[CH] = `${base - 100}.000000`; }, home);
    slack.pageSize = 1;
    slack.failOnPage.add('conversations.history');
    slack.history[CH] = [mention('U0CAN', 'ikinci', past(2)), mention('U0CAN', 'birinci', past(1))];
    expect(await sh.catchUp()).toBe(0);
    expect(readCursor(scope, home).gaps[CH]).toMatchObject({ from: `${base - 100}.000000` });
    // Back up: a live mention moves the cursor past the unread window.
    answers.push({ say: 'Canlı.' }, { say: 'Bir.' }, { say: 'İki.' });
    slack.envelope(mention('U0CAN', 'canlı', ts(1)));
    await vi.waitFor(() => expect(posts().map((p) => p.text)).toContain('Canlı.'), { timeout: 5000 });
    expect(readCursor(scope, home).channels[CH]).toBe(ts(1));
    // The retry reads the kept window (to its end) and clears it.
    expect(await sh.catchUp()).toBe(2);
    expect(readCursor(scope, home).gaps[CH]).toBeUndefined();
  });

  it('reads that keep failing merge into one kept window; after a restart it is read once and nothing the live path answered is answered again', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.socket.emit('close');
    const past = (n: number) => `${base - 100 + n}.000100`;
    updateCursor(scope, (c) => { c.channels[CH] = `${base - 100}.000000`; }, home);
    slack.failAlways.set('conversations.history', 'ratelimited');
    expect(await sh.catchUp()).toBe(0);
    // A live mention is answered while the window stays unread, then a second read fails too.
    answers.push({ say: 'Canlı.' });
    const live = mention('U0CAN', 'canlı', past(3));
    slack.envelope(live);
    await vi.waitFor(() => expect(posts().map((p) => p.text)).toContain('Canlı.'), { timeout: 5000 });
    expect(await sh.catchUp()).toBe(0);
    expect(readCursor(scope, home).gaps[CH]).toMatchObject({ from: `${base - 100}.000000` });
    // Restart: a fresh hub with no memory of this process reads the merged window.
    slack.failAlways.clear();
    slack.history[CH] = [live, mention('U0CAN', 'kaçan', past(2))];
    answers.push({ say: 'Kaçan.' });
    const fresh = new SlackHubs(hub, { fetch: slack.fetch, ws: slack.ws, backoff: () => 5 }).of(scope);
    expect(await fresh.catchUp()).toBe(1);
    await vi.waitFor(() => expect(posts().map((p) => p.text)).toContain('Kaçan.'), { timeout: 5000 });
    expect(posts().filter((p) => p.text === 'Canlı.')).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(readCursor(scope, home).gaps[CH]).toBeUndefined();
    // And again: nothing new.
    expect(await fresh.catchUp()).toBe(0);
  });

  it('a thread that can no longer be read is dropped; the channel\'s own mentions are still answered and no window is kept', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.socket.emit('close');
    const past = (n: number) => `${base - 100 + n}.000100`;
    updateCursor(scope, (c) => { c.channels[CH] = `${base - 100}.000000`; c.threads[`${CH}:${past(1)}`] = Date.now(); }, home);
    slack.failAlways.set(`conversations.replies:${CH}:${past(1)}`, 'thread_not_found');
    slack.history[CH] = [mention('U0CAN', 'kanalda', past(2))];
    answers.push({ say: 'Kanalda.' });
    expect(await sh.catchUp()).toBe(1);
    const cur = readCursor(scope, home);
    expect(cur.threads[`${CH}:${past(1)}`]).toBeUndefined();
    expect(cur.gaps[CH]).toBeUndefined();
  });

  it('a thread read that fails for now keeps the window, but the channel\'s mentions read meanwhile are answered now, once', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.socket.emit('close');
    const past = (n: number) => `${base - 100 + n}.000100`;
    updateCursor(scope, (c) => { c.channels[CH] = `${base - 100}.000000`; c.threads[`${CH}:${past(1)}`] = Date.now(); }, home);
    slack.failAlways.set(`conversations.replies:${CH}:${past(1)}`, 'ratelimited');
    slack.history[CH] = [mention('U0CAN', 'kanalda', past(2))];
    answers.push({ say: 'Kanalda.' }, { say: 'Threadde.' });
    expect(await sh.catchUp()).toBe(1);
    expect(readCursor(scope, home).gaps[CH]).toBeDefined();
    slack.failAlways.clear();
    slack.replies[`${CH}:${past(1)}`] = [mention('U0CAN', 'kök', past(1)), mention('U0CAN', 'threadde', past(4), { thread_ts: past(1) })];
    expect(await sh.catchUp()).toBe(1);
    await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 5000 });
    expect(readCursor(scope, home).gaps[CH]).toBeUndefined();
    await quiet();
    expect(calls).toHaveLength(2);
  });

  it('a channel the app was removed from drops its window and starts now: a re-invite brings back no old mention', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.socket.emit('close');
    const past = (n: number) => `${base - 100 + n}.000100`;
    updateCursor(scope, (c) => { c.channels[CH] = `${base - 100}.000000`; }, home);
    slack.failAlways.set('conversations.history', 'not_in_channel');
    expect(await sh.catchUp()).toBe(0);
    expect(readCursor(scope, home).gaps[CH]).toBeUndefined();
    slack.failAlways.clear();
    slack.history[CH] = [mention('U0CAN', 'çıkarılmışken', past(2))];
    expect(await sh.catchUp()).toBe(0);
    expect(calls).toEqual([]);
  });

  it('nothing at or before the moment a channel became live is answered, even from a window kept before it', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.socket.emit('close');
    const past = (n: number) => `${base - 100 + n}.000100`;
    // A slow catch-up wrote back a window from before the owner switched the agent OFF and ON at past(5).
    updateCursor(scope, (c) => { c.channels[CH] = past(5); c.starts[CH] = past(5); c.gaps[CH] = { from: `${base - 100}.000000`, to: past(8) }; }, home);
    slack.history[CH] = [mention('U0CAN', 'sonra', past(7)), mention('U0CAN', 'kapalıyken', past(3))];
    answers.push({ say: 'Sonra.' });
    expect(await sh.catchUp()).toBe(1);
    await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 5000 });
    await quiet();
    expect(calls).toHaveLength(1);
    expect(calls[0].args.join(' ')).toContain('sonra');
  });

  it('a channel with no cursor starts now: older history is never answered', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    writeSlackApp(scope, app({ agents: { super: { on: true, channels: [{ id: CH, name: 'urun' }, { id: 'C0YENI', name: 'yeni' }] } } }), home);
    slack.history.C0YENI = [{ type: 'app_mention', channel: 'C0YENI', user: 'U0CAN', text: '<@U0BOT> eski', ts: `${base - 100}.000100` }];
    slack.hello();
    await quiet();
    expect(calls).toEqual([]);
    expect(readCursor(scope, home).channels.C0YENI).toBeDefined();
  });
});

describe('per agent (criterion 12)', () => {
  it('the owner\'s Slack mention reaches his own Super (no room agent) and the result lands in the thread', async () => {
    const sent = superListens();
    slack.envelope(mention('U0DENIZ', 'haftalık raporu hazırla', ts(1)));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(calls).toEqual([]);
    expect(sent[0]).toContain('haftalık raporu hazırla');
    const req = readRoom(scope, 'super', `slack-${CH}`, home).requests[0];
    expect(req).toMatchObject({ own: true, thread: ts(1), personId: 'slack:T0ACME:U0DENIZ' });
    expect(await rooms.say({ root, superId: 'main' }, req.id, 'Rapor hazır.')).toMatchObject({ ok: true, group: '#urun' });
    expect(posts().find((p) => p.text === 'Rapor hazır.')).toMatchObject({ thread: ts(1) });
  });

  it('a member\'s change request gets Onayla on the agent\'s Telegram; unpressed nothing reaches the Super; its room say goes through G1b into the Slack thread', async () => {
    allow('U0CAN', 'Can', ['gelir hariç uygulama metrikleri']);
    const sent = superListens();
    answers.push({ say: '', request: { summary: 'Haftalık raporu hazırlamak.' } });
    slack.envelope(mention('U0CAN', 'haftalık raporu hazırlar mısın?', ts(1)));
    await vi.waitFor(() => expect(readRoom(scope, 'super', `slack-${CH}`, home).requests).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(() => expect(labelsOf(lastCard())).toContain('Onayla'), { timeout: 5000 });
    await quiet();
    expect(sent).toEqual([]);
    press(lastCard(), 'Onayla');
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(() => expect(readRoom(scope, 'super', `slack-${CH}`, home).requests[0].status).toBe('approved'), { timeout: 5000 });
    expect(sent[0]).toMatch(/yalnız bu satırların içinde kalır/);
    const id = readRoom(scope, 'super', `slack-${CH}`, home).requests[0].id;
    egressSays = revenueFails;
    expect(await rooms.say({ root, superId: 'main' }, id, `Rapor hazır. ${REVENUE}`)).toMatchObject({ ok: true, pendingReview: true });
    for (const p of posts()) expect(p.text).not.toContain('12.400');
    expect(openCards(scope, home, { card: 'draft' })).toHaveLength(1);
  });

  it('an in-profile pressed result lands in the thread', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    superListens();
    answers.push({ say: '', request: { summary: 'DAU raporu.' } });
    slack.envelope(mention('U0CAN', 'DAU raporu çıkarır mısın?', ts(1), { thread_ts: ts(0) }));
    await vi.waitFor(() => expect(labelsOf(lastCard())).toContain('Onayla'), { timeout: 5000 });
    press(lastCard(), 'Onayla');
    await vi.waitFor(() => expect(readRoom(scope, 'super', `slack-${CH}`, home).requests[0]?.status).toBe('approved'), { timeout: 5000 });
    const id = readRoom(scope, 'super', `slack-${CH}`, home).requests[0].id;
    expect(await rooms.say({ root, superId: 'main' }, id, 'DAU 1.240.')).toEqual({ ok: true, group: '#urun' });
    expect(posts().find((p) => p.text === 'DAU 1.240.')).toMatchObject({ thread: ts(0) });
  });

  it('switched off or the channel unticked: its room is not live and a mention gets nothing', async () => {
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    const c = sh.carriers()[0];
    expect(c.live()).toBe(true);
    writeSlackApp(scope, app({ agents: { super: { on: false, channels: [{ id: CH, name: 'urun' }] } } }), home);
    expect(c.live()).toBe(false);
    slack.envelope(mention('U0CAN', 'DAU?', ts(1)));
    await quiet();
    writeSlackApp(scope, app({ agents: { super: { on: true, channels: [] } } }), home);
    expect(c.live()).toBe(false);
    expect(await c.say('x', ts(1))).toBe(false);
    slack.envelope(mention('U0CAN', 'DAU?', ts(2)));
    await quiet();
    expect(calls).toEqual([]);
    expect(posts()).toEqual([]);
  });

  it('a halted or disabled Telegram bot silences the agent\'s Slack rooms', async () => {
    const c = sh.carriers()[0];
    ab().halted = true;
    expect(c.live()).toBe(false);
    ab().halted = false;
    ab().disabled = true;
    expect(c.live()).toBe(false);
  });

  it('a channel belongs to one agent: the store refuses a channel ticked twice', () => {
    expect(() => writeSlackApp(scope, app({ agents: { super: { on: true, channels: [{ id: CH, name: 'urun' }] }, funnel: { on: true, channels: [{ id: CH, name: 'urun' }] } } }), home)).toThrow();
  });

  it('each agent posts under its own name, only into its own ticked channel', async () => {
    writeSlackApp(scope, app({ agents: { super: { on: true, channels: [{ id: CH, name: 'urun' }] }, funnel: { on: true, channels: [{ id: 'C0FUNNEL', name: 'funnel' }] } } }), home);
    const member = { ...ab(), target: 'funnel', key: 'member-funnel' } as ActiveBinding;
    const c = sh.carrier(member, 'funnel', 'C0FUNNEL');
    expect(await c.say('Funnel burada.', ts(1))).toBe(true);
    const p = slack.posts().find((x) => x.text === 'Funnel burada.')!;
    expect(p).toMatchObject({ channel: 'C0FUNNEL', username: 'funnel' });
    expect(p.username).not.toBe(displayNameFor({ scope, target: 'super', contextRoot: root, projectName: 'acme' }, home));
    // The super's channel is not the member's: refused.
    expect(await sh.carrier(member, 'funnel', CH).say('yanlış kanal', ts(1))).toBe(false);
  });

  it('files and voices never go into Slack', async () => {
    const c = sh.carriers()[0];
    expect(await c.file({} as never)).toBe(false);
    expect(await c.voice({} as never)).toBe(false);
  });
});
