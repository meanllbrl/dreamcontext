/**
 * The chat capacity ladder never outlives what the screen says (end review r1+r2, class
 * fallback-outlives-its-turn). The grey line says "bu tur <model> ile cevaplandı"; the picker says
 * "<model> 15 dakika sonra yeniden denenir". So:
 *  - the owner's choice comes back at the first owner turn after the refused model's 15-minute
 *    mark has expired, `''` (the account default, a pane started with no `--model`) included;
 *  - while the mark is live the chat stays on the fallback, and no turn pays a known refusal again;
 *  - the owner's own `set_model` always wins;
 *  - a turn the owner stopped is never sent again, and an attempt left over from an earlier turn
 *    (it waited on the model list while the owner sent a new message) sends nothing.
 *
 * `ChatLadderTurn` is the bookkeeping `runBridgeStdio` keeps. The driver below plays the bridge's
 * part as stdio.ts wires it, with an injectable clock and mark store (never real time); the last
 * block pins that wiring in stdio.ts itself.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChatLadderTurn } from '../../../src/lib/t3-bridge/stdio.js';

const HYDROGEN = 'gemini-4-hydrogen-high';
const FLASH = 'gemini-3.8-flash-high';
const MARK_MS = 15 * 60_000;

/** The bridge's side, as stdio.ts does it, with a fake clock and the capacity marks it reads. */
function fakeBridge(initial: string) {
  let now = 1_800_000_000_000;
  const marks = new Map<string, number>();
  const ladder = new ChatLadderTurn<string>((model) => (marks.get(model) ?? 0) > now);
  let current = initial;
  const inits: string[] = [];
  const sends: Array<{ text: string; model: string }> = [];
  /** A ladder attempt waiting on the model list, started in `turn`. */
  type Pending = { turn: number; next: string; refused: string };
  return {
    ladder, inits, sends,
    get model() { return current; },
    later(ms: number) { now += ms; },
    /** An owner message while the session is idle: the new-turn branch, then the turn starts. */
    ownerTurn(text: string) {
      const back = ladder.beginOwnerTurn(text);
      if (back && back.model !== current) current = back.model;
      inits.push(current);
      sends.push({ text, model: current });
    },
    /** The turn's result was a capacity refusal of `refused` (the server's id) that ran no tool. */
    refuse(refused: string, next: string, frame: { terminal_reason?: unknown } = {}): Pending | null {
      if (!ladder.mayRetry(frame) || !ladder.prompt) return null;
      marks.set(refused, now + MARK_MS);
      return { turn: ladder.turn, next, refused };
    },
    /** The model list came back: the attempt runs only if it is still its turn's. */
    land(p: Pending | null): boolean {
      if (!p || !ladder.current(p.turn) || !ladder.prompt) return false;
      ladder.moved(current, p.next, p.refused);
      current = p.next;
      inits.push(current);
      sends.push({ text: ladder.prompt, model: current });
      return true;
    },
    setModel(model: string) { current = model; ladder.ownerSetModel(); },
    stop() { ladder.ownerStopped(); },
  };
}

describe('a pane on the account default (no --model) gets its default back', () => {
  it("'' refused on capacity, answered on Flash; once the mark expired the next turn is on '' again", () => {
    const b = fakeBridge('');
    b.ownerTurn('summarise the notes');
    expect(b.land(b.refuse(HYDROGEN, FLASH))).toBe(true);
    expect(b.sends).toEqual([{ text: 'summarise the notes', model: '' }, { text: 'summarise the notes', model: FLASH }]);
    b.later(MARK_MS + 1);
    b.ownerTurn('now the tasks');
    expect(b.model).toBe('');
    expect(b.inits).toEqual(['', FLASH, '']);
  });

  it('a chosen model comes back the same way', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('go');
    b.land(b.refuse(HYDROGEN, FLASH));
    b.later(MARK_MS + 1);
    b.ownerTurn('next');
    expect(b.model).toBe(HYDROGEN);
  });
});

describe('while the mark is live the chat stays on the fallback', () => {
  it('the next turn inside the 15 minutes stays on Flash; the check repeats until it restores', () => {
    const b = fakeBridge('');
    b.ownerTurn('one');
    b.land(b.refuse(HYDROGEN, FLASH));
    b.later(60_000);
    b.ownerTurn('two');
    expect(b.model).toBe(FLASH);
    b.later(5 * 60_000);
    b.ownerTurn('three');
    expect(b.model).toBe(FLASH);
    b.later(MARK_MS);
    b.ownerTurn('four');
    expect(b.model).toBe('');
    expect(b.inits).toEqual(['', FLASH, FLASH, FLASH, '']);
  });

  it('a second rung while the restore waits never overwrites the owner choice', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('one');
    b.land(b.refuse(HYDROGEN, FLASH));
    b.later(60_000);
    b.ownerTurn('two');
    b.land(b.refuse(FLASH, 'gemini-3.8-flash-low'));
    b.later(MARK_MS + 1);
    b.ownerTurn('three');
    expect(b.model).toBe(HYDROGEN);
  });
});

describe("the owner's own pick wins", () => {
  it('set_model between turns: nothing is set back, mark or no mark', () => {
    const b = fakeBridge('');
    b.ownerTurn('go');
    b.land(b.refuse(HYDROGEN, FLASH));
    b.setModel('gemini-3.8-flash-low');
    b.later(MARK_MS + 1);
    b.ownerTurn('next');
    expect(b.model).toBe('gemini-3.8-flash-low');
  });

  it('a turn the ladder never moved keeps its model', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('go');
    b.ownerTurn('next');
    expect(b.inits).toEqual([HYDROGEN, HYDROGEN]);
  });
});

describe('a stopped turn and a stale attempt send nothing', () => {
  it('a Stop during a capacity turn sends no retry; an aborted end sends none either', () => {
    const b = fakeBridge(HYDROGEN);
    b.ownerTurn('long job');
    b.stop();
    expect(b.refuse(HYDROGEN, FLASH)).toBeNull();
    expect(b.sends).toHaveLength(1);
    b.ownerTurn('again');
    expect(b.refuse(HYDROGEN, FLASH, { terminal_reason: 'aborted' })).toBeNull();
  });

  it('an attempt still waiting on the model list when the owner sends a new message is dropped', () => {
    const b = fakeBridge('');
    b.ownerTurn('old words');
    const waiting = b.refuse(HYDROGEN, FLASH);
    b.ownerTurn('new words');
    expect(b.land(waiting)).toBe(false);
    expect(b.sends).toEqual([{ text: 'old words', model: '' }, { text: 'new words', model: '' }]);
    expect(b.model).toBe('');
    // Nothing was moved, so nothing waits to be set back.
    b.later(MARK_MS + 1);
    b.ownerTurn('third');
    expect(b.model).toBe('');
  });
});

describe('stdio.ts wires the per-turn ladder', () => {
  const src = readFileSync(join(__dirname, '..', '..', '..', 'src', 'lib', 't3-bridge', 'stdio.ts'), 'utf-8');
  it('the mark reader is the capacity file the picker reads', () => {
    expect(src).toMatch(/new ChatLadderTurn<[^>]+>\(\(model\) => \{[\s\S]{0,300}capacityUntil\(/);
  });
  it("a new owner turn sets the owner's choice back, '' included, before it is sent", () => {
    const turn = src.slice(src.indexOf('ladder.beginOwnerTurn('));
    const send = turn.indexOf('await session.send(');
    expect(send).toBeGreaterThan(0);
    expect(turn.slice(0, send)).toMatch(/if \(back && back\.model !== currentModel\) \{ session\.setModel\(back\.model\); currentModel = back\.model; \}/);
  });
  it('an attempt checks its turn before it moves or sends; set_model and interrupt reach the bookkeeping', () => {
    const attempt = src.slice(src.indexOf('const attemptTurn = ladder.turn;'));
    expect(attempt.indexOf('ladder.current(attemptTurn)')).toBeGreaterThan(0);
    expect(attempt.indexOf('ladder.current(attemptTurn)')).toBeLessThan(attempt.indexOf('ladder.moved('));
    expect(src).toMatch(/ladder\.moved\(currentModel, step\.next, refused\);\s*session\.setModel\(step\.next\);/);
    expect(src).toMatch(/case 'set_model':[\s\S]{0,400}ladder\.ownerSetModel\(\)/);
    expect(src).toMatch(/case 'interrupt': \{[\s\S]{0,600}ladder\.ownerStopped\(\)/);
    expect(src.match(/ladder\.mayRetry\(frame\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
