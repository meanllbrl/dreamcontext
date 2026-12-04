import type { QueuedMessage } from './chatQueue';

/**
 * The phone's queued messages survive a reload (r1 A, plan D13/D23 "nothing fails silently").
 *
 * On the phone a message written while the Mac sleeps is parked in the chat's queue and sent when
 * the socket comes back, which can be hours later. The queue itself lives in the page's memory, so
 * iOS closing the backgrounded app lost it. Every queue change is mirrored here, per chat; a new
 * session for the same chat puts the rows back. A row the queue sent leaves the store in the same
 * step, so a reload never sends a message twice.
 *
 * Only the owner's own rows are kept (a `resubmit` row is the server's held turn, never stored).
 * A row older than {@link PARKED_MAX_AGE_MS} is dropped on read: a day-old parked line coming back
 * by itself would surprise more than it helps.
 */
export const PARKED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PREFIX = 'dc.parkedQueue.v1:';
const MAX_ROWS = 50;
const MAX_TEXT = 100_000;

export interface ParkedRow { text: string; ts: number; steerWhenPossible?: true }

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

/** Mirror a chat's queue; an empty queue removes the entry. */
export function saveParked(vault: string, claudeId: string, queued: readonly QueuedMessage[]): void {
  const s = storage();
  if (!s || !vault || !claudeId) return;
  const rows = parkedRowsOf(queued);
  try {
    if (rows.length === 0) s.removeItem(parkedKey(vault, claudeId));
    else s.setItem(parkedKey(vault, claudeId), JSON.stringify(rows));
  } catch { /* storage full or refused: the in-memory queue still holds the rows */ }
}

/** The rows a closed page left for this chat, the stale ones dropped. Never throws. */
export function readParked(vault: string, claudeId: string, now: number): ParkedRow[] {
  const s = storage();
  if (!s || !vault || !claudeId) return [];
  let raw: unknown;
  try { raw = JSON.parse(s.getItem(parkedKey(vault, claudeId)) ?? '[]'); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out: ParkedRow[] = [];
  for (const r of raw.slice(-MAX_ROWS)) {
    if (!r || typeof r !== 'object') continue;
    const { text, ts, steerWhenPossible } = r as Record<string, unknown>;
    if (typeof text !== 'string' || !text.trim() || typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    if (now - ts > PARKED_MAX_AGE_MS) continue;
    out.push({ text: text.slice(0, MAX_TEXT), ts, ...(steerWhenPossible === true ? { steerWhenPossible: true as const } : {}) });
  }
  return out;
}
