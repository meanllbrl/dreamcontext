import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** dc.cache and dc.page (app-kiti plan r2, K3). */

let dir: string;
let n = 0;
async function freshDc() {
  n += 1;
  return (await import(/* @vite-ignore */ `${pathToFileURL(resolve('src/lib/apps/sdk/dc.mjs')).href}?cache=${n}`)).dc;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-kit-cache-'));
  vi.stubEnv('DC_DATA_DIR', dir);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe('dc.cache', () => {
  it('fresh within ttl, refetched after, one fetch in flight per key, written atomically', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const dc = await freshDc();
    let i = 0;
    const fetcher = vi.fn(async () => ({ i: ++i }));
    const [a, b] = await Promise.all([dc.cache('sum', 60, fetcher), dc.cache('sum', 60, fetcher)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ data: { i: 1 }, fetchedAt: 1_000_000, stale: false });
    expect(b.data).toEqual({ i: 1 });
    expect((await dc.cache('sum', 60, fetcher)).data).toEqual({ i: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.setSystemTime(1_000_000 + 61_000);
    expect((await dc.cache('sum', 60, fetcher)).data).toEqual({ i: 2 });
    expect(readdirSync(join(dir, 'cache'))).toEqual(['sum.json']); // no temp file left
  });

  it('serves the old copy stale on error and on a fetcher that never settles, holds it 30 s, then tries again', async () => {
    vi.useFakeTimers({ now: 2_000_000, toFake: ['Date'] });
    const dc = await freshDc();
    await dc.cache('rates', 1, async () => [1]);
    vi.setSystemTime(2_000_000 + 5_000);
    const boom = vi.fn(async () => { throw new Error('api down'); });
    expect(await dc.cache('rates', 1, boom)).toMatchObject({ data: [1], stale: true });
    expect(boom).toHaveBeenCalledTimes(1);
    expect(await dc.cache('rates', 1, boom)).toMatchObject({ stale: true });
    expect(boom).toHaveBeenCalledTimes(1); // held for 30 s
    vi.setSystemTime(2_000_000 + 5_000 + 31_000);
    vi.useRealTimers();
    const t0 = Date.now();
    const never = vi.fn(() => new Promise(() => {}));
    expect(await dc.cache('rates', 1, never, { timeoutMs: 50 })).toMatchObject({ data: [1], stale: true });
    expect(never).toHaveBeenCalledTimes(1);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it('with no old copy throws cache_fetch_failed or timeout and frees the slot', async () => {
    const dc = await freshDc();
    await expect(dc.cache('x', 10, async () => { throw new Error('nope'); })).rejects.toMatchObject({ code: 'cache_fetch_failed' });
    await expect(dc.cache('y', 10, () => new Promise(() => {}), { timeoutMs: 30 })).rejects.toMatchObject({ code: 'timeout' });
    await expect(dc.cache('y', 10, async () => 'ok')).resolves.toMatchObject({ data: 'ok' }); // the slot is free
  });

  it('a corrupt file is a miss; a bad key is refused', async () => {
    const dc = await freshDc();
    mkdirSync(join(dir, 'cache'), { recursive: true });
    writeFileSync(join(dir, 'cache', 'c.json'), '{not json');
    expect((await dc.cache('c', 60, async () => 'fresh')).data).toBe('fresh');
    expect(JSON.parse(readFileSync(join(dir, 'cache', 'c.json'), 'utf-8')).data).toBe('fresh');
    for (const bad of ['../x', 'A', '', 'a'.repeat(65), 'a/b', 'a.b']) {
      await expect(dc.cache(bad, 1, async () => 1), bad).rejects.toMatchObject({ code: 'bad_key' });
    }
    expect(existsSync(join(dir, 'x'))).toBe(false);
  });

  it('stale: false never serves the old copy; a copy that cannot be written still returns the answer', async () => {
    vi.useFakeTimers({ now: 3_000_000, toFake: ['Date'] });
    const dc = await freshDc();
    await dc.cache('fx', 1, async () => 30);
    vi.setSystemTime(3_000_000 + 5_000);
    await expect(dc.cache('fx', 1, async () => { throw new Error('down'); }, { stale: false })).rejects.toMatchObject({ code: 'cache_fetch_failed' });
    // the cache folder is a file: the write fails, the fetched value is still the answer
    writeFileSync(join(dir, 'blocked'), 'x');
    vi.stubEnv('DC_DATA_DIR', join(dir, 'blocked'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(dc.cache('ok', 60, async () => 'fresh')).resolves.toMatchObject({ data: 'fresh', stale: false });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('dc.page: a cursor past the end is the end, never page one again', async () => {
    const dc = await freshDc();
    const rows = Array.from({ length: 10 }, (_, i) => ({ id: i }));
    expect(dc.page(rows, { cursor: '50', limit: 5 })).toEqual({ items: [], next: null, total: 10 });
    expect(dc.page(rows, { cursor: 'x', limit: 5 }).items[0]).toEqual({ id: 0 });
  });

  it('the page import never touches node:fs: it is loaded inside the call', () => {
    const src = readFileSync(resolve('src/lib/apps/sdk/dc.mjs'), 'utf-8');
    expect(src).not.toMatch(/^import .*node:/m);
    expect(src).toContain("await import('node:fs/promises')");
  });
});
