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
 *  - `glideScrollTo`: the follow's glide on a phone (time based, `glideStep`: there within
 *    FOLLOW_SETTLE_MS whatever the distance), one loop per list, re-aimed by every call, ended on
 *    the spot by any input of his (`canWrite`).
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
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** The phone follow's time constant (owner 2026-12-13: "kayma hızı çok yavaş", after the 8 px a
 *  frame cap of 12 Dec): each frame closes the share of the distance that this much time is worth,
 *  whatever the distance and the frame rate, so a line and a whole card both arrive in the same
 *  short time (FOLLOW_SETTLE_MS at most, within a screen). */
export const FOLLOW_TAU_MS = 60;
/** The longest a follow within one screen takes to land. */
export const FOLLOW_SETTLE_MS = 300;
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

/**
 * WHERE THE VIEW'S BOTTOM EDGE IS, in the content (offset + height), with the height it was read
 * at. The engine notes it at every write of its own, and a list notes it on a scroll of his
 * (`noteViewEdge`), so it is never a frame behind: when the list's box then changes height (a
 * keyboard, a growing composer), the edge to keep is known exactly (`superScroll.keepBottomEdge`).
 */
const edges = new WeakMap<HTMLElement, { h: number; bottom: number }>();
export function noteViewEdge(el: HTMLElement): void {
  edges.set(el, { h: el.clientHeight, bottom: el.scrollTop + el.clientHeight });
}
export function viewEdgeOf(el: HTMLElement): { h: number; bottom: number } | null {
  return edges.get(el) ?? null;
}

/**
 * WHERE A GLIDE STARTS. Not always where the browser has the offset: when a row at the end leaves
 * in the commit its stand-in arrives in (the Working line giving way to the answer, a question
 * card to its receipt), WebKit lays the list out once in between, finds it shorter and pulls the
 * offset back by that row. Nobody asked for that move: drawn, the rows drop a row's height and
 * glide up again (measured 13 Dec, 40 and 44 px). The engine knows where the view was at its last
 * write or his last scroll, so a glide starts from THERE (never past the end, and only while the
 * box kept its height: a box that changed is `keepBottomEdge`'s). His own scroll notes the edge as
 * it goes, so a view he moved is never "put back".
 */
export function glideFrom(top: number, maxTop: number, view: number, noted: { h: number; bottom: number } | null): number {
  if (!noted || noted.h !== view) return top;
  const was = noted.bottom - noted.h;
  return was > top ? Math.max(top, Math.min(was, maxTop)) : top;
}

/** An exact landing. Returns where the list really is (the browser clamps). */
export function setScrollTop(el: HTMLElement, top: number): number {
  el.scrollTop = top;
  noteViewEdge(el);
  return el.scrollTop;
}

/** An exact move by `delta` (a hold's correction, a forwarded wheel). */
export function scrollByPx(el: HTMLElement, delta: number): number {
  el.scrollTop += delta;
  noteViewEdge(el);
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

/** The glide's smallest step: its tail ends in a few frames instead of creeping a pixel a frame. */
const GLIDE_MIN_STEP = 4;
/** This close, the glide lands on the target. */
const GLIDE_LAND_PX = 8;
/** A frame's length when none was measured, and the longest one a step is computed for (a frame
 *  that was held back never turns into one long jump's worth of "catching up"). */
const FRAME_MS = 1000 / 60;
const FRAME_MAX_MS = 50;

/** Pure: one frame of the phone glide, `dt` ms after the last. Farther than one screen (`view`: an
 *  opening, a history landing, a re-home, a card taller than the view) it lands at once: only
 *  growth he can see glides. Else it closes 1 - e^(-dt / FOLLOW_TAU_MS) of the distance (at least
 *  GLIDE_MIN_STEP), and lands exactly within GLIDE_LAND_PX: a line is there in under 100 ms, a
 *  screenful in under FOLLOW_SETTLE_MS, and no step is ever the whole of a line. */
export function glideStep(from: number, to: number, view = 0, dt = FRAME_MS, mode: 'landing' | 'live' = 'landing'): number {
  const d = to - from;
  const a = Math.abs(d);
  if (a <= GLIDE_LAND_PX || (mode === 'landing' && view > 0 && a > view)) return to;
  const share = 1 - Math.exp(-Math.min(FRAME_MAX_MS, Math.max(1, dt)) / FOLLOW_TAU_MS);
  // A tall live card crossing the viewport boundary must not turn a glide into a jump.
  const distance = view > 0 ? Math.min(a, view) : a;
  return from + Math.sign(d) * Math.min(a, Math.max(GLIDE_MIN_STEP, distance * share));
}

interface Glide { frame: number; at: number; target: number; canWrite: (from: number, to: number) => boolean; onStep?: (top: number) => void }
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
  mode: 'landing' | 'live' = 'landing',
): void {
  let g = glides.get(el);
  if (!g) { g = { frame: 0, at: 0, target, canWrite, onStep }; glides.set(el, g); }
  g.target = target;
  g.canWrite = canWrite;
  g.onStep = onStep;
  if (g.frame) return;
  const run = g;
  const tick = (now: number) => {
    run.frame = 0;
    const dt = run.at > 0 && now > run.at ? now - run.at : FRAME_MS;
    run.at = now;
    const to = Math.min(run.target, el.scrollHeight - el.clientHeight);
    if (!el.isConnected || !run.canWrite(el.scrollTop, to)) { run.at = 0; return; }
    // Reduced motion: no glide, the list lands (C5).
    const from = glideFrom(el.scrollTop, el.scrollHeight - el.clientHeight, el.clientHeight, viewEdgeOf(el));
    el.scrollTop = reducedMotion() ? to : glideStep(from, to, el.clientHeight, dt, mode);
    noteViewEdge(el);
    run.onStep?.(el.scrollTop);
    if (Math.abs(to - el.scrollTop) >= 1) run.frame = requestAnimationFrame(tick);
    else run.at = 0;
  };
  run.at = 0;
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
  if (g?.frame) { cancelAnimationFrame(g.frame); g.frame = 0; g.at = 0; }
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

/** How far below the view's top an opening lands its "New" line (a little air above it). */
export const UNREAD_LANDING_GAP_PX = 12;

/** Where a list must stand for `row` to sit `gap` px below its top (pure; the browser clamps). */
export function rowLandingTop(scrollTop: number, rowTop: number, listTop: number, gap = UNREAD_LANDING_GAP_PX): number {
  return Math.max(0, scrollTop + rowTop - listTop - gap);
}

/** A feed's opening: the "New" line near the top when there is one (Slack's way: the first unread
 *  post is the first thing he reads), else the newest end. At once (an opening, not growth he
 *  watches), unless `glide`: a phone then glides a step he can follow (a screenful or more still
 *  lands at once, `glideStep`). Only the rows this leaves on screen count as seen. */
export function landAtUnread(el: HTMLElement, divider: Element | null, opts: { glide?: boolean } = {}): void {
  const target = divider
    ? rowLandingTop(el.scrollTop, divider.getBoundingClientRect().top, el.getBoundingClientRect().top)
    : el.scrollHeight;
  if (opts.glide && touchScreen() && !reducedMotion()) {
    if (!gliding(el)) noteViewEdge(el);
    glideScrollTo(el, target);
    return;
  }
  stopGlide(el);
  el.scrollTop = target;
  noteViewEdge(el);
}

/** How close to the end still counts as "at the bottom" (a row's worth of slack). */
export const FEED_AT_BOTTOM_PX = 48;
/** How long a bare opening waits for its fresh feed's "New" line (a refetch over a slow tunnel);
 *  after that a new post is live growth: it follows the bottom, never re-lands. */
export const BARE_WAIT_MS = 5000;

/** The row a list's reader is on: the first row whose bottom is below the view's top, and how far
 *  its top sits from the view's top. The list's rows are the children of its first child (the
 *  stream's inner column). Null for an empty list. */
export interface RowAnchor { row: Element; offset: number }
/** Inside a message that starts above the view and holds a drawing: the part of it at the view's
 *  top, so the drawing above his line may grow and the line stays. */
function partOf(row: Element, top: number): RowAnchor | null {
  if (row.getBoundingClientRect().top >= top) return null;
  for (const part of Array.from(row.querySelectorAll?.('[data-hold-part]') ?? [])) {
    const r = part.getBoundingClientRect();
    if (r.bottom > top) return { row: part, offset: r.top - top };
  }
  return null;
}

export function captureRowAnchor(el: HTMLElement, rows: ArrayLike<Element> | undefined = el.firstElementChild?.children): RowAnchor | null {
  if (!rows || rows.length === 0) return null;
  const top = el.getBoundingClientRect().top;
  let first: RowAnchor | null = null;
  for (const row of Array.from(rows)) {
    const r = row.getBoundingClientRect();
    if (r.bottom <= top) continue;
    // Below the view: what stands at its top is all there is to hold.
    if (first && r.top >= top + el.clientHeight) return first;
    const at = { row, offset: r.top - top };
    // A message in view before a divider above it: the day and "New" lines come and go.
    if ((row as HTMLElement).dataset?.itemId) return partOf(row, top) ?? at;
    first ??= at;
  }
  return first;
}

/** Pure: where the list must stand so a row that moved from `before` to `now` (px below the view's
 *  top) is back where he saw it. */
export function heldTop(scrollTop: number, before: number, now: number): number {
  return Math.max(0, scrollTop + now - before);
}

/** Puts `a`'s row back at the height he saw it. False when it cannot: the row left the list, or the
 *  list is put away or gliding. */
export function holdRow(el: HTMLElement, a: RowAnchor | null): boolean {
  if (!a || !a.row.isConnected || el.clientHeight === 0 || gliding(el)) return false;
  const now = a.row.getBoundingClientRect().top - el.getBoundingClientRect().top;
  if (Math.abs(now - a.offset) >= 1) setScrollTop(el, heldTop(el.scrollTop, a.offset, now));
  return true;
}

/**
 * A LIST KEEPS ITS PLACE WHEN ITS BOX OR ITS ROWS CHANGE SIZE (owner 18 Dec, 0.50.6: "thread
 * detayını açınca ekran kayıyor"). Opening a thread on a computer puts its panel beside the feed:
 * the feed loses 560 px of width, every post wraps to more lines and the content grows by screens,
 * while the offset stays the same number, so the view slid up to posts from hours earlier. The
 * chat pane always held its place on a resize (`ChatPane`'s ResizeObserver); the Threads lists did
 * not. Now any change of the list's box (a panel opening or closing, a window resize, a keyboard)
 * or of its content not drawn by a commit (a picture loading, a card growing) keeps what he was
 * reading: at the bottom, the bottom; further up, the row he was on, at the same height. A phone's
 * follow glide already aims at the end, so it is left alone. Takes the list's at-bottom state;
 * returns the note of the reader's row (`note`), for the list's own writes and its scroll, and
 * `hold`, which puts that row back after a commit of the list's own. A list put away (another page
 * in front: `display: none`, a box of 0) notes nothing, so the place he left is the one it is
 * drawn at when it comes back (owner 24 Dec).
 *
 * A scroll that comes with a box of another size is the layout's, not his: WebKit moves the offset
 * itself when the box narrows and fires that scroll BEFORE the observer runs (measured 18 Dec: the
 * feed read 77 px above its end, "not at the bottom", and the observer then kept the wrong place).
 * `note(true)` (a scroll) then notes nothing and answers false, so the list keeps its last
 * at-bottom state too; the observer, a moment later, puts the place back and notes it. The lists
 * also turn the browser's own scroll anchoring off (`overflow-anchor: none`), as the chat pane does.
 */
export function boxChanged(noted: { w: number; h: number } | null, w: number, h: number): boolean {
  return !!noted && (noted.w !== w || noted.h !== h);
}
export function useHoldPlace(ref: RefObject<HTMLElement | null>, atBottom: { current: boolean }): { note(fromScroll?: boolean): boolean; hold(): boolean } {
  const anchor = useRef<RowAnchor | null>(null);
  const box = useRef<{ w: number; h: number } | null>(null);
  const capture = (el: HTMLElement) => {
    if (el.clientHeight > 0) anchor.current = captureRowAnchor(el);
    box.current = { w: el.clientWidth, h: el.clientHeight };
  };
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    capture(el);
    const ro = new ResizeObserver(() => {
      if (!el.isConnected || el.clientHeight === 0 || gliding(el)) { capture(el); return; }
      if (atBottom.current) {
        if (el.scrollHeight - el.clientHeight - el.scrollTop >= 1) setScrollTop(el, el.scrollHeight);
      } else holdRow(el, anchor.current);
      capture(el);
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `capture` only writes refs
  }, [ref, atBottom]);
  return {
    note: (fromScroll = false) => {
      const el = ref.current;
      if (!el || el.clientHeight === 0) return false;
      if (fromScroll && boxChanged(box.current, el.clientWidth, el.clientHeight)) return false;
      capture(el);
      return true;
    },
    hold: () => !!ref.current && holdRow(ref.current, anchor.current),
  };
}

/**
 * THE opening of a Threads list (the channel feed and the phone conversation share it; owner
 * 2026-12-16, "okunmadığım yerden başlamalı scroll"). Each opening (`epoch`) lands on the "New"
 * line (`divider` finds it), else at the newest end. An opening that found no line (the cached
 * feed was all read, the fresh posts are still on the way) lands again on the first line that
 * appears (`anchor` goes from null to a ref) within BARE_WAIT_MS, until he scrolls himself: his
 * own input ends it.
 * After that a new post (`last`) follows only if he was at the bottom, or when the message
 * he just sent from this screen's box arrives (`sent`: its ref, null until it is in the list; one
 * he wrote elsewhere moves nothing; owner 2026-12-24). An opening that brings him BACK (`resume`)
 * lands where he left the list instead: at the end, the end with whatever came since; further up,
 * the same message at the same height (gone from the list: as any opening). Returns the list's
 * onScroll.
 */
export function useUnreadLanding(
  ref: RefObject<HTMLElement | null>,
  { last, anchor, divider, epoch = 0, resume = false, sent = null }: { last: string; anchor: string | null; divider: string; epoch?: number; resume?: boolean; sent?: string | null },
): () => void {
  const landed = useRef(false);
  const bare = useRef(false);
  const landedAt = useRef(0);
  const atBottom = useRef(true);
  const sentRef = useRef(sent);
  const epochRef = useRef(epoch);
  const back = useRef(false);
  if (epochRef.current !== epoch) {
    epochRef.current = epoch;
    if (resume && landed.current) back.current = true; else landed.current = false;
  }
  const measure = (el: HTMLElement) => { atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FEED_AT_BOTTOM_PX; };
  // His own scroll (finger, wheel, key) ends the wait for a line: he chose where to read.
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const mine = () => { bare.current = false; };
    const evs = ['touchstart', 'wheel', 'pointerdown', 'keydown'] as const;
    for (const ev of evs) el.addEventListener(ev, mine, { passive: true });
    return () => { for (const ev of evs) el.removeEventListener(ev, mine); };
  }, [ref]);
  // Every list this opens also keeps its place when its box changes (a thread panel beside it).
  // The anchor is noted at each scroll and after each of this hook's own writes, never per
  // commit: the commit that opens a thread panel has already narrowed the list by then.
  const place = useHoldPlace(ref, atBottom);
  useLayoutEffect(() => {
    const el = ref.current;
    // Put away (another page in front) nothing can be measured: the opening that shows it does this.
    if (!el || !last || el.clientHeight === 0) return;
    const justSent = sent !== null && sent !== sentRef.current;
    if (sent !== null) sentRef.current = sent;
    if (back.current) {
      back.current = false;
      bare.current = false;
      if (justSent) atBottom.current = true;
      if (atBottom.current) landAtUnread(el, null);
      else if (!place.hold()) landed.current = false;
      if (landed.current) { place.note(); return; }
    }
    if (!landed.current) {
      landed.current = true;
      const line = el.querySelector(divider);
      bare.current = !line;
      landedAt.current = performance.now();
      landAtUnread(el, line);
      measure(el);
      place.note();
      return;
    }
    if (justSent) { bare.current = false; atBottom.current = true; }
    if (bare.current && performance.now() - landedAt.current > BARE_WAIT_MS) bare.current = false;
    if (bare.current && anchor) {
      const line = el.querySelector(divider);
      if (line) { bare.current = false; landAtUnread(el, line, { glide: true }); place.note(); return; }
    }
    if (atBottom.current) followBottom(el, { drawn: true });
    else place.hold();
    place.note();
  }, [ref, last, anchor, divider, epoch, sent]);
  return () => {
    const el = ref.current;
    // A scroll the layout made (the box changed size) is not his: the observer puts the place back.
    if (!el || !place.note(true)) return;
    atBottom.current = gliding(el) || el.scrollHeight - el.scrollTop - el.clientHeight <= FEED_AT_BOTTOM_PX;
  };
}

/** "Stay at the newest end": a phone glides once the list was drawn (chasing the end as it
 *  grows); a computer, the first fill and reduced motion land at once. */
export function followBottom(el: HTMLElement, opts: { drawn: boolean }): void {
  const end = el.scrollHeight - el.clientHeight;
  if (opts.drawn && touchScreen() && !reducedMotion() && end - el.scrollTop > 1) {
    watchInput(el);
    // A feed's list notes no scroll of his: a glide that starts now starts where the list IS
    // (`glideFrom` trusts the note only for a list that keeps it current, the chat pane's).
    if (!gliding(el)) noteViewEdge(el);
    glideScrollTo(el, Number.POSITIVE_INFINITY, () => performance.now() - (lastInput.get(el) ?? -Infinity) >= INPUT_YIELD_MS);
    return;
  }
  stopGlide(el);
  el.scrollTop = el.scrollHeight;
  noteViewEdge(el);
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
