/**
 * Scroll `row`, and only `row`, sideways until `el` sits in its middle (as near as its ends allow).
 *
 * Never `scrollIntoView({ inline: 'center' })` for this: once the row is at its end, the browser
 * scrolls every box around it for the rest, `overflow: hidden` ones included. On the phone that
 * pushed the whole home to the left at the last projects (owner, 2026-12-24).
 */
export function centerInRow(row: HTMLElement, el: HTMLElement): void {
  if (typeof row.scrollTo !== 'function') return;
  const r = row.getBoundingClientRect();
  const e = el.getBoundingClientRect();
  const left = row.scrollLeft + (e.left + e.width / 2) - (r.left + r.width / 2);
  row.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
}
