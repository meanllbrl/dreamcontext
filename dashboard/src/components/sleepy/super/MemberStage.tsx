import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { findAgent, useAgents, type AgentSummary } from '../../../hooks/useAgents';
import { useStatusModel, useTaskList, type AgentJobDelivery } from '../../../hooks/useTasks';
import { jobChip, reviewRounds } from '../../../lib/taskAgentJob';
import { isMacPhoneSurface } from '../../../lib/phoneSurface';
import { AgentAvatar } from '../../agents/AgentAvatar';
import { TeamApproval } from '../../aiteam/TeamApproval';
import { TeamIcon } from '../../aiteam/TeamIcons';
import { useLauncherStatus } from '../../../hooks/useLauncher';
import { VaultLogo } from '../../layout/VaultLogo';
import { pendingApprovals } from '../../aiteam/teamModel';
import { JobChipView } from '../../tasks/JobChipView';
import type { MemberCardRef } from '../../../lib/superTypes';
import { memberTasks, stripRound, type MemberRefusal } from './memberStageModel';
import type { SuperRequestTurn } from './superHandover';
// TeamApproval's own styles (the AI Team page's sheet, as "Üyeleri yönet" loads it), then the band's.
import '../../../pages/AiTeamPage.css';
import './TaskStrip.css';

/** How a member card draws (plan uye-ekrani-jakob C1): a stage tile, the whole card (a tab), a
 *  panel section, or a head line (Scorecard's average, Settings' switch). */
export type MemberCardVariant = 'tile' | 'full' | 'section' | 'headline' | 'goal' | 'notebox';

/** Everything the stage shows of the member whose Super it is (plan-r10 1, mockup r8-08). */
export interface MemberStageInfo {
  slug: string;
  /** The vault the stage is in: a global member's head names it first, as the side menu does. */
  vault: string;
  /** The task strip on top (a task face's click, or a pick in "Görevleri"); null = none. */
  task: string | null;
  onTask: (slug: string | null) => void;
  onOpenTask: (slug: string) => void;
  /** The summary says it waits for its one approval card (plan-r10 1e). */
  approval: boolean;
  /** The summary says it is a global member (the project in front of its name, its Global chip). */
  global?: boolean;
  /** Why the open was refused (the stage says so instead of a chat), or null. */
  refusal: MemberRefusal | null;
  onRetry?: () => void;
  /** The strip itself, drawn by the stage (TaskStrip). */
  strip?: ReactNode;
  /** Its own cards' bodies (plan r4 K2), handed in by the Chat surface like the routine questions. */
  card?: (ref: MemberCardRef, variant: MemberCardVariant, opts?: { onOpen?: (ref: MemberCardRef) => void }) => ReactNode;
  /** Its routines' open questions (MemberRoutineQuestions), handed in by the Chat surface: the
   *  answer card is chat UI, which this pure stage module must not import (super-size.test.ts). */
  routineQuestions?: ReactNode;
  /** Where the stage is (plan ekip-penceresi-v2 C4): a project, or the Global team's general chat.
   *  Presentation only: the panel's tabs, its counts and Profile's project-bound sections. */
  place?: 'project' | 'global';
  /** The member's Profile (the panel's fourth tab, and a not-live member's whole panel), handed in
   *  by the Chat surface like the routine questions: its sections are Team UI. */
  profile?: ReactNode;
  /** The Routines tab's body: the routine list with its inline editor (C3). */
  routines?: ReactNode;
  /** The Learned tab's body (plan uye-profil A): his rules, the Super's fixes, his ratings. */
  learned?: ReactNode;
  /** How many of its jobs run right now (for him or for main): the head's status chip. */
  working?: number;
}

/** The member's model as its chip says it: "Opus · medium". */
export function memberModelLabel(agent: Pick<AgentSummary, 'model' | 'effort'> | null | undefined, spawn: { model: string; effort: string }): string {
  const model = agent?.model || spawn.model;
  const effort = agent?.effort || spawn.effort;
  const name = model ? model.charAt(0).toUpperCase() + model.slice(1) : '';
  return [name, effort].filter(Boolean).join(' · ');
}

/**
 * The centre's head on a member's stage, one row (owner 2026-11-17, option A): a GLOBAL member's
 * reads "<project logo> <project> › <face> <name> (Global)", so which project it works in is the
 * first thing read; a project member's is just its face and name. Its model, a non-Claude
 * member's note and its switch live in the panel's head (plan uye-ekrani-jakob D11); "Profile" is
 * a row of the ⋯ (Üyeleri yönet on its profile). No project switch here
 * (the member opens in another project from that project's Ekip list), no job line (it is on
 * the profile) and no autonomy label (it is in the composer). Main's head is `SuperCentreHead`.
 */
export function MemberStageHead({ info, onName }: { info: MemberStageInfo; /** A page: the name opens the panel on Profile (C4). */ onName?: () => void }) {
  const { t } = useI18n();
  const { data: agents } = useAgents();
  const agent = findAgent(agents, info.slug);
  const name = agent?.title || info.slug;
  // The manifest's scope, or the summary's word (a refused member's stage draws before its agent loads).
  const global = agent?.scope === 'global' || info.global === true;
  // The project's logo as the side menu draws it (the launcher read; the tunnel refuses that
  // route, so a phone draws the name alone).
  const { data: launcher } = useLauncherStatus(global && !isMacPhoneSurface());
  const project = global ? launcher?.vaults.find((v) => v.name === info.vault) : undefined;
  // The Global team's general chat (plan ekip-penceresi-v2, C7): "Global team ›", and "No project"
  // where the project's chip would be.
  const general = info.place === 'global';
  return (
    <div className="super-member-head" data-testid="super-member-head" data-slug={info.slug} data-global={global ? 'true' : undefined} data-place={general ? 'global' : undefined}>
      {general && (
        <>
          <span className="super-member-project" data-testid="super-member-project" title={t('aiteam.window.globalTitle')}>
            <TeamIcon name="globe" size={16} />
            <span className="super-member-project-name">{t('aiteam.window.globalTitle')}</span>
          </span>
          <span className="super-member-sep" aria-hidden="true">›</span>
        </>
      )}
      {!general && global && info.vault && (
        <>
          <span className="super-member-project" data-testid="super-member-project" title={info.vault}>
            <VaultLogo name={info.vault} hasLogo={!!project?.logo} stamp={project?.logoStamp ?? null} size={18} />
            <span className="super-member-project-name">{info.vault}</span>
          </span>
          <span className="super-member-sep" aria-hidden="true">›</span>
        </>
      )}
      <AgentAvatar of="agent" slug={info.slug} title={name} hasPhoto={!!agent?.hasPhoto} size={28} face={agent?.face} />
      {onName
        ? <button type="button" className="super-member-name super-member-name-btn" data-testid="super-member-name" title={name} onClick={onName}>{name}</button>
        : <span className="super-member-name" data-testid="super-member-name" title={name}>{name}</span>}
      {general && <span className="super-member-global super-member-noproject" data-testid="super-member-noproject">{t('aiteam.window.noProject')}</span>}
      {!general && global && (
        <span className="super-member-global" data-testid="super-member-global" title={t('superStage.member.globalHint')}>
          <TeamIcon name="globe" size={12} />{t('superStage.member.global')}
        </span>
      )}
      <span className="super-member-gap" aria-hidden="true" />
    </div>
  );
}

/** The one approval card on the member's stage (plan-r10 1e): today's `TeamApproval`, as is. */
export function MemberApprovalBand({ slug }: { slug: string }) {
  const { data: agents } = useAgents();
  const agent = findAgent(agents, slug);
  const [toast, setToast] = useState('');
  useEffect(() => {
    if (!toast) return undefined;
    const id = window.setTimeout(() => setToast(''), 4000);
    return () => window.clearTimeout(id);
  }, [toast]);
  const pending = useMemo(() => (agent ? pendingApprovals(agent, []) : []), [agent]);
  if (!agent || (pending.length === 0 && !toast)) return null;
  return (
    <div className="super-member-band" data-testid="member-approval-band">
      <TeamApproval agentTitle={agent.title || slug} pending={pending} onToast={setToast} />
      {toast && <p role="status" className="super-member-note">{toast}</p>}
    </div>
  );
}

/** An open this long is said to be slow. */
const OPENING_SLOW_MS = 6_000;

/** While a member's conversation is being opened and none of it is known here yet: its name, never
 *  a blank stage (owner 2026-11-29), and after a while that it takes long and goes on by itself.
 *  The open ends in the chat or a {@link MemberRefusalLine}. */
export function MemberOpeningLine({ slug }: { slug: string }) {
  const { t } = useI18n();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const id = window.setTimeout(() => setSlow(true), OPENING_SLOW_MS);
    return () => window.clearTimeout(id);
  }, [slug]);
  const { data: agents } = useAgents();
  const name = findAgent(agents, slug)?.title || slug;
  return (
    <p className="super-member-refusal" role="status" data-testid="member-opening" data-slow={slow ? 'true' : undefined}>{t(slow ? 'superStage.member.openingSlow' : 'superStage.member.opening').replace('{name}', name)}</p>
  );
}

/** What the stage says instead of a chat when the open was refused (an unapproved member also
 *  shows its approval band above this line). */
export function MemberRefusalLine({ slug, refusal, onRetry }: { slug: string; refusal: MemberRefusal; onRetry?: () => void }) {
  const { t } = useI18n();
  const { data: agents } = useAgents();
  const name = findAgent(agents, slug)?.title || slug;
  const key = refusal === 'not_owner' ? 'notOwner' : refusal;
  return (
    <p className="super-member-refusal" role="status" data-testid="member-refusal" data-refusal={refusal}>
      <span>{t(`superStage.member.${key}`).replace('{name}', name)}</span>
      {refusal === 'unreachable' && onRetry && (
        <button type="button" className="super-member-btn" onClick={onRetry}>{t('superStage.member.retry')}</button>
      )}
    </p>
  );
}

/**
 * The member agenda's "Görevleri" (plan-r10 1c): the tasks whose doer or reviewer it is, open
 * first, each with the job chip and its round; a click puts that task's strip on the stage.
 */
export function MemberAgendaTasks({ slug, selected, onPick }: { slug: string; selected: string | null; onPick: (task: string) => void }) {
  const { t } = useI18n();
  const { data: tasks } = useTaskList();
  const statusModel = useStatusModel();
  const rows = useMemo(() => memberTasks(tasks ?? [], slug, (s) => statusModel.isTerminal(s)), [tasks, slug, statusModel]);
  return (
    <section className="member-agenda-tasks" data-testid="member-agenda-tasks" data-count={rows.length}>
      <h4 className="member-agenda-tasks-title">{t('superStage.member.tasks')}</h4>
      {rows.length === 0 && <p className="super-member-note">{t('superStage.task.none')}</p>}
      {rows.map(({ task, role, open }) => {
        const job = task.agent_job ?? null;
        const chip = open ? jobChip(job, t) : null;
        const round = stripRound(job);
        // The rounds a delivered task has had (its own changelog lines), when the list carries them.
        const deliveries = job && 'deliveries' in job && Array.isArray(job.deliveries) ? (job.deliveries as AgentJobDelivery[]) : null;
        const rounds = job && deliveries ? reviewRounds(job, deliveries, task.status_history ?? []).length : 0;
        return (
          <button
            key={task.slug}
            type="button"
            className="member-agenda-task"
            data-testid="member-agenda-task"
            data-task={task.slug}
            data-role={role}
            data-open={open ? 'true' : 'false'}
            aria-pressed={selected === task.slug}
            onClick={() => onPick(task.slug)}
          >
            <span className="member-agenda-task-name">{task.name}</span>
            <span className="member-agenda-task-sub">
              <span>{statusModel.labelOf(task.status)}</span>
              {round && <span>· {t('superStage.task.round').replace('{n}', String(round.n)).replace('{cap}', String(round.cap))}</span>}
              {!round && rounds > 0 && <span>· {t('superStage.task.round').replace('{n}', String(rounds)).replace('{cap}', String(job?.cap ?? rounds))}</span>}
              <span>· {t(`superStage.task.role.${role}`)}</span>
              {chip && <JobChipView chip={chip} />}
            </span>
          </button>
        );
      })}
    </section>
  );
}

/** Main Super's request (or its answer) on the member's stage: framed, its full text (plan-r10 1). */
export function SuperRequestBlock({ turn, itemId }: { turn: SuperRequestTurn; itemId: string }) {
  const { t } = useI18n();
  return (
    <div className="super-request-block" role="note" data-testid="super-request-block" data-item-id={itemId} data-kind={turn.kind} data-request={turn.itemId}>
      {/* A quote in the reply-strip language (plan r4 E2): accent bar, "Super Agent'tan", the text. */}
      <div className="super-request-block-head">
        <span className="super-request-block-mark" aria-hidden>◆</span>
        <span>{t('superStage.member.fromSuper')}</span>
      </div>
      <p className="super-request-block-text">{turn.text}</p>
    </div>
  );
}
