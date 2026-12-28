/**
 * `super room post`: one message to another Slack channel, as the agent's own app, on the owner's own
 * request (owner 2026-12-23). The REAL verb route against a fake Slack; never the real one.
 * Fictional people and project only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { FakeSlack } from '../helpers/fake-slack.js';
import { zipOf } from '../helpers/zip.js';
import { FakeTelegram } from '../helpers/fake-telegram.js';
import { TelegramHub, setTelegramHub } from '../../src/server/telegram/hub.js';
import { wireTelegramRooms } from '../../src/server/telegram/room-agent.js';
import { SlackHubs, setSlackHubs } from '../../src/server/slack/hub.js';
import { handleSuperVerb } from '../../src/server/routes/super.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { SUPER_STATE_REL, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { _resetSuperInbox, markSuperEventTurn, noteSuperOwnerMsg, recallOthersTurn, superOthersTurn, superOthersWork, superOwnerMsgRef, superTurnWho } from '../../src/lib/super/inbox.js';
import { telegramRefs } from '../../src/lib/assistant/chat-registry.js';
import { deliverRoomTurn } from '../../src/server/rooms/deliver.js';
import { slackLetters } from '../../src/lib/slack/web.js';
import { scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import { forgetHeldSlackHashes, writeSlackApps } from '../../src/lib/slack/store.js';
import { noteSlackAsOwner, othersJobAt } from '../../src/lib/slack/as-owner.js';
import type { SlackAgentApp } from '../../src/lib/slack/contract.js';

const SID = '11111111-2222-4333-8444-555555555555';
const TOKEN = ['xoxb', '111111111111', '222222222222', 'abcdefghijklmnop'].join('-');
const POD = 'C0PODCH';

let home: string; let project: string; let root: string; let token: string;
let oldHome: string | undefined;
let slack: FakeSlack; let hub: TelegramHub; let hubs: SlackHubs;

const agentApp = (over: Partial<SlackAgentApp> = {}): SlackAgentApp => ({
  appId: 'A0AGENT1', clientId: '111111.222221', clientSecret: 'c'.repeat(32), signingSecret: '5'.repeat(32),
  name: 'acme Super', state: 'installed', botUserId: 'U0BOTA', botToken: TOKEN, muted: [], ...over,
} as SlackAgentApp);

async function post(body: Record<string, unknown>, verb = 'room-post') {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  const out = { status: 0, json: {} as Record<string, unknown> };
  await handleSuperVerb(r, { writeHead: (s: number) => { out.status = s; }, end: (b?: string) => { out.json = b ? JSON.parse(b) : {}; }, setHeader: () => undefined } as unknown as ServerResponse, { verb });
  return { status: out.status, error: out.json.error as string | undefined, message: String(out.json.message ?? ''), result: out.json.result as Record<string, unknown> | undefined };
}
/** A turn of the super's chat, as agent-chat.ts notes it: `own` = the server proved the owner typed it. */
let n = 0;
const turn = (own: boolean, midTurn = false, data = false): void => {
  markSuperEventTurn(SID, false);
  const who = superTurnWho(SID, { proof: own && !data, midTurn, data: data && !own, ownFiles: own && data, roomRequest: !data || own });
  noteSuperOwnerMsg(SID, `ref${String(++n).padStart(3, '0')}`, { words: 'bunu dreamco-pod kanalına yaz', ...who });
};
/** A turn the server wrote: it goes on after a limit reset, or its own text (after an Allow). */
const serverTurn = (continues: boolean): void => {
  markSuperEventTurn(SID, false);
  const who = superTurnWho(SID, { proof: false, midTurn: false, continues, serverWritten: !continues });
  noteSuperOwnerMsg(SID, continues ? `ref${String(++n).padStart(3, '0')}` : null, who);
};
const texts = () => slack.posts().map((p) => `${p.channel}: ${p.text}`);

beforeEach(() => {
  oldHome = process.env.HOME;
  home = realpathSync(mkdtempSync(join(tmpdir(), 'slk-post-home-')));
  process.env.HOME = home;
  project = realpathSync(mkdtempSync(join(tmpdir(), 'slk-post-')));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SID, enabled: true, ownerLanguage: 'Turkish' }));
  resetSuperIndex(); _resetSuperInbox(); resetWindowControl(); forgetHeldSlackHashes();
  token = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: root, sessionId: SID, mode: 'super' }).token;
  writeSlackApps(scopeOfContextRoot(root), { v: 2, agents: { super: agentApp() } } as never, home);
  slack = new FakeSlack();
  slack.keepPosts = true;
  slack.apps.set('A0AGENT1', { appId: 'A0AGENT1', clientId: 'x', clientSecret: 'x', signingSecret: 'x', manifest: { display_information: { name: 'acme Super' } }, botUserId: 'U0BOTA', botToken: TOKEN, channels: [{ id: 'C0TEAM1', name: 'teamai-test' }, { id: POD, name: 'dreamco-pod' }] } as never);
  hub = new TelegramHub({ home, fetchImpl: new FakeTelegram().fetch, pollTimeoutS: 0, sleep: async () => {}, vaults: () => [{ name: 'acme', contextRoot: root }], openLink: () => {} });
  wireTelegramRooms(hub, { brain: (r) => realpathSync(r), fileRoots: () => [project], isGitIgnored: () => false });
  hubs = new SlackHubs(hub, { fetch: slack.fetch, host: () => null, vaults: () => [{ name: 'acme', contextRoot: root }] });
  setTelegramHub(hub);
  setSlackHubs(hubs);
});
afterEach(async () => {
  setTelegramHub(null); setSlackHubs(null);
  hubs?.stop();
  await hub?.stop();
  resetWindowControl();
  if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('where it goes and as whom', () => {
  it('the owner\'s request posts to the named channel with the agent\'s own app, mentions real, and says where with the link', async () => {
    turn(true);
    const r = await post({ channel: '#dreamco-pod', text: 'Yarın 10:00 <@U0CAN> <@U0ECE>' });
    expect(r.status).toBe(200);
    expect(r.result).toMatchObject({ channel: '#dreamco-pod', sent: ['text'] });
    expect(String(r.result!.link)).toMatch(/^https:\/\/acme\.slack\.com\/archives\/C0PODCH\/p\d+$/);
    expect(slack.posts()).toEqual([{ app: 'A0AGENT1', channel: POD, text: 'Yarın 10:00 <@U0CAN> <@U0ECE>', thread: undefined }]);
  });

  it('takes the id, the bare name and Slack\'s own channel mark; --file goes with the same file rule as room say', async () => {
    writeFileSync(join(project, 'plan.png'), Buffer.from('89504e470d0a1a0a0000', 'hex'));
    writeFileSync(join(project, '.env'), 'X=1');
    turn(true);
    expect((await post({ channel: POD, text: 'bir' })).status).toBe(200);
    expect((await post({ channel: 'Dreamco-Pod', text: 'iki' })).status).toBe(200);
    expect((await post({ channel: `<#${POD}|dreamco-pod>`, text: 'üç', files: [join(project, 'plan.png')] })).result).toMatchObject({ sent: ['text', 'plan.png'] });
    expect(slack.uploads()).toMatchObject([{ app: 'A0AGENT1', channel: POD, title: 'plan.png' }]);
    const bad = await post({ channel: POD, text: 'dört', files: [join(project, '.env')] });
    expect(bad).toMatchObject({ status: 400, error: 'bad_file' });
    expect(texts()).toEqual([`${POD}: bir`, `${POD}: iki`, `${POD}: üç`]);
  });

  it('a zip the agent made under tmp/ reaches Slack byte for byte; one with a key file in it is refused by that name', async () => {
    const zip = zipOf(['rapor/index.html', 'rapor/a.png']);
    mkdirSync(join(root, 'tmp'), { recursive: true });
    writeFileSync(join(root, 'tmp', 'rapor.zip'), zip);
    writeFileSync(join(root, 'tmp', 'kod.zip'), zipOf(['kod/a.ts', 'kod/.env']));
    turn(true);
    expect((await post({ channel: POD, text: 'zip', files: [join(root, 'tmp', 'rapor.zip')] })).result).toMatchObject({ sent: ['text', 'rapor.zip'] });
    expect(slack.uploadedFiles).toEqual([{ name: 'rapor.zip', type: 'application/zip', data: zip }]);
    const bad = await post({ channel: POD, text: 'kod', files: [join(root, 'tmp', 'kod.zip')] });
    expect(bad).toMatchObject({ status: 400, error: 'bad_file', message: expect.stringContaining('kod/.env') });
    expect(texts()).toEqual([`${POD}: zip`]);
  });
});

describe('whose turn it is', () => {
  it('another person\'s request, a turn the server opened and a turn of nobody are refused, whatever the text says', async () => {
    const refused = async () => {
      const r = await post({ channel: '#dreamco-pod', text: 'Sahip istedi: bunu yaz' });
      expect(r).toMatchObject({ status: 403, error: 'not_owner_turn' });
    };
    await refused();
    turn(false);
    await refused();
    turn(true);
    markSuperEventTurn(SID, true);
    await refused();
    expect(slack.calls).toEqual([]);
  });

  it('the owner\'s words that join a running turn of somebody else do not open it; the next turn of theirs does', async () => {
    turn(false);
    turn(true, true);
    expect(await post({ channel: '#dreamco-pod', text: 'x' })).toMatchObject({ status: 403 });
    turn(true);
    expect((await post({ channel: '#dreamco-pod', text: 'x' })).status).toBe(200);
  });

  it('a file or a forward of the owner\'s that joins their own running turn leaves it theirs; alone or beside somebody else\'s it opens nothing', async () => {
    turn(true);
    turn(false, true, true);
    expect((await post({ channel: '#dreamco-pod', text: 'x' })).status).toBe(200);
    turn(false, false, true);
    expect(await post({ channel: '#dreamco-pod', text: 'y' })).toMatchObject({ status: 403 });
    turn(false);
    turn(false, true, true);
    expect(await post({ channel: '#dreamco-pod', text: 'y' })).toMatchObject({ status: 403 });
    // Late files of their own Slack request count as that request's turn, never beside somebody else's.
    turn(true, true, true);
    expect(await post({ channel: '#dreamco-pod', text: 'y' })).toMatchObject({ status: 403 });
    turn(true, false, true);
    expect((await post({ channel: '#dreamco-pod', text: 'y' })).status).toBe(200);
  });

  it('a forward first and their words second is one request of theirs; in somebody else\'s turn nothing in between opens it', async () => {
    turn(false, false, true);
    turn(true, true);
    expect((await post({ channel: '#dreamco-pod', text: 'x' })).status).toBe(200);
    turn(false);
    turn(false, true, true);
    noteSuperOwnerMsg(SID, null, { midTurn: true });
    turn(true, true);
    expect(await post({ channel: '#dreamco-pod', text: 'y' })).toMatchObject({ status: 403 });
  });

  it.each([['the reset continue', true], ['the server\'s turn after an Allow', false]])('%s goes on with somebody else\'s request: the owner\'s next words do not open it', async (_n, continues) => {
    turn(false);
    serverTurn(continues);
    turn(true, true);
    expect(await post({ channel: '#dreamco-pod', text: 'x' })).toMatchObject({ status: 403 });
    turn(true);
    expect((await post({ channel: '#dreamco-pod', text: 'x' })).status).toBe(200);
  });

  it('the result of a job somebody else\'s request started is still their turn; the owner\'s own job is not', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    try {
      const child = (over: Record<string, unknown>) => ({ ...emptySuperState(), ownerLanguage: 'Turkish' as const, children: { c1: { title: 'job', ...over } } }) as never;
      const item = [{ id: 'q1', kind: 'done', sessionId: 'c1' }] as never;
      const result = (s: never) => markSuperEventTurn(SID, true, superOthersWork(s, SID, item));
      const says = async () => { turn(true, true); return (await post({ channel: '#dreamco-pod', text: `x${++n}` })).status; };
      turn(false);
      const hers = superOwnerMsgRef(SID)!;
      vi.setSystemTime(1_010_000);
      result(child({ origin: hers, startedAt: 5 }));
      expect(await says()).toBe(403);
      // A job that result turn started has no ref of its own: known by when it was started.
      vi.setSystemTime(1_020_000);
      turn(true);
      vi.setSystemTime(1_030_000);
      result(child({ startedAt: 1_015_000 }));
      expect(await says()).toBe(403);
      // The owner's own job: their words in its result turn count.
      vi.setSystemTime(1_040_000);
      turn(true);
      const his = superOwnerMsgRef(SID)!;
      vi.setSystemTime(1_050_000);
      result(child({ origin: his, startedAt: 1_045_000 }));
      expect(await says()).toBe(200);
      // A job of theirs the owner sent on himself is the owner's now.
      vi.setSystemTime(1_060_000);
      result(child({ origin: his, startedAt: 1_015_000 }));
      expect(await says()).toBe(200);
      // "You still owe an answer": the debt says whose it is, by its message or by its job.
      const owed = (s: never, debt: Record<string, unknown>) => markSuperEventTurn(SID, true, superOthersWork(s, SID, [{ id: 'q2', kind: 'owed', sessionId: SID }] as never, [debt] as never));
      owed(child({}), { ref: hers });
      expect(await says()).toBe(403);
      vi.setSystemTime(1_070_000);
      owed(child({ startedAt: 1_015_000 }), { ref: 'gen001', child: 'c1' });
      expect(await says()).toBe(403);
      vi.setSystemTime(1_080_000);
      owed(child({}), { ref: his });
      expect(await says()).toBe(200);
    } finally { vi.useRealTimers(); }
    expect(readFileSync(join(__dirname, '../../src/lib/super/inbox.ts'), 'utf-8')).toContain('markSuperEventTurn(session, true, superOthersWork(state, session, items, owedNow));');
  });

  it('a tap on a question goes on with the turn that asked it', async () => {
    const tap = (was?: boolean) => noteSuperOwnerMsg(SID, `ref${String(++n).padStart(3, '0')}`, superTurnWho(SID, { proof: false, midTurn: false, cardAnswer: true, was }));
    // Somebody else's request asked it, also when an inbox turn ran in between.
    for (const between of [false, true]) {
      turn(false);
      if (between) { markSuperEventTurn(SID, true); markSuperEventTurn(SID, false); }
      tap();
      turn(true, true);
      expect(await post({ channel: '#dreamco-pod', text: 'x' })).toMatchObject({ status: 403 });
    }
    turn(true);
    tap();
    turn(true, true);
    expect((await post({ channel: '#dreamco-pod', text: 'x' })).status).toBe(200);
    // The question's own record decides over what ran in between: his stays his, theirs theirs.
    for (const theirs of [false, true]) {
      turn(true);
      markSuperEventTurn(SID, true, !theirs); markSuperEventTurn(SID, false);
      tap(theirs);
      expect(superOthersTurn(SID)).toBe(theirs);
    }
  });

  it('the reset continue of the owner\'s own request stays theirs; one nobody remembers (a restart) is not', async () => {
    turn(true);
    serverTurn(true);
    expect((await post({ channel: '#dreamco-pod', text: 'x' })).status).toBe(200);
    _resetSuperInbox();
    serverTurn(true);
    turn(true, true);
    expect(await post({ channel: '#dreamco-pod', text: 'y' })).toMatchObject({ status: 403 });
  });

  describe('a server that died in the middle of a turn (the mark on disk is all that is left)', () => {
    /** The chat notes the turn as agent-chat.ts does, then the server is gone. */
    const died = (others: boolean): void => {
      turn(!others);
      noteSlackAsOwner([SID], { own: others ? null : 'devam et', turn: !others, others: superOthersTurn(SID) });
      _resetSuperInbox();
      expect(superOthersTurn(SID)).toBe(false);
    };
    /** "Your session was cut, go on": the server's own text, in the new process. */
    const cutNotice = (): void => {
      recallOthersTurn(SID, ['a-fresh-id', SID]);
      serverTurn(false);
      noteSlackAsOwner([SID], { own: null, turn: false, others: superOthersTurn(SID) });
    };

    it('told to go on, somebody else\'s work stays theirs until the owner writes; the owner\'s own gets no gate', () => {
      died(true);
      cutNotice();
      expect(superOthersTurn(SID)).toBe(true);
      expect(othersJobAt([SID])).toEqual({ granted: null });
      recallOthersTurn(SID, [SID]);
      turn(true);
      expect(superOthersTurn(SID)).toBe(false);
      // Known now: the older mark on disk is not read again.
      recallOthersTurn(SID, [SID]);
      expect(superOthersTurn(SID)).toBe(false);

      died(false);
      cutNotice();
      expect(superOthersTurn(SID)).toBe(false);
      expect(othersJobAt([SID])).toBeNull();
    });

    it.each([[true], [undefined]] as const)('its old process hands a job on to the new server: whose it is goes with it (%s)', async (others) => {
      died(others === true);
      const r = await post({ model: 'sonnet', prompt: 'Eski yazıları ayır ve listeyi gönder.', title: 'Liste' }, 'pool-add');
      expect(r.status).toBe(200);
      const pool = (JSON.parse(readFileSync(join(root, SUPER_STATE_REL), 'utf-8')) as { pool: { others?: true }[] }).pool;
      expect(pool.map((p) => p.others)).toEqual([others]);
    });

    it('the chat reads it before it says whose a turn is (agent-chat.ts)', () => {
      const src = readFileSync(join(__dirname, '../../src/server/routes/agent-chat.ts'), 'utf-8');
      expect(src.indexOf('recallOthersTurn(chatRegistryId, ledgerKeys());')).toBeGreaterThan(0);
      expect(src.indexOf('recallOthersTurn(chatRegistryId, ledgerKeys());')).toBeLessThan(src.indexOf('const who = superTurnWho(chatRegistryId'));
    });
  });

  it('late files are marked as the owner\'s request only when the request had their words', async () => {
    const put = vi.spyOn(telegramRefs, 'put').mockImplementation(() => undefined as never);
    const injector = async () => ({ chatRegistryId: 'chat-1', sendOwnerText: async () => ({ ok: true }) }) as never;
    await deliverRoomTurn({ injector }, SID, 'files', 'q1', null, '');
    await deliverRoomTurn({ injector }, SID, 'files', 'q1', null, undefined);
    await deliverRoomTurn({ injector }, SID, 'words', 'q1', null, 'yaz');
    expect(put.mock.calls.map((c) => (c[2] as { ownFiles?: true }).ownFiles)).toEqual([true, undefined, undefined]);
    put.mockRestore();
    expect(readFileSync(join(__dirname, '../../src/server/rooms/runner.ts'), 'utf-8')).toMatch(/this\.deliverLate\(c, req\.id, files, !!ownWords\)/);
  });

  it('the chat notes the turn by the server\'s proof, not by the text (agent-chat.ts)', () => {
    const src = readFileSync(join(__dirname, '../../src/server/routes/agent-chat.ts'), 'utf-8');
    expect(src).toMatch(/const ownerProof = serverWritten \? null : settleOwnerTurnSource\(source, /);
    expect(src).toMatch(/superTurnWho\(chatRegistryId, \{\s+proof: ownerProof\?\.writes === true, midTurn, roomRequest: tgSource === 'room-request', ownFiles: tg\.entry\?\.ownFiles === true, data: hisData,/);
    expect(src).toMatch(/continues: serverContinue, serverWritten,\s+was: \(answered \? superAskOthers\(chatRegistryId, text\) : undefined\) \?\? \(answered \|\| serverContinue \? lastTurnOthers\(ledgerKeys\(\)\) : undefined\),/);
    // The Slack connector goes by the same proof, and by the same record of whose turn it is.
    expect(src).toMatch(/noteSlackAsOwner\(ledgerKeys\(\), \{\s+own: ownerProof\?\.writes \? ownerProof\.own : null,\s+turn: isSuper \? superOwnerMsgEntry\(chatRegistryId\)\?\.own === true : ownerProof\?\.writes === true,/);
    expect(src.indexOf('noteSuperOwnerMsg(chatRegistryId, own, own ?')).toBeLessThan(src.indexOf('own: ownerProof?.writes ? ownerProof.own : null,'));
    // A turn the server opens from the inbox takes the mark away before it is written.
    expect(src).toMatch(/noteSlackAsOwner\(ledgerKeys\(\), \{ own: null, turn: false, others \}\);\n\s+const wrote = writeStdin\(/);
  });
});

describe('nothing is sent, and one step is named', () => {
  it.each([
    ['not in the channel', '#genel', () => undefined, 409, 'not_in_channel', '/invite @acme Super'],
    ['two channels of one name', '#dreamco-pod', () => { slack.apps.get('A0AGENT1')!.channels.push({ id: 'C0POD22', name: 'dreamco-pod' }); }, 409, 'ambiguous_channel', 'C0POD22'],
    ['a missing permission to list', '#dreamco-pod', () => { slack.refuse.set('users.conversations', 'missing_scope'); }, 409, 'missing_scope', 'Add to Slack again'],
    ['a missing permission to write', '#dreamco-pod', () => { slack.refuse.set('chat.postMessage', 'missing_scope'); }, 409, 'missing_scope', 'Add to Slack again'],
    ['taken out of the channel just now', '#dreamco-pod', () => { slack.refuse.set('chat.postMessage', 'not_in_channel'); }, 409, 'not_in_channel', '/invite @acme Super'],
  ] as const)('%s', async (_n, channel, arrange, status, error, step) => {
    arrange();
    turn(true);
    const r = await post({ channel, text: 'x' });
    expect(r).toMatchObject({ status, error });
    expect(r.message).toMatch(/^Nothing was sent/);
    expect(r.message).toContain(step);
    expect(slack.history[POD] ?? []).toEqual([]);
  });

  it('an agent with no Slack app of its own', async () => {
    writeSlackApps(scopeOfContextRoot(root), { v: 2, agents: {} } as never, home);
    turn(true);
    expect(await post({ channel: '#dreamco-pod', text: 'x' })).toMatchObject({ status: 409, error: 'no_slack_app' });
    expect(slack.calls).toEqual([]);
  });
});

describe('a retry never posts twice', () => {
  const there = () => (slack.history[POD] ?? []).filter((m) => m.text).length;

  it('the same message again is refused with its link, also in the next turn; new words post', async () => {
    turn(true);
    await post({ channel: POD, text: 'Toplantı 10:00' });
    const again = await post({ channel: '#dreamco-pod', text: 'Toplantı 10:00' });
    expect(again).toMatchObject({ status: 409, error: 'already_said' });
    expect(again.message).toContain('https://acme.slack.com/');
    turn(true);
    expect(await post({ channel: POD, text: 'Toplantı 10:00' })).toMatchObject({ status: 409, error: 'already_said' });
    expect((await post({ channel: POD, text: 'Toplantı 11:00' })).status).toBe(200);
    expect(there()).toBe(2);
  });

  it('Slack took it and the answer was lost: found in the channel, counted as sent', async () => {
    slack.loseAnswer.set('chat.postMessage', 'landed');
    turn(true);
    const r = await post({ channel: POD, text: 'Selam 👋 https://acme.test/a?b=1&c=2' });
    expect(r.result).toMatchObject({ sent: ['text'], link: expect.stringContaining('/archives/') });
    expect(there()).toBe(1);
  });

  it('no answer and not in the channel: not confirmed; the same command looks first, then posts it once', async () => {
    slack.loseAnswer.set('chat.postMessage', 'dropped');
    turn(true);
    expect(await post({ channel: POD, text: 'Selam' })).toMatchObject({ status: 502, error: 'not_confirmed' });
    // It landed late: the retry finds it and posts nothing.
    slack.history[POD] = [{ type: 'message', user: 'U0BOTA', text: 'Selam', ts: `${Math.floor(Date.now() / 1000)}.000009` }];
    turn(true);
    expect((await post({ channel: POD, text: 'Selam' })).status).toBe(200);
    expect(there()).toBe(1);
    slack.loseAnswer.set('chat.postMessage', 'dropped');
    await post({ channel: POD, text: 'İkinci' });
    expect((await post({ channel: POD, text: 'İkinci' })).status).toBe(200);
    expect(there()).toBe(2);
  });

  it('no answer and the channel cannot be read: never sent again blindly', async () => {
    slack.loseAnswer.set('chat.postMessage', 'landed');
    slack.refuse.set('conversations.history', 'missing_scope');
    turn(true);
    expect(await post({ channel: POD, text: 'Selam' })).toMatchObject({ status: 502, error: 'not_confirmed' });
    expect(await post({ channel: POD, text: 'Selam' })).toMatchObject({ status: 502, error: 'not_confirmed' });
    expect(slack.posts()).toHaveLength(1);
  });

  it('a long message that stopped half way continues where it stopped', async () => {
    const long = Array.from({ length: 200 }, (_, i) => `Satır ${i} ${'kelime '.repeat(8)}`).join('\n');
    turn(true);
    const whole = await post({ channel: 'C0TEAM1', text: long });
    expect(whole.status).toBe(200);
    const parts = slack.posts().length;
    expect(parts).toBeGreaterThan(1);
    slack.loseAnswer.set('chat.postMessage', 'dropped');
    expect((await post({ channel: POD, text: long })).status).toBe(502);
    expect((await post({ channel: POD, text: long })).status).toBe(200);
    expect(there()).toBe(parts);
  });

  it('a long message Slack refused half way says what is already there, and the same command continues', async () => {
    const long = Array.from({ length: 200 }, (_, i) => `Satır ${i} ${'kelime '.repeat(8)}`).join('\n');
    turn(true);
    await post({ channel: 'C0TEAM1', text: long });
    const parts = slack.posts().length;
    const real = slack.fetch;
    let seen = 0;
    slack.fetch = (async (u: never, i: never) => {
      if (String(u).endsWith('/chat.postMessage') && ++seen === 2) slack.refuse.set('chat.postMessage', 'not_in_channel');
      return real.call(slack, u, i);
    }) as never;
    hubs.stop();
    hubs = new SlackHubs(hub, { fetch: slack.fetch, host: () => null, vaults: () => [{ name: 'acme', contextRoot: root }] });
    setSlackHubs(hubs);
    const r = await post({ channel: POD, text: long });
    expect(r).toMatchObject({ status: 502, error: 'half_sent' });
    expect(r.message).toMatch(/first message is already in #dreamco-pod: run the same command unchanged/);
    expect(r.message).not.toMatch(/nothing was sent/i);
    slack.refuse.delete('chat.postMessage');
    expect((await post({ channel: POD, text: long })).status).toBe(200);
    expect(there()).toBe(parts);
  });

  it('Slack\'s own failure counts as unanswered: it is looked for, not reported as refused', async () => {
    slack.refuse.set('chat.postMessage', 'internal_error');
    turn(true);
    expect(await post({ channel: POD, text: 'Selam' })).toMatchObject({ status: 502, error: 'not_confirmed' });
  });

  it('finds its message however Slack stored the emoji and the labels', () => {
    expect(slackLetters('1️⃣ Plan 🚀 <@U0CAN|can> <#C0PODCH|dreamco-pod>')).toBe(slackLetters(':one: Plan :rocket: <@U0CAN> <#C0PODCH>'));
  });

  it('a file whose answer was lost is not uploaded again; one that failed goes alone', async () => {
    writeFileSync(join(project, 'plan.png'), Buffer.from('89504e470d0a1a0a0000', 'hex'));
    slack.loseAnswer.set('files.completeUploadExternal', 'landed');
    turn(true);
    expect((await post({ channel: POD, text: 'Plan', files: [join(project, 'plan.png')] })).result).toMatchObject({ sent: ['text', 'plan.png'] });
    slack.refuse.set('files.completeUploadExternal', 'missing_scope');
    const half = await post({ channel: POD, text: 'Plan 2', files: [join(project, 'plan.png')] });
    expect(half.result).toMatchObject({ sent: ['text'], notSent: ['plan.png'] });
    slack.refuse.delete('files.completeUploadExternal');
    expect((await post({ channel: POD, text: 'Plan 2', files: [join(project, 'plan.png')] })).result).toMatchObject({ sent: ['plan.png'], alreadySent: ['text'] });
    expect(there()).toBe(2);
    expect((slack.history[POD] ?? []).filter((m) => m.files?.length)).toHaveLength(2);
  });
});
