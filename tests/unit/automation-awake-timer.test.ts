import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAwakeTimeout, AWAKE_TICK_MS } from '../../src/lib/automations/awake-timer.js';
import { startStallWatch } from '../../src/lib/agents/task-host.js';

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
    const t = setAwakeTimeout(fn, 2 * MIN);
    vi.setSystemTime(Date.now() - 60 * MIN);
    vi.advanceTimersByTime(AWAKE_TICK_MS);
    vi.advanceTimersByTime(2 * MIN - AWAKE_TICK_MS);
    expect(fn).not.toHaveBeenCalled();
    t.cancel();
    vi.advanceTimersByTime(60 * MIN);
    expect(fn).not.toHaveBeenCalled();
  });

  it('elapsed() reports awake time spent, so an account switch after a sleep keeps its budget', () => {
    const t = setAwakeTimeout(() => {}, 15 * MIN);
    vi.advanceTimersByTime(2 * MIN);
    vi.setSystemTime(Date.now() + 120 * MIN);
    vi.advanceTimersByTime(AWAKE_TICK_MS);
    t.cancel();
    // 2 min of work + one tick for the sleep, not 2 hours.
    expect(t.elapsed()).toBe(2 * MIN + AWAKE_TICK_MS);
  });
});

describe('startStallWatch: the task step stall watch counts awake quiet time only', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('stops a step whose transcript stays still for 30 awake minutes', () => {
    const onStall = vi.fn(() => true);
    const stop = startStallWatch({ stallMs: 30 * MIN, pollMs: MIN, size: () => 100, onStall });
    vi.advanceTimersByTime(30 * MIN);
    expect(onStall).not.toHaveBeenCalled(); // the first poll only reads the size
    vi.advanceTimersByTime(MIN);
    expect(onStall).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10 * MIN);
    expect(onStall).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not stop a step on wake after a 2-hour sleep', () => {
    const onStall = vi.fn(() => true);
    const stop = startStallWatch({ stallMs: 30 * MIN, pollMs: MIN, size: () => 100, onStall });
    vi.advanceTimersByTime(5 * MIN);
    vi.setSystemTime(Date.now() + 120 * MIN);
    vi.advanceTimersByTime(MIN);
    expect(onStall).not.toHaveBeenCalled();
    stop();
  });

  it('growth resets the quiet time, and a refused stop keeps watching', () => {
    let size = 0;
    let ready = false;
    const onStall = vi.fn(() => ready);
    const stop = startStallWatch({ stallMs: 3 * MIN, pollMs: MIN, size: () => size, onStall });
    vi.advanceTimersByTime(2 * MIN);
    size = 1;
    vi.advanceTimersByTime(3 * MIN);
    expect(onStall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MIN);
    expect(onStall).toHaveBeenCalledTimes(1);
    ready = true;
    vi.advanceTimersByTime(MIN);
    expect(onStall).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5 * MIN);
    expect(onStall).toHaveBeenCalledTimes(2);
    stop();
  });
});
