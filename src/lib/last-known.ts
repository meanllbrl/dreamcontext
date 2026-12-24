import { isDeepStrictEqual } from 'node:util';

/**
 * A slow read answers with what it last knew, and refreshes behind the answer (field 2026-12-24:
 * the Mac at load 340, `/api/agent/sessions` took 18-27 s and the phone gave up on every ask).
 *
 * `read(key, compute)`:
 *  - One run at a time per key. A caller that arrives while one runs shares ONE run that starts
 *    after it, so nobody is handed a value read before they asked (a GET right after a PUT).
 *  - The run gets `budgetMs`. Done in time (every time on a machine that is not overloaded): its
 *    own fresh value or error. Late: the last value a run gave, while the run goes on and becomes
 *    the last value itself. Nothing known yet: the run is waited for.
 * Values are shared between callers: never mutate one.
 */
export interface LastKnown<T> {
  /** `fresh`: never the last known value, however long the run takes (it is still shared). */
  read(key: string, compute: () => Promise<T>, opts?: { fresh?: boolean }): Promise<T>;
}

let revision = 0;
/** Moves when a run that was answered for with an old value lands with a different one: part of the
 *  change numbers (live-revs.ts), so a screen holding the old list asks again by itself. */
export function lateListRevision(): number { return revision; }

interface Slot<T> { running: Promise<T> | null; next: Promise<T> | null; last: { value: T } | null }

/** How long a list waits for its fresh read before it answers with the last known one. */
export const LAST_KNOWN_BUDGET_MS = 1_000;

export function lastKnown<T>(budgetMs: number = LAST_KNOWN_BUDGET_MS): LastKnown<T> {
  const slots = new Map<string, Slot<T>>();

  const start = (s: Slot<T>, compute: () => Promise<T>): Promise<T> => {
    const run: Promise<T> = (async () => compute())()
      .then((value) => { s.last = { value }; return value; })
      .finally(() => { if (s.running === run) s.running = null; });
    s.running = run;
    return run;
  };

  return {
    async read(key, compute, opts = {}) {
      const slot: Slot<T> = slots.get(key) ?? { running: null, next: null, last: null };
      slots.set(key, slot);
      let fresh: Promise<T>;
      if (!slot.running && !slot.next) fresh = start(slot, compute);
      else {
        slot.next ??= (slot.running ?? Promise.resolve()).then(() => undefined, () => undefined)
          .then(() => { slot.next = null; return start(slot, compute); });
        fresh = slot.next;
      }
      if (!slot.last || opts.fresh) return fresh;
      const late = Symbol('late');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<typeof late>((done) => { timer = setTimeout(() => done(late), budgetMs); });
      try {
        const got = await Promise.race([fresh, waited]);
        if (got !== late) return got as T;
        const served = slot.last.value;
        fresh.then(
          (value) => { if (!isDeepStrictEqual(served, value)) revision += 1; },
          () => { /* the last value stands; the next read tries again */ },
        );
        return served;
      } finally { clearTimeout(timer); }
    },
  };
}
