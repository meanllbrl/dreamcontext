/**
 * Plan hafiza-sureci C1 (criterion 6): what the recall worker answers is, after the IPC channel's
 * structured clone (`serialization: 'advanced'` = v8 serialize) and the route's JSON, byte for byte
 * the body the route sent when it ran in the server. Timing fields aside (`ms`, `tookMs`, `timing`:
 * how long this run took). Models are off here (no download, no ONNX): BM25 and the corpus decide.
 * Fixture vault: fictional.
 */
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/embeddings/embedder.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/embeddings/embedder.js')>()),
  embeddingsAvailable: vi.fn(async () => false),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

import { handleRecallGet, handleRecallPromptPost } from '../../src/server/routes/recall.js';
import { runRecallOp } from '../../src/server/recall-worker/ops.js';
import { hybridPromptRecall, toWirePromptHit } from '../../src/cli/commands/hook.js';
import { hybridVaultSearch, toWireQueryHit } from '../../src/cli/commands/memory.js';
import { modelHost } from '../../src/lib/embeddings/embedder.js';

let dir: string;
let root: string;
let server: Server;
let port: number;
const NOW = new Date('2026-11-20T10:00:00Z');
const ctx = { progress: () => {} };

/** Over the IPC channel and out as JSON, the way the worker's answer reaches the hook. */
const overWire = (v: unknown): unknown => JSON.parse(JSON.stringify(deserialize(serialize(v))));
/** A body with its run-time fields zeroed. */
function untimed(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (k, x) => (k === 'ms' || k === 'tookMs' ? 0 : k === 'timing' ? null : x)));
}

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-worker-parity-')));
  root = join(dir, 'proj', '_dream_context');
  for (const d of ['knowledge', 'state', 'agents', 'knowledge/patterns']) mkdirSync(join(root, d), { recursive: true });
  const md = (rel: string, fm: string, body: string) => writeFileSync(join(root, rel), `---\n${fm}\n---\n${body}\n`);
  md('knowledge/checkout-flow.md', 'name: checkout-flow\ndescription: how the checkout pays\ntags: [payments]', '## Flow\ncheckout flow payment provider webhook retries\n## Edge\nrefunds and partial captures');
  md('knowledge/checkout-copy.md', 'name: checkout-copy\ndescription: checkout words', '## Copy\ncheckout page copy and button text, Türkçe: ödeme sayfası');
  md('knowledge/billing-ledger.md', 'name: billing-ledger\ndescription: billing', '## Ledger\nbilling ledger payment reconciliation');
  md('knowledge/patterns/checkout-rule.md', 'name: checkout-rule\ndescription: a pattern', 'checkout flow payment rule');
  md('state/fix-webhook-retries.md', 'id: task_W1\nname: Fix webhook retries\ndescription: retries double charge\nstatus: in_progress\npriority: high', '## Why\npayment webhook retries charge twice at checkout');
  md('agents/funnel.md', 'name: funnel\ndescription: Funnel agent, owns checkout conversion and payment funnels', 'You own the checkout funnel and payment conversion.');
  server = createServer((req, res) => {
    if (req.method === 'GET') void handleRecallGet(req, res, {}, root);
    else void handleRecallPromptPost(req, res, {}, root);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as { port: number }).port;
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const post = async (body: unknown): Promise<unknown> => {
  const r = await fetch(`http://127.0.0.1:${port}/api/recall/prompt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(r.status).toBe(200);
  return r.json();
};

describe('the worker answers what the route sent in-process', () => {
  it('runs with no model host: the route here is the in-process path', () => {
    expect(modelHost()).toBeNull();
  });

  const turns: Array<[string, string | null, string | null]> = [
    ['checkout payment webhook retries', null, null],
    ['why does the checkout charge twice', 'we looked at the billing ledger yesterday', 'checkout funnel conversion'],
    ['ödeme sayfası butonu', null, null],
    ['nothing matches zzqx', null, null],
  ];
  for (const [search, prev, teamQuery] of turns) {
    it(`shortlist: ${search.slice(0, 24)}`, async () => {
      const route = await post({ kind: 'shortlist', search, prev, root, tier: 'local', now: NOW.toISOString(), teamQuery });
      const worker = overWire(await runRecallOp('shortlist', { root, search, prev, tier: 'local', now: NOW.toISOString(), teamQuery }, ctx));
      expect(JSON.stringify(untimed(worker))).toBe(JSON.stringify(untimed(route)));
    });
  }

  it('search (the ⌘K panel): the same hits, in the same order', async () => {
    for (const q of ['checkout payment', 'ödeme', 'billing ledger', 'zzqx']) {
      const r = await fetch(`http://127.0.0.1:${port}/api/recall?q=${encodeURIComponent(q)}&top=12`);
      const route = await r.json() as { hits: unknown[]; mode: string };
      expect(route.mode).toBe('bm25');
      const worker = overWire(await runRecallOp('search', { root, query: q, types: null, minLevel: null, topK: 12, useHybrid: false }, ctx));
      expect(JSON.stringify(worker)).toBe(JSON.stringify(route.hits));
    }
  });

  it('promptRecall: the hook block body (label and hits)', async () => {
    const prompt = 'checkout payment webhook retries';
    const r = await hybridPromptRecall(prompt, root, 'local');
    const inProcess = overWire({ label: r.label, timing: r.timing, hits: r.hits.map(toWirePromptHit) });
    const worker = overWire(await runRecallOp('promptRecall', { root, prompt, tier: 'local', appChat: null }, ctx));
    expect(JSON.stringify(untimed(worker))).toBe(JSON.stringify(untimed(inProcess)));
  });

  it('queryRecall: the memory recall body', async () => {
    const prompt = 'billing ledger payment';
    const r = await hybridVaultSearch(root, prompt, 10, undefined, undefined, 'local');
    const inProcess = overWire({ kind: 'query', corpusSize: r.corpusSize, timing: r.timing, hits: r.hits.map(toWireQueryHit) });
    const worker = overWire(await runRecallOp('queryRecall', { root, prompt, topK: 10, tier: 'local', appChat: null }, ctx));
    expect(JSON.stringify(untimed(worker))).toBe(JSON.stringify(untimed(inProcess)));
  });

  it('refuses what is not its shape: no root, a relative root, an unknown tier', async () => {
    const code = async (args: unknown) => { try { await runRecallOp('search', args, ctx); return 'ok'; } catch (e) { return (e as { code: string }).code; } };
    expect(await code({ query: 'x' })).toBe('bad_args');
    expect(await code({ root: 'relative/_dream_context', query: 'x' })).toBe('bad_args');
    expect(await code(null)).toBe('bad_args');
    let tier = 'ok';
    try { await runRecallOp('shortlist', { root, search: 'x', tier: 'everywhere', now: NOW.toISOString() }, ctx); } catch (e) { tier = (e as { code: string }).code; }
    expect(tier).toBe('bad_args');
  });
});
