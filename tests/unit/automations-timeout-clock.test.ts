import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitForExit } from '../../src/lib/automations/runner.js';
import { AWAKE_TICK_MS } from '../../src/lib/automations/awake-timer.js';

/**
 * The automation timeout is enforced on the time the run could WORK (2026-11-28, Second-brain
 * `pt-gunluk` and `darwin-sabah`: asleep 08:30:47 to 11:20:22, killed 11 s after wake as
 * "Timed out after 169m 53s"). Fake timers; the Mac's sleep is a jump of the wall clock the
 * run reads (`now`) while no timer runs, which is what a hibernate looks like to the process.
 */

const MIN = 60_000;
const TIMEOUT_MS = 10 * MIN;

let sleptWall = 0;
const now = (): number => Date.now() + sleptWall;
/** The Mac sleeps `ms`: the wall clock moves, nothing runs. */
const sleep = (ms: number): void => { sleptWall += ms; };

function fakeChild(pid: number): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess;
  (child as unknown as { pid: number }).pid = pid;
  return child;
}

/** Kills are recorded with the fake time they landed; SIGTERM closes the child, as claude does. */
function recorder(child: ChildProcess) {
  const start = Date.now();
  const kills: Array<{ signal: string; atMs: number }> = [];
  const killFn = (_pid: number, signal: NodeJS.Signals | 0): void => {
    kills.push({ signal: String(signal), atMs: Date.now() - start });
    if (signal === 'SIGTERM') queueMicrotask(() => child.emit('close', 143));
  };
  return { kills, killFn };
}

beforeEach(() => { vi.useFakeTimers(); sleptWall = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('automation timeout: stopped at its limit, sleep not counted', () => {
  it('an awake run is stopped at its limit, to the millisecond', async () => {
    const child = fakeChild(4242);
    const { kills, killFn } = recorder(child);
    const done = waitForExit(child, TIMEOUT_MS, killFn, () => {}, { now });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(kills).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(kills).toEqual([{ signal: 'SIGTERM', atMs: TIMEOUT_MS }]);
    const out = await done;
    expect(out).toMatchObject({ timedOut: true, sleptMs: 0 });
  });

  it('a 170-minute sleep 6 s into the run is not counted: it still gets its working time after wake', async () => {
    const child = fakeChild(4243);
    const { kills, killFn } = recorder(child);
    const log: string[] = [];
    const done = waitForExit(child, TIMEOUT_MS, killFn, (l) => log.push(l), { now });
    await vi.advanceTimersByTimeAsync(6_000);
    sleep(170 * MIN);
    // The pending tick runs on wake: before the fix this was the kill.
    await vi.advanceTimersByTimeAsync(AWAKE_TICK_MS);
    expect(kills).toHaveLength(0);
    expect(log.some((l) => l.includes('asleep'))).toBe(true);
    // Stopped once it has worked its limit awake; one tick of the sleep counts as work at most.
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - AWAKE_TICK_MS - 6_000 - 1);
    expect(kills).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(AWAKE_TICK_MS + 6_000);
    expect(kills).toHaveLength(1);
    const out = await done;
    expect(out.timedOut).toBe(true);
    // The recorded sleep is the gap less the one tick counted as work.
    expect(out.sleptMs).toBeGreaterThanOrEqual(170 * MIN - AWAKE_TICK_MS);
    expect(out.sleptMs).toBeLessThanOrEqual(170 * MIN);
  });

  it('a run that finishes on its own reports the sleep it went through, and is never killed', async () => {
    const child = fakeChild(4244);
    const { kills, killFn } = recorder(child);
    const done = waitForExit(child, TIMEOUT_MS, killFn, () => {}, { now });
    await vi.advanceTimersByTimeAsync(30_000);
    sleep(60 * MIN);
    await vi.advanceTimersByTimeAsync(AWAKE_TICK_MS + 40_000);
    child.emit('close', 0);
    const out = await done;
    expect(out).toMatchObject({ timedOut: false, code: 0 });
    expect(kills).toHaveLength(0);
    expect(out.sleptMs).toBeGreaterThanOrEqual(60 * MIN - AWAKE_TICK_MS);
  });
});
