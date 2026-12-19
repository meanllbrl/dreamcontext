/**
 * The phone's recorder gestures (owner 2026-12-05, the wide card): the mic expands into the
 * recorder the moment it is pressed.
 *  - a TAP (let go within {@link REC_TAP_MS}) keeps recording hands free: the take is locked;
 *  - a HOLD records while held; slide up past {@link REC_LOCK_PX} onto the lock to go hands free,
 *    slide left past {@link REC_CANCEL_PX} to throw the take away;
 *  - letting go of an unlocked hold ENDS the take and it goes (owner 2026-12-12, superseding the
 *    2026-12-05 pause into a preview: the release is the send, as in a phone messenger). An empty
 *    composer sends it at once; with words or attachments already in the box the take joins them
 *    as a chip (the composer's `endTake`). Pause stays a button of the hands-free recorder.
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
 * unlocked hold ends the take (`send`).
 */
export function recRelease(locked: boolean, heldMs: number): 'wait' | 'lock' | 'send' {
  if (locked) return 'wait';
  return heldMs < REC_TAP_MS ? 'lock' : 'send';
}

/** The recorder's clock, `m:ss`. */
export function recClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
