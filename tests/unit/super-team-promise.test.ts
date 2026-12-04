/**
 * uye-bekleme-haber (owner 2026-12-05, h-f_dreamcontext): main Super told Micheal "a child of mine
 * uploads the covers and pushes staging; I will give you the deploy result in a new message", and
 * nothing ever came: the promise lived only in main's text. `super team answer <item> --after
 * <child>` makes it a record:
 *
 *  - the answer links main's running child to the member's job (refused, nothing sent, for an
 *    unknown, finished or already linked child);
 *  - the member is told the result comes by itself and is never nudged while it waits;
 *  - when main hears that child's done (or stuck, or gone), the server writes the child's last reply
 *    into the member's queue on its request, once, and main's line says it already went;
 *  - the member's stage draws that turn as the Super Agent's block, with no screen change.
 *
 * Scratch HOME and vault only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-team-promise-home-`);
});

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry, getChat, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, sanitizeSuperState } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperState } from '../../src/lib/super/types.js';
import {
  AWAITS_MAIN_MAX_MS, PROMISED_LINE, PROMISE_RULE, REPLY_AFTER_LINE, REPLY_RESULT_LINE, TEAM_LINE, _resetSuperInbox, _superInboxDrained, attachSuperInbox,
  PROMISED_OWED_LINE, PROMISED_PARTIAL_LINE, REPLY_PARTIAL_LINE, sendPromisedResult, notStalledReason, promiseEnd, promisedResultText, pumpSuper, setMemberGateForTest, superBatchText, superEventText, superTurnEnded, takePromisedResults, wireSuperInbox, writeSuper,
  type SuperEventFrame, type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { handleSuperVerb, setTeamAskRouteForTest } from '../../src/server/routes/super.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { _resetDelegating } from '../../src/lib/super/delegating.js';
import { _resetOwnerQuestions } from '../../src/lib/super/owner-question.js';
import { succeedChild } from '../../src/lib/super/succession.js';
import type { ChatEntry } from '../../src/lib/assistant/chat-registry.js';
import { superRequestOf } from '../../dashboard/src/components/sleepy/super/superHandover.js';

let dir: string;
let root: string;
const MAIN = 'sess-main-1';
const CHILD = 'sess-child-cdn-0001';
const W = { timeout: 10_000 };

function req(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
const tokenFor = (sessionId: string, superId?: 'main' | `m:${string}`) =>
  mintWindowToken({ send: () => true, vault: 'acme', contextRoot: root, sessionId, mode: 'super', ...(superId ? { superId } : {}) }).token;
async function verb(token: string, name: string, body: Record<string, unknown> = {}) {
  const r = res();
  await handleSuperVerb(req(body, { 'x-dreamcontext-window-token': token }), r, { verb: name });
  return r;
}
function fakeInbox(sessionId: string): { inbox: SuperInbox; delivered: Array<{ text: string; event: SuperEventFrame }> } {
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const inbox: SuperInbox = {
    id: `inbox-${Math.random()}`, sessionId, attached: () => true, idle: () => true,
    deliver: async (text, event) => { delivered.push({ text, event }); return true; },
  };
  return { inbox, delivered };
}
const main = () => readSuperState(root);
const micheal = () => readSuperState(root, 'm:micheal');

/** Main's child doing the CDN upload + staging push: recorded, its chat working. */
async function mainChild(row: 'working' | 'done' = 'working'): Promise<ChatHandle> {
  await writeSuper(root, (s) => {
    s.children[CHILD] = { sessionId: CHILD, brief: 'Upload the 5 covers to the CDN, push staging', adopted: false, startedAt: Date.now() - 60_000, row, rowAt: Date.now() - 60_000 };
  });
  const h = registerChat({ sessionId: CHILD, conversationId: null, vault: 'acme', mode: 'basic' });
  h.userSent('go');
  return h;
}

/** Main gives Micheal a job; Micheal accepts it and asks main for the CDN + staging part. */
async function michealAsks(): Promise<{ request: string; job: string; session: string; question: string; ask: string }> {
  const r = await verb(tokenFor(MAIN), 'team-ask', { member: 'micheal', text: 'Fix 4015 BR price + upsell.', brief: '4015 BR' });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const { request, job } = r.json.result as { request: string; job: string };
  const session = (await micheal()).session as string;
  await writeSuper(root, 'm:micheal', (s) => { const q = s.queue.find((x) => x.id === request); if (q) { q.state = 'delivered'; q.acceptedAt = Date.now(); } });
  const asked = await verb(tokenFor(session, 'm:micheal'), 'ask', { text: 'Upload the covers to the CDN and push staging?', for: request });
  expect(asked.status, JSON.stringify(asked.json)).toBe(200);
  const ask = (asked.json.result as { item: string }).item;
  const question = (await main()).queue.find((q) => q.kind === 'question' && q.team === job)!.id;
  return { request, job, session, question, ask };
}

const PROMISE = 'A child of mine uploads the covers and pushes staging; you get the deploy result here.';

beforeEach(() => {
  setTeamAskRouteForTest('request');
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'super-team-promise-')));
  root = join(dir, 'acme', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  process.env.DREAMCONTEXT_DESKTOP = '1';
  resetWindowControl();
  resetSuperIndex();
  _resetSuperInbox();
  _resetChatRegistry();
  _resetDelegating();
  _resetOwnerQuestions();
  setMemberGateForTest(null);
  wireSuperInbox();
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: MAIN, enabled: true }));
  createAgent(root, { slug: 'micheal', title: 'Micheal the salesman', prompt: 'You sell.' }, { approve: { now: new Date() } });
});
afterEach(async () => {
  await _superInboxDrained();
  setTeamAskRouteForTest(null);
  setMemberGateForTest(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('team answer --after records the promise', () => {
  it('links the running child to the member\'s job, tells the member it comes by itself, and marks its request as waiting on main', W, async () => {
    await mainChild();
    const { request, job, question, ask } = await michealAsks();
    // A prefix of the child's id names it, as in every child verb.
    const r = await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: CHILD.slice(0, 12) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.result).toMatchObject({ answered: true, member: 'micheal', after: CHILD });
    const m = await main();
    expect(m.children[CHILD].reportTo).toMatchObject({ member: 'micheal', request, team: job });
    expect(m.queue.find((q) => q.id === question)?.state).toBe('done');
    const mm = await micheal();
    const reply = mm.queue.find((q) => q.kind === 'reply')!;
    expect(reply).toMatchObject({ answers: ask, promise: 'after', workOrigin: `main:${request}`, text: PROMISE });
    expect(mm.queue.find((q) => q.id === request)?.awaitsMain).toBeTypeOf('number');
    // The member's turn says the result comes by itself; its stage still draws main's block.
    const text = superEventText(root, mm, reply);
    expect(text).toContain(' after=child');
    expect(text).toContain(REPLY_AFTER_LINE);
    expect(superRequestOf(text)).toMatchObject({ kind: 'reply', text: PROMISE });
  });

  it('refuses an unknown, a finished or an already promised child, and then sends nothing', W, async () => {
    const { question } = await michealAsks();
    const unknown = await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: 'sess-nobody-at-all' });
    expect(unknown.status).toBe(404);
    expect(unknown.json.error).toBe('unknown_child');
    await mainChild('done');
    const finished = await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: CHILD });
    expect(finished.status).toBe(409);
    expect(finished.json.error).toBe('child_finished');
    await writeSuper(root, (s) => { s.children[CHILD].row = 'working'; s.children[CHILD].reportTo = { member: 'other', request: 'q-other-0001', team: 'team-other-1', at: 1 }; });
    const linked = await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: CHILD });
    expect(linked.status).toBe(409);
    expect(linked.json.error).toBe('already_linked');
    // Nothing went: the question still waits on main, the member got no reply.
    expect((await main()).queue.find((q) => q.id === question)?.state).not.toBe('done');
    expect((await micheal()).queue.some((q) => q.kind === 'reply')).toBe(false);
  });

  it('keeps the link and the waiting mark across a sanitize; a malformed link is dropped, never thrown', () => {
    const raw = {
      ...emptySuperState(), session: MAIN, enabled: true,
      children: {
        [CHILD]: { sessionId: CHILD, brief: 'b', adopted: false, startedAt: 1, reportTo: { member: 'micheal', request: 'q-abc-0001', team: 'team-x-1', at: 5 } },
        'sess-child-bad-0002': { sessionId: 'sess-child-bad-0002', brief: 'b', adopted: false, startedAt: 1, reportTo: { member: '../x', request: 'q', team: 't', at: 'x' } },
      },
    };
    const s = sanitizeSuperState(raw);
    expect(s.children[CHILD].reportTo).toEqual({ member: 'micheal', request: 'q-abc-0001', team: 'team-x-1', at: 5 });
    expect(s.children['sess-child-bad-0002'].reportTo).toBeUndefined();
  });

  it('main\'s team rule tells it to link a later result, never to promise one by memory', () => {
    expect(TEAM_LINE).toContain(PROMISE_RULE);
    expect(PROMISE_RULE).toContain('--after <child>');
  });
});

describe('the member waits without a nudge while main\'s child works', () => {
  it('a silent turn end after a linked answer is no stall; once the hold lapses it is', W, async () => {
    await mainChild();
    const { session, question, request } = await michealAsks();
    expect((await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: CHILD })).status).toBe(200);
    // Micheal's turn on main's job ends in prose ("Leave a waiting card to avoid the nudge.").
    const h = registerChat({ sessionId: session, conversationId: null, vault: 'acme', mode: 'super', crew: true, permissionMode: 'auto' });
    const { inbox } = fakeInbox(session);
    attachSuperInbox(inbox);
    await pumpSuper(root, 'm:micheal');
    await _superInboxDrained();
    h.userSent('go on');
    h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'Waiting for the Super Agent\'s deploy.' }] } });
    h.observe({ type: 'result', subtype: 'success', is_error: false });
    superTurnEnded(session);
    await new Promise((r) => setTimeout(r, 5));
    await _superInboxDrained();
    let s = await micheal();
    expect(notStalledReason(s, getChat(session))).toBe("a child of the Super Agent's does its part");
    expect(s.queue.some((q) => q.kind === 'nudge')).toBe(false);
    // A promise lost on the way never holds it forever.
    await writeSuper(root, 'm:micheal', (d) => { const q = d.queue.find((x) => x.id === request); if (q) q.awaitsMain = Date.now() - AWAITS_MAIN_MAX_MS - 1; });
    s = await micheal();
    expect(notStalledReason(s, getChat(session))).toBeNull();
  });
});

describe('main hears the child end: the server keeps the promise', () => {
  it('sends the child\'s last reply to the member\'s job once, clears the wait, and main\'s line says it already went', W, async () => {
    const h = await mainChild();
    const { request, question } = await michealAsks();
    expect((await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: CHILD })).status).toBe(200);
    // The child finishes: its reply, its done row and item (the settle's own write, in short).
    h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'Covers on the CDN, staging deployed: https://staging.example/4015-br (green).' }] } });
    h.observe({ type: 'result', subtype: 'success', is_error: false });
    await new Promise((r) => setTimeout(r, 5));
    await writeSuper(root, (s) => {
      s.children[CHILD].row = 'done';
      s.children[CHILD].rowAt = Date.now();
      delete s.children[CHILD].settling;
      s.queue.push({ id: 'q-done-cdn-01', sessionId: CHILD, kind: 'done', state: 'pending', createdAt: Date.now() });
    });
    // Main's own line names the promise before it goes.
    const before = await main();
    const line = superBatchText(root, before, [before.queue.find((q) => q.id === 'q-done-cdn-01')!], 'b-x');
    expect(line).toMatch(new RegExp(`^- item=q-done-cdn-01 child=${CHILD} event=done\\b[^\\n]* promised=micheal for-job=\\S+`, 'm'));
    expect(line).toContain(PROMISED_LINE.replace('<member>', 'micheal'));
    // Main hears it: the server writes the member's result, whatever main says after.
    const self = registerChat({ sessionId: MAIN, conversationId: null, vault: 'acme', mode: 'super' });
    self.userSent('');
    self.observe({ type: 'result' });
    const { inbox, delivered } = fakeInbox(MAIN);
    attachSuperInbox(inbox);
    void pumpSuper(root);
    await vi.waitFor(() => expect(delivered.some((d) => / event=done\b[^\n]* promised=micheal /.test(d.text))).toBe(true), W);
    await vi.waitFor(async () => expect((await micheal()).queue.some((q) => q.kind === 'reply' && q.promise === 'result')).toBe(true), W);
    const m = await main();
    expect(m.children[CHILD].reportTo).toBeUndefined();
    const mm = await micheal();
    const results = mm.queue.filter((q) => q.kind === 'reply' && q.promise === 'result');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ workOrigin: `main:${request}` });
    expect(results[0].text).toContain('staging deployed');
    expect(results[0].text).toContain('finished');
    expect(mm.queue.find((q) => q.id === request)?.awaitsMain).toBeUndefined();
    // The member's turn: its own rule, and its stage draws it as main's block.
    const text = superEventText(root, mm, results[0]);
    expect(text).toContain(`event=reply promise=result request=${request} from=super`);
    expect(text).toContain(REPLY_RESULT_LINE);
    expect(superRequestOf(text)?.text).toContain('staging deployed');
    // Never twice: the link is spent.
    expect(takePromisedResults(m, 'b-anything')).toEqual([]);
  });

  it('a stuck or gone child is told too, as what it is; a request the member already closed gets nothing', () => {
    expect(promisedResultText({ child: CHILD, event: 'stuck', text: 'Error: 403 from the CDN' })).toContain('stopped on an error');
    expect(promisedResultText({ child: CHILD, event: 'gone', text: '' })).toContain('(it left no reply)');
    const s: SuperState = {
      ...emptySuperState(), session: MAIN, enabled: true,
      children: { [CHILD]: { sessionId: CHILD, brief: 'b', adopted: false, startedAt: 1, reportTo: { member: 'micheal', request: 'q-r-1', team: 'team-x-1', at: 1 } } },
      queue: [
        { id: 'q-g-1', sessionId: CHILD, kind: 'gone', state: 'delivered', createdAt: 1, batch: 'b-1' },
        { id: 'q-t-1', sessionId: 'x', kind: 'done', state: 'delivered', createdAt: 1, batch: 'b-1', team: 'team-x-1' },
      ],
    };
    const out = takePromisedResults(s, 'b-1');
    expect(out).toEqual([{ member: 'micheal', request: 'q-r-1', child: CHILD, event: 'gone', text: '' }]);
    expect(s.children[CHILD].reportTo).toBeUndefined();
  });
});

describe('review r1: the promise is spent only on the child\'s real end, and never dropped', () => {
  const LINK = { member: 'micheal', request: 'q-r-1', team: 'team-x-1', at: 1 };
  const child = (over: Record<string, unknown> = {}) => ({ sessionId: CHILD, brief: 'deploy', adopted: false, startedAt: 1, reportTo: { ...LINK }, ...over });
  const entry = (shells: number): ChatEntry => ({
    sessionId: CHILD, conversationId: null, vault: 'acme', mode: 'basic', title: '', status: 'idle', lastAssistantText: ['Deploy started in the background.'], pendingQuestion: null,
    updatedAt: new Date().toISOString(), lastFrameAt: new Date().toISOString(), toolsInFlight: 0,
    lastTurn: { endedAt: new Date().toISOString(), interrupted: false, resultSeq: 1 },
    ...(shells ? { backgroundTasks: shells, backgroundJobs: shells, backgroundAt: new Date().toISOString(), backgroundShells: Array.from({ length: shells }, (_, i) => ({ id: `b${i}`, type: 'local_bash', description: 'npm run deploy:staging', since: new Date().toISOString() })) } : {}),
  } as ChatEntry);

  it('a done with background shells open is partial: its reply goes, says more may follow, and the link stays', () => {
    const item = { id: 'q-d', sessionId: CHILD, kind: 'done' as const, state: 'delivered' as const, createdAt: 1, batch: 'b-1' };
    expect(promiseEnd(item, child(), entry(1))).toEqual({ end: 'partial', shells: 1 });
    expect(promiseEnd(item, child(), entry(0))).toEqual({ end: 'final', shells: 0 });
    expect(promisedResultText({ child: CHILD, event: 'done', text: 'Deploy started.', more: 1 })).toContain('1 background shell still open');
  });

  it('a stale stuck (one long tool) and a resumed cut are no end: nothing goes, the link stays, main reads it as still owed', () => {
    const stale: SuperState = {
      ...emptySuperState(), session: MAIN, enabled: true,
      children: { [CHILD]: { ...child({ row: 'stuck', stuckReason: 'stale' }) } as SuperState['children'][string] },
      queue: [
        { id: 'q-s-1', sessionId: CHILD, kind: 'stuck', state: 'delivered', createdAt: 1, batch: 'b-1' },
        { id: 'q-g-1', sessionId: CHILD, kind: 'gone', state: 'delivered', createdAt: 1, batch: 'b-1', cut: true },
      ],
    };
    expect(takePromisedResults(stale, 'b-1')).toEqual([]);
    expect(stale.children[CHILD].reportTo).toEqual(LINK);
    const line = superBatchText(root, stale, [stale.queue[0]], 'b-y');
    expect(line).toContain(' promise=owed');
    expect(line).toContain(PROMISED_OWED_LINE.replace('<member>', 'micheal'));
    expect(PROMISED_PARTIAL_LINE).toContain('next end goes there too');
    // A real error stuck is an end.
    stale.children[CHILD].stuckReason = 'error';
    expect(takePromisedResults(stale, 'b-1').map((p) => p.event)).toEqual(['stuck']);
    expect(stale.children[CHILD].reportTo).toBeUndefined();
  });

  it('a successor (`delegate --succeeds`) owes the promise; the old child no longer does', () => {
    const s: SuperState = {
      ...emptySuperState(), session: MAIN, enabled: true,
      children: {
        [CHILD]: child() as SuperState['children'][string],
        'sess-child-next-0002': { sessionId: 'sess-child-next-0002', brief: 'deploy, take 2', adopted: false, startedAt: 2 },
      },
    };
    succeedChild(s, CHILD, 'sess-child-next-0002');
    expect(s.children['sess-child-next-0002'].reportTo).toEqual(LINK);
    expect(s.children[CHILD].reportTo).toBeUndefined();
  });

  it('`super end` of a linked child keeps the promise at once: the member gets its last reply and stops waiting', W, async () => {
    const h = await mainChild();
    const { request, question } = await michealAsks();
    expect((await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: CHILD })).status).toBe(200);
    h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'Covers uploaded; staging push blocked by a failing check.' }] } });
    h.observe({ type: 'result', subtype: 'success', is_error: false });
    const r = await verb(tokenFor(MAIN), 'end', { child: CHILD, force: true });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    await vi.waitFor(async () => {
      const mm = await micheal();
      const got = mm.queue.find((q) => q.kind === 'reply' && q.promise === 'result');
      expect(got?.text).toContain('staging push blocked');
      expect(mm.queue.find((q) => q.id === request)?.awaitsMain).toBeUndefined();
    }, W);
    expect((await main()).children[CHILD].reportTo).toBeUndefined();
  });

  it('review r2: a partial result keeps the member waiting (no close, no nudge), and the final end still reaches it', W, async () => {
    await mainChild();
    const { request, question } = await michealAsks();
    expect((await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: CHILD })).status).toBe(200);
    expect(await sendPromisedResult(root, { member: 'micheal', request, child: CHILD, event: 'done', text: 'Deploy started in the background.', more: 1 })).toBe(true);
    let mm = await micheal();
    const partial = mm.queue.find((q) => q.kind === 'reply' && q.promise === 'partial')!;
    expect(partial.text).toContain('its background work still running');
    expect(partial.text).not.toMatch(/, finished\./);
    expect(mm.queue.find((q) => q.id === request)?.awaitsMain).toBeTypeOf('number');
    const turn = superEventText(root, mm, partial);
    expect(turn).toContain(`event=reply promise=partial request=${request} from=super`);
    expect(turn).toContain(REPLY_PARTIAL_LINE);
    expect(turn).not.toContain(REPLY_RESULT_LINE);
    expect(superRequestOf(turn)?.text).toContain('Deploy started');
    // The request stays open and held: a turn end on it now is no stall.
    expect(mm.queue.find((q) => q.id === request)?.state).not.toBe('done');
    // The final end still goes, and only then the wait ends.
    expect(await sendPromisedResult(root, { member: 'micheal', request, child: CHILD, event: 'done', text: 'Staging green.' })).toBe(true);
    mm = await micheal();
    expect(mm.queue.filter((q) => q.kind === 'reply' && q.promise === 'result').map((q) => q.text)).toEqual([expect.stringContaining('Staging green.')]);
    expect(mm.queue.find((q) => q.id === request)?.awaitsMain).toBeUndefined();
  });

  it('`team cancel` drops the link: nothing is owed to a closed job', W, async () => {
    await mainChild();
    const { job, question } = await michealAsks();
    expect((await verb(tokenFor(MAIN), 'team-answer', { item: question, text: PROMISE, after: CHILD })).status).toBe(200);
    const r = await verb(tokenFor(MAIN), 'team-cancel', { job, why: 'not needed' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((await main()).children[CHILD].reportTo).toBeUndefined();
  });
});
