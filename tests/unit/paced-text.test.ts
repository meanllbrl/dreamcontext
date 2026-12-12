/**
 * telefon-premium-cita F5: a streamed chunk of three lines is drawn a few words a frame on the
 * phone, so the follow is never a three-line jump behind; the backlog drains in ~DRAIN_FRAMES.
 */
import { describe, expect, it } from 'vitest';
import { DRAIN_FRAMES, MIN_STEP, createPacer, pacedStep } from '../../dashboard/src/hooks/usePacedText';

const chunk = 'The phone opens the chat, reads the transcript and draws every line it has. '.repeat(3);

describe('pacedStep', () => {
  it('never cuts a word: each frame ends at a space or the end', () => {
    let shown = 0;
    while (shown < chunk.length) {
      shown = pacedStep(chunk, shown);
      expect(shown === chunk.length || /\s/.test(chunk[shown])).toBe(true);
    }
  });

  it('a three-line chunk lands over several frames and drains within the budget', () => {
    let shown = 0; let frames = 0; let largest = 0;
    while (shown < chunk.length) { const next = pacedStep(chunk, shown); largest = Math.max(largest, next - shown); shown = next; frames++; }
    // About a third of a line a frame at the start (a line is ~45 characters on a phone).
    expect(largest).toBeLessThan(45);
    expect(frames).toBeGreaterThan(4);
    expect(frames).toBeLessThanOrEqual(14); // ~230 ms at 60 Hz: inside the 300 ms catch-up
  });

  it('a short rest shows whole; a whole text stays whole', () => {
    expect(pacedStep('ok', 0)).toBe(2);
    expect(pacedStep(chunk, chunk.length)).toBe(chunk.length);
    expect(pacedStep('a'.repeat(MIN_STEP - 1), 0)).toBe(MIN_STEP - 1);
  });

  it('a long backlog moves faster than the floor (never falls further behind)', () => {
    const long = 'word '.repeat(400);
    expect(pacedStep(long, 0)).toBeGreaterThanOrEqual(Math.ceil(long.length / DRAIN_FRAMES));
  });
});

describe('createPacer (the W4 freeze: a caught-up frame and the next chunk in one render)', () => {
  const rig = () => {
    let text = 'Haklısın, dinliyorum.';
    let shown = 0;
    const frames: Array<() => void> = [];
    const ids = new Map<number, () => void>(); let next = 0;
    const pacer = createPacer(() => text, () => shown, (n) => { shown = n; }, (cb) => { next += 1; ids.set(next, cb); frames.push(cb); return next; }, (id) => { const cb = ids.get(id); const i = cb ? frames.indexOf(cb) : -1; if (i >= 0) frames.splice(i, 1); });
    const run = () => { let n = 0; while (frames.length && n < 500) { frames.shift()!(); n++; } return n; };
    return { pacer, run, grow: (t: string) => { text += t; }, get shown() { return shown; }, get text() { return text; } };
  };

  it('catches up, then a new chunk poked after the caught-up frame starts the frames again', () => {
    const r = rig();
    r.pacer.poke();
    r.run();
    expect(r.shown).toBe(r.text.length);
    r.grow(' Şimdiye kadar not aldıklarım: ' + chunk);
    r.pacer.poke();
    r.run();
    expect(r.shown).toBe(r.text.length);
  });

  it('a chunk that lands while frames run is drawn too; a poke while running starts no second loop', () => {
    const r = rig();
    r.pacer.poke();
    r.pacer.poke();
    r.grow(' ' + chunk);
    expect(r.run()).toBeGreaterThan(1);
    expect(r.shown).toBe(r.text.length);
  });

  it('stop cancels; a poke with nothing behind does nothing', () => {
    const r = rig();
    r.pacer.poke();
    r.pacer.stop();
    expect(r.run()).toBe(0); // the cancelled frame never runs
    expect(r.shown).toBe(0);
    r.pacer.poke();
    r.run();
    expect(r.shown).toBe(r.text.length);
    r.pacer.poke();
    expect(r.run()).toBe(0);
  });
});
