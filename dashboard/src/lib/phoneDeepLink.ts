/**
 * The phone's deep links (insight-widget D13): a Home Screen insight widget opens the fixed
 * address at `#widgets/insight/<16 hex>` (its sheet) or `#widgets/insight/<16 hex>/yenile` (its
 * sheet, refreshing once). Only the FULL pattern is a link; anything else is nothing.
 *
 * The key is a widget source key, never a secret: the phone only looks it up on its own board.
 */

export interface InsightDeepLink { kind: 'insight'; key: string; refresh: boolean }

/**
 * What a link does against the board the phone has now (pure, D13). The first board may be the
 * saved copy from an earlier visit, which can be older than the widget (Safari and the installed
 * app keep separate copies): until the Mac's own board has answered on this open, a hit opens
 * the sheet but never refreshes, and a miss waits. Once it answered: a hit opens (refreshing for
 * `/yenile` only when the answer was the live board, not a failed read), a miss closes what the
 * saved copy opened, and the link is done.
 */
export function deepLinkStep(
  link: InsightDeepLink,
  keys: ReadonlySet<string> | null,
  read: 'saved' | 'live' | 'failed',
): { open: string | null; refresh: boolean; done: boolean } {
  const hit = keys?.has(link.key) ? link.key : null;
  if (read === 'saved') return { open: hit, refresh: false, done: false };
  return { open: hit, refresh: !!hit && link.refresh && read === 'live', done: true };
}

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
 * insight per 60 s, kept in localStorage so a reload or a second tab of the same link does not
 * run it again).
 */
export function takeRefreshLink(key: string, now: number, store: Pick<Storage, 'getItem' | 'setItem'> | null = safeLocal()): boolean {
  if (!store) return true;
  const last = Number(store.getItem(COOLDOWN_KEY + key));
  if (Number.isFinite(last) && last > 0 && now - last < REFRESH_LINK_COOLDOWN_MS) return false;
  try { store.setItem(COOLDOWN_KEY + key, String(now)); } catch { /* private mode: no cooldown */ }
  return true;
}

function safeLocal(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}
