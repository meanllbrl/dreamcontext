/**
 * When a dropped connection is worth SAYING. Pure, and on its own so plain Node tests can
 * read it (Banners.tsx pulls in browser-only modules).
 */

/** How long a connection must have been down before it is said: a drop that heals within a
 *  few seconds is invisible (a phone back on screen re-attaches in about one to three: its
 *  frozen socket is checked, then replaced), so it must not flash a pill (or a card's waiting
 *  line). Measured on the phone, 2026-12-11 (task baglanti-kopuyor). */
export const RECONNECT_CHIP_DELAY_MS = 4000;

/** Is it time to show "Reconnecting…" for a session `connecting` since `sinceMs`? */
export function reconnectChipDue(sinceMs: number, nowMs: number): boolean {
  return nowMs - sinceMs >= RECONNECT_CHIP_DELAY_MS;
}
