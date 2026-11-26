import { useMemo, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { findAgent, useAgents } from '../../../hooks/useAgents';
import { useStatusModel, useTaskList } from '../../../hooks/useTasks';
import { jobChip, reviewRounds } from '../../../lib/taskAgentJob';
import type { AgentJobDelivery } from '../../../hooks/useTasks';
import { AgentAvatar } from '../../agents/AgentAvatar';
import { TeamIcon } from '../../aiteam/TeamIcons';
import { JobChipView } from '../../tasks/JobChipView';
import { memberModelLabel, type MemberStageInfo } from './MemberStage';
import { memberTasks, stripRound } from './memberStageModel';
import { ReadFailedLine, TodaySection } from './TodaySection';
import './MemberPanel.css';

/**
 * A member's page panel (plan uye-ekrani-jakob, direction A, frames yon-a2): the Super page's
 * right column made the member's own. Its head (face, name, its job in a line, the rating it earns,
 * its model, its switch) and its own sections, drawn into SuperAgenda's column slots, so the
 * member's Waiting on you / Working read exactly like the Super's. A stage module: the cards'
 * bodies come in through `member.card`, never a chat-UI import.
 */

/** The role line: the manifest description's first sentence. */
export function memberRole(description: string | undefined | null): string {
  const text = (description ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const m = /^(.+?[.!?])(\s|$)/.exec(text);
  return (m ? m[1] : text).replace(/[.]$/, '');
}

export function MemberPanelHead({ info, spawn }: { info: MemberStageInfo; spawn: { model: string; effort: string } }) {
  const { t } = useI18n();
  const { data: agents } = useAgents();
  const agent = findAgent(agents, info.slug);
  const name = agent?.title || info.slug;
  const role = memberRole(agent?.description);
  const tool = agent?.tool && agent.tool !== 'claude' ? agent.tool : null;
  const toolName = tool === 'codex' ? 'Codex' : tool === 'antigravity' ? 'Antigravity' : '';
  const global = agent?.scope === 'global' || info.global === true;
  const model = [memberModelLabel(tool ? null : agent, spawn), global ? t('superStage.member.global') : null].filter(Boolean).join(' · ');
  return (
    <div className="member-panel-head" data-testid="member-panel-head" data-slug={info.slug}>
      <AgentAvatar of="agent" slug={info.slug} title={name} hasPhoto={!!agent?.hasPhoto} size={56} face={agent?.face} />
      <div className="member-panel-who">
        <div className="member-panel-top">
          <span className="member-panel-name" data-testid="member-panel-name" title={name}>{name}</span>
          {info.card?.('settings', 'headline')}
        </div>
        {role && <span className="member-panel-role" data-testid="member-panel-role" title={role}>{role}</span>}
        {info.card?.('scorecard', 'headline')}
        <span className="member-panel-model" data-testid="member-panel-model">
          {global && <TeamIcon name="globe" size={11} />}{model}
        </span>
        {tool && <span className="member-panel-note" data-testid="super-member-claude-only">{t('superStage.member.claudeOnly').replace('{tool}', toolName)}</span>}
      </div>
    </div>
  );
}

/**
 * Its tasks (doer or reviewer), open first: a circle, the name, then its status chip, role and
 * round. A press puts the task's strip above the chat (member.onTask), as "Görevleri" did.
 */
export function MemberPanelTasks({ slug, selected, onPick }: { slug: string; selected: string | null; onPick: (task: string) => void }) {
  const { t } = useI18n();
  const list = useTaskList();
  const tasks = list.data;
  const statusModel = useStatusModel();
  const rows = useMemo(() => memberTasks(tasks ?? [], slug, (s) => statusModel.isTerminal(s)).filter((r) => r.open), [tasks, slug, statusModel]);
  // A failed read says so with a retry (never a missing section); a pending one draws nothing.
  if (!tasks && list.isError) {
    return (
      <TodaySection id="tasks" label={t('superStage.member.tasks')}>
        <ReadFailedLine text={t('superStage.member.panel.tasksFailed')} testId="member-tasks-error" onRetry={() => void list.refetch()} />
      </TodaySection>
    );
  }
  if (rows.length === 0) return null;
  return (
    <TodaySection id="tasks" label={t('superStage.member.tasks')} count={rows.length}>
      <div className="member-tasks" data-testid="member-agenda-tasks" data-count={rows.length}>
        {rows.map(({ task, role }) => {
          const job = task.agent_job ?? null;
          const chip = jobChip(job, t);
          const round = stripRound(job);
          const deliveries = job && 'deliveries' in job && Array.isArray(job.deliveries) ? (job.deliveries as AgentJobDelivery[]) : null;
          const rounds = job && deliveries ? reviewRounds(job, deliveries, task.status_history ?? []).length : 0;
          return (
            <button key={task.slug} type="button" className="member-task" data-testid="member-agenda-task" data-task={task.slug} data-role={role}
              aria-pressed={selected === task.slug} onClick={() => onPick(task.slug)}>
              <span className="member-task-ring" aria-hidden />
              <span className="member-row-main">
                <span className="member-row-name" title={task.name}>{task.name}</span>
                <span className="member-row-sub">
                  <span className="member-task-status">{statusModel.labelOf(task.status)}</span>
                  <span> · {t(`superStage.task.role.${role}`)}</span>
                  {round && <span> · {t('superStage.task.round').replace('{n}', String(round.n)).replace('{cap}', String(round.cap))}</span>}
                  {!round && rounds > 0 && <span> · {t('superStage.task.round').replace('{n}', String(rounds)).replace('{cap}', String(job?.cap ?? rounds))}</span>}
                  {chip && <JobChipView chip={chip} />}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </TodaySection>
  );
}

/**
 * The member's slots in SuperAgenda's column. `live`: a chat is open (otherwise the panel is the
 * head and Instructions only: an off, unapproved, opening or unreachable member).
 */
export function memberPanelSlots(info: MemberStageInfo & { spawn: { model: string; effort: string } }, live: boolean): {
  head: ReactNode; afterWork: ReactNode; extra: ReactNode;
} {
  return {
    head: <MemberPanelHead info={info} spawn={info.spawn} />,
    afterWork: live ? (
      <>
        {info.card?.('scorecard', 'section')}
        <MemberPanelTasks slug={info.slug} selected={info.task} onPick={(task) => info.onTask(task)} />
        {info.card?.('routines', 'section')}
      </>
    ) : null,
    extra: info.card?.('instructions', 'section') ?? null,
  };
}
