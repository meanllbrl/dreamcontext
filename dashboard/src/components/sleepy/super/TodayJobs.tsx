import { useEffect, useReducer, useRef, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import type { RunningRow } from '../../../lib/superTypes';
import type { ChatItem, ChatSession } from '../chatSession';
import { jobProgress, sameProgressItems, type JobProgress } from './jobSteps';
import { pollMs } from '../../../lib/windowActivity';
import type { AgentFace } from '../../../../../src/lib/agents/figure.js';
import { AgentAvatar } from '../../agents/AgentAvatar';
import type { TerminalRowItem } from './TerminalsRow';
import { Orb } from '../../core/Orb';
import { RowGutter } from './AgendaRow';
import { PhoneMessageMenu, usePhoneMessageGestures } from '../chat/PhoneMessageActions';
import { phoneRowMenu } from './agendaGroups';

/**
 * Today's running jobs (Yön 2, round 4 frames `yon2-main`, `yon2-agenda`, `yon2-dogus-*`): one
 * flat row per job, never a card. The life is in the motion, not in a box: a blue ring filling
 * as the job's own to-do list does (spinning when it has none), a breathing dot in it, and the
 * step in hand shimmering in grey under the name. A press opens its steps under the row (done
 * struck, running spinning, next empty: the Claude Code to-do list); "Aç" (or a double press)
 * opens the job's own live chat in the right panel. A job born in the last moments wears a
 * fading blue trace and reads "Başlıyor…" until its first step.
 */
export interface TodayJob {
  sid: string;
  title: string;
  startedAt: number;
  /** Its live chat in this window, when it has one (its steps and ring are read from it). */
  session?: ChatSession;
  /** The record's one-line brief: the line before the job has said anything. */
  brief?: string;
  /** It waits on the owner (a question, a permission): the row says so instead of a step. */
  asking?: boolean;
  /** What it waits on, in plain words, when the row can say more than "waiting on your answer"
   *  (a command the safety check stopped). */
  askLine?: string;
  /** The task it works on: agents on one task are one piece of work. */
  task?: string;
  /** An AI Team member's job (C9, frame c1): its photo is the mark and its name leads the line. */
  member?: TodayMember;
  /** A member job's latest line (it has no chat in this window). */
  lastLine?: string;
  /** A member job asking the Super (not him): the line says so, in gray. */
  asksSuper?: boolean;
  /** The step only the server knows (`runningStep`): its check waits in line, its own background
   *  work still runs, or it has not started and says behind what. */
  step?: { line: string; waits?: boolean };
  /** The stage card its ↩ names when no agenda row does (C3): a loose job's chat card, a
   *  member's team card. Filled in one place, where SuperSurface builds the jobs. */
  cardId?: string;
}

/** The grey line of a running row's `step`, or nothing (its own words say what it does). */
export function runningStep(r: Pick<RunningRow, 'step' | 'behind'>, t: (k: string) => string): TodayJob['step'] {
  if (r.step === 'queue') return { line: t('super.today.inQueue') };
  if (r.step === 'background') return { line: t('super.today.inBackground') };
  if (r.step === 'waits') return { line: r.behind ? t('super.today.waitsBehind').replace('{title}', () => r.behind!) : t('super.today.waitsTurn'), waits: true };
  return undefined;
}

/** A running row that is no child of the window's own (a thread run, a message), or any row on the
 *  phone, as a Working row. */
export function runningJob(r: RunningRow, t: (k: string) => string, asking = false): TodayJob {
  const step = runningStep(r, t);
  return { sid: r.key, title: r.title, startedAt: r.startedAt, asking, ...(r.lastLine ? { lastLine: r.lastLine } : {}), ...(step ? { step } : {}) };
}

/** What a working row says, the first that holds. */
export function jobLine(job: Pick<TodayJob, 'asking' | 'askLine' | 'asksSuper' | 'step' | 'lastLine' | 'brief'>, born: boolean, now: string | null | undefined, t: (k: string) => string): string {
  if (job.asking) return job.askLine ?? t('super.today.asking');
  if (job.asksSuper) return t('super.today.asksSuper');
  if (job.step) return job.step.line;
  return born ? t('super.today.starting') : now || job.lastLine || job.brief || t('super.steps.working');
}

/** ↩ on a job row (C1): the word it reads and what it stages. Absent = no ↩ on that row. */
export interface JobAsk { verb: 'answer' | 'write'; onAsk: () => void }

/** Who an AI Team row belongs to, as the roster draws them. */
export interface TodayMember { slug: string; name: string; hasPhoto: boolean; face?: AgentFace | null }

/** A member's photo with its state dot: green ring running, pink dot asking him, gray dot finished. */
export function MemberMark({ member, state }: { member: TodayMember; state: 'running' | 'asking' | 'done' }) {
  return (
    <span className="today-member-mark" data-state={state} data-testid="today-member-mark">
      <AgentAvatar of="agent" slug={member.slug} title={member.name} hasPhoto={member.hasPhoto} face={member.face} size={20} />
      {state !== 'running' && <span className="today-member-dot" aria-hidden />}
    </span>
  );
}

/** "Step 3 of 5" and a thin green bar: shown when the job keeps a to-do list. */
function StepBar({ step, progress }: { step: { n: number; of: number }; progress: number | null }) {
  const { t } = useI18n();
  return (
    <span className="today-stepbar" data-testid="today-stepbar">
      <span className="today-stepbar-track" aria-hidden><span className="today-stepbar-fill" style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} /></span>
      <span className="today-stepbar-n">{t('super.today.stepOf').replace('{n}', String(step.n)).replace('{m}', String(step.of))}</span>
    </span>
  );
}

/** A member's job that ended today (Done today): its photo with a gray dot, its brief, "<name> · finished". */
export function MemberDoneRow({ member, brief, failed, onOpen }: { member: TodayMember; brief: string; failed?: boolean; onOpen?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="today-job" data-testid="today-member-done" data-member={member.slug}>
      <button type="button" className="today-job-btn" onClick={onOpen} disabled={!onOpen}>
        <span className="today-mark"><MemberMark member={member} state="done" /></span>
        <span className="today-name">{brief}</span>
        <span className="today-time" />
        <span className="today-line">{member.name} · {t(failed ? 'super.today.failed' : 'super.today.finished')}</span>
      </button>
    </div>
  );
}

/** Born this recently, a row wears its trace. */
export const BORN_MS = 6000;

/** The job's progress, live (one subscription per row). The row redraws when its steps change, not
 *  on every token its chat streams. */
function useSessionProgress(session: ChatSession | undefined): JobProgress | null {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const read = useRef<{ items: readonly ChatItem[]; progress: JobProgress } | null>(null);
  useEffect(() => (session ? session.subscribe(() => {
    if (!read.current || !sameProgressItems(read.current.items, session.getModel().items)) bump();
  }) : undefined), [session]);
  if (!session) return null;
  const items = session.getModel().items;
  if (!read.current || !sameProgressItems(read.current.items, items)) read.current = { items, progress: jobProgress(items) };
  return read.current.progress;
}

/**
 * What a running row wears as its mark (owner 26 Nov: "one row spins, the others look stopped").
 * Every row that is really working wears the SAME live orb: it never depends on whether the job
 * keeps a to-do list (that is the "Step 3 of 5" bar's job) or on how young the row is. The only
 * other marks are a question dot (it waits on the owner) and a member's photo.
 */
export type JobMarkKind = 'live' | 'ask' | 'member';
export function jobMarkKind(job: { asking?: boolean; member?: unknown }): JobMarkKind {
  if (job.member) return 'member';
  return job.asking ? 'ask' : 'live';
}

/** The live mark: the orb (baked frame strip, one CSS transform; no timer, no per-row cost). */
export function JobRing({ small }: { small?: boolean }) {
  return <Orb className={small ? 'today-orb today-orb--sm' : 'today-orb'} />;
}

function elapsed(ms: number, t: (k: string) => string): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return t('super.today.lessThanMinute');
  if (m < 60) return t('super.today.minutes').replace('{n}', String(m));
  return t('super.today.hours').replace('{n}', String(Math.floor(m / 60)));
}

function JobRow({ job, title, now, open, onToggle, onOpen, canOpen, ask, touch = false }: {
  job: TodayJob; title?: string; now: number; open: boolean; onToggle: () => void; onOpen?: () => void; canOpen: boolean; ask?: JobAsk;
  /** The phone's sheet (telefon-ajanda-duzen C1): no gutter; the time joins the grey line; a long
   *  press offers Open its chat (no swipe: a job row has nothing the phone can write about). */
  touch?: boolean;
}) {
  const { t } = useI18n();
  const menu = touch ? phoneRowMenu({ job: { canOpen: canOpen && !!onOpen } }) : [];
  const gestures = usePhoneMessageGestures({ enabled: menu.length > 0, pressOk: '.today-job-btn' });
  const prog = useSessionProgress(job.session);
  const born = now - job.startedAt < BORN_MS && !prog?.now && !job.member;
  const said = jobLine(job, born, prog?.now, t);
  const quiet = job.asksSuper || (job.step?.waits && !job.asking);
  const line = job.member ? `${job.member.name} · ${said}` : said;
  const steps = prog?.steps ?? [];
  const name = title ?? job.title;
  const mark = job.member
    ? <MemberMark member={job.member} state={job.asking ? 'asking' : 'running'} />
    : jobMarkKind(job) === 'ask' ? <span className="today-ask-dot" aria-hidden /> : <JobRing />;
  // A press opens the agent's live chat in the panel (owner 25 Nov); with no chat in this window
  // it opens the steps instead. The steps have their own small toggle.
  const press = canOpen && onOpen ? onOpen : steps.length ? onToggle : undefined;
  const time = born ? t('super.today.now') : elapsed(now - job.startedAt, t);
  const lineEl = (
    <span className="today-line" data-live={job.asking || quiet ? undefined : 'true'} data-quiet={quiet ? 'true' : undefined}>
      {touch ? <><span>{line}</span><span className="today-time">{time}</span></> : line}
    </span>
  );
  return (
    <div className="today-job" data-testid="today-job" data-sid={job.sid} data-member={job.member?.slug} data-open={open ? 'true' : undefined} data-born={born ? 'true' : undefined} data-asking={job.asking ? 'true' : undefined}
      data-touch={touch ? 'true' : undefined} {...gestures.rowProps}>
      <button type="button" className="today-job-btn" onClick={press}>
        <span className="today-mark">{mark}</span>
        <span className="today-name">{name}</span>
        {lineEl}
        {prog?.step && !job.asking && <StepBar step={prog.step} progress={prog.progress} />}
      </button>
      {touch && gestures.open && (
        <PhoneMessageMenu
          testId="phone-agenda-menu"
          anchor={gestures.row.current}
          side="start"
          excerpt=""
          lift={(
            <div className="pg-agenda-lift" data-testid="phone-agenda-lift">
              <span className="today-mark">{mark}</span>
              <span className="pg-agenda-lift-tx"><span className="super-agenda-name">{name}</span>{lineEl}</span>
            </div>
          )}
          actions={menu.map(() => ({ key: 'openChat', label: t('phone.agenda.openChat'), icon: 'chats' as const, run: () => onOpen?.() }))}
          onClose={() => gestures.setOpen(false)}
        />
      )}
      {/* The time, ↩ in its place on hover, and Steps under it (D3: nothing covers the title). */}
      {!touch && <RowGutter
        time={born ? t('super.today.now') : elapsed(now - job.startedAt, t)}
        ask={ask ? { verb: ask.verb, onAsk: ask.onAsk, testId: 'today-job-ask' } : undefined}
        strip={steps.length > 0 ? [{ key: 'steps', icon: 'steps', label: t('super.today.stepsTitle'), testId: 'today-job-steps-toggle', onClick: onToggle, expanded: open }] : undefined}
      />}
      {open && steps.length > 0 && (
        <ol className="today-steps" data-testid="today-job-steps">
          {steps.map((s, i) => (
            <li key={i} className="today-step" data-state={s.state}>
              <span className="today-step-mark" aria-hidden />
              <span className="today-step-text" data-live={s.state === 'now' ? 'true' : undefined}>{s.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** One of several agents under a line: its name, live state and time, one indented row. */
function AgentSubRow({ job, now, onOpen, canOpen }: { job: TodayJob; now: number; onOpen: () => void; canOpen: boolean }) {
  const { t } = useI18n();
  const prog = useSessionProgress(job.session);
  const born = now - job.startedAt < BORN_MS && !prog?.now;
  const line = jobLine(job, born, prog?.now, t);
  return (
    <button type="button" className="today-agent" data-testid="today-agent" data-sid={job.sid} data-asking={job.asking ? 'true' : undefined} onClick={canOpen ? onOpen : undefined}>
      <span className="today-mark">{jobMarkKind(job) === 'ask' ? <span className="today-ask-dot" aria-hidden /> : <JobRing small />}</span>
      <span className="today-agent-name" title={job.title}>{job.title}</span>
      <span className="today-agent-line" data-live={job.asking ? undefined : 'true'}>{line}</span>
      <span className="today-time">{born ? t('super.today.now') : elapsed(now - job.startedAt, t)}</span>
    </button>
  );
}

/**
 * One piece of work that an agenda line names (Today, option A): the line's words are the title,
 * its live agents are under it. One agent: its live state is the grey line under the title and a
 * press opens its chat. Two or more: "2 agents" and each agent on its own indented row.
 */
export function WorkRow({ title, jobs, canOpen, onOpen, askOf, touch = false }: {
  title: string; jobs: readonly TodayJob[]; canOpen: (sid: string) => boolean; onOpen: (sid: string) => void;
  /** ↩ for the single job, or (null) for the head of several: the line they work on. */
  askOf?: (job: TodayJob | null) => JobAsk | undefined;
  /** The phone's sheet: no gutter (JobRow's `touch`). */
  touch?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const now = useNow(jobs);
  if (jobs.length === 0) return null;
  if (jobs.length === 1) {
    const j = jobs[0];
    return <JobRow job={j} title={title} now={now} open={open} onToggle={() => setOpen((o) => !o)} canOpen={canOpen(j.sid)} onOpen={() => onOpen(j.sid)} ask={askOf?.(j)} touch={touch} />;
  }
  const started = Math.min(...jobs.map((j) => j.startedAt));
  const asking = jobs.some((j) => j.asking);
  return (
    <div className="today-job today-work" data-testid="today-work" data-asking={asking ? 'true' : undefined}>
      <div className="today-work-top">
        <div className="today-job-btn today-work-head">
          <span className="today-mark">{asking ? <span className="today-ask-dot" aria-hidden /> : <JobRing />}</span>
          <span className="today-name" title={title}>{title}</span>
          <span className="today-line">
            {touch
              ? <><span>{t('super.today.agents').replace('{n}', String(jobs.length))}</span><span className="today-time">{elapsed(now - started, t)}</span></>
              : t('super.today.agents').replace('{n}', String(jobs.length))}
          </span>
        </div>
        {!touch && <RowGutter time={elapsed(now - started, t)} ask={(() => { const a = askOf?.(null); return a ? { verb: a.verb, onAsk: a.onAsk, testId: 'today-job-ask' } : undefined; })()} />}
      </div>
      {[...jobs].sort((a, b) => b.startedAt - a.startedAt).map((j) => (
        <AgentSubRow key={j.sid} job={j} now={now} canOpen={canOpen(j.sid)} onOpen={() => onOpen(j.sid)} />
      ))}
    </div>
  );
}

/** The minute clock, and a quicker one while a row is newborn (its trace fades on time). */
function useNow(jobs: readonly TodayJob[]): number {
  const [now, setNow] = useState(() => Date.now());
  const young = jobs.some((j) => Date.now() - j.startedAt < BORN_MS);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, pollMs(young ? 1000 : 30_000));
    return () => window.clearInterval(id);
  }, [young]);
  return Math.max(now, Date.now());
}

/** The Working rows of jobs no agenda line names, newest first (a new job is born at the top). */
export function TodayJobs({ jobs, canOpen, onOpen, askOf, touch = false }: {
  jobs: readonly TodayJob[];
  canOpen: (sid: string) => boolean;
  onOpen: (sid: string) => void;
  askOf?: (job: TodayJob) => JobAsk | undefined;
  /** The phone's sheet: no gutter (JobRow's `touch`). */
  touch?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const now = useNow(jobs);
  const sorted = [...jobs].sort((a, b) => b.startedAt - a.startedAt);
  return (
    <>
      {sorted.map((j) => (
        <JobRow key={j.sid} job={j} now={now} open={open === j.sid}
          onToggle={() => setOpen((o) => (o === j.sid ? null : j.sid))}
          canOpen={canOpen(j.sid)} onOpen={() => onOpen(j.sid)} ask={askOf?.(j)} touch={touch} />
      ))}
    </>
  );
}

/** A terminal waiting on the owner's answer belongs to "Waiting on you", the rest to "Working". */
export const terminalAsks = (term: TerminalRowItem) => term.status === 'asking';

/**
 * The tabs a hand-over cannot adopt (terminals) on the page: on the stage they were the dock's
 * pills; here they are Working rows, so one waiting on the owner stays in sight and one click
 * takes him back to it (end review r1).
 */
export function TodayTerminals({ terminals, onOpen }: { terminals: readonly TerminalRowItem[]; onOpen: (sid: string) => void }) {
  const { t } = useI18n();
  return (
    <>
      {terminals.map((term) => {
        const asking = term.status === 'asking';
        const working = term.status === 'working';
        return (
          <div key={term.id} className="today-job" data-testid="today-terminal" data-asking={asking ? 'true' : undefined}>
            <button type="button" className="today-job-btn" title={t('super.terminals.open')} onClick={() => onOpen(term.id)}>
              <span className="today-mark today-term-glyph" aria-hidden>{term.kind === 'shell' ? '>_' : '◇'}</span>
              <span className="today-name" title={term.title}>{term.title}</span>
              <span className="today-time" />
              <span className="today-line">{asking ? t('super.today.asking') : working ? t('super.steps.working') : t('super.terminals.label')}</span>
            </button>
          </div>
        );
      })}
    </>
  );
}
