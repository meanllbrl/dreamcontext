import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bm25Search, buildCorpus, buildFields, docKey, sectionTermCounts, tokenize } from '../../src/lib/recall.js';
import { buildCorpusCached, resetCorpusCacheMemo } from '../../src/lib/recall-corpus-cache.js';
import { SECTION_DOC_MIN_TOKENS, blockDate, headingPathAt, headingSpans, pickShownSection, sectionBody } from '../../src/lib/recall-sections.js';
import { judgeShortlist, judgedRecall, passageOf } from '../../src/lib/recall-judged.js';

vi.mock('../../src/lib/embeddings/embedder.js', () => ({
  EMBED_MODEL: 'test-model',
  EMBED_DIMS: 4,
  embeddingsAvailable: vi.fn(async () => false),
  embedPassages: vi.fn(),
  embedQuery: vi.fn(async () => null),
  isEmbedModelDownloaded: vi.fn(() => false),
}));

/** Filler prose with no query words: `n` sentences. */
const filler = (n: number, seed: string): string => Array.from({ length: n }, (_, i) => `${seed} paragraph ${i} covers routine notes about meetings agendas reviews summaries`).join('\n');

/** A long task card: many unrelated sections and ONE that answers the query. */
function longCard(): string {
  const parts: string[] = [];
  for (let i = 0; i < 12; i++) parts.push(`## Wave ${i}\n${filler(8, `wave${i}`)}`);
  parts.splice(7, 0, '## Voice model decision\nThe speech voice moved from the Texas Pitch model to Fish with a fallback; the owner asked for a more natural first voice.');
  return parts.join('\n\n');
}

describe('section split', () => {
  it('splits on headings but never inside a code fence', () => {
    const body = '# A\ntext\n```\n# not a heading\n```\n## B\nmore';
    const spans = headingSpans(body);
    expect(spans.map(([s, e]) => body.slice(s, e).split('\n')[0])).toEqual(['# A', '## B']);
  });

  it('a short body is one unit: no spans, the same tokens as a whole-body tokenize', () => {
    const body = '## One\nshort words here\n## Two\nmore short words';
    const r = sectionBody(body, tokenize);
    expect(r.spans).toEqual([]);
    expect(r.tokens).toEqual(tokenize(body));
  });

  it('a long body gets spans whose tokens line up with the doc tokens', () => {
    const body = longCard();
    const f = buildFields({ slug: 'card', title: 'Phone app card', description: 'desc', tags: ['tagword'], body });
    expect(f.tokens.length).toBeGreaterThan(SECTION_DOC_MIN_TOKENS);
    expect(f.sections.length % 4).toBe(0);
    expect(f.sections.length / 4).toBeGreaterThan(2);
    for (let i = 0; i < f.sections.length; i += 4) {
      const [ts, te, cs, ce] = f.sections.slice(i, i + 4);
      expect(f.tokens.slice(ts, te)).toEqual(tokenize(body.slice(cs, ce)));
    }
    // The prefix (title, description, tags) is outside every section.
    expect(f.sections[0]).toBe(tokenize('Phone app card').length + tokenize('desc').length + tokenize('tagword').length);
  });

  it('names the heading path of a block', () => {
    const body = '# Top\n## Mid\n### Leaf\ntext';
    expect(headingPathAt(body, body.indexOf('### Leaf'))).toBe('Top > Mid > Leaf');
  });
});

describe('section-level ranking', () => {
  let dir: string;
  let root: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dc-sections-'));
    root = join(dir, 'proj', '_dream_context');
    mkdirSync(join(root, 'state'), { recursive: true });
    markMemoryV2(root);
    mkdirSync(join(root, 'knowledge'), { recursive: true });
    writeFileSync(join(root, 'state', 'phone-card.md'), `---\nname: phone-card\ndescription: phone app work\nstatus: in_progress\n---\n${longCard()}\n`);
    // Short files that only mention the words in passing.
    for (let i = 0; i < 6; i++) writeFileSync(join(root, 'knowledge', `note-${i}.md`), `---\nname: note-${i}\ndescription: note\n---\n## Note\nA model was mentioned once; voice settings ${i}.\n`);
    resetCorpusCacheMemo();
  });
  afterEach(() => { resetCorpusCacheMemo(); rmSync(dir, { recursive: true, force: true }); });

  it('ranks a long file by its answering block, and the snippet comes from that block', () => {
    const corpus = buildCorpus(root);
    const hits = bm25Search('Texas Pitch voice model Fish', corpus, 10);
    expect(hits[0].doc.slug).toBe('phone-card');
    expect(hits[0].section).toBeDefined();
    expect(hits[0].snippet).toContain('§ Voice model decision');
    expect(hits[0].snippet).toContain('Fish');
  });

  it('`.score` (the hook gates) stays the whole file\'s raw BM25', () => {
    const corpus = buildCorpus(root);
    const card = corpus.find((d) => d.slug === 'phone-card')!;
    const withSections = bm25Search('Texas Pitch voice model Fish', corpus, 10).find((h) => h.doc === card)!;
    const { sections: _s, ...plain } = card;
    const without = bm25Search('Texas Pitch voice model Fish', corpus.map((d) => (d === card ? (plain as typeof card) : d)), 10).find((h) => h.doc.slug === 'phone-card')!;
    expect(withSections.score).toBeCloseTo(without.score, 10);
    expect(withSections.rankScore).toBeGreaterThan(without.rankScore);
  });

  it('a cache-revived doc counts section terms from its token ids exactly as a fresh one', () => {
    const fresh = buildCorpus(root).find((d) => d.slug === 'phone-card')!;
    buildCorpusCached(root); // writes the cache
    resetCorpusCacheMemo();
    const revived = buildCorpusCached(root).find((d) => d.slug === 'phone-card')!;
    expect(typeof revived.tokenIds).toBe('function');
    const terms = tokenize('Texas Pitch voice model Fish meetings');
    expect(Array.from(sectionTermCounts(revived, terms)!)).toEqual(Array.from(sectionTermCounts(fresh, terms)!));
    const a = bm25Search('Texas Pitch voice model Fish', buildCorpusCached(root), 5).map((h) => [docKey(h.doc), h.rankScore.toFixed(6), h.section]);
    const b = bm25Search('Texas Pitch voice model Fish', buildCorpus(root), 5).map((h) => [docKey(h.doc), h.rankScore.toFixed(6), h.section]);
    expect(a).toEqual(b);
  });

  it('the judge reads the ranked block as the passage', async () => {
    const corpus = buildCorpus(root);
    const sl = await judgeShortlist('Texas Pitch voice model Fish', null, corpus, root, { turn: true });
    const card = new Map(sl.docs).get('task/phone-card')!;
    expect(card.section.heading).toBe('Voice model decision');
    expect(card.section.text).toContain('Fish');
    // Without a ranked block the old rule still answers.
    expect(passageOf(corpus.find((d) => d.slug === 'phone-card')!, 'Fish', null).text.length).toBeGreaterThan(0);
  });

  it('skips the judge on a turn no keyword hit answers, and only on a turn', async () => {
    const corpus = buildCorpus(root);
    // One common word: candidates exist, none passes the gate (a short turn must match two terms).
    const weak = await judgeShortlist('meetings', null, corpus, root, { turn: true });
    expect(weak.keys.length).toBeGreaterThan(0);
    expect(weak.weak).toBe(true);
    const run = vi.fn();
    const r = await judgedRecall('meetings', null, corpus, root, { turn: true, shortlist: weak, judge: { run } as never });
    expect(r.outcome).toBe('no_candidates');
    expect(r.cause).toBe('weak_turn');
    expect(run).not.toHaveBeenCalled();
    const strong = await judgeShortlist('Texas Pitch voice model Fish', null, corpus, root, { turn: true });
    expect(strong.weak).toBeUndefined();
    // An agent's own search never skips.
    const search = await judgeShortlist('meetings', null, corpus, root, {});
    expect(search.weak).toBeUndefined();
  });
});

describe('the shown block is the newest that still matches (a superseded value is not shown over the current one)', () => {
  it('blockDate reads the heading date, else a dated bullet near the top, else null', () => {
    const body = '### 2026-12-16 - Handoff\nmerged into dev\n\n- **[2026-12-14]** plan open\n\n## Why\nno date here';
    expect(blockDate(body, 0, 40)).toBe('2026-12-16');
    const b = body.indexOf('- **[');
    expect(blockDate(body, b, b + 30)).toBe('2026-12-14');
    expect(blockDate(body, body.indexOf('## Why'), body.length)).toBeNull();
  });

  it('pickShownSection keeps the best block unless a newer dated block scores at least half of it', () => {
    const dates = ['2026-11-01', '2026-12-10', '2026-12-01', null];
    expect(pickShownSection([10, 6, 8, 0], (i) => dates[i])).toBe(1); // newer and 60% of best
    expect(pickShownSection([10, 4, 0, 0], (i) => dates[i])).toBe(0); // newer but only 40%
    expect(pickShownSection([10, 9, 0, 0], (i) => [null, '2026-12-10'][i] ?? null)).toBe(0); // undated best stays
    expect(pickShownSection([0, 0, 0], () => '2026-12-01')).toBe(-1);
  });

  it('a task whose old entry matches best shows its newer entry, and the file keeps its rank', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-newer-'));
    try {
      const root = join(dir, 'proj', '_dream_context');
      mkdirSync(join(root, 'state'), { recursive: true });
      markMemoryV2(root);
      const newer = `### 2026-12-10 - Session Update\nThe migration PR was merged into dev after review; the migration plan is done.\n${filler(30, 'newer')}`;
      const older = `### 2026-11-20 - Session Update\nMigration plan: the migration PR is open, the migration is not merged, migration waits for review of the migration plan.\n${filler(30, 'older')}`;
      writeFileSync(join(root, 'state', 'auto-migration.md'), `---\nname: auto-migration\ndescription: work\nstatus: in_progress\n---\n## Why\n${filler(25, 'why')}\n\n## Changelog\n\n${newer}\n\n${older}\n`);
      const hit = bm25Search('migration plan PR merged', buildCorpus(root), 5).find((h) => h.doc.slug === 'auto-migration')!;
      expect(hit.section).toBeDefined();
      expect(hit.doc.body.slice(hit.section![0], hit.section![1])).toContain('2026-12-10');
      expect(hit.snippet).toContain('2026-12-10');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('the judge sees when each passage was written and keeps the newer value', () => {
  it('writtenAtOf takes the block date, else the file date; the wire keeps a valid day only', async () => {
    const { writtenAtOf, shortlistFromWire } = await import('../../src/lib/recall-judged.js');
    const body = '## Why\nwhy text\n\n### 2026-11-20 - Session Update\nPR open, not merged\n';
    const doc = { body, updatedAt: '2026-12-16T10:00:00Z' } as any;
    const at = body.indexOf('### 2026');
    expect(writtenAtOf(doc, [at, body.length])).toBe('2026-11-20');
    expect(writtenAtOf(doc, [0, at])).toBe('2026-12-16');
    expect(writtenAtOf({ body, updatedAt: undefined } as any, null)).toBeUndefined();
    const wire = (writtenAt: unknown) => shortlistFromWire({ keys: ['task/a'], strong: [], channel: 'none', docs: [['task/a', {
      type: 'task', path: '/x', relPath: 'state/a.md', slug: 'a', title: 'A', description: '', tags: [], bodyChars: 1,
      section: { heading: '', text: 't' }, writtenAt }]] });
    expect(wire('2026-11-20')!.docs[0][1].writtenAt).toBe('2026-11-20');
    expect(wire('soon')!.docs[0][1].writtenAt).toBeUndefined();
  });

  it('the shipped turn prompt carries the newer-wins line and a candidate prints its written day', async () => {
    const { PICK_PROMPT_SHIPPED, NEWER_WINS_LINE, pickPrompt } = await import('../../src/lib/recall-judge.js');
    expect(PICK_PROMPT_SHIPPED).toContain(NEWER_WINS_LINE);
    expect(PICK_PROMPT_SHIPPED.indexOf(NEWER_WINS_LINE)).toBeLessThan(PICK_PROMPT_SHIPPED.indexOf('First write one short line'));
    const p = pickPrompt({ text: 'is the PR merged?' }, [
      { key: 'task/a', relPath: 'state/a.md', title: 'A', description: '', section: { heading: 'Changelog', text: 'PR open' }, writtenAt: '2026-11-20' },
      { key: 'feature/b', relPath: 'knowledge/features/b.md', title: 'B', description: '', section: { heading: '', text: 'merged' } },
    ], () => null);
    expect(p).toContain('written: 2026-11-20\n');
    expect(p.match(/written: /g)!.length).toBe(1);
  });
});
