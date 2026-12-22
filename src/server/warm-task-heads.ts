import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readTaskHeadsOf } from '../lib/task-heads.js';

/**
 * Read a brain's task heads into the shared memo (task-heads.ts) a slice at a time, giving the
 * server's only thread back between slices. The scans behind the agents list and the inbox are one
 * synchronous pass: the first after a boot reads every task file, and on a 1,000-task brain that
 * held every other request for about a third of a second (load gate, release 0.50.8). Await this
 * first and the pass finds each head in the memo. It decides nothing: a file that moves meanwhile
 * is read again by the pass itself. Asks for the same brain share one run. Never throws.
 */
export const WARM_SLICE = 20;

const running = new Map<string, Promise<void>>();

export function warmTaskHeads(contextRoot: string): Promise<void> {
  const had = running.get(contextRoot);
  if (had) return had;
  const run = (async () => {
    let names: string[];
    try { names = readdirSync(join(contextRoot, 'state')).filter((n) => n.endsWith('.md')); } catch { return; }
    for (let i = 0; i < names.length; i += WARM_SLICE) {
      if (i) await new Promise<void>((r) => setImmediate(r));
      try { readTaskHeadsOf(contextRoot, names.slice(i, i + WARM_SLICE)); } catch { return; }
    }
  })().finally(() => { running.delete(contextRoot); });
  running.set(contextRoot, run);
  return run;
}
