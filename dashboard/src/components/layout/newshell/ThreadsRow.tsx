import { useI18n } from '../../../context/I18nContext';
import { useThreadsUnread } from '../../../hooks/useThreads';
import { UnreadBadge } from './StatusMark';
import { threadsCountLabel, threadsRowState } from '../../threads/threadsModel';
import '../../threads/threads.css';

export { threadsRowState };

/** The bell drawn on the drawer row, the title bar and the phone's entry (one glyph everywhere). */
export function ThreadsBell({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1H3z" />
      <path d="M6.6 13.6a1.5 1.5 0 0 0 2.8 0" />
    </svg>
  );
}

/**
 * "Threads" with a bell, directly under "Global team" (Decision 1). Its count is the server's one
 * unread rule (C7, `GET /api/threads/unread`), neutral; warning-tinted only while a Priority post
 * is unread. It opens the Threads window.
 */
export function ThreadsRow({ onOpen, current = false }: { onOpen(): void; current?: boolean }) {
  const { t } = useI18n();
  const state = threadsRowState(useThreadsUnread());
  const label = t('threads.row');
  return (
    <button type="button" className={`ns-dr-row ns-dr-entry${current ? ' is-sel' : ''}`} aria-current={current ? 'page' : undefined}
      data-testid="drawer-threads" onClick={onOpen}
      aria-label={threadsCountLabel(label, state, t)}>
      <span className="ns-dr-ico ns-dr-ico--team" aria-hidden="true"><ThreadsBell /></span>
      <span className="ns-dr-t">{label}</span>
      {state.count !== null && (
        state.hot
          ? <span className="ns-dr-count ns-dr-count--hot" data-hot="true" data-testid="drawer-threads-count">{state.count}</span>
          : <UnreadBadge count={state.count} testid="drawer-threads-count" />
      )}
    </button>
  );
}
