/**
 * Threads routes (plan threads C4, criteria 11 and 16): the owner gate on every POST, channel ops,
 * the phone view (an answer from a project not on the phone is a bodyless line, never counted), and
 * say → a thread-job on the target's Super record. Invented projects ("orchard", "lantern"), a
 * scratch HOME; handlers driven directly with fake requests.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/threads-routes-home-`);
});

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { markPhoneSocket, setMacExposedVaults } from '../../src/server/phone-origin.js';
import { readSuperState, resetSuperIndex, SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { _resetSuperInbox } from '../../src/lib/super/inbox.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { appendPostEntry, appendThreadEntry } from '../../src/lib/automations/threads.js';
import { readOwnerTurns } from '../../src/lib/owner-words.js';
import { markPostRead, postReadMark } from '../../src/lib/threads/read.js';
import { _resetHandoffEvents } from '../../src/lib/threads/handoff.js';
import { THREADS_HANDLERS, handleThreadsChannels, handleThreadsSay } from '../../src/server/routes/threads.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';

const HOME = homedir();
const KEY = 'c3'.repeat(32);
const PAGE = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const OWNER = { ...PAGE, [OWNER_KEY_HEADER]: KEY };
const HIDDEN = 'An answer from a project not on this phone';
let projects: string;

type Res = ServerResponse & { status: number; json: Record<string, unknown> };
function res(): Res {
  const out = { status: 0, json: {} as Record<string, unknown>, headersSent: false } as unknown as Res;
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  (out as unknown as { setHeader: () => void }).setHeader = () => {};
  return out;
}
const deskReq = (headers: Record<string, string>, url = '/') =>
  ({ headers, url, method: 'POST', socket: { remoteAddress: '127.0.0.1' } }) as unknown as IncomingMessage;
function phoneReq(url = '/'): IncomingMessage {
  const socket = { remoteAddress: '127.0.0.1' };
  markPhoneSocket(socket);
  return { headers: {}, url, method: 'GET', socket } as unknown as IncomingMessage;
}

function vault(name: string): string {
  const root = join(projects, name, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: `sup-${name}`, enabled: true }));
  return root;
}
function register(...names: string[]): void {
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: names.map((n) => ({ name: n, path: join(projects, n) })) }));
}
const channelsFile = () => join(HOME, '.dreamcontext', 'threads', 'channels.json');

let alpha: string;
let beta: string;
beforeEach(() => {
  resetSuperIndex();
  _resetSuperInbox();
  _resetHandoffEvents();
  setOwnerKey(KEY);
  rmSync(join(HOME, '.dreamcontext'), { recursive: true, force: true });
  projects = join(HOME, `p-${Math.random().toString(36).slice(2)}`);
  alpha = vault('orchard');
  beta = vault('lantern');
  register('orchard', 'lantern');
});
afterEach(() => { setOwnerKey(null); setMacExposedVaults([]); _resetSuperInbox(); rmSync(projects, { recursive: true, force: true }); });

// A Priority post: since okunmadi-sayisi (dd02fa3ba, owner 18 Dec) only his posts, Priority ones and
// questions raise the unread count, and these tests are about that count and its read marks.
function post(root: string, vaultName: string, title: string): string {
  const e = appendPostEntry(root, '_super', { role: 'agent', title, text: 'Body of the report.', priority: 'priority' });
  return `${vaultName}:_super:${e.runId}`;
}

describe('the owner gate (criterion 11)', () => {
  it('a no-Origin loopback POST to say is 403 and nothing is queued or written', async () => {
    const ref = post(alpha, 'orchard', 'Release notes');
    const r = res();
    await handleThreadsSay(deskReq({}), r);
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('owner_page_only');
    const s = await readSuperState(alpha);
    expect(s.queue.some((q) => q.kind === 'thread-job')).toBe(false);
    // The body was never read: the handler cannot even have seen the ref.
    expect(ref).toMatch(/^orchard:_super:/);
  });

  it('a no-Origin loopback POST to channels is 403 and no channel file appears', async () => {
    const r = res();
    await handleThreadsChannels(deskReq({}), r);
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('owner_page_only');
    expect(existsSync(channelsFile())).toBe(false);
  });

  it('an Origin without the owner key is refused too', async () => {
    const r = res();
    await THREADS_HANDLERS.channels(deskReq(PAGE), r, { op: 'create', name: 'Design' });
    expect(r.status).toBe(403);
    expect(existsSync(channelsFile())).toBe(false);
  });
});

describe('channels (C9)', () => {
  it('create, a duplicate name 409, rename, purpose, archive', async () => {
    const make = res();
    await THREADS_HANDLERS.channels(deskReq(OWNER), make, { op: 'create', name: 'Design', purpose: 'Screens and drawings' });
    expect(make.status).toBe(200);
    const id = (make.json.channel as { id: string }).id;
    expect(id).toBe('design');

    const twin = res();
    await THREADS_HANDLERS.channels(deskReq(OWNER), twin, { op: 'create', name: 'design' });
    expect(twin.status).toBe(409);
    expect(twin.json.error).toBe('channel_exists');

    const rename = res();
    await THREADS_HANDLERS.channels(deskReq(OWNER), rename, { op: 'rename', id, name: 'Design review' });
    expect(rename.status).toBe(200);
    expect((rename.json.channel as { id: string; name: string })).toMatchObject({ id: 'design', name: 'Design review' });

    const purpose = res();
    await THREADS_HANDLERS.channels(deskReq(OWNER), purpose, { op: 'purpose', id, purpose: 'Every screen before it ships' });
    expect(purpose.status).toBe(200);

    const archive = res();
    await THREADS_HANDLERS.channels(deskReq(OWNER), archive, { op: 'archive', id });
    expect(archive.status).toBe(200);
    expect((archive.json.channel as { archived: boolean }).archived).toBe(true);

    const bad = res();
    await THREADS_HANDLERS.channels(deskReq(OWNER), bad, { op: 'delete', id });
    expect(bad.status).toBe(400);
  });
});

describe('the phone view (criterion 16)', () => {
  it('sees only exposed projects; an answer from a project not on the phone is a bodyless line and is not counted', async () => {
    const ref = post(alpha, 'orchard', 'Weekly numbers');
    const hiddenBody = 'Lantern-only figures, never on the phone';
    appendPostEntry(beta, '_super', { role: 'agent', text: hiddenBody, replyTo: ref });
    post(beta, 'lantern', 'Lantern private plan');
    setMacExposedVaults(['orchard']);

    // Mark the post itself read: only the reply under it could make it unread now.
    const deskDetail = res();
    await THREADS_HANDLERS.detail(deskReq(OWNER, `/api/threads/${encodeURIComponent(ref)}`), deskDetail, ref);
    expect(deskDetail.status).toBe(200);
    const postEntries = (deskDetail.json.entries as Array<{ id: string }>) ?? [];
    expect(postEntries.length).toBeGreaterThan(0);
    markPostRead(ref, postEntries[postEntries.length - 1]!.id);

    const feed = res();
    await THREADS_HANDLERS.feed(phoneReq('/api/threads'), feed);
    expect(feed.status).toBe(200);
    const text = JSON.stringify(feed.json);
    expect(text).toContain('Weekly numbers');
    expect(text).not.toContain('Lantern private plan');
    expect(text).not.toContain(hiddenBody);
    expect(text).toContain(HIDDEN);

    const phoneCount = res();
    await THREADS_HANDLERS.unread(phoneReq('/api/threads/unread'), phoneCount);
    expect(phoneCount.json.count).toBe(0);
    const deskCount = res();
    await THREADS_HANDLERS.unread(deskReq(OWNER, '/api/threads/unread'), deskCount);
    expect(Number(deskCount.json.count)).toBeGreaterThanOrEqual(1);

    // A lantern ref is refused outright on the phone.
    const lanternRef = `lantern:_super:${new Date().toISOString()}`;
    const refused = res();
    await THREADS_HANDLERS.detail(phoneReq(), refused, lanternRef);
    expect(refused.status).toBe(403);
    expect(refused.json.error).toBe('phone_unavailable');
  });

  it('the phone\'s targets hold no global agent and no unexposed project', async () => {
    setMacExposedVaults(['orchard']);
    const r = res();
    await THREADS_HANDLERS.targets(phoneReq('/api/threads/targets'), r);
    const rows = r.json.targets as Array<{ target: string; kind: string; project: string | null }>;
    expect(rows.some((t) => t.project === 'lantern')).toBe(false);
    expect(rows.some((t) => t.kind === 'global')).toBe(false);
  });

  it('every Threads route has a policy row', () => {
    for (const k of ['GET /api/threads', 'GET /api/threads/unread', 'GET /api/threads/targets', 'GET /api/threads/:ref', 'POST /api/threads/read', 'POST /api/threads/say', 'POST /api/threads/channels']) {
      expect(ROUTE_POLICY[k]?.allow, k).toBe(true);
    }
  });
});

describe('say → thread-job (C5)', () => {
  it('a plain reply on a Super\'s post queues one thread-job on that Super\'s record', async () => {
    const ref = post(alpha, 'orchard', 'Plan for the launch');
    const r = res();
    await THREADS_HANDLERS.say(deskReq(OWNER), r, { ref, text: 'Ship it on Monday.' }, {});
    expect(r.status).toBe(202);
    const handoffs = r.json.handoffs as Array<{ target: string; state: string }>;
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).toMatchObject({ target: 'super:orchard', state: 'queued' });
    const s = await readSuperState(alpha);
    const job = s.queue.find((q) => q.kind === 'thread-job');
    expect(job?.thread).toMatchObject({ ref, intent: 'job' });
    // The job quotes the post (server-built data); his words ride only in the owner relay.
    expect(job?.text).toContain('Plan for the launch');
    expect(job?.text).toContain('Body of the report.');
    expect(job?.text).not.toContain('Ship it on Monday.');
    expect((job?.owner as { own?: string } | undefined)?.own).toBe('Ship it on Monday.');
    expect(readOwnerTurns({ home: HOME }).some((t) => t.own === 'Ship it on Monday.')).toBe(true);
  });

  it('a reply from another project shows in the quote only as a bodyless line', async () => {
    const ref = post(alpha, 'orchard', 'Pricing page');
    vault('harbor');
    register('orchard', 'lantern', 'harbor');
    const harbor = join(projects, 'harbor', '_dream_context');
    appendPostEntry(harbor, '_super', { role: 'agent', text: 'Harbor-only numbers', replyTo: ref });
    const r = res();
    await THREADS_HANDLERS.say(deskReq(OWNER), r, { ref, text: 'Check this.', mentions: [{ target: 'super:lantern', intent: 'job' }] }, {});
    expect(r.status).toBe(202);
    const job = (await readSuperState(beta)).queue.find((q) => q.kind === 'thread-job');
    expect(job?.text).toContain('Pricing page');
    expect(job?.text).not.toContain('Harbor-only numbers');
    expect(job?.text).toContain('An answer from another project');
  });

  it('the chosen intent reaches the plain reply\'s hand-off (fyi), and job stays the default', async () => {
    const ref = post(alpha, 'orchard', 'Brand colours');
    const r = res();
    await THREADS_HANDLERS.say(deskReq(OWNER), r, { ref, text: 'Just so you know: teal is out.', intent: 'fyi' }, {});
    expect(r.status).toBe(202);
    const jobs = (await readSuperState(alpha)).queue.filter((q) => q.kind === 'thread-job');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.thread).toMatchObject({ ref, intent: 'fyi' });
  });

  it('a mention without its own intent takes the body\'s intent', async () => {
    const ref = post(alpha, 'orchard', 'Hiring plan');
    const r = res();
    await THREADS_HANDLERS.say(deskReq(OWNER), r, { ref, text: 'For your notes.', intent: 'fyi', mentions: [{ target: 'super:lantern' }] }, {});
    expect(r.status).toBe(202);
    expect((await readSuperState(beta)).queue.find((q) => q.kind === 'thread-job')?.thread).toMatchObject({ ref, intent: 'fyi' });
  });

  it('an intent that is not job or fyi is 400 and nothing is queued, written or ledgered', async () => {
    const ref = post(alpha, 'orchard', 'Roadmap');
    for (const intent of ['maybe', 1, true, '', 'JOB']) {
      const r = res();
      await THREADS_HANDLERS.say(deskReq(OWNER), r, { ref, text: 'Strict please', intent }, {});
      expect(r.status, String(intent)).toBe(400);
      expect(r.json.error).toBe('invalid_args');
    }
    expect((await readSuperState(alpha)).queue.some((q) => q.kind === 'thread-job')).toBe(false);
    expect(readOwnerTurns({ home: HOME }).some((t) => t.own === 'Strict please')).toBe(false);
  });

  it('fyi on a legacy run post still resumes the run with his text as typed', async () => {
    const runId = new Date(Date.now() - 60_000).toISOString();
    appendThreadEntry(alpha, 'digest', { runId, kind: 'agent', text: 'Morning digest', via: 'cli' });
    const ref = `orchard:digest:${runId}`;
    const seen: Array<{ slug: string; runId: string; text: string }> = [];
    const r = res();
    await THREADS_HANDLERS.say(deskReq(OWNER), r, { ref, text: 'Nice, noted.', intent: 'fyi' }, {
      replyToRun: (_root, input) => { seen.push(input); return { ok: true, status: 200, body: {} }; },
    });
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ handoffs: [], reply: 'run', intent: 'fyi' });
    expect(seen).toEqual([{ slug: 'digest', runId, text: 'Nice, noted.' }]);
  });

  it('a refused run reply leaves no line in the owner ledger', async () => {
    const runId = new Date(Date.now() - 60_000).toISOString();
    appendThreadEntry(alpha, 'digest', { runId, kind: 'agent', text: 'Morning digest', via: 'cli' });
    const ref = `orchard:digest:${runId}`;
    const r = res();
    await THREADS_HANDLERS.say(deskReq(OWNER), r, { ref, text: 'Words that go nowhere' }, {
      replyToRun: () => ({ ok: false, status: 409, code: 'reply_disabled', message: 'Digest is turned off.' }),
    });
    expect(r.status).toBe(409);
    expect(readOwnerTurns({ home: HOME }).some((t) => t.own === 'Words that go nowhere')).toBe(false);
  });

  it('a mention of another project\'s Super goes there as fyi; an off Super is refused as a line', async () => {
    const ref = post(alpha, 'orchard', 'Design system update');
    writeFileSync(join(projects, 'orchard', '_dream_context', SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), enabled: false }));
    resetSuperIndex();
    const r = res();
    await THREADS_HANDLERS.say(deskReq(OWNER), r, {
      ref, text: 'Note the new colours.',
      mentions: [{ target: 'super:lantern', intent: 'fyi' }, { target: 'super:orchard', intent: 'job' }],
    }, {});
    expect(r.status).toBe(202);
    const handoffs = r.json.handoffs as Array<{ target: string; state: string; line?: string }>;
    expect(handoffs.find((h) => h.target === 'super:lantern')?.state).toBe('queued');
    expect(handoffs.find((h) => h.target === 'super:orchard')).toMatchObject({ state: 'refused', line: "orchard's Super Agent is off" });
    const s = await readSuperState(beta);
    expect(s.queue.find((q) => q.kind === 'thread-job')?.thread).toMatchObject({ ref, intent: 'fyi' });
  });
});

describe('read marks (C6, lastId)', () => {
  it('marks up to the client\'s lastId, never past the newest entry, and refuses a malformed one', async () => {
    const ref = post(alpha, 'orchard', 'Read me');
    const d = res();
    await THREADS_HANDLERS.detail(deskReq(OWNER), d, ref);
    const firstId = (d.json.entries as Array<{ id: string }>)[0]!.id;
    // An answer lands after the client fetched the detail.
    appendPostEntry(beta, '_super', { role: 'agent', text: 'A late answer', replyTo: ref });

    const r = res();
    await THREADS_HANDLERS.read(deskReq(OWNER), r, { ref, lastId: firstId });
    expect(r.status).toBe(200);
    expect(r.json.read).toBe(firstId);
    expect(postReadMark(ref)).toBe(firstId);

    const ahead = res();
    await THREADS_HANDLERS.read(deskReq(OWNER), ahead, { ref, lastId: 'zzzzzzzzz_zzzzzz' });
    expect(ahead.status).toBe(200);
    expect(ahead.json.read).not.toBe('zzzzzzzzz_zzzzzz');
    expect(String(ahead.json.read) > firstId).toBe(true);

    const bad = res();
    await THREADS_HANDLERS.read(deskReq(OWNER), bad, { ref, lastId: '../etc' });
    expect(bad.status).toBe(400);
  });
});

describe('seen in the feed (batch read, no click)', () => {
  it('marks every seen post in one call, drops the count, bounds each mark, skips what it cannot see', async () => {
    const a = post(alpha, 'orchard', 'First');
    const b = post(alpha, 'orchard', 'Second');
    const c = post(beta, 'lantern', 'Third');
    const before = res();
    await THREADS_HANDLERS.unread(deskReq(OWNER, '/api/threads/unread'), before);
    expect(before.json.count).toBe(3);

    const feed = res();
    await THREADS_HANDLERS.feed(deskReq(OWNER, '/api/threads'), feed);
    const posts = feed.json.posts as Array<{ ref: string; lastId: string }>;
    const lastOf = (ref: string) => posts.find((p) => p.ref === ref)!.lastId;

    const r = res();
    await THREADS_HANDLERS.read(deskReq(OWNER), r, {
      items: [
        { ref: a, lastId: lastOf(a) },
        { ref: b, lastId: 'zzzzzzzzz_zzzzzz' },
        { ref: 'orchard:_super:2020-01-01T00:00:00.000Z', lastId: lastOf(a) },
        { ref: c, lastId: '../etc' },
      ],
    });
    expect(r.status).toBe(200);
    expect(postReadMark(a)).toBe(lastOf(a));
    expect(postReadMark(b)).toBe(lastOf(b));
    expect(postReadMark(c)).toBeNull();

    const after = res();
    await THREADS_HANDLERS.unread(deskReq(OWNER, '/api/threads/unread'), after);
    expect(after.json.count).toBe(1);
  });

  it('an empty or junk batch is 400 and writes nothing; no owner proof is 403', async () => {
    const a = post(alpha, 'orchard', 'Seen');
    const feed = res();
    await THREADS_HANDLERS.feed(deskReq(OWNER, '/api/threads'), feed);
    const items = (feed.json.posts as Array<{ ref: string; lastId: string }>).map((p) => ({ ref: p.ref, lastId: p.lastId }));

    const junk = res();
    await THREADS_HANDLERS.read(deskReq(OWNER), junk, { items: [{ ref: 7 }] });
    expect(junk.status).toBe(400);

    const noOwner = res();
    await THREADS_HANDLERS.read(deskReq(PAGE), noOwner, { items });
    expect(noOwner.status).toBe(403);
    expect(postReadMark(a)).toBeNull();
  });
});
