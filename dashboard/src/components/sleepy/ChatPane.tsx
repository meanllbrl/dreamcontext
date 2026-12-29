import { appendActionText } from './chat/appendActionText';
import { shownQuestion } from '../../lib/questionText';
import { useEmbed } from '../embed/embedMode';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { GoalLivePanel } from './GoalLivePanel';
import { readAgentSettings, onAgentSettings } from '../../lib/agentSettings';
import { shownContextHandoff } from '../../lib/chatProtocol';
import { useIsMobile, useRemoteDesktop } from '../../hooks/useIsMobile';
import { CouncilLivePanel } from './CouncilLivePanel';
import { agentFileUrl } from '../../api/client';
import { emitInstance, useApi, useVaultId } from '../../context/VaultContext';
import { useChrome } from '../layout/WindowChrome';
import { OPEN_SESSION_EVENT, type OpenSessionDetail } from '../../lib/openSession';
import type { SuperJobWire } from '../handsfree/macContract';
import { useAgentGoalLive, useHeadlessTeammates, useRuntimeTools, useTaskProgress } from '../../hooks/useAgentCapabilities';
import { busyNote, isDefaultTool, missingTitle, toolLabel } from '../../lib/runtimeTools';
import { normalizeGoalLive } from '../../lib/goalLive';
import { ClaudeUpdateChatNotice } from '../settings/SystemDependencies';
import { anchorsBySession, launchedSessionIds, withTeammates } from './chat/teammates';
import { modelLabelFor, type ModelConfig } from '../../lib/agentComposer';
import { usePhoneGlass } from '../../hooks/usePhoneLayout';
import { PhoneBackgroundLine } from '../phone/PhoneChatLines';
import { glideFrom as kbCloseGlideFrom, keyboardShrink } from '../../hooks/useAppViewport';
import { PhoneChatInfo, openComposerModel, publishSuperDoor, usePhonePaneEvent, type PhoneChatIdentity } from '../phone/PhoneChatInfo';
import { PendingVoiceBubbles } from './chat/PendingVoiceBubbles';
import { usePendingVoice } from '../../lib/voice/pendingVoice';
import { PhoneAvatar } from '../phone/glass/PhoneChatRow';
import { dayKeyOf, phoneDayLabel } from '../phone/phoneDays';
import { useRunMembers } from './chat/runMembers';
import type { ChatMode } from '../../lib/chatModes';
import type { ToolPick } from './chat/ComposerMenus';
import { isJudgeRole } from '../../lib/agentRoles';
import type { QuestLineage, QuestView } from '../../lib/quest';
import {
  classifyReference, subAgentToolUseIds, turnHasVisibleProgress, workingPillShown, answerStandsInForRun,
  nextStickToBottom, nextComposerFolded, nextRestoreTop, isAtBottom, screenScaleOf, wheelIntent, keyIntent, touchIntent, isStreamGrowth,
  nextFirstShown, nextRowsEnd, rowsEndAfterHistory, rowsEndStep, splitWindow, anchorHoldCorrection, revealZonePx, shouldAutoReveal, revealPath, chainedRevealStep,
  remainingSettleMs, SCROLL_SETTLE_MS, segmentToolRuns, toolRunKeyItem,
  countCards, headForCards, noticeCut, WINDOW_TAIL, WINDOW_TAIL_CARDS, WINDOW_STEP, WINDOW_STEP_CARDS, WINDOW_MAX_ENTRIES, WINDOW_HOLD,
  isHeadlessAgentShell, isTeammateRun, contentTopOf, settleShiftOf, movesWithContent,
  type SubAgentRun, type ScrollIntent, type RunSegment, type CardWindow,
} from './chat/chatEntities';
import { teamDoneRepeats } from './chat/dreamCommand';
import { stepStretches, type StretchProbe } from './chat/toolAction';
import { chatLineage, deriveChatQuest, questTaskSlug, partyBatches, type Party } from './chat/questModel';
import { ChatQuestBar } from './chat/ChatQuestBar';
import { ItemView } from './chat/TranscriptItem';
import { feedGroups, feedMarks, feedRunWorking, feedShift, firstKnownTs, inlinePlacement, itemTimeMs, liveDividerShown, resumeBreakShown, splitFeedAt, type ChatFeed, type FeedGroup, type FeedItem } from './chat/chatFeed';
import { SurveyCard } from './chat/SurveyCard';
import { AppChatContext } from './chat/appChatContext';
import { PermissionCard } from './chat/PermissionCard';
import { SessionRefusalCards } from './chat/RefusalCard';
import { useSessionGrantItems } from './super/ownerAnswer';
import { PlanCard } from './chat/PlanCard';
import { BypassNoticeCard } from './chat/BypassNoticeCard';
import { SubAgentCard, SubAgentRail } from './chat/SubAgentCard';
import { TeamBoard, teamBoardState } from './chat/TeamBoard';
import { BackgroundShellsTray } from './chat/BackgroundShellsTray';
import { QueuedMessages } from './chat/QueuedMessages';
import { OutboxBubbles } from './chat/OutboxBubbles';
import { BrowserHostProvider, BrowserSlot, lastBrowserToolId } from './chat/browserHost';
import { PresentRow } from './chat/PresentRow';
import { drawnBoardOf, guardedCommandOf, isQuestStep, presentedBy, sameQuestItems, teamDoneOf } from './chat/itemFacts';
import { PeerSessionHolder } from './chat/PeerSessionCard';
import { usePeerMentions } from '../../hooks/usePeerMentions';
import type { PeerMention } from '../../lib/agentComposer';
import { CheckoutChips, PinShelf } from './chat/PinShelf';
import { ChatFindBar } from './chat/ChatFindBar';
import { isFindChord } from './chat/findInChat';
import { useShelf } from './chat/useShelf';
import { SlideOver } from './chat/SlideOver';
import { Lightbox } from './chat/Lightbox';
import { PdfViewer } from './chat/PdfViewer';
import { BoardEmbed, BoardFullscreen } from './chat/BoardEmbed';
import { whiteboardSlugOf } from '../../lib/boardFit';
import { askBoardFace } from '../../hooks/useBoardFace';
import { AutomationRunHeader } from './chat/AutomationRunHeader';
import type { AutomationRunRef } from '../../lib/automationRunChat';
import {
  useAutomationQuestions, useAnswerQuestion,
  type AutomationQuestion, type AnswerQuestionInput,
} from '../../hooks/useAutomations';
import type { ChatAction, ChatOpenPage } from './chat/chatActions';
import { openExternalUrl } from '../../lib/desktop';
import {
  AccountSwitchBanner, HandoffCard,
  BranchStartBanner, EmptyState, type EmptyHero, StreamErrorBanner, MirrorStartLine, ReconnectingChip, SessionEndedBanner, HandedOverBanner,
  SignInBanner, WorkingIndicator, MAC_CHECK_EVERY_MS, macAnswers, FallbackLine, SuperToolLine,
} from './chat/Banners';
import { surveyDraftKey } from './chat/surveyDrafts';
import { recordPhoneEvent } from '../../lib/phoneConnLog';
import { isMacPhoneSurface } from '../../lib/phoneSurface';
import { EarlierCopyNotice } from './chat/EarlierCopyNotice';
import { Composer } from './chat/Composer';
import { SelectionScope } from './chat/SelectionBar';
import { chatReplyRef, insertRef, nextAttachmentId, readScratch, setQuote, subscribeScratch } from './chat/composerScratch';
import { ownerRefOf, messagePart, replyGroups, replyHeadsById as headsById, type ReplyHead } from './chat/replyLinks';
import { PartStrip, ReplyStrip } from './chat/AgendaAboutStrip';
import { replyQuote, type QuoteMedia, type ReplyQuote } from './chat/replyQuote';
import { msgRef, splitPageContext } from '../../lib/superTypes';
import { createHiddenRenderGate } from './chat/hiddenRenderGate';
import { shouldInterruptChat } from './chat/interruptKey';
import { useI18n } from '../../context/I18nContext';
import { boardTagsAsWords } from './chat/composerRefs';
import { groupSuperEventTurns, replyAboutBlock, replySelectionBlock, selectionQuote, splitAbout, splitAboutParts, superEventOf, requestTurnOf, type SuperEventGroup } from './super/superHandover';
import { SuperRequestBlock } from './super/MemberStage';
import { memberSuperId } from './super/memberStageModel';
import { chatAgentFor } from '../../lib/chatAgentBinding';
import { superCannotLead } from '../../lib/chatToolBinding';
import type { SuperId, SuperQueueItem } from '../../lib/superTypes';
import { parseSuperAnswer, placeQuestionCards, type AskRef } from './super/superQuestions';
import { MemberWaitCard, SuperAnswerReceipt, SuperQuestionCard, SuperQuestionTail } from './super/SuperQuestionCard';
import { OwnerCardSlot } from './super/OwnerCardSlot';
import { anchorOwnerCards, cardsPastCut, NOTHING_TIMED, ownerCardItemsOf, placedByTime, placeOwnerCards, rowsCutAt, tailHolds, unplacedWaitingCards } from './super/cardPlacement';
import { SuperEventLine } from './super/SuperEventLine';
import { eventWords } from './super/superEventWords';
import { SuperRecapCard } from './super/SuperRecapCard';
import { SuperLiveLine, SuperStepsLine, type StepLineItem } from './super/SuperStepsLine';
import { RunLiveLine } from './super/RunLiveLine';
import { StageMediaStrip } from './super/StageMediaStrip';
import { useSuperEventContext, useSuperQuestions } from './super/superJobsStore';
import { answerForCards, sameTurnCards, turnCardsByAnswer, type TurnCards } from '../../lib/turnCards';
import { onQueueJump } from './super/queueJump';
import { JumpToLatest } from './chat/JumpToLatest';
import { isOwnSend } from './chat/ownSend';
import { lineHostOf, useSuperUnread } from './super/useSuperUnread';
import { useUnreadJump } from './super/useUnreadJump';
import { haptic } from '../../lib/haptics';
import { INPUT_QUIET_MS, answerAfterOwn, answerRowAfter, followGlides, followStep, keepBottomEdge, newVoiceLandings, ownAnchorIndex, ownSendLanding, shouldWrite, voiceBubblesChanged, voiceItemLanded } from './super/superScroll';
import { followReleased, glideFrom, glideScrollTo, gliding, noteViewEdge, scrollByPx, scrollRowIntoView, scrollSmooth, setScrollTop, stopGlide, useChatScroller, viewEdgeOf } from '../../hooks/useChatScroller';
import { SuperQuestionLine } from './super/SuperQuestionLine';
import { afterDraw, clearThreadFilter, lastClearOf, setThreadAnchor, setThreadHider, useThreadFilter, type ThreadAnchor } from './super/superThreadFilter';
import { requestRowDetail } from './super/agendaRowDetail';
import { earlierNeeded, lineThread, type ThreadCard } from './super/lineThread';
import { SuperThreadChip, SuperThreadEmpty } from './super/SuperThreadChip';
import { anchorIndex, findAnchorRow, readThreadAnchor } from './super/threadAnchor';
import { injectedTurnOf, landingFor, MOUNT_ROWS_EVENT, SUPER_QUESTION_EVENT, type SuperQuestionDetail, type UnreadUnit } from './super/superUnread';
import './super/SuperSurface.css';
import './chat/cards.css';
import './chat/overlays.css';
import type {
  ChatSession, ChatItem, ChatUserItem, ChatTextItem, ChatToolItem, PendingPermission, PendingQuestion, PendingPlan,
} from './chatSession';
import { historyRowKey } from './chatSession';
import { CLICK_KEEPS_FOCUS, paintReplyLines } from './replyLines';
import './ChatPane.css';
import { useOwnerInbox } from '../../hooks/useAgents';
import { PhoneSuperSheet, agendaWaiting, jobRuns, postPhoneLater, postPhonePadStatus, usePhoneAgendaRequest, type AgendaFocus, type SuperSheetTab } from '../phone/PhoneSuperDoors';
import { fetchRemoteStage } from './super/remoteStage';
import { agendaAboutBlock, agendaRefName, type AgendaRow } from './super/superHandover';
import type { ThreadPress } from './super/SuperAgenda';
import { pressThread } from './super/superThreadFilter';
import { MEMBER_SUPER_PREFIX, type SuperDigestWire, type SuperStateView } from '../../lib/superTypes';

/**
 * The native conversation view for a Chat session (beta) — orchestrator over the
 * redesigned `chat/` component tree (task T7, plan rev.3). Portaled into the session's
 * detached `container` by AgentSurface, exactly like a terminal's xterm container.
 * Renders from {@link ChatSession.getModel} (re-subscribing on every applied event —
 * see chatSession.ts's two-channel notification note) instead of scraping any screen
 * buffer. Owns only VIEW state (which slide-over/lightbox is open, the queued quote) —
 * every mutation (send/rewind/retry/answer/alwaysAllow) is a direct `session` call, per
 * the frozen `chat/` component contracts (T5/T6).
 *
 * NOTE on i18n: every sibling component in this directory (AgentTabs, AgentComposerBar,
 * PaneFragment, GoalLivePanel, AgentDock, AgentSetup) hardcodes its English copy — none use
 * `useI18n`/`t()`. `settings.agents.screen*` exist in I18nContext only because
 * SettingsPage.tsx (which DOES use i18n) needed them for its Agent-screen picker row. This
 * file follows the established local convention of its own directory rather than
 * introducing i18n into a component family that has never used it.
 */

/** How long an `AskUserQuestion` may be routing before the pane says so. Short enough that
 *  the wait is never silent, long enough that a question which routes promptly never flashes
 *  a loading pill on its way in. */
const ASK_PREPARING_MS = 600;
/** A pane with no feed: one stable empty list, so the window math reads no new array per render. */
const NO_FEED: readonly FeedItem[] = [];
const NO_IDS: readonly string[] = [];
const NO_BATCHES: readonly string[] = [];
const NO_QUESTIONS: ReadonlyArray<{ id: string; createdAt: number }> = [];

/** How long an `AskUserQuestion` may be routing before it is treated as BROKEN rather than
 *  slow. Was 4s, which a healthy-but-slow route (a long questions payload, a busy machine)
 *  overran routinely — so the escape hatch fired on questions that then arrived fine a beat
 *  later, and the user read "Continue in Terminal view" as the answer to a question the pane
 *  was about to render itself. The wait now has a loading state of its own
 *  ({@link ASK_PREPARING_MS}); this threshold only has to catch a genuine CLI regression, so
 *  it is set past any plausible routing delay. */
const WATCHDOG_MS = 30000;

/** How long an UPWARD gesture keeps ownership of the scroller. Covers the frame or two
 *  between the gesture and the scroll it produces, plus the gaps inside trackpad momentum
 *  (which keeps emitting wheel events that refresh it). A DOWNWARD gesture doesn't open a
 *  window at all — it closes any open one; see `markIntent`. */
const GESTURE_MS = 500;

/** How far below the transcript's top edge a rail jump parks its target — the pinned rail's
 *  own height plus its top offset plus a little air, so the row it scrolled to lands just
 *  under the rail instead of behind it. */
const RAIL_CLEARANCE = 64;

/** The Super follow's stop, by item (see `superAnchorRef` in ChatPane). */
interface SuperAnchor { own: string | null; after: HTMLElement | null; afterId: string | null; taken: boolean }
/** The anchor's row is gone: as a stop line above everything, `followStep` stops where it stands. */
const ANCHOR_GONE = Number.NEGATIVE_INFINITY;

/** A user message younger than this when it appears is his send, not a resumed history row. */
const FRESH_SEND_MS = 60_000;
/** Past this a chat he looks at is open: another pane taking over never lands it elsewhere. */
const OPENING_MS = 1000;
/** How long a jumped-to sub-agent row stays flashed. */
const FLASH_MS = 1600;
/** How long a reply strip's smooth scroll takes before its target becomes the scroll hold. */
const REPLY_GLIDE_MS = 600;

/** How much of the live party's card must show for the team board to fold behind it: its
 *  header and the top of a row. A shorter card counts once it is all in view. */
const TEAM_IN_VIEW_PX = 64;

/** How many candidate anchor rows a reveal captures to measure its own prepend against.
 *  One would do for every row keyed by `item.id`; the spares exist because the combined
 *  `SubAgentCard`'s key can migrate on the very reveal being measured — see `revealEarlier`. */
const ANCHOR_CANDIDATES = 5;

/** An element's offset inside the scroller's CONTENT box. Deliberately not `offsetTop`
 *  (whose `offsetParent` sits outside the scroller, so a growing composer moves it) and
 *  deliberately scroll-invariant: `rect.top` falls by exactly what `scrollTop` rises by, so
 *  the sum is the same number before and after any scroll — including the browser's own
 *  clamp during the commit being measured. */
/** A row the anchor hold measures. `start`: an unread row held by its start, the reply strip
 *  above it when there is one (`lineHostOf`), resolved on every measure: the strip can mount or
 *  leave while the history settles, and the start is what must stay in view. */
interface HoldCandidate { node: Element; top: number; start?: boolean }

/** The row again when it was drawn anew under another element: a message or a step, by its id. */
function redrawnRow(old: Element, content: Element | null): Element | null {
  const { itemId, stepId } = (old as HTMLElement).dataset ?? {};
  if (!content || (!itemId && !stepId)) return null;
  return content.querySelector(itemId ? `[data-item-id="${CSS.escape(itemId)}"]` : `[data-step-id="${CSS.escape(stepId!)}"]`);
}

function holdTopOf(c: { node: Element; start?: boolean }, scroller: HTMLElement): number {
  return contentTopOf(c.start && c.node instanceof HTMLElement ? lineHostOf(c.node) : c.node, scroller);
}

function safeStringify(v: unknown): string {
  if (v === undefined) return '';
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}

/** What a strip or a section head reads of one owner message: his own words (without an About
 *  block it opened with), or a question card's answer, clipped to `max` characters. */
function ownerQuoteOf(it: ChatItem | undefined): ReplyQuote | null {
  if (!it || it.kind !== 'user') return null;
  // The `[On page …]` block is the dock's own mark, never part of his words (owner 2026-10-25).
  const text = splitPageContext(it.text).text;
  const answer = parseSuperAnswer(text);
  if (answer) return { words: answer.values.join(', ').replace(/\s+/g, ' ').trim(), media: null, count: 0 };
  // A message with several references reads as its words, part by part, never its header text.
  // Board tags read as their names first, so the attachment pass keeps them as words.
  const quoteOf = (words: string): ReplyQuote => replyQuote(boardTagsAsWords(words));
  const multi = splitAboutParts(text);
  if (multi.parts.length >= 2) {
    const qs = [multi.preamble, ...multi.parts.map((p) => p.words)].map(quoteOf);
    const firstMedia = qs.find((q) => q.media)?.media ?? null;
    return { words: qs.map((q) => q.words).filter(Boolean).join(' · '), media: firstMedia, count: qs.reduce((n, q) => n + q.count, 0) };
  }
  // His words without the About/Reply block, the attachments read out of them (owner 2026-12-13:
  // never a `[Picture 1: /Users/…` line, a path or a ref).
  return quoteOf(splitAbout(text).text);
}

function ownerQuote(it: ChatItem | undefined, max: number): string {
  const words = ownerQuoteOf(it)?.words ?? '';
  const chars = Array.from(words);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : words;
}

/** The first thing he attached to a message, for a reply quote's preview. */
const ownerMedia = (it: ChatItem | undefined): QuoteMedia | null => ownerQuoteOf(it)?.media ?? null;

// ─── Live rail — linked task chip + this conversation's live orchestration bars ─────
//
// The context/cost readout AC9 originally put here now lives in the redesigned
// `Composer` (task T6) — the brief's "implementer picks the cleanest of the two"
// decision landed there, so showing it here too would just duplicate the number. What
// stays is AMBIENT RUN STATE: the linked task, plus the two skill orchestrations that
// report live progress for THIS conversation — goal-skill's phase run and council's
// debate chamber. Both feeds are session-scoped server-side (`?claudeId=`) identically
// for chat and terminal panes, but only the goal one was ever mounted here: a `/council`
// driven from a Chat tab rendered nothing at all, while the same debate from a terminal
// tab showed the chamber strip (owner report 07-25). Both are mounted now.
//
// A Plan or Develop chat's own quest (read off the transcript, see `deriveChatQuest`) rides
// here too, as the `ChatQuestBar`. It yields to a goal-skill run's live file while that file
// exists, done or not: the file is the better record of the same work, and two maps of one
// run would disagree about it.
//
// Each child renders NOTHING while its own state is inactive, so the rail has no element
// children at all in the common case and `:empty` hides it — a plain conversation gets no
// stray bordered strip above its transcript.

interface TaskLinkInfo { name: string; objectiveLabels: string[] }

/** Linked-task chip + objectives data, fetched only when `taskSlug` is supplied. No caller
 *  sets `taskSlug` yet, so this hook is a built-but-dormant mechanism in this release. */
function useTaskLink(taskSlug?: string): TaskLinkInfo | null {
  const api = useApi();
  const [info, setInfo] = useState<TaskLinkInfo | null>(null);
  useEffect(() => {
    if (!taskSlug) { setInfo(null); return; }
    let cancelled = false;
    (async () => {
      try {
        const [taskRes, objRes] = await Promise.all([
          api.get<{ task: { name?: string; objectives?: string[] } }>(`/tasks/${encodeURIComponent(taskSlug)}`),
          api.get<{ objectives: Array<{ slug: string; title: string }> }>('/objectives'),
        ]);
        if (cancelled) return;
        const objMap = new Map((objRes.objectives ?? []).map((o) => [o.slug, o.title] as const));
        const slugs = taskRes.task?.objectives ?? [];
        setInfo({ name: taskRes.task?.name ?? taskSlug, objectiveLabels: slugs.map((s) => objMap.get(s) ?? s) });
      } catch {
        if (!cancelled) setInfo(null);
      }
    })();
    return () => { cancelled = true; };
  }, [api, taskSlug]);
  return info;
}

function ChatLiveRail({ session, taskSlug, quest, lineage, team }: {
  session: ChatSession;
  taskSlug?: string;
  /** Every party this chat drew, for the team board (renders nothing under two), and whether
   *  the live party's card is on screen, which folds the board. */
  team: { parties: Party[]; runsOf: (p: Party) => SubAgentRun[]; onDrillIn: (run: SubAgentRun) => void; inView: boolean };
  /** This chat's quest, or null outside Plan/Develop (and before the first message). */
  quest: QuestView | null;
  /** The Develop chat's "How this was built" tree; null for a plan, which built nothing. */
  lineage: QuestLineage | null;
}) {
  const link = useTaskLink(taskSlug);
  // Both panels poll regardless of whether a task is linked — a run is a property of the
  // conversation, not of the task chip that may or may not sit beside it.
  const live = session.status === 'open';
  // The same query `GoalLivePanel` runs (shared key, so still one poll): read here only to
  // know whether the goal-skill map has the rail.
  const goalData = useAgentGoalLive(session.claudeId, live, live && session.busy).data;
  const goalActive = !!goalData?.active;
  const goalWon = goalActive && normalizeGoalLive(goalData?.state)?.phase === 'done';
  const board = teamBoardState(team.parties, team.runsOf);
  const [goalOpen, setGoalOpen] = useState(false);
  // One strip at a time. The team at work is the board; the lead at work between batches is
  // the map (which stage, which wave, what Claude is doing); a finished run is its win, with
  // the board folded under it as the record. The board steps back only while a map has
  // something live to say, never when it would be the only sign of the run.
  const mapLive = goalActive ? !goalWon : !!quest && !quest.outcome;
  const boardOwnsRun = board.shows && board.running > 0;
  return (
    <div className="chat-live-rail">
      {link && (
        <div className="chat-context-task">
          <span className="chat-context-task-glyph" aria-hidden>📋</span>
          <span className="chat-context-task-name">{link.name}</span>
          {link.objectiveLabels.map((o) => (
            <span key={o} className="chat-context-objective">{o}</span>
          ))}
        </div>
      )}
      {quest && !goalActive && <ChatQuestBar quest={quest} lineage={lineage} liveHidden={boardOwnsRun} />}
      <GoalLivePanel
        claudeId={session.claudeId}
        enabled={live}
        variant="rail"
        liveMapHidden={boardOwnsRun}
        open={goalOpen}
        onOpenChange={setGoalOpen}
      />
      {!(mapLive && !boardOwnsRun) && (
        <TeamBoard
          parties={team.parties}
          runsOf={team.runsOf}
          onDrillIn={team.onDrillIn}
          onExpand={goalActive && !goalWon ? () => setGoalOpen(true) : undefined}
          teamInView={team.inView}
        />
      )}
      <CouncilLivePanel claudeId={session.claudeId} enabled={live} busy={live && session.busy} />
    </div>
  );
}

// ─── AskUserQuestion routing state: preparing, then the degraded card ──────────────
//
// An `AskUserQuestion` tool call and the `question` control_request that carries its
// payload are two separate arrivals, and the gap between them is dead air: the tool row
// is running and the pill only says "Working…", so nothing on screen says a question is
// on its way. That gap is what this pair of states fills (workingPillShown hands the
// pill's slot to either) — `preparing` while it is merely slow, the degraded card only once it
// is long enough to mean broken.
//
// The degraded card is not one of the 12 design states — a fallback for a future CLI
// regression, kept from the pre-redesign ChatPane verbatim (the spike PROVED headless
// routing works on 2.1.218). Styled locally since it isn't one of T5's card components.

/** What the pane should show for an `AskUserQuestion` whose payload hasn't landed yet.
 *  `null` = nothing to show (no ask in flight, or the real question has arrived). */
type AskRoutingState = { item: ChatToolItem; phase: 'preparing' | 'degraded' } | null;

/**
 * Watches an `AskUserQuestion` tool call that has not yet surfaced its matching `question`
 * control_request: `preparing` past {@link ASK_PREPARING_MS}, `degraded` past
 * {@link WATCHDOG_MS}. Cleared the moment a real pending question arrives, or the tool card
 * itself resolves (answered some other way, or errored).
 */
function useAskQuestionWatchdog(items: ChatItem[], hasPendingQuestion: boolean): AskRoutingState {
  const [state, setState] = useState<AskRoutingState>(null);
  useEffect(() => {
    const running = [...items].reverse().find(
      (it): it is ChatToolItem => it.kind === 'tool' && it.name === 'AskUserQuestion' && it.status === 'running',
    ) ?? null;
    if (!running || hasPendingQuestion) { setState(null); return; }

    const elapsed = Date.now() - running.startedAt;
    const enter = (phase: 'preparing' | 'degraded') => setState({ item: running, phase });
    // Both thresholds are re-armed from the tool's OWN start time, so an unrelated re-render
    // mid-wait can't restart either clock.
    if (elapsed >= WATCHDOG_MS) { enter('degraded'); return; }

    const timers: ReturnType<typeof setTimeout>[] = [];
    if (elapsed >= ASK_PREPARING_MS) {
      enter('preparing');
    } else {
      setState(null);
      timers.push(setTimeout(() => enter('preparing'), ASK_PREPARING_MS - elapsed));
    }
    timers.push(setTimeout(() => enter('degraded'), WATCHDOG_MS - elapsed));
    return () => timers.forEach(clearTimeout);
  }, [items, hasPendingQuestion]);
  return state;
}

/**
 * The question is on its way — the tool is running, its payload hasn't arrived. Reuses
 * `WorkingIndicator`'s dots-and-clock pill rather than inventing a second waiting shape:
 * this IS the working indicator's job (a live turn with nothing on screen), just for a gap
 * that `turnHasVisibleProgress` reads as covered because the tool row is running.
 */
function PreparingQuestionCard({ item }: { item: ChatToolItem }) {
  return <WorkingIndicator label="Preparing a question…" startedAt={item.startedAt} />;
}

function DegradedQuestionCard({ item, onContinueInTerminal }: { item: ChatToolItem; onContinueInTerminal: () => void }) {
  return (
    <div className="chat-degrade-card">
      <div className="chat-degrade-head">
        <span className="chat-degrade-glyph" aria-hidden>❓</span>
        <span className="chat-degrade-title">Claude is asking a question</span>
      </div>
      <p className="chat-degrade-note">
        This session didn't route the question through Chat — here's the raw request. Continue in Terminal view to answer it.
      </p>
      <pre className="chat-degrade-copy">{safeStringify(item.input)}</pre>
      <div className="chat-card-actions">
        <button type="button" className="chat-btn primary" onClick={onContinueInTerminal}>Continue in Terminal view</button>
      </div>
    </div>
  );
}

// ─── Automation HITL question card (D2 / D-G) ──────────────────────────────────────
//
// A scheduled automation is "ask-and-exit": the headless run writes its question and the
// process EXITS rather than blocking, so nothing lands in `conv.pending` for it (that
// channel is the live CLI's own control-channel asks — a wholly different transport from
// this one, which answers over `useAnswerQuestion`'s HTTP mutation against
// `/api/automations/questions/:id`). Reusing SurveyCard/PermissionCard directly isn't
// possible — both hardcode a `session.answer*` call — so this is styled locally to match
// that family's look, exactly the way `DegradedQuestionCard` above does for the same
// reason: not one of the 12 design states, but must still read as Claude asking a
// question rather than a foreign widget (D2's explicit constraint, and the whole reason
// the old `AutomationsReviewQueue` panel was deleted).

/** One question, rendered per its `kind` (see `AnswerQuestionInput`'s doc comment for why
 *  the two are not interchangeable): explicit approve/reject for `'approval'`, choice
 *  buttons or free text for `'flow-hitl'`. */
function AutomationHitlCard({ question }: { question: AutomationQuestion }) {
  const answerQuestion = useAnswerQuestion();
  const [freeText, setFreeText] = useState('');
  /** What the human picked, kept for the receipt. `null` after a failed send so the card
   *  reopens for another try instead of stranding the human on a receipt that lied. */
  const [picked, setPicked] = useState<string | null>(null);

  const busy = answerQuestion.isPending;
  const locked = picked !== null;

  const submit = (input: AnswerQuestionInput, label: string) => {
    if (busy || locked) return;
    setPicked(label);
    answerQuestion.mutate(input, { onError: () => setPicked(null) });
  };

  const submitFreeText = () => {
    const text = freeText.trim();
    if (!text) return;
    submit({ id: question.id, kind: 'flow-hitl', answer: text }, text);
  };

  return (
    <div className="chat-hitlcard">
      <div className="chat-hitlcard-head">
        <span className="chat-hitlcard-pill">
          <span aria-hidden>{question.kind === 'approval' ? '🔐' : '❓'}</span>
          {question.kind === 'approval' ? 'Approval needed' : 'Question'}
        </span>
      </div>
      <p className="chat-hitlcard-question">{question.question}</p>

      {locked ? (
        <div className="chat-hitlcard-receipt">
          <span className="chat-hitlcard-receipt-check" aria-hidden>✓</span>
          <span>{question.kind === 'approval' ? picked : `You answered: “${picked}”`}</span>
        </div>
      ) : question.kind === 'approval' ? (
        // The sha256 approval tripwire wearing a chat face (D-H): an explicit decision,
        // never free text — typing "no, this looks wrong" must not read as consent.
        <div className="chat-card-actions">
          <button
            type="button"
            className="chat-btn pill"
            disabled={busy}
            onClick={() => submit({ id: question.id, kind: 'approval', decision: 'reject' }, 'Rejected')}
          >Reject</button>
          <button
            type="button"
            className="chat-btn pill primary"
            disabled={busy}
            onClick={() => submit({ id: question.id, kind: 'approval', decision: 'approve' }, 'Approved')}
          >Approve</button>
        </div>
      ) : question.choices.length > 0 ? (
        <div className="chat-hitlcard-choices">
          {question.choices.map((choice) => (
            <button
              key={choice}
              type="button"
              className="chat-hitlcard-choice"
              disabled={busy}
              onClick={() => submit({ id: question.id, kind: 'flow-hitl', answer: choice }, choice)}
            >{choice}</button>
          ))}
        </div>
      ) : (
        // The runner creates every `flow-hitl` question with an empty `choices` array today
        // (T18b's brief), so free text is the NORMAL path here, not a fallback.
        <div className="chat-hitlcard-freetext">
          <textarea
            className="chat-hitlcard-input"
            rows={2}
            value={freeText}
            placeholder="Type your answer…"
            disabled={busy}
            aria-label={`Your answer — ${question.question}`}
            onChange={(e) => setFreeText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submitFreeText(); }
            }}
          />
          <div className="chat-card-actions">
            <button type="button" className="chat-btn primary" disabled={busy || !freeText.trim()} onClick={submitFreeText}>
              Send <span aria-hidden>→</span>
            </button>
          </div>
        </div>
      )}

      {answerQuestion.isError && (
        <p className="chat-hitlcard-error">Couldn't send that — {(answerQuestion.error as Error).message || 'try again.'}</p>
      )}
    </div>
  );
}

/**
 * Every pending question that belongs to THIS pane's automation run — scoped to
 * `automation.slug`, never a project-wide list. `useAutomationQuestions` polls across
 * every automation (it also feeds the board's badges), so the filter is what keeps this
 * reading as one conversation asking its own question rather than a foreign inbox pasted
 * into it. Split into its own component (rather than called from `ChatPane` directly) so
 * the 5s poll it needs exists only for a pane that is actually showing an automation run
 * — an ordinary chat pane subscribes to neither automation hook.
 */
function AutomationQuestionSlot({
  automation, onPendingChange,
}: {
  automation: AutomationRunRef;
  /** Reported UP so the pane can replace the composer while a question is open (see the
   *  composer branch near the bottom of `ChatPane`). The hook stays down here rather than
   *  being lifted, so its 5s poll still exists only for a pane actually showing a run. */
  onPendingChange: (pending: boolean) => void;
}) {
  const { data: questions } = useAutomationQuestions();
  const mine = (questions ?? []).filter((q) => q.slug === automation.slug);
  const pending = mine.length > 0;
  // In an effect, not during render: reporting up mid-render would set state on the parent
  // while this child is still rendering.
  useEffect(() => { onPendingChange(pending); }, [pending, onPendingChange]);
  useEffect(() => () => onPendingChange(false), [onPendingChange]);
  if (!pending) return null;
  return <>{mine.map((q) => <AutomationHitlCard key={q.id} question={q} />)}</>;
}

/**
 * Replaces the composer while this run has an open question.
 *
 * THE HOLE THIS CLOSES — inherited from `runChatUnavailableReason`, which used to close it
 * by refusing to open the chat at all. This session runs with `bypassPermissions`. A user
 * who typed "just go ahead" here would get the run continued with the question still
 * pending: nothing marks it answered, so `retireIfDone` never runs, the session binding is
 * never retired, and every future fire keeps refusing with `awaiting-review`. The run would
 * be permanently stuck AND would have acted. The card above is the only path that routes
 * through `resumeWithAnswer`, so it is the only path offered.
 */
function AutomationQuestionComposerLock() {
  return (
    <div className="chat-hitlcard-lock" role="status">
      This run stopped to ask you something. Answer it in the card above — a message typed
      here would continue the run without recording your answer.
    </div>
  );
}

/**
 * Replaces the composer of a handed-over Super Agent's child (plan-r7 owner decision 3: the
 * owner looks and enlarges, and writes only to the Super Agent). The Super Agent's own copy
 * goes through `t()`, unlike this directory's older English-only components: the hand-over
 * ships TR + EN from day one.
 */
/** "Reconnecting…" only for a link the session itself calls lost (`linkLost`, chat/linkWatch.ts):
 *  a drop that heals in a moment never flashes it, and an open hides it at once. `onMacAnswers`
 *  runs when the Mac answers while this chat still waits: there is nothing left to wait for. */
function ReconnectingChipWhenDue({ lost, claudeId, onMacAnswers }: { lost: boolean; claudeId: string; onMacAnswers?: () => void }) {
  const shown = lost;
  const answersRef = useRef(onMacAnswers);
  answersRef.current = onMacAnswers;
  const wasShown = useRef(false);
  useEffect(() => {
    if (shown === wasShown.current) return;
    wasShown.current = shown;
    recordPhoneEvent('chip', claudeId, { reason: shown ? 'shown' : 'hidden' });
  }, [shown, claudeId]);
  // On the phone, which of the two it is: the link is gone, or the Mac answers and is only slow to
  // open the chat.
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!shown || !isMacPhoneSurface()) { setBusy(false); return undefined; }
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const answers = await macAnswers();
      if (gone) return;
      setBusy(answers);
      if (answers) answersRef.current?.();
      timer = setTimeout(() => { void ask(); }, MAC_CHECK_EVERY_MS);
    };
    void ask();
    return () => { gone = true; clearTimeout(timer); };
  }, [shown]);
  if (!shown) return null;
  const chip = <ReconnectingChip busy={busy} />;
  // Not on the phone: only the owner's own window may ask about, or close, an earlier process.
  return isMacPhoneSurface() ? chip : <EarlierCopyNotice claudeId={claudeId} onGone={onMacAnswers} fallback={chip} />;
}

function SuperReadOnlyLine({ finished }: { finished: boolean }) {
  const { t } = useI18n();
  return (
    <div className="chat-hitlcard-lock super-readonly-line" role="status" data-testid="super-readonly">
      {t(finished ? 'super.child.finished' : 'super.child.readOnly')}
    </div>
  );
}

/** A turn the Super Agent's inbox opened: a small chip naming what happened, never a bubble
 *  the owner seems to have typed. Only the kind word is shown; the child's id stays out. */
function SuperEventChip({ text, fresh }: { text: string; fresh?: boolean }) {
  const { t } = useI18n();
  const ev = superEventOf(text);
  const kind = fresh ? 'fresh' : ev?.prefix === '[super recap]' ? 'recap'
    : ev?.prefix === '[super handover]' ? 'handover'
      : ev?.prefix === '[super fresh]' ? 'fresh'
        : (ev?.rest.split(/\s+/)[0] ?? '');
  const key = `super.event.${['question', 'idle', 'gone', 'recap', 'handover', 'fresh'].includes(kind) ? kind : 'other'}`;
  return (
    <div className="super-event-chip" role="note" data-testid="super-event-chip" data-kind={kind || 'other'}>
      <span className="super-event-chip-mark" aria-hidden>◆</span>
      <span>{t(key)}</span>
    </div>
  );
}

// ─── View-only state for the two overlay surfaces (state 3/9's slide-over, state 4's
//    lightbox). Every OTHER piece of state this pane renders from lives in
//    `session.getModel()` — or, for the composer's quote (state 11), in `composerScratch`
//    under the conversation id, so a respawn cannot drop it. This is purely presentation. ──

type SlideOverState =
  | { mode: 'file'; path: string }
  | { mode: 'subagent'; run: SubAgentRun }
  /** A background shell's live output — a separate mode from `subagent` because a shell has
   *  no sidechain transcript to render; it has an output file and a stop action. */
  | { mode: 'shell'; run: SubAgentRun }
  | null;

interface LightboxState { src: string; caption?: string; path?: string }

/** A PDF opened at full window (see `PdfViewer`) — the document equivalent of the lightbox,
 *  and the reason a `.pdf` chip no longer lands in the panel's text preview. */
interface PdfState { path: string; label?: string }

// ─── Top level ──────────────────────────────────────────────────────────────────────

/** His sent message rises out of the composer into place (owner 2026-12-11, "mesaj gidiş animasyonu
 *  berbat": it used to appear in one frame with the list snapped under it). Only the row's CHILDREN
 *  move, by transform: the row's own box, which every follow and hold measures, never does. */
function riseFromComposer(scroller: HTMLElement | null, itemId: string): void {
  const row = scroller?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(itemId)}"]`);
  if (!row || typeof row.animate !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  // The message only: the hover bar and the swipe-reply mark rest hidden, and an opacity
  // keyframe would show them for the length of the motion.
  const parts = Array.from(row.children).filter((p): p is HTMLElement => p instanceof HTMLElement
    && !p.matches('.chat-m-hoverbar, .pg-swipe-reply'));
  // The pinned list already carries the bubble with the closing keyboard.
  // A second upward transform would reverse its direction in the first frames.
  if (document.body.hasAttribute('data-kb-closing')) {
    for (const p of parts) p.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
    return;
  }
  const from = { transform: 'translateY(28px) scale(0.94)', transformOrigin: 'bottom right', opacity: '0.35' };
  // Drawn at the start pose from this commit on, and moved from the first frame that is painted:
  // a send's own work (the Working state, the header) can hold the first paint back, and a motion
  // started here would be spent before anyone saw it.
  for (const p of parts) Object.assign(p.style, from);
  requestAnimationFrame(() => {
    for (const p of parts) {
      p.style.transform = ''; p.style.transformOrigin = ''; p.style.opacity = '';
      p.animate([{ ...from, opacity: 0.35 }, { transform: 'none', transformOrigin: 'bottom right', opacity: 1 }],
        { duration: 280, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    }
  });
}

/**
 * THE STUCK DAY CHIP RESTS (owner 2026-12-12, phone-1797081203986: the "Today" chip sat on top of
 * a message's text). The phone's newest day chip is sticky, so while the view rests it covered
 * whatever line was under the top of the list. As in a phone's messages app it now shows only while
 * HE scrolls, and fades a moment after he stops when it is stuck (in its own place, above the
 * day's first message, it stays). A follow's own scroll never wakes it.
 */
const DAY_CHIP_REST_MS = 1000;
/** Stuck = the chip sits at its sticky line (the scroller's top padding + its own `top`), read off
 *  the chip itself: sibling spacing (flex gap + margins) is never part of the test. */
function chipIsStuck(scroller: HTMLElement, chip: HTMLElement): boolean {
  const line = (parseFloat(getComputedStyle(scroller).paddingTop) || 0) + (parseFloat(getComputedStyle(chip).top) || 0);
  return chip.getBoundingClientRect().top - scroller.getBoundingClientRect().top <= line + 1;
}
const dayChipTimers = new WeakMap<HTMLElement, number>();
function dayChipOnScroll(el: HTMLElement, byHim: boolean): void {
  const chip = el.querySelector<HTMLElement>('.pg-day-chip--current');
  if (!chip) return;
  if (byHim) delete chip.dataset.rest;
  window.clearTimeout(dayChipTimers.get(el));
  dayChipTimers.set(el, window.setTimeout(() => {
    const c = el.querySelector<HTMLElement>('.pg-day-chip--current');
    if (!c) return;
    if (chipIsStuck(el, c)) c.dataset.rest = ''; else delete c.dataset.rest;
  }, byHim ? DAY_CHIP_REST_MS : 0));
}

/** Blur the composer's or the find bar's field when it holds the focus and the tap was elsewhere. */
function blurTextField(target: Element): void {
  // The iOS haptic engine's own click (lib/haptics.ts: the armed label forwards the tap to its
  // hidden switch) is the SAME tap a second time. Counted as a tap elsewhere it put away the
  // keyboard the first one had just raised (the long-press menu's Reply, 2026-12-12 Simulator).
  // Only that forwarded click, on the switch INSIDE the label, is skipped: the label overlays every
  // armed control, so it is also the first tap's target, and that tap is a tap elsewhere.
  if (target.matches('[data-haptic-engine] > input')) return;
  const held = document.activeElement;
  if (!(held instanceof HTMLElement) || !held.matches('.chat-cmp-input, .chat-find-input')) return;
  if (held.matches('.chat-find-input') && target.closest('.chat-find')) return;
  held.blur();
}

/** No jobs, one array (a memo that returns it changes nothing). */
const NO_PHONE_JOBS: readonly SuperJobWire[] = [];

/** An answer's first words this long after his send still tick (`haptic('light')`); later ones
 *  (a report hours on) are no answer he is waiting on. */
const ANSWER_TICK_WINDOW_MS = 5 * 60_000;
/** How long a touch scroll must be still before its React mirrors are applied (see `scrollMirror`). */
const SCROLL_MIRROR_QUIET_MS = 120;
/** A finger we saw go down but never saw lift, with no touch event for this long, no longer
 *  counts as his input (its end went to a row that left the list). */
const FINGER_STALE_MS = 4000;
/** A finger-only screen (a phone, a tablet): the scroll's React mirrors wait for it to stop. */
function scrollMirrorsWait(): boolean {
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none)').matches; } catch { return false; }
}

/** What a press opened has its height by now. */
const OPEN_SETTLE_MS = 400;

export function ChatPane({
  session, modelConfig, model, effort, onModelChange, onEffortChange, onAccountChange,
  taskSlug, onContinueInTerminal,
  permissionMode, onPermissionModeChange, mode, onModeChange, toolPick, onHandoffToDevelop,
  onResume, automation, onOpenAppPage, onSignIn,
  canSignInInApp, signInCommand, bare = false, agentBound = false, idlePlaceholder, emptyHero, superMember, readOnly = false, aboveComposer, endSlot, feed, sendVia, quietResume = false, idleBypass,
}: {
  session: ChatSession;
  modelConfig: ModelConfig;
  model: string;
  effort: string;
  onModelChange: (id: string) => void;
  /** Move THIS conversation to another Claude account. Respawns at the turn boundary — an
   *  account is fixed when the process starts, so there is nothing to switch live. */
  onAccountChange: (accountId: string) => void;
  onEffortChange: (level: string) => void;
  /** No caller sets this yet — the ChatLiveRail's task chip is built and dormant. */
  taskSlug?: string;
  onContinueInTerminal: () => void;
  /**
   * The REMEMBERED permission-mode default for this PROJECT (`agentSettings.chatPermissionMode`).
   *
   * It is the WRITE path's current value — what the composer's Auto/Bypass segment should show
   * as selected when the user goes to change the project default — and NOT what this session
   * is running under. Those two can genuinely disagree: a Plan→Develop hand-off is forced to
   * `auto` inside a project whose remembered default is `bypass`.
   *
   * So this value is deliberately NOT the composer's INDICATOR — `inBypass` below resolves the
   * session's own truth from the CLI's report, and that is what the trigger and the segment
   * render. This one travels alongside it as `projectPermissionMode`, purely so the menu can
   * SAY what a click reaches ("Applies to every chat in this project (project default: …)").
   * Both scopes are named; neither stands in for the other. See the render site.
   */
  permissionMode: 'auto' | 'bypass';
  onPermissionModeChange: (mode: 'auto' | 'bypass') => void;
  /** How this conversation's agent is briefed to work (plain / plan / develop). */
  mode: ChatMode;
  /** Re-brief it. Respawns the session under the new brief — see AgentSurface's
   *  `changeChatMode`; the composer's mode menu says so before the reconnect happens. */
  onModeChange: (mode: ChatMode) => void;
  /** Claude / Codex in the composer's model menu (Track T W1). */
  toolPick?: ToolPick;
  /** A `develop` action button asked to hand this plan off. Opens a NEW Develop session
   *  carrying the slug and closes this tab (AgentSurface's `handoffToDevelop`). */
  onHandoffToDevelop: (taskSlug: string) => void;
  /** Respawn this exact conversation UUID as a fresh chat session (state 12's "Session
   *  ended" banner, which REPLACES the composer). */
  onResume: () => void;
  /** Set only when this conversation is an automation RUN, reopened from that automation's
   *  run history — the one kind of chat here that nobody typed into. Renders the run header
   *  above the transcript; see `AutomationRunHeader` for why a transcript with a machine's
   *  brief as its first "user" message needs one. */
  automation?: AutomationRunRef;
  /** Ask the wider app to open a dreamcontext entity (task/knowledge/core) referenced from
   *  chat (SlideOver's "Open in app ↗", state 3). AgentSurface is mounted above the router
   *  with no direct page-navigation channel of its own — see its wiring note for what this
   *  does today (collapses the overlay + a forward-compatible event) versus a true deep
   *  link, which needs a Shell-level listener outside this task's file ownership. Omitted
   *  entirely degrades to "Open in app" simply not being offered (SlideOver already gates
   *  the button on `reference.appNav` existing at all). */
  onOpenAppPage?: (page: ChatOpenPage, id: string, vault?: string) => void;
  /** Open a terminal pane that runs the sign-in command — the only surface the flow exists on
   *  (this engine is headless; it answers `/login` with "isn't available in this environment").
   *  Fires from the SignInBanner and from typing `/login` into the composer. A conversation on
   *  a connected second account signs THAT account in again instead (AgentSurface's
   *  `signInChatAccount`), so it resolves when done and rejects with the reason it could not. */
  onSignIn: () => Promise<void>;
  /** Whether that pane can actually open here (node-pty + the CLI). False → the banner prints
   *  the command to copy instead of a button that would open a pane that can't start. */
  canSignInInApp: boolean;
  /** The sign-in command the INSTALLED CLI actually has, server-probed
   *  (`Capabilities.claudeAuth.loginCommand`) — so the banner can never name a command this
   *  machine doesn't have. */
  signInCommand: string;
  /** A pane whose agent's envelope is fixed by its host (a whiteboard agent card): no mode,
   *  permission or model controls in the composer, since none of them would reach it, and no
   *  live rail (quest, team), pinned shelf (branch) or empty-state hero; the host draws its own. */
  bare?: boolean;
  /** The full pane bound to ONE agent whose envelope its host fixes (the AI Team page): every
   *  Chat control, except the mode menu and the agent picker (it speaks as that agent) and the
   *  permission segment (the agent's autonomy decides it). */
  agentBound?: boolean;
  /** The composer's idle placeholder, when the host names who is listening. */
  idlePlaceholder?: string;
  /** The empty state's own title, sub-line, chips and mark (the main Super stage, C13); absent:
   *  today's empty state. */
  emptyHero?: EmptyHero;
  /** A member's phone mirror (an ordinary chat mode, never bound to the member): whose Super it
   *  shows, so its unread marks are the member's, never main's. */
  superMember?: string;
  /** A child of the handed-over Super Agent (plan-r7 D10, owner decision 3): the owner looks,
   *  and writes only to the Super Agent, so the composer is replaced by one line saying so.
   *  'finished': a child with no process left, drawn from its transcript (transcriptSession.ts). */
  readOnly?: boolean | 'finished' | 'silent';
  /** One line right above the composer, never over it (the phone's waiting toast, W3). */
  aboveComposer?: React.ReactNode;
  /** Drawn at the END of the transcript, given the pane's own file opener (the side file panel):
   *  a run's published document as a tile. Absent: nothing. Must be a stable function. */
  endSlot?: (ctx: { openFile: (path: string) => void }) => React.ReactNode;
  /** The message goes here instead of this session: a run the owner continues. */
  sendVia?: (message: string) => boolean;
  /** Woken from a park: the replayed history carries no "resumed" divider (parking is never shown). */
  quietResume?: boolean;
  /** A pane with NO process behind it (the chat landing, a parked tab): the permission its
   *  next start runs under, i.e. exactly what its Bypass switch writes. A transcript stub has no
   *  CLI report and a fixed `bypass: false`, so without this the switch read off and every click
   *  sent `bypass`. Absent (a live chat): the session's own report, as before. */
  idleBypass?: boolean;
  /** An agent's PAST sessions drawn above this conversation (the AI Team stage, chatFeed.ts):
   *  read-only rows at the head of the window. Absent (every Chat tab): exactly as before. */
  feed?: ChatFeed;
}) {
  // A computer or landscape tablet on Mac mode's tunnel (hands-free sekmeler W2).
  const remoteDesktop = useRemoteDesktop();
  const isPhone = useIsMobile();
  const [, force] = useReducer((n: number) => n + 1, 0);
  // A hidden pane (garaged, its overlay folded, a handed-over Super Agent's child) follows its
  // session at most once a second and catches up the moment it is shown (hiddenRenderGate.ts).
  useEffect(() => {
    const gate = createHiddenRenderGate(force, () => session.minimized);
    const off = session.subscribe(gate.notify);
    return () => { off(); gate.dispose(); };
  }, [session]);
  const { vault, bus: projectBus } = useVaultId();
  const api = useApi();
  // This Mac's Eco mode, live: a pane nobody toggled shows it (shownContextHandoff).
  const [machineEco, setMachineEco] = useState(() => readAgentSettings().ecoMode);
  useEffect(() => onAgentSettings((cfg) => setMachineEco(cfg.ecoMode)), []);

  const conv = session.getModel();
  // The one step that draws the live browser: the last browser call in the transcript
  // (chat/browserHost.tsx). Recomputed only when the item list changes.
  const browserHostToolId = useMemo(() => lastBrowserToolId(conv.items), [conv.items]);
  const browserHost = useMemo(() => ({ sessionId: session.id, hostToolId: browserHostToolId }), [session.id, browserHostToolId]);
  // The account the server really spawned on; a session that asked for the default may not
  // be on the preferred one (see `ConversationModel.activeAccountId`).
  const runningAccountId = conv.activeAccountId || session.accountId;
  // The pinned shelf's whole state. Declared up here with the pane's other session-scoped
  // hooks because BOTH the shelf and the composer read from it: the composer squares its top
  // corners for exactly the states in which the shell grows a border, and asking the same
  // question twice is how those two drift apart.
  const shelf = useShelf(session, vault);
  const hasPendingQuestion = conv.pending.some((p) => p.kind === 'question');
  /** A permission card waits on the owner: the Super view's live steps line says so. */
  const waitingOnOwner = conv.pending.some((p) => p.kind === 'permission');
  const askRouting = useAskQuestionWatchdog(conv.items, hasPendingQuestion);

  /**
   * Live sessions in CONNECTED PROJECTS, opened by addressing one (`@acme-payments …`).
   *
   * Owned by the pane rather than the transcript for the same reason the background-shells
   * tray is: a peer session outlives the message that started it, can sit blocked on a
   * permission prompt, and must not scroll away while it does. `key` is monotonic so
   * addressing the same peer twice opens a SECOND session instead of remounting the first —
   * two questions to one project are two conversations, and silently reusing the socket
   * would throw away the first answer mid-stream.
   */
  const [peerSessions, setPeerSessions] = useState<Array<{ key: number; peer: PeerMention; prompt: string }>>([]);
  const peerKeyRef = useRef(0);
  /** Connected peers, fetched once per pane — lets a `peer-<vault>` envoy run wear that
   *  vault's logo and name in the sub-agent card, rail and drill-in. */
  const peers = usePeerMentions();

  /** This pane shows the Super Agent's conversation: its own window, or the hands-free phone's
   *  mirror of it (`superMirror`, an ordinary chat mode). The reply links read this. */
  const superView = session.mode === 'super' || session.superMirror;
  // The Super Agent's centre (plan r4 D2, D8): each event turn folds into ONE line; the owner
  // expands one with a click. The phone's mirror folds too, from the Mac's digest (PhoneAgenda).
  // Any other chat has no context and draws nothing new.
  const superCtx = useSuperEventContext(superView ? session.claudeId : null);
  // The Super chat's question view: its open questions and the owner cards its children left.
  const superQuestionView = useSuperQuestions(superView ? session.claudeId : null);
  // The one rule of where an owner card is drawn (cardPlacement.ts): every one in its place in the
  // transcript, where it arrived, waiting or settled; it scrolls with the chat like any message.
  const placedOwnerCards = useMemo(() => placeOwnerCards(ownerCardItemsOf(superQuestionView)).all, [superQuestionView]);
  // The cards each Super turn put on the stage, by its answer (turnCards.ts, owner 2026-11-08): read
  // from the turn's own tool results, so they outlive the stage. An answer whose cards did not
  // change keeps its object, so a streaming token never re-renders an earlier answer.
  const turnCardsRef = useRef<Map<string, TurnCards>>(new Map());
  const turnCards = useMemo(() => {
    if (!superView) return null;
    const next = turnCardsByAnswer([...conv.history, ...conv.items]);
    const prev = turnCardsRef.current;
    for (const [id, turn] of next) {
      const old = prev.get(id);
      if (old && sameTurnCards(old, turn)) next.set(id, old);
    }
    turnCardsRef.current = next;
    return next;
  }, [superView, conv.history, conv.items]);
  /** Whose Super this chat is: a member's (`m:<slug>`, its chat is bound to that member) or main's. */
  const paneMember = superMember || (session.mode === 'super' ? chatAgentFor(session.claudeId) : '');
  const paneSuperId: SuperId = paneMember ? memberSuperId(paneMember) : 'main';
  // Who the refusal card says wanted the call: the member's title when the record is a member's.
  const refusalWho = useSessionGrantItems(session.claudeId ?? null)?.memberTitle || paneMember || 'Claude';
  const { t } = useI18n();
  const [openEvents, setOpenEvents] = useState<ReadonlySet<string>>(() => new Set());
  const toggleEvent = useCallback((anchor: string) => setOpenEvents((prev) => {
    const next = new Set(prev);
    if (next.has(anchor)) next.delete(anchor); else next.add(anchor);
    return next;
  }), []);
  // A recap is the other way round (owner 2026-10-23): open unless the owner hid it, and a hide
  // lives only in this pane, so a reload draws every recap open again.
  const [hiddenRecaps, setHiddenRecaps] = useState<ReadonlySet<string>>(() => new Set());
  const toggleRecap = useCallback((anchor: string) => setHiddenRecaps((prev) => {
    const next = new Set(prev);
    if (next.has(anchor)) next.delete(anchor); else next.add(anchor);
    return next;
  }), []);

  const [slideOver, setSlideOver] = useState<SlideOverState>(null);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [pdf, setPdf] = useState<PdfState | null>(null);
  /** A board opened genuinely fullscreen (§1.7) — the ONLY overlay a board ever renders in
   *  now. Owned here, not by `SlideOver`, because a board has four entry points spread
   *  across this file, `BoardEmbed` and `TranscriptItem`, and a single owner is what makes
   *  all four converge on the same overlay instead of drifting back apart. */
  const [boardFull, setBoardFull] = useState<string | null>(null);
  /**
   * The message the next send quotes (state 11's ↩ Quote-reply).
   *
   * Held in `composerScratch` under the CONVERSATION id, not in this pane: a mode switch — or
   * a permission switch into Bypass, which the CLI refuses to apply live — respawns the
   * process, and this pane unmounts with it. "I am replying to THIS message" is a fact about
   * the conversation, not about the process, so it outlives the respawn for the same reason
   * the attachment chips beside it do. Local state mirrors the store so React re-renders.
   */
  const convId = session.claudeId;
  const [replyQuote, setReplyQuote] = useState<string | null>(() => readScratch(convId).quote);
  useEffect(() => {
    setReplyQuote(readScratch(convId).quote);
    return subscribeScratch(convId, (next) => setReplyQuote(next.quote));
  }, [convId]);
  /** Does this automation run have an unanswered question right now? Reported up by
   *  `AutomationQuestionSlot` (which owns the poll) so the composer can be replaced while
   *  it is open — see `AutomationQuestionComposerLock` for why that matters. Always false
   *  for an ordinary chat pane, which never mounts the slot. */
  const [hitlPending, setHitlPending] = useState(false);

  // ── Transcript scroll: one scroller, one session, one stick-to-bottom state ──────────
  //
  // Every mounted ChatPane re-renders whenever AgentSurface re-renders — which happens on
  // ANY session's busy/asking edge — so a scroll write that ran "after every render" meant
  // sending a message in one chat yanked its split neighbour's transcript around (owner
  // report 07-25). The auto-scroll below therefore keys on this session's CONVERSATION MODEL
  // identity: `conv` is a fresh object on every event THIS session applied, and the same
  // object for every render caused by anything else.
  const paneRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  /** `scrollTop` at the last scroll event — the direction signal `nextStickToBottom` reads. */
  const prevTopRef = useRef(0);
  /** When the user last asked to move UP — the other half of that signal. See below. */
  const upIntentAtRef = useRef(-Infinity);
  /** A scrollbar drag holds the gesture open: its scroll events span the whole press. */
  const draggingRef = useRef(false);
  /** The last touch Y, so a touch drag's direction can be read off consecutive moves. */
  const touchYRef = useRef(0);
  /** Where the reader is, for the re-home hook to put back — see `nextRestoreTop`. Held apart
   *  from `prevTopRef`, which is a raw per-event direction sample and is deliberately allowed
   *  to record positions (a clamp, a re-home's 0) that are nobody's reading position. */
  const restoreTopRef = useRef(0);
  /** Render mirror of `stickRef`, for the "jump to latest" affordance only. */
  const [pinned, setPinned] = useState(true);
  /** Is the view at the bottom, MEASURED (`pinned` means "follows", D2): the ↓ button reads it. */
  const [atBottom, setAtBottom] = useState(true);
  /** Measured, for readers outside render (the unread line: "at the bottom" means what he sees). */
  const atBottomRef = useRef(true);
  atBottomRef.current = atBottom;
  /** The reader has scrolled up: the phone's composer folds (`nextComposerFolded`). */
  const [composerFolded, setComposerFolded] = useState(false);

  /** In-flight re-assert frame, so a burst of pins during a stream schedules ONE. */
  const repinFrameRef = useRef(0);

  // `/login` in the composer and the peer panel's chrome fire and forget. A failure there is
  // not lost: the session is still signed out, so the sign-in banner stays up with its own
  // button, and that one reports the reason.
  const fireSignIn = useCallback(() => {
    onSignIn().catch(() => { /* see above */ });
  }, [onSignIn]);

  // The Super chat's ONE scroll owner (owner 2026-11-13, super/superScroll.ts, rule C): there
  // `stickRef` means "the view follows", and the follow never carries the new answer's start past
  // the top of the view. `superAnchorRef` names that start by an ITEM, never a scroll number (r1:
  // a number taken once went stale under a late history or a window trim): `own` = the item id of
  // his own send; `after` = the newest message row (`itemRows`) when the follow began (the next
  // message is the new answer), `afterId` its item id should the row be redrawn, `taken` once taken.
  // It is never taken while the scroller measures 0 (garaged) or a resumed history is still on its
  // way: until then the follow goes to the bottom uncapped. Reset whenever the follow begins;
  // never by the follow's own writes.
  const superRef = useRef(superView);
  superRef.current = superView;
  const superAnchorRef = useRef<SuperAnchor>({ own: null, after: null, afterId: null, taken: false });
  const historyPendingRef = useRef(false);
  historyPendingRef.current = !!conv.historyPending;
  /** The rows of the transcript, in order: never the reply lines' layer or the reveal button. */
  const transcriptRows = useCallback((): HTMLElement[] => {
    const inner = contentRef.current;
    if (!inner) return [];
    return Array.from(inner.children).filter((c): c is HTMLElement => c instanceof HTMLElement
      && !c.classList.contains('chat-reply-lines') && !c.classList.contains('chat-window-more')
      && !c.hasAttribute('data-items-end') && !c.hasAttribute('data-rows-cut'));
  }, []);
  /** The rows the follow may anchor on: messages, by a stable item id (`data-item-id`), above the
   *  `data-items-end` mark. Never a row the turn itself redraws or drops (the steps line, whose key
   *  flips when the answer starts; a feed's working row; a notice) and never what trails the items
   *  (a waiting card, a permission, the live "starting" line): the stop is always a message, the
   *  new answer the next message after it, and a lost anchor means the item is really gone (r2, r3). */
  const itemRows = useCallback((): HTMLElement[] => {
    const end = contentRef.current?.querySelector(':scope > [data-items-end]');
    return transcriptRows().filter((r) => !!r.dataset.itemId
      && (!end || !!(r.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING)));
  }, [transcriptRows]);
  /** The follow's starting point: the newest row now, once it can be measured (else left untaken,
   *  and the first follow step that can measure takes it). */
  const takeAnchor = useCallback((own: string | null) => {
    const el = scrollRef.current;
    const ready = !!el && el.clientHeight > 0 && !historyPendingRef.current;
    const last = ready ? itemRows().at(-1) ?? null : null;
    superAnchorRef.current = { own, after: last, afterId: last?.dataset.itemId ?? null, taken: ready };
  }, [itemRows]);
  /** A reveal chained to an older page still on its way (`chainedRevealStep`). */
  const chainRevealRef = useRef(false);
  // ── The scroll's React mirrors wait for the scroll to stop, on a touch screen ─────────
  // (owner 2026-12-12, iPhone: "kayarken aşağı dönmeye karar veriyorum ... uygulama bir süre bana
  // tepki vermiyor"; "gelen mesaj stream olurken ekranımız sarsa sarsa geliyor"). On a phone the
  // scroll is the compositor's: it keeps moving while the page's script is busy, and everything
  // the script does meanwhile lands late, in a lump. Each scroll event used to flip React state
  // (the ↓ button's `atBottom`, `pinned`, the composer's fold), and every flip re-rendered the
  // whole pane (measured 50-80 ms on a seven-answer chat in the iOS Simulator) and the fold
  // re-laid the composer, shrinking the scroller under a fling: a 160-240 ms freeze mid-gesture.
  // The REFS (what the follow and the hold read) still change per event; the React mirrors of
  // them are applied once the scroller has been quiet for SCROLL_MIRROR_QUIET_MS. A computer's
  // wheel scroll keeps them per event, as before.
  const mirrorQueueRef = useRef<(() => void)[]>([]);
  const mirrorTimerRef = useRef(0);
  const scrollMirror = useCallback((fn: () => void) => {
    if (!scrollMirrorsWait()) { fn(); return; }
    mirrorQueueRef.current.push(fn);
    window.clearTimeout(mirrorTimerRef.current);
    mirrorTimerRef.current = window.setTimeout(() => {
      const queue = mirrorQueueRef.current;
      mirrorQueueRef.current = [];
      for (const f of queue) f();
    }, SCROLL_MIRROR_QUIET_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(mirrorTimerRef.current), []);

  const setStick = useCallback((next: boolean, fromScroll = false) => {
    // Back at the bottom: a reveal still waiting on an older page is no longer wanted.
    if (next) chainRevealRef.current = false;
    // The follow begins afresh (his arrival at the bottom): what is on screen now is read, so the
    // new answer is the row after today's newest.
    if (next && !stickRef.current) takeAnchor(null);
    // A view he takes (a find, a reply jump, the divider, his own scroll up) ends the follow's
    // glide here, the ONE release point, so it is never pulled back. Only the RELEASE (following
    // -> not) ends it: the follow's own stop clears stickRef itself, and the scroll events of its
    // last glide then re-confirm "not following" here every frame; those must let it reach the
    // cap. His own input stops the glide on its own (shouldWrite reads lastActivityAtRef).
    if (followReleased(stickRef.current, next)) stopGlide(scrollRef.current);
    stickRef.current = next;
    const mirrorIt = () => {
      setPinned((prev) => (prev === next ? prev : next));
      // Not every return to the bottom scrolls (a send at the bottom, a jump already there).
      if (next) setComposerFolded(false);
    };
    if (fromScroll) scrollMirror(mirrorIt); else mirrorIt();
  }, [takeAnchor, scrollMirror]);

  /** The new answer's start, in scroll coordinates; null: nothing new yet (or no follow begun);
   *  ANCHOR_GONE: the row it was measured from is gone, so the follow stops where it stands (D4). */
  const superAnchorTop = useCallback((el: HTMLElement): number | null => {
    const at = superAnchorRef.current;
    const rows = itemRows();
    const scale = screenScaleOf(el) || 1;
    const spans = rows.map((r) => ({ top: contentTopOf(r, el), height: r.getBoundingClientRect().height / scale }));
    let i = -1;
    if (at.own) {
      const own = rows.findIndex((r) => r.dataset.itemId === at.own);
      // A phone stays at the bottom after his send until the ANSWER's start reaches the top (owner
      // 2026-12-12: "en aşağıdayım artık en aşağıda değilim oluyor": the stop at his own one-line
      // message left him off the end two lines into the answer). A computer keeps rule C as it was.
      if (scrollMirrorsWait() && own >= 0) {
        i = answerAfterOwn(rows.length, own);
        if (i < 0) return null;
      } else i = ownAnchorIndex(spans, own, el.clientHeight, RAIL_CLEARANCE);
    }
    // An ordinary chat stops for HIS send only, as Claude Desktop does: there are no event turns
    // there, and a resumed history arriving row by row is no new answer (else the opening landed
    // at the top). No send to stop at: the follow goes to the end.
    if (i < 0 && !superRef.current) return null;
    if (i < 0) {
      if (!at.taken) {
        if (el.clientHeight > 0 && !historyPendingRef.current) {
          const last = rows.at(-1) ?? null;
          superAnchorRef.current = { ...at, after: last, afterId: last?.dataset.itemId ?? null, taken: true };
        }
        return null;
      }
      let after = at.after ? rows.indexOf(at.after) : -1;
      // Redrawn under another element (a live row swapped for its history twin): find it by id.
      if (after < 0 && at.afterId) after = rows.findIndex((r) => r.dataset.itemId === at.afterId);
      // Its row is gone (trimmed, re-id'd): never guess, the follow disarms where it stands (D4).
      if (after < 0 && (at.after || at.afterId)) return ANCHOR_GONE;
      i = answerRowAfter(rows.length, after);
    }
    if (i < 0) return null;
    // A reply strip above the row starts it.
    const host = rows[i].previousElementSibling;
    return host instanceof HTMLElement && host.hasAttribute('data-reply-strip') && host.parentElement === contentRef.current ? contentTopOf(host, el) : spans[i].top;
  }, [itemRows]);
  /** Is a turn running, and when he last sent: what the follow glides for (`followGlides`). */
  const busyRef = useRef(false);
  busyRef.current = !!session.busy;
  const sentAtRef = useRef(-Infinity);
  /** `captureAnchor` is defined further down; the follow's stop re-takes the hold through this. */
  const captureAnchorRef = useRef<() => void>(() => {});
  /** The follow's glide on a phone (`easeStep`): one loop, its target re-aimed by every step. Any
   *  input of his ends it on the spot (the next frame finds `shouldWrite` false). */
  const easeFollowTo = useCallback((el: HTMLElement, target: number) => {
    glideScrollTo(el, target,
      // A view he took is never pulled back: setStick(false) stops this glide (the one release
      // point). The follow's own stop does not, so its last glide lands on the cap.
      (from, to) => !glideRef.current && shouldWrite(from, to, inputAt(), performance.now()),
      (top) => { prevTopRef.current = top; restoreTopRef.current = top; }, 'live');
  }, []);
  /** A phone that follows: the browser's own pull-back of the offset (a row at the end giving way
   *  to its stand-in, `glideFrom`) is put back before it is drawn, and before anything notes the
   *  pulled-back place as where the view is. Never during a move of his, a jump, or a box change.
   *  Asked only where the LIST was just redrawn (the pin's layout effect, the size observer),
   *  never from a scroll event: a scroll the pane did not write and no redraw made (the browser
   *  bringing a focused field into view, an assistive scroll) is a real move and stays.
   *  Every guard that reads no layout comes first: a computer and a view that does not follow
   *  pay nothing for it (CPU RCA K3). */
  const undoPullBack = useCallback((el: HTMLElement) => {
    if (!stickRef.current || glideRef.current || jumpHeldRef.current || !scrollMirrorsWait()) return;
    if (userDriving() || performance.now() - inputAt() < INPUT_QUIET_MS) return;
    const back = glideFrom(el.scrollTop, el.scrollHeight - el.clientHeight, el.clientHeight, viewEdgeOf(el));
    if (back - el.scrollTop < 1) return;
    setScrollTop(el, back);
    prevTopRef.current = el.scrollTop;
    restoreTopRef.current = el.scrollTop;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reads refs only
  }, []);
  /** One follow step of the Super chat: to the bottom, capped at the new answer's start; at the cap
   *  the follow ends and the view rests where it is. Writes nothing during his own gesture. */
  const superStep = useCallback((el: HTMLElement) => {
    if (!stickRef.current || glideRef.current) return;
    const { top, stop } = followStep({
      scrollTop: el.scrollTop,
      maxTop: el.scrollHeight - el.clientHeight,
      anchorTop: superAnchorTop(el),
      clearance: RAIL_CLEARANCE,
    });
    if (shouldWrite(el.scrollTop, top, inputAt(), performance.now())) {
      // A phone glides to growth he is watching arrive (`followGlides`); everything else, and a
      // computer's view, lands at once, in this frame.
      if (scrollMirrorsWait() && followGlides({
        distance: top - el.scrollTop, view: el.clientHeight, busy: !!busyRef.current,
        sinceSendMs: performance.now() - sentAtRef.current, gliding: gliding(el),
      })) easeFollowTo(el, top);
      else {
        stopGlide(el);
        setScrollTop(el, top);
        prevTopRef.current = el.scrollTop;
        restoreTopRef.current = el.scrollTop;
      }
    }
    if (stop) {
      stickRef.current = false;
      setPinned(false);
      captureAnchorRef.current();
    }
  }, [superAnchorTop, easeFollowTo]);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    // A minimized pane's container is parked in the detached garage: it measures 0 and
    // cannot be scrolled. The observer below re-runs this the moment it is re-homed.
    if (!el || el.clientHeight === 0) return;
    // ONE owner for every chat (owner 2026-11-15, "okunmamış kısımlarda claude gibi"): the follow
    // goes to the bottom, capped at the new answer's start, as Claude Desktop does. Furniture
    // growing below the scroller (the shells tray, the composer) shrinks the scroller, and the
    // ResizeObserver on it runs this again, so a pinned view never rests short of the end.
    superStep(el);
    // Then once more next frame: furniture below the scroller that grows in the same frame (a
    // tray, the composer) moves the maximum without a scroll event (owner report 07-25).
    if (typeof requestAnimationFrame !== 'function' || repinFrameRef.current) return;
    repinFrameRef.current = requestAnimationFrame(() => {
      repinFrameRef.current = 0;
      const now = scrollRef.current;
      if (!now || !stickRef.current || now.clientHeight === 0) return;
      if (isAtBottom({ scrollTop: now.scrollTop, scrollHeight: now.scrollHeight, clientHeight: now.clientHeight })) return;
      superStep(now);
    });
  }, [superStep]);

  /** Rows are left out below the view (`nextRowsEnd`): the scroller's end is not the chat's end. */
  const rowsCutRef = useRef(false);
  /** A landing at the chat's end that waits for it to be mounted. */
  const landWhenMountedRef = useRef<{ own: string | null; ownRow: HTMLElement | null } | null>(null);
  const [, redrawWindow] = useReducer((n: number) => n + 1, 0);
  /** His own choice of the end (his send, Latest): straight to the bottom, the follow begins there.
   *  `own`: the item id of the message he just sent, the new answer's anchor. `ownRow`: his
   *  message's row when it has no item yet (a voice message still being written out). When what
   *  trails the list is taller than the view (a question card that waits), the view lands with his
   *  message on screen instead and rests there (`ownSendLanding`). */
  const placeAtBottom = useCallback((own: string | null, ownRow: HTMLElement | null = null) => {
    // The chat's end is not mounted (`nextRowsEnd`): it is mounted first, and the landing runs in
    // that same commit, before the paint.
    if (rowsCutRef.current) {
      landWhenMountedRef.current = { own, ownRow };
      redrawWindow();
      return;
    }
    const el = scrollRef.current;
    stickRef.current = true;
    setPinned(true);
    setComposerFolded(false);
    takeAnchor(own);
    if (own || ownRow) sentAtRef.current = performance.now();
    if (!el || el.clientHeight === 0) return;
    const row = ownRow ?? (own ? itemRows().find((r) => r.dataset.itemId === own) ?? null : null);
    const { top, short } = ownSendLanding({
      maxTop: el.scrollHeight - el.clientHeight,
      ownTop: row ? contentTopOf(row, el) : null,
      ownBottom: row ? contentTopOf(row, el) + row.offsetHeight : null,
      view: el.clientHeight,
      // Judged against the list at rest: a keyboard-shrunk box makes any message "more than fits".
      restView: el.clientHeight + keyboardShrink(),
      clearance: RAIL_CLEARANCE,
    });
    // Already there (a send at the bottom): no write, a zero-distance write is a frame's work for nothing.
    if (Math.abs(top - el.scrollTop) >= 1) {
      stopGlide(el);
      setScrollTop(el, top);
      prevTopRef.current = el.scrollTop;
      restoreTopRef.current = el.scrollTop;
    }
    if (short) {
      // His message is on screen and the end is not: the view rests here, the answer grows under it.
      stopGlide(el);
      stickRef.current = false;
      setPinned(false);
      setAtBottom(false);
      captureAnchorRef.current();
    }
  }, [takeAnchor, itemRows]);
  // A turn ended while the view follows: the next answer (an event turn, a report) starts fresh
  // from here, so the follow stops at ITS start, not at the start of the one just read.
  const busyNow = session.busy;
  const wasBusyRef = useRef(busyNow);
  useEffect(() => {
    const was = wasBusyRef.current;
    wasBusyRef.current = busyNow;
    if (!was || busyNow || !stickRef.current) return;
    // Parked off-screen (garaged): nothing can be measured, so his own send keeps the anchor and
    // the view he comes back to still stops at that answer's start (r1).
    const el = scrollRef.current;
    if (!el || el.clientHeight === 0) return;
    takeAnchor(null);
  }, [busyNow, takeAnchor]);

  useEffect(() => () => {
    if (repinFrameRef.current) cancelAnimationFrame(repinFrameRef.current);
  }, []);

  // A scroll event carries no hint of what caused it, and the transcript is a surface whose
  // content moves on its own constantly — so `nextStickToBottom` is told, per event, whether
  // the user asked to go UP. Nothing else may unpin the view.
  //
  // DIRECTION is the whole point. Tracking "a gesture happened" was not enough: the browser
  // clamps `scrollTop` when a block shrinks under a pinned view, and that clamp reaches the
  // scroll handler looking exactly like a scroll up (see nextStickToBottom's rule 2). Since
  // flicking DOWN to follow a streaming answer emits trackpad momentum for the rest of the
  // turn, the direction-blind window was open at precisely the moment the turn's cards
  // collapsed — so the view unpinned and stranded mid-transcript. A downward gesture now
  // CLOSES the window instead of refreshing it: following the answer can never license
  // leaving it.
  const markIntent = useCallback((intent: ScrollIntent) => {
    if (intent === 'up') upIntentAtRef.current = performance.now();
    else if (intent === 'down') upIntentAtRef.current = -Infinity;
  }, []);
  const userDriving = () => draggingRef.current || performance.now() - upIntentAtRef.current < GESTURE_MS;

  // ── Settle: when is the scroller OURS to write? ─────────────────────────────────────
  //
  // The scrollbar-drag lesson (see shouldAutoReveal) turned out to be one case of a class:
  // in this app's WKWebView the offset is animated out of process, so ANY gesture still in
  // flight — above all trackpad momentum, which keeps decaying for a second-plus after the
  // fingers lift — can overwrite a `scrollTop` the pane writes, or be killed dead by it.
  // Either one is the owner's "flicker" (report 08-01): the reveal's correction landing
  // mid-momentum either cascades (the drag trace, replayed) or stops the glide with a jerk.
  // Playwright cannot emit momentum, which is why 07-28's re-verification held 7/7 and the
  // report came back anyway.
  //
  // So every window mutation that is paid for by writing `scrollTop` now waits for QUIET:
  // no user input for SCROLL_SETTLE_MS. Tracked off INPUT events only (wheel/touch/key,
  // plus the drag's own flag) — never off scroll events, because our own pin re-asserts
  // dispatch those constantly while a turn streams, and counting them would hold the window
  // frozen forever. macOS momentum keeps emitting wheel events for its whole decay, so the
  // quiet timer genuinely outlives the animator.
  const lastActivityAtRef = useRef(-Infinity);
  /** A jump running: its frames write the offset, so neither the pin nor the hold may. */
  const glideRef = useRef<{ frame: number } | null>(null);
  /** Stops a running jump where it is, and the owner has the scroller again. */
  const stopGlideRef = useRef<() => void>(() => {});
  /** The reader was sent somewhere and has not moved since. Only their own input may pin the view
   *  again: a jump starts inside the bottom's slack, and `nextStickToBottom` rule 1 would read
   *  its first frames as arriving there, leaving the view pinned on its way up. */
  const jumpHeldRef = useRef(false);
  /** A finger is on the list. Finger-down IS his input, for as long as it stays down (owner
   *  2026-12-14 iPhone: "Sadece en alttayken ve durmuş pozisyondayken" yukarı kaymıyor). Only a
   *  MOVING finger used to count (touchmove), so at the end, at rest, with the list growing (a live
   *  row, a streamed line), the follow wrote the offset between his touch and his first move and
   *  pulled the list back under his finger. Every write guard reads `inputAt()`, never the bare ref.
   *  The fingers are counted by touch id, and a touch whose end never reaches us (its row left the
   *  DOM under the finger: WebKit sends the end to that detached row) stops counting after
   *  FINGER_STALE_MS without a touch event: a lost end can never freeze the follow. */
  const fingersRef = useRef<{ ids: Set<number>; at: number; moved: boolean }>({ ids: new Set(), at: 0, moved: false });
  const fingerDownRef = { get current() { const f = fingersRef.current; return f.ids.size > 0 && performance.now() - f.at < FINGER_STALE_MS; } };
  const inputAt = () => (fingerDownRef.current ? performance.now() : lastActivityAtRef.current);
  const markActivity = useCallback(() => {
    lastActivityAtRef.current = performance.now();
    jumpHeldRef.current = false;
    stopGlideRef.current();
  }, []);
  const catchUpTimerRef = useRef(0);
  useEffect(() => () => window.clearTimeout(catchUpTimerRef.current), []);
  /** His finger(s) lifted. A touch that MOVED (a drag) starts the quiet window here; a tap that did
   *  not leaves the activity time alone, as before (a tap on a message puts the keyboard away, and
   *  its slide must keep the bottom edge: the 13 Dec keyboard rule). Once the quiet ends, a view
   *  that still follows catches up with what arrived while he touched (the follow wrote nothing). */
  const fingersUp = (e: TouchEvent | React.TouchEvent) => {
    const f = fingersRef.current;
    for (const t of Array.from(e.changedTouches)) f.ids.delete(t.identifier);
    f.at = performance.now();
    if (f.ids.size > 0) return;
    if (f.moved) markActivity();
    f.moved = false;
    window.clearTimeout(catchUpTimerRef.current);
    catchUpTimerRef.current = window.setTimeout(() => { if (stickRef.current && !fingerDownRef.current) scrollToBottom(); }, INPUT_QUIET_MS + 20);
  };
  const fingersDown = (e: React.TouchEvent) => {
    stopGlide(scrollRef.current);
    const f = fingersRef.current;
    // A finger that went away unseen (stale) is no finger: start counting afresh.
    if (!fingerDownRef.current) { f.ids.clear(); f.moved = false; }
    for (const t of Array.from(e.changedTouches)) f.ids.add(t.identifier);
    f.at = performance.now();
    // The end goes to where the touch started, even once that row has left the list: hear it there.
    const target = e.target as EventTarget | null;
    if (target && 'addEventListener' in target) {
      // Its moves too: a detached row's touch still keeps the finger fresh and counts as a drag.
      const move = () => { if (!(target as Node).isConnected) { f.at = performance.now(); f.moved = true; markActivity(); } };
      const up = (ev: Event) => {
        target.removeEventListener('touchend', up); target.removeEventListener('touchcancel', up); target.removeEventListener('touchmove', move);
        if (!(target as Node).isConnected) fingersUp(ev as TouchEvent);
      };
      target.addEventListener('touchmove', move, { passive: true });
      target.addEventListener('touchend', up, { passive: true });
      target.addEventListener('touchcancel', up, { passive: true });
    }
  };
  /** Pending settled-reveal timer, so a burst of scroll events keeps exactly one alive. */
  const settleTimerRef = useRef(0);

  /**
   * Reveal once the scroller has settled. Re-armed by every scroll event that still wants a
   * reveal (so a momentum train that moves the offset keeps pushing it out) and self-re-armed
   * while input activity is fresher than {@link SCROLL_SETTLE_MS} (so a train that is clamped
   * at the ceiling — moving nothing, but still emitting wheel events — pushes it out too).
   * The conditions are re-checked at fire time: the reader may have scrolled back down, or a
   * drag may have started, in which case its release owns the reveal.
   */
  const armSettledReveal = useCallback(() => {
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    const tick = () => {
      settleTimerRef.current = 0;
      const wait = remainingSettleMs(performance.now(), inputAt());
      if (wait > 0) { settleTimerRef.current = window.setTimeout(tick, wait); return; }
      if (draggingRef.current) return;
      const el = scrollRef.current;
      if (!el || el.clientHeight === 0 || el.scrollTop >= revealZonePx(el.clientHeight)) return;
      revealEarlierRef.current();
    };
    settleTimerRef.current = window.setTimeout(tick, SCROLL_SETTLE_MS);
  }, []);

  useEffect(() => () => {
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
  }, []);

  // Pressing the scrollbar gutter is a scroll gesture; pressing a card is not — clicking one
  // open changes the content height, and counting that as "the user scrolled" would unpin
  // the view on a click that never touched the scrollbar.
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (e.clientX - el.getBoundingClientRect().left <= el.clientWidth) return;
    // A drag is unambiguous — it is the one gesture whose direction the scroll metrics can be
    // trusted for, because the pointer owns the scroller for the whole press.
    draggingRef.current = true;
    jumpHeldRef.current = false;
    stopGlideRef.current();
    const release = () => {
      draggingRef.current = false;
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      // The reveal the drag was not allowed to make (see the scroll handler). The thumb is
      // released, the offset is ours to correct again, so reading up to the ceiling by
      // dragging still extends the window — it just does it once, on release, instead of
      // once per frame while the browser is overwriting every correction.
      const el = scrollRef.current;
      if (el && el.clientHeight > 0 && el.scrollTop < revealZonePx(el.clientHeight)) revealEarlierRef.current();
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
  };

  /** `revealEarlier` for the pointer-release handler above, which is created before it and
   *  must not close over one render's copy — the press outlives several renders. */
  const revealEarlierRef = useRef<() => void>(() => {});

  // ── The quest: this chat's agent work as parties, a map, and a family tree ──────────
  //
  // Read off the WHOLE conversation, not the window: a round's number, a stage reached, a
  // judge's second visit all depend on what came before, and scrolling must not renumber them.
  // A party is one dispatch batch (see `partyBatches`), drawn as one card where its first call
  // sat. Only Plan and Develop chats are quests; the parties are drawn in every mode.
  // The live items as last read here: the same list until the quest would read a difference, so a
  // streamed token rebuilds none of what is derived below (`sameQuestItems`).
  const questLive = useRef(conv.items);
  if (!sameQuestItems(questLive.current, conv.items)) questLive.current = conv.items;
  const questItems = questLive.current;
  const questEntries = useMemo(() => [...conv.history, ...questItems], [conv.history, questItems]);
  // Where a new Claude conversation opens (super-gecmis-kayip): each earlier conversation's first
  // row in the joined history, and the first row after a handoff that ran while this pane watched.
  // An event turn of the conversation before never runs past one.
  const liveBreak = typeof conv.handoff?.at === 'number' ? conv.items[conv.handoff.at]?.id : undefined;
  const conversationBreaks = useMemo(() => {
    const ids = [...(conv.historyBreaks ?? []), ...(liveBreak ? [liveBreak] : [])];
    return ids.length ? new Set(ids) : undefined;
  }, [conv.historyBreaks, liveBreak]);
  // Which Super answer is to which owner message (owner 2026-10-23): ONE pass over the whole
  // conversation, so the window, the history divider and the notices only look it up.
  const replyMap = useMemo(() => (superView ? replyGroups(questEntries) : null), [superView, questEntries]);
  const replyItems = useMemo(
    () => (superView ? new Map(questEntries.map((it) => [it.id, it] as const)) : null),
    [superView, questEntries],
  );
  // A SECTIONED answer's heads (owner 2026-10-24, pick A), as plain data. Each text's array keeps
  // its identity while its heads are unchanged, so another stream's token never redraws it.
  const replyHeadsCache = useRef<Map<string, ReplyHead[]>>(new Map());
  const replyHeads = useMemo(() => {
    if (!replyMap || !replyItems) return null;
    const next = headsById(replyMap, replyItems, (id, max) => ownerQuote(replyItems.get(id), max), replyHeadsCache.current, (id) => ownerMedia(replyItems.get(id)));
    replyHeadsCache.current = next;
    return next;
  }, [replyMap, replyItems]);
  // ── An agenda row's thread (ajanda-filtre C4) ──────────────────────────────────────
  // The derived layers above keep reading the FULL conversation; the filter only changes what is
  // drawn (the window below runs over the thread's subsequence) and when reads are applied.
  const threadSid = superView ? session.claudeId ?? null : null;
  const threadFilter = useThreadFilter(threadSid);
  const threadAsks = useMemo<AskRef[]>(
    () => (threadFilter ? [...placeQuestionCards(questEntries).values()].flat().map(({ item, kind, toolItemId }) => ({ item, kind, toolItemId })) : []),
    [threadFilter, questEntries],
  );
  // A card's job, from its queue item (a question card carries only its item id).
  const queueSessionOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const q of [...(superQuestionView?.open ?? []), ...(superQuestionView?.cards ?? []), ...(superQuestionView?.members ?? [])]) if (q.sessionId) m.set(q.id, q.sessionId);
    return m;
  }, [superQuestionView]);
  // ajanda-baglar: a line whose messages were said before a handoff opened this conversation reads
  // the earlier ones of its chain (`loadEarlier`), only while that filter is on; the full chat
  // never draws them.
  const earlierSince = useMemo(() => (threadFilter ? earlierNeeded(questEntries, threadFilter.key) : null), [threadFilter, questEntries]);
  const [earlier, setEarlier] = useState<{ sid: string; since: number; items: ChatItem[] } | null>(null);
  useEffect(() => {
    if (!threadSid || earlierSince === null || !session.loadEarlier) return undefined;
    if (earlier && earlier.sid === threadSid && earlier.since <= earlierSince) return undefined;
    let live = true;
    // The pane holds the newest rows only: the words said before its oldest row come too.
    const held = questEntries.reduce((m, e) => { const t = (e as { ts?: number }).ts; return typeof t === "number" && t > 0 && t < m ? t : m; }, Infinity);
    void session.loadEarlier(earlierSince, Number.isFinite(held) ? held : undefined).then((items) => {
      // A failed read is never kept as "nothing there": the next press asks again.
      if (live && items) setEarlier({ sid: threadSid, since: earlierSince, items });
    });
    return () => { live = false; };
    // questEntries is read for the held edge only; a new row does not ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadSid, earlierSince, session, earlier]);
  const earlierItems = useMemo(() => (threadFilter && earlier && earlier.sid === threadSid && earlier.items.length ? earlier.items : null), [threadFilter, earlier, threadSid]);
  const threadEntries = useMemo(() => (earlierItems ? [...earlierItems, ...questEntries] : questEntries), [earlierItems, questEntries]);
  const threadGroups = useMemo(() => (earlierItems ? replyGroups(threadEntries) : replyMap), [earlierItems, threadEntries, replyMap]);
  const thread = useMemo(() => (threadFilter
    ? lineThread(threadEntries, threadFilter.key, threadAsks, threadSid, {
      cards: [...(superQuestionView?.open ?? []), ...(superQuestionView?.cards ?? [])].map((q) => ({ item: q.id, sessionId: q.sessionId })),
      ...(threadGroups ? { groups: threadGroups } : {}),
    })
    : null), [threadFilter, threadEntries, threadAsks, threadSid, superQuestionView, threadGroups]);
  /** Whether a card is drawn: always, unless a filter is on and the card is not in its thread. */
  const threadShows = useCallback((c: ThreadCard) => !thread || thread.card({ ...c, sessionId: c.sessionId ?? queueSessionOf.get(c.item) }), [thread, queueSessionOf]);
  /** For the question line: an open question whose card the filter hides counts as away. */
  const threadHidesCard = useMemo(() => (thread ? (item: string) => !threadShows({ item }) : null), [thread, threadShows]);
  const viewHistory = useMemo(() => (thread ? [...(earlierItems ?? []), ...conv.history].filter((it) => thread.entries.has(it.id)) : conv.history), [thread, earlierItems, conv.history]);
  const viewItems = useMemo(() => (thread ? conv.items.filter((it) => thread.entries.has(it.id)) : conv.items), [thread, conv.items]);
  // The card doors (showQuestionCard, showOwnerSlot, showMemberCard) ask this before giving up.
  useEffect(() => {
    if (!threadSid || !thread) return undefined;
    setThreadHider(threadSid, (item) => !threadShows({ item }));
    return () => setThreadHider(threadSid, null);
  }, [threadSid, thread, threadShows]);

  // Headless teammates: `claude -p` runs this conversation registered or launched with an id,
  // read off their own transcripts. Folded into the runs here, once, so every party, rail and
  // drill-in below sees one list — a builder launched detached, or still going after this
  // session ended, is a party member like any other.
  const launchedIds = useMemo(() => launchedSessionIds(questEntries), [questEntries]);
  const teammateAnchors = useMemo(() => anchorsBySession(questEntries), [questEntries]);
  const mentionedIds = useMemo(() => [...teammateAnchors.keys()], [teammateAnchors]);
  const teammates = useHeadlessTeammates(session.claudeId, launchedIds, mentionedIds, session.busy).data?.teammates;
  const runsWithTeammates = useMemo(
    () => withTeammates(conv.subAgents, teammates ?? [], teammateAnchors, Date.now()),
    [conv.subAgents, teammates, teammateAnchors],
  );
  // Every run an AI Team member (this project's or a global one) is wears that member's name and
  // face, resolved here once so the card, rail, board, report and drill-in all agree.
  const agentRuns = useRunMembers(runsWithTeammates);
  const parties = useMemo(() => partyBatches(questEntries, agentRuns), [questEntries, agentRuns]);
  /** Running teammates, docked in the tray over the composer (see BackgroundShellsTray). */
  const runningTeammates = useMemo(
    () => agentRuns.filter((r) => isTeammateRun(r) && r.status === 'running'),
    [agentRuns],
  );
  // The tab and dock chip only see the turn; while any agent this chat started is still
  // running, the work is not done, so they keep reading `working`. Plain background shells
  // (a dev server) do not count: they can run for hours without being "the work".
  // Only teammates: the session reads its own runs itself (agentRunRunning), so nothing here can
  // leave it saying `working` after they end.
  const teammatesWorking = agentRuns.some((r) => isTeammateRun(r) && r.status === 'running');
  useEffect(() => { session.setAgentsWorking(teammatesWorking); }, [session, teammatesWorking]);
  const questMode = mode === 'plan' || mode === 'develop' ? mode : null;
  const questSlug = useMemo(() => (questMode ? questTaskSlug(questEntries) : null), [questMode, questEntries]);
  const questProgress = useTaskProgress(questSlug, session.status === 'open').data ?? null;
  const quest = useMemo(
    () => (questMode ? deriveChatQuest({ mode: questMode, entries: questEntries, parties, progress: questProgress }) : null),
    [questMode, questEntries, parties, questProgress],
  );
  // A plan built nothing, so it has no receipt.
  const lineage = useMemo(
    () => (questMode === 'develop' ? chatLineage(parties, questEntries) : null),
    [questMode, parties, questEntries],
  );
  /** Live runs only: a party can hold transcript calls rebuilt as "ghost" runs (a resumed
   *  chat), which feed the quest but are not agents anyone can drill into. */
  const liveRunIds = useMemo(() => new Set(agentRuns.map((r) => r.taskId)), [agentRuns]);
  const liveRunsOf = (p: Party): SubAgentRun[] => p.runs.filter((r) => liveRunIds.has(r.taskId));
  const drawnParties = parties.filter((p) => !p.ghost && liveRunsOf(p).length > 0);
  /** The "fresh eyes" explainer is said once per chat: on the first judging party's card. */
  const firstJudgePartyId = drawnParties.find((p) => isJudgeRole(p.lead))?.id ?? null;
  /** Every party drawn after an entry, in party order: two waves placed by time can land after
   *  the same message, and neither may push the other out to the tail. */
  const partyByAnchor = new Map<string, Party[]>();
  for (const p of drawnParties) {
    if (p.anchorEntryId) partyByAnchor.set(p.anchorEntryId, [...(partyByAnchor.get(p.anchorEntryId) ?? []), p]);
  }
  /** The party the pinned rail summarizes: the newest one still at work, else the newest. The
   *  rail only ever shows while a run is going, so the fallback just keeps the ref measured. */
  const railParty = [...drawnParties].reverse().find((p) => liveRunsOf(p).some((r) => r.status === 'running'))
    ?? drawnParties[drawnParties.length - 1] ?? null;
  /** A chat with a team board pins nothing over its transcript: the board on the live rail is
   *  already the run, opening on its own once the card scrolls away, and a pinned strip under
   *  it drew the same team a third time (owner 2026-10-04). */
  const teamBoardShows = teamBoardState(drawnParties, liveRunsOf).shows;
  /** The Bash calls that started a headless teammate. Each keeps its own row (the party card
   *  follows the first), so none may fold into a run of plain steps. */
  const headlessToolUseIds = new Set(
    agentRuns.filter((r) => isHeadlessAgentShell(r) || isTeammateRun(r)).map((r) => r.toolUseId).filter((id): id is string => !!id),
  );
  /** Quest-map bookkeeping on its own (`dreamcontext goal-live …`): nothing alone, a quiet line
   *  inside a work beat. A goal-live call chained onto real work is not this. */
  const isQuestOnlyItem = (item: ChatItem): boolean => item.kind === 'tool' && isQuestStep(item);

  // ── What a slice RENDERS AS: the two predicates the window and the transcript share ──
  //
  // Declared here, above the window, rather than beside the transcript pass they were written
  // for. The window used to count entries and entries alone, so it needed to know nothing
  // about what an entry looked like; now it has a card floor (chatEntities' card section) and
  // "how many cards is this slice" is a question only these two can answer.

  const suppressedToolUseIds = subAgentToolUseIds(conv.subAgents);
  // The mode this conversation is ACTUALLY running in, as the CLI itself reported it
  // (init frame, or a successful mid-session `set_permission_mode`) — NOT the remembered
  // `permissionMode` prop, which is only the default for the NEXT session and would
  // mislabel a session the user switched after it started.
  const inBypass = conv.permissionMode ? conv.permissionMode === 'bypassPermissions' : (idleBypass ?? session.bypass);

  // Tool RUNS (owner report 08-01): a contiguous stretch of tool calls renders as ONE
  // collapsing card instead of N. What may join a run is exactly "what renders as a plain tool
  // card" — `itemNode`'s other branches produce something else (the sub-agent group card, a
  // drawn board, a bypass receipt riding along in a Fragment), and those must BREAK a run
  // rather than disappear into one. Hence this mirrors those branches rather than just testing
  // `kind === 'tool'`.
  const isPlainToolCard = (item: ChatItem): boolean => {
    // Written thinking between two steps folds into the plain Chat's line and shows among its
    // rows when opened (owner 2026-11-28); it never forms a line on its own (`weighsNothing`).
    // The Super view draws no thinking (`rendersNothing`).
    if (item.kind === 'thinking') return !superView && !!item.text;
    if (item.kind !== 'tool') return false;
    if (suppressedToolUseIds.has(item.toolUseId)) return false;
    // A headless teammate's Bash call keeps its own row, and the first one of a batch is where
    // its party card goes (just after it). A card cannot sit inside a folded run.
    if (headlessToolUseIds.has(item.toolUseId) || partyByAnchor.has(item.id)) return false;
    if (drawnBoardOf(item)) return false;
    if (inBypass && guardedCommandOf(item)) return false;
    // Quest-map bookkeeping is a `dreamcontext` call too, but it is not news: it may ride
    // inside a run (as a quiet line) and must never break one. Checked before the rule below,
    // which would otherwise give it a row of its own. `segmentToolRuns` is told it weighs
    // nothing, so it never lifts two real steps into a run by itself.
    if (isQuestOnlyItem(item)) return true;
    // A `dreamcontext present` call is its own row in the plain Chat: the files it put on the
    // right are what the owner looks at.
    if (!superView && presentedBy(item)) return false;
    // Every other step folds into one quiet line (`SuperStepsLine`), in the Super view (owner
    // 2026-11-06, draft A) and in the plain Chat (owner 2026-11-28, "bu olabilir"), a
    // dreamcontext call included. The 08-01 rule that gave each dreamcontext call its own row
    // existed so a write to the brain was never hidden in a fold; the landed chip now names
    // every write by kind ("Task created · Task status → in_review", `stepChanges`). A failed
    // step folds in with the rest (owner 2026-11-14), counted on the chip. Only a member's
    // answer to Super (`super team done`, drawn as a quote) keeps its own place.
    return teamDoneOf(item) === null;
  };
  /** One step is already a line: the quiet line replaces every step card, in every view. */
  const minToolRun = 1;
  /** What never makes a line on its own: quest-map bookkeeping, and written thinking. */
  const weighsNothing = (item: ChatItem): boolean => item.kind === 'thinking' || isQuestOnlyItem(item);

  // What renders as NOTHING (owner report 08-02) — the other half of `isPlainToolCard`, and
  // the reason grouping looked broken in the field. A thinking model opens a thinking block
  // before nearly every tool call, and when that block is the encrypted kind the CLI streams it
  // with NO text at all (`thinking: ""`, signature only) — an item that draws zero pixels.
  // Between every pair of calls sat one of these, so a 19-call stretch segmented into runs of
  // one and two, every one of them under MIN_TOOL_RUN, and the reader saw 19 ungrouped rows
  // with visibly nothing between them. A run must break on what the reader can SEE; an item
  // that renders nothing is an absence, not a boundary, so `segmentToolRuns` holds it instead
  // of ending the run — and the card count skips it for the same reason.
  //
  // Each branch mirrors an actual `return null` in the transcript's own components — nothing
  // is guessed invisible. A quest-map bookkeeping call is the third: `itemNode` draws nothing
  // for it on its own, so the card count and the live tail skip it too. (Inside a run it is
  // still groupable, and `segmentToolRuns` asks that first, so it rides along as a quiet line.)
  // The one null branch deliberately NOT mirrored is a party's second and later dispatch call
  // (`itemNode`: the party's card is already shown at the first): the FIRST one is visible and
  // breaks the stretch anyway, so the rest can only ever follow a break, never sit interior to
  // a run — mirroring it would buy nothing and would duplicate `renderedParties`' render-order
  // bookkeeping in a predicate that runs before rendering.
  const rendersNothing = (item: ChatItem): boolean => {
    // A party placed by time after this entry draws its card here, whatever the entry is.
    if (partyByAnchor.has(item.id)) return false;
    // The Super view draws no thinking at all (owner 2026-11-07, "hani nerede?"). What the CLI
    // streams as thinking is a SUMMARY written by another model: it paraphrases the Super's own
    // words and can carry the summarizer's note ("Bu üç blok da Claude'un kendi önceki metni…",
    // Acme transcript a4d8d7cb line 832). Shown, it read as the Super's answer while the real
    // one was never written. Only the Super's text reaches the owner; the live line says "Thinking".
    if (item.kind === 'thinking') return superView || !item.text; // ThinkingBlock's own null branch
    if (item.kind === 'text') return !item.text && item.done;  // AssistantMessage's null branch
    // A teammate registered on a bookkeeping call (`goal-live actor --session`, the one call
    // that names a detached builder's id) gets its party card THERE: the check above.
    return isQuestOnlyItem(item); // itemNode's quest single
  };
  /** THE one segmentation every slice goes through (history, live, a recap's body), so the same
   *  turn folds the same way live and after a reload: a lone thinking block never makes a line. */
  const segmentSteps = <T extends ChatItem>(piece: readonly T[]): RunSegment<T>[] =>
    segmentToolRuns(piece, isPlainToolCard, minToolRun, rendersNothing, weighsNothing);

  // ── Transcript window: how much of the conversation is actually mounted ─────────────
  //
  // See chatEntities' window section for the rules. Here is the WIRING, and its two
  // load-bearing halves:
  //
  //   • the head is normalized DURING RENDER, because the slice below needs the answer for
  //     THIS paint — deriving it in an effect would mount the wrong window first and then
  //     correct it, i.e. a visible flash on every event. `nextFirstShown` is idempotent
  //     under a repeat application, so the render this schedules converges at once (React
  //     supports exactly this "adjust state while rendering" shape);
  //   • the pin state is read from `stickRef`, NOT from the `pinned` render mirror, because
  //     the ref is updated synchronously inside the scroll handler while the mirror lands a
  //     render later. In that gap an arriving token would otherwise still see "pinned" and
  //     slide the window forward — pulling content out from above a reader who has just
  //     this instant scrolled up, which is the one thing rule 3 exists to prevent.
  //
  // The pin is ALSO gated on the scroller being settled. Re-sticking happens mid-gesture
  // (momentum carries the reader into the bottom and rule 1 pins immediately), and an
  // unsettled "pinned" here would snap the window to the tail in that same instant —
  // unmounting every row the reader had revealed, collapsing `scrollHeight` and forcing a
  // clamp + rewrite while the animator still owns the offset. That snap-under-momentum is
  // the "removing old entries breaks my scroll" half of the 08-01 flicker report. Frozen
  // until quiet, the snap runs at rest, where its pre-paint correction really is invisible.
  // (Read at render time, not reactively: if no event arrives after the quiet elapses, the
  // snap simply waits for the next one — a delay in a memory optimization, not a leak.)
  const [firstShownState, setFirstShownState] = useState(0);
  /** Find in chat: > 0 while its bar is open (the rule is with its keys, further down). */
  const [findSignal, setFindSignal] = useState(0);
  // …and where the mounted rows end (`nextRowsEnd`). Every shift of the index space below moves both.
  const [rowsEndState, setRowsEndState] = useState(0);
  /** This render's end: a shift found while rendering lands here, and is stored once below. Stored
   *  where it was found, the store below would overwrite it with one computed from the old end. */
  let rowsEndNow = rowsEndState;
  const allFeedItems: readonly FeedItem[] = feed?.items ?? NO_FEED;
  // An interleaved feed (a member's Super page): only runs older than the conversation take the
  // head of the window; the rest are drawn between its rows by time (`inlineFeed`, chatFeed.ts).
  const interleave = !!feed?.interleave;
  const convStartMs = interleave ? firstKnownTs(conv.history, conv.items) : null;
  const feedSplit = useMemo(
    () => (interleave ? splitFeedAt(allFeedItems, convStartMs) : { head: allFeedItems, inline: NO_FEED }),
    [interleave, allFeedItems, convStartMs],
  );
  const feedItems: readonly FeedItem[] = feedSplit.head;
  const inlineFeed: readonly FeedItem[] = feedSplit.inline;
  const feedLatest = useRef(feed);
  feedLatest.current = feed;
  const runReports = useRef(new Map<string, (text: string) => void>());
  const feedLen = feedItems.length;
  // The feed changed under the window (a page prepended, a live merge, a session moved to the
  // end): the head follows the ROW it pointed at, in this same render, so the mounted rows and
  // the reader's place do not move (`feedShift`). A chained reveal then continues the gesture.
  const [feedIds, setFeedIds] = useState<readonly string[]>(NO_IDS);
  if (feedIds.length !== feedLen || feedItems.some((it, i) => feedIds[i] !== it.id)) {
    const nextIds = feedItems.map((it) => it.id);
    const shifted = feedShift(feedIds, nextIds, firstShownState);
    setFeedIds(nextIds);
    if (shifted !== firstShownState) setFirstShownState(shifted);
    rowsEndNow = Math.max(0, rowsEndNow + nextIds.length - feedIds.length);
  }
  // The filter's way in and out (C4): entering lands on the thread's newest entry; leaving by ×,
  // Esc or the same row puts the full chat back where he was; leaving by the gate lets the jump
  // decide. Decided in render, like the feed shift above, so the window is right on first paint.
  const threadMode = threadFilter?.n ?? null;
  const [shownThreadMode, setShownThreadMode] = useState<number | null>(null);
  const threadRestoreRef = useRef<ThreadAnchor | null>(null);
  const threadLandRef = useRef(false);
  /** A filter came on, changed row or ended: the shown entries settle in once placed (below). */
  const threadAnimRef = useRef(false);
  if (threadMode !== shownThreadMode) {
    setShownThreadMode(threadMode);
    threadAnimRef.current = true;
    setFirstShownState(Number.MAX_SAFE_INTEGER);
    rowsEndNow = Number.MAX_SAFE_INTEGER;
    threadRestoreRef.current = null;
    threadLandRef.current = false;
    if (threadMode !== null && threadSid) {
      if (shownThreadMode === null) setThreadAnchor(threadSid, readThreadAnchor(scrollRef.current, stickRef.current, (id) => questEntries.find((it) => it.id === id)));
      threadLandRef.current = true;
    } else if (threadSid) {
      const c = lastClearOf(threadSid);
      if (c?.reason === 'user' && c.was.anchor) {
        threadRestoreRef.current = c.was.anchor;
        const at = anchorIndex(c.was.anchor, conv.history, conv.items);
        if (!c.was.anchor.stick && at >= 0) {
          // He was reading above the bottom: the follow lets go NOW, before this render's window
          // head is computed, or a pinned window snaps back to the tail and his place is not
          // mounted (the layout effect below then confirms it with setStick(false)).
          stickRef.current = false;
          setFirstShownState(feedLen + Math.max(0, at - 2));
          rowsEndNow = 0;
        }
      } else if (c?.reason !== 'gate') threadLandRef.current = true;
    }
  }
  // An earlier conversation's page landed at the head of the history (super-gecmis-kayip): a head
  // inside the history follows the row it pointed at, in this same render, like the feed's above.
  const histHead = viewHistory.length ? viewHistory[0].id : null;
  const [shownHistHead, setShownHistHead] = useState<string | null>(null);
  if (histHead !== shownHistHead) {
    setShownHistHead(histHead);
    const k = shownHistHead ? viewHistory.findIndex((it) => it.id === shownHistHead) : -1;
    if (k > 0) setFirstShownState((s) => (s >= feedLen && s < Number.MAX_SAFE_INTEGER ? s + k : s));
  }
  // The lower edge follows any change of the history's length, its first landing included: that
  // one comes in above live rows he may be reading.
  const convLen = viewHistory.length + viewItems.length;
  const convLenRef = useRef(convLen);
  const [shownHistLen, setShownHistLen] = useState(viewHistory.length);
  if (viewHistory.length !== shownHistLen) {
    setShownHistLen(viewHistory.length);
    rowsEndNow = rowsEndAfterHistory(rowsEndNow, { feedLen, before: convLenRef.current, after: convLen });
  }
  useLayoutEffect(() => { convLenRef.current = convLen; }, [convLen]);
  // The thread filter reads its own earlier words (loadEarlier); the full chat pages the chain.
  const historyHasMore = !!conv.historyMore && !thread && !!session.loadOlderHistory;
  const windowTotal = feedLen + viewHistory.length + viewItems.length;
  const settledNow = remainingSettleMs(performance.now(), inputAt()) === 0;
  // The conversation as ONE index space for the card walk — the concatenation the window has
  // always been an index into, read without ever building it (a resumed history is thousands
  // of entries and this runs per streamed token).
  const cardWindow: CardWindow<ChatItem> = {
    total: windowTotal,
    entryAt: (i) => (i < feedLen ? feedItems[i]
      : i < feedLen + viewHistory.length ? viewHistory[i - feedLen] : viewItems[i - feedLen - viewHistory.length]),
    isGroupable: isPlainToolCard,
    rendersNothing,
    minRun: minToolRun,
  };
  // The CARD floor: how far back the following window has to reach for the transcript to hold
  // WINDOW_TAIL_CARDS things the reader can see. In an ordinary conversation this stops after
  // ~20 entries and the entry tail (40) is wider, so it changes nothing at all; it only bites
  // when a window's worth of entries has folded into a card or two and left nothing to scroll.
  const tailHead = headForCards(WINDOW_TAIL_CARDS, WINDOW_MAX_ENTRIES, cardWindow);
  // Going to the end over rows that were left out: the window moves there whole, at once. Waiting
  // for the scroller to settle, or keeping the head, would mount everything in between.
  const toEnd = stickRef.current || landWhenMountedRef.current !== null;
  const firstShown = toEnd && rowsCutRef.current
    ? Math.min(Math.max(0, windowTotal - WINDOW_TAIL), tailHead)
    : nextFirstShown(firstShownState, { total: windowTotal, pinned: stickRef.current && settledNow, tailHead });
  if (firstShown !== firstShownState) setFirstShownState(firstShown);
  const { hiddenCount, historyFrom, itemsFrom, showsHistory, feedFrom } = splitWindow(
    viewHistory.length, viewItems.length, firstShown, feedLen,
  );
  // Find in chat reads the mounted rows, so an open find bar has them all below the head.
  const rowsEnd = nextRowsEnd(rowsEndNow, { total: windowTotal, firstShown, following: toEnd || findSignal > 0 });
  if (rowsEnd !== rowsEndState) setRowsEndState(rowsEnd);
  const rowsCut = rowsEnd < windowTotal;
  rowsCutRef.current = rowsCut;
  /** The feed is drawn whole: only the conversation's own rows are left out. */
  const historyTo = Math.max(0, rowsEnd - feedLen);
  const itemsTo = Math.max(0, rowsEnd - feedLen - viewHistory.length);
  const notMountedYet = useCallback((itemId: string): boolean => {
    if (!rowsCut) return false;
    for (let i = viewItems.length - 1; i >= itemsTo; i -= 1) if (viewItems[i].id === itemId) return true;
    for (let i = viewHistory.length - 1; i >= historyTo; i -= 1) if (viewHistory[i].id === itemId) return true;
    return false;
  }, [rowsCut, viewItems, viewHistory, itemsTo, historyTo]);
  const feedHasMore = !!feed && feed.hasMore && !feed.loading && !feed.failed;

  // ── The hold: what keeps an unpinned reader exactly where they are ──────────────────
  //
  // While the view follows the bottom, the bottom IS the anchor and `scrollToBottom` is the
  // whole story. The moment a reader scrolls up, that inverts: their scroll position is only
  // meaningful relative to the CONTENT, and this transcript's content above them changes
  // height constantly and asynchronously — an image or clip in a revealed message finishing
  // its load, a code block growing its copy bar in a post-paint decoration pass, a tool card
  // being expanded, a rewind truncating rows. Every one of those slides them off what they
  // were reading, with no cause they can see.
  //
  // Nothing absorbs that for us. The scroller sets `overflow-anchor: none` (see ChatPane.css)
  // and the app ships in a WKWebView, so the browser's own scroll anchoring is not the safety
  // net it would be on the web. What used to exist here was narrower than the problem: an
  // anchor armed for the duration of ONE reveal commit, released immediately after. It held
  // the prepend and nothing else — so the reveal's own images, arriving a few hundred
  // milliseconds later with nothing left watching, pushed the reader down anyway. That is the
  // 07-28 report ("I scroll up, you suddenly load the history, and my place moves") and it is
  // why the anchor below is HELD for as long as the reader is unpinned rather than armed per
  // reveal.
  //
  /** The key the accruing steps line is drawn under, by step (`runKeyFor`). */
  const liveRunKeysRef = useRef(new Map<string, string>());
  /** The steps under the lines he opened (`SuperStepsLine` openedSteps); a line that lands closes. */
  const openedStepsRef = useRef(new Set<string>());
  /** The rows the view is held against, nearest the fold first, plus a last-resort total
   *  height. `null` whenever the view is pinned (the bottom is its own anchor) or there is
   *  nothing measurable to hold. `prepend` marks a hold armed by a reveal — the one case where
   *  a large block of entries is KNOWN to be landing above the reader, and therefore the only
   *  case where the height fallback in `holdAnchorSteady` is worth taking. */
  const heldAnchorRef = useRef<
    { candidates: HoldCandidate[]; scrollHeight: number; prepend: boolean } | null
  >(null);

  /**
   * Take a fresh hold on what the reader is looking at.
   *
   * SEVERAL candidate rows, not one, and only rows they can actually SEE.
   *
   * Visible, because holding still a row that is above the fold is not the same as holding the
   * VIEW still: a block between it and the viewport can grow a line in the same commit while a
   * turn streams, and the reader would drift by exactly that. Whatever a visible row moves by
   * is, by definition, what the reader experiences.
   *
   * Several, because one of these nodes can be REPLACED rather than moved by the very commit
   * being measured. Ordinary rows are keyed by `item.id` and survive a prepend, and so does a
   * party card anchored in the window (keyed by its party). But a party whose first call is
   * still above the window trails the transcript while it runs — and a reveal that mounts that
   * call moves the card up to it, so React unmounts the trailing one. A hold that happened to
   * BE that card would leave the correction with nothing to measure and the reader jumped by
   * the whole prepend. The spares make that unreachable without this code having to know
   * anything about SubAgentCard.
   *
   * An OPEN run card is seen through, not held: its ROWS stand in as candidates. The card
   * groups a whole stretch of tool calls, and a reveal merges older calls into that same
   * group — INSIDE the card, above the reader, without moving the card's own top edge. A
   * hold on the card would measure zero and leave the reader shoved down by the entire
   * prepend (owner report 08-01, second pass: reading back through a folded run only works
   * "if I open the card and scroll" — this is what makes that read hold still). The rows are
   * plain `ToolCard`s keyed by `item.id`, so they survive the merge the card itself is
   * having. A CLOSED card holds as itself: it has no rows, and its header is its top.
   */
  const captureAnchor = useCallback((prepend = false) => {
    const el = scrollRef.current;
    const inner = contentRef.current;
    if (!el || !inner || el.clientHeight === 0) { heldAnchorRef.current = null; return; }
    const fold = el.getBoundingClientRect().top;
    const candidates: HoldCandidate[] = [];
    const rows: Element[] = [];
    for (const child of Array.from(inner.children)) {
      // Never the "show earlier" button: it is the one row a reveal can DELETE rather than
      // move (the last step exhausts the window), so holding against it measures its own
      // disappearance.
      if (child.classList.contains('chat-window-more')) continue;
      // Nor the reply lines' layer: it is drawn over the rows, never a row.
      if (child.classList.contains('chat-reply-lines')) continue;
      const runRows = child.classList.contains('super-steps')
        ? child.querySelectorAll(':scope > .super-steps-rows > *')
        : null;
      if (runRows && runRows.length) rows.push(...Array.from(runRows));
      else rows.push(child);
    }
    for (const node of rows) {
      if (candidates.length >= ANCHOR_CANDIDATES) break;
      if (node.getBoundingClientRect().bottom <= fold) continue;
      // Never a row that does not ride the content (the phone's stuck day chip): it moves with
      // the reader's own scroll, and a hold on it fights every step (`movesWithContent`).
      if (!movesWithContent(node)) continue;
      candidates.push({ node, top: contentTopOf(node, el) });
    }
    // A reveal keeps its hold even with no visible row to name (an empty or fully-clipped
    // transcript), because the height fallback is better than nothing for a known prepend.
    heldAnchorRef.current = candidates.length || prepend
      ? { candidates, scrollHeight: el.scrollHeight, prepend }
      : null;
  }, []);

  captureAnchorRef.current = captureAnchor;
  /** `extendRows` (the lower edge) is defined further down; the size observer reads it here. */
  const extendRowsRef = useRef<(fromScroll?: boolean) => void>(() => {});

  /**
   * Put the reader back on their row if the content above them changed height. Called from
   * everywhere such a change can surface: the layout effect after a reveal's commit (before
   * paint, so no intermediate position is ever shown) and the ResizeObserver below (which is
   * delivered after layout and before paint too, and is what catches every height change
   * React never rendered — a decoded image, a decoration pass, a media element resolving).
   *
   * IDEMPOTENT, deliberately: it re-measures the hold against the layout it just produced, so
   * a second call for the same change — the RO firing for a commit the layout effect already
   * corrected — computes a zero delta instead of applying the correction twice. That is what
   * makes it safe to call from both, and it is the same double-correction hazard that made us
   * turn native `overflow-anchor` off.
   *
   * `prevTopRef`/`restoreTopRef` move in the same breath as `scrollTop`, and that ordering is
   * the point: the compensating write dispatches its own scroll event, and a handler that saw
   * the OLD `prevScrollTop` would read this as a jump the user made. Writing them here means
   * the handler sees a consistent pair — and stops `nextRestoreTop` recording an offset the
   * reader was never at as their reading position.
   */
  const holdAnchorSteady = useCallback(() => {
    if (stickRef.current || glideRef.current) return;
    const held = heldAnchorRef.current;
    const el = scrollRef.current;
    if (!held || !el || el.clientHeight === 0) return;
    for (const c of held.candidates) if (!c.node.isConnected) c.node = redrawnRow(c.node, contentRef.current) ?? c.node;
    const anchor = held.candidates.find((c) => c.node.isConnected);
    const delta = anchor
      ? anchorHoldCorrection({
        anchorTopBefore: anchor.top,
        anchorTopAfter: holdTopOf(anchor, el),
      })
      // Nothing the reader was looking at survived the commit — a rewind truncating the
      // transcript underneath a reveal. Total height is the WRONG measure (a streamed append
      // lands in it too, which is the whole reason for the anchors) but being off by one card
      // beats being off by the entire prepend, which is what doing nothing costs. Only for a
      // reveal: outside one, "every visible row was replaced" carries no promise about what
      // happened above, and a streaming append would drag the reader down for nothing.
      : held.prepend
        ? anchorHoldCorrection({ anchorTopBefore: held.scrollHeight, anchorTopAfter: el.scrollHeight })
        : 0;
    held.prepend = false;
    if (delta) {
      scrollByPx(el, delta);
      prevTopRef.current = el.scrollTop;
      restoreTopRef.current = el.scrollTop;
    }
    // Re-hold against the layout that now exists. `contentTopOf` is scroll-invariant, so a
    // correction the scroller could not absorb (clamped at either end) and one that landed
    // perfectly leave the SAME numbers here — this is the truth either way, and recording it
    // is what makes the next call a no-op rather than a repeat of a correction already made.
    if (anchor) {
      for (const c of held.candidates) if (c.node.isConnected) c.top = holdTopOf(c, el);
      held.scrollHeight = el.scrollHeight;
    } else {
      captureAnchor();
    }
  }, [captureAnchor]);

  /** Step the window back. Not a `useCallback`: it closes over this render's window and card
   *  shape, exactly like the JSX handlers that call it, and its only long-lived reference is
   *  `revealEarlierRef` — which is re-pointed every render for that reason. */
  const revealEarlier = () => {
    // A step measured in ENTRIES can land entirely inside the fold the reader is already
    // looking at: 40 more calls merge into the same collapsed run and the transcript gains
    // nothing visible, which is "Show earlier messages" appearing to do nothing (owner report
    // 08-02). So the step is whichever reaches further — WINDOW_STEP entries, or far enough
    // back to add WINDOW_STEP_CARDS things to look at. The reveal's own ceiling is generous
    // and RELATIVE (this is an explicit ask, not the automatic floor): one press may mount a
    // WINDOW_MAX_ENTRIES-sized reach beyond what is already up.
    const revealHead = headForCards(
      countCards(firstShown, cardWindow) + WINDOW_STEP_CARDS,
      (windowTotal - firstShown) + WINDOW_MAX_ENTRIES,
      cardWindow,
    );
    const next = nextFirstShown(firstShown, { total: windowTotal, pinned: false, reveal: true, tailHead, revealHead });
    // Nothing left to reveal → leave the hold as it is, rather than re-arming it as a prepend
    // that is not coming. With an agent's feed, the gesture asks for its next page instead: the
    // page lands above the window (the head follows its row) and one reveal is chained to it.
    if (next === firstShown) {
      // The conversation this pane took over by a handoff is next up: its page lands at the head
      // of the history and one reveal is chained to it, exactly like an agent feed's page.
      if (historyHasMore) {
        setStick(false);
        chainRevealRef.current = true;
        captureAnchor(true);
        if (!conv.historyOlderLoading) session.loadOlderHistory?.();
        return;
      }
      // A page already on its way (asked ahead, below) takes this gesture too: the reveal is
      // chained to its landing instead of being dropped while it loads.
      if (feed && feedHasMore) {
        setStick(false);
        chainRevealRef.current = true;
        // Hold the reader's rows NOW: a short history is mounted whole, so the page lands in the
        // same commit that mounts it, above the reader — the hold settles it before paint.
        captureAnchor(true);
        if (!feed.olderLoading) feed.onLoadOlder();
      }
      return;
    }
    // Asking for older messages is explicit intent to go and read them — so it releases
    // stick-to-bottom. Without this the render below would re-normalize under the pinned
    // rule and slide the window straight back to the tail, making the button do nothing.
    setStick(false);
    captureAnchor(true);
    setFirstShownState(next);
    // Ask an agent's feed for its next page now, while the reader still has this step to read:
    // it lands hidden above the window (the head follows its row, `feedShift`), so the next
    // step mounts it from memory instead of waiting on the Mac (masaustu-proje-hiz).
    if (next < WINDOW_STEP && feed && feedHasMore && !feed.olderLoading) feed.onLoadOlder();
    // The same for the history's earlier conversation, once the step reaches its head.
    else if (next < feedLen + WINDOW_STEP && historyHasMore && !conv.historyOlderLoading) session.loadOlderHistory?.();
  };
  revealEarlierRef.current = revealEarlier;
  // Any change of the feed's rows above an unpinned reader (an older page, a live merge) is held,
  // and so is an earlier conversation's page landing at the history's head.
  useLayoutEffect(() => { holdAnchorSteady(); }, [feedLen, feedItems, inlineFeed, histHead, holdAnchorSteady]);
  const olderLoading = !!feed?.olderLoading || !!conv.historyOlderLoading;
  useLayoutEffect(() => {
    const step = chainedRevealStep({ armed: chainRevealRef.current, olderLoading, stuck: stickRef.current, firstShown });
    if (step === 'none' || step === 'wait') return;
    chainRevealRef.current = false;
    if (step === 'reveal') revealEarlierRef.current();
  }, [feedLen, olderLoading, histHead, firstShown]);

  /** The INPUT-side arm for the settled reveal — the path that works when there is nothing
   *  to scroll. When the whole window folds into one collapsed run card the content can be
   *  SHORTER than the scroller, so no scroll event can ever fire; and at a clamped ceiling
   *  (scrollTop already 0) further wheel-up dispatches none either. Reading upward still has
   *  to extend the window (owner report 08-01, second pass: "scrolling doesn't load older
   *  messages" over a folded run). Same gates as the scroll handler's arm, minus the metrics
   *  only a scroll event has — the settled tick re-checks position and drag before firing.
   *  Not a useCallback: it closes over this render's `hiddenCount`, exactly like the JSX
   *  handlers that call it. */
  const armRevealFromInput = (intent: ScrollIntent) => {
    if (intent !== 'up') return;
    if ((hiddenCount <= 0 && !feedHasMore && !historyHasMore) || draggingRef.current) return;
    const el = scrollRef.current;
    if (!el || el.clientHeight === 0 || el.scrollTop >= revealZonePx(el.clientHeight)) return;
    armSettledReveal();
  };

  // THE LOWER EDGE: more rows are mounted when the view comes near the last one. They land below
  // the reader, so nothing is written to the scroller and it runs in mid-scroll too.
  const edgeTriesRef = useRef(0);
  /** His fling went past the last row: no hold until the rows he reads on in are there. */
  const holdReleasedRef = useRef(false);
  const rehold = useCallback(() => {
    if (!holdReleasedRef.current) return;
    holdReleasedRef.current = false;
    if (!stickRef.current) captureAnchor();
  }, [captureAnchor]);
  /** `readerMoving`: his own scroll; false for an arrival, a resize or the pane's own write. */
  const extendRows = useCallback((fromScroll = false, readerMoving = false) => {
    if (!rowsCutRef.current) return;
    const el = scrollRef.current;
    if (!el || el.clientHeight === 0) return;
    if (fromScroll) edgeTriesRef.current = 0;
    const last = contentRef.current?.querySelector(':scope > [data-rows-cut]')?.previousElementSibling;
    const end = last ? contentTopOf(last, el) + last.getBoundingClientRect().height / (screenScaleOf(el) || 1) : 0;
    const gap = end - el.scrollTop - el.clientHeight;
    const step = rowsEndStep(gap, el.clientHeight, edgeTriesRef.current);
    if (!step) { edgeTriesRef.current = 0; rehold(); return; }
    edgeTriesRef.current += 1;
    // A fast fling went past the last row onto what trails the chat: the view stays at its offset
    // and reads on in the rows that land there, instead of being held to the trailing cards. Only
    // for his own scroll: a view at rest on such a card is held while rows land above it.
    if (gap < 0 && readerMoving) { heldAnchorRef.current = null; holdReleasedRef.current = true; }
    setRowsEndState((n) => n + step);
  }, [rehold]);
  extendRowsRef.current = extendRows;
  useLayoutEffect(() => {
    holdAnchorSteady();
    if (rowsCut) extendRows(); else { edgeTriesRef.current = 0; rehold(); }
  }, [rowsCut, rowsEnd, extendRows, holdAnchorSteady, rehold]);
  useLayoutEffect(() => {
    const land = landWhenMountedRef.current;
    if (!land || rowsCut) return;
    landWhenMountedRef.current = null;
    placeAtBottom(land.own, land.ownRow);
    if (land.own) riseFromComposer(scrollRef.current, land.own);
  });

  // The reveal's own commit: React has just prepended the entries, so the hold is settled here,
  // synchronously, before the browser paints a single frame of the un-corrected position.
  useLayoutEffect(() => { holdAnchorSteady(); }, [firstShown, holdAnchorSteady]);
  // The thread filter's landing (C4): on entry the thread's newest entry; on ×/Esc/the same row
  // the full chat's saved place (the bottom when its entry is gone). After the hold above, so the
  // place written here is the one that stays.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (threadLandRef.current) {
      threadLandRef.current = false;
      placeAtBottom(null);
      return;
    }
    const a = threadRestoreRef.current;
    if (!a) return;
    threadRestoreRef.current = null;
    const row = !a.stick && el ? findAnchorRow(el, a, questEntries) : null;
    if (!el || !row) { placeAtBottom(null); return; }
    setStick(false);
    scrollByPx(el, row.getBoundingClientRect().top - settleShiftOf(row) - el.getBoundingClientRect().top - a.offset);
    prevTopRef.current = el.scrollTop;
    restoreTopRef.current = el.scrollTop;
    captureAnchor();
  });

  // ── Reply links: a strip scrolls to the message it names (owner 2026-10-23) ────────────
  // `jumpToSubAgent`'s shape: explicit intent to look above, so it releases stick-to-bottom
  // (a streaming turn never pulls the view back down), and scrolls OUR scroller by delta. A
  // target above the window is revealed first, through the same reveal and anchor hold as
  // "Show earlier"; the scroll runs in a layout effect AFTER that hold has settled.
  /** `n` makes a repeat click a new state value, so the flash replays; `reveal`: the target
   *  was above the window and is mounted by this same render. */
  const [replyJump, setReplyJump] = useState<{ id: string; n: number; reveal: boolean; part?: number } | null>(null);
  /** Unpins the view for a jump to an item and mounts it if it is above the window. True: it
   *  mounts with the next render; null: no such item. */
  const releaseToItem = (itemId: string): boolean | null => {
    let idx = viewHistory.findIndex((it) => it.id === itemId);
    if (idx >= 0) idx += feedLen;
    if (idx < 0) {
      const live = viewItems.findIndex((it) => it.id === itemId);
      idx = live < 0 ? -1 : feedLen + viewHistory.length + live;
    }
    if (idx < 0) return null;
    setStick(false);
    if (idx >= rowsEnd) {
      // Below the mounted rows: the window moves to it, the rows he leaves are a scroll up away.
      heldAnchorRef.current = null;
      setFirstShownState(Math.max(feedLen, idx - WINDOW_TAIL));
      setRowsEndState(idx + WINDOW_HOLD);
      return true;
    }
    const reveal = idx < firstShown;
    if (reveal) {
      captureAnchor(true);
      setFirstShownState(nextFirstShown(firstShown, { total: windowTotal, pinned: false, reveal: true, tailHead, revealHead: idx }));
      // He leaves the rows he was on: what is mounted runs on from the target only so far.
      setRowsEndState(idx + WINDOW_HOLD);
    }
    return reveal;
  };
  /** `part`: a head naming one part of a message with several references lands on the message
   *  and flashes that part's chip too. */
  const jumpToReplyTarget = (itemId: string, part?: number) => {
    // The gate (C4): a target the thread filter hides ends the filter first, then the jump runs
    // on the full chat.
    if (thread && threadSid && !thread.entries.has(itemId)) {
      clearThreadFilter(threadSid, 'gate');
      afterDraw(() => replyJumpRef.current.jumpToReplyTarget(itemId, part));
      return;
    }
    const reveal = releaseToItem(itemId);
    if (reveal === null) return;
    setReplyJump((prev) => ({ id: itemId, n: (prev?.n ?? 0) + 1, reveal, ...(part ? { part } : {}) }));
  };
  /** His reply's strip: the message it names is the nearest one before his reply whose words
   *  hash to its ref (his own message, or a Super block's body). */
  const jumpToReplied = (ref: string, from: 'super' | 'owner', beforeId: string) => {
    const all = [...conv.history, ...conv.items];
    let i = all.findIndex((it) => it.id === beforeId);
    if (i < 0) i = all.length;
    for (let j = i - 1; j >= 0; j -= 1) {
      const it = all[j];
      const kind = from === 'owner' ? 'user' : 'text';
      if (it.kind === kind && (it.kind === 'user' ? ownerRefOf(it) : msgRef(it.text)) === ref) { jumpToReplyTarget(it.id); return; }
    }
  };
  /** One line per run of an answer group's CONSECUTIVE rows, measured off the mounted rows: a
   *  card drawn between two of them ends the line above it (replyLines.ts). Re-run after every
   *  commit and on every height change the ResizeObserver sees. */
  const replyLinesRef = useRef<HTMLDivElement | null>(null);
  const drawReplyLines = useCallback(() => {
    const inner = contentRef.current;
    const layer = replyLinesRef.current;
    if (inner && layer) paintReplyLines(inner, layer);
  }, []);
  const drawReplyLinesRef = useRef(drawReplyLines);
  useLayoutEffect(() => { if (superView) drawReplyLines(); });
  const replyJumpRef = useRef({ jumpToReplyTarget, jumpToReplied });
  replyJumpRef.current = { jumpToReplyTarget, jumpToReplied };
  // The owner stepped the stage's presentation queue (AC3): the answer that brought the one now
  // shown scrolls into view and flashes. Not in this transcript: nothing moves, nothing fails.
  const queueJumpSession = superView ? session.claudeId ?? null : null;
  useEffect(() => {
    if (!queueJumpSession) return undefined;
    return onQueueJump(queueJumpSession, (cards) => {
      const id = answerForCards(turnCardsRef.current, cards);
      if (id) replyJumpRef.current.jumpToReplyTarget(id);
    });
  }, [queueJumpSession]);
  /** Stable for the memoized rows. */
  /** A section head's click: the same jump as a strip's. Stable for the memoized rows. */
  const handleReplyTarget = useCallback((targetId: string, part?: number) => {
    replyJumpRef.current.jumpToReplyTarget(targetId, part);
  }, []);
  const handleReplyJump = useCallback((ref: string, from: 'super' | 'owner', beforeId: string) => {
    replyJumpRef.current.jumpToReplied(ref, from, beforeId);
  }, []);
  useLayoutEffect(() => {
    if (!replyJump) return;
    const scroller = scrollRef.current;
    const row = scroller?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(replyJump.id)}"]`);
    if (!scroller || !row) return;
    const view = scroller.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    // Centred when it fits, its top just under the edge when it does not.
    const delta = box.top - view.top - Math.max(RAIL_CLEARANCE, (view.height - box.height) / 2);
    // After a reveal the hold still names the rows the reader WAS on, and the next height change
    // (the rows just mounted settling) would put him back there: land at once and hold the
    // target instead. A row already mounted glides, then becomes the hold once it is there.
    let settle: ReturnType<typeof setTimeout> | undefined;
    if (replyJump.reveal) {
      scrollByPx(scroller, delta);
      captureAnchor();
    } else {
      scrollSmooth(scroller, scroller.scrollTop + delta);
      settle = setTimeout(() => captureAnchor(), REPLY_GLIDE_MS);
    }
    row.setAttribute('data-reply-flash', '');
    const chip = replyJump.part ? row.querySelector<HTMLElement>(`[data-ref-part="${replyJump.part}"]`) : null;
    chip?.setAttribute('data-reply-flash', '');
    const timer = setTimeout(() => { row.removeAttribute('data-reply-flash'); chip?.removeAttribute('data-reply-flash'); }, FLASH_MS);
    return () => { clearTimeout(timer); clearTimeout(settle); row.removeAttribute('data-reply-flash'); chip?.removeAttribute('data-reply-flash'); };
  }, [replyJump, captureAnchor]);

  // A LAYOUT effect, not a passive one, and that is the whole race: React has just mutated
  // the DOM, so the browser is holding a scroll event for whatever `scrollTop` clamp that
  // mutation forced. Re-pinning here — synchronously, before paint — means the handler sees
  // the pinned position instead of the clamped one, so the shrink-then-regrow sequence a
  // finishing turn produces (running cards collapsing, the working indicator unmounting) can
  // no longer read as "the user scrolled up". Post-paint it was always one frame too late:
  // scroll events fire BEFORE ResizeObserver callbacks, so the observer's re-pin can only
  // ever clean up after a wrong decision has been made. It also drops the frame of visible
  // lag behind every streamed token.
  //
  // EXCEPT a commit that only grew a streaming text (see isStreamGrowth): growth cannot clamp,
  // so the ResizeObserver below re-pins it after the browser's own layout, once per frame. The
  // synchronous re-pin read `clientHeight` per token per pane, a forced full style + layout each
  // time — with seven chats streaming, a third of the page's JS time (CPU RCA K3).
  const pinnedConvRef = useRef(conv);
  useLayoutEffect(() => {
    const prev = pinnedConvRef.current;
    pinnedConvRef.current = conv;
    if (!stickRef.current || isStreamGrowth(prev, conv)) return;
    // The browser's own pull-back in this commit first (a row at the end gave way to its
    // stand-in), before the frame's scroll event can note the pulled-back place as the view's.
    const el = scrollRef.current;
    if (el) undoPullBack(el);
    scrollToBottom();
  }, [conv, scrollToBottom, undoPullBack]);

  // ── Sub-agent rail: the group card, pinned once you have scrolled past it ────────────
  //
  // The card renders WHERE THE FAN-OUT WAS SPAWNED, so a run that takes minutes disappears
  // under the output that keeps arriving above it — the exact moment you most want to see
  // how the agents are doing. Once its top edge crosses the transcript's, the same group
  // reappears as a pinned strip of chips, and clicking one scrolls back to that row.
  //
  // Measured on scroll (two rects, no observer) rather than watched with an
  // IntersectionObserver: the trigger is "the card's HEADER has gone", which for a card
  // taller than the viewport is not an intersection change at all.
  const [subAgentCardEl, setSubAgentCardEl] = useState<HTMLDivElement | null>(null);
  const [railPinned, setRailPinned] = useState(false);
  /** The same card, on screen: the team board folds to its line while it is, since the card
   *  already shows the team (owner 2026-10-04). Read off the same two rects as the pin. */
  const [teamInView, setTeamInView] = useState(false);
  /** The run a rail chip last jumped to. `n` makes a repeat click on the SAME chip a new
   *  state value, so the flash replays instead of silently doing nothing. */
  const [jumped, setJumped] = useState<{ id: string | null; n: number } | null>(null);

  const syncRail = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller || !subAgentCardEl || scroller.clientHeight === 0) { setRailPinned(false); setTeamInView(false); return; }
    const card = subAgentCardEl.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    setRailPinned(card.top < view.top);
    // Its header and a row, or all of a shorter card: a sliver at the edge is not "on screen".
    const shown = Math.min(card.bottom, view.bottom) - Math.max(card.top, view.top);
    setTeamInView(card.height > 0 && shown >= Math.min(TEAM_IN_VIEW_PX, card.height));
  }, [subAgentCardEl]);

  // Re-measure when the card mounts/unmounts (`syncRail` identity follows `subAgentCardEl`)
  // and on every event this session applied — a card whose rows grow, or a group that
  // finishes, both move the edge this reads without any scroll of its own.
  useEffect(() => { syncRail(); }, [syncRail, conv]);

  /** `syncRail` for the ResizeObserver below to call WITHOUT subscribing to its identity.
   *  That identity follows `subAgentCardEl`, which changes whenever a fan-out's card mounts,
   *  unmounts or moves — and an observer that tears down and re-subscribes on every one of
   *  those has a window in each teardown where a height change goes unseen. The pin's own
   *  re-assert covers that window too; this closes it. */
  const syncRailRef = useRef(syncRail);
  useEffect(() => { syncRailRef.current = syncRail; }, [syncRail]);

  /**
   * Scroll the transcript to a sub-agent's row (or, for `null`, the card as a whole) and
   * flash it. Clicking a chip is explicit intent to go LOOK at something above, so it also
   * releases stick-to-bottom — otherwise the next streamed token would yank the view
   * straight back down over the row just asked for. "Latest" is the way back.
   */
  const jumpToSubAgent = useCallback((taskId: string | null) => {
    const scroller = scrollRef.current;
    if (!scroller || !subAgentCardEl) return;
    // Rows are looked up across the whole transcript, not just the rail's card: every party
    // has its own card now, and a run's row lives in whichever one dispatched it.
    const rows = Array.from(scroller.querySelectorAll<HTMLElement>('[data-subagent-row]'));
    const target = (taskId && rows.find((r) => r.dataset.subagentRow === taskId)) || subAgentCardEl;
    setStick(false);
    // Scrolled by delta against OUR scroller rather than `scrollIntoView`, which would also
    // walk (and scroll) every ancestor — this pane is portaled into a host that has its own.
    const delta = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scrollSmooth(scroller, scroller.scrollTop + delta - RAIL_CLEARANCE);
    setJumped((prev) => ({ id: taskId, n: (prev?.n ?? 0) + 1 }));
  }, [subAgentCardEl, setStick]);

  useEffect(() => {
    if (!jumped) return;
    const t = setTimeout(() => setJumped(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [jumped]);

  /** A wheel gesture that starts over the pinned rail scrolls the transcript, as it would
   *  have if the rail weren't in the way — an overlay is not in the scroller's ancestor
   *  chain, so the browser would otherwise scroll nothing at all. Deltas arrive in three
   *  units depending on the device (pixels, lines, pages); only pixels can be applied raw. */
  const forwardWheelToTranscript = useCallback((e: React.WheelEvent<HTMLElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    const step = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
    markActivity();
    markIntent(wheelIntent(e.deltaY));
    scrollByPx(el, e.deltaY * step);
  }, [markActivity, markIntent]);

  // Height changes React never rendered: an image or clip finishing its load, a tool card
  // expanding, the composer growing a line (which SHRINKS the scroller), a split or window
  // resize, and the container being re-homed into another pane's slot — a re-parent resets
  // `scrollTop` to 0, which is the "splitting jumped the transcript to the top" symptom.
  //
  // Both branches below are the SAME instruction, told to the two states the view can be in:
  // stay where you were. Pinned, that means the bottom; unpinned, it means the row the reader
  // is on — and an unpinned reader used to get nothing here at all, which is why a revealed
  // block's images could quietly push them off it long after the reveal itself was corrected.
  // RO callbacks are delivered after layout and before paint, so neither correction costs a
  // visibly wrong frame.
  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === 'undefined') return;
    noteViewEdge(el);
    const ro = new ResizeObserver(() => {
      // The scroller's OWN box changed (the keyboard, the composer growing): on a phone the view
      // keeps its bottom edge in this same frame, following or not, never a glide after it
      // (`keepBottomEdge`). A computer keeps the reader's row, as before. Never under his finger:
      // a drag that puts the keyboard away keeps the rows he is dragging.
      const was = viewEdgeOf(el);
      const boxH = el.clientHeight;
      if (scrollMirrorsWait() && was && was.h > 0 && boxH > 0 && was.h !== boxH && !glideRef.current
        && performance.now() - inputAt() >= INPUT_QUIET_MS) {
        const to = keepBottomEdge(was.bottom, boxH);
        if (Math.abs(to - el.scrollTop) >= 1) {
          setScrollTop(el, to);
          prevTopRef.current = el.scrollTop;
          restoreTopRef.current = el.scrollTop;
          if (!stickRef.current) captureAnchor();
        }
      }
      undoPullBack(el);
      if (stickRef.current) scrollToBottom();
      else holdAnchorSteady();
      // The keyboard closing (useAppViewport wrote the taller box once): the rows just moved down
      // by however far the view kept its bottom edge. They are drawn where they were and slide
      // there with the composer, on the compositor (owner 2026-12-19, "kapanış takılıyor").
      if (was && boxH > was.h && document.body.hasAttribute('data-kb-closing') && scrollMirrorsWait()
        && performance.now() - inputAt() >= INPUT_QUIET_MS) {
        kbCloseGlideFrom(content, (was.bottom - was.h) - el.scrollTop);
      }
      noteViewEdge(el);
      // Content growing below a resting view moves no offset and fires no scroll event. A view
      // that follows counts as at the end: on a phone the follow glides a few frames behind the
      // newest line (`easeFollowTo`), and ↓ must not blink in and out under every line.
      if (el.clientHeight > 0) setAtBottom(stickRef.current || (!rowsCutRef.current && isAtBottom(el)));
      extendRowsRef.current();
      drawReplyLinesRef.current();
      // Content growing ABOVE an unpinned view moves the card without a scroll event of
      // its own — the rail would otherwise still be showing a card that is back in view.
      syncRailRef.current();
    });
    ro.observe(el);
    ro.observe(content);
    return () => ro.disconnect();
  }, [scrollToBottom, holdAnchorSteady, captureAnchor]);

  // The one height change the observer above CANNOT see: a re-home. `appendChild`-ing the
  // session's container into another slot zeroes `scrollTop` on every scroller inside it
  // without necessarily changing any box — two panes of the same size swapping, a tab
  // switching in place, the overlay re-expanding. AgentSurface calls `fitAndResize` on every
  // foreground session a frame after it re-homes them (its terminals refit their grid there);
  // for a chat, that IS this. Cheap and idempotent, so firing on a move that changed nothing
  // costs one assignment.
  //
  // Being at the bottom is only HALF the state a re-home destroys, and restoring only that
  // half is what the owner hit on 07-25: renaming a tab wrecked the other sessions' scroll.
  // A rename is a double-click, and the click half SELECTS that tab — which garages whatever
  // was on screen. The garaged transcript's `scrollTop` goes to 0 silently (measured: no
  // scroll event is dispatched for it, so nothing here can even notice), and a reader who had
  // scrolled up came back to the TOP of the conversation with nothing to put them back. So an
  // UNSTUCK view is restored to the offset it was last read at, not left where the re-parent
  // dropped it — and never yanked to the bottom, which would lose the same position twice.
  useEffect(() => {
    session.setTranscriptRepin(() => {
      const el = scrollRef.current;
      if (stickRef.current) {
        // The Super chat back from the garage (the re-parent zeroed the offset): the same offset
        // first, so the follow's never-upward step starts where he was, not at the top.
        if (superRef.current && el && el.clientHeight > 0 && el.scrollTop === 0 && restoreTopRef.current > 0) {
          setScrollTop(el, restoreTopRef.current);
          prevTopRef.current = el.scrollTop;
        }
        scrollToBottom();
      }
      // Guarded on the value actually differing so a `fitAndResize` for a move that scrolled
      // nothing (the common case — it fires on every layout change, not just re-homes) writes
      // nothing at all.
      else if (el && el.clientHeight > 0) {
        if (el.scrollTop !== restoreTopRef.current) {
          setScrollTop(el, restoreTopRef.current);
          prevTopRef.current = el.scrollTop;
        }
        // Re-take the hold rather than waiting for a scroll event to do it. A garaged scroller
        // measures nothing, so whatever hold it had was dropped on the way out; and the branch
        // above dispatches no scroll event at all when the offset came back unchanged — which
        // is the common case, and would otherwise leave a re-homed reader unheld until they
        // touched the wheel.
        captureAnchor();
      }
      syncRail();
    });
    return () => session.setTranscriptRepin(null);
  }, [session, scrollToBottom, syncRail, captureAnchor]);

  // ── ⌃C stops the turn — the terminal renderer's reflex, on this surface too ─────────
  // The rule itself (chord, "a live selection is a copy", "an idle session keeps ⌃C") lives
  // in chat/interruptKey.ts; this is only where it is bound. Two deliberate choices:
  //
  //  • On the PANE ROOT, not `window`. Two chat panes can be on screen at once (a split), and
  //    a window listener in each would stop BOTH turns from one keypress. Listening on the
  //    root scopes the chord to the pane that actually contains the focused element — which
  //    is normally the composer textarea, kept focusable all through a turn for exactly this
  //    class of chord (see Composer's `disabled` note).
  //  • CAPTURE phase, so the chord is read before any descendant handler can consume it.
  //
  // `session.busy` is read at EVENT time rather than captured as a dep: the session object is
  // mutated in place (chatSession assigns `session.busy` and notifies), so the closure always
  // sees the live value and this listener never needs to be torn down and re-bound mid-turn.
  useEffect(() => {
    const root = paneRef.current;
    if (!root) return;
    const onKey = (e: KeyboardEvent) => {
      const hasSelection = !(window.getSelection()?.isCollapsed ?? true);
      if (!shouldInterruptChat(e, { busy: session.busy, hasSelection })) return;
      e.preventDefault();
      e.stopPropagation();
      session.interrupt();
    };
    root.addEventListener('keydown', onKey, true);
    return () => root.removeEventListener('keydown', onKey, true);
  }, [session]);

  // ── ⌘F finds in this transcript ─────────────────────────────────────────────────────
  // Bound on the pane root for the same reason as ⌃C above: in a split, only the pane that
  // holds focus opens its bar. `findSignal` doubles as "open" (> 0) and as the re-focus
  // nudge a second ⌘F sends to an already-open bar.
  useEffect(() => {
    const root = paneRef.current;
    if (!root) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isFindChord(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setFindSignal((n) => n + 1);
    };
    root.addEventListener('keydown', onKey, true);
    return () => root.removeEventListener('keydown', onKey, true);
  }, []);
  // ⌘F searches the whole chat: a thread filter ends first, the full chat back where he was (C4).
  useEffect(() => {
    if (findSignal > 0 && threadSid) clearThreadFilter(threadSid, 'user');
  }, [findSignal, threadSid]);
  const closeFind = useCallback(() => {
    setFindSignal(0);
    session.focus();
  }, [session]);
  // The phone's glass face (plan pwa-liquid-glass D11, D14): the header's search opens this
  // pane's find bar, its identity capsule this pane's info sheet (the pane holds the items, the
  // model and the checkout the sheet reads). Nothing fires these on the Mac.
  const glass = usePhoneGlass();
  // The one scroll engine; on the phone, pulling the messages down puts the keyboard away (C7).
  useChatScroller(scrollRef, { dismissKeyboardOnDrag: glass });
  const [phoneInfo, setPhoneInfo] = useState<PhoneChatIdentity | null>(null);
  usePhonePaneEvent('find', session.id, () => setFindSignal((n) => n + 1));
  usePhonePaneEvent('info', session.id, (who) => setPhoneInfo(who ?? { title: '', avatar: 'chat', initial: '' }));
  // The Super's Agenda and Stage on the phone (direction A, owner 2026-12-07): one Agenda button in
  // the glass header (AgentSurface draws it from what this pane publishes) opens one bottom sheet,
  // Agenda | Stage. A line's comment icon puts it in this pane's composer as an About chip and the
  // sheet slides away, so he writes at once.
  const phoneSuper = glass && isPhone && session.superMirror;
  const phoneSuperId: SuperId = superMember ? `${MEMBER_SUPER_PREFIX}${superMember}` as SuperId : 'main';
  const [phonePage, setPhonePage] = useState<SuperSheetTab | null>(null);
  const [phoneDigest, setPhoneDigest] = useState<SuperDigestWire | null>(null);
  const [phoneStage, setPhoneStage] = useState<{ view: SuperStateView | null; loading: boolean }>({ view: null, loading: false });
  useEffect(() => (phoneSuper ? session.onSuperDigest(setPhoneDigest) : undefined), [phoneSuper, session]);
  // The stage is read when the digest moves (a new presentation re-keys it) and when the page opens.
  useEffect(() => {
    if (!phoneSuper) return;
    let live = true;
    setPhoneStage((s) => ({ ...s, loading: true }));
    void fetchRemoteStage(api, phoneSuperId).then((v) => { if (live) setPhoneStage({ view: v && v !== 'off' ? v : null, loading: false }); });
    return () => { live = false; };
  }, [phoneSuper, api, phoneSuperId, phoneDigest?.key, phonePage === 'stage']);
  useEffect(() => { if (!phoneSuper) setPhonePage(null); }, [phoneSuper]);
  // The work this Super gave out, from the window's one live list (`live-chats`, kept fresh by the
  // change hub: no read of its own). Super children show only here, never as loose chats (owner
  // rule oinulit4b4). A press opens the child's chat, watched from the phone (the notification
  // tap's path: the Mac keeps it).
  const chrome = useChrome();
  const phoneJobs = useMemo<readonly SuperJobWire[]>(() => {
    if (!phoneSuper || phoneSuperId !== 'main') return NO_PHONE_JOBS;
    const row = chrome.deviceChats.rows.find((r) => r.kind === 'super' && r.vault === vault);
    return row && row.kind === 'super' ? row.row.jobs ?? NO_PHONE_JOBS : NO_PHONE_JOBS;
  }, [phoneSuper, phoneSuperId, chrome.deviceChats.rows, vault]);
  const openPhoneJob = useCallback((conversationId: string) => {
    setPhonePage(null);
    const job = phoneJobs.find((j) => j.conversationId === conversationId);
    const row = phoneDigest?.running?.find((r) => r.kind === 'child' && r.key === conversationId);
    if (!row && (!job || !jobRuns(job))) return;
    const title = row?.title || job?.title;
    emitInstance<OpenSessionDetail>(projectBus, OPEN_SESSION_EVENT, { claudeId: conversationId, ...(title ? { title } : {}) });
  }, [projectBus, phoneJobs, phoneDigest?.running]);
  // What stops the brain sync and waits on him, on the phone as on the Mac's Today (main's only).
  const phoneMain = !!phoneSuper && phoneSuperId === 'main';
  const phoneInbox = useOwnerInbox(phoneMain).data;
  const phoneSyncRows = useMemo(() => (phoneMain ? (phoneInbox ?? []).filter((r) => r.kind === 'brain-sync-paused') : []), [phoneMain, phoneInbox]);
  const phoneWaiting = useMemo(() => agendaWaiting(phoneDigest, t('super.centre.name'), phoneSyncRows), [phoneDigest, t, phoneSyncRows]);
  // The header's button reads this; a pane that is not a Super on the phone withdraws it.
  useEffect(() => { publishSuperDoor(session.id, phoneSuper ? phoneWaiting : null); }, [session.id, phoneSuper, phoneWaiting]);
  useEffect(() => () => publishSuperDoor(session.id, null), [session.id]);
  usePhonePaneEvent('super', session.id, () => { if (phoneSuper) setPhonePage('agenda'); });
  // A Widgets-tab tap (widget-ekleme-2 C7): the `main` Super's Agenda, at Now when asked.
  const [phoneFocus, setPhoneFocus] = useState<AgendaFocus | null>(null);
  usePhoneAgendaRequest(vault, !!phoneSuper && phoneSuperId === 'main', (focus) => { setPhoneFocus(focus); setPhonePage('agenda'); });
  const phoneWriteAbout = useCallback((row: AgendaRow) => {
    const text = agendaAboutBlock(row);
    const into = session.scratchId || session.claudeId;
    if (!into || !text) return;
    insertRef(into, { id: nextAttachmentId(), kind: 'about', name: agendaRefName(row, { about: t('super.agenda.about'), question: t('super.agenda.aboutQuestion'), superQuestion: t('super.agenda.aboutSuperQuestion'), aQuestion: t('super.agenda.aboutAQuestion'), unanswered: t('super.agenda.aboutUnanswered') }), text });
    requestAnimationFrame(() => session.focus());
  }, [session, t]);
  const phoneThread = useCallback((p: ThreadPress): boolean => {
    if (!session.claudeId) return false;
    const about = agendaAboutBlock(p.row);
    return pressThread(session.claudeId, { rowKey: p.rowKey, key: p.key, ...(p.focusItem ? { focusItem: p.focusItem } : {}), ...(about ? { about } : {}) }) === 'on';
  }, [session]);
  const showItemInThread = useCallback((itemId: string) => {
    const row = scrollRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(itemId)}"]`);
    if (row) scrollRowIntoView(row, 'center');
    else replyJumpRef.current.jumpToReplyTarget(itemId);
  }, []);
  /** A find jump is the reader moving the view — release stick-to-bottom so the next
   *  streamed token does not drag it straight back down. */
  const onFindJump = useCallback(() => {
    upIntentAtRef.current = performance.now();
    setStick(false);
  }, [setStick]);
  /** Something opened on a computer is read THERE. The view may still follow (it stands at the end,
   *  or the keyboard's focus brought the row into view without a scroll gesture), and what opens
   *  under the press would throw it to the end of the chat. A view that followed at the end follows
   *  again, from the same anchor, once a press leaves it at the end: what opened was small (a
   *  menu, a short row), or he closed it. */
  const openedAtEndRef = useRef<SuperAnchor | null>(null);
  const onOpenPress = useCallback((e: React.MouseEvent) => {
    const el = scrollRef.current;
    const press = (e.target as Element).closest('[aria-expanded]');
    if (glass || !el || !press) return;
    if (stickRef.current) {
      const fromEnd = isAtBottom(el);
      if (fromEnd && press.getAttribute('aria-expanded') !== 'false') return;
      openedAtEndRef.current = fromEnd ? superAnchorRef.current : null;
      setStick(false);
      captureAnchor();
    }
    if (!openedAtEndRef.current) return;
    window.setTimeout(() => {
      const anchor = openedAtEndRef.current;
      if (!anchor || scrollRef.current !== el || stickRef.current || jumpHeldRef.current || glideRef.current || rowsCutRef.current || !isAtBottom(el)) return;
      openedAtEndRef.current = null;
      setStick(true);
      superAnchorRef.current = anchor;
    }, OPEN_SETTLE_MS);
  }, [glass, setStick, captureAnchor]);

  // ── State 3/4: a clicked file reference either opens the Lightbox (an image) or the
  //    file SlideOver (everything else, including a board — no rasterizer exists, so a
  //    board's "Open board ↗" degrades to the same numbered text preview; see chatEntities'
  //    Reference/classifyReference and the plan's board-thumbnail resolution). ──────────
  //
  // Every one of these is a `useCallback` because they are the props `ItemView`/`ToolCard`
  // are MEMOIZED on: an inline arrow here is a new function identity on every render, which
  // would defeat the memo for the whole transcript and put us back to re-rendering N items
  // per streamed token. Their dependency sets are all stable (`setState` setters, the
  // session object, one memoized surface callback), so in practice they are created once
  // per mounted pane.
  const handleOpenFile = useCallback((path: string) => {
    const ref = classifyReference(path);
    // A board is DRAWN fullscreen, never in the slide-over — see BoardFullscreen's own
    // doc-comment for why the panel was wrong for a canvas. Checked before the image
    // branch: `classifyReference` never marks a board `isImage`, but this keeps the
    // routing decision in one place rather than relying on that being true forever.
    if (ref.kind === 'board') { setBoardFull(path); return; }
    if (ref.isImage) {
      setLightbox({ src: agentFileUrl(vault, path, { raw: true, session: session.claudeId }), caption: ref.label, path });
      return;
    }
    // A PDF is a document the window can DISPLAY, so it gets the image's treatment rather
    // than the panel's: full window, the engine's own viewer. The panel was actively wrong
    // for it — its text branch asks the JSON endpoint for a binary, which for any real PDF
    // answers "exceeds the preview size cap" and for a small one answers mojibake.
    if (ref.kind === 'pdf') { setPdf({ path, label: ref.label }); return; }
    // A design opens as its screens; any other whiteboard as before, in the panel.
    const board = whiteboardSlugOf(path);
    if (board) {
      void askBoardFace(api, board).then((face) => (face.kind === 'design' ? setBoardFull(path) : setSlideOver({ mode: 'file', path })));
      return;
    }
    setSlideOver({ mode: 'file', path });
  }, [vault, api]);
  const handleOpenBoard = useCallback((path: string) => setBoardFull(path), []);
  // The sub-agent card now also holds headless `claude` runs (see `isHeadlessAgentShell`),
  // and those are `local_bash` tasks: the CLI writes no sidechain transcript for them, so
  // `subagent` mode would open a panel about a file that is never going to exist. Their
  // drill-in is the SAME live-output panel the shells tray opens — which is also the only
  // surface offering them a Stop. Keyed off the task type rather than the headless test on
  // purpose: any `local_bash` run that reaches here belongs in shell mode. UNLESS it is a
  // teammate (a `session` this pane may read): then its own transcript IS the drill-in, and
  // the output panel stays one click away from its header.
  const handleDrillIn = useCallback((run: SubAgentRun) => (
    setSlideOver({ mode: run.session || run.taskType !== 'local_bash' ? 'subagent' : 'shell', run })
  ), []);
  const handleOpenShell = useCallback((run: SubAgentRun) => setSlideOver({ mode: 'shell', run }), []);
  const handleStopShell = useCallback((run: SubAgentRun) => session.stopTask(run.taskId), [session]);
  // What this chat's tool cannot do, read from its capabilities (`/api/agent-runtime/tools`,
  // D16): the control stays, greyed, with "<tool>'de yok: <why>". Null where the tool can.
  const runtimeTools = useRuntimeTools().data;
  const stopMissing = useMemo(() => missingTitle(session.tool, 'stopSubagent', t, runtimeTools ?? undefined, model), [session.tool, t, runtimeTools, model]);
  const turnNote = useMemo(() => busyNote(session.tool, t, runtimeTools ?? undefined, model), [session.tool, t, runtimeTools, model]);
  const toolName = toolLabel(isDefaultTool(session.tool, runtimeTools ?? undefined) ? '' : session.tool, runtimeTools ?? undefined, model);
  /** ↩ on a message. In a Super view it is a reply: a chip AT THE CARET (owner 2026-10-24: a
   *  second ↩ adds one, the same message again flashes the chip it has) whose block names the
   *  message and quotes its first words, never the whole of it (owner 2026-10-23). Anywhere
   *  else, a chip at the caret too whose block is the quote (owner 2026-10-30). His own message's words are its parts' words, never header text. */
  // The phone's swipe and its menu's Reply land here too: the same chip at the caret, never a strip
  // above the box (owner 2026-12-08: "yanıt vereceğin zaman çip olarak kompozörün içerisine katılır").
  // A long press's paragraph (owner 2026-12-12: "bir cümleye cevap verme şansım yok"): the reply
  // quotes that part as selected words do, still tied to its message (`selectionHandler.comment`).
  const commentRef = useRef<(text: string, id: string | null) => void>(() => {});
  const handleQuote = useCallback((item: ChatUserItem | ChatTextItem, part?: string) => {
    if (part && part.trim() && part.trim() !== item.text.trim()) { commentRef.current(part, item.id); return; }
    if (!superView) {
      // A chip at the caret, like every other attachment (owner 2026-10-30), its block the quote.
      const label = t(item.kind === 'user' ? 'super.ref.own' : 'chat.ref.claude');
      insertRef(session.scratchId || convId, chatReplyRef(item.text, label));
      requestAnimationFrame(() => session.focus());
      return;
    }
    const from = item.kind === 'user' ? 'owner' : 'super';
    const multi = item.kind === 'user' ? splitAboutParts(splitPageContext(item.text).text) : null;
    const words = !multi ? item.text
      : multi.parts.length >= 2 ? [multi.preamble, ...multi.parts.map((p) => p.words)].filter((w) => w.trim()).join(' · ')
        : splitAbout(splitPageContext(item.text).text).text;
    const quote = replyAboutBlock(item.text, from, words, item.kind === 'user' ? item.ref : undefined);
    const name = `${t(from === 'super' ? 'super.ref.super' : 'super.ref.own')} ${JSON.parse(quote.split('\nquote: ')[1]) as string}`;
    insertRef(session.scratchId || convId, { id: nextAttachmentId(), kind: 'about', name, text: quote });
    requestAnimationFrame(() => session.focus());
  }, [superView, convId, session, t]);
  /** Comment on selected words (owner 2026-10-31): a chip at the caret like ↩'s, its quote the
   *  selection. In a Super view it replies to the message it was selected in, so a passage that
   *  is in no message (a tool row) offers Copy alone. */
  const selectedItem = (id: string | null) => {
    const it = id ? [...conv.history, ...conv.items].find((x) => x.id === id) : undefined;
    return it && (it.kind === 'user' || it.kind === 'text') ? it : null;
  };
  const selectionHandler = {
    canComment: (id: string | null) => !readOnly && (!superView || !!selectedItem(id)),
    comment: (text: string, id: string | null) => {
      const quote = selectionQuote(text);
      if (!quote) return;
      const item = selectedItem(id);
      const convKey = session.scratchId || convId;
      if (!superView) insertRef(convKey, chatReplyRef(quote, t(item?.kind === 'user' ? 'super.ref.own' : 'chat.ref.claude')));
      else if (item) {
        const from = item.kind === 'user' ? 'owner' : 'super';
        insertRef(convKey, {
          id: nextAttachmentId(), kind: 'about', name: `${t(from === 'super' ? 'super.ref.super' : 'super.ref.own')} ${quote}`,
          text: replySelectionBlock(item.text, from, quote, item.kind === 'user' ? item.ref : undefined),
        });
      } else return;
      requestAnimationFrame(() => session.focus());
    },
  };
  commentRef.current = selectionHandler.comment;
  const handleNavApp = useCallback((page: ChatOpenPage, id: string, vault?: string) => {
    setSlideOver(null);
    onOpenAppPage?.(page, id, vault);
  }, [onOpenAppPage]);
  const openHandoffTask = useCallback((slug: string) => handleNavApp('tasks', slug), [handleNavApp]);

  // ── The buttons an answer asked for (`dream-actions`). Every one of them lands on a
  //    surface this pane ALREADY owns — the slide-over, the lightbox, the app's navigation,
  //    the composer — so an answer can never reach further than the user already could by
  //    clicking around this same view. `ask` deliberately LOADS the composer instead of
  //    sending: the agent proposes the follow-up, the user still sends it. ────────────────
  const handleAction = useCallback((action: ChatAction) => {
    switch (action.action) {
      case 'task': case 'knowledge': case 'core':
        handleNavApp(action.action === 'task' ? 'tasks' : action.action, action.id!, action.vault);
        break;
      case 'studio':
        // The Design page's Studio, on this asset (designModel `asset:<slug>`).
        handleNavApp('design', `asset:${action.id!}`);
        break;
      case 'file': case 'board':
        handleOpenFile(action.path!);
        break;
      case 'reveal':
        // Never a dead button (owner report 07-28): if the OS wouldn't take it — gone, or a
        // path that escapes the project root — fall back to this pane's own file panel,
        // which SAYS why instead of the click going nowhere.
        void revealPath(api, action.path!).then((err) => { if (err) handleOpenFile(action.path!); });
        break;
      case 'ask':
        {
          // A numbered line per button, never glued on (appendActionText). Only the new tail is
          // appended: sendText adds to the draft, so a repeated button adds nothing.
          const cur = session.getModel().draft;
          const next = appendActionText(cur, action.text!);
          if (next.startsWith(cur) && next.length > cur.length) session.sendText(next.slice(cur.length));
          session.focus();
        }
        break;
      case 'url':
        void openExternalUrl(action.url!);
        break;
      case 'develop':
        // The Plan→Develop hand-off. The only action here that does not land on a surface
        // THIS pane owns — it closes this pane and opens another — so it is the surface's
        // call, not ours; we only forward the slug the plan agent named.
        onHandoffToDevelop(action.id!);
        break;
      case 'app-install':
        // The Apps page, on this repo: its install sheet when the repo is shared with this
        // account, a plain "ask the publisher" note when not. Installing is the owner's click there.
        handleNavApp('apps', `install:${action.repo!}`);
        break;
    }
  }, [handleNavApp, handleOpenFile, session, api, onHandoffToDevelop]);

  // ── Transcript pass: a dispatch call's OWN row gives way to its party's card (state 9 —
  //    one card per dispatch batch, drawn where the batch's first Agent call sat, so each
  //    round reads in place; a headless teammate's Bash row stays and its card follows it);
  //    swap a board-referencing tool item for the DRAWN board (BoardEmbed, state 4); render
  //    everything else through the shared ItemView dispatcher (state 2/11). ──────────────
  //
  // `suppressedToolUseIds`, `inBypass` and the two run predicates this pass reads are declared
  // ABOVE the window section — the window measures itself in cards now, and it cannot ask what
  // a slice renders as without them.

  /** What one lone item draws. Decided once, and read by BOTH the renderer and the stretch
   *  pass below, so "which rows open a stretch" can never disagree with what was drawn. */
  type ItemShape =
    | { draw: 'nothing' }
    | { draw: 'card'; parties: Party[] }
    | { draw: 'board'; path: string; parties: Party[] }
    /** A row, then (maybe) its parties' cards or the bypass receipt right after it. */
    | { draw: 'row'; parties: Party[]; guarded: { command: string; toolName: string } | null };

  const shapeOf = (item: ChatItem): ItemShape => {
    if (rendersNothing(item)) return { draw: 'nothing' };
    // A party placed by time follows whatever entry came just before it, not only a tool row.
    const parties = partyByAnchor.get(item.id) ?? [];
    if (item.kind !== 'tool') return { draw: 'row', parties, guarded: null };
    // The rest of a batch is already drawn by the card at its first call.
    if (suppressedToolUseIds.has(item.toolUseId)) return parties.length ? { draw: 'card', parties } : { draw: 'nothing' };
    // A tool that touched a board shows the BOARD, not a card about it — the same live
    // canvas an answer's own `![](x.excalidraw.md)` renders, so "I drew this" and "I
    // edited this" look alike. Only once the call has finished: a board mid-write is
    // half a scene.
    const path = drawnBoardOf(item);
    if (path) return { draw: 'board', path, parties };
    // Under bypass the CLI never asks — so the guarded commands it ran anyway get the
    // receipt a permission card would have been. Only the guarded ones: a notice on every
    // Bash call is noise, and noise is how a real one gets missed.
    const command = inBypass ? guardedCommandOf(item) : null;
    return { draw: 'row', parties, guarded: command ? { command, toolName: item.name } : null };
  };

  /** Parties drawn by this pass, so the ones it never reached can trail (see below). */
  const renderedParties = new Set<string>();
  /** The transcript ids of the Agent calls whose sub-agent drove the browser (`browses`), by call. */
  const browsingCallIds = new Map<string, string>();
  for (const it of conv.items) if (it.kind === 'tool' && it.browses) browsingCallIds.set(it.toolUseId, it.id);
  const partyCard = (p: Party): React.ReactNode => {
    renderedParties.add(p.id);
    // A sub-agent of this party drove the chat's browser: the live view sits under its card
    // (only when it is the newest browser step, `BrowserSlot` decides).
    const browsing = browsingCallIds.size ? p.runs.map((r) => (r.toolUseId ? browsingCallIds.get(r.toolUseId) : undefined)).filter((id): id is string => !!id) : [];
    const card = (
      <SubAgentCard
        // Live runs only: the card cannot drill into a call rebuilt from the transcript.
        runs={liveRunsOf(p)}
        party={p}
        explain={p.id === firstJudgePartyId}
        peers={peers}
        onDrillIn={handleDrillIn}
        // One sub-agent stops alone where the tool can (`stopSubagent`, Claude's `stop_task`). A
        // tool that cannot keeps the Stop on screen, greyed, saying why (D16): there Stop ends
        // the whole turn, so the composer's own Stop is the way.
        onStop={stopMissing ? undefined : handleStopShell}
        stopMissing={stopMissing ?? undefined}
        // The rail pins over ONE card: the one its chips summarize.
        rootRef={p === railParty ? setSubAgentCardEl : undefined}
        highlightRunId={jumped?.id ?? null}
        conversationId={session.claudeId}
      />
    );
    // One wrapper whether or not it browses: the card keeps its element and state (its fold, its
    // reports) the moment its sub-agent first touches the browser.
    return <Fragment key={`subagents-${p.id}`}>{card}{browsing.length ? <BrowserSlot ids={browsing} /> : null}</Fragment>;
  };

  type Stretch = { stretch: 'lead' | 'follow'; running: boolean } | undefined;
  /** Filled once the slices are known (below), read when the items are drawn. */
  let doneRepeats = new Set<string>();
  /** Super view: the landed runs put away behind their answer (filled below), by run key (the
   *  run's last item, which a reveal of older entries never moves). */
  const hostedRuns = new Set<string>();
  const runKeyOf = (items: readonly ChatItem[]) => items[items.length - 1].id;

  const itemNode = (item: ChatItem, stretch: Stretch, accruing = false): React.ReactNode => {
    // A turn the Super Agent's inbox injected — live (`superEvent`) or replayed from the
    // transcript (its `[super …]` prefix) — is a small event chip, not an owner's bubble.
    if (item.kind === 'user' && (item.superEvent || superEventOf(item.text))) {
      const group = superGroups.get(item.id);
      if (group && superCtx && group.kind === 'recap') {
        // A hidden card builds nothing: building a question or a team card counts it as drawn,
        // and the tail would then skip what the owner cannot see. The streaming tail of the
        // turn (`accruing`, the anchor's own) goes to the last segment that SHOWS something,
        // as `liveTail` does, so a live run keeps growing. One flat keyed list, like the
        // transcript's: a question card moving to a newer segment keeps its state.
        const hidden = hiddenRecaps.has(item.id);
        const shows = (seg: RunSegment<ChatItem>) => seg.kind === 'run' || shapeOf(seg.item).draw !== 'nothing';
        const body = hidden ? [] : (recapBodies.get(item.id) ?? []).filter((seg) => shows(seg) || cardsOf(seg).length > 0 || settledOf(seg).length > 0);
        let tail = body.length - 1;
        while (tail >= 0 && !shows(body[tail])) tail -= 1;
        return (
          <SuperRecapCard key={item.id} group={group} hidden={hidden} onToggle={toggleRecap}>
            {body.flatMap((seg, i) => [renderSegment(seg, accruing && i === tail, noStretches), ...questionNodes(seg)])}
          </SuperRecapCard>
        );
      }
      // Main Super's request (or its answer) on a member's stage: framed, in full (plan-r10 1).
      // Stored (its fenced text) or live (the chip's item, its text from the member's record).
      const request = requestTurnOf(item.text, superCtx?.requests);
      if (request) return <SuperRequestBlock key={item.id} turn={request} itemId={item.id} />;
      if (group && superCtx) {
        const mainTurn = !!group.batch && !!superCtx.mainBatches?.includes(group.batch);
        // Nothing to tell him: nothing drawn, not even the "Super için" mark.
        if (!eventWords(group, superCtx.titleFor)) return null;
        const line = <SuperEventLine key={item.id} group={group} titleFor={superCtx.titleFor} phone={glass} expanded={openEvents.has(item.id)} onToggle={toggleEvent} />;
        // A member's turn for main Super: marked "Super için" (never the owner's to answer).
        if (mainTurn) {
          return (
            <div key={item.id} className="super-for-main-turn" data-testid="super-for-main">
              <span className="super-for-main">{t('superStage.member.forSuper')}</span>
              {line}
            </div>
          );
        }
        return line;
      }
      return <SuperEventChip key={item.id} text={item.text} />;
    }
    // Pictures the Super Agent opened on the Mac's stage, as the phone sees them: a strip. A remote
    // computer draws that stage itself, live, so a strip there only repeats it and goes stale
    // (owner 2026-10-29: "On the Mac's stage now" under pictures long gone from the stage).
    // The glass phone has the Stage itself, one tap under the header (owner 2026-12-06: "bu tip
    // bir sunuma gerek yok artık telefonda zaten stage'e erişebiliyoruz"): no strip there either.
    if (item.kind === 'user' && item.stageMedia) {
      if (remoteDesktop || glass) return null;
      return <StageMediaStrip key={item.id} items={item.stageMedia} snapshot={item.stageSnapshot ? item.ts : undefined} onOpenFile={handleOpenFile} />;
    }
    // The owner's answer to a question card in the super chat: the card's receipt, never a bubble.
    if (item.kind === 'user' && superView && parseSuperAnswer(item.text)) {
      return <SuperAnswerReceipt key={item.id} text={item.text} itemId={item.id} />;
    }
    // Any other turn the server or the app wrote by itself (a rotation's handoff, a resume, a
    // card receipt): never his bubble. A new session is one quiet line; the rest draw nothing.
    if (item.kind === 'user') {
      const injected = injectedTurnOf(item.text);
      if (injected === 'fresh') return <SuperEventChip key={item.id} text={item.text} fresh />;
      if (injected === 'hidden') return null;
    }
    if (item.kind === 'text' && doneRepeats.has(item.id)) return null;
    // `dreamcontext present` in a normal chat: one quiet row, the files themselves on the right.
    if (!superView && item.kind === 'tool') {
      const presented = presentedBy(item);
      if (presented) return <PresentRow key={item.id} row={presented} session={session.claudeId} />;
    }
    // The phone says it on the one live line under the chat (`compacting`), never on a card too.
    if (glass && item.kind === 'compact' && item.status === 'running') return null;
    const shape = shapeOf(item);
    switch (shape.draw) {
      case 'nothing': return null;
      case 'card':
        return shape.parties.length === 1
          ? partyCard(shape.parties[0])
          : <Fragment key={item.id}>{shape.parties.map(partyCard)}</Fragment>;
      case 'board': {
        const board = <BoardEmbed key={item.id} path={shape.path} onOpenBoard={handleOpenBoard} />;
        return shape.parties.length ? <Fragment key={item.id}>{board}{shape.parties.map(partyCard)}</Fragment> : board;
      }
      case 'row': break;
    }
    const view = (
      <ItemView
        key={item.id}
        item={item}
        session={session}
        onOpenFile={handleOpenFile}
        onOpenBoard={handleOpenBoard}
        onAction={handleAction}
        conversationId={session.claudeId}
        onQuote={handleQuote}
        actor="lead"
        stretch={stretch?.stretch}
        stretchRunning={stretch?.running}
        replyGroup={replyMap?.get(item.id)?.groupId}
        onReplyJump={superView ? handleReplyJump : undefined}
        replyHeads={replyHeads?.get(item.id)}
        onReplyTarget={superView ? handleReplyTarget : undefined}
        stageCards={turnCards?.get(item.id)}
      />
    );
    if (!shape.parties.length && !shape.guarded) return view;
    // The row stays a direct child of the transcript (a Fragment adds no box), and whatever
    // follows it sits right under it.
    return (
      <Fragment key={item.id}>
        {view}
        {shape.guarded && <BypassNoticeCard command={shape.guarded.command} toolName={shape.guarded.toolName} />}
        {shape.parties.map(partyCard)}
      </Fragment>
    );
  };

  /** What a segment is to the stretch pass: step lines join their speaker's stretch, anything
   *  else the reader can see ends it, and what draws nothing is skipped. Every step in the main
   *  transcript is the lead's; a teammate's own steps live in its drill-in. */
  const probesOf = (seg: RunSegment<ChatItem>): StretchProbe[] => {
    // The quiet steps line carries no avatar: it ends a stretch like any other block.
    if (seg.kind === 'run') return [{ key: `run:${seg.items[0].id}`, step: false, invisible: false, actor: 'lead', running: false }];
    const item = seg.item;
    const shape = shapeOf(item);
    if (shape.draw !== 'row') {
      return [{ key: item.id, step: false, invisible: shape.draw === 'nothing', actor: 'lead', running: false }];
    }
    const step = item.kind === 'tool' || item.kind === 'thinking';
    const running = (item.kind === 'tool' && item.status === 'running') || (item.kind === 'thinking' && !item.done);
    const probes: StretchProbe[] = [{ key: item.id, step, invisible: false, actor: 'lead', running }];
    if (shape.parties.length || shape.guarded) probes.push({ key: `${item.id}:after`, step: false, invisible: false, actor: 'lead', running: false });
    return probes;
  };

  // `stillAccruing` (see `toolRunPhase`) is true only for a run that is the LAST thing in the
  // live transcript while the turn is still going — i.e. the next tool call would join it.
  // The moment the agent emits its answer, that run stops being the tail and collapses.
  //
  // The KEY comes from `toolRunKeyItem` — the run edge the window cannot move — because a
  // reveal merges newly mounted older items into the head run. Keyed on the first item, that
  // merge was a key change: React remounted the card, the open toggle reset to the collapsed
  // first frame, every row node was rebuilt (so the anchor hold had nothing left to measure),
  // and "Show earlier messages" read as doing nothing at all (owner report 08-01, second
  // pass). See the helper's own doc for why the accruing tail keys off its head instead.
  // `past`: a history row. A run the late history takes over while it still accrues would cross from
  // one edge to the other there, and close under a reader inside it, so it keeps its live key.
  const pastRunKeys = new Set<string>();
  const runKeyFor = (items: readonly ChatItem[], accruing: boolean, past: boolean): string => {
    const live = liveRunKeysRef.current;
    const held = past ? items.map((it) => live.get(it.id)).find((k) => k !== undefined && !pastRunKeys.has(k)) : undefined;
    const key = held ?? `run-${toolRunKeyItem(items, accruing).id}`;
    if (past) pastRunKeys.add(key);
    else for (const it of items) { if (accruing) live.set(it.id, key); else { live.delete(it.id); openedStepsRef.current.delete(it.id); } }
    return key;
  };
  const renderSegment = (seg: RunSegment<ChatItem>, accruing: boolean, stretches: Map<string, NonNullable<Stretch>>, past = false): React.ReactNode => {
    if (seg.kind === 'single') return itemNode(seg.item, stretches.get(seg.item.id), accruing);
    // The same quiet line in every view; only the Super puts a landed one away behind its answer.
    return (
      <SuperStepsLine
        key={runKeyFor(seg.items, accruing, past)}
        items={seg.items as StepLineItem[]}
        openedSteps={openedStepsRef.current}
        stillAccruing={accruing}
        hidden={hostedRuns.has(runKeyOf(seg.items))}
        waiting={accruing && waitingOnOwner}
        startedAt={conv.turnStartedAt}
        onOpenFile={handleOpenFile}
        replyGroup={replyMap?.get(seg.items[0].id)?.groupId}
      />
    );
  };

  // Only the WINDOW is mapped — see the window section above. Everything older than
  // `firstShown` is not rendered at all (not hidden with CSS: not mounted), which is what
  // bounds this pane's DOM and its memory regardless of how long the conversation runs.
  // Segmentation happens INSIDE each windowed slice, so a run can never straddle the window
  // edge (revealing older entries would otherwise re-shape a group the reader is looking at)
  // nor the history/live boundary. Quest-map bookkeeping weighs nothing there: it rides in a
  // run the real steps formed, and never forms one.
  // Event turns fold INSIDE each piece too (plan r4 D8): a group never straddles the window
  // edge, the history/live boundary or a notice; the anchor stays and renders the line.
  const superGroups = new Map<string, SuperEventGroup>();
  // A recap's whole turn, segmented like the transcript and drawn inside its card rather than
  // flat under the line: its prose open, its tool runs as run cards, its questions as cards.
  const recapBodies = new Map<string, RunSegment<ChatItem>[]>();
  // Its steps join no stretch: the card is a surface of its own, not part of the lead's run.
  const noStretches = new Map<string, NonNullable<Stretch>>();
  // The Super Agent's questions to the owner, as cards under the turn that asked them
  // (superQuestions.ts, owner 2026-10-21 "soruyu hep chatta sorsun"): placed on what each
  // piece DRAWS (what it keeps, plus each recap card's body in its place), so a call folded into
  // an event line is not counted as drawn (the tail draws it), and one in a recap lands in its card.
  const questionCards = new Map<string, Array<AskRef & { live: boolean }>>();
  /** Every item the Super chat draws, in reading order: where an owner card is placed. */
  const drawnForCards: ChatItem[] = [];
  /** Steps inside a recap card he closed: in the list above, not on the screen. */
  const inClosedRecap = new Set<string>();
  const foldSuper = <T extends ChatItem>(piece: T[]): T[] => {
    let kept = piece;
    let drawn = piece;
    if (superCtx) {
      // A request turn's answer is the member's reply to main Super: drawn, never folded away.
      const requests = piece.filter((it) => it.kind === 'user' && requestTurnOf((it as { text?: string }).text, superCtx.requests) !== null).map((it) => it.id);
      const folded = groupSuperEventTurns(piece as Array<T & { text?: string }>, { ownerBatches: superCtx.ownerBatches, mainBatches: superCtx.mainBatches, expanded: openEvents, whole: new Set(requests), breaks: conversationBreaks });
      for (const [k, g] of folded.groups) superGroups.set(k, g);
      const inCard = new Set<string>();
      for (const [k, g] of folded.groups) {
        if (g.kind !== 'recap') continue;
        const ids = new Set(g.folded);
        for (const id of ids) { inCard.add(id); if (hiddenRecaps.has(k)) inClosedRecap.add(id); }
        const body = piece.filter((it) => ids.has(it.id));
        recapBodies.set(k, segmentSteps(body));
      }
      kept = folded.kept;
      const keptIds = new Set(kept.map((it) => it.id));
      drawn = piece.filter((it) => keptIds.has(it.id) || inCard.has(it.id));
    }
    // The phone's mirror draws them too (its cards come from /api/agent/super-questions).
    if (superView) for (const [k, cards] of placeQuestionCards(drawn)) questionCards.set(k, cards);
    if (superView) drawnForCards.push(...drawn);
    return kept;
  };
  const historySlice = viewHistory.slice(historyFrom, historyTo);
  const liveSlice = viewItems.slice(itemsFrom, itemsTo);
  // What came after the first row left out is drawn BELOW the cut, never piled under the last
  // mounted row: cards, notices and an interleaved feed's runs.
  const cutAt = rowsCut ? rowsCutAt([...viewHistory.slice(historyTo), ...viewItems.slice(itemsTo)]) : null;
  const historyCut = historyTo < viewHistory.length;
  // The member's closing words that repeat its answer to the Super Agent: drawn once (plan r4 E4).
  doneRepeats = teamDoneRepeats([...historySlice, ...liveSlice] as never);
  const historySegments = segmentSteps(foldSuper(historySlice));
  const liveDrawnFrom = drawnForCards.length;
  // The handoff receipt and the account move are drawn WHERE THEY HAPPENED, not docked under
  // the newest message: the turns that followed belong below them (owner, 2026-10-10). The
  // live slice is cut at each one's place and segmented piece by piece, so a tool run never
  // straddles a card, the same way it never straddles the history divider.
  const notices: Array<{ key: string; cut: number; node: React.ReactNode }> = [];
  // While an agenda row's thread is shown, the notices (placed by index into the full live list)
  // are not drawn; the full chat has them where they happened (C4).
  // What the branch guard did as this session started: it heads that session.
  if (!thread && conv.branchNotice) {
    const cut = noticeCut(conv.branchNotice.at, itemsFrom, conv.items.length, false);
    if (cut !== null) {
      notices.push({
        key: 'branch',
        cut,
        node: (
          <BranchStartBanner
            key="notice-branch"
            tone={conv.branchNotice.tone}
            message={conv.branchNotice.message}
            onDismiss={session.dismissBranchNotice}
          />
        ),
      });
    }
  }
  if (!thread && conv.handoff && !conv.handoff.dismissed) {
    const running = conv.handoff.stage === 'clearing' || conv.handoff.stage === 'resuming';
    const cut = noticeCut(conv.handoff.at, itemsFrom, conv.items.length, running);
    if (cut !== null) {
      notices.push({
        key: 'handoff',
        cut,
        node: <HandoffCard key="notice-handoff" run={conv.handoff} onDismiss={session.dismissHandoff} onOpenTask={openHandoffTask} />,
      });
    }
  }
  // The guarantee that the billed account never changes silently: shown where the
  // conversation moved, and it scrolls away with the turns before it like any other entry.
  if (!thread && conv.accountSwitch && !conv.accountSwitch.dismissed) {
    const cut = noticeCut(conv.accountSwitch.at, itemsFrom, conv.items.length, false);
    if (cut !== null) {
      notices.push({
        key: 'account-switch',
        cut,
        node: <AccountSwitchBanner key="notice-account-switch" move={conv.accountSwitch} onDismiss={session.dismissAccountSwitch} tool={session.tool} />,
      });
    }
  }
  // A Super whose tool cannot lead one started on Claude (D12): one grey line at the top.
  if (!thread && session.mode === 'super' && superCannotLead(session.claudeId)) {
    notices.push({ key: 'super-tool', cut: 0, node: <SuperToolLine key="notice-super-tool" member={!!paneMember} /> });
  }
  // Where a turn moved to another model or account, or that move stopped (C5, D6): one grey
  // line each, in place, scrolling away with the turns before it.
  if (!thread && conv.fallbacks?.length) {
    conv.fallbacks.forEach((f, i) => {
      const cut = noticeCut(f.at, itemsFrom, conv.items.length, false);
      if (cut === null) return;
      notices.push({ key: `fallback-${i}`, cut, node: <FallbackLine key={`notice-fallback-${i}`} frame={f.frame} tool={session.tool} /> });
    });
  }
  // The error stays as the record of what broke; once a turn has gone out after it (the retry
  // itself, or anything typed since), Retry would resend into a conversation that moved on.
  if (!thread && conv.lastError) {
    const errorAt = conv.lastErrorAt ?? conv.items.length;
    const cut = noticeCut(errorAt, itemsFrom, conv.items.length, false);
    if (cut !== null) {
      const movedOn = conv.items.slice(errorAt).some((it) => it.kind === 'user' && !it.stageMedia);
      // Wrapped, not passed: `retryLastMessage` is declared further down this render, and the
      // wrapper only reads it on click.
      notices.push({
        key: 'error',
        cut,
        node: <StreamErrorBanner key="notice-error" message={conv.lastError} onRetry={movedOn ? undefined : () => retryLastMessage()} />,
      });
    }
  }
  notices.sort((a, b) => a.cut - b.cut);
  const pastCut = (n: { cut: number }) => rowsCut && (historyCut || n.cut > liveSlice.length);
  const noticesBelow = notices.filter(pastCut);
  /** Notices drawn before the live segment at this index; `liveSegments.length` is the tail. */
  const noticesAt = new Map<number, typeof notices>();
  const liveSegments: RunSegment<ChatItem>[] = [];
  let pieceFrom = 0;
  for (const n of notices) {
    if (pastCut(n)) continue;
    liveSegments.push(...segmentSteps(foldSuper(liveSlice.slice(pieceFrom, n.cut))));
    pieceFrom = Math.max(pieceFrom, n.cut);
    noticesAt.set(liveSegments.length, [...(noticesAt.get(liveSegments.length) ?? []), n]);
  }
  liveSegments.push(...segmentSteps(foldSuper(liveSlice.slice(pieceFrom))));
  const noticeProbes = (i: number): StretchProbe[] => (noticesAt.get(i) ?? [])
    .map((n) => ({ key: `notice:${n.key}`, step: false, invisible: false, actor: 'lead', running: false }));
  // One item asked twice across pieces: only its latest call is live (pieces are placed in
  // reading order, and so is the map).
  const latestAsk = new Map<string, string>();
  for (const cards of questionCards.values()) for (const c of cards) latestAsk.set(c.item, c.toolItemId);
  /** The turn on screen goes on below the cut: the cards at its end so far belong there. */
  const cutTurnEnd = cutAt?.turnGoesOn ? drawnForCards[drawnForCards.length - 1]?.id ?? null : null;
  const cardsAt = (ids: readonly string[]): Array<AskRef & { live: boolean }> => {
    if (!questionCards.size) return [];
    return ids.flatMap((id) => questionCards.get(id) ?? [])
      .filter((c) => threadShows({ item: c.item, toolItemId: c.toolItemId }))
      .map((c) => ({ ...c, live: c.live && latestAsk.get(c.item) === c.toolItemId }));
  };
  const cardsOf = (seg: RunSegment<ChatItem>): Array<AskRef & { live: boolean }> => (
    cardsAt((seg.kind === 'run' ? seg.items.map((it) => it.id) : [seg.item.id]).filter((id) => id !== cutTurnEnd)));
  // Everything the owner is asked that has no asking call drawn above, under the last item drawn
  // before it was asked (cardPlacement.ts): an owner card, the Super's own open question whose
  // call is folded into an event line or not in the transcript, a member's wait with no card.
  // None of them goes to the chat's end while it has a place, so his later messages stay BELOW
  // it (owner 2026-11-15: a question asked before his message was drawn under it).
  const callAnchored = new Set<string>();
  for (const cards of questionCards.values()) for (const c of cards) if (c.live && latestAsk.get(c.item) === c.toolItemId) callAnchored.add(c.item);
  const { items: timedItems, questions: timedQuestions, members: timedMembers } = superView
    ? placedByTime(superQuestionView, placedOwnerCards, callAnchored)
    : NOTHING_TIMED;
  const cardsBelow = cutAt && timedItems.length ? cardsPastCut(drawnForCards, timedItems, timedQuestions, cutAt) : [];
  let ownerCardsAt: Map<string, SuperQueueItem[]> | null = null;
  const settledOf = (seg: RunSegment<ChatItem>): SuperQueueItem[] => {
    if (!timedItems.length) return [];
    ownerCardsAt ??= anchorOwnerCards(drawnForCards, cardsBelow.length ? timedItems.filter((q) => !cardsBelow.includes(q)) : timedItems, timedQuestions);
    const ids = seg.kind === 'run' ? seg.items.map((it) => it.id) : [seg.item.id];
    return ids.flatMap((id) => ownerCardsAt!.get(id) ?? []).filter((q) => threadShows({ item: q.id, sessionId: q.sessionId }));
  };
  const questionProbes = (seg: RunSegment<ChatItem>): StretchProbe[] => [
    ...cardsOf(seg).map((c): StretchProbe => ({ key: `question:${c.toolItemId}`, step: false, invisible: false, actor: 'lead', running: false })),
    ...settledOf(seg).map((q): StretchProbe => ({ key: `owner-card:${q.id}`, step: false, invisible: false, actor: 'lead', running: false })),
  ];
  /** The items that got a LIVE card above; every other open question goes to the tail. */
  const anchoredQuestions = new Set<string>();
  /** The owner cards drawn in their place above; a waiting one with no place goes to the tail. */
  const placedCards = new Set<string>();
  const cardNodes = (asks: ReturnType<typeof cardsOf>, timed: readonly SuperQueueItem[]): React.ReactNode[] => [
    ...asks.map((c) => {
      if (c.live) anchoredQuestions.add(c.item);
      return <SuperQuestionCard key={`question-${c.toolItemId}`} ask={c} session={session} />;
    }),
    ...timed.map((q) => {
      if (timedQuestions.has(q.id)) {
        anchoredQuestions.add(q.id);
        return <SuperQuestionCard key={`timed-question-${q.id}`} ask={{ item: q.id, kind: q.kind === 'ask' ? 'ask' : 'question', toolItemId: '', live: true }} session={session} />;
      }
      placedCards.add(q.id);
      if (timedMembers.has(q.id)) return <MemberWaitCard key={`member-${q.id}`} item={q} paused={!!superQuestionView?.pausedFor?.(q.sessionId)} />;
      return (
        <OwnerCardSlot
          key={`owner-card-${q.id}`}
          item={q}
          title={superQuestionView?.titleFor?.(q.sessionId) || q.member || shownQuestion(q.ownerText)}
          paused={tailHolds(q) && !!superQuestionView?.pausedFor?.(q.sessionId)}
          place="history"
        />
      );
    }),
  ];
  const questionNodes = (seg: RunSegment<ChatItem>): React.ReactNode[] => cardNodes(cardsOf(seg), settledOf(seg));
  // The accruing tail is the last segment that SHOWS something, not the last segment. An
  // empty thinking block is re-emitted after the run it sat inside (see `segmentToolRuns`),
  // and by array position alone that invisible single would demote the live run from tail to
  // not-tail — collapsing the group to "N steps" mid-turn, which is exactly the flicker
  // `stillAccruing` exists to prevent.
  let liveTail = liveSegments.length - 1;
  while (liveTail >= 0) {
    const seg = liveSegments[liveTail];
    if (seg.kind === 'run' || !rendersNothing(seg.item)) break;
    liveTail -= 1;
  }
  const accruingAt = (i: number) => i === liveTail && session.busy && !rowsCut;
  /** The live steps line is the turn's tail: it already says the turn is running, with its
   *  clock, so no separate Working line is drawn under it (owner 2026-11-07, every view since
   *  2026-11-28). */
  const stepsLineLive = liveTail >= 0 && liveSegments[liveTail].kind === 'run' && accruingAt(liveTail);
  // A LANDED turn's steps in the Super view (owner 2026-11-06): once the answer is written the
  // quiet line goes away and only the answer stays, with no way back to the rows (the hover
  // "steps" link was removed, owner 2026-11-08). Only a run whose next visible thing IS that
  // answer is put away: a turn that ended on a card, or on more steps, keeps its chip.
  for (const [segs, accruing] of [[historySegments, () => false], [liveSegments, accruingAt]] as const) {
    if (!superView) break;
    segs.forEach((seg, i) => {
      if (seg.kind !== 'run' || accruing(i) || seg.items.some((it) => it.kind === 'tool' && it.status === 'running')) return;
      // The run that holds the live browser keeps its line: the window must never vanish.
      if (browserHostToolId && seg.items.some((it) => it.id === browserHostToolId)) return;
      let j = i + 1;
      while (j < segs.length && segs[j].kind === 'single' && rendersNothing((segs[j] as { item: ChatItem }).item)) j += 1;
      const next = segs[j];
      // An answer that draws nothing (finished, whitespace only) cannot stand in for the run: the
      // chip stays. An open one stands in from its first commit, so the line and the answer row
      // swap in ONE commit and the tail never dips (`answerStandsInForRun`).
      if (!next || next.kind !== 'single' || next.item.kind !== 'text' || !answerStandsInForRun(next.item) || doneRepeats.has(next.item.id)) return;
      hostedRuns.add(runKeyOf(seg.items));
    });
  }
  // Reply strips (owner 2026-10-23, pick 1A): ONE per answer group, its own transcript row,
  // before the first segment of the group this render SHOWS (a group cut by the window edge,
  // the history divider or a notice still gets exactly one). Decided once, in reading order,
  // so the stretch pass and the nodes agree.
  const stripAt = new Map<RunSegment<ChatItem>, { groupId: string; targets: string[]; parts?: number[] }>();
  // Not while an agenda row's thread is shown (C4.1): the thread already is what it answers.
  if (replyMap && !thread) {
    const seen = new Set<string>();
    for (const seg of [...historySegments, ...liveSegments]) {
      const head = seg.kind === 'run' ? seg.items[0] : seg.item;
      const g = replyMap.get(head.id);
      if (!g || seen.has(g.groupId) || (seg.kind === 'single' && rendersNothing(seg.item))) continue;
      seen.add(g.groupId);
      if (g.strip) stripAt.set(seg, g);
    }
  }
  const stripProbes = (seg: RunSegment<ChatItem>): StretchProbe[] => (stripAt.has(seg)
    ? [{ key: `strip:${stripAt.get(seg)!.groupId}`, step: false, invisible: false, actor: 'lead', running: false }]
    : []);
  /** What one target reads on a strip: his own words (without an About block it opened with),
   *  or a question card's answer. */
  const replyQuoteOf = (id: string, max: number): string => ownerQuote(replyItems?.get(id), max);
  const stripNodes = (seg: RunSegment<ChatItem>): React.ReactNode[] => {
    const g = stripAt.get(seg);
    if (!g) return [];
    const many = g.targets.length > 1;
    const label = many ? t('super.reply.nMessages').replace('{n}', String(g.targets.length)) : t('super.reply.yourMessage');
    // A single-section answer whose mark names parts of one message: those parts' chips.
    const named = g.parts?.map((j) => messagePart(replyItems?.get(g.targets[0]), j));
    if (g.parts && named?.length && named.every(Boolean)) {
      const ps = named as Array<NonNullable<ReturnType<typeof messagePart>>>;
      const words = ps.map((p) => p.words).filter((w, i, all) => w && all.indexOf(w) === i).join(' · ');
      return [(
        <div key={`strip-${g.groupId}`} className="chat-reply-strip" data-reply-strip={g.groupId}>
          <PartStrip
            abouts={ps.map((p) => p.about)}
            parts={g.parts}
            words={words}
            superSid={superView ? session.claudeId : null}
            onJump={() => replyJumpRef.current.jumpToReplyTarget(g.targets[0], g.parts?.[0])}
          />
        </div>
      )];
    }
    return [(
      <div key={`strip-${g.groupId}`} className="chat-reply-strip" data-reply-strip={g.groupId}>
        <ReplyStrip
          label={label}
          quotes={g.targets.slice(0, 3).map((id) => replyQuoteOf(id, many ? 40 : 80))}
          media={many ? null : ownerMedia(replyItems?.get(g.targets[0]))}
          onJump={() => replyJumpRef.current.jumpToReplyTarget(g.targets[0])}
        />
      </div>
    )];
  };
  // Stretches, like consecutive Slack messages: one avatar opens each run of the lead's step
  // lines and the rest are bare verbs under it (`stepStretches`). This pass only sets props;
  // it never wraps rows, so every single stays a direct child of the transcript. The history
  // divider is something the reader sees, so a stretch never runs across it.
  // A run row's card hand-back, one stable function per run (the rows are memoized).
  const runReportFor = (meta: FeedItem['feed']): ((text: string) => void) | undefined => {
    if (meta.sessionKind !== 'run' || !feed?.onRunReport) return undefined;
    let fn = runReports.current.get(meta.sessionKey);
    if (!fn) {
      fn = (text: string) => feedLatest.current?.onRunReport?.(feedLatest.current.items.find((x) => x.feed.sessionKey === meta.sessionKey)?.feed ?? meta, text);
      runReports.current.set(meta.sessionKey, fn);
    }
    return fn;
  };
  /** The feed's rows `[from, to)` of `list`: day rule (`withDay`, the head only), unread divider,
   *  each session's boundary, its rows, its foot and its working line. */
  const pushFeedRows = (nodes: React.ReactNode[], list: readonly FeedItem[], from: number, to: number, withDay: boolean): void => {
    if (!feed) return;
    const dividerKey = feed.divider?.key ?? null;
    for (let i = from; i < to; i++) {
      const it = list[i];
      const meta = it.feed;
      const marks = feedMarks(list, i, dividerKey, from);
      if (withDay && marks.day !== null) {
        nodes.push(<div key={`fday-${it.id}`} className="agents-feed-day chat-feed-day" data-feed-day><span>{feed.labels.day(meta.lastAt)}</span></div>);
      }
      if (marks.divider && feed.divider) {
        nodes.push(
          <div key="feed-new" className="agents-feed-new chat-feed-new" data-feed-divider>
            <span>{feed.labels.divider(feed.divider.count, feed.divider.moreAbove)}</span>
          </div>,
        );
      }
      if (marks.boundary) {
        const open = feed.onBoundary;
        const boundaryClass = `chat-history-divider chat-feed-boundary${open ? '' : ' chat-feed-boundary--still'}${meta.status === 'failed' ? ' chat-feed-boundary--failed' : ''}`;
        nodes.push(open ? (
          <button key={`fbound-${meta.sessionKey}`} type="button" className={boundaryClass} data-feed-boundary={meta.sessionKey} onClick={() => open(meta)}>
            {feed.labels.boundary(meta)}
            <span className="chat-feed-boundary-go" aria-hidden>›</span>
          </button>
        ) : (
          <div key={`fbound-${meta.sessionKey}`} className={boundaryClass} data-feed-boundary={meta.sessionKey}>
            {feed.labels.boundary(meta)}
          </div>
        ));
        if (meta.missing) nodes.push(<div key={`fmiss-${meta.sessionKey}`} className="chat-feed-note" data-feed-missing>{feed.labels.missing}</div>);
        if (meta.truncated) {
          nodes.push(open ? (
            <button key={`ftrunc-${meta.sessionKey}`} type="button" className="chat-feed-note chat-feed-link" onClick={() => open(meta)}>
              {feed.labels.truncated}
            </button>
          ) : <div key={`ftrunc-${meta.sessionKey}`} className="chat-feed-note">{feed.labels.truncated}</div>);
        }
      }
      if (!meta.empty) {
        const said = it.kind === 'text' ? feed.labels.note(meta) : null;
        const row = <ItemView key={it.id} item={said !== null ? { ...it, text: said } : it} onOpenFile={handleOpenFile} onOpenBoard={handleOpenBoard} report={runReportFor(meta)} actor="lead" readOnly />;
        nodes.push(meta.origin === 'failure' ? <div key={it.id} className="chat-feed-failure" data-feed-failure>{row}</div> : row);
      }
      if (marks.last && meta.sessionKind === 'run' && feed.runFoot) {
        nodes.push(<Fragment key={`frun-${meta.sessionKey}`}>{feed.runFoot(meta, { openFile: handleOpenFile })}</Fragment>);
      }
      if (feedRunWorking(meta, marks)) {
        // In the Super view a run in flight looks like a turn in flight: the same live steps line,
        // never a Working pill (owner 2026-11-07) nor a pane of its own (owner 2026-11-14).
        const startedAt = Date.parse(meta.startedAt) || undefined;
        nodes.push(
          <div key={`fwork-${meta.sessionKey}`} data-feed-working={meta.sessionKey}>
            {superView
              ? <RunLiveLine claudeId={meta.claudeId} startedAt={startedAt} onOpenFile={handleOpenFile} />
              : <WorkingIndicator label={feed.labels.working} startedAt={startedAt} />}
          </div>,
        );
      }
      // What the read observer watches: a run session's end (its last row, or its boundary).
      if (marks.last && meta.sessionKind === 'run') {
        nodes.push(<div key={`fseen-${meta.sessionKey}`} className="chat-feed-seen" data-feed-seen={meta.sessionKey} aria-hidden />);
      }
    }
  };
  // "earlier conversation ↑ · resumed" only where he came back after a real break (resumeBreakShown):
  // never where a reconnect, reopen or handoff happened to split the transcript from the live tail.
  const resumeDivider = showsHistory && !historyCut && (!feed || interleave) && !quietResume && resumeBreakShown(viewHistory, viewItems);
  // An interleaved feed's runs inside the conversation: each before the first row that came after
  // it, a run in flight (and anything newer than the last row) after the last row.
  const inlineAt = new Map<RunSegment<ChatItem>, FeedGroup[]>();
  const inlineTail: FeedGroup[] = [];
  const inlineBelow: FeedGroup[] = [];
  if (feed && inlineFeed.length > 0) {
    const shownSegs = [...(showsHistory ? historySegments : []), ...liveSegments];
    const segTs = (seg: RunSegment<ChatItem>): number => itemTimeMs(seg.kind === 'run' ? seg.items[0] : seg.item);
    const groups = feedGroups(inlineFeed);
    inlinePlacement(groups, shownSegs.map(segTs)).forEach((at, k) => {
      if (at >= shownSegs.length) { (cutAt && groups[k].anchor >= cutAt.ts ? inlineBelow : inlineTail).push(groups[k]); return; }
      const seg = shownSegs[at];
      inlineAt.set(seg, [...(inlineAt.get(seg) ?? []), groups[k]]);
    });
  }
  const inlineProbesOf = (groups: readonly FeedGroup[] | undefined): StretchProbe[] => (groups ?? [])
    .map((g) => ({ key: `feed:${g.key}`, step: false, invisible: false, actor: 'lead', running: false }));
  const inlineNodesOf = (groups: readonly FeedGroup[] | undefined): React.ReactNode[] => {
    const out: React.ReactNode[] = [];
    for (const g of groups ?? []) pushFeedRows(out, inlineFeed, g.from, g.to, false);
    return out;
  };
  const stretches = stepStretches([
    ...historySegments.flatMap((seg) => [...inlineProbesOf(inlineAt.get(seg)), ...stripProbes(seg), ...probesOf(seg), ...questionProbes(seg)]),
    { key: 'history-divider', step: false, invisible: !resumeDivider, actor: 'lead', running: false },
    ...liveSegments.flatMap((seg, i) => [...noticeProbes(i), ...inlineProbesOf(inlineAt.get(seg)), ...stripProbes(seg), ...probesOf(seg), ...questionProbes(seg)]),
    ...noticeProbes(liveSegments.length),
    ...inlineProbesOf(inlineTail),
  ]);
  // The phone's sticky day chip (plan pwa-liquid-glass C5): before the first segment of each local
  // day, glass only; the Mac draws none. Walked in render order, history first. Every chip sits in
  // the one transcript, so only the LAST chip is sticky: earlier chips scroll away instead of piling
  // up under it (r1 C). The key carries the chip's order, so a day seen twice (clocks apart across
  // midnight) never repeats a key.
  const segDay = (seg: RunSegment<ChatItem>): { ts: number; day: string } | null => {
    const first = seg.kind === 'single' ? seg.item : seg.items[0];
    const ts = (first as { ts?: number } | undefined)?.ts;
    return typeof ts === 'number' && ts > 0 ? { ts, day: dayKeyOf(ts) } : null;
  };
  let lastChipSeg: RunSegment<ChatItem> | null = null;
  if (glass) {
    let walk = '';
    for (const seg of [...historySegments, ...liveSegments]) {
      const d = segDay(seg);
      if (d && d.day !== walk) { walk = d.day; lastChipSeg = seg; }
    }
  }
  let lastDay = '';
  let chipN = 0;
  const dayNodes = (seg: RunSegment<ChatItem>): React.ReactNode[] => {
    if (!glass) return [];
    const d = segDay(seg);
    if (!d || d.day === lastDay) return [];
    lastDay = d.day;
    chipN += 1;
    const current = seg === lastChipSeg;
    return [<div key={`day-${d.day}-${chipN}`} className={current ? 'pg-day-chip pg-day-chip--current' : 'pg-day-chip'} data-testid="pg-day-chip" data-settle-ignore=""><span>{phoneDayLabel(d.ts, Date.now(), { today: t('phone.chat.today'), yesterday: t('phone.row.yesterday') })}</span></div>];
  };
  const historyNodes = historySegments.flatMap((seg) => [...dayNodes(seg), ...inlineNodesOf(inlineAt.get(seg)), ...stripNodes(seg), renderSegment(seg, false, stretches, true), ...questionNodes(seg)]);
  const noticeNodes = (i: number) => (noticesAt.get(i) ?? []).map((n) => n.node);
  const liveNodes = [
    ...liveSegments.flatMap((seg, i) => [...noticeNodes(i), ...dayNodes(seg), ...inlineNodesOf(inlineAt.get(seg)), ...stripNodes(seg), renderSegment(seg, accruingAt(i), stretches), ...questionNodes(seg)]),
    ...noticeNodes(liveSegments.length),
    ...inlineNodesOf(inlineTail),
    // Rows are left out from here to the chat's end (`nextRowsEnd`). One keyed list with what
    // follows, so an open card that crosses the cut moves and is never mounted again.
    ...(rowsCut ? [
      <div key="rows-cut" data-rows-cut hidden />,
      ...noticesBelow.map((n) => n.node),
      ...cardNodes(cutTurnEnd ? cardsAt([cutTurnEnd]) : [], cardsBelow.filter((q) => threadShows({ item: q.id, sessionId: q.sessionId }))),
      ...inlineNodesOf(inlineBelow),
    ] : []),
  ];
  // ONE keyed list, the history and the live rows: a live row the late history takes over moves
  // within it and stays the same element, so the hold still finds what he reads, and an open card
  // stays open. Two lists would mount it again.
  const transcriptNodes: React.ReactNode[] = [
    ...(showsHistory ? historyNodes : []),
    // The kept copy is on screen and the Mac has not answered: said in one line, the read is tried
    // again on its own (chatSession seedHistory).
    ...(showsHistory && conv.historyKept ? [<div key="history-kept" className="chat-feed-note" role="status" data-history-kept>{t('chat.history.kept')}</div>] : []),
    ...(resumeDivider ? [<div key="history-divider" className="chat-history-divider" aria-hidden>earlier conversation ↑ · resumed</div>] : []),
    ...liveNodes,
  ];
  // A card still waiting on the owner that has NO anchor in what is drawn (it was posted before the
  // first drawn message: behind "Show earlier messages", or in a chat whose window moved on) is
  // older than everything on screen, so it is drawn FIRST, in time order, and his later messages
  // come below it. It used to fall to the chat's tail, so a stack of old waiting cards sat under
  // every message he wrote (owner 2026-11-24).
  const headCards: React.ReactNode[] = unplacedWaitingCards({ items: timedItems, questions: timedQuestions, members: timedMembers }, placedCards)
    .filter((q) => threadShows({ item: q.id, sessionId: q.sessionId }))
    .map((q) => {
      placedCards.add(q.id);
      return (
        <OwnerCardSlot
          key={`owner-card-${q.id}`}
          item={q}
          title={superQuestionView?.titleFor?.(q.sessionId) || q.member || shownQuestion(q.ownerText)}
          paused={!!superQuestionView?.pausedFor?.(q.sessionId)}
          place="history"
        />
      );
    });
  // Only a party still AT WORK trails the transcript: one whose first call is older than the
  // window, or that no call here placed. A running team must never vanish with the call that
  // sent it. A FINISHED party never trails (owner 09-27: a cleared build card docked under the
  // newest message, below the live review it came before): it renders where it happened, or
  // waits for the reveal that mounts its anchor.
  const trailingParties = drawnParties
    .filter((p) => !renderedParties.has(p.id))
    .filter((p) => liveRunsOf(p).some((r) => r.status === 'running'))
    .map(partyCard);

  // A real process exit (`meta-exit`) OR the WS having dropped — either way the composer
  // is replaced by the Session-ended banner (state 12); `status==='connecting'` never
  // reaches here (that's the ReconnectingChip's own condition, below).
  const ended = session.status === 'closed' || !!conv.exited;

  // Not signed in (chatProtocol's `auth-required`) — takes precedence over `ended`, because
  // when the CLI exits on a failed-auth turn "Session ended · Resume" would send the user
  // round the same loop forever. The missing credential is the real state to report.
  const needsSignIn = !!conv.authRequired;
  /** The Composer is what draws under the shelf: the negation of every banner branch below, in
   *  the same order. The checkout chip rides in its bottom row only then. */
  const composerDrawn = !needsSignIn && !session.handedOver
    && !ended && !hitlPending && !readOnly;

  // The turn is in flight but the transcript has nothing to show for it yet — before the
  // CLI's first frame (spawn + SessionStart brain preload), or in a gap between a tool
  // result and the next block. Without this the pane looks idle while it is working.
  const compacting = glass && !ended && conv.items.some((it) => it.kind === 'compact' && it.status === 'running');
  // In the Super view only what is DRAWN can show the turn is alive: a step folded into an event
  // line runs unseen, and then the one Thinking line speaks for it.
  const progressItems = superView && !thread ? drawnForCards.slice(liveDrawnFrom).filter((it) => !inClosedRecap.has(it.id)) : conv.items;
  const working = !ended && session.busy
    && (rowsCut || !turnHasVisibleProgress(progressItems, conv.pending.length, !superView));
  /** The one live line at the chat's end: with no steps line at the tail, or while the phone compacts. */
  const liveLineShown = compacting || (!stepsLineLive
    && (superView ? working : workingPillShown(!ended && session.busy, conv.pending.length, askRouting != null)));
  // A resumed chat whose transcript is still on its way is not empty: "Say something to start"
  // flashed before every reopened chat's history (owner 2026-12-06, the Super row on the phone).
  const isEmpty = !working && !conv.historyPending
    && conv.history.length === 0 && conv.items.length === 0 && conv.pending.length === 0
    // His message waiting on the wire is drawn as his bubble (OutboxBubbles): never the empty hero over it.
    && !conv.queued.some((q) => q.outbox)
    // A line's filter showing what was said before a handoff is not an empty chat (ajanda-baglar).
    && viewHistory.length === 0
    && (!feed || (feedLen === 0 && inlineFeed.length === 0 && !feed.loading && !feed.failed));

  // The past has not landed and none of it is on screen (the feed says its own loading).
  const historyAwaited = !!conv.historyPending && conv.history.length === 0 && !feed?.loading && !feed?.failed;

  // ── The feed segment: an agent's past sessions above this conversation (chatFeed.ts) ──
  const feedNodes: React.ReactNode[] = [];
  if (feed) {
    if (feed.loading) {
      feedNodes.push(<div key="feed-loading" className="chat-feed-note" data-feed-loading>{feed.labels.loading}</div>);
    } else if (feed.failed) {
      feedNodes.push(
        <div key="feed-failed" className="chat-feed-note" data-feed-failed>
          {feed.labels.error}{' '}
          <button type="button" className="chat-feed-link" onClick={feed.onRetry}>{feed.labels.retry}</button>
        </div>,
      );
    }
    if (feedLen > 0 && feedFrom === 0 && !feed.hasMore && feed.labels.end) {
      feedNodes.push(<div key="feed-end" className="chat-feed-end" data-feed-end>{feed.labels.end}</div>);
    }
    pushFeedRows(feedNodes, feedItems, feedFrom, feedLen, true);
    // A typed draft counts: the owner left something there ("Continuing · started …").
    const liveEmpty = !session.busy && !conv.draft && conv.history.length === 0 && conv.items.length === 0 && conv.pending.length === 0;
    if (feed.labels.live && liveDividerShown({ loading: feed.loading, failed: feed.failed, feedLen, liveEmpty })) {
      feedNodes.push(<div key="feed-live" className="chat-history-divider" data-feed-live aria-hidden>{feed.labels.live}</div>);
    }
  }

  // The read observer: a run session whose end has been on screen (half of its sentinel inside
  // the scroller) tells the host, which advances that slug's read mark (the roster badge).
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const hasFeed = !!feed;
  // Read only while he can see it: a chat kept in a warm Super stage (super/warmStages.ts) is laid
  // out and "intersecting" but covered, and is not foreground (`minimized`). Shown again, the
  // observer is made anew and reads what is in view then.
  const feedShown = !session.minimized;
  useEffect(() => {
    const root = scrollRef.current;
    const inner = contentRef.current;
    if (!hasFeed || !feedShown || !root || !inner || typeof IntersectionObserver === 'undefined') return;
    const byKey = new Map(allFeedItems.map((it) => [it.feed.sessionKey, it.feed]));
    const io = new IntersectionObserver((seen) => {
      for (const en of seen) {
        if (!en.isIntersecting || session.minimized || root.closest('.super-surface[data-warm]')) continue;
        const meta = byKey.get((en.target as HTMLElement).dataset.feedSeen ?? '');
        if (meta?.unread) feedRef.current?.onSeen(meta);
      }
    }, { root, threshold: 0.5 });
    inner.querySelectorAll('[data-feed-seen]').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [hasFeed, feedShown, allFeedItems, feedFrom]); // eslint-disable-line react-hooks/exhaustive-deps
  // With unread, the pane opens with the "N new" divider at the top of the viewport, unpinned —
  // once per open (a remount within the open, a respawn, reopens pinned to the bottom).
  const dividerKeyNow = feed?.divider?.key ?? null;
  const wantsDivider = !!feed?.scrollToDivider && !feed.loading;
  // The pane can mount before its box has a size (a phone's slide-in): the scroll waits for one.
  const [dividerTry, setDividerTry] = useState(0);
  useLayoutEffect(() => {
    if (!wantsDivider || !dividerKeyNow) return;
    const idx = feedItems.findIndex((it) => it.feed.sessionKey === dividerKeyNow);
    if (idx >= 0 && idx < firstShown) {
      setStick(false);
      setFirstShownState(idx);
      return;
    }
    const sc = scrollRef.current;
    const el = contentRef.current?.querySelector<HTMLElement>('[data-feed-divider]');
    if (!sc || !el || sc.clientHeight === 0) {
      if (dividerTry < 40) { const t = setTimeout(() => setDividerTry((n) => n + 1), 50); return () => clearTimeout(t); }
      return undefined;
    }
    setStick(false);
    setScrollTop(sc, Math.max(0, contentTopOf(el, sc) - 8));
    captureAnchor();
    feedRef.current?.onDividerScrolled();
    return undefined;
  }, [wantsDivider, dividerKeyNow, feedItems, firstShown, setStick, captureAnchor, dividerTry]);
  useEffect(() => { feedRef.current?.onPinned(pinned); }, [pinned]);

  // The Super chat's unread marks: the rules, the marks and the painting live in the hook.
  const unreadItems = useMemo(() => [...conv.history, ...conv.items], [conv.history, conv.items]);
  // A unit the thread filter does not draw (C4.3): a message outside it, or a card it hides.
  const threadUnitHidden = useMemo(() => (thread
    ? (u: UnreadUnit) => (u.itemId ? !thread.entries.has(u.itemId) : u.question ? !threadShows({ item: u.question }) : true)
    : null), [thread, threadShows]);
  const superUnread = useSuperUnread({
    // The view is null once taken back: the record is gone then, and the session may stay.
    enabled: !!superView && !!superQuestionView,
    vault: vault ?? null,
    // A member's Super chat (mode super, bound to its member): its own marks and its own count.
    superId: paneSuperId,
    api,
    items: unreadItems,
    fold: !!superCtx,
    ownerBatches: superCtx?.ownerBatches ?? NO_BATCHES,
    mainBatches: superCtx?.mainBatches ?? NO_BATCHES,
    // Absent on a phone mirror's context: the old rule (every event turn) stays there.
    ...(superCtx?.countBatches ? { countBatches: superCtx.countBatches } : {}),
    breaks: conversationBreaks,
    openQuestions: superQuestionView?.open ?? NO_QUESTIONS,
    scrollRef,
    contentRef,
    dividerLabel: () => t('super.unread.divider'),
    // What he sees, not the follow flag: a view resting at the bottom after the follow stopped is
    // still at the bottom (D2).
    isPinned: () => atBottomRef.current,
    isGliding: () => !!glideRef.current,
    notMountedYet,
    // Declared below with the landing; read only after a render.
    landed: () => landedRef.current,
    hidden: threadUnitHidden,
  });
  const { rowOf: unreadRowOf, look: lookAtUnread } = superUnread;
  /** Prose lands under the rail's clearance; a question card whole when it fits, its top when not. */
  const unreadLanding = useCallback((u: UnreadUnit, row: HTMLElement, sc: HTMLElement) => (
    u.question ? landingFor('question', row.getBoundingClientRect().height, sc.clientHeight) : RAIL_CLEARANCE
  ), []);
  /** The jump's held row: the in-place hold already keeps the first visible row (D6). */
  const holdUnreadRow = useCallback(() => {}, []);
  const goToUnread = useUnreadJump({ scrollRef, rowOf: unreadRowOf, look: lookAtUnread, measureTop: contentTopOf, landingOf: unreadLanding, flashMs: FLASH_MS, holdRow: holdUnreadRow, captureAnchor, prevTopRef, restoreTopRef, glideRef, stopGlideRef });
  // The opened pane's landing (D7), once per mount: on the first unread with its "Okunmamış" line,
  // even above the window, as Telegram opens a chat. Nothing unread: the view stays where the
  // mount put it (the bottom). It waits, unspent, until the read marks are in and a resumed
  // transcript has landed; skipped once the reader has moved.
  const unreadReady = superUnread.ready;
  const openAtTried = useRef(false);
  useEffect(() => {
    session.viewAt = () => {
      const el = scrollRef.current;
      if (!el || el.clientHeight === 0) return null;
      // Opened long enough to be read, or touched: the opening is over, nothing lands elsewhere.
      const landed = landedRef.current || lastActivityAtRef.current > openedAtRef.current || performance.now() - openedAtRef.current > OPENING_MS;
      if (stickRef.current || (!rowsCutRef.current && isAtBottom(el))) return { landed };
      const fold = el.scrollTop;
      const row = itemRows().find((r) => contentTopOf(r, el) + r.getBoundingClientRect().height / (screenScaleOf(el) || 1) > fold);
      const m = session.getModel();
      const it = row && [...m.history, ...m.items].find((x) => x.id === row.dataset.itemId);
      return it ? { row: historyRowKey(it), offset: contentTopOf(row, el) - fold, landed } : { landed };
    };
    return () => { session.viewAt = null; };
  }, [session, itemRows]);
  // A waiting chat's kept rows are all it will have: it lands on the first unread by itself.
  const historyPending = !!conv.historyPending && !(session.waits && conv.history.length > 0);
  const firstUnread = superUnread.units[0] ?? null;
  // Another pane of this conversation stood here and gave its view (`session.openAt`): this one
  // opens on it. A view it moved to is his: the opening's own landing never takes it away.
  const openAtRef = useRef(session.openAt ?? null);
  const landedRef = useRef(!!openAtRef.current && (openAtRef.current.landed || !!openAtRef.current.row));
  const [, drawOpenAt] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    const at = openAtRef.current;
    if (!at) return;
    session.openAt = null;
    const it = at.row ? [...viewHistory, ...viewItems].find((x) => historyRowKey(x) === at.row) : undefined;
    if (!it) { openAtRef.current = null; return; }
    const el = scrollRef.current;
    const row = el && el.clientHeight > 0 ? itemRows().find((r) => r.dataset.itemId === it.id) : undefined;
    if (!el || !row) {
      // First pass: not homed yet, or above the window. Released (and mounted) here, placed by the
      // redraw this asks for, still before the paint.
      if (releaseToItem(it.id) === null) { openAtRef.current = null; return; }
      if (!openAtTried.current) { openAtTried.current = true; drawOpenAt(); }
      return;
    }
    openAtRef.current = null;
    setStick(false);
    jumpHeldRef.current = true;
    setScrollTop(el, contentTopOf(row, el) - (at.offset ?? 0));
    prevTopRef.current = el.scrollTop;
    restoreTopRef.current = el.scrollTop;
    setAtBottom(!rowsCutRef.current && isAtBottom(el));
    captureAnchor();
  });
  const openedAtRef = useRef(performance.now());
  useLayoutEffect(() => {
    if (!superView || landedRef.current || !unreadReady || historyPending) return;
    // Nothing unread in the kept rows: the full read may still hold some, so the opening goes on.
    if (session.waits && !firstUnread) return;
    landedRef.current = true;
    // A chat that opens filtered (reopened, unfolded) stays on its thread: no landing elsewhere.
    if (thread) return;
    if (!firstUnread || lastActivityAtRef.current > openedAtRef.current || glideRef.current) return;
    if (firstUnread.itemId && releaseToItem(firstUnread.itemId) === null) return;
    if (!firstUnread.itemId && !unreadRowOf(firstUnread)) return;
    setStick(false);
    jumpHeldRef.current = true;
    goToUnread(firstUnread, { instant: true });
  }, [superView, unreadReady, historyPending, firstUnread, releaseToItem, unreadRowOf, setStick, goToUnread, thread, session]);
  /** A question's card that trails the chat while rows are left out above it: the window moves to
   *  the end first, or those rows would land between him and the card he was sent to. */
  const showEndFor = useCallback((item: string) => {
    if (!rowsCutRef.current) return;
    const card = unreadRowOf({ key: '', ts: 0, itemId: null, question: item });
    const cut = contentRef.current?.querySelector(':scope > [data-rows-cut]');
    if (card && cut && !(cut.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    heldAnchorRef.current = null;
    setFirstShownState(Number.MAX_SAFE_INTEGER);
    setRowsEndState(Number.MAX_SAFE_INTEGER);
  }, [unreadRowOf]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const onMount = () => setRowsEndState(Number.MAX_SAFE_INTEGER);
    el.addEventListener(MOUNT_ROWS_EVENT, onMount);
    return () => el.removeEventListener(MOUNT_ROWS_EVENT, onMount);
  }, []);
  // The doors to a question (the agenda's waiting row): showQuestionCard asks this pane through
  // the event, and the pane goes straight to the card.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !superView) return undefined;
    const onDoor = (e: Event) => {
      const detail = (e as CustomEvent<SuperQuestionDetail>).detail;
      if (!detail?.item) return;
      e.preventDefault();
      // A card the thread filter hides is not drawn, so its door never reaches here; one that is
      // drawn but whose question unit the filter hides still lands normally.
      setStick(false);
      jumpHeldRef.current = true;
      showEndFor(detail.item);
      goToUnread(superUnread.units.find((u) => u.question === detail.item) ?? { key: `q:${detail.item}`, ts: 0, itemId: null, question: detail.item });
      detail.landed = 'card';
    };
    el.addEventListener(SUPER_QUESTION_EVENT, onDoor);
    return () => el.removeEventListener(SUPER_QUESTION_EVENT, onDoor);
  }, [superView, setStick, goToUnread, showEndFor, superUnread.units]);
  /** The jump button takes the focus from the composer and unmounts at the bottom: the typing goes
   *  back to the composer, on a pointer screen only (under a finger the keyboard would pop up). */
  const refocusComposer = () => { if (window.matchMedia('(hover: hover)').matches) session.focus(); };
  const goToLatest = () => {
    jumpHeldRef.current = false;
    stopGlideRef.current();
    placeAtBottom(null);
    refocusComposer();
  };
  /** A message he queued (⌥⏎, or ⏎ while a turn cannot take it) moves the view at his press, in
   *  every chat (owner 2026-12-13: a send mid-turn moved nothing outside the Super's own pane);
   *  its later arrival from the queue moves nothing (`queued` items, rule 1, r1). */
  const onQueued = () => {
    jumpHeldRef.current = false;
    stopGlideRef.current();
    placeAtBottom(null);
  };

  // A stage strip is not something the owner sent (ChatUserItem.stageMedia).
  const lastUserItem = [...conv.items].reverse().find((it): it is ChatUserItem => it.kind === 'user' && !it.stageMedia);
  // Nor, for the view, is anything that is not HIS send from this pane, in any chat: an event
  // turn (re-arming on its live chip dragged a reader down on every event), a server-submitted
  // opening prompt (sleep, a delegate run), a message typed elsewhere, a queue drain. Retry keeps
  // `lastUserItem`: a failed event turn is what it sends again.
  const lastOwnItem = [...conv.items].reverse().find((it): it is ChatUserItem => it.kind === 'user' && isOwnSend(it));

  // THE ANSWER STARTS: a light tick (owner 2026-12-12: "bana cevap vermeye başladığında bir haptic
  // feedback yok"). Once per answer, when its first words land after his own send in this pane.
  // Android buzzes; iOS 26.5+ lets no page buzz without a tap, so there it stays silent (haptics.ts).
  const answerTickRef = useRef<string | null | undefined>(undefined);
  // Keyed on HIS send: the first answer row after it ticks, a second text row of the same turn does not.
  const ownAt = lastOwnItem ? conv.items.lastIndexOf(lastOwnItem) : -1;
  const answerAfterSend = ownAt >= 0 && conv.items.slice(ownAt + 1).some((it) => it.kind === 'text') ? lastOwnItem!.id : null;
  useEffect(() => {
    const was = answerTickRef.current;
    answerTickRef.current = answerAfterSend;
    // The mount (a chat opened mid-answer, a resumed history) is no start.
    if (was === undefined || !answerAfterSend || answerAfterSend === was) return;
    if (Date.now() - (lastOwnItem?.ts ?? 0) > ANSWER_TICK_WINDOW_MS) return;
    haptic('light');
  }, [answerAfterSend, lastOwnItem?.ts]);

  // Sending is unambiguous intent to watch the answer, so it re-arms sticking: a reply that
  // streams in off-screen because you had scrolled up is a bug, not a feature. Keyed on the
  // newest user message instead of plumbed through the composer, so EVERY send path counts —
  // composer submit, retry, a dropped file's re-issue, a delegated prompt.
  const lastUserItemId = lastOwnItem?.id;
  /** The newest own message at mount: the re-arm runs on mount too, and that is no send (r1 C5). */
  const sentIdRef = useRef(lastUserItemId);
  /** Pending voice bubbles the view landed on, and their items (`VoiceLandings`, the voice effect below). */
  const voiceLandingsRef = useRef(newVoiceLandings());
  useLayoutEffect(() => {
    if (!lastUserItemId) return;
    // A resumed history arriving changes the id too, but it is no send: in an ordinary chat a
    // send is a message stamped just now (the Super's replay rules live in its own effect).
    const sent = sentIdRef.current !== lastUserItemId
      && (superView || Date.now() - (lastOwnItem?.ts ?? 0) < FRESH_SEND_MS);
    sentIdRef.current = lastUserItemId;
    // A voice message whose words just arrived: the view went to it when it was sent. Only an
    // item that carries a voice take can be one; a bubble that left by itself changes nothing here.
    const voiceArrived = sent && voiceItemLanded(voiceLandingsRef.current, !!lastOwnItem?.voiceTake, performance.now());
    if (sent && voiceArrived) {
      if (stickRef.current) takeAnchor(lastUserItemId);
      return;
    }
    // It stood here as his bubble since his press, and he scrolled away after it: he stays.
    if (sent && lastOwnItem?.waited && !stickRef.current) return;
    // The Super chat moves for his send only (rule 1): the mount is no send, and an echo of a
    // message typed elsewhere never counts as one (lastOwnItem skips it).
    // An ordinary chat opening lands at its end (the follow, uncapped: nothing new is taken yet).
    if (!sent) {
      if (!superView) { setStick(true); scrollToBottom(); }
      return;
    }
    jumpHeldRef.current = false;
    stopGlideRef.current();
    // Every chat, as Claude Desktop does (owner 2026-11-15): his send goes to the end and the
    // follow stops with the new answer's start in view; the rest waits behind ↓.
    placeAtBottom(lastUserItemId);
    riseFromComposer(scrollRef.current, lastUserItemId);
  }, [lastUserItemId, superView, setStick, scrollToBottom, placeAtBottom, takeAnchor]);

  // HIS VOICE MESSAGE IS A SEND TOO (owner 2026-12-13: "ses kaydı attığım zaman normal mesaj
  // atmışım gibi benim mesajıma kaydırmıyor"). It goes out before its words (a bubble at the end of
  // the list with no item yet), so the re-arm above never saw it: the view now lands on that
  // bubble the moment it is drawn. When its words arrive it becomes an ordinary item, and that
  // arrival is the same message, not a second send: it moves nothing (`voiceLandingsRef`).
  const pendingVoiceCount = usePendingVoice(readOnly ? null : session).items.length;
  const pendingVoiceWasRef = useRef(pendingVoiceCount);
  useLayoutEffect(() => {
    const was = pendingVoiceWasRef.current;
    pendingVoiceWasRef.current = pendingVoiceCount;
    if (pendingVoiceCount === was) return;
    if (!voiceBubblesChanged(voiceLandingsRef.current, pendingVoiceCount - was, performance.now())) return;
    const rows = contentRef.current?.querySelectorAll<HTMLElement>(':scope > [data-testid="pending-voice"]');
    jumpHeldRef.current = false;
    stopGlideRef.current();
    placeAtBottom(null, rows?.length ? rows[rows.length - 1] : null);
  }, [pendingVoiceCount, placeAtBottom]);

  // The filter's motion (owner 2026-11-17, "küt diye değil"): the shown entries fade up into place
  // (ChatPane.css). Placements measure rows by their rects: this commit's layout effects run while
  // they are only hidden ('pre', opacity), and every later read subtracts the motion's shift
  // (`settleShiftOf`), which is what keeps the hold right. The name alternates so a quick second toggle
  // restarts it; it goes once the motion has ended, so a message arriving later does not animate.
  const threadAnimTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const threadAnimName = useRef<'a' | 'b'>('b');
  const threadAnimFrame = useRef(0);
  useLayoutEffect(() => {
    if (!threadAnimRef.current) return;
    threadAnimRef.current = false;
    const inner = contentRef.current;
    if (!inner) return;
    if (threadAnimTimer.current) clearTimeout(threadAnimTimer.current);
    cancelAnimationFrame(threadAnimFrame.current);
    inner.dataset.threadAnim = 'pre';
    const name = threadAnimName.current = threadAnimName.current === 'a' ? 'b' : 'a';
    threadAnimFrame.current = requestAnimationFrame(() => { inner.dataset.threadAnim = name; });
    threadAnimTimer.current = setTimeout(() => {
      threadAnimTimer.current = null;
      cancelAnimationFrame(threadAnimFrame.current);
      delete inner.dataset.threadAnim;
    }, 450);
  });
  useEffect(() => () => {
    if (threadAnimTimer.current) clearTimeout(threadAnimTimer.current);
    cancelAnimationFrame(threadAnimFrame.current);
  }, []);

  // Stream-interrupted retry (state 12): resend the last user message. There is no
  // reconnect-and-resume machinery in this engine (see the plan's resolved risk) — for a
  // genuine process exit the Session-ended banner's Resume is the real recovery path;
  // this covers a `lastError` that leaves the session itself still open (a failed rewind/
  // model-switch, or a relay error the process survived).
  const retryLastMessage = () => {
    if (lastUserItem) session.send(lastUserItem.text);
  };

  const inAppFrame = useEmbed();
  return (
    <AppChatContext.Provider value={!!session.appChat || !!inAppFrame}>
    <div className="chat-pane" ref={paneRef} data-status={session.status}>
      {!bare && (
        <ChatLiveRail
          session={session}
          taskSlug={taskSlug}
          quest={quest}
          lineage={lineage}
          team={{ parties: drawnParties, runsOf: liveRunsOf, onDrillIn: handleDrillIn, inView: teamInView }}
        />
      )}
      <BrowserHostProvider value={browserHost}>
      <SelectionScope handler={selectionHandler}>
      {thread && threadFilter && threadSid && (
        <SuperThreadChip sessionId={threadSid} label={threadFilter.key.label} count={thread.count} onClear={() => clearThreadFilter(threadSid, 'user')} onLabel={() => requestRowDetail(projectBus, threadFilter.rowKey)} />
      )}
      <div
        className={superView ? 'chat-transcript chat-transcript--super' : 'chat-transcript'}
        // A touch screen: a tap outside the text field puts the keyboard away, on a button or a
        // link too (owner, 2026-12-05). Capture, so an action that focuses the composer still wins;
        // a scroll fires no click, and the draft stays where it is.
        onClickCapture={(e) => { if (!window.matchMedia('(hover: hover)').matches) blurTextField(e.target as Element); }}
      >
        <MirrorStartLine connecting={session.superMirror && (session.status === 'connecting' || !!session.linkLost)} claudeId={session.claudeId}
          fallback={<ReconnectingChipWhenDue lost={!!session.linkLost} claudeId={session.claudeId} onMacAnswers={session.retryIfWaiting} />} />
        {!session.superMirror && <ReconnectingChipWhenDue lost={!!session.linkLost} claudeId={session.claudeId} onMacAnswers={session.retryIfWaiting} />}
                <div
          className="chat-scroll"
          ref={scrollRef}
          onClickCapture={onOpenPress}
          onScroll={(e) => {
            const el = e.currentTarget;
            // A scroll with the box as last measured is a real move of the view: its bottom edge
            // is noted. One that comes with a box change (the browser's clamp) is the observer's.
            if (el.clientHeight === viewEdgeOf(el)?.h) noteViewEdge(el);
            dayChipOnScroll(el, draggingRef.current || performance.now() - inputAt() < 1500);
            const metrics = {
              scrollTop: el.scrollTop,
              scrollHeight: el.scrollHeight,
              clientHeight: el.clientHeight,
              prevScrollTop: prevTopRef.current,
              userDriven: userDriving(),
            };
            // The reader's own input, fresh: what tells his arrival at the end from a clamp or the
            // pane's own write (plan r1 C3/E4).
            const readerMoving = metrics.userDriven || performance.now() - inputAt() < SCROLL_SETTLE_MS;
            if (!jumpHeldRef.current) {
              const stick = !rowsCutRef.current && nextStickToBottom(stickRef.current, metrics);
              // The Super chat follows again only when HE brings the view to the bottom: the
              // follow's own stop near the end, a clamp or a hold never re-arms it (rule C).
              setStick(stick && !stickRef.current && !readerMoving ? false : stick, true);
            }
            // In the Super chat the composer folds on his own scroll only, never on the follow's
            // hold (a report landing must not fold it under him on a phone, r1 E7).
            const stuckNow = stickRef.current;
            const bottomNow = !rowsCutRef.current && isAtBottom(metrics);
            atBottomRef.current = bottomNow;
            scrollMirror(() => {
              setComposerFolded((prev) => (!readerMoving && !stuckNow ? prev : nextComposerFolded(prev, stuckNow, metrics)));
              setAtBottom(stuckNow || bottomNow);
            });
            restoreTopRef.current = nextRestoreTop(restoreTopRef.current, metrics);
            prevTopRef.current = el.scrollTop;
            extendRows(true, readerMoving);
            syncRail();
            // The hold moves with the reader: wherever they have just come to rest is the new
            // "don't move me from here". A pinned view needs no hold — the bottom is its own
            // anchor, and `scrollToBottom` is what keeps it.
            //
            // SETTLE BEFORE RE-HOLDING, and that order is the entire correctness of this pair.
            // A scroll event is not proof that the reader moved: this pane's `scrollTop` is
            // written by the hold's own correction, by the re-home restore, and by the browser's
            // clamp when a block shrinks. Worse, scroll events are delivered BEFORE
            // ResizeObserver callbacks in the same frame — so a re-hold here always beats the
            // observer to any height change that has landed since the last correction, and
            // re-holding first would BAKE THAT CHANGE IN as though the reader had asked for it.
            // Measured, before this line was split in two: a reveal was corrected exactly, then
            // the post-paint decoration pass grew the entries above the fold by 478px, the
            // correction's own scroll event re-held at the new layout, and the observer that
            // followed found nothing left to fix — 478px of drift with a hold in place the
            // whole time. Settling first makes the re-hold a no-op in that case, which is
            // what it should have been.
            //
            // Cheap enough to do per event: both calls read rects on a scroller nothing has
            // mutated, so they cost no layout, and the settle writes nothing unless something
            // really moved.
            if (stickRef.current) heldAnchorRef.current = null;
            else if (!glideRef.current && !holdReleasedRef.current) { holdAnchorSteady(); captureAnchor(); }
            // Reading upwards past the window's ceiling extends it, so scrolling back
            // through a long conversation feels continuous rather than like hitting a wall.
            //
            // `userDriving()` is not optional here. This pane's `scrollTop` is written by
            // things that are not the user constantly — the re-home restore, a clamp when a
            // block shrinks, the pin's own re-assert — and several of those land at or near
            // 0. Without the gate, one of them would trip a reveal, whose prepend would
            // land near 0 again, and the whole conversation would unspool in a few frames:
            // exactly the unbounded mount this window exists to prevent.
            // …and NOT while the scrollbar thumb is held, which is the one gesture where the
            // correction cannot survive. Everything above assumes that writing `scrollTop` is
            // how the reader gets put back. During a drag it isn't: the browser keeps deriving
            // `scrollTop` from the THUMB, so it overwrites the hold's correction on the next
            // drag update and the view returns to where the thumb says — the top.
            //
            // Traced against the real dashboard on a 500-item transcript, thumb hauled slowly
            // upward. Each line is one frame; the arrow is the pane's own write:
            //
            //     rows=202 top=0     h=22569
            //     rows=242 top=6873  h=29720   reveal + correction (write 0->6873) — exact
            //     rows=242 top=6873  h=29720
            //     rows=242 top=0     h=29560   the DRAG puts it back. No JS write at all.
            //
            // and then the next event sees "near the ceiling, user driving" and reveals again:
            // 42 rows became 282 in one gesture, throwing the reader to the top each time.
            // That is the owner's report — the transcript teleporting while it loads history —
            // and it is why `userDriving()` alone was the wrong gate here. A drag is the most
            // unambiguous user gesture there is (which is exactly why it counts for unpinning)
            // and simultaneously the one state where our offset is not ours to set.
            //
            // So the reveal waits for the release, where `handlePointerDown` makes it. And
            // the wheel, keyboard and touch paths wait for QUIET, for the same reason with a
            // different animator: WKWebView trackpad momentum re-derives the offset from its
            // own decay curve exactly as the drag re-derives it from the thumb, so a reveal
            // paid for mid-momentum is a reveal undone — and re-tripped — per compositor
            // frame. A scroll event is never itself settled (it is the motion), so this
            // handler only ever ARMS the quiet timer; the reveal runs from `armSettledReveal`
            // once nothing has moved for SCROLL_SETTLE_MS. At rest the corrections were
            // measured landing exactly.
            //
            // The rule itself lives in `shouldAutoReveal` — this pane cannot be unit-tested
            // without a WebSocket, a document and a vault, and the drag + settle clauses are
            // the two things here that must never regress. `settled: true` below is not a
            // claim about NOW: it asks "would this event deserve a reveal once quiet?", and
            // arming re-checks the live conditions when the quiet actually arrives.
            if (shouldAutoReveal({
              hiddenCount, scrollTop: el.scrollTop,
              userDriven: metrics.userDriven, dragging: draggingRef.current,
              settled: true, feedHasMore: feedHasMore || historyHasMore, clientHeight: el.clientHeight,
            })) {
              armSettledReveal();
            }
          }}
          onWheel={(e) => {
            const intent = wheelIntent(e.deltaY);
            markActivity();
            markIntent(intent);
            // The scroll handler can only arm a reveal if a scroll EVENT fires, and a window
            // folded into one collapsed run card can be shorter than the scroller — nothing
            // to scroll, no event, ever. Reading upward is the ask either way.
            armRevealFromInput(intent);
          }}
          onTouchStart={(e) => { fingersDown(e); touchYRef.current = e.touches[0]?.clientY ?? 0; }}
          // The finger leaves: the quiet window starts here (momentum carries on from his release).
          onTouchEnd={fingersUp}
          onTouchCancel={fingersUp}
          onTouchMove={(e) => {
            fingersRef.current.at = performance.now();
            fingersRef.current.moved = true;
            markActivity();
            const y = e.touches[0]?.clientY ?? touchYRef.current;
            // Pulling the messages DOWN puts the phone's keyboard away: `useChatScroller` (C7).
            const intent = touchIntent(y - touchYRef.current);
            markIntent(intent);
            touchYRef.current = y;
            armRevealFromInput(intent);
          }}
          onPointerDown={handlePointerDown}
          onKeyDown={(e) => {
            const intent = keyIntent(e.key);
            if (intent) markActivity();
            markIntent(intent);
            armRevealFromInput(intent);
            // The scroller's end is not the chat's end while rows are left out: End goes to the latter.
            if (rowsCutRef.current && (e.key === 'End' || (e.key === 'ArrowDown' && e.metaKey))
              && !(e.target as Element).closest('input, textarea, select, [contenteditable="true"]')) {
              e.preventDefault();
              jumpHeldRef.current = false;
              stopGlideRef.current();
              placeAtBottom(null);
            }
          }}
          onClick={(e) => {
            // Click-to-focus, mirroring how clicking anywhere in an xterm focuses its input:
            // without this a click on the transcript parks focus on <body>, killing the
            // surface-level ⌘D/⌘T/⌘W chords (they listen inside the overlay host). Text
            // selection and real controls keep working — only a plain click refocuses.
            //
            // A RUN CARD'S TERMINAL IS EXEMPT, and it is the one exemption that is not a
            // form control. xterm takes focus from a mousedown inside its screen, which is a
            // `div` — so this handler fired straight afterwards and handed the caret back to
            // the composer, and every keystroke meant for the process went into the message
            // box instead. Measured, not theorised: `npm run verify:chat-secret-run` typed
            // into a live `read` and watched the text land in the composer.
            if (!window.getSelection()?.isCollapsed) return;
            // An OPEN QUESTION CARD is exempt too (soru-karti C3): a click on its text focuses the
            // card so its number keys pick; handing the caret to the composer would type them there.
            if ((e.target as Element).closest(CLICK_KEEPS_FOCUS)) return;
            // Not on a touch screen: there the focus is the on-screen keyboard.
            refocusComposer();
          }}
        >
          {/* One wrapper the ResizeObserver can watch: the scroller's own box never changes
              when its content grows, so content height needs an element of its own. */}
          <div className={superView ? 'chat-scroll-inner chat-scroll-inner--reply' : 'chat-scroll-inner'} ref={contentRef}>
            {/* The reply groups' lines (owner 2026-10-23, pick 1A): one per group, drawn over the
                rows from the strip to the group's last row. Out of flow, and skipped by the
                hold; rows stay direct children with only a `data-reply-grp` on them. */}
            {superView && <div className="chat-reply-lines" ref={replyLinesRef} aria-hidden />}
            {/* First thing in the scroller, above even the window's ceiling button: it frames
                every item below it, including the replayed history, and a reader who meets
                the automation's brief before meeting this card has already misread it as
                their own message. Inside the scroller (not pinned) because it is read once,
                on arrival — pinning it would spend permanent transcript height on it. */}
            {automation && (
              <AutomationRunHeader
                run={automation}
                permissionMode={permissionMode}
                onOpenFile={handleOpenFile}
              />
            )}
            {/* A new chat whose first message waits for the socket (the Chat page's landing hands
                it over as a held row, hidden until it goes): "Starting", never "say something". */}
            {/* The plain Chat starts with the same quiet line its turn then runs in (2026-11-28),
                so the first frame of a turn is never a different shape. */}
            {isEmpty && !bare && (conv.queued.some((q) => q.resubmit)
              ? (superView
                ? <WorkingIndicator label={`Starting ${toolName}…`} />
                : <SuperLiveLine label={t('super.steps.starting').replace('{tool}', toolName)} />)
              : <EmptyState hero={emptyHero} onChip={readOnly ? undefined : (text) => { session.send(text); }} />)}
            {/* An agenda row with nothing linked to it (D5): said, with the way back. */}
            {thread?.empty && threadSid && <SuperThreadEmpty onBack={() => clearThreadFilter(threadSid, 'user')} />}
            {/* The window's ceiling, made visible and operable. Scrolling to the top does
                this for you (see the scroll handler); the button is what makes the omission
                honest for a reader who hasn't scrolled yet. */}
            {hiddenCount > 0 && (
              <button type="button" className="chat-window-more" onClick={revealEarlier}>
                ↑ Show earlier messages ({hiddenCount})
              </button>
            )}
            {hiddenCount === 0 && historyHasMore && (
              <button type="button" className="chat-window-more" onClick={revealEarlier} disabled={!!conv.historyOlderLoading} data-history-older>
                {conv.historyOlderLoading ? 'Loading earlier messages…' : '↑ Show earlier messages'}
              </button>
            )}
            {feed && hiddenCount === 0 && feedHasMore && !historyHasMore && (
              <button type="button" className="chat-window-more" onClick={revealEarlier} disabled={feed.olderLoading} data-feed-older>
                {feed.olderLoading ? feed.labels.loadingOlder : '↑ Show earlier messages'}
              </button>
            )}
            {feed && feedNodes}
            {/* The past is on its way (a busy Mac can take many seconds): said, never an empty chat
                that looks like a new one; if it does not come, that is said with a Retry. */}
            {historyAwaited && (conv.historyFailed
              ? (
                <div className="chat-feed-note" role="alert" data-history-failed>
                  {t('aiteam.history.failedRead')}{' '}
                  <button type="button" className="chat-feed-link" onClick={() => session.retryHistory?.()} data-history-retry>{t('aiteam.history.retry')}</button>
                </div>
              )
              : <div className="chat-feed-note chat-history-loading" role="status" data-history-loading>{t('aiteam.history.loading')}</div>)}
            {headCards}
            {transcriptNodes}
            {/* His messages sent while the wire comes back: his bubbles from the tap (sohbet-anlik-acilis). */}
            {!readOnly && <OutboxBubbles session={session} />}
            {/* His voice messages sent before their words (owner 2026-12-07): at the end, as his own. */}
            {!readOnly && <PendingVoiceBubbles session={session} />}
            {/* Where the conversation's items end: the Super follow anchors above it only. */}
            {superView && <div data-items-end hidden />}
            {endSlot?.({ openFile: handleOpenFile })}
            {trailingParties}
            {conv.pending
              .filter((p): p is PendingPermission => p.kind === 'permission')
              .map((p) => <PermissionCard key={p.requestId} item={p} session={session} permissionMode={permissionMode} />)}
            {/* A refused call is no pending request of the CLI (the turn went on without it), so its
                card comes from the record's item, published for this session by the surface. */}
            {!readOnly && <SessionRefusalCards sessionId={session.claudeId ?? null} who={refusalWho} />}
            {conv.pending
              .filter((p): p is PendingQuestion => p.kind === 'question')
              .map((p) => (
                <SurveyCard
                  key={p.requestId}
                  item={p}
                  session={session}
                  draftKey={surveyDraftKey(session.claudeId, p.requestId)}
                  connected={session.status === 'open'}
                />
              ))}
            {conv.pending
              .filter((p): p is PendingPlan => p.kind === 'plan')
              .map((p) => <PlanCard key={p.requestId} item={p} session={session} />)}
            {superView && <SuperQuestionTail session={session} anchored={anchoredQuestions} placedCards={placedCards} {...(thread ? { show: threadShows } : {})} />}
            {askRouting?.phase === 'preparing' && <PreparingQuestionCard item={askRouting.item} />}
            {askRouting?.phase === 'degraded' && (
              <DegradedQuestionCard item={askRouting.item} onContinueInTerminal={onContinueInTerminal} />
            )}
            {/* D2's ask-and-exit HITL question, if this run stopped on one — scoped to
                THIS automation only (see AutomationQuestionSlot). Alongside the CLI's own
                pending cards above rather than inside AutomationRunHeader: both are "what
                is this conversation waiting on right now", and a question the run itself
                raised belongs in the same spot as one the CLI's own turn raised. */}
            {automation && <AutomationQuestionSlot automation={automation} onPendingChange={setHitlPending} />}
            {/* No view pops a Working pill any more (Super 2026-11-07, plain Chat 2026-11-28): the
                live steps line carries the clock, and with no steps line at the tail the same
                quiet line stands in, one shape, so the first step only changes its words. The
                plain Chat holds that slot for the whole turn (workingPillShown): popping it in
                every gap between steps made the pinned transcript jump a row each time. */}
            {liveLineShown && (
              <SuperLiveLine
                label={compacting ? t('phone.now.compacting') : session.opened ? undefined : t('super.steps.starting').replace('{tool}', toolName)}
                startedAt={conv.turnStartedAt}
              />
            )}
            {/* The phone: what still runs after the turn is a row here, never a box over the composer
                (owner 2026-12-24). While the turn runs its own live line is the one that speaks. */}
            {glass && !liveLineShown && !stepsLineLive && !session.busy && (
              <PhoneBackgroundLine runs={conv.subAgents} teammates={runningTeammates} onOpenShell={handleOpenShell} onOpenMate={handleDrillIn} />
            )}
          </div>
        </div>
        {/* Pinned OVER the transcript's top edge (never inside the scroller — see the
            "jump to latest" note above, which holds for the same reasons). It renders
            nothing at all unless a run is still going. */}
        {railPinned && !teamBoardShows && (
          <SubAgentRail
            runs={railParty ? liveRunsOf(railParty) : []}
            party={railParty}
            peers={peers}
            onJump={jumpToSubAgent}
            onWheel={forwardWheelToTranscript}
          />
        )}
        {glass && phoneInfo && (
          <PhoneChatInfo
            title={phoneInfo.title}
            avatar={<PhoneAvatar kind={phoneInfo.avatar} initial={phoneInfo.initial} src={phoneInfo.picture} keep={phoneInfo.keep} size={56} />}
            modelLabel={bare ? undefined : (modelLabelFor(modelConfig, model) || toolName)}
            onModel={bare ? undefined : () => openComposerModel(session.claudeId)}
            branch={bare ? null : <CheckoutChips shelf={shelf} onOpenUrl={openExternalUrl} />}
            items={conv.items}
            onClose={() => setPhoneInfo(null)}
            onShow={showItemInThread}
            onLink={(url) => { void openExternalUrl(url); }}
          />
        )}
        {findSignal > 0 && (
          <ChatFindBar
            focusSignal={findSignal}
            contentRef={contentRef}
            scrollRef={scrollRef}
            hiddenCount={hiddenCount}
            onRevealEarlier={revealEarlier}
            onJump={onFindJump}
            onClose={closeFind}
          />
        )}
        <JumpToLatest
          shown={!atBottom}
          below={superView ? superUnread.below : 0}
          testId={superView ? 'super-new' : 'chat-jump'}
          onClick={goToLatest}
          onGone={refocusComposer}
        />
        {/* The open question whose card is out of view: a floating pill over the transcript's
            bottom, above the jump button, its press goes to the card (SuperQuestionLine.tsx).
            Inside the transcript so it moves with the jump button and never pushes the composer
            or its queued tray. It never scrolls by itself. */}
        {superView && <SuperQuestionLine sessionId={session.claudeId} scrollRef={scrollRef} {...(threadHidesCard ? { hidden: threadHidesCard } : {})} />}
      </div>
      </SelectionScope>
      </BrowserHostProvider>
      {/* Docked above the composer, OUTSIDE the scroller: a background shell outlives the
          turn that started it, so its row must not scroll away while the process runs. Shown
          even when the session has ended — a shell dies with the CLI process, and its last
          output is still what the user wants to read. */}
      {!glass && (
        <BackgroundShellsTray
          runs={conv.subAgents}
          onOpen={handleOpenShell}
          onStop={handleStopShell}
          teammates={runningTeammates}
        />
      )}
      {/* Live peer sessions, docked with the rows above for the same reason: a session in
          another project can be sitting blocked on a permission prompt, and a blocking row
          that scrolls out of view is a session that hangs for reasons the user cannot see.
          Each holder renders one clickable line here and owns its own side panel. */}
      {peerSessions.map((p) => (
        <PeerSessionHolder
          key={p.key}
          peer={p.peer}
          prompt={p.prompt}
          // The peer's panel mounts the REAL Composer, so it needs the same model/effort
          // wiring this pane's own composer has. Passed as one object rather than six props
          // because it is one thing: the chrome a chat needs to be a chat.
          chrome={{ modelConfig, model, effort, onModelChange, onEffortChange, onSignIn: fireSignIn }}
          onClose={() => setPeerSessions((list) => list.filter((x) => x.key !== p.key))}
        />
      ))}
      {/* Nearest the composer, and OUTSIDE the needsSignIn/ended branch below on purpose: these
          rows are the only copy of text the user has already committed to sending, so they must
          survive the composer being replaced by a banner (see QueuedMessages.tsx). */}
      {aboveComposer}
      <QueuedMessages session={session} />
      {/* The pinned shelf, docked to the composer's TOP EDGE — and, like the two rows above
          it, OUTSIDE `.chat-transcript`. That placement is the whole mechanism behind its
          defining property: it is not a child of the scroller, so scrolling to the top of a
          long conversation and back cannot move it, hide it, or resize it. It renders nothing
          at all when it holds nothing (no zero-height strip), and one bare tag line at rest.
          `shelved` is the same question as the shell's own `has-rows`, which is why it comes
          off the shelf handle rather than being computed twice. */}
      {/* The checkout chip moves into the composer's bottom row whenever the composer is the
          one drawn below (owner 2026-11-07); a banner in its place leaves the chip here. */}
      {!bare && <PinShelf shelf={shelf} onOpenUrl={openExternalUrl} checkoutInComposer={composerDrawn} />}
      {/* An outdated or failed-to-update Claude Code CLI: one line above the composer, never in
          place of it (older CLIs run older models, which is worth knowing, not worth blocking). */}
      {!bare && <ClaudeUpdateChatNotice />}
      {needsSignIn ? (
        <SignInBanner
          canSignInInApp={canSignInInApp}
          command={signInCommand}
          accountId={runningAccountId}
          onSignIn={onSignIn}
          onRetry={onResume}
        />
      ) : session.handedOver ? (
        <HandedOverBanner />
      ) : ended ? (
        <SessionEndedBanner onResume={onResume} />
      ) : hitlPending ? (
        // AFTER `ended` on purpose: an ended session has nothing live to type into, so
        // there is no bypass to close and "Resume" is still the right offer. This branch
        // only fires while the resumed run is actually live.
        <AutomationQuestionComposerLock />
      ) : readOnly === 'silent' ? null : readOnly ? (
        <SuperReadOnlyLine finished={readOnly === 'finished'} />
      ) : (
        <>
        <Composer
          session={session}
          idle={idleBypass !== undefined}
          folded={isPhone && composerFolded}
          onFieldTap={isPhone ? goToLatest : undefined}
          onQueued={onQueued}
          model={model}
          effort={effort}
          modelConfig={modelConfig}
          onModelChange={onModelChange}
          onEffortChange={onEffortChange}
          activeAccountId={runningAccountId}
          // An agent's chat follows the default account: no row there could switch it.
          onAccountChange={agentBound ? undefined : onAccountChange}
          contextHandoff={shownContextHandoff(conv.contextHandoff, machineEco)}
          onContextHandoffChange={session.setContextHandoff}
          busy={session.busy}
          connected={session.status === 'open'}
          linkLost={!!session.linkLost}
          quote={replyQuote}
          onClearQuote={() => setQuote(convId, null)}
          // THIS SESSION's permission mode, not the project's remembered default (the
          // `permissionMode` prop). `inBypass` is what the CLI itself reported — the init
          // frame, or a successful mid-session `set_permission_mode` — and the two genuinely
          // diverge: a Plan→Develop hand-off is forced to `auto` inside a project whose
          // remembered default is `bypass`, so passing the prop straight through would print
          // "bypass" over a process running `--permission-mode auto`. A security indicator
          // that can disagree with the running process is worse than no indicator, so the
          // trigger's bolt and the mode menu's Bypass switch both read the session's own truth.
          // `onPermissionModeChange` acts on THIS session (AgentSurface's
          // `changeChatPermissionMode`) and also remembers the choice as the project default
          // for new chats. The remembered value goes down beside the session's, so the
          // switch's note can say whether the click changes that default too.
          permissionMode={inBypass ? 'bypass' : 'auto'}
          projectPermissionMode={permissionMode}
          onPermissionModeChange={bare || agentBound ? undefined : onPermissionModeChange}
          mode={mode}
          // The Super Agent's own chat has no mode menu: only the owner's
          // Take it back leaves the mode (plan-r7 D4b). It is always Claude in the cape: the
          // model picker stays, with the other tools locked (ChatPaneHost's `toolPick`).
          onModeChange={bare || agentBound || mode === 'super' ? undefined : onModeChange}
          agent={session.agent}
          toolPick={bare ? undefined : toolPick}
          showModel={!bare}
          idlePlaceholder={idlePlaceholder}
          busyPlaceholder={turnNote ?? undefined}
          sendVia={sendVia}
          // One object, not two cards: whenever the shelf grows a bordered shell above the
          // composer, the composer squares the corners it would otherwise round against it.
          shelved={shelf.hasRows}
          checkoutChip={bare ? undefined : <CheckoutChips shelf={shelf} onOpenUrl={openExternalUrl} />}
          // The Super view: a ↩ drops a reference chip into the text (several per message); a
          // reply chip's "Go to message" lands on the message it names.
          superView={superView}
          onRefJump={superView ? (ref, from) => replyJumpRef.current.jumpToReplied(ref, from, '') : undefined}
          onSignIn={fireSignIn}
          // `/mcp` opens the MCP popover above the composer instead of being sent: this
          // chat's own live servers, Connect / Restart through its own process.
          mcpPicker
          // `@acme-payments …` opens a live session in that project instead of sending here — see
          // the peerSessions note above and PeerSessionCard.
          onPeerMessage={(peer, body) => {
            peerKeyRef.current += 1;
            setPeerSessions((list) => [...list, { key: peerKeyRef.current, peer, prompt: body }]);
          }}
        />
        </>
      )}
      {slideOver?.mode === 'file' && (
        <SlideOver
          mode="file"
          path={slideOver.path}
          reference={classifyReference(slideOver.path)}
          onClose={() => setSlideOver(null)}
          onNavApp={handleNavApp}
          // A row of a folder's listing goes back through the pane's own routing, so a
          // subfolder re-opens this panel and a picture still lands in the lightbox.
          onOpenPath={handleOpenFile}
        />
      )}
      {slideOver?.mode === 'subagent' && (
        <SlideOver
          mode="subagent"
          // Re-read from the LIVE model (same rule as shell mode below) so the drill-in's
          // status chip, its refetch-on-finish and its follow-the-stream behavior track the
          // run instead of freezing at the click-time snapshot.
          run={agentRuns.find((r) => r.taskId === slideOver.run.taskId) ?? slideOver.run}
          conversationId={session.claudeId}
          peers={peers}
          onShowOutput={handleOpenShell}
          onClose={() => setSlideOver(null)}
          onNavApp={handleNavApp}
        />
      )}
      {slideOver?.mode === 'shell' && (
        <SlideOver
          mode="shell"
          // Re-read from the LIVE model rather than the captured click-time snapshot, so the
          // panel's status/summary (and therefore its polling and its Stop button) follow the
          // run as it finishes instead of freezing at whatever it was when opened.
          run={conv.subAgents.find((r) => r.taskId === slideOver.run.taskId) ?? slideOver.run}
          conversationId={session.claudeId}
          onStop={handleStopShell}
          onClose={() => setSlideOver(null)}
          onNavApp={handleNavApp}
        />
      )}
      {lightbox && (
        <Lightbox
          src={lightbox.src}
          caption={lightbox.caption}
          // Only a picture opened from a REFERENCE carries a path, and only that one can be
          // handed to the OS. An inline `<img>` the transcript built from a URL has no file
          // behind it, and a Finder button for it would open nothing.
          path={lightbox.path}
          onClose={() => setLightbox(null)}
        />
      )}
      {pdf && <PdfViewer path={pdf.path} label={pdf.label} onClose={() => setPdf(null)} />}
      {phoneSuper && phonePage && (
        <PhoneSuperSheet
          tab={phonePage}
          onTab={setPhonePage}
          digest={phoneDigest}
          stage={phoneStage.view}
          stageLoading={phoneStage.loading}
          jobs={phoneJobs}
          syncRows={phoneSyncRows}
          onJob={openPhoneJob}
          vault={vault}
          onClose={() => { setPhonePage(null); setPhoneFocus(null); }}
          focusSection={phoneFocus}
          onPadStatus={(id, status) => postPhonePadStatus(api, id, status, phoneSuperId)}
          onLater={phoneSuperId === 'main' ? (key, until) => postPhoneLater(api, key, until) : undefined}
          onWriteAbout={phoneWriteAbout}
          onThread={phoneThread}
          scorecard={phoneSuperId === 'main'}
          threadRowKey={threadFilter?.rowKey ?? null}
        />
      )}
      {boardFull && <BoardFullscreen path={boardFull} onClose={() => setBoardFull(null)} />}
    </div>
    </AppChatContext.Provider>
  );
}
