import type { PointerEvent as ReactPointerEvent } from 'react';

/** A drag of a column's edge (`.tw-edge`, columnEdge.css): `at` turns the pointer into a width,
 *  `apply` draws it live (false = refused), `keep` stores the last one drawn on release. A press
 *  that never moved stores nothing. `tw-resizing` holds the cursor and stops text selection. */
export function startColumnDrag(e: ReactPointerEvent, o: { at(clientX: number): number; apply(w: number): boolean; keep(w: number): void }): void {
  if (e.button !== 0) return;
  e.preventDefault();
  let w: number | null = null;
  const move = (ev: PointerEvent) => {
    const next = o.at(ev.clientX);
    if (o.apply(next)) w = next;
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    document.body.classList.remove('tw-resizing');
    if (w !== null) o.keep(w);
  };
  document.body.classList.add('tw-resizing');
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
