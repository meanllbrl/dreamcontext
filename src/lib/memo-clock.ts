import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/**
 * One release clock for every module-level memory of recall data the dashboard server keeps
 * (plan hafiza-sureci C5). The models and the warm hot path live in the recall worker, which
 * exits when idle; the server still builds a corpus for its own rare paths (taxonomy, Settings,
 * task filing, the Haiku search, the Assistant) and its board images. Each such memo registers its
 * release here once, at module load, and stamps `touchMemo()` wherever it is filled or read. After
 * the quiet window, one tick releases all of them, whoever loaded them.
 *
 * The rule: a module-level cache in the server process that holds corpus documents, embeddings or
 * vectors, store buckets, asset data or a parsed vault-sized ledger (the task sync state) registers
 * here. A test pins the exact set of names.
 */

const releases = new Map<string, () => void>();
let lastUsedAt = 0;
let lastReleaseAt = 0;
let timer: ReturnType<typeof setInterval> | null = null;

/** Register `release` under `name` (a second registration of the name replaces the first). */
export function registerMemo(name: string, release: () => void): void {
  releases.set(name, release);
}

/** A registered memo was filled or read now. */
export function touchMemo(): void {
  lastUsedAt = performance.now();
}

/** When a registered memo was last filled or read (`performance.now()` ms; 0 = never). */
export function memoLastUsedAt(): number {
  return lastUsedAt;
}

/** Every registered name, sorted. */
export function registeredMemos(): string[] {
  return [...releases.keys()].sort();
}

/** Run every release; one that throws never stops the others. */
export function releaseAllMemos(): void {
  for (const [name, release] of releases) {
    try { release(); } catch (err) {
      if (process.env.DREAMCONTEXT_DEBUG) console.error(`[memo-clock] ${name}: release failed: ${(err as Error).name}`);
    }
  }
}

/** The quiet window: DC_RECALL_IDLE_MS (verify), else 30 min. */
function idleMs(): number {
  const raw = Number(process.env.DC_RECALL_IDLE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 30 * 60_000;
}

/**
 * One tick: when something was used since the last release and has been quiet for the window,
 * release everything and collect soon after. An unused server does nothing, and no tick reads a
 * file. `at` is the `performance.now()` reading (a test seam); the monotonic clock means a wall
 * clock jumping back never delays a release.
 */
export function memoClockTick(at: number = performance.now()): boolean {
  if (lastUsedAt <= lastReleaseAt) return false;
  if (at - lastUsedAt < idleMs()) return false;
  releaseAllMemos();
  // Everything used up to the last stamp is released; a stamp after this one starts a new spell.
  lastReleaseAt = lastUsedAt;
  collectSoon();
  return true;
}

/** Start the server's tick (once, `unref`'d, for the life of the process). */
export function startMemoClock(tickMs = 60_000): void {
  if (timer !== null) return;
  timer = setInterval(() => { memoClockTick(); }, Math.min(tickMs, idleMs()));
  timer.unref?.();
}

/** Test seam: stop the tick and forget the clock (registrations stay: they are made at module load). */
export function _resetMemoClock(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
  lastUsedAt = 0;
  lastReleaseAt = 0;
}

/** Full collections after a release: the first frees the memos, the later ones what it left. */
export const COLLECT_PASSES = 3;
const COLLECT_GAP_MS = 250;

/**
 * Full collections once the released memos are unreachable. An idle server allocates nothing, so
 * V8 would never collect on its own and the freed memory would stay resident. One collection is
 * not enough (measured, b2 of verify:big-json-load): the native backing of released Buffers is
 * only freed once their finalizers ran, on the NEXT collection (40 MB), and V8 gives back its
 * emptied heap pages only on a later one (110 -> 59 MB committed). So up to COLLECT_PASSES
 * collections, a macrotask apart, stopping early once one shrinks neither the committed heap nor
 * the buffers. Never throws.
 */
function collectSoon(): void {
  const t = setTimeout(() => {
    let gc: () => void;
    try {
      setFlagsFromString('--expose-gc');
      gc = runInNewContext('gc') as () => void;
    } catch { return; /* no collector hook: the memory is still freed on the next allocation burst */ }
    let pass = 0;
    let prev: NodeJS.MemoryUsage | null = null;
    const step = () => {
      try {
        gc();
        pass++;
        const m = process.memoryUsage();
        if (process.env.DREAMCONTEXT_DEBUG) {
          const mb = (x: number) => Math.round(x / 1048576);
          console.error(`[memo-clock] released (pass ${pass}): rss ${mb(m.rss)} heap ${mb(m.heapUsed)}/${mb(m.heapTotal)} external ${mb(m.external)} buffers ${mb(m.arrayBuffers)} MB`);
        }
        const shrank = prev === null || m.heapTotal < prev.heapTotal || m.arrayBuffers < prev.arrayBuffers;
        prev = m;
        if (pass < COLLECT_PASSES && shrank) setTimeout(step, COLLECT_GAP_MS).unref?.();
      } catch { /* a failed pass ends the series */ }
    };
    step();
  }, 2000);
  t.unref?.();
}
