/**
 * The phone's hold-to-record gesture (plan pwa-liquid-glass D16), as one pure decision the
 * composer asks on every move of the held finger: slide left past 80 px cancels the take, slide
 * up past 60 px locks it (then Send and Cancel stand in the strip), anything else keeps recording.
 * Cancel wins over lock: a finger that went both ways meant to drop it.
 */
export const REC_CANCEL_PX = 80;
export const REC_LOCK_PX = 60;

export type RecMove = 'cancel' | 'lock' | 'hold';

export function recGesture(dx: number, dy: number): RecMove {
  if (dx < -REC_CANCEL_PX) return 'cancel';
  if (dy < -REC_LOCK_PX) return 'lock';
  return 'hold';
}

/** What letting go means: a locked take waits for Send; an unlocked one is sent now. */
export function recRelease(locked: boolean): 'wait' | 'send' {
  return locked ? 'wait' : 'send';
}
