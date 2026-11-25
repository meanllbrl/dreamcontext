import { useEffect, useReducer, useState } from 'react';
import { useI18n } from '../../../context/I18nContext';
import type { ChatSession } from '../chatSession';
import { jobProgress, type JobProgress } from './jobSteps';
import { pollMs } from '../../../lib/windowActivity';
import type { TerminalRowItem } from './TerminalsRow';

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
}

/** Born this recently, a row wears its trace. */
export const BORN_MS = 6000;

/** Re-render on the session's changes (one subscription per row). */
function useSessionModel(session: ChatSession | undefined): JobProgress | null {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => (session ? session.subscribe(bump) : undefined), [session]);
  return session ? jobProgress(session.getModel().items) : null;
}

/** The ring: filled by `progress` (0..1), or a spinning arc when it is unknown. 16 px. */
export function JobRing({ progress, born }: { progress: number | null; born?: boolean }) {
  const r = 6.25;
  const c = 2 * Math.PI * r;
  const p = progress === null ? 0.28 : Math.max(0.06, Math.min(1, progress));
  return (
    <svg className="today-ring" data-spin={progress === null || born ? 'true' : undefined} data-born={born ? 'true' : undefined} width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle className="today-ring-track" cx="8" cy="8" r={r} fill="none" strokeWidth="1.75" />
      {!born && <circle className="today-ring-fill" cx="8" cy="8" r={r} fill="none" strokeWidth="1.75" strokeLinecap="round" strokeDasharray={`${p * c} ${c}`} transform="rotate(-90 8 8)" />}
      <circle className="today-ring-dot" cx="8" cy="8" r="2.25" />
    </svg>
  );
}

function elapsed(ms: number, t: (k: string) => string): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return t('super.today.lessThanMinute');
  if (m < 60) return t('super.today.minutes').replace('{n}', String(m));
  return t('super.today.hours').replace('{n}', String(Math.floor(m / 60)));
}

function JobRow({ job, now, open, onToggle, onOpen, canOpen }: {
  job: TodayJob; now: number; open: boolean; onToggle: () => void; onOpen?: () => void; canOpen: boolean;
}) {
  const { t } = useI18n();
  const prog = useSessionModel(job.session);
  const born = now - job.startedAt < BORN_MS && !prog?.now;
  const line = job.asking ? t('super.today.asking') : born ? t('super.today.starting') : prog?.now || job.brief || t('super.steps.working');
  const steps = prog?.steps ?? [];
  return (
    <div className="today-job" data-testid="today-job" data-sid={job.sid} data-open={open ? 'true' : undefined} data-born={born ? 'true' : undefined} data-asking={job.asking ? 'true' : undefined}>
      <button
        type="button"
        className="today-job-btn"
        aria-expanded={steps.length ? open : undefined}
        onClick={onToggle}
        onDoubleClick={canOpen && onOpen ? (e) => { e.preventDefault(); onOpen(); } : undefined}
      >
        <span className="today-mark"><JobRing progress={prog?.progress ?? null} born={born} /></span>
        <span className="today-name" title={job.title}>{job.title}</span>
        <span className="today-time">{born ? t('super.today.now') : elapsed(now - job.startedAt, t)}</span>
        <span className="today-line" data-live={job.asking ? undefined : 'true'}>{line}</span>
      </button>
      {canOpen && onOpen && (
        <button type="button" className="today-open" data-testid="today-job-open" title={t('super.today.openTitle')} onClick={onOpen}>
          {t('super.today.open')}
        </button>
      )}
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

/** The Working rows, newest first (a new job is born at the top). */
export function TodayJobs({ jobs, canOpen, onOpen }: {
  jobs: readonly TodayJob[];
  canOpen: (sid: string) => boolean;
  onOpen: (sid: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  // The minute clock, and a quicker one while a row is newborn (its trace fades on time).
  const [now, setNow] = useState(() => Date.now());
  const young = jobs.some((j) => Date.now() - j.startedAt < BORN_MS);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, pollMs(young ? 1000 : 30_000));
    return () => window.clearInterval(id);
  }, [young]);
  const sorted = [...jobs].sort((a, b) => b.startedAt - a.startedAt);
  return (
    <>
      {sorted.map((j) => (
        <JobRow key={j.sid} job={j} now={Math.max(now, Date.now())} open={open === j.sid}
          onToggle={() => setOpen((o) => (o === j.sid ? null : j.sid))}
          canOpen={canOpen(j.sid)} onOpen={() => onOpen(j.sid)} />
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
