import { memo, useEffect, useState } from 'react';
import { summarizeToolRun } from '../chat/chatEntities';
import { ToolCard } from '../chat/ToolCard';
import { Orb } from '../../core/Orb';
import { BrowserSlot } from '../chat/browserHost';
import { ThinkingBlock } from '../chat/TranscriptItem';
import { liveLabel, sameLine, stepChanges, stepFailed, stepPhrase, stepsDuration, turnClock } from './superSteps';
import { useI18n } from '../../../context/I18nContext';
import { pollMs } from '../../../lib/windowActivity';
import type { ChatThinkingItem, ChatToolItem } from '../chatSession';

/** What a line folds: its tool steps, and (plain Chat only) the written thinking between them. */
export type StepLineItem = ChatToolItem | ChatThinkingItem;

/**
 * The Super Agent's tool steps as ONE quiet line (owner 2026-11-06, draft option A).
 *
 * In the Super view a turn's steps are mostly `dreamcontext` calls, and those break the plain
 * Chat's grouping on purpose, so a routine turn stacked seven cards above a two-line answer.
 * Here the whole stretch is one fixed-height line instead: while it runs, a small breathing orb and the
 * step in hand in plain words; once it lands, a grey chip ("7 steps · 61 s") that opens the
 * same rows the plain Chat draws, and closes them again.
 *
 * A step that failed folds like any other (owner 2026-11-14, "kırmızı hata çubukları neden
 * gürültü yaratıyor"): it is counted on the chip and its red row shows when the line is open,
 * never as a standalone row under it. A permission the owner has to answer stays its own card
 * below the transcript; the line only says it is waiting. The line's height never changes while
 * it runs.
 *
 * In the Super view, once the answer is written the line goes away entirely (owner 2026-11-06,
 * second look): only the answer stays (`hidden`). The plain Chat uses the same line (owner
 * 2026-11-28, "bu olabilir") and keeps the landed chip: there the steps are development work
 * worth opening later. On the chip, what the stretch CHANGED in the brain is named
 * (`stepChanges`), so a write is never hidden in the fold.
 *
 * While it runs the line also carries the turn's elapsed time at its end, and in the gap between
 * steps it reads "Thinking" (owner 2026-11-07): the separate "Working… 28s" pill that used to pop
 * in under it, and make the chat jump a row each time, is not drawn in the Super view.
 */

/** Seconds since `startedAt` (or since mount, when the turn was already running on attach). */
function useTurnClock(startedAt: number | undefined, live: boolean): number {
  const [base] = useState(() => startedAt ?? Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, pollMs(1000));
    return () => clearInterval(timer);
  }, [live]);
  return Math.max(0, now - (startedAt ?? base));
}

/**
 * The live line with no steps under it yet: the start of a turn, or the thinking after an answer
 * piece. The same 24px shape as a live `SuperStepsLine`, so when the first step arrives the one
 * line simply changes its words, and the chat does not move.
 */
function SuperLiveLineInner({ label, startedAt }: { label?: string; startedAt?: number }) {
  const { t } = useI18n();
  const elapsed = useTurnClock(startedAt, true);
  const text = label ?? t('super.steps.thinking');
  return (
    <div className="super-steps" data-testid="super-live-line" data-live role="status" aria-live="polite" aria-label={text}>
      <span className="super-steps-line super-steps-line--static">
        <Orb className="super-steps-orb" />
        <span className="super-steps-now">{text}</span>
        <span className="super-steps-time" aria-hidden><span className="super-steps-sep">· </span>{turnClock(elapsed, t)}</span>
      </span>
    </div>
  );
}

export const SuperLiveLine = memo(SuperLiveLineInner);

function SuperStepsLineInner({
  items, stillAccruing, waiting = false, onOpenFile, replyGroup, hidden = false, startedAt, openedSteps,
}: {
  /** The steps under a line he opened, shared by the chat's lines: when the late history takes only
   *  the first of them, the line drawn for the rest starts open too. */
  openedSteps?: Set<string>;
  /** When the turn began (`conv.turnStartedAt`): the live line's clock counts from here. */
  startedAt?: number;
  /** Landed and put away behind its answer (ChatPane decides): nothing shows, a failed step
   *  included. There is no way back to the rows (owner 2026-11-08). */
  hidden?: boolean;
  items: StepLineItem[];
  /** The tail of a turn that has not spoken yet (see `toolRunPhase`). */
  stillAccruing: boolean;
  /** A permission card for this turn is waiting on the owner. */
  waiting?: boolean;
  onOpenFile: (path: string) => void;
  replyGroup?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(() => !!openedSteps && items.some((i) => openedSteps.has(i.id)));
  useEffect(() => {
    if (open) for (const i of items) openedSteps?.add(i.id);
  }, [open, items, openedSteps]);
  const toggle = () => {
    if (open) for (const i of items) openedSteps?.delete(i.id);
    setOpen(!open);
  };
  // Only the turn's own tail counts: a landed run with an orphaned "running" step never ticks.
  const elapsed = useTurnClock(startedAt, stillAccruing && !hidden);
  // Put away behind its answer: nothing of the line shows, a failed step included. A failure is
  // never its own red row here (owner 2026-11-14); it lives in the fold, counted on the chip.
  if (hidden) return null;

  const tools = items.filter((i): i is ChatToolItem => i.kind === 'tool');
  const live = stillAccruing || tools.some((i) => i.status === 'running');
  const steps = tools.filter((i) => !stepPhrase(i).quiet);
  const failed = tools.filter(stepFailed);
  const summary = summarizeToolRun(tools);
  const changes = live ? [] : stepChanges(tools);

  const count = t(steps.length === 1 ? 'super.steps.one' : 'super.steps.many').replace('{n}', String(steps.length));
  const parts = [count];
  if (!live && summary.durationMs != null) parts.push(stepsDuration(summary.durationMs, t));
  const label = live ? liveLabel(tools, waiting, t) : parts.join(' · ');
  const failedText = failed.length
    ? t(failed.length === 1 ? 'super.steps.failedOne' : 'super.steps.failedMany').replace('{n}', String(failed.length))
    : '';

  return (
    <div
      className="super-steps"
      data-testid="super-steps"
      data-live={live || undefined}
      data-open={open || undefined}
      data-waiting={(live && waiting) || undefined}
      data-reply-grp={replyGroup}
    >
      <button
        type="button"
        className="super-steps-line"
        aria-expanded={open}
        aria-label={live ? `${label} · ${count}` : [label, ...changes, ...(failedText ? [failedText] : [])].join(' · ')}
        onClick={toggle}
        data-testid="super-steps-line"
      >
        {live ? (
          <>
            {/* Waiting on the owner keeps the still warning ring: the orb says work is moving. */}
            {waiting ? <span className="super-steps-ring" aria-hidden /> : <Orb className="super-steps-orb" />}
            <span className="super-steps-now">{label}</span>
            <span className="super-steps-count">· {steps.length}</span>
            {stillAccruing && <span className="super-steps-time" aria-hidden><span className="super-steps-sep">· </span>{turnClock(elapsed, t)}</span>}
          </>
        ) : (
          <>
            <span className="super-steps-pill-text">{label}</span>
            {/* The brain's changes may be cut short (an ellipsis, the whole list on hover); the
                count, the time and the failures never are. */}
            {changes.length > 0 && (
              <span className="super-steps-changes" title={changes.join(' · ')} data-testid="super-steps-changes">
                · {changes.join(' · ')}
              </span>
            )}
            {failedText && <span className="super-steps-failed">· {failedText}</span>}
          </>
        )}
        <span className="super-steps-caret" aria-hidden>{open ? '▾' : '▸'}</span>
      </button>
      {!open && <BrowserSlot ids={items.map((i) => i.id)} />}
      {open ? (
        <div className="super-steps-rows" data-testid="super-steps-rows">
          {items.map((item) => (item.kind === 'thinking'
            ? <ThinkingBlock key={item.id} item={item} stretch={{ actor: 'lead', stretch: 'follow' }} />
            : <ToolCard key={item.id} item={item} onOpenFile={onOpenFile} actor="lead" stretch="follow" />))}
        </div>
      ) : null}
    </div>
  );
}

export const SuperStepsLine = memo(SuperStepsLineInner, sameLine);
