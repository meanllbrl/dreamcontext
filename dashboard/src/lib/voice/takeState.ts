/**
 * What a composer's recorder is doing, apart from what the microphone does (`useVoiceCapture`):
 * who holds the take, whether it goes on without a hand, and the few seconds in which a thrown
 * away one can still come back. One reducer for the phone and the Mac, pure, so every path is
 * tested without a microphone.
 */
import type { Chord } from './hotkey';

/** `pointer`: a finger or the mouse on the mic. `chord`: this window's push-to-talk keys.
 *  `global`: the Assistant's hotkey, which the shell hears over any app. */
export type TakeBy = 'pointer' | 'chord' | 'global';

export interface TakeHold {
  by: TakeBy;
  /** It goes on without a hand. */
  locked: boolean;
  /** Where the press began and which pointer it was; zeros for a key. */
  x: number;
  y: number;
  at: number;
  id: number;
  lockedAt?: number;
}

export interface TakeState {
  take: TakeHold | null;
  /** Thrown away, and still here until then: the row offers Undo. */
  dropped: { until: number } | null;
  /** He ended it and its last samples are on their way: no recorder is drawn any more. */
  ending: boolean;
  /** Thrown away before the microphone had opened: the row offers Undo once it has. */
  dropping: boolean;
}

export const NO_TAKE: TakeState = { take: null, dropped: null, ending: false, dropping: false };
/** How long a thrown away take can be brought back. */
export const UNDO_MS = 6000;
/** Send stands where the mic was: the second half of a double click must not send. */
export const SEND_GUARD_MS = 400;
/** The clock warns this many seconds before the take's limit. */
export const TAKE_WARN_LEFT_S = 10;

export type TakeAction =
  | { type: 'press'; hold: TakeHold }
  | { type: 'lock'; now: number }
  | { type: 'drop'; now: number }
  /** A drop that has to wait for the microphone to open. */
  | { type: 'dropOnOpen' }
  | { type: 'undo' }
  | { type: 'finish' }
  /** The recorder is at rest (or the take left it): nothing of it stands. */
  | { type: 'end' };

export function takeReducer(s: TakeState, a: TakeAction): TakeState {
  switch (a.type) {
    case 'press': return { ...NO_TAKE, take: a.hold };
    case 'lock': return s.take && !s.take.locked ? { ...s, take: { ...s.take, locked: true, lockedAt: a.now } } : s;
    case 'drop': return { ...NO_TAKE, dropped: { until: a.now + UNDO_MS } };
    case 'dropOnOpen': return { ...NO_TAKE, dropping: true };
    case 'undo': return s.dropped ? NO_TAKE : s;
    case 'finish': return { ...NO_TAKE, ending: true };
    case 'end': return NO_TAKE;
  }
}

/** The recorder's face. `none`: no take here (or one on its way out). */
export type TakeFace = 'holding' | 'locked' | 'paused' | 'dropped' | 'none';

/** While the microphone records and nothing ended the take, a face with a way to end it: a take
 *  nobody is known to hold reads as hands free, never as nothing. */
export function takeFace(s: TakeState, recording: boolean, paused: boolean): TakeFace {
  if (!recording || s.ending || s.dropping) return 'none';
  if (s.dropped) return 'dropped';
  if (paused) return 'paused';
  return s.take && !s.take.locked ? 'holding' : 'locked';
}

/** The face one edge of a key is read against. `rendered` can be a render old, or say `none` while
 *  the microphone is still opening, so what the state already knows wins: a take thrown away or
 *  locked under the chord hears nothing of that chord's release. */
export function edgeFace(s: TakeState, rendered: TakeFace, edge: 'pressed' | 'released'): TakeFace {
  if (s.dropped) return 'dropped';
  if (edge === 'released' && s.dropping) return 'dropped';
  if (edge === 'released' && s.take?.locked) return 'locked';
  return rendered;
}

/**
 * What a latch key (Caps Lock) does with one of its events: macOS sends a keydown when the light
 * goes on and a keyup when it goes off. `lit`: this composer began a take on the light that is on
 * now. The light going off ends a take and never begins one, in this chat or in any other that
 * hears the key; nor does the press that puts out the light of a take which ended another way.
 */
export function latchAct(e: { down: boolean; light: boolean; lit: boolean; running: boolean }): 'press' | 'end' | null {
  if (!e.down) return e.running ? 'end' : null;
  if (e.running) return 'press';
  return e.lit && !e.light ? null : 'press';
}

/** Is this press of Send the tail of the click that locked the take? */
export function sendIsDoubleClick(s: TakeState, now: number): boolean {
  return s.take?.lockedAt !== undefined && now - s.take.lockedAt < SEND_GUARD_MS;
}

/** The key that locks a take held by a chord. macOS owns Control with an arrow, so a chord with
 *  Control takes L (K when L is the chord itself). */
export function lockKeyOf(chord: Chord): { code: string; label: string } {
  if (!chord.control) return { code: 'ArrowUp', label: '↑' };
  return chord.code === 'KeyL' ? { code: 'KeyK', label: 'K' } : { code: 'KeyL', label: 'L' };
}

/** Command+Option+Esc is the system's Force Quit: a chord holding both gets no Esc hint. */
export function escCancelsHeld(chord: Chord): boolean {
  return !(chord.meta && chord.alt);
}
