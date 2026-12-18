/**
 * THE unread rule (plan okunmadi-sayisi C1, criterion 1): one verdict per Super turn. The count
 * rises only for what comes back to him: an answer to his message (once per message), a turn in
 * which a line of his agenda enters Done or Waiting, and (elsewhere) a question to him.
 */
import { describe, expect, it } from 'vitest';
import { countsSoFar, turnCounts, type NoticeOrigin } from '../../src/lib/super/notice.js';

const facts = (origin: NoticeOrigin, over: Partial<Parameters<typeof turnCounts>[0]> = {}) => ({
  origin, refs: [] as string[], uncounted: () => true, wrote: true, agendaMoved: false, mainWork: false, ...over,
});

describe('turnCounts: the inventory rows', () => {
  it('row 1-2: an answer to his message or to his card counts once', () => {
    expect(turnCounts(facts('owner', { refs: ['m1'] }))).toBe(true);
    expect(turnCounts(facts('answer', { refs: ['a1'] }))).toBe(true);
    // The same message already counted (a second turn answering it): silent.
    expect(turnCounts(facts('owner', { refs: ['m1'], uncounted: () => false }))).toBe(false);
  });

  it('row 3: an owed turn counts when any of its messages is still uncounted', () => {
    const counted = new Set(['m1']);
    expect(turnCounts(facts('owed', { refs: ['m1', 'm2'], uncounted: (r) => !counted.has(r) }))).toBe(true);
    expect(turnCounts(facts('owed', { refs: ['m1'], uncounted: (r) => !counted.has(r) }))).toBe(false);
  });

  it('row 4: a silent owner turn, then a continuation that writes, counts once', () => {
    const counted = new Set<string>();
    const uncounted = (r: string) => !counted.has(r);
    // The owner turn wrote nothing: no count, the ref stays uncounted.
    expect(turnCounts(facts('owner', { refs: ['m1'], wrote: false, uncounted }))).toBe(false);
    // The continuation inherits the ref and writes the answer: it counts.
    expect(turnCounts(facts('continuation', { refs: ['m1'], uncounted }))).toBe(true);
    counted.add('m1');
    // A later continuation for the same message: silent.
    expect(turnCounts(facts('continuation', { refs: ['m1'], uncounted }))).toBe(false);
  });

  it('rows 5-7: a child done, progress, routine or schedule event is silent unless an agenda line moved', () => {
    expect(turnCounts(facts('event'))).toBe(false);
    expect(turnCounts(facts('event', { agendaMoved: true }))).toBe(true);
    // An agenda move with no text: nothing to read, nothing counts.
    expect(turnCounts(facts('event', { agendaMoved: true, wrote: false }))).toBe(false);
  });

  it('row 9: a recap, a hand-over or a fresh session never counts, even with an agenda move', () => {
    for (const o of ['recap', 'handover', 'fresh'] as const) {
      expect(turnCounts(facts(o, { refs: ['m1'], agendaMoved: true }))).toBe(false);
    }
  });

  it('row 10: a member Super\'s turn for main is never his news', () => {
    expect(turnCounts(facts('owner', { refs: ['m1'], mainWork: true }))).toBe(false);
    expect(turnCounts(facts('event', { agendaMoved: true, mainWork: true }))).toBe(false);
  });

  it('a turn with no refs (no message of his behind it) is silent', () => {
    expect(turnCounts(facts('owner'))).toBe(false);
    expect(turnCounts(facts('continuation'))).toBe(false);
  });
});

describe('countsSoFar: Telegram decides at emit time (C7)', () => {
  it('an answer counts before its text is known; an event counts only once its agenda line moved', () => {
    const { wrote: _w, ...owner } = facts('owner', { refs: ['m1'] });
    expect(countsSoFar(owner)).toBe(true);
    const { wrote: _w2, ...event } = facts('event');
    expect(countsSoFar(event)).toBe(false);
    expect(countsSoFar({ ...event, agendaMoved: true })).toBe(true);
  });
});
