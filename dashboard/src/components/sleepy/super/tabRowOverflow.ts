/**
 * How a tab row that outgrows its width behaves, for the panel's tab row and Today's own strip
 * (All, Waiting on you, Working, Scorecard): measured closer first (`data-tight`), and while tabs
 * still wait past the right edge it says so (`data-more`: a fade and a small arrow). React never
 * owns these attributes.
 */

/** Tabs wait past the row's right edge: the soft fade at its end (and its arrow) shows. */
export function markMore(row: HTMLElement) {
  if (row.scrollLeft + row.clientWidth < row.scrollWidth - 1) row.setAttribute('data-more', 'true');
  else row.removeAttribute('data-more');
}

/** A row whose tabs do not fit at their own spacing draws closer; past that it scrolls. */
export function fitRow(row: HTMLElement) {
  row.removeAttribute('data-tight');
  if (row.scrollWidth > row.clientWidth + 1) row.setAttribute('data-tight', 'true');
  markMore(row);
}

/** Keep `fit` true to the row's width (`box`: the element whose width decides it) and its scroll. */
export function watchRow(row: HTMLElement, fit: (row: HTMLElement) => void, box: Element = row): () => void {
  fit(row);
  // A web font arriving late changes how wide the names are.
  let mounted = true;
  void document.fonts?.ready.then(() => { if (mounted) fit(row); });
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => fit(row));
  ro?.observe(box);
  // A mouse's vertical wheel moves the row sideways (a trackpad's own sideways scroll stands).
  // Non-passive: it is cancelled only while the row has somewhere to go that way.
  const onWheel = (e: WheelEvent) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.ctrlKey) return;
    const to = Math.max(0, Math.min(row.scrollWidth - row.clientWidth, row.scrollLeft + e.deltaY));
    if (to === row.scrollLeft) return;
    e.preventDefault();
    row.scrollLeft = to;
  };
  const onScroll = () => markMore(row);
  row.addEventListener('wheel', onWheel, { passive: false });
  row.addEventListener('scroll', onScroll, { passive: true });
  return () => { mounted = false; ro?.disconnect(); row.removeEventListener('wheel', onWheel); row.removeEventListener('scroll', onScroll); };
}
