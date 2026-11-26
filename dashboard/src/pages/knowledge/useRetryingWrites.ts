import { useCallback, useEffect, useRef, useState } from 'react';
import { isRetryableWrite, retryDelay } from './autosaveLogic';

export interface RetryingWrites {
  /**
   * Run `op` now; when it fails for a reason that can pass (offline, a server error, a busy file)
   * try again by itself after 2, 4, 8 … s. `op` is called again on each try, so it sends what is
   * current then. A newer run under the same `key` replaces a waiting retry.
   */
  run: <T>(key: string, op: () => Promise<T>) => Promise<T | null>;
  /** Something is waiting to be retried: the page says "Not saved yet". */
  failing: boolean;
  /** A write was refused for good (it would answer the same again): the page says so. */
  failed: boolean;
}

/** The page top's writes that are not the body (the create, a rename, tags, pin): never silent. */
export function useRetryingWrites(): RetryingWrites {
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const waiting = useRef(new Set<string>());
  const gen = useRef(new Map<string, number>());
  /** The waiting run of each key: a newer run settles it (null) so no caller hangs. */
  const pending = useRef(new Map<string, (v: null) => void>());
  const alive = useRef(true);
  const [failing, setFailing] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    alive.current = true;
    const t = timers.current;
    return () => { alive.current = false; for (const id of t.values()) clearTimeout(id); t.clear(); };
  }, []);

  const sync = () => { if (alive.current) setFailing(waiting.current.size > 0); };

  const run = useCallback(<T,>(key: string, op: () => Promise<T>): Promise<T | null> => {
    const my = (gen.current.get(key) ?? 0) + 1;
    gen.current.set(key, my);
    const old = timers.current.get(key);
    if (old) { clearTimeout(old); timers.current.delete(key); }
    pending.current.get(key)?.(null);
    pending.current.delete(key);
    return new Promise<T | null>((resolve) => {
      const attempt = async (n: number) => {
        try {
          const out = await op();
          if (gen.current.get(key) === my) { waiting.current.delete(key); sync(); if (alive.current) setFailed(false); }
          resolve(out);
        } catch (err) {
          if (gen.current.get(key) !== my || !alive.current) { resolve(null); return; } // replaced or closed
          if (!isRetryableWrite(err)) {
            waiting.current.delete(key); sync(); setFailed(true); resolve(null);
            return;
          }
          waiting.current.add(key); sync();
          pending.current.set(key, resolve as (v: null) => void);
          timers.current.set(key, setTimeout(() => { timers.current.delete(key); pending.current.delete(key); void attempt(n + 1); }, retryDelay(n)));
        }
      };
      void attempt(1);
    });
  }, []);

  return { run, failing, failed };
}
