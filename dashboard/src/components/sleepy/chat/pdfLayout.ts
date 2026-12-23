/**
 * Where the pages of a PDF lie, and the arithmetic of a zoom that keeps the point under the
 * pointer (or the fingers) in place. Pure: the reader (`PdfPages`) and the tests both use it.
 */

export interface PdfSize { w: number; h: number }

export interface PdfLayout {
  /** The column's left edge in the scroller's content (it is centred when narrower). */
  left: number;
  pageW: number;
  tops: number[];
  heights: number[];
  pad: number;
  /** The whole content's size, for the furthest scroll. */
  width: number;
  height: number;
}

/** A PDF point drawn at 100%: 72 points to the inch, 96 CSS pixels to the inch. */
export const PDF_CSS_SCALE = 96 / 72;

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Pages of width `pageW` stacked with `gap` between them inside `pad`, in a scroller `clientW` wide. */
export function layoutPages(sizes: readonly PdfSize[], pageW: number, clientW: number, pad: number, gap: number, foot = 0): PdfLayout {
  const tops: number[] = [];
  const heights: number[] = [];
  let y = pad;
  for (const s of sizes) {
    const h = pageW * (s.h / s.w);
    tops.push(y);
    heights.push(h);
    y += h + gap;
  }
  const colW = pageW + pad * 2;
  return { left: Math.max(0, (clientW - colW) / 2), pageW, tops, heights, pad, width: Math.max(clientW, colW), height: y - (sizes.length ? gap : 0) + pad + foot };
}

export interface PdfPoint { page: number; fx: number; fy: number }

/** The page index at content height `y` (a gap belongs to the page above it). */
export function pageAt(l: PdfLayout, y: number): number {
  let lo = 0;
  let hi = Math.max(0, l.tops.length - 1);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (l.tops[mid] <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** A content point as a place ON a page: it survives any zoom, whatever the gaps between pages. */
export function pointAt(l: PdfLayout, x: number, y: number): PdfPoint {
  const page = pageAt(l, y);
  return { page, fx: (x - l.left - l.pad) / l.pageW, fy: (y - l.tops[page]) / l.heights[page] };
}

/** The scroll that puts a page point at (screenX, screenY) of the scroller, inside its own ends. */
export function scrollFor(l: PdfLayout, p: PdfPoint, screenX: number, screenY: number, clientW: number, clientH: number): { left: number; top: number } {
  return {
    left: clamp(l.left + l.pad + p.fx * l.pageW - screenX, 0, Math.max(0, l.width - clientW)),
    top: clamp(l.tops[p.page] + p.fy * l.heights[p.page] - screenY, 0, Math.max(0, l.height - clientH)),
  };
}

/** The pixel ratio a page is drawn at: the screen's, lowered so the canvas stays under the cap. */
export function renderRatio(cssW: number, cssH: number, dpr: number, maxPx: number): number {
  const area = cssW * cssH * dpr * dpr;
  return area <= maxPx ? dpr : Math.sqrt(maxPx / (cssW * cssH));
}

export interface PdfBox { x: number; y: number; w: number; h: number }

/** The part of a page on screen, with `margin` around it, held inside the page. Null: off screen. */
export function visiblePart(page: PdfBox, view: PdfBox, margin: number): PdfBox | null {
  const x0 = Math.max(0, view.x - page.x);
  const y0 = Math.max(0, view.y - page.y);
  const x1 = Math.min(page.w, view.x + view.w - page.x);
  const y1 = Math.min(page.h, view.y + view.h - page.y);
  if (x1 <= x0 || y1 <= y0) return null;
  const x = Math.max(0, x0 - margin);
  const y = Math.max(0, y0 - margin);
  return { x, y, w: Math.min(page.w, x1 + margin) - x, h: Math.min(page.h, y1 + margin) - y };
}

export type PdfKey = 'in' | 'out' | 'reset';

/** Cmd/Ctrl with +, - or 0. `=` is + without Shift; the numeric pad sends the same keys. */
export function zoomKeyOf(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): PdfKey | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null;
  if (e.key === '+' || e.key === '=') return 'in';
  if (e.key === '-' || e.key === '_') return 'out';
  return e.key === '0' ? 'reset' : null;
}

/** One press of + or −: the next of the round levels, from any zoom a pinch left. */
const LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8];
export function stepLevel(level: number, dir: 1 | -1): number {
  if (dir > 0) return LEVELS.find((l) => l > level * 1.01) ?? LEVELS[LEVELS.length - 1];
  return [...LEVELS].reverse().find((l) => l < level * 0.99) ?? LEVELS[0];
}

/** What a wheel with Cmd/Ctrl (a trackpad pinch in Chromium, or a mouse) multiplies the zoom by. */
export function wheelFactor(deltaY: number): number {
  return Math.exp(-clamp(deltaY, -30, 30) * 0.01);
}
