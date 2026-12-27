/**
 * The owner's words under a member's post (owner 26 Dec): three messages under one stood in line for
 * 24 minutes behind one conversation, and the Super Agent's job for the same work knew nothing of
 * them. So:
 *
 *  - words under a post a member's routine made go to the MEMBER's own Super, each at once; the thread
 *    says it has them, and what one waits behind while the agent has not taken in the one before;
 *  - none of these status lines grows the unread number;
 *  - one yes, one job: `super state` shows what he gave a member under its posts, `team ask` asks which
 *    post the job comes from, and both turns name the job of the SAME POST;
 *  - a restart loses nothing and says nothing twice (only seen, waiting, running).
 *
 * Invented projects ("orchard", "lantern"), scratch HOME.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-answers-at-once-home-`);
});

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetChatRegistry, registerChat } from '../../src/lib/assistant/chat-registry.js';
import { readSuperState, resetSuperIndex, superIdOfMember, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import {
  _resetSuperInbox, _superInboxDrained, answerThreadJob, attachSuperInbox, bootRequests, setSuperWaker, setThreadJobEventSink, startSuperInbox, superEventText, superTurnEnded, wireSuperInbox,
  writeSuper, type SuperEventFrame, type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { appendPostEntry, appendThreadEntry } from '../../src/lib/automations/threads.js';
import { readThreadDetail, unreadSummary, type FeedHanded } from '../../src/lib/threads/feed.js';
import { _resetHandoffEvents, recordHandoffEvent, replyTargetsOf, sayToChannel, sayToThread, threadReplyVerb } from '../../src/lib/threads/handoff.js';
import { writeChannel } from '../../src/lib/threads/channels.js';
import { markPostRead } from '../../src/lib/threads/read.js';
import { mintWindowToken, resetWindowControl } from '../../src/lib/window-control.js';
import { handleSuperVerb, setTeamAskRouteForTest } from '../../src/server/routes/super.js';

const HOME = homedir();
const MAIN = 'sup-orchard';
const SCOUT = 'member:orchard/scout';
const scoutId = superIdOfMember('scout');
const W = { timeout: 10_000 };
let projects: string;
let root: string;
let runId: string;
let ref: string;

function project(name: string): string {
  const r = join(projects, name, '_dream_context');
  mkdirSync(join(r, 'state'), { recursive: true });
  writeFileSync(join(r, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: `sup-${name}`, enabled: true }));
  return r;
}
const scout = () => readSuperState(root, scoutId);
const scoutJobs = async () => (await scout()).queue.filter((q) => q.kind === 'thread-job');
async function under(text: string, over: Record<string, unknown> = {}) {
  await new Promise((r) => setTimeout(r, 4));
  const out = await sayToThread({ ref, text, via: 'composer', ...over });
  if (!out.ok) throw new Error(out.message);
  return out.result as { handoffs: { id: string; target: string; state: string }[] };
}
const handed = () => (readThreadDetail(ref)!.handed as FeedHanded[]).map((h) => [h.state, h.behind]);
const said = () => readThreadDetail(ref)!.entries.filter((e) => e.kind === 'user').map((e) => e.text);

function idle(sid: string): void {
  const h = registerChat({ sessionId: sid, conversationId: null, vault: 'orchard', mode: 'super' });
  h.userSent('');
  h.observe({ type: 'result' });
}
function open(sid: string) {
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const inbox: SuperInbox = {
    id: `inbox-${Math.random()}`, sessionId: sid, attached: () => true, idle: () => true,
    deliver: async (text, event) => { delivered.push({ text, event }); return true; },
  };
  idle(sid);
  return { delivered, close: attachSuperInbox(inbox) };
}

function req(body: unknown, token: string): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', 'x-dreamcontext-window-token': token }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end(JSON.stringify(body)); });
  return r;
}
async function verb(name: string, body: Record<string, unknown> = {}) {
  const token = mintWindowToken({ send: () => true, vault: 'orchard', contextRoot: root, sessionId: MAIN, mode: 'super' }).token;
  const out = { status: 0, json: {} as Record<string, unknown> };
  await handleSuperVerb(req(body, token), {
    writeHead: (s: number) => { out.status = s; }, setHeader: () => {}, end: (b?: string) => { out.json = b ? JSON.parse(b) : {}; },
  } as unknown as ServerResponse, { verb: name });
  return out as { status: number; json: { error?: string; message?: string; result?: Record<string, unknown>; [k: string]: unknown } };
}

beforeEach(() => {
  process.env.DREAMCONTEXT_DESKTOP = '1';
  resetWindowControl();
  resetSuperIndex();
  _resetSuperInbox();
  _resetChatRegistry();
  _resetHandoffEvents();
  setTeamAskRouteForTest('request');
  setThreadJobEventSink((ev) => { recordHandoffEvent(ev.ref, ev.handoff, ev.event, ev.at, ev.line); });
  wireSuperInbox();
  projects = join(HOME, `projects-${Math.random().toString(36).slice(2)}`);
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  project('lantern');
  root = project('orchard');
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: ['lantern', 'orchard'].map((n) => ({ name: n, path: join(projects, n) })) }));
  createAgent(root, { slug: 'scout', title: 'Scout', prompt: 'You are Scout.' }, { approve: { now: new Date() } });
  createAutomation(root, { slug: 'morning-look', title: 'Morning look', days: 'daily', at: '09:00', prompt: 'go', agent: 'scout' });
  createAutomation(root, { slug: 'lonely', title: 'Lonely', days: 'daily', at: '09:00', prompt: 'go' });
  runId = new Date(Date.now() - 60_000).toISOString();
  appendThreadEntry(root, 'morning-look', { runId, kind: 'agent', text: 'Plan: fix the bar, then the menu.', via: 'cli', title: 'Today' });
  ref = `orchard:morning-look:${runId}`;
});
afterEach(async () => {
  await _superInboxDrained();
  setThreadJobEventSink(null);
  setTeamAskRouteForTest(null);
  rmSync(projects, { recursive: true, force: true });
});

describe('his words under a post a member\'s routine made', () => {
  it('go to the member\'s own Super, in no channel of its own; a routine with no member behind it is continued itself', () => {
    expect(replyTargetsOf(ref).targets).toEqual([SCOUT]);
    appendThreadEntry(root, 'lonely', { runId, kind: 'agent', text: 'Hello.', via: 'cli', title: 'Hello' });
    expect(replyTargetsOf(`orchard:lonely:${runId}`).targets).toEqual([]);
  });

  it('three messages: each is taken at once, the thread says so, and one waits only until the one before is taken in', async () => {
    await under('Fix the bar');
    // Written before any model spoke: it has it, and it starts.
    expect(handed()).toEqual([['queued', undefined]]);
    const w = open((await scout()).session!);
    await under('And the menu');
    expect(handed()[1]).toEqual(['queued', 'Fix the bar']);
    await vi.waitFor(() => expect(w.delivered).toHaveLength(1), W);
    // "on it" the moment its turn reached the agent, not when the turn ended.
    await vi.waitFor(() => expect(handed()[0][0]).toBe('on-it'), W);
    superTurnEnded((await scout()).session!);
    // The first job is still open (nothing answered it) and the second is already in the agent's hands.
    await vi.waitFor(() => expect(w.delivered).toHaveLength(2), W);
    await vi.waitFor(() => expect(handed().map((h) => h[0])).toEqual(['on-it', 'on-it']), W);
    superTurnEnded((await scout()).session!);
    await vi.waitFor(async () => expect((await scoutJobs()).every((q) => q.acceptedAt !== undefined)).toBe(true), W);
    // The third waits behind nothing: both run in children, beside each other.
    await under('Tell me about the tablet');
    expect(handed()[2][1]).toBeUndefined();
    await vi.waitFor(() => expect(w.delivered).toHaveLength(3), W);
    // It is told what it already holds under this post, so a word about a running job reaches that job.
    expect(w.delivered[2].text).toMatch(/Jobs you already hold[\s\S]*SAME POST open: Fix the bar[\s\S]*SAME POST open: And the menu/);
    expect(w.delivered[0].text).not.toContain('Jobs you already hold');
    w.close();
  });

  it('each open message is answered by its own id', async () => {
    const [a, b] = [(await under('Fix the bar')).handoffs[0].id, (await under('And the menu')).handoffs[0].id];
    const c = async () => ({ who: { vault: 'orchard', contextRoot: root }, superId: scoutId, state: await scout() }) as Parameters<typeof threadReplyVerb>[0];
    expect((await threadReplyVerb(await c(), { ref, text: 'The menu is done.', job: b })).ok).toBe(true);
    expect(handed().map((h) => h[0])).toEqual(['queued', 'answered']);
    expect(await threadReplyVerb(await c(), { ref, text: 'Again.', job: b })).toMatchObject({ ok: false, status: 404, error: 'unknown_job' });
    expect((await threadReplyVerb(await c(), { ref, text: 'The bar is done.' })).ok).toBe(true);
    expect((await scoutJobs()).map((q) => [q.thread!.handoff, q.state])).toEqual([[a, 'done'], [b, 'done']]);
  });

  it('no status line grows the unread number', async () => {
    // He has the post open: read up to its last line.
    markPostRead(ref, readThreadDetail(ref)!.entries.at(-1)!.id);
    await under('Fix the bar');
    await under('And the menu');
    const id = (await scoutJobs())[0].thread!.handoff;
    recordHandoffEvent(ref, id, 'on-it', new Date().toISOString());
    expect(handed()[0][0]).toBe('on-it');
    expect(unreadSummary().count).toBe(0);
  });
});

describe('one yes, one job', () => {
  it('the Super sees it, is asked which post, and joining it names the SAME POST to the member', async () => {
    await under('Yes, do it');
    const state = await verb('state');
    expect(JSON.stringify(state.json)).toContain('"postJobs"');
    const rows = ((state.json.result ?? state.json) as { postJobs: Record<string, unknown>[] }).postJobs;
    expect(rows).toEqual([expect.objectContaining({ member: 'scout', post: ref, status: 'waiting' })]);
    expect(String(rows[0].said)).toContain('Yes, do it');

    const blind = await verb('team-ask', { member: 'scout', text: 'Fix the bar and the menu' });
    expect(blind).toMatchObject({ status: 409, json: { error: 'post_jobs_open' } });
    expect(String(blind.json.message)).toContain(ref);
    expect((await scout()).queue.filter((q) => q.kind === 'request')).toEqual([]);
    expect((await verb('team-ask', { member: 'scout', text: 'x', post: 'orchard:nobody:2026-01-01T00:00:00.000Z' })).json.error).toBe('unknown_post');

    const joined = await verb('team-ask', { member: 'scout', text: 'Fix the bar and the menu', post: ref });
    expect(joined.status, JSON.stringify(joined.json)).toBe(200);
    expect(joined.json.result).toMatchObject({ joined: (await scoutJobs())[0].id });
    const s = await scout();
    const request = s.queue.find((q) => q.kind === 'request')!;
    expect(request.post).toBe(ref);
    // The member's turn names his own words as the job already held.
    await writeSuper(root, scoutId, (d) => { d.queue.find((q) => q.kind === 'thread-job')!.state = 'delivered'; });
    expect(superEventText(root, await scout(), request, Date.now(), 'b-1')).toMatch(/from=owner SAME POST open: Yes, do it/);
  });

  it('the other way round: the Super asked first, then he says yes under the post', async () => {
    expect((await verb('team-ask', { member: 'scout', text: 'Fix the bar', post: ref })).status).toBe(200);
    await writeSuper(root, scoutId, (d) => { const q = d.queue.find((x) => x.kind === 'request')!; q.state = 'delivered'; q.acceptedAt = Date.now(); });
    await under('Yes, do it');
    const s = await scout();
    expect(superEventText(root, s, s.queue.find((q) => q.kind === 'thread-job')!, Date.now(), 'b-2')).toMatch(/from=super SAME POST open: Fix the bar/);
  });

  it('a job whose turn died twice is held by no one: his next message is the job, and the Super may ask', async () => {
    const dead = (await under('Fix the bar')).handoffs[0].id;
    await writeSuper(root, scoutId, (d) => { const q = d.queue.find((x) => x.kind === 'thread-job')!; q.state = 'delivered'; q.exits = 2; });
    expect(((await verb('state')).json as { postJobs?: unknown; result?: { postJobs?: unknown } }).result?.postJobs).toBeUndefined();
    expect((await verb('team-ask', { member: 'scout', text: 'Count the seats' })).status).toBe(200);
    const again = (await under('Fix the bar, again')).handoffs[0].id;
    const s = await scout();
    expect(superEventText(root, s, s.queue.find((q) => q.thread?.handoff === again)!, Date.now(), 'b-3')).not.toContain('SAME POST');
    // An answer with no id closes the one that runs; the dead one still takes a late answer by its own.
    expect(await answerThreadJob(root, scoutId, ref)).toBe(again);
    expect(await answerThreadJob(root, scoutId, ref, dead)).toBe(dead);
  });

  it('other work starts beside it with `none`, and a member with nothing open is asked as before', async () => {
    expect((await verb('team-ask', { member: 'scout', text: 'Count the seats' })).status).toBe(200);
    await under('Yes, do it');
    expect((await verb('team-ask', { member: 'scout', text: 'Count the tables', post: 'none' })).status).toBe(200);
    expect((await scout()).queue.filter((q) => q.kind === 'request').map((q) => q.post)).toEqual([undefined, undefined]);
  });
});

describe('the server restarts in the middle', () => {
  const sayId = 'a1b2c3d4-e5f6-7890-abcd-ef0123456789';

  it('only seen: the message sent again finishes the one written, never a second entry or job', async () => {
    // The server died after his entry was written and before it was handed to anyone.
    appendPostEntry(root, 'morning-look', { role: 'user', text: 'Fix the bar', postId: runId, sayId, via: 'dashboard', handoffs: [{ id: 'h-seen-1', target: SCOUT, intent: 'job' }] });
    expect(await scoutJobs()).toEqual([]);
    expect((await under('Fix the bar', { sayId })).handoffs).toEqual([expect.objectContaining({ id: 'h-seen-1', state: 'queued' })]);
    expect(said()).toEqual(['Fix the bar']);
    expect((await scoutJobs()).map((q) => q.thread!.handoff)).toEqual(['h-seen-1']);
    // And once it was handed over, once more changes nothing.
    await under('Fix the bar', { sayId });
    expect(said()).toEqual(['Fix the bar']);
    expect(await scoutJobs()).toHaveLength(1);
  });

  it('only seen, in a channel: sent again it is one post and one job', async () => {
    writeChannel('create', { name: 'Phone app', purpose: 'The phone', member: { project: 'orchard', slug: 'scout' } });
    const post = appendPostEntry(root, '_owner', { role: 'user', text: 'Fix the bar', title: 'Fix the bar', channel: 'phone-app', sayId, handoffs: [{ id: 'h-seen-2', target: SCOUT, intent: 'job' }] });
    const out = await sayToChannel({ channel: 'phone-app', vault: null, text: 'Fix the bar', via: 'composer', sayId });
    expect(out).toMatchObject({ ok: true, result: { ref: `orchard:_owner:${post.runId}`, channel: 'phone-app' } });
    expect((await scoutJobs()).map((q) => q.thread!.handoff)).toEqual(['h-seen-2']);
  });

  it.each(['pending', 'delivered'] as const)('a member with no window open is started by the boot itself (%s)', async (state) => {
    await under('Fix the bar');
    await writeSuper(root, scoutId, (d) => { d.queue.find((q) => q.kind === 'thread-job')!.state = state; });
    _resetSuperInbox();
    resetSuperIndex();
    const woken: string[] = [];
    setSuperWaker(async (o) => { woken.push(`${o.superId} ${o.cause}`); return 'gate'; });
    await startSuperInbox([root]);
    await vi.waitFor(() => expect(woken).toContain(`${scoutId} team`), W);
    setSuperWaker(null);
  });

  it('the agent took it before the restart and takes it again after: one "on it" line', async () => {
    const id = (await under('Fix the bar')).handoffs[0].id;
    expect(recordHandoffEvent(ref, id, 'on-it', new Date().toISOString())).toBe(true);
    _resetHandoffEvents();
    expect(recordHandoffEvent(ref, id, 'on-it', new Date().toISOString())).toBe(false);
  });

  it('waiting: it is still in the queue and goes out after the boot, once', async () => {
    await under('Fix the bar');
    _resetSuperInbox();
    resetSuperIndex();
    wireSuperInbox();
    await startSuperInbox([root]);
    const w = open((await scout()).session!);
    await vi.waitFor(() => expect(w.delivered).toHaveLength(1), W);
    expect(w.delivered[0].text).toContain('Fix the bar');
    w.close();
  });

  it('running: a turn that never ended is sent again, one the agent took in is not', async () => {
    await under('Fix the bar');
    await under('And the menu');
    await under('And the tablet');
    await writeSuper(root, scoutId, (d) => {
      const [a, b, c] = d.queue.filter((q) => q.kind === 'thread-job');
      a.state = 'delivered'; a.acceptedAt = Date.now();
      b.state = 'delivered';
      c.state = 'delivered'; c.exits = 2;
    });
    const s = structuredClone(await scout());
    expect(bootRequests(s)).toBe(true);
    expect(s.queue.filter((q) => q.kind === 'thread-job').map((q) => q.state)).toEqual(['delivered', 'pending', 'delivered']);
    expect(bootRequests(s)).toBe(false);
    // Its answer still closes the one that ran on through the restart.
    const id = (await scoutJobs())[0].thread!.handoff;
    expect(await answerThreadJob(root, scoutId, ref, id)).toBe(id);
  });
});
