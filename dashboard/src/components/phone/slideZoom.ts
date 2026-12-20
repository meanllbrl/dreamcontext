/**
 * The phone viewer's own two-finger zoom, ONE piece for every kind it zooms (owner 2026-12-16: the
 * page never zooms, so a picture, a PDF and an HTML report each zoom inside the viewer, iOS Photos
 * style). PhonePresent feeds it fingers from its stage; an HTML report's frame feeds it the pinch
 * that starts inside the frame (the zoom bridge, frameZoomBridge.ts). It paints a transform on the
 * shown slide, pans it once zoomed, hands the pan its edges refuse to the content (`onRest`: a
 * report scrolls on), and settles back to fit when let go barely zoomed.
 *
 * No React state: a gesture moves per frame through transforms only.
 */

/** How far two fingers zoom in. */
export const SLIDE_MAX_ZOOM = 4;

/** A slide's zoom: scale and pan (screen px, from the stage's centre). */
export interface SlideZoomView { s: number; x: number; y: number }
export const SLIDE_FIT: SlideZoomView = { s: 1, x: 0, y: 0 };
type Pt = { x: number; y: number };

/**
 * One pinch step (pure): from the zoom at the pinch's start `z0` and the two fingers' span and
 * midpoint then (`d0`, `m0`) to now (`d1`, `m1`), midpoints from the stage's centre. The point under
 * the fingers stays under them; past either end the scale gives a little (`settleSlide` brings it back).
 */
export function pinchSlide(z0: SlideZoomView, d0: number, m0: Pt, d1: number, m1: Pt): SlideZoomView {
  return pinchSlideBy(z0, d0 > 0 ? d1 / d0 : 1, m0, m1);
}

/** The same step from a ratio (WebKit's gesture `scale`, relative to the pinch's start). */
export function pinchSlideBy(z0: SlideZoomView, ratio: number, m0: Pt, m1: Pt): SlideZoomView {
  const raw = z0.s * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1);
  const s = raw < 1 ? 1 - (1 - raw) * 0.4 : raw > SLIDE_MAX_ZOOM ? SLIDE_MAX_ZOOM + (raw - SLIDE_MAX_ZOOM) * 0.2 : raw;
  const k = s / z0.s;
  return { s, x: m1.x - k * (m0.x - z0.x), y: m1.y - k * (m0.y - z0.y) };
}

/** The pan held inside the slide's own edges at its scale, for a stage `w` x `h`. */
export function clampSlide(z: SlideZoomView, w: number, h: number): SlideZoomView {
  const s = Math.min(SLIDE_MAX_ZOOM, Math.max(1, z.s));
  const mx = (w * s - w) / 2;
  const my = (h * s - h) / 2;
  return { s, x: Math.min(mx, Math.max(-mx, z.x)), y: Math.min(my, Math.max(-my, z.y)) };
}

/** Where a released pinch or pan rests: back to fit when barely zoomed, else inside its edges. */
export function settleSlide(z: SlideZoomView, w: number, h: number): SlideZoomView {
  return z.s < 1.05 ? SLIDE_FIT : clampSlide(z, w, h);
}

export interface SlideZoomOptions {
  stage: HTMLElement;
  /** The element the zoom paints on (the shown slide), read fresh each time. */
  target: () => HTMLElement | null;
  /** The part of a pan the edges refused, in screen px (the content scrolls on by it). */
  onRest?: (dx: number, dy: number) => void;
  ease: string;
}

export interface SlideZoom {
  readonly view: SlideZoomView;
  zoomed(): boolean;
  /** Two fingers down at client points a and b. */
  pinchStart(a: Pt, b: Pt): void;
  pinchMove(a: Pt, b: Pt): void;
  /** A pinch by ratio (the frame's bridge): `start` with its client point, then each change. */
  ratioStart(at: Pt): void;
  ratioMove(ratio: number, at: Pt): void;
  /** One finger down / moved / everything lifted. */
  panStart(p: Pt): void;
  panMove(p: Pt): void;
  end(): void;
  /** Back to fit at once (a new page or presentation). */
  reset(): void;
  /** A pinch or a pan is under way. */
  active(): boolean;
}

export function createSlideZoom({ stage, target, onRest, ease }: SlideZoomOptions): SlideZoom {
  let view: SlideZoomView = SLIDE_FIT;
  let pinch: { z0: SlideZoomView; d0: number; m0: Pt } | null = null;
  let pan: Pt | null = null;

  const size = () => ({ w: stage.clientWidth || 1, h: stage.clientHeight || 1 });
  const fromCentre = (p: Pt): Pt => {
    const r = stage.getBoundingClientRect();
    return { x: p.x - (r.left + r.width / 2), y: p.y - (r.top + r.height / 2) };
  };
  const mid = (a: Pt, b: Pt) => fromCentre({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const span = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  const paint = (z: SlideZoomView, ms: number) => {
    view = z;
    const el = target();
    if (!el) return;
    el.style.transition = ms > 0 ? `transform ${ms}ms ${ease}` : 'none';
    el.style.transform = z.s === 1 && z.x === 0 && z.y === 0 ? '' : `translate3d(${z.x}px, ${z.y}px, 0) scale(${z.s})`;
    // While zoomed the stage takes every finger (a frame inside stops eating them), see phoneChat.css.
    if (z.s > 1.01) stage.setAttribute('data-zoomed', 'true');
    else stage.removeAttribute('data-zoomed');
  };

  return {
    get view() { return view; },
    zoomed: () => view.s > 1.01,
    active: () => !!pinch || !!pan,
    pinchStart(a, b) { pan = null; pinch = { z0: view, d0: span(a, b), m0: mid(a, b) }; },
    pinchMove(a, b) { if (pinch) paint(pinchSlide(pinch.z0, pinch.d0, pinch.m0, span(a, b), mid(a, b)), 0); },
    ratioStart(at) { pan = null; pinch = { z0: view, d0: 1, m0: fromCentre(at) }; },
    ratioMove(ratio, at) { if (pinch) paint(pinchSlideBy(pinch.z0, ratio, pinch.m0, fromCentre(at)), 0); },
    panStart(p) { pinch = null; pan = p; },
    panMove(p) {
      if (!pan) return;
      const dx = p.x - pan.x;
      const dy = p.y - pan.y;
      pan = p;
      const { w, h } = size();
      const next = clampSlide({ s: view.s, x: view.x + dx, y: view.y + dy }, w, h);
      const rx = dx - (next.x - view.x);
      const ry = dy - (next.y - view.y);
      paint(next, 0);
      if (onRest && (Math.abs(rx) >= 0.5 || Math.abs(ry) >= 0.5)) onRest(rx, ry);
    },
    end() {
      const was = !!pinch || !!pan;
      pinch = null;
      pan = null;
      if (!was) return;
      const { w, h } = size();
      paint(settleSlide(view, w, h), 260);
    },
    reset() {
      pinch = null;
      pan = null;
      paint(SLIDE_FIT, 0);
      const el = target();
      if (el) el.style.transition = '';
    },
  };
}
