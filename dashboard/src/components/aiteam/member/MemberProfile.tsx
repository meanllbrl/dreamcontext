import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../context/I18nContext';
import { findAgent, useAgent, useAgents, useUpdateAgentIdentity, type AgentSummary } from '../../../hooks/useAgents';
import { useAgentFeed, useAutomations, type FeedMessage } from '../../../hooks/useAutomations';
import { formFromAgent, ModelFields, AutonomyField, BoardFields, SoulField, type IdentityForm } from '../../agents/identityFields';
import { AgentPermissionsSection } from '../../agents/AgentPermissionsSection';
import { patternView, TextBlocks, visibleLessons } from '../../agents/AgentProfilePanel';
import { BrainFileViewer } from '../../agents/BrainFileViewer';
import { TelegramMemberSection } from '../../telegram/TelegramMemberSection';
import { memberRoutines, ownAutomation } from '../../sleepy/super/MemberCardBody';
import { RoutinesSection } from './RoutinesSection';
import { PlaceInTeam } from '../PlaceInTeam';
import { TeamApproval } from '../TeamApproval';
import { TeamAmendments } from '../TeamAmendments';
import { teamFiles } from '../TeamPanel';
import { messagesOf, pendingApprovals, type TeamAutomation } from '../teamModel';
import { profileSections } from '../teamWindowModel';
import type { DraftFields } from '../teamDrafts';
import { DeleteDialog } from './DeleteDialog';
import { FieldSection, FoldedText } from './FieldSection';
import '../../../pages/AiTeamPage.css';
import '../ManageMembersModal.css';
import './MemberProfile.css';

const FILES_SHOWN = 5;
const NOTE_MS = 5000;

/**
 * A member's Profile, the fourth tab of its chat's panel (plan ekip-penceresi-v2, Decision 3, C3):
 * today's member page sections in `SECTION_ORDER`, read top to bottom in a narrow column (labels
 * above values), each editing in place through the instance's gate (`MemberEditProvider`).
 * Routines live on the Routines tab, what it learned on Overview. Edit is offered only once the
 * fresh read landed (`useAgent(slug, { fresh: true })`), never from the roster's preview.
 *
 * Its data is its own (the roster, the routine list, the feed), so every door that draws the
 * panel (the Team list, the Super page, a notification, a link) shows the same Profile.
 */
export function MemberProfile({ slug, place = 'project', notes, onSelect, onDeleted }: {
  slug: string;
  /** Where the stage is: a project, or the Global team's general chat (C4). */
  place?: 'project' | 'global';
  /** His notes and its lessons (the scorecard's notes), drawn after "How it learns". */
  notes?: ReactNode;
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
      <ProfileBody agent={agent} place={place} pending={pending} messages={messages} notes={notes}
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

function ProfileBody({ agent, place, pending, messages, notes, onSelect, onDelete, onOpenFile, onToast }: {
  agent: AgentSummary;
  place: 'project' | 'global';
  pending: ReturnType<typeof pendingApprovals>;
  messages: readonly FeedMessage[];
  notes?: ReactNode;
  onSelect?(slug: string): void;
  onDelete(): void;
  onOpenFile(path: string): void;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const slug = agent.slug;
  const readOnly = agent.readOnly === true;
  const global = agent.scope === 'global';
  const detail = useAgent(slug, { fresh: true });
  const ready = detail.isFetchedAfterMount && !detail.isFetching && !!detail.data;
  const form: IdentityForm | null = useMemo(
    () => (ready && detail.data ? formFromAgent(detail.data.agent, detail.data.prompt, detail.data.learning, detail.data.soul) : null),
    [ready, detail.data],
  );
  const refetch = useCallback(async () => {
    const r = await detail.refetch();
    return r.data ? formFromAgent(r.data.agent, r.data.prompt, r.data.learning, r.data.soul) : null;
  }, [detail]);
  const sections = profileSections({ pending: pending.length, global, readOnly, place });
  const name = agent.title;
  const common = { slug, form, readOnly, refetch, onToast };
  return (
    <>
      {readOnly && <p className="tw-note mp-line" data-read-only>{t('aiteam.window.readOnlyLine').replace('{owner}', agent.ownerLabel ?? t('aiteam.window.teammate'))}</p>}
      {detail.error && <p className="tw-error" role="alert">{t('agents.page.loadFailed')}</p>}
      {sections.map((s) => {
        switch (s) {
          case 'approval':
            return <div key={s} className="tw-sect tw-sect--approval" data-section="approval"><TeamApproval agentTitle={name} pending={pending} onToast={onToast} /></div>;
          case 'instructions':
            return (
              <FieldSection key={s} {...common} section="instructions" title={t('aiteam.window.sectionName.instructions')} testid="tw-instructions"
                view={<>
                  <div className="tw-prose">
                    {form
                      ? <FoldedText text={form.prompt} render={(text) => <TextBlocks text={text} />} />
                      : <p className="tw-note">{agent.description || t('agents.page.loading')}</p>}
                  </div>
                  {global && !readOnly && <p className="tw-note mp-line" data-global-line>{t('aiteam.profile.globalLine')}</p>}
                  {!readOnly && <TeamAmendments slug={slug} onToast={onToast} />}
                </>}
                editor={(v, set, locked) => (
                  <textarea className="tw-inp tw-inp--area" rows={12} aria-label={t('aiteam.window.sectionName.instructions')} value={String(v.prompt ?? '')} disabled={locked} autoFocus
                    onChange={(e) => set({ prompt: e.target.value })} />
                )} />
            );
          case 'soul':
            return (
              <FieldSection key={s} {...common} section="soul" title={t('aiteam.window.sectionName.soul')} lede={t('agents.profile.soulHint')} testid="tw-soul"
                view={form?.soul ? <div className="tw-prose"><FoldedText text={form.soul} render={(text) => <TextBlocks text={text} />} /></div> : <p className="tw-empty">{form ? t('agents.profile.soulEmpty') : t('agents.page.loading')}</p>}
                editor={(v, set, locked) => <SoulField value={String(v.soul ?? '')} onChange={(soul) => set({ soul })} disabled={locked} id={`mp-soul-${slug}`} label={false} />} />
            );
          case 'model':
            return (
              <FieldSection key={s} {...common} section="model" title={t('aiteam.window.sectionName.model')} testid="tw-model"
                view={<ModelView agent={agent} />}
                editor={(v, set, locked) => (
                  <>
                    <ModelFields form={modelForm(v, form)} onChange={(p) => set(toDraft(p))} disabled={locked} />
                    <AutonomyField value={(v.autonomy as IdentityForm['autonomy']) ?? 'balanced'} onChange={(autonomy) => set({ autonomy })} disabled={locked} implicit={agent.implicit} />
                  </>
                )} />
            );
          case 'place':
            return (
              <section key={s} className="tw-sect" data-section="place" aria-label={t('aiteam.window.sectionName.place')}>
                <div className="tw-sh"><h3 className="tw-h">{t('aiteam.window.sectionName.place')}</h3></div>
                <PlaceInTeam slug={slug} onOpen={(x) => onSelect?.(x)} onToast={onToast} />
              </section>
            );
          case 'telegram':
            return (
              <section key={s} className="tw-sect" data-section="telegram" aria-label={t('aiteam.window.sectionName.telegram')}>
                <TelegramMemberSection slug={slug} name={name} />
              </section>
            );
          case 'permissions':
            return (
              <div key={s} className="tw-sect" data-section="permissions">
                <AgentPermissionsSection slug={slug} name={name} />
                <FieldSection {...common} section="permissions" title={t('aiteam.window.homeBoard')} testid="tw-permissions"
                  view={<p className="tw-note">{agent.whiteboard ? `${agent.whiteboard}${agent.boardOnly ? ` · ${t('aiteam.window.boardOnly')}` : ''}` : t('agents.profile.noBoard')}</p>}
                  editor={(v, set, locked) => (
                    <BoardFields form={{ whiteboard: String(v.whiteboard ?? ''), boardOnly: v.boardOnly === true }} onChange={(p) => set(toDraft(p))} disabled={locked} boardQuestionHeld={agent.boardQuestion === true} />
                  )} />
              </div>
            );
          case 'learning':
            return (
              <div key={s} data-section-wrap="learning">
                <LearningSection slug={slug} readOnly={readOnly} detail={detail.data ?? null} onToast={onToast} />
                {notes}
              </div>
            );
          case 'files':
            return <FilesSection key={s} messages={messages} onOpenFile={onOpenFile} />;
          case 'projectLine':
            return <p key={s} className="tw-note mp-line" data-section="project-line" data-testid="member-profile-project-line">{t('aiteam.profile.projectLine')}</p>;
          case 'delete':
            return (
              <section key={s} className="tw-sect" data-section="delete" aria-label={t('aiteam.window.delete.button')}>
                <div className="tw-sh"><h3 className="tw-h">{t('aiteam.window.sectionName.delete')}</h3></div>
                <p className="tw-note">{t('aiteam.window.delete.lede').replace('{name}', name)}</p>
                <div className="tw-btns"><button type="button" className="tw-btn tw-btn--dangerq" onClick={onDelete} data-testid="tw-delete">{t('aiteam.window.delete.button')}</button></div>
              </section>
            );
          default:
            return null;
        }
      })}
    </>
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
      <dt>{t('aiteam.window.runsOn')}</dt><dd>{agent.tool === 'codex' ? 'Codex' : agent.tool === 'antigravity' ? 'Antigravity' : 'Claude'}</dd>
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
