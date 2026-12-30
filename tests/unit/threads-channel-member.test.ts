/**
 * A Threads channel that belongs to an AI Team member (owner 2026-12-26): his message there with no
 * `@` goes to that member, its answer needs none either, and its own posts land there. Invented
 * projects ("orchard", "lantern"), scratch HOME.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-channel-member-home-`);
});

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Command } from 'commander';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { readSuperState, resetSuperIndex, superIdOfMember, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { createAgent, createGlobalAgent } from '../../src/lib/agents/store.js';
import { appendThreadEntry } from '../../src/lib/automations/threads.js';
import { channelsPath, listChannels, writeChannel } from '../../src/lib/threads/channels.js';
import { isMemberChannelPost, readThreadDetail, runToldInThreads, unreadSummary } from '../../src/lib/threads/feed.js';
import { setThreadAnswerSink, setThreadPrioritySink, type ThreadAnswerPush } from '../../src/lib/threads/notify.js';
import { markPostRead } from '../../src/lib/threads/read.js';
import {
  _resetHandoffEvents, listThreadTargets, quotePostFor, replyTargetsOf, sayToChannel, sayToThread, setProjectChannel, THREAD_QUOTE_MAX, threadPostVerb, threadReplyVerb,
} from '../../src/lib/threads/handoff.js';
import { superVerbRefusal } from '../../src/server/routes/super.js';
import { THREADS_HANDLERS } from '../../src/server/routes/threads.js';
import { threadsPostFields } from '../../src/cli/commands/automations.js';
import { registerThreadsCommand } from '../../src/cli/commands/threads.js';
import { threadsPostSentence } from '../../src/lib/automations/runner.js';

const HOME = homedir();
const SCOUT = 'member:orchard/scout';
let projects: string;
let root: string;

function project(name: string): string {
  const r = join(projects, name, '_dream_context');
  mkdirSync(join(r, 'state'), { recursive: true });
  writeFileSync(join(r, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: `sup-${name}`, enabled: true }));
  return r;
}
function agent(slug: string, title: string): void {
  createAgent(root, { slug, title, prompt: `You are ${title}.` }, { approve: { now: new Date() } });
}
const tick = () => new Promise((r) => setTimeout(r, 4));
const targets = (out: { ok: boolean; result?: Record<string, unknown>; error?: string }): string[] | string =>
  (out.ok ? (out.result!.handoffs as { target: string; state: string }[]).map((h) => `${h.target} ${h.state}`) : out.error!);
async function toChannel(text: string, over: Record<string, unknown> = {}) {
  await tick();
  return sayToChannel({ channel: 'phone-app', vault: null, text, via: 'composer', ...over });
}
async function under(ref: string, text: string, over: Record<string, unknown> = {}) {
  await tick();
  return sayToThread({ ref, text, via: 'composer', ...over });
}
const refOf = (out: Awaited<ReturnType<typeof sayToChannel>>): string => { if (!out.ok) throw new Error(out.message); return String(out.result.ref); };
const as = (superId: string) => ({ who: { vault: 'orchard', contextRoot: root }, superId, state: emptySuperState() }) as Parameters<typeof threadPostVerb>[0];
const open = (member: { project: string; slug: string } | null = { project: 'orchard', slug: 'scout' }) =>
  writeChannel('create', { name: 'Phone app', purpose: 'The phone', member });

beforeEach(() => {
  resetSuperIndex();
  _resetSuperInbox();
  _resetHandoffEvents();
  projects = join(HOME, `projects-${Math.random().toString(36).slice(2)}`);
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  // The channel's project is not the first one: a message goes to the member's project, not the first.
  project('lantern');
  root = project('orchard');
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: ['lantern', 'orchard'].map((n) => ({ name: n, path: join(projects, n) })) }));
  agent('scout', 'Scout');
  agent('ranger', 'Ranger');
});
afterEach(() => { rmSync(projects, { recursive: true, force: true }); });

describe('his message in a member\'s channel', () => {
  it('with no @ is that member\'s job, kept in its project; with an @ only the named one gets it', async () => {
    open();
    const plain = await toChannel('Why is the bar slow?');
    expect(targets(plain)).toEqual([`${SCOUT} queued`]);
    expect(refOf(plain)).toMatch(/^orchard:_owner:/);
    const state = await readSuperState(root, superIdOfMember('scout'));
    expect(state.queue.filter((q) => q.kind === 'thread-job')).toHaveLength(1);
    expect(targets(await toChannel('@Ranger look', { mentions: [{ target: 'member:orchard/ranger' }] }))).toEqual(['member:orchard/ranger queued']);
  });

  it('a channel with no member, and All, go to no one as before', async () => {
    open(null);
    expect(targets(await toChannel('a note'))).toEqual([]);
    expect(targets(await toChannel('a note', { channel: null }))).toEqual([]);
  });

  it('a follow-up in the thread needs no @, and the member reads what was said there before', async () => {
    open();
    const ref = refOf(await toChannel('Why is the bar slow?'));
    const st = await readSuperState(root, superIdOfMember('scout'));
    const answered = await threadReplyVerb({ ...as(superIdOfMember('scout')), state: st }, { ref, text: 'It redraws on every scroll.' });
    expect(answered.ok).toBe(true);
    expect(targets(await under(ref, 'Fix it today'))).toEqual([`${SCOUT} queued`]);
    await under(ref, 'And the tablet');
    const last = readThreadDetail(ref)!.entries.filter((e) => e.kind === 'user').at(-1)!;
    const quote = quotePostFor(ref, 'orchard', 'orchard', undefined, last.handoffs![0].id);
    expect(quote).toMatch(/Why is the bar slow\?[\s\S]*It redraws on every scroll\.[\s\S]*The owner \([^)]*\): Fix it today/);
    // The message being handed over rides in the owner relay, never twice.
    expect(quote).not.toContain('And the tablet');
  });

  it('a message he left there before the channel had a member is answered by it now', async () => {
    open(null);
    const ref = refOf(await toChannel('a note'));
    expect(replyTargetsOf(ref).targets).toEqual([]);
    writeChannel('member', { id: 'phone-app', member: { project: 'orchard', slug: 'scout' } });
    expect(targets(await under(ref, 'still open?'))).toEqual([`${SCOUT} queued`]);
  });

  it('a removed member: the channel and its posts stay, it has no owner, and his words say who did not get them', async () => {
    open();
    const ref = refOf(await toChannel('first'));
    rmSync(join(root, 'agents', 'scout.md'), { force: true });
    rmSync(join(root, 'automations', 'scout.md'), { force: true });
    expect(unreadSummary().channels[0]).toMatchObject({ id: 'phone-app', member: { state: 'gone' } });
    expect(readThreadDetail(ref)?.post.channel).toBe('phone-app');
    const out = await toChannel('anyone?');
    expect(targets(out)).toEqual([`${SCOUT} refused`]);
    expect(readThreadDetail(refOf(out))?.post).toMatchObject({ channel: 'phone-app', handed: [{ state: 'refused', line: 'No AI Team member "scout" in orchard' }] });
  });

  it('a global agent\'s channel reaches it in the channel\'s project, wherever he writes from', async () => {
    createGlobalAgent({ slug: 'scribe', title: 'Scribe', prompt: 'You are Scribe.' }, { approve: { now: new Date() } });
    writeChannel('create', { name: 'Docs' });
    // Left there from lantern before the channel had a member.
    const early = refOf(await toChannel('Any docs yet?', { channel: 'docs', vault: 'lantern' }));
    expect(early).toMatch(/^lantern:/);
    writeChannel('member', { id: 'docs', member: { project: 'orchard', slug: 'scribe' } });
    const jobs = async (name: string) => (await readSuperState(join(projects, name, '_dream_context'), superIdOfMember('scribe'))).queue.filter((q) => q.kind === 'thread-job').length;

    const said = await toChannel('Why is this broken?', { channel: 'docs', vault: 'lantern' });
    expect(targets(said)).toEqual(['global:scribe queued']);
    expect(refOf(said)).toMatch(/^orchard:_owner:/);
    expect(targets(await under(refOf(said), 'And the index?'))).toEqual(['global:scribe queued']);
    expect(targets(await under(early, 'Now?'))).toEqual(['global:scribe queued']);
    expect(targets(await under(early, 'And now?'))).toEqual(['global:scribe queued']);
    expect(await jobs('orchard')).toBe(4);
    expect(await jobs('lantern')).toBe(0);

    // Typing its @ is the same as leaving it out, there and under a post kept elsewhere.
    const at = { mentions: [{ target: 'global:scribe' }] };
    const named = await toChannel('@Scribe find why', { channel: 'docs', ...at });
    expect(refOf(named)).toMatch(/^orchard:_owner:/);
    await under(refOf(named), 'Fix it');
    expect(await jobs('orchard')).toBe(6);
    expect(await jobs('lantern')).toBe(0);
  });

  it('a follow-up stays in the project the global agent worked in, whatever the channel says since', async () => {
    createGlobalAgent({ slug: 'scribe', title: 'Scribe', prompt: 'You are Scribe.' }, { approve: { now: new Date() } });
    writeChannel('create', { name: 'Docs' });
    const jobs = async (name: string) => (await readSuperState(join(projects, name, '_dream_context'), superIdOfMember('scribe'))).queue.filter((q) => q.kind === 'thread-job').length;
    const ref = refOf(await toChannel('@Scribe look', { channel: 'docs', vault: 'lantern', mentions: [{ target: 'global:scribe' }] }));
    writeChannel('member', { id: 'docs', member: { project: 'orchard', slug: 'scribe' } });
    await under(ref, 'Fix it');
    await under(ref, '@Scribe and the index', { mentions: [{ target: 'global:scribe' }] });
    expect([await jobs('lantern'), await jobs('orchard')]).toEqual([3, 0]);
  });

  it('the member list means a global agent in the project on screen, and names it', async () => {
    createGlobalAgent({ slug: 'scribe', title: 'Scribe', prompt: 'You are Scribe.' }, { approve: { now: new Date() } });
    const at = async (near: string | null) => (await listThreadTargets({ near })).find((r) => r.target === 'global:scribe')?.project;
    expect([await at('orchard'), await at('lantern'), await at(null)]).toEqual(['orchard', 'lantern', 'lantern']);
  });

  it('a phone without the member\'s project is refused, and learns no name', async () => {
    open();
    const phone = { exposed: ['lantern'] };
    expect(targets(await toChannel('hi', { phone, via: 'phone' }))).toBe('phone_unavailable');
    expect(unreadSummary({ phone }).channels[0].member).toEqual({ state: 'away' });
    expect(targets(await toChannel('hi', { phone: { exposed: ['orchard'] }, via: 'phone' }))).toEqual([`${SCOUT} queued`]);
  });
});

describe('the member\'s own posts', () => {
  it('a session post with no channel lands in its channel; a named one and another author\'s do not', async () => {
    open();
    writeChannel('create', { name: 'News' });
    const at = async (id: string, b: Record<string, unknown>) => { await tick(); const o = await threadPostVerb(as(id), b); return o.ok ? o.result.channel : o.error; };
    expect(await at(superIdOfMember('scout'), { title: 'Morning' })).toBe('phone-app');
    expect(await at(superIdOfMember('scout'), { title: 'Release', channel: 'news' })).toBe('news');
    expect(await at(superIdOfMember('ranger'), { title: 'Other' })).toBeNull();
    expect(await at('main', { title: 'Super' })).toBeNull();
    writeChannel('archive', { id: 'phone-app' });
    expect(await at(superIdOfMember('scout'), { title: 'Evening' })).toBeNull();
  });

  it('a routine\'s post too, and what he writes under it goes to the member', async () => {
    open();
    expect(threadsPostFields({ title: 'T' }, HOME, { project: 'orchard', slug: 'scout' })).toEqual({ fields: { title: 'T', channel: 'phone-app' } });
    expect(threadsPostFields({}, HOME, { project: 'lantern', slug: 'scout' })).toEqual({ fields: {} });
    const runId = new Date(Date.now() - 60_000).toISOString();
    appendThreadEntry(root, 'scout', { runId, kind: 'agent', text: 'Two things worth doing.', via: 'cli', title: 'Today', channel: 'phone-app' });
    const ref = `orchard:scout:${runId}`;
    expect(readThreadDetail(ref)?.post).toMatchObject({ source: 'run', channel: 'phone-app' });
    expect(targets(await under(ref, 'Do the first'))).toEqual([`${SCOUT} queued`]);
    expect(quotePostFor(ref, 'orchard', 'orchard')).toContain('Two things worth doing.');
  });

  it('a run\'s post outside its channel goes to its member too', () => {
    const runId = new Date(Date.now() - 60_000).toISOString();
    appendThreadEntry(root, 'scout', { runId, kind: 'agent', text: 'Hello.', via: 'cli', title: 'Today' });
    expect(replyTargetsOf(`orchard:scout:${runId}`).targets).toEqual([SCOUT]);
  });

  it('its run is told its posts land there, another member\'s run gets the list', () => {
    const c = open();
    expect(threadsPostSentence([c], { slug: 'scout', projectRoot: join(projects, 'orchard') })).toContain('a channel of your own');
    expect(threadsPostSentence([c], { slug: 'ranger', projectRoot: join(projects, 'orchard') })).toContain('"Phone app"');
  });
});

describe('unread', () => {
  const count = () => { const u = unreadSummary(); return { all: u.count, priority: u.priority, ...Object.fromEntries(u.channels.map((c) => [c.id, c.unread])) }; };

  it('a member\'s post in any of his channels counts there and on Threads, goes read, and rings nothing', async () => {
    open();
    writeChannel('create', { name: 'News' });
    const rung: unknown[] = [];
    setThreadPrioritySink((p) => { rung.push(p); return 1; });
    try {
      const post = async (id: string, b: Record<string, unknown>) => { await tick(); const o = await threadPostVerb(as(id), b); if (!o.ok) throw new Error(o.error); return String(o.result.ref); };
      // In no channel, or by the Super: as before, nothing.
      await post(superIdOfMember('ranger'), { title: 'In All only' });
      await post('main', { title: 'The Super', channel: 'phone-app' });
      expect(count()).toEqual({ all: 0, priority: false, 'phone-app': 0, news: 0 });
      // A channel nobody was set as the owner of (26 Dec: his twelve channels were all like this).
      const news = await post(superIdOfMember('scout'), { title: 'In news', channel: 'news' });
      expect(count()).toEqual({ all: 1, priority: false, 'phone-app': 0, news: 1 });
      markPostRead(news, readThreadDetail(news)!.post.lastId);
      expect(count()).toMatchObject({ all: 0, news: 0 });

      const ref = await post(superIdOfMember('scout'), { title: 'Morning' });
      await tick(); // a ref is its millisecond: without the wait the two posts can share one
      const runId = new Date().toISOString();
      appendThreadEntry(root, 'scout', { runId, kind: 'agent', text: 'Two things.', via: 'cli', title: 'Today', channel: 'phone-app' });
      expect(count()).toEqual({ all: 2, priority: false, 'phone-app': 2, news: 0 });
      expect(rung).toEqual([]);

      const read = (r: string) => markPostRead(r, readThreadDetail(r)!.post.lastId);
      read(ref);
      expect(count()).toMatchObject({ all: 1, 'phone-app': 1 });
      read(`orchard:scout:${runId}`);
      expect(count()).toMatchObject({ all: 0, 'phone-app': 0 });
    } finally { setThreadPrioritySink(null); }
  });

  it('a job with no agent behind it, an archived channel and no channel at all do not count', () => {
    expect(isMemberChannelPost({ kind: 'run' }, { archived: false })).toBe(true);
    expect(isMemberChannelPost({ kind: 'run', noAgent: true }, { archived: false })).toBe(false);
    expect(isMemberChannelPost({ kind: 'member' }, { archived: true })).toBe(false);
    expect(isMemberChannelPost({ kind: 'member' }, undefined)).toBe(false);
  });

  it('a run that said it in a channel ends in silence; one that posted in All only, or nothing, does not', () => {
    writeChannel('create', { name: 'News' });
    const run = (over: Record<string, unknown> | null) => {
      const runId = new Date(Date.now() - Math.floor(Math.random() * 1e6)).toISOString();
      return over ? [appendThreadEntry(root, 'scout', { runId, kind: 'agent', text: 'Two things.', via: 'cli', title: 'Today', ...over })] : [];
    };
    expect(runToldInThreads(root, 'scout', run({ channel: 'news' }))).toBe(true);
    expect(runToldInThreads(root, 'scout', run({ priority: 'priority' }))).toBe(true);
    expect(runToldInThreads(root, 'scout', run({}))).toBe(false);
    expect(runToldInThreads(root, 'scout', run(null))).toBe(false);
    // He asked for it himself (AI Team, a board): that run is not in Threads, so its end rings.
    const askedAt = new Date(Date.now() - 2e6);
    const runId = askedAt.toISOString();
    const asked = [
      appendThreadEntry(root, 'scout', { runId, now: askedAt, kind: 'user', text: 'Make me a plan.' }),
      appendThreadEntry(root, 'scout', { runId, kind: 'agent', text: 'Here it is.', via: 'cli', title: 'Plan', channel: 'news', priority: 'priority' }),
    ];
    expect(runToldInThreads(root, 'scout', asked)).toBe(false);
    writeChannel('archive', { id: 'news' });
    expect(runToldInThreads(root, 'scout', run({ channel: 'news' }))).toBe(false);
  });
});

describe('an answer to his words rings on his phone', () => {
  it('once per answer, saying where he wrote; a post of its own accord rings nothing', async () => {
    const rung: ThreadAnswerPush[] = [];
    setThreadAnswerSink((p) => { rung.push(p); return 1; });
    try {
      open();
      const ref = refOf(await toChannel('Why is the bar slow?', { via: 'phone', phone: { exposed: ['orchard'] } }));
      const st = await readSuperState(root, superIdOfMember('scout'));
      expect(await threadReplyVerb({ ...as(superIdOfMember('scout')), state: st }, { ref, text: 'It redraws.' })).toMatchObject({ ok: true });
      expect(rung).toEqual([expect.objectContaining({ vault: 'orchard', from: 'orchard', author: 'Scout', slug: 'scout', ref, fromPhone: true })]);
      expect(JSON.stringify(rung)).not.toContain('redraws');

      await tick();
      const own = await threadPostVerb(as(superIdOfMember('scout')), { title: 'Morning' });
      if (!own.ok) throw new Error(own.error);
      await tick();
      expect(await threadReplyVerb(as(superIdOfMember('scout')), { ref: own.result.ref, text: 'More on it.' })).toMatchObject({ ok: true });
      expect(rung).toHaveLength(1);
      // He wrote under it: what comes back is an answer.
      await under(String(own.result.ref), 'And the tablet?');
      await tick();
      expect(await threadReplyVerb({ ...as(superIdOfMember('scout')), state: await readSuperState(root, superIdOfMember('scout')) }, { ref: own.result.ref, text: 'It too.' })).toMatchObject({ ok: true });
      expect(rung).toHaveLength(2);
      expect(rung[1]).toMatchObject({ ref: own.result.ref, fromPhone: false });
    } finally { setThreadAnswerSink(null); }
  });
});

describe('a long thread', () => {
  it('keeps the newest words within the cap', async () => {
    open();
    const ref = refOf(await toChannel('Start'));
    for (let i = 0; i < 8; i++) await under(ref, `note ${i} ${'x'.repeat(1200)}`);
    const quote = quotePostFor(ref, 'orchard', 'orchard');
    expect(quote.length).toBeLessThanOrEqual(THREAD_QUOTE_MAX);
    expect(quote).toContain('Start');
    expect(quote).toContain('note 7');
    expect(quote).not.toContain('note 0');
    expect(quote).toContain('(earlier ones left out)');
  });
});

describe('who may set it', () => {
  it('the Super\'s verb: main only, its own project\'s member, a taken name refused, never doubled', () => {
    expect(superVerbRefusal(superIdOfMember('scout'), 'thread-channel')).toMatchObject({ error: 'main_only' });
    expect(superVerbRefusal('main', 'thread-channel')).toBeNull();
    expect(setProjectChannel('orchard', { op: 'create', name: 'Phone app', purpose: 'The phone', member: 'scout' })).toMatchObject({ ok: true, result: { channel: { id: 'phone-app', member: { project: 'orchard', slug: 'scout' } } } });
    expect(setProjectChannel('orchard', { op: 'create', name: 'phone APP', member: 'ranger' })).toMatchObject({ ok: false, status: 409, error: 'channel_exists' });
    expect(setProjectChannel('orchard', { op: 'create', name: 'Ghost', member: 'nobody' })).toMatchObject({ ok: false, status: 404, error: 'unknown_member' });
    expect(listChannels()).toHaveLength(1);
    expect(setProjectChannel('lantern', { op: 'member', id: 'phone-app', member: null })).toMatchObject({ ok: false, status: 403, error: 'other_project' });
    expect(setProjectChannel('orchard', { op: 'member', id: 'phone-app', member: 'ranger' })).toMatchObject({ ok: true });
    expect(setProjectChannel('orchard', { op: 'member', id: 'phone-app', member: null })).toMatchObject({ ok: true });
    expect(listChannels()[0].member).toBeUndefined();
    expect(setProjectChannel('orchard', { op: 'archive', id: 'phone-app' })).toMatchObject({ ok: false, status: 400 });
  });

  it('the CLI calls the server unless it is the owner\'s terminal', async () => {
    const calls: unknown[] = [];
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const run = async (...args: string[]) => {
      const program = new Command();
      registerThreadsCommand(program, { ownerTerminal: () => false, call: async (verb, body) => { calls.push({ verb, body }); return { status: 200, body: { ok: true, result: { channel: { id: 'phone-app', name: 'Phone app' } } } }; } });
      await program.parseAsync(['node', 'dc', 'threads', 'channel', ...args]);
    };
    try {
      await run('create', 'Phone app', '--purpose', 'The phone', '--member', 'scout');
      await run('member', 'phone-app', '--none');
      await run('member', 'phone-app');
    } finally { out.mockRestore(); err.mockRestore(); process.exitCode = 0; }
    expect(calls).toEqual([
      { verb: 'thread-channel', body: { op: 'create', name: 'Phone app', purpose: 'The phone', member: 'scout' } },
      { verb: 'thread-channel', body: { op: 'member', id: 'phone-app', member: null } },
    ]);
    expect(existsSync(channelsPath())).toBe(false);
  });

  it('the route: the owner only, and a member that exists', async () => {
    const KEY = 'c3'.repeat(32);
    const page = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    const post = async (headers: Record<string, string>, body: Record<string, unknown>) => {
      const res = { status: 0, json: {} as Record<string, unknown>, headersSent: false, setHeader: () => {}, writeHead(s: number) { this.status = s; }, end(b?: string) { this.json = b ? JSON.parse(b) : {}; } };
      await THREADS_HANDLERS.channels({ headers, url: '/', method: 'POST', socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage, res as unknown as ServerResponse, body);
      return res;
    };
    setOwnerKey(KEY);
    try {
      const create = { op: 'create', name: 'Phone app', member: { project: 'orchard', slug: 'scout' } };
      expect((await post({}, create)).status).toBe(403);
      expect(listChannels()).toEqual([]);
      const owner = { ...page, [OWNER_KEY_HEADER]: KEY };
      expect((await post(owner, { ...create, member: { project: 'orchard', slug: 'nobody' } })).json).toMatchObject({ error: 'unknown_member' });
      expect((await post(owner, create)).json).toMatchObject({ ok: true, channel: { member: { slug: 'scout' } } });
      expect((await post(owner, { op: 'member', id: 'phone-app', member: null })).status).toBe(200);
      expect(listChannels()[0].member).toBeUndefined();
    } finally { setOwnerKey(null); }
  });
});

describe('the file', () => {
  const old = { id: 'news', name: 'News', purpose: '', archived: false, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
  it('an old file loads; a malformed member costs the field, never the channel', () => {
    mkdirSync(join(HOME, '.dreamcontext', 'threads'), { recursive: true });
    writeFileSync(channelsPath(), JSON.stringify([old, { ...old, id: 'odd', name: 'Odd', member: { project: 'orchard', slug: '../x' } }]));
    expect(listChannels()).toEqual([old, { ...old, id: 'odd', name: 'Odd' }]);
  });

  it('stays a list whose rows have every field an older version checks; a rename keeps the member', () => {
    open();
    writeChannel('rename', { id: 'phone-app', name: 'Phone' });
    const rows = JSON.parse(readFileSync(channelsPath(), 'utf-8')) as Record<string, unknown>[];
    expect(rows).toEqual([expect.objectContaining({ id: 'phone-app', name: 'Phone', purpose: 'The phone', archived: false, createdAt: expect.any(String), updatedAt: expect.any(String), member: { project: 'orchard', slug: 'scout' } })]);
  });
});
