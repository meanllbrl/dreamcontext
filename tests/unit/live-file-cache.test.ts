import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, utimesSync, statSync, mkdirSync, openSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  readFileCached, readFileCachedSync, listDirCached, listDirCachedSync, hashFileCached,
  FileCacheRefused, resetFileCacheForTests, fileCacheStats, FILE_CACHE_MAX_FILE_BYTES,
} from '../../src/lib/live-data/file-cache.js';
import { aged } from '../helpers/aged.js';

// Plan canli-veri-katmani C1: a file is read again only when its lstat stamp changed.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-file-cache-'));
  resetFileCacheForTests();
});
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

const parseJson = (t: string): unknown => JSON.parse(t);

describe('readFileCached', () => {
  it('reads once while the file is unchanged, again after it changes', async () => {
    const p = join(dir, 'a.json');
    writeFileSync(p, '{"n":1}');
    aged(p);
    expect(await readFileCached(p, 'json', parseJson)).toEqual({ n: 1 });
    expect(await readFileCached(p, 'json', parseJson)).toEqual({ n: 1 });
    expect(fileCacheStats().reads).toBe(1);
    writeFileSync(p, '{"n":22}');
    expect(await readFileCached(p, 'json', parseJson)).toEqual({ n: 22 });
    expect(fileCacheStats().reads).toBe(2);
  });

  it('sees a same-size in-place rewrite once the mtime moves', async () => {
    const p = join(dir, 'b.json');
    writeFileSync(p, '{"n":1}');
    aged(p);
    const t0 = statSync(p).mtime;
    expect(await readFileCached(p, 'json', parseJson)).toEqual({ n: 1 });
    const fd = openSync(p, 'r+');
    writeSync(fd, '{"n":2}', 0);
    closeSync(fd);
    utimesSync(p, t0, new Date(t0.getTime() + 5000));
    expect(await readFileCached(p, 'json', parseJson)).toEqual({ n: 2 });
  });

  it('keys by kind: two parses of one file never share a value', async () => {
    const p = join(dir, 'c.txt');
    writeFileSync(p, 'abc');
    expect(await readFileCached(p, 'len', (t) => t.length)).toBe(3);
    expect(await readFileCached(p, 'upper', (t) => t.toUpperCase())).toBe('ABC');
  });

  it('refuses a symbolic link, sync and async', async () => {
    const real = join(dir, 'real.json');
    writeFileSync(real, '{}');
    const link = join(dir, 'link.json');
    symlinkSync(real, link);
    await expect(readFileCached(link, 'json', parseJson)).rejects.toBeInstanceOf(FileCacheRefused);
    expect(() => readFileCachedSync(link, 'json', parseJson)).toThrow(FileCacheRefused);
  });

  it('passes ENOENT through and keeps nothing', async () => {
    await expect(readFileCached(join(dir, 'none'), 'json', parseJson)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fileCacheStats().entries).toBe(0);
  });

  it('never keeps a parse error: the next call parses again', async () => {
    const p = join(dir, 'bad.json');
    writeFileSync(p, '{bad');
    expect(() => readFileCachedSync(p, 'json', parseJson)).toThrow();
    expect(() => readFileCachedSync(p, 'json', parseJson)).toThrow();
    expect(fileCacheStats().reads).toBe(2);
    expect(fileCacheStats().entries).toBe(0);
  });

  it('does not keep a file over the per-file bound', () => {
    const p = join(dir, 'big.txt');
    writeFileSync(p, 'x'.repeat(FILE_CACHE_MAX_FILE_BYTES + 1));
    aged(p);
    readFileCachedSync(p, 'len', (t) => t.length);
    readFileCachedSync(p, 'len', (t) => t.length);
    expect(fileCacheStats().reads).toBe(2);
    expect(fileCacheStats().entries).toBe(0);
  });

  it('stays under its byte budget, least recently used out first', () => {
    const size = 3 * 1024 * 1024;
    const paths = Array.from({ length: 12 }, (_, i) => join(dir, `f${i}.txt`));
    for (const p of paths) { writeFileSync(p, 'y'.repeat(size)); aged(p); }
    for (const p of paths) readFileCachedSync(p, 'len', (t) => t.length);
    const s = fileCacheStats();
    expect(s.bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(s.entries).toBeLessThan(paths.length);
    // The newest is still kept, the oldest is gone.
    const before = fileCacheStats().reads;
    readFileCachedSync(paths[paths.length - 1], 'len', (t) => t.length);
    expect(fileCacheStats().reads).toBe(before);
    readFileCachedSync(paths[0], 'len', (t) => t.length);
    expect(fileCacheStats().reads).toBe(before + 1);
  });

  it('deep-freezes a kept value under the suite', () => {
    const p = join(dir, 'f.json');
    writeFileSync(p, '{"a":{"b":[1]}}');
    aged(p);
    const v = readFileCachedSync(p, 'json', parseJson) as { a: { b: number[] } };
    expect(Object.isFrozen(v.a.b)).toBe(true);
    expect(() => { v.a.b.push(2); }).toThrow();
  });
});

describe('listDirCached', () => {
  it('lists again only when the folder changed, with file types', async () => {
    writeFileSync(join(dir, 'x.txt'), '1');
    mkdirSync(join(dir, 'sub'));
    const old = new Date(Date.now() - 60_000);
    utimesSync(dir, old, old);
    const a = await listDirCached(dir);
    expect(a.map((d) => d.name).sort()).toEqual(['sub', 'x.txt']);
    expect(a.find((d) => d.name === 'sub')?.isDirectory).toBe(true);
    expect(listDirCachedSync(dir)).toBe(a);
    writeFileSync(join(dir, 'y.txt'), '2');
    const b = await listDirCached(dir);
    expect(b.map((d) => d.name).sort()).toEqual(['sub', 'x.txt', 'y.txt']);
  });

  it('never keeps a listing taken right after the folder changed: a name added in the same clock step moves no mtime', async () => {
    writeFileSync(join(dir, 'x.txt'), '1');
    const step = new Date();
    utimesSync(dir, step, step);
    // The clock stands still: a slow machine never moves the listing out of that step.
    vi.useFakeTimers({ toFake: ['Date'], now: step });
    await listDirCached(dir);
    listDirCachedSync(dir);
    expect(fileCacheStats()).toMatchObject({ entries: 0, reads: 2 });
  });

  it('refuses a folder that is a link', async () => {
    const real = join(dir, 'real');
    mkdirSync(real);
    const link = join(dir, 'ln');
    symlinkSync(real, link);
    await expect(listDirCached(link)).rejects.toBeInstanceOf(FileCacheRefused);
  });
});

describe('hashFileCached', () => {
  it('hashes once while unchanged and again after a change', () => {
    const p = join(dir, 'h.bin');
    writeFileSync(p, 'hello');
    aged(p);
    const h1 = hashFileCached(p);
    expect(h1).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    expect(hashFileCached(p)).toBe(h1);
    expect(fileCacheStats().reads).toBe(1);
    writeFileSync(p, 'hello!');
    expect(hashFileCached(p)).not.toBe(h1);
  });
});
