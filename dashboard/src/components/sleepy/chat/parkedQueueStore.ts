import type { QueuedMessage } from './chatQueue';

/**
 * The phone's queued messages survive a reload (r1 A, plan D13/D23 "nothing fails silently").
 *
 * On the phone a message written while the Mac sleeps is parked in the chat's queue and sent when
 * the socket comes back, which can be hours later. The queue itself lives in the page's memory, so
 * iOS closing the backgrounded app lost it. The store is a MIRROR of one chat's live queue, rows
 * and paused state together (r2 restored-queue-diverges-from-live-queue):
 *
 * - every queue change writes it; an empty queue removes it, so a sent row never comes back;
 * - only the FIRST session of a chat in a page load takes the rows back ({@link claimParked}).
 *   A respawn in the same page (Resume, Sign in, a mode or account switch) carries its queue
 *   itself, so restoring there too would send each row twice;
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

export interface ParkedRow { text: string; ts: number; steerWhenPossible?: true }
export interface ParkedQueue { rows: ParkedRow[]; paused?: true }

/** Chats whose stored rows a session of this page load already took back. */
const claimed = new Set<string>();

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
    .map((q) => ({ text: q.text.slice(0, MAX_TEXT), ts: q.ts, ...(q.steerWhenPossible ? { steerWhenPossible: true as const } : {}) }));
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
    const { text, ts, steerWhenPossible } = r as Record<string, unknown>;
    if (typeof text !== 'string' || !text.trim() || typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    if (now - ts > PARKED_MAX_AGE_MS) continue;
    rows.push({ text: text.slice(0, MAX_TEXT), ts, ...(steerWhenPossible === true ? { steerWhenPossible: true as const } : {}) });
  }
  if (rows.length === 0) {
    try { s.removeItem(key); } catch { /* nothing to clean */ }
    return none;
  }
  return { rows, ...((raw as { paused?: unknown }).paused === true ? { paused: true as const } : {}) };
}

/** {@link readParked} for the FIRST session of this chat in this page load; every later session
 *  (a respawn that carries its own queue) gets nothing. */
export function claimParked(vault: string, claudeId: string, now: number): ParkedQueue {
  const key = parkedKey(vault, claudeId);
  if (claimed.has(key)) return { rows: [] };
  claimed.add(key);
  return readParked(vault, claudeId, now);
}

/** The owner closed the chat: its stored rows go with it. */
export function dropParked(vault: string, claudeId: string | null | undefined): void {
  const s = storage();
  if (!s || !vault || !claudeId) return;
  try { s.removeItem(parkedKey(vault, claudeId)); } catch { /* nothing to drop */ }
}

/** Tests only: forget which chats this page already claimed. */
export function resetParkedClaimsForTests(): void {
  claimed.clear();
}
