/**
 * A timeout that counts only the time the Mac was awake.
 *
 * A plain `setTimeout(fn, 15 min)` counts the hours a laptop spends asleep: on
 * 2026-11-28 a morning run started at 08:30:41, the Mac hibernated on a 1 %
 * battery six seconds later, woke at 11:20:22, and the timer fired eleven
 * seconds after the wake, killing a run that had done six seconds of work
 * ("Timed out after 169m 53s"). A run's timeout is a budget for work, so a
 * sleep must not spend it.
 *
 * The timer ticks in short steps and adds the wall time between two ticks to
 * the awake total, except when that gap is far longer than a tick: then the
 * process was frozen (system sleep) and only one tick is counted. A clock that
 * steps backwards counts nothing.
 */

/** How often the awake total is updated. */
export const AWAKE_TICK_MS = 15_000;
/** A gap longer than this many ticks is a sleep, not work. */
const SLEEP_GAP_TICKS = 4;

export interface AwakeTimeoutOptions {
  tickMs?: number;
  now?: () => number;
  /** Told each wall-clock gap the timer did not count (a sleep), in ms. */
  onSleep?: (sleptMs: number) => void;
}

/** Call `fn` once `ms` of awake time has passed; returns a cancel function. */
export function setAwakeTimeout(fn: () => void, ms: number, opts: AwakeTimeoutOptions = {}): () => void {
  const tickMs = Math.max(1, opts.tickMs ?? AWAKE_TICK_MS);
  const now = opts.now ?? Date.now;
  let awake = 0;
  let last = now();
  let handle: ReturnType<typeof setTimeout> | null = null;
  let done = false;

  const schedule = (): void => {
    handle = setTimeout(tick, Math.max(1, Math.min(tickMs, ms - awake)));
  };
  const tick = (): void => {
    handle = null;
    if (done) return;
    const t = now();
    const gap = t - last;
    last = t;
    if (gap > tickMs * SLEEP_GAP_TICKS) {
      awake += tickMs;
      opts.onSleep?.(gap - tickMs);
    } else if (gap > 0) {
      awake += gap;
    }
    if (awake >= ms) {
      done = true;
      fn();
      return;
    }
    schedule();
  };

  schedule();
  return () => {
    done = true;
    if (handle) clearTimeout(handle);
    handle = null;
  };
}
