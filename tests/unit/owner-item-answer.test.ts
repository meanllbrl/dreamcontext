/**
 * One answer function for every surface (uye-bildirim K5, G4; plan criteria 6 and 7).
 *
 *  - `answerOwnerItem` per kind: a refused call allowed once (grant from the STORED item, one
 *    server turn into the live session, its input fenced as data), allowed while its chat is not
 *    running (the outbox, the item's own line), not needed; a member's own `super ask` answered
 *    from the desktop (his reply, marked his, in the member's queue: a cold member gets it when it
 *    attaches); a member Super's own permission answered through its own window (none: `no_window`);
 *  - a `member` mirror reaches the member's item, and closes with it;
 *  - first answer wins, the second is told so;
 *  - the phone answers questions and permissions only and never writes a grant;
 *  - the desktop route answers only behind the shell's owner key (`fromOwnerPage`).
 *
 * Scratch HOME (the grant store is machine-local) and vault; real registry, inbox and verbs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/owner-answer-home-`);
});

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry, registerChat, registerCrewHandle, registerRequestAnswerer, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, superKey } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperQueueItem } from '../../src/lib/super/types.js';
import {
  REWRITE_TURN_HEAD, _resetSuperInbox, _superInboxDrained, ownerItems, reofferDraft, setGrantEnvForTest, setMemberGateForTest, settleAllowedOnce, wireSuperInbox, writeSuper,
} from '../../src/lib/super/inbox.js';
import { cleanGrantOffer } from '../../src/lib/super/store.js';
import { ALLOWED_WAITING_TEXT, ALLOW_ONCE_SENTENCE, _resetOwnerAnswers, allowTurnText, answerOwnerItem, shownKeyOf } from '../../src/lib/super/answer.js';
import { readOutbox } from '../../src/lib/super/outbox.js';
import { teamJobStatus, teamLiveRows } from '../../src/lib/super/team.js';
import { consumeOnce, listGrants } from '../../src/lib/grants/store.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { handleSuperOwnerAnswer, handleSuperVerb, setTeamAskRouteForTest } from '../../src/server/routes/super.js';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { _resetDelegating } from '../../src/lib/super/delegating.js';
import { _resetOwnerQuestions } from '../../src/lib/super/owner-question.js';
import type { Resolver } from '../../src/lib/grants/eligible.js';
import type { OpenRequest, RequestResponse } from '../../src/lib/super/request-answer.js';

let dir: string;
let root: string;
const MAIN = 'sess-main-answer-1';
const KEY = 'c4'.repeat(32);

function req(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(body === undefined ? '' : JSON.stringify(body)); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  (out as unknown as { setHeader: () => void }).setHeader = () => {};
  return out;
}
const tokenFor = (sessionId: string, superId?: 'main' | `m:${string}`) =>
  mintWindowToken({ send: () => true, vault: 'acme', contextRoot: root, sessionId, mode: 'super', ...(superId ? { superId } : {}) }).token;
async function verb(token: string, name: string, body: Record<string, unknown> = {}) {
  const r = res();
  await handleSuperVerb(req(body, { 'x-dreamcontext-window-token': token }), r, { verb: name });
  return r;
}
const main = () => readSuperState(root);

/** What a surface drew for this item (its stored call: a refusal's fact, a permission's call, or
 *  their copy on a mirror), sent with an answer as every surface does (G2: consent matches display). */
async function shownFor(record: string, item: string): Promise<{ tool: string; input: string } | undefined> {
  const s = await readSuperState(root, record === 'main' ? undefined : `m:${record}`);
  const q = s.queue.find((x) => x.id === item);
  const r = q?.wait?.refusal;
  if (r) return { tool: r.tool, input: r.input };
  return q?.call ? { tool: q.call.tool, input: q.call.input } : undefined;
}
async function answerShown(at: string, req: Parameters<typeof answerOwnerItem>[1]): ReturnType<typeof answerOwnerItem> {
  const shown = await shownFor(req.record, req.item);
  return answerOwnerItem(at, { ...req, ...(shown ? { shown } : {}) });
}

const rota = () => readSuperState(root, 'm:rota');

const RESOLVER: Resolver = {
  which: (n) => (n === 'node' ? '/opt/fakebin/node' : null),
  realpath: (p) => p,
  isRegularFile: () => true,
  sha256: () => 'b'.repeat(64),
};

function crew(sessionId: string, mode = 'auto'): ChatHandle {
  const h = registerChat({ sessionId, conversationId: null, vault: 'acme', mode: 'super', crew: true, permissionMode: mode });
  h.userSent('go');
  return h;
}
function refuse(h: ChatHandle, command: string, id = 'toolu_r1'): void {
  h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  h.observe({
    type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'blocked' }] },
    tool_result_meta: [{ id, non_execution_kind: 'automode-blocked', permission_decision: { decision: 'reject', source: 'classifier', reason_type: 'classifier' } }],
  });
  h.observe({ type: 'result', subtype: 'success', is_error: false });
}

async function rotaSession(): Promise<string> {
  const r = await verb(tokenFor(MAIN), 'team-ask', { member: 'rota', text: 'Build the funnel report.', brief: 'report' });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return (await rota()).session as string;
}
/** Rota's own refused call: its own item, and the mirror in main. */
async function rotaRefused(command = 'node scripts/report.mjs'): Promise<{ session: string; item: SuperQueueItem; mirror: SuperQueueItem }> {
  const session = await rotaSession();
  refuse(crew(session), command);
  await _superInboxDrained();
  const item = (await rota()).queue.find((q) => q.own && q.kind === 'owner' && q.wait?.kind === 'refusal') as SuperQueueItem;
  const mirror = (await main()).queue.find((q) => q.kind === 'member' && q.answers === item?.id) as SuperQueueItem;
  expect(item).toBeTruthy();
  expect(mirror).toBeTruthy();
  return { session, item, mirror };
}

beforeEach(() => {
  setTeamAskRouteForTest('request');
  // The grant store lives under HOME, set once per file: each test starts with none of the last
  // test's grants (a leftover one-shot names another item and would answer for it).
  rmSync(join(process.env.HOME as string, '.dreamcontext', 'grants'), { recursive: true, force: true });
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'owner-answer-')));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  process.env.DREAMCONTEXT_DESKTOP = '1';
  resetWindowControl();
  resetSuperIndex();
  _resetSuperInbox();
  _resetChatRegistry();
  _resetDelegating();
  _resetOwnerQuestions();
  _resetOwnerAnswers();
  setMemberGateForTest(null);
  setGrantEnvForTest({ resolver: () => RESOLVER, roots: (p) => [p, '/tmp'] });
  wireSuperInbox();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: MAIN, enabled: true }));
  createAgent(root, { slug: 'rota', title: 'Rota Planner', prompt: 'You keep the routes.' }, { approve: { now: new Date() } });
});
afterEach(async () => {
  await _superInboxDrained();
  setTeamAskRouteForTest(null);
  setMemberGateForTest(null);
  setGrantEnvForTest({ resolver: null, roots: null });
  setOwnerKey(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('the server turn an Allow writes', () => {
  it('is the fixed sentence, the tool, and the input fenced as data that no backtick run can close', () => {
    const t = allowTurnText('Bash', 'node x.mjs ````evil````');
    expect(t).toContain(ALLOW_ONCE_SENTENCE);
    expect(t).toContain('Tool: Bash');
    expect(t).toContain('`````\nnode x.mjs ````evil````\n`````');
  });
});

/** Claude Code's built-in rm check, as 2.1.325 writes it (field 2026-11-15, Conor). */
const SAFETY_TEXT = 'Permission for this command was denied by a built-in Claude Code safety check, not by the user. The check stops removals that can delete far more than intended.';
function safetyRefuse(h: ChatHandle, command: string, id = 'toolu_s1'): void {
  h.observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  h.observe({
    type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: SAFETY_TEXT }] },
    tool_result_meta: [{ id, permission_decision: { decision: 'reject', source: 'config', reason_type: 'safetyCheck', circuit_breaker: 'dangerousRemoval' } }],
  });
  h.observe({ type: 'result', subtype: 'success', is_error: false });
}
const RM = 'ROOT=/tmp/x; rm -rf "$ROOT/home"';

describe('a call a built-in safety check refused (field 2026-11-15: Allow once pressed, nothing ran)', () => {
  async function safetyItem(): Promise<{ session: string; item: SuperQueueItem; mirror: SuperQueueItem }> {
    const session = await rotaSession();
    safetyRefuse(crew(session, 'bypassPermissions'), RM);
    await _superInboxDrained();
    const item = (await rota()).queue.find((q) => q.own && q.kind === 'owner' && q.wait?.kind === 'refusal') as SuperQueueItem;
    const mirror = (await main()).queue.find((q) => q.kind === 'member' && q.answers === item?.id) as SuperQueueItem;
    expect(item).toBeTruthy();
    expect(mirror).toBeTruthy();
    return { session, item, mirror };
  }

  it('an item allowed before the source existed (`unknown`, the check named in its reason) closes when refused again, never offered again', () => {
    const s = { ...emptySuperState(), session: MAIN, enabled: true };
    const q: SuperQueueItem = {
      id: 'q-old-1', sessionId: 'sess-c', kind: 'owner', state: 'escalated', createdAt: 1, allowed: 'once',
      wait: { kind: 'refusal', id: 'rf-1', refusal: { tool: 'Bash', input: RM, whole: true, source: 'unknown', reason: SAFETY_TEXT } },
    };
    s.queue.push(q);
    const out = reofferDraft(s, 'sess-c', new Set(['rf-1']), 2);
    expect(out).toEqual([{ old: 'q-old-1', next: '', rewrite: true }]);
    expect(s.queue).toHaveLength(1);
    expect(s.queue[0].state).toBe('done');
  });

  it('an allowed item whose call the Allow turn ran past (the moot predicate names it) closes, never offered again', () => {
    const s = { ...emptySuperState(), session: MAIN, enabled: true };
    s.queue.push({
      id: 'q-pass-1', sessionId: 'sess-c', kind: 'owner', state: 'escalated', createdAt: 1, allowed: 'once',
      wait: { kind: 'refusal', id: 'rf-p', refusal: { tool: 'Bash', input: 'node build.mjs', whole: true, source: 'classifier' } },
    });
    const out = reofferDraft(s, 'sess-c', new Set(['rf-p']), 2, undefined, (tool, input) => tool === 'Bash' && input === 'node build.mjs');
    expect(out).toEqual([{ old: 'q-pass-1', next: '', moot: true }]);
    expect(s.queue).toHaveLength(1);
    expect(s.queue[0].state).toBe('done');
  });

  it('the record keeps a rewrite offer with no size (else every surface would fall back to Allow once)', () => {
    expect(cleanGrantOffer({ sizes: [], rewrite: true, onceOnlyReason: 'x' })).toEqual({ sizes: [], rewrite: true, onceOnlyReason: 'x' });
    expect(cleanGrantOffer({ sizes: [] })).toBeUndefined();
  });
});

describe('first answer wins, at every size', () => {

  it('an always-rule on a permission is written only once its answer landed', async () => {
    const session = await rotaSession();
    crew(session, 'default').observe({ type: 'control_request', request_id: 'req-own-j', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'node scripts/report.mjs' }, tool_use_id: 'toolu_oj' } });
    await _superInboxDrained();
    const own = (await rota()).queue.find((q) => q.own && q.kind === 'permission') as SuperQueueItem;
    expect(own.offer?.sizes).toContain('job');
    // No window to answer through: the prompt is unanswered, so no rule may stand.
    expect(await answerShown(root, { record: 'rota', item: own.id, via: 'bar', answer: { kind: 'permission', behavior: 'allow', size: 'job' } }))
      .toMatchObject({ ok: false, error: 'no_window' });
    expect(listGrants()).toEqual([]);
  });
});

describe('a member\'s own question and permission', () => {
  it('its own `super ask` answered from the desktop: his reply, marked his, waits in its queue', async () => {
    const session = await rotaSession();
    const r = await verb(tokenFor(session, 'm:rota'), 'ask', { text: 'May I send the DM?', options: ['Send it', 'Do not send'], for: 'owner' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    await _superInboxDrained();
    const askId = (r.json.result as { item: string }).item;
    const mirror = (await main()).queue.find((q) => q.kind === 'member' && q.answers === askId) as SuperQueueItem;
    const a = await answerShown(root, { record: 'main', item: mirror.id, via: 'bar', answer: { kind: 'question', answers: { 'May I send the DM?': 'Send it' } } });
    expect(a).toEqual({ ok: true, outcome: 'answered' });
    const s = await rota();
    const reply = s.queue.find((q) => q.kind === 'reply' && q.answers === askId);
    expect(reply).toMatchObject({ workOrigin: 'owner', state: 'pending' });
    expect(reply?.text).toContain('Send it');
    // It left his list at once (first answer wins), and a second surface is told so.
    expect(ownerItems(s).map((q) => q.id)).not.toContain(askId);
    expect(await answerShown(root, { record: 'rota', item: askId, via: 'telegram', answer: { kind: 'ask', text: 'no' } }))
      .toMatchObject({ ok: false, error: 'already_answered' });
  });

  it('its own permission goes through its own window: none open, `no_window`', async () => {
    const session = await rotaSession();
    crew(session, 'default').observe({ type: 'control_request', request_id: 'req-own-p', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'node scripts/report.mjs' }, tool_use_id: 'toolu_op' } });
    await _superInboxDrained();
    const own = (await rota()).queue.find((q) => q.own && q.kind === 'permission') as SuperQueueItem;
    expect(await answerShown(root, { record: 'rota', item: own.id, via: 'bar', answer: { kind: 'permission', behavior: 'allow' } }))
      .toMatchObject({ ok: false, error: 'no_window' });
    // The phone may answer a permission, never with a grant size.
    expect(await answerShown(root, { record: 'rota', item: own.id, via: 'phone', answer: { kind: 'permission', behavior: 'allow', size: 'member' } }))
      .toMatchObject({ ok: false, error: 'not_offered' });
    expect(listGrants()).toEqual([]);
  });

  // Owner 2026-12-13: the Super ran headless with the app closed; its OWN question and permission
  // answered from the phone came back `no_window`. Its live process answers them, as a child's does.
  function liveProcess(session: string) {
    const written: Array<{ requestId: string } & RequestResponse> = [];
    const asks = new Map<string, OpenRequest>();
    const h = crew(session, 'default');
    const off = registerRequestAnswerer(session, (requestId, respond) => {
      const req = asks.get(requestId);
      const r = req ? respond(req) : null;
      if (!r) return false;
      written.push({ requestId, ...r });
      h.answered(requestId);
      return true;
    });
    const ask = (requestId: string, toolName: string, input: Record<string, unknown>): void => {
      asks.set(requestId, { toolName, input });
      h.observe({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: toolName, input, tool_use_id: `toolu_${requestId}` } });
    };
    return { written, off, ask };
  }

  it('NO window: its own permission, Allow and Deny from the phone, goes in through the server', async () => {
    const session = await rotaSession();
    const p = liveProcess(session);
    p.ask('req-own-a', 'Bash', { command: 'node scripts/report.mjs' });
    await _superInboxDrained();
    const own = (await rota()).queue.find((q) => q.own && q.kind === 'permission' && q.requestId === 'req-own-a') as SuperQueueItem;
    expect(await answerShown(root, { record: 'rota', item: own.id, via: 'phone', answer: { kind: 'permission', behavior: 'allow' } }))
      .toEqual({ ok: true, outcome: 'answered' });
    expect(p.written).toEqual([{ requestId: 'req-own-a', behavior: 'allow', updatedInput: { command: 'node scripts/report.mjs' } }]);
    p.ask('req-own-d', 'Bash', { command: 'node scripts/other.mjs' });
    await _superInboxDrained();
    const second = (await rota()).queue.find((q) => q.own && q.kind === 'permission' && q.requestId === 'req-own-d') as SuperQueueItem;
    expect(await answerShown(root, { record: 'rota', item: second.id, via: 'phone', answer: { kind: 'permission', behavior: 'deny' } }))
      .toEqual({ ok: true, outcome: 'answered' });
    expect(p.written[1]).toEqual({ requestId: 'req-own-d', behavior: 'deny', message: 'Denied by user.' });
    expect(listGrants()).toEqual([]);
    p.off();
  });

  it('NO window: its own question, a pick and his own words, goes in through the server', async () => {
    const session = await rotaSession();
    const p = liveProcess(session);
    const Q = { question: 'Which report first?', header: 'Report', multiSelect: false, options: [{ label: 'Funnel' }, { label: 'Revenue' }] };
    const Q2 = { question: 'Anything else?', header: 'Else', multiSelect: false, options: [{ label: 'No' }] };
    p.ask('req-own-q', 'AskUserQuestion', { questions: [Q, Q2] });
    await _superInboxDrained();
    const own = (await rota()).queue.find((q) => q.own && q.kind === 'question' && q.requestId === 'req-own-q') as SuperQueueItem;
    expect(own).toBeTruthy();
    const r = await answerShown(root, { record: 'rota', item: own.id, via: 'phone', answer: { kind: 'question', answers: { [Q.question]: 'Funnel', [Q2.question]: 'Also the churn table', 'Not a question': 'x' } } });
    expect(r).toEqual({ ok: true, outcome: 'answered' });
    expect(p.written).toHaveLength(1);
    expect(p.written[0]).toMatchObject({ requestId: 'req-own-q', behavior: 'allow' });
    const answers = (p.written[0] as { updatedInput: { answers: Record<string, string> } }).updatedInput.answers;
    expect(answers).toEqual({ [Q.question]: 'Funnel', [Q2.question]: 'Also the churn table' });
    expect((await rota()).queue.find((q) => q.id === own.id)?.state).toBe('done');
    p.off();
  });
});

describe("a member's one card reads its current job, never its first one (2026-11-11, kitup Turing)", () => {
  it('after a follow-up, the card line is the follow-up\'s, not the done root\'s', async () => {
    await rotaSession();
    // The first job ends with a result; the Super asks the member again on the same card.
    await writeSuper(root, 'm:rota', (s) => { for (const q of s.queue) if (q.kind === 'request') { q.state = 'done'; q.result = 'Old report filed.'; } });
    const again = await verb(tokenFor(MAIN), 'team-ask', { member: 'rota', text: 'Now the Q4 report.', brief: 'q4 report' });
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    await _superInboxDrained();
    const s = await main();
    const rootJob = s.team.find((j) => j.member === 'rota' && !j.followUpOf);
    expect(s.team.find((j) => j.followUpOf === rootJob?.id)).toBeTruthy();
    const row = teamLiveRows(root, s)?.[rootJob!.id];
    expect(row?.lastLine).toBe('q4 report');
    expect(row?.status).toBe('queued');
  });
});
