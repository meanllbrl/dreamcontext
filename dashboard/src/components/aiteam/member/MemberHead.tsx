import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../../../context/I18nContext';
import { useApi } from '../../../context/VaultContext';
import { useUploadAgentIdentityPhoto, type AgentSummary } from '../../../hooks/useAgents';
import { buildAppLink } from '../../../lib/appLink';
import { copyPreservingUnicode } from '../../../lib/clipboard';
import { AgentAvatar } from '../../agents/AgentAvatar';
import type { IdentityForm } from '../../agents/identityFields';
import { setMemberEnabled } from '../teamModel';
import { FieldSection } from './FieldSection';
import { useEdit } from './windowEdit';

/**
 * The member page's head (Decision 4): face 48 (press to pick a photo, saved at once), name
 * (press to edit it in place, a section for Decision 5), "<project or Every project> · model ·
 * effort", the On switch, ONE primary "Open chat", and `⋯` (Copy link, Delete…).
 */
export function MemberHead({ agent, form, refetch, onOpenChat, onDelete, onClose, onToast }: {
  agent: AgentSummary;
  form: IdentityForm | null;
  refetch(): Promise<IdentityForm | null>;
  onOpenChat(): void;
  onDelete(): void;
  onClose(): void;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const api = useApi();
  const qc = useQueryClient();
  const edit = useEdit();
  const upload = useUploadAgentIdentityPhoto();
  const readOnly = agent.readOnly === true;
  const global = agent.scope === 'global';
  const [on, setOn] = useState(agent.enabled !== false);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { setOn(agent.enabled !== false); }, [agent.enabled]);

  // The menu closes on a press outside it, and takes its own Esc.
  useEffect(() => {
    if (!menu) return undefined;
    const down = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setMenu(false);
    };
    document.addEventListener('mousedown', down);
    window.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key, true); };
  }, [menu]);

  const flip = () => {
    const next = !on;
    setOn(next);
    setBusy(true);
    setError(null);
    void setMemberEnabled(api, agent.slug, next).then(
      () => { setBusy(false); void qc.invalidateQueries({ queryKey: ['agents'] }); },
      (err: unknown) => { setBusy(false); setOn(!next); setError((err as Error).message); },
    );
  };

  const pick = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setError(t('agents.identity.photoType')); return; }
    setError(null);
    upload.mutate({ slug: agent.slug, bytes: file }, { onError: (err) => setError((err as Error).message) });
  };

  const copyLink = async () => {
    setMenu(false);
    const ok = await copyPreservingUnicode(buildAppLink({ kind: 'page', vault: edit.vault, page: 'agents', id: agent.slug }));
    onToast(ok ? t('aiteam.window.linkCopied') : t('aiteam.window.linkFailed'));
  };

  const where = global ? t('aiteam.window.everyProject') : edit.vault;
  const meta = [where, agent.model ?? t('agents.profile.modelDefault'), agent.effort ?? t('agents.profile.effortDefault')].join(' · ');
  const why = readOnly ? t('superStage.member.panel.readOnly') : !agent.approvedToRun ? t('superStage.member.panel.waitsApproval') : undefined;

  return (
    <header className="tw-thead" data-testid="tw-member-head">
      {readOnly ? (
        <AgentAvatar of="agent" slug={agent.slug} title={agent.title} hasPhoto={agent.hasPhoto} face={agent.face} size={48} />
      ) : (
        <button type="button" className="tw-face" onClick={() => fileRef.current?.click()} aria-label={t('aiteam.window.photo')} data-photo disabled={upload.isPending}>
          <AgentAvatar of="agent" slug={agent.slug} title={agent.title} hasPhoto={agent.hasPhoto} face={agent.face} size={48} />
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        </button>
      )}
      <div className="tw-id">
        <FieldSection
          slug={agent.slug}
          section="head"
          title={t('aiteam.window.sectionName.head')}
          headless
          form={form}
          readOnly={readOnly}
          refetch={refetch}
          onToast={onToast}
          testid="tw-head-name"
          view={readOnly || !form ? (
            <span className="tw-nm">{agent.title}{global && <span className="tw-tag">{t('aiteam.window.globalChip')}</span>}</span>
          ) : (
            <button type="button" className="tw-nm tw-nm--edit" onClick={() => edit.startEdit({ slug: agent.slug, section: 'head' }, { title: form.title })} data-edit="head" title={t('aiteam.window.renameHint')}>
              {agent.title}{global && <span className="tw-tag">{t('aiteam.window.globalChip')}</span>}
            </button>
          )}
          editor={(values, set, locked) => (
            <input className="tw-inp" aria-label={t('agents.identity.name')} value={String(values.title ?? '')} disabled={locked} autoFocus
              onChange={(e) => set({ title: e.target.value })} />
          )}
        />
        {agent.roleLine && <div className="tw-rl">{agent.roleLine}</div>}
        <div className="tw-mt">{meta}</div>
        {error && <p className="tw-error" role="alert">{error}</p>}
      </div>
      <span className="tw-sp" />
      {!readOnly && (
        <span className="tw-onoff" title={why}>
          <button type="button" role="switch" aria-checked={on} disabled={busy || !!why}
            aria-label={t('superStage.member.cards.toggle')} data-testid="tw-member-switch"
            className={`agent-switch${on ? ' agent-switch--on' : ''}`} onClick={flip}>
            <span className="agent-switch-knob" aria-hidden="true" />
          </button>
          {on ? t('aiteam.window.on') : t('aiteam.window.off')}
        </span>
      )}
      <button type="button" className="tw-btn tw-btn--primary" onClick={onOpenChat} data-testid="manage-members-open-chat">{t('aiteam.manage.openChat')}</button>
      <div className="tw-menu-wrap" ref={menuRef}>
        <button type="button" className="tw-iconbtn" aria-haspopup="menu" aria-expanded={menu} aria-label={t('aiteam.window.more')} onClick={() => setMenu((m) => !m)} data-testid="tw-member-more">⋯</button>
        {menu && (
          <div className="tw-menu" role="menu">
            <button type="button" role="menuitem" onClick={() => { void copyLink(); }}>{t('aiteam.window.copyLink')}</button>
            {!readOnly && <button type="button" role="menuitem" className="tw-menu-danger" onClick={() => { setMenu(false); onDelete(); }} data-testid="tw-member-delete">{t('aiteam.window.delete.button')}</button>}
          </div>
        )}
      </div>
      <button type="button" className="tw-iconbtn" aria-label={t('common.close')} onClick={onClose} data-testid="tw-close">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>
      </button>
    </header>
  );
}
