import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../context/I18nContext';
import { trapTab } from '../aiteam/focusTrap';
import { useChannelOp, useChannelTargets } from '../../hooks/useThreads';
import { useThreadMentions } from './MentionPicker';
import { ThreadFace } from './ThreadMessage';
import {
  CHANNEL_NAME_MAX, CHANNEL_PURPOSE_MAX, channelDisplay, channelErrorKey, channelOwnerFace, memberChoices, memberLabel, memberOfRow, openedOn, channelNameError, channelPurposeError,
  type ChannelSummary, type MentionRow,
} from './threadsModel';

function Modal({ title, onClose, children, testId, labelId }: { title: ReactNode; onClose(): void; children: ReactNode; testId: string; labelId: string }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  // Focus moves INTO the dialog on open (its first field, else its first control, else the
  // dialog itself: About mode has no field), so Tab is trapped from the first press; on close it
  // goes back to whatever opened it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = ref.current;
    const first = box?.querySelector<HTMLElement>('input, textarea, button.th-btn')
      ?? box?.querySelector<HTMLElement>('button:not(.th-x), [tabindex]:not([tabindex="-1"])')
      ?? box;
    first?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  return (
    <div className="th-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} data-testid={`${testId}-scrim`}>
      <div className="th-modal" role="dialog" aria-modal="true" aria-labelledby={labelId} ref={ref} tabIndex={-1} data-testid={testId}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
          if (e.key === 'Tab') trapTab(e, ref.current);
        }}>
        <div className="th-mh">
          <h2 id={labelId}>{title}</h2>
          <button type="button" className="th-x" aria-label={t('threads.dialog.close')} onClick={onClose} data-testid={`${testId}-close`}>
            <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** A text field with a "# " prefix (the name) and the characters left at the right (drawing 7). */
function Field({ value, onChange, max, prefix, label, testId, invalid }: {
  value: string; onChange(v: string): void; max: number; prefix?: string; label: string; testId: string; invalid?: boolean;
}) {
  return (
    <label className={`th-input${invalid ? ' is-invalid' : ''}`}>
      {prefix && <span className="th-input-pre" aria-hidden="true">{prefix}</span>}
      <input value={value} maxLength={max} aria-label={label} aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, ' '))} data-testid={testId} />
      <span className="th-input-cnt" aria-hidden="true">{max - value.length}</span>
    </label>
  );
}

/**
 * Whose channel it is: the `@` picker's own rows (`MentionPicker`: face, name, job or project, the
 * nearest project first) as a list with a search, and "No one". The Supers are left out. A global agent
 * is meant in `project`, and its row says which one that is.
 */
function MemberList({ project, picked, onPick, busy = false }: {
  project: string | null;
  /** The chosen member's target, or null for no one. */
  picked: string | null;
  onPick(row: MentionRow | null): void;
  busy?: boolean;
}) {
  const { t } = useI18n();
  const targetsQ = useChannelTargets(project);
  const mentions = useThreadMentions(targetsQ.data?.targets, { project });
  const [query, setQuery] = useState('');
  const rows = memberChoices(mentions.rows, query);
  const option = (key: string, on: boolean, pick: () => void, body: ReactNode) => (
    <button key={key} type="button" role="option" aria-selected={on} className={`th-mi${on ? ' is-on' : ''}`} disabled={busy} onClick={pick} data-testid="threads-member-option">{body}</button>
  );
  return (
    <div className="th-members" data-testid="threads-member-list">
      <label className="th-input">
        <input value={query} placeholder={t('threads.dialog.memberSearch')} aria-label={t('threads.dialog.memberSearch')} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (query.trim() && rows[0] && !busy) onPick(rows[0]); } }} data-testid="threads-member-search" />
      </label>
      <div className="th-popover th-members-list" role="listbox" aria-label={t('threads.dialog.member')}>
        {!query.trim() && option('none', picked === null, () => onPick(null), t('threads.dialog.memberNone'))}
        {rows.map((r, i) => [
          r.heading !== rows[i - 1]?.heading && <div key={`h:${r.target}`} className="th-members-h">{r.heading}</div>,
          option(r.target, picked === r.target, () => onPick(r), <>{mentions.renderRow({ vault: r.token } as Parameters<typeof mentions.renderRow>[0])}{r.kind === 'global' && <span className="th-mrow"><span className="th-mrow-where">{r.project}</span></span>}</>),
        ])}
        {rows.length === 0 && <p className="th-help" role="status">{t(targetsQ.isPending ? 'threads.loading' : targetsQ.isError ? 'threads.panel.targetsFailed' : 'threads.dialog.memberNoMatch')}</p>}
      </div>
    </div>
  );
}

/**
 * Create a channel (drawing 7): a name and a one-line description agents read to pick it.
 * The C9 rules are checked here first (one line, ≤ 40 / ≤ 120, no control characters); the
 * server's 409 `channel_exists` shows inline under the name.
 */
export function CreateChannelDialog({ onClose, onCreated, project = null }: { onClose(): void; onCreated(id: string): void; /** The project on screen: its members are listed first. */ project?: string | null }) {
  const { t } = useI18n();
  const op = useChannelOp();
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState('');
  const [member, setMember] = useState<MentionRow | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameErr = name ? channelNameError(name) : null;
  const purposeErr = channelPurposeError(purpose);
  const submit = () => {
    const err = channelNameError(name) ?? purposeErr;
    if (err) { setError(err); return; }
    setError(null);
    op.mutate({ op: 'create', name: name.trim(), purpose: purpose.trim(), ...(member ? { member: memberOfRow(member) } : {}) }, {
      onSuccess: (res) => onCreated(res.channel.id),
      onError: (e) => setError(channelErrorKey(e)),
    });
  };
  return (
    <Modal title={t('threads.dialog.createTitle')} onClose={onClose} testId="threads-create-dialog" labelId="threads-create-title">
      <form className="th-mb" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="th-lbl">{t('threads.dialog.name')}</div>
        <Field value={name} onChange={(v) => { setName(v); setError(null); }} max={CHANNEL_NAME_MAX} prefix="#"
          label={t('threads.dialog.name')} testId="threads-create-name" invalid={!!nameErr || error === 'threads.dialog.exists'} />
        <div className="th-lbl">{t('threads.dialog.description')}<span>{t('threads.dialog.descriptionHint')}</span></div>
        <Field value={purpose} onChange={(v) => { setPurpose(v); setError(null); }} max={CHANNEL_PURPOSE_MAX}
          label={t('threads.dialog.description')} testId="threads-create-purpose" invalid={!!purposeErr} />
        {error
          ? <p className="th-help th-help--error" role="alert" data-testid="threads-create-error">{t(error)}</p>
          : <p className="th-help">{t('threads.dialog.descriptionHelp')}</p>}
        <div className="th-lbl">{t('threads.dialog.member')}<span>{t('threads.dialog.memberHint')}</span></div>
        {picking
          ? <MemberList project={project} picked={member?.target ?? null} onPick={(r) => { setMember(r); setPicking(false); setError(null); }} />
          : (
            <button type="button" className="th-input" onClick={() => setPicking(true)} aria-haspopup="listbox" data-testid="threads-create-member">
              {member ? memberLabel(member.short, member.target, member.project) : t('threads.dialog.memberNone')}<span className="th-car" aria-hidden="true">▾</span>
            </button>
          )}
        <div className="th-mf">
          <button type="button" className="th-btn" onClick={onClose}>{t('threads.dialog.cancel')}</button>
          <button type="submit" className="th-btn th-btn--pri" disabled={op.isPending || !name.trim()} data-testid="threads-create-submit">{t('threads.dialog.create')}</button>
        </div>
      </form>
    </Modal>
  );
}

type Editing = null | 'name' | 'purpose' | 'member';
type TextField = 'name' | 'purpose';

/**
 * A channel's details (drawing 3b, the second state of this dialog): About with its name and
 * description and the member it belongs to, each with Edit, when it was made and how many posts it got today, and Archive (or
 * Unarchive) in its own box. There is no delete (Decision 3).
 */
export function ChannelDetailsDialog({ channel, postsToday, onClose, initialEdit = null, project = null }: {
  channel: ChannelSummary;
  /** The project on screen, for a channel that belongs to no one yet. */
  project?: string | null;
  postsToday: number;
  onClose(): void;
  /** "Edit description" in the channel intro opens straight on the description. */
  initialEdit?: Editing;
}) {
  const { t, locale } = useI18n();
  const op = useChannelOp();
  const opened = openedOn(channel.createdAt, locale);
  const [tab, setTab] = useState<'about' | 'settings'>('about');
  const [editing, setEditing] = useState<Editing>(initialEdit);
  const [draft, setDraft] = useState(initialEdit === 'purpose' ? channel.purpose : channel.name);
  const [error, setError] = useState<string | null>(null);

  const owner = channelOwnerFace(channel.member);
  const setMember = (row: MentionRow | null) => {
    op.mutate({ op: 'member', id: channel.id, member: row ? memberOfRow(row) : null }, {
      onSuccess: () => { setEditing(null); setError(null); },
      onError: (e) => setError(channelErrorKey(e)),
    });
  };
  const startEdit = (which: TextField) => {
    setEditing(which);
    setDraft(which === 'name' ? channel.name : channel.purpose);
    setError(null);
  };
  const save = () => {
    if (editing !== 'name' && editing !== 'purpose') return;
    const err = editing === 'name' ? channelNameError(draft) : channelPurposeError(draft);
    if (err) { setError(err); return; }
    const body = editing === 'name'
      ? { op: 'rename' as const, id: channel.id, name: draft.trim() }
      : { op: 'purpose' as const, id: channel.id, purpose: draft.trim() };
    op.mutate(body, {
      onSuccess: () => { setEditing(null); setError(null); },
      onError: (e) => setError(channelErrorKey(e)),
    });
  };
  const archive = () => {
    op.mutate({ op: channel.archived ? 'unarchive' : 'archive', id: channel.id }, {
      onSuccess: () => onClose(),
      onError: (e) => setError(channelErrorKey(e)),
    });
  };

  const editRow = (which: TextField, label: string, value: string, max: number) => (
    <div className="th-boxrow" data-testid={`threads-details-${which}`}>
      <div className="th-boxrow-main">
        <div className="th-k">{label}</div>
        {editing === which ? (
          <form className="th-inline-edit" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <Field value={draft} onChange={(v) => { setDraft(v); setError(null); }} max={max} prefix={which === 'name' ? '#' : undefined}
              label={label} testId={`threads-details-${which}-input`} invalid={!!error} />
            <div className="th-inline-acts">
              <button type="button" className="th-btn" onClick={() => { setEditing(null); setError(null); }}>{t('threads.dialog.cancel')}</button>
              <button type="submit" className="th-btn th-btn--pri" disabled={op.isPending} data-testid={`threads-details-${which}-save`}>{t('threads.dialog.save')}</button>
            </div>
          </form>
        ) : (
          <div className="th-v">{value || <span className="th-muted">{t('threads.dialog.noDescription')}</span>}</div>
        )}
      </div>
      {editing !== which && !channel.archived && (
        <button type="button" className="th-e" onClick={() => startEdit(which)} data-testid={`threads-details-${which}-edit`}>{t('threads.dialog.edit')}</button>
      )}
    </div>
  );

  const archiveBox = (
    <div className="th-box">
      <button type="button" className="th-boxrow th-boxrow--danger" onClick={archive} disabled={op.isPending} data-testid="threads-details-archive">
        <div className="th-boxrow-main">
          <div className="th-k">{t(channel.archived ? 'threads.dialog.unarchive' : 'threads.dialog.archive')}</div>
          <div className="th-v">{t(channel.archived ? 'threads.dialog.unarchiveHelp' : 'threads.dialog.archiveHelp')}</div>
        </div>
      </button>
    </div>
  );

  return (
    <Modal title={`# ${channelDisplay(channel.name)}`} onClose={onClose} testId="threads-details-dialog" labelId="threads-details-title">
      <div className="th-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'about'} className={tab === 'about' ? 'is-on' : ''} onClick={() => setTab('about')} data-testid="threads-details-tab-about">{t('threads.dialog.about')}</button>
        <button type="button" role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'is-on' : ''} onClick={() => setTab('settings')} data-testid="threads-details-tab-settings">{t('threads.dialog.settings')}</button>
      </div>
      <div className="th-mb th-mb--details">
        {tab === 'about' ? (
          <>
            <div className="th-box">
              {editRow('name', t('threads.dialog.channelName'), `# ${channelDisplay(channel.name)}`, CHANNEL_NAME_MAX)}
              {editRow('purpose', t('threads.dialog.description'), channel.purpose, CHANNEL_PURPOSE_MAX)}
              <div className="th-boxrow" data-testid="threads-details-member">
                <div className="th-boxrow-main">
                  <div className="th-k">{t('threads.dialog.member')}</div>
                  {editing === 'member' ? (
                    <div className="th-inline-edit">
                      <MemberList project={channel.member?.project ?? project} picked={channel.member?.target ?? null} onPick={setMember} busy={op.isPending} />
                      <div className="th-inline-acts"><button type="button" className="th-btn" onClick={() => { setEditing(null); setError(null); }}>{t('threads.dialog.cancel')}</button></div>
                    </div>
                  ) : (
                    <div className="th-v">{owner
                      ? <span className="th-head-owner"><ThreadFace author={owner} size={24} />{memberLabel(owner.name, channel.member?.target, owner.project)}</span>
                      : <span className="th-muted">{t(channel.member?.state === 'gone' ? 'threads.dialog.memberGone' : channel.member?.state === 'away' ? 'threads.dialog.memberAway' : 'threads.dialog.memberNone')}</span>}</div>
                  )}
                </div>
                {editing !== 'member' && !channel.archived && (
                  <button type="button" className="th-e" onClick={() => { setEditing('member'); setError(null); }} data-testid="threads-details-member-edit">{t('threads.dialog.edit')}</button>
                )}
              </div>
              <div className="th-boxrow">
                <div className="th-boxrow-main">
                  <div className="th-k">{t('threads.dialog.created')}</div>
                  <div className="th-v">{(opened ? t('threads.dialog.createdOn').replace('{date}', opened) : t('threads.dialog.createdBy')).replace('{posts}', t(postsToday === 1 ? 'threads.dialog.postsToday.one' : 'threads.dialog.postsToday.many').replace('{n}', String(postsToday)))}</div>
                </div>
              </div>
            </div>
            {archiveBox}
          </>
        ) : archiveBox}
        {error && <p className="th-help th-help--error" role="alert" data-testid="threads-details-error">{t(error)}</p>}
      </div>
    </Modal>
  );
}
