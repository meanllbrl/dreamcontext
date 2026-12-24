import { deflateSync, inflateSync } from 'node:zlib';

/**
 * Just enough PNG for app icons, with nothing but zlib (`apps new` and the Dock must work on any
 * install): read a PNG into RGBA, write RGBA back, and put a full-bleed icon into
 * the one rounded tile every surface draws (app-paylasim-magaza r2, "Tek maske, her yerde").
 */

export interface Rgba { width: number; height: number; data: Buffer }

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_SIDE = 4096;

/** Width and height from the IHDR, without decoding; null when it is not a PNG. */
export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(SIG) || buf.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Where each Adam7 pass starts and how it steps: left, top, dx, dy. */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

/** RGBA pixels of a PNG; null for what this reader does not handle (broken, huge, under 8 bit). */
export function decodePng(buf: Buffer): Rgba | null {
  try {
    const size = pngSize(buf);
    if (!size || !size.width || !size.height || size.width > MAX_SIDE || size.height > MAX_SIDE) return null;
    let depth = 0, color = 0, interlace = 0;
    let palette: Buffer | null = null;
    let trns: Buffer | null = null;
    const idat: Buffer[] = [];
    let i = 8;
    while (i + 8 <= buf.length) {
      const len = buf.readUInt32BE(i);
      const type = buf.subarray(i + 4, i + 8).toString('latin1');
      const body = buf.subarray(i + 8, i + 8 + len);
      if (type === 'IHDR') { depth = body[8]; color = body[9]; interlace = body[12]; }
      else if (type === 'PLTE') palette = body;
      else if (type === 'tRNS') trns = body;
      else if (type === 'IDAT') idat.push(body);
      else if (type === 'IEND') break;
      i += 12 + len;
    }
    if (interlace > 1 || ![8, 16].includes(depth) && !(color === 3 && depth === 8)) return null;
    const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color];
    if (!channels || (color === 3 && !palette)) return null;
    const bpp = channels * (depth / 8);
    const { width, height } = size;
    const raw = inflateSync(Buffer.concat(idat));
    const out = Buffer.alloc(width * height * 4);
    let pos = 0;
    // A plain picture is one pass; an interlaced one is seven smaller pictures, each filtered alone.
    for (const [left, top, dx, dy] of interlace ? ADAM7 : [[0, 0, 1, 1]]) {
      const w = Math.ceil((width - left) / dx);
      const h = Math.ceil((height - top) / dy);
      if (w <= 0 || h <= 0) continue;
      const stride = w * bpp;
      if (raw.length < pos + (stride + 1) * h) return null;
      const cur = Buffer.alloc(stride);
      const prev = Buffer.alloc(stride);
      for (let y = 0; y < h; y++, pos += stride + 1) {
        const f = raw[pos];
        const row = raw.subarray(pos + 1, pos + 1 + stride);
        for (let x = 0; x < stride; x++) {
          const a = x >= bpp ? cur[x - bpp] : 0;
          const b = prev[x];
          const c = x >= bpp ? prev[x - bpp] : 0;
          const v = row[x];
          cur[x] = (f === 0 ? v : f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 0xff;
        }
        for (let x = 0; x < w; x++) {
          const s = (k: number) => cur[(x * channels + k) * (depth / 8)];
          const o = ((top + y * dy) * width + left + x * dx) * 4;
          if (color === 3) {
            const p = cur[x];
            out[o] = palette![p * 3]; out[o + 1] = palette![p * 3 + 1]; out[o + 2] = palette![p * 3 + 2];
            out[o + 3] = trns && p < trns.length ? trns[p] : 255;
          } else if (color === 0 || color === 4) {
            out[o] = out[o + 1] = out[o + 2] = s(0);
            out[o + 3] = color === 4 ? s(1) : 255;
          } else {
            out[o] = s(0); out[o + 1] = s(1); out[o + 2] = s(2);
            out[o + 3] = color === 6 ? s(3) : 255;
          }
        }
        cur.copy(prev);
      }
    }
    return { width, height, data: out };
  } catch {
    return null;
  }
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

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const tb = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tb, body])));
  return Buffer.concat([len, tb, body, crc]);
}

export function encodePng(img: Rgba): Buffer {
  const row = img.width * 4 + 1;
  const raw = Buffer.alloc(row * img.height);
  for (let y = 0; y < img.height; y++) img.data.copy(raw, y * row + 1, y * img.width * 4, (y + 1) * img.width * 4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(img.width, 0);
  header.writeUInt32BE(img.height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([SIG, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Does the picture draw its own tile (its four corners see through)? */
export function cornersTransparent(img: Rgba): boolean {
  const at = (x: number, y: number) => img.data[(y * img.width + x) * 4 + 3];
  const w = img.width - 1;
  const h = img.height - 1;
  return [at(0, 0), at(w, 0), at(0, h), at(w, h)].every((a) => a < 16);
}

// The macOS app-icon grid, the same one the default letter uses: an 824 px tile in a 1024 canvas,
// corners rounded at 185 px (22.4 % of the tile, the radius every dashboard surface draws).
const SIDE = 1024;
const TILE = 824;
const RADIUS = 185;
// How much of its bounding box a picture's outline fills to count as a tile (a rounded one: 96 %, a circle: 79 %).
const TILE_COVERAGE = 0.85;
// How far from square that bounding box may be.
const SQUARE_SLACK = 0.05;
// How many pixels past its empty part a corner's soft rim reaches.
const RIM_STEPS = 2;
// What shows behind a see-through logo: white, or this dark under one whose visible pixels are light.
const LIGHT_GROUND = [255, 255, 255];
const DARK_GROUND = [28, 28, 30];
const LIGHT_LOGO_LUMINANCE = 0.5;

/** The ground this picture reads on, from the relative luminance of what it shows (alpha-weighted). */
function groundFor({ data }: Rgba): number[] {
  const linear = (v: number) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  let sum = 0, weight = 0;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (!a) continue;
    sum += a * (0.2126 * linear(data[i]) + 0.7152 * linear(data[i + 1]) + 0.0722 * linear(data[i + 2]));
    weight += a;
  }
  return weight && sum / weight > LIGHT_LOGO_LUMINANCE ? DARK_GROUND : LIGHT_GROUND;
}

/**
 * A full-bleed square icon placed in the rounded tile, as a 1024 PNG. An icon that already draws
 * its own tile (transparent corners) is returned as null: it is used as it is.
 */
export function maskToTile(img: Rgba): Buffer | null {
  if (cornersTransparent(img)) return null;
  const out = Buffer.alloc(SIDE * SIDE * 4);
  const off = (SIDE - TILE) / 2;
  const half = TILE / 2 - RADIUS;
  const sx = img.width / TILE;
  const sy = img.height / TILE;
  const px = (x: number, y: number, k: number) => img.data[(Math.min(img.height - 1, Math.max(0, y)) * img.width + Math.min(img.width - 1, Math.max(0, x))) * 4 + k];
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const qx = Math.abs(x + 0.5 - SIDE / 2) - half;
      const qy = Math.abs(y + 0.5 - SIDE / 2) - half;
      const edge = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - RADIUS;
      const cover = Math.max(0, Math.min(1, 0.5 - edge));
      if (cover === 0) continue;
      // Bilinear from the source square.
      const fx = (x - off + 0.5) * sx - 0.5;
      const fy = (y - off + 0.5) * sy - 0.5;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const o = (y * SIDE + x) * 4;
      for (let k = 0; k < 4; k++) {
        const v = px(x0, y0, k) * (1 - tx) * (1 - ty) + px(x0 + 1, y0, k) * tx * (1 - ty) + px(x0, y0 + 1, k) * (1 - tx) * ty + px(x0 + 1, y0 + 1, k) * tx * ty;
        out[o + k] = Math.round(k === 3 ? v * cover : v);
      }
    }
  }
  return encodePng({ width: SIDE, height: SIDE, data: out });
}

/**
 * The home-screen icon iOS gets: opaque to its edges, `size` x `size`. iOS rounds it itself and
 * paints every see-through pixel black, so an icon that draws its own tile (the default letter:
 * a rounded tile with a margin) came out inside a black frame. A tile is cut to its edges and its
 * corners take their row's edge colour, a hole inside it shows the ground; a free shape goes onto
 * the ground uncut. The ground is white, or dark under a light logo. Null when the picture is
 * opaque already (or unreadable): it is served as it is.
 */
export function opaqueIcon(png: Buffer, size: number): Buffer | null {
  const img = decodePng(png);
  if (!img) return null;
  const { width, height, data } = img;
  let clear = false, solid = 0, left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = data[(y * width + x) * 4 + 3];
      if (a < 255) clear = true;
      if (a < 128) continue;
      if (a >= 250) solid++;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  if (!clear) return null;
  const ground = groundFor(img);
  // A tile is about square and filled to its outline. A bar or a wide band is a free shape.
  const bw = right - left + 1, bh = bottom - top + 1;
  const square = right >= 0 && Math.abs(bw - bh) <= SQUARE_SLACK * Math.max(bw, bh);
  let w = bw, h = bh;
  const alpha = (x: number, y: number) => data[((y + top) * width + x + left) * 4 + 3];
  /** The pixels under `under` alpha that hang together with `seeds`, then `rim` soft steps further. */
  const spread = (seeds: Array<[number, number]>, under: number, rim: number) => {
    const marked = new Uint8Array(w * h);
    const list: number[] = [];
    const reach = (x: number, y: number, limit: number) => {
      if (x < 0 || y < 0 || x >= w || y >= h || marked[y * w + x] || alpha(x, y) >= limit) return;
      marked[y * w + x] = 1;
      list.push(y * w + x);
    };
    const around = (i: number, limit: number) => {
      const x = i % w, y = (i - x) / w;
      reach(x - 1, y, limit); reach(x + 1, y, limit); reach(x, y - 1, limit); reach(x, y + 1, limit);
    };
    for (const [x, y] of seeds) reach(x, y, under);
    for (let k = 0; k < list.length; k++) around(list[k], under);
    for (let step = 0; step < rim; step++) {
      for (let k = 0, n = list.length; k < n; k++) around(list[k], 250);
    }
    return marked;
  };
  let tile = false;
  if (square) {
    const border: Array<[number, number]> = [];
    for (let x = 0; x < w; x++) border.push([x, 0], [x, h - 1]);
    for (let y = 0; y < h; y++) border.push([0, y], [w - 1, y]);
    const open = spread(border, 128, 0);
    // A hole the outline closes around is part of the tile, however big its glyph.
    let holes = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (alpha(x, y) < 128 && !open[y * w + x]) holes++;
    tile = (solid + holes) / (w * h) >= TILE_COVERAGE;
  }
  // A free shape is not cut: the whole picture goes onto the ground.
  if (!tile) { left = 0; top = 0; w = width; h = height; }
  // The tile's rounded corners, and their soft rim: only these take the tile's colour. A cut-out
  // that runs off an edge is part of the logo and shows the ground.
  const outside = tile ? spread([[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]], 128, RIM_STEPS) : null;
  const flat = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < h; y++) {
    const at = (x: number) => ((y + top) * width + x + left) * 4;
    let first = 0, last = w - 1;
    if (tile) {
      while (first < w - 1 && alpha(first, y) < 250) first++;
      while (last > first && alpha(last, y) < 250) last--;
      // A row with no solid pixel (the tile's antialiased rim): its most solid one, never an empty one.
      if (alpha(first, y) < 250) {
        first = 0;
        for (let x = 1; x < w; x++) if (alpha(x, y) > alpha(first, y)) first = x;
        last = first;
      }
    }
    for (let x = 0; x < w; x++) {
      const from = outside?.[y * w + x] ? at(x < w / 2 ? first : last) : -1;
      // A tile's own soft straight edge keeps its colour: mixed with the ground it drew a faint line.
      const softEdge = tile && from < 0 && alpha(x, y) >= 128 && Math.min(x, y, w - 1 - x, h - 1 - y) < RIM_STEPS;
      const a = softEdge ? 1 : alpha(x, y) / 255;
      for (let k = 0; k < 3; k++) {
        const below = from < 0 ? ground[k] : data[from + k];
        flat[(y * w + x) * 4 + k] = Math.round(data[at(x) + k] * a + below * (1 - a));
      }
    }
  }
  // Area average down (nearest when the source is smaller).
  const out = Buffer.alloc(size * size * 4, 255);
  for (let y = 0; y < size; y++) {
    const y0 = Math.floor((y * h) / size), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / size));
    for (let x = 0; x < size; x++) {
      const x0 = Math.floor((x * w) / size), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / size));
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) sum += flat[(sy * w + sx) * 4 + k];
        out[(y * size + x) * 4 + k] = Math.round(sum / ((y1 - y0) * (x1 - x0)));
      }
    }
  }
  return encodePng({ width: size, height: size, data: out });
}
