/**
 * A member carries several jobs at once, and each stays on its Agenda as long as it runs
 * (src/lib/super/member-work.ts). Everything here goes the real way: main's `team ask`, a post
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
import { _resetChatRegistry, noteHeavyStep, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { emptySuperState, msgRef } from '../../src/lib/super/types.js';
import { noteMadeFor, resetMemberWork, turnWorkOf } from '../../src/lib/super/member-work.js';
import { TURN_ROW_MS, runningWork, setWaitingPidsForTest } from '../../src/lib/super/running-work.js';
import {
  _resetSuperInbox, _superInboxDrained, answerThreadJob, attachSuperInbox, enqueueThreadJob, noteSuperOwnerMsg, pumpSuper, setMemberGateForTest, superOwnerOwes, superOwnerSpoke, superSaid, superTurnEnded, wireSuperInbox, writeSuper,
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
const rows = async () => runningWork(root, await rota(), Date.now() + TURN_ROW_MS + 1000)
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
  h = registerChat({ sessionId: session, conversationId: null, vault: 'acme', mode: 'super' });
  h.userSent('');
  h.observe({ type: 'result' });
  attachSuperInbox({ id: 'in-1', sessionId: session, attached: () => true, idle: () => true, deliver: async (text) => { h.userSent(text); delivered.push(text); return true; } } as SuperInbox);
  await arrived(0);
});
afterEach(async () => {
  await _superInboxDrained();
  setTeamAskRouteForTest(null);
  setMemberGateForTest(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('a job whose test runs stays on the list, whatever reaches the member next', () => {
  it('he asks "How is it going?": the job stays through his turn, after it, and in the wake turn', async () => {
    expect(await rows()).toEqual([[JOB, undefined]]);
    start('b1');
    await endTurn();
    expect(await rows()).toEqual([[JOB, 'background']]);
    await he('How is it going?');
    expect(await rows()).toEqual([[JOB, 'background'], ['How is it going?', undefined]]);
    await answers('How is it going?');
    await endTurn();
    // Answered, and nothing runs for it: only the job.
    expect(await rows()).toEqual([[JOB, 'background']]);
    close('b1');
    wake();
    expect(await rows()).toEqual([[JOB, undefined]]);
    await endTurn();
    expect(await rows()).toEqual([]);
  });

  it('a second job arrives: both are rows and a third waits behind; the second closing leaves the first', async () => {
    start('b1');
    await endTurn();
    await post('Add Show more');
    start('b2');
    const third = 'q-wait-00000001';
    await writeSuper(root, 'm:rota', (s) => { s.queue.push({ id: third, sessionId: session, kind: 'thread-job', state: 'pending', createdAt: Date.now(), thread: { ref: 'acme:rota:2026-12-26T09:01:00.000Z', handoff: 'hw', intent: 'job' }, text: 'And a filter' }); });
    expect(await rows()).toEqual([['Add Show more', undefined], ['And a filter', 'waits', 'Add Show more'], [JOB, 'background']]);
    await writeSuper(root, 'm:rota', (s) => { s.queue = s.queue.filter((q) => q.id !== third); });
    // It answers under the post while that job's test runs: answered is not finished.
    await answerThreadJob(root, 'm:rota', REF);
    await endTurn();
    expect(await rows()).toEqual([['Add Show more', 'background'], [JOB, 'background']]);
    close('b2');
    // Ended, and its result not read yet.
    expect(await rows()).toEqual([['Add Show more', 'background'], [JOB, 'background']]);
    wake();
    await endTurn();
    expect(await rows()).toEqual([[JOB, 'background']]);
    // The first job's own wake is about the first job.
    close('b1');
    wake();
    expect(await rows()).toEqual([[JOB, undefined]]);
  });

  it('the step in line is said on the job it belongs to', async () => {
    start('b1');
    await endTurn();
    await post('Add Show more');
    h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'dreamcontext builder heavy -- npm test', run_in_background: true } }] } });
    start('b2');
    h.observe({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: b2. Output is being written to: /nowhere/b2.output' }] } });
    await endTurn();
    noteHeavyStep(session, { at: Date.now(), what: 'npm test', pid: 77, shells: [['zsh -c dreamcontext builder heavy -- npm test']] });
    setWaitingPidsForTest(() => new Set([77]));
    expect(await rows()).toEqual([['Add Show more', 'queue'], [JOB, 'background']]);
  });

  it('handed back with its test still running it stays; cancelled it is none', async () => {
    const id = (await rota()).queue.find((q) => q.kind === 'request')?.id as string;
    start('b1');
    await writeSuper(root, 'm:rota', (s) => { const q = s.queue.find((x) => x.id === id); if (q) { q.state = 'done'; q.doneAt = Date.now(); } });
    await endTurn();
    expect(await rows()).toEqual([[JOB, 'background']]);
    await writeSuper(root, 'm:rota', (s) => { s.queue.push({ id: 'q-cancel-0000001', sessionId: session, kind: 'reply', state: 'done', createdAt: Date.now(), workOrigin: `main:${id}`, cancels: true, text: 'stop' }); });
    expect(await rows()).toEqual([]);
  });
});

/**
 * One rule, in every order: a job is on the list from its test's start until that test ended and
 * its result was read. `J` is the job, `Q` / `R` his questions, `P` / `S` more jobs; `~` = its turn is
 * over and its work still runs or its result still waits. Each order runs twice: the job still
 * open, and the job already handed back, where only the rule keeps it on the list.
 */
const Q = 'How is it going?';
const R = 'Is it nearly done?';
const P = 'Add Show more';
const S = 'Fix the filter';
const NAMES: Record<string, string> = { J: JOB, Q, R, P, S };
const handBack = (words: string) => writeSuper(root, 'm:rota', (s) => { for (const q of s.queue) if ((q.kind === 'request' || q.kind === 'thread-job') && [q.brief, q.owner?.own, q.text].includes(words)) { q.state = 'done'; q.doneAt = Date.now(); } });
const STEPS: Record<string, () => unknown> = {
  'test starts': () => start('t1'),
  'test ends': () => close('t1'),
  'test restarts': () => start('t2'),
  'second test ends': () => close('t2'),
  'member stops the test': () => stop('t1'),
  'turn ends': () => endTurn(),
  'wake': () => wake(),
  'he asks Q': () => he(Q),
  'he asks R': () => he(R),
  'he writes Q into the turn': () => he(Q, true),
  'Q answered': () => answers(Q),
  'R answered': () => answers(R),
  'P arrives': () => post(P),
  'P answered': () => answerThreadJob(root, 'm:rota', REF),
  'S arrives': () => post(S, 'acme:rota:2026-12-26T09:05:00.000Z'),
  'third test starts': () => start('t3'),
  'third test ends': () => close('t3'),
  'J test A starts': () => start('t1', 'npx vitest run a'),
  'P test B starts': () => start('t2', 'npx vitest run b'),
  'test A runs again': () => start('t3', 'npx vitest run a'),
  'test B runs again': () => start('t4', 'npx vitest run b'),
  'fourth test ends': () => close('t4'),
  'J handed back': () => handBack(JOB),
  'P handed back': () => handBack(P),
  'S handed back': () => handBack(S),
};
/** `ifOpen`: the rows when the job is still open and that differs. */
type Order = [name: string, steps: Array<[step: keyof typeof STEPS & string, rows: string, ifOpen?: string]>];
/** J's test and P's test run at once; P is already handed back. */
const sideBySide = (first: string, second: string): Order[1] => [
  [first, 'J'], ['turn ends', 'J~'], ['P arrives', 'J~ P'], [second, 'J~ P'], ['P handed back', 'J~ P'], ['turn ends', 'J~ P~'],
];
const SIDE_BY_SIDE = sideBySide('test starts', 'test restarts');
const NAMED_SIDE_BY_SIDE = sideBySide('J test A starts', 'P test B starts');
const ORDERS: Order[] = [
  // At its end an open job nobody closed is reminded of (`event=nudge`): a turn about it again.
  ['ends while idle, read in its own turn, restarted there', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['test ends', 'J~'], ['wake', 'J'], ['test restarts', 'J'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '', 'J']]],
  ['question, end, restart (all in the turn of his question)', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['he asks Q', 'J~ Q'], ['test ends', 'J Q'], ['test restarts', 'J Q'], ['Q answered', 'J'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['question answered first, then end, then restart', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['he asks Q', 'J~ Q'], ['Q answered', 'J~ Q'], ['test ends', 'J'], ['test restarts', 'J'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['question, restart, end (the new test starts before the old one ends)', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['he asks Q', 'J~ Q'], ['test restarts', 'J~ Q'], ['test ends', 'J Q'], ['Q answered', 'J'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['end, question, restart (his question opens the turn that reads the result)', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['test ends', 'J~'], ['he asks Q', 'J Q'], ['test restarts', 'J Q'], ['Q answered', 'J'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['end, restart, question', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['test ends', 'J~'], ['wake', 'J'], ['test restarts', 'J'], ['turn ends', 'J~'],
    ['he asks Q', 'J~ Q'], ['Q answered', 'J~ Q'], ['turn ends', 'J~'], ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['restart, end, question', [
    ['test starts', 'J'], ['test restarts', 'J'], ['test ends', 'J'], ['turn ends', 'J~'], ['he asks Q', 'J~ Q'], ['Q answered', 'J~ Q'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['the member stops the test in the turn of his question and starts it again', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['he asks Q', 'J~ Q'], ['member stops the test', 'J Q'], ['test restarts', 'J Q'], ['Q answered', 'J'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['his question is written into the running turn', [
    ['test starts', 'J'], ['he writes Q into the turn', 'J Q'], ['test ends', 'J Q'], ['test restarts', 'J Q'], ['Q answered', 'J'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['two questions, the test ends in the second', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['he asks Q', 'J~ Q'], ['Q answered', 'J~ Q'], ['turn ends', 'J~'], ['he asks R', 'J~ R'], ['test ends', 'J R'],
    ['test restarts', 'J R'], ['R answered', 'J'], ['turn ends', 'J~'], ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['the test ends in the turn of a second job and is started again there', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['P arrives', 'J~ P'], ['test ends', 'J P'], ['test restarts', 'J P'], ['P answered', 'J P'], ['turn ends', 'P~', 'J~ P~'],
    ['second test ends', 'P~', 'J~ P~'], ['wake', 'P', 'J P'], ['turn ends', '']]],
  ['the test ends in his turn and nothing is started again: read there', [
    ['test starts', 'J'], ['turn ends', 'J~'], ['he asks Q', 'J~ Q'], ['test ends', 'J Q'], ['Q answered', 'J'], ['turn ends', ''], ['wake', 'J'], ['turn ends', '']]],
  ['three jobs end one after the other, each test read in its own turn: the list is empty', [
    ['test starts', 'J'], ['test ends', 'J'], ['J handed back', 'J'], ['turn ends', ''],
    ['P arrives', 'P'], ['test restarts', 'P'], ['second test ends', 'P'], ['P handed back', 'P'], ['turn ends', ''],
    ['S arrives', 'S'], ['third test starts', 'S'], ['third test ends', 'S'], ['S handed back', 'S'], ['turn ends', '']]],
  ['three jobs end one after the other, each test ends while idle: the list is empty', [
    ['test starts', 'J'], ['J handed back', 'J'], ['turn ends', 'J~'], ['test ends', 'J~'], ['P arrives', 'J P'], ['test restarts', 'J P'], ['P handed back', 'J P'],
    ['turn ends', 'P~'], ['second test ends', 'P~'], ['S arrives', 'P S'], ['third test starts', 'P S'], ['S handed back', 'P S'], ['turn ends', 'S~'],
    ['third test ends', 'S~'], ['wake', 'S'], ['turn ends', '']]],
  ['one ends, the next one starts its own test: one row', [
    ['test starts', 'J'], ['test ends', 'J'], ['J handed back', 'J'], ['turn ends', ''], ['P arrives', 'P'], ['test restarts', 'P'], ['turn ends', 'P~'],
    ['second test ends', 'P~'], ['wake', 'P'], ['P handed back', 'P'], ['turn ends', '']]],
  ['one ends and he asks something else: only his question', [
    ['test starts', 'J'], ['test ends', 'J'], ['J handed back', 'J'], ['turn ends', ''], ['he asks Q', 'Q'], ['Q answered', 'Q'], ['turn ends', '']]],
  ['in one turn one test ends and the other stays open', [
    ['test starts', 'J'], ['test restarts', 'J'], ['test ends', 'J'], ['J handed back', 'J'], ['turn ends', 'J~'], ['P arrives', 'J~ P'], ['P handed back', 'J~ P'], ['turn ends', 'J~'],
    ['second test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['a second job\'s test ends in its turn while the first one\'s stays open', [
    ['test starts', 'J'], ['J handed back', 'J'], ['turn ends', 'J~'], ['P arrives', 'J~ P'], ['test restarts', 'J~ P'], ['second test ends', 'J~ P'], ['P handed back', 'J~ P'], ['turn ends', 'J~'],
    ['test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['two tests side by side: J\'s starts again in its wake turn, then P\'s ends there', [
    ...SIDE_BY_SIDE, ['test ends', 'J~ P~'], ['wake', 'J P~'], ['third test starts', 'J P~'], ['second test ends', 'J P'], ['turn ends', 'J~'],
    ['S arrives', 'J~ S'], ['S handed back', 'J~ S'], ['turn ends', 'J~'], ['he asks Q', 'J~ Q'], ['Q answered', 'J~ Q'], ['turn ends', 'J~'],
    ['third test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['the same in the turn of his question', [
    ...SIDE_BY_SIDE, ['he asks Q', 'J~ P~ Q'], ['test ends', 'J P~ Q'], ['third test starts', 'J P~ Q'], ['second test ends', 'J P Q'], ['Q answered', 'J P'], ['turn ends', 'J~'],
    ['third test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['P\'s test ends in J\'s wake turn before J\'s starts again', [
    ...SIDE_BY_SIDE, ['test ends', 'J~ P~'], ['wake', 'J P~'], ['second test ends', 'J P'], ['third test starts', 'J P'], ['turn ends', 'J~'],
    ['third test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['the same, and it is P\'s test that runs again: P stays, J goes', [
    ...NAMED_SIDE_BY_SIDE, ['test ends', 'J~ P~'], ['wake', 'J P~'], ['second test ends', 'J P'], ['test B runs again', 'J P'], ['turn ends', 'P~', 'J~ P~'],
    ['fourth test ends', 'P~', 'J~ P~'], ['wake', 'P', 'J P'], ['turn ends', '']]],
  ['both end while idle, one turn reads both, only J\'s runs again', [
    ...NAMED_SIDE_BY_SIDE, ['test ends', 'J~ P~'], ['second test ends', 'J~ P~'], ['wake', 'J P'], ['test A runs again', 'J P'], ['turn ends', 'J~'],
    ['third test ends', 'J~'], ['wake', 'J'], ['turn ends', '']]],
  ['both run again in the turn of his question, before the old ones end: each keeps its own', [
    ...NAMED_SIDE_BY_SIDE, ['he asks Q', 'J~ P~ Q'], ['test A runs again', 'J~ P~ Q'], ['test B runs again', 'J~ P~ Q'], ['test ends', 'J P~ Q'], ['second test ends', 'J P Q'],
    ['Q answered', 'J P'], ['turn ends', 'J~ P~'], ['third test ends', 'J~ P~'], ['wake', 'J P~'], ['turn ends', 'P~', 'J~ P~'], ['fourth test ends', 'P~', 'J~ P~'], ['wake', 'P', 'J P'], ['turn ends', '']]],
];

describe('test ends, a question comes, the test is started again: in every order the job keeps its row', () => {
  const state = async () => (await rows()).map(([title, step]) => `${Object.keys(NAMES).find((k) => NAMES[k] === title) ?? title}${step === 'background' ? '~' : step ?? ''}`).sort().join(' ');
  for (const handedBack of [false, true]) {
    it.each(ORDERS)(`${handedBack ? 'handed back' : 'still open'}: %s`, async (_name, steps) => {
      if (handedBack) await writeSuper(root, 'm:rota', (s) => { for (const q of s.queue) if (q.kind === 'request') { q.state = 'done'; q.doneAt = Date.now(); } });
      const seen: string[] = [];
      for (const [step] of steps) { await STEPS[step](); seen.push(`${step}: ${await state()}`); }
      expect(seen).toEqual(steps.map(([step, want, ifOpen]) => `${step}: ${handedBack ? want : ifOpen ?? want}`));
    });
  }

  it('its result was read before he asks, and the job is still open: a restart in his turn is the job\'s', async () => {
    start('t1');
    await endTurn();
    close('t1');
    wake();
    await endTurn();
    // Main's reminder that the job is still open is a turn about it.
    expect(delivered.at(-1)).toContain('event=nudge');
    expect(await rows()).toEqual([[JOB, undefined]]);
    await endTurn();
    expect(await rows()).toEqual([]);
    await he(Q);
    start('t2');
    await answers(Q);
    await endTurn();
    expect((await rows()).map((r) => r[0])).toContain(JOB);
  });

  it('a server left running is no job\'s work', async () => {
    shells.push('dev');
    h.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'dev', task_type: 'local_bash', description: 'Start dev server' }] });
    await endTurn();
    expect(await rows()).toEqual([]);
  });

  it('a child sent a word during his question brings back its own job, not the answered question', async () => {
    await endTurn();
    await he('Fix the login');
    const kid = 'sess-kid-2';
    noteMadeFor(kid, turnWorkOf(session));
    await answers('Fix the login');
    await endTurn();
    await he(Q);
    noteMadeFor(kid, turnWorkOf(session));
    await answers(Q);
    await endTurn();
    const n = delivered.length;
    await writeSuper(root, 'm:rota', (s) => {
      s.children[kid] = { sessionId: kid, brief: 'Login fix', adopted: false, startedAt: Date.now(), row: 'done', rowAt: Date.now() };
      s.queue.push({ id: 'q-kid-00000002', sessionId: kid, kind: 'done', state: 'pending', createdAt: Date.now(), text: 'fixed' });
    });
    await pumpSuper(root, 'm:rota');
    await arrived(n);
    expect(await rows()).toEqual([['Fix the login', undefined]]);
  });
});

describe('a turn shows what it is about, and nothing else', () => {
  it('a message answered before is no row in a later turn of something else, nor in one that names nothing', async () => {
    await endTurn();
    await he('Make the list bigger');
    await answers('Make the list bigger');
    await endTurn();
    h.userSent('a turn that names nothing');
    expect(await rows()).toEqual([]);
    await endTurn();
    await post('Add Show more');
    expect(await rows()).toEqual([['Add Show more', undefined]]);
  });

  it('a child given out for his older message brings that one back, not his newest', async () => {
    await endTurn();
    await he('Fix the login');
    const kid = 'sess-kid-1';
    noteMadeFor(kid, turnWorkOf(session));
    await writeSuper(root, 'm:rota', (s) => { s.children[kid] = { sessionId: kid, brief: 'Login fix', adopted: false, startedAt: Date.now(), row: 'done', rowAt: Date.now() }; });
    await answers('Fix the login');
    await endTurn();
    await he('What time is it?');
    await answers('What time is it?');
    await endTurn();
    const n = delivered.length;
    await writeSuper(root, 'm:rota', (s) => { s.queue.push({ id: 'q-kid-00000001', sessionId: kid, kind: 'done', state: 'pending', createdAt: Date.now(), text: 'fixed' }); });
    await pumpSuper(root, 'm:rota');
    await arrived(n);
    expect(await rows()).toEqual([['Fix the login', undefined]]);
  });

  it('written into a running turn, his message joins the job; a server\'s continue goes on with both', async () => {
    await he('Also add a chart', true);
    expect(await rows()).toEqual([['Also add a chart', undefined], [JOB, undefined]]);
    h.markLimited();
    await endTurn();
    h.userSent('continue');
    superOwnerSpoke(session, Date.now(), [], [], false, false, 'continue');
    expect(await rows()).toEqual([['Also add a chart', undefined], [JOB, undefined]]);
  });

  it('his answer on a card goes on with the job the card was about', async () => {
    h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'Both funnels lose people at the price page. The web one loses twice as many.' }] } });
    const r = await verb(session, 'ask', { ask: { questions: [{ question: 'Which funnel goes first?', header: 'Funnel', options: [{ label: 'Web' }, { label: 'App' }], multiSelect: false }] }, for: 'owner', noShow: true });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const id = (await rota()).queue.find((q) => q.kind === 'ask')?.id as string;
    await endTurn();
    await he(`[super answer] item=${id}\nWeb`);
    expect(await rows()).toEqual([[JOB, undefined]]);
  });

  it('after a restart: the job the record still holds open', async () => {
    await endTurn();
    resetMemberWork();
    h.userSent('go on');
    expect(await rows()).toEqual([[JOB, undefined]]);
  });
});
