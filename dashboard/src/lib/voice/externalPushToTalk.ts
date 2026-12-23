/**
 * Push-to-talk edges that do NOT come from this window's keyboard: the dreamcontext Assistant's
 * global hotkey, which Rust owns (`assistant://hotkey`) so it fires while another app is
 * focused. The notch forwards each edge here and the composer that owns the chord
 * (`pushToTalkScope.ts`) turns it into a take — the same `startTake`/`endTake` the keyboard and
 * the mic button drive, so a hotkey take is corrected, held for review and sent exactly like
 * any other.
 *
 * A bus rather than a prop because the notch does not render the composer: it portals a
 * `ChatPaneHost` into the session's container, and the composer sits several layers down.
 */

import type { TakeFace } from './takeState';

export type PushToTalkEdge = 'pressed' | 'released';

export interface PushToTalkSignal {
  edge: PushToTalkEdge;
  /** `hold`: pressed opens the mic, released closes it. `toggle`: each press flips it. */
  mode: 'hold' | 'toggle';
  /** This press is the one that summoned the surface (it was collapsed until now). */
  summon: boolean;
}

/** Returns true when it acted on the signal. */
type Listener = (signal: PushToTalkSignal) => boolean;

const listeners = new Set<Listener>();

export function onExternalPushToTalk(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Deliver one edge. True when some composer acted on it — in toggle mode, a press nobody
 *  acted on is the owner dismissing the surface. */
export function emitExternalPushToTalk(signal: PushToTalkSignal): boolean {
  let acted = false;
  for (const fn of listeners) if (fn(signal)) acted = true;
  return acted;
}

/** What the notch asks of a take that is already there: the shell's two keys while the chord is
 *  held (`assistant://take-key`), and the listening view's buttons. The composer stays the take's
 *  only owner; this only asks. */
export type TakeCommand = 'lock' | 'cancel' | 'pause' | 'send';

const commandListeners = new Set<(c: TakeCommand) => boolean>();

export function onTakeCommand(fn: (c: TakeCommand) => boolean): () => void {
  commandListeners.add(fn);
  return () => { commandListeners.delete(fn); };
}

/** True when some composer had a take to do it to. */
export function emitTakeCommand(c: TakeCommand): boolean {
  let acted = false;
  for (const fn of commandListeners) if (fn(c)) acted = true;
  return acted;
}

/**
 * What a composer does with one edge of a key. THE one table: this window's chord, the global one
 * and Caps Lock's light all go through it, and nothing else lets a key begin or end a take. Pure,
 * so all of it is unit-tested without a microphone.
 *
 * Every mounted composer hears every edge, so each row asks whose it is:
 * - `owns`: this chat answers the key now (it is on screen, and the one he is in). A press does
 *   nothing without it.
 * - `mine`: this very key began the take, or holds it. A release comes from a key that may have
 *   been pressed in another pane, so it is judged by the take instead: it ends its own while that
 *   still records. A paused take, or one begun another way, hears nothing from a chat he is not in.
 *
 * - hold:   pressed → start; released → stop (one still opening is cancelled by it).
 * - toggle: pressed while recording → stop; pressed on the summoning press → start; any other
 *           press → nothing (the notch reads that as "dismiss").
 * - latch:  the light going on is a toggle's press; `released` is the light going off, which ends
 *           a take and never begins one.
 * - a take that goes on without a hand, or paused: a press ends it, a release never does (typing a
 *           capital lets go of Shift too).
 * - one just thrown away: a press lets it go for good and starts the next (`restart`); the release
 *           of the chord it was held by sends nothing.
 */
export function pushToTalkAction(
  signal: Omit<PushToTalkSignal, 'mode'> & { mode: PushToTalkSignal['mode'] | 'latch' },
  owns: boolean,
  face: TakeFace,
  mine = true,
): 'start' | 'stop' | 'restart' | null {
  const recording = face === 'holding' || face === 'locked';
  if (signal.edge === 'released') {
    // `none` too: a release while the mic is still OPENING must cancel it, and `stop` is a no-op
    // when nothing is recording. A take that went hands free is no longer the hand's to end.
    if (signal.mode === 'hold') return mine && (face === 'holding' || face === 'none') ? 'stop' : null;
    if (signal.mode === 'latch') return (mine && recording) || (owns && (recording || face === 'paused')) ? 'stop' : null;
    return null;
  }
  if (!owns) return null;
  if (face === 'dropped') return 'restart';
  if (face === 'locked' || face === 'paused') return 'stop';
  if (signal.mode === 'hold') return 'start';
  if (face === 'holding') return 'stop';
  return signal.summon ? 'start' : null;
}

/**
 * The summoning press reaches the composer only AFTER the panel has opened, never in the same
 * tick. Opening the mic is synchronous WebKit audio work (the barge-in's autoplay banking, the
 * meter's `new AudioContext`), and WebKit's audio-session activation can hold the notch
 * webview's thread for seconds (1.6 s measured on 2026-09-28, longer while the screen is being
 * recorded). Done first, it stalled the resize behind it: the hotkey looked dead, the notch
 * stayed a pill. So the panel lands first, then this decides whether the press still becomes a
 * take:
 * - the panel was closed again meanwhile, or a newer press came → no;
 * - hold: only if the key is still down (a tap just opens the panel, and never touches audio);
 * - toggle: yes (the next press sends).
 */
export function summonTakeDue(mode: PushToTalkSignal['mode'], stillHeld: boolean, stillOpen: boolean, latestPress: boolean): boolean {
  if (!stillOpen || !latestPress) return false;
  return mode === 'toggle' || stillHeld;
}
