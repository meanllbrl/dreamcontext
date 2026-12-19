import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PHONE_HOLD_CLASS, noContextMenu } from '../../../lib/phoneHold';
import { haptic } from '../../../lib/haptics';
import { dropSlot, placeAt, sameOrder } from '../stripOrder';
import { PgIcon, type PgIconName } from './icons';

export interface StripItem { key: string; label: string; count?: number; movable?: boolean }

/** Hold this long without moving to lift a chip (iOS's own long-press feel). */
export const STRIP_HOLD_MS = 380;
/** A finger that moves this far before the hold is a scroll, never a lift. */
const STRIP_SLOP_PX = 8;
/** A lifted chip this close to an edge scrolls the strip. */
const STRIP_EDGE_PX = 40;
const STRIP_EDGE_STEP = 4;
const STRIP_EDGE_STEP_MAX = 18;

interface Press { key: string; id: number; x: number; y: number; timer: number }
interface Lift { key: string; order: string[]; grab: number; x: number }

/**
 * The glass project strip (pwa-01 `filter-chip` in `app-header`): `All` first, then the chosen
 * projects. Selected = a neutral inner capsule (never a violet fill). A chip's count = chats waiting
 * on the owner there; zero draws nothing. The selected chip scrolls into view.
 *
 * Reorder (telefon-proje-sirala): hold a project chip to lift it, drag it sideways, let go to drop;
 * `All` never moves. Near an edge the strip scrolls under the lifted chip. A trailing `…` chip
 * opens the Reorder sheet for anyone who never finds the hold.
 */
export function PhoneStrip({ items, selected, onSelect, label, onReorder, onOpenReorder, reorderLabel, reorderIcon = 'more' }: {
  items: readonly StripItem[];
  selected: string;
  onSelect: (key: string) => void;
  label: string;
  onReorder?: (order: string[]) => void;
  onOpenReorder?: () => void;
  reorderLabel?: string;
  /** The trailing chip's glyph (Threads: `plus`, it adds a channel). */
  reorderIcon?: PgIconName;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const [lift, setLift] = useState<Lift | null>(null);
  const liftRef = useRef<Lift | null>(null);
  liftRef.current = lift;
  // The click that ends a drag must not also select the chip.
  const swallowClick = useRef(false);
  const edgeFrame = useRef<number | null>(null);
  /** The finger's x, written on every move BEFORE React renders. The edge loop reads this, never
   *  `lift.x`: a frame that ran before the render saw the old x, called the finger off the edge and
   *  stopped, and a finger held still at the edge sends no new move to start it again. */
  const fingerX = useRef(0);
  const reorderRef = useRef(onReorder);
  reorderRef.current = onReorder;

  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(selected)}"]`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [selected]);

  const movable = new Set(items.filter((it) => it.movable).map((it) => it.key));
  const byKey = new Map(items.map((it) => [it.key, it]));
  const shown = lift ? lift.order.map((k) => byKey.get(k)).filter((it): it is StripItem => !!it) : items;

  const chipEl = (key: string) => ref.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? null;

  /** The lifted chip's left edge in the strip's content box, from the finger's x, kept inside the
   *  strip's visible part (the strip clips: a chip dragged past its edge would vanish). */
  const contentLeft = (l: Lift) => {
    const strip = ref.current;
    if (!strip) return 0;
    const raw = l.x - strip.getBoundingClientRect().left + strip.scrollLeft - l.grab;
    const w = chipEl(l.key)?.offsetWidth ?? 0;
    return Math.max(strip.scrollLeft, Math.min(strip.scrollLeft + strip.clientWidth - w, raw));
  };

  /** Re-slot the lifted chip under the finger (called on a move and on an edge scroll). */
  const track = (l: Lift) => {
    const el = chipEl(l.key);
    if (!el) return l;
    const center = contentLeft(l) + el.offsetWidth / 2;
    const moving = l.order.filter((k) => movable.has(k));
    const others = moving.filter((k) => k !== l.key);
    const centers = others.map((k) => { const c = chipEl(k); return c ? c.offsetLeft + c.offsetWidth / 2 : 0; });
    const nextMoving = placeAt(moving, l.key, dropSlot(centers, center));
    const fixed = l.order.filter((k) => !movable.has(k));
    const order = [...fixed, ...nextMoving];
    return sameOrder(order, l.order) ? l : { ...l, order };
  };

  // The lifted chip follows the finger: drawn after every re-slot, measured without its transform.
  useLayoutEffect(() => {
    if (!lift) return;
    const el = chipEl(lift.key);
    if (el) el.style.transform = `translateX(${contentLeft(lift) - el.offsetLeft}px) scale(1.06)`;
  });

  const stopEdge = () => {
    if (edgeFrame.current !== null) cancelAnimationFrame(edgeFrame.current);
    edgeFrame.current = null;
  };
  const edgeScroll = () => {
    const strip = ref.current;
    const l = liftRef.current;
    if (!strip || !l) { stopEdge(); return; }
    const r = strip.getBoundingClientRect();
    const x = fingerX.current;
    // Deeper into the edge zone (or past the edge) = faster, like iOS.
    const into = x < r.left + STRIP_EDGE_PX ? -(r.left + STRIP_EDGE_PX - x) : x > r.right - STRIP_EDGE_PX ? x - (r.right - STRIP_EDGE_PX) : 0;
    if (!into) { stopEdge(); return; }
    const step = Math.sign(into) * Math.min(STRIP_EDGE_STEP_MAX, STRIP_EDGE_STEP + Math.abs(into) / 3);
    const before = strip.scrollLeft;
    strip.scrollLeft = before + step;
    if (strip.scrollLeft !== before) setLift((cur) => (cur ? track({ ...cur, x }) : cur));
    edgeFrame.current = requestAnimationFrame(() => handlers.current.edge());
  };

  const endPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };

  const drop = (keep: boolean) => {
    stopEdge();
    endPress();
    const l = liftRef.current;
    if (!l) return;
    const el = chipEl(l.key);
    if (el) el.style.transform = '';
    setLift(null);
    swallowClick.current = true;
    window.setTimeout(() => { swallowClick.current = false; }, 0);
    if (!keep) return;
    const next = l.order.filter((k) => movable.has(k));
    const before = items.filter((it) => it.movable).map((it) => it.key);
    if (!sameOrder(next, before)) reorderRef.current?.(next);
  };

  // While a chip is lifted the page must not scroll: a non-passive touchmove that cancels it.
  useEffect(() => {
    const strip = ref.current;
    if (!strip) return undefined;
    const block = (e: TouchEvent) => { if (liftRef.current) e.preventDefault(); };
    strip.addEventListener('touchmove', block, { passive: false });
    return () => strip.removeEventListener('touchmove', block);
  }, []);

  // A finger may leave the strip while dragging: the moves and the release are read on the window.
  // The listeners are added ONCE and call this render's handlers through a ref, so a re-render
  // (the lift itself, a live chat update) never ends a press or a drag in progress (r1).
  const handlers = useRef({
    move: (_e: PointerEvent) => {},
    up: (_e: PointerEvent) => {},
    cancel: (_e: PointerEvent) => {},
    edge: () => {},
  });
  handlers.current = {
    move: (e) => {
      const p = press.current;
      if (!p || e.pointerId !== p.id) return;
      if (!liftRef.current) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > STRIP_SLOP_PX) endPress();
        return;
      }
      fingerX.current = e.clientX;
      setLift((cur) => (cur ? track({ ...cur, x: e.clientX }) : cur));
      if (edgeFrame.current === null) edgeFrame.current = requestAnimationFrame(() => handlers.current.edge());
    },
    up: (e) => {
      if (!press.current || e.pointerId !== press.current.id) return;
      if (liftRef.current) drop(true); else endPress();
    },
    cancel: (e) => {
      if (!press.current || e.pointerId !== press.current.id) return;
      if (liftRef.current) drop(false); else endPress();
    },
    edge: edgeScroll,
  };
  useEffect(() => {
    const move = (e: PointerEvent) => handlers.current.move(e);
    const up = (e: PointerEvent) => handlers.current.up(e);
    const cancel = (e: PointerEvent) => handlers.current.cancel(e);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      // Unmount only: the press timer and the edge frame end with the strip.
      if (edgeFrame.current !== null) cancelAnimationFrame(edgeFrame.current);
      edgeFrame.current = null;
      if (press.current) window.clearTimeout(press.current.timer);
      press.current = null;
    };
  }, []);

  const startPress = (e: React.PointerEvent<HTMLButtonElement>, key: string) => {
    if (!onReorder || !movable.has(key) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    endPress();
    const x = e.clientX;
    const button = e.currentTarget;
    const id = e.pointerId;
    const timer = window.setTimeout(() => {
      if (!press.current || press.current.id !== id) return;
      const grab = x - button.getBoundingClientRect().left;
      try { button.setPointerCapture?.(id); } catch { /* the window listeners still follow it */ }
      haptic('medium');
      fingerX.current = x;
      setLift({ key, order: items.map((it) => it.key), grab, x });
    }, STRIP_HOLD_MS);
    press.current = { key, id, x, y: e.clientY, timer };
  };

  return (
    <div className="pg-strip" role="tablist" aria-label={label} ref={ref} data-sorting={lift ? 'true' : undefined}>
      {shown.map((it) => {
        const on = it.key === selected;
        const lifted = lift?.key === it.key;
        return (
          <button
            key={it.key}
            type="button"
            role="tab"
            aria-selected={on}
            data-key={it.key}
            data-testid={`pg-chip-${it.key}`}
            className={`pg-filter-chip${on ? ' pg-filter-chip--on' : ''}${lifted ? ' pg-filter-chip--lift' : ''}${it.movable && onReorder ? ` ${PHONE_HOLD_CLASS}` : ''}`}
            onClick={() => { if (!swallowClick.current) onSelect(it.key); }}
            onPointerDown={(e) => startPress(e, it.key)}
            onContextMenu={it.movable && onReorder ? noContextMenu : undefined}
          >
            <span className="pg-filter-chip-l">{it.label}</span>
            {it.count ? <span className="pg-filter-chip-n">{it.count}</span> : null}
          </button>
        );
      })}
      {onOpenReorder ? (
        <button
          type="button"
          className="pg-filter-chip pg-filter-chip--more"
          aria-label={reorderLabel}
          title={reorderLabel}
          data-testid="pg-strip-reorder"
          onClick={onOpenReorder}
        >
          <PgIcon name={reorderIcon} size={18} stroke={reorderIcon === 'more' ? 2.6 : 2.2} />
        </button>
      ) : null}
    </div>
  );
}
