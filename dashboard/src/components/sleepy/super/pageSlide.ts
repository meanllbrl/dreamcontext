/**
 * The page's panel opening and closing (owner 26 Nov: "KÜT diye genişliyor, smooth olmalı"):
 * when the right panel's left edge moves (Today's column widening into a job's tab, or back), the
 * panel and what it draws glide there by transform alone. The chat beside it takes its new width
 * once, at the commit (its transcript is not virtualized: a width animated per frame would re-lay
 * it out every frame); opening, the panel glides over the plain margin the chat leaves, closing,
 * it uncovers the wider chat (its background runs on to the right edge, TodayColumn.css).
 *
 * Played after the commit, before paint (FLIP): the DOM already holds the new layout; each panel
 * element starts translated back to where the edge was and slides home. Every animation is
 * cancelled when it ends, so the inline layout rules again. Transform only.
 */
import { animateSafe } from './motionRunner';

export const PAGE_SLIDE = {
  duration: 240,
  /** Decelerating, no overshoot. */
  easing: 'cubic-bezier(0.2, 0, 0, 1)',
  /** An edge that moved less than this is a re-measure, not an open or a close. */
  minDelta: 8,
} as const;

export interface PageSlideRun { cancel: () => void; finished: Promise<void> }

/** Whether a move of the panel's edge from `fromX` to `toX` plays as a slide. Pure. */
export function slides(fromX: number, toX: number, opts: { reduced: boolean; light: boolean }): boolean {
  return !opts.reduced && !opts.light && Number.isFinite(fromX) && Number.isFinite(toX) && Math.abs(fromX - toX) >= PAGE_SLIDE.minDelta;
}

/** Slides `panel` (every element of the panel's side: the column, its bar and strip, the card it
 *  shows) from the edge at `fromX` to `toX`, by transform. */
export function runPageSlide(input: { panel: readonly HTMLElement[]; fromX: number; toX: number }): PageSlideRun {
  const { panel, fromX, toX } = input;
  const timing = { duration: PAGE_SLIDE.duration, easing: PAGE_SLIDE.easing };
  const dx = Math.round(fromX - toX);
  const runs: Animation[] = [];
  for (const el of panel) {
    const a = animateSafe(el, [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' }], timing);
    if (a) runs.push(a);
  }
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    for (const a of runs) a.cancel();
  };
  const finished = Promise.all(runs.map((a) => a.finished.catch(() => undefined))).then(() => { cancel(); });
  return { cancel, finished };
}
