import { PgIcon } from './icons';

export type PhoneTab = 'chats' | 'apps';

/**
 * The floating glass tab bar (pwa-01 `tab-bar`): two tabs only, Chats and Apps (owner, 3 Dec).
 * Selected = a neutral glass capsule and primary ink. Chats counts chats waiting on the owner.
 */
export function PhoneTabBar({ tab, onTab, waiting, labels }: {
  tab: PhoneTab;
  onTab: (tab: PhoneTab) => void;
  waiting: number;
  labels: { chats: string; apps: string; bar: string };
}) {
  const item = (key: PhoneTab, icon: 'chats' | 'apps', label: string, count = 0) => (
    <button
      key={key}
      type="button"
      role="tab"
      aria-selected={tab === key}
      className={`pg-tab-item${tab === key ? ' pg-tab-item--on' : ''}`}
      data-testid={`pg-tab-${key}`}
      onClick={() => onTab(key)}
    >
      <span className="pg-tab-item-i">
        <PgIcon name={icon} size={24} stroke={tab === key ? 2.25 : 1.9} />
        {count > 0 ? <b className="pg-tab-item-n">{count}</b> : null}
      </span>
      <span className="pg-tab-item-l">{label}</span>
    </button>
  );
  return (
    <nav className="pg-tab-bar" aria-label={labels.bar}>
      <div className="pg-tab-bar-cap" role="tablist">
        {item('chats', 'chats', labels.chats, waiting)}
        {item('apps', 'apps', labels.apps)}
      </div>
    </nav>
  );
}
