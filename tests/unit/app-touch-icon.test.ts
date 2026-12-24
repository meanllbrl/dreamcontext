import { describe, expect, it } from 'vitest';
import { crc32, deflateSync } from 'node:zlib';
import { renderDefaultIcon } from '../../src/lib/apps/icon.js';
import { cornersTransparent, decodePng, encodePng, opaqueIcon } from '../../src/lib/apps/png.js';

const px = (png: Buffer, x: number, y: number): number[] => {
  const img = decodePng(png)!;
  return [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
};
const allOpaque = (png: Buffer): boolean => decodePng(png)!.data.every((v, i) => i % 4 !== 3 || v === 255);
const picture = (side: number, at: (x: number, y: number) => number[]): Buffer => {
  const data = Buffer.alloc(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) data.set(at(x, y), (y * side + x) * 4);
  return encodePng({ width: side, height: side, data });
};

describe('the home-screen icon iOS gets', () => {
  it('the default icon loses its margin and see-through corners: the tile colour reaches every edge', () => {
    const icon = renderDefaultIcon('not-defteri', 'Not Defteri');
    expect(cornersTransparent(decodePng(icon)!)).toBe(true);
    const out = opaqueIcon(icon, 180)!;
    expect(decodePng(out)).toMatchObject({ width: 180, height: 180 });
    expect(allOpaque(out)).toBe(true);
    for (const [x, y] of [[0, 0], [179, 0], [0, 179], [179, 179], [90, 0], [0, 90]]) {
      const [r, g, b] = px(out, x, y);
      // Neither the black iOS paints nor white: the tile's own colour.
      expect(Math.max(r, g, b) - Math.min(r, g, b), `${x},${y}`).toBeGreaterThan(30);
    }
  });

  it('a free shape on nothing goes onto white, uncut', () => {
    const dot = picture(64, (x, y) => (Math.hypot(x - 32, y - 32) < 12 ? [200, 0, 0, 255] : [0, 0, 0, 0]));
    const out = opaqueIcon(dot, 64)!;
    expect(allOpaque(out)).toBe(true);
    expect(px(out, 0, 0)).toEqual([255, 255, 255, 255]);
    expect(px(out, 32, 32)).toEqual([200, 0, 0, 255]);
    expect(px(out, 16, 32)).toEqual([255, 255, 255, 255]);
  });

  it('a bar, a wide band and a tile with a cut-out glyph keep their shape', () => {
    const red = [200, 0, 0, 255], blue = [0, 0, 200, 255], none = [0, 0, 0, 0];
    const white = [255, 255, 255, 255];
    const bar = opaqueIcon(picture(64, (x, y) => (x >= 29 && x < 35 && y >= 6 && y < 58 ? red : none)), 64)!;
    expect([px(bar, 0, 32), px(bar, 32, 32)]).toEqual([white, red]);
    const band = opaqueIcon(picture(64, (x, y) => (x >= 2 && x < 62 && y >= 24 && y < 40 ? blue : none)), 64)!;
    expect([px(band, 32, 4), px(band, 32, 32), px(band, 1, 32)]).toEqual([white, blue, white]);
    const cut = opaqueIcon(picture(64, (x, y) => {
      const tile = x >= 6 && x < 58 && y >= 6 && y < 58;
      return tile && !(x >= 29 && x < 35 && y >= 20 && y < 44) ? blue : none;
    }), 52)!;
    expect([px(cut, 0, 0), px(cut, 26, 26)]).toEqual([blue, white]);
  });

  it('a light logo gets a dark ground, a dark or a coloured one keeps white', () => {
    const dot = (rgb: number[]) => picture(64, (x, y) => (Math.hypot(x - 32, y - 32) < 12 ? [...rgb, 255] : [0, 0, 0, 0]));
    const ground = (rgb: number[]) => px(opaqueIcon(dot(rgb), 64)!, 0, 0);
    for (const light of [[255, 255, 255], [255, 230, 120]]) expect(ground(light), `${light}`).toEqual([28, 28, 30, 255]);
    for (const other of [[0, 0, 0], [200, 0, 0], [0, 110, 220]]) expect(ground(other), `${other}`).toEqual([255, 255, 255, 255]);
    // A white tile with a cut-out glyph: the hole reads against the tile.
    const cut = picture(64, (x, y) => (x >= 6 && x < 58 && y >= 6 && y < 58 && !(x >= 29 && x < 35 && y >= 20 && y < 44) ? [255, 255, 255, 255] : [0, 0, 0, 0]));
    const out = opaqueIcon(cut, 52)!;
    expect([px(out, 0, 0), px(out, 26, 26)]).toEqual([[255, 255, 255, 255], [28, 28, 30, 255]]);
  });

  /** A rounded blue tile in a margin, at `strength` alpha, with `mark` painted over part of it. */
  const rounded = (strength: number, mark: (x: number, y: number) => number[] | null) => picture(128, (x, y) => {
    const qx = Math.max(Math.abs(x + 0.5 - 64) - 29, 0), qy = Math.max(Math.abs(y + 0.5 - 64) - 29, 0);
    if (Math.hypot(qx, qy) > 23) return [0, 0, 0, 0];
    return mark(x, y) ?? [0, 80, 200, strength];
  });

  it('a cut-out that runs off the tile\'s edge stays visible; the rounded corners take the tile colour', () => {
    const icon = rounded(255, (x, y) => (x >= 61 && x < 67 && y >= 40 ? [0, 0, 0, 0] : null));
    const out = opaqueIcon(icon, 104)!;
    expect(px(out, 52, 90)).toEqual([255, 255, 255, 255]);
    for (const [x, y] of [[0, 0], [103, 0], [0, 103], [103, 103]]) expect(px(out, x, y), `${x},${y}`).toEqual([0, 80, 200, 255]);
  });

  it('a big cut-out inside a tile does not bring the frame back, and a soft straight edge draws no line', () => {
    const big = opaqueIcon(rounded(255, (x, y) => (Math.abs(x - 63.5) < 24 && Math.abs(y - 63.5) < 24 ? [0, 0, 0, 0] : null)), 104)!;
    expect([px(big, 0, 52), px(big, 52, 52)]).toEqual([[0, 80, 200, 255], [255, 255, 255, 255]]);
    const soft = opaqueIcon(rounded(255, (_x, y) => (y === 12 ? [0, 80, 200, 180] : null)), 104)!;
    expect(px(soft, 52, 0)).toEqual([0, 80, 200, 255]);
  });

  it('a see-through tile is laid on the ground as it is, with no band across it', () => {
    const out = opaqueIcon(rounded(150, (x, y) => (x >= 56 && x < 72 && y >= 56 && y < 72 ? [255, 255, 255, 255] : null)), 128)!;
    expect(px(out, 20, 64)).toEqual(px(out, 64, 24));
  });

  it('an interlaced logo is read too', () => {
    const side = 16;
    const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
    const rows: number[] = [];
    for (const [left, top, dx, dy] of passes) {
      for (let y = top; y < side; y += dy) {
        if (left >= side) continue;
        rows.push(0);
        for (let x = left; x < side; x += dx) rows.push(x * 16, y * 16, 7, x < 2 ? 0 : 255);
      }
    }
    const chunk = (type: string, body: Buffer) => {
      const head = Buffer.alloc(4), tail = Buffer.alloc(4), named = Buffer.concat([Buffer.from(type), body]);
      head.writeUInt32BE(body.length);
      tail.writeUInt32BE(crc32(named));
      return Buffer.concat([head, named, tail]);
    };
    const header = Buffer.from([0, 0, 0, side, 0, 0, 0, side, 8, 6, 0, 0, 1]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
    expect([px(png, 5, 3), px(png, 15, 15)]).toEqual([[80, 48, 7, 255], [240, 240, 7, 255]]);
    expect(allOpaque(opaqueIcon(png, 16)!)).toBe(true);
  });

  it('an opaque picture, and what is not a PNG, are left as they are', () => {
    expect(opaqueIcon(picture(8, () => [1, 2, 3, 255]), 180)).toBeNull();
    expect(opaqueIcon(Buffer.from('LOGO180'), 180)).toBeNull();
  });
});
