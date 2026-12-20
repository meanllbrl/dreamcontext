import { describe, expect, it, vi } from 'vitest';
import { corpusFingerprint, createCorpusMemo } from '../../src/server/corpus-memo.js';
import type { CorpusDoc } from '../../src/lib/recall.js';

/**
 * A corpus-derived number is remembered under an exact content key: an unchanged corpus skips the
 * work, and any edit or flag flip is seen on the very next read (never a stale number).
 */

describe('corpusFingerprint', () => {
  const base = { type: 'knowledge', path: '/v/a.md', relPath: 'a.md', title: 'a', description: 'd', body: 'b' } as unknown as CorpusDoc;
  const fp = (...docs: CorpusDoc[]) => corpusFingerprint(docs);

  it('is stable for the same content and changes with every field the readers look at', () => {
    expect(fp(base)).toBe(fp({ ...base }));
    for (const change of [{ body: 'c' }, { title: 'x' }, { description: 'x' }, { path: '/v/b.md' }, { relPath: 'b.md' }, { type: 'feature' }, { capture: true }, { cloudOptOut: true }, { federated: true }]) {
      expect(fp({ ...base, ...change } as CorpusDoc)).not.toBe(fp(base));
    }
  });

  it('does not confuse text moved across a field boundary, nor a doc added or dropped', () => {
    expect(fp({ ...base, title: 'ab', description: '' } as CorpusDoc)).not.toBe(fp({ ...base, title: 'a', description: 'b' } as CorpusDoc));
    expect(fp(base, base)).not.toBe(fp(base));
    expect(fp()).not.toBe(fp(base));
  });
});

describe('createCorpusMemo', () => {
  it('computes once per key, again on a new key, and holds at most `limit` vaults', () => {
    const memo = createCorpusMemo<number>(2);
    const compute = vi.fn(() => 7);
    memo.get('/a', 'k1', compute);
    memo.get('/a', 'k1', compute);
    expect(compute).toHaveBeenCalledTimes(1);
    memo.get('/a', 'k2', compute);
    expect(compute).toHaveBeenCalledTimes(2);
    memo.get('/b', 'k', compute);
    memo.get('/c', 'k', compute); // evicts /a, the oldest
    memo.get('/a', 'k2', compute);
    expect(compute).toHaveBeenCalledTimes(5);
  });

  it('remembers nothing when the computation throws', () => {
    const memo = createCorpusMemo<number>();
    expect(() => memo.get('/a', 'k', () => { throw new Error('boom'); })).toThrow('boom');
    expect(memo.get('/a', 'k', () => 3)).toBe(3);
  });
});
