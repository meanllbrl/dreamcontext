/**
 * Where the owner was on the Whiteboard page (boardPlace.ts: last board, each board's viewport).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
});

const place = await import('../../dashboard/src/components/whiteboard/boardPlace.js');

beforeEach(() => store.clear());

describe('boardPlace', () => {
  it('remembers the last board per project and refuses a non-slug', () => {
    expect(place.readLastBoard('acme')).toBeNull();
    place.writeLastBoard('acme', 'q3-plan');
    expect(place.readLastBoard('acme')).toBe('q3-plan');
    expect(place.readLastBoard('globex')).toBeNull();
    place.writeLastBoard('acme', '../etc');
    expect(place.readLastBoard('acme')).toBe('q3-plan');
    store.set('dc.wbLastBoard.acme', 'Not A Slug');
    expect(place.readLastBoard('acme')).toBeNull();
  });

  it('keeps a viewport per board; a bad or out-of-range one reads as nothing saved', () => {
    place.writeViewport('acme', 'q3-plan', { scrollX: -120.5, scrollY: 40, zoom: 1.25 });
    expect(place.readViewport('acme', 'q3-plan')).toEqual({ scrollX: -120.5, scrollY: 40, zoom: 1.25 });
    expect(place.readViewport('acme', 'growth')).toBeNull();

    expect(place.parseViewport(null)).toBeNull();
    expect(place.parseViewport({ scrollX: 0, scrollY: 0 })).toBeNull();
    expect(place.parseViewport({ scrollX: Number.NaN, scrollY: 0, zoom: 1 })).toBeNull();
    expect(place.parseViewport({ scrollX: 0, scrollY: 0, zoom: 0 })).toBeNull();
    expect(place.parseViewport({ scrollX: 0, scrollY: 0, zoom: 31 })).toBeNull();
    expect(place.parseViewport({ scrollX: '0', scrollY: 0, zoom: 1 })).toBeNull();

    place.writeViewport('acme', 'q3-plan', { scrollX: 0, scrollY: 0, zoom: 99 });
    expect(place.readViewport('acme', 'q3-plan')?.zoom).toBe(1.25);
    store.set('dc.wbViewport.acme.q3-plan', '{not json');
    expect(place.readViewport('acme', 'q3-plan')).toBeNull();
  });
});

describe('viewportShowsAny', () => {
  const vp = { scrollX: 0, scrollY: 0, zoom: 1 };
  it('restores a view that still shows something; falls back to the fit when it shows nothing', () => {
    expect(place.viewportShowsAny(vp, 800, 600, [{ x: 100, y: 100, width: 50, height: 50 }])).toBe(true);
    expect(place.viewportShowsAny(vp, 800, 600, [{ x: 5000, y: 5000, width: 50, height: 50 }])).toBe(false);
    // Scrolled to it: scene x 5000 shows at scrollX -4900.
    expect(place.viewportShowsAny({ scrollX: -4900, scrollY: -4900, zoom: 1 }, 800, 600, [{ x: 5000, y: 5000, width: 50, height: 50 }])).toBe(true);
    // Zoomed out far enough, it is on screen again.
    expect(place.viewportShowsAny({ scrollX: 0, scrollY: 0, zoom: 0.1 }, 800, 600, [{ x: 5000, y: 5000, width: 50, height: 50 }])).toBe(true);
  });
  it('a line drawn leftwards (negative width) still counts; an empty board or unknown size restores', () => {
    expect(place.viewportShowsAny(vp, 800, 600, [{ x: 900, y: 10, width: -200, height: 0 }])).toBe(true);
    expect(place.viewportShowsAny(vp, 800, 600, [])).toBe(true);
    expect(place.viewportShowsAny(vp, 0, 0, [{ x: 5000, y: 5000, width: 1, height: 1 }])).toBe(true);
  });
});

describe('a Whiteboard board opens at its beginning, at reading size', () => {
  const inset = { top: 112, right: 32, bottom: 32, left: 32 };
  const card = (x: number, y: number, width: number, height: number, fontSize = 20) => [
    { type: 'rectangle', x, y, width, height }, { type: 'text', x: x + 20, y: y + 20, width: 100, height: 25, fontSize },
  ];
  const at = (v: { scrollX: number; scrollY: number; zoom: number }, x: number, y: number) => [(x + v.scrollX) * v.zoom, (y + v.scrollY) * v.zoom];

  it('a board that reads whole keeps the normal fit; nothing to place too', () => {
    expect(place.readingStartView(card(0, 0, 2000, 900), 1116, 860, inset)).toBeNull();
    expect(place.readingStartView([], 1116, 860, inset)).toBeNull();
    expect(place.readingStartView(card(0, 0, 9000, 900), 0, 0, inset)).toBeNull();
  });
  it('a long strip of slides opens on its first slide, fitted to its height', () => {
    const v = place.readingStartView(Array.from({ length: 12 }, (_, i) => card(50 + i * 1750, 30, 1600, 900)).flat(), 1116, 860, inset)!;
    expect(v.zoom).toBeCloseTo((860 - 144) / 900, 5);
    expect(at(v, 50, 30)[0]).toBeCloseTo(32, 5);
    expect(at(v, 50, 30)[1]).toBeCloseTo(112, 5);
  });
  it('a tall column is fitted to its width; a narrow one stays at 100% and centred', () => {
    expect(place.readingStartView(card(0, 0, 2000, 9000, 40), 1116, 860, inset)!.zoom).toBeCloseTo(1052 / 2000, 5);
    const v = place.readingStartView(card(0, 0, 600, 9000), 1116, 860, inset)!;
    expect(v.zoom).toBe(1);
    expect(at(v, 300, 0)[0]).toBeCloseTo(1116 / 2, 5);
  });
  it('a board large both ways keeps its usual text at 10 px, or 30% when it has none', () => {
    expect(place.readingStartView(card(0, 0, 8000, 9000, 16), 1116, 860, inset)!.zoom).toBeCloseTo(10 / 16, 5);
    expect(place.readingStartView([{ x: 0, y: 0, width: 8000, height: 9000 }], 1116, 860, inset)!.zoom).toBeCloseTo(0.3, 5);
  });
  it('an empty top-left corner is not what shows: it starts at the top row', () => {
    const v = place.readingStartView([...card(5000, 0, 900, 500), ...card(0, 6000, 900, 500)], 1116, 860, inset)!;
    expect(at(v, 5000, 0)).toEqual([expect.closeTo(32, 5), expect.closeTo(112, 5)]);
  });
  it('a stray sketch left of the board is not where it opens: it starts where there is something to read', () => {
    const stray = [{ type: 'rectangle', x: 0, y: 0, width: 900, height: 700 }, { type: 'text', x: 40, y: 200, width: 60, height: 20, fontSize: 16 }];
    const real = Array.from({ length: 5 }, (_, i) => card(1500, 20 + i * 1500, 7000, 1200, 16)).flat();
    const more = [{ type: 'text', x: 1520, y: 90, width: 200, height: 20, fontSize: 16 }, { type: 'text', x: 1520, y: 130, width: 200, height: 20, fontSize: 16 }];
    const v = place.readingStartView([...stray, ...real, ...more], 1116, 860, inset)!;
    expect(at(v, 1500, 0)[0]).toBeCloseTo(32, 5);
    // Pictures only, nothing to read: the leftmost edge.
    expect(at(place.readingStartView([{ type: 'image', x: 70, y: 0, width: 9000, height: 9000 }], 1116, 860, inset)!, 70, 0)[0]).toBeCloseTo(32, 5);
  });
  it('the picture loader is told the view the board really opens at', () => {
    const els = [...card(0, 0, 8000, 9000, 16), { ...card(-9000, 0, 100, 100)[0], isDeleted: true }];
    const old = { scrollX: 0, scrollY: 0, zoom: 0.1 };
    const start = place.readingStartView(card(0, 0, 8000, 9000, 16), 1440, 900, inset);
    expect(place.openingView(els, old, 1440, 900, 'start')).toEqual(start);
    expect(place.openingView(els, null, 1440, 900, 'start')).toEqual(start);
    expect(place.openingView(els, { ...old, zoom: 0.5 }, 1440, 900, 'start')).toEqual({ ...old, zoom: 0.5 });
    expect(place.openingView(els, old, 1440, 900, 'fit')).toEqual(old);
  });
  it('the old small fit gives way once; a small view he chose since is kept', () => {
    const old = { scrollX: 0, scrollY: 0, zoom: 0.1 };
    expect(place.keepsSavedView(old, 'start')).toBe(false);
    expect(place.keepsSavedView({ ...old, zoom: 0.41 }, 'start')).toBe(true);
    place.writeViewport('acme', 'q3-plan', { ...old, chosen: true });
    expect(place.keepsSavedView(place.readViewport('acme', 'q3-plan')!, 'start')).toBe(true);
    expect(place.keepsSavedView({ ...old, chosen: true }, 'readable')).toBe(false);
    expect(place.keepsSavedView(old, 'fit')).toBe(true);
  });
});
