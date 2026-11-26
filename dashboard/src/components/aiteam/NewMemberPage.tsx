import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useCreateAgentIdentity, useCreateGlobalAgent } from '../../hooks/useAgents';
import { phoneAllows } from '../../lib/phoneSurface';
import { useIsNewShell } from '../../lib/uxMode';
import { identityErrorKey } from '../agents/identityFields';
import { TEAM_STARTERS, type TeamStarter } from './NewTeammate';
import type { DraftFields, DraftTarget } from './teamDrafts';
import { agoWords } from './teamWindowModel';
import { useDraftFailed, useEdit, useSectionForm } from './member/windowEdit';

export const NEW_TARGET: DraftTarget = { slug: 'new', section: 'new' };

/** The new-member draft's first copy (Decision 13): blank, its Works in and board preset. */
/** The one gate for making a global member: the new shell's Works-in choice and the route allowed. */
export function useCanMakeGlobal(): boolean {
  const newShell = useIsNewShell();
  return newShell && phoneAllows('POST', '/api/launcher/global-agents');
}

export function newSeed(global: boolean, whiteboard?: string): DraftFields {
  return { title: '', role: '', prompt: '', scope: global ? 'global' : 'project', start: 'blank', whiteboard: whiteboard ?? '' };
}

/** Role is one line, stored as the first sentence of the description, as today. */
export function newPrompt(role: string, instructions: string): string {
  const r = role.trim();
  const i = instructions.trim();
  return r ? (i ? `${r}\n\n${i}` : r) : i;
}

/**
 * New member, the right column's "new" state (Decision 13, Jakob: Create a GPT): template
 * cards, Works in, Name, Role, Instructions; Cancel / Add member. Model, account and routines are
 * set afterwards on its page. The draft is the `'new'` entry of the draft store.
 */
export function NewMemberPage({ global, whiteboard, onCancel, onCreated, onClose }: {
  global: boolean;
  whiteboard?: string;
  onCancel(): void;
  onCreated(slug: string, message: string): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const edit = useEdit();
  const canChoose = useCanMakeGlobal();
  const seed = useMemo(() => newSeed(global && canChoose, whiteboard), [global, canChoose, whiteboard]);
  const { open, values, kept } = useSectionForm(NEW_TARGET, seed);
  const failed = useDraftFailed(edit.vault);
  const create = useCreateAgentIdentity();
  const createGlobal = useCreateGlobalAgent();
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const busy = create.isPending || createGlobal.isPending;

  // The window starts the draft for this view; a view drawn without one starts it here.
  useEffect(() => { if (!open && !edit.editing) edit.startEdit(NEW_TARGET, seed); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- once per open

  if (!open || !values) return <div className="tw-tr"><p className="tw-note tw-pad">{t('agents.page.loading')}</p></div>;
  const set = (patch: DraftFields) => { if (!edit.type(NEW_TARGET, { ...values, ...patch })) setLocked(true); };
  const scope = canChoose && values.scope === 'global' ? 'global' : 'project';
  const start = String(values.start ?? 'blank') as TeamStarter;
  const title = String(values.title ?? '');
  const instructions = String(values.prompt ?? '');
  const pickStarter = (s: TeamStarter) => {
    if (s === 'blank') set({ start: s });
    else set({ start: s, title: t(`agents.starter.${s}.title`), prompt: t(`agents.starter.${s}.prompt`) });
  };

  const add = async () => {
    setError(null);
    const draft = { title: title.trim(), prompt: newPrompt(String(values.role ?? ''), instructions), learning: true };
    try {
      const wb = String(values.whiteboard ?? '');
      const saved = scope === 'global'
        ? await createGlobal.mutateAsync(draft)
        : await create.mutateAsync({ ...draft, whiteboard: wb || null });
      edit.finish();
      onCreated(saved.slug, t('agents.identity.created').replace('{name}', saved.title));
    } catch (err) {
      const key = identityErrorKey(err);
      setError(key === 'agents.identity.truncated' ? t(key) : t(key).replace('{reason}', (err as Error).message));
    }
  };

  const disabled = busy || locked || !title.trim() || !instructions.trim();
  return (
    <div className="tw-tr" data-testid="tw-new-page">
      <header className="tw-thead">
        <span className="tw-face tw-face--new" aria-hidden="true">+</span>
        <div className="tw-id">
          <span className="tw-nm">{t('aiteam.newTeammate')}</span>
          <div className="tw-rl">{t('aiteam.window.newLede')}</div>
        </div>
        <span className="tw-sp" />
        <button type="button" className="tw-iconbtn" aria-label={t('common.close')} onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>
        </button>
      </header>
      <div className="tw-tbody">
        <div className="tw-col">
          {kept && (
            <p className="tw-kept" data-kept-line>
              {t('aiteam.window.keptLine').replace('{section}', t('aiteam.window.sectionName.new')).replace('{ago}', agoWords(kept.at, Date.now(), t))}
            </p>
          )}
          <section className="tw-sect">
            <div className="tw-sh"><h3 className="tw-h">{t('aiteam.new.startFrom')}</h3></div>
            <div className="tw-tpl" role="group" aria-label={t('aiteam.new.startFrom')}>
              {(['blank', ...TEAM_STARTERS] as const).map((s) => (
                <button key={s} type="button" className={`tw-card${start === s ? ' is-on' : ''}`} aria-pressed={start === s} disabled={locked} onClick={() => pickStarter(s)} data-starter={s}>
                  <b>{s === 'blank' ? t('aiteam.new.blank') : t(`aiteam.starter.${s}.title`)}</b>
                  <span>{s === 'blank' ? t('aiteam.new.blankSub') : t(`agents.starter.${s}.sub`)}</span>
                </button>
              ))}
            </div>
          </section>
          {canChoose && (
            <section className="tw-sect">
              <div className="tw-sh"><h3 className="tw-h">{t('aiteam.window.worksIn')}</h3></div>
              <div className="tw-scope" role="radiogroup" aria-label={t('aiteam.window.worksIn')}>
                {(['project', 'global'] as const).map((s) => (
                  <button key={s} type="button" role="radio" aria-checked={scope === s} className={`tw-card tw-card--radio${scope === s ? ' is-on' : ''}`} disabled={locked}
                    onClick={() => set({ scope: s })} data-new-scope={s === 'global' ? 'all' : 'project'}>
                    <span className="tw-radio" aria-hidden="true" />
                    <span><b>{t(s === 'global' ? 'aiteam.window.worksGlobal' : 'aiteam.window.worksProject')}</b>
                      <span>{t(s === 'global' ? 'aiteam.window.worksGlobalSub' : 'aiteam.window.worksProjectSub')}</span></span>
                  </button>
                ))}
              </div>
            </section>
          )}
          <section className="tw-sect tw-form">
            <label className="tw-lab" htmlFor="tw-new-name">{t('agents.identity.name')}</label>
            <input id="tw-new-name" className="tw-inp" value={title} disabled={locked} onChange={(e) => set({ title: e.target.value })} autoFocus />
            <label className="tw-lab" htmlFor="tw-new-role">{t('aiteam.window.role')}</label>
            <input id="tw-new-role" className="tw-inp" value={String(values.role ?? '')} disabled={locked} placeholder={t('aiteam.window.rolePlaceholder')} onChange={(e) => set({ role: e.target.value })} />
            <label className="tw-lab" htmlFor="tw-new-prompt">{t('aiteam.window.sectionName.instructions')}</label>
            <textarea id="tw-new-prompt" className="tw-inp tw-inp--area" rows={10} value={instructions} disabled={locked} onChange={(e) => set({ prompt: e.target.value })} />
            <p className="tw-note">{t('aiteam.window.newAfter')}</p>
            {locked && <p className="tw-error" role="alert">{t('aiteam.window.lockedLine')}</p>}
            {failed && <p className="tw-note" role="status" data-not-kept>{t('aiteam.window.notKept')}</p>}
            {error && <p className="tw-error" role="alert">{error}</p>}
          </section>
        </div>
      </div>
      <footer className="tw-tfoot">
        <span className="tw-sp" />
        <button type="button" className="tw-btn" onClick={onCancel} disabled={busy}>{t('agents.identity.cancel')}</button>
        <button type="button" className="tw-btn tw-btn--primary" onClick={() => { void add(); }} disabled={disabled} data-testid="tw-new-add">
          {busy ? t('agents.identity.saving') : t('aiteam.new.add')}
        </button>
      </footer>
    </div>
  );
}
