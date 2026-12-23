/**
 * The desktop recorder's rules without a microphone (owner 2026-12-23): who holds a take, when it
 * goes on without a hand, how a thrown away one comes back, and what every key does to it. The row
 * on screen is `scripts/verify/composer-mac-recorder.mjs`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NO_TAKE, SEND_GUARD_MS, UNDO_MS, escCancelsHeld, lockKeyOf, sendIsDoubleClick, takeFace, takeReducer, takeStatus,
  type TakeAction, type TakeBy, type TakeHold, type TakeLive, type TakeState, type TakeStatus,
} from '../../dashboard/src/lib/voice/takeState.js';
import { takeKeyAct, type TakeKeyAct, type TakeKeyEdge } from '../../dashboard/src/lib/voice/externalPushToTalk.js';
import { recGesture, recRelease } from '../../dashboard/src/components/phone/recGesture.js';
import { parseHotkey } from '../../dashboard/src/lib/voice/hotkey.js';

const hold = (o: Partial<TakeHold> = {}): TakeHold => ({ by: 'pointer', locked: false, x: 0, y: 0, at: 1000, id: 1, ...o });
const run = (...a: TakeAction[]): TakeState => a.reduce(takeReducer, NO_TAKE);
const face = (s: TakeState, paused = false) => takeFace(s, true, paused);

describe('the take state', () => {
  it('a click is hands free, a hold is not, and a slide up makes it so', () => {
    expect(face(run({ type: 'press', hold: hold() }))).toBe('holding');
    expect(recRelease(false, 120)).toBe('lock');
    expect(recRelease(false, 900)).toBe('send');
    expect(recGesture(0, -61)).toBe('lock');
    expect(recGesture(-81, 0)).toBe('cancel');
    // Anywhere else, outside the button too, it is still held: letting go ends it.
    expect(recGesture(200, 300)).toBe('hold');
    expect(face(run({ type: 'press', hold: hold() }, { type: 'lock', now: 1200 }))).toBe('locked');
  });

  it('while the microphone records there is always a face that can end it', () => {
    expect(face(NO_TAKE)).toBe('locked');
    expect(face(NO_TAKE, true)).toBe('paused');
    expect(takeFace(run({ type: 'press', hold: hold() }), false, false)).toBe('none');
    // He ended it: its last samples are on their way, no row flashes up.
    expect(face(run({ type: 'press', hold: hold() }, { type: 'finish' }))).toBe('none');
  });

  it('a thrown away take stands six seconds, and Undo shows the same take, paused', () => {
    const s = run({ type: 'press', hold: hold() }, { type: 'drop', now: 5000 });
    expect(s.dropped).toEqual({ until: 5000 + UNDO_MS });
    expect(UNDO_MS).toBe(6000);
    expect(face(s, true)).toBe('dropped');
    expect(face(takeReducer(s, { type: 'undo' }), true)).toBe('paused');
    // The next press lets it go and is a take of its own.
    const next = takeReducer(s, { type: 'press', hold: hold({ at: 6000 }) });
    expect(next.dropped).toBeNull();
    expect(face(next)).toBe('holding');
  });

  it('Send in the mic\'s place ignores the second half of a double click', () => {
    const s = run({ type: 'press', hold: hold() }, { type: 'lock', now: 1100 });
    expect(sendIsDoubleClick(s, 1100 + SEND_GUARD_MS - 1)).toBe(true);
    expect(sendIsDoubleClick(s, 1100 + SEND_GUARD_MS)).toBe(false);
    // Undone, paused by a tab switch, or begun hands free: no click locked it.
    expect(sendIsDoubleClick(NO_TAKE, 0)).toBe(false);
    // Locking twice does not move the guard.
    expect(takeReducer(s, { type: 'lock', now: 9000 })).toBe(s);
  });
});

describe('every key on every take in every chat (one table)', () => {
  // How the composer has each status: its take state, and what the capture does at that moment.
  // Caps Lock and toggle takes are locked from the start; any desktop take is once it pauses.
  const at = (by: TakeBy, locked: boolean, ...then: TakeAction[]) => run({ type: 'press', hold: hold({ by, locked }) }, ...then);
  const live = (phase: TakeLive['phase'], paused = false): TakeLive => ({ phase, paused });
  const STATUS: Record<TakeStatus, (by: TakeBy) => [TakeState, TakeLive]> = {
    none: () => [NO_TAKE, live('idle')],
    opening: (by) => [at(by, false), live('opening')],
    'opening-locked': (by) => [at(by, true), live('opening')],
    holding: (by) => [at(by, false), live('recording')],
    locked: (by) => [at(by, true), live('recording')],
    paused: (by) => [at(by, true), live('recording', true)],
    dropped: (by) => [at(by, true, { type: 'drop', now: 1 }), live('recording', true)],
    ended: (by) => [at(by, true, { type: 'finish' }), live('uploading')],
  };

  // One row per edge. `same`: the chat he is in. `other`: a chat he left, or the pane beside.
  // `own`: the take was begun by this very key; `not`: with the mic, or by another key.
  // Letters: S starts, R restarts, X ends it, . nothing. In this order of status:
  const ORDER: TakeStatus[] = ['none', 'opening', 'opening-locked', 'holding', 'locked', 'paused', 'dropped', 'ended'];
  type Row = [string, Omit<TakeKeyEdge, 'key'>, { same: { own: string; not: string }; other: { own: string; not: string } }];
  const NOTHING = { own: '........', not: '........' };
  const both = (x: string) => ({ own: x, not: x });
  const light = (on: boolean) => ({ on, mine: false });
  const ROWS: Row[] = [
    //                                                                             no o ol h l p d e
    ['hold, pressed', { kind: 'hold', edge: 'pressed' }, { same: both('SSS.XXRS'), other: NOTHING }],
    ['hold, let go', { kind: 'hold', edge: 'released' }, { same: { own: '.X.X....', not: '........' }, other: { own: '.X.X....', not: '........' } }],
    ['toggle, the press that may begin', { kind: 'toggle', edge: 'pressed', summon: true }, { same: both('SSSXXXRS'), other: NOTHING }],
    ['toggle, the press that dismisses', { kind: 'toggle', edge: 'pressed', summon: false }, { same: both('...XXXR.'), other: NOTHING }],
    ['toggle, let go', { kind: 'toggle', edge: 'released' }, { same: NOTHING, other: NOTHING }],
    ['Caps Lock, light on', { kind: 'light', edge: 'pressed', light: light(true) }, { same: both('SSSXX.RS'), other: NOTHING }],
    ['Caps Lock, light off', { kind: 'light', edge: 'released', light: light(false) }, { same: both('.XXXX...'), other: { own: '.XXXX...', not: '........' } }],
    // An engine that sends a keydown for every press: the one that puts the light out.
    ['Caps Lock, a keydown that puts the light out', { kind: 'light', edge: 'pressed', light: light(false) }, { same: { own: '...XX.R.', not: 'SSSXX.RS' }, other: NOTHING }],
  ];
  const LETTER: Record<string, TakeKeyAct> = { S: 'start', R: 'restart', X: 'stop', '.': null };
  const act = (e: Omit<TakeKeyEdge, 'key'>, key: TakeBy, status: TakeStatus, owns: boolean, own: boolean) => {
    const by: TakeBy = own ? key : 'pointer';
    const [state, now] = STATUS[status](by);
    expect(takeStatus(state, now)).toBe(status);
    // As the composer asks: from the state, never from a status worked out by hand.
    return takeKeyAct({ ...e, key, ...(e.light ? { light: { ...e.light, mine: own } } : {}) }, { owns, status: takeStatus(state, now), by: state.take?.by ?? null });
  };

  for (const [name, edge, want] of ROWS) for (const key of ['chord', 'global'] as const) {
    if (edge.kind === 'light' && key === 'global') continue; // The hotkey is never a light.
    for (const chat of ['same', 'other'] as const) for (const whose of ['own', 'not'] as const) {
      it(`${name} (${key}), ${chat} chat, ${whose === 'own' ? 'its own' : 'another\'s'} take`, () => {
        expect(ORDER).toHaveLength(Object.keys(STATUS).length);
        const got = ORDER.map((s) => act(edge, key, s, chat === 'same', whose === 'own'));
        expect(Object.fromEntries(ORDER.map((s, i) => [s, got[i]]))).toEqual(Object.fromEntries(ORDER.map((s, i) => [s, LETTER[want[chat][whose][i]]])));
      });
    }
  }

  it('a paused take is ended by a press of its chat\'s key and by nothing else', () => {
    for (const [, edge] of ROWS) for (const owns of [true, false]) for (const own of [true, false]) {
      const what = act(edge, 'chord', 'paused', owns, own);
      expect(what === 'stop').toBe(owns && edge.edge === 'pressed' && edge.kind !== 'light');
    }
  });

  it('a light begins only what follows it: a take sent while it is on, then one with the mic, is not its', () => {
    const [state, now] = STATUS.locked('pointer');
    expect(takeKeyAct({ kind: 'light', edge: 'released', key: 'chord', light: { on: false, mine: true } }, { owns: false, status: takeStatus(state, now), by: 'pointer' })).toBeNull();
  });

  it('what the state knows wins over a capture that is still a step behind', () => {
    const held = at('chord', false);
    // Esc and the release in one frame, and Esc while the microphone was still opening.
    expect(takeStatus(takeReducer(held, { type: 'drop', now: 1 }), live('recording'))).toBe('dropped');
    const early = takeReducer(held, { type: 'dropOnOpen' });
    expect(takeStatus(early, live('opening'))).toBe('dropped');
    // …and no face flashes up when it does open.
    expect(face(early)).toBe('none');
    expect(takeStatus(takeReducer(held, { type: 'lock', now: 1 }), live('opening'))).toBe('opening-locked');
    // Left while the microphone was still opening: it is paused as soon as it opens.
    expect(takeStatus(held, live('opening', true))).toBe('paused');
    // A capture that failed leaves nothing for a key to end.
    expect(takeStatus(at('global', true), live('idle'))).toBe('none');
    // The next press is a take of its own.
    expect(takeReducer(early, { type: 'press', hold: hold() }).dropping).toBe(false);
  });

  it('the lock key is up, or L where macOS owns Control with the arrows', () => {
    expect(lockKeyOf(parseHotkey('Shift+KeyV')!).code).toBe('ArrowUp');
    expect(lockKeyOf(parseHotkey('Control+KeyV')!)).toEqual({ code: 'KeyL', label: 'L' });
    expect(lockKeyOf(parseHotkey('Control+KeyL')!).code).toBe('KeyK');
    expect(escCancelsHeld(parseHotkey('Alt+Space')!)).toBe(true);
    expect(escCancelsHeld(parseHotkey('Meta+Alt+KeyV')!)).toBe(false);
  });
});

describe('the composer around it', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), 'dashboard/src', p), 'utf8');
  const composer = read('components/sleepy/chat/Composer.tsx');

  it('the first message settles the chat\'s recordings, and a removed one leaves no copy', () => {
    expect(composer).toMatch(/if \(wasFresh && isDesktop\(\)\) settleMacTakes\(vault, convId\);/);
    expect(composer).toMatch(/void chipAudio\.get\(c\.id\)\?\.copy\?\.drop\(\);\s*chipAudio\.delete/);
    expect(composer).toMatch(/if \(audio\?\.copy\) void audio\.copy\.drop\(\);\s*else if \(stored\) void deleteMacTake/);
  });

  it('a recording owns Esc before the surface folds or a filter ends', () => {
    expect(read('components/sleepy/AgentSurface.tsx').match(/takeOwnsEsc\(\)/g)).toHaveLength(2);
  });
});
