import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { CARD_COLORS, type CardColor, type WidgetSize } from '../../lib/whiteboardWidgets';
import { WIDGET_SIZE_ORDER } from './widgetSize';
import { useWbText } from './whiteboardHost';

const LABEL: Record<WidgetSize, string> = { s: 'S', m: 'M', l: 'L', xl: 'XL' };
const NAME: Record<WidgetSize, string> = { s: 'Small', m: 'Medium', l: 'Large', xl: 'Extra large' };

/**
 * The S / M / L / XL segmented control for the selected widget (A17), and its colour.
 *
 * It floats in the canvas wrapper under the widget rather than inside the widget's own DOM:
 * Excalidraw hands pointer events to an embeddable only while it is active, and a size change
 * must work on a merely selected widget too. Positioned in the wrapper's pixel space by the
 * canvas, which hides it during a drag or resize.
 *
 * A widget dragged to a free-form size (`custom`) has no current preset; any segment snaps it
 * back to that preset's box.
 *
 * The last button is the card's colour (owner, 2026-10-05): it opens a row of the tints a card
 * can wear (the tab groups' names) and "none". It opens upward when the control sits in the
 * lower half of the window, so it never runs under the canvas's bottom bar. The canvas keys this
 * control on the widget, so another widget selected starts with the row closed (a pan or zoom
 * only moves it). Keyboard: the row takes focus on its current swatch, ←/→ move, Escape closes
 * it back onto the colour button.
 *
 * Whiteboard Tur 2 §R3 (rapor d4) makes it the selected card's small bar: lock first, then the
 * sizes and the colour, then comment, copy and delete (each present only when the canvas hands
 * its action in).
 */
export function WidgetSizePicker({ left, top, size, custom, color, onPick, onColor, onLock, onComment, onCopy, onDelete }: {
  left: number;
  top: number;
  size: WidgetSize;
  custom: boolean;
  color: CardColor | null;
  onPick: (size: WidgetSize) => void;
  onColor: (color: CardColor | null) => void;
  onLock?: () => void;
  onComment?: () => void;
  onCopy?: () => void;
  onDelete?: () => void;
}) {
  const tx = useWbText();
  const [colors, setColors] = useState(false);
  const [up, setUp] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // Centred under the card, but never past the board's edge: a card at the edge keeps its whole bar.
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const el = rootRef.current;
    const room = (el?.offsetParent as HTMLElement | null)?.clientWidth ?? 0;
    if (!el || !room) return;
    const w = el.offsetWidth;
    const base = left - w / 2;
    const clamped = Math.min(Math.max(base, 8), Math.max(8, room - w - 8));
    setShift(clamped - base);
  }, [left]);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!colors) return;
    const row = rowRef.current;
    (row?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? row?.querySelector<HTMLButtonElement>('button'))?.focus();
  }, [colors]);
  const closeColors = () => { setColors(false); toggleRef.current?.focus(); };
  const onRowKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeColors(); return; }
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const swatches = [...(rowRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const at = swatches.indexOf(document.activeElement as HTMLButtonElement);
    const next = swatches[(at + (e.key === 'ArrowRight' ? 1 : -1) + swatches.length) % swatches.length];
    next?.focus();
  };
  const colorName = (c: CardColor) => tx(`whiteboard.tabs.color.${c}`, c[0].toUpperCase() + c.slice(1));
  const toggleColors = () => {
    const box = rootRef.current?.getBoundingClientRect();
    setUp(!!box && box.top > window.innerHeight / 2);
    setColors((v) => !v);
  };
  return (
    <div
      className="wb-size-picker"
      ref={rootRef}
      style={{ left, top, transform: `translateX(calc(-50% + ${shift}px))` }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {onLock && (
        <>
          <BarButton label={tx('whiteboard.card.lock', 'Lock')} testId="wb-card-lock" onClick={onLock}><LockIcon /></BarButton>
          <span className="wb-size-sep" aria-hidden="true" />
        </>
      )}
      <div className="wb-size-segments" role="radiogroup" aria-label={tx('whiteboard.size.label', 'Widget size')}>
        {WIDGET_SIZE_ORDER.map((s) => {
          const current = !custom && s === size;
          return (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={current}
              className={`wb-size-option${current ? ' is-current' : ''}`}
              title={tx(`whiteboard.size.${s}`, NAME[s])}
              onClick={() => { if (!current) onPick(s); }}
            >
              {LABEL[s]}
            </button>
          );
        })}
      </div>
      <span className="wb-size-sep" aria-hidden="true" />
      <button
        ref={toggleRef}
        type="button"
        className="wb-color-toggle"
        aria-haspopup="true"
        aria-expanded={colors}
        title={tx('whiteboard.color.label', 'Card colour')}
        aria-label={tx('whiteboard.color.label', 'Card colour')}
        onClick={toggleColors}
      >
        <span className="wb-color-dot" data-card-color={color ?? undefined} aria-hidden="true" />
      </button>
      {(onComment || onCopy || onDelete) && <span className="wb-size-sep" aria-hidden="true" />}
      {onComment && <BarButton label={tx('whiteboard.card.comment', 'Comment')} testId="wb-card-comment" onClick={onComment}><CommentIcon /></BarButton>}
      {onCopy && <BarButton label={tx('whiteboard.card.copy', 'Duplicate')} testId="wb-card-copy" onClick={onCopy}><CopyIcon /></BarButton>}
      {onDelete && <BarButton label={tx('whiteboard.card.delete', 'Delete')} testId="wb-card-delete" danger onClick={onDelete}><TrashIcon /></BarButton>}
      {colors && (
        <div
          ref={rowRef}
          className={`wb-color-row${up ? ' is-up' : ''}`}
          onKeyDown={onRowKey}
          role="radiogroup"
          aria-label={tx('whiteboard.color.label', 'Card colour')}
        >
          <button
            type="button"
            role="radio"
            aria-checked={color === null}
            className="wb-color-swatch wb-color-swatch--none"
            title={tx('whiteboard.color.none', 'No colour')}
            aria-label={tx('whiteboard.color.none', 'No colour')}
            onClick={() => { closeColors(); if (color !== null) onColor(null); }}
          />
          {CARD_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              className="wb-color-swatch"
              data-card-color={c}
              title={colorName(c)}
              aria-label={colorName(c)}
              onClick={() => { closeColors(); if (color !== c) onColor(c); }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function BarButton({ label, testId, danger, onClick, children }: { label: string; testId: string; danger?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`wb-bar-btn${danger ? ' is-danger' : ''}`} data-testid={testId} title={label} aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

const ICON = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
function LockIcon() { return <svg {...ICON}><rect x="3.5" y="7" width="9" height="6.5" rx="1.2" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>; }
function CommentIcon() { return <svg {...ICON}><path d="M3 3.5h10v7H7.5L4.5 13v-2.5H3z" /></svg>; }
function CopyIcon() { return <svg {...ICON}><rect x="5.5" y="5.5" width="8" height="8" rx="1.2" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></svg>; }
function TrashIcon() { return <svg {...ICON}><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 9h5.8l.6-9M7 7v4M9 7v4" /></svg>; }
