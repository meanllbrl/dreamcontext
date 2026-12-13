/**
 * THE SCROLL RULE of the Super chat (owner 2026-11-13, "telegram gibi", rule C): the view moves for
 * the owner's own send, and while it sits at the bottom it follows what arrives, but never past the
 * START of the new Super answer: once that start reaches the top of the view, the view stops and
 * the rest waits below the "↓ N yeni" button. Nothing else moves it (no unread cap, no re-pin of a
 * view he left). Pure and DOM-free: the pane measures, this decides.
 *
 * The "new answer" is named by an ITEM, never by a number (r1: a scroll coordinate taken once goes
 * stale when history lands late or the window trims): the row after the newest row on screen when
 * the follow began. What he was looking at then, even a row still being written, is read. For his
 * own send it is his own message, or the row after it when his message is taller than the view.
 */

/** His input this recent owns the scroller: the follow writes nothing over a live gesture. */
export const INPUT_QUIET_MS = 300;

export interface FollowStepInput {
  scrollTop: number;
  /** scrollHeight - clientHeight. */
  maxTop: number;
  /** The new answer's start in scroll coordinates (scroll-invariant), or null when nothing new yet. */
  anchorTop: number | null;
  /** How far below the view's top the answer's start rests (the rail's clearance). */
  clearance: number;
}

/**
 * Where a following view goes now. `stop`: the answer's start has reached the top, the follow ends
 * here and the view rests (the pane unpins it). Never upward: a start already above the view only
 * stops the follow where it stands.
 */
export function followStep({ scrollTop, maxTop, anchorTop, clearance }: FollowStepInput): { top: number; stop: boolean } {
  const bottom = Math.max(0, maxTop);
  if (anchorTop === null) return { top: Math.max(scrollTop, bottom), stop: false };
  const cap = Math.max(0, anchorTop - clearance);
  if (cap >= bottom) return { top: Math.max(scrollTop, bottom), stop: false };
  return { top: Math.max(scrollTop, cap), stop: true };
}

/**
 * THE FOLLOW'S GLIDE on a phone (owner 2026-12-12, iPhone: "küt küt her bir yeni satır olduğunda
 * tak diye öbür tarafa geçiyor"). The follow used to write its target at once, so every new line
 * of a streaming answer moved the view by a whole line (26-42 pt) in one frame. On a phone it now
 * closes FOLLOW_EASE of the distance per frame instead: a line arrives as a short glide and a
 * burst of lines as one continuous one. Never overshoots, never stalls under a pixel.
 */
export const FOLLOW_EASE = 0.22;
export function easeStep(from: number, to: number, ease = FOLLOW_EASE): number {
  const d = to - from;
  if (Math.abs(d) <= 1) return to;
  const step = d * ease;
  return from + (Math.abs(step) < 1 ? Math.sign(d) : step);
}

/** A write is worth making: it moves at least a pixel, and no gesture of his is in flight. */
export function shouldWrite(from: number, to: number, lastInputAt: number, now: number): boolean {
  return Math.abs(to - from) >= 1 && now - lastInputAt >= INPUT_QUIET_MS;
}

export interface RowSpan { top: number; height: number }

/**
 * The new answer's row: the row after `after` (the newest row when the follow began; -1 when the
 * transcript was empty then). -1: nothing new has arrived yet.
 */
export function answerRowAfter(rowCount: number, after: number): number {
  return after + 1 < rowCount ? after + 1 : -1;
}

/** On a phone, after his send the follow stops at the ANSWER's start, never at his own message
 *  (owner 2026-12-12): the row after his, or -1 until the answer has a row (follow to the end). */
export function answerAfterOwn(rowCount: number, own: number): number {
  return own >= 0 && own + 1 < rowCount ? own + 1 : -1;
}

/**
 * WHERE HIS OWN SEND LANDS (owner 2026-12-13: "ses kaydı attığım zaman normal mesaj atmışım gibi
 * benim mesajıma kaydırmıyor"). Text, photo, voice alike: the end of the list, where his message
 * is the last thing. When something taller than the view trails the list (a question card that
 * waits), the bare end would leave his message off screen above it: then the view lands with his
 * message at the top instead (`short`), and does not follow on to the end.
 */
export function ownSendLanding(input: { maxTop: number; ownTop: number | null; clearance: number }): { top: number; short: boolean } {
  const end = Math.max(0, input.maxTop);
  if (input.ownTop === null) return { top: end, short: false };
  const cap = Math.max(0, input.ownTop - input.clearance);
  return cap < end - 1 ? { top: cap, short: true } : { top: end, short: false };
}

/**
 * THE LIST'S BOX CHANGED HEIGHT (owner 2026-12-13: "klavye açılıyor, fırlıyor, zıplıyor"; "Telegram'da
 * kaymıyor"). A keyboard coming up or going away and a composer growing a line change the
 * SCROLLER, never the content. On a phone the view keeps its BOTTOM edge then, whether it follows
 * or rests further up: what he read last stays right above the composer, in the same frame, with
 * no glide. `bottomBefore` is where the edge was in the content (offset + height) with the old
 * box, as the scroll engine noted it at its last write or his last scroll (`viewEdgeOf`): an
 * absolute place, so nothing adds up over the frames of a keyboard's slide, and the offset as it
 * is now is never trusted (when the box grows at the end the browser has already clamped it).
 */
export function keepBottomEdge(bottomBefore: number, heightNow: number): number {
  return Math.max(0, bottomBefore - heightNow);
}

/**
 * DOES THE FOLLOW GLIDE, OR LAND? (owner 2026-12-13: "önce yukarıdan kayıyor sonra tekrar yukarı
 * dönüp tekrar kayıyor"). A glide is for growth he is watching arrive: an answer being written, a
 * step, the reply to what he just sent. Everything else lands in the same frame, before it is
 * painted: an opening, a history landing, a picture that finishes loading in a chat at rest, a
 * distance longer than the view. A glide already running is re-aimed, never cut.
 */
export function followGlides(input: { distance: number; view: number; busy: boolean; sinceSendMs: number; gliding: boolean }): boolean {
  if (input.distance <= 0 || input.view <= 0 || input.distance > input.view) return false;
  return input.gliding || input.busy || input.sinceSendMs < FOLLOW_AFTER_SEND_MS;
}
/** After his send the answer's first rows may land before the turn reads as busy. */
export const FOLLOW_AFTER_SEND_MS = 2000;

/** His own message as the anchor, unless it is taller than the view can hold with the answer's
 *  first line under it: then the row after it (the reply's start) is what must stay in view, and
 *  until that row exists there is nothing to stop at yet (-1). */
export function ownAnchorIndex(rows: readonly RowSpan[], own: number, viewHeight: number, clearance: number): number {
  if (own < 0 || own >= rows.length) return -1;
  if (rows[own].height <= viewHeight - clearance * 2) return own;
  return own + 1 < rows.length ? own + 1 : -1;
}
