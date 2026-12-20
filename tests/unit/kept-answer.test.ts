/**
 * masaustu-proje-hiz: a screen gated on a seldom-changing server answer (agent capabilities)
 * draws the kept copy at once and asks again behind.
 */
import { describe, expect, it } from 'vitest';
import { keep, keptQuery, readKept } from '../../dashboard/src/lib/keptAnswer';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
}

describe('kept answer', () => {
  it('nothing kept: undefined, so the screen waits as before', () => {
    expect(readKept('caps', memStore())).toBeUndefined();
  });

  it('keeps and reads back an answer', () => {
    const s = memStore();
    keep('caps', { desktop: true }, s);
    expect(readKept('caps', s)).toEqual({ desktop: true });
  });

  it('broken storage is silent', () => {
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('quota'); } };
    expect(readKept('caps', broken)).toBeUndefined();
    expect(() => keep('caps', 1, broken)).not.toThrow();
  });

  it('the query counts the kept copy stale and keeps each fresh answer', async () => {
    const q = keptQuery('kept-answer-test', async () => ({ desktop: true }));
    expect(q.initialDataUpdatedAt).toBe(0);
    await expect(q.queryFn()).resolves.toEqual({ desktop: true });
  });
});
