import { useLayoutEffect, useRef, useState } from 'react';
import { PgIcon } from './icons';

export type PhoneTab = 'chats' | 'widgets' | 'apps' | 'threads';

/** The Threads tab (owner 8 Dec: "Navigasyon barına threads kısmı ekle"), with the unread count
 *  on its icon. On a phone it is a page of the home like the others, the bar staying on screen
 *  (owner 12 Dec, Slack's way: "navigasyon barı durabilir threads kısmında"); on an upright tablet
 *  it is still the door to the Threads window. `onOpen` is what its tap does. */
export interface PhoneTabThreads { label: string; count: number | null; aria: string; onOpen: () => void }

/** Where the selected capsule sits inside the bar, measured from the selected item. */
interface PillPlace { x: number; w: number }

/**
 * The floating glass tab bar (pwa-01 `tab-bar`): Chats, Widgets (widget-ekleme-2 D1, the iOS
 * Today view's one place for widgets), Apps and, when the phone has Threads, the Threads door
 * (owner, 3 Dec and 8 Dec). Selected = a neutral glass capsule and primary ink. Chats counts chats
 * waiting on the owner; Threads its unread posts. One item drawing for all.
 *
 * The capsule is one element that glides to the tapped tab (owner 2026-12-11, his reference
 * recording), moved by a transform only. Until it is measured (and with no script at all) the
 * selected item draws its own capsule, so the bar never shows a tab without one.
 */
export function PhoneTabBar({ tab, onTab, waiting, labels, threads, away = false }: {
  tab: PhoneTab;
  onTab: (tab: PhoneTab) => void;
  waiting: number;
  labels: { chats: string; widgets: string; apps: string; bar: string };
  threads?: PhoneTabThreads;
  /** Out of the way (a thread open, Slack's way, or typing in Threads' box): it slides down. */
  away?: boolean;
}) {
  const capRef = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<PillPlace | null>(null);
  useLayoutEffect(() => {
    const cap = capRef.current;
    if (!cap) return undefined;
    const place = () => {
      const on = cap.querySelector<HTMLElement>('.pg-tab-item--on');
      if (!on || on.offsetWidth === 0) return;
      const next = { x: on.offsetLeft, w: on.offsetWidth };
      setPill((prev) => (prev && prev.x === next.x && prev.w === next.w ? prev : next));
    };
    place();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(place);
    ro.observe(cap);
    return () => ro.disconnect();
  }, [tab, !!threads, labels.chats, labels.widgets, labels.apps]);

  const item = (key: string, icon: 'chats' | 'widgets' | 'apps' | 'bell', label: string, on: boolean, onClick: () => void, count = 0, aria?: string) => (
    <button
      key={key}
      type="button"
      role="tab"
      aria-selected={on}
      {...(aria ? { 'aria-label': aria } : {})}
      className={`pg-tab-item${on ? ' pg-tab-item--on' : ''}`}
      data-testid={`pg-tab-${key}`}
      onClick={onClick}
    >
      <span className="pg-tab-item-i">
        <PgIcon name={icon} size={24} stroke={on ? 2.25 : 1.9} />
        {count > 0 ? <b className="pg-tab-item-n">{count}</b> : null}
      </span>
      <span className="pg-tab-item-l">{label}</span>
    </button>
  );
  return (
    <nav className="pg-tab-bar" aria-label={labels.bar} data-away={away || undefined} inert={away || undefined}>
      <div className="pg-tab-bar-cap" role="tablist" ref={capRef} data-pill={pill ? '' : undefined}>
        {pill ? (
          <span
            className="pg-tab-pill"
            aria-hidden="true"
            style={{ width: pill.w, transform: `translate3d(${pill.x}px, 0, 0)` }}
          />
        ) : null}
        {item('chats', 'chats', labels.chats, tab === 'chats', () => onTab('chats'), waiting)}
        {item('widgets', 'widgets', labels.widgets, tab === 'widgets', () => onTab('widgets'))}
        {item('apps', 'apps', labels.apps, tab === 'apps', () => onTab('apps'))}
        {threads ? item('threads', 'bell', threads.label, tab === 'threads', threads.onOpen, threads.count ?? 0, threads.aria) : null}
      </div>
    </nav>
  );
}
