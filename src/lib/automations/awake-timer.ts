/**
 * Elapsed time that counts only the time the Mac was awake.
 *
 * A wall clock counts the hours a laptop spends asleep: on 2026-11-28 a morning
 * run started at 08:30:41, the Mac hibernated on a 1 % battery six seconds
 * later, woke at 11:20:22, and its 15-minute timer fired eleven seconds after
 * the wake, killing a run that had done six seconds of work ("Timed out after
 * 169m 53s"). A run's timeout, a task step's stall watch and the budget left
 * for an account switch are budgets for work, so a sleep must not spend them.
 *
 * Every such measure reads one stopwatch, read at least every `tickMs`: the
 * wall time between two reads is added, except when the gap is far longer than
 * a tick: then the process was frozen (system sleep) and one tick is counted.
 * A clock that steps backwards counts nothing.
 */

/** How often the awake timeout reads its stopwatch. */
export const AWAKE_TICK_MS = 15_000;
/** A gap longer than this many ticks is a sleep, not work. */
const SLEEP_GAP_TICKS = 4;

export interface AwakeClockOptions {
  /** The caller's read interval; a gap over 4x this is a sleep. */
  tickMs?: number;
  now?: () => number;
  /** Told each wall-clock gap the timer did not count (a sleep), in ms. */
  onSleep?: (sleptMs: number) => void;
}

export interface AwakeStopwatch {
  /** Awake ms since the previous read (or the start), and advance. */
  lap(): number;
  /** Total awake ms since the start (reads, so it advances too). */
  elapsed(): number;
}

export function awakeStopwatch(opts: AwakeClockOptions = {}): AwakeStopwatch {
  const tickMs = Math.max(1, opts.tickMs ?? AWAKE_TICK_MS);
  const now = opts.now ?? Date.now;
  let last = now();
  let total = 0;
  const lap = (): number => {
    const t = now();
    const gap = t - last;
    last = t;
    const slept = gap > tickMs * SLEEP_GAP_TICKS;
    const add = gap <= 0 ? 0 : slept ? tickMs : gap;
    if (slept) opts.onSleep?.(gap - tickMs);
    total += add;
    return add;
  };
  return { lap, elapsed: () => { lap(); return total; } };
}

export interface AwakeTimeout {
  cancel(): void;
  /** Awake ms spent so far. */
  elapsed(): number;
}

/** Call `fn` once `ms` of awake time has passed. */
export function setAwakeTimeout(fn: () => void, ms: number, opts: AwakeClockOptions = {}): AwakeTimeout {
  const tickMs = Math.max(1, opts.tickMs ?? AWAKE_TICK_MS);
  const watch = awakeStopwatch({ tickMs, now: opts.now, onSleep: opts.onSleep });
  let awake = 0;
  let handle: ReturnType<typeof setTimeout> | null = null;
  let done = false;

  const schedule = (): void => {
    handle = setTimeout(tick, Math.max(1, Math.min(tickMs, ms - awake)));
  };
  const tick = (): void => {
    handle = null;
    if (done) return;
    awake = watch.elapsed();
    if (awake >= ms) {
      done = true;
      fn();
      return;
    }
    schedule();
  };

  schedule();
  return {
    cancel: () => {
      if (!done) awake = watch.elapsed();
      done = true;
      if (handle) clearTimeout(handle);
      handle = null;
    },
    elapsed: () => (done ? awake : (awake = watch.elapsed())),
  };
}
