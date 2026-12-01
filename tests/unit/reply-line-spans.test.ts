import { describe, expect, it } from 'vitest';
import { replyLineSpans, type ReplyPiece } from '../../dashboard/src/components/sleepy/replyLines';

/** A child at `top` of `height` px, in group `grp` (none = not a group's piece). */
const at = (top: number, height: number, grp?: string): ReplyPiece => ({ ...(grp ? { grp } : {}), top, bottom: top + height, height });

describe('replyLineSpans: a line joins only a group\'s CONSECUTIVE pieces (soru-karti C5)', () => {
  it('one span over a run of consecutive pieces', () => {
    expect(replyLineSpans([at(0, 20, 'a'), at(36, 40, 'a'), at(92, 30, 'a')])).toEqual([{ grp: 'a', top: 0, bottom: 122 }]);
  });

  it('a question card between two pieces splits the line: it never runs down the card\'s side', () => {
    const spans = replyLineSpans([at(0, 20, 'a'), at(36, 40, 'a'), at(92, 300), at(408, 30, 'a'), at(454, 30, 'a')]);
    expect(spans).toEqual([{ grp: 'a', top: 0, bottom: 76 }, { grp: 'a', top: 408, bottom: 484 }]);
    // Nothing of the line overlaps the card (92..392).
    for (const s of spans) expect(s.bottom <= 92 || s.top >= 392).toBe(true);
  });

  it('another group\'s piece splits too', () => {
    expect(replyLineSpans([at(0, 20, 'a'), at(30, 20, 'a'), at(60, 20, 'b'), at(90, 20, 'b')]))
      .toEqual([{ grp: 'a', top: 0, bottom: 50 }, { grp: 'b', top: 60, bottom: 110 }]);
  });

  it('a zero-height child neither counts nor splits', () => {
    expect(replyLineSpans([at(0, 20, 'a'), at(20, 0), at(36, 20, 'a')])).toEqual([{ grp: 'a', top: 0, bottom: 56 }]);
    // A zero-height piece of the group does not make a run of one into a line.
    expect(replyLineSpans([at(0, 20, 'a'), at(20, 0, 'a')])).toEqual([]);
  });

  it('a single piece draws nothing', () => {
    expect(replyLineSpans([at(0, 20, 'a')])).toEqual([]);
    expect(replyLineSpans([at(0, 20, 'a'), at(30, 20), at(60, 20, 'a')])).toEqual([]);
    expect(replyLineSpans([])).toEqual([]);
  });
});
