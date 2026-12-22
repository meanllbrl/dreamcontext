/**
 * Changing project: the one being left keeps its paint until the arriving one is drawn
 * (dashboard/src/components/layout/useInstanceHold.ts). The rule under test is WHEN it lets go:
 * the first look that finds the arriving project drawn, a hard cap, and an end at once when the
 * owner moves again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_CAP_MS, drawnFrame, holdInstance } from '../../dashboard/src/components/layout/useInstanceHold';

interface FakeEl { dataset: Record<string, string>; style: { pointerEvents: string }; count: number; getElementsByTagName(): { length: number } }
const el = (count = 0): FakeEl => {
  const self: FakeEl = { dataset: {}, style: { pointerEvents: '' }, count, getElementsByTagName: () => ({ length: self.count }) };
  return self;
};
const hold = (old: FakeEl, next: FakeEl) => holdInstance(old as unknown as HTMLElement, next as unknown as HTMLElement);
/** The fade's end is a promise: let it settle. */
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('holdInstance', () => {
  it('a project opened for the first time is held only until one look finds it drawn', async () => {
    const old = el(); const next = el(20);
    hold(old, next);
    expect(old.dataset.holding).toBe('hold');
    // A click on the project still on screen must not fall through to the one behind it.
    expect(next.style.pointerEvents).toBe('none');
    vi.advanceTimersByTime(50); // 20 elements: an empty frame
    await settle();
    expect(old.dataset.holding).toBe('hold');
    next.count = 900;
    vi.advanceTimersByTime(50); // drawn: let go, though it is still growing
    await settle();
    expect(old.dataset.holding).toBeUndefined();
    expect(next.style.pointerEvents).toBe('');
  });

  // masaustu-proje-hiz-2 (owner 2026-12-08): Tilki's chat stayed on screen for a second under
  // Second-brain's name while Second-brain, drawn from its kept answers, kept growing.
  it('the left project\'s chat never outlives the arriving project\'s first drawn frame', async () => {
    const old = el(); const next = el(400);
    hold(old, next);
    for (let t = 50; t <= HOLD_CAP_MS; t += 50) {
      next.count += 300; // a project still drawing itself, every look
      vi.advanceTimersByTime(50);
      await settle();
      expect(old.dataset.holding, `held at ${t} ms`).toBeUndefined();
    }
  });

  it('a drawer click\'s plain arrival wait is the arriving project\'s own frame', async () => {
    const old = el(); const next = el(12);
    (next as unknown as { querySelector: (s: string) => unknown }).querySelector = (sel: string) => (sel === '.agent-arriving' ? {} : null);
    hold(old, next);
    vi.advanceTimersByTime(50);
    await settle();
    expect(old.dataset.holding).toBeUndefined();
    expect(drawnFrame({ getElementsByTagName: () => ({ length: 12 }) } as never)).toBe(false);
  });

  it('a project that never draws a frame is let go at the cap', async () => {
    const old = el(); const next = el(0);
    hold(old, next);
    for (let t = 0; t < HOLD_CAP_MS - 50; t += 50) { next.count = 40; vi.advanceTimersByTime(50); }
    await settle();
    expect(old.dataset.holding).toBe('hold');
    vi.advanceTimersByTime(160);
    await settle();
    expect(old.dataset.holding).toBeUndefined();
  });

  it('ending it lets go at once and nothing fires afterwards', async () => {
    const old = el(); const next = el(1000);
    const end = hold(old, next);
    end();
    expect(old.dataset.holding).toBeUndefined();
    old.dataset.holding = 'someone-else';
    vi.advanceTimersByTime(HOLD_CAP_MS + 200);
    await settle();
    expect(old.dataset.holding).toBe('someone-else');
  });
});
