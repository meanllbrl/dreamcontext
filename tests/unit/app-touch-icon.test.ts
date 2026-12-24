import { describe, expect, it } from 'vitest';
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

  it('an opaque picture, and what is not a PNG, are left as they are', () => {
    expect(opaqueIcon(picture(8, () => [1, 2, 3, 255]), 180)).toBeNull();
    expect(opaqueIcon(Buffer.from('LOGO180'), 180)).toBeNull();
  });
});
