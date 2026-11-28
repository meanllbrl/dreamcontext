import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAwakeTimeout, AWAKE_TICK_MS } from '../../src/lib/automations/awake-timer.js';

const MIN = 60_000;

describe('setAwakeTimeout: a run timeout counts awake time only', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-28T05:30:41Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('fires after the timeout when the Mac stays awake', () => {
    const fn = vi.fn();
    setAwakeTimeout(fn, 15 * MIN);
    vi.advanceTimersByTime(15 * MIN - 1);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not fire on wake after a long sleep (2026-11-28 darwin-sabah: 6 s of work, 170 min asleep)', () => {
    const fn = vi.fn();
    setAwakeTimeout(fn, 15 * MIN);
    vi.advanceTimersByTime(6_000);
    // The Mac hibernates: the wall clock jumps ~170 minutes, then the pending tick runs on wake.
    vi.setSystemTime(Date.now() + 170 * MIN);
    vi.advanceTimersByTime(AWAKE_TICK_MS);
    expect(fn).not.toHaveBeenCalled();
    // The run still gets (almost) its whole budget of awake time after the wake.
    vi.advanceTimersByTime(14 * MIN);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1 * MIN);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a backwards clock step spends nothing, and cancel stops it', () => {
    const fn = vi.fn();
    const cancel = setAwakeTimeout(fn, 2 * MIN);
    vi.setSystemTime(Date.now() - 60 * MIN);
    vi.advanceTimersByTime(AWAKE_TICK_MS);
    vi.advanceTimersByTime(2 * MIN - AWAKE_TICK_MS);
    expect(fn).not.toHaveBeenCalled();
    cancel();
    vi.advanceTimersByTime(60 * MIN);
    expect(fn).not.toHaveBeenCalled();
  });
});
