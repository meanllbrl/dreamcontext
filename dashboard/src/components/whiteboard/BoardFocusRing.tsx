/**
 * The place a plain whiteboard was opened at (plan tasarimi-dogru-ac C10): a ring round it, with the
 * word Changed when an agent wrote it. An overlay over the canvas, never a selection, so it is
 * never sent as something the owner picked, and never saved.
 */
import type { BoardFocus } from '../../lib/designShown';
import { useI18n } from '../../context/I18nContext';
import type { CanvasView } from './RegionOutline';
import './BoardFocusRing.css';

interface Placed { id: string; x: number; y: number; width: number; height: number; isDeleted?: boolean }
export interface FocusBox { x: number; y: number; w: number; h: number }

/** Scene units of air between the place and its ring. */
const RING_PAD = 16;

/** The elements a focus names, among the ones on the board now. */
export function focusTargets<E extends { id: string; isDeleted?: boolean }>(elements: readonly E[], focus: BoardFocus | undefined): E[] {
  if (!focus) return [];
  const ids = new Set(focus.ids);
  return elements.filter((e) => ids.has(e.id) && !e.isDeleted);
}

/** The box round them, or null when none is there any more. */
export function focusBox(elements: readonly Placed[], focus: BoardFocus | undefined): FocusBox | null {
  const hit = focusTargets(elements, focus);
  if (!hit.length) return null;
  // Width and height run backwards on a line drawn right to left.
  const x0 = Math.min(...hit.map((e) => Math.min(e.x, e.x + e.width)));
  const y0 = Math.min(...hit.map((e) => Math.min(e.y, e.y + e.height)));
  const x1 = Math.max(...hit.map((e) => Math.max(e.x, e.x + e.width)));
  const y1 = Math.max(...hit.map((e) => Math.max(e.y, e.y + e.height)));
  return { x: x0 - RING_PAD, y: y0 - RING_PAD, w: x1 - x0 + 2 * RING_PAD, h: y1 - y0 + 2 * RING_PAD };
}

export function BoardFocusRing({ box, view, changed }: { box: FocusBox; view: CanvasView; changed: boolean }) {
  const { t } = useI18n();
  return (
    <div className="wb-focus" data-testid="board-focus" aria-hidden
      style={{ left: (box.x + view.scrollX) * view.zoom, top: (box.y + view.scrollY) * view.zoom, width: box.w * view.zoom, height: box.h * view.zoom }}>
      {changed && <span className="wb-focus-tag">{t('studio.markChanged')}</span>}
    </div>
  );
}
