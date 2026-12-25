import type { ReactNode } from 'react';
import { GlassButton } from './GlassButton';
import { PgIcon } from './icons';

/**
 * The glass chat header (pwa-01 `nav-header`): a back capsule with the count of chats waiting
 * elsewhere, the chat's identity capsule (tap = the info sheet), search on the right. Search mode
 * morphs the row into the search field and a round X. At `tablet-portrait` there is no back.
 */
export function PhoneNavHeader({
  back, avatar, title, sub, heading, state, onIdentity, onSearch, action, search, labels,
}: {
  back?: { count: number; onBack: () => void } | null;
  avatar?: ReactNode;
  title?: string;
  sub?: string;
  /** A screen that is not a chat (Threads): a plain title (and a quiet line) in place of the
   *  identity capsule. */
  heading?: { title: string; sub?: string } | null;
  state: 'working' | 'asking' | 'idle' | 'asleep' | 'typing';
  onIdentity?: () => void;
  onSearch?: () => void;
  /** One control of the shown chat before search (a member's Rate). */
  action?: ReactNode;
  /** Search mode: its field and close. */
  search?: { field: ReactNode; onClose: () => void } | null;
  labels: { back: string; search: string; closeSearch: string; info: string; /** Spoken for the lone dot beside the title. */ working?: string };
}) {
  return (
    <header className={`pg-nav-header pg-nav-header--${state}${search ? ' pg-nav-header--search' : ''}`} data-testid="pg-nav-header">
      {search ? (
        <div className="pg-nav-header-row">
          <div className="pg-nav-header-field">{search.field}</div>
          <GlassButton icon="close" label={labels.closeSearch} onClick={search.onClose} />
        </div>
      ) : (
        <div className="pg-nav-header-row">
          {back ? (
            <button type="button" className="pg-nav-back" aria-label={labels.back} onClick={back.onBack} data-testid="pg-nav-back">
              <PgIcon name="back" stroke={2.2} />
              {back.count > 0 ? <b>{back.count}</b> : null}
            </button>
          ) : null}
          {heading ? (
            <h1 className="pg-nav-title" data-testid="pg-nav-title">
              <b>{heading.title}</b>
              {heading.sub ? <small>{heading.sub}</small> : null}
            </h1>
          ) : (
            <button type="button" className="pg-nav-id" aria-label={labels.info} onClick={onIdentity}>
              {avatar}
              <span className="pg-nav-id-tx">
                <b>{title}{!sub && state === 'working' ? <i className="pg-nav-id-dot" role="img" aria-label={labels.working} /> : null}</b>
                {sub ? <small><i aria-hidden="true" />{sub}</small> : null}
              </span>
            </button>
          )}
          {action}
          {onSearch ? <GlassButton icon="search" label={labels.search} onClick={onSearch} /> : null}
        </div>
      )}
    </header>
  );
}
