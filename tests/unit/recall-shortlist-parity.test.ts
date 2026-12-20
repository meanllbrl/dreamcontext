/**
 * Plan dev-json-bolme C3: the judged recall's free half (the shortlist) comes from the running dashboard
 * server when it can, and is then exactly what the hook would have built itself: the same keys, strong
 * set, channel and passages, the same judge prompt, the same AI Team hits. Every refusal (another machine,
 * another vault, a bad body, an older server's 400) sends the hook down its own path with the same result.
 * Fixture vault: fictional.
 */
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildCorpusCached } from '../../src/lib/recall-corpus-cache.js';
import { judgeShortlist, judgedRecall, type Shortlist } from '../../src/lib/recall-judged.js';
import type { JudgeCall, runJudge } from '../../src/lib/recall-judge.js';
import { teamHitsOf } from '../../src/lib/agents/team-roster.js';
import { judgedPromptRecall, shortlistViaDashboard } from '../../src/cli/commands/hook.js';
import { handleRecallPromptPost, SHORTLIST_MAX_CHARS } from '../../src/server/routes/recall.js';

vi.mock('../../src/lib/embeddings/embedder.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/embeddings/embedder.js')>()),
  embeddingsAvailable: vi.fn(async () => false),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

let dir: string;
let root: string;
let home: string;
let server: Server;
let port: number;
const NOW = new Date('2026-11-20T10:00:00Z');

/** The serialized shortlist, timing aside (`ms` is how long this one took). */
const wire = (s: Shortlist) => JSON.stringify({ ...s, ms: 0 });

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-shortlist-')));
  root = join(dir, 'proj', '_dream_context');
  home = join(dir, 'home');
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  for (const d of ['knowledge', 'state', 'agents', 'knowledge/patterns']) mkdirSync(join(root, d), { recursive: true });
  const md = (rel: string, fm: string, body: string) => writeFileSync(join(root, rel), `---\n${fm}\n---\n${body}\n`);
  md('knowledge/checkout-flow.md', 'name: checkout-flow\ndescription: how the checkout pays\ntags: [payments]', '## Flow\ncheckout flow payment provider webhook retries\n## Edge\nrefunds and partial captures');
  md('knowledge/checkout-copy.md', 'name: checkout-copy\ndescription: checkout words', '## Copy\ncheckout page copy and button text, Türkçe: ödeme sayfası');
  md('knowledge/billing-ledger.md', 'name: billing-ledger\ndescription: billing', '## Ledger\nbilling ledger payment reconciliation');
  md('knowledge/patterns/checkout-rule.md', 'name: checkout-rule\ndescription: a pattern', 'checkout flow payment rule');
  md('state/fix-webhook-retries.md', 'id: task_W1\nname: Fix webhook retries\ndescription: retries double charge\nstatus: in_progress\npriority: high', '## Why\npayment webhook retries charge twice at checkout');
  md('agents/funnel.md', 'name: funnel\ndescription: Funnel agent, owns checkout conversion and payment funnels', 'You own the checkout funnel and payment conversion.');
  server = createServer((req, res) => { void handleRecallPromptPost(req, res, {}, root); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as { port: number }).port;
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const ask = (search: string, prev: string | null, o: { teamQuery?: string; root?: string; tier?: 'local' } = {}) =>
  shortlistViaDashboard({ search, prev, root: o.root ?? root, tier: o.tier ?? 'local', now: NOW, teamQuery: o.teamQuery ?? null }, { port, home });

describe('the server shortlist equals the hook-built one', () => {
  const turns: Array<[string, string | null]> = [
    ['checkout payment webhook retries', null],
    ['why does the checkout charge twice', 'we looked at the billing ledger yesterday'],
    ['ödeme sayfası butonu', null],
    ['nothing matches zzqx', null],
  ];

  for (const [search, prev] of turns) {
    it(`same keys, strong, channel and passages: ${search.slice(0, 24)}`, async () => {
      const local = await judgeShortlist(search, prev, buildCorpusCached(root), root, { tier: 'local', now: NOW });
      const remote = await ask(search, prev);
      expect(remote).not.toBeNull();
      if (!search.includes('zzqx')) expect(local.keys.length).toBeGreaterThan(0);
      expect(wire(remote!.shortlist)).toBe(wire(local));
    });
  }

  it('the judge reads the same prompt either way, and the same hits come back', async () => {
    const prompts: string[] = [];
    const run: typeof runJudge = async (p: string): Promise<JudgeCall> => { prompts.push(p); return { outcome: 'answered', text: 'c0: needed\n{"c0": 2}', usd: 0, ms: 1 }; };
    const q = 'why does the checkout charge twice';
    const prev = 'we looked at the billing ledger yesterday';
    const a = await judgedRecall(q, prev, buildCorpusCached(root), root, { tier: 'local', now: NOW, home, judge: { run } });
    const remote = await ask(q, prev);
    const b = await judgedRecall(q, prev, [], root, { tier: 'local', now: NOW, home, judge: { run }, shortlist: remote!.shortlist });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe(prompts[0]);
    expect(b.hits.map((h) => [h.key, h.level, h.doc.relPath, h.doc.bodyChars])).toEqual(a.hits.map((h) => [h.key, h.level, h.doc.relPath, h.doc.bodyChars]));
  });

  it('the AI Team hits match the in-process match', async () => {
    const teamQuery = 'checkout funnel conversion';
    const remote = await ask('checkout funnel conversion', null, { teamQuery });
    expect(remote?.teamHits).toEqual(teamHitsOf(teamQuery, buildCorpusCached(root), NOW));
    expect(remote?.teamHits?.some((h) => h.type === 'agent' && h.slug === 'funnel')).toBe(true);
  });

  it('judgedPromptRecall gives the same result through the server and on its own', async () => {
    // Never a real judge call: the judge binary does not exist, so both paths fail the judge the same way.
    vi.stubEnv('DREAMCONTEXT_RECALL_JUDGE_BIN', join(dir, 'no-such-judge'));
    const env = { ...process.env };
    const via = await judgedPromptRecall('checkout payment webhook retries', null, root, 'bm25', 'claude', { env, home, now: NOW, viaDashboard: (r, o) => shortlistViaDashboard(r, { ...o, port }) });
    const own = await judgedPromptRecall('checkout payment webhook retries', null, root, 'bm25', 'claude', { env, home, now: NOW, viaDashboard: null });
    expect(via.label).toBe(own.label);
    expect(via.result.channel).toBe(own.result.channel);
    expect(via.result.shown).toEqual(own.result.shown);
    expect(via.result.outcome).toBe(own.result.outcome);
  });

  it('a shortlist from a server older than the e5 field is still used, and the label says the server is out of date', async () => {
    vi.stubEnv('DREAMCONTEXT_RECALL_JUDGE_BIN', join(dir, 'no-such-judge'));
    const env = { ...process.env };
    const own = await judgeShortlist('checkout payment webhook retries', null, buildCorpusCached(root), root, { now: NOW, turn: true });
    const { e5: _gone, ...old } = own;
    let asked = 0;
    const r = await judgedPromptRecall('checkout payment webhook retries', null, root, 'bm25', 'claude', {
      env, home, now: NOW, viaDashboard: async () => { asked++; return { shortlist: old as Shortlist }; },
    });
    expect(asked).toBe(1);
    expect(r.label).toMatch(/ · server out of date$/);
    expect(r.result.e5).toBeUndefined();
    const fresh = await judgedPromptRecall('checkout payment webhook retries', null, root, 'bm25', 'claude', {
      env, home, now: NOW, viaDashboard: async () => ({ shortlist: { ...own, e5: 'broken' } }),
    });
    expect(fresh.label).toMatch(/keyword search · e5 broken$/);
  });
});

describe('every refusal sends the hook down its own path', () => {
  function call(remoteAddress: string, host: string, body: unknown): Promise<number> {
    const socket = new Socket();
    Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
    const req = Object.assign(new Readable({ read() {} }), { socket, headers: { 'content-type': 'application/json', host }, method: 'POST', url: '/api/recall/prompt' }) as unknown as IncomingMessage;
    (req as unknown as { push: (c: string | null) => void }).push(JSON.stringify(body));
    (req as unknown as { push: (c: string | null) => void }).push(null);
    return new Promise((resolve) => {
      let status = 0;
      const res = { statusCode: 0, setHeader() {}, getHeader() { return undefined; }, writeHead(s: number) { status = s; return res; }, end() { resolve(status || res.statusCode); } };
      void handleRecallPromptPost(req, res as never, {}, root);
    });
  }
  const good = () => ({ kind: 'shortlist', search: 'checkout', prev: null, root, tier: 'local', now: NOW.toISOString() });

  it('gates in order: not this machine 403, a foreign Host 403, a bad body 400, another vault 409, an unknown tier 409', async () => {
    expect(await call('192.168.1.20', '127.0.0.1', good())).toBe(403);
    expect(await call('127.0.0.1', 'evil.example:80', good())).toBe(403);
    expect(await call('127.0.0.1', '127.0.0.1', { ...good(), search: '' })).toBe(400);
    expect(await call('127.0.0.1', '127.0.0.1', { ...good(), now: 'not a date' })).toBe(400);
    expect(await call('127.0.0.1', '127.0.0.1', { ...good(), search: 'x'.repeat(SHORTLIST_MAX_CHARS + 1) })).toBe(400);
    // The foreign Host is refused before the body is even looked at.
    expect(await call('127.0.0.1', 'evil.example', { ...good(), search: '' })).toBe(403);
    const other = mkdtempSync(join(tmpdir(), 'dc-other-'));
    try {
      expect(await call('127.0.0.1', '127.0.0.1', { ...good(), root: other })).toBe(409);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
    expect(await call('127.0.0.1', '127.0.0.1', { ...good(), tier: 'warp' })).toBe(409);
    expect(await call('127.0.0.1', '127.0.0.1', good())).toBe(200);
  });

  it('another vault through the client: null (the hook builds its own list)', async () => {
    const other = mkdtempSync(join(tmpdir(), 'dc-other-'));
    try {
      expect(await ask('checkout', null, { root: other })).toBeNull();
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('an older server (400 on kind shortlist), a wrong kind or tier, garbage, a timeout: null', async () => {
    const answers: Array<{ status: number; json?: unknown; delayMs?: number }> = [
      { status: 400, json: { error: 'bad_request' } },
      { status: 200, json: { kind: 'query', tier: 'local', shortlist: {} } },
      { status: 200, json: { kind: 'shortlist', tier: 'cloud', shortlist: { keys: [], strong: [], channel: 'none', docs: [] } } },
      { status: 200, json: { kind: 'shortlist', tier: 'local', shortlist: { keys: 'x' } } },
      { status: 200, json: { kind: 'shortlist', tier: 'local', shortlist: { keys: [], strong: [], channel: 'none', docs: [] } }, delayMs: 600 },
    ];
    for (const a of answers) {
      const fake = createServer((req, res) => {
        req.resume();
        req.on('end', () => setTimeout(() => { res.writeHead(a.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.json ?? {})); }, a.delayMs ?? 0));
      });
      await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
      try {
        const p = (fake.address() as { port: number }).port;
        expect(await shortlistViaDashboard({ search: 'checkout', prev: null, root, tier: 'local', now: NOW }, { port: p, home, timeoutMs: 300 })).toBeNull();
      } finally {
        fake.close();
      }
    }
  });
});
