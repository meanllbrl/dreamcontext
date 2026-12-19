/**
 * The phone window is the MEASURED visible area (dashboard hooks/useAppViewport.ts, owner
 * 2026-12-06: "alt taraf sığmıyor", "klavye ile composer arasında gereksiz boşluk"): on the
 * screen edge in both Home Screen installs, and right on the keyboard when it is up.
 */
import { describe, it, expect } from 'vitest';
import { appBox, bezierEase, boxShrinkOf, keyboardGapOf, undoPageScroll, keyboardProgress, KEYBOARD_CLOSE_MS } from '../../dashboard/src/hooks/useAppViewport.js';

it('a delayed paint cannot spend the whole keyboard close in one frame', () => {
  let elapsed = keyboardProgress(0, 0);
  expect(elapsed).toBe(0);
  elapsed = keyboardProgress(elapsed, 400);
  expect(elapsed).toBeLessThan(KEYBOARD_CLOSE_MS / 5);
  for (let i = 0; i < 15; i++) elapsed = keyboardProgress(elapsed, 16);
  expect(elapsed).toBe(KEYBOARD_CLOSE_MS);
});

// iPhone Pro: 874 pt tall, a 62 pt top safe area.
const S = 874;

describe('appBox', () => {
  it('an install under `default`: the layout height, never the taller `vh` (no tab bar off the screen)', () => {
    // The page starts below the clock: the safe area is 0, the layout is the screen minus the bar.
    expect(appBox({ innerH: S - 62, vvH: S - 62, vvTop: 0, safeTop: 0, screenH: S, standalone: true }))
      .toEqual({ h: S - 62, top: 0, bottom: 0 });
  });

  it('an install under `black-translucent`, reported short by the top safe area: the whole screen', () => {
    expect(appBox({ innerH: S - 62, vvH: S - 62, vvTop: 0, safeTop: 62, screenH: S, standalone: true }))
      .toEqual({ h: S, top: 0, bottom: -62 });
  });

  it('the same install once iOS reports it right: still the screen, never past it', () => {
    expect(appBox({ innerH: S, vvH: S, vvTop: 0, safeTop: 62, screenH: S, standalone: true }))
      .toEqual({ h: S, top: 0, bottom: 0 });
  });

  it('Safari (not a Home Screen app) takes the layout height as it is', () => {
    expect(appBox({ innerH: 760, vvH: 760, vvTop: 0, safeTop: 62, screenH: S, standalone: false }))
      .toEqual({ h: 760, top: 0, bottom: 0 });
  });

  it('the keyboard up: the window ends on the keyboard, where iOS panned the page to', () => {
    expect(appBox({ innerH: S - 62, vvH: 470, vvTop: 40, safeTop: 0, screenH: S, standalone: true }))
      .toEqual({ h: 470, top: 40, bottom: S - 62 - 510 });
  });
});

describe('keyboardGapOf (iOS 26 form bar, owner 2026-12-12 "2 boşluk")', () => {
  const ios26 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1';
  const ios18 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
  it('a Home Screen app on iOS 26 reaches 10 pt below the viewport, onto the pill', () => {
    expect(keyboardGapOf(ios26, true)).toBe(10);
    const box = appBox({ innerH: 812, vvH: 470, vvTop: 0, safeTop: 62, screenH: S, standalone: true, keyboardGap: 10 });
    expect(box).toEqual({ h: 480, top: 0, bottom: 812 - 480 });
  });
  it('Safari tab, iOS 18 and the desktop keep the viewport as it is', () => {
    expect(keyboardGapOf(ios26, false)).toBe(0);
    expect(keyboardGapOf(ios18, true)).toBe(0);
    expect(keyboardGapOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15', true)).toBe(0);
  });
  it('the gap never touches the keyboard-down box', () => {
    expect(appBox({ innerH: S, vvH: S, vvTop: 0, safeTop: 62, screenH: S, standalone: true, keyboardGap: 10 }))
      .toEqual({ h: S, top: 0, bottom: 0 });
  });
});

describe('boxShrinkOf (what a list gets back when the keyboard closes)', () => {
  it('keys up: the tallest layout height minus the box as drawn, mid-glide too', () => {
    expect(boxShrinkOf(387, 844, 844)).toBe(457);
    // A Home Screen app whose innerHeight shrank with the keyboard: the base still knows.
    expect(boxShrinkOf(387, 387, 844)).toBe(457);
    expect(boxShrinkOf(600, 387, 844)).toBe(244);
  });
  it('no keyboard, a box taller than the layout (the top strip), or no box at all: 0', () => {
    expect(boxShrinkOf(844, 844, 844)).toBe(0);
    expect(boxShrinkOf(903, 844, 844)).toBe(0);
    expect(boxShrinkOf(NaN, 900, 900)).toBe(0);
    expect(boxShrinkOf(0, 900, 900)).toBe(0);
  });
});

describe('undoPageScroll', () => {
  const fake = (x: number, y: number) => {
    const calls: Array<[number, number]> = [];
    const win = { scrollX: x, scrollY: y, scrollTo: ((a: number, b: number) => { calls.push([a, b]); }) as Window['scrollTo'] };
    return { win, calls };
  };
  it("iOS's reveal scroll of the document is undone (the window would ride it off the screen)", () => {
    const { win, calls } = fake(0, 336);
    expect(undoPageScroll(win)).toBe(true);
    expect(calls).toEqual([[0, 0]]);
  });
  it('an unscrolled document is left alone (no scroll event loop)', () => {
    const { win, calls } = fake(0, 0);
    expect(undoPageScroll(win)).toBe(false);
    expect(calls).toEqual([]);
  });
});

// The keyboard's close is followed on its own curve (owner 2026-12-11, "küt diye değil").
describe('bezierEase', () => {
  const ease = bezierEase(0.4, 0, 0.2, 1);
  it('starts at 0, ends at 1 and never goes back', () => {
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    let last = 0;
    for (let t = 0.05; t < 1; t += 0.05) { const v = ease(t); expect(v).toBeGreaterThanOrEqual(last); last = v; }
  });
  it('starts gently and lands softly', () => {
    expect(ease(0.1)).toBeLessThan(0.1);
    expect(ease(0.9)).toBeGreaterThan(0.9);
    expect(ease(0.5)).toBeGreaterThan(0.6);
  });
  it('is linear for a linear curve', () => {
    expect(bezierEase(0, 0, 1, 1)(0.3)).toBeCloseTo(0.3, 3);
  });
});
