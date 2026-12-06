import { useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { channelDisplay, columnCounts, threadsCountLabel, threadsRowState, type ChannelSel, type UnreadSummary } from './threadsModel';

/** The All row's icon (drawing 2: stacked layers). */
export function AllGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <path d="M8 2 1.8 5.2 8 8.4l6.2-3.2z" />
      <path d="M1.8 8 8 11.2 14.2 8" />
      <path d="M1.8 10.8 8 14l6.2-3.2" />
    </svg>
  );
}

function ArchiveGlyph() {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <rect x="2" y="3" width="12" height="3" rx="1" />
      <path d="M3 6v7h10V6M6.5 8.5h3" />
    </svg>
  );
}

/**
 * The Threads window's left column, as Slack's sidebar (Decision 3, drawing 2): All with its
 * count, a folding "Channels" list with each channel's own unread count, "Add channel", and
 * "Archived" at the bottom. Nothing is seeded: with no channel the column says how to open one.
 * When the counts could not load, it says so with Retry, never "no channels".
 */
export function ChannelList({ summary, failed = false, onRetry, sel, onSelect, onAdd, showArchived, onToggleArchived }: {
  summary: UnreadSummary | undefined;
  /** `GET /threads/unread` failed and nothing is cached. */
  failed?: boolean;
  onRetry?(): void;
  sel: ChannelSel;
  onSelect(sel: ChannelSel): void;
  onAdd(): void;
  showArchived: boolean;
  onToggleArchived(): void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const counts = columnCounts(summary);
  const channels = summary?.channels ?? [];
  const active = channels.filter((c) => !c.archived);
  const archived = channels.filter((c) => c.archived);
  return (
    <nav className="th-chan" aria-label={t('threads.column.label')} data-testid="threads-channels">
      <button type="button" className={`th-ch th-ch--all${sel === 'all' ? ' is-sel' : ''}${counts.all > 0 ? ' is-unread' : ''}`}
        aria-current={sel === 'all' ? 'page' : undefined} onClick={() => onSelect('all')} data-testid="threads-channel-all"
        aria-label={threadsCountLabel(t('threads.all'), threadsRowState(summary ?? null), t)}>
        <span className="th-ch-h"><AllGlyph /></span>
        <span className="th-ch-t">{t('threads.all')}</span>
        {counts.all > 0 && <span className={`th-badge${summary?.priority ? ' is-hot' : ''}`} data-testid="threads-all-count">{counts.all}</span>}
      </button>

      <button type="button" className="th-chsec" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="threads-channels-toggle">
        <span className="th-car" aria-hidden="true">{open ? '▾' : '▸'}</span>
        {t('threads.channels')}
      </button>
      {open && (
        <div className="th-chlist">
          {active.length > 0 && (
            <ul className="th-chul">
              {active.map((c) => (
                <li key={c.id}>
                  <button type="button"
                    className={`th-ch${sel === c.id ? ' is-sel' : ''}${c.unread > 0 ? ' is-unread' : ''}`}
                    aria-current={sel === c.id ? 'page' : undefined} onClick={() => onSelect(c.id)}
                    title={c.purpose || undefined} data-testid={`threads-channel-${c.id}`}>
                    <span className="th-ch-h" aria-hidden="true">#</span>
                    <span className="th-ch-t">{channelDisplay(c.name)}</span>
                    {c.unread > 0 && <span className="th-badge" data-testid={`threads-channel-count-${c.id}`}>{c.unread}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {failed && (
            <p className="th-chempty th-chempty--error" role="alert" data-testid="threads-channels-failed">
              {t('threads.column.failed')}
              {onRetry && <>{' · '}<button type="button" className="th-link" onClick={onRetry} data-testid="threads-channels-retry">{t('threads.retry')}</button></>}
            </p>
          )}
          {!failed && summary && active.length === 0 && <p className="th-chempty" data-testid="threads-channels-empty">{t('threads.column.empty')}</p>}
          <button type="button" className="th-ch th-ch--add" onClick={onAdd} data-testid="threads-add-channel">
            <span className="th-plus" aria-hidden="true">+</span>
            <span className="th-ch-t">{t('threads.addChannel')}</span>
          </button>
        </div>
      )}

      <div className="th-chan-bottom">
        {showArchived && archived.length > 0 && (
          <ul className="th-chlist th-chlist--archived th-chul" data-testid="threads-archived-list">
            {archived.map((c) => (
              <li key={c.id}>
                <button type="button" className={`th-ch is-archived${sel === c.id ? ' is-sel' : ''}`}
                  aria-current={sel === c.id ? 'page' : undefined} onClick={() => onSelect(c.id)} data-testid={`threads-channel-${c.id}`}>
                  <span className="th-ch-h" aria-hidden="true">#</span>
                  <span className="th-ch-t">{channelDisplay(c.name)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="th-ch th-ch--archived" aria-expanded={showArchived} onClick={onToggleArchived} data-testid="threads-archived">
          <span className="th-ch-h"><ArchiveGlyph /></span>
          <span className="th-ch-t">{t('threads.archived')}</span>
          {counts.archived > 0 && <span className="th-count" data-testid="threads-archived-count">{counts.archived}</span>}
        </button>
      </div>
    </nav>
  );
}
