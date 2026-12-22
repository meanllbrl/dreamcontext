/**
 * Studio's one comment layer (D7 takvim), taken out of the image and video viewer so a screen, a
 * part's specimen and the theme comment the same way: in comment mode a click leaves a point and a
 * drag a region; the numbered pins and boxes are drawn on it in every mode. It works in its own
 * CSS pixels; each caller turns them into the place it stores (an asset's pixels, a screen's design
 * pixels, a specimen's pixels).
 *
 * Over a scrolling page (a screen), the wheel and a finger's drag scroll that page through
 * `onScrollBy`; on a touch screen a long press, then a drag, draws a region.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { MIN_DRAG_PX, type Box } from './assetComments';

export interface Pt { x: number; y: number }

/** One numbered comment on the layer, in its pixels: a pin, or a box when it has w and h. */
export interface OverlayMark { id: string; n: number; x: number; y: number; w?: number; h?: number; focus?: boolean; /** The agent is working on it: a soft pulsing ring (the batch glows together). */ work?: boolean; label: string }

export interface CommentOverlayProps {
  commenting: boolean;
  marks: readonly OverlayMark[];
  onMark: (id: string) => void;
  /** A finished gesture: `from` where it started, `to` where it ended (the same spot for a click). */
  onPick: (from: Pt, to: Pt) => void;
  /** The region of the comment being written, drawn until it is posted. */
  draftBox?: Box | null;
  /** The page under the layer scrolls by this many layer pixels (a screen); absent: nothing scrolls. */
  onScrollBy?: (dy: number) => void;
  /** No new gesture starts (a post is on its way). */
  busy?: boolean;
  /** The layer is drawn zoomed by this much (a CSS scale): pointers are turned back into layer pixels. */
  scale?: number;
  testId?: string;
}

/** How long a finger rests before its drag draws a region instead of scrolling. */
const LONG_PRESS_MS = 350;

/** Whether a gesture from `a` to `b` is a region (a drag) rather than a point (a click). */
export function isRegion(a: Pt, b: Pt): boolean {
  return Math.abs(b.x - a.x) >= MIN_DRAG_PX || Math.abs(b.y - a.y) >= MIN_DRAG_PX;
}

/** The box a drag from `a` to `b` covers, corners in any order. */
export function boxOf(a: Pt, b: Pt): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

export function CommentOverlay({ commenting, marks, onMark, onPick, draftBox, onScrollBy, busy, scale = 1, testId = 'std-overlay' }: CommentOverlayProps) {
  // The gesture: where it began, the last point a scroll moved from, and whether a finger is scrolling.
  const g = useRef<{ from: Pt; last: Pt; touch: boolean; scrolling: boolean; region: boolean } | null>(null);
  const timer = useRef<number | null>(null);
  const [drag, setDrag] = useState<Box | null>(null);
  const clear = () => { if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; } };
  useEffect(() => clear, []);
  useEffect(() => { if (!commenting) { g.current = null; setDrag(null); clear(); } }, [commenting]);

  const local = (e: ReactPointerEvent<HTMLDivElement>): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    const k = scale > 0 ? scale : 1;
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
  };
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!commenting || busy || e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = local(e);
    const touch = e.pointerType === 'touch' && !!onScrollBy;
    g.current = { from: p, last: p, touch, scrolling: false, region: !touch };
    setDrag(null);
    clear();
    // A finger that rests draws a region; one that moves first scrolls.
    if (touch) timer.current = window.setTimeout(() => { if (g.current && !g.current.scrolling) g.current.region = true; }, LONG_PRESS_MS);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = g.current;
    if (!s) return;
    const p = local(e);
    if (s.touch && !s.region) {
      if (!s.scrolling && !isRegion(s.from, p)) return;
      s.scrolling = true;
      clear();
      onScrollBy?.(s.last.y - p.y);
      s.last = p;
      return;
    }
    setDrag(boxOf(s.from, p));
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = g.current;
    g.current = null;
    clear();
    setDrag(null);
    if (!s || s.scrolling) return;
    onPick(s.from, local(e));
  };
  const onCancel = () => { g.current = null; clear(); setDrag(null); };
  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => { if (commenting && onScrollBy) onScrollBy(e.deltaY); };

  return (
    <div className="std-overlay" data-commenting={commenting ? '' : undefined} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onWheel={onWheel} data-testid={testId}>
      {marks.map((m) => (typeof m.w === 'number' && typeof m.h === 'number' && m.w > 0 && m.h > 0
        ? <button key={m.id} type="button" className="std-region" data-focus={m.focus ? '' : undefined} data-work={m.work ? '' : undefined} style={{ left: m.x, top: m.y, width: m.w, height: m.h }} onPointerDown={(e) => e.stopPropagation()} onClick={() => onMark(m.id)} aria-label={m.label}><i>{m.n}</i></button>
        : <button key={m.id} type="button" className="dsn-pin std-pin" data-focus={m.focus ? '' : undefined} data-work={m.work ? '' : undefined} style={{ left: m.x, top: m.y }} onPointerDown={(e) => e.stopPropagation()} onClick={() => onMark(m.id)} aria-label={m.label}>{m.n}</button>))}
      {drag && <div className="std-region std-region--drag" style={{ left: drag.x, top: drag.y, width: drag.w, height: drag.h }} />}
      {draftBox && <div className="std-region std-region--drag" style={{ left: draftBox.x, top: draftBox.y, width: draftBox.w, height: draftBox.h }} />}
    </div>
  );
}
