/**
 * The judge is silent or late (plan hafiza-en-iyi, step I2): a file the turn matches strongly on its
 * words prints anyway, one line each, under a header that says nothing judged it. A weak match, a file
 * this context already holds and the brain's bookkeeping never print. The fixtures name a fictional shop.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCorpus, docKey } from '../../src/lib/recall.js';
import { heldOrPrinted, renderUnjudgedBlock, UNJUDGED_OUTCOMES, unjudgedStrongHits } from '../../src/cli/commands/hook.js';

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
  dir = mkdtempSync(join(tmpdir(), 'dc-unjudged-'));
  root = join(dir, 'proj', '_dream_context');
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'refund-policy.md'), '---\nname: refund-policy\ndescription: refund window for unopened items and return shipping for damaged parcels\ntags: [refund, returns]\n---\n## Refund window\nUnopened items can be refunded within 30 days. Return shipping for damaged parcels is paid by the shop.\n');
  writeFileSync(join(root, 'knowledge', 'gift-wrap.md'), '---\nname: gift-wrap\ndescription: holiday gift wrap paper and ribbons\ntags: [gift]\n---\n## Paper\nRecycled kraft for holiday orders.\n');
  writeFileSync(join(root, 'core', 'CHANGELOG.json'), JSON.stringify([{ date: '2026-01-10', type: 'fix', scope: 'refund', description: 'refund window for unopened items and return shipping for damaged parcels' }]));
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const TURN = 'the refund window for unopened items and who pays return shipping for damaged parcels';

describe('a strong keyword match prints when the judge delivered nothing', () => {
  it('the strong file prints, the unrelated one and the bookkeeping never', () => {
    const hits = unjudgedStrongHits(TURN, buildCorpus(root), new Set());
    const paths = hits.map((h) => h.doc.relPath);
    expect(paths).toContain('knowledge/refund-policy.md');
    expect(paths).not.toContain('knowledge/gift-wrap.md');
    expect(paths.some((p) => p.includes('CHANGELOG'))).toBe(false);
  });

  it('a file this context already holds does not print again', () => {
    const corpus = buildCorpus(root);
    const held = corpus.find((d) => d.relPath === 'knowledge/refund-policy.md')!;
    expect(unjudgedStrongHits(TURN, corpus, new Set([docKey(held)])).map((h) => h.doc.relPath)).not.toContain('knowledge/refund-policy.md');
  });

  it('a file already printed unjudged this session does not print unjudged again', () => {
    const corpus = buildCorpus(root);
    const refund = docKey(corpus.find((d) => d.relPath === 'knowledge/refund-policy.md')!);
    const held = heldOrPrinted({ inContext: new Set(), passedOver: new Set(), unjudged: new Set([refund]) });
    expect(unjudgedStrongHits(TURN, corpus, held).map((h) => h.doc.relPath)).not.toContain('knowledge/refund-policy.md');
  });

  it('a weak match (one common word) prints nothing', () => {
    expect(unjudgedStrongHits('which paper do we stock this week for the shop', buildCorpus(root), new Set())).toEqual([]);
  });

  it('the block says it was not judged, one line per file', () => {
    const hits = unjudgedStrongHits(TURN, buildCorpus(root), new Set());
    const lines = renderUnjudgedBlock(hits);
    expect(lines[1]).toBe('— Memory recall (not judged · keyword match only, open one only if it fits this turn, top 1) —');
    // The one header shape every reader of the block parses (the exam's parse-delivery among them).
    expect(lines[1]).toMatch(/^— Memory recall \((.+), top (\d+)\) —$/);
    expect(lines.slice(2)).toEqual([expect.stringMatching(/^ {2}\[knowledge\] knowledge\/refund-policy\.md {2}\(/)]);
  });

  it('only a judge that decided nothing hands over: never picked, nothing_new or no_candidates', () => {
    // A judge that saw the files and chose none decided: printing them as "not judged" would be false.
    // A late judge (past its budget, still running) has decided nothing yet either: the local result prints now.
    expect([...UNJUDGED_OUTCOMES].sort()).toEqual(['judge_failed', 'judge_late', 'judge_no_time', 'judge_timeout', 'judge_unusable']);
  });

  it('a pattern and a file an earlier judge passed over never print, as with the judge own candidates', () => {
    mkdirSync(join(root, 'knowledge', 'patterns'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'patterns', 'refund-shipping.md'), '---\nname: refund-shipping\ndescription: refund window for unopened items and return shipping for damaged parcels\ntype: pattern\n---\n## Rule\nRefund window for unopened items; return shipping for damaged parcels.\n');
    const corpus = buildCorpus(root);
    const all = unjudgedStrongHits(TURN, corpus, new Set()).map((h) => h.doc.relPath);
    expect(all).toContain('knowledge/refund-policy.md');
    expect(all).not.toContain('knowledge/patterns/refund-shipping.md');
    const refund = corpus.find((d) => d.relPath === 'knowledge/refund-policy.md')!;
    expect(unjudgedStrongHits(TURN, corpus, new Set(), new Set([docKey(refund)])).map((h) => h.doc.relPath)).not.toContain('knowledge/refund-policy.md');
  });
});
