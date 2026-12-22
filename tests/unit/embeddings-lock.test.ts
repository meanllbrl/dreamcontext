// Embedding-cache writes are serialized per vault (HYBRID DELTA a/b, task: the notch Assistant
// answers without the plumbing). Several processes refresh ONE cache — a hook per prompt, the
// sleep, `embed refresh` — and a plain load → modify → save let the later
// save drop the earlier one's vectors. These pin the fix:
//   • two concurrent refreshes both land their chunks (no lost vectors);
//   • a held lock makes the hook path (waitForLock:false) return at once, writing nothing;
//   • a waiting writer gives up after its bounded spin, throws, and writes nothing;
//   • a prune never evicts a vector another writer added mid-refresh.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { CorpusDoc } from '../../src/lib/recall.js';
import {
  refreshEmbeddings, embeddingCacheLockPath, EmbeddingLockBusyError,
} from '../../src/lib/embeddings/store.js';
import { acquireFileLock, releaseFileLock } from '../../src/lib/file-lock.js';
import { readE5 } from './_shard-fixture.js';

let root: string;

function doc(slug: string, body: string): CorpusDoc {
  const path = join(root, 'knowledge', `${slug}.md`);
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  writeFileSync(path, body);
  return { type: 'knowledge', slug, title: slug, description: '', body, path } as unknown as CorpusDoc;
}

function cacheOnDisk(): { docs: Record<string, unknown>; vectors: Record<string, string> } {
  return readE5(root);
}

const vec = () => new Float32Array([0.6, 0.8, 0]);

/** An embedder whose answer the test releases — so two refreshes overlap for real. */
function gatedEmbedder() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const embed = async (texts: string[]) => { await gate; return texts.map(vec); };
  return { embed, release };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-embed-lock-'));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('refreshEmbeddings — per-vault write lock', () => {
  it('two concurrent refreshes both land their chunks', async () => {
    const a = doc('alpha', '# Alpha\n\nThe alpha section talks about apples in some depth.\n');
    const b = doc('beta', '# Beta\n\nThe beta section talks about bananas in some depth.\n');
    const ea = gatedEmbedder();
    const eb = gatedEmbedder();
    // Both load the SAME (empty) snapshot before either writes.
    const pa = refreshEmbeddings(root, [a], ea.embed, { additive: true });
    const pb = refreshEmbeddings(root, [b], eb.embed, { additive: true });
    ea.release();
    await pa;
    eb.release();
    await pb;
    const cache = cacheOnDisk();
    expect(Object.keys(cache.docs).sort()).toEqual(['knowledge/alpha', 'knowledge/beta']);
    // Every doc's chunks have a vector on disk — none was lost to the later save.
    for (const d of Object.values(cache.docs) as Array<{ hashes: string[] }>) {
      for (const h of d.hashes) expect(cache.vectors[h]).toBeDefined();
    }
    expect(existsSync(embeddingCacheLockPath(root))).toBe(false); // released
  });

  it('a held lock makes the hook path return without blocking, writing nothing', async () => {
    const a = doc('alpha', '# Alpha\n\nApples.\n');
    const lock = embeddingCacheLockPath(root);
    expect(acquireFileLock(lock, Date.now(), 60_000)).toBe(true);
    try {
      const t0 = Date.now();
      const res = await refreshEmbeddings(root, [a], async (t) => t.map(vec), { additive: true, waitForLock: false });
      expect(Date.now() - t0).toBeLessThan(500);
      expect(res).not.toBeNull(); // it still searches (what it loaded + what it computed)
      expect(existsSync(join(root, '.embeddings', 'e5', 'manifest.json'))).toBe(false); // nothing persisted
    } finally {
      releaseFileLock(lock);
    }
  });

  it('a waiting writer gives up after its bounded spin: throws, writes nothing', async () => {
    const a = doc('alpha', '# Alpha\n\nApples.\n');
    const lock = embeddingCacheLockPath(root);
    acquireFileLock(lock, Date.now(), 60_000);
    try {
      await expect(refreshEmbeddings(root, [a], async (t) => t.map(vec), { waitForLock: true, lockWaitMs: 80 }))
        .rejects.toBeInstanceOf(EmbeddingLockBusyError);
      expect(existsSync(join(root, '.embeddings', 'e5', 'manifest.json'))).toBe(false);
    } finally {
      releaseFileLock(lock);
    }
  });

  it('a waiting writer lands once the holder releases', async () => {
    const a = doc('alpha', '# Alpha\n\nApples.\n');
    const lock = embeddingCacheLockPath(root);
    acquireFileLock(lock, Date.now(), 60_000);
    setTimeout(() => releaseFileLock(lock), 60);
    await refreshEmbeddings(root, [a], async (t) => t.map(vec), { waitForLock: true, lockWaitMs: 5_000 });
    expect(Object.keys(cacheOnDisk().docs)).toEqual(['knowledge/alpha']);
  });

  it('a prune never evicts a vector another writer added mid-refresh', async () => {
    const a = doc('alpha', '# Alpha\n\nApples.\n');
    const b = doc('beta', '# Beta\n\nBananas.\n');
    // The pruning refresh (whole corpus = [a]) starts from an empty snapshot …
    const ep = gatedEmbedder();
    const prune = refreshEmbeddings(root, [a], ep.embed, {});
    // … while a hook adds beta and lands first.
    await refreshEmbeddings(root, [b], async (t) => t.map(vec), { additive: true });
    ep.release();
    await prune;
    const cache = cacheOnDisk();
    expect(Object.keys(cache.docs).sort()).toEqual(['knowledge/alpha', 'knowledge/beta']);
    const betaHashes = (cache.docs['knowledge/beta'] as { hashes: string[] }).hashes;
    for (const h of betaHashes) expect(cache.vectors[h]).toBeDefined();
  });

  it('a prune still evicts what it saw and no longer wants', async () => {
    const a = doc('alpha', '# Alpha\n\nApples.\n');
    const b = doc('beta', '# Beta\n\nBananas.\n');
    const embed = async (t: string[]) => t.map(vec);
    await refreshEmbeddings(root, [a, b], embed, {});
    const res = await refreshEmbeddings(root, [a], embed, {});
    expect(Object.keys(cacheOnDisk().docs)).toEqual(['knowledge/alpha']);
    expect(res?.stats.evicted).toBeGreaterThan(0);
  });
});
