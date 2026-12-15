/**
 * The agents widget's round faces (plan threads-sohbet-listesi C3, AC3): a sips BMP becomes a
 * square PNG whose corners are real transparency and whose centre is opaque; a see-through logo is
 * laid on white; the source is found and checked by the same resolvers as every Home Screen picture
 * (an SVG, an oversize picture or a logo symlinked out of the project is null). `sips` is stubbed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';
import { decodeBmp, encodePng, roundPngFromBmp, roundSquare } from '../../src/server/apps/round-png.js';
import { roundFaceImage, setThreadsImageDepsForTests, threadsImgDir } from '../../src/server/apps/threads-widget-images.js';

/** A 24-bit BI_RGB BMP of w x h (bottom-up when `up`), every pixel `rgb`. */
function bmp24(w: number, h: number, rgb: [number, number, number], up = true): Buffer {
  const stride = Math.ceil((w * 24) / 32) * 4;
  const b = Buffer.alloc(54 + stride * h);
  b.write('BM', 0, 'latin1'); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18); b.writeInt32LE(up ? h : -h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(0, 30);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = 54 + y * stride + x * 3; b[o] = rgb[2]; b[o + 1] = rgb[1]; b[o + 2] = rgb[0]; }
  return b;
}

/** A 32-bit BI_BITFIELDS BMP with a V5 header (what sips writes for a picture with alpha). */
function bmp32(w: number, h: number, rgba: [number, number, number, number]): Buffer {
  const hs = 124;
  const at = 14 + hs;
  const b = Buffer.alloc(at + w * h * 4);
  b.write('BM', 0, 'latin1'); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(at, 10); b.writeUInt32LE(hs, 14);
  b.writeInt32LE(w, 18); b.writeInt32LE(-h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(32, 28); b.writeUInt32LE(3, 30);
  b.writeUInt32LE(0x00ff0000, 54); b.writeUInt32LE(0x0000ff00, 58); b.writeUInt32LE(0x000000ff, 62); b.writeUInt32LE(0xff000000, 66);
  for (let i = 0; i < w * h; i++) { const o = at + i * 4; b[o] = rgba[2]; b[o + 1] = rgba[1]; b[o + 2] = rgba[0]; b[o + 3] = rgba[3]; }
  return b;
}

/** A PNG's RGBA pixels back (filters undone), to read its corners and centre. */
function readPng(png: Buffer): { w: number; h: number; px: Buffer } {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  let o = 8; let w = 0; let h = 0; const idat: Buffer[] = [];
  while (o < png.length) {
    const len = png.readUInt32BE(o); const type = png.toString('latin1', o + 4, o + 8); const data = png.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); expect(data[8]).toBe(8); expect(data[9]).toBe(6); }
    if (type === 'IDAT') idat.push(data);
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * 4; const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= 4 ? px[y * stride + i - 4] : 0; const b = y > 0 ? px[(y - 1) * stride + i] : 0; const c = y > 0 && i >= 4 ? px[(y - 1) * stride + i - 4] : 0;
      const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      px[y * stride + i] = (x + pred) & 255;
    }
  }
  return { w, h, px };
}
const alphaAt = (img: { w: number; px: Buffer }, x: number, y: number) => img.px[(y * img.w + x) * 4 + 3];
const rgbAt = (img: { w: number; px: Buffer }, x: number, y: number) => [0, 1, 2].map((i) => img.px[(y * img.w + x) * 4 + i]);

describe('C3: a round face picture', () => {
  it('AC3: the four corners are transparent and the centre is opaque, in the photo\'s colour', () => {
    const png = roundPngFromBmp(bmp24(150, 104, [200, 40, 30]))!;
    const img = readPng(png);
    expect([img.w, img.h]).toEqual([104, 104]);
    for (const [x, y] of [[0, 0], [103, 0], [0, 103], [103, 103]]) expect(alphaAt(img, x, y)).toBe(0);
    expect(alphaAt(img, 52, 52)).toBe(255);
    expect(rgbAt(img, 52, 52)).toEqual([200, 40, 30]);
  });

  it('a top-down BMP reads the same; a see-through logo is laid on white', () => {
    expect(decodeBmp(bmp24(4, 4, [1, 2, 3], false))!.px.subarray(0, 4)).toEqual(Buffer.from([1, 2, 3, 255]));
    const logo = readPng(encodePng(roundSquare(decodeBmp(bmp32(20, 20, [0, 0, 0, 0]))!)));
    expect(rgbAt(logo, 10, 10)).toEqual([255, 255, 255]);
    expect(alphaAt(logo, 10, 10)).toBe(255);
    expect(alphaAt(logo, 0, 0)).toBe(0);
  });

  it('anything sips would not write is null', () => {
    expect(decodeBmp(Buffer.from('not a bmp at all, just some words here to pass fifty four bytes'))).toBeNull();
    const bad = bmp24(4, 4, [0, 0, 0]); bad.writeUInt16LE(8, 28);
    expect(decodeBmp(bad)).toBeNull();
    const huge = bmp24(4, 4, [0, 0, 0]); huge.writeInt32LE(100_000, 18);
    expect(decodeBmp(huge)).toBeNull();
  });
});

describe('C3: roundFaceImage finds and checks the source like every Home Screen picture', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
  let tmp: string; let home: string; let cr: string; let dims: { w: number; h: number } | null; let made: number;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'dc-round-'));
    home = join(tmp, 'home'); mkdirSync(home, { recursive: true });
    cr = join(tmp, 'proj', '_dream_context'); mkdirSync(join(cr, 'assets'), { recursive: true });
    dims = { w: 300, h: 200 }; made = 0;
    setThreadsImageDepsForTests({
      home: () => home,
      dims: async () => dims,
      toBmp: async (_in, out, px, d) => { made++; writeFileSync(out, bmp24(Math.round((px * d.w) / d.h), px, [10, 120, 200])); return true; },
    });
  });
  afterEach(() => { setThreadsImageDepsForTests(null); rmSync(tmp, { recursive: true, force: true }); });

  it('a real logo becomes a round PNG data URI, cached on the second ask', async () => {
    writeFileSync(join(cr, 'assets', 'logo.png'), PNG);
    const a = await roundFaceImage({ kind: 'logo', contextRoot: cr });
    expect(a).toMatch(/^data:image\/png;base64,/);
    const img = readPng(Buffer.from(a!.slice(22), 'base64'));
    expect(alphaAt(img, 0, 0)).toBe(0);
    expect(alphaAt(img, 52, 52)).toBe(255);
    expect(await roundFaceImage({ kind: 'logo', contextRoot: cr })).toBe(a);
    expect(made).toBe(1);
    expect(readdirSync(threadsImgDir(home)).filter((f) => f.endsWith('.png'))).toHaveLength(1);
  });

  it('AC3: an SVG, an oversize picture or a logo symlinked out of the project is null', async () => {
    writeFileSync(join(cr, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(await roundFaceImage({ kind: 'logo', contextRoot: cr })).toBeNull();
    rmSync(join(cr, 'assets', 'logo.svg'));
    writeFileSync(join(cr, 'assets', 'logo.png'), PNG);
    dims = { w: 20_000, h: 300 };
    expect(await roundFaceImage({ kind: 'logo', contextRoot: cr })).toBeNull();
    rmSync(join(cr, 'assets', 'logo.png'));
    dims = { w: 300, h: 300 };
    const outside = join(tmp, 'outside.png');
    writeFileSync(outside, PNG);
    symlinkSync(outside, join(cr, 'assets', 'logo.png'));
    expect(await roundFaceImage({ kind: 'logo', contextRoot: cr })).toBeNull();
    expect(await roundFaceImage({ kind: 'photo', contextRoot: cr, slug: 'nobody' })).toBeNull();
    expect(made).toBe(0);
  });
});
