import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { waitForExit } from '../../src/lib/automations/runner.js';

/**
 * The automation timeout is enforced on the time the run could WORK. Real timers, small
 * numbers: a synchronous busy-wait stands in for the Mac sleeping, since both leave every timer
 * overdue and the wall clock jumped when the event loop runs again (2026-11-28, Second-brain
 * `pt-gunluk`: asleep 08:30:47 to 11:20:22, killed 11 s after wake as "Timed out after 169m 53s").
 */

function fakeChild(pid: number): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess;
  (child as unknown as { pid: number }).pid = pid;
  return child;
}

/** Kills are recorded with the time they landed; SIGTERM closes the fake child, as claude does. */
function recorder(child: ChildProcess, start: number) {
  const kills: Array<{ signal: string; atMs: number }> = [];
  const killFn = (_pid: number, signal: NodeJS.Signals | 0): void => {
    kills.push({ signal: String(signal), atMs: Date.now() - start });
    if (signal === 'SIGTERM') setImmediate(() => child.emit('close', 143));
  };
  return { kills, killFn };
}

function blockFor(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) { /* the machine is "asleep": nothing runs */ }
}

const TIMEOUT_MS = 400;
const CLOCK = { tickMs: 20 }; // a gap over 4 ticks (80 ms) is sleep (awake-timer.ts)
/** The stop lands within one heartbeat of the limit, plus scheduling slack. */
const MARGIN_MS = CLOCK.tickMs + 80;

describe('automation timeout: stopped at its limit, sleep not counted', () => {
  it('an awake run is stopped within a small margin of its limit', async () => {
    const child = fakeChild(4242);
    const start = Date.now();
    const { kills, killFn } = recorder(child, start);
    const out = await waitForExit(child, TIMEOUT_MS, killFn, () => {}, CLOCK);
    expect(out.timedOut).toBe(true);
    expect(out.sleptMs).toBe(0);
    expect(kills[0]).toMatchObject({ signal: 'SIGTERM' });
    expect(kills[0].atMs).toBeGreaterThanOrEqual(TIMEOUT_MS - 2);
    expect(kills[0].atMs).toBeLessThanOrEqual(TIMEOUT_MS + MARGIN_MS);
  });

  it('a sleep in the middle of a run is not counted: the run gets its full working time after wake', async () => {
    const child = fakeChild(4243);
    const start = Date.now();
    const { kills, killFn } = recorder(child, start);
    const SLEEP_MS = 1_200; // three times the whole timeout
    // The machine sleeps 60 ms into the run.
    setTimeout(() => blockFor(SLEEP_MS), 60);
    const out = await waitForExit(child, TIMEOUT_MS, killFn, () => {}, CLOCK);
    expect(out.timedOut).toBe(true);
    // Before the fix the overdue timer fired the moment the machine woke (~1 260 ms).
    // Now it stops once it has worked TIMEOUT_MS awake: wall time = sleep + limit.
    expect(out.sleptMs).toBeGreaterThanOrEqual(SLEEP_MS - CLOCK.tickMs - 40);
    const awakeAtKill = kills[0].atMs - out.sleptMs;
    expect(awakeAtKill).toBeGreaterThanOrEqual(TIMEOUT_MS - CLOCK.tickMs - 2);
    expect(awakeAtKill).toBeLessThanOrEqual(TIMEOUT_MS + MARGIN_MS);
    expect(kills[0].atMs).toBeGreaterThan(SLEEP_MS + TIMEOUT_MS - CLOCK.tickMs - 60);
  });

  it('a run that finishes on its own reports the sleep it went through, and is never killed', async () => {
    const child = fakeChild(4244);
    const start = Date.now();
    const { kills, killFn } = recorder(child, start);
    setTimeout(() => blockFor(600), 30);
    setTimeout(() => child.emit('close', 0), 700); // finishes 100 ms after wake: 130 ms awake
    const out = await waitForExit(child, TIMEOUT_MS, killFn, () => {}, CLOCK);
    expect(out).toMatchObject({ timedOut: false, code: 0 });
    expect(kills).toHaveLength(0);
    expect(out.sleptMs).toBeGreaterThan(400);
  });
});
