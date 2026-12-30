/**
 * One small world for the permission tests of a room (plan izin-genis): a fake Telegram group and a
 * fake Slack channel of the same project, a fake room agent, and stub judges that read TAGS out of
 * the very text a real judge would get, so a test says in its words what is in them.
 *
 * In a message or an answer: `#data #revenue #spend #work #product #other #private #secret` = what it
 * holds; `#do` = asks for something to be done; `#pass` = the judge says it may pass; `#broken` = the
 * judge fails; `#job1` = it continues the first running job the judge was given (`#job2` the second).
 * A picture's content is `inPicture[name]`. A typed line covers (or forbids) a text that
 * contains the line's words. Fictional people and project only.
 */
import { expect, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTelegram, sentAt, textUpdate } from './fake-telegram.js';
import { CFG_ACCESS, CFG_REFRESH, FakeSlack } from './fake-slack.js';
import { TelegramHub } from '../../src/server/telegram/hub.js';
import { wireTelegramRooms, type RoomRunner } from '../../src/server/telegram/room-agent.js';
import { SlackHubs } from '../../src/server/slack/hub.js';
import { SlackIngress } from '../../src/server/slack/ingress.js';
import * as reg from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetRoomMemory, readRoom, scopeOfContextRoot, type RoomRequest } from '../../src/lib/telegram/config.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { _resetAccessMemory, personOf, writeAccess } from '../../src/lib/access/profiles.js';
import type { DomainState, GrantId, MessageDomain } from '../../src/lib/access/domains.js';
import type { JudgeFile, JudgeLine } from '../../src/lib/access/judge.js';
import { _resetCardMemory, openCards, type AccessCard, type CardChoice, type CardKind } from '../../src/server/access/cards.js';
import { forgetHeldSlackHashes } from '../../src/lib/slack/store.js';
import { configAccess, saveConfigToken } from '../../src/lib/slack/config-token.js';
import { setUpAgentApp } from '../../src/lib/slack/apps.js';
import { createAgent } from '../../src/lib/agents/store.js';
import type { AccessJudge, EgressAsk, ScopeAsk } from '../../src/server/access/judge-run.js';
import type { ClaudeExecOptions, ClaudeExecution } from '../../src/lib/automations/runner.js';

const TOKEN = '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const BOT = 'acme_super_bot';
const OWNER = 777;
const GROUP = -1001234567;
const SID = '11111111-2222-4333-8444-555555555555';
const ROOM_SID = '33333333-2222-4333-8444-555555555555';
const HOST = 'mac-abcdefgh.dreamcontext.app';
export const CH = 'C0URUN';
/** Can, on each carrier. */
export const TG_CAN = 'tg:4242';
export const SLACK_CAN = 'slack:T0ACME:U0CAN';
/** The record every full member of the Slack team starts from. */
export const TEAM = 'slack:T0ACME:UTEAM';

const TAGS: Readonly<Record<string, MessageDomain>> = {
  data: 'data', revenue: 'data.revenue', spend: 'data.spend', work: 'work', product: 'product', other: 'other', private: 'private', secret: 'secret',
};
const tagged = (text: string): MessageDomain[] => [...new Set([...text.matchAll(/#([a-z]+)/g)].flatMap((m) => TAGS[m[1]] ?? []))];
const covers = (lines: readonly JudgeLine[], kind: 'grant' | 'refusal', text: string): boolean => lines.some((l) => l.kind === kind && text.toLowerCase().includes(l.text.toLowerCase()));

/** A picture's first bytes; no two are the same (Telegram takes the same file once). */
let pictures = 0;
const png = (): Buffer => {
  const b = Buffer.alloc(37);
  b.writeUInt32BE(++pictures, 33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b);
  b.writeUInt32BE(1200, 16); b.writeUInt32BE(800, 20);
  return b;
};

export const until = (fn: () => void): Promise<void> => vi.waitFor(fn, { timeout: 5000 });
export const quiet = (ms = 100): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

export class RoomWorld {
  home = ''; project = ''; root = ''; scope = '';
  tg = new FakeTelegram(); slack = new FakeSlack();
  hub!: TelegramHub; rooms!: RoomRunner; hubs!: SlackHubs;
  private ingress!: SlackIngress;
  /** What the room agent answers next. */
  answers: unknown[] = [];
  asks: { judge: 'scope' | 'egress'; ask: ScopeAsk | EgressAsk }[] = [];
  inPicture: Record<string, MessageDomain[]> = {};
  /** What a judge waits for before it answers (a test holds it there). */
  hold: Promise<void> | null = null;
  /** The same for the room agent, and how many runs it has started. */
  agentHold: Promise<void> | null = null;
  runs = 0;
  /** Everything each run of the room agent was given (arguments and stdin). */
  told: string[] = [];
  /** The product's own answer judge in place of the stub one, over a fake `claude`. */
  egressJudge: AccessJudge | null = null;
  retry = { everyMs: 20, forMs: 1500 };
  /** Mac banners of Slack, and windows the app was asked to open. */
  banners: string[] = [];
  windows: string[] = [];
  /** Every turn the Super got. */
  sent: string[] = [];
  /** How far the app's clock runs ahead of the real one. */
  ahead = 0;
  private base = 0;
  private oldHome = process.env.HOME;

  private judge: AccessJudge = {
    scope: async (a) => {
      this.asks.push({ judge: 'scope', ask: a });
      await this.hold;
      if (a.words.includes('#broken')) throw new Error('no answer');
      const verdict = covers(a.lines, 'refusal', a.words) ? 'refused' : covers(a.lines, 'grant', a.words) ? 'inside' : 'outside';
      const job = Number(/#job(\d)/.exec(a.words)?.[1] ?? 0);
      return { kind: a.words.includes('#do') ? 'change' : 'info', topic: 'konu', verdict, domains: tagged(a.words), ...(job && job <= (a.jobs?.length ?? 0) ? { job } : {}) };
    },
    egress: async (a) => {
      this.asks.push({ judge: 'egress', ask: a });
      if (this.egressJudge) return this.egressJudge.egress(a);
      await this.hold;
      if (a.draft.includes('#broken')) throw new Error('no answer');
      const inFile = (f: JudgeFile): MessageDomain[] => (f.kind === 'text' ? tagged(f.text) : this.inPicture[f.name] ?? []);
      const text = [a.draft, ...(a.files ?? []).map((f) => (f.kind === 'text' ? f.text : ''))].join('\n');
      const domains = [...new Set([...tagged(a.draft), ...(a.files ?? []).flatMap(inFile)])];
      const by = (a.files ?? []).filter((f) => inFile(f).length).map((f) => f.name);
      return { domains, refused: covers(a.lines, 'refusal', text), pass: !domains.length || text.includes('#pass') || covers(a.lines, 'grant', text), why: by.length ? `${by.join(', ')} içinde` : '' };
    },
  };

  private exec = async (args: string[], o: ClaudeExecOptions): Promise<ClaudeExecution> => {
    this.runs++;
    this.told.push([...args, o.stdin ?? ''].join('\n'));
    await this.agentHold;
    const out = JSON.stringify({ type: 'result', is_error: false, session_id: ROOM_SID, structured_output: this.answers.shift() ?? { say: 'Bilmiyorum.' } });
    return { spawned: true, timedOut: false, exitCode: 0, stdout: out, stderrTail: '', startedAt: new Date(), finishedAt: new Date(), result: null };
  };

  async open(): Promise<void> {
    this.home = mkdtempSync(join(tmpdir(), 'room-home-'));
    // The owner's language rule is read from HOME: never the real machine's.
    process.env.HOME = this.home;
    this.project = mkdtempSync(join(tmpdir(), 'room-proj-'));
    this.root = join(this.project, '_dream_context');
    mkdirSync(join(this.root, 'state'), { recursive: true });
    mkdirSync(join(this.home, '.dreamcontext'), { recursive: true });
    writeFileSync(join(this.home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme', path: this.project }] }));
    this.scope = scopeOfContextRoot(this.root);
    this.closeSuper();
    this.forget();
    this.tg.addBot(TOKEN, BOT);
    this.slack.users = { U0DENIZ: { name: 'Deniz' }, U0CAN: { name: 'Can' }, U0ECE: { name: 'Ece' } };
    writeFileSync(join(this.root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SID, enabled: true, ownerLanguage: 'Turkish' }));
    resetSuperIndex();
    await readSuperState(this.root);
    this.base = Math.floor(Date.now() / 1000) + 5;
    await this.start();
  }

  private async start(): Promise<void> {
    const vaults = () => [{ name: 'acme', contextRoot: this.root }];
    this.hub = new TelegramHub({ home: this.home, now: () => this.now(), fetchImpl: this.tg.fetch, pollTimeoutS: 0, sleep: async () => {}, vaults, openLink: (l) => { this.windows.push(l); }, injectorWaitMs: 300 });
    this.rooms = wireTelegramRooms(this.hub, {
      log: () => {}, exec: this.exec, brain: (r) => realpathSync(r), memory: async () => '', env: () => ({}), cli: { execPath: process.execPath, entry: join(this.project, 'cli.js') },
      judge: this.judge, fileRoots: () => [this.project], isGitIgnored: () => false, mcpServers: () => new Map(), retry: this.retry,
    });
    await this.hub.start();
    this.hubs = new SlackHubs(this.hub, { now: () => this.now(), fetch: this.slack.fetch, host: () => HOST, vaults, notify: (_t, b) => { this.banners.push(b); }, holdMs: 300 });
    this.ingress = new SlackIngress({ hub: () => this.hubs, home: this.home });
    this.slack.ingress = `http://127.0.0.1:${await this.ingress.start()}`;
    this.hubs.start();
  }

  private async stop(): Promise<void> {
    this.hubs.stop();
    await this.ingress.stop();
    await this.hub.stop();
  }

  private forget(): void { _resetAccessMemory(); _resetCardMemory(); _resetRoomMemory(); forgetHeldSlackHashes(); }

  /** The app quit and opened again; `meanwhile` runs while it is closed. */
  async restart(meanwhile?: () => void): Promise<void> {
    await this.stop();
    this.forget();
    meanwhile?.();
    await this.start();
  }

  async close(): Promise<void> {
    await this.stop();
    if (this.oldHome === undefined) delete process.env.HOME; else process.env.HOME = this.oldHome;
    rmSync(this.home, { recursive: true, force: true });
    rmSync(this.project, { recursive: true, force: true });
  }

  /** The owner's Telegram bound to the Super, and the group bound to it. */
  async telegram(): Promise<void> {
    const start = await this.hub.beginPairing({ scope: this.scope, target: 'super', token: TOKEN, projectName: 'acme', contextRoot: this.root });
    await quiet(40);
    this.tg.push(TOKEN, textUpdate(OWNER, `/start ${new URL(start.deepLink).searchParams.get('start')}`, { date: sentAt() }));
    await until(() => expect(this.hub.pairingPreview(start.pairingId)).not.toBeNull());
    expect(await this.hub.confirmPairing(start.pairingId, { botId: 123456, userId: OWNER })).toBe('ok');
    await quiet(40);
    this.groupPush(OWNER, `/bagla@${BOT}`);
    await until(() => expect(this.hub.status()[0]?.groupAsks?.length).toBe(1));
    expect(await this.hub.confirmGroupBind(this.hub.status()[0].groupAsks![0].id, { botId: 123456, chatId: GROUP })).toBe('ok');
  }

  /** The Super's Slack app, installed and in the channel; or a member's own (`atlas`), after it. */
  async slackApp(target = 'super'): Promise<void> {
    if (target === 'super') expect(await saveConfigToken(this.hubs.web, CFG_ACCESS(1), CFG_REFRESH(1), this.home)).toEqual({ ok: true });
    else createAgent(this.root, { slug: target, title: target, prompt: 'You plan the business.' }, { approve: { now: new Date() } });
    const cfg = await configAccess(this.hubs.web, this.home);
    const r = await setUpAgentApp({ web: this.hubs.web, cfgToken: cfg!, scope: this.scope, target, name: `acme ${target}`, clashName: `acme ${target} (acme)`, host: HOST, home: this.home, verifyWaitMs: 2000, sleep: (ms) => quiet(Math.min(ms, 20)) });
    expect(r).toMatchObject({ ok: true });
    expect((await this.slack.hit(this.slack.allow(this.hubs.authorizeUrl(this.scope, target)!))).status).toBe(200);
    this.slack.apps.get((r as { appId: string }).appId)!.channels = [{ id: CH, name: 'urun' }];
    await this.hubs.channelsOf(this.scope, target, true);
  }

  private groupPush(from: number, text: string, extra: Record<string, unknown> = {}): void {
    this.tg.push(TOKEN, { message: { message_id: Math.floor(Math.random() * 1e6), date: sentAt(), chat: { id: GROUP, type: 'supergroup', title: 'Ürün ekibi' }, from: { id: from, is_bot: false, first_name: from === OWNER ? 'Deniz' : 'Can' }, text, ...extra } });
  }

  /** Can writes in the Telegram group. */
  groupSay(text: string): void { this.groupPush(4242, `@${BOT} ${text}`, { entities: [{ type: 'mention', offset: 0, length: BOT.length + 1 }] }); }

  now(): number { return Date.now() + this.ahead; }

  ts(n: number): string { return `${this.base + n}.000100`; }

  /** Somebody writes in the Slack channel (`extra.user_team`: from another workspace). */
  async slackSay(text: string, n: number, user = 'U0CAN', extra: Record<string, unknown> = {}): Promise<void> {
    await this.slack.say(CH, { user, text: `<@U0BOTA> ${text}`, ts: this.ts(n), ...extra });
  }

  /** Known and allowed, with these domains and typed lines (as the owner's page writes them). */
  allow(person: string, domains: GrantId[] = [], lines: string[] = []): void {
    const slack = person.startsWith('slack:');
    writeAccess(this.scope, { op: 'seen', person, label: 'Can', carrier: slack ? 'slack' : 'telegram', where: slack ? '#urun' : 'Ürün ekibi' }, { owner: false, via: 'observed' }, this.home, this.now());
    this.page({ op: 'status', person, status: 'allowed' });
    for (const d of domains) this.setDomain(person, d, 'grant');
    for (const text of lines) this.page({ op: 'add-line', person, kind: 'grant', text });
  }

  /** A change on the owner's People page; nothing else is told about it. */
  page(change: Parameters<typeof writeAccess>[1]): void { expect(writeAccess(this.scope, change, { owner: true, via: 'page' }, this.home, this.now()).ok).toBe(true); }
  setDomain(person: string, domain: GrantId, state: DomainState | 'ask'): void { this.page({ op: 'domain', person, domain, state } as Parameters<typeof writeAccess>[1]); }
  /** A grant on the page, and what the page's route does after it. */
  grant(person: string, ...domains: GrantId[]): void { for (const d of domains) this.setDomain(person, d, 'grant'); this.rooms.recheckPerson(this.scope, person); }
  /** Rows of the Slack team's start, and what the page's route does after them. */
  async team(...domains: GrantId[]): Promise<void> { for (const d of domains) this.setDomain(TEAM, d, 'grant'); await this.rooms.recheckTeam(this.scope, TEAM); }

  person(id: string) { return personOf(this.scope, id, this.home, this.now()).person!; }
  /** What the person has now: `{ data: 'grant', … }`. */
  domains(id: string): Record<string, string> { return Object.fromEntries(Object.entries(this.person(id).domains ?? {}).map(([k, v]) => [k, v!.state])); }

  cards(card?: CardKind): AccessCard[] { return openCards(this.scope, this.home, card ? { card } : {}); }
  /** The only open card of its kind, once it is there. */
  async card(kind: CardKind): Promise<AccessCard> {
    await until(() => expect(this.cards(kind)).toHaveLength(1));
    return this.cards(kind)[0];
  }
  press(card: AccessCard, choice: CardChoice) { return this.rooms.answerCard(this.scope, card.id, choice, 'mac'); }

  /** A press that sends back what the card showed, as the Mac does: only so does it open a job. */
  yes(card: AccessCard, choice: CardChoice) { return this.rooms.answerCard(this.scope, card.id, choice, 'mac', undefined, { grants: card.grants, refuses: card.refuses, job: this.rooms.jobSay(this.scope, card) !== null }); }

  requests(room: 'slack' | 'telegram'): RoomRequest[] { return readRoom(this.scope, 'super', room === 'slack' ? `slack-${CH}` : GROUP, this.home).requests; }
  roomKey(room: 'slack' | 'telegram'): string | number { return room === 'slack' ? `slack-${CH}` : GROUP; }
  /** `dreamcontext super room say`. */
  say(id: string, text: string, files: string[] = []) { return this.rooms.say({ root: this.root, superId: 'main' }, id, text, files); }

  slackPosts(): string[] { return this.slack.posts().filter((p) => p.channel === CH).map((p) => p.text); }
  groupPosts(): string[] { return this.tg.sent().filter((c) => Number(c.params.chat_id) === GROUP).map((c) => String(c.params.text)); }
  groupFiles(): number { return this.tg.calls.filter((c) => Number(c.params.chat_id) === GROUP && /^send(Photo|Document|MediaGroup)$/.test(c.method)).length; }
  ownerPosts(): string[] { return this.tg.sent().filter((c) => Number(c.params.chat_id) === OWNER).map((c) => String(c.params.text)); }

  /** The owner's last phone card with buttons: its text, its buttons, and a tap on one. */
  phone(): { text: string; labels: string[]; tap: (label: string) => void } {
    const card = [...this.tg.calls].reverse().find((x) => /^(sendMessage|editMessageText)$/.test(x.method) && Number(x.params.chat_id) === OWNER && (x.params.reply_markup as { inline_keyboard?: unknown[] } | undefined)?.inline_keyboard?.length);
    if (!card) return { text: '', labels: [], tap: () => { throw new Error('no card'); } };
    const keys = (card.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard.flat();
    const text = String(card.params.text).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const id = card.result?.message_id ?? card.params.message_id;
    return {
      text, labels: keys.map((b) => b.text),
      tap: (label) => {
        const b = keys.find((x) => x.text === label);
        expect(b, label).toBeDefined();
        this.tg.push(TOKEN, { callback_query: { id: `cb${Math.random()}`, data: b!.callback_data, from: { id: OWNER }, message: { message_id: id, chat: { id: OWNER, type: 'private' }, text } } });
      },
    };
  }

  /** The Super's chat is open and takes turns. */
  openSuper(): void {
    reg.registerChat({ sessionId: SID, conversationId: null, vault: 'acme', mode: 'super' });
    reg.registerChatInjector(SID, { sessionId: SID, chatRegistryId: SID, sendOwnerText: vi.fn(async (t: string) => { this.sent.push(t); return { ok: true as const }; }), interrupt: vi.fn() });
  }
  closeSuper(): void { reg._resetChatRegistry(); resetWindowControl(); }

  /** A file of the project, by its name's kind when no text is given. */
  file(name: string, content?: string): string {
    const f = join(this.project, name);
    writeFileSync(f, content ?? (name.endsWith('.png') ? png() : Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0xff, 0xfe, 0])));
    return f;
  }
}
