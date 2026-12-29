import {
  cloneElement, useEffect, useMemo, useRef, useState, useReducer, useCallback, useLayoutEffect,
  type CSSProperties, type ReactElement, type ReactNode,
} from 'react';
import { shownQuestion } from '../../lib/questionText';
import { createPortal, flushSync } from 'react-dom';
import { BrandMark } from '../brand/BrandMark';
import { ESC_OWNERS, takeOwnsEsc } from './escOwners';
import type { EmptyHero } from './chat/Banners';
import './AgentTerminal.css';
// The phone layer (`.agent-surface[data-mobile]`): the chat on a phone, in the new shell's frame.
import './MobileChat.css';
import { agentFileUrl, api, RequestError, THUMB_LARGE } from '../../api/client';
import { useVault, useApi, useInstanceEvent, emitInstance } from '../../context/VaultContext';
import { uploadAgentFile } from '../../lib/agentDrop';
import { carryPendingVoice } from '../../lib/voice/pendingVoice';
import {
  createSession, currentZoom,
  type Capabilities, type Session, type SessionKind,
} from './agentSession';
import { FOCUS_FRAME_THROTTLE_MS, bindCrewTicket, carryChatModelPick, createChatSession, noteChatModelPick, restartWaits, type ChatSession, type ParkVerdict, type SuperSignal } from './chatSession';
import { publishSuperEventContext, publishSuperQuestions, publishSuperStage, slotCardItems, slotCardKey } from './super/superJobsStore';
import { bringPatch, reopenBody, type KnownCard } from '../../lib/turnCards';
import { usePhoneSuperQuestions } from './super/usePhoneSuperQuestions';
import { openMemberMirrors, openOwnerQuestions, sendToSuper, trimOwnerAnswers } from './super/superQuestions';
import { ChatPaneHost, type ChatSurfaceActions } from './ChatPaneHost';
import { ChildTranscript } from './super/ChildTranscript';
import { HeldSuperChat, putCaret, noteLeaving } from './super/HeldSuperChat';
import { createTranscriptSession, handOverWaiting, keepWaitingAsDraft, type TranscriptSession } from './transcriptSession';
import { ParkedChat } from './ParkedChat';
import { ChatLanding, type ChatLandingPick } from './ChatLanding';
import { TeamJobConversation } from './super/TeamJobConversation';
import type { TeamCard } from './super/TeamTile';
import {
  initAgentSettingsFromServer, readAgentSettings, patchAgentSettings, matchesAccel,
  doubleTapToken, createDoubleTapMatcher,
  onAgentSettings, type AgentSettings, agentSurfaceSettings,
  readChatPermissionMode, writeChatPermissionMode,
  CHAT_PERMISSION_MODE_EVENT, type ChatPermissionMode, OPEN_AGENT_SURFACE_EVENT, AGENT_SURFACE_EXPANDED_EVENT,
  savesDefault, DEFAULT_AGENT_SETTINGS,
} from '../../lib/agentSettings';
import { deriveSessionStatus, rollupProject, type ProjectRollup, type SessionRow, type SessionStatusInfo } from './agentStatus';
import { PaneFragment, type PaneActions } from './PaneFragment';
import { usePaneFocusGlide } from './usePaneFocusGlide';
import { superRestorePlan, type SuperHold } from './superRestore';
import { chatLaunch, dormantLaunch, launchFromSaved, resumePlan, savedChatLaunch, type ChatLaunch } from './chatLaunch';
import { AgentTabs, type PaneVM } from './AgentTabs';
import { createTabDragStore, type TabDropTarget } from './tabDrag';
import type { StackTab } from './phoneStack';
import { readRemoteDesktop, useIsMobile } from '../../hooks/useIsMobile';
import { AgentDock } from './AgentDock';
import { AgentFab } from './AgentFab';
import {
  BypassToggle, Centered, BotMark,
  titleStyle, subStyle, primaryBtn, secondaryBtn,
} from './AgentSetup';
import { RUN_SLEEP_AGENT_EVENT, SLEEP_AGENT_TITLE, sleepAgentPrompt } from '../../lib/sleepAgent';
import { useMemoryVersionNumber } from '../../memory-v1/version';
import { RUN_BRAIN_RESOLVE_EVENT, BRAIN_RESOLVE_TITLE, BRAIN_RESOLVE_PROMPT } from '../../lib/brainResolveAgent';
import { DELEGATE_AGENT_EVENT, reusableTab, type DelegateAgentDetail } from '../../lib/delegateAgent';
import { OPEN_SESSION_EVENT, type OpenSessionDetail } from '../../lib/openSession';
import { linkedChatOf } from '../../lib/linkedChat';
import { setFocusedChat } from '../../lib/focusedChat';
import { raiseAskAttention } from '../../lib/attention';
import { applySeen, sessionsInView } from './ownerSees';
import {
  AUTOMATION_RUN_CHAT_EVENT, automationRunTabTitle,
  type AutomationRunChatDetail, type AutomationRunRef,
  TRAIN_CHAT_EVENT, trainTabTitle, type TrainChatDetail,
} from '../../lib/automationRunChat';
import {
  AUTOMATION_CREATE_CHAT_EVENT, type AutomationCreateChatDetail,
} from '../../lib/automationCreateChat';
import { PaneComposer } from './PaneComposer';
import { quotePath, FALLBACK_MODEL_CONFIG } from '../../lib/agentComposer';
import { CHAT_MODE_ROWS, DEFAULT_CHAT_MODE, type ChatMode } from '../../lib/chatModes';
import { bindChatAgent, chatAgentFor } from '../../lib/chatAgentBinding';
import { bindChatTool, chatToolFor, noteSuperCannotLead, OPEN_TOOL_CHAT_EVENT, type ChatTool, type OpenToolChatDetail } from '../../lib/chatToolBinding';
import { OPENROUTER_RAIL, defaultToolId, findRuntimeTool, isDefaultTool, isOpenRouterModel, openRouterEffort, railOf, sameTool as sameRuntimeTool, toolLabel } from '../../lib/runtimeTools';
import { useAgents, findAgent } from '../../hooks/useAgents';
import { useWhiteboardList } from '../../hooks/useWhiteboards';
import { preparePrompt, promptFitsInline, developKickoffPrompt, trainKickoffPrompt, initializerKickoffPrompt } from '../../lib/agentPrompt';
import { agentCanSpawn } from '../../lib/agentReady';
import {
  START_CHAT_INTENT_EVENT, START_CHAT_REFUSED_EVENT, type StartChatIntentDetail,
} from '../../lib/startChatIntent';
import { useI18n } from '../../context/I18nContext';
import { ReadinessChecklist } from '../../pages/onboarding/ReadinessChecklist';
import { clearPins } from '../../lib/pinStore';
import { allDrafts, clearDraft, seedAllDrafts, subscribeAnyDrafts, type SavedDraft } from './chat/composerDrafts';
import { traceRespawn, traceOrphan, clearOrphan, installRespawnTraceGlobal } from '../../lib/respawnTrace';
import { addAttachments, pendingUploads, readScratch, setQuote, settleAttachment, trackUpload, dropComposerKey, dropScratch, nextAttachmentId, insertRef, setPageContext, stageDroppedFiles, type DropTab } from './chat/composerScratch';
import { stageElementChip } from './chat/elementChip';
import type { WebPick } from '../../lib/webPick';
import { deliverToChat, postToSession } from './chat/postToSession';
import { parseChatActions, type ChatOpenPage } from './chat/chatActions';
import { Glyph, Notice } from './chat/Notice';
import { cleanTabTitle } from '../../lib/chatViewSpec';
import { CLAUDE_SIGNIN_EVENT } from '../../lib/claudeAuth';
import { useAgentModelConfig, useAgentCapabilities, useAgentTools } from '../../hooks/useAgentCapabilities';
import { useServerHealth } from '../../hooks/useServerHealth';
import { pickFiles, pickFolders, confirmAction, spendChecklistNonce, isDesktop, ownerKey } from '../../lib/desktop';
import { listenForChecklistSubmits, relayChecklistSubmit, type ChecklistSubmitPayload } from '../../lib/checklistBridge';
import { useAssistantDoorbell } from '../assistant/useAssistantDoorbell';
import { pastDeadline, runWindowVerb, type WindowVerbDeps } from './windowVerbs';
import { useChrome } from '../layout/WindowChrome';
import { ChatHistoryPicker, type PastSession } from './ChatHistoryPicker';
import { carriedUnrestored, generationOf, mergeStoredRoster, phoneRestorable, putOutcome, seededRoster, stoppedOnPhone, withBaseGeneration, withStoredSettings, type DesktopSeedTab } from '../handsfree/rosterRehydrate';
import { PhoneBagNote } from '../handsfree/phone/PhoneBagNote';
import { MAC_MODE_ENDED_EVENT, type LiveChatWire, type LiveChatsWire, type SuperChatWire } from '../handsfree/macContract';
import { isSuperMirrorId, rememberSuperMirrorIds } from './superMirrorIds';
import { isMacPhoneSurface } from '../../lib/phoneSurface';
import { clearPending } from '../handsfree/phone/phoneRecord';
import { recordPhoneEvent } from '../../lib/phoneConnLog';
import { dropSurveyDraftsFor } from './chat/surveyDrafts';
import { isLightMode } from '../../lib/lightMode';
import { onWindowActivity, useWindowActivity } from '../../lib/windowActivity';
import { onWake } from '../../lib/wake';
import { MAX_FILMSTRIP, groupPresentCards, readSuperStateView, type MemberCardRef, type PadStatus, type SuperId, type SuperQueueItem, type SuperStateView } from '../../lib/superTypes';
import { MAIN_SUPER, dropSuperRecords, readSuperRecord, subscribeSuperRecords, superIdOf, useVaultSuperRecords, writeSuperRecord, type SuperRecordUpdate } from './super/superRecordStore';
import { MEMBER_REOPEN_MS, coldMembers, coldWaiting, memberMirrorVerdict, type ColdTry, phoneMemberOpen, memberOf, memberOpenRefusal, memberPlaceholderState, withMissingMemberCards, newRoutineCardId, memberSuperId, memberSuperSpawn, superStartRule, type SuperStart, openMemberSuper, readMemberHeld, superIdOfIntent, unionSuperView, type MemberRefusal } from './super/memberStageModel';
import { heldUntilPolled, NO_HELD_IDS, useMemberHeldSessions, useMemberSummaries } from './super/useMemberSummaries';
import { MemberApprovalBand, MemberRefusalLine } from './super/MemberStage';
import { PhoneMemberStage } from './super/PhoneMemberStage';
import { createWarmStages } from './super/warmStages';
import { MemberRateHead, ScorecardCard } from './super/ScorecardCard';
import { MemberRoutineQuestions } from './super/MemberRoutineQuestions';
import { MemberCardBody, memberEditTarget, type MemberEdit } from './super/MemberCardBody';
import { useMemberEdit } from '../aiteam/member/MemberEditProvider';
import { MemberLearned } from '../aiteam/member/MemberLearned';
import { useTeamListInset } from '../aiteam/teamListInset';
import { MemberProfile, MemberRoutines } from '../aiteam/member/MemberProfile';
import { GLOBAL_TEAM_VAULT, requestOpenAgents } from '../../lib/openAgents';
import { memberDrafts, memberKey } from './super/memberDrafts';
import type { MemberCardVariant } from './super/MemberStage';
import { AgentAvatar } from '../agents/AgentAvatar';
import { cardTitle } from './super/superTitles';
import type { SurveyRead } from './chat/SurveyCard';
import { phoneEventContext } from './super/phoneDigest';
import { pressThread, threadFilterOf, clearThreadFilter } from './super/superThreadFilter';
import type { ThreadPress } from './super/SuperAgenda';
import { holdSidebarCollapsed as holdClassicSidebar } from '../../hooks/useSidebarCollapse';
import { readDeviceShell, readShellModeFrozen, useIsNewShell } from '../../lib/uxMode';
import { mirrorSweep, superTap } from './phoneList';
import { lostMirrorStep, mirrorWakeOf, setMirrorWake, wakeSuperOnMac } from './superWake';
import { RECONNECT_CHIP_DELAY_MS, macAnswers } from './chat/reconnectChip';
import {
  addWindow, adoptWindowOrder, cleanWindowName, dropWindow, freshenWindow, freshWindowName, historyPickPlan, landsOnSuper, moveWindow, renameWindow, initialWindows, joinInto, neighbourOf, parkedHomes, placeTab, pruneParked,
  adoptTabs, besideParked, kinKey, leavesOnJoin, oneChatPerPane, openBeside, ownerWindowName, panelOwner, reuseWindow, standAlone, standAloneParked,
  restoreWindows, rowsByWindow, savePlacement, splitOut, switchWindow, syncMinimized, unparkPanes, updateParked, windowOfTab,
  DEFAULT_WINDOW_ID, DEFAULT_WINDOW_NAME, TAB_CAP,
  type RestoredTab, type SavedWindowMeta, type WindowFact, type WindowsState, type WinPane,
} from './chatWindows';
import { pageWinsOverChat } from '../../lib/windowLaunch';
import { chatOnScreen } from './chatOnScreen';
import { deviceRefusesIntent, deviceWaitingCount, endedSuperChild, historyPickRefused, openChatPlan } from '../layout/newshell/drawerModel';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { PhoneNavHeader } from '../phone/glass/PhoneNavHeader';
import { PhoneAvatar } from '../phone/glass/PhoneChatRow';
import { memberPhotoStampOf, memberPictureUrl, superPictureUrl } from '../phone/phonePictures';
import { memberPictureKey, superPictureKey } from '../phone/keptPictures';
import { openChatFind, openChatInfo, openSuperDoor, useSuperDoor, PHONE_CHAT_STATE, type PhoneChatIdentity } from '../phone/PhoneChatInfo';
import { PhoneSuperDoorButton } from '../phone/PhoneSuperDoors';
import { markClosed } from './phoneClosed';
import { dropParked } from './chat/parkedQueueStore';
import { homeRows, linkedHomeRow, type HomeRow } from './phoneHome';
import { arrivalCovers, landsOnChat, runsOnKeptFacts, mayStartStoppedChat, DRAWER_INTENT_EVENT, DRAWER_SURFACE_EVENT, type DrawerChatFact, type DrawerIntent, type DrawerSurfaceState, type PendingDrawerIntent } from '../../lib/drawerIntents';
import { planSuperRow, runSuperRow, SUPER_ROW_SPAWN } from './super/superRow';
import { ownerBrief } from '../../../../src/lib/super/owner-brief.js';
/** The first-read refusals the offer line words (C17); any other reads 'other'. */
const FIRST_READ_REASONS = new Set(['limited', 'claude_not_ready', 'cap_full', 'super_off', 'in_flight', 'not_isolated']);
/** How often a "Reading started" with no child seen yet asks whether the start really opened. */
const FIRST_READ_RECHECK_MS = 10_000;

/**
 * Per session, the open permission and refusal items its own chat card answers, with the record
 * they are answered in (`main` or the member's slug) and the member's title (the card's "For
 * <member>" size). PURE: the surface publishes the result (`publishSessionGrantItems`).
 */
export function sessionGrantViews(
  records: ReadonlyArray<{ superId: SuperId; record: Pick<SuperStateView, 'queue'> }>,
  titleOf: (slug: string) => string,
): Map<string, SessionGrantItems> {
  const out = new Map<string, SessionGrantItems>();
  for (const { superId, record } of records) {
    const member = memberOf(superId);
    for (const q of record.queue) {
      // A mirror is main's copy of a member's item: the member's own record publishes the original.
      if (q.state === 'done' || q.kind === 'member') continue;
      const kind = ownerRowKind(q);
      if (kind !== 'permission' && kind !== 'refusal') continue;
      const cur = out.get(q.sessionId);
      if (cur) { (cur.items as SuperQueueItem[]).push(q); continue; }
      out.set(q.sessionId, { record: member ?? 'main', ...(member ? { memberTitle: titleOf(member) } : {}), items: [q] });
    }
  }
  return out;
}

/** Open items each member has in main's record (its mirrors and its routines), for the side
 *  menu's count. Rides the drawer's surface event beside the documented fields. */
export type DrawerSurfaceWithWaits = DrawerSurfaceState & { memberWaits?: Record<string, number> };
/** The hand-over folds the classic sidebar; the new shell has none to fold (D4), so it never
 *  holds one. The shell is frozen per window, so this reads one settled answer. */
function holdSidebarCollapsed(instanceId: string, on: boolean): void {
  if (readShellModeFrozen() === 'new') return;
  holdClassicSidebar(instanceId, on);
}
import type { PendingQuestion } from './chatSession';
import { superAllow } from './super/superAllow';
import { chatRestoreDone, markChatRestoreDone } from '../../lib/chatRestoreOpen';
import { HandoverButton } from './super/HandoverButton';
import { DockMemberWho, DockSuperSwitch, SuperCentreHead, SuperSurface, jobLookOf, prefersReducedMotion, runFlights, type FlightRun, type StageShowChild } from './super/SuperSurface';
import { SuperDock } from './super/SuperDock';
import { SUPER_PAGE_MEMBER_EVENT, SUPER_PAGE_MEMBER_SHOW_EVENT, SUPER_PAGE_OPEN_EVENT, SUPER_PAGE_SEND_EVENT, answerPageSend, publishSuperPresence, useFieldBox, writeTracked, type MemberSendRefusal, type SuperPageMemberDetail, type SuperPageSendDetail } from '../../lib/superPageBridge';
import { hostSuperRelay } from '../../lib/superWindowRelay';
import { chatWindowPanes, pageCorner, sessionHome, superLanding, superOwnedIds, superPaneReattach, superRowMarks, busyChildren } from './super/sessionHome';
import { JobBar } from './super/JobBar';
import { ownerRowKind, publishSessionGrantItems, recordOf, type SessionGrantItems } from './super/ownerAnswer';
import { memberWaitCounts } from '../aiteam/teamModel';
import { IconButton, chatStatus } from './super/SuperContainer';
import { DockChip } from './AgentDock';
import { pageBlockOf, pageChipName, pageKeyOf, usePageContext } from '../../lib/pageContext';
import { PAGE_LABEL_KEY } from '../../lib/pageLabels';
import type { Page } from '../layout/Sidebar';
import type { TerminalRowItem } from './super/TerminalsRow';
import {
  actionGeneration, adoptionBody, cardReference, headAlarmOnce, childMarks, DELEGATE_MARK_GRACE_MS, delegateArgs, delegateExpired, delegateMarkUntil, delegatePromptToken, endedChildIds, hasOwnKey,
  bandCount, bandHead, homedSessions, isSuperSession, markedChildren, withAboutTask, memberOwnTalk, needsOwner, ownerQueueCount, superQueueHead, placeDelegatedChild, queueHead, shouldRecap, shownChild, ownerAnswerPicks, superAnswerPicks, superWindowRefusal, terminalTabs,
  SUPER_CHILD_VERBS, windowTabsFor, type HandoverTab, type SuperCaller, type SuperSendTarget,
  linkOpensSuperStage, superStageOfLink, presenceChatId, leanMcpFor, agendaAboutBlock, agendaRefName, type AgendaRow,
  boardPillLift, dockActiveSuper, freshPending, superDockLift, superDockOn, superDockPill, superSlotFor,
  cardSelectionBlock, selectionQuote, plainJobName, unopenedChildren, heldBehind,
} from './super/superHandover';
import { StageCardsContext, type StageCardInfo, type StageCards } from './super/stageCards';
import { cardMentionText, cleanCardTitle } from '../../lib/cardMention';
import { isVisibleRect, planFlights, relativeTo, type FlightInput, type FlightRole, type FlightStep, type Rect } from './super/handoverMotion';
import { heldBack, keepSuperRecord, prefetchMemberTails, readKeptChatTranscript, readKeptSuperRecord, readKeptSuperTranscript, readUntilAnswered } from './super/superKept';
import { createActivityLease, disableSuper, enableSuper, fetchSuperState, forSuper, postSuperActivity, postSuperEnd, postSuperFresh, postSuperLayout, postSuperOpen, fetchAgendaDay, fetchAgendaDays, postSuperOwedDrop, postSuperLater, postSuperPadAdd, postSuperPadRemove, postSuperPadStatus, postSuperRecap, postPanelBrowser, remoteSkippedTitles, type SuperOpenBody } from './super/superApi';
import { panelBrowserWiring } from './super/panelBrowserWiring';
import { postChatBrowser } from './chat/chatPanelStore';
import { fetchRemoteStage, postRemoteLayout, remoteLayoutPatch, remoteStageState } from './super/remoteStage';
import { useRemoteStage } from './super/useRemoteStage';
import { usePhoneChatNav } from './usePhoneChatNav';
import { PhoneWaitingToast } from './PhoneWaitingToast';
import { applyLayoutPatch, withPendingPatches, type LayoutPatch, type StagePlan } from './super/superLayout';
import { setHubCardRenderer, setHubHandover } from '../../lib/hubCommands';
import { renderCardFromDom } from '../../lib/renderCard';
import { CAPS_KEPT_KEY, keep, readKept } from '../../lib/keptAnswer';

/**
 * Agent — the REAL interactive Claude Code, in-app, MULTI-SESSION. Each session is
 * a server-side `node-pty` running `claude` in the active vault, bridged to a
 * GPU-rendered xterm. This file is the React ORCHESTRATOR; the imperative session
 * engine lives in `agentSession.ts`, the status taxonomy in `agentStatus.ts`, and the
 * leaf views in `AgentTabs` / `PaneFragment` / `AgentDock` / `AgentSetup`.
 *
 * ── Presentation model: top-bar tabs + side-by-side panes ────────────────────────
 * EXPANDED, the overlay is a TOP-BAR tab strip (every session as a tab, grouped per
 * pane) above a row of side-by-side PANES. Each pane renders ONLY its active session's
 * terminal. `panes: {id, tabs[], active}[]` is the layout: ⌘D spawns a fresh agent into
 * a NEW pane (split) and ⌘⇧D a fresh terminal likewise; ⌘T/＋ adds a tab to the active pane; dragging a tab onto another
 * pane's centre COMBINES it there, onto an edge SPLITS it into a new pane, onto a tab
 * REORDERS. COLLAPSED, each session is a horizontal chip in the bottom-right dock
 * (`AgentDock`); with zero sessions a lone "Chat" FAB is the entry point.
 *
 * ── Why an imperative session manager ────────────────────────────────────────────
 * A session's xterm + WebSocket + running `claude` must survive (a) becoming the active
 * tab of a different pane, (b) MOVING between panes, (c) collapsing/expanding the
 * overlay, and (d) navigating to another page and back. If panes were plain React
 * children, any of those would reparent the node and remount — destroying scrollback and
 * the live session. So each session owns a DETACHED DOM container (created with
 * `document.createElement`, never React-rendered); the layout effect just `appendChild`s
 * each pane's ACTIVE session container into that pane's slot (matched by `data-pane`) and
 * parks every other session in a hidden garage. Moving a raw DOM node never remounts
 * xterm. The whole surface is mounted ONCE (App.tsx), outside the page router, so nothing
 * tears down on navigation — only on explicit close or app quit.
 *
 * Desktop-only and capability-gated. Bypass-permissions is OFF by default (armed
 * explicitly per session, shown as a ⚡ on that session's tab).
 */

/**
 * This project's chip state, published on the INSTANCE bus for the window chrome to draw.
 *
 * On the bus rather than on `window` for the usual reason — with several projects mounted in
 * one window, a `window` event would have every chip repainted from whichever surface emitted
 * last. The detail is a {@link ProjectRollup}; the chrome keys it by the vault of the instance
 * that forwarded it, so the surface never has to name itself.
 */
export { PROJECT_ROLLUP_EVENT } from '../../lib/projectRollup';
import { PROJECT_ROLLUP_EVENT } from '../../lib/projectRollup';
import { superAgentName } from '../../lib/agentName';

// ── Layout model ─────────────────────────────────────────────────────────────────

interface SessionMeta {
  id: string;          // matches Session.id (or a synthetic `restored-N` while dormant)
  title: string;       // renameable; default "Agent N" / "Terminal N"
  kind: SessionKind;   // Claude agent, or a plain vault-scoped login shell
  bypass: boolean;
  claudeId: string;    // the Claude conversation UUID (persisted → `claude --resume` on reopen)
  dormant?: boolean;   // a restored roster entry with NO live Session yet (Resume to spawn)
  /** Set only on a hydration-time placeholder for a `kind: 'automation'` entry this
   *  machine never bound (see the X2 filter in the hydrate effect below) — `resumeSession`
   *  refuses to spawn for a flagged entry instead of opening a doomed WS connect that would
   *  read, from the client's side, indistinguishable from a crash. */
  unbound?: boolean;
  /** Which automation run this tab resumed, present only for `kind: 'automation'`.
   *  Round-tripped through the server roster (`SavedMeta.automation`) purely so the
   *  provenance survives a relaunch; nothing in THIS file reconstructs the richer
   *  `AutomationRunRef` header from it. */
  automation?: { slug: string; runFiredAt: string };
  /** How this CHAT tab's agent is briefed to work. Absent for every other kind, and absent on
   *  a chat that never left Basic — `undefined` reads as {@link DEFAULT_CHAT_MODE} everywhere,
   *  so a legacy roster needs no migration. Round-tripped through the server roster so a
   *  Develop tab reopens as one after a relaunch. */
  mode?: ChatMode;
  /** The agent this CHAT tab speaks as (the composer's agent picker, or Talk to it); absent for
   *  plain Claude. Round-tripped through the roster so the agent's tab reopens as that agent. */
  agent?: string;
  /** The current title was set by the tab's own agent (a `title` dream-view block), so the
   *  agent may rename it again when the work moves on. Cleared by a user rename — a name the
   *  user typed is theirs for good. Round-tripped through the roster so it survives a relaunch. */
  titleByAgent?: boolean;
  /** Set while the tab is PARKED (src/server/chat-park.ts): its process was ended under machine
   *  load, the tab is dormant with the label "parked", and Resume reopens the same conversation
   *  in the same kind with the model, effort and account it had. Never persisted: a relaunch
   *  resumes a saved chat anyway. */
  parked?: { at: number; transport: 'chat' | 'agent'; model?: string; effort?: string; account?: string };
  /** A dormant restored CHAT tab's model, effort and account (from the roster): Resume reopens
   *  it on them, and a save writes them back until it runs again (chatLaunch.ts). */
  launch?: ChatLaunch;
}

/** A fresh Claude conversation UUID for a new tab. `crypto.randomUUID()` works on the
 *  loopback (secure-context) origin; the manual RFC-4122-shaped fallback only fires if
 *  it's ever unavailable, so a tab always has a resumable id. */
/** A new conversation id that carries an explicit model pick ('' = none: a plain new id). */
function pickedClaudeId(model: string): string | undefined {
  if (!model) return undefined;
  const id = newClaudeId();
  noteChatModelPick(id, model);
  return id;
}
function newClaudeId(): string {
  try { return crypto.randomUUID(); } catch { /* fall through */ }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16); const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** One pane of the side-by-side layout: an ordered tab group with one active session. */
interface PaneState {
  id: string;
  tabs: string[];      // session ids, in tab order
  active: string;      // which tab's terminal this pane shows
}

let paneSeq = 0;
const nextPaneId = () => `pane-${++paneSeq}`;
/** The folded dock's chip for the handed-over Super Agent's own open question (no tab of its own). */
const SUPER_ASK_ROW = 'super-asks';

/** Default title for a fresh session: "Terminal N" for a shell, "Agent N" for an agent,
 *  "Chat N" for a chat (BETA). Terminal sessions (agent + shell) share one `agent-N` id
 *  sequence (agentSession.ts's single `sessionSeq`); chat sessions have their own `chat-N`
 *  sequence (chatSession.ts's `chatSessionSeq`) — strip whichever prefix is present. */
function titleFor(s: Session | ChatSession): string {
  const num = s.id.replace(/^(?:agent|chat)-/, '');
  if (s.kind === 'shell') return `Terminal ${num}`;
  if (s.kind === 'chat') return `Chat ${num}`;
  return `Agent ${num}`;
}

/** A parked tab reads as the idle chat it was ("ready"), never "parked" or "saved": parking is a
 *  memory detail the owner never sees (owner 2026-11-03), and the first message wakes it. */
function withParkedLabel<T extends SessionStatusInfo>(info: T, meta: SessionMeta | undefined): T {
  return meta?.dormant && meta.parked ? { ...info, kind: 'ready', label: 'ready', mood: 'waving' } : info;
}

/** A chat's still-running agents keep its tab `working` after the turn ends. Only a chat
 *  pane can see them, so a terminal session never reports any. */
function agentsWorkingOf(s: Session | ChatSession | undefined): boolean {
  return !!s && 'agentsWorking' in s && s.agentsWorking;
}

/** X2's placeholder title suffix, appended IDEMPOTENTLY: the tab this labels gets
 *  persisted back to the roster with the suffix already on it (see the hydrate effect), so
 *  a second launch that finds the SAME session still unbound must not pile up a second copy
 *  of the explanation. */
const NOT_AVAILABLE_SUFFIX = ' — not available on this machine';
function withNotAvailableSuffix(title: string): string {
  return title.endsWith(NOT_AVAILABLE_SUFFIX) ? title : `${title}${NOT_AVAILABLE_SUFFIX}`;
}

/** "Is this tab still carrying the name we gave it?" — half of the auto-title eligibility
 *  gate (the other half is `SessionMeta.titleByAgent`: a name the agent itself set).
 *  Deliberately kind-AGNOSTIC across the two titleable kinds: a tab converted between
 *  terminal and chat (`openAgentInChat` / `resumeChatInTerminal`) keeps the roster title
 *  it had before the swap, so an "Agent 3" that became a chat — or a "Chat 3" that became
 *  a terminal — is still an unnamed tab and must stay eligible. Shells ("Terminal N") are
 *  never auto-titled, so their pattern is intentionally absent. */
const DEFAULT_TAB_TITLE_RE = /^(?:Agent|Chat) \d+$/;

/** How long a roster entry may have no session object before the orphan detector believes
 *  it. Comfortably longer than any respawn's dispose→spawn→remap round trip (all synchronous
 *  bar the state flush), so it never fires on the healthy path, and short enough that a real
 *  orphan is reported while the user still remembers what they just did. */
const ORPHAN_GRACE_MS = 1500;

/**
 * The persisted shape of one roster entry (server `/api/agent/sessions`). Metadata only —
 * never a live PTY — so renamed tabs survive a reload as dormant "Resume" tabs (no
 * auto-spawn of claude on launch). `minimized`/`size` are retained for persistence-format
 * compatibility; `pane`/`active` ARE the layout, and carry it across a relaunch.
 */
interface SavedMeta {
  title: string;
  bypass: boolean;
  minimized: boolean;
  size: number;
  sessionId?: string;
  /** Absent on legacy rosters → treated as an agent (back-compat). */
  kind?: SessionKind;
  /** Present only alongside `kind: 'automation'` — which automation produced this run, and
   *  when it fired. Mirrors the server's `SavedMeta.automation`. */
  automation?: { slug: string; runFiredAt: string };
  /** GET-response-ONLY (never sent on PUT): can THIS machine actually resume `sessionId`,
   *  per the server's `isAutomationBoundSession` check. Absent from a legacy server that
   *  hasn't been updated is treated as "not bound" by the hydrate filter below — the safe
   *  default for a flag whose whole job is gating a resume attempt. */
  bound?: boolean;
  /** The chat mode this tab was last in. Mirrors the server's `SavedMeta.mode`, which keeps it
   *  only alongside `kind: 'chat'` and only for a known `CHAT_MODES` value. */
  mode?: ChatMode;
  /** The agent this chat tab speaks as. Mirrors the server's `SavedMeta.agent`. */
  agent?: string;
  /** The tool this chat runs on when it is not the default one (its wire id). Mirrors the server's `SavedMeta.tool`. */
  tool?: string;
  /** 0-based index of the pane this tab sat in, left to right. Absent on legacy rosters →
   *  pane 0, which is exactly the single-pane restore this surface used to do unconditionally. */
  pane?: number;
  /** Was this the visible tab of its pane? A pane with none falls back to its first tab. */
  active?: boolean;
  /** Mirrors `SessionMeta.titleByAgent` — the tab's agent named it and may rename it. */
  titleByAgent?: boolean;
  /** GET-response-ONLY: a super child a relaunch must not resume, and why (superRestore.ts). */
  superHold?: SuperHold;
  /** Chat only: what it ran on, so a relaunch resumes it on them. Mirrors the server's
   *  `SavedMeta.model/effort/account`; GET fills a Super child's from its record. */
  model?: string;
  effort?: string;
  account?: string;
  /** The named chat window this tab sits in (W3, D8). Unknown or absent = the first window. */
  window?: string;
  /** The phone's roster only: kept on its list, no process runs it (`stoppedOnPhone`). */
  stopped?: boolean;
}

/** The whole `GET /api/agent/sessions` body: the roster plus the two surface-level facts that
 *  live in the same per-vault, machine-local file (`src/server/routes/agent-sessions.ts`). */
interface SavedSurface {
  sessions: SavedMeta[];
  activePane?: number;
  chatPermissionMode?: ChatPermissionMode;
  /** Bumped only by a hands-free Return's merge; every PUT names the one it was based on. */
  generation?: number;
  /** Each conversation's unsent composer content (chat/composerDrafts.ts). */
  drafts?: Record<string, SavedDraft>;
  /** The project's named chat windows (W3, D8); absent from a server before windows. */
  windows?: SavedWindowMeta[];
  /** Every session a member Super holds, read with the tabs (absent from an older server). */
  memberHeld?: string[];
}

/**
 * Is this roster value a mode this build can actually SPAWN under? A hand-edited roster, or
 * one written by a build that has a mode this one doesn't, degrades to Basic rather than
 * travelling onward — the same discipline the server's `coerceMeta` applies on the way in.
 *
 * DISABLED rows are excluded, which is why this filters rather than just testing membership.
 * `CHAT_MODE_ROWS` is the MENU's list, and a row in it may be ANNOUNCED without being
 * spawnable — that is what `disabled` means. Accepting such a row here would let the client
 * hold a mode the spawn cannot honour, and the roster would say one thing while every process
 * ran another. The filter's job is to track a mode's real SPAWNABILITY, not its presence in
 * the menu.
 *
 * No row is disabled today. J.A.R.V.I.S was the one — announced as "Soon" while
 * `sanitizeChatMode` coerced it back to Basic — and this comment used to state that as a
 * standing invariant ("the spawn can never honour it"). The voice work made that false, and
 * jarvis has since been retired outright (voice moved to the Assistant). The MECHANISM is kept because
 * the shape recurs; what changed is that it currently gates nothing.
 */
function knownChatMode(v: unknown): ChatMode | undefined {
  // `super` is no picker row, but a roster entry carrying it must stay `super` — never degrade
  // to a Basic tab — so the Super Agent's session is recognised (and kept out of the panes).
  if (v === 'super') return 'super';
  // Memory V1 (plan hafiza-v2-ayar): a spawn gate, not a label. The V1 and V2 lists
  // (`chatModeRows(1|2)`) carry the same ids and `disabled` flags and differ only in the shown
  // version, so either answers alike; one list keeps this a plain function the roster can call.
  return CHAT_MODE_ROWS.some((r) => r.id === v && !r.disabled) ? (v as ChatMode) : undefined;
}

/**
 * POSIX-safe rendering of a dropped image's absolute path for injection into the PTY:
 * always strip control chars (a newline would submit / inject an extra command), then
 * leave a simple path bare (best chance Claude reads it as a path) or single-quote-escape
 * one with spaces/special chars (mirrors `agent-terminal.ts:192`).
 */
function quoteIfNeeded(p: string): string {
  const clean = [...p].filter((ch) => { const c = ch.codePointAt(0) ?? 0; return c >= 0x20 && c !== 0x7f; }).join('');
  if (/^[\w@%+=:,./-]+$/.test(clean)) return clean;
  return `'${clean.replace(/'/g, "'\\''")}'`;
}

/** Remove a session id from a pane, keeping `active` pointing at a surviving tab. */
function removeFromPane(p: PaneState, sid: string): PaneState {
  if (!p.tabs.includes(sid)) return p;
  const tabs = p.tabs.filter((t) => t !== sid);
  return { ...p, tabs, active: p.active === sid ? (tabs[0] ?? '') : p.active };
}

/**
 * Carry the half-typed composer draft from a chat session onto the one REPLACING it.
 *
 * A chat pane's identity IS its session object — `ChatPaneHost` is keyed by session id and
 * portaled into that session's own container — so every respawn path below unmounts the pane
 * and mounts a fresh one. The textarea's text is LOCAL React state (Composer.tsx's draft
 * discipline), so without this it died with the outgoing pane: switching mode, or moving
 * permission to Bypass (which CLI 2.1.220 refuses to switch LIVE, making the fallback respawn
 * the NORMAL path there rather than an edge case), silently ate whatever the user was typing.
 * A control that reloads the conversation is allowed to cost a process; it is not allowed to
 * cost a message the user has not sent yet.
 *
 * `syncDraft` mirrors every keystroke into `conv.draft`, so the outgoing session's model is an
 * accurate copy of the textarea — READ IT BEFORE `dispose()`, which is why every caller
 * captures the string first and calls this after the respawn. `sendText` appends it to the
 * incoming session's still-empty draft (the same external-insert path a dropped file uses) and
 * bumps `draftEpoch`; the fresh Composer reads `conv.draft` in its `useState` initializer, so
 * the text is in the box on FIRST paint rather than arriving a frame later.
 *
 * NOT attempted for chat→terminal ("Continue in Terminal"): a draft would have to be typed
 * into the CLI's readline after a boot-settle delay, and a draft containing a newline would
 * submit itself halfway. Losing it there is better than sending half a message.
 */
function carryDraftInto(next: ChatSession, draft: string): void {
  if (draft) next.sendText(draft);
}

/** A session's own waiting rows as {@link carryQueueInto} takes them; read BEFORE its dispose. */
function queueToCarry(chat: ChatSession): Parameters<typeof carryQueueInto>[2] {
  const oldQueued = chat.getModel().queued;
  return { rows: oldQueued.filter((q) => !q.resubmit).map((q) => ({ text: q.text, ...(q.steerWhenPossible ? { steerWhenPossible: true as const } : {}), ...(q.outbox ? { outbox: true as const } : {}) })), paused: !!chat.getModel().queuePaused };
}

/**
 * Carry what was WAITING to be sent onto the session replacing it: first the turns the server
 * held for an account switch (`held` — typed before anything the composer queued behind them),
 * then the outgoing session's own queued rows, paused again if the user had paused them.
 * Enqueued, never sent: the new socket is still connecting, and the queue drains on its open
 * edge (see `armAccountSwitch`'s note on why `send` here lost the message every time). The held
 * turns are the owner's SENT messages, so they ride as `resubmit` rows: out of sight while the
 * new session can send them by itself (`chatQueue.visibleQueued`).
 */
function carryQueueInto(next: ChatSession, held: string[], queued: { rows: Array<{ text: string; steerWhenPossible?: true; outbox?: true }>; paused: boolean }): void {
  for (const text of held) next.enqueue(text, { resubmit: true });
  // A row keeps what it was: his bubble waiting on the wire stays his bubble (sohbet-anlik-acilis r1).
  for (const r of queued.rows) next.enqueue(r.text, r.steerWhenPossible || r.outbox ? { steerWhenPossible: !!r.steerWhenPossible, outbox: !!r.outbox } : undefined);
  if (queued.paused && queued.rows.length > 0) next.pauseQueue();
}

/** How long a chat link waits for the surface's capabilities, settings and saved roster
 *  before acting on what it has, and how often it looks. */
const LINKED_SESSION_WAIT_MS = 8_000;
/** How long the phone's delivered text waits for its chat to open and go idle (D19). */
const DELIVER_WAIT_MS = 90_000;
const DELIVER_POLL_MS = 500;
/** On top of that wait, the longest a drawer arrival may stand before the wait gives up. */
const ARRIVAL_SLACK_MS = 12_000;
/** How long a fresh chat tries to take the keys while its pane lands (about a second). */
const FOCUS_SETTLE_FRAMES = 60;
const LINKED_SESSION_POLL_MS = 150;
/** Between two reads of the phone's roster while the Mac does not answer. */
const ROSTER_RETRY_MS = 3_000;
/** The onboarding start intent's wait for caps, settings and roster: the plan's 10 s bound. */
const START_INTENT_WAIT_MS = 10_000;

// ── The persistent surface ─────────────────────────────────────────────────────

/**
 * Mac mode's tunnel (phone or remote computer): the Mac's terminals are the laptop's (the phone
 * listener refuses the PTY socket), so the surface never offers Terminal mode, a terminal tab or
 * "Open terminal" there, and its sessions are always Chat (hands-free sekmeler W2).
 */
function tunnelCaps(c: Capabilities): Capabilities {
  return isMacPhoneSurface() ? { ...c, embeddedTerminal: false, openTerminal: false } : c;
}
function tunnelSettings(raw: AgentSettings): AgentSettings {
  // The new layout is always Chat and always on (`agentSurfaceSettings`, read-side only).
  const s = agentSurfaceSettings(raw);
  return isMacPhoneSurface() && !s.chatView ? { ...s, chatView: true } : s;
}


/**
 * The Super session whose thread filter an Esc would end (ajanda-filtre D6), or null: a chip he
 * can see, in the chat that has the focus, or on the stage (the agenda row he just pressed,
 * or nothing focused). A chat folded to its bar hides its chip, so its filter is not his to end.
 */
function threadEscSid(): string | null {
  const focusEl = document.activeElement;
  const loose = !focusEl || focusEl === document.body || !!focusEl.closest('.super-agenda');
  for (const chip of document.querySelectorAll<HTMLElement>('.super-thread-chip[data-session]')) {
    if (!chip.getClientRects().length || chip.closest('[data-warm]')) continue;
    const pane = chip.closest('.chat-pane');
    const sid = chip.dataset.session;
    if (!pane || !sid || !threadFilterOf(sid)) continue;
    if (loose || pane.contains(focusEl)) return sid;
  }
  return null;
}

/** The surface's own entrances (AgentTerminal.css): the dock zoom, and the new shell's page-in. */
const ENTRANCES = new Set(['agent-surface-zoom-in', 'agent-surface-page-in']);

export function AgentSurface({ stageBesideDrawer = false, arrival = null, memberOnly = null }: {
  /** New shell: the drawer click this project lands on, known from its first render. */
  arrival?: PendingDrawerIntent | null;
  /** The new shell's chat drawer stands beside this surface: the Super stage leans right. */
  stageBesideDrawer?: boolean;
  /** The Global team window (plan ekip-penceresi-v2, C6): members only. No main Super, no plain
   *  panes; every fall back to them asks the window to land on a member instead (Decision 8). */
  memberOnly?: { onNoMember(): void } | null;
} = {}) {
  // Which project this surface belongs to. Every session it spawns, every file it uploads and
  // the checklist bridge it registers are bound to THIS vault — one window holds several live
  // projects, so reading an "active vault" module global here would spawn a project's agent
  // against whichever chip the user last touched.
  // `isActive` is whether this project is the chip the user is LOOKING at. It gates two
  // things only — when a terminal grabs focus, and when it is (re)fitted. It must never
  // reach a WebSocket: a hidden instance stays mounted and fully live, its chat still
  // streaming, and the only thing a chip switch changes is what the pixels are measured
  // against (see HARD CONSTRAINT #2 in the project-tabs plan).
  const { vault, instanceId, isActive, bus } = useVault();
  // A vault-scoped client for the PER-VAULT routes below (session roster, auto-title,
  // open-terminal) — none of these are on the server's `VAULT_AGNOSTIC_PREFIXES` list, so the
  // module `api` singleton would resolve them against whichever vault the server happens to be
  // pinned to. `/agent/capabilities` and `/agent/session-model` stay on the singleton: they are
  // agnostic (machine-level facts / keyed by claudeId), same answer for every instance.
  const scopedApi = useApi();
  // Memory V1 (plan hafiza-v2-ayar): this project's Sleep button asks for its own memory's cycle,
  // the four-specialist fan-out on V1 and the one coordinator on V2.
  const sleepPrompt = sleepAgentPrompt(useMemoryVersionNumber());
  // The Super panel's browser route (W3): stable, since the Browser tab watches per `call`.
  const panelBrowserCall = useCallback((b: Record<string, unknown>) => postPanelBrowser(scopedApi, b), [scopedApi]);
  // The whole surface is mounted once (App.tsx) and toggled between a hidden state and
  // a fullscreen overlay by this local flag. Sessions live in the detached-DOM garage
  // either way, so toggling `expanded` NEVER remounts xterm/WebSocket/PTY.
  const [expanded, setExpanded] = useState(false);
  // ── The phone layout ───────────────────────────────────────────────────────────────
  // A phone's chat is the new shell's Chat page, edge to edge between the title bar and the
  // bottom bar: one chat, no tab strip, chats switched in the window's drawer. `isMobile` is the
  // reading/touch switch only (narrow viewport AND a coarse pointer, see useIsMobile) and only in
  // the new shell, so a classic-frozen tablet that rotates narrow keeps its desktop layout.
  const narrowTouch = useIsMobile();
  const newShell = useIsNewShell();
  const isMobile = narrowTouch && newShell;
  // The glass face (plan pwa-liquid-glass C1): `phone` / `tablet-portrait` draw the glass header.
  const phoneLayout = usePhoneLayout();
  // Mac mode's phone: the tunnel's trust (`isMacPhoneSurface`) on the phone layout. Every branch
  // keyed on `isMobile` is LAYOUT, every one keyed on `isMacPhoneSurface()` TRUST.
  const macPhone = isMobile && isMacPhoneSurface();
  // A computer or landscape tablet on the tunnel (hands-free sekmeler W2): the desktop layout with
  // the tunnel's trust; this names the branch (the remote Super stage, seeding).
  const remoteDesktop = !isMobile && isMacPhoneSurface();
  const autoExpanded = useRef(false);
  // macOS-style zoom: when `expanded` flips false the surface stays rendered with a
  // `closing` class so the shrink-to-dock animation can play; `onAnimationEnd` (plus a
  // safety timeout for reduced-motion, where no animation event fires) then hides it.
  const [closing, setClosing] = useState(false);
  const wasExpanded = useRef(false);
  // Tek-kenar delta 3: a project prepared out of sight collapses without the zoom-out (nobody
  // would see it, and the gate would wait for it).
  const activeForMotionRef = useRef(isActive);
  activeForMotionRef.current = isActive;
  useEffect(() => {
    if (expanded) { setClosing(false); wasExpanded.current = true; return; }
    if (!wasExpanded.current) return;
    if (!activeForMotionRef.current) { wasExpanded.current = false; setClosing(false); return; }
    setClosing(true);
    const t = window.setTimeout(() => setClosing(false), 400);
    return () => window.clearTimeout(t);
  }, [expanded]);
  // The machine's last answer draws the surface at once; the live probe below replaces it
  // (masaustu-proje-hiz-2: on a busy server "Checking agent capabilities…" was the whole wait).
  const [caps, setCaps] = useState<Capabilities | null>(() => { const k = readKept<Capabilities>(CAPS_KEPT_KEY); return k ? tunnelCaps(k) : null; });
  const [capsError, setCapsError] = useState(false);
  const [bypass, setBypass] = useState(false); // default for NEW sessions
  const [sessionList, setSessionList] = useState<SessionMeta[]>([]);
  // Mirrored so `closeSessionById` can read the roster (to find a DORMANT tab's conversation
  // id) without taking `sessionList` as a dependency — it is passed as `onClose` to memoized
  // tab/dock components, and re-creating it on every roster change would re-render them all.
  const sessionListRef = useRef(sessionList);
  sessionListRef.current = sessionList;
  const [panes, setPanes] = useState<PaneState[]>([]);
  const [activePaneId, setActivePaneId] = useState('');
  // Read by handlers that act on the layout as it is NOW (a window switch, a verb), and set
  // ahead of the render by the window switch so a second action in the same tick sees it.
  const panesRef = useRef(panes);
  panesRef.current = panes;
  const activePaneIdRef = useRef(activePaneId);
  activePaneIdRef.current = activePaneId;

  // ── Named chat windows (the new shell's W3, D8; chatWindows.ts) ─────────────────────
  // The selected window's panes ARE `panes`; the others are parked in `chatWindows` by
  // conversation id, their sessions still mounted and running. Classic draws every window's
  // tabs in its one surface and only remembers each tab's window, so a save hands it back
  // unchanged. A device shell (the tunnel, a phone on the laptop listener; lib/uxMode.ts) draws
  // the new shell but never the Mac's named windows: it keeps today's non-window path (the phone
  // roster, `?of=desktop` seeding, passive adoption, Return landing, the remote Super tab).
  const windowed = newShell && !readDeviceShell();
  const [chatWindows, setChatWindows] = useState<WindowsState>(initialWindows);
  const chatWindowsRef = useRef(chatWindows);
  chatWindowsRef.current = chatWindows;
  /** `revealTab`, for the actions declared above it. */
  const revealTabRef = useRef<(sid: string) => void>(() => {});
  /** Classic only: the window each restored conversation came from. */
  const classicHomeRef = useRef(new Map<string, string>());
  /** The first roster read seeded the windows; a re-hydrate merges into them. */
  const windowsSeededRef = useRef(false);
  /** The windows are this surface's to save: seeded from the roster, or the owner changed them. */
  const windowsKnownRef = useRef(false);
  /** A new (or emptied last) window asks for a fresh chat tab once its empty panes render. */
  const [freshTabNonce, setFreshTabNonce] = useState(0);
  /** Before a chat lands in the window on screen: if that window is empty, a name the owner gave
   *  it goes (chatWindows.ts `freshenWindow`). Assigned beside the drawer rows it reads. */
  const freshenShownIfEmptyRef = useRef<() => void>(() => {});
  /** The 40-tab ceiling was hit: a lasting notice until a tab closes or it is dismissed. */
  const [tabCapNotice, setTabCapNotice] = useState(false);

  // ── A pointer-driven pane switch waits for the click it belongs to ───────────────────
  //
  // The action-focused pane is WIDER (a `flex-basis` bonus, animated over ~240ms). Switching
  // on `mousedown` therefore re-lays out the row while the button is still held down: the
  // element under the cursor slides away, `mouseup` lands on something else, and the browser
  // fires the click on the nearest common ancestor of the two — never on the button that was
  // pressed. So anything clicked in a background pane cost TWO clicks, the first one spent
  // only on widening (owner report 09-13). The press now ARMS the switch and `mouseup`
  // commits it one macrotask later: `click` is dispatched in the same task as `mouseup`, so
  // only a timer is guaranteed to land AFTER the pressed element's own handler has run.
  const armedPaneRef = useRef('');
  const activatePane = useCallback((paneId: string) => {
    if (paneId) setActivePaneId((cur) => (cur === paneId ? cur : paneId));
  }, []);
  const armPane = useCallback((paneId: string) => {
    if (paneId) armedPaneRef.current = paneId;
  }, []);
  useEffect(() => {
    const release = (now: boolean) => {
      const pid = armedPaneRef.current;
      armedPaneRef.current = '';
      if (!pid) return;
      if (now) activatePane(pid);
      else {
        // Whatever made another pane active meanwhile (⌘D right after the click) is newer: it wins.
        const was = activePaneIdRef.current;
        window.setTimeout(() => { if (activePaneIdRef.current === was) activatePane(pid); }, 0);
      }
    };
    // Capture + on the window: a child that stops propagation, or a release that happens
    // outside the host (a selection dragged out of the pane), must still commit the switch.
    const onUp = () => release(false);
    // A native drag (a dragged selection) swallows the `mouseup` and has no click to protect —
    // take the switch immediately rather than leaving it armed for later. A TAB drag is a
    // pointer gesture (tabDrag.ts) and never comes through here.
    const onDragStart = () => release(true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('dragstart', onDragStart, true);
    return () => {
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('dragstart', onDragStart, true);
    };
  }, [activatePane]);
  // Sessions the user minimized OUT of the side-by-side panes (to free terminal space)
  // while the overlay stays open — they live on as live progress chips in the corner dock,
  // restorable with a click. Kept alive in the garage exactly like any backgrounded tab.
  const [minimizedIds, setMinimizedIds] = useState<string[]>([]);
  const minimizedIdsRef = useRef(minimizedIds);
  minimizedIdsRef.current = minimizedIds;
  // The tab drag in flight (tabDrag.ts) — one store per surface, read by the tab strip and the
  // panes' drop overlays. Never React state here: a drag re-renders only what its target
  // touches, never this 4k-line surface.
  const [tabDrag] = useState(createTabDragStore);
  const [, bumpStatus] = useReducer((x: number) => x + 1, 0);
  // The session whose title is being edited inline (double-click on its tab), or ''.
  const [renamingId, setRenamingId] = useState('');
  // The header "＋ New ▾" split-button's dropdown (pick Agent vs Terminal) is open.
  // Click-driven (NOT hover): opening it via the caret keeps it open until you pick an
  // item, click outside, or press Esc — the old mouse-leave close fired the instant the
  // cursor crossed the gap between caret and menu, so the menu was unreachable.
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newSplitRef = useRef<HTMLDivElement>(null);
  // The "Past chats" picker (⌘⇧O, or the header's ◷ button) — every conversation this
  // project has on disk, searchable, resumable. Rendered OUTSIDE `.agent-surface`; see
  // the note at its render site.
  const [historyOpen, setHistoryOpen] = useState(false);
  // Agents (beta) surface preferences (Settings → Agents): feature on/off, restore
  // past tabs, default agent, in-app toggle hotkey. Seeded synchronously from
  // localStorage, then reconciled with the server file on mount, and kept live via
  // the AGENT_SETTINGS_EVENT the Settings page dispatches on save.
  const [agentSettings, setAgentSettings] = useState<AgentSettings>(() => tunnelSettings(readAgentSettings()));
  // Mirrored into a ref for the SAME reason `chatPermissionModeRef` is: `spawn` reads the
  // remembered chat model/effort default, and a settings change can be followed by a spawn in
  // the same tick (the composer's "Set as default" then a ⌘T). Reading through the ref also
  // keeps `spawn`'s identity off `agentSettings`, so editing an unrelated preference doesn't
  // rebuild every callback that closes over it.
  const agentSettingsRef = useRef(agentSettings);
  agentSettingsRef.current = agentSettings;
  // Gates hydration: the restore-past-tabs decision must wait for the server's real
  // value, or a launch could restore tabs the user turned OFF (or skip a restore
  // they left ON) based on a stale localStorage seed.
  const [settingsReady, setSettingsReady] = useState(false);
  // Bottom strip state. Model/effort are PER AGENT and sourced from the Claude CLI:
  //  • modelConfig  — the models the CLI offers + effort levels + the user's defaults.
  //  • sessionModel — a session's CURRENT model alias (read from its transcript, keyed by
  //    session id), so the picker shows what each agent is really running.
  //  • sessionEffort — the effort we last set on a session (the CLI doesn't record it in the
  //    transcript, so we track our own `/effort` changes; defaults to the CLI default).
  const modelConfig = useAgentModelConfig().data ?? FALLBACK_MODEL_CONFIG;
  const [sessionModel, setSessionModel] = useState<Record<string, string>>({});
  const [sessionEffort, setSessionEffort] = useState<Record<string, string>>({});

  // What a session's model/effort ACTUALLY are right now, in the same authority order the
  // pane's own props use (see the `<ChatPaneHost>` render): an explicit picker choice for this
  // tab first, then whatever the CLI reported at `system:init`. `||`, not `??` — both start as
  // EMPTY STRINGS until the init frame lands, and '' must fall through to the next source
  // rather than being passed on as a model name.
  //
  // Extracted because every respawn path needs it: without these, a resume or a mode switch
  // silently dropped the session's model and effort back to the CLI defaults (a pre-existing
  // defect in `resumeChatSession`, fixed by using them).
  const modelForSession = useCallback((s: ChatSession) => sessionModel[s.id] || s.model, [sessionModel]);
  const effortForSession = useCallback((s: ChatSession) => sessionEffort[s.id] || s.effort, [sessionEffort]);
  // For a restart that waits for the turn's end: the level picked by then, not when it was queued.
  const effortForSessionRef = useRef(effortForSession);
  effortForSessionRef.current = effortForSession;

  // ── Agent screen (Settings → Agents): Chat (the default) vs Terminal (legacy) — a SWAP,
  // not a superset. `chatView` picks which surface a Claude session opens as, and the chosen
  // one takes over EVERY entry point (＋ New, ⌘T/⌘D, empty state, tab restore/resume, Sleep /
  // brain-resolve / delegate spawns): chat mode never opens a terminal Claude, terminal
  // mode never opens a chat. Plain shells (⌃`) are orthogonal and stay available in both.
  // Chat additionally needs the claude CLI; already-running sessions keep their surface —
  // the preference applies to sessions opened (or resumed) from then on.
  const chatMode = !!agentSettings.chatView && !!caps?.claudeCli;
  // Typed SessionKind (not the narrower 'agent' | 'chat') so it shares a type with the
  // hydrate/resume/automation-tab call sites that need to fold in the THIRD case —
  // 'automation' is a DISPLAY kind, decoupled from which surface actually resumes the
  // conversation (see agentSession.ts's SessionKind doc), so this computation's VALUE never
  // changes: every consumer below (past-chat resume, Sleep, brain-resolve, ⌘T/⌘D, …) keeps
  // spawning exactly the agent/chat surface it always has.
  const claudeKind: SessionKind = chatMode ? 'chat' : 'agent';
  // Can a Claude session of the CHOSEN surface spawn at all? (Terminal Claude needs
  // node-pty + the CLI; Chat needs only the CLI.)
  const claudeReady = chatMode || !!(caps?.embeddedTerminal && caps?.claudeCli);
  // The FULL spawn guard (desktop + CLI + the chosen surface + switched on), shared with the
  // onboarding hand-off through `agentCanSpawn` so "Start with Claude" asks exactly what this
  // surface will. `claudeReady` alone stays where only the surface half is the question.
  const canSpawn = agentCanSpawn({
    desktop: !!caps?.desktop,
    claudeCli: !!caps?.claudeCli,
    chatView: !!agentSettings.chatView,
    embeddedTerminal: !!caps?.embeddedTerminal,
    enabled: !!agentSettings.enabled,
  });

  const sessions = useRef<Map<string, Session | ChatSession>>(new Map());
  // Window control (`dreamcontext window …`, windowVerbs.ts): the deps for one calling chat,
  // rebuilt every render so a verb always acts on the CURRENT layout. Assigned further down,
  // once every action it lends exists; `spawn` hands each chat a handler that reads it.
  const windowDepsRef = useRef<(self: string) => WindowVerbDeps | null>(() => null);

  // ── The project's Super Agent (task chat-gets-a-super-agent-mode…, plan-r7 D5, D9, D16-D18) ──
  //
  // `superState` is the server's record (pushed as `super_state` down the Super Agent's own
  // socket after every write, read once with GET after a reload); `superView` is which screen
  // this window shows. They differ only while a flight runs: the view switches when the DOM
  // does, the record when the server answers. The Super Agent's session is an ordinary chat
  // session in `sessionList` (mode `super`) that is NEVER a tab: no pane holds it, the roster
  // never saves it, the restore never places it, the reconcile never adopts it (D9's one
  // predicate, `isSuperSession`). While handed over it is homed into the centre slot.
  //
  // The record itself lives in the keyed store (super/superRecordStore.ts, vault + superId); the
  // view state below stays ONE copy, bound to `activeSuperId` (`'main'`, or `m:<slug>` while a
  // member's stage is up, plan-r10 1). `superState` is this render's copy of the ACTIVE super's
  // record: the store's listener sets it inside the writer's own call, so a write renders in the
  // same update a state setter's would. Every super's record stays in the store whichever one
  // shows: switching never drops a record and never kills a chat.
  const [activeSuperId, setActiveSuperIdState] = useState<SuperId>(MAIN_SUPER);
  const activeSuperIdRef = useRef<SuperId>(activeSuperId);
  activeSuperIdRef.current = activeSuperId;
  /** This pane in the record store: its unmount drops only the records it wrote. */
  const [superPane] = useState<object>(() => ({}));
  // Null on the first render, as before: a record still held by a pane this one replaces dies in
  // that pane's unmount, and the effect below reads what is left once this pane is committed.
  const [superState, setSuperStateView] = useState<SuperStateView | null>(null);
  /** Set by the unmount: a server answer landing after it writes nothing (a state setter's no-op
   *  on an unmounted component), so no key outlives its pane. */
  const superPaneGoneRef = useRef(false);
  /** Write one super's record (any super: a member's push lands while main shows, and back). */
  const setSuperRecordFor = useCallback((superId: SuperId, next: SuperRecordUpdate) => {
    if (superPaneGoneRef.current) return;
    writeSuperRecord(vault, superId, next, superPane);
  }, [vault, superPane]);
  const setSuperState = useCallback((next: SuperRecordUpdate) => {
    setSuperRecordFor(activeSuperIdRef.current, next);
  }, [setSuperRecordFor]);
  /** Main's record, whichever super shows (the hand-over, the first paint, the remote stage). */
  const setMainSuperState = useCallback((next: SuperRecordUpdate) => {
    setSuperRecordFor(MAIN_SUPER, next);
  }, [setSuperRecordFor]);
  useEffect(() => {
    superPaneGoneRef.current = false;
    let seen = readSuperRecord(vault, activeSuperId);
    setSuperStateView(seen);
    const off = subscribeSuperRecords(() => {
      const now = readSuperRecord(vault, activeSuperId);
      if (now === seen) return;
      seen = now;
      setSuperStateView(now);
    });
    return off;
  }, [vault, activeSuperId]);
  // The pane's death drops every record it wrote (main's and every member's): only on unmount or a
  // vault change, never on a switch between supers.
  useEffect(() => {
    superPaneGoneRef.current = false;
    return () => { superPaneGoneRef.current = true; dropSuperRecords(vault, superPane); };
  }, [vault, superPane]);
  /** Every super's record this window holds for the project (main + members). */
  const vaultSupers = useVaultSuperRecords(vault);
  const vaultSupersRef = useRef(vaultSupers);
  vaultSupersRef.current = vaultSupers;
  /** D12: the tool a Super's conversation lives in, for the start rule: a pick in this window
   *  first, then its record's (the server reads its tab map), null when it has no conversation
   *  yet (its saved default decides). */
  const superLivesOn = useCallback((session: string, superId: SuperId, fresh: boolean): string | null => {
    const bound = chatToolFor(session);
    if (bound) return bound;
    if (fresh) return null;
    const rec = vaultSupersRef.current.find((r) => r.superId === superId)?.record;
    // Absent = no conversation known yet (superTypes.ts): the saved default decides, as on the server.
    return rec && rec.session === session && typeof rec.tool === 'string' ? rec.tool : null;
  }, []);
  /** Main's record, for what stays main's whichever stage shows. */
  const mainSuperState = useMemo(() => vaultSupers.find((r) => r.superId === MAIN_SUPER)?.record ?? null, [vaultSupers]);
  /** Every super's children as ONE record view (which chats are some super's, D16): the marks,
   *  the homes, the ended tabs and the lean spawn read it, never only the active super's. */
  const allSupersView = useMemo(() => unionSuperView(vaultSupers), [vaultSupers]);
  const allSupersRef = useRef(allSupersView);
  allSupersRef.current = allSupersView;
  const superStateRef = useRef(superState);
  /** Delegated children being opened right now, before the server's record names them: their
   *  lean MCP set (orchestration plan r5 D14). Read by `spawn` with the record. */
  const leanOpeningRef = useRef<Map<string, string[]>>(new Map());
  superStateRef.current = superState;
  /** The project's super record has been read (or there is none to read here): until then a
   *  chat's question alarm waits, since it may be a child's (super/childAlarm.ts). */
  const superKnownRef = useRef(false);
  /** The owner's layout edits not yet echoed by the server (F3): re-applied over every push. */
  const pendingPatchesRef = useRef<LayoutPatch[]>([]);
  const withPendingEdits = (st: SuperStateView): SuperStateView => {
    const { state, keep } = withPendingPatches(st, pendingPatchesRef.current);
    pendingPatchesRef.current = keep;
    return state;
  };
  /** Cards the owner closed whose close has not reached the record yet (an exit names them). */
  const pendingCloses = useCallback(() => pendingPatchesRef.current.flatMap((p) => p.closed ?? []), []);
  const [superView, setSuperView] = useState<'panes' | 'super'>('panes');
  /** `hydratedRef` as state: the drawer's window facts wait for it. */
  const [rosterKnown, setRosterKnown] = useState(false);
  const superViewRef = useRef(superView);
  superViewRef.current = superView;
  const [superMotion, setSuperMotion] = useState<'idle' | 'running'>('idle');
  const [superPending, setSuperPending] = useState<ReadonlySet<string>>(() => new Set());
  const [superBusy, setSuperBusy] = useState(false);
  const superBusyRef = useRef(false);
  const [superWidth, setSuperWidth] = useState(0);
  const [superSlotEpoch, bumpSuperSlots] = useReducer((x: number) => x + 1, 0);
  // ── The Super dock (owner 2026-10-25): the pill and window on every other screen ──
  // `superKnown` mirrors `superKnownRef` for rendering: until the record is read the corner draws
  // nothing on desktop, so a reload never paints the old stack before the pill.
  const [superKnown, setSuperKnown] = useState(false);
  const [superDockOpen, setSuperDockOpen] = useState(false);
  // The member the dock window was opened on from a page (plan tahta-uye-sohbet M2): outside the
  // Chat screen the active super is main, except this held member while the window is open.
  const [dockMemberHold, setDockMemberHold] = useState<SuperId | null>(null);
  const dockMemberHoldRef = useRef<SuperId | null>(dockMemberHold);
  dockMemberHoldRef.current = dockMemberHold;
  // The dock's slot is a callback ref: a new element re-runs the placement (like superSlotEpoch).
  const [dockSlotEpoch, bumpDockSlot] = useReducer((x: number) => x + 1, 0);
  const dockSlotRef = useRef<HTMLDivElement | null>(null);
  const setDockSlot = useCallback((el: HTMLDivElement | null) => {
    if (dockSlotRef.current === el) return;
    dockSlotRef.current = el;
    bumpDockSlot();
  }, []);
  const superDockPillRef = useRef<HTMLButtonElement | null>(null);
  // The stage's own "show this child beside the agenda", written by SuperSurface every render.
  const stageShowChild = useRef<StageShowChild | null>(null);
  // The page (Yön 2) shows a job in its own window-local tab, never through the server's view:
  // SuperSurface reports the child it shows there (null = none; the whole value null = not the
  // page), and that child is the one homed in the shown slot; a job tab's (`write`) gets a composer.
  const [pageShown, setPageShown] = useState<{ cid: string | null; write: boolean } | null>(null);
  const onPageShown = useCallback((next: { cid: string | null; write: boolean } | null) => {
    setPageShown((prev) => (prev === null ? next === null : next !== null && prev.cid === next.cid && prev.write === next.write) ? prev : next);
  }, []);
  // Read by every chat `spawn` creates, so a respawned Super Agent (an account switch, a
  // resume) keeps its wiring: the handlers are refs, rebuilt every render below.
  // `superId`: the super the frame is for (absent = main), on the frame or in its args.
  const superCommandRef = useRef<(cmd: { verb: string; args: Record<string, unknown>; superId?: SuperId }) =>
    Promise<{ ok: true; result?: unknown } | { ok: false; error: string }>>(async () => ({ ok: false, error: 'no_window' }));
  /** `superId`: whose chat the push came down (a member's Super chat is bound to its member). */
  const superSignalRef = useRef<(signal: SuperSignal, superId: SuperId) => void>(() => {});
  const superWindowGuardRef = useRef<(cs: ChatSession, verb: string, args: Record<string, unknown>) => string | null>(() => null);
  const superLeaseRef = useRef<{ typed: () => void; dispose: () => void } | null>(null);
  // Children this window just opened for a `delegate`, by pin id → until when they stay marked
  // without the record naming them (`childMarks`, D16): quiet from the first frame, not only once
  // the server's `super_state` push lands.
  const [superDelegated, setSuperDelegated] = useState<ReadonlyMap<string, number>>(() => new Map());
  // Every session has ONE home (super/sessionHome.ts): in the new shell a chat window draws only
  // its own. A view: the roster, the panes and the transcripts keep every session.
  // Every super's (main's and each member's): a member's child is homed in the stage too. The
  // window holds a member's record only once it opens that member, so the server's list of what
  // every member Super holds joins in: a restored tab of a member's helper is never a chat-window
  // tab (field 2026-11-18, a global member's helper after a reload).
  const memberHeldPolled = useMemberHeldSessions(scopedApi, vault, !!caps?.desktop && !isMacPhoneSurface());
  // The same list as the roster read brought it, set in the batch that restores the tabs: until
  // the poll first answers (a reopen whose server is still reconnecting) it is the only one there
  // is, and without it every restored member helper drew in a chat window (field 2026-11-29).
  const [rosterHeld, setRosterHeld] = useState<readonly string[]>(NO_HELD_IDS);
  const memberHeld = heldUntilPolled(memberHeldPolled, rosterHeld);
  const superOwned = useMemo(() => {
    const ids = superOwnedIds(null, superDelegated);
    for (const r of vaultSupers) for (const id of superOwnedIds(r.record)) ids.add(id);
    for (const id of memberHeld) ids.add(id);
    return ids;
  }, [vaultSupers, superDelegated, memberHeld]);
  const superOwnedRef = useRef(superOwned);
  superOwnedRef.current = superOwned;
  const inChatWindow = useCallback((m: { mode?: string; claudeId?: string }) => (
    !windowed || sessionHome(m, superOwnedRef.current, superStateRef.current?.session) === 'chat'
  ), [windowed]);
  /** An ended Super session's transcript, shown in the chat area (a member opens its own stage). */
  const [superPeek, setSuperPeek] = useState<{ kind: 'transcript'; claudeId: string; title: string } | null>(null);
  const superPeekRef = useRef(false);
  superPeekRef.current = !!superPeek;
  /** The member stage's task strip (plan-r10 1c): the task a face click or "Görevleri" put on top. */
  const [memberTask, setMemberTask] = useState<string | null>(null);
  const memberTaskRef = useRef(memberTask);
  memberTaskRef.current = memberTask;
  /** The phone's member view (plan-r10 AC9): its Super's session, read from its transcript. */
  const [phoneMember, setPhoneMember] = useState<{ slug: string; session: string } | null>(null);
  /** The member mirror the phone is opening (or holds): while it stands the tab shows, not the view. */
  const [phoneMirror, setPhoneMirror] = useState<{ slug: string; session: string; at: number } | null>(null);
  /** Member Super sessions the phone opened as a mirror, to the member's slug: the "taken back"
   *  cleanup spares them, and the tab names the member (head, placeholder), never main. */
  const memberMirrorsRef = useRef<Map<string, string>>(new Map());
  /** Member mirrors opened at the tap whose wake has not answered yet (never swept meanwhile). */
  const wakingMirrorsRef = useRef<Set<string>>(new Set());
  /** Why the member on the stage could not be opened (its approval card, off, gone), or null. */
  const [memberRefusal, setMemberRefusal] = useState<{ slug: string; refusal: MemberRefusal } | null>(null);
  // A refused member's own record as it stands (an off member keeps one): its cards' layout only.
  const [memberSaved, setMemberSaved] = useState<{ slug: string; state: SuperStateView | null } | null>(null);
  // The owner's gestures on a refused member's placeholder stage (view only, never posted).
  const [placeholderPatches, setPlaceholderPatches] = useState<{ slug: string; patches: LayoutPatch[] }>({ slug: '', patches: [] });
  /** Show another super's stage: the view state stays one copy, re-bound to it (its pending edits
   *  were the old super's and go). The record view moves in the same batch, so no frame draws the
   *  new super's head over the old one's record. Every chat stays as it is. */
  const setActiveSuperId = useCallback((id: SuperId) => {
    if (activeSuperIdRef.current === id) return;
    pendingPatchesRef.current = [];
    // A refused member's local gestures belong to that stage only (a retry of its open keeps them).
    setPlaceholderPatches({ slug: '', patches: [] });
    activeSuperIdRef.current = id;
    setActiveSuperIdState(id);
    // The ref too, at once: the same handler reads it next (the Super row's plan, the chat row's
    // plan), and a render has not reassigned it yet (end review M1/M3).
    const next = readSuperRecord(vault, id);
    superStateRef.current = next;
    setSuperStateView(next);
    if (id === MAIN_SUPER) { setMemberTask(null); setMemberRefusal(null); setPhoneMember(null); setPhoneMirror(null); }
  }, [vault]);
  /** The rule's door for a pick: a Super session opens in the Super window, never as a tab. */
  const openInSuperWindowRef = useRef<(past: { id: string; title?: string }) => boolean>(() => false);
  /** A History pick: the chat opens in its own window and the chat area comes forward. */
  const openPickedPastRef = useRef<(past: PastSession) => void>(() => {});
  /** The pick waiting for the window just opened for it to be on screen (empty panes). */
  const [pickIntoWindow, setPickIntoWindow] = useState<{ past: PastSession; nonce: number } | null>(null);
  // The owner's hand-over actions in order: a result belonging to one already reversed is dropped.
  const superGenRef = useRef(actionGeneration());

  // Dispose every session when this surface unmounts.
  //
  // Until projects became chips this was unnecessary — the surface was mounted once, at the
  // app root, and outlived everything, so the only way to end a session was to close it
  // explicitly (`closeSessionById` and the chat resume/hand-off paths). A `ProjectInstance`
  // can now be torn down under the user: closing a chip, and the ceiling rule evicting the
  // oldest idle project into a cold chip. Without this, that teardown leaks the PTY, the
  // WebSocket, the xterm, the theme `MutationObserver` and the per-session
  // `AGENT_SETTINGS_EVENT` listener — and leaves an orphaned `claude` process on the machine.
  //
  // This is the cleanup for an unmount somebody ELSE decided on; nothing here ever decides to
  // unmount an instance. Empty deps so it runs on unmount ONLY, never on a re-render.
  // `dispose()` is internally try/caught per teardown step, but wrap per SESSION too so one
  // throw cannot abort the loop and strand the rest.
  const mountedRef = useRef(false);
  useEffect(() => { mountedRef.current = true; return () => {
    mountedRef.current = false;
    // The waiting Super chat is in no roster: what he sent in it is kept, and written now, while the
    // sessions the roster reads are still here (the debounced save dies with this surface).
    let memberSent = false;
    for (const waiting of memberHeldRef.current.values()) {
      if (!waiting.getModel().queued.length) {
        // As main's below: a send still waiting on its upload is refused, its words stay a draft.
        setTimeout(() => { if (!mountedRef.current) waiting.takeQueued(); }, 0);
        continue;
      }
      memberSent = true;
      keepWaitingAsDraft(waiting, vault);
    }
    if (memberSent) saveRosterRef.current();
    const held = heldChatRef.current;
    if (held?.getModel().queued.length) {
      heldChatRef.current = null;
      keepWaitingAsDraft(held, vault);
      saveRosterRef.current();
    } else if (held) {
      // Nothing sent yet: a send still waiting on its upload is refused, so its words stay in the
      // kept draft. A tick later, so StrictMode's second mount keeps the chat it shows.
      setTimeout(() => { if (!mountedRef.current) held.takeQueued(); }, 0);
    }
    sessions.current.forEach((s) => { try { s.dispose(); } catch { /* best-effort */ } });
    sessions.current.clear();
  }; }, []);
  // ── The remembered chat permission mode — PER VAULT, not part of `agentSettings` ────
  //
  // Everything in `agentSettings` is a surface preference that is genuinely the same in every
  // project. This one decides whether an agent auto-approves everything it is asked to do,
  // against ONE project's files and ONE project's git, so it is stored per vault and its
  // change notification rides this instance's bus (see `lib/agentSettings.ts`'s split note).
  // On `window` — which is where it lived while a project meant a whole OS window — flipping
  // bypass while looking at project A would rewrite the remembered default for every other
  // live project, and every session they spawned afterwards would run auto-approved in a
  // project the user never opted in for.
  //
  // `vault` is fixed for the life of this mount (`ProjectInstance` reads it once and never
  // changes it), so seeding from storage in the initializer is the whole read path.
  const [chatPermissionMode, setChatPermissionMode] = useState<ChatPermissionMode>(
    () => readChatPermissionMode(vault),
  );
  // Mirrored into a ref so `spawn` reads the CURRENT value even when called from a closure
  // captured before the change landed in state — see `changeChatPermissionMode` and spawn's
  // chat arm.
  const chatPermissionModeRef = useRef(chatPermissionMode);
  chatPermissionModeRef.current = chatPermissionMode;
  // A Settings page in THIS project changed it. Same instance, same bus — and a Settings page
  // in another chip cannot reach us, which is the point.
  useInstanceEvent<ChatPermissionMode>(CHAT_PERMISSION_MODE_EVENT, (mode) => {
    if (mode) setChatPermissionMode(mode);
  });
  const garageRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  // ── Parking under load: what the window knows and the server cannot ────────────────
  /** When the owner last looked at or typed in each tab (by session id). */
  const ownerTouchRef = useRef(new Map<string, number>());
  /** Decides a park request for one tab; replaced every render (see its assignment). */
  const parkVerdictRef = useRef<(sid: string, req: { focusGraceMs: number; end?: boolean; force?: boolean; overShells?: boolean }) => ParkVerdict>(() => ({ ok: false, error: 'refused' }));
  // True once the saved roster has been fetched (or the fetch failed/was empty). Gates
  // the persist effect so a pre-hydrate render can't PUT [] and clobber the saved names.
  const hydratedRef = useRef(false);
  // The roster PUT below, as the function of the newest render, and its one debounce timer. A
  // saved-draft change (every keystroke) schedules it through these and never through state:
  // what is typed has to reach disk without waiting for a tab change, but a key must not
  // re-render this whole surface to get there (measured: scripts/verify/app-smooth.mjs).
  const saveRosterRef = useRef<() => void>(() => {});
  const rosterSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRosterSave = useCallback(() => {
    if (!hydratedRef.current) return;
    if (rosterSaveTimerRef.current !== null) clearTimeout(rosterSaveTimerRef.current);
    rosterSaveTimerRef.current = setTimeout(() => { rosterSaveTimerRef.current = null; saveRosterRef.current(); }, 400);
  }, []);
  useEffect(() => () => { if (rosterSaveTimerRef.current !== null) clearTimeout(rosterSaveTimerRef.current); }, []);
  // True once a roster GET has answered and its drafts are seeded. Until then a PUT OMITS the
  // map, which the server reads as "keep what is stored": a launch whose GET failed must not
  // overwrite the file's drafts with this run's empty store.
  const draftsLoadedRef = useRef(false);
  useEffect(() => subscribeAnyDrafts(scheduleRosterSave), [scheduleRosterSave]);
  // The roster generation the last GET answered (`baseGeneration` of every PUT). A PUT based on
  // an older one is refused (409 `roster_stale`) and this surface re-hydrates instead.
  const rosterGenRef = useRef<number | undefined>(undefined);
  // Mac mode's phone: the stored tabs the last restore could not judge (the Mac did not answer
  // live-chats), kept on every save so an unreachable Mac never deletes them.
  const unrestoredRef = useRef<SavedMeta[]>([]);
  // Bumped to pull the roster again (a stale PUT, or Mac mode's Return).
  const [rehydrateNonce, setRehydrateNonce] = useState(0);
  /** Bumped when the phone's roster read failed, to read it again. */
  const [rosterRetry, setRosterRetry] = useState(0);
  /** Tabs whose permission mode was picked here, by tab id: `withStoredSettings` leaves it. */
  const pickedBypassRef = useRef(new Set<string>());
  const rehydrateRoster = useCallback(() => {
    hydratedRef.current = false;
    setRehydrateNonce((n) => n + 1);
  }, []);
  // Mac mode ended, whoever pressed Return: Return moved the tabs the phone had open into this
  // project's roster, so it is pulled again and they open beside the tabs already here (a chat
  // the Mac still runs is adopted, not spawned again).
  useEffect(() => {
    if (isMacPhoneSurface()) return;
    window.addEventListener(MAC_MODE_ENDED_EVENT, rehydrateRoster);
    return () => window.removeEventListener(MAC_MODE_ENDED_EVENT, rehydrateRoster);
  }, [rehydrateRoster]);
  // ── The Claude account changed underneath us ───────────────────────────────────────
  //
  // `claude` reads its credentials once, at startup, so signing into a different account
  // leaves every already-running session talking to the API as the OLD one. Chat sessions
  // fix themselves (`armAuthRestart` below respawns each one on the same conversation id the
  // moment it is idle); this strip is how the user finds out that happened, and the only
  // thing a TERMINAL session gets — a live TUI cannot be respawned without throwing away its
  // screen and whatever is half-typed in it, so those are named rather than restarted.
  //
  // `resumeChatRef` exists purely for declaration order: `armAuthRestart` has to be defined
  // before `spawn` (which arms every chat it creates), and `resumeChatSession` is defined
  // after it because it IS a spawn caller. Same latest-value ref idiom as
  // `chatPermissionModeRef` above.
  const resumeChatRef = useRef<
    ((cs: ChatSession, targetBypass?: boolean, targetAccountId?: string, heldTexts?: string[], pick?: { model: string; effort: string }) => ChatSession) | null
  >(null);
  /** The chats the last hand-over skipped because a remote screen holds them (their titles). */
  const [superSkipped, setSuperSkipped] = useState<string[]>([]);
  /** Every chat a remote screen holds, by title: the ones the server skipped (opening there as
   *  the hand-over ran), so the owner sees why they stayed out. */
  const remoteHeldTitles = (skipped: Parameters<typeof remoteSkippedTitles>[0]): string[] => [...new Set(remoteSkippedTitles(skipped))];
  const [authNotice, setAuthNotice] = useState<{
    identity: string; loggedIn: boolean | null; restarted: number;
  } | null>(null);
  /** Record an account change, folding repeats into the one strip. Keyed by IDENTITY rather
   *  than by a counter, so the two detectors that can report the same switch — the chat
   *  socket (instant) and the capabilities poll (≤30s, and the only one a terminal-only user
   *  has) — collapse into a single notice instead of racing to overwrite each other. */
  const noteAuthChange = useCallback((identity: string, loggedIn: boolean | null, restarted: number) => {
    setAuthNotice((prev) => {
      if (!prev || prev.identity !== identity || prev.loggedIn !== loggedIn) {
        return { identity, loggedIn, restarted };
      }
      return restarted ? { ...prev, restarted: prev.restarted + restarted } : prev;
    });
  }, []);

  /**
   * Watch ONE chat session for the account-changed frame and restart it onto the new
   * credentials — the whole point of the feature, and the reason the frame exists.
   *
   * Three refusals, each deliberate:
   *   • BUSY / a card open — a turn in flight was authorized by the old credentials and will
   *     finish on them. Killing it mid-answer to save one turn's attribution is a bad trade,
   *     so the restart waits for the boundary; `subscribe` fires on every applied event, so
   *     the busy→idle edge is what eventually lets it through.
   *   • ALREADY EXITED — the "Session ended" banner already offers Resume, and that resume
   *     picks up the new account for free. Two restart paths for one dead process is one too
   *     many.
   *   • `restart: false` — the server could not confirm a signed-in account (see
   *     claude-auth-watch.ts's `isRestartable`). The user is told; nothing is killed.
   *
   * And one hard stop: NO LONGER REGISTERED. Closing a tab disposes its session, and the
   * socket teardown that follows still flips `busy` to false — which is exactly the "now it
   * is idle, restart it" edge this is watching for. Respawning there would put a live
   * `claude` behind a tab that no longer exists in the roster or in any pane: an invisible,
   * unclosable process. The registry is the authority on whether this session is still
   * something the surface owns.
   */
  const armAuthRestart = useCallback((cs: ChatSession) => {
    let settled = false;
    let noticed = false;
    const stop = () => { settled = true; off(); };
    const off = cs.subscribe(() => {
      if (settled) return;
      if (sessions.current.get(cs.id) !== cs) { stop(); return; }  // closed/replaced — see above
      const changed = cs.getModel().authChanged;
      if (!changed) return;
      if (!noticed) { noticed = true; noteAuthChange(changed.identity, changed.loggedIn, 0); }
      if (!changed.restart || cs.getModel().exited) { stop(); return; }
      if (restartWaits(cs)) return;  // wait for the turn boundary and its background agents
      stop();
      noteAuthChange(changed.identity, changed.loggedIn, 1);
      // The OTHER watcher that restarts through the same mechanism. Traced for the same
      // reason as `armAccountSwitch`: without it a respawn could appear in the trace with no
      // trigger above it, and the two watchers would be indistinguishable after the fact.
      traceRespawn('armAuthRestart', 'armed', {
        from: cs.id, claudeId: cs.claudeId,
        detail: { identity: changed.identity, loggedIn: changed.loggedIn },
      });
      if (!resumeChatRef.current?.(cs)) {
        traceRespawn('armAuthRestart', 'failed', { from: cs.id, claudeId: cs.claudeId, detail: { error: 'resumeChatRef returned nothing' } });
      }
    });
  }, [noteAuthChange]);

  /**
   * The half of AUTO-SWITCH that restarts — the new caller of an EXISTING restart mechanism.
   *
   * What is genuinely reused is the RESTART MECHANISM: `resumeChatSession` plus the server's
   * upgrade handler and its `awaitResumeHandoff`, the guard that closes the transcript-loss
   * race by waiting for the previous holder to let go. What could NOT be reused is the
   * DETECTION path: `armAuthRestart` above watches `authChanged`, which is produced by the
   * single-HOME watcher's fingerprint over `~/.claude.json` — and a switch between two
   * sandboxes never touches that file, so that signal can never fire for this event. Hence a
   * separate frame and this separate arm.
   *
   * THE THREE REFUSALS ARE KEPT VERBATIM from `armAuthRestart`:
   *   • an in-flight turn waits for the TURN BOUNDARY (it was authorized by the account it
   *     started on and will finish there; killing it would discard work to save nothing);
   *   • an EXITED session is left alone;
   *   • a session no longer in the registry is never respawned — a closed tab's teardown also
   *     flips `busy` to false, and respawning there would leave a live `claude` behind a tab
   *     that exists in no pane and no roster.
   *
   * `switched: false` is drawn and nothing else: the turn already went out on the current
   * account, and there is nothing to restart.
   */
  const armAccountSwitch = useCallback((cs: ChatSession) => {
    let settled = false;
    const stop = () => { settled = true; off(); };
    const off = cs.subscribe(() => {
      if (settled) return;
      if (sessions.current.get(cs.id) !== cs) { stop(); return; }   // closed/replaced
      const move = cs.getModel().accountSwitch;
      if (!move) return;
      // Reported only: nothing to restart — but `return`, never `stop()`. A session told
      // "stayed put" or "every account is full" can be told to MOVE a minute later, once the
      // probe that failed answers or a window reopens. Disarming here (as this line did until
      // 2026-10-04) left that later switch announced and never performed: the server held the
      // message for a restart that never came and sent every one after it into the refused
      // account — "You've hit your weekly limit" for thirteen minutes with three accounts free.
      if (!move.switched || !move.accountId) return;
      // ── THE NOTICE IS ALSO CARRIED ONTO THE SESSION THIS RESTART CREATES ──────────────
      //
      // `next.noteAccountSwitch(move)` at the bottom of this callback copies the notice onto
      // the replacement so the switch stays VISIBLE — and that replacement carries its own
      // copy of this very watcher, reading this very field. Without this line the carried
      // notice is indistinguishable from a fresh instruction: the new session restarts itself
      // onto the account it was just spawned on, copies the notice onto ITS replacement, and
      // recurses — synchronously, because `noteAccountSwitch` flushes subscribers rather than
      // coalescing them — until the stack overflows. `fireSubscribers` wraps every subscriber
      // in a try/catch, so the overflow is SWALLOWED: what the user sees is not an error but
      // a tab whose roster entry outlived the session behind it (each frame deleted its
      // session before spawning the next, and the last spawn never landed). That tab draws,
      // reads `starting` (the amber pulse), renders an empty pane — no ChatPane is portaled
      // for a roster id with no session — and cannot be clicked back to life.
      //
      // The test is the SERVER'S OWN RULE, not a flag: it refuses to announce a switch to the
      // account a session is already running on (`choice.accountId === activeAccountId` →
      // `switched: false`), so a `switched: true` notice naming THIS session's account can
      // only be the carried one. `accountId` is `readonly` and fixed at spawn, which is what
      // makes it a truthful answer to "which account am I".
      //
      // `return`, not `stop()`: the notice is inert, but this session is still a candidate for
      // a LATER, genuine switch (its new account can hit a limit too), and disarming here
      // would silently retire the watcher for the rest of the session's life.
      if (move.accountId === cs.accountId) return;                    // already there — carried, not asked for
      if (cs.getModel().exited) { stop(); return; }
      // THE GATE READS THE SERVER'S ANSWER, NOT `busy`. `chatSession.writeUser` sets `busy`
      // optimistically the instant a user frame reaches the socket, so the very message the
      // server is HOLDING makes this session look busy while nothing is running in the CLI —
      // and a gate on `busy` alone would wait for a boundary that can never arrive, leaving a
      // switch announced and never performed. `turnInFlight` is the server's own view: when a
      // turn genuinely IS running (a steer landed mid-turn) we still wait for it, because it
      // was authorized by the old credentials and is allowed to finish on them.
      if (move.turnInFlight && (cs.busy || cs.asking)) return;
      // A background sub-agent dies with this process: the move waits for it (a plain shell
      // does not hold it, `agentWork`). Its end is an applied event, so the agent's
      // notification lets the move through.
      if (cs.agentWork) return;
      stop();
      // The watcher's decision to restart, recorded BEFORE the restart runs — so a trace that
      // ends in an orphan shows whether auto-switch was what triggered the respawn at all.
      traceRespawn('armAccountSwitch', 'armed', {
        from: cs.id, claudeId: cs.claudeId,
        detail: { toAccountId: move.accountId, turnInFlight: move.turnInFlight, hasPendingText: !!move.pendingText, reason: move.reason },
      });
      // The held turns go in AHEAD of anything the old session had queued: the server held
      // them, so they were typed first. Handed to the respawn rather than enqueued after it
      // returns, because that is where the old queue is carried and the order is set.
      const held = move.pendingTexts ?? (move.pendingText ? [move.pendingText] : []);
      const next = resumeChatRef.current?.(cs, undefined, move.accountId, held);
      if (!next) {
        // `resumeChatRef` is assigned on every render, so an empty ref here would mean the
        // restart never ran — after the session was already disposed by nobody. Worth seeing.
        traceRespawn('armAccountSwitch', 'failed', { from: cs.id, claudeId: cs.claudeId, detail: { error: 'resumeChatRef returned nothing' } });
        return;
      }
      // The notice is carried onto the NEW session before anything else. The frame landed on
      // the OLD one, which this restart just disposed — without this the switch would be
      // invisible, which is the one thing this feature promises never to be.
      // …and the reader's dismissal travels with it. The restart waits for the turn boundary,
      // which leaves the card on screen long enough to be closed BEFORE the new session
      // exists; without this the copy lands re-opened and the × the reader pressed is undone
      // by the very restart it was pressed during.
      next.noteAccountSwitch(move, cs.getModel().accountSwitchDismissed);
      // The held turns are resubmitted on the NEW process (by `resumeChatSession`, above), so
      // the user's messages are never lost.
      //
      // ENQUEUED, NOT SENT. `next` was constructed microseconds ago and its WebSocket is still
      // CONNECTING — `writeUser` refuses any frame on a socket that is not OPEN and answers
      // `false`, which nothing here could act on. So `send` DROPPED the resubmit every single
      // time: not a race, a certainty, and the one thing this feature promises never to do.
      // The queue is the mechanism that already knows how to hold a message until the wire can
      // carry it (`maybeFlushQueue` drains on the open edge), and it holds it VISIBLY — if the
      // new socket never opens at all, the text is a row the user can still read and resend
      // rather than something that vanished between two processes.
    });
  }, []);

  /**
   * Auto-title: the chat's OWN agent names its tab (Settings → Agents → auto-name tabs).
   *
   * First, out of band: the server derives a name from the owner's first message and sends it
   * (`cs.offeredTitle`); a still-default tab takes it at once, so no tab sits at "Chat N" and no
   * turn is spent asking the agent (the old Stop-hook ask cost a full-context turn in 37% of
   * sessions, measured 2026-11-12).
   *
   * The agent writes a `title` dream-view block (`chatViewSpec.ts`) once it understands what
   * the work is about, and again when the subject genuinely moves — it is the one reader that
   * knows, which is why this replaced the Haiku side-call that guessed from the first message.
   *
   * Only LIVE items are read, never `conv.history`: a resumed chat replays its old answers
   * there, and re-applying a title from yesterday's transcript would fight the roster's own
   * record of it. Each finished text item is read once; the last `title` in it wins.
   *
   * The rename lands only on a tab that still carries its default "Agent N"/"Chat N" name or a
   * name this agent set (`titleByAgent`). A user rename clears that flag, so their choice
   * wins for good; a tab opened under a purpose-given name (a Develop task, Sleep) keeps it.
   * The preference is read at APPLY time, so flipping it off stops renames immediately.
   */
  const armAgentTitle = useCallback((cs: ChatSession) => {
    const read = new Set<string>();
    let offerTaken = false;
    const off = cs.subscribe(() => {
      if (sessions.current.get(cs.id) !== cs) { off(); return; }  // closed/replaced
      // The server's name from the owner's first message (chat-tab-title-nudge.ts): no turn is
      // spent on it. Taken only by a tab still named "Chat N"/"Agent N" — never over a name the
      // user, a purpose or the agent gave — and marked the agent's, so its own `title` block
      // still renames the tab later.
      if (!offerTaken && cs.offeredTitle) {
        offerTaken = true;
        const offered = cleanTabTitle(cs.offeredTitle);
        const s = agentSettingsRef.current;
        if (offered && s.enabled && s.autoTitle) {
          setSessionList((prev) => {
            let changed = false;
            const out = prev.map((m) => {
              if (m.id !== cs.id || m.dormant || !DEFAULT_TAB_TITLE_RE.test(m.title)) return m;
              changed = true;
              return { ...m, title: offered, titleByAgent: true };
            });
            return changed ? out : prev;
          });
        }
      }
      const items = cs.getModel().items;
      let title: string | null = null;
      // Newest first, stopping at the first item already read: text blocks finish in order,
      // so everything before it has been read too — a streamed token costs O(1), not O(n).
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        if (read.has(it.id)) break;
        if (it.kind !== 'text' || !it.done) continue;
        read.add(it.id);
        if (title !== null || !it.text.includes('dream-view')) continue;
        const views = parseChatActions(it.text).views;
        for (let v = views.length - 1; v >= 0; v--) {
          const view = views[v];
          if (view.type === 'title') { title = view.text; break; }
        }
      }
      if (!title) return;
      const s = agentSettingsRef.current;
      if (!s.enabled || !s.autoTitle) return;
      const next = title;
      setSessionList((prev) => {
        let changed = false;
        const out = prev.map((m) => {
          if (m.id !== cs.id || m.dormant || m.title === next) return m;
          if (!m.titleByAgent && !DEFAULT_TAB_TITLE_RE.test(m.title)) return m;
          changed = true;
          return { ...m, title: next, titleByAgent: true };
        });
        return changed ? out : prev;
      });
    });
  }, []);

  const started = sessionList.length > 0;
  // What a chat window draws: only the tabs that live there (classic: every pane, as ever).
  const shownPanes = useMemo(() => {
    if (!windowed) return panes;
    const metaOf = new Map(sessionList.map((m) => [m.id, m] as const));
    return chatWindowPanes(panes, (id) => inChatWindow(metaOf.get(id) ?? {}));
    // `superOwned` is what `inChatWindow` reads through its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowed, panes, sessionList, superOwned, inChatWindow]);
  const shownPanesRef = useRef(shownPanes);
  shownPanesRef.current = shownPanes;
  // The action-focused pane (falls back to the first pane when the stored id is stale). The shown
  // panes: ⌘W, a drop or an injected line must never reach a tab the window does not draw.
  const activePane = shownPanes.find((p) => p.id === activePaneId) ?? shownPanes[0];
  const panesRowRef = useRef<HTMLDivElement>(null);
  const glideRef = useRef<HTMLDivElement>(null);
  usePaneFocusGlide(panesRowRef, glideRef, activePane?.id, panes.length);
  const focusedSessionId = activePane?.active ?? '';
  // Side by side, ONE right panel for the window (owner 2026-12-26: two chats that both show
  // something cut the screen in four). It stands right of the chats, in this element.
  const [panelDock, setPanelDock] = useState<HTMLDivElement | null>(null);
  const [withPanel, setWithPanel] = useState<ReadonlySet<string>>(() => new Set());
  const onHasPanel = useCallback((sid: string, has: boolean) => {
    setWithPanel((cur) => {
      if (cur.has(sid) === has) return cur;
      const next = new Set(cur);
      if (has) next.add(sid); else next.delete(sid);
      return next;
    });
  }, []);
  const sideBySide = windowed && shownPanes.length > 1;
  const panelSidRef = useRef('');
  const panelSid = sideBySide ? panelOwner(shownPanes.map((p) => p.active), focusedSessionId, panelSidRef.current, (sid) => withPanel.has(sid)) : '';
  useEffect(() => { panelSidRef.current = panelSid; }, [panelSid]);

  // ── Capabilities (fetched on mount; re-fetched after an in-app install so a
  //    freshly-installed prerequisite flips to ready without an app relaunch) ────
  /** The server has answered the capabilities (or refused): until then `caps` may be the kept copy. */
  const capsLiveRef = useRef(false);
  const refreshCaps = useCallback(async (): Promise<Capabilities | null> => {
    // The same answer keeps the same object: the kept copy drawn first is replaced by the live
    // answer, and an effect keyed on `caps` must not restart for it (masaustu-super-anlik: the
    // roster read was cancelled and asked again, a whole extra round trip on a busy server).
    try {
      const raw = await api.get<Capabilities>('/agent/capabilities'); keep(CAPS_KEPT_KEY, raw); const c = tunnelCaps(raw);
      setCaps((prev) => (prev && JSON.stringify(prev) === JSON.stringify(c) ? prev : c)); setCapsError(false); capsLiveRef.current = true; return c;
    }
    catch { capsLiveRef.current = true; setCapsError(true); return null; }
  }, []);
  // A failed read is asked again on its own, slower each time, never given up (owner
  // 2026-12-09: a starved Mac or a reaped tunnel ended in a bare "Agent unavailable" after a
  // long wait). While a kept copy is drawn the failure shows nothing: the chats stay usable.
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const go = (attempt: number) => {
      void refreshCaps().then((c) => {
        if (stopped || c) return;
        timer = window.setTimeout(() => go(attempt + 1), Math.min(30_000, 2000 * 2 ** attempt));
      });
    };
    go(0);
    return () => { stopped = true; if (timer !== undefined) window.clearTimeout(timer); };
  }, [refreshCaps]);

  // The SLOW, universal half of account-change detection. `caps` above is fetched once at
  // mount, so it can never notice a switch; this is the app-wide 30s query (already mounted
  // by the header's sleep tracker, so it costs no extra request) read purely for its epoch.
  //
  // The chat socket beats it by ~30s and is what actually drives the restarts. This exists
  // for the case the socket cannot cover: a user with no chat session open at all — a
  // terminal-only user, or one sitting on the empty surface — who otherwise would get no
  // signal that their terminals are now running as the wrong account.
  //
  // Compares the EPOCH, not the email: an unknown probe carries no email either, so a
  // string diff would read "probe recovered" as an account switch. The epoch only ever
  // advances on a confirmed change (claude-auth-watch.ts).
  const { data: polledCaps } = useAgentCapabilities();
  const agentTools = useAgentTools().data;
  const agentToolsRef = useRef(agentTools);
  agentToolsRef.current = agentTools?.length ? agentTools : undefined;
  const authEpochRef = useRef<number | null>(null);
  useEffect(() => {
    const auth = polledCaps?.claudeAuth;
    if (typeof auth?.epoch !== 'number') return;
    const seen = authEpochRef.current;
    authEpochRef.current = auth.epoch;
    // First reading BASELINES. Without this, simply opening the app after having switched
    // accounts at some point in the server's life would announce a switch that is old news.
    if (seen === null || auth.epoch <= seen) return;
    noteAuthChange([auth.email, auth.subscription].filter(Boolean).join(' · '), auth.loggedIn, 0);
  }, [polledCaps, noteAuthChange]);

  // ── Agent-surface settings: load the server-persisted prefs once, then track
  //    live changes the Settings page broadcasts (no reload needed). ──
  // Deliberately on `window`: what remains in this blob (surface on/off, restore-tabs,
  // renderer, hotkey, Chat-vs-Terminal) is genuinely app-global and mirrored to
  // ~/.dreamcontext/agent-ui.json, so EVERY live project should re-apply a change at once.
  // The one field that was not — `chatPermissionMode` — has left this blob entirely.
  useEffect(() => {
    let cancelled = false;
    void initAgentSettingsFromServer().then((s) => {
      if (cancelled) return;
      setAgentSettings(tunnelSettings(s));
      setSettingsReady(true);
    });
    // This window's own writes AND every other window's (see `onAgentSettings`).
    const off = onAgentSettings((s) => setAgentSettings(tunnelSettings(s)));
    return () => { cancelled = true; off(); };
  }, []);

  // ── Roster persistence (per-vault, server-side) ──────────────────────────────
  // Hydrate ONCE after caps: pull the saved roster and, if the live list is still
  // empty, restore its entries as DORMANT tabs (names only, NO PTY) in a single pane.
  // Spawning a real session is deferred to an explicit Resume click — we never auto-spawn
  // claude on launch. hydratedRef flips true on success, empty, OR failure so the persist
  // effect below can start (and never runs before this completes → never clobbers []).
  // Gated on `settingsReady` so the restore-past-tabs preference is the real server value:
  // if the user turned "Reopen past tabs" OFF, we mark hydrated and skip the restore
  // entirely (a clean start), while still enabling the persist effect below.
  // A machine where Chat cannot restore at all (no claude CLI, Terminal chosen without node-pty):
  // the restore below never runs, so the page held under the window's first Chat
  // (useCoveredPageHold.ts) is told at once that no Chat comes.
  useEffect(() => {
    if (!isActive) return;
    if (capsError && !caps) { markChatRestoreDone(false); return; }
    if (caps === null || !settingsReady) return;
    if (!(caps.embeddedTerminal || (caps.claudeCli && agentSettings.chatView))) markChatRestoreDone(false);
  }, [isActive, caps, capsError, settingsReady, agentSettings.chatView]);

  // What the restore below is keyed on: whether a tab can restore here, never the capabilities
  // object, whose live answer replacing the kept one would cancel a roster read in flight.
  const chatRestorable = !!(caps?.embeddedTerminal || (caps?.claudeCli && agentSettings.chatView));
  useEffect(() => {
    // Chat needs only the claude CLI, not node-pty (agent-terminal.ts's `embeddedTerminal`
    // gate) — a saved chat tab must still restore on a node-pty-broken machine, so this gate
    // matches the same loosened predicate the body/menu/empty-state gates below use. Gated on
    // `agentSettings.chatView` too: someone who switched to Terminal (legacy) must mean
    // claudeCli alone can NEVER widen this gate — otherwise a terminal user on a pty-broken
    // machine would get agent tabs auto-restored into doomed WS connections instead of the
    // setup checklist.
    if (hydratedRef.current || !chatRestorable || !settingsReady) return;
    let cancelled = false;
    let retry: number | undefined;
    (async () => {
      let rosterUnread = false;
      let answered = false;
      try {
        const res = await scopedApi.get<SavedSurface>('/agent/sessions');
        answered = true;
        if (!cancelled) rosterGenRef.current = generationOf(res);
        // The phone keeps its own rule (no poll either): a member mirror it opens is its tab.
        if (!cancelled && !isMacPhoneSurface()) setRosterHeld(readMemberHeld(res));
        // Saved drafts come back REGARDLESS of "Reopen past tabs", like the permission mode: a
        // draft is text the user wrote, keyed by conversation and never by tab, so a chat
        // reopened later from Past chats (or the Super Agent) finds it waiting — and every PUT
        // sends the whole map back, so a tab that is not open does not drop them from disk.
        if (!cancelled) { seedAllDrafts(vault, res.drafts); draftsLoadedRef.current = true; }
        // The remembered permission mode is restored REGARDLESS of "Reopen past tabs": it is a
        // preference about how the next chat opens, not a tab. localStorage cannot carry it —
        // the desktop app picks a fresh loopback port every launch, so the origin (and the
        // store) is new every time, and a mode chosen yesterday was silently back on `auto`
        // this morning. The ref moves with the state because `spawn` reads the ref.
        if (!cancelled && res.chatPermissionMode === 'bypass') {
          chatPermissionModeRef.current = 'bypass';
          setChatPermissionMode('bypass');
          // Mirror into this origin's store too, so the surfaces that read it directly
          // (and any second mount) agree with what the server just told us. `bus` delivery
          // is harmless here — our own listener sets the same value we just set.
          writeChatPermissionMode(bus, vault, 'bypass');
        }
        // Everything below restores TABS, which the preference does gate.
        if (!agentSettings.restoreTabs) return;
        // The project's named chat windows (D8): seeded once, from the first read. A server from
        // before windows sends none: one window, as before.
        const savedWindows = Array.isArray(res.windows) && res.windows.length ? res.windows : undefined;
        const firstSeed = !cancelled && !windowsSeededRef.current;
        // A re-hydrate (a 409): the windows' order on disk wins, or the next save writes the old
        // one back over a drag made while this surface was not looking.
        if (!firstSeed && !cancelled && windowed && savedWindows) {
          const adopted = adoptWindowOrder(chatWindowsRef.current, savedWindows);
          chatWindowsRef.current = adopted;
          setChatWindows(adopted);
        }
        // Terminals are never remembered — drop any shell entry, plus any legacy roster
        // row still named "Terminal N" (a stale shell saved before we stopped persisting
        // them; auto-title only ever renames AGENTS, so that default name is a reliable
        // shell marker). What's left is agents + chats.
        // An ended super child is not a tab any more (superRestore.ts).
        const stored = Array.isArray(res.sessions)
          ? res.sessions.filter((m) => m.kind !== 'shell' && !/^Terminal \d+$/.test((m.title ?? '').trim()) && superRestorePlan(m.superHold) !== 'drop')
          : [];
        // Mac mode's phone brings back only the chats the Mac is running now, adopted below with
        // no spawn; every other stored tab stays a row that starts on a tap (`stoppedOnPhone`).
        // A tunnel's passing 502 gets one more try. Still no answer restores nothing, and the
        // stored tabs ride along on every save until a restore can judge them (`carriedUnrestored`).
        let saved = stored;
        let unrestored: SavedMeta[] = [];
        if (isMacPhoneSurface()) {
          const ask = () => scopedApi.get<LiveChatsWire>('/agent/live-chats');
          const live = await ask().catch(() => ask()).catch((err: unknown) => {
            console.warn('[phone restore] the Mac did not say which chats it runs: restoring none', err);
            return null;
          });
          saved = phoneRestorable(stored, live);
          unrestored = live ? stoppedOnPhone(stored, live, isSuperMirrorId) : stored;
          // A computer or landscape tablet opening this project with no live tab of its own gets
          // the Mac window's live tabs, in the same panes and order (D3): attached PASSIVELY
          // below, so the Mac keeps every socket until this screen sends in one.
          if (live && saved.length === 0 && readRemoteDesktop()) {
            const seed = await scopedApi.get<{ sessions?: DesktopSeedTab[] }>('/agent/sessions?of=desktop').catch(() => null);
            saved = phoneRestorable(seededRoster(seed?.sessions ?? []), live);
          }
        }
        // Only the run still current writes it: a cancelled run landing late must not wipe the
        // newer run's carry (its next save would then delete the stored tabs after all).
        if (!cancelled) unrestoredRef.current = unrestored;
        if (!cancelled && rehydrateNonce === 0 && isMacPhoneSurface()) {
          // A Super's conversation is a mirror here, never a chat of its own mode.
          const settings = stored.filter((m) => m.mode !== 'super').map((m) => ({ ...m, mode: knownChatMode(m.mode) }));
          for (const m of withStoredSettings(sessionListRef.current, settings, pickedBypassRef.current)) {
            const s = m.kind === 'chat' ? settings.find((x) => x.kind === 'chat' && x.sessionId === m.claudeId) : undefined;
            if (!s) continue;
            // On the session too: a save, a reconnect and a respawn of that tab read them there.
            if (m.agent) bindChatAgent(m.claudeId, m.agent);
            const live = sessions.current.get(m.id);
            if (live?.kind === 'chat') (live as ChatSession).adoptLaunch({ bypass: m.bypass, mode: m.mode, agent: m.agent, ...launchFromSaved(s) });
          }
          setSessionList((prev) => withStoredSettings(prev, settings, pickedBypassRef.current));
        }
        // WHAT IS ALREADY ON SCREEN WHEN THE ROSTER LANDS, and why that is not rare.
        // Any tab present at this point was opened between this effect starting and its
        // fetch returning. The D7 automation-attention opener is the case that made this
        // routine: it polls on the SYNCHRONOUS localStorage settings seed, so it needs one
        // round-trip, while this effect waits for `settingsReady` (the server value) and
        // then its own fetch — two, sequentially. It is a genuine race, but a lopsided
        // one, and the restore lost it often enough to cost real users real chats.
        //
        // Such a tab must not be spawned a second time from the roster: two live CLIs
        // `--resume`d onto one conversation interleave their appends and neither sees the
        // other's turns — the dual-attach guard every other resume path in this file
        // enforces. Filtered BEFORE the map, because the map is where `spawn` happens; a
        // dedupe after it would already have started the duplicate process.
        // A re-hydrate (rosterRehydrate.ts) also adopts the stored titles of tabs already open
        // (renamed on the phone); tabs only here are kept; new ones are restored below.
        const { fresh } = mergeStoredRoster(sessionListRef.current, saved, { adoptTitles: false });
        if (!cancelled && rehydrateNonce > 0) {
          setSessionList((prev) => mergeStoredRoster(prev, saved, { adoptTitles: true }).open ?? prev);
        }
        if (!cancelled && fresh.length > 0) {
          // A saved tab WITH a pinned conversation id auto-RESUMES its real Claude session
          // on launch (reopening the app reopens the work via `claude --resume`); a legacy
          // tab without one restores DORMANT (manual Resume). Spawn happens here, once —
          // and only on the non-cancelled invocation, so StrictMode can't double-spawn.
          const restored: SessionMeta[] = fresh.map((m, i) => {
            // Bound before any spawn or Resume below: `createChatSession` reads the tool from it.
            if (m.sessionId) bindChatTool(m.sessionId, m.kind === 'chat' && m.tool ? m.tool : '');
            // Shells restore as shells; an 'automation' entry KEEPS that display kind (see
            // the branch below — C11/C12); every other Claude-backed tab (saved as agent OR
            // chat) reopens as the CURRENTLY chosen Agent screen — the preference is a swap,
            // so a tab saved under the other surface resumes the SAME conversation in this
            // one (both renderers share the transcript + conversation UUID). Before this fix
            // a persisted 'automation' kind fell through to `claudeKind` here and came back
            // as a plain agent — the server-side fix (agent-sessions.ts's `coerceMeta`) was
            // necessary but not sufficient without this read-side counterpart.
            // A Codex chat has no terminal surface: it restores as a chat whatever the Agent screen
            // says, or the next save would drop its `tool` and resume its thread on Claude.
            const codexChat = m.kind === 'chat' && !!m.tool;
            const kind: SessionKind = codexChat ? 'chat' : m.kind === 'shell' ? 'shell' : m.kind === 'automation' ? 'automation' : claudeKind;
            if (kind === 'automation' && m.sessionId) {
              // X2 (blocking): an automation session this MACHINE never bound must not
              // attempt a WS connect at all. T24's server-side gate `rejectUpgrade`s it at
              // the HTTP-upgrade level — below any application frame — so the client's
              // `onclose`/`onerror` would both land in `stopOnClose` with no `lastError`,
              // making a deliberate security refusal indistinguishable from a crash. The
              // server tells us up front (`bound`, computed with `isAutomationBoundSession`
              // — see agent-sessions.ts's `SessionRosterEntry`); a legacy server that hasn't
              // shipped it omits the field, which reads as `false` here — the safe default
              // for a flag whose only job is gating a resume attempt. Render a labelled,
              // non-resumable placeholder INSTEAD of ever calling `spawn`.
              if (!m.bound) {
                return {
                  id: `restored-${i}`,
                  title: withNotAvailableSuffix(m.title),
                  kind,
                  bypass: m.bypass,
                  claudeId: m.sessionId,
                  dormant: true,
                  unbound: true,
                  automation: m.automation,
                };
              }
              // Bound → safe to auto-resume. 'automation' is a DISPLAY kind, not a transport
              // one (see agentSession.ts's SessionKind doc): the conversation is resumed
              // through whichever Claude surface the user has chosen (`claudeKind`), exactly
              // like any other tab, while the roster keeps `kind: 'automation'` so the glyph
              // survives the restore.
              // Mac mode's phone only reaches here for a chat the Mac is running: adopt it
              // passively like the chat branch below, never supersede the Mac's process.
              const s = isMacPhoneSurface()
                ? spawn(m.bypass, m.sessionId, true, claudeKind, '', '', true, '', false, '', false, DEFAULT_CHAT_MODE, '', '', 'passive')
                : spawn(m.bypass, m.sessionId, true, claudeKind);
              return { id: s.id, title: m.title, kind, bypass: m.bypass, claudeId: m.sessionId, automation: m.automation, ...(m.titleByAgent ? { titleByAgent: true } : {}) };
            }
            // An agent OR chat tab with a pinned conversation auto-RESUMES its real Claude
            // session on launch (both spawn a real `claude` against the same conversation
            // UUID). A shell has nothing to resume, and auto-spawning shells on launch is
            // surprising — so shells (and legacy tabs without a conversation id) restore
            // DORMANT, spawning a fresh session only on an explicit Resume click.
            // A card-closed, parked or gone super child comes back DORMANT on its own
            // conversation: Resume reopens it, nothing runs until then (superRestore.ts).
            if ((kind === 'agent' || kind === 'chat') && m.sessionId && superRestorePlan(m.superHold) === 'dormant') {
              // Whatever it restores as: a Super child dormant under the Terminal screen may be
              // resumed as a chat later, and GET sends these only for chats and Super children.
              const launch = launchFromSaved(m);
              return {
                id: `restored-${i}`, title: m.title, kind, bypass: m.bypass, claudeId: m.sessionId, dormant: true,
                ...(kind === 'chat' ? { mode: knownChatMode(m.mode) ?? DEFAULT_CHAT_MODE } : {}),
                ...(m.agent ? { agent: m.agent } : {}),
                // Resume reopens it on the model, effort and account it ran on (the roster's).
                ...(Object.keys(launch).length ? { launch } : {}),
                ...(m.superHold === 'parked' ? { parked: { at: Date.now(), transport: kind === 'chat' ? 'chat' as const : 'agent' as const } } : {}),
                ...(m.titleByAgent ? { titleByAgent: true } : {}),
              };
            }
            if ((kind === 'agent' || kind === 'chat') && m.sessionId) {
              // A saved CHAT tab reopens under the mode it was last in — a Develop session that
              // survives a relaunch is still a Develop session. `knownChatMode` drops anything
              // this build doesn't recognise, and the mode is only meaningful for the chat
              // surface (a tab saved as chat but restored as a terminal `agent` ignores it,
              // which `spawn`'s non-chat arm does by construction).
              const savedMode = knownChatMode(m.mode) ?? DEFAULT_CHAT_MODE;
              // `explicitBypass` (param 11) is TRUE here, so the tab reopens under the mode it
              // was last RUNNING, not under the project's current default. A restored tab is
              // exactly the kind of spawn that carries its own permission answer — the same
              // exemption "Session ended · Resume" takes — and without it a chat the user put
              // on Bypass yesterday came back on Auto, because the project default is resolved
              // from a store that does not survive the relaunch. It cannot escalate anything:
              // the value is whatever this tab's own process was acknowledged to be under.
              // Bound BEFORE the spawn: `createChatSession` reads the agent from the binding.
              const savedAgent = kind === 'chat' && m.agent ? m.agent : '';
              bindChatAgent(m.sessionId, savedAgent);
              // PASSIVE (hands-free Mac mode): a restore is an automatic open, so it adopts a
              // chat left detached by the reload and joins one another screen holds beside it.
              // On the model, effort and account it ran on: without them a restored Super child
              // reopened on the Chat default (often xhigh), whatever it was started with.
              const launch = kind === 'chat' ? launchFromSaved(m) : {};
              const s = spawn(m.bypass, m.sessionId, true, kind, '', launch.model ?? '', true, '', false, launch.effort ?? '', true, savedMode, launch.account ?? '', '', 'passive');
              return {
                id: s.id, title: m.title, kind, bypass: m.bypass, claudeId: m.sessionId,
                ...(kind === 'chat' ? { mode: savedMode } : {}),
                ...(savedAgent ? { agent: savedAgent } : {}),
                ...(m.titleByAgent ? { titleByAgent: true } : {}),
              };
            }
            return { id: `restored-${i}`, title: m.title, kind, bypass: m.bypass, claudeId: newClaudeId(), dormant: true, ...(m.titleByAgent ? { titleByAgent: true } : {}) };
          });
          // APPEND, NEVER REPLACE — and this is the whole bug fix, not a refinement.
          // These two lines used to read `prev.length > 0 ? prev : restored`, which
          // DISCARDED the entire restore whenever anything had already opened a tab. The
          // damage did not stop at one launch: the `finally` below then flips
          // `hydratedRef`, which unblocks the persist effect, which mirrors the survivor
          // back to the server as THE WHOLE ROSTER. One automation tab opening by itself
          // on launch therefore cost the user every past chat they had, permanently, on
          // the first save after. Restored tabs now join whatever is already here.
          // admitTab: exempt (the relaunch restore).
          setSessionList((prev) => [...prev, ...restored]);
          // THE PLACEMENT, rebuilt — the half this restore used to throw away. Every tab went
          // into ONE pane, so five side-by-side panes reopened as one stack with one chat
          // visible and the other four to be found in a tab strip. The arrangement IS the
          // work on this surface, so it travels in the roster (`SavedMeta.pane`/`active`) and
          // is regrouped here.
          //
          // Grouped by the SAVED index and then re-laid left to right, so gaps close instead
          // of producing empty panes: a roster whose panes read 0, 2, 5 rebuilds as three
          // adjacent panes in that order. `restored[i]` and `fresh[i]` are index-aligned by
          // construction (`restored` is `fresh.map`), which is what lets the placement be read
          // off the saved entry while the id comes from the spawned one.
          // Was anything already on screen when the roster landed? Read from the roster ref
          // rather than from `panes` (which this effect deliberately does not close over, so
          // it can never re-run on a layout change) — a tab and its pane arrive together.
          // The Super Agent's session (re-bound after a reload while handed over) is no tab, so
          // it does not make the restore any less clean.
          const cleanRestore = sessionListRef.current.filter((m) => !isSuperSession(m, superStateRef.current?.session)).length === 0;
          if (windowed) {
            // The new shell: each tab back in its own named window (chatWindows.ts), the window
            // that held the focused pane on screen, the others parked with their sessions live.
            const placed: RestoredTab[] = [];
            restored.forEach((m, i) => {
              const saved = fresh[i];
              if (isSuperSession({ mode: m.mode ?? saved.mode, claudeId: saved.sessionId }, superStateRef.current?.session)) return;
              placed.push({ id: m.id, claudeId: m.claudeId, window: saved.window, pane: saved.pane, active: saved.active });
            });
            if (firstSeed) {
              const r = restoreWindows(savedWindows, placed, res.activePane, nextPaneId);
              windowsSeededRef.current = true;
              windowsKnownRef.current = true;
              chatWindowsRef.current = r.state;
              setChatWindows(r.state);
              // Something opened a tab while the roster was in flight (the D7 race): it keeps the
              // foreground, in the window that comes up.
              setPanes((prev) => (prev.length === 0 ? r.live : [...prev, ...r.live]));
              if (cleanRestore && r.activePaneId) setActivePaneId(r.activePaneId);
            } else if (placed.length) {
              // A re-hydrate (a 409, Mac mode's Return): each new chat in its own saved window, off
              // screen. With nothing on screen no window is the shown one: all come back where they
              // were saved, and the focused one comes up.
              const bare = panesRef.current.length === 0;
              let next = adoptTabs(bare ? { ...chatWindowsRef.current, activeId: '' } : chatWindowsRef.current, savedWindows, placed, tRef.current('shell.windows.newName'), nextPaneId);
              const front = placed.find((p) => p.active && p.pane === res.activePane) ?? placed[0];
              const up = bare ? switchWindow(next, windowOfTab(next, front.claudeId), { panes: [], activePaneId: '' }, placed) : null;
              if (up) {
                next = up.state;
                panesRef.current = up.panes;
                activePaneIdRef.current = up.activePaneId;
                setPanes(up.panes);
                setActivePaneId(up.activePaneId);
              }
              chatWindowsRef.current = next;
              setChatWindows(next);
            }
          } else {
            const groups = new Map<number, SessionMeta[]>();
            const activeIds = new Set<string>();
            restored.forEach((m, i) => {
              const saved = fresh[i];
              // The Super Agent is never a tab (plan-r7 D9). Checked HERE, inside the
              // index-aligned loop, because an unplaced entry would otherwise land in pane 0
              // through `saved.pane ?? 0`; the hand-over binds the restored session by its id.
              if (isSuperSession({ mode: m.mode ?? saved.mode, claudeId: saved.sessionId }, superStateRef.current?.session)) return;
              const idx = Math.max(0, Math.floor(saved.pane ?? 0));
              const bucket = groups.get(idx);
              if (bucket) bucket.push(m); else groups.set(idx, [m]);
              if (saved.active) activeIds.add(m.id);
              // Classic draws every window's tabs in this one surface; a save hands each back to
              // the window it came from (D8).
              classicHomeRef.current.set(m.claudeId, saved.window && savedWindows?.some((w) => w.id === saved.window) ? saved.window : (savedWindows?.[0]?.id ?? DEFAULT_WINDOW_ID));
            });
            const ordered = [...groups.entries()].sort((a, b) => a[0] - b[0]);
            // Which restored pane had focus, as a position in `ordered` — resolved here rather
            // than stored, because the saved index is pre-gap-closing.
            const focusAt = res.activePane === undefined
              ? -1
              : ordered.findIndex(([idx]) => idx === res.activePane);
            const built = ordered.map(([, metas]) => ({
              id: nextPaneId(),
              tabs: metas.map((m) => m.id),
              active: (metas.find((m) => activeIds.has(m.id)) ?? metas[0]).id,
            }));
            setPanes((prev) => {
              if (prev.length === 0) return built;
              // Something opened a tab while the roster was in flight (the D7 race above). Its
              // pane keeps the foreground — a launch-time restore is background furniture and
              // must not steal it — and the restored panes land beside it rather than all
              // collapsing into it, which is the whole point of persisting the placement.
              return [...prev, ...built];
            });
            // Focus follows the saved pane ONLY on a clean restore, for the same reason the
            // branch above leaves `prev`'s foreground alone.
            if (cleanRestore && focusAt >= 0) setActivePaneId(built[focusAt].id);
          }
        }
        // Nothing restored into a window (an empty roster, every tab a shell), or classic: the
        // window list itself still comes back, so a save never drops a name.
        if (firstSeed && !windowsSeededRef.current && savedWindows) {
          windowsSeededRef.current = true;
          windowsKnownRef.current = true;
          const seeded: WindowsState = { list: savedWindows.map((w) => ({ id: w.id, name: w.name, panes: [], activePaneId: '', ...(w.kin ? { kin: w.kin } : {}) })), activeId: savedWindows[0].id };
          chatWindowsRef.current = seeded;
          setChatWindows(seeded);
        }
      } catch { /* no saved roster (or non-desktop 403) — just start fresh */ rosterUnread = true; }
      // An unread roster is no answer: the drawer offers no New window over chats it could not see.
      finally {
        // The phone's tunnel drops reads, and its roster is the only record of its stopped chats:
        // unread is never empty. Nothing is saved over it, and it is asked for until it answers.
        if (!cancelled && !answered && isMacPhoneSurface()) retry = window.setTimeout(() => setRosterRetry((n) => n + 1), ROSTER_RETRY_MS);
        else if (!cancelled) { hydratedRef.current = true; if (!rosterUnread) setRosterKnown(true); openOnRestoreRef.current(); }
      }
    })();
    return () => { cancelled = true; window.clearTimeout(retry); };
  }, [chatRestorable, settingsReady, agentSettings.restoreTabs, agentSettings.chatView, scopedApi, rehydrateNonce, rosterRetry, windowed]);
  /** The phone's stored tabs are still on their way: a chat that may be stopped starts only with
   *  the settings they hold, however long the Mac takes. */
  const phoneRosterOwed = () => isMacPhoneSurface() && !hydratedRef.current && (chatRestorable || caps === null);

  // Persist on every roster OR LAYOUT change (post-hydrate), debounced. AGENTS and CHATS are
  // remembered — plain TERMINALS are session-local and never reopened on launch (the server
  // also can't resume a shell, and a stale `claude --resume` on a shell's id would wrongly
  // reopen it as an agent). Saves both dormant and live metas so a renamed live session is
  // captured too. `minimized`/`size` are inert defaults kept only for persisted-format
  // compatibility; `pane`/`active`/`activePane` are the live ones that carry the placement.
  // Best-effort: a failed PUT just means this change isn't mirrored.
  const saveRoster = () => {
    if (!hydratedRef.current) return; // a re-hydrate started: never send the stale payload
    const liveChatLaunch = (id: string): ChatLaunch | null => {
      const live = sessions.current.get(id);
      if (!live || live.kind !== 'chat') return null;
      const chat = live as ChatSession;
      return chatLaunch(modelForSession(chat), effortForSession(chat), chat.accountId);
    };
    // The layout, flattened to what survives a relaunch: which pane (by POSITION, since pane
    // ids are minted per page load and mean nothing tomorrow) and which tab was visible in
    // it. A session in no pane — minimized — has no placement and defaults to pane 0 on the
    // way back in, which is where a restored-from-nothing tab has always gone.
    const paneOf = new Map<string, number>();
    const activeTabs = new Set<string>();
    const windowOf = new Map<string, string>();
    let activePaneIndex = -1;
    // Sent only once this surface knows the project's windows (the first read seeded them, or
    // the owner made one): a surface that never read them must not replace the stored names.
    let windowsOut: SavedWindowMeta[] | undefined;
    if (windowed) {
      // Every window's panes, window after window, ONE index across the surface: an app from
      // before windows still lays each tab out in its own pane (D8).
      const sp = savePlacement(chatWindows, { panes, activePaneId }, sessionList);
      sp.placement.forEach((at, sid) => {
        windowOf.set(sid, at.window);
        if (at.pane !== undefined) paneOf.set(sid, at.pane);
        if (at.active) activeTabs.add(sid);
      });
      activePaneIndex = sp.activePane ?? -1;
      if (windowsKnownRef.current) windowsOut = sp.windows;
    } else {
      panes.forEach((p, i) => {
        p.tabs.forEach((t) => paneOf.set(t, i));
        if (p.active) activeTabs.add(p.active);
      });
      activePaneIndex = panes.findIndex((p) => p.id === activePaneId);
      // Classic hands every tab back to the window it came from, and sends no `windows` at all:
      // absence keeps the stored list exactly, each window's focused pane included.
      for (const m of sessionList) windowOf.set(m.id, classicHomeRef.current.get(m.claudeId) ?? chatWindows.list[0]?.id ?? DEFAULT_WINDOW_ID);
      windowsOut = undefined;
    }
    // The window on screen's tabs first: an app from before W3 keeps only the first 20 entries
    // (its MAX_SESSIONS), so a downgrade past 20 tabs keeps the ones the owner was looking at.
    const shownFirst = (m: SessionMeta) => (windowOf.get(m.id) === chatWindows.activeId ? 0 : 1);
    const payload = {
      // The remembered permission mode rides with the roster: same per-vault, machine-local,
      // gitignored file, and the same reason for being server-side at all (localStorage dies
      // with the launch's loopback port). Sent on every roster write, so the value on disk
      // is always the one this surface is actually running under.
      chatPermissionMode,
      // Every conversation's saved drafts, not only the open tabs' (composerDrafts.ts).
      ...(draftsLoadedRef.current ? { drafts: allDrafts(vault) } : {}),
      ...(activePaneIndex >= 0 ? { activePane: activePaneIndex } : {}),
      ...(windowsOut ? { windows: windowsOut } : {}),
      sessions: [...[...sessionList].sort((a, b) => shownFirst(a) - shownFirst(b))
        .filter((m) => m.kind !== 'shell')
        // The Super Agent is never a tab, so it is never saved as one: a relaunch after
        // take-back shows no super tab, and a reload while handed over rebinds it by id.
        .filter((m) => !isSuperSession(m, superStateRef.current?.session))
        .map((m) => ({
          title: m.title, kind: m.kind, bypass: m.bypass, minimized: false, size: 1, sessionId: m.claudeId,
          ...(paneOf.has(m.id) ? { pane: paneOf.get(m.id) } : {}),
          ...(activeTabs.has(m.id) ? { active: true } : {}),
          ...(windowOf.has(m.id) ? { window: windowOf.get(m.id) } : {}),
          ...(m.titleByAgent ? { titleByAgent: true } : {}),
          // Only carried for automation tabs — the server's `coerceMeta` drops it for
          // every other kind anyway, but there's no reason to send it otherwise.
          ...(m.kind === 'automation' && m.automation ? { automation: m.automation } : {}),
          // Same rule for the chat mode: it means nothing on a shell or a terminal agent,
          // and `coerceMeta` keeps it only alongside `kind: 'chat'`. Basic is the absent
          // state on BOTH sides, so a plain chat tab's payload is unchanged.
          ...(m.kind === 'chat' && m.mode && m.mode !== DEFAULT_CHAT_MODE ? { mode: m.mode } : {}),
          ...(m.kind === 'chat' && m.agent ? { agent: m.agent } : {}),
          ...(chatToolFor(m.claudeId) ? { tool: chatToolFor(m.claudeId) } : {}),
          // The model, effort and account it runs on, so a relaunch resumes it on them: a
          // running chat's own, else (dormant, parked) the ones its Resume will use.
          // A relaunch-parked Super child has an empty `parked` beside its `launch`: each field
          // falls back to the launch's, as its Resume does, so a save never erases them.
          ...savedChatLaunch(m.kind, liveChatLaunch(m.id), dormantLaunch(m.parked, m.launch)),
        })),
        ...carriedUnrestored(unrestoredRef.current, new Set(sessionList.map((m) => m.claudeId)))],
    };
    // `baseGeneration` = the last GET's; a 409 roster_stale re-hydrates and never re-sends
    // this body; anything else stays best-effort (rosterRehydrate.ts `putOutcome`).
    const settle = (o: ReturnType<typeof putOutcome>) => {
      if (o.kind === 'adopt' && o.generation !== undefined) rosterGenRef.current = o.generation;
      else if (o.kind === 'rehydrate') rehydrateRoster();
    };
    void scopedApi.put<unknown>('/agent/sessions', withBaseGeneration(payload, rosterGenRef.current)).then(
      (body) => settle(putOutcome({ ok: true, body })),
      (err: unknown) => settle(putOutcome(err instanceof RequestError ? { ok: false, status: err.status, code: err.code } : { ok: false, status: 0, code: '' })),
    );
  };
  // Committed renders only: a render React throws away never becomes what the timer sends.
  useLayoutEffect(() => { saveRosterRef.current = saveRoster; });
  useEffect(() => {
    scheduleRosterSave();
    // `panes`/`activePaneId`/`chatPermissionMode` join the roster in the deps because they are
    // now part of what is persisted — a split, a tab drag or a permission change has to reach
    // disk, and the 400ms debounce is what keeps a drag from writing once per frame.
    // `modelForSession`/`effortForSession` too: a model or effort picked on a running chat is
    // part of what a relaunch resumes it on. Saved drafts schedule the same save themselves.
  }, [sessionList, panes, activePaneId, chatPermissionMode, scopedApi, rehydrateRoster, modelForSession, effortForSession, chatWindows, windowed, scheduleRosterSave]);

  // ── Session actions ────────────────────────────────────────────────────────
  // claudeId omitted → a fresh conversation (new UUID via `--session-id`); provided with
  // resume=true → reopen that exact conversation (`--resume`) after an app relaunch.
  // `promptToken` carries an initial prompt too large for the upgrade URL — mint it with
  // `preparePrompt` (lib/agentPrompt.ts) BEFORE calling spawn, so spawn itself stays
  // synchronous (the delegate ACK in lib/delegateAgent.ts depends on that).
  // `bp` is every caller's REQUESTED bypass (the surface-wide toggle, a delegate's own
  // per-card choice, …) — for a CHAT session it is overridden here by THIS VAULT's remembered
  // permission-mode default (`chatPermissionMode`, state 6's top-right
  // dropdown) rather than trusted verbatim. Centralizing the resolution HERE (instead of
  // at each call site) means every current and future chat-spawn path — addSession,
  // addSplitSession, openAgentInChat, dormant resume, resumeChatSession, runSleepAgent,
  // runBrainResolveAgent, the skill-insert fallback spawn — inherits the remembered mode
  // automatically, with nothing to individually audit or forget.
  //
  // `explicitBypass` is the one documented exemption, and only the Delegate composer sets it.
  // The remembered default exists for spawns that carry NO permission decision of their own —
  // ⌘T, a resume, a Sleep chip. A delegate carries one: the user looked at a checkbox about
  // THIS hand-off ("let it act without approval prompts, so it can finish while you're away")
  // and answered it seconds ago. Overriding that answer with a global default made the
  // checkbox decorative on the Chat surface — an autonomous overnight delegate would sit
  // waiting on a permission prompt, and a "Discuss" hand-off that must not touch files could
  // run under bypassPermissions.
  //
  // TWELVE POSITIONAL PARAMETERS, and the order below is load-bearing — a call that gets one
  // slot wrong compiles cleanly and misbehaves silently (a `false` landing in `explicitBypass`
  // is exactly how a hand-off could have inherited a remembered `bypass`). Read this before
  // adding or editing a call site:
  //
  //   1 bp             2 claudeId      3 resume        4 kind
  //   5 initialPrompt  6 model         7 submitInitial 8 promptToken
  //   9 deferPrompt   10 effort       11 explicitBypass 12 mode
  //  13 accountId     14 origin
  //
  // `origin` is 'assistant' ONLY from the doorbell's openChat (a chat the Assistant started);
  // every other call site passes nothing. A respawn of that chat needs no client change: the
  // server re-derives the marker from the conversation it resumes.
  const spawn = useCallback((bp: boolean, claudeId?: string, resume = false, kind: SessionKind = 'agent', initialPrompt = '', model = '', submitInitial = true, promptToken = '', deferPrompt = false, effort = '', explicitBypass = false, mode: ChatMode = DEFAULT_CHAT_MODE, accountId = '', origin: '' | 'assistant' = '', reattach: '' | '1' | 'passive' = '') => {
    if (kind === 'chat') {
      // Read through the REF, not the state value: `changeChatPermissionMode` below can
      // respawn a conversation in the very same tick it changes the mode, and this closure's
      // `chatPermissionMode` would still be the pre-change render's — spawning the fallback
      // under exactly the mode the user just left.
      const effectiveBypass = explicitBypass ? bp : chatPermissionModeRef.current === 'bypass';
      // The remembered model/effort default (`Set as default` in the composer's model menu)
      // applies ONLY here, in the chat arm, and ONLY as a fallback: a caller that named a
      // model named it for a reason (a resume carrying the session's own, a delegate's pick),
      // and '' means "inherit whatever the CLI's own settings.json says" — which is what a
      // user who never pressed the button still gets. A terminal agent is untouched by this:
      // its defaults come from the CLI directly, and this preference is a Chat-surface one.
      // A conversation bound to another tool (Codex) takes ITS tool's own default: the saved
      // default is a Claude model and effort, which mean nothing there.
      const boundTool = !!(claudeId && chatToolFor(claudeId));
      const chatModel = model || (boundTool ? '' : agentSettingsRef.current.chatDefaultModel);
      const chatEffort = effort || (boundTool ? '' : agentSettingsRef.current.chatDefaultEffort);
      // Chat (BETA) is a headless stream-json engine, not a PTY — createChatSession has its
      // own factory (chatSession.ts), takes `effort` at spawn (the terminal only ever
      // switches it live via `/effort`, so its own createSession has no such param), and has
      // no `submitInitial` concept (an initial prompt is always delivered server-side; see
      // chatSession.ts's header note).
      // '' = let the server resolve the default (the preferred account, else account #0).
      // The picker and the auto-switch restart are the only callers that name one.
      // A delegated Super Agent child runs LEAN (plan r5 D14): only the MCP servers its job named,
      // on EVERY spawn of its conversation (Resume, account switch, reconnect), from its record.
      const cid = claudeId ?? newClaudeId();
      const lean = mode === 'super' ? null : leanMcpFor(allSupersRef.current, cid, leanOpeningRef.current);
      // The phone's Super conversation is a mirror in an ordinary chat mode: told here, on every
      // spawn of it, that it shows the Super (reply strips, groups, the ↩ chip).
      const mirror = mode !== 'super' && isSuperMirrorId(cid);
      // Eco Plus: the spawn never decides the model's source. Only a pick event writes one
      // (`noteChatModelPick`: the picker, a composer model changed on purpose, an explicit
      // `--model`); every other model this conversation gets is `saved` (agentSettings
      // `chatModelSource`). The Super is always its saved model, decided on the server.
      const cs = createChatSession(vault ?? '', effectiveBypass, bumpStatus, cid, resume, chatModel, chatEffort, initialPrompt, promptToken, deferPrompt, mode, accountId, origin, null, reattach, lean, mirror);
      cs.applyZoom(currentZoom());
      sessions.current.set(cs.id, cs);
      // The phone's mirror of the Super Agent folds its event turns like the stage does, from
      // the digest the Mac pushes (it has no record; super/phoneDigest.ts `phoneEventContext`).
      if (mirror) {
        cs.onSuperDigest((d) => {
          if (!d) return;
          const { ctx, key } = phoneEventContext(d);
          publishSuperEventContext(cid, ctx, key);
        });
      }
      // Every chat spawned anywhere in this surface follows the signed-in account, for the
      // same reason the permission-mode default is resolved here rather than per call site:
      // one place to arm means no future spawn path can forget to.
      armAuthRestart(cs);
      armAccountSwitch(cs);
      armAgentTitle(cs);
      cs.setParkHandler((req) => parkVerdictRef.current(cs.id, req));
      cs.setWindowHandler(async ({ verb, args }) => {
        // The browser's re-check of the server's D4b refusals while handed over.
        const refusal = superWindowGuardRef.current(cs, verb, args);
        if (refusal) return { ok: false, error: refusal };
        const deps = windowDepsRef.current(cs.id);
        return deps ? runWindowVerb(deps, verb, args) : { ok: false, error: 'no_window' };
      });
      // A child of the handed-over Super Agent is quiet from its first frame (D16); before the
      // record is read nobody knows, so its alarm waits for it.
      cs.setSuperChild(superKnownRef.current || vaultSupersRef.current.length > 0
        ? markedChildren(allSupersRef.current).has(cs.claudeId)
        : null);
      if (mode === 'super') {
        // The Super Agent's own chat: the window-side verbs, the pushed state, and the
        // owner-activity lease (a keystroke in its composer, never the text).
        cs.setSuperHandler((cmd) => superCommandRef.current(cmd));
        // Whose Super this chat is: a member's chat is bound to its member (`ensureSuperSession`),
        // main's to none. Its pushes write THAT super's record, whichever stage shows.
        const boundMember = chatAgentFor(cid);
        const chatSuper: SuperId = boundMember ? memberSuperId(boundMember) : MAIN_SUPER;
        cs.onSuper((signal) => superSignalRef.current(signal, chatSuper));
        cs.setDraftListener(() => { if (superStateRef.current?.enabled) superLeaseRef.current?.typed(); });
      }
      return cs;
    }
    // A shell has no permission model, so bypass is meaningless for it — force it off.
    const s = createSession(vault ?? '', kind === 'shell' ? false : bp, bumpStatus, claudeId ?? newClaudeId(), resume, kind, initialPrompt, model, submitInitial, promptToken, deferPrompt, accountId);
    s.applyZoom(currentZoom());
    sessions.current.set(s.id, s);
    if (kind === 'agent') s.setParkHandler((req) => parkVerdictRef.current(s.id, { focusGraceMs: req.focusGraceMs }));
    return s;
  }, [chatPermissionMode, vault, armAuthRestart, armAgentTitle]);

  // Spawn a fresh session AND append its roster entry — the two steps every "new session"
  // path shares. Callers keep only their pane placement, so the roster-entry shape lives in
  // ONE place (adding a field like `kind` can't drift between add-tab and add-split).
  // ── The tab ceiling (D8): ONE join point every path that ADDS a tab passes first ─────
  // At 40 tabs (the server's MAX_SESSIONS, which silently drops the rest at the next save) a new
  // tab is refused BEFORE anything is spawned, with a lasting notice. Exempt, because refusing
  // them mid-operation breaks state: the restore, the Plan→Develop hand-off (opens the new chat
  // before it closes the old one) and the Super Agent's own session. A source guard
  // (agent-windows-surface.test.ts) holds every other `setSessionList` add to this.
  const admitTab = useCallback((): boolean => {
    const open = sessionListRef.current.filter((m) => !isSuperSession(m, superStateRef.current?.session)).length;
    if (open < TAB_CAP) return true;
    setTabCapNotice(true);
    return false;
  }, []);
  useEffect(() => {
    if (tabCapNotice && sessionList.filter((m) => !isSuperSession(m, superStateRef.current?.session)).length < TAB_CAP) setTabCapNotice(false);
  }, [tabCapNotice, sessionList]);

  // ── Named chat windows: which one is on screen (D8, chatWindows.ts) ──────────────────
  /** Show window `id`: its panes come back live, the shown one's are parked. Returns the panes
   *  now live, or null when nothing switched. The refs move ahead of the render so an action in
   *  the same tick (a focus, a select) lands on the window it just brought forward. */
  const showWindow = useCallback((id: string): WinPane[] | null => {
    const sw = switchWindow(chatWindowsRef.current, id, { panes: panesRef.current, activePaneId: activePaneIdRef.current }, sessionListRef.current);
    if (!sw) return null;
    chatWindowsRef.current = sw.state;
    panesRef.current = sw.panes;
    activePaneIdRef.current = sw.activePaneId;
    setChatWindows(sw.state);
    setPanes(sw.panes);
    setActivePaneId(sw.activePaneId);
    return sw.panes;
  }, []);
  /** Panes made live by a window move: refs ahead of the render, as `showWindow` does. */
  const putLive = (next: { state: WindowsState; panes: WinPane[]; activePaneId: string }) => {
    windowsKnownRef.current = true;
    chatWindowsRef.current = next.state;
    panesRef.current = next.panes;
    activePaneIdRef.current = next.activePaneId;
    setChatWindows(next.state);
    setPanes(next.panes);
    setActivePaneId(next.activePaneId);
  };
  /** A change to windows that are not on screen. */
  const putParked = (next: WindowsState) => {
    windowsKnownRef.current = true;
    chatWindowsRef.current = next;
    setChatWindows(next);
  };
  /** Bring forward the window holding a tab (a link, a notification, a dock chip, History). */
  const revealTab = useCallback((sid: string): WinPane[] | null => {
    const key = sessionListRef.current.find((m) => m.id === sid)?.claudeId;
    const home = key ? parkedHomes(chatWindowsRef.current).get(key) : undefined;
    return home ? showWindow(home) : null;
  }, [showWindow]);
  revealTabRef.current = revealTab;

  const spawnAndRegister = useCallback((kind: SessionKind, launch?: { bypass: boolean; explicitBypass: true }, forceTool: ChatTool = '', pick?: ChatLandingPick) => {
    // A new agent inherits the user's CLI defaults (model/effort from ~/.claude/settings.json);
    // the picker then reflects and can change them per agent. Nothing is forced at launch.
    // A new CHAT starts in Basic — there is deliberately no remembered mode default (the mode
    // menu has no "Set as default"), so `s.mode` is whatever `spawn` defaulted to and the
    // roster records the session's own answer rather than a second copy of the constant.
    // `launch` is the documented exemption (the drawer's Super Agent row, D6): that exact mode,
    // never the remembered one, and the remembered one is left as it is.
    // A plain new chat opens on the default tool when that tool can run. An unknown state (the
    // list not read yet) trusts the setting: the server says why, should it refuse.
    const defaults = agentSettingsRef.current;
    // The tool: the one the caller forced, else (a plain new chat) the saved default tool.
    const savedTool = !launch && kind === 'chat' ? defaults.chatDefaultTool : '';
    const savedInfo = savedTool ? agentToolsRef.current?.find((t) => sameRuntimeTool(t.tool, savedTool)) : undefined;
    const otherTool = !isDefaultTool(forceTool) ? forceTool
      : savedTool && (savedInfo?.ready ?? true) ? savedTool : '';
    const codexId = otherTool ? newClaudeId() : undefined;
    if (codexId) bindChatTool(codexId, otherTool);
    // A saved tool's own model and effort ride `codexDefaultModel`/`codexDefaultEffort`; a tool the
    // setting does not keep starts on its account's own.
    const own = savesDefault(otherTool) ? { model: defaults.codexDefaultModel, effort: defaults.codexDefaultEffort } : { model: '', effort: '' };
    const s = launch
      ? spawn(launch.bypass, undefined, false, kind, '', '', true, '', false, '', true)
      : codexId
        // A landing pick's mode carries over; its model and effort are the default tool's, so this tool keeps its own.
        ? spawn(bypass, codexId, false, 'chat', '', own.model, true, '', false, own.effort, false, pick?.mode ?? DEFAULT_CHAT_MODE)
        : pick && kind === 'chat'
          // The Chat page's landing (ChatLanding): what the owner picked before the chat existed.
          ? spawn(bypass, pickedClaudeId(pick.chosenModel), false, 'chat', '', pick.chosenModel, true, '', false, pick.effort, false, pick.mode, pick.accountId)
          : spawn(bypass, undefined, false, kind);
    // Gated by its only callers: `addSession` and `addSplitSession` pass admitTab() first.
    setSessionList((prev) => [...prev, {
      id: s.id, title: titleFor(s), kind: s.kind, bypass: s.bypass, claudeId: s.claudeId,
      ...(s.kind === 'chat' ? { mode: (s as ChatSession).mode } : {}),
    }]);
    return s;
  }, [spawn, bypass]);

  // A chat the owner just opened is the one he types in. After the paint that puts its composer on
  // screen; its focus also makes its pane the active one. Never in a device shell (its keyboard).
  const typeInNew = useCallback((s: { focus: () => void }) => {
    if (windowed) requestAnimationFrame(() => requestAnimationFrame(() => s.focus()));
  }, [windowed]);
  /** The chat now on screen takes the cursor, so he types and ⌘W reaches it without a click. The
   *  same wait: a chat coming forward is not on screen yet, and a focus then is lost. One not
   *  running yet has no session: its pane's message box. By the SHOWN panes: behind one may sit a
   *  Super's child, off screen, where a focus is lost. */
  const typeInShown = useCallback((unless?: () => boolean) => {
    typeInNew({ focus: () => {
      if (unless?.()) return;
      const shown = shownPanesRef.current;
      const pane = shown.find((p) => p.id === activePaneIdRef.current) ?? shown[0];
      if (!pane) return;
      const s = sessions.current.get(pane.active);
      if (s) s.focus();
      else hostRef.current?.querySelector<HTMLElement>(`.agent-pane-slot[data-pane="${CSS.escape(pane.id)}"] .chat-cmp-input`)?.focus();
    } });
  }, [typeInNew]);

  // Add a session as a TAB of the action-focused pane (⌘T / ＋ for an agent, ⌃` / menu for
  // a shell), or as the first pane.
  const addSession = useCallback((kind: SessionKind = 'agent', launch?: { bypass: boolean; explicitBypass: true }, forceTool: ChatTool = '', pick?: ChatLandingPick): string => {
    if (!admitTab()) return '';
    freshenShownIfEmptyRef.current();
    const s = spawnAndRegister(kind, launch, forceTool, pick);
    if (panes.length === 0) {
      const pid = nextPaneId();
      setPanes([{ id: pid, tabs: [s.id], active: s.id }]);
      setActivePaneId(pid);
    } else {
      const apid = panes.some((p) => p.id === activePaneId) ? activePaneId : panes[0].id;
      setPanes((prev) => prev.map((p) => (p.id === apid ? { ...p, tabs: [...p.tabs, s.id], active: s.id } : p)));
      setActivePaneId(apid);
    }
    typeInNew(s);
    return s.id;
  }, [spawnAndRegister, panes, activePaneId, admitTab, typeInNew]);

  // Spawn a fresh session into a NEW pane beside the focused one (⌘D agent / ⌘⇧D terminal) → side-by-side.
  const addSplitSession = useCallback((kind: SessionKind = 'agent') => {
    if (!admitTab()) return;
    freshenShownIfEmptyRef.current();
    const s = spawnAndRegister(kind);
    const pid = nextPaneId();
    if (panes.length === 0) {
      setPanes([{ id: pid, tabs: [s.id], active: s.id }]);
    } else {
      const idx = panes.findIndex((p) => p.id === activePaneId);
      const at = idx < 0 ? panes.length : idx + 1;
      setPanes((prev) => {
        const next = [...prev];
        next.splice(at, 0, { id: pid, tabs: [s.id], active: s.id });
        return next;
      });
    }
    setActivePaneId(pid);
    typeInNew(s);
  }, [spawnAndRegister, panes, activePaneId, admitTab, typeInNew]);

  // All mutations are FUNCTIONAL (read `prev`, never a captured list) and read live
  // sessions from the ref — so a stale snapshot can never act on the wrong session.
  const closeSessionById = useCallback((sid: string) => {
    // THE one path that ends a conversation for good, which is why the pin sweep lives here
    // and nowhere else. Every path that KEEPS the conversation — `resumeChatSession`,
    // `resumeChatInTerminal`, `openAgentInChat`, the mode-switch respawn — disposes and swaps
    // the tab id in place without coming through here, so none of them can lose their pins.
    //
    // The Plan→Develop hand-off DOES close through here, and clearing is still right: pins are
    // keyed by the CLAUDE conversation id, and the Develop session is spawned with a fresh
    // one, so the plan tab's pins were already unreachable from it the moment it was created.
    // Leaving them behind would only leave litter no surface can ever read.
    //
    // Read from the live session when there is one, and fall back to the roster so a DORMANT
    // restored tab (no live session, but a real conversation id from a previous run) also
    // takes its pins with it.
    const live = sessions.current.get(sid);
    const meta = sessionListRef.current.find((m) => m.id === sid);
    const kind = live?.kind ?? meta?.kind;
    const claudeId = live?.claudeId ?? meta?.claudeId;
    if (kind === 'chat' && vault && claudeId) clearPins(vault, claudeId);
    // Same sweep, same reasoning, one line later: the composer's staged chips and reply quote
    // are keyed by the conversation id too (composerScratch.ts), and this is the only path
    // that ends a conversation. It is also where the chips' object URLs are released — the
    // composer deliberately does NOT revoke them on unmount, because a respawn unmounts a pane
    // whose chips are still wanted.
    if (kind === 'chat' && claudeId) dropScratch(claudeId);
    // The super chat's event-line context lives as long as its conversation (superJobsStore).
    if (kind === 'chat' && claudeId) publishSuperEventContext(claudeId, null);
    // A question card's kept picks (chat/surveyDrafts.ts) end with the conversation, not with a
    // respawn's dispose, which is why this lives here and not in `ChatSession.dispose`.
    if (kind === 'chat' && claudeId) dropSurveyDraftsFor(claudeId);
    // A conversation closed here is closed: it no longer rides along as an unjudged stored tab.
    if (claudeId) unrestoredRef.current = unrestoredRef.current.filter((m) => m.sessionId !== claudeId);

    // dispose is hardened, but NEVER let a teardown throw block the actual removal —
    // one click must always make the tab disappear.
    try { sessions.current.get(sid)?.dispose(); } catch { /* best-effort */ }
    // The phone's stored queue (parkedQueueStore) ends with the conversation too, AFTER dispose
    // (whose last write keeps it for a respawn): a closed tab's parked rows never come back,
    // whatever kind the tab is now (a chat turned terminal still holds its conversation's entry).
    if (vault && claudeId) dropParked(vault, claudeId);
    sessions.current.delete(sid);
    setSessionList((prev) => prev.filter((s) => s.id !== sid));
    setPanes((prev) => prev.map((p) => removeFromPane(p, sid)).filter((p) => p.tabs.length > 0));
    setMinimizedIds((prev) => (prev.includes(sid) ? prev.filter((x) => x !== sid) : prev));
  }, [vault]);

  // Resume a DORMANT restored tab: spawn a real session for it (using the saved bypass
  // default) and swap the synthetic `restored-N` id for the live `agent-N` one in place
  // (in BOTH the roster and its pane), keeping the title.
  const resumeSession = useCallback((sid: string): Session | ChatSession | undefined => {
    const meta = sessionList.find((m) => m.id === sid);
    if (!meta?.dormant) return undefined;
    if (meta.unbound) {
      // X2's placeholder: this automation session was never bound on THIS machine (see the
      // hydrate filter above) — resuming it would open a doomed WS connect that `rejectUpgrade`s
      // at the HTTP-upgrade level, indistinguishable from a crash. Refuse, and say why, rather
      // than silently doing nothing (the same "a refusal must not look like a crash" principle,
      // one click later).
      void confirmAction({
        title: meta.title,
        body: "This automation's session was recorded on a different machine and was never bound here, so it can't be resumed on this one.",
        confirmLabel: 'OK',
        cancelLabel: 'Close',
      });
      return undefined;
    }
    // Agent/chat → resume the EXACT prior Claude conversation (`--resume <claudeId>`) in the
    // CURRENTLY chosen Agent screen (the surface preference is a swap — a tab dormant since
    // the other mode was active resumes the same conversation in this one). Shell → there is
    // no conversation to resume, so just open a fresh vault-scoped login shell.
    // A PARKED tab comes back as what it was (a chat stays a chat, in its mode, on its model,
    // effort and account), never as whatever the Agent screen preference says today.
    // Keyed on the TRANSPORT it ran as, so a parked automation tab (display kind) comes back too.
    // A super child the relaunch held dormant (superRestore.ts) carries its saved mode and
    // agent with no `parked`: it too comes back as the chat it was, under its own bypass.
    // How, and on what (parked first, else the roster's settings): `resumePlan` (chatLaunch.ts),
    // which `super resume` reports from too.
    const plan = resumePlan({ ...meta, tool: chatToolFor(meta.claudeId) }, claudeKind);
    const { asChat, launch } = plan;
    if (asChat) bindChatAgent(meta.claudeId, meta.agent ?? '');
    const s = meta.kind === 'shell'
      ? spawn(meta.bypass, undefined, false, 'shell')
      : asChat
        ? spawn(meta.bypass, meta.claudeId, true, 'chat', '', launch.model ?? '', true, '', false, launch.effort ?? '', true, meta.mode ?? DEFAULT_CHAT_MODE, launch.account ?? '')
        // A dormant tab reopening as a chat in Basic (no mode) still has the roster's settings.
        : spawn(meta.bypass, meta.claudeId, true, plan.spawnKind as SessionKind, '', launch.model ?? '', true, '', false, launch.effort ?? '', false, DEFAULT_CHAT_MODE, launch.account ?? '');
    // 'automation' is a DISPLAY kind decoupled from transport (see hydration above and
    // `openAutomationRunChat` below) — preserve it rather than letting the spawned session's
    // actual agent/chat kind overwrite it on a manual resume of a dormant automation tab.
    const kind: SessionKind = meta.kind === 'automation' ? 'automation' : s.kind;
    setSessionList((prev) => prev.map((m) => (m.id === sid ? { ...m, id: s.id, kind, bypass: s.bypass, claudeId: s.claudeId, dormant: false, parked: undefined, launch: undefined } : m)));
    setPanes((prev) => prev.map((p) => ({
      ...p,
      tabs: p.tabs.map((t) => (t === sid ? s.id : t)),
      active: p.active === sid ? s.id : p.active,
    })));
    return s;
  }, [spawn, sessionList, claudeKind]);

  // A parked chat looks like any chat (owner 2026-11-03): its first message resumes the same
  // conversation and goes in as a held turn, sent the moment the new socket opens (the same
  // path an account switch hands its held turn through). One wake per parked tab: a second
  // message typed before the swap re-renders joins the session the first one started.
  const wakingRef = useRef(new Map<string, ChatSession>());
  // Conversations woken from a park: their pane draws no "resumed" divider over the history.
  const [quietResumes, setQuietResumes] = useState<ReadonlySet<string>>(() => new Set());
  const wakeParked = useCallback((sid: string, text: string): boolean => {
    const clean = text.trim();
    if (!clean) return false;
    const already = wakingRef.current.get(sid);
    if (already) { already.enqueue(clean, { resubmit: true }); return true; }
    const s = resumeSession(sid);
    if (!s || s.kind !== 'chat') return false;
    const cs = s as ChatSession;
    wakingRef.current.set(sid, cs);
    setQuietResumes((prev) => (prev.has(cs.claudeId) ? prev : new Set(prev).add(cs.claudeId)));
    // The parked id is gone from the roster once the swap lands; drop the entry after it.
    setTimeout(() => { if (wakingRef.current.get(sid) === cs) wakingRef.current.delete(sid); }, 30_000);
    cs.enqueue(clean, { resubmit: true });
    return true;
  }, [resumeSession]);
  const wakeParkedRef = useRef(wakeParked);
  wakeParkedRef.current = wakeParked;
  const onParkedSend = useCallback((sid: string, text: string) => wakeParkedRef.current(sid, text), []);

  // ── Parking under load (src/server/chat-park.ts) ───────────────────────────────────
  // The server asks on the tab's own socket; the window re-checks what only it knows and
  // either refuses or ends the process the way the owner's close does, keeping the tab as a
  // dormant "parked" entry whose Resume reopens the same conversation.
  const parkSeq = useRef(0);
  const parkTab = useCallback((sid: string) => {
    const s = sessions.current.get(sid);
    if (!s) return;
    const chat = s.kind === 'chat' ? s as ChatSession : null;
    const parked: NonNullable<SessionMeta['parked']> = {
      at: Date.now(),
      transport: chat ? 'chat' : 'agent',
      ...(chat ? { model: modelForSession(chat), effort: effortForSession(chat), account: chat.accountId } : {}),
    };
    try { s.dispose(); } catch { /* best-effort: the server ends the child on its own */ }
    sessions.current.delete(sid);
    ownerTouchRef.current.delete(sid);
    const nid = `parked-${++parkSeq.current}`;
    setSessionList((prev) => prev.map((m) => (m.id === sid ? { ...m, id: nid, dormant: true, parked } : m)));
    setPanes((prev) => prev.map((p) => ({
      ...p,
      tabs: p.tabs.map((t) => (t === sid ? nid : t)),
      active: p.active === sid ? nid : p.active,
    })));
    setMinimizedIds((prev) => prev.map((x) => (x === sid ? nid : x)));
  }, [modelForSession, effortForSession]);

  /** The owner is looking at this surface right now (its project chip, opened, window focused). */
  const ownerLooking = (): boolean => isActive && expanded && document.visibilityState === 'visible' && document.hasFocus();
  const ownerLookingRef = useRef(ownerLooking);
  ownerLookingRef.current = ownerLooking;
  parkVerdictRef.current = (sid, { focusGraceMs, end, force, overShells }) => {
    const s = sessions.current.get(sid);
    const meta = sessionListRef.current.find((m) => m.id === sid);
    if (!s || !meta || meta.dormant) return { ok: false, error: 'refused' };
    // Mac mode's phone drives this window: never parked out from under it. The Super Agent's
    // own chat receives its children's events, so it never parks either.
    if (isMacPhoneSurface()) return { ok: false, error: 'refused' };
    if (s.kind === 'chat' && (s as ChatSession).mode === 'super') return { ok: false, error: 'refused' };
    // `force` (`super end --force`) is the owner's own word: nothing below keeps the tab.
    if (!force) {
      if (s.kind === 'chat' ? (s as ChatSession).hasLiveWork(overShells) : s.hasLiveWork()) return { ok: false, error: 'liveWorkError' in s ? s.liveWorkError() : s.asking ? 'asking' : s.busy ? 'busy' : 'background' };
      if (Date.now() - (ownerTouchRef.current.get(sid) ?? 0) < focusGraceMs) return { ok: false, error: 'focused' };
      if (ownerLooking() && focusedSessionId === sid) return { ok: false, error: 'focused' };
      // A terminal on screen is never parked: it has no transcript a pane could draw, so it
      // would come straight back (the shown-terminal resume above) and undo the park.
      if (s.kind !== 'chat' && expanded && !handedOver && !phoneMemberShown && shownPanes.some((p) => p.active === sid)) return { ok: false, error: 'focused' };
      // An unsent draft is the owner's half-written message.
      if (s.kind === 'chat' && (s as ChatSession).getModel().draft.trim()) return { ok: false, error: 'focused' };
    }
    // `super end`: the tab CLOSES (gone from the roster, so no relaunch restores it); the
    // transcript stays on disk and `super resume` / Past chats reopen it. A park keeps a
    // dormant tab instead.
    return { ok: true, commit: () => (end ? closeSessionById(sid) : parkTab(sid)) };
  };

  // The owner looked at or typed in a tab: remembered here (the window's own re-check) and
  // told to the server at most once per 30 s (`markFocus`), so the sweep leaves it alone.
  const touchFocusedRef = useRef<() => void>(() => { /* set below */ });
  // A Super child's tab he looks at (dormant or not) touches its card too, at most once per
  // 30 s: the server's retire clock (lib/super/tidy.ts) never ends a job he is reading.
  const superCardTouchRef = useRef(new Map<string, number>());
  touchFocusedRef.current = () => {
    if (!ownerLooking() || !focusedSessionId) return;
    ownerTouchRef.current.set(focusedSessionId, Date.now());
    sessions.current.get(focusedSessionId)?.markFocus();
    const claudeId = sessionListRef.current.find((m) => m.id === focusedSessionId)?.claudeId;
    const st = superStateRef.current;
    if (!claudeId || !st?.enabled || !hasOwnKey(st.children, claudeId)) return;
    const cards = st.containers.filter((c) => c.kind === 'chat' && c.ref === claudeId).map((c) => c.id);
    if (!cards.length || Date.now() - (superCardTouchRef.current.get(claudeId) ?? 0) < FOCUS_FRAME_THROTTLE_MS) return;
    superCardTouchRef.current.set(claudeId, Date.now());
    void postSuperLayout(scopedApi, { touch: cards }).catch(() => undefined);
  };
  useEffect(() => {
    const touch = () => touchFocusedRef.current();
    window.addEventListener('focus', touch);
    document.addEventListener('keydown', touch, true);
    document.addEventListener('pointerdown', touch, true);
    return () => {
      window.removeEventListener('focus', touch);
      document.removeEventListener('keydown', touch, true);
      document.removeEventListener('pointerdown', touch, true);
    };
  }, []);
  useEffect(() => { touchFocusedRef.current(); }, [focusedSessionId, expanded, isActive]);

  // ── Signing in to Claude from inside the surface ──────────────────────────────────
  //
  // Chat CANNOT do this. Its engine is `claude -p --input-format stream-json`, which answers
  // `/login` with "/login isn't available in this environment." and reports an unauthenticated
  // turn as an `authentication_failed` assistant frame (both verified against CLI 2.1.220 in an
  // isolated HOME) — the sign-in flow needs a real terminal. So the chat pane's sign-in banner,
  // and a `/login` typed into its composer, land here instead of in the void.
  //
  // What this opens is a SHELL tab that runs the sign-in command and submits it, so the CLI's
  // own "Select login method" picker is the first thing on screen; the CLI opens the browser
  // itself and prints the URL as a fallback. A shell, not a Claude agent, because the command
  // is a shell command (`claude auth login`) — and because a login-only tab has no business
  // pinning a conversation UUID it will never use.
  //
  // The command comes from the server's probe (`caps.claudeAuth.loginCommand` — claude-auth.ts),
  // never a literal: a CLI too old for the `auth` subcommand reports plain `claude` instead, and
  // typing a command this machine's CLI doesn't have would be worse than showing nothing. The
  // constant below is only the pre-probe default (capabilities still loading), matching that
  // module's CLAUDE_LOGIN_COMMAND.
  const signInCommand = caps?.claudeAuth?.loginCommand || 'claude auth login';
  const signInToClaude = useCallback(() => {
    // `submitInitial` + kind 'shell' → the command is typed into the shell and submitted once
    // its boot output settles (agentSession's armInitialPrompt case b). Bypass is meaningless
    // for a shell and forced off by `spawn` anyway. Titled "Sign in" so the tab says why it
    // exists; that name is outside DEFAULT_TAB_TITLE_RE, so auto-titling leaves it alone.
    if (!admitTab()) return;
    const s = spawn(false, undefined, false, 'shell', signInCommand);
    setSessionList((prev) => [...prev, { id: s.id, title: 'Sign in', kind: s.kind, bypass: s.bypass, claudeId: s.claudeId }]);
    if (panes.length === 0) {
      const pid = nextPaneId();
      setPanes([{ id: pid, tabs: [s.id], active: s.id }]);
      setActivePaneId(pid);
    } else {
      const apid = panes.some((p) => p.id === activePaneId) ? activePaneId : panes[0].id;
      setPanes((prev) => prev.map((p) => (p.id === apid ? { ...p, tabs: [...p.tabs, s.id], active: s.id } : p)));
      setActivePaneId(apid);
    }
    setExpanded(true);
  }, [spawn, panes, activePaneId, signInCommand]);

  // Whether that shell can run at all on this machine — the chat banner prints the command to
  // copy instead of offering a button when it can't (a pane that fails to open is worse than a
  // command you can paste). Needs the embedded terminal for the pane AND the CLI for the
  // command itself.
  const canSignInInApp = !!(caps?.embeddedTerminal && caps?.claudeCli);

  // Settings → here. The System doctor now reports the sign-in state (the server probes it
  // via `claude auth status` — see src/lib/claude-auth.ts) and its "Sign in" button lands on
  // this same flow, because a page below this surface in the tree has no handle on it. Same
  // page-dispatches/surface-listens bridge as the sleep tracker and Delegate — on THIS
  // instance's bus, so the one Settings page that asked gets the one sign-in tab it wanted
  // rather than one per live project.
  useInstanceEvent(CLAUDE_SIGNIN_EVENT, () => { if (canSignInInApp) signInToClaude(); });

  // ── Chat ↔ Terminal conversion (AC7's two directions, BETA) ──────────────────────
  //
  // chat→terminal: "Continue in Terminal view" (the AskUserQuestion degrade escape hatch,
  // and ChatPane's own affordance) — dispose the chat session and resume the SAME
  // conversation UUID as a terminal agent, in place (same id-swap idiom as resumeSession).
  const resumeChatInTerminal = useCallback((cs: ChatSession) => {
    try { cs.dispose({ respawn: true }); } catch { /* best-effort */ }
    sessions.current.delete(cs.id);
    // A Codex conversation keeps its binding, so its terminal is `codex` on the same account.
    const s = spawn(cs.bypass, cs.claudeId, true, 'agent', '', '', true, '', false, '', false, DEFAULT_CHAT_MODE, cs.tool ? cs.accountId : '');
    setSessionList((prev) => prev.map((m) => (m.id === cs.id ? { ...m, id: s.id, kind: 'agent', bypass: s.bypass, claudeId: s.claudeId } : m)));
    setPanes((prev) => prev.map((p) => ({
      ...p,
      tabs: p.tabs.map((t) => (t === cs.id ? s.id : t)),
      active: p.active === cs.id ? s.id : p.active,
    })));
  }, [spawn]);

  // State 12's "Session ended" banner Resume — respawn the SAME conversation UUID as a
  // fresh chat session (the process exited; the conversation itself is intact on disk).
  // Mirrors `resumeChatInTerminal`'s dispose-then-respawn idiom but stays in chat.
  //
  // It carries THIS conversation's own settings across, not the project's current defaults —
  // model, effort, permission mode and chat mode all survive the restart. That is a
  // deliberate exemption from `spawn`'s centralized default resolution, on the same reasoning
  // the Delegate composer's is: the remembered default exists for spawns carrying NO
  // permission decision of their own, and resuming a conversation carries the one it is
  // already running under. `cs.bypass` is that answer — `setPermissionMode`'s ack keeps it in
  // lockstep with every accepted live switch (chatSession.ts's control-ack arm) — so
  // `explicitBypass` is set and it is used verbatim. Without that, a session the user moved to
  // `auto` would come back as `bypass` in a project whose remembered default never changed,
  // which is a silent privilege escalation one click deep.
  //
  // `targetBypass` is the deliberate exception, and it is what makes Bypass REACHABLE at all.
  // This function is also `changeChatPermissionMode`'s fallback, and that fallback is the only
  // path that delivers Bypass on a running chat: CLI 2.1.220 refuses every live switch INTO
  // bypass ("the session was not launched with --dangerously-skip-permissions"), so the switch
  // is always a respawn. Carrying `cs.bypass` there would respawn under the mode the user just
  // asked to LEAVE — the click would reconnect the session and land back on `auto`, forever.
  // So that caller passes the requested mode explicitly and this one honours it; every other
  // caller passes nothing and keeps the never-escalate guarantee above. The asymmetry is the
  // point: escalation happens only when a caller names it, never by inheriting a default.
  //
  // CAVEAT, stated rather than hidden: for a session whose socket is already gone (the case
  // this banner exists for), `cs.bypass` is the last value the process ACKNOWLEDGED. A live
  // switch attempted after the process died has no ack, so it is not reflected here. The
  // resumed session's trigger then shows what the new process is genuinely running (ChatPane
  // resolves it from the CLI's own `system:init`), so the indicator stays truthful even when
  // this seed is a beat behind.
  const resumeChatSession = useCallback((cs: ChatSession, targetBypass?: boolean, targetAccountId?: string, heldTexts: string[] = [], pick?: { model: string; effort: string }) => {
    // Captured BEFORE dispose, applied after the respawn — see `carryDraftInto`. This path is
    // also the permission-mode fallback, so it is the one a Bypass switch actually takes.
    const carried = cs.getModel().draft;
    // …and the QUEUE, for the same reason: a message typed while a turn ran sits in
    // `conv.queued`, which is per session and died with it. Every respawn ate it — and an
    // account switch is the respawn most likely to have one waiting, since the composer
    // queues behind the very message the server is holding.
    // A row still held from an EARLIER switch stays held: it rides ahead with this switch's.
    const oldQueued = cs.getModel().queued;
    const carriedQueue = queueToCarry(cs);
    const held = [...oldQueued.filter((q) => q.resubmit).map((q) => q.text), ...heldTexts];
    recordPhoneEvent('respawn', cs.claudeId, { reason: targetAccountId ? 'account' : targetBypass !== undefined ? 'mode' : 'resume' });
    traceRespawn('resumeChatSession', 'begin', {
      from: cs.id, claudeId: cs.claudeId,
      detail: { targetBypass, targetAccountId, fromAccountId: cs.accountId, mode: cs.mode, exited: cs.getModel().exited },
    });
    try { cs.dispose({ respawn: true }); } catch { /* best-effort */ }
    // This respawn carries the queue itself (`carryQueueInto` below): the phone's stored copy
    // goes first, so the new session restores nothing and each row arrives exactly once. The
    // carry then writes it again from the new session.
    if (vault) dropParked(vault, cs.claudeId);
    sessions.current.delete(cs.id);
    // `targetBypass` is the ONE thing this path does not carry over when it is passed: the
    // caller is asking for a mode this conversation is NOT running under yet (see the
    // parameter's contract above). Absent — the "Session ended · Resume" case — `cs.bypass`
    // stands, so a resume never escalates.
    const bp = targetBypass ?? cs.bypass;
    // The account is carried over like the model and the mode. `targetAccountId` is the
    // auto-switch / picker path asking for a DIFFERENT one: an account is `CLAUDE_CONFIG_DIR`,
    // read once at spawn, so moving it is a respawn — there is no live control request for it.
    const acct = targetAccountId ?? cs.accountId;
    let s: ChatSession | Session;
    try {
      // `pick`: a Super moved to another tool keeps its id and takes that tool's model and effort.
      s = spawn(bp, cs.claudeId, true, 'chat', '', pick ? pick.model : modelForSession(cs), true, '', false, pick ? pick.effort : effortForSession(cs), true, cs.mode, acct);
    } catch (err) {
      // The old session is already disposed and deleted, so a throw here leaves the roster
      // entry pointing at nothing — the orphan this trace exists to catch. Reported rather
      // than swallowed, then rethrown so behaviour is exactly what it was before.
      traceRespawn('resumeChatSession', 'failed', { from: cs.id, claudeId: cs.claudeId, detail: { error: String(err) } });
      throw err;
    }
    // `spawn` is typed as the Session|ChatSession union; the `'chat'` kind two lines up
    // provably took its chat arm, which is the same narrowing `changeChatMode` does by hand.
    // The carry stays ADJACENT to the spawn — `chat-draft-carry.test.ts` reads the proximity
    // as the guarantee, and the trace below is diagnostics that must not come between them.
    carryDraftInto(s as ChatSession, carried);
    carryQueueInto(s as ChatSession, held, carriedQueue);
    carryPendingVoice(cs, s);
    traceRespawn('resumeChatSession', 'spawned', { from: cs.id, to: s.id, claudeId: cs.claudeId, detail: { accountId: acct } });
    setSessionList((prev) => {
      const next = prev.map((m) => (m.id === cs.id ? { ...m, id: s.id, kind: 'chat' as const, bypass: s.bypass, claudeId: s.claudeId, mode: cs.mode } : m));
      // `Array.map` cannot report that it matched nothing, and a miss here is silent AND
      // terminal: the roster keeps the id of a session that no longer exists.
      traceRespawn('resumeChatSession', 'roster', { from: cs.id, to: s.id, detail: { matched: prev.some((m) => m.id === cs.id), rosterIds: prev.map((m) => m.id) } });
      return next;
    });
    setPanes((prev) => {
      traceRespawn('resumeChatSession', 'panes', { from: cs.id, to: s.id, detail: { matched: prev.some((p) => p.tabs.includes(cs.id)) } });
      return prev.map((p) => ({
        ...p,
        tabs: p.tabs.map((t) => (t === cs.id ? s.id : t)),
        active: p.active === cs.id ? s.id : p.active,
      }));
    });
    // Returned so the auto-switch arm can resubmit the turn the server held — without it the
    // user's message would be lost at exactly the moment the feature promises not to lose it.
    return s as ChatSession;
  }, [spawn, modelForSession, effortForSession, vault]);
  // The account watcher's restart path calls this through a ref — see `resumeChatRef`'s note
  // for why it can't call it directly. Assigned on every render so the ref never holds a
  // closure over a stale `spawn`.
  resumeChatRef.current = resumeChatSession;

  /**
   * Change how a live chat's agent is BRIEFED, by respawning it under the new brief.
   *
   * A mode is a `--append-system-prompt-file`, fixed when the process starts — there is no
   * live-switch control frame for it the way there is for permission mode. So this reuses the
   * resume path wholesale: same conversation UUID (`--resume`, transcript intact), same model,
   * effort, permission mode and half-typed draft (`carryDraftInto`), new mode. The composer's
   * menu says so out loud rather than letting the reconnect read as a glitch.
   *
   * The new append file alone does NOT reach the model: a resume restores the system prompt
   * from the transcript's snapshot. The server sees the mismatch on this respawn and tells the
   * conversation instead (src/server/chat-mode-drift.ts).
   */
  const changeChatMode = useCallback((sid: string, mode: ChatMode) => {
    const cs = sessions.current.get(sid);
    if (!cs || cs.kind !== 'chat') return;
    const chat = cs as ChatSession;
    if (chat.mode === mode) return; // picking the mode you are already in is not a restart
    const carried = chat.getModel().draft;  // BEFORE dispose — see `carryDraftInto`
    // What waits to be sent too: a message sent while the chat still connects lives only there.
    const carriedQueue = queueToCarry(chat);
    const held = chat.getModel().queued.filter((q) => q.resubmit).map((q) => q.text);
    traceRespawn('changeChatMode', 'begin', { from: chat.id, claudeId: chat.claudeId, detail: { fromMode: chat.mode, toMode: mode } });
    try { chat.dispose({ respawn: true }); } catch { /* best-effort */ }
    if (vault) dropParked(vault, chat.claudeId); // the carry writes the phone's stored copy again
    sessions.current.delete(chat.id);
    // Same B3 call shape as `resumeChatSession` above — `explicitBypass` with `bp = cs.bypass`,
    // so switching Basic → Develop can never also switch `auto` → `bypass`.
    let s: ChatSession | Session;
    try {
      s = spawn(chat.bypass, chat.claudeId, true, 'chat', '', modelForSession(chat), true, '', false, effortForSession(chat), true, mode);
    } catch (err) {
      traceRespawn('changeChatMode', 'failed', { from: chat.id, claudeId: chat.claudeId, detail: { error: String(err) } });
      throw err;
    }
    carryDraftInto(s as ChatSession, carried);  // union → chat arm, as above (kept adjacent to the spawn)
    carryQueueInto(s as ChatSession, held, carriedQueue);
    carryPendingVoice(chat, s);
    traceRespawn('changeChatMode', 'spawned', { from: chat.id, to: s.id, claudeId: chat.claudeId, detail: { mode } });
    setSessionList((prev) => {
      traceRespawn('changeChatMode', 'roster', { from: chat.id, to: s.id, detail: { matched: prev.some((m) => m.id === chat.id), rosterIds: prev.map((m) => m.id) } });
      return prev.map((m) => (m.id === chat.id ? { ...m, id: s.id, kind: 'chat' as const, bypass: s.bypass, claudeId: s.claudeId, mode } : m));
    });
    setPanes((prev) => {
      traceRespawn('changeChatMode', 'panes', { from: chat.id, to: s.id, detail: { matched: prev.some((p) => p.tabs.includes(chat.id)) } });
      return prev.map((p) => ({
        ...p,
        tabs: p.tabs.map((t) => (t === chat.id ? s.id : t)),
        active: p.active === chat.id ? s.id : p.active,
      }));
    });
  }, [spawn, modelForSession, effortForSession, vault]);

  /**
   * The model picker's cross-tool pick (Track T W4). A chat with history CONTINUES on the other
   * tool in place (owner 2026-12-15, "bu sessiona da devam eder misin"): same tab, same id, one
   * thread. The owner confirms once that its text goes to the other vendor; the server keeps the
   * part it leaves in the pane's thread (pane-thread.ts) and prepares the seed the next turn
   * carries. A chat with nothing said yet simply starts fresh on the other tool in this tab. A
   * refusal leaves everything as it was. Effort and account stay the new tool's own; mode,
   * permission and an unsent draft carry over.
   */
  const pickChatTool = useCallback(async (sid: string, tool: ChatTool, pickedModel = '') => {
    const cs = sessions.current.get(sid);
    if (!cs || cs.kind !== 'chat') return;
    const chat = cs as ChatSession;
    // The rail decides, not the wire tool (plan openrouter-modeller D6): Codex and an OpenRouter
    // model both run on Codex, yet a move between them is a move to another vendor.
    const fromModel = modelForSession(chat);
    const fromRail = railOf(chat.tool, fromModel);
    if (fromRail === railOf(tool, pickedModel)) return;
    const vendorMove = chat.tool === tool;
    // The Super Agent never runs on an OpenRouter model (its rail is passive there).
    if (vendorMove && chat.mode === 'super') return;
    const fresh = !chat.busy && chat.getModel().items.length === 0;
    // The Super Agent is ONE conversation id per project (the server refuses any other as a
    // second Super, field 2026-12-15: a Super moved to Codex under a new id sat on "Reconnecting…"
    // forever). It moves to the other tool IN PLACE: same id, restarted on that tool, its text
    // carried by the same confirmed hand-off a plain chat's switch uses.
    // A plain chat with history moves the same way: one thread, never a second tab beside it.
    // Codex <-> OpenRouter is never in place: an OpenAI thread is not resumed on another provider,
    // so the conversation goes to a NEW pane with its summary.
    const inPlace = !vendorMove && (chat.mode === 'super' || !fresh);
    const carried = fresh ? chat.getModel().draft : '';
    const claudeId = inPlace ? chat.claudeId : newClaudeId();
    // The new chat's first message when a conversation was carried: it picks up at once, as the
    // confirm promised, instead of waiting blank for the owner to say something (field 2026-12-15:
    // a Codex chat out of its usage limit opened an empty Claude chat that looked like nothing
    // had been handed over). The hook adds the carried text to exactly this turn.
    let opening = '';
    if (!fresh) {
      // The tool's own name and vendor, as the registry lists them (`/api/agent-runtime/tools`).
      const name = toolLabel(tool, undefined, pickedModel);
      const ok = await confirmAction({
        title: tRef.current('chat.toolHandoff.title').replace('{tool}', name),
        // A reply running now stops at the move (the chat restarts on the other tool): said, not hidden.
        body: tRef.current('chat.toolHandoff.body').replaceAll('{tool}', name).replace('{vendor}', isOpenRouterModel(pickedModel) ? name : findRuntimeTool(tool || null)?.vendor ?? name)
          + (chat.busy ? ` ${tRef.current('chat.toolHandoff.busy')}` : ''),
        confirmLabel: tRef.current('chat.toolHandoff.confirm'),
        cancelLabel: tRef.current('chat.toolHandoff.cancel'),
      });
      if (!ok) return;
      try {
        const openrouter = fromRail === OPENROUTER_RAIL ? 'from' : isOpenRouterModel(pickedModel) ? 'to' : undefined;
        const r = await scopedApi.post<{ seeded?: boolean }>('/agent/tool-handoff', { from: isDefaultTool(chat.tool) ? defaultToolId() : chat.tool, to: isDefaultTool(tool) ? defaultToolId() : tool, id: chat.claudeId, pane: claudeId, ...(openrouter ? { openrouter } : {}) });
        if (r?.seeded) opening = tRef.current('chat.toolHandoff.continue').replace('{tool}', toolLabel(chat.tool, undefined, fromModel));
      } catch (err) {
        void confirmAction({ title: tRef.current('chat.toolHandoff.failed'), body: err instanceof Error ? err.message : String(err), confirmLabel: tRef.current('chat.toolHandoff.ok') });
        return;
      }
    }
    bindChatTool(claudeId, tool);
    if (inPlace) {
      // Another tool never inherits this one's effort or account; the model is the owner's pick.
      // The draft and queue ride the respawn (`resumeChatSession`).
      noteChatModelPick(claudeId, pickedModel);
      resumeChatSession(chat, undefined, '', [], { model: pickedModel, effort: '' });
      return;
    }
    bindChatAgent(claudeId, '');
    try { chat.dispose(); } catch { /* best-effort */ }
    sessions.current.delete(chat.id);
    // Another tool never inherits this one's effort or account; the model is the owner's pick.
    noteChatModelPick(claudeId, pickedModel);
    const s = spawn(chat.bypass, claudeId, false, 'chat', opening, pickedModel, true, '', false, '', true, chat.mode, '') as ChatSession;
    carryDraftInto(s, carried);
    if (carried) clearDraft(vault, chat.claudeId);
    carryPendingVoice(chat, s);
    const meta: SessionMeta = {
      id: s.id, title: titleFor(s), kind: 'chat', bypass: s.bypass, claudeId,
      ...(chat.mode !== DEFAULT_CHAT_MODE ? { mode: chat.mode } : {}),
    };
    setSessionList((prev) => prev.map((m) => (m.id === chat.id ? meta : m)));
    setPanes((prev) => prev.map((p) => ({
      ...p,
      tabs: p.tabs.map((t) => (t === chat.id ? s.id : t)),
      active: p.active === chat.id ? s.id : p.active,
    })));
  }, [spawn, modelForSession, effortForSession, vault, scopedApi, resumeChatSession]);

  /**
   * The `bypass` segment in ONE chat composer. Switches THAT conversation, and remembers the
   * choice as this project's default for the next one.
   *
   * IT USED TO SWITCH EVERY CHAT IN THE VAULT, and that was the defect, not the design going
   * missing. The mode was modelled as one project-wide setting, so the loop pushed
   * `set_permission_mode` into every live session — and because CLI 2.1.220+ REFUSES every
   * live switch into bypass, "apply to all" meant "respawn all". One click on one composer
   * therefore restarted five panes the user had not touched, and each restart is a real
   * dispose→`--resume` round trip with a real chance of coming back wrong. It also drove the
   * conversation loss: N simultaneous respawns block the event loop on N synchronous
   * `claude` spawns, the server's resume hand-off wait is starved, and a resume that cannot
   * take its conversation silently starts an unpinned new one (see
   * `RESUME_HANDOFF_MIN_POLLS` in `src/server/routes/agent-chat.ts`). A blank pane, for a
   * conversation nobody asked to change.
   *
   * So the write follows the READ, which was already per-session: the composer's indicator
   * has always shown the CLI's own `permissionMode` for that pane (see ChatPane's note on
   * `inBypass`), precisely because a Plan→Develop hand-off can run `auto` inside a
   * bypass-remembered project. One control now reads and writes the same scope.
   *
   * Three things still happen, two of them narrowed to `sid`:
   *   1. remembered      — persisted per vault, so every FUTURE chat spawns under it
   *                        (`spawn`'s chat arm) and it survives a relaunch (the roster file
   *                        carries it; localStorage does not survive the fresh loopback port),
   *   2. applied now     — THIS conversation switches without being restarted
   *                        (`set_permission_mode`), because a chip that reads "bypass" while
   *                        the running process is still on `auto` is simply lying,
   *   3. or else resumed — if the CLI rejects the live switch (always, for →bypass), THIS
   *                        conversation alone is respawned with `--resume` under the new mode.
   */
  const changeChatPermissionMode = useCallback((sid: string, mode: 'auto' | 'bypass') => {
    // Eagerly, so any spawn in THIS tick that resolves the project default (a brand-new chat,
    // a Delegate launch) reads the mode just chosen rather than the one being replaced. The
    // fallback respawn below does NOT rely on this — it is handed the requested mode as an
    // argument, because a session-scoped decision must not be delivered by a project-wide ref.
    chatPermissionModeRef.current = mode;
    // Persist under THIS vault's key and announce on THIS instance's bus, which is also what
    // feeds our own `useInstanceEvent` above and moves the state — one write path, no
    // second `setChatPermissionMode` here that could disagree with what was stored.
    writeChatPermissionMode(bus, vault, mode);
    // The roster entry records the mode this TAB is moving to, so the relaunch restores it
    // under the mode it was actually running (the hydrate spawn passes `explicitBypass`).
    // Optimistic on purpose: both routes below — the live switch and the respawn fallback —
    // land on exactly `mode`, and the respawn's own roster remap re-states it from the new
    // session a beat later.
    pickedBypassRef.current.add(sid);
    setSessionList((prev) => prev.map((m) => (m.id === sid ? { ...m, bypass: mode === 'bypass' } : m)));
    const s = sessions.current.get(sid);
    if (!s || s.kind !== 'chat') return;
    const cs = s as ChatSession;
    cs.setPermissionMode(mode, () => resumeChatSession(cs, mode === 'bypass'));
  }, [bus, vault, resumeChatSession]);

  // The chat banner's "Sign in", for the ACCOUNT this conversation runs on.
  //
  // `signInToClaude` above opens a plain shell, and a plain shell has no `CLAUDE_CONFIG_DIR`:
  // its `claude auth login` signs in the machine's own `~/.claude`. For a chat running on a
  // connected second account that is the wrong credential store, so the banner came straight
  // back however many times the user signed in (Faruk, Slack 2026-09-30). A connected account
  // signs in again through its own sandbox instead (`/agent/accounts/relogin`, browser OAuth,
  // no terminal needed), and the conversation resumes on it. The server answers
  // `primary_account` for the machine's own account, which keeps the terminal flow.
  const signInChatAccount = useCallback(async (cs?: ChatSession) => {
    if (cs) {
      try {
        await api.post('/agent/accounts/relogin', cs.accountId ? { id: cs.accountId } : {});
        resumeChatSession(cs);
        return;
      } catch (err) {
        if (!(err instanceof RequestError) || err.code !== 'primary_account') throw err;
      }
    }
    if (canSignInInApp) signInToClaude();
  }, [resumeChatSession, canSignInInApp, signInToClaude]);

  /**
   * Plan → Develop: the hand-off behind a plan agent's "Go to development" button.
   *
   * Opens a NEW chat in Develop mode seeded with the task slug, then closes the plan tab. The
   * owner chose a new session over an in-place `/clear` so the plan transcript stays auditable
   * — this is the code half of that decision.
   *
   * Two orderings are load-bearing:
   *
   *   SPAWN BEFORE CLOSE. `closeSessionById` drops any pane left with zero tabs, so closing
   *   first would delete the pane the new tab is meant to land in whenever the plan tab was
   *   alone in it. The new tab is registered at the plan tab's own index in the plan tab's own
   *   pane, so the work stays where the user was looking.
   *
   *   NEVER ESCALATES. `bp = false` WITH `explicitBypass = true` (params 1 and 11). Without
   *   the explicit flag `spawn`'s chat arm would discard that `false` and adopt the project's
   *   REMEMBERED mode instead — so inside a bypass-remembered project, a button an AGENT wrote
   *   into its own message would have launched a session with every permission pre-granted.
   *   A hand-off carries no permission decision of its own, so it takes the safe one; the user
   *   can still raise it deliberately from the composer.
   */
  const handoffToDevelop = useCallback((cs: ChatSession, taskSlug: string) => {
    void (async () => {
      // The Develop session inherits NOTHING but the task file, so a plan that never reached
      // it is lost the moment this tab closes. Refuse while the task is missing a part the
      // Plan briefing requires (lib/handoff-readiness.ts on the server, the same check as
      // `dreamcontext tasks ready`). Fails OPEN on a failed request: the check is a guard on
      // the plan's completeness, and an unreachable guard must not strand a finished plan.
      try {
        const r = await scopedApi.get<{ ready: boolean; gaps: Array<{ field: string; problem: string }> }>(
          `/tasks/${encodeURIComponent(taskSlug)}/readiness`,
        );
        if (!r.ready) {
          // Never `alert()`: wry's WKWebView implements none of WebKit's JavaScript panel
          // methods, so in the desktop app an alert shows nothing and this button read as
          // dead (owner report 09-26). `confirmAction` works in every shell — and the refusal
          // gets a next step instead of a dead end: one click asks the planner to fill the gaps.
          const gaps = r.gaps.map((g) => `• ${g.field}: ${g.problem}`).join('\n');
          const askPlanner = await confirmAction({
            title: 'This plan is not ready for development yet',
            body: `The new session would start without:\n\n${gaps}\n\nAsk the planning agent to fill these into the task, then click the button again.`,
            confirmLabel: 'Ask the planner',
            cancelLabel: 'Close',
          });
          if (askPlanner) {
            postToSession(cs, `The "Go to development" hand-off for \`${taskSlug}\` was refused — the task is missing:\n\n${gaps}\n\n`
              + `Fill each into the task with \`dreamcontext tasks insert ${taskSlug} <section> "…"\`, confirm \`dreamcontext tasks ready ${taskSlug}\` passes, then offer the develop button again.`);
          }
          return;
        }
      } catch (err) {
        console.warn('[agent-surface] Plan→Develop readiness check failed; handing off anyway:', err);
      }
      let prepared: { inline: string; token: string };
      try {
        prepared = await preparePrompt(vault, developKickoffPrompt(taskSlug));
      } catch (err) {
        // `mintPromptToken` rejects rather than degrading to an unseeded session (see its
        // doc). Say so instead of opening a Develop tab that has no idea what it is for.
        console.error('[agent-surface] Plan→Develop hand-off could not prepare its prompt:', err);
        void confirmAction({
          title: 'Could not open the development session',
          body: `${taskSlug}\n\n${err instanceof Error ? err.message : String(err)}`,
          confirmLabel: 'OK',
          cancelLabel: 'Close',
        });
        return;
      }
      // A Codex plan is built on Codex: its model means nothing to Claude.
      const developId = newClaudeId();
      if (cs.tool) bindChatTool(developId, cs.tool);
      // The plan's model is the owner's only if the plan conversation's was (its pick record).
      carryChatModelPick(cs.claudeId, developId);
      const s = spawn(false, developId, false, 'chat', prepared.inline, modelForSession(cs), true, prepared.token, false, effortForSession(cs), true, 'develop');
      const meta: SessionMeta = {
        // Opens under the task's name read as words, and `titleByAgent` lets the Develop agent
        // replace it with a real one — the slug alone (`her-ders-ve-program-…`) is unreadable
        // and, outside DEFAULT_TAB_TITLE_RE, used to be stuck there for good.
        id: s.id, title: cleanTabTitle(taskSlug) ?? taskSlug, titleByAgent: true, kind: 'chat', bypass: s.bypass, claudeId: s.claudeId, mode: 'develop',
      };
      // Land at the plan tab's index in the plan tab's pane. Both lookups run BEFORE the close
      // below, while that tab still exists; `-1`/`undefined` degrade to "append to the focused
      // pane", which is where a new tab goes anyway.
      const planPane = panes.find((p) => p.tabs.includes(cs.id));
      const at = planPane ? planPane.tabs.indexOf(cs.id) : -1;
      // admitTab: exempt (Plan→Develop opens the new chat before it closes the old one).
      setSessionList((prev) => [...prev, meta]);
      setPanes((prev) => prev.map((p) => {
        if (planPane && p.id !== planPane.id) return p;
        if (!planPane && p.id !== activePaneId) return p;
        const tabs = [...p.tabs];
        tabs.splice(at >= 0 ? at : tabs.length, 0, s.id);
        return { ...p, tabs, active: s.id };
      }));
      if (planPane) setActivePaneId(planPane.id);
      closeSessionById(cs.id);
    })();
  }, [spawn, vault, scopedApi, panes, activePaneId, closeSessionById, modelForSession, effortForSession]);

  // ChatPane's "Open in app ↗" (state 3 — a dreamcontext entity referenced from chat).
  // AgentSurface is mounted beside Shell (under `ProjectInstance`) with no direct handle on
  // Shell's navigation state, so this collapses the overlay and fires the event
  // `AgentPageNavBridge` listens for, which does the actual `nav.navigate()`.
  //
  // On the INSTANCE bus. `id` is a task/knowledge slug that means something in exactly one
  // vault: broadcast, every mounted project's bridge would navigate, and all but one would
  // be deep-linking to a slug that does not exist in their brain.
  const onOpenAppPage = useCallback((page: ChatOpenPage, id: string) => {
    setExpanded(false);
    emitInstance(bus, 'dreamcontext-agent-open-page', { page, id });
  }, [bus]);

  // terminal→chat: the per-tab "Open in Chat (BETA)" action (AgentTabs). CLOSE-FIRST
  // semantics — the chat route keeps its OWN `liveConversations` guard Set (server-side,
  // per-route; it cannot see the terminal route's hold on this conversation), so disposing
  // the terminal session BEFORE spawning the chat resume avoids a live dual-attach on one
  // transcript. Works for both a LIVE and a DORMANT agent tab (dispose is a no-op on a
  // dormant tab; the saved claudeId still resumes as chat either way). Conversation identity
  // (the UUID) is preserved via --resume; if the terminal's transcript hadn't flushed yet at
  // dispose time, the chat resume fresh-pins the same UUID exactly as the terminal's own
  // fresh-fallback (agent-terminal.ts:1234) — continuity of identity, not in-memory
  // scrollback (see the plan's scope call H).
  const openAgentInChat = useCallback((sid: string) => {
    const meta = sessionList.find((m) => m.id === sid);
    if (!meta || meta.kind !== 'agent') return;
    traceRespawn('openAgentInChat', 'begin', { from: sid, claudeId: meta.claudeId, detail: { dormant: meta.dormant } });
    try { sessions.current.get(sid)?.dispose(); } catch { /* best-effort */ }
    sessions.current.delete(sid);
    // `ReturnType<typeof spawn>`, deliberately, rather than naming either arm: this path
    // reads only `id`/`bypass`/`claudeId`, which both arms carry, and it converts a TERMINAL
    // session — spelling a chat type here would misfile it as a chat→chat respawn (the
    // bucketing `chat-draft-carry.test.ts` does, and it would then demand a draft carry that
    // a PTY readline cannot supply).
    let cs: ReturnType<typeof spawn>;
    try {
      cs = spawn(meta.bypass, meta.claudeId, true, 'chat');
    } catch (err) {
      traceRespawn('openAgentInChat', 'failed', { from: sid, claudeId: meta.claudeId, detail: { error: String(err) } });
      throw err;
    }
    traceRespawn('openAgentInChat', 'spawned', { from: sid, to: cs.id, claudeId: cs.claudeId });
    setSessionList((prev) => {
      traceRespawn('openAgentInChat', 'roster', { from: sid, to: cs.id, detail: { matched: prev.some((m) => m.id === sid), rosterIds: prev.map((m) => m.id) } });
      return prev.map((m) => (m.id === sid ? { ...m, id: cs.id, kind: 'chat' as const, bypass: cs.bypass, claudeId: cs.claudeId, dormant: false } : m));
    });
    setPanes((prev) => {
      traceRespawn('openAgentInChat', 'panes', { from: sid, to: cs.id, detail: { matched: prev.some((p) => p.tabs.includes(sid)) } });
      return prev.map((p) => ({
        ...p,
        tabs: p.tabs.map((t) => (t === sid ? cs.id : t)),
        active: p.active === sid ? cs.id : p.active,
      }));
    });
    setExpanded(true);
  }, [sessionList, spawn]);

  // Focus a session's terminal + clear its attention badge.
  const focusTerm = useCallback((sid: string) => {
    const s = sessions.current.get(sid);
    if (s) { if (s.attention) { s.attention = false; bumpStatus(); } s.focus(); }
  }, []);

  // Focus AFTER the layout effect has (re)appended the container into its new slot.
  // A drop mutates `panes` → the move/append happens in the post-render layout effect,
  // so an immediate `focusTerm` would fire while the container is still parked in the
  // garage (offsetParent null → focus no-ops). Deferring a frame lands focus on the
  // freshly-split/combined pane so it's typable without a stray click.
  const focusTermSoon = useCallback((sid: string) => {
    requestAnimationFrame(() => focusTerm(sid));
  }, [focusTerm]);

  // Minimize a session OUT of the panes (frees its terminal space) → it becomes a corner
  // progress chip while the overlay stays open. The session keeps running in the garage;
  // nothing is torn down. The reconcile effect skips minimized ids so it isn't re-placed.
  const minimizeSession = useCallback((sid: string) => {
    setMinimizedIds((prev) => (prev.includes(sid) ? prev : [...prev, sid]));
    setPanes((prev) => prev.map((p) => removeFromPane(p, sid)).filter((p) => p.tabs.length > 0));
  }, []);

  // Restore a minimized session back into the layout as its OWN pane (reappears
  // side-by-side) and focus it.
  const restoreMinimized = useCallback((sid: string) => {
    // It opens in the window it was minimized in: that window comes forward first.
    revealTabRef.current(sid);
    setMinimizedIds((prev) => prev.filter((x) => x !== sid));
    const pid = nextPaneId();
    // New shell: into the pane on screen, where it gets a window of its own (`oneChatPerPane`).
    const into = windowed ? panesRef.current.find((p) => p.id === activePaneIdRef.current) ?? panesRef.current[0] : undefined;
    setPanes((prev) => (prev.some((p) => p.tabs.includes(sid))
      ? prev
      : into ? prev.map((p) => (p.id === into.id ? { ...p, tabs: [...p.tabs, sid], active: sid } : p))
        : [...prev, { id: pid, tabs: [sid], active: sid }]));
    setActivePaneId(into?.id ?? pid);
    focusTermSoon(sid);
  }, [focusTermSoon, windowed]);

  // Click a tab → make it that pane's active session + action-focus the pane.
  const selectTab = useCallback((paneId: string, sid: string) => {
    setPanes((prev) => prev.map((p) => (p.id === paneId ? { ...p, active: sid } : p)));
    setActivePaneId(paneId);
    focusTerm(sid);
  }, [focusTerm]);

  // Click a collapsed dock chip → expand + bring its session forward in its pane.
  const focusSession = useCallback((sid: string) => {
    // A tab in another chat window brings that window forward first (D8).
    const shown = revealTab(sid) ?? panes;
    setPanes((prev) => prev.map((p) => (p.tabs.includes(sid) ? { ...p, active: sid } : p)));
    const owner = shown.find((p) => p.tabs.includes(sid));
    if (owner) setActivePaneId(owner.id);
    focusTerm(sid);
  }, [panes, focusTerm, revealTab]);

  // ── Past chats: reopen a conversation that no longer has a tab ────────────────────
  //
  // Claude Code keeps every conversation this project has ever had on disk, and `--resume`
  // reopens any of them — but the surface could only ever reach the ones still holding a
  // roster entry, so closing a tab lost the chat. `ChatHistoryPicker` lists the rest
  // (`GET /api/agent/chat-sessions`); picking one lands here and becomes an ordinary
  // resumed tab — the same path `resumeSession` walks for a dormant roster entry, just
  // sourced from disk instead of from the roster.
  //
  // A conversation that IS already open is brought forward instead of resumed: two live
  // CLIs `--resume`d onto one transcript would interleave their appends, and neither
  // would see the other's turns.
  const resumePastSession = useCallback((past: PastSession, reattach: '' | '1' | 'passive' = '') => {
    // A stored chat the phone's restore left alone (only a phone fills this) reopens the way it last
    // ran, as a restore does, whichever way it was opened: its row, a notification, History.
    const kept = unrestoredRef.current.find((m) => m.kind === 'chat' && m.sessionId === past.id);
    setHistoryOpen(false);
    setExpanded(true);
    if (openInSuperWindowRef.current(past)) return;
    // The Super Agent's conversation is never reopened as a tab: the hand-over button is its
    // only way in (plan-r7 D1, D9).
    if (past.id === superStateRef.current?.session) return;
    // Decided on the tab list as it is NOW, never the one of the render that made this callback:
    // a caller that awaits (the phone's member wake, up to 18 s) and drops a tab first would
    // otherwise find the tab it just dropped, focus a dead id and open nothing.
    const existing = sessionListRef.current.find((m) => m.claudeId === past.id);
    if (existing) {
      // Open in another chat window: that window comes forward (D8). A new resume below lands
      // in the window on screen.
      revealTab(existing.id);
      if (existing.dormant) resumeSession(existing.id);
      else if (minimizedIds.includes(existing.id)) restoreMinimized(existing.id);
      else focusSession(existing.id);
      return;
    }
    // Resumed in the CURRENTLY chosen Agent screen, like every other resume path — the
    // transcript is the conversation, not the surface it was originally typed into. `reattach`
    // '1' (Mac mode's drawer): adopt the live chat even from the screen holding it.
    if (!admitTab()) return;
    // A chat on another tool reopens as a chat on it: it has no terminal surface.
    // A notification's link names neither tool nor title: the stored chat does.
    const tool = past.tool || kept?.tool;
    if (tool) bindChatTool(past.id, tool);
    const launch = kept ? launchFromSaved(kept) : {};
    const keptMode = knownChatMode(kept?.mode) ?? DEFAULT_CHAT_MODE;
    if (kept) bindChatAgent(past.id, kept.agent ?? '');
    const s = reattach || kept ? spawn(kept ? kept.bypass : bypass, past.id, true, 'chat', '', launch.model ?? '', true, '', false, launch.effort ?? '', !!kept, keptMode, launch.account ?? '', '', reattach) : spawn(bypass, past.id, true, chatToolFor(past.id) ? 'chat' : claudeKind);
    // Titled with the row's own label rather than "Chat 7": it is the only thing that tells two
    // resumed tabs apart. A remembered tab name (`named`) comes back whole — it was a tab title
    // once, and clipping it would also overwrite the stored name with its stub; a first prompt
    // is clipped. Either falls outside DEFAULT_TAB_TITLE_RE, so auto-titling leaves it alone.
    const title = !past.named && past.title.length > 34 ? `${past.title.slice(0, 33).trimEnd()}…` : past.title || kept?.title;
    const row: SessionMeta = {
      id: s.id, title: title || titleFor(s), kind: s.kind, bypass: s.bypass, claudeId: s.claudeId,
      ...(kept ? { mode: keptMode, ...(kept.agent ? { agent: kept.agent } : {}), ...(kept.titleByAgent ? { titleByAgent: true } : {}) } : {}),
    };
    sessionListRef.current = [...sessionListRef.current, row];
    setSessionList((prev) => [...prev, row]);
    const panesNow = panesRef.current;
    if (panesNow.length === 0) {
      const pid = nextPaneId();
      setPanes([{ id: pid, tabs: [s.id], active: s.id }]);
      setActivePaneId(pid);
    } else {
      const apid = panesNow.some((p) => p.id === activePaneIdRef.current) ? activePaneIdRef.current : panesNow[0].id;
      setPanes((prev) => prev.map((p) => (p.id === apid ? { ...p, tabs: [...p.tabs, s.id], active: s.id } : p)));
      setActivePaneId(apid);
    }
  }, [
    minimizedIds, resumeSession, restoreMinimized, focusSession,
    spawn, bypass, claudeKind, revealTab, admitTab,
  ]);

  // ── Mac mode: adopt a chat the Mac runs (the phone drawer's "Mac'te açık") ───────────
  const adoptLiveChat = useCallback((chat: LiveChatWire) => {
    resumePastSession({ id: chat.conversationId, title: chat.title || 'Chat', named: true, updatedAt: Date.now(), preview: '', ...(chat.tool ? { tool: chat.tool } : {}) } as unknown as PastSession, '1');
  }, [resumePastSession]);
  // The phone opens a handed-over Super Agent as an ordinary chat tab on its conversation. The
  // Mac decides it is a MIRROR (agent-chat.ts `phoneSuperOpen`): never `reattach=1`, so not even a
  // Mac that had stopped recognising the session would evict the window that holds it.
  const openSuperOnPhone = useCallback((row: SuperChatWire, title?: string) => {
    rememberSuperMirrorIds([row.conversationId]);
    // A project's main agent is the project (owner 2026-12-13, `lib/agentName.ts`); a member's
    // mirror (plan-r10 AC9) is named by the member, so the owner never thinks he writes to main.
    resumePastSession({ id: row.conversationId, title: title || superAgentName(row.vault), named: true, updatedAt: Date.now(), preview: '' } as unknown as PastSession, 'passive');
  }, [resumePastSession]);
  // A Super the Mac runs no process for (an app restart, a reap): the phone asks the Mac to start
  // it, as a Telegram message does (superWake.ts), while its mirror says Starting. Up: the mirror
  // reconnects now instead of on its backoff. Refused: the mirror says why, with a tap to retry.
  /** How long a recorded start may say Starting with no mirror up before it offers Start again. */
  const PHONE_START_STALE_MS = 90_000;
  /** A member already up joins well inside this, so only a real start says Starting. */
  const MEMBER_STARTING_SAID_MS = 1_500;
  /** Conversations the phone already started once on its own (the sweep's one auto-wake each). */
  const autoWokeRef = useRef(new Set<string>());
  const wakePhoneSuper = useCallback((conversationId: string, superId?: string) => {
    const go = () => {
      setMirrorWake(conversationId, { state: 'starting' });
      void wakeSuperOnMac(scopedApi, superId).then((r) => {
        if (r === 'off' || r === 'failed') { setMirrorWake(conversationId, { state: r, retry: go }); return; }
        // A start the Mac took that never brings the mirror up (it died on the way) does not say
        // Starting for ever: the record is cleared once the mirror opens, so one still there is stale.
        window.setTimeout(() => {
          if (mirrorWakeOf(conversationId)?.state === 'starting') setMirrorWake(conversationId, { state: 'closed', retry: go });
        }, PHONE_START_STALE_MS);
        if (r !== 'live') return;
        const meta = sessionListRef.current.find((m) => m.claudeId === conversationId);
        const s = meta ? sessions.current.get(meta.id) : undefined;
        if (s && s.kind === 'chat') (s as ChatSession).reconnectSoon();
      });
    };
    go();
  }, [scopedApi]);
  // ── Run sleep agent (from the header's Sleep-debt tracker) ────────────────────────
  // Spawn a dedicated "Sleep" agent that auto-runs the project's consolidation flow, and
  // leave the overlay COLLAPSED so it surfaces as a running chip in the bottom-right dock —
  // the user watches it there and can click in to follow along. Guarded on the agent
  // prerequisites (desktop + node-pty + claude CLI) and on the surface being enabled; a
  // second request while a live Sleep session already exists just brings that one forward
  // instead of spawning a duplicate consolidation.
  // Version handshake (the same shared query as App's StaleServerBanner). The auto-submit
  // sleep prompt rides the WS `&prompt=` param, which only THIS server build understands —
  // against a stale server (pre-drift-watch, or the ≤30s upgrade window) neither side
  // would submit it and the sleep would silently no-op. Not-current (including health not
  // loaded yet / errored — the policy lives in useServerHealth) → degrade to the
  // type-without-submit path: the prompt lands visibly in the readline and the user
  // presses Enter. Degrading works against ANY server; assuming "current" against a
  // genuinely stale one drops the prompt with no fallback armed.
  const { serverCurrent } = useServerHealth();

  // Re-issue a prompt into an idle EXISTING session, per its surface: a terminal types the
  // prompt then submits with a delayed Enter (the readline needs a beat); a chat submits
  // through its own send() (its sendText only appends to the composer draft — a trailing
  // '\r' would never submit it).
  const resubmitPrompt = useCallback((sid: string, prompt: string) => {
    const live = sessions.current.get(sid);
    if (!live || live.status === 'closed' || live.busy || live.asking) return;
    if (live.kind === 'chat') { (live as ChatSession).send(prompt); return; }
    live.sendText(prompt);
    setTimeout(() => {
      const s2 = sessions.current.get(sid);
      if (s2 && s2.status !== 'closed') s2.sendText('\r');
    }, 200);
  }, []);

  const runSleepAgent = useCallback(() => {
    if (!canSpawn) return;
    const existing = sessionList.find((m) => !m.dormant && m.title === SLEEP_AGENT_TITLE);
    if (existing) {
      setExpanded(true);
      focusSession(existing.id);
      // The Sleep session is still open from a prior run. If it's idle (a previous
      // consolidation finished and it's sitting at the prompt), re-issue the sleep flow so
      // a fresh "Run sleep agent" actually starts a NEW sleep instead of silently focusing a
      // done session. If it's still busy mid-run — or blocked on a question — just surface
      // it; injecting text would corrupt the active turn (or answer the dialog). (During an
      // in-flight sleep the header button is disabled, so this idle re-issue is the
      // realistic path back in.)
      resubmitPrompt(existing.id, sleepPrompt);
      return;
    }
    if (!admitTab()) return;
    // Sleep runs on the tool of the chat the owner is in (TABLO row 43): a Codex or Antigravity
    // chat's Sleep tab is a chat on that tool, which reads the prompt in its own words.
    const focusedMeta = sessionList.find((m) => m.id === focusedSessionId);
    const sleepTool = focusedMeta?.claudeId ? chatToolFor(focusedMeta.claudeId) : '';
    const sleepId = sleepTool ? newClaudeId() : undefined;
    if (sleepId) bindChatTool(sleepId, sleepTool);
    const s = sleepTool
      ? spawn(bypass, sleepId, false, 'chat', sleepPrompt, '', true, '', false, '', false, DEFAULT_CHAT_MODE, '')
      : spawn(bypass, undefined, false, claudeKind, sleepPrompt, '', serverCurrent);
    setSessionList((prev) => [...prev, { id: s.id, title: SLEEP_AGENT_TITLE, kind: s.kind, bypass: s.bypass, claudeId: s.claudeId }]);
    const pid = nextPaneId();
    setPanes((prev) => [...prev, { id: pid, tabs: [s.id], active: s.id }]);
    setActivePaneId(pid);
  }, [caps, agentSettings.enabled, sessionList, spawn, bypass, focusSession, serverCurrent, claudeKind, claudeReady, resubmitPrompt, focusedSessionId, sleepPrompt]);

  // This project's tracker only. A consolidation rewrites one brain; on `window` a single
  // click would start one in every project the chip strip is holding.
  useInstanceEvent(RUN_SLEEP_AGENT_EVENT, () => runSleepAgent());

  // ── Run brain-resolve agent (the sidebar's one-click "Resolve with AI") ──────────
  // Spawn a dedicated "/dream-sync" session that reconciles the deferred team merge,
  // fully autonomously, and EXPAND the overlay so the user can watch progress (a merge
  // resolution is something they'll want to see, unlike a background sleep). Same guards
  // + dedup + version-handshake as runSleepAgent. When it finishes, the sidebar's
  // brain-status poll flips back to "Synced" on its own (pendingAgentMerge → false).
  const runBrainResolveAgent = useCallback(() => {
    if (!canSpawn) return;
    const existing = sessionList.find((m) => !m.dormant && m.title === BRAIN_RESOLVE_TITLE);
    if (existing) {
      setExpanded(true);
      focusSession(existing.id);
      resubmitPrompt(existing.id, BRAIN_RESOLVE_PROMPT);
      return;
    }
    if (!admitTab()) return;
    const s = spawn(bypass, undefined, false, claudeKind, BRAIN_RESOLVE_PROMPT, '', serverCurrent);
    setSessionList((prev) => [...prev, { id: s.id, title: BRAIN_RESOLVE_TITLE, kind: s.kind, bypass: s.bypass, claudeId: s.claudeId }]);
    const pid = nextPaneId();
    setPanes((prev) => [...prev, { id: pid, tabs: [s.id], active: s.id }]);
    setActivePaneId(pid);
    setExpanded(true);
  }, [caps, agentSettings.enabled, sessionList, spawn, bypass, focusSession, serverCurrent, claudeKind, claudeReady, resubmitPrompt]);

  useInstanceEvent(RUN_BRAIN_RESOLVE_EVENT, () => runBrainResolveAgent());

  // ── Delegate a task to a background agent (from a board card's context menu) ──────
  // A board task card hands a task to Claude via the DELEGATE_AGENT_EVENT bridge (the
  // decoupled window-event pattern, since the board lives in the page tree and this surface
  // is mounted above the router). Spawn a fresh agent with the composed prompt auto-submitted
  // SERVER-SIDE (race-free — the same positional-arg mechanism as Sleep / brain-resolve;
  // degrades to type-without-submit only against a stale server), titled with
  // the task name, and start it MINIMIZED: it appears immediately as a background corner chip
  // and works without stealing the screen. Clicking the chip restores it as a pane (the dock's
  // onOpen → restoreMinimized, since its id is in minimizedIds). Same guards as the other
  // spawn-from-elsewhere paths (desktop + the chosen Agent screen's prerequisites + surface enabled).
  // Returns whether it actually spawned — the caller (the board's Delegate composer) reports
  // success or a real error from this, never optimistically. See `requestDelegateAgent`.
  const delegateAgent = useCallback((detail: DelegateAgentDetail): boolean => {
    if (!canSpawn) return false;
    const title = detail.title.trim() || 'Delegated task';
    // The caller already routed the prompt to a transport (inline for a short one, a POSTed
    // token for a large one) — see `delegateTaskToAgent`. Exactly one of the two is set.
    // `model` is '' unless the composer's picker was deliberately changed, in which case the
    // agent launches on it; `explicitBypass` honours the composer's own checkbox over the
    // remembered chat default (see `spawn`).
    const model = detail.model ?? '';
    // One job, one chat: the same job still running in a tab is shown, never started twice.
    const again = detail.reuse ? reusableTab(sessionListRef.current, title, (id) => {
      const live = sessions.current.get(id) as { busy?: boolean; asking?: boolean } | undefined;
      return !!(live?.busy || live?.asking);
    }) : null;
    if (again) {
      setSuperView('panes');
      if (minimizedIds.includes(again)) restoreMinimized(again); else focusSession(again);
      setExpanded(true);
      return true;
    }
    if (!admitTab()) return false;
    const s = spawn(detail.bypass, pickedClaudeId(model), false, claudeKind, detail.prompt, model, serverCurrent, detail.promptToken, false, '', true);
    setSessionList((prev) => [...prev, { id: s.id, title, kind: s.kind, bypass: s.bypass, claudeId: s.claudeId }]);
    // Seed the picker's readout so a delegated pane names the model it was actually launched
    // on from the first frame, instead of showing the global default until the transcript poll
    // catches up.
    if (model) setSessionModel((prev) => ({ ...prev, [s.id]: model }));

    if (detail.reveal) {
      // Show it: give the session a pane and open the overlay. Mirrors `addSession` — a tab of
      // the focused pane, or the first pane if there is none — so a revealed delegate lands
      // exactly where a ⌘T agent would, rather than inventing a placement of its own.
      if (panes.length === 0) {
        const pid = nextPaneId();
        setPanes([{ id: pid, tabs: [s.id], active: s.id }]);
        setActivePaneId(pid);
      } else {
        const apid = panes.some((p) => p.id === activePaneId) ? activePaneId : panes[0].id;
        setPanes((prev) => prev.map((p) => (p.id === apid ? { ...p, tabs: [...p.tabs, s.id], active: s.id } : p)));
        setActivePaneId(apid);
      }
      // The panes, not the Super's stage: on a handed-over project the chats are hidden while
      // the stage shows, and a revealed agent would work where nobody looks.
      setSuperView('panes');
      setExpanded(true);
      return true;
    }

    // Otherwise begin life as a background (minimized) session: no pane, and the overlay stays
    // as it is. Set the Session's own `minimized` flag NOW — the layout effect won't run
    // (panes/expanded are unchanged by a minimize-only spawn), so without this the idle timer
    // couldn't raise the "finished" attention badge on the corner chip when the run completes.
    s.minimized = true;
    setMinimizedIds((prev) => (prev.includes(s.id) ? prev : [...prev, s.id]));
    return true;
  }, [caps, agentSettings.enabled, spawn, serverCurrent, panes, activePaneId, claudeKind, claudeReady, minimizedIds, restoreMinimized, focusSession]);

  // Synchronous ACK: dispatch runs listeners inline, so writing `accepted` back onto the
  // detail is visible to `requestDelegateAgent` the moment it returns.
  //
  // The instance bus is load-bearing HERE above everywhere else. On `window` this listener is
  // one of N, and the first to run sets `accepted` — so the composer in project A is told its
  // task was delegated while the agent doing the work is in project B, reading a task file
  // that does not exist there. See `lib/delegateAgent.ts`'s header.
  useInstanceEvent<DelegateAgentDetail>(DELEGATE_AGENT_EVENT, (detail) => {
    // Either transport counts as "there is a prompt"; a detail carrying neither is a no-op.
    if ((detail?.prompt || detail?.promptToken) && delegateAgent(detail)) detail.accepted = true;
  });

  // ── Open an automation run's conversation (from the Automations run history) ──────
  //
  // The one bridge here that STARTS nothing. A scheduled automation already had this
  // conversation, headless, while nobody was watching; the transcript is on disk exactly
  // like any past chat. So this walks `resumePastSession`'s path — `--resume <sessionId>`
  // in the currently chosen Agent screen — and the only thing that makes it special is the
  // provenance it records, which the pane renders as a header (see `automationRuns`).
  //
  // REVEALED, never backgrounded: unlike a delegate (hand off work, carry on triaging), the
  // user clicked a specific run to LOOK at it. A corner chip would answer the wrong request.
  //
  // Provenance is keyed by the CONVERSATION uuid, not by the tab id, because every resume
  // path in this surface swaps the tab id while preserving `claudeId` (see `resumeSession`
  // and `resumeChatSession`) — keyed by tab, a "Session ended · Resume" would silently drop
  // the header off a conversation that is still exactly the same run.
  const [automationRuns, setAutomationRuns] = useState<Record<string, AutomationRunRef>>({});

  const openAutomationRunChat = useCallback((detail: AutomationRunChatDetail): boolean => {
    if (!canSpawn) return false;
    if (!detail.sessionId) return false;
    const run: AutomationRunRef = {
      slug: detail.slug,
      automationTitle: detail.automationTitle,
      runNumber: detail.runNumber,
      sessionId: detail.sessionId,
      firedAt: detail.firedAt,
      status: detail.status,
      costUsd: detail.costUsd,
      numTurns: detail.numTurns,
      durationMs: detail.durationMs,
      outputPath: detail.outputPath,
    };
    // Recorded BEFORE the spawn so the pane's first render already has its header — and
    // recorded even on the bring-forward path below, so reopening a run whose tab was
    // opened by some other route (a past-chats pick) still gets its provenance.
    setAutomationRuns((prev) => ({ ...prev, [detail.sessionId]: run }));
    setExpanded(true);

    // Already open → bring it forward. Two live CLIs `--resume`d onto one transcript
    // interleave their appends and neither sees the other's turns; the same rule
    // `resumePastSession` enforces, for the same reason.
    const existing = sessionList.find((m) => m.claudeId === detail.sessionId);
    if (existing) {
      if (existing.dormant) resumeSession(existing.id);
      else if (minimizedIds.includes(existing.id)) restoreMinimized(existing.id);
      else focusSession(existing.id);
      return true;
    }

    if (!admitTab()) return false;
    const s = spawn(bypass, detail.sessionId, true, claudeKind);
    // Titled from the automation, NOT from the conversation's first prompt: that prompt is
    // the approved brief, which is identical across every run of the same job — the past-chat
    // titling rule would produce a row of tabs nobody can tell apart.
    //
    // `kind: 'automation'` — NOT `s.kind` — is the whole C11/C12 fix: `s.kind` is whichever
    // transport `claudeKind` picked ('agent' or 'chat'), so mirroring it here is how this tab
    // silently lost its automation glyph before. 'automation' is a DISPLAY kind decoupled
    // from transport (see agentSession.ts's SessionKind doc); `automation` (slug + fire date)
    // rides along too, so it round-trips through the roster for a future relaunch.
    setSessionList((prev) => [...prev, {
      id: s.id,
      title: automationRunTabTitle(detail.automationTitle, detail.firedAt),
      kind: 'automation',
      bypass: s.bypass,
      claudeId: s.claudeId,
      automation: { slug: detail.slug, runFiredAt: detail.firedAt },
    }]);
    if (panes.length === 0) {
      const pid = nextPaneId();
      setPanes([{ id: pid, tabs: [s.id], active: s.id }]);
      setActivePaneId(pid);
    } else {
      const apid = panes.some((p) => p.id === activePaneId) ? activePaneId : panes[0].id;
      setPanes((prev) => prev.map((p) => (p.id === apid ? { ...p, tabs: [...p.tabs, s.id], active: s.id } : p)));
      setActivePaneId(apid);
    }
    return true;
  }, [
    caps, claudeReady, agentSettings.enabled, sessionList, minimizedIds, resumeSession,
    restoreMinimized, focusSession, spawn, bypass, claudeKind, panes, activePaneId,
  ]);

  // Bus, not `window`, for the same ACK reason as the delegate above — and because N surfaces
  // `--resume`ing one conversation uuid is the dual-attach the bring-forward guard exists to
  // prevent (two live CLIs interleave their appends on one transcript).
  // ── Author a NEW automation by chatting (D3) ──────────────────────────────────────
  //
  // The mirror image of the bridge below: that one RESUMES a conversation this app already
  // had, this one STARTS one that will end with `dreamcontext automations create`. It is a
  // plain delegate underneath — a fresh revealed session carrying the interview brief — so
  // it reuses `delegateAgent` rather than growing a third spawn path, and a chat-authored
  // automation ends up indistinguishable from a hand-authored one.
  //
  // REVEALED, never backgrounded: the user is about to be interviewed, so a corner chip
  // answering questions to itself would be exactly wrong.
  useInstanceEvent<AutomationCreateChatDetail>(AUTOMATION_CREATE_CHAT_EVENT, (detail) => {
    if (!(detail?.prompt || detail?.promptToken)) return;
    const accepted = delegateAgent({
      title: detail.title || 'New automation',
      prompt: detail.prompt,
      promptToken: detail.promptToken,
      bypass,
      reveal: true,
    });
    if (accepted) detail.accepted = true;
  });

  useInstanceEvent<AutomationRunChatDetail>(AUTOMATION_RUN_CHAT_EVENT, (detail) => {
    if (detail?.sessionId && openAutomationRunChat(detail)) detail.accepted = true;
  });

  // ── Open one chat from a clicked link ("Claude is asking" banner) ─────────────────
  //
  // `dreamcontext://project/<vault>/session/<claudeId>` lands here (`ProjectInstance`'s
  // AppLinkBridge). It walks `resumePastSession`: a tab that holds the conversation comes
  // forward (restored from the dock, resumed if dormant), and only a conversation with no tab
  // is `--resume`d into a new one — never two live CLIs on one transcript.
  //
  // TAKEN AT ONCE, ACTED ON WHEN READY. A window built for this very link mounts the surface a
  // moment before its capabilities, its settings and the saved roster have loaded. Resuming
  // before the roster lands would open the conversation a second time beside the tab the
  // roster is about to restore, so a request that has no live tab yet waits (bounded) for all
  // three. The ACK is set on receipt so the sender stops asking.
  // A link to ANY super of the vault opens that super's stage (plan r4 D6b): main's as before, a
  // member's through its stage open (it becomes the active super), never as a plain tab.
  const openLinkedStage = (claudeId: string): boolean => {
    if (linkOpensSuperStage(claudeId, superStateRef.current) && activeSuperIdRef.current === MAIN_SUPER) {
      setSuperView('super');
      setExpanded(true);
      return true;
    }
    const sid = superStageOfLink(claudeId, vaultSupersRef.current);
    if (!sid) return false;
    const slug = memberOf(sid as SuperId);
    if (!slug) { setActiveSuperId(MAIN_SUPER); setSuperView('super'); setExpanded(true); return true; }
    void openMemberStageRef.current(slug);
    return true;
  };
  const [linkedSession, setLinkedSession] = useState<{ claudeId: string; since: number; pick?: boolean; title?: string; superId?: string } | null>(null);
  const linkSeq = useRef(0);
  // A dependency of the wait below on purpose: `hydratedRef` flips without a render, so on a phone
  // with no saved tab only this tick re-runs it (else a cold start's link stayed parked for ever).
  const [linkWaitTick, bumpLinkWait] = useReducer((x: number) => x + 1, 0);
  useInstanceEvent<OpenSessionDetail>(OPEN_SESSION_EVENT, (detail) => {
    if (!detail?.claudeId) return;
    const seq = ++linkSeq.current;
    // The handed-over Super Agent on the Mac (its reply's banner, its queue's alarm, a notch
    // row): open its stage. It is never a tab there, so a resume would fork it. The phone has
    // no stage and keeps opening the chat.
    if (!isMobile && !isMacPhoneSurface() && openLinkedStage(detail.claudeId)) {
      detail.accepted = true;
      return;
    }
    detail.accepted = true;
    const { claudeId, pick } = detail;
    const title = typeof detail.title === 'string' ? detail.title.trim().slice(0, 200) : '';
    // WHICH CHAT is it? A link may name a conversation the chat ran before a `/clear` or a handoff:
    // the Mac says whose it is, so the live chat opens, never a second copy (lib/linkedChat.ts).
    void linkedChatOf(claudeId, !!pick, (path) => scopedApi.get<unknown>(path)).then((to) => {
      if (seq !== linkSeq.current) return;
      setLinkedSession({ claudeId: to.claudeId, since: Date.now(), ...(to.pick ? { pick: true } : {}), ...(title ? { title } : {}), ...(to.superId ? { superId: to.superId } : {}) });
    });
  });
  useEffect(() => {
    if (!linkedSession) return undefined;
    const { claudeId, since, pick, title: linkedTitle, superId } = linkedSession;
    const existing = sessionList.find((m) => m.claudeId === claudeId);
    // The super record too: a link to the handed-over Super Agent opens its stage, and only the
    // record says which session that is (a resume would fork it as a plain tab).
    const ready = caps !== null && settingsReady && hydratedRef.current && superKnownRef.current;
    if (!(existing && !existing.dormant) && !ready && (phoneRosterOwed() || Date.now() - since < LINKED_SESSION_WAIT_MS)) {
      const timer = window.setTimeout(bumpLinkWait, LINKED_SESSION_POLL_MS);
      return () => window.clearTimeout(timer);
    }
    setLinkedSession(null);
    if (!isMobile && !isMacPhoneSurface() && openLinkedStage(claudeId)) return undefined;
    if (!existing && !canSpawn) {
      console.warn('[app-link] cannot open chat', claudeId, 'here: the agent surface is unavailable');
      return undefined;
    }
    const past = { id: claudeId, title: linkedTitle ?? '', preview: '', updatedAt: 0, startedAt: null, sizeBytes: 0, gitBranch: '' };
    // A hands-free phone, a notification tap (a push or the in-app banner): it lands EXACTLY as a
    // tap on that chat's row of the list does (`linkedHomeRow` → the drawer's `open-chat`), never
    // a path of its own. Owner 2026-12-11: the tap opened a duplicate session, because this path
    // `--resume`d the Super's conversation as a second chat instead of its mirror. A Super's
    // conversation with no row (the Mac lists none) is never resumed: that would fork it.
    if (isMacPhoneSurface() && !pick) {
      // A member's Super: its own chat, as a tap on the member's row opens it.
      const slug = superId ? memberOf(superId as SuperId) : null;
      if (slug) { runDrawerIntentRef.current({ kind: 'member', slug, title: slug }); return undefined; }
      void scopedApi.get<LiveChatsWire>('/agent/live-chats')
        .then((r): LiveChatsWire | null => r, () => null)
        .then((r) => {
          const here = vault ?? '';
          const rows = homeRows({ vault: here, tabs: stackTabsRef.current, projects: [here], live: r ?? undefined, superHeld: isSuperMirrorId });
          const row = linkedHomeRow(rows, here, claudeId);
          if (row) { runDrawerIntentRef.current({ kind: 'open-chat', row }); return; }
          const held = sessionListRef.current.some((m) => m.claudeId === claudeId);
          if (!held && (superId || isSuperMirrorId(claudeId))) { setSuperView('super'); setExpanded(true); return; }
          resumePastSession(past);
        });
      return undefined;
    }
    // A hands-free phone (a History pick): a chat still running on the Mac is ADOPTED, as
    // the drawer's "Open on Mac" does; a plain resume would displace the running process.
    // A History pick (`pick`) asks the Mac fresh even for a dormant tab, and resumes NOTHING for a
    // Super's chat or a child of it, a chat still draining, or when the read fails
    // (`historyPickRefused`). A notification tap keeps its path to the mirror and watch.
    if (isMacPhoneSurface() && (!existing || (pick && existing.dormant))) {
      // This project's client: with 2+ chosen projects the phone listener refuses a read that
      // names none (400 phone_vault_required), and the guard would then refuse every pick.
      void scopedApi.get<LiveChatsWire>('/agent/live-chats')
        .then((r): LiveChatsWire | null => r, () => null)
        .then((r) => {
          if (pick && historyPickRefused(r, claudeId)) return;
          if (endedSuperChild(r, claudeId)) return;
          const live = r?.chats.find((c) => c.conversationId === claudeId);
          if (live) adoptLiveChat(live); else resumePastSession(past);
        });
      return undefined;
    }
    if (pick) openPickedPastRef.current(past);
    else resumePastSession(past);
    return undefined;
  }, [linkedSession, linkWaitTick, sessionList, caps, settingsReady, claudeReady, agentSettings.enabled, resumePastSession, adoptLiveChat, scopedApi]);

  // ── Start the initializer chat from the onboarding hand-off ("Start with Claude") ──
  //
  // `ProjectInstance`'s StartIntentBridge lands here with an intent that already passed
  // `acceptStartIntent` (only 'initializer', only this project, once per nonce). TAKEN AT ONCE,
  // ACTED ON WHEN READY, like the session link above: a window built for this intent mounts
  // the surface before its capabilities, settings and roster load, so the request waits
  // (bounded) for them, then starts ONE revealed chat through `delegateAgent`. A surface that
  // cannot start Claude here says so on the bus, and the bridge shows the visible notice.
  const { t, locale } = useI18n();
  // `t` is a new function on every provider render: an effect that names it in its deps would
  // re-run on renders that change nothing (the page chip came back after its ✕). Read it here.
  const tRef = useRef(t);
  tRef.current = t;
  const [startIntentAt, setStartIntentAt] = useState<number | null>(null);
  // `startWaitTick` is a dependency below on purpose: readiness includes `hydratedRef`, a ref
  // that flips without a render, so only the tick re-runs the wait. Without it the first
  // "not ready yet" leaves the intent parked forever: no chat and no refusal notice.
  const [startWaitTick, bumpStartWait] = useReducer((x: number) => x + 1, 0);
  // The locked picker's way out: a NEW Codex chat. The Super Agent stays handed over behind it,
  // as for the drawer's New tab; only the view moves (`new-tab` in the shell-intent handler).
  useInstanceEvent<OpenToolChatDetail>(OPEN_TOOL_CHAT_EVENT, (detail) => {
    if (!detail?.tool) return;
    // Expanded first: the refusal (40 tabs, Claude off) is drawn inside this surface.
    setExpanded(true);
    if (!canSpawn || !addSession('chat', undefined, detail.tool)) return;
    setSuperPeek(null);
    setSuperDockOpen(false);
    setSuperView('panes');
  });
  // Which intent is parked: `initializer` starts the initializer chat; `super-landing` (plan
  // ilk-acilis C8) turns the Super Agent on quietly and shows its stage, sending nothing.
  const startIntentKindRef = useRef<StartChatIntentDetail['intent']>('initializer');
  // `handOver` is declared further down; the landing reaches it through this ref.
  const handOverRef = useRef<(opts?: unknown) => Promise<string | null>>(async () => null);
  // The first read's landing start (Next work N5): declared further down, reached through this ref.
  const startFirstReadRef = useRef<(trigger?: 'landing') => Promise<void>>(async () => undefined);
  useInstanceEvent<StartChatIntentDetail>(START_CHAT_INTENT_EVENT, (detail) => {
    if (detail?.intent !== 'initializer' && detail?.intent !== 'super-landing') return;
    startIntentKindRef.current = detail.intent;
    setStartIntentAt(Date.now());
    detail.accepted = true;
  });
  useEffect(() => {
    if (startIntentAt === null) return undefined;
    const loaded = caps !== null && settingsReady;
    const ready = loaded && hydratedRef.current;
    // Loaded and unable to spawn at all: refuse now rather than make the user wait out the bound.
    if (!ready && !(loaded && !canSpawn) && Date.now() - startIntentAt < START_INTENT_WAIT_MS) {
      const timer = window.setTimeout(bumpStartWait, LINKED_SESSION_POLL_MS);
      return () => window.clearTimeout(timer);
    }
    setStartIntentAt(null);
    if (startIntentKindRef.current === 'super-landing') {
      // D10: Claude cannot start here, so the project opens on today's panes (no refusal: the
      // landing itself worked). Otherwise the stage, handed over quietly when not on yet: no
      // `handover` item is queued, so the Super takes no turn until the owner writes (C8a).
      if (!canSpawn) return undefined;
      setExpanded(true);
      // The first install's first project is then read by itself (N5): ONE start per landing, after
      // the quiet enable; the server starts it only when the offer is up, else nothing happens.
      if (superStateRef.current?.enabled) {
        setActiveSuperId(MAIN_SUPER);
        setSuperView('super');
        void startFirstReadRef.current('landing');
        return undefined;
      }
      void handOverRef.current({ adoptNone: true, quiet: true }).then((session) => {
        if (!session) emitInstance(bus, START_CHAT_REFUSED_EVENT);
        else void startFirstReadRef.current('landing');
      });
      return undefined;
    }
    const detail: DelegateAgentDetail = {
      title: t('onboarding.handoff.tabTitle'),
      prompt: initializerKickoffPrompt(),
      promptToken: '',
      bypass: false,
      model: '',
      reveal: true,
      accepted: false,
    };
    if (!delegateAgent(detail)) emitInstance(bus, START_CHAT_REFUSED_EVENT);
    return undefined;
  }, [startIntentAt, startWaitTick, caps, settingsReady, canSpawn, delegateAgent, t, bus]);

  // ── Train an automated agent (the Train button on its detail panel) ───────────────
  //
  // A NEW chat in Train Me mode whose first message binds it to the automation, so the
  // confirmed result lands in that automation's own playbook (`automations learn <slug>
  // --playbook-file`) rather than the project's knowledge/patterns. Always a chat: the
  // training rounds are AskUserQuestion cards, which only the chat transport draws.
  //
  // The ACK must be synchronous, and `preparePrompt` is async. The kickoff is a few hundred
  // characters, so it takes `preparePrompt`'s inline branch, and that branch is taken HERE
  // without awaiting: the spawn happens before the ACK is written. The token path is kept
  // for a pathological title only; there the ACK means "the guards passed" and a failed
  // mint is reported by its own dialog, the way the Develop hand-off reports one.
  const openTrainSession = useCallback((detail: TrainChatDetail): boolean => {
    if (!canSpawn) return false;
    const title = trainTabTitle(detail.automationTitle);
    if (!admitTab()) return false;
    const open = (inline: string, token: string) => {
      const s = spawn(bypass, undefined, false, 'chat', inline, '', true, token, false, '', false, 'train');
      setSessionList((prev) => [...prev, {
        id: s.id, title, kind: 'chat', bypass: s.bypass, claudeId: s.claudeId, mode: 'train',
      }]);
      if (panes.length === 0) {
        const pid = nextPaneId();
        setPanes([{ id: pid, tabs: [s.id], active: s.id }]);
        setActivePaneId(pid);
      } else {
        const apid = panes.some((p) => p.id === activePaneId) ? activePaneId : panes[0].id;
        setPanes((prev) => prev.map((p) => (p.id === apid ? { ...p, tabs: [...p.tabs, s.id], active: s.id } : p)));
        setActivePaneId(apid);
      }
      setExpanded(true);
    };
    const prompt = trainKickoffPrompt(detail.slug);
    if (promptFitsInline(prompt)) {
      open(prompt, '');
      return true;
    }
    void preparePrompt(vault, prompt).then(
      (prepared) => open(prepared.inline, prepared.token),
      (err) => {
        console.error('[agent-surface] Train Me could not prepare its prompt:', err);
        void confirmAction({
          title: 'Could not open the Train Me session',
          body: `${detail.slug}\n\n${err instanceof Error ? err.message : String(err)}`,
          confirmLabel: 'OK',
          cancelLabel: 'Close',
        });
      },
    );
    return true;
  }, [caps, claudeReady, agentSettings.enabled, spawn, bypass, panes, activePaneId, vault]);

  useInstanceEvent<TrainChatDetail>(TRAIN_CHAT_EVENT, (detail) => {
    if (detail?.slug && openTrainSession(detail)) detail.accepted = true;
  });

  // ── Checklist submit bridge (T8, plan §1.11/§1.12) ────────────────────────────────
  // The pinned checklist window is a SEPARATE OS window with no WebSocket of its own; its
  // Submit reaches this surface via a targeted Tauri event (`checklistBridge.ts`) rather
  // than the server, which keeps no session registry to route a submit through (a bare
  // `liveConversations: Set<string>`, ids only). `AgentSurface` is the right home because
  // it owns `sessions` for the app's lifetime — a `ChatPane` is per-visible-pane and can be
  // garaged, so it cannot durably hold this listener.
  //
  // `sessionList` is keyed by INTERNAL session id (`chat-N`); `sessions.current` is a
  // `Map<internal id, Session | ChatSession>` keyed the SAME way — NOT by `claudeId`. The
  // submit payload's `conversationId` is a `claudeId`, so it has to be resolved through
  // `sessionList` first (matching on `kind === 'chat'` AND `claudeId`) to get the internal
  // id `sessions.current` actually indexes on. A literal `sessions.current.get(conversationId)`
  // would miss on every single submit.
  //
  // The vault check (payload.vault vs. the window's own vault) lives in the BRIDGE, not
  // here — `listenForChecklistSubmits` takes `vault` for exactly that belt-and-braces
  // comparison, so this handler only ever sees submits already confirmed to belong to this
  // window's vault.
  //
  // THE RELAY (sahip-karti-yerinde K4): the submit goes on ONLY with the single-use nonce this
  // window minted when it opened that checklist (`openChecklistWindow`), spent synchronously before
  // anything awaits (`relayChecklistSubmit`). A card that has a record goes to the gated route in
  // the owner's name, routed by RECORD (a parked or gone child included); the server builds the
  // receipt from the structured state. A chat whose card is not a crew card (`outcome: 'window'`),
  // or one with no record, gets the markdown built here from the spec this window drew.
  const handleChecklistSubmit = useCallback((payload: ChecklistSubmitPayload): Promise<boolean> => relayChecklistSubmit(payload, {
    spend: spendChecklistNonce,
    submitRecord: async (body) => {
      try {
        const r = await scopedApi.ownerPost<{ ok?: boolean; outcome?: string; text?: string }>('/agent/cards/checklist-submit', body);
        return { ok: r?.ok === true, ...(typeof r?.outcome === 'string' ? { outcome: r.outcome } : {}), ...(typeof r?.text === 'string' ? { text: r.text } : {}) };
      } catch { return { ok: false }; }
    },
    postToChat: (conversationId, markdown) => {
      const entry = sessionList.find((m) => transportKind(m) === 'chat' && m.claudeId === conversationId);
      const session = entry ? sessions.current.get(entry.id) : undefined;
      if (!session || session.kind !== 'chat') return false;
      // `postToSession`, not `sendText` — the owner's "Submit sends the filled-in list back
      // as ONE message" means a real user turn, not a composer-draft append. That helper is the
      // composer's ⏎ chain (steer the running turn, queue only when it cannot land).
      return postToSession(session as ChatSession, markdown);
    },
  }), [sessionList, scopedApi]);

  useEffect(() => {
    if (!vault) return;
    return listenForChecklistSubmits(vault, handleChecklistSubmit);
  }, [vault, handleChecklistSubmit]);

  // ── dreamcontext Assistant doorbell ────────────────────────────────────────────────
  // The notch rings this window when the Assistant acts on THIS project (chat / send /
  // answer / focus). The verbs live in `useAssistantDoorbell`; this surface only lends it
  // what it owns: the live sessions, a spawn that lands revealed, and the reveal itself.
  // Sessions resolve by conversation id through `sessionList`, like the checklist bridge.
  const windowChrome = useChrome();
  // Past chats. On the tunnel there is ONE picker, the window's (its guards: no handed-over
  // project, no running or draining chat, no Super row): this surface never mounts its own there.
  const historyViaWindow = isMacPhoneSurface();
  const openPastChats = useCallback(() => {
    if (historyViaWindow) windowChrome.openHistory();
    else setHistoryOpen(true);
  }, [historyViaWindow, windowChrome]);
  /** The Super Agent's own conversation, or (while handed over) one of its children. */
  const claudeIdIsSuperGuarded = (claudeId: string): boolean => {
    const st = superStateRef.current;
    if (!st) return sessionListRef.current.some((m) => m.claudeId === claudeId && m.mode === 'super');
    return claudeId === st.session || (st.enabled && hasOwnKey(st.children, claudeId))
      || sessionListRef.current.some((m) => m.claudeId === claudeId && m.mode === 'super');
  };
  const liveChatByClaudeId = (claudeId: string): ChatSession | null => {
    const entry = sessionList.find((m) => transportKind(m) === 'chat' && m.claudeId === claudeId);
    const session = entry ? sessions.current.get(entry.id) : undefined;
    return session && session.kind === 'chat' ? session as ChatSession : null;
  };
  useAssistantDoorbell({
    vault,
    findChat: (claudeId) => {
      // The Assistant never reaches into the Super Agent or, while handed over, its children
      // (plan-r7 D16: the server refuses too; this is the window's own re-check).
      if (claudeIdIsSuperGuarded(claudeId)) return null;
      return liveChatByClaudeId(claudeId);
    },
    // The owner's own Allow / Deny from the notch: a child's permission is his to give, never
    // the Super Agent's, so the guard above is not his (2026-10-22: "Couldn't reach").
    findOwnerChat: liveChatByClaudeId,
    openChat: (inline, token, mode) => {
      // Refused at the ceiling before anything starts; the doorbell answers "refused".
      if (!admitTab()) return null;
      freshenShownIfEmptyRef.current();
      const s = spawn(false, undefined, false, 'chat', inline, '', true, token, false, '', false, mode, '', 'assistant');
      setSessionList((prev) => [...prev, { id: s.id, title: titleFor(s), kind: s.kind, bypass: s.bypass, claudeId: s.claudeId, mode }]);
      // Placement mirrors `delegateAgent`'s reveal branch: a tab of the focused pane.
      if (panes.length === 0) {
        const pid = nextPaneId();
        setPanes([{ id: pid, tabs: [s.id], active: s.id }]);
        setActivePaneId(pid);
      } else {
        const apid = panes.some((p) => p.id === activePaneId) ? activePaneId : panes[0].id;
        setPanes((prev) => prev.map((p) => (p.id === apid ? { ...p, tabs: [...p.tabs, s.id], active: s.id } : p)));
        setActivePaneId(apid);
      }
      setExpanded(true);
      return s as ChatSession;
    },
    reveal: () => {
      if (vault) windowChrome.activate(vault);
      setExpanded(true);
    },
    openPage: (page, id) => {
      if (vault) windowChrome.activate(vault);
      onOpenAppPage(page, id);
    },
    closeChat: (claudeId) => {
      if (claudeIdIsSuperGuarded(claudeId)) return false;
      const entry = sessionList.find((m) => transportKind(m) === 'chat' && m.claudeId === claudeId);
      if (!entry) return false;
      endOne(entry.id);
      return true;
    },
  });

  // ── Bottom strip ─────────────────────────────────────────────────────────────────
  // There is NO separate text field: a skill/file goes straight into the terminal's OWN
  // input line (Claude Code's readline). Model/effort target the FOCUSED agent via the live
  // `/model` and `/effort` slash commands.

  // The live (non-closed) session behind a roster id, if any. No kind filter — this CAN
  // return a live Chat session (its callers, e.g. injectToSession, are shared with chat panes).
  const liveSession = useCallback((sid: string): Session | ChatSession | undefined => {
    const meta = sessionList.find((m) => m.id === sid);
    if (!meta || meta.dormant) return undefined;
    const s = sessions.current.get(sid);
    return s && s.status !== 'closed' ? s : undefined;
  }, [sessionList]);

  // The chat the owner is focused on, for the window's presence report (lib/focusedChat.ts):
  // the focused pane's visible tab, only while the surface is open on a desktop. Its id is the
  // conversation the chat was spawned on (`claudeId`), which the server's chat registry keys by.
  // Handed over, the Super Agent's stage is what he sees (`presenceChatId`).
  const focusedLive = liveSession(focusedSessionId);
  const focusedChatId = presenceChatId({
    expanded,
    isMobile,
    handedOver: superView === 'super' && !!superState?.enabled && !isMobile,
    superSession: superState?.session ?? null,
    focusedChat: focusedLive?.kind === 'chat' ? focusedLive.claudeId : null,
  }) ?? '';
  useEffect(() => {
    if (vault) setFocusedChat(vault, focusedChatId || null);
  }, [vault, focusedChatId]);
  useEffect(() => () => { if (vault) setFocusedChat(vault, null); }, [vault]);

  /**
   * A tab's TRANSPORT kind — which object actually runs it — as opposed to the display kind
   * `SessionMeta.kind` carries for the tab strip's glyph.
   *
   * `'automation'` is the one place the two diverge, and conflating them is a defect this
   * surface has already paid for: `chatPanes` below filters on `m.kind === 'chat'`, so every
   * automation-run tab spawned a perfectly healthy `ChatSession` — WS open, transcript
   * fetchable — that was then never portaled into a pane. The tab existed, the conversation
   * existed, and the user saw an empty rectangle. `liveChat`/`liveAgent` had the same hole.
   *
   * An automation run rides whichever surface the user has chosen (`claudeKind` at spawn), so
   * the live session is the only authority. `'chat'` is the fallback for a tab whose session
   * is not live yet (dormant/restoring) because that is the transport `openAutomationRunChat`
   * uses whenever the Chat screen is on — and a wrong guess here costs a render, not data:
   * every consumer re-checks the real object before casting.
   */
  const transportKind = useCallback((meta?: SessionMeta): SessionKind | undefined => {
    if (!meta) return undefined;
    if (meta.kind !== 'automation') return meta.kind;
    return sessions.current.get(meta.id)?.kind ?? 'chat';
  }, []);

  // A live CLAUDE AGENT (not a shell, not a chat) — model/effort only apply this way to
  // TERMINAL agents (chat's model/effort pickers go through changeChatModelFor/EffortFor
  // below), so `/model`/`/effort` are never injected into a plain shell or a chat pane.
  // The kind filter guarantees a terminal Session, hence the narrowing cast — its
  // `runCommand` draft-preserving path is what the pickers below need.
  const liveAgent = useCallback((sid: string): Session | undefined => {
    const meta = sessionList.find((m) => m.id === sid);
    return transportKind(meta) === 'agent' ? (liveSession(sid) as Session | undefined) : undefined;
  }, [sessionList, liveSession]);

  // Type `text` into a terminal's readline WITHOUT submitting — the user finishes the line
  // (e.g. types the topic after `/council `). Target: the focused live session, else any live
  // session, else spawn a fresh agent (CLI defaults) with the text pre-typed.
  const injectToTerminal = useCallback((text: string) => {
    if (!text) return;
    setExpanded(true);
    let target = liveSession(focusedSessionId);
    if (!target) {
      const liveMeta = sessionList.find((m) => liveSession(m.id) && inChatWindow(m));
      if (liveMeta) { target = liveSession(liveMeta.id); focusSession(liveMeta.id); }
    }
    if (target) { target.sendText(text); target.focus(); return; }
    if (!caps?.claudeCli || !claudeReady) return;
    // Fresh spawn in the chosen Agent screen, with the text PRE-TYPED but unsubmitted. A
    // terminal takes it as a client-side initialPrompt (type-without-submit); a chat must
    // NOT (its server path SUBMITS an initial prompt as the first turn) — its sendText
    // appends to the composer draft instead, which is exactly type-without-submit there.
    if (!admitTab()) return;
    const s = chatMode
      ? spawn(bypass, undefined, false, 'chat')
      : spawn(bypass, undefined, false, 'agent', text, '', false);
    if (chatMode) s.sendText(text);
    setSessionList((prev) => [...prev, { id: s.id, title: titleFor(s), kind: s.kind, bypass: s.bypass, claudeId: s.claudeId }]);
    const pid = nextPaneId();
    setPanes((prev) => [...prev, { id: pid, tabs: [s.id], active: s.id }]);
    setActivePaneId(pid);
  }, [focusedSessionId, sessionList, liveSession, focusSession, caps, spawn, bypass, chatMode, claudeReady]);

  // Inject into a SPECIFIC session (the pane whose composer fired) so each agent's bar
  // targets its OWN terminal — not the globally-focused one. Falls back to the generic
  // focused/any/spawn path only if that pane's session isn't live (e.g. dormant).
  const injectToSession = useCallback((sid: string, text: string) => {
    if (!text) return;
    const target = liveSession(sid);
    if (target) { setExpanded(true); target.sendText(text); target.focus(); return; }
    injectToTerminal(text);
  }, [liveSession, injectToTerminal]);

  // A skill trigger goes straight into that pane's terminal input.
  const insertSkillInto = useCallback((sid: string, snippet: string) => injectToSession(sid, snippet), [injectToSession]);

  // ── Per-agent model / effort ─────────────────────────────────────────────────────
  // Switch a SPECIFIC agent's model/effort with the live slash command Claude Code exposes
  // (`/model <alias>`, `/effort <level>`), and reflect it immediately. No-op without a live
  // agent behind that pane (the pickers are disabled then). Via `runCommand`, NOT a raw
  // sendText: appending `/model …\r` to a half-typed readline used to submit the user's
  // draft fused with the command — runCommand clears the line, submits the command alone,
  // then restores the draft.
  const changeModelFor = useCallback((sid: string, id: string) => {
    const target = liveAgent(sid);
    if (!target || !id) return;
    target.runCommand(`/model ${id}`);
    target.focus();
    setSessionModel((prev) => ({ ...prev, [sid]: id }));
  }, [liveAgent]);

  const changeEffortFor = useCallback((sid: string, level: string) => {
    const target = liveAgent(sid);
    if (!target || !level) return;
    target.runCommand(`/effort ${level}`);
    target.focus();
    setSessionEffort((prev) => ({ ...prev, [sid]: level }));
  }, [liveAgent]);

  // Chat (BETA) switches model/effort LIVE over the control channel — `set_model` control
  // request for the model, an `/effort <level>` user frame for effort (both empirically
  // verified against CLI 2.1.218; see chatSession.setModel/setEffort). Falls back to
  // picker-state-only (applies on next resume) when the session isn't live.
  const liveChat = useCallback((sid: string): ChatSession | undefined => {
    const meta = sessionList.find((m) => m.id === sid);
    if (transportKind(meta) !== 'chat') return undefined;
    const s = liveSession(sid);
    return s?.kind === 'chat' ? (s as ChatSession) : undefined;
  }, [sessionList, liveSession]);

  /**
   * Move a RUNNING conversation to another account.
   *
   * The picker LOOKS like the model picker beside it; its ACTION deliberately does not.
   * `setModel` is a live, in-process control request ("applies to the NEXT turn"); an account
   * is `CLAUDE_CONFIG_DIR`, read once at spawn, and no `set_account` control message exists.
   * Copying `setModel`'s shape here would have produced either a silent no-op or a respawn
   * hidden under a control that every sibling promises will not restart anything.
   *
   * So this reuses `changeChatMode`'s shape instead — the surface's existing "this change
   * needs a new process" path — and it restarts at the TURN BOUNDARY: a turn in flight was
   * authorized by the account it started on and is allowed to finish there.
   */
  const changeChatAccountFor = useCallback((sid: string, accountId: string) => {
    const cs = sessions.current.get(sid);
    if (!cs || cs.kind !== 'chat') return;
    const chat = cs as ChatSession;
    if ((chat.getModel().activeAccountId || chat.accountId) === accountId) return;  // picking the account you are on is not a restart
    if (restartWaits(chat)) {
      // Not silently dropped and not a mid-turn kill: the notice says the move is queued, and
      // `armAccountSwitch` is not involved — this is a deliberate user action, so it waits
      // here for the boundary the same way (its background agents included).
      const off = chat.subscribe(() => {
        if (sessions.current.get(chat.id) !== chat) { off(); return; }
        if (restartWaits(chat)) return;
        off();
        resumeChatRef.current?.(chat, undefined, accountId);
      });
      return;
    }
    resumeChatRef.current?.(chat, undefined, accountId);
  }, []);

  /** Returns false when the move is not this path's (one across the OpenRouter boundary). */
  const changeChatModelFor = useCallback((sid: string, id: string): boolean => {
    if (!id) return true;
    const live = liveChat(sid);
    // An OpenRouter model is the run's launch, not a live switch (the bridge refuses `set_model`
    // across it). Only OpenRouter -> OpenRouter restarts the same thread on the new model, at the
    // turn boundary like an account move (plan openrouter-modeller D6); a move across the boundary
    // is a vendor move (an OpenAI thread never resumes on another provider, a Claude chat cannot
    // run the id): the picker's rail switch (pickChatTool) does it, never this path.
    const was = live ? modelForSession(live) : '';
    const onRail = !!live && railOf(live.tool, was) === OPENROUTER_RAIL;
    if (live && id !== was && (isOpenRouterModel(id) || onRail)) {
      if (!(onRail && isOpenRouterModel(id))) return false;
      const chat = live;
      noteChatModelPick(chat.claudeId, id);
      setSessionModel((prev) => ({ ...prev, [sid]: id }));
      // The level he picked comes along when the new model has it, else the nearest it has.
      const go = () => { resumeChatRef.current?.(chat, undefined, undefined, [], { model: id, effort: openRouterEffort(id, effortForSessionRef.current(chat)) }); };
      if (restartWaits(chat)) {
        const off = chat.subscribe(() => {
          if (sessions.current.get(chat.id) !== chat) { off(); return; }
          if (restartWaits(chat)) return;
          off();
          go();
        });
        return true;
      }
      go();
      return true;
    }
    // The picker IS the pick event: a live chat records it in `setModel`, a parked one here, so its
    // Resume keeps the picked model under Eco Plus.
    if (live) live.setModel(id);
    else noteChatModelPick(sessionListRef.current.find((m) => m.id === sid)?.claudeId ?? '', id);
    setSessionModel((prev) => ({ ...prev, [sid]: id }));
    return true;
  }, [liveChat, modelForSession]);
  const changeChatEffortFor = useCallback((sid: string, level: string) => {
    if (!level) return;
    liveChat(sid)?.setEffort(level);
    setSessionEffort((prev) => ({ ...prev, [sid]: level }));
  }, [liveChat]);

  // ── Window control: the layout and actions a chat's own agent drives ──────────────
  // `dreamcontext window <verb>` from a chat in this surface lands here (windowVerbs.ts).
  // Rebuilt every render on purpose: a verb resolves tabs against the layout as it is NOW.
  const windowPlaceRef = useRef<(sid: string, split: boolean) => void>(() => {});
  windowPlaceRef.current = (sid, split) => {
    const pid = nextPaneId();
    if (panes.length === 0) {
      setPanes([{ id: pid, tabs: [sid], active: sid }]);
      setActivePaneId(pid);
    } else if (split) {
      const idx = panes.findIndex((p) => p.id === activePaneId);
      const at = idx < 0 ? panes.length : idx + 1;
      setPanes((prev) => { const next = [...prev]; next.splice(at, 0, { id: pid, tabs: [sid], active: sid }); return next; });
      setActivePaneId(pid);
    } else {
      const apid = panes.some((p) => p.id === activePaneId) ? activePaneId : panes[0].id;
      setPanes((prev) => prev.map((p) => (p.id === apid ? { ...p, tabs: [...p.tabs, sid], active: sid } : p)));
      setActivePaneId(apid);
    }
    setExpanded(true);
  };
  const changeChatModeRef = useRef(changeChatMode);
  changeChatModeRef.current = changeChatMode;
  windowDepsRef.current = (self: string): WindowVerbDeps => {
    // The CALLER's chat window (D8): a chat in a window that is not on screen reads and moves its
    // own window's tabs, never the one the owner is looking at. The Super Agent is no tab of any
    // window and has adopted them all, so it keeps the whole surface.
    const parkedAll = windowed ? parkedHomes(chatWindows) : new Map<string, string>();
    const selfKey = sessions.current.get(self)?.claudeId ?? sessionList.find((m) => m.id === self)?.claudeId ?? '';
    const isSuperCaller = superCallerOf(sessions.current.get(self)) === 'super';
    const home = !isSuperCaller && selfKey ? parkedAll.get(selfKey) : undefined;
    const parkedWin = home ? chatWindows.list.find((w) => w.id === home) : undefined;
    const shownWin = parkedWin ?? chatWindows.list.find((w) => w.id === chatWindows.activeId);
    // One chat per window: the chats that came out of the caller's window (a `window new`, a stack
    // from before) are still its to read, send to, focus and close; no other window's ever are.
    const selfWin = home ?? chatWindows.activeId;
    const winOf = (m: { claudeId: string }) => parkedAll.get(m.claudeId) ?? chatWindows.activeId;
    const kin = (winId: string) => kinKey(chatWindows, winId) === kinKey(chatWindows, selfWin);
    const inScope = (m: SessionMeta) => isSuperCaller || m.id === self || (inChatWindow(m) && (windowed ? kin(winOf(m)) : !parkedAll.has(m.claudeId)));
    const keyOf = (sid: string) => sessionListRef.current.find((m) => m.id === sid)?.claudeId ?? '';
    const apart = (sid: string) => { const m = sessionList.find((x) => x.id === sid); return !!m && windowed && winOf(m) !== selfWin; };
    const kinPanes = windowed ? chatWindows.list.filter((w) => w.id !== selfWin && kin(w.id)).flatMap((w) => (w.id === chatWindows.activeId ? panes : unparkPanes(w.panes, sessionList))) : [];
    return {
    self,
    panes: parkedWin ? unparkPanes(parkedWin.panes, sessionList) : panes,
    ...(windowed ? { kinPanes, apart, sideBySide: (a: string, b: string) => windowOfTab(chatWindowsRef.current, keyOf(a)) === windowOfTab(chatWindowsRef.current, keyOf(b)) } : {}),
    activePaneId: parkedWin ? parkedWin.activePaneId : activePaneId,
    ...(windowed && shownWin ? { window: shownWin.name } : {}),
    // Never the Super Agent's session, and for a handed-over child never a sibling (D4b, the
    // browser's re-check of what the server already refuses).
    tabs: windowTabsFor(sessionList.filter(inScope).map((m) => {
      const live = m.dormant ? undefined : sessions.current.get(m.id);
      const chat = live?.kind === 'chat' ? live as ChatSession : undefined;
      return {
        sid: m.id,
        tab: m.claudeId || m.id,
        title: m.title,
        kind: transportKind(m) === 'chat' ? 'chat' : m.kind,
        mode: chat?.mode ?? m.mode,
        model: sessionModel[m.id] || chat?.model || undefined,
        busy: !!live?.busy,
        asking: !!live?.asking,
        dormant: !live || live.status === 'closed',
      };
    }), {
      caller: superCallerOf(sessions.current.get(self)),
      self: sessions.current.get(self)?.claudeId ?? '',
      superSession: superState?.session ?? null,
      children: markedChildren(allSupersView),
    }),
    openNew: async (o) => {
      let inline = '';
      let token = '';
      if (!o.terminal && o.prompt.trim() && vault) {
        const prepared = await preparePrompt(vault, o.prompt);
        inline = prepared.inline;
        token = prepared.token;
      }
      // Refused at the ceiling before anything starts ('' = the verb answers why).
      if (!admitTab()) return '';
      const s = o.terminal
        ? spawn(false, undefined, false, 'shell')
        : spawn(false, pickedClaudeId(o.model), false, 'chat', inline, o.model, true, token, false, o.effort, false, o.mode);
      setSessionList((prev) => [...prev, {
        id: s.id, title: titleFor(s), kind: s.kind, bypass: s.bypass, claudeId: s.claudeId,
        ...(s.kind === 'chat' ? { mode: o.mode } : {}),
      }]);
      // Placed against the layout as it is when the spawn lands (the prompt prep awaited): in the
      // caller's window, which stays parked when it is not on screen.
      if (home && chatWindowsRef.current.activeId !== home) {
        setChatWindows((prev) => updateParked(prev, home, (ps, ap) => placeTab(ps, ap, s.claudeId, o.split, nextPaneId())));
      } else {
        windowPlaceRef.current(s.id, o.split);
      }
      return s.claudeId;
    },
    split: (sid, paneId) => {
      // It has a window of its own: it comes beside the caller, in the caller's window. A caller in
      // the background never takes the owner's screen away: off screen it is arranged there, and
      // when the chat is the one he looks at, the caller comes beside it and he stays in his.
      if (apart(sid)) {
        const at = isSuperCaller ? undefined : parkedHomes(chatWindowsRef.current).get(selfKey);
        if (at) {
          const parked = besideParked(chatWindowsRef.current, at, keyOf(sid), nextPaneId);
          if (parked) { putParked(parked); return; }
          const live = { panes: panesRef.current, activePaneId: activePaneIdRef.current };
          const next = openBeside(chatWindowsRef.current, live, sessionListRef.current, selfKey, nextPaneId);
          if (next) putLive({ ...next, activePaneId: live.activePaneId });
          return;
        }
        const next = openBeside(chatWindowsRef.current, { panes: panesRef.current, activePaneId: activePaneIdRef.current }, sessionListRef.current, keyOf(sid), nextPaneId);
        if (next) putLive(next);
        return;
      }
      if (home) setChatWindows((prev) => updateParked(prev, home, (ps) => ({ panes: splitOut(ps, keyOf(sid), nextPaneId()) })));
      else dropToZone(paneId, 'right', sid);
    },
    join: (sid, paneId, intoSid) => {
      // One chat per window: out of side by side, into a window of its own. On screen the chat the
      // owner is in stays and the other one leaves; a caller in the background leaves his screen be.
      if (windowed) {
        if (windowOfTab(chatWindowsRef.current, keyOf(sid)) === chatWindowsRef.current.activeId) {
          if (!isSuperCaller && parkedHomes(chatWindowsRef.current).has(selfKey)) return false;
          standAloneNow(leavesOnJoin(panesRef.current, activePaneIdRef.current, sid, intoSid));
          return true;
        }
        const next = standAloneParked(chatWindowsRef.current, keyOf(sid), tRef.current('shell.windows.newName'), nextPaneId);
        if (next) putParked(next);
        return true;
      }
      if (home) setChatWindows((prev) => updateParked(prev, home, (ps) => ({ panes: joinInto(ps, keyOf(sid), paneId) })));
      else combineIntoPane(sid, paneId);
      return true;
    },
    // Focus shows the tab, so its window comes forward.
    focus: (sid, paneId) => { if (home) showWindow(home); if (apart(sid)) revealTab(sid); setExpanded(true); selectTab(paneId, sid); },
    setMode: (sid, mode) => {
      const chat = sessions.current.get(sid) as ChatSession | undefined;
      if (!chat || !restartWaits(chat)) { changeChatModeRef.current(sid, mode); return 'now'; }
      // Never mid-turn, never over background agents: the agent that asked is usually the one
      // running this turn, and a Super's `super update --mode` lands on a child whose builders
      // or reviewers run in the background (field 2026-12-02). The respawn waits for the
      // boundary, the way an account move does.
      const off = chat.subscribe(() => {
        if (sessions.current.get(chat.id) !== chat) { off(); return; }
        if (restartWaits(chat)) return;
        off();
        changeChatModeRef.current(chat.id, mode);
      });
      return 'after-turn';
    },
    setModel: (sid, model) => {
      if (!liveChat(sid)) return 'not-running';
      // An OpenRouter model is his pick alone (plan openrouter-modeller D8): never an agent's.
      if (isOpenRouterModel(model)) return 'openrouter';
      return changeChatModelFor(sid, model) ? 'ok' : 'openrouter';
    },
    setEffort: (sid, level) => {
      if (!liveChat(sid)) return false;
      changeChatEffortFor(sid, level);
      return true;
    },
    send: (sid, text, lead) => {
      const chat = liveChat(sid);
      if (!chat) return false;
      // Busy: into the running turn (the composer's ⏎); only an open question/permission card
      // makes it wait (`deliverToChat`). A lead line rides only a new turn.
      return deliverToChat(chat, text, lead);
    },
    close: (sid) => endOne(sid),
    };
  };

  // ── The Super Agent: who is who ───────────────────────────────────────────────────
  // Which of this window's chats a window verb comes from (D4b's browser re-check).
  function superCallerOf(s: Session | ChatSession | undefined): SuperCaller {
    if (!s || s.kind !== 'chat') return 'other';
    const cs = s as ChatSession;
    if (cs.mode === 'super' || (!!superState?.session && cs.claudeId === superState.session)) return 'super';
    return markedChildren(allSupersView).has(cs.claudeId) ? 'child' : 'other';
  }
  superWindowGuardRef.current = (cs, verb, args) => {
    const caller = superCallerOf(cs);
    // The Super Agent's window verbs into a child (`super send`, `super update`): resolve the
    // tab it names by sid OR pin id, and hand the re-check all three ids (sid, pin, live conversation).
    let target: SuperSendTarget | null = null;
    if (caller === 'super' && (SUPER_CHILD_VERBS as readonly string[]).includes(verb) && typeof args.tab === 'string' && args.tab) {
      const meta = sessionList.find((m) => m.id === args.tab || m.claudeId === args.tab);
      const live = meta && !meta.dormant ? sessions.current.get(meta.id) : undefined;
      if (meta) target = { sid: meta.id, pin: meta.claudeId, conversation: live && live.kind === 'chat' ? live.claudeId : null };
    }
    return superWindowRefusal(caller, verb, !!allSupersView.enabled, {
      target, superSession: superState?.session ?? null, children: markedChildren(allSupersView),
    });
  };
  // The Super Agent's session in this window (its roster entry carries the recorded id).
  // On a member's stage only that member's chat; main's fallback never picks a member's Super chat.
  const superMeta = sessionList.find((m) => !!superState?.session && m.claudeId === superState.session)
    ?? (activeSuperId === MAIN_SUPER ? sessionList.find((m) => m.mode === 'super' && !m.agent && !chatAgentFor(m.claudeId)) : undefined);
  const superSid = superMeta?.id ?? null;
  const superChatSession = superSid ? sessions.current.get(superSid) as ChatSession | undefined : undefined;
  // A member's stage drives its own chat browser from the panel's Browser tab (task uye-kendi-tarayicisi).
  const memberPinId = memberOf(activeSuperId) ? superChatSession?.claudeId ?? null : null;
  const memberBrowserCall = useMemo(
    () => (memberPinId ? (b: Record<string, unknown>) => postChatBrowser(scopedApi, memberPinId, b) : null),
    [scopedApi, memberPinId],
  );
  // The record's children plus the ones this window just opened for a `delegate` (D16).
  const marked = childMarks(allSupersView, superDelegated, Date.now()).marked;
  // A member's stage with no record here yet (its birth refused: its approval card, off; or still on
  // its way) still draws, from the member's manifest and summary (plan-r10 1e, 1f): a view only.
  // An off member's record still holds the owner's card layout: drawn from it (G-AC1). The owner's
  // gestures on it (open Üye side by side, send to Others) apply here only, never saved: the record
  // is written once the member runs again.
  const memberPlaceholder = useMemo(() => {
    const slug = memberOf(activeSuperId);
    if (!slug) return null;
    const base = memberPlaceholderState(vault ?? '', memberSaved?.slug === slug ? memberSaved.state : null);
    if (!base || placeholderPatches.slug !== slug) return base;
    return placeholderPatches.patches.reduce<SuperStateView>((st, patch) => applyLayoutPatch(st, patch), base);
  }, [activeSuperId, vault, memberSaved, placeholderPatches]);
  // A member's live record lacking a card a newer build added draws it at its default (C7).
  const memberStageState = useMemo(() => withMissingMemberCards(superState, memberOf(activeSuperId) !== null), [superState, activeSuperId]);
  const stageView = memberStageState ?? memberPlaceholder;
  const handedOver = superView === 'super' && !!stageView && !isMobile;
  // The Super dock's ONE gate (plan R1) and whether its window is open now. Never written from
  // here: the view stays as the hand-over and take-back left it (T1).
  // In the new shell the Super Agent stays reachable on every page whichever window Chat last
  // showed: there is no take-back that ends it.
  // The dock shows the active super: main, or the member a page put there (`dockMemberHold`, plan
  // tahta-uye-sohbet M2); off while any other member's stage is the active one.
  const dockOn = superDockOn({ handedOver: windowed ? !!superState && !isMobile : handedOver, enabled: superState?.enabled, desktop: caps?.desktop, agentsEnabled: agentSettings.enabled, active: activeSuperId, hold: dockMemberHold });
  // Main's own gate, whichever super the dock shows (M3): the pill, the page's Ask Super, the presence.
  const mainDockOn = superDockOn({ handedOver: windowed ? !!mainSuperState && !isMobile : superView === 'super' && !!mainSuperState && !isMobile, enabled: mainSuperState?.enabled, desktop: caps?.desktop, agentsEnabled: agentSettings.enabled });
  // This window answers a page's member sends (Decision 8): main handed over here and chats spawn here.
  const membersOn = mainDockOn && canSpawn && !isMacPhoneSurface();
  const dockOpen = dockOn && superDockOpen && !expanded;
  // Outside the Chat screen the active super is main, except the held member while the window is
  // open; the window closing by any path gives main back (superHandover.ts dockActiveSuper).
  useEffect(() => {
    const next = dockActiveSuper({ expanded, dockOpen, activeSuperId, dockMemberHold });
    if (next.dockMemberHold !== dockMemberHold) setDockMemberHold(next.dockMemberHold as SuperId | null);
    if (next.activeSuperId !== activeSuperId) setActiveSuperId(next.activeSuperId as SuperId);
  }, [expanded, dockOpen, activeSuperId, dockMemberHold, setActiveSuperId]);
  // Closed whenever the dock is off or the overlay is expanded (the stage centre holds the chat).
  useEffect(() => { if (superDockOpen && (!dockOn || expanded)) setSuperDockOpen(false); }, [superDockOpen, dockOn, expanded]);
  // The page this project shows (lib/pageContext.ts): the dock's page chip and its lift.
  const pageCtx = usePageContext(bus);
  const pageKey = pageKeyOf(pageCtx);
  const pageCtxRef = useRef(pageCtx);
  pageCtxRef.current = pageCtx;
  // The page chip (plan R2): ONE effect. Staged in the Super chat's composer while the dock's
  // window is visibly open, cleared by its cleanup on every way it closes (minimize, Büyüt, the
  // sidebar's Chat, a banner link, take-back, a pushed disable, a fresh session, unmount).
  const superConvId = superChatSession ? (superChatSession.scratchId || superChatSession.claudeId) : '';
  useEffect(() => {
    const ctx = pageCtxRef.current;
    if (!dockOpen || !superConvId || !ctx) return undefined;
    const text = pageBlockOf(ctx);
    if (!text) return undefined;
    const name = pageChipName(ctx, (p) => (p in PAGE_LABEL_KEY ? tRef.current(PAGE_LABEL_KEY[p as Page]) : p));
    setPageContext(superConvId, { id: nextAttachmentId(), kind: 'page', name, text });
    return () => setPageContext(superConvId, null);
  }, [dockOpen, superConvId, pageKey, locale]);
  // Blocker 6 (9 Dec): every chat, not only the Super dock, gets his place in Studio (asset,
  // version, second, comment) as the same removable page chip, sent with his message. Only a page
  // that carries a place: a plain page name stays the dock's.
  const focusedConvId = (() => {
    const meta = focusedSessionId ? sessionList.find((m) => m.id === focusedSessionId) : undefined;
    const cs = meta?.kind === 'chat' ? sessions.current.get(focusedSessionId) as ChatSession | undefined : undefined;
    return cs ? (cs.scratchId || cs.claudeId) : '';
  })();
  useEffect(() => {
    const ctx = pageCtxRef.current;
    if (!focusedConvId || focusedConvId === superConvId || !ctx || !('place' in ctx) || !ctx.place) return undefined;
    const text = pageBlockOf(ctx);
    if (!text) return undefined;
    const name = pageChipName(ctx, (p) => (p in PAGE_LABEL_KEY ? tRef.current(PAGE_LABEL_KEY[p as Page]) : p));
    setPageContext(focusedConvId, { id: nextAttachmentId(), kind: 'page', name, text });
    return () => setPageContext(focusedConvId, null);
  }, [focusedConvId, superConvId, pageKey, locale]);
  // Web containers hold a frame only while the window can be seen (webBudget.ts).
  const windowActivity = useWindowActivity();
  // The tabs a hand-over cannot adopt: terminals, in their own row.
  const superTerminals: TerminalRowItem[] = terminalTabs(sessionList.map((m) => ({
    id: m.id, claudeId: m.claudeId, title: m.title, kind: transportKind(m) ?? m.kind, mode: m.mode, dormant: m.dormant,
  }))).map((tab) => {
    const s = sessions.current.get(tab.id);
    return {
      id: tab.id, title: tab.title, kind: tab.kind,
      status: deriveSessionStatus({ dormant: tab.dormant, status: s?.status, busy: s?.busy, asking: s?.asking }).kind,
    };
  });
  /** A child's live chat by its pin id (the record names children by it). */
  const chatByClaudeId = useCallback((claudeId: string): ChatSession | undefined => {
    const entry = sessionListRef.current.find((m) => m.claudeId === claudeId && !m.dormant);
    const s = entry ? sessions.current.get(entry.id) : undefined;
    return s && s.kind === 'chat' ? s as ChatSession : undefined;
  }, []);
  /** A child's live state in this window; null when no live chat holds it here. */
  const childLiveKind = useCallback((claudeId: string) => {
    const cs = chatByClaudeId(claudeId);
    return cs ? chatStatus(cs).kind : null;
  }, [chatByClaudeId]);
  // The hands-free phone has no super record and no child socket: its mirror of the Super's
  // chat draws the same cards from the server's view (usePhoneSuperQuestions.ts).
  usePhoneSuperQuestions({ enabled: isMacPhoneSurface() && !!vault, api: scopedApi, superId: activeSuperId, sessionFor: chatByClaudeId, vault });
  /** A shown child with no live chat here (it finished; a relaunch keeps it dormant): its saved
   *  transcript, read only, in the same chat pane. Nothing is spawned for it. */
  // A parked child (a dormant tab kept for it) reads as the live child it was, never "finished".
  const renderChildTranscript = useCallback((claudeId: string) => (
    <ChildTranscript key={claudeId} claudeId={claudeId}
      parked={sessionListRef.current.some((m) => m.claudeId === claudeId && m.dormant && !!m.parked)} />
  ), []);
  const renderTeamJob = useCallback((card: TeamCard) => <TeamJobConversation key={card.job.id} card={card} vault={vault ?? ''} />, [vault]);
  // The super chat draws the Super Agent's questions to the owner as cards (superQuestions.ts,
  // owner 2026-10-21 "soruyu hep chatta sorsun"). They read the record's open questions from
  // here, where the record lives whether or not the stage is up; no live record = static cards.
  const superQuestionSid = superState?.enabled ? superState.session : null;
  const superQueue = superState?.queue;
  const openSuperQuestions = useMemo(() => openOwnerQuestions(superQueue ?? []), [superQueue]);
  // AI Team members waiting on the owner, as MAIN's record mirrors them: cards in main's chat only.
  const mainMemberMirrors = useMemo(() => openMemberMirrors(mainSuperState?.queue ?? []), [mainSuperState?.queue]);
  const memberMirrorKey = mainMemberMirrors.map((q) => [q.id, q.member ?? '', q.of ?? '', q.ownerText ?? '', q.card?.cardRef ?? '', q.delivery ?? ''].join('\u0003')).join('\u0001');
  // The owner cards the children left, drawn in the Super chat's slot from the record (K7).
  const superSlotCards = useMemo(() => slotCardItems(superQueue ?? []), [superQueue]);
  const mainSlotCards = useMemo(() => slotCardItems(mainSuperState?.queue ?? []), [mainSuperState?.queue]);
  // Read through refs: the title helper is declared further down, and a dormant tab is the one
  // true sign of a parked child here.
  const slotTitleRef = useRef<(sid: string) => string>(() => '');
  const slotTitleFor = useCallback((sid: string) => slotTitleRef.current(sid), []);
  const slotPausedFor = useCallback((sid: string) => sessionListRef.current.some((m) => m.claudeId === sid && m.dormant && !!m.parked), []);
  const slotPausedKey = [...superSlotCards, ...mainSlotCards, ...mainMemberMirrors].map((q) => (slotPausedFor(q.sessionId) ? '1' : '0')).join('');
  // Keyed on what a card draws, including whether a child's chat is live here (its options
  // come from it): the super chat's pane is memoised, so only a key change re-renders a card.
  // A Super `ask`'s report cards (`read`), named as the stage names them; a click brings one in
  // side by side, from Others too (the card's own "side by side"). Through a ref: the layout
  // editor is declared further down.
  const superContainers = superState?.containers;
  const { data: readBoards } = useWhiteboardList();
  const readTitle = (c: Parameters<typeof cardTitle>[0]) => cardTitle(c, { chat: () => '', team: () => undefined, task: () => undefined, whiteboard: (slug) => readBoards?.find((b) => b.slug === slug)?.name });
  const editLayoutRef = useRef<(patch: LayoutPatch) => void>(() => undefined);
  const readsOf = useCallback((q: SuperQueueItem): SurveyRead[] => (q.read ?? []).flatMap((id) => {
    const c = superContainers?.find((k) => k.id === id);
    if (!c) return [];
    const title = readTitle(c);
    const onOpen = () => editLayoutRef.current(c.place === 'others'
      ? { cards: [{ id, place: 'float' }], view: { mode: 'half', card: id } }
      : { view: { mode: 'half', card: id } });
    return [{ id, title, onOpen }];
  }), [superContainers, readBoards]);
  const superQuestionKey = openSuperQuestions
    .map((q) => [q.id, q.state, q.requestId ?? '', q.ownerText ?? '', (q.options ?? []).join('\u0002'), q.kind === 'question' ? chatByClaudeId(q.sessionId)?.id ?? '' : '',
      (q.read ?? []).map((id) => { const c = superContainers?.find((k) => k.id === id); return c ? `${id}=${c.place}=${readTitle(c)}` : ''; }).join('\u0002')].join('\u0003'))
    .join('\u0001');
  // What waits behind his open card (bekleyen-soru-gorunur): the card counts it under itself.
  const superBehind = useMemo(() => heldBehind({ queue: superQueue ?? [], later: superState?.later }), [superQueue, superState?.later]);
  const superBehindKey = superBehind.map((q) => q.id).join(',');
  const publishedQuestionSid = useRef<string | null>(null);
  useEffect(() => {
    const prev = publishedQuestionSid.current;
    if (prev && prev !== superQuestionSid) publishSuperQuestions(prev, null);
    publishedQuestionSid.current = superQuestionSid;
    // Forget the answer latches of items the record no longer asks for (never during a render).
    if (superQueue && superState?.session) trimOwnerAnswers(superState.session, new Set(superQueue.filter(needsOwner).map((q) => q.id)));
    if (!superQuestionSid) return;
    const isMain = activeSuperId === MAIN_SUPER;
    publishSuperQuestions(
      superQuestionSid,
      {
        open: openSuperQuestions, record: recordOf({ member: superState?.member }), ...(isMain ? { members: mainMemberMirrors } : {}), superSession: superChatSession, sessionFor: chatByClaudeId, readsOf,
        cards: superSlotCards, titleFor: slotTitleFor, pausedFor: slotPausedFor,
        behind: superBehind.map((q) => ({ id: q.id, name: slotTitleFor(q.sessionId) })),
      },
      `${superQuestionKey}\u0004${superChatSession?.id ?? ''}\u0005${superState?.member ?? ''}\u0006${isMain ? memberMirrorKey : ''}\u0007${slotCardKey(superSlotCards)}\u0007${slotPausedKey}\u0008${superBehindKey}`,
    );
  }, [superBehind, superBehindKey, superQuestionSid, superQuestionKey, superQueue, superState?.session, superState?.member, openSuperQuestions, superChatSession, chatByClaudeId, readsOf, activeSuperId, mainMemberMirrors, memberMirrorKey, superSlotCards, slotTitleFor, slotPausedFor, slotPausedKey]);
  // Withdrawn with this surface (a project going cold): no card keeps a dead session.
  useEffect(() => () => {
    if (publishedQuestionSid.current) publishSuperQuestions(publishedQuestionSid.current, null);
  }, []);
  // The card tiles under the Super's answers (turnCards.ts, owner 2026-11-08) read where each card
  // is now and bring one back with the stage's own moves: a card side by side (as a question's
  // report card does, above), a group presented whole (the group's "Open all"), from Others too.
  const superGroups = superState?.groups;
  const superStageKey = (superContainers ?? []).map((k) => `${k.id}=${k.place}=${k.title ?? ''}`).join('\u0001')
    + '\u0002' + (superGroups ?? []).map((g) => `${g.id}=${g.place}=${g.name}=${g.cards.join(',')}`).join('\u0001');
  const publishedStageSid = useRef<string | null>(null);
  // The owner's own open (declared further down): a closed card's tile opens it again.
  const openCardRef = useRef<(body: SuperOpenBody) => Promise<{ id: string; groupId: string | null }>>(async () => { throw new Error('no stage'); });
  useEffect(() => {
    const prev = publishedStageSid.current;
    if (prev && prev !== superQuestionSid) publishSuperStage(prev, null);
    publishedStageSid.current = superQuestionSid;
    if (!superQuestionSid) return;
    const containers = superContainers ?? [];
    const groups = superGroups ?? [];
    const now = { containers, groups };
    const bring = (target: { card: string } | { group: string }) => {
      const patch = bringPatch(target, now, (g) => groupPresentCards({ cards: [...g.cards] }, containers));
      if (patch) editLayoutRef.current(patch);
    };
    const reopen = async (cards: readonly KnownCard[]) => {
      const ids: string[] = [];
      const groupIds = new Set<string | null>();
      for (const card of cards) {
        const body = reopenBody(card);
        if (!body) continue;
        try {
          const r = await openCardRef.current(body);
          if (!ids.includes(r.id)) ids.push(r.id);
          groupIds.add(r.groupId);
        } catch { /* refused (stage full, file gone): the rest still open */ }
      }
      if (!ids.length) return false;
      if (ids.length === 1) { editLayoutRef.current({ view: { mode: 'half', card: ids[0] } }); return true; }
      // Several came back as the group they were: the server's own picture chain grouped them,
      // else they are put together again, and the group is presented whole.
      const one = groupIds.size === 1 ? [...groupIds][0] : null;
      const shown = ids.slice(0, MAX_FILMSTRIP);
      editLayoutRef.current(one
        ? { view: { mode: 'present', cards: shown } }
        : { group: { id: `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, cards: ids }, view: { mode: 'present', cards: shown } });
      return true;
    };
    const present = (ids: readonly string[]) => {
      const shown = ids.filter((id) => containers.some((k) => k.id === id)).slice(0, MAX_FILMSTRIP);
      if (!shown.length) return;
      const float = shown.filter((id) => containers.find((k) => k.id === id)?.place === 'others').map((id) => ({ id, place: 'float' as const }));
      editLayoutRef.current({ ...(float.length ? { cards: float } : {}), view: { mode: 'present', cards: shown } });
    };
    publishSuperStage(superQuestionSid, { now, bring, reopen, present }, superStageKey);
  }, [superQuestionSid, superStageKey, superContainers, superGroups]);
  useEffect(() => () => {
    if (publishedStageSid.current) publishSuperStage(publishedStageSid.current, null);
  }, []);
  // The alarm for what the owner must answer: chime, Dock bounce, banner and the tab's attention,
  // exactly what any agent's question raises (chatSession.ts), once for EVERY item as it arrives
  // (`headAlarmOnce`), never only for the queue's head. Owner 2026-10-22: "normal agent sorusu
  // gibi bildirim MUTLAKA gelir": a normal agent's question rings whatever else is open, while a
  // super question behind an open child question or permission rang nothing until it reached the
  // head. Raised HERE, where the record lives whether or not the Super stage is up.
  // Main's record whichever stage shows: a member's stage never silences main's questions (a member's
  // own owner-facing question is announced by the server with its name, owner-question.ts).
  /** Main's own chat (the active one unless a member's stage shows). */
  const mainSid = activeSuperId === MAIN_SUPER ? superSid
    : (mainSuperState?.session ? sessionList.find((m) => m.claudeId === mainSuperState.session)?.id ?? null : null);
  const mainSidRef = useRef(mainSid);
  mainSidRef.current = mainSid;
  const mainChatSession = (() => {
    const live = mainSid ? sessions.current.get(mainSid) : undefined;
    return live && live.kind === 'chat' ? live as ChatSession : undefined;
  })();
  // While a member's stage shows, main's questions stay published for main's own chat (its cards and
  // its unread live on them, ChatPane's `useSuperUnread`): the effect above now publishes the
  // member's, and this one, declared after it, puts main's back in the same commit (end review M2).
  const mainQuestionSid = activeSuperId !== MAIN_SUPER && mainSuperState?.enabled ? mainSuperState.session : null;
  const mainOpenQuestions = useMemo(() => openOwnerQuestions(mainSuperState?.queue ?? []), [mainSuperState?.queue]);
  const mainQuestionKey = mainOpenQuestions.map((q) => [q.id, q.state, q.requestId ?? '', q.ownerText ?? '', (q.options ?? []).join('\u0002')].join('\u0003')).join('\u0001');
  useEffect(() => {
    if (!mainQuestionSid) return;
    publishSuperQuestions(
      mainQuestionSid,
      // Its report cards open nothing here: main's stage is not the one up.
      {
        open: mainOpenQuestions, members: mainMemberMirrors, superSession: mainChatSession, sessionFor: chatByClaudeId, readsOf: () => [],
        cards: mainSlotCards, titleFor: slotTitleFor, pausedFor: slotPausedFor,
      },
      `${mainQuestionKey}\u0004${mainChatSession?.id ?? ''}\u0005main\u0006${memberMirrorKey}\u0007${slotCardKey(mainSlotCards)}\u0007${slotPausedKey}`,
    );
  }, [mainQuestionSid, mainQuestionKey, mainOpenQuestions, mainChatSession, chatByClaudeId, superQuestionSid, mainMemberMirrors, memberMirrorKey, mainSlotCards, slotTitleFor, slotPausedFor, slotPausedKey]);
  const mainPublishedRef = useRef<string | null>(null);
  mainPublishedRef.current = mainQuestionSid ?? mainPublishedRef.current;
  useEffect(() => () => {
    if (mainPublishedRef.current && mainPublishedRef.current !== publishedQuestionSid.current) publishSuperQuestions(mainPublishedRef.current, null);
  }, []);
  const superOwnerItems = useMemo(() => (mainSuperState?.enabled ? mainSuperState.queue.filter(needsOwner).sort((a, b) => a.createdAt - b.createdAt) : []), [mainSuperState]);
  const superBannered = mainSuperState?.bannered;
  useEffect(() => {
    if (!vault) return;
    const fresh = superOwnerItems.filter((q) => headAlarmOnce(vault, q));
    if (!fresh.length) return;
    // One ring for what arrived together; the newest item speaks for it.
    const item = fresh[fresh.length - 1];
    raiseAskAttention({
      // A banner the server posted for it (owner-question.ts) is not posted twice.
      // A member's mirror: the server bannered the member's own item with its name (owner-question.ts).
      banner: item.kind !== 'member' && !(superBannered ?? []).includes(item.id),
      // The notch's glance lists only the queue HEAD: an open notch takes that one instead of a
      // banner; an item waiting behind it is nowhere on the notch, so its banner still goes.
      notch: queueHead(mainSuperState)?.id === item.id,
      source: vault,
      detail: item.kind === 'permission' || (item.kind === 'member' && item.of === 'permission') ? t('super.queue.permissionAlarm')
        : item.kind === 'approval' ? t('super.queue.approval').replace('{name}', item.member ?? '')
          : (shownQuestion(item.ownerText) || t('super.queue.escalatedAlarm')),
      sessionId: mainChatSession?.claudeId ?? null,
    });
    // A member's question from his own talk with it marks the member, never the Super's tab (memberOwnTalk).
    if (mainChatSession && !mainChatSession.attention && fresh.some((q) => q.kind !== 'permission' && !memberOwnTalk(q))) {
      mainChatSession.attention = true;
      bumpStatus();
    }
  }, [superOwnerItems, superBannered, vault, mainChatSession, t, bumpStatus]);
  const superTitleFor = useCallback((claudeId: string): string => {
    const st = superStateRef.current;
    const brief = st && hasOwnKey(st.children, claudeId) ? st.children[claudeId].brief : '';
    // His words only: a brief written as "<job> · <mode> <model>/<effort>" before that rule left
    // the briefing never shows its machine fields (telefon-ajanda-duzen C4).
    if (brief) return ownerBrief(brief);
    // A remote stage carries no brief: its chat card's title names the job.
    const card = st?.containers.find((c) => c.kind === 'chat' && c.ref === claudeId)?.title;
    const own = sessionListRef.current.find((m) => m.claudeId === claudeId)?.title ?? card;
    if (own) return ownerBrief(own);
    // A child whose only title was its brief (withheld from a remote screen) is named by its place
    // among the children, never by a bare id.
    const kids = st ? Object.entries(st.children).sort(([, a], [, b]) => a.startedAt - b.startedAt).map(([sid]) => sid) : [];
    const at = kids.indexOf(claudeId);
    return at >= 0 ? t('super.remote.child').replace('{n}', String(at + 1)) : claudeId.slice(0, 8);
  }, [t]);
  // A remote screen watches the child its stage shows large (D6): a read-only chat on the child,
  // which the Mac makes a watch-only mirror (no composer, no Allow/Deny), opened once per child.
  const remoteTouch = remoteDesktop && typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const watchOpenedRef = useRef<Set<string>>(new Set());
  const shownCid = remoteDesktop && handedOver ? shownChild(superState) : null;
  // Only a child that still runs: an ENDED child's card must not start a process from a remote look.
  const remoteShownChild = shownCid && superState && hasOwnKey(superState.children, shownCid) && superState.children[shownCid].endedAt === undefined ? shownCid : null;
  useEffect(() => {
    const cid = remoteShownChild;
    if (!cid || watchOpenedRef.current.has(cid)) return;
    if (sessionListRef.current.some((m) => m.claudeId === cid && !m.dormant)) return;
    watchOpenedRef.current.add(cid);
    resumePastSession({ id: cid, title: superTitleFor(cid), named: true, updatedAt: Date.now(), preview: '' } as unknown as PastSession, 'passive');
  }, [remoteShownChild, resumePastSession, superTitleFor]);
  // The agenda names a job by its tab title (the brief, what it does now, is its second line).
  const superNameFor = useCallback((claudeId: string): string => (
    sessionListRef.current.find((m) => m.claudeId === claudeId)?.title ?? ''
  ), []);
  // The slot's heading names the job as its tab does, its brief otherwise (K7).
  slotTitleRef.current = (sid: string) => plainJobName(superNameFor(sid) || superTitleFor(sid));
  // The owner looked at finished jobs in the agenda: the server's answer is the new record; a
  // refusal rejects and the rows stay new (no optimistic flip).
  // ── First paint after a reload: the record, once. Afterwards only pushes. ──────────
  const capsLoaded = caps !== null;
  /** Main's record drawn from what this window kept, until the server's answer confirms it: while
   *  it shows, its chat is NOT started (a stale record, rotated by a hand-over or turned off from
   *  the phone, would open a live composer on an old conversation). It shows whole meanwhile, on a
   *  session that waits (HeldSuperChat), and what he writes there goes to the live chat. */
  const [keptMain, setKeptMain] = useState<SuperStateView | null>(null);
  /** The kept record's conversation while unconfirmed: `ensureSuperSession` never starts it as
   *  main's chat, whichever path asks (super/superKept.ts `heldBack`). Only a server answer ends it. */
  const heldMainRef = useRef<string | null>(null);
  const releaseMainHold = useCallback(() => { heldMainRef.current = null; setKeptMain(null); }, []);
  useEffect(() => {
    // Known: no record to wait for (no desktop, a phone), or the GET answered (a failed one
    // too: an unread record must not hold a question for ever). Held alarms are released.
    const settle = () => {
      superKnownRef.current = true;
      setSuperKnown(true);
      const marked = markedChildren(allSupersRef.current);
      sessions.current.forEach((s) => { if (s.kind === 'chat') (s as ChatSession).setSuperChild(marked.has(s.claudeId)); });
    };
    if (!capsLoaded) return undefined;
    // A remote computer reads the stage from its own door once the live list says the project
    // is handed over (below); the phone reads no record at all.
    if (!caps?.desktop || isMacPhoneSurface()) { settle(); return undefined; }
    // This project's record as this window last saw it (super/superKept.ts): the stage and its
    // chat draw from it now, and the GET below replaces it. Never another project's: keyed by name.
    // A re-run before the answer keeps the hold on the copy already drawn: never released unread.
    const current = readSuperRecord(vault, MAIN_SUPER);
    const stillHeld = heldMainRef.current && current?.session === heldMainRef.current ? current : null;
    const kept = current ? null : readKeptSuperRecord(vault);
    let keptShown: SuperStateView | null = stillHeld;
    if (kept && activeSuperIdRef.current === MAIN_SUPER) {
      keptShown = withPendingEdits(kept);
      superStateRef.current = keptShown;
      heldMainRef.current = kept.enabled ? kept.session : null;
      setKeptMain(keptShown);
      setMainSuperState(keptShown);
      settle();
      if (kept.enabled) setSuperView('super');
    }
    // A failed read while the kept copy is held is no answer: it stays read only and is read again.
    return readUntilAnswered(() => fetchSuperState(scopedApi), { held: () => !!heldMainRef.current, onWait: settle, onAnswer: (st) => {
      // Answered: the hold ends (a failed read with nothing held settles on no record, as before).
      releaseMainHold();
      // MAIN's record (a member's stage opened first reads its own on the open).
      const mainShows = activeSuperIdRef.current === MAIN_SUPER;
      // A push that landed first is newer; never overwrite it with the GET. The kept copy is
      // older than either: the GET replaces it.
      const open = (cur: SuperStateView | null) => cur === null || (keptShown !== null && cur === keptShown);
      if (st && mainShows && open(superStateRef.current)) superStateRef.current = withPendingEdits(st);
      settle();
      if (!st) return;
      setMainSuperState((prev) => (open(prev) ? (mainShows ? withPendingEdits(st) : st) : prev));
      if (keptShown?.enabled && keptShown.session && (keptShown.session !== st.session || !st.enabled)) {
        // The kept record opened a Super conversation the server has moved on from (or turned off): it goes.
        const stray = sessionListRef.current.find((m) => m.mode === 'super' && !m.agent && m.claudeId === keptShown?.session);
        if (stray) dropStrayTabOfSuper(stray.id);
      }
      if (st.enabled && mainShows) setSuperView('super');
      else if (keptShown?.enabled && mainShows) setSuperView('panes');
    } });
  }, [capsLoaded, caps?.desktop, scopedApi]);
  /** Held: the shown record is still the kept one's conversation and no answer has come. A server
   *  write naming another session (a hand-over, a new conversation) is an answer of its own. */
  const mainHeld = !!keptMain && !!mainSuperState && mainSuperState.session === keptMain.session;
  /** The waiting chat's conversation while his voice is being taken or written out in it: the answer
   *  may be here, but the swap would cut the take off, so the live chat starts after it. */
  const [heldVoice, setHeldVoice] = useState<string | null>(null);
  const heldVoiceRef = useRef(heldVoice);
  heldVoiceRef.current = heldVoice;
  const heldSession = mainHeld && keptMain?.enabled ? keptMain.session : heldVoice;
  const heldItems = useMemo(() => (heldSession && vault ? readKeptSuperTranscript(vault, heldSession) ?? undefined : undefined), [heldSession, vault]);
  const heldChat = useMemo(() => (heldSession ? createTranscriptSession(heldSession, undefined, { waits: true }) : null), [heldSession]);
  /** The waiting chat until the live one took what it holds (`takeOverHeld`). */
  const heldChatRef = useRef<TranscriptSession | null>(null);
  if (heldChat) heldChatRef.current = heldChat;
  const onHeldVoice = useCallback((on: boolean) => setHeldVoice(on && heldSession ? heldSession : null), [heldSession]);
  useEffect(() => { if (!mainHeld) heldChat?.answered(); }, [mainHeld, heldChat]);
  /** His caret, for the live chat's box once it stands in the waiting one's place. */
  const heldCaretRef = useRef<{ sid: string; at: { start: number; end: number } } | null>(null);
  /** Members whose stage waits for its live chat, each on a session that waits, as main's
   *  (HeldSuperChat): the member's last messages are on screen from the click, and what he writes
   *  there goes to the live chat, also when he went elsewhere meanwhile. Owner 2026-12-26: on a
   *  loaded Mac the stage said only "Opening…" for as long as the server took to answer. */
  const memberHeldRef = useRef<Map<SuperId, TranscriptSession>>(new Map());
  /** The member whose waiting chat holds a voice take of his: the live chat starts after it. */
  const [memberVoice, setMemberVoice] = useState<SuperId | null>(null);
  const memberVoiceRef = useRef(memberVoice);
  memberVoiceRef.current = memberVoice;
  const takeOverHeld = useCallback((live: ChatSession, member?: SuperId) => {
    const held = member ? memberHeldRef.current.get(member) : heldChatRef.current;
    if (!held) return;
    if (member) {
      memberHeldRef.current.delete(member);
      // Its pane leaves only after the live chat is there (main's has left by now), so where he
      // reads and types is read here; on no screen, there is no caret to give back.
      if (held.container.isConnected) noteLeaving(held); else held.leftCaret = null;
    } else heldChatRef.current = null;
    // The server named another conversation (a hand-over): his chips and quote move to it.
    if (held.claudeId !== live.claudeId) {
      const staged = readScratch(held.claudeId);
      if (staged.attachments.length) addAttachments(live.claudeId, staged.attachments);
      // A chip still uploading settles under the old id: its path follows it.
      const uploads = pendingUploads(held.claudeId);
      if (uploads.length) trackUpload(live.claudeId, Promise.allSettled(uploads).then(() => {
        for (const a of readScratch(held.claudeId).attachments) settleAttachment(live.claudeId, a.id, a.path ?? null, a.note);
      }));
      if (staged.quote) setQuote(live.claudeId, staged.quote);
      clearDraft(vault, held.claudeId);
    }
    handOverWaiting(held, live);
    if (held.leftCaret) heldCaretRef.current = { sid: live.id, at: held.leftCaret };
  }, [vault]);
  /** No live chat will take a member's waiting one's place: its words stay as its draft. */
  const keepMemberWords = useCallback((sid: SuperId) => {
    const held = memberHeldRef.current.get(sid);
    if (!held) return;
    memberHeldRef.current.delete(sid);
    keepWaitingAsDraft(held, vault);
  }, [vault]);
  /** What he picks in the waiting chat's model menu: the live chat starts on it. */
  const [heldPick, setHeldPick] = useState<{ model?: string; effort?: string }>({});
  const heldPickRef = useRef(heldPick);
  heldPickRef.current = heldPick;
  // The Super was turned off meanwhile: no chat takes his words, so they stay as this chat's draft.
  useEffect(() => {
    const held = heldChatRef.current;
    if (!held || heldChat || !mainSuperState || mainSuperState.enabled) return;
    heldChatRef.current = null;
    keepWaitingAsDraft(held, vault);
  }, [heldChat, mainSuperState, vault]);
  // Every record main shows is kept for the next open of this project (the GET and each push).
  useEffect(() => { if (vault && mainSuperState) keepSuperRecord(vault, mainSuperState); }, [vault, mainSuperState]);

  // ── The remote stage (hands-free sekmeler W2, D5): a computer on the tunnel (useRemoteStage.ts)
  const dropRemoteStage = useCallback(() => {
    if (!superStateRef.current?.enabled) return;
    setSuperState((prev) => (prev ? { ...prev, enabled: false } : prev));
    setSuperView('panes');
  }, [setSuperState]);
  // A remote screen reads the stage of the super it shows (a member's from the phone sheet,
  // plan-r10 AC9): its door takes the superId, main's request is unchanged.
  const { superRow: remoteSuperRow } = useRemoteStage({
    remoteDesktop, vault, api: scopedApi, superId: activeSuperId, shown: !!superState?.enabled,
    onStage: (st) => { superKnownRef.current = true; setSuperState(withPendingEdits(st)); setSuperView('super'); },
    onOff: dropRemoteStage,
  });

  // ── The Super Agent's own chat: opened (or re-bound) whenever the mode is on ────────
  // Kind chat, mode `super`, pin = the recorded session. Resumed (`--resume`) unless the
  // hand-over that minted it is the one asking, which starts it under that id. It follows the
  // vault's permission switch like any chat (decision 14): `spawn`'s chat arm resolves it.
  const superFreshRef = useRef<string | null>(null);
  /** Member Super sessions the server just minted (`born`): started under that id, never resumed. */
  const memberFreshRef = useRef<Set<string>>(new Set());
  // A MEMBER's Super (plan-r10 1): the same chat, mode `super` + `chatAgent: <slug>` (bound before
  // the spawn, so the URL carries it and every respawn keeps it), on the member's manifest model
  // and effort (a Codex or Antigravity member on the project's Super default, explicit). The server
  // fresh-pins a never-opened id and reattaches to a live one; it delivers main's waiting work on
  // attach, so two windows never deliver twice.
  const memberSpawnRef = useRef<(slug: string, livesOn: string | null) => SuperStart>((_slug, livesOn) => memberSuperSpawn(null, livesOn));
  const memberRoster = useAgents();
  memberSpawnRef.current = (slug, livesOn) => memberSuperSpawn(findAgent(memberRoster.data, slug), livesOn);
  // The instance's member edit gate (plan ekip-penceresi-v2, Decision 4): every change of the
  // stage's member passes it, so a switch that would replace a form with unsaved text asks first.
  const memberEdit = useMemberEdit();
  const memberEditRef = useRef(memberEdit);
  memberEditRef.current = memberEdit;
  // The Team list docked at the chat area's left (plan ekip-penceresi-v2, C2): the surface starts
  // after it, so the stage measures `content - inset` and never lays out under the list.
  const teamInset = useTeamListInset(vault ?? '');
  // Each session's own chat card offers the sizes the server computed for it (K4): the record
  // lives here, the card lives in the session's pane, so the items are published by session id.
  // Every super's record counts (main's children ask too); a session whose items closed is
  // unpublished, so its card falls back to what it always offered.
  const grantViews = useMemo(
    () => sessionGrantViews(vaultSupers, (slug) => findAgent(memberRoster.data, slug)?.title || slug),
    [vaultSupers, memberRoster.data],
  );
  // The bar names a member's mirror by its title on this Mac ('' falls back to the slug). A
  // routine's head fetches its own title (RoutineHead): this surface never reads the automations
  // list (S3, chat-whiteboard-agents.test.ts).
  const barMemberTitle = useCallback((slug: string) => findAgent(memberRoster.data, slug)?.title ?? '', [memberRoster.data]);
  const publishedGrantSids = useRef<Set<string>>(new Set());
  useEffect(() => {
    const next = new Set(grantViews.keys());
    for (const sid of publishedGrantSids.current) if (!next.has(sid)) publishSessionGrantItems(sid, null);
    for (const [sid, view] of grantViews) publishSessionGrantItems(sid, view);
    publishedGrantSids.current = next;
  }, [grantViews]);
  useEffect(() => () => {
    for (const sid of publishedGrantSids.current) publishSessionGrantItems(sid, null);
    publishedGrantSids.current = new Set();
  }, []);
  /** A tab that holds a Super's conversation without being its pane goes (its process too): not
   *  `closeSessionById`, which ends the conversation's pins and drafts, and this conversation goes
   *  on as the Super. */
  const dropStrayTabOfSuper = useCallback((sid: string) => {
    try { sessions.current.get(sid)?.dispose(); } catch { /* best-effort: the tab still goes */ }
    sessions.current.delete(sid);
    sessionListRef.current = sessionListRef.current.filter((m) => m.id !== sid);
    panesRef.current = panesRef.current.map((p) => removeFromPane(p, sid)).filter((p) => p.tabs.length > 0);
    setSessionList((prev) => prev.filter((m) => m.id !== sid));
    setPanes((prev) => prev.map((p) => removeFromPane(p, sid)).filter((p) => p.tabs.length > 0));
    setMinimizedIds((prev) => (prev.includes(sid) ? prev.filter((x) => x !== sid) : prev));
  }, []);
  /** A member mirror's TAB goes, never its conversation (that goes on as the member's Super):
   *  the parked words, pins and drafts kept under it stay, unlike `closeSessionById`. */
  const dropMemberMirrorTab = useCallback((cid: string) => {
    memberMirrorsRef.current.delete(cid);
    const meta = sessionListRef.current.find((m) => m.claudeId === cid);
    if (meta) dropStrayTabOfSuper(meta.id);
  }, [dropStrayTabOfSuper]);
  /** The tool, model and effort main's chat starts on (the waiting chat shows the same). */
  const mainSuperStart = useCallback((session: string, fresh: boolean): SuperStart => {
    const { superModel, superEffort, superTool } = agentSettingsRef.current;
    const start = superStartRule({ livesOn: superLivesOn(session, MAIN_SUPER, fresh), saved: { tool: superTool, model: superModel, effort: superEffort }, fallback: { model: DEFAULT_AGENT_SETTINGS.superModel, effort: DEFAULT_AGENT_SETTINGS.superEffort } });
    const pick = heldPickRef.current;
    return { ...start, model: pick.model || start.model, effort: pick.effort || start.effort };
  }, [superLivesOn]);
  const ensureSuperSession = useCallback((session: string, superId: SuperId = MAIN_SUPER): ChatSession | null => {
    // A kept record the server has not confirmed starts nothing (its tail shows read only).
    if (heldBack(heldMainRef.current, superId === MAIN_SUPER, session)) return null;
    if (superId === MAIN_SUPER && heldVoiceRef.current) return null;
    if (superId !== MAIN_SUPER && memberVoiceRef.current === superId) return null;
    const open = sessionListRef.current.find((m) => m.claudeId === session);
    if (open) {
      const live = sessions.current.get(open.id);
      if (open.mode === 'super' && live && live.kind === 'chat') {
        takeOverHeld(live as ChatSession, superId === MAIN_SUPER ? undefined : superId);
        return live as ChatSession;
      }
      // A tab that holds this Super's conversation but is no Super pane: a plain chat tab a
      // session link opened before this window held the member's record, then parked or dormant
      // (owner 2026-11-16, Ege: the member's stage stayed blank, his Telegram messages unanswered).
      // It can never take a Telegram turn, and while it stands here the stage draws nothing. It
      // goes, and the Super's own pane opens below (it adopts a Super the server already runs).
      if (!canSpawn) return null;
      dropStrayTabOfSuper(open.id);
    }
    if (!canSpawn) return null;
    const member = memberOf(superId);
    if (member) {
      bindChatAgent(session, member);
      // Its record's session is new until its first turn: started under that id, never resumed.
      const fresh = superFreshRef.current === session || memberFreshRef.current.has(session);
      memberFreshRef.current.delete(session);
      // D12: the tool its conversation lives in (a pick in this window, else its record's), else
      // the member's own tool when it can lead a Super; one rule with the server's headless wake.
      const { model, effort, tool: startTool, cannotLead } = memberSpawnRef.current(member, superLivesOn(session, superId, fresh));
      bindChatTool(session, startTool);
      noteSuperCannotLead(session, cannotLead);
      const s = spawn(false, session, !fresh, 'chat', '', model, true, '', false, effort, false, 'super', '', '', superPaneReattach(fresh, isMacPhoneSurface())) as ChatSession;
      takeOverHeld(s, superId);
      const meta: SessionMeta = { id: s.id, title: member, kind: 'chat', bypass: s.bypass, claudeId: session, mode: 'super', agent: member };
      sessionListRef.current = [...sessionListRef.current, meta];
      // admitTab: exempt, like main's own session (a Super is never a tab).
      setSessionList((prev) => (prev.some((m) => m.claudeId === session) ? prev : [...prev, meta]));
      return s;
    }
    const fresh = superFreshRef.current === session;
    superFreshRef.current = null;
    // Its own default (Settings -> Chat -> Super Agent; Opus at high unless the owner saved
    // another pair, or "Set as default" in its composer saved a tool), never the chat default. A
    // hand-over's successor opens here too. D12: the tool its conversation lives in first.
    const start = mainSuperStart(session, fresh);
    bindChatTool(session, start.tool);
    noteSuperCannotLead(session, start.cannotLead);
    const s = spawn(false, session, !fresh, 'chat', '', start.model, true, '', false, start.effort, false, 'super', '', '', superPaneReattach(fresh, isMacPhoneSurface())) as ChatSession;
    takeOverHeld(s);
    setHeldPick({});
    // Registered in the roster (so it is portaled and homed) but NEVER in a pane.
    const meta: SessionMeta = { id: s.id, title: 'Claude', kind: 'chat', bypass: s.bypass, claudeId: session, mode: 'super' };
    sessionListRef.current = [...sessionListRef.current, meta];
    // admitTab: exempt (the Super Agent's own session; `handOver` checked the cap first).
    setSessionList((prev) => (prev.some((m) => m.claudeId === session) ? prev : [...prev, meta]));
    return s;
  }, [canSpawn, spawn, dropStrayTabOfSuper, superLivesOn, mainSuperStart, takeOverHeld]);
  // Before the paint: the live chat takes the waiting one's place in the same frame.
  useLayoutEffect(() => {
    // A remote computer joins the Super's chat as a mirror, only while the Mac runs it.
    if (isMacPhoneSurface() && !(remoteDesktop && remoteSuperRow?.live)) return;
    // Main's chat, whichever stage shows (it is never closed by a switch).
    // Re-run when the hold ends (`mainHeld`): `ensureSuperSession` refused it until then.
    if (mainSuperState?.enabled && mainSuperState.session && canSpawn && !mainHeld && !heldVoice) ensureSuperSession(mainSuperState.session);
  }, [mainSuperState?.enabled, mainSuperState?.session, canSpawn, ensureSuperSession, remoteDesktop, remoteSuperRow?.live, mainHeld, heldVoice]);
  // ── Spawning a cold member (plan-r10 1): main gave it work that waits for delivery and no chat
  // of this window holds its Super. Started ONCE per member per window (the server delivers on
  // attach, so two windows starting it never deliver twice); a member whose chat ended may be
  // started again the next time its summary says work waits.
  const memberSummaries = useMemberSummaries(scopedApi, vault, !!caps?.desktop && !isMacPhoneSurface());
  /** Each member this window started cold: when, and how many times in a row (end review M5). */
  const coldTriedRef = useRef<Map<string, ColdTry>>(new Map());
  const [coldTick, bumpColdTick] = useReducer((x: number) => x + 1, 0);
  const liveMembers = useMemo(() => new Set(sessionList
    .filter((m) => m.mode === 'super' && !m.dormant && (m.agent || chatAgentFor(m.claudeId)))
    .map((m) => m.agent || chatAgentFor(m.claudeId))), [sessionList]);
  useEffect(() => {
    const tried = coldTriedRef.current;
    // Work taken (nothing pending any more): its tries start over the next time main gives it some.
    for (const slug of [...tried.keys()]) {
      if (!memberSummaries.some((m) => m.slug === slug && m.pending > 0)) tried.delete(slug);
    }
    if (!canSpawn || isMacPhoneSurface()) return undefined;
    const now = Date.now();
    // A failed open, or a chat that ended before it took the request, is tried again after its
    // wait (30 s, then 2 min): never once and for ever.
    const { waiting } = coldWaiting(tried, now);
    const fresh = coldMembers(memberSummaries, liveMembers, waiting);
    for (const slug of fresh) {
      const prev = tried.get(slug);
      tried.set(slug, { at: now, tries: (prev?.tries ?? 0) + 1 });
      const sid = memberSuperId(slug);
      void openMemberSuper(scopedApi, slug).then((r) => {
        if (!mountedRef.current) return;
        if (!r.ok) { bumpColdTick(); return; }
        if (r.state) setSuperRecordFor(sid, r.state);
        if (r.born) memberFreshRef.current.add(r.session);
        ensureSuperSession(r.session, sid);
      });
    }
    // Look again when the next wait runs out (the summary may not change meanwhile).
    const { nextAt } = coldWaiting(tried, Date.now());
    if (nextAt === null) return undefined;
    const timer = window.setTimeout(bumpColdTick, Math.max(0, nextAt - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [memberSummaries, liveMembers, canSpawn, scopedApi, setSuperRecordFor, ensureSuperSession, coldTick]);
  // The member whose stage shows: its chat, from ITS record (read here, so a render where the view
  // still holds another super's record can never bind that session to this member).
  const activeMemberSession = (() => {
    if (!memberOf(activeSuperId)) return null;
    const rec = vaultSupers.find((r) => r.superId === activeSuperId)?.record;
    return rec?.enabled && rec.session ? rec.session : null;
  })();
  useEffect(() => {
    if (isMacPhoneSurface() || !activeMemberSession || !canSpawn) return;
    ensureSuperSession(activeMemberSession, activeSuperId);
  }, [activeMemberSession, activeSuperId, canSpawn, ensureSuperSession, memberVoice]);
  // The stage's member and its conversation as far as this window knows it: its record here, else
  // the summary the side menu already read. Known members' last messages are read ahead, one at a
  // time, so the click finds them (superKept.ts, as on the phone).
  const activeMemberSummary = memberOf(activeSuperId) ? memberSummaries.find((m) => m.slug === memberOf(activeSuperId)) : undefined;
  const activeMemberKnown = activeMemberSession
    ?? (activeMemberSummary?.enabled && !activeMemberSummary.approval ? activeMemberSummary.session ?? null : null);
  useEffect(() => {
    if (!vault || isMacPhoneSurface()) return;
    void prefetchMemberTails([{ vault, members: memberSummaries.filter((m) => m.enabled && !m.approval) }]);
  }, [vault, memberSummaries]);

  // ── What the server pushes down the Super Agent's socket ───────────────────────────
  superSignalRef.current = (signal, from) => {
    // A member's push while another super shows (or main's while a member's does): its record is
    // written in the store, the view and its pending edits stay the active super's.
    if (from !== activeSuperIdRef.current) {
      if (signal.kind !== 'state') return;
      const other = readSuperStateView(signal.state);
      if (other) setSuperRecordFor(from, other);
      return;
    }
    if (signal.kind === 'stage') {
      // The remote stage's frame: the server's allowlisted view (super/remoteStage.ts).
      if (!remoteDesktop) return;
      const st = remoteStageState(signal.state);
      if (!st) return;
      if (!st.enabled) { setSuperState((prev) => (prev ? { ...prev, enabled: false } : prev)); setSuperView('panes'); return; }
      setSuperState(withPendingEdits(st));
      setSuperView('super');
      return;
    }
    if (signal.kind !== 'state') return;
    const st = readSuperStateView(signal.state);
    if (st) setSuperState(withPendingEdits(st));
  };

  // ── Mark the children (D16): no alarm, no badge, no project-chip `waiting` ──────────
  // A child just opened for a `delegate` stays marked until the record names it, its mark runs
  // out (the server never recorded it), or the mode goes off — never unmarked in between.
  useEffect(() => {
    const now = Date.now();
    const marks = childMarks(allSupersView, superDelegated, now);
    if (marks.delegated.size !== superDelegated.size) { setSuperDelegated(marks.delegated); return undefined; }
    const set = marks.marked;
    // Before the record is read nobody knows who is a child: the alarm keeps waiting (`settle`
    // in the first-paint GET releases it), never an early "not a child" from an empty record.
    const known = superKnownRef.current || vaultSupers.length > 0;
    sessions.current.forEach((s) => {
      if (s.kind === 'chat') (s as ChatSession).setSuperChild(known ? set.has(s.claudeId) : null);
    });
    if (marks.nextExpiry === null) return undefined;
    const timer = setTimeout(() => setSuperDelegated((prev) => {
      const next = childMarks(allSupersRef.current, prev, Date.now()).delegated;
      return next.size === prev.size ? prev : next;
    }), Math.max(0, marks.nextExpiry - now) + 50);
    return () => clearTimeout(timer);
  }, [allSupersView, vaultSupers.length, sessionList, superDelegated]);

  /** The server's park focus grace (chat-park.ts FOCUS_GRACE_MS): a tab he touched this recently is his. */
  const DORMANT_CLOSE_GRACE_MS = 2 * 60_000;
  // ── Ended children never come back as tabs (`super end`) ──────────────────────────
  // `super end` closes a live child's tab itself (the park frame's `end`). A child ended while
  // no window held it (drained), or restored dormant by a relaunch before the record arrived,
  // still has a DORMANT roster entry: closed here once the record names it ended. A live tab is
  // never touched (the owner reopened it from Past chats: his to keep). Nor is the dormant tab
  // he is looking at, touched within the focus grace, or holding his unsent draft: it closes at
  // a later record push, once he has moved on.
  useEffect(() => {
    const ended = endedChildIds(allSupersView);
    if (!ended.size) return;
    for (const m of sessionList) {
      if (!m.dormant || !m.claudeId || !ended.has(m.claudeId)) continue;
      if (focusedSessionId === m.id && ownerLookingRef.current()) continue;
      if (Date.now() - (ownerTouchRef.current.get(m.id) ?? 0) < DORMANT_CLOSE_GRACE_MS) continue;
      const s = sessions.current.get(m.id);
      if (s?.kind === 'chat' && (s as ChatSession).getModel().draft.trim()) continue;
      closeSessionById(m.id);
    }
  }, [allSupersView, sessionList, closeSessionById, focusedSessionId]);

  // ── A child the server started with no window here is adopted (field 2026-11-26) ─────
  // headless-child.ts starts main's child itself when no window answers; its process runs on a
  // socket nobody holds, so no window had a tab for it: its card drew the read-only transcript,
  // its permission row showed no Allow / Deny ("A permission is waiting in that chat") and the
  // request waited for ever. The Mac window that shows main's record adopts every such child that
  // really runs on the server (`live-chats`), passively: the server binds its live process and
  // replays the requests it waits on, so the card and the row answer it. Opened like a
  // delegate's tab. Only main's: a member's child connects with a crew ticket only its own
  // delegate mints. A child nothing runs (ended, exited) is never started again from here.
  // Keyed on each unopened child's row too: a child that was not running at the last check and is
  // started later (its row moves) is checked again, never left a ghost until a reload.
  const mainChildrenKey = mainSuperState?.enabled
    ? unopenedChildren(mainSuperState.children, new Set(sessionList.map((m) => m.claudeId).filter((c): c is string => !!c)), mainSuperState.session)
      .map((sid) => `${sid}:${hasOwnKey(mainSuperState.children, sid) ? mainSuperState.children[sid].row ?? '' : ''}:${hasOwnKey(mainSuperState.children, sid) ? mainSuperState.children[sid].rowAt ?? '' : ''}`).join(',')
    : '';
  useEffect(() => {
    // Only once the roster is restored: a relaunch reopens its own child tabs (passively) from it,
    // and an empty roster read before that would adopt them a second time.
    if (!mainChildrenKey || !rosterKnown || isMacPhoneSurface() || !canSpawn || !vault) return undefined;
    let gone = false;
    const ask = () => scopedApi.get<LiveChatsWire>('/agent/live-chats');
    void ask().catch(() => ask()).then((wire) => {
      if (gone || !hydratedRef.current) return;
      const live = new Set((wire?.chats ?? []).map((c) => c.conversationId));
      const st = vaultSupersRef.current.find((r) => r.superId === MAIN_SUPER)?.record;
      if (!st?.enabled) return;
      const open = new Set(sessionListRef.current.map((m) => m.claudeId).filter((c): c is string => !!c));
      for (const child of unopenedChildren(st.children, open, st.session)) {
        if (!live.has(child)) continue;
        if (!admitTab()) return;
        if (!hasOwnKey(st.children, child)) continue;
        const c = hasOwnKey(st.children, child) ? st.children[child] : undefined;
        if (!c) continue;
        const s = spawn(false, child, true, 'chat', '', c.model ?? '', true, '', false, c.effort ?? '', false, (c.mode as ChatMode | undefined) ?? DEFAULT_CHAT_MODE, '', '', 'passive') as ChatSession;
        s.setSuperChild(true);
        sessionListRef.current = [...sessionListRef.current, { id: s.id, title: c.brief || titleFor(s), kind: 'chat', bypass: s.bypass, claudeId: s.claudeId }];
        setSessionList((prev) => [...prev, {
          id: s.id, title: c.brief || titleFor(s), kind: 'chat', bypass: s.bypass, claudeId: s.claudeId,
          ...(c.mode && c.mode !== DEFAULT_CHAT_MODE ? { mode: c.mode as ChatMode } : {}),
        }]);
        setPanes((prev) => placeDelegatedChild(prev, activePaneIdRef.current, s.id, nextPaneId).panes);
      }
    }).catch((err: unknown) => {
      // Said, never silent: the next record change checks again.
      console.warn('[super] could not read the running chats to adopt a child the server started:', err);
    });
    return () => { gone = true; };
  }, [mainChildrenKey, rosterKnown, canSpawn, vault, scopedApi, spawn, admitTab]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── The owner-activity lease: one POST per 5 s at most, and only while typing ─────────
  useEffect(() => {
    // Only while handed over; the pending trailing post dies with take-back or the unmount.
    // Never from the tunnel: the activity lease and the recap are the Mac window's.
    if (!superState?.enabled || isMacPhoneSurface()) return undefined;
    // The super whose stage shows (a member's typing holds a member's lease; main's is unchanged).
    const leaseApi = forSuper(scopedApi, activeSuperId);
    const lease = createActivityLease(() => { void postSuperActivity(leaseApi).catch(() => undefined); });
    superLeaseRef.current = lease;
    return () => {
      lease.dispose();
      if (superLeaseRef.current === lease) superLeaseRef.current = null;
    };
  }, [scopedApi, superState?.enabled, activeSuperId]);

  // ── The return recap (D13): back after ≥ 10 min away, while handed over ────────────
  useEffect(() => {
    if (!superState?.enabled || isMacPhoneSurface()) return undefined;
    return onWindowActivity((next, prev, change) => {
      if (shouldRecap(prev.focused, next.focused, change.unfocusedMs, !!superStateRef.current?.enabled)) {
        void postSuperRecap(scopedApi).catch(() => undefined);
      }
    });
  }, [superState?.enabled, scopedApi]);

  // ── The Super Agent's window-side verbs (`super delegate`, `super answer`, `super allow`) ───────────
  // The server already checked the caller, the cap and (for answer) the child's pending
  // request; the window re-checks what only it can see and does the work the way the owner's
  // own click would.
  superCommandRef.current = async ({ verb, args, superId }) => {
    // The record of the super the frame is for (absent or unknown = main): the active one is this
    // render's copy, any other is read from the keyed store. No record = refused, as ever.
    const frameSuper = superIdOf(superId ?? args.superId);
    const st = frameSuper === activeSuperId ? superStateRef.current : readSuperRecord(vault, frameSuper);
    if (!st?.enabled) return { ok: false, error: 'not_handed_over' };
    if (verb === 'delegate') {
      // When the frame reached this window and whether it was hidden: the server logs both, so a
      // slow open shows where the time went (window-open.log, field 2026-11-15).
      const got = Date.now();
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      // Past the server's deadline: open NO child (the server would never record it).
      if (delegateExpired(args)) return { ok: false, error: 'expired' };
      const d = delegateArgs(args);
      if (!d.ok) return d;
      if (!canSpawn || !vault) return { ok: false, error: 'cannot_spawn' };
      // The server minted the prompt's token itself (field 2026-12-16: this window's own request
      // for one failed while it was hidden, and no child opened); only an older frame needs it.
      const prepared = delegatePromptToken(args) ? { inline: '', token: delegatePromptToken(args) } : await preparePrompt(vault, d.prompt);
      // …checked again after the prompt is prepared: that wait can be what ran past it.
      if (delegateExpired(args)) return { ok: false, error: 'expired' };
      // Follows the vault's permission switch like any chat (decision 13): no explicit bypass.
      if (!admitTab()) return { ok: false, error: 'tabs_full' };
      // The id the server named: if this answer is lost, the server still finds the child by it
      // and never starts a twin without a window (field 2026-11-25).
      const childId = d.childId && !chatByClaudeId(d.childId) ? d.childId : newClaudeId();
      leanOpeningRef.current.set(childId, d.mcp);
      if (d.tool) bindChatTool(childId, d.tool);
      // A member Super's child: the server's crew ticket rides on its connection (main's frames
      // carry none, so its child's URL is unchanged).
      bindCrewTicket(childId, args.crewTicket);
      // The project's first read (C15a): the server runs it `auto` whatever the URL says, so its
      // tab never claims bypass (explicitBypass with bp = false); every other child follows the
      // vault's switch as before.
      const firstRead = args.firstRead === true;
      // An explicit `--model` (an escalated `--model opus` job among them) is a pick: kept under Eco Plus.
      noteChatModelPick(childId, d.model);
      const s = spawn(false, childId, false, 'chat', prepared.inline, d.model, true, prepared.token, false, d.effort, firstRead, d.mode, d.account ?? '') as ChatSession;
      s.setSuperChild(true);
      // …and it STAYS marked until the server's push names it (the mark effect would otherwise
      // unmark it on the next roster change, before the push lands).
      const markUntil = delegateMarkUntil(args);
      setSuperDelegated((prev) => new Map(prev).set(s.claudeId, markUntil));
      setSessionList((prev) => [...prev, {
        id: s.id, title: d.title || titleFor(s), kind: 'chat', bypass: s.bypass, claudeId: s.claudeId,
        ...(d.mode !== DEFAULT_CHAT_MODE ? { mode: d.mode } : {}),
      }]);
      // A NON-active tab of the active pane (D5): take-back shows the owner's layout + it. With
      // no pane at all it gets one (the "keep activePaneId real" effect then points at it).
      setPanes((prev) => placeDelegatedChild(prev, activePaneId, s.id, nextPaneId).panes);
      return { ok: true, result: { sessionId: s.claudeId, got, hidden } };
    }
    if (verb === 'answer') {
      // Past its deadline the server answered the card itself (no window answered in time,
      // field 2026-11-13): a window that wakes late must not answer it twice.
      if (pastDeadline(args)) return { ok: false, error: 'expired' };
      const child = typeof args.child === 'string' ? args.child : '';
      const requestId = typeof args.requestId === 'string' ? args.requestId : '';
      if (!hasOwnKey(st.children, child)) return { ok: false, error: 'not_a_child' };
      const cs = chatByClaudeId(child);
      if (!cs) return { ok: false, error: 'child_not_open' };
      // Only an AskUserQuestion card — never a permission, never a plan approval.
      const q = cs.getModel().pending.find((p): p is PendingQuestion => p.kind === 'question' && p.requestId === requestId);
      if (!q) return { ok: false, error: 'no_such_question' };
      // The OWNER's answer from a surface without the child's socket (the hands-free phone,
      // /api/agent/super-answer): "Unclear — ask again", exactly as the child's card sends it…
      if (typeof args.unclear === 'string') {
        if (!cs.answer(requestId, { behavior: 'deny', message: args.unclear || 'Unclear — please ask again.' })) return { ok: false, error: 'not_connected' };
        return { ok: true };
      }
      // …or the card's own picks and notes, keyed by the child's question texts (every question,
      // several picks a question): the full card, not the agent's one-label form.
      const choices = Array.isArray(args.choices) ? args.choices.filter((c): c is string => typeof c === 'string') : [];
      const picks = args.picked !== undefined
        ? ownerAnswerPicks(q.questions, args.picked, args.notes)
        : superAnswerPicks(q.questions, choices, typeof args.text === 'string' ? args.text : undefined);
      if (!picks.ok) return picks;
      // Exactly what the child's own card sends (`answerQuestion` builds the load-bearing
      // `{questions, answers}` shape).
      // Not written (the child's socket is down): the card is still pending, and saying so is
      // the honest answer — never report an answer nobody received.
      if (!cs.answerQuestion(requestId, q.questions, picks.picked, picks.notes)) return { ok: false, error: 'not_connected' };
      return { ok: true };
    }
    if (verb === 'allow') {
      // `super allow` (the Super answering its Bypass child's residual permission) or the
      // owner's Allow/Deny from the phone (`by: 'owner'`): only a PERMISSION card, never a
      // question or a plan approval (super/superAllow.ts).
      return superAllow(args, (child) => hasOwnKey(st.children, child), chatByClaudeId);
    }
    if (verb === 'resume') {
      // `super resume <child>`: the same conversation (`--resume <id>`), as a child again. A
      // parked tab resumes in place; an ended child (no tab) gets a new one, opened like a
      // delegate's. A child already running is only reported.
      // Past its deadline the server reopened it itself (a hidden window wakes late): a second
      // process for the same conversation would end the server's.
      if (pastDeadline(args)) return { ok: false, error: 'expired' };
      const child = typeof args.child === 'string' ? args.child : '';
      if (!hasOwnKey(st.children, child) || child === st.session) return { ok: false, error: 'not_a_child' };
      const existing = sessionListRef.current.find((m) => m.claudeId === child);
      if (existing && !existing.dormant) return { ok: true, result: { sessionId: child, running: true } };
      if (!canSpawn || !vault) return { ok: false, error: 'cannot_spawn' };
      setSuperDelegated((prev) => new Map(prev).set(child, Date.now() + DELEGATE_MARK_GRACE_MS));
      if (existing) {
        // A parked tab comes back exactly as it was parked (`resumeSession`): say so, so the
        // record holds what runs, not the request.
        // Report exactly what `resumeSession` reopens it on (`resumePlan`), so the record holds
        // what runs: a tab the relaunch held dormant resumes on the roster's settings. Reopened as
        // a terminal, nothing chat-shaped is reported and the record keeps its own.
        const plan = resumePlan(existing, claudeKind);
        resumeSession(existing.id);
        if (plan.spawnKind !== 'chat') return { ok: true, result: { sessionId: child } };
        return { ok: true, result: { sessionId: child, mode: (plan.asChat && existing.mode) || DEFAULT_CHAT_MODE, model: plan.launch.model ?? '', effort: plan.launch.effort ?? '' } };
      }
      const r = delegateArgs({ prompt: '-', mode: args.mode, model: args.model, effort: args.effort, title: args.title });
      if (!r.ok) return r;
      if (!admitTab()) return { ok: false, error: 'tabs_full' };
      noteChatModelPick(child, r.model);
      const s = spawn(false, child, true, 'chat', '', r.model, true, '', false, r.effort, false, r.mode) as ChatSession;
      s.setSuperChild(true);
      setSessionList((prev) => [...prev, {
        id: s.id, title: r.title || titleFor(s), kind: 'chat', bypass: s.bypass, claudeId: s.claudeId,
        ...(r.mode !== DEFAULT_CHAT_MODE ? { mode: r.mode } : {}),
      }]);
      setPanes((prev) => placeDelegatedChild(prev, activePaneId, s.id, nextPaneId).panes);
      return { ok: true, result: { sessionId: child, mode: r.mode, model: r.model, effort: r.effort } };
    }
    return { ok: false, error: 'unknown_verb' };
  };

  // ── The layout the owner edits: a drop, Others, side by side, minimize, close (F3, §0 C3) ──
  // Applied at once (optimistic) and kept on top of every push until the server's state
  // carries it, so a push that left before the POST landed never snaps the card back.
  // Answers a promise settled once the server's answer (or, after a failure, the record read again)
  // is applied: a closing tab is held only until then (usePageTabs).
  const editSuperLayout = useCallback((patch: LayoutPatch): Promise<void> | undefined => {
    // The super the gesture was made on: its answer is written there, even after a switch.
    const sid = activeSuperIdRef.current;
    // A refused member's stage has no record to write: its placeholder takes the gesture (G-AC1).
    const placeholderOf = memberOf(sid);
    if (placeholderOf && !superStateRef.current) {
      setPlaceholderPatches((prev) => ({ slug: placeholderOf, patches: prev.slug === placeholderOf ? [...prev.patches, patch] : [patch] }));
      return;
    }
    const api = forSuper(scopedApi, sid);
    const setSuperState = (next: SuperRecordUpdate) => setSuperRecordFor(sid, next);
    pendingPatchesRef.current = [...pendingPatchesRef.current, patch];
    setSuperState((prev) => (prev ? applyLayoutPatch(prev, patch) : prev));
    const settle = () => { pendingPatchesRef.current = pendingPatchesRef.current.filter((p) => p !== patch); };
    // A save that did not land never stays on screen as if it had (end review r8): the patch
    // goes and the record is read again, so the card returns to where the server has it. A
    // server that is down pushes the record itself when the socket comes back.
    const notSaved = (why: unknown): Promise<void> => {
      settle();
      console.warn('[super] the layout was not saved:', why);
      // A remote screen: re-read the stage; a take-back meanwhile ('off') drops it at once.
      if (isMacPhoneSurface()) return fetchRemoteStage(scopedApi, sid).then((st) => { if (st === 'off') dropRemoteStage(); else if (st) setSuperState(withPendingEdits(st)); }, () => undefined);
      return fetchSuperState(api).then((st) => { if (st) setSuperState(withPendingEdits(st)); }, () => undefined);
    };
    // A look changes nothing on the stage: its answer (read before the server's lock, every 30 s
    // while a panel is open) must never paint over a newer push.
    const lookOnly = Object.keys(patch).every((k) => k === 'touch');
    // A remote computer arranges through its own door, which takes only the arranging keys; a
    // gesture with nothing left for it (a look) is the screen's own and goes nowhere.
    if (isMacPhoneSurface()) {
      if (!remoteLayoutPatch(patch)) { settle(); return; }
      return postRemoteLayout(scopedApi, patch, sid).then(
        (st) => { if (!st) return notSaved('no state in the answer'); settle(); setSuperState(withPendingEdits(st)); return undefined; },
        notSaved,
      );
    }
    return postSuperLayout(api, patch).then(
      (st) => { if (!st) return notSaved('no state in the answer'); settle(); if (!lookOnly) setSuperState(withPendingEdits(st)); return undefined; },
      notSaved,
    );
  }, [scopedApi, dropRemoteStage, setSuperRecordFor]);
  editLayoutRef.current = editSuperLayout;

  // The owner opens a card himself: the answer's state is applied here, because a push goes down
  // the Super chat's socket and this request may have none (super.ts `ownerDoor`).
  const openCardOnStage = useCallback(async (body: SuperOpenBody) => {
    const sid = activeSuperIdRef.current;
    const api = forSuper(scopedApi, sid);
    const { id, groupId, state } = await postSuperOpen(api, body);
    const st = state ?? await fetchSuperState(api);
    if (st) setSuperRecordFor(sid, sid === activeSuperIdRef.current ? withPendingEdits(st) : st);
    return { id, groupId };
  }, [scopedApi, setSuperRecordFor]);
  openCardRef.current = openCardOnStage;

  // O11: a card dropped on the centre (or its "Ask about this") becomes the subject of the
  // owner's next message: a reference appended to the Super Agent's draft once, focused.
  // Nothing is written to the record; nothing happens while the Super Agent is dormant.
  // ── The owner ends a child from its card (owner 2026-10-21) ─────────────────────────
  // His own click, so the tab closes here the way his close does (an adopted or running chat is
  // his to end) and the server records it ended like `super end`: card gone, no relaunch brings
  // the tab back, the transcript stays. "End when done" waits for the turn to end first.
  const [endPending, setEndPending] = useState<ReadonlySet<string>>(new Set());
  // Children whose end the server did not record: still running, and the card says so.
  const [endFailed, setEndFailed] = useState<ReadonlySet<string>>(new Set());
  const without = (set: ReadonlySet<string>, child: string): ReadonlySet<string> => {
    if (!set.has(child)) return set;
    const next = new Set(set);
    next.delete(child);
    return next;
  };
  // Recorded FIRST, closed after: the record takes the child out of the event index, so its
  // exit raises no `gone` turn, and a record that fails leaves the chat running, never a dead
  // process the record still calls a child.
  const endingRef = useRef<Set<string>>(new Set());
  /** The super a child belongs to (main when no record names it). */
  const superIdOfChildHere = useCallback((child: string): SuperId => (
    vaultSupersRef.current.find((r) => hasOwnKey(r.record.children, child))?.superId ?? MAIN_SUPER
  ), []);
  const endChildNow = useCallback((child: string) => {
    setEndPending((prev) => without(prev, child));
    setEndFailed((prev) => without(prev, child));
    if (endingRef.current.has(child)) return;
    endingRef.current.add(child);
    // The child's own super (a member's child ends on its member's record).
    const sid = superIdOfChildHere(child);
    void postSuperEnd(forSuper(scopedApi, sid), child).then((st) => {
      if (!st) throw new Error('no state in the answer');
      setSuperRecordFor(sid, sid === activeSuperIdRef.current ? withPendingEdits(st) : st);
      const meta = sessionListRef.current.find((m) => m.claudeId === child);
      if (meta) closeSessionById(meta.id);
    }).catch((err: unknown) => {
      console.warn('[super] the child was not ended:', err);
      setEndFailed((prev) => new Set(prev).add(child));
    }).finally(() => { endingRef.current.delete(child); });
  }, [closeSessionById, scopedApi, setSuperRecordFor, superIdOfChildHere]);
  // The owner moved an agenda note by hand: the answer is the state after the write.
  /** His "Gerek yok" on an unanswered line: the record's push redraws the agenda. */
  const dropOwedLine = useCallback((id: string) => {
    void postSuperOwedDrop(forSuper(scopedApi, activeSuperIdRef.current), id)
      .catch((err: unknown) => { console.warn('[super] the unanswered line was not dropped:', err); });
  }, [scopedApi]);
  // His hand on the agenda (task ajanda-gunluk): a status, his own line, its removal. Each answer
  // is the state after the write; a refusal throws to the card, which says it where he looks.
  const applySuperAnswer = useCallback((sid: SuperId, st: SuperStateView | null) => {
    if (st) setSuperRecordFor(sid, sid === activeSuperIdRef.current ? withPendingEdits(st) : st);
  }, [setSuperRecordFor]);
  const setAgendaStatus = useCallback(async (id: string, status: PadStatus) => {
    const sid = activeSuperIdRef.current;
    applySuperAnswer(sid, await postSuperPadStatus(scopedApi, id, status, sid));
  }, [scopedApi, applySuperAnswer]);
  // Later (task bekleyen-sonra C4): main's record only; the answer is the filtered view.
  const setAgendaLater = useCallback(async (key: string, until: number | null) => {
    applySuperAnswer(MAIN_SUPER, await postSuperLater(scopedApi, key, until));
  }, [scopedApi, applySuperAnswer]);
  const addAgendaLine = useCallback(async (text: string) => {
    const sid = activeSuperIdRef.current;
    applySuperAnswer(sid, await postSuperPadAdd(scopedApi, text, sid));
  }, [scopedApi, applySuperAnswer]);
  const removeAgendaLine = useCallback(async (id: string) => {
    const sid = activeSuperIdRef.current;
    applySuperAnswer(sid, await postSuperPadRemove(scopedApi, id, sid));
  }, [scopedApi, applySuperAnswer]);
  const loadAgendaDay = useCallback((date: string) => fetchAgendaDay(scopedApi, date, activeSuperIdRef.current), [scopedApi]);
  const loadAgendaDays = useCallback(() => fetchAgendaDays(scopedApi, activeSuperIdRef.current), [scopedApi]);
  const endChildFromCard = useCallback((child: string, whenDone: boolean) => {
    const s = chatByClaudeId(child);
    if (whenDone && s?.hasLiveWork()) {
      setEndFailed((prev) => without(prev, child));
      setEndPending((prev) => new Set(prev).add(child));
      return;
    }
    endChildNow(child);
  }, [chatByClaudeId, endChildNow]);
  // "Move to Others" after "End when done": the owner's latest word keeps it running.
  const keepChildRunning = useCallback((child: string) => {
    setEndPending((prev) => without(prev, child));
    setEndFailed((prev) => without(prev, child));
  }, []);
  useEffect(() => {
    if (!endPending.size) return undefined;
    const tick = setInterval(() => {
      for (const child of endPending) {
        const s = chatByClaudeId(child);
        if (!s || !s.hasLiveWork()) endChildNow(child);
      }
    }, 1_000);
    return () => clearInterval(tick);
  }, [endPending, chatByClaudeId, endChildNow]);

  /** What the Super chat knows of a stage card (its icon, a picture card's picture), by id. A new
   *  function only when the set of cards changes (one closed, one opened), so a sent chip redraws
   *  then, and not on every other state push. */
  const stageCardsKey = useMemo(() => [
    ...(superState?.containers ?? []).map((c) => `${c.id}:${c.kind}:${c.kind === 'image' ? c.ref : ''}`),
    ...(superState?.groups ?? []).map((g) => g.id),
  ].join('\n'), [superState?.containers, superState?.groups]);
  const stageCardOf = useCallback((id: string): StageCardInfo | null => {
    const st = superStateRef.current;
    const c = st?.containers.find((x) => x.id === id);
    // `(`, `)` and `'` escaped too: the URL is painted in `url("…")` and a kept draft only takes it
    // without them (a "photo (2).png" keeps its picture).
    const img = c?.kind === 'image' && c.ref ? agentFileUrl(vault, c.ref, { raw: true, thumb: THUMB_LARGE }).replace(/[()']/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`) : '';
    if (c) return { kind: c.kind, ...(img ? { img } : {}) };
    return st?.groups.some((g) => g.id === id) ? { kind: 'group' } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key IS the cards it reads
  }, [vault, stageCardsKey]);

  /**
   * A card dropped on the centre (O11; owner 2026-10-31: a chip, not its raw words): a chip at the
   * caret in the Super Agent's composer, its icon or its picture and its title, the way a picked
   * element arrives. The send writes `@card:<id> “<title>”` where it stands, as the drop always did.
   */
  /** The chip itself: false when the Super chat cannot take one (closed, gone, or not yet a
   *  conversation), so the caller picks its own fallback. */
  const chipCard = useCallback((id: string, title: string): boolean => {
    const cs = superChatRef.current;
    if (!cs || cs.status === 'closed') return false;
    const convId = cs.scratchId || cs.claudeId;
    if (!convId) return false;
    const info = stageCardOf(id);
    addAttachments(convId, [{
      id: nextAttachmentId(), kind: 'card', name: cleanCardTitle(title) || id, text: cardMentionText(id, title),
      ...(info ? { cardKind: info.kind } : {}), ...(info?.img ? { url: info.img } : {}),
      inline: true, pending: true,
    }]);
    requestAnimationFrame(() => cs.focus());
    return true;
  }, [stageCardOf]);
  const askAboutCard = useCallback((id: string, title: string) => {
    if (chipCard(id, title)) return;
    const cs = superChatRef.current;
    if (cs && cs.status !== 'closed') cs.sendText(cardReference(id, title, cs.getModel().draft));
  }, [chipCard]);
  /**
   * "+ New routine" on a member's own stage (owner 2026-11-05): no form there. The Routines card
   * lands in that member's Super composer as a "New routine" chip, the caret after it, and the
   * owner says what he wants; its briefing (MEMBER_NEW_ROUTINE_LINE) has it set the routine up.
   * False (the card opens today's form) unless this member's own Super is the chat on screen.
   */
  const newRoutineChip = useCallback((slug: string, title: string): boolean => {
    const cs = superChatRef.current;
    const chat = cs ? { agent: chatAgentFor(cs.claudeId), open: cs.status !== 'closed' } : null;
    const card = newRoutineCardId(activeSuperIdRef.current, slug, chat, superStateRef.current);
    return !!card && chipCard(card, title);
  }, [chipCard]);

  /** A card chip in a Super message was clicked: bring the stage up and that card into view. */
  const [cardFocus, setCardFocus] = useState<string | null>(null);
  const stageCards = useMemo<StageCards>(() => ({
    cardOf: stageCardOf,
    open: (id: string) => {
      if (!stageCardOf(id)) return;
      setSuperView('super');
      setExpanded(true);
      setCardFocus(id);
    },
  }), [stageCardOf]);

  /**
   * Inspect picked an element in a web card's page (owner 2026-10-22: "the selected component
   * should reach the composer, so I can comment on that spot"): a chip at the caret in the Super
   * Agent's composer carrying the element's block; its picture is uploaded like a pasted image
   * and joins the block once it lands. Several picks, several chips.
   */
  const pickElementFromCard = useCallback((id: string, pick: WebPick, page: string) => {
    const cs = superChatRef.current;
    if (!cs || cs.status === 'closed') return;
    const convId = cs.scratchId || cs.claudeId;
    if (!convId) return;
    const card = superStateRef.current?.containers.find((c) => c.id === id);
    stageElementChip(vault, convId, pick, { id, title: card?.title || card?.ref || id }, page);
  }, [vault]);

  /** Inspect picked an element in the Super panel's Browser tab: the same chip, in the Super's composer. */
  const pickElementFromBrowser = useCallback((pick: WebPick) => {
    const cs = superChatRef.current;
    if (!cs || cs.status === 'closed') return;
    const convId = cs.scratchId || cs.claudeId;
    if (!convId) return;
    stageElementChip(vault, convId, pick, 'browser', pick.href);
    requestAnimationFrame(() => cs.focus());
  }, [vault]);

  /** Comment on words selected on a card (owner 2026-10-31): a chip at the caret, like ↩'s. */
  const commentOnCard = useCallback((id: string, text: string) => {
    const cs = superChatRef.current;
    if (!cs || cs.status === 'closed') return;
    const convId = cs.scratchId || cs.claudeId;
    const block = cardSelectionBlock(id, text);
    if (!convId || !block) return;
    insertRef(convId, { id: nextAttachmentId(), kind: 'about', name: `${t('super.ref.card')} ${selectionQuote(text)}`, text: block });
    requestAnimationFrame(() => cs.focus());
  }, [t]);

  /**
   * "Write about this" on an agenda line (owner 2026-10-23): the line drops into the Super
   * Agent's composer as a chip AT THE CARET (owner 2026-10-24: a second press ADDS one; the same
   * line again flashes the chip it has; past the hidden ceiling nothing is added, silently), the draft untouched.
   * Its part of the message opens with the line's block (`agendaAboutBlock`).
   */
  /** Stage `row` as an About chip in `cs`'s composer, and focus it. */
  const aboutWords = useCallback(() => ({ about: t('super.agenda.about'), question: t('super.agenda.aboutQuestion'), superQuestion: t('super.agenda.aboutSuperQuestion'), aQuestion: t('super.agenda.aboutAQuestion'), unanswered: t('super.agenda.aboutUnanswered') }), [t]);
  const writeAboutInto = useCallback((cs: ChatSession | null | undefined, row: AgendaRow) => {
    if (!cs || cs.status === 'closed') return;
    const convId = cs.scratchId || cs.claudeId;
    const text = agendaAboutBlock(row);
    if (!convId || !text) return;
    insertRef(convId, { id: nextAttachmentId(), kind: 'about', name: agendaRefName(row, aboutWords()), text });
    requestAnimationFrame(() => cs.focus());
  }, [aboutWords]);
  const writeAboutRow = useCallback((row: AgendaRow) => writeAboutInto(superChatRef.current, row), [writeAboutInto]);
  /**
   * An agenda row's press (ajanda-filtre D1): the Super chat shows only that row's thread; nothing
   * goes into the composer (the strip says it, owner 2026-11-17), and what he sends while filtered
   * opens with the row's About block. True: the filter is on; false: the same row cleared it, or
   * there is no chat to filter.
   */
  const threadInto = useCallback((cs: ChatSession | null | undefined, p: ThreadPress): boolean => {
    if (!cs || !cs.claudeId) return false;
    const about = agendaAboutBlock(p.row);
    return pressThread(cs.claudeId, { rowKey: p.rowKey, key: p.key, ...(p.focusItem ? { focusItem: p.focusItem } : {}), ...(about ? { about } : {}) }) === 'on';
  }, []);
  const threadRow = useCallback((p: ThreadPress) => threadInto(superChatRef.current, p), [threadInto]);

  // ── The hand-over and the take-back, with their flights (D17, D18) ─────────────────
  const flightLayerRef = useRef<HTMLDivElement | null>(null);
  const flightRunRef = useRef<{ run: FlightRun; dir: 'in' | 'out'; focusSid?: string } | null>(null);
  const reverseQueuedRef = useRef(false);
  const flightReqRef = useRef<{ dir: 'in' | 'out'; first: Map<string, { role: FlightRole; rect: Rect }>; focusSid?: string } | null>(null);
  const [flightNonce, bumpFlight] = useReducer((x: number) => x + 1, 0);
  const rectOf = (el: Element | null | undefined): Rect | null => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  };
  // Never inside a stage kept warm behind the one on screen (super/warmStages.ts).
  const q$ = (sel: string): HTMLElement | null => {
    for (const el of hostRef.current?.querySelectorAll<HTMLElement>(sel) ?? []) if (!el.closest('.super-surface[data-warm]')) return el;
    return null;
  };
  const esc = (v: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, ''));
  /** Where a child's card is on the stage: its card, or the Others stack it is drawn in. */
  const containerElOf = (claudeId: string): HTMLElement | null => {
    const c = superStateRef.current?.containers.find((x) => x.kind === 'chat' && x.ref === claudeId);
    if (!c) return null;
    return q$(`.super-card-frame[data-container-id="${esc(c.id)}"]`) ?? q$('[data-testid="super-others"]');
  };
  /** Where a child sits among the panes: the active pane's slot when it is that pane's visible
   *  tab, else its tab chip. */
  const paneRectOf = (sid: string): { role: FlightRole; rect: Rect | null } => {
    const ap = panes.find((p) => p.id === activePaneId) ?? panes[0];
    if (ap && ap.active === sid) return { role: 'pane', rect: rectOf(q$(`.agent-pane-slot[data-pane="${esc(ap.id)}"]`)) };
    return { role: 'chip', rect: rectOf(q$(`.agent-tab[data-sid="${esc(sid)}"]`)) };
  };
  const sidOfClaude = (claudeId: string) => sessionListRef.current.find((m) => m.claudeId === claudeId)?.id ?? '';

  const handOver = useCallback(async (opts?: unknown): Promise<string | null> => {
    // Telegram's "Super'i aç" (N5): the same hand-over, adopting none of the open chats.
    const adoptNone = !!opts && typeof opts === 'object' && (opts as { adoptNone?: unknown }).adoptNone === true;
    // A quiet hand-over queues no turn: the onboarding landing (`super-landing`, C8a) and a sidebar
    // header press that lands on the Super Agent (wb-sol-panel C6).
    const quiet = !!opts && typeof opts === 'object' && (opts as { quiet?: unknown }).quiet === true;
    let landed: string | null = null;
    const live = flightRunRef.current;
    if (live?.run.active) { live.run.reverse(); return null; }
    // Pressed again while the hand-over request is still out: the flight reverses the moment it
    // starts (a slow server must not swallow the owner's "no, back").
    if (superBusyRef.current) { reverseQueuedRef.current = !reverseQueuedRef.current; return null; }
    // The Super Agent's own session is exempt from the tab cap, so the cap is checked here,
    // before anything is handed over (D8).
    const superSession = superStateRef.current?.session;
    if (!(superSession && sessionListRef.current.some((m) => m.claudeId === superSession)) && !admitTab()) return null;
    reverseQueuedRef.current = false;
    superBusyRef.current = true;
    setSuperBusy(true);
    try {
      const before = superStateRef.current;
      // Every open chat of the project (minimized ones included), never the Super Agent.
      const tabs: HandoverTab[] = sessionListRef.current.map((m) => {
        const s = sessions.current.get(m.id);
        return {
          id: m.id,
          claudeId: s?.claudeId ?? m.claudeId,
          title: m.title,
          kind: transportKind(m) === 'chat' ? 'chat' : m.kind,
          mode: s?.kind === 'chat' ? (s as ChatSession).mode : m.mode,
          dormant: m.dormant || !s || s.status === 'closed',
        };
      });
      // New shell: every session has one home and there is no take-back, so opening the Super
      // Agent takes none of the owner's chats out of their windows.
      const body = adoptionBody(windowed || adoptNone ? [] : tabs, before?.session, quiet);
      // FIRST rects, in ONE batch, before anything changes.
      const first = new Map<string, { role: FlightRole; rect: Rect }>();
      for (const cid of body.adopt) {
        const at = paneRectOf(sidOfClaude(cid));
        if (isVisibleRect(at.rect)) first.set(`child:${cid}`, { role: at.role, rect: at.rect });
      }
      const strip = rectOf(q$('.agent-overlay-tabs'));
      if (isVisibleRect(strip)) first.set('strip', { role: 'strip', rect: strip });
      const btn = rectOf(q$('[data-testid="super-handover-btn"]'));
      if (isVisibleRect(btn)) first.set('centre', { role: 'centre', rect: btn });
      setSuperWidth(hostRef.current?.clientWidth ?? 0);

      // A late `disable` from an earlier take-back must not land on top of this hand-over.
      const gen = superGenRef.current.begin();
      const { session, state, skipped } = await enableSuper(scopedApi, body);
      landed = session;
      setSuperSkipped(remoteHeldTitles(skipped));
      // Minted by THIS hand-over (the record knew none, or another): start it under that id.
      if (before && before.session !== session) superFreshRef.current = session;
      // The server named this session: a kept copy's hold ends here.
      releaseMainHold();
      ensureSuperSession(session);
      const st = state ?? (before ? { ...before, session, enabled: true } : null);
      const landing = new Set<string>(['centre']);
      for (const c of st?.containers ?? []) landing.add(c.id);
      flightReqRef.current = { dir: 'in', first };
      const host = hostRef.current;
      if (host?.classList.contains('expanded') && !host.hasAttribute('data-mobile') && !zoomIn()) coverPage(true);
      // ONE commit (FE4): the sidebar folds to its rail in the same batch as the switch, so the
      // stage measures itself at the folded width; its stage-ready callback starts the flights.
      flushSync(() => {
        holdSidebarCollapsed(instanceId, true);
        if (st && superGenRef.current.isCurrent(gen)) setMainSuperState(withPendingEdits(st));
        setSuperPending(landing);
        setSuperView('super');
        setSuperMotion('running');
      });
      // The stage reports ready inside that commit; if it never could (no size), nothing flies
      // and nothing is left waiting at opacity 0.
      requestAnimationFrame(() => {
        if (flightReqRef.current?.dir !== 'in') return;
        flightReqRef.current = null;
        setSuperPending(new Set());
        setSuperMotion('idle');
        // A "back" pressed while the request was out, with nothing flying to reverse: go back.
        if (reverseQueuedRef.current) { reverseQueuedRef.current = false; settleReversedRef.current('in'); }
      });
    } catch (err) {
      console.warn('[super] hand-over failed:', err);
      void confirmAction({
        title: t('super.error.handOver'),
        body: err instanceof Error ? err.message : String(err),
        confirmLabel: 'OK',
        cancelLabel: t('super.error.close'),
      });
    } finally {
      superBusyRef.current = false;
      setSuperBusy(false);
    }
    return landed;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopedApi, ensureSuperSession, panes, activePaneId, transportKind, t, instanceId]);
  handOverRef.current = handOver;

  // Telegram's "Super'i aç" reaches this window as `hub_command super_handover` (N5, P4): the
  // same hand-over, adopting nothing; a full tab bar or a flight in progress says why.
  useEffect(() => {
    if (!vault) return undefined;
    return setHubHandover(vault, async () => {
      if (flightRunRef.current?.run.active || superBusyRef.current) return { ok: false, error: 'reversing', reason: 'reversing' };
      const cur = superStateRef.current;
      if (cur?.enabled && cur.session) return { ok: true, sessionId: cur.session };
      const superSession = cur?.session;
      const open = sessionListRef.current.filter((m) => !isSuperSession(m, superSession)).length;
      if (!(superSession && sessionListRef.current.some((m) => m.claudeId === superSession)) && open >= TAB_CAP) return { ok: false, error: 'tab_cap', reason: 'tab_cap' };
      const session = await handOver({ adoptNone: true });
      // A reverse queued while the request was out takes it back: not "opened".
      const now = superStateRef.current;
      return session && now?.enabled !== false ? { ok: true, sessionId: session } : { ok: false, error: 'super_off', reason: 'super_off' };
    });
  }, [handOver, vault]);
  // Telegram pictures of THIS project's stage insight cards (`hub_command render_card`, plan T4).
  useEffect(() => {
    if (!vault) return undefined;
    return setHubCardRenderer(vault, async (args) => renderCardFromDom(args, hostRef.current));
  }, [vault]);

  const takeBack = useCallback(async (focusSid?: string) => {
    const live = flightRunRef.current;
    if (live?.run.active) { live.run.reverse(); return; }
    if (superViewRef.current !== 'super') return;
    // A member's stage is no hand-over: leaving it shows the panes and main again, nothing is
    // disabled (main's take-back must never run from a member's stage).
    if (activeSuperIdRef.current !== MAIN_SUPER) {
      flushSync(() => { setSuperView('panes'); setActiveSuperId(MAIN_SUPER); });
      return;
    }
    // FIRST rects (the containers and the centre), in one batch, before the switch.
    const first = new Map<string, { role: FlightRole; rect: Rect }>();
    for (const c of superStateRef.current?.containers ?? []) {
      if (c.kind !== 'chat' || !hasOwnKey(superStateRef.current?.children, c.ref)) continue;
      const rect = rectOf(containerElOf(c.ref));
      if (isVisibleRect(rect)) first.set(`child:${c.ref}`, { role: 'chip', rect });
    }
    const centre = rectOf(q$('.super-centre'));
    if (isVisibleRect(centre)) first.set('centre', { role: 'centre', rect: centre });
    flightReqRef.current = { dir: 'out', first, focusSid };
    // The rail hold goes in the same batch: the chips' last rects are measured after it.
    flushSync(() => {
      holdSidebarCollapsed(instanceId, false);
      setSuperPending(new Set());
      setSuperView('panes');
      setSuperMotion('running');
      bumpFlight();
    });
    // The owner may reverse this take-back mid-flight (`settleReversed` re-enables): the disable
    // answer that lands after that belongs to an action already undone, and is dropped.
    const gen = superGenRef.current.begin();
    try {
      const st = await disableSuper(scopedApi);
      if (!superGenRef.current.isCurrent(gen)) return;
      setMainSuperState((prev) => st ?? (prev ? { ...prev, enabled: false } : prev));
    } catch (err) {
      console.warn('[super] take-back was not recorded:', err);
      if (!superGenRef.current.isCurrent(gen)) return;
      setMainSuperState((prev) => (prev ? { ...prev, enabled: false } : prev));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopedApi, instanceId]);

  /** A flight was reversed to its start: the screen goes back to where it came from, and the
   *  server is told (the opposite route). */
  const settleReversedRef = useRef<(dir: 'in' | 'out') => void>(() => {});
  const settleReversed = useCallback((dir: 'in' | 'out') => {
    // A new action: whatever the reversed one still has in flight is stale from here on.
    const gen = superGenRef.current.begin();
    const current = () => superGenRef.current.isCurrent(gen);
    if (dir === 'in') {
      flushSync(() => { holdSidebarCollapsed(instanceId, false); setSuperView('panes'); });
      void disableSuper(scopedApi).then(
        (st) => { if (current()) setMainSuperState((prev) => st ?? (prev ? { ...prev, enabled: false } : prev)); },
        () => { if (current()) setMainSuperState((prev) => (prev ? { ...prev, enabled: false } : prev)); },
      );
    } else {
      flushSync(() => { holdSidebarCollapsed(instanceId, true); setSuperView('super'); });
      const tabs: HandoverTab[] = sessionListRef.current.map((m) => ({
        id: m.id, claudeId: m.claudeId, title: m.title, kind: transportKind(m) === 'chat' ? 'chat' : m.kind, mode: m.mode, dormant: m.dormant,
      }));
      void enableSuper(scopedApi, adoptionBody(tabs, superStateRef.current?.session)).then(
        ({ state, skipped }) => { if (state && current()) setMainSuperState(state); setSuperSkipped(remoteHeldTitles(skipped)); },
        (err: unknown) => console.warn('[super] hand-over (after a reversed take-back) failed:', err),
      );
    }
  }, [scopedApi, transportKind, instanceId]);
  settleReversedRef.current = settleReversed;

  // The rail is held folded exactly while this project is handed over (a reload while handed
  // over included); released on take-back and on unmount. The owner's saved preference is
  // never written (F9).
  useLayoutEffect(() => { holdSidebarCollapsed(instanceId, handedOver); }, [instanceId, handedOver]);
  useLayoutEffect(() => () => holdSidebarCollapsed(instanceId, false), [instanceId]);

  // The page behind, covered. The expanded surface is opaque over the whole content area, so
  // while the Super Agent has the screen the page skips style and layout (`data-super-cover`,
  // Shell.css): the rail fold, a whiteboard card restyling the document, a drag never touch it.
  // Measured with a 300-task board behind: a 43-106 ms first frame and a 35-54 ms restyle in
  // mid-flight. Set BEFORE the hand-over's commit (its first layout must not include the page),
  // kept through take-back (the panes still cover it), dropped the moment the surface stops
  // covering it, so the page is laid out once, when it shows again (its scroll comes back).
  const coverPage = useCallback((on: boolean) => {
    const el = hostRef.current?.closest('.project-instance');
    if (!(el instanceof HTMLElement)) return;
    if (on) el.dataset.superCover = 'true';
    else delete el.dataset.superCover;
  }, []);
  // The surface's own zoom-in (AgentTerminal.css) while it runs: the page still shows around it.
  const zoomIn = useCallback(() => hostRef.current?.getAnimations?.()
    .find((a) => ENTRANCES.has((a as CSSAnimation).animationName) && a.playState !== 'finished'), []);
  // Opened while handed over (re-open, or a reload: desktop opens it by itself): cover the page
  // once the zoom lands, never under it. No zoom (reduced motion, already open) = at once.
  useLayoutEffect(() => {
    if (!expanded || !handedOver) return;
    const zoom = zoomIn();
    if (!zoom) { coverPage(true); return; }
    let live = true;
    zoom.finished.then(() => { if (live) coverPage(true); }, () => {});
    return () => { live = false; };
  }, [expanded, handedOver, coverPage, zoomIn]);
  useLayoutEffect(() => { if (!expanded) coverPage(false); }, [expanded, coverPage]);
  useLayoutEffect(() => () => coverPage(false), [coverPage]);

  // The flight itself: the LAST rects are taken in one batch after the DOM switched, before the
  // browser paints the new screen, so no frame shows it without its stand-ins. Hand-over: from
  // the stage's own plan, once it measured itself at the folded width (`onStageReady`, FE4) —
  // never from a width guessed at the press. Take-back: measured from the panes (the effect).
  const startFlight = (stage?: { origin: DOMRect; plan: StagePlan }) => {
    const req = flightReqRef.current;
    if (!req || (req.dir === 'in') !== !!stage) return;
    flightReqRef.current = null;
    const layer = flightLayerRef.current;
    const done = () => { setSuperMotion('idle'); setSuperPending(new Set()); };
    if (!layer) { done(); return; }
    const origin = layer.getBoundingClientRect();
    const inputs: FlightInput[] = [];
    if (stage) {
      const onStage = (r: Rect): Rect => ({ x: stage.origin.left + r.x, y: stage.origin.top + r.y, width: r.width, height: r.height });
      for (const [key, f] of req.first) {
        let last: Rect | null = null;
        if (key === 'strip') last = f.rect;
        else if (key === 'centre') last = onStage(stage.plan.centre);
        else {
          const cid = key.slice('child:'.length);
          const c = superStateRef.current?.containers.find((x) => x.kind === 'chat' && x.ref === cid);
          const cp = c ? stage.plan.cards[c.id] : undefined;
          last = cp ? onStage(cp.where === 'others' ? stage.plan.othersRect : cp.rect) : null;
        }
        if (isVisibleRect(last)) inputs.push({ key, role: f.role, first: relativeTo(f.rect, origin), last: relativeTo(last, origin) });
      }
    } else {
      for (const [key, f] of req.first) {
        let last: Rect | null = null;
        let role: FlightRole = f.role;
        if (key === 'centre') last = rectOf(q$('[data-testid="super-handover-btn"]'));
        else {
          const at = paneRectOf(sidOfClaude(key.slice('child:'.length)));
          last = at.rect;
          role = at.role;
        }
        if (isVisibleRect(last)) inputs.push({ key, role, first: relativeTo(f.rect, origin), last: relativeTo(last, origin) });
      }
      const strip = rectOf(q$('.agent-overlay-tabs'));
      if (isVisibleRect(strip)) inputs.push({ key: 'strip', role: 'strip', first: relativeTo(strip, origin), last: relativeTo(strip, origin) });
    }
    const plan = planFlights(inputs, { direction: req.dir, reduced: prefersReducedMotion(), light: isLightMode() });
    // A crossfade fades the whole screen; nothing waits on a landing.
    if (plan.kind === 'crossfade') setSuperPending(new Set());
    const incoming = req.dir === 'in'
      ? [plan.kind === 'crossfade' ? q$('[data-testid="super-surface"]') : null]
      : [panesRowRef.current, q$('.agent-overlay-tabs')];
    const land = (step: FlightStep): Animation | null => {
      if (req.dir !== 'in') return null;
      const target = step.key === 'centre' ? 'centre' : (() => {
        const cid = step.key.slice('child:'.length);
        return superStateRef.current?.containers.find((c) => c.kind === 'chat' && c.ref === cid)?.id ?? '';
      })();
      setSuperPending((prev) => { if (!prev.has(target)) return prev; const next = new Set(prev); next.delete(target); return next; });
      const el = target === 'centre' ? q$('.super-centre') : target ? q$(`.super-card-frame[data-container-id="${esc(target)}"]`) : null;
      // The content fades in as its stand-in fades out (120 ms each, D18).
      return el && typeof el.animate === 'function'
        ? el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear', fill: 'both' })
        : null;
    };
    const run = runFlights(layer, plan, { onLand: land, fadeIn: incoming });
    flightRunRef.current = { run, dir: req.dir, focusSid: req.focusSid };
    if (reverseQueuedRef.current) { reverseQueuedRef.current = false; run.reverse(); }
    void run.finished.then((outcome) => {
      const mine = flightRunRef.current?.run === run ? flightRunRef.current : null;
      if (outcome === 'reversed') {
        settleReversed(req.dir);
        // The old screen comes back first; the stand-ins go once it is painted under them.
        requestAnimationFrame(() => requestAnimationFrame(() => run.cleanup()));
      } else {
        setSuperPending(new Set());
        // Cleared a frame later, once React has dropped the pending classes.
        requestAnimationFrame(() => run.cleanup());
        if (req.dir === 'in') {
          requestAnimationFrame(() => superChatRef.current?.focus());
        } else {
          const sid = mine?.focusSid;
          if (sid) focusSessionRef.current(sid);
          else { const ap = panesRef.current.find((p) => p.id === activePaneIdRef.current) ?? panesRef.current[0]; if (ap) requestAnimationFrame(() => sessions.current.get(ap.active)?.focus()); }
        }
      }
      if (flightRunRef.current?.run === run) flightRunRef.current = null;
      setSuperMotion('idle');
    });
  };
  const startFlightRef = useRef(startFlight);
  startFlightRef.current = startFlight;
  useLayoutEffect(() => { startFlightRef.current(); }, [flightNonce]);
  const onStageReady = useCallback((stage: { origin: DOMRect; plan: StagePlan }) => { startFlightRef.current(stage); }, []);
  const superChatRef = useRef<ChatSession | undefined>(undefined);
  superChatRef.current = superChatSession;
  // While a member's task strip is up, the owner's message carries `[About task <slug>]` (plan-r10
  // 1c), read at the send. Only on that member's own chat; main's chat never gets one.
  useEffect(() => {
    const cs = superChatSession;
    if (!cs || !memberOf(activeSuperId) || chatAgentFor(cs.claudeId) !== memberOf(activeSuperId)) return undefined;
    if (!memberTask) { cs.setAboutHeader?.(null); return undefined; }
    cs.setAboutHeader?.((text) => withAboutTask(text, memberTaskRef.current));
    return () => cs.setAboutHeader?.(null);
  }, [superChatSession, activeSuperId, memberTask]);
  const superSidRef = useRef<string | null>(null);
  superSidRef.current = superSid;
  const focusSessionRef = useRef<(sid: string) => void>(() => {});
  focusSessionRef.current = (sid) => {
    if (minimizedIds.includes(sid)) restoreMinimized(sid);
    else focusSession(sid);
  };

  /** The header button: one press, one direction — or, mid-flight, the reverse. */
  const onHandoverButton = useCallback(() => {
    if (superViewRef.current === 'super') void takeBack();
    else void handOver();
  }, [handOver, takeBack]);

  /** The stage's Turn off: the take-back, asked first because it says what happens to whatever
   *  still runs. `confirmAction`: a browser `confirm()` is a silent no-op in the desktop app. */
  const turnOffSuper = useCallback(async () => {
    if (flightRunRef.current?.run.active) return;
    const running = busyChildren(superStateRef.current?.children ?? {}, childLiveKind).length;
    const own = superStateRef.current?.session ? chatByClaudeId(superStateRef.current.session) : undefined;
    const ok = await confirmAction({
      title: t('super.off.confirmTitle'),
      body: `${running > 0 ? t(running === 1 ? 'super.off.runningOne' : 'super.off.runningMany').replace('{n}', String(running)) : t('super.off.runningNone')} ${own?.busy ? `${t('super.off.ownTurn')} ` : ''}${t('super.off.confirmBody')}`,
      confirmLabel: t('super.off.button'),
      cancelLabel: t('super.off.cancel'),
    });
    if (ok) await takeBack();
  }, [takeBack, childLiveKind, chatByClaudeId, t]);

  /** A terminal in the Terminals row: take the screen back and focus that terminal. */
  const openTerminalFromSuper = useCallback((sid: string) => {
    if (windowed) { setSuperView('panes'); focusSessionRef.current(sid); return; }
    void takeBack(sid);
  }, [takeBack, windowed]);

  // Read each visible pane's agent CURRENT model from its transcript when the layout or
  // roster changes (a mid-session `/model` switch — ours or the user's own — is reflected
  // on the next layout change). Every pane's bar shows its OWN agent's real model. Fresh
  // sessions have no transcript yet, so a picker falls back to the CLI default until a turn.
  useEffect(() => {
    if (!caps?.desktop) return;
    let cancelled = false;
    const readModel = (sid: string, claudeId: string) => {
      void api.get<{ model: string | null }>(`/agent/session-model?claudeId=${encodeURIComponent(claudeId)}`)
        .then((r) => {
          if (cancelled || !r?.model) return;
          const reported = r.model;
          setSessionModel((prev) => {
            // A chat's own pick is the truth for an older version: the transcript's last turn may
            // predate it, and an old turn must not pin a chat that follows its family.
            const live = sessions.current.get(sid);
            const saved = prev[sid] || (live?.kind === 'chat' ? (live as ChatSession).model : '');
            if (live?.kind === 'chat' && (reported.startsWith('claude-') || saved.startsWith('claude-'))) return prev;
            return { ...prev, [sid]: reported };
          });
        })
        .catch(() => { /* best-effort: keep the fallback */ });
    };
    const activeSids = Array.from(new Set(shownPanes.map((p) => p.active)));
    activeSids.forEach((sid) => {
      const meta = sessionList.find((m) => m.id === sid);
      if (!meta || meta.dormant || !meta.claudeId) return;
      readModel(meta.id, meta.claudeId);
    });
    return () => { cancelled = true; };
  }, [panes, sessionList, caps]);

  // Native multi-select picker (files OR folders — the Tauri dialog can't mix the two in
  // one dialog) → drop the chosen absolute paths (quoted) into a pane's terminal.
  const handlePickPathsFor = useCallback(async (sid: string, kind: 'files' | 'folders') => {
    const paths = kind === 'folders' ? await pickFolders() : await pickFiles();
    if (!paths.length) return;
    injectToSession(sid, `${paths.map(quotePath).join(' ')} `);
  }, [injectToSession]);

  // Drag a tab ONTO another tab → move it into that tab's pane, inserted before it.
  const moveTab = useCallback((sid: string, targetPaneId: string, beforeSid: string) => {
    if (sid === beforeSid) return;
    setPanes((prev) => {
      const next = prev.map((p) => removeFromPane(p, sid)).map((p) => {
        if (p.id !== targetPaneId) return p;
        const tabs = p.tabs.slice();
        const idx = beforeSid ? tabs.indexOf(beforeSid) : tabs.length;
        tabs.splice(idx < 0 ? tabs.length : idx, 0, sid);
        return { ...p, tabs, active: sid };
      });
      return next.filter((p) => p.tabs.length > 0);
    });
    setActivePaneId(targetPaneId);
    focusTermSoon(sid);
  }, [focusTermSoon]);

  // Drag a tab onto a pane's tab-group padding → combine it into that pane (append).
  const combineIntoPane = useCallback((sid: string, targetPaneId: string) => {
    setPanes((prev) => {
      if (prev.find((p) => p.id === targetPaneId)?.tabs.includes(sid)) {
        return prev.map((p) => (p.id === targetPaneId ? { ...p, active: sid } : p));
      }
      const next = prev.map((p) => removeFromPane(p, sid))
        .map((p) => (p.id === targetPaneId ? { ...p, tabs: [...p.tabs, sid], active: sid } : p));
      return next.filter((p) => p.tabs.length > 0);
    });
    setActivePaneId(targetPaneId);
    focusTermSoon(sid);
  }, [focusTermSoon]);

  // Drop a tab onto a pane's CENTRE (combine) or LEFT/RIGHT edge (split into a new pane).
  const dropToZone = useCallback((targetPaneId: string, zone: 'left' | 'center' | 'right', sid: string) => {
    if (zone === 'center') { combineIntoPane(sid, targetPaneId); return; }
    // Decide whether a split actually happens BEFORE calling setPanes, from the closure
    // `panes` — NOT from inside the updater. A functional updater runs later (during
    // render), so a flag mutated there is still false when read synchronously here, and
    // `setActivePaneId` would never fire. Splitting a pane's LONE tab onto its own edge is
    // a no-op, so only then do we skip.
    const target = panes.find((p) => p.id === targetPaneId);
    if (!target) return;
    if (target.tabs.length === 1 && target.tabs[0] === sid) { focusTermSoon(sid); return; }
    const pid = nextPaneId();
    setPanes((prev) => {
      if (!prev.some((p) => p.id === targetPaneId)) return prev;
      const next = prev.map((p) => removeFromPane(p, sid)).filter((p) => p.tabs.length > 0);
      const tidx = next.findIndex((p) => p.id === targetPaneId);
      const at = zone === 'left' ? tidx : tidx + 1;
      next.splice(at < 0 ? next.length : at, 0, { id: pid, tabs: [sid], active: sid });
      return next;
    });
    setActivePaneId(pid);
    focusTermSoon(sid);
  }, [panes, combineIntoPane, focusTermSoon]);

  // ── Drag-to-split, executed on the tab's pointer RELEASE (tabDrag.ts) ─────────────
  // The gesture hit-tests the measured rects and hands over the last target; the executors
  // above do the layout. Read through a ref so the strip's handler keeps one identity while
  // `dropToZone` (which closes over `panes`) is rebuilt.
  const executeTabDrop = (sid: string, t: TabDropTarget) => {
    // The layout moved under the drag (a pane closed): the measured target is stale.
    if (!panes.some((p) => p.id === t.paneId) || !panes.some((p) => p.tabs.includes(sid))) return;
    if (t.kind === 'zone') dropToZone(t.paneId, t.zone, sid);
    else if (t.kind === 'group') combineIntoPane(sid, t.paneId);
    else moveTab(sid, t.paneId, t.beforeSid);
  };
  const executeTabDropRef = useRef(executeTabDrop);
  useEffect(() => { executeTabDropRef.current = executeTabDrop; });
  const handleTabDrop = useCallback((sid: string, t: TabDropTarget) => executeTabDropRef.current(sid, t), []);

  // ── Stable dispatchers for the memoized children (PaneFragment, ChatPaneHost) ──────
  //
  // `bumpStatus` re-renders this whole component on ANY session's busy/asking/status/
  // attention edge — which is to say constantly, for every session in the roster at once.
  // That is what made a token arriving in one chat re-render its split neighbour's whole
  // transcript (owner report 07-25, partially addressed then by keying ChatPane's scroll
  // writes to its own model; this closes the render itself).
  //
  // `React.memo` on those children only helps if the callbacks they receive KEEP THEIR
  // IDENTITY across such a render, and per-pane inline arrows never can. So each child gets
  // ONE object whose identity never changes, whose methods take their target as an argument,
  // and which reads this render's real closures through a ref the effect below keeps fresh.
  // Actions are only ever invoked from event handlers — which run long after the effect that
  // published them — so the ref can never be read stale.
  const paneActionsImpl: PaneActions = {
    // Called from a mousedown-capture, so it ARMS the switch — see `armPane` above.
    activate: (paneId) => armPane(paneId),
    resume: (sid) => resumeSession(sid),
    close: (sid) => endOne(sid),
  };
  const paneActionsRef = useRef(paneActionsImpl);
  useEffect(() => { paneActionsRef.current = paneActionsImpl; });
  const paneActions = useMemo<PaneActions>(() => ({
    activate: (paneId) => paneActionsRef.current.activate(paneId),
    resume: (sid) => paneActionsRef.current.resume(sid),
    close: (sid) => paneActionsRef.current.close(sid),
  }), []);

  const chatActionsImpl: ChatSurfaceActions = {
    changeModel: changeChatModelFor,
    changeEffort: changeChatEffortFor,
    continueInTerminal: resumeChatInTerminal,
    resumeChat: resumeChatSession,
    changePermissionMode: changeChatPermissionMode,
    changeMode: changeChatMode,
    pickTool: pickChatTool,
    changeAccount: changeChatAccountFor,
    handoffToDevelop,
    openAppPage: onOpenAppPage,
    signIn: signInChatAccount,
  };
  const chatActionsRef = useRef(chatActionsImpl);
  useEffect(() => { chatActionsRef.current = chatActionsImpl; });
  const chatActions = useMemo<ChatSurfaceActions>(() => ({
    changeModel: (sid, id) => chatActionsRef.current.changeModel(sid, id),
    changeEffort: (sid, level) => chatActionsRef.current.changeEffort(sid, level),
    continueInTerminal: (cs) => chatActionsRef.current.continueInTerminal(cs),
    resumeChat: (cs) => chatActionsRef.current.resumeChat(cs),
    changePermissionMode: (sid, mode) => chatActionsRef.current.changePermissionMode(sid, mode),
    changeMode: (sid, mode) => chatActionsRef.current.changeMode(sid, mode),
    pickTool: (sid, tool, model) => chatActionsRef.current.pickTool?.(sid, tool, model),
    changeAccount: (sid, accountId) => chatActionsRef.current.changeAccount(sid, accountId),
    handoffToDevelop: (cs, taskSlug) => chatActionsRef.current.handoffToDevelop(cs, taskSlug),
    openAppPage: (page, id) => chatActionsRef.current.openAppPage(page, id),
    signIn: (cs) => chatActionsRef.current.signIn(cs),
  }), []);
  // A parked chat's pickers: nothing runs, so each choice is written onto the parked tab's
  // roster entry and the resume its first message triggers starts on it (`resumePlan` reads
  // `parked` first). Permission mode is the project's, so it goes through the live handler.
  // The waiting Super chat (HeldSuperChat): its picks go to the chat that takes over.
  const heldActions = useMemo<ChatSurfaceActions>(() => ({
    ...chatActions,
    changeModel: (_sid, model) => setHeldPick((p) => ({ ...p, model })),
    changeEffort: (_sid, effort) => setHeldPick((p) => ({ ...p, effort })),
    changeAccount: () => { /* nothing runs yet */ },
    continueInTerminal: () => { /* nothing runs yet */ },
    resumeChat: () => { /* nothing runs yet */ },
    handoffToDevelop: () => { /* nothing runs yet */ },
    pickTool: undefined,
  }), [chatActions]);
  /** The stage's member while its live chat is on its way and its conversation is known. */
  const memberHeldChat = (() => {
    if (!memberOf(activeSuperId) || isMacPhoneSurface() || superChatSession || !activeMemberKnown || !canSpawn) return null;
    const refused = memberRefusal && memberRefusal.slug === memberOf(activeSuperId) && memberRefusal.refusal !== 'unreachable';
    if (refused) return null;
    const have = memberHeldRef.current.get(activeSuperId);
    if (have) return have;
    const made = createTranscriptSession(activeMemberKnown, undefined, { waits: true });
    memberHeldRef.current.set(activeSuperId, made);
    return made;
  })();
  const memberHeldItems = useMemo(() => {
    const kept = memberHeldChat && vault ? readKeptChatTranscript(vault, memberHeldChat.claudeId) : null;
    return kept && !kept.appChat ? kept.items : null;
  }, [memberHeldChat, vault]);
  // The server's answer is a refusal (turned off, waiting for its card, gone): no chat takes his
  // words, so they stay as this conversation's draft.
  useEffect(() => {
    if (!memberRefusal || memberRefusal.refusal === 'unreachable') return;
    keepMemberWords(memberSuperId(memberRefusal.slug));
  }, [memberRefusal, keepMemberWords]);
  /** A member runs on its own model, set on its profile: nothing to pick before it runs. */
  const memberHeldActions = useMemo<ChatSurfaceActions>(() => ({
    ...heldActions, changeModel: () => { /* its profile's */ }, changeEffort: () => { /* its profile's */ },
  }), [heldActions]);
  const heldStart = heldChat ? mainSuperStart(heldChat.claudeId, false) : null;
  const parkedActions = useMemo<ChatSurfaceActions>(() => {
    const setParked = (sid: string, patch: Partial<NonNullable<SessionMeta['parked']>>, extra: Partial<SessionMeta> = {}) =>
      setSessionList((prev) => prev.map((m) => (m.id === sid && m.dormant && m.parked ? { ...m, ...extra, parked: { ...m.parked, ...patch } } : m)));
    return {
      ...chatActions,
      changeModel: (sid, id) => { if (id) setParked(sid, { model: id }); },
      changeEffort: (sid, level) => { if (level) setParked(sid, { effort: level }); },
      changeAccount: (sid, accountId) => setParked(sid, { account: accountId }),
      changeMode: (sid, mode) => setParked(sid, {}, { mode: mode === DEFAULT_CHAT_MODE ? undefined : mode }),
      // A new conversation on another tool needs a live one to start from: wake first.
      pickTool: undefined,
    };
  }, [chatActions]);

  const commitRename = useCallback((id: string, raw: string) => {
    const title = raw.trim();
    setRenamingId('');
    // A name the user typed is theirs: dropping `titleByAgent` is what stops the tab's agent
    // from renaming it again (see armAgentTitle).
    if (title) setSessionList((prev) => prev.map((m) => (m.id === id ? { ...m, title, titleByAgent: undefined } : m)));
  }, []);

  // Settings → Agents' "auto-name tabs" preference, flipped from a tab's own right-click
  // menu — the setting is edited where its effect shows up, not only three panels away.
  //
  // PATCHED, never written as a whole object: `agentSettings` here may still be the
  // pre-hydrate localStorage seed (or plain defaults, before the server file resolves), and
  // spreading it back would rewrite every OTHER preference from that stale snapshot — the
  // exact failure `patchAgentSettings` exists to prevent. The write dispatches
  // AGENT_SETTINGS_EVENT, so the new value arrives back through the listener above and the
  // menu's switch re-renders from state rather than from a local copy.
  const toggleAutoTitle = useCallback((on: boolean) => { patchAgentSettings({ autoTitle: on }); }, []);

  // ── Place each pane's active session container into its slot ─────────────────────
  // The single source of layout truth: append every pane's ACTIVE session container into
  // that pane's slot (matched by `data-pane`), and park every other session in the hidden
  // garage. Raw-DOM moves, never a remount — a session moved between panes just lands in a
  // different slot. Runs on any layout (panes) or visibility (expanded) change.
  // Handed over (plan-r7 D9), pane homing is SUSPENDED: only the Super Agent (the centre slot)
  // and the shown child (the half card, else the first presented chat: plan-r8 F11) are homed,
  // every other session goes to the garage.
  // The stages a switch left behind, kept mounted and hidden (super/warmStages.ts): going back to
  // one shows it again, its chat still laid out in its own centre slot, instead of building it anew.
  const [warm] = useState(() => createWarmStages({
    main: MAIN_SUPER,
    hide: (el) => cloneElement(el as ReactElement<{ warm?: boolean; visible?: boolean; onPageShown?: unknown; focusCard?: unknown }>, {
      warm: true, visible: false, onPageShown: undefined, focusCard: null,
    }),
  }));
  const warmStages = (active: SuperId, el: ReactElement): ReactElement => (
    <div className="super-stages" data-testid="super-stages">{warm.render(active, el)}</div>
  );
  const dropWarmStages = (): null => { warm.clear(); return null; };
  const superShownSid = (() => {
    const cid = pageShown ? pageShown.cid : shownChild(superState);
    return cid ? sessionList.find((m) => m.claudeId === cid && !m.dormant)?.id ?? null : null;
  })();
  useLayoutEffect(() => {
    // A session has a home when it is some pane's active tab — homed in the overlay's
    // `.agent-pane-slot[data-pane]`. Everything else lives in the garage.
    const homed = homedSessions({ handedOver, superSid, shownSid: superShownSid, paneActives: shownPanes.map((p) => p.active) });

    // HOMED and FOREGROUND are different questions, and conflating them regresses the
    // persistence invariant. A collapsed overlay's panes are still homed (their slots merely go
    // `display:none`) — garaging them on collapse would thrash the DOM on every expand. But
    // they are NOT foreground, so a session finishing while collapsed still earns its dock
    // attention badge.
    // The Super dock's window is on screen with the overlay folded: its chat is foreground.
    const foreground = new Set(expanded ? homed : dockOpen && superSid ? [superSid] : []);
    sessions.current.forEach((s) => { s.minimized = !foreground.has(s.id); });

    const slots = new Map<string, HTMLElement>();
    hostRef.current?.querySelectorAll<HTMLElement>('.agent-pane-slot[data-pane]')
      .forEach((el) => { if (el.dataset.pane) slots.set(el.dataset.pane, el); });

    // A stage kept warm (hidden, `warmStages`) keeps its own Super chat in its centre slot: never
    // garaged, so showing that stage again lays nothing out anew.
    const keptWarm = new Set<string>();
    if (handedOver) {
      for (const id of warm.hiddenIds(activeSuperIdRef.current)) {
        const session = vaultSupersRef.current.find((r) => r.superId === id)?.record?.session;
        const meta = session ? sessionListRef.current.find((m) => m.claudeId === session && !m.dormant) : undefined;
        const el = meta ? sessions.current.get(meta.id)?.container : undefined;
        if (meta && meta.id !== superSid && meta.id !== superShownSid && el?.parentElement?.closest('.super-surface[data-warm]')) keptWarm.add(meta.id);
      }
    }
    if (handedOver) {
      // The ACTIVE stage's slot: a warm stage behind it has slots of the same name.
      const stageSel = `.super-surface[data-super-id="${CSS.escape(activeSuperIdRef.current)}"]:not([data-warm])`;
      const place = (sid: string | null, name: 'centre' | 'shown') => {
        const s = sid ? sessions.current.get(sid) : undefined;
        const slot = hostRef.current?.querySelector<HTMLElement>(`${stageSel} [data-super-slot="${name}"]`);
        if (s && slot && s.container.parentElement !== slot) { slot.appendChild(s.container); s.ensureOpen({ focus: isActive }); }
      };
      // The Super dock open: its chat lives in the dock's slot (looked up through the dock's own
      // ref), never placed in the centre meanwhile.
      if (superSlotFor({ dockOpen, expanded }) === 'dock') {
        const s = superSid ? sessions.current.get(superSid) : undefined;
        const slot = dockSlotRef.current;
        if (s && slot && s.container.parentElement !== slot) { slot.appendChild(s.container); s.ensureOpen({ focus: isActive }); }
      } else place(superSid, 'centre');
      place(superShownSid, 'shown');
    } else {
      shownPanes.forEach((pane) => {
        const s = sessions.current.get(pane.active);
        const slot = slots.get(pane.id);
        if (s && slot && s.container.parentElement !== slot) { slot.appendChild(s.container); s.ensureOpen({ focus: isActive }); }
      });
    }
    sessions.current.forEach((s) => {
      if (!homed.has(s.id) && !keptWarm.has(s.id) && garageRef.current && s.container.parentElement !== garageRef.current) {
        garageRef.current.appendChild(s.container);
      }
    });
    // A freshly-shown container only has offsetParent after display, so open/fit next
    // frame. Refits everything ON SCREEN (a split/combine changes every pane's width).
    const raf = requestAnimationFrame(() => {
      foreground.forEach((id) => { const s = sessions.current.get(id); if (s) { s.ensureOpen({ focus: isActive }); s.fitAndResize(); } });
    });
    return () => cancelAnimationFrame(raf);
    // `isActive` is deliberately NOT a dependency: React runs the effect belonging to the
    // render whose deps changed, so the flag read here is always the current one, and
    // re-running the whole placement pass on every chip switch would thrash the DOM for a
    // set of appendChild calls that are all no-ops.
    // `superSlotEpoch` re-runs it when the hand-over screen recreates its slots.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownPanes, expanded, handedOver, superSid, superShownSid, superSlotEpoch, dockOpen, dockSlotEpoch]);

  // The live chat stands where the waiting one stood: he types on, at his caret, with no key lost.
  useLayoutEffect(() => {
    const caret = heldCaretRef.current;
    if (!caret || caret.sid !== superSid) return;
    heldCaretRef.current = null;
    const live = sessions.current.get(caret.sid);
    if (live) putCaret(live.container, caret.at);
  }, [superSid]);

  // Keep activePaneId pointing at a real pane (panes shrink as tabs close/move).
  useEffect(() => {
    if (shownPanes.length === 0) { if (activePaneId) setActivePaneId(''); return; }
    if (!shownPanes.some((p) => p.id === activePaneId)) setActivePaneId(shownPanes[0].id);
  }, [shownPanes, activePaneId]);

  // Defensive reconcile: every roster session must live in exactly one pane. Explicit
  // placement (add/split/move/close) keeps this true; this only self-heals a dangling id
  // (a tab whose session was removed) or an orphan (a session in no pane) so a session can
  // never become invisible. No-ops once consistent, so it never loops.
  useEffect(() => {
    const known = new Set(sessionList.map((m) => m.id));
    const placed = new Set(panes.flatMap((p) => p.tabs));
    const min = new Set(minimizedIds);
    // A minimized session intentionally lives in NO pane (it's a corner chip), so it is
    // not an orphan — exclude it or the reconcile would yank it back into a pane. Neither is
    // the Super Agent: it is never a tab (plan-r7 D9), handed over or parked.
    // Nor a tab parked in another chat window (D8): it has a pane, just not on screen.
    const parked = parkedHomes(chatWindows);
    const orphans = sessionList
      .filter((m) => !placed.has(m.id) && !min.has(m.id) && !parked.has(m.claudeId) && !isSuperSession(m, superStateRef.current?.session))
      .map((m) => m.id);
    const hasDangling = panes.some((p) => p.tabs.some((id) => !known.has(id)));
    if (orphans.length === 0 && !hasDangling) return;
    setPanes((prev) => {
      let next = prev
        .map((p) => ({ ...p, tabs: p.tabs.filter((id) => known.has(id)) }))
        .map((p) => (p.tabs.includes(p.active) ? p : { ...p, active: p.tabs[0] ?? '' }))
        .filter((p) => p.tabs.length > 0);
      if (orphans.length > 0) {
        if (next.length === 0) {
          next = [{ id: nextPaneId(), tabs: orphans, active: orphans[orphans.length - 1] }];
        } else {
          next = next.map((p, i) => (i === next.length - 1
            ? { ...p, tabs: [...p.tabs, ...orphans], active: orphans[orphans.length - 1] }
            : p));
        }
      }
      return next;
    });
  }, [sessionList, panes, minimizedIds, chatWindows]);

  // A minimized chat stays in the window it was minimized in (new shell only). A layout effect:
  // homed before the owner can switch windows.
  useLayoutEffect(() => {
    const keys = windowed
      ? sessionList.filter((m) => minimizedIds.includes(m.id)).map((m) => m.claudeId).filter(Boolean)
      : [];
    const next = syncMinimized(chatWindows, keys);
    if (next === chatWindows) return;
    chatWindowsRef.current = next;
    setChatWindows(next);
  }, [windowed, sessionList, minimizedIds, chatWindows]);

  // A parked window forgets a conversation that no longer has a tab (closed anywhere: a verb, a
  // close-window, the phone). Its sessions are otherwise untouched.
  useEffect(() => {
    const known = new Set(sessionList.map((m) => m.claudeId));
    setChatWindows((prev) => pruneParked(prev, known));
  }, [sessionList]);

  // One chat per window (owner 2026-12-26): whatever stacked a chat behind another, it gets a row of
  // its own before the owner sees the stack. Only once the roster is read: before that the windows
  // are not this surface's to change.
  useLayoutEffect(() => {
    if (!windowed || !rosterKnown) return;
    const ids = new Set(sessionList.map((m) => m.id));
    if (panes.some((p) => p.tabs.some((t) => !ids.has(t)))) return;
    const metaOf = new Map(sessionList.map((m) => [m.claudeId, m] as const));
    // A name the owner gave a window that held one chat is that chat's name now, unless he (or its
    // agent) named the chat itself.
    const homes = parkedHomes(chatWindows);
    const named = chatWindows.list.flatMap((w) => {
      const name = ownerWindowName(w.name);
      const here = name ? sessionList.filter((m) => inChatWindow(m) && !isSuperSession(m, superStateRef.current?.session) && (homes.get(m.claudeId) ?? chatWindows.activeId) === w.id) : [];
      return name && here.length ? [{ id: w.id, name, only: here.length === 1 ? here[0] : null }] : [];
    });
    let state = chatWindows;
    if (named.length) {
      for (const n of named) state = freshenWindow(state, n.id, tRef.current('shell.windows.newName'));
      const titles = new Map(named.flatMap((n) => (n.only && DEFAULT_TAB_TITLE_RE.test(n.only.title) ? [[n.only.id, n.name] as const] : [])));
      if (titles.size) setSessionList((prev) => prev.map((m) => (titles.has(m.id) ? { ...m, title: titles.get(m.id)!, titleByAgent: undefined } : m)));
    }
    const next = oneChatPerPane(state, { panes, activePaneId }, sessionList, (k) => { const m = metaOf.get(k); return !!m && inChatWindow(m); }, tRef.current('shell.windows.newName'), nextPaneId);
    if (!next && state === chatWindows) return;
    windowsKnownRef.current = true;
    chatWindowsRef.current = next?.state ?? state;
    setChatWindows(chatWindowsRef.current);
    if (next) putLive(next);
  }, [windowed, rosterKnown, sessionList, panes, activePaneId, chatWindows, inChatWindow, superOwned]);

  // ── Orphan detector: a live roster entry with no session object ───────────────────
  //
  // The reconcile above answers "is every roster id in exactly one pane?", which is a
  // different question from "does every roster id still have something RUNNING behind it?"
  // — and it is the second one that a failed respawn breaks. The end state is a tab that
  // draws, reads as `starting` (an undefined status maps there), renders an empty pane
  // (no portal is built for it, no container is appended to its slot) and cannot be clicked
  // back to life. Nothing in this surface notices it today, which is why it is instrumented
  // rather than merely reasoned about.
  //
  // A DORMANT entry legitimately has no session (that is what dormant means) and a MINIMIZED
  // one still has its session running in the garage, so only non-dormant entries are suspects.
  //
  // Reported after a GRACE PERIOD, not on sight. Every respawn passes through a moment where
  // the old id is deleted and the new one is not yet in the roster; React batches the two
  // state updates so an effect should never observe that gap, but "should never" is exactly
  // the assumption a false positive would be built on. Waiting a beat and re-checking costs
  // nothing and makes a report mean what it says.
  const orphanTimersRef = useRef<Map<string, number>>(new Map());
  useEffect(() => { installRespawnTraceGlobal(); }, []);
  useEffect(() => {
    const timers = orphanTimersRef.current;
    const suspects = sessionList.filter((m) => !m.dormant && !sessions.current.has(m.id));
    const suspect = new Set(suspects.map((m) => m.id));
    // Healed or closed → drop the pending report, and let this id report again if it ever
    // breaks a second time.
    timers.forEach((t, id) => { if (!suspect.has(id)) { clearTimeout(t); timers.delete(id); } });
    sessionList.forEach((m) => { if (!suspect.has(m.id)) clearOrphan(m.id); });
    suspects.forEach((m) => {
      if (timers.has(m.id)) return;
      timers.set(m.id, window.setTimeout(() => {
        timers.delete(m.id);
        if (sessions.current.has(m.id)) return;  // the respawn landed while we waited
        traceOrphan(m.id, {
          title: m.title,
          claudeId: m.claudeId,
          kind: m.kind,
          inPane: panes.some((p) => p.tabs.includes(m.id)),
          isActiveTab: panes.some((p) => p.active === m.id),
          liveSessionIds: [...sessions.current.keys()],
        });
      }, ORPHAN_GRACE_MS));
    });
  }, [sessionList, panes, minimizedIds]);
  // Timers outlive a re-render but must not outlive the surface.
  useEffect(() => {
    const timers = orphanTimersRef.current;
    return () => { timers.forEach((t) => clearTimeout(t)); timers.clear(); };
  }, []);

  // ── On EXPAND the panes go from display:none (offsetParent null) to visible, so
  //    refit every visible session next frame. ──
  const fitVisible = useCallback(() => {
    // "Visible" now means visible in TWO senses: the overlay is expanded AND this project is
    // the chip on screen. Fitting a hidden instance measures a `display:none` subtree, where
    // `getComputedStyle().height` is the computed `auto` rather than a used pixel value — the
    // FitAddon's NaN guard makes that a no-op today, but "no-op by luck" is not a contract to
    // hand a live PTY (one explicit height on `.agent-pane-term` and it becomes a 2×1 resize).
    // No-op when `isActive` is true, so a single-project window behaves exactly as before.
    if (!isActive) return;
    panes.forEach((p) => { const s = sessions.current.get(p.active); if (s) { s.ensureOpen({ focus: isActive }); s.fitAndResize(); } });
  }, [panes, isActive]);

  useEffect(() => {
    if (!expanded) return;
    const raf = requestAnimationFrame(() => fitVisible());
    return () => cancelAnimationFrame(raf);
  }, [expanded, fitVisible]);

  // ── On ACTIVATION this project's whole subtree goes from hidden (offsetParent null) to
  //    visible, so re-drive open+fit next frame. ──
  // Nothing else fires on "my instance became visible": the placement effect is keyed on
  // [panes, expanded], the effect above on [expanded], and the ResizeObserver below only
  // exists while expanded AND is 150ms-debounced. Without this, a terminal spawned while its
  // project was a background chip never opens (`ensureOpen` bails on a null `offsetParent`)
  // and, because `fitAndResize` no-ops while `!session.opened`, its PTY keeps the server's
  // default grid — the TUI comes back clipped at the wrong width.
  //
  // The rAF is load-bearing: a freshly-shown container only has a non-null `offsetParent`
  // after the browser has laid it out, so measuring in the same commit measures nothing.
  useEffect(() => {
    if (!isActive) return;
    const raf = requestAnimationFrame(() => fitVisible());
    return () => cancelAnimationFrame(raf);
  }, [isActive, fitVisible]);

  // Any container width change → refit every visible pane. A ResizeObserver on the host
  // (not just window `resize`) is required because collapsing/expanding the sidebar is a
  // pure CSS layout change: the surface widens with no window resize event, so a
  // window-only listener would leave the xterm on its stale column count and clip text.
  // Split widths, window resize, and sidebar toggle all funnel through this one observer.
  //
  // Fit only after the size SETTLES, never per event: the sidebar animates width for
  // 240ms (--transition-normal), so the observer fires every frame and a per-frame
  // fit reflows every xterm grid mid-animation — the visible frame-by-frame judder.
  // Each event resets the timer, so a continuous animation (sidebar toggle, window
  // drag) yields exactly one fit after its final frame.
  //
  // Gated on `isActive` as well as `expanded`: a background project's slots keep changing
  // size (the sidebar hoist, a window resize) while nobody is looking at them, and an
  // observer left armed there wakes a debounce timer per frame to fit a hidden grid. The
  // activation effect above re-fits on the way back in, so nothing is lost by not watching.
  useEffect(() => {
    if (!expanded || !isActive) return;
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; fitVisible(); }, 150);
    });
    ro.observe(host);
    // The pane SLOTS must be observed too: a live strip (goal/council panel) mounting
    // above the composer shrinks the slot with NO host resize, and without a refit the
    // xterm keeps its stale row grid — the TUI's bottom rows slide under the strip.
    // Slots are re-queried per effect run; `fitVisible`'s deps include `panes`, so a
    // pane add/remove re-arms the observer over the current slot set.
    host.querySelectorAll<HTMLElement>('.agent-pane-slot[data-pane]').forEach((el) => ro.observe(el));
    return () => { ro.disconnect(); if (timer) clearTimeout(timer); };
  }, [expanded, isActive, fitVisible]);

  // ── Esc collapses the overlay — but ONLY when focus is outside the terminal, so it
  //    never steals Esc from Claude's TUI (which uses Esc to cancel). It also yields to
  //    the ⌘K palette opened on top.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // The new shell's Settings window owns Esc while it is open (it closes itself, then the
      // chat behind is exactly as it was).
      if (document.body.dataset.settingsWindow) return;
      // A tab drag in flight owns Esc: tabDrag.ts cancels it there. Its own listener is added
      // when the drag starts, AFTER this one (registered when the overlay expanded), so its
      // stopPropagation cannot reach us — capture listeners on one node run in registration
      // order. Without this check one Escape cancelled the drag AND folded the whole surface.
      if (tabDrag.get()) return;
      // A recording on a composer owns Esc: the key throws the take away, nothing folds.
      if (takeOwnsEsc()) return;
      if (document.querySelector('.agent-new-menu')) return;  // the "＋ New" menu owns Esc
      // A Super chat filtered to an agenda row (ajanda-filtre D6): its Esc ends the filter, in
      // the bubble listener below, after every in-chat owner had its turn; nothing folds here.
      if (threadEscSid()) return;
      // A tab's right-click menu owns Esc too. Tested by presence rather than by focus: it
      // portals to <body> and never takes focus, so the `activeElement` checks below (which
      // is still the terminal that was focused when the menu opened) would all miss it —
      // and this listener is on `window`, so it runs BEFORE the menu's own document-level
      // one and would otherwise collapse the whole surface out from under it.
      if (document.querySelector('.agent-tab-menu')) return;
      // A file opened OVER the surface owns Esc too — the image viewer, the PDF viewer, a
      // full-screen board. Each swallows the key itself, but this listener is registered on
      // `window` the moment the overlay expands, which is BEFORE any of them mount: capture
      // listeners on one node run in registration order, so ours fired first and collapsed
      // the whole surface out from under the picture the user was closing (measured 09-06 by
      // scripts/verify/chat-file-preview.mjs). Presence, not focus, for the same reason the
      // two menus above use it: these portal to <body>. The quest receipt ("How this was
      // built") is one of them: it portals its own dialog and closes itself on Esc.
      if (document.querySelector('.image-viewer, .pdf-viewer, .fullscreen-overlay, .quest-receipt-scrim')) return;
      // A composer chip's popover (owner 2026-10-24) owns Esc: it portals to <body>, and the
      // composer closes it on this same key.
      if (document.querySelector('.chat-cmp-ref-pop')) return;
      // "Üyeleri yönet" (its scrim) and the Ekip list's popover own Esc as well: they portal to
      // <body> and close themselves on it; the member's stage under them stays (end review M6).
      // So does an agent's Edit dialog (the autonomy label's, a member card's): Esc closes it alone,
      // and a waiting app card's pop-up (AppRequestPopup): Esc closes it and decides nothing.
      if (document.querySelector('.tw-window, .ns-team-list, .aid-scrim, .app-popup-scrim, .super-wd-scrim')) return;
      // An open group (or Others) on the Super Agent's stage owns Esc: it closes the panel and
      // gives focus back to its tile (GroupPanel). Same presence test, same registration order.
      if (document.querySelector('.super-group-panel')) return;
      // A card's size menu owns Esc the same way: it closes the menu (SuperContainer), never the stage.
      if (document.querySelector('.super-size-menu')) return;
      // A Today row's detail open in its column owns Esc: it closes that detail alone (SuperAgenda).
      if ([...document.querySelectorAll('[data-testid="super-agenda-detail"]')].some((el) => !el.closest('[data-warm]'))) return;
      // The stage's add menu owns Esc too: it closes the menu, never the stage or a presentation.
      if (document.querySelector('.super-add-menu')) return;
      // A presentation on that stage owns Esc: it goes back to the floating stage (SuperSurface),
      // never folds the whole Agents view.
      if (document.querySelector('.super-surface[data-presenting]:not([data-warm])')) return;
      // A card held on that stage owns Esc too: the drag's own listener cancels it, but it is
      // added at the press, after this one, so its stopPropagation cannot reach us.
      if (document.querySelector('.super-surface[data-dragging]')) return;
      // A card's corner held for a resize owns Esc the same way (useStageDrag marks the stage).
      if (document.querySelector('[data-resizing]')) return;
      // A phone sheet owns Esc: it closes the sheet (PhoneSheet), not the chat.
      if (document.querySelector('.phone-agenda-layer')) return;
      // The new shell's project picker and More menu own Esc: it closes the menu, not the chat.
      if (document.querySelector('.ns-menu')) return;
      // A web card in Inspect, or asking whether to clear its page, owns Esc: it leaves Inspect
      // (ZoomPane). A pick never focuses the page (its click is swallowed), so Esc lands here.
      if (document.querySelector('.super-zoom[data-inspect], [data-testid="super-zoom-clear-ask"]')) return;
      const ae = document.activeElement as Element | null;
      if (ae?.closest('.agent-pane-slot')) return;   // Claude's TUI owns Esc
      // Any centered command surface on top of us owns Esc — ⌘K palette, ⌘P switcher,
      // ⌘⇧O past-chats picker. Matched on the shared <CommandModal> shell class rather
      // than each variant, so a future one is covered without editing this list.
      if (ae?.closest('.cmd-modal')) return;
      if (ae?.closest('.agent-composer')) return;     // the composer field owns Esc (don't discard a draft)
      // The composer's popover menus portal to <body> (outside .agent-composer), so a
      // focused skill chip / model row must also own Esc — close the menu, not the overlay.
      if (ae?.closest('.agent-composer-menu')) return;
      // The new shell: Chat is a page, not an overlay over one, so Esc never leaves it (D4).
      // Every in-chat use above (menus, Inspect, a drag) still owns Esc first.
      if (readShellModeFrozen() === 'new') return;
      e.preventDefault();
      setExpanded(false);
    };
    // The thread filter's Esc runs LAST (bubble phase): a composer menu, a queued edit, a picker
    // or any other owner stops or claims the key first, and then the filter stays.
    const onThreadKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (takeOwnsEsc() || document.querySelector(ESC_OWNERS)) return;
      const ae = document.activeElement as HTMLElement | null;
      if (ae && ae.matches('input, textarea, select, [contenteditable="true"]') && !ae.classList.contains('chat-cmp-input')) return;
      const sid = threadEscSid();
      if (!sid) return;
      e.preventDefault();
      clearThreadFilter(sid, 'user');
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keydown', onThreadKey);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keydown', onThreadKey);
    };
  }, [expanded, tabDrag]);

  // ── Quick-toggle hotkey (Settings → Agents; default ⌃A) ──────────────────────────
  // Opens the Agents overlay from anywhere in the app, and closes it again. Two flavours:
  //  • a chord (e.g. ⌃A): like the Esc handler it YIELDS when focus is inside a terminal —
  //    ⌃A is also readline's "line start", so while typing in a session that keystroke must
  //    reach the PTY, not the toggle (collapsed → always opens; expanded → closes only when
  //    focus is outside the terminal).
  //  • a double-tap of a bare modifier (⌃⌃/⌥⌥/⌘⌘/⇧⇧): a lone modifier never reaches the PTY
  //    as a real keystroke, so this toggles from ANYWHERE — including inside a focused
  //    terminal — which is exactly what a "double-tap to show/hide the terminal" wants.
  // Disabled surface → no binding at all. Rebind or clear it in Settings.
  useEffect(() => {
    // The new layout has no show/hide shortcut: chats are a full window, not a floating panel,
    // so ⌃A stays with the text field (select all).
    if (windowed || !caps?.desktop || !agentSettings.enabled || !agentSettings.hotkey.trim()) return;
    const dt = doubleTapToken(agentSettings.hotkey);
    const matchDouble = dt ? createDoubleTapMatcher(dt) : null;
    const onKey = (e: KeyboardEvent) => {
      const hit = matchDouble ? matchDouble(e) : matchesAccel(e, agentSettings.hotkey);
      if (!hit) return;
      // The Settings window over the app: its keys stay its own (⌃A selects a field's text).
      if (document.body.dataset.settingsWindow) return;
      const ae = document.activeElement as Element | null;
      // Only a chord defers to the terminal (it may be a real PTY keystroke); a
      // double-tap modifier is safe to toggle even while a terminal owns focus.
      if (!dt && expanded && ae?.closest('.agent-pane-slot')) return;
      // A chord defers to the composer text field too (⌃A there is select-all, not a toggle);
      // a double-tap modifier is still safe to fire from anywhere, including the field.
      if (!dt && ae?.closest('.agent-composer')) return;
      if (ae?.closest('.command-palette')) return; // the palette owns its own keys
      e.preventDefault();
      e.stopPropagation();
      setExpanded((cur) => !cur);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [caps, agentSettings.enabled, agentSettings.hotkey, expanded, windowed]);

  // Turning the surface OFF in Settings must also collapse an open overlay — otherwise
  // a fullscreen agent view would linger with no entry point to dismiss it.
  useEffect(() => {
    if (!agentSettings.enabled && expanded) setExpanded(false);
  }, [agentSettings.enabled, expanded]);

  // A phone opens on Chat, with the window's drawer open over it (WindowChrome): the chats are
  // why it came. Every other page is one tap away on the bottom bar.
  useEffect(() => {
    // A remote computer on the tunnel opens on the Chat too (hands-free sekmeler W2): the chats
    // are why it came, as on the phone.
    if (!isMobile && !remoteDesktop) { autoExpanded.current = false; return; }
    // ONCE per entry into the phone layout, never "whenever collapsed". A standing
    // re-expand would fight every collapse path there is — Esc, the escape hatch, a future
    // one nobody has written yet — and the fight shows up as a surface that flickers
    // open/closed forever rather than as a clean bug. The ref resets when the layout leaves
    // mobile, so a rotation back into it opens chat again.
    if (autoExpanded.current || !agentSettings.enabled) return;
    autoExpanded.current = true;
    setExpanded(true);
  }, [isMobile, remoteDesktop, agentSettings.enabled]);

  // ── The dragged tab vanished mid-drag ───────────────────────────────────────────
  // Its session closed or its pane went away while the pointer was still down: end the
  // drag without acting, so no drop layer outlives the tab it was for (the gesture tears
  // itself down when the store ends — see `armTabDrag`). Any other pane change moved the
  // rects the drag hit-tests against: have it measure again.
  useEffect(() => {
    const s = tabDrag.get();
    if (!s) return;
    const t = s.target;
    if (!panes.some((p) => p.tabs.includes(s.sid)) || (t && !panes.some((p) => p.id === t.paneId))) tabDrag.end();
    else tabDrag.layoutChanged();
  }, [panes, tabDrag]);

  // ── Auto-collapse on navigation ──────────────────────────────────────────────
  // When the user clicks a sidebar item (or jumps via the ⌘K palette) while the agent
  // is fullscreen, collapse it so the page they navigated to is actually visible. The
  // sessions stay alive in the garage — collapsing never tears anything down.
  //
  // This instance's Shell only (it emits on the same bus): navigating in the foreground
  // project must not collapse a backgrounded project's overlay out from under it, so that
  // switching back lands on the agent you left open rather than on its page.
  // Unless Chat was opened after that press (`keepChat`, Shell.tsx `NavigateSignal`): the page
  // lands under it.
  useInstanceEvent<{ keepChat?: boolean } | undefined>('dreamcontext-navigate', (signal) => {
    navigatedRef.current = true;
    if (signal?.keepChat) return;
    setExpanded((cur) => (cur ? false : cur));
  });

  // The sidebar's Chat row. Same gate as the corner FAB (desktop + enabled in Settings): a
  // rail that shows the row only under those conditions can still be a beat ahead of `caps`,
  // and expanding a surface that renders nothing would leave an invisible overlay eating clicks.
  useInstanceEvent(OPEN_AGENT_SURFACE_EVENT, () => {
    if (caps?.desktop && agentSettings.enabled) setExpanded(true);
  });
  // …and tell the rail whether the overlay is up, so Chat reads as the current place (not the
  // page hidden underneath it).
  useEffect(() => { emitInstance<boolean>(bus, AGENT_SURFACE_EXPANDED_EVENT, expanded); }, [bus, expanded]);

  // ── The new shell's chat drawer (W2-A, D5/D6) ────────────────────────────────────
  // Facts up: whether this project's Super Agent is handed over and on screen. The instance's
  // `DrawerFactsBridge` adds the team rows and hands the lot to the window's drawer.
  // Main's row facts, whichever stage shows (a member's stage never lights main's row, end review M2).
  const superOn = !!mainSuperState?.enabled;
  const superSelected = expanded && handedOver;

  // A tab the Super Agent row just started: the hand-over waits until the roster it reads
  // holds it (the ref is set on the render that commits it).
  const registeredWaitersRef = useRef(new Map<string, () => void>());
  /** The Super row's own run (spawn, wait, hand over) is in flight. */
  const superRowBusyRef = useRef(false);
  /** This instance navigated to a page (a link, the rail) since it mounted. */
  const navigatedRef = useRef(false);
  useEffect(() => {
    for (const [id, resolve] of registeredWaitersRef.current) {
      if (sessionList.some((m) => m.id === id)) { registeredWaitersRef.current.delete(id); resolve(); }
    }
  }, [sessionList]);

  // Commands down: the window queued an intent for this project. It is held until this surface
  // knows its tabs and its Super record (a project the click just mounted is still restoring):
  // read early, an empty roster would make the Super row start a chat the project did not need.
  const [drawerIntent, setDrawerIntent] = useState<{ intent: DrawerIntent; since: number } | null>(null);
  /** The drawer click this project is landing on (its kind), until it has run. */
  const [arriving, setArriving] = useState<DrawerIntent['kind'] | null>(null);
  /** Opened by a drawer click: no zoom, until it folds. */
  const [arrived, setArrived] = useState(false);
  /** The Super row's hand-over outlives the intent: the wait ends when it does. */
  const arrivalHeldRef = useRef(false);
  const [drawerWait, setDrawerWait] = useState(0);
  /** A phone click's chat ran its intent and has not shown yet: never the empty Chat page meanwhile. */
  const [landPending, setLandPending] = useState(false);
  /** The last drawer intent ran on kept facts: its chat is drawn, the roster is not awaited. */
  const [keptLanding, setKeptLanding] = useState(false);
  // Only until the roster and settings it skipped are read: a later re-read is marked loading again.
  useEffect(() => { if (keptLanding && rosterKnown && settingsReady) setKeptLanding(false); }, [keptLanding, rosterKnown, settingsReady]);
  useEffect(() => {
    if (!landPending) return undefined;
    const timer = window.setTimeout(() => setLandPending(false), LINKED_SESSION_WAIT_MS + ARRIVAL_SLACK_MS);
    return () => window.clearTimeout(timer);
  }, [landPending]);
  useInstanceEvent<DrawerIntent>(DRAWER_INTENT_EVENT, (intent) => {
    if (intent) setDrawerIntent({ intent, since: Date.now() });
  });
  useEffect(() => {
    if (!drawerIntent) return undefined;
    // The Super row on a handed-over project only shows the stage (`planSuperRow`): it reads
    // no tab, so it never waits for the roster (masaustu-super-anlik).
    const showsStage = drawerIntent.intent.kind === 'super' && superKnownRef.current && !!readSuperRecord(vault, MAIN_SUPER)?.enabled;
    // Anything else may start a chat: it waits for the live capabilities, not the kept copy (a
    // claude CLI removed since would otherwise refuse one start before the answer corrects it).
    // A phone's chat row opens a conversation that exists: the kept capabilities and the local
    // settings seed are enough, never the roster's round trips (runsOnKeptFacts).
    const kept = runsOnKeptFacts(drawerIntent.intent, isMacPhoneSurface(), windowChrome.deviceChats) && caps !== null && superKnownRef.current;
    const ready = kept || (caps !== null && settingsReady && superKnownRef.current && (showsStage || (hydratedRef.current && capsLiveRef.current)));
    const owed = phoneRosterOwed() && mayStartStoppedChat(drawerIntent.intent, windowChrome.deviceChats);
    if (!ready && (owed || Date.now() - drawerIntent.since < LINKED_SESSION_WAIT_MS)) {
      const timer = window.setTimeout(() => setDrawerWait((n) => n + 1), LINKED_SESSION_POLL_MS);
      return () => window.clearTimeout(timer);
    }
    setDrawerIntent(null);
    setKeptLanding(kept);
    runDrawerIntentRef.current(drawerIntent.intent);
    // A chat-landing click on a phone: it is on its way until a chat shows (`phoneLandedNow`).
    if (isMobile && landsOnChat(drawerIntent.intent)) setLandPending(true);
    if (!arrivalHeldRef.current) setArriving(null);
    return undefined;
  }, [drawerIntent, drawerWait, caps, settingsReady]);

  // ── The arrival: a drawer click lands in one step ─────────────────────────────────────
  // What was clicked is known from the project's first render, so that render already stands on
  // the chat area, before the browser paints. A project opens on no page in between, no other
  // chat of its own shows, and nothing zooms in: the main area waits plainly until the intent
  // above has run. The drawer's rows follow the target, not whatever happens to be restoring.
  // The wait is for a project the click brings forward: the one already on screen, ready, on its
  // chat area keeps its stage until the click has run (`arrivalCovers`). Read as of the commit
  // BEFORE the click's: a passive effect, so the arrival's layout effect below still sees it.
  const shownReadyRef = useRef(false);
  useEffect(() => {
    shownReadyRef.current = isActive && expanded && caps !== null && settingsReady && hydratedRef.current && superKnownRef.current;
  });
  const arrivalNonce = arrival?.nonce;
  useLayoutEffect(() => {
    if (!arrival || !windowed) return;
    setExpanded(true);
    setArrived(true);
    setSuperPeek(null);
    if (arrivalCovers(arrival.intent, shownReadyRef.current)) setArriving(arrival.intent.kind);
    // Read at the nonce: the same click must not land twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrivalNonce, windowed]);
  // On the fold, not on "not expanded": a project's first effects run with `expanded` still false,
  // after the arrival above has already set it.
  const wasExpandedForArrival = useRef(false);
  useEffect(() => {
    if (wasExpandedForArrival.current && !expanded) setArrived(false);
    wasExpandedForArrival.current = expanded;
  }, [expanded]);
  // Tek-kenar delta 3: an expand while this project is not on screen (a move prepares it out of
  // sight) is an arrival: no zoom-in, so it is at rest when the window shows it.
  useLayoutEffect(() => {
    if (expanded && !isActive) setArrived(true);
  }, [expanded, isActive]);
  // The intent can be dropped on its way (a stale queue entry): the wait never outlives its bound.
  useEffect(() => {
    if (!arriving) return undefined;
    const timer = window.setTimeout(() => setArriving(null), LINKED_SESSION_WAIT_MS + ARRIVAL_SLACK_MS);
    return () => window.clearTimeout(timer);
  }, [arriving]);
  // ── Named chat windows: new, rename, close (D8) ──────────────────────────────────────
  /** A new window right after the one on screen, with a fresh chat in it. */
  const createChatWindow = useCallback(() => {
    if (!admitTab()) return;
    const cur = chatWindowsRef.current;
    const name = freshWindowName(cur.list, tRef.current('shell.windows.newName'));
    const r = addWindow(cur, name, { panes: panesRef.current, activePaneId: activePaneIdRef.current }, sessionListRef.current);
    windowsKnownRef.current = true;
    chatWindowsRef.current = r.state;
    panesRef.current = [];
    activePaneIdRef.current = '';
    setChatWindows(r.state);
    setPanes([]);
    setActivePaneId('');
    setFreshTabNonce((n) => n + 1);
  }, [admitTab]);
  // The fresh chat of a new window, once its empty panes are on screen: the
  // ordinary ⌘T path, so it lands like any new tab. Once per request (StrictMode runs effects twice).
  const freshTabDoneRef = useRef(0);
  useEffect(() => {
    if (!freshTabNonce || freshTabDoneRef.current === freshTabNonce) return;
    freshTabDoneRef.current = freshTabNonce;
    // The DRAWN panes: a window left holding only the Super Agent's tabs is empty to the owner.
    if (shownPanes.length === 0 && canSpawn) {
      const sid = addSession(claudeKind);
      // Ready to type: the composer exists once its pane has landed.
      if (sid) {
        let frames = 0;
        const settle = () => {
          focusTerm(sid);
          const box = sessions.current.get(sid)?.container;
          if (!box?.contains(document.activeElement) && (frames += 1) < FOCUS_SETTLE_FRAMES) requestAnimationFrame(settle);
        };
        requestAnimationFrame(settle);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freshTabNonce]);
  useEffect(() => {
    if (!pickIntoWindow) return;
    setPickIntoWindow(null);
    resumePastSession(pickIntoWindow.past);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickIntoWindow]);
  const renameChatWindow = useCallback((id: string, name: string) => {
    if (!cleanWindowName(name)) return;
    windowsKnownRef.current = true;
    setChatWindows((prev) => renameWindow(prev, id, name));
  }, []);
  /** Closing it would stop work: the state its row shows (`deriveSessionStatus`, as the drawer reads
   *  it): a turn running, a question, sub-agents still at work, or a chat starting. */
  const stillAtWork = useCallback((m: SessionMeta): boolean => {
    const live = m.dormant ? undefined : sessions.current.get(m.id);
    const shown = live ? deriveSessionStatus({ dormant: false, status: live.status, busy: live.busy, asking: live.asking, agentsWorking: agentsWorkingOf(live) }).kind : null;
    return shown === 'working' || shown === 'asking' || shown === 'starting';
  }, []);
  /** A chat of the owner's stands in that window (a minimized one is in no window's panes). */
  const holdsChat = useCallback((id: string): boolean => sessionListRef.current.some((m) => inChatWindow(m)
    && !isSuperSession(m, superStateRef.current?.session) && !minimizedIdsRef.current.includes(m.id)
    && windowOfTab(chatWindowsRef.current, m.claudeId) === id), [inChatWindow]);
  /**
   * Close a window = close its tabs through the one tab-close path. Chats mid-turn ask first, in
   * the app's own dialog (never `window.confirm`, a silent no-op in the desktop WebView), and the
   * question says they stay in History. The last window stays in the list, and once no chat is left
   * it is back to its default name with no row in the drawer. Nothing opens in its place: a fresh chat here
   * read as "it did not close" (owner, 0.36.8). With no chat left, the Super Agent comes up if the
   * project has one; otherwise the project's empty screen.
   */
  const closeChatWindow = useCallback(async (id: string) => {
    const before = chatWindowsRef.current;
    if (!before.list.some((w) => w.id === id)) return;
    const superSid = superStateRef.current?.session;
    // A minimized tab sits in no window's panes (a corner chip, often a delegate started from a
    // page): closing a window never takes it, the last window included (its chip moves to the window
    // on screen). Read live, so a chip
    // minimized while the question is open is left alone too.
    const tabsOf = (st: WindowsState) => sessionListRef.current.filter((m) => !isSuperSession(m, superSid) && inChatWindow(m)
      && windowOfTab(st, m.claudeId) === id && !minimizedIdsRef.current.includes(m.id));
    const asked = new Set(tabsOf(before).map((m) => m.id));
    const running = tabsOf(before).filter(stillAtWork);
    if (running.length > 0) {
      const ok = await confirmAction({
        title: tRef.current('shell.windows.closeRunning.title'),
        body: tRef.current('shell.windows.closeRunning.body').replace('{n}', String(running.length)),
        confirmLabel: tRef.current('shell.windows.close'),
        cancelLabel: tRef.current('shell.windows.keep'),
        destructive: true,
      });
      if (!ok) return;
    }
    const now = chatWindowsRef.current;
    if (!now.list.some((w) => w.id === id)) return;
    // Only what the question was about: a chat that came into the window meanwhile stays.
    const closing = tabsOf(now).filter((m) => asked.has(m.id));
    if (closing.length < tabsOf(now).length) { for (const m of closing) closeSessionById(m.id); return; }
    const going = new Set(closing.map((m) => m.id));
    const chatsLeft = sessionListRef.current.filter((m) => !going.has(m.id) && !isSuperSession(m, superSid) && inChatWindow(m)).length;
    if (landsOnSuper(chatsLeft, !!superStateRef.current?.enabled)) setSuperView('super');
    if (now.list.length <= 1) {
      for (const m of closing) closeSessionById(m.id);
      if (chatsLeft === 0) {
        windowsKnownRef.current = true;
        setChatWindows((prev) => renameWindow(prev, id, DEFAULT_WINDOW_NAME));
      }
      return;
    }
    if (now.activeId === id) {
      const next = neighbourOf(now, id, holdsChat);
      if (next) showWindow(next);
    }
    for (const m of closing) closeSessionById(m.id);
    windowsKnownRef.current = true;
    chatWindowsRef.current = dropWindow(chatWindowsRef.current, id);
    setChatWindows((prev) => dropWindow(prev, id));
  }, [closeSessionById, showWindow, inChatWindow, stillAtWork, holdsChat]);

  /**
   * End ONE chat, whoever ends it (its row, ⌘W, an agent's verb): never another that shares its
   * window. In the new shell a window left with no chat goes too and the next one is on screen, never
   * an empty area over chats that are there. A minimized chat is in no window's panes: only it goes.
   */
  const endOne = useCallback((sid: string) => {
    const meta = sessionListRef.current.find((m) => m.id === sid);
    if (!windowed || !meta || !inChatWindow(meta) || minimizedIdsRef.current.includes(sid)) { closeSessionById(sid); return; }
    const now = chatWindowsRef.current;
    const win = windowOfTab(now, meta.claudeId);
    const rest = sessionListRef.current.filter((m) => m.id !== sid && inChatWindow(m) && !isSuperSession(m, superStateRef.current?.session));
    if (landsOnSuper(rest.length, !!superStateRef.current?.enabled)) setSuperView('super');
    const others = rest.some((m) => !minimizedIdsRef.current.includes(m.id) && windowOfTab(now, m.claudeId) === win);
    if (others || now.list.length <= 1) {
      closeSessionById(sid);
      if (rest.length === 0) { windowsKnownRef.current = true; setChatWindows((prev) => renameWindow(prev, win, DEFAULT_WINDOW_NAME)); }
      return;
    }
    if (now.activeId === win) {
      const next = neighbourOf(now, win, holdsChat);
      if (next) showWindow(next);
    }
    closeSessionById(sid);
    windowsKnownRef.current = true;
    chatWindowsRef.current = dropWindow(chatWindowsRef.current, win);
    setChatWindows((prev) => dropWindow(prev, win));
  }, [windowed, closeSessionById, showWindow, inChatWindow, holdsChat]);
  const endShownRef = useRef<(sid: string) => void>(() => {});
  endShownRef.current = (sid) => { if (windowed) void closeChatRow(sid); else closeSessionById(sid); };
  /** A drawer chat row's close: the one tab-close path. A chat mid-turn or asking asks first, in
   *  the app's own dialog (the browser's is a silent no-op in the desktop WebView). Marked
   *  closed first, so its exiting process never comes back as a live row (`phoneClosed.ts`). */
  const closeChatRow = useCallback(async (id: string) => {
    const meta = sessionListRef.current.find((m) => m.id === id);
    if (!meta) return;
    if (stillAtWork(meta)) {
      const title = meta.title || tRef.current('shell.drawer.untitled');
      const ok = await confirmAction({
        title: tRef.current('shell.drawer.closeChatRunning.title'),
        body: tRef.current('shell.drawer.closeChatRunning.body').replace('{title}', () => title),
        confirmLabel: tRef.current('shell.drawer.closeChatConfirm'),
        cancelLabel: tRef.current('shell.windows.keep'),
        destructive: true,
      });
      if (!ok) return;
    }
    const now = sessionListRef.current.find((m) => m.id === id);
    if (!now) return;
    markClosed([sessions.current.get(id)?.claudeId, now.claudeId]);
    endOne(id);
    // The cursor went with the closed chat; one he has elsewhere stays where it is, and a chat
    // covered by an open transcript never takes what he types.
    typeInShown(() => superPeekRef.current || (!!document.activeElement && document.activeElement !== document.body));
  }, [endOne, stillAtWork, typeInShown]);
  /** A tab this project holds, brought forward wherever it is: a parked window comes forward, a
   *  minimized tab is restored, a dormant one resumes. */
  const openChatTab = useCallback((id: string) => {
    const meta = sessionListRef.current.find((m) => m.id === id);
    if (!meta) return;
    revealTab(id);
    if (meta.dormant) resumeSession(id);
    else if (minimizedIdsRef.current.includes(id)) restoreMinimized(id);
    else focusSession(id);
  }, [revealTab, resumeSession, restoreMinimized, focusSession]);

  // ── The phone's off-page text (D19, C5): the `deliver` intent ─────────────────────────
  // Only this project's surface gets it (the window chrome queued it for the conversation's own
  // project). The conversation opens the way a drawer row opens it, then the text goes ONCE on
  // that tab's own socket when it is open and idle. Not found, or still not sendable at the
  // deadline: the text waits unsent in a composer, never lost and never sent twice.
  const deliveredRef = useRef(new Set<string>());
  const [delivery, setDelivery] = useState<(Extract<DrawerIntent, { kind: 'deliver' }> & { since: number }) | null>(null);
  const [deliveryTick, setDeliveryTick] = useState(0);
  const draftInNewChat = useCallback((text: string) => {
    setSuperView('panes');
    const id = addSession(claudeKind);
    if (id) sessions.current.get(id)?.sendText(text);
  }, [addSession, claudeKind]);
  const openForDelivery = useCallback((d: Extract<DrawerIntent, { kind: 'deliver' }>) => {
    // No conversation to go to (its project is not on this phone): the composer of the project on screen.
    if (!d.conversationId) { draftInNewChat(d.text); void clearPending(d.pendingId); setDelivery(null); return; }
    const existing = sessionListRef.current.find((m) => m.claudeId === d.conversationId && !m.dormant);
    if (existing) { openChatTab(existing.id); return; }
    void scopedApi.get<LiveChatsWire>('/agent/live-chats')
      .then((r): LiveChatsWire | null => r, () => null)
      .then((r) => {
        if (d.chatKind === 'super') {
          const row = r?.supers?.find((s) => s.conversationId === d.conversationId && s.live);
          if (row) { openSuperOnPhone(row); return; }
        }
        const live = r?.chats.find((c) => c.conversationId === d.conversationId);
        if (live) { adoptLiveChat(live); return; }
        // A Super's conversation is never resumed as a tab (it would fork it).
        if (d.chatKind === 'super') { draftInNewChat(d.text); void clearPending(d.pendingId); setDelivery(null); return; }
        resumePastSession({ id: d.conversationId, title: '', preview: '', updatedAt: 0, startedAt: null, sizeBytes: 0, gitBranch: '' } as unknown as PastSession);
      });
  }, [openChatTab, scopedApi, openSuperOnPhone, adoptLiveChat, draftInNewChat, resumePastSession]);
  useEffect(() => {
    if (!delivery) return undefined;
    const meta = sessionList.find((m) => m.claudeId === delivery.conversationId && !m.dormant);
    const live = meta ? sessions.current.get(meta.id) : undefined;
    const chat = live?.kind === 'chat' ? live as ChatSession : null;
    const usable = !!chat && chat.status === 'open' && !chat.handedOver;
    const done = () => { void clearPending(delivery.pendingId); setDelivery(null); };
    if (usable && !chat.busy && chat.send(delivery.text)) { done(); return undefined; }
    if (Date.now() - delivery.since > DELIVER_WAIT_MS) {
      // A turn still running: handed to it as a steer when it takes one; else into a composer.
      if (usable && chat.busy && chat.steer(delivery.text)) { done(); return undefined; }
      if (chat && chat.status !== 'closed') chat.sendText(delivery.text);
      else draftInNewChat(delivery.text);
      done();
      return undefined;
    }
    const timer = window.setTimeout(() => setDeliveryTick((n) => n + 1), DELIVER_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [delivery, deliveryTick, sessionList, draftInNewChat]);

  // ── A member's stage (plan-r10 1): its Super, its one conversation, in this project ──────────
  // The owner verb `member` births the record on this open (or answers it as it stands), then the
  // chat is ensured with that id. A refusal (its approval card, off, gone) is said on the stage.
  const openMemberSeq = useRef(0);
  // `again`: the wait's own retry (below), so what the stage says stays until this one answers.
  const openMemberStage = async (slug: string, task?: string, again = false) => {
    // The one stage-member funnel (Decision 4): a switch that replaces another member's open form
    // asks first; Keep editing leaves the stage where it is. Only then is anything awaited.
    const edit = memberEditRef.current;
    const form = edit?.current();
    if (edit && form && form.target.slug !== slug && !(await edit.guardMember(slug))) return;
    const sid = memberSuperId(slug);
    const seq = ++openMemberSeq.current;
    setActiveSuperId(sid);
    if (!again) {
      setMemberTask(task ?? null);
      setMemberRefusal(null);
      setSuperView('super');
      setExpanded(true);
    }
    // The tunnel (a remote screen, the phone) reads the member's stage through its own door
    // (`GET /agent/super-stage?superId=m:<slug>`). A remote computer draws that stage
    // (`useRemoteStage` with this superId); the phone, which draws one chat and no stage, first asks
    // the Mac to WAKE the member (`phoneMemberOpen`: born if it never was, started with no window
    // when the Mac runs none, as a Telegram message to it does), then opens its Super's
    // conversation as its mirror (like main's Super row), where its questions are cards
    // (`usePhoneSuperQuestions` with this superId, AC9).
    if (isMacPhoneSurface()) {
      if (remoteDesktop) return;
      // A member's Super opens as the phone's mirror tab, as main's Super row does: the owner
      // writes to it there, and its questions are cards (usePhoneSuperQuestions, this superId).
      // The read-only view (its transcript) stands behind it: shown again when the Mac does not
      // take the mirror (its Super is not live: the socket is refused or never opens).
      const showMirror = (session: string): { opened: boolean } => {
        setPhoneMember({ slug, session });
        memberMirrorsRef.current.set(session, slug);
        const held = stackTabsRef.current.find((x) => x.claudeId === session || x.altClaudeId === session);
        if (held) { selectTab(held.paneId, held.id); return { opened: false }; }
        openSuperOnPhone({ conversationId: session, vault: vault ?? '', live: true } as SuperChatWire, findAgent(memberRoster.data, slug)?.title || slug);
        return { opened: true };
      };
      // OPENED AT ONCE (owner 2026-12-07: "bir supere tıkladığımda mesaj geçmişinin yüklenmesi çok
      // uzun sürüyor"): the live read names the member's conversation, so its chat and history
      // come up now, while the Mac wakes it (`phoneMemberOpen`: up to 18 s, then retries, for a
      // member it runs no process for). Before, nothing showed until the wake answered.
      const known = windowChrome.deviceChats.members?.find((e) => e.vault === vault)?.members.find((m) => m.slug === slug)?.session;
      const early = known ? showMirror(known) : null;
      // Never judged while its wake runs: the "taken back" sweep leaves it alone until then.
      // And ON SCREEN now (owner 2026-12-08, "ai team hala yüklenemiyor"): the mirror is the shown
      // chat from the tap, with the history its resume reads at once. Before, `phoneMirror` was set
      // only after the wake, so the read-only stage covered it for the whole wake (8 s and more for
      // a sleeping member) and read the same transcript a second time.
      if (known) {
        wakingMirrorsRef.current.add(known);
        setPhoneMirror({ slug, session: known, at: Date.now() });
      }
      // A start that takes a moment says so, as main's does (`MirrorStartLine`), never "Reconnecting…".
      const sayStarting = known ? window.setTimeout(() => setMirrorWake(known, { state: 'starting' }), MEMBER_STARTING_SAID_MS) : 0;
      let plan: Awaited<ReturnType<typeof phoneMemberOpen>>;
      try {
        plan = await phoneMemberOpen(scopedApi, slug, undefined, { wanted: () => seq === openMemberSeq.current && activeSuperIdRef.current === sid });
      } finally {
        window.clearTimeout(sayStarting);
        if (known) { wakingMirrorsRef.current.delete(known); setMirrorWake(known, null); }
      }
      if (seq !== openMemberSeq.current || activeSuperIdRef.current !== sid) return;
      // The early tab only (`dropMemberMirrorTab`): the member's conversation goes on, so the
      // words he parked in it during the wake, its pins and drafts all stay.
      const dropEarly = () => { if (known && early?.opened) dropMemberMirrorTab(known); };
      // Refused (off, waiting for its approval card, gone): as before, the stage says why.
      if (plan.kind === 'refused') {
        dropEarly();
        setPhoneMirror((cur) => (cur?.slug === slug ? null : cur));
        setMemberRefusal({ slug, refusal: plan.refusal });
        return;
      }
      if (plan.session !== known) { dropEarly(); showMirror(plan.session); }
      else {
        // Woken: the same tab joins now, not on its reconnect backoff. One the Mac turned away
        // while the member slept has ended for good (a closed socket never reconnects): its tab
        // alone goes (`dropMemberMirrorTab`, the parked words, pins and drafts stay under the
        // conversation) and a fresh mirror opens on it: resumePastSession decides on the tab list
        // as it is now (sessionListRef), which no longer names the tab just dropped.
        const meta = sessionListRef.current.find((m) => m.claudeId === plan.session);
        const s = meta ? sessions.current.get(meta.id) : undefined;
        if (!s) showMirror(plan.session);
        else if (s.kind === 'chat' && s.status === 'closed') {
          dropMemberMirrorTab(plan.session);
          memberMirrorsRef.current.set(plan.session, slug);
          openSuperOnPhone({ conversationId: plan.session, vault: vault ?? '', live: true } as SuperChatWire, findAgent(memberRoster.data, slug)?.title || slug);
        } else if (s.kind === 'chat' && s.status !== 'open') (s as ChatSession).reconnectSoon();
      }
      setMemberRefusal(null);
      // Its first attach is judged from here (the wake is done), never from the tap.
      setPhoneMirror({ slug, session: plan.session, at: Date.now() });
      return;
    }
    const r = await openMemberSuper(scopedApi, slug);
    // The project was closed meanwhile: a chat started here would have no window, and take the
    // conversation from the one that has.
    if (!mountedRef.current) return;
    // The record is the member's whatever the owner does meanwhile; the stage only if still shown.
    if (r.ok && r.state) setSuperRecordFor(sid, r.state);
    if (seq !== openMemberSeq.current || activeSuperIdRef.current !== sid) {
      if (r.ok && canSpawn) { if (r.born) memberFreshRef.current.add(r.session); ensureSuperSession(r.session, sid); }
      else if (!r.ok && (memberOpenRefusal(r) ?? 'unreachable') !== 'unreachable') keepMemberWords(sid);
      return;
    }
    if (!r.ok) {
      const refusal = memberOpenRefusal(r) ?? 'unreachable';
      setMemberRefusal({ slug, refusal });
      // Off or waiting for its card: its record (if any) keeps the owner's card layout. Read, never written.
      if (refusal === 'off' || refusal === 'unapproved') {
        const saved = await fetchSuperState(scopedApi, sid);
        if (seq === openMemberSeq.current && activeSuperIdRef.current === sid) setMemberSaved({ slug, state: saved });
      }
      return;
    }
    setMemberRefusal(null);
    if (r.born) memberFreshRef.current.add(r.session);
    ensureSuperSession(r.session, sid);
  };
  const openMemberStageRef = useRef(openMemberStage);
  openMemberStageRef.current = openMemberStage;
  // A member's stage that has no live chat, and no refusal that is an answer, opens itself again:
  // after a wait that grows, and at once when the window comes back or the server answers again.
  // Never an "Opening…" that nothing ends, nor a Retry only he can press.
  const waitingMember = (() => {
    const slug = superView === 'super' ? memberOf(activeSuperId) : null;
    if (!slug || remoteDesktop || memberVoice === activeSuperId) return null;
    const refused = memberRefusal?.slug === slug ? memberRefusal.refusal : null;
    if (refused) return refused === 'unreachable' ? slug : null;
    return !isMacPhoneSurface() && canSpawn && !superChatSession ? slug : null;
  })();
  useEffect(() => {
    if (!waitingMember) return undefined;
    let tries = 0;
    let busy = false;
    let timer = 0;
    const go = () => {
      if (busy) return;
      busy = true;
      void openMemberStageRef.current(waitingMember, undefined, true).finally(() => { busy = false; });
    };
    const arm = () => {
      timer = window.setTimeout(() => { go(); arm(); }, MEMBER_REOPEN_MS[Math.min(tries++, MEMBER_REOPEN_MS.length - 1)]);
    };
    arm();
    const offWake = onWake(go);
    return () => { window.clearTimeout(timer); offWake(); };
  }, [waitingMember]);
  // He wrote to a member whose chat was still on its way and went elsewhere: its open goes on
  // behind him until the live chat takes his words, or a refusal makes them its draft.
  const openHeldMembers = async () => {
    if (!canSpawn) return;
    for (const [sid, held] of [...memberHeldRef.current]) {
      const slug = memberOf(sid);
      const shown = () => superView === 'super' && activeSuperIdRef.current === sid;
      if (!slug || shown() || !held.getModel().queued.length) continue;
      const r = await openMemberSuper(scopedApi, slug);
      // Taken over, or on screen again (its stage's own retry), meanwhile.
      if (!mountedRef.current || memberHeldRef.current.get(sid) !== held) continue;
      if (r.ok) {
        if (r.state) setSuperRecordFor(sid, r.state);
        if (r.born) memberFreshRef.current.add(r.session);
        ensureSuperSession(r.session, sid);
      } else if ((memberOpenRefusal(r) ?? 'unreachable') !== 'unreachable') keepMemberWords(sid);
    }
  };
  const openHeldMembersRef = useRef(openHeldMembers);
  openHeldMembersRef.current = openHeldMembers;
  useEffect(() => {
    if (isMacPhoneSurface() || remoteDesktop) return undefined;
    let tries = 0;
    let busy = false;
    let timer = 0;
    const go = () => {
      if (busy || memberHeldRef.current.size === 0) return;
      busy = true;
      void openHeldMembersRef.current().finally(() => { busy = false; });
    };
    const arm = () => {
      timer = window.setTimeout(() => { go(); arm(); }, MEMBER_REOPEN_MS[Math.min(tries++, MEMBER_REOPEN_MS.length - 1)]);
    };
    arm();
    const offWake = onWake(go);
    return () => { window.clearTimeout(timer); offWake(); };
  }, [activeSuperId, superView, remoteDesktop]);
  const runDrawerIntentRef = useRef<(intent: DrawerIntent) => void>(() => {});
  runDrawerIntentRef.current = (intent) => {
    // A drag moves a row and nothing else: this may be a project that is not on screen.
    if (intent.kind === 'move-window') {
      windowsKnownRef.current = true;
      setChatWindows((prev) => moveWindow(prev, intent.windowId, intent.before));
      return;
    }
    // A close moves nothing either: no project comes forward, nothing expands.
    if (intent.kind === 'close-chat') {
      void closeChatRow(intent.id);
      return;
    }
    const byChat = (key: string) => sessionListRef.current.find((m) => m.claudeId === key || sessions.current.get(m.id)?.claudeId === key);
    if (intent.kind === 'rename-chat') {
      const m = byChat(intent.chat);
      if (m) commitRename(m.id, intent.name);
      return;
    }
    if (intent.kind === 'end-chat') {
      const m = byChat(intent.chat);
      if (m) void closeChatRow(m.id);
      return;
    }
    if (!caps?.desktop || !agentSettings.enabled) { setExpanded(true); return; }
    // A device shell never hands over (the Super Agent button is the Mac's). The drawer does not
    // offer it; this holds whatever queued the intent.
    if (readDeviceShell() && deviceRefusesIntent(intent.kind)) {
      setExpanded(true);
      return;
    }
    if (intent.kind !== 'rename-window' && intent.kind !== 'close-window') setSuperPeek(null);
    // One stage at a time (plan-r10 1): a member intent shows that member's, anything else that
    // opens something shows main's again. No chat closes either way.
    const target = superIdOfIntent(intent);
    if (intent.kind !== 'member' && intent.kind !== 'rename-window' && intent.kind !== 'close-window') setActiveSuperId(target ?? MAIN_SUPER);
    if (intent.kind === 'member') {
      // The member's stage: its Super, its one conversation (never the AI Team page, never a peek).
      if (!target) { setExpanded(true); return; }
      void openMemberStage(intent.slug, intent.task);
    } else if (intent.kind === 'deliver') {
      // Once per pending text, whatever queued it twice.
      if (deliveredRef.current.has(intent.pendingId)) { setExpanded(true); return; }
      deliveredRef.current.add(intent.pendingId);
      setSuperView('panes');
      setDelivery({ ...intent, since: Date.now() });
      openForDelivery(intent);
      setExpanded(true);
    } else if (intent.kind === 'open-window') {
      if (intent.windowId) showWindow(intent.windowId);
      // The row is one chat: side by side it is the one in use, minimized it comes back. A chat not
      // running yet looks as it did; its first message wakes it.
      const m = intent.chat ? byChat(intent.chat) : undefined;
      if (m && minimizedIdsRef.current.includes(m.id)) restoreMinimized(m.id);
      else if (m) focusSession(m.id);
      setSuperView('panes');
      setExpanded(true);
      typeInShown();
    } else if (intent.kind === 'open-beside') {
      const m = byChat(intent.chat);
      const next = m && !minimizedIdsRef.current.includes(m.id)
        ? openBeside(chatWindowsRef.current, { panes: panesRef.current, activePaneId: activePaneIdRef.current }, sessionListRef.current, m.claudeId, nextPaneId) : null;
      if (next) putLive(next);
      else if (m) openChatTab(m.id);
      setSuperView('panes');
      setExpanded(true);
      typeInShown();
    } else if (intent.kind === 'new-terminal') {
      setSuperView('panes');
      if (caps.embeddedTerminal) addSession('shell');
      setExpanded(true);
    } else if (intent.kind === 'open-chat') {
      // Main's record: a chat row is main's world (the switch to main ran just above).
      const st = readSuperRecord(vault, MAIN_SUPER);
      const plan = openChatPlan(intent.row, {
        vault: vault ?? '',
        hasTab: (id) => sessionListRef.current.some((m) => m.id === id),
        superOn: !!st?.enabled,
        isSuperChild: (cid) => sessionHome({ claudeId: cid }, superOwnedRef.current, st?.session) === 'super',
        tunnel: isMacPhoneSurface(),
      });
      // The panes, not the stage: on a handed-over project the chats are hidden while it shows.
      if (plan.kind === 'tab') { setSuperView('panes'); openChatTab(plan.id); }
      else if (plan.kind === 'adopt') { setSuperView('panes'); adoptLiveChat(plan.chat); }
      else if (plan.kind === 'stage') setSuperView('super');
      else if (plan.kind === 'super') {
        // A handed-over project's Super row (the tunnel only): the phone always lands in the Super
        // chat, never on the empty Chat page (owner 2026-12-05). A tab already holding it is
        // selected (one whose socket ended is replaced), else its mirror opens; a Super the Mac
        // runs no process for is started from here (`wake`). A tunnel computer shows the remote stage.
        const tap = superTap(plan.row.row, stackTabsRef.current, (id) => sessions.current.get(id)?.status === 'closed');
        if (!remoteDesktop) {
          if ('select' in tap) selectTab(tap.select.paneId, tap.select.id);
          else { if (tap.replace) closeSessionById(tap.replace); openSuperOnPhone(tap.open); }
          if (tap.wake) wakePhoneSuper(plan.row.row.conversationId);
        }
        setSuperView('super');
      }
      setExpanded(true);
    } else if (intent.kind === 'new-window') {
      setSuperView('panes');
      if (canSpawn) {
        // An empty window is reused, never a pile of them no row shows: the first one takes the chat.
        const empty = windowed ? chatWindowsRef.current.list.find((w) => !windowRows.get(w.id)?.length) : undefined;
        // It starts clean: a closed chat's name must not come back on the new one (freshenWindow).
        if (empty) { freshenWindowNow(empty.id); showWindow(empty.id); setFreshTabNonce((n) => n + 1); }
        else if (windowed) createChatWindow();
        else addSession(claudeKind);
      }
      setExpanded(true);
    } else if (intent.kind === 'rename-window') {
      renameChatWindow(intent.windowId, intent.name);
    } else if (intent.kind === 'close-window') {
      void closeChatWindow(intent.windowId);
    } else if (intent.kind === 'new-tab') {
      if (!canSpawn) { setExpanded(true); return; }
      setSuperView('panes');
      addSession(claudeKind);
      setExpanded(true);
    } else if (intent.kind === 'super') {
      setExpanded(true);
      // Pressed again while the first press is still handing over (or starting its chat): the
      // drawer never takes the hand-over button's "press again = back" path.
      if (superBusyRef.current || flightRunRef.current?.run.active || superRowBusyRef.current) {
        setSuperView('super');
        return;
      }
      const plan = planSuperRow({
        // Main's record, never a member's still in the ref (end review M1/M3).
        enabled: !!readSuperRecord(vault, MAIN_SUPER)?.enabled,
        // The new shell adopts nothing (`handOver`), so the stage needs no chat to start from.
        hasChat: windowed || sessionListRef.current.some((m) => !m.dormant && (m.kind ?? 'agent') !== 'shell'),
        canSpawn,
      });
      superRowBusyRef.current = true;
      arrivalHeldRef.current = true;
      void runSuperRow(plan, {
        showStage: () => setSuperView('super'),
        handOver: async () => { await handOver(intent.quiet ? { quiet: true } : undefined); },
        spawnChat: () => {
          const id = addSession(SUPER_ROW_SPAWN.kind, { bypass: SUPER_ROW_SPAWN.bypass, explicitBypass: SUPER_ROW_SPAWN.explicitBypass });
          if (!id) throw new Error('40 chats are open in this project');
          return id;
        },
        whenRegistered: (id) => new Promise<void>((resolve) => {
          if (sessionListRef.current.some((m) => m.id === id)) { resolve(); return; }
          registeredWaitersRef.current.set(id, resolve);
        }),
      }).finally(() => { superRowBusyRef.current = false; arrivalHeldRef.current = false; setArriving(null); });
    }
  };

  // Open on the last chat (6b): in the new shell the window's first project opens on Chat, on
  // its last-focused tab, once its tabs are restored. Once per window, never on a later switch.
  const openOnRestoreRef = useRef<() => void>(() => {});
  openOnRestoreRef.current = () => {
    // Once per window (lib/chatRestoreOpen.ts), not on every switch.
    if (chatRestoreDone() || readShellModeFrozen() !== 'new') return;
    // A page the owner (or a link or `?page=` this window was opened for) already went to wins: the chat
    // must not cover it once the restore lands.
    if (navigatedRef.current || pageWinsOverChat()) { markChatRestoreDone(false); return; }
    if (!isActive) return;
    // This runs once, after the restore: a Chat that cannot open now never opens, so the page
    // held under it (Shell, useCoveredPageHold.ts) is let go at once rather than after its cap.
    if (isMobile || !caps?.desktop || !agentSettings.enabled) { markChatRestoreDone(false); return; }
    markChatRestoreDone(true);
    setExpanded(true);
  };

  // ── "＋ New ▾" dropdown: close on outside-click or Esc ────────────────────────
  // The menu is opened by clicking the caret and stays open (no hover-close). A
  // pointerdown outside the split wrapper — or Esc — dismisses it, the way a real
  // menu behaves. Bound only while open so it costs nothing otherwise.
  useEffect(() => {
    if (!newMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!newSplitRef.current?.contains(e.target as Node)) setNewMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNewMenuOpen(false); };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [newMenuOpen]);

  // ── App zoom → terminal font size. The window's `- 100% +` control sets `--zoom`
  //    (scaling CSS font tokens) and broadcasts `dreamcontext-zoom`; xterm's size is
  //    imperative, so we resize every session's font to match and refit the grid. ──
  // Stays on `window` ON PURPOSE, unlike the bridges above: zoom is a property of the WINDOW,
  // the control lives in the window chrome above every instance, and every xterm in it —
  // foreground and background alike — must end up at the same size. A backgrounded project
  // that missed a zoom step would repaint at the wrong font the moment you switched to it.
  useEffect(() => {
    const onZoom = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const zoom = typeof detail === 'number' && detail > 0 ? detail : currentZoom();
      sessions.current.forEach((s) => s.applyZoom(zoom));
    };
    window.addEventListener('dreamcontext-zoom', onZoom);
    return () => window.removeEventListener('dreamcontext-zoom', onZoom);
  }, []);

  // ── Keyboard: ⌘D agent split · ⌘⇧D terminal split · ⌘T new agent tab · ⌘W close focused ──
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !started) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey) return;
      // ⌘⇧O → Past chats. Deliberately ABOVE the composer guard: reaching for an earlier
      // conversation mid-draft is exactly when you want it, and unlike ⌘W it destroys
      // nothing (the draft is still there when the picker closes).
      if (e.metaKey && !e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault(); e.stopPropagation(); openPastChats(); return;
      }
      // Typing in the composer field must never trigger the ⌘D/⌘⇧D/⌘T/⌘W/⌃` session chords
      // (⌘W would close the focused session mid-compose).
      if ((document.activeElement as Element | null)?.closest('.agent-composer')) return;
      // Handed over, the panes are not on screen: no chord may open, split or close one behind
      // the owner's back (the owner writes only to the Super Agent).
      if (superViewRef.current === 'super') return;
      // ⌃` → new TERMINAL tab (standard "toggle terminal" chord). This is the ONLY Ctrl combo
      // we claim: every OTHER Ctrl chord (⌃C SIGINT, ⌃D EOF, ⌃W delete-word) MUST reach the
      // PTY, or a shell session is unusable — so the ⌘D/⌘T/⌘W app chords below are gated on
      // metaKey WITHOUT ctrlKey (previously `metaKey || ctrlKey` swallowed ⌃D/⌃W/⌃T too).
      if (e.ctrlKey && !e.metaKey && e.key === '`') { e.preventDefault(); e.stopPropagation(); addSession('shell'); return; }
      if (!e.metaKey || e.ctrlKey) return;
      const k = e.key.toLowerCase();
      // ⌘D → new CLAUDE split in the chosen Agent screen (terminal agent or chat) ·
      // ⌘⇧D → new TERMINAL split (same side-by-side action, shell kind).
      if (k === 'd') { e.preventDefault(); e.stopPropagation(); addSplitSession(e.shiftKey ? 'shell' : claudeKind); }
      else if (k === 't') { e.preventDefault(); e.stopPropagation(); addSession(claudeKind); }
      else if (k === 'w') {
        e.preventDefault(); e.stopPropagation();
        // Ends the chat the cursor is in: a click makes its pane the active one only a task later
        // (`armPane`), and in that gap the state still names the chat beside it.
        const at = (document.activeElement?.closest('.agent-pane-slot[data-pane]') as HTMLElement | null)?.dataset.pane;
        // The SHOWN panes: behind one may sit a Super's child, which is never this key's to end.
        const sid = shownPanesRef.current.find((p) => p.id === at)?.active || focusedSessionId;
        if (sid) endShownRef.current(sid);
      }
    };
    host.addEventListener('keydown', onKey, true);
    return () => host.removeEventListener('keydown', onKey, true);
  }, [started, addSession, addSplitSession, closeSessionById, focusedSessionId, claudeKind, openPastChats]);

  const openExternal = async () => {
    try { await scopedApi.post('/agent/open-terminal', { bypass }); }
    catch (e) {
      void confirmAction({
        title: 'Could not open Terminal',
        body: e instanceof Error ? e.message : undefined,
        confirmLabel: 'OK',
        cancelLabel: 'Close',
      });
    }
  };

  // ── File drag-drop → live Claude session ─────────────────────────────────────
  // An HTML5 file drop hands us a File whose BYTES are readable even though WKWebView
  // hides the OS path. Read the bytes → POST to the loopback server (writes a real file
  // under the vault temp dir) → inject that absolute path into the target PTY so Claude
  // can read the file (image, code, text, PDF, …). Binary can't go through `api.post`
  // (JSON-only), so use raw fetch. A CHAT pane takes the drop as composer chips instead (a
  // thumbnail for an image, exactly like a paste) — raw path text in the draft read as
  // "the photo didn't attach" (owner report 10-16). Which composer is `dropComposerKey`'s one
  // answer: a live chat, the Super's, or a chat parked under load (no live session, the same
  // composer over its transcript), whose drops were lost before (owner 2026-12-09).
  const deliverDrops = useCallback(async (files: File[], sid: string) => {
    const s0 = sessions.current.get(sid);
    const meta = s0 ? undefined : sessionListRef.current.find((m) => m.id === sid);
    const convId = dropComposerKey({ live: s0 as DropTab['live'], meta });
    if (convId) {
      stageDroppedFiles(convId, files, (f) => uploadAgentFile(vault, f, f.name));
      if (s0) { s0.focus(); return; }
      // A parked chat's composer has no session to focus through: its pane's input.
      const pane = panesRef.current.find((p) => p.active === sid);
      const input = pane ? hostRef.current?.querySelector<HTMLElement>(`.agent-pane-slot[data-pane="${CSS.escape(pane.id)}"] .chat-cmp-input`) : null;
      input?.focus();
      return;
    }
    for (const file of files) {
      const path = await uploadAgentFile(vault, file, file.name);
      // Inject the path AND land keyboard focus on this session — a drop is async
      // (read bytes → POST), so the user may start typing before it resolves; grabbing
      // focus here guarantees the follow-up prompt goes to the session that got the file.
      const s = sessions.current.get(sid);
      if (path && s) { s.sendText(quoteIfNeeded(path) + ' '); s.focus(); }
    }
  }, [vault]);

  // NATIVE DOM listeners on the always-mounted surface host — NOT React onDragOver/onDrop
  // props on `.agent-term`. A chat pane's DOM is React-portaled into its detached session
  // container (homed into the pane slot by raw appendChild), so its events bubble through
  // the PORTAL's React tree — rendered OUTSIDE the overlay body — and a React drop handler
  // on `.agent-term` never fires for them (this is exactly why file drops worked on
  // terminal panes, whose xterm DOM is React-foreign and resolves to the pane slot's
  // fiber, but silently did nothing on chat panes). Real DOM bubbling sees both.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const onOver = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    };
    // `files.length === 0` is the collision guard: internal tab DnD (and board Kanban/
    // task DnD) carry no OS files, so we leave those drops untouched. A dropped file
    // goes to the pane UNDER THE CURSOR (not the last-focused one), resolved from the pane
    // slot's `data-pane` at the drop point; any file type is accepted.
    const onDrop = (e: DragEvent) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      // Matches the body-render gate below — a chat pane also has a live session that can
      // receive an injected file path, but only when the chat screen is actually chosen
      // (claudeCli alone must never widen this while chatView is off).
      if (!(started && (caps?.embeddedTerminal || (caps?.claudeCli && agentSettings.chatView)))) return;
      // Route by cursor position: the pane slot the drop landed in owns the target session;
      // fall back to the action-focused session if the point isn't over any pane.
      const at = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const slot = (at?.closest('.agent-pane-slot[data-pane]') ?? null) as HTMLElement | null;
      const targetPane = shownPanes.find((p) => p.id === slot?.dataset.pane);
      // Handed over, a file goes to the Super Agent: the panes it would otherwise reach are
      // not on screen.
      const targetSid = superViewRef.current === 'super' ? (superSidRef.current ?? '') : (targetPane?.active || focusedSessionId);
      if (!targetSid) return;
      if (targetPane && targetPane.id !== activePaneId) setActivePaneId(targetPane.id);
      // Move keyboard focus to the drop target NOW (its container is already in its slot —
      // it's the pane's active tab — so focus lands synchronously). Without this, the path is
      // injected into the right session but the user's keystrokes still go to whatever
      // terminal held focus before the drop — the "I dropped on A but typed into B" bug.
      focusTerm(targetSid);
      void deliverDrops(files, targetSid);
    };
    el.addEventListener('dragover', onOver);
    el.addEventListener('drop', onDrop);
    return () => {
      el.removeEventListener('dragover', onOver);
      el.removeEventListener('drop', onDrop);
    };
  }, [started, caps, agentSettings.chatView, panes, focusedSessionId, activePaneId, focusTerm, deliverDrops]);

  // Click (or Tab) into a pane → THAT pane becomes the action-focused one.
  //
  // Native and on the host for the SAME reason the drop listeners above are (owner report
  // 09-12, with a recording): `PaneFragment` carries an `onMouseDownCapture`, but that is a
  // REACT handler, and a chat pane's body is portaled out of the overlay body — so a mousedown
  // inside one propagates up the PORTAL's React tree and never passes through the
  // `PaneFragment` that owns the slot it is visibly sitting in. A terminal pane was unaffected
  // (xterm's DOM is React-foreign, so React resolves the path from the slot's own fiber),
  // which is exactly why focus followed clicks in a terminal split and sat frozen on one pane
  // in an all-chat one. Real DOM sees both: the portaled node genuinely IS a descendant of
  // `.agent-pane-slot[data-pane]`.
  //
  // Capture phase, so a child that stops propagation (xterm, an open menu) cannot swallow it.
  // `focusin` rides along for the keyboard path — Tab into another pane's composer moves the
  // focus ring, so it must move the widening too. Safe to listen for: every `.focus()` inside
  // a pane is user-initiated (a caret placed after a menu pick, a dropped file's path, a
  // dream-action button), so nothing streams focus onto a background pane behind the user.
  //
  // `PaneFragment`'s React handler STAYS — it is what covers a terminal pane's own chrome
  // (head, composer strip), which lives outside the slot and so outside this listener's reach.
  useEffect(() => {
    if (!expanded) return;
    const el = hostRef.current;
    if (!el) return;
    // Read live from the DOM rather than from `panes`: the attribute is the pane id, so this
    // needs no state in its closure and the listener never goes stale as panes come and go.
    const paneOf = (e: Event) => {
      const at = e.target as Element | null;
      return (at?.closest?.('.agent-pane-slot[data-pane]') as HTMLElement | null)?.dataset.pane ?? '';
    };
    // The press only ARMS the pane (`armPane` above): widening it here would move the
    // pressed element out from under the cursor and the click would never reach it.
    const onDown = (e: Event) => armPane(paneOf(e));
    // The keyboard path (Tab into another pane's composer) has no click to wait for, so it
    // switches immediately — unless a press is already armed, which means this `focusin` is
    // that press focusing what it landed on, and `mouseup` owns the switch.
    const onFocusIn = (e: Event) => {
      if (armedPaneRef.current) return;
      activatePane(paneOf(e));   // React bails out when it is already the active one
    };
    el.addEventListener('mousedown', onDown, true);
    el.addEventListener('focusin', onFocusIn);
    return () => {
      el.removeEventListener('mousedown', onDown, true);
      el.removeEventListener('focusin', onFocusIn);
    };
  }, [expanded, armPane, activatePane]);

  // ── Per-session view-models (recomputed every render; bumpStatus re-renders on a
  //    live status change so the tabs + dock chips always track the real PTY state). ──
  const metaById = new Map(sessionList.map((m) => [m.id, m] as const));
  const paneVMs: PaneVM[] = shownPanes.map((pane) => ({
    id: pane.id,
    active: pane.active,
    tabs: pane.tabs.map((id) => {
      const meta = metaById.get(id);
      const s = sessions.current.get(id);
      return {
        id,
        title: meta?.title ?? id,
        info: withParkedLabel(deriveSessionStatus({ dormant: meta?.dormant, status: s?.status, busy: s?.busy, asking: s?.asking, agentsWorking: agentsWorkingOf(s) }), meta),
        sessionKind: meta?.kind ?? 'agent',
        // WHICH AGENT this tab's run belongs to, so the strip can draw its FACE
        // instead of the generic automation glyph. Read straight off the roster
        // entry the hydrate path already round-trips (`SavedMeta.automation`) —
        // nothing new is persisted, and it stays undefined for every other kind,
        // which is what keeps a non-automation tab byte-identical to today.
        automationSlug: meta?.automation?.slug,
        bypass: !!meta?.bypass,
        attention: !meta?.dormant && !!s?.attention,
      };
    }),
  }));

  // The phone's flat session list. It spans EVERY pane, not just the active one: a roster
  // restored from a saved side-by-side layout still has two panes, and a list that showed
  // only one of them would silently hide half the user's sessions on the one device where
  // the panes are not visible to contradict it. Each row remembers its pane so selecting it
  // can activate that pane too.
  const mobileTabs = paneVMs.flatMap((pane) => pane.tabs.map((t) => ({ ...t, paneId: pane.id })));
  const mobileActive = mobileTabs.find((t) => t.id === activePane?.active) ?? mobileTabs[0];
  // The Super chat's Agenda button in the glass header (direction A, owner 2026-12-07): the pane
  // publishes what waits on him; null = the shown chat is not a Super on the phone, so no button.
  const phoneSuperDoor = useSuperDoor(mobileActive?.id);
  // Whether this phone's chat is the thing on screen (chatOnScreen.ts): the Chat page up in the
  // project in front, the window shown, no drawer over it.
  const phoneChatShown = macPhone && chatOnScreen({ expanded, active: isActive, drawerVisible: stageBesideDrawer, visible: !windowActivity.hidden });
  // The phone's Super chat on the Chat page (its glass header draws the Super's gem).
  const phoneSuperChat = (() => {
    if (!macPhone || !expanded || !mobileActive) return undefined;
    const s = sessions.current.get(mobileActive.id);
    return s && s.kind === 'chat' && (s as ChatSession).superMirror ? s as ChatSession : undefined;
  })();
  // Phone (Mac mode): tell each chat whether it is the one on screen, so the server does not
  // push a question or a finished turn for the chat the owner is looking at (D2). Behind the open
  // drawer, on another page or in another project no chat is on screen, so every chat may push.
  const onScreenChatId = phoneChatShown ? (mobileActive?.id ?? '') : '';
  useEffect(() => {
    if (!isMacPhoneSurface()) return;
    for (const [id, s] of sessions.current) {
      if (s.kind === 'chat') (s as ChatSession).setOnScreen(id === onScreenChatId);
    }
  }, [onScreenChatId, sessionList]);
  // The unseen dot's one rule (ownerSees.ts): drawn on screen with the window in front. Every
  // render, because what it reads moves in the panes, the stage, the dock and the sessions alike;
  // a flag raised on a chat in view (a question, say) goes on the render that shows it.
  useEffect(() => {
    const inView = sessionsInView({
      projectOnScreen: isActive,
      foreground: new Set(expanded
        ? homedSessions({ handedOver, superSid, shownSid: superShownSid, paneActives: shownPanes.map((p) => p.active) })
        : dockOpen && superSid ? [superSid] : []),
      panesCovered: windowed && !!superPeek && !handedOver,
      // A narrow layout draws one chat (no list screen any more): the active tab, while the Chat
      // page is up and no drawer covers it.
      phoneChat: isMobile ? (expanded && !stageBesideDrawer ? (mobileActive?.id ?? '') : '') : null,
    });
    if (applySeen(sessions.current.values(), inView, windowActivity.focused)) bumpStatus();
  });
  // The open tabs with the conversation each holds, the live session's AND the roster's (a dormant
  // tab has only the latter, and the two can differ): a Super row tap selects a tab already holding
  // its conversation (`superTap`) instead of opening it twice.
  const claudeIdOf = new Map(sessionList.map((m) => [m.id, m.claudeId]));
  const stackTabs: StackTab[] = mobileTabs.map((t) => ({
    id: t.id, paneId: t.paneId, title: t.title, info: t.info, attention: t.attention,
    claudeId: sessions.current.get(t.id)?.claudeId || claudeIdOf.get(t.id),
    altClaudeId: claudeIdOf.get(t.id),
  }));
  const stackTabsRef = useRef(stackTabs);
  stackTabsRef.current = stackTabs;

  // ── The phone's chat screen across projects (hands-free sekmeler W3, owner D1): swipe and
  // waiting toast over the window's rows (usePhoneChatNav.ts) ─────────────────────────────────
  const phoneChatOn = phoneChatShown;
  const phoneChatNav = usePhoneChatNav({
    vault: vault ?? '', rows: windowChrome.deviceChats.rows, liveAnswered: windowChrome.deviceChats.liveAnswered,
    // The glass phone has no chat-to-chat swipe (owner 2026-12-06: paging a presentation jumped
    // to another Super). Back is the left edge (usePhoneEdgeBack.ts); the toast stays.
    active: phoneChatOn, enabled: macPhone && phoneLayout === 'desktop',
    activeTabId: mobileActive?.id ?? null,
    activeClaude: mobileActive ? (sessions.current.get(mobileActive.id)?.claudeId || claudeIdOf.get(mobileActive.id)) : undefined,
    hostRef, openChatRow: windowChrome.openChatRow,
  });
  // A Super mirror the Mac's read no longer names (mirrorSweep, phoneList.ts). Taken back: the Mac
  // refuses that conversation here, so its tab would say "Connecting…" forever with the composer
  // shut; the tab goes and the project starts chats as any. Moved to a fresh session (a handoff):
  // the tab is replaced by the new one's mirror, so the phone stays in the Super chat. A read that
  // only lacks it (a restart): kept, never the empty Chat page while the Super comes back.
  const deviceRows = windowChrome.deviceChats.rows;
  const deviceAnswered = windowChrome.deviceChats.liveAnswered;
  const deviceParked = windowChrome.deviceChats.parked;
  useEffect(() => {
    if (!isMacPhoneSurface() || !deviceAnswered) return;
    const held = new Set(sessionList.flatMap((m) => [sessions.current.get(m.id)?.claudeId ?? m.claudeId].filter((x): x is string => !!x)));
    for (const m of sessionList) {
      const live = sessions.current.get(m.id);
      const cid = live?.claudeId ?? m.claudeId;
      if (!cid || !isSuperMirrorId(cid) || live?.status === 'open') continue;
      // A member's mirror the phone opened (live-chats lists no member as a Super row): its own
      // watcher below closes it when the Mac does not take it.
      if (memberMirrorsRef.current.has(cid)) {
        // A member's mirror the Mac turned away: its tab goes, its conversation (parked words,
        // pins, drafts) stays with the member, whose row opens it again. Never while it wakes.
        if (live?.status !== 'closed' || wakingMirrorsRef.current.has(cid)) continue;
        dropMemberMirrorTab(cid);
        continue;
      } else {
        const act = mirrorSweep({ cid, vault: vault ?? '', rows: deviceRows, parked: deviceParked ?? new Set(), heldIds: held });
        if (act === 'keep') {
          const row = deviceRows.find((r): r is Extract<HomeRow, { kind: 'super' }> => r.kind === 'super' && r.row.conversationId.toLowerCase() === cid.toLowerCase());
          if (live?.kind === 'chat' && live.status === 'connecting' && row) {
            // The Super is back (its row live): the mirror joins now, not on its 30 s backoff.
            if (row.row.live) (live as ChatSession).reconnectSoon();
            // Its process ended under the open chat (a crash, a reap): the phone starts it ONCE, as a
            // tap would; after that the chat says it is not running, with a Start tap. Never a
            // Starting line with nothing starting it, nor a phone that keeps it alive for ever.
            else if (!mirrorWakeOf(cid)) {
              if (!autoWokeRef.current.has(cid)) { autoWokeRef.current.add(cid); wakePhoneSuper(cid); }
              else setMirrorWake(cid, { state: 'closed', retry: () => wakePhoneSuper(cid) });
            }
          }
          continue;
        }
        if (act !== 'close') {
          // The owner's unsent words follow the Super into its new conversation.
          const draft = live?.kind === 'chat' ? (live as ChatSession).getModel().draft : '';
          closeSessionById(m.id);
          if (draft.trim() && vault) clearDraft(vault, cid);
          held.add(act.replace.conversationId);
          openSuperOnPhone(act.replace);
          if (draft.trim()) {
            const nm = sessionListRef.current.find((x) => x.claudeId === act.replace.conversationId);
            if (nm) sessions.current.get(nm.id)?.sendText(draft);
          }
          if (!act.replace.live) wakePhoneSuper(act.replace.conversationId);
          continue;
        }
      }
      // The owner's unsent words go with the tab into a fresh chat: its own composer is shut.
      const draft = live?.kind === 'chat' ? (live as ChatSession).getModel().draft : '';
      closeSessionById(m.id);
      if (draft.trim()) {
        // Its kept copy under the old id would be orphaned.
        if (vault) clearDraft(vault, cid);
        const id = addSession(claudeKind);
        if (id) sessions.current.get(id)?.sendText(draft);
      }
    }
  }, [deviceRows, deviceAnswered, deviceParked, sessionList, closeSessionById, addSession, claudeKind, vault, openSuperOnPhone, wakePhoneSuper, dropMemberMirrorTab]);
  // The member mirror's first attach: kept once it opens; closed (and the read-only view shown)
  // when the Mac refuses it or it has not opened within PHONE_MIRROR_WAIT_MS.
  useEffect(() => {
    if (!phoneMirror) return undefined;
    const check = () => {
      const meta = sessionListRef.current.find((m) => m.claudeId === phoneMirror.session);
      const live = meta ? sessions.current.get(meta.id) : undefined;
      const verdict = memberMirrorVerdict(live?.status, Date.now() - phoneMirror.at, wakingMirrorsRef.current.has(phoneMirror.session));
      if (verdict === 'wait') return false;
      if (verdict === 'fall-back') {
        if (meta) dropMemberMirrorTab(phoneMirror.session); else memberMirrorsRef.current.delete(phoneMirror.session);
        setPhoneMirror((cur) => (cur === phoneMirror ? null : cur));
      }
      return true;
    };
    if (check()) return undefined;
    const tick = window.setInterval(() => { if (check()) window.clearInterval(tick); }, 500);
    return () => window.clearInterval(tick);
  }, [phoneMirror, dropMemberMirrorTab]);
  // After that first attach: its idle process may end under the open chat. The Mac refuses the
  // reconnects then, so the phone starts it once, and later offers Start (`lostMirrorStep`). Only
  // while the Mac answers: a lost link heals by the reconnect alone.
  useEffect(() => {
    if (!phoneMirror) return undefined;
    const { slug, session } = phoneMirror;
    const statusNow = () => {
      const meta = sessionListRef.current.find((m) => m.claudeId === session);
      return meta ? sessions.current.get(meta.id)?.status : undefined;
    };
    let opened = false;
    let downAt = 0;
    let asking = false;
    let gone = false;
    const step = () => lostMirrorStep({
      status: statusNow(), downMs: Date.now() - downAt, graceMs: RECONNECT_CHIP_DELAY_MS,
      saying: !!mirrorWakeOf(session) || wakingMirrorsRef.current.has(session), woke: autoWokeRef.current.has(session),
    });
    const tick = window.setInterval(() => {
      const status = statusNow();
      if (status === 'open') opened = true;
      // Time out of sight is not time down: a return first gets its ordinary reconnect.
      if (status !== 'connecting' || document.visibilityState === 'hidden') { downAt = 0; return; }
      if (!downAt) downAt = Date.now();
      if (!opened || asking || step() === 'wait') return;
      asking = true;
      void macAnswers().then((ok) => {
        asking = false;
        if (!ok || gone || !downAt) return;
        const act = step();
        const wake = () => wakePhoneSuper(session, memberSuperId(slug));
        if (act === 'wake') { autoWokeRef.current.add(session); wake(); } else if (act === 'offer') setMirrorWake(session, { state: 'closed', retry: wake });
      });
    }, 1000);
    return () => { gone = true; window.clearInterval(tick); };
  }, [phoneMirror, wakePhoneSuper]);
  const phoneToastEl = phoneChatOn ? <PhoneWaitingToast row={phoneChatNav.toast} onOpen={phoneChatNav.openToast} /> : null;
  // Collapsed dock rows — one chip per session, in roster order. Never the Super Agent (it is
  // not a tab; its queue speaks through the hand-over button's dot and the queue head).
  const dockRows: SessionRow[] = sessionList.filter((meta) => !isSuperSession(meta, superState?.session)).map((meta) => {
    const s = sessions.current.get(meta.id);
    return {
      id: meta.id,
      title: meta.title,
      kind: meta.kind,
      info: withParkedLabel(deriveSessionStatus({ dormant: meta.dormant, status: s?.status, busy: s?.busy, asking: s?.asking, agentsWorking: agentsWorkingOf(s) }), meta),
      attention: !meta.dormant && !!s?.attention,
      claudeId: s?.claudeId,
      // The ROSTER's mode, not the live session's: a mode switch respawns the process and
      // writes the new mode onto the meta (`chatChangeModeFor`), and the meta is also what
      // survives a relaunch — so a dormant Develop tab is still at the anvil when it reopens.
      mode: meta.mode,
      ...(marked.has(meta.claudeId) ? { superChild: true } : {}),
    };
  });
  /*
   * ── This project's chip, published to the window chrome ──────────────────────────
   *
   * The dock already knows everything a chip needs — how many conversations are alive, the
   * worst state among them, whether any is blocked on an answer — and it knows it for a
   * project the user may not be looking at. `rollupProject` reduces those rows to the three
   * scalars the strip draws from.
   *
   * NOT PUBLISHED PER RENDER. `dockRows` is rebuilt every render, and this surface re-renders
   * on every status flip the PTY produces — several a second while a turn is streaming. The
   * dependency array below IS the shallow compare: four primitives, so the effect runs only
   * when one of them genuinely changed, and a chip that has nothing new to say never reaches
   * the chrome at all. (The chrome bails out a second time on the same four fields; both ends
   * matter, because this one keeps the event off the bus and that one keeps the re-render out
   * of every other chip.)
   *
   * `alive` rides along even though nothing here renders it — it's the ceiling's eviction
   * signal (a live shell with no chat still has `live: 0`, and reading THAT as idle is what
   * killed a running PTY before T18 split the two apart). Dropping it from the dependency
   * array would let a shell open or close without the chrome ever hearing about it, because
   * `worst`/`live`/`waiting` can all sit unchanged while `alive` moves — the exact staleness
   * the ceiling rule cannot tolerate.
   */
  // Handed over, the marked children never bounce the chip; only the queue head the OWNER must
  // answer (a permission, an escalation, the Super Agent's own question) does (plan-r7 D16), and
  // it reads as a question like any chat's: magenta, nudging, until answered (owner, 2026-10-22).
  const superHead = superState?.enabled ? queueHead(superState) : null;
  const rollup: ProjectRollup = rollupProject(dockRows, { superQueueHead: superHead ? { asker: superHead.sessionId } : false });
  // …and in the folded dock: the Super Agent is no tab, so its question gets a chip of its own
  // (a child's question already has the child's chip). Opening it opens the stage.
  // Its head is what waits THROUGH the Super (superQueueHead): a member's question from his own
  // talk with it opens the member, never a stage with no card for it.
  const superChipHead = superState?.enabled ? superQueueHead(superState) : null;
  const superAskRow: SessionRow | null = superChipHead && !dockRows.some((r) => r.claudeId === superChipHead.sessionId)
    ? { id: SUPER_ASK_ROW, title: t('super.centre.name'), kind: 'chat', info: { kind: 'asking', label: 'needs you', mood: 'asking' }, attention: false, mode: 'super', pinned: true }
    : null;
  const dockShown = superAskRow ? [superAskRow, ...dockRows] : dockRows;
  const {
    worst: rollupWorst, live: rollupLive, waiting: rollupWaiting, alive: rollupAlive,
    asking: rollupAsking, working: rollupWorking, idle: rollupIdle, flagged: rollupFlagged,
  } = rollup;
  useEffect(() => {
    emitInstance<ProjectRollup>(bus, PROJECT_ROLLUP_EVENT, {
      worst: rollupWorst, live: rollupLive, waiting: rollupWaiting, alive: rollupAlive,
      asking: rollupAsking, working: rollupWorking, idle: rollupIdle, flagged: rollupFlagged,
    });
  }, [
    bus, rollupWorst, rollupLive, rollupWaiting, rollupAlive,
    // The three bubble counts are in the array for the same reason `alive` is: they can move
    // while every other field holds still. One chat finishing its turn as another starts one
    // leaves worst/live/waiting/alive all unchanged and only shifts a count from `working` to
    // `idle` and back — a chip whose bubbles never updated would be the visible symptom.
    rollupAsking, rollupWorking, rollupIdle,
    // `flagged` moves on its own too — focusing a session clears its attention flag without
    // touching its live status, so every other field here can sit still while the chip's dot
    // needs to go out.
    rollupFlagged,
  ]);

  // …and each chat window's own ring and count for the drawer's window rows (D8). Every row a
  // window holds, a minimized one with the window it was minimized in.
  // Only the owner's chats count there: the rollup above stays whole, because the project's
  // live-session ceiling reads it, and a running child must never make a project look idle.
  const ownerRows = windowed ? dockRows.filter((r) => inChatWindow(sessionList.find((m) => m.id === r.id) ?? {})) : dockRows;
  // No queue head here: the Super row carries a question; a child's would count as a chat.
  const shownRollup = rollupProject(ownerRows);
  const shownFacts = { live: shownRollup.live, asking: shownRollup.asking, working: shownRollup.working, flagged: shownRollup.flagged };
  const windowRows = rowsByWindow(chatWindows, ownerRows, (id) => sessionList.find((m) => m.id === id)?.claudeId);
  /** An empty window is about to take a chat: a name the owner gave it goes. Only once the roster
   *  is known — before that every window reads empty — and only in the windowed shell. */
  const freshenWindowNow = (id: string) => {
    if (!windowed || !rosterKnown || windowRows.get(id)?.length) return;
    const next = reuseWindow(chatWindowsRef.current, id, tRef.current('shell.windows.newName'));
    if (next === chatWindowsRef.current) return;
    windowsKnownRef.current = true;
    chatWindowsRef.current = next;
    setChatWindows(next);
  };
  freshenShownIfEmptyRef.current = () => freshenWindowNow(chatWindowsRef.current.activeId);
  // A History pick (any entry: the window's History, this surface's own picker), from the Super
  // stage or a chat window alike: the chat opens in its OWN window and the chat area comes
  // forward. It never joins a window already holding chats (owner 2026-11-03). A tab already
  // holding it is brought forward instead; a Super session keeps its own door.
  openPickedPastRef.current = (past) => {
    const st = superStateRef.current;
    const meta = sessionListRef.current.find((m) => m.claudeId === past.id);
    const superOwned = past.id === st?.session || sessionHome(meta ?? { claudeId: past.id }, superOwnedRef.current, st?.session) === 'super';
    if (!windowed || isMobile || isMacPhoneSurface() || superOwned) { resumePastSession(past); return; }
    setHistoryOpen(false);
    setSuperPeek(null);
    setSuperView('panes');
    setExpanded(true);
    const plan = historyPickPlan(chatWindowsRef.current, !!meta, (id) => windowRows.get(id)?.length ?? 0);
    // A new chat in an empty window is no kin of the one it held before.
    if (plan.kind === 'here') freshenWindowNow(chatWindowsRef.current.activeId);
    if (plan.kind === 'focus' || plan.kind === 'here') { resumePastSession(past); return; }
    if (!admitTab()) return;
    if (plan.kind === 'reuse') {
      freshenWindowNow(plan.windowId);
      showWindow(plan.windowId);
    } else {
      const cur = chatWindowsRef.current;
      const r = addWindow(cur, freshWindowName(cur.list, tRef.current('shell.windows.newName')), { panes: panesRef.current, activePaneId: activePaneIdRef.current }, sessionListRef.current);
      windowsKnownRef.current = true;
      chatWindowsRef.current = r.state;
      panesRef.current = [];
      activePaneIdRef.current = '';
      setChatWindows(r.state);
      setPanes([]);
      setActivePaneId('');
    }
    // Resumed once the new window's panes are the ones on screen: a resume in this tick would
    // still read the old window's panes and land there.
    setPickIntoWindow({ past, nonce: Date.now() });
  };
  const standAloneNow = (sid: string) => {
    const next = standAlone(chatWindowsRef.current, { panes: panesRef.current, activePaneId: activePaneIdRef.current }, sessionListRef.current, sid, tRef.current('shell.windows.newName'), nextPaneId);
    if (next) putLive(next);
  };
  const windowFacts: WindowFact[] = chatWindows.list.map((w) => {
    const rows = windowRows.get(w.id) ?? [];
    const r = rollupProject(rows);
    return { id: w.id, name: w.name, working: r.working, asking: r.asking, flagged: r.flagged, other: Math.max(0, r.live - r.working - r.asking), tabs: rows.length };
  });
  // The member whose stage the chat area shows (the drawer marks its row, not main's).
  const peekMember = superView === 'super' ? memberOf(activeSuperId) : null;
  // This window holds the children's chats, so it can say which ones truly run; a device shell
  // has no chats of its own and reads the record.
  const superMarks = superRowMarks(mainSuperState, windowed ? childLiveKind : undefined);
  // …and each of the owner's chats by name, in its window, for the drawer's chat rows (W1). The
  // phone stack's tab shape, so the tunnel reads the same rows.
  const chatWindowOf = new Map<string, string>();
  for (const [wid, rows] of windowRows) for (const r of rows) chatWindowOf.set(r.id, wid);
  const chatFacts: DrawerChatFact[] = ownerRows.flatMap((r) => {
    const windowId = chatWindowOf.get(r.id);
    if (!windowId) return [];
    return [{
      id: r.id, paneId: panes.find((p) => p.tabs.includes(r.id))?.id ?? '', title: r.title, info: r.info, attention: r.attention,
      claudeId: sessions.current.get(r.id)?.claudeId || claudeIdOf.get(r.id), altClaudeId: claudeIdOf.get(r.id), windowId,
      ...(metaById.get(r.id)?.kind === 'shell' ? { shell: true as const } : {}),
    }];
  });
  const activeChatId = activePane?.active;
  // Main's record is the one list of what is his: a member's mirrors and routines there are its
  // side-menu count, even when the member's own summary says nothing (a refusal, a stalled job).
  const memberWaits = memberWaitCounts(mainSuperState?.enabled ? mainSuperState.queue : []);
  const windowFactsKey = JSON.stringify([chatWindows.activeId, windowFacts, shownFacts, peekMember, superMarks, arriving, rosterKnown, chatFacts, activeChatId, memberWaits, !!caps?.embeddedTerminal]);
  useEffect(() => {
    emitInstance<DrawerSurfaceWithWaits>(bus, DRAWER_SURFACE_EVENT, {
      // Unread, the record says nothing yet: the side menu must not call the Super off.
      ...(superKnown ? { superOn } : {}), superSelected: (superSelected || arriving === 'super') && !peekMember,
      // Before the roster is restored every window reads empty: the drawer must not believe it.
      ...(rosterKnown ? { windows: windowFacts, activeWindowId: chatWindows.activeId, chats: chatFacts } : {}),
      ...(rosterKnown && activeChatId ? { activeChatId } : {}),
      ...(windowed && caps?.embeddedTerminal ? { terminal: true as const } : {}),
      shown: shownFacts, ...(peekMember ? { member: peekMember } : {}), superMarks,
      memberWaits,
    });
    // The facts are read through their key: a rebuilt array with the same rows sends nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bus, superOn, superKnown, superSelected, windowFactsKey]);

  // The door History and links walk through (`resumePastSession`): the new shell's desktop only.
  openInSuperWindowRef.current = (past) => {
    if (!windowed || isMobile || isMacPhoneSurface()) return false;
    const st = superStateRef.current;
    const meta = sessionListRef.current.find((m) => m.claudeId === past.id);
    if (sessionHome(meta ?? { claudeId: past.id }, superOwnedRef.current, st?.session) !== 'super') return false;
    // Off, a pick only reads: it never starts the Super Agent.
    const landing = st?.enabled ? superLanding(past.id, st) : 'transcript';
    if (st?.enabled) setSuperView('super');
    if (landing === 'card') { setSuperPeek(null); dockShowChild(past.id); }
    else if (landing === 'transcript') setSuperPeek({ kind: 'transcript', claudeId: past.id, title: meta?.title || (st && hasOwnKey(st.children, past.id) ? st.children[past.id].brief : '') || past.title || t('super.centre.name') });
    else setSuperPeek(null);
    return true;
  };
  // New shell: a pill opened from a chat window's last view still needs the stage's slots.
  const showStageForDockRef = useRef(() => {});
  showStageForDockRef.current = () => { if (windowed) setSuperView('super'); };

  // ── The Super dock's pill, rows and gestures (owner 2026-10-25) ──
  // Sessions that ask but are not the Super's (an unadopted chat, a terminal): they light the
  // pill and show in its window as today's dock tiles (plan S4).
  const dockAskingRows = mainDockOn && !windowed ? dockRows.filter((r) => !r.superChild && r.info.kind === 'asking') : [];
  // The pill is main's whatever the window shows (plan tahta-uye-sohbet M3).
  const superDockPillModel = superDockPill({
    on: mainDockOn,
    known: superKnown,
    state: mainSuperState,
    liveStatus: (sid) => { const cs = chatByClaudeId(sid); return cs ? chatStatus(cs).kind : null; },
    otherAsking: dockAskingRows.length > 0,
    superAttention: !!mainChatSession?.attention,
  });
  /** The newest request to show a member in the dock; every gesture that asks for main bumps it,
   *  so a member open still on its way never takes the window back (M2). */
  const dockShowSeq = useRef(0);
  /** A gesture that asks for the Super: the window shows main again (Decision 3). Off the Chat screen only. */
  const dockMainBack = () => {
    ++dockShowSeq.current;
    if (expanded) return;
    if (dockMemberHoldRef.current !== null) setDockMemberHold(null);
    if (activeSuperIdRef.current !== MAIN_SUPER) setActiveSuperId(MAIN_SUPER);
  };
  // The page the corner sits on lifts it above the page's own bottom control.
  const dockLift = superDockLift(pageCtx as { page: string; board?: string } | null);
  // The pill, a page's "show Super" and a drop on the pill open the window on MAIN (Decision 3).
  const openSuperDock = () => {
    dockMainBack();
    showStageForDockRef.current();
    const rec = readSuperRecord(vault, MAIN_SUPER);
    if (rec?.enabled && rec.session && !mainChatSession) ensureSuperSession(rec.session, MAIN_SUPER);
    mainChatSession?.clearAttention();
    setSuperDockOpen(true);
    // The caret in the Composer once the chat has landed in the dock's slot.
    requestAnimationFrame(() => requestAnimationFrame(() => superChatRef.current?.focus()));
  };
  /** The window on a member whose record and chat this window holds (a page's send, its mark). */
  const showMemberInDock = (superId: SuperId) => {
    if (expanded) return;
    showStageForDockRef.current();
    setDockMemberHold(superId);
    setActiveSuperId(superId);
    setSuperDockOpen(true);
  };
  const minimizeSuperDock = () => {
    dockMainBack();
    setSuperDockOpen(false);
    requestAnimationFrame(() => superDockPillRef.current?.focus());
  };
  // Büyüt: the Chat screen directly, the Super chat in the stage centre (owner D2).
  const expandSuperDock = () => { setSuperDockOpen(false); setExpanded(true); };
  // A row of the window: today's dock tile handler, as is (plan T3).
  const openDockRow = (id: string) => { setExpanded(true); if (minimizedIds.includes(id)) restoreMinimized(id); else focusSession(id); };
  // The band's child: the stage opens and shows it beside the agenda, once the stage can (T2).
  const showChildSeq = useRef(0);
  const dockShowChild = useCallback((sid: string) => {
    setSuperDockOpen(false);
    setExpanded(true);
    const seq = ++showChildSeq.current;
    const started = Date.now();
    const tick = () => {
      if (seq !== showChildSeq.current) return;
      const stage = stageShowChild.current;
      const st = superStateRef.current;
      if (stage?.ready && st?.containers.some((c) => c.kind === 'chat' && c.ref === sid)) { stage.show(sid); return; }
      if (Date.now() - started < 1500) window.setTimeout(tick, 50);
    };
    window.setTimeout(tick, 50);
  }, []);
  // While the window is open, its chat is looked at: nothing it says is news.
  const superAttentionNow = !!superChatSession?.attention;
  useEffect(() => { if (dockOpen && superAttentionNow) superChatRef.current?.clearAttention(); }, [dockOpen, superAttentionNow]);

  // ── File drop on the Super dock (owner 2026-10-29: "drag and drop must work wherever the
  // Super Agent is open") ── The dock (its window and its pill) is a SIBLING of the surface host,
  // so the host's drop listener below never sees a file dropped on it, and the page under it (a
  // whiteboard, a board) took the drop or the web view threw it away. Window-level and in the
  // CAPTURE phase, so no page handler runs first; only a drop whose target is inside the dock is
  // taken, everything else passes untouched. A drop on the pill opens the window and attaches
  // there once the Super session has landed.
  const openSuperDockRef = useRef(openSuperDock);
  openSuperDockRef.current = openSuperDock;

  // ── A page writes to THIS project's Super (the board writing field, owner 2026-11-11):
  // answered in the same tick, accepted only when the write itself went out (superPageBridge.ts).
  // Always MAIN's chat, gated by main's own state, whatever the window shows (plan tahta-uye-sohbet
  // M3); an accepted send shows main in the window again.
  useInstanceEvent<SuperPageSendDetail>(SUPER_PAGE_SEND_EVENT, (detail) => {
    answerPageSend(detail, { on: mainDockOn, session: mainChatSession, write: (text) => sendToSuper(mainChatSession, text) });
    // A board comments send asks to leave the window as it is (tahta-yorum-ajana C6).
    if (detail?.accepted && detail.show !== false) dockMainBack();
  });
  useInstanceEvent(SUPER_PAGE_OPEN_EVENT, () => { if (mainDockOn) openSuperDockRef.current(); });

  // ── A page writes to an AI Team member's OWN chat (plan tahta-uye-sohbet M1/M2): its words go
  // in as his message, exactly as typed on the member's stage. The member's chat is opened (born
  // if it has none) and shown in the dock window; at most one write, settled exactly once.
  const membersOnRef = useRef(membersOn);
  membersOnRef.current = membersOn;
  /** One open per member in flight: a second send awaits the first's. */
  const memberOpensRef = useRef<Map<string, Promise<Awaited<ReturnType<typeof openMemberSuper>>>>>(new Map());
  /** Every pending write's cancel: an unmount or members going off settles them. */
  const memberWritesRef = useRef<Set<(reason: MemberSendRefusal) => void>>(new Set());
  useEffect(() => {
    if (membersOn) return;
    for (const cancel of [...memberWritesRef.current]) cancel('unavailable');
  }, [membersOn]);
  useEffect(() => () => {
    for (const cancel of [...memberWritesRef.current]) cancel('unavailable');
  }, []);
  const answerMemberSendRef = useRef<(detail: SuperPageMemberDetail) => Promise<void>>(async () => {});
  answerMemberSendRef.current = async (detail) => {
    const { member: slug, text } = detail;
    if (!membersOnRef.current || superPaneGoneRef.current) { detail.settle({ accepted: false, reason: 'unavailable' }); return; }
    const sid = memberSuperId(slug);
    // The window follows only the newest show request (a later send, or any gesture asking for main).
    // A board comments send (`show: false`, tahta-yorum-ajana C6) leaves the window alone and
    // never takes the newest show request from another send.
    const show = detail.show !== false;
    const seq = show ? ++dockShowSeq.current : -1;
    let opening = memberOpensRef.current.get(slug);
    if (!opening) {
      opening = openMemberSuper(scopedApi, slug).finally(() => memberOpensRef.current.delete(slug));
      memberOpensRef.current.set(slug, opening);
    }
    const r = await opening;
    if (!membersOnRef.current || superPaneGoneRef.current) { detail.settle({ accepted: false, reason: 'unavailable' }); return; }
    if (!r.ok) { detail.settle({ accepted: false, reason: memberOpenRefusal(r) ?? 'unreachable' }); return; }
    const state = r.state ?? await fetchSuperState(scopedApi, sid);
    if (!state) { detail.settle({ accepted: false, reason: 'unreachable' }); return; }
    setSuperRecordFor(sid, state);
    if (r.born) memberFreshRef.current.add(r.session);
    const cs = ensureSuperSession(r.session, sid);
    // Already open (a second send, a warm member): the fresh mark was not used.
    memberFreshRef.current.delete(r.session);
    if (!cs) { detail.settle({ accepted: false, reason: 'unavailable' }); return; }
    // The window shows the member: only the newest request, never on the Chat screen; a stale or
    // skipped show never cancels the write.
    if (show && seq === dockShowSeq.current) showMemberInDockRef.current(sid);
    writeTracked(memberWritesRef.current, cs, text, (words) => sendToSuper(cs, words), detail.settle);
  };
  useInstanceEvent<SuperPageMemberDetail>(SUPER_PAGE_MEMBER_EVENT, (detail) => {
    if (!detail || detail.taken || typeof detail.member !== 'string' || typeof detail.text !== 'string') return;
    detail.taken = true;
    // Anything thrown on the way still answers (settle runs once): his words come back.
    void answerMemberSendRef.current(detail).catch(() => detail.settle({ accepted: false, reason: 'unavailable' }));
  });
  const showMemberInDockRef = useRef(showMemberInDock);
  showMemberInDockRef.current = showMemberInDock;
  // The board's face mark: the member's chat again, when this window holds it live.
  useInstanceEvent<{ member: string }>(SUPER_PAGE_MEMBER_SHOW_EVENT, (detail) => {
    if (!membersOn || !detail || typeof detail.member !== 'string') return;
    const sid = memberSuperId(detail.member);
    const rec = readSuperRecord(vault, sid);
    if (!rec?.enabled || !rec.session || !chatByClaudeId(rec.session)) return;
    ++dockShowSeq.current;
    showMemberInDock(sid);
  });
  // What the field reads: the pill's state for its mark, and the Super's turn and jobs for its
  // "working" marks: MAIN's (M3); plus each member chat this window holds, for the member marks.
  // Withdrawn when the surface goes.
  const presenceChildrenOf = (rec: SuperStateView | null | undefined) => (rec
    ? Object.values(rec.children).map((c) => ({
      ...(c.origin ? { origin: c.origin } : {}),
      live: !c.endedAt && c.row !== 'done' && c.row !== 'gone' && c.row !== 'stuck',
    }))
    : []);
  const presenceMembers: Record<string, { connected: boolean; busy: boolean; children: ReturnType<typeof presenceChildrenOf> }> = {};
  for (const r of vaultSupers) {
    const slug = memberOf(r.superId);
    if (!slug || !r.record?.enabled || !r.record.session) continue;
    const cs = chatByClaudeId(r.record.session);
    presenceMembers[slug] = { connected: cs?.status === 'open', busy: !!cs?.busy, children: presenceChildrenOf(r.record) };
  }
  const dockMember = dockOpen && activeSuperId !== MAIN_SUPER ? memberOf(activeSuperId) : null;
  /** The open window shows a member's chat (a drop on it goes there, never to main). */
  const dockMemberShownRef = useRef(false);
  dockMemberShownRef.current = dockMember !== null;
  useEffect(() => {
    publishSuperPresence(bus, {
      on: mainDockOn && !!superDockPillModel,
      connected: mainChatSession?.status === 'open',
      busy: !!mainChatSession?.busy,
      mark: superDockPillModel,
      dockOpen,
      children: presenceChildrenOf(mainSuperState),
      membersOn,
      dockMember,
      members: presenceMembers,
    });
  });
  useEffect(() => () => publishSuperPresence(bus, null), [bus]);
  // A board in its own window asks this project's Super through the relay (superWindowRelay.ts).
  useEffect(() => (vault ? hostSuperRelay(bus, vault) : undefined), [bus, vault]);
  // A ready whiteboard: the corner pill rises clear of the board's writing field (its painted
  // box, published by the field; task tahtada-ajanla-calisma C3). Re-read on a window resize.
  const fieldBox = useFieldBox(bus);
  const [viewportSize, setViewportSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // The pill's own width when drawn, else its widest (the Others pill's max-width).
  // An open comments column pushes the pill left (SuperDock.css, `--dc-right-column` + 16 px).
  const rightColumn = dockLift === 'board' && typeof document !== 'undefined'
    ? parseFloat(document.documentElement.style.getPropertyValue('--dc-right-column')) || 0
    : 0;
  const boardLift = dockLift === 'board'
    ? boardPillLift(fieldBox, viewportSize, superDockPillRef.current?.getBoundingClientRect().width || 232, 20, undefined, Math.max(20, rightColumn + 16))
    : 0;
  const superDropReady = !!started && !!(caps?.embeddedTerminal || (caps?.claudeCli && agentSettings.chatView));
  useEffect(() => {
    if (!dockOn || !superDropReady) return;
    const inDock = (e: DragEvent) => e.target instanceof Element && !!e.target.closest('[data-testid="super-dock"]');
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e) || !inDock(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    let cancelled = false;
    const onDrop = (e: DragEvent) => {
      if (!inDock(e)) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      // The files go to the chat the window shows (plan tahta-uye-sohbet, end review r1): a window
      // open on a member keeps it and takes them there; else the window opens on main and they go
      // to MAIN's chat, read by main's own id (the active super moves only on the next render).
      const onMember = dockMemberShownRef.current;
      if (!onMember) openSuperDockRef.current();
      // The session may still be spawning (a dock opened for the first time): wait for it.
      const t0 = Date.now();
      const deliver = () => {
        if (cancelled) return;
        const sid = onMember ? superSidRef.current : mainSidRef.current;
        if (sid && sessions.current.get(sid)) { void deliverDrops(files, sid); return; }
        if (Date.now() - t0 < 5000) window.setTimeout(deliver, 50);
      };
      deliver();
    };
    window.addEventListener('dragover', onOver, true);
    window.addEventListener('drop', onDrop, true);
    return () => {
      cancelled = true;
      window.removeEventListener('dragover', onOver, true);
      window.removeEventListener('drop', onDrop, true);
    };
  }, [dockOn, superDropReady, deliverDrops]);

  // Rows for the corner dock that floats over the EXPANDED overlay — only the sessions the
  // user minimized out of the panes (in minimize order). Empty → no corner dock shown. New shell:
  // only the window on screen's own chips, and none over the Super's stage (it is no chat window).
  const minimizedRows: SessionRow[] = minimizedIds
    .map((id) => ownerRows.find((r) => r.id === id))
    .filter((r): r is SessionRow => !!r)
    .filter((r) => {
      if (!windowed) return true;
      if (handedOver || arriving) return false;
      const key = sessionList.find((m) => m.id === r.id)?.claudeId;
      return !key || windowOfTab(chatWindows, key) === chatWindows.activeId;
    });

  // Every LIVE chat session — portaled into its own detached container below,
  // unconditionally (not gated on
  // minimized/expanded): the container itself is homed/garaged by the layout effect exactly
  // like a terminal's xterm container, so ChatPane never unmounts while its session lives
  // (see ChatPane.tsx's composer-draft note for why that matters).
  const chatPanes: ChatSession[] = sessionList
    .filter((m) => transportKind(m) === 'chat' && !m.dormant)
    .map((m) => sessions.current.get(m.id))
    .filter((s): s is ChatSession => !!s && s.kind === 'chat');

  // ── Body ──────────────────────────────────────────────────────────────────────
  // The panes (and therefore the header's tab strip) are live only in this exact state —
  // one const so the header and the body branch below can never disagree about it.
  // The Super's kept conversation, held until the server confirms its record (`heldSession`),
  // counts as started: the stage it stands on draws before any chat of this window exists.
  const panesLive = !!caps && caps.desktop && (started || !!heldSession)
    && (caps.embeddedTerminal || (caps.claudeCli && agentSettings.chatView));
  // The Super Agent's ONE button (owner decision 9), a tab pinned at the START of the chat tabs
  // (owner pick 2026-10-29): hand over every open chat, or take it back. Chat screen only (the
  // agent is a chat), desktop only, on for everyone (no Settings switch). Take back never hides.
  // New shell: never in a chat window, and the stage has no take-back. The drawer's Super Agent
  // row is the one way in.
  const superTab = !windowed && panesLive && (handedOver || (chatMode && !readDeviceShell())) ? (
    <HandoverButton
      handedOver={handedOver}
      busy={superBusy || superMotion === 'running'}
      queueDot={!handedOver && ownerQueueCount(superState) > 0}
      onClick={onHandoverButton}
      remote={remoteDesktop}
    />
  ) : null;
  // ── The phone's Chat page with no chat on it ──
  // One line and one button, never the desktop setup screen. A project handed over to its Super
  // Agent starts chats like any other; its Super chat sits beside the button and always opens it:
  // a Super the Mac runs no process for is started from the phone (owner 2026-12-05: "Kapalı
  // superi açamıyor"), never a button that looks dead.
  const phoneSuperRow = windowChrome.deviceChats.rows.find((r): r is Extract<HomeRow, { kind: 'super' }> => r.kind === 'super' && r.vault === vault);
  const phoneEmpty = (
    <div className="mchat-empty" data-testid="chat-empty">
      <p className="mchat-empty-line">{canSpawn ? t('shell.windows.empty') : t('shell.windows.emptyBlocked')}</p>
      {canSpawn && (
        <button type="button" className="chat-btn primary" data-testid="chat-empty-new" onClick={() => addSession(claudeKind)}>
          {t('shell.chat.new')}
        </button>
      )}
      {phoneSuperRow && (
        <button
          type="button"
          className="chat-btn"
          data-testid="chat-empty-super"
          data-live={phoneSuperRow.row.live ? '1' : '0'}
          onClick={() => { if (vault) windowChrome.openChatRow(vault, phoneSuperRow); }}
        >
          {superAgentName(vault)}
        </button>
      )}
    </div>
  );
  /** A Super chat's composer line: main's as before, a member's "<name> ne yapsın?". */
  // The main Super stage's empty state (plan ilk-acilis C13, v2-03j): the project's question,
  // the gem in place of ">_" (owner 2026-11-20), three chips. ONE object per vault and language.
  // The first-read offer (C17): GET only asks whether it is up; POST goes out ONLY from the
  // Start reading click (S6) or once from the onboarding landing (Next work N5, after a GET says
  // the offer is up), never on mount, reconnect or a timer.
  const [firstReadPending, setFirstReadPending] = useState(false);
  const [firstReadOut, setFirstReadOut] = useState(false);
  const [firstReadRefused, setFirstReadRefused] = useState<string | null>(null);
  const [firstReadStarted, setFirstReadStarted] = useState(false);
  // A start shown here belongs to its project: only a project change clears it (a canSpawn
  // flicker or a new api object must not drop "Reading started" back to the default).
  useEffect(() => { setFirstReadStarted(false); }, [vault]);
  useEffect(() => {
    setFirstReadPending(false); setFirstReadRefused(null);
    // The Global team's window has no main Super, so no first read to offer (C6). Nor does a
    // device over Mac mode at any width: starting a Super is the Mac's, and the route is not the
    // phone's (a computer over the tunnel asked it and was refused).
    if (!vault || isMobile || isMacPhoneSurface() || !canSpawn || memberOnly !== null) return undefined;
    let live = true;
    // Only the app's own window holds the owner key the route asks for; a browser tab would be
    // refused (a 403 on every project load), so it does not ask.
    void ownerKey().then((key) => {
      if (!key || !live) return;
      scopedApi.ownerGet<{ pending?: boolean }>('/super/first-read')
        .then((r) => { if (live) setFirstReadPending(r?.pending === true); })
        .catch(() => undefined);
    });
    return () => { live = false; };
  }, [vault, isMobile, canSpawn, scopedApi, memberOnly]);
  const firstReadLive = useMemo(() => Object.values(mainSuperState?.children ?? {}).some((c) =>
    c.firstRead === true && c.endedAt === undefined && (c.row === 'working' || c.row === 'asking' || c.row === 'waiting')),
  [mainSuperState?.children]);
  // Started here and then seen running: once it stops running the line goes back to today's.
  const firstReadSeenLive = useRef(false);
  useEffect(() => {
    if (firstReadLive) firstReadSeenLive.current = true;
    else if (firstReadSeenLive.current) { firstReadSeenLive.current = false; setFirstReadStarted(false); }
  }, [firstReadLive]);
  // "Reading started" with no child seen yet (a start the window answered late): ask again now
  // and then. No claim and no start in flight means it never opened: the offer comes back.
  useEffect(() => {
    if (!vault || !firstReadStarted || firstReadLive || firstReadSeenLive.current) return undefined;
    let live = true;
    const timer = setInterval(() => {
      scopedApi.ownerGet<{ pending?: boolean; starting?: boolean }>('/super/first-read')
        .then((r) => {
          if (!live || firstReadSeenLive.current || r?.pending !== true || r.starting === true) return;
          setFirstReadStarted(false);
          setFirstReadPending(true);
        })
        .catch(() => undefined);
    }, FIRST_READ_RECHECK_MS);
    return () => { live = false; clearInterval(timer); };
  }, [vault, firstReadStarted, firstReadLive, scopedApi]);
  const startFirstRead = useCallback(async (trigger?: 'landing') => {
    if (firstReadOut) return;
    setFirstReadOut(true);
    setFirstReadRefused(null);
    // The landing asks first: no offer up (a project added later, a second landing) sends nothing.
    if (trigger === 'landing') {
      const offer = await scopedApi.ownerGet<{ pending?: boolean }>('/super/first-read').catch(() => null);
      if (offer?.pending !== true) { setFirstReadOut(false); return; }
      setFirstReadPending(true);
    }
    try {
      const r = await scopedApi.ownerPost<{ ok?: boolean; error?: string }>('/super/first-read', trigger === 'landing' ? { trigger: 'landing' } : {});
      if (r?.ok === false) throw new RequestError('', 409, r.error ?? 'other');
      setFirstReadPending(false);
      setFirstReadStarted(true);
    } catch (e) {
      const code = e instanceof RequestError ? e.code : '';
      // A landing that finds a read already in flight (a click got there first) says nothing:
      // that read's own line is on screen, and no stale offer comes back when it ends.
      if (code === 'not_eligible' || (trigger === 'landing' && code === 'in_flight')) setFirstReadPending(false);
      else setFirstReadRefused(FIRST_READ_REASONS.has(code) ? code : 'other');
    } finally {
      setFirstReadOut(false);
    }
  }, [firstReadOut, scopedApi]);
  startFirstReadRef.current = startFirstRead;
  const firstReadSub = useMemo<ReactNode | undefined>(() => {
    const name = vault ?? '';
    if (firstReadLive || firstReadStarted) {
      return <span data-testid="first-read-started">{t('super.firstRead.started')}</span>;
    }
    if (!firstReadPending) return undefined;
    return (
      <span className="chat-banner-first-read" data-testid="first-read-offer">
        <span>{t('super.firstRead.offer').replace('{name}', name)}</span>
        <button type="button" className="chat-banner-chip" data-testid="first-read-start" disabled={firstReadOut} onClick={() => { void startFirstRead(); }}>
          {t('super.firstRead.start')}
        </button>
        {firstReadRefused && <span className="chat-banner-first-read-why" role="status" data-testid="first-read-refused">{t(`super.firstRead.refused.${firstReadRefused}`)}</span>}
      </span>
    );
  }, [t, vault, firstReadLive, firstReadStarted, firstReadPending, firstReadOut, firstReadRefused, startFirstRead]);
  const superHero = useMemo<EmptyHero>(() => ({
    title: t('super.empty.title').replace('{name}', vault ?? ''),
    ...(firstReadSub ? { sub: firstReadSub } : {}),
    mark: <BrandMark size={76} className="chat-banner-empty-mark" title="" />,
    chips: [
      t('super.empty.chip.explain'),
      t('super.empty.chip.first'),
      t('super.empty.chip.morning').replace('{name}', vault ?? ''),
    ],
  }), [t, vault, firstReadSub]);
  // The Chat page with no chat open (ChatLanding): the Super welcome's mark, question and chips,
  // with the old landing's other ways in as one quiet row under them.
  const [termSetupOpen, setTermSetupOpen] = useState(false);
  const openExternalRef = useRef(openExternal);
  openExternalRef.current = openExternal;
  const landingHero = useMemo<EmptyHero>(() => ({
    title: superHero.title,
    mark: superHero.mark,
    chips: superHero.chips,
    more: (
      <>
        <div className="chat-banner-more-row">
          {caps?.embeddedTerminal ? (
            <button type="button" className="chat-banner-more-btn" onClick={() => addSession('shell')}>{t('chat.landing.terminal')}</button>
          ) : (
            <button type="button" className="chat-banner-more-btn" aria-expanded={termSetupOpen} onClick={() => setTermSetupOpen((v) => !v)}>{t('chat.landing.setupTerminal')}</button>
          )}
          {caps?.openTerminal && (
            <button type="button" className="chat-banner-more-btn" onClick={() => { void openExternalRef.current(); }}>{t('chat.landing.external')}</button>
          )}
          <button type="button" className="chat-banner-more-btn" onClick={openPastChats}>{t('chat.landing.past')}</button>
        </div>
        {!caps?.embeddedTerminal && termSetupOpen && <ReadinessChecklist scope="agent" onReady={() => { void refreshCaps(); }} />}
      </>
    ),
  }), [superHero, caps?.embeddedTerminal, caps?.openTerminal, termSetupOpen, t, addSession, openPastChats, refreshCaps]);
  const startLandingChat = useCallback((message: string, pick: ChatLandingPick): boolean => {
    const sid = addSession('chat', undefined, '', pick);
    const cs = sid ? sessions.current.get(sid) : undefined;
    if (!cs || cs.kind !== 'chat') return false;
    const chat = cs as ChatSession;
    // The pickers of a Claude chat read these; a chat on another default tool keeps its own.
    if (!chat.tool) {
      setSessionModel((prev) => ({ ...prev, [sid]: pick.model }));
      setSessionEffort((prev) => ({ ...prev, [sid]: pick.effort }));
    }
    chat.enqueue(message, { resubmit: true });
    return true;
  }, [addSession]);
  /** Is this the MAIN project's Super stage on a computer (plan ilk-acilis D9)? Never a member
   *  stage, a member's mirror or the phone: those keep today's empty state. */
  const isMainSuperStage = (cs: ChatSession): boolean =>
    cs.mode === 'super' && !isMobile && !chatAgentFor(cs.claudeId) && !memberMirrorsRef.current.has(cs.claudeId);
  const superPlaceholderFor = (cs: ChatSession): string => {
    const member = chatAgentFor(cs.claudeId) || memberMirrorsRef.current.get(cs.claudeId) || '';
    if (!member) return isMainSuperStage(cs) ? t('super.empty.placeholder') : t('super.centre.placeholder');
    const name = findAgent(memberRoster.data, member)?.title || member;
    return t('superStage.member.placeholder').replace('{name}', name);
  };
  // ── The member stage's props (plan-r10 1, 1c, 1e, 1f) ──
  const stageMember = memberOf(activeSuperId);
  // The panel's Browser tab: its route and its Inspect pick, one pair (panelBrowserWiring.ts).
  const stageBrowser = panelBrowserWiring({
    phone: isMacPhoneSurface(), desktop: isDesktop(), member: !!stageMember, main: activeSuperId === MAIN_SUPER,
    memberCall: memberBrowserCall, mainCall: panelBrowserCall, pick: pickElementFromBrowser,
  });
  // The panel head's switch turning an off member on opens its chat in place: once per off -> on
  // flip of the member on screen (a server that still says off leaves the line, never a loop).
  const stageMemberOn = stageMember ? findAgent(memberRoster.data, stageMember)?.enabled === true : false;
  const stageMemberOnRef = useRef<{ slug: string | null; on: boolean }>({ slug: null, on: false });
  useEffect(() => {
    const was = stageMemberOnRef.current;
    stageMemberOnRef.current = { slug: stageMember, on: stageMemberOn };
    if (!stageMember || was.slug !== stageMember || was.on || !stageMemberOn) return;
    if (memberRefusal?.slug === stageMember && memberRefusal.refusal === 'off') {
      void openMemberStageRef.current(stageMember, memberTaskRef.current ?? undefined);
    }
  }, [stageMember, stageMemberOn, memberRefusal]);
  /** The phone (one chat, no stage) shows the member's own view over its chats while it is up. */
  /** The phone's tab on screen, when it is a member's mirror: that member (its head, its placeholder). */
  const mobileMemberSlug = (() => {
    if (!isMobile || !mobileActive) return null;
    const cid = sessions.current.get(mobileActive.id)?.claudeId || sessionList.find((m) => m.id === mobileActive.id)?.claudeId;
    return cid ? memberMirrorsRef.current.get(cid) ?? null : null;
  })();
  const mobileMemberName = mobileMemberSlug ? (findAgent(memberRoster.data, mobileMemberSlug)?.title || mobileMemberSlug) : '';
  // The glass header's facts (D14): the chat's state word and what waits on the owner elsewhere.
  const phoneHeadState = PHONE_CHAT_STATE(mobileActive?.info.kind);
  const phoneIdentity: PhoneChatIdentity = {
    // A member's chat is a Super mirror too, so the member is asked first.
    avatar: mobileMemberSlug ? 'member' : phoneSuperChat ? 'super' : 'chat',
    initial: mobileMemberName,
    // The same pictures the list draws: the member's photo, the Super's project logo.
    picture: mobileMemberSlug && vault
      ? memberPictureUrl(vault, mobileMemberSlug, memberPhotoStampOf(windowChrome.deviceChats, vault, mobileMemberSlug))
      : phoneSuperChat ? superPictureUrl(windowChrome.deviceChats, vault) : null,
    keep: mobileMemberSlug ? memberPictureKey(vault, mobileMemberSlug) : phoneSuperChat ? superPictureKey(vault) : null,
    title: mobileMemberSlug ? mobileMemberName : (phoneSuperChat ? superAgentName(vault) : (mobileActive?.title ?? t('nav.chat'))),
  };
  const phoneBackCount = phoneLayout === 'phone' ? deviceWaitingCount(windowChrome.deviceChats, vault ? { vault, chatId: mobileActive?.id } : null) : 0;
  const phoneMemberShown = isMobile && isMacPhoneSurface() && superView === 'super' && !!stageMember
    && phoneMirror?.slug !== stageMember;
  // ── The phone's tap has landed ──
  // The window draws the tapped chat's header and skeleton from the tap (PhoneChatOpening) until
  // this project, on screen, shows a chat after the tap's intent ran: then it hands over.
  const phoneOnItsWay = isMobile && (!!arriving || !!drawerIntent || landPending);
  const phoneLandedNow = isMobile && isActive && expanded && !arriving && !drawerIntent
    && landPending && (shownPanes.length > 0 || phoneMemberShown);
  useEffect(() => {
    if (!phoneLandedNow) return;
    setLandPending(false);
    if (vault) windowChrome.phoneLanded(vault);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneLandedNow]);
  /** What a phone chat page shows while a tapped chat is on its way: the plain wait, never "No open chats". */
  const phoneHold = <div className="agent-arriving" data-testid="agent-arriving" role="status"><span>{t('shell.windows.opening')}</span></div>;
  // A parked TERMINAL tab has no transcript a pane can draw: it comes back the moment it is on
  // screen, so the owner finds the terminal where it was (never a "parked" card).
  const shownParkedTerminals = expanded && !handedOver && !phoneMemberShown
    ? shownPanes.map((p) => sessionList.find((m) => m.id === p.active)).filter((m): m is SessionMeta => !!m?.dormant && m.parked?.transport === 'agent').map((m) => m.id).join(' ')
    : '';
  useEffect(() => {
    if (!shownParkedTerminals) return;
    for (const sid of shownParkedTerminals.split(' ')) resumeSession(sid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownParkedTerminals]);
  const stageSummary = stageMember ? memberSummaries.find((m) => m.slug === stageMember) : undefined;
  // Leaving a member lets go of what he rated there and of its open dialog (memberDrafts.leave).
  const leftMemberRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = leftMemberRef.current;
    leftMemberRef.current = stageMember ? memberKey(vault ?? '', stageMember) : null;
    if (prev && prev !== leftMemberRef.current) memberDrafts.leave(prev);
  }, [stageMember, vault]);
  // The edit gate knows which member is on screen: a form is "on screen" only while its stage is.
  const stageShownMember = superView === 'super' && expanded ? stageMember : null;
  useEffect(() => { memberEdit?.setStage(stageShownMember); }, [memberEdit, stageShownMember]);
  const memberPlace: 'project' | 'global' = vault === GLOBAL_TEAM_VAULT ? 'global' : 'project';
  /** A panel Edit (Instructions, its own routine, + New routine) starts in place, through the gate. */
  const startMemberEdit = (edit: MemberEdit) => { if (memberEdit) void memberEdit.start(memberEditTarget(edit)); };
  // With the Team list beside the chat, the list lands on the next member (plan ekip-penceresi-v2,
  // C2); only without it does a deleted member's stage give way to the main Super.
  const leaveDeletedMember = () => { if (teamInset > 0) return; setActiveSuperId(MAIN_SUPER); setSuperView('super'); };
  // Members only (the Global team window): the surface stays on the stage, and wherever it would
  // fall back to the main Super (a deleted member, a collapse, a link) the window lands it on a
  // member instead. The main Super never draws there (the server refuses it in the home anyway).
  const noMemberRef = useRef(memberOnly?.onNoMember);
  noMemberRef.current = memberOnly?.onNoMember;
  const onlyMembers = memberOnly !== null;
  useEffect(() => {
    if (!onlyMembers) return;
    if (superView !== 'super') setSuperView('super');
    if (activeSuperId === MAIN_SUPER) noMemberRef.current?.();
    else if (!expanded) setExpanded(true);
  }, [onlyMembers, superView, activeSuperId, expanded]);
  const stageMemberInfo = stageMember ? {
    place: memberPlace,
    profile: memberEdit ? (
      <MemberProfile key={stageMember} slug={stageMember} place={memberPlace}
        onSelect={(slug) => requestOpenAgents({ slug })}
        onDeleted={leaveDeletedMember} />
    ) : undefined,
    routines: memberEdit && memberPlace === 'project' ? <MemberRoutines key={stageMember} slug={stageMember} /> : undefined,
    learned: memberEdit ? <MemberLearned key={stageMember} slug={stageMember} /> : undefined,
    working: (stageSummary?.ownerWorking ?? 0) + (stageSummary?.pending ?? 0),
    slug: stageMember,
    vault: vault ?? '',
    task: memberTask,
    onTask: setMemberTask,
    onOpenTask: (task: string) => onOpenAppPage('tasks', task),
    approval: !!stageSummary?.approval,
    global: !!stageSummary?.global,
    refusal: memberRefusal?.slug === stageMember ? memberRefusal.refusal : null,
    onRetry: () => void openMemberStageRef.current(stageMember, memberTaskRef.current ?? undefined),
    spawn: memberSpawnRef.current(stageMember, vaultSupers.find((r) => r.superId === memberSuperId(stageMember))?.record.tool ?? null),
    // Its routines' open questions, answered on its stage (the card is chat UI: mounted from here).
    routineQuestions: <MemberRoutineQuestions slug={stageMember} />,
    // Its own stage cards' bodies (plan r4 K2): chat UI too, so handed in from here.
    card: (ref: MemberCardRef, variant: MemberCardVariant, opts?: { onOpen?: (ref: MemberCardRef) => void }) => (
      <MemberCardBody slug={stageMember} cardRef={ref} variant={variant} vault={vault ?? ''}
        onOpen={opts?.onOpen} onEdit={startMemberEdit}
        unapproved={!!stageSummary?.approval || (memberRefusal?.slug === stageMember && memberRefusal.refusal === 'unapproved')}
        enabled={stageSummary?.enabled !== false}
        working={(stageSummary?.ownerWorking ?? 0) > 0 || !!stageSummary?.superOnly || (stageSummary?.pending ?? 0) > 0}
        phone={isMacPhoneSurface()}
        onNewRoutine={(title: string) => newRoutineChip(stageMember, title)}
        onDeleted={leaveDeletedMember} />
    ),
  } : undefined;
  // Main's stage: the Super's own Scorecard (plan super-yildiz D8), the members' card with subject
  // `super`: the stage card's body and the head's rating chip.
  const renderMainScorecard = (variant: MemberCardVariant, opts?: { onOpen?: () => void }) => (
    <ScorecardCard slug="super" variant={variant} name={t('super.centre.name')} phone={isMacPhoneSurface()} onOpen={opts?.onOpen} />
  );
  let body: React.ReactNode;
  if (capsError && !caps) {
    body = <Centered>
      <p style={subStyle} role="status" data-testid="agent-reconnecting">{t(isMacPhoneSurface() ? 'agent.reconnecting' : 'agent.reconnectingLocal')}</p>
    </Centered>;
  } else if (windowed && arriving && !panesLive) {
    // A drawer click landing before the project knows its chats (masaustu-proje-hiz-2): the
    // plain wait, never the empty-project welcome, which is not what was clicked.
    body = <div className="agent-term"><div className="agent-arriving" data-testid="agent-arriving" role="status"><span>{t('shell.windows.opening')}</span></div></div>;
  } else if (!caps) {
    body = <Centered><p style={{ ...subStyle, color: 'var(--color-text-tertiary)' }}>Checking agent capabilities…</p></Centered>;
  } else if (!caps.desktop) {
    body = <Centered>
      <BotMark />
      <h2 style={titleStyle}>Agent runs in the desktop app</h2>
      <p style={subStyle}>The in-app Claude Code agent is a desktop-only feature — it runs a real, interactive Claude Code session scoped to this project. Use <strong>Ask</strong> here for read-only questions.</p>
    </Centered>;
  } else if (panesLive) {
    // Chat needs only the claude CLI — this pane body must render even on a node-pty-broken
    // machine (agent-terminal.ts:37-40's real failure mode), or a spawned chat session would
    // have nowhere to portal into. Gated on chatView too: claudeCli alone must never widen
    // this for someone on Terminal (legacy) (a terminal-only user on a pty-broken machine
    // must still get the setup checklist below, not a rendered tabs/panes UI with no
    // working session behind it).
    body = (
      <div className="agent-term">
        {/* The account changed under the running sessions. Chats have already dealt with it
            (or are waiting out a turn); this says so, because an unexplained reconnect reads
            as a glitch — and it is the ONLY thing a terminal agent gets, since respawning a
            live TUI would throw away its screen. */}
        {authNotice && (
          <AuthChangedStrip
            notice={authNotice}
            liveChats={chatPanes.length}
            liveTerminals={sessionList.filter((m) => m.kind === 'agent' && !m.dormant).length}
            onDismiss={() => setAuthNotice(null)}
          />
        )}
        {/* Drop a PNG/JPG/GIF/WebP anywhere on a terminal OR chat pane to hand that
            session the file — its path is written to the vault temp dir and injected
            (readline for a terminal, composer draft for a chat). The listeners live on
            the surface HOST as native DOM handlers — see the drag-drop effect above. */}
        {/* Handed over to the Super Agent (plan-r7 D9): Claude in the cape in the centre, the
            adopted chats as containers around it, the queue strip, the terminals row. The
            panes are NOT unmounted — the row below is only `hidden` — so take-back shows
            exactly the layout the owner left (plus the delegated children as tabs), and the
            row's glide observer keeps its element. Never on a phone (`handedOver` needs a
            desktop layout). */}
        {/* A chat a remote screen holds (or is opening) is never handed over: named here, with
            what to do (take it back to the Mac, then hand over). */}
        {/* The 40-tab ceiling (D8): says why a new chat did not open, until a tab closes. */}
        {tabCapNotice && (
          <div className="super-skipped-notice agent-tab-cap-notice">
            <Notice
              slim
              tone="warn"
              icon={<Glyph.stack />}
              testId="agent-tab-cap"
              title={t('shell.notice.tabsFull')}
              onDismiss={() => setTabCapNotice(false)}
            />
          </div>
        )}
        {handedOver && superSkipped.length > 0 && (
          <div className="super-skipped-notice">
            <Notice
              slim
              tone="warn"
              icon={<Glyph.moon />}
              testId="super-skipped-remote"
              title={t('super.skippedRemote').replace('{titles}', superSkipped.join(', '))}
              onDismiss={() => setSuperSkipped([])}
            />
          </div>
        )}
        {windowed && arriving && (
          <div className="agent-arriving" data-testid="agent-arriving" role="status"><span>{t('shell.windows.opening')}</span></div>
        )}
        {windowed && superPeek && (
          <div className="agent-peek" data-testid="agent-peek" data-kind={superPeek.kind}>
            <div className="agent-peek-head">
              <span className="agent-peek-title">{superPeek.title}</span>
              <button type="button" className="agent-peek-close" aria-label={t('super.error.close')} data-testid="agent-peek-close" onClick={() => setSuperPeek(null)}>×</button>
            </div>
            <div className="agent-peek-body">
              {renderChildTranscript(superPeek.claudeId)}
            </div>
          </div>
        )}
        {/* A member's stage with no record yet (opening, or refused: its approval card, off, gone). */}
        {/* The phone draws one chat and no stage: the member's conversation, read only, or why not. */}
        {phoneMemberShown && stageMember && (
          <PhoneMemberStage
            slug={stageMember}
            session={phoneMember?.slug === stageMember ? phoneMember.session : null}
            refusal={memberRefusal?.slug === stageMember ? memberRefusal.refusal : null}
            onRetry={() => void openMemberStageRef.current(stageMember, memberTaskRef.current ?? undefined)}
            card={stageMemberInfo?.card}
          />
        )}
        {superView === 'super' && stageMember && !superState && isMobile && !phoneMemberShown && phoneMirror?.slug !== stageMember && (
          <div className="super-member-top" data-testid="member-stage-pending" data-super-id={activeSuperId}>
            {(memberRefusal?.slug === stageMember && memberRefusal.refusal === 'unapproved') || stageSummary?.approval ? <MemberApprovalBand slug={stageMember} /> : null}
            {memberRefusal?.slug === stageMember
              ? <MemberRefusalLine slug={stageMember} refusal={memberRefusal.refusal} onRetry={() => void openMemberStageRef.current(stageMember, memberTaskRef.current ?? undefined)} />
              : <p className="super-member-refusal" role="status">{t('superStage.member.opening').replace('{name}', memberRoster.data ? (findAgent(memberRoster.data, stageMember)?.title || stageMember) : stageMember)}</p>}
          </div>
        )}
        {handedOver && stageView ? warmStages(activeSuperId, (
          <SuperSurface
            // One mount per super: a switch never carries one super's cues, motion or drag into
            // another's. Kept mounted, hidden, once another shows (`warmStages`): back is instant.
            key={activeSuperId}
            state={stageView}
            member={stageMemberInfo}
            mainScorecard={stageMember ? undefined : renderMainScorecard}
            // Yön 2 (owner 25 Nov): the Super is a page with Today at its right; a member too, its
            // panel at the right (plan uye-ekrani-jakob D1). The phone's remote screen keeps the stage.
            page={!remoteDesktop}
            focusCard={cardFocus}
            onFocusCardDone={() => setCardFocus(null)}
            initialWidth={superWidth || hostRef.current?.clientWidth || 0}
            initialHeight={hostRef.current?.clientHeight || 0}
            visible={expanded && !windowActivity.hidden}
            pending={superPending}
            pendingCloses={pendingCloses}
            leanRight={windowed && stageBesideDrawer}
            miniRail={windowed}
            motion={superMotion}
            superSession={superChatSession}
            vault={vault ?? ''}
            sessionFor={chatByClaudeId}
            childTranscript={renderChildTranscript}
            heldChat={activeSuperId === MAIN_SUPER && heldChat ? (
              <HeldSuperChat
                key={heldChat.id}
                session={heldChat}
                onVoice={onHeldVoice}
                kept={heldItems ?? null}
                actions={heldActions}
                modelConfig={modelConfig}
                model={heldStart?.model ?? ''}
                effort={heldStart?.effort ?? ''}
                permissionMode={chatPermissionMode}
                idlePlaceholder={t('super.empty.placeholder')}
                emptyHero={superHero}
              />
            ) : memberHeldChat && stageMember ? (
              <HeldSuperChat
                key={memberHeldChat.id}
                session={memberHeldChat}
                onVoice={(on) => setMemberVoice(on ? activeSuperId : null)}
                kept={memberHeldItems}
                actions={memberHeldActions}
                modelConfig={modelConfig}
                model={stageMemberInfo?.spawn.model ?? ''}
                effort={stageMemberInfo?.spawn.effort ?? ''}
                permissionMode={chatPermissionMode}
                idlePlaceholder={t('superStage.member.placeholder').replace('{name}', findAgent(memberRoster.data, stageMember)?.title || stageMember)}
              />
            ) : undefined}
            // Kept through the shrink to the dock (its card keeps the talk), handed back once folded.
            teamConversation={(expanded || closing) && !windowActivity.hidden ? renderTeamJob : undefined}
            titleFor={superTitleFor}
            nameFor={superNameFor}
            terminals={remoteDesktop ? [] : superTerminals}
            onLayout={editSuperLayout}
            onTerminal={openTerminalFromSuper}
            // The panel's Terminal tab (a shell in the panel, owner 3 Dec), never a pane hand-off.
            panelTerminal={!remoteDesktop && !stageMember && !!caps?.embeddedTerminal}
            onReplyToSuper={() => superChatSession?.focus()}
            onNewSession={() => postSuperFresh(forSuper(scopedApi, activeSuperId))}
            // Turn off is main's hand-over: a member's stage has none (its switch is in the Ekip list).
            onTurnOff={remoteDesktop || stageMember ? undefined : turnOffSuper}
            onOpenPage={onOpenAppPage}
            onSlotsChanged={bumpSuperSlots}
            onStageReady={onStageReady}
            onAskAbout={askAboutCard}
            onPickElement={pickElementFromCard}
            chatConv={superConvId}
            onCommentCardText={commentOnCard}
            onWriteAbout={writeAboutRow}
            onWriteAboutCard={commentOnCard}
            onThread={threadRow}
            onEndChild={endChildFromCard}
            onKeepChild={keepChildRunning}
            onPadStatus={isMacPhoneSurface() ? undefined : setAgendaStatus}
            // His own lines need the shell's key: a browser dashboard has none, so no add box there.
            onPadAdd={isMacPhoneSurface() || !isDesktop() ? undefined : addAgendaLine}
            // Later is his alone, on main's own page (D3, D7): never a member's stage, never the phone.
            onLater={isMacPhoneSurface() || !isDesktop() || stageMember || activeSuperId !== MAIN_SUPER ? undefined : setAgendaLater}
            onPadRemove={isMacPhoneSurface() || !isDesktop() ? undefined : removeAgendaLine}
            loadAgendaDay={isMacPhoneSurface() ? undefined : loadAgendaDay}
            loadAgendaDays={isMacPhoneSurface() ? undefined : loadAgendaDays}
            // The panel browser is the Mac's and main's (D12): never the phone or a browser dashboard.
            // A member's stage shows the member's OWN browser in the same tab (owner 28 Nov: a team
            // member is a Super Agent): its chat session's, through that chat's route.
            // Inspect comes with it on every stage that has one, the member's included.
            onPanelBrowser={stageBrowser.call}
            panelBrowserChat={stageMember && memberBrowserCall && superChatSession ? superChatSession.id : undefined}
            panelImportChat={stageMember && memberBrowserCall && memberPinId ? memberPinId : undefined}
            onPickBrowserElement={stageBrowser.pick}
            superRunning={!!superChatSession}
            onDropOwed={isMacPhoneSurface() ? undefined : dropOwedLine}
            onOpenCard={isMacPhoneSurface() ? undefined : openCardOnStage}
            endPending={endPending}
            endFailed={endFailed}
            queueElsewhere={dockOpen}
            stageShowChild={stageShowChild}
            onPageShown={onPageShown}
            remote={remoteDesktop ? { touch: remoteTouch } : undefined}
          />
        )) : dropWarmStages()}
        {/* A remote screen whose project is handed over while no Mac window runs the Super Agent:
            the stage is drawn from the record, and the chat waits for the window. */}
        {handedOver && remoteDesktop && remoteSuperRow && !remoteSuperRow.live && (
          <div className="super-skipped-notice">
            <Notice slim tone="warn" icon={<Glyph.moon />} testId="super-remote-no-window" title={t('super.remote.noWindow')} />
          </div>
        )}
        <div
          ref={panesRowRef}
          className={'agent-panes' + (shownPanes.length > 1 ? ' split' : '')}
          hidden={handedOver || phoneMemberShown}
        >
          {/* The focused pane's top bar, ONE element that glides between panes on the
              compositor while the panes land in a single layout (usePaneFocusGlide.ts). */}
          <div ref={glideRef} className="agent-pane-glide" aria-hidden />
          {shownPanes.length === 0 && isMobile && (phoneOnItsWay ? phoneHold : phoneEmpty)}
          {shownPanes.length === 0 && !isMobile && (
            <div className="agent-allmin-hint">
              <p className="agent-allmin-title">{windowed ? t('shell.windows.empty') : 'All agents minimized'}</p>
              {!windowed && <p className="agent-allmin-sub">Click a chip in the bottom-right corner to bring one back, or start a new one with ＋ New agent.</p>}
              {windowed && !canSpawn && <p className="agent-allmin-sub">{t('shell.windows.emptyBlocked')}</p>}
              {windowed && canSpawn && (
                <button type="button" className="chat-btn primary agent-allmin-new" data-testid="chat-empty-new"
                  onClick={() => runDrawerIntentRef.current({ kind: 'new-window' })}>
                  {t('shell.drawer.newChat')}
                </button>
              )}
            </div>
          )}
          {sideBySide && <div ref={setPanelDock} className="agent-panel-dock" data-testid="shared-panel" />}
          {shownPanes.map((pane) => {
            const activeMeta = metaById.get(pane.active);
            const isActive = pane.id === activePane?.id;
            return (
              <PaneFragment
                key={pane.id}
                paneId={pane.id}
                activeSessionId={pane.active}
                actions={paneActions}
                active={isActive}
                dormant={activeMeta?.dormant}
                parkedView={activeMeta?.dormant && activeMeta.parked?.transport === 'chat' ? (
                  <ParkedChat
                    key={activeMeta.id}
                    sessionId={activeMeta.id}
                    claudeId={activeMeta.claudeId}
                    parkedAt={activeMeta.parked.at}
                    tool={chatToolFor(activeMeta.claudeId) ?? ''}
                    actions={parkedActions}
                    modelConfig={modelConfig}
                    model={activeMeta.parked.model || activeMeta.launch?.model || ''}
                    effort={activeMeta.parked.effort || activeMeta.launch?.effort || ''}
                    mode={activeMeta.mode ?? DEFAULT_CHAT_MODE}
                    permissionMode={chatPermissionMode}
                    bypass={activeMeta.bypass}
                    canSignInInApp={canSignInInApp}
                    signInCommand={signInCommand}
                    onSend={onParkedSend}
                  />
                ) : activeMeta?.dormant && activeMeta.parked ? <span hidden /> : undefined}
                drag={tabDrag}
                composer={!activeMeta?.dormant && transportKind(activeMeta) !== 'chat' && (
                  <PaneComposer
                    claudeId={activeMeta?.claudeId}
                    isAgent={transportKind(activeMeta) === 'agent'}
                    isLiveAgent={!!liveAgent(pane.active)}
                    modelConfig={modelConfig}
                    model={sessionModel[pane.active] ?? modelConfig.defaultModel}
                    effort={sessionEffort[pane.active] ?? modelConfig.defaultEffort}
                    onInsert={(snippet) => insertSkillInto(pane.active, snippet)}
                    onPickFiles={() => handlePickPathsFor(pane.active, 'files')}
                    onPickFolders={() => handlePickPathsFor(pane.active, 'folders')}
                    onModelChange={(id) => changeModelFor(pane.active, id)}
                    onEffortChange={(level) => changeEffortFor(pane.active, level)}
                  />
                )}
              />
            );
          })}
        </div>

        {/* Garage — keeps backgrounded sessions mounted & alive (never visible). */}
        <div ref={garageRef} className="agent-garage" aria-hidden />
      </div>
    );
  } else if (isMobile) {
    body = <div className="agent-term">{phoneOnItsWay ? phoneHold : phoneEmpty}</div>;
  } else {
    // The AGENT needs BOTH its renderer (node-pty) AND the `claude` binary it spawns.
    // A plain TERMINAL needs only the renderer — no `claude` — so it can start even
    // when the CLI is missing. Chat needs only the claude CLI + the Settings → Agents screen
    // preference — it can start on a node-pty-broken machine where neither of the above can.
    // The Agent screen preference is a SWAP: exactly one Claude start shows, matching the
    // chosen surface (chatMode folds in the claudeCli requirement).
    const agentReady = caps.embeddedTerminal && caps.claudeCli && !chatMode;
    const terminalReady = caps.embeddedTerminal;
    if (chatMode) {
      // The Super Agent's welcome over the real composer (owner 2026-11-24): the owner types and
      // a chat starts. The terminal, past chats and Open in Terminal stay one quiet click away;
      // the permission mode is the composer's own control.
      body = (
        <div className="agent-term">
          <ChatLanding
            hero={landingHero}
            placeholder={t('super.empty.placeholder')}
            actions={chatActions}
            modelConfig={modelConfig}
            permissionMode={chatPermissionMode}
            canSignInInApp={canSignInInApp}
            signInCommand={signInCommand}
            onStart={startLandingChat}
          />
        </div>
      );
    } else {
      body = (
        <Centered>
          {landingHero.mark}
          <h2 style={titleStyle}>{landingHero.title}</h2>
          <BypassToggle bypass={bypass} setBypass={setBypass} />
          <div style={{ display: 'flex', gap: '12px', marginTop: '22px', flexWrap: 'wrap', justifyContent: 'center' }}>
            {agentReady && (
              <button onClick={() => addSession('agent')} style={primaryBtn}>▸ Start agent in app</button>
            )}
            {terminalReady && (
              <button onClick={() => addSession('shell')} style={agentReady ? secondaryBtn : primaryBtn}>&gt;_ {t('chat.landing.terminal')}</button>
            )}
            {caps.openTerminal && (
              <button onClick={openExternal} style={secondaryBtn}>↗ {t('chat.landing.external')}</button>
            )}
            {/* Past chats belongs HERE too: with no tab open the header's ◷ button does not
                exist yet. Gated on the CLI alone: resuming spawns `claude --resume`. */}
            {caps.claudeCli && (
              <button onClick={openPastChats} style={secondaryBtn}>◷ {t('chat.landing.past')}</button>
            )}
          </div>
          {!terminalReady && <ReadinessChecklist scope="agent" onReady={() => { void refreshCaps(); }} />}
        </Centered>
      );
    }
  }

  return (
    <>
      <div
        ref={hostRef}
        className={`agent-surface${expanded ? ' expanded' : closing ? ' closing' : ''}`}
        onAnimationEnd={(e) => { if (e.target === e.currentTarget && closing) setClosing(false); }}
        /* The minimized-sessions dock floats over our bottom-right corner — flag it so the
           corner pane's composer can clear its anchor chip (model/effort stay visible). */
        data-dock-floating={caps?.desktop && expanded && minimizedRows.length > 0 ? 'true' : undefined}
        data-arrived={arrived ? 'true' : undefined}
        /* Tek-kenar C1 delta 2: landing on Chat, the surface is not drawn yet until its roster,
           settings and Super record are read and the click's wait is over. Never collapsed.
           A phone chat row that ran on kept facts (runsOnKeptFacts) is drawn already: the
           roster and settings still on their way change nothing it shows (sohbet-anlik-acilis). */
        data-loading={expanded && (caps === null || !superKnown || arriving !== null || (!keptLanding && (!settingsReady || !rosterKnown))) ? '' : undefined}
        /* The phone layer's switch — every rule in `MobileChat.css` hangs off this one
           attribute, so the desktop layout is untouched at any width. */
        data-mobile={isMobile ? 'true' : undefined}
        data-swipe={phoneChatNav.swipe ?? undefined}
        /* The live pane count, for the focus-floor math in CSS — the focused pane's
           readable floor is capped at what is left once every OTHER pane keeps `--pane-min`,
           and that cap cannot be computed without N. Read by BOTH the pane row and the tab
           strip above it, which is why it lives on their common ancestor: one number, so
           the two can never disagree and drift a divider off its pane edge. */
        data-team-list={teamInset > 0 ? 'true' : undefined}
        data-member-only={onlyMembers ? (activeSuperId === MAIN_SUPER ? 'empty' : 'member') : undefined}
        style={{ '--pane-count': shownPanes.length, ...(teamInset > 0 ? { '--team-list-inset': `${teamInset}px` } : {}) } as CSSProperties}
      >
        {/* Overlay chrome — ONE row: collapse, the session TABS themselves (one group per
            pane; the header IS the tab strip, so there's no separate title row and no
            second 38px bar), and the "New" split action. */}
        {/* New shell, the Super stage: no bar at all; the stage takes its height. */}
        <div className="agent-overlay-head" hidden={windowed && (handedOver || !!arriving)}>
          {/* The phone header: [status dot + the chat's name] [＋ new chat]. It REPLACES the
              desktop trio rather than restyling it — the tab strip's per-tab ✕/minimize buttons
              are 20px affordances no thumb can hit, and a hidden-but-mounted strip would still
              run its drag handlers over the transcript. Chats are switched in the window's
              drawer; the title bar's toggle carries what waits elsewhere. */}
          {/* The glass face (plan pwa-liquid-glass D14): back capsule with what waits elsewhere,
              the chat's identity capsule (tap = the info sheet), search. At tablet-portrait the
              list stays beside the chat, so there is no back. */}
          {isMobile && phoneLayout !== 'desktop' && (
            <PhoneNavHeader
              back={phoneLayout === 'phone' ? { count: phoneBackCount, onBack: () => window.history.back() } : null}
              avatar={<PhoneAvatar kind={phoneIdentity.avatar} initial={phoneIdentity.initial} src={phoneIdentity.picture} keep={phoneIdentity.keep} size={32} />}
              title={phoneIdentity.title}
              // Working is a dot, never the word again (the chat's live line says it); a name is never said twice.
              sub={phoneHeadState === 'working' ? '' : phoneHeadState === 'asking' ? t('phone.row.asking') : vault && vault !== phoneIdentity.title ? vault : ''}
              state={phoneHeadState}
              onIdentity={mobileActive ? () => openChatInfo(mobileActive.id, phoneIdentity) : undefined}
              onSearch={mobileActive ? () => openChatFind(mobileActive.id) : undefined}
              action={(mobileMemberSlug || (mobileActive && phoneSuperDoor !== null)) ? (
                <>
                  {mobileMemberSlug ? <MemberRateHead key={mobileMemberSlug} slug={mobileMemberSlug} name={mobileMemberName} glass /> : null}
                  {/* Every Super mirror, a member's too, has its Agenda | Stage behind this one button. */}
                  {mobileActive && phoneSuperDoor !== null ? <PhoneSuperDoorButton waiting={phoneSuperDoor} onOpen={() => openSuperDoor(mobileActive.id)} /> : null}
                </>
              ) : null}
              labels={{ back: t('phone.nav.back'), search: t('phone.nav.search'), closeSearch: t('phone.nav.closeSearch'), info: t('phone.nav.info'), working: t('phone.row.working') }}
            />
          )}
          {isMobile && phoneLayout === 'desktop' && (
            <>
              <span className="mchat-head-title" data-testid="chat-head-title">
                {mobileActive && <span className="mchat-dot" data-kind={mobileActive.info.kind} aria-hidden />}
                {/* A member's mirror: its face and name, as on the desktop's member stage. */}
                {mobileMemberSlug && (
                  <AgentAvatar of="agent" slug={mobileMemberSlug} title={mobileMemberName} hasPhoto={!!findAgent(memberRoster.data, mobileMemberSlug)?.hasPhoto} size={20} face={findAgent(memberRoster.data, mobileMemberSlug)?.face} />
                )}
                {mobileMemberSlug ? <span data-testid="super-member-name">{mobileMemberName}</span> : (mobileActive?.title ?? t('nav.chat'))}
              </span>
              {mobileMemberSlug && <MemberRateHead key={mobileMemberSlug} slug={mobileMemberSlug} name={mobileMemberName} />}
              <button
                className="mchat-head-btn"
                onClick={() => addSession(claudeKind)}
                aria-label={chatMode ? t('shell.chat.new') : 'New agent'}
                data-testid="chat-head-new"
              >
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
                  <path d="M10 4v12M4 10h12" />
                </svg>
              </button>
            </>
          )}
          {!isMobile && (
            <>
          <div className="agent-overlay-tabs" data-solo={windowed ? 'true' : undefined} data-split={paneVMs.length > 1 ? 'true' : undefined}>
            {/* Handed over, the strip has left (D18): the panes are not on screen. Only the
                Super Agent's own tab stays, in the same spot, as Take back. */}
            {/* Also with no pane at all (every chat minimized): hand-over adopts those too. */}
            {superTab && (handedOver || paneVMs.length === 0) && <div className="agent-overlay-super-slot">{superTab}</div>}
            {panesLive && !handedOver && paneVMs.map((paneVM, i) => (
              <AgentTabs
                key={paneVM.id}
                leading={i === 0 ? superTab : undefined}
                pane={paneVM}
                isActivePane={paneVM.id === activePane?.id}
                renamingId={renamingId}
                onSelect={selectTab}
                onClose={endOne}
                onMinimize={minimizeSession}
                onStartRename={setRenamingId}
                onCommitRename={commitRename}
                onCancelRename={() => setRenamingId('')}
                drag={tabDrag}
                onTabDrop={handleTabDrop}
                chatConvertEnabled={!!agentSettings.chatView && !!caps?.claudeCli}
                onOpenInChat={openAgentInChat}
                autoTitle={agentSettings.autoTitle}
                onToggleAutoTitle={toggleAutoTitle}
                solo={windowed}
                onStandAlone={windowed && paneVMs.length > 1 ? standAloneNow : undefined}
              />
            ))}
          </div>
          {/* New shell: the left list starts and holds the chats, so the head is only their names. */}
          <div className="agent-overlay-controls" hidden={windowed}>
            {/* Chat needs only the claude CLI (+ the Settings → Agents screen preference),
                not node-pty — loosened so the control cluster is reachable on a
                node-pty-broken machine that can still run Chat. */}
            {started && !windowed && !handedOver && (caps?.embeddedTerminal || (caps?.claudeCli && agentSettings.chatView)) && (
              <>
                {/* Split button: the main face opens a Claude session in the CHOSEN Agent
                    screen (Settings → Agents — terminal agent or chat, never both offered);
                    the caret opens a menu with that one Claude kind + the plain shell.
                    ⌘T / ⌃` shortcut them. */}
                <div className="agent-new-split" ref={newSplitRef}>
                  <button
                    className="agent-add-btn"
                    title={chatMode ? 'New chat (⌘T) · side-by-side: ⌘D chat, ⌘⇧D terminal' : 'New agent (⌘T) · side-by-side: ⌘D agent, ⌘⇧D terminal'}
                    aria-label={chatMode ? 'New chat' : 'New agent'}
                    onClick={() => { setNewMenuOpen(false); addSession(claudeKind); }}
                  >
                    <span className="agent-add-btn-icon" aria-hidden>＋</span>
                    <span>New</span>
                  </button>
                  <button
                    className="agent-add-caret"
                    title="Choose a session type"
                    aria-label="Choose new session type"
                    aria-haspopup="menu"
                    aria-expanded={newMenuOpen}
                    onClick={() => setNewMenuOpen((v) => !v)}
                  >▾</button>
                  {newMenuOpen && (
                    <div className="agent-new-menu" role="menu">
                      {!chatMode && caps?.embeddedTerminal && (
                        <button
                          className="agent-new-menu-item"
                          role="menuitem"
                          onClick={() => { setNewMenuOpen(false); addSession('agent'); }}
                        >
                          <span className="agent-new-menu-glyph" aria-hidden>◇</span>
                          <span className="agent-new-menu-label">New agent</span>
                          <kbd className="agent-new-menu-kbd">⌘T</kbd>
                        </button>
                      )}
                      {chatMode && (
                        <button
                          className="agent-new-menu-item"
                          role="menuitem"
                          onClick={() => { setNewMenuOpen(false); addSession('chat'); }}
                        >
                          <span className="agent-new-menu-glyph" aria-hidden>◆</span>
                          <span className="agent-new-menu-label">New chat</span>
                          <kbd className="agent-new-menu-kbd">⌘T</kbd>
                        </button>
                      )}
                      {caps?.embeddedTerminal && (
                        <button
                          className="agent-new-menu-item"
                          role="menuitem"
                          onClick={() => { setNewMenuOpen(false); addSession('shell'); }}
                        >
                          <span className="agent-new-menu-glyph" aria-hidden>&gt;_</span>
                          <span className="agent-new-menu-label">New terminal</span>
                          <kbd className="agent-new-menu-kbd">⌃`</kbd>
                        </button>
                      )}
                      {/* Past chats lives in THIS menu rather than as its own header button:
                          the header is a tab strip, and a second pill beside ＋ New competes
                          with it for the one action that should read as primary. Separated
                          by a rule because it is the odd one out — everything above starts
                          something new, this one goes back to something that already exists. */}
                      <div className="agent-new-menu-rule" role="separator" />
                      <button
                        className="agent-new-menu-item"
                        role="menuitem"
                        onClick={() => { setNewMenuOpen(false); openPastChats(); }}
                      >
                        <span className="agent-new-menu-glyph" aria-hidden>◷</span>
                        <span className="agent-new-menu-label">Past chats</span>
                        <kbd className="agent-new-menu-kbd">⌘⇧O</kbd>
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
            </>
          )}
        </div>
        {macPhone && expanded && <PhoneBagNote />}
        {body}
        {/* Each pane renders its OWN composer strip (files + skills + that agent's live
            model & effort) pinned to its bottom — see the `composer` prop above. */}
        {/* The hand-over's stand-ins fly here (D18): above everything, never hit-testable. */}
        <div ref={flightLayerRef} className="super-flight-layer" aria-hidden />
      </div>
      {/* Past chats picker. A SIBLING of `.agent-surface`, never a child: the surface
          declares `contain: layout paint`, which would make it the containing block for the
          modal's `position: fixed` scrim and trap the popup inside the pane area (the same
          trap `AgentDock` documents). Mounted only while open — its fetch is scoped to that. */}
      {historyOpen && !historyViaWindow && (
        <ChatHistoryPicker
          open
          onClose={() => setHistoryOpen(false)}
          onPick={(past) => openPickedPastRef.current(past)}
          openIds={sessionList.map((m) => m.claudeId).filter(Boolean)}
        />
      )}
      {/* Minimized sessions — a live progress dock floating ABOVE the expanded overlay, so
          you can free terminal space yet still watch them. Click a chip to restore it to a
          pane. Rendered OUTSIDE the overlay (its `contain`/`>*` rules would deform a child
          dock) with a higher z-index. */}
      {caps?.desktop && expanded && minimizedRows.length > 0 && (
        <AgentDock
          rows={minimizedRows}
          focusedId=""
          onOpen={restoreMinimized}
          onClose={endOne}
          className="agent-dock--floating"
        />
      )}
      {/* Collapsed entry point — desktop only, hidden while the overlay is open, and hidden
          entirely when the Agents surface is disabled in Settings (no FAB, no dock; live
          sessions keep running in the garage but the surface is out of the way). With
          sessions: the bottom-right chip dock (one chip per session, each coloured by its
          OWN state; collapsible to a handle), click a chip to open + focus. With zero
          sessions: a single "Chat" FAB. */}
      {caps?.desktop && agentSettings.enabled && !expanded && superKnown && (
        // Super on: ONE pill (and its window) in place of the stack (owner 2026-10-25, D1).
        pageCorner({ newShell: windowed, superPill: mainDockOn && !!superDockPillModel, superDock: mainDockOn, chips: dockShown.length }) === 'super' && superDockPillModel ? (
          <SuperDock
            pill={superDockPillModel}
            open={dockOpen}
            lift={dockLift}
            boardLift={boardLift}
            head={(
              <SuperCentreHead
                chat="column"
                who={dockMember ? <DockMemberWho slug={dockMember} /> : undefined}
                pending={!!superState && freshPending(superState)}
                onNewSession={() => postSuperFresh(forSuper(scopedApi, activeSuperId))}
                actions={(
                  <span className="super-dock-actions">
                    {dockMember && <DockSuperSwitch asking={!!superDockPillModel.asking} onPress={() => { dockMainBack(); mainChatSession?.clearAttention(); }} />}
                    <IconButton icon="fullscreen" label={t('super.dock.expand')} testId="super-dock-expand" onClick={expandSuperDock} />
                    <IconButton icon="others" label={t('super.dock.minimize')} testId="super-dock-minimize" onClick={minimizeSuperDock} />
                  </span>
                )}
              />
            )}
            rows={dockAskingRows.length > 0 ? (
              <div className="super-dock-rows" data-testid="super-dock-rows">
                {dockAskingRows.map((row) => (
                  <DockChip key={row.id} row={row} focused={false} onOpen={openDockRow} />
                ))}
              </div>
            ) : null}
            band={superState ? (
              <JobBar
                state={superState}
                head={bandHead(superState)}
                waiting={bandCount(superState)}
                vault={vault ?? ''}
                look={{
                  ...jobLookOf({ sessionFor: chatByClaudeId, titleFor: superTitleFor, nameFor: superNameFor, children: superState.children, superTitle: t('super.centre.name') }),
                  memberTitleFor: barMemberTitle,
                }}
                superSession={superChatSession}
                sessionFor={chatByClaudeId}
                titleFor={superTitleFor}
                onReplyToSuper={() => superChatSession?.focus()}
                onShowChild={dockShowChild}
              />
            ) : null}
            connecting={!superChatSession}
            slotRef={setDockSlot}
            pillRef={superDockPillRef}
            onOpen={openSuperDock}
            onMinimize={minimizeSuperDock}
          />
        ) : windowed || mainDockOn ? null :
        // `dockRows`, not the roster: a parked Super Agent alone is no session the dock shows
        // (its open question is: `superAskRow`).
        dockShown.length === 0 ? (
          <AgentFab
            status="idle"
            mood="idle"
            label="Chat"
            sessionCount={0}
            attention={false}
            onClick={() => setExpanded(true)}
          />
        ) : (
          <AgentDock
            rows={dockShown}
            focusedId={focusedSessionId}
            onOpen={(id) => {
              if (id === SUPER_ASK_ROW) { setSuperView('super'); setExpanded(true); return; }
              setExpanded(true); if (minimizedIds.includes(id)) restoreMinimized(id); else focusSession(id);
            }}
            onClose={(id) => { if (id !== SUPER_ASK_ROW) closeSessionById(id); }}
          />
        )
      )}
      {/* Chat (BETA) panes — portaled into each live chat session's own detached container
          (see chatPanes above). Model/effort here don't live-switch (chat has no
          `/model`/`/effort` slash path — chatChangeModelFor/EffortFor just update the picker
          state for the NEXT resume; see the plan's scope call C). */}
      {chatPanes.map((cs) => createPortal(
        <StageCardsContext.Provider key={cs.id} value={cs.mode === 'super' && handedOver ? stageCards : null}>
        <ChatPaneHost
          key={cs.id}
          session={cs}
          // ONE stable object instead of six per-session arrows — the memo boundary in
          // ChatPaneHost is what keeps a token in one conversation from re-rendering
          // another one's transcript. See the dispatcher's definition above.
          actions={chatActions}
          modelConfig={modelConfig}
          // `||`, not `??`: a chat session's `model`/`effort` start as EMPTY STRINGS (they
          // are only filled once `system:init` reports what the CLI actually picked), and
          // `??` lets '' through — which is what left the composer's pill reading "—". Still
          // empty here: only ChatPaneHost knows the chat's tool, so only it picks a default
          // (`paneModelChoice`); Claude's default here once named a Codex chat "opus".
          model={sessionModel[cs.id] || cs.model || ''}
          effort={sessionEffort[cs.id] || cs.effort || ''}
          // Provenance for a conversation this app did not have: set only for a tab opened
          // from an automation's run history. Keyed by conversation uuid so it survives the
          // tab-id swap every resume path performs. Undefined for every ordinary chat, which
          // is what keeps the header absent from all of them.
          automation={automationRuns[cs.claudeId]}
          // Read off the SESSION, not the roster: a mode is fixed when the process starts, so
          // the live object is the only thing that can't be a beat ahead of what the agent was
          // actually briefed with. `changeChatMode` respawns, which replaces this object.
          mode={cs.mode}
          permissionMode={chatPermissionMode}
          canSignInInApp={canSignInInApp}
          signInCommand={signInCommand}
          // A handed-over Super Agent's child: the owner looks, and writes only to the Super
          // Agent (owner decision 3). Back to a normal composer the moment it is taken back.
          // The job the page's tab shows is his to write to (owner 26 Nov: "o session açılmalı").
          readOnly={marked.has(cs.claudeId) && !(pageShown?.write && pageShown.cid === cs.claudeId)}
          // A member's phone mirror (an ordinary chat mode) asks "<name> ne yapsın?" too; main's
          // mirror and every other chat are unchanged.
          idlePlaceholder={cs.mode === 'super' || memberMirrorsRef.current.has(cs.claudeId) ? superPlaceholderFor(cs) : undefined}
          // The main Super stage's own empty state (C13): one memoised object, so the memo holds.
          emptyHero={isMainSuperStage(cs) ? superHero : undefined}
          // A member's phone mirror reads and marks the member's unread, never main's.
          superMember={memberMirrorsRef.current.get(cs.claudeId)}
          aboveComposer={cs.id === mobileActive?.id ? phoneToastEl : undefined}
          quietResume={quietResumes.has(cs.claudeId)}
          panel={!sideBySide || !shownPanes.some((p) => p.active === cs.id) ? 'own' : cs.id === panelSid ? 'shared' : 'none'}
          panelDock={cs.id === panelSid ? panelDock : null}
          onHasPanel={onHasPanel}
        />
        </StageCardsContext.Provider>,
        cs.container,
        `chat-${cs.id}`,
      ))}
    </>
  );
}

/**
 * "You are on a different Claude account now" — the surface-wide strip.
 *
 * ONE strip, not one per pane, because the event is ONE machine-wide act: the user ran
 * `claude auth login`. N panes announcing the same sign-in would read as N things having
 * gone wrong.
 *
 * It exists to make the automatic restart legible. A chat pane blanking and reconnecting on
 * its own is indistinguishable from a crash, and a user who reads it as a crash learns to
 * distrust the surface — so the restart is stated in the same breath as the account that
 * caused it. The terminal clause is the honest other half: those sessions were NOT fixed,
 * and saying nothing would leave them quietly running as the previous account.
 */
function AuthChangedStrip({ notice, liveChats, liveTerminals, onDismiss }: {
  notice: { identity: string; loggedIn: boolean | null; restarted: number };
  liveChats: number;
  liveTerminals: number;
  onDismiss: () => void;
}) {
  const who = notice.identity || 'a different account';
  const signedOut = notice.loggedIn === false;
  // Signed OUT is deliberately not a restart: a session respawned with no credentials fails
  // its first turn, while the one already running may still hold a valid token and be doing
  // real work. See claude-auth-watch.ts's `isRestartable`.
  const headline = signedOut ? 'Signed out of Claude' : `Claude account changed — now ${who}`;
  const chatClause = signedOut
    ? 'Open sessions keep the sign-in they started with until it expires.'
    : notice.restarted > 0
      ? `${notice.restarted} open ${notice.restarted === 1 ? 'chat' : 'chats'} restarted on it — conversations intact.`
      : liveChats > 0
        ? 'Open chats restart on it as soon as they finish what they are doing.'
        : '';
  const terminalClause = !signedOut && liveTerminals > 0
    ? ` ${liveTerminals === 1 ? 'Your terminal agent keeps' : `Your ${liveTerminals} terminal agents keep`} the old sign-in until restarted.`
    : '';
  return (
    <div className="agent-auth-strip" role="status">
      <span className="agent-auth-strip-mark" aria-hidden>◈</span>
      <span className="agent-auth-strip-text">
        <strong>{headline}.</strong>{chatClause ? ` ${chatClause}` : ''}{terminalClause}
      </span>
      <button
        type="button"
        className="agent-auth-strip-close"
        onClick={onDismiss}
        aria-label="Dismiss"
        title="Dismiss"
      >✕</button>
    </div>
  );
}
