/**
 * THE ONE SCROLL ENGINE of the message lists (telefon-premium-cita C4, owner 2026-12-12 iPhone:
 * "küt küt her bir yeni satır olduğunda tak diye öbür tarafa geçiyor").
 *
 * Every write of a message list's scroll position goes through here: the chat (ChatPane), the
 * Threads feed and panel, the Agents feed, the AI Team conversation and the phone sheet's body
 * (`tests/unit/use-chat-scroller.test.ts` holds that allowlist). One place decides HOW a list
 * moves, so a phone gets the same glide everywhere and a computer keeps landing at once:
 *
 *  - `setScrollTop` / `scrollByPx`: an exact landing (a hold, a restore, a wheel forwarded).
 *  - `glideScrollTo`: the follow's glide on a phone (FOLLOW_EASE of `superScroll.ts`, at most
 *    FOLLOW_MAX_STEP a frame), one loop per list, re-aimed by every call, ended on the spot by
 *    any input of his (`canWrite`).
 *  - `followBottom`: "stay at the newest end" for the feeds: a phone glides once the list has
 *    been drawn, a computer (and the first fill) lands at once.
 *  - `scrollSmooth`: a jump he asked for (a reply link, a run's row); instant under reduced motion.
 *  - `scrollRowIntoView`: a row brought into view.
 *
 * `useChatScroller(ref, { dismissKeyboardOnDrag })` adds the chat's keyboard drag (C7): on a
 * touch screen, while a text field of the chat has focus, a finger that comes down on the LIST
 * and moves DOWN by KEYBOARD_DRAG_DISMISS_PX puts the keyboard away once per gesture. An upward
 * drag, a sideways swipe (a reply), a drag in the composer or a menu, and a drag that extends a
 * text selection never do. The scroll itself is never prevented (passive listeners).
 */
import { useEffect, type RefObject } from 'react';
import { FOLLOW_EASE } from '../components/sleepy/super/superScroll';

/** The phone follow's largest step: a line arriving glides instead of jumping. */
export const FOLLOW_MAX_STEP = 8;
/** A downward drag this long on the list puts the keyboard away (C7). */
export const KEYBOARD_DRAG_DISMISS_PX = 24;
/** The slop before a touch's way (vertical or sideways) is decided. */
const DRAG_SLOP_PX = 12;

/** A finger-only screen (a phone, a tablet). */
export function touchScreen(): boolean {
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none)').matches; } catch { return false; }
}

function reducedMotion(): boolean {
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** An exact landing. Returns where the list really is (the browser clamps). */
export function setScrollTop(el: HTMLElement, top: number): number {
  el.scrollTop = top;
  return el.scrollTop;
}

/** An exact move by `delta` (a hold's correction, a forwarded wheel). */
export function scrollByPx(el: HTMLElement, delta: number): number {
  el.scrollTop += delta;
  return el.scrollTop;
}

/** A jump he asked for: smooth, or at once under reduced motion. */
export function scrollSmooth(el: HTMLElement, top: number): void {
  if (reducedMotion()) { el.scrollTop = top; return; }
  el.scrollTo({ top, behavior: 'smooth' });
}

/** A row brought into view (its scroller and, as the browser does, any above it). */
export function scrollRowIntoView(row: Element, block: ScrollLogicalPosition = 'center'): void {
  row.scrollIntoView({ block });
}

/** The glide's smallest step: its tail ends in a few frames instead of creeping a pixel a frame.
 *  4, not 2 (Simulator 12 Dec, W2): the last ~20 px took 8 frames at 2 px and the follow caught
 *  up in 333 ms (bar: <= 300); 4 px stays far under the 8 px/frame a line may move. */
const GLIDE_MIN_STEP = 4;
/** This close, the glide lands on the target. */
const GLIDE_LAND_PX = 4;
/** Up to this far (a paragraph, three or four lines: the stream lands a few lines at once) the step
 *  is capped at FOLLOW_MAX_STEP; past it the cap grows smoothly with the extra distance (no seam at
 *  the threshold; a tall card glides in a few frames, never crawls). Simulator 12 Dec: an 87 px
 *  chunk stepped 13 px/frame under the old two-line (80 px) threshold. */
const GLIDE_LINE_PX = 120;
const FOLLOW_FAR_SHARE = 0.25;

/** Pure: one frame of the phone glide. Farther than one screen (`view`: an opening, a history
 *  landing, a re-home, a card taller than the view) it lands at once: only growth he can see
 *  glides. Else FOLLOW_EASE of the distance, at least GLIDE_MIN_STEP, at most FOLLOW_MAX_STEP for a
 *  paragraph (a growing share past that), landing exactly within GLIDE_LAND_PX + GLIDE_MIN_STEP (a step never
 *  leaves it under 1 px short, so the loop always lands). */
export function glideStep(from: number, to: number, view = 0): number {
  const d = to - from;
  const a = Math.abs(d);
  // Within one smallest step of landing, land (<= 8 px: never a sub-pixel remainder the follow's
  // own at-the-bottom check could stop short on).
  if (a <= GLIDE_LAND_PX + GLIDE_MIN_STEP || (view > 0 && a > view)) return to;
  const cap = FOLLOW_MAX_STEP + Math.max(0, a - GLIDE_LINE_PX) * FOLLOW_FAR_SHARE;
  return from + Math.sign(d) * Math.min(cap, Math.max(GLIDE_MIN_STEP, a * FOLLOW_EASE));
}

interface Glide { frame: number; target: number; canWrite: (from: number, to: number) => boolean; onStep?: (top: number) => void }
const glides = new WeakMap<HTMLElement, Glide>();

/**
 * The follow's glide: one loop per list, its target re-aimed by every call. Never past the end
 * (content may shrink under it); stops when `canWrite` says no (his input, another glide).
 */
export function glideScrollTo(
  el: HTMLElement,
  target: number,
  canWrite: (from: number, to: number) => boolean = () => true,
  onStep?: (top: number) => void,
): void {
  let g = glides.get(el);
  if (!g) { g = { frame: 0, target, canWrite, onStep }; glides.set(el, g); }
  g.target = target;
  g.canWrite = canWrite;
  g.onStep = onStep;
  if (g.frame) return;
  const run = g;
  const tick = () => {
    run.frame = 0;
    const to = Math.min(run.target, el.scrollHeight - el.clientHeight);
    if (!el.isConnected || !run.canWrite(el.scrollTop, to)) return;
    // Reduced motion: no glide, the list lands (C5).
    el.scrollTop = reducedMotion() ? to : glideStep(el.scrollTop, to, el.clientHeight);
    run.onStep?.(el.scrollTop);
    if (Math.abs(to - el.scrollTop) >= 1) run.frame = requestAnimationFrame(tick);
  };
  run.frame = requestAnimationFrame(tick);
}

/** Does this stick change RELEASE the follow (following -> not)? Only then does a list's follow
 *  glide end. "Not following" said again (the scroll echo of the follow's own last glide, after
 *  its stop at the answer's start) is no release, so that glide still reaches its target. */
export function followReleased(wasFollowing: boolean, next: boolean): boolean {
  return wasFollowing && !next;
}

/** Ends a list's glide (unmount, a jump of his). */
export function stopGlide(el: HTMLElement | null | undefined): void {
  if (!el) return;
  const g = glides.get(el);
  if (g?.frame) { cancelAnimationFrame(g.frame); g.frame = 0; }
}

/** Is a glide of this list running (a feed's own scroll events then are not him leaving the end)? */
export function gliding(el: HTMLElement): boolean {
  return !!glides.get(el)?.frame;
}

/** His own input on a feed's list, so its glide yields to his finger or wheel at once. */
const INPUT_YIELD_MS = 300;
const lastInput = new WeakMap<HTMLElement, number>();
function watchInput(el: HTMLElement): void {
  if (lastInput.has(el)) return;
  lastInput.set(el, -Infinity);
  const mark = () => { lastInput.set(el, performance.now()); stopGlide(el); };
  for (const ev of ['touchstart', 'wheel', 'pointerdown'] as const) el.addEventListener(ev, mark, { passive: true });
}

/** "Stay at the newest end": a phone glides once the list was drawn (chasing the end as it
 *  grows); a computer, the first fill and reduced motion land at once. */
export function followBottom(el: HTMLElement, opts: { drawn: boolean }): void {
  const end = el.scrollHeight - el.clientHeight;
  if (opts.drawn && touchScreen() && !reducedMotion() && end - el.scrollTop > 1) {
    watchInput(el);
    glideScrollTo(el, Number.POSITIVE_INFINITY, () => performance.now() - (lastInput.get(el) ?? -Infinity) >= INPUT_YIELD_MS);
    return;
  }
  stopGlide(el);
  el.scrollTop = el.scrollHeight;
}

export interface DragDismissState { fromX: number; fromY: number; way: 'v' | 'h' | null; done: boolean }

/** Pure: does this move of a touch put the keyboard away now (C7)? Mutates `s` (way, done). */
export function dragDismisses(s: DragDismissState, x: number, y: number): boolean {
  if (s.done) return false;
  const dx = Math.abs(x - s.fromX);
  const dy = y - s.fromY;
  if (s.way === null && Math.max(dx, Math.abs(dy)) > DRAG_SLOP_PX) s.way = Math.abs(dy) > dx ? 'v' : 'h';
  if (s.way !== 'v' || dy < KEYBOARD_DRAG_DISMISS_PX) return false;
  s.done = true;
  return true;
}

/** The chat's text field holding the keyboard, if any. */
function heldTextField(): HTMLElement | null {
  const held = typeof document !== 'undefined' ? document.activeElement : null;
  return held instanceof HTMLElement && held.matches('.chat-cmp-input, .chat-find-input') ? held : null;
}

function selecting(): boolean {
  const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
  return !!sel && !sel.isCollapsed;
}

export function useChatScroller(ref: RefObject<HTMLElement | null>, opts: { dismissKeyboardOnDrag?: boolean } = {}): void {
  const dismiss = !!opts.dismissKeyboardOnDrag;
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let s: DragDismissState | null = null;
    const onStart = (e: TouchEvent) => {
      s = null;
      if (!dismiss || !touchScreen() || e.touches.length !== 1 || !heldTextField() || selecting()) return;
      const t = e.target instanceof Element ? e.target : null;
      // The haptic engine's forwarded click, a menu or the composer inside the list never count.
      if (t?.closest('[data-haptic-engine], [role="menu"], .chat-cmp-card, input, textarea, [contenteditable="true"]')) return;
      s = { fromX: e.touches[0].clientX, fromY: e.touches[0].clientY, way: null, done: false };
    };
    const onMove = (e: TouchEvent) => {
      if (!s || selecting()) return;
      const t = e.touches[0];
      if (t && dragDismisses(s, t.clientX, t.clientY)) heldTextField()?.blur();
    };
    const onEnd = () => { s = null; };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: true });
    el.addEventListener('touchend', onEnd, { passive: true });
    el.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
      stopGlide(el);
    };
  }, [ref, dismiss]);
}
