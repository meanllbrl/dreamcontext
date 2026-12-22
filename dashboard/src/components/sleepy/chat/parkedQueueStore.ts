import type { QueuedMessage } from './chatQueue';

/**
 * The phone's queued messages survive a reload (r1 A, plan D13/D23 "nothing fails silently").
 *
 * On the phone a message written while the Mac sleeps is parked in the chat's queue and sent when
 * the socket comes back, which can be hours later. The queue itself lives in the page's memory, so
 * iOS closing the backgrounded app lost it. The store is a MIRROR of one chat's live queue, rows
 * and paused state together (r2 restored-queue-diverges-from-live-queue):
 *
 * - every queue change of the OWNING session writes it; an empty queue removes it, so a sent row
 *   never comes back;
 * - the live session owns it ({@link claimParked}); when it ends the entry keeps its last queue
 *   and the next session of the chat takes the rows back ({@link releaseParked}). The one respawn
 *   that carries its queue itself (`resumeChatSession`) drops the entry before it spawns, so no
 *   row arrives twice;
 * - a paused queue (Stop, pause) comes back paused, never drained by the socket's open edge;
 * - closing the chat drops the entry ({@link dropParked}): a closed tab's rows never return.
 *
 * Only the owner's own rows are kept (a `resubmit` row is the server's held turn, never stored).
 * A row older than {@link PARKED_MAX_AGE_MS} is dropped on read, and an entry with nothing fresh
 * left is removed.
 */
export const PARKED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PREFIX = 'dc.parkedQueue.v1:';
const MAX_ROWS = 50;
const MAX_TEXT = 100_000;

export interface ParkedRow { text: string; ts: number; steerWhenPossible?: true; outbox?: true }
export interface ParkedQueue { rows: ParkedRow[]; paused?: true }

/** The live session that owns each chat's stored queue (by entry key). */
const owners = new Map<string, string>();

function storage(): Storage | null {
  try { return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null; } catch { return null; }
}

export function parkedKey(vault: string, claudeId: string): string {
  return `${PREFIX}${vault}:${claudeId}`;
}

/** The rows to keep for this queue: the owner's own, newest last. Pure. */
export function parkedRowsOf(queued: readonly QueuedMessage[]): ParkedRow[] {
  return queued
    .filter((q) => !q.resubmit && typeof q.text === 'string' && q.text.trim())
    .slice(-MAX_ROWS)
    .map((q) => ({ text: q.text.slice(0, MAX_TEXT), ts: q.ts, ...(q.steerWhenPossible ? { steerWhenPossible: true as const } : {}), ...(q.outbox ? { outbox: true as const } : {}) }));
}

/** Mirror a chat's live queue (rows and paused state); an empty queue removes the entry. */
export function saveParked(vault: string, claudeId: string, queued: readonly QueuedMessage[], paused = false): void {
  const s = storage();
  if (!s || !vault || !claudeId) return;
  const rows = parkedRowsOf(queued);
  try {
    if (rows.length === 0) s.removeItem(parkedKey(vault, claudeId));
    else s.setItem(parkedKey(vault, claudeId), JSON.stringify({ rows, ...(paused ? { paused: true } : {}) }));
  } catch { /* storage full or refused: the in-memory queue still holds the rows */ }
}

/** The queue a closed page left for this chat, the stale rows dropped (and an entry with nothing
 *  fresh left removed). Never throws. */
export function readParked(vault: string, claudeId: string, now: number): ParkedQueue {
  const s = storage();
  const none: ParkedQueue = { rows: [] };
  if (!s || !vault || !claudeId) return none;
  const key = parkedKey(vault, claudeId);
  let raw: unknown;
  try { raw = JSON.parse(s.getItem(key) ?? 'null'); } catch { raw = null; }
  if (raw === null) return none;
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { rows?: unknown }).rows) ? (raw as { rows: unknown[] }).rows : null;
  const rows: ParkedRow[] = [];
  for (const r of (list ?? []).slice(-MAX_ROWS)) {
    if (!r || typeof r !== 'object') continue;
    const { text, ts, steerWhenPossible, outbox } = r as Record<string, unknown>;
    if (typeof text !== 'string' || !text.trim() || typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    if (now - ts > PARKED_MAX_AGE_MS) continue;
    rows.push({ text: text.slice(0, MAX_TEXT), ts, ...(steerWhenPossible === true ? { steerWhenPossible: true as const } : {}), ...(outbox === true ? { outbox: true as const } : {}) });
  }
  if (rows.length === 0) {
    try { s.removeItem(key); } catch { /* nothing to clean */ }
    return none;
  }
  return { rows, ...((raw as { paused?: unknown }).paused === true ? { paused: true as const } : {}) };
}

/**
 * Take ownership of a chat's stored queue: the rows come back to the ONE live session that owns
 * the entry, and only the owner writes it. A second live session for the same chat gets nothing
 * and writes nothing (`owned: false`). Ownership ends with the session ({@link releaseParked}),
 * the entry then holding its last queue, so whichever session opens the chat next (a mode
 * switch, a terminal round trip, a remount, a reload) shows those rows again.
 */
export function claimParked(vault: string, claudeId: string, owner: string, now: number): ParkedQueue & { owned: boolean } {
  const key = parkedKey(vault, claudeId);
  const held = owners.get(key);
  if (held && held !== owner) return { rows: [], owned: false };
  owners.set(key, owner);
  return { ...readParked(vault, claudeId, now), owned: true };
}

/** The owning session ended (disposed): the entry stays as its last queue, free to claim. */
export function releaseParked(vault: string, claudeId: string, owner: string): void {
  const key = parkedKey(vault, claudeId);
  if (owners.get(key) === owner) owners.delete(key);
}

/** The owner closed the chat: its stored rows go with it. */
export function dropParked(vault: string, claudeId: string | null | undefined): void {
  const s = storage();
  if (!s || !vault || !claudeId) return;
  try { s.removeItem(parkedKey(vault, claudeId)); } catch { /* nothing to drop */ }
}

/** Tests only: forget every owner. */
export function resetParkedClaimsForTests(): void {
  owners.clear();
}
