/**
 * A job started by a channel request (a Slack channel, a Telegram group) owes its result to THAT
 * channel too (kanal-sonuc-borcu): telling the owner privately never closes it, only a
 * `super room say` that went through after the result. Reminded by the existing `[super owed]`
 * turn, never posted by the server. Fictional project, people and words; a fake room runner.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const say = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-room-debt-home-`);
  return { calls: [] as string[], result: { ok: true, group: '#studio', sent: ['text'] } as Record<string, unknown> };
});
vi.mock('../../src/server/telegram/hub.js', async (orig) => ({
  ...(await orig<typeof import('../../src/server/telegram/hub.js')>()),
  telegramHub: () => ({ rooms: { say: async (_c: unknown, _r: string, text: string) => { say.calls.push(text); return say.result; }, settledBy: (r: string) => [r] } }),
}));

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetChatRegistry, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, sanitizeSuperState } from '../../src/lib/super/store.js';
import { emptySuperState, msgRef, type SuperChild, type SuperState } from '../../src/lib/super/types.js';
import { closeByMarks, closeRoomDebts, dropDebt, noteRoomRef, openDebts, openRoomDebt, openResultDebt, roomOfJob } from '../../src/lib/super/owed.js';
import {
  OWED_LAST_LINE, OWED_PREFIX, ROOM_ASKED_LINE, ROOM_DONE_LINE, ROOM_OWED_LINE, _resetSuperInbox, _superInboxDrained, attachSuperInbox, pumpSuper, setRoomRequestProbe, startSuperInbox,
  superOthersWork, superOwedBlock, superOwnerOwes, superRoomAsked, superSaid, superTurnEnded, writeSuper, type RoomRequestState, type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { SUPER_VERB_HANDLERS, type SuperCaller } from '../../src/server/routes/super.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import { roomRequestHeader, roomRequestOf } from '../../src/lib/telegram/rooms.js';
import { readOwed } from '../../dashboard/src/lib/superTypes.js';

const SUPER = 'sup-1';
const REQ = 'abcde12345';
const REF = 'k7m2q6';
const ROOM = { request: REQ, room: '#studio' };
const W = { timeout: 10_000 };
let dir: string;
let root: string;

const child = (sid: string, over: Partial<SuperChild> = {}): SuperChild => ({ sessionId: sid, brief: `brief of ${sid}`, adopted: false, startedAt: 1, row: 'working', ...over } as SuperChild);
const reg = (sid: string, mode = 'basic'): ChatHandle => registerChat({ sessionId: sid, conversationId: null, vault: 'orbit', mode });
const reply = (h: ChatHandle, text: string) => { h.userSent('go'); h.observe({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } }); h.observe({ type: 'result' }); };
const bare = (over: Partial<SuperState> = {}): SuperState => sanitizeSuperState({ ...emptySuperState(), session: SUPER, enabled: true, ...over });

async function boot(children: Record<string, SuperChild>, over: Partial<SuperState> = {}) {
  root = join(dir, 'orbit', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, enabled: true, children, ...over }));
  await startSuperInbox([root]);
  const h = reg(SUPER, 'super');
  h.userSent(''); h.observe({ type: 'result' });
  const delivered: string[] = [];
  let up = true;
  const inbox: SuperInbox = { id: 'inbox-1', sessionId: SUPER, attached: () => true, idle: () => true, deliver: async (text) => { if (!up) return false; delivered.push(text); return true; } };
  attachSuperInbox(inbox);
  return { delivered, down: () => { up = false; }, back: () => { up = true; }, end: () => { h.userSent(''); h.observe({ type: 'result' }); superTurnEnded(SUPER); } };
}
/** The request as agent-chat.ts hands it over: his message, under the ref the hub drew. */
const request = () => superOwnerOwes(SUPER, 'copy the page, screen by screen', Date.now(), REF, [], [], null, ROOM);
describe('whose work a debt is, after the app restarted (izin-varsayilan)', () => {
  /** The turn that takes up exactly these debts, read by a process that remembers nothing. */
  const theirs = async (pick: (s: SuperState) => ReturnType<typeof openDebts>): Promise<boolean> => {
    _resetSuperInbox(); resetSuperIndex();
    const s = await readSuperState(root, 'main');
    const debts = pick(s);
    expect(debts).toHaveLength(1);
    return superOthersWork(s, SUPER, [], debts);
  };
  it('a request, its channel reminder and a trimmed job\'s result stay the other person\'s; his own stay his', W, async () => {
    await boot({ mine: child('mine'), theirs: child('theirs', { others: true }) });
    await superOwnerOwes(SUPER, 'kendi işim', Date.now(), 'aaaaaa');
    await superOwnerOwes(SUPER, 'copy the page', Date.now(), REF, [], [], null, { ...ROOM, others: true });
    await superRoomAsked(root, 'main', { request: REQ, room: '#studio', gist: 'Can: copy the page' });
    await writeSuper(root, (s) => {
      for (const id of ['mine', 'theirs']) openResultDebt(s, { ref: id === 'mine' ? 'bbbbbb' : 'cccccc', child: id, gist: `result of ${id}` });
      delete s.children.mine; delete s.children.theirs;
    });
    const of = (id: string) => (s: SuperState) => openDebts(s).filter((d) => d.ref === id || d.child === id);
    expect(await theirs(of(REF))).toBe(true);
    expect(await theirs((s) => openDebts(s).filter((d) => d.asked))).toBe(true);
    expect(await theirs(of('theirs'))).toBe(true);
    expect(await theirs(of('aaaaaa'))).toBe(false);
    expect(await theirs(of('mine'))).toBe(false);
  });
});

let n = 0;
async function done(sid: string, over: Record<string, unknown> = {}) {
  await writeSuper(root, (s) => {
    if (s.children[sid]) s.children[sid].row = 'done';
    s.queue.push({ id: `q-done-${++n}`, sessionId: sid, kind: 'done', state: 'pending', createdAt: Date.now(), ...over });
  });
  await pumpSuper(root);
  await _superInboxDrained();
}
const roomDebts = async () => openDebts(await readSuperState(root)).filter((d) => d.kind === 'room');
async function roomSay(text: string) {
  const res = { statusCode: 0, writableEnded: false, setHeader() {}, writeHead(c: number) { this.statusCode = c; return this; }, end() { this.writableEnded = true; } } as unknown as ServerResponse;
  const caller = { who: { contextRoot: root }, token: 't', superId: 'main', state: await readSuperState(root) } as unknown as SuperCaller;
  await SUPER_VERB_HANDLERS['room-say'](caller, { request: REQ, text }, res);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-room-debt-'));
  _resetChatRegistry(); resetSuperIndex(); _resetSuperInbox(); resetWindowControl();
  say.calls = []; say.result = { ok: true, group: '#studio', sent: ['text'] };
});
afterEach(async () => {
  let cap: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([_superInboxDrained(), new Promise((r) => { cap = setTimeout(r, 8_000); })]);
  clearTimeout(cap);
  _resetSuperInbox();
  rmSync(dir, { recursive: true, force: true });
});

describe('a channel request\'s result is owed to the channel', () => {
  it('the incident: request → job done → told only privately → still owed and reminded → room say closes it', async () => {
    const { delivered, end } = await boot({ c1: child('c1', { awaited: true, origin: REF }) });
    await request();
    await superSaid(SUPER, `<!-- re:${REF} -->\nStarted, I will post it there.`);
    reply(reg('c1'), 'The column is ready.');
    await done('c1');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain(`room="#studio" request=${REQ} room-ref=${REF}`);
    expect(delivered[0]).toContain(ROOM_DONE_LINE);
    // He is told privately: his own debt closes, the channel's does not.
    await superSaid(SUPER, `<!-- re:${REF} -->\nThe column is ready.`);
    expect(openDebts(await readSuperState(root)).map((d) => [d.kind, d.request, d.child])).toEqual([['room', REQ, 'c1']]);
    end();
    await vi.waitFor(() => expect(delivered).toHaveLength(2), W);
    expect(delivered[1].startsWith(OWED_PREFIX)).toBe(true);
    expect(delivered[1]).toContain(`room="#studio" request=${REQ}`);
    expect(delivered[1]).toContain('brief of c1');
    expect(delivered[1]).toContain(ROOM_OWED_LINE);
    expect(delivered[1]).not.toContain(OWED_LAST_LINE);
    // The server never posts by itself.
    expect(say.calls).toEqual([]);
    await roomSay('The column is ready.');
    expect(say.calls).toHaveLength(1);
    expect(await roomDebts()).toEqual([]);
  });

  it('a say before the result, a refused one and one with a part missing close nothing; the owner\'s own debt is untouched by a say', async () => {
    await boot({ c1: child('c1', { awaited: true, origin: REF }) });
    await request();
    await roomSay('On it.');
    reply(reg('c1'), 'Ready.');
    await done('c1');
    expect(await roomDebts()).toHaveLength(1);
    say.result = { ok: false, status: 502, error: 'not_sent', message: 'no' };
    await roomSay('Ready.');
    say.result = { ok: true, group: '#studio', sent: ['text'], notSent: ['page.png'] };
    await roomSay('Ready.');
    expect(await roomDebts()).toHaveLength(1);
    say.result = { ok: true, group: '#studio', sent: ['page.png'], alreadySent: ['text'] };
    await roomSay('Ready.');
    expect(openDebts(await readSuperState(root)).map((d) => d.kind)).toEqual(['msg', 'result']);
  });

  it('several jobs of one request: each result is one debt, one say closes what came so far; a pool or successor job is linked by its accepted message', async () => {
    const context = { origin: { ref: REF, at: 1, words: 'copy it' }, pictures: [] };
    await boot({ c1: child('c1', { awaited: true, origin: REF }), c2: child('c2', { context }), c3: child('c3', { context }), c4: child('c4', { awaited: true, origin: 'zzzzzz' }) });
    await request();
    for (const c of ['c1', 'c2', 'c3', 'c4']) reply(reg(c), `${c} ready`);
    await done('c1'); await done('c2'); await done('c4');
    expect((await roomDebts()).map((d) => d.child)).toEqual(['c1', 'c2']);
    await roomSay('Two parts are ready.');
    expect(await roomDebts()).toEqual([]);
    await done('c3');
    expect((await roomDebts()).map((d) => d.child)).toEqual(['c3']);
  });

  it('an AI Team member\'s job owes the channel its done, never an interim answer', async () => {
    const job = { id: 'team-abc123-def456', member: 'nova', runId: new Date().toISOString(), jobKind: 'run', queued: false, brief: 'draw it', startedAt: 1, request: 'q-r1', awaited: true, origin: REF, open: true, told: 'done' };
    await boot({}, { team: [job] } as unknown as Partial<SuperState>);
    await request();
    expect((await readSuperState(root)).team).toHaveLength(1);
    const over = { sessionId: SUPER, team: job.id };
    await done(SUPER, { ...over, partial: true, text: 'half way' });
    expect(await roomDebts()).toEqual([]);
    await done(SUPER, { ...over, text: 'drawn' });
    expect((await roomDebts()).map((d) => [d.team, d.gist])).toEqual([[job.id, '#studio · nova: draw it']]);
  });

  it('the same result again opens no second debt, told or not; a new one does; a stuck job and a failed delivery open none', async () => {
    const s = await boot({ c1: child('c1', { awaited: true, origin: REF }) });
    await request();
    const h = reg('c1');
    reply(h, 'Ready.');
    s.down();
    await done('c1');
    expect(await roomDebts()).toEqual([]);
    s.back();
    await pumpSuper(root);
    await vi.waitFor(() => expect(s.delivered).toHaveLength(1), W);
    await _superInboxDrained();
    expect(await roomDebts()).toHaveLength(1);
    await done('c1');
    expect(await roomDebts()).toHaveLength(1);
    await roomSay('Ready.');
    await done('c1');
    await done('c1', { kind: 'stuck' });
    expect(await roomDebts()).toEqual([]);
    reply(h, 'The second part is ready too.');
    await done('c1');
    expect(await roomDebts()).toHaveLength(1);
  });

  it('a request nobody can write to any more closes and is never named; one whose bot is only not connected yet waits', async () => {
    let state: RoomRequestState = 'wait';
    const { delivered, end } = await boot({ c1: child('c1', { awaited: true, origin: REF }) });
    setRoomRequestProbe(() => state);
    await request();
    reply(reg('c1'), 'Ready.');
    await done('c1');
    await superSaid(SUPER, `<!-- re:${REF} -->\nx`); await superSaid(SUPER, `<!-- re:${REF} -->\nReady.`);
    expect(await roomDebts()).toHaveLength(1);
    end(); await _superInboxDrained(); await new Promise((r) => setTimeout(r, 100));
    expect(delivered).toHaveLength(1);
    expect(superOwedBlock(SUPER, 'and the logo?')).toBeNull();
    expect(await roomDebts()).toHaveLength(1);
    state = 'gone';
    end();
    await vi.waitFor(async () => expect(await roomDebts()).toEqual([]), W);
    expect((await readSuperState(root)).owed!.find((d) => d.kind === 'room')!.closed!.by).toBe('gone');
    expect(delivered).toHaveLength(1);
    // A result that comes after the request ended names no channel and owes it nothing.
    await writeSuper(root, (s) => { s.children.c2 = child('c2', { awaited: true, origin: REF }); });
    reply(reg('c2'), 'Late.');
    await done('c2');
    expect(delivered.at(-1)).not.toContain('room=');
    expect(await roomDebts()).toEqual([]);
  });
});

describe('two jobs of one request', () => {
  it('one told to the channel, the other moved on privately: the other still owes the channel', async () => {
    const context = { origin: { ref: REF, at: 1, words: 'copy the page' }, pictures: [] };
    const { delivered } = await boot({ c1: child('c1', { awaited: true, origin: REF, context }), c2: child('c2', { awaited: true, origin: REF, context }) });
    await request();
    await writeSuper(root, (s) => { s.children.c2.origin = 'zzzzzz'; });
    reply(reg('c1'), 'First ready.');
    await done('c1');
    await roomSay('First ready.');
    expect(await roomDebts()).toEqual([]);
    reply(reg('c2'), 'Second ready.');
    await done('c2');
    await vi.waitFor(() => expect(delivered.at(-1)).toContain('Second ready.'), W);
    expect(delivered.at(-1)).toContain(`request=${REQ}`);
    expect((await roomDebts()).map((d) => d.child)).toEqual(['c2']);
  });
});

describe('the pure rules', () => {
  it('no section closes it, his drop does; a say closes only what was open when it ran', () => {
    const s = bare();
    noteRoomRef(s, { ref: REF, ...ROOM });
    const room = roomOfJob(s, { origin: REF })!;
    const a = openRoomDebt(s, { room, item: 'q-1', child: 'c1', gist: 'a', result: msgRef('a') })!;
    const b = openRoomDebt(s, { room, item: 'q-2', child: 'c2', gist: 'b', result: msgRef('b') })!;
    expect(closeByMarks(s, [a.ref, REF], 99)).toBe(0);
    expect(closeRoomDebts(s, 'other00000', 'done')).toBe(0);
    expect(closeRoomDebts(s, REQ, 'done', a.seq)).toBe(1);
    expect(openDebts(s).map((d) => d.id)).toEqual([b.id]);
    expect(dropDebt(s, b.id)).toBe(true);
  });

  it('a job he moved on from elsewhere owes its channel until its own result was told there or dropped, never another job\'s', () => {
    const s = bare();
    noteRoomRef(s, { ref: REF, ...ROOM });
    const job = { origin: 'zzzzzz', first: REF, ids: ['c1'] };
    const other = { ...job, ids: ['c2'] };
    expect(roomOfJob(s, job)?.request).toBe(REQ);
    openRoomDebt(s, { room: roomOfJob(s, job)!, item: 'q-1', child: 'c1', gist: 'a', result: msgRef('a') });
    closeRoomDebts(s, REQ, 'done');
    expect(roomOfJob(s, job)).toBeNull();
    expect(roomOfJob(s, { ...job, ids: ['c3', 'c1'] })).toBeNull();
    expect(roomOfJob(s, other)?.request).toBe(REQ);
    const d = openRoomDebt(s, { room: roomOfJob(s, other)!, item: 'q-2', child: 'c2', gist: 'b', result: msgRef('b') })!;
    dropDebt(s, d.id);
    expect(roomOfJob(s, other)).toBeNull();
    expect(sanitizeSuperState(JSON.parse(JSON.stringify(s))).roomRefs![0].settled).toEqual(['c1', 'c2']);
    expect(roomOfJob(s, { first: REF })?.request).toBe(REQ);
  });

  it('the record and the window keep it; a record without the new fields reads as before', () => {
    const s = bare();
    noteRoomRef(s, { ref: REF, ...ROOM });
    openRoomDebt(s, { room: roomOfJob(s, { origin: REF })!, item: 'q-1', child: 'c1', gist: '#studio · a', result: msgRef('a') });
    const back = sanitizeSuperState(JSON.parse(JSON.stringify(s)));
    expect(back.owed).toEqual(s.owed);
    expect(back.roomRefs).toEqual(s.roomRefs);
    expect(readOwed(JSON.parse(JSON.stringify(back.owed)))[0]).toMatchObject({ kind: 'room', gist: '#studio · a' });
    expect(bare().roomRefs).toBeUndefined();
  });

  it('a turn is a channel request only by the hub\'s own entry, on the header\'s first line', () => {
    const text = `${roomRequestHeader({ id: REQ, via: 'slack', room: '#studio', from: 'Deniz' })}\nwords`;
    expect(roomRequestOf({ kind: 'room-request', requestId: REQ }, text)).toEqual(ROOM);
    expect(roomRequestOf(null, text)).toBeNull();
    expect(roomRequestOf({ kind: 'text' }, text)).toBeNull();
    expect(roomRequestOf({ kind: 'room-request', requestId: 'zzzzz00000' }, text)).toBeNull();
    expect(roomRequestOf({ kind: 'room-request', requestId: REQ }, `x\n${text}`)).toBeNull();
  });

  it('a person\'s request nobody answered in the channel is owed from its delivery: reminded with its own line, closed only by a room say', async () => {
    const { delivered, end } = await boot({});
    await request();
    await superRoomAsked(root, 'main', { request: REQ, room: '#studio', gist: '#studio · Can: how many yesterday' });
    await superRoomAsked(root, 'main', { request: REQ, room: '#studio', gist: 'again' });
    expect(await roomDebts()).toMatchObject([{ asked: true, request: REQ }]);
    await superSaid(SUPER, `<!-- re:${REF} -->\nTold you privately.`);
    end();
    await vi.waitFor(() => expect(delivered).toHaveLength(1), W);
    expect(delivered[0]).toContain(`room="#studio" request=${REQ} asked=yes`);
    expect(delivered[0]).toContain(ROOM_ASKED_LINE);
    expect(delivered[0]).not.toContain(ROOM_OWED_LINE);
    await roomSay('Forty.');
    expect(await roomDebts()).toEqual([]);
  });
});
