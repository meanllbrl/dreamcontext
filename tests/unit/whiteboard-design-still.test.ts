import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDesignZoom,
  holdStill,
  nextStillScale,
  pickShown,
  LIVE_FROM_PX,
  releaseStill,
  SETTLE_MS,
  STILL_BELOW_PX,
  STILL_BUDGET_PX,
  STILL_MAX_PX,
  STILL_SCALE_SLACK,
  STILL_STRIP,
  stillScale,
  stillSize,
  wantsLive,
  type CardShown,
  type StillHolder,
} from '../../dashboard/src/components/whiteboard/designStill';

describe('design card live/still choice', () => {
  it('goes live only from LIVE_FROM_PX on screen and back to still only below STILL_BELOW_PX', () => {
    const w = 600;
    expect(wantsLive(w, (LIVE_FROM_PX - 1) / w, false)).toBe(false);
    expect(wantsLive(w, LIVE_FROM_PX / w, false)).toBe(true);
    // Between the two lines a card keeps what it shows: no flicker when a zoom rests there.
    const between = ((LIVE_FROM_PX + STILL_BELOW_PX) / 2) / w;
    expect(wantsLive(w, between, true)).toBe(true);
    expect(wantsLive(w, between, false)).toBe(false);
    expect(wantsLive(w, (STILL_BELOW_PX - 1) / w, true)).toBe(false);
  });
});

describe('still resolution', () => {
  it('is exactly what the screen shows: one still px per device px', () => {
    // A phone design under the live line on a Retina screen (review r1: was stretched 2.1x;
    // 2026-12-02: a still drawn finer and shrunk by the screen lost the dots of small text).
    for (const zoom of [0.1, 0.17, 0.3, 0.45, 0.64, 0.9]) {
      for (const layScale of [0.4, 0.75, 1]) {
        const need = zoom * layScale * 2;
        if (need >= 1 / 16) expect(stillScale(zoom, layScale, 2, 390, 844)).toBeCloseTo(need, 9);
      }
    }
  });

  it('is 0 while the zoom is unknown, and capped at STILL_MAX_PX', () => {
    expect(stillScale(0, 1, 2, 390, 844)).toBe(0);
    const k = stillScale(4, 1, 2, 1440, 5000);
    const { pw, ph } = stillSize(1440, 5000, k);
    expect(pw * ph).toBeLessThanOrEqual(STILL_MAX_PX * 1.01);
  });

  it('is drawn again only once the need moves past the slack, up or down', () => {
    expect(nextStillScale(0, 0.8)).toBe(0.8);
    expect(nextStillScale(0.8, 0.8 * (1 + STILL_SCALE_SLACK / 2))).toBe(0.8);
    expect(nextStillScale(0.8, 0.8 * (1 - STILL_SCALE_SLACK / 2))).toBe(0.8);
    expect(nextStillScale(0.8, 1)).toBe(1);
    expect(nextStillScale(0.8, 0.4)).toBe(0.4);
  });

  it('keeps the aspect in device px', () => {
    expect(stillSize(100, 50, 2)).toEqual({ pw: 200, ph: 100 });
  });
});

describe('what a design card shows during a swap (pickShown)', () => {
  const base = { wantFrame: false, frameReady: false, stillReady: false, stillHeld: false, prev: 'none' as CardShown };

  it('going still keeps the frame until the picture is drawn, then shows the picture', () => {
    expect(pickShown({ ...base, prev: 'frame' })).toEqual({ shown: 'frame', mountFrame: true });
    expect(pickShown({ ...base, prev: 'frame', stillReady: true, stillHeld: true })).toEqual({ shown: 'still', mountFrame: false });
  });

  it('going live keeps the picture over the loading frame until the frame is ready', () => {
    expect(pickShown({ ...base, wantFrame: true, prev: 'still', stillReady: true, stillHeld: true })).toEqual({ shown: 'still', mountFrame: true });
    expect(pickShown({ ...base, wantFrame: true, frameReady: true, prev: 'still', stillHeld: true })).toEqual({ shown: 'frame', mountFrame: true });
  });

  it('a page edit or a resize keeps the older picture until the new one is drawn', () => {
    expect(pickShown({ ...base, prev: 'still', stillHeld: true })).toEqual({ shown: 'still', mountFrame: false });
  });

  it('a card with nothing yet: empty surface far, loading frame near', () => {
    expect(pickShown(base)).toEqual({ shown: 'none', mountFrame: false });
    expect(pickShown({ ...base, wantFrame: true })).toEqual({ shown: 'frame', mountFrame: true });
  });

  it('never shows nothing while either side has content', () => {
    for (const wantFrame of [false, true]) for (const frameReady of [false, true]) for (const stillHeld of [false, true]) {
      for (const stillReady of stillHeld ? [false, true] : [false]) for (const prev of ['frame', 'still', 'none'] as CardShown[]) {
        const had = prev === 'frame' || (prev === 'still' && stillHeld);
        const r = pickShown({ wantFrame, frameReady, stillReady, stillHeld, prev });
        if (had) expect(r.shown).not.toBe('none');
        if (r.shown === 'frame') expect(r.mountFrame).toBe(true);
        if (r.shown === 'still') expect(stillHeld).toBe(true);
      }
    }
  });
});

describe('what a still never draws', () => {
  it('drops scripts, noscript, the CSP meta, base tags and nested documents', () => {
    for (const tag of ['script', 'noscript', 'base', 'meta', 'iframe', 'object', 'embed', 'link']) {
      expect(STILL_STRIP.split(/,\s*/)).toContain(tag);
    }
  });
});

describe('the board pixel budget for stills', () => {
  const made: StillHolder[] = [];
  afterEach(() => { made.splice(0).forEach(releaseStill); });
  const holder = (px: number, onScreen: boolean) => {
    const h = { px: () => px, onScreen: () => onScreen, drop: vi.fn() };
    made.push(h);
    return h;
  };

  it('drops the oldest pictures of cards off screen, never one on screen', () => {
    const big = STILL_BUDGET_PX / 3;
    const oldOff = holder(big, false);
    const oldOn = holder(big, true);
    const newerOff = holder(big, false);
    [oldOff, oldOn, newerOff].forEach(holdStill);
    expect(oldOff.drop).not.toHaveBeenCalled();
    holdStill(holder(big, true));
    expect(oldOff.drop).toHaveBeenCalledTimes(1);
    expect(oldOn.drop).not.toHaveBeenCalled();
    expect(newerOff.drop).not.toHaveBeenCalled();
  });
});

describe('the board view for design cards', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('starts unknown, takes the first zoom as a view at rest, then settles SETTLE_MS after each move', () => {
    const z = createDesignZoom();
    expect(z.get()).toEqual({ zoom: 0, settled: true });
    const fn = vi.fn();
    z.subscribe(fn);
    z.set({ zoom: 0.5, scrollX: 0, scrollY: 0 });
    expect(z.get()).toEqual({ zoom: 0.5, settled: true });
    z.set({ zoom: 0.6, scrollX: 0, scrollY: 0 });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(z.get()).toEqual({ zoom: 0.6, settled: false });
    vi.advanceTimersByTime(SETTLE_MS);
    expect(z.get().settled).toBe(true);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('wakes cards only when a pan starts and stops, not on every pan frame', () => {
    const z = createDesignZoom();
    z.set({ zoom: 0.3, scrollX: 0, scrollY: 0 });
    const fn = vi.fn();
    z.subscribe(fn);
    for (let i = 1; i <= 30; i += 1) z.set({ zoom: 0.3, scrollX: i, scrollY: i });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(z.get().settled).toBe(false);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(z.get().settled).toBe(true);
    // The same view again is no movement.
    z.set({ zoom: 0.3, scrollX: 30, scrollY: 30 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('stops telling anyone after dispose', () => {
    const z = createDesignZoom();
    z.set({ zoom: 0.4, scrollX: 0, scrollY: 0 });
    const fn = vi.fn();
    z.subscribe(fn);
    z.set({ zoom: 0.5, scrollX: 0, scrollY: 0 });
    z.dispose();
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('a still in the dark board theme', () => {
  // Excalidraw's dark theme inverts every canvas under `.excalidraw` (its scene drawing); a still
  // is the design's own pixels, so it opts out, or a white card draws dark (owner 2026-12-02).
  // The pixels themselves: scripts/verify/design-still-match.mjs.
  it('turns off the theme filter with a selector that outranks Excalidraw\'s own', () => {
    const excalidraw = readFileSync('dashboard/node_modules/@excalidraw/excalidraw/dist/prod/index.css', 'utf8');
    expect(excalidraw).toContain('.excalidraw.theme--dark canvas{filter:var(--theme-filter)');
    const css = readFileSync('dashboard/src/components/whiteboard/widgets/widgets.css', 'utf8');
    expect(css).toMatch(/\.excalidraw\.theme--dark \.wb-design-still > canvas \{\s*filter: none;/);
  });
});
