import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import {
  useAgent,
  useCreateAgentIdentity,
  useCreateGlobalAgent,
  useUpdateAgentIdentity,
  useUploadAgentIdentityPhoto,
  type AgentSummary,
} from '../../hooks/useAgents';
import {
  AutonomyField,
  BoardFields,
  EMPTY_IDENTITY_FORM,
  ModelFields,
  SoulField,
  createForm,
  formFromAgent,
  identityErrorKey,
  identityFormError,
  identityPatch,
  type IdentityForm,
} from './identityFields';
import { AgentAvatar } from './AgentAvatar';
import { AgentPermissionsSection } from './AgentPermissionsSection';
import { tx } from './AgentRosterCard';
import './AgentIdentityDialog.css';

// The form rules live in identityFields (plan ai-team-alt-ekranlar C6: one implementation each);
// the dialog's old importers keep reaching them here.
export {
  EMPTY_IDENTITY_FORM,
  applySoulTemplate,
  createForm,
  formFromAgent,
  identityErrorKey,
  identityFormError,
  identityPatch,
  type IdentityForm,
} from './identityFields';

/**
 * Create an agent, or edit one's identity: name, photo, its job (the prompt), its soul (how it
 * works), model, effort, home board, learning. Call settings are never edited here (they are shown read-only on the
 * profile). An edit reads the agent FRESH before it allows a save, so the prompt it writes back
 * is the whole prompt, never a preview.
 */
export function AgentIdentityDialog({
  slug, whiteboard, onClose, onSaved, inline = false, initial, onDraftTitle, note, submitLabel, scope, focusField,
}: {
  /** The agent to edit, or null to create one. */
  slug: string | null;
  /** Create only: the home board to start with (a board's "New agent"). Still changeable. */
  whiteboard?: string;
  onClose: () => void;
  /** After a save (and the photo, when one was picked). `message` is the toast to show. */
  onSaved: (slug: string, message: string) => void;
  /** Drawn in the page (AI Team's new teammate) rather than as a modal over it. */
  inline?: boolean;
  /** Create only: a starter's name and job, filled in. */
  initial?: Partial<Pick<IdentityForm, 'title' | 'prompt'>>;
  /** Create only: the name as it is typed, for the draft row in the team list. */
  onDraftTitle?: (title: string) => void;
  /** Replaces the call-settings note (AI Team: where a schedule comes from). */
  note?: string;
  /** Replaces the create button's words (AI Team: "Add to team"). */
  submitLabel?: string;
  /** Create only: `global` makes this machine's global agent from the launcher (D1), with no
   *  project behind the form, so no home board and no photo yet (one is set from any project). */
  scope?: 'global';
  /** Edit only: the field to land on once the agent has loaded (the autonomy label opens here). */
  focusField?: 'autonomy';
}) {
  const { t } = useI18n();
  const editing = slug !== null;
  const detail = useAgent(slug, { fresh: true });
  // A global agent has no home board: a board belongs to one project (an edit learns it from the
  // read). Its photo lives in its home on this Mac, so editing one in a project can set it.
  const global = scope === 'global' || detail.data?.agent.scope === 'global';
  const create = useCreateAgentIdentity();
  const createGlobal = useCreateGlobalAgent();
  const update = useUpdateAgentIdentity();
  const upload = useUploadAgentIdentityPhoto();
  const busy = create.isPending || createGlobal.isPending || update.isPending || upload.isPending;

  const [form, setForm] = useState<IdentityForm>(() => (editing ? EMPTY_IDENTITY_FORM : { ...createForm(whiteboard), ...initial }));
  const draftTitle = useRef(onDraftTitle);
  draftTitle.current = onDraftTitle;
  useEffect(() => { if (!editing) draftTitle.current?.(form.title); }, [editing, form.title]);
  const [original, setOriginal] = useState<IdentityForm | null>(editing ? null : EMPTY_IDENTITY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // An edit starts from the agent as it is right now, once, when the fresh read lands.
  useEffect(() => {
    if (!editing || original || !detail.data) return;
    const start = formFromAgent(detail.data.agent, detail.data.prompt, detail.data.learning, detail.data.soul ?? '');
    setOriginal(start);
    setForm(start);
  }, [editing, original, detail.data]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  useEffect(() => {
    // Drawn in the page, the form owns no overlay: Esc elsewhere on the page (a menu, a picker)
    // must not throw away what was typed. Cancel is the way out there.
    if (inline) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy, inline]);

  const ready = original !== null;
  // Opened from the autonomy label: land on the level in force, so the level is what is in view.
  const focused = useRef(false);
  const modalRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusField !== 'autonomy' || !ready || focused.current) return;
    focused.current = true;
    const seg = modalRef.current?.querySelector<HTMLButtonElement>('.aid-autonomy [data-autonomy][aria-checked="true"]');
    seg?.focus();
  }, [focusField, ready]);
  const blocker = identityFormError(form);
  const agentTitle = detail.data?.agent.title ?? '';
  const heading = editing
    ? t('agents.identity.editTitle').replace('{name}', agentTitle)
    : scope === 'global' ? t('agents.identity.createGlobalTitle') : t('agents.identity.createTitle');

  const set = <K extends keyof IdentityForm>(key: K, value: IdentityForm[K]) => {
    setForm((cur) => ({ ...cur, [key]: value }));
  };

  const pickFile = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError(tx(t, 'agents.identity.photoType', 'Pick a PNG, JPEG, GIF or WebP image.'));
      return;
    }
    setError(null);
    setPhoto(file);
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(file);
    });
  };

  /** Save first, then the photo: a new agent has no slug to store a photo under until it exists.
   *  A photo failure is reported, never rolled back: an agent with initials is a working agent. */
  const finish = (saved: AgentSummary) => {
    const message = (editing ? t('agents.identity.saved') : t('agents.identity.created')).replace('{name}', saved.title);
    if (!photo) {
      onSaved(saved.slug, message);
      return;
    }
    upload.mutate({ slug: saved.slug, bytes: photo }, {
      onSuccess: () => onSaved(saved.slug, message),
      onError: (err) => onSaved(saved.slug, t('agents.identity.photoFailed').replace('{reason}', (err as Error).message)),
    });
  };

  const fail = (err: unknown) => {
    const key = identityErrorKey(err);
    setError(key === 'agents.identity.truncated' ? t(key) : t(key).replace('{reason}', (err as Error).message));
  };

  const save = () => {
    if (!ready || busy) return;
    if (blocker) { setError(t(blocker)); return; }
    setError(null);
    if (editing && slug && original) {
      const patch = identityPatch(original, form);
      if (Object.keys(patch).length === 0) {
        if (!photo) { onClose(); return; }
        // Only the photo changed: the summary we already hold is the one to upload against.
        finish(detail.data!.agent);
        return;
      }
      // His save is his approval (nothing made on this Mac asks): no confirm step.
      update.mutate({ slug, patch }, { onSuccess: finish, onError: fail });
      return;
    }
    const draft = {
      title: form.title.trim(),
      prompt: form.prompt.trim(),
      model: form.model || null,
      effort: form.effort || null,
      learning: form.learning,
      ...(form.soul.trim() ? { soul: form.soul.trim() } : {}),
    };
    if (scope === 'global') {
      createGlobal.mutate(draft, {
        onSuccess: (saved) => onSaved(saved.slug, t('agents.identity.created').replace('{name}', saved.title)),
        onError: fail,
      });
      return;
    }
    create.mutate({ ...draft, whiteboard: form.whiteboard || null, ...(form.whiteboard && form.boardOnly ? { boardOnly: true } : {}) }, { onSuccess: finish, onError: fail });
  };

  const levelControl = (
    <AutonomyField
      value={form.autonomy}
      onChange={(level) => set('autonomy', level)}
      disabled={!ready || !!detail.data?.agent.implicit}
      implicit={!!detail.data?.agent.implicit}
    />
  );

  return (
    <div
      className={inline ? 'aid-inline' : 'aid-scrim'}
      onClick={inline ? undefined : (e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div ref={modalRef} className="aid-modal" role={inline ? 'form' : 'dialog'} aria-modal={inline ? undefined : true} aria-label={heading}>
        {!inline && <h2 className="aid-title">{heading}</h2>}

        {editing && detail.isError && <p className="aid-error" role="alert">{t('agents.page.loadFailed')}</p>}

        {scope !== 'global' && <div className="aid-photo">
          {preview
            ? <span className="aid-photo-preview"><img src={preview} alt="" /></span>
            : (
              <AgentAvatar
                of="agent"
                slug={slug ?? ''}
                title={form.title || t('agents.identity.createTitle')}
                hasPhoto={!!detail.data?.agent.hasPhoto}
                size={56}
              />
            )}
          <div className="aid-photo-side">
            <span className="aid-label">{t('agents.identity.photo')}</span>
            <button type="button" className="aid-btn" onClick={() => fileRef.current?.click()} disabled={busy}>
              {t('agents.profile.changePhoto')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ''; }}
            />
          </div>
        </div>}
        {scope === 'global' && <p className="aid-note" data-global-note>{t('agents.identity.globalNote')}</p>}

        <label className="aid-field">
          <span className="aid-label">{t('agents.identity.name')}</span>
          <input
            className="aid-input"
            value={form.title}
            onChange={(e) => set('title', e.target.value)}
            placeholder={t('agents.identity.namePlaceholder')}
            readOnly={!ready}
            autoFocus={!editing}
          />
        </label>

        <label className="aid-field">
          <span className="aid-label">{t('agents.identity.prompt')}</span>
          <textarea
            className="aid-textarea"
            value={form.prompt}
            onChange={(e) => set('prompt', e.target.value)}
            placeholder={ready ? t('agents.identity.promptPlaceholder') : t('agents.page.loading')}
            readOnly={!ready}
          />
          <span className="aid-note">{t('agents.identity.promptHint')}</span>
        </label>

        <SoulField value={form.soul} onChange={(next) => set('soul', next)} disabled={!ready} />

        <ModelFields form={form} onChange={(patch) => setForm((cur) => ({ ...cur, ...patch }))} disabled={!ready} />

        {!global && (
          <BoardFields
            form={form}
            onChange={(patch) => setForm((cur) => ({ ...cur, ...patch }))}
            disabled={!ready}
            boardsEnabled={scope !== 'global'}
            boardQuestionHeld={!!detail.data?.agent.boardQuestion && form.whiteboard === (detail.data.agent.whiteboard ?? '')}
          />
        )}

        <label className="aid-check">
          <input
            type="checkbox"
            checked={form.learning}
            onChange={(e) => set('learning', e.target.checked)}
            disabled={!ready}
          />
          <span>{t('agents.identity.learning')}</span>
        </label>

        {/* The level is ONE control (form.autonomy, the same setting the header's Autonomy label
            reads). A member with Permissions draws it at the top of that section, as the approved
            drawing C1 has it; an old member still in its automation file cannot hold a level: it runs
            Balanced (the default), so the field shows that, read-only, and says why on hover. */}
        {editing && (!slug || detail.data?.agent.implicit) && levelControl}
        {editing && slug && !detail.data?.agent.implicit && <AgentPermissionsSection slug={slug} name={form.title || slug} chosenLevel={form.autonomy} levelControl={levelControl} />}

        <p className="aid-note">{note ?? t('agents.identity.callSettingsNote')}</p>

        {error && <p className="aid-error" role="alert">{error}</p>}

        <div className="aid-foot">
          <button type="button" className="aid-btn" onClick={onClose} disabled={busy}>{t('agents.identity.cancel')}</button>
          <button type="button" className="aid-btn aid-btn--primary" onClick={save} disabled={!ready || busy || !!blocker}>
            {busy ? t('agents.identity.saving') : editing ? t('agents.identity.save') : submitLabel ?? t('agents.identity.create')}
          </button>
        </div>
      </div>
    </div>
  );
}
