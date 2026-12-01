import { panelBounds } from './superPage';

/**
 * The panel width he dragged (C15, D17), per Mac, in three slots: Today's column, a card (or the
 * browser), and a normal chat's panel. Written only when a drag ends or a key steps it, never on a window resize (the plan
 * re-clamps the stored width to the window instead, so a shrink never forgets it). Integers only;
 * anything else reads as "no width", the default. Tests: tests/dashboard/panel-divider.test.ts.
 */
export type PanelSlot = 'today' | 'card' | 'chat';
export interface PanelWant { today?: number; card?: number; chat?: number }

export const PANEL_KEYS: Record<PanelSlot, string> = {
  today: 'dc.super.panelW.today',
  card: 'dc.super.panelW.card',
  // A normal chat's panel (task normal-sohbet-super-in-sag-panelini-paylasir, plan D5): its own slot.
  chat: 'dc.chat.panelW',
};

/** One ←/→ step on the focused divider. */
export const PANEL_STEP = 16;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const store = (): Store | null => {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
};

function readOne(s: Store | null, key: string): number | undefined {
  try {
    const raw = s?.getItem(key);
    if (!raw || !/^\d{1,5}$/.test(raw)) return undefined;
    const n = Number(raw);
    return n > 0 ? n : undefined;
  } catch { return undefined; }
}

export function readPanelWant(s: Store | null = store()): PanelWant {
  const today = readOne(s, PANEL_KEYS.today);
  const card = readOne(s, PANEL_KEYS.card);
  const chat = readOne(s, PANEL_KEYS.chat);
  return { ...(today ? { today } : {}), ...(card ? { card } : {}), ...(chat ? { chat } : {}) };
}

export function writePanelWant(slot: PanelSlot, width: number | null, s: Store | null = store()): void {
  try {
    if (width === null) s?.removeItem(PANEL_KEYS[slot]);
    else if (Number.isFinite(width) && width > 0) s?.setItem(PANEL_KEYS[slot], String(Math.round(width)));
  } catch { /* a full or blocked storage keeps the default */ }
}

/** The panel width for a pointer at `clientX` over a page whose right edge is `right`, clamped. */
export function dragWidth(pageWidth: number, right: number, clientX: number): number {
  const { min, max } = panelBounds(pageWidth);
  return Math.max(min, Math.min(Math.round(right - clientX), max));
}

/** A key on the focused divider: ← widens the panel (the line moves left), → narrows it. */
export function stepWidth(pageWidth: number, current: number, key: string): number | null {
  const d = key === 'ArrowLeft' ? PANEL_STEP : key === 'ArrowRight' ? -PANEL_STEP : 0;
  if (!d) return null;
  const { min, max } = panelBounds(pageWidth);
  return Math.max(min, Math.min(current + d, max));
}
