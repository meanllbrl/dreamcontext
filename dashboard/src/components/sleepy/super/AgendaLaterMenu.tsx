import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { FloatLayer } from './AgendaStatusMenu';
import { laterOptions, placeBelow } from './agendaGroups';

/**
 * Later's menu (task bekleyen-sonra, frame a2): "Bring it back" and the times it can come back, each
 * with its clock time, under the row's Later button. Arrow keys move, Escape and a press outside
 * close it. A time already past is not offered (D4).
 */
export function AgendaLaterMenu({ anchor, now, locale, onPick, onClose }: {
  anchor: HTMLElement;
  now: number;
  locale: string;
  onPick: (until: number) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const first = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const options = laterOptions(now);
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  const when = (id: string, until: number) => (id === 'week' ? `${weekday.format(until)} ${clock.format(until)}` : clock.format(until));
  const move = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };
  return (
    <FloatLayer
      anchorOf={() => (anchor.isConnected ? anchor : null)}
      place={(a, s) => placeBelow(a, s.width, s.height, { width: window.innerWidth, height: window.innerHeight })}
      onClose={onClose}
      className="agenda-menu agenda-later-menu"
      testId="today-later-menu"
      role="menu"
      label={t('super.today.laterMenu')}
    >
      <div className="agenda-later-list" onKeyDown={move}>
        <div className="agenda-later-h" aria-hidden>{t('super.today.laterMenu')}</div>
        {options.map((o, i) => (
          <button
            key={o.id}
            ref={i === 0 ? first : undefined}
            type="button"
            role="menuitem"
            className="agenda-menu-item agenda-later-item"
            data-testid={`today-later-${o.id}`}
            onClick={() => { onClose(); onPick(o.until); }}
          >
            <span>{t(`super.today.later${o.id === 'hour' ? 'Hour' : o.id === 'evening' ? 'Evening' : o.id === 'morning' ? 'Morning' : 'Week'}`)}</span>
            <span className="agenda-later-at">{when(o.id, o.until)}</span>
          </button>
        ))}
      </div>
    </FloatLayer>
  );
}
