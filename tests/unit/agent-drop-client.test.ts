/**
 * The page's side of a drop (dashboard lib/agentDrop.ts, owner 2026-12-06 "video size limiti
 * olmasın"): a large file goes in ordered parts; every request, a single one too, ends within its
 * time limit so a swallowed request frees its upload slot (review r1).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DROP_PART_BYTES, PART_TIMEOUT_MS, dropParts, uploadAgentFile } from '../../dashboard/src/lib/agentDrop.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('uploadAgentFile', () => {
  it('cuts a file into ordered parts', () => {
    expect(dropParts(10, 4)).toEqual([[0, 4], [4, 8], [8, 10]]);
    expect(dropParts(0)).toEqual([]);
  });

  it('sends a large file in parts at their offsets, the last one marked', async () => {
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      const last = init.headers['X-Dreamcontext-Last'] === '1';
      return new Response(JSON.stringify(last ? { path: '/drops/x.mov' } : { received: 1 }), { status: 200 });
    }));
    const file = new Blob([new Uint8Array(DROP_PART_BYTES * 2 + 5)]);
    expect(await uploadAgentFile('v', file, 'x.mov')).toBe('/drops/x.mov');
    expect(seen.map((h) => h['X-Dreamcontext-Offset'])).toEqual(['0', String(DROP_PART_BYTES), String(DROP_PART_BYTES * 2)]);
    expect(new Set(seen.map((h) => h['X-Dreamcontext-Upload'])).size).toBe(1);
    expect(seen.map((h) => h['X-Dreamcontext-Last'] ?? '')).toEqual(['', '', '1']);
  });

  it('a small file\'s single request that never answers ends at its time limit', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_u: string, init: { signal: AbortSignal }) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    })));
    const done = uploadAgentFile('v', new Blob(['hi']), 'a.txt');
    await vi.advanceTimersByTimeAsync(PART_TIMEOUT_MS + 10);
    expect(await done).toBe(null);
  });
});
