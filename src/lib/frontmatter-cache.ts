import matter from 'gray-matter';
import { registerMemo } from './memo-clock.js';

/**
 * gray-matter keeps every text it parsed without options in `matter.cache`, keyed by the whole file
 * text, with the parsed result and a Buffer copy of the input, and never lets go: a long-running
 * server grew by every file version it ever read (after one Haiku search on a big brain, ~57 MB of
 * text and 1,469 buffers stayed live after every other recall memory was released).
 *
 * This module swaps that store, once per process, for one with the same hits (same key, same value,
 * so every caller behaves exactly as before) under a budget: past FRONTMATTER_CACHE_MAX_CHARS of keys
 * the oldest entries go first, a text over 1/8 of the budget is never kept, `matter.clearCache()`
 * empties it, and the memo clock empties it with the other recall memories on an idle server.
 * Imported for its effect by every entry that bundles gray-matter (CLI, recall worker, bridges).
 */

export const FRONTMATTER_CACHE_MAX_CHARS = 8 * 1024 * 1024;

const kept = new Map<string, unknown>();
let chars = 0;

/** Empty the store (gray-matter's `clearCache`, the memo clock, tests). */
export function clearFrontmatterCache(): void {
  kept.clear();
  chars = 0;
}

/** Tests: entries and key characters held now. */
export function frontmatterCacheSize(): { entries: number; chars: number } {
  return { entries: kept.size, chars };
}

const store: Record<string, unknown> = new Proxy(Object.create(null) as Record<string, unknown>, {
  get(_t, key) {
    return typeof key === 'string' ? kept.get(key) : undefined;
  },
  has(_t, key) {
    return typeof key === 'string' && kept.has(key);
  },
  set(_t, key, value) {
    if (typeof key !== 'string') return true;
    if (kept.has(key)) { kept.set(key, value); return true; }
    if (key.length > FRONTMATTER_CACHE_MAX_CHARS / 8) return true;
    kept.set(key, value);
    chars += key.length;
    while (chars > FRONTMATTER_CACHE_MAX_CHARS) {
      const oldest = kept.keys().next().value as string;
      kept.delete(oldest);
      chars -= oldest.length;
    }
    return true;
  },
  deleteProperty(_t, key) {
    if (typeof key === 'string' && kept.has(key)) { chars -= key.length; kept.delete(key); }
    return true;
  },
});

const m = matter as unknown as { cache: unknown };
if (Object.getOwnPropertyDescriptor(m, 'cache')?.get === undefined) {
  Object.defineProperty(m, 'cache', {
    configurable: true,
    get: () => store,
    // gray-matter's clearCache assigns a fresh object: empty ours instead.
    set: () => { clearFrontmatterCache(); },
  });
}

registerMemo('frontmatter', clearFrontmatterCache);
