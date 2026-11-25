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
  /** The chat keeps at least this much beside an open panel. */
  CHAT_MIN: 440,
  /** The panel's share of the page while it shows a card (r4 frame: 640 of 1208). */
  PANEL_SHARE: 0.53,
  PANEL_MIN: 420,
} as const;

/** What the right side shows: Today's list, or one card (presented, side by side, or a job). */
export interface PagePanel {
  /** The right column / panel, the whole height. */
  rect: Rect;
  /** Its tab row (absent while it shows only Today and nothing else is open). */
  tabs?: Rect;
  /** The cards with a tab, in order (presented, or the one side by side). */
  ids: string[];
  /** The card shown, or null = Today. */
  open: string | null;
  /** The page is one column (the phone's form): the chat and the panel take turns. */
  switch: boolean;
}

export interface PageOptions {
  /** The owner's tab pick: a card id, 'today', or null (follow the view: its first card). */
  tab?: string | null;
  /** The one-column form's pick (the phone's "Chat · Today" switch). */
  side?: 'chat' | 'panel';
  /** The card picked in a presentation (the stage's `selected`). */
  selected?: string | null;
}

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

/** The panel's width beside the chat: Today's column, or the wider card panel. */
export function panelWidth(width: number, showsCard: boolean): number {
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
  const ids = panelCards(items, view);
  const open = openCard(ids, opts);
  const oneColumn = W < PAGE.SWITCH_PX;
  const side = opts.side ?? 'chat';
  let chatW: number;
  let panelX: number;
  let panelW: number;
  if (oneColumn) {
    chatW = side === 'chat' ? W : 0;
    panelX = 0;
    panelW = side === 'panel' ? W : 0;
  } else {
    panelW = panelWidth(W, open !== null);
    chatW = W - panelW;
    panelX = chatW;
  }
  const tabsOn = ids.length > 0;
  const top = oneColumn ? PAGE.SWITCH : 0;
  const bodyY = top + (tabsOn ? PAGE.TABS : 0);
  const body: Rect = { x: panelX, y: bodyY, width: panelW, height: Math.max(0, H - bodyY) };
  const cards: Record<string, CardPlan> = {};
  const others: string[] = [];
  items.forEach((it, i) => {
    const inPanel = ids.includes(it.id);
    const where = it.id === open && panelW > 0 ? 'present' : inPanel ? 'tab' : 'others';
    if (where === 'others') others.push(it.id);
    cards[it.id] = {
      id: it.id,
      rect: where === 'present' ? body : zero(panelX, bodyY),
      where,
      shape: it.shape,
      owner: false,
      z: i + 1,
    };
  });
  const centre: Rect = { x: 0, y: top, width: chatW, height: Math.max(0, H - top) };
  const panel: PagePanel = {
    rect: { x: panelX, y: top, width: panelW, height: Math.max(0, H - top) },
    ...(tabsOn ? { tabs: { x: panelX, y: top, width: panelW, height: PAGE.TABS } } : {}),
    ids,
    open,
    switch: oneColumn,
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
