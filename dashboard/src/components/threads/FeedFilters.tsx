import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { filterOptions, type FeedFilterState, type FeedPost } from './threadsModel';

/** One filter menu (From ▾, Project ▾): a button and a small list, closed on outside press or Esc. */
function MenuButton({ label, value, options, onPick, testId }: {
  label: string;
  value: string | null;
  options: { id: string; label: string }[];
  onPick(id: string | null): void;
  testId: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key, true); };
  }, [open]);
  const picked = options.find((o) => o.id === value);
  return (
    <div className="th-fmenu" ref={ref}>
      <button type="button" className={`th-fbtn${value ? ' is-on' : ''}`} aria-haspopup="listbox" aria-expanded={open}
        onClick={() => setOpen((o) => !o)} data-testid={testId}>
        {picked ? picked.label : label}
        <span className="th-car" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="th-popover th-fmenu-list" role="listbox" aria-label={label}>
          <button type="button" role="option" aria-selected={value === null} className={`th-mi${value === null ? ' is-on' : ''}`}
            onClick={() => { onPick(null); setOpen(false); }}>
            {t('threads.filters.anyone')}
          </button>
          {options.map((o) => (
            <button key={o.id} type="button" role="option" aria-selected={value === o.id} className={`th-mi${value === o.id ? ' is-on' : ''}`}
              onClick={() => { onPick(o.id); setOpen(false); }}>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The feed's filters (format decision, 5 Dec): an "Unreads only" toggle and the buttons
 * Priority, From ▾ and Project ▾ (drawing 2). In a channel only the toggle shows beside Search,
 * as drawing 3 has it; every filter is the server's (C2 filters), never a client re-count.
 */
export function FeedFilters({ value, onChange, posts, compact = false }: {
  value: FeedFilterState;
  onChange(next: FeedFilterState): void;
  posts: readonly FeedPost[];
  /** A channel's header: only the toggle. */
  compact?: boolean;
}) {
  const { t } = useI18n();
  const opts = filterOptions(posts);
  return (
    <div className="th-filters" data-testid="threads-filters">
      <button type="button" className="th-fbtn th-fbtn--tog" role="switch" aria-checked={value.unreadOnly}
        onClick={() => onChange({ ...value, unreadOnly: !value.unreadOnly })} data-testid="threads-filter-unread">
        <span className={`th-tog${value.unreadOnly ? ' is-on' : ''}`} aria-hidden="true" />
        {t('threads.filters.unread')}
      </button>
      {!compact && (
        <>
          <button type="button" className={`th-fbtn${value.priorityOnly ? ' is-on' : ''}`} aria-pressed={value.priorityOnly}
            onClick={() => onChange({ ...value, priorityOnly: !value.priorityOnly })} data-testid="threads-filter-priority">
            {t('threads.filters.priority')}
          </button>
          <MenuButton label={t('threads.filters.from')} value={value.from} options={opts.from}
            onPick={(from) => onChange({ ...value, from })} testId="threads-filter-from" />
          <MenuButton label={t('threads.filters.project')} value={value.project} options={opts.project}
            onPick={(project) => onChange({ ...value, project })} testId="threads-filter-project" />
        </>
      )}
    </div>
  );
}
