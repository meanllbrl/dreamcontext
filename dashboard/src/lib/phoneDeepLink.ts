/**
 * The phone's deep links (insight-widget D13): a Home Screen insight widget opens the fixed
 * address at `#widgets/insight/<16 hex>` (its sheet) or `#widgets/insight/<16 hex>/yenile` (its
 * sheet, refreshing once). Only the FULL pattern is a link; anything else is nothing.
 *
 * The key is a widget source key, never a secret: the phone only looks it up on its own board.
 */

export interface InsightDeepLink { kind: 'insight'; key: string; refresh: boolean }

const INSIGHT_LINK = /^#widgets\/insight\/([0-9a-f]{16})(\/yenile)?$/;

/** A hash as a deep link (pure), or null. */
export function parseDeepLink(hash: string): InsightDeepLink | null {
  const m = INSIGHT_LINK.exec(hash);
  return m ? { kind: 'insight', key: m[1], refresh: !!m[2] } : null;
}

/** How long a `/yenile` link refreshes the same insight only once (D12). */
export const REFRESH_LINK_COOLDOWN_MS = 60_000;
const COOLDOWN_KEY = 'dc-wd-yenile:';

/**
 * Whether a `/yenile` link may start a refresh of this source now, and if so marks it (one per
 * insight per 60 s, kept in sessionStorage so a reload of the same link does not run it again).
 */
export function takeRefreshLink(key: string, now: number, store: Pick<Storage, 'getItem' | 'setItem'> | null = safeSession()): boolean {
  if (!store) return true;
  const last = Number(store.getItem(COOLDOWN_KEY + key));
  if (Number.isFinite(last) && last > 0 && now - last < REFRESH_LINK_COOLDOWN_MS) return false;
  try { store.setItem(COOLDOWN_KEY + key, String(now)); } catch { /* private mode: no cooldown */ }
  return true;
}

function safeSession(): Storage | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}
