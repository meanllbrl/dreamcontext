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

  it('an opaque picture, and what is not a PNG, are left as they are', () => {
    expect(opaqueIcon(picture(8, () => [1, 2, 3, 255]), 180)).toBeNull();
    expect(opaqueIcon(Buffer.from('LOGO180'), 180)).toBeNull();
  });
});
