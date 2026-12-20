/**
 * The phone window is the MEASURED visible area (dashboard hooks/useAppViewport.ts, owner
 * 2026-12-06: "alt taraf sığmıyor", "klavye ile composer arasında gereksiz boşluk"): on the
 * screen edge in both Home Screen installs, and right on the keyboard when it is up.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { appBox, boxShrinkOf, glideFrom, keyboardGapOf, undoPageScroll, KEYBOARD_CLOSE_EASE, KEYBOARD_CLOSE_MS } from '../../dashboard/src/hooks/useAppViewport.js';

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


// The close is ONE box write and a compositor slide (owner 2026-12-19, "kapanış takılıyor": a
// per-frame `--app-h` restyled the page and resized the list every frame, ~130 ms each on his iPhone).
describe('the keyboard close', () => {
  const src = readFileSync('dashboard/src/hooks/useAppViewport.ts', 'utf8');
  it('never animates the window box frame by frame', () => {
    expect(src).not.toMatch(/requestAnimationFrame\(glide\)/);
    const close = src.slice(src.indexOf('const onFocusOut'), src.indexOf('const onFocusIn'));
    expect(close.match(/put\(/g)).toHaveLength(1);
    expect(close).toContain('glideFrom(c,');
  });
  it('the list rows ride the same slide', () => {
    const pane = readFileSync('dashboard/src/components/sleepy/ChatPane.tsx', 'utf8');
    expect(pane).toMatch(/data-kb-closing[\s\S]{0,200}kbCloseGlideFrom\(content, \(was\.bottom - was\.h\) - el\.scrollTop\)/);
  });
  it('the gap under the card never transitions (it resized the list every frame)', () => {
    const css = readFileSync('dashboard/src/components/phone/phoneChat.css', 'utf8');
    expect(css).not.toMatch(/transition:\s*padding-bottom/);
  });

  const fakeEl = () => {
    const calls: { frames: Keyframe[]; opts: KeyframeAnimationOptions }[] = [];
    const el = { style: { transform: '' }, animate: (frames: Keyframe[], opts: KeyframeAnimationOptions) => { calls.push({ frames, opts }); return { id: '' }; } };
    return { el: el as unknown as HTMLElement, calls };
  };
  const g = globalThis as { requestAnimationFrame?: (cb: () => void) => number };
  it('glideFrom draws the element where it was and slides it home on the keyboard curve', () => {
    const before = g.requestAnimationFrame;
    const queued: (() => void)[] = [];
    g.requestAnimationFrame = (cb) => { queued.push(cb); return 1; };
    try {
      const { el, calls } = fakeEl();
      glideFrom(el, 240);
      expect(el.style.transform).toBe('translateY(-240px)');
      expect(calls).toHaveLength(1);
      expect(calls[0].frames).toEqual([{ transform: 'translateY(-240px)' }, { transform: 'none' }]);
      expect(calls[0].opts).toEqual({ duration: KEYBOARD_CLOSE_MS, easing: KEYBOARD_CLOSE_EASE });
      queued.forEach((f) => f());
      expect(el.style.transform).toBe('');
    } finally { g.requestAnimationFrame = before; }
  });
  it('glideFrom leaves an element that did not move alone', () => {
    const { el, calls } = fakeEl();
    glideFrom(el, 0.4);
    expect(calls).toHaveLength(0);
    expect(el.style.transform).toBe('');
  });
});

describe('the keyboard close, reviewed', () => {
  it('glideFrom does nothing under reduced motion (the list and the composer land together)', () => {
    const g = globalThis as { window?: unknown };
    const before = g.window;
    g.window = { matchMedia: (q: string) => ({ matches: q.includes('reduce') }) };
    try {
      const calls: unknown[] = [];
      const el = { style: { transform: '' }, animate: () => { calls.push(1); return { id: '' }; } } as unknown as HTMLElement;
      glideFrom(el, 300);
      expect(calls).toHaveLength(0);
      expect(el.style.transform).toBe('');
    } finally { g.window = before; }
  });
});
