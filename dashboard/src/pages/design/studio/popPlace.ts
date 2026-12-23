/**
 * Where Studio's floating composer sits (pure): beside what the comment is about, never over it,
 * always inside the window. Right of it first, then left, under, over; when no side has room (a part
 * as large as the window) the roomiest side, pulled back inside. A phone gets the full width at the
 * foot of what the keyboard leaves, or at its top when the part is down there.
 */
export interface Rect { left: number; top: number; right: number; bottom: number }
export interface Size { w: number; h: number }

export const POP_W = 340;
const GAP = 12;
const EDGE = 8;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

/** The part of `r` inside `clip`, or null when none of it shows. */
export function visibleRect(r: Rect, clip: Rect): Rect | null {
  const out = { left: Math.max(r.left, clip.left), top: Math.max(r.top, clip.top), right: Math.min(r.right, clip.right), bottom: Math.min(r.bottom, clip.bottom) };
  return out.right < out.left || out.bottom < out.top ? null : out;
}

/** `at`: the clicked spot, which the box lines up with along the part's side. `fits`: it covers
 *  nothing of the anchor. */
export function placePop(anchor: Rect, pop: Size, view: Rect, at: Rect = anchor): { left: number; top: number; fits: boolean } {
  const room = {
    right: view.right - EDGE - (anchor.right + GAP),
    left: anchor.left - GAP - (view.left + EDGE),
    below: view.bottom - EDGE - (anchor.bottom + GAP),
    above: anchor.top - GAP - (view.top + EDGE),
  };
  const inX = (x: number) => clamp(x, view.left + EDGE, view.right - EDGE - pop.w);
  const inY = (y: number) => clamp(y, view.top + EDGE, view.bottom - EDGE - pop.h);
  const side = {
    right: () => ({ left: inX(anchor.right + GAP), top: inY(at.top) }),
    left: () => ({ left: inX(anchor.left - GAP - pop.w), top: inY(at.top) }),
    below: () => ({ left: inX(at.left), top: inY(anchor.bottom + GAP) }),
    above: () => ({ left: inX(at.left), top: inY(anchor.top - GAP - pop.h) }),
  };
  if (room.right >= pop.w) return { ...side.right(), fits: true };
  if (room.left >= pop.w) return { ...side.left(), fits: true };
  if (room.below >= pop.h) return { ...side.below(), fits: true };
  if (room.above >= pop.h) return { ...side.above(), fits: true };
  const spare = { right: room.right - pop.w, left: room.left - pop.w, below: room.below - pop.h, above: room.above - pop.h };
  const best = (Object.keys(spare) as (keyof typeof spare)[]).reduce((a, b) => (spare[b] > spare[a] ? b : a));
  return { ...side[best](), fits: false };
}

/** A phone: full width, at the foot of the visible screen, or at its top when that covers the part. */
export function placeSheet(anchor: Rect, popH: number, view: Rect): { left: number; top: number; width: number } {
  const foot = view.bottom - EDGE - popH;
  const covers = anchor.bottom > foot && anchor.top - (view.top + EDGE + popH) > foot - anchor.bottom;
  return { left: view.left + EDGE, width: view.right - view.left - 2 * EDGE, top: Math.max(view.top + EDGE, covers ? view.top + EDGE : foot) };
}
