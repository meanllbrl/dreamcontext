/**
 * Person profiles in a Telegram group (slack-izin-profili C1, C2, C4; criteria 2-7) against a fake
 * Telegram, a fake room agent and stub judges. A new person is asked about first; the four card
 * choices; the egress judge between the room agent and the group (G1) and between an approved
 * request's result and the group (G1b); a press is the only way a member's words reach a Super
 * (G0); the first answer of Telegram and the Mac wins. Fictional people and project only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram, sentAt, textUpdate } from '../helpers/fake-telegram.js';
import { TelegramHub, keyOf } from '../../src/server/telegram/hub.js';
import { wireTelegramRooms, type RoomRunner } from '../../src/server/telegram/room-agent.js';
import * as reg from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { readRoom, roomFile, scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { _resetAccessMemory, personOf, writeAccess } from '../../src/lib/access/profiles.js';
import { openCards, readCards } from '../../src/server/access/cards.js';
import { EGRESS_FAILED, type EgressResult, type ScopeResult } from '../../src/lib/access/judge.js';
import type { AccessJudge, EgressAsk, ScopeAsk } from '../../src/server/access/judge-run.js';
import type { ClaudeExecOptions, ClaudeExecution } from '../../src/lib/automations/runner.js';

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BOT = 'acme_super_bot';
const OWNER = 777;
const CAN = 4242;
const ECE = 5151;
const GROUP = -1001234567;
const SID = '11111111-2222-4333-8444-555555555555';
const ROOM_SID = '33333333-2222-4333-8444-555555555555';
const REVENUE = 'Bu ay gelir 12.400 TL.';

const REAL_HOME = process.env.HOME;
let home: string; let project: string; let root: string; let scope: string;
let tg: FakeTelegram; let hub: TelegramHub; let rooms: RoomRunner;
let answers: unknown[];
let calls: { args: string[]; opts: ClaudeExecOptions }[];
/** What the stub judges answer: a function of the ask, so a test can judge by the draft. */
let scopeSays: (a: ScopeAsk) => ScopeResult | Promise<ScopeResult>;
let egressSays: (a: EgressAsk) => EgressResult | Promise<EgressResult>;
let asks: { judge: 'scope' | 'egress'; ask: ScopeAsk | EgressAsk }[];
/** The MCP servers the owner has (what `knownMcpServers` would read). */
let mcpKnown: Map<string, Record<string, unknown>>;

const judge: AccessJudge = {
  scope: async (a) => { asks.push({ judge: 'scope', ask: a }); return scopeSays(a); },
  egress: async (a) => { asks.push({ judge: 'egress', ask: a }); return egressSays(a); },
};

/** The egress judge a real one would be for "gelir hariç": any revenue figure, in digits or words, fails. */
const revenueFails = (a: EgressAsk): EgressResult => (/gelir|ciro|bin lira|TL/i.test(a.draft) ? { domains: ['data.revenue'], refused: false, pass: false, why: 'gelir rakamı var' } : { domains: [], refused: false, pass: true, why: '' });

const drained = () => new Promise((r) => setTimeout(r, 40));
const quiet = () => new Promise((r) => setTimeout(r, 80));
const ab = () => hub.active.get(keyOf(scope, 'super'))!;

function fakeExec(args: string[], opts: ClaudeExecOptions): Promise<ClaudeExecution> {
  calls.push({ args, opts });
  const a = answers.shift() ?? { say: 'Bilmiyorum.' };
  const out = JSON.stringify({ type: 'result', is_error: false, session_id: ROOM_SID, structured_output: a });
  return Promise.resolve({ spawned: true, timedOut: false, exitCode: 0, stdout: out, stderrTail: '', startedAt: new Date(), finishedAt: new Date(), result: null });
}

function groupMsg(fromId: number, text: string): Record<string, unknown> {
  return {
    message: {
      message_id: Math.floor(Math.random() * 1e6), date: sentAt(),
      chat: { id: GROUP, type: 'supergroup', title: 'Ürün ekibi' },
      from: { id: fromId, is_bot: false, first_name: fromId === OWNER ? 'Deniz' : fromId === ECE ? 'Ece' : 'Can' },
      text: `@${BOT} ${text}`,
      entities: [{ type: 'mention', offset: 0, length: BOT.length + 1 }],
    },
  };
}
const groupSends = () => tg.calls.filter((c) => Number(c.params.chat_id) === GROUP && c.method !== 'getChatMember');
const groupTexts = () => groupSends().filter((c) => c.method === 'sendMessage').map((c) => String(c.params.text));
const privateTexts = () => tg.calls.filter((c) => c.method === 'sendMessage' && Number(c.params.chat_id) === OWNER).map((c) => String(c.params.text));
const asking = () => groupTexts().filter((t) => t.endsWith(' soruyorum.'));

function lastCard() { return [...tg.calls].reverse().find((x) => x.method === 'sendMessage' && x.params.reply_markup)!; }
function labelsOf(card: ReturnType<typeof lastCard>): string[] {
  return (card.params.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard.flat().map((b) => b.text);
}
function press(card: ReturnType<typeof lastCard>, label: string, from = OWNER, chatId = OWNER): void {
  const kb = (card.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard.flat();
  const b = kb.find((x) => x.text.startsWith(label));
  expect(b, label).toBeDefined();
  const text = String(card.params.text).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  tg.push(TOKEN, { callback_query: { id: `cb${Math.random()}`, data: b!.callback_data, from: { id: from }, message: { message_id: card.result!.message_id, chat: { id: chatId, type: chatId < 0 ? 'supergroup' : 'private' }, text } } });
}

/** The owner allowed a person with these lines (written as his page would, with the owner key). */
function allow(id: number, label: string, lines: string[]): void {
  writeAccess(scope, { op: 'seen', person: `tg:${id}`, label, carrier: 'telegram', where: 'Ürün ekibi' }, { owner: false, via: 'observed' }, home);
  for (const l of lines) expect(writeAccess(scope, { op: 'add-line', person: `tg:${id}`, kind: 'grant', text: l }, { owner: true, via: 'page' }, home).ok).toBe(true);
}

/** The Super listens: every turn injected into it. */
function superListens(): string[] {
  const sent: string[] = [];
  reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
  reg.registerChatInjector(SID, { sessionId: SID, chatRegistryId: SID, sendOwnerText: vi.fn(async (t: string) => { sent.push(t); return { ok: true as const }; }), interrupt: vi.fn() });
  return sent;
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'acc-home-'));
  // The owner's language rule is read from HOME: never the real machine's.
  process.env.HOME = home;
  project = mkdtempSync(join(tmpdir(), 'acc-proj-'));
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
  answers = []; calls = []; asks = [];
  mcpKnown = new Map();
  scopeSays = () => ({ kind: 'info', topic: 'uygulama metrikleri', verdict: 'inside', domains: ['data'] });
  egressSays = () => ({ domains: [], refused: false, pass: true, why: '' });
  hub = new TelegramHub({ home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, vaults: () => [{ name: 'acme', contextRoot: root }], openLink: () => {}, injectorWaitMs: 300 });
  rooms = wireTelegramRooms(hub, { exec: fakeExec, brain: (r) => realpathSync(r), memory: async () => '', env: () => ({}), cli: { execPath: process.execPath, entry: join(project, 'cli.js') }, judge, fileRoots: () => [project], isGitIgnored: () => false, mcpServers: () => mcpKnown });
  await hub.start();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SID, enabled: true, ownerLanguage: 'Turkish' }));
  resetSuperIndex();
  await readSuperState(root);
  const start = await hub.beginPairing({ scope, target: 'super', token: TOKEN, projectName: 'acme', contextRoot: root });
  await drained();
  tg.push(TOKEN, textUpdate(OWNER, `/start ${new URL(start.deepLink).searchParams.get('start')}`, { date: sentAt() }));
  await vi.waitFor(() => expect(hub.pairingPreview(start.pairingId)).not.toBeNull(), { timeout: 5000 });
  expect(await hub.confirmPairing(start.pairingId, { botId: 123456, userId: OWNER })).toBe('ok');
  await drained();
  tg.push(TOKEN, { message: { message_id: 1, date: sentAt(), chat: { id: GROUP, type: 'supergroup', title: 'Ürün ekibi' }, from: { id: OWNER, is_bot: false, first_name: 'Deniz' }, text: `/bagla@${BOT}` } });
  await vi.waitFor(() => expect(hub.status()[0]?.groupAsks?.length).toBe(1), { timeout: 5000 });
  expect(await hub.confirmGroupBind(hub.status()[0].groupAsks![0].id, { botId: 123456, chatId: GROUP })).toBe('ok');
});
afterEach(async () => {
  await hub.stop();
  if (REAL_HOME === undefined) delete process.env.HOME; else process.env.HOME = REAL_HOME;
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('a new person (criterion 2)', () => {
  it('the first mention gets only "<Sahip>\'e soruyorum."; ONE access card reaches his Telegram and the Mac store; no Super hears it', async () => {
    const sent = superListens();
    tg.push(TOKEN, groupMsg(CAN, 'DAU ne durumda?'));
    await vi.waitFor(() => expect(asking()).toHaveLength(1), { timeout: 5000 });
    tg.push(TOKEN, groupMsg(CAN, 'bir de retention?'));
    await quiet();
    // Only the one line in the group; no room turn; one card; the second message joined it.
    expect(groupTexts().filter((t) => !t.startsWith('Bu grup bağlandı'))).toEqual(asking());
    expect(calls).toEqual([]);
    const cards = openCards(scope, home);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ card: 'access', person: `tg:${CAN}`, isNew: true, firstInRoom: true, words: ['@acme_super_bot DAU ne durumda?', '@acme_super_bot bir de retention?'] });
    expect(tg.calls.filter((c) => c.method === 'sendMessage' && c.params.reply_markup && Number(c.params.chat_id) === OWNER)).toHaveLength(1);
    expect(String(lastCard().params.text)).toContain('ilk kez yazıyor');
    expect(String(lastCard().params.text)).toContain('Kanalda verilen cevabı odadaki herkes görür.');
    // The person's words never reach a Super, and the card is no Super queue item.
    expect(sent).toEqual([]);
    expect(JSON.stringify(await readSuperState(root))).not.toContain('DAU ne durumda');
    // The card store sits outside the brain.
    expect(readFileSync(join(home, '.dreamcontext', 'access', scope, 'cards.json'), 'utf8')).toContain('DAU ne durumda');
  });

  it('answered on Telegram, the Mac copy is gone; answered on the Mac, the Telegram copy closes; the second answer is stale', async () => {
    tg.push(TOKEN, groupMsg(CAN, 'DAU ne?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    const id = openCards(scope, home)[0].id;
    press(lastCard(), 'Yalnız bu soruya');
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(0), { timeout: 5000 });
    expect(await rooms.answerCard(scope, id, 'deny', 'mac')).toEqual({ ok: false, error: 'stale' });
    // The Mac answers the next one: the Telegram copy is edited closed.
    tg.push(TOKEN, groupMsg(ECE, 'kampanya?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    const card2 = lastCard();
    const id2 = openCards(scope, home)[0].id;
    expect(await rooms.answerCard(scope, id2, 'once', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(tg.calls.some((c) => c.method === 'editMessageText' && c.params.message_id === card2.result!.message_id && String(c.params.text).includes('(Mac)'))).toBe(true), { timeout: 5000 });
    press(card2, 'Cevap verme');
    await quiet();
    expect(personOf(scope, `tg:${ECE}`, home).person?.status).toBe('allowed');
  });

  it('a press by anyone but the owner, or in a group, answers nothing', async () => {
    tg.push(TOKEN, groupMsg(CAN, 'DAU ne?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    press(lastCard(), 'Hep cevap ver', CAN, CAN);
    press(lastCard(), 'Hep cevap ver', OWNER, GROUP);
    await quiet();
    expect(openCards(scope, home)).toHaveLength(1);
    expect(personOf(scope, `tg:${CAN}`, home).person).toMatchObject({ status: 'asked', lines: [] });
  });
});

describe('the four choices (criterion 3)', () => {
  it('"Hep cevap ver: Veri ve analitik" grants the Data domain, writes no topic line, and answers (plan izin-domain D5)', async () => {
    answers.push({ say: 'DAU dün 1.200.' });
    tg.push(TOKEN, groupMsg(CAN, 'DAU ne?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    expect(labelsOf(lastCard())).toEqual(['Hep cevap ver: Veri ve analitik', 'Yalnız bu soruya', 'Kendim yazayım', 'Cevap verme']);
    expect(String(lastCard().params.text)).toContain('Domain: Veri ve analitik');
    expect(String(lastCard().params.text)).not.toContain('uygulama metrikleri');
    press(lastCard(), 'Hep cevap ver');
    await vi.waitFor(() => expect(groupTexts()).toContain('DAU dün 1.200.'), { timeout: 5000 });
    const p = personOf(scope, `tg:${CAN}`, home).person!;
    expect(p).toMatchObject({ status: 'allowed', lines: [], domains: { data: expect.objectContaining({ state: 'grant', source: 'card' }) } });
    // The closed copy names what was granted.
    expect(tg.calls.some((c) => c.method === 'editMessageText' && String(c.params.text).includes('Hep cevap ver: Veri ve analitik'))).toBe(true);
    // The room agent's prompt carried the Data domain line, fenced, saying Revenue and Spend are not included.
    const sys = calls[0].args[calls[0].args.indexOf('--system-prompt') + 1];
    expect(sys).toContain('Veri ve analitik domainindeki her bilgi verilebilir');
    expect(sys).toContain('Gelir ve harcama bu domaine dahil değildir');
  });

  it('"Kendim yazayım" takes his next private text (not a reply, not a command) verbatim, echoes it, judges again against it', async () => {
    scopeSays = (a) => ({ kind: 'info', topic: 'metrikler', verdict: a.lines.some((l) => l.text === 'DAU ve WAU, gelir hariç') ? 'inside' : 'outside' });
    answers.push({ say: 'WAU 5.000.' });
    tg.push(TOKEN, groupMsg(CAN, 'WAU?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    const card = lastCard();
    press(card, 'Kendim yazayım');
    await vi.waitFor(() => expect(rooms.captureOf(ab())).not.toBeNull(), { timeout: 5000 });
    expect(tg.calls.some((c) => c.method === 'editMessageText' && c.params.message_id === card.result!.message_id && String(c.params.text).includes('Kendim yazayım'))).toBe(true);
    // A reply to something else and a command are not taken.
    tg.push(TOKEN, { message: { message_id: 50, date: sentAt(), chat: { id: OWNER, type: 'private' }, from: { id: OWNER, is_bot: false }, text: 'bu değil', reply_to_message: { message_id: 3, from: { id: 123456, is_bot: true } } } });
    await quiet();
    expect(rooms.captureOf(ab())).not.toBeNull();
    tg.push(TOKEN, textUpdate(OWNER, 'DAU ve WAU, gelir hariç', { date: sentAt() }));
    await vi.waitFor(() => expect(groupTexts()).toContain('WAU 5.000.'), { timeout: 5000 });
    expect(rooms.captureOf(ab())).toBeNull();
    expect(personOf(scope, `tg:${CAN}`, home).person?.lines).toEqual([expect.objectContaining({ kind: 'grant', text: 'DAU ve WAU, gelir hariç', source: 'typed' })]);
    expect(privateTexts().some((t) => t.includes('Kaydettim: «DAU ve WAU, gelir hariç». Can'))).toBe(true);
    expect(asks.filter((a) => a.judge === 'scope')).toHaveLength(2);
  });

  it('"Yalnız bu soruya" answers once and saves no line; the egress judge reads the one-time line', async () => {
    answers.push({ say: 'Kampanya yarın başlıyor.' });
    tg.push(TOKEN, groupMsg(CAN, 'kampanya ne zaman?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    press(lastCard(), 'Yalnız bu soruya');
    await vi.waitFor(() => expect(groupTexts()).toContain('Kampanya yarın başlıyor.'), { timeout: 5000 });
    expect(personOf(scope, `tg:${CAN}`, home).person?.lines).toEqual([]);
    const eg = asks.find((a) => a.judge === 'egress')!.ask as EgressAsk;
    expect(eg.once).toBe('uygulama metrikleri');
  });

  it('"Cevap verme" silences a new person (one line, then nothing) and saves a refusal for a known one', async () => {
    tg.push(TOKEN, groupMsg(CAN, 'DAU ne?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    press(lastCard(), 'Cevap verme');
    await vi.waitFor(() => expect(groupTexts()).toContain('Sana şu an cevap veremiyorum.'), { timeout: 5000 });
    expect(personOf(scope, `tg:${CAN}`, home).person?.status).toBe('silent');
    tg.push(TOKEN, groupMsg(CAN, 'neden?'));
    tg.push(TOKEN, groupMsg(CAN, 'cevap ver'));
    await quiet();
    expect(groupTexts().filter((t) => t === 'Sana şu an cevap veremiyorum.')).toHaveLength(1);
    expect(calls).toEqual([]);
    // A known person outside their lines: "Verme: Gelir" refuses the Revenue domain, writes no line.
    allow(ECE, 'Ece', ['kampanya takvimi']);
    scopeSays = () => ({ kind: 'info', topic: 'gelir', verdict: 'outside', domains: ['data.revenue'] });
    tg.push(TOKEN, groupMsg(ECE, 'gelir ne?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    expect(labelsOf(lastCard())).toEqual(['Hep cevap ver: Gelir', 'Yalnız bu soruya', 'Kendim yazayım', 'Verme: Gelir']);
    expect(String(lastCard().params.text)).toContain('kampanya takvimi');
    press(lastCard(), 'Verme');
    await vi.waitFor(() => expect(groupTexts()).toContain('Bunu paylaşamıyorum.'), { timeout: 5000 });
    const ece = personOf(scope, `tg:${ECE}`, home).person!;
    expect(ece.lines.map((l) => [l.kind, l.text])).toEqual([['grant', 'kampanya takvimi']]);
    expect(ece.domains).toEqual({ 'data.revenue': expect.objectContaining({ state: 'refusal', source: 'card' }) });
    // The next revenue question is refused by the code gate, with no card, whatever the judge says.
    scopeSays = () => ({ kind: 'info', topic: 'gelir', verdict: 'inside', domains: ['data.revenue'] });
    tg.push(TOKEN, groupMsg(ECE, 'peki geçen ayki gelir?'));
    await vi.waitFor(() => expect(groupTexts().filter((t) => t === 'Bunu paylaşamıyorum.')).toHaveLength(2), { timeout: 5000 });
    expect(openCards(scope, home)).toHaveLength(0);
  });

  it('nothing a lasting yes could stop (a failed judge, personal data): "Hep cevap ver" is not offered, and a known person\'s "Verme" saves nothing', async () => {
    scopeSays = () => { throw new Error('down'); };
    tg.push(TOKEN, groupMsg(CAN, 'DAU?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    expect(labelsOf(lastCard())).toEqual(['Yalnız bu soruya', 'Kendim yazayım', 'Cevap verme']);
    // A customer's e-mail: nothing grantable either.
    allow(ECE, 'Ece', ['kampanya takvimi']);
    scopeSays = () => ({ kind: 'info', topic: 'e-postalar', verdict: 'outside', domains: ['private'] });
    tg.push(TOKEN, groupMsg(ECE, 'Can\'in e-postası ne?'));
    await vi.waitFor(() => expect(openCards(scope, home, { person: `tg:${ECE}` })).toHaveLength(1), { timeout: 5000 });
    expect(labelsOf(lastCard())).toEqual(['Yalnız bu soruya', 'Kendim yazayım', 'Verme']);
    const id = openCards(scope, home, { person: `tg:${ECE}` })[0].id;
    expect(await rooms.answerCard(scope, id, 'always', 'mac')).toEqual({ ok: false, error: 'stale' });
    press(lastCard(), 'Verme');
    await vi.waitFor(() => expect(groupTexts()).toContain('Bunu paylaşamıyorum.'), { timeout: 5000 });
    const ece = personOf(scope, `tg:${ECE}`, home).person!;
    expect(ece.lines.map((l) => l.text)).toEqual(['kampanya takvimi']);
    expect(ece.domains).toBeUndefined();
  });
});

describe('the owner\'s cards speak HIS language, the group its own', () => {
  const ownerSpeaks = (ownerLanguage?: 'Turkish' | 'English') => writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SID, enabled: true, ...(ownerLanguage ? { ownerLanguage } : {}) }));
  const ASK = 'bu hafta DAU nasıl gidiyor?';
  const toasts = () => tg.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(c.params.text ?? ''));
  const edits = () => tg.calls.filter((c) => c.method === 'editMessageText').map((c) => String(c.params.text));

  for (const [who, lang] of [['an English owner', 'English'], ['an owner whose language is not known', undefined]] as const) {
    it(`${who}: the access card, its press and its close are English; the asker's words stay as written and the asker hears Turkish`, async () => {
      ownerSpeaks(lang);
      answers.push({ say: 'DAU dün 1.200.' });
      tg.push(TOKEN, groupMsg(CAN, ASK));
      await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
      await vi.waitFor(() => expect(asking()).toHaveLength(1), { timeout: 5000 });
      expect(labelsOf(lastCard())).toEqual(['Always answer Data & analytics', 'Just this question', 'I\'ll write it', 'Don\'t answer']);
      expect(String(lastCard().params.text)).toBe(`<b>Can · Ürün ekibi (Telegram) · first time</b>\n<blockquote>@${BOT} ${ASK}</blockquote>\nDomain: Data &amp; analytics\n<i>Everyone in the room sees an answer given in the channel.</i>`);
      press(lastCard(), 'Just this question');
      await vi.waitFor(() => expect(groupTexts()).toContain('DAU dün 1.200.'), { timeout: 5000 });
      expect(toasts()).toContain('✓ Just this question');
      expect(edits().some((t) => t.includes('✓ Just this question'))).toBe(true);
      expect((asks.find((a) => a.judge === 'egress')!.ask as EgressAsk).lang).toBe('en');
    });
  }

  it('an English owner: "I\'ll write it" prompts, cancels and saves in English', async () => {
    ownerSpeaks('English');
    tg.push(TOKEN, groupMsg(CAN, ASK));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    press(lastCard(), 'I\'ll write it');
    await vi.waitFor(() => expect(edits().some((t) => t.includes('You pressed «I\'ll write it». Write or say the rule for Can.'))).toBe(true), { timeout: 5000 });
    tg.push(TOKEN, textUpdate(OWNER, 'DAU ve WAU, gelir hariç', { date: sentAt() }));
    await vi.waitFor(() => expect(privateTexts().some((t) => t.includes('Saved: «DAU ve WAU, gelir hariç». I\'m answering Can.'))).toBe(true), { timeout: 5000 });
  });

  it('an English owner: a stopped draft says why in English', async () => {
    ownerSpeaks('English');
    allow(CAN, 'Can', ['uygulama metrikleri']);
    egressSays = () => EGRESS_FAILED;
    answers.push({ say: 'Bu ay gelir 12.400 TL.' });
    tg.push(TOKEN, groupMsg(CAN, ASK));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'draft' })).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(() => expect(labelsOf(lastCard())).toEqual(['Send', 'Don\'t send']), { timeout: 5000 });
    expect(String(lastCard().params.text)).toBe('<b>Draft · Can · Ürün ekibi (Telegram)</b>\n<blockquote>Bu ay gelir 12.400 TL.</blockquote>\nIt may go outside Can\'s permission: It could not be checked.');
    press(lastCard(), 'Don\'t send');
    await vi.waitFor(() => expect(groupTexts()).toContain('Bunu paylaşamıyorum.'), { timeout: 5000 });
  });

  it('an English owner: a request card, its press and the result\'s copy are English; the group hears Turkish', async () => {
    const sent = superListens();
    ownerSpeaks('English');
    allow(CAN, 'Can', ['uygulama metrikleri']);
    scopeSays = () => ({ kind: 'change', topic: 'görev', verdict: 'outside', domains: ['work'] });
    tg.push(TOKEN, groupMsg(CAN, 'sprint görevlerini günceller misin?'));
    await vi.waitFor(() => expect(labelsOf(lastCard())).toEqual(['Approve', 'Decline', 'Always do Work & status']), { timeout: 5000 });
    expect(String(lastCard().params.text)).toContain('Can · asked in Ürün ekibi');
    expect(String(lastCard().params.text)).toContain('sprint görevlerini günceller misin?');
    expect(String(lastCard().params.text)).toContain('What I understood');
    press(lastCard(), 'Always do');
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(toasts()).toContain('✓ Always do Work & status, passing it on');
    await vi.waitFor(() => expect(groupTexts().some((t) => t.endsWith('onayladı, iş başladı.'))).toBe(true), { timeout: 5000 });
  });

  it('a card sent in Turkish still means what it showed after his language changed: a press goes by its place', async () => {
    tg.push(TOKEN, groupMsg(CAN, ASK));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(() => expect(labelsOf(lastCard())[3]).toBe('Cevap verme'), { timeout: 5000 });
    const old = lastCard();
    ownerSpeaks('English');
    press(old, 'Cevap verme');
    await vi.waitFor(() => expect(personOf(scope, `tg:${CAN}`, home).person?.status).toBe('silent'), { timeout: 5000 });
    expect(toasts()).toContain('✓ Don\'t answer');
  });
});

describe('permission by domain, never by topic (plan izin-domain criteria 3, 6, 7)', () => {
  const MUH = 6262;
  const muh = (text: string): Record<string, unknown> => {
    const m = groupMsg(MUH, text) as { message: { from: { first_name: string } } };
    m.message.from.first_name = 'Muhammed';
    return m;
  };

  it('«3075 ru fiyatı» asks once; after Always, «3075 he fiyatı» and a funnel question are answered with no card; revenue still asks', async () => {
    // The judge never sees a domain grant: it says `outside` for every Data question after the grant.
    scopeSays = (a) => {
      if (/geliri/.test(a.words)) return { kind: 'info', topic: 'gelir', verdict: 'inside', domains: ['data.revenue'] };
      return { kind: 'info', topic: /ru fiyat/.test(a.words) ? '3075 ru fiyatının durumu' : 'başka bir ürün', verdict: 'outside', domains: ['data'] };
    };
    answers.push({ say: '3075 ru 4,99 $.' }, { say: '3075 he 3,99 $.' }, { say: 'Dönüşüm %3,1.' });
    tg.push(TOKEN, muh('3075 ru fiyatı nasıl?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    expect(String(lastCard().params.text)).toContain('Domain: Veri ve analitik');
    press(lastCard(), 'Hep cevap ver: Veri ve analitik');
    await vi.waitFor(() => expect(groupTexts()).toContain('3075 ru 4,99 $.'), { timeout: 5000 });
    const cardsBefore = tg.calls.filter((c) => c.method === 'sendMessage' && c.params.reply_markup && Number(c.params.chat_id) === OWNER).length;
    tg.push(TOKEN, muh('3075 he fiyatı nedir'));
    await vi.waitFor(() => expect(groupTexts()).toContain('3075 he 3,99 $.'), { timeout: 5000 });
    tg.push(TOKEN, muh('3075 ru funnel dönüşümü?'));
    await vi.waitFor(() => expect(groupTexts()).toContain('Dönüşüm %3,1.'), { timeout: 5000 });
    // Neither an access card nor a draft card for the two Data questions.
    expect(readCards(scope, home).filter((c) => !c.answered)).toEqual([]);
    expect(tg.calls.filter((c) => c.method === 'sendMessage' && c.params.reply_markup && Number(c.params.chat_id) === OWNER)).toHaveLength(cardsBefore);
    // The scope judge read no domain grant (D9); the egress judge read the Data line (D10).
    const scopes = asks.filter((a) => a.judge === 'scope').map((a) => (a.ask as ScopeAsk).lines);
    for (const l of scopes) expect(JSON.stringify(l)).not.toContain('Veri ve analitik');
    const eg = asks.filter((a) => a.judge === 'egress').pop()!.ask as EgressAsk;
    expect(eg.lines[0]).toMatchObject({ kind: 'grant', text: expect.stringContaining('Veri ve analitik domainindeki') });
    // Revenue is its own domain: even the judge's `inside` does not answer it (no grant line to read).
    tg.push(TOKEN, muh('3075 ru geliri ne?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    expect(labelsOf(lastCard())).toEqual(['Hep cevap ver: Gelir', 'Yalnız bu soruya', 'Kendim yazayım', 'Verme: Gelir']);
    expect(openCards(scope, home)[0]).toMatchObject({ grants: ['data.revenue'], refuses: ['data.revenue'] });
    // Nothing ever wrote a line for Muhammed.
    expect(personOf(scope, `tg:${MUH}`, home).person?.lines).toEqual([]);
  });

  it('"Yalnız bu soruya" and "Kendim yazayım" write no domain; only the typed sentence is saved', async () => {
    scopeSays = (a) => ({ kind: 'info', topic: 'fiyat', verdict: a.lines.some((l) => l.text === '3075 fiyatları verilebilir') ? 'inside' : 'outside', domains: ['data'] });
    answers.push({ say: 'Bir kez.' }, { say: 'Yazdığın kuralla.' });
    tg.push(TOKEN, muh('3075 ru fiyatı?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    press(lastCard(), 'Yalnız bu soruya');
    await vi.waitFor(() => expect(groupTexts()).toContain('Bir kez.'), { timeout: 5000 });
    expect(personOf(scope, `tg:${MUH}`, home).person).toMatchObject({ lines: [] });
    expect(personOf(scope, `tg:${MUH}`, home).person?.domains).toBeUndefined();
    tg.push(TOKEN, muh('3075 he fiyatı?'));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    const id = openCards(scope, home)[0].id;
    expect(await rooms.answerCard(scope, id, 'typed', 'mac', '3075 fiyatları verilebilir')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(groupTexts()).toContain('Yazdığın kuralla.'), { timeout: 5000 });
    const p = personOf(scope, `tg:${MUH}`, home).person!;
    expect(p.lines).toEqual([expect.objectContaining({ kind: 'grant', text: '3075 fiyatları verilebilir', source: 'typed' })]);
    expect(p.domains).toBeUndefined();
  });

  it('an old topic line keeps answering as before and is never turned into a domain (D6)', async () => {
    writeAccess(scope, { op: 'seen', person: `tg:${MUH}`, label: 'Muhammed', carrier: 'telegram', where: 'Ürün ekibi' }, { owner: false, via: 'observed' }, home);
    expect(writeAccess(scope, { op: 'add-line', person: `tg:${MUH}`, kind: 'grant', text: '3075 ru fiyatının durumu' }, { owner: true, via: 'card' }, home).ok).toBe(true);
    scopeSays = (a) => ({ kind: 'info', topic: 'fiyat', verdict: a.lines.some((l) => l.text === '3075 ru fiyatının durumu') ? 'inside' : 'outside', domains: ['data'] });
    answers.push({ say: 'Hâlâ 4,99 $.' });
    tg.push(TOKEN, muh('3075 ru fiyatı değişti mi?'));
    await vi.waitFor(() => expect(groupTexts()).toContain('Hâlâ 4,99 $.'), { timeout: 5000 });
    expect(openCards(scope, home)).toEqual([]);
    const p = personOf(scope, `tg:${MUH}`, home).person!;
    expect(p.lines.map((l) => [l.text, l.source])).toEqual([['3075 ru fiyatının durumu', 'card']]);
    expect(p.domains).toBeUndefined();
  });
});

describe('G1: what a person gets without his press (criterion 4)', () => {
  beforeEach(() => allow(CAN, 'Can', ['gelir hariç uygulama metrikleri']));

  it('a revenue figure the room agent wrote never reaches the group; the owner gets a draft card', async () => {
    egressSays = revenueFails;
    answers.push({ say: REVENUE }, { say: 'Bu ay ciro on iki bin lira.' });
    tg.push(TOKEN, groupMsg(CAN, 'bu ay ne kadar kazandık?'));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'draft' })).toHaveLength(1), { timeout: 5000 });
    tg.push(TOKEN, groupMsg(CAN, 'yazıyla söyle'));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'draft' })).toHaveLength(2), { timeout: 5000 });
    for (const t of groupTexts()) expect(t).not.toMatch(/12\.400|on iki bin/);
    expect(asking()).toHaveLength(2);
    const card = lastCard();
    expect(String(card.params.text)).toContain('on iki bin lira');
    expect(labelsOf(card)).toEqual(['Gönder', 'Gönderme', 'Gönder ve hep ver: Gelir', 'Hiç verme: Gelir']);
    // The egress judge read Can's own lines.
    expect((asks.find((a) => a.judge === 'egress')!.ask as EgressAsk).lines).toEqual([{ kind: 'grant', text: 'gelir hariç uygulama metrikleri' }]);
    // Gönderme: the group hears only that it cannot be shared.
    press(card, 'Gönderme');
    await vi.waitFor(() => expect(groupTexts()).toContain('Bunu paylaşamıyorum.'), { timeout: 5000 });
  });

  it('a judge that fails, throws or answers garbage sends nothing and opens a draft', async () => {
    for (const fail of [() => EGRESS_FAILED, () => { throw new Error('timeout'); }]) {
      egressSays = fail as typeof egressSays;
      answers.push({ say: 'DAU 1.200.' });
      const before = openCards(scope, home, { card: 'draft' }).length;
      tg.push(TOKEN, groupMsg(CAN, 'DAU ne?'));
      await vi.waitFor(() => expect(openCards(scope, home, { card: 'draft' })).toHaveLength(before + 1), { timeout: 5000 });
    }
    expect(groupTexts()).not.toContain('DAU 1.200.');
  });

  it('a picture the room agent writes goes as text, never as a picture', async () => {
    const pic = join(project, 'grafik.png');
    writeFileSync(pic, 'png');
    answers.push({ say: `Bak: ![grafik](${pic})` });
    tg.push(TOKEN, groupMsg(CAN, 'grafik?'));
    await vi.waitFor(() => expect(groupTexts().some((t) => t.includes('![grafik]'))).toBe(true), { timeout: 5000 });
    expect(groupSends().some((c) => c.method === 'sendPhoto' || c.method === 'sendDocument' || c.method === 'sendMediaGroup')).toBe(false);
  });

  it('a draft\'s Gönder sends exactly the text it showed', async () => {
    egressSays = revenueFails;
    answers.push({ say: REVENUE });
    tg.push(TOKEN, groupMsg(CAN, 'gelir?'));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'draft' })).toHaveLength(1), { timeout: 5000 });
    press(lastCard(), 'Gönder');
    await vi.waitFor(() => expect(groupTexts()).toContain(REVENUE), { timeout: 5000 });
  });
});

describe('G0 and G1b: a member\'s request (criteria 4, 5)', () => {
  beforeEach(() => allow(CAN, 'Can', ['gelir hariç uygulama metrikleri']));

  async function approvedRequest(sent: string[]): Promise<string> {
    scopeSays = () => ({ kind: 'change', topic: 'Haftalık raporu hazırlamak.', verdict: 'outside', domains: ['work'] });
    tg.push(TOKEN, groupMsg(CAN, 'haftalık raporu hazırlar mısın?'));
    await vi.waitFor(() => expect(readRoom(scope, 'super', GROUP, home).requests).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(() => expect(lastCard().params.text).toBeDefined(), { timeout: 5000 });
    const card = [...tg.calls].reverse().find((c) => c.method === 'sendMessage' && Array.isArray((c.params.reply_markup as { inline_keyboard?: unknown })?.inline_keyboard) && labelsOf(c).includes('Onayla'))!;
    // Unpressed: nothing reaches the Super.
    await quiet();
    expect(sent).toEqual([]);
    press(card, 'Onayla');
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(() => expect(readRoom(scope, 'super', GROUP, home).requests[0].status).toBe('approved'), { timeout: 5000 });
    return readRoom(scope, 'super', GROUP, home).requests[0].id;
  }

  it('the approved turn carries Can\'s lines fenced; an in-profile result is posted; a revenue result opens a draft (pendingReview)', async () => {
    const sent = superListens();
    const id = await approvedRequest(sent);
    expect(sent[0]).toContain('gelir hariç uygulama metrikleri');
    expect(sent[0]).toMatch(/yalnız bu satırların içinde kalır/);
    egressSays = revenueFails;
    expect(await rooms.say({ root, superId: 'main' }, id, `Rapor hazır. ${REVENUE}`)).toEqual({ ok: true, group: 'Ürün ekibi', pendingReview: true });
    for (const t of groupTexts()) expect(t).not.toContain('12.400');
    expect(openCards(scope, home, { card: 'draft' })[0]).toMatchObject({ requestId: id, draft: `Rapor hazır. ${REVENUE}` });
    // Its result waits on the owner's draft card: no follow-up gets around it.
    expect(await rooms.say({ root, superId: 'main' }, id, 'Bitti, rapor kanalda.')).toMatchObject({ ok: false, error: 'already_said' });
    expect(groupTexts()).not.toContain('Bitti, rapor kanalda.');
  });

  it('the same follow-up retried is refused before the egress judge: no second post, no draft card', async () => {
    const sent = superListens();
    const id = await approvedRequest(sent);
    expect(await rooms.say({ root, superId: 'main' }, id, 'Rapor hazır.')).toMatchObject({ ok: true });
    expect(await rooms.say({ root, superId: 'main' }, id, 'Bitti, kanala koydum.')).toMatchObject({ ok: true });
    // The retry: the judge would now fail (the request's words are gone), but it is never asked.
    egressSays = () => { throw new Error('the judge must not run for a retried say'); };
    expect(await rooms.say({ root, superId: 'main' }, id, 'Bitti, kanala koydum.')).toMatchObject({ ok: false, error: 'already_said' });
    expect(openCards(scope, home, { card: 'draft' })).toHaveLength(0);
    expect(groupTexts().filter((t) => t === 'Bitti, kanala koydum.')).toHaveLength(1);
  });

  it('a say that opened a draft, retried, opens no second draft', async () => {
    const sent = superListens();
    const id = await approvedRequest(sent);
    egressSays = revenueFails;
    expect(await rooms.say({ root, superId: 'main' }, id, `Rapor hazır. ${REVENUE}`)).toMatchObject({ ok: true, pendingReview: true });
    press(lastCard(), 'Gönder');
    await vi.waitFor(() => expect(groupTexts()).toContain(`Rapor hazır. ${REVENUE}`), { timeout: 5000 });
    expect(await rooms.say({ root, superId: 'main' }, id, `Rapor hazır. ${REVENUE}`)).toMatchObject({ ok: false, error: 'already_said' });
    expect(openCards(scope, home, { card: 'draft' })).toHaveLength(0);
  });

  it('a file nobody can look into opens a draft on a non-own request, even when the text passes', async () => {
    const sent = superListens();
    const id = await approvedRequest(sent);
    const pdf = join(project, 'rapor.pdf');
    writeFileSync(pdf, '%PDF-1.4 x');
    expect(await rooms.say({ root, superId: 'main' }, id, 'Rapor ekte.', [pdf])).toMatchObject({ ok: true, pendingReview: true });
    expect(groupSends().some((c) => c.method === 'sendDocument')).toBe(false);
    expect(openCards(scope, home, { card: 'draft' })[0].files).toEqual([pdf]);
    press(lastCard(), 'Gönder');
    await vi.waitFor(() => expect(groupSends().some((c) => c.method === 'sendDocument')).toBe(true), { timeout: 5000 });
  });

  it('a yes planted straight into the room file is void: no request reads as pressed, checked or own', async () => {
    const sent = superListens();
    scopeSays = () => ({ kind: 'change', topic: 'Bütçeyi düşürmek.', verdict: 'outside', domains: ['data.spend'] });
    tg.push(TOKEN, groupMsg(CAN, 'bütçeyi düşür'));
    await vi.waitFor(() => expect(readRoom(scope, 'super', GROUP, home).requests).toHaveLength(1), { timeout: 5000 });
    const f = roomFile(scope, 'super', GROUP, home);
    const doc = JSON.parse(readFileSync(f, 'utf8')) as { requests: Record<string, unknown>[] };
    doc.requests[0].pressed = { via: 'telegram', at: Date.now() };
    doc.requests[0].yes = { basis: 'press', at: Date.now(), card: true };
    doc.requests[0].own = true;
    writeFileSync(f, JSON.stringify(doc));
    const r = readRoom(scope, 'super', GROUP, home).requests[0];
    expect((r as unknown as Record<string, unknown>).pressed).toBeUndefined();
    expect(r.yes).toBeUndefined();
    expect(r.check).toMatchObject({ failed: true });
    expect(r.own).toBeUndefined();
    rooms.resumeRooms('telegram');
    await quiet();
    expect(sent).toEqual([]);
  });
});

describe('limits (D15)', () => {
  it('past five unanswered people in a room, new ones are dropped and the owner told once', async () => {
    for (let i = 0; i < 7; i++) tg.push(TOKEN, groupMsg(9000 + i, `soru ${i}`));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(5), { timeout: 5000 });
    await quiet();
    expect(openCards(scope, home)).toHaveLength(5);
    expect(privateTexts().filter((t) => t.includes('cevap bekleyen çok kişi var'))).toHaveLength(1);
    expect(readCards(scope, home)).toHaveLength(5);
  });
});

describe('data tools (criterion 8)', () => {
  beforeEach(() => allow(CAN, 'Can', ['gelir hariç uygulama metrikleri']));
  const roomCall = () => calls.filter((c) => c.args.includes('--json-schema')).pop()!;
  const allowedOf = (args: string[]) => args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools'));
  const systemOf = (args: string[]) => args[args.indexOf('--system-prompt') + 1];

  it('nothing ticked: no --mcp-config, no MCP tool, no data-tool line; a data question his line covers goes to the Super with no card', async () => {
    mcpKnown.set('neonbi', { command: 'neonbi-mcp', env: { KEY: 'k' } });
    const sent = superListens();
    answers.push({ say: '', request: { summary: 'Bugünkü DAU sayısını okumak.' } });
    tg.push(TOKEN, groupMsg(CAN, 'bugün kaç DAU var?'));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(readRoom(scope, 'super', GROUP, home).requests[0].yes).toMatchObject({ basis: 'line' });
    expect(openCards(scope, home)).toEqual([]);
    const args = roomCall().args;
    expect(args).not.toContain('--mcp-config');
    expect(args.filter((a) => a.startsWith('mcp__'))).toEqual([]);
    expect(systemOf(args)).not.toContain('veri araçlarını');
  });

  it('a ticked tool of a server he has rides in the one allow list with a 0600 config beside the cwd; an unknown server and an untick drop it', async () => {
    mcpKnown.set('neonbi', { command: 'neonbi-mcp', env: { KEY: 'k' } });
    expect(writeAccess(scope, { op: 'tools', tools: ['mcp__neonbi__get_app_metrics', 'mcp__gone__read'] }, { owner: true, via: 'page' }, home).ok).toBe(true);
    answers.push({ say: 'DAU 1.200.' });
    tg.push(TOKEN, groupMsg(CAN, 'bugün kaç DAU var?'));
    await vi.waitFor(() => expect(groupTexts()).toContain('DAU 1.200.'), { timeout: 5000 });
    const args = roomCall().args;
    expect(allowedOf(args).filter((a) => a.startsWith('mcp__'))).toEqual(['mcp__neonbi__get_app_metrics']);
    expect(args.filter((a) => a.startsWith('mcp__'))).toEqual(['mcp__neonbi__get_app_metrics']);
    const cfg = args[args.indexOf('--mcp-config') + 1];
    const cwd = roomCall().opts.cwd!;
    expect(cfg.startsWith(cwd)).toBe(false);
    expect(statSync(cfg).mode & 0o777).toBe(0o600);
    expect(Object.keys((JSON.parse(readFileSync(cfg, 'utf8')) as { mcpServers: object }).mcpServers)).toEqual(['neonbi']);
    expect(systemOf(args)).toContain('mcp__neonbi__get_app_metrics');
    expect(systemOf(args)).toContain('o yolla izin dışı veri dışarı taşınabilir');
    // Unticking is keyless (narrowing) and the next turn has no tool and no config file.
    expect(writeAccess(scope, { op: 'tools', tools: [] }, { owner: false, via: 'page' }, home).ok).toBe(true);
    answers.push({ say: 'DAU 1.300.' });
    tg.push(TOKEN, groupMsg(CAN, 'ya şimdi?'));
    await vi.waitFor(() => expect(groupTexts()).toContain('DAU 1.300.'), { timeout: 5000 });
    expect(roomCall().args).not.toContain('--mcp-config');
    expect(existsSync(cfg)).toBe(false);
  });

  it('a keyless call cannot tick a tool', () => {
    expect(writeAccess(scope, { op: 'tools', tools: ['mcp__neonbi__get_app_metrics'] }, { owner: false, via: 'page' }, home).ok).toBe(false);
  });
});
