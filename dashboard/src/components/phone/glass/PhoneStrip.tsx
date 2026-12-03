import { useEffect, useRef } from 'react';

export interface StripItem { key: string; label: string; count?: number }

/**
 * The glass project strip (pwa-01 `filter-chip` in `app-header`): `All` first, then the chosen
 * projects. Selected = a neutral inner capsule (never a violet fill). A chip's count = chats waiting
 * on the owner there; zero draws nothing. The selected chip scrolls into view.
 */
export function PhoneStrip({ items, selected, onSelect, label }: {
  items: readonly StripItem[];
  selected: string;
  onSelect: (key: string) => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(selected)}"]`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [selected]);
  return (
    <div className="pg-strip" role="tablist" aria-label={label} ref={ref}>
      {items.map((it) => {
        const on = it.key === selected;
        return (
          <button
            key={it.key}
            type="button"
            role="tab"
            aria-selected={on}
            data-key={it.key}
            className={`pg-filter-chip${on ? ' pg-filter-chip--on' : ''}`}
            onClick={() => onSelect(it.key)}
          >
            <span className="pg-filter-chip-l">{it.label}</span>
            {it.count ? <span className="pg-filter-chip-n">{it.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
