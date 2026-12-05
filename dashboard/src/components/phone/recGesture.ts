/**
 * The phone's recorder gestures (owner 2026-12-05, the wide card): the mic expands into the
 * recorder the moment it is pressed, and nothing is ever sent without the send arrow.
 *  - a TAP (let go within {@link REC_TAP_MS}) keeps recording hands free: the take is locked;
 *  - a HOLD records while held; slide up past {@link REC_LOCK_PX} onto the lock to go hands free,
 *    slide left past {@link REC_CANCEL_PX} to throw the take away;
 *  - letting go of an unlocked hold PAUSES the take and opens its preview (play, record more,
 *    delete, send).
 * Each answer is one pure decision the composer asks on a move or a release.
 * Cancel wins over lock: a finger that went both ways meant to drop it.
 */
export const REC_CANCEL_PX = 80;
export const REC_LOCK_PX = 60;
/** A press shorter than this is a tap: the recorder stays open, hands free. */
export const REC_TAP_MS = 350;

export type RecMove = 'cancel' | 'lock' | 'hold';

export function recGesture(dx: number, dy: number): RecMove {
  if (dx < -REC_CANCEL_PX) return 'cancel';
  if (dy < -REC_LOCK_PX) return 'lock';
  return 'hold';
}

/**
 * What letting go means. A locked take keeps recording (`wait`); a tap locks it (`lock`); an
 * unlocked hold pauses it into the preview (`pause`). Never `send`: only the arrow sends.
 */
export function recRelease(locked: boolean, heldMs: number): 'wait' | 'lock' | 'pause' {
  if (locked) return 'wait';
  return heldMs < REC_TAP_MS ? 'lock' : 'pause';
}

/** The recorder's clock, `m:ss`. */
export function recClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
