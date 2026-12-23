/**
 * The desktop recorder's rules without a microphone (owner 2026-12-23): who holds a take, when it
 * goes on without a hand, how a thrown away one comes back, and what every key does to it. The row
 * on screen is `scripts/verify/composer-mac-recorder.mjs`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NO_TAKE, SEND_GUARD_MS, UNDO_MS, edgeFace, latchEdge, escCancelsHeld, lockKeyOf, sendIsDoubleClick, takeFace, takeReducer,
  type TakeAction, type TakeHold, type TakeState,
} from '../../dashboard/src/lib/voice/takeState.js';
import { pushToTalkAction, type PushToTalkSignal } from '../../dashboard/src/lib/voice/externalPushToTalk.js';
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

describe('the chord on a take (one table for the window and the notch)', () => {
  const sig = (edge: 'pressed' | 'released', mode: 'hold' | 'toggle' = 'hold', summon = true): PushToTalkSignal => ({ edge, mode, summon });

  it('hands free or paused: a press ends it, a release never does', () => {
    for (const f of ['locked', 'paused'] as const) {
      expect(pushToTalkAction(sig('pressed'), true, f)).toBe('stop');
      expect(pushToTalkAction(sig('released'), true, f)).toBeNull();
      expect(pushToTalkAction(sig('pressed', 'toggle'), true, f)).toBe('stop');
      // The chord belongs to another chat: this take is not its to send.
      expect(pushToTalkAction(sig('pressed'), false, f)).toBeNull();
    }
  });

  it('thrown away: the release sends nothing, a press starts the next', () => {
    expect(pushToTalkAction(sig('released'), true, 'dropped')).toBeNull();
    expect(pushToTalkAction(sig('pressed'), true, 'dropped')).toBe('restart');
    expect(pushToTalkAction(sig('pressed', 'toggle'), true, 'dropped')).toBe('restart');
    expect(pushToTalkAction(sig('pressed'), false, 'dropped')).toBeNull();
  });

  it('held or at rest: as before', () => {
    expect(pushToTalkAction(sig('released'), true, 'holding')).toBe('stop');
    expect(pushToTalkAction(sig('released'), false, 'none')).toBe('stop');
    expect(pushToTalkAction(sig('pressed'), true, 'none')).toBe('start');
    expect(pushToTalkAction(sig('pressed', 'toggle', false), true, 'none')).toBeNull();
  });

  it('thrown away or locked: the release of its chord sends nothing, whatever the last render said', () => {
    const release = (s: TakeState, rendered: 'none' | 'holding') => pushToTalkAction(sig('released'), true, edgeFace(s, rendered, 'released'));
    const held = run({ type: 'press', hold: hold({ by: 'chord' }) });
    expect(release(held, 'holding')).toBe('stop');
    expect(release(held, 'none')).toBe('stop');
    // Esc and the release in one frame, and Esc while the microphone was still opening.
    expect(release(takeReducer(held, { type: 'drop', now: 1 }), 'holding')).toBeNull();
    const early = takeReducer(held, { type: 'dropOnOpen' });
    expect(release(early, 'none')).toBeNull();
    expect(release(early, 'holding')).toBeNull();
    // …and no face flashes up when it does open.
    expect(face(early)).toBe('none');
    expect(release(takeReducer(held, { type: 'lock', now: 1 }), 'holding')).toBeNull();
    // The next press is a take of its own.
    expect(takeReducer(early, { type: 'press', hold: hold() }).dropping).toBe(false);
  });

  const FACES = ['none', 'holding', 'locked', 'paused', 'dropped'] as const;
  const latch = (edge: 'pressed' | 'released') => ({ edge, mode: 'latch' as const, summon: true });

  it('Caps Lock: the light going on begins a take, going off only ever ends one', () => {
    const on = { down: true, light: true, lit: false, running: false };
    expect(latchEdge(on)).toBe('pressed');
    expect(latchEdge({ down: false, light: false, lit: true, running: true })).toBe('released');
    // The light went off where nobody heard it: the next light is still a press.
    expect(latchEdge({ ...on, lit: true })).toBe('pressed');
    // An engine that sends a keydown for every press: the one that puts the light out starts nothing.
    expect(latchEdge({ ...on, light: false, lit: true })).toBeNull();
    expect(latchEdge({ ...on, light: false, lit: true, running: true })).toBe('pressed');

    expect(pushToTalkAction(latch('pressed'), true, 'none', false)).toBe('start');
    expect(pushToTalkAction(latch('released'), true, 'locked', true)).toBe('stop');
    for (const f of FACES) for (const mine of [true, false]) for (const owns of [true, false]) {
      expect(['stop', null]).toContain(pushToTalkAction(latch('released'), owns, f, mine));
    }
  });

  it('a chat he is not in: no key begins a take there, or ends one that is paused or another\'s', () => {
    for (const mode of ['hold', 'toggle', 'latch'] as const) {
      const press = { edge: 'pressed' as const, mode, summon: true };
      const release = { edge: 'released' as const, mode, summon: true };
      for (const f of FACES) for (const mine of [true, false]) expect(pushToTalkAction(press, false, f, mine), `${mode} ${f}`).toBeNull();
      // Left behind, so paused: Caps Lock's light, the chord, the Assistant's hotkey leave it alone.
      for (const mine of [true, false]) expect(pushToTalkAction(release, false, 'paused', mine), mode).toBeNull();
      // Begun with the mic, or by another key: not this release's.
      for (const f of FACES) expect(pushToTalkAction(release, false, f, false), `${mode} ${f}`).toBeNull();
    }
    // Its own key, let go of after he clicked into the pane beside it, still ends it.
    expect(pushToTalkAction(sig('released'), false, 'holding', true)).toBe('stop');
    expect(pushToTalkAction(latch('released'), false, 'locked', true)).toBe('stop');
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
