/**
 * hafiza-sureci, verify:big-json-load (b2): after a release the clock runs full collections until
 * one shrinks neither the committed heap nor the buffers (at most COLLECT_PASSES). One collection
 * left the native Buffer backing (freed only after its finalizer ran) and V8's emptied pages resident.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const gc = vi.fn();
vi.mock('node:vm', () => ({ runInNewContext: () => gc }));
vi.mock('node:v8', () => ({ setFlagsFromString: () => {} }));

// The vitest setup file already loaded memo-clock with the real node:vm: load a fresh copy.
vi.resetModules();
const { COLLECT_PASSES, _resetMemoClock, memoClockTick, memoLastUsedAt, registerMemo, touchMemo } = await import('../../src/lib/memo-clock.js');

const MB = 1048576;
const usage = (heapTotal: number, arrayBuffers: number) =>
  ({ rss: 300 * MB, heapUsed: 50 * MB, heapTotal: heapTotal * MB, external: 50 * MB, arrayBuffers: arrayBuffers * MB });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  gc.mockReset();
  _resetMemoClock();
  process.env.DC_RECALL_IDLE_MS = '1000';
  registerMemo('t-collect', () => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  _resetMemoClock();
  delete process.env.DC_RECALL_IDLE_MS;
});

function releaseNow(): void {
  touchMemo();
  expect(memoClockTick(memoLastUsedAt() + 2000)).toBe(true);
}

describe('memo clock collections after a release', () => {
  it('keeps collecting while the heap or the buffers shrink, up to COLLECT_PASSES', async () => {
    const seq = [usage(110, 40), usage(59, 0), usage(58, 0), usage(58, 0)];
    vi.spyOn(process, 'memoryUsage').mockImplementation(() => seq[Math.min(gc.mock.calls.length - 1, seq.length - 1)] as NodeJS.MemoryUsage);
    releaseNow();
    expect(gc).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gc).toHaveBeenCalledTimes(COLLECT_PASSES);
    expect(COLLECT_PASSES).toBe(3);
  });

  it('stops after a pass that shrank nothing', async () => {
    vi.spyOn(process, 'memoryUsage').mockImplementation(() => usage(60, 0) as NodeJS.MemoryUsage);
    releaseNow();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gc).toHaveBeenCalledTimes(2);
  });

  it('a collector that throws ends the series without throwing', async () => {
    gc.mockImplementation(() => { throw new Error('no gc'); });
    releaseNow();
    await expect(vi.advanceTimersByTimeAsync(10_000)).resolves.not.toThrow();
    expect(gc).toHaveBeenCalledTimes(1);
  });
});
