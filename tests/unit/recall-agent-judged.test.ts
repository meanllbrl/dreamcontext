import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCorpus } from '../../src/lib/recall.js';
import { SEARCH_PROMPT, searchPrompt, pickPrompt, type JudgeCall, type JudgeCandidate, type runJudge } from '../../src/lib/recall-judge.js';
import { agentJudgedRecall } from '../../src/lib/recall-agent-judged.js';

// No model and no local e5 in the suite: the dense channel is off, the candidates are BM25's.
vi.mock('../../src/lib/embeddings/embedder.js', () => ({
  EMBED_MODEL: 'test-model',
  EMBED_DIMS: 4,
  embeddingsAvailable: vi.fn(async () => false),
  embedPassages: vi.fn(),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

let dir: string;
let root: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-agent-judged-'));
  root = join(dir, 'proj', '_dream_context');
  mkdirSync(join(root, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'features'), { recursive: true });
  const doc = (rel: string, body: string) => writeFileSync(join(root, rel), `---\nname: ${rel}\ndescription: about ${rel}\ntags: []\n---\n## Part\n${body}\n`);
  doc('knowledge/checkout-flow.md', 'checkout flow payment provider webhook retries');
  doc('knowledge/checkout-copy.md', 'checkout page copy and button text');
  doc('knowledge/features/checkout.md', 'checkout feature payment webhook');
  doc('knowledge/patterns/checkout-rule.md', 'checkout flow payment webhook rule');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function judge(answer: (prompt: string, cands: string[]) => string, seen: string[] = []): typeof runJudge {
  return async (prompt: string): Promise<JudgeCall> => {
    seen.push(prompt);
    const cands = [...prompt.matchAll(/<candidate id="(c\d+)">\npath: (\S+)/g)].map((m) => `${m[1]}=${m[2]}`);
    return { outcome: 'answered', text: answer(prompt, cands), usd: 0.004, ms: 5 };
  };
}
const idOf = (cands: string[], path: string): string => cands.find((c) => c.endsWith(`=${path}`))!.split('=')[0]!;

describe('the search prompt', () => {
  it('reads the query as a search, never as an owner turn, with each candidate block unchanged', () => {
    const c: JudgeCandidate = { key: 'knowledge/a', relPath: 'knowledge/a.md', title: 'A', description: 'd', section: { heading: 'H', text: 'body' } };
    const p = searchPrompt('webhook retries', [c], () => ['when retries change']);
    expect(p.startsWith(SEARCH_PROMPT)).toBe(true);
    expect(p).toContain('<search>\nwebhook retries\n</search>');
    expect(p).not.toContain('<turn>');
    // The candidate block is the turn prompt's, byte for byte.
    const block = /<candidate id=[\s\S]*<\/candidate>/.exec(p)![0];
    expect(pickPrompt({ text: 'x' }, [c], () => ['when retries change'])).toContain(block);
  });
});

describe('agentJudgedRecall', () => {
  it('returns must and helps picks with their reason and passage, and the 0.5 picks as related; patterns are candidates', async () => {
    const seen: string[] = [];
    const r = await agentJudgedRecall(root, 'checkout webhook payment', {
      tier: 'local', corpus: buildCorpus(root),
      judge: { run: judge((_p, cands) => {
        const rule = idOf(cands, 'knowledge/patterns/checkout-rule.md');
        const flow = idOf(cands, 'knowledge/checkout-flow.md');
        const copy = idOf(cands, 'knowledge/checkout-copy.md');
        return `${rule}: the rule it asks for\n${flow}: the flow\n{"${rule}": 2, "${flow}": 1, "${copy}": 0.5}`;
      }, seen) },
    });
    expect(seen[0]).toContain('<search>');
    expect(r.outcome).toBe('picked');
    expect(r.picks.map((h) => [h.doc.relPath, h.level])).toEqual([['knowledge/patterns/checkout-rule.md', 2], ['knowledge/checkout-flow.md', 1]]);
    expect(r.picks[0]!.reason).toBe('the rule it asks for');
    expect(r.picks[1]!.section.text).toContain('webhook retries');
    expect(r.related.map((h) => h.doc.relPath)).toEqual(['knowledge/checkout-copy.md']);
    expect(r.usd).toBeCloseTo(0.004);
  });

  it('keeps --types and --level: a file outside them is never a candidate', async () => {
    const seen: string[] = [];
    await agentJudgedRecall(root, 'checkout webhook payment', {
      tier: 'local', corpus: buildCorpus(root), types: ['feature'], judge: { run: judge(() => '{}', seen) },
    });
    expect(seen[0]).toContain('path: knowledge/features/checkout.md');
    expect(seen[0]).not.toContain('path: knowledge/checkout-flow.md');
    expect(seen[0]).not.toContain('path: knowledge/patterns/checkout-rule.md');
  });

  it('a failed judge comes back as its outcome with no picks (the CLI then prints the ranked list)', async () => {
    const r = await agentJudgedRecall(root, 'checkout webhook payment', {
      tier: 'local', corpus: buildCorpus(root),
      judge: { run: async () => ({ outcome: 'failed', text: '', usd: 0, ms: 1, cause: 'signed out' }) },
    });
    expect(r).toMatchObject({ outcome: 'judge_failed', picks: [], related: [], cause: 'signed out' });
  });

  it('no candidate at all is reported, and no judge runs', async () => {
    const seen: string[] = [];
    const r = await agentJudgedRecall(root, 'zzzqqq', { tier: 'local', corpus: buildCorpus(root), judge: { run: judge(() => '{}', seen) } });
    expect(r.outcome).toBe('no_candidates');
    expect(seen).toHaveLength(0);
  });
});
