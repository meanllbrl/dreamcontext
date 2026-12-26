import { useSyncExternalStore } from 'react';
import { shareUnchanged } from '../../../lib/shareUnchanged';
import type { SuperId, SuperStateView } from '../../../lib/superTypes';

/**
 * Every Super Agent record this window holds, keyed by vault + superId (`'main'` or
 * `m:<member-slug>`). The server's record per super (pushed as `super_state`, read once after a
 * reload) lives here, not in a component's state, so a stage can show several supers side by side
 * (Wave 3) while the view state (which screen, width, dock, motion, pending patches) stays ONE copy
 * in the pane, bound to its active super.
 *
 * The same shape as `superUnreadStore.ts`: a Map, listeners, `useSyncExternalStore`. A key is born
 * with its first non-null write and dies with a null write or with the pane that wrote it
 * (`dropSuperRecords`, called from the pane's unmount): a project closed leaves nothing here, and a
 * pane replaced by a new one never wipes the new one's record.
 */

export const MAIN_SUPER: SuperId = 'main';

/** A member's slug as the server stores it (`[a-z0-9][a-z0-9-]*`, no `..`, no `/`). */
const MEMBER_ID = /^m:[a-z0-9][a-z0-9-]*$/;

/** A frame's or caller's superId: a well-formed `m:<slug>`, else `'main'` (absent, unknown or
 *  malformed all read as main, exactly as the server reads an absent one). */
export function superIdOf(raw: unknown): SuperId {
  return typeof raw === 'string' && MEMBER_ID.test(raw) ? (raw as SuperId) : MAIN_SUPER;
}

interface Held { record: SuperStateView; pane: object }

const records = new Map<string, Held>();
const listeners = new Set<() => void>();
const emit = () => { for (const fn of [...listeners]) fn(); };

/** One key per vault + super. A newline never appears in a vault name or a superId. */
const keyOf = (vault: string | null, superId: SuperId): string => `${vault ?? ''}\n${superId}`;
const vaultPrefix = (vault: string | null): string => `${vault ?? ''}\n`;

/** The record of this super in this vault, or null (none yet, or dropped). */
export function readSuperRecord(vault: string | null, superId: SuperId = MAIN_SUPER): SuperStateView | null {
  return records.get(keyOf(vault, superId))?.record ?? null;
}

export type SuperRecordUpdate =
  | SuperStateView
  | null
  | ((prev: SuperStateView | null) => SuperStateView | null);

/**
 * Write a super's record (the value, or an updater over the one held now, like a state setter).
 * Null deletes the key. The writing pane becomes the key's owner. Answers the record held after
 * the write. Listeners hear only a real change (a new record object or a death).
 *
 * The held record shares every part the write did not change with the one before it. A long-lived
 * window keeps many older records reachable (its callbacks and past renders point at them): in a
 * minute of work 74 whole copies were alive, none sharing a row, and an owner's window open for
 * hours held about 200 of a 450 KB record.
 */
export function writeSuperRecord(vault: string | null, superId: SuperId, next: SuperRecordUpdate, pane: object): SuperStateView | null {
  const key = keyOf(vault, superId);
  const held = records.get(key);
  const prev = held?.record ?? null;
  const value = typeof next === 'function' ? next(prev) : next;
  if (value === null) {
    if (records.delete(key)) emit();
    return null;
  }
  if (held && held.record === value) {
    if (held.pane !== pane) records.set(key, { record: value, pane });
    return value;
  }
  // Always a new record object, as a write has always been; only its parts are shared.
  const record = prev ? { ...shareUnchanged(prev, value) } : value;
  records.set(key, { record, pane });
  emit();
  return record;
}

/** The pane's death: every record of this vault the pane wrote goes. A record another pane has
 *  written since (a replaced pane's successor) stays. With a superId, only that one. */
export function dropSuperRecords(vault: string | null, pane: object, superId?: SuperId): void {
  let changed = false;
  if (superId !== undefined) {
    const key = keyOf(vault, superId);
    if (records.get(key)?.pane === pane) changed = records.delete(key);
  } else {
    const prefix = vaultPrefix(vault);
    for (const [key, held] of [...records]) {
      if (key.startsWith(prefix) && held.pane === pane) { records.delete(key); changed = true; }
    }
  }
  if (changed) emit();
}

/** Called after every change to any record. Returns the unsubscribe. */
export function subscribeSuperRecords(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** The record of one super, followed: for readers outside the writing pane (the rail, a second
 *  stage). The superId defaults to main. */
export function useSuperRecord(vault: string | null, superId: SuperId = MAIN_SUPER): SuperStateView | null {
  const read = () => readSuperRecord(vault, superId);
  return useSyncExternalStore(subscribeSuperRecords, read, read);
}

export interface VaultSuperRecord { superId: SuperId; record: SuperStateView }

/** Bumped on every change: the vault snapshots below are rebuilt only after one. */
let version = 0;
subscribeSuperRecords(() => { version += 1; });
const vaultSnapshots = new Map<string, { version: number; list: readonly VaultSuperRecord[] }>();
const NO_RECORDS: readonly VaultSuperRecord[] = Object.freeze([]);

/**
 * Every super's record this window holds for the vault (main first, then the members by id): what
 * must see ALL supers at once (which chats are some super's children, whose push a chat is). The
 * same array until a record changes, so `useSyncExternalStore` and memo deps stay quiet.
 */
export function readVaultSuperRecords(vault: string | null): readonly VaultSuperRecord[] {
  const vk = vault ?? '';
  const held = vaultSnapshots.get(vk);
  if (held && held.version === version) return held.list;
  const prefix = vaultPrefix(vault);
  const list: VaultSuperRecord[] = [];
  for (const [key, h] of records) {
    if (!key.startsWith(prefix)) continue;
    list.push({ superId: key.slice(prefix.length) as SuperId, record: h.record });
  }
  list.sort((a, b) => (a.superId === MAIN_SUPER ? -1 : b.superId === MAIN_SUPER ? 1 : a.superId.localeCompare(b.superId)));
  const out = list.length ? list : NO_RECORDS;
  // A same-content rebuild keeps the old array (a change in another vault is no change here).
  if (held && held.list.length === out.length && held.list.every((r, i) => r.superId === out[i].superId && r.record === out[i].record)) {
    vaultSnapshots.set(vk, { version, list: held.list });
    return held.list;
  }
  if (out.length) vaultSnapshots.set(vk, { version, list: out });
  else vaultSnapshots.delete(vk);
  return out;
}

export function useVaultSuperRecords(vault: string | null): readonly VaultSuperRecord[] {
  const read = () => readVaultSuperRecords(vault);
  return useSyncExternalStore(subscribeSuperRecords, read, read);
}

/** The super whose OWN chat this conversation is (its record's `session`), or null. */
export function superIdOfSession(vault: string | null, claudeId: string | null | undefined): SuperId | null {
  if (!claudeId) return null;
  for (const r of readVaultSuperRecords(vault)) if (r.record.session === claudeId) return r.superId;
  return null;
}

/** The super whose child this conversation is (a key of its record's `children`), or null. */
export function superIdOfChild(vault: string | null, claudeId: string | null | undefined): SuperId | null {
  if (!claudeId) return null;
  for (const r of readVaultSuperRecords(vault)) if (Object.prototype.hasOwnProperty.call(r.record.children, claudeId)) return r.superId;
  return null;
}

/** Tests only. */
export function _superRecordSize(): number { return records.size; }
