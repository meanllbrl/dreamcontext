import { useCallback, useMemo, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { useAgent, useUpdateAgentIdentity, type AgentSummary } from '../../../hooks/useAgents';
import type { FeedMessage } from '../../../hooks/useAutomations';
import { formFromAgent, ModelFields, AutonomyField, BoardFields, SoulField, type IdentityForm } from '../../agents/identityFields';
import { AgentPermissionsSection } from '../../agents/AgentPermissionsSection';
import { patternView, TextBlocks, visibleLessons } from '../../agents/AgentProfilePanel';
import { TelegramMemberSection } from '../../telegram/TelegramMemberSection';
import { ScorecardCard } from '../../sleepy/super/ScorecardCard';
import { memberRoutines, ownAutomation } from '../../sleepy/super/MemberCardBody';
import { PlaceInTeam } from '../PlaceInTeam';
import { TeamApproval } from '../TeamApproval';
import { TeamAmendments } from '../TeamAmendments';
import { teamFiles } from '../TeamPanel';
import type { PendingApproval, TeamAutomation } from '../teamModel';
import { pageSections } from '../teamWindowModel';
import type { DraftFields } from '../teamDrafts';
import { FieldSection } from './FieldSection';
import { MemberHead } from './MemberHead';
import { RoutinesSection } from './RoutinesSection';
import { useEdit } from './windowEdit';

const FILES_SHOWN = 5;

/**
 * ONE page per member, no tabs (Decision 4, ChatGPT Configure / Slack app settings): the head,
 * then the sections in `SECTION_ORDER`. Edit is offered only once the page's fresh read landed
 * (`useAgent(slug, { fresh: true })`), never from the roster's preview.
 */
export function MemberPage({ agent, automations, routinesRead = 'ok', onRetryRoutines, pending, messages, onOpenChat, onDelete, onClose, onSelect, onAllWork, onOpenFile, onToast }: {
  agent: AgentSummary;
  automations: readonly TeamAutomation[];
  /** Whether the routine list was read: an unread list is never "no routines". */
  routinesRead?: 'ok' | 'loading' | 'failed';
  onRetryRoutines?(): void;
  pending: PendingApproval[];
  messages: readonly FeedMessage[];
  onOpenChat(): void;
  onDelete(): void;
  onClose(): void;
  onSelect(slug: string): void;
  /** Opens the member's All work page in the window (Decision 10). */
  onAllWork(): void;
  onOpenFile(path: string): void;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const edit = useEdit();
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
  const routines = useMemo(() => memberRoutines(automations, slug, agent.implicit), [automations, slug, agent.implicit]);
  const own = useMemo(() => ownAutomation(automations, slug, agent.implicit), [automations, slug, agent.implicit]);
  const sections = pageSections({ pending: pending.length, global, readOnly });
  const name = agent.title;
  const common = { slug, form, readOnly, refetch, onToast };

  return (
    <div className="tw-tr" data-testid="tw-member-page" data-slug={slug}>
      <MemberHead agent={agent} form={form} refetch={refetch} onOpenChat={onOpenChat} onDelete={onDelete} onClose={onClose} onToast={onToast} />
      <div className="tw-tbody">
        <div className="tw-col">
          {readOnly && <p className="tw-banner" data-read-only>{t('aiteam.window.readOnlyLine').replace('{owner}', agent.ownerLabel ?? t('aiteam.window.teammate'))}</p>}
          {global && !readOnly && <p className="tw-banner" data-global-line>{t('aiteam.window.globalLine')}</p>}
          {detail.error && <p className="tw-error" role="alert">{t('agents.page.loadFailed')}</p>}
          {sections.map((s) => {
            switch (s) {
              case 'approval':
                return <div key={s} className="tw-sect tw-sect--approval"><TeamApproval agentTitle={name} pending={pending} onToast={onToast} /></div>;
              case 'instructions':
                return (
                  <FieldSection key={s} {...common} section="instructions" title={t('aiteam.window.sectionName.instructions')} testid="tw-instructions"
                    view={<>
                      <div className="tw-prose">{form ? <TextBlocks text={form.prompt} /> : <p className="tw-note">{agent.description || t('agents.page.loading')}</p>}</div>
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
                    view={form?.soul ? <div className="tw-prose"><TextBlocks text={form.soul} /></div> : <p className="tw-empty">{form ? t('agents.profile.soulEmpty') : t('agents.page.loading')}</p>}
                    editor={(v, set, locked) => <SoulField value={String(v.soul ?? '')} onChange={(soul) => set({ soul })} disabled={locked} id={`tw-soul-${slug}`} label={false} />} />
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
              case 'routines':
                return <RoutinesSection key={s} slug={slug} name={name} routines={routinesRead === 'ok' ? routines : null} readFailed={routinesRead === 'failed'} onRetry={onRetryRoutines} own={own} readOnly={readOnly} onToast={onToast} />;
              case 'learned':
                return (
                  <section key={s} className="tw-sect" data-section="learned" aria-label={t('aiteam.window.sectionName.learned')}>
                    <div className="tw-sh"><h3 className="tw-h">{t('aiteam.window.sectionName.learned')}</h3></div>
                    <ScorecardCard slug={slug} variant="section" name={name} member={`${edit.vault}:${slug}`} onOpen={onAllWork} />
                  </section>
                );
              case 'place':
                return (
                  <section key={s} className="tw-sect" data-section="place" aria-label={t('aiteam.window.sectionName.place')}>
                    <div className="tw-sh"><h3 className="tw-h">{t('aiteam.window.sectionName.place')}</h3></div>
                    <PlaceInTeam slug={slug} onOpen={onSelect} onToast={onToast} />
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
                  <div key={s} className="tw-sect" data-section="permissions-wrap">
                    <AgentPermissionsSection slug={slug} name={name} />
                    <FieldSection {...common} section="permissions" title={t('aiteam.window.homeBoard')} testid="tw-permissions"
                      view={<p className="tw-note">{agent.whiteboard ? `${agent.whiteboard}${agent.boardOnly ? ` · ${t('aiteam.window.boardOnly')}` : ''}` : t('agents.profile.noBoard')}</p>}
                      editor={(v, set, locked) => (
                        <BoardFields form={{ whiteboard: String(v.whiteboard ?? ''), boardOnly: v.boardOnly === true }} onChange={(p) => set(toDraft(p))} disabled={locked} boardQuestionHeld={agent.boardQuestion === true} />
                      )} />
                  </div>
                );
              case 'learning':
                return <LearningSection key={s} slug={slug} readOnly={readOnly} detail={detail.data ?? null} onToast={onToast} />;
              case 'files':
                return <FilesSection key={s} messages={messages} onOpenFile={onOpenFile} />;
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
        </div>
      </div>
    </div>
  );
}

/** A draft holds strings and booleans only. */
function toDraft(p: Partial<IdentityForm>): DraftFields {
  const out: DraftFields = {};
  for (const [k, v] of Object.entries(p)) if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
  return out;
}

function modelForm(v: DraftFields, form: IdentityForm | null): Pick<IdentityForm, 'tool' | 'model' | 'effort' | 'account' | 'whiteboard'> {
  return {
    tool: (v.tool as IdentityForm['tool']) ?? 'claude',
    model: String(v.model ?? ''),
    effort: (v.effort as IdentityForm['effort']) ?? '',
    account: String(v.account ?? ''),
    whiteboard: form?.whiteboard ?? '',
  };
}

function ModelView({ agent }: { agent: AgentSummary }) {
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
function LearningSection({ slug, readOnly, detail, onToast }: {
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

function FilesSection({ messages, onOpenFile }: { messages: readonly FeedMessage[]; onOpenFile(path: string): void }) {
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
