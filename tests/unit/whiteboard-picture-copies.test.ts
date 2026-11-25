import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  copiesDir, planSmallCopy, pngIsOpaque, readSmallCopy, resetCopiesForTests, settleCopiesForTests,
  COPY_RETRY_MS, smallCopyFor, SMALL_EDGE, type CopyExec,
} from '../../src/lib/whiteboards/picture-copies.js';

const u16be = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u32be = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const ascii = (s: string) => [...Buffer.from(s, 'ascii')];
const chunk = (type: string, body: number[]) => [...u32be(body.length), ...ascii(type), ...body, 0, 0, 0, 0];

/** A PNG header: IHDR with the colour type, then the given chunks, then IDAT. */
const png = (w: number, h: number, colorType: number, extra: number[][] = []) => Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ...chunk('IHDR', [...u32be(w), ...u32be(h), 8, colorType, 0, 0, 0]),
  ...extra.flat(),
  ...chunk('IDAT', [1, 2, 3]),
]);
const jpeg = (w: number, h: number) => Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, ...u16be(6), ...ascii('JFIF'),
  0xff, 0xc0, ...u16be(17), 8, ...u16be(h), ...u16be(w), 3, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);
const gif = Buffer.from([...ascii('GIF89a'), 0x40, 0x06, 0x40, 0x06, 0, 0, 0]);

describe('picture copies: which pictures get one', () => {
  it('an RGB PNG with no tRNS is opaque; alpha colour types and tRNS are not', () => {
    expect(pngIsOpaque(png(2000, 1000, 2))).toBe(true);
    expect(pngIsOpaque(png(2000, 1000, 6))).toBe(false);
    expect(pngIsOpaque(png(2000, 1000, 4))).toBe(false);
    expect(pngIsOpaque(png(2000, 1000, 3, [chunk('tRNS', [0])]))).toBe(false);
    expect(pngIsOpaque(png(2000, 1000, 3, [chunk('PLTE', [0, 0, 0])]))).toBe(true);
    expect(pngIsOpaque(Buffer.from([0x89, 0x50]))).toBe(false);
  });

  it('plans JPEG for an opaque picture, PNG for one with transparency, keeping the original size', () => {
    expect(planSmallCopy(png(2400, 1200, 2), 'image/png')).toEqual({ format: 'jpeg', width: 2400, height: 1200 });
    expect(planSmallCopy(png(2400, 1200, 6), 'image/png')).toEqual({ format: 'png', width: 2400, height: 1200 });
    expect(planSmallCopy(jpeg(3000, 2000), 'image/jpeg')).toEqual({ format: 'jpeg', width: 3000, height: 2000 });
  });

  it('no copy for a picture no larger than a copy, for GIF and WebP, or an unreadable size', () => {
    expect(planSmallCopy(png(SMALL_EDGE, 400, 2), 'image/png')).toBeNull();
    expect(planSmallCopy(gif, 'image/gif')).toBeNull();
    expect(planSmallCopy(png(4000, 4000, 2), 'image/webp')).toBeNull();
    expect(planSmallCopy(Buffer.from([1, 2, 3]), 'image/png')).toBeNull();
  });
});

describe('picture copies: made in the background, served once ready', () => {
  let home: string;
  let board: string;
  let calls: string[][];
  const fakeSips: CopyExec = async (_cmd, args) => {
    calls.push(args);
    writeFileSync(args[args.length - 1]!, 'small-bytes');
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dc-pic-'));
    board = mkdtempSync(join(tmpdir(), 'dc-pic-'));
    calls = [];
    resetCopiesForTests();
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(board, { recursive: true, force: true });
  });

  it('first ask is pending and queues one copy; once made the copy is served with the original size', async () => {
    const file = join(board, 'a.png');
    writeFileSync(file, png(2400, 1200, 2));
    const first = smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true });
    expect(first.kind).toBe('pending');
    // Asking again while it is made does not queue a second copy.
    smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true });
    await settleCopiesForTests();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(expect.arrayContaining(['-Z', String(SMALL_EDGE), 'jpeg', file]));
    const ready = smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true });
    expect(ready).toMatchObject({ kind: 'small', mimeType: 'image/jpeg', width: 2400, height: 1200, tag: first.tag });
    if (ready.kind !== 'small') throw new Error('not small');
    expect(ready.file.startsWith(copiesDir(home))).toBe(true);
    expect(readSmallCopy(ready.file)?.toString()).toBe('small-bytes');
    // No half-written temp file is left behind.
    expect(readdirSync(copiesDir(home)).filter((n) => n.startsWith('.'))).toEqual([]);
  });

  it('a small picture, a GIF, or a machine without sips gets no copy and nothing runs', async () => {
    const small = join(board, 's.png');
    writeFileSync(small, png(600, 400, 2));
    const g = join(board, 'g.gif');
    writeFileSync(g, gif);
    const big = join(board, 'b.png');
    writeFileSync(big, png(2400, 1200, 2));
    expect(smallCopyFor({ file: small, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true }).kind).toBe('none');
    expect(smallCopyFor({ file: g, mimeType: 'image/gif' }, { home, exec: fakeSips, canMake: true }).kind).toBe('none');
    expect(smallCopyFor({ file: big, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: false }).kind).toBe('none');
    await settleCopiesForTests();
    expect(calls).toEqual([]);
  });

  it('a changed file gets a new key, so the old copy is never served for it', async () => {
    const file = join(board, 'a.png');
    writeFileSync(file, png(2400, 1200, 2));
    const first = smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true });
    await settleCopiesForTests();
    expect(smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true }).kind).toBe('small');
    writeFileSync(file, png(3000, 1500, 2));
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const changed = smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true });
    expect(changed.kind).toBe('pending');
    expect(changed.tag).not.toBe(first.tag);
    await settleCopiesForTests();
    expect(smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true })).toMatchObject({ kind: 'small', width: 3000 });
  });

  it('a copy that fails serves the original, and is tried again only after COPY_RETRY_MS', async () => {
    const file = join(board, 'a.png');
    writeFileSync(file, png(2400, 1200, 2));
    const failing: CopyExec = async (_c, args) => { calls.push(args); throw new Error('sips broke'); };
    expect(smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: failing, canMake: true }).kind).toBe('pending');
    await settleCopiesForTests();
    expect(smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: failing, canMake: true }).kind).toBe('none');
    await settleCopiesForTests();
    expect(calls).toHaveLength(1);
    const later = Date.now() + COPY_RETRY_MS + 1;
    expect(smallCopyFor({ file, mimeType: 'image/png' }, { home, exec: failing, canMake: true, now: later }).kind).toBe('pending');
    await settleCopiesForTests();
    expect(calls).toHaveLength(2);
  });

  it('a missing picture is none, not a throw', () => {
    expect(smallCopyFor({ file: join(board, 'gone.png'), mimeType: 'image/png' }, { home, exec: fakeSips, canMake: true }).kind).toBe('none');
  });
});
