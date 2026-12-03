/**
 * The Super screen as a page (Yön 2, owner 25 Nov: "kart koymayalım, kartlar yoruyor"; round 4
 * pick "Yön 2: liste sağda"). No stage and no floating cards: the Super chat IS the page
 * (claude.ai), and one plain column on its right, split by a hairline, holds Today (Apple
 * Reminders / Xcode inspector). When the Super presents, puts a page side by side or the owner
 * opens a running job, that column widens into a tab panel ("Today · <name>", Claude Artifacts).
 *
 * The plan keeps the stage's shape (StagePlan) so every existing mechanism (the cards' views, the
 * shown child's slot, the web budget, Others, the present queue, the owner's gestures) runs
 * unchanged: a card the panel does not show is `others` (reached from the head's Others button)
 * or `tab` (presented, waiting behind its tab). Pure: tests/unit/super-page.test.ts.
 */
import type { SuperView } from '../../../lib/superTypes';
import type { CardPlan, Rect, StageItem, StagePlan } from './superLayout';

/** Every size of the page, in one place (4 px grid). */
export const PAGE = {
  /** Today's column (r4 frame: ~360 px). */
  TODAY: 360,
  /** A narrower window's column. */
  TODAY_TIGHT: 300,
  /** Below this the column would squeeze the chat: Today folds behind the head's switch. */
  TIGHT_PX: 1040,
  /** Below this the page is one column with a "Chat · Today" switch (the phone's form). */
  SWITCH_PX: 720,
  /** The one-column form's "Chat · Today" switch, above both sides. */
  SWITCH: 52,
  /** The panel's tab row. */
  TABS: 48,
  /** The read-only line under the tab row while a job's chat is shown ("Read only. Talk to Claude"). */
  BAND: 32,
  /** The chat keeps at least this much beside an open panel. */
  CHAT_MIN: 440,
  /** The panel's share of the page while it shows a card (r4 frame: 640 of 1208). */
  PANEL_SHARE: 0.53,
  PANEL_MIN: 420,
  /** A presentation tab's bar: its counter, ← →, Tek / Yan yana (the phone's adds ✕ and the name). */
  BAR: 52,
  /** A presentation tab's strip of small pictures, under the picture (2+ pictures). */
  THUMBS: 116,
  /** The phone's strip also carries the position dots. */
  THUMBS_PHONE: 132,
  /** The space around the picture inside the tab, and between two side by side. */
  PAD: 16,
} as const;

/** What the right side shows: Today's list, or one card (presented, side by side, or a job). */
export interface PagePanel {
  /** The right column / panel, the whole height. */
  rect: Rect;
  /** Its tab row (absent while it shows only Today and nothing else is open). */
  tabs?: Rect;
  /** The read-only line under the tab row (a job's chat is shown): the body starts below it. */
  band?: Rect;
  /** The cards with a tab, in order (presented, or the one side by side). */
  ids: string[];
  /** The card shown, or null = Today. */
  open: string | null;
  /** The page is one column (the phone's form): the chat and the panel take turns. */
  switch: boolean;
  /** A presentation tab is shown: its bar (counter, ← →, Tek / Yan yana) and its strip. */
  bar?: Rect;
  thumbs?: Rect;
  /** The presentation fills the one-column page (the phone's full page, one ✕, no tab row). */
  full?: boolean;
}

export interface PageOptions {
  /** The owner's tab pick: a card id, 'today', or null (follow the view: its first card). */
  tab?: string | null;
  /** The one-column form's pick (the phone's "Chat · Today" switch). */
  side?: 'chat' | 'panel';
  /** The card picked in a presentation (the stage's `selected`). */
  selected?: string | null;
  /**
   * The tab model (presentTabs.ts, owner 25 Nov): every card that has a tab, and the tab shown.
   * Given, it replaces the view-derived `tab`/`selected` path: `show` is what the body draws (one
   * picture, two side by side, a job's chat) and empty means Today.
   */
  tabs?: {
    cards: readonly string[];
    show: readonly string[];
    /** The shown tab is a presentation: its bar above, and with 2+ pictures its strip below. */
    present?: { count: number };
  };
  /** The widths he dragged the panel to (C15), per what it shows: Today, or a card. */
  panelWant?: { today?: number; card?: number };
  /** The Browser tab is selected (task super-sag-panel UX 6): a card-wide panel, no card drawn. */
  browser?: boolean;
  /**
   * A member's page (plan ekip-penceresi-v2, Decision 5): its panel is Telegram's info column, open
   * or closed by his choice (`true`/`false`), or by the width rule when he never chose (`null`:
   * open when the chat keeps CHAT_MIN beside it). Absent = main's page (always open). A closed
   * panel gives the chat the whole width; a card shown (a presentation, a job) still opens it.
   */
  memberPanel?: boolean | null;
}

/** Is a member's panel open (Decision 5)? His choice, else the width rule. */
export function memberPanelOpen(width: number, choice: boolean | null, todayWant?: number): boolean {
  if (choice !== null) return choice;
  return Math.round(width) - panelWidth(width, false, todayWant) >= PAGE.CHAT_MIN;
}

/** The Browser tab's key in the panel (`open` while it is selected). */
export const PANEL_BROWSER_KEY = 'b:panel';

/** The cards the view puts in the panel, in its order (only cards still on the record). */
export function panelCards(items: readonly StageItem[], view: SuperView): string[] {
  const ids = new Set(items.map((i) => i.id));
  if (view.mode === 'half') return view.card && ids.has(view.card) ? [view.card] : [];
  if (view.mode === 'present') return (view.cards ?? []).filter((id) => ids.has(id));
  return [];
}

/** Which card the panel shows: his tab pick, else the presentation's selection, else the first. */
export function openCard(ids: readonly string[], opts: PageOptions): string | null {
  if (opts.tab === 'today') return null;
  if (opts.tab && ids.includes(opts.tab)) return opts.tab;
  if (opts.selected && ids.includes(opts.selected)) return opts.selected;
  return ids[0] ?? null;
}

/** The narrowest panel he can drag to (C15, D17): 300, or less when the window cannot hold both. */
export const PANEL_FLOOR = 300;

/** The bounds of a dragged panel width: the chat keeps CHAT_MIN, the panel PANEL_FLOOR unless the
 *  window is too narrow for both, where the chat's bound wins. */
export function panelBounds(width: number): { min: number; max: number } {
  const max = Math.max(0, Math.round(width) - PAGE.CHAT_MIN);
  return { min: Math.min(PANEL_FLOOR, max), max };
}

/**
 * The panel's width beside the chat: Today's column, or the wider card panel. `wanted` is the
 * width he dragged it to (C15): clamped to panelBounds, never trusted beyond them; an invalid one
 * (NaN, zero, negative) is ignored and the default stands.
 */
export function panelWidth(width: number, showsCard: boolean, wanted?: number): number {
  if (wanted !== undefined && Number.isFinite(wanted) && wanted > 0) {
    const { min, max } = panelBounds(width);
    return Math.max(min, Math.min(Math.round(wanted), max));
  }
  if (!showsCard) return width < PAGE.TIGHT_PX ? PAGE.TODAY_TIGHT : PAGE.TODAY;
  const want = Math.round((width * PAGE.PANEL_SHARE) / 4) * 4;
  return Math.max(PAGE.PANEL_MIN, Math.min(want, width - PAGE.CHAT_MIN));
}

const zero = (x = 0, y = 0): Rect => ({ x, y, width: 0, height: 0 });

/**
 * The page's plan: the chat on the left (full height), the panel on the right; the card the panel
 * shows is `present` in the panel's body, the rest of the panel's cards `tab`, every other card
 * `others`. In the one-column form the side not picked has zero width.
 */
export function planPage(items: readonly StageItem[], view: SuperView, stage: { width: number; height: number }, opts: PageOptions = {}): StagePlan & { page: PagePanel } {
  const W = Math.max(0, Math.round(stage.width));
  const H = Math.max(0, Math.round(stage.height));
  const model = opts.tabs;
  const ids = model ? [...model.cards] : panelCards(items, view);
  const browser = !!opts.browser;
  // The Browser tab draws its own body: every card waits behind its tab meanwhile.
  const shows = browser ? [] : model ? model.show.filter((id) => items.some((i) => i.id === id)) : [];
  const open = browser ? PANEL_BROWSER_KEY : model ? (shows[0] ?? null) : openCard(ids, opts);
  const oneColumn = W < PAGE.SWITCH_PX;
  const side = opts.side ?? 'chat';
  let chatW: number;
  let panelX: number;
  let panelW: number;
  if (oneColumn) {
    chatW = side === 'chat' ? W : 0;
    panelX = 0;
    panelW = side === 'panel' ? W : 0;
  } else if (opts.memberPanel !== undefined && open === null && !memberPanelOpen(W, opts.memberPanel, opts.panelWant?.today)) {
    // A member's closed panel (Decision 5): the chat takes the whole width, no Today column.
    panelW = 0;
    chatW = W;
    panelX = W;
  } else {
    panelW = panelWidth(W, open !== null, open !== null ? opts.panelWant?.card : opts.panelWant?.today);
    chatW = W - panelW;
    panelX = chatW;
  }
  const present = model?.present && open !== null && !browser ? model.present : undefined;
  // The phone's presentation is a full page: no switch and no tab row over it, one ✕ in its bar.
  const full = oneColumn && side === 'panel' && !!present;
  // The tab row shows wherever the panel side shows (D2): it carries Today's actions, so even the
  // one-column form with only Today has it. Only the phone's full page, and a closed member
  // panel, go without.
  const tabsOn = !full && (oneColumn || panelW > 0);
  const top = oneColumn && !full ? PAGE.SWITCH : 0;
  // A job's chat is read-only here: a thin line says so above the body (option A, 3 Dec).
  const bandOn = tabsOn && panelW > 0 && !browser && open !== null && items.find((i) => i.id === open)?.kind === 'chat';
  const bodyY = top + (tabsOn ? PAGE.TABS : 0) + (bandOn ? PAGE.BAND : 0);
  let body: Rect = { x: panelX, y: bodyY, width: panelW, height: Math.max(0, H - bodyY) };
  let bar: Rect | undefined;
  let thumbs: Rect | undefined;
  const shown: Rect[] = [];
  if (present && panelW > 0) {
    // The bar (counter, ← →, Tek / Yan yana) only says something with 2+ pictures; the phone's
    // full page keeps it for its ✕ (D15). One picture's only header is its tab.
    const barOn = present.count >= 2 || full;
    if (barOn) bar = { x: panelX, y: bodyY, width: panelW, height: PAGE.BAR };
    const stripH = present.count >= 2 ? (oneColumn ? PAGE.THUMBS_PHONE : PAGE.THUMBS) : 0;
    if (stripH) thumbs = { x: panelX, y: H - stripH, width: panelW, height: stripH };
    const y = bodyY + (barOn ? PAGE.BAR : PAGE.PAD);
    body = { x: panelX + PAGE.PAD, y, width: Math.max(0, panelW - 2 * PAGE.PAD), height: Math.max(0, H - stripH - y - PAGE.PAD) };
    if (shows.length >= 2) {
      const w = Math.max(0, Math.floor((body.width - PAGE.PAD) / 2));
      shown.push({ ...body, width: w }, { ...body, x: body.x + w + PAGE.PAD, width: w });
    } else shown.push(body);
  } else shown.push(body);
  const rectOf = (id: string): Rect | null => {
    if (browser) return null;
    if (!model) return id === open ? body : null;
    const i = shows.indexOf(id);
    return i >= 0 && shown[i] ? shown[i] : null;
  };
  const cards: Record<string, CardPlan> = {};
  const others: string[] = [];
  items.forEach((it, i) => {
    const inPanel = ids.includes(it.id);
    const at = panelW > 0 ? rectOf(it.id) : null;
    const where = at ? 'present' : inPanel ? 'tab' : 'others';
    if (where === 'others') others.push(it.id);
    cards[it.id] = {
      id: it.id,
      rect: at ?? zero(panelX, bodyY),
      where,
      shape: it.shape,
      owner: false,
      z: i + 1,
      // A card the panel shows has one header: its tab (C13, D15).
      ...(where === 'present' ? { chrome: 'panel' as const } : {}),
    };
  });
  const centre: Rect = { x: 0, y: top, width: chatW, height: Math.max(0, H - top) };
  const panel: PagePanel = {
    rect: { x: panelX, y: top, width: panelW, height: Math.max(0, H - top) },
    ...(tabsOn ? { tabs: { x: panelX, y: top, width: panelW, height: PAGE.TABS } } : {}),
    ...(bandOn ? { band: { x: panelX, y: top + PAGE.TABS, width: panelW, height: PAGE.BAND } } : {}),
    ids,
    open,
    switch: oneColumn && !full,
    ...(bar ? { bar } : {}),
    ...(thumbs ? { thumbs } : {}),
    ...(full ? { full: true } : {}),
  };
  return {
    width: W,
    height: H,
    narrow: false,
    phone: false,
    othersInHead: true,
    agendaInHead: true,
    mode: view.mode,
    centre,
    cards,
    others,
    othersRect: zero(chatW, 0),
    othersZone: zero(),
    agendaPill: zero(),
    pill: null,
    queue: { x: 0, y: 0, width: chatW, height: 0 },
    dock: zero(0, H),
    free: centre,
    centreWidth: chatW,
    unit: { left: 0, right: 0 },
    order: items.map((i) => i.id),
    orbit: [],
    layout: null,
    chat: 'column',
    page: panel,
  };
}
