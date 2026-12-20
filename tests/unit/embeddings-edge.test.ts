import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, utimesSync, statSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chunkDoc } from '../../src/lib/embeddings/chunker.js';
import { refreshEmbeddings, embeddingCacheExists } from '../../src/lib/embeddings/store.js';
import { buildFields, type CorpusDoc } from '../../src/lib/recall.js';
import { rewriteE5 } from './_shard-fixture.js';

// Never load the real ONNX model in unit tests.
vi.mock('../../src/lib/embeddings/embedder.js', () => ({
  EMBED_MODEL: 'test-model',
  EMBED_DIMS: 4,
  embeddingsAvailable: vi.fn(async () => true),
  embedPassages: vi.fn(),
  embedQuery: vi.fn(),
}));

function fakeVec(text: string): Float32Array {
  const v = new Float32Array([
    1,
    (text.length % 97) / 97,
    (text.charCodeAt(0) % 31) / 31,
    (text.charCodeAt(Math.max(0, text.length - 1)) % 13) / 13,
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

// ─── Chunker edge cases ──────────────────────────────────────────────────────

describe('chunker edge cases', () => {
  it('handles CRLF line endings (headings still split)', () => {
    const body = `# A\r\n${'alpha '.repeat(120)}\r\n# B\r\n${'beta '.repeat(120)}`;
    const chunks = chunkDoc('Doc', body);
    expect(chunks.length).toBe(2);
  });

  it('a # line inside a fenced code block is NOT a heading boundary', () => {
    const fenced = '```bash\n# this is a shell comment\necho hi\n```';
    const body = `intro text here\n${fenced}\noutro text`;
    const chunks = chunkDoc('Doc', body);
    expect(chunks.length).toBe(1); // small doc, no split — the fence didn't fool it
    expect(chunks[0].text).toContain('shell comment');
  });

  it('fenced heading does not split even in a large doc', () => {
    const fenced = '```md\n# fake heading in fence\n```';
    const body = `${'alpha '.repeat(200)}\n${fenced}\n${'beta '.repeat(200)}`;
    // One logical section (no real headings): splits by size only, and no
    // chunk starts at the fenced fake heading.
    const chunks = chunkDoc('Doc', body);
    for (const c of chunks) {
      expect(c.text.startsWith('Doc\n# fake heading')).toBe(false);
    }
  });

  it('Turkish/unicode content hashes are stable and unique', () => {
    const a = chunkDoc('Başlık', 'Türkçe içerik: güvenlik açıkları ve öneriler. '.repeat(30));
    const b = chunkDoc('Başlık', 'Türkçe içerik: güvenlik açıkları ve öneriler. '.repeat(30));
    const c = chunkDoc('Başlık', 'Türkçe içerik: güvenlik açıklari ve öneriler. '.repeat(30)); // ı→i
    expect(a[0].hash).toBe(b[0].hash);
    expect(a[0].hash).not.toBe(c[0].hash);
  });

  it('single giant paragraph is one chunk (no mid-sentence split)', () => {
    const body = 'word '.repeat(900); // no headings, no paragraph breaks
    const chunks = chunkDoc('Doc', body);
    expect(chunks.length).toBe(1);
  });

  it('empty everything yields no chunks (and no crash)', () => {
    expect(chunkDoc('', '', '')).toEqual([]);
  });

  it('whitespace-only body falls back to title chunk', () => {
    const chunks = chunkDoc('Title Here', '   \n\n  \n');
    expect(chunks.length).toBe(1);
    expect(chunks[0].text).toContain('Title Here');
  });
});

// ─── Store / freshness edge cases ────────────────────────────────────────────

describe('store freshness + corruption edge cases', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dc-edge-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const T = new Date(1700000000000); // integer-ms mtime → exact stat equality

  function writeDocFile(slug: string, body: string, stamp: Date | null = T): string {
    const path = join(root, `${slug}.md`);
    writeFileSync(path, body);
    if (stamp) utimesSync(path, stamp, stamp);
    return path;
  }

  it('embeddingCacheExists flips only after a refresh ran', async () => {
    expect(embeddingCacheExists(root)).toBe(false);
    const p = writeDocFile('a', 'alpha '.repeat(150));
    await refreshEmbeddings(root, [makeDoc({ slug: 'a', path: p, body: 'alpha '.repeat(150) })], fakeEmbed);
    expect(embeddingCacheExists(root)).toBe(true);
  });

  it('a corrupted e5 manifest (and a corrupted cache.json) rebuild from scratch without throwing', async () => {
    mkdirSync(join(root, '.embeddings', 'e5'), { recursive: true });
    writeFileSync(join(root, '.embeddings', 'cache.json'), '{not json!!!');
    writeFileSync(join(root, '.embeddings', 'e5', 'manifest.json'), '{not json!!!');
    const p = writeDocFile('a', 'alpha '.repeat(150));
    const res = await refreshEmbeddings(root, [makeDoc({ slug: 'a', path: p, body: 'alpha '.repeat(150) })], fakeEmbed);
    expect(res).not.toBeNull();
    expect(res!.stats.embedded).toBeGreaterThan(0);
    // And the rebuilt cache is valid JSON.
    expect(() => JSON.parse(readFileSync(join(root, '.embeddings', 'e5', 'manifest.json'), 'utf-8'))).not.toThrow();
    expect(readFileSync(join(root, '.embeddings', 'cache.json'), 'utf-8')).toBe('{not json!!!'); // never written again
  });

  it('no .tmp file is left behind by the atomic write', async () => {
    const p = writeDocFile('a', 'alpha '.repeat(150));
    await refreshEmbeddings(root, [makeDoc({ slug: 'a', path: p, body: 'alpha '.repeat(150) })], fakeEmbed);
    const files = [...readdirSync(join(root, '.embeddings')), ...readdirSync(join(root, '.embeddings', 'e5'))];
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);
  });

  it('a model change invalidates every cached vector', async () => {
    const p = writeDocFile('a', 'alpha '.repeat(150));
    const doc = makeDoc({ slug: 'a', path: p, body: 'alpha '.repeat(150) });
    const first = await refreshEmbeddings(root, [doc], fakeEmbed);
    // Rewrite the cache as if produced by a different model.
    rewriteE5(root, () => false, (m) => { (m.meta as { model: string }).model = 'some-other-model'; });
    const second = await refreshEmbeddings(root, [doc], fakeEmbed);
    expect(second!.stats.embedded).toBe(first!.stats.embedded); // fully re-embedded
  });

  it('a missing vector for a cached hash forces re-embed even with unchanged stat', async () => {
    const p = writeDocFile('a', 'alpha '.repeat(150));
    const doc = makeDoc({ slug: 'a', path: p, body: 'alpha '.repeat(150) });
    await refreshEmbeddings(root, [doc], fakeEmbed);
    // partial corruption: doc entries intact, vectors gone
    rewriteE5(root, (entries) => { for (const [, rec] of entries) rec.v = rec.v.map(() => -1); return entries.length > 0; });
    const res = await refreshEmbeddings(root, [doc], fakeEmbed);
    expect(res!.stats.embedded).toBeGreaterThan(0);
    expect(res!.index.chunks.length).toBeGreaterThan(0);
  });

  it('identical content in two docs shares one vector; evicting one doc keeps it', async () => {
    const body = 'shared content '.repeat(60);
    const p1 = writeDocFile('a', body);
    const p2 = writeDocFile('b', body);
    // Same TITLE too, so chunk texts (title-prefixed) are byte-identical.
    const docA = makeDoc({ slug: 'a', path: p1, body, title: 'Same Title' });
    const docB = makeDoc({ slug: 'b', path: p2, body, title: 'Same Title' });
    const first = await refreshEmbeddings(root, [docA, docB], fakeEmbed);
    // Hash-dedup: two docs, ONE embedded vector.
    expect(first!.stats.embedded).toBe(1);
    expect(first!.index.chunks.length).toBe(2); // both docs still indexed

    // Dropping doc B must NOT evict the vector doc A still references.
    const second = await refreshEmbeddings(root, [docA], fakeEmbed);
    expect(second!.stats.evicted).toBe(0);
    expect(second!.stats.embedded).toBe(0);
    expect(second!.index.chunks.length).toBe(1);
  });

  it('BLIND SPOT + CURE: same-mtime same-size edit — quick refresh misses, force catches', async () => {
    const bodyV1 = 'alpha '.repeat(150);
    const p = writeDocFile('a', bodyV1); // mtime pinned to T
    const docV1 = makeDoc({ slug: 'a', path: p, body: bodyV1 });
    await refreshEmbeddings(root, [docV1], fakeEmbed);

    // Same byte length, different content, mtime pinned back to T.
    const bodyV2 = 'alpho '.repeat(150);
    expect(Buffer.byteLength(bodyV2)).toBe(Buffer.byteLength(bodyV1));
    writeDocFile('a', bodyV2);
    expect(statSync(p).mtimeMs).toBe(1700000000000); // stat really is identical
    const docV2 = makeDoc({ slug: 'a', path: p, body: bodyV2 });

    // Quick refresh: pre-filter sees identical stat → skips (the documented
    // blind spot — this is WHY eager triggers use force).
    const quick = await refreshEmbeddings(root, [docV2], fakeEmbed);
    expect(quick!.stats.embedded).toBe(0);

    // Force refresh: content hash authoritative → change detected.
    const forced = await refreshEmbeddings(root, [docV2], fakeEmbed, { force: true });
    expect(forced!.stats.embedded).toBeGreaterThan(0);
  });

  it('same-mtime DIFFERENT-size edit is caught WITHOUT force (size pre-filter)', async () => {
    const p = writeDocFile('a', 'alpha '.repeat(150));
    const doc1 = makeDoc({ slug: 'a', path: p, body: 'alpha '.repeat(150) });
    await refreshEmbeddings(root, [doc1], fakeEmbed);

    const bodyV2 = 'alpha '.repeat(150) + 'extra tail';
    writeDocFile('a', bodyV2); // mtime pinned back to T, size differs
    const doc2 = makeDoc({ slug: 'a', path: p, body: bodyV2 });
    const res = await refreshEmbeddings(root, [doc2], fakeEmbed);
    expect(res!.stats.embedded).toBeGreaterThan(0);
  });

  it('empty corpus empties the index without crashing', async () => {
    const p = writeDocFile('a', 'alpha '.repeat(150));
    await refreshEmbeddings(root, [makeDoc({ slug: 'a', path: p, body: 'alpha '.repeat(150) })], fakeEmbed);
    const res = await refreshEmbeddings(root, [], fakeEmbed);
    expect(res!.index.chunks.length).toBe(0);
    expect(res!.stats.evicted).toBeGreaterThan(0);
  });

  it('a doc whose file vanished from disk still gets embedded from its body', async () => {
    const ghost = makeDoc({ slug: 'ghost', path: join(root, 'never-existed.md'), body: 'ghost content '.repeat(60) });
    const res = await refreshEmbeddings(root, [ghost], fakeEmbed);
    expect(res!.stats.embedded).toBeGreaterThan(0);
    expect(res!.index.chunks[0].docKey).toBe('knowledge/ghost');
    // And it does not thrash: second run embeds nothing (hash present; stat
    // stays -1 on both sides).
    const again = await refreshEmbeddings(root, [ghost], fakeEmbed);
    expect(again!.stats.embedded).toBe(0);
  });
});

// ─── Hybrid degenerate inputs ────────────────────────────────────────────────
