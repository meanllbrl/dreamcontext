import { PgIcon } from './icons';

export type PhoneTab = 'chats' | 'widgets' | 'apps';

/** The Threads tab: not a page of the home but the door to the Threads window (owner 8 Dec:
 *  "Navigasyon barına threads kısmı ekle"), with the unread count on its icon. */
export interface PhoneTabThreads { label: string; count: number | null; aria: string; onOpen: () => void }

/**
 * The floating glass tab bar (pwa-01 `tab-bar`): Chats, Widgets (widget-ekleme-2 D1, the iOS
 * Today view's one place for widgets), Apps and, when the phone has Threads, the Threads door
 * (owner, 3 Dec and 8 Dec). Selected = a neutral glass capsule and primary ink. Chats counts chats
 * waiting on the owner; Threads its unread posts. One item drawing for all.
 */
export function PhoneTabBar({ tab, onTab, waiting, labels, threads }: {
  tab: PhoneTab;
  onTab: (tab: PhoneTab) => void;
  waiting: number;
  labels: { chats: string; widgets: string; apps: string; bar: string };
  threads?: PhoneTabThreads;
}) {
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
    <nav className="pg-tab-bar" aria-label={labels.bar}>
      <div className="pg-tab-bar-cap" role="tablist">
        {item('chats', 'chats', labels.chats, tab === 'chats', () => onTab('chats'), waiting)}
        {item('widgets', 'widgets', labels.widgets, tab === 'widgets', () => onTab('widgets'))}
        {item('apps', 'apps', labels.apps, tab === 'apps', () => onTab('apps'))}
        {threads ? item('threads', 'bell', threads.label, false, threads.onOpen, threads.count ?? 0, threads.aria) : null}
      </div>
    </nav>
  );
}
