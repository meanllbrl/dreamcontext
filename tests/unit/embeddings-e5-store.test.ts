/**
 * Plan dev-json-bolme C2b: the e5 embedding store. A vault with only the old `cache.json` answers every
 * readiness gate as before and the first refresh imports it bit for bit (no re-embedding, `cache.json`
 * untouched); a symlinked `cache.json` is never read; one document's change writes one bucket; the gates
 * answer from the manifest's counts without reading a bucket.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/embeddings/embedder.js', () => ({
  EMBED_MODEL: 'test-model',
  EMBED_DIMS: 4,
  embeddingsAvailable: vi.fn(async () => true),
  embedPassages: vi.fn(),
  embedQuery: vi.fn(),
}));

import {
  embeddingCacheChunkCount, embeddingCacheCoversType, embeddingCacheExists, embeddingCacheUsable,
  refreshEmbeddings, releaseEmbeddingMemos, type DenseIndex,
} from '../../src/lib/embeddings/store.js';
import { fromRootRelative, releaseShardStores } from '../../src/lib/shard-store.js';
import { buildFields, type CorpusDoc } from '../../src/lib/recall.js';
import { e5Dir, readBuckets, readManifest, type E5Record } from './_shard-fixture.js';

function fakeVec(text: string): Float32Array {
  const v = new Float32Array([1, (text.length % 97) / 97, (text.charCodeAt(0) % 31) / 31, (text.charCodeAt(text.length - 1) % 13) / 13]);
  let norm = 0;
  for (const x of v) norm += x * x;
  return v.map((x) => x / Math.sqrt(norm)) as Float32Array;
}
const fakeEmbed = vi.fn(async (texts: string[]): Promise<Float32Array[]> => texts.map(fakeVec));

let root: string;

function taskDoc(slug: string, body: string): CorpusDoc {
  mkdirSync(join(root, 'state'), { recursive: true });
  const path = join(root, 'state', `${slug}.md`);
  writeFileSync(path, body);
  const fields = buildFields({ slug, title: slug, description: '', tags: [], body });
  return {
    type: 'task', relPath: `state/${slug}.md`, path, slug, title: slug, description: '', tags: [], body,
    tokens: fields.tokens, tokenSet: new Set(fields.tokens), termFreq: fields.termFreq, fieldFreq: fields.fieldFreq,
    fieldLen: fields.fieldLen, links: fields.links, identityTokens: fields.identityTokens,
  } as unknown as CorpusDoc;
}

const body = (word: string, n = 150) => `# ${word}\n\n` + `${word} `.repeat(n);
const forget = () => { releaseEmbeddingMemos(); releaseShardStores(); };
const indexBits = (i: DenseIndex) => i.chunks.map((c) => [c.docKey, c.seq, c.hash, Buffer.from(c.vector.buffer, c.vector.byteOffset, c.vector.byteLength).toString('hex')]);
const gates = () => ({
  exists: embeddingCacheExists(root),
  usable: embeddingCacheUsable(root),
  chunks: embeddingCacheChunkCount(root),
  covers: embeddingCacheCoversType(root, 'task'),
});

/** Turn the e5 store into the old single-file cache.json, then remove the store: a vault an older CLI built. */
function e5ToLegacy(): void {
  const docs: Record<string, unknown> = {};
  const vectors: Record<string, string> = {};
  for (const { entries, bin } of readBuckets<E5Record>(e5Dir(root))) {
    for (const [key, rec] of entries) {
      docs[key] = { path: fromRootRelative(root, rec.path), mtimeMs: rec.mtimeMs, sizeBytes: rec.sizeBytes, hashes: rec.hashes };
      rec.hashes.forEach((h, i) => { if (rec.v[i] >= 0) vectors[h] = bin.subarray(rec.v[i], rec.v[i] + rec.d * 4).toString('base64'); });
    }
  }
  writeFileSync(join(root, '.embeddings', 'cache.json'), JSON.stringify({ version: 1, model: 'test-model', docs, vectors }));
  rmSync(e5Dir(root), { recursive: true, force: true });
  forget();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-e5-'));
  fakeEmbed.mockClear();
  forget();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('e5 embedding store (C2b)', () => {
  it('a cache.json-only vault: the gates answer as before, the first refresh imports it bit for bit and leaves cache.json alone', async () => {
    const corpus = ['alpha', 'beta', 'gamma', 'delta'].map((w) => taskDoc(w, body(w)));
    const built = await refreshEmbeddings(root, corpus, fakeEmbed);
    const before = gates();
    e5ToLegacy();
    const legacyBytes = createHash('sha256').update(readFileSync(join(root, '.embeddings', 'cache.json'))).digest('hex');

    // The gates answer from cache.json, and asking them never imports.
    expect(gates()).toEqual(before);
    expect(existsSync(e5Dir(root))).toBe(false);

    fakeEmbed.mockClear();
    const imported = await refreshEmbeddings(root, corpus, fakeEmbed, { additive: true });
    expect(fakeEmbed).not.toHaveBeenCalled(); // vectors copied, never re-embedded
    expect(imported!.stats.embedded).toBe(0);
    expect(indexBits(imported!.index)).toEqual(indexBits(built!.index));
    expect(existsSync(join(e5Dir(root), 'manifest.json'))).toBe(true);
    forget();
    expect(gates()).toEqual(before);
    expect(createHash('sha256').update(readFileSync(join(root, '.embeddings', 'cache.json'))).digest('hex')).toBe(legacyBytes);

    // And the store alone gives the same index from now on.
    forget();
    const again = await refreshEmbeddings(root, corpus, fakeEmbed);
    expect(indexBits(again!.index)).toEqual(indexBits(built!.index));
  });

  it('a symlinked cache.json is never read or imported', async () => {
    const corpus = [taskDoc('alpha', body('alpha'))];
    await refreshEmbeddings(root, corpus, fakeEmbed);
    e5ToLegacy();
    const outside = mkdtempSync(join(tmpdir(), 'dc-e5-outside-'));
    try {
      const real = join(outside, 'cache.json');
      writeFileSync(real, readFileSync(join(root, '.embeddings', 'cache.json')));
      unlinkSync(join(root, '.embeddings', 'cache.json'));
      symlinkSync(real, join(root, '.embeddings', 'cache.json'));
      forget();
      expect(embeddingCacheExists(root)).toBe(false);
      expect(embeddingCacheUsable(root)).toBe(false);
      fakeEmbed.mockClear();
      const res = await refreshEmbeddings(root, corpus, fakeEmbed);
      expect(res!.stats.embedded).toBeGreaterThan(0); // built fresh, nothing imported
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('one document gaining chunks rewrites one bucket and the manifest', async () => {
    const corpus = Array.from({ length: 12 }, (_, i) => taskDoc(`t${i}`, body(`word${i}`)));
    await refreshEmbeddings(root, corpus, fakeEmbed);
    const before = readManifest(e5Dir(root));
    corpus[3] = taskDoc('t3', `${body('word3')}\n\n` + Array.from({ length: 8 }, (_, k) => `## Part ${k}\n\n${`extra${k} `.repeat(160)}`).join('\n\n'));
    const res = await refreshEmbeddings(root, corpus, fakeEmbed);
    expect(res!.stats.embedded).toBeGreaterThanOrEqual(8);
    const after = readManifest(e5Dir(root));
    const moved = after.shards.map((s, b) => (s !== before.shards[b] ? b : -1)).filter((b) => b >= 0);
    expect(moved).toHaveLength(1);
    const name = after.shards[moved[0]]!;
    const written = statSync(join(e5Dir(root), name)).size + statSync(join(e5Dir(root), name.replace(/\.json$/, '.bin'))).size;
    expect(written).toBeLessThan(4 * 1024 * 1024);
  });

  it('an unchanged refresh writes nothing', async () => {
    const corpus = [taskDoc('alpha', body('alpha')), taskDoc('beta', body('beta'))];
    await refreshEmbeddings(root, corpus, fakeEmbed);
    const m = readFileSync(join(e5Dir(root), 'manifest.json'), 'utf-8');
    const st = statSync(join(e5Dir(root), 'manifest.json'));
    await refreshEmbeddings(root, corpus, fakeEmbed);
    expect(readFileSync(join(e5Dir(root), 'manifest.json'), 'utf-8')).toBe(m);
    expect(statSync(join(e5Dir(root), 'manifest.json')).ino).toBe(st.ino);
  });

  it('two spellings of one vault (a symlinked folder) share the store: the other spelling re-embeds and rewrites nothing', async () => {
    const alias = `${root}-alias`;
    symlinkSync(root, alias);
    try {
      const corpus = [taskDoc('alpha', body('alpha')), taskDoc('beta', body('beta'))];
      const built = await refreshEmbeddings(root, corpus, fakeEmbed);
      const st = statSync(join(e5Dir(root), 'manifest.json'));
      forget();
      fakeEmbed.mockClear();
      const viaAlias = corpus.map((d) => ({ ...d, path: d.path.replace(root, alias) }) as CorpusDoc);
      const again = await refreshEmbeddings(alias, viaAlias, fakeEmbed);
      expect(fakeEmbed).not.toHaveBeenCalled();
      expect(statSync(join(e5Dir(root), 'manifest.json')).ino).toBe(st.ino);
      expect(indexBits(again!.index)).toEqual(indexBits(built!.index));
      // Stored relative to the vault, so neither spelling is written into a record.
      for (const { entries } of readBuckets<E5Record>(e5Dir(root))) for (const [, rec] of entries) expect(rec.path.startsWith('/')).toBe(false);
    } finally {
      unlinkSync(alias);
    }
  });

  it('a bucket .bin whose length is not whole floats (a damaged file) never throws into a reader', async () => {
    const corpus = ['alpha', 'beta', 'gamma'].map((w) => taskDoc(w, body(w)));
    const built = await refreshEmbeddings(root, corpus, fakeEmbed);
    const bin = readManifest(e5Dir(root)).shards.find((s) => s && existsSync(join(e5Dir(root), s.replace(/\.json$/, '.bin'))))!.replace(/\.json$/, '.bin');
    writeFileSync(join(e5Dir(root), bin), Buffer.concat([readFileSync(join(e5Dir(root), bin)), Buffer.from([7, 7])]));
    forget();
    const again = await refreshEmbeddings(root, corpus, fakeEmbed);
    expect(indexBits(again!.index)).toEqual(indexBits(built!.index));
  });

  it('the readiness gates answer from the manifest counts, without reading a bucket', async () => {
    const corpus = ['alpha', 'beta', 'gamma'].map((w) => taskDoc(w, body(w)));
    await refreshEmbeddings(root, corpus, fakeEmbed);
    const before = gates();
    for (const name of readManifest(e5Dir(root)).shards) if (name) unlinkSync(join(e5Dir(root), name));
    forget();
    expect(gates()).toEqual(before);
  });
});
