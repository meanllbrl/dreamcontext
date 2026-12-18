import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import { useVault } from '../../../context/VaultContext';
import { focusablesIn, trapTab } from '../../aiteam/focusTrap';

/** Under this width the dialog is a sheet from the bottom, one step at a time (popup-maket C). */
export const WAITING_SHEET_QUERY = '(max-width: 640px)';

export interface WaitingGroup {
  id: string;
  label: string;
  /** The group's items, already drawn (`WaitingItem`). */
  items: ReactNode;
}

/**
 * ORGANISM — the "Waiting for you" dialog (onay-paneli, approved drawing popup-maket.html B/C).
 * Wide: centred over the window, the grouped list on the left, the chosen item's plain Review on
 * the right. Narrow (the phone): a sheet from the bottom that shows the list, then the chosen
 * item with "‹ All n" back to the list.
 *
 * It decides nothing itself: the detail it is given carries Decline and Approve. Closing it (Esc,
 * X, a click outside) never decides. Esc: the scrim is in `PRESENT_KEY_OWNERS`, so the Super's own
 * Esc handlers stand back while it is open; only the topmost modal answers keys, so an app card's
 * pop-up opened over it keeps its own.
 */
export function WaitingDialog({ count, groups, detail, step, onBack, onClose }: {
  count: number;
  groups: readonly WaitingGroup[];
  /** The chosen item's Review; null while nothing is chosen. */
  detail: ReactNode;
  /** Narrow only: which of the two is on screen. */
  step: 'list' | 'detail';
  onBack: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { isActive } = useVault();
  const ref = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!isActive) return undefined;
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Focus starts on the frame, never on Approve: an Enter meant for the composer decides nothing.
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      const root = ref.current;
      if (!root) return;
      const modals = document.querySelectorAll('[aria-modal="true"]');
      if (modals.length > 0 && modals[modals.length - 1] !== root) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeRef.current(); return; }
      if (e.key !== 'Tab') return;
      if (document.activeElement === root) {
        const items = focusablesIn(root);
        if (items.length) { e.preventDefault(); (e.shiftKey ? items[items.length - 1] : items[0]).focus(); }
        return;
      }
      trapTab(e, root);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (back && back.isConnected) back.focus();
    };
  }, [isActive]);

  if (!isActive) return null;
  return createPortal(
    <div className="super-wd-scrim" data-testid="super-waiting-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={ref}
        className="super-wd"
        role="dialog"
        aria-modal="true"
        aria-labelledby="super-wd-title"
        tabIndex={-1}
        data-step={step}
        data-testid="super-waiting-dialog"
      >
        <span className="super-wd-grab" aria-hidden="true" />
        <header className="super-wd-head">
          {step === 'detail' && (
            <button type="button" className="super-wd-back" onClick={onBack} data-testid="super-waiting-back">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M10 4L6 8l4 4" /></svg>
              {t('super.waiting.all').replace('{n}', String(count))}
            </button>
          )}
          <h2 className="super-wd-title" id="super-wd-title">{t('super.approvals.title')}</h2>
          <span className="super-approvals-n">{count}</span>
          <button type="button" className="super-wd-x" aria-label={t('super.waiting.close')} onClick={onClose} data-testid="super-waiting-close">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>
        <div className="super-wd-body">
          <div className="super-wd-list" role="listbox" aria-label={t('super.approvals.title')}>
            {groups.map((g) => (
              <div key={g.id} className="super-wd-group" role="group" aria-label={g.label}>
                <p className="super-wd-group-label" aria-hidden="true">{g.label}</p>
                {g.items}
              </div>
            ))}
          </div>
          <div className="super-wd-det" data-testid="super-waiting-detail">{detail}</div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Whether the window is narrow enough for the sheet, followed live. */
export function useWaitingSheet(): boolean {
  const media = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(WAITING_SHEET_QUERY) : null);
  const [narrow, setNarrow] = useState(() => media()?.matches ?? false);
  useEffect(() => {
    const query = media();
    if (!query) return undefined;
    const on = () => setNarrow(query.matches);
    on();
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
  }, []);
  return narrow;
}
