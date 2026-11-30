/**
 * gray-matter's own cache keeps every parsed text forever; src/lib/frontmatter-cache.ts swaps it for
 * a bounded store with the same hits (same results for every caller), emptied by clearCache and by
 * the memo clock on an idle server.
 */
import matter from 'gray-matter';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearFrontmatterCache,
  FRONTMATTER_CACHE_MAX_CHARS,
  frontmatterCacheSize,
} from '../../src/lib/frontmatter-cache.js';
import { memoClockTick, touchMemo, _resetMemoClock } from '../../src/lib/memo-clock.js';

const doc = (i: number, pad = 0) => `---\nname: doc-${i}\ntags: [a, b]\n---\n## Body ${i}\n${'x'.repeat(pad)}\n`;

afterEach(() => { clearFrontmatterCache(); _resetMemoClock(); });

describe('the bounded gray-matter cache', () => {
  it('parses exactly as before, and a repeat is a hit on the same entry', () => {
    const a = matter(doc(1));
    expect(a.data).toEqual({ name: 'doc-1', tags: ['a', 'b'] });
    expect(a.content).toBe('## Body 1\n\n');
    expect(frontmatterCacheSize().entries).toBe(1);
    const b = matter(doc(1));
    // gray-matter's cached path: a copy of the stored file, sharing its parsed data.
    expect(b).not.toBe(a);
    expect(b.data).toBe(a.data);
    expect(frontmatterCacheSize().entries).toBe(1);
    // Options bypass the cache, as in gray-matter.
    matter(doc(2), {});
    expect(frontmatterCacheSize().entries).toBe(1);
  });

  it('never holds more than its budget: the oldest go first, an oversized text is never kept', () => {
    const pad = Math.floor(FRONTMATTER_CACHE_MAX_CHARS / 20);
    for (let i = 0; i < 40; i++) matter(doc(i, pad));
    const { entries, chars } = frontmatterCacheSize();
    expect(chars).toBeLessThanOrEqual(FRONTMATTER_CACHE_MAX_CHARS);
    expect(entries).toBeLessThan(40);
    // The newest is kept, the first is gone (parsed again, as a miss, with the same result).
    const before = frontmatterCacheSize().entries;
    expect(matter(doc(39, pad)).data.name).toBe('doc-39');
    expect(frontmatterCacheSize().entries).toBe(before);
    clearFrontmatterCache();
    const big = doc(0, FRONTMATTER_CACHE_MAX_CHARS / 8 + 1);
    expect(matter(big).data.name).toBe('doc-0');
    expect(frontmatterCacheSize().entries).toBe(0);
  });

  it('clearCache and the memo clock empty it', () => {
    matter(doc(1));
    matter.clearCache();
    expect(frontmatterCacheSize()).toEqual({ entries: 0, chars: 0 });
    matter(doc(2));
    touchMemo();
    expect(memoClockTick(performance.now() + 31 * 60_000)).toBe(true);
    expect(frontmatterCacheSize()).toEqual({ entries: 0, chars: 0 });
  });
});
