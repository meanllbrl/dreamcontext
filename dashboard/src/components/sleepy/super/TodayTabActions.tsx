import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { tr } from '../../../lib/assignToAgent';
import { localDay, shiftDay } from './agendaGroups';
import { TabMenu, type TabMenuItem } from './PresentTabParts';

/**
 * The Today tab's own actions (task super-sag-panel, owner 27 Nov: "şunları komple sil"): the
 * column's head row and its Agenda header row are gone, so search, another day and Add to agenda
 * sit at the right of the panel's tab row while Today is the selected tab (C12, D4). The state
 * they drive lives in SuperSurface and reaches the column as SuperAgenda's controlled `ctl`.
 */

/** What the Today tab's row and the column share (C12): owned by SuperSurface. */
export interface TodayCtl {
  /** The day shown, null = today (so a window left open overnight follows the new day). */
  picked: string | null;
  searchOpen: boolean;
  query: string;
  /** The add line at the top of the list is open. */
  adding: boolean;
  onPick: (day: string | null) => void;
  onSearch: (open: boolean) => void;
  onQuery: (q: string) => void;
  onAdding: (open: boolean) => void;
}

/** A day as the agenda names it ("Wed, Nov 25"), the same format SuperAgenda's own uses. */
export function agendaDayName(locale: string, day: string): string {
  const [y, m, dd] = day.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(y, m - 1, dd, 12));
}

/** The Today tab's label (D1): "Today", or the day shown while he looks at another one. */
export function todayTabLabel(todayWord: string, picked: string | null, today: string, name: (day: string) => string): string {
  return picked && picked !== today ? name(picked) : todayWord;
}

/** How many days the day menu lists (Today and Yesterday included). */
export const DAY_MENU_MAX = 14;

/**
 * The day menu's days, newest first: Today, Yesterday, then the earlier days that have an
 * agenda, never a future day, at most DAY_MENU_MAX. Pure.
 */
export function dayMenuDays(today: string, withAgenda: readonly string[]): string[] {
  const yesterday = shiftDay(today, -1);
  const earlier = [...new Set(withAgenda)].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < yesterday).sort().reverse();
  return [today, yesterday, ...earlier].slice(0, DAY_MENU_MAX);
}

const Glass = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
    <circle cx="7" cy="7" r="4.5" /><path d="m10.6 10.6 3 3" />
  </svg>
);
const Calendar = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="2.5" y="3.5" width="11" height="10" rx="2" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" />
  </svg>
);
const Plus = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden><path d="M8 3v10M3 8h10" /></svg>
);

export function TodayTabActions({ ctl, canAdd, loadDays, fmtDay, now = Date.now }: {
  ctl: TodayCtl;
  /** His own lines can be added here (an owner key, not read-only). */
  canAdd: boolean;
  /** The days that have an agenda file. Absent: no day menu (the phone). */
  loadDays?: () => Promise<string[]>;
  fmtDay: (day: string) => string;
  now?: () => number;
}) {
  const { t } = useI18n();
  const today = localDay(now());
  const onAnother = ctl.picked !== null && ctl.picked !== today;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const plusRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLButtonElement | null>(null);
  const dayRef = useRef<HTMLButtonElement | null>(null);

  // Focus comes back to the row's + when the add line closes (Esc or an add), and to the
  // magnifier when the search closes.
  const was = useRef({ adding: ctl.adding, searchOpen: ctl.searchOpen });
  useLayoutEffect(() => {
    if (was.current.adding && !ctl.adding) plusRef.current?.focus();
    if (was.current.searchOpen && !ctl.searchOpen) searchRef.current?.focus();
    was.current = { adding: ctl.adding, searchOpen: ctl.searchOpen };
  }, [ctl.adding, ctl.searchOpen]);

  useEffect(() => {
    if (!menu || !loadDays) return undefined;
    let live = true;
    loadDays().then((d) => { if (live) setDays(d); }).catch(() => { /* Today and Yesterday still list */ });
    return () => { live = false; };
  }, [menu, loadDays]);

  const openMenu = () => {
    const b = dayRef.current?.getBoundingClientRect();
    setMenu(b ? { x: b.right - 240, y: b.bottom + 4 } : { x: 0, y: 0 });
  };
  const list = dayMenuDays(today, days);
  const items: TabMenuItem[] = [
    ...(onAnother ? [{ key: 'back', label: tr(t, 'super.today.backToToday', 'Back to today'), go: () => ctl.onPick(null) }] : []),
    ...list.map((d, i): TabMenuItem => ({
      key: `day-${d}`,
      label: i === 0 ? tr(t, 'super.today.title', 'Today') : i === 1 ? tr(t, 'super.today.yesterday', 'Yesterday') : fmtDay(d),
      keys: i < 2 ? fmtDay(d) : undefined,
      sep: (onAnother && i === 0) || i === 2,
      go: () => ctl.onPick(d === today ? null : d),
    })),
  ];

  if (ctl.searchOpen) {
    const close = () => { ctl.onQuery(''); ctl.onSearch(false); };
    return (
      <span className="today-acts today-acts--find" role="group" aria-label={tr(t, 'super.agenda.label', 'Agenda')}>
        <span className="today-acts-field">
          <Glass />
          <input
            className="today-acts-input"
            data-testid="super-agenda-search-input"
            type="search"
            value={ctl.query}
            autoFocus
            maxLength={120}
            placeholder={t('super.agenda.search.placeholder')}
            aria-label={t('super.agenda.search.open')}
            onChange={(e) => { ctl.onQuery(e.target.value); if (!e.target.value) ctl.onSearch(false); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}
          />
          <button type="button" className="today-acts-clear" data-testid="super-agenda-search-close" aria-label={t('super.agenda.search.close')} title={t('super.agenda.search.close')} onClick={close}>
            <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden><path d="m4 4 8 8M12 4l-8 8" /></svg>
          </button>
        </span>
      </span>
    );
  }

  const searchLabel = t('super.agenda.search.open');
  const dayLabel = tr(t, 'super.today.otherDay', 'Another day');
  const addLabel = tr(t, 'super.today.add', 'Add to agenda');
  return (
    <span className="today-acts" role="group" aria-label={tr(t, 'super.agenda.label', 'Agenda')}>
      <button ref={searchRef} type="button" className="super-page-tabs-btn" data-testid="super-today-search" aria-label={searchLabel} title={searchLabel} onClick={() => ctl.onSearch(true)}>
        <Glass />
      </button>
      {loadDays && (
        <button ref={dayRef} type="button" className="super-page-tabs-btn" data-testid="super-today-day" aria-label={dayLabel} title={dayLabel}
          aria-haspopup="menu" aria-expanded={!!menu} data-on={menu || onAnother ? 'true' : undefined} onClick={() => (menu ? setMenu(null) : openMenu())}>
          <Calendar />
        </button>
      )}
      {canAdd && !onAnother && (
        <button ref={plusRef} type="button" className="super-page-tabs-btn" data-testid="super-agenda-plus" aria-label={addLabel} title={addLabel}
          aria-expanded={ctl.adding} data-on={ctl.adding ? 'true' : undefined} onClick={() => ctl.onAdding(!ctl.adding)}>
          <Plus />
        </button>
      )}
      {menu && <TabMenu at={menu} items={items} onClose={() => setMenu(null)} testId="super-today-day-menu" />}
    </span>
  );
}
