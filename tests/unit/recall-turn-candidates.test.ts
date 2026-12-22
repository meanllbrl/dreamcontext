/**
 * The turn's candidate list (hafiza-gurultu): a rule record is never a turn candidate (the rule blocks carry
 * every rule); an agent's own search still finds it.
 * Fixture vault: fictional.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildCorpusCached } from '../../src/lib/recall-corpus-cache.js';
import { docKey, type CorpusDoc } from '../../src/lib/recall.js';
import { isRuleRecord, judgeShortlist } from '../../src/lib/recall-judged.js';

vi.mock('../../src/lib/embeddings/embedder.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/embeddings/embedder.js')>()),
  embeddingsAvailable: vi.fn(async () => false),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

let dir: string;
let root: string;
const NOW = new Date('2026-12-14T10:00:00Z');

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-turn-cands-')));
  root = join(dir, 'proj', '_dream_context');
  for (const d of ['knowledge', 'state']) mkdirSync(join(root, d), { recursive: true });
  const md = (rel: string, fm: string, body: string) => writeFileSync(join(root, rel), `---\n${fm}\n---\n${body}\n`);
  md('knowledge/checkout-flow.md', 'name: checkout-flow\ndescription: how the checkout pays', '## Flow\ncheckout flow payment provider webhook retries');
  md('state/fix-webhook-retries.md', 'id: task_W1\nname: Fix webhook retries\ndescription: retries double charge\nstatus: in_progress', '## Why\npayment webhook retries charge twice at checkout');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The corpus plus one rule record built the way the memory layer builds it (`rule#<id>`), on the same words. */
function corpusWithRule(): { corpus: CorpusDoc[]; rule: CorpusDoc } {
  const corpus = buildCorpusCached(root);
  const base = corpus.find((d) => d.relPath === 'knowledge/checkout-flow.md')!;
  const rule: CorpusDoc = { ...base, slug: 'rule#abcde12345', relPath: 'core/RULES.json', title: 'Checkout webhook retries rule' };
  return { corpus: [...corpus, rule], rule };
}

describe('a rule record on the turn list', () => {
  it('is recognised by its record slug only', () => {
    const { corpus, rule } = corpusWithRule();
    expect(isRuleRecord(rule)).toBe(true);
    expect(corpus.filter(isRuleRecord)).toEqual([rule]);
  });

  it('never reaches the judge of a turn; an agent search still finds it', async () => {
    const { corpus, rule } = corpusWithRule();
    const turn = await judgeShortlist('checkout payment webhook retries', null, corpus, root, { now: NOW });
    expect(turn.keys.length).toBeGreaterThan(0);
    expect(turn.keys).not.toContain(docKey(rule));
    expect(turn.strong).not.toContain(docKey(rule));
    const search = await judgeShortlist('checkout payment webhook retries', null, corpus, root, { now: NOW, withPatterns: true });
    expect(search.keys).toContain(docKey(rule));
  });
});
