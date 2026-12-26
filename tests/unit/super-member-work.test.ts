/**
 * A member carries several jobs at once. Its Agenda shows each open one until it is closed or
 * answered, and each background task of its own: under the one job that was open when it started,
 * else under its own name (src/lib/super/member-work.ts, running-work.ts). Everything here goes the real way: main's `team ask`, a post
 * handed over, the member's own pump, his message as the chat bridge records it, the CLI's own
 * roster frames. Nothing says from outside what the member works on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-member-work-home-`);
});

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry, getChat, noteHeavyStep, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState, msgRef } from '../../src/lib/super/types.js';
import { resetMemberWork } from '../../src/lib/super/member-work.js';
import { TURN_ROW_MS, runningWork, setWaitingPidsForTest } from '../../src/lib/super/running-work.js';
import {
  _resetSuperInbox, _superInboxDrained, answerThreadJob, attachSuperInbox, enqueueThreadJob, noteSuperOwnerMsg, setMemberGateForTest, startSuperInbox, superOwnerOwes, superOwnerSpoke, superSaid, superTurnEnded, wireSuperInbox, writeSuper,
  type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { handleSuperVerb, setTeamAskRouteForTest } from '../../src/server/routes/super.js';
import { createAgent } from '../../src/lib/agents/store.js';

let dir: string;
let root: string;
let h: ChatHandle;
let session: string;
let shells: string[];
let delivered: string[];
const MAIN = 'sess-main-1';
const JOB = 'Build the funnel report';
const W = { timeout: 10_000 };
const REF = 'acme:rota:2026-12-26T09:00:00.000Z';

async function verb(sessionId: string, name: string, body: Record<string, unknown>) {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  const token = mintWindowToken({ send: () => true, vault: 'acme', contextRoot: root, sessionId, mode: 'super', superId: sessionId === MAIN ? 'main' : 'm:rota' }).token;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  const out = { status: 0, json: {} as Record<string, unknown> };
  await handleSuperVerb(r, { writeHead: (s: number) => { out.status = s; }, end: (b?: string) => { out.json = b ? JSON.parse(b) : {}; } } as unknown as ServerResponse, { verb: name });
  return out;
}
const rota = () => readSuperState(root, 'm:rota');
/** The rows half a minute on (a chat message is one only then): `[his words, step, behind]`, by words. */
const rows = async () => (await _superInboxDrained(), runningWork(root, await rota(), Date.now() + TURN_ROW_MS + 1000))
  .map((r) => [r.title, r.step, ...(r.behind ? [r.behind] : [])]).sort((a, b) => (`${a[0]}` < `${b[0]}` ? -1 : 1));

const roster = () => h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: shells.map((id) => ({ task_id: id, task_type: 'local_bash', description: labels[id] ?? `npm test ${id}` })) });
/** What a test runs, where an order says two of them are the same test. */
let labels: Record<string, string>;
const start = (id: string, label?: string) => { if (label) labels[id] = label; shells.push(id); roster(); };
const close = (id: string) => { shells = shells.filter((x) => x !== id); roster(); };
/** The member's own stop: its call, the CLI's answer, then the roster without the task. */
const stop = (id: string) => {
  h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `stop-${id}`, name: 'TaskStop', input: { task_id: id } }] } });
  h.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `stop-${id}`, content: `Successfully stopped task: ${id}` }] } });
  close(id);
};
async function endTurn() {
  h.observe({ type: 'result', subtype: 'success', is_error: false });
  superTurnEnded(session);
  await new Promise((r) => setTimeout(r, 5));
  await _superInboxDrained();
}
/** The turn the CLI opens by itself: a frame, no message written. */
const wake = () => h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'The test ended.' }] } });
async function askRota(text: string) {
  const r = await verb(MAIN, 'team-ask', { member: 'rota', text, brief: text });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}
const arrived = (n: number) => vi.waitFor(() => expect(delivered.length).toBeGreaterThan(n), W).then(() => _superInboxDrained());
/** His words under a post, handed to the member, and its turn on them. */
async function post(words: string, ref = REF) {
  const n = delivered.length;
  expect((await enqueueThreadJob(root, 'm:rota', { ref, handoff: `h${n}`, intent: 'job', text: words })).queued).toBe(true);
  await arrived(n);
}
/** His message in the member's chat, as the bridge records it (agent-chat.ts). */
async function he(text: string, midTurn = false) {
  h.userSent(text);
  noteSuperOwnerMsg(session, msgRef(text), { words: text, own: true, midTurn });
  superOwnerSpoke(session, Date.now(), [], [], midTurn, true, text);
  await superOwnerOwes(session, text);
}
const answers = (text: string) => superSaid(session, `<!-- re:${msgRef(text)} -->\nHere is the answer.`);

/** The member's chat and its window's inbox, at rest. */
function openChat() {
  h = registerChat({ sessionId: session, conversationId: null, vault: 'acme', mode: 'super' });
  h.userSent('');
  h.observe({ type: 'result' });
  attachSuperInbox({ id: 'in-1', sessionId: session, attached: () => true, idle: () => true, deliver: async (text) => { h.userSent(text); delivered.push(text); return true; } } as SuperInbox);
}
/** The server starts again: its memory and the member's tasks are gone, the record on disk stays. */
async function restartServer() {
  await _superInboxDrained();
  _resetSuperInbox();
  _resetChatRegistry();
  resetSuperIndex();
  shells = [];
  await startSuperInbox([root]);
  openChat();
}

beforeEach(async () => {
  setTeamAskRouteForTest('request');
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'super-member-work-')));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  process.env.DREAMCONTEXT_DESKTOP = '1';
  resetWindowControl();
  resetSuperIndex();
  _resetSuperInbox();
  _resetChatRegistry();
  setMemberGateForTest(null);
  setWaitingPidsForTest(() => new Set());
  wireSuperInbox();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: MAIN, enabled: true }));
  createAgent(root, { slug: 'rota', title: 'Rota', prompt: 'You keep the routes.' }, { approve: { now: new Date() } });
  shells = [];
  labels = {};
  delivered = [];
  // Main's job gives the member its session; its own inbox takes it as a turn.
  await askRota(JOB);
  session = (await rota()).session as string;
  openChat();
  await arrived(0);
});
afterEach(async () => {
  await _superInboxDrained();
  setTeamAskRouteForTest(null);
  setMemberGateForTest(null);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const handBack = (words: string) => writeSuper(root, 'm:rota', (s) => { for (const q of s.queue) if ((q.kind === 'request' || q.kind === 'thread-job') && [q.brief, q.owner?.own, q.text].includes(words)) { q.state = 'done'; q.doneAt = Date.now(); } });

describe('open jobs and what waits behind them', () => {
  it('a second job arrives: both are rows, and what waits names a job only when one is open', async () => {
    start('b1');
    await endTurn();
    const wait = 'q-wait-00000001';
    const queueOne = () => writeSuper(root, 'm:rota', (s) => { s.queue.push({ id: wait, sessionId: session, kind: 'thread-job', state: 'pending', createdAt: Date.now(), thread: { ref: 'acme:rota:2026-12-26T09:01:00.000Z', handoff: 'hw', intent: 'job' }, text: 'And a filter' }); });
    const drop = () => writeSuper(root, 'm:rota', (s) => { s.queue = s.queue.filter((q) => q.id !== wait); });
    await queueOne();
    expect(await rows()).toEqual([['And a filter', 'waits', JOB], [JOB, 'background']]);
    await drop();
    await post('Add Show more');
    await queueOne();
    expect(await rows()).toEqual([['Add Show more', undefined], ['And a filter', 'waits'], [JOB, 'background']]);
  });

  it('a message that still waits is not open: a test started meanwhile is the running job\'s', async () => {
    await writeSuper(root, 'm:rota', (s) => { s.queue.push({ id: 'q-wait-00000002', sessionId: session, kind: 'thread-job', state: 'pending', createdAt: Date.now(), thread: { ref: REF, handoff: 'hw', intent: 'job' }, text: 'And a filter' }); });
    start('b1');
    expect(await rows()).toEqual([['And a filter', 'waits', JOB], [JOB, 'background']]);
  });

  it('the step in line is said on the job, or on the test, it belongs to', async () => {
    start('b1');
    await endTurn();
    await post('Add Show more');
    h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'dreamcontext builder heavy -- npm test', run_in_background: true } }] } });
    start('b2', 'Test Show more');
    h.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: b2. Output is being written to: /nowhere/b2.output' }] } });
    noteHeavyStep(session, { at: Date.now(), what: 'npm test', pid: 77, shells: [['zsh -c dreamcontext builder heavy -- npm test']] });
    setWaitingPidsForTest(() => new Set([77]));
    expect(await rows()).toEqual([['Add Show more', undefined], [JOB, 'background'], ['Test Show more', 'queue']]);
    close('b1');
    noteHeavyStep(session, { at: Date.now(), what: 'npm test', pid: 77, shells: [['zsh -c dreamcontext builder heavy -- npm test']] });
    await handBack(JOB);
    start('b3', 'dreamcontext builder heavy -- npx vitest');
    noteHeavyStep(session, { at: Date.now(), what: 'npm test', pid: 77, shells: [['a'], ['b']] });
    expect(await rows()).toEqual([['Add Show more', 'queue'], ['Test Show more', 'queue']]);
  });

  it('a job main took back is no row; its test, still running, is one of its own', async () => {
    const id = (await rota()).queue.find((q) => q.kind === 'request')?.id as string;
    start('b1');
    await endTurn();
    await writeSuper(root, 'm:rota', (s) => { s.queue.push({ id: 'q-cancel-0000001', sessionId: session, kind: 'reply', state: 'done', createdAt: Date.now(), workOrigin: `main:${id}`, cancels: true, text: 'stop' }); });
    expect(await rows()).toEqual([['npm test b1', 'background']]);
  });

  it('a server left running is no work; a chat that is gone runs no test, its open job stays', async () => {
    start('dev', 'Start dev server');
    await endTurn();
    expect(await rows()).toEqual([[JOB, undefined]]);
    start('b1');
    await handBack(JOB);
    expect(await rows()).toEqual([['npm test b1', 'background']]);
    h.exited();
    expect(await rows()).toEqual([]);
  });
});

/**
 * One rule, in every order. `J` is main's job, `P` / `S` more jobs, `Q` / `R` his chat messages:
 * each a row from the moment it is handed over until it is closed or answered. `~` = a test runs
 * for it. `[t2]` = a test under its own name: when it started no job or several were open, or its
 * job closed since.
 */
const Q = 'How is it going?';
const R = 'Is it nearly done?';
const P = 'Add Show more';
const S = 'Fix the filter';
const NAMES: Record<string, string> = { J: JOB, Q, R, P, S };
const STEPS = {
  't1 starts': () => start('t1'), 't1 ends': () => close('t1'),
  't2 starts': () => start('t2'), 't2 ends': () => close('t2'),
  't3 starts': () => start('t3'), 't3 ends': () => close('t3'),
  // Two tests nothing but their ids tells apart.
  'same words 1 starts': () => start('t1', 'Run tests'), 'same words 2 starts': () => start('t2', 'Run tests'), 'same words 3 starts': () => start('t3', 'Run tests'),
  'member stops t1': () => stop('t1'),
  'turn ends': () => endTurn(),
  'wake': () => wake(),
  'usage limit': async () => { h.markLimited(); await endTurn(); },
  'continue': () => { h.userSent('continue'); superOwnerSpoke(session, Date.now(), [], [], false, false, 'continue'); },
  'server restarts': () => restartServer(),
  'Q': () => he(Q), 'R': () => he(R),
  'Q into the turn': () => he(Q, true),
  'Q answered': () => answers(Q), 'R answered': () => answers(R),
  'P': () => post(P), 'S': () => post(S, 'acme:rota:2026-12-26T09:05:00.000Z'),
  'P answered': () => answerThreadJob(root, 'm:rota', REF),
  'J closed': () => handBack(JOB), 'P closed': () => handBack(P), 'S closed': () => handBack(S),
} satisfies Record<string, () => unknown>;
type Order = [name: string, steps: Array<[step: keyof typeof STEPS, rows: string]>];
const ORDERS: Order[] = [
  ['one job: its test ends, is read, runs again; open until it is closed', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['t1 ends', 'J'], ['wake', 'J'], ['t2 starts', 'J~'], ['turn ends', 'J~'], ['t2 ends', 'J'], ['wake', 'J'], ['J closed', ''], ['turn ends', '']]],
  ['the new test starts before the old one ends', [
    ['t1 starts', 'J~'], ['t2 starts', 'J~'], ['t1 ends', 'J~'], ['turn ends', 'J~'], ['t2 ends', 'J']]],
  ['a question comes between, the test starts again before it is answered', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['Q', 'J~ Q'], ['t1 ends', 'J Q'], ['t2 starts', 'J Q [t2]'], ['Q answered', 'J [t2]'], ['turn ends', 'J [t2]'], ['t2 ends', 'J']]],
  ['the same, after it is answered', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['Q', 'J~ Q'], ['Q answered', 'J~'], ['t1 ends', 'J'], ['t2 starts', 'J~'], ['turn ends', 'J~'], ['t2 ends', 'J']]],
  ['the same, the new test starts while the old one runs', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['Q', 'J~ Q'], ['t2 starts', 'J~ Q [t2]'], ['t1 ends', 'J Q [t2]'], ['Q answered', 'J [t2]'], ['turn ends', 'J [t2]'], ['t2 ends', 'J']]],
  ['the test ended before he asks', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['t1 ends', 'J'], ['Q', 'J Q'], ['t2 starts', 'J Q [t2]'], ['Q answered', 'J [t2]'], ['turn ends', 'J [t2]'], ['t2 ends', 'J']]],
  ['the question comes after the restart', [
    ['t1 starts', 'J~'], ['t1 ends', 'J'], ['t2 starts', 'J~'], ['turn ends', 'J~'], ['Q', 'J~ Q'], ['Q answered', 'J~'], ['turn ends', 'J~'], ['t2 ends', 'J']]],
  ['the member stops the test in the turn of his question and starts it again', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['Q', 'J~ Q'], ['member stops t1', 'J Q'], ['t2 starts', 'J Q [t2]'], ['Q answered', 'J [t2]'], ['t2 ends', 'J']]],
  ['his question is written into the running turn', [
    ['t1 starts', 'J~'], ['Q into the turn', 'J~ Q'], ['t1 ends', 'J Q'], ['t2 starts', 'J Q [t2]'], ['Q answered', 'J [t2]'], ['turn ends', 'J [t2]'], ['t2 ends', 'J']]],
  ['two questions, one after the other', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['Q', 'J~ Q'], ['Q answered', 'J~'], ['turn ends', 'J~'], ['R', 'J~ R'], ['t1 ends', 'J R'], ['t2 starts', 'J R [t2]'], ['R answered', 'J [t2]'], ['turn ends', 'J [t2]'], ['t2 ends', 'J']]],
  ['his chat message is the job: its test starts after the other job\'s ended in the same turn and that job closed', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['Q', 'J~ Q'], ['t1 ends', 'J Q'], ['J closed', 'Q'], ['t2 starts', 'Q~'], ['Q answered', '[t2]'], ['turn ends', '[t2]'], ['t2 ends', ''], ['wake', ''], ['turn ends', '']]],
  ['the same, the other job still open', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['Q', 'J~ Q'], ['t1 ends', 'J Q'], ['t2 starts', 'J Q [t2]'], ['Q answered', 'J [t2]'], ['J closed', '[t2]'], ['turn ends', '[t2]'], ['t2 ends', '']]],
  ['handed back with its test still running: the test keeps its own row', [
    ['t1 starts', 'J~'], ['J closed', '[t1]'], ['turn ends', '[t1]'], ['Q', 'Q [t1]'], ['Q answered', '[t1]'], ['turn ends', '[t1]'], ['t1 ends', ''], ['wake', ''], ['turn ends', '']]],
  ['a test started with no job open stays its own when one arrives', [
    ['J closed', ''], ['t1 starts', '[t1]'], ['turn ends', '[t1]'], ['P', 'P [t1]'], ['t2 starts', 'P~ [t1]'], ['t1 ends', 'P~'], ['P answered', '[t2]'], ['t2 ends', '']]],
  ['three jobs one after the other, each test ends in its turn: the list is empty', [
    ['t1 starts', 'J~'], ['t1 ends', 'J'], ['J closed', ''], ['turn ends', ''], ['P', 'P'], ['t2 starts', 'P~'], ['t2 ends', 'P'], ['P closed', ''], ['turn ends', ''],
    ['S', 'S'], ['t3 starts', 'S~'], ['t3 ends', 'S'], ['S closed', ''], ['turn ends', '']]],
  ['three jobs one after the other, the old test runs while the next job starts its own', [
    ['t1 starts', 'J~'], ['J closed', '[t1]'], ['turn ends', '[t1]'], ['P', 'P [t1]'], ['t2 starts', 'P~ [t1]'], ['t1 ends', 'P~'], ['P closed', '[t2]'], ['turn ends', '[t2]'],
    ['S', 'S [t2]'], ['t3 starts', 'S~ [t2]'], ['t2 ends', 'S~'], ['S closed', '[t3]'], ['turn ends', '[t3]'], ['t3 ends', ''], ['wake', ''], ['turn ends', '']]],
  ['two tests side by side: J\'s starts again, then P\'s ends in the same turn', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['P', 'J~ P'], ['t2 starts', 'J~ P [t2]'], ['P closed', 'J~ [t2]'], ['turn ends', 'J~ [t2]'], ['t1 ends', 'J [t2]'], ['wake', 'J [t2]'],
    ['t3 starts', 'J~ [t2]'], ['t2 ends', 'J~'], ['turn ends', 'J~'], ['J closed', '[t3]'], ['t3 ends', '']]],
  ['the same, P\'s ends before J\'s starts again', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['P', 'J~ P'], ['t2 starts', 'J~ P [t2]'], ['P closed', 'J~ [t2]'], ['turn ends', 'J~ [t2]'], ['t1 ends', 'J [t2]'], ['wake', 'J [t2]'],
    ['t2 ends', 'J'], ['t3 starts', 'J~'], ['turn ends', 'J~'], ['t3 ends', 'J']]],
  ['two tests with the same words: only the ids count', [
    ['same words 1 starts', 'J~'], ['turn ends', 'J~'], ['P', 'J~ P'], ['same words 2 starts', 'J~ P [Run tests]'], ['turn ends', 'J~ P [Run tests]'], ['t1 ends', 'J P [Run tests]'], ['t2 ends', 'J P'],
    ['wake', 'J P'], ['J closed', 'P'], ['same words 3 starts', 'P~'], ['turn ends', 'P~'], ['P closed', '[Run tests]'], ['t3 ends', '']]],
  ['a usage limit, then it goes on: the closed job does not come back', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['P', 'J~ P'], ['t1 ends', 'J P'], ['J closed', 'P'], ['usage limit', 'P'], ['continue', 'P'], ['t2 starts', 'P~'], ['turn ends', 'P~'], ['t2 ends', 'P'], ['wake', 'P'], ['P closed', '']]],
  ['the server starts again: the tests died with it, the open jobs are read from the record', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['server restarts', 'J'], ['t2 starts', 'J~'], ['J closed', '[t2]'], ['server restarts', '']]],
  ['the server starts again with two jobs open', [
    ['t1 starts', 'J~'], ['turn ends', 'J~'], ['P', 'J~ P'], ['server restarts', 'J P'], ['t2 starts', 'J P [t2]'], ['J closed', 'P [t2]'], ['t3 starts', 'P~ [t2]']]],
];

describe('in every order: an open job is a row, a test is the one open job\'s or its own', () => {
  const state = async () => (await rows()).map(([title, step]) => {
    const job = Object.keys(NAMES).find((k) => NAMES[k] === title);
    return job ? `${job}${step === 'background' ? '~' : step ?? ''}` : `[${String(title).replace('npm test ', '')}]${step === 'background' ? '' : step ?? ''}`;
  }).sort((a, b) => Number(a[0] === '[') - Number(b[0] === '[') || (a < b ? -1 : 1)).join(' ');
  it.each(ORDERS)('%s', async (_name, steps) => {
    const seen: string[] = [];
    for (const [step] of steps) { await STEPS[step](); seen.push(`${step}: ${await state()}`); }
    expect(seen).toEqual(steps.map(([step, want]) => `${step}: ${want}`));
  });
});

describe('his chat message', () => {
  it('waits half a minute for its row, but a test that runs for it shows at once', async () => {
    await handBack(JOB);
    await endTurn();
    await he(Q);
    const now = async () => (await _superInboxDrained(), runningWork(root, await rota())).map((r) => [r.title, r.step]);
    expect(await now()).toEqual([]);
    start('t1');
    expect(await now()).toEqual([[Q, 'background']]);
    expect(await rows()).toEqual([[Q, 'background']]);
  });

  // The bridge does not wait for the record: the member can start a test before his message is in it.
  it('counts as open for a test that starts before it is written down', async () => {
    start('t1');
    await endTurn();
    void he(Q);
    start('t2');
    expect(await rows()).toEqual([[JOB, 'background'], [Q, undefined], ['npm test t2', 'background']]);
  });

  it('is the one open job of a test that starts before it is written down', async () => {
    await handBack(JOB);
    await endTurn();
    void he(Q);
    start('t1');
    expect(await rows()).toEqual([[Q, 'background']]);
  });

  // Only its row goes: the message stays unanswered in the record.
  const unanswered = async () => (await rota()).owed?.filter((d) => d.kind === 'msg' && !d.closed).length;
  /** The turn ends, and so does each reminder of the unanswered message the server then writes. */
  async function comesToRest() {
    for (let n = -1; n !== delivered.length;) { n = delivered.length; await endTurn(); }
    expect(delivered.at(-1)).toContain('[super owed');
    expect(getChat(session)?.status).toBe('idle');
  }

  it('he stops the turn: the row goes', async () => {
    await handBack(JOB);
    await endTurn();
    await he(Q);
    expect(await rows()).toEqual([[Q, undefined]]);
    h.interrupted();
    await endTurn();
    expect(await rows()).toEqual([]);
    expect(await unanswered()).toBe(1);
  });

  it('the member answers without the mark: the row goes', async () => {
    await handBack(JOB);
    await endTurn();
    await he(Q);
    await superSaid(session, 'It goes well.');
    expect(await rows()).toEqual([[Q, undefined]]);
    await comesToRest();
    expect(await rows()).toEqual([]);
    expect(await unanswered()).toBe(1);
  });

  it('it stays while a test of its own runs, and goes when that ends', async () => {
    await handBack(JOB);
    await endTurn();
    await he(Q);
    start('t1');
    await comesToRest();
    expect(await rows()).toEqual([[Q, 'background']]);
    close('t1');
    expect(await rows()).toEqual([]);
  });
});
