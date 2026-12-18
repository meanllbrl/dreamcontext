import type { ReactNode } from 'react';

/**
 * ATOMS of "Waiting for you" (onay-paneli, approved pop-up drawing popup-maket.html): a kind icon
 * in a neutral tile, and ONE list item of the dialog. Everything that waits on him (a person's
 * request, an app, an AI Team member, a routine) is the same item: the tile, the name in bold, one
 * meta line (what changed, when). No warning tint, no check mark.
 *
 * An item is an `option` of the dialog's list: the shared haptics engine gives a pick its
 * selection tick, so no screen wires its own.
 */
export type WaitingIcon = 'routine' | 'app' | 'member' | { initials: string };

export function WaitingItem({ icon, name, meta, selected, onPick, keys, testId, extra }: {
  icon: WaitingIcon;
  name: string;
  /** The meta line's parts, joined with a dot. */
  meta: readonly (string | null | undefined | false)[];
  selected: boolean;
  onPick: () => void;
  /** Every key this item answers to (a folded routine carries each copy's, D12). */
  keys?: readonly string[];
  testId?: string;
  /** Data attributes an item kind keeps for its own callers (e.g. `data-app-request`). */
  extra?: Record<string, string>;
}) {
  const parts = meta.filter((m): m is string => typeof m === 'string' && m.length > 0);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      className="super-wd-item"
      onClick={onPick}
      data-super-approval={keys?.length ? keys.join(' ') : undefined}
      data-testid={testId}
      {...extra}
    >
      <WaitingTile icon={icon} />
      <span className="super-wd-item-txt">
        <b className="super-wd-item-name">{name}</b>
        {parts.length > 0 && <span className="super-wd-item-meta">{parts.join(' · ')}</span>}
      </span>
      <svg className="super-wd-item-chev" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>
    </button>
  );
}

/** The kind's icon in its neutral tile; `size` grows it for the detail's head. */
export function WaitingTile({ icon, size = 'sm' }: { icon: WaitingIcon; size?: 'xs' | 'sm' | 'lg' }): ReactNode {
  return <span className={`super-wait-tile super-wait-tile--${size}`} aria-hidden="true"><WaitingGlyph icon={icon} /></span>;
}

function WaitingGlyph({ icon }: { icon: WaitingIcon }) {
  if (typeof icon === 'object') return <>{icon.initials}</>;
  const common = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 } as const;
  if (icon === 'routine') return <svg {...common}><circle cx="8" cy="8" r="6.25" /><path d="M8 4.5V8l2.5 1.5" /></svg>;
  if (icon === 'app') {
    return <svg {...common}><rect x="2" y="2" width="5" height="5" rx="1.2" /><rect x="9" y="2" width="5" height="5" rx="1.2" /><rect x="2" y="9" width="5" height="5" rx="1.2" /><rect x="9" y="9" width="5" height="5" rx="1.2" /></svg>;
  }
  return <svg {...common}><circle cx="8" cy="5.5" r="2.75" /><path d="M2.75 14c.6-2.6 2.7-4 5.25-4s4.65 1.4 5.25 4" /></svg>;
}

/** Two letters for a person's tile: "Alper Caymaz" → "AC". */
export function initialsOf(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? '?').slice(0, 2);
  return letters.toLocaleUpperCase();
}
