import { useSyncExternalStore } from 'react';
import type { SuperId } from '../../../lib/superTypes';

/**
 * The unread count of each Super Agent chat, keyed by vault + superId (`'main'` or `m:<member>`,
 * plan-r10 1), for what sits outside the pane (the rail, the drawer, the phone's list). The pane
 * is the only writer. A key is born with a pane's first count (or its first open question) and
 * dies with the pane, or when it has neither: a project closed leaves nothing here.
 *
 * `asking`: the super has an open owner question (the Ekip row's question colour).
 */
interface Held { count: number; asking: boolean; pane: object; view: SuperUnreadView }
export interface SuperUnreadView { count: number; asking: boolean }

const NONE: SuperUnreadView = Object.freeze({ count: 0, asking: false });

const counts = new Map<string, Held>();
const listeners = new Set<() => void>();
const emit = () => { for (const fn of [...listeners]) fn(); };

/** One key per vault + super. A newline never appears in a vault name or a superId. */
const keyOf = (vault: string, superId: SuperId): string => `${vault}\n${superId}`;

export function publishSuperUnread(vault: string, count: number, pane: object, superId: SuperId = 'main', asking = false): void {
  const key = keyOf(vault, superId);
  const held = counts.get(key);
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  // Main's pane count moved (a turn ended, he read): the server's number is re-read now (C8).
  if (superId === 'main' && (held?.count ?? 0) !== n) noteMemberSeen(vault);
  if (n > 0 || asking) {
    if (held && held.count === n && held.asking === asking) {
      if (held.pane !== pane) counts.set(key, { ...held, pane });
      return;
    }
    counts.set(key, { count: n, asking, pane, view: { count: n, asking } });
    emit();
  } else if (counts.delete(key)) emit();
}

/**
 * MAIN Super's count as the server keeps it (okunmadi-sayisi C8): the phone list's own number,
 * read from `GET /agent/sessions?summary=1` `mainUnread` by every project's drawer bridge. Once
 * known it is THE number the drawer row, the hidden-group total, the rail and the page tabs show,
 * with or without a mounted pane; the pane still gives `asking` and its in-pane line. Null =
 * unknown (an older server): the pane's count stands.
 */
const server = new Map<string, number>();
export function publishServerUnread(vault: string, count: number | null): void {
  const n = count === null ? null : Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (n === null ? !server.has(vault) : server.get(vault) === n) return;
  if (n === null) server.delete(vault); else server.set(vault, n);
  emit();
}

/** A server count and a pane's question folded into one view, the same object while they hold. */
const merged = new Map<string, SuperUnreadView>();
function mainView(vault: string, pane: SuperUnreadView | undefined): SuperUnreadView {
  const n = server.get(vault);
  if (n === undefined) return pane ?? NONE;
  const asking = pane?.asking ?? false;
  if (n === 0 && !asking) return NONE;
  const have = merged.get(vault);
  if (have && have.count === n && have.asking === asking) return have;
  const view = Object.freeze({ count: n, asking });
  merged.set(vault, view);
  return view;
}

/** Only the pane that published: a pane replaced by a new one must not wipe the new one's count. */
export function dropSuperUnread(vault: string, pane: object, superId: SuperId = 'main'): void {
  const key = keyOf(vault, superId);
  if (counts.get(key)?.pane === pane && counts.delete(key)) emit();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** A super's unread view, or the frozen zero (the same object every time, for `useSyncExternalStore`). */
export function readSuperUnread(vault: string | null, superId: SuperId = 'main'): SuperUnreadView {
  if (!vault) return NONE;
  const pane = counts.get(keyOf(vault, superId))?.view;
  return superId === 'main' ? mainView(vault, pane) : pane ?? NONE;
}

/** Main Super's count, as every reader before Wave 3 knows it. */
export function useSuperUnreadCount(vault: string | null): number {
  const read = () => readSuperUnread(vault, 'main').count;
  return useSyncExternalStore(subscribe, read, read);
}

/** One super's unread count and whether it asks the owner something (plan-r10 1d, pinned). */
export function useSuperUnread(vault: string | null, superId: SuperId): SuperUnreadView {
  const read = () => readSuperUnread(vault, superId);
  return useSyncExternalStore(subscribe, read, read);
}

/** A member's stage told the server it was read (`seen`): what draws the side menu's Team count
 *  from the server's summary re-reads it now, not at its next poll. */
const seenListeners = new Set<(vault: string) => void>();
export function noteMemberSeen(vault: string): void {
  for (const fn of [...seenListeners]) fn(vault);
}
export function onMemberSeen(fn: (vault: string) => void): () => void {
  seenListeners.add(fn);
  return () => { seenListeners.delete(fn); };
}

/** EVERY reader of the member summary (the side menu's Team row, the Team window's list, the
 *  classic rail) re-reads through this: a stage read in `vault` reads the summary again now. The
 *  Team window's list once skipped it and kept a read member's number for a whole poll, 15 s and
 *  up to 2 min off focus (owner 2026-12-04: "bastığımda da geçmiyor"). */
export function rereadOnMemberSeen(vault: string | null | undefined, reread: () => void): () => void {
  return onMemberSeen((v) => { if (vault && v === vault) reread(); });
}

/** Tests only. */
export function _superUnreadSize(): number { return counts.size; }
/** Tests only. */
export function _resetServerUnread(): void { server.clear(); merged.clear(); }

/** The main Super's unread replies summed over `vaults` (the drawer's Hidden group mark). A
 *  number, so `useSyncExternalStore` compares it by value. */
export function useSuperUnreadTotal(vaults: readonly string[]): number {
  const read = () => vaults.reduce((n, v) => n + readSuperUnread(v, 'main').count, 0);
  return useSyncExternalStore(subscribe, read, read);
}
