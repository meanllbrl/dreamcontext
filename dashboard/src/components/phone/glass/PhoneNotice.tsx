import { PgIcon, type PgIconName } from './icons';

/**
 * A thin glass strip under the header (pwa-01 `notice`) for what blocks live work: which side is
 * off, what still works, the one action. Never a modal. Waking shows progress.
 */
export function PhoneNotice({ tone = 'asleep', title, body, disclosure, action, onAction, actionDisabled, onClose, closeLabel, pct, icon = 'laptop', testId = 'pg-notice' }: {
  disclosure?: { expanded: boolean; label: string; toggle: () => void };
  tone?: 'asleep' | 'waking' | 'error' | 'info';
  title: string;
  body?: string;
  action?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  /** A notice he may put away for now: a small close button at the end. */
  onClose?: () => void;
  closeLabel?: string;
  pct?: number;
  icon?: PgIconName;
  testId?: string;
}) {
  return (
    <div className={`pg-notice pg-notice--${tone}`} role={tone === 'error' ? 'alert' : 'status'} data-testid={testId}>
      <span className="pg-notice-i"><PgIcon name={icon} size={20} stroke={1.9} /></span>
      <span className="pg-notice-t">
        <b>{title}</b>
        {body ? <small>{body}</small> : null}
        {tone === 'waking' && typeof pct === 'number' ? <i className="pg-notice-bar"><i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></i> : null}
      </span>
      {disclosure && <button type="button" className="pg-notice-details" aria-expanded={disclosure.expanded} onClick={disclosure.toggle}>{disclosure.label}</button>}
      {action && onAction ? <button type="button" className="pg-notice-a" onClick={onAction} disabled={actionDisabled}>{action}</button> : null}
      {onClose ? (
        <button type="button" className="pg-notice-x" onClick={onClose} aria-label={closeLabel ?? 'Close'} data-testid={`${testId}-close`}>
          <PgIcon name="close" size={16} stroke={2} />
        </button>
      ) : null}
    </div>
  );
}
