/**
 * The chat capacity ladder answers ONE turn (end review r1, class fallback-outlives-its-turn). The
 * grey line says "bu tur <model> ile cevaplandı" and the picker says the owner's model is tried
 * again: so the next owner turn goes on the owner's model again, his own `set_model` wins, and a
 * turn he stopped is never sent again on another rung.
 *
 * `ChatLadderTurn` is the bookkeeping `runBridgeStdio` keeps per owner turn. The driver below plays
 * the bridge's part exactly as stdio.ts wires it (the new-turn branch sets the remembered model back
 * before the turn is sent, so its `system/init` names it; the ladder moves the model for a rung; the
 * `set_model` and `interrupt` requests), and the last case pins that wiring in stdio.ts itself.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChatLadderTurn } from '../../../src/lib/t3-bridge/stdio.js';

const HYDROGEN = 'gemini-4-hydrogen-high';
const FLASH = 'gemini-3.8-flash-high';

/** The bridge's side, as stdio.ts does it: each turn's `system/init` names the model in force. */
function fakeBridge(initial: string) {
  const ladder = new ChatLadderTurn<string>();
  let current = initial;
  const inits: string[] = [];
  const sends: Array<{ text: string; model: string }> = [];
  return {
    ladder,
    inits,
    sends,
    get model() { return current; },
    /** An owner message while the session is idle: the new-turn branch, then the turn starts. */
    ownerTurn(text: string) {
      const back = ladder.beginOwnerTurn(text);
      if (back && back !== current) current = back;
      inits.push(current);
      sends.push({ text, model: current });
    },
    /** The turn's result was a capacity refusal that ran no tool; the ladder found `next`. */
    capacity(next: string, frame: { terminal_reason?: unknown } = {}): boolean {
      if (!ladder.mayRetry(frame) || !ladder.prompt) return false;
      ladder.moved(current, next);
      current = next;
      inits.push(current);
      sends.push({ text: ladder.prompt, model: current });
      return true;
    },
    setModel(model: string) { current = model; ladder.ownerSetModel(); },
    stop() { ladder.ownerStopped(); },
  };
}

describe('the capacity ladder answers one turn, then the owner\'s model is back', () => {
  it('turn 1: Hydrogen refused on capacity, answered on Flash; turn 2 starts on Hydrogen again', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('summarise the notes');
    expect(b.capacity(FLASH)).toBe(true);
    expect(b.sends).toEqual([{ text: 'summarise the notes', model: HYDROGEN }, { text: 'summarise the notes', model: FLASH }]);
    b.ownerTurn('now the tasks');
    expect(b.model).toBe(HYDROGEN);
    expect(b.inits).toEqual([HYDROGEN, FLASH, HYDROGEN]);
  });

  it('several rungs in one turn still bring back the model the turn began on', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('go');
    b.capacity('gemini-4-hydrogen-medium');
    b.capacity(FLASH);
    expect(b.ladder.rungs).toBe(2);
    b.ownerTurn('again');
    expect(b.model).toBe(HYDROGEN);
    // And the bookkeeping starts over for the new turn.
    expect(b.ladder.rungs).toBe(0);
    expect([...b.ladder.tried]).toEqual([]);
  });

  it("the owner's set_model between turns wins: nothing is set back", () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('go');
    b.capacity(FLASH);
    b.setModel('gemini-3.8-flash-low');
    b.ownerTurn('next');
    expect(b.model).toBe('gemini-3.8-flash-low');
    expect(b.inits.at(-1)).toBe('gemini-3.8-flash-low');
  });

  it('a turn the ladder never moved keeps its model', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('go');
    b.ownerTurn('next');
    expect(b.inits).toEqual([HYDROGEN, HYDROGEN]);
  });

  it('a Stop during a capacity turn sends no retry; an aborted end sends none either', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('long job');
    b.stop();
    expect(b.capacity(FLASH)).toBe(false);
    expect(b.sends).toHaveLength(1);
    expect(b.model).toBe(HYDROGEN);
    // The next turn may climb again: a Stop is one turn's.
    b.ownerTurn('again');
    expect(b.capacity(FLASH, { terminal_reason: 'aborted' })).toBe(false);
    expect(b.capacity(FLASH)).toBe(true);
  });

  it('a still-marked model climbs again on the next turn, and its grey line shows again', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('one');
    b.capacity(FLASH);
    b.ownerTurn('two');
    expect(b.model).toBe(HYDROGEN);
    expect(b.capacity(FLASH)).toBe(true);
    expect(b.inits).toEqual([HYDROGEN, FLASH, HYDROGEN, FLASH]);
  });
});

describe('stdio.ts wires the per-turn ladder', () => {
  const src = readFileSync(join(__dirname, '..', '..', '..', 'src', 'lib', 't3-bridge', 'stdio.ts'), 'utf-8');
  it('a new owner turn sets the remembered model back before it is sent', () => {
    const turn = src.slice(src.indexOf('ladder.beginOwnerTurn('));
    const send = turn.indexOf('await session.send(');
    expect(send).toBeGreaterThan(0);
    expect(turn.slice(0, send)).toMatch(/session\.setModel\(back\);\s*currentModel = back;/);
  });
  it('a rung records the model it moved off; set_model and interrupt reach the bookkeeping', () => {
    expect(src).toMatch(/ladder\.moved\(currentModel, step\.next\);\s*session\.setModel\(step\.next\);/);
    expect(src).toMatch(/case 'set_model':[\s\S]{0,400}ladder\.ownerSetModel\(\)/);
    expect(src).toMatch(/case 'interrupt': \{[\s\S]{0,600}ladder\.ownerStopped\(\)/);
    expect(src.match(/ladder\.mayRetry\(frame\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
