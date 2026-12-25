import { LINK_LOST_MS } from './linkWatch';

/**
 * When a dropped connection is worth SAYING. Pure, and on its own so plain Node tests can
 * read it (Banners.tsx pulls in browser-only modules).
 */

/** The same wait as the chat's own (linkWatch.ts), for the phone's Super start. */
export const RECONNECT_CHIP_DELAY_MS = LINK_LOST_MS;

/** How often a chat that cannot connect asks whether the Mac itself answers, and how long it waits. */
export const MAC_CHECK_EVERY_MS = 5000;
export const MAC_CHECK_TIMEOUT_MS = 4000;

/** Does the Mac answer right now? `/api/health` waits for nothing on it, so a chat that cannot
 *  connect while this answers is a busy Mac, not a lost link (owner 2026-12-24). */
export async function macAnswers(fetchFn: typeof fetch = fetch, timeoutMs = MAC_CHECK_TIMEOUT_MS): Promise<boolean> {
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), timeoutMs);
  try { return (await fetchFn('/api/health', { cache: 'no-store', signal: stop.signal })).ok; } catch { return false; } finally { clearTimeout(t); }
}
