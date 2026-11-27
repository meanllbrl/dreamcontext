import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import type { Rect } from './superLayout';
import './PresentTabs.css';

/**
 * The pieces of a presentation tab (owner 25 Nov, maketler "Onayla, yap"): the bar above the
 * picture (where you are, ← →, Tek / Yan yana), the strip of small pictures under it, the tab
 * menu (right click and ⋯), and the line a presentation leaves when it is in its own window.
 * Each is drawn by the page at the rect planPage gives it; the pictures themselves are the
 * stage's cards, so a page or a board stays live in its tab.
 */

/** One picture of a presentation, as the bar, the strip and the viewers read it. */
export interface Slide {
  id: string;
  /** Its short label inside the presentation ("Önce"). */
  label: string;
  /** Its own full title ("Ödeme: önce"). */
  title: string;
  /** A small picture for the strip (a project image), else its kind's glyph. */
  thumb?: string;
  glyph?: string;
}

const Arrow = ({ d }: { d: -1 | 1 }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d < 0 ? <path d="M10 3L5 8l5 5" /> : <path d="M6 3l5 5-5 5" />}
  </svg>
);

const SingleIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><rect x="3" y="3" width="10" height="10" rx="1.5" /></svg>
);
const PairIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><rect x="1.5" y="3" width="5.5" height="10" rx="1.2" /><rect x="9" y="3" width="5.5" height="10" rx="1.2" /></svg>
);
export const CloseGlyph = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M4 4l8 8M12 4l-8 8" /></svg>
);
export const DetachGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M9 2.5h4.5V7M13.5 2.5L8 8" /><path d="M12 9.5v3a1 1 0 01-1 1H3.5a1 1 0 01-1-1V5a1 1 0 011-1h3" />
  </svg>
);
export const StackGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden><rect x="4.5" y="4.5" width="9" height="9" rx="1.5" /><path d="M2.5 11V3.5a1 1 0 011-1H11" /></svg>
);

/**
 * The bar of a presentation tab. Desktop: "1 / 3", ← →, the keys' hint, then Tek / Yan yana. The
 * phone's full page puts its one ✕ and the presentation's name first.
 */
export function PresentBar({ rect, at, count, pair, onStep, onPair, phone, name, onClose }: {
  rect: Rect;
  at: number;
  count: number;
  pair: boolean;
  onStep: (d: -1 | 1) => void;
  onPair: (pair: boolean) => void;
  phone?: boolean;
  name?: string;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const pos = pair && count >= 2 ? `${at + 1}–${Math.min(count, at + 2)} / ${count}` : `${at + 1} / ${count}`;
  return (
    <div className="present-bar" data-testid="present-bar" data-page-side="bar" data-phone={phone ? 'true' : undefined}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      {phone && onClose && (
        <button type="button" className="present-bar-x" data-testid="present-close" aria-label={t('super.present.closeLabel')} title={t('super.present.closeLabel')} onClick={onClose}>
          <CloseGlyph size={18} />
        </button>
      )}
      {phone && name && <span className="present-bar-name" title={name}>{name}</span>}
      <span className="present-bar-pos" data-testid="present-pos" aria-live="polite">{pos}</span>
      {count >= 2 && !phone && (
        <span className="present-bar-steps">
          <button type="button" className="present-bar-step" data-testid="present-prev" aria-label={t('super.present.prev')} title={t('super.present.prev')} onClick={() => onStep(-1)}><Arrow d={-1} /></button>
          <button type="button" className="present-bar-step" data-testid="present-next" aria-label={t('super.present.next')} title={t('super.present.next')} onClick={() => onStep(1)}><Arrow d={1} /></button>
          <span className="present-bar-hint">{t('super.present.hint')}</span>
        </span>
      )}
      <span className="present-bar-fill" />
      {count >= 2 && (
        <span className="present-seg" role="group" aria-label={t('super.present.view')}>
          <button type="button" aria-pressed={!pair} data-testid="present-single" onClick={() => onPair(false)}><SingleIcon /><span>{t('super.present.single')}</span></button>
          <button type="button" aria-pressed={pair} data-testid="present-pair" onClick={() => onPair(true)}><PairIcon /><span>{t('super.present.pair')}</span></button>
        </span>
      )}
    </div>
  );
}

/** The strip of small pictures under a presentation; the one shown (two side by side) is marked. */
export function PresentThumbs({ rect, slides, shown, onPick, phone }: {
  rect: Rect;
  slides: readonly Slide[];
  shown: readonly string[];
  onPick: (id: string) => void;
  phone?: boolean;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  // The picture shown stays in view when the strip scrolls (a long presentation): only when the
  // shown picture changes, never on a re-render, so his own scroll of the strip stays put.
  const shownKey = shown.join('\n');
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('[aria-current="true"]');
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [shownKey]);
  const at = slides.findIndex((s) => s.id === shown[0]);
  return (
    <div className="present-thumbs" data-testid="present-thumbs" data-page-side="thumbs" data-phone={phone ? 'true' : undefined}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      {phone && (
        <div className="present-dots" aria-hidden>
          {slides.map((s, i) => <span key={s.id} data-on={i === at ? 'true' : undefined} />)}
        </div>
      )}
      {phone && slides.length >= 2 && <div className="present-swipe-hint" data-testid="present-swipe-hint">{t('super.present.swipe')}</div>}
      <div className="present-thumbs-row" ref={ref} role="tablist" aria-label={t('super.present.pictures').replace('{n}', String(slides.length))}>
        {slides.map((s) => (
          <button key={s.id} type="button" role="tab" className="present-thumb" data-testid="present-thumb" data-card={s.id}
            aria-selected={shown.includes(s.id)} aria-current={s.id === shown[0] ? 'true' : undefined} title={s.title} onClick={() => onPick(s.id)}>
            <span className="present-thumb-pic">
              {s.thumb ? <img src={s.thumb} alt="" draggable={false} /> : <span className="present-thumb-glyph" aria-hidden>{s.glyph ?? '▣'}</span>}
            </span>
            <span className="present-thumb-label">{s.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export interface TabMenuItem {
  key: string;
  label: string;
  /** Its key, shown at the right ("⌘W"). */
  keys?: string;
  disabled?: boolean;
  /** A rule above it. */
  sep?: boolean;
  go: () => void;
}

/** The tab menu (right click on a tab, or the row's ⋯): portalled, closes on Esc, a click outside, a pick. */
export function TabMenu({ at, items, onClose, testId = 'present-tab-menu' }: { at: { x: number; y: number }; items: readonly TabMenuItem[]; onClose: () => void; testId?: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState(at);
  // Kept inside the window: a menu opened near its right edge opens to the left.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - r.height - 8)) });
    el.querySelector<HTMLElement>('button:not([disabled])')?.focus();
  }, [at]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const btns = [...(ref.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])];
      if (!btns.length) return;
      e.preventDefault();
      e.stopPropagation();
      const i = btns.indexOf(document.activeElement as HTMLElement);
      btns[(i + (e.key === 'ArrowDown' ? 1 : btns.length - 1)) % btns.length]?.focus();
    };
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onDown, true); };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className="present-tab-menu" role="menu" data-testid={testId} style={{ left: pos.x, top: pos.y }}>
      {items.map((it) => (
        <div key={it.key} role="none">
          {it.sep && <div className="present-tab-menu-sep" role="separator" />}
          <button type="button" role="menuitem" data-testid={`present-menu-${it.key}`} disabled={it.disabled}
            onClick={() => { onClose(); it.go(); }}>
            <span>{it.label}</span>
            {it.keys && <kbd>{it.keys}</kbd>}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/** A presentation in its own window: one line at the top of the column, with the way back. */
export function DetachedLine({ name, onBack }: { name: string; onBack: () => void }) {
  const { t } = useI18n();
  return (
    <div className="present-detached" data-testid="present-detached" role="status">
      <DetachGlyph />
      <span className="present-detached-text"><b>{name}</b> {t('super.present.detachedTail')}</span>
      <button type="button" className="present-detached-back" data-testid="present-bring-back" onClick={onBack}>{t('super.present.bringBack')}</button>
    </div>
  );
}
