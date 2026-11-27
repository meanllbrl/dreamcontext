import { useCallback, useMemo } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { useAgent, type AgentSummary } from '../../../hooks/useAgents';
import type { FeedMessage } from '../../../hooks/useAutomations';
import { formFromAgent, ModelFields, AutonomyField, BoardFields, SoulField, type IdentityForm } from '../../agents/identityFields';
import { FilesSection, LearningSection, ModelView, modelForm, toDraft } from './MemberProfile';
import { AgentPermissionsSection } from '../../agents/AgentPermissionsSection';
import { TextBlocks } from '../../agents/AgentProfilePanel';
import { TelegramMemberSection } from '../../telegram/TelegramMemberSection';
import { ScorecardCard } from '../../sleepy/super/ScorecardCard';
import { memberRoutines, ownAutomation } from '../../sleepy/super/MemberCardBody';
import { PlaceInTeam } from '../PlaceInTeam';
import { TeamApproval } from '../TeamApproval';
import { TeamAmendments } from '../TeamAmendments';
import type { PendingApproval, TeamAutomation } from '../teamModel';
import { pageSections } from '../teamWindowModel';
import { FieldSection } from './FieldSection';
import { MemberHead } from './MemberHead';
import { RoutinesSection } from './RoutinesSection';
import { useEdit } from './windowEdit';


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

