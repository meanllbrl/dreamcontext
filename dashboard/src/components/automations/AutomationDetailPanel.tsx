import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutomationPattern, AutomationRunEvent, AutomationSummary } from '../../hooks/useAutomations';
import {
  useAutomation,
  useAutomationFlow,
  useAutomationSession,
} from '../../hooks/useAutomations';
import { openAutomationRunChat, openTrainChat, runChatUnavailableReason } from '../../lib/automationRunChat';
import { useVault } from '../../context/VaultContext';
import { findRuntimeTool, isDefaultTool, isOpenRouterModel, toolLabel } from '../../lib/runtimeTools';
import { useI18n } from '../../context/I18nContext';
import { pushOverlay, popOverlay, isTopOverlay } from '../../lib/overlayStack';
import { useOverlayId } from '../../lib/useOverlayId';
import { AutomationFlowCanvas } from './AutomationFlowCanvas';
import { AgentAvatar } from '../agents/AgentAvatar';
import { AskBlock } from './AutomationCard';
import { useRoutineTargets } from '../../api/slack';
import { postPlaceName } from '../../lib/routinePlaces';
import './AutomationDetailPanel.css';

/** The review rows are English, like the rest of this panel. */
const POST_WORDS = { group: 'Telegram group {name}', groupId: 'Telegram group {id}', channel: 'Slack #{name}', channelId: 'Slack channel {id}' };

/**
 * AutomationDetailPanel — the modal that opens when you click an automation
 * card. The flow diagram (D4) is the PRIMARY visual — what this automation
 * DOES, drawn — with the prompt demoted to a collapsed disclosure beneath it.
 * Three other things live here that don't fit on a dense card: the
 * never-approved full-field review (D-A path 3 — the only approval path that
 * still has a UI screen; mirrors the CLI's `approve` — see its comment: the
 * registry stores only a sha256, never prior field values, so this is a
 * complete review every time, not an old-vs-new diff), the orphaned-run
 * warning with the exact `kill` command, and the bounded run history.
 */

interface Props {
  summary: AutomationSummary;
  /** Kept on the contract, unread by this panel: it no longer starts runs (the
   *  "Run now" button is gone — an agent is called from its thread), and a
   *  caller that already tracks the running slug should not have to learn that. */
  runningSlug?: string | null;
  /** D5: skip straight to the newest run's chat hand-off instead of the
   *  history list — set when the panel was opened from a card's own "open
   *  chat" button rather than a plain card click. See `RunHandoff` below,
   *  which this only fast-forwards into; it does not duplicate its logic. */
  autoOpenLatestRun?: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
  /** Open the Edit dialog for this agent. Optional so a caller that has no
   *  dialog to open simply shows no button, rather than one that does nothing. */
  onEdit?: (slug: string) => void;
}

function fmtWhen(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

/** The plain-English word for a run's status. The engine's own vocabulary
 *  (`awaiting-review`, `ok`) is written for the runner's log, not for a human
 *  scanning what their automation has been doing. */
const HISTORY_WORD: Record<string, string> = {
  ok: 'Completed',
  failed: 'Failed',
  timeout: 'Timed out',
  blocked: 'Blocked — needs approval',
  deferred: 'Deferred — sleep was running',
  orphaned: 'Orphaned — a process was still alive',
  'awaiting-review': 'Stopped to ask you',
  'awaiting-approval': 'Stopped to ask about a manifest change',
  'condition-false': 'Condition not met — the agent did not wake',
  unclear: 'Result unclear — it did not say whether the job worked',
};

/**
 * One run in the history.
 *
 * SHAPE, AND WHY IT CHANGED. This was a single wrapping line of eight
 * competing spans — dot, timestamp, raw status, duration, cost, denials, an
 * "open chat" pill, and a truncated error — all at 11-12px in a narrow rail.
 * Every one of them carried the same visual weight, so a failure and a healthy
 * run were distinguishable only by an 8px dot, and the error message — the
 * single most important string on a failed row — was clipped to whatever
 * space the telemetry left over.
 *
 * Now the outcome leads, in words. Telemetry drops to a secondary line and
 * appears only when it exists: a short-circuit has no duration, no cost and no
 * turns, and printing "0ms · $0.000" for one is telemetry theatre for a run
 * that never happened. An error gets its own full-width line and wraps.
 *
 * The whole row is the button when the run has a session, rather than a pill at
 * the end of it: a 60px target at the right edge of a rail is a target you miss,
 * and the row's own text is what the reader is aiming at anyway.
 */
function HistoryRow({
  event,
  runNumber,
  onOpenSession,
}: {
  event: AutomationRunEvent;
  runNumber: number;
  onOpenSession: (runNumber: number) => void;
}) {
  // A recorded session id is necessary but not sufficient: whether a transcript
  // actually landed is checked in `RunHandoff`, which is the only place that
  // knows. Its absence, though, IS sufficient to know there is nothing to open
  // — a blocked, deferred, orphaned or gate-refused run never reached a process.
  const openable = event.sessionId !== null;
  // Only render telemetry that means something. A short-circuit finalizes with
  // zeros across the board, and rendering them claims a run happened.
  const hasTelemetry = event.durationMs > 0 || event.costUsd !== null || event.numTurns !== null;

  // Spans, not divs: the openable variant wraps this in a <button>, and block
  // elements sit outside button's phrasing-content model. The classes already
  // carry the display, so this is a validity fix with no visual change.
  const body = (
    <>
      <span className="adp-history-line">
        <span className={`adp-history-dot adp-history-dot--${event.status}`} />
        <span className="adp-history-status">{HISTORY_WORD[event.status] ?? event.status}</span>
        <span className="adp-history-when">{fmtWhen(event.firedAt)}</span>
      </span>
      {hasTelemetry && (
        <span className="adp-history-sub">
          {event.durationMs > 0 && <span>{fmtDuration(event.durationMs)}</span>}
          {event.numTurns !== null && <span>{event.numTurns} turns</span>}
          {event.costUsd !== null && <span>${event.costUsd.toFixed(3)}</span>}
          {event.permissionDenials > 0 && (
            <span className="adp-history-denials" title="Permission denials during this run">
              ⚠ {event.permissionDenials}
            </span>
          )}
        </span>
      )}
      {event.error && <span className="adp-history-error">{event.error}</span>}
    </>
  );

  if (!openable) return <div className="adp-history-row">{body}</div>;
  return (
    <button
      type="button"
      className="adp-history-row adp-history-row--openable"
      onClick={() => onOpenSession(runNumber)}
      title="Reopen this run's conversation as a chat"
    >
      {body}
      <span className="adp-history-go" aria-hidden>→</span>
    </button>
  );
}

/** How many runs the rail shows before the rest go behind "show all". A rail is
 *  a glance surface — fifty rows in it is a scroll, not a history. */
const HISTORY_PREVIEW = 6;

/** The run list, newest first, capped with an honest expander. The hidden count
 *  is STATED rather than the list silently truncated: a rail that shows six of
 *  fifty and says nothing reads as "this automation has run six times". */
function RunHistory({
  history, onOpenSession,
}: {
  history: AutomationRunEvent[];
  onOpenSession: (runNumber: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? history : history.slice(0, HISTORY_PREVIEW);
  const hidden = history.length - shown.length;
  return (
    <>
      <div className="adp-history">
        {shown.map((event, i) => (
          // `i + 1` IS the run number: `history` is stored newest-first, which is
          // the same 1-based newest-first index `resolveRunSession` takes. Safe
          // under the cap because the cap only ever trims from the END.
          <HistoryRow
            key={`${event.firedAt}-${i}`}
            event={event}
            runNumber={i + 1}
            onOpenSession={onOpenSession}
          />
        ))}
      </div>
      {history.length > HISTORY_PREVIEW && (
        <button type="button" className="adp-history-more" onClick={() => setExpanded((e) => !e)}>
          {expanded ? 'Show fewer' : `Show ${hidden} older ${hidden === 1 ? 'run' : 'runs'}`}
        </button>
      )}
    </>
  );
}

/** What the automation has learned, newest lesson first. Shown read-only: the
 *  pattern is written by the runs themselves (`automations learn`), and a
 *  hand-edit here would silently diverge from what the next run reads. */
function PatternBlock({ pattern }: { pattern: AutomationPattern }) {
  const empty = !pattern.playbook && pattern.lessons.length === 0;
  if (empty) {
    return (
      <div className="adp-pattern-empty">
        Nothing learned yet. After a run finds something worth remembering, it records a line here
        and reads it back on every later run.
      </div>
    );
  }
  return (
    <div className="adp-pattern">
      {pattern.playbook && <pre className="adp-review-block adp-review-block--static">{pattern.playbook}</pre>}
      {pattern.lessons.length > 0 && (
        <ul className="adp-lessons">
          {pattern.lessons.map((l, i) => (
            <li key={`${l.date}-${i}`} className="adp-lesson">
              <span className="adp-lesson-date">{l.date}</span>
              <span className="adp-lesson-text">{l.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The run hand-off: pressing `session` on a run opens that run's conversation as a real
 * chat tab, and this is the two-second window in between.
 *
 * It used to be a flat, read-only list of turns and tool calls rendered right here, on the
 * reasoning that the question was "what did it do" and a scannable sequence answers that
 * faster than styled bubbles. That reasoning was answering too small a question. The run
 * IS a claude conversation, on disk, resumable — so the useful thing is not to describe it
 * but to REOPEN it, with a composer, where the agent that wrote the report can be asked
 * why. The drill-in could only ever be read; a chat can be continued.
 *
 * What this component still owns is the one check that must happen BEFORE any of that:
 * whether there is a transcript to resume at all. `--resume` against a missing one does not
 * fail loudly — the chat route falls back to `--session-id` and fresh-pins a new, empty
 * conversation under the same uuid — so a run whose transcript never landed (or was pruned)
 * must be refused here, with the reason, rather than opened into a blank chat.
 */
function RunHandoff({
  slug, automationTitle, runNumber, durationMs, onBack, onOpened,
}: {
  slug: string;
  automationTitle: string;
  runNumber: number;
  /** From the history row. The session response has no duration of its own — it reports
   *  what the CONVERSATION was, and how long the run took is the runner's measurement. */
  durationMs: number | null;
  onBack: () => void;
  onOpened: () => void;
}) {
  const { bus } = useVault();
  const { data: session, isLoading, isError } = useAutomationSession(slug, runNumber);
  /** One dispatch per hand-off. The query re-delivers its (cached) data on every render of
   *  this panel, and a second dispatch would ask the surface to reopen a tab it just
   *  opened — harmless there (it focuses), but it would also re-close this panel. */
  const sentRef = useRef(false);
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    if (!session || sentRef.current) return;
    // No longer gated on `pendingQuestionId`: a run that stopped to ask is precisely the
    // one whose chat you need to open, because that is where the question is answered now.
    const reason = runChatUnavailableReason(session);
    if (reason) { setRefused(reason); return; }
    sentRef.current = true;
    const accepted = openAutomationRunChat(bus, {
      slug,
      automationTitle,
      runNumber,
      sessionId: session.sessionId!,
      firedAt: session.firedAt,
      status: session.status,
      costUsd: session.costUsd,
      numTurns: session.numTurns,
      durationMs,
      outputPath: session.outputPath,
    });
    if (!accepted) {
      // No surface took it: not the desktop app, the CLI is missing, or Agents is switched
      // off in Settings. Say so — the alternative is a button that visibly does nothing.
      sentRef.current = false;
      setRefused('Chat could not take this — it needs the desktop app with the claude CLI, and Chat enabled in Settings.');
      return;
    }
    // The chat overlay is now the screen the user asked for; leaving this modal stacked
    // underneath it would mean closing two things to get back to the board.
    onOpened();
  }, [session, slug, automationTitle, runNumber, durationMs, onOpened]);

  return (
    <div className="adp-session">
      <div className="adp-session-head">
        <span className="adp-section-label">Run #{runNumber}</span>
        <span className="adp-spacer" />
        <span className="adp-close adp-close--sm" onClick={onBack} title="Back to history">✕</span>
      </div>
      {isLoading && <div className="adp-loading">Opening this run’s conversation…</div>}
      {isError && <div className="adp-session-empty">Could not read this run’s session.</div>}
      {refused && <div className="adp-session-empty">{refused}</div>}
      {session && !refused && !isLoading && (
        <div className="adp-session-meta">
          {session.toolCalls} tool calls
          {session.numTurns !== null && <> · {session.numTurns} turns</>}
          {session.costUsd !== null && <> · ${session.costUsd.toFixed(4)}</>}
        </div>
      )}
    </div>
  );
}

export function AutomationDetailPanel({ summary, autoOpenLatestRun, onClose, onToast, onEdit }: Props) {
  const detail = useAutomation(summary.slug);
  const flowResp = useAutomationFlow(summary.slug);
  const { t } = useI18n();
  const { bus } = useVault();
  const overlayId = useOverlayId('automation-detail-panel');
  /** Which run's session is open, 1-based newest-first. Null = the history list. */
  const [openSession, setOpenSession] = useState<number | null>(null);
  /** D5: fires at most once per mount — `autoOpenLatestRun` fast-forwards past
   *  the history list straight into `RunHandoff` for run #1 (newest). Guarded
   *  so navigating back to the list (`RunHandoff`'s onBack) never gets pulled
   *  straight back into the same run by a stale `true` prop. */
  const autoOpenedRef = useRef(false);

  useEffect(() => {
    pushOverlay(overlayId);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isTopOverlay(overlayId)) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        target.blur();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      popOverlay(overlayId);
    };
  }, [onClose, overlayId]);

  const automation = detail.data?.automation ?? null;
  // The live names of the groups and channels a `post:` names (ids until the read is in).
  // A member routine's channels are its member's own app's (slack-uye-botlari), else the Super's.
  const placesAgent = summary.agent && summary.agent !== summary.slug ? summary.agent : 'super';
  const places = useRoutineTargets((automation?.post?.length ?? 0) > 0, placesAgent);
  const approved = detail.data?.approved ?? summary.approved;
  const approvalReason = detail.data?.approvalReason ?? summary.approvalReason;
  const foreignRuns = detail.data?.foreignRuns ?? null;
  const cache = detail.data?.cache ?? null;
  // Already newest-first as stored: `recordRun` PREPENDS each event. The
  // `.reverse()` that used to be here was inverting it, so the panel showed the
  // oldest run at the top while its own comment claimed newest-first. The cache
  // is brain-synced (user/agent-editable JSON), so a malformed history must
  // degrade to empty rather than crash the panel.
  const history = Array.isArray(cache?.history) ? cache.history : [];

  // D5: skip the history list and land straight in `RunHandoff` for the
  // newest run (`1`, 1-based-newest-first — same numbering `HistoryRow` uses).
  useEffect(() => {
    if (!autoOpenLatestRun || autoOpenedRef.current) return;
    if (openSession !== null || history.length === 0) return;
    autoOpenedRef.current = true;
    setOpenSession(1);
  }, [autoOpenLatestRun, openSession, history.length]);

  // D-A: only `never-approved` (path 3) is a HARD block — a synced manifest
  // with no prior grant, refused short-circuit, no spawn ever.
  // `manifest-changed`/`payload-format-changed` (path 2) resolve BY running:
  // the next fire spawns a restricted, question-only session that asks about
  // the diff in its own chat.
  const neverApprovedBlock = !approved && approvalReason === 'never-approved';

  // `runDisabled` / `handleRun` USED to live here for a "Run now" button in the
  // head. Both are gone with it (owner, 2026-09-20): an agent is called by
  // mentioning it in its thread, and a second, differently-worded way to make
  // the same thing happen is the conversation the thread already is.
  // `runningSlug` is still a prop because the board owns it; this panel simply
  // no longer starts a run.

  /** The run's chat tab is open — dismiss this modal so the conversation is the screen.
   *  Stable identity: `RunHandoff` dispatches from an effect that depends on it, and a new
   *  closure per render would re-run that effect on every parent re-render. */
  const handleRunOpened = useCallback(() => {
    setOpenSession(null);
    onClose();
  }, [onClose]);

  // Train refuses when learning is off, in the same words `automations learn` refuses with:
  // the chat would end by writing a playbook that no run ever reads. `automation` is null
  // until the detail loads, and `learning` is known only from it.
  const trainRefusal = !automation
    ? 'Loading this agent’s settings…'
    : !automation.learning
      ? `Learning is off for this agent, so nothing would ever read this pattern. Set \`learning: true\` in automations/${summary.slug}.md, then re-approve.`
      : null;

  const handleTrain = () => {
    if (trainRefusal) { onToast(trainRefusal); return; }
    const accepted = openTrainChat(bus, {
      slug: summary.slug,
      automationTitle: automation?.title || summary.title,
    });
    if (!accepted) {
      onToast('Chat could not take this — it needs the desktop app with the claude CLI, and Chat enabled in Settings.');
      return;
    }
    // The Train Me chat is now the screen; same dismissal as a run's chat opening.
    handleRunOpened();
  };


  // D-A path 3 (never-approved) is the only one with review-then-approve UI
  // below — its copy still points there. Paths 2's two reasons (manifest-
  // changed / payload-format-changed) resolve by RUNNING, not by a button on
  // this screen: the next fire spawns a restricted session that asks about the
  // diff in its own chat, and answering "yes" there calls the same primitive
  // this screen's Approve button used to.
  const reasonCopy: Record<NonNullable<typeof approvalReason>, string> = {
    'never-approved': 'This automation has never been approved on this machine. Nothing will run until it is reviewed and approved below.',
    // Named a “Run now” button until that button was removed. The sentence has
    // to describe what a reader can still observe, so it now names the next run
    // itself rather than a control that is not on the screen.
    'manifest-changed': "This agent's manifest changed since it was last approved. Its next run will stop and ask about the change in its own chat session before doing anything else; answer there to re-approve it.",
    'payload-format-changed': 'The approval format itself changed — not a normal manifest edit, but still resolved the same way: the next run asks about it in its own chat session.',
    'not_owner': "This is a teammate's automation: it is read-only here and runs only on its owner's machine.",
  };

  return (
    <>
      <div className="adp-overlay" onClick={onClose} />
      <div className="adp-panel" role="dialog" aria-modal="true" aria-label={summary.title}>
        {/* The head is now the AGENT, not a badge rail: the same face, name and
            cadence the card shows, so opening a card does not land you on a
            screen that speaks a different language about the same thing. */}
        <div className="adp-head">
          <div className="adp-head-row">
            <AgentAvatar
              slug={summary.slug}
              title={summary.title}
              hasPhoto={summary.hasPhoto}
              size={44}
              version={cache?.lastRunAt ?? undefined}
            />
            <div className="adp-head-id">
              <div className="adp-title">{summary.title}</div>
              <div className="adp-slug">
                {summary.cadenceLabel}
                {summary.model && <> · {summary.model}</>}
                {summary.effort && <> · {summary.effort} effort</>}
              </div>
            </div>
            <span className="adp-spacer" />
            {/* Edit, reachable from here — the owner asked for it and the
                alternative was closing this panel to find the card again.
                "Run now" USED to sit in this slot and is deliberately gone:
                an agent is called by mentioning it in its thread, not by a
                button on a details screen (owner, 2026-09-20). */}
            {/* Train: a Train Me chat bound to this agent, whose confirmed result is the
                agent's own playbook. aria-disabled rather than `disabled`, so a click
                still explains itself: a disabled button fires nothing and shows its
                tooltip only in some shells. */}
            <button
              type="button"
              className="adp-edit"
              aria-disabled={trainRefusal !== null}
              title={trainRefusal ?? 'Teach this agent your taste through swipe and A/B cards; the result becomes its playbook.'}
              onClick={handleTrain}
            >
              Train
            </button>
            {onEdit && (
              <button type="button" className="adp-edit" onClick={() => onEdit(summary.slug)}>Edit</button>
            )}
            <span className="adp-close" onClick={onClose} title="Close (Esc)">✕</span>
          </div>
          <div className="adp-head-badges">
            {approved ? (
              <span className="auto-badge auto-badge--approved">approved</span>
            ) : neverApprovedBlock ? (
              <span className="auto-badge auto-badge--blocked">blocked — needs approval</span>
            ) : (
              <span className="auto-badge auto-badge--review">manifest changed — will ask</span>
            )}
            {cache?.status === 'orphaned' && <span className="auto-badge auto-badge--orphaned">orphaned run</span>}
            {!summary.enabled && <span className="auto-badge auto-badge--muted">paused</span>}
          </div>
        </div>

        <div className="adp-body">
          {/* The open question, in the run's own words, with the approval
              decision inline. It USED to sit on the member card; the owner's
              model is that an unanswered question is a message belonging in the
              channel as an unread, not stapled to an identity card. Until that
              channel ships (step 2), it lives here — one click from the card's
              status word, and never nowhere. First in the body because it is
              the only thing on this screen asking a human for something. */}
          {summary.pendingQuestion && (
            <div className="adp-ask">
              <AskBlock summary={summary} question={summary.pendingQuestion} onToast={onToast} />
            </div>
          )}
          {cache?.status === 'orphaned' && (
            <div className="adp-danger-banner">
              <span className="adp-danger-glyph">⚠</span>
              <div>
                <div className="adp-danger-title">A previous run's process group may still be alive</div>
                <div className="adp-danger-sub">
                  The tick that started it died before cleanup — this automation refuses to run again until the
                  orphan is cleared. There is no automatic reaper. From a terminal:
                </div>
                <code className="adp-danger-cmd">dreamcontext automations kill {summary.slug}</code>
              </div>
            </div>
          )}

          {!approved && approvalReason && (
            <div className="adp-warn-banner">
              <span className="adp-warn-glyph">⚠</span>
              <div className="adp-warn-sub">{reasonCopy[approvalReason]}</div>
            </div>
          )}

          {detail.isLoading ? (
            <div className="adp-loading">Loading…</div>
          ) : (
            <div className="adp-columns">
              <div className="adp-col-main">
                {/* D-A path 3 ONLY — the never-approved full-field review + Approve
                    button. `manifest-changed`/`payload-format-changed` (path 2) do
                    NOT get this screen: they resolve by running (the warn-banner
                    above already says so), so they fall into the normal branch
                    below like an approved automation does. */}
                {neverApprovedBlock && automation && (
                  <>
                    <div className="adp-section-label">Review before approving</div>
                    <div className="adp-review">
                      <div className="adp-review-row">
                        <span className="adp-review-label">model</span>
                        <span className="adp-review-value">{automation.model ?? <em>(default)</em>}</span>
                      </div>
                      <div className="adp-review-row">
                        <span className="adp-review-label">timeoutMinutes</span>
                        <span className="adp-review-value">{automation.timeoutMinutes}</span>
                      </div>
                      <div className="adp-review-row">
                        <span className="adp-review-label">outputDir</span>
                        <span className="adp-review-value">{automation.outputDir ?? <em>(default)</em>}</span>
                      </div>
                      {/* Hashed, and the one on this list whose meaning is not
                          self-evident from its name — so it is spelled out
                          rather than printed as a bare boolean. */}
                      <div className="adp-review-row">
                        <span className="adp-review-label">learning</span>
                        <span className="adp-review-value">
                          {automation.learning ? (
                            <>on — every run reads the pattern below and may add to it</>
                          ) : (
                            <em>off</em>
                          )}
                        </span>
                      </div>
                      {/* Hashed, and spelled out for the same reason as
                          `learning`: "review: off" is a phrase whose weight is
                          invisible unless it is written out. The `off` case is
                          the one that must read loudest — on a manifest that
                          arrived over brain sync, it is a human gate someone
                          else removed. */}
                      <div className="adp-review-row">
                        <span className="adp-review-label">review</span>
                        <span className="adp-review-value">
                          {automation.review === 'off' ? (
                            <em>off — this automation's work takes effect with no human verdict</em>
                          ) : automation.review === 'output' ? (
                            <>output — every run's document waits for your verdict before it lands</>
                          ) : (
                            <>agent — the run decides when to stop and ask you</>
                          )}
                        </span>
                      </div>
                      {/* Hashed, and it carries the same loss `review: off`
                          does, in a shape that is easy to miss: a graph whose
                          `hitl` node is GONE is a human gate someone deleted.
                          So the node list is spelled out and the absence of a
                          stopping point is stated, rather than leaving the
                          reviewer to notice which node is missing. */}
                      <div className="adp-review-row adp-review-row--block">
                        <span className="adp-review-label">flow</span>
                        <div className="adp-review-value">
                          {automation.flow === null ? (
                            <em>
                              none — this automation has no `## Flow` graph, so nothing here is
                              covered by the hash
                            </em>
                          ) : (
                            <>
                              <div className="adp-review-flow-nodes">
                                {automation.flow.nodes
                                  .map((n) => `${n.kind}${n.label ? ` (${n.label})` : ''}`)
                                  .join('  →  ')}
                              </div>
                              {!automation.flow.nodes.some((n) => n.kind === 'hitl') && (
                                <em>
                                  no hitl node — nothing in this graph stops to ask you before its
                                  work takes effect
                                </em>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                      {/* Hashed: the home board shows the agent's work; `boardOnly`
                          (scope: board) is what narrows a run to that one board.
                          Both change what the approval covers, so both are printed. */}
                      <div className="adp-review-row">
                        <span className="adp-review-label">whiteboard</span>
                        <span className="adp-review-value">
                          {automation.whiteboard ? (
                            automation.boardOnly
                              ? <>{automation.whiteboard}: its runs can change only this board</>
                              : <>{automation.whiteboard}: its board shows its work</>
                          ) : (
                            <em>none</em>
                          )}
                        </span>
                      </div>
                      {automation.boardOnly && (
                        <div className="adp-review-row" data-review-board-only>
                          <span className="adp-review-label">board only</span>
                          <span>yes: limited to its board</span>
                        </div>
                      )}
                      {/* The pattern belongs IN the review, not after it. This
                          is the moment a human decides whether to admit a
                          self-written notes file into a bypassPermissions run;
                          approving that blind is the one thing this screen
                          exists to prevent. It is shown with its own caveat
                          because, unlike everything else here, it is NOT frozen
                          by the approval. */}
                      {automation.learning && (
                        <div className="adp-review-row adp-review-row--block">
                          <span className="adp-review-label">pattern</span>
                          <div className="adp-review-pattern">
                            <div className="adp-review-pattern-note">
                              Read by every run. NOT covered by the approval hash — it changes as runs
                              record lessons, so what you see here is today's, not a frozen copy.
                            </div>
                            <PatternBlock pattern={automation.pattern} />
                          </div>
                        </div>
                      )}
                      <div className="adp-review-row adp-review-row--block">
                        <span className="adp-review-label">prompt</span>
                        <pre className="adp-review-block">{automation.prompt}</pre>
                      </div>
                      <div className="adp-review-row adp-review-row--block">
                        <span className="adp-review-label">outputInstructions</span>
                        <pre className="adp-review-block">{automation.outputInstructions || <em>(none)</em>}</pre>
                      </div>
                      {/* Hashed when present: what this automation asks of its agent on
                          top of the agent's own prompt. Empty is not hashed at all, so
                          there is nothing to review then. */}
                      {automation.job && (
                        <div className="adp-review-row adp-review-row--block">
                          <span className="adp-review-label">job</span>
                          <pre className="adp-review-block">{automation.job}</pre>
                        </div>
                      )}
                      {/* Hashed when present, LAST: its agent's soul. Approve grants it,
                          so it must be read here; a synced soul is otherwise approved
                          blind. Empty is not hashed, so there is nothing to review. */}
                      {/* Hashed when named: what a light job of this agent may call. */}
                      {/* Hashed off the default tool: which vendor reads this prompt (the registry's label and vendor). */}
                      {automation.tool && !isDefaultTool(automation.tool) && (
                        <div className="adp-review-row" data-review-tool>
                          <span className="adp-review-label">tool</span>
                          <span>{toolLabel(automation.tool, undefined, automation.model)} ({isOpenRouterModel(automation.model) ? 'OpenRouter' : findRuntimeTool(automation.tool)?.vendor ?? toolLabel(automation.tool)} reads this prompt)</span>
                        </div>
                      )}
                      {!!automation.readTools?.length && (
                        <div className="adp-review-row" data-review-read-tools>
                          <span className="adp-review-label">read tools</span>
                          <span>{automation.readTools.join(', ')}</span>
                        </div>
                      )}
                      {!!automation.appTools?.length && (
                        <div className="adp-review-row" data-review-app-tools>
                          <span className="adp-review-label">app tools that change things</span>
                          <span>{automation.appTools.join(', ')}</span>
                        </div>
                      )}
                      {automation.target === 'super' && (
                        <div className="adp-review-row" data-review-target>
                          <span className="adp-review-label">runs as</span>
                          <span>a turn of the Super</span>
                        </div>
                      )}
                      {!!automation.reply && (
                        <div className="adp-review-row" data-review-reply>
                          <span className="adp-review-label">result goes to</span>
                          <span>{automation.reply === 'telegram' ? 'Telegram' : automation.reply === 'auto' ? 'Telegram while away, else the Mac' : 'the Mac'}</span>
                        </div>
                      )}
                      {/* Hashed when non-empty, LAST (slack-izin-profili C5): the groups and
                          channels the ok summary is also posted to, named, never the raw key. */}
                      {!!automation.post?.length && (
                        <div className="adp-review-row" data-review-post>
                          <span className="adp-review-label">also posted to</span>
                          <span>{automation.post.map((entry) => postPlaceName(entry, places.isSuccess ? places.data : undefined, POST_WORDS)).join(', ')}</span>
                        </div>
                      )}
                      {/* Hashed when set, LAST (kosullu-otomasyon): the script a scheduled fire runs
                          first, whole, and which answer wakes the agent (`conditionWake`). */}
                      {(automation.condition || automation.conditionError) && (
                        <div className="adp-review-row adp-review-row--block" data-review-condition>
                          <span className="adp-review-label">checks first</span>
                          {automation.condition && <pre className="adp-review-block">{automation.condition}</pre>}
                          <span>
                            {automation.conditionError
                              ? `cannot run: ${automation.conditionError}`
                              : automation.conditionWake === false
                                ? 'the agent wakes only when this script does NOT end with 0'
                                : 'the agent wakes only when this script ends with 0'}
                          </span>
                        </div>
                      )}
                      {automation.soul && (
                        <div className="adp-review-row adp-review-row--block" data-review-soul>
                          <span className="adp-review-label">soul</span>
                          <pre className="adp-review-block">{automation.soul}</pre>
                        </div>
                      )}
                    </div>
                    {/* The duplicate-run warning, directly above the consent it
                        qualifies. Approval is machine-local and shared
                        automations have no cross-machine coordination, so a
                        synced history holding runs this machine never performed
                        means a teammate's machine is already running this — and
                        approving here runs it duplicated. Advisory, never a
                        block: duplication may be wanted, but not unwittingly. */}
                    {foreignRuns !== null && foreignRuns.count > 0 && (
                      <div className="adp-warn-banner">
                        <span className="adp-warn-glyph">⚠</span>
                        <div className="adp-warn-sub">
                          This shared automation already runs on another machine — {foreignRuns.count} recent{' '}
                          {foreignRuns.count === 1 ? 'run' : 'runs'} in its synced history did not happen here
                          {foreignRuns.lastAt ? ` (last: ${new Date(foreignRuns.lastAt).toLocaleString()})` : ''}.
                          Approving it here runs it on this machine too — duplicated, not moved.
                        </div>
                      </div>
                    )}
                    {/* No Approve here any more (plan-r10 1e): a routine made on this Mac stamps
                        itself; one that still waits (an agent's widening routine, a synced change)
                        waits for its ONE card on the AI Team page, named here. */}
                    <p className="adp-warn-sub" data-approval-waits>{t('agents.approval.waitsCard')}</p>
                  </>
                )}

                {/* D4: the flow diagram is the PRIMARY visual here — everything
                    else in this branch (prompt, pattern) recedes beneath it.
                    Covers `approved` AND the two path-2 reasons: an unapproved-
                    but-not-hard-blocked automation still HAS a flow and a prompt
                    worth showing, it just also carries the warn-banner above. */}
                {!neverApprovedBlock && automation && (
                  <>
                    <div className="adp-flow-head">
                      <span className="adp-section-label adp-section-label--inline">Flow</span>
                      {/* D4: say plainly which graph this is. A DERIVED graph is
                          dreamcontext's own inference from schedule/model/review
                          for a manifest that never authored a `## Flow` block —
                          presenting it as though the automation designed it would
                          be a quiet lie about whose diagram this is. */}
                      {flowResp.data?.derived && (
                        <span
                          className="auto-badge auto-badge--derived"
                          title="This automation has no ## Flow block of its own — this is dreamcontext's inferred graph from its schedule, model and review mode, not something it authored."
                        >
                          inferred, not authored
                        </span>
                      )}
                    </div>
                    {/* D4: the PRIMARY visual of this screen — default ('full')
                        size, not the `'mini'` a small aside uses (e.g.
                        `CouncilShowcase`'s teaser diagram). */}
                    {flowResp.isLoading ? (
                      <div className="adp-loading">Loading flow…</div>
                    ) : flowResp.data ? (
                      <AutomationFlowCanvas graph={flowResp.data.flow} className="adp-flow-canvas" />
                    ) : (
                      <div className="adp-session-empty">Could not read this automation's flow.</div>
                    )}

                    <details className="adp-prompt-details">
                      <summary className="adp-prompt-summary">Prompt</summary>
                      <pre className="adp-review-block adp-review-block--static">{automation.prompt}</pre>
                      {automation.job && (
                        <>
                          <div className="adp-section-label">Job</div>
                          <pre className="adp-review-block adp-review-block--static">{automation.job}</pre>
                        </>
                      )}
                      {automation.outputInstructions && (
                        <>
                          <div className="adp-section-label">Output instructions</div>
                          <pre className="adp-review-block adp-review-block--static">{automation.outputInstructions}</pre>
                        </>
                      )}
                    </details>

                    {automation.learning && (
                      <>
                        <div className="adp-section-label">
                          Pattern
                          {automation.pattern.lessons.length > 0 && (
                            <span className="adp-history-count">{automation.pattern.lessons.length}</span>
                          )}
                        </div>
                        <PatternBlock pattern={automation.pattern} />
                      </>
                    )}
                  </>
                )}
              </div>

              <div className="adp-col-rail">
                <div className="adp-section-label">Details</div>
                <div className="adp-details">
                  <div className="adp-detail-row">
                    <span className="adp-detail-label">Model</span>
                    <span className="adp-detail-value">{automation?.model ?? 'default'}</span>
                  </div>
                  {/* Effort is approval-hashed just like Model, so it MUST be visible
                      here — this table IS the full-field review the human approves
                      from, and a hashed field they cannot see changes the hash
                      invisibly. Same `?? 'default'` shape as Model: null means
                      `claude` picks, not "unset". */}
                  <div className="adp-detail-row">
                    <span className="adp-detail-label">Effort</span>
                    <span className="adp-detail-value">{automation?.effort ?? 'default'}</span>
                  </div>
                  {/* Hashed when not balanced: how much its agent decides alone. */}
                  <div className="adp-detail-row">
                    <span className="adp-detail-label">Autonomy</span>
                    <span className="adp-detail-value">{automation?.autonomy ?? 'balanced'}</span>
                  </div>
                  <div className="adp-detail-row">
                    <span className="adp-detail-label">Timeout</span>
                    <span className="adp-detail-value">{summary.timeoutMinutes}m</span>
                  </div>
                  <div className="adp-detail-row">
                    <span className="adp-detail-label">Catch-up</span>
                    <span className="adp-detail-value">{summary.catchupHours}h</span>
                  </div>
                  <div className="adp-detail-row">
                    <span className="adp-detail-label">Output dir</span>
                    <span className="adp-detail-value">{automation?.outputDir ?? `automations/output/${summary.slug}/`}</span>
                  </div>
                  {cache?.lastRunAt && (
                    <div className="adp-detail-row">
                      <span className="adp-detail-label">Last run</span>
                      <span className="adp-detail-value">{fmtWhen(cache.lastRunAt)}</span>
                    </div>
                  )}
                  {cache?.outputPath && (
                    <div className="adp-detail-row">
                      <span className="adp-detail-label">Last output</span>
                      {/* Brain-relative: the absolute path wrapped to four lines
                          in a 200px rail and the leading `/Users/<name>/…` is the
                          part that identifies nothing. Full path on hover. */}
                      <span className="adp-detail-value adp-detail-value--mono" title={cache.outputPath}>
                        {cache.outputPath.replace(/^.*?_dream_context\//, '')}
                      </span>
                    </div>
                  )}
                </div>

                {openSession !== null ? (
                  <RunHandoff
                    slug={summary.slug}
                    automationTitle={automation?.title || summary.title}
                    runNumber={openSession}
                    // `openSession` IS the 1-based newest-first index into `history` — the
                    // same numbering `resolveRunSession` takes, so the row and the run
                    // cannot drift apart.
                    durationMs={history[openSession - 1]?.durationMs ?? null}
                    onBack={() => setOpenSession(null)}
                    onOpened={handleRunOpened}
                  />
                ) : (
                  <>
                    <div className="adp-section-label">
                      Run history
                      {history.length > 0 && <span className="adp-history-count">{history.length}</span>}
                    </div>
                    {history.length === 0 ? (
                      <div className="adp-history-empty">No runs recorded yet.</div>
                    ) : (
                      <RunHistory history={history} onOpenSession={setOpenSession} />
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
