/**
 * Later's pure reads (task bekleyen-sonra C3/C5): the one gate every surface asks, "does this row
 * wait on him now?". No I/O, so the Telegram views and the phone digest import it without the
 * inbox. `later.ts` writes; this file only reads.
 */
import type { SuperLaterEntry, SuperQueueItem, SuperState } from './types.js';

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
