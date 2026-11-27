import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../../context/I18nContext';
import { useApi } from '../../../context/VaultContext';
import { setMemberEnabled } from '../teamModel';
import { trapTab } from '../focusTrap';
import { deleteLines, type DeletePlan, type DeleteLines } from '../teamWindowModel';
import '../ManageMembersModal.css';

/**
 * "Delete X?" (Decision 8, GitHub danger zone): Goes / Stays / Instead lines from the server's
 * dry-run plan, "Turn off instead", Cancel and a red Delete. A plan with blockers draws the
 * blocker as its only line, with its way out, and no Delete.
 */
export function DeleteDialog({ slug, floating, onClose, onDeleted, onToast }: {
  slug: string;
  /** Fixed over the whole app window (the member's stage, inside its WindowLayer portal), not inside the Team window. */
  floating?: boolean;
  onClose(): void;
  /** The delete landed: the window selects the next member. */
  onDeleted(plan: DeletePlan): void;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const api = useApi();
  const qc = useQueryClient();
  const [plan, setPlan] = useState<DeletePlan | null>(null);
  const [lines, setLines] = useState<DeleteLines | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    api.post<{ plan: DeletePlan }>(`/agents/${encodeURIComponent(slug)}/delete`, { withRoutines: true, dryRun: true }).then(
      (r) => { if (live) { setPlan(r.plan); setLines(deleteLines(r.plan, t)); } },
      (err: unknown) => { if (live) setError((err as Error).message); },
    );
    return () => { live = false; };
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps -- one plan per open

  useEffect(() => { boxRef.current?.querySelector<HTMLElement>('button')?.focus(); }, [lines, error]);

  // The dialog owns the keyboard while it stands: Tab stays inside it (the window under it is not
  // reachable), and Esc closes the dialog, never the window under it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') { trapTab(e, boxRef.current); return; }
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const remove = async () => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/agents/${encodeURIComponent(slug)}/delete`, { withRoutines: true });
    } catch (err) { setBusy(false); setError((err as Error).message); return; }
    void qc.invalidateQueries({ queryKey: ['agents'] });
    void qc.invalidateQueries({ queryKey: ['automations'] });
    onToast(t('superStage.member.cards.deleted').replace('{name}', plan.title));
    onDeleted(plan);
  };

  const turnOff = async () => {
    setBusy(true);
    setError(null);
    try {
      await setMemberEnabled(api, slug, false);
    } catch (err) { setBusy(false); setError((err as Error).message); return; }
    void qc.invalidateQueries({ queryKey: ['agents'] });
    onToast(t('aiteam.window.delete.turnedOff').replace('{name}', plan?.title ?? slug));
    onClose();
  };

  return (
    <div className={`tw-scrim2${floating ? ' tw-scrim2--float' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={boxRef} tabIndex={-1} className="tw-dlg" role="alertdialog" aria-modal="true" aria-label={lines?.title ?? t('aiteam.window.delete.button')} data-testid="tw-delete-dialog">
        <h2 className="tw-dlg-ti">{lines?.title ?? t('agents.page.loading')}</h2>
        {lines?.blocker && <p className="tw-dlg-line" data-delete-blocker>{lines.blocker}</p>}
        {lines && !lines.blocker && (
          <ul className="tw-dlg-list">
            {lines.goes.map((g) => <li key={g} data-goes><span className="tw-dlg-k">{t('aiteam.window.delete.goes')}</span><span>{g}</span></li>)}
            {lines.stays.map((s) => <li key={s} data-stays><span className="tw-dlg-k">{t('aiteam.window.delete.staysLabel')}</span><span>{s}</span></li>)}
            <li data-instead><span className="tw-dlg-k">{t('aiteam.window.delete.insteadLabel')}</span><span>{lines.instead}</span></li>
          </ul>
        )}
        {error && <p className="tw-error" role="alert">{error}</p>}
        <div className="tw-btns">
          {lines && !lines.blocker && (
            <button type="button" className="tw-btn" disabled={busy} onClick={() => { void turnOff(); }} data-turn-off>{t('aiteam.window.delete.turnOff')}</button>
          )}
          <span className="tw-sp" />
          <button type="button" className="tw-btn" onClick={onClose} disabled={busy}>{t('agents.identity.cancel')}</button>
          {lines && !lines.blocker && (
            <button type="button" className="tw-btn tw-btn--danger" disabled={busy} onClick={() => { void remove(); }} data-delete-confirm>{lines.confirm}</button>
          )}
        </div>
      </div>
    </div>
  );
}
