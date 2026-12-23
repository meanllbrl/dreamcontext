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

import type { TakeBy, TakeStatus } from './takeState';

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

/** The three ways a key works a take: held down, pressed once and once more, or a light. */
export type TakeKeyKind = 'hold' | 'toggle' | 'light';
export type TakeKeyAct = 'start' | 'restart' | 'stop' | null;
type KeyTable = Record<TakeStatus, Record<TakeKeyKind, TakeKeyAct>>;

/** Pressed, or Caps Lock's light going on, in the chat that answers the key. In any other: nothing.
 *  While the microphone opens the capture's own guard says whether a press is a new take. */
const PRESS: KeyTable = {
  'none':           { hold: 'start',   toggle: 'start',   light: 'start' },
  'opening':        { hold: 'start',   toggle: 'start',   light: 'start' },
  'opening-locked': { hold: 'start',   toggle: 'start',   light: 'start' },
  'holding':        { hold: null,      toggle: 'stop',    light: 'stop' },
  'locked':         { hold: 'stop',    toggle: 'stop',    light: 'stop' },
  'paused':         { hold: 'stop',    toggle: 'stop',    light: null },
  'dropped':        { hold: 'restart', toggle: 'restart', light: 'restart' },
  'ended':          { hold: 'start',   toggle: 'start',   light: 'start' },
};

/** Let go of, or the light going off. It never begins a take, and never ends a paused one. */
const RELEASE: KeyTable = {
  'none':           { hold: null,   toggle: null, light: null },
  'opening':        { hold: 'stop', toggle: null, light: 'stop' },
  'opening-locked': { hold: null,   toggle: null, light: 'stop' },
  'holding':        { hold: 'stop', toggle: null, light: 'stop' },
  'locked':         { hold: null,   toggle: null, light: 'stop' },
  'paused':         { hold: null,   toggle: null, light: null },
  'dropped':        { hold: null,   toggle: null, light: null },
  'ended':          { hold: null,   toggle: null, light: null },
};

export interface TakeKeyEdge {
  kind: TakeKeyKind;
  edge: PushToTalkEdge;
  /** Whose key: this window's (`chord`, Caps Lock too) or the Assistant's hotkey (`global`). */
  key: TakeBy;
  /** Toggle only: this press may begin a take. The notch's second press may not: it dismisses. */
  summon?: boolean;
  /** Caps Lock only: the light after this event, and whether a take was begun on it here. */
  light?: { on: boolean; mine: boolean };
}

/**
 * THE one place that lets a key begin or end a take: this window's chord, Caps Lock's light and the
 * Assistant's hotkey. Every mounted composer hears every edge, so the answer always reads the take's
 * status and the chat together. Pure: the whole table is a test (`mac-take-bar.test.ts`).
 *
 * - `owns`: this chat answers the key now (it is on screen, and the one he is in). A press does
 *   nothing without it.
 * - `by`: what the take was begun with. A release may come after he clicked into the pane beside,
 *   so it is judged by the take: a held key ends only the take it holds, a light going off the one
 *   it began, or the one in the chat he is in.
 */
export function takeKeyAct(e: TakeKeyEdge, chat: { owns: boolean; status: TakeStatus; by: TakeBy | null }): TakeKeyAct {
  if (e.edge === 'pressed') {
    const act = chat.owns ? PRESS[chat.status][e.kind] : null;
    if (act !== 'start') return act;
    if (e.kind === 'toggle' && !e.summon) return null;
    // An engine that sends a keydown for every press puts the light out with one too: the light of
    // a take which already ended another way begins nothing.
    if (e.kind === 'light' && e.light && !e.light.on && e.light.mine) return null;
    return act;
  }
  const its = chat.by === e.key && (e.kind !== 'light' || e.light?.mine === true);
  return its || (e.kind === 'light' && chat.owns) ? RELEASE[chat.status][e.kind] : null;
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
