/**
 * Plan hafiza-sureci C4 + C5 (criterion 9): the server's routes with the recall worker installed as
 * the model host. A hung worker never holds the `delegate` answer past its 1.5 s hint deadline; with
 * no worker at all the panel search answers by keyword, board images go out as they are (and are not
 * remembered), the model status comes from the disk, and the hook's shortlist gets a 503 it treats as
 * "recall yourself". The server's own recall memos (the route corpus, the board images) empty on the
 * one memo clock, and the registry holds exactly the six memos the plan names.
 * Fixture vault: fictional.
 */
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ loads: 0 }));
vi.mock('@huggingface/transformers', () => {
  fake.loads++;
  return { env: {}, pipeline: async () => { throw new Error('no model in this test'); } };
});

// The six registrations, imported on purpose: the exact set below is theirs.
import '../../src/lib/shard-store.js';
import '../../src/lib/embeddings/store.js';
import '../../src/lib/embeddings/vector-store.js';
import '../../src/lib/recall-corpus-cache.js';
import { _routeCorpusCacheSize, handleRecallGet, handleRecallHaikuGet, handleRecallPromptPost } from '../../src/server/routes/recall.js';
import { _assetCacheSize, resolveBoardAssets } from '../../src/server/routes/knowledge.js';
import { delegateTeamHint, TEAM_HINT_DEADLINE_MS } from '../../src/server/routes/super.js';
import { getEmbedModelStatus, isEmbedModelDownloaded, setModelHost } from '../../src/lib/embeddings/embedder.js';
import { _resetRecallWorker, recallWorkerHost, recallWorkerModelError, recallWorkerState, setRecallWorkerEntry } from '../../src/server/recall-worker/client.js';
import '../../src/lib/frontmatter-cache.js';
import '../../src/lib/task-backend/sync-state.js';
import { _resetMemoClock, memoClockTick, memoLastUsedAt, registeredMemos } from '../../src/lib/memo-clock.js';
import { shortlistViaDashboard } from '../../src/cli/commands/hook.js';
import type { Job } from '../../src/lib/super/jobs.js';

const FAKE = resolve(__dirname, '../fixtures/recall-worker/fake-worker.mjs');
const MIN = 60_000;
let dir: string;
let root: string;
let home: string;
let board: string;
let server: Server;
let port: number;

const realHome = process.env.HOME;
beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-worker-routes-')));
  root = join(dir, 'proj', '_dream_context');
  home = join(dir, 'home');
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  // An in-process embed records e5's health under HOME (embeddings/health.ts): never the developer's real one.
  process.env.HOME = home;
  for (const d of ['knowledge', 'state', 'agents', 'assets']) mkdirSync(join(root, d), { recursive: true });
  const md = (rel: string, fm: string, body: string) => writeFileSync(join(root, rel), `---\n${fm}\n---\n${body}\n`);
  md('knowledge/checkout-flow.md', 'name: checkout-flow\ndescription: how the checkout pays', '## Flow\ncheckout flow payment provider webhook retries');
  md('knowledge/billing-ledger.md', 'name: billing-ledger\ndescription: billing', '## Ledger\nbilling ledger payment reconciliation');
  md('agents/funnel.md', 'name: funnel\ndescription: Funnel agent, owns checkout conversion and payment funnels', 'You own the checkout funnel.');
  // Not a real PNG: sharp cannot read it, so it always goes out as it is.
  writeFileSync(join(root, 'assets', 'shot.png'), Buffer.from('not really a png'));
  board = 'abcdef12: [[assets/shot.png]]\n';
  server = createServer((req, res) => {
    const u = req.url ?? '';
    if (u.startsWith('/api/recall/haiku')) void handleRecallHaikuGet(req, res, {}, root);
    else if (req.method === 'GET') void handleRecallGet(req, res, {}, root);
    else void handleRecallPromptPost(req, res, {}, root);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as { port: number }).port;
});
afterEach(() => {
  setModelHost(null);
  _resetRecallWorker();
  setRecallWorkerEntry(null);
  delete process.env.FAKE_HANG_ALL;
  vi.unstubAllEnvs();
});
afterAll(() => {
  process.env.HOME = realHome;
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const withHost = (entry: string) => { setRecallWorkerEntry(entry); setModelHost(recallWorkerHost, recallWorkerModelError); };
const job = (brief: string): Job => ({ brief, prompt: brief } as unknown as Job);

describe('a hung worker', () => {
  it('never holds the delegate answer past the hint deadline, and gives no hint', async () => {
    process.env.FAKE_HANG_ALL = '1';
    withHost(FAKE);
    const started = Date.now();
    const hint = await delegateTeamHint(root, job('improve the checkout funnel conversion'), 'child-x');
    expect(hint).toBeNull();
    expect(Date.now() - started).toBeLessThanOrEqual(TEAM_HINT_DEADLINE_MS + 200);
  });
});

describe('no worker at all (its entry is missing)', () => {
  it('the panel search answers by keyword, labelled bm25', async () => {
    withHost(join(dir, 'no-such-worker.js'));
    const r = await fetch(`http://127.0.0.1:${port}/api/recall?q=checkout%20payment`);
    expect(r.status).toBe(200);
    const body = await r.json() as { mode: string; hits: Array<{ slug: string }> };
    expect(body.mode).toBe('bm25');
    expect(body.hits.map((h) => h.slug)).toContain('checkout-flow');
    expect(recallWorkerState().down).toBe('entry_missing');
  });

  it('a board image goes out as it is, and is not remembered', async () => {
    withHost(join(dir, 'no-such-worker.js'));
    const before = _assetCacheSize();
    const files = await resolveBoardAssets(board, [root], 'test');
    expect(files.abcdef12?.mimeType).toBe('image/png');
    expect(_assetCacheSize()).toBe(before);
  });

  it('the model status comes from the disk, and no model library loads in the server', () => {
    withHost(join(dir, 'no-such-worker.js'));
    const s = getEmbedModelStatus();
    expect(s.state).toBe(isEmbedModelDownloaded() ? 'ready' : 'not_downloaded');
    expect(fake.loads).toBe(0);
  });

  it('the hook shortlist gets 503 recall_unavailable, and the hook takes it as "recall yourself"', async () => {
    withHost(join(dir, 'no-such-worker.js'));
    const now = new Date('2026-11-20T10:00:00Z');
    const r = await fetch(`http://127.0.0.1:${port}/api/recall/prompt`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'shortlist', search: 'checkout', prev: null, root, tier: 'local', now: now.toISOString() }),
    });
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toBe('recall_unavailable');
    expect(await shortlistViaDashboard({ search: 'checkout', prev: null, root, tier: 'local', now, teamQuery: null }, { port, home })).toBeNull();
  });
});

describe('the server memo clock (C5)', () => {
  it('a worker-down search and the Haiku keyword fallback fill the route corpus; a board fills the image cache; the tick empties both', async () => {
    _resetMemoClock();
    withHost(join(dir, 'no-such-worker.js'));
    await (await fetch(`http://127.0.0.1:${port}/api/recall?q=billing`)).json();
    expect(_routeCorpusCacheSize()).toBeGreaterThan(0);
    // No claude on PATH: the Haiku search falls back to BM25 over the route corpus.
    const empty = join(dir, 'empty-bin');
    mkdirSync(empty, { recursive: true });
    vi.stubEnv('PATH', empty);
    const h = await (await fetch(`http://127.0.0.1:${port}/api/recall/haiku?q=ledger&types=knowledge`)).json() as { mode: string };
    expect(h.mode).toBe('bm25');
    const routeCorpora = _routeCorpusCacheSize();
    expect(routeCorpora).toBeGreaterThanOrEqual(2); // the all-types and the knowledge-only corpus
    vi.unstubAllEnvs();

    // In-process images (no host): sharp cannot read this one, the original is remembered.
    setModelHost(null);
    await resolveBoardAssets(board, [root], 'test');
    expect(_assetCacheSize()).toBeGreaterThan(0);

    const used = memoLastUsedAt();
    expect(memoClockTick(used + 29 * MIN)).toBe(false);
    expect(_routeCorpusCacheSize()).toBe(routeCorpora);
    expect(memoClockTick(used + 31 * MIN)).toBe(true);
    expect(_routeCorpusCacheSize()).toBe(0);
    expect(_assetCacheSize()).toBe(0);
  });

  it('the registry holds exactly the six memos of the plan, plus gray-matter\'s bounded cache and the task sync ledger', () => {
    // corpus-cache and shard-store both end in releaseShardStores (resetCorpusCacheMemo calls it):
    // running it twice is harmless, and the two names are kept on purpose; neither is a copy to delete.
    expect(registeredMemos()).toEqual(['board-assets', 'corpus-cache', 'e5-store', 'frontmatter', 'recall-route-corpus', 'shard-store', 'sync-state', 'vector-index']);
  });
});
