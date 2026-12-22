import { afterEach, describe, expect, it, vi } from 'vitest';
import { swallowNextClick } from '../../dashboard/src/lib/phoneHold.js';

/** A document stand-in: one capture listener list for `click`. */
function fakeDoc() {
  const ls = new Set<(e: Event) => void>();
  return {
    ls,
    addEventListener: (_t: string, fn: (e: Event) => void) => { ls.add(fn); },
    removeEventListener: (_t: string, fn: (e: Event) => void) => { ls.delete(fn); },
    click() {
      const e = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as Event;
      for (const fn of [...ls]) fn(e);
      return e as unknown as { preventDefault: ReturnType<typeof vi.fn>; stopPropagation: ReturnType<typeof vi.fn> };
    },
  };
}

describe('the click a closing tap leaves behind (review r1: close-on-lift-click-fallthrough)', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('eats exactly one click, then the next one goes through', () => {
    const doc = fakeDoc();
    swallowNextClick(400, doc as unknown as Document);
    const first = doc.click();
    expect(first.preventDefault).toHaveBeenCalled();
    expect(first.stopPropagation).toHaveBeenCalled();
    const second = doc.click();
    expect(second.preventDefault).not.toHaveBeenCalled();
    expect(doc.ls.size).toBe(0);
  });

  it('a click after the window is not eaten, and the listener is gone', () => {
    vi.useFakeTimers();
    const doc = fakeDoc();
    swallowNextClick(400, doc as unknown as Document);
    vi.advanceTimersByTime(401);
    expect(doc.ls.size).toBe(0);
    expect(doc.click().preventDefault).not.toHaveBeenCalled();
  });
});
