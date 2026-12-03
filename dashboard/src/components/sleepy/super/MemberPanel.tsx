import { useMemo, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { findAgent, useAgents } from '../../../hooks/useAgents';
import { useStatusModel, useTaskList } from '../../../hooks/useTasks';
import { jobChip, reviewRounds } from '../../../lib/taskAgentJob';
import { isDefaultTool, toolLabel } from '../../../lib/runtimeTools';
import type { AgentJobDelivery } from '../../../hooks/useTasks';
import { MemberPhotoAvatar } from '../../aiteam/member/MemberPhoto';
import { TeamIcon } from '../../aiteam/TeamIcons';
import { JobChipView } from '../../tasks/JobChipView';
import { useMemberRoutineCount, useMemberRoutines } from './MemberCardBody';
import type { MemberStageInfo } from './MemberStage';
import { memberKey } from './memberDrafts';
import { memberTasks, stripRound } from './memberStageModel';
import { MEMBER_SUBPAGES, memberTabsOf, setMemberTab, type MemberPlace, type MemberTab } from './memberTabs';
import { FilesBackBar, MemberFilesRow, MemberFilesView } from './MemberFiles';
import { tabOfSection, useMemberEdit } from '../../aiteam/member/MemberEditProvider';
import { useLearnedCount } from '../../aiteam/member/learnedModel';
import { ReadFailedLine, TodaySection } from './TodaySection';
import './MemberPanel.css';

/**
 * A member's page panel (plan uye-ekrani-jakob, direction A, frames yon-a2; owner 26 Nov, profile
 * tabs): the Super page's right column made the member's own. Its head (face, name, its job in a
 * line, the rating it earns, its model, its switch), then a profile's tabs: Overview (Waiting on
 * you / Working exactly as the Super's, what needs him, its recent jobs, what it follows, a note
 * box), Tasks, Routines, Profile (its settings, plan ekip-penceresi-v2 C3). Drawn into SuperAgenda's
 * column slots. A stage module: the cards' bodies come in through `member.card`, never a chat-UI
 * import.
 */

/**
 * A member's name and role from its title (plan uye-profil, data error 1): "Meta · The UA
 * Manager" is the name "Meta" and the role "The UA Manager". The role is never read from the
 * prompt (the old `memberRole(description)` showed the raw prompt, markdown and all).
 */
export function memberNameParts(title: string | undefined | null, slug: string): { name: string; role: string } {
  const full = (title ?? '').trim() || slug;
  const at = full.indexOf(' · ');
  if (at <= 0) return { name: full, role: '' };
  return { name: full.slice(0, at).trim(), role: full.slice(at + 3).trim() };
}

/** "09:00" today, "Tue 09:00" within a week, else "Dec 2": when its next routine runs. */
export function nextRunWord(iso: string, locale: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  if (d.getTime() - now.getTime() < 6 * 86_400_000) return `${d.toLocaleDateString(locale, { weekday: 'short' })} ${time}`;
  return d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

/**
 * The head (plan uye-profil A, level 1): its face, its name and role, a status chip (working now,
 * else when its next routine runs) and its rating chip, its switch at the right; under it the one
 * line he wrote about what it does (`summary`). No line when he never wrote one: never derived
 * from the prompt.
 */
export function MemberPanelHead({ info }: { info: MemberStageInfo; spawn?: { model: string; effort: string } }) {
  const { t, locale } = useI18n();
  const { data: agents } = useAgents();
  const agent = findAgent(agents, info.slug);
  const { name, role } = memberNameParts(agent?.title, info.slug);
  const tool = agent?.tool && !isDefaultTool(agent.tool) ? agent.tool : null;
  const toolName = tool ? toolLabel(tool) : '';
  const global = agent?.scope === 'global' || info.global === true;
  const routines = useMemberRoutines(info.slug);
  const next = useMemo(() => {
    const at = routines.map((r) => r.nextFireAt).filter((x): x is string => !!x && Date.parse(x) > Date.now()).sort()[0];
    return at ? nextRunWord(at, locale) : '';
  }, [routines, locale]);
  const working = info.working ?? 0;
  const summary = (agent?.summary ?? '').trim();
  return (
    <div className="member-panel-headwrap" data-testid="member-panel-head" data-slug={info.slug}>
      <div className="member-panel-head">
        <MemberPhotoAvatar agent={agent ?? undefined} name={name} size={48} disabled={agent?.readOnly === true} />
        <div className="member-panel-who">
          <span className="member-panel-name" data-testid="member-panel-name" title={agent?.title || name}>{name}</span>
          {role && <span className="member-panel-role" data-testid="member-panel-role" title={role}>{role}</span>}
          {tool && <span className="member-panel-note" data-testid="super-member-claude-only">{t('superStage.member.claudeOnly').replace('{tool}', toolName)}</span>}
        </div>
        {info.card?.('settings', 'headline')}
      </div>
      <span className="member-panel-chips" data-testid="member-panel-chips">
        {working > 0 ? (
          <span className="member-chip" data-testid="member-chip-working">
            <span className="member-chip-spin" aria-hidden />
            {t('superStage.member.panel.workingN').replace('{n}', String(working))}
          </span>
        ) : next ? (
          <span className="member-chip" data-testid="member-chip-next" title={t('superStage.member.panel.nextRun').replace('{time}', next)}><TeamIcon name="clock" size={12} /><span className="member-chip-sr">{t('superStage.member.panel.nextRun').replace('{time}', '')}</span>{next}</span>
        ) : null}
        {info.card?.('scorecard', 'headline')}
        {global && <span className="member-chip" data-testid="member-chip-global"><TeamIcon name="globe" size={12} />{t('superStage.member.global')}</span>}
      </span>
      {summary && <p className="member-panel-summary" data-testid="member-panel-summary">{summary}</p>}
    </div>
  );
}

/** How many of the member's tasks Overview's "Needs you" shows; "All N ›" opens the Tasks tab. */
export const NEEDS_YOU_ROWS = 3;

type TaskGroup = 'needs' | 'active' | 'planned';

/** Its open tasks in the Tasks tab's groups: waiting on his review, in progress, planned. */
export function taskGroups<T>(rows: readonly T[], kindOf: (row: T) => string | null): Record<TaskGroup, T[]> {
  const out: Record<TaskGroup, T[]> = { needs: [], active: [], planned: [] };
  for (const r of rows) {
    const k = kindOf(r);
    out[k === 'review' ? 'needs' : k === 'active' ? 'active' : 'planned'].push(r);
  }
  return out;
}

/**
 * Its tasks (doer or reviewer): a circle, the name, then its status chip, role and round. A press
 * puts the task's strip above the chat (member.onTask). `overview`: only those waiting on his review
 * (three, "All N ›" opens the Tasks tab); `all`: every open one in its group.
 */
export function MemberPanelTasks({ slug, member, selected, onPick, mode }: { slug: string; member: string; selected: string | null; onPick: (task: string) => void; mode: 'overview' | 'all' }) {
  const { t } = useI18n();
  const list = useTaskList();
  const tasks = list.data;
  const statusModel = useStatusModel();
  const rows = useMemo(() => memberTasks(tasks ?? [], slug, (s) => statusModel.isTerminal(s)).filter((r) => r.open), [tasks, slug, statusModel]);
  const groups = useMemo(() => taskGroups(rows, (r) => statusModel.kindOf(r.task.status)), [rows, statusModel]);
  // A failed read says so with a retry (never a missing section); a pending one draws nothing.
  if (!tasks && list.isError) {
    return (
      <TodaySection id="tasks" label={t('superStage.member.tasks')}>
        <ReadFailedLine text={t('superStage.member.panel.tasksFailed')} testId="member-tasks-error" onRetry={() => void list.refetch()} />
      </TodaySection>
    );
  }
  const draw = (list: typeof rows) => (
    <div className="member-tasks" data-testid="member-agenda-tasks" data-count={list.length}>
      {list.map(({ task, role }) => {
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
  );
  if (mode === 'overview') {
    const needs = groups.needs;
    if (needs.length === 0) return null;
    return (
      <TodaySection id="needs" label={t('superStage.member.panel.needsYou')}
        aside={needs.length > NEEDS_YOU_ROWS ? (
          <button type="button" className="member-sec-link" data-testid="member-needs-all" onClick={() => setMemberTab(member, 'tasks')}>
            {t('superStage.member.panel.allN').replace('{n}', String(needs.length))} ›
          </button>
        ) : undefined}>
        {draw(needs.slice(0, NEEDS_YOU_ROWS))}
      </TodaySection>
    );
  }
  if (!tasks) return null;
  if (rows.length === 0) return <p className="mcb-muted member-sec-state member-tab-empty" data-testid="member-tasks-empty">{t('superStage.member.panel.tasksNone')}</p>;
  return (
    <>
      {(['needs', 'active', 'planned'] as const).map((g) => groups[g].length > 0 && (
        <TodaySection key={g} id={`tasks-${g}`} label={t(`superStage.member.panel.group.${g}`)} count={groups[g].length}>
          {draw(groups[g])}
        </TodaySection>
      ))}
    </>
  );
}


/**
 * The profile's tabs under the head, each with what it holds when that is a count (Tasks: its open
 * tasks, Routines: its routines). Arrow keys move between them (the WAI tabs pattern). The tabs
 * are the place's (C4): the Global team's general chat shows Overview and Profile, no counts.
 * A tab change away from a form with unsaved text asks first (Decision 4: it replaces the form).
 */
export function MemberTabBar({ slug, member, tab, waiting = 0, place = 'project' }: { slug: string; member: string; tab: MemberTab; waiting?: number; place?: MemberPlace }) {
  const { t } = useI18n();
  const edit = useMemberEdit();
  const tabs = memberTabsOf(place);
  const list = useTaskList();
  const statusModel = useStatusModel();
  const tasks = useMemo(() => (list.data ? memberTasks(list.data, slug, (s) => statusModel.isTerminal(s)).filter((r) => r.open).length : null), [list.data, slug, statusModel]);
  const routines = useMemberRoutineCount(slug);
  const learned = useLearnedCount(slug);
  const counts: Partial<Record<MemberTab, number | null>> = place === 'global' ? { learned } : { tasks, routines, learned };
  const go = async (next: MemberTab): Promise<boolean> => {
    const cur = edit?.current();
    if (edit && cur && cur.target.slug === slug && tabOfSection(cur.target.section) !== next && !(await edit.guardAway())) return false;
    setMemberTab(member, next);
    return true;
  };
  const move = (dir: 1 | -1) => {
    const i = Math.max(0, tabs.indexOf(tab));
    const next = tabs[(i + dir + tabs.length) % tabs.length];
    void go(next).then((ok) => {
      if (ok) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="member-tab-${next}"]`)?.focus());
    });
  };
  return (
    <div className="member-tabs" role="tablist" aria-label={t('superStage.member.panel.tabsLabel')} data-testid="member-tabs" data-place={place}
      onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); move(1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); } }}>
      {tabs.map((k) => {
        const n = counts[k];
        return (
          <button key={k} type="button" role="tab" className="member-tab" data-testid={`member-tab-${k}`} id={`member-tab-${k}`} aria-controls="member-tabpanel"
            aria-selected={tab === k} tabIndex={tab === k ? 0 : -1} onClick={() => { void go(k); }}>
            {t(`superStage.member.panel.tab.${k}`)}
            {typeof n === 'number' && n > 0 && <span className="member-tab-n">{n}</span>}
            {/* Waiting on you lives on Overview: from another tab a dot says a question waits there. */}
            {k === 'overview' && tab !== 'overview' && waiting > 0 && (
              <span className="member-tab-dot" data-testid="member-tab-waiting" role="img" aria-label={t('superStage.member.panel.waitingHere')} />
            )}
          </button>
        );
      })}
    </div>
  );
}

/** The tab the panel shows: the stored one when the place has it, else Overview. */
export function shownTab(tab: MemberTab, place: MemberPlace = 'project'): MemberTab {
  // Files and media (Overview's full view) is open in every place, never a tab of the bar.
  if (tab === 'files') return 'files';
  return memberTabsOf(place).includes(tab) || MEMBER_SUBPAGES.includes(tab) ? tab : 'overview';
}

/**
 * The member's slots in SuperAgenda's column. `live`: a chat is open (otherwise the panel is the
 * head and Profile only: an off, unapproved, opening or unreachable member, no tabs, so its
 * approval card is reachable). On Overview the agenda draws its own Waiting on you / Working /
 * Up next with `afterWork` after them; any other tab replaces the agenda's lists with `only`.
 */
export function memberPanelSlots(info: MemberStageInfo & { spawn: { model: string; effort: string } }, live: boolean, stored: MemberTab, waiting = 0): {
  head: ReactNode; beforeWork?: ReactNode; afterWork: ReactNode; extra: ReactNode; only?: ReactNode;
} {
  const member = memberKey(info.vault, info.slug);
  const place = info.place ?? 'project';
  const tab = shownTab(stored, place);
  const head = <MemberPanelHead info={info} spawn={info.spawn} />;
  if (!live) return { head, afterWork: null, extra: info.profile ?? info.card?.('instructions', 'section') ?? null };
  const withTabs = <>{head}<MemberTabBar slug={info.slug} member={member} tab={tab} waiting={waiting} place={place} /></>;
  const tasks = (mode: 'overview' | 'all') => (
    <MemberPanelTasks slug={info.slug} member={member} selected={info.task} onPick={(task) => info.onTask(task)} mode={mode} />
  );
  const panel = (body: ReactNode) => <div role="tabpanel" id="member-tabpanel" aria-labelledby={`member-tab-${tab}`} className="member-tabpanel" data-tab={tab}>{body}</div>;
  if (tab === 'files') {
    return { head: <FilesBackBar member={member} />, afterWork: null, extra: null, only: <MemberFilesView slug={info.slug} onTask={(task) => info.onTask(task)} /> };
  }
  if (tab === 'tasks') return { head: withTabs, afterWork: null, extra: null, only: panel(tasks('all')) };
  if (tab === 'routines') return { head: withTabs, afterWork: null, extra: null, only: panel(info.routines ?? info.card?.('routines', 'section')) };
  if (tab === 'learned') return { head: withTabs, afterWork: null, extra: null, only: panel(info.learned ?? null) };
  if (tab === 'profile') return { head: withTabs, afterWork: null, extra: null, only: panel(info.profile ?? info.card?.('instructions', 'section')) };
  return {
    head: withTabs,
    // Overview answers his questions in order (plan uye-profil A): is it doing its job well (the
    // goal), what it does now and next (the agenda's own lists), what needs him, its recent jobs,
    // then a line to leave it a note.
    beforeWork: info.card?.('scorecard', 'goal'),
    afterWork: <>{place !== 'global' && tasks('overview')}<MemberFilesRow slug={info.slug} member={member} onTask={(task) => info.onTask(task)} />{info.card?.('scorecard', 'section')}</>,
    extra: info.card?.('scorecard', 'notebox'),
  };
}
