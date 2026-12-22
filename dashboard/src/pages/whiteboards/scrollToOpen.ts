/**
 * When the board explorer brings the open board's row into view (owner, 3 Ara: "every action
 * scrolls me to the open board, even when I open a sub-folder up top").
 *
 * The rule: a scroll is OWED only when the open board CHANGES (or the list first loads with it
 * open), and it is paid once, as soon as that board's row is drawn (its folder may open a render
 * later), and only when the row is out of sight. Opening or folding a folder, pinning, a search or
 * the owner's own scrolling re-render the list but owe nothing. A debt nobody could pay in
 * {@link SCROLL_DEBT_MS} after the list loaded (the row filtered away) lapses, so a later action
 * never jumps the list to a board opened long ago.
 */
export const SCROLL_DEBT_MS = 2_000;

export interface ScrollDebt {
  slug: string;
  /** After this (ms) the debt lapses unpaid. */
  until: number;
}

/** The open board changed to `slug` (or the list just loaded): a scroll is owed to its row. */
export function oweScroll(slug: string | null, now: number): ScrollDebt | null {
  return slug ? { slug, until: now + SCROLL_DEBT_MS } : null;
}

/**
 * What a render does with the debt: `scroll` (the row is there: bring it into view and clear the
 * debt), `wait` (not drawn yet: keep it), `drop` (lapsed: clear it without moving the list),
 * `none` (nothing owed).
 */
export function settleScroll(debt: ScrollDebt | null, rowFound: boolean, now: number): 'scroll' | 'wait' | 'drop' | 'none' {
  if (!debt) return 'none';
  if (now > debt.until) return 'drop';
  return rowFound ? 'scroll' : 'wait';
}

/**
 * The scrollTop that shows a row inside its scroller, moving as little as possible (`nearest`);
 * the same scrollTop when the row is already wholly in sight. Only that one scroller moves, never
 * the window's sidebar column around it (its anchor layer reads a column scroll as the owner's).
 */
export function revealTop(scrollTop: number, box: { top: number; bottom: number }, row: { top: number; bottom: number }): number {
  if (row.top < box.top) return scrollTop - (box.top - row.top);
  if (row.bottom > box.bottom) return scrollTop + Math.min(row.bottom - box.bottom, row.top - box.top);
  return scrollTop;
}
