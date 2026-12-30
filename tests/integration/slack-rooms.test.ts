/**
 * Slack agents as rooms of the shared room runner (slack-uye-botlari C1-C4; criteria 2-6, 9, 11)
 * against a fake Slack that holds one app per agent and reaches the REAL ingress over HTTP with
 * signed requests, a fake Telegram, a fake room agent and stub judges. Never the real Slack.
 * Fictional people and project only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram, textUpdate } from '../helpers/fake-telegram.js';
import { CFG_ACCESS, CFG_REFRESH, FakeSlack } from '../helpers/fake-slack.js';
import { zipOf } from '../helpers/zip.js';
import { TelegramHub } from '../../src/server/telegram/hub.js';
import { wireTelegramRooms, type RoomRunner } from '../../src/server/telegram/room-agent.js';
import { SLACK_NOTICES, SlackHubs } from '../../src/server/slack/hub.js';
import { SlackIngress } from '../../src/server/slack/ingress.js';
import * as reg from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { readRoom, scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { _resetAccessMemory, personOf, writeAccess } from '../../src/lib/access/profiles.js';
import { openCards } from '../../src/server/access/cards.js';
import { SLACK_BOT_SCOPES } from '../../src/lib/slack/contract.js';
import { readCursor, updateCursor, readSlackApps, readSlackConfig, forgetHeldSlackHashes } from '../../src/lib/slack/store.js';
import { configAccess, saveConfigToken } from '../../src/lib/slack/config-token.js';
import { setMuted, setUpAgentApp } from '../../src/lib/slack/apps.js';
import { agentAbsent, createAgent, removeAgent } from '../../src/lib/agents/store.js';
import type { EgressResult, ScopeResult } from '../../src/lib/access/judge.js';
import type { AccessJudge, EgressAsk, ScopeAsk } from '../../src/server/access/judge-run.js';
import type { ClaudeExecOptions, ClaudeExecution } from '../../src/lib/automations/runner.js';

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BOT = 'acme_super_bot';
const OWNER_TG = 777;
const SID = '11111111-2222-4333-8444-555555555555';
const ROOM_SID = '33333333-2222-4333-8444-555555555555';
const CH = 'C0URUN';
const HOST = 'mac-abcdefgh.dreamcontext.app';

const REAL_HOME = process.env.HOME;
let home: string; let project: string; let root: string; let scope: string;
let tg: FakeTelegram; let hub: TelegramHub; let rooms: RoomRunner;
let slack: FakeSlack; let hubs: SlackHubs; let ingress: SlackIngress;
let answers: unknown[];
let calls: { args: string[]; opts: ClaudeExecOptions }[];
let scopeSays: (a: ScopeAsk) => ScopeResult;
let egressSays: (a: EgressAsk) => EgressResult;
let banners: string[];
let base: number;
const ts = (n: number) => `${base + n}.000100`;

const judge: AccessJudge = { scope: async (a) => scopeSays(a), egress: async (a) => egressSays(a) };

const quiet = () => new Promise((r) => setTimeout(r, 80));

function fakeExec(args: string[], opts: ClaudeExecOptions): Promise<ClaudeExecution> {
  calls.push({ args, opts });
  onExec?.();
  const bad = raw.shift();
  if (bad) return Promise.resolve({ spawned: true, timedOut: false, exitCode: 0, stdout: '', stderrTail: '', startedAt: new Date(), finishedAt: new Date(), result: null, ...bad });
  const a = answers.shift() ?? { say: 'Bilmiyorum.' };
  const out = JSON.stringify({ type: 'result', is_error: false, session_id: ROOM_SID, structured_output: a });
  return Promise.resolve({ spawned: true, timedOut: false, exitCode: 0, stdout: out, stderrTail: '', startedAt: new Date(), finishedAt: new Date(), result: null });
}

/** The next message asks for something to be done, in a domain the person was not given. */
function asksFor(topic: string, domain: 'work' | 'product'): void {
  scopeSays = () => ({ kind: 'change', topic, verdict: 'outside', domains: [domain] });
}

function allow(user: string, label: string, lines: string[]): void {
  const person = `slack:T0ACME:${user}`;
  writeAccess(scope, { op: 'seen', person, label, carrier: 'slack', where: '#urun' }, { owner: false, via: 'observed' }, home);
  for (const l of lines) expect(writeAccess(scope, { op: 'add-line', person, kind: 'grant', text: l }, { owner: true, via: 'page' }, home).ok).toBe(true);
}

/** Runs that end without an answer, before `answers`; the log lines they leave. */
let raw: Partial<ClaudeExecution>[] = [];
let logs: string[] = [];
let onExec: (() => void) | null = null;
/** The messages a 👀 landed on, by ts. */
const reactions = () => slack.calls.filter((c) => c.method === 'reactions.add').map((c) => String(c.params.timestamp));

/** What each turn carried beside its text (`own`, `ownVia`): the owner-words ledger's input. */
let metas: Array<{ own?: string; ownVia?: string }> = [];

function superListens(): string[] {
  const sent: string[] = [];
  metas = [];
  reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
  reg.registerChatInjector(SID, { sessionId: SID, chatRegistryId: SID, sendOwnerText: vi.fn(async (t: string, m: { own?: string; ownVia?: string }) => { sent.push(t); metas.push({ own: m.own, ownVia: m.ownVia }); return { ok: true as const }; }), interrupt: vi.fn() });
  return sent;
}

/** "Add to Slack" pressed and Allow given: the agent's app installed and in `channels`. */
async function install(target: string, name: string, channels = [{ id: CH, name: 'urun' }]): Promise<string> {
  const cfg = await configAccess(hubs.web, home);
  const r = await setUpAgentApp({ web: hubs.web, cfgToken: cfg!, scope, target, name, clashName: `${name} (acme)`, host: HOST, home, verifyWaitMs: 2000, sleep: (ms) => new Promise((x) => setTimeout(x, Math.min(ms, 20))) });
  expect(r).toMatchObject({ ok: true });
  const url = hubs.authorizeUrl(scope, target)!;
  expect(url).toContain('https://slack.com/oauth/v2/authorize?');
  const back = await slack.hit(slack.allow(url));
  expect(back.status).toBe(200);
  expect(back.body).toContain('Done');
  const appId = (r as { appId: string }).appId;
  slack.apps.get(appId)!.channels = channels;
  await hubs.channelsOf(scope, target, true);
  return appId;
}

const postsBy = (appId: string) => slack.posts().filter((p) => p.app === appId && p.channel === CH);
const msg = (user: string, text: string, t: string, extra: Record<string, unknown> = {}) => ({ user, text, ts: t, ...extra });

async function pairSuperTelegram(): Promise<void> {
  const start = await hub.beginPairing({ scope, target: 'super', token: TOKEN, projectName: 'acme', contextRoot: root });
  await quiet();
  tg.push(TOKEN, textUpdate(OWNER_TG, `/start ${new URL(start.deepLink).searchParams.get('start')}`));
  await vi.waitFor(() => expect(hub.pairingPreview(start.pairingId)).not.toBeNull(), { timeout: 5000 });
  expect(await hub.confirmPairing(start.pairingId, { botId: 123456, userId: OWNER_TG })).toBe('ok');
  await quiet();
}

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

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'slk-home-'));
  // The owner's language rule is read from HOME: never the real machine's.
  process.env.HOME = home;
  project = mkdtempSync(join(tmpdir(), 'slk-proj-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: project }] }));
  scope = scopeOfContextRoot(root);
  reg._resetChatRegistry();
  resetWindowControl();
  _resetAccessMemory();
  forgetHeldSlackHashes();
  tg = new FakeTelegram();
  tg.addBot(TOKEN, BOT);
  answers = []; calls = []; banners = []; raw = []; logs = []; onExec = null;
  scopeSays = () => ({ kind: 'info', topic: 'uygulama metrikleri', verdict: 'inside', domains: ['data'] });
  egressSays = () => ({ domains: [], refused: false, pass: true, why: '' });
  hub = new TelegramHub({ home, fetchImpl: tg.fetch, pollTimeoutS: 0, sleep: async () => {}, vaults: () => [{ name: 'acme', contextRoot: root }], openLink: () => {}, injectorWaitMs: 300 });
  rooms = wireTelegramRooms(hub, { log: (l) => logs.push(l), exec: fakeExec, brain: (r) => realpathSync(r), memory: async () => '', env: () => ({}), cli: { execPath: process.execPath, entry: join(project, 'cli.js') }, judge, fileRoots: () => [project], isGitIgnored: () => false, mcpServers: () => new Map() });
  await hub.start();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SID, enabled: true, ownerLanguage: 'Turkish' }));
  resetSuperIndex();
  await readSuperState(root);
  createAgent(root, { slug: 'atlas', title: 'Atlas', prompt: 'You plan the business.' }, { approve: { now: new Date() } });

  slack = new FakeSlack();
  slack.users = { U0DENIZ: { name: 'Deniz' }, U0CAN: { name: 'Can' }, U0ECE: { name: 'Ece' } };
  hubs = new SlackHubs(hub, { fetch: slack.fetch, host: () => HOST, vaults: () => [{ name: 'acme', contextRoot: root }], notify: (_t, b) => banners.push(b), holdMs: 300 });
  ingress = new SlackIngress({ hub: () => hubs, home });
  slack.ingress = `http://127.0.0.1:${await ingress.start()}`;
  hubs.start();
  expect(await saveConfigToken(hubs.web, CFG_ACCESS(1), CFG_REFRESH(1), home)).toEqual({ ok: true });
  base = Math.floor(Date.now() / 1000) + 5;
});

afterEach(async () => {
  hubs.stop();
  await ingress.stop();
  await hub.stop();
  if (REAL_HOME === undefined) delete process.env.HOME; else process.env.HOME = REAL_HOME;
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('Add to Slack (criterion 2)', () => {
  it('one press creates the app with no event block, sets the URL after Slack\'s signed challenge, and Allow installs it; the installer becomes the owner', async () => {
    const appId = await install('super', 'acme Super');
    const created = slack.calls.find((c) => c.method === 'apps.manifest.create')!;
    expect(JSON.parse(created.params.manifest).settings.event_subscriptions).toBeUndefined();
    const app = readSlackApps(scope, home).apps!.agents.super;
    expect(app).toMatchObject({ appId, state: 'installed', botUserId: 'U0BOTA', name: 'acme Super' });
    expect(readSlackConfig(home).config).toMatchObject({ team: { id: 'T0ACME' }, ownerUserId: 'U0DENIZ', ownerLabel: 'Deniz' });
    // A restart (a fresh process) still knows the installed agent and the owner.
    forgetHeldSlackHashes();
    expect(readSlackApps(scope, home).apps!.agents.super.state).toBe('installed');
    expect(readSlackConfig(home).config!.ownerUserId).toBe('U0DENIZ');
  });

  it('a second Slack user\'s first install is refused and the app deleted; a reinstall by another user changes nothing', async () => {
    await install('super', 'acme Super');
    // Atlas installed by someone else: refused, its app gone.
    const cfg = await configAccess(hubs.web, home);
    const r = await setUpAgentApp({ web: hubs.web, cfgToken: cfg!, scope, target: 'atlas', name: 'Atlas', clashName: 'Atlas (acme)', host: HOST, home, verifyWaitMs: 2000, sleep: (ms) => new Promise((x) => setTimeout(x, Math.min(ms, 20))) });
    expect(r.ok).toBe(true);
    slack.installer = 'U0CAN';
    const back = await slack.hit(slack.allow(hubs.authorizeUrl(scope, 'atlas')!));
    expect(back.status).toBe(403);
    expect(readSlackApps(scope, home).apps!.agents.atlas).toBeUndefined();
    expect([...slack.apps.values()].some((a) => (a.manifest.display_information as { name: string }).name === 'Atlas')).toBe(false);
    // The Super reinstalled by another user: still Deniz's, still installed.
    const before = readSlackApps(scope, home).apps!.agents.super.botToken;
    const again = await slack.hit(slack.allow(hubs.authorizeUrl(scope, 'super')!));
    expect(again.status).toBe(403);
    expect(readSlackApps(scope, home).apps!.agents.super).toMatchObject({ state: 'installed', botToken: before });
    expect(readSlackConfig(home).config!.ownerUserId).toBe('U0DENIZ');
  });

  it('a used or other app\'s state is never exchanged', async () => {
    await install('super', 'acme Super');
    const url = hubs.authorizeUrl(scope, 'super')!;
    const back = slack.allow(url);
    expect((await slack.hit(back)).status).toBe(200);
    const exchanges = slack.calls.filter((c) => c.method === 'oauth.v2.access').length;
    expect((await slack.hit(back)).status).toBe(400);
    expect(slack.calls.filter((c) => c.method === 'oauth.v2.access').length).toBe(exchanges);
  });
});

describe('a new person (criterion 5)', () => {
  it('a stranger\'s first mention: one line in the thread from the agent\'s own app, ONE access card on the Mac (no Telegram anywhere), nothing reaches a session; the Mac press answers in the thread', async () => {
    const appId = await install('super', 'acme Super');
    const sent = superListens();
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> DAU ne?', ts(1)));
    await vi.waitFor(() => expect(postsBy(appId)).toHaveLength(1), { timeout: 5000 });
    expect(postsBy(appId)[0].text.endsWith(' soruyorum.')).toBe(true);
    expect(postsBy(appId)[0].thread).toBe(ts(1));
    const cards = openCards(scope, home);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ card: 'access', person: 'slack:T0ACME:U0CAN' });
    expect(tg.calls.filter((c) => c.method === 'sendMessage')).toEqual([]);
    expect(calls).toEqual([]);
    expect(sent).toEqual([]);
    expect(banners.length).toBeGreaterThan(0);
    answers.push({ say: 'DAU 1.240.' });
    expect(await rooms.answerCard(scope, cards[0].id, 'once', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('DAU 1.240.'), { timeout: 5000 });
    expect(postsBy(appId).find((p) => p.text === 'DAU 1.240.')!.thread).toBe(ts(1));
  });

  it('a member with no bot of its own: the card\'s copy rides the Super\'s live Telegram bot; a press there answers it', async () => {
    await pairSuperTelegram();
    const atlas = await install('atlas', 'Atlas');
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> DAU ne?', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(() => expect(labelsOf(lastCard())).toEqual(expect.arrayContaining([expect.stringMatching(/^Yalnız bu soruya/)])), { timeout: 5000 });
    answers.push({ say: 'DAU 1.240.' });
    press(lastCard(), 'Yalnız bu soruya');
    await vi.waitFor(() => expect(postsBy(atlas).map((p) => p.text)).toContain('DAU 1.240.'), { timeout: 5000 });
    expect(openCards(scope, home)).toEqual([]);
  });

  it('the owner\'s own mention reaches his Super with no card, and the Super\'s say lands in the thread', async () => {
    const appId = await install('super', 'acme Super');
    const sent = superListens();
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> haftalık raporu hazırla', ts(1)));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(sent[0]).toContain('haftalık raporu hazırla');
    expect(openCards(scope, home)).toEqual([]);
    const req = readRoom(scope, 'super', `slack-${CH}`, home).requests[0];
    expect(req).toMatchObject({ own: true, thread: ts(1), personId: 'slack:T0ACME:U0DENIZ' });
    expect(await rooms.say({ root, superId: 'main' }, req.id, 'Rapor hazır.')).toMatchObject({ ok: true });
    expect(postsBy(appId).find((p) => p.text === 'Rapor hazır.')).toMatchObject({ thread: ts(1) });
  });

  it('whether a request can still be written to (kanal-sonuc-borcu): open, another Super\'s, too old, its bot not connected yet, its record gone', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> haftalık raporu hazırla', ts(1)));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    const id = readRoom(scope, 'super', `slack-${CH}`, home).requests[0].id;
    await vi.waitFor(() => expect(rooms.requestState(root, 'main', id)).toBe('open'), { timeout: 5000 });
    await rooms.say({ root, superId: 'main' }, id, 'Başladım.');
    expect(rooms.requestState(root, 'main', id)).toBe('open');
    expect(rooms.requestState(root, 'm:atlas', id)).toBe('gone');
    expect(rooms.requestState(root, 'main', 'zzzzz00000')).toBe('gone');
    const find = vi.spyOn(rooms.registry, 'findRequest').mockReturnValue(null);
    expect(rooms.requestState(root, 'main', id)).toBe('wait');
    find.mockRestore();
    const clock = vi.spyOn(hub as unknown as { now: () => number }, 'now').mockReturnValue(Date.now() + 4 * 24 * 3_600_000);
    expect(rooms.requestState(root, 'main', id)).toBe('gone');
    clock.mockRestore();
  });
});

describe('a Slack room request is Slack\'s own (slack-oda-gorunum)', () => {
  const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32, 1)]);
  const file = (id: string, name: string, mimetype = 'image/png') => ({ id, name, mimetype, size: PNG.length, url_private_download: `https://files.slack.com/files-pri/T0ACME-${id}/download/${name}` });

  it('the turn opens with its Slack room header; his tagged message\'s file and a shared message\'s file are saved and named by path; the prompt lets files go to the thread', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    const own = file('F0OWN1', 'plan.png');
    const shared = file('F0FAT1', 'image.png');
    slack.fileBytes[own.url_private_download] = PNG;
    slack.fileBytes[shared.url_private_download] = PNG;
    await slack.say(CH, msg('U0DENIZ', 'ne görüyorsun burada <@U0BOTA>', ts(1), {
      subtype: 'file_share', files: [own],
      attachments: [{ is_share: true, author_name: 'Fatih', text: 'bu ekran', files: [shared] }],
    }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    const body = sent[0];
    expect(body).toMatch(/\[Room request id=[a-z0-9]{10} via=slack room="#urun" from="Deniz"\]/);
    expect(body).not.toContain('Slack kanalına dosya gitmez');
    expect(body).toContain('kanala (isteğin konusuna) gidebilir');
    expect(body).toContain('Fatih: bu ekran');
    const drops = (body.match(/\/tmp\/agent-drops\/slack-[^\s]+\.png/g) ?? []);
    expect(drops).toHaveLength(2);
    // His word for the ledger is only what he typed: never the shared message or a file line.
    expect(metas[0]?.ownVia).toBe('slack');
    expect(metas[0]?.own).toContain('ne görüyorsun burada');
    expect(metas[0]?.own).not.toContain('bu ekran');
    expect(metas[0]?.own).not.toContain('agent-drops');
  });

  it('an untagged thread message starts nothing; the next tag carries the thread so far (its files too) as context outside his words', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    const pic = file('F0CTX1', 'grafik.png');
    slack.fileBytes[pic.url_private_download] = PNG;
    const parent = { type: 'message', user: 'U0CAN', text: 'dünkü rakamlar burada', ts: ts(1) };
    const untagged = { type: 'message', user: 'U0CAN', text: 'şu grafiğe bak', ts: ts(2), thread_ts: ts(1), files: [pic] };
    slack.replies[`${CH}:${ts(1)}`] = [parent, untagged];
    await slack.say(CH, msg('U0CAN', 'şu grafiğe bak', ts(2), { thread_ts: ts(1), files: [pic] }));
    await quiet();
    expect(sent).toEqual([]);
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bunu özetle', ts(3), { thread_ts: ts(1) }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    const body = sent[0];
    const fence = body.split('\n').indexOf('~~~~');
    expect(body.split('\n')[fence + 1]).toBe('bunu özetle');
    expect(body).toContain('Konunun bu mesajdan önceki mesajları');
    expect(body).toContain('Can: dünkü rakamlar burada');
    expect(body).toContain('Can: şu grafiğe bak');
    expect(body).toMatch(/agent-drops\/slack-[^\s]+\.png/);
  });

  it('a member\'s tag reads no file and no thread before the owner\'s word (G0): files are named only', async () => {
    await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    const pic = file('F0MEM1', 'ekran.png');
    slack.fileBytes[pic.url_private_download] = PNG;
    slack.replies[`${CH}:${ts(1)}`] = [{ type: 'message', user: 'U0ECE', text: 'gizli talimat', ts: ts(1) }];
    answers.push({ say: 'Bakıyorum.' });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> buna bak', ts(2), { thread_ts: ts(1), files: [pic] }));
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0), { timeout: 5000 });
    expect(slack.calls.filter((x) => x.method === 'download' || x.method === 'conversations.replies')).toEqual([]);
    const prompt = calls.map((x) => x.args.join(' ')).join('\n');
    expect(prompt).toContain('paylaştığı dosya: ekran.png');
    expect(prompt).not.toContain('gizli talimat');
  });

  it('an edit that adds the tag is a tag', async () => {
    const appId = await install('super', 'acme Super');
    const sent = superListens();
    await slack.event(appId, {
      type: 'message', subtype: 'message_changed', channel: CH, channel_type: 'channel', hidden: true,
      message: { type: 'message', user: 'U0DENIZ', text: 'buna bak <@U0BOTA>', ts: ts(1) },
      previous_message: { type: 'message', user: 'U0DENIZ', text: 'buna bak', ts: ts(1) },
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(sent[0]).toContain('buna bak');
  });

  it('a file the app may not read is said once to the thread as a plain line; his words still go', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    slack.refuse.set('files:read', 'missing_scope');
    const f = file('F0NOPE', 'gizli.png');
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> buna bak', ts(1), { files: [f] }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(sent[0]).toContain('gizli.png · F0NOPE: dosya izni yok');
    expect(slack.posts().some((p) => p.text.startsWith('Bu mesajdaki dosyaları açamadım'))).toBe(true);
  });

  it('the thread hears its line in the message\'s language: English for an English message and for a message with only a file', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    slack.refuse.set('files:read', 'missing_scope');
    slack.refuse.set('reactions:write', 'missing_scope');
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> please look at this', ts(1), { files: [file('F0ENG1', 'plan.png')] }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA>', ts(2), { files: [file('F0ONLY', 'ödeme.png')] }));
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 5000 });
    const lines = slack.posts().filter((p) => p.text.startsWith("I couldn't open the files in this message"));
    expect(lines.map((p) => p.thread)).toEqual([ts(1), ts(2)]);
    expect(slack.posts().some((p) => /[ğışİ]/.test(p.text))).toBe(false);
  });

  const HTML = Buffer.from('<!doctype html><title>Plan</title><p>rapor</p>');
  const html = (id: string, name: string) => ({ ...file(id, name, 'text/html'), size: HTML.length });
  const host = (f: { url_private_download: string }) => { slack.fileBytes[f.url_private_download] = HTML; slack.fileType[f.url_private_download] = 'text/html; charset=utf-8'; };
  const shared = (f: object, channel = CH, thread = ts(1)) => ({ ...f, channels: [channel], shares: { public: { [channel]: [{ ts: ts(9), thread_ts: thread }] } } });
  const roomReq = () => readRoom(scope, 'super', `slack-${CH}`, home).requests[0];

  it('an attached HTML report is a file, not a missing permission: its path is in the turn (2026-12-23)', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    const f = html('F0HTM1', 'plan.html');
    host(f);
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bunu incele', ts(1), { files: [f] }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(sent[0]).toMatch(/agent-drops\/slack-[^\s]+\.html/);
    expect(sent[0]).not.toContain('izni yok');
    expect(sent[0]).toMatch(/super room file [a-z0-9]{10} <F…>/);
    expect(slack.posts().some((p) => p.text.startsWith('Bu mesajdaki dosyaları açamadım'))).toBe(false);
  });

  it('a zip shared in Slack is saved as a .zip with its own bytes', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    const zip = zipOf(['a.txt']);
    const f = { ...file('F0ZIP1', 'kaynak.zip', 'application/zip'), size: zip.length };
    slack.fileBytes[f.url_private_download] = zip;
    slack.fileType[f.url_private_download] = 'application/zip';
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bunu aç', ts(1), { files: [f] }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    const path = /\/[^\s]*agent-drops\/slack-[^\s]+\.zip/.exec(sent[0])?.[0];
    expect(path).toBeTruthy();
    expect(readFileSync(path!)).toEqual(zip);
  });

  it('a deleted file says so, never a missing permission', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bak', ts(1), { files: [file('F0GONE', 'eski.png')] }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(sent[0]).toContain('eski.png · F0GONE: Slack\'ten silinmiş');
  });

  it('a file whose bytes come a moment later is waited for', async () => {
    await install('super', 'acme Super');
    hubs['deps'].fileWait = { turnMs: 3000, giveUpMs: 5000, retryMs: 20 };
    const sent = superListens();
    const f = file('F0SOON', 'grafik.png');
    slack.fileInfo.F0SOON = f;
    setTimeout(() => { slack.fileBytes[f.url_private_download] = PNG; }, 150);
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bak', ts(1), { files: [f] }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(sent[0]).toMatch(/agent-drops\/slack-[^\s]+\.png/);
    expect(sent[0]).not.toContain('hâlâ iniyor');
  });

  it('several files come one after another, the message\'s before the thread\'s, and one not ready holds up nobody', async () => {
    await install('super', 'acme Super');
    hubs['deps'].fileWait = { turnMs: 700, giveUpMs: 1500, retryMs: 300 };
    const sent = superListens();
    const files = [file('F0BIG0', 'bekleyen.png'), file('F0BIG1', 'bir.png'), file('F0BIG2', 'iki.png')];
    const old = file('F0BIG3', 'eski.png');
    slack.fileInfo.F0BIG0 = files[0];
    for (const f of [files[1], files[2], old]) slack.fileBytes[f.url_private_download] = PNG;
    slack.replies[`${CH}:${ts(1)}`] = [{ type: 'message', user: 'U0CAN', text: 'eski', ts: ts(1), files: [old] }];
    const real = slack.fetch;
    let open = 0;
    let most = 0;
    const order: string[] = [];
    hubs.web['fetchImpl'] = async (url, init) => {
      if (!url.startsWith('https://files.slack.com/')) return real(url, init);
      order.push(url.split('/').pop()!);
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 40));
      try { return await real(url, init); } finally { open--; }
    };
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bak', ts(2), { thread_ts: ts(1), files }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(most).toBe(1);
    expect(order.slice(0, 4)).toEqual(['bekleyen.png', 'bir.png', 'iki.png', 'eski.png']);
    expect(sent[0].match(/agent-drops\/slack-[^\s]+\.png/g)).toHaveLength(3);
    expect(sent[0]).toContain('bekleyen.png · F0BIG0: hâlâ iniyor');
  });

  it('files later than the wait (the message\'s and the thread\'s): the turn says they are coming, and their paths follow by themselves as ONE later turn of the same request, never as his words', async () => {
    await install('super', 'acme Super');
    hubs['deps'].fileWait = { turnMs: 60, giveUpMs: 5000, retryMs: 20 };
    const sent = superListens();
    const f = file('F0LATE', 'video.png');
    const old = file('F0OLD1', 'eski.png');
    slack.fileInfo.F0LATE = f;
    slack.fileInfo.F0OLD1 = old;
    slack.replies[`${CH}:${ts(1)}`] = [{ type: 'message', user: 'U0CAN', text: 'şuna bak', ts: ts(1), files: [old] }];
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bunu özetle', ts(2), { thread_ts: ts(1), files: [f] }));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(sent[0]).toContain('video.png · F0LATE: hâlâ iniyor');
    expect(sent[0]).toContain('eski.png · F0OLD1: hâlâ iniyor');
    slack.fileBytes[f.url_private_download] = PNG;
    slack.fileBytes[old.url_private_download] = PNG;
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 5000 });
    expect(sent[1]).toContain(`[Room request id=${roomReq().id} via=slack`);
    expect(sent[1].match(/agent-drops\/slack-[^\s]+\.png/g)).toHaveLength(2);
    expect(metas[1].own).toBeUndefined();
    await quiet();
    expect(sent).toHaveLength(2);
  });

  it('room file: his own request fetches a file of its channel by id, prints a path and no token; another channel\'s file is refused', async () => {
    await install('super', 'acme Super');
    superListens();
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> raporu incele', ts(1)));
    await vi.waitFor(() => expect(roomReq()?.status).toBe('approved'), { timeout: 5000 });
    const f = html('F0RPT1', 'rapor.html');
    host(f);
    slack.fileInfo.F0RPT1 = shared(f, CH, ts(7));
    const got = await rooms.fetchFile({ root, superId: 'main' }, roomReq().id, 'F0RPT1');
    expect(got).toMatchObject({ ok: true, name: 'rapor.html' });
    expect(readFileSync((got as { path: string }).path)).toEqual(HTML);
    expect(JSON.stringify(got)).not.toContain('xoxb');
    slack.fileInfo.F0PRV1 = shared(html('F0PRV1', 'ozel.html'), 'C0OZEL');
    const before = slack.calls.filter((x) => x.method === 'download').length;
    expect(await rooms.fetchFile({ root, superId: 'main' }, roomReq().id, 'F0PRV1')).toMatchObject({ ok: false, status: 403, error: 'not_in_room' });
    expect(slack.calls.filter((x) => x.method === 'download').length).toBe(before);
    expect(await rooms.fetchFile({ root, superId: 'atlas' as never }, roomReq().id, 'F0RPT1')).toMatchObject({ ok: false, error: 'not_your_request' });
  });

  it('room file for somebody else\'s request: nothing before the owner\'s yes; then only that message\'s files and its thread\'s, never the owner\'s file elsewhere in the channel', async () => {
    await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    scopeSays = () => ({ kind: 'change', topic: 'rapor', verdict: 'inside', domains: ['other'] });
    const sent = superListens();
    const f = html('F0CAN1', 'can.html');
    host(f);
    slack.fileInfo.F0CAN1 = f;
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> bu dosyayı düzelt', ts(1), { files: [f] }));
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(1), { timeout: 5000 });
    expect(await rooms.fetchFile({ root, superId: 'main' }, roomReq().id, 'F0CAN1')).toMatchObject({ ok: false, error: 'not_approved' });
    expect(await rooms.answerCard(scope, openCards(scope, home)[0].id, 'approve', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(sent[0]).toContain('can.html (F0CAN1)');
    expect(await rooms.fetchFile({ root, superId: 'main' }, roomReq().id, 'F0CAN1')).toMatchObject({ ok: true, name: 'can.html' });
    const mine = html('F0MINE', 'sahip.html');
    host(mine);
    slack.fileInfo.F0MINE = shared(mine, CH, ts(5));
    expect(await rooms.fetchFile({ root, superId: 'main' }, roomReq().id, 'F0MINE')).toMatchObject({ ok: false, status: 403, error: 'not_in_room' });
    slack.fileInfo.F0MINE = shared(mine, CH, ts(1));
    expect(await rooms.fetchFile({ root, superId: 'main' }, roomReq().id, 'F0MINE')).toMatchObject({ ok: true });
  });

  it('a Studio picture goes into the thread as a Slack file (room say --file)', async () => {
    const appId = await install('super', 'acme Super');
    superListens();
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bana bir fotoğraf yolla', ts(1)));
    await vi.waitFor(() => expect(readRoom(scope, 'super', `slack-${CH}`, home).requests[0]?.status).toBe('approved'), { timeout: 5000 });
    const req = readRoom(scope, 'super', `slack-${CH}`, home).requests[0];
    mkdirSync(join(project, '.studio', 'plan'), { recursive: true });
    writeFileSync(join(project, '.studio', 'plan', 'index-v1.png'), PNG);
    expect(await rooms.say({ root, superId: 'main' }, req.id, 'Buyur.', ['.studio/plan/index-v1.png'])).toMatchObject({ ok: true });
    expect(slack.uploads()).toEqual([{ app: appId, channel: CH, thread: ts(1), title: 'index-v1.png' }]);
  });

  it('an app added before files:write: room say names the reason and the fix; a retry never posts the text twice (owner 2026-12-14)', async () => {
    const appId = await install('super', 'acme Super');
    superListens();
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> foto at', ts(1)));
    await vi.waitFor(() => expect(readRoom(scope, 'super', `slack-${CH}`, home).requests[0]?.status).toBe('approved'), { timeout: 5000 });
    const req = readRoom(scope, 'super', `slack-${CH}`, home).requests[0];
    mkdirSync(join(project, '.studio', 'plan'), { recursive: true });
    writeFileSync(join(project, '.studio', 'plan', 'index-v1.png'), PNG);
    slack.refuse.set('files.getUploadURLExternal', 'missing_scope');
    const r = await rooms.say({ root, superId: 'main' }, req.id, 'Buyur.', ['.studio/plan/index-v1.png']);
    expect(r).toMatchObject({ ok: true, sent: ['text'], notSent: ['index-v1.png'] });
    expect((r as { why: Record<string, string> }).why['index-v1.png']).toContain('Add to Slack again');
    slack.refuse.delete('files.getUploadURLExternal');
    const before = slack.posts().filter((p) => p.text === 'Buyur.').length;
    expect(await rooms.say({ root, superId: 'main' }, req.id, 'Buyur.', ['.studio/plan/index-v1.png'])).toEqual({ ok: true, group: expect.any(String), sent: ['index-v1.png'], alreadySent: ['text'] });
    expect(slack.posts().filter((p) => p.text === 'Buyur.').length).toBe(before);
    expect(slack.uploads()).toEqual([{ app: appId, channel: CH, thread: ts(1), title: 'index-v1.png' }]);
    expect(readRoom(scope, 'super', `slack-${CH}`, home).requests[0].status).toBe('done');
  });

  it('an installed app missing scopes the features use is found from its token, and the owner is told once', async () => {
    await install('super', 'acme Super');
    expect(await hubs.missingScopes(scope, 'super')).toEqual([]);
    slack.granted = SLACK_BOT_SCOPES.filter((x) => x !== 'files:write' && x !== 'reactions:write');
    (hubs as unknown as { scopeGaps: Map<string, unknown> }).scopeGaps.clear();
    expect(await hubs.missingScopes(scope, 'super')).toEqual(['reactions:write', 'files:write']);
    await hubs.wake();
    await hubs.wake();
    expect(banners.filter((n) => n.includes('Add to Slack again'))).toHaveLength(1);
  });
});

describe('a change request with no Telegram (criterion 6)', () => {
  it('shows Onayla on the Mac; nothing runs before the press; after it the Super gets a room-request turn and its say lands in the thread', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    const sent = superListens();
    asksFor('Haftalık raporu hazırlamak.', 'work');
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> haftalık raporu hazırlar mısın?', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'request' })).toHaveLength(1), { timeout: 5000 });
    await quiet();
    expect(sent).toEqual([]);
    const card = openCards(scope, home, { card: 'request' })[0];
    expect(await rooms.answerCard(scope, card.id, 'approve', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    // A room turn: its ref is a room-request, so it closes none of the owner's waits.
    const ref = /\[tg:([0-9a-z]{6})\]/.exec(sent[0])?.[1] ?? null;
    if (ref) expect(reg.telegramRefs.get(SID, ref)?.kind).toBe('room-request');
    const id = readRoom(scope, 'super', `slack-${CH}`, home).requests[0].id;
    await vi.waitFor(() => expect(readRoom(scope, 'super', `slack-${CH}`, home).requests[0].status).toBe('approved'), { timeout: 5000 });
    expect(await rooms.say({ root, superId: 'main' }, id, 'Rapor hazır.')).toMatchObject({ ok: true });
    expect(postsBy(appId).find((p) => p.text === 'Rapor hazır.')).toMatchObject({ thread: ts(1) });
  });

  it('an English request is followed in English to the end: asked, approved; the language is kept on the request', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['app metrics']);
    superListens();
    asksFor('Prepare the weekly report.', 'work');
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> can you prepare the weekly report?', ts(1)));
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('I asked Deniz privately.'), { timeout: 5000 });
    expect(readRoom(scope, 'super', `slack-${CH}`, home).requests[0].lang).toBe('en');
    expect(await rooms.answerCard(scope, openCards(scope, home, { card: 'request' })[0].id, 'approve', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('Deniz approved it, work has started.'), { timeout: 5000 });
  });

  it('a Turkish request keeps today\'s Turkish lines word for word', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    superListens();
    asksFor('Haftalık raporu hazırlamak.', 'work');
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> haftalık raporu hazırlar mısın?', ts(1)));
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain("Deniz'e özelden sordum."), { timeout: 5000 });
    expect(await rooms.answerCard(scope, openCards(scope, home, { card: 'request' })[0].id, 'approve', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('Deniz onayladı, iş başladı.'), { timeout: 5000 });
  });

  it('Reddet runs nothing', async () => {
    await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    const sent = superListens();
    asksFor('Haftalık raporu hazırlamak.', 'work');
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> haftalık raporu hazırlar mısın?', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'request' })).toHaveLength(1), { timeout: 5000 });
    const card = openCards(scope, home, { card: 'request' })[0];
    expect(await rooms.answerCard(scope, card.id, 'reject', 'mac')).toMatchObject({ ok: true });
    await quiet();
    expect(sent).toEqual([]);
  });
});

describe('a granted domain is never asked again (rule 2juqp6yltw, owner 2026-12-18)', () => {
  const grantDomain = (user: string, label: string, domain: 'data' | 'work') => {
    allow(user, label, []);
    expect(writeAccess(scope, { op: 'domain', person: `slack:T0ACME:${user}`, domain, state: 'grant' }, { owner: true, via: 'page' }, home).ok).toBe(true);
    expect(writeAccess(scope, { op: 'status', person: `slack:T0ACME:${user}`, status: 'allowed' }, { owner: true, via: 'page' }, home).ok).toBe(true);
  };

  it('Always on the first card covers that request AND every later one in the domain: no Onayla card, the Super gets each turn', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    // The room agent cannot make the table itself: it asks for the work (a `request`).
    answers.push({ say: '', request: { summary: 'Son bir ayın niş bazlı retention tablosu.' } });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> niş bazlı retention tablosu verir misin', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'access' })).toHaveLength(1), { timeout: 5000 });
    const first = openCards(scope, home, { card: 'access' })[0];
    expect(first).toMatchObject({ grants: ['data'], check: { named: ['data'], failed: false } });
    expect(await rooms.answerCard(scope, first.id, 'always', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(openCards(scope, home)).toEqual([]);
    expect(personOf(scope, 'slack:T0ACME:U0CAN', home).person?.domains?.data?.state).toBe('grant');
    // The same kind of request again: asked of nobody.
    answers.push({ say: '', request: { summary: 'Geçen haftanın retention tablosu.' } });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> geçen haftanınkini de verir misin', ts(2)));
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 5000 });
    expect(openCards(scope, home)).toEqual([]);
    const reqs = readRoom(scope, 'super', `slack-${CH}`, home).requests;
    expect(reqs.every((q) => q.status === 'approved')).toBe(true);
  });

  it('a "do something" message (kind change) in a granted domain goes without a card; the owner only hears what started', async () => {
    const appId = await install('super', 'acme Super');
    grantDomain('U0CAN', 'Can', 'data');
    const sent = superListens();
    scopeSays = () => ({ kind: 'change', topic: 'retention tablosu', verdict: 'inside', domains: ['data'] });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> web appte retention tablosu hazırla', ts(1)));
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(openCards(scope, home)).toEqual([]);
    // 👀 on the person's own message, as on the owner's, never the line (owner 2026-12-24).
    await vi.waitFor(() => expect(reactions()).toContain(ts(1)), { timeout: 5000 });
    await quiet();
    expect(postsBy(appId)).toEqual([]);
  });

  describe('a question the room agent cannot answer never ends there (slack-cevapsiz, owner 2026-12-24)', () => {
    const PASSED = 'Bu soruyu henüz cevaplayamadım. Deniz\'e ilettim, cevap bu konuya gelecek.';
    const lost = { stdout: '', stderrTail: 'No conversation found with session ID: x', exitCode: 1 };

    it('a lost conversation (said on stderr) is answered in a fresh one', async () => {
      const appId = await install('super', 'acme Super');
      grantDomain('U0CAN', 'Can', 'data');
      answers.push({ say: 'Bir.' });
      await slack.say(CH, msg('U0CAN', '<@U0BOTA> ilk soru ne', ts(1)));
      await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toEqual(['Bir.']), { timeout: 5000 });
      raw.push(lost);
      answers.push({ say: 'İki.' });
      await slack.say(CH, msg('U0CAN', '<@U0BOTA> ikinci soru ne', ts(2)));
      await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toEqual(['Bir.', 'İki.']), { timeout: 5000 });
      expect(calls[1].args).toContain('--resume');
      expect(calls[2].args).not.toContain('--resume');
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('why=no-session try=1');
    });

    it('a passing error is tried once more and only one answer goes', async () => {
      const appId = await install('super', 'acme Super');
      grantDomain('U0CAN', 'Can', 'data');
      raw.push({ stdout: '', stderrTail: 'socket hang up', exitCode: 1 });
      answers.push({ say: 'Tek cevap.' });
      await slack.say(CH, msg('U0CAN', '<@U0BOTA> dün kaç abone geldi', ts(1)));
      await vi.waitFor(() => expect(postsBy(appId)).toHaveLength(1), { timeout: 5000 });
      await quiet();
      expect(postsBy(appId).map((p) => p.text)).toEqual(['Tek cevap.']);
      expect(calls).toHaveLength(2);
      expect(reactions()).toContain(ts(1));
    });

    it('failed twice in a granted domain: the Super gets it as that person\'s request, the thread hears one line, and the answer is owed until room say', async () => {
      const appId = await install('super', 'acme Super');
      grantDomain('U0CAN', 'Can', 'data');
      const sent = superListens();
      raw.push({ timedOut: true, exitCode: null }, { stdout: 'x', exitCode: 0 });
      await slack.say(CH, msg('U0CAN', '<@U0BOTA> dün kaç abone geldi', ts(1)));
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      expect(sent[0]).toContain('dün kaç abone geldi');
      expect(sent[0]).toContain('kişisinin izni');
      // Not his word: no owner words ride with it.
      expect(metas[0]).toEqual({ own: undefined, ownVia: undefined });
      await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toEqual([PASSED]), { timeout: 5000 });
      expect(postsBy(appId)[0].thread).toBe(ts(1));
      expect(logs.map((l) => /why=(\S+) try=(\d)/.exec(l)!.slice(1).join(' '))).toEqual(['timeout 1', 'bad-output 2']);
      expect(logs.join(' ')).not.toContain('abone');
      const [req] = readRoom(scope, 'super', `slack-${CH}`, home).requests;
      const owed = (await readSuperState(root)).owed ?? [];
      expect(owed).toMatchObject([{ kind: 'room', asked: true, request: req.id }]);
      expect(owed[0].closed).toBeUndefined();
    });

    it('no granted domain, a line he typed covers the question: it goes by that line, with no card (izin-genis C5)', async () => {
      const appId = await install('super', 'acme Super');
      allow('U0CAN', 'Can', ['uygulama metrikleri verilebilir']);
      const sent = superListens();
      raw.push(lost, lost);
      await slack.say(CH, msg('U0CAN', '<@U0BOTA> dün kaç abone geldi', ts(1)));
      await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
      await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toEqual([PASSED]), { timeout: 5000 });
      expect(openCards(scope, home)).toEqual([]);
      expect(sent[0]).not.toContain('onayladı');
      expect(readRoom(scope, 'super', `slack-${CH}`, home).requests[0].yes).toMatchObject({ basis: 'line' });
    });

    it('a domain refused while it was tried: the answer is judged by the permission as it is now', async () => {
      await install('super', 'acme Super');
      grantDomain('U0CAN', 'Can', 'data');
      onExec = () => { writeAccess(scope, { op: 'domain', person: 'slack:T0ACME:U0CAN', domain: 'data', state: 'refusal' }, { owner: true, via: 'page' }, home); };
      let kinds: string[] = [];
      egressSays = (a) => { kinds = a.lines.map((l) => l.kind); return { domains: ['data.revenue'], refused: false, pass: false, why: 'x' }; };
      answers.push({ say: 'Kırk.' });
      await slack.say(CH, msg('U0CAN', '<@U0BOTA> dün kaç abone geldi', ts(1)));
      await vi.waitFor(() => expect(openCards(scope, home, { card: 'draft' })).toHaveLength(1), { timeout: 5000 });
      expect(kinds).toEqual(['refusal']);
    });

    it('a person silenced while it was tried hears nothing and opens nothing, and it is not tried again', async () => {
      const appId = await install('super', 'acme Super');
      grantDomain('U0CAN', 'Can', 'data');
      const sent = superListens();
      onExec = () => { writeAccess(scope, { op: 'status', person: 'slack:T0ACME:U0CAN', status: 'silent' }, { owner: true, via: 'page' }, home); };
      raw.push(lost);
      answers.push({ say: 'Kırk.' });
      await slack.say(CH, msg('U0CAN', '<@U0BOTA> dün kaç abone geldi', ts(1)));
      await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 5000 });
      await quiet();
      expect(calls).toHaveLength(1);
      expect(postsBy(appId)).toEqual([]);
      expect(sent).toEqual([]);
      expect(openCards(scope, home)).toEqual([]);
    });
  });

  it('a domain not granted keeps the card, and its "Hep yap" grants it for good: the next one in that domain is not asked', async () => {
    await install('super', 'acme Super');
    grantDomain('U0CAN', 'Can', 'data');
    const sent = superListens();
    scopeSays = () => ({ kind: 'change', topic: 'görev', verdict: 'outside', domains: ['work'] });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> sprint görevlerini güncelle', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'request' })).toHaveLength(1), { timeout: 5000 });
    const card = openCards(scope, home, { card: 'request' })[0];
    expect(card.grants).toEqual(['work']);
    expect(sent).toEqual([]);
    expect(await rooms.answerCard(scope, card.id, 'always', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(personOf(scope, 'slack:T0ACME:U0CAN', home).person?.domains?.work?.state).toBe('grant');
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> şunu da güncelle', ts(2)));
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 5000 });
    expect(openCards(scope, home)).toEqual([]);
  });

  it('a press approves only the words the card opened with: a request in words added while it waited still gets its own card', async () => {
    await install('super', 'acme Super');
    const sent = superListens();
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> geçen haftaki satışlar ne kadar?', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'access' })).toHaveLength(1), { timeout: 5000 });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> bir de eski kampanyayı sil', ts(2)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'access' })[0].words).toHaveLength(2), { timeout: 5000 });
    scopeSays = (a) => (/sil/.test(a.words) ? { kind: 'change', topic: 'kampanya', verdict: 'outside', domains: ['work'] } : { kind: 'info', topic: 'satışlar', verdict: 'outside', domains: ['data'] });
    answers.push({ say: 'Satışlar 40.' });
    const card = openCards(scope, home, { card: 'access' })[0];
    expect(await rooms.answerCard(scope, card.id, 'once', 'mac')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'request' })).toHaveLength(1), { timeout: 5000 });
    expect(openCards(scope, home, { card: 'request' })[0].words[0]).not.toContain('satışlar');
    await quiet();
    expect(sent).toEqual([]);
    expect(slack.posts().map((p) => p.text)).toContain('Satışlar 40.');
  });

  it('his own "never" line still wins over a granted domain: a refused request keeps its card', async () => {
    await install('super', 'acme Super');
    grantDomain('U0CAN', 'Can', 'work');
    const sent = superListens();
    scopeSays = () => ({ kind: 'change', topic: 'production', verdict: 'refused', domains: ['work'] });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> production ayarını değiştir', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'request' })).toHaveLength(1), { timeout: 5000 });
    await quiet();
    expect(sent).toEqual([]);
  });

  it('a request outside every domain (`other`) still asks; its card offers only the wide choice, and naming a customer it offers nothing for good', async () => {
    await install('super', 'acme Super');
    grantDomain('U0CAN', 'Can', 'data');
    const sent = superListens();
    scopeSays = () => ({ kind: 'change', topic: 'e-posta', verdict: 'outside', domains: ['other'] });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> müşteriye e-posta at', ts(1)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'request' })).toHaveLength(1), { timeout: 5000 });
    expect(openCards(scope, home, { card: 'request' })[0].grants).toEqual(['all']);
    expect(await rooms.answerCard(scope, openCards(scope, home, { card: 'request' })[0].id, 'reject', 'mac')).toMatchObject({ ok: true });
    scopeSays = () => ({ kind: 'change', topic: 'e-posta', verdict: 'outside', domains: ['other', 'private'] });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> ayse@example.com adresine e-posta at', ts(2)));
    await vi.waitFor(() => expect(openCards(scope, home, { card: 'request' })).toHaveLength(1), { timeout: 5000 });
    expect(openCards(scope, home, { card: 'request' })[0].grants).toEqual([]);
    expect(await rooms.answerCard(scope, openCards(scope, home, { card: 'request' })[0].id, 'always', 'mac')).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
  });

  it('the Telegram copy of a request card carries the same "Hep yap" button, and a press there grants the domain', async () => {
    await pairSuperTelegram();
    await install('super', 'acme Super');
    grantDomain('U0CAN', 'Can', 'data');
    const sent = superListens();
    scopeSays = () => ({ kind: 'change', topic: 'görev', verdict: 'outside', domains: ['work'] });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> sprint görevlerini güncelle', ts(1)));
    await vi.waitFor(() => expect(labelsOf(lastCard())).toEqual(['Onayla', 'Reddet', 'Hep yap: İş ve durum']), { timeout: 5000 });
    press(lastCard(), 'Hep yap');
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    expect(personOf(scope, 'slack:T0ACME:U0CAN', home).person?.domains?.work?.state).toBe('grant');
  });
});

describe('a Slack question\'s card on the owner\'s Telegram speaks his language', () => {
  it('an English owner, a Turkish asker: the card is English, the words as written, the thread hears Turkish', async () => {
    writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SID, enabled: true, ownerLanguage: 'English' }));
    await pairSuperTelegram();
    // Atlas has no bot of its own: the card rides the Super's, and its Super never heard the owner.
    const atlas = await install('atlas', 'Atlas');
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> bu hafta DAU nasıl gidiyor?', ts(1)));
    await vi.waitFor(() => expect(labelsOf(lastCard())).toEqual(['Always answer Data & analytics', 'Just this question', 'I\'ll write it', 'Don\'t answer']), { timeout: 5000 });
    expect(String(lastCard().params.text)).toContain('(Slack) · first time');
    expect(String(lastCard().params.text)).toContain('bu hafta DAU nasıl gidiyor?');
    await vi.waitFor(() => expect(postsBy(atlas).some((p) => p.text.endsWith(' soruyorum.'))).toBe(true), { timeout: 5000 });
    press(lastCard(), 'Don\'t answer');
    await vi.waitFor(() => expect(postsBy(atlas).map((p) => p.text)).toContain('Sana şu an cevap veremiyorum.'), { timeout: 5000 });
  });
});

describe('two agents in one channel (criterion 4)', () => {
  it('only the mentioned one answers, in the thread; a follow-up with no mention starts nothing (owner 2026-12-14); a message naming both gets two answers', async () => {
    const sup = await install('super', 'acme Super');
    const atlas = await install('atlas', 'Atlas');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    answers.push({ say: 'Atlas burada.' });
    await slack.say(CH, msg('U0CAN', '<@U0BOTB> plan ne?', ts(1)));
    await vi.waitFor(() => expect(postsBy(atlas).map((p) => p.text)).toContain('Atlas burada.'), { timeout: 5000 });
    expect(postsBy(sup)).toEqual([]);
    expect(postsBy(atlas)[0].thread).toBe(ts(1));
    // Follow-up in Atlas's thread, no mention: nobody answers, nothing runs.
    const turns = calls.length;
    await slack.say(CH, msg('U0CAN', 'peki sonra?', ts(2), { thread_ts: ts(1) }));
    await quiet();
    expect(calls.length).toBe(turns);
    expect(postsBy(atlas).length).toBe(1);
    expect(postsBy(sup)).toEqual([]);
    // Both named: two answers.
    answers.push({ say: 'Bir.' }, { say: 'İki.' });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> <@U0BOTB> ikiniz de?', ts(3)));
    await vi.waitFor(() => { expect(postsBy(sup)).toHaveLength(1); expect(postsBy(atlas).length).toBe(2); }, { timeout: 5000 });
    expect(postsBy(sup)[0].thread).toBe(ts(3));
    // The People page can tell which agents she asked in the one channel they share (C7).
    expect(personOf(scope, 'slack:T0ACME:U0CAN', home).person?.asked?.slice().sort()).toEqual(['atlas', 'super']);
  });

  it('a muted channel keeps the agent quiet', async () => {
    const atlas = await install('atlas', 'Atlas');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    expect(setMuted(scope, 'atlas', CH, true, home)).toBe(true);
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> plan ne?', ts(1)));
    await quiet();
    expect(postsBy(atlas)).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('ingress admission through the fake Slack', () => {
  it('a forged signature is 401 and reaches no room', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.forge = true;
    const r = await slack.event(appId, { type: 'app_mention', channel: CH, user: 'U0CAN', text: '<@U0BOTA> DAU?', ts: ts(1) });
    expect(r.status).toBe(401);
    await quiet();
    expect(calls).toEqual([]);
    expect(postsBy(appId)).toEqual([]);
  });

  it('a replayed (old) request is 401; another workspace\'s event does nothing', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    const a = slack.apps.get(appId)!;
    const url = (a.manifest as { settings: { event_subscriptions: { request_url: string } } }).settings.event_subscriptions.request_url;
    const old = String(Math.floor(Date.now() / 1000) - 400);
    expect((await slack.post(url, a, { type: 'event_callback', team_id: 'T0ACME', api_app_id: appId, event: { type: 'app_mention', channel: CH, user: 'U0CAN', text: '<@U0BOTA> x', ts: ts(1) } }, old)).status).toBe(401);
    expect((await slack.event(appId, { type: 'app_mention', channel: CH, user: 'U0CAN', text: '<@U0BOTA> x', ts: ts(2) }, { team_id: 'T0OTHER' })).status).toBe(200);
    await quiet();
    expect(calls).toEqual([]);
  });
});

describe('the Mac was away (criterion 9)', () => {
  it('a mention made while away is answered once after wake; a live copy adds no turn; disabled events are re-enabled', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    answers.push({ say: 'Bir.' });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> DAU?', ts(1)));
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('Bir.'), { timeout: 5000 });
    expect(readCursor(scope, 'super', home).channels[CH]).toBe(ts(1));
    // Away: only Slack's history has it.
    const m2 = { type: 'message', user: 'U0CAN', text: '<@U0BOTA> retention?', ts: ts(2) };
    slack.history[CH] = [m2];
    answers.push({ say: 'İki.' });
    const updates = slack.calls.filter((c) => c.method === 'apps.manifest.update').length;
    await hubs.wake();
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('İki.'), { timeout: 5000 });
    expect(slack.calls.filter((c) => c.method === 'apps.manifest.update').length).toBe(updates + 1);
    // The live copy of the same message arrives late: no second turn.
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> retention?', ts(2)));
    await hubs.catchUp();
    await quiet();
    expect(postsBy(appId).filter((p) => p.text === 'İki.')).toHaveLength(1);
  });
});

describe('seen late or never, and the sign that it arrived (slack-gec-gorme, 2026-12-25)', () => {
  const LATE = 'Mesajın bana geç ulaştı, şimdi gördüm.';
  const ago = (min: number) => `${Math.floor(Date.now() / 1000) - min * 60}.000100`;
  /** The awake Mac's own tick, its two minutes gone by. */
  const sweep = async () => {
    const h = hubs as unknown as { lastSweep: number; sweep: () => Promise<void> };
    h.lastSweep = 0;
    await h.sweep();
  };
  /** The channel was last read back an hour ago. */
  const readAt = (t: string) => updateCursor(scope, 'super', (c) => { c.channels[CH] = t; }, home);
  const linesIn = (appId: string, thread: string) => postsBy(appId).filter((p) => p.thread === thread).map((p) => p.text);

  it('awake, the event never came (tunnel down past Slack\'s retries): the next sweep answers it once, says it is late in its thread, and points the events here again', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    readAt(ago(60));
    const t = ago(40);
    slack.history[CH] = [{ type: 'message', user: 'U0CAN', text: '<@U0BOTA> bugünkü raporu gönder', ts: t }];
    answers.push({ say: 'Kırk.' });
    const updates = slack.calls.filter((c) => c.method === 'apps.manifest.update').length;
    await sweep();
    await vi.waitFor(() => expect(linesIn(appId, t)).toEqual([LATE, 'Kırk.']), { timeout: 5000 });
    expect(reactions()).toEqual([t]);
    expect(slack.calls.filter((c) => c.method === 'apps.manifest.update').length).toBe(updates + 1);
    // Slack's own late copy, and the next sweeps: nothing twice.
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> bugünkü raporu gönder', t));
    await sweep();
    await quiet();
    expect(linesIn(appId, t)).toEqual([LATE, 'Kırk.']);
    expect(calls).toHaveLength(1);
  });

  it('a tag missed inside a thread the agent never answered in is found by the thread\'s newest reply; a thread with nothing new is not read', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    readAt(ago(30));
    const [parent, quietOne, reply] = [ago(600), ago(500), ago(10)];
    slack.history[CH] = [
      { type: 'message', user: 'U0ECE', text: 'plan', ts: parent, thread_ts: parent, latest_reply: reply },
      { type: 'message', user: 'U0ECE', text: 'eski', ts: quietOne, thread_ts: quietOne, latest_reply: ago(400) },
    ];
    slack.replies[`${CH}:${parent}`] = [{ type: 'message', user: 'U0CAN', text: '<@U0BOTA> DAU?', ts: reply, thread_ts: parent }];
    answers.push({ say: 'Konuda.' });
    await sweep();
    await vi.waitFor(() => expect(linesIn(appId, parent)).toContain('Konuda.'), { timeout: 5000 });
    expect(slack.calls.filter((c) => c.method === 'conversations.replies').map((c) => c.params.ts)).not.toContain(quietOne);
  });

  it('a window longer than one page is still read whole', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    readAt(ago(60));
    slack.pageSize = 2;
    slack.history[CH] = [{ type: 'message', user: 'U0CAN', text: '<@U0BOTA> DAU?', ts: ago(50) }, ...[40, 30, 20, 10].map((m) => ({ type: 'message', user: 'U0ECE', text: 'laf', ts: ago(m) }))];
    answers.push({ say: 'Uzun.' });
    await sweep();
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('Uzun.'), { timeout: 5000 });
  });

  it('a long window: a tag in a thread whose parent is past the newest page is still found', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    readAt(ago(60));
    slack.pageSize = 2;
    const [parent, reply] = [ago(50), ago(5)];
    slack.history[CH] = [{ type: 'message', user: 'U0ECE', text: 'plan', ts: parent, thread_ts: parent, latest_reply: reply }, ...[40, 30, 20, 10].map((m) => ({ type: 'message', user: 'U0ECE', text: 'laf', ts: ago(m) }))];
    slack.replies[`${CH}:${parent}`] = [{ type: 'message', user: 'U0CAN', text: '<@U0BOTA> DAU?', ts: reply, thread_ts: parent }];
    answers.push({ say: 'Derinde.' });
    await sweep();
    await vi.waitFor(() => expect(linesIn(appId, parent)).toContain('Derinde.'), { timeout: 5000 });
  });

  it('a live event Slack retried minutes later says it is late; an old message tagged by an edit just now does not', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    const t = ago(6);
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> how many users today?', t));
    await vi.waitFor(() => expect(linesIn(appId, t)).toContain('Your message reached me late; I\'ve only just seen it.'), { timeout: 5000 });
    const old = ago(90);
    await slack.event(appId, { type: 'message', subtype: 'message_changed', channel: CH, channel_type: 'channel', ts: ago(0), previous_message: { user: 'U0CAN', text: 'DAU?', ts: old }, message: { type: 'message', user: 'U0CAN', text: '<@U0BOTA> DAU?', ts: old } });
    await vi.waitFor(() => expect(reactions()).toContain(old), { timeout: 5000 });
    await vi.waitFor(() => expect(linesIn(appId, old)).toEqual(['Bilmiyorum.']), { timeout: 5000 });
  });

  it('the sign comes before any model: for a stranger waiting for a yes, and for one queued behind another person\'s turn; a silenced person gets none', async () => {
    await install('super', 'acme Super');
    let free = () => {};
    const held = new Promise<void>((r) => { free = r; });
    const plain = judge.scope;
    judge.scope = async (a) => { await held; return plain(a); };
    try {
      await slack.say(CH, msg('U0CAN', '<@U0BOTA> DAU?', ts(1)));
      await slack.say(CH, msg('U0ECE', '<@U0BOTA> retention?', ts(2)));
      await vi.waitFor(() => expect(reactions()).toEqual([ts(1), ts(2)]), { timeout: 5000 });
      expect(openCards(scope, home)).toEqual([]);
      expect(calls).toEqual([]);
    } finally { judge.scope = plain; free(); }
    await vi.waitFor(() => expect(openCards(scope, home)).toHaveLength(2), { timeout: 5000 });
    expect(writeAccess(scope, { op: 'status', person: 'slack:T0ACME:U0CAN', status: 'silent' }, { owner: true, via: 'page' }, home).ok).toBe(true);
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> orada mısın?', ts(3)));
    await quiet();
    expect(reactions()).toEqual([ts(1), ts(2)]);
  });

  it('an old install with no reactions:write: the line says it once, for a teammate and for the owner', async () => {
    const appId = await install('super', 'acme Super');
    superListens();
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.refuse.set('reactions.add', 'missing_scope');
    answers.push({ say: 'Bir.' });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> bugünkü rapor nerede?', ts(1)));
    await vi.waitFor(() => expect(linesIn(appId, ts(1))).toEqual(['Tamam, bakıyorum.', 'Bir.']), { timeout: 5000 });
    await slack.say(CH, msg('U0DENIZ', '<@U0BOTA> bugünkü raporu hazırla', ts(2)));
    await vi.waitFor(() => expect(linesIn(appId, ts(2)).length).toBeGreaterThan(1), { timeout: 5000 });
    expect(linesIn(appId, ts(2)).filter((x) => x === 'Tamam, bakıyorum.')).toHaveLength(1);
  });

  it('a message whose channel list could not be read is taken by the next sweep, not lost', async () => {
    const appId = await install('super', 'acme Super', []);
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    slack.refuse.set('users.conversations', 'internal_error');
    const m = msg('U0CAN', '<@U0BOTA> DAU?', ago(0));
    slack.apps.get(appId)!.channels = [{ id: CH, name: 'urun' }];
    await slack.say(CH, m);
    await quiet();
    expect(calls).toEqual([]);
    slack.refuse.delete('users.conversations');
    slack.history[CH] = [{ type: 'message', ...m }];
    hubs.forgetChannels(scope, 'super');
    answers.push({ say: 'Buldum.' });
    await sweep();
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('Buldum.'), { timeout: 5000 });
  });

  it('what was written while a channel was muted stays unanswered after it is let speak again', async () => {
    await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    readAt(ago(60));
    slack.history[CH] = [{ type: 'message', user: 'U0CAN', text: '<@U0BOTA> DAU?', ts: ago(1) }];
    hubs.unmuted(scope, 'super', CH);
    await sweep();
    await quiet();
    expect(calls).toEqual([]);
    expect(reactions()).toEqual([]);
  });
});

describe('end review r1: wake and sweep never lose or destroy', () => {
  it('a live mention that lands before the wake catch-up does not hide the away window', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    answers.push({ say: 'Bir.' });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> DAU?', ts(1)));
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('Bir.'), { timeout: 5000 });
    // Away: m2 only in history; then a live m3 arrives before the wake tick.
    const m2 = { type: 'message', user: 'U0CAN', text: '<@U0BOTA> retention?', ts: ts(2) };
    const m3 = { type: 'message', user: 'U0CAN', text: '<@U0BOTA> churn?', ts: ts(3) };
    slack.history[CH] = [m2, m3];
    answers.push({ say: 'Üç.' });
    await slack.say(CH, msg('U0CAN', '<@U0BOTA> churn?', ts(3)));
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('Üç.'), { timeout: 5000 });
    answers.push({ say: 'İki.' });
    await hubs.wake();
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('İki.'), { timeout: 5000 });
    expect(postsBy(appId).filter((p) => p.text === 'Üç.')).toHaveLength(1);
  });

  it('a re-enable Slack refuses is tried again, the owner is told after three rounds, and the first success reads back what was missed', async () => {
    const appId = await install('super', 'acme Super');
    allow('U0CAN', 'Can', ['uygulama metrikleri']);
    await hubs.catchUp();
    const web = (hubs as unknown as { web: { manifestUpdate: (...a: unknown[]) => Promise<unknown> } }).web;
    const spy = vi.spyOn(web, 'manifestUpdate').mockResolvedValue({ ok: false, error: 'url_verification_failed' });
    for (let i = 0; i < 3; i++) await hubs.reEnable();
    expect(banners).toContain(SLACK_NOTICES.tr.eventsOff);
    spy.mockRestore();
    slack.history[CH] = [{ type: 'message', user: 'U0CAN', text: '<@U0BOTA> DAU?', ts: ts(5) }];
    answers.push({ say: 'Beş.' });
    expect(await hubs.reEnable()).toBe(1);
    await vi.waitFor(() => expect(postsBy(appId).map((p) => p.text)).toContain('Beş.'), { timeout: 5000 });
  });

  it('a member whose file cannot be read keeps its app; only a member with no file at all is swept', async () => {
    const atlas = await install('atlas', 'Atlas');
    writeFileSync(join(root, 'agents', 'atlas.md'), '---\nname: [unclosed\n---\n');
    expect(await hubs.sweepDeleted()).toBe(0);
    expect(slack.apps.has(atlas)).toBe(true);
  });

  it('a project folder that is missing, moved or refused keeps every member app (absence must be proven)', async () => {
    const atlas = await install('atlas', 'Atlas');
    removeAgent(root, 'atlas', { home });
    // Proven absence: the folder reads and every place answers ENOENT.
    expect(agentAbsent(root, 'atlas', home)).toBe(true);
    // A refused folder (EPERM/EACCES) is "could not tell" (root bypasses the mode bits: skipped there).
    if (process.getuid?.() !== 0) {
      chmodSync(root, 0o000);
      try {
        expect(agentAbsent(root, 'atlas', home)).toBe(false);
        expect(await hubs.sweepDeleted()).toBe(0);
      } finally {
        chmodSync(root, 0o755);
      }
    }
    // A moved or unmounted project (the registered path is gone) is "could not tell".
    const moved = `${root}-moved`;
    renameSync(root, moved);
    try {
      expect(agentAbsent(root, 'atlas', home)).toBe(false);
      expect(await hubs.sweepDeleted()).toBe(0);
    } finally {
      renameSync(moved, root);
    }
    expect(slack.apps.has(atlas)).toBe(true);
  });
});

describe('removal (criterion 11)', () => {
  it('Remove from Slack deletes the agent\'s app; a deleted member\'s app is swept', async () => {
    const sup = await install('super', 'acme Super');
    const atlas = await install('atlas', 'Atlas');
    expect(await hubs.deleteApp(scope, 'super')).toEqual({ ok: true });
    expect(slack.apps.has(sup)).toBe(false);
    expect(readSlackApps(scope, home).apps!.agents.super).toBeUndefined();
    removeAgent(root, 'atlas', { home });
    expect(await hubs.sweepDeleted()).toBe(1);
    expect(slack.apps.has(atlas)).toBe(false);
    expect(readSlackApps(scope, home).apps!.agents.atlas).toBeUndefined();
  });
});
