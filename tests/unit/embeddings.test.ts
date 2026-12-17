import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chunkDoc } from '../../src/lib/embeddings/chunker.js';
import {
  refreshEmbeddings, embeddingCacheExists, embeddingCacheUsable, embeddingCacheChunkCount,
  embeddingCacheCoversType, TYPE_COVERAGE_MIN,
} from '../../src/lib/embeddings/store.js';
import { buildFields, type CorpusDoc } from '../../src/lib/recall.js';
import { rewriteE5 } from './_shard-fixture.js';

// The embedder is mocked module-wide: unit tests must never load the ONNX
// model. Individual tests steer behaviour via these fns.
vi.mock('../../src/lib/embeddings/embedder.js', () => ({
  EMBED_MODEL: 'test-model',
  EMBED_DIMS: 4,
  embeddingsAvailable: vi.fn(async () => true),
  embedPassages: vi.fn(),
  embedQuery: vi.fn(),
}));

/** Deterministic fake embedding: 4 dims derived from text length + first chars. */
function fakeVec(text: string): Float32Array {
  const v = new Float32Array([
    1,
    (text.length % 97) / 97,
    (text.charCodeAt(0) % 31) / 31,
    (text.charCodeAt(text.length - 1) % 13) / 13,
  ]);
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm);
  return v.map((x) => x / norm) as Float32Array;
}

const fakeEmbed = async (texts: string[]): Promise<Float32Array[]> => texts.map(fakeVec);

function makeDoc(overrides: Partial<CorpusDoc> & { slug: string; path: string }): CorpusDoc {
  const title = overrides.title ?? overrides.slug;
  const body = overrides.body ?? '';
  const fields = buildFields({ slug: overrides.slug, title, description: '', tags: [], body });
  return {
    type: 'knowledge',
    relPath: `knowledge/${overrides.slug}.md`,
    title,
    description: '',
    tags: [],
    tokens: fields.tokens,
    tokenSet: new Set(fields.tokens),
    termFreq: fields.termFreq,
    fieldFreq: fields.fieldFreq,
    fieldLen: fields.fieldLen,
    links: fields.links,
    identityTokens: fields.identityTokens,
    ...overrides,
    body,
  } as CorpusDoc;
}

describe('embeddings chunker', () => {
  it('is deterministic: same input yields identical hashes', () => {
    const body = '# One\n\n' + 'alpha beta gamma '.repeat(60) + '\n\n## Two\n\n' + 'delta '.repeat(150);
    const a = chunkDoc('Doc', body);
    const b = chunkDoc('Doc', body);
    expect(a.map((c) => c.hash)).toEqual(b.map((c) => c.hash));
    expect(a.length).toBeGreaterThan(0);
  });

  it('splits on heading boundaries and prepends the title to every chunk', () => {
    const sectionA = 'alpha '.repeat(120);
    const sectionB = 'beta '.repeat(120);
    const chunks = chunkDoc('My Title', `# A\n\n${sectionA}\n\n# B\n\n${sectionB}`);
    expect(chunks.length).toBe(2);
    for (const c of chunks) expect(c.text.startsWith('My Title\n')).toBe(true);
    expect(chunks[0].text).toContain('alpha');
    expect(chunks[1].text).toContain('beta');
  });

  it('never emits a whole-doc chunk for long multi-section bodies', () => {
    const body = Array.from({ length: 6 }, (_, i) => `## S${i}\n\n${'word '.repeat(300)}`).join('\n\n');
    const chunks = chunkDoc('Doc', body);
    expect(chunks.length).toBeGreaterThanOrEqual(6);
    for (const c of chunks) {
      const words = c.text.split(/\s+/).length;
      expect(words).toBeLessThanOrEqual(420); // MAX_WORDS + title slack
    }
  });

  it('merges runt sections instead of emitting tiny chunks', () => {
    const body = '## A\n\nshort one\n\n## B\n\nshort two\n\n## C\n\nshort three';
    const chunks = chunkDoc('Doc', body);
    expect(chunks.length).toBe(1);
  });

  it('falls back to a title chunk for an empty body', () => {
    const chunks = chunkDoc('Only Title', '', 'a description');
    expect(chunks.length).toBe(1);
    expect(chunks[0].text).toContain('Only Title');
  });
});

describe('embeddings store (incremental refresh)', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dc-embed-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function writeDocFile(slug: string, body: string): string {
    const path = join(root, `${slug}.md`);
    writeFileSync(path, body);
    return path;
  }

  it('embeds everything on first refresh, nothing on the second (mtime pre-filter)', async () => {
    const p1 = writeDocFile('a', 'alpha '.repeat(150));
    const p2 = writeDocFile('b', 'beta '.repeat(150));
    const corpus = [
      makeDoc({ slug: 'a', path: p1, body: 'alpha '.repeat(150) }),
      makeDoc({ slug: 'b', path: p2, body: 'beta '.repeat(150) }),
    ];

    const first = await refreshEmbeddings(root, corpus, fakeEmbed);
    expect(first).not.toBeNull();
    expect(first!.stats.embedded).toBeGreaterThan(0);
    expect(first!.index.chunks.length).toBe(first!.stats.embedded);

    const second = await refreshEmbeddings(root, corpus, fakeEmbed);
    expect(second!.stats.embedded).toBe(0);
    expect(second!.index.chunks.length).toBe(first!.index.chunks.length);
  });

  it('cache readiness: exists vs USABLE (model/version gate) + chunk count', async () => {
    const p1 = writeDocFile('a', 'alpha '.repeat(150));
    const corpus = [makeDoc({ slug: 'a', path: p1, body: 'alpha '.repeat(150) })];

    // Cold vault: no cache → neither exists nor usable, 0 chunks.
    expect(embeddingCacheExists(root)).toBe(false);
    expect(embeddingCacheUsable(root)).toBe(false);
    expect(embeddingCacheChunkCount(root)).toBe(0);

    const first = await refreshEmbeddings(root, corpus, fakeEmbed);
    expect(embeddingCacheExists(root)).toBe(true);
    expect(embeddingCacheUsable(root)).toBe(true);
    expect(embeddingCacheChunkCount(root)).toBe(first!.index.chunks.length);

    // Stale cache from a PRIOR model: the file still exists, but it is NOT usable
    // (a reader must fall back rather than force a full inline re-index).
    rewriteE5(root, () => false, (m) => { (m.meta as { model: string }).model = 'OLD/stale-model'; });
    expect(embeddingCacheExists(root)).toBe(true);   // still on disk
    expect(embeddingCacheUsable(root)).toBe(false);  // but not usable → BM25 fallback
  });

  it('additive refresh (recall) never evicts out-of-scope vectors; prune (default) does', async () => {
    const pA = writeDocFile('a', 'alpha '.repeat(150));
    const pB = writeDocFile('b', 'beta '.repeat(150));
    const docA = makeDoc({ slug: 'a', path: pA, body: 'alpha '.repeat(150) });
    const docB = makeDoc({ slug: 'b', path: pB, body: 'beta '.repeat(150) });
    const full = [docA, docB];

    // Warm the full cache.
    const warm = await refreshEmbeddings(root, full, fakeEmbed);
    const fullChunks = warm!.index.chunks.length;
    expect(warm!.stats.embedded).toBeGreaterThan(0);

    // Recall with a TYPE-SCOPED corpus (only docA) in ADDITIVE mode: docB's vectors
    // must survive, so the next full query re-embeds NOTHING (no inline thrash).
    const scoped = await refreshEmbeddings(root, [docA], fakeEmbed, { additive: true });
    expect(scoped!.stats.embedded).toBe(0);
    expect(scoped!.stats.evicted).toBe(0);
    const afterScoped = await refreshEmbeddings(root, full, fakeEmbed, { additive: true });
    expect(afterScoped!.stats.embedded).toBe(0);            // ← no re-embed: cache intact
    expect(afterScoped!.index.chunks.length).toBe(fullChunks);

    // Contrast — the OLD behavior: a scoped PRUNE refresh evicts docB, so the next
    // full refresh must re-embed it (the exact thrash the additive fix prevents).
    const pruned = await refreshEmbeddings(root, [docA], fakeEmbed); // default = prune
    expect(pruned!.stats.evicted).toBeGreaterThan(0);
    const afterPrune = await refreshEmbeddings(root, full, fakeEmbed, { additive: true });
    expect(afterPrune!.stats.embedded).toBeGreaterThan(0);  // docB had to be re-embedded
  });

  it('re-embeds ONLY the changed doc; deleted docs are evicted', async () => {
    const p1 = writeDocFile('a', 'alpha '.repeat(150));
    const p2 = writeDocFile('b', 'beta '.repeat(150));
    const docA = makeDoc({ slug: 'a', path: p1, body: 'alpha '.repeat(150) });
    const docB = makeDoc({ slug: 'b', path: p2, body: 'beta '.repeat(150) });
    await refreshEmbeddings(root, [docA, docB], fakeEmbed);

    // Change doc a's content (and bump mtime); drop doc b entirely.
    const newBody = 'gamma '.repeat(150);
    writeFileSync(p1, newBody);
    const future = new Date(Date.now() + 5000);
    utimesSync(p1, future, future);
    const docA2 = makeDoc({ slug: 'a', path: p1, body: newBody });

    const res = await refreshEmbeddings(root, [docA2], fakeEmbed);
    expect(res!.stats.embedded).toBeGreaterThan(0); // a's new chunks
    expect(res!.stats.evicted).toBeGreaterThan(0);  // a's old + b's chunks
    expect(res!.index.chunks.every((c) => c.docKey === 'knowledge/a')).toBe(true);
  });

  it('content hash is the cache key: same content at a new mtime embeds nothing', async () => {
    const body = 'alpha '.repeat(150);
    const p1 = writeDocFile('a', body);
    const doc = makeDoc({ slug: 'a', path: p1, body });
    await refreshEmbeddings(root, [doc], fakeEmbed);

    // Touch the file (mtime pre-filter misses) without changing content — the
    // hash check must still find every vector (survives git checkout).
    const future = new Date(Date.now() + 5000);
    utimesSync(p1, future, future);
    const res = await refreshEmbeddings(root, [doc], fakeEmbed);
    expect(res!.stats.embedded).toBe(0);
  });

  it('writes a self-ignoring .gitignore into .embeddings/', async () => {
    const p1 = writeDocFile('a', 'alpha '.repeat(150));
    await refreshEmbeddings(root, [makeDoc({ slug: 'a', path: p1, body: 'alpha '.repeat(150) })], fakeEmbed);
    const ignore = join(root, '.embeddings', '.gitignore');
    expect(existsSync(ignore)).toBe(true);
    expect(readFileSync(ignore, 'utf-8').trim()).toBe('*');
  });

  it('returns null (BM25-only fallback) when the embedder is unavailable', async () => {
    const p1 = writeDocFile('a', 'alpha '.repeat(150));
    const res = await refreshEmbeddings(root, [makeDoc({ slug: 'a', path: p1, body: 'alpha '.repeat(150) })], async () => null);
    expect(res).toBeNull();
  });
});

describe('embeddingCacheCoversType (task-corpus warmth gate)', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dc-cover-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const TASK_BODY = 'task body detail '.repeat(60);

  /** Write `state/<sub>/<slug>.md` and return the matching `task` corpus doc. */
  function taskDoc(slug: string, sub = ''): CorpusDoc {
    const dir = sub ? join(root, 'state', sub) : join(root, 'state');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${slug}.md`);
    writeFileSync(path, TASK_BODY);
    return makeDoc({
      slug, path, body: TASK_BODY, type: 'task',
      relPath: sub ? `state/${sub}/${slug}.md` : `state/${slug}.md`,
    });
  }

  function knowledgeDoc(slug: string): CorpusDoc {
    const path = join(root, `${slug}.md`);
    writeFileSync(path, TASK_BODY);
    return makeDoc({ slug, path, body: TASK_BODY });
  }

  it('exposes the tuned coverage bar', () => {
    expect(TYPE_COVERAGE_MIN).toBe(0.8);
  });

  it('no cache at all → false (task files on disk, nothing vectorised)', async () => {
    taskDoc('a'); taskDoc('b'); taskDoc('c');
    expect(embeddingCacheExists(root)).toBe(false);
    expect(embeddingCacheCoversType(root, 'task')).toBe(false);
  });

  it('empty vault → false: nothing on disk to compare against is not "warm"', async () => {
    await refreshEmbeddings(root, [knowledgeDoc('k')], fakeEmbed);
    expect(embeddingCacheUsable(root)).toBe(true);
    expect(embeddingCacheCoversType(root, 'task')).toBe(false);
  });

  it('THE REGRESSION: a knowledge-only cache is USABLE but covers zero tasks', async () => {
    // Exactly what a hybrid recall leaves behind (type-scoped + additive), and
    // exactly the state in which an inline task dedup would cold-build the index.
    const tasks = Array.from({ length: 10 }, (_, i) => taskDoc(`t${i}`));
    expect(tasks).toHaveLength(10);
    await refreshEmbeddings(root, [knowledgeDoc('k1'), knowledgeDoc('k2')], fakeEmbed);
    expect(embeddingCacheUsable(root)).toBe(true);        // model/version fine…
    expect(embeddingCacheCoversType(root, 'task')).toBe(false); // …but stone cold for tasks
  });

  it('a full task-corpus refresh → true', async () => {
    const tasks = Array.from({ length: 10 }, (_, i) => taskDoc(`t${i}`));
    await refreshEmbeddings(root, tasks, fakeEmbed);
    expect(embeddingCacheCoversType(root, 'task')).toBe(true);
  });

  it('archived tasks count on both sides (state/archive/ is in the same corpus)', async () => {
    const docs = [taskDoc('live-1'), taskDoc('live-2'), taskDoc('old-1', 'archive')];
    await refreshEmbeddings(root, docs, fakeEmbed);
    expect(embeddingCacheCoversType(root, 'task')).toBe(true);
  });

  it('8 of 10 cached clears the 0.8 bar', async () => {
    const tasks = Array.from({ length: 10 }, (_, i) => taskDoc(`t${i}`));
    await refreshEmbeddings(root, tasks.slice(0, 8), fakeEmbed);
    expect(embeddingCacheCoversType(root, 'task')).toBe(true);
  });

  it('7 of 10 cached does not', async () => {
    const tasks = Array.from({ length: 10 }, (_, i) => taskDoc(`t${i}`));
    await refreshEmbeddings(root, tasks.slice(0, 7), fakeEmbed);
    expect(embeddingCacheCoversType(root, 'task')).toBe(false);
  });

  it('session digests do NOT count toward coverage', async () => {
    // 3 real task files on disk; the digest is NOT one of them (dot-dir, and the
    // corpus loader never globs it either), so letting it count would fake warmth.
    const real = [taskDoc('t0'), taskDoc('t1'), taskDoc('t2')];
    mkdirSync(join(root, 'state', '.session-digests'), { recursive: true });
    const digestPath = join(root, 'state', '.session-digests', 's1.md');
    writeFileSync(digestPath, TASK_BODY);
    const digest = makeDoc({
      slug: 'digest#s1', path: digestPath, body: TASK_BODY, type: 'task',
      relPath: 'state/.session-digests/s1.md',
    });

    await refreshEmbeddings(root, [real[0], real[1], digest], fakeEmbed);
    // 2 real + 1 digest cached against 3 files on disk: counting the digest would
    // read 3/3 = warm. It must read 2/3 = cold.
    expect(embeddingCacheCoversType(root, 'task')).toBe(false);

    await refreshEmbeddings(root, [...real, digest], fakeEmbed);
    expect(embeddingCacheCoversType(root, 'task')).toBe(true);
  });

  it('a doc whose vector was evicted no longer counts', async () => {
    const tasks = [taskDoc('t0'), taskDoc('t1'), taskDoc('t2')];
    await refreshEmbeddings(root, tasks, fakeEmbed);
    expect(embeddingCacheCoversType(root, 'task')).toBe(true);

    rewriteE5(root, (entries) => {
      const rec = entries.find(([k]) => k === 'task/t0')?.[1];
      if (rec) rec.v[0] = -1;
      return !!rec;
    });

    expect(embeddingCacheCoversType(root, 'task')).toBe(false); // 2 of 3 < ceil(2.4)
  });

  it('the memo re-reads when the cache file changes', async () => {
    const tasks = Array.from({ length: 10 }, (_, i) => taskDoc(`t${i}`));
    await refreshEmbeddings(root, tasks, fakeEmbed);
    expect(embeddingCacheCoversType(root, 'task')).toBe(true);   // memo now holds 10

    // Every task record gone, one knowledge record left (another writer's new manifest).
    rewriteE5(root, (entries) => {
      const had = entries.length > 0;
      entries.splice(0, entries.length);
      return had;
    });

    expect(embeddingCacheCoversType(root, 'task')).toBe(false);
  });

  it('a stale-model cache covers nothing (loadCache discards it wholesale)', async () => {
    const tasks = [taskDoc('t0'), taskDoc('t1'), taskDoc('t2')];
    await refreshEmbeddings(root, tasks, fakeEmbed);

    rewriteE5(root, () => false, (m) => { (m.meta as { model: string }).model = 'OLD/stale-model'; });

    expect(embeddingCacheUsable(root)).toBe(false);
    expect(embeddingCacheCoversType(root, 'task')).toBe(false);
  });

  it('every non-task type answers false rather than guessing a layout', async () => {
    const tasks = [taskDoc('t0'), taskDoc('t1'), taskDoc('t2')];
    await refreshEmbeddings(root, [...tasks, knowledgeDoc('k1')], fakeEmbed);
    expect(embeddingCacheCoversType(root, 'task')).toBe(true);
    for (const type of ['knowledge', 'feature', 'memory', 'changelog'] as const) {
      expect(embeddingCacheCoversType(root, type)).toBe(false);
    }
  });

  it('minCoverage 0 cannot switch the cold-build guard off', async () => {
    Array.from({ length: 4 }, (_, i) => taskDoc(`t${i}`));
    await refreshEmbeddings(root, [knowledgeDoc('k1')], fakeEmbed);
    // Zero covered task docs is never warm, whatever ratio the caller asks for.
    expect(embeddingCacheCoversType(root, 'task', 0)).toBe(false);
  });
});

describe('refreshEmbeddings maxInlineEmbed (the hook never pays for a cold build)', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'dc-inline-')); mkdirSync(join(root, 'knowledge'), { recursive: true }); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const docs = (n: number): CorpusDoc[] => Array.from({ length: n }, (_, i) => {
    const path = join(root, 'knowledge', `d${i}.md`);
    writeFileSync(path, `distinct body number ${i}`);
    return makeDoc({ slug: `d${i}`, path, body: `distinct body number ${i}` });
  });

  it('embeds at most the cap, reports the rest as deferred, and a later uncapped refresh fills them', async () => {
    const corpus = docs(5);
    const embed = vi.fn(fakeEmbed);
    const first = await refreshEmbeddings(root, corpus, embed, { maxInlineEmbed: 2 });
    expect(first!.stats).toMatchObject({ embedded: 2, deferred: 3 });
    expect(embed.mock.calls[0][0]).toHaveLength(2);
    const second = await refreshEmbeddings(root, corpus, embed);
    expect(second!.stats).toMatchObject({ embedded: 3, reused: 2 });
    expect(second!.stats.deferred).toBeUndefined();
    expect(second!.index.chunks).toHaveLength(5);
  });

  it('a cap of 0 embeds nothing and never calls the embedder', async () => {
    const embed = vi.fn(fakeEmbed);
    const res = await refreshEmbeddings(root, docs(2), embed, { maxInlineEmbed: 0 });
    expect(embed).not.toHaveBeenCalled();
    expect(res!.stats).toMatchObject({ embedded: 0, deferred: 2 });
  });

  it('an unset cap is unchanged behaviour', async () => {
    const res = await refreshEmbeddings(root, docs(3), fakeEmbed);
    expect(res!.stats).toMatchObject({ embedded: 3 });
    expect(res!.stats.deferred).toBeUndefined();
  });
});

describe('the cache snapshot is memoised by mtime but never goes stale', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'dc-memo-')); mkdirSync(join(root, 'knowledge'), { recursive: true }); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it('sees a refresh made after an earlier read, and does not mutate what an earlier read returned', async () => {
    const path = join(root, 'knowledge', 'a.md');
    writeFileSync(path, 'first body');
    await refreshEmbeddings(root, [makeDoc({ slug: 'a', path, body: 'first body' })], fakeEmbed);
    expect(embeddingCacheChunkCount(root)).toBe(1);
    expect(embeddingCacheChunkCount(root)).toBe(1); // memo hit
    const path2 = join(root, 'knowledge', 'b.md');
    writeFileSync(path2, 'second body');
    await refreshEmbeddings(root, [makeDoc({ slug: 'b', path: path2, body: 'second body' })], fakeEmbed, { additive: true });
    expect(embeddingCacheChunkCount(root)).toBe(2);
    expect(embeddingCacheUsable(root)).toBe(true);
  });
});
