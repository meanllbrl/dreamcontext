/**
 * The line the recall worker runs its short queries in (QUEUED_RECALL_OPS), one at a time and in
 * arrival order. Run side by side they share one event loop and the model threads, so a burst of
 * hooks all finished together, every one past its 5 s deadline, and the worker stayed busy long
 * after every caller had gone. In a line the early ones answer in time, a query whose caller
 * already stopped waiting is never computed, and one that cannot be answered in time at the usual
 * pace is refused at once, so its hook goes on by itself now instead of at its deadline.
 */

export interface QueryLane {
  /**
   * Run `run` in its turn, or call `refuse` (now, or when its turn comes) when it cannot answer
   * before `notAfter` (epoch ms; null = no deadline, always runs).
   */
  submit(notAfter: number | null, run: () => Promise<void>, refuse: () => Promise<void>): void;
  /** The usual time of one query (moving average of warm runs), null until one ran warm. */
  pace(): number | null;
}

export function createQueryLane(now: () => number = Date.now): QueryLane {
  let tail: Promise<void> = Promise.resolve();
  let queued = 0;
  let busy = false;
  let warmed = false;
  let paceMs: number | null = null;
  return {
    pace: () => paceMs,
    submit(notAfter, run, refuse) {
      // Never refused with nothing ahead of it: the pace then keeps learning from what runs.
      const ahead = queued + (busy ? 1 : 0);
      if (notAfter !== null && paceMs !== null && ahead > 0 && now() + (ahead + 1) * paceMs > notAfter) {
        void refuse();
        return;
      }
      queued++;
      tail = tail.then(async () => {
        queued--;
        if (notAfter !== null && now() > notAfter) { await refuse(); return; }
        const t0 = now();
        busy = true;
        try { await run(); } catch { /* run reports its own failure */ } finally { busy = false; }
        const ms = now() - t0;
        // The first query loads the models and the corpus: it says nothing about the pace after it.
        if (warmed) paceMs = paceMs === null ? ms : Math.round(paceMs * 0.7 + ms * 0.3);
        warmed = true;
      });
    },
  };
}
