/**
 * The phone's deep links (insight-widget D13): a Home Screen insight widget opens the fixed
 * address at `#widgets/insight/<16 hex>` (its sheet) or `#widgets/insight/<16 hex>/yenile` (its
 * sheet, refreshing once). Only the FULL pattern is a link; anything else is nothing.
 *
 * The key is a widget source key, never a secret: the phone only looks it up on its own board.
 */

export interface InsightDeepLink { kind: 'insight'; key: string; refresh: boolean }
/** A Home Screen widget's own tap (owner 2026-12-12, never Scriptable): `#widgets/w/<source>/<id>`
 *  opens what the same widget opens on the Widgets tab; an empty id = that source's first widget. */
export interface WidgetDeepLink { kind: 'widget'; key: string; id: string }
/** An agent's chat (plan threads-sohbet-listesi C5): the agents widget's face, a Threads
 *  conversation's chat button. `slug` null = the project's Super. */
export interface ChatDeepLink { kind: 'chat'; vault: string; slug: string | null }
/** The Chats list itself (the agents widget's "+N" and small size). */
export interface ChatsDeepLink { kind: 'chats' }
export type PhoneDeepLink = InsightDeepLink | WidgetDeepLink | ChatDeepLink | ChatsDeepLink;
/** The links the Widgets tab acts on. */
export type WidgetsDeepLink = InsightDeepLink | WidgetDeepLink;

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
const WIDGET_LINK = /^#widgets\/w\/([0-9a-f]{16})\/([a-z][a-z0-9-]{0,23})?$/;

const CHAT_LINK = /^#chat\/([A-Za-z0-9._%-]{1,240})\/(super|member\/([a-z0-9-]{1,80}))$/;

/** A hash as a deep link (pure), or null. */
export function parseDeepLink(hash: string): PhoneDeepLink | null {
  const m = INSIGHT_LINK.exec(hash);
  if (m) return { kind: 'insight', key: m[1], refresh: !!m[2] };
  const w = WIDGET_LINK.exec(hash);
  if (w) return { kind: 'widget', key: w[1], id: w[2] ?? '' };
  if (hash === '#chats') return { kind: 'chats' };
  const c = CHAT_LINK.exec(hash);
  if (!c) return null;
  let vault: string;
  try { vault = decodeURIComponent(c[1]); } catch { return null; }
  if (!vault.trim() || /[\u0000-\u001f/]/.test(vault)) return null;
  return { kind: 'chat', vault, slug: c[3] ?? null };
}

/** The phone link of an agent's chat (C5's grammar; the inverse of {@link parseDeepLink}). */
export function chatHash(vault: string, slug: string | null): string {
  return slug ? `#chat/${encodeURIComponent(vault)}/member/${slug}` : `#chat/${encodeURIComponent(vault)}/super`;
}

/**
 * Which Chats row a chat link opens (pure): the project's Super row, or that member's row. The rows
 * may not have come yet (a cold open): `wait` until they did (`loaded`), then a miss opens the
 * Chats list instead (an agent that went away, a project not on this phone).
 */
export function chatLinkStep<R extends { kind: string; vault: string; slug?: string }>(
  link: ChatDeepLink, rows: readonly R[], loaded: boolean,
): { open: R | null; done: boolean } {
  const hit = rows.find((r) => r.vault === link.vault && (link.slug === null ? r.kind === 'super' : r.kind === 'member' && r.slug === link.slug)) ?? null;
  if (hit) return { open: hit, done: true };
  return { open: null, done: loaded };
}

/**
 * Which board item a widget link opens (pure): the item of that source and id (the source's first
 * item for an empty id). The saved board may be older than the widget: a miss waits for the live
 * read, a hit on the saved board waits too, so a tap acts on what the Mac says now. A widget whose
 * declaration changed is never opened by a link: on the board its tap sends the consent, and that
 * stays the owner's own tap on the page, after its preview (review r1).
 */
export function widgetLinkStep<T extends { key: string; id: string; state?: string }>(
  link: WidgetDeepLink,
  items: readonly T[] | null,
  read: 'saved' | 'live' | 'failed',
): { open: T | null; done: boolean } {
  if (read === 'saved') return { open: null, done: false };
  if (!items) return { open: null, done: true };
  const hit = items.find((i) => i.key === link.key && (!link.id || i.id === link.id)) ?? null;
  return { open: read === 'live' && hit?.state !== 'changed' ? hit : null, done: true };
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
