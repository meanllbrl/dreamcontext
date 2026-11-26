/**
 * Later (task bekleyen-sonra, Direction A): rows the owner puts off until a time. ONE list, kept
 * only in the main Super's record (`state.later`, C1/C2). Every surface asks the same question,
 * "does this row wait on him now?", through `laterKeys(state, now)`: the server clock decides
 * (D6), so a row is visible again from the first read after its time even if a tick failed. The
 * tick only pushes that change (it removes due entries with one write on main) and tells the
 * Telegram binding (`onLaterReturned`), which offers what returned.
 */
import { LATER_KEY_RE, LATER_MAX_MS, type SuperLaterEntry, type SuperQueueItem, type SuperState } from './types.js';
import { readSuperState } from './store.js';
import { pumpSuper, superSanitizeOpts, writeSuper } from './inbox.js';

/** A queue item's Later key (D8): `q:<id>`, the Mac row's own key. */
export function laterKeyOf(item: Pick<SuperQueueItem, 'id'>): string {
  return `q:${item.id}`;
}

/** The keys of the record's entries still in Later at `now` (only main's record holds any). */
export function laterKeys(state: Pick<SuperState, 'later' | 'member'>, now = Date.now()): Set<string> {
  if (state.member || !state.later?.length) return new Set();
  return new Set(state.later.filter((e) => e.until > now).map((e) => e.key));
}

/** The entries in Later at `now`, soonest back first (the views' "next back" and the 💤 line). */
export function laterEntries(state: Pick<SuperState, 'later' | 'member'>, now = Date.now()): SuperLaterEntry[] {
  if (state.member || !state.later?.length) return [];
  return state.later.filter((e) => e.until > now).sort((a, b) => a.until - b.until);
}

/** Entries whose time came (`until <= now`). */
export function dueLater(state: Pick<SuperState, 'later'>, now = Date.now()): SuperLaterEntry[] {
  return (state.later ?? []).filter((e) => e.until <= now);
}

/** Does this owner item wait on him now (C5's one gate)? */
export function waitsNow(item: Pick<SuperQueueItem, 'id'>, later: ReadonlySet<string>): boolean {
  return !later.has(laterKeyOf(item));
}

export class LaterError extends Error {
  constructor(public code: 'invalid_args', message: string) { super(message); }
}

/** Vault roots whose main record holds entries: the tick reads only these. */
const tickRoots = new Set<string>();
let timer: ReturnType<typeof setInterval> | null = null;
export const LATER_TICK_MS = 30_000;

type ReturnedFn = (contextRoot: string, keys: string[]) => void;
const returnedSinks: ReturnedFn[] = [];
/** The Telegram binding registers here: rows whose time came, removed by a tick write. */
export function onLaterReturned(fn: ReturnedFn): () => void {
  returnedSinks.push(fn);
  return () => { const i = returnedSinks.indexOf(fn); if (i >= 0) returnedSinks.splice(i, 1); };
}
function emitReturned(contextRoot: string, keys: string[]): void {
  for (const fn of returnedSinks) {
    try { fn(contextRoot, keys); } catch (err) { console.warn('[super] later return sink failed:', (err as Error).message); }
  }
}

/**
 * Put a row in Later until `until`, or bring it back (`until === null`). Validates the key and
 * `now < until <= now + LATER_MAX_MS`; refuses a `q:` key whose item is a `member` mirror (D8:
 * a member's question never goes to Later). ONE write, on the main record only.
 */
export async function setLater(contextRoot: string, key: string, until: number | null, now = Date.now()): Promise<SuperState> {
  if (typeof key !== 'string' || !LATER_KEY_RE.test(key)) throw new LaterError('invalid_args', 'That row cannot be put off.');
  if (until !== null && !(Number.isFinite(until) && until > now && until <= now + LATER_MAX_MS)) {
    throw new LaterError('invalid_args', 'Pick a time within the next week.');
  }
  const isMirror = (s: SuperState) => key.startsWith('q:') && s.queue.some((q) => q.id === key.slice(2) && q.kind === 'member');
  const before = await readSuperState(contextRoot, superSanitizeOpts());
  if (before.member) throw new LaterError('invalid_args', 'Later lives on the main Super only.');
  if (until !== null && isMirror(before)) throw new LaterError('invalid_args', "An AI Team member's question stays in Waiting on you.");
  let refused = false;
  const next = await writeSuper(contextRoot, (s) => {
    if (until !== null && isMirror(s)) { refused = true; return; }
    const rest = (s.later ?? []).filter((e) => e.key !== key);
    if (until === null) { if (rest.length) s.later = rest; else delete s.later; return; }
    s.later = [...rest, { key, until, at: now }];
  });
  if (refused) throw new LaterError('invalid_args', "An AI Team member's question stays in Waiting on you.");
  if (next.later?.length) armLaterTick(contextRoot);
  // A question put off holds nothing any more (C13): what waited behind it goes in now.
  void pumpSuper(contextRoot);
  return next;
}

/** Watch this root's record (boot, and every `setLater`). */
export function armLaterTick(contextRoot: string): void {
  tickRoots.add(contextRoot);
  if (timer) return;
  timer = setInterval(() => { void runLaterTick(); }, LATER_TICK_MS);
  timer.unref?.();
}

/** Seed the tick from the records at boot. */
export function seedLaterTick(contextRoot: string, state: Pick<SuperState, 'later' | 'member'>): void {
  if (!state.member && state.later?.length) armLaterTick(contextRoot);
}

/**
 * One tick: for each watched root, remove the entries whose time came, deciding INSIDE the write
 * (a Bring back now followed by a fresh Later on the same key is never wiped), then tell the
 * sinks. A failed write is logged with its keys and retried on the next tick; the rows are
 * visible meanwhile (the gate reads the clock). Exported for tests (an injected clock).
 */
export async function runLaterTick(now = Date.now()): Promise<void> {
  for (const root of [...tickRoots]) {
    let s: SuperState;
    try { s = await readSuperState(root, superSanitizeOpts()); } catch { continue; }
    if (!s.later?.length) { tickRoots.delete(root); continue; }
    const due = dueLater(s, now);
    if (!due.length) continue;
    const removed: string[] = [];
    try {
      const out = await writeSuper(root, (d) => {
        removed.length = 0;
        const keep: SuperLaterEntry[] = [];
        for (const e of d.later ?? []) { if (e.until <= now) removed.push(e.key); else keep.push(e); }
        if (keep.length) d.later = keep; else delete d.later;
      });
      if (!out.later?.length) tickRoots.delete(root);
    } catch (err) {
      console.warn(`[super] later tick failed for ${due.map((e) => e.key).join(', ')}: ${(err as Error).message}`);
      continue;
    }
    if (removed.length) emitReturned(root, removed);
  }
  if (!tickRoots.size && timer) { clearInterval(timer); timer = null; }
}

/** Tests: forget every watched root and stop the timer. */
export function resetLaterTick(): void {
  tickRoots.clear();
  if (timer) { clearInterval(timer); timer = null; }
  returnedSinks.length = 0;
}
