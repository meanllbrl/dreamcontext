/**
 * Plan hafiza-sureci C5: one release clock for the server's recall memos. A tick releases every
 * registered memo once the quiet window has passed since the last fill or read, never inside it,
 * never twice for one quiet spell, and never on a server nothing used. A failing release does not
 * stop the others.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetMemoClock,
  memoClockTick,
  memoLastUsedAt,
  registerMemo,
  registeredMemos,
  releaseAllMemos,
  touchMemo,
} from '../../src/lib/memo-clock.js';

const MIN = 60_000;

beforeEach(() => { _resetMemoClock(); process.env.DC_RECALL_IDLE_MS = String(30 * MIN); });
afterEach(() => { _resetMemoClock(); delete process.env.DC_RECALL_IDLE_MS; });

describe('memo clock', () => {
  it('an unused server: the tick does nothing', () => {
    let released = 0;
    registerMemo('t-unused', () => { released++; });
    expect(memoLastUsedAt()).toBe(0);
    expect(memoClockTick(performance.now() + 10 * 60 * MIN)).toBe(false);
    expect(released).toBe(0);
  });

  it('releases after the window, not inside it, and once per quiet spell', () => {
    let released = 0;
    registerMemo('t-window', () => { released++; });
    touchMemo();
    const used = memoLastUsedAt();
    expect(used).toBeGreaterThan(0);
    expect(memoClockTick(used + 29 * MIN)).toBe(false);
    expect(released).toBe(0);
    expect(memoClockTick(used + 31 * MIN)).toBe(true);
    expect(released).toBe(1);
    // Nothing used since: the next tick does nothing.
    expect(memoClockTick(used + 90 * MIN)).toBe(false);
    expect(released).toBe(1);
    // Used again: released again after its own window.
    touchMemo();
    const again = memoLastUsedAt();
    expect(memoClockTick(again + 31 * MIN)).toBe(true);
    expect(released).toBe(2);
  });

  it('one release that throws never stops the others', () => {
    const order: string[] = [];
    registerMemo('t-a', () => { order.push('a'); });
    registerMemo('t-boom', () => { throw new Error('boom'); });
    registerMemo('t-b', () => { order.push('b'); });
    expect(() => releaseAllMemos()).not.toThrow();
    expect(order).toEqual(expect.arrayContaining(['a', 'b']));
  });

  it('a second registration of a name replaces the first', () => {
    let first = 0;
    let second = 0;
    registerMemo('t-same', () => { first++; });
    registerMemo('t-same', () => { second++; });
    expect(registeredMemos().filter((n) => n === 't-same')).toHaveLength(1);
    releaseAllMemos();
    expect([first, second]).toEqual([0, 1]);
  });

  it('measures on the monotonic clock (a wall clock jumping back never delays a release)', () => {
    touchMemo();
    const t = memoLastUsedAt();
    // performance.now() based: comparable with a performance.now() reading, nothing to do with Date.now().
    expect(Math.abs(t - performance.now())).toBeLessThan(1000);
  });
});
