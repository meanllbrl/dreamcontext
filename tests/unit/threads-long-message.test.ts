import { describe, expect, it } from 'vitest';
import { FOLD_LINES, foldCut } from '../../dashboard/src/components/threads/LongMessage';

describe('foldCut: where a long Threads message is folded on the phone', () => {
  const line = 25;
  it('shows a short message whole, and one with only a line or two more', () => {
    expect(foldCut(line * 3, line)).toBeNull();
    expect(foldCut(line * (FOLD_LINES + 2), line)).toBeNull();
  });
  it('folds a long one at six lines', () => {
    expect(foldCut(line * (FOLD_LINES + 3), line)).toBe(line * FOLD_LINES);
    expect(foldCut(line * 80, line)).toBe(line * FOLD_LINES);
  });
  it('never cuts through a picture', () => {
    expect(foldCut(900, line, [{ top: 100, bottom: 400 }])).toBe(400);
    expect(foldCut(420, line, [{ top: 100, bottom: 400 }])).toBeNull();
  });
  it('leaves a message it cannot measure whole', () => {
    expect(foldCut(0, line)).toBeNull();
    expect(foldCut(900, Number.NaN)).toBeNull();
  });
});
