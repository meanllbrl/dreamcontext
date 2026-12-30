import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** Doubled for the reply routes: a real resume spawns `claude`. Hoisted so the mock is
 *  in place before `automation-job.ts` binds it. */
const resumeWithMessage = vi.hoisted(() => vi.fn(async () => ({ status: 'ok', error: null, result: null })));
/** A reply to an agent waiting on a question is its ANSWER, so the answer path is doubled too. */
const resumeWithAnswer = vi.hoisted(() => vi.fn(async (_c: string, question: unknown) => ({ question, status: 'ok', error: null, result: null })));
vi.mock('../../src/lib/automations/verdict.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/automations/verdict.js')>()),
  resumeWithMessage,
  resumeWithAnswer,
}));
/** A reply starts a Super record write nobody awaits. afterEach deletes the project under it, and
 *  its late warning fails the whole run (vitest: closing rpc while onUserConsoleLog was pending).
 *  Nothing here asserts that record. */
vi.mock('../../src/lib/super/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/super/team.js')>()),
  noteTeamFollowUp: vi.fn(),
}));
/** The machine-local session binding — the authority a reply resolves through. Doubled so
 *  a test can say "this machine has run it" without running it. */
const latestBoundSession = vi.hoisted(() => vi.fn<() => string | null>(() => null));
vi.mock('../../src/lib/automations/session-registry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/automations/session-registry.js')>()),
  latestBoundSession,
}));

const {
  handleAutomationsThreads,
  handleAutomationsThreadGet,
  handleAutomationsThreadRead,
  handleAutomationsThreadReply,
  handleAutomationsReplyJob,
  handleAutomationsSay,
} = await import('../../src/server/routes/automations.js');
const { createAutomation, getAutomation, recordRun, setAutomationEnabled } =
  await import('../../src/lib/automations/store.js');
const { buildAskBlock } = await import('../../src/lib/automations/runner.js');
const { appendThreadEntry, readThread } = await import('../../src/lib/automations/threads.js');
const { approveAutomation, revokeApproval } = await import('../../src/lib/automations/registry.js');
const { createQuestion } = await import('../../src/lib/automations/hitl.js');
const { sayToAgent } = await import('../../src/server/routes/automations.js');
const { createWhiteboard } = await import('../../src/lib/whiteboards/store.js');
const { emptyWhiteboard, serializeWhiteboard } = await import('../../src/lib/whiteboards/format.js');
const { makeWidgetElement } = await import('../../src/lib/whiteboards/widgets.js');
const { onOwnerAtMac } = await import('../../src/lib/telegram/back-at-mac.js');
const { markPhoneSocket } = await import('../../src/server/phone-origin.js');

/**
 * The three routes the `#agents` feed reads. What is under test is the CONTRACT
 * the dashboard depends on — the shape of the payload, and the one rule that a
 * GET never consumes unread.
 */

function makeRes(): { res: ServerResponse; status: () => number; body: () => Record<string, unknown> } {
  let statusCode = 0;
  let responseBody: unknown = null;
  const res = {
    writeHead(code: number) { statusCode = code; },
    end(data: string) { try { responseBody = JSON.parse(data); } catch { responseBody = data; } },
    setHeader() {},
  } as unknown as ServerResponse;
  return { res, status: () => statusCode, body: () => responseBody as Record<string, unknown> };
}

function makeGetReq(url: string): IncomingMessage {
  return Object.assign(Readable.from([]), { method: 'GET', headers: {}, url }) as unknown as IncomingMessage;
}

function makePostReq(body?: unknown): IncomingMessage {
  const readable = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf-8')]);
  return Object.assign(readable, { method: 'POST', headers: {} }) as unknown as IncomingMessage;
}

let projectRoot: string;
let contextRoot: string;
let home: string;
let realHome: string | undefined;

// Two days back: the feed only looks at the last 14 calendar days, so a fixed date would age out.
const DAY = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
const RUN_A = `${DAY}T09:00:00.000Z`;
const RUN_B = `${DAY}T18:00:00.000Z`;

beforeEach(() => {
  realHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), 'dc-threads-routes-home-'));
  process.env.HOME = home;
  projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-threads-routes-')));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(contextRoot, { recursive: true });
  resumeWithMessage.mockReset();
  resumeWithMessage.mockResolvedValue({ status: 'ok', error: null, result: null });
  latestBoundSession.mockReset();
  latestBoundSession.mockReturnValue(null);
  createAutomation(contextRoot, { slug: 'digest', title: 'Daily digest', days: 'daily', at: '18:00', prompt: 'go' });

  appendThreadEntry(contextRoot, 'digest', {
    runId: RUN_A, kind: 'system', event: 'started', text: 'Run started.', via: 'runner',
    now: new Date(`${DAY}T09:00:01.000Z`),
  });
  appendThreadEntry(contextRoot, 'digest', {
    runId: RUN_B, kind: 'system', event: 'started', text: 'Run started.', via: 'runner',
    now: new Date(`${DAY}T18:00:01.000Z`),
  });
  appendThreadEntry(contextRoot, 'digest', {
    runId: RUN_B, kind: 'agent', text: 'WAU is down 4%.', via: 'cli',
    now: new Date(`${DAY}T18:04:00.000Z`),
  });
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('GET /api/automations/threads — the run slots ride on the feed, one per agent', () => {
  it('is {} while nothing runs, and carries one entry per agent with a run in flight', async () => {
    const idle = makeRes();
    await handleAutomationsThreads(makeGetReq('/api/automations/threads'), idle.res, {}, contextRoot);
    expect((idle.body() as unknown as { runSlots: unknown }).runSlots).toEqual({});

    createAutomation(contextRoot, { slug: 'crawler', title: 'Slow crawler', days: 'daily', at: '09:00', prompt: 'go' });
    const { startAutomationJob } = await import('../../src/server/automation-job.js');
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));
    startAutomationJob(contextRoot, 'digest');
    startAutomationJob(contextRoot, 'crawler');
    const busy = makeRes();
    await handleAutomationsThreads(makeGetReq('/api/automations/threads'), busy.res, {}, contextRoot);
    const slots = (busy.body() as unknown as { runSlots: Record<string, { startedAt: number }> }).runSlots;
    // Parallel across agents: BOTH are in flight, neither adopted into the other.
    expect(Object.keys(slots).sort()).toEqual(['crawler', 'digest']);
    expect(typeof slots.digest.startedAt).toBe('number');
    expect((busy.body() as unknown as { runSlot?: unknown }).runSlot).toBeUndefined();
    spy.mockRestore();
  });
});

describe('GET /api/automations/threads', () => {
  it('returns one message per run with its unread counts and the agent roster', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsThreads(makeGetReq('/api/automations/threads'), res, {}, contextRoot);

    expect(status()).toBe(200);
    const feed = body() as unknown as {
      messages: { runId: string; text: string; unread: boolean }[];
      unreadBySlug: Record<string, number>;
      unreadTotal: number;
      agents: { slug: string }[];
    };
    expect(feed.messages.map((m) => m.runId)).toEqual([RUN_A, RUN_B]);
    expect(feed.messages[1].text).toBe('WAU is down 4%.');
    // Two messages: RUN_A posted nothing (counts once), RUN_B posted once. The runner's
    // own `started` entries are never counted as messages of their own.
    expect(feed.unreadTotal).toBe(2);
    expect(feed.unreadBySlug).toEqual({ digest: 2 });
    expect(feed.agents.map((a) => a.slug)).toEqual(['digest']);
  });

  it('honours ?limit, keeping the newest', async () => {
    const { res, body } = makeRes();
    await handleAutomationsThreads(makeGetReq('/api/automations/threads?limit=1'), res, {}, contextRoot);
    expect((body() as unknown as { messages: { runId: string }[] }).messages.map((m) => m.runId)).toEqual([RUN_B]);
  });

  it('NEVER consumes unread — the badge survives any number of polls', async () => {
    for (let i = 0; i < 3; i++) {
      const { res } = makeRes();
      await handleAutomationsThreads(makeGetReq('/api/automations/threads'), res, {}, contextRoot);
    }
    const { res, body } = makeRes();
    await handleAutomationsThreads(makeGetReq('/api/automations/threads'), res, {}, contextRoot);
    expect((body() as unknown as { unreadTotal: number }).unreadTotal).toBe(2);
  });
});

describe('GET /api/automations/:slug/thread', () => {
  it('returns only the asked-for run\'s entries, in id order', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsThreadGet(
      makeGetReq(`/api/automations/digest/thread?run=${encodeURIComponent(RUN_B)}`),
      res, { slug: 'digest' }, contextRoot,
    );
    expect(status()).toBe(200);
    const payload = body() as unknown as { entries: { runId: string; event?: string; text: string }[]; title: string };
    expect(payload.title).toBe('Daily digest');
    expect(payload.entries).toHaveLength(2);
    expect(payload.entries.every((e) => e.runId === RUN_B)).toBe(true);
    expect(payload.entries[0].event).toBe('started');
  });

  it('with no run, returns the agent\'s whole channel', async () => {
    const { res, body } = makeRes();
    await handleAutomationsThreadGet(makeGetReq('/api/automations/digest/thread'), res, { slug: 'digest' }, contextRoot);
    expect((body() as unknown as { entries: unknown[] }).entries).toHaveLength(3);
  });

  it('404s an unknown slug', async () => {
    const { res, status } = makeRes();
    await handleAutomationsThreadGet(makeGetReq('/api/automations/nope/thread'), res, { slug: 'nope' }, contextRoot);
    expect(status()).toBe(404);
  });
});

describe('GET /api/automations/:slug/thread — the run\'s whole answer', () => {
  /** A finished run whose published document is at `outputPath`. */
  function recordFinished(outputPath: string): void {
    recordRun(contextRoot, 'digest', {
      firedAt: RUN_B, startedAt: RUN_B, finishedAt: RUN_B, status: 'ok', durationMs: 1000,
      outputPath, error: null, exitCode: 0, sessionId: null, costUsd: null, numTurns: null,
      permissionDenials: 0,
    });
  }
  async function answerOf(): Promise<{ path: string; text: string; truncated: boolean } | null> {
    const { res, body } = makeRes();
    await handleAutomationsThreadGet(
      makeGetReq(`/api/automations/digest/thread?run=${encodeURIComponent(RUN_B)}`),
      res, { slug: 'digest' }, contextRoot,
    );
    return (body() as unknown as { answer: { path: string; text: string; truncated: boolean } | null }).answer;
  }

  it('carries the published document, brain-relative and frontmatter-free — the detail behind the feed\'s one line', async () => {
    const dir = join(contextRoot, 'automations', 'output', 'digest');
    mkdirSync(dir, { recursive: true });
    const doc = join(dir, `${DAY}.md`);
    writeFileSync(doc, '---\nx: 1\n---\nWAU is down 4%.\n\n# Detail\n\nThree cohorts moved.\n');
    recordFinished(doc);
    const answer = await answerOf();
    expect(answer).not.toBeNull();
    expect(answer!.path).toBe(`automations/output/digest/${DAY}.md`); // brain-relative: POSIX on every OS
    expect(answer!.text.startsWith('WAU is down 4%.')).toBe(true);
    expect(answer!.text).toContain('Three cohorts moved.');
    expect(answer!.truncated).toBe(false);
  });

  it('refuses a document that is a symlink — a shared brain must not print what a link points at', async () => {
    const outside = join(projectRoot, 'secret.txt');
    writeFileSync(outside, 'apiKey=hunter2');
    const dir = join(contextRoot, 'automations', 'output', 'digest');
    mkdirSync(dir, { recursive: true });
    const link = join(dir, 'linked.md');
    symlinkSync(outside, link);
    recordFinished(link);
    expect(await answerOf()).toBeNull();
  });

  it('a frontmatter-only document is still a document — an empty answer, not null', async () => {
    const dir = join(contextRoot, 'automations', 'output', 'digest');
    mkdirSync(dir, { recursive: true });
    const doc = join(dir, `${DAY}.md`);
    writeFileSync(doc, '---\nx: 1\n---\n');
    recordFinished(doc);
    const answer = await answerOf();
    expect(answer).not.toBeNull();
    expect(answer!.text).toBe('');
  });

  it('returns rootId and replyCount equal to the feed message for the same run', async () => {
    const dir = join(contextRoot, 'automations', 'output', 'digest');
    mkdirSync(dir, { recursive: true });
    const doc = join(dir, `${DAY}.md`);
    writeFileSync(doc, 'WAU is down 4%.\n');
    recordFinished(doc);

    const thread = makeRes();
    await handleAutomationsThreadGet(
      makeGetReq(`/api/automations/digest/thread?run=${encodeURIComponent(RUN_B)}`),
      thread.res, { slug: 'digest' }, contextRoot,
    );
    const t = thread.body() as unknown as { rootId: string | null; replyCount: number; entries: { id: string; kind: string }[] };
    // The root is the agent's post (a scheduled run), so the panel does not repeat it.
    expect(t.rootId).toBe(t.entries.find((e) => e.kind === 'agent')?.id);

    const feed = makeRes();
    await handleAutomationsThreads(makeGetReq('/api/automations/threads'), feed.res, {}, contextRoot);
    const msg = (feed.body() as unknown as { messages: { runId: string; replyCount: number }[] })
      .messages.find((m) => m.runId === RUN_B);
    // The post is the root; the report is the one reply — in both places.
    expect(t.replyCount).toBe(1);
    expect(msg?.replyCount).toBe(t.replyCount);
  });

  it('is null for a run with no document, and for the whole-channel read', async () => {
    expect(await answerOf()).toBeNull();
    const { res, body } = makeRes();
    await handleAutomationsThreadGet(makeGetReq('/api/automations/digest/thread'), res, { slug: 'digest' }, contextRoot);
    expect((body() as unknown as { answer: unknown }).answer).toBeNull();
  });
});

describe('buildAskBlock — a `/name` picked from the channel\'s menu', () => {
  it('tells the run to load that skill, and says nothing when no `/name` was written', () => {
    expect(buildAskBlock('/whatsapp summarise unread')).toContain('Skill tool');
    expect(buildAskBlock('summarise my unread messages')).not.toContain('Skill tool');
    // A path is not a pick: `a/b` has no boundary before the slash.
    expect(buildAskBlock('look at src/lib and report')).not.toContain('Skill tool');
  });
});

describe('POST /api/automations/threads/read', () => {
  it('advances the watermark and reports the remaining unread', async () => {
    const { res: feedRes, body: feedBody } = makeRes();
    await handleAutomationsThreads(makeGetReq('/api/automations/threads'), feedRes, {}, contextRoot);
    const first = (feedBody() as unknown as { messages: { newestId: string }[] }).messages[0];

    const { res, status, body } = makeRes();
    await handleAutomationsThreadRead(
      makePostReq({ slug: 'digest', upToId: first.newestId }), res, {}, contextRoot,
    );
    expect(status()).toBe(200);
    expect((body() as unknown as { unread: { count: number } }).unread.count).toBe(2);
  });

  it('is monotonic — acking an older id leaves the watermark where it is', async () => {
    const { res: feedRes, body: feedBody } = makeRes();
    await handleAutomationsThreads(makeGetReq('/api/automations/threads'), feedRes, {}, contextRoot);
    const messages = (feedBody() as unknown as { messages: { newestId: string }[] }).messages;

    const ack = async (id: string): Promise<number> => {
      const { res, body } = makeRes();
      await handleAutomationsThreadRead(makePostReq({ slug: 'digest', upToId: id }), res, {}, contextRoot);
      return (body() as unknown as { unread: { count: number } }).unread.count;
    };
    expect(await ack(messages[1].newestId)).toBe(0);
    expect(await ack(messages[0].newestId)).toBe(0);
  });

  it('400s a body without a slug or an id, and 404s an unknown slug', async () => {
    const bad = makeRes();
    await handleAutomationsThreadRead(makePostReq({ slug: 'digest' }), bad.res, {}, contextRoot);
    expect(bad.status()).toBe(400);

    const missing = makeRes();
    await handleAutomationsThreadRead(makePostReq({ slug: 'nope', upToId: 'x' }), missing.res, {}, contextRoot);
    expect(missing.status()).toBe(404);
  });
});

// ─── The reply route ───────────────────────────────────────────────────────

/** Newest run in the seeded fixture — the only one the reply route accepts. */
const NEWEST = RUN_B;

/** Make the fixture repliable: approved, enabled, and bound on this machine. */
function makeRepliable(): void {
  const manifest = getAutomation(contextRoot, 'digest')!;
  approveAutomation(projectRoot, manifest, new Date(), home);
  latestBoundSession.mockReturnValue('sess-abc');
}

async function reply(body: unknown, slug = 'digest') {
  const r = makeRes();
  await handleAutomationsThreadReply(makePostReq(body), r.res, { slug }, contextRoot);
  return r;
}

describe('POST /api/automations/:slug/thread/reply — the refusal ladder, in order', () => {
  it('404s an unknown slug', async () => {
    const { status } = await reply({ text: 'hi', runId: NEWEST }, 'nope');
    expect(status()).toBe(404);
  });

  it('409 reply_disabled BEFORE anything else — and writes nothing', async () => {
    makeRepliable();
    setAutomationEnabled(contextRoot, 'digest', false);
    const before = readThread(contextRoot, 'digest').length;
    const { status, body } = await reply({ text: 'hi', runId: NEWEST });
    expect(status()).toBe(409);
    expect(body().error).toBe('reply_disabled');
    expect(readThread(contextRoot, 'digest')).toHaveLength(before);
  });

  it('409 reply_unapproved — the run lock is not an authorisation check', async () => {
    // Bound and enabled, but approval revoked: resumeWithMessage would happily spawn a
    // bypassPermissions child on a manifest this machine no longer approves.
    latestBoundSession.mockReturnValue('sess-abc');
    const manifest = getAutomation(contextRoot, 'digest')!;
    approveAutomation(projectRoot, manifest, new Date(), home);
    revokeApproval(projectRoot, 'digest', home);
    const before = readThread(contextRoot, 'digest').length;
    const { status, body } = await reply({ text: 'hi', runId: NEWEST });
    expect(status()).toBe(409);
    expect(body().error).toBe('reply_unapproved');
    expect(readThread(contextRoot, 'digest')).toHaveLength(before);
  });

  it('400 bad_text on empty, whitespace-only and over-long', async () => {
    makeRepliable();
    for (const text of ['', '   ', 'x'.repeat(65_537)]) {
      const { status, body } = await reply({ text, runId: NEWEST });
      expect(status()).toBe(400);
      expect(body().error).toBe('bad_text');
    }
  });

  it('400 bad_run for anything that is not an exact ISO round-trip', async () => {
    makeRepliable();
    for (const runId of ['', 'yesterday', '2026-09-20', '2026-09-20T18:00:00Z', 42 as unknown as string]) {
      const { status, body } = await reply({ text: 'hi', runId });
      expect(status()).toBe(400);
      expect(body().error).toBe('bad_run');
    }
  });

  it('409 stale_run for a real but older run — the session resolves to the LATEST', async () => {
    makeRepliable();
    const before = readThread(contextRoot, 'digest').length;
    const { status, body } = await reply({ text: 'hi', runId: RUN_A });
    expect(status()).toBe(409);
    expect(body().error).toBe('stale_run');
    expect(body().message).toContain('moved on');
    expect(readThread(contextRoot, 'digest')).toHaveLength(before);
  });

  it('409 not_bound when no run on THIS machine ever produced a session, appending nothing', async () => {
    const manifest = getAutomation(contextRoot, 'digest')!;
    approveAutomation(projectRoot, manifest, new Date(), home);
    latestBoundSession.mockReturnValue(null);
    const before = readThread(contextRoot, 'digest').length;
    const { status, body } = await reply({ text: 'hi', runId: NEWEST });
    expect(status()).toBe(409);
    expect(body().error).toBe('not_bound');
    expect(readThread(contextRoot, 'digest')).toHaveLength(before);
  });

  it('a reply to an agent waiting on its own flow question IS the answer (202, answered, not refused)', async () => {
    makeRepliable();
    resumeWithAnswer.mockClear();
    resumeWithMessage.mockClear();
    const q = createQuestion(contextRoot, {
      slug: 'digest', runFiredAt: NEWEST, kind: 'flow-hitl', sessionId: 'sess-abc',
      channel: 'chat', question: 'Ship it?', choices: ['yes', 'no'],
    });
    const { status } = await reply({ text: 'yes, but only to the first two', runId: NEWEST });
    expect(status()).toBe(202);
    await vi.waitFor(() => expect(resumeWithAnswer).toHaveBeenCalledTimes(1));
    const [, askedQ, answer, via] = resumeWithAnswer.mock.calls[0] as unknown as [string, { id: string }, string, string];
    expect(askedQ.id).toBe(q.id);
    expect(answer).toBe('yes, but only to the first two');
    expect(via).toBe('dashboard');
    expect(resumeWithMessage).not.toHaveBeenCalled();
  });

  it('409 question_pending still refuses while the manifest-diff APPROVAL ask is open', async () => {
    makeRepliable();
    createQuestion(contextRoot, {
      slug: 'digest', runFiredAt: NEWEST, kind: 'approval', sessionId: null,
      channel: 'chat', question: 'Approve the changes?', choices: ['approve', 'reject'],
    });
    const { status, body } = await reply({ text: 'hi', runId: NEWEST });
    expect(status()).toBe(409);
    expect(body().error).toBe('question_pending');
    expect(body().message).toContain('answer that first');
  });

  it('A9a — a reply while a run-now job holds the slot is QUEUED (202), not refused', async () => {
    makeRepliable();
    const { startAutomationJob } = await import('../../src/server/automation-job.js');
    // A never-settling run keeps `currentAutomationJob` reporting `running`.
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));
    startAutomationJob(contextRoot, 'digest');

    const before = readThread(contextRoot, 'digest').length;
    const { status, body } = await reply({ text: 'hi', runId: NEWEST });
    expect(status()).toBe(202);
    expect(body().job.status).toBe('running');
    // The human's words are in the channel at once; the job delivers them when the lock frees.
    expect(readThread(contextRoot, 'digest').length).toBeGreaterThan(before);
    await vi.waitFor(() => expect(resumeWithMessage).toHaveBeenCalled());
    const opts = (resumeWithMessage.mock.calls.at(-1) as unknown as [string, string, string, { lockWaitMs?: number }])[3];
    expect(opts.lockWaitMs).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it('per agent — another agent\'s run in flight does NOT block a reply here', async () => {
    makeRepliable();
    createAutomation(contextRoot, { slug: 'crawler', title: 'Slow crawler', days: 'daily', at: '09:00', prompt: 'go' });
    const { startAutomationJob } = await import('../../src/server/automation-job.js');
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));
    startAutomationJob(contextRoot, 'crawler');

    const { status } = await reply({ text: 'what changed?', runId: NEWEST });
    expect(status()).toBe(202);
    spy.mockRestore();
  });

  it('happy path — 202 with the entry and a reply-job id, and the user entry is on disk', async () => {
    makeRepliable();
    const { status, body } = await reply({ text: 'what changed?', runId: NEWEST });
    expect(status()).toBe(202);
    const payload = body() as unknown as { entry: { id: string; kind: string; text: string }; job: { id: string; status: string } };
    expect(payload.entry.kind).toBe('user');
    expect(payload.entry.text).toBe('what changed?');
    expect(payload.job.id).toBeTruthy();
    expect(payload.job.status).toBe('running');
    expect(readThread(contextRoot, 'digest', { runId: NEWEST }).some((e) => e.kind === 'user')).toBe(true);
  });
});

describe('GET /api/automations/reply-job/:id', () => {
  it('reports a live job, and 404s an id this server does not know — terminal for the poller', async () => {
    makeRepliable();
    const { body } = await reply({ text: 'hi', runId: NEWEST });
    const id = (body() as unknown as { job: { id: string } }).job.id;

    const found = makeRes();
    await handleAutomationsReplyJob(makeGetReq(`/api/automations/reply-job/${id}`), found.res, { id }, contextRoot);
    expect(found.status()).toBe(200);
    expect((found.body() as unknown as { job: { slug: string } }).job.slug).toBe('digest');

    const gone = makeRes();
    await handleAutomationsReplyJob(makeGetReq('/api/automations/reply-job/nope'), gone.res, { id: 'nope' }, contextRoot);
    expect(gone.status()).toBe(404);
    expect(gone.body().error).toBe('job_unknown');
  });
});

describe('POST /api/automations/threads/say — one route, two things an @mention can start', () => {
  async function say(body: unknown) {
    const r = makeRes();
    await handleAutomationsSay(makePostReq(body), r.res, {}, contextRoot);
    return r;
  }

  it('a SCHED agent with a bound session takes a new message as a new run in its own session', async () => {
    makeRepliable();   // mode defaults to 'sched' for a scheduled automation
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));
    const { status, body } = await say({ slug: 'digest', text: 'how did it go?' });
    expect(status()).toBe(200);
    const payload = body() as unknown as { job: { kind: string }; mode: string; runId: string };
    expect(payload.job.kind).toBe('run');
    expect(payload.mode).toBe('sched');
    // THE INVARIANT the feed's ask/answer grouping rests on: the human's words open the run.
    const ordered = readThread(contextRoot, 'digest', { runId: payload.runId });
    expect(ordered[0].kind).toBe('user');
    expect(ordered[0].text).toBe('how did it go?');
    expect(resumeWithMessage).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('a sched agent with NOTHING bound here falls through to a run — there is no conversation to continue', async () => {
    const manifest = getAutomation(contextRoot, 'digest')!;
    approveAutomation(projectRoot, manifest, new Date(), home);
    latestBoundSession.mockReturnValue(null);
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));

    const { status, body } = await say({ slug: 'digest', text: 'run please' });
    expect(status()).toBe(200);
    const payload = body() as unknown as { job: { kind: string }; runId: string };
    expect(payload.job.kind).toBe('run');
    expect(readThread(contextRoot, 'digest', { runId: payload.runId })[0].kind).toBe('user');
    spy.mockRestore();
  });

  it('per agent — an @mention of a DIFFERENT agent runs while one is in flight; the running one takes the new job beside it', async () => {
    const manifest = getAutomation(contextRoot, 'digest')!;
    approveAutomation(projectRoot, manifest, new Date(), home);
    createAutomation(contextRoot, { slug: 'crawler', title: 'Slow crawler', days: 'daily', at: '09:00', prompt: 'go' });
    approveAutomation(projectRoot, getAutomation(contextRoot, 'crawler')!, new Date(), home);
    latestBoundSession.mockReturnValue(null);
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));

    const first = await say({ slug: 'crawler', text: 'crawl please' });
    expect(first.status()).toBe(200);
    // A different agent, while the crawler runs: accepted, and its own run starts.
    const other = await say({ slug: 'digest', text: 'and you?' });
    expect(other.status()).toBe(200);
    const payload = other.body() as unknown as { started: boolean; runId: string };
    expect(payload.started).toBe(true);
    expect(readThread(contextRoot, 'digest', { runId: payload.runId })[0].text).toBe('and you?');
    // The SAME agent again: a new job, started now, in its own run and thread.
    const firstRun = (first.body() as unknown as { runId: string }).runId;
    const again = await say({ slug: 'crawler', text: 'again?' });
    expect(again.status()).toBe(200);
    const second = again.body() as unknown as { runId: string; started: boolean; queued?: boolean; job: { kind: string } };
    expect(second).toMatchObject({ started: true, job: { kind: 'run' } });
    expect(second.queued).toBeUndefined();
    expect(second.runId).not.toBe(firstRun);
    expect(readThread(contextRoot, 'crawler', { runId: firstRun }).filter((e) => e.kind === 'user').map((e) => e.text)).toEqual(['crawl please']);
    expect(readThread(contextRoot, 'crawler', { runId: second.runId }).filter((e) => e.kind === 'user').map((e) => e.text)).toEqual(['again?']);
    spy.mockRestore();
  });

  it('A8 — an @mention beside an open question is a new run: that question stays its own run\'s', async () => {
    makeRepliable();
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));
    const { status, body } = await say({ slug: 'digest', text: 'anything?' });
    expect(status()).toBe(200);
    expect((body() as unknown as { job: { kind: string } }).job.kind).toBe('run');
    expect(resumeWithMessage).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('GET /api/automations/:slug/thread — the question join', () => {
  it('carries the run\'s open flow-hitl question with its choices, and null when there is none', async () => {
    const none = makeRes();
    await handleAutomationsThreadGet(
      makeGetReq(`/api/automations/digest/thread?run=${encodeURIComponent(RUN_B)}`),
      none.res, { slug: 'digest' }, contextRoot,
    );
    expect((none.body() as unknown as { question: unknown }).question).toBeNull();

    createQuestion(contextRoot, {
      slug: 'digest', runFiredAt: RUN_B, kind: 'flow-hitl', sessionId: 'sess-abc',
      channel: 'chat', question: 'Ship it?', choices: ['yes', 'no'],
    });
    const asked = makeRes();
    await handleAutomationsThreadGet(
      makeGetReq(`/api/automations/digest/thread?run=${encodeURIComponent(RUN_B)}`),
      asked.res, { slug: 'digest' }, contextRoot,
    );
    const q = (asked.body() as unknown as { question: { text: string; choices: string[] } }).question;
    expect(q.text).toBe('Ship it?');
    expect(q.choices).toEqual(['yes', 'no']);
  });
});

describe('board on say and reply — display text in the thread, raw text and board to the run', () => {
  /** A board holding one note, and the token a drag onto an agent card puts in the composer. */
  function seedNoteBoard(): { board: string; token: string } {
    const { slug, path } = createWhiteboard(contextRoot, 'Growth');
    const el = makeWidgetElement('note', { title: 'Launch plan', markdown: 'Ship Monday.' }, { x: 0, y: 0 }, 'a0');
    writeFileSync(path, serializeWhiteboard({ ...emptyWhiteboard('Growth'), elements: [el] }), 'utf-8');
    return { board: slug, token: `dcref:wb/${slug}/${el.id}` };
  }

  async function say(body: unknown) {
    const r = makeRes();
    await handleAutomationsSay(makePostReq(body), r.res, {}, contextRoot);
    return r;
  }

  it('say (run path): the thread stores [title], the run gets the raw text and the board', async () => {
    approveAutomation(projectRoot, getAutomation(contextRoot, 'digest')!, new Date(), home);
    const { board, token } = seedNoteBoard();
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));

    const { status, body } = await say({ slug: 'digest', text: `look at ${token}`, board });
    expect(status()).toBe(200);
    const runId = (body() as unknown as { runId: string }).runId;
    expect(readThread(contextRoot, 'digest', { runId })[0].text).toBe('look at [Launch plan]');
    const opts = spy.mock.calls[0][2] as Record<string, unknown>;
    expect(opts.ask).toBe(`look at ${token}`);
    expect(opts.board).toBe(board);
    spy.mockRestore();
  });

  it('say with no board passes none on (an attached agent\'s scheduled shape)', async () => {
    makeRepliable();
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));
    await say({ slug: 'digest', text: 'plain' });
    expect(spy.mock.calls[0][2]).not.toHaveProperty('board');
    spy.mockRestore();
  });

  it('reply: 202 with the display text stored, raw text and board to the resume', async () => {
    makeRepliable();
    const { board, token } = seedNoteBoard();
    const { status, body } = await reply({ text: `see ${token}`, runId: NEWEST, board });
    expect(status()).toBe(202);
    expect((body() as unknown as { entry: { text: string } }).entry.text).toBe('see [Launch plan]');
    await vi.waitFor(() => expect(resumeWithMessage).toHaveBeenCalled());
    const [, , text, opts] = resumeWithMessage.mock.calls[0] as unknown as [string, string, string, Record<string, unknown>];
    expect(text).toBe(`see ${token}`);
    expect(opts.board).toBe(board);
  });

  it('400 bad_board for an unknown, invalid, symlinked or non-string board, writing nothing', async () => {
    makeRepliable();
    const { board } = seedNoteBoard();
    symlinkSync(join(contextRoot, 'whiteboards', board), join(contextRoot, 'whiteboards', 'linked'));
    const before = readThread(contextRoot, 'digest').length;
    for (const bad of ['no-such-board', 'Not A Slug', 'linked', 7]) {
      const s1 = await say({ slug: 'digest', text: 'hi', board: bad });
      expect(s1.status(), String(bad)).toBe(400);
      expect(s1.body().error).toBe('bad_board');
      const r1 = await reply({ text: 'hi', runId: NEWEST, board: bad });
      expect(r1.status(), String(bad)).toBe(400);
      expect(r1.body().error).toBe('bad_board');
    }
    expect(readThread(contextRoot, 'digest').length).toBe(before);
    expect(resumeWithMessage).not.toHaveBeenCalled();
  });

  it('sayToAgent via assistant writes a via:assistant entry the reader keeps', () => {
    makeRepliable();
    const result = sayToAgent(contextRoot, { slug: 'digest', text: 'from the assistant', via: 'assistant' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const runId = result.body.runId as string;
    const [first] = readThread(contextRoot, 'digest', { runId });
    expect(first).toMatchObject({ kind: 'user', text: 'from the assistant', via: 'assistant' });
  });

  it('sayToAgent keeps the refusal ladder: 404, then disabled, then unapproved', () => {
    expect(sayToAgent(contextRoot, { slug: 'nope', text: 'x', via: 'assistant' })).toMatchObject({ ok: false, status: 404, code: 'not_found' });
    expect(sayToAgent(contextRoot, { slug: 'digest', text: 'x', via: 'assistant' })).toMatchObject({ ok: false, status: 409, code: 'say_unapproved' });
    setAutomationEnabled(contextRoot, 'digest', false);
    expect(sayToAgent(contextRoot, { slug: 'digest', text: 'x', via: 'assistant' })).toMatchObject({ ok: false, status: 409, code: 'say_disabled' });
    expect(sayToAgent(contextRoot, { slug: 'digest', text: '  ', via: 'dashboard' })).toMatchObject({ ok: false, status: 400, code: 'bad_say' });
  });
});

describe('a member chat typed on the Mac is "back at the Mac" (owner 2026-11-09)', () => {
  const HOST = '127.0.0.1:4173';
  function macReq(body: unknown, o: { origin?: string | null; phone?: boolean } = {}): IncomingMessage {
    const r = makePostReq(body) as unknown as { socket: object; headers: Record<string, string> };
    r.socket = { remoteAddress: '127.0.0.1' };
    if (o.phone) markPhoneSocket(r.socket);
    r.headers = { host: HOST, ...(o.origin === null ? {} : { origin: o.origin ?? `http://${HOST}` }) };
    return r as unknown as IncomingMessage;
  }
  let desktop: string | undefined;
  let at: number[];
  let off: () => void;
  beforeEach(() => {
    desktop = process.env.DREAMCONTEXT_DESKTOP;
    process.env.DREAMCONTEXT_DESKTOP = '1';
    at = [];
    off = onOwnerAtMac((t) => at.push(t));
  });
  afterEach(() => {
    off();
    if (desktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = desktop;
  });

  it('a reply in a member chat from the app page ends it; the phone link and an Origin-less call do not', async () => {
    makeRepliable();
    const send = async (o: { origin?: string | null; phone?: boolean }) => {
      const r = makeRes();
      await handleAutomationsThreadReply(macReq({ text: 'nasıl gitti?', runId: NEWEST }, o), r.res, { slug: 'digest' }, contextRoot);
      expect(r.status()).toBe(202);
    };
    await send({ phone: true });
    await send({ origin: null });
    expect(at).toHaveLength(0);
    await send({});
    expect(at).toHaveLength(1);
  });

  it('a new message to a member from the app page ends it; a refused one does not', async () => {
    makeRepliable();
    const runner = await import('../../src/lib/automations/runner.js');
    const spy = vi.spyOn(runner, 'runAutomation').mockImplementation(() => new Promise(() => {}));
    const r1 = makeRes();
    await handleAutomationsSay(macReq({ slug: 'nope', text: 'merhaba' }), r1.res, {}, contextRoot);
    expect(r1.status()).toBe(404);
    expect(at).toHaveLength(0);
    const r2 = makeRes();
    await handleAutomationsSay(macReq({ slug: 'digest', text: 'merhaba' }), r2.res, {}, contextRoot);
    expect(r2.status()).toBe(200);
    expect(at).toHaveLength(1);
    spy.mockRestore();
  });
});
