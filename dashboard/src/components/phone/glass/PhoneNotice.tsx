import { PgIcon, type PgIconName } from './icons';

/**
 * A thin glass strip under the header (pwa-01 `notice`) for what blocks live work: which side is
 * off, what still works, the one action. Never a modal. Waking shows progress.
 */
export function PhoneNotice({ tone = 'asleep', title, body, action, onAction, pct, icon = 'laptop' }: {
  tone?: 'asleep' | 'waking' | 'error' | 'info';
  title: string;
  body?: string;
  action?: string;
  onAction?: () => void;
  pct?: number;
  icon?: PgIconName;
}) {
  return (
    <div className={`pg-notice pg-notice--${tone}`} role={tone === 'error' ? 'alert' : 'status'} data-testid="pg-notice">
      <span className="pg-notice-i"><PgIcon name={icon} size={20} stroke={1.9} /></span>
      <span className="pg-notice-t">
        <b>{title}</b>
        {body ? <small>{body}</small> : null}
        {tone === 'waking' && typeof pct === 'number' ? <i className="pg-notice-bar"><i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></i> : null}
      </span>
      {action && onAction ? <button type="button" className="pg-notice-a" onClick={onAction}>{action}</button> : null}
    </div>
  );
}
