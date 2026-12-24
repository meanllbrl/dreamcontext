/**
 * When a dropped connection is worth SAYING. Pure, and on its own so plain Node tests can
 * read it (Banners.tsx pulls in browser-only modules).
 */

/** How long a connection must have been down before it is said: a drop that heals within a
 *  few seconds is invisible (a phone back on screen re-attaches in about one to three: its
 *  frozen socket is checked, then replaced), so it must not flash a pill (or a card's waiting
 *  line). Measured on the phone, 2026-12-11 (task baglanti-kopuyor). */
export const RECONNECT_CHIP_DELAY_MS = 4000;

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

/** Is it time to show "Reconnecting…" for a session `connecting` since `sinceMs`? */
export function reconnectChipDue(sinceMs: number, nowMs: number): boolean {
  return nowMs - sinceMs >= RECONNECT_CHIP_DELAY_MS;
}
