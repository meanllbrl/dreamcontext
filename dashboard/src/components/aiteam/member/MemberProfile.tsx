import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import { findAgent, useAgents, useUpdateAgentIdentity, type AgentSummary } from '../../../hooks/useAgents';
import { useAgentFeed, useAutomations, type FeedMessage } from '../../../hooks/useAutomations';
import type { IdentityForm } from '../../agents/identityFields';
import { patternView, TextBlocks, visibleLessons } from '../../agents/AgentProfilePanel';
import { BrainFileViewer } from '../../agents/BrainFileViewer';
import { memberRoutines, ownAutomation } from '../../sleepy/super/MemberCardBody';
import { RoutinesSection } from './RoutinesSection';
import { teamFiles } from '../TeamPanel';
import { messagesOf, pendingApprovals, type TeamAutomation } from '../teamModel';
import type { DraftFields } from '../teamDrafts';
import { DeleteDialog } from './DeleteDialog';
import { ProfileBody } from './ProfileBody';
import { isDefaultTool, toolLabel } from '../../../lib/runtimeTools';
import '../../../pages/AiTeamPage.css';
import '../ManageMembersModal.css';
import './MemberProfile.css';

const FILES_SHOWN = 5;
const NOTE_MS = 5000;

/**
 * A member's Profile, the fourth tab of its chat's panel (plan ekip-penceresi-v2, Decision 3, C3):
 * Model, About, then short grouped rows that each open a sub-page (plan uye-profil A, item 4,
 * `ProfileBody`), each editing in place through the instance's gate (`MemberEditProvider`).
 * Routines live on the Routines tab, what it follows on Learned. Edit is offered only once the
 * fresh read landed (`useAgent(slug, { fresh: true })`), never from the roster's preview.
 *
 * Its data is its own (the roster, the routine list, the feed), so every door that draws the
 * panel (the Team list, the Super page, a notification, a link) shows the same Profile.
 */
export function MemberProfile({ slug, place = 'project', onSelect, onDeleted }: {
  slug: string;
  /** Where the stage is: a project, or the Global team's general chat (C4). */
  place?: 'project' | 'global';
  /** A member pressed in "Place in the team". */
  onSelect?(slug: string): void;
  /** The member is gone (its delete landed). */
  onDeleted?(): void;
}) {
  const { t } = useI18n();
  const agentsQ = useAgents();
  const automationsQ = useAutomations();
  const { data: feed } = useAgentFeed();
  const agent = findAgent(agentsQ.data, slug) ?? null;
  const automations = useMemo(() => (automationsQ.data ?? []) as TeamAutomation[], [automationsQ.data]);
  const routines = useMemo(() => (agent ? memberRoutines(automations, slug, agent.implicit) : []), [automations, slug, agent]);
  const pending = useMemo(() => (agent ? pendingApprovals(agent, routines) : []), [agent, routines]);
  const messages = useMemo(() => messagesOf(slug, automations, feed?.messages ?? []), [slug, automations, feed]);
  const [note, setNote] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [openFile, setOpenFile] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return undefined;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);
  if (!agent) {
    return <p className="tw-note mp-pad" data-testid="member-profile-loading">{agentsQ.error ? t('agents.page.loadFailed') : t('agents.page.loading')}</p>;
  }
  return (
    <div className="mp-profile" data-testid="member-profile" data-slug={slug} data-place={place}>
      <ProfileBody agent={agent} place={place} pending={pending} messages={messages}
        onSelect={onSelect} onDelete={() => setDeleting(true)} onOpenFile={setOpenFile} onToast={setNote} />
      {note && <p className="mcb-note mp-note" role="status" data-testid="member-profile-note">{note}</p>}
      {deleting && createPortal(
        <div data-member-card-layer onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          <DeleteDialog floating slug={slug} onClose={() => setDeleting(false)} onToast={setNote}
            onDeleted={() => { setDeleting(false); onDeleted?.(); }} />
        </div>,
        document.body,
      )}
      {openFile && createPortal(<BrainFileViewer path={openFile} onClose={() => setOpenFile(null)} onOpenPath={setOpenFile} />, document.body)}
    </div>
  );
}

/**
 * The Routines tab's body (C3): the member's routine list with its inline editor, the same
 * section the member page had, its data read here.
 */
export function MemberRoutines({ slug }: { slug: string }) {
  const { t } = useI18n();
  const agentsQ = useAgents();
  const automationsQ = useAutomations();
  const agent = findAgent(agentsQ.data, slug) ?? null;
  const automations = useMemo(() => (automationsQ.data ?? []) as TeamAutomation[], [automationsQ.data]);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return undefined;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);
  if (!agent) return <p className="tw-note mp-pad">{agentsQ.error ? t('agents.page.loadFailed') : t('agents.page.loading')}</p>;
  const routines = automationsQ.data ? memberRoutines(automations, slug, agent.implicit) : null;
  const own = automationsQ.data ? ownAutomation(automations, slug, agent.implicit) : null;
  return (
    <div className="mp-profile" data-testid="member-routines-tab" data-slug={slug}>
      <RoutinesSection slug={slug} name={agent.title} routines={routines} readFailed={!automationsQ.data && !!automationsQ.error}
        onRetry={() => { void automationsQ.refetch(); }} own={own} readOnly={agent.readOnly === true} onToast={setNote} />
      {note && <p className="mcb-note mp-note" role="status">{note}</p>}
    </div>
  );
}

/** A draft holds strings and booleans only. */
export function toDraft(p: Partial<IdentityForm>): DraftFields {
  const out: DraftFields = {};
  for (const [k, v] of Object.entries(p)) if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
  return out;
}

export function modelForm(v: DraftFields, form: IdentityForm | null): Pick<IdentityForm, 'tool' | 'model' | 'effort' | 'account' | 'whiteboard'> {
  return {
    tool: (v.tool as IdentityForm['tool']) ?? 'claude',
    model: String(v.model ?? ''),
    effort: (v.effort as IdentityForm['effort']) ?? '',
    account: String(v.account ?? ''),
    whiteboard: form?.whiteboard ?? '',
  };
}

export function ModelView({ agent }: { agent: AgentSummary }) {
  const { t } = useI18n();
  return (
    <dl className="tw-kv">
      <dt>{t('aiteam.window.runsOn')}</dt><dd>{toolLabel(isDefaultTool(agent.tool) ? '' : agent.tool)}</dd>
      <dt>{t('agents.profile.model')}</dt><dd>{agent.model ?? t('agents.profile.modelDefault')}</dd>
      <dt>{t('agents.profile.effort')}</dt><dd>{agent.effort ?? t('agents.profile.effortDefault')}</dd>
      <dt>{t('aiteam.window.account')}</dt><dd>{agent.account || t('aiteam.window.accountDefault')}</dd>
      <dt>{t('aiteam.window.decides')}</dt><dd>{t(agent.autonomy === 'free' ? 'aiteam.window.autonomy.free' : 'aiteam.window.autonomy.balanced')}</dd>
    </dl>
  );
}

/** "Learn from its runs" (saved at once) and what it learned, read-only (Pattern notes). */
export function LearningSection({ slug, readOnly, detail, onToast }: {
  slug: string;
  readOnly: boolean;
  detail: { learning: boolean; pattern: { playbook: string; lessons: { date: string; text: string }[] } } | null;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const update = useUpdateAgentIdentity();
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const view = detail ? patternView(detail.learning, detail.pattern) : null;
  const lessons = detail?.pattern.lessons ?? [];
  const flip = async () => {
    if (!detail) return;
    setError(null);
    try {
      await update.mutateAsync({ slug, patch: { learning: !detail.learning } });
      onToast(t(detail.learning ? 'aiteam.window.learningOff' : 'aiteam.window.learningOn'));
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <section className="tw-sect" data-section="learning" data-pattern-state={view ?? undefined} aria-label={t('aiteam.window.sectionName.learning')}>
      <div className="tw-sh">
        <h3 className="tw-h">{t('aiteam.window.sectionName.learning')}</h3>
        {detail && (
          <span className="tw-onoff tw-a">
            <button type="button" role="switch" aria-checked={detail.learning} disabled={readOnly || update.isPending}
              aria-label={t('aiteam.window.learnSwitch')} data-testid="tw-learning-switch"
              className={`agent-switch${detail.learning ? ' agent-switch--on' : ''}`} onClick={() => { void flip(); }}>
              <span className="agent-switch-knob" aria-hidden="true" />
            </button>
            {t('aiteam.window.learnSwitch')}
          </span>
        )}
      </div>
      {error && <p className="tw-error" role="alert">{error}</p>}
      {!detail && <p className="tw-note">{t('agents.page.loading')}</p>}
      {view === 'off' && <p className="tw-empty">{t('agents.profile.patternOff')}</p>}
      {view === 'empty' && <p className="tw-empty">{t('agents.profile.patternEmpty')}</p>}
      {view === 'off-stale' && <p className="tw-empty">{t('agents.profile.patternOffStale')}</p>}
      {detail && (view === 'present' || view === 'off-stale') && (
        <>
          {detail.pattern.playbook.trim() && <div className="tw-prose"><TextBlocks text={detail.pattern.playbook} /></div>}
          {lessons.length > 0 && (
            <ol className="tw-lessons">
              {visibleLessons(lessons, more).map((l, i) => (
                <li key={`${l.date}-${i}`} className="tw-les" data-lesson><span className="tw-les-d">{l.date}</span><span>{l.text}</span></li>
              ))}
            </ol>
          )}
          {lessons.length > visibleLessons(lessons, false).length && !more && (
            <button type="button" className="tw-textbtn" onClick={() => setMore(true)}>{t('agents.profile.lessonsMore').replace('{n}', String(lessons.length))}</button>
          )}
        </>
      )}
    </section>
  );
}

export function FilesSection({ messages, onOpenFile }: { messages: readonly FeedMessage[]; onOpenFile(path: string): void }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const files = useMemo(() => teamFiles(messages), [messages]);
  const shown = all ? files : files.slice(0, FILES_SHOWN);
  return (
    <section className="tw-sect" data-section="files" aria-label={t('aiteam.window.sectionName.files')}>
      <div className="tw-sh">
        <h3 className="tw-h">{t('aiteam.window.sectionName.files')}</h3>
        <span className="tw-n">{files.length}</span>
        {files.length > FILES_SHOWN && !all && <button type="button" className="tw-a" onClick={() => setAll(true)}>{t('aiteam.window.allFiles')}</button>}
      </div>
      {files.length === 0 && <p className="tw-empty">{t('aiteam.window.noFiles')}</p>}
      <ul className="tw-files">
        {shown.map((f) => (
          <li key={f.path}>
            <button type="button" className="tw-file" onClick={() => onOpenFile(f.path)} title={f.path}>
              <span className="tw-file-t">{f.title || f.name}</span>
              <span className="tw-file-s">{new Date(f.at).toLocaleDateString()}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
