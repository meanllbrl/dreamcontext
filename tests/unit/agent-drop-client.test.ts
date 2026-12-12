/**
 * The page's side of a drop (dashboard lib/agentDrop.ts, owner 2026-12-06 "video size limiti
 * olmasın"): a large file goes in ordered parts; every request, a single one too, ends within its
 * time limit so a swallowed request frees its upload slot (review r1).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DROP_PART_BYTES, PART_TIMEOUT_MS, UNREACHABLE_RETRY_MS, dropParts, uploadAgentFile, uploadAgentFileOutcome, uploadUntilReached, type UploadOutcome, type UploadResume } from '../../dashboard/src/lib/agentDrop.js';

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

describe('an upload cut off from the Mac waits and goes (owner 2026-12-13)', () => {
  it('tells a refusal from the Mac being out of reach', async () => {
    const answer = (status: number) => vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    answer(413);
    expect(await uploadAgentFileOutcome('v', new Blob(['hi']), 'a.txt')).toEqual({ refused: true });
    answer(530);
    expect(await uploadAgentFileOutcome('v', new Blob(['hi']), 'a.txt')).toEqual({ unreachable: true });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Load failed'); }));
    expect(await uploadAgentFileOutcome('v', new Blob(['hi']), 'a.txt')).toEqual({ unreachable: true });
    expect(await uploadAgentFile('v', new Blob(['hi']), 'a.txt')).toBe(null);
  });

  it('out of reach: waits, says so, tries again and resolves the path once the Mac answers', async () => {
    vi.useFakeTimers();
    const answers: UploadOutcome[] = [{ unreachable: true }, { unreachable: true }, { path: '/drops/p.jpg' }];
    const waiting: boolean[] = [];
    let tries = 0;
    const done = uploadUntilReached(async () => { tries += 1; return answers.shift()!; }, { wanted: () => true, onWaiting: (w) => waiting.push(w) });
    await vi.advanceTimersByTimeAsync(UNREACHABLE_RETRY_MS * 2 + 10);
    expect(await done).toBe('/drops/p.jpg');
    expect(tries).toBe(3);
    expect(waiting).toEqual([true, false, true, false]);
  });

  it('a refusal ends at once; a chip removed while waiting stops the retries', async () => {
    vi.useFakeTimers();
    expect(await uploadUntilReached(async () => ({ refused: true }), { wanted: () => true })).toBe(null);
    let staged = true;
    let tries = 0;
    const done = uploadUntilReached(async () => { tries += 1; return { unreachable: true }; }, { wanted: () => staged });
    await vi.advanceTimersByTimeAsync(10);
    staged = false;
    await vi.advanceTimersByTimeAsync(UNREACHABLE_RETRY_MS * 3);
    expect(await done).toBe(null);
    expect(tries).toBe(1);
  });
});

describe('a large file in parts: the Mac\'s own refusal is final, its absence is not (review r1)', () => {
  it('507 from the Mac on a part: refused at once, no part tried again', async () => {
    const f = vi.fn(async () => new Response('{"error":"disk_full"}', { status: 507 }));
    vi.stubGlobal('fetch', f);
    expect(await uploadAgentFileOutcome('v', new Blob([new Uint8Array(DROP_PART_BYTES + 1)]), 'x.mov')).toEqual({ refused: true });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('502 from the tunnel on every try of a part: unreachable', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })));
    const done = uploadAgentFileOutcome('v', new Blob([new Uint8Array(DROP_PART_BYTES + 1)]), 'x.mov');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toEqual({ unreachable: true });
  });
});

describe('a large file goes on from where it stood after a dropped connection (review r2)', () => {
  it('the next try keeps the upload id and starts at the first part that did not land', async () => {
    vi.useFakeTimers();
    const seen: Array<Record<string, string>> = [];
    let down = false;
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
      if (down) throw new TypeError('Load failed');
      seen.push(init.headers);
      const last = init.headers['X-Dreamcontext-Last'] === '1';
      if (init.headers['X-Dreamcontext-Offset'] === String(DROP_PART_BYTES) && seen.length === 2) { down = true; throw new TypeError('Load failed'); }
      return new Response(JSON.stringify(last ? { path: '/drops/x.mov' } : { received: 1 }), { status: 200 });
    }));
    const file = new Blob([new Uint8Array(DROP_PART_BYTES * 2 + 5)]);
    const resume: UploadResume = { at: 0 };
    const first = uploadAgentFileOutcome('v', file, 'x.mov', undefined, resume);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await first).toEqual({ unreachable: true });
    expect(resume.at).toBe(DROP_PART_BYTES);
    down = false;
    seen.length = 0;
    expect(await uploadAgentFileOutcome('v', file, 'x.mov', undefined, resume)).toEqual({ path: '/drops/x.mov' });
    expect(seen.map((h) => h['X-Dreamcontext-Offset'])).toEqual([String(DROP_PART_BYTES), String(DROP_PART_BYTES * 2)]);
    expect(new Set(seen.map((h) => h['X-Dreamcontext-Upload']))).toEqual(new Set([resume.id]));
  });

  it('a resumed upload the Mac no longer holds starts afresh on the next try', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'offset', received: 0 }), { status: 409 })));
    const resume: UploadResume = { id: 'old', at: DROP_PART_BYTES };
    expect(await uploadAgentFileOutcome('v', new Blob([new Uint8Array(DROP_PART_BYTES * 2)]), 'x.mov', undefined, resume)).toEqual({ unreachable: true });
    expect(resume).toEqual({ id: undefined, at: 0 });
  });
});
