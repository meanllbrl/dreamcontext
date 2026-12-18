import { useEffect, useRef, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';

/**
 * ONE ROW of "Waiting for you" (onay-paneli D7, approved drawing A): everything the band holds
 * (a person's request, an app, an AI Team member, a routine) is this atom. A kind icon in a
 * neutral tile, the name in bold, one meta line (kind · cadence or source · what changed), and
 * one Review button. No warning tint, no check mark. Review opens the body inline, under the row.
 *
 * `keys` are every key this row answers to (a folded routine carries each copy's, D12), written
 * space-separated so `showApprovalRow` finds any of them.
 */
export type WaitingIcon = 'routine' | 'app' | 'member' | { initials: string };

export function WaitingRow({ icon, name, meta, open, onToggle, keys, testId, reviewTestId, children, extra }: {
  icon: WaitingIcon;
  name: string;
  /** The meta line's parts, joined with a dot. */
  meta: readonly (string | null | undefined | false)[];
  open: boolean;
  onToggle: () => void;
  keys?: readonly string[];
  testId?: string;
  reviewTestId?: string;
  /** The review body: what changed, the text, the actions. */
  children?: ReactNode;
  /** Data attributes a row kind keeps for its own callers (e.g. `data-app-request`). */
  extra?: Record<string, string>;
}) {
  const { t } = useI18n();
  const rowRef = useRef<HTMLDivElement>(null);
  // An opened Review comes into view by scrolling the band's list only: the band's head (its
  // title and fold) never scrolls away, and nothing outside the band moves.
  useEffect(() => {
    if (!open) return undefined;
    const id = requestAnimationFrame(() => {
      const row = rowRef.current;
      const list = row?.closest<HTMLElement>('.super-wait-list');
      if (!row || !list) return;
      const top = row.offsetTop; // the list is the offset parent (position: relative)
      const bottom = top + row.offsetHeight;
      if (top < list.scrollTop || row.offsetHeight > list.clientHeight) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [open]);
  const parts = meta.filter((m): m is string => typeof m === 'string' && m.length > 0);
  return (
    <div
      ref={rowRef}
      className="super-wait-row"
      data-open={open ? 'true' : undefined}
      data-super-approval={keys?.length ? keys.join(' ') : undefined}
      data-testid={testId}
      {...extra}
    >
      <div className="super-wait-line">
        <span className="super-wait-tile" aria-hidden="true"><WaitingGlyph icon={icon} /></span>
        <span className="super-wait-txt">
          <b className="super-wait-name">{name}</b>
          {parts.length > 0 && (
            <span className="super-wait-meta">
              {parts.map((p, i) => (
                <span key={i}>{i > 0 && <span className="super-wait-dot" aria-hidden="true">·</span>}{p}</span>
              ))}
            </span>
          )}
        </span>
        <button type="button" className="agent-btn super-wait-review" aria-expanded={open} onClick={onToggle} data-testid={reviewTestId}>
          {t(open ? 'aiteam.approval.hide' : 'aiteam.approval.review')}
        </button>
      </div>
      {open && children && <div className="super-wait-body" data-approval-review>{children}</div>}
    </div>
  );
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
