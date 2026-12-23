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

/** What the capture itself is doing NOW, read from its own refs, never from the last render. */
export interface TakeLive { phase: 'idle' | 'opening' | 'recording' | 'uploading'; paused: boolean }

/** Where a take stands: who holds it and what the microphone does, as one word. */
export type TakeStatus =
  | 'none' | 'opening' | 'opening-locked' | 'holding' | 'locked' | 'paused' | 'dropped' | 'ended';

/** The one status a key's edge is judged by. A pause comes before the lock: a paused take is
 *  always a locked one too, and that it is paused is what counts. */
export function takeStatus(s: TakeState, live: TakeLive): TakeStatus {
  if (s.dropped || s.dropping) return 'dropped';
  if (live.phase === 'idle') return 'none';
  if (live.phase === 'uploading' || s.ending) return 'ended';
  if (live.paused) return 'paused';
  if (live.phase === 'opening') return s.take?.locked ? 'opening-locked' : 'opening';
  return s.take && !s.take.locked ? 'holding' : 'locked';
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
