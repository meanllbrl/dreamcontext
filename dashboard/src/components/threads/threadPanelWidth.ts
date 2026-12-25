/** The thread panel's width (pure): his dragged width, held so the feed and the panel both stay
 *  usable in the room there is. `room` is what the two share (the window less the channel column).
 *  A smaller window narrows what is drawn and never what is stored. */

export const THREAD_PANEL_MIN = 320;
export const THREAD_FEED_MIN = 360;
export const THREAD_PANEL_STEP = 16;
/** A window at most this wide opens the panel at the smaller default (threads.css). */
export const THREAD_PANEL_COMPACT_PX = 1100;

/** Too little room for both floors: the panel lies over the feed, as in a narrow window. */
export function threadPanelOver(room: number | null): boolean {
  return room !== null && room < THREAD_PANEL_MIN + THREAD_FEED_MIN;
}

/** `stored` null or 0 = never dragged, or double-clicked back. `room` null = not measured yet. */
export function threadPanelLayout(room: number | null, stored: number | null, compact: boolean): { width: number; min: number; max: number } {
  const chosen = stored || (compact ? 440 : 560);
  const min = THREAD_PANEL_MIN;
  if (room === null) return { width: chosen, min, max: Math.max(min, chosen) };
  const max = Math.max(min, Math.round(room) - THREAD_FEED_MIN);
  return { width: Math.round(Math.min(max, Math.max(min, chosen))), min, max };
}
