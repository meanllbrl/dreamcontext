import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { useRemoveAgentIdentityPhoto, useUploadAgentIdentityPhoto, type AgentSummary } from '../../../hooks/useAgents';
import { AgentAvatar } from '../../agents/AgentAvatar';
import './MemberPhoto.css';

const ACCEPT = 'image/png,image/jpeg,image/gif,image/webp';

/**
 * Change or remove a member's photo through the one upload path the Agents dialog uses
 * (`useUploadAgentIdentityPhoto`: 256 px shrink, server magic-byte and symlink rules) and the
 * CLI's `--photo none` over HTTP. `pick` opens the file chooser; `remove` clears it. A failure
 * comes back as `error` (never thrown), so each door words it in its own place.
 */
export function useMemberPhoto(agent: Pick<AgentSummary, 'slug' | 'hasPhoto'>) {
  const { t } = useI18n();
  const upload = useUploadAgentIdentityPhoto();
  const clear = useRemoveAgentIdentityPhoto();
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = upload.isPending || clear.isPending;
  const fail = (e: unknown) => setError(t('agents.identity.photoFailed').replace('{reason}', (e as Error).message));
  const input = (
    <input
      ref={fileRef}
      type="file"
      accept={ACCEPT}
      hidden
      data-testid="member-photo-input"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!file.type.startsWith('image/')) { setError(t('agents.identity.photoType')); return; }
        setError(null);
        upload.mutate({ slug: agent.slug, bytes: file }, { onError: fail });
      }}
    />
  );
  return {
    input, error, busy,
    pick: () => fileRef.current?.click(),
    remove: () => { setError(null); clear.mutate(agent.slug, { onError: fail }); },
  };
}

/**
 * The head's face with the change door on it (the Telegram / Slack pattern): a small camera
 * button on the face opens "Change photo" and, when there is one, "Remove photo".
 */
export function MemberPhotoAvatar({ agent, name, size = 48, disabled = false }: {
  agent: AgentSummary | undefined;
  name: string;
  size?: number;
  disabled?: boolean;
}) {
  const face = (
    <AgentAvatar of="agent" slug={agent?.slug ?? ''} title={name} hasPhoto={!!agent?.hasPhoto} size={size} face={agent?.face} />
  );
  if (!agent || disabled) return face;
  return <Editable agent={agent} name={name} size={size}>{face}</Editable>;
}

function Editable({ agent, name, size, children }: { agent: AgentSummary; name: string; size: number; children: ReactNode }) {
  const { t } = useI18n();
  const photo = useMemberPhoto(agent);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return (
    <span className="mph" ref={box} data-testid="member-photo" data-busy={photo.busy || undefined} style={{ width: size, height: size }}>
      {children}
      <button type="button" className="mph-btn" disabled={photo.busy} aria-haspopup="menu" aria-expanded={open}
        aria-label={t('memberProfile.photoChange').replace('{name}', name)} title={t('agents.profile.changePhoto')}
        data-testid="member-photo-edit" onClick={() => setOpen((o) => !o)}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" />
        </svg>
      </button>
      {open && (
        <span className="mph-menu" role="menu" data-testid="member-photo-menu">
          <button type="button" role="menuitem" className="mph-item" data-testid="member-photo-change"
            onClick={() => { setOpen(false); photo.pick(); }}>{t('agents.profile.changePhoto')}</button>
          {agent.hasPhoto && (
            <button type="button" role="menuitem" className="mph-item mph-item--danger" data-testid="member-photo-remove"
              onClick={() => { setOpen(false); photo.remove(); }}>{t('memberProfile.photoRemove')}</button>
          )}
        </span>
      )}
      {photo.error && <span className="mph-err" role="alert">{photo.error}</span>}
      {photo.input}
    </span>
  );
}
