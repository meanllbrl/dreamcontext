import { describe, it, expect, beforeEach, afterEach, vi, onTestFinished } from 'vitest';
import { mkdirSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';

// `node:child_process`'s `spawn` is imported once at module load by
// `runner.ts` (aliased `nodeSpawn`) — mocking the module here lets the
// "unapproved slug" test assert ZERO real spawns through the full
// route → job → real-runner path, not just a fast status code.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

// `runAutomation` itself is mocked ONLY for the trackChild-wiring tests below —
// those need to reach the `host:'server'` / `registerChild` branch without a
// real `claude` spawn ever existing to time out or hang the suite.
vi.mock('../../src/lib/automations/runner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/automations/runner.js')>();
  return { ...actual, runAutomation: vi.fn(actual.runAutomation) };
});

import { spawn as mockedSpawn } from 'node:child_process';
import { runAutomation } from '../../src/lib/automations/runner.js';
import type { RunOptions, RunOutcome } from '../../src/lib/automations/runner.js';
import { Router } from '../../src/server/router.js';
import { killTrackedChildren } from '../../src/server/lifecycle.js';
import { createAutomation, writeFlowSection, deriveFlowFromManifest, getRunTarget } from '../../src/lib/automations/store.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { approveAutomation, checkApproval } from '../../src/lib/automations/registry.js';
import { APPROVAL_DIFF_FIELDS, FLOW_GRAPH_VERSION, type FlowGraph } from '../../src/lib/automations/types.js';
import { createQuestion, claimQuestion } from '../../src/lib/automations/hitl.js';
import { createWhiteboard } from '../../src/lib/whiteboards/store.js';
import { getAutomation } from '../../src/lib/automations/store.js';
import { getApproval } from '../../src/lib/automations/registry.js';
import { symlinkSync } from 'node:fs';
import { enqueueFire } from '../../src/lib/automations/queue.js';
import { recordRun } from '../../src/lib/automations/store.js';
import { recordAutomationSession } from '../../src/lib/automations/session-registry.js';
import { mkdirSync as mkdirp, writeFileSync as writeFileP } from 'node:fs';
import {
  handleAutomationsList,
  handleAutomationsRunStatus,
  handleAutomationsShow,
  handleAutomationsRunNow,
  handleAutomationsApprove,
  handleAutomationsFlow,
  handleAutomationsQuestionsList,
  handleAutomationsQuestionAnswer,
  handleAutomationsQueue,
  handleAutomationsAttention,
  handleAutomationsAttentionAck,
  handleAutomationsCreate,
  handleAutomationsUpdate,
} from '../../src/server/routes/automations.js';
import {
  startAutomationJob,
  currentAutomationJob,
  runningAutomationJobs,
} from '../../src/server/automation-job.js';
import { OWNER_PAGE_HEADERS } from '../helpers/owner-page.js';

/**
 * `/api/automations*` — mirrors `tests/unit/tasks-token-route.test.ts`: call
 * handlers directly with a mock `res` and a `Readable`-backed req, no full
 * server boot. Covers the load-bearing route order, the no-prompt-from-body
 * contract on run-now, one job per contextRoot, and — the regression this
 * task exists to prevent — that `startAutomationJob` registers a real
 * FUNCTION with `trackChild` (never a `ChildProcess`) whose invocation issues
 * a negative-PID (process-GROUP) kill, not a PID-only one.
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

function makePostReq(): IncomingMessage {
  // No body is ever sent — handleAutomationsRunNow must not require or read one.
  const readable = Readable.from([]);
  return Object.assign(readable, { method: 'POST', headers: { ...OWNER_PAGE_HEADERS } }) as unknown as IncomingMessage;
}

/** For the routes below that DO read a JSON body (questions answer). Buffers, not strings: `parseJsonBody` concats with `Buffer.concat`,
 *  which throws on string chunks and degrades to a null body — a string-chunk
 *  helper would make every "the body was honoured" assertion pass vacuously. */
function makePostReqWithBody(body?: unknown): IncomingMessage {
  const readable = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf-8')]);
  return Object.assign(readable, { method: 'POST', headers: { ...OWNER_PAGE_HEADERS } }) as unknown as IncomingMessage;
}

const getReq = { method: 'GET', headers: {} } as unknown as IncomingMessage;

let projectRoot: string;
let contextRoot: string;
let realHome: string | undefined;
let fakeHome: string;

function makeAutomation(slug: string, opts: { approve?: boolean } = { approve: true }) {
  const manifest = createAutomation(contextRoot, {
    slug,
    title: `Title for ${slug}`,
    days: 'daily',
    at: '18:00',
    prompt: 'do the thing',
  });
  if (opts.approve !== false) approveAutomation(projectRoot, manifest, new Date('2026-07-25T12:00:00.000Z'));
  return manifest;
}

/** A transcript on disk under the fake HOME. A session id with no transcript is
 *  deliberately not offered by the routes (`--resume` would fresh-pin a blank
 *  chat claiming to be the run), so any fixture expected to surface needs one. */
function seedTranscript(id: string): void {
  const dir = join(fakeHome, '.claude', 'projects', 'dc-route-proj');
  mkdirp(dir, { recursive: true });
  writeFileP(join(dir, `${id}.jsonl`), `{"sessionId":"${id}","type":"user"}\n`, 'utf-8');
}

function fakeOutcome(slug: string, status: RunOutcome['status'] = 'ok'): RunOutcome {
  return {
    slug,
    status,
    outputPath: null,
    error: status === 'ok' ? null : 'boom',
    durationMs: 5,
    event: null,
    cache: null,
    denials: 0,
    costUsd: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-automations-route-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(contextRoot, { recursive: true });

  // The route handlers call `checkApproval`/`approveAutomation` with no `home`
  // override (they run inside the real server against the real home) — so the
  // machine-local registry (`~/.dreamcontext/automations.json` /
  // `automations-tick.json`) resolves via `os.homedir()`, which honours $HOME
  // on POSIX. Without this, every test here writes to the developer's REAL
  // home directory — a feature that ships "completely disabled" must never do
  // that from a test run. Isolate for every test in this file.
  realHome = process.env.HOME;
  fakeHome = mkdtempSync(join(tmpdir(), 'dc-route-home-'));
  process.env.HOME = fakeHome;
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(fakeHome, { recursive: true, force: true });
  rmSync(projectRoot, { recursive: true, force: true });
});

// ─── route order (load-bearing: /runs must resolve before /:slug) ──────────

describe('route registration order', () => {
  it('/api/automations/runs resolves to the runs handler, never captured as a :slug', () => {
    // Mirrors index.ts's exact registration order for this route family.
    const router = new Router();
    router.get('/api/automations', handleAutomationsList);
    router.get('/api/automations/runs', handleAutomationsRunStatus);
    router.get('/api/automations/:slug', handleAutomationsShow);
    router.post('/api/automations/:slug/run', handleAutomationsRunNow);
    router.post('/api/automations/:slug/approve', handleAutomationsApprove);

    const runsMatch = router.match('GET', '/api/automations/runs');
    expect(runsMatch?.handler).toBe(handleAutomationsRunStatus);
    expect(runsMatch?.params).toEqual({});

    const listMatch = router.match('GET', '/api/automations');
    expect(listMatch?.handler).toBe(handleAutomationsList);

    const slugMatch = router.match('GET', '/api/automations/eod-digest');
    expect(slugMatch?.handler).toBe(handleAutomationsShow);
    expect(slugMatch?.params).toEqual({ slug: 'eod-digest' });

    const runMatch = router.match('POST', '/api/automations/eod-digest/run');
    expect(runMatch?.handler).toBe(handleAutomationsRunNow);

    const approveMatch = router.match('POST', '/api/automations/eod-digest/approve');
    expect(approveMatch?.handler).toBe(handleAutomationsApprove);
  });

  it('WOULD misroute /runs as a slug if registered in the wrong order (proves the ordering is load-bearing)', () => {
    const router = new Router();
    router.get('/api/automations/:slug', handleAutomationsShow);
    router.get('/api/automations/runs', handleAutomationsRunStatus);
    const match = router.match('GET', '/api/automations/runs');
    expect(match?.handler).toBe(handleAutomationsShow);
    expect(match?.params).toEqual({ slug: 'runs' });
  });

  /**
   * `questions` and `queue` (C2/T13) — the same load-bearing shape as `runs`
   * above: both are literal 3-segment sub-paths, exactly like `/:slug`, so
   * registration order between them and `/:slug` decides which one wins.
   */
  it('/api/automations/questions and /api/automations/queue resolve to their own handlers, never captured as a :slug', () => {
    // Mirrors index.ts's exact registration order for this route family.
    const router = new Router();
    router.get('/api/automations', handleAutomationsList);
    router.get('/api/automations/runs', handleAutomationsRunStatus);
    router.get('/api/automations/questions', handleAutomationsQuestionsList);
    router.post('/api/automations/questions/:id', handleAutomationsQuestionAnswer);
    router.get('/api/automations/queue', handleAutomationsQueue);
    router.get('/api/automations/:slug', handleAutomationsShow);
    router.get('/api/automations/:slug/flow', handleAutomationsFlow);

    const questionsMatch = router.match('GET', '/api/automations/questions');
    expect(questionsMatch?.handler).toBe(handleAutomationsQuestionsList);
    expect(questionsMatch?.params).toEqual({});

    const answerMatch = router.match('POST', '/api/automations/questions/q_abc123');
    expect(answerMatch?.handler).toBe(handleAutomationsQuestionAnswer);
    expect(answerMatch?.params).toEqual({ id: 'q_abc123' });

    const queueMatch = router.match('GET', '/api/automations/queue');
    expect(queueMatch?.handler).toBe(handleAutomationsQueue);
    expect(queueMatch?.params).toEqual({});

    // …and the :slug routes it sits in front of still resolve normally,
    // including the 4-segment `/flow` sub-path, whose
    // ordering relative to `/:slug` is NOT load-bearing (different shape).
    const slugMatch = router.match('GET', '/api/automations/eod-digest');
    expect(slugMatch?.handler).toBe(handleAutomationsShow);
    expect(slugMatch?.params).toEqual({ slug: 'eod-digest' });

    const flowMatch = router.match('GET', '/api/automations/eod-digest/flow');
    expect(flowMatch?.handler).toBe(handleAutomationsFlow);
    expect(flowMatch?.params).toEqual({ slug: 'eod-digest' });

    // The retired per-routine Telegram routes are gone, not merely unlisted.
    expect(router.match('GET', '/api/automations/eod-digest/telegram')).toBeNull();
    expect(router.match('POST', '/api/automations/eod-digest/telegram')).toBeNull();
  });

  it('WOULD misroute /questions and /queue as a slug if registered after /:slug (proves the ordering is load-bearing)', () => {
    const router = new Router();
    router.get('/api/automations/:slug', handleAutomationsShow);
    router.get('/api/automations/questions', handleAutomationsQuestionsList);
    router.get('/api/automations/queue', handleAutomationsQueue);

    const questionsMatch = router.match('GET', '/api/automations/questions');
    expect(questionsMatch?.handler).toBe(handleAutomationsShow);
    expect(questionsMatch?.params).toEqual({ slug: 'questions' });

    const queueMatch = router.match('GET', '/api/automations/queue');
    expect(queueMatch?.handler).toBe(handleAutomationsShow);
    expect(queueMatch?.params).toEqual({ slug: 'queue' });
  });
});

// ─── list / show ─────────────────────────────────────────────────────────────

describe('GET /api/automations', () => {
  it('lists automations with their approval and cache state', async () => {
    makeAutomation('approved-one', { approve: true });
    makeAutomation('unapproved-one', { approve: false });

    const { res, status, body } = makeRes();
    await handleAutomationsList(getReq, res, {}, contextRoot);

    expect(status()).toBe(200);
    const automations = body().automations as Array<Record<string, unknown>>;
    expect(automations).toHaveLength(2);
    const approved = automations.find((a) => a.slug === 'approved-one');
    const unapproved = automations.find((a) => a.slug === 'unapproved-one');
    expect(approved).toMatchObject({ approved: true, approvalReason: null });
    expect(unapproved).toMatchObject({ approved: false, approvalReason: 'never-approved' });
  });
});

describe('GET /api/automations/:slug', () => {
  it('404s for a missing slug', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsShow(getReq, res, { slug: 'does-not-exist' }, contextRoot);
    expect(status()).toBe(404);
    expect(body().error).toBe('not_found');
  });

  it('returns the manifest, approval state, and cache for an existing slug', async () => {
    makeAutomation('eod-digest', { approve: true });
    const { res, status, body } = makeRes();
    await handleAutomationsShow(getReq, res, { slug: 'eod-digest' }, contextRoot);
    expect(status()).toBe(200);
    expect(body()).toMatchObject({
      automation: { slug: 'eod-digest', prompt: 'do the thing' },
      approved: true,
    });
  });

  /**
   * REGRESSION LOCK (the real one). `effort` shipped into the manifest and the
   * approval hash but never into this payload, so the dashboard's approval review
   * rendered five of the six hashed fields and a reviewer could not see `effort`
   * at all. Enumerating APPROVAL_DIFF_FIELDS instead of listing names by hand
   * means the NEXT field added to the hash fails here until it is surfaced too —
   * a hardcoded list would have to be remembered, which is exactly what failed.
   */
  it('exposes EVERY approval-hashed field, so the dashboard review can never show a subset', async () => {
    makeAutomation('full-field-review', { approve: true });
    const { res, status, body } = makeRes();
    await handleAutomationsShow(getReq, res, { slug: 'full-field-review' }, contextRoot);
    expect(status()).toBe(200);
    const automation = body().automation as Record<string, unknown>;
    for (const field of APPROVAL_DIFF_FIELDS) {
      expect(
        Object.prototype.hasOwnProperty.call(automation, field),
        `the detail payload omits approval-hashed field "${field}" — the dashboard cannot review what it never receives`,
      ).toBe(true);
    }
  });

  it('carries a non-null effort through verbatim, not just the key', async () => {
    const manifest = createAutomation(contextRoot, {
      slug: 'effort-carrier',
      title: 'Effort carrier',
      days: 'daily',
      at: '18:00',
      prompt: 'do the thing',
      effort: 'high',
    });
    approveAutomation(projectRoot, manifest, new Date('2026-07-25T12:00:00.000Z'));
    const { res, body } = makeRes();
    await handleAutomationsShow(getReq, res, { slug: 'effort-carrier' }, contextRoot);
    expect((body().automation as Record<string, unknown>).effort).toBe('high');
  });
});

// ─── run-now: no prompt from the body, approval-gated, no spawn when blocked ─

describe('POST /api/automations/:slug/run', () => {
  it('404s for a missing slug without starting a job', async () => {
    const { res, status } = makeRes();
    await handleAutomationsRunNow(makePostReq(), res, { slug: 'nope' }, contextRoot);
    expect(status()).toBe(404);
    expect(currentAutomationJob(contextRoot)).toBeNull();
  });

  it('an unapproved slug is blocked by the REAL runner and never reaches spawn — proven against the real node:child_process.spawn', async () => {
    makeAutomation('unapproved', { approve: false });

    const { res, status, body } = makeRes();
    await handleAutomationsRunNow(makePostReq(), res, { slug: 'unapproved' }, contextRoot);
    expect(status()).toBe(200);
    expect(body().started).toBe(true);

    // The blocked short-circuit resolves synchronously-fast (no process ever
    // spawned) — wait for the job to settle, then assert on its outcome.
    await vi.waitFor(() => {
      const job = currentAutomationJob(contextRoot);
      expect(job?.status).not.toBe('running');
    });

    const job = currentAutomationJob(contextRoot);
    expect(job?.outcome?.status).toBe('blocked');
    expect(job?.outcome?.error).toMatch(/not approved/);
    // The decisive assertion: the real spawn (not a fake) was never invoked.
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  it('one job per AGENT: two different agents run side by side, each adopting only its own repeat', async () => {
    makeAutomation('agent-a', { approve: true });
    makeAutomation('agent-b', { approve: true });
    const resolvers: Record<string, (o: RunOutcome) => void> = {};
    const held = (_root: string, slug: string) => new Promise<RunOutcome>((resolve) => { resolvers[slug] = resolve; });
    vi.mocked(runAutomation).mockImplementationOnce(held).mockImplementationOnce(held);

    const a = makeRes();
    await handleAutomationsRunNow(makePostReq(), a.res, { slug: 'agent-a' }, contextRoot);
    const b = makeRes();
    await handleAutomationsRunNow(makePostReq(), b.res, { slug: 'agent-b' }, contextRoot);
    // Parallel across agents: B is NOT adopted into A's job.
    expect(a.body().started).toBe(true);
    expect(b.body().started).toBe(true);
    expect((b.body().job as { slug: string }).slug).toBe('agent-b');

    // Same agent again: adopted, same id.
    const a2 = makeRes();
    await handleAutomationsRunNow(makePostReq(), a2.res, { slug: 'agent-a' }, contextRoot);
    expect(a2.body().started).toBe(false);
    expect((a2.body().job as { id: string }).id).toBe((a.body().job as { id: string }).id);

    expect(currentAutomationJob(contextRoot, 'agent-a')?.slug).toBe('agent-a');
    expect(currentAutomationJob(contextRoot, 'agent-b')?.slug).toBe('agent-b');
    expect(runningAutomationJobs(contextRoot).map((j) => j.slug)).toEqual(['agent-a', 'agent-b']);

    resolvers['agent-a'](fakeOutcome('agent-a', 'ok'));
    await vi.waitFor(() => expect(currentAutomationJob(contextRoot, 'agent-a')?.status).toBe('success'));
    // A settled; B still holds its own slot, and the project-wide read prefers the running one.
    expect(runningAutomationJobs(contextRoot).map((j) => j.slug)).toEqual(['agent-b']);
    expect(currentAutomationJob(contextRoot)?.slug).toBe('agent-b');
    resolvers['agent-b'](fakeOutcome('agent-b', 'ok'));
    await vi.waitFor(() => expect(currentAutomationJob(contextRoot, 'agent-b')?.status).toBe('success'));
  });

  it('one job per agent: a second run-now of the same agent while one is in flight adopts it (started:false)', async () => {
    makeAutomation('slow-job', { approve: true });
    let resolveRun!: (o: RunOutcome) => void;
    vi.mocked(runAutomation).mockImplementationOnce(
      () => new Promise<RunOutcome>((resolve) => { resolveRun = resolve; }),
    );

    const first = makeRes();
    await handleAutomationsRunNow(makePostReq(), first.res, { slug: 'slow-job' }, contextRoot);
    expect(first.body().started).toBe(true);

    const second = makeRes();
    await handleAutomationsRunNow(makePostReq(), second.res, { slug: 'slow-job' }, contextRoot);
    expect(second.status()).toBe(200);
    expect(second.body().started).toBe(false);
    expect((second.body().job as { id: string }).id).toBe((first.body().job as { id: string }).id);

    resolveRun(fakeOutcome('slow-job', 'ok'));
    await vi.waitFor(() => expect(currentAutomationJob(contextRoot)?.status).toBe('success'));
  });
});

describe('GET /api/automations/runs', () => {
  it('reports null when nothing has run yet', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsRunStatus(getReq, res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body()).toEqual({ job: null });
  });

  it('polls the same job that run-now started', async () => {
    makeAutomation('poll-me', { approve: true });
    vi.mocked(runAutomation).mockResolvedValueOnce(fakeOutcome('poll-me', 'ok'));

    const runRes = makeRes();
    await handleAutomationsRunNow(makePostReq(), runRes.res, { slug: 'poll-me' }, contextRoot);

    await vi.waitFor(async () => {
      const pollRes = makeRes();
      await handleAutomationsRunStatus(getReq, pollRes.res, {}, contextRoot);
      expect((pollRes.body().job as { status: string } | null)?.status).toBe('success');
    });
  });
});

// ─── approve ─────────────────────────────────────────────────────────────────

describe('POST /api/automations/:slug/approve', () => {
  it('404s for a missing slug', async () => {
    const { res, status } = makeRes();
    await handleAutomationsApprove(makePostReq(), res, { slug: 'nope' }, contextRoot);
    expect(status()).toBe(404);
  });

  it('approves the manifest as it stands, unblocking a subsequent run', async () => {
    makeAutomation('needs-approval', { approve: false });

    const approveRes = makeRes();
    await handleAutomationsApprove(makePostReq(), approveRes.res, { slug: 'needs-approval' }, contextRoot);
    expect(approveRes.status()).toBe(200);
    expect(approveRes.body()).toMatchObject({ slug: 'needs-approval' });

    const showRes = makeRes();
    await handleAutomationsShow(getReq, showRes.res, { slug: 'needs-approval' }, contextRoot);
    expect(showRes.body().approved).toBe(true);
  });
});

// ─── flow ────────────────────────────────────────────────────────────────────

describe('GET /api/automations/:slug/flow', () => {
  it('404s for a missing slug', async () => {
    const { res, status } = makeRes();
    await handleAutomationsFlow(getReq, res, { slug: 'nope' }, contextRoot);
    expect(status()).toBe(404);
  });

  it('returns a DERIVED graph when the manifest has no ## Flow block', async () => {
    const manifest = makeAutomation('flow-derived', { approve: false });

    const { res, status, body } = makeRes();
    await handleAutomationsFlow(getReq, res, { slug: 'flow-derived' }, contextRoot);
    expect(status()).toBe(200);
    expect(body().derived).toBe(true);
    expect(body().flow).toEqual(deriveFlowFromManifest(manifest));
  });

  it('returns the AUTHORED graph verbatim when the manifest has a ## Flow block', async () => {
    makeAutomation('flow-authored', { approve: false });
    const graph: FlowGraph = {
      version: FLOW_GRAPH_VERSION,
      nodes: [
        { id: 'trigger', kind: 'trigger', label: 'every day at 09:00' },
        { id: 'run', kind: 'agent', label: 'Custom step' },
      ],
      edges: [{ from: 'trigger', to: 'run' }],
    };
    writeFlowSection(contextRoot, 'flow-authored', graph);

    const { res, status, body } = makeRes();
    await handleAutomationsFlow(getReq, res, { slug: 'flow-authored' }, contextRoot);
    expect(status()).toBe(200);
    expect(body().derived).toBe(false);
    expect(body().flow).toEqual(graph);
  });
});

// ─── questions (human-in-the-loop) ──────────────────────────────────────────

describe('GET /api/automations/questions', () => {
  it('reports an empty queue when nothing is pending — not an error', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsQuestionsList(getReq, res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body()).toEqual({ questions: [] });
  });

  it('returns pending questions across every slug, oldest first', async () => {
    makeAutomation('q-slug-a', { approve: false });
    makeAutomation('q-slug-b', { approve: false });
    const older = createQuestion(contextRoot, {
      slug: 'q-slug-a',
      runFiredAt: '2026-08-01T18:00:00.000Z',
      kind: 'flow-hitl',
      sessionId: null,
      channel: 'chat',
      question: 'Which template?',
      nowISO: '2026-08-01T18:00:01.000Z',
    });
    const newer = createQuestion(contextRoot, {
      slug: 'q-slug-b',
      runFiredAt: '2026-08-02T09:00:00.000Z',
      kind: 'approval',
      sessionId: null,
      channel: 'chat',
      question: 'Approve the edited manifest?',
      nowISO: '2026-08-02T09:00:01.000Z',
    });

    const { res, status, body } = makeRes();
    await handleAutomationsQuestionsList(getReq, res, {}, contextRoot);
    expect(status()).toBe(200);
    const ids = (body().questions as Array<{ id: string }>).map((q) => q.id);
    expect(ids).toEqual([older.id, newer.id]);
  });
});

describe('POST /api/automations/questions/:id', () => {
  it('404s for an unknown id', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: 'approve' }), res, { id: 'nope' }, contextRoot);
    expect(status()).toBe(404);
    expect(body().error).toBe('not_found');
  });

  it('400s on an empty answer', async () => {
    makeAutomation('q-empty', { approve: false });
    const question = createQuestion(contextRoot, {
      slug: 'q-empty',
      runFiredAt: new Date().toISOString(),
      kind: 'approval',
      sessionId: null,
      channel: 'chat',
      question: 'Approve?',
    });

    const { res, status } = makeRes();
    await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: '   ' }), res, { id: question.id }, contextRoot);
    expect(status()).toBe(400);
  });

  describe("kind: 'approval' (the sha256 tripwire's own gate, wearing a dashboard face)", () => {
    it('approve/yes claims, approves the manifest, and starts a fresh run through the SAME run-now primitive', async () => {
      makeAutomation('q-approve', { approve: false });
      vi.mocked(runAutomation).mockResolvedValueOnce(fakeOutcome('q-approve', 'ok'));
      const question = createQuestion(contextRoot, {
        slug: 'q-approve',
        runFiredAt: new Date().toISOString(),
        kind: 'approval',
        sessionId: null,
        channel: 'chat',
        question: 'The manifest changed — approve it?',
      });

      const { res, status, body } = makeRes();
      // Whitespace + uppercase, to prove the decision is normalized before matching.
      await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: '  APPROVE  ' }), res, { id: question.id }, contextRoot);
      expect(status()).toBe(200);
      expect(body()).toMatchObject({ status: 'ok', approved: true, started: true });

      const showRes = makeRes();
      await handleAutomationsShow(getReq, showRes.res, { slug: 'q-approve' }, contextRoot);
      expect(showRes.body().approved).toBe(true);

      await vi.waitFor(() => expect(currentAutomationJob(contextRoot)?.status).toBe('success'));
    });

    it('reject/no claims and records the decision, but approves nothing and starts nothing', async () => {
      makeAutomation('q-reject', { approve: false });
      const question = createQuestion(contextRoot, {
        slug: 'q-reject',
        runFiredAt: new Date().toISOString(),
        kind: 'approval',
        sessionId: null,
        channel: 'chat',
        question: 'The manifest changed — approve it?',
      });

      const { res, status, body } = makeRes();
      await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: 'no' }), res, { id: question.id }, contextRoot);
      expect(status()).toBe(200);
      expect(body()).toMatchObject({ status: 'ok', approved: false });
      expect(body().job).toBeUndefined();
      expect(body().started).toBeUndefined();

      const showRes = makeRes();
      await handleAutomationsShow(getReq, showRes.res, { slug: 'q-reject' }, contextRoot);
      expect(showRes.body().approved).toBe(false);
      expect(currentAutomationJob(contextRoot)).toBeNull();

      // The question itself is no longer pending — it does not keep re-asking
      // the same diff forever — but nothing ran and nothing was approved.
      const listRes = makeRes();
      await handleAutomationsQuestionsList(getReq, listRes.res, {}, contextRoot);
      expect(listRes.body().questions).toEqual([]);
    });

    /**
     * THE DEFECT this coverage exists to lock closed: an approval question
     * must never treat free text as consent. "no, this looks wrong" reads as
     * a refusal to a human — converting it into approval would be worse than
     * no gate at all, because the human believes they said no.
     */
    it('free text is NEVER interpreted as consent — 400, and nothing is decided', async () => {
      makeAutomation('q-freetext', { approve: false });
      const question = createQuestion(contextRoot, {
        slug: 'q-freetext',
        runFiredAt: new Date().toISOString(),
        kind: 'approval',
        sessionId: null,
        channel: 'chat',
        question: 'The manifest changed — approve it?',
      });

      const { res, status, body } = makeRes();
      await handleAutomationsQuestionAnswer(
        makePostReqWithBody({ answer: 'no, this looks wrong' }),
        res,
        { id: question.id },
        contextRoot,
      );
      expect(status()).toBe(400);
      expect(body().error).toBe('bad_request');

      // Nothing was decided: the question is still open for a real decision,
      // the manifest is exactly as unapproved as before, and nothing ran.
      const listRes = makeRes();
      await handleAutomationsQuestionsList(getReq, listRes.res, {}, contextRoot);
      expect((listRes.body().questions as Array<{ id: string }>).map((q) => q.id)).toEqual([question.id]);

      const showRes = makeRes();
      await handleAutomationsShow(getReq, showRes.res, { slug: 'q-freetext' }, contextRoot);
      expect(showRes.body().approved).toBe(false);
      expect(currentAutomationJob(contextRoot)).toBeNull();
    });

    it('a second answer to an already-claimed question is 409 — disk is the authority, not the route\'s initial list read', async () => {
      makeAutomation('q-race', { approve: false });
      const question = createQuestion(contextRoot, {
        slug: 'q-race',
        runFiredAt: new Date().toISOString(),
        kind: 'approval',
        sessionId: null,
        channel: 'chat',
        question: 'The manifest changed — approve it?',
      });

      const { res, status, body } = makeRes();
      const pending = handleAutomationsQuestionAnswer(
        makePostReqWithBody({ answer: 'approve' }),
        res,
        { id: question.id },
        contextRoot,
      );

      // Claim it out from under the in-flight request. Deterministic, not a
      // timing race: this line runs SYNCHRONOUSLY, before the pending call's
      // own `await parseJsonBody(req)` has had a chance to resolve (that
      // resolution needs the request stream's 'data'/'end' events, which only
      // fire on a later tick) — so this always wins.
      claimQuestion(contextRoot, question, 'answered elsewhere', 'cli');

      await pending;
      expect(status()).toBe(409);
      expect(body().error).toBe('refused');
    });
  });

  it("kind: 'flow-hitl' routes through resumeWithAnswer, and free text IS accepted (refused here only for lack of a bound session, never for its shape)", async () => {
    makeAutomation('q-flow', { approve: true });
    const question = createQuestion(contextRoot, {
      slug: 'q-flow',
      runFiredAt: new Date().toISOString(),
      kind: 'flow-hitl',
      sessionId: null,
      channel: 'chat',
      question: 'Which template should I use?',
    });

    const { res, status, body } = makeRes();
    await handleAutomationsQuestionAnswer(
      makePostReqWithBody({ answer: 'the first one, please' }),
      res,
      { id: question.id },
      contextRoot,
    );
    // Refused — but because nothing bound this question to a resumable
    // session on this machine, not because of the free-text shape (which the
    // approval branch above would have rejected at 400). Proves the route
    // actually dispatched to `resumeWithAnswer`, and never spawns when it
    // cannot resume.
    expect(status()).toBe(409);
    expect(body().error).toBe('refused');
    expect(mockedSpawn).not.toHaveBeenCalled();
  });
});

/**
 * An approval question an AGENT call-target run asked, on a same-slug pair. Mutations checked:
 *  - the route resolving the slug with `getAutomation` (not `approvalQuestionTarget`) ⇒ the
 *    first test fails: the job gets approved, the agent does not, and the run is the bare job;
 *  - the follow-up started without `target`/`task` ⇒ the first test fails on the run options;
 *  - auto-running with no recorded task ⇒ the second test fails (`runAutomation` called).
 */
describe("POST /api/automations/questions/:id — an agent target's approval", () => {
  function seedPair(): void {
    createAgent(contextRoot, { slug: 'scout', title: 'Scout', prompt: 'Scout.' });
    createAutomation(contextRoot, { slug: 'scout', title: 'Scout daily', agent: 'scout', days: 'daily', at: '09:00' });
    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'scout', 'agent')!, undefined, 'run').approved).toBe(false);
    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'scout', 'automation')!, undefined, 'run').approved).toBe(false);
  }

  function ask(task?: { slug: string; name: string }) {
    return createQuestion(contextRoot, {
      slug: 'scout', runFiredAt: new Date().toISOString(), kind: 'approval', sessionId: null,
      channel: 'chat', question: 'Scout was edited — approve it?', target: 'agent', ...(task ? { task } : {}),
    });
  }

  it('approves the AGENT (never the job) and re-runs it with its task', async () => {
    seedPair();
    vi.mocked(runAutomation).mockResolvedValueOnce(fakeOutcome('scout', 'ok'));
    const task = { slug: 'fix-login', name: 'Fix the login' };
    const question = ask(task);

    const { res, status, body } = makeRes();
    await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: 'approve' }), res, { id: question.id }, contextRoot);
    expect(status()).toBe(200);
    expect(body()).toMatchObject({ approved: true, started: true });

    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'scout', 'agent')!, undefined, 'run').approved).toBe(true);
    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'scout', 'automation')!, undefined, 'run').approved).toBe(false);
    await vi.waitFor(() => expect(vi.mocked(runAutomation)).toHaveBeenCalled());
    expect(vi.mocked(runAutomation).mock.calls[0][2]).toMatchObject({ target: 'agent', task });
  });

  // Mutation checked: restoring the early 404 before the decision is read makes the reject 404.
  it('when the agent is gone, approve 404s plainly and reject still claims and closes it', async () => {
    const question = createQuestion(contextRoot, {
      slug: 'ghost', runFiredAt: new Date().toISOString(), kind: 'approval', sessionId: null,
      channel: 'chat', question: 'Ghost was edited — approve it?', target: 'agent',
    });

    const approve = makeRes();
    await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: 'approve' }), approve.res, { id: question.id }, contextRoot);
    expect(approve.status()).toBe(404);
    expect(String(approve.body().message)).toContain('no longer exists');

    const reject = makeRes();
    await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: 'reject' }), reject.res, { id: question.id }, contextRoot);
    expect(reject.status()).toBe(200);
    expect(reject.body()).toMatchObject({ approved: false });
    const listRes = makeRes();
    await handleAutomationsQuestionsList(getReq, listRes.res, {}, contextRoot);
    expect(listRes.body().questions).toEqual([]);
    expect(vi.mocked(runAutomation)).not.toHaveBeenCalled();
  });

  it('with no recorded task, approves the agent and says it did not run again', async () => {
    seedPair();
    const question = ask();

    const { res, status, body } = makeRes();
    await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: 'yes' }), res, { id: question.id }, contextRoot);
    expect(status()).toBe(200);
    expect(body()).toMatchObject({ approved: true, started: false, job: null });
    expect(String(body().result)).toContain('did not run again');
    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'scout', 'agent')!, undefined, 'run').approved).toBe(true);
    expect(vi.mocked(runAutomation)).not.toHaveBeenCalled();
  });
});

// ─── queue ───────────────────────────────────────────────────────────────────

describe('GET /api/automations/queue', () => {
  it('reports an empty queue when nothing is waiting', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsQueue(getReq, res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body()).toEqual({ queue: [] });
  });

  it('returns queued fires for this project, and a GET never drains them', async () => {
    makeAutomation('queued-one', { approve: true });
    const firedAt = new Date('2026-08-01T18:00:00.000Z').toISOString();
    enqueueFire(projectRoot, 'queued-one', firedAt);

    const first = makeRes();
    await handleAutomationsQueue(getReq, first.res, {}, contextRoot);
    expect(first.status()).toBe(200);
    expect(first.body().queue).toEqual([{ slug: 'queued-one', firedAt, enqueuedAt: expect.any(String) }]);

    // A second GET sees the SAME entry — proof it was never drained by the first.
    const second = makeRes();
    await handleAutomationsQueue(getReq, second.res, {}, contextRoot);
    expect(second.body().queue).toEqual(first.body().queue);
  });
});

// ─── the regression this task exists to prevent ─────────────────────────────

describe('startAutomationJob process-group wiring (the single most important detail in this task)', () => {
  it('passes host:"server" and a real registerChild function that returns an untrack function', async () => {
    let registeredUntrack: (() => void) | null = null;

    vi.mocked(runAutomation).mockImplementationOnce(async (_root: string, slug: string, opts: RunOptions) => {
      // The precondition this whole task guards: server-hosted runs MUST supply
      // a callback, never a bare ChildProcess — `registerChild`'s type signature
      // is `(killGroup: () => void) => () => void`, so a `trackChild(child)`
      // (ChildProcess) call site inside automation-job.ts would not satisfy it.
      if (opts.host !== 'server') throw new Error('expected host:"server"');
      if (typeof opts.registerChild !== 'function') throw new Error('expected a registerChild function');
      registeredUntrack = opts.registerChild(() => {});
      expect(typeof registeredUntrack).toBe('function');
      return fakeOutcome(slug, 'ok');
    });

    makeAutomation('long-runner', { approve: true });
    const { started } = startAutomationJob(contextRoot, 'long-runner');
    expect(started).toBe(true);

    await vi.waitFor(() => expect(currentAutomationJob(contextRoot)?.status).toBe('success'));
    expect(registeredUntrack).not.toBeNull();
  });

  it('killTrackedChildren() invokes the registered group-kill, proving the wiring end-to-end with the REAL lifecycle reaper', async () => {
    const groupKill = vi.fn();

    vi.mocked(runAutomation).mockImplementationOnce(
      (_root: string, slug: string, opts: RunOptions) =>
        new Promise<RunOutcome>((resolve) => {
          if (opts.host !== 'server') throw new Error('expected host:"server"');
          // Register with the REAL trackChild via automation-job.ts's real
          // wiring, and deliberately never call the returned untrack — this
          // simulates a run still in flight when the server shuts down.
          opts.registerChild(() => groupKill(-42, 'SIGKILL'));
          // Never resolve — the job stays "running" while we simulate shutdown.
          void resolve;
        }),
    );

    makeAutomation('in-flight', { approve: true });
    startAutomationJob(contextRoot, 'in-flight');

    await vi.waitFor(() => expect(vi.mocked(runAutomation)).toHaveBeenCalled());

    // Simulates `index.ts`'s shutdown handler calling killTrackedChildren()
    // (src/server/index.ts:618-631) — the exact path a server SIGTERM takes.
    killTrackedChildren();

    expect(groupKill).toHaveBeenCalledExactlyOnceWith(-42, 'SIGKILL');
    expect(groupKill.mock.calls[0][0]).toBeLessThan(0); // negative PID = process GROUP, never a bare PID
  });
});


// ─── The pending question on the list row ──────────────────────────────────
//
// The list used to carry `pendingQuestionId: string | null` and nothing more,
// which left the board able to say a verdict was owed but not what on — the
// words lived behind `/questions`, which is only fetched once the run's chat
// is already open, i.e. behind the thing the user was trying to reach.

describe('GET /api/automations — the pending question', () => {
  it('carries the question text and the ASKING session, not just an id', async () => {
    makeAutomation('asks');
    createQuestion(contextRoot, {
      slug: 'asks',
      runFiredAt: '2026-08-26T06:30:00.000Z',
      kind: 'flow-hitl',
      sessionId: '11111111-1111-4111-8111-111111111111',
      channel: 'chat',
      question: 'Onay kartı: onayla / reddet / geri bildirim ver',
      choices: [],
      nowISO: '2026-08-26T06:54:00.000Z',
    });
    // Bound by THIS machine's runner AND with a transcript on disk — the only
    // case the uuid is offered.
    recordAutomationSession('asks', '11111111-1111-4111-8111-111111111111');
    seedTranscript('11111111-1111-4111-8111-111111111111');
    const { res, status, body } = makeRes();
    await handleAutomationsList(getReq, res, {}, contextRoot);
    expect(status()).toBe(200);
    const row = (body().automations as Array<Record<string, unknown>>)[0];
    expect(row.pendingQuestion).toMatchObject({
      kind: 'flow-hitl',
      question: 'Onay kartı: onayla / reddet / geri bildirim ver',
      sessionId: '11111111-1111-4111-8111-111111111111',
      runFiredAt: '2026-08-26T06:30:00.000Z',
    });
  });

  it('WITHHOLDS the session id of a question this machine never bound, but still shows the question', async () => {
    // A question record travels inside the brain; its gitignore coverage is
    // best-effort. A pulled-in one must not hand this client a resumable
    // bypassPermissions uuid — the WS gate scans automations/cache/*.json only,
    // so it would not catch this source. The words still render: seeing what a
    // teammate's automation asks is fine; resuming their conversation is not.
    makeAutomation('foreign');
    createQuestion(contextRoot, {
      slug: 'foreign',
      runFiredAt: '2026-08-26T06:30:00.000Z',
      kind: 'flow-hitl',
      sessionId: '99999999-9999-4999-8999-999999999999',
      channel: 'chat',
      question: 'Ship it?',
      choices: [],
      nowISO: '2026-08-26T06:54:00.000Z',
    });
    const { res, body } = makeRes();
    await handleAutomationsList(getReq, res, {}, contextRoot);
    const row = (body().automations as Array<Record<string, unknown>>)[0];
    expect(row.pendingQuestion).toMatchObject({ question: 'Ship it?', sessionId: null });
  });

  it('is null when nothing is open, and drops the answered-question fields', async () => {
    makeAutomation('quiet');
    const { res, body } = makeRes();
    await handleAutomationsList(getReq, res, {}, contextRoot);
    const row = (body().automations as Array<Record<string, unknown>>)[0];
    expect(row.pendingQuestion).toBeNull();
  });

  it('never leaks the answer-side fields a pending question does not have', async () => {
    makeAutomation('asks');
    createQuestion(contextRoot, {
      slug: 'asks',
      runFiredAt: '2026-08-26T06:30:00.000Z',
      kind: 'flow-hitl',
      sessionId: '11111111-1111-4111-8111-111111111111',
      channel: 'chat',
      question: 'q?',
      choices: [],
      nowISO: '2026-08-26T06:54:00.000Z',
    });
    recordAutomationSession('asks', '11111111-1111-4111-8111-111111111111');
    seedTranscript('11111111-1111-4111-8111-111111111111');
    const { res, body } = makeRes();
    await handleAutomationsList(getReq, res, {}, contextRoot);
    const row = (body().automations as Array<Record<string, unknown>>)[0];
    expect(Object.keys(row.pendingQuestion as object).sort())
      .toEqual(['choices', 'createdAt', 'id', 'kind', 'question', 'runFiredAt', 'sessionId']);
  });
});

// ─── Attention (D7) ────────────────────────────────────────────────────────

describe('GET /api/automations/attention', () => {
  // The watermark file prunes marks older than its TTL against the wall clock (`ackAttention`
  // reads Date.now()), so a fixed 2026-08-28 run only stays acked while "now" is near it. Pin the
  // clock (Date only; timers and I/O stay real) so the test never depends on the calendar.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-28T07:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns runs needing a human WITHOUT advancing the watermark', async () => {
    makeAutomation('breaks');
    recordRun(contextRoot, 'breaks', {
      firedAt: '2026-08-28T06:30:00.000Z',
      startedAt: '2026-08-28T06:30:01.000Z',
      finishedAt: '2026-08-28T06:31:00.000Z',
      status: 'failed',
      durationMs: 59000,
      outputPath: null,
      error: 'boom',
      exitCode: 1,
      sessionId: '11111111-1111-4111-8111-111111111111',
      costUsd: null,
      numTurns: null,
      permissionDenials: 0,
    });
    recordAutomationSession('breaks', '11111111-1111-4111-8111-111111111111');
    seedTranscript('11111111-1111-4111-8111-111111111111');

    const first = makeRes();
    await handleAutomationsAttention(getReq, first.res, {}, contextRoot);
    expect(first.status()).toBe(200);
    expect((first.body().runs as unknown[])).toHaveLength(1);
    expect(first.body().watermark).toBeNull();

    // A read must not consume: closing the app mid-open is the exact moment
    // this feature exists to cover.
    const second = makeRes();
    await handleAutomationsAttention(getReq, second.res, {}, contextRoot);
    expect((second.body().runs as unknown[])).toHaveLength(1);
  });

  it('ack narrows the window, and a bad mark is refused rather than written', async () => {
    // The mark expires 90 days after its time (WATERMARK_TTL_MS): pin the clock near the run, or
    // the test rots once the calendar passes 2026-11-26.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-29T00:00:00.000Z'));
    onTestFinished(() => { vi.useRealTimers(); });
    makeAutomation('breaks');
    recordRun(contextRoot, 'breaks', {
      firedAt: '2026-08-28T06:30:00.000Z',
      startedAt: '2026-08-28T06:30:01.000Z',
      finishedAt: '2026-08-28T06:31:00.000Z',
      status: 'timeout',
      durationMs: 59000,
      outputPath: null,
      error: 'timed out',
      exitCode: null,
      sessionId: '11111111-1111-4111-8111-111111111111',
      costUsd: null,
      numTurns: null,
      permissionDenials: 0,
    });
    recordAutomationSession('breaks', '11111111-1111-4111-8111-111111111111');
    seedTranscript('11111111-1111-4111-8111-111111111111');

    const bad = makeRes();
    await handleAutomationsAttentionAck(makePostReqWithBody({ upTo: 'nope' }), bad.res, {}, contextRoot);
    expect(bad.status()).toBe(400);

    const stillThere = makeRes();
    await handleAutomationsAttention(getReq, stillThere.res, {}, contextRoot);
    expect((stillThere.body().runs as unknown[])).toHaveLength(1);

    const ack = makeRes();
    await handleAutomationsAttentionAck(
      makePostReqWithBody({ upTo: '2026-08-28T06:31:00.000Z' }), ack.res, {}, contextRoot,
    );
    expect(ack.status()).toBe(200);

    const after = makeRes();
    await handleAutomationsAttention(getReq, after.res, {}, contextRoot);
    expect((after.body().runs as unknown[])).toEqual([]);
    expect(after.body().watermark).toBe('2026-08-28T06:31:00.000Z');
  });
});


describe('schedule slots over the dashboard routes', () => {
  const SLOTS = [
    { kind: 'weekly', days: ['mon'], at: '09:30' },
    { kind: 'weekly', days: ['mon', 'tue', 'wed', 'thu', 'fri'], at: '16:30' },
  ];

  it('create takes slots, and the summary carries every slot and the earliest next fire', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsCreate(makePostReqWithBody({ title: 'Funnel', prompt: 'Report.', mode: 'sched', slots: SLOTS }), res, {}, contextRoot);
    expect(status()).toBe(200);
    const a = body().automation as Record<string, unknown>;
    expect(a.scheduleLabel).toBe('mon 09:30 · mon–fri 16:30');
    expect(a.schedule).toEqual({ slots: SLOTS });
    expect(typeof a.nextFireAt).toBe('string');
    const next = new Date(a.nextFireAt as string);
    expect([9, 16]).toContain(next.getHours());
    expect(a.scheduleError).toBeNull();
  });

  it('update replaces the slots, and a bad slot is a 400 naming it — nothing written', async () => {
    const m = makeAutomation('funnel');
    const ok = makeRes();
    await handleAutomationsUpdate(makePostReqWithBody({ slots: SLOTS }), ok.res, { slug: m.slug }, contextRoot);
    expect(ok.status()).toBe(200);
    expect((ok.body().automation as Record<string, unknown>).scheduleLabel).toBe('mon 09:30 · mon–fri 16:30');

    const bad = makeRes();
    await handleAutomationsUpdate(
      makePostReqWithBody({ slots: [...SLOTS, { kind: 'nth', nth: [{ weekday: 'mon', n: 9 }], at: '09:00' }] }),
      bad.res, { slug: m.slug }, contextRoot,
    );
    expect(bad.status()).toBe(400);
    expect(JSON.stringify(bad.body())).toMatch(/slot 3/);
  });
});

describe('whiteboard over the dashboard routes (a board agent)', () => {
  const createBody = (whiteboard: unknown) => ({ title: 'Board helper', prompt: 'Help on this board.', mode: 'call', whiteboard });

  it('create writes the home board, approves it with the board recorded, and list/show carry it', async () => {
    const { slug: board } = createWhiteboard(contextRoot, 'Growth');
    const { res, status, body } = makeRes();
    await handleAutomationsCreate(makePostReqWithBody(createBody(board)), res, {}, contextRoot);
    expect(status()).toBe(200);
    const created = body().automation as Record<string, unknown>;
    expect(created).toMatchObject({ slug: 'board-helper', whiteboard: board, approved: true });
    expect(getAutomation(contextRoot, 'board-helper')!.whiteboard).toBe(board);
    expect(getApproval(projectRoot, 'board-helper')?.whiteboard).toBe(board);

    const list = makeRes();
    await handleAutomationsList(getReq, list.res, {}, contextRoot);
    const summary = (list.body().automations as Array<Record<string, unknown>>).find((a) => a.slug === 'board-helper');
    expect(summary?.whiteboard).toBe(board);

    const show = makeRes();
    await handleAutomationsShow(getReq, show.res, { slug: 'board-helper' }, contextRoot);
    expect((show.body().automation as Record<string, unknown>).whiteboard).toBe(board);
  });

  it('an ordinary agent carries whiteboard: null on the summary and the detail', async () => {
    makeAutomation('plain');
    const list = makeRes();
    await handleAutomationsList(getReq, list.res, {}, contextRoot);
    expect((list.body().automations as Array<Record<string, unknown>>)[0].whiteboard).toBeNull();
    const show = makeRes();
    await handleAutomationsShow(getReq, show.res, { slug: 'plain' }, contextRoot);
    const detail = show.body().automation as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(detail, 'whiteboard')).toBe(true);
    expect(detail.whiteboard).toBeNull();
  });

  it('create refuses an invalid slug, a missing board, a symlinked board and a non-string, writing nothing', async () => {
    const { slug: real } = createWhiteboard(contextRoot, 'Real');
    symlinkSync(join(contextRoot, 'whiteboards', real), join(contextRoot, 'whiteboards', 'linked'));
    for (const whiteboard of ['Not A Slug', 'no-such-board', 'linked', 42]) {
      const { res, status, body } = makeRes();
      await handleAutomationsCreate(makePostReqWithBody(createBody(whiteboard)), res, {}, contextRoot);
      expect(status(), String(whiteboard)).toBe(400);
      expect(body().error).toBe('invalid');
      expect(getAutomation(contextRoot, 'board-helper')).toBeNull();
    }
  });

  it('create without a whiteboard is unchanged: no key, an ordinary agent', async () => {
    const { res, status, body } = makeRes();
    await handleAutomationsCreate(makePostReqWithBody({ title: 'Plain', prompt: 'Do it.', mode: 'call' }), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect((body().automation as Record<string, unknown>).whiteboard).toBeNull();
    expect(getApproval(projectRoot, 'plain')).not.toHaveProperty('whiteboard');
  });
});

describe('automations bound to an agent (create picks an agent)', () => {
  const T = new Date('2026-10-12T09:00:00.000Z');

  it('refuses an agent not approved on this machine with 409 agent_unapproved, writing nothing', async () => {
    const { createAgent } = await import('../../src/lib/agents/store.js');
    createAgent(contextRoot, { slug: 'scout', title: 'Scout', prompt: 'Scout.' });
    const { res, status, body } = makeRes();
    await handleAutomationsCreate(makePostReqWithBody({ title: 'Daily scout', agent: 'scout' }), res, {}, contextRoot);
    expect(status()).toBe(409);
    expect(body().error).toBe('agent_unapproved');
    expect(String(body().message)).toContain('AI Team page');
    expect(getAutomation(contextRoot, 'daily-scout')).toBeNull();
  });

  it('creates a job for an approved agent, approved here, carrying agent and job on the summary', async () => {
    const { createAgent } = await import('../../src/lib/agents/store.js');
    createAgent(contextRoot, { slug: 'scout', title: 'Scout', prompt: 'Scout.' }, { approve: { now: T } });
    const { res, status, body } = makeRes();
    await handleAutomationsCreate(
      makePostReqWithBody({ title: 'Daily scout', agent: 'scout', job: 'Check the top five.', days: 'daily', at: '07:00' }),
      res, {}, contextRoot,
    );
    expect(status()).toBe(200);
    expect(body().automation).toMatchObject({
      slug: 'daily-scout', agent: 'scout', agentTitle: 'Scout', job: 'Check the top five.', approved: true, mode: 'sched',
    });
  });

  it('a same-slug pair on a (b)-approved migrated call agent keeps the agent run-approved', async () => {
    const { splitLegacyManifest } = await import('../../src/lib/agents/split.js');
    const { getRunTarget } = await import('../../src/lib/automations/store.js');
    const { checkApproval } = await import('../../src/lib/automations/registry.js');
    const legacy = createAutomation(contextRoot, { slug: 'helper', title: 'Helper', mode: 'call', prompt: 'Help.', review: 'agent' });
    approveAutomation(projectRoot, legacy, T);
    expect(splitLegacyManifest(contextRoot, 'helper', { home: fakeHome }).outcome).toBe('split');

    const { res, status, body } = makeRes();
    await handleAutomationsCreate(makePostReqWithBody({ title: 'Helper daily', slug: 'helper', agent: 'helper' }), res, {}, contextRoot);
    expect(status()).toBe(200);
    expect(body().automation).toMatchObject({ slug: 'helper', agent: 'helper', approved: true });
    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'helper', 'agent')!, undefined, 'run').approved).toBe(true);
  });

  it('an identity edit through a bound job re-stamps its agent; deleting the job keeps the agent', async () => {
    const { createAgent, getAgent } = await import('../../src/lib/agents/store.js');
    const { getRunTarget } = await import('../../src/lib/automations/store.js');
    const { checkApproval } = await import('../../src/lib/automations/registry.js');
    const { handleAutomationsDelete } = await import('../../src/server/routes/automations.js');
    createAgent(contextRoot, { slug: 'scout', title: 'Scout', prompt: 'Scout.' }, { approve: { now: T } });
    createAutomation(contextRoot, { slug: 'daily-scout', title: 'Daily scout', agent: 'scout', days: 'daily', at: '07:00' }, { approve: { now: T } });

    const u = makeRes();
    await handleAutomationsUpdate(makePostReqWithBody({ prompt: 'Scout harder.', at: '08:00' }), u.res, { slug: 'daily-scout' }, contextRoot);
    expect(u.status()).toBe(200);
    expect(getAgent(contextRoot, 'scout')!.prompt).toBe('Scout harder.');
    expect(u.body().automation).toMatchObject({ approved: true });
    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'scout', 'agent')!, undefined, 'run').approved).toBe(true);

    const d = makeRes();
    await handleAutomationsDelete(makePostReqWithBody(), d.res, { slug: 'daily-scout' }, contextRoot);
    expect(d.status()).toBe(200);
    expect(d.body()).toMatchObject({ ok: true, agentKept: 'scout' });
    expect(getAgent(contextRoot, 'scout')).not.toBeNull();
    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'scout', 'agent')!, undefined, 'run').approved).toBe(true);
  });

  it('refuses to delete an unsplit member own manifest here (409): that is the member delete road', async () => {
    const { getAgent } = await import('../../src/lib/agents/store.js');
    const { handleAutomationsDelete } = await import('../../src/server/routes/automations.js');
    createAutomation(contextRoot, { slug: 'solo', title: 'Solo', prompt: 'Run solo.', days: 'daily', at: '07:00' }, { approve: { now: T } });
    expect(getAgent(contextRoot, 'solo')?.implicit).toBe(true);
    const d = makeRes();
    await handleAutomationsDelete(makePostReqWithBody(), d.res, { slug: 'solo' }, contextRoot);
    expect(d.status()).toBe(409);
    expect(d.body().error).toBe('member_own_manifest');
    expect(getAutomation(contextRoot, 'solo')).not.toBeNull();
  });

  it('passes a job edit to a bound automation and re-approves it here; null clears it', async () => {
    const { createAgent, getAgent } = await import('../../src/lib/agents/store.js');
    const { getRunTarget } = await import('../../src/lib/automations/store.js');
    const { checkApproval } = await import('../../src/lib/automations/registry.js');
    createAgent(contextRoot, { slug: 'scout', title: 'Scout', prompt: 'Scout.' }, { approve: { now: T } });
    createAutomation(contextRoot, {
      slug: 'daily-scout', title: 'Daily scout', agent: 'scout', job: 'Check the top five.', days: 'daily', at: '07:00',
    }, { approve: { now: T } });

    const u = makeRes();
    await handleAutomationsUpdate(makePostReqWithBody({ job: 'Check the top ten.' }), u.res, { slug: 'daily-scout' }, contextRoot);
    expect(u.status()).toBe(200);
    expect(u.body().automation).toMatchObject({ job: 'Check the top ten.', approved: true });
    const edited = getRunTarget(contextRoot, 'daily-scout', 'automation')!;
    expect(edited.job).toBe('Check the top ten.');
    expect(checkApproval(projectRoot, edited, undefined, 'run').approved).toBe(true);
    expect(getAgent(contextRoot, 'scout')!.prompt).toBe('Scout.');

    const c = makeRes();
    await handleAutomationsUpdate(makePostReqWithBody({ job: null }), c.res, { slug: 'daily-scout' }, contextRoot);
    expect(c.status()).toBe(200);
    expect(c.body().automation).toMatchObject({ job: '', approved: true });
  });

  it('refuses a job edit on an unsplit automation, on an agent you only call, and a job that is not text', async () => {
    const { createAgent } = await import('../../src/lib/agents/store.js');
    createAgent(contextRoot, { slug: 'scout', title: 'Scout', prompt: 'Scout.' }, { approve: { now: T } });
    createAutomation(contextRoot, { slug: 'daily-scout', title: 'Daily scout', agent: 'scout', days: 'daily', at: '07:00' });
    createAutomation(contextRoot, { slug: 'legacy', title: 'Legacy', prompt: 'Do it.', days: 'daily', at: '09:00' });

    for (const slug of ['legacy', 'scout']) {
      const r = makeRes();
      await handleAutomationsUpdate(makePostReqWithBody({ job: 'Post it.' }), r.res, { slug }, contextRoot);
      expect(r.status(), slug).toBe(400);
      expect(r.body().message, slug).toMatch(/picks an agent/);
    }
    const bad = makeRes();
    await handleAutomationsUpdate(makePostReqWithBody({ job: 42 }), bad.res, { slug: 'daily-scout' }, contextRoot);
    expect(bad.status()).toBe(400);
  });
});

// ─── kosullu-otomasyon C2: a condition is stamped only on the hash the owner was shown ────────

describe('approve routes and a condition script', () => {
  const SCRIPT = 'test -s orders/new.csv && cat orders/new.csv';
  const conditional = (slug: string) => createAutomation(contextRoot, {
    slug, title: 'Northwind new orders', days: 'daily', at: '09:00', prompt: 'Summarise the new orders.', condition: SCRIPT,
  });

  it('the detail carries the script and the hash it rendered', async () => {
    conditional('nw-orders');
    const show = makeRes();
    await handleAutomationsShow(getReq, show.res, { slug: 'nw-orders' }, contextRoot);
    const body = show.body() as { automation: { condition: string; conditionWake: boolean }; manifestHash: string; review: string };
    expect(body.automation.condition).toBe(SCRIPT);
    expect(body.automation.conditionWake).toBe(true);
    expect(body.manifestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(body.review).toContain('orders/new.csv');
  });

  it('no shownHash, or a stale one, is 409 and stamps nothing; the shown hash stamps', async () => {
    conditional('nw-orders');
    const none = makeRes();
    await handleAutomationsApprove(makePostReqWithBody({}), none.res, { slug: 'nw-orders' }, contextRoot);
    expect(none.status()).toBe(409);
    expect(getApproval(projectRoot, 'nw-orders')).toBeNull();

    const stale = makeRes();
    await handleAutomationsApprove(makePostReqWithBody({ shownHash: 'a'.repeat(64) }), stale.res, { slug: 'nw-orders' }, contextRoot);
    expect(stale.status()).toBe(409);
    expect(getApproval(projectRoot, 'nw-orders')).toBeNull();

    const show = makeRes();
    await handleAutomationsShow(getReq, show.res, { slug: 'nw-orders' }, contextRoot);
    const ok = makeRes();
    await handleAutomationsApprove(makePostReqWithBody({ shownHash: show.body().manifestHash }), ok.res, { slug: 'nw-orders' }, contextRoot);
    expect(ok.status()).toBe(200);
    expect(getApproval(projectRoot, 'nw-orders')?.conditionWitnessed).toBeTruthy();
  });

  it('a routine without a condition still approves with no body', async () => {
    makeAutomation('plain-one', { approve: false });
    const r = makeRes();
    await handleAutomationsApprove(makePostReqWithBody({}), r.res, { slug: 'plain-one' }, contextRoot);
    expect(r.status()).toBe(200);
  });

  it('an approval question never approves an unwitnessed condition: 409, the question stays open', async () => {
    conditional('nw-orders');
    const q = createQuestion(contextRoot, {
      slug: 'nw-orders', runFiredAt: '2026-11-15T09:00:00.000Z', kind: 'approval', sessionId: null, channel: 'chat',
      question: 'Approve the edited manifest?', nowISO: '2026-11-15T09:00:01.000Z',
    });
    const r = makeRes();
    await handleAutomationsQuestionAnswer(makePostReqWithBody({ answer: 'approve' }), r.res, { id: q.id }, contextRoot);
    expect(r.status()).toBe(409);
    expect(String((r.body() as { error?: { message?: string } }).error?.message ?? JSON.stringify(r.body()))).toMatch(/condition script/);
    expect(getApproval(projectRoot, 'nw-orders')).toBeNull();
    expect(claimQuestion(contextRoot, q, 'reject', 'dashboard').claimed).toBe(true);
  });
});
