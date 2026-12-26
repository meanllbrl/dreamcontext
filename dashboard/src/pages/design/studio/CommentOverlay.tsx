/**
 * Studio's one comment layer (D7 takvim), taken out of the image and video viewer so a screen, a
 * part's specimen and the theme comment the same way: in comment mode a click leaves a point and a
 * drag a region; the numbered pins and boxes are drawn on it in every mode. It works in its own
 * CSS pixels; each caller turns them into the place it stores (an asset's pixels, a screen's design
 * pixels, a specimen's pixels).
 *
 * Over a scrolling page (a screen), the wheel and a finger's drag scroll that page through
 * `scroll`; on a touch screen a long press, then a drag, draws a region. The layer is the one thing
 * under the finger, so it alone tells its host whose drag it is: `data-scrolled` while its page is
 * not at the top, `data-own-drag` while a region is drawn (the phone's viewer reads both).
 *
 * One click is enough (owner, 2026-12-22): the spot gets a pin, the part under it an outline, and the
 * composer opens beside them (`pop`, SpotComments.tsx). A pin's thread opens at the pin the same way.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { MIN_DRAG_PX, type Box } from './assetComments';
import { AnchoredPop, type OverlayPop } from './SpotComments';

export interface Pt { x: number; y: number }

/** One numbered comment on the layer, in its pixels: a pin, or a box when it has w and h. */
export interface OverlayMark { id: string; n: number; x: number; y: number; w?: number; h?: number; focus?: boolean; /** The agent is working on it: a soft pulsing ring (the batch glows together). */ work?: boolean; /** It carries a picture. */ pic?: boolean; label: string }

export interface CommentOverlayProps {
  commenting: boolean;
  marks: readonly OverlayMark[];
  onMark: (id: string) => void;
  /** A finished gesture: `from` where it started, `to` where it ended (the same spot for a click). */
  onPick: (from: Pt, to: Pt) => void;
  /** The region of the comment being written, drawn until it is posted. */
  draftBox?: Box | null;
  /** The spot of the comment being written. */
  draftAt?: Pt | null;
  /** The part that spot is on, outlined while the comment is written. */
  part?: Box | null;
  /** What hangs beside the draft or a pin: the composer, a thread. */
  pop?: OverlayPop | null;
  /** The page under the layer scrolls (a screen): where it stands, and by how many layer pixels to move it; absent: nothing scrolls. */
  scroll?: { at: number; by: (dy: number) => void };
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

export function CommentOverlay({ commenting, marks, onMark, onPick, draftBox, draftAt, part, pop, scroll, busy, scale = 1, testId = 'std-overlay' }: CommentOverlayProps) {
  // The gesture: where it began, the last point a scroll moved from, and whether a finger is scrolling.
  const g = useRef<{ from: Pt; last: Pt; touch: boolean; scrolling: boolean; region: boolean } | null>(null);
  const timer = useRef<number | null>(null);
  const [drag, setDrag] = useState<Box | null>(null);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const anchorOf = (m: OverlayMark) => (pop?.markId === m.id ? '' : undefined);
  const writing = !!pop && !pop.markId;
  const box = (b: Box) => ({ left: b.x, top: b.y, width: b.w, height: b.h });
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
    const touch = e.pointerType === 'touch' && !!scroll;
    g.current = { from: p, last: p, touch, scrolling: false, region: !touch };
    setDrag(null);
    clear();
    // A finger that rests draws a region; one that moves first scrolls.
    // `data-own-drag`: the drag that follows is this layer's, not its host's (the phone's viewer).
    const el = e.currentTarget;
    if (touch) timer.current = window.setTimeout(() => { if (g.current && !g.current.scrolling) { g.current.region = true; el.dataset.ownDrag = ''; } }, LONG_PRESS_MS);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = g.current;
    if (!s) return;
    const p = local(e);
    if (s.touch && !s.region) {
      if (!s.scrolling && !isRegion(s.from, p)) return;
      s.scrolling = true;
      clear();
      scroll?.by(s.last.y - p.y);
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
    delete e.currentTarget.dataset.ownDrag;
    if (!s || s.scrolling) return;
    onPick(s.from, local(e));
  };
  const onCancel = (e: ReactPointerEvent<HTMLDivElement>) => { g.current = null; clear(); setDrag(null); delete e.currentTarget.dataset.ownDrag; };
  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => { if (commenting) scroll?.by(e.deltaY); };

  return (
    <div ref={setLayer} className="std-overlay" data-commenting={commenting ? '' : undefined} data-scrolled={scroll && scroll.at > 0 ? '' : undefined} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onWheel={onWheel} data-testid={testId}>
      {marks.map((m) => (typeof m.w === 'number' && typeof m.h === 'number' && m.w > 0 && m.h > 0
        ? <button key={m.id} type="button" className="std-region" data-pop-anchor={anchorOf(m)} data-pic={m.pic ? '' : undefined} data-focus={m.focus ? '' : undefined} data-work={m.work ? '' : undefined} style={{ left: m.x, top: m.y, width: m.w, height: m.h }} onPointerDown={(e) => e.stopPropagation()} onClick={() => onMark(m.id)} aria-label={m.label}><i>{m.n}</i></button>
        : <button key={m.id} type="button" className="dsn-pin std-pin" data-pop-anchor={anchorOf(m)} data-pic={m.pic ? '' : undefined} data-focus={m.focus ? '' : undefined} data-work={m.work ? '' : undefined} style={{ left: m.x, top: m.y }} onPointerDown={(e) => e.stopPropagation()} onClick={() => onMark(m.id)} aria-label={m.label}>{m.n}</button>))}
      {drag && <div className="std-region std-region--drag" style={box(drag)} />}
      {/* The largest thing first: the box beside the part, or beside the spot when the part fills the window. */}
      {part && !draftBox && <div className="std-part" data-pop-anchor={writing ? '' : undefined} data-testid="std-part" style={box(part)} />}
      {draftBox && <div className="std-region std-region--drag" data-pop-anchor={writing ? '' : undefined} style={box(draftBox)} />}
      {draftAt && !draftBox && <span className="dsn-pin std-pin std-pin--draft" data-outlined={part ? '' : undefined} data-pop-anchor={writing ? '' : undefined} data-testid="std-draft-pin" style={{ left: draftAt.x, top: draftAt.y }} aria-hidden />}
      {pop && layer && <AnchoredPop key={pop.markId ?? ''} layer={layer} onOutside={pop.onOutside}>{pop.node}</AnchoredPop>}
    </div>
  );
}
