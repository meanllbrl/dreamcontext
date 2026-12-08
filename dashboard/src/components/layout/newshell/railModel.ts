import type { Page } from '../Sidebar';

/**
 * The new shell's navigation, as data (owner-approved prototype r27, D3/W1):
 * the rail is Chat, Tasks, Insights, Roadmap, Hypotheses, Whiteboards, Apps | Knowledge, Map |
 * More, with Settings at the bottom. More holds the rest. Every page the classic sidebar reaches
 * is reachable exactly once, on the rail or in More (new-rail.test.ts).
 */
export type RailEntry = { kind: 'chat' } | { kind: 'page'; page: Page } | { kind: 'sep' } | { kind: 'more' };

export const RAIL_ENTRIES: readonly RailEntry[] = [
  { kind: 'chat' },
  { kind: 'page', page: 'tasks' },
  // No AI Team row (plan-r10 1d, `uv773y`): members live in each project's Ekip row and in
  // "Üyeleri yönet"; the `agents` page id is only a deep-link alias.
  { kind: 'page', page: 'lab' },
  { kind: 'page', page: 'roadmap' },
  { kind: 'page', page: 'hypotheses' },
  { kind: 'page', page: 'whiteboards' },
  { kind: 'page', page: 'design' },
  // Apps on the rail, not in More: the first 30 seconds need it in sight (dreamcontext-apps r19).
  { kind: 'page', page: 'apps' },
  { kind: 'sep' },
  { kind: 'page', page: 'knowledge' },
  { kind: 'page', page: 'brain' },
  { kind: 'sep' },
  { kind: 'more' },
];

/** Pinned to the rail's foot. */
export const RAIL_FOOT: Page = 'settings';

/** More's rows, in order. */
export const MORE_PAGES: readonly Page[] = ['council', 'core', 'sleep', 'stats'];

/** At 600px and below the rail is a bottom bar of five; everything else, Settings included,
 *  moves into More. */
export const BOTTOM_BAR: readonly (Page | 'chat' | 'more')[] = ['chat', 'tasks', 'lab', 'roadmap', 'more'];

/** The phone's More (a device shell's bottom bar): the pages worth opening on a phone, and only
 *  these. The one line to change that list. */
export const DEVICE_MORE_PAGES: readonly Page[] = ['apps', 'roadmap', 'whiteboards', 'knowledge'];

/** More's rows on the bottom bar: the rail pages the bar has no room for, then More's own, then
 *  Settings. A device shell has its own short list. */
export function morePagesNarrow(device = false): Page[] {
  if (device) return [...DEVICE_MORE_PAGES];
  const onBar = new Set<string>(BOTTOM_BAR);
  const railPages = RAIL_ENTRIES.flatMap((e) => (e.kind === 'page' && !onBar.has(e.page) ? [e.page] : []));
  return [...railPages, ...MORE_PAGES, RAIL_FOOT];
}

/** Pages a device shell (`readDeviceShell`) never offers: it drives another machine's project
 *  set, so it changes neither that machine's settings nor its projects' relations. */
export const DEVICE_HIDDEN_PAGES: ReadonlySet<Page> = new Set<Page>(['settings', 'relations']);

/** The page a rail row lights for. The AI Team row is gone: its old page ids (`agents`,
 *  `automations`) are deep-link aliases that open "Üyeleri yönet", and light nothing. */
export function railPageOf(page: Page): Page {
  return page;
}

/* ── The local new shell's page tabs (tek-kenar C7): the rail above is the device shells' only. ── */

/** A title-bar tab: Chat, a page, or More ▾. */
export type TabEntry = 'chat' | Page | 'more';

/** The tabs in the bar, in order, before More. */
export const TAB_PAGES: readonly ('chat' | Page)[] = ['chat', 'tasks', 'lab', 'whiteboards', 'design', 'apps', 'knowledge'];

/** More's rows: Roadmap, Hypotheses and Map first (D8c; Knowledge became a tab, knowledge-jakob), then the rail's own More. Settings
 *  is the sidebar's foot, so it is in neither list. */
export const TAB_MORE: readonly Page[] = ['roadmap', 'hypotheses', 'brain', ...MORE_PAGES];

/** The tabs that move into More at a narrow window (≤900, a fixed breakpoint). */
export const TAB_NARROW_TO_MORE: readonly Page[] = ['lab', 'design', 'apps'];

/** The tabs that ALSO move into More at a phone-width window (≤480): five text tabs and More are
 *  about 260 px, wider than a 390 px bar once the project's mark and the right-hand tools are in
 *  it, so the bar keeps Chat and Tasks and everything else sits one tap away in More. */
export const TAB_PHONE_TO_MORE: readonly Page[] = ['whiteboards', 'design', 'knowledge'];

/** The bar's tabs and More's rows at this width. Every page is reachable exactly once. */
export function tabsModel(narrow: boolean, phone = false): { tabs: ('chat' | Page)[]; more: Page[] } {
  if (!narrow) return { tabs: [...TAB_PAGES], more: [...TAB_MORE] };
  const leaving = phone ? [...TAB_NARROW_TO_MORE, ...TAB_PHONE_TO_MORE] : TAB_NARROW_TO_MORE;
  const moved = new Set<string>(leaving);
  return {
    tabs: TAB_PAGES.filter((p) => !moved.has(p)),
    more: [...TAB_PAGES.filter((p): p is Page => p !== 'chat' && moved.has(p)), ...TAB_MORE],
  };
}

/** The tab lit for what the project shows: Chat while its chat is open, More when the page sits in
 *  More, else the page's own tab. */
export function litTab(page: Page, chatOpen: boolean, narrow: boolean, phone = false): TabEntry {
  if (chatOpen) return 'chat';
  const { tabs } = tabsModel(narrow, phone);
  return (tabs as string[]).includes(page) ? page : 'more';
}

/** ⌘1 … ⌘9 (Ctrl on Windows/Linux) open the Nth tab of the bar, More excluded. Matched on the
 *  PHYSICAL digit key (`event.code`), so a Turkish layout, where ⌥ rewrites `event.key`, still works.
 *  Null when the chord is not a tab chord or the bar has no Nth tab. */
export function tabShortcutTarget(
  e: { code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  visible: readonly ('chat' | Page)[],
): 'chat' | Page | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return null;
  const m = /^Digit([1-9])$/.exec(e.code);
  return m ? visible[Number(m[1]) - 1] ?? null : null;
}

/** The hint a tab's tooltip carries: `⌘2` on a Mac, `Ctrl+2` elsewhere. Null past the ninth tab. */
export function tabShortcutHint(index: number, mac: boolean): string | null {
  return index >= 0 && index < 9 ? (mac ? `⌘${index + 1}` : `Ctrl+${index + 1}`) : null;
}
