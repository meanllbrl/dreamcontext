/**
 * A round face picture (plan threads-sohbet-listesi C3, D6), pure: a BMP that macOS `sips` wrote
 * becomes a square PNG whose corners are REAL transparency, so the Home Screen widget draws it on
 * any background, dark or light, with no colour baked in. A picture with its own transparency (a
 * project logo) is laid on white first, the look the app gives a logo face.
 *
 * Only what `sips -s format bmp` writes is read: uncompressed 24 or 32 bit (BI_RGB or BI_BITFIELDS
 * with its masks), top-down or bottom-up. Anything else is null. The PNG is written here with
 * `zlib` (no new dependency), each row filtered by the smallest-sum rule, so a photo stays small.
 */
import { deflateSync } from 'node:zlib';

export interface Rgba { w: number; h: number; px: Buffer }

/** The largest side read (a sips BMP made for a face is ~120 px; anything far past it is refused). */
const MAX_SIDE = 4096;

function maskShift(mask: number): { shift: number; bits: number } {
  if (!mask) return { shift: 0, bits: 0 };
  let shift = 0;
  while (((mask >>> shift) & 1) === 0 && shift < 32) shift++;
  let bits = 0;
  while (((mask >>> (shift + bits)) & 1) === 1 && shift + bits < 32) bits++;
  return { shift, bits };
}

/** A sips BMP as RGBA pixels, or null when it is not one this reads. */
export function decodeBmp(b: Buffer): Rgba | null {
  if (b.length < 54 || b.toString('latin1', 0, 2) !== 'BM') return null;
  const dataAt = b.readUInt32LE(10);
  const hsize = b.readUInt32LE(14);
  if (hsize < 40 || 14 + hsize > b.length) return null;
  const w = b.readInt32LE(18);
  const hRaw = b.readInt32LE(22);
  const bpp = b.readUInt16LE(28);
  const comp = b.readUInt32LE(30);
  const h = Math.abs(hRaw);
  if (w <= 0 || h <= 0 || w > MAX_SIDE || h > MAX_SIDE) return null;
  if (bpp !== 24 && bpp !== 32) return null;
  if (!(comp === 0 || (comp === 3 && bpp === 32))) return null;
  let masks = { r: 0x00ff0000, g: 0x0000ff00, b: 0x000000ff, a: bpp === 32 && comp === 3 ? 0xff000000 : 0 };
  if (comp === 3) {
    // V4/V5 headers carry the masks inside; a 40-byte header has them right after it.
    const at = hsize >= 56 ? 14 + 40 : 14 + hsize;
    if (at + 12 > b.length) return null;
    masks = { r: b.readUInt32LE(at), g: b.readUInt32LE(at + 4), b: b.readUInt32LE(at + 8), a: hsize >= 56 || at + 16 <= dataAt ? b.readUInt32LE(at + 12) : 0 };
  }
  const stride = Math.ceil((w * bpp) / 32) * 4;
  if (dataAt + stride * h > b.length) return null;
  const sh = { r: maskShift(masks.r), g: maskShift(masks.g), b: maskShift(masks.b), a: maskShift(masks.a) };
  const chan = (v: number, m: { shift: number; bits: number }, fallback: number) => {
    if (!m.bits) return fallback;
    const max = 2 ** m.bits - 1;
    return Math.round((((v >>> m.shift) & max) * 255) / max);
  };
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = dataAt + stride * (hRaw < 0 ? y : h - 1 - y);
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (bpp === 24 && comp === 0) {
        const p = row + x * 3;
        px[o] = b[p + 2]; px[o + 1] = b[p + 1]; px[o + 2] = b[p]; px[o + 3] = 255;
      } else {
        const v = b.readUInt32LE(row + x * 4);
        if (comp === 0) { px[o] = (v >>> 16) & 255; px[o + 1] = (v >>> 8) & 255; px[o + 2] = v & 255; px[o + 3] = 255; }
        else { px[o] = chan(v, sh.r, 0); px[o + 1] = chan(v, sh.g, 0); px[o + 2] = chan(v, sh.b, 0); px[o + 3] = chan(v, sh.a, 255); }
      }
    }
  }
  return { w, h, px };
}

/**
 * The centre square of a picture, laid on white where it is see-through, with everything outside
 * its inscribed circle made transparent (the edge anti-aliased over one pixel).
 */
export function roundSquare(img: Rgba): Rgba {
  const s = Math.min(img.w, img.h);
  const ox = Math.floor((img.w - s) / 2);
  const oy = Math.floor((img.h - s) / 2);
  const px = Buffer.alloc(s * s * 4);
  const c = s / 2;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const i = ((y + oy) * img.w + (x + ox)) * 4;
      const o = (y * s + x) * 4;
      const a = img.px[i + 3] / 255;
      // Over white: a logo's clear parts read as its white disc.
      px[o] = Math.round(img.px[i] * a + 255 * (1 - a));
      px[o + 1] = Math.round(img.px[i + 1] * a + 255 * (1 - a));
      px[o + 2] = Math.round(img.px[i + 2] * a + 255 * (1 - a));
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      const cover = Math.max(0, Math.min(1, c - d + 0.5));
      px[o + 3] = Math.round(cover * 255);
    }
  }
  return { w: s, h: s, px };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(parts: Buffer[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC_TABLE[(c ^ p[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32([t, data]));
  return Buffer.concat([len, t, data, crc]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** RGBA pixels as a PNG (8-bit RGBA, each row's filter picked by the smallest absolute sum). */
export function encodePng(img: Rgba): Buffer {
  const { w, h, px } = img;
  const stride = w * 4;
  const out = Buffer.alloc((stride + 1) * h);
  const cand = Array.from({ length: 5 }, () => Buffer.alloc(stride));
  for (let y = 0; y < h; y++) {
    const cur = px.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? px.subarray((y - 1) * stride, y * stride) : null;
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const o = cand[f];
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? cur[i - 4] : 0;
        const b = prev ? prev[i] : 0;
        const c = prev && i >= 4 ? prev[i - 4] : 0;
        const v = f === 0 ? cur[i] : f === 1 ? cur[i] - a : f === 2 ? cur[i] - b : f === 3 ? cur[i] - ((a + b) >> 1) : cur[i] - paeth(a, b, c);
        o[i] = v & 255;
        sum += o[i] < 128 ? o[i] : 256 - o[i];
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    out[y * (stride + 1)] = best;
    cand[best].copy(out, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(out, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A sips BMP as a round PNG, or null. */
export function roundPngFromBmp(bmp: Buffer): Buffer | null {
  const img = decodeBmp(bmp);
  return img ? encodePng(roundSquare(img)) : null;
}
