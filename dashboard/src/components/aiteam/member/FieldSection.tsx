import { useEffect, useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { useUpdateAgentIdentity } from '../../../hooks/useAgents';
import { clearDraft, type DraftFields, type DraftTarget } from '../teamDrafts';
import { agoWords, changedSince, foldText, sectionFields, sectionWord, SECTION_FIELDS } from '../teamWindowModel';
import { identityErrorKey, identityPatch, soulErrorOf, type IdentityForm } from '../../agents/identityFields';
import { useDraftFailed, useEdit, useSectionForm } from './windowEdit';

export type FieldSectionName = keyof typeof SECTION_FIELDS;

/** What an editor that draws its own buttons gets (`ownButtons`). */
export interface EditorControls { save(): void; cancel(): void; saving: boolean; canSave: boolean }

/**
 * ONE section of a member page that edits identity fields in place (Decision 5): Edit only after
 * the page's fresh read landed, one section at a time, Save patches only this section's fields
 * against the copy it started from, and a text changed meanwhile is never overwritten without
 * his choice ("Changed since you opened it").
 */
export function FieldSection({
  slug, section, title, lede, form, readOnly, blocked, refetch, view, editor, onToast, testid, headless = false, ownButtons = false,
}: {
  slug: string;
  section: FieldSectionName;
  title: string;
  lede?: string;
  /** The page's fresh read as a whole form; null until it lands (no Edit before it). */
  form: IdentityForm | null;
  readOnly: boolean;
  /** Why Save cannot run now (the member was removed or became read-only): the text stays copyable. */
  blocked?: string | null;
  /** Re-read the member fresh at Save: the changed-since check. */
  refetch(): Promise<IdentityForm | null>;
  view: ReactNode;
  editor(values: DraftFields, set: (patch: DraftFields) => void, locked: boolean, ctl: EditorControls): ReactNode;
  onToast(msg: string): void;
  testid: string;
  /** Draw no section head (the member head's inline name). */
  headless?: boolean;
  /** The editor draws its own Cancel and Save (the markdown editor's foot) from `ctl`. */
  ownButtons?: boolean;
}) {
  const { t } = useI18n();
  const edit = useEdit();
  const target: DraftTarget = { slug, section };
  const seed = form ? sectionFields(section, form as unknown as Record<string, unknown>) : null;
  const { open, values, original, kept } = useSectionForm(target, seed);
  const failed = useDraftFailed(edit.vault);
  const update = useUpdateAgentIdentity();
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [conflict, setConflict] = useState<IdentityForm | null>(null);
  const [saving, setSaving] = useState(false);

  // An open request started this form before the read: the read's copy becomes its original.
  useEffect(() => {
    if (open && edit.editing && !edit.editing.original && seed) edit.setOriginal(target, seed);
  }, [open, seed ? JSON.stringify(seed) : '']); // eslint-disable-line react-hooks/exhaustive-deps -- by value
  useEffect(() => { if (!open) { setError(null); setConflict(null); setLocked(false); } }, [open]);

  const set = (patch: DraftFields) => {
    if (!values) return;
    if (!edit.type(target, { ...values, ...patch })) setLocked(true);
  };

  const write = async (base: IdentityForm) => {
    if (!values) return;
    const after = { ...base, ...values } as IdentityForm;
    const patch = identityPatch(base, after);
    if (Object.keys(patch).length === 0) { edit.finish(); return; }
    setSaving(true);
    try {
      await update.mutateAsync({ slug, patch });
      // The clear runs from this await, never a per-call callback that dies with the window.
      edit.finish();
      onToast(t('agents.identity.saved').replace('{name}', after.title || base.title));
    } catch (err) {
      const key = identityErrorKey(err);
      setError(key === 'agents.identity.truncated' ? t(key) : t(key).replace('{reason}', (err as Error).message));
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (!values || !original || saving) return;
    setError(null);
    const fresh = await refetch();
    if (!fresh) { setError(t('agents.page.loadFailed')); return; }
    const freshFields = sectionFields(section, fresh as unknown as Record<string, unknown>);
    if (changedSince(original, freshFields)) { setConflict(fresh); return; }
    await write({ ...fresh, ...original } as IdentityForm);
  };

  const problem = values ? fieldProblem(section, values) : null;
  const editable = !readOnly;
  const canSave = !(saving || update.isPending || readOnly || !!blocked || !!problem || locked || !original);
  const ctl: EditorControls = { save: () => { if (canSave) void save(); }, cancel: () => edit.finish(), saving, canSave };

  return (
    <section className={`tw-sect${open ? ' tw-sect--edit' : ''}`} data-section={section} data-testid={testid} aria-label={title}>
      {!headless && (
        <div className="tw-sh">
          <h3 className="tw-h">{title}</h3>
          {editable && !open && (
            <button type="button" className="tw-a" disabled={!form} onClick={() => edit.startEdit(target, seed)} data-edit={section}
              title={form ? undefined : t('agents.page.loading')}>
              {t('aiteam.window.edit')}
            </button>
          )}
        </div>
      )}
      {lede && !open && <p className="tw-lede">{lede}</p>}
      {!open && view}
      {open && values && (
        <div className="tw-form">
          {kept && (
            <p className="tw-kept" data-kept-line>
              {t('aiteam.window.keptLine').replace('{section}', sectionWord(target, t)).replace('{ago}', agoWords(kept.at, Date.now(), t))}
              {' · '}
              <button type="button" className="tw-textbtn" onClick={() => { clearDraft(edit.vault); edit.finish(); }} data-discard>{t('aiteam.window.discard')}</button>
            </p>
          )}
          {editor(values, set, locked || saving, ctl)}
          {locked && <p className="tw-error" role="alert">{t('aiteam.window.lockedLine')}</p>}
          {failed && <p className="tw-note" role="status" data-not-kept>{t('aiteam.window.notKept')}</p>}
          {blocked && <p className="tw-error" role="alert" data-save-blocked>{blocked}</p>}
          {problem && <p className="tw-error" role="alert">{t(problem)}</p>}
          {conflict && (
            <div className="tw-conflict" role="alert" data-conflict>
              <span>{t('aiteam.window.changedSince')}</span>
              <button type="button" className="tw-btn" onClick={() => { const base = conflict; setConflict(null); void write(base); }} data-keep-mine>{t('aiteam.window.keepMine')}</button>
              <button type="button" className="tw-btn" onClick={() => { setConflict(null); edit.finish(); }} data-take-theirs>{t('aiteam.window.takeTheirs')}</button>
            </div>
          )}
          {error && <p className="tw-error" role="alert">{error}</p>}
          {!ownButtons && <div className="tw-btns">
            <span className="tw-sp" />
            <button type="button" className="tw-btn" onClick={() => edit.finish()} disabled={saving}>{t('agents.identity.cancel')}</button>
            <button type="button" className="tw-btn tw-btn--primary" onClick={() => { void save(); }}
              disabled={saving || update.isPending || readOnly || !!blocked || !!problem || locked || !original} data-save={section}>
              {saving ? t('agents.identity.saving') : t('agents.identity.save')}
            </button>
          </div>}
        </div>
      )}
      {open && !values && <p className="tw-note">{t('agents.page.loading')}</p>}
    </section>
  );
}

/**
 * A long text read in place (Decision 3): its first `FOLD_LINES` source lines, then "Show all · N
 * lines"; open, "Show less". `render` draws the markdown (the profile's TextBlocks).
 */
export function FoldedText({ text, render }: { text: string; render(text: string): ReactNode }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const fold = foldText(text);
  return (
    <div className="tw-fold" data-testid="tw-fold" data-folded={fold.folded && !all ? 'true' : 'false'} data-lines={fold.lines}>
      {render(fold.folded && !all ? fold.shown : text)}
      {fold.folded && (
        <button type="button" className="tw-textbtn tw-fold-btn" data-testid="tw-fold-toggle" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? t('aiteam.window.showLess') : t('aiteam.window.showAll').replace('{n}', String(fold.lines))}
        </button>
      )}
    </div>
  );
}

/** The first thing stopping this section's Save, as an i18n key. */
export function fieldProblem(section: FieldSectionName, values: DraftFields): string | null {
  if (section === 'head' && !String(values.title ?? '').trim()) return 'agents.identity.nameRequired';
  if (section === 'instructions' && !String(values.prompt ?? '').trim()) return 'agents.identity.promptRequired';
  if (section === 'soul') return soulErrorOf(String(values.soul ?? ''));
  return null;
}
