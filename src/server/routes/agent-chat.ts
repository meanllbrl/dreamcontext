import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SuperState } from '../../lib/super/types.js';
import { isOpenRouterId } from '../../lib/model-id.js';
import { appendOpenLog } from '../../lib/window-open-log.js';
import { claimDelegatedChild, delegatedChildIsSleep } from '../../lib/super/start-claim.js';
import { SPAWN_PROFILE_ENV, SPAWN_SESSION_ENV } from '../../lib/spawn-profile.js';
import {
  BRIDGE_TOOLS, HEADLESS_ENVELOPES, NO_ANTIGRAVITY_GATE, SURFACE_ENV, antigravityGateGap, capRuns, capability, defaultToolId, encodeSurfaceSpec, getAdapter,
  policyForSpec, registerChatArgv, sanitizeTool, type AgentAdapter, type BridgeToolId as ToolId, type CapState, type ChatProcess, type SurfaceSpec,
} from '../../lib/agent-runtime/index.js';
import type { AgentAutonomy } from '../../lib/automations/types.js';
import { ownerPicturePaths } from '../../lib/t3-bridge/pictures.js';
import { appCliLead, appRuntimePath } from '../../lib/app-cli-path.js';
import { bindTake, voiceMarkerRefs, voiceTakeBlock, TAKE_TTL_MS, type TakeRecord } from '../../lib/voice/voiceLog.js';
import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { ChildProcess, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, dirname, basename, extname, resolve, relative } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import {
  writeFileSync, rmSync, readFileSync, existsSync, statSync, readdirSync, createReadStream,
  realpathSync, openSync, readSync, closeSync, lstatSync, fstatSync, constants as fsConstants, watchFile, unwatchFile,
} from 'node:fs';
import { sendJson, sendError, isForeignOriginUpgrade, parseJsonBody } from '../middleware.js';
import { ownedLoopbackPorts } from '../owned-ports.js';
import { openWebSession, UPSTREAM_HOSTS } from '../web-session-proxy.js';
import { createSuperSignalObserver } from '../super-signals.js';
import { readLoopbackGrants, setLoopbackGrant } from '../../lib/loopback-grants.js';
import { serveMedia, etagMatches, fileEtag, REVALIDATE } from '../media.js';
import { imagePreview, previewSizeFor } from '../image-preview.js';
import { hasPagePreview, pagePreview, previewSchemeOf } from '../page-preview.js';
import { pageWithOwnAssets } from '../telegram/cards.js';
import { isAgentHost, isAgentRequest, isDesktop } from '../desktop.js';
import { authFor, deviceIdHash, macHandsfreeAuth, onDeviceSessionsChanged } from '../handsfree-auth.js';
import { notePhoneActivityHash } from '../phone-activity.js';
import { isMacExposed, isMacOriginAllowed, isPhoneSocket, macExposedEpoch, macExposedVaults, phoneTranscriptRefused } from '../phone-origin.js';
import { phoneMediaRoots, phoneMediaVerdict } from '../../lib/handsfree/mac/phone-media-roots.js';
import { addPhoneFileGrant, hasPhoneFileGrant } from '../phone-file-grants.js';
import { sniffImageType } from '../../lib/image-sniff.js';
import { listVaults } from '../../lib/vaults.js';
import { appPongFrame, HOLDER_PROBE_MS, MAC_CLOSE_HANDED_OVER, MAC_CLOSE_MODE_ENDED, MAC_CLOSE_TAKEN_OVER, PAGE_PARAM, REATTACH_EVICT, REATTACH_PASSIVE, SUPER_STAGE_FRAME, type ChatTailWire, type LiveChatWire } from '../../lib/handsfree/mac/contract.js';
import { cutProcessGroups } from '../../lib/automations/runner.js';
import { awaitTwinsGone, noteOwnChatStart } from '../orphan-chats.js';
import { takeCut } from '../orphan-close.js';
import { currentLaunchToken } from '../desktop-server-file.js';
import { keepWindowKey } from '../window-keys.js';
import { WINDOW_SERVER_ENV } from '../../lib/window-hello.js';
import { readMemoryPressure } from '../../lib/heat.js';
import { lateRound } from '../../lib/handsfree/mac/late-round.js';
import { ANSWERS_SAID, forgetSay, plainSay, repeatedSay, takeSay } from '../../lib/handsfree/mac/said.js';
import { chatSocketOf, noteChatSocketCut, noteChatSocketOpen, watchChatSocket } from '../chat-socket-log.js';
import { listedMemberSessions, listedMemberSummaries, listedReadMarks, listedSuperState } from '../../lib/super/last-known-reads.js';

import { trackChild } from '../lifecycle.js';
import { recordAgentSession as recordTabSession, resolveAgentSession, resolveAgentSessionAccount, notePaneLeftClaude, resolvePaneClaude, notePaneTool, resolvePaneSegments } from '../../lib/agent-session-map.js';
import { writeTabHandoff, readTabHandoff, resolveTabSeed, paneHandoffState, contextTokensFromUsage, ecoModeDefault, applyPaneHandoffToggle, readHandoffRecord, shouldRotateForHandoff, ecoPlusDefault, appendLowered, SPAWN_MODEL_ENV } from '../../lib/context-watch.js';
import { ecoPlusKeepEnv, parseModelSource, resolveSpawnModel, type ModelSource } from '../../lib/eco-plus.js';
import { renderModelsBlock, superModelsState, superModelsTurn, type EcoModelsState } from '../../lib/super/models-block.js';
import { handleRotationAtResult, rotationFinished } from './handoff-rotation.js';
import { clearFresh, hasFreshLatch, isRotating, markFreshDelivered, stopRotating } from '../../lib/super/fresh-session.js';
import { readSetupConfig } from '../../lib/setup-config.js';
import { advanceHandoffRun, failHandoffRun, handoffProgressFrame, type HandoffRun } from '../../lib/handoff-progress.js';
import { safeChildPath } from '../safe-path.js';
import { sessionWorktreeRoot } from '../session-worktree.js';
import { resolveChatReference, isInside } from '../chat-reference-path.js';
import { CHAT_SURFACE_BRIEFING, SUPER_CHILD_BRIEFING, SUPER_CHILD_BRIEFING_LEAN, chatSurfaceReferenceReadRule, superChildSurfaceBriefing, writeChatSurfaceReference } from '../chat-surface.js';
import { CardFeedbackTracker, endedClean, feedbackTurn } from '../card-feedback.js';
import { onUndelivered, takeUndelivered, undeliveredNote } from '../../lib/super/undelivered.js';
import { recordAgentSession, recordStageHomeSession } from '../../lib/local-store.js';
import { noteTranscript } from '../../lib/agents/work-trace.js';
import { queueDerive } from './agent-work.js';
import { getRunTarget } from '../../lib/automations/store.js';
import { isGlobalAgentHere, listGlobalAgentSlugs } from '../../lib/agents/scope.js';
import { agentChatLevelArgs, agentLevelToFollow, parseCardRef, parseChatAgent, prepareAgentChat, prepareCardChat, type CardRef } from '../../lib/whiteboards/card-chat.js';
import { onAgentLevel } from '../../lib/agents/level-follow.js';
import { briefingOwnerFp, buildOwnerBlock, ownerBlockTurn, ownerBriefingSection, ownerCard, ownerEverSet, ownerHolding, ownerSubjectFor, renderOwnerBlock, type OwnerHeld, type OwnerRef } from '../../lib/agents/owner-block.js';
import { SUPER_SUBJECT } from '../../lib/agents/scorecard.js';
import { briefingWatchFp, buildWatchBlock, watchBlockTurn, watchCard, watchEverSet, watchHolding, type WatchHeld } from '../../lib/agents/watch-block.js';
import { agentPath } from '../../lib/agents/store.js';
import { globalAgentPath } from '../../lib/agents/scope.js';
import { automationsRegistryPath } from '../../lib/automations/registry.js';
import { chatSubagents } from '../../lib/automations/chat-subagents.js';
import {
  chatSpawnRoster, collectTeam, memberCallState, promptOwnerText, renderSuperTeamBlock, superOwnerTurnBlocks, superSpawnTeamBlock, superTeamState, teamBlockFingerprint, teamFingerprint,
} from '../../lib/agents/team-roster.js';
import { childToolsBlock, refreshSuperTools, superOwnerToolsBlock, toolsBlockFingerprint, toolsBlockNow } from '../../lib/super/tools-block.js';
import {
  FIRST_READ_LIVE_BLOCK, SUPER_BRIEF_REV, SUPER_BRIEF_REV_V1, SUPER_BRIEF_TEXT, SUPER_BRIEF_TEXT_V1, memberSlotOf, modeBriefing,
  superMemberBriefing, superMemberBriefingV1, type ChatMode,
} from '../chat-modes.js';
import { memoryVersion } from '../../lib/memory-version.js';
import { appChatBriefing } from '../chat-surface.js';
import { heldModeFromTranscript, modeNoteHookOutput, modeNoteSettings, modeNoteSources, modeSwitchNote, superBriefState } from '../chat-mode-drift.js';
import { worktreeIsolationAllowed } from '../../lib/worktree-gate.js';
import { autoModeSettings } from '../../lib/auto-mode-rules.js';
import { clearSessionCheckout, enterSessionCheckout, exitSessionCheckout } from '../../lib/session-cwd.js';
import { describeFreshStart, freshSessionOnDefaultBranch } from '../../lib/session-start-branch.js';
import { createWorktreeWatcher } from '../worktree-frames.js';
import { createBrowserMirror } from '../browser-mirror.js';
import { browserPlan, prepareBrowserOverride, preparePanelAttach, type BrowserVariant } from '../../lib/browser-override.js';
import { mintPanelToken, noteSuperBrowserCall, noteSuperTurnEnd, panelAttachWanted, panelEndpointUp, panelFrameAck, subscribePanel, superBrowserVerb } from '../panel-browser.js';
import { existingProfile, identityOfMember, type BrowserIdentity } from '../../lib/browser-profiles.js';
import { heldBrowserVariant, reconcileBrowser, type NotedVariant } from '../chat-browser-note.js';
import {
  describeCheckoutClaim, describeCheckoutReset, readCheckoutDirective, readEditPaths,
} from '../checkout-directive.js';
import { clearSessionEdits, recordSessionEdit } from '../../lib/session-edits.js';
import { superPaneOf } from '../../lib/pane-of.js';
import { forgetSessionFacts, readSessionFactsAsync } from '../../lib/session-facts.js';
import { tabSessionEnv } from '../../lib/session-origin.js';
import { claudeAwarePath } from '../../lib/claude-path.js';
import { claudeCommand, settingsByEnvRef, shellWord } from '../../lib/claude-launch.js';
import { killPortable } from '../../lib/proc.js';
import { claudeAuthWatcher } from '../../lib/claude-auth-watch.js';
import { claudeAuthStatus } from '../../lib/claude-auth.js';
import {
  accountEnvFor, autoSwitchEnabled, isRealHomeConfigDir, listClaudeAccounts, resolveConfigDir, sandboxDirFor,
  switchStrategyFor, switchWeightsFor,
} from '../../lib/claude-accounts.js';
import { claudeRules, codexRules } from '../../lib/account-rules.js';
import { armsOnRefusal, continuesAtReset, createResumeAtReset, RESET_CONTINUE_TEXT, RESUME_GRACE_MS } from '../../lib/resume-at-reset.js';
import { dropResumeRecord, readResumeRecord, registerResumePane, saveResumeRecord } from '../../lib/resume-record.js';
import { isServerTurnText } from '../../lib/usage-readers.js';
import { ensureSandbox } from '../../lib/claude-account-sandbox.js';
import { mcpStoreFiles, storeFileRefs, storeServers } from '../../lib/mcp-store.js';
import { recordConnectorUrls } from '../../lib/mcp-connectors.js';
import { McpControl, isSafeAuthUrl, readStatusCache, redactContextFor, redactStatus, routeChildLine, writeStatusCache } from '../../lib/mcp-live.js';
import { registerMcpSession } from '../../lib/mcp-renew.js';
import { signInFollowUp } from './agent-mcp.js';
import { offCardQuestionFrame } from '../../lib/card-standalone.js';
import { planQuestionFrame } from '../../lib/plan-question.js';
import { removeMcpHealth, writeMcpHealth } from '../../lib/mcp-health.js';
import { isUsableServerName, type McpLiveServer } from '../../lib/mcp-wire.js';
import { probeAccountForDecision, type ProbeOutcome } from '../../lib/claude-usage-probe.js';
import { otherAccountSignedIn, readUsageLimits, usageReadingIsCurrent, type UsageLimitsResponse } from '../../lib/claude-usage.js';
import {
  SWITCH_THRESHOLD_PERCENT, chooseAccount, livePercents, pickRoomLeft, provenPastThreshold, shouldProbe, shouldSwitchAway, type AccountReading, type ChooseResult,
} from '../../lib/claude-account-switch.js';
import { isCliOwnLine, readLimitSignal, type LimitSignal } from '../../lib/claude-limit-signal.js';
import { clearSignedOut, isAuthFailureFrame, recordSignedOut } from '../../lib/claude-signed-out.js';
import { BACKGROUND_CUT_TEXT, RESUME_TEXT, dropFromOutbox, keepWorkAcrossRelaunch } from '../../lib/super/outbox.js';
import { clipLine, firstLineOf, lastLineOf } from '../../lib/super/last-line.js';
import { clearAccountRejection, readAccountRejections, recordAccountRejection } from '../../lib/claude-limit-rejections.js';
import { meterEndsRefusal, meterShowsRoomSince, readUsageMeter, readUsageMeterFrame, recordUsageMeter } from '../../lib/claude-usage-meter.js';
import { chatSpawnAccount } from '../../lib/automations/account.js';
import { appChatUpgrade } from '../apps/app-chat-gate.js';
import { APP_CHAT_MAX_LIVE, appChatHasRoom, prepareAppChat, reserveAppChat, userChatDefaults, type AppChatEnvelope } from '../../lib/apps/assistant.js';
import { appChatRoot, lookupAppChat, lookupAppChatOf, newestAppChat, rotateAppChat, type AppChatRecord } from '../../lib/apps/chat-store.js';
import { getApp, real } from '../../lib/apps/registry.js';
import { appDataDir, isInsideAppsData } from '../../lib/apps/data-dir.js';
import { cliAwarePath } from '../../lib/automations/cli-path.js';
import { clearToolSignedOut, readToolRejections, recordToolRejection, recordToolSignedOut } from '../../lib/account-switch.js';
import { isAccountTool, toolSwitchFor } from '../../lib/tool-switch.js';
import { isInstanceTool, type InstanceTool } from '../../lib/instance-accounts.js';
import { instanceHistory, instanceThreadAccount, instanceThreadPath } from '../../lib/t3-bridge/instance-threads.js';
import { readSubagentLog } from '../../lib/t3-bridge/subagent-log.js';
import { planReplacement } from '../../lib/t3-bridge/replace-session.js';
import { automationCacheDir, isSafeAutomationSlug, readAutomationCache } from '../../lib/automations/store.js';
import { isAutomationBoundSession } from '../../lib/automations/session-registry.js';
import { taskOfAnySession } from '../../lib/agents/task-starter.js';
import { resolveBoardAssets } from './knowledge.js';
import { isTrustedRemotePeer } from '../remote-access.js';
import { globalHomeAdmits, globalHomeIsReady, isGlobalHomeRoot } from './global-team.js';
import { GLOBAL_HOME_BRIEFING, isGlobalTeamVault } from '../../lib/global-team/home.js';
import { assistantContextRoot, assistantExists, isAssistantVault, readAssistantConfig, DEFAULT_ASSISTANT_CONFIG, DEFAULT_ASSISTANT_MODEL, type Autonomy } from '../../lib/assistant/home.js';
import { listCards, onCardsChange } from '../../lib/cards/records.js';
import { flushHeldReports } from '../runs/delivery.js';
import { ensureCards } from './run-terminal.js';
import { assistantText, getChat, heavyStepLeft, heavyStepOf, noteHeavyStep, parkBackgroundCount, registerChat, isDelegatedConversation, listChats, registerBackgroundStopper, registerChatInjector, registerCrewHandle, registerRequestAnswerer, telegramRefs, type ChatEntry, type ChatHandle, type ChatStatus } from '../../lib/assistant/chat-registry.js';
import { openCrewSeat, serverTurnNotes } from './crew-binding.js';
import { parseTelegramPrefix, withTelegramRef, type HubResult, type InjectedSource } from '../../lib/telegram/contract.js';
import { appendOwnerTurn, newOwnerTurnId, type OwnerTurnLine, type OwnerTurnVia } from '../../lib/owner-words.js';
import { roomRequestOf } from '../../lib/telegram/rooms.js';
import { takeSuperReactionBlock } from '../../lib/telegram/reactions.js';
import { resolveRecallMode, type RecallMode } from '../../cli/commands/sleep.js';
import { assistantToken, clearTaint, markTainted, setAssistantSurface } from '../../lib/assistant/session-state.js';
import { collectRoster, renderRoster } from '../../lib/assistant/roster.js';
import { deliverResult, failAllCommands } from '../../lib/assistant/relay.js';
import { attachAssistantInbox } from '../../lib/assistant/delegations.js';
import { DEFAULT_AGENT_AUTONOMY, FIRST_READ_ENV, MEMBER_CREW_ENV, MEMBER_SUPER_ENV, SUPER_CREW_ENV } from '../../lib/automations/types.js';
import { brainHasLink, firstReadEnvelope, firstReadPluginDir, type FirstReadEnvelope } from '../../lib/first-read.js';
import { SUPER_VERB_ALLOWED, levelChatMode, levelPermissionArgs, narrowerMode } from '../../lib/agents/permission.js';
import { memberLastRun, phoneMemberRow } from '../../lib/super/member-summary.js';
import { memberPhotoStamp, projectLogoStamp } from '../../lib/super/phone-pictures.js';
import type { SuperMemberSummary } from '../../lib/super/types.js';
import { consumeCrewTicket, consumeFirstReadTicket, firstReadLockHeld, membersDelegating } from '../../lib/super/delegating.js';
import { noteChatChannel, noteOwnerChannel, noteRefChannel } from '../../lib/owner-channel.js';
import { isOwnerWords, noteOwnerOnPhone } from '../../lib/telegram/back-at-mac.js';
import { isFirstReadChild, isSleepChild, isSuperChild, superFirstReadRunning } from '../../lib/super/store.js';
import { crewBridgeMode, crewToolRefusal, narrowestMode } from '../../lib/super/member-crew.js';
import { ordinaryWorkAllows, ordinaryWorkMode } from '../../lib/super/ordinary-work.js';
import { clearSuperNote, delegatedChildMcp, handedOverChildRoot, isHandedOverChild, keyOfRef, mainRootOf, memberOfSuperId, peekSuperNote, readSuperState, setPhoneHoldsProbe, superEntry, superIdOfMember, superIndex, superOfChild, superOfEnded, superOfSession } from '../../lib/super/store.js';
import { remoteViewOf } from './super-remote.js';
import { printedRefs, telegramTurnBlock } from '../../lib/super/telegram-turn.js';
import { telegramHub } from '../telegram/hub.js';
import { ownerLanguageBlock, withOwnerLanguage } from '../../lib/super/owner-language.js';
import { OWNER_VOICE_TEXT, SUPER_FRAME_EVENT, SUPER_NOTE_TEXT, aboutHeads, msgRef, ownerMsgBlock, partRefs } from '../../lib/super/types.js';
import { noteOwnerWords, waitingCards } from '../../lib/super/owner-consent.js';
import { ChatPeers, drivingFrameType, quietErrors } from '../../lib/handsfree/mac/peers.js';
import { childDigestName, digestSentKey, MIRROR_CLOSE_ENDED, mirrorCarriesLine, MirrorSet, mirrorOwnerText, ownerEchoFrame, phoneLiveChats, type PhoneMemberSuper, type PhoneSuperRecord, opensSession, phoneSuperOpen, stageImageItems, stageMediaFrame, superDigestFor, superDigestFrame } from '../../lib/super/phone-mirror.js';
import {
  attachSuperInbox, isOwnerProse, markSuperEventTurn, recallOthersTurn, superOthersTurn, noteNoticeDelivery, noteChatStarted, noteChildMcpGrant, noteChildModel, noteChildStartFailed, noteSuperOwnerMsg, superTurnWho, superAskOthers, superOwnerMsgEntry, setMirrorProbe, setSuperDigestSink, ownerAbouts, superAnswerDigest, superAskStillOpen, superAsksBeside, superStepTargets, superKnownLanguage, superOwedBlock, superOwnerMarksBlock, superOwnerMarksCarried, superOwnerMarksReturned, superOwnerLanguage, superOwnerOwes, superOwnerSpoke, superSaid, superSanitizeOpts, superSocketAttached, superTurnEnded, superTurnMark, superTurnQuiet, superVaultName, chatVaultName,
  childHasOpenCard, deliverHeldOwnerReceipts, lookupOwnerCard, noteChildEnding, noteChildParking, ownerCardLiveEdge, ownerItemRecord, retryHeldOwnerCards,
} from '../../lib/super/inbox.js';
import { SUPER_ANSWER_PREFIX, answerOwnerItem } from '../../lib/super/answer.js';
import { lastTurnOthers, noteSlackAsOwner } from '../../lib/slack/as-owner.js';
import { scopeOfContextRoot } from '../../lib/telegram/config.js';
import { registerOwnerCardLookup, registerOwnerItemCloser, registerOwnerReceiptDeliverer } from '../owner-receipts.js';
import { isOwnerCardKind, noteSuperSend, takeSuperSend } from '../../lib/super/owner-wait.js';
import type { OwnerReceiptMark } from '../../lib/assistant/chat-registry.js';
import { listNotchEvents, lookingAt, recordAccountSwitch } from '../../lib/assistant/notch-inbox.js';
import { buildLiveContextParts } from '../../lib/assistant/live-context.js';
import { readTail, seedForConversation } from '../../lib/assistant/chat-seed.js';
import { seededTail, superRowFacts, type RowTail } from '../../lib/super/row-facts.js';
import { unseenReplies } from '../../lib/super/read-marks.js';
import { ensureComputerMcpConfig } from '../../lib/assistant/computer-mcp.js';
import {
  childMcpNarrowed, childMcpNeedingSignIn, childMcpOfferLine, connectorListSettled, connectorOnAccount, connectorListSettleMs, connectorRulesFor, knownChildMcp, knownMcpServers, leanAllowlist, mcpFileNames, mcpCardServers, mcpDrift, mcpGrantFor, parseMcpNames, projectMcpJson, removeLeanMcpConfig, sweepLeanMcpDir, unloadedConnectors, writeLeanMcpConfig,
} from '../../lib/super/lean-mcp.js';
import { openRequest } from '../../lib/super/request-answer.js';
import { deliverHubResult, deliverSuperResult, deliverWindowResult, mintWindowToken, setWindowControlBase, tokensOfSession, windowControlBaseKnown } from '../../lib/window-control.js';
import { dropChatStage, noteChatBrowserTabs, noteChatTurnEnd, registerChatBrowser } from '../chat-panel.js';
import { runningAutomations, unreadAutomationPosts } from '../assistant-inbox.js';
import {
  CUT_KILL_GRACE_MS, chatEndingHeld, detachBusyCapMs, detachIdleMs, PHONE_KEEP_MS, findLiveChat, liveChatsSnapshot, markLiveChatDraining, markTurnEnded, markTurnStarted, registerLiveChat,
  signalGroup, unregisterLiveChat, wsPingMs, type LiveChatEntry,
} from './agent-chat-live.js';
import { scanChunk } from '../../lib/transcript-sessions.js';
import { parseCodexRolloutHistory } from '../../lib/t3-bridge/codex-history.js';
import { codexThreadOwnership, findCodexRollout } from '../../lib/t3-bridge/codex-threads.js';
import { codexHistoryFor } from '../../lib/t3-bridge/codex-history-route.js';
import { mergePaneThread, pastParts, paneThreadRev } from '../../lib/pane-thread.js';
import type { PaneSegment } from '../../lib/agent-session-map.js';
import { bridgeChatCommand, bridgeResumeTarget } from '../../lib/t3-bridge/spawn.js';
import { HeadlessSocket, OPEN_FAILED } from '../headless-super.js';
import { pruneToolHandoffSeeds } from '../../lib/t3-bridge/tool-handoff.js';
import { NO_ENV_GATE, codexEnvGateGap } from '../../lib/t3-bridge/env-gate.js';
import { bridgeNode, nodeTooOldMessage } from '../../lib/t3-bridge/node-floor.js';
import { codexStartProblem } from '../../lib/codex-bin.js';
import { readAgentUiSettings } from './launcher.js';
import { linkedWritableRoots } from '../../lib/t3-bridge/roots.js';
import { CODEX_THREAD_RE } from '../../lib/t3-bridge/codex-threads.js';
const isCodexThreadId = (id: string): boolean => CODEX_THREAD_RE.test(id);
import { workBesidesStep } from '../child-shells.js';
import { registerParkable, parkFocusGraceMs, PARK_ANSWER_MS, type ParkOptions, type ParkOutcome } from '../chat-park.js';
import {
  isLoopback, isSameOriginStrict, isCrossSiteRequest, requireLocalDesktop, requireOwnerWindow, rejectUpgrade, resolveVaultProjectRoot, projectRootOf,
  sanitizeUuid, sanitizeModel, sanitizeEffort, sanitizeChatMode, sanitizePrompt, sanitizeAccountId,
  claudeConversationExists, redeemPromptToken, findFirstTranscriptPath,
} from './agent-spawn-shared.js';

/**
 * The AskUserQuestion capabilities the Chat card renders, switched on in the CLI.
 *
 * Both are host opt-ins the CLI keeps OFF unless told (read from 2.1.281; `claude -p` runs
 * as the `sdk-cli` entrypoint, which is on the CLI's allow-list for the extended schema):
 *   • `CLAUDE_CODE_QUESTION_EXTENDED` — a one-line `title` over the card, a per-question
 *     `description`, and `text`/`number` questions. The title and description are what let
 *     a card be answered cold: with several sessions running, the owner reaches a question
 *     from a notification without having read the turn that led to it.
 *   • `CLAUDE_CODE_QUESTION_PREVIEW_FORMAT=html` — tells the model an option may carry an
 *     HTML `preview`, which the card draws as an A/B/C board (and the CLI validates as a
 *     self-contained fragment). Without the variable, `-p` sessions get no preview guidance.
 * Spread AFTER `process.env` on purpose: this is the Chat card's contract, not a
 * preference — an inherited value (say `markdown`) would have the model write previews the
 * card cannot draw.
 */
export const CHAT_QUESTION_ENV: Readonly<Record<string, string>> = Object.freeze({
  CLAUDE_CODE_QUESTION_EXTENDED: '1',
  CLAUDE_CODE_QUESTION_PREVIEW_FORMAT: 'html',
});

/**
 * Agent Chat (beta) — the headless counterpart to the embedded PTY terminal
 * (`agent-terminal.ts`). Instead of a real TUI, this bridges a WebSocket to a
 * `claude -p --input-format stream-json --output-format stream-json` child process:
 * the server relays claude's NDJSON stdout lines to the client VERBATIM (the client owns
 * parsing — see `dashboard/src/lib/chatProtocol.ts`) and translates a small set of
 * simplified client control frames (user message / permission or question answer /
 * interrupt) into the stdin frames claude expects.
 *
 * Same trust model as the PTY bridge: desktop-gated (`DREAMCONTEXT_DESKTOP=1`) +
 * loopback-only + vault-scoped, spawned from strictly-sanitized request input (see
 * `agent-spawn-shared.ts`). Never ships to the browser/npm dashboard build.
 *
 * Same identity registry as the terminal: chat sessions pin/resume through the
 * `agent-session-map` (roster id → live conversation id) via `DREAMCONTEXT_TAB_SESSION`,
 * so a chat and a terminal session both resolve through the SAME map and the
 * SessionStart/Stop hooks fire exactly as they do for a terminal-spawned `claude`.
 */

// ─── Live-conversation guard (chat's OWN set — see agent-chat.ts's dependency-map row:
//    this does NOT share agent-terminal.ts's Set, a documented beta limitation) ────────

// ─── Slash-command list cache (per project) ──────────────────────────────────────────
//
// `claude -p --input-format stream-json` emits `system:init` — the frame carrying
// `slash_commands` — only AFTER its first stdin USER frame, not at process start
// (empirically verified on 2.1.220: a `control_request` gets a `control_response` but no
// init). So a freshly-opened chat has no command list until the user has already sent a
// message — exactly backwards for a `/` autocomplete, which is most wanted on the FIRST
// message.
//
// The fix is a cache, never a hardcoded list: whatever the CLI reported for this project
// last time is replayed to a new session immediately, and every real init overwrites it.
// Worst case it is one session stale (a command added since the last turn); cold start on a
// project that has never run a turn simply has no menu, which is honest.

const SLASH_CACHE_FILE = '.slash-commands.json';

function slashCachePath(contextRoot: string): string {
  return join(contextRoot, 'state', SLASH_CACHE_FILE);
}

function readSlashCache(contextRoot: string): string[] | null {
  try {
    const raw = JSON.parse(readFileSync(slashCachePath(contextRoot), 'utf-8')) as { commands?: unknown };
    const list = Array.isArray(raw.commands) ? raw.commands.filter((c): c is string => typeof c === 'string' && !!c) : [];
    return list.length ? list : null;
  } catch { return null; }
}

function writeSlashCache(contextRoot: string, commands: string[]): void {
  try { writeFileSync(slashCachePath(contextRoot), JSON.stringify({ commands }), 'utf-8'); } catch { /* best-effort */ }
}

/**
 * `GET /api/agent/slash-commands` → `{ commands }`: the same cached list a new chat is
 * handed at connect, for a composer that has NO chat process to be handed it — the
 * `#agents` channel and its thread panel. Their `/` menu offers this project's skills and
 * commands from the same source the chat's does, so the two menus cannot disagree.
 * An empty list on a project that has never run a turn, exactly as a cold chat gets.
 */
export async function handleAgentSlashCommands(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string | null,
): Promise<void> {
  sendJson(res, 200, { commands: (contextRoot ? readSlashCache(contextRoot) : null) ?? [] });
}

/** Conversation ids currently attached to a live chat process in THIS server. Prevents
 *  two chat sessions from double-attaching the same conversation (a Claude conversation
 *  must have at most one writer). Does NOT know about the terminal route's own Set —
 *  a chat and a terminal resuming the SAME conversation concurrently is a known beta
 *  limitation (see the task's Constraints), not something this guards against. */
const liveConversations = new Set<string>();

/**
 * How long a resuming upgrade will wait for the PREVIOUS holder of that conversation to let
 * go before giving up and taking the old fall-through.
 *
 * ── The race this closes ───────────────────────────────────────────────────────────────
 * Every respawn-in-place path — the account-switch restart, "Session ended → Resume", the
 * Basic/Plan/Develop mode switch — disposes the old session and opens the new socket in the
 * SAME tick. The old session's hold is released promptly (`onSocketGone`, which is exactly
 * why that release does not wait out the drain), but "promptly" is the server noticing a
 * socket close, and the new upgrade is a fresh connection racing it. Either can land first.
 *
 * When the upgrade wins, `startChatSession` reads a conversation that is still marked live
 * and falls all the way through: `resumeTarget` is blocked by the hold, and `freshPin` is
 * blocked because the transcript EXISTS — so `idArg` comes out EMPTY and the spawn silently
 * starts a brand-new, unpinned conversation. The user's transcript is not resumed and the
 * new one is not even resumable. Observed live: two consecutive runs of
 * `verify:claude-auth-switch`, one landing on `--resume <id>` and the next on no id at all.
 *
 * Waiting is the fix rather than weakening the guard, because the guard is right: a
 * conversation must have at most one writer. This only ever delays an upgrade that (a) asked
 * to resume, (b) names a conversation with a real transcript, and (c) finds it still held —
 * so the ordinary case costs one Set lookup and no delay whatsoever. A genuine double-attach
 * (a chat and a terminal on one conversation, the documented beta limitation) still ends in
 * the same fall-through it always did, just 1.5s later.
 */
export const RESUME_HANDOFF_WAIT_MS = 1500;
const RESUME_HANDOFF_POLL_MS = 25;

/**
 * Minimum number of polls that must actually RUN before the wait may give up, regardless of
 * what the clock says.
 *
 * A wall-clock deadline alone is the wrong instrument here, and the case that proves it is
 * the one the owner hit: a permission switch used to respawn EVERY chat in the vault at once,
 * so the event loop went into a burst of synchronous `child_process.spawn` + briefing-file
 * writes. Nothing polls while the loop is blocked, and `Date.now()` keeps moving — so the
 * budget could be spent entirely inside one block, the loop exits on its very first check
 * with the conversation still held, and `startChatSession` takes the silent fall-through:
 * `idArg` empty, a BRAND-NEW unpinned conversation, the transcript orphaned. The tab keeps
 * its pinned id while the live conversation is somewhere else, so the pane comes back blank
 * and stays blank.
 *
 * Counting polls makes the budget mean "we looked this many times", which is what the wait
 * was always trying to say. On an unblocked loop the two agree and the ordinary case still
 * costs one Set lookup and no delay.
 */
const RESUME_HANDOFF_MIN_POLLS = Math.ceil(RESUME_HANDOFF_WAIT_MS / RESUME_HANDOFF_POLL_MS);

/**
 * Give the previous holder of `resumeId`'s conversation a moment to release it.
 *
 * Resolves as soon as nothing holds it (the overwhelmingly common case: immediately), or
 * after {@link RESUME_HANDOFF_WAIT_MS}. Both candidate ids are considered — the tab-session
 * map's answer and the pinned id itself — because `startChatSession` will try both, and a
 * hold on either is what makes it fall through.
 */
async function awaitResumeHandoff(contextRoot: string, resumeId: string): Promise<void> {
  if (!resumeId) return;
  const mapped = resolveAgentSession(contextRoot, resumeId);
  // Only conversations that actually EXIST can produce the bad fall-through, so an id with no
  // transcript never costs a wait, unless a live child still holds it: a respawn of a conversation
  // that has not written its transcript yet (a stage respawned at a new autonomy level before its
  // first answer) would otherwise be refused as held instead of waiting out the hand-off.
  const candidates = [mapped, resumeId].filter((c) => c && (claudeConversationExists(c) || liveConversations.has(c)));
  if (!candidates.length) return;
  const deadline = Date.now() + RESUME_HANDOFF_WAIT_MS;
  let polls = 0;
  while (candidates.some((c) => liveConversations.has(c))
    && (polls < RESUME_HANDOFF_MIN_POLLS || Date.now() < deadline)) {
    polls += 1;
    await new Promise((r) => { setTimeout(r, RESUME_HANDOFF_POLL_MS); });
  }
  // Giving up here is not fatal on its own, but it IS the doorway to the silent fall-through
  // described on RESUME_HANDOFF_MIN_POLLS — and that failure is invisible from the outside
  // (a blank pane, no error). Say so in the log so the next report has something to stand on.
  if (candidates.some((c) => liveConversations.has(c))) {
    console.warn(`[agent-chat] resume hand-off timed out after ${polls} polls — ${resumeId} is still held; this resume may start an unpinned conversation.`);
  }
}

/** The tool_use ids a `user` frame's tool_result blocks answer. */
export function toolResultIds(frame: Record<string, unknown>): string[] {
  const msg = frame.message as { content?: unknown } | undefined;
  if (!msg || !Array.isArray(msg.content)) return [];
  return msg.content
    .filter((b): b is Record<string, unknown> => !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'tool_result')
    .map((b) => b.tool_use_id)
    .filter((id): id is string => typeof id === 'string');
}

// ─── Permission mode (identical rule to the terminal — agent-terminal.ts:1206) ────────

/** No-bypass chat maps to Auto (`auto`); bypass maps to `bypassPermissions` — the same
 *  two-mode contract the embedded terminal uses (agent-terminal.ts:209/1148).
 *
 *  It must be `auto`, NOT `acceptEdits`. They are different modes on the CLI's list
 *  (2.1.220: acceptEdits | auto | bypassPermissions | manual | dontAsk | plan) and only
 *  `auto` means what the composer's Auto card promises ("edits auto-approved, risky
 *  commands still ask"). Verified against 2.1.220 in a stream-json session with
 *  `--permission-prompt-tool stdio`: under `acceptEdits`, `npm --version` and a `curl`
 *  each raised a `can_use_tool` prompt (only the file-writing command went through
 *  unasked); under `auto` the same four commands ran with no prompt at all. Chat shipped
 *  `acceptEdits` while the terminal had already moved to `auto`, so Auto chats asked for
 *  approval on essentially every non-edit command.
 *
 *  Exported pure so it is unit-testable in isolation (AC11's permission-mode mapping test). */
export function permissionModeFor(bypass: boolean): 'bypassPermissions' | 'auto' {
  return bypass ? 'bypassPermissions' : 'auto';
}

/** The dreamcontext Assistant's OWN claude permission mode follows its autonomy setting, not
 *  the pane's bypass switch: `ask` → `default` (every prompt surfaces in the notch), `auto` →
 *  `auto`, `bypass` → `bypassPermissions`. CLI mutations it runs (`vaults add`, `init`,
 *  `connections …`) are governed by this same mode. */
export function assistantPermissionMode(autonomy: Autonomy): 'default' | 'auto' | 'bypassPermissions' {
  return autonomy === 'bypass' ? 'bypassPermissions' : autonomy === 'auto' ? 'auto' : 'default';
}

/**
 * Pre-approval for the Assistant's own verbs, under `auto` ONLY. Under auto, every
 * `dreamcontext assistant …` Bash call otherwise pays the auto-mode classifier (measured
 * 11-26 s each on Spidey's context). The matcher refuses compound commands (`;`, `&&`, `|`,
 * `$(…)`, a second line — security review 2026-09-27), and the server's gated()/decide()
 * stays the real guard for send/answer/broadcast. `ask` keeps prompting for every other verb
 * (the CLI prompt IS the approval for the free verbs there), but the READS pass: a recall, an
 * index or a file read writes nothing, and asking the owner before each one is the slowness
 * they asked to remove (owner, 2026-10-17). `bypass` needs nothing. Never on any other spawn.
 */
export const ASSISTANT_READ_TOOLS = ['recall', 'index', 'read', 'apps'].map((v) => `Bash(dreamcontext assistant ${v}:*)`);

export function assistantAllowedTools(autonomy: Autonomy): string[] {
  if (autonomy === 'auto') return ['--allowedTools', 'Bash(dreamcontext assistant:*)'];
  if (autonomy === 'ask') return ['--allowedTools', ASSISTANT_READ_TOOLS.join(',')];
  return [];
}

/**
 * Who may open a chat in `super` mode (plan-r7 D3, plan-r10 1): exactly ONE recorded session per
 * super, by pin or resume id. The project's own Super (no `chatAgent`): the session
 * `POST /api/super/enable` minted. A member's Super (`chatAgent: <slug>`): the session its record
 * was born with (`POST /api/super/member`, or main's first `team ask`). A same-id respawn passes;
 * any other id is a second super (409), and so is a super with no session recorded yet. Never from
 * the phone (403: the stage is the desktop's). Read from the in-memory index (no disk on the
 * upgrade path).
 */
export function superUpgradeRefusal(o: {
  mode: string; phone: boolean; contextRoot: string; resumeId: string; sessionId: string; chatAgent?: string | null; home?: string;
}): 403 | 409 | null {
  if (o.mode !== 'super') return null;
  if (o.phone) return 403;
  const entry = superEntry(o.contextRoot, o.chatAgent ? superIdOfMember(o.chatAgent) : 'main');
  const asked = o.resumeId || o.sessionId;
  if (!entry.session || asked !== entry.session) return 409;
  // A member turned off or waiting for its approval card has no Super (review 2026-11-02): a
  // Resume or a reattach fallback must not bring back the chat `stopMemberSuper` ended, to run on
  // what the owner types. Its record says off first (no disk); its manifest is read only for a
  // member Super, and an unreadable one refuses.
  if (o.chatAgent) {
    if (!entry.enabled) return 409;
    try {
      const call = memberCallState(o.contextRoot, o.chatAgent, o.home).state;
      if (call === 'off' || call === 'needs-approval' || call === 'not_owner') return 409;
    } catch { return 409; }
  }
  return null;
}

/**
 * A desktop open that names a Super's OWN conversation (main's or a member's, while it is on) in
 * any mode but `super`: refused (409). A Super's conversation runs only as that Super. Opened as a
 * plain chat tab (a session link that landed before the window held the member's record, owner
 * 2026-11-16, Ege), it ran with no injector, so his Telegram messages never reached it; it
 * superseded the real Super, was parked like any idle tab, and left the member's stage blank.
 * The phone is decided before this (`phoneSuperOpen`: a mirror or a refusal).
 */
export function plainOpenOfSuperRefusal(o: { mode: string; phone: boolean; contextRoot: string; resumeId: string; sessionId: string }): 409 | null {
  if (o.mode === 'super' || o.phone) return null;
  const ids = [o.resumeId, o.sessionId].filter(Boolean);
  if (!ids.length) return null;
  for (const e of superIndex(o.contextRoot).values()) {
    if (e.enabled && e.session && ids.includes(e.session)) return 409;
  }
  return null;
}

/**
 * What the owner reads when a desktop open of a Super is refused. A refused HTTP upgrade reaches
 * the browser as a bare dropped socket with no status, so the pane retried it forever on
 * "Reconnecting…" (field 2026-12-15: a Super moved to Codex under a new id, refused 409 on every
 * try). The refusal now rides the socket as an error frame the chat shows, and the retry stops.
 */
export function superOpenRefusalText(kind: 'second' | 'plain'): string {
  return kind === 'second'
    ? 'This Super Agent could not start here: it is not the project\'s current Super Agent conversation, or it is turned off. Open the Super Agent again from the sidebar.'
    : 'This chat is the project\'s Super Agent, so it opens only as the Super Agent. Open it from the Super Agent in the sidebar.';
}

/** Refuse a desktop chat open WITH its reason: the handshake completes, one `_meta` error frame
 *  says why, and the socket closes, so the pane shows the reason and does not reconnect. */
function refuseChatOpen(req: IncomingMessage, socket: Duplex, head: Buffer, code: number, message: string): void {
  void (async () => {
    let WebSocketServer: typeof import('ws').WebSocketServer;
    try { ({ WebSocketServer } = await import('ws')); }
    catch { rejectUpgrade(socket, code); return; }
    new WebSocketServer({ noServer: true }).handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => { /* the close is what counts */ });
      noteChatSocketOpen(socket, ws);
      noteChatSocketCut(ws, 'super_refused');
      try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'super_refused', message })); } catch { /* gone */ }
      try { ws.close(); } catch { /* gone */ }
    });
  })().catch((err) => { upgradeBroke(req, socket, head, err); });
}

const openErrorText = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 300);

/** The one log line of a chat that could not open: the error, where it was thrown, and anything its
 *  undo could not release. */
function logOpenFailed(session: string, err: unknown, left: readonly string[] = []): void {
  const at = String((err as Error)?.stack ?? '').split('\n').find((l) => l.trim().startsWith('at '))?.trim().slice(0, 200);
  appendOpenLog('chat_open_failed', { session: session.slice(0, 8), error: openErrorText(err), ...(at ? { at } : {}), ...(left.length ? { left } : {}) });
}

/** Say in the chat why it did not open, and close it. A `_meta` error is the pane's end: it shows
 *  the words and stops reconnecting. The error's own text stays on this Mac's screens. */
function sayOpenFailed(ws: import('ws').WebSocket, err: unknown): void {
  const why = socketLoopback.get(ws) ? ` (${openErrorText(err)})` : '';
  // No other listener is left: a protocol error here must not be an unhandled 'error'.
  ws.on('error', () => { /* the close is what counts */ });
  noteChatSocketCut(ws, OPEN_FAILED);
  try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: OPEN_FAILED, message: `This chat could not open because of an error in dreamcontext${why}. Your other chats keep running. Press Resume to try again.` })); } catch { /* gone */ }
  try { ws.close(); } catch { /* gone */ }
  const t = setTimeout(() => { try { ws.terminate?.(); } catch { /* gone */ } }, 1000);
  t.unref?.();
}

/**
 * An upgrade threw outside `startChatSession`: this connection ends with its reason, the server goes
 * on. `hear` false (a peer the gates may not have passed yet): a bare refusal, no words. The
 * socket's own `close` listeners give back what the open held (the supersede, the phone's mark).
 */
function upgradeBroke(req: IncomingMessage, socket: Duplex, head: Buffer, err: unknown, hear = true): void {
  let session = '';
  try { const q = new URL(req.url || '/', 'http://localhost').searchParams; session = sanitizeUuid(q.get('resume')) || sanitizeUuid(q.get('sessionId')); } catch { /* unnamed */ }
  logOpenFailed(session, err);
  const opened = chatSocketOf(socket);
  if (opened) { sayOpenFailed(opened, err); return; }
  if (!hear) { try { rejectUpgrade(socket, 500); } catch { socket.destroy(); } return; }
  void (async () => {
    const { WebSocketServer } = await import('ws');
    new WebSocketServer({ noServer: true }).handleUpgrade(req, socket, head, (ws) => {
      noteChatSocketOpen(socket, ws);
      socketLoopback.set(ws, !isPhoneSocket(req) && isLoopback(req));
      sayOpenFailed(ws, err);
    });
  })().catch(() => { socket.destroy(); });
}

/** End a process whose chat never opened: its listeners go first (they may read what was never
 *  built), then stdin, SIGTERM, and SIGKILL after the grace. `gone` once it exited. */
function endUnopened(child: ChildProcessWithoutNullStreams, gone: () => void): void {
  child.removeAllListeners();
  // First: a spawn that failed says so on the next tick, and an unheard 'error' ends the server. With
  // no file descriptors left (EMFILE) that child has no streams at all.
  child.on('error', () => { /* it never started, or it is being ended */ });
  child.stdout?.removeAllListeners('data');
  child.stderr?.removeAllListeners('data');
  child.stdin?.on?.('error', () => { /* ended under a write */ });
  const t = setTimeout(() => { try { reapChild(child, 'SIGKILL'); } catch { /* gone */ } }, CLOSE_KILL_GRACE_MS);
  t.unref?.();
  child.once('close', () => { clearTimeout(t); try { gone(); } catch { /* never noted */ } });
  try { child.stdin?.end(); } catch { /* already torn down */ }
  try { reapChild(child); } catch { /* already gone */ }
}

/** The crew mark of a child no ticket or record ties to exactly ONE member (security, end review):
 *  never a slug, so no member's "own run" rule ever reads it as that member. */
export const AMBIGUOUS_CREW = '*';

/**
 * A member Super's child (security r8-2): the pane's mode, capped at the narrowest of the levels
 * of the members it may belong to (one when it is tied exactly). Never wider than any of them.
 * The ambiguous mark itself names no member and is skipped.
 */
export function memberCrewPermissionMode(contextRoot: string, slugs: string | readonly string[], bypass: boolean): string {
  const list = (typeof slugs === 'string' ? [slugs] : [...slugs]).filter((x) => x !== AMBIGUOUS_CREW);
  return narrowestMode(permissionModeFor(bypass), contextRoot, list);
}

export interface CrewDecision {
  /** DREAMCONTEXT_MEMBER_CREW: a member's slug (tied exactly), AMBIGUOUS_CREW, or null (none). */
  mark: string | null;
  /** The members whose levels cap it (the narrowest wins). */
  cap: string[];
}

/**
 * Whose crew a lean child is, decided by the SERVER (plan-r10 1, end review; the lane R contract):
 *  - its record (any super that names it, live or ended, a turned-off member's too): exact;
 *  - a valid `crewTicket` the server minted for one member's `delegate` (consumed once): exact;
 *  - else FAIL CLOSED: any member delegate in flight, or a `memberCrew` hint naming a member, marks
 *    it AMBIGUOUS_CREW and caps it at the narrowest of those members' levels. A forged or replayed
 *    ticket, or the hint, only ever narrows;
 *  - no member in flight, no ticket, no hint: none, exactly as before (main's children unchanged).
 */
export function memberCrewDecision(o: { conversation: string; ticket?: string | null; hint?: string | null; contextRoot: string }): CrewDecision {
  const ref = o.conversation ? (superOfChild(o.conversation) ?? superOfEnded(o.conversation) ?? handedOverChildRoot(o.conversation)) : null;
  if (ref) {
    const slug = memberOfSuperId(ref.superId);
    return slug ? { mark: slug, cap: [slug] } : { mark: null, cap: [] };
  }
  const tied = o.ticket ? consumeCrewTicket(o.ticket, o.contextRoot) : null;
  if (tied) return { mark: tied, cap: [tied] };
  const hint = o.hint && parseChatAgent(o.hint) ? [o.hint] : [];
  const cap = [...new Set([...membersDelegating(o.contextRoot), ...hint])];
  return cap.length ? { mark: AMBIGUOUS_CREW, cap } : { mark: null, cap: [] };
}

/** The mark alone (no ticket): see {@link memberCrewDecision}. */
export function memberCrewOf(conversation: string, urlSlug: string | null, contextRoot?: string): string | null {
  return contextRoot || conversation ? memberCrewDecision({ conversation, hint: urlSlug, contextRoot: contextRoot ?? '' }).mark : null;
}

/** The cap alone (no ticket): see {@link memberCrewDecision}. */
export function memberCrewCandidates(conversation: string, contextRoot?: string, urlSlug: string | null = null): string[] {
  return memberCrewDecision({ conversation, hint: urlSlug, contextRoot: contextRoot ?? '' }).cap;
}

/**
 * The Super Agent follows the vault's permission switch like any chat (plan-r7 D15, owner
 * decision 14: no envelope, no gate). In an `auto` vault its OWN verbs are pre-approved so a
 * classifier ask never stalls the queue; ADDITIVE, exactly the Assistant's precedent above.
 * Bypass needs nothing. Never on any other spawn.
 */
export function superAllowedTools(isSuper: boolean, bypass: boolean): string[] {
  return isSuper && !bypass ? ['--allowedTools', SUPER_VERB_ALLOWED] : [];
}

/**
 * Claude Code's native plan mode, removed from every chat spawn. 2026-10-17: the owner said
 * "planla" in a Basic tab and the agent opened EnterPlanMode and wrote plans/*.md, where Chat's
 * planning is dreamcontext's Plan mode (it ends by creating the task). Basic adds no brief, so
 * nothing but a deny stops Claude's reflex; the surface briefing says where the request goes.
 * A SCOPED home-board card already brings its own `--disallowedTools` (board-scope.ts,
 * BOARD_AGENT_DISALLOWED_TOOLS) and a second flag would collide, so it gets none. An ATTACHED
 * agent card keeps the pane envelope and is not scoped: it is denied on purpose.
 * The list is constant across chat spawns, so the prompt cache holds; only the first resume of
 * an older conversation after the upgrade misses it once. The Chat ExitPlanMode approval UI
 * (dashboard PlanCard.tsx, chatProtocol.ts, chatSession.ts, ToolCard.tsx) is now idle in Chat
 * and kept deliberately as a fallback for older transcripts, not a bug to fix; a conversation
 * that was inside native plan mode before the upgrade may hit one ExitPlanMode tool error on
 * resume and recover. Cron and RemoteTrigger stay: /loop and /schedule are user-typed skills.
 */
/**
 * What a Super's delegated child of kind `child` goes without (plan baslangic-baglami D2): its
 * surface forbids `ListAgents` (peers never include its Super), `ScheduleWakeup` is `/loop`'s, and
 * `Workflow` needs the owner's own opt-in. Measured 1 Dec 2026: ~4.4k tokens of tool schemas on
 * every call. Constant, so every such child shares one cached prefix.
 */
export const CHILD_DENIED_TOOLS = ['ListAgents', 'ScheduleWakeup', 'Workflow'] as const;

/**
 * The kind of session a spawn opens (plan baslangic-baglami D1, C1): `child` only for a Super's
 * delegated child (`site === 'child'`) on the Claude engine that is not the first read and not a
 * sleep job; everything else is `owner`, today's spawn. Decided from server-held facts only.
 */
export type SpawnProfile = 'child' | 'owner';
export function spawnProfileFor(o: {
  isSuper: boolean; agent: boolean; leanMcp: boolean; app: boolean;
  firstRead: boolean; sleep: boolean; bridge: boolean; adapter: boolean;
}): SpawnProfile {
  const site = !o.isSuper && !o.agent && o.leanMcp && !o.app;
  return site && !o.firstRead && !o.sleep && !o.bridge && !o.adapter ? 'child' : 'owner';
}


/**
 * The two env values of a spawn: a `child` with the id Claude really gets (`--resume X` or
 * `--session-id X`) carries both; anything else, including a child with no id on its argv, sets
 * both to '' (ALWAYS set: a child process would otherwise inherit the server's own).
 */
export function spawnProfileEnv(profile: SpawnProfile, idArg: readonly string[]): Record<string, string> {
  const id = idArg.length === 2 && (idArg[0] === '--resume' || idArg[0] === '--session-id') ? idArg[1] ?? '' : '';
  return profile === 'child' && id
    ? { [SPAWN_PROFILE_ENV]: 'child', [SPAWN_SESSION_ENV]: id }
    : { [SPAWN_PROFILE_ENV]: '', [SPAWN_SESSION_ENV]: '' };
}

export function chatDeniedToolArgs(scopedCard: boolean, also: readonly string[] = []): string[] {
  return scopedCard ? [] : ['--disallowedTools', ['EnterPlanMode,ExitPlanMode', ...also].join(',')];
}

/** What of a chat open an app conversation keeps: its ids, its model, nothing that decides what it
 *  may do. The upgrade's rebuilt URL drops the rest too; this holds for every other way in. */
export function appChatOpts(o: ChatSpawnOpts): ChatSpawnOpts {
  return {
    bypass: false, sessionId: o.sessionId, resumeId: o.resumeId, model: o.model, effort: o.effort, mode: 'basic', account: '',
    initialPrompt: '', deferPrompt: false, vault: o.vault,
    ...(o.reattachFallback ? { reattachFallback: true } : {}),
    ...(o.onAccepted ? { onAccepted: o.onAccepted } : {}),
    ...(o.inheritedSurfaceDispose ? { inheritedSurfaceDispose: o.inheritedSurfaceDispose } : {}),
  };
}

/**
 * The Assistant reads its OWN settings (the hidden vault's hooks, skills and agents) and not the
 * owner's global ones. Owner, 2026-10-14: every notch turn carried the global plugins and user
 * settings — measured ~9.6k tokens of a ~42k context, for a two-sentence answer — and none of
 * them is something the Assistant uses. Dropping the `user` source also drops the user-scope MCP
 * servers, which the owner KEEPS, so those ride in the stores instead ({@link chatStoreMcp}).
 * The model and effort are argv already, so the global `model`/`effortLevel` never applied here.
 */
export function assistantSettingArgs(isAssistant: boolean): string[] {
  return isAssistant ? ['--setting-sources', 'project,local'] : [];
}

/**
 * The MCP stores a chat spawn carries (task mcp-management): every account, #0 included, gets
 * `--mcp-config <computer> [<project>]` so one list of servers reaches all of them. The paths
 * ride in env vars and the argv names the variable ({@link storeFileRefs}): the login-shell
 * script never contains HOME's text. A scoped card and a lean child get none. On win32 the chat
 * starts claude directly ({@link chatSpawnCommand}): no shell would expand a variable, and none
 * re-parses a path, so the argv carries the paths themselves.
 */
export function chatStoreMcp(o: { scopedCard: boolean; lean: boolean; projectRoot: string; home?: string; platform?: NodeJS.Platform }): { refs: string[]; env: Record<string, string> } {
  if (o.scopedCard || o.lean) return { refs: [], env: {} };
  const stores = storeFileRefs(mcpStoreFiles({ home: o.home, projectRoot: o.projectRoot }).files);
  return (o.platform ?? process.platform) === 'win32' ? { refs: Object.values(stores.env), env: stores.env } : stores;
}

/**
 * `--mcp-config` is variadic (`<configs...>`): every file rides in ONE flag, and the flag must
 * stay the LAST argv element or it swallows whatever follows. Null entries drop out.
 */
/** bash/zsh's own noise when `-i` runs without a terminal: never the error the user needs to see. */
const SHELL_JOB_CONTROL_NOISE = [
  /^(?:\/bin\/)?(?:ba)?sh: cannot set terminal process group \(-?\d+\): Inappropriate ioctl for device\s*$/,
  /^(?:\/bin\/)?(?:ba)?sh: no job control in this shell\s*$/,
];

/** The child's stderr as the error card shows it: without the login shell's job-control lines. */
export function withoutShellJobControlNoise(stderr: string): string {
  return stderr.split('\n').filter((line) => !SHELL_JOB_CONTROL_NOISE.some((re) => re.test(line))).join('\n');
}

export function mcpConfigArgs(paths: Array<string | null>): string[] {
  const files = paths.filter((p): p is string => !!p);
  return files.length ? ['--mcp-config', ...files] : [];
}

/**
 * Is this chat open a LEAN Super Agent child, and with which servers (orchestration plan r5
 * D14)? A child the super record names is lean from its RECORD, whatever the URL says (a window
 * that reloaded before the record arrived asks for nothing); the URL's `lean=1&mcp=` covers a
 * child opened before its record lands. A name the user no longer has is DROPPED: narrower,
 * never wider, never a refusal that locks the conversation out. Never the Assistant or a Super
 * Agent's own session. Null = not lean (every other chat, as before); 'refuse' = a malformed list.
 */
/**
 * Is this chat upgrade the project's first read (plan ilk-acilis C15a)? The one-time ticket its
 * delegate minted (consumed here), a record that marks the conversation, or, failing closed
 * because a reconnect re-sends the URL without a live ticket, any lean child of this vault while
 * a first read is in flight. Exported for tests.
 */
export function firstReadUpgrade(params: URLSearchParams, contextRoot: string, ids: readonly string[]): boolean {
  return consumeFirstReadTicket(params.get('crewTicket'), contextRoot)
    || ids.some((id) => !!id && isFirstReadChild(id))
    || (params.get('lean') === '1' && firstReadLockHeld(contextRoot));
}

export function leanMcpForUpgrade(o: {
  assistant: boolean; mode: string; conversation: string; lean: string | null; mcp: string | null;
  recorded: (conversation: string) => string[] | null; known: () => ReadonlyMap<string, unknown>;
}): string[] | null | 'refuse' {
  if (o.assistant || o.mode === 'super' || o.mode === 'assistant') return null;
  let asked = o.recorded(o.conversation);
  if (!asked && o.lean === '1') {
    const parsed = parseMcpNames(o.mcp ?? '');
    if ('error' in parsed) return 'refuse';
    asked = parsed.names;
  }
  if (!asked) return null;
  const known = o.known();
  return asked.filter((n) => known.has(n));
}

/**
 * The MCP argv of a spawn: today's ({@link mcpConfigArgs} over `normal`) for every chat, or, for
 * a LEAN Super Agent child (orchestration plan r5 D14), `--strict-mcp-config` and only its
 * subset, the project's `.mcp.json` and the browser override (still last). A lean child given a
 * claude.ai connector drops strict for its settings' allowlist (`allowlisted`). A lean child with no
 * servers named and no project file gets `--strict-mcp-config` alone: no user MCP process.
 */
export function leanChildMcpArgs(
  lean: { leanMcpPath: string | null; projectMcp: string | null; browser: string | null; allowlisted?: boolean } | null,
  normal: Array<string | null>,
): string[] {
  if (!lean) return mcpConfigArgs(normal);
  // `allowlisted`: the spawn's settings carry `allowedMcpServers` (a claude.ai connector was given),
  // which narrows like strict does and, unlike strict, keeps that connector.
  return [...(lean.allowlisted ? [] : ['--strict-mcp-config']), ...mcpConfigArgs([lean.leanMcpPath, lean.projectMcp, lean.browser])];
}

/**
 * The recall mode a spawn's hooks run under, as an env override — or `{}` to leave the
 * vault's own mode alone. The Assistant, and a chat it delegated into a vault whose mode is
 * `haiku` (a `claude -p` per prompt: 10-27 s measured), get `raw` (keyword search, no model call).
 * NOTE: DREAMCONTEXT_RECALL_MODE overrides the vault's mode for EVERY hook in that child process
 * (sleep.ts resolveRecallMode), not one gate.
 */
export function recallEnvFor(o: {
  isAssistant: boolean; delegated: boolean; vaultRecallMode: RecallMode | null;
}): Record<string, string> {
  if (o.isAssistant || (o.delegated && o.vaultRecallMode === 'haiku')) {
    return { DREAMCONTEXT_RECALL_MODE: 'raw' };
  }
  return {};
}

/**
 * The `--effort` a spawn runs at ('' = none, the CLI's default). The Assistant runs at its own
 * configured effort (default medium) whatever the URL asked; a delegated `basic` chat with no
 * explicit effort runs at medium (a relay errand, not deep work); plan/develop delegations and
 * every owner chat keep what the URL said.
 */
export function spawnEffortFor(o: {
  isAssistant: boolean; assistantEffort?: string; delegated: boolean; mode: string; urlEffort: string;
}): string {
  if (o.isAssistant) return o.assistantEffort || 'medium';
  if (o.delegated && o.mode === 'basic' && !o.urlEffort) return 'medium';
  return o.urlEffort;
}

/**
 * The `--model` a spawn runs on ('' = none, the CLI's default). The Assistant has its OWN
 * default (owner, 2026-10-04: sonnet, not dreamcontext's chat default), which the URL overrides
 * only when the notch asked for a model explicitly; every other chat keeps what the URL said.
 */
export function spawnModelFor(o: { isAssistant: boolean; assistantModel?: string; urlModel: string }): string {
  if (o.isAssistant) return o.urlModel || o.assistantModel || DEFAULT_ASSISTANT_MODEL;
  return o.urlModel;
}

/**
 * Live `__assistant__` sessions, told when the owner changes autonomy. The permission mode
 * and `--allowedTools` are argv — fixed for a process's life — so a session spawned under
 * `auto` would keep pre-approving its verbs after a switch to `ask`. Each listener respawns
 * its session in place with `--resume` before its next turn.
 */
const assistantAutonomyListeners = new Set<(autonomy: Autonomy) => void>();

/** How often a live member chat stats its agent's file and the approvals store (a CLI edit, a
 *  synced pull, an approval from another process): a stat, never a read, until one changes. */
const LEVEL_WATCH_MS = 1000;

/** Called wherever the Assistant's autonomy is written (routes/assistant.ts). */
export function notifyAssistantAutonomy(autonomy: Autonomy): void {
  for (const fn of [...assistantAutonomyListeners]) {
    try { fn(autonomy); } catch { /* one session's failure is its own */ }
  }
}

/** The `<live-context>` block for one owner turn, or '' when it cannot be built (never fatal). */
function assistantLiveContext(): string {
  try {
    let running: ReturnType<typeof runningAutomations> = [];
    let posts = 0;
    try { running = runningAutomations(); } catch { running = []; }
    try { posts = unreadAutomationPosts().length; } catch { posts = 0; }
    const events = listNotchEvents();
    const live = buildLiveContextParts({
      chats: listChats(),
      lookingAt: lookingAt(),
      running: running.map((r) => ({ vault: r.vault, slug: r.slug, since: r.since })),
      waiting: {
        finished: events.filter((e) => e.kind === 'finished').length,
        posts,
        account: events.filter((e) => e.kind === 'account').length,
      },
    });
    // A chat's `topic:` is other agents' words (fenced): the turn it rides in is tainted. The
    // owner's message cleared the taint before this block was built, so the turn ends tainted.
    if (live.carriesProjectText) markTainted();
    return live.text;
  } catch {
    return '';
  }
}

/** The character the owner gave the Assistant — its hidden vault's soul body, frontmatter
 *  stripped and capped (it rides in every turn's system prompt). '' when there is none. */
function readAssistantCharacter(): string {
  try {
    const raw = readFileSync(join(assistantContextRoot(), 'core', '0.soul.md'), 'utf-8');
    return raw.replace(/^---[\s\S]*?\n---\n?/, '').trim().slice(0, 1500);
  } catch { return ''; }
}

/** Whether a path may be interpolated into the login-shell command string the spawn builds
 *  (`exec claude "…" "…"`). Conservative allowlist — letters, digits and the handful of
 *  punctuation a real temp path uses — so nothing a shell would interpret (quote, `$`,
 *  backtick, `\`, `;`, whitespace) can reach the command line. Exported pure for tests. */
export function isShellSafePath(p: string): boolean {
  return /^[A-Za-z0-9/._-]+$/.test(p);
}

/** `isShellSafePath` for win32 (`C:\Users\…\Temp\…` never matches the POSIX allowlist, which
 *  silently dropped every Windows chat's briefing, `--agents` and `--settings` files). On win32
 *  the chat argv never goes through a shell (see `chatSpawnCommand`); the only shell that sees
 *  one of these paths is the mode-note hook's `cat "<path>"` (bash), where the double quotes
 *  cover spaces, `~` (8.3 short names), `'`, `;`, `|` and `&`. Still no `"`, `$`, backtick,
 *  `%`, `!`, line break or NUL. Exported pure for tests. */
export function isWin32SafeTmpPath(p: string): boolean {
  // Any letter, so a profile or project folder like `Öğretmen`, `Masaüstü` or `O'Brien` passes
  // (a stricter list silently dropped every chat file for those users). What stays out is what
  // is live inside bash double quotes (`"`, `$`, backtick), `%` and `!` (cmd expansion, should a
  // cmd ever see one), line breaks and NUL. `'`, `;`, `|`, `&` are literal inside the quotes.
  return /^[A-Za-z]:[\\/][^"$`%!\r\n\0]*$/u.test(p);
}

/** The path guard for this platform's tmp files. */
function tmpPathOk(p: string): boolean {
  return process.platform === 'win32' ? isWin32SafeTmpPath(p) : isShellSafePath(p);
}

/**
 * Stop a chat's claude. Off win32 this is exactly `child.kill()` / `child.kill(signal)`. On win32
 * the child is not a process-group leader, so a plain kill reaches claude alone and leaves the
 * hooks and tools under it running: the tree goes first (`taskkill /T`, via `killPortable`), then
 * the same `child.kill(...)` runs as the backstop (harmless on a dead child).
 */
export function reapChild(
  child: ChildProcessWithoutNullStreams,
  signal?: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
  tree: (pid: number, signal: NodeJS.Signals) => void = killPortable,
): void {
  // Only a REAL ChildProcess: a test double carrying a made-up pid must never reach taskkill,
  // which would kill whatever unrelated process owns that pid on the developer's machine.
  if (platform === 'win32' && child instanceof ChildProcess && child.pid) {
    try { tree(-child.pid, signal ?? 'SIGTERM'); } catch { /* gone, or the backstop below */ }
  }
  if (signal) child.kill(signal);
  else child.kill();
}

import type { ChatChildArgParts, ChatPermissionParts } from '../../lib/agent-runtime/adapters/claude/chat-argv-parts.js';
export type { ChatChildArgParts, ChatPermissionParts } from '../../lib/agent-runtime/adapters/claude/chat-argv-parts.js';

/** What an app conversation's envelope sets in the argv (`AppChatEnvelope`'s permission half). */
export interface ChatSpecApp {
  permissionMode: string;
  allowed?: readonly string[];
  settingSources?: string | null;
  denied?: readonly string[];
}

/** The chat-surface keys a spec's `extra` may carry, each resolved by `startChatSession` from disk. */
export interface ChatSpecExtra {
  /** An envelope's own permission argv: a scoped card's board rules, a member tab's level argv. */
  permissionArgs?: readonly string[];
  extraArgs?: readonly string[];
  app?: ChatSpecApp;
  /** The Assistant's autonomy (only its own chat). */
  assistantAutonomy?: Autonomy;
  /** A board-only card: no chat denies, no MCP. */
  scopedCard?: boolean;
  /** `child`: a Super's delegated child (spawnProfileFor); its denies add CHILD_DENIED_TOOLS. */
  spawnProfile?: SpawnProfile;
}

/**
 * The permission-carrying parts of a chat child's argv for `spec`: what `startChatSession` itself
 * builds, and what the Claude adapter's `surfaceArgv` derives the Gemini policy from, so the two
 * can never differ. Pure: every disk read (a card's board, a member's level, an app's envelope)
 * is done by the caller and rides `spec.extra` (`ChatSpecExtra`) or `spec.mode`, the mode a chat
 * with no envelope runs in (the pane's, capped by a card's level or a member crew's).
 */
export function chatPermissionParts(spec: SurfaceSpec): ChatPermissionParts {
  const x = (spec.extra ?? {}) as ChatSpecExtra;
  const app = x.app;
  const paneBypass = spec.paneBypass === true;
  const mode = typeof spec.mode === 'string' && spec.mode ? spec.mode : permissionModeFor(paneBypass);
  const levelArgs = spec.level ? levelPermissionArgs(spec.level as AgentAutonomy, 'chat') : null;
  return {
    permissionArgs: app ? ['--permission-mode', app.permissionMode] : x.permissionArgs ? [...x.permissionArgs] : levelArgs ?? ['--permission-mode', mode],
    extraArgs: app ? [] : x.extraArgs ? [...x.extraArgs] : [],
    allowed: app?.allowed ? [...app.allowed] : [],
    settingSources: app?.settingSources ?? null,
    addDirs: [...(spec.addDirs ?? [])],
    assistantTools: x.assistantAutonomy ? assistantAllowedTools(x.assistantAutonomy) : [],
    superTools: superAllowedTools(spec.isSuper === true, paneBypass),
    deniedArgs: chatDeniedToolArgs(x.scopedCard === true, [...(app?.denied ?? []), ...(x.spawnProfile === 'child' ? CHILD_DENIED_TOOLS : [])]),
    assistantSettingArgs: assistantSettingArgs(!!x.assistantAutonomy),
  };
}

/**
 * The first read's permission parts (Next work K1): its envelope REPLACES the chat's, whatever
 * the pane, URL or mode said. `dontAsk` + the allowlist, no setting source, the app's plugin, no
 * extra root, no Super or Assistant tools; the chat's own denies stay and the envelope's join them.
 */
export function firstReadArgParts(base: ChatPermissionParts, env: FirstReadEnvelope): ChatPermissionParts & Pick<ChatChildArgParts, 'pluginArgs'> {
  return {
    ...base,
    permissionArgs: [...env.permissionArgs],
    extraArgs: [...env.toolsArgs],
    allowed: [...env.allowed],
    settingSources: env.settingSources,
    addDirs: [],
    assistantTools: [],
    superTools: [],
    deniedArgs: chatDeniedToolArgs(false, env.denied),
    assistantSettingArgs: [],
    pluginArgs: [...env.pluginArgs],
  };
}

/**
 * Who may open a chat on a tool other than Claude (plan gemini-esitlik D2, D16): asked of the tool's
 * capabilities, never of its id. The Assistant stays on Claude (out of scope); the Super leader,
 * a member's own tab and a card chat each need their capability. Null = it may open.
 */
export function bridgeOpenRefusal(o: {
  tool: string; assistant: boolean; card: boolean; chatAgent: boolean; mode: string;
  capability?: (tool: string, name: string) => CapState;
}): string | null {
  const cap = o.capability ?? capability;
  if (o.assistant) return 'The Assistant runs on Claude only.';
  const need = (name: string): string | null => {
    const c = cap(o.tool, name);
    return capRuns(c) ? null : (c as { why?: string }).why ?? `${name} is not available on ${o.tool}.`;
  };
  if (o.mode === 'super') { const why = need('superLeader'); if (why) return why; }
  if (o.chatAgent) { const why = need('memberChat'); if (why) return why; }
  if (o.card) { const why = need('cardChat'); if (why) return why; }
  return null;
}

/**
 * The `--mode` a bridge chat under a surface policy starts with: the adapter's mapping decides
 * whether it is Bypass; otherwise the mode Claude would launch this chat at (its argv), never
 * Bypass. The policy, not this mode, answers every ask (session.ts `policyAnswer`); the mode is
 * what the pane and the crew seat show.
 */
export function policyBridgeMode(mapped: string, argv: readonly string[]): string {
  if (mapped === 'bypassPermissions') return 'bypassPermissions';
  const at = argv.indexOf('--permission-mode');
  const claudeMode = at >= 0 ? argv[at + 1] ?? 'default' : 'default';
  return claudeMode === 'bypassPermissions' ? 'auto' : claudeMode;
}

/**
 * The bridge child's command with the chat's spec added (`--surface-spec`, base64url, shell-inert),
 * before the variadic `--extra-root` that must stay last. `t3-chat` computes the policy from it.
 */
export function withSurfaceSpec(cmd: { file: string; args: string[] }, spec: SurfaceSpec): { file: string; args: string[] } {
  const at = cmd.args.indexOf('--extra-root');
  const add = ['--surface-spec', encodeSurfaceSpec(spec)];
  return { file: cmd.file, args: at >= 0 ? [...cmd.args.slice(0, at), ...add, ...cmd.args.slice(at)] : [...cmd.args, ...add] };
}

// The Claude adapter derives the chat rows' policy (C7 11-19) from these very builders.
registerChatArgv({ chatChildArgs, chatPermissionParts });

/**
 * A chat child's Claude argv, before the launcher (plan tahta-uyku-kopya D12) adds its one
 * `--settings` at the front. Exported so the launcher's argv test runs the real shape.
 */
export function chatChildArgs(p: ChatChildArgParts): string[] {
  return [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-prompt-tool', 'stdio',
      // A board-only agent's card or Chat tab runs under its board's rules (project settings only, an
      // exact allowlist) in place of the pane's mode, like its runs (board-scope.ts), but at `default`:
      // the owner is here, so a step outside the list is his permission card, never a silent denial.
      // An agent in a Chat tab (its stage included) runs at its autonomy level (agents/permission.ts),
      // decided above from its manifest; the pane's bypass flag never reaches it.
      // A card that is not board-only runs at the owner's pane mode, never wider than the agent's
      // autonomy level (owner 2026-11-07); a home board that only presents adds its `.env*` Read deny.
      ...p.permissionArgs,
      ...p.extraArgs,
      ...(p.allowed.length ? ['--allowedTools', ...p.allowed] : []),
      // `''` is a value (no source at all: the first read), only null leaves the flag out.
      ...(p.settingSources !== null ? ['--setting-sources', p.settingSources] : []),
      ...(p.pluginArgs ?? []),
      ...p.addDirs.flatMap((d) => ['--add-dir', d]),
      ...p.briefingArg,
      ...p.agentsArg,
      ...p.idArg,
      ...(p.model ? ['--model', p.model] : []),
      ...(p.effort ? ['--effort', p.effort] : []),
      ...p.assistantTools,
      ...p.superTools,
      // Variadic, but every later element is a `--` flag, so it swallows nothing.
      ...p.deniedArgs,
      ...p.assistantSettingArgs,
      // Every account (#0 included) reaches the MCP stores BY REFERENCE (`mcp-store.ts`): the
      // computer file, then the project file (the later one wins a name). They are named as env
      // variables, never as text, because this whole argv becomes a login-shell string.
      // `--strict-mcp-config` is deliberately NOT passed, so a project's own `.mcp.json` still applies.
      // No MCP for a scoped card (its allowlist names no MCP tool; out of scope by decision).
      // The browser override rides LAST: between two `--mcp-config` files the later one wins,
      // and the stores may carry the owner's headed `playwright` too.
      // A Super child takes these same stores (owner 2026-11-26). Only a NARROWED child (the first
      // read, `childMcpNarrowed`): strict, and only its subset and the browser override, LAST as above.
      // An app's own assistant: strict, and only the manifest's servers.
      ...p.mcpArgs,
  ];
}

/**
 * The process the chat spawns. POSIX: the user's interactive login shell running the quoted
 * `exec claude …` script (it supplies nvm/brew PATH), in its own process group. win32: there is
 * no login shell to ask, so `claude` is started directly with the argv array (no quoting layer),
 * NOT detached. Detaching on Windows means DETACHED_PROCESS (no console), so every console
 * program claude's hooks start would open a new visible one; a non-detached child with piped
 * stdio and `windowsHide` gets a hidden console its hooks inherit. libuv's kill-on-close job
 * then ties it to the server, which is the lifetime a chat wants. Exported pure for tests.
 */
export function chatSpawnCommand(o: {
  argv: string[];
  script: string;
  platform?: NodeJS.Platform;
  shell?: string;
  /** A bridge pane's child (`bridgeChatCommand`): on win32 it is spawned instead of claude. */
  bridge?: { file: string; args: string[] };
  /** win32: the launcher's command for this argv (`claudeCommand`, plan D12). */
  claude?: { file: string; args: string[] };
}): { file: string; args: string[]; detached: boolean; windowsHide: boolean } {
  if ((o.platform ?? process.platform) === 'win32') {
    const direct = o.bridge ?? o.claude;
    if (!direct) throw new Error('a win32 chat needs the launcher command');
    return { file: direct.file, args: direct.args, detached: false, windowsHide: true };
  }
  return { file: o.shell ?? (process.env.SHELL || '/bin/zsh'), args: ['-ilc', o.script], detached: true, windowsHide: false };
}

/** Client-generated control-request id gate (setModel/rewind acks are matched client-side
 *  by this id, so it must round-trip verbatim): short token charset only, else '' (the
 *  caller substitutes a server-side randomUUID, losing only the client's ack matching). */
export function sanitizeControlId(v: unknown): string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : '';
}

/**
 * Background-shell task id gate. The CLI mints these as a short lowercase-alphanumeric
 * token (`b6jwwtq1n`, observed on 2.1.220). This is the ONLY caller-supplied component of
 * the output path {@link backgroundOutputPath} builds, so the charset is deliberately
 * narrower than a generic slug: no dot, no slash, no dash, which makes `..`, an absolute
 * path, and a nested segment all structurally unrepresentable rather than merely filtered.
 * Exported pure for tests.
 */
export function sanitizeBackgroundTaskId(v: unknown): string {
  return typeof v === 'string' && /^[a-z0-9]{1,32}$/i.test(v) ? v : '';
}

/**
 * Where the CLI streams a backgrounded command's output:
 * `/tmp/claude-<uid>/<realpath(cwd) with '/'→'-'>/<conversationUuid>/tasks/<taskId>.output`.
 *
 * Empirically pinned against CLI 2.1.220 (see the task's spike record), including the two
 * things a reasonable guess gets wrong:
 *   • The base is HARDCODED `/tmp/claude-<uid>` — NOT `os.tmpdir()`/`$TMPDIR`. Verified by
 *     spawning with `TMPDIR` pointed elsewhere: other temp files honoured it, the task
 *     output still landed under `/tmp/claude-<uid>`.
 *   • The directory segment is the slug of the REALPATH of cwd, not of cwd as given (a cwd
 *     of `/tmp/x` produces `-private-tmp-x` on macOS, where `/tmp` → `/private/tmp`).
 *
 * Fully SERVER-DERIVED on purpose. The stream also hands the client an absolute
 * `output_file` on the tool_result and on `task_notification`, and that path is never
 * trusted or consumed — same rule the sub-agent drill-in follows for its sidechain
 * transcript. Everything here comes from the vault (server-resolved), the conversation uuid
 * (uuid-gated) and the task id (gated above), so no request value reaches the filesystem
 * unvalidated.
 */
export function backgroundOutputPath(cwd: string, conversationId: string, taskId: string): string | null {
  const id = sanitizeBackgroundTaskId(taskId);
  const uuid = sanitizeUuid(conversationId);
  if (!id || !uuid) return null;
  let real: string;
  try { real = realPath(cwd); } catch { real = cwd; }
  const slug = real.replace(/\//g, '-');
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return join('/tmp', `claude-${uid}`, slug, uuid, 'tasks', `${id}.output`);
}

// ─── Automation-bound resume gate (T24 — the security-critical check) ─────────────────
//
// THE THREAT: this route IS the resume gate. `bypass=1&resume=<uuid>` becomes a live
// `claude --resume <uuid> --permission-mode bypassPermissions` process (`permissionModeFor`
// above, `idArg`/`argv` in `startChatSession` below) with zero automations-awareness.
// Meanwhile an automation's session ids live in `automations/cache/<slug>.json` →
// `history[].sessionId`, which IS BRAIN-SYNCED — writable by anyone who can push to the
// shared brain. Planting a real session id there and then opening chat with
// `bypass=1&resume=<that-id>` would otherwise hand an attacker a fully-armed, unattended
// resume of a conversation they never ran. A resumable session id is a capability, and the
// synced cache is not an authority on which ones are live — see session-registry.ts's module
// doc for the full trust model this gate enforces.
//
// THE RULE (plan §11 R2, binding, quoted): "If `<uuid>` appears in ANY automation's
// `cache.history[].sessionId` for this project (the brain-synced, teammate-writable side)
// AND `isAutomationBoundSession(uuid)` returns null (the machine-local side), REJECT the
// upgrade. Otherwise proceed as today." Restricted to `bypass=1` connects — see the
// in-function comment on why a non-bypass resume is out of scope.
//
// UNCONDITIONAL: driven entirely by the `resume` uuid the caller must already supply to get
// anything at all — never behind a client-suppliable flag (an early draft proposed gating on
// a `kind:'automation'` tag; killed because an attacker simply omits it, which is not a gate).
//
// Compared on the RAW value `sanitizeUuid` returns: that function only validates against a
// case-preserving UUID regex (`UUID_RE`, agent-session-map.ts) — it does not case-fold or
// otherwise transform the string — so the value that reaches `--resume` is byte-identical to
// whatever a `history[].sessionId` entry recorded, and a plain `===` is the correct compare.
//
// Called from the upgrade handler BEFORE `startChatSession` (and therefore before
// `resolveAgentSession`) is even invoked, so a tab-session mapping can never launder an
// unbound automation session id into a resumable one: a `true` return here rejects the
// upgrade and returns immediately, so `startChatSession` — the ONLY place in this module
// that spawns the resumable `claude` process this gate exists to guard — is never reached.
// (A second, unrelated `spawn` lower in this file opens a file with the OS's default
// app/file-manager for the file-open HTTP route; it is not part of this WS upgrade path.)
/**
 * Will this open run `bypassPermissions`? The pane's flag, or an agent conversation at the Free
 * level (its level decides its mode, agents/permission.ts, whatever the pane says). The T24 gate
 * below guards exactly the resumes this is true for.
 */
export function resumeRunsBypass(bypass: boolean, contextRoot: string, chatAgent: string | null): boolean {
  if (bypass) return true;
  // The level the conversation runs at: the approved version's when a change waits (`prepareAgentChat`).
  return !!chatAgent && approvedRunTarget(contextRoot, chatAgent, 'agent', undefined, 'identity')?.autonomy === 'free';
}

/** True when any of `ids` is a task step's session on this machine (registry or binding tag). */
export function refusesTaskSession(contextRoot: string, ids: readonly (string | null | undefined)[], home?: string): boolean {
  return ids.some((id) => !!id && taskOfAnySession(contextRoot, id, home) !== null);
}

export function shouldRejectAutomationResume(
  bypass: boolean,
  resumeId: string,
  contextRoot: string,
  home: string = homedir(),
): boolean {
  // The capability this gate protects is `bypassPermissions` specifically. A non-bypass
  // resume of the very same uuid only ever reaches `auto` mode (permissionModeFor(false)),
  // which still prompts for anything not auto-approved — not the unattended, fully-armed
  // capability a planted synced session id would otherwise buy. Gating bypass=0 too would
  // reject already-safe resumes for no security benefit, so this is a no-op whenever
  // `bypass` is false or there is no resume id to check at all — exactly R2's own framing
  // ("on every bypass=1&resume=<uuid> connect").
  if (!bypass || !resumeId) return false;

  // Brain-synced side: does ANY automation's CACHE FILE on this project claim this uuid?
  //
  // Enumerated from `automations/cache/*.json` DIRECTLY — never derived from
  // `listAutomations` (which enumerates MANIFESTS, `automations/<slug>.md`). A cache and its
  // manifest are two independent files, BOTH teammate-writable over brain sync: an attacker
  // who can plant `automations/cache/evil.json` can just as easily decline to plant
  // `automations/evil.md`, and a manifest-driven scan would silently never look at that
  // file. Whether "every surface that hands out a session id also writes a manifest" holds
  // today is a fact about OTHER code (chat hydration, Telegram) that this gate must not
  // depend on to stay correct — so a cache file with no manifest is scanned exactly like any
  // other.
  //
  // Every filename is put through `isSafeAutomationSlug` before it is used to build a path
  // (via `readAutomationCache`) — the same discipline `session-registry.ts` applies to a
  // slug it reads off disk rather than one it already validated upstream. This also happens
  // to filter out the directory's OTHER dotfiles for free: `.<slug>.run.json` (the sidecar)
  // and `.<slug>.lock` both start with `.`, which `isSafeAutomationSlug` rejects.
  //
  // Scanned defensively at TWO levels, because the source is teammate-writable and this read
  // must never take the whole route down:
  //   - the directory listing itself is wrapped, so an unreadable `automations/cache/`
  //     directory (missing, or a stray file sitting where the directory should be) degrades
  //     rather than throwing;
  //   - each cache file's read is wrapped INDIVIDUALLY, so one malformed cache cannot blind
  //     the scan of every OTHER automation's (well-formed) cache.
  // Either way, a read failure degrades to "not claimed" — i.e. today's unchanged behaviour
  // for that uuid. That is a deliberate choice of the AVAILABLE side over the paranoid one:
  // this check exists to close one specific capability leak (a planted synced session id),
  // and it is not this uuid's fault that some OTHER automation's cache is corrupt. Degrading
  // to "reject" instead would let one bad cache file black out every chat resume on the
  // machine — an availability outage far larger than the leak being closed, and orthogonal
  // to it (a non-automation uuid was never at risk either way).
  const CACHE_FILE_SUFFIX = '.json';
  let cacheFileNames: string[] = [];
  try { cacheFileNames = readdirSync(automationCacheDir(contextRoot)); } catch { cacheFileNames = []; }
  // A global agent's cache lives in its own folder for this project (D1): its runs count too.
  for (const slug of listGlobalAgentSlugs()) {
    if (isGlobalAgentHere(contextRoot, slug)) cacheFileNames.push(`${slug}${CACHE_FILE_SUFFIX}`);
  }

  const claimedByAutomation = cacheFileNames.some((name) => {
    if (!name.endsWith(CACHE_FILE_SUFFIX)) return false;
    const slug = name.slice(0, -CACHE_FILE_SUFFIX.length);
    if (!isSafeAutomationSlug(slug)) return false;
    try {
      const cache = readAutomationCache(contextRoot, slug);
      const history = Array.isArray(cache?.history) ? cache.history : [];
      return history.some((event) => event && event.sessionId === resumeId);
    } catch {
      return false;
    }
  });
  if (!claimedByAutomation) return false;

  // Machine-local side: did THIS machine's runner actually record this session under SOME
  // automation? `isAutomationBoundSession` (session-registry.ts) is the reverse lookup this
  // gate exists to call — it never throws, and returns null for anything it did not itself
  // write. It is DELIBERATELY slug-agnostic (it scans every `.sessions.json` file and
  // returns whichever slug owns the uuid, if any), so a uuid bound under automation A but
  // planted into automation B's synced cache still resolves as bound: the machine-local
  // binding is the authority on whether this uuid is a real, already-granted capability,
  // and slug identity is irrelevant to that question — it only matters to the (unrelated)
  // per-conversation lookup `readAutomationSession(slug, sessionId)` uses elsewhere (e.g.
  // "reply to THIS automation's thread"). See the test file for the worked example.
  return isAutomationBoundSession(resumeId, home) === null;
}

// ─── WS upgrade ─────────────────────────────────────────────────────────────────────

// ─── Phone device sockets follow their device (AC3) ─────────────────────────────────
//
// Mac mode checks a device session when a phone chat socket opens. A socket already open, and the
// child it drives (detached or not), must not outlive its device: revoke-all, a password
// change and a single logout notify handsfree-auth's listener, and every session whose owning
// device is no longer valid is closed with 4401 and cut. Each frame re-checks too (defence in
// depth: a device that expired between notifications). Laptop sockets are never tagged.

/** WS close code for "your device was signed out". */
export const DEVICE_REVOKED_CLOSE = 4401;
/** WS close code for "the server already started this delegated child itself": the client's
 *  ordinary reconnect (a reattach with `resume`) then adopts that child. */
export const DELEGATED_ELSEWHERE_CLOSE = 4420;

/**
 * The device a phone chat socket authenticated with: which store judged it, and the sha256 of
 * its id (never the cookie). OWNERSHIP IS PER SOCKET (Mac mode): a session's owner is the
 * device of the socket bound to it RIGHT NOW (kept across a detach, cleared the moment a
 * desktop socket adopts it), whoever spawned it.
 */
export interface DeviceTag { store: 'mac'; idHash: string }

const socketDevice = new WeakMap<object, DeviceTag>();
/** The page load each chat socket came from (`page=`): a socket and its own replacement share it. */
const socketPage = new WeakMap<object, string>();
/** Note the page a socket came from; anything but the client's own short id is ignored. */
export function tagSocketPage(ws: object, page: string | null): void {
  if (page && /^[a-z0-9]{4,16}$/.test(page)) socketPage.set(ws, page);
}
/** How long a chat waits on a browser sign-in (5 min), and how often it asks meanwhile. The env
 *  knob exists for the browser verify script, which cannot wait five minutes for the fallback;
 *  it is never shorter than 5 s. */
const MCP_CONNECT_WINDOW_MS = Math.max(5000, Number(process.env.DREAMCONTEXT_MCP_CONNECT_WINDOW_MS) || 5 * 60_000);
const MCP_CONNECT_POLL_MS = 3000;
/** Sockets that were a desktop loopback peer AT THEIR UPGRADE (task mcp-management): the only
 *  ones that may start an MCP sign-in. `socketDevice` tags phone sockets only, so this is the
 *  positive mark; a tailnet peer or a phone never gets it. */
const socketLoopback = new WeakMap<object, boolean>();
/** May the socket holding a chat right now drive its MCP actions? Desktop + loopback only. */
export function mcpSocketAllowed(ws: object): boolean {
  return !socketDevice.has(ws) && socketLoopback.get(ws) === true;
}
/** Tests only. */
export function markSocketLoopbackForTests(ws: object, loopback: boolean): void { socketLoopback.set(ws, loopback); }
/** Whether a phone socket last said its chat is visible on screen (`{type:'visibility'}`). */
const socketVisible = new WeakMap<object, boolean>();

/**
 * The device (id hash) whose phone shows chat `sessionId` (its pin id) on screen right now, or
 * null: the chat's live holder is a phone socket that said it is visible. A chat the laptop
 * holds, or an unpinned one (no live entry), suppresses nothing.
 */
export function phoneDeviceShowing(sessionId: string): string | null {
  const holder = findLiveChat(sessionId)?.holder?.() ?? null;
  if (!holder) return null;
  const tag = socketDevice.get(holder);
  return tag && socketVisible.get(holder) === true ? tag.idHash : null;
}
/** Every live chat session in this process — desktop-spawned ones included, because a phone
 *  may adopt any of them. */
const deviceSessions = new Set<{ device: () => DeviceTag | null; revoke: () => void; turnDevice: () => DeviceTag | null; revokeTurn: () => void; releasePhone: () => boolean }>();
/** The remote mirrors of every live chat that has them (lib/super/phone-mirror.ts): a Super
 *  Agent's (read and chat) and a Super child's (watch-only, made on its first watch). Closed by
 *  the same revocation and return as the sessions above, and by the chat's own end. */
const superMirrorSets = new Set<MirrorSet<DeviceTag>>();
/** The `_meta` frames a peer screen is sent besides the holder: the turn's state, its end and
 *  its cards. Everything else sent there (window verbs, account and MCP state) is the holder's. */
const PEER_META = new Set(['turn_state', 'exit', 'error', 'cards']);
/** Every live chat's peer screens (lib/handsfree/mac/peers.ts): `all` closes every phone peer
 *  (Mac mode's Return), otherwise only those whose device is no longer signed in. Run BEFORE the
 *  holders are revoked, so a holder that goes never hands the chat to a signed-out phone. */
const peerRevokers = new Set<(all: boolean) => number>();
/** Owner frames that came from a phone mirror (written at once like every owner frame, or
 *  re-fed to a successor; the mark rides on the frame itself). */
const mirrorFrames = new WeakSet<Buffer>();

// ─── Owner words: where a turn came from (learning loop C3, D15) ───────────────────────
//
// The owner-words ledger (lib/owner-words.ts) holds only what the server saw him type: the
// Composer's own submit (on the Mac, or on his phone), and a Telegram text to the Super. The
// source of a turn is decided ONCE, by `classifyOwnerFrame` in `onWsMessage`, from the frame's
// kind and its mark, and rides with the turn through every hold path. `writeOwnerTurn` takes it
// as a required argument and is the only caller of `appendOwnerTurn`; the hook never writes.

/** Who built a `user` frame. Every frame the SERVER builds is a Buffer it registers here, so a
 *  socket can never claim one (a frame off the wire is a new Buffer: always `socket`). */
export type OwnerFrameOrigin = 'socket' | 'phone-mirror' | 'telegram-injector' | 'crew-server-turn' | 'owner-receipt';
const frameOrigins = new WeakMap<Buffer, Exclude<OwnerFrameOrigin, 'socket'>>();

/** Where a frame came from: a registered server-built Buffer, else the holder's socket. */
export function ownerFrameOrigin(raw: Buffer | string): OwnerFrameOrigin {
  return (typeof raw !== 'string' && frameOrigins.get(raw)) || 'socket';
}

/** A `user` frame the server itself builds (a phone's words, a Telegram text, a crew turn, an
 *  owner receipt): marked as a mirror frame (the switch gate's detached bypass) and with its
 *  origin, by identity. A held frame keeps both, because the held item IS this Buffer. */
function serverBuiltFrame(json: Record<string, unknown>, origin: Exclude<OwnerFrameOrigin, 'socket'>): Buffer {
  const frame = Buffer.from(JSON.stringify(json), 'utf-8');
  mirrorFrames.add(frame);
  frameOrigins.set(frame, origin);
  return frame;
}

/** Every named source that writes nothing to the ledger. Window send, a delegate brief and a
 *  draft an app prefilled all reach the server as an unmarked socket frame (`unmarked`); a Super
 *  event, a child's first prompt and an `answer` frame never pass `writeOwnerTurn` at all. */
export type SilentOwnerTurn =
  | 'unmarked' | 'phone-unmarked' | 'telegram-card' | 'telegram-unconfirmed' | 'run-report' | 'schedule'
  | 'crew-server-turn' | 'owner-receipt' | 'server-continue' | 'held-replay' | 'slash-command' | 'not-a-ledger-chat';

/** The source of one owner turn: what he typed (`own`) and where, or the named reason it is not his. */
export type OwnerTurnSource =
  | { writes: true; via: OwnerTurnVia; own: string }
  | { writes: false; silent: SilentOwnerTurn };

export const silentOwnerTurn = (silent: SilentOwnerTurn): OwnerTurnSource => ({ writes: false, silent });

/** His own words longer than this are not a chat message: no mark (the phone's own cap). */
export const OWNER_OWN_MAX_CHARS = 100_000;

function cleanOwn(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const own = v.trim();
  if (!own || own.length > OWNER_OWN_MAX_CHARS || own.startsWith('/')) return null;
  return own;
}

/**
 * THE classifier (C3): the source of a frame, from who built it and its mark. Null for anything
 * that is not an owner turn (an `answer` from a question card, an interrupt, a mode switch).
 *
 * - `composer`: a socket frame carrying the Composer's mark (`typed: true` and `own`); a phone's
 *   own socket holding the chat (`deviceSocket`) is `phone`.
 * - `phone`: a frame from the Super's phone mirror AND carrying the mark. The mirror set alone
 *   proves nothing: the Telegram injector, a crew turn and an owner receipt are mirror frames too.
 * - `telegram`: the injector's frame with the `own` the hub passed (a text or voice message);
 *   confirmed by the honoured ref in `writeOwnerTurn` ({@link settleOwnerTurnSource}).
 */
export function classifyOwnerFrame(o: { origin: OwnerFrameOrigin; msg: unknown; deviceSocket?: boolean }): OwnerTurnSource | null {
  const m = o.msg as { type?: unknown; text?: unknown; typed?: unknown; own?: unknown; ownVia?: unknown } | null;
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.type !== 'user' || typeof m.text !== 'string' || !m.text) return null;
  if (o.origin === 'crew-server-turn') return silentOwnerTurn('crew-server-turn');
  if (o.origin === 'owner-receipt') return silentOwnerTurn('owner-receipt');
  const own = cleanOwn(m.own);
  // A card tap, a rich ask's note, a member pick, a run report or a schedule: injected with no `own`.
  // His own Slack channel message rides the same injector (`ownVia`), set only by server code.
  if (o.origin === 'telegram-injector') return own ? { writes: true, via: m.ownVia === 'slack' ? 'slack' : 'telegram', own } : silentOwnerTurn('telegram-card');
  const marked = m.typed === true && own !== null;
  if (o.origin === 'phone-mirror') return marked ? { writes: true, via: 'phone', own: own as string } : silentOwnerTurn('phone-unmarked');
  if (!marked) return silentOwnerTurn('unmarked');
  return { writes: true, via: o.deviceSocket ? 'phone' : 'composer', own: own as string };
}

/**
 * The source as `writeOwnerTurn` writes it, once the turn's text is parsed: a chat that keeps no
 * ledger (the Assistant, a card, an app, a member's own chat), a server continue, a slash command,
 * and a Telegram turn whose ref this chat's store did not honour as a text message write nothing.
 */
export function settleOwnerTurnSource(
  source: OwnerTurnSource,
  turn: { text: string; telegram?: InjectedSource; serverText: boolean; ledgerChat: boolean },
): OwnerTurnSource {
  if (!source.writes) return source;
  if (!turn.ledgerChat) return silentOwnerTurn('not-a-ledger-chat');
  if (turn.serverText) return silentOwnerTurn('server-continue');
  if (turn.text.trimStart().startsWith('/')) return silentOwnerTurn('slash-command');
  if (turn.telegram === 'run-report' || turn.telegram === 'schedule') return silentOwnerTurn(turn.telegram);
  // A hub turn counts only as his text message or his OWN room message (`own` rides only an own
  // request, proved by the carrier); anything else the hub wrote is not his.
  const injected = source.via === 'telegram' || source.via === 'slack';
  if (injected ? turn.telegram !== 'telegram-text' && turn.telegram !== 'room-request' : turn.telegram !== undefined) return silentOwnerTurn('telegram-unconfirmed');
  return source;
}

/**
 * His own typed words in a Super chat, by the ref his `<owner-msg>` carries, or null: the source
 * the ledger's classifier proved (the composer's mark, his phone, his Telegram text), never a
 * slash command, a server-written turn, a continue, a run report, a schedule, an unconfirmed
 * Telegram ref or an agent's unmarked `window send`. What `super queue allow --owner-ref` is
 * checked against (owner-consent.ts).
 */
export function superOwnerWordsOf(
  source: OwnerTurnSource,
  turn: { text: string; serverText: boolean; serverWritten: boolean; telegram?: InjectedSource; tgRef: string | null },
): { ref: string; parts: string[]; text: string; via: OwnerTurnVia } | null {
  if (turn.serverWritten || turn.text.startsWith('/')) return null;
  // A room message counts as his word for an edit (the ledger), never as a permission's consent here.
  if (turn.telegram === 'room-request') return null;
  const proof = settleOwnerTurnSource(source, { text: turn.text, serverText: turn.serverText, ledgerChat: true, ...(turn.telegram ? { telegram: turn.telegram } : {}) });
  if (!proof.writes) return null;
  return { ref: turn.tgRef ?? msgRef(turn.text), parts: partRefs(turn.text, turn.tgRef ?? undefined), text: proof.own, via: proof.via };
}

/**
 * A bridge tool that runs in its own OS sandbox, with the project's trusted hooks.json as its gate
 * and threads every account shares (Codex, D7): an account tool with no per-account profile.
 */
export function sandboxedBridgeTool(tool: string | null | undefined): boolean {
  return isAccountTool(tool) && !isInstanceTool(tool);
}

/**
 * P4: a registered tool the route does not start itself, whose adapter brings its own chat child
 * (`startChat`): not Claude's launch site (`surfaceArgv`) and no id or stored id the bridge
 * already runs through `t3-chat` (`sanitizeTool`). Null for every other id.
 */
export function chatAdapterOf(tool: string | null | undefined): AgentAdapter | null {
  if (!tool || sanitizeTool(tool)) return null;
  const a = getAdapter(tool);
  if (!a || !a.startChat || a.surfaceArgv) return null;
  return [a.id, ...a.storedIds].some((id) => sanitizeTool(id)) ? null : a;
}

/**
 * The chat upgrade's tool decision: no tool asked (today's Claude path), a tool the route knows
 * (`sanitizeTool`, unchanged), a registered adapter's own chat under its registry id, or null = 400.
 */
export function paneToolOf(asked: string | null): { tool: ToolId | null; adapterTool: string | null } | null {
  if (asked === null) return { tool: null, adapterTool: null };
  const known = sanitizeTool(asked);
  if (known) return { tool: known, adapterTool: null };
  const a = chatAdapterOf(asked);
  return a ? { tool: null, adapterTool: a.id } : null;
}

/**
 * An adapter's chat child as the login-shell script the bridge pane runs (every word
 * single-quoted: a policy JSON argument is data, never shell), and its direct form for win32.
 */
export function adapterChatCommand(p: ChatProcess): { file: string; args: string[]; script: string } {
  return { file: p.command, args: [...p.args], script: `exec ${[p.command, ...p.args].map(shellWord).join(' ')}` };
}

/** The tool a bridge pane resumes its own thread on (`bridgeResumeTarget`): the sandboxed one or an instance tool. */
type OwnThreadTool = Parameters<typeof bridgeResumeTarget>[0]['tool'];

/** True when the pane resumes its tool's own thread: Codex's or an instance tool's, never Claude's. */
export function resumesOwnThread(tool: string | null | undefined): tool is OwnThreadTool {
  return sandboxedBridgeTool(tool) || isInstanceTool(tool);
}

/** T3's Claude engine on the bridge (closed): Claude's own adapter, the one with a launch-site argv (D8). */
export function claudeEngineTool(tool: string | null | undefined): boolean {
  return !!tool && !!getAdapter(tool)?.surfaceArgv;
}

/** The chat kind the ledger names (`surface`), or null for a chat whose turns are never his
 *  typed words in the sense of D15 (the Assistant, a board card, an app). A member's own chat is
 *  his words to that member (plan global-uye-ogrenme D7b): `member`. */
export function ownerLedgerSurface(o: {
  mode: string; isAssistant: boolean; card: boolean; app: boolean; member: boolean; superChild: boolean; bridgeTool: string | null;
}): string | null {
  if (o.isAssistant || o.card || o.app) return null;
  if (o.member) return 'member';
  if (o.bridgeTool && isAccountTool(o.bridgeTool)) return o.bridgeTool;
  if (o.superChild) return 'child';
  return o.mode || 'plain';
}

/** One ledger line (contract A): every id the server has for the chat in `keys`, deduped. */
export function ownerTurnLine(o: {
  source: { via: OwnerTurnVia; own: string }; vault: string; surface: string; keys: readonly string[]; session: string;
  at?: string; turn?: string; ref?: string; parts?: readonly string[];
}): OwnerTurnLine {
  return {
    // The ref his `<owner-msg>` carries for this very turn (C4): what a `team ask --origin` names.
    ...(o.ref ? { ref: o.ref } : {}),
    ...(o.parts && o.parts.length ? { parts: [...o.parts] } : {}),
    at: o.at ?? new Date().toISOString(),
    turn: o.turn ?? newOwnerTurnId(),
    vault: o.vault,
    surface: o.surface,
    via: o.source.via,
    keys: [...new Set(o.keys.filter((k) => typeof k === 'string' && k !== ''))],
    session: o.session,
    own: o.source.own,
  };
}

/**
 * A turn held for an account switch, with its source (the client resubmits its TEXT to the
 * restarted pane, so the mark is kept here, by chat and text, and taken once). Every key dies:
 * on its take, or past {@link HELD_MARK_TTL_MS}.
 */
const HELD_MARK_TTL_MS = 15 * 60 * 1000;
const heldOwnerMarks = new Map<string, Array<{ text: string; source: OwnerTurnSource; at: number }>>();

function pruneHeldMarks(now: number): void {
  for (const [chat, list] of heldOwnerMarks) {
    const live = list.filter((e) => now - e.at < HELD_MARK_TTL_MS);
    if (live.length) heldOwnerMarks.set(chat, live);
    else heldOwnerMarks.delete(chat);
  }
}

export function carryHeldOwnerMark(chatId: string, text: string, source: OwnerTurnSource, now: number = Date.now()): void {
  pruneHeldMarks(now);
  if (!chatId || !text || !source.writes) return;
  heldOwnerMarks.set(chatId, [...(heldOwnerMarks.get(chatId) ?? []), { text, source, at: now }]);
}

export function takeHeldOwnerMark(chatId: string, text: string, now: number = Date.now()): OwnerTurnSource | null {
  pruneHeldMarks(now);
  const list = heldOwnerMarks.get(chatId);
  const at = list ? list.findIndex((e) => e.text === text) : -1;
  if (!list || at < 0) return null;
  const [hit] = list.splice(at, 1);
  if (!list.length) heldOwnerMarks.delete(chatId);
  return hit!.source;
}

/** Test seam: a frame as the server builds it (a phone mirror's, the Telegram injector's…). */
export function serverBuiltFrameForTests(json: Record<string, unknown>, origin: Exclude<OwnerFrameOrigin, 'socket'>): Buffer {
  return serverBuiltFrame(json, origin);
}

export function heldOwnerMarkCountForTests(): number {
  let n = 0;
  for (const list of heldOwnerMarks.values()) n += list.length;
  return n;
}
/** The agenda digest each Super Agent's phone mirrors were last sent, by session: an unchanged
 *  one is not sent again. Cleared when no mirror is joined and whenever one joins. */
const digestKeys = new Map<string, string>();
/** When each session's last digest went ({@link digestClock}): a join snapshot read before a
 *  newer push is not sent after it. */
const digestSeq = new Map<string, number>();
/** One clock for every session's pushes and joins: only ever goes up, so a successor under the
 *  same session id (a restart in place) never reads an older chat's count as its own. */
let digestClock = 0;
// Every push of a super record tells that vault's live Super Agent's phone mirrors its agenda
// (lib/super/inbox.ts `pushSuperState`), computed only when a mirror of THIS project is joined.
setSuperDigestSink((contextRoot, state) => {
  const sid = state.session;
  const entry = sid ? findLiveChat(sid) : null;
  if (!sid || !entry?.mirrorFrame || !entry.mirrorCount) return;
  if (resolve(join(entry.projectRoot, '_dream_context')) !== resolve(contextRoot)) return;
  if (entry.mirrorCount() === 0) { digestKeys.delete(sid); stageKeys.delete(sid); return; }
  // The remote stage (a computer or tablet on the tunnel draws it), allowlisted: sent when it
  // changed, before the digest so an agenda never names a card the stage has not drawn yet.
  const stage = JSON.stringify({ type: '_meta', subtype: SUPER_STAGE_FRAME, state: remoteViewOf(contextRoot, state) });
  if (stageKeys.get(sid) !== stage) {
    entry.mirrorFrame(stage);
    stageKeys.set(sid, stage);
  }
  // Titles of the member and routine rows resolved from that vault's disk (phone-mirror.ts).
  const d = superDigestFor(contextRoot, state);
  const sent = digestSentKey(d);
  if (digestKeys.get(sid) === sent) return;
  digestSeq.set(sid, ++digestClock);
  entry.mirrorFrame(superDigestFrame(d));
  // Marked sent only once it went: a send that threw is tried again by the next push.
  digestKeys.set(sid, sent);
});
setMirrorProbe((sid) => (findLiveChat(sid)?.mirrorCount?.() ?? 0) > 0);
/** The remote stage frame each Super Agent's mirrors were last sent, by session. */
const stageKeys = new Map<string, string>();

// ─── Phone-held (hands-free sekmeler W1): a phone never holds a Super child ──────

/** Phone opens in flight, by conversation id (lowercased): counted from the open's decision
 *  until it binds, is refused or its socket closes. */
const phoneOpening = new Map<string, number>();

/** Count a phone open of these ids as in flight. Returns its release (idempotent). */
export function notePhoneOpening(ids: readonly string[]): () => void {
  const keys = [...new Set(ids.filter(Boolean).map((id) => id.toLowerCase()))];
  for (const k of keys) phoneOpening.set(k, (phoneOpening.get(k) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    for (const k of keys) {
      const n = (phoneOpening.get(k) ?? 0) - 1;
      if (n > 0) phoneOpening.set(k, n); else phoneOpening.delete(k);
    }
  };
}

/** Tests only: phone opens still counted. */
export function phoneOpeningCountForTests(): number {
  let n = 0;
  for (const v of phoneOpening.values()) n += v;
  return n;
}

/**
 * THE definition of "phone-held": the live chat's holder socket is a phone socket (tagged in
 * `socketDevice`; not `phoneDeviceShowing`, which also asks for a visible screen), or a phone open
 * naming it is in flight. Ids compared case-blind. The store asks it on every record write.
 */
export function phoneHolds(sessionId: string): boolean {
  const id = sessionId.toLowerCase();
  if (!id) return false;
  if ((phoneOpening.get(id) ?? 0) > 0) return true;
  for (const cand of new Set([sessionId, id])) {
    const holder = findLiveChat(cand)?.holder?.() ?? null;
    if (holder && socketDevice.get(holder)) return true;
  }
  return false;
}
setPhoneHoldsProbe(phoneHolds);

/** How long a delivered card result may take to reach the registry (the switch gate can hold
 *  a frame a moment); past it the delivery counts as failed and the receipt stays held. */
const OWNER_RECEIPT_SEEN_MS = 30_000;

// ── Owner cards a child leaves, done where the owner is (sahip-karti-yerinde K1, K6) ──────────
// The W1 registrations, made once when the server loads this module: the deliverer (a live crew
// child gets its result as an `ownerReceipt` frame, a parked one is woken, an ended one's Super
// has it), the lookup lane B asks before a card action, and the owner's Not needed (his answer
// path, `answerOwnerItem`). The waker is registered by routes/super.ts (its resume core).
registerOwnerReceiptDeliverer(deliverHeldOwnerReceipts);
registerOwnerCardLookup((postingSession, cardRef) => {
  const l = lookupOwnerCard(postingSession, cardRef);
  return l ? { handle: l.handle, target: l.target, itemId: l.itemId, itemOpen: l.itemOpen, superSession: l.superSession } : null;
});
registerOwnerItemCloser(async (l, by) => {
  if (by !== 'not_needed') return 'failed';
  if (!l.itemOpen) return false;
  const rec = ownerItemRecord(l.itemId);
  if (!rec) return 'failed';
  const r = await answerOwnerItem(rec.root, { record: rec.record, item: l.itemId, via: 'bar', answer: { kind: 'dismiss' } });
  // Only a real "answered already" is the already-handled line; any other refusal is a failure.
  return r.ok ? true : r.error === 'already_answered' ? false : 'failed';
});

let deviceRevocationArmed = false;

export function tagDeviceSocket(ws: object, tag: DeviceTag): void {
  socketDevice.set(ws, tag);
}

function deviceStillValid(tag: DeviceTag): boolean {
  return macHandsfreeAuth().store.isValidDeviceHash(tag.idHash);
}

function armDeviceRevocation(): void {
  if (deviceRevocationArmed) return;
  deviceRevocationArmed = true;
  onDeviceSessionsChanged(() => { revokeStaleDeviceSessions(); });
}

/** Close (and, per the store's rule, cut) every chat session whose owning device is no longer
 *  valid in ITS store. Returns how many. */
export function revokeStaleDeviceSessions(): number {
  let n = 0;
  for (const f of peerRevokers) n += f(false);
  for (const s of [...deviceSessions]) {
    const d = s.device();
    if (d && !deviceStillValid(d)) { s.revoke(); n++; continue; }
    const t = s.turnDevice();
    if (t && !deviceStillValid(t)) { s.revokeTurn(); n++; }
  }
  for (const m of superMirrorSets) n += m.revokeStale();
  return n;
}

/**
 * Mac mode's RETURN (planned, never an incident): every session a phone holds lets go of it —
 * its socket (and every Super mirror) is closed 4411 = mode ended, never 4401 = signed out, so a
 * kept phone reloads into its off page; the child DETACHES (keeps running, adoptable by the desktop);
 * nothing is cut. Run BEFORE the Mac devices are revoked, so the revocation finds no phone-owned
 * session left to cut. Returns how many sessions a phone held.
 */
export function releasePhoneSessions(): number {
  let n = 0;
  for (const f of peerRevokers) n += f(true);
  for (const s of [...deviceSessions]) if (s.releasePhone()) n++;
  for (const m of superMirrorSets) n += m.closeAll(MAC_CLOSE_MODE_ENDED, 'mac mode ended');
  return n;
}

/** Tests only: how many sessions the device registry tracks. */
export function deviceSessionCountForTests(): number {
  return deviceSessions.size;
}

/**
 * GET /api/agent/live-chats — every chat child running in this process, for the phone drawer's
 * "Mac'te açık" section: the conversation, its project's registered NAME, its tab title and
 * whether a turn runs. Never a path. Gated like its neighbours (`isAgentRequest`): the desktop
 * on loopback, a phone with its device session.
 */
export async function handleAgentLiveChats(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isAgentRequest(req)) { sendError(res, 403, 'forbidden', 'Available only in the desktop app.'); return; }
  const byPath = new Map(listVaults().map((v) => [v.path.replace(/\/+$/, ''), v.name]));
  // A phone sees only the chosen projects' chats (AC16), never an unregistered folder's.
  const phone = isPhoneSocket(req);
  const visible = (vault: string | null): boolean => !phone || (vault !== null && isMacExposed(vault));
  const registry = listChats();
  // K4: a run a tab holds on the Mac is no chat of the phone's.
  // A child a Super end is closing reads as finishing, never running: the window would reopen
  // its just-closed tab before the record says ended (holdChatEnding, field 2026-12-02).
  const liveRuns = runChecks();
  const snapshot = liveChatsSnapshot()
    .filter((e) => !phone || !liveRuns.phoneReadsAsRun(join(e.projectRoot, '_dream_context'), [e.conversationId]))
    .map((e) => (!e.draining && chatEndingHeld(e.conversationId) ? { ...e, draining: true as const } : e));
  const chats: LiveChatWire[] = snapshot
    .filter((e) => !e.draining)
    .map((e) => {
      const vault = byPath.get(e.projectRoot.replace(/\/+$/, '')) ?? null;
      const entries = liveChatEntries(registry, e.conversationId);
      return {
        conversationId: e.conversationId, vault, title: vault ? liveChatTitle(e.projectRoot, e.conversationId) : null,
        ...(e.tool ? { tool: e.tool } : {}),
        busy: e.busy, state: liveChatState(e.busy, entries.map((r) => r.status)),
        ...liveRowLine(e, entries, vault ? join(e.projectRoot, '_dream_context') : null),
      };
    })
    .filter((c) => visible(c.vault));
  // AC18: conversations still finishing after a takeover — never listed as a past chat either.
  const draining = snapshot
    .filter((e) => e.draining && visible(byPath.get(e.projectRoot.replace(/\/+$/, '')) ?? null))
    .map((e) => e.conversationId);
  // A phone: a Super Agent and the owner's chats live side by side. Its row and its work come
  // from the record; its session and its children are never listed as the owner's chats.
  if (!phone) { sendJson(res, 200, { chats, draining }); return; }
  const records = new Map<string, PhoneSuperRecord>();
  // Every project's records at once, each answered within its budget (last-known-reads.ts): one
  // after the other, a loaded Mac took 32 s for this list.
  const reads = new Map(await Promise.all([...byPath].filter(([, name]) => visible(name)).map(async ([path, name]) => {
    const ctx = join(path, '_dream_context');
    const idx = superEntry(ctx);
    const on = !!idx.session && idx.enabled;
    const [state, marks, held, members] = await Promise.all([
      listedSuperState(ctx, superSanitizeOpts()).catch((err: unknown) => { console.warn(`[live-chats] the Super record of ${name} did not read:`, (err as Error)?.message ?? err); return null; }),
      on ? listedReadMarks(ctx).catch(() => null) : null,
      listedMemberSessions(ctx, superSanitizeOpts()).catch(() => new Set<string>()),
      listedMemberSummaries(ctx, superSanitizeOpts()).catch(() => [] as SuperMemberSummary[]),
    ]);
    return [path, { state, marks, held, members }] as const;
  })));
  // Taken after the wait above, so a run recorded during it is known.
  const runs = runChecks();
  for (const [path, name] of byPath) {
    if (!visible(name)) continue;
    const ctx = join(path, '_dream_context');
    const idx = superEntry(ctx);
    if (!idx.session) continue;
    // The record is read only for a project handed over: a parked one is just its session id.
    // A record that will not read costs its jobs, never the phone's whole list.
    const state = idx.enabled ? reads.get(path)?.state ?? null : null;
    // An adopted chat is the owner's once the record lets it go: History keeps listing it.
    const formerAdopted = new Set(state?.formerAdopted ?? []);
    // The row's facts, the Mac side menu's own rule, and its read line (row-facts.ts, read-marks).
    const marks = idx.enabled ? reads.get(path)?.marks ?? null : null;
    const facts = state ? superRowFacts(state) : null;
    const stored = marks?.lastLine ?? null;
    // No stored line yet: its transcript gives the line AND its time, or the row sinks undated.
    const tail = facts && !stored ? chatTail(ctx, idx.session) : null;
    records.set(name, {
      session: idx.session, enabled: idx.enabled, former: (state?.formerChildren ?? []).filter((id) => !formerAdopted.has(id)),
      ...(facts ? { facts: {
        working: facts.working, asking: facts.asking, unread: unseenReplies(marks),
        lastLine: stored?.text ?? tail?.line ?? null, lastAt: stored?.at ?? tail?.at ?? null,
      } } : {}),
      children: Object.entries(state?.children ?? {}).filter(([id]) => !runs.phoneReadsAsRun(ctx, [id])).map(([id, c]) => ({
        id, title: childDigestName(state!, id), startedAt: c.startedAt,
        ...(c.endedAt !== undefined ? { endedAt: c.endedAt } : {}), ...(c.adopted ? { adopted: true } : {}),
      })),
    });
  }
  const view = phoneLiveChats(chats, records);
  // Each project's AI Team members as Supers (plan-r10 2.4): one entry per project with each
  // member's owner-facing state; a member's Super session and its children are never his chats.
  // `pending` is the window's spawn signal (the phone never opens a Super chat): never sent here.
  const memberRows: Array<{ vault: string; members: Array<ReturnType<typeof phoneMemberRow> & { photo?: number }> }> = [];
  const memberHeld = new Set<string>();
  for (const [path, name] of byPath) {
    if (!visible(name)) continue;
    const ctx = join(path, '_dream_context');
    for (const id of reads.get(path)?.held ?? []) memberHeld.add(id);
    const members = reads.get(path)?.members ?? [];
    if (members.length) {
      memberRows.push({
        vault: name,
        members: members.map((m) => {
          const photo = memberPhotoStamp(ctx, m.slug);
          // A member whose replies predate the stored line (Doc, 2026-12-11) reads its transcript once.
          const tail = m.lastLine ? null : chatTail(ctx, m.session);
          const lastLine = m.lastLine ?? tail?.line;
          // Never talked to: its routine's last run speaks for it.
          const lastRun = lastLine ? null : memberLastRun(ctx, m.slug);
          return { ...phoneMemberRow(m), ...(lastLine ? { lastLine } : {}), ...(tail?.at ? { lastAt: Math.max(m.lastAt, tail.at) } : {}), ...(lastRun ? { lastRun } : {}), ...(photo !== undefined ? { photo } : {}) };
        }),
      });
    }
  }
  // Each project's own logo, as a stamp (the phone draws it on its Super row).
  const logos: Record<string, number> = {};
  for (const [path, name] of byPath) {
    if (!visible(name)) continue;
    const stamp = projectLogoStamp(join(path, '_dream_context'));
    if (stamp !== undefined) logos[name] = stamp;
  }
  // The phone's open tabs the Mac does not run: the same line and time, from their transcripts.
  const running = new Set(chats.map((c) => c.conversationId));
  const tails: Record<string, ChatTailWire> = {};
  for (const [path, name] of byPath) {
    if (!visible(name)) continue;
    const ctx = join(path, '_dream_context');
    const stopped = phoneRosterChats(ctx).filter((m) => !running.has(m.id));
    if (!stopped.length) continue;
    // A Super's own chats are no rows of his: handed over, the phone knows them by `supers`; taken
    // back, the record says it here. A record that did not read (null): no row rather than a wrong one.
    const record = reads.get(path)?.state ?? null;
    const theirs = !record ? null : superEntry(ctx).enabled ? new Set<string>() : takenBackSuperIds(record);
    for (const { id, title, tool } of stopped) {
      // The roster is the phone's own words: an id of a project he did not choose says nothing (AC16).
      const file = chatFileOf(ctx, id);
      if (file?.store === 'claude' && phoneTranscriptRefused(req, ctx, file.path)) continue;
      const tail = chatTail(ctx, id);
      if (!tail.unknown) tails[id] = { lastLine: tail.line, updatedAt: tail.at, ...(!theirs || theirs.has(id) || memberHeld.has(id) ? {} : { vault: name, title, ...(tool ? { tool } : {}) }) };
    }
  }
  const ownChats = memberHeld.size ? view.chats.filter((c) => !memberHeld.has((c as { conversationId: string }).conversationId)) : view.chats;
  sendJson(res, 200, { chats: ownChats, draining, tails, ...(view.supers.length ? { supers: view.supers } : {}), ...(view.parked.length ? { parked: view.parked } : {}), ...(memberRows.length ? { members: memberRows } : {}), ...(Object.keys(logos).length ? { logos } : {}) });
}

/** A live chat's registry entries. By the pin too (2026-12-11): a live chat is keyed by its pin,
 *  the registry entry by the Claude session the pin runs now. They part after a /clear or a
 *  handoff (the Super's every handoff), and the row lost its line, its question and its work. */
export function liveChatEntries<E extends Pick<ChatEntry, 'sessionId' | 'conversationId'>>(registry: readonly E[], id: string): E[] {
  return registry.filter((r) => r.conversationId === id || r.sessionId === id);
}

/** AC18: what the drawer says about a live chat. A question waiting wins; then a turn running
 *  (the live entry's own `busy`, or a registry entry working); else idle. A chat that is only
 *  `starting` has been sent nothing (the CLI announces itself on the first message; a sent
 *  message makes it busy), so it is idle: "Working" there would never end. */
export function liveChatState(busy: boolean, statuses: readonly ChatStatus[]): LiveChatWire['state'] {
  const live = statuses.filter((s) => s !== 'gone');
  if (live.includes('asking')) return 'asking';
  if (busy || live.includes('working')) return 'working';
  return 'idle';
}

/** AC21: when a live chat last moved (epoch ms), for the list's age: a turn starting or ending,
 *  or a registry entry changing state (a question, a permission). null when none is known. */
export function liveChatUpdatedAt(
  e: { turnStartedAt: number | null; lastTurnEndedAt: number | null },
  entries: readonly Pick<ChatEntry, 'updatedAt'>[],
): number | null {
  const times = [e.turnStartedAt ?? 0, e.lastTurnEndedAt ?? 0, ...entries.map((r) => Date.parse(r.updatedAt) || 0)];
  const newest = Math.max(...times);
  return newest > 0 ? newest : null;
}

/** AC19: the one line the phone stack shows under a live chat. A waiting question wins (its text);
 *  a permission shows only its TOOL NAME (never the command or path, as the push does); else the
 *  last line of the newest assistant text. Whitespace collapsed, clipped to 140 with `…`. */
export function liveChatLastLine(entries: readonly Pick<ChatEntry, 'status' | 'pendingQuestion' | 'lastAssistantText'>[]): string | null {
  const live = entries.filter((e) => e.status !== 'gone');
  const asking = live.find((e) => e.pendingQuestion);
  if (asking?.pendingQuestion) {
    const q = asking.pendingQuestion;
    return q.isPermission ? clipLine(q.toolName) : firstLineOf(q.text);
  }
  for (const e of [...live].reverse()) {
    const line = lastLineOf(e.lastAssistantText[e.lastAssistantText.length - 1]);
    if (line) return line;
  }
  return null;
}

/** A running chat's row line and time. Until this process has had a turn or a question of its own
 *  the registry only knows when the chat was opened, so its transcript speaks, as in every other
 *  row; after that the registry does, and the transcript fills what it does not know. */
export function liveRowLine(e: { conversationId: string; turnStartedAt: number | null; lastTurnEndedAt: number | null }, entries: readonly ChatEntry[], contextRoot: string | null): ChatTailWire {
  const lastLine = contextRoot ? liveChatLastLine(entries) : null;
  const updatedAt = liveChatUpdatedAt(e, entries);
  const untouched = !e.turnStartedAt && !e.lastTurnEndedAt && entries.every((r) => r.status === 'starting' || r.status === 'gone');
  if (!contextRoot || (!untouched && lastLine && updatedAt)) return { lastLine, updatedAt };
  const tail = chatTail(contextRoot, e.conversationId);
  return untouched
    ? { lastLine: tail.line ?? lastLine, updatedAt: tail.at ?? updatedAt }
    : { lastLine: lastLine ?? tail.line, updatedAt: updatedAt ?? tail.at };
}

/** What a chat that goes on registers with: its title as before, its newest texts from the session
 *  its pin runs NOW. The pin's own file is the older one after a /clear, a handoff or a move to
 *  Codex or Antigravity, and its reply stood in the row until the next one. */
export function seedOfHeldChat(contextRoot: string, held: string, mapped = ''): ReturnType<typeof seedForConversation> {
  const seed = seedForConversation(contextRoot, [held, mapped]);
  const file = chatFileOf(contextRoot, held);
  if (!file || (file.store === 'claude' && file.id === held)) return seed;
  const { lastAssistantText: _text, lastAssistantAt: _at, ...rest } = seed;
  if (file.store === 'claude') {
    const { title: _title, ...now } = seedForConversation(null, [file.id]);
    return { ...rest, ...now };
  }
  const tail = chatTail(contextRoot, held);
  // The person's own words are no reply: the Super would read a brief back as its child's answer.
  if (!tail.line || tail.asked) return rest;
  return { ...rest, lastAssistantText: [tail.line], ...(tail.at ? { lastAssistantAt: tail.at } : {}) };
}

/** Where a conversation's words are on this Mac: the session its pin runs now first (after a
 *  /clear or a handoff the pin's own file is the older one), in Claude's shape, a Codex rollout or
 *  an Antigravity thread. A list's poll asks, so a miss is the cheap `display` one. */
interface ChatFile { path: string; id: string; store: 'claude' | 'codex' | 'instance' }
function chatFileOf(contextRoot: string, sessionId: string): ChatFile | null {
  const ids = [resolveAgentSession(contextRoot, sessionId), sessionId].filter(Boolean);
  // Every store for the current session before the pin's: a chat moved to Codex or Antigravity in
  // place keeps its old Claude transcript under the pin, days behind.
  for (const id of ids) {
    const path = findTranscriptBySessionId([id], homedir(), 'display');
    if (path) return { path, id, store: 'claude' };
    const rollout = codexRolloutOf(id);
    if (rollout) return { path: rollout, id, store: 'codex' };
    const thread = instanceThreadPath(id);
    if (thread) return { path: thread, id, store: 'instance' };
  }
  return null;
}

/** `findCodexRollout` walks every day folder: a list read asks again for an id with none at most
 *  every {@link NO_ROLLOUT_MS}, and never for one it found. */
const NO_ROLLOUT_MS = 30_000;
const rollouts = new Map<string, { path: string | null; until: number }>();
function codexRolloutOf(id: string): string | null {
  const known = rollouts.get(id);
  if (known && (known.path || Date.now() < known.until)) return known.path;
  const path = findCodexRollout(id, join(homedir(), '.codex'));
  if (rollouts.size > 500) rollouts.clear();
  rollouts.set(id, { path, until: Date.now() + NO_ROLLOUT_MS });
  return path;
}

const NOT_SHOWN: RowTail = { line: null, at: null, unknown: true };

/** The newest item with words in a Codex or Antigravity history: a reply first, else his own. */
function tailOfItems(items: readonly ChatHistoryItem[]): RowTail | null {
  for (const kind of ['text', 'user'] as const) {
    for (let i = items.length - 1; i >= 0; i--) {
      const line = items[i].kind === kind ? lastLineOf(items[i].text) : null;
      if (line) return { line, at: items[i].at ?? null, ...(kind === 'user' ? { asked: true as const } : {}) };
    }
  }
  return null;
}

/** A conversation's newest reply (line and time) from the END of its transcript; his own last
 *  words when nothing answered yet. A run is no chat of the phone's (K4), and a thread of another
 *  project is not this list's: neither gives anything. */
function readChatTail(contextRoot: string, sessionId: string): RowTail {
  const file = chatFileOf(contextRoot, sessionId);
  if (!file) return { line: null, at: null };
  if (phoneReadsAsRun(contextRoot, [sessionId, file.id])) return NOT_SHOWN;
  if (file.store === 'instance') {
    const h = instanceHistory({ thread: file.id, contextRoot });
    return (h === 'refuse' ? null : tailOfItems(h.items)) ?? NOT_SHOWN;
  }
  if (file.store === 'codex') {
    if (codexThreadOwnership(file.id, dirname(contextRoot), join(homedir(), '.codex')) !== 'owned') return NOT_SHOWN;
    // A thread can end in a long run of tool output: the tail grows until it holds words.
    for (let bytes = 64 * 1024; bytes <= 1024 * 1024; bytes *= 4) {
      const tail = tailOfItems(parseCodexRolloutHistory(readTail(file.path, bytes)));
      if (tail) return tail;
    }
    return NOT_SHOWN;
  }
  const seed = seedForConversation(contextRoot, [file.id]);
  const texts = seed.lastAssistantText ?? [];
  for (let i = texts.length - 1; i >= 0; i--) {
    const line = lastLineOf(texts[i]);
    if (line) return { line, at: seed.lastAssistantAt ?? null };
  }
  const line = lastLineOf(scanChunk(readTail(file.path), 2).prompts.at(-1));
  return line ? { line, at: Math.round(statSync(file.path).mtimeMs) } : NOT_SHOWN;
}

/** {@link readChatTail}, read again only when the transcript changed (`seededTail`). */
export function chatTail(contextRoot: string, sessionId: string | null | undefined): RowTail {
  return seededTail(contextRoot, sessionId, readChatTail, (root, id) => {
    const file = chatFileOf(root, id);
    if (!file) return '';
    const st = statSync(file.path);
    return `${file.path}\u0000${st.mtimeMs}\u0000${st.size}`;
  });
}

/** What a taken-back Super's record still names as the Super's: its session and its jobs, never a
 *  chat of the owner's it had adopted, nor one released to him at take-back. */
function takenBackSuperIds(s: SuperState): Set<string> {
  const his = new Set([...(s.released ?? []), ...(s.formerAdopted ?? [])]);
  return new Set([
    ...(s.session ? [s.session] : []),
    ...Object.entries(s.children).flatMap(([id, c]) => (c.adopted ? [] : [id])),
    ...(s.formerChildren ?? []),
  ].filter((id) => !his.has(id)));
}

/** The conversations the phone's own roster holds open in one project (never a shell or a run). */
function phoneRosterChats(contextRoot: string): Array<{ id: string; title: string; tool?: 'codex' | 'antigravity' }> {
  try {
    const roster = JSON.parse(readFileSync(join(contextRoot, 'state', '.agent-sessions.phone.json'), 'utf-8')) as { sessions?: Array<{ sessionId?: unknown; kind?: unknown; title?: unknown; tool?: unknown }> };
    return (roster.sessions ?? []).flatMap((m) => (m && typeof m.sessionId === 'string' && m.sessionId && m.kind !== 'shell' && m.kind !== 'automation' ? [{
      id: m.sessionId, title: typeof m.title === 'string' ? m.title.slice(0, 120) : '',
      ...(m.tool === 'codex' || m.tool === 'antigravity' ? { tool: m.tool } : {}),
    }] : []));
  } catch { return []; /* absent or unreadable */ }
}

/** The tab title a live conversation carries in the desktop roster (or the phone's), if any. */
function liveChatTitle(projectRoot: string, conversationId: string): string | null {
  for (const file of ['.agent-sessions.json', '.agent-sessions.phone.json']) {
    try {
      const roster = JSON.parse(readFileSync(join(projectRoot, '_dream_context', 'state', file), 'utf-8')) as { sessions?: Array<{ sessionId?: unknown; title?: unknown }> };
      const hit = roster.sessions?.find((m) => m && m.sessionId === conversationId);
      if (hit && typeof hit.title === 'string' && hit.title.trim()) return hit.title.slice(0, 120);
    } catch { /* absent or unreadable */ }
  }
  return null;
}

/**
 * The passive reattach's liveness probe (Mac mode, contract.ts): ping the holder and wait up to
 * {@link HOLDER_PROBE_MS} for its pong. 'alive' = a live client holds the chat (the new socket
 * must not evict it); 'dead' = no pong (half-open: a dropped phone, the client's own dead
 * connection); 'gone' = the holder closed during the probe. ONE probe per holder at a time: a
 * second passive open shares the first one's result. The pong listener is removed when it ends.
 */
/** The answer to a client's app ping frame (contract.ts `APP_PING`), or null for any other
 *  frame. A cheap substring test first: most frames are the owner's words or control frames. */
export function appPongOf(raw: Buffer | string): string | null {
  const str = typeof raw === 'string' ? raw : raw.toString('utf-8');
  if (str.length > 200 || !str.includes('"app_ping"')) return null;
  try { return appPongFrame(JSON.parse(str) as { type?: unknown; n?: unknown }); } catch { return null; }
}

/** Answer `raw` on `ws` when it is an app ping; true when it was one (nothing else reads it). */
export function answerAppPing(ws: { readyState: number; OPEN: number; send(d: string): void }, raw: Buffer | string): boolean {
  const pong = appPongOf(raw);
  if (pong === null) return false;
  if (ws.readyState === ws.OPEN) { try { ws.send(pong); } catch { /* closing */ } }
  // D8: an open phone's liveness ping keeps an awake Mac awake (a device socket only).
  notePhoneActivityHash(socketDevice.get(ws)?.idHash);
  return true;
}

const closed = (sock: import('ws').WebSocket): Promise<'gone'> => new Promise((done) => {
  if (sock.readyState !== sock.OPEN) done('gone'); else sock.once('close', () => done('gone'));
});

const holderProbes = new WeakMap<object, Promise<'alive' | 'dead' | 'gone'>>();
export function probeHolder(holder: import('ws').WebSocket, ms: number = HOLDER_PROBE_MS): Promise<'alive' | 'dead' | 'gone'> {
  const running = holderProbes.get(holder);
  if (running) return running;
  const p = new Promise<'alive' | 'dead' | 'gone'>((resolveProbe) => {
    let done = false;
    const finish = (v: 'alive' | 'dead' | 'gone'): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      holder.off('pong', onPong);
      holder.off('close', onClose);
      holderProbes.delete(holder);
      resolveProbe(v);
    };
    const onPong = (): void => finish('alive');
    const onClose = (): void => finish('gone');
    const timer = setTimeout(() => finish('dead'), ms);
    holder.on('pong', onPong);
    holder.on('close', onClose);
    if (holder.readyState !== holder.OPEN) { finish('gone'); return; }
    try { holder.ping(); } catch { finish('gone'); }
  });
  holderProbes.set(holder, p);
  return p;
}

/**
 * A passive reattach on an accepted socket: adopt a DETACHED child at once; when a socket still
 * holds it, probe that holder — no pong → adopt (the half-open holder is terminated, as
 * before); a pong → close the NEW socket {@link MAC_CLOSE_TAKEN_OVER}, evicting nobody. Before
 * adopting, the probed socket must still be the holder; else the new holder is probed. Returns
 * false when the child could not be adopted (exiting) — the caller then resumes it fresh.
 */
export async function passiveAdopt(
  entry: LiveChatEntry,
  ws: import('ws').WebSocket,
  /** Re-checked at the moment of binding: true = the chat became a Super child meanwhile, so a
   *  phone must not bind it (the caller makes the socket a watch-only mirror or closes it 4403);
   *  the frames held for the bind are dropped, never replayed into a read-only mirror. */
  handedOver?: () => boolean,
): Promise<'adopted' | 'peered' | 'taken' | 'aborted' | 'unadoptable' | 'handed_over'> {
  // The client sees its socket OPEN the moment the upgrade completes, but the chat binds it only
  // once the probe has decided (up to HOLDER_PROBE_MS). A frame sent in that window (the owner
  // typing right after a reconnect) is held here and replayed into the chat after the adopt —
  // never silently dropped (found by scripts/verify/handsfree-mac.mjs, M8).
  // Until the chat binds it (and for good on a 4409), nothing else listens for 'error' on this
  // socket: one malformed frame would be an unhandled 'error' event and exit the server. ws
  // closes the socket itself on a protocol error, so the probe below ends as 'aborted'.
  ws.on('error', () => { /* the close that follows is what we act on */ });
  const held: Array<Buffer | string> = [];
  // The client's liveness check is answered at once even here: the holder probe can take up to
  // HOLDER_PROBE_MS, longer than the client waits before it opens another socket beside this one
  // (review r1, baglanti-kopuyor).
  let picked: () => void = () => { /* set below */ };
  const wasPicked = new Promise<'dead'>((done) => { picked = () => done('dead'); });
  const hold = (d: Buffer | string): void => { picked(); if (answerAppPing(ws, d)) return; if (held.length < 64) held.push(d); };
  ws.on('message', hold);
  const adoptNow = (): 'adopted' | 'unadoptable' | 'handed_over' => {
    ws.off('message', hold);
    if (handedOver?.()) { held.length = 0; return 'handed_over'; }
    if (!entry.adopt(ws)) return 'unadoptable';
    for (const d of held.splice(0)) ws.emit('message', d);
    return 'adopted';
  };
  try {
    for (let round = 0; round < 8; round++) {
      if (ws.readyState !== ws.OPEN) return 'aborted';
      const holder = entry.holder ? entry.holder() : null;
      if (!holder || holder === ws) return adoptNow();
      const page = socketPage.get(ws);
      // The page's own older socket: only the page knows which of its two it will use, and it may
      // still write into the old one. It speaks on the new one once it picked it; until then nothing
      // here may end the old one, however long that is silent.
      const verdict = page && page === socketPage.get(holder)
        ? await Promise.race([wasPicked, closed(holder), closed(ws)])
        : await probeHolder(holder);
      if (ws.readyState !== ws.OPEN) return 'aborted';
      const now = entry.holder ? entry.holder() : null;
      if (now !== holder) continue;            // someone else adopted meanwhile: probe the new one
      if (verdict === 'alive') {
        // The holder stays; this screen joins beside it, reading live and free to write (owner
        // 2026-12-20). Only a child that cannot take a peer turns it away.
        ws.off('message', hold);
        if (handedOver?.()) { held.length = 0; return 'handed_over'; }
        if (entry.peer?.(ws)) {
          for (const d of held.splice(0)) ws.emit('message', d);
          return 'peered';
        }
        try { ws.close(MAC_CLOSE_TAKEN_OVER, 'taken_over'); } catch { /* gone */ }
        return 'taken';
      }
      return adoptNow();
    }
    try { ws.close(MAC_CLOSE_TAKEN_OVER, 'taken_over'); } catch { /* gone */ }
    return 'taken';
  } finally {
    ws.off('message', hold);
  }
}

/**
 * Attach the agent-chat WebSocket upgrade handler to the shared http server.
 * Path: `/api/agent/chat?vault=<name>&bypass=0|1&(sessionId|resume)=<uuid>&model=<alias>
 * &effort=<lvl>&mode=basic|plan|develop&promptToken=<token>&prompt=<inline>&deferPrompt=0|1`.
 * No-ops (rejects the upgrade) unless the desktop gate is on and the peer is trusted:
 * loopback, or — with remote access explicitly enabled — a token-bearing tailnet device
 * (see `remote-access.ts` for why that gate wants all three facts at once). `networkToken`
 * is the server's per-process credential, null on a loopback bind where none is minted.
 */
/** Lean MCP subsets a killed server left behind are swept once, at the first attach (D14). */
let leanSwept = false;

export function attachAgentChat(server: Server, opts: { networkToken?: string | null; windowControlPort?: number } = {}): void {
  if (!leanSwept) { leanSwept = true; try { sweepLeanMcpDir(); } catch { /* next start */ } }
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    try { onUpgrade(req, socket, head); } catch (err) {
      // Words only for a peer the handler's own gates let open chats; it may have thrown before them.
      let hear = false;
      try {
        hear = isPhoneSocket(req) ? isAgentRequest(req) && isMacOriginAllowed(req)
          : isDesktop() && (isLoopback(req) ? isSameOriginStrict(req) : isTrustedRemotePeer(req, opts.networkToken ?? null));
      } catch { /* unknown: no words */ }
      upgradeBroke(req, socket, head, err, hear);
    }
  });
  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let parsedUrl: URL;
    try { parsedUrl = new URL(req.url || '/', `http://${req.headers.host}`); }
    catch { socket.destroy(); return; }
    if (parsedUrl.pathname !== '/api/agent/chat') return; // not ours — leave for others
    watchChatSocket(socket, {
      phone: isPhoneSocket(req), reattach: parsedUrl.searchParams.get('reattach') ?? '',
      session: sanitizeUuid(parsedUrl.searchParams.get('resume')) || sanitizeUuid(parsedUrl.searchParams.get('sessionId')),
    });

    const vault = parsedUrl.searchParams.get('vault');

    // The dreamcontext Assistant's hidden vault: loopback + desktop, UNCONDITIONALLY. This
    // branch runs BEFORE the tailnet OR below, so a remote peer holding a valid network token
    // never reaches the assistant — its session carries a credential that drives every project.
    const assistant = isAssistantVault(vault);
    const globalTeam = isGlobalTeamVault(vault);
    const phone = isPhoneSocket(req);
    if (phone && globalTeam) { rejectUpgrade(socket, 403); return; }
    if (globalTeam) {
      // The Global team's home (plan ekip-penceresi-v2 C5): the Assistant's gate, copied, BEFORE
      // the tailnet OR. Loopback desktop, the app's own page, this very origin, a READY home.
      if (!isDesktop() || !isLoopback(req)) { rejectUpgrade(socket, 403); return; }
      if (isForeignOriginUpgrade(req)) { rejectUpgrade(socket, 403); return; }
      if (!isSameOriginStrict(req)) { rejectUpgrade(socket, 403); return; }
      if (!globalHomeIsReady()) { rejectUpgrade(socket, 400); return; }
    } else if (phone) {
      // Mac mode's phone listener: cloudflared dials from 127.0.0.1, so nothing here is trusted
      // for being loopback. Only a MAC device session with the tunnel's own Origin opens a chat
      // (the listener's upgrade gate checked these first; again here so this never relies on
      // its order). The Assistant never runs for a phone.
      if (assistant || !isAgentRequest(req) || !isMacOriginAllowed(req)) { rejectUpgrade(socket, 403); return; }
      // AC16: only the projects chosen at start — a chat of any other project is refused.
      if (!isMacExposed(vault)) { rejectUpgrade(socket, 403); return; }
    } else if (assistant) {
      if (!isDesktop() || !isLoopback(req)) { rejectUpgrade(socket, 403); return; }
      // …and only from the app's own pages: a website the owner visits is loopback too.
      if (isForeignOriginUpgrade(req)) { rejectUpgrade(socket, 403); return; }
      // …and only from THIS origin, port included, under a loopback Host (T0): an approved
      // dev server on another loopback port, or a rebinding page, is not the app.
      if (!isSameOriginStrict(req)) { rejectUpgrade(socket, 403); return; }
      if (!assistantExists()) { rejectUpgrade(socket, 400); return; }
    } else {
      // A loopback peer must be this very origin (T0: a page on another loopback port could
      // otherwise drive a `bypass=1` session); a tailnet peer keeps its own three-fact gate.
      const trusted = isLoopback(req)
        ? isSameOriginStrict(req)
        : isTrustedRemotePeer(req, opts.networkToken ?? null);
      if (!isDesktop() || !trusted) { rejectUpgrade(socket, 403); return; }
    }

    const projectRoot = resolveVaultProjectRoot(vault, { allowAssistant: assistant, allowGlobal: globalTeam });
    if (!projectRoot) { rejectUpgrade(socket, 400); return; }

    // An app's conversation, from its frame or from any other pane (apps/app-chat-gate.ts): every
    // reader below sees the rebuilt URL, so what the page asked for beyond it reaches nothing.
    const appUpgrade = appChatUpgrade({
      url: parsedUrl, vault, projectRoot, phone, assistant,
      sameOrigin: () => isLoopback(req) && isSameOriginStrict(req),
      isLive: (id) => !!findLiveChat(id), hasTranscript: claudeConversationExists,
    });
    if (appUpgrade && 'refuse' in appUpgrade) { rejectUpgrade(socket, appUpgrade.refuse); return; }
    // Refused with words the pane shows, and no record left behind.
    if (appUpgrade && 'say' in appUpgrade) { refuseAppSocket(req, socket, head, appUpgrade.say); return; }
    const url = appUpgrade?.url ?? parsedUrl;
    socket.once('close', () => appUpgrade?.hold?.());

    // A phone naming a conversation a handed-over Super's chat draws means that chat
    // (pane-of.ts): it joins the live one as its mirror below, never a second resume of it.
    const chatOf = (id: string): string => {
      const sup = phone && id ? superPaneOf(join(projectRoot, '_dream_context'), id) : null;
      return sup?.shown ? sup.session : id;
    };
    const sessionId = chatOf(sanitizeUuid(url.searchParams.get('sessionId')));
    const resumeId = chatOf(sanitizeUuid(url.searchParams.get('resume')));
    // The project's first read (plan ilk-acilis C15a): its spawn is decided HERE, before `bypass`
    // or any MCP is read: the one-time ticket its delegate minted, or a record that marks the
    // conversation, or (fail closed, a reconnect re-sends the URL) any lean child of this vault
    // while a first read is in flight. Such a child runs `auto` with no MCP, whatever the URL says.
    const firstReadChild = !assistant && firstReadUpgrade(url.searchParams, join(projectRoot, '_dream_context'), [resumeId, sessionId]);
    const bypass = !firstReadChild && url.searchParams.get('bypass') === '1';
    const model = sanitizeModel(url.searchParams.get('model'));
    const modelSource = parseModelSource(url.searchParams.get('modelSource'));
    // The effort is gated once the tool is read (D10: a level the tool lists for the model).
    const effortParam = url.searchParams.get('effort');
    // Selects a system-prompt append, not an argv element — an unknown value degrades to
    // plain Claude Code rather than to a half-applied mode. See sanitizeChatMode.
    const mode = sanitizeChatMode(url.searchParams.get('mode'), vault);
    // A Super Agent's delegated child (orchestration plan r5 D14): `lean=1` and the MCP servers
    // its job named (`mcp=a,b`). Lean only ever NARROWS what a chat gets, so a forged `lean=1`
    // costs its sender servers; the names are re-checked here against the servers the user
    // really has (own keys), and again when the subset is written. Never the Assistant or a
    // Super Agent's own session.
    // A child the super record names is lean from its RECORD, whatever the URL says (a window
    // that reloaded before the record arrived asks for nothing); the URL's `lean` covers a child
    // opened before its record lands. A name the user no longer has is DROPPED, never widened,
    // never a refusal that would lock the conversation out.
    const lean = leanMcpForUpgrade({
      assistant, mode, conversation: resumeId || sessionId, lean: url.searchParams.get('lean'), mcp: url.searchParams.get('mcp'),
      recorded: delegatedChildMcp, known: () => knownChildMcp(projectRoot).all,
    });
    if (lean === 'refuse') { rejectUpgrade(socket, 400); return; }
    const leanMcp = firstReadChild ? [] : lean ?? undefined;
    // A member Super's child (plan-r10 1, security r8-2): marked, and capped at the member's level.
    // Its crew: the record, else the one-time `crewTicket` its member's delegate minted, else fail
    // closed while any member delegates (the cap reads every member the mark could stand for).
    const crew = leanMcp ? memberCrewDecision({ conversation: resumeId || sessionId, ticket: url.searchParams.get('crewTicket'), hint: url.searchParams.get('memberCrew'), contextRoot: join(projectRoot, '_dream_context') }) : { mark: null, cap: [] };
    const memberCrew = crew.mark;
    const memberCrewCap = crew.cap;
    // The project's Super Agent (plan-r7 D3): exactly ONE super session per vault, the one the
    // hand-over recorded (`POST /api/super/enable` mints it). A different id is a second super
    // agent and is refused; a same-id respawn (account switch, Resume, reattach) passes. The
    // phone never runs the hand-over (D4), and no session recorded yet means no super chat.
    // A phone and a handed-over Super Agent (lib/super/phone-mirror.ts): the phone joins the
    // live super chat as a MIRROR beside the window that holds it, never adopting, superseding or
    // respawning it; any other phone open naming that session, and `mode=super`, is refused.
    const superCtx = join(projectRoot, '_dream_context');
    const superIdx = superEntry(superCtx);
    /** A super chat live on the Mac in THIS project, with mirrors to join. */
    const mirrorable = (sid: string | null) => { const l = sid ? findLiveChat(sid) : null; return l?.mirror && l.projectRoot === projectRoot ? l : null; };
    // A member's own Super session of ANOTHER project (plan-r10 2.4): never opened from here.
    if (phone && [resumeId, sessionId].some((id) => { const ref = id ? superOfSession(id) : null; return !!ref && ref.superId !== 'main' && resolve(ref.root) !== resolve(superCtx); })) { rejectUpgrade(socket, 403); return; }
    // This project's member Supers (plan-r10 2.4): each record's session is held like main's. The
    // phone MIRRORS a live one (on, approved, live on the Mac) and is refused any other open of it.
    const memberSupers: PhoneMemberSuper[] = phone ? [...superIndex(superCtx)].flatMap(([id, e]) => {
      const slug = memberOfSuperId(id);
      return slug ? [{ slug, session: e.session, enabled: e.enabled, live: !!mirrorable(e.session), ready: () => memberCallState(superCtx, slug).state === 'ready' }] : [];
    }) : [];
    const phoneSuper = phone
      ? phoneSuperOpen({ mode, resumeId, sessionId, index: superIdx, liveSuper: !!mirrorable(superIdx.session), members: memberSupers })
      : 'pass';
    if (phoneSuper === 'refuse') { rejectUpgrade(socket, 403); return; }
    if (phoneSuper === 'mirror') {
      // Main's live Super, or the named member's: the owner's words go to THAT chat as his message.
      const member = opensSession({ resumeId, sessionId }, superIdx.session) ? null : memberSupers.find((m) => opensSession({ resumeId, sessionId }, m.session));
      const liveSuper = mirrorable(member ? member.session : superIdx.session);
      const mirrorHash = authFor(req) ? deviceIdHash(req) : null;
      const mirrorTag: DeviceTag | null = mirrorHash ? { store: 'mac', idHash: mirrorHash } : null;
      if (!mirrorTag || !liveSuper?.mirror) { rejectUpgrade(socket, 403); return; }
      // Full of OTHER devices: refused before the handshake, so the client backs off instead of
      // opening and being closed in a loop.
      if (!liveSuper.mirrorRoom?.(mirrorTag)) { rejectUpgrade(socket, 503); return; }
      void (async () => {
        let WebSocketServer: typeof import('ws').WebSocketServer;
        try { ({ WebSocketServer } = await import('ws')); }
        catch { rejectUpgrade(socket, 501); return; }
        new WebSocketServer({ noServer: true }).handleUpgrade(req, socket, head, (ws) => {
          // FIRST: a protocol error on a socket nobody listens to would be an unhandled 'error'
          // and exit the server (a refused mirror below has no other listener).
          ws.on('error', () => { /* the close that follows is what counts */ });
          noteChatSocketOpen(socket, ws);
          tagDeviceSocket(ws, mirrorTag);
          tagSocketPage(ws, url.searchParams.get(PAGE_PARAM));
          // The child may have ended meanwhile: the client reconnects and is decided again.
          if (!liveSuper.mirror?.(ws, mirrorTag)) {
            try { ws.close(MIRROR_CLOSE_ENDED, 'super ended'); } catch { /* gone */ }
            const t = setTimeout(() => { try { ws.terminate(); } catch { /* gone */ } }, 1000);
            t.unref?.();
          }
        });
      })().catch((err) => { upgradeBroke(req, socket, head, err); });
      return;
    }
    // K4: a phone never holds, adopts or watches a run. What a child streams and replays is a run's
    // tool input and output, so the gate stands before every way to a child, not on each frame. A
    // phone reads a run through its steps and continues it through the reply route.
    if (phone) {
      const ctx = join(projectRoot, '_dream_context');
      if (phoneReadsAsRun(ctx, [resumeId, sessionId, ...[resumeId, sessionId].map((cid) => (cid ? resolveAgentSession(ctx, cid) : ''))])) { rejectUpgrade(socket, 403); return; }
    }
    // A Super Agent child while its project is handed over (hands-free sekmeler D6): a remote
    // screen WATCHES it, beside the Mac window that holds it, and never adopts, supersedes,
    // evicts or respawns it — whatever the mode, reattach value or id case. Not live: refused.
    if (phone) {
      const child = [resumeId, sessionId].find((id) => !!id && isHandedOverChild(id));
      if (child) { watchChild(req, socket, head, child, superCtx); return; }
    }
    const superRefused = superUpgradeRefusal({ mode, phone, contextRoot: superCtx, resumeId, sessionId, chatAgent: parseChatAgent(url.searchParams.get('chatAgent')) });
    // The phone's refusal stays a bare HTTP one (its client decides before the handshake); a
    // desktop pane is told why, so it never sits on "Reconnecting…" (superOpenRefusalText).
    if (superRefused) {
      if (phone) rejectUpgrade(socket, superRefused);
      else refuseChatOpen(req, socket, head, superRefused, superOpenRefusalText('second'));
      return;
    }
    const plainSuper = plainOpenOfSuperRefusal({ mode, phone, contextRoot: superCtx, resumeId, sessionId });
    if (plainSuper) { refuseChatOpen(req, socket, head, plainSuper, superOpenRefusalText('plain')); return; }
    // Which Claude ACCOUNT this session runs on. '' = none requested, which resolves to the
    // preferred account (and, with no preferred account, to account #0 — the real HOME, i.e.
    // exactly today's behaviour). An id that is not in the register is REFUSED below rather
    // than downgraded to HOME: running a prompt on an account the user did not pick is worse
    // than an error.
    const account = sanitizeAccountId(url.searchParams.get('account'));
    // THREE meanings of "assistant" meet in this handler — keep them apart:
    //   • `assistant` above — the HIDDEN VAULT `__assistant__` (the Assistant's own session);
    //   • mode `assistant` — the CHAT MODE that vault runs in (its briefing);
    //   • `origin=assistant` — a DELEGATION: an ordinary project chat the Assistant opened.
    // The origin is read only for project chats. It lowers recall cost and the effort default
    // and grants no capability, so a forged one from a loopback page buys nothing.
    const fromAssistant = !assistant && url.searchParams.get('origin') === 'assistant';
    // A whiteboard agent card's own conversation (lib/whiteboards/card-chat.ts). The client
    // names the card; the server decides the agent's envelope from the slugs. A malformed pair,
    // or one aimed at the Assistant's vault, is refused rather than opened as a plain chat.
    const cardAsked = url.searchParams.has('cardAgent') || url.searchParams.has('cardBoard');
    const card = cardAsked && !assistant
      ? parseCardRef(url.searchParams.get('cardAgent'), url.searchParams.get('cardBoard'))
      : null;
    if (cardAsked && !card) { rejectUpgrade(socket, 400); return; }
    // An agent spoken to in a Chat tab (the composer's agent picker). Same rule: a malformed
    // slug, one aimed at the Assistant's vault, or one beside a card is refused, never opened
    // as a plain chat that only looks like the agent.
    const agentAsked = url.searchParams.has('chatAgent');
    const chatAgent = agentAsked && !assistant && !card ? parseChatAgent(url.searchParams.get('chatAgent')) : null;
    if (agentAsked && !chatAgent) { rejectUpgrade(socket, 400); return; }
    // The agent's STAGE (AI Team page): an agent chat whose first accepted conversation becomes
    // the stage's home session, recorded once in the machine-local store (lib/local-store.ts).
    const stageAgent = chatAgent && url.searchParams.get('stage') === '1' ? chatAgent : null;
    // Which tool this pane runs on (Track T W1). Absent or `claude` = today's path. A bridge tool
    // runs ordinary project chats and a Super Agent's lean children (W4). The Super leader, a
    // member's own tab and a card chat open on it when its capabilities say so (plan
    // gemini-esitlik: each then runs under its surface policy); the Assistant stays on Claude.
    // A tool that lacks one is refused rather than opened half-wired.
    const toolAsked = url.searchParams.get('tool');
    // P4: a registered tool with its own chat child is accepted under its registry id; an id no
    // adapter answers to stays a 400.
    const paneTool = paneToolOf(toolAsked);
    if (!paneTool) { rejectUpgrade(socket, 400); return; }
    const toolParsed = paneTool.tool;
    const adapterTool = paneTool.adapterTool;
    if (adapterTool && bridgeOpenRefusal({ tool: adapterTool, assistant, card: !!card, chatAgent: !!chatAgent, mode })) {
      rejectUpgrade(socket, 400); return;
    }
    const bridgeTool = toolParsed && (BRIDGE_TOOLS as readonly string[]).includes(toolParsed) ? toolParsed as Exclude<ToolId, 'claude'> : null;
    const effort = sanitizeEffort(effortParam, { tool: bridgeTool ?? 'claude', model });
    if (bridgeTool && bridgeOpenRefusal({ tool: bridgeTool, assistant, card: !!card, chatAgent: !!chatAgent, mode })) {
      rejectUpgrade(socket, 400); return;
    }
    // The T3 Claude engine (plan r5 §5) is shut until Wave 4: the server does not keep T3's thread
    // id yet, so two tabs could write one transcript. A saved `claudeEngine: 't3'` does nothing.
    const t3Claude = T3_CLAUDE_ENGINE_OPEN
      && !bridgeTool && !adapterTool && !assistant && !card && !chatAgent && mode !== 'super' && url.searchParams.get('lean') !== '1'
      && readAgentUiSettings().claudeEngine === 't3';
    const toolOpt = adapterTool ? { adapterTool } : bridgeTool ? { tool: bridgeTool } : t3Claude ? { tool: 'claude' as const } : {};

    // T24 — the automation-bound resume gate (see the block comment on
    // `shouldRejectAutomationResume` above). Evaluated HERE, before `startChatSession` is
    // called at all (and therefore before `resolveAgentSession`, currently agent-chat.ts:250),
    // so a tab-session mapping can never launder an unbound automation session id into a
    // resumable one.
    if (shouldRejectAutomationResume(resumeRunsBypass(bypass, join(projectRoot, '_dream_context'), chatAgent), resumeId, join(projectRoot, '_dream_context'))) {
      rejectUpgrade(socket, 403);
      return;
    }
    // A task step's session never opens in a chat tab (AI Team v2 C1-14): only its task host
    // resumes it, under its step's envelope and in its worktree. Server-side, so the pane's
    // `bypass` flag changes nothing; the stage shows its transcript read-only instead.
    if (refusesTaskSession(join(projectRoot, '_dream_context'), [resumeId, sessionId])) {
      rejectUpgrade(socket, 403);
      return;
    }

    // Prompt hand-off (AC3 parity with the terminal — see agent-spawn-shared.ts): a
    // SUPPLIED-BUT-INVALID token rejects the upgrade rather than silently opening an
    // unseeded session (a bad token is exactly the failure the token exists to prevent).
    const redeemed = redeemPromptToken(url.searchParams.get('promptToken'), vault);
    if (redeemed === null) { rejectUpgrade(socket, 401); return; }
    const initialPrompt = redeemed || sanitizePrompt(url.searchParams.get('prompt'));
    const deferPrompt = url.searchParams.get('deferPrompt') === '1';
    // The client's own reconnect after a dropped socket (chatSession.ts): adopt the live child
    // for `resume` if one is detached or still bound to a dead socket, never spawn a twin.
    // The Assistant's notch never detaches (its socket is the relay's only channel).
    // `reattach=1` (REATTACH_EVICT) is an explicit tap: it takes the chat even from a live holder,
    // who is closed 4409. `reattach=passive` is every AUTOMATIC open (backoff reconnect, reload
    // restore): it never evicts a live holder (see passiveAdopt).
    const reattachValue = url.searchParams.get('reattach');
    const reattach = (reattachValue === REATTACH_EVICT || reattachValue === REATTACH_PASSIVE) && !!resumeId && !assistant;
    const passive = reattach && reattachValue === REATTACH_PASSIVE;

    // A phone open is in flight from here until it binds, is refused or its socket closes: a
    // hand-over or `super adopt` meanwhile skips this chat (phoneHolds).
    const releaseOpening = phone ? notePhoneOpening([resumeId, sessionId]) : () => { /* not a phone */ };
    socket.once('close', releaseOpening);
    void (async () => {
      let WebSocketServer: typeof import('ws').WebSocketServer;
      try { ({ WebSocketServer } = await import('ws')); }
      catch { releaseOpening(); rejectUpgrade(socket, 501); return; }

      // A live child for this conversation (see agent-chat-live.ts). A reattach adopts it; any
      // OTHER connection naming it is a respawn (account, mode, Resume) and the child must give
      // the conversation up, exactly as a closed socket made it do before detaching existed.
      const live = findLiveChat(resumeId);
      const ctx = join(projectRoot, '_dream_context');
      const open = chatOpenDecision({
        phone, live, projectRoot, reattach,
        foreignTranscript: phone && [resumeId, sessionId].some((cid) => !!cid && phoneTranscriptRefused(req, ctx, liveTranscriptPath(ctx, cid))),
      });
      if (open.refuse) { releaseOpening(); rejectUpgrade(socket, 403); return; }
      const adoptable = open.adopt;
      // PROVISIONAL: a second tab opening the same conversation is refused below while the
      // first one still holds it, and a refused open must not cost the first pane its detach.
      // So the mark is withdrawn unless this open is actually accepted.
      let pendingSupersede = open.supersede ? open.supersede.supersede() : null;
      const settleSupersede = (accepted: boolean): void => {
        pendingSupersede?.(accepted);
        pendingSupersede = null;
      };
      // An upgrade that dies before it is handled (bad headers, a peer gone mid-wait) was never
      // accepted either.
      socket.once('close', () => settleSupersede(false));

      // A respawn-in-place (account switch, Resume, mode switch) opens this socket in the
      // same tick it closed the old one — wait out that hand-off before deciding the resume
      // target, or the conversation reads as still-held and the spawn silently starts a new,
      // unpinned one. No-op unless a resume was asked for and is genuinely still held.
      if (!adoptable) await awaitResumeHandoff(join(projectRoot, '_dream_context'), resumeId);
      // A conversation this server does not hold may still be running in a child a previous
      // server left behind: the spawn below waits until it ended, so it is the only writer.
      // It is waited for, ended only when its turn is over (orphan-chats.ts): one look, and while it runs this open is
      // refused at once; the window's reconnect backoff (1-30 s) is the wait, so no open is held
      // past the client's 15 s connect timeout (review r2).
      if (!adoptable && (resumeId || sessionId) && !(await awaitTwinsGone(join(projectRoot, '_dream_context'), resumeId, sessionId, WINDOW_TWIN_WAIT_MS, { lookMs: WINDOW_LOOK_MS, newGoesAhead: true }))) {
        settleSupersede(false); releaseOpening(); rejectUpgrade(socket, 409); return;
      }

      const wss = new WebSocketServer({ noServer: true });
      // A Mac-mode phone socket: the device this socket proved (its id's hash) owns whatever it
      // opens or adopts.
      const deviceHash = phone && authFor(req) ? deviceIdHash(req) : null;
      const deviceTag: DeviceTag | null = deviceHash ? { store: 'mac', idHash: deviceHash } : null;
      // The child gate again, synchronously, at every bind point of a phone open: a hand-over
      // or `super adopt` that committed while this open waited makes the socket a watch-only
      // mirror or closes it 4403 — never a bind, never a supersede of the Mac holder.
      const childNow = (): string | null => (phone ? [resumeId, sessionId].find((id) => !!id && isHandedOverChild(id)) ?? null : null);
      const toWatch = (ws: import('ws').WebSocket, child: string | null): void => {
        settleSupersede(false);
        releaseOpening();
        // Taken back meanwhile: the client reconnects and is decided again, as today.
        // A socket closed here has no other listener: a protocol error on it must not be an
        // unhandled 'error' (it would exit the server), and a peer that never answers the close
        // is cut after a second.
        ws.on('error', () => { /* the close is what counts */ });
        const cut = () => { const t = setTimeout(() => { try { ws.terminate(); } catch { /* gone */ } }, 1000); t.unref?.(); };
        if (!child) { try { ws.close(MIRROR_CLOSE_ENDED, 'decide again'); } catch { /* gone */ } cut(); return; }
        const lc = findLiveChat(child) ?? findLiveChat(child.toLowerCase());
        if (deviceTag && lc?.watch && lc.watch(ws, deviceTag)) return;
        try { ws.close(MAC_CLOSE_HANDED_OVER, 'handed_over'); } catch { /* gone */ }
        cut();
      };
      // An ENDED Super child, or one a Super end is closing right now (holdChatEnding), is never
      // resumed by an automatic open (`reattach=passive`: a backoff reconnect, a reload restore,
      // the window's adopt sweep on a late `live-chats` answer). Field 2026-12-02: a forced end's
      // closed tab came back that way and the ended child ran on, holding its job. An explicit
      // open (the owner's Resume, `super resume`) is not passive and still reopens it.
      const ids = resumeId ? [...new Set([resumeId, resumeId.toLowerCase()])] : [];
      const endingNow = (): boolean => ids.some((id) => chatEndingHeld(id));
      const endedChild = (): boolean => ids.some((id) => superOfEnded(id) !== null);
      /** Refused with an error the window reads as an end: it closes the tab's socket for good
       *  (no reconnect loop), and nothing was spawned or bound. */
      const refuseRevive = (ws: import('ws').WebSocket): void => {
        settleSupersede(false);
        releaseOpening();
        appendOpenLog('chat_revive_refused', { session: resumeId.slice(0, 8), why: endingNow() ? 'ending' : 'ended' });
        ws.on('error', () => { /* the close is what counts */ });
        try { ws.send(JSON.stringify({ type: 'dc_meta', subtype: 'error', code: 'child_ended', message: 'Not reopened: this job was ended. Open it from Past chats to continue it.' })); } catch { /* gone */ }
        try { ws.close(); } catch { /* gone */ }
        const t = setTimeout(() => { try { ws.terminate(); } catch { /* gone */ } }, 1000);
        t.unref?.();
      };
      wss.handleUpgrade(req, socket, head, (ws) => {
        noteChatSocketOpen(socket, ws);
        // Always the MAIN server's port (a phone listener passes it in): where the agent's own CLI
        // calls back, never through the tunnel. Learned before EVERY spawn below, the reattach
        // fallbacks included: a Super the window reopens by taking it (`reattach=1`) right after a
        // server start spawns there, and with no base its window token was never minted.
        const address = server.address();
        const port = opts.windowControlPort ?? (address && typeof address === 'object' ? address.port : 0);
        if (port) setWindowControlBase(`http://127.0.0.1:${port}`);
        if (deviceTag) tagDeviceSocket(ws, deviceTag);
        tagSocketPage(ws, url.searchParams.get(PAGE_PARAM));
        socketLoopback.set(ws, !phone && isLoopback(req));
        // A Super end is closing this child right now: no automatic open binds or resumes it.
        if (passive && endingNow()) { refuseRevive(ws); return; }
        if (adoptable && passive) {
          void passiveAdopt(adoptable, ws, () => childNow() !== null).then((outcome) => {
            if (outcome === 'handed_over') { toWatch(ws, childNow()); return; }
            if (outcome === 'aborted') { settleSupersede(false); releaseOpening(); return; }
            if (outcome !== 'unadoptable') { releaseOpening(); return; }
            const child = childNow();
            if (child) { toWatch(ws, child); return; }
            // Nothing to adopt any more: an ended child is never resumed by an automatic open.
            if (endingNow() || endedChild()) { refuseRevive(ws); return; }
            startChatSession(ws, projectRoot, { bypass, sessionId: '', resumeId, model, modelSource, effort, mode, account, initialPrompt: '', deferPrompt: false, vault: vault ?? undefined, fromAssistant, reattachFallback: true, ...(card ? { card } : {}), ...(chatAgent ? { agent: chatAgent } : {}), ...(leanMcp ? { leanMcp } : {}), ...(firstReadChild ? { firstRead: true } : {}), ...(memberCrew ? { memberCrew, memberCrewCap } : {}), ...toolOpt });
            releaseOpening();
          }).catch((err) => { upgradeBroke(req, socket, head, err); });
          return;
        }
        const child = childNow();
        if (child) { toWatch(ws, child); return; }
        if (adoptable && adoptable.adopt(ws, 'takeover')) { releaseOpening(); return; }
        // A reattach that found nothing to adopt (the child exited while the client was away)
        // resumes the conversation in a new process — and never re-submits an opening prompt.
        if (reattach) {
          if (passive && endedChild()) { refuseRevive(ws); return; }
          startChatSession(ws, projectRoot, { bypass, sessionId: '', resumeId, model, modelSource, effort, mode, account, initialPrompt: '', deferPrompt: false, vault: vault ?? undefined, fromAssistant, reattachFallback: true, ...(card ? { card } : {}), ...(chatAgent ? { agent: chatAgent } : {}), ...(leanMcp ? { leanMcp } : {}), ...(firstReadChild ? { firstRead: true } : {}), ...(memberCrew ? { memberCrew, memberCrewCap } : {}), ...toolOpt });
          releaseOpening();
          return;
        }
        // The Assistant's CLI reaches `/api/assistant/*` with these two — injected into THIS
        // spawn only, never into any other vault's chat.
        const assistantEnv = assistant
          ? { DREAMCONTEXT_ASSISTANT_URL: `http://127.0.0.1:${port}`, DREAMCONTEXT_ASSISTANT_TOKEN: assistantToken() }
          : undefined;
        // A delegated child's id the server already started itself (no window answered in time):
        // a late window never opens a second copy (start-claim.ts). Its reconnect, a reattach
        // with `resume`, adopts the server's child instead (above).
        if (sessionId && !resumeId && !claimDelegatedChild(sessionId, 'window')) {
          appendOpenLog('delegate_window_refused', { child: sessionId.slice(0, 8), why: 'started_headless' });
          try { ws.close(DELEGATED_ELSEWHERE_CLOSE, 'started_without_window'); } catch { /* gone */ }
          settleSupersede(false);
          releaseOpening();
          return;
        }
        let accepted = false;
        const onAccepted = (): void => {
          accepted = true;
          const conversation = sessionId || resumeId;
          if (!chatAgent || !conversation) return;
          // Every accepted conversation with an agent joins its history index (an upsert: a
          // respawn of the same session adds nothing). The stage's also stays its home.
          try { recordAgentSession(projectRoot, chatAgent, conversation, stageAgent ? 'stage' : 'chat'); } catch { /* history misses this talk */ }
          if (!stageAgent) return;
          try { recordStageHomeSession(projectRoot, stageAgent, conversation); } catch { /* the stage opens a fresh one next time */ }
        };
        startChatSession(ws, projectRoot, { bypass, sessionId, resumeId, model, modelSource, effort, mode, account, initialPrompt, deferPrompt, vault: vault ?? undefined, assistantEnv, fromAssistant, onAccepted, ...(card ? { card } : {}), ...(chatAgent ? { agent: chatAgent } : {}), ...(leanMcp ? { leanMcp } : {}), ...(firstReadChild ? { firstRead: true } : {}), ...(memberCrew ? { memberCrew, memberCrewCap } : {}), ...toolOpt });
        appUpgrade?.hold?.();
        settleSupersede(accepted);
        releaseOpening();
      });
    })().catch((err) => { upgradeBroke(req, socket, head, err); });
  };
}

/** A socket opened only to say why: an upgrade refusal has no text the pane could show. */
function refuseAppSocket(req: IncomingMessage, socket: Duplex, head: Buffer, message: string): void {
  void (async () => {
    let WebSocketServer: typeof import('ws').WebSocketServer;
    try { ({ WebSocketServer } = await import('ws')); }
    catch { rejectUpgrade(socket, 501); return; }
    new WebSocketServer({ noServer: true }).handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => { /* the close that follows is what counts */ });
      noteChatSocketOpen(socket, ws);
      noteChatSocketCut(ws, 'app_refused');
      try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'app_refused', message })); } catch { /* gone */ }
      try { ws.close(); } catch { /* already closed */ }
    });
  })().catch((err) => { upgradeBroke(req, socket, head, err); });
}

/**
 * A remote screen's open of a Super child while its project is handed over: a WATCH-ONLY mirror
 * beside the Mac window that holds it (its transcript, live; nothing it sends reaches the
 * child), or 403 — a child not live here, or not of this project's record. Full of other
 * devices: 503 before the handshake, so the client backs off.
 */
function watchChild(req: IncomingMessage, socket: Duplex, head: Buffer, child: string, superCtx: string): void {
  const hash = authFor(req) ? deviceIdHash(req) : null;
  const tag: DeviceTag | null = hash ? { store: 'mac', idHash: hash } : null;
  const lc = findLiveChat(child) ?? findLiveChat(child.toLowerCase());
  // Whose child: this project's main agent's or one of its members', never another project's.
  const owner = lc ? handedOverChildRoot(lc.conversationId) : null;
  const ownRecord = !!owner && resolve(owner.root) === resolve(superCtx);
  if (!tag || !lc?.watch || !ownRecord) { rejectUpgrade(socket, 403); return; }
  if (!lc.watchRoom?.(tag)) { rejectUpgrade(socket, 503); return; }
  void (async () => {
    let WebSocketServer: typeof import('ws').WebSocketServer;
    try { ({ WebSocketServer } = await import('ws')); }
    catch { rejectUpgrade(socket, 501); return; }
    new WebSocketServer({ noServer: true }).handleUpgrade(req, socket, head, (ws) => {
      // FIRST: a protocol error on a socket nobody listens to would exit the server.
      ws.on('error', () => { /* the close that follows is what counts */ });
      noteChatSocketOpen(socket, ws);
      tagDeviceSocket(ws, tag);
      // The child ended meanwhile, or the take-back already ran: the client reconnects and is
      // decided again (a watch, a 403, or — after a take-back — an ordinary open).
      if (!lc.watch?.(ws, tag)) {
        try { ws.close(MIRROR_CLOSE_ENDED, 'decide again'); } catch { /* gone */ }
        const t = setTimeout(() => { try { ws.terminate(); } catch { /* gone */ } }, 1000);
        t.unref?.();
      }
    });
  })().catch((err) => { upgradeBroke(req, socket, head, err); });
}

/**
 * What a chat open does with the live child already holding its conversation (if any).
 * A reattach ADOPTS it; any other open naming it is a respawn and SUPERSEDES it (the child gives
 * the conversation up). Both only within the SAME project: a tab of another project naming the
 * id displaces nothing (it is then refused as held, downstream). A phone (AC16) is refused
 * outright when the conversation runs under another project, or its transcript belongs to a
 * project the owner did not choose; the running chat is left untouched.
 */
export function chatOpenDecision<L extends { projectRoot: string }>(o: {
  phone: boolean; live: L | null | undefined; projectRoot: string; reattach: boolean; foreignTranscript: boolean;
}): { refuse: true } | { refuse: false; adopt: L | null; supersede: L | null } {
  const same = !!o.live && o.live.projectRoot === o.projectRoot;
  if (o.phone && ((o.live && !same) || o.foreignTranscript)) return { refuse: true };
  return { refuse: false, adopt: o.reattach && same ? o.live! : null, supersede: !o.reattach && same ? o.live! : null };
}

/** The credential dir an account's turns run on, for the switch decision: the register's own
 *  `configDir` (account #0 = the real HOME). */
function accountDecisionDir(acc: { id: string; configDir: string | null }): string {
  return acc.configDir ?? homedir();
}

/** One account's reading for the switch decision. */
async function readAccountForDecision(dir: string): Promise<ProbeOutcome> {
  return probeAccountForDecision(dir);
}

// ─── Chat session (child_process ↔ WebSocket bridge) ──────────────────────────────────

interface ChatSpawnOpts {
  bypass: boolean;
  /** Started by the server on a socket nobody holds (headless-super.ts, headless-child.ts): no
   *  window stands behind it until one adopts it. */
  serverStarted?: boolean;
  sessionId: string;
  resumeId: string;
  model: string;
  /** Where `model` came from (plan eco-plus D3): `saved` and `default` are lowered by Eco Plus,
   *  `pick` and `resume` are kept. Absent = `pick` (today's behaviour). The Super is always
   *  `saved`. Carried unchanged into a respawn, so a successor re-resolves from its source. */
  modelSource?: ModelSource;
  effort: string;
  /** Which way of WORKING this session was opened in — selects the mode brief appended to
   *  the surface briefing. Always a sanitized value; `basic` adds nothing. */
  mode: ChatMode;
  /** Registered account id, or '' for "resolve the default". Shape-gated at the upgrade
   *  boundary and re-validated by `resolveConfigDir`, which owns the real decision. */
  account: string;
  initialPrompt: string;
  deferPrompt: boolean;
  /** Registered vault name — what the Assistant's chat registry lists this chat under.
   *  Optional so the lifecycle tests can drive a session without one. */
  vault?: string;
  /** `DREAMCONTEXT_ASSISTANT_URL` + `_TOKEN`, present ONLY for the `__assistant__` session. */
  assistantEnv?: Record<string, string>;
  /** The Assistant opened this project chat (`origin=assistant`). A respawn of the same
   *  conversation re-derives it from the chat registry, so no client ever re-sends it. */
  fromAssistant?: boolean;
  /** Internal: the notch surface an in-place respawn of the Assistant hands its successor. */
  inheritedSurfaceDispose?: () => void;
  /** Internal: this spawn answers a client's reattach that found no live child to adopt. The
   *  client is told (`reattached`, `adopted:false`) so it settles its turn state. */
  reattachFallback?: boolean;
  /** Called once the open is ACCEPTED (a child was spawned) — never for a refusal (an unknown
   *  account, a conversation still held elsewhere). The upgrade handler withdraws its
   *  provisional supersede when this does not fire. */
  onAccepted?: () => void;
  /** A whiteboard agent card's own conversation: the agent speaks under its approved identity,
   *  and a home-board agent under its board scope (lib/whiteboards/card-chat.ts). Kept out of
   *  the Assistant's chat registry and off the default-branch move; never the Assistant's. */
  card?: CardRef;
  /** An agent spoken to in an ordinary Chat tab (lib/whiteboards/card-chat.ts `prepareAgentChat`):
   *  its identity and envelope as on a card, while the tab stays a Chat tab in every other way. */
  agent?: string;
  /** A LEAN Super Agent child (orchestration plan r5 D14): `--strict-mcp-config` with only these
   *  of the user's MCP servers plus the app's own configs. Absent = every chat as before. */
  leanMcp?: string[];
  /** The project's first read (plan ilk-acilis C15a): `auto`, `--strict-mcp-config` with no
   *  project `.mcp.json`, no lean servers and no browser override; never switched to bypass. */
  firstRead?: boolean;
  /** A `delegate --job sleep` child (headless-child.ts passes the job's or the record's fact). The
   *  window's spawn reads the same fact from the pending claim or the super index. */
  sleep?: boolean;
  /** The Super's claude.ai connectors it already restarted for in this conversation (`followMcpDrift`):
   *  a successor that still lacks one never restarts for it again (end review r1: no restart loop). */
  mcpFollowed?: string[];
  /** A LEAN child of a member's Super (plan-r10 1): carries `DREAMCONTEXT_MEMBER_CREW=<slug>` and
   *  runs no wider than that member's own level. */
  memberCrew?: string;
  /** Every member that mark could stand for (its first spawn, ambiguous among members): the
   *  permission caps at the narrowest of them. Absent = the crew member alone. */
  memberCrewCap?: string[];
  /** A tool other than Claude (plan r5, Track T): the pane runs `dreamcontext t3-chat`, the T3
   *  bridge child, which speaks the same stream-json. Absent = today's Claude path, unchanged. */
  tool?: BridgeTool;
  /** P4: a registered tool whose adapter brings its own chat child (`startChat`), by registry id.
   *  Spawned the way the bridge pane spawns `t3-chat`; never set with `tool`. */
  adapterTool?: string;
  /** Why the server started this chat on its own: `wake` = a headless wake of a Super for mail
   *  (headless-super.ts). Its opts are otherwise a respawn's, so the Global team's G1 reads this. */
  cause?: 'wake';
}

/** `respawnTo`'s value when the only reason is an MCP grant (agent-chat `grantAskedMcp`). */
const MCP_GRANT_RESPAWN = 'mcp-grant';

/** Wave 4 opens this, with the thread id kept by the server. Until then the path is dead. */
const T3_CLAUDE_ENGINE_OPEN = false as boolean;

/** `claude` only through the Claude engine setting: `?tool=` never selects it. */
type BridgeTool = ToolId;

/** Interrupt watchdog: if no result/exit follows an interrupt request within this window,
 *  escalate to SIGINT then SIGKILL rather than leave the session hung. Empirically, a real
 *  `interrupt_receipt_v1` abort completed in ~4.1s API-duration (verified against claude
 *  2.1.218 in a scratch-dir experiment — see the implementer report), so 3s risked firing
 *  the escalation on a SUCCESSFUL native interrupt; 5s gives margin without leaving a truly
 *  wedged session hanging long. */
const INTERRUPT_WATCHDOG_MS = 5000;
/** After escalating to SIGINT, how long to wait before SIGKILL. */
const INTERRUPT_KILL_GRACE_MS = 1500;

/**
 * How often ONE pane may spend a usage probe on a reading it cannot trust — a cache that is
 * absent, or older than the ceiling Claude Code itself applies to its own.
 *
 * The probe is free in money and ~4s in wall clock, and it runs BEFORE the turn is sent, so
 * an ungated version would put those seconds in front of every message a pane sends while its
 * account stays unread. A minute is short enough that the first message after a quiet spell
 * still arms auto-switch, and long enough that a conversation never pays twice.
 */
const BLIND_PROBE_COOLDOWN_MS = 60_000;

/**
 * Below this much context, a conversation may change account WITHOUT being forced to — the
 * point where a move costs little, which in practice is a fresh session or the first turns
 * after a handoff or a compaction (this machine's sessions open at ~40-65k: system prompt,
 * tools and the SessionStart snapshot).
 *
 * The prompt cache belongs to the ORGANIZATION. A conversation moved to an account of another
 * organization re-reads its whole context uncached on the first request there, and that read
 * is billed to the very quota the move was meant to spare. Owner, 2026-10-16: a switch should
 * not be made with a full session, it should happen after a handoff or in a new session. So
 * two rules hang off this number:
 *   • coming HOME (a move nothing forces) happens only under it;
 *   • a FORCED move above it stays inside the conversation's organization when it can
 *     (`keepOrg` in `chooseAccount`), where the cache survives the move.
 */
export const CHEAP_MOVE_MAX_CONTEXT_TOKENS = 80_000;

/**
 * Why a pane is being moved. `come_home` is the one move nothing forces: the account above
 * this one in the owner's list can serve again and the conversation is small enough to move
 * cheaply. The client draws it as its own notice (chatProtocol's `account_switch`).
 */
type SwitchCause = 'limit_near' | 'needs_relogin' | 'limit_hit' | 'limit_known' | 'come_home';

/**
 * Panes whose account the SYSTEM chose, keyed by pinned conversation id → that account.
 *
 * A respawn always names its account on the URL, so the URL alone cannot tell "the owner
 * picked this" from "auto-switch moved us here" — and treating every move as a hand pick is
 * how a session never came home. A pane counts as auto-placed when it opened with no account
 * (the default chose) or reopened on exactly the account the system last moved it to;
 * anything else is a hand pick and stays put.
 *
 * Bounded (oldest dropped past {@link AUTO_PLACED_MAX}): an entry outlives its process on
 * purpose, because the respawn that reads it is a new process. Lost on a server restart,
 * which is harmless — restored tabs open with no account and are auto-placed again.
 */
const autoPlacedAccounts = new Map<string, string>();

/**
 * The account each pane was last FORCED off (by pinned conversation id), and until when it may
 * not come home to it.
 *
 * Coming home decides from DISK (`chatSpawnAccount`); a forced move decides from a live probe
 * whose number is never written down. The two disagree exactly at the threshold — disk 89%,
 * probe 90% — so without this a small chat was forced off, came home on the next message, was
 * forced off again, every message. Kept until the binding window resets (30 min when that is
 * unknown, e.g. a sign-out), or until that account serves a turn somewhere after the move, which
 * puts a fresh reading on disk that the two paths then share.
 */
const forcedOffAccounts = new Map<string, { accountId: string; at: number; until: number }>();
const FORCED_OFF_DEFAULT_MS = 30 * 60_000;
/**
 * How far under the switch threshold an account just forced off must read before a pane goes
 * back to it early (`meterShowsRoomSince`). Two points covers the disk/probe disagreement at the
 * threshold (the meter rounds to a tenth) without waiting for a reset that has plainly come.
 */
const COME_HOME_MARGIN_PERCENT = 2;

/**
 * The account the OWNER picked for each pane, by pinned conversation id.
 *
 * A hand-picked account stays put, and when a limit forces the pane off it, that account is
 * where the pane goes home to — not the top of the list, which the owner chose not to use here.
 * Set when a pane opens on an account the system did not place; cleared when a pane opens with
 * no account at all (a restored tab, where the pick is already gone).
 */
const handPickedAccounts = new Map<string, string>();

const AUTO_PLACED_MAX = 500;
/** Set one pane's entry, newest last, dropping the oldest past {@link AUTO_PLACED_MAX}. */
function notePane<V>(map: Map<string, V>, conversationId: string, value: V): void {
  if (!conversationId) return;
  map.delete(conversationId);
  map.set(conversationId, value);
  while (map.size > AUTO_PLACED_MAX) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}
function noteForcedOff(conversationId: string, entry: { accountId: string; at: number; until: number }): void {
  if (entry.accountId) notePane(forcedOffAccounts, conversationId, entry);
}
function noteAutoPlaced(conversationId: string, accountId: string): void {
  if (accountId) notePane(autoPlacedAccounts, conversationId, accountId);
}

/**
 * How long an announced account switch may stay unperformed, counted from the turn boundary
 * with a socket attached, before the held messages are sent on the current account instead.
 * The client restarts the instant it reads `turnInFlight: false`, so a minute only elapses when
 * something on the client side is broken — and then a visible limit error beats a message that
 * never runs. Overridable for the verify harness.
 */
const SWITCH_STALL_MS = Number(process.env.DREAMCONTEXT_SWITCH_STALL_MS) > 0
  ? Number(process.env.DREAMCONTEXT_SWITCH_STALL_MS)
  : 60_000;

/**
 * The turn a post-hoc switch resubmits when the refused turn is not one the owner's text can
 * replay: a turn the CLI started itself (a background task or sub-agent finishing), or an owner
 * turn that had already done work before the wall.
 *
 * Until 2026-10-08 such a refusal moved the pane and resubmitted NOTHING, so the restarted chat
 * sat idle under "You've hit your session limit" with a free account behind it. Observed that
 * day on six panes, goal-skill builds among them: the refusal landed on a builder's
 * task-notification turn or right after a tool result, and each pane waited until the owner
 * typed "devam et", one of them for 46 minutes. Replaying the owner's original text instead
 * would be worse: forty minutes into a run it restarts the whole request.
 */
/** What a pane moved off a SIGNED-OUT account is told after the restart (see onAuthFailed). */
export const AUTH_CONTINUE_TEXT =
  'The previous turn failed because this chat\'s Claude account was signed out, and the chat has moved to a signed-in account. '
  + 'Continue exactly where you stopped; do not redo finished work.';

/** A reopened Antigravity pane with no account asked for goes back to the account holding its
 *  thread, while that account can still run: the thread cannot follow it anywhere else. */
function threadHolder(tool: InstanceTool, contextRoot: string, id: string): string {
  if (!id) return '';
  const mapped = resolveAgentSession(contextRoot, id);
  const holder = mapped ? resolveAgentSessionAccount(contextRoot, id) || 'primary' : instanceThreadAccount(id, dirname(contextRoot)) ?? '';
  return holder && toolSwitchFor(tool).signedIn(holder) ? holder : '';
}

export const LIMIT_CONTINUE_TEXT =
  'The previous turn was cut off by a Claude usage limit, and this chat has moved to another account. '
  + 'Continue exactly where you stopped; do not redo finished work.';

/** How long a chat's `claude` child may outlive its WebSocket to finish an in-flight turn.
 *
 *  A `claude -p --input-format stream-json` process whose stdin stays open waits for the
 *  next frame FOREVER — so a route that only untracked the child on socket close stranded
 *  a live ~200-400MB process per closed tab (observed: dozens of days-old "2.1.220"
 *  processes in Activity Monitor, ~10GB RSS total). Stdin EOF is the graceful half of the
 *  fix: an idle child exits 0 on its own once its queue drains (empirically verified on
 *  2.1.220 with stdin at EOF), and a mid-turn child gets to finish — and transcript —
 *  its current turn first. This window is the backstop for a wedged or very long turn;
 *  generous on purpose, because the common (idle) case never reaches it. */
export const CLOSE_LINGER_MS = 5 * 60_000;
/** {@link CLOSE_LINGER_MS}, shortened ONLY by a scratch verify run (`DREAMCONTEXT_CHAT_CLOSE_LINGER_MS`)
 *  so a check can outwait it — the Assistant verify proves a collapsed notch keeps its session
 *  past the linger. Read per call; ignored unless it is a positive integer. */
function closeLingerMs(): number {
  const v = Number(process.env.DREAMCONTEXT_CHAT_CLOSE_LINGER_MS);
  return Number.isInteger(v) && v > 0 ? v : CLOSE_LINGER_MS;
}
/** After the linger window's SIGTERM, how long to wait before SIGKILL. */
export const CLOSE_KILL_GRACE_MS = 5000;

/** Exported for tests (agent-chat-close-reap.test.ts drives it with a mocked spawn + a
 *  fake ws to pin the socket-gone → drain → kill lifecycle); production callers reach it
 *  only through `attachAgentChat`'s upgrade handler. */
/** A continue text written for a refused turn keeps the Telegram ref the refused text carried,
 *  when the hub's store still honours it (plan E1); anything else is the bare continue text. */
export function continueWithTelegramRef(lastSent: string | null, base: string, honoured: (ref: string) => boolean): string {
  const { ref } = lastSent ? parseTelegramPrefix(lastSent) : { ref: null };
  return ref && honoured(ref) ? withTelegramRef(ref, base) : base;
}

export function startChatSession(
  initialWs: import('ws').WebSocket,
  projectRoot: string,
  requested: ChatSpawnOpts,
): void {
  const opening: ChatOpening = { undo: () => [] };
  try {
    openChatSession(initialWs, projectRoot, requested, opening);
  } catch (err) {
    // One chat that cannot open costs that chat only (field 2026-12-25: the throw ended the server).
    const left = opening.undo(err);
    logOpenFailed(requested.resumeId || requested.sessionId, err, left);
    sayOpenFailed(initialWs, err);
  }
}

/** How a failed opening is taken back: ends and releases whatever it had reached, and returns what
 *  could not be released. Set by `openChatSession` as its first act. */
interface ChatOpening { undo: (err: unknown) => string[] }

function openChatSession(
  initialWs: import('ws').WebSocket,
  projectRoot: string,
  requested: ChatSpawnOpts,
  opening: ChatOpening,
): void {
  opening.undo = undoOpen;
  // Declared first: a successor's inherited surface is released even when its opening fails early.
  let disposeSurface = requested.inheritedSurfaceDispose ?? (() => { /* not a surface */ });
  // ── An app's conversation runs in the app's envelope, whichever pane named it ───────
  // Membership is the record file. Decided before anything else reads the options, so a record id
  // reaches no Super, no agent, no lean list, no bridge tool, no mode brief, no prompt, no bypass.
  const refuseApp = (message: string): void => {
    try { initialWs.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'app_refused', message })); } catch { /* gone */ }
    try { initialWs.close(); } catch { /* already closed */ }
  };
  // ── The Global team's home (plan ekip-penceresi-v2 C5 G1): ONE predicate, at the one spawn
  // function every door calls (the upgrade, a headless wake, a crew child, every respawn). Only an
  // approved, enabled global member's own chat runs there, and only while the home is ready (G4).
  if (isGlobalHomeRoot(projectRoot)) {
    const admit = globalHomeIsReady() ? globalHomeAdmits(requested) : { ok: false as const, reason: 'the Global team is not ready; open it again from the side menu' };
    if (!admit.ok) {
      try { initialWs.send(JSON.stringify({ type: 'dc_meta', subtype: 'error', code: 'global_team_refused', message: `Not opened: ${admit.reason}.` })); } catch { /* gone */ }
      try { initialWs.close(); } catch { /* already closed */ }
      return;
    }
  }
  const appHit = lookupAppChatOf([requested.resumeId, requested.sessionId, requested.resumeId ? resolveAgentSession(join(projectRoot, '_dream_context'), requested.resumeId) : '']);
  if (appHit.kind === 'damaged') { refuseApp('This app conversation cannot be read, so it stays closed.'); return; }
  let app: AppChatEnvelope | null = null;
  /** The record the live conversation answers to, the tip of its chain; moves on a rotation. */
  const appTip = appHit.kind === 'record' ? lookupAppChat(newestAppChat(appHit.record.id)) : null;
  let appRecord: AppChatRecord | null = appHit.kind === 'record' ? (appTip?.kind === 'record' ? appTip.record : appHit.record) : null;
  /** Its seat, by the pin: a respawn after a rotation is the same chat. */
  const appSeat = appRecord ? appChatRoot(appRecord.id) : '';
  if (appRecord) {
    if (!appChatHasRoom(appRecord.hash, appSeat)) {
      refuseApp(`This app already has ${APP_CHAT_MAX_LIVE} chats running. Close one to start another.`);
      return;
    }
    const prep = prepareAppChat(appRecord, { projectRoot });
    if (!prep.ok) { refuseApp(`This app's chat cannot open: ${prep.reason}.`); return; }
    app = prep.app;
  }
  const opts = app ? appChatOpts(requested) : requested;
  // The socket this child is bound to RIGHT NOW. Reassigned only by `adoptSocket` (a client's
  // reattach after a dropped socket); every send below reads it at call time, so output flows
  // to whichever socket currently owns the child.
  let ws = initialWs;
  /** A window socket held this chat at some point (a server start has none until one adopts it). */
  let windowSeen = requested.serverStarted !== true;
  /** The device whose socket drives this child — per SOCKET: set by whichever phone socket
   *  binds it, cleared when a desktop socket adopts it, kept across a detach. */
  let ownerDevice: DeviceTag | null = socketDevice.get(initialWs) ?? null;
  /** The phone that held this chat while the RUNNING turn ran (it started it, or took it mid-turn):
   *  kept when another screen takes the chat over, cleared when the turn ends, so signing that
   *  phone out still cuts the turn it drove (a disconnect or a Mac takeover cannot launder it). */
  let turnDevice: DeviceTag | null = null;
  const { bypass, sessionId, resumeId, model, modelSource, effort, mode, account, initialPrompt, deferPrompt } = opts;

  const contextRoot = join(projectRoot, '_dream_context');
  // Plan hafiza-v2-ayar: every brief this session carries is the project's memory version's (V1: 8a99127b4's).
  const briefMemory = memoryVersion(contextRoot).version;
  const superBriefRev = briefMemory === 1 ? SUPER_BRIEF_REV_V1 : SUPER_BRIEF_REV;
  const superBriefText = briefMemory === 1 ? SUPER_BRIEF_TEXT_V1 : SUPER_BRIEF_TEXT;
  // The vault's REGISTERED name, never the folder's (`chatVaultName`, field 2026-11-28).
  const vaultName = chatVaultName(opts.vault, contextRoot);
  const isAssistant = mode === 'assistant';
  /** The project's Super Agent (task chat-gets-a-super-agent-mode…): its inbox, the owner-frame
   *  hold (D8) and its own verbs' pre-approval under `auto` (D15). */
  const isSuper = mode === 'super';
  /** The pane runs on a T3 bridge tool (Codex) instead of `claude`. Every branch below that reads
   *  it leaves the Claude path exactly as it was when it is null. */
  const bridgeTool = opts.tool ?? null;
  /** P4: a registered tool whose adapter brings its own chat child, or null (read again at every
   *  respawn: an adapter gone since the upgrade refuses below, never falls back to Claude). */
  const chatAdapter = opts.adapterTool ? chatAdapterOf(opts.adapterTool) : null;
  /** The session's kind (plan baslangic-baglami D1), decided once here from server-held facts, so a
   *  successor spawn (`...opts`) decides the same. The sleep fact: the headless start's option, the
   *  pending delegate claim (a window's fresh spawn, a reattach before the record lands), or the
   *  super index (a resume). An absent fact counts as not sleep. */
  const sleepChild = opts.sleep === true
    || [opts.sessionId, opts.resumeId].some((id) => !!id && (isSleepChild(id) || delegatedChildIsSleep(id)));
  const spawnProfile = spawnProfileFor({
    isSuper, agent: !!opts.agent, leanMcp: !!opts.leanMcp, app: !!app,
    firstRead: opts.firstRead === true, sleep: sleepChild, bridge: !!bridgeTool, adapter: !!chatAdapter,
  });
  try { pruneToolHandoffSeeds(join(projectRoot, '_dream_context')); } catch { /* the next chat tries again */ }
  const assistantConfig = isAssistant ? (readAssistantConfig() ?? DEFAULT_ASSISTANT_CONFIG) : null;

  // Which Claude account this process is about to inherit. Captured BEFORE the spawn (it is
  // a synchronous counter read — no probe, no cost) so the window between "read the epoch"
  // and "the child has its credentials" is as small as it can be. See claude-auth-watch.ts:
  // a switch that lands after this point advances the epoch past it, which is precisely the
  // signal that this process is now running on stale credentials.
  const spawnAuthEpoch = claudeAuthWatcher.epoch();

  // ── Which ACCOUNT this session runs on ──────────────────────────────────────────────
  // Resolved through the single gate, which validates the id's shape, refuses an id that is
  // not registered, and asserts the resulting path is either the real HOME or a sandbox under
  // `~/.dreamcontext/claude-accounts/`. `ensureSandbox` then returns IMMEDIATELY for account
  // #0 (the default, and the only path a single-account machine ever takes) and otherwise
  // repairs the sandbox — every spawn, not only the first, so a symlink broken since the last
  // one does not silently hand this process its own private `projects/`.
  // No account asked for → the default, but not BLINDLY the preferred one: an account the
  // cache already shows as full (or a recorded refusal) is skipped here, so the chat opens on
  // one with room instead of restarting on the first message (`chatSpawnAccount`). An account
  // somebody picked is never second-guessed at spawn.
  // A Codex pane's `account` names a CODEX account (Track T W2): it never reaches the Claude
  // gate, which would refuse an id it does not know. Claude panes read `account` exactly as before.
  const claudeAccountArg = isAccountTool(opts.tool) ? '' : account;
  /** The Codex account a Codex pane runs on: the one asked for when it is registered, else the
   *  one a new Codex chat opens on (codex-switch.ts). '' on every other pane. */
  const toolAccountId = isAccountTool(opts.tool) ? toolSwitchFor(opts.tool).paneAccount(isInstanceTool(opts.tool) ? account || threadHolder(opts.tool, contextRoot, resumeId) : account) : '';
  const spawnAccount = claudeAccountArg || (chatSpawnAccount().id ?? '');
  let accountConfigDir: string;
  try {
    accountConfigDir = resolveConfigDir(spawnAccount || null);
    ensureSandbox(accountConfigDir);
  } catch (err) {
    // A named refusal, not a silent fallback to some other account.
    try {
      ws.send(JSON.stringify({ type: 'dc_meta', subtype: 'error', message: (err as Error).message }));
    } catch { /* the socket is already gone */ }
    try { ws.close(); } catch { /* already closed */ }
    return;
  }
  const accountEnv = accountEnvFor(accountConfigDir);
  const isRealHomeAccount = isRealHomeConfigDir(accountConfigDir);
  // The Assistant's hands (mouse, keyboard, screen — computer-mcp.ts): its spawn ONLY, macOS
  // only. Each call is an MCP tool call, so under `ask` the owner approves it in the notch.
  const computerMcpPath = isAssistant && process.platform === 'darwin' ? ensureComputerMcpConfig() : null;
  // Recorded beside `spawnAuthEpoch` so the live panel can be labelled with the account it is
  // really billing, and so the chooser knows which account NOT to move away from on a tie.
  const activeAccountId = spawnAccount
    || listClaudeAccounts().find((a) => accountDecisionDir(a) === accountConfigDir)?.id
    || '';

  // Resume-target selection — mirrors agent-terminal.ts's startPtySession exactly:
  //  • resume requested → resolve the pinned id through the tab-session map FIRST (the
  //    live conversation may have rotated since the id was pinned), falling back to the
  //    pinned id itself; skip any conversation ANOTHER live chat process already holds.
  //  • resume requested but no resumable transcript → fresh-pin via --session-id so the
  //    session stays resumable going forward instead of erroring.
  const mappedId = resumeId ? resolveAgentSession(contextRoot, resumeId) : '';
  /** The pin rotated and a live process runs its conversation now: nothing here may take it. */
  const mappedHeld = !!mappedId && liveConversations.has(mappedId);
  // A bridge pane resumes its tool's own thread, found through the same tab map (the bridge
  // records it) and only when that thread belongs to THIS project (`bridgeResumeTarget`).
  const mappedAccount = isInstanceTool(bridgeTool) ? (mappedId ? resolveAgentSessionAccount(contextRoot, resumeId) || 'primary' : instanceThreadAccount(resumeId, projectRoot) ?? '') : '';
  const resumeTarget = resumesOwnThread(bridgeTool)
    ? bridgeResumeTarget({ tool: bridgeTool, mapped: mappedId, resumeId, projectRoot, held: liveConversations, accountId: toolAccountId, mappedAccount })
    // A T3 Claude pane's thread id is not its pin, so a held pin is a running child too.
    // A pin that rotated (`/clear`) and whose conversation a live process runs is HELD: its own
    // id is the transcript before the rotation, and resuming it started a second process beside
    // the live one (field 2026-11-14: a second Super on the pre-handoff conversation).
    : mappedHeld ? ''
    // A pane back from another tool (its map names that tool's thread) resumes the Claude
    // conversation it left (`notePaneLeftClaude`), never an older one under its pin.
    : [mappedId, mappedId && resumeId && !claudeConversationExists(mappedId) ? resolvePaneClaude(contextRoot, resumeId) : '', resumeId].find(
      (c) => c && !liveConversations.has(c) && !(bridgeTool && liveConversations.has(resumeId || sessionId)) && claudeConversationExists(c),
    ) ?? '';
  const pinId = resumeId || sessionId;
  // Who chose this pane's account — see `autoPlacedAccounts`. Only an auto-placed pane comes home.
  const accountAutoPlaced = !claudeAccountArg || autoPlacedAccounts.get(pinId) === claudeAccountArg;
  if (accountAutoPlaced) noteAutoPlaced(pinId, activeAccountId);
  else autoPlacedAccounts.delete(pinId);
  if (!claudeAccountArg) handPickedAccounts.delete(pinId);
  else if (!accountAutoPlaced && activeAccountId) notePane(handPickedAccounts, pinId, activeAccountId);
  // A bridge pane always holds its pane id (its tool's thread is found through the tab map, so
  // there is no Claude transcript to pin): `--session-id` is a Claude flag the bridge never reads.
  // When the pane's map names a thread this open cannot take (not this project's, or no longer
  // resolvable), it REFUSES below like a Claude resume, rather than starting a fresh
  // thread whose record would overwrite the map and lose the conversation for good.
  // A History row is pinned to its own thread, which the map collapses to '': the account says it.
  const bridgeMapped = sandboxedBridgeTool(bridgeTool)
    // A Claude conversation in the map is the pane's life before it moved to this tool (a Super
    // whose model was switched to Codex keeps its own id): not a thread to protect, so it opens
    // fresh on its pane instead of refusing as "still open in another pane".
    ? !!mappedId && mappedId !== resumeId && isCodexThreadId(mappedId) && !claudeConversationExists(mappedId)
    : isInstanceTool(bridgeTool) && !!mappedAccount && mappedAccount === toolAccountId;
  // That Claude conversation is kept beside the map before the tool's thread takes the entry, so
  // a move back to Claude resumes it (review r1: a Super that had rotated reopened an older one).
  if (sandboxedBridgeTool(bridgeTool) && mappedId && mappedId !== resumeId && claudeConversationExists(mappedId)) {
    notePaneLeftClaude(contextRoot, resumeId || sessionId, mappedId);
  }
  // The tool a Super pane starts on is the one its wake and its record name from now on
  // (start-tool.ts): the picker and the tool answering never disagree.
  if (isSuper) notePaneTool(contextRoot, resumeId || sessionId, opts.adapterTool || (bridgeTool && !claudeEngineTool(bridgeTool) ? bridgeTool : ''));
  // A pane moved to an account that cannot hold its thread: fresh, with the old thread's end.
  const carryThread = isInstanceTool(bridgeTool) && mappedAccount && mappedAccount !== toolAccountId ? mappedId || resumeId : '';
  // A bridge pane holds by pane. T3's Claude engine allocates its own thread id, so a pane that
  // already has a transcript under its id must not open fresh either: that open refuses below.
  const paneHeld = !!bridgeTool;
  const freshPin = paneHeld
    ? (resumeTarget || bridgeMapped || (claudeEngineTool(bridgeTool) && (liveConversations.has(pinId) || claudeConversationExists(pinId))) ? '' : pinId)
    : !resumeTarget && !mappedHeld && pinId && !liveConversations.has(pinId) && !claudeConversationExists(pinId)
      ? pinId : '';
  const idArg = resumeTarget ? ['--resume', resumeTarget] : freshPin ? ['--session-id', freshPin] : [];
  /** This pane keeps a stable id across respawns (Claude: a pinned or resumed conversation; a bridge
   *  pane: always, since the bridge records its thread under the pane id). */
  const pinned = bridgeTool ? !!pinId : idArg.length > 0;

  /**
   * A RESUME THAT CANNOT TAKE ITS CONVERSATION REFUSES — it never quietly forks.
   *
   * The three lines above can all come up empty at once, and until this guard they did so
   * SILENTLY: `resumeTarget` blocked because the conversation is still held, `freshPin`
   * blocked because a transcript for it exists, so `idArg` came out `[]` and the spawn
   * started a brand-new, UNPINNED conversation. The tab kept its pinned id, the live
   * conversation was somewhere else entirely, and `chat-history` — which resolves through the
   * tab-session map the new process's SessionStart hook had just rewritten — replayed the new
   * empty file. That is the owner's report exactly: "session kaybı yaşanıyor, tüm geçmiş text
   * yok oluyor." Not hidden for one launch; the pin was orphaned for good, and the new
   * conversation was not even resumable.
   *
   * `awaitResumeHandoff` makes this rare (and `RESUME_HANDOFF_MIN_POLLS` makes its budget
   * honest under a blocked event loop), but rare is the wrong target for a failure whose cost
   * is a lost conversation. Refusing turns an invisible, permanent loss into a visible,
   * recoverable one: the pane raises its "Session ended" banner carrying this message, and its
   * Resume button succeeds the moment the other holder lets go.
   *
   * SCOPED TO `resumeId`. A brand-new session (`sessionId` only) whose id is somehow held is
   * not covered here — it has no transcript to lose, and `freshPin` already declines to pin it.
   */
  if (resumeId && !resumeTarget && !freshPin) {
    try {
      ws.send(JSON.stringify({
        type: 'dc_meta',
        subtype: 'error',
        message: 'This conversation is still open in another pane or is still shutting down. '
          + 'Nothing was lost — press Resume in a moment to reopen it.',
      }));
    } catch { /* the socket is already gone */ }
    try { ws.close(); } catch { /* already closed */ }
    return;
  }

  // ── A whiteboard agent card's envelope (lib/whiteboards/card-chat.ts) ────────────────
  // Decided HERE, from disk, at every spawn (Resume and account switch included): the agent's
  // approval is checked, its board resolved, and a home-board agent gets the run's own scope.
  // A refusal ends the open with a named reason; nothing is spawned.
  // The engine the member speaks through, for what its WATCH block may name (plan uye-insight-izleme D8).
  const watchTool = bridgeTool ?? opts.adapterTool ?? null;
  const watchEngine = !watchTool || claudeEngineTool(watchTool) ? 'claude' : watchTool;
  let card: Extract<ReturnType<typeof prepareCardChat>, { ok: true }> | null = null;
  if (opts.card) {
    const prep = prepareCardChat(contextRoot, opts.card, undefined, { engine: watchEngine, paneMode: permissionModeFor(bypass) });
    // The rules ride the login-shell script in double quotes, so a `$` or backtick in a real
    // path would be expanded there; forbiddenPathReason already refuses `"`, `\` and `!`.
    const unsafe = prep.ok && prep.permissionArgs?.some((a) => /[$`]/.test(a));
    if (!prep.ok || unsafe) {
      if (prep.ok) prep.dispose();
      const reason = prep.ok ? 'its folders contain a character the shell would expand' : prep.reason;
      // `_meta`, not `dc_meta`: the card shows the parser's `lastError`, so the owner reads why.
      try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'card_refused', message: `This agent cannot talk here: ${reason}.` })); } catch { /* gone */ }
      try { ws.close(); } catch { /* already closed */ }
      return;
    }
    card = prep;
  }
  // ── An agent in a Chat tab: the same envelope, decided the same way at every spawn ──────
  let agentChat: Extract<ReturnType<typeof prepareAgentChat>, { ok: true }> | null = null;
  if (opts.agent && !opts.card) {
    const prep = prepareAgentChat(contextRoot, opts.agent, undefined, { excludeSession: sessionId || resumeId || null, engine: watchEngine });
    const unsafe = prep.ok && prep.permissionArgs?.some((a) => /[$`]/.test(a));
    if (!prep.ok || unsafe) {
      if (prep.ok) prep.dispose();
      const reason = prep.ok ? 'its folders contain a character the shell would expand' : prep.reason;
      try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'agent_refused', message: `This agent cannot talk here: ${reason}.` })); } catch { /* gone */ }
      try { ws.close(); } catch { /* already closed */ }
      return;
    }
    agentChat = prep;
  }
  /** Whose identity and permission envelope this child runs under: a card's or a Chat tab
   *  agent's. Only `card` decides what a card skips (registry, tab env, branch move). */
  const envelope = card ?? agentChat;
  /** The member whose conversation this is (uye-gecmis-is C4): never a card's, an app's or no agent. */
  const workMember = agentChat && opts.agent && !opts.card && !app ? opts.agent : null;
  /** The stored id the member's transcript cursor keeps (D2): the bridge tool's, else the default tool's. */
  const workTool: string = bridgeTool ?? chatAdapter?.id ?? defaultToolId();
  const scopedCard = !!envelope?.permissionArgs;
  // Whose owner block this chat carries (plan uye-karnesi D9): a member speaking as itself, in
  // its stage chat, a card, or as its own Super. What the session holds: its briefing's header at
  // a fresh spawn, its transcript on a resume (below); `inPrompt` is what a compaction keeps.
  // The project's own Super (plan super-yildiz D6) carries the lessons his ratings of IT became,
  // as its own card `super`, through the same machinery. So does every session that does the
  // Super's work (plan puan-hafiza D3, C2): its children and an ordinary chat; never the
  // Assistant, a member, an app, a card or a sleep child.
  const ownerSubject = ownerSubjectFor({
    card: card && opts.card ? opts.card.agent : null, member: agentChat && opts.agent ? opts.agent : null,
    agent: !!opts.agent, app: !!app, cardChat: !!card || !!opts.card, sleep: sleepChild, assistant: isAssistant,
  });
  const ownerRef: OwnerRef | null = ownerSubject ? { projectRoot, member: ownerSubject } : null;
  const ownerHold: { inPrompt: OwnerHeld; held: OwnerHeld } = { inPrompt: 'none', held: 'none' };
  /** The owner block's fingerprint this spawn's briefing file really carried ('none' without). */
  let spawnOwnerFp: OwnerHeld = 'none';
  // What the member watches (plan uye-insight-izleme D6): the same machinery, its own header and tag.
  const watchHold: { inPrompt: WatchHeld; held: WatchHeld } = { inPrompt: 'none', held: 'none' };
  let spawnWatchFp: WatchHeld = 'none';
  // The project's Playwright MCP, re-declared headless with a loopback CDP port so its browser
  // never takes the screen and the pane can show it live (browser-override.ts). Not for a
  // scoped card (no MCP at all).
  // A lean child's own MCP subset (D14): written per spawn, removed when it exits. A name the
  // user no longer has (the config changed since the upgrade) is dropped: narrower, never wider.
  // Only the project's first read is narrowed now (owner 2026-11-26, `childMcpNarrowed`): every other
  // Super child starts with the project's whole MCP set, as an ordinary chat does. `opts.leanMcp`
  // still marks a Super child for everything else (its briefing, crew, envelope, record).
  const narrowMcp = childMcpNarrowed(opts);
  let leanMcpPath: string | null = null;
  // Every lean path rides the double-quoted login-shell script: only a shell-safe one may
  // (security review r1). The project's `.mcp.json` under an odd project folder name is left
  // out (narrower, never a shell expansion); an unsafe subset path refuses the spawn.
  /** A Super child that cannot start registers nothing, so its record hears it here or never. */
  const noteLeanChildFailed = (why: string): void => {
    if (opts.leanMcp && pinId) void noteChildStartFailed(contextRoot, pinId, why).catch((err) => { console.warn(`[super] child ${pinId}: its start failure was not recorded: ${(err as Error).message}`); });
  };
  // The project's first read runs ISOLATED, on every spawn of it (new, resume, reconnect, the
  // server's own start, a successor), clicked or automatic (Next work N1, N7, K1): nothing of the
  // folder loads (`--setting-sources ''`, strict MCP with no file), the initializer comes from the
  // app's plugin, and `dontAsk` with the first-read allowlist decides every tool. Claude only.
  // It cannot run isolated (no plugin, a link inside the brain, another tool): it does not run.
  const firstReadPlugin = opts.firstRead ? firstReadPluginDir() : null;
  const firstReadEnv = firstReadPlugin ? firstReadEnvelope(firstReadPlugin) : null;
  if (opts.firstRead) {
    const why = !firstReadPlugin ? 'the app\'s first-read plugin is missing'
      : bridgeTool || opts.adapterTool ? 'a first read runs on Claude only'
        : brainHasLink(projectRoot) ? 'the project\'s brain holds a link'
          : '';
    if (why) {
      const say = `The first read cannot run isolated: ${why}.`;
      noteLeanChildFailed(say);
      try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'not_isolated', message: say })); } catch { /* gone */ }
      try { ws.close(); } catch { /* already closed */ }
      return;
    }
  }
  const leanProjectMcp = narrowMcp && !opts.firstRead ? projectMcpJson(projectRoot) : null;
  const leanProjectMcpSafe = leanProjectMcp && tmpPathOk(leanProjectMcp) ? leanProjectMcp : null;
  /** The claude.ai connectors a lean Claude child was given (`--mcp notion`), each with the URL its
   *  allowlist entry needs (lean-mcp.ts `connectorRulesFor`). Never for a Codex or Antigravity child:
   *  connectors are Claude's, and `delegate` refuses them there. */
  let leanConnectorRules: Array<{ alias: string; name: string; url: string }> = [];
  /** The servers a lean child may still ask for, for its briefing (`childMcpOfferLine`). */
  let leanMcpOffer = '';
  if (narrowMcp && !scopedCard) {
    try {
      const childMcp = knownChildMcp(projectRoot);
      // A first read is offered no server: it starts with none and is never granted one.
      if (!app && !opts.firstRead) {
        try {
          leanMcpOffer = childMcpOfferLine({
            have: narrowMcp, local: childMcp.local, connectors: childMcp.connectors, bridge: !!bridgeTool,
            accountId: activeAccountId || (listClaudeAccounts().length ? '' : 'default'), read: childMcp.read,
          });
        } catch { leanMcpOffer = ''; }
      }
      const known = childMcp.local;
      leanMcpPath = writeLeanMcpConfig(narrowMcp.filter((n) => known.has(n)), known);
      if (!bridgeTool && !app) leanConnectorRules = connectorRulesFor(narrowMcp.filter((n) => !known.has(n)), childMcp.connectors, activeAccountId || (listClaudeAccounts().length ? '' : 'default'), childMcp.read);
      if (leanMcpPath && !tmpPathOk(leanMcpPath)) {
        removeLeanMcpConfig(leanMcpPath);
        leanMcpPath = null;
        throw new Error('its MCP config path is not shell-safe');
      }
    } catch (err) {
      const why = `This child cannot start: ${(err as Error).message}.`;
      noteLeanChildFailed(why);
      try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'mcp_refused', message: why })); } catch { /* gone */ }
      try { ws.close(); } catch { /* already closed */ }
      return;
    }
  }
  // Whose browser this session drives (plan uye-kendi-tarayicisi D2, G6), decided HERE from what
  // the server already bound it to, never from a request field: a member's chat or Super (the
  // validated `agentChat` member), a child whose crew mark names exactly one member, else the
  // project. A scoped card, a card, a first read, the Assistant, a bridge chat and every app chat
  // (own or member-bound) get no identity and keep exactly what they had before.
  const browserIdentity: BrowserIdentity | null = scopedCard || card || app || opts.firstRead || isAssistant || bridgeTool ? null
    : agentChat && opts.agent ? identityOfMember(opts.agent, projectRoot)
      : opts.memberCrew && opts.memberCrew !== AMBIGUOUS_CREW ? identityOfMember(opts.memberCrew, projectRoot)
        : { kind: 'project' };
  /** What this spawn carries (D4) and is told (D9); the reconcile compares against it (C4). */
  let browserSpawned: (ReturnType<typeof browserPlan> & { panel?: boolean }) | null = null;
  if (browserIdentity) { try { browserSpawned = browserPlan(browserIdentity, projectRoot); } catch { browserSpawned = null; } }
  // The main Super always drives the panel browser (super-sag-panel C8; owner 2026-11-28):
  // its Playwright attaches through this spawn's own token on the lazy door, retired on dispose.
  const mainSuperPanel = isSuper && !agentChat && !scopedCard && !card && !app && !opts.firstRead && !bridgeTool && !!browserIdentity;
  const panelDoor = mainSuperPanel && panelAttachWanted(projectRoot) ? mintPanelToken(projectRoot) : null;
  const panelAttach = panelDoor ? preparePanelAttach(projectRoot, panelDoor.endpoint) : null;
  if (panelDoor && !panelAttach) panelDoor.retire();
  if (browserSpawned) browserSpawned = { ...browserSpawned, panel: !!panelAttach };
  const browserOverride = panelAttach ?? (scopedCard || app?.own || opts.firstRead ? null : prepareBrowserOverride(projectRoot, undefined, undefined, { identity: browserIdentity }));
  /**
   * The variant this spawn really carries: no override written is no browser of ours (only `off`
   * says so), and a G1 refusal or the owner's own profile is no `has` (the project's server on
   * today's folder profile is `temp`).
   */
  const browserVariant: BrowserVariant = panelAttach ? 'panel' : !browserSpawned ? 'none'
    : browserSpawned.variant === 'off' ? 'off'
      : !browserOverride ? 'none'
        // Not on the identity's profile (the owner's own definition chose none, or another
        // session's Chrome holds it right now): a real browser whose logins are not kept.
        : browserSpawned.variant === 'has' && browserOverride.mode !== 'profile' ? 'temp'
          : browserSpawned.variant;
  /** The browser note the conversation last held (its transcript, then what this process wrote). */
  let browserHeld: NotedVariant | null = null;
  /** A written `/clear` (the owner's, or a hand-off rotation's) empties the context: the note is owed again. */
  const browserNoteCleared = (text: string, wrote: boolean): void => { if (wrote && text.trim() === '/clear') browserHeld = null; };
  // The MCP stores every account shares (task mcp-management), by env reference.
  const storeMcp = chatStoreMcp({ scopedCard: scopedCard || !!app?.own, lean: !!narrowMcp, projectRoot });
  // A set-up server this chat was started without, asked for on its own `mcp` card, joins it on
  // an in-place respawn at the turn's end (lean-mcp.ts `mcpGrantFor`; owner 2026-11-12, a Super
  // child blind to a configured Slack). Ordinary Claude chats and lean children only: a scoped
  // card, an app, the Assistant and the Super keep their own MCP rules, a bridge tool its own config.
  // A LEAN Codex or Antigravity child too (owner 2026-11-22: every tool gets the same rule): its
  // grant is the project's own servers only (connectors are Claude's), on the same in-place respawn.
  const mcpGrantable = !scopedCard && !app && !isAssistant && !isSuper && !opts.firstRead && (!bridgeTool || !!opts.leanMcp);
  // The Super's process outlives its MCP set (its Fresh session is a `/clear` in the same process),
  // so it FOLLOWS the project's set: a server set up after it started joins it on an in-place
  // respawn at an idle turn end (`followMcpDrift`; owner 2026-11-12, a teammate's Super blind to
  // the claude.ai Knowledge Base a Window had). A Codex or Antigravity Super follows its stores.
  const mcpFollows = isSuper && !scopedCard && !app;
  /** When this process started: a connector another chat saw connected after it, it never fetched. */
  const mcpSpawnedAt = Date.now();
  /** The user servers this process carries: the lean subset, else the stores as spawned. */
  const spawnedMcp: string[] = !mcpGrantable && !mcpFollows ? []
    : narrowMcp ? [...narrowMcp]
      : (() => { try { return [...storeServers(projectRoot).keys()]; } catch { return []; } })();
  /** Granted since this spawn, for the successor (a lean child's subset grows by these). */
  const mcpGranted: string[] = [];
  /** A grant waits to respawn (a turn or background work still runs). Until it is ARMED (`respawnTo`
   *  set, only when idle with no background task) this process keeps taking every message. */
  let mcpGrantPending = false;
  let mcpGrantArmed = false;
  /** The card's receipt, the successor's first turn (written ahead of anything held). */
  let mcpGrantReceipt: string | null = null;

  // A bridge pane holds its PANE id (its thread changes on rotation; the pane does not), so a
  // respawn of the same pane waits for the old child exactly as a Claude resume does.
  const heldConversation = paneHeld ? pinId : resumeTarget || freshPin;
  if (heldConversation) liveConversations.add(heldConversation);
  // The T3 Claude engine writes the resumed transcript itself: one writer, like today's engine.
  const threadHold = claudeEngineTool(bridgeTool) && resumeTarget !== pinId ? resumeTarget : '';
  if (threadHold) liveConversations.add(threadHold);
  /** The hold was handed to a respawn while this child was detached and busy (`supersedeLive`):
   *  the conversation is not ours to release any more, so `releaseHeld` must leave it alone. */
  let holdLent = false;
  /**
   * The conversation this process runs NOW, when a `/clear` (a handoff's rotation, the owner's
   * own) moved it off `heldConversation`: held too, so a second open of the pin finds it taken.
   * Unheld, the tab map's answer for the pin was free and a window's open started a SECOND
   * process on the very conversation this one runs, or on the pin's old pre-handoff transcript
   * (field 2026-11-14: two Super processes per project, the window's state pushed to the old one).
   */
  let rotatedHold = '';
  /** `releaseHeld` ran (a drain, the exit): a `/clear` still queued in its stdin must take no new
   *  hold, or the pin would stay held by a process that is leaving (nothing releases it twice). */
  let holdsReleased = false;
  const holdRotated = (conversation: string): void => {
    if (!pinId || bridgeTool || holdLent || holdsReleased || !conversation || conversation === heldConversation || conversation === rotatedHold) return;
    if (rotatedHold) liveConversations.delete(rotatedHold);
    rotatedHold = '';
    // Another live process already holds it: theirs, never released by this one.
    if (liveConversations.has(conversation)) return;
    liveConversations.add(conversation);
    rotatedHold = conversation;
  };
  /** Every conversation this process holds (a respawn's supersede lends them all). */
  const ownHolds = (): string[] => [heldConversation, rotatedHold].filter((c) => !!c && liveConversations.has(c));
  let releaseHeld = () => {
    releaseHeld = () => { /* once */ };
    holdsReleased = true;
    if (heldConversation && !holdLent) liveConversations.delete(heldConversation);
    if (rotatedHold && !holdLent) liveConversations.delete(rotatedHold);
    if (threadHold) liveConversations.delete(threadHold);
  };

  // ── A FRESH session starts on the default branch ──────────────────────────────────────
  //
  // Nothing else returns the main checkout to its default branch, so a `git checkout -b` a
  // previous session ran there stands forever and every session opened afterwards inherits it
  // (owner, 2026-08-25: shown a chip reading `feat/shelf-pin-drop`, they read "you are in a
  // different worktree"). Run BEFORE the spawn, so the child is born on the right branch
  // rather than being told about a move under its feet.
  //
  // `!resumeTarget` is the guard this module cannot check for itself: a resumed conversation's
  // whole transcript assumes a branch, and moving it out from under that history would be
  // worse than the defect. Every other guard — dirty tree, linked worktree, no resolvable
  // default — lives in `freshSessionOnDefaultBranch`, and the OUTCOME is reported below rather
  // than swallowed. A `git checkout` on the user's tree is not something to do quietly, and
  // the refusal arm matters even more than the success one: in this repo `_dream_context/`
  // rides the working tree, so "staying put, the tree is dirty" is the common answer.
  // An app chat never moves the project's branch: it opens beside the owner's work.
  const freshStart = resumeTarget || card || app ? null : freshSessionOnDefaultBranch(projectRoot);

  // Deferred initial prompt ("the user speaks first"): mirrors
  // agent-terminal.ts's parking pattern exactly. A non-deferred prompt is instead sent as
  // the first USER stdin frame IMMEDIATELY after spawn — empirically (CLI 2.1.218), in
  // stream-json input mode the CLI emits `system:init` only AFTER the first stdin frame
  // arrives, so gating the prompt on init deadlocks a delegated session forever (stdin
  // frames queue safely pre-init).
  let submitPrompt = initialPrompt;
  let deferredEnv: Record<string, string> = {};
  let cleanupDeferred = () => { /* nothing parked */ };
  if (initialPrompt && deferPrompt) {
    submitPrompt = '';
    if (!resumeTarget) {
      const parked = join(tmpdir(), `dreamcontext-deferred-${randomUUID()}.txt`);
      try {
        writeFileSync(parked, initialPrompt, { encoding: 'utf-8', mode: 0o600 });
        deferredEnv = { DREAMCONTEXT_DEFERRED_PROMPT: parked };
        cleanupDeferred = () => { try { rmSync(parked, { force: true }); } catch { /* tmp cleanup */ } };
      } catch { /* degrade to promptless boot */ }
    }
  }

  // Tell the agent it is rendering into the Chat view. Without this it writes for a TTY —
  // it finishes a board and names the path instead of drawing it — because a chat-spawned
  // `claude` is otherwise byte-identical to a terminal-spawned one. Handed over as a FILE
  // (see chat-surface.ts) so the login-shell argv stays free of prose; a failed write
  // degrades to the un-briefed agent we had before, never to a failed spawn.
  let briefingArg: string[] = [];
  let cleanupBriefing = () => { /* nothing written */ };
  // The project's approved agents, callable as sub-agents from any Chat tab (not the Assistant's,
  // not a card's): an `--agents` definition each, and a roster in the briefing so the model knows
  // it can (lib/automations/chat-subagents.ts). Read at every spawn, so a new or re-approved agent
  // is callable after the next Resume. A failed read costs the roster, never the spawn.
  let subagents: ReturnType<typeof chatSubagents> = null;
  // The Super Agent gets NO `--agents` and no roster (task super-agent-isi-bolerken-…): one route,
  // `super team ask`, so a member's job lands in its own thread, card and run approval. Its team is
  // its own block below. An ordinary Chat tab's roster is the routing rule (suggest the member, call
  // it on the owner's yes); a Super's child (the Super already chose who does the job) and an
  // agent's own tab (it speaks AS a member) keep the plain sub-agent wording.
  const teamRouting = !opts.leanMcp && !opts.agent && !app;
  // A scoped agent's allowlist disallows the Agent tool, so a roster there would name a door it lacks.
  // A Codex or Antigravity pane never gets the `--agents` definitions, so it is not told about them
  // either (docs/tool-parity.md: the AI Team as sub-agents is Claude-only for now).
  // A first read gets no `--agents` file: its workers are the app plugin's, nothing else.
  if (!isAssistant && !card && !scopedCard && !isSuper && !bridgeTool && !app?.own && !opts.firstRead) {
    try { subagents = chatSpawnRoster(contextRoot, { exclude: opts.agent ?? app?.member ?? undefined, routing: teamRouting, ...(spawnProfile === 'child' ? { ruleOnly: true } : {}) }); } catch { subagents = null; }
  }
  // The Super's `## Your AI Team` ('' without a team; a failed read costs the block, never the spawn).
  let superTeamBlock = '';
  // A member's Super does not lead the team (plan-r10 1): no `## Your AI Team` block.
  if (isSuper && !opts.agent) {
    try { superTeamBlock = superSpawnTeamBlock(contextRoot, superVaultName(contextRoot)); } catch { superTeamBlock = ''; }
  }
  // The Super's `## Tools on this Mac` (tools-block.ts): which tools can start a child right now
  // and their models. In this spawn's prompt; an owner message carries it again when it changed.
  const superToolsSpawn = isSuper ? toolsBlockNow() : '';
  // A delegated child: the same tool lines, to reach another tool's model through `dreamcontext ask`.
  const childToolsSpawn = !isSuper && opts.leanMcp ? childToolsBlock(toolsBlockNow()) : '';
  const superTools: { inPrompt: string | null; delivered: string | null } = { inPrompt: null, delivered: null };
  /** The tools block's fingerprint once this spawn's briefing file really carried it. */
  let spawnToolsFp: string | null = null;
  if (isSuper) void refreshSuperTools();
  // Which team the Super session holds (its fingerprint): the block in THIS spawn's system prompt
  // once the briefing file really carried it; a resume reads its transcript instead (below).
  const superTeam: { inPrompt: string | null; delivered: string | null } = { inPrompt: null, delivered: null };
  /** The block's fingerprint once this spawn's briefing file really carried it. */
  let spawnTeamFp: string | null = null;
  // The model table the Super session holds (plan eco-plus D5, K6): this spawn's prompt carries
  // `<super-models eco=plus>` under Eco Plus; a resume reads its transcript (below); unknown (a
  // member Super's resume, a missing transcript) is null, so the current block rides once.
  const ecoModelsNow = (): EcoModelsState => (ecoPlusDefault() ? 'plus' : 'off');
  const spawnEcoState: EcoModelsState | null = isSuper ? ecoModelsNow() : null;
  const superModelsSpawn = spawnEcoState === 'plus' ? renderModelsBlock('plus') : '';
  const superModels: { inPrompt: EcoModelsState | null; delivered: EcoModelsState | null } = { inPrompt: null, delivered: null };
  /** The state this spawn's briefing file really carried. */
  let spawnModelsState: EcoModelsState | null = null;
  /** A `/clear` (the owner's, or a rotation's) began a new conversation on this spawn's prompt. */
  const superTeamCleared = (): void => {
    superTeam.inPrompt = spawnTeamFp;
    superTeam.delivered = spawnTeamFp;
    superTools.inPrompt = superTools.delivered = spawnToolsFp;
    superModels.inPrompt = superModels.delivered = spawnModelsState;
  };
  let agentsArg: string[] = [];
  let cleanupAgents = () => { /* nothing written */ };
  if (subagents) {
    try {
      const json = JSON.stringify(subagents.agents);
      const file = join(tmpdir(), `dreamcontext-chat-agents-${randomUUID()}.json`);
      if (!tmpPathOk(file)) throw new Error('unsafe tmpdir');
      writeFileSync(file, json, { encoding: 'utf-8', mode: 0o600 });
      agentsArg = ['--agents', file];
      cleanupAgents = () => { try { rmSync(file, { force: true }); } catch { /* tmp cleanup */ } };
      
    } catch { agentsArg = []; subagents = null; }
  }
  try {
    const brief = join(tmpdir(), `dreamcontext-chat-surface-${randomUUID()}.md`);
    // Our own filename, but `tmpdir()` comes from TMPDIR — the one argv element below that
    // isn't a fixed literal or a whitelist-sanitized token. Hold it to the same standard
    // (see the quoting note on `script`): a tmpdir carrying a shell metacharacter drops the
    // briefing rather than reaching the command line.
    if (!tmpPathOk(brief)) throw new Error('unsafe tmpdir');
    // ONE file, two parts: the surface briefing every chat gets, then the selected mode's
    // behaviour brief (empty for `basic`). A second --append-system-prompt-file would be a
    // second argv element and a second cleanup path for no gain — the CLI concatenates
    // either way. `worktreeIsolationAllowed` never throws, and sits inside this try anyway
    // so an unexpected failure degrades to the un-briefed agent rather than a failed spawn.
    let assistantCtx: Parameters<typeof modeBriefing>[1]['assistant'];
    if (assistantConfig) {
      const roster = collectRoster();
      // The roster carries strings other projects' agents wrote — a session born with it
      // starts TAINTED, cleared by the owner's first real message.
      if (roster.carriesProjectText) markTainted();
      assistantCtx = { name: assistantConfig.name, character: readAssistantCharacter(), autonomy: assistantConfig.autonomy, roster: renderRoster(roster) };
    }
    // A card speaks as its agent: the card briefing takes the mode brief's place. An agent in a
    // Chat tab keeps the tab's mode too: who it is first, then how this tab asked it to work.
    // A member's own Super (plan-r10 1): the Super briefing with its member slot, after who it is.
    const tabBrief = isSuper && agentChat
      ? (briefMemory === 1 ? superMemberBriefingV1 : superMemberBriefing)(memberSlotOf(agentChat.manifest))
      : modeBriefing(mode, { worktreeAllowed: worktreeIsolationAllowed(projectRoot), assistant: assistantCtx, memoryVersion: briefMemory });
    const ownBrief = app ? app.briefing : card ? card.briefing : agentChat ? [agentChat.briefing, tabBrief].filter(Boolean).join('\n\n') : tabBrief;
    // Named only when the `--agents` definitions really ride this spawn (`subagents` is cleared
    // when their file could not be written), so the model is never told about agents it lacks.
    // A global member talking without a project (plan ekip-penceresi-v2 Decision 10).
    const globalHomeBrief = isGlobalHomeRoot(projectRoot) ? GLOBAL_HOME_BRIEFING : '';
    // The main Super's lessons from his ratings (D6, D7): last, after every rule above, which win.
    // A member's own Super carries its member's block in `agentChat.briefing` already.
    const superOwned = ownerRef?.member === SUPER_SUBJECT ? ownerBriefingSection(buildOwnerBlock(ownerRef, null)) : '';
    const modeBrief = [ownBrief, globalHomeBrief, childToolsSpawn, subagents?.roster ?? '', superTeamBlock, superToolsSpawn, superModelsSpawn, superOwned].filter(Boolean).join('\n\n');
    // A Super Agent's delegated child (lean, above) is also told how to reach its Super Agent, and
    // gets the lean surface: each card's rule and example, the full text as a file it reads when it
    // needs more (measured ~8k tokens less on every call). No reference file: the full text.
    const childReference = !app && opts.leanMcp ? writeChatSurfaceReference() : null;
    const surface = app ? `${CHAT_SURFACE_BRIEFING}\n${appChatBriefing(app)}`
      : opts.leanMcp ? `${childReference ? superChildSurfaceBriefing(childReference) : CHAT_SURFACE_BRIEFING}\n${spawnProfile === 'child' ? SUPER_CHILD_BRIEFING_LEAN : SUPER_CHILD_BRIEFING}${leanMcpOffer ? `\n${leanMcpOffer}` : ''}`
        : CHAT_SURFACE_BRIEFING;
    const briefing = modeBrief ? `${surface}\n${modeBrief}` : surface;
    writeFileSync(brief, briefing, { encoding: 'utf-8', mode: 0o600 });
    briefingArg = ['--append-system-prompt-file', brief];
    // Written with the block in it: a fresh session (and any conversation a `/clear` starts on this
    // spawn) holds this team from its first turn.
    if (superTeamBlock) spawnTeamFp = teamBlockFingerprint(superTeamBlock);
    if (spawnTeamFp && !resumeTarget) superTeam.inPrompt = superTeam.delivered = spawnTeamFp;
    // A resumed session's prompt is its first spawn's: the tools block rides its next message.
    if (superToolsSpawn) spawnToolsFp = toolsBlockFingerprint(superToolsSpawn);
    if (spawnToolsFp && !resumeTarget) superTools.inPrompt = superTools.delivered = spawnToolsFp;
    if (ownerRef) spawnOwnerFp = briefingOwnerFp(briefing) ?? 'none';
    if (ownerRef && !resumeTarget) ownerHold.inPrompt = ownerHold.held = spawnOwnerFp;
    if (ownerRef) spawnWatchFp = briefingWatchFp(briefing) ?? 'none';
    if (ownerRef && !resumeTarget) watchHold.inPrompt = watchHold.held = spawnWatchFp;
    // Born with the table it holds: `plus` with the block, `off` without (the briefing's rows).
    if (spawnEcoState) spawnModelsState = spawnEcoState;
    if (spawnModelsState && !resumeTarget) superModels.inPrompt = superModels.delivered = spawnModelsState;
    cleanupBriefing = () => { try { rmSync(brief, { force: true }); } catch { /* tmp cleanup */ } };
    
  } catch { /* no briefing this session — the chat still works, just terminal-flavoured */ }

  // ── A RESUMED conversation is told its mode — its system prompt cannot be ───────────
  // A resume restores the system prompt from the transcript's snapshot, so the append file
  // above is read and ignored (chat-mode-drift.ts has the measurement). When the model is
  // holding a different mode than this spawn's, a SessionStart hook scoped to THIS process
  // (`--settings`) adds a note saying the new brief replaces the old; on `compact` too when
  // the snapshot differs, since a compaction drops the note. A failure degrades to today's
  // behaviour, never to a failed spawn.
  // Every spawn also carries dreamcontext's auto-mode carve-outs (auto-mode-rules.ts): the
  // classifier reads them only from flag/user/managed settings, never the repo's own, so one
  // `--settings` file holds both. Written even under bypass — a live switch to auto keeps them.
  const spawnSettings: Record<string, unknown> = autoModeSettings();
  /** The lean allowlist is in this spawn's settings file: the child runs without strict. */
  let leanAllowlisted = false;
  let cleanupModeNote = () => { /* nothing written */ };
  const tmpFiles: string[] = [];
  // The Super Agent's briefing revision (K9): a new session carries it in its system prompt; a
  // resumed one learns from its transcript whether this revision still has to reach it.
  const superBrief = { inPrompt: true, due: false };
  // Whether superBrief is known (talimat-yuku K8): a resumed main Super learns it from its
  // transcript; until that read succeeds, its event notes carry the event rules in full.
  let superBriefKnown = !(resumeTarget && isSuper && !opts.agent && !isAssistant && !card);
  // A resumed member chat (card chats too): what its transcript holds of the owner block. No
  // transcript: `unknown`, so a non-empty block rides once.
  if (resumeTarget && ownerRef) {
    try {
      const transcript = findFirstTranscriptPath([resumeTarget]);
      if (transcript) Object.assign(ownerHold, ownerHolding(readFileSync(transcript, 'utf-8')));
      else ownerHold.inPrompt = ownerHold.held = 'unknown';
    } catch { ownerHold.inPrompt = ownerHold.held = 'unknown'; }
    // ...and of the watch block: a resumed session's prompt is its first spawn's (D6).
    try {
      const transcript = findFirstTranscriptPath([resumeTarget]);
      if (transcript) Object.assign(watchHold, watchHolding(readFileSync(transcript, 'utf-8')));
      else watchHold.inPrompt = watchHold.held = 'unknown';
    } catch { watchHold.inPrompt = watchHold.held = 'unknown'; }
  }
  if (resumeTarget && !isAssistant && !card) {
    try {
      const transcript = findFirstTranscriptPath([resumeTarget]);
      const jsonl = transcript ? readFileSync(transcript, 'utf-8') : '';
      // No transcript found for a resume: nothing proves the revision arrived, so it rides once.
      // Main's briefing revision only: a member's Super carries its own slot (chat-modes.ts).
      if (isSuper && !opts.agent) {
        Object.assign(superBrief, transcript ? superBriefState(jsonl, superBriefRev) : { inPrompt: false, due: true });
        superBriefKnown = true;
      }
      // The team it holds: the header in its birth prompt, or the last `<super-team>` a message
      // carried since its last compaction. No transcript: nothing proves a team arrived.
      if (isSuper && !opts.agent && transcript) Object.assign(superTeam, superTeamState(jsonl));
      // The model table it holds (eco-plus K6): its birth prompt, then the last block delivered.
      if (isSuper && !opts.agent && transcript) Object.assign(superModels, superModelsState(jsonl));
      // The browser note it holds (D9): read once per spawn, then tracked in memory.
      if (browserIdentity && transcript) browserHeld = heldBrowserVariant(jsonl);
      const state = transcript ? heldModeFromTranscript(jsonl) : null;
      const sources = modeNoteSources(state, mode);
      if (state && sources.length) {
        const brief = modeBriefing(mode, { worktreeAllowed: worktreeIsolationAllowed(projectRoot), memoryVersion: briefMemory });
        const note = modeNoteHookOutput(modeSwitchNote(state.held, mode, brief));
        const id = randomUUID();
        const out = join(tmpdir(), `dreamcontext-chat-mode-${id}.json`);
        if (!tmpPathOk(out)) throw new Error('unsafe tmpdir');
        writeFileSync(out, note, { encoding: 'utf-8', mode: 0o600 });
        tmpFiles.push(out);
        // The hook runs in Git Bash on win32, which reads `C:/…` and not `C:\…`.
        const hookPath = process.platform === 'win32' ? out.replace(/\\/g, '/') : out;
        Object.assign(spawnSettings, JSON.parse(modeNoteSettings(`cat "${hookPath}"`, sources)));
        
      }
    } catch { /* the model keeps the mode it was born with — the defect, not a crash */ }
  }
  // An app chat's gates ride here, AFTER the mode note's assign, which a plain assign of its
  // own would drop: the Bash gate (own assistant) and the file gate (own assistant and member). The carve-out for builders is not an app chat's business.
  // A lean child's surface reference lives outside the project: reading it never asks. On every
  // chat but an app's, since a conversation born lean can come back on a spawn that is not (a
  // handed-over child resumes with the prompt that names the file).
  if (!app) spawnSettings.permissions = { allow: [chatSurfaceReferenceReadRule()] };
  if (app) delete spawnSettings.autoMode;
  if (app?.hooks) spawnSettings.hooks = { ...(spawnSettings.hooks as Record<string, unknown> | undefined), ...app.hooks };
  // A lean child given a claude.ai connector: Claude Code's own MCP allowlist instead of
  // `--strict-mcp-config` (which drops every connector): its files' servers by name, each
  // connector by URL, nothing else. Only once this file is written does strict go
  // (`leanAllowlisted`): no settings file, no connector, never a wider child.
  if (leanConnectorRules.length) {
    Object.assign(spawnSettings, leanAllowlist(
      [...mcpFileNames(leanMcpPath), ...mcpFileNames(leanProjectMcpSafe), ...mcpFileNames(browserOverride?.configPath ?? null)],
      leanConnectorRules,
    ));
  }
  // These settings ride the launcher's ONE `--settings` file (plan tahta-uyku-kopya D12), with the
  // share-edge deny entries merged in. Its write cannot fail silently: the launcher throws and
  // this chat does not start (below), so the allowlist is in force whenever a child runs.
  leanAllowlisted = leanConnectorRules.length > 0;
  if (tmpFiles.length) {
    cleanupModeNote = () => {
      for (const p of tmpFiles) { try { rmSync(p, { force: true }); } catch { /* tmp cleanup */ } }
    };
  }

  // ── Delegation marker, effort, recall mode ──────────────────────────────────────────
  // A chat the Assistant opened is `delegated`, and so is every later spawn of the SAME
  // conversation (close + Resume, account or mode switch): those arrive without the URL
  // flag, so the marker is re-derived from the registry entry the previous spawn left
  // (live, or gone and not yet deleted). Checked before this spawn registers its own entry.
  const delegated = !isAssistant && (!!opts.fromAssistant
    || [resumeTarget, resumeId].some((c) => !!c && isDelegatedConversation(c)));
  // `--setting-sources project` drops the owner's own defaults, so an app chat names them.
  const appDefaults = app?.own ? userChatDefaults(accountConfigDir) : null;
  const spawnEffort = spawnEffortFor({
    isAssistant, assistantEffort: assistantConfig?.effort, delegated, mode, urlEffort: effort,
  }) || appDefaults?.effort || '';
  const baseModel = spawnModelFor({ isAssistant, assistantModel: assistantConfig?.model, urlModel: model }) || appDefaults?.model || '';
  // Eco Plus (plan eco-plus D3, K3): lowered by the model's SOURCE, in this argv only. The Super's
  // model is always its saved one; an app chat's own defaults are a saved setting; otherwise the
  // window's tag (none = a pick). No model at all is the CLI's own default, whatever the tag says
  // (review r1: the source is where the VALUE came from). The notch Assistant keeps its own (D9).
  const modelSourceNow: ModelSource = isSuper ? 'saved' : !model && appDefaults?.model ? 'saved' : !baseModel ? 'default' : (modelSource ?? 'pick');
  const ecoSpawn = isAssistant
    ? { model: baseModel, lowered: false }
    : resolveSpawnModel({ model: baseModel, source: modelSourceNow, tool: bridgeTool ?? 'claude', on: ecoPlusDefault() });
  const spawnModel = ecoSpawn.model;
  if (ecoSpawn.lowered) {
    appendLowered({
      site: isSuper ? (opts.agent ? 'member-super' : 'super') : opts.agent ? 'member' : opts.leanMcp ? 'child' : app ? 'app' : 'chat',
      session: resumeTarget || opts.sessionId || undefined, from: baseModel, to: spawnModel,
    });
  }
  let recallEnv: Record<string, string> = {};
  if (isAssistant || delegated) {
    try {
      recallEnv = recallEnvFor({
        isAssistant,
        delegated,
        vaultRecallMode: isAssistant ? null : resolveRecallMode(contextRoot),
      });
    } catch { /* an unreadable sleep state leaves the vault's own mode in charge */ }
  }

  // The spec this launch runs under (plan gemini-esitlik D10, D18): every part of the argv that
  // carries permission is `chatPermissionParts(chatSpec)`, the same function the Claude adapter
  // derives a Gemini chat's policy from, so a chat on Gemini is never wider than this one on Claude.
  // Every disk read (a card's board, a member's level, an app's envelope) is done above.
  const envelopeArgs = envelope?.permissionArgs ?? agentChat?.levelArgs ?? null;
  const chatSpec: SurfaceSpec = {
    surface: isSuper ? 'super' : opts.leanMcp ? 'super-child' : scopedCard ? 'card-chat' : 'chat',
    // The mode a chat with no envelope of its own runs in: the pane's, capped by a card's level or a member crew's.
    mode: card ? narrowerMode(permissionModeFor(bypass), card.levelMode) : assistantConfig ? assistantPermissionMode(assistantConfig.autonomy) : opts.memberCrew ? memberCrewPermissionMode(contextRoot, [opts.memberCrew, ...(opts.memberCrewCap ?? [])], bypass) : permissionModeFor(bypass),
    cwd: projectRoot,
    projectRoot,
    addDirs: [...(app?.addDirs ?? [])],
    isSuper,
    paneBypass: bypass,
    ...(opts.leanMcp ? { superChild: true } : {}),
    ...(card ? { cardLevel: card.levelMode } : {}),
    extra: {
      ...(envelopeArgs ? { permissionArgs: [...envelopeArgs] } : {}),
      ...(!app && envelope?.extraArgs?.length ? { extraArgs: [...envelope.extraArgs] } : {}),
      ...(app ? { app: { permissionMode: app.permissionMode, allowed: app.allowed, settingSources: app.settingSources, denied: app.denied } } : {}),
      ...(assistantConfig ? { assistantAutonomy: assistantConfig.autonomy } : {}),
      ...(scopedCard ? { scopedCard: true } : {}),
      ...(spawnProfile === 'child' ? { spawnProfile } : {}),
    } satisfies ChatSpecExtra,
  };
  // The argv's order and every piece are the builder's (`chatChildArgs`); the comments live there.
  const argv = chatChildArgs({
    ...(firstReadEnv ? firstReadArgParts(chatPermissionParts(chatSpec), firstReadEnv) : chatPermissionParts(chatSpec)),
    briefingArg,
    agentsArg,
    idArg,
    model: spawnModel,
    effort: spawnEffort,
    mcpArgs: scopedCard ? [] : leanChildMcpArgs(app?.own ? { leanMcpPath: app.mcpConfig, projectMcp: null, browser: null } : narrowMcp ? { leanMcpPath, projectMcp: leanProjectMcpSafe, browser: browserOverride?.configPath ?? null, allowlisted: leanAllowlisted && !scopedCard } : null, [...storeMcp.refs, computerMcpPath, browserOverride?.configPath ?? null]),
  });
  // Quoted for the login-shell script string exactly like the terminal/title/capture
  // spawns: every element here is either a fixed flag literal or a whitelist-sanitized
  // value (UUID / model alias / effort level), so plain double-quoting is sufficient —
  // none of them can contain a shell metacharacter. The one deliberate expansion is a store
  // reference (`$DREAMCONTEXT_MCP_CFG_n`, a fixed name): it expands to a path held in the env,
  // so HOME's text never enters the script. (`Bash(dreamcontext assistant:*)` is a
  // fixed literal whose parens, colon, space and star are all inert inside double quotes.)
  // A bridge pane runs our own CLI's `t3-chat` (the same stream-json in and out) instead of
  // `claude`; Claude-only flags never reach it. Refused when a path is not shell-safe.
  // The bridge child runs on a Node at its floor, found beside the machine's default, never by
  // changing it (`node-floor.ts`). No such Node: the pane says so instead of crashing in a chat.
  const bridgeNodePath = bridgeTool ? bridgeNode() : null;
  // A Super child runs with nobody watching it: no live write gate, no child on Codex.
  const envGateGap = !opts.leanMcp ? null
    : sandboxedBridgeTool(bridgeTool) ? codexEnvGateGap(projectRoot, undefined, undefined, toolAccountId)
      : isInstanceTool(bridgeTool) && bridgeNodePath ? antigravityGateGap(projectRoot, { node: bridgeNodePath, cli: process.env.DREAMCONTEXT_CLI || process.argv[1] || '', accountId: toolAccountId }) : null;
  const noEnvGate = envGateGap !== null;
  // Said before anything starts: a chat on a Codex that cannot start would only end in silence.
  const codexMissing = sandboxedBridgeTool(bridgeTool) ? codexStartProblem() : null;
  // One command, two spellings: win32 spawns it as an argv array, POSIX quotes it into the script.
  // A member's child on a bridge tool runs at the member's level (security, end review): Codex
  // its row for the level (never `default`: no member runs at Ask); a tool with no such mode is refused.
  // A tool whose agent asks the bridge for every edit and command (Gemini) runs under the surface
  // policy core computes from `chatSpec` (D10, D18); the adapter maps it to an equal-or-narrower
  // native mode or refuses (row 19 for a Super child: the chat row of the mode it is given). The
  // bridge child computes the same policy itself from the spec (`t3-chat --surface-spec`).
  // A sandboxed tool (Codex) takes it only on the surfaces its adapter opens (plan codex-her-yerde
  // D1: a Super, a member tab, an agent card) and runs in the mode its policy maps to (D3); every
  // other start on it is exactly as before. Never the T3 Claude engine.
  const instancePolicy = !!bridgeTool && isInstanceTool(bridgeTool);
  const adapterPolicy = !!bridgeTool && bridgeTool !== 'claude' && !instancePolicy
    && getAdapter(bridgeTool)?.takesPolicy?.({ surface: chatSpec.surface, memberTab: !!agentChat, agentCard: !!card }) === true;
  const takesPolicy = instancePolicy || adapterPolicy;
  const chatPolicy = takesPolicy ? policyForSpec(chatSpec) : null;
  const mapped = chatPolicy ? getAdapter(bridgeTool)?.permissions.map(chatPolicy) ?? { refused: `${bridgeTool} is not a registered tool.` } : null;
  const crewBridge = takesPolicy
    ? (mapped && 'mode' in mapped ? (adapterPolicy ? (chatSpec.mode === 'plan' ? 'plan' : mapped.mode) : policyBridgeMode(mapped.mode, argv)) : null)
    : opts.memberCrew && bridgeTool ? crewBridgeMode(bridgeTool, memberCrewPermissionMode(contextRoot, [opts.memberCrew, ...(opts.memberCrewCap ?? [])], bypass)) : undefined;
  if (crewBridge === null) {
    const why = (mapped && 'refused' in mapped ? mapped.refused : null) ?? crewToolRefusal(bridgeTool ?? undefined, 'default') ?? 'This child cannot run on that tool within its member\'s level.';
    noteLeanChildFailed(why);
    try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'tool_refused', message: why })); } catch { /* gone */ }
    try { ws.close(); } catch { /* already closed */ }
    releaseHeld();
    cleanupBriefing(); cleanupAgents(); cleanupModeNote(); cleanupDeferred();
    browserOverride?.dispose(); panelDoor?.retire();
    return;
  }
  const bridgeMode = assistantConfig ? 'default' : crewBridge ?? (opts.leanMcp ? HEADLESS_ENVELOPES['super-child'].codex ?? 'default' : permissionModeFor(bypass));
  // Codex keeps its linked repos as sandbox roots on every bridge chat (D7). A tool under the
  // policy takes its roots from it: the `--add-dir` roots, and linked repos only on the Super
  // crew surfaces, which the bridge's answerer adds itself (`geminiWriteRoots`).
  const bridgeRoots = chatPolicy ? chatPolicy.extraRoots : linkedWritableRoots(projectRoot);
  const bridgeBase = bridgeTool && bridgeNodePath && !noEnvGate && !codexMissing
    ? bridgeChatCommand({ tool: bridgeTool, model: spawnModel, effort: spawnEffort, mode: bridgeMode, pane: pinId, resume: resumeTarget, briefingArg, node: bridgeNodePath, extraRoots: bridgeRoots, ...(carryThread ? { carry: carryThread } : {}), ...(leanMcpPath ? { mcpConfig: leanMcpPath } : {}), ...(narrowMcp ? { strictMcp: true } : {}), ...(opts.leanMcp ? { unattended: true } : {}), ...(!assistantConfig && !narrowMcp && !scopedCard ? { storeMcp: true } : {}), ...(toolAccountId ? { account: toolAccountId } : {}) })
    : null;
  const bridgeCommand = bridgeBase && chatPolicy ? withSurfaceSpec(bridgeBase, chatSpec) : bridgeBase;
  const bridgeScript = bridgeCommand ? `exec ${[bridgeCommand.file, ...bridgeCommand.args].map((a) => `"${a}"`).join(' ')}` : null;
  // P4: the adapter's own chat child, under the policy core computes from this chat's spec. Spawned
  // as the bridge pane spawns `t3-chat`: same login-shell script, stdio, frame relay and stop.
  let adapterChat: (ReturnType<typeof adapterChatCommand> & { env: Record<string, string>; policy: ReturnType<typeof policyForSpec> }) | null = null;
  let adapterRefusal = '';
  if (opts.adapterTool) {
    if (!chatAdapter) adapterRefusal = `${opts.adapterTool} has no chat on this machine.`;
    else {
      const policy = policyForSpec(chatSpec);
      try {
        const p = chatAdapter.startChat!(chatSpec, {
          cwd: projectRoot, policy,
          ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(resumeId ? { resume: resumeId } : {}), ...(account ? { account } : {}),
        });
        adapterChat = { ...adapterChatCommand(p), env: { ...(p.env ?? {}) }, policy };
      } catch (e) {
        adapterRefusal = `${chatAdapter.label} could not start: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }
  if (adapterRefusal) {
    noteLeanChildFailed(adapterRefusal);
    try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'tool_refused', message: adapterRefusal })); } catch { /* gone */ }
    try { ws.close(); } catch { /* already closed */ }
    releaseHeld();
    cleanupBriefing(); cleanupAgents(); cleanupModeNote(); cleanupDeferred();
    browserOverride?.dispose(); panelDoor?.retire();
    return;
  }
  if (bridgeTool && !bridgeScript) {
    const why = noEnvGate ? `${envGateGap} ${isInstanceTool(bridgeTool) ? NO_ANTIGRAVITY_GATE : NO_ENV_GATE}` : bridgeNodePath && codexMissing ? codexMissing : bridgeNodePath ? `${bridgeTool} could not start: the dreamcontext install path is not shell-safe.` : nodeTooOldMessage(claudeEngineTool(bridgeTool) ? 'The T3 Claude engine' : getAdapter(bridgeTool)?.label ?? String(bridgeTool));
    noteLeanChildFailed(why);
    // `_meta`, not `dc_meta`: the chat shows the parser's `lastError`, so the owner reads why.
    try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'tool_refused', message: why })); } catch { /* gone */ }
    try { ws.close(); } catch { /* already closed */ }
    releaseHeld();
    cleanupBriefing(); cleanupAgents(); cleanupModeNote(); cleanupDeferred();
    browserOverride?.dispose(); panelDoor?.retire();
    return;
  }
  // Kind flag (plan D12), every chat, scoped cards included. The chat's own settings are a flag
  // source the scope cannot narrow, so a scoped card passes none: it gets the deny entries only.
  let claudeCmd: ReturnType<typeof claudeCommand> | null = null;
  if (!bridgeScript && !adapterChat) {
    try {
      claudeCmd = claudeCommand('flag', argv, { settings: scopedCard ? undefined : spawnSettings, bin: process.platform === 'win32' ? 'direct' : 'word' });
    } catch (err) {
      const why = `Claude could not start: ${(err as Error).message}`;
      noteLeanChildFailed(why);
      try { ws.send(JSON.stringify({ type: '_meta', subtype: 'error', code: 'spawn_refused', message: why })); } catch { /* gone */ }
      try { ws.close(); } catch { /* already closed */ }
      releaseHeld();
      cleanupBriefing(); cleanupAgents(); cleanupModeNote(); cleanupDeferred();
      browserOverride?.dispose(); panelDoor?.retire();
      app?.dispose();
      return;
    }
  }
  // POSIX: the launcher's `word` file (`claude`, resolved by the login shell's PATH) and its argv,
  // the settings path by env reference like the stores (HOME's text never enters the script).
  const launchRef = claudeCmd ? settingsByEnvRef(claudeCmd) : { argv: [], env: {} };
  const script = appCliLead() + (bridgeScript ?? adapterChat?.script ?? `exec ${shellWord(claudeCmd!.file)} ${launchRef.argv.map((a) => `"${a}"`).join(' ')}`);
  // Does this process run Bypass? Read from what it is actually launched with (the bridge's
  // mode, whose `bypassPermissions` is Codex/Antigravity full access, or Claude's own
  // `--permission-mode` value), never from the pane's flag: an app, an agent level or an
  // envelope can override it. The registry's flag routes its leftover asks to the Super Agent.
  const launchedBypass = bridgeScript ? bridgeMode === 'bypassPermissions'
    // An adapter's child is Bypass only when its policy opens everything (D18 Table A's Bypass row).
    : adapterChat ? adapterChat.policy.write.scope === 'any' && adapterChat.policy.shell.base === 'all' && adapterChat.policy.unlisted === 'allow'
    : argv.indexOf('--permission-mode') >= 0 && argv[argv.indexOf('--permission-mode') + 1] === 'bypassPermissions';

  // An agent-chat process exports its tab's STABLE roster id so the SessionStart/Stop
  // hooks (which inherit this env through `claude`) record roster id → live conversation
  // id on every rotation — the SAME map the embedded terminal writes/reads (AC7: chat and
  // terminal resume interop through one registry). Only when actually pinned/resumed.
  const tabEnv = pinId && pinned ? tabSessionEnv(pinId) : {};

  // ── Seed this pane's context-handoff toggle BEFORE the child starts ─────────
  //
  // Ordering is load-bearing: the child's very first PostToolUse hook resolves the
  // toggle from this file, so seeding it after the spawn would leave a race in which
  // the first edits of a session silently run under the wrong setting.
  //
  // The switch is this Mac's Eco mode (one setting for every project, ON unless turned off
  // in Settings); the thresholds are the team's `.config.json`. An EXISTING tab file is left
  // alone. A seed is not a choice: it follows Settings live (`resolveHandoffFor`); only a pane a
  // person toggled owns its own answer across resumes.
  try {
    if (pinId && pinned && !readTabHandoff(contextRoot, pinId)) {
      const seed = resolveTabSeed(ecoModeDefault(), readSetupConfig(projectRoot)?.contextHandoff);
      writeTabHandoff(contextRoot, pinId, seed);
    }
  } catch { /* an unseeded pane falls back to the vault default — never a failed spawn */ }

  // Window control (`dreamcontext window …`): a project chat drives the surface it is drawn in,
  // through a token that names THIS chat's socket only (lib/window-control.ts). Not the
  // Assistant (it has its own relay) and not a whiteboard card (a scoped identity).
  // The token carries WHO it is (vault, pin id, mode) for the Super Agent's checks (plan-r7 D4);
  // the registry entry below is keyed by the same id.
  const chatRegistryId = pinId || randomUUID();
  /** The phone's mirrors of this Super Agent (lib/super/phone-mirror.ts); null for any other
   *  chat. The owner's text from one joins the desktop's own path (`onWsMessage`). */
  let mirrors: MirrorSet<DeviceTag> | null = isSuper
    ? new MirrorSet<DeviceTag>({
      valid: deviceStillValid,
      page: (sock) => socketPage.get(sock),
      onOwnerFrame: (raw) => {
        // Never into a stdin that is ending (a drain or respawn closes the mirrors, this is the
        // race before it).
        if (!alive || stdinEnding()) return;
        // The frame carries where it came from (a Buffer the set knows), so the mark survives
        // the switch gate and a successor's replay: see `fromMirror` in the user branch. Its
        // origin rides by identity too, so a held phone frame is still `phone` in a successor
        // (C3); the Composer's mark and `own` ride in the JSON `mirrorOwnerFrame` rebuilt.
        let json: Record<string, unknown>;
        try { json = JSON.parse(raw) as Record<string, unknown>; } catch { return; }
        onWsMessage(serverBuiltFrame(json, 'phone-mirror'));
      },
      holder: () => (alive && !detached && ws.readyState === ws.OPEN ? ws : null),
      key: (d) => d.idHash,
    })
    : null;

  if (mirrors) superMirrorSets.add(mirrors);
  /** The other screens open on this chat beside its holder (lib/handsfree/mac/peers.ts, owner
   *  2026-12-20): each reads it live and can write. Not the Assistant (its socket is the relay). */
  const peers: ChatPeers<import('ws').WebSocket> | null = isAssistant ? null : new ChatPeers<import('ws').WebSocket>({ onFrame: (sock, raw) => onPeerFrame(sock, raw) });
  const revokePeers = (all: boolean): number => {
    if (!peers?.size) return 0;
    return peers.close(DEVICE_REVOKED_CLOSE, all ? 'mac mode ended' : 'device signed out', (sock) => {
      const tag = socketDevice.get(sock);
      return !!tag && (all ? tag.store === 'mac' : !deviceStillValid(tag));
    });
  };
  if (peers) peerRevokers.add(revokePeers);
  /** A peer's answer is being written (the holder is told to drop its copy of that card). */
  let peerAnswering = false;
  const windowControl = !isAssistant && !card && !app
    ? mintWindowToken({
      send: (frame) => {
        if (ws.readyState !== ws.OPEN) return false;
        try { ws.send(JSON.stringify({ type: '_meta', ...frame })); return true; } catch { return false; }
      },
      windowAway: () => (!windowSeen ? Infinity : detached ? Date.now() - detachedAt : 0),
      vault: vaultName,
      contextRoot,
      sessionId: chatRegistryId,
      mode,
      // Which super this token speaks for (plan-r10 1): a member's Super chat is that member's.
      ...(isSuper ? { superId: opts.agent ? superIdOfMember(opts.agent) : 'main' as const } : {}),
    })
    : null;
  /** Spawned before the server knew its own address: this process has no window key, so every
   *  `window`/`super`/`present` verb it runs is refused. A window that adopts it restarts it in
   *  place (adoptSocket), and the successor's spawn mints the key. */
  const windowKeyMissing = !!windowControl && !windowControl.env.DREAMCONTEXT_WINDOW_TOKEN;
  // The prompt hook's AI TEAM MEMBER line (team-roster.ts): `super` for the Super, `offer` for an
  // ordinary Chat tab whose routing roster really rides this spawn, '' for everything else (a Super
  // child, an agent's own tab, the Assistant, a card). ALWAYS set: env is `{...process.env, …}`, so
  // an unset name would inherit the server's own.
  const teamRoute = isSuper ? 'super' : subagents && teamRouting ? 'offer' : '';
  // The Super Agent and its children read text nobody here wrote and run with no owner in the loop:
  // what they create waits for his approval (`superCrew`). ALWAYS set, as above.
  // `leanMcp` too: a delegated child opens BEFORE its record lands, and a resumed one is out of the
  // index, and both carry that flag; a forged one only narrows what the sender may do.
  const superCrewEnv = isSuper || !!opts.leanMcp || [resumeId, sessionId].some((id) => !!id && isHandedOverChild(id)) ? '1' : '';
  // A member's own Super chat and its children (plan-r10 1): ALWAYS set, as above ('' = none).
  const memberSuperEnv = isSuper && opts.agent ? opts.agent : '';
  const memberCrewEnv = opts.memberCrew ?? '';
  // Ordinary work never waits on a card (owner 2026-11-09): a Super crew session on Claude whose
  // mode already lets it work alone gets its reads, and its writes in the project, a linked repo
  // or a temp folder, answered yes here (lib/super/ordinary-work.ts). The rest keeps its card.
  const spawnModeAt = argv.indexOf('--permission-mode');
  const ordinaryWork = superCrewEnv === '1' && !bridgeCommand && !adapterChat && !app && !scopedCard && !card && !isAssistant
    && spawnModeAt >= 0 && ordinaryWorkMode(argv[spawnModeAt + 1]);
  const ordinaryRoots = ordinaryWork ? linkedWritableRoots(projectRoot) : [];
  const childEnv = { PATH: claudeAwarePath(), ...CHAT_QUESTION_ENV, ...tabEnv, ...deferredEnv, ...(windowControl?.env ?? {}), [WINDOW_SERVER_ENV]: windowControl && currentLaunchToken() ? 'desktop' : '', DREAMCONTEXT_WINDOW_KEY_MISSING: windowKeyMissing ? '1' : '', DREAMCONTEXT_CHAT_TAB: isAssistant || card ? '' : '1', DREAMCONTEXT_TEAM_ROUTE: teamRoute, [SUPER_CREW_ENV]: superCrewEnv, [MEMBER_SUPER_ENV]: memberSuperEnv, [MEMBER_CREW_ENV]: memberCrewEnv, ...(firstReadEnv ? { [FIRST_READ_ENV]: '1' } : {}), ...spawnProfileEnv(spawnProfile, idArg), [SPAWN_MODEL_ENV]: bridgeTool && !claudeEngineTool(bridgeTool) ? '' : spawnModel || '', ...(isAssistant ? opts.assistantEnv ?? {} : {}), ...recallEnv, ...storeMcp.env, ...launchRef.env, ...(envelope?.env ?? {}), ...(app?.env ?? {}), ...ecoPlusKeepEnv(bridgeTool && !claudeEngineTool(bridgeTool) ? null : spawnModel, ecoPlusDefault()) } as Record<string, string | undefined>;
  // An app chat's hook and listed verbs call `dreamcontext` with no login-shell PATH behind them.
  if (app) childEnv.PATH = cliAwarePath(childEnv.PATH ?? '');
  // On the app's own Node the CLI lives only in its launcher folder: every chat's hooks need it.
  else childEnv.PATH = appRuntimePath(childEnv.PATH ?? '');
  // Held from the spawn to the child's exit; nothing async ran since `appChatHasRoom`.
  const releaseAppSlot = app ? reserveAppChat(app.hash, appSeat) : () => { /* not an app chat */ };
  // Its own process group on POSIX, so the whole tree can be ended at once (win32: see chatSpawnCommand).
  const spawnCmd = chatSpawnCommand({ argv, script, ...(bridgeCommand ? { bridge: bridgeCommand } : adapterChat ? { bridge: { file: adapterChat.file, args: adapterChat.args } } : {}), ...(claudeCmd ? { claude: { file: claudeCmd.file, args: claudeCmd.args } } : {}) });
  // An adapter's child gets its own env, then the surface policy, always overwriting an inherited
  // one (as `t3-chat` does for its agent): the child cannot pick a wider policy than core's.
  const spawnEnv = { ...process.env, ...childEnv, ...accountEnv, ...(adapterChat ? { ...adapterChat.env, [SURFACE_ENV]: JSON.stringify(adapterChat.policy) } : {}) } as NodeJS.ProcessEnv;
  const child: ChildProcessWithoutNullStreams = spawn(spawnCmd.file, spawnCmd.args, {
    cwd: projectRoot,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: spawnCmd.detached,
    ...(process.platform === 'win32' ? { windowsHide: spawnCmd.windowsHide } : {}),
    // claude-aware PATH: `claude` installs into ~/.local/bin, which no default PATH
    // contains — without this the login shell 127s whenever the install's `export
    // PATH` echo never reached the user's rc. See src/lib/claude-path.ts.
    // DREAMCONTEXT_CHAT_TAB arms the UserPromptSubmit reminder to name the tab
    // (lib/chat-tab-title-nudge.ts). ALWAYS set, to '1' or '', so a value the server itself
    // inherited can never leak into another mode; the Assistant has no tab to name.
    env: spawnEnv,
  });

  // Who this chat's window token speaks for, kept for the server after this one: should this server
  // die hard, the process lives on and its `super`/`window` verbs must reach the next (window-keys.ts).
  const forgetWindowKey = windowControl && child.pid && currentLaunchToken() && vaultName && pinId && pinned
    ? keepWindowKey(windowControl.token, { vault: vaultName, contextRoot, sessionId: chatRegistryId, mode, ...(isSuper ? { superId: opts.agent ? superIdOfMember(opts.agent) : 'main' as const } : {}), pid: child.pid })
    : () => { /* no key to keep */ };

  // Every chat but the Assistant's own is listed in the Assistant's chat registry, its status
  // derived from the frames this bridge already parses (see chat-registry.ts). A resumed
  // conversation replays no history, so its title and last texts are seeded from disk
  // (chat-seed.ts); a failed read registers it unseeded, never fails the spawn.
  let seed: ReturnType<typeof seedForConversation> = {};
  if (!isAssistant && !card && heldConversation) {
    try {
      seed = seedOfHeldChat(contextRoot, heldConversation, pinId ? resolveAgentSession(contextRoot, pinId) : '');
    } catch { seed = {}; }
  }
  // A Super crew process's seat (uye-bildirim K3, crew-binding.ts): its binding is written now, by
  // the pid this server spawned, so the hook and the bridge can tell who asks; its mode and crew
  // flag go to the registry, never read from the stream.
  const launchedMode = bridgeScript ? bridgeMode : adapterChat ? chatSpec.mode ?? 'default' : spawnModeAt >= 0 ? argv[spawnModeAt + 1] ?? 'default' : 'default';
  const crewSeat = openCrewSeat({
    pid: child.pid, pin: chatRegistryId, projectRoot, isSuper, superCrew: superCrewEnv === '1',
    excluded: isAssistant || !!card || !!app || scopedCard, agent: opts.agent, memberCrew: opts.memberCrew, mode: launchedMode,
    ...(spawnCmd.detached ? { shellProbe: { file: spawnCmd.file, env: spawnEnv, cwd: projectRoot } } : {}),
    setMode: (next) => {
      if (!alive || stdinEnding()) return false;
      if (next !== 'bypassPermissions') registry?.notBypass();
      return writeStdin({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'set_permission_mode', mode: next } });
    },
  }, { log: (line) => console.warn(`[agent-chat] ${line}`) });
  const registry: ChatHandle | null = isAssistant || card ? null : registerChat({
    sessionId: chatRegistryId,
    conversationId: heldConversation || null,
    vault: vaultName,
    // A conversation that goes on (a resume, a mapped bridge pane), never a fresh `--session-id` one.
    ...(heldConversation && !freshPin ? { resumed: true } : {}),
    mode,
    ...(delegated ? { origin: 'assistant' as const } : {}),
    ...(launchedBypass ? { bypass: true } : {}),
    permissionMode: launchedMode,
    crew: !!crewSeat,
    seed,
  });
  // An ended Super Agent child running again without `super resume`: the owner reopened it.
  if (registry) void noteChatStarted(chatRegistryId);
  // How the Telegram hub writes into this Super (plan "Injector", B1, D1): the SAME path a
  // phone mirror's frame takes (switch gate → writeOwnerTurn, the detached-pane bypass
  // included), and the window and phones are shown the words with their ref. The hub has put
  // the ref in the store first; `text` already carries the sentinel prefix.
  const unregisterInjector = isSuper && registry
    ? registerChatInjector(chatRegistryId, {
      sessionId: chatRegistryId,
      chatRegistryId,
      sendOwnerText: async (text, meta) => {
        if (!alive || stdinEnding() || handedOff) return { ok: false, reason: 'closed' };
        // A level respawn waits for a socket: a held message could be dropped by the detach reap.
        if (respawnTo !== null && (detached || ws.readyState !== ws.OPEN)) return { ok: false, reason: 'closed' };
        const { ref, body } = parseTelegramPrefix(text);
        if (ref !== meta.ref || !body.trim()) return { ok: false, reason: 'refused' };
        const echo = { ref, source: 'telegram' as const };
        if (mirrors?.size) mirrors.echo(body, null, echo);
        else if (!detached && ws.readyState === ws.OPEN) {
          try { ws.send(ownerEchoFrame(body, echo)); } catch { /* closing */ }
        }
        // `own` is what he typed or said on Telegram, as the hub cleaned it (C3); a card tap or a
        // run report carries none, so it writes no ledger line.
        const own = typeof meta.own === 'string' && meta.own.trim() ? meta.own : undefined;
        onWsMessage(serverBuiltFrame({ type: 'user', text, ...(own ? { own, ...(meta.ownVia === 'slack' ? { ownVia: 'slack' } : {}) } : {}) }, 'telegram-injector'));
        return { ok: true };
      },
      interrupt: () => { if (alive) onWsMessage(JSON.stringify({ type: 'interrupt' })); },
    })
    : () => { /* not a Super */ };
  /** Owner-proven card results on their way in (sahip-karti-yerinde K6), by text: the frame that
   *  carries one is marked `ownerReceipt` for the registry; each entry dies on its frame or its
   *  timeout (every store key needs a death). */
  /** The end of the agent's last words in this chat: what the owner's plain "evet" answers (slack/as-owner.ts). */
  let lastSaidTail = '';
  const ownerReceiptTurns = new Map<string, { mark: OwnerReceiptMark; resolve: (ok: boolean) => void; pause: () => void; rearm: () => void }>();
  // How the server writes ITS OWN turn into any live crew process, window or not (the owner's
  // Allow once, K3): the injector's path, the turn noted as the server's so it is never read as
  // his words (it clears no other wait).
  // A chat with no crew seat that the Super may still ADOPT while it runs (a hand-over or
  // `super adopt`) gets the handle too: it was spawned before it was a child, and without one its
  // card results (a Run's `[ran in chat]`) stayed held until a restart. Only server code that
  // already holds a child id reaches a handle, so a plain chat that is never adopted is untouched.
  const turnNotes = crewSeat ?? serverTurnNotes();
  const handleable = !!registry && (!!crewSeat || (!isSuper && !app && !scopedCard && !card && !isAssistant));
  const unregisterCrewHandle = handleable
    ? registerCrewHandle(chatRegistryId, {
      sendServerTurn: (text) => {
        if (!alive || stdinEnding() || handedOff || !text.trim()) return false;
        turnNotes.noteServerTurn(text);
        onWsMessage(serverBuiltFrame({ type: 'user', text }, 'crew-server-turn'));
        return true;
      },
      applySetting: (s) => {
        if (!alive || stdinEnding() || handedOff) return false;
        if ('model' in s) {
          // Crossing OpenRouter is a restart, never a live switch (the window refuses it too).
          if (!sanitizeModel(s.model) || isOpenRouterId(s.model) || isOpenRouterId(liveModel)) return false;
          onWsMessage(JSON.stringify({ type: 'setModel', model: s.model }));
          return true;
        }
        if (!sanitizeEffort(s.effort, { tool: bridgeTool ?? 'claude', model: liveModel })) return false;
        onWsMessage(JSON.stringify({ type: 'setEffort', effort: s.effort }));
        return true;
      },
      // An owner-proven card result (sahip-karti-yerinde K6): the same path, its frame marked
      // `ownerReceipt` for the registry (only the server sets that mark), resolved once the
      // registry has seen it (the card's wait closed by its id). A window's ack is never this.
      sendOwnerReceipt: (text, mark) => {
        if (!alive || stdinEnding() || handedOff || !text.trim()) return Promise.resolve(false);
        return new Promise<boolean>((resolve) => {
          // Its proof timer PAUSES while the frame sits in the D3 handoff hold (a held receipt is not
          // "not seen": the inbox would resend it) and re-arms when the hold releases it.
          const arm = (): ReturnType<typeof setTimeout> => {
            const t = setTimeout(() => { if (ownerReceiptTurns.get(text)?.resolve === settle) ownerReceiptTurns.delete(text); resolve(false); }, OWNER_RECEIPT_SEEN_MS);
            t.unref?.();
            return t;
          };
          let timer = arm();
          const settle = (ok: boolean): void => { clearTimeout(timer); resolve(ok); };
          ownerReceiptTurns.set(text, { mark, resolve: settle, pause: () => clearTimeout(timer), rearm: () => { clearTimeout(timer); timer = arm(); } });
          turnNotes.noteServerTurn(text);
          onWsMessage(serverBuiltFrame({ type: 'user', text }, 'owner-receipt'));
        });
      },
      sessionPath: () => crewSeat?.sessionPath() ?? null,
    })
    : () => { /* not a crew process */ };
  // An open request answered by the server (`super allow`/`super answer`, the owner's answer from
  // the phone, Telegram or the agenda, when no window answers): the window's own `answer` frame, so
  // the registry and the replay set settle the same way. EVERY registry chat, crew or not: a chat
  // the Super adopted was spawned before it was crew (chat-registry.ts `registerRequestAnswerer`).
  const unregisterRequestAnswerer = registry
    ? registerRequestAnswerer(chatRegistryId, (requestId, respond) => {
      if (!alive || handedOff) return false;
      const req = openRequest(outstandingAsks.get(requestId)?.line, requestId);
      const r = req ? respond(req) : null;
      if (!r) return false;
      onWsMessage(JSON.stringify({ type: 'answer', requestId, ...r }));
      return true;
    })
    : () => { /* not a registry chat */ };
  // The idle dev server sweep stops a server the way the window's Stop does (idle-dev-servers.ts).
  const unregisterBackgroundStopper = registry
    ? registerBackgroundStopper(chatRegistryId, (taskId) => {
      if (!alive || stdinEnding() || handedOff) return false;
      onWsMessage(JSON.stringify({ type: 'stopTask', taskId }));
      return true;
    })
    : () => { /* not a registry chat */ };
  // Live edge (K6): what is held for this crew child (a card result, a cut-off notice) goes in
  // now that its process runs; every turn end is an edge too (inbox.ts onChange).
  if (handleable) {
    const t = setTimeout(() => { void ownerCardLiveEdge(chatRegistryId).catch(() => undefined); }, 0);
    t.unref?.();
  }
  // The Assistant's inbox (delegations.ts) — attached once the switch chain it rides exists.
  let detachInbox = () => { /* not the Assistant */ };
  // ── Autonomy respawn (the Assistant only) ──
  // `respawnTo` is set when the owner's autonomy no longer matches what this process was
  // spawned with; the respawn runs at once when idle, else at the turn boundary, and any
  // owner message that arrives meanwhile is held for the successor (never written here).
  // `handedOff` = this process is being replaced in place: its exit must not end the socket.
  // A string key: the Assistant's new autonomy, or a member chat's new level argv.
  let respawnTo: string | null = null;
  let handedOff = false;
  const heldForSuccessor: Array<Buffer | string> = [];
  let observedConversation = '';
  // ── The owner-words ledger's view of this chat (C3) ──
  /** The chat kind, or null: the Assistant, a card, an app and a member's own chat keep no ledger. */
  /** This pane is a Super child, known at spawn (the delegate route writes the child into the
   *  super record only after the spawn): read by the ledger surface and the Eco ladder hint. */
  const superChildPane = !isSuper && (!!opts.leanMcp || [resumeId, sessionId].some((id) => !!id && isHandedOverChild(id)));
  const ledgerSurface = ownerLedgerSurface({
    mode, isAssistant, card: !!card, app: !!app, member: !!opts.agent, bridgeTool,
    superChild: superChildPane,
  });
  /** The project root whose brain this chat runs in, resolved; '' when it has none. */
  const ledgerVault = ((): string => {
    try { return existsSync(contextRoot) ? realPath(projectRoot) : ''; } catch { return ''; }
  })();
  /** Every id the server has for this chat (G1's `sameConversation`): the pin (also the tab id
   *  `tabSessionEnv` hands the child), the resumed or pinned session, the tool's mapped thread, the
   *  registry id and the session the last init named. Read per turn: `observedConversation` moves. */
  const ledgerKeys = (): string[] => [pinId, chatRegistryId, resumeTarget, freshPin, mappedId, observedConversation].filter((k): k is string => !!k);
  /** The project a lasting Slack word of his is kept for (slack/as-owner.ts); null with no brain. */
  const slackProject = ledgerVault ? scopeOfContextRoot(contextRoot) : null;
  /** The occasion (C3): the live session last observed, else the id pinned at spawn. A bridge
   *  pane's pin is the pane, never a session, so it is no fallback there. */
  const ledgerSession = (): string => observedConversation || resumeTarget || (bridgeTool ? '' : freshPin) || '';
  /** The model this chat's last init named, so a Super child's record is written once per change. */
  let notedChildModel = '';
  let unlistenAutonomy = () => { /* not the Assistant */ };
  let unlistenLevel = () => { /* not a member chat */ };

  // Liveness guard (mirrors agent-terminal.ts:1408's `if (!alive) return;`): a stale
  // answer/interrupt frame arriving after the child has exited must never throw on a
  // destroyed stdin stream.
  let alive = true;
  /**
   * How many turns are ACTUALLY running inside the CLI — a COUNTER, not a boolean.
   *
   * Incremented for every user frame written to the child's stdin, decremented on every
   * `result` the CLI answers with. `turnsInFlight > 0` is the honest answer to "is anything
   * running", and it is deliberately NOT the client's `busy` flag: `writeUser` sets that
   * optimistically before the server has decided anything, so a message auto-switch HOLDS
   * leaves the client believing a turn is in flight when none is — and the client's restart
   * gate waits for a turn boundary, so believing it would wait forever.
   *
   * WHY A COUNTER. A boolean cannot track two OVERLAPPING turns, and two are reachable
   * through ordinary UI: `setEffort` is delivered as its own user frame, written straight to
   * stdin OUTSIDE the `switchGate` chain, and the CLI answers it with a quick synthetic turn.
   * With one boolean, that fast `result` cleared the flag while a real message's turn was
   * still running — so a switch decision a moment later read "nothing running" and restarted
   * over live work, which is the exact failure this flag exists to prevent. Counting
   * correlates the number of turns rather than their identities, which is all the question
   * needs.
   *
   * Clamped at zero: a `result` we did not open a turn for must not drive it negative, which
   * would read as "less than nothing running" and mask a genuine turn afterwards.
   *
   * TWO PATHS CHECKED AND DELIBERATELY NOT COUNTED, so the next reader does not re-derive it:
   *   • A DEFERRED opening prompt writes nothing to stdin at all (`submitPrompt` is emptied
   *     when `deferPrompt` is set) — the UserPromptSubmit hook delivers it, so there is no
   *     turn here to count.
   *   • `interrupt` and `rewind`'s `interrupt_if_running` are CONTROL requests, not user
   *     frames: they never open a turn, and an abort that resolves via `control_response`
   *     WITHOUT a `result` leaves the count high. That is the SAFE direction — the client's
   *     gate is `move.turnInFlight && (busy || asking)`, so a high count merely defers to the
   *     client's own flag, i.e. the behaviour that shipped before this feature. The dangerous
   *     direction is a count that is too LOW while a turn runs, and every stdin write of a
   *     user frame increments.
   *
   * A MAIN `result` NOW SETS IT TO ZERO, NOT ONE LESS (measured on claude 2.1.301, 2026-10-16).
   * A user frame written mid-turn (a steer) is FOLDED into the running turn: two frames, one
   * `result`. Counting down left one turn owed forever after every steer, and a count that
   * never reaches zero is not the safe direction after all: the switch gate waits on it with the
   * held message keeping the client busy, the stall release only arms at zero, and an idle
   * interrupt answers with a bare `control_response` — so the pane read "Working…" for 69
   * minutes with Stop doing nothing (owner video, 2026-10-14). A frame the CLI did NOT fold
   * (a slash command, a frame raced against the `result`) runs as its own turn afterwards, and
   * every turn opens with `system:init` — which re-opens the count (see the frame reader). An
   * idle child emits no `init`, so that rule cannot open a turn that is not running.
   */
  let turnsInFlight = 0;
  /** When the running turn began (stamped at 0 -> 1): a task handoff record written at or after
   *  it was written in THIS turn, so its folded messages ride the continue prompt (D3 carry). */
  let turnStartedAt = 0;
  /**
   * D3 (super-cocuk-tasarruf): user frames written mid-turn while this pane's TASK handoff record
   * is pending. Written now, they would fold into the old conversation, or run as its own turn
   * after the result, and the `/clear` the rotation writes wipes them. Released ONCE at every turn
   * end ({@link releaseHandoffHeld}), through the same admission a fresh socket frame takes.
   */
  const handoffHeld: Array<{ raw: Buffer | string; text: string; source: OwnerTurnSource; superSent: boolean; fromMirror: boolean }> = [];
  /** Released frames not yet through the admission: a fresh frame meanwhile queues behind them. */
  let handoffReleasing = 0;
  /** The Super Agent only: a turn its inbox opened is running. An owner frame that arrives
   *  meanwhile is written AT ONCE and folded into it, like a steer in any chat (plan r4 D4). */
  let superEventTurnOpen = false;
  /** This bridge's own Super inbox id: its turn ends settle what IT carried, even while a second
   *  bridge under the same pin is the current one (inbox.ts `superTurnEnded`). */
  const superInboxId = randomUUID();
  /** Owner texts sent spoken (`voice: true`) not yet written to the CLI. */
  const spokenTexts = new Set<string>();
  /** Owner texts dictated and sent UNCHANGED (the frame's `voiceTake`), bound to this chat and
   *  not yet written to the CLI: text → the stored take. Dies with this handler, so a message
   *  resent after a performed account switch carries no take (a stated scope cut). */
  const voiceTakes = new Map<string, TakeRecord>();
  /** A message's voice chips, bound (`[Voice N: <ref>]`): one `<voice-take>` block each. */
  const voiceChipTakes = new Map<string, TakeRecord[]>();
  /** A spoken owner message was written and its turn's `result` has not come yet. */
  let voiceArmed = false;
  /** This process already handed its tab a name from the owner's words (once is enough). */
  let tabTitleOffered = false;
  /** The last owner text written (`lastSentText`) was spoken: a limit-refused resend keeps it. */
  let lastSentSpoken = false;
  /** The request id of the interrupt last written, so ITS `control_response` can be told apart
   *  from a model or mode switch's. */
  let interruptRequestId: string | null = null;
  /** The owner pressed Stop since the last main `result`: the turn that ends next was cut short,
   *  so nothing is fed back to the agent at its end (card-feedback.ts). Cleared at that `result`
   *  or, when an idle CLI sends none, when the interrupt settles. */
  let stopAskedThisTurn = false;
  /** Armed when the CLI acked an interrupt: if no `result` follows, nothing was running and the
   *  turn is closed here (`settleAfterInterrupt`). */
  let interruptSettleTimer: ReturnType<typeof setTimeout> | null = null;
  /** A Stop settled with no `result` (settleAfterInterrupt): a slow abort `result` arriving after
   *  it, with no turn in flight, is the same stopped turn's, never a natural end (owed.ts). */
  let stopSettledLate = false;
  /**
   * The last text WE handed to the CLI, kept so the post-hoc switch can resubmit the exact
   * turn the API refused. Without it a limit landing mid-turn can only be announced, and the
   * user still retypes — which is the friction this whole feature exists to remove.
   *
   * Overwritten per turn rather than queued: a rejection answers the turn in flight, and an
   * older one has already been answered. `/effort` and other synthetic frames deliberately
   * do NOT set it — resubmitting one after a switch would replay a setting, not a message.
   */
  let lastSentText: string | null = null;
  /** The Telegram refs written in the running turn: settled (store entry deleted) on its clean
   *  main `result`, kept on a limit or sign-in refusal so the resend still routes (E1). */
  const turnTelegramRefs = new Set<string>();
  /** A continue text the server writes for a refused turn keeps the Telegram ref the refused
   *  text carried, when the hub's store still honours it (E1). */
  const continueText = (base: string): string => continueWithTelegramRef(lastSentText, base, (ref) => telegramRefs.has(chatRegistryId, ref));
  /** Whether the main agent has answered since `lastSentText` went out. A refusal after that
   *  point cuts off WORK, not a request, so the switch resubmits `LIMIT_CONTINUE_TEXT` rather
   *  than replaying the request from the top. */
  let turnProgressed = false;
  /** This turn was refused for sign-in: its `result` must not clear the record. */
  let authFailedTurn = false;
  /** A limit refusal was read in this turn (any frame, a sub-agent's too): its main `result`
   *  must not rotate the pane — the turn did not run, and the pane is about to be switched.
   *  Reset only at the very end of the main result's handling, after that frame's own refusal
   *  was read (task super-agent-devrini-…). */
  let limitHitThisTurn = false;
  let interruptWatchdog: ReturnType<typeof setTimeout> | null = null;
  let interruptKillTimer: ReturnType<typeof setTimeout> | null = null;
  let lingerTimer: ReturnType<typeof setTimeout> | null = null;
  let lingerKillTimer: ReturnType<typeof setTimeout> | null = null;

  // The server's shutdown ends the child's whole process group (MCP servers, tool shells), not
  // only its leader: the group is what the desktop shell's signal to the server never reaches.
  const untrack = trackChild(() => signalGroup(child, 'SIGTERM'));
  const ownChatOver = bridgeTool ? null : noteOwnChatStart(contextRoot, [pinId, heldConversation]);
  // A write that loses a race with stdin's end is reported as an asynchronous 'error' event,
  // which `writeStdin`'s try/catch cannot see — and an unheard 'error' takes the whole server
  // down. The close handler already reports the child going away.
  child.stdin.on?.('error', () => { /* stdin ended under a write */ });

  /** Resolves once the child has exited (cutChild waits on it). */
  let markExited: () => void = () => { /* replaced below */ };
  const exited = new Promise<void>((r) => { markExited = r; });
  child.once('close', () => markExited());
  child.once('error', () => markExited());
  /** A cut's `close` must not wait on pipes: a daemon that left the group keeps them open after
   *  the child died, and only `close` runs the teardown that says it is gone. */
  let cutting = false;
  const dropPipes = (): void => { child.stdout.destroy?.(); child.stderr.destroy?.(); };
  child.once('exit', () => { if (cutting) dropPipes(); });
  /** Hands-free cut: the whole process group, SIGTERM then SIGKILL. The transcript stays, so
   *  the conversation is resumable exactly as after any other exit. */
  const cutChild = async (): Promise<void> => {
    if (!alive) return;
    cutting = true;
    if (child.exitCode != null || child.signalCode != null) dropPipes();
    if (child.pid) {
      // The whole group plus any descendant that left it; SIGKILL after the grace even when
      // the leader already exited; resolves once every one of them is gone (D22).
      await cutProcessGroups([child.pid], CUT_KILL_GRACE_MS);
    } else {
      signalGroup(child, 'SIGKILL');
    }
    await exited;
  };

  /**
   * The owning device was signed out (an incident: revoke-all, logout, a password change).
   *  • Mac: close the phone socket (4401) within the notification; a RUNNING turn is cut (an
   *    attacker cannot keep a turn going by disconnecting first: a detached child keeps its last
   *    holder as owner); an idle child just detaches, adoptable by the desktop.
   */
  let deviceRevoked = false;
  const revokeForDevice = (): void => {
    if (deviceRevoked) return;
    const tag = ownerDevice;
    if (tag?.store === 'mac' && turnsInFlight === 0) {
      ownerDevice = null;
      dropPhoneSocket('device signed out');
      return;
    }
    deviceRevoked = true;
    endOnSocketGone = true;
    try { ws.close(DEVICE_REVOKED_CLOSE, 'device signed out'); } catch { /* gone */ }
    void cutChild().catch(() => { /* already gone */ });
  };
  /** Return (planned): a phone-held session lets go — 4411 (the phone reloads into its off page), detach, nothing cut. */
  const releasePhone = (): boolean => {
    // A planned let-go: the turn a phone drove is no longer its own to answer for (nothing is cut).
    if (turnDevice?.store === 'mac') turnDevice = null;
    if (ownerDevice?.store !== 'mac') return false;
    ownerDevice = null;
    dropPhoneSocket('mac mode ended', MAC_CLOSE_MODE_ENDED);
    return true;
  };
  /** The phone let go of this chat: a card result held because it had the job open can wake it
   *  now (sahip-karti-yerinde K6 `held:phone`, its clearing edge). */
  const phoneLetGo = (): void => {
    if (!registry) return;
    const t = setTimeout(() => { void retryHeldOwnerCards('held:phone', { child: chatRegistryId }).catch(() => undefined); }, 0);
    t.unref?.();
  };
  /**
   * Let a phone socket go NOW: unbound from this child before the close is even sent, so a
   * client that never answers the close frame (a script, not a browser) cannot keep driving the
   * chat through the closing handshake (`ws` delivers frames until its 30 s close timeout).
   * The child detaches as on any dropped socket; the socket is terminated after 1 s.
   */
  function dropPhoneSocket(reason: string, code: number = DEVICE_REVOKED_CLOSE): void {
    const sock = ws;
    if (socketDevice.get(sock)?.store !== 'mac') return;
    sock.off('message', onSocketFrame);
    try { sock.close(code, reason); } catch { /* gone */ }
    // Only while it is still the holder: a close that fired synchronously already handed the
    // chat to a peer, and a second socket-gone would detach that new holder.
    if (ws === sock) onSocketGone();
    phoneLetGo();
    const t = setTimeout(() => { try { if (typeof sock.terminate === 'function') sock.terminate(); } catch { /* gone */ } }, 1000);
    t.unref?.();
  }
  /** The phone that drove the running turn was signed out while another screen holds the chat:
   *  the turn is cut all the same (the rule above), the holder just sees the chat end. */
  const revokeTurn = (): void => {
    if (deviceRevoked) return;
    if (turnsInFlight === 0) { turnDevice = null; return; }
    deviceRevoked = true;
    void cutChild().catch(() => { /* already gone */ });
  };
  const deviceSession = { device: () => ownerDevice, turnDevice: () => turnDevice, revoke: revokeForDevice, revokeTurn, releasePhone };
  armDeviceRevocation();
  deviceSessions.add(deviceSession);

  // ── Detach instead of dying with the socket (agent-chat-live.ts) ───────────────────
  // A pinned project chat survives a dropped socket: the child keeps stdin, and a client's
  // reattach adopts it. The Assistant (its socket is the relay's only channel) and an unpinned
  // session (nothing to reattach by) keep the old drain-on-close lifecycle.
  const live: LiveChatEntry | null = !isAssistant && pinId ? {
    conversationId: pinId,
    ...(isAccountTool(bridgeTool) ? { tool: bridgeTool } : {}),
    projectRoot,
    busy: false,
    turnStartedAt: null,
    lastTurnEndedAt: null,
    adopt: (next, how) => adoptSocket(next, how),
    holder: () => (alive && !detached && ws.readyState === ws.OPEN ? ws : null),
    ...(peers ? { peer: (sock: import('ws').WebSocket) => addPeer(sock) } : {}),
    supersede: () => supersedeLive(),
    cut: () => cutChild(),
    pid: child.pid,
    ...(isSuper ? {
      mirror: (sock: import('ws').WebSocket, device: DeviceTag) => addMirror(sock, device),
      mirrorRoom: (device: DeviceTag) => mirrors?.room(device) ?? false,
      mirrorFrame: (serialised: string) => { mirrors?.frame(serialised); },
      mirrorCount: () => mirrors?.size ?? 0,
    } : {
      watch: (sock: import('ws').WebSocket, device: DeviceTag) => addWatch(sock, device),
      watchRoom: (device: DeviceTag) => mirrors?.room(device) ?? true,
    }),
    closeMirrors: () => { mirrors?.closeAll(MIRROR_CLOSE_ENDED, isSuper ? 'super taken back' : 'child taken back'); },
    // Read at call time only (the timer is made further down this function).
    resumeArmed: () => resumeAtReset.armed(),
    // After every decision already queued on the gate (a refusal's own is queued in the frame
    // that carried it): a move owed, or one the server is performing.
    // A detached pane that cannot move yet (background work runs) is not moving: he is told.
    limitMoving: () => switchGate.then(() => serverMove !== null || (switchPending && (!detached || serverMovesSoon())), () => false),
  } : null;
  if (live) registerLiveChat(live);
  /** Another screen joins this chat beside its holder (a passive open that found the holder
   *  alive, or the holder an explicit open replaced). It is told the turn state like a reattach
   *  (and replays what it missed from chat-history), and the questions still open. */
  function addPeer(sock: import('ws').WebSocket): boolean {
    if (!peers || !alive || handedOff || lingerTimer || lingerKillTimer || deviceRevoked) return false;
    if (!peers.add(sock)) return false;
    tellSocket(sock, ANSWERS_SAID);
    try {
      sock.send(JSON.stringify({ type: '_meta', subtype: 'reattached', adopted: true, busy: turnsInFlight > 0 }));
      if (activeAccountId) sock.send(JSON.stringify({ type: '_meta', subtype: 'account_active', accountId: activeAccountId }));
      if (registry) sock.send(JSON.stringify({ type: '_meta', ...cardsFrame() }));
      // A Super Agent's prompts are the window's (its bridge): a peer of it only talks.
      if (!isSuper) for (const { line } of outstandingAsks.values()) sock.send(line);
    } catch { /* gone */ }
    return true;
  }
  /** A frame from a peer screen. Its first DRIVING frame (a message, an answer, a stop…) makes
   *  it the holder and the screen it replaces stays on as a peer; anything else it sends on its
   *  own (visibility, focus) never moves the chat. A Super Agent's peer only talks: its words go
   *  in where they are, the window keeps the bridge. */
  function onPeerFrame(sock: import('ws').WebSocket, frame: Buffer | string): void {
    if (!alive || !peers) return;
    const tag = socketDevice.get(sock);
    if (tag && !deviceStillValid(tag)) { peers.close(DEVICE_REVOKED_CLOSE, 'device signed out', (s2) => s2 === sock); return; }
    // A Super child now (its project was handed over): a phone only watches it.
    if (tag && pinId && isHandedOverChild(pinId)) { peers.close(MAC_CLOSE_HANDED_OVER, 'handed_over', (s2) => s2 === sock); return; }
    if (answerAppPing(sock, frame) || saidBefore(sock, frame)) return;
    const raw = plainSay(frame);
    const kind = drivingFrameType(raw);
    if (kind === null) {
      try {
        const o = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf-8')) as { type?: unknown; visible?: unknown; respawn?: unknown };
        if (o?.type === 'visibility') socketVisible.set(sock, o.visible === true);
        // This screen restarts the conversation in place (an account, mode or Resume change): it
        // takes the chat first, so its goodbye ends this process and every other screen lands on
        // the successor (never the old process left running under the old settings).
        else if (o?.type === 'end' && o.respawn === true && adoptSocket(sock, 'promote')) onSocketFrame(raw);
      } catch { /* not a frame */ }
      return;
    }
    if (isSuper) {
      if (kind !== 'user') return;
      const text = mirrorOwnerText(raw);
      if (text === null) return;
      const echo = ownerEchoFrame(text);
      if (!detached && ws.readyState === ws.OPEN) { try { ws.send(echo); } catch { /* closing */ } }
      peers.send(echo, sock);
      mirrors?.echo(text, sock);
      onWsMessage(raw);
      return;
    }
    // An answer to a card is no screen taking the lead (a screen can answer on its own: "always
    // allow" in two tabs): it goes in only while that question is still open, and never moves the
    // chat. A second answer to one question (both screens, or a card already answered elsewhere)
    // is dropped.
    if (kind === 'answer') {
      let rid: unknown;
      try { rid = (JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf-8')) as { requestId?: unknown }).requestId; } catch { return; }
      if (typeof rid === 'string' && outstandingAsks.has(rid)) { peerAnswering = true; try { onWsMessage(raw); } finally { peerAnswering = false; } }
      return;
    }
    // The process is restarting in place: the words wait for its successor, as the holder's do.
    if (handedOff && kind === 'user') { holdForSuccessor(raw); return; }
    if (!adoptSocket(sock, 'promote')) return;
    onSocketFrame(raw);
  }
  /** A phone joins this Super Agent beside its holder. It reads the turn state like a reattach
   *  (and replays what it missed from chat-history); the window's prompts are not its own. */
  function addMirror(sock: import('ws').WebSocket, device: DeviceTag): boolean {
    if (!mirrors || !alive || handedOff || lingerTimer || lingerKillTimer) return false;
    const set = mirrors;
    if (!set.add(sock, device)) return false;
    tellSocket(sock, ANSWERS_SAID);
    try { sock.send(JSON.stringify({ type: '_meta', subtype: 'reattached', adopted: true, busy: turnsInFlight > 0 })); } catch { /* gone */ }
    // The next push tells every mirror in full (this one included), and a digest sent from here
    // on makes the snapshot below stale.
    digestKeys.delete(pinId);
    stageKeys.delete(pinId);
    const joinedAt = ++digestClock;
    // The pictures on the Mac's stage right now, once: the phone has no stage, and an image card
    // opened before it joined would otherwise never reach it (D2). And the agenda as it stands.
    // Best-effort and async — a missing or unreadable super record just means neither.
    void readSuperState(contextRoot, superSanitizeOpts())
      .then((st) => {
        if (!set.has(sock) || sock.readyState !== sock.OPEN) return;
        const frame = stageMediaFrame(stageImageItems(st), true);
        if (frame) sock.send(frame);
        if ((digestSeq.get(pinId) ?? 0) < joinedAt) sock.send(superDigestFrame(superDigestFor(contextRoot, st)));
      })
      .catch(() => { /* no record, no strip */ });
    return true;
  }
  /**
   * A remote screen WATCHES this chat, a Super child while its project is handed over: a
   * read-only mirror (no inbound handler at all), made on the first watch and joined to the
   * registry Return and revocation walk. It reads the turn state like a reattach and is told it
   * only watches; no stage pictures, no agenda (those are the Super's).
   */
  function addWatch(sock: import('ws').WebSocket, device: DeviceTag): boolean {
    if (isSuper || !alive || handedOff || lingerTimer || lingerKillTimer || !pinId || !isHandedOverChild(pinId)) return false;
    if (!mirrors) {
      mirrors = new MirrorSet<DeviceTag>({
        valid: deviceStillValid,
        readOnly: true,
        holder: () => (alive && !detached && ws.readyState === ws.OPEN ? ws : null),
        key: (d) => d.idHash,
      });
      superMirrorSets.add(mirrors);
    }
    if (!mirrors.add(sock, device)) return false;
    try { sock.send(JSON.stringify({ type: '_meta', subtype: 'reattached', adopted: true, busy: turnsInFlight > 0, watchOnly: true })); } catch { /* gone */ }
    return true;
  }
  /** No socket right now; the reap timers below decide how long that may last. */
  let detached = false;
  let detachedAt = 0;
  /** Since when a detached child has been busy without a break: the busy cap's start. A detached
   *  Super takes new event turns (owner 2026-11-22), so the cap counts one busy run, never the
   *  time since its socket went. */
  let detachBusyFrom = 0;
  /** A detached child's reap was held for an open card: its busy run starts again at the answer. */
  let waitingOnAnswer = false;
  /** The next socket-gone ends the child instead of detaching it: the client said goodbye
   *  (`end`, a closed tab). A respawn's supersede is counted apart (`pendingSupersedes`). */
  let endOnSocketGone = false;
  /** The goodbye was a respawn in place (`{type:'end', respawn:true}`): the next socket-gone drains
   *  even with a peer open, never handing the old process to it. */
  let endForRespawn = false;
  /** Opens of this conversation that superseded it and were not refused. While any is
   *  counted the next socket-gone drains; a refused open withdraws its own (`supersedeLive`). */
  let pendingSupersedes = 0;
  let detachIdleTimer: ReturnType<typeof setTimeout> | null = null;
  let detachCapTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  /** Permission/question prompts the CLI is still waiting on, as the raw lines it printed. A
   *  prompt printed while detached reached no socket, so an adopting socket is handed them
   *  again — otherwise the turn would wait forever on a card nobody can see. A prompt leaves on
   *  its answer, a `control_cancel_request`, or a tool_result for its `tool_use_id` (the CLI
   *  rejected it itself, e.g. on a closed stream): a replayed dead card is a ghost "asking". */
  const outstandingAsks = new Map<string, { line: string; toolUseId?: string; tool: string }>();
  /** The ONE truth of what this chat asks, told to the window every time a request leaves it,
   *  whoever settled it (the server's own answer for a background window, another socket, the
   *  CLI's tool_result or cancel, a turn end or a Stop). A window only ever drops a card on its
   *  own answer or a cancel otherwise, so a request settled anywhere else stayed drawn: the tab
   *  read "asking", held the Super's sends "until the first opening" and refused `super end`
   *  (owner 2026-11-22, four children). Assigned once `sendMeta` exists. */
  let tellOpenRequests = (): void => { /* no socket yet */ };
  /** A detached child's reap follows its open cards (`armDetachReap`, a no-op while attached). */
  const asksChanged = (): void => { armDetachReap(); };
  const dropAsk = (requestId: string): void => {
    if (outstandingAsks.delete(requestId)) { tellOpenRequests(); asksChanged(); }
  };
  /** A turn end or a Stop: nothing is open any more. Told even when nothing was held here, so
   *  a card the window kept from an earlier miss goes at the next turn end. */
  const dropAllAsks = (): void => {
    const had = outstandingAsks.size > 0;
    outstandingAsks.clear();
    tellOpenRequests();
    if (had) asksChanged();
  };

  // ── Parking under load (chat-park.ts) ───────────────────────────────────────────────
  // A pinned project chat (not the Assistant, not a whiteboard card) can be parked by the
  // load sweep or `super end`: a `park` frame down THIS socket, answered by the window.
  const spawnedAt = Date.now();
  /** The CLI's running background roster (`system:background_tasks_changed`): shells and agents
   *  a park would kill. */
  let backgroundTasks = 0;
  /** Of that roster, the background AGENTS: an end (`super end`) waits for them, it closes shells. */
  let backgroundAgents = 0;
  /**
   * An owed account switch the SERVER performs, because no window is here to restart the pane
   * (a closed window, a Super the server started for Telegram): the account it moves to and the
   * owner texts held for it are read when the successor starts. Null while none runs.
   *
   * Until 2026-11-25 only a window performed the restart; a detached pane announced the switch to
   * nobody, its stall clock never ran (it waits for a socket), and every event turn and Telegram
   * message went on into the account that refused: ten minutes of "You've hit your weekly limit"
   * on the owner's phone while the second account sat idle.
   */
  let serverMove: { accountId: string } | null = null;
  /** This pane is one the server can move on its own: a pinned Claude chat (not an app's, not a
   *  bridge tool's, whose accounts move by their own path, not the Assistant's). */
  const serverMoves = !!live && !app && !bridgeTool && !isAssistant;
  /** The window's last `focus` frame: the owner looked at or typed in this tab. */
  let focusedAt = 0;
  let parkAsk: { id: string; settle: (o: ParkOutcome) => void; promise: Promise<ParkOutcome> } | null = null;
  /** The park asked of the window is an END (`super end`, retire): its exit is no park (K2). */
  let parkEnding = false;
  /** Why it was asked (`machine-hard`, `super-done`...): the Super hears it with the exit. */
  let parkReason = '';
  const PARK_REFUSALS: readonly ParkOutcome[] = ['busy', 'asking', 'background', 'queued', 'focused'];
  const parkThis = (reason: string, opts: ParkOptions = {}): Promise<ParkOutcome> => {
    if (!alive || lingerTimer || lingerKillTimer) return Promise.resolve('already');
    if (parkAsk) return parkAsk.promise;
    // No socket (the window closed, the phone slept): nobody to ask, the process just ends.
    // The park is recorded BEFORE it drains (sahip-karti-yerinde K2): its exit reads `parked`,
    // never `gone`, while a card waits on the owner. An end is no park.
    if (detached || ws.readyState !== ws.OPEN) {
      if (!opts.end && registry) noteChildParking(chatRegistryId, { reason, step: heavyStepLeft(getChat(chatRegistryId)) });
      unregisterPark(); drain(opts.end ? 'end' : `park:${reason}`); return Promise.resolve('drained');
    }
    parkEnding = opts.end === true;
    parkReason = reason;
    const id = randomUUID();
    let settle!: (o: ParkOutcome) => void;
    const promise = new Promise<ParkOutcome>((res) => { settle = res; });
    const timer = setTimeout(() => { if (parkAsk?.id === id) { parkAsk = null; settle(endUnanswered(reason, opts)); } }, PARK_ANSWER_MS);
    timer.unref?.();
    parkAsk = { id, promise, settle: (o) => { clearTimeout(timer); parkAsk = null; settle(o); } };
    try { ws.send(JSON.stringify({ type: '_meta', subtype: 'park', id, reason, focusGraceMs: parkFocusGraceMs(), ...(opts.end ? { end: true } : {}), ...(opts.force ? { force: true } : {}), ...(opts.overShells ? { overShells: true } : {}) })); }
    catch { parkAsk.settle(endUnanswered(reason, opts)); }
    return promise;
  };
  /**
   * The window never answered a park frame. A socket the server sees OPEN is no proof a window
   * reads it: the browser answers pings below the page, so a socket the page abandoned without
   * closing (field 2026-12-04: two idle Super children after a context handoff, `super end`
   * failing `no_answer` all night while their processes ran on) keeps the child bound to a peer
   * that never replies. A plain park (the load sweep) stays `no_answer`: nothing is lost by
   * keeping the tab. An END (`super end`, retire, succession) of a child this side knows idle
   * ends without the window: the process drains like a socket-less end and the ended record is
   * written; a tab of it, if any, stays showing the exit. A turn, a question, background work or a recent
   * focus frame still keep it (a forced end only the turn's own `force` overrides).
   */
  const endUnanswered = (reason: string, opts: ParkOptions): ParkOutcome => {
    if (!opts.end || !alive || lingerTimer || lingerKillTimer) return 'no_answer';
    if (!opts.force) {
      if (turnsInFlight > 0 || outstandingAsks.size > 0 || backgroundTasks > 0) return 'no_answer';
      if (registry && getChat(chatRegistryId)?.status === 'asking') return 'no_answer';
      if (focusedAt > 0 && Date.now() - focusedAt < parkFocusGraceMs()) return 'no_answer';
    }
    if (registry) appendOpenLog('park_unanswered_end', { session: chatRegistryId.slice(0, 8), reason, force: opts.force === true, socket: ws.readyState });
    unregisterPark();
    drain('end');
    return 'drained';
  };
  /** The window answered a park frame. Parked: the tab is dormant and its socket is closing;
   *  that close ends the child (never a detach), and a socket that lingers is drained anyway. */
  const onParkResult = (r: { id?: unknown; ok?: unknown; error?: unknown }): void => {
    if (!parkAsk || r.id !== parkAsk.id) return;
    if (r.ok === true) {
      // Parked (not ended): recorded before the close that ends the process (K2).
      if (!parkEnding && registry) noteChildParking(chatRegistryId, { reason: parkReason, step: heavyStepLeft(getChat(chatRegistryId)) });
      endOnSocketGone = true;
      unregisterPark();
      const t = setTimeout(() => { if (alive && !detached) drain('parked'); }, 5_000);
      t.unref?.();
      parkAsk.settle('parked');
      return;
    }
    const e = typeof r.error === 'string' ? r.error as ParkOutcome : 'refused';
    parkAsk.settle(PARK_REFUSALS.includes(e) ? e : 'refused');
  };
  const unregisterPark = live && !card ? registerParkable({
    id: live.conversationId,
    kind: 'chat',
    projectRoot,
    pid: child.pid,
    exempt: () => (isSuper ? 'super' : ownerDevice?.store === 'mac' ? 'phone' : null),
    busy: () => turnsInFlight > 0,
    asking: () => outstandingAsks.size > 0 || (registry ? getChat(chatRegistryId)?.status === 'asking' : false),
    // An owner CARD waits on the owner (sahip-karti-yerinde K3): the registry's open card waits,
    // or the Super record's open card item (a resumed child before its wait is re-adopted).
    ownerWait: () => !!registry && ((getChat(chatRegistryId)?.ownerWaits ?? []).some((w) => isOwnerCardKind(w.kind)) || childHasOpenCard(chatRegistryId)),
    // A Super child's park reads the count the Super reads (owner 2026-12-03, AC7): a shell it
    // stopped, a silent job and a follow never keep a finished child alive. Any other chat (the
    // owner's own) keeps the CLI's raw roster: a quiet long job of his is never parked over (review
    // r2). The raw roster also stays the guard of the detached reap and the account move (`quiet()`).
    backgroundTasks: () => (registry && isSuperChild(chatRegistryId) ? parkBackgroundCount(getChat(chatRegistryId), backgroundTasks) : backgroundTasks),
    backgroundAgents: () => backgroundAgents,
    // A Super child waiting on a heavy step is at work, however silent its shell (field 2026-12-24).
    ...(registry ? { heavy: {
      open: () => (isSuperChild(chatRegistryId) ? backgroundTasks : 0),
      waiting: () => isSuperChild(chatRegistryId) && backgroundTasks > 0 && heavyStepOf(getChat(chatRegistryId)) !== null,
      note: (step) => noteHeavyStep(chatRegistryId, step),
      besides: () => workBesidesStep(getChat(chatRegistryId), backgroundTasks),
    } } : {}),
    idleSince: () => Math.max(spawnedAt, live.lastTurnEndedAt ?? 0),
    focusedAt: () => focusedAt,
    transcriptPath: () => liveTranscriptPath(contextRoot, live.conversationId),
    // A Claude conversation with no transcript yet never got its first turn written: never parked
    // (chat-park.ts). Claude only: a bridged tool's conversation id need not name its transcript.
    ...(bridgeTool ? {} : { unstarted: () => liveTranscriptPath(contextRoot, live.conversationId) === null }),
    park: parkThis,
  }) : () => { /* never parked */ };
  /** The context handoff in progress (or the last one), drawn live by the chat as a staged
   *  card — see handoff-progress.ts. Replayed to an adopting socket like `outstandingAsks`. */
  let handoffRun: HandoffRun | null = null;
  /** The main chain's context as of its latest assistant frame — the handoff's "before" when
   *  the record itself did not carry one. */
  let lastMainContext = 0;
  /** The main agent's words this turn, read for cards the chat skipped (card-feedback.ts). */
  // A Super chat's turn end also reads what the phone held of its text (owner-text-gate.ts).
  const cardFeedback = new CardFeedbackTracker(isSuper ? { lang: () => superKnownLanguage(chatRegistryId), isOwnerProse, undelivered: () => takeUndelivered(chatRegistryId), quiet: () => superTurnQuiet(chatRegistryId), recap: () => !!superTurnMark(chatRegistryId).recap } : null);
  // What of its answers did not reach him (undelivered.ts) is said at the turn's end above; a
  // failure noted while the Super is idle (a voice fails seconds after the turn ended) is said at
  // once, as the same hidden turn. Busy or about to hand over: the next turn's end says it.
  const unlistenUndelivered = isSuper && registry ? onUndelivered((sid) => {
    if (sid !== chatRegistryId || !alive || stdinEnding() || handedOff || turnsInFlight > 0 || respawnTo !== null) return;
    if (switchPending || heldTexts.length || (handoffRun && handoffRun.stage !== 'done' && handoffRun.stage !== 'failed')) return;
    const note = feedbackTurn([undeliveredNote(takeUndelivered(chatRegistryId))]);
    if (!note) return;
    openTurn();
    // Marked only once it is really written: a failed write leaves the next real turn judged.
    if (writeStdin({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: withOwnerLanguage(note, superKnownLanguage(chatRegistryId)) }] } })) cardFeedback.noteFeedbackWritten();
    else closeTurn();
  }) : () => { /* not a Super */ };
  const setHandoffRun = (next: HandoffRun | null): void => {
    if (!next) return;
    handoffRun = next;
    sendMeta(handoffProgressFrame(next));
  };

  /** A turn edge — the ONLY place the live entry's activity fields move (see the contract in
   *  agent-chat-live.ts: sockets, pings and replays never touch them). */
  const openTurn = (): void => {
    if (turnsInFlight === 0) turnStartedAt = Date.now();
    turnsInFlight += 1;
    if (ownerDevice?.store === 'mac') turnDevice = ownerDevice;
    stopSettledLate = false;
    if (live) markTurnStarted(live);
    armDetachReap();
  };
  /** A main `result`: the CLI has answered every user frame written before it, folded steers
   *  included (see `turnsInFlight`). */
  const closeTurn = (stopped = false): void => {
    turnsInFlight = 0;
    turnDevice = null;
    dropAllAsks();
    // Every frame written before this result is answered by it (the CLI folds them in one turn).
    if (voiceArmed) { voiceArmed = false; sendMeta({ subtype: 'voice_turn_end' }); }
    if (live) markTurnEnded(live);
    // A restart owed since mid-turn may go now: say so with `turnInFlight: false`.
    reannounceSwitch();
    armDetachReap();
    // The Super Agent's event turn is over (an owner message steered into it was answered in
    // the same `result`); the queue's next batch may go now (D7).
    if (superEventTurnOpen) superEventTurnOpen = false;
    // One end per turn; a Stop says so (an owed decision is never made on it).
    if (isSuper) setImmediate(() => superTurnEnded(chatRegistryId, { stopped, inboxId: superInboxId }));
  };
  /**
   * The CLI acked an interrupt and no `result` followed: nothing was running, or what was
   * running ended without saying so. Stop must still stop, so the turn is closed HERE and the
   * client is told it is idle — without this an idle ack left a pane "Working…" with a Stop
   * that could no longer reach anything.
   */
  const settleAfterInterrupt = (): void => {
    interruptSettleTimer = null;
    // Taken BEFORE it is cleared: this end is a Stop (owed.ts decides nothing on it).
    const stopped = stopAskedThisTurn;
    stopAskedThisTurn = false;
    if (!alive) return;
    // Every chat: a running turn is stamped ended and interrupted, the flag never kept set.
    registry?.stopSettled();
    // Stop with no `result`: a "New session" turn never rotates now, and a rotation that will
    // never see its continue result stops holding the Super Agent's inbox (fresh-session.ts).
    if (isSuper) {
      clearFresh(chatRegistryId);
      if (handoffRun && handoffRun.stage !== 'done' && handoffRun.stage !== 'failed') setHandoffRun(failHandoffRun(handoffRun, 'stopped'));
      stopRotating(chatRegistryId);
    }
    // The registry dropped every request on this Stop (stopSettled): so does the replay set, or
    // `super end` reads a request nobody can see or answer any more.
    if (turnsInFlight === 0) dropAllAsks();
    if (turnsInFlight > 0) closeTurn(stopped);
    // No turn in flight: still one end, marked stopped (a Stop is one end, never two).
    else if (isSuper && stopped) setImmediate(() => superTurnEnded(chatRegistryId, { stopped: true, inboxId: superInboxId }));
    stopSettledLate = true;
    sendMeta({ subtype: 'turn_state', busy: false });
    // D3: a Stop the CLI acked with no result is a turn end too. (A late abort `result` after
    // this settle can be read as a released frame's: today's race, accepted.)
    releaseHandoffHeld();
  };

  // Auto-submit the (non-deferred) initial prompt as the first stdin frame — see the
  // deferred-prompt note above for why this must NOT wait for `system:init`.
  if (submitPrompt) {
    try {
      // A server-submitted opening prompt is a REAL turn, so it must set `turnInFlight` like
      // every other user frame — otherwise a switch decision arriving during it would read
      // "nothing running" and restart over live work.
      openTurn();
      // A refused opening prompt is the worst one to lose: the user never typed it into a
      // composer they could scroll back to.
      lastSentText = submitPrompt;
      lastSentSpoken = false;
      turnProgressed = false;
      registry?.userSent(submitPrompt);
      child.stdin.write(JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: submitPrompt }] },
      }) + '\n');
    } catch { /* child died at spawn — the close handler reports it */ }
  }

  const clearInterruptTimers = () => {
    if (interruptWatchdog) { clearTimeout(interruptWatchdog); interruptWatchdog = null; }
    if (interruptKillTimer) { clearTimeout(interruptKillTimer); interruptKillTimer = null; }
  };

  const clearLingerTimers = () => {
    if (lingerTimer) { clearTimeout(lingerTimer); lingerTimer = null; }
    if (lingerKillTimer) { clearTimeout(lingerKillTimer); lingerKillTimer = null; }
  };

  /** Write one NDJSON line to claude's stdin, guarded by `alive` + a try/catch — a write
   *  raced against child exit must never throw and crash the upgrade handler. */
  const writeStdin = (obj: unknown): boolean => {
    if (!alive) return false;
    try { child.stdin.write(JSON.stringify(obj) + '\n'); return true; }
    catch { return false; /* stream torn down between the alive check and the write — best-effort */ }
  };

  /** This child's MCP control channel (task mcp-management): `mcp_status`, `mcp_authenticate`,
   *  `mcp_reconnect`. Its replies are consumed by the stdout loop, never relayed. */
  const mcpControl = new McpControl((frame) => writeStdin(frame));

  // ── MCP live status (task mcp-management) ─────────────────────────────────────────────
  // Read from THIS child (`mcp_status`), redacted, then: pushed to the socket, written to the
  // tab's health file (the hook's source; pinned chats only), and recorded in the account's
  // status cache. Polled at spawn until nothing is still connecting (20 s), after each turn,
  // and while a sign-in is in flight. None for a scoped card (it has no MCP).
  const mcpTab = !isAssistant && !card && pinId && idArg.length ? pinId : '';
  const mcpAccount = activeAccountId || (listClaudeAccounts().length ? '' : 'default');
  let mcpLast: McpLiveServer[] | null = null;
  let mcpLastAt = 0;
  let mcpSettleTimer: ReturnType<typeof setTimeout> | null = null;
  let mcpTurnTimer: ReturnType<typeof setTimeout> | null = null;
  /** One reading once the CLI's connector-list retries are over, so an outage line reaches the
   *  next prompt without waiting for a turn to end. */
  let mcpListTimer: ReturnType<typeof setTimeout> | null = null;
  let mcpConnecting: string | null = null;
  /** A turn ended: the next settled reading checks the Super's MCP set against the project's. */
  let mcpDriftDue = false;
  /** Connectors this process restarts for; its successor never restarts for them again. */
  const mcpFollowedNow: string[] = [];
  /** `apiKeySource` from this child's `system:init` (`none` on a claude.ai sign-in): an API key
   *  takes precedence over the sign-in and no claude.ai connector loads (CLI 2.1.323). */
  let chatApiKeySource = '';
  /** A chat that carries the account's claude.ai connectors: not a narrowed child (the first
   *  read), an app's own assistant, a scoped card or a bridge tool. A Super child does. */
  const mcpCarriesConnectors = !narrowMcp && !app?.own && !scopedCard && !bridgeTool;
  /**
   * The tab's health file, the hook's only source. Beyond the rows: the account's connectors this
   * chat does not carry (owner 2026-11-13, claude.ai's outage), so the hook says why, never a bare
   * "no connection". A cause the env or init proves it says at once; "claude.ai did not answer"
   * only once this child's init was seen (its `apiKeySource` known) and the CLI's own list retries
   * are over. Called on every reading and again on init (init arrives after the first stdin frame).
   */
  const mcpWriteHealth = (servers: McpLiveServer[]): void => {
    if (!mcpTab) return;
    let unloaded: string[] = [];
    let unloadedFresh: string[] = [];
    if (mcpCarriesConnectors && mcpAccount) {
      try {
        const cells = readStatusCache()[mcpAccount]?.cells;
        unloaded = unloadedConnectors(servers, cells, Date.now(), null);
        unloadedFresh = unloadedConnectors(servers, cells);
      } catch { /* unknown: says nothing */ }
    }
    writeMcpHealth(contextRoot, mcpTab, servers, Date.now(), {
      unloaded, unloadedFresh, apiKeySource: chatApiKeySource,
      listSettled: chatApiKeySource !== '' && connectorListSettled(mcpSpawnedAt),
    });
  };
  const mcpPublish = (servers: McpLiveServer[]): void => {
    mcpLast = servers;
    mcpLastAt = Date.now();
    sendMeta({ subtype: 'mcp_status', servers, at: mcpLastAt });
    if (mcpDriftDue) followMcpDrift(servers);
    mcpWriteHealth(servers);
    // A narrowed child sees only its subset: not the account's truth, so it writes no cell. Nor does a
    // Codex or Antigravity chat: the cache is Claude's account's.
    if (mcpAccount && !narrowMcp && !app?.own && !bridgeTool) {
      try { writeStatusCache(mcpAccount, servers, redactContextFor(projectRoot)); } catch { /* shown anyway */ }
    }
  };
  const mcpPoll = async (): Promise<McpLiveServer[] | null> => {
    if (!alive || scopedCard) return null;
    try {
      const raw = await mcpControl.status();
      const servers = redactStatus(raw, redactContextFor(projectRoot));
      // Where each claude.ai connector lives, for a lean child's allowlist (mcp-connectors.ts):
      // only a chat that carries the account's whole connector list, as the status cache.
      if (mcpAccount && !narrowMcp && !app?.own && !bridgeTool && !scopedCard) {
        try { recordConnectorUrls(mcpAccount, raw); } catch { /* the last list stays */ }
      }
      if (alive) mcpPublish(servers);
      return servers;
    } catch { return null; }
  };
  /** Poll every 2 s until nothing is `pending`, for at most `windowMs`. One loop at a time. */
  const mcpSettle = (windowMs = 20_000): void => {
    if (scopedCard) return;
    if (mcpSettleTimer) clearTimeout(mcpSettleTimer);
    const until = Date.now() + windowMs;
    const tick = async () => {
      mcpSettleTimer = null;
      const servers = await mcpPoll();
      if (!alive) return;
      if ((!servers || servers.some((x) => x.status === 'pending')) && Date.now() < until) mcpSettleTimer = setTimeout(() => { void tick(); }, 2000);
    };
    void tick();
  };
  if (mcpTab && mcpCarriesConnectors) {
    mcpListTimer = setTimeout(() => { mcpListTimer = null; void mcpPoll(); }, Math.max(0, mcpSpawnedAt + connectorListSettleMs() - Date.now()) + 1000);
    mcpListTimer.unref?.();
  }
  // This process in the MCP session registry (mcp-renew.ts): its account, the servers it loaded,
  // and what to do when its account's sign-in for one of them changes under it (a sign-in run
  // elsewhere spread to this account): it read its tokens at startup, so it restarts in place, on
  // the MCP grant's path (same conversation, never mid-turn or under background work). A `run`
  // card it posts takes this account's env from here.
  const unregisterMcpSession = registerMcpSession({
    id: chatRegistryId,
    accountId: mcpAccount,
    configDir: isRealHomeAccount ? null : accountConfigDir,
    env: accountEnv,
    carries: (n) => !bridgeTool && !scopedCard && (spawnedMcp.includes(n) || mcpGranted.includes(n) || !!mcpLast?.some((s) => s.name === n)),
    renewed: (n) => {
      if (!alive || handedOff) return;
      console.info(`[chat] ${chatRegistryId.slice(0, 8)}: restarting in place, its account's ${n} sign-in changed`);
      mcpGrantPending = true;
      armMcpGrant();
    },
  });
  const mcpStop = (): void => {
    unregisterMcpSession();
    if (mcpListTimer) { clearTimeout(mcpListTimer); mcpListTimer = null; }
    if (mcpSettleTimer) { clearTimeout(mcpSettleTimer); mcpSettleTimer = null; }
    if (mcpTurnTimer) { clearTimeout(mcpTurnTimer); mcpTurnTimer = null; }
    mcpConnecting = null;
    if (mcpTab) removeMcpHealth(contextRoot, mcpTab);
  };
  /** A sign-in through this child's own CLI: the browser URL it waits on, then its status every
   *  3 s for 5 min; one `mcp_reconnect` at the end, then `timeout`. One at a time per chat. */
  const mcpConnect = async (name: string): Promise<void> => {
    if (mcpConnecting) { sendMeta({ subtype: 'mcp_connect', name, state: 'busy' }); return; }
    // Codex and Antigravity sign in to no server from a chat (a server that wants it stays out of
    // their session): the card hears the session's own answer at once, never a 5-minute wait.
    if (bridgeTool) {
      const servers = await mcpPoll();
      sendMeta({ subtype: 'mcp_connect', name, state: servers?.find((x) => x.name === name)?.status === 'connected' ? 'connected' : 'failed' });
      return;
    }
    mcpConnecting = name;
    sendMeta({ subtype: 'mcp_connect', name, state: 'opening' });
    try {
      let authUrl: unknown = null;
      try { authUrl = (await mcpControl.request('mcp_authenticate', { serverName: name })).authUrl; } catch { authUrl = null; }
      const host = isSafeAuthUrl(authUrl);
      // Only the desktop window opens it: a socket a phone took over meanwhile gets no URL.
      if (host && mcpSocketAllowed(ws)) sendMeta({ subtype: 'mcp_auth_url', name, url: String(authUrl), host });
      sendMeta({ subtype: 'mcp_connect', name, state: 'waiting' });
      const deadline = Date.now() + MCP_CONNECT_WINDOW_MS;
      let reconnected = false;
      while (alive && mcpConnecting === name) {
        await new Promise((r) => setTimeout(r, MCP_CONNECT_POLL_MS));
        const servers = await mcpPoll();
        if (servers?.find((x) => x.name === name)?.status === 'connected') {
          // The CLI's "connected" is its own view of a stored token: the server decides, and the
          // sign-in goes to every account (a refused one reads failed, never a false Connected).
          let state: 'connected' | 'failed' = 'connected';
          if (mcpAccount) {
            try { state = (await signInFollowUp({ name, from: mcpAccount, except: chatRegistryId, projectRoot })()).state; } catch { /* the CLI's answer stands */ }
          }
          sendMeta({ subtype: 'mcp_connect', name, state });
          return;
        }
        if (Date.now() >= deadline) {
          if (!reconnected) {
            reconnected = true;
            try { await mcpControl.request('mcp_reconnect', { serverName: name }); } catch { /* reported below */ }
            continue;
          }
          sendMeta({ subtype: 'mcp_connect', name, state: 'timeout' });
          return;
        }
      }
    } finally {
      if (mcpConnecting === name) mcpConnecting = null;
    }
  };
  // Right after spawn most servers are still `pending`: read until they settle (≤ 20 s).
  // A Codex or Antigravity chat answers from its bridge (stdio.ts `mcp_status`), after its session opened.
  // Codex starts its servers with the thread, and a slow one takes ~30 s (measured: whatsapp): its
  // `pending` rows are read for a minute, not left as the last word.
  if (!scopedCard) setImmediate(() => mcpSettle(bridgeTool === 'codex' ? 60_000 : undefined));

  /** The socket's MCP verbs. Refused unless the socket holding the chat RIGHT NOW is the desktop. */
  const onMcpMessage = (msg: { type?: string; name?: unknown }): void => {
    if (!mcpSocketAllowed(ws)) {
      sendMeta({ subtype: 'mcp_error', code: 'mcp_desktop_only', ...(isUsableServerName(msg.name) ? { name: msg.name } : {}), message: 'MCP sign-in runs from the desktop app only.' });
      return;
    }
    if (msg.type === 'mcpRefresh') { mcpSettle(); return; }
    if (!isUsableServerName(msg.name)) {
      sendMeta({ subtype: 'mcp_error', code: 'bad_server_name', message: 'That is not a usable MCP server name.' });
      return;
    }
    const name = msg.name;
    if (msg.type === 'mcpConnect') { void mcpConnect(name); return; }
    void (async () => {
      sendMeta({ subtype: 'mcp_connect', name, state: 'opening' });
      try { await mcpControl.request('mcp_reconnect', { serverName: name }); } catch { /* the status says how it went */ }
      mcpSettle();
      const servers = await mcpPoll();
      sendMeta({ subtype: 'mcp_connect', name, state: servers?.find((x) => x.name === name)?.status === 'connected' ? 'connected' : 'failed' });
    })();
  };

  // "When every account is out → Continue at reset": one timer per pane, armed only under the
  // tool's `continue` rule with a known reset, fired only into an idle, living pane the owner
  // has not written to since (resume-at-reset.ts). Cleared when the pane ends or hands off.
  let ownerSeq = 0;
  const resumeAtReset = createResumeAtReset({
    now: Date.now,
    setTimer: (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h; },
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    // A Super or its child takes turns with no window (a closed window, a headless start), so a
    // missing socket does not stop its resume; a chat he drives resumes only into his open pane.
    alive: () => alive && (!detached || isSuper || superChildPane) && !stdinEnding(),
    idle: () => turnsInFlight === 0 && !switchPending,
    ownerSeq: () => ownerSeq,
  });
  /** A tool's own limit rules; a tool without any (Antigravity) never continues at a reset and follows the shared switch flags. */
  const rulesOfTool = (tool: string) => (sandboxedBridgeTool(tool) ? codexRules() : claudeEngineTool(tool) ? claudeRules() : null);
  const toolAutoSwitch = (): boolean => rulesOfTool(accounts?.tool ?? '')?.autoSwitch ?? autoSwitchEnabled();
  const toolStrategy = (): string => rulesOfTool(accounts?.tool ?? '')?.strategy ?? switchStrategyFor();
  // Super work: the Super, or a child its Super started (read now: the owner may adopt it while it
  // runs). His own chat, adopted or reopened by him, follows his tool's rule (Stop by default).
  const superWork = (): boolean => isSuper || (superChildPane && delegatedChildMcp(pinId) !== null);
  const continues = (tool: string): boolean => continuesAtReset({ superWork: superWork(), rule: rulesOfTool(tool)?.onExhausted });
  // Super work's resume also lives on disk (resume-record.ts): a process that ends, or an app that
  // restarts, before the reset is started again by the server's waker, and comes back here.
  const resumeSession = (): string => (superWork() && !card && !app ? pinId : '');
  const armResumeAtReset = (until: number | undefined, accountId: string | null, tool: string, estimated = false): void => {
    if (until === undefined) return;
    if (!continues(tool)) return;
    const armed = resumeAtReset.arm(until, () => {
      // The rule is read again at the reset: a switch to Stop since arming means nothing goes out.
      if (!continues(tool)) return;
      const seq = ownerSeq;
      const resumed = () => {
        // The one continue for this reset is going out: nothing on disk may start it again.
        if (resumeSession()) dropResumeRecord(resumeSession());
        sendMeta({ subtype: 'account_switch', switched: false, reason: 'resumed_at_reset', accountId, ...(claudeEngineTool(tool) ? {} : { tool }) });
      };
      // Through the same gate as an owner message: the account it lands on is decided again,
      // and a wall that is still up (the decision re-arms the timer) sends nothing.
      switchGate = switchGate.then(() => (ownerSeq !== seq ? false : maybeSwitchAccount(RESET_CONTINUE_TEXT)))
        .catch(() => false)
        .then((held) => {
          // He wrote while the decision ran: if it held the text for a restart, it gives way.
          if (ownerSeq !== seq) { if (held) dropHeldContinue(); return; }
          if (!alive || resumeAtReset.armed()) return;
          if (held) { resumed(); return; }
          if (respawnTo !== null || handedOff) return;
          resumed();
          writeOwnerTurn(RESET_CONTINUE_TEXT, silentOwnerTurn('server-continue'));
        });
    });
    const sid = resumeSession();
    if (armed && sid) {
      saveResumeRecord({
        session: sid, contextRoot, kind: isSuper ? 'super' : 'child',
        superKey: keyOfRef(isSuper ? superOfSession(sid) : superOfChild(sid)),
        until, tool, accountId, ...(estimated ? { estimated: true } : {}), armedAt: Date.now(),
      });
    }
  };
  /** Re-arm from this conversation's record when nothing is armed: at the start (a process the
   *  waker or a restart brought back) and when the waker finds it overdue (a fire that found the
   *  pane busy). Never before a few seconds have passed, so the process is up first. */
  const rearmFromRecord = (): void => {
    const sid = resumeSession();
    if (!sid || resumeAtReset.armed()) return;
    const rec = readResumeRecord(sid);
    if (!rec) return;
    armResumeAtReset(Math.max(rec.until, Date.now() - RESUME_GRACE_MS + 5_000), rec.accountId, rec.tool, rec.estimated === true);
  };
  /** He spoke: the resume is his to decide now, in memory and on disk. */
  const ownerCancelsResume = (): void => {
    resumeAtReset.cancel();
    if (resumeSession()) dropResumeRecord(resumeSession());
  };
  // A record on disk for this conversation (a process ended or the app restarted while it waited
  // for a reset): armed again from it, and the waker can remind this pane while it lives.
  const unregisterResumePane = resumeSession() ? registerResumePane(resumeSession(), rearmFromRecord) : () => {};
  rearmFromRecord();
  /** An owner message arrived: a continue-at-reset text held for a restart is no longer needed. */
  const dropHeldContinue = (): void => {
    const at = heldTexts.indexOf(RESET_CONTINUE_TEXT);
    if (at >= 0) heldTexts.splice(at, 1);
  };
  /** A refusal that will not be switched away from: arm on a reset the API stated (Super work: any). */
  const armOnRefusal = (recorded: { until: number; estimated?: boolean }, accountId: string | null, tool: string): void => {
    if (armsOnRefusal(recorded, superWork())) armResumeAtReset(recorded.until, accountId, tool, recorded.estimated === true);
  };

  /** A turn runs on a pane whose TASK handoff record is pending (no `actedAt`, no `consumedAt`):
   *  a user frame now would be lost to the rotation (D3). One small sync read, mid-turn only. */
  const holdsForHandoff = (): boolean => {
    if (turnsInFlight === 0 || !pinId || isSuper) return false;
    try {
      const rec = readHandoffRecord(contextRoot, pinId);
      return !!rec && rec.kind !== 'super' && shouldRotateForHandoff(rec);
    } catch { return false; }
  };
  /**
   * The ONE admission an owner frame takes (the socket's user frame, a released held frame): the
   * account-switch gate, then the successor hold, then the turn. The `switchGate` chain keeps
   * their order. `fromHold` = released by {@link releaseHandoffHeld}, never held again.
   */
  const admitOwnerFrame = (
    raw: Buffer | string, text: string, source: OwnerTurnSource,
    o: { fromHold?: boolean; fromMirror?: boolean; superSent?: boolean; settled?: () => void } = {},
  ): void => {
    // An owner card receipt's mark lives in THIS session's `ownerReceiptTurns`, so it never
    // rides a restart as plain text (a resubmit or the successor would deliver it unmarked and
    // the inbox would resend it marked: twice). It is kept out of the held texts and resolves
    // "not seen" instead: the inbox delivers it once, marked, to the restarted pane.
    const receiptKey = parseTelegramPrefix(text).body;
    const isReceipt = (): boolean => ownerReceiptTurns.has(receiptKey);
    const refuseReceipt = (): void => {
      const r = ownerReceiptTurns.get(receiptKey);
      if (!r) return;
      ownerReceiptTurns.delete(receiptKey);
      r.resolve(false);
    };
    // A phone's or Telegram's words with no window attached bypass the gate only where nobody
    // could perform a switch's restart soon; a pane the server moves itself (`moveOnServer`),
    // nothing of its own running, holds them for the move instead (owner 2026-11-25: his "Hey"
    // went to the refused account). With background work running the move waits for it, so
    // they go out here as before (and he reads the limit line), never held without a bound.
    switchGate = switchGate.then(() => (o.fromMirror && detached && !serverMovesSoon() ? Promise.resolve(false)
      // A receipt while a restart is already owed: refused below, never joined to it.
      : isReceipt() ? (switchPending ? Promise.resolve(true) : maybeSwitchAccount(text, { resubmit: false }))
        : maybeSwitchAccount(text))
      // A THROW HERE MUST NOT EAT THE TURN. Without this the guarantee "the message is
      // never swallowed" would hold for every decision the chooser can make and fail for
      // the one case nobody planned: an unexpected error on the way to making it.
      .catch(() => false)
      .then((held) => {
        // A frame released from the D3 hold leaves with every mark it came in with, BEFORE any
        // branch, so it takes the decisions it would have taken unheld: the Super's send note
        // back in its store, its receipt's proof timer running again.
        if (o.fromHold) {
          if (o.superSent && (held || alive)) noteSuperSend(chatRegistryId, receiptKey);
          ownerReceiptTurns.get(receiptKey)?.rearm();
        }
        // Held for an account switch's restart: its source is kept beside its text, so the
        // resubmit (or a stalled release) writes it once, as it arrived. A receipt is not held.
        if (held) {
          if (isReceipt()) { refuseReceipt(); return; }
          carryHeldOwnerMark(chatRegistryId, text, source);
          return;
        }
        if (!alive) return;
        // The browser switch moved while this process idled (C4, D4): this frame is the first turn
        // of a successor that carries the browser (a `browser login` card's report included).
        armBrowserRespawn();
        // Autonomy changed while this message waited in the gate: it belongs to the successor
        // (a receipt goes back to the inbox, which delivers it to the successor marked).
        if (respawnTo !== null || handedOff) {
          if (isReceipt()) { refuseReceipt(); return; }
          holdForSuccessor(raw);
          return;
        }
        writeOwnerTurn(text, source, { frame: raw, ...(o.fromHold ? { fromHold: true } : {}), ...(o.fromMirror ? { fromMirror: true } : {}) });
      })
      .finally(() => o.settled?.()));
  };
  /** Release every frame held for the handoff, once, in order, at a turn's end (the main result,
   *  after the rotation and the limit dispatch; a Stop settled with no result). */
  const releaseHandoffHeld = (): void => {
    if (handoffHeld.length === 0) return;
    for (const h of handoffHeld.splice(0)) {
      handoffReleasing += 1;
      admitOwnerFrame(h.raw, h.text, h.source, { fromHold: true, superSent: h.superSent, fromMirror: h.fromMirror, settled: () => { handoffReleasing -= 1; } });
    }
  };
  /**
   * The `<super-models>` block a Super turn carries (eco-plus K6), and the commit that records it
   * delivered once the write landed. Every turn into a Super passes here: his messages, the inbox
   * event turn, a card's feedback and a rotation's turn. Not a Super: nothing.
   */
  // The `<telegram-turn>` block this session last received in full (its hash), null: none yet or
  // a compaction since (talimat-yuku C2a). A respawn starts at null: the full block rides again.
  let telegramTurnHeld: string | null = null;
  // `refs`: the turn's own refs from the records; `parts`: every text part the turn carries, whose
  // printed refs (owed list, held digest, event lines, any later block) join them (printedRefs).
  const telegramTurnFor = (refs: readonly string[], parts: readonly (string | null | undefined)[]): { text: string; hash: string } | null => {
    try {
      const hub = telegramHub();
      const all = [...new Set([...refs.filter(Boolean), ...printedRefs(parts)])];
      if (!hub || !hub.phoneBoundNow(chatRegistryId, all)) return null;
      return telegramTurnBlock(telegramTurnHeld);
    } catch { return null; }
  };
  const superModelsBlockFor = (text: string): { block: string | null; commit: () => void } => {
    if (!isSuper) return { block: null, commit: () => { /* not a Super */ } };
    const now = ecoModelsNow();
    const block = superModelsTurn({ text, now, delivered: superModels.delivered });
    return { block, commit: () => { if (block) superModels.delivered = now; } };
  };

  /** The model this Super's argv resolved from its saved source, then what a switch set. */
  let superRunModel = spawnModel;
  /** The model this chat runs on now (a live switch moves it): a level is gated by ITS own list. */
  let liveModel = spawnModel;
  /**
   * Eco Plus turned on or off while this Super runs (plan eco-plus D4, K5): before a turn, when
   * nothing is in flight, the saved model is resolved again and a changed result is sent as a
   * live `set_model` (no respawn, attached or detached: the turn runs on the new model at once).
   * Compared with what the argv resolved, never the live model: an owner's live pick in the pane
   * is a `set_model` of his and is not undone. Mid-turn or with background work: the turn runs on
   * the current model and the next idle turn switches.
   */
  const syncSuperModel = (): void => {
    if (!isSuper || bridgeTool || turnsInFlight > 0 || backgroundTasks > 0) return;
    const want = resolveSpawnModel({ model: baseModel, source: 'saved', tool: 'claude', on: ecoPlusDefault() });
    if (!want.model || want.model === superRunModel) return;
    if (!writeStdin({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'set_model', model: want.model } })) return;
    superRunModel = want.model;
    liveModel = want.model;
    if (want.lowered) appendLowered({ site: opts.agent ? 'member-super' : 'super', session: chatRegistryId, from: baseModel, to: want.model });
  };

  /** Hand one OWNER message to the CLI as a turn — the socket's user frame, and a held message
   *  released by `releaseStalledSwitch`. `source` is REQUIRED (C3): where the turn came from,
   *  decided by `classifyOwnerFrame`; this is the only caller of `appendOwnerTurn`. */
  const writeOwnerTurn = (raw: string, source: OwnerTurnSource, opts: { frame?: Buffer | string; fromHold?: boolean; fromMirror?: boolean } = {}): void => {
    // D3: held BEFORE any side effect (Telegram refs, ledger, registry, openTurn), so the released
    // call stamps each once. A frame behind a release in progress takes the admission's tail.
    if (!opts.fromHold) {
      const frame = opts.frame ?? JSON.stringify({ type: 'user', text: raw });
      const fromMirror = !!opts.fromMirror;
      if (handoffReleasing > 0) { admitOwnerFrame(frame, raw, source, fromMirror ? { fromMirror } : {}); return; }
      if ((handoffHeld.length > 0 && turnsInFlight > 0) || holdsForHandoff()) {
        // The Super's send note lives 2 min (owner-wait.ts): taken now, put back at release. A
        // receipt's proof timer pauses for the hold (the inbox must not resend it as unseen).
        ownerReceiptTurns.get(parseTelegramPrefix(raw).body)?.pause();
        handoffHeld.push({ raw: frame, text: raw, source, superSent: takeSuperSend(chatRegistryId, parseTelegramPrefix(raw).body), fromMirror });
        return;
      }
    }
    // A Telegram turn rides as `TG_SENTINEL + ref + TG_SENTINEL + text` through every hold path
    // (D1). Parsed ONCE here: the ref counts only when the hub put it in THIS chat's store; an
    // owner-typed or stale prefix is stripped and the turn is an ordinary Mac turn. Everything
    // below reads `text` (the body); `lastSentText` keeps the RAW text, so a refusal's resend
    // carries the ref again (E1).
    const tg = isSuper ? telegramRefs.take(chatRegistryId, raw) : { ref: null, entry: null, body: parseTelegramPrefix(raw).body };
    const text = tg.body;
    const tgRef = tg.ref;
    const tgSource: InjectedSource | undefined = tg.entry ? (tg.entry.kind === 'run-report' || tg.entry.kind === 'schedule' || tg.entry.kind === 'room-request' ? tg.entry.kind : 'telegram-text') : undefined;
    if (tgRef) turnTelegramRefs.add(tgRef);
    // Any owner message cancels a "continue at reset" (resume-at-reset.ts): he is here.
    ownerSeq += 1;
    ownerCancelsResume();
    // A turn already in flight when his frame goes in (read BEFORE his own turn is counted): the
    // Super's lease must then outlive that turn's end (inbox.ts superOwnerSpoke).
    const midTurn = turnsInFlight > 0;
    syncSuperModel();
    openTurn();
    lastSentText = tgRef ? raw : text;
    turnProgressed = false;
    // A server continue (usage reset, limit or sign-out move, a tool switch) rides this path but is
    // the server's text, never his: it owes him nothing, decides no language and ends no Telegram
    // presence (hub.ts), it only reads.
    const serverContinue = text === RESET_CONTINUE_TEXT || text === LIMIT_CONTINUE_TEXT || text === AUTH_CONTINUE_TEXT
      || (!!bridgeTool && isAccountTool(bridgeTool) && text === toolSwitchFor(bridgeTool).limitContinueText);
    // A run report, an interrupt note or a hand-off the app posted is not his either (usage-readers).
    // A turn the server wrote through the crew handle (an Allow once) is the server's too.
    // An owner-proven card result the server delivers (sahip-karti-yerinde K6): marked for the
    // registry, which closes that card's wait by its id and nothing else.
    const receipt = !tgSource ? ownerReceiptTurns.get(text) : undefined;
    if (receipt) ownerReceiptTurns.delete(text);
    const serverTurn = !tgSource && turnNotes.takeServerTurn(text);
    // Words the server wrote itself (an Allow's turn, through the crew handle or the outbox): no
    // message of his, so no owner ref, no debt, no origin (field 2026-11-13: an Allow turn sat in
    // `<super-owed>` under its own hash after the Super had answered it).
    const serverWritten = serverTurn || (!tgSource && isServerTurnText(text));
    registry?.userSent(text, tgSource ? { source: tgSource }
      : receipt ? { server: true, ownerReceipt: receipt.mark }
        // A turn the server wrote through the crew handle closes nothing (K4 attribution).
        : serverTurn ? { server: true, closesNothing: true }
          : serverContinue || isServerTurnText(text) ? { server: true } : undefined);
    receipt?.resolve(true);
    // The owner-words ledger (C3): one line, only for what he typed in this chat's composer, on
    // his phone or on Telegram. Never throws; a failed write costs the line, never his turn.
    const ledgerSource = settleOwnerTurnSource(source, {
      text, serverText: serverContinue || isServerTurnText(text), ledgerChat: ledgerSurface !== null,
      ...(tgSource ? { telegram: tgSource } : {}),
    });
    if (ledgerSource.writes && ledgerSurface !== null) {
      try {
        appendOwnerTurn(ownerTurnLine({
          source: ledgerSource, vault: ledgerVault, surface: ledgerSurface,
          keys: ledgerKeys(), session: ledgerSession(),
          ref: tgRef ?? msgRef(text), parts: partRefs(text, tgRef ?? undefined),
        }));
      } catch (err) { console.warn(`[agent-chat] owner turn not written to the ledger: ${(err as Error).message}`); }
    }
    // Whose turn this is, for what goes out to other people: the same proof as the ledger, in every
    // chat. His Slack connector goes by it too (noted below, once the turn's owner is known).
    const ownerProof = serverWritten ? null : settleOwnerTurnSource(source, {
      text, serverText: serverContinue || isServerTurnText(text), ledgerChat: true, ...(tgSource ? { telegram: tgSource } : {}),
    });
    // His, with no words of his in it: a forward or a file on Telegram, or his Slack request's late files.
    const hisData = !ownerProof?.writes && (tg.entry?.ownFiles === true || (tgSource === 'telegram-text' && !serverWritten && !text.startsWith('/')));
    // The Assistant hears what is happening right now with every owner turn: a second,
    // server-written block whose only project text is each chat's fenced `topic:`
    // (live-context.ts), dropped from the replay because it starts with `<`.
    const content: Array<{ type: 'text'; text: string }> = [{ type: 'text', text }];
    if (isAssistant) {
      const live = assistantLiveContext();
      if (live) content.push({ type: 'text', text: live });
    }
    // Every owner message to the Super Agent carries its reference, so its answer can open with
    // `<!-- re:<ref> -->` and the window draws which message it answers (replyMark.ts). Hashed
    // from the exact text the window sent; a slash command is no message of his.
    if (isSuper && !text.startsWith('/') && !serverWritten) content.push({ type: 'text', text: tgRef ? ownerMsgBlock(text, { ref: tgRef, via: 'telegram' }) : ownerMsgBlock(text) });
    // His own typed words, as the server classified them (the composer's mark, his phone, his
    // Telegram; never a server turn, a continue, a run report, a schedule or an agent's `window
    // send`), kept by that ref: `super queue allow --owner-ref` passes one of his permissions only
    // on such a message (owner-consent.ts). Decided here, never on the Super's word.
    const words = isSuper ? superOwnerWordsOf(source, { text, serverText: serverContinue || isServerTurnText(text), serverWritten, telegram: tgSource, tgRef }) : null;
    // His permissions waiting right now, read as he writes: what his words can be about.
    if (words) {
      const rec = superOfSession(chatRegistryId);
      // This agent's channel, from the source the server proved (owner 8 Dec 2026: replies and
      // notifications go where he last wrote THIS agent from): the phone app, Telegram, the Mac.
      // Each message's refs keep their channel too, so its result follows it (`owner-channel.ts`).
      const channel = words.via === 'phone' ? 'phone' : words.via === 'telegram' ? 'telegram' : 'mac';
      if (rec) noteOwnerChannel(rec.root, rec.superId, channel);
      for (const r of [words.ref, ...words.parts]) noteRefChannel(r, channel);
      noteOwnerWords(chatRegistryId, {
        ...words,
        waiting: rec ? readSuperState(rec.root, rec.superId, superSanitizeOpts()).then((s) => waitingCards(s.queue)) : Promise.resolve(null),
      });
    }
    // ...and names the language he writes in (owner-language.ts): a briefing rule hundreds of
    // thousands of tokens back lost to English notes and tool output (Acme 2026-11-08).
    if (isSuper && !text.startsWith('/')) {
      const lang = serverContinue ? superKnownLanguage(chatRegistryId) : superOwnerLanguage(chatRegistryId, text);
      content.push({ type: 'text', text: ownerLanguageBlock(lang) });
      // His Telegram reactions since the last turn (reactions.ts): a note beside his words,
      // never part of them, so it answers nothing and owes nothing.
      const reactions = takeSuperReactionBlock(chatRegistryId);
      if (reactions) content.push({ type: 'text', text: reactions });
      // While the app's first read runs, his message says so (C16): derived, never stored.
      if (superFirstReadRunning(chatRegistryId)) content.push({ type: 'text', text: FIRST_READ_LIVE_BLOCK });
    }
    // The Super Agent hand-over / take-back note (plan-r7 D17) rides on a CHILD's next owner
    // message, the same way: a second, fixed, server-written block starting with `<`, so the
    // replay drops it and the owner's bubble and `userSent` keep his text. Read from memory
    // only; a slash command waits for the next real message; cleared only after a write that
    // happened (the note it delivered, nothing written meanwhile).
    const note = registry && !isSuper && !text.startsWith('/') ? peekSuperNote(chatRegistryId) : null;
    if (note) content.push({ type: 'text', text: SUPER_NOTE_TEXT[note] });
    // The Super Agent's briefing changed since its session began (K9): this owner message
    // carries the new sections, once; again only after a compaction drops them.
    const brief = isSuper && superBrief.due && !text.startsWith('/');
    // The AI Team it holds is not the current one (resumed, compacted, or the team changed): the
    // block rides this message, once (team-roster.ts `superOwnerTurnBlocks`, after the briefing
    // update). A failed read costs the block, never his message.
    let teamTurn: ReturnType<typeof superOwnerTurnBlocks> | null = null;
    if (isSuper) {
      try {
        const members = collectTeam(contextRoot);
        teamTurn = superOwnerTurnBlocks({
          text, briefText: brief ? superBriefText : null, teamBlock: renderSuperTeamBlock(members, superVaultName(contextRoot)),
          fingerprint: teamFingerprint(members), teamDelivered: superTeam.delivered,
        });
      } catch { teamTurn = null; }
    }
    if (teamTurn) content.push(...teamTurn.blocks);
    else if (brief) content.push({ type: 'text', text: superBriefText });
    // The tools on this Mac changed since it last saw them (a sign-in, an install, a resume): once.
    const toolsTurn = isSuper ? superOwnerToolsBlock({ text, block: toolsBlockNow(), delivered: superTools.delivered }) : null;
    if (toolsTurn?.block) content.push({ type: 'text', text: toolsTurn.block });
    // A member's own chat: his lines and lessons changed since the session last held them (plan
    // uye-karnesi D9). Once; "none now" included. A failed read costs the block, never his message.
    let ownerTurn: ReturnType<typeof ownerBlockTurn> | null = null;
    if (ownerRef) {
      try {
        const oc = ownerCard(ownerRef);
        ownerTurn = ownerBlockTurn({ text, block: renderOwnerBlock(oc, null, ownerRef.member === SUPER_SUBJECT, ownerRef.member), held: ownerHold.held, everSet: ownerEverSet(oc) });
      } catch { ownerTurn = null; }
    }
    if (ownerTurn) content.push(...ownerTurn.blocks);
    // ...and what it watches: a value, a state word, a binding or the goal changed since (D6). Once.
    let watchTurn: ReturnType<typeof watchBlockTurn> | null = null;
    if (ownerRef && envelope) {
      try {
        const wc = watchCard(ownerRef);
        const block = buildWatchBlock(ownerRef, { caps: envelope.watchCaps, nonce: null });
        watchTurn = wc ? watchBlockTurn({ text, block, held: watchHold.held, everSet: watchEverSet(wc) }) : null;
      } catch { watchTurn = null; }
    }
    if (watchTurn) content.push(...watchTurn.blocks);
    // The model table (eco-plus D5): when the briefing rides, its Model rows are the default ones
    // again, so the current block rides the SAME turn, after it.
    if (isSuper && brief) superModels.delivered = null;
    const modelsTurn = superModelsBlockFor(text);
    if (modelsTurn.block) content.push({ type: 'text', text: modelsTurn.block });
    // Which browser this session has (D9), when the conversation holds another note or none: once.
    const browserTurn = browserIdentity && !text.startsWith('/')
      ? reconcileBrowser({ identity: browserIdentity, projectRoot, spawned: browserSpawned ?? { resolution: 'none', on: false }, now: null, variant: browserVariant, held: browserHeld }).note
      : null;
    if (browserTurn) content.push({ type: 'text', text: browserTurn });
    // A spoken message to the Super Agent (K1): its answer is read aloud. The window reads
    // only what streams between `voice_turn` and `voice_turn_end`; an event turn never arms it.
    const voice = isSuper && spokenTexts.delete(text);
    if (voice) content.push({ type: 'text', text: OWNER_VOICE_TEXT });
    // A dictated message (task sesli-giris-bozuk…): its take's ref, language and quality, so
    // the agent can `dreamcontext voice retry <ref>` a transcript that reads as nonsense.
    const take = voiceTakes.get(text);
    if (take) {
      voiceTakes.delete(text);
      const block = text.startsWith('/') ? null : voiceTakeBlock(take);
      if (block) content.push({ type: 'text', text: block });
    }
    const chipTakes = voiceChipTakes.get(text);
    if (chipTakes) {
      voiceChipTakes.delete(text);
      for (const t of chipTakes) {
        const block = text.startsWith('/') ? null : voiceTakeBlock(t);
        if (block) content.push({ type: 'text', text: block });
      }
    }
    // The Super Agent's own question is open and this message answers it: everything held
    // back while it was open rides in the SAME message (inbox.ts `superAnswerDigest`), a block
    // starting with `<` the replay drops.
    // A message answers the open question only when it is written about it (an agenda line's
    // "write about this", a Telegram reply to its card) or is a tapped option's answer: any other
    // message of his, a reply ↩ to some message included, leaves it open (owner 2026-11-11).
    const abouts = isSuper ? ownerAbouts(text, aboutHeads(text)) : [];
    // His own words (never a server continue, a server-written turn, a receipt or a Telegram run
    // report/schedule): only they answer a member's open card in its own chat (inbox.ts).
    const ownWords = !text.startsWith('/') && !serverContinue && !serverWritten && !receipt
      && (tgSource === undefined || tgSource === 'telegram-text');
    const held = isSuper && !text.startsWith('/') ? superAnswerDigest(chatRegistryId, Date.now(), abouts, ownWords) : null;
    if (held) content.push({ type: 'text', text: held.text });
    // His open question left open by this message: the super is told, so it never blocks unseen.
    const stillOpen = isSuper && !text.startsWith('/') ? superAskStillOpen(chatRegistryId, abouts, ownWords, words !== null) : null;
    if (stillOpen) content.push({ type: 'text', text: stillOpen });
    // Those questions, remembered on this message's debt: the Super decides on each (answered by
    // his words, or kept) before its answer to him counts as given. His own words only.
    const asksBeside = isSuper && ownWords && words !== null && stillOpen ? superAsksBeside(chatRegistryId, abouts) : [];
    // K4: his own proven words (never an agent's window send, a room message or a server turn) and
    // the questions they speak to: only these may approve or refuse a step card, at intake.
    const stepWords = isSuper && ownWords && words !== null ? superStepTargets(chatRegistryId, abouts) : null;
    // What it still owes him from before rides every message of his (owed.ts), a block the replay drops.
    const owedBlock = isSuper && !text.startsWith('/') ? superOwedBlock(chatRegistryId, text, tgRef) : null;
    if (owedBlock) content.push({ type: 'text', text: owedBlock });
    // What he did by hand since his last message (owner-marks.ts): his own words only, never a
    // slash command, a server-written turn, a server continue, or a Telegram run report/schedule.
    const handMarks = isSuper && ownWords ? superOwnerMarksBlock(chatRegistryId) : null;
    if (handMarks) content.push({ type: 'text', text: handMarks.text });
    // The owner spoke to the Super Agent: its turn is no inbox bookkeeping any more.
    if (isSuper) markSuperEventTurn(chatRegistryId, false);
    // The message this turn answers: a job the super starts in it records it (`origin`). A slash
    // command is no message of his: it answers none.
    if (isSuper) {
      recallOthersTurn(chatRegistryId, ledgerKeys());
      const answered = text.trimStart().startsWith(SUPER_ANSWER_PREFIX);
      const who = superTurnWho(chatRegistryId, {
        proof: ownerProof?.writes === true, midTurn, roomRequest: tgSource === 'room-request', ownFiles: tg.entry?.ownFiles === true, data: hisData,
        // A tap on the open question continues the turn it was asked in, as the records keep whose that was.
        cardAnswer: answered, continues: serverContinue, serverWritten,
        was: (answered ? superAskOthers(chatRegistryId, text) : undefined) ?? (answered || serverContinue ? lastTurnOthers(ledgerKeys()) : undefined),
      });
      const own = text.startsWith('/') || serverWritten ? null : tgRef ?? msgRef(text);
      noteSuperOwnerMsg(chatRegistryId, own, own ? { parts: partRefs(text, tgRef ?? undefined), words: promptOwnerText(text) ?? '', pictures: ownerPicturePaths(text, contextRoot), ...who } : who);
      // Where the turn comes from, for its unread verdict (okunmadi-sayisi C2): his card answer, or
      // a message in his own words (one count per message, by its ref). A server continue, a run
      // report or a slash command is no delivery: the running origin carries on.
      if (!text.startsWith('/')) {
        if (answered) noteNoticeDelivery(chatRegistryId, 'answer', [`answer:${/item=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? Date.now()}:${Date.now()}`]);
        else if (ownWords) noteNoticeDelivery(chatRegistryId, 'owner', [own ?? `msg:${Date.now()}`]);
      }
    }
    // His Slack connector writes only in a turn of his: a Super's by the same record `super room post`
    // goes by (his words that joined somebody else's request leave that turn theirs).
    noteSlackAsOwner(ledgerKeys(), {
      own: ownerProof?.writes ? ownerProof.own : null,
      turn: isSuper ? superOwnerMsgEntry(chatRegistryId)?.own === true : ownerProof?.writes === true,
      said: lastSaidTail, project: slackProject,
      // Somebody else's request, or work that came of one: spending, publishing and deleting ask him.
      others: isSuper && superOthersTurn(chatRegistryId),
    });
    // The Telegram rules ride only a turn whose answer can reach his phone (talimat-yuku C2a), last,
    // after every server block, decided by the hub's own route (after his channel was noted above).
    const tgTurn = isSuper && !text.startsWith('/') ? telegramTurnFor([tgRef ?? msgRef(text), ...partRefs(text, tgRef ?? undefined)], content.map((c) => (c.type === 'text' ? c.text : null))) : null;
    if (tgTurn) content.push({ type: 'text', text: tgTurn.text });
    const wrote = writeStdin({ type: 'user', message: { role: 'user', content } });
    if (tgTurn && wrote) telegramTurnHeld = tgTurn.hash;
    // Written, and not a slash command: the owner's lease, the running event turn marked
    // steered, an open `ask` answered, the held events it carried delivered (plan r4 D4, D7, D18).
    if (isSuper && wrote && !text.startsWith('/')) superOwnerSpoke(chatRegistryId, Date.now(), held?.items ?? [], abouts, midTurn, ownWords, text);
    // His message is owed an answer until a section of the Super's says it (never the server's own continue).
    // A continue the server writes after a limit, a sign-in or a reset is never his message.
    // A channel request that is not proven his is somebody else's: never his word for an outward step.
    const roomOf = (t: string): (NonNullable<ReturnType<typeof roomRequestOf>> & { others?: true }) | null => {
      const r = roomRequestOf(tg.entry, t);
      return r && ownerProof?.writes !== true && tg.entry?.ownFiles !== true ? { ...r, others: true } : r;
    };
    if (isSuper && wrote && !text.startsWith('/') && !serverContinue && !serverWritten) void superOwnerOwes(chatRegistryId, text, Date.now(), tgRef, ownerPicturePaths(text, contextRoot), asksBeside, stepWords, roomOf(text));
    if (handMarks) {
      if (wrote) void superOwnerMarksCarried(handMarks.carry);
      else superOwnerMarksReturned(handMarks.carry);
    }
    if (note && wrote) {
      void clearSuperNote(mainRootOf(superOfChild(chatRegistryId)) ?? contextRoot, chatRegistryId, note).catch(() => { /* memory already cleared */ });
    }
    if (brief && wrote) superBrief.due = false;
    if (teamTurn && wrote) superTeam.delivered = teamTurn.delivered;
    if (toolsTurn && wrote) superTools.delivered = toolsTurn.delivered;
    if (ownerTurn && wrote) ownerHold.held = ownerTurn.held;
    if (ownerRef && wrote && text.trim() === '/clear') ownerHold.inPrompt = ownerHold.held = spawnOwnerFp;
    if (watchTurn && wrote) watchHold.held = watchTurn.held;
    if (ownerRef && wrote && text.trim() === '/clear') watchHold.inPrompt = watchHold.held = spawnWatchFp;
    browserNoteCleared(text, wrote);
    if (wrote) modelsTurn.commit();
    if (browserTurn && wrote && browserVariant !== 'none') browserHeld = browserVariant;
    // Fresh for the next message: `codex --version` and Claude's model list, off this turn's path.
    if (isSuper) void refreshSuperTools();
    if (isSuper && wrote && text.trim() === '/clear') superTeamCleared();
    if (voice && wrote && !voiceArmed) { voiceArmed = true; sendMeta({ subtype: 'voice_turn' }); }
    lastSentSpoken = voice && wrote;
  };

  const sendMeta = (frame: Record<string, unknown>): void => {
    // The inbox's event chip is conversation the phone reads too. Nothing else sent here is the
    // mirror's, and the window's verbs and state (its token's channel) never leave its socket.
    if (mirrors && frame.subtype === SUPER_FRAME_EVENT) mirrors.frame(JSON.stringify({ type: '_meta', ...frame }));
    // What a peer screen needs to draw the same chat: whether a turn runs, how it ended, its cards.
    if (peers?.size && typeof frame.subtype === 'string' && PEER_META.has(frame.subtype)) peers.send(JSON.stringify({ type: '_meta', ...frame }));
    if (ws.readyState === ws.OPEN) {
      try { ws.send(JSON.stringify({ type: '_meta', ...frame })); } catch { /* closing */ }
    }
  };
  // Its mirrors hear it too: harmless where no card was drawn, and a mirror that ever draws one
  // never keeps a dead card.
  tellOpenRequests = () => {
    const frame = { subtype: 'open_requests', requestIds: [...outstandingAsks.keys()] };
    sendMeta(frame);
    mirrors?.frame(JSON.stringify({ type: '_meta', ...frame }));
  };

  // The chat's run/secret card records (plan I1): the socket that holds the chat and the phone
  // mirrors are told on every change (the client matches its cards and sends back the server's
  // cardRef, never one of its own). A report held while no window was mounted goes now (H5).
  const cardsFrame = (): Record<string, unknown> => {
    // A client treats this frame as the whole set: the older cards are read back first.
    ensureCards(chatRegistryId);
    return { subtype: 'cards', session: chatRegistryId, cards: listCards(chatRegistryId) };
  };
  const unlistenCards = registry
    ? onCardsChange((sid) => {
      if (sid !== chatRegistryId) return;
      const frame = cardsFrame();
      if (mirrors) mirrors.frame(JSON.stringify({ type: '_meta', ...frame }));
      sendMeta(frame);
    })
    : () => { /* no records */ };
  const flushHeld = (): void => {
    if (!registry || !windowControl) return;
    const t = setTimeout(() => { void flushHeldReports(chatRegistryId).catch(() => { /* next mount */ }); }, 1500);
    t.unref?.();
  };
  flushHeld();

  // The live browser view: watches the override's CDP port once the agent calls a browser tool.
  // The Super Agent's stage reads every non-super chat's output for a dev-server pin or a
  // live browser (jarvis S1, S2); a chat that is not a super child returns on the first check.
  const superSignals = isSuper ? null : createSuperSignalObserver(chatRegistryId, browserOverride?.server ?? null);
  const browserMirror = browserOverride?.port && browserOverride.marker
    // onTabs: a page shown since the Browser tab sized the last one gets its size and ratio too.
    ? createBrowserMirror({ port: browserOverride.port, server: browserOverride.server, marker: browserOverride.marker, send: (frame) => sendMeta(frame), onTabs: () => noteChatBrowserTabs(chatRegistryId, browserMirror) })
    : null;
  // A normal chat's own panel drives this browser too (its Browser tab, plan D4), and so does a
  // member's Super page (owner 28 Nov: a team member is a Super Agent, its globe shows ITS own
  // browser). Only the main Super's panel has its own Chrome. Unregistered at teardown.
  const panelDrivesChatBrowser = !isSuper || (!!agentChat && !panelAttach);
  // Whose browser and which profile (plan chrome-cookie-aktar C3): only a browser on the identity's kept
  // profile takes imported logins; an isolated or temp one is registered without a profile.
  const chatBrowserWhoOf = browserIdentity && browserOverride
    ? { identity: browserIdentity, mode: browserOverride.mode, profile: browserOverride.mode === 'profile' ? existingProfile(browserIdentity, projectRoot) : null }
    : undefined;
  const unregisterChatBrowser = browserMirror && panelDrivesChatBrowser ? registerChatBrowser(chatRegistryId, browserMirror, () => turnsInFlight > 0, chatBrowserWhoOf) : () => { /* no chat panel browser */ };
  // The panel browser's state and frames reach the main Super's window socket only: never a
  // phone's socket, never the mirrors or Telegram (G7). One subscription for this process's life.
  const unsubscribePanel = mainSuperPanel
    ? subscribePanel(projectRoot, (frame) => { if (!socketDevice.get(ws)) sendMeta(frame); })
    : () => { /* not the main Super */ };

  // Hand the client this project's known slash commands right away, so `/` autocompletes on
  // the very FIRST message instead of only after the CLI has emitted its own `system:init`
  // (which it withholds until a turn has started — see the cache's header note). A real init
  // later in this stream carries the same field and simply supersedes this.
  const cachedSlash = readSlashCache(contextRoot);
  if (cachedSlash) sendMeta({ subtype: 'slash_commands', commands: cachedSlash });

  // Which account this process really runs on. The client asked for one (or for the default),
  // and the default may have skipped a full account — so the composer's account chip reads
  // this, not its own request. Said again on every reattach for a client that just arrived.
  // A Codex pane names its CODEX account (and the tool), so the chip lists Codex accounts.
  if (app) sendMeta({ subtype: 'app_chat' });
  if (isAccountTool(bridgeTool)) { if (toolAccountId) sendMeta({ subtype: 'account_active', accountId: toolAccountId, tool: bridgeTool }); }
  else if (activeAccountId) sendMeta({ subtype: 'account_active', accountId: activeAccountId });

  // A reattach found no live child (it exited while the client was away), so this is a fresh
  // resume: nothing is running, and the client replays the transcript it missed.
  if (opts.reattachFallback) sendMeta({ subtype: 'reattached', adopted: false, busy: false });

  // The pane's context-handoff toggle, sent the same way and for the same reason: the
  // CLI's own `init` cannot carry a dreamcontext field, so this frame IS the augmented
  // init. A resumed pane must show what is on disk, not what was clicked last time.
  try {
    if (pinId) {
      const state = paneHandoffState(contextRoot, projectRoot, pinId, superChildPane ? { child: true } : {});
      sendMeta({ subtype: 'context_handoff', state: { enabled: state.enabled, nudgeAt: state.nudgeAt, hardAt: state.hardAt, remindEvery: state.remindEvery, chosen: state.chosen } });
    }
  } catch { /* the switch falls back to its default rendering */ }

  // What the fresh-start branch guard did, in one sentence — sent only for the outcomes that
  // are actually news (`describeFreshStart` returns null for "already on it", for a worktree
  // root, and for a repo with no resolvable default). The kind rides along so the client can
  // tone a refusal differently from a move it did not ask for.
  if (freshStart) {
    const message = describeFreshStart(freshStart);
    if (message) sendMeta({ subtype: 'branch_start', kind: freshStart.kind, message });
  }

  // Echo the auto-submitted opening prompt back to the client so the chat transcript SHOWS
  // it as the first user message. The terminal surface gets this for free (the prompt is
  // literally typed into the visible readline); chat writes it straight to the child's
  // stdin, so without this echo a spawn-with-prompt (sleep, brain-resolve, delegate) opened
  // a transcript with nothing in it and read as "the message never got sent". The echo is
  // the server's job, not the client's: with `promptToken` the client never sees the text at
  // all, and a deferred prompt (`deferPrompt`, "the user speaks first") must NOT be echoed —
  // `submitPrompt` is already empty in that case, so both fall out of this one condition.
  if (submitPrompt) sendMeta({ subtype: 'prompt_echo', text: submitPrompt });

  // ── The account underneath this process changed ───────────────────────────────────────
  //
  // `claude` reads its credentials once, at startup, so a `claude auth login` into another
  // account leaves every already-open session talking to the API as the OLD one. Nothing in
  // the stream says so — the turns keep working, they are just billed to and rate-limited by
  // an account the user thinks they left. The only cure is a restart, and this frame is what
  // tells the client one is due.
  //
  // The epoch guard is what keeps this honest: a session spawned AFTER the switch already
  // holds the new credentials, and telling it to restart would be a pointless reconnect. Only
  // a session that predates the change hears about it.
  const unwatchAuth = claudeAuthWatcher.subscribe((change) => {
    if (change.epoch <= spawnAuthEpoch) return;   // spawned into the new account already
    // ── SCOPED, not global ────────────────────────────────────────────────────────────
    // The watcher deliberately stays a SINGLE-HOME watcher: its job is to notice that THE
    // MACHINE's account changed under us, and a switch WE chose must stay distinguishable
    // from one the user made outside the app. But its broadcast has to be filtered, because
    // this session may be running on a sandbox whose credentials that event says nothing
    // about — forwarding it would kill and respawn a perfectly healthy, unrelated session.
    // So only a session running on the real HOME hears it.
    if (!isRealHomeAccount) return;
    sendMeta({
      subtype: 'auth_changed',
      identity: change.identity,
      // The client restarts on `true` only. A signed-out or unknown result is reported so the
      // user is not left guessing, but never acted on — see `isRestartable`.
      restart: change.restartable,
      loggedIn: change.status.loggedIn,
    });
  });

  /** Full cleanup — runs when the CHILD is gone (exit/spawn-error), never on socket close
   *  alone. Untracking here (and only here) is what lets a tab-less, still-draining child
   *  remain reapable by the server's own shutdown (`killTrackedChildren`). */
  const teardown = (): void => {
    if (voiceArmed) { voiceArmed = false; sendMeta({ subtype: 'voice_turn_end' }); }
    if (!alive) return;
    alive = false;
    deviceSessions.delete(deviceSession);
    // A gone child cannot be mid-turn. `armAccountSwitch` checks `exited` too, but leaving a
    // stale count here would be a lie about the one thing only this side can report.
    turnsInFlight = 0;
    for (const release of heldByChat()) release();
  };

  /** Everything this chat holds, one release each. `teardown` runs them all when the child is gone;
   *  an opening that failed runs the same list (`undoOpen`). Function declarations, so both are
   *  there from the first line of the opening. */
  function heldByChat(): Array<() => void> {
    return [
      () => clearInterruptTimers(),
      () => { if (interruptSettleTimer) { clearTimeout(interruptSettleTimer); interruptSettleTimer = null; } },
      () => clearLingerTimers(),
      () => clearDetachTimers(),
      () => { if (switchStallTimer) { clearTimeout(switchStallTimer); switchStallTimer = null; } },
      // Its record stays on disk: the waker starts the conversation again at its reset.
      () => resumeAtReset.cancel(),
      () => unregisterResumePane(),
      () => stopPing(),
      () => { if (live) unregisterLiveChat(live); },
      () => peerRevokers.delete(revokePeers),
      () => { if (mirrors) { mirrors.closeAll(MIRROR_CLOSE_ENDED, 'super ended'); superMirrorSets.delete(mirrors); digestKeys.delete(pinId); digestSeq.delete(pinId); stageKeys.delete(pinId); } },
      () => unregisterPark(),
      () => parkAsk?.settle('already'),
      () => untrack(),
      () => releaseHeld(),
      () => cleanupDeferred(),
      () => cleanupBriefing(),
      () => cleanupAgents(),
      () => cleanupModeNote(),
      () => unregisterChatBrowser(),
      () => browserMirror?.dispose(),
      () => unsubscribePanel(),
      // The chat's panel goes with its last process (D7); a respawn in place keeps it (its successor
      // holds a token for the same pin within the grace).
      () => {
        if (!isSuper) {
          const pin = chatRegistryId;
          const t = setTimeout(() => { if (!tokensOfSession(pin).length) dropChatStage(pin); }, 5000);
          t.unref?.();
        }
      },
      () => panelDoor?.retire(),
      () => browserOverride?.dispose(),
      () => removeLeanMcpConfig(leanMcpPath),
      () => envelope?.dispose(),
      () => app?.dispose(),
      () => releaseAppSlot(),
      () => unwatchAuth(),
      // Its binding goes before its crew handle: no enforcer may still name a pid that is gone.
      () => crewSeat?.exited(),
      () => unregisterCrewHandle(),
      () => unregisterRequestAnswerer(),
      () => unregisterBackgroundStopper(),
      // A card result still on its way never went in: it stays held for the next live edge (K6).
      () => { for (const v of [...ownerReceiptTurns.values()]) v.resolve(false); },
      () => ownerReceiptTurns.clear(),
      () => registry?.exited(),
      () => unregisterInjector(),
      () => unlistenUndelivered(),
      () => unlistenCards(),
      // A respawn in place hands the notch's surface to its successor on the same socket.
      () => { if (!handedOff) disposeSurface(); },
      () => windowControl?.release(),
      () => forgetWindowKey(),
      () => detachInbox(),
      () => unlistenAutonomy(),
      () => unlistenLevel(),
      // The session's checkout override dies with the session. Left behind it would be answered
      // to a RESUMED conversation of the same id whose agent is back in the project root — and
      // the same holds for its write counts, which would otherwise warn a fresh pane about
      // edits made by a run that has ended.
      // (An opening that failed before its own process may name a chat still running: not its to clear.)
      () => { if (child && pinId) { clearSessionCheckout(pinId); clearSessionEdits(pinId); } },
    ];
  }

  /** The opening threw: end the process it may have started and release what it had taken. A
   *  release whose holder was not reached yet reads an uninitialised binding (ReferenceError):
   *  there is nothing to release. Any other failure is returned for the log line. */
  function undoOpen(err: unknown): string[] {
    const left: string[] = [];
    const run = (release: () => void): void => {
      try { release(); } catch (e) { if (!(e instanceof ReferenceError)) left.push(String((e as Error)?.message ?? e).slice(0, 120)); }
    };
    run(() => { alive = false; });
    // Nothing half built may read the socket or the dying process.
    run(() => { ws.off('message', onSocketFrame); ws.off('close', onSocketGone); ws.off('error', onSocketGone); });
    run(() => endUnopened(child, () => ownChatOver?.([rotatedHold])));
    run(() => mcpStop());
    run(() => mcpControl.close());
    run(() => deviceSessions.delete(deviceSession));
    run(() => { for (const f of tmpFiles) rmSync(f, { force: true }); });
    run(() => disposeSurface());
    for (const release of heldByChat()) run(release);
    // Not when an earlier process of it still runs (a respawn that failed gives the chat back to it).
    run(() => { if (!findLiveChat(pinId)) noteLeanChildFailed(`This child could not open: ${openErrorText(err)}`); });
    return left;
  }

  /** End the child: drain and reap. The terminal route kills its PTY the moment the socket
   *  closes (agent-terminal.ts's teardown); chat drains instead of killing so an in-flight turn
   *  can finish and land in the transcript, but the END state is the same: no child lives on
   *  for long. See CLOSE_LINGER_MS for the leak this closes. The conversation hold is released
   *  immediately so a re-opened tab can `--resume` without waiting out the drain (the
   *  drain-vs-resume write race this leaves open is the same documented beta limitation the
   *  terminal/chat double-attach already has). */
  function drain(why = 'eof'): void {
    if (!alive || lingerTimer || lingerKillTimer) return;
    // Why the server ended it, with what still ran (field 2026-11-22: three Super children ended
    // over running background work and no line said by which path).
    if (registry) appendOpenLog('chat_end', { session: chatRegistryId.slice(0, 8), why, turns: turnsInFlight, background: backgroundTasks, detached });
    // The phone's mirrors leave with the stdin: their reconnect lands on the successor.
    mirrors?.closeAll(MIRROR_CLOSE_ENDED, 'super ended');
    peers?.close(MIRROR_CLOSE_ENDED, 'chat ended');
    clearDetachTimers();
    if (switchStallTimer) { clearTimeout(switchStallTimer); switchStallTimer = null; }
    resumeAtReset.cancel();
    stopPing();
    // No longer adoptable (a reattach arriving now resumes in a new process instead), but still
    // listed as running and cuttable until it actually exits (D22; teardown unregisters it).
    if (live) markLiveChatDraining(live);
    releaseHeld();
    // EOF: nothing will ever write another stdin frame, and the CLI exits on its own once
    // its queue drains. An already-dead stream just means the close handler is on its way.
    try { child.stdin.end(); } catch { /* already torn down */ }
    lingerTimer = setTimeout(() => {
      lingerTimer = null;
      if (!alive) return;
      try { reapChild(child); } catch { /* already gone */ }
      lingerKillTimer = setTimeout(() => {
        lingerKillTimer = null;
        if (!alive) return;
        try { reapChild(child, 'SIGKILL'); } catch { /* already gone */ }
      }, CLOSE_KILL_GRACE_MS);
    }, closeLingerMs());
  }

  function clearDetachTimers(): void {
    if (detachIdleTimer) { clearTimeout(detachIdleTimer); detachIdleTimer = null; }
    if (detachCapTimer) { clearTimeout(detachCapTimer); detachCapTimer = null; }
  }

  /** The SERVER ends this child (a detached child's idle or busy reap, the drain on an autonomy
   *  change): nobody chose to end the job, so it is a park (K2), never a real exit. A card it
   *  holds for the owner stays open (kart-alta-yapisma-2: only a real exit withdraws one). */
  function serverDrain(why: string): void {
    if (registry) noteChildParking(chatRegistryId, { reason: why, step: heavyStepLeft(getChat(chatRegistryId)) });
    drain(why);
  }
  /** Nothing of the child's own still runs: no turn, and no background work the CLI reports (a
   *  shell, a Monitor, a background agent). Every path that ends a child for being idle asks
   *  this, never the turn count alone (owner 2026-11-23: a child waiting on its background job
   *  was ended, the job died with it, and it came back saying it was still waiting). */
  function quiet(): boolean { return turnsInFlight === 0 && backgroundTasks === 0; }
  /** (Re)arm the reaping of a DETACHED child for its current state. A no-op while attached.
   *  Idle: ended after `detachIdleMs()` (15 min) of continuous idleness. Busy: never reaped
   *  for lack of a socket, up to `detachBusyCapMs()` (4 h) of one busy run (from its socket going, or its last idle). */
  function armDetachReap(): void {
    if (!detached || !alive) return;
    // An owed account move with no window to perform it: the server performs it once quiet.
    moveOnServer();
    if (handedOff) return;
    // Waiting on an answer (an AskUserQuestion card, a permission): the turn is open but nothing
    // of its own runs, so it is never reaped while the card waits (field 2026-12-04: three
    // headless children were ended by the busy cap at 4 h, each with its question still waiting on
    // the owner, and his answer had no process to reach). The cap counts again from the answer.
    if (outstandingAsks.size > 0) {
      clearDetachTimers();
      waitingOnAnswer = true;
      return;
    }
    if (waitingOnAnswer) { waitingOnAnswer = false; detachBusyFrom = Date.now(); }
    // Its background work runs on after the turn: busy, bounded by the same 4 h cap.
    if (!quiet()) {
      if (detachIdleTimer) { clearTimeout(detachIdleTimer); detachIdleTimer = null; }
      if (!detachCapTimer) {
        const left = Math.max(0, detachBusyCapMs() - (Date.now() - Math.max(detachedAt, detachBusyFrom)));
        detachCapTimer = setTimeout(() => { detachCapTimer = null; serverDrain('detached-busy-cap'); }, left);
      }
      return;
    }
    if (detachCapTimer) { clearTimeout(detachCapTimer); detachCapTimer = null; }
    // Idle now: the next busy run's cap starts from here.
    detachBusyFrom = Date.now();
    if (!detachIdleTimer) {
      // A pane armed to resume at a reset ends like any other: its resume is on disk
      // (resume-record.ts) and the server's waker starts it again at the reset.
      detachIdleTimer = setTimeout(() => { detachIdleTimer = null; void endIdleDetached(); }, detachIdleMs());
    }
  }

  /** The idle clock ran out. A child a phone left stays ready while macOS itself says memory is
   *  fine (level 1); any doubt ends it, as it always did. */
  async function endIdleDetached(): Promise<void> {
    if (ownerDevice?.store === 'mac' && quiet() && Date.now() - detachedAt < PHONE_KEEP_MS) {
      const since = detachedAt;
      const roomy = (await readMemoryPressure()) === 1;
      // Adopted, ended or let go again while macOS was asked: that path armed its own clock.
      if (!alive || !detached || detachedAt !== since || detachIdleTimer || detachCapTimer) return;
      if (roomy) { armDetachReap(); return; }
    }
    if (quiet()) serverDrain('detached-idle'); else armDetachReap();
  }

  /**
   * Perform the owed switch here, with no window: end this child once nothing of its own runs
   * (no turn, no background work a restart would kill) and start the same conversation on the
   * account the switch chose, its held texts as its first turns (`spawnSuccessor`). Called
   * wherever the pane may have become movable: the switch said, the socket gone, a turn's end,
   * background work ending. Once, by `handedOff`.
   */
  /**
   * The ONE answer to "will the server move this pane soon?", read by everything that holds a
   * text for the move or keeps quiet about a limit (the gate's detached bypass, `limitMoving`)
   * and by the move itself. Only background work (a shell, a Monitor, a background agent) keeps a
   * pane from moving: the refused turn itself ends on its own `result`, which may come after the
   * decision (review r2), so a turn in flight never answers "no".
   */
  function serverMovesSoon(): boolean {
    return serverMoves && backgroundTasks === 0;
  }
  /** The pane can be moved now: detached, a switch owed, its turn over, nothing else running. */
  function movableOnServer(): boolean {
    return serverMovesSoon() && turnsInFlight === 0 && switchPending && !!pendingSwitchFrame && alive && detached && !stdinEnding() && respawnTo === null;
  }
  function moveOnServer(): void {
    if (serverMove || !movableOnServer()) return;
    const accountId = typeof pendingSwitchFrame?.accountId === 'string' ? pendingSwitchFrame.accountId : '';
    if (!accountId || accountId === activeAccountId) return;
    serverMove = { accountId };
    // Every message already queued on the gate is decided first (it is held for the move, never
    // lost under an ended stdin): the same wait `scheduleRespawn` makes.
    const gate = switchGate;
    void gate.then(() => {
      if (gate !== switchGate) { serverMove = null; moveOnServer(); return; }
      // A window came back meanwhile (it restarts the pane itself), or the pane got busy.
      if (!movableOnServer()) { serverMove = null; return; }
      endForServerMove(accountId);
    });
  }
  function endForServerMove(accountId: string): void {
    if (switchStallTimer) { clearTimeout(switchStallTimer); switchStallTimer = null; }
    clearDetachTimers();
    appendOpenLog('chat_account_move', { session: chatRegistryId.slice(0, 8), from: activeAccountId, to: accountId, held: heldTexts.length });
    // From here no owner text reaches this process (the injector answers `closed`, the inbox is
    // blocked): what is held is read when the successor starts.
    handedOff = true;
    mirrors?.closeAll(MIRROR_CLOSE_ENDED, 'super restarting');
    // An idle stream-json child exits on its own at stdin EOF; the kill is the backstop. Its
    // `close` starts the successor.
    try { child.stdin.end(); } catch { /* already torn down */ }
    lingerKillTimer = setTimeout(() => {
      lingerKillTimer = null;
      if (!alive) return;
      try { reapChild(child); } catch { /* already gone */ }
    }, CLOSE_KILL_GRACE_MS);
  }

  /** The pong listener of the socket being pinged, removed with the timer so repeated starts
   *  (every reattach, every Assistant hand-off) never stack listeners on a socket. */
  let pongOff: (() => void) | null = null;

  function stopPing(): void {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (pongOff) { pongOff(); pongOff = null; }
  }

  /** Ping the bound socket every `wsPingMs()` (25 s). A socket that did not answer the previous
   *  ping is terminated, so a half-open connection (the phone vanished without a FIN) becomes a
   *  detach now instead of a socket the server writes into for minutes. Pings are transport
   *  only: they never touch the live entry's activity fields. */
  function startPing(): void {
    stopPing();
    const sock = ws;
    if (typeof sock.ping !== 'function') return;
    let waiting = false;
    const isLate = lateRound(wsPingMs);
    const onPong = (): void => { waiting = false; };
    sock.on('pong', onPong);
    pongOff = () => { sock.off('pong', onPong); };
    pingTimer = setInterval(() => {
      if (sock !== ws || sock.readyState !== sock.OPEN) { stopPing(); return; }
      const late = isLate();
      if (waiting && late) return;
      if (waiting) { noteChatSocketCut(sock, 'no_pong'); try { sock.terminate(); } catch { /* already gone */ } return; }
      waiting = true;
      try { sock.ping(); } catch { /* closing */ }
    }, wsPingMs());
    pingTimer.unref?.();
  }

  function bindSocket(): void {
    ws.on('message', onSocketFrame);
    ws.on('close', onSocketGone);
    ws.on('error', onSocketGone);
    tellSocket(ws, ANSWERS_SAID);
    startPing();
  }

  /** A client's reattach: bind `next` to this very child. False when the child can no longer
   *  be adopted (exiting, draining, or handing off) — the caller then spawns a resume. */
  function adoptSocket(next: import('ws').WebSocket, how: 'halfopen' | 'takeover' | 'promote' = 'halfopen'): boolean {
    if (!alive || lingerTimer || lingerKillTimer || handedOff || deviceRevoked) return false;
    // A peer becoming the holder leaves the peer set first (its socket stays open).
    peers?.release(next);
    const prev = ws;
    prev.off('message', onSocketFrame);
    prev.off('close', onSocketGone);
    prev.off('error', onSocketGone);
    // A late error on the abandoned socket must not throw for want of a listener (one listener
    // per socket: a screen moving between holder and peer must not pile them up).
    quietErrors(prev);
    if (prev !== next && prev.readyState === prev.OPEN) {
      if (how === 'takeover' || how === 'promote') {
        // Another screen took the lead (an explicit open, or it wrote): the live screen it
        // replaces stays on as a peer, reading and free to write (owner 2026-12-20). Only a full
        // peer set closes it, and its client simply reconnects.
        if (!peers?.add(prev)) { try { prev.close(MAC_CLOSE_TAKEN_OVER, 'taken_over'); } catch { /* gone */ } }
      } else {
        // Still "open" means half-open: the client already moved to `next`.
        try { if (typeof prev.terminate === 'function') prev.terminate(); else prev.close(); } catch { /* gone */ }
      }
    }
    stopPing();
    ws = next;
    windowSeen = true;
    // Per socket: a phone socket makes its device the owner, a desktop socket clears it.
    const phoneHadIt = ownerDevice?.store === 'mac';
    ownerDevice = socketDevice.get(next) ?? null;
    // A phone taking the chat mid-turn drives that turn from here on.
    if (ownerDevice?.store === 'mac' && turnsInFlight > 0) turnDevice = ownerDevice;
    // The Mac OPENING it on purpose (an explicit takeover) answers for the turn from here on, as
    // before; a Mac that merely wrote into it (`promote`) or a holder handed over does not.
    else if (how === 'takeover' && !socketDevice.has(next)) turnDevice = null;
    // The Mac took it back from the phone: the phone's hold is released (K6 `held:phone`).
    if (phoneHadIt && ownerDevice?.store !== 'mac') phoneLetGo();
    detached = false;
    clearDetachTimers();
    bindSocket();
    // The Super Agent's window gets its state again on every reattach (never polled).
    if (isSuper) superSocketAttached(chatRegistryId);
    // Tells the client it got the SAME process back and whether a turn is still running —
    // what it missed meanwhile it replays from chat-history.
    if (how !== 'promote') sendMeta({ subtype: 'reattached', adopted: true, busy: turnsInFlight > 0 });
    // A level change that came while no socket was here respawns now (it waited for one).
    if (respawnTo !== null) scheduleRespawn();
    // Born with no window key (started before the server listened): the in-place restart the MCP
    // grant uses (same conversation, same socket, held frames to the successor) gives it one, at
    // once when idle, else at the turn's end. Never left locked out of its own window.
    else if (windowKeyMissing && windowControlBaseKnown() && !mcpGrantPending) {
      console.info(`[chat] ${chatRegistryId.slice(0, 8)}: restarting in place, it was started without its window key`);
      mcpGrantPending = true;
      armMcpGrant();
    }
    if (registry) { sendMeta(cardsFrame()); flushHeld(); }
    // A spoken turn still being answered: the new socket reads the rest of it aloud.
    if (isSuper && voiceArmed) sendMeta({ subtype: 'voice_turn' });
    if (activeAccountId) sendMeta({ subtype: 'account_active', accountId: activeAccountId });
    if (app) sendMeta({ subtype: 'app_chat' });
    for (const { line } of outstandingAsks.values()) {
      try { ws.send(line); } catch { /* closing */ }
    }
    // A card the window still draws for a request settled while it was away goes now.
    tellOpenRequests();
    if (handoffRun) sendMeta(handoffProgressFrame(handoffRun));
    if (mcpLast) sendMeta({ subtype: 'mcp_status', servers: mcpLast, at: mcpLastAt });
    browserMirror?.replay();
    // A switch announced to the socket that went away is still owed: the client that just
    // arrived never read it, and without it the held messages wait for a restart nobody asks for.
    reannounceSwitch();
    return true;
  }

  /** A respawn wants this conversation. Returns its settlement, called once the open is
   *  decided: `true` = accepted (a child was spawned), `false` = refused.
   *   • Detached and idle: drained now — nothing is running that a refusal could cost.
   *   • Detached and BUSY: the hold is only LENT, so the new open can take the conversation;
   *     the drain waits for acceptance. A refused open hands the hold back and leaves the turn
   *     running and reattachable.
   *   • Attached: the next socket-gone drains instead of detaching — unless the open is refused,
   *     in which case this pane keeps its detach.
   *  A drain already started is never undone. */
  function supersedeLive(): (accepted: boolean) => void {
    let settled = false;
    const settleOnce = (fn: (accepted: boolean) => void) => (accepted: boolean): void => {
      if (settled) return;
      settled = true;
      fn(accepted);
    };
    if (detached && quiet()) { serverDrain('superseded'); return () => { /* already given up */ }; }
    if (detached) {
      // Every hold it has, the rotated conversation's too: the respawn resumes THAT one.
      const lent = ownHolds();
      for (const c of lent) liveConversations.delete(c);
      if (lent.length) holdLent = true;
      return settleOnce((accepted) => {
        // Accepted: the new process holds the conversation now; `holdLent` keeps the drain
        // from releasing its hold.
        if (accepted) { serverDrain('superseded'); return; }
        if (!holdLent || !alive) return;
        // Refused: take the holds back — unless someone else took a conversation meanwhile,
        // in which case the child stays lent and never releases them.
        if (lent.every((c) => !liveConversations.has(c))) {
          for (const c of lent) liveConversations.add(c);
          holdLent = false;
        }
      });
    }
    pendingSupersedes += 1;
    return settleOnce((accepted) => {
      if (!accepted) pendingSupersedes = Math.max(0, pendingSupersedes - 1);
    });
  }

  /** Socket gone (tab closed, app window died, network drop, phone locked). A pinned project
   *  chat DETACHES — the child keeps running, keeps the conversation, and waits to be adopted
   *  by the client's reattach; `armDetachReap` bounds how long. Everything else, and a client
   *  that said goodbye (`end`), drains exactly as before. */
  function onSocketGone(): void {
    // The notch's socket is the relay's only channel: with it gone, nothing can execute.
    disposeSurface();
    if (!alive || lingerTimer || lingerKillTimer) return;
    stopPing();
    if (!live || pendingSupersedes > 0) { drain(); return; }
    if (detached) return;   // close and error both fired
    // Another screen still has this chat open: it holds it now, even when this one closed its
    // tab (`end`): the chat ends only with its last screen.
    // A Super child (its project handed over) never passes to a phone: the phones only watch it,
    // so they are told so and another Mac window may still take it.
    const handedOverNow = !!pinId && isHandedOverChild(pinId);
    if (handedOverNow) peers?.close(MAC_CLOSE_HANDED_OVER, 'handed_over', (sock) => socketDevice.has(sock));
    const nextPeer = !deviceRevoked && !endForRespawn ? peers?.newest((sock) => !handedOverNow || !socketDevice.has(sock)) ?? null : null;
    if (nextPeer && adoptSocket(nextPeer, 'promote')) { endOnSocketGone = false; return; }
    if (endOnSocketGone) { drain(); return; }
    detached = true;
    detachedAt = Date.now();
    armDetachReap();
    // A phone that held it went away (slept, closed): its hold is released (K6 `held:phone`).
    if (socketDevice.get(ws)?.store === 'mac') phoneLetGo();
  }

  // ── claude stdout → ws (verbatim NDJSON relay) ─────────────────────────────────────
  // One watcher per session: correlating a tool_use id with the tool_result that carries the
  // path is per-conversation state, and two panes must not read each other's moves.
  const observeWorktree = createWorktreeWatcher();
  let buf = '';
  child.stdout.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf-8');
    let nl: number;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);

      // Parsed BEFORE anything is relayed (task mcp-management): an MCP control reply carries
      // every server's live config, so it goes to `mcpControl` and nowhere else — no socket, no
      // phone mirror, no observer below, no interrupt watchdog. Everything else relays verbatim
      // and comes back parsed (type/subtype only — full typed parsing is the CLIENT's job,
      // chatProtocol.ts) so the server knows when an interrupt has actually resolved.
      const obj = routeChildLine(line, {
        send: (l) => {
          if (ws.readyState === ws.OPEN) { try { ws.send(l); } catch { /* closing */ } }
          if (peers?.size && (!isSuper || mirrorCarriesLine(l))) peers.send(l);
        },
        mirror: (l) => mirrors?.line(l),
        control: (o) => mcpControl.handle(o),
        // A question card that points at something not on it ("örnekteki gibi", "as shown
        // above") never reaches the owner: the agent gets it back with what to add (owner
        // 2026-11-08). Every tool's question passes here (the T3 bridge speaks this frame).
        intercept: (o) => {
          if (ordinaryWork && o.type === 'control_request' && typeof o.request_id === 'string') {
            const req = o.request as { subtype?: unknown; tool_name?: unknown; input?: unknown } | undefined;
            if (req?.subtype === 'can_use_tool' && typeof req.tool_name === 'string'
              && ordinaryWorkAllows(req.tool_name, req.input, { cwd: projectRoot, roots: ordinaryRoots })) {
              writeStdin({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: { behavior: 'allow', updatedInput: (req.input && typeof req.input === 'object' ? req.input : {}) } } });
              return true;
            }
          }
          // A Plan chat's question carries the plan it asks about (owner 2026-11-12): else it
          // goes back too, with what to add (plan-question.ts).
          const off = offCardQuestionFrame(o) ?? planQuestionFrame(o, mode);
          if (!off) return false;
          writeStdin({ type: 'control_response', response: { subtype: 'success', request_id: off.requestId, response: { behavior: 'deny', message: off.message } } });
          return true;
        },
      });
      if (!obj) continue;

      registry?.observe(obj);
      browserMirror?.observe(obj);
      // After this frame's own handling has closed the turn (turnsInFlight back to 0).
      if (panelDrivesChatBrowser && obj.type === 'result' && !obj.parent_tool_use_id) setImmediate(() => noteChatTurnEnd(chatRegistryId, browserMirror));
      if (panelAttach) {
        const verb = superBrowserVerb(obj, panelAttach.server);
        if (verb) noteSuperBrowserCall(projectRoot, verb);
        // The turn's end lets an owner's close of the Browser tab go through (it waits for the job).
        else if (obj.type === 'result' && !obj.parent_tool_use_id) noteSuperTurnEnd(projectRoot);
      }
      superSignals?.observe(obj);
      // A compaction drops the message that carried the briefing update (never the system prompt).
      if (isSuper && obj.type === 'system' && obj.subtype === 'compact_boundary' && !superBrief.inPrompt) superBrief.due = true;
      // ...and the full `<telegram-turn>` block: the next phone-bound turn carries it again.
      if (isSuper && obj.type === 'system' && obj.subtype === 'compact_boundary') telegramTurnHeld = null;
      // It drops a `<super-team>` a message carried too: what it holds is its system prompt's block.
      if (isSuper && obj.type === 'system' && obj.subtype === 'compact_boundary') superTeam.delivered = superTeam.inPrompt;
      if (isSuper && obj.type === 'system' && obj.subtype === 'compact_boundary') superTools.delivered = superTools.inPrompt;
      // A member's own chat keeps only its birth prompt's owner block after a compaction.
      if (ownerRef && obj.type === 'system' && obj.subtype === 'compact_boundary') ownerHold.held = ownerHold.inPrompt;
      if (ownerRef && obj.type === 'system' && obj.subtype === 'compact_boundary') watchHold.held = watchHold.inPrompt;
      if (isSuper && obj.type === 'system' && obj.subtype === 'compact_boundary') superModels.delivered = superModels.inPrompt;
      // ...and the browser note a message carried: it rides again on the next owner message.
      if (browserIdentity && obj.type === 'system' && obj.subtype === 'compact_boundary') browserHeld = null;
      if (obj.type === 'system' && obj.subtype === 'background_tasks_changed') {
        backgroundTasks = Array.isArray(obj.tasks) ? obj.tasks.length : 0;
        backgroundAgents = Array.isArray(obj.tasks) ? obj.tasks.filter((t: unknown) => !!t && typeof t === 'object' && /agent/i.test(String((t as { task_type?: unknown }).task_type ?? ''))).length : 0;
        // An MCP grant waited for the chat's background work (a dev server, a sub-agent) to end.
        if (backgroundTasks === 0) armMcpGrant();
        // A detached child's reap follows its background work: held while it runs, idle after.
        armDetachReap();
      }

      // A prompt the CLI now waits on (or no longer does) — replayed to an adopting socket.
      if (typeof obj.request_id === 'string') {
        const req = obj.request as { subtype?: unknown; tool_use_id?: unknown; tool_name?: unknown } | undefined;
        if (obj.type === 'control_request' && req?.subtype === 'can_use_tool') {
          outstandingAsks.set(obj.request_id, {
            line,
            tool: typeof req.tool_name === 'string' ? req.tool_name : 'tool',
            ...(typeof req.tool_use_id === 'string' && req.tool_use_id ? { toolUseId: req.tool_use_id } : {}),
          });
          asksChanged();
        } else if (obj.type === 'control_cancel_request') dropAsk(obj.request_id);
      }
      // A tool_result (top level or a sub-agent's) for a prompt's tool call: the CLI is done with
      // it, so the prompt is dead. Never replayed again (the registry settles it on the same frame).
      if (obj.type === 'user' && outstandingAsks.size) {
        for (const id of toolResultIds(obj)) {
          for (const [requestId, ask] of outstandingAsks) {
            if (ask.toolUseId !== id) continue;
            dropAsk(requestId);
            console.warn(`[agent-chat] ${chatRegistryId.slice(0, 8)}: a ${ask.tool} permission request closed by its tool_result (no answer reached the CLI)`);
          }
        }
      }

      // An interrupt resolves either as a `result` frame or the CLI's own control_response
      // acking the interrupt request — either is "the turn is winding down", so disarm the
      // escalation watchdog (the child's own exit is still tracked separately below).
      if (interruptWatchdog && (obj.type === 'result' || obj.type === 'control_response')) {
        clearInterruptTimers();
      }
      // …but an ack is not a turn end: an IDLE CLI acks an interrupt and sends no `result` at
      // all (measured on 2.1.301). Give a real abort the same window to land its `result`.
      if (obj.type === 'control_response' && interruptRequestId
        && (obj.response as { request_id?: unknown } | undefined)?.request_id === interruptRequestId) {
        interruptRequestId = null;
        if (interruptSettleTimer) clearTimeout(interruptSettleTimer);
        interruptSettleTimer = setTimeout(settleAfterInterrupt, INTERRUPT_WATCHDOG_MS);
      }
      if (obj.type === 'result' && obj.parent_tool_use_id === undefined && interruptSettleTimer) {
        clearTimeout(interruptSettleTimer); interruptSettleTimer = null;
      }
      // Every turn opens with `system:init`, ours or not: a frame the CLI queued behind the turn
      // that just closed, or a turn it started itself (a background task finishing). Counted so
      // a switch never restarts over it — an idle child emits no `init`, so this never opens a
      // turn that is not running.
      if (obj.type === 'system' && obj.subtype === 'init' && !obj.parent_tool_use_id && turnsInFlight === 0) {
        openTurn();
      }

      // The turn is over. Tracked HERE, from the CLI's own frame, because the client's `busy`
      // is set OPTIMISTICALLY the moment a user frame is written (chatSession.ts's `writeUser`)
      // — so it says "a turn is running" for a message auto-switch is still holding, when in
      // truth nothing was ever handed to the CLI. Only the server can tell those apart.
      // ONLY the MAIN agent's own `result` closes one of OUR turns.
      //
      // BELT AND BRACES, not a fix for an observed leak — and the distinction is worth
      // recording. A dispatched sub-agent's completion does NOT arrive as a top-level
      // `result`: it comes back as `tool_use_result` on a `user` (tool_result) frame, which
      // `chatProtocol.ts`'s `fromToolUseResult` reads and this parser ignores. So today
      // nothing parented reaches this line at all. The guard is here anyway because a turn is
      // opened only for a user frame WE wrote, and counting somebody else's `result` would
      // over-decrement and read as "nothing running" while the main agent's turn continues —
      // the ONE direction that lets the account switch restart over live work. One property
      // read is the right price for closing that direction against a future CLI change.
      if (obj.type === 'system' && obj.subtype === 'init' && typeof obj.session_id === 'string') {
        observedConversation = obj.session_id;
        if (!obj.parent_tool_use_id) holdRotated(obj.session_id);
      }
      // A member's past work (uye-gecmis-is C4b): every MAIN init names a transcript the pin held.
      if (workMember && obj.type === 'system' && obj.subtype === 'init' && !obj.parent_tool_use_id && typeof obj.session_id === 'string') {
        void noteTranscript({ slug: workMember, projectRoot }, obj.session_id, { tool: workTool, ...(pinId ? { pin: pinId } : {}) }).catch(() => undefined);
      }
      if (obj.type === 'system' && obj.subtype === 'init' && !obj.parent_tool_use_id && typeof obj.apiKeySource === 'string') {
        const first = chatApiKeySource === '';
        chatApiKeySource = obj.apiKeySource || 'none';
        // The cause init proves (a Console sign-in, an apiKeyHelper) reaches the hook now.
        if (first && mcpLast) { try { mcpWriteHealth(mcpLast); } catch { /* the next reading writes it */ } }
      }
      // The conversation id joins the crew binding (it can change without a respawn), and the
      // mode it reports is told to the registry.
      crewSeat?.init(obj);
      // A Super child's model as it really runs (its own init, a tool's default included): into
      // the record once per change, so `super state` and its card say it (inbox.ts noteChildModel).
      if (!isSuper && obj.type === 'system' && obj.subtype === 'init' && !obj.parent_tool_use_id
        && typeof obj.model === 'string' && obj.model && obj.model !== notedChildModel) {
        const m = obj.model;
        // Remembered once written: a failed write is tried again on the next init.
        void noteChildModel(chatRegistryId, m, ecoSpawn.lowered).then(() => { notedChildModel = m; }, () => { /* the record keeps what it had */ });
      }
      // An app conversation that rotated (`/clear`, a compaction, a handoff): its successor gets
      // its record from the stream itself, so the envelope holds with hooks off too.
      // Its pin keeps pointing at the live conversation, as a hook would write it. Only the main
      // thread's frames: a sub-agent's id is no rotation.
      if (appRecord && typeof obj.session_id === 'string' && obj.session_id !== appRecord.id && !obj.parent_tool_use_id
        && ((obj.type === 'system' && obj.subtype === 'init') || obj.type === 'result')) {
        const next = rotateAppChat(appRecord, obj.session_id);
        const known = next ? null : lookupAppChat(obj.session_id);
        appRecord = next ?? (known?.kind === 'record' ? known.record : appRecord);
        recordTabSession(contextRoot, pinId, obj.session_id);
      }

      // A rotation in progress moves through its stages on these same frames. Read BEFORE the
      // result block below, which may START a run: the frame that triggers a rotation must
      // not also advance it, and `turnsInFlight` must be the count before this frame closes one.
      const stageBefore = handoffRun?.stage;
      const turnsBefore = turnsInFlight;
      /** The acting turn's start, read before `closeTurn` (the rotation's carry). */
      const turnStartedBefore = turnsInFlight > 0 ? turnStartedAt : 0;
      if (handoffRun) setHandoffRun(advanceHandoffRun(handoffRun, obj, turnsInFlight));
      cardFeedback.noteFrame(obj);
      // The API REFUSED this turn. Read ONCE, here, before anything reads the frame as the
      // model's words and before the result block: the rotation below must see a refusal that
      // arrives on this very `result` frame (the dispatch further down uses the same read).
      const limit = readLimitSignal(obj);
      // The Super's own text: its line-start `<!-- re:<ref> -->` sections close what it owed him.
      // The CLI's own line (a limit refusal, an API error: `<synthetic>`) is no word of the Super's
      // and closes nothing (owner 2026-11-25: the limit line was counted as his answer).
      if (isSuper && obj.type === 'assistant' && !obj.parent_tool_use_id && !limit && !isCliOwnLine(obj)) void superSaid(chatRegistryId, assistantText(obj));
      if (obj.type === 'assistant' && !obj.parent_tool_use_id && !limit && !isCliOwnLine(obj)) lastSaidTail = assistantText(obj).slice(-4000) || lastSaidTail;
      if (mcpGrantable && obj.type === 'assistant' && !obj.parent_tool_use_id && !handedOff) grantAskedMcp(assistantText(obj));
      if (obj.type === 'assistant' && !obj.parent_tool_use_id) {
        const used = contextTokensFromUsage((obj.message as { usage?: Record<string, unknown> } | undefined)?.usage);
        if (used > 0) lastMainContext = used;
      }

      /** The ONE main-result predicate this frame uses (rotation, and the latch reset below). */
      const mainResult = obj.type === 'result' && obj.parent_tool_use_id === undefined;
      // C4a: the transcript this result belongs to is derived (queued, debounced), before any rotation.
      if (workMember && mainResult && observedConversation) queueDerive(workMember, projectRoot, observedConversation, workTool);

      if (mainResult) {
        // A Stop's own `result`, or a slow abort `result` after the Stop already settled.
        closeTurn(stopAskedThisTurn || (turnsBefore === 0 && stopSettledLate));
        // The turn may have used, broken or fixed an MCP server: read again once it settles.
        if (!scopedCard) {
          if (mcpTurnTimer) clearTimeout(mcpTurnTimer);
          mcpTurnTimer = setTimeout(() => { mcpTurnTimer = null; mcpSettle(10_000); }, 2000);
          if (mcpFollows) mcpDriftDue = true;
        }
        // An autonomy change waited for this boundary.
        // Through scheduleRespawn, never straight to respawnInPlace: a message may still be
        // deciding in the switch gate (an account probe takes seconds), and ending stdin under
        // it would lose it.
        if (respawnTo !== null && turnsInFlight === 0) setImmediate(scheduleRespawn);
        // A pending MCP grant arms at this boundary (when no background work runs).
        if (mcpGrantPending && turnsInFlight === 0) setImmediate(armMcpGrant);
        // The browser switch moved during the turn: the respawn is owed at this idle end (C4).
        if (browserIdentity && turnsInFlight === 0) setImmediate(() => { armBrowserRespawn(); });

        // The rotated Super Agent's fresh session finished its first turn: it has read its
        // handoff, so the inbox may deliver again (handoff-rotation.ts).
        if (isSuper && isRotating(chatRegistryId) && rotationFinished(stageBefore, turnsBefore)) stopRotating(chatRegistryId);

        // ── Context handoff: rotate this pane into a fresh session ────────────
        //
        // The agent ran `dreamcontext tasks handoff <slug>` (or the Super Agent `super handoff`),
        // which wrote a record keyed by THIS pane; or the super's "New session" turn ended with
        // none, and the fallback runs. A turn boundary is the only safe place to act on it:
        // `/clear` mid-turn would discard work the agent is still producing. One decision per
        // frame, in handoff-rotation.ts.
        try {
          handleRotationAtResult({
            contextRoot,
            pane: pinId,
            isSuper,
            frame: obj,
            isLimit: limitHitThisTurn || !!limit,
            observedConversation,
            lastMainContext,
            turnStartedAt: turnStartedBefore,
            writeUserTurn: (text) => {
              syncSuperModel();
              openTurn();
              const models = superModelsBlockFor(text);
              const wroteTurn = writeStdin({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }, ...(models.block ? [{ type: 'text' as const, text: models.block }] : [])] } });
              if (wroteTurn) models.commit();
              // `/clear` starts a fresh conversation on THIS spawn's system prompt: it holds this
              // spawn's team block, whatever an earlier message delivered.
              if (isSuper && text === '/clear' && wroteTurn) superTeamCleared();
              if (ownerRef && text === '/clear' && wroteTurn) ownerHold.inPrompt = ownerHold.held = spawnOwnerFp;
              if (ownerRef && text === '/clear' && wroteTurn) watchHold.inPrompt = watchHold.held = spawnWatchFp;
              browserNoteCleared(text, wroteTurn);
            },
            // Its own frame, not the branch notice's one-liner: the chat draws the run as it
            // happens (handoff-progress.ts), so "it is happening" is on screen from now on.
            startRun: (run) => setHandoffRun(run),
          });
        } catch (handoffErr) {
          // A failed rotation must leave the pane exactly as it was — still usable,
          // just not rotated. The agent can always hand off again.
          const message = (handoffErr as Error).message;
          const failed = handoffRun ? failHandoffRun(handoffRun, message) : null;
          if (failed) setHandoffRun(failed);
          else sendMeta(handoffProgressFrame({ id: Date.now(), stage: 'failed', task: '', title: '', message }));
          if (isSuper) stopRotating(chatRegistryId);
        }

        // A card the chat skipped in this answer goes back to the agent as one hidden turn, so it
        // sends the card again by the rules and stops telling the owner it is there (card-feedback.ts).
        // Only after a turn that ended cleanly, with nothing about to rotate, restart or wait behind it.
        // Stop ends a turn as subtype `success` with terminal_reason `aborted_*`: that is not clean.
        // A pending account switch, held owner texts or a closing stdin each mean another writer
        // (the next child, the held message) owns the next turn, so the hidden one is not written.
        const cleanEnd = endedClean({
          subtype: obj.subtype, isError: obj.is_error === true, terminalReason: obj.terminal_reason,
          stopAsked: stopAskedThisTurn, limited: !!limit || limitHitThisTurn,
          rotating: !!handoffRun && handoffRun.stage !== 'done' && handoffRun.stage !== 'failed',
          respawning: respawnTo !== null, turnsInFlight, switchPending, heldTexts: heldTexts.length, stdinEnding: stdinEnding(),
        });
        stopAskedThisTurn = false;
        const feedback = cardFeedback.atResult(cleanEnd);
        if (feedback) {
          // A server-written turn into the Super ends with his language like every other one
          // (owner-language.ts): this note tells it to speak to him, and it is English.
          const told = isSuper ? withOwnerLanguage(feedback, superKnownLanguage(chatRegistryId)) : feedback;
          syncSuperModel();
          openTurn();
          const models = superModelsBlockFor(told);
          if (!writeStdin({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: told }, ...(models.block ? [{ type: 'text' as const, text: models.block }] : [])] } })) closeTurn();
          else models.commit();
        }
      }

      // The API REFUSED this turn. Read before anything else acts on the frame, because this
      // is the only account signal on the whole surface that is an observation rather than a
      // forecast — see `claude-limit-signal.ts` for the frame and why the forecast alone was
      // not enough. `onLimitRejected` writes the refusal down and moves the turn; it does
      // nothing at all when there is nowhere to move it to.
      //
      // A SUB-AGENT's rejection counts too, and deliberately so: it drew on the same account
      // quota, and the main turn it belongs to is about to fail for the same reason. (`limit`
      // was read once, above the result block.)
      // Every turn states this account's usage exactly; kept, so the panel and the chooser read
      // what the account said a moment ago rather than a cache up to an hour old.
      // A bridge tool's limits and sign-in are its own accounts' (W2): Claude's observers stay off it.
      if (obj.type === 'rate_limit_event' && !bridgeTool) noteTurnUsage(obj);
      if (bridgeTool) { if (isAccountTool(bridgeTool)) onToolFrame(obj); }
      else if (limit) onLimitRejected(limit);
      else if (!obj.parent_tool_use_id && isAuthFailureFrame(obj)) onAuthFailed();
      else if (obj.type === 'assistant' && !obj.parent_tool_use_id) turnProgressed = true;
      // The turn's clean end settles its Telegram refs (E1, F3): a refused turn keeps them, so
      // its resend or continue text still writes `via="telegram"` and routes the answer.
      if (mainResult && turnsInFlight === 0 && turnTelegramRefs.size) {
        if (!limit && !limitHitThisTurn && !authFailedTurn && !isAuthFailureFrame(obj)) {
          for (const ref of turnTelegramRefs) telegramRefs.settle(chatRegistryId, ref);
        }
        turnTelegramRefs.clear();
      }
      // A turn that went through says the account is signed in again (claude-signed-out.ts).
      if (obj.type === 'result' && !obj.parent_tool_use_id) {
        if (!bridgeTool && !authFailedTurn && obj.is_error !== true && activeAccountId) clearSignedOut(activeAccountId);
        authFailedTurn = false;
      }
      // After this frame's own refusal was dispatched (it may set the latch again): the turn is over.
      if (mainResult) limitHitThisTurn = false;
      // D3: the frames held during a handoff turn go now, through the admission, after the
      // rotation (acted, none or thrown) and after `onLimitRejected` (an owed switch takes them).
      if (mainResult) releaseHandoffHeld();
      // Only AFTER the refusal was read: it can arrive on this very `result` frame. Past the
      // turn's end the text has been answered, so a LATER refusal (a background task's turn,
      // which no user frame of ours opened) must not resubmit it.
      if (obj.type === 'result' && obj.parent_tool_use_id === undefined && turnsInFlight === 0) {
        lastSentText = null;
      }

      // Refresh the project's slash-command cache from the authoritative source every time
      // the CLI reports one, so a NEW session can be handed the list before its first turn
      // (see the cache's header note for why the stream alone can't do that).
      if (obj.type === 'system' && obj.subtype === 'init' && Array.isArray(obj.slash_commands)) {
        const list = obj.slash_commands.filter((c): c is string => typeof c === 'string' && !!c);
        if (list.length) writeSlashCache(contextRoot, list);
      }

      // Which CHECKOUT this session is working in. `EnterWorktree` moves the agent out of the
      // directory it was spawned in, and until this landed the shelf went on reporting the one
      // it had left — see src/lib/session-cwd.ts for the bug, src/server/worktree-frames.ts
      // for the frame shapes. A move the registry refuses simply doesn't happen: the session
      // keeps its previous checkout rather than gaining a wrong one.
      if (pinId) {
        const move = observeWorktree(obj);
        if (move?.kind === 'enter') enterSessionCheckout(pinId, move.dir, projectRoot);
        else if (move?.kind === 'exit') exitSessionCheckout(pinId);

        // WHERE the writes are landing, which is the answer for a session that declares
        // nothing at all. Counted here and never acted on — the shelf reports the
        // disagreement, it does not follow it (src/lib/session-edits.ts).
        for (const path of readEditPaths(obj)) recordSessionEdit(pinId, path, projectRoot);

        // …and the checkout the agent DECLARED, for the work it is doing somewhere its cwd
        // never went — see checkout-directive.ts. Answered on the same banner the fresh-start
        // guard uses, because a refusal the agent cannot see is a claim it will keep making.
        const said = readCheckoutDirective(obj);
        if (said?.kind === 'reset') {
          exitSessionCheckout(pinId);
          sendMeta({ subtype: 'branch_start', kind: 'moved', message: describeCheckoutReset() });
        } else if (said?.kind === 'set') {
          const ok = enterSessionCheckout(pinId, said.dir, projectRoot, { claim: true });
          // Re-read rather than trust the memo: a claim is worth a sentence naming the branch
          // it landed on, and that reading is 12s stale exactly when the agent just moved.
          // Read off the event loop: a sync read here stalled every other stream mid-frame.
          if (ok) {
            forgetSessionFacts(said.dir);
            void readSessionFactsAsync(said.dir, Date.now(), projectRoot).then((facts) => {
              sendMeta({ subtype: 'branch_start', kind: 'moved', message: describeCheckoutClaim(said.dir, facts) });
            });
          } else {
            sendMeta({ subtype: 'branch_start', kind: 'failed', message: describeCheckoutClaim(said.dir, null) });
          }
        }
      }
    }
  });

  let stderrTail = '';
  child.stderr.on('data', (chunk: Buffer) => { stderrTail = (stderrTail + chunk.toString('utf-8')).slice(-4000); });

  child.on('error', (err) => {
    teardown();
    if (handedOff) { spawnSuccessor(); return; }
    noteLeanChildFailed(`Couldn't start ${bridgeTool ?? 'claude'}: ${err.message}`);
    sendMeta({ subtype: 'error', message: `Couldn't start claude: ${err.message}` });
    try { ws.close(); } catch { /* already closed */ }
  });

  child.on('close', (code, signal) => {
    ownChatOver?.([rotatedHold]);
    if (panelAttach) noteSuperTurnEnd(projectRoot);
    // How it ended, with what still ran: a signal nobody here sent (macOS under memory pressure)
    // reads apart from the server's own end (`chat_end`).
    if (registry) appendOpenLog('chat_exit', { session: chatRegistryId.slice(0, 8), code, signal: signal ?? null, turns: turnsInFlight, background: backgroundTasks });
    mcpStop();
    mcpControl.close();
    teardown();
    // Before the respawn's early return too: a successor starts with no handoff run, so nothing
    // would ever end this process's rotation hold but the 120 s cap.
    if (isSuper) { clearFresh(chatRegistryId); stopRotating(chatRegistryId); }
    // A respawn in place: the peers reconnect and land on the successor.
    if (handedOff) { peers?.close(MIRROR_CLOSE_ENDED, 'chat restarting'); spawnSuccessor(); return; }
    if (handoffRun) setHandoffRun(failHandoffRun(handoffRun, 'The session exited before the fresh one answered.'));
    sendMeta({ subtype: 'exit', code });
    const stderrMessage = withoutShellJobControlNoise(stderrTail).trim();
    if (code !== 0 && stderrMessage) {
      sendMeta({ subtype: 'error', message: stderrMessage });
    }
    // A new child that failed on its own before saying which conversation it is never started. A
    // resumed one waits silently for its first frame, and a signal (null, or 128+n through the
    // shell) is somebody ending it, not a failure.
    if (code !== null && code !== 0 && code <= 128 && !observedConversation && !resumeTarget) noteLeanChildFailed(stderrMessage.slice(-500) || `It exited with code ${code} before its first reply.`);
    try { ws.close(); } catch { /* already closed */ }
    // The peers were told the exit above: their clients show the chat ended, as the holder's does.
    peers?.close(1000, 'chat ended');
  });

  // ── Auto-switch: move the turn to another account BEFORE the limit lands ───────────
  //
  // WHY BEFORE: a threshold that fires AFTER the limit is exceeded switches only once the
  // user has already seen the error, which is the failure this feature exists to remove.
  //
  // WHY TWO THRESHOLDS: the `/usage` probe is FREE (measured: num_turns 0, cost 0, ~1.1s),
  // which is what lets the SWITCH threshold sit high — and a high switch threshold is what
  // stops a session being moved off its own account for no reason.
  //
  // THE MESSAGE IS NEVER SWALLOWED. If no candidate qualifies, the turn goes out on the
  // current account and the honest limit error surfaces with the earliest reset time beside
  // it. Eating a user's turn in order to hide a limit is worse than the limit.
  let switchPending = false;
  /**
   * The switch last announced, kept so it can be SAID AGAIN. A frame said once is a frame that
   * can be missed: a socket that reattached after it, or a client still gated on a turn that
   * has since ended. Re-sent at every turn boundary and on every reattach while the restart is
   * owed (`reannounceSwitch`). Held without its texts — those are `heldTexts`, re-read per send.
   */
  let pendingSwitchFrame: Record<string, unknown> | null = null;
  /**
   * Every owner message held for the restart, in the order typed.
   *
   * Until 2026-10-04 only the FIRST was held: a message arriving while a restart was owed went
   * out on the current account — the account that had just refused. Observed that day on four
   * panes at once: a weekly limit landed, the restart never came, and every "devam" / "alo" for
   * thirteen minutes earned the same "You've hit your weekly limit" while three accounts sat
   * idle. A message typed into a known wall is not "never swallowed"; it is swallowed with a
   * receipt. Each one now joins the restart instead, and the client resubmits all of them.
   */
  let heldTexts: string[] = [];
  /** Fires when an owed restart has not happened long after the turn boundary — see
   *  `releaseStalledSwitch`. */
  let switchStallTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set once a restart was owed and never came. From then on this process REPORTS limits and
   *  moves nothing: whatever is broken on the client side will not be fixed by announcing
   *  another restart it cannot perform, and holding messages for it would lose them. */
  let switchAbandoned = false;

  /** stdin is ended or about to be: a draining pane (`drain`) or one handed to its successor
   *  (`respawnInPlace`). Nothing may be written to it, and no restart is owed by it any more. */
  const stdinEnding = (): boolean => !!(lingerTimer || lingerKillTimer || handedOff);

  /** (Re)send the owed switch with the texts held so far and the CLI's REAL turn state. */
  const reannounceSwitch = (): void => {
    if (!switchPending || !pendingSwitchFrame || stdinEnding()) return;
    sendMeta({
      ...pendingSwitchFrame,
      turnInFlight: turnsInFlight > 0,
      ...(heldTexts.length > 0 ? { pendingText: heldTexts[0], pendingTexts: [...heldTexts] } : {}),
      // The spoken ones stay spoken through the restart (the client resubmits them, K1).
      ...(isSuper && heldTexts.some((t) => spokenTexts.has(t)) ? { pendingSpoken: heldTexts.filter((t) => spokenTexts.has(t)) } : {}),
    });
    armSwitchStall();
    moveOnServer();
  };

  /** Start the stall clock — only at a turn boundary, only while a socket is attached (a
   *  detached pane cannot restart, and a reattach re-announces). */
  const armSwitchStall = (): void => {
    if (switchStallTimer) { clearTimeout(switchStallTimer); switchStallTimer = null; }
    if (!switchPending || !alive || detached || stdinEnding() || turnsInFlight > 0) return;
    switchStallTimer = setTimeout(releaseStalledSwitch, SWITCH_STALL_MS);
    switchStallTimer.unref?.();
  };

  /**
   * The owed restart never came. Give the held messages to THIS process rather than keep them
   * from everyone: on an account that refused they earn the honest limit error, which beats a
   * message that silently never ran. Then stop moving this pane at all (`switchAbandoned`).
   */
  const releaseStalledSwitch = (): void => {
    switchStallTimer = null;
    // A pane that restarted is draining this child (its socket ended on purpose), so `detached`
    // is false and `alive` still true: writing now would hit an ended stdin, which Node reports
    // as an asynchronous 'error' event no try/catch can see.
    if (!alive || !switchPending || detached || stdinEnding() || turnsInFlight > 0) return;
    console.warn(`[agent-chat] account switch to ${String(pendingSwitchFrame?.accountId)} was announced but never performed; sending ${heldTexts.length} held message(s) on ${activeAccountId}`);
    const texts = heldTexts;
    heldTexts = [];
    switchPending = false;
    pendingSwitchFrame = null;
    switchAbandoned = true;
    // Retract the notice the client holds: the reducer replaces it wholesale, so a client that
    // missed the boundary frame cannot perform the stale move later and resubmit these texts
    // a second time.
    sendMeta({ subtype: 'account_switch', switched: false, reason: 'switch_stalled', accountId: activeAccountId });
    // Each with the source it arrived with (kept beside the text when it was held), once.
    for (const text of texts) writeOwnerTurn(text, takeHeldOwnerMark(chatRegistryId, text) ?? silentOwnerTurn('held-replay'));
  };

  /**
   * The tail of the evaluation chain. EVERY user frame is appended to it, so evaluation #2
   * cannot begin until #1 has finished.
   *
   * Without this, two messages typed seconds apart both entered `maybeSwitchAccount`, both
   * passed the `switchPending` check (it is only set at the very END, after a live subprocess
   * probe that can take seconds), and both decided to switch — the first one's held text was
   * then overwritten client-side by the second frame and LOST, having never been written to
   * stdin either. Serialising also preserves the user's own message order, which a race
   * could not promise.
   */
  let switchGate: Promise<unknown> = Promise.resolve();

  /**
   * When this pane last spent a probe on a reading too old to TRUST (as opposed to one that
   * looks near a limit). Per pane on purpose: no module state to reason about, and one pane's
   * blind spell cannot silence another's check.
   */
  let lastBlindProbeAt = 0;

  /**
   * Is this conversation small enough that moving it to ANY account costs little? See
   * `CHEAP_MOVE_MAX_CONTEXT_TOKENS`. Before the first answer the size is unknown: a fresh session
   * is small, but a resumed one carries its whole transcript and is not.
   */
  const contextIsCheapToMove = (): boolean => (lastMainContext > 0
    ? lastMainContext < CHEAP_MOVE_MAX_CONTEXT_TOKENS
    : !resumeTarget);

  /** One `rate_limit_event`: record the reading, and end a refusal the API has just outlived. */
  const noteTurnUsage = (frame: unknown): void => {
    const reading = readUsageMeterFrame(frame);
    // Never under an account's name while its folder is signed in as another account: the
    // frame measures whoever is signed in, and the meter is keyed by folder, not by account.
    if (reading && otherAccountSignedIn(accountConfigDir) === null) recordUsageMeter(accountConfigDir, reading);
    // The API just SERVED a turn here with room in the window it once refused, so that refusal
    // is over — an estimated 20-minute exile, or a window that reopened early. Narrow on purpose
    // (`meterEndsRefusal`): a weekly or per-model refusal, or one a few seconds old, stands.
    const refusal = activeAccountId ? readAccountRejections()[activeAccountId] : undefined;
    if (refusal && meterEndsRefusal(frame, refusal)) clearAccountRejection(activeAccountId);
  };

  /**
   * Where this pane should go home to, or null. Home is the account a new chat would open on
   * now (`chatSpawnAccount` — disk only, no probe), and the move is taken only when ALL hold:
   *   • nothing forces it — this is the unforced path, so it is never worth an expensive move;
   *   • it is cheap: the context is small (`contextIsCheapToMove` — a new session, or just
   *     after a handoff or compaction), so the uncached re-read on the new account is small;
   *   • the system placed this pane (`autoPlacedAccounts`): a hand-picked account stays put;
   *   • home is HIGHER in the owner's list than where the pane is. Only ever up, so two
   *     accounts can never trade a pane back and forth.
   * A pane the owner put on an account by hand (`handPickedAccounts`) and a limit later forced
   * off goes home to THAT account, once it has room, wherever it sits in the list.
   */
  const comeHomeTarget = (): string | null => {
    if (isAssistant || !contextIsCheapToMove()) return null;
    if (autoPlacedAccounts.get(pinId) !== activeAccountId) return null;
    const accounts = listClaudeAccounts();
    const picked = handPickedAccounts.get(pinId);
    const pickedAccount = picked ? accounts.find((a) => a.id === picked) : undefined;
    if (picked && !pickedAccount) handPickedAccounts.delete(pinId);   // removed from the register
    let home: string;
    if (pickedAccount) {
      if (pickedAccount.id === activeAccountId || readAccountRejections()[pickedAccount.id]) return null;
      let reading: UsageLimitsResponse = { limits: [], fetchedAtMs: null };
      try { reading = readUsageLimits(accountDecisionDir(pickedAccount)); } catch { /* unread: no proof it is full */ }
      if (provenPastThreshold(reading)) return null;
      home = pickedAccount.id;
    } else {
      const next = chatSpawnAccount().id;
      if (!next || next === activeAccountId) return null;
      home = next;
    }
    // Never straight back onto the account this pane was just forced off (`forcedOffAccounts`),
    // until its window resets or it has served a turn since with clear room.
    const forced = forcedOffAccounts.get(pinId);
    if (forced && Date.now() >= forced.until) forcedOffAccounts.delete(pinId);
    else if (forced && forced.accountId === home) {
      const target = accounts.find((a) => a.id === home);
      const served = target ? readUsageMeter(accountDecisionDir(target)) : null;
      if (!meterShowsRoomSince(served, forced.at, SWITCH_THRESHOLD_PERCENT, COME_HOME_MARGIN_PERCENT)) return null;
    }
    if (pickedAccount) return home;
    const order = accounts.map((a) => a.id);
    const here = order.indexOf(activeAccountId);
    const there = order.indexOf(home);
    return there >= 0 && (here < 0 || there < here) ? home : null;
  };

  /**
   * Ask every account where the next turn should go, and announce the answer.
   *
   * Extracted so the PRE-EMPTIVE path (percent nearing the threshold) and the POST-HOC path
   * (the API refused a turn) reach the same decision through the same code. They differ only
   * in what woke them and in what they tell the user — never in how the winner is picked, so
   * a rule fixed for one is fixed for both.
   *
   * Returns true when a restart was announced and the caller must not send the turn.
   */
  const decideAndAnnounce = async (
    text: string,
    cause: SwitchCause,
    activeReading: AccountReading,
    /** When the account we are LEAVING comes back, when a recorded refusal says so. Carried
     *  so `limit_known` can name the time instead of only the fact. */
    previousResetAt?: number,
    /** False for a text the client must NOT resubmit (an Assistant wake message): the switch
     *  is still announced, but without `pendingText`, so the client never enqueues it as a
     *  turn of its own. The inbox's owner redelivers it to the restarted chat instead. */
    resubmit = true,
  ): Promise<boolean> => {
    const accounts = listClaudeAccounts();
    // Read every candidate. The active account's reading is passed in rather than re-probed.
    const readings = await Promise.all(accounts.map(async (acc): Promise<AccountReading> => {
      const dir = accountDecisionDir(acc);
      if (dir === accountConfigDir) return { ...activeReading, id: acc.id };
      const outcome = await readAccountForDecision(dir);
      return outcome.status === 'ok'
        ? { id: acc.id, limits: outcome.limits }
        : { id: acc.id, problem: outcome.status };
    }));
    if (!alive) return true;

    let choice = chooseAccount(readings, {
      threshold: SWITCH_THRESHOLD_PERCENT,
      currentId: activeAccountId,
      preferredId: accounts.find((a) => a.preferred)?.id ?? null,
      // The register's own order IS the user's priority (Settings → Agents, drag to reorder).
      orderedIds: accounts.map((a) => a.id),
      rejectedUntil: readAccountRejections(),
      // Read at DECISION time, not at spawn time: a mode changed in Settings takes effect on
      // the next turn of every open pane, without a restart.
      strategy: switchStrategyFor(),
      weights: switchWeightsFor(),
      // A conversation carrying a large context moves inside its organization when it can: the
      // prompt cache is the organization's, so there the move costs no re-read
      // (`CHEAP_MOVE_MAX_CONTEXT_TOKENS`).
      ...(contextIsCheapToMove() ? {} : {
        keepOrg: accounts.find((a) => a.id === activeAccountId)?.organizationUuid || null,
        orgOf: Object.fromEntries(accounts.map((a) => [a.id, a.organizationUuid])),
      }),
    });

    // Nothing under the switch line, but an account past it still serves (`AT_LIMIT_PERCENT`
    // is the one definition of full). Work goes there, or stays here, and nothing calls every
    // account full: owner 2026-11-29, "tüm hesaplar limitte diyor ama değil?" at a 97% week.
    const room = choice.accountId === null ? pickRoomLeft(choice, activeAccountId, accounts.map((a) => a.id)) : null;
    if (room && room.id === activeAccountId) {
      if (cause !== 'limit_near') return false;
      sendMeta({
        subtype: 'account_switch',
        switched: false,
        reason: 'all_near',
        accountId: activeAccountId,
        rejected: choice.rejected.filter((r) => r.id !== activeAccountId),
        ...livePercents(activeReading.limits),
        ...(choice.earliestResetAt === undefined ? {} : { earliestResetAt: choice.earliestResetAt }),
      });
      return false;
    }
    if (room) {
      choice = {
        accountId: room.id,
        rejected: choice.rejected.filter((r) => r.id !== room.id),
        ...livePercents(readings.find((r) => r.id === room.id)?.limits),
      };
    }

    // Nothing eligible, or the winner is the account we are already on.
    if (choice.accountId === null || choice.accountId === activeAccountId) {
      // A pre-emptive "stay put" is silent — nothing happened worth a banner. A POST-HOC one
      // is not: the user is looking at a failed turn and is owed the reason plus, when we
      // know it, the time it comes back.
      if (choice.accountId === null || cause === 'limit_hit' || cause === 'limit_known') {
        // The notch says so too: the owner may be nowhere near this pane (notch-inbox.ts).
        if (choice.accountId === null) {
          recordAccountSwitch({
            fromAccountId: activeAccountId, toAccountId: null, exhausted: true,
            vault: isAssistant ? null : vaultName,
            sessionId: isAssistant ? null : registry?.sessionId ?? null,
            until: choice.earliestResetAt ?? null,
          });
        }
        sendMeta({
          subtype: 'account_switch',
          switched: false,
          reason: choice.accountId === null ? 'all_exhausted' : 'stayed_put',
          accountId: activeAccountId,
          rejected: choice.rejected,
          ...(choice.earliestResetAt === undefined ? {} : { earliestResetAt: choice.earliestResetAt }),
        });
        if (choice.accountId === null) armResumeAtReset(choice.earliestResetAt, activeAccountId, 'claude');
      }
      return false;
    }

    // A DELIBERATE cross-account switch. Deliberately NOT `auth_changed`: that frame is the
    // single-HOME watcher's "the machine's account changed under us" signal, and this event
    // never touches `~/.claude.json`, so that fingerprint could not move even in principle.
    // The client restarts the conversation on the named account at the TURN BOUNDARY and
    // resubmits the held text.
    // When the window that forces this move reopens, for `forcedOffAccounts`: the latest reset
    // among the active account's windows at or past the threshold.
    const now = Date.now();
    const binding = (activeReading.limits?.limits ?? [])
      .filter((l) => l.resetsAt > now && (l.percent >= SWITCH_THRESHOLD_PERCENT || l.lockedReason))
      .map((l) => l.resetsAt);
    return announceMove(choice, cause, text, resubmit, previousResetAt, binding.length > 0 ? Math.max(...binding) : undefined);
  };

  /**
   * Announce a move to `choice.accountId`: hold the turn, tell the client where it goes, and let
   * the turn boundary perform it. Shared by the chooser's decision above and by coming home,
   * which needs no chooser round (its target is the account a new chat would open on).
   */
  const announceMove = (
    choice: Pick<ChooseResult, 'accountId' | 'sessionPercent' | 'weeklyPercent' | 'unmeasured' | 'rejected'>,
    cause: SwitchCause,
    text: string,
    resubmit: boolean,
    previousResetAt?: number,
    /** When the window forcing this move reopens, if known (see `forcedOffAccounts`). */
    forcedOffResetAt?: number,
  ): boolean => {
    const target = listClaudeAccounts().find((a) => a.id === choice.accountId);
    if (!target) return false;
    switchPending = true;
    recordAccountSwitch({
      fromAccountId: activeAccountId, toAccountId: target.id,
      vault: isAssistant ? null : vaultName,
      sessionId: isAssistant ? null : registry?.sessionId ?? null,
      until: previousResetAt ?? null,
    });
    heldTexts = resubmit && text ? [text] : [];
    // The refused message is resent after the restart: if it was spoken, it stays spoken (K1).
    if (isSuper && resubmit && text && lastSentSpoken && text === lastSentText) spokenTexts.add(text);
    // The system chose this account, so the reopened pane is still free to come home later.
    noteAutoPlaced(pinId, target.id);
    if (cause !== 'come_home' && activeAccountId) {
      // Until the window that forced it reopens; unknown (a sign-out, an unread window) → 30 min.
      const now = Date.now();
      const until = previousResetAt && previousResetAt > now ? previousResetAt : forcedOffResetAt ?? now + FORCED_OFF_DEFAULT_MS;
      noteForcedOff(pinId, { accountId: activeAccountId, at: now, until });
    }
    if (observedConversation) noteAutoPlaced(observedConversation, target.id);
    // `turnInFlight` and the held texts are added per send by `reannounceSwitch`:
    //
    // `turnInFlight` is whether a turn is REALLY running in the CLI right now. The client's
    // restart gate reads THIS, not its own optimistic `busy`: the message being held never
    // became a turn, so gating on `busy` would wait for a boundary that can never arrive. When
    // a genuinely in-flight turn IS running — a steer that landed mid-turn, a sub-agent's
    // refusal while the main turn continues — this is true and the client waits for it: that
    // turn was authorized by the old credentials and is allowed to finish on them. The frame
    // is said again with `false` the moment that turn ends, so the client never has to infer
    // the boundary from its own `busy` (which a background sub-agent's frames keep raising).
    pendingSwitchFrame = {
      subtype: 'account_switch',
      switched: true,
      reason: cause,
      accountId: choice.accountId,
      email: target.email,
      organizationName: target.organizationName,
      fromAccountId: activeAccountId,
      ...(choice.sessionPercent === undefined ? {} : { sessionPercent: choice.sessionPercent }),
      // Both windows, so the banner can never announce a fresh 5-hour window on an account
      // whose WEEK is nearly gone — the thing that made the 2026-09-10 switch look arbitrary.
      ...(choice.weeklyPercent === undefined ? {} : { weeklyPercent: choice.weeklyPercent }),
      ...(choice.unmeasured ? { unmeasured: true } : {}),
      ...(previousResetAt === undefined ? {} : { earliestResetAt: previousResetAt }),
      rejected: choice.rejected,
    };
    // The turns the client must resubmit after the restart (`pendingTexts`, oldest first;
    // `pendingText` is the first, for a client that predates the list), so none is lost.
    reannounceSwitch();
    return true;
  };

  /**
   * The POST-HOC path: the API already refused a turn.
   *
   * This exists because the pre-emptive path is a FORECAST and forecasts are wrong. Measured
   * 2026-09-05: the CLI refused a turn with "You've hit your session limit" while that same
   * account's `/usage` probe answered 6% three minutes later — so the threshold never armed,
   * the message landed as an error, and the user's "devam" walked into the identical wall.
   *
   * Two things happen here, and the FIRST matters more than the second: the refusal is
   * written down (`recordAccountRejection`), which is what stops every later turn — in this
   * pane and any other — from trusting the percentage that just lied. The switch is the
   * visible half; the memory is the half that makes it stay fixed.
   */
  const onLimitRejected = (signal: LimitSignal): void => {
    // An app chat never holds a turn or moves accounts: the limit stays on screen, written down
    // for the next open, which starts on an account with room.
    if (app) { recordAccountRejection(activeAccountId, signal); return; }
    // Before any early return: a refusal anywhere in the turn holds its rotation (only while a
    // turn of ours is open — a background task's late refusal belongs to no turn).
    if (turnsInFlight > 0) limitHitThisTurn = true;
    if (switchPending) return;
    const recorded = recordAccountRejection(activeAccountId, signal);
    // A restart this pane could not perform: the refusal is on screen as the CLI wrote it, and
    // announcing another restart would only hold messages for it again.
    if (switchAbandoned) return;

    if (!autoSwitchEnabled()) {
      // OFF still REPORTS — and reporting a limit that has ALREADY landed is worth more than
      // reporting one that is merely near, because the user is looking at a failed turn.
      sendMeta({
        subtype: 'account_switch',
        switched: false,
        reason: 'auto_switch_disabled',
        accountId: activeAccountId,
        earliestResetAt: recorded.until,
      });
      armOnRefusal(recorded, activeAccountId, 'claude');
      return;
    }
    if (listClaudeAccounts().length < 2) { armOnRefusal(recorded, activeAccountId, 'claude'); return; }   // nothing to switch to
    // A switch really happens from here on: the refused turn is not a stuck child (plan r4 D6).
    registry?.markLimited();

    // The turn that was refused may not be one WE sent: a background task finishing, or a
    // sub-agent, starts a turn inside the CLI with no user frame from us. Or it was ours but
    // had already worked for a while. Neither is replayed (`lastSentText` is cleared at every
    // turn end, and a request forty minutes in would start over); the restarted pane is told
    // to continue instead (`LIMIT_CONTINUE_TEXT`), so it does not sit idle under the refusal.
    // The Assistant keeps the old rule: its wakes are redelivered by their own owner, and a
    // resubmitted turn would clear a taint only the owner may clear.
    const text = isAssistant
      ? lastSentText
      : lastSentText && !turnProgressed ? lastSentText : continueText(LIMIT_CONTINUE_TEXT);

    // Onto the SAME serialisation chain as the pre-emptive path. A rejection frame and a
    // user frame arriving together must not both decide to switch: the gate is what makes
    // "one switch at a time" true across the two entry points rather than within each. The
    // refusal is often read twice (the synthetic reply AND its `result`), so the second one
    // finds the first's restart already owed and stands down.
    switchGate = switchGate.then(() => (switchPending
      ? false
      : decideAndAnnounce(text ?? '', 'limit_hit', { id: activeAccountId, problem: 'unknown' }, undefined, !!text)
        .catch(() => false)));
  };

  /**
   * The CLI says this account is SIGNED OUT (field 2026-10-21: sessions stalled on "/login" on
   * a lapsed account while a signed-in one sat idle). Unlike a usage limit this is no forecast
   * and nothing here can fix it, so the pane moves to a signed-in account whatever auto-switch
   * says, the same way a refused turn does; the record keeps new chats off it too.
   */
  const onAuthFailed = (): void => {
    authFailedTurn = true;
    if (activeAccountId) recordSignedOut(activeAccountId);
    // An app chat moves no account and holds no turn: the banner says it, the next open has room.
    if (app) return;
    if (switchPending || switchAbandoned) return;
    if (listClaudeAccounts().length < 2) return;   // nowhere to go: the banner says sign in
    const text = isAssistant
      ? lastSentText
      : lastSentText && !turnProgressed ? lastSentText : continueText(AUTH_CONTINUE_TEXT);
    switchGate = switchGate.then(() => (switchPending
      ? false
      : decideAndAnnounce(text ?? '', 'needs_relogin', { id: activeAccountId, problem: 'needs-relogin' }, undefined, !!text)
        .catch(() => false)));
  };

  // ── Codex accounts (Track T W2) ──────────────────────────────────────────────────────
  // The same join points as Claude's (plan r5 §4d), on Codex's own accounts: readings from the
  // bridge's live limit updates and T3's limits probe, the same chooser (`chooseTarget` →
  // `chooseAccount`) and thresholds, Codex's own refusal store. The move itself is the restart
  // every switch uses: the client reopens this pane on the target account, and since every Codex
  // account shares `~/.codex/sessions` (one continuation key, replace-session.ts) the reopened
  // pane resumes the SAME thread. Claude panes never reach anything in this block.
  // An OpenRouter model (plan openrouter-modeller D2) runs on no account: no reading, no limit, no
  // signed-out move and no auto-switch reach it.
  const accounts = isAccountTool(bridgeTool) && !(bridgeTool === 'codex' && isOpenRouterId(model)) ? toolSwitchFor(bridgeTool) : null;

  /** One frame from the Codex bridge: a live limit update, a refusal, or a turn that went through. */
  const onToolFrame = (obj: Record<string, unknown>): void => {
    if (!toolAccountId || !accounts) return;
    // An account removed while this pane runs on it: its readings are not kept (no file comes back).
    const registered = !!accounts.get(toolAccountId);
    if (obj.type === 'system' && obj.subtype === 'dc_usage' && Array.isArray(obj.windows)) {
      if (registered) accounts.recordUsage(toolAccountId, obj.windows as unknown[], typeof obj.checked_at === 'string' ? obj.checked_at : new Date().toISOString());
      return;
    }
    if (obj.type !== 'result' || obj.parent_tool_use_id) return;
    accounts.afterTurn(toolAccountId);
    const limit = obj.dc_limit as { resetsAtMs?: unknown } | undefined;
    if (limit && typeof limit === 'object') {
      onToolLimit({ window: 'unknown', resetsAtMs: typeof limit.resetsAtMs === 'number' ? limit.resetsAtMs : null, via: 'rateLimitEvent' });
      return;
    }
    if (obj.is_error !== true) { clearToolSignedOut(accounts.tool, toolAccountId); return; }
    // A failed turn on an account that is gone or signed out (removed in Settings, its sign-in
    // deleted): Claude's `onAuthFailed`, for Codex. Written down, and the pane moves to a signed-in
    // account whatever auto-switch says, since nothing here can serve it again.
    if (registered && accounts.signedIn(toolAccountId) && obj.dc_signed_out !== true) return;
    recordToolSignedOut(accounts.tool, toolAccountId);
    if (switchPending || switchAbandoned) return;
    if (!accounts.list().some((a) => a.id !== toolAccountId && a.signedIn)) return;
    const text = lastSentText && !turnProgressed ? lastSentText : continueText(accounts.limitContinueText);
    switchGate = switchGate.then(() => (switchPending
      ? false
      : decideToolAndAnnounce(text, 'needs_relogin', { id: toolAccountId, problem: 'needs-relogin' }, undefined, true).catch(() => false)));
  };

  /** Codex refused a turn for a usage limit: write it down, then move the pane if it can. */
  const onToolLimit = (signal: LimitSignal): void => {
    if (!accounts) return;
    if (turnsInFlight > 0) limitHitThisTurn = true;
    if (switchPending) return;
    const recorded = recordToolRejection(accounts.tool, toolAccountId, signal);
    if (switchAbandoned) return;
    if (!toolAutoSwitch()) {
      sendMeta({ subtype: 'account_switch', switched: false, reason: 'auto_switch_disabled', accountId: toolAccountId, tool: accounts.tool, earliestResetAt: recorded.until });
      armOnRefusal(recorded, toolAccountId, accounts.tool);
      return;
    }
    if (accounts.list().length < 2) { armOnRefusal(recorded, toolAccountId, accounts.tool); return; }
    registry?.markLimited();
    const text = lastSentText && !turnProgressed ? lastSentText : continueText(accounts.limitContinueText);
    switchGate = switchGate.then(() => (switchPending
      ? false
      : decideToolAndAnnounce(text, 'limit_hit', { id: toolAccountId, problem: 'unknown' }, recorded.until, true).catch(() => false)));
  };

  /** Before a turn goes out: move ahead of the wall when this Codex account is nearly full. */
  const maybeSwitchTool = async (text: string, resubmit: boolean): Promise<boolean> => {
    if (!toolAccountId || !accounts) return false;
    const standing = readToolRejections(accounts.tool)[toolAccountId];
    let active = accounts.limits(toolAccountId);
    if (!toolAutoSwitch()) {
      if (standing || shouldSwitchAway(active)) {
        sendMeta({ subtype: 'account_switch', switched: false, reason: 'auto_switch_disabled', accountId: toolAccountId, tool: accounts.tool, limits: active.limits, ...(standing ? { earliestResetAt: standing.until } : {}) });
      }
      return false;
    }
    if (accounts.list().length < 2) return false;
    if (standing) return decideToolAndAnnounce(text, 'limit_known', { id: toolAccountId, problem: 'unknown' }, standing.until, resubmit);
    if (toolStrategy() === 'sequential') return false;
    // The bridge reports this account's windows on every turn, so the cached reading is fresh;
    // only past the probe line is it read again for real before acting on it.
    if (!shouldProbe(active)) return false;
    const probed = await accounts.probe(toolAccountId);
    if (!alive) return true;
    if (probed.limits) active = probed.limits;
    if (probed.problem !== 'needs-relogin' && !shouldSwitchAway(active)) return false;
    return decideToolAndAnnounce(text, probed.problem === 'needs-relogin' ? 'needs_relogin' : 'limit_near',
      probed.limits ? { id: toolAccountId, limits: probed.limits } : { id: toolAccountId, problem: probed.problem ?? 'unknown' }, undefined, resubmit);
  };

  /** Choose among this tool's accounts and announce the move (Claude's `decideAndAnnounce`, for Codex). */
  const decideToolAndAnnounce = async (
    text: string, cause: SwitchCause, activeReading: AccountReading, previousResetAt: number | undefined, resubmit: boolean,
  ): Promise<boolean> => {
    if (!accounts) return false;
    let choice = await accounts.decide({ activeId: toolAccountId, active: activeReading, probe: (id) => accounts.probe(id) });
    if (!alive) return true;
    // Claude's rule (`decideAndAnnounce`): an account past the switch line still serves.
    const room = choice.target ? null : pickRoomLeft(choice, toolAccountId, accounts.list().map((a) => a.id));
    if (room && room.id === toolAccountId) {
      if (cause === 'limit_near') {
        sendMeta({
          subtype: 'account_switch', switched: false, reason: 'all_near',
          accountId: toolAccountId, tool: accounts.tool,
          rejected: choice.rejected.filter((r) => r.id !== toolAccountId),
          ...livePercents(activeReading.limits ?? accounts.limits(toolAccountId)),
          ...(choice.earliestResetAt === undefined ? {} : { earliestResetAt: choice.earliestResetAt }),
        });
      }
      return false;
    }
    if (room) {
      choice = {
        accountId: room.id, rejected: choice.rejected.filter((r) => r.id !== room.id),
        ...livePercents(accounts.limits(room.id)),
        target: { tool: accounts.tool, accountId: room.id },
      };
    }
    if (!choice.target || choice.target.accountId === toolAccountId) {
      if (!choice.target || cause === 'limit_hit' || cause === 'limit_known') {
        sendMeta({
          subtype: 'account_switch', switched: false, reason: choice.target ? 'stayed_put' : 'all_exhausted',
          accountId: toolAccountId, tool: accounts.tool, rejected: choice.rejected,
          ...(choice.earliestResetAt === undefined ? {} : { earliestResetAt: choice.earliestResetAt }),
        });
        if (!choice.target) armResumeAtReset(choice.earliestResetAt, toolAccountId, accounts.tool);
      }
      return false;
    }
    const target = accounts.get(choice.target.accountId);
    if (!target) return false;
    switchPending = true;
    heldTexts = resubmit && text ? [text] : [];
    if (isSuper && resubmit && text && lastSentSpoken && text === lastSentText) spokenTexts.add(text);
    // The restart the client performs: same tool, the target account, the SAME thread
    // (planReplacement: one continuation key across Codex accounts → resume, no handoff).
    // Accounts that are T3 instances each hold their own threads: the pane opens fresh on the
    // target and carries the old thread's end (`--carry`, computed at spawn from the tab map).
    const plan = planReplacement({ tool: accounts.tool, accountId: toolAccountId, threadId: observedConversation || '' }, choice.target);
    pendingSwitchFrame = {
      subtype: 'account_switch',
      switched: true,
      reason: cause,
      tool: accounts.tool,
      accountId: target.id,
      email: target.email,
      fromAccountId: toolAccountId,
      resumes: !plan.handoff,
      ...(choice.sessionPercent === undefined ? {} : { sessionPercent: choice.sessionPercent }),
      ...(choice.weeklyPercent === undefined ? {} : { weeklyPercent: choice.weeklyPercent }),
      ...(choice.unmeasured ? { unmeasured: true } : {}),
      ...(previousResetAt === undefined ? {} : { earliestResetAt: previousResetAt }),
      rejected: choice.rejected,
    };
    reannounceSwitch();
    return true;
  };

  /** True when the turn was HELD (a restart is coming); false when the caller should send it. */
  const maybeSwitchAccount = async (text: string, opts: { resubmit?: boolean } = {}): Promise<boolean> => {
    if (app) return false;
    // A bridge tool switches its own tool's accounts (W2), never a Claude account.
    if (bridgeTool && !isAccountTool(bridgeTool)) return false;
    const resubmit = opts.resubmit ?? true;
    // One switch at a time per conversation. An owner message arriving while a restart is owed
    // JOINS it — held, re-announced, resubmitted after the restart in typing order — instead of
    // going out on the account being left, which is (on the post-hoc path) the account that just
    // refused. A wake message (`resubmit: false`) cannot ride the restart, so it keeps the old
    // rule and goes out now.
    if (switchPending) {
      if (!resubmit) return false;
      heldTexts.push(text);
      reannounceSwitch();
      return true;
    }
    if (switchAbandoned) return false;
    if (isAccountTool(bridgeTool)) return maybeSwitchTool(text, resubmit);

    // The API's own refusal, remembered from an earlier turn (this pane or any other). It
    // OUTRANKS the percentages below, which is the point: the account that produced the
    // 2026-09-05 failure reported 6% minutes after being refused, so a threshold check alone
    // would clear it to serve again immediately.
    const standingRefusal = readAccountRejections()[activeAccountId];

    if (!autoSwitchEnabled()) {
      // OFF means REPORT, never change: the user is told the window is nearly gone and the
      // turn goes out unchanged.
      const reading = readUsageLimits(accountConfigDir);
      if (standingRefusal || shouldSwitchAway(reading)) {
        sendMeta({
          subtype: 'account_switch',
          switched: false,
          reason: 'auto_switch_disabled',
          accountId: activeAccountId,
          limits: reading.limits,
          ...(standingRefusal ? { earliestResetAt: standingRefusal.until } : {}),
        });
      }
      return false;
    }

    const accounts = listClaudeAccounts();
    // Nothing to switch TO. A single-account machine takes this branch and does no work.
    if (accounts.length < 2) return false;

    // A standing refusal skips the probe entirely — we already know this account will not
    // serve, and spending 1.2s re-asking a cache that lied is worse than useless.
    // `limit_known`, not `limit_hit`: THIS turn has not failed — an earlier one did, and we
    // are moving before trying. Telling the user their message hit a limit when it did not is
    // the same class of untruth as switching the billed account silently.
    if (standingRefusal) {
      return decideAndAnnounce(
        text, 'limit_known', { id: activeAccountId, problem: 'unknown' }, standingRefusal.until, resubmit);
    }

    // ── `sequential` stops here ───────────────────────────────────────────────────────
    // Everything below this line is the FORECAST: probe the active account, compare it to a
    // threshold, and move before the wall. That is precisely what draining in order refuses
    // to do — the top account is meant to serve until the API itself says no. Bailing here
    // also skips the probe subprocess entirely, so the mode costs nothing per message.
    //
    // The two paths that DO still move a sequential session are both above or elsewhere: the
    // standing refusal just handled, and the post-hoc `onLimitRejected` that records a
    // refusal the moment the API states one.
    //
    // KNOWN, AND THE SAME GAP BOTH MODES HAVE: a session already moved down the list does not
    // jump back the instant the top account's window reopens — nothing re-evaluates until the
    // account it is on is itself refused, and then the chooser picks the top eligible one, so
    // it walks back rather than snapping back. Closing that is the `auto-switch brings the
    // session home` task, which is where it belongs for BOTH strategies.
    // ── Coming home, where it is cheap ──────────────────────────────────────────────
    // Both modes, before either one's forecast: a pane that was moved down the list goes back
    // up when the account above it can serve again AND the conversation is still small enough
    // that the move costs little (`comeHomeTarget`). A long conversation is not moved for this;
    // its next cheap point is a handoff or a new session. Never while a turn is running: this
    // message would be a steer, and a move nothing forces must not hold it back from that turn
    // and replay it on another account after a restart.
    if (resubmit && turnsInFlight === 0) {
      const home = comeHomeTarget();
      if (home) {
        const target = accounts.find((a) => a.id === home);
        let reading: UsageLimitsResponse = { limits: [], fetchedAtMs: null };
        try { if (target) reading = readUsageLimits(accountDecisionDir(target)); } catch { /* no numbers, still a move */ }
        // Only a window still open is reported; a rolled-over one says nothing about the new one.
        const pct = (key: 'session' | 'weekly') => reading.limits.find((l) => l.key === key && l.resetsAt > Date.now())?.percent;
        const sessionPercent = pct('session');
        const weeklyPercent = pct('weekly');
        return announceMove({
          accountId: home,
          ...(sessionPercent === undefined ? {} : { sessionPercent }),
          ...(weeklyPercent === undefined ? {} : { weeklyPercent }),
          rejected: [],
        }, 'come_home', text, resubmit);
      }
    }

    if (switchStrategyFor() === 'sequential') return false;

    // A reading we cannot TRUST is not a reason to skip the check — it is the reason to make
    // it. `shouldProbe` can only answer from percentages, so an account whose cache is absent
    // or past the ceiling Claude Code itself applies (`USAGE_CACHE_MAX_AGE_MS`) took the
    // silent "nothing to see here" path and auto-switch never armed at all — the account most
    // likely to be in that state is a quiet one nobody has read for hours. The probe is free;
    // the cooldown is what stops a pane that keeps reading nothing from paying ~4s a message.
    let active = readUsageLimits(accountConfigDir);
    const blind = !usageReadingIsCurrent(active)
      && Date.now() - lastBlindProbeAt > BLIND_PROBE_COOLDOWN_MS;
    if (!blind && !shouldProbe(active)) return false;
    if (blind) lastBlindProbeAt = Date.now();

    // Past the probe threshold: refresh the ACTIVE account for real before acting on a
    // possibly stale cache.
    const activeProbe = await readAccountForDecision(accountConfigDir);
    if (!alive) return true;                       // the session went away mid-probe
    if (activeProbe.status === 'ok') active = activeProbe.limits;
    if (activeProbe.status !== 'needs-relogin' && !shouldSwitchAway(active)) return false;

    return decideAndAnnounce(
      text,
      activeProbe.status === 'needs-relogin' ? 'needs_relogin' : 'limit_near',
      activeProbe.status === 'ok'
        ? { id: activeAccountId, limits: activeProbe.limits }
        : { id: activeAccountId, problem: activeProbe.status },
      undefined,
      resubmit,
    );
  };

  // A wake message about a delegated session reaches the Assistant's CLI down the SAME chain
  // as an owner message — serialised behind it, account switch evaluated first. It carries
  // another session's text, so it taints and NEVER clears the taint (only the owner does).
  // Its text must never reach the client as `pendingText` — the client resubmits that as the
  // OWNER's turn, which would launder the taint. So a HELD wake is announced without it
  // (`resubmit: false`) and resolves false for delegations.ts to redeliver after the restart,
  // and a sent wake CLEARS `lastSentText`: a refusal of the wake turn then has nothing to
  // resubmit, rather than replaying the previous owner message in its place.
  if (isAssistant) {
    detachInbox = attachAssistantInbox({
      id: randomUUID(),
      deliver: (text) => new Promise<boolean>((resolve) => {
        // A pending autonomy respawn: redelivered to the successor, never to this process.
        if (!alive || respawnTo !== null || handedOff) return resolve(false);
        switchGate = switchGate.then(() => maybeSwitchAccount(text, { resubmit: false })
          .catch(() => false)
          .then((held) => {
            if (!alive || held) return resolve(false);
            openTurn();
            lastSentText = null;
            markTainted();
            writeStdin({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
            resolve(true);
          }));
      }),
    });
  }

  // The Super Agent's inbox (lib/super/inbox.ts): ONE injected `[super events]` turn at a time,
  // down the same chain as an owner message (account switch evaluated first), only while
  // nothing else runs. The pump decides WHEN (D7); this only writes, and says so with a
  // `super_event` frame first (the batch and its items) so the window draws the turn as one line.
  if (isSuper && pinId) {
    detachInbox = attachSuperInbox({
      id: superInboxId,
      sessionId: chatRegistryId,
      // An alive Super is reachable whether a window holds it or not (owner 2026-11-22, from
      // Telegram with the app's window closed): a closed window or a server start leaves it
      // detached, and its events (a member's request, a member's answer) still go in, written to
      // stdin by this inbox's own `deliver` (never `onWsMessage`, which reads as his message).
      attached: () => alive,
      bound: () => alive && !detached && ws.readyState === ws.OPEN,
      idle: () => turnsInFlight === 0 && !superEventTurnOpen && !stdinEnding() && respawnTo === null,
      // Event notes point at the briefing's rules only while this session holds its revision
      // (talimat-yuku K8); a member's Super (opts.agent) is never tracked: full lines.
      briefHeld: () => (opts.agent || !superBriefKnown || superBrief.due ? 'none' : superBrief.inPrompt ? 'prompt' : 'delivered'),
      deliver: (text, event, cancelled) => new Promise<boolean>((resolve) => {
        // `cancelled`: the inbox gave up waiting (a slow account switch); the items are still
        // pending there, so this turn must never be written late.
        // A move owed to another account: the event waits for the moved pane, never runs into
        // the account that refused (owner 2026-11-25: every event turn earned the limit line).
        const blocked = () => !alive || superEventTurnOpen || turnsInFlight > 0 || stdinEnding() || respawnTo !== null || handedOff || switchPending || serverMove !== null || !!cancelled?.();
        if (blocked()) return resolve(false);
        switchGate = switchGate.then(() => maybeSwitchAccount(text, { resubmit: false })
          .catch(() => false)
          .then((held) => {
            // An owner message that went first in the chain wins: this event waits for idle.
            if (held || blocked()) return resolve(false);
            const { refs: _refs, others, ...frame } = event;
            sendMeta({ subtype: SUPER_FRAME_EVENT, ...frame });
            syncSuperModel();
            openTurn();
            lastSentText = null;
            superEventTurnOpen = true;
            registry?.userSent('');
            // His Telegram reactions ride an event turn too (reactions.ts): a note, never an item.
            const reactions = takeSuperReactionBlock(chatRegistryId);
            const models = superModelsBlockFor(text);
            // Its results can reach his phone (a Telegram message's job, hands-free, he is on Telegram):
            // the Telegram rules ride last (talimat-yuku C2a), by the hub's own route.
            const tgTurn = telegramTurnFor(event.refs ?? [], [text, reactions]);
            // Not his turn: his Slack connector is closed until he writes again; what he said holds.
            noteSlackAsOwner(ledgerKeys(), { own: null, turn: false, others });
            const wrote = writeStdin({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }, ...(reactions ? [{ type: 'text' as const, text: reactions }] : []), ...(models.block ? [{ type: 'text' as const, text: models.block }] : []), ...(tgTurn ? [{ type: 'text' as const, text: tgTurn.text }] : [])] } });
            if (wrote) models.commit();
            if (tgTurn && wrote) telegramTurnHeld = tgTurn.hash;
            if (!wrote) superEventTurnOpen = false;
            // The owner's "New session" turn is out: its result rotates the pane even when the
            // super writes no handoff (handoff-rotation.ts). Only after a write that landed.
            else if (event.kind === 'fresh' && event.batch) markFreshDelivered(chatRegistryId, event.batch);
            resolve(wrote);
          }));
      }),
    });
  }


  // ── Autonomy changed under a live Assistant → respawn in place with --resume ─────────
  //
  // Permission mode and `--allowedTools` are argv, so the only way a running Assistant stops
  // pre-approving its verbs after a switch to `ask` is a new process. The socket, the notch's
  // surface and the conversation all survive: this process's socket listeners are detached,
  // it is drained (stdin EOF, killed after the grace), and a successor is started on the SAME
  // socket resuming the same conversation. Frames the notch sends in between are held and
  // replayed to the successor, so nothing typed is lost and nothing reaches the old process.
  if (isAssistant && assistantConfig) {
    const spawnedAutonomy = assistantConfig.autonomy;
    const listener = (autonomy: Autonomy): void => {
      if (!alive || handedOff) return;
      const wasPending = respawnTo !== null;
      // An MCP grant's respawn still stands when the autonomy moves back.
      respawnTo = autonomy === spawnedAutonomy ? (mcpGrantArmed ? MCP_GRANT_RESPAWN : null) : autonomy;
      if (respawnTo !== null) { scheduleRespawn(); return; }
      // Switched back before the turn ended: no respawn is coming, so the messages held for a
      // successor go to THIS process, in arrival order.
      if (wasPending) for (const raw of heldForSuccessor.splice(0)) onWsMessage(raw);
    };
    assistantAutonomyListeners.add(listener);
    unlistenAutonomy = () => { assistantAutonomyListeners.delete(listener); };
  }

  // ── A member's level changed under a live conversation → the same respawn in place ────
  //
  // Every conversation whose permission mode a member's level decides follows that level: the
  // member's own chat (Chat tab and its Super stage, `levelArgs`), its board conversations (a card,
  // capped by `card.levelMode`) and a member Super's children (capped by the member, r8-2). The
  // mode is argv, so when the level in force moves, by any path, this session re-reads it
  // (`followLevel`, the ONE check, the same expression as its spawn) and respawns with --resume:
  // at once when idle, else at its turn's end (the boundary above), so a tightening never waits
  // for the owner's next message. A route of this server says so at once (level-follow.ts); every
  // other writer is caught by the watch on the agents' files and the approvals store. A board
  // envelope (`permissionArgs`) is not a level: it is left alone.
  const levelSlugs: string[] = agentChat?.levelArgs && opts.agent ? [opts.agent]
    : card && !card.permissionArgs ? [card.manifest.slug]
      // The ambiguous mark names no member: the members it may stand for (the cap) are the ones followed.
      : opts.memberCrew ? [opts.memberCrew, ...(opts.memberCrewCap ?? [])].filter((x) => x !== AMBIGUOUS_CREW) : [];
  /** The permission mode this conversation would spawn with now, or null (an agent is gone). */
  const levelModeNow = (): string | null => {
    if (agentChat?.levelArgs && opts.agent) return agentChatLevelArgs(contextRoot, opts.agent)?.join(' ') ?? null;
    if (card && !card.permissionArgs) {
      const level = agentLevelToFollow(contextRoot, card.manifest.slug);
      return level ? narrowerMode(permissionModeFor(bypass), levelChatMode(level)) : null;
    }
    if (opts.memberCrew) return memberCrewPermissionMode(contextRoot, levelSlugs, bypass);
    return null;
  };
  if (levelSlugs.length > 0 && !isAssistant && !app) {
    // Exactly what the spawn used (the argv above), never a re-read that a change could beat.
    const spawnedLevel = agentChat?.levelArgs ? agentChat.levelArgs.join(' ')
      : card ? narrowerMode(permissionModeFor(bypass), card.levelMode)
        : memberCrewPermissionMode(contextRoot, levelSlugs, bypass);
    const followLevel = (): void => {
      if (!alive || handedOff) return;
      let now: string | null = null;
      try { now = levelModeNow(); } catch { return; }
      // The agent is gone: nothing to follow (its next spawn refuses).
      if (now === null) return;
      const wasPending = respawnTo !== null;
      // An MCP grant's respawn still stands when the level moves back (its held receipt is the successor's).
      respawnTo = now === spawnedLevel ? (mcpGrantArmed ? MCP_GRANT_RESPAWN : null) : now;
      if (respawnTo !== null) { scheduleRespawn(); return; }
      // Moved back before the turn ended: the messages held for a successor go to this process.
      if (wasPending) for (const raw of heldForSuccessor.splice(0)) onWsMessage(raw);
    };
    const watched = [...levelSlugs.flatMap((slug) => [agentPath(contextRoot, slug), globalAgentPath(slug)]), automationsRegistryPath()];
    const onFile = (): void => followLevel();
    const offRoute = onAgentLevel((root, slug) => { if (root === contextRoot && levelSlugs.includes(slug)) followLevel(); });
    for (const p of watched) watchFile(p, { persistent: false, interval: LEVEL_WATCH_MS }, onFile);
    unlistenLevel = () => { offRoute(); for (const p of watched) unwatchFile(p, onFile); };
  }

  let successorStarted = false;
  let closedDuringHandoff = false;
  // A held socket still answers the client's liveness check, or a phone back on screen would
  // replace a healthy socket mid-respawn (review r1, task baglanti-kopuyor).
  const holdFrame = (raw: Buffer | string): void => { if (!answerAppPing(ws, raw)) heldForSuccessor.push(raw); };
  const holdClose = (): void => { closedDuringHandoff = true; };

  /**
   * This chat's own `mcp` card asked for servers the project already has and this process was
   * started without (`mcpGrantFor`): it respawns in place at the turn's end with them (a lean
   * child's record keeps them for every later spawn), and, when none of them waits on the
   * owner's sign-in, its next turn is the card's own receipt (`MCP connected: …`, the first line
   * owner-wait.ts reads), so the job goes on with no owner step. A server that needs his sign-in
   * still joins (the card then offers its sign-in), and the chat waits on him as before.
   */
  function grantAskedMcp(text: string): void {
    const asked = mcpCardServers(text);
    if (!asked.length) return;
    let grant: string[] = [];
    try {
      // A lean Claude child may be granted a claude.ai connector too (`notion`); an ordinary chat
      // already carries the account's connectors, so only the project's servers are news to it.
      const known = narrowMcp && !bridgeTool ? knownChildMcp(projectRoot).all : knownMcpServers(projectRoot);
      grant = mcpGrantFor({ asked, have: [...spawnedMcp, ...mcpGranted], known, lean: !!narrowMcp });
    } catch { return; }
    if (!grant.length) return;
    mcpGranted.push(...grant);
    if (narrowMcp) void noteChildMcpGrant(chatRegistryId, grant).catch((err) => { console.warn(`[super] child ${chatRegistryId}: its MCP grant was not recorded: ${(err as Error).message}`); });
    // The card's receipt only when it is wholly true: every name it asked for is in the successor
    // and none waits on the owner's sign-in. Otherwise the card stays his (owner-wait.ts closes a
    // wait on a receipt), and the successor's live status shows what is still missing.
    const after = new Set([...spawnedMcp, ...mcpGranted]);
    let signIn: string[] = asked;
    try {
      const child = knownChildMcp(projectRoot);
      // A connector this chat's ACCOUNT is not known to have is no promise of loaded tools: no
      // receipt, the card stays the owner's and the successor's live row says what it has.
      const notHere = asked.filter((n) => { const c = child.connectors.get(n); return !!c && !child.local.has(n) && connectorOnAccount(c, mcpAccount, child.read) !== 'yes'; });
      signIn = [...childMcpNeedingSignIn(asked, child.connectors, readStatusCache()), ...notHere];
    } catch { /* unknown: no receipt */ }
    if (asked.every((n) => after.has(n)) && !signIn.length) {
      const names = mcpGranted.join(', ');
      mcpGrantReceipt = JSON.stringify({
        type: 'user',
        text: `MCP connected: ${names}\n${names} ${mcpGranted.length === 1 ? 'was' : 'were'} already set up for this project, so dreamcontext restarted this chat with ${mcpGranted.length === 1 ? 'it' : 'them'}: the tools are loaded now. Carry on with the task.`,
      });
    }
    mcpGrantPending = true;
    armMcpGrant();
  }

  /**
   * The Super's MCP set follows the project's (`mcpDrift`): once a turn ended and the reading
   * settled, a store server set up since this process started, or a claude.ai connector this
   * account's other chats saw connected since then, joins it on the grant's in-place respawn
   * (same conversation, same socket, held messages replayed). Only while the owner's socket is
   * attached, nothing runs (no turn, no background task) and no Fresh session is rotating: a
   * detached Super is never drained for it. Each reading after a spawn is judged once.
   */
  function followMcpDrift(live: McpLiveServer[]): void {
    if (!mcpFollows || !alive || handedOff || mcpGrantPending || respawnTo !== null) return;
    // Still connecting, or the owner is signing a server in through this process: the next reading decides.
    if (mcpConnecting || live.some((s) => s.status === 'pending')) return;
    mcpDriftDue = false;
    if (detached || ws.readyState !== ws.OPEN || turnsInFlight > 0 || backgroundTasks > 0) return;
    if (isRotating(chatRegistryId) || hasFreshLatch(chatRegistryId)) return;
    let drift: { store: string[]; connectors: string[] };
    try {
      const cells = !bridgeTool && mcpAccount ? readStatusCache()[mcpAccount]?.cells : null;
      drift = mcpDrift({
        configuredNow: knownMcpServers(projectRoot).keys(), spawned: spawnedMcp, granted: mcpGranted,
        live: bridgeTool ? null : live, accountCells: cells, spawnedAt: mcpSpawnedAt, tried: opts.mcpFollowed ?? [],
      });
    } catch { return; }
    if (!drift.store.length && !drift.connectors.length) return;
    mcpGranted.push(...drift.store);
    mcpFollowedNow.push(...drift.connectors);
    console.info(`[super] ${chatRegistryId}: restarting in place for MCP set up since it started (${drift.store.length + drift.connectors.length} server(s))`);
    mcpGrantPending = true;
    armMcpGrant();
  }

  /**
   * Arm a pending grant's respawn only when it can run now: no turn and no background task (ending
   * the process would kill a dev server or a background sub-agent). Before that nothing is held:
   * messages go to this process as always. Called at the grant, at a turn's end and when the
   * background work ends.
   */
  function armMcpGrant(): void {
    if (!mcpGrantPending || mcpGrantArmed || !alive || handedOff) return;
    if (turnsInFlight > 0 || backgroundTasks > 0) return;
    mcpGrantArmed = true;
    if (respawnTo === null) respawnTo = MCP_GRANT_RESPAWN;
    scheduleRespawn();
  }

  /**
   * The browser switch, or the project's Playwright server, moved under this process (plan
   * uye-kendi-tarayicisi C4): the `playwright` server it carries no longer matches what a spawn
   * would give it now. Checked at the two moments a frame enters an idle process (an owner frame,
   * an idle turn end); never mid-turn and never with background work (a respawn would end it).
   * It takes the MCP grant's in-place respawn: same conversation, same socket, the frame that
   * asked held for the successor, which carries the browser and tells the model so (D9).
   */
  function armBrowserRespawn(): boolean {
    if (!browserIdentity || !browserSpawned || !alive || handedOff) return false;
    if (mcpGrantPending || respawnTo !== null || turnsInFlight > 0 || backgroundTasks > 0) return false;
    // Only while a window holds the socket, as the Super's MCP follow: a detached process (a
    // phone's or Telegram's words, a server-run Super) is never held or drained for it; its next
    // open spawns with the browser anyway.
    if (detached || ws.readyState !== ws.OPEN) return false;
    // Never under a hand-off rotation or a sign-in running through this process (as `followMcpDrift`).
    if (mcpConnecting || isRotating(chatRegistryId) || hasFreshLatch(chatRegistryId)) return false;
    let now: ReturnType<typeof browserPlan> & { panel?: boolean };
    try { now = { ...browserPlan(browserIdentity, projectRoot), panel: mainSuperPanel && panelAttachWanted(projectRoot) && panelEndpointUp() }; } catch { return false; }
    if (!reconcileBrowser({ identity: browserIdentity, projectRoot, spawned: browserSpawned, now, variant: browserVariant, held: browserHeld }).respawn) return false;
    console.info(`[chat] ${chatRegistryId.slice(0, 8)}: restarting in place, its browser changed (${browserSpawned.resolution}/${browserSpawned.on ? 'on' : 'off'} -> ${now.resolution}/${now.on ? 'on' : 'off'})`);
    mcpGrantPending = true;
    armMcpGrant();
    return mcpGrantArmed;
  }

  /** Respawn once every message already queued on `switchGate` has been decided: a message
   *  still inside `maybeSwitchAccount` is not yet counted in `turnsInFlight`, and ending stdin
   *  under it would lose it. (Once `respawnTo` is set, the gate's tail holds, never writes.) */
  function scheduleRespawn(): void {
    const gate = switchGate;
    void gate.then(() => {
      // The gate grew while we waited: wait for its new tail too.
      if (gate !== switchGate) { scheduleRespawn(); return; }
      // Both the listener and the turn boundary may schedule; respawnInPlace's `handedOff`
      // guard makes the second a no-op, so it fires exactly once.
      if (turnsInFlight === 0) respawnInPlace();
    });
  }

  /** Hold one owner frame for the successor — or, if the successor already took over the
   *  socket, hand it straight to the successor's handler. */
  function holdForSuccessor(raw: Buffer | string): void {
    forgetSay(raw);
    if (successorStarted) ws.emit('message', raw);
    else heldForSuccessor.push(raw);
  }

  function respawnInPlace(): void {
    if (!alive || handedOff || respawnTo === null) return;
    // The socket already went (draining): the next summon spawns under the new autonomy anyway.
    if (lingerTimer || lingerKillTimer) return;
    if (ws.readyState !== ws.OPEN) {
      // Detached (pane closed, phone locked): a reattach respawns it (adoptSocket). An idle one
      // with nothing held is ended now instead, so no process keeps running at the old level
      // in the meantime; the conversation stays on disk and its next open resumes it.
      if (detached && quiet() && heldForSuccessor.length === 0 && !mcpGrantReceipt) serverDrain('autonomy-change');
      return;
    }
    handedOff = true;
    mirrors?.closeAll(MIRROR_CLOSE_ENDED, 'super restarting');
    if (switchStallTimer) { clearTimeout(switchStallTimer); switchStallTimer = null; }
    ws.off('message', onSocketFrame);
    ws.off('close', onSocketGone);
    ws.off('error', onSocketGone);
    ws.on('message', holdFrame);
    ws.on('close', holdClose);
    ws.on('error', holdClose);
    // An idle stream-json child exits on its own at stdin EOF; the kill is the backstop.
    try { child.stdin.end(); } catch { /* already torn down */ }
    lingerKillTimer = setTimeout(() => {
      lingerKillTimer = null;
      if (!alive) return;
      try { reapChild(child); } catch { /* already gone */ }
    }, CLOSE_KILL_GRACE_MS);
  }

  function spawnSuccessor(): void {
    if (successorStarted) return;
    successorStarted = true;
    if (serverMove) { spawnMovedSuccessor(serverMove.accountId); return; }
    ws.off('message', holdFrame);
    ws.off('close', holdClose);
    ws.off('error', holdClose);
    const conversation = pinId || observedConversation;
    startChatSession(ws, projectRoot, {
      ...opts,
      // A lean child's subset grows by what its card was granted (grantAskedMcp).
      ...(opts.leanMcp && mcpGranted.length ? { leanMcp: [...new Set([...opts.leanMcp, ...mcpGranted])] } : {}),
      ...(mcpFollowedNow.length ? { mcpFollowed: [...new Set([...(opts.mcpFollowed ?? []), ...mcpFollowedNow])] } : {}),
      sessionId: conversation ? '' : opts.sessionId,
      resumeId: conversation,
      initialPrompt: '',
      deferPrompt: false,
      inheritedSurfaceDispose: disposeSurface,
    });
    // An MCP grant's receipt first (its card's answer), then what was held, in arrival order.
    if (mcpGrantReceipt) ws.emit('message', mcpGrantReceipt);
    // Replayed through the successor's own handler, in arrival order.
    for (const raw of heldForSuccessor.splice(0)) ws.emit('message', raw);
    if (closedDuringHandoff) ws.emit('close');
  }

  /** The successor of a server-performed account switch (`moveOnServer`): the same conversation
   *  on the chosen account, on a socket nobody holds (as the server starts a Super for Telegram),
   *  detached as soon as its held texts are in. A window adopts it later like any detached pane.
   *  The texts arrive as the window's resubmit would, unmarked, so each takes the source it was
   *  held with (`takeHeldOwnerMark`): a Telegram message stays his Telegram message. Everything
   *  held reaches it in arrival order: an MCP grant's receipt, the texts held for the switch,
   *  then the frames held for a successor. */
  function spawnMovedSuccessor(accountId: string): void {
    const conversation = pinId || observedConversation;
    const sock = new HeadlessSocket();
    try {
      startChatSession(sock as unknown as import('ws').WebSocket, projectRoot, {
        ...opts,
        ...(opts.leanMcp && mcpGranted.length ? { leanMcp: [...new Set([...opts.leanMcp, ...mcpGranted])] } : {}),
        ...(mcpFollowedNow.length ? { mcpFollowed: [...new Set([...(opts.mcpFollowed ?? []), ...mcpFollowedNow])] } : {}),
        account: accountId,
        serverStarted: true,
        sessionId: conversation ? '' : opts.sessionId,
        resumeId: conversation,
        initialPrompt: '',
        deferPrompt: false,
      });
      if (sock.refusal === OPEN_FAILED) throw new Error(OPEN_FAILED);
    } catch (err) {
      appendOpenLog('chat_account_move_failed', { session: chatRegistryId.slice(0, 8), error: String((err as Error)?.message ?? err).slice(0, 120) });
      return;
    }
    if (mcpGrantReceipt) sock.emit('message', mcpGrantReceipt);
    for (const text of heldTexts.splice(0)) sock.emit('message', JSON.stringify({ type: 'user', text }));
    for (const raw of heldForSuccessor.splice(0)) sock.emit('message', raw);
    const t = setTimeout(() => sock.close(), 0);
    t.unref?.();
  }

  // ── ws → claude stdin (client control frames) ──────────────────────────────────────
  /** His messages said again on a new socket and still in the switch gate. */
  let saidAgainInGate = 0;
  function tellSocket(sock: import('ws').WebSocket, data: string): void {
    if (sock.readyState === sock.OPEN) { try { sock.send(data); } catch { /* closing */ } }
  }
  /** A message the chat already took (said.ts), said again by a page that never heard so: it is
   *  only answered, and no other screen hears it twice. */
  function saidBefore(sock: import('ws').WebSocket, raw: Buffer | string): boolean {
    const again = repeatedSay(raw);
    if (again) tellSocket(sock, again);
    return again !== null;
  }
  /** A frame from the HOLDER's socket. The owner's words typed there are shown on the Super
   *  Agent's phone mirrors before the chat takes them; re-entries (`onWsMessage` on a held
   *  frame) never echo twice. */
  function onSocketFrame(frame: Buffer | string): void {
    // The client's own liveness check (a phone back on screen): answered at once, transport only.
    if (answerAppPing(ws, frame)) return;
    if (saidBefore(ws, frame)) return;
    const raw = plainSay(frame);
    if (mirrors?.size && alive) {
      const text = mirrorOwnerText(raw);
      if (text !== null) mirrors.echo(text, ws);
    }
    // The other screens open on this chat show the holder's words too (owner 2026-12-20).
    if (peers?.size && alive) {
      const text = mirrorOwnerText(raw);
      if (text !== null) peers.send(ownerEchoFrame(text));
    }
    onWsMessage(raw);
  }

  function onWsMessage(frame: Buffer | string): void {
    if (!alive) return;
    const raw = plainSay(frame);
    // Defence in depth (AC3): a frame from a device that is no longer signed in acts on nothing.
    if (ownerDevice && !deviceStillValid(ownerDevice)) { revokeForDevice(); return; }
    const str = typeof raw === 'string' ? raw : raw.toString('utf-8');
    let msg: {
      type?: string; text?: string; requestId?: string; behavior?: string; updatedInput?: unknown;
      message?: string; model?: string; effort?: string; targetUuid?: string; mode?: string;
      taskId?: string; enabled?: boolean; visible?: boolean; voice?: boolean; voiceTake?: unknown; respawn?: unknown;
      source?: string; sayId?: unknown; again?: unknown;
    };
    try { msg = JSON.parse(str); } catch { return; } // malformed control frame — ignore

    // The client is closing this pane on purpose (a closed tab, a respawn): the socket's close
    // that follows ends the child as it always did, instead of detaching it for a reattach.
    // A respawn in place (an account, mode or Resume change) ends it HERE even with another screen
    // open: the successor is this conversation, and a peer reconnects onto it.
    if (msg.type === 'end') { endOnSocketGone = true; if (msg.respawn === true) endForRespawn = true; if (registry) noteChildEnding(chatRegistryId); return; }

    // MCP status and sign-in (task mcp-management), desktop-held sockets only.
    if (msg.type === 'mcpConnect' || msg.type === 'mcpReconnect' || msg.type === 'mcpRefresh') { onMcpMessage(msg as { type: string; name?: unknown }); return; }

    // The phone says whether this chat is on its screen (D2): a push for it skips that device
    // while it is. Only a phone socket's word counts; the laptop sends none.
    if (msg.type === 'visibility') { socketVisible.set(ws, msg.visible === true); return; }

    // The window took a live browser frame off this socket: the next one may go (browser-mirror
    // frameAck), so a busy window never has pictures queued up ahead of its other messages. The
    // panel's frames reach the Mac's window only, so only its socket paces them.
    if (msg.type === 'frame_ack') {
      if (msg.source === 'panel') { if (mainSuperPanel && !socketDevice.get(ws)) panelFrameAck(projectRoot); } else browserMirror?.frameAck();
      return;
    }

    if (msg.type === 'user' && typeof msg.text === 'string' && msg.text) {
      // An autonomy respawn is waiting for the running turn to end: the owner's next message
      // is for the successor — it must not run under the old permissions. (Only user frames:
      // an answer or an interrupt belongs to the turn in flight.)
      if (respawnTo !== null) { holdForSuccessor(raw); return; }
      // Two copies of one message held for a respawn arrive here together: the first is taken.
      if (saidBefore(ws, raw)) return;
      const said = takeSay(msg);
      if (said) { tellSocket(ws, said); peers?.send(said); mirrors?.frame(said); }
      // The Super Agent's owner message is never held behind an event turn: it is written at
      // once and folded into whatever turn runs (plan r4 D4), as Enter does in every chat.
      // A spoken message (the frame's `voice`) stays spoken through the account-switch gate.
      if (isSuper && msg.voice === true) spokenTexts.add(msg.text);
      // A dictated message sent unchanged names its take. Bound HERE, synchronously, before
      // anything awaits: the shape, the take's existence, this chat's vault, unbound, under
      // 10 minutes — anything else and the ref is dropped and the message goes as plain text.
      if (msg.voiceTake !== undefined && contextRoot) {
        const take = bindTake(msg.voiceTake, chatRegistryId, contextRoot, undefined, undefined, msg.text);
        if (take) voiceTakes.set(msg.text, take);
      }
      // Each voice chip of the message (owner 2026-12-12: `[Voice N: <ref>]`, its words under it):
      // bound the same way, once, from this vault, while the take is in the store (a chip may wait
      // in a draft); one block per take, so the agent can play or retry each.
      if (contextRoot && !voiceTakes.has(msg.text)) {
        const chips = voiceMarkerRefs(msg.text)
          .map((ref) => bindTake(ref, chatRegistryId, contextRoot, undefined, undefined, msg.text, TAKE_TTL_MS, true))
          .filter((t): t is NonNullable<typeof t> => !!t);
        if (chips.length) voiceChipTakes.set(msg.text, chips);
      }
      // Auto-switch evaluates BEFORE the turn goes to the CLI — the whole point is that the
      // message does not have to fail first. `maybeSwitchAccount` either sends the turn on
      // this account (the overwhelmingly common answer, and the answer whenever anything is
      // uncertain) or holds it and asks the client to restart on another account.
      const text = msg.text;
      // The tab's name, out of band (chat-tab-title-nudge.ts): derived from the owner's first
      // nameable message and handed to the tab, which takes it only while it is still "Chat N".
      // No turn is spent on it. The Assistant and a card have no tab to name.
      if (!tabTitleOffered && !isAssistant && !card) {
        const title = titleFromOwnerMessage(text);
        if (title) { tabTitleOffered = true; sendMeta({ subtype: 'tab_title', title }); }
      }
      // The OWNER spoke on the Assistant's socket: whatever project text it read before is
      // now behind a human turn, so the taint clears (autonomy.ts).
      if (isAssistant) clearTaint();
      // Appended to the chain, never fired concurrently — see `switchGate`.
      // A phone's words with no window attached WHEN THE GATE REACHES THEM: nobody could perform
      // an account switch's restart, so a held text would die with the idle reap. They go out on
      // this account instead (decided when the gate reaches them, not when they arrived).
      // He is here: a "continue at reset" waiting in the gate must not go out ahead of him, and
      // one already held for an account switch's restart gives way to his message.
      ownerSeq += 1;
      ownerCancelsResume();
      dropHeldContinue();
      const fromMirror = typeof raw !== 'string' && mirrorFrames.has(raw);
      // Where this turn came from (C3), decided ONCE, here. A frame held for a successor is
      // replayed as itself (its mark in the JSON, its origin by identity), so it is classified
      // the same there. An unmarked frame that is the text of a turn held for an account switch
      // (the client resubmits only the text) takes the source that turn arrived with.
      const classified = classifyOwnerFrame({ origin: ownerFrameOrigin(raw), msg, deviceSocket: ownerDevice !== null }) ?? silentOwnerTurn('unmarked');
      const source = !classified.writes && classified.silent === 'unmarked'
        ? takeHeldOwnerMark(chatRegistryId, text) ?? classified
        : classified;
      // His words from the phone app, in ANY chat: the automatic Telegram part ends, as when he
      // types on the Mac (owner 2026-12-11). Proven by the classifier only (his phone's mark).
      if (source.writes && source.via === 'phone' && isOwnerWords(text)) noteOwnerOnPhone();
      if (source.writes) noteChatChannel(chatRegistryId, source.via === 'phone' || source.via === 'telegram' ? source.via : 'mac');
      admitOwnerFrame(raw, text, source, { fromMirror });
      if (msg.again === true) {
        saidAgainInGate += 1;
        switchGate = switchGate.then(() => { saidAgainInGate -= 1; });
      }
      return;
    }

    // Live model switch → `set_model` control_request (empirically verified on 2.1.218:
    // accepts aliases and full ids, acks with control_response, re-emits system:init with
    // the new model). The CLIENT generates the request id so it can match the ack; it is
    // whitelist-checked here before echoing into the CLI frame.
    if (msg.type === 'setModel' && typeof msg.model === 'string') {
      const model = sanitizeModel(msg.model);
      const requestId = sanitizeControlId(msg.requestId) || randomUUID();
      if (model) {
        liveModel = model;
        writeStdin({ type: 'control_request', request_id: requestId, request: { subtype: 'set_model', model } });
      }
      return;
    }

    // Live permission-mode switch → `set_permission_mode` control_request, so Auto↔Bypass can
    // take effect on the RUNNING conversation instead of only on the next spawn. The two
    // directions are NOT symmetric on 2.1.220, both measured through this route:
    //   • →`auto` LANDS: acks `{subtype:'success', response:{mode:'auto'}}` and the next turn's
    //     `system:init` reports `permissionMode: auto`.
    //   • →`bypassPermissions` is REFUSED: `{subtype:'error', error:"Cannot set permission mode
    //     to bypassPermissions because the session was not launched with
    //     --dangerously-skip-permissions"}` — a process that booted without that flag can never
    //     be talked into bypass, whatever it was launched with.
    // So the client's rejection fallback (respawn this conversation with `--resume` under the
    // new mode) is LOAD-BEARING for every switch INTO bypass, not just a courtesy for an older
    // CLI. Verified end to end: the respawned `--resume` session boots on `bypassPermissions`.
    // The Assistant's permission mode is its AUTONOMY setting — a pane switch must not move it.
    // An agent's mode is its autonomy level, so a pane switch must not move it either.
    // A card switches only within its agent's level: never past it (owner 2026-11-07).
    const cardCapped = !!card && (msg.mode === 'auto' || msg.mode === 'bypass')
      && narrowerMode(permissionModeFor(msg.mode === 'bypass'), card.levelMode) !== permissionModeFor(msg.mode === 'bypass');
    // A first read's `dontAsk` envelope is its spawn's, never the pane's: no switch moves it.
    if (msg.type === 'setPermissionMode' && !app && !isAssistant && !scopedCard && !agentChat?.levelArgs && !cardCapped && !opts.firstRead && (msg.mode === 'auto' || msg.mode === 'bypass')) {
      const requestId = sanitizeControlId(msg.requestId) || randomUUID();
      // Off Bypass: its leftover asks are the owner's again, from this moment and for good
      // (a switch back never re-arms the Super's say: fail closed).
      if (msg.mode === 'auto') registry?.notBypass();
      // Only the switch that lands live is told now; one into bypass is refused by the CLI, and
      // the next `init` reports whatever the process really runs.
      if (msg.mode === 'auto') crewSeat?.modeChanged('auto');
      writeStdin({
        type: 'control_request',
        request_id: requestId,
        request: { subtype: 'set_permission_mode', mode: permissionModeFor(msg.mode === 'bypass') },
      });
      return;
    }

    // Live effort switch → a `/effort <level>` user frame (no effort control_request exists
    // on 2.1.218; the slash command is handled locally by the CLI, which replies with a
    // synthetic "Set effort level to <level>" assistant frame — also empirically verified).
    if (msg.type === 'setEffort' && typeof msg.effort === 'string') {
      const effort = sanitizeEffort(msg.effort, { tool: bridgeTool ?? 'claude', model: liveModel });
      if (effort) {
        // Delivered as a USER frame (there is no effort control request on 2.1.218), so it
        // starts a turn — the CLI answers with a synthetic assistant bubble and a `result`.
        // It must set the flag for the same reason the initial prompt does.
        openTurn();
        writeStdin({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `/effort ${effort}` }] } });
      }
      return;
    }

    // Per-PANE context-handoff toggle: THIS pane's tab file only (the hooks read it, so the
    // pane changes at once and a sibling pane is untouched). It writes no project and no
    // machine default: new panes start from Settings → Chat → Eco mode (owner 2026-11-08).
    //
    // The echo carries what was actually WRITTEN, never what was clicked — if the tab file
    // could not be written, the switch must snap back rather than lie. It is RE-RESOLVED, so
    // the echo carries the vault's ladder from `.config.json`, the thresholds the hook uses.
    if (msg.type === 'setContextHandoff' && typeof msg.enabled === 'boolean') {
      if (!pinId) return; // an unpinned pane has no tab file to own a toggle
      try {
        const echo = applyPaneHandoffToggle(contextRoot, projectRoot, pinId, msg.enabled, superChildPane ? { child: true } : {});
        if (echo) {
          sendMeta({ subtype: 'context_handoff', state: { enabled: echo.enabled, nudgeAt: echo.nudgeAt, hardAt: echo.hardAt, remindEvery: echo.remindEvery, chosen: true } });
        }
      } catch { /* a failed toggle simply does not echo — the client keeps server truth */ }
      return;
    }

    // Conversation rewind → `rewind_conversation` control_request (verified on 2.1.218:
    // acks {rewound, prefillText, precedingAssistantUuid}; conversation-only — file state
    // is NOT restored). `interrupt_if_running` lets a rewind land mid-turn.
    if (msg.type === 'rewind' && typeof msg.targetUuid === 'string') {
      const target = sanitizeUuid(msg.targetUuid);
      const requestId = sanitizeControlId(msg.requestId) || randomUUID();
      if (target) {
        writeStdin({
          type: 'control_request',
          request_id: requestId,
          request: { subtype: 'rewind_conversation', target_message_uuid: target, interrupt_if_running: true },
        });
      }
      return;
    }

    // Stop a background shell → `stop_task` control_request. Costs ZERO model tokens: the
    // CLI kills the child itself and reports it on the `system:background_tasks_changed` /
    // `task_updated{status:'killed'}` / `task_notification{status:'stopped'}` frames the
    // client already reduces (all empirically verified on 2.1.220).
    //
    // Deliberately fire-and-forget: the CLI answers `{subtype:'success', response:{}}` even
    // for a task_id that never existed, so echoing an ack back would be reporting a success
    // we did not verify. The frames above are the only honest confirmation, so we forward
    // the request and let the roster speak.
    if (msg.type === 'stopTask' && typeof msg.taskId === 'string') {
      const taskId = sanitizeBackgroundTaskId(msg.taskId);
      if (taskId) {
        registry?.stopAsked(taskId);
        writeStdin({
          type: 'control_request',
          request_id: randomUUID(),
          request: { subtype: 'stop_task', task_id: taskId },
        });
      }
      return;
    }

    if (msg.type === 'answer' && typeof msg.requestId === 'string' && msg.requestId && msg.requestId.length <= 200
      && (msg.behavior === 'allow' || msg.behavior === 'deny')) {
      const response = msg.behavior === 'allow'
        ? { behavior: 'allow', updatedInput: msg.updatedInput ?? {} }
        : { behavior: 'deny', message: typeof msg.message === 'string' && msg.message ? msg.message : 'Denied' };
      writeStdin({
        type: 'control_response',
        response: { subtype: 'success', request_id: msg.requestId, response },
      });
      // Every other screen drops its copy of the card (one answer per question, any screen).
      if (peers?.size) peers.send(JSON.stringify({ type: 'control_cancel_request', request_id: msg.requestId }));
      if (peerAnswering && ws.readyState === ws.OPEN) { try { ws.send(JSON.stringify({ type: 'control_cancel_request', request_id: msg.requestId })); } catch { /* closing */ } }
      dropAsk(msg.requestId);
      registry?.answered(msg.requestId, msg.behavior === 'allow' ? (msg.updatedInput as { answers?: unknown } | undefined)?.answers : undefined);
      return;
    }

    // ── The dreamcontext Assistant's notch ─────────────────────────────────────────
    // The notch declares itself a SURFACE (it can execute UI verbs), and answers the commands
    // the relay sent down this socket. Only on the Assistant's own session; ignored elsewhere.
    if (isAssistant && msg.type === 'assistant_surface') {
      disposeSurface();
      const surfaceId = randomUUID();
      const dispose = setAssistantSurface({
        id: surfaceId,
        send: (frame) => {
          if (ws.readyState !== ws.OPEN) return false;
          try { ws.send(JSON.stringify({ type: '_meta', ...frame })); return true; } catch { return false; }
        },
      });
      disposeSurface = () => { disposeSurface = () => { /* once */ }; dispose(); failAllCommands(); };
      return;
    }
    if (isAssistant && msg.type === 'assistant_command_result') {
      const r = msg as unknown as { id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
      if (typeof r.id === 'string') {
        deliverResult(r.id, r.ok === true ? { ok: true, result: r.result ?? null } : { ok: false, error: typeof r.error === 'string' ? r.error.slice(0, 300) : 'failed' });
      }
      return;
    }

    // The window looked at / typed in this tab (at most once per 30 s): it is the owner's.
    if (msg.type === 'focus') { focusedAt = Date.now(); return; }
    // The owner took queued rows back (deleted, edited, held): a super child's outbox copy goes
    // too, so a relaunch cannot bring them back (lib/super/outbox.ts).
    if (msg.type === 'queue_dropped') {
      const texts = Array.isArray((msg as { texts?: unknown }).texts)
        ? ((msg as { texts: unknown[] }).texts).filter((t): t is string => typeof t === 'string').slice(0, 50)
        : [];
      const root = pinId ? keyOfRef(superOfChild(pinId)) : null;
      if (root && texts.length) void dropFromOutbox(root, pinId, texts).catch((err) => console.warn(`[super outbox] drop failed: ${(err as Error).message}`));
      return;
    }
    if (msg.type === 'park_result') { onParkResult(msg as unknown as { id?: unknown; ok?: unknown; error?: unknown }); return; }

    if (windowControl && msg.type === 'window_command_result') {
      const r = msg as unknown as { id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
      deliverWindowResult(windowControl.token, r.id, r.ok === true
        ? { ok: true, result: r.result ?? null }
        : { ok: false, error: typeof r.error === 'string' ? r.error.slice(0, 300) : 'failed' });
      return;
    }
    // A Super Agent verb the window ran (`delegate`, `answer`): settles only a `super_command`
    // this same chat's token sent (lib/window-control.ts).
    if (windowControl && msg.type === 'super_command_result') {
      const r = msg as unknown as { id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
      deliverSuperResult(windowControl.token, r.id, r.ok === true
        ? { ok: true, result: r.result ?? null }
        : { ok: false, error: typeof r.error === 'string' ? r.error.slice(0, 300) : 'failed' });
      return;
    }

    // A hub verb the window ran (`answer_pending`, `render_card`, …, A2/B3): settles only a
    // `hub_command` this chat's token sent; its own subtype, so neither channel settles the other.
    if (windowControl && msg.type === 'hub_command_result') {
      const r = msg as unknown as { id?: unknown; result?: unknown };
      const res = r.result && typeof r.result === 'object' && !Array.isArray(r.result) ? r.result as Record<string, unknown> : null;
      const result: HubResult = res?.ok === true
        ? { ...res, ok: true }
        : { ok: false, error: typeof res?.error === 'string' ? (res.error as string).slice(0, 300) : 'failed' };
      deliverHubResult(windowControl.token, r.id, result);
      return;
    }

    if (msg.type === 'interrupt') {
      // A page back on a new socket says its unheard message again and then his Stop, in one breath:
      // the Stop waits for that message to leave the gate, or it would run after it was stopped.
      if (saidAgainInGate > 0) { switchGate = switchGate.then(() => { if (alive) stopTurn(); }); return; }
      stopTurn();
      return;
    }
    // Unrecognized frame shape — ignore rather than throw (a forward-compat client field
    // must never crash an established session).
  }

  /** Stop: the running turn ends, and what waited behind it is held. */
  function stopTurn(): void {
    // Stop holds the window's queue: what the outbox kept for this child is held with it.
    const stopRoot = pinId ? keyOfRef(superOfChild(pinId)) : null;
    if (stopRoot) void dropFromOutbox(stopRoot, pinId).catch((err) => console.warn(`[super outbox] drop failed: ${(err as Error).message}`));
    // Empirically verified against claude 2.1.218 (scratch-dir experiment): a
    // control_request{subtype:'interrupt'} on stdin aborts the in-flight turn — the CLI
    // echoes a control_response, emits a synthetic rejected tool_result + "[Request
    // interrupted by user for tool use]", then a `result` frame with
    // terminal_reason:"aborted_tools", all within ~4.1s API duration. `system:init`
    // advertises this as the `interrupt_receipt_v1` capability.
    interruptRequestId = randomUUID();
    writeStdin({ type: 'control_request', request_id: interruptRequestId, request: { subtype: 'interrupt' } });
    registry?.interrupted();
    stopAskedThisTurn = true;
    clearInterruptTimers();
    interruptWatchdog = setTimeout(() => {
      interruptWatchdog = null;
      if (!alive) return;
      try { child.kill('SIGINT'); } catch { /* already gone */ }
      interruptKillTimer = setTimeout(() => {
        interruptKillTimer = null;
        if (!alive) return;
        try { reapChild(child); } catch { /* already gone */ }
      }, INTERRUPT_KILL_GRACE_MS);
    }, INTERRUPT_WATCHDOG_MS);
  }

  /** An earlier server's process of this conversation was closed for it to go on (orphan-close.ts):
   *  the agent is told what stopped with it, in a turn of the server's, so it picks its work up. */
  function tellCut(): void {
    const cut = bridgeTool || !(handleable || isSuper) ? null : takeCut(ledgerKeys());
    if (!cut) return;
    const text = cut === 'background' ? BACKGROUND_CUT_TEXT : RESUME_TEXT;
    const childOf = superChildPane && pinId ? keyOfRef(superOfChild(pinId)) : null;
    if (childOf) {
      void keepWorkAcrossRelaunch(childOf, [pinId], Date.now(), text).catch((err) => console.warn(`[super outbox] cut notice failed: ${(err as Error).message}`));
      return;
    }
    turnNotes.noteServerTurn(text);
    onWsMessage(serverBuiltFrame({ type: 'user', text }, 'crew-server-turn'));
  }

  bindSocket();
  opts.onAccepted?.();
  tellCut();
}

// ─── Transcript history (GET /api/agent/chat-history) ─────────────────────────────────
//
// `claude --resume` never re-emits past frames over stream-json, so a RESUMED chat session
// would open onto a blank transcript. This route replays the on-disk transcript
// (`~/.claude/projects/<slug>/<uuid>.jsonl`) as a flat item list the chat UI can seed its
// history from — and, because each user entry carries its transcript `uuid`, it doubles as
// the rewind-anchor source (rewind_conversation targets a user message's uuid).

// The parser and its item vocabulary moved to `lib/transcript-history.ts` when a
// third caller appeared (the automations run drill-in, which must work from the
// CLI too and so cannot import a server route). Re-exported here so every
// existing importer — including this file's own handlers and
// `tests/unit/agent-chat-history.test.ts` — keeps its import path.
import { parseTranscriptHistory, type ChatHistoryItem } from '../../lib/transcript-history.js';
import { handoffBackMap, handoffPredecessor, inHandoffChain } from '../../lib/handoff-chain.js';
import { historyOfFile, type FileHistory } from '../../lib/transcript-history-file.js';
import { titleFromOwnerMessage } from '../../lib/chat-tab-title-nudge.js';
import { findTranscriptBySessionId, liveTranscriptPath } from '../../lib/transcript-locate.js';
import { phoneReadsAsRun, phoneRunItems, runChecks } from '../../lib/automations/run-chat.js';
import { approvedRunTarget } from '../../lib/automations/approved-run-target.js';
import { realPath } from '../../lib/real-path.js';

/** A window's open looks once for a copy an earlier server left running (its reconnect is the wait). */
const WINDOW_TWIN_WAIT_MS = 0;
/** …and stands at most this long for a slow process table, inside the client's 15 s connect
 *  timeout: past it the open is refused (409) and the next one finds the finished look. */
const WINDOW_LOOK_MS = 12_000;

export {
  parseTranscriptHistory,
  truncateValue,
  HISTORY_MAX_ITEMS,
  HISTORY_MAX_VALUE_CHARS,
  type ChatHistoryItem,
} from '../../lib/transcript-history.js';

/** Strict sub-agent task-id gate for chat-history's `subagent` query param — same
 *  whitelist-before-filesystem precedent as `sanitizeControlId` above and
 *  agent-spawn-shared.ts's sanitizeUuid/sanitizeModel family. A `task_id` observed on
 *  CLI 2.1.218 is a short hex/hyphen token; anything outside `[a-z0-9-]` (or oversized)
 *  is rejected to '' before it ever reaches a path — `handleAgentChatHistory` additionally
 *  runs the derived path through `safeChildPath` as a second, independent containment
 *  layer (see `[[dashboard-server-security]]`'s defense-in-depth guidance). */
export function sanitizeSubagentId(v: string | null): string {
  return v && v.length <= 128 && /^[a-z0-9-]+$/i.test(v) ? v : '';
}

/** GET /api/agent/chat-history?claudeId=<uuid>[&subagent=<taskId>] — the replayable
 *  transcript of a chat session's conversation (empty when no transcript exists yet,
 *  exactly like a fresh session). Live-id resolution mirrors agent-terminal.ts's
 *  liveTranscriptPath: prefer the tab-session map's CURRENT conversation, fall back to
 *  the pinned id.
 *
 *  With `subagent` present, replays a SUB-AGENT's own sidechain transcript instead of the
 *  parent conversation's — state 9's drill-in. Claude Code writes each dispatched sub-agent's
 *  turns to `~/.claude/projects/<slug>/<conversationUuid>/subagents/agent-<taskId>.jsonl`
 *  (empirically verified, CLI 2.1.218: `task_notification`'s `output_file` is a symlink to
 *  exactly this path). The path is DERIVED here from the already-resolved parent transcript's
 *  own filename (`<conversationUuid>` = its basename) plus the sanitized `taskId` — the client
 *  never supplies a path, and `output_file` itself is never read or trusted. This is a
 *  read-only extension of the SAME transcript channel the base route already uses; it does
 *  NOT widen `/api/agent/file` (which stays project-root-scoped and cannot reach a path under
 *  `~/.claude/projects/`, outside the project root, at all). Same tail/truncation discipline
 *  (`parseTranscriptHistory`, reused verbatim) and the same empty-array degrade on a transcript
 *  that hasn't flushed yet — the client falls back to a static run summary in that case. */
export async function handleAgentChatHistory(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string | null,
): Promise<void> {
  if (!isAgentHost()) { sendJson(res, 200, { items: [] }); return; }
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const id = sanitizeUuid(url.searchParams.get('claudeId'));
  if (!id) { sendJson(res, 200, { items: [] }); return; }
  const liveId = contextRoot ? resolveAgentSession(contextRoot, id) : '';
  // K4: a phone reads a member's or routine's run as its words and tool names, on every way out
  // of this route. A run's prompt, commands and results stay on the Mac.
  const phoneRun = isPhoneSocket(req) && phoneReadsAsRun(contextRoot, [id, liveId]);
  const shown = (items: ChatHistoryItem[]): ChatHistoryItem[] => (phoneRun ? phoneRunItems(items) : items);
  // A Codex pane (Track T): its history is the Codex rollout, served only when that thread is
  // THIS project's. A foreign or unresolvable thread is refused (403), on every socket, phone too.
  // A Claude pane never pays for this: Codex is looked at only when asked for, or when no Claude
  // transcript answers (an older client opening a Codex pane without `tool=`).
  const tool = sanitizeTool(url.searchParams.get('tool'));
  // A Codex or Antigravity sub-agent's own steps: the bridge keeps them per chat thread, and serves
  // them only to the project the thread ran in (subagent-log.ts). A Claude conversation has none.
  const bridgeSub = sanitizeSubagentId(url.searchParams.get('subagent'));
  if (bridgeSub && contextRoot && !claudeEngineTool(tool)) {
    for (const thread of [...new Set([liveId, id].filter(Boolean))]) {
      const raw = readSubagentLog(homedir(), thread, bridgeSub, projectRootOf(contextRoot));
      if (raw !== null) { sendJson(res, 200, { items: parseTranscriptHistory(raw, { sidechain: true }) }); return; }
    }
  }
  // One thread across tools (pane-thread.ts): the parts this pane lived in on other tools before
  // the owner moved it, each read by its own tool's path and checks. Not for a sub-agent's steps.
  const withPast = async (current: ChatHistoryItem[], currentTool: string, currentIds: string[]): Promise<{ items: ChatHistoryItem[]; parts: number }> => {
    if (!contextRoot || bridgeSub || url.searchParams.has('subagent')) return { items: current, parts: 0 };
    const parts = pastParts(resolvePaneSegments(contextRoot, id), currentTool, currentIds);
    if (!parts.length) return { items: current, parts: 0 };
    const chunks: ChatHistoryItem[][] = [];
    for (const part of parts) chunks.push(await paneSegmentItems(req, contextRoot, part).catch(() => []));
    return { items: mergePaneThread(chunks, current), parts: parts.length };
  };
  if (isInstanceTool(tool)) {
    const history = instanceHistory({ thread: liveId || id, contextRoot });
    if (history === 'refuse') { sendError(res, 403, 'thread_not_in_project', 'That thread does not belong to this project.'); return; }
    const merged = await withPast(history.items, 'antigravity', [liveId || id]);
    sendJson(res, 200, { ...history, items: shown(merged.items) });
    return;
  }
  // `earlier=<ms>` (ajanda-baglar): what an agenda line's filter needs from before what the pane
  // holds: with `before=<ms>`, this conversation's own words said before that (its history is the
  // newest 500 rows), then the conversations it took over by handoffs, back to the one that holds
  // `earlier`; oldest first, words only (his messages and the agent's text, never capped: a line
  // tied to an early message of a long conversation must still find it). A Claude chain only.
  if (url.searchParams.has('earlier')) {
    const since = Number(url.searchParams.get('earlier'));
    const beforeRaw = url.searchParams.get('before');
    const before = beforeRaw === null ? undefined : Number(beforeRaw);
    if (!contextRoot || sandboxedBridgeTool(tool) || bridgeSub || !Number.isFinite(since) || since <= 0 || (before !== undefined && !Number.isFinite(before))) { sendJson(res, 200, { items: [] }); return; }
    const refused = (p: string) => phoneTranscriptRefused(req, contextRoot, p);
    // `from=<uuid>`: the oldest earlier conversation the pane already holds (its chain pages); the
    // read goes on from there so nothing it draws comes twice. Only one of this pane's own chain.
    const tip = liveId || id;
    const from = sanitizeUuid(url.searchParams.get('from'));
    const start = from && inHandoffChain(contextRoot, tip, from) ? from : tip;
    sendJson(res, 200, { items: shown(await earlierHistory(contextRoot, start, since, before, refused)) });
    return;
  }
  // `session=<uuid>`: ONE earlier conversation of this pane, taken over by a handoff (the chat's
  // older page, super-gecmis-kayip). Only a conversation of this pane's own handoff chain is
  // served; anything else answers empty. Its own `older` names the page before it.
  if (url.searchParams.has('session')) {
    const want = sanitizeUuid(url.searchParams.get('session'));
    const tipPath = sandboxedBridgeTool(tool) || bridgeSub ? null : findFirstTranscriptPath([liveId, id]);
    const tip = tipPath ? basename(tipPath, '.jsonl') : (liveId || id);
    if (!contextRoot || !want || !inHandoffChain(contextRoot, tip, want)) { sendJson(res, 200, { items: [] }); return; }
    const p = findFirstTranscriptPath([want]);
    if (!p) { sendJson(res, 200, { items: [], session: want, ...olderOf(contextRoot, want) }); return; }
    if (phoneTranscriptRefused(req, contextRoot, p)) { sendError(res, 403, 'phone_unavailable', 'Hands-free does not serve that conversation.'); return; }
    let page: FileHistory;
    try { page = await historyOfFile(p); } catch { sendJson(res, 200, { items: [] }); return; }
    sendJson(res, 200, { items: shown(page.items), session: want, ...olderOf(contextRoot, want) });
    return;
  }
  const path = sandboxedBridgeTool(tool) ? null : findFirstTranscriptPath([liveId, id]);
  // A bridge sub-agent with no step log yet: nothing to show, never the parent thread's history.
  if (!path && bridgeSub) { sendJson(res, 200, { items: [] }); return; }
  if (!path) {
    // A pane just moved here from Claude: until Codex records its thread, the map still names the
    // Claude conversation it left. That is no Codex thread to refuse, just none yet.
    const codexLive = liveId && claudeConversationExists(liveId) ? '' : liveId;
    const codex = await codexHistoryFor({ tool, id, liveId: codexLive, contextRoot });
    if (codex === 'refuse') { sendError(res, 403, 'thread_not_in_project', 'That Codex thread does not belong to this project.'); return; }
    const merged = await withPast((codex?.items ?? []) as ChatHistoryItem[], 'codex', [codexLive || id]);
    sendJson(res, 200, { items: shown(merged.items) });
    return;
  }
  // AC16: a phone reads only the chosen projects' conversations (a sub-agent's by its parent's).
  if (phoneTranscriptRefused(req, contextRoot, path)) { sendError(res, 403, 'phone_unavailable', 'Hands-free does not serve that conversation.'); return; }

  const since = sinceRev(url.searchParams.get('since'));
  const subagent = sanitizeSubagentId(url.searchParams.get('subagent'));
  if (subagent) {
    const subagentsDir = join(dirname(path), basename(path, '.jsonl'), 'subagents');
    const subPath = safeChildPath(subagentsDir, `agent-${subagent}.jsonl`);
    if (!subPath || !existsSync(subPath)) { sendJson(res, 200, { items: [] }); return; }
    // `sidechain: true` — this file IS the sub-agent's own transcript, so its universal
    // `isSidechain` marker is what we came for, not a foreign turn to filter out.
    let sub: FileHistory;
    try { sub = await historyOfFile(subPath, { sidechain: true }); } catch { sendJson(res, 200, { items: [] }); return; }
    sendJson(res, 200, since === sub.rev ? { items: [], unchanged: true, rev: sub.rev } : { items: shown(sub.items), rev: sub.rev });
    return;
  }

  // Folded incrementally (plan canli-veri-katmani C4): a poll of a growing transcript reads only
  // what was appended, and one that names the rev it already holds gets `unchanged`, no items.
  let h: FileHistory;
  try { h = await historyOfFile(path); } catch { sendJson(res, 200, { items: [] }); return; }
  // An app's conversation says so with its history: an image in it must not paint before the
  // socket's `app_chat` arrives, or when no socket ever opens.
  const appChat = lookupAppChat(id).kind === 'none' ? {} : { appChat: true };
  // Which conversation answered, and the one it took over by a handoff (its older page): a pane is
  // ONE conversation for the owner, whatever rotated under it.
  const session = basename(path, '.jsonl');
  // A pane back from another tool: that tool's part of the conversation, in the same thread.
  const partsHere = contextRoot ? pastParts(resolvePaneSegments(contextRoot, id), '', [session]).length : 0;
  const rev = paneThreadRev(h.rev, partsHere);
  // A poll that already holds this rev learned both with it: its answer stays the bare "unchanged".
  if (since === rev) { sendJson(res, 200, { items: [], unchanged: true, rev, ...appChat }); return; }
  const merged = partsHere ? (await withPast(h.items, '', [session])).items : h.items;
  const chain = contextRoot ? { session, ...olderOf(contextRoot, session) } : { session };
  sendJson(res, 200, { items: shown(merged), rev, ...appChat, ...chain });
}

/** One part of a pane's thread on another tool (pane-thread.ts), read by that tool's own history
 *  path: a Claude transcript (a phone reads only the projects it may), a Codex rollout of THIS
 *  project, an Antigravity thread of this project. Anything refused or unreadable is no rows. */
async function paneSegmentItems(req: IncomingMessage, contextRoot: string, part: PaneSegment): Promise<ChatHistoryItem[]> {
  const tool = sanitizeTool(part.tool);
  if (isInstanceTool(tool)) {
    const h = instanceHistory({ thread: part.id, contextRoot });
    return h === 'refuse' ? [] : h.items;
  }
  if (tool && sandboxedBridgeTool(tool)) {
    const codex = await codexHistoryFor({ tool, id: part.id, liveId: part.id, contextRoot });
    return codex && codex !== 'refuse' ? (codex.items as ChatHistoryItem[]) : [];
  }
  const p = findFirstTranscriptPath([part.id]);
  if (!p || phoneTranscriptRefused(req, contextRoot, p)) return [];
  return (await historyOfFile(p)).items;
}

/** `{ older }` when `session` took over an earlier conversation by a handoff, else nothing. */
function olderOf(contextRoot: string, session: string): { older?: string } {
  const prev = handoffPredecessor(contextRoot, session);
  return prev && sanitizeUuid(prev) ? { older: prev } : {};
}

/** A conversation's words (his messages, the agent's text), all of them: the thread filter reads
 *  only these, so no tool row may push one out of a cap. */
const WORD_KINDS: readonly ChatHistoryItem['kind'][] = ['user', 'text'];
async function transcriptWords(p: string): Promise<ChatHistoryItem[]> {
  return parseTranscriptHistory(await readTranscript(p), { kinds: WORD_KINDS, max: Number.MAX_SAFE_INTEGER });
}

/**
 * What an agenda line's filter needs from before what its pane holds (ajanda-baglar), words only,
 * oldest first: with `before`, `tip`'s own words said before then; then the conversations `tip`
 * took over by handoffs (this vault's handoff log: `toSession` back to `fromSession`), walked back
 * until one began at or before `since`. The walk is bounded by that time, never by a count. Each
 * step is a handoff of THIS vault, so only its own conversations are read; a loop in the log, a
 * transcript that is gone or one `refused` (a phone's foreign transcript) ends the walk.
 */
export async function earlierHistory(
  contextRoot: string, tip: string, since: number, before?: number, refused: (path: string) => boolean = () => false,
): Promise<ChatHistoryItem[]> {
  const chunks: ChatHistoryItem[][] = [];
  const firstAt = (items: ChatHistoryItem[]) => items.find((i) => typeof i.at === 'number' && i.at > 0)?.at;
  if (before !== undefined) {
    const id = sanitizeUuid(tip);
    const p = id ? findFirstTranscriptPath([id]) : null;
    if (p && !refused(p)) {
      let own: ChatHistoryItem[] = [];
      try { own = await transcriptWords(p); } catch { /* unreadable: the chain below may still hold it */ }
      chunks.push(own.filter((i) => typeof i.at === 'number' && i.at > 0 && i.at < before));
      const first = firstAt(own);
      if (first !== undefined && first <= since) return chunks.flat();
    }
  }
  const back = handoffBackMap(contextRoot);
  const seen = new Set<string>([tip]);
  for (let cur = back.get(tip); cur && !seen.has(cur); cur = back.get(cur)) {
    seen.add(cur);
    const id = sanitizeUuid(cur);
    const p = id ? findFirstTranscriptPath([id]) : null;
    if (!p || refused(p)) break;
    let items: ChatHistoryItem[];
    try { items = await transcriptWords(p); } catch { break; }
    chunks.unshift(items);
    const first = firstAt(items);
    if (first !== undefined && first <= since) break;
  }
  return chunks.flat();
}

/** A transcript's text. */
async function readTranscript(path: string): Promise<string> {
  return readFileSync(path, 'utf-8');
}

/** `since=<rev>`: the rev the client already holds (shape-checked; anything else is no rev). */
function sinceRev(v: string | null): string | null {
  return v && v.length <= 120 && /^[0-9a-f]+:[0-9]+:[0-9]+:[0-9]+$/.test(v) ? v : null;
}

// ─── Background-shell output reader (GET /api/agent/bg-output) ──────────────────────
//
// A `run_in_background` Bash streams its output to a live file on disk (see
// `backgroundOutputPath`), which is what lets the Chat view show a background shell's
// output for ZERO model tokens — no `TaskOutput`/`BashOutput` round-trip through the model,
// and readable while the session is mid-turn or idle alike.
//
// Not served by `handleAgentFile`: that route is project-root-scoped by design and must not
// be widened, and this file lives under `/tmp/claude-<uid>/…`. Same posture as the
// sub-agent sidechain transcript — its own route with a fully server-DERIVED path.

/** Tail cap for a background-shell output read, in bytes. A long-running dev server or
 *  build can write megabytes; the tail is what anyone actually reads, and it bounds both the
 *  response and the poll's per-tick cost. */
const BG_OUTPUT_TAIL_BYTES = 256 * 1024;

/**
 * `GET /api/agent/bg-output?claudeId=<uuid>&taskId=<id>` → the tail of a background shell's
 * live output. Desktop-gated. Answers `200` with `running:false`-shaped emptiness rather
 * than a 404 when the file does not exist yet: a shell that has produced no output is a
 * normal state the UI shows as "no output yet", not an error to render.
 */
export async function handleAgentBackgroundOutput(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string | null,
): Promise<void> {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!isAgentHost()) { sendError(res, 403, 'desktop_only', 'Available only in the desktop app.'); return; }
  if (!contextRoot) { sendError(res, 400, 'no_vault', 'No vault resolved for this request.'); return; }

  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const taskId = sanitizeBackgroundTaskId(url.searchParams.get('taskId'));
  if (!taskId) { sendError(res, 400, 'invalid_task_id', 'Query parameter "taskId" is required.'); return; }
  const claudeId = sanitizeUuid(url.searchParams.get('claudeId'));
  if (!claudeId) { sendError(res, 400, 'invalid_claude_id', 'Query parameter "claudeId" is required.'); return; }
  // K4: a background shell's output is what a tool returned.
  if (isPhoneSocket(req) && phoneReadsAsRun(contextRoot, [claudeId, resolveAgentSession(contextRoot, claudeId)])) {
    sendError(res, 403, 'phone_unavailable', 'A run\'s tool output stays on the Mac.');
    return;
  }

  sendJson(res, 200, computeBackgroundOutput(contextRoot, taskId, claudeId));
}

/** The tail of one background shell's output. */
export function computeBackgroundOutput(contextRoot: string, taskId: string, claudeId: string): Record<string, unknown> {
  // The output directory is keyed by the LIVE conversation uuid, which is what the CLI was
  // spawned with — the roster id the client holds may be a stale pin, so resolve it the same
  // way the history route does before deriving the path.
  // A resumed conversation keeps writing under the uuid its CLI process was spawned with,
  // which may be either the live id or the roster pin — try both before reporting nothing.
  const liveId = resolveAgentSession(contextRoot, claudeId) || claudeId;
  const cwd = projectRootOf(contextRoot);
  const found = [...new Set([liveId, claudeId])]
    .map((id) => backgroundOutputPath(cwd, id, taskId))
    .find((p): p is string => !!p && existsSync(p));
  if (!found) { return { taskId, content: '', size: 0, truncated: false, exists: false }; }

  let st: ReturnType<typeof statSync>;
  try { st = statSync(found); } catch { return { taskId, content: '', size: 0, truncated: false, exists: false }; }

  const start = Math.max(0, st.size - BG_OUTPUT_TAIL_BYTES);
  let content = '';
  try {
    if (start === 0) {
      content = readFileSync(found, 'utf-8');
    } else {
      // Tail-read only the last window — never load a multi-megabyte log to slice it.
      const fd = openSync(found, 'r');
      try {
        const buf = Buffer.alloc(st.size - start);
        readSync(fd, buf, 0, buf.length, start);
        content = buf.toString('utf-8');
      } finally { closeSync(fd); }
    }
  } catch {
    return { taskId, content: '', size: st.size, truncated: false, exists: true };
  }

  return { taskId, content, size: st.size, truncated: start > 0, exists: true };
}

// ─── Project-root file reader (GET /api/agent/file) ────────────────────────────────
//
// State 3's slide-over / state 4's lightbox need to read arbitrary PROJECT files (not just
// `_dream_context/`, which `GET /api/graph/content` already covers) — e.g. a `src/*.ts` path
// referenced by a Read/Edit tool card. This route is intentionally scoped to the project root
// ONLY and is never widened: a sub-agent's sidechain transcript lives under
// `~/.claude/projects/...`, well outside the project root, and is served instead by the
// `subagent` param on `handleAgentChatHistory` above (a derived path through the existing
// transcript channel, never a client-supplied one) — see that handler's docstring.

/** Text/markdown response size cap, in bytes — matches `graph/content`'s spirit (a preview
 *  surface, not a bulk file transfer) but is stricter since project files can be large
 *  generated artifacts a chat reference should never pull whole into the UI. Also gates raw
 *  image bytes so a huge PNG can't be requested through this endpoint either. */
const AGENT_FILE_MAX_BYTES = 512 * 1024;

/** A web page (`.html`/`.htm`) has its own, larger text cap: a mockup carries its pictures
 *  inline as base64 (one owner file was 596 KB and read as "could not be read", 2026-10-22).
 *  Still read whole into the JSON body, and still drawn only in the strict, network-less
 *  sandbox, so the cap stays a ceiling, not a stream. */
const AGENT_FILE_HTML_MAX_BYTES = 8 * 1024 * 1024;

/** An Excalidraw board (`*.excalidraw.md`) shares that larger cap: its scene JSON grows fast
 *  (a 202-element whiteboard was 827 KB), and over the preview cap every board card — the
 *  Super stage's `whiteboard` and `board` containers, a chat embed — drew "couldn't be read"
 *  (2026-10-23). The whiteboards page reads the same file uncapped. */
const AGENT_FILE_BOARD_MAX_BYTES = AGENT_FILE_HTML_MAX_BYTES;

/** The text-preview cap for one file: a web page and a board get the larger one. */
export function agentFileTextCap(abs: string): number {
  const lower = abs.toLowerCase();
  if (lower.endsWith('.excalidraw.md') || lower.endsWith('.excalidraw')) return AGENT_FILE_BOARD_MAX_BYTES;
  return isWebPageExt(extname(lower)) ? AGENT_FILE_HTML_MAX_BYTES : AGENT_FILE_MAX_BYTES;
}

function isWebPageExt(ext: string): boolean {
  return ext === '.html' || ext === '.htm';
}

/** The policy a streamed page (`?page=1`) is served under, framed or opened directly: scripts and
 *  inline styles run, pictures, fonts and media come only from the page itself (`data:`/`blob:`),
 *  nothing is fetched, posted or framed, and the `sandbox` makes its origin opaque, so it never
 *  speaks to this server as the app. */
export const STREAMED_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts',
].join('; ');

/** A file over its branch's cap: the size and the limit ride along, so a card can say how big
 *  it is and what the limit is instead of "could not be read". */
function sendTooLarge(res: ServerResponse, size: number, limit: number, message: string): void {
  sendJson(res, 413, { error: 'too_large', message, size, limit });
}

/** `?probe=1`: everything a read would check has passed and the file fits its branch's cap,
 *  answered without reading a byte (a card asking "will this load?" before it mounts a reader).
 *  A text file also says when it last changed, so an open card can follow it for one `stat`. */
function sendProbe(res: ServerResponse, size: number, limit: number, mtimeMs?: number): void {
  sendJson(res, 200, { probe: true, size, limit, ...(mtimeMs === undefined ? {} : { mtimeMs }) });
}

/** Extensions servable as raw image bytes via `?raw=1`. SVG is NOT in this map: it can embed
 *  `<script>`/`foreignObject`, so it has its own arm in `handleAgentFile` — raw bytes for an
 *  `<img>` (which never runs an SVG's script) under a `sandbox` CSP that keeps a direct
 *  navigation inert too, and the TEXT preview without `raw=1`. The vault route
 *  (`graph.ts`) never serves an SVG raw at all. */
const AGENT_FILE_IMAGE_CONTENT_TYPE: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** Everything the transcript can play or draw in place: the images above plus video and
 *  audio. Served STREAMED with byte-range support (see `serveMedia`) — a 40MB screen capture
 *  must never be buffered into memory, and `<video>` seeking is range requests, so without
 *  them a clip either refuses to play or can only be watched from the start. */
const AGENT_FILE_MEDIA_CONTENT_TYPE: Record<string, string> = {
  ...AGENT_FILE_IMAGE_CONTENT_TYPE,
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
};

/** Documents the browser engine can DISPLAY itself, served raw through the same streamed,
 *  range-aware path as media rather than as a text preview.
 *
 *  A PDF is the whole reason this map is separate from the media one. It is neither playable
 *  nor drawable, so it never belonged with `<video>`/`<img>`, but it is also the opposite of a
 *  text preview: asking the JSON branch for one reads a binary as UTF-8 and — for anything of
 *  a normal size — answers "File exceeds the preview size cap", which is exactly the dead end
 *  a 44-second video hit before it was streamed (owner report 07-25). Ranges are load-bearing
 *  here too: WebKit's built-in viewer pages a large PDF in by issuing range requests, so a
 *  200-with-everything either stalls the first page or refuses outright. */
const AGENT_FILE_DOC_CONTENT_TYPE: Record<string, string> = {
  '.pdf': 'application/pdf',
};

/** Everything `?raw=1` will hand over as bytes: media to play or draw, documents to display. */
const AGENT_FILE_RAW_CONTENT_TYPE: Record<string, string> = {
  ...AGENT_FILE_MEDIA_CONTENT_TYPE,
  ...AGENT_FILE_DOC_CONTENT_TYPE,
};

/** Media is STREAMED, so the 512KB preview cap (which exists to stop a huge generated file
 *  being pulled whole into the UI as text) doesn't apply — but a ceiling still does, so a
 *  mistyped path at a 40GB disk image can't tie up a socket indefinitely. */
const AGENT_MEDIA_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** Non-media types `/agent/reveal` may hand to the DEFAULT app rather than merely revealing
 *  in the file manager: documents and plain text, which viewers display rather than execute.
 *  Deliberately a small allowlist, not a denylist of dangerous extensions — a denylist is one
 *  unknown installer format away from launching something. */
const REVEAL_SAFE_DOC_EXT = new Set([
  '.pdf', '.txt', '.md', '.markdown', '.json', '.yaml', '.yml', '.toml', '.csv', '.tsv', '.log',
  '.rtf', '.html', '.htm', '.xml', '.svg',
]);

// ─── Access grants (paths OUTSIDE the project root) ──────────────────────────────────
//
// `/agent/file` is deliberately confined to the project root, so a transcript that names a
// file elsewhere — a screen recording in a temp dir, a design in another repo — cannot be
// shown. Refusing outright is safe but useless: the user can SEE the file exists and is
// simply told no.
//
// So: outside paths are refused with `needs_grant` until the user explicitly allows THAT
// EXACT path from the card in the transcript. A grant is one absolute file path, recorded
// per vault, never a directory and never a pattern — clicking "Allow" on one video cannot
// hand the page a folder. The consent is a real click on a named file; nothing here grants
// itself, and the agent cannot grant on the user's behalf.

const FILE_GRANTS_FILE = '.file-grants.json';
const MAX_FILE_GRANTS = 500;

function grantsPath(contextRoot: string): string {
  return join(contextRoot, 'state', FILE_GRANTS_FILE);
}

function readGrants(contextRoot: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(grantsPath(contextRoot), 'utf-8')) as { paths?: unknown };
    return Array.isArray(raw.paths) ? raw.paths.filter((p): p is string => typeof p === 'string' && !!p) : [];
  } catch { return []; }
}

function addGrant(contextRoot: string, abs: string): void {
  const list = readGrants(contextRoot).filter((p) => p !== abs);
  list.push(abs);
  try {
    writeFileSync(grantsPath(contextRoot), JSON.stringify({ paths: list.slice(-MAX_FILE_GRANTS) }), 'utf-8');
  } catch { /* best-effort */ }
}

/**
 * Where `rawPath` really lives, and whether we may serve it.
 *   • inside the project root → allowed
 *   • outside + explicitly granted by the user → allowed
 *   • outside, not granted → `needs_grant`, which the UI turns into an "Allow access" card
 *     naming the RESOLVED file (returned as `abs`, so the grant records exactly what will
 *     then be served — the notation the answer happened to use never enters the record)
 *   • unresolvable (empty, null byte) → `invalid`
 *
 * WHICH file a reference names is `resolveChatReference`'s job, and it deliberately reads a
 * transcript path as a name rather than as an argument — see that module. WHETHER we may
 * serve it is decided here, and the rule is unchanged: nothing outside the project root
 * reaches the page without a real click on a card naming that file.
 *
 * Existence is deliberately NOT checked for an outside path before answering `needs_grant`:
 * a 404-vs-403 split there would let a page probe for arbitrary files it may not read.
 */
/** The folders an app chat's own session may open files from: the record of `session`, this
 *  project's, the app still registered. Empty for every other session. */
function appChatRoots(contextRoot: string, session: string): string[] {
  const hit = lookupAppChat(session);
  if (hit.kind !== 'record' || hit.record.removedAt || hit.record.projectRoot !== real(projectRootOf(contextRoot))) return [];
  const rec = getApp(homedir(), hit.record.projectRoot, hit.record.slug);
  return rec ? [rec.root, appDataDir(rec.projectRoot, rec.slug)] : [];
}

export function resolveServablePath(
  contextRoot: string,
  rawPath: string,
  /** A phone socket passes false: project root only, grants refused. */
  opts: { grants: boolean; /** The session's own registered worktree (session-worktree.ts), or null. */ worktree?: string | null; /** An app chat's app folder and data dir (`appChatRoots`): its own files open with no grant. */ appRoots?: readonly string[] } = { grants: true },
): { abs: string } | { deny: 'invalid' | 'needs_grant' | 'outside'; abs?: string } {
  // A session working in its own worktree names files relative to THAT tree, so a reference
  // is tried there first; only a hit that really is inside it counts (an absolute path or a
  // tail match elsewhere falls through to the project-root reading below).
  let ref: ReturnType<typeof resolveChatReference> = null;
  const ownRoots = [...(opts.worktree ? [opts.worktree] : []), ...(opts.appRoots ?? [])];
  for (const root of ownRoots) {
    const w = resolveChatReference(root, contextRoot, rawPath);
    if (w && !w.missing && !w.outside) { ref = w; break; }
  }
  ref ??= resolveChatReference(contextRoot ? projectRootOf(contextRoot) : null, contextRoot, rawPath);
  if (!ref) return { deny: 'invalid' };

  // `ref.outside` is LEXICAL — it compares resolved strings, so a symlink that lives
  // inside the project and points out of it is "inside" by that test and outside in fact.
  // That gap is reachable: an agent's thread `files[]` paths are read back off disk, and
  // for a SHARED agent those files are written by whoever syncs the brain. So the decision
  // is re-taken over the REAL paths, which also catches a symlinked DIRECTORY above the
  // leaf — the case an `lstat` on the file itself would miss.
  //
  // A MISSING path is not a containment answer at all — `realpathSync` throws ENOENT for
  // one, and treating that as "outside" turned every 404 into a needs_grant card offering
  // access to a file that does not exist. So ENOENT keeps the lexical verdict and lets the
  // caller's own not-found branch answer; a dangling symlink lands there too, which is
  // correct — it resolves to nothing, so there is nothing to disclose.
  //
  // Any OTHER realpath failure (a permission error, a race, a loop) still fails CLOSED to
  // `needs_grant`: an answer we could not verify must ask rather than serve.
  const refAbs = ref.abs;
  // A phone (grants off) never reads app data (plan-veri K3): refused outright, not `outside`,
  // which `phoneOutsideMedia` would then serve after a phone grant.
  if (!opts.grants && contextRoot && isInsideAppsData(contextRoot, refAbs)) return { deny: 'invalid' };
  let outside = ref.outside && !ownRoots.some((root) => isInside(resolve(root), refAbs));
  if (contextRoot) {
    try {
      const realAbs = realpathSync.native(ref.abs);
      outside = !isInside(realpathSync.native(projectRootOf(contextRoot)), realAbs)
        && !ownRoots.some((root) => isInside(realpathSync.native(root), realAbs));
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') outside = true;
    }
  }
  if (!outside) return { abs: ref.abs };
  if (!opts.grants) return { deny: 'outside', abs: ref.abs };
  // The grant is keyed on the LEXICAL path the card named and the user approved. Prior
  // consent to a named file stands; re-deriving it per read would make grants meaningless.
  return readGrants(contextRoot).includes(ref.abs)
    ? { abs: ref.abs }
    : { deny: 'needs_grant', abs: ref.abs };
}

/** GET /api/agent/file?path=<relative>[&raw=1] — read one file under the ACTIVE vault's
 *  PROJECT root (parent of `_dream_context`, via `projectRootOf` — never `_dream_context/`-
 *  scoped like `graph/content`). Desktop-gated; `contextRoot` arrives already resolved from
 *  the request's `X-Dreamcontext-Vault` header by the router (same per-request resolution
 *  every other non-vault-agnostic GET route gets — see index.ts's dispatch), so this needs no
 *  separate `?vault=` param the way the chat WS UPGRADE does (which can't send headers).
 *  `path` is contained under the project root via `safeChildPath` — anything that escapes
 *  (`..`, an absolute path, a null byte) is rejected with 400, per
 *  `[[dashboard-server-security]]`'s "any new route that builds a filesystem path from
 *  request input MUST use safeChildPath" rule. Every response — success or error — carries
 *  `X-Content-Type-Options: nosniff` (set once, up front, so every exit path inherits it via
 *  Node's setHeader/writeHead merge). Never widened for sub-agent transcripts — see this
 *  section's header comment. */
export async function handleAgentFile(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!isAgentHost()) { sendError(res, 403, 'desktop_only', 'Available only in the desktop app.'); return; }

  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const rawPath = url.searchParams.get('path');
  if (!rawPath) { sendError(res, 400, 'missing_path', 'Query parameter "path" is required.'); return; }


  // A Mac-mode phone: the desktop's grants never count — they are the owner's consent for the
  // Mac's own screen. Outside the project the phone sees MEDIA only, by its own rules
  // (`phoneOutsideMedia`): its own linked repos and worktrees without asking, anything else after
  // a one-tap phone grant, a project not chosen at start never.
  const phone = isPhoneSocket(req);
  // Desktop only: the phone keeps project-root rules, and reaches a worktree solely through
  // `phoneOutsideMedia` (media only, bytes sniffed) — never the text/folder/SVG paths below.
  const session = sanitizeUuid(url.searchParams.get('session'));
  const worktree = phone ? null : await sessionWorktreeRoot(contextRoot, projectRootOf(contextRoot), session || null);
  const resolved = resolveServablePath(contextRoot, rawPath, { grants: !phone, worktree, appRoots: phone ? [] : appChatRoots(contextRoot, session) });
  let phoneMedia: { abs: string; type: string } | null = null;
  if ('deny' in resolved && phone && resolved.deny === 'outside' && resolved.abs) {
    const v = await phoneOutsideMedia(req, contextRoot, resolved.abs, { granted: true });
    if ('deny' in v) { sendPhoneOutsideRefusal(res, v, rawPath); return; }
    phoneMedia = v;
  } else if ('deny' in resolved) {
    if (resolved.deny === 'needs_grant') {
      // NOT a refusal the UI should render as an error: it is the prompt to ask the user.
      // `path` is the RESOLVED file, so the card can name it and grant exactly it — the
      // notation the answer used ('../../tmp/x.png') never has to round-trip.
      sendJson(res, 403, {
        error: 'needs_grant',
        message: 'Outside the project — allow access to view this file.',
        path: resolved.abs,
      });
    } else {
      sendError(res, 400, 'invalid_path', 'That path cannot be read.');
    }
    return;
  }
  const abs = phoneMedia ? phoneMedia.abs : (resolved as { abs: string }).abs;
  if (!existsSync(abs)) { sendError(res, 404, 'not_found', `File not found: ${rawPath}`); return; }

  let st: ReturnType<typeof statSync>;
  try { st = statSync(abs); } catch { sendError(res, 404, 'not_found', `File not found: ${rawPath}`); return; }

  // The phone, outside the project: the media stream and nothing else — never a folder listing,
  // a text preview or a probe of anything but the media it may see.
  if (phoneMedia) {
    if (!st.isFile()) { sendError(res, 404, 'not_found', `Not a file: ${rawPath}`); return; }
    const url0 = new URL(req.url || '/', `http://${req.headers.host}`);
    if (url0.searchParams.get('raw') !== '1') { sendError(res, 403, 'phone_media_only', 'Outside the project the phone shows pictures, audio and video only.'); return; }
    if (st.size > AGENT_MEDIA_MAX_BYTES) { sendTooLarge(res, st.size, AGENT_MEDIA_MAX_BYTES, 'File is too large to stream.'); return; }
    if (url0.searchParams.get('probe') === '1') { sendProbe(res, st.size, AGENT_MEDIA_MAX_BYTES); return; }
    await serveAgentMedia(req, res, abs, st, phoneMedia.type, url0.searchParams.get('thumb'));
    return;
  }

  // A DIRECTORY answers with its listing — a folder named in the transcript is something to
  // look inside, not an error.
  if (st.isDirectory()) { sendDirListing(res, rawPath, abs); return; }
  if (!st.isFile()) { sendError(res, 404, 'not_found', `Not a file: ${rawPath}`); return; }

  const ext = extname(abs).toLowerCase();
  const rawType = AGENT_FILE_RAW_CONTENT_TYPE[ext];
  const wantsRaw = url.searchParams.get('raw') === '1';
  const probe = url.searchParams.get('probe') === '1';

  // A WEB PAGE, AS ITSELF (`?page=1`): what a browser does with a local file. The themed reader
  // reads a page whole into a JSON body (capped, `agentFileTextCap`); a page over that cap (a
  // funnel preview with its pictures inline was 14 MB, 2026-12-21) is streamed here instead and
  // drawn by URL, so its size never matters. Held by its own policy whatever loads it: an opaque
  // origin (`sandbox allow-scripts`), nothing fetched from anywhere (only what it carries inline),
  // framed only by the app itself.
  if (url.searchParams.get('page') === '1' && isWebPageExt(ext)) {
    if (st.size > AGENT_MEDIA_MAX_BYTES) { sendTooLarge(res, st.size, AGENT_MEDIA_MAX_BYTES, 'File is too large to stream.'); return; }
    if (probe) { sendProbe(res, st.size, AGENT_MEDIA_MAX_BYTES, st.mtimeMs); return; }
    res.setHeader('Content-Security-Policy', STREAMED_PAGE_CSP);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Referrer-Policy', 'no-referrer');
    serveMedia(req, res, abs, st.size, 'text/html; charset=utf-8', REVALIDATE, fileEtag(st, 'page'));
    return;
  }

  // A PAGE OR A PDF, AS ITS PICTURE: a preview tile (`thumb=`) draws a report's first screen or a
  // PDF's first page (page-preview.ts), the way it draws a picture's small copy. No preview (no
  // Chromium, a secret in the page) is a plain refusal: the tile keeps its kind's mark.
  if (wantsRaw && url.searchParams.get('thumb') && hasPagePreview(abs)) {
    if (probe) { sendProbe(res, st.size, AGENT_MEDIA_MAX_BYTES, st.mtimeMs); return; }
    const scheme = previewSchemeOf(url.searchParams.get('scheme'));
    const tag = fileEtag(st, `p${scheme}`);
    if (etagMatches(req.headers['if-none-match'], tag)) { res.writeHead(304, { ETag: tag, 'Cache-Control': REVALIDATE }); res.end(); return; }
    const rel = relative(projectRootOf(contextRoot), abs);
    const shot = await pagePreview(abs, st, { scheme, page: (html) => pageWithOwnAssets({ contextRoot }, html, rel) });
    if (!shot) { res.setHeader('Cache-Control', 'no-store'); sendError(res, 415, 'no_preview', 'No preview for this file.'); return; }
    serveMedia(req, res, shot.abs, shot.size, shot.type, REVALIDATE, tag);
    return;
  }

  // AN SVG, AS AN IMAGE — for the Lightbox's `<img>` (Chat and the Agents page both open an
  // `.svg` there). An `<img>` never executes an SVG's script; `sandbox` plus `default-src
  // 'none'` makes the same URL inert if it is navigated to directly (scripts off, opaque
  // origin, nothing fetched); `nosniff` is set above. Capped like a text preview: an SVG is
  // markup, and a huge one is a generated artifact, not a picture.
  if (wantsRaw && ext === '.svg') {
    if (st.size > AGENT_FILE_MAX_BYTES) { sendTooLarge(res, st.size, AGENT_FILE_MAX_BYTES, 'File exceeds the preview size cap.'); return; }
    if (probe) { sendProbe(res, st.size, AGENT_FILE_MAX_BYTES, st.mtimeMs); return; }
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Content-Disposition', 'inline');
    serveMedia(req, res, abs, st.size, 'image/svg+xml', REVALIDATE, fileEtag(st));
    return;
  }

  if (wantsRaw && rawType) {
    if (st.size > AGENT_MEDIA_MAX_BYTES) { sendTooLarge(res, st.size, AGENT_MEDIA_MAX_BYTES, 'File is too large to stream.'); return; }
    if (probe) { sendProbe(res, st.size, AGENT_MEDIA_MAX_BYTES, st.mtimeMs); return; }
    // A document is DISPLAYED, never downloaded: without this an engine that has no built-in
    // viewer for the type falls back to saving it, which from the user's side reads as "the
    // viewer opened and nothing happened, and now there's a file in Downloads". `nosniff` is
    // already set above, and the type is ours (from the extension), not the client's.
    if (AGENT_FILE_DOC_CONTENT_TYPE[ext]) res.setHeader('Content-Disposition', 'inline');
    await serveAgentMedia(req, res, abs, st, rawType, url.searchParams.get('thumb'));
    return;
  }

  // Text preview keeps the tight cap: this branch reads the whole file into a JSON body. A web
  // page (its pictures ride inline) and an Excalidraw board (its scene JSON) get the larger one.
  const textCap = agentFileTextCap(abs);
  if (st.size > textCap) { sendTooLarge(res, st.size, textCap, 'File exceeds the preview size cap.'); return; }
  if (probe) { sendProbe(res, st.size, textCap, st.mtimeMs); return; }
  let content: string;
  try { content = readFileSync(abs, 'utf-8'); } catch { sendError(res, 500, 'read_failed', 'Failed to read file.'); return; }
  sendJson(res, 200, { path: rawPath, type: ext === '.md' ? 'markdown' : 'text', content });
}

/**
 * The bytes of one servable file, revalidated rather than re-sent (`fileEtag`), and, when the
 * caller draws a picture small (`thumb=<px>`, a stage tile, a filmstrip slot, a thumbnail), a
 * downscaled copy instead of the original (`imagePreview`). Only an image ever gets a preview;
 * anything else, a picture already that small, or a Mac without `sips` serves the original.
 */
async function serveAgentMedia(
  req: IncomingMessage, res: ServerResponse, abs: string, st: { size: number; mtimeMs: number }, type: string, thumb: string | null,
): Promise<void> {
  const shortest = type.startsWith('image/') ? previewSizeFor(thumb) : null;
  // The browser already holds this preview: answer before reading a header or converting.
  if (shortest) {
    const tag = fileEtag(st, `t${shortest}`);
    if (etagMatches(req.headers['if-none-match'], tag)) { res.writeHead(304, { ETag: tag, 'Cache-Control': REVALIDATE }); res.end(); return; }
  }
  const preview = shortest ? await imagePreview(abs, st, shortest) : null;
  if (preview) { serveMedia(req, res, preview.abs, preview.size, preview.type, REVALIDATE, fileEtag(st, `t${shortest}`)); return; }
  serveMedia(req, res, abs, st.size, type, REVALIDATE, fileEtag(st));
}

/** One directory's entries (capped), newest-looking first: folders, then files by name. */
function sendDirListing(res: ServerResponse, rawPath: string, abs: string): void {
  const MAX_ENTRIES = 300;
  let names: string[];
  try { names = readdirSync(abs); } catch { sendError(res, 500, 'read_failed', 'Failed to read the folder.'); return; }
  const entries = names.slice(0, MAX_ENTRIES).map((name) => {
    try {
      const s = statSync(join(abs, name));
      return { name, kind: s.isDirectory() ? 'dir' as const : 'file' as const, size: s.isDirectory() ? null : s.size };
    } catch {
      return { name, kind: 'file' as const, size: null };  // a broken symlink still deserves a row
    }
  });
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
  sendJson(res, 200, { path: rawPath, type: 'dir', entries, truncated: names.length > MAX_ENTRIES, total: names.length });
}


/**
 * GET /api/agent/board-assets?path=<board> — the images an Excalidraw board named in the
 * transcript embeds, so the Chat view can DRAW the board instead of linking to it.
 *
 * The board itself already comes down through `GET /agent/file` (markdown), but an Obsidian
 * board stores its screenshots as wikilinks in `## Embedded Files` rather than base64 in the
 * scene — so without this the board renders with every image blank. `/api/knowledge-assets`
 * does exactly this job already, but only for boards under `knowledge/`; a board can live
 * anywhere in the project (`docs/*.excalidraw.md`, a board beside
 * its generator), which is what this covers.
 *
 * Two independent containment layers, same as everything else that builds a path from
 * request input: `resolveServablePath` decides whether we may read the BOARD at all (project
 * root, or a path the user explicitly granted), and the roots handed to `resolveBoardAssets`
 * decide where its wikilinks may resolve — the project root plus the board's own folder and
 * the two conventional image subfolders, never a parent of either. Images only, by
 * extension, and the same payload cap the knowledge route uses.
 */
export async function handleAgentBoardAssets(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (!isAgentHost()) { sendError(res, 403, 'desktop_only', 'Available only in the desktop app.'); return; }

  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const rawPath = url.searchParams.get('path');
  if (!rawPath) { sendError(res, 400, 'missing_path', 'Query parameter "path" is required.'); return; }

  const resolved = isPhoneSocket(req) ? resolveServablePath(contextRoot, rawPath, { grants: false }) : resolveServablePath(contextRoot, rawPath);
  if ('deny' in resolved) {
    if (resolved.deny === 'needs_grant') {
      sendError(res, 403, 'needs_grant', 'Outside the project — allow access to view this board.');
    } else {
      sendError(res, 400, 'invalid_path', 'Path escapes the project root.');
    }
    return;
  }
  const abs = resolved.abs;
  let content: string;
  try {
    if (!statSync(abs).isFile()) throw new Error('not a file');
    content = readFileSync(abs, 'utf-8');
  } catch { sendError(res, 404, 'not_found', `Board not found: ${rawPath}`); return; }

  const projectRoot = projectRootOf(contextRoot);
  const boardDir = dirname(abs);
  const files = await resolveBoardAssets(content, [
    projectRoot,
    contextRoot,
    boardDir,
    join(boardDir, 'assets'),
    join(boardDir, 'Attachments'),
  ], rawPath);

  sendJson(res, 200, { files });
}

/**
 * POST /api/agent/grant — the user allowing ONE named file outside the project root.
 *
 * The consent half of `resolveServablePath`'s `needs_grant`: reached only from an explicit
 * click on a card naming the file, and it records that exact absolute path, never its
 * directory and never a pattern. Files only — a granted directory would quietly widen into
 * everything beneath it, and nothing in the transcript needs that.
 */
export async function handleAgentGrant(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (!isDesktop()) { sendError(res, 403, 'desktop_only', 'Available only in the desktop app.'); return; }

  let target = '';
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { path?: unknown };
    if (typeof body.path === 'string') target = body.path;
  } catch { /* invalid body → the guard below */ }

  // win32: a `//host/share` spelling passes the `/` test, and the stat below would send the user's
  // NTLM hash to that host (see resolveChatReference).
  // Absolute, literal, local: `/…` on POSIX; a drive path (`C:\…`, `C:/…`) on Windows, where a
  // `//host/share` spelling would make the stat below send the user's NTLM hash to that host
  // (see resolveChatReference). No climb segment in either separator.
  const win = process.platform === 'win32';
  const absolute = win ? /^[A-Za-z]:[\\/]/.test(target) : target.startsWith('/');
  const climb = win ? /(^|[\\/])\.\.([\\/]|$)/ : /(^|\/)\.\.(\/|$)/;
  if (!absolute || target.includes('\0') || climb.test(target)) {
    sendError(res, 400, 'invalid_path', 'An absolute, literal file path is required.');
    return;
  }
  let st: ReturnType<typeof statSync>;
  try { st = statSync(target); } catch { sendError(res, 404, 'not_found', `File not found: ${target}`); return; }
  if (!st.isFile()) { sendError(res, 400, 'not_a_file', 'Only a file can be granted, not a folder.'); return; }

  addGrant(contextRoot, target);
  sendJson(res, 200, { granted: true, path: target });
}

// ─── The hands-free phone, outside the project ──────────────────────────────────────
//
// Task hands-free-phone-shows-every-picture… (owner 2026-10-23). The Super Agent's pictures live
// in its children's worktrees, the linked repo and /tmp — all outside the brain project — and the
// phone used to refuse every one with a 400. Now, decided on the REAL path, media only:
//   • a file inside a project the owner did not choose at start → refused (`other_project`), first;
//   • under the request project's own worktrees, linked repos or theirs → shown;
//   • anywhere else → shown after the phone's one-tap grant for that file (`needs_phone_grant`).
// Raster images must also SAY so in their bytes; a symlink named `.mp4` that points at a text
// file is judged by what it points at.

type PhoneOutside =
  | { abs: string; type: string }
  | { deny: 'other_project' | 'needs_phone_grant' | 'phone_media_only' | 'not_found'; abs: string };

async function phoneOutsideMedia(
  req: IncomingMessage,
  contextRoot: string,
  abs: string,
  /** `granted`: honour this device's phone grants (the file route). The grant route passes false. */
  opts: { granted: boolean },
): Promise<PhoneOutside> {
  let realAbs = abs;
  let missing = false;
  // Any path that cannot be resolved (missing, not a directory, unreadable) answers the same,
  // so the phone cannot tell those apart by probing.
  try { realAbs = realpathSync.native(abs); } catch { missing = true; }
  // The boundary first: nothing below may serve a file inside an unchosen project.
  const roots = await phoneMediaRoots(projectRootOf(contextRoot), macExposedVaults());
  const verdict = phoneMediaVerdict(realAbs, roots);
  if (verdict === 'other') return { deny: 'other_project', abs };
  const type = AGENT_FILE_MEDIA_CONTENT_TYPE[extname(realAbs).toLowerCase()];
  if (!type) return { deny: 'phone_media_only', abs };
  // The card names the path as REQUESTED (resolved, not followed): where a symlink points is not
  // the phone's to learn before it is allowed. The grant route resolves it again.
  // A file that is not there is not found, whatever its verdict: a "Show" that can only answer
  // 404 is a button that does nothing (a merged child's worktree, a rebooted /tmp).
  if (missing) return { deny: 'not_found', abs };
  if (verdict === 'ask' && opts.granted && !hasPhoneFileGrant(authFor(req) ? deviceIdHash(req) : null, realAbs)) {
    return { deny: 'needs_phone_grant', abs };
  }
  // A regular file only: opening a FIFO named `x.png` would block the event loop.
  let regular = false;
  try { regular = statSync(realAbs).isFile(); } catch { /* raced away */ }
  if (!regular) return { deny: 'not_found', abs };
  if (type.startsWith('image/')) {
    let head: Buffer | null = null;
    try {
      const fd = openSync(realAbs, 'r');
      try { head = Buffer.alloc(16); readSync(fd, head, 0, 16, 0); } finally { closeSync(fd); }
    } catch { head = null; }
    if (!head || sniffImageType(head) !== type) return { deny: 'phone_media_only', abs };
  }
  return { abs: realAbs, type };
}

function sendPhoneOutsideRefusal(res: ServerResponse, v: { deny: string; abs: string }, rawPath: string): void {
  if (v.deny === 'needs_phone_grant') {
    // The prompt to ask, not an error: `path` is the REAL file, which is what a grant records.
    sendJson(res, 403, { error: 'needs_phone_grant', message: 'Outside the project — tap Show to see it on this phone.', path: v.abs });
  } else if (v.deny === 'other_project') {
    // No path, no card button: this file is never the phone's to see.
    sendJson(res, 403, { error: 'other_project', message: 'This file is inside a project this phone cannot open.' });
  } else if (v.deny === 'not_found') {
    sendError(res, 404, 'not_found', `File not found: ${rawPath}`);
  } else {
    sendJson(res, 403, { error: 'phone_media_only', message: 'Outside the project the phone shows pictures, audio and video only.' });
  }
}

/**
 * POST /api/agent/phone-grant — the hands-free phone allowing ONE media file outside the project,
 * for that device only (phone-file-grants.ts: memory, ends with the device's session or the run).
 * Re-runs every rule of the file route — the boundary, media only, the bytes — so a grant can
 * never reach what the route itself would refuse. Body: `{ path }`, the absolute path the file
 * route answered `needs_phone_grant` with.
 */
export async function handleAgentPhoneGrant(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (!isPhoneSocket(req)) { sendError(res, 403, 'phone_only', 'Only the hands-free phone grants itself a file.'); return; }
  const device = authFor(req) ? deviceIdHash(req) : null;
  if (!device) { sendError(res, 401, 'unauthenticated', 'Sign in first.'); return; }
  // The run and the device this grant is for, taken BEFORE the awaits: a Mac-mode restart or a
  // revoke landing meanwhile must not leave a grant behind in the next run.
  const epoch = macExposedEpoch();
  const body = await parseJsonBody(req);
  const target = typeof body?.path === 'string' ? body.path : '';
  if (!target.startsWith('/') || target.length > 4096 || target.includes('\0')) {
    sendError(res, 400, 'invalid_path', 'An absolute file path is required.');
    return;
  }
  const resolved = resolveServablePath(contextRoot, target, { grants: false });
  // Inside the project there is nothing to grant: the file route already serves it.
  if (!('deny' in resolved)) { sendJson(res, 200, { granted: true, inside: true }); return; }
  if (resolved.deny !== 'outside' || !resolved.abs) { sendError(res, 400, 'invalid_path', 'That path cannot be read.'); return; }
  const v = await phoneOutsideMedia(req, contextRoot, resolved.abs, { granted: false });
  if ('deny' in v) { sendPhoneOutsideRefusal(res, v, target); return; }
  let isFile = false;
  try { isFile = statSync(v.abs).isFile(); } catch { /* gone */ }
  if (!isFile) { sendError(res, 404, 'not_found', `File not found: ${target}`); return; }
  let stillSignedIn = false;
  try { stillSignedIn = macHandsfreeAuth().store.isValidDeviceHash(device); } catch { /* unknown: refuse */ }
  if (epoch !== macExposedEpoch() || !stillSignedIn) { sendError(res, 409, 'stale', 'Hands-free changed meanwhile; try again.'); return; }
  addPhoneFileGrant(device, v.abs);
  sendJson(res, 200, { granted: true, path: v.abs });
}

/** A web card's grants are the owner window's alone (T0, AC3): `requireOwnerWindow`. */
function requireGrantOwner(req: IncomingMessage, res: ServerResponse): boolean {
  return requireOwnerWindow(req, res, 'Only this app\'s own window can change what a web card may load.');
}

function vaultRealPath(contextRoot: string): string {
  try { return realPath(contextRoot); } catch { return resolve(contextRoot); }
}

/**
 * GET /api/agent/loopback-grants — the loopback ports this vault's web cards may load without
 * asking (`~/.dreamcontext/loopback-grants.json`), and the ports this process owns right now,
 * which no card may ever load (the window refuses them too: they change every launch).
 */
export async function handleLoopbackGrantsGet(
  req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string,
): Promise<void> {
  if (!requireGrantOwner(req, res)) return;
  const owned = ownedLoopbackPorts();
  sendJson(res, 200, { grants: readLoopbackGrants(vaultRealPath(contextRoot), owned), ownedPorts: [...owned].sort((a, b) => a - b) });
}

/** POST /api/agent/loopback-grant `{port, op:'grant'|'revoke'}` — the owner's "Always allow
 *  localhost:PORT" in a web card, or its removal in Settings. Never an owned port. */
export async function handleLoopbackGrantSet(
  req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string,
): Promise<void> {
  if (!requireGrantOwner(req, res)) return;
  const body = (await parseJsonBody(req)) ?? {};
  const port = body.port;
  const op = body.op === 'revoke' ? 'revoke' : body.op === 'grant' ? 'grant' : null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || !op) {
    sendError(res, 400, 'invalid_body', 'Send {port, op: "grant" | "revoke"}.');
    return;
  }
  const owned = ownedLoopbackPorts();
  if (op === 'grant' && owned.has(port)) {
    sendError(res, 403, 'owned_port', `localhost:${port} is this app's own port; it is never shown in a card.`);
    return;
  }
  try {
    const grants = setLoopbackGrant(vaultRealPath(contextRoot), port, op, owned);
    sendJson(res, 200, { grants, ownedPorts: [...owned].sort((a, b) => a - b) });
  } catch (err) {
    sendError(res, 500, 'grant_unwritable', `The grant could not be saved: ${(err as Error).message}`);
  }
}

/**
 * POST /api/agent/web-session `{port, host, once?}` — the session proxy for a web card's dev
 * server (`web-session-proxy.ts`): its origin (`http://127.0.0.1:<proxy>`, same site as this
 * window, so the page's cookies stick) and the token its Clear button uses. The owner's window
 * only (`requireGrantOwner`), never an owned port, and only for a port this vault always allows
 * or one the owner just opened once (the card's own gate already asked him).
 */
export async function handleWebSessionOpen(
  req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string,
): Promise<void> {
  if (!requireGrantOwner(req, res)) return;
  const body = (await parseJsonBody(req)) ?? {};
  const port = body.port;
  const host = typeof body.host === 'string' ? body.host.toLowerCase() : 'localhost';
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || !(UPSTREAM_HOSTS as readonly string[]).includes(host)) {
    sendError(res, 400, 'invalid_body', 'Send {port, host: "localhost" | "127.0.0.1" | "[::1]"}.');
    return;
  }
  const owned = ownedLoopbackPorts();
  if (owned.has(port)) {
    sendError(res, 403, 'owned_port', `localhost:${port} is this app's own port; it is never shown in a card.`);
    return;
  }
  const granted = readLoopbackGrants(vaultRealPath(contextRoot), owned).some((g) => g.port === port);
  if (!granted && body.once !== true) {
    sendError(res, 403, 'not_allowed', `localhost:${port} is not allowed in this project.`);
    return;
  }
  try {
    // One session per project and port: two projects on :3000 never share a login or storage.
    const s = await openWebSession(port, { scope: vaultRealPath(contextRoot), host, parent: `http://${String(req.headers.host ?? '').toLowerCase()}` });
    sendJson(res, 200, { origin: s.origin, clearToken: s.clearToken });
  } catch (err) {
    sendError(res, 500, 'proxy_failed', `The page's session could not be opened: ${(err as Error).message}`);
  }
}

/**
 * POST /api/agent/reveal — hand a path to the OS: open it, or show the user where it sits.
 *
 * The escape hatch for something the chat transcript cannot draw itself: `GET /agent/file`
 * serves nothing outside the project root without an explicit grant, so a file living
 * elsewhere (a system temp dir, a sibling repo) may never reach the page as bytes. Rather
 * than leaving the user with a dead chip, this reaches it the way double-clicking in Finder
 * would.
 *
 * "Run the OS opener on a path" is a real capability, so the two modes ARE the safety story:
 *   • desktop-only, like every other agent route;
 *   • a FOLDER, or a type that viewers DISPLAY rather than execute (media + the small
 *     `REVEAL_SAFE_DOC_EXT` document allowlist) → handed to the default app, which is what
 *     "just open it" means;
 *   • anything else → REVEALED in the file manager instead. A `.sh`, `.command`, `.pkg` or
 *     `.app` named in a transcript must never be launched by a click in a chat bubble;
 *     showing the user where it sits gives the same reach with none of the risk;
 *   • the file must already exist;
 *   • argv form (no shell), so nothing in the path can be interpreted as a command.
 * It is also only ever reached from an explicit user click on a named file.
 *
 * `mode` lets the caller ask for the file manager EXPLICITLY (`'reveal'`) rather than take
 * the decision above, because "show me where this is" and "open this" are two different
 * things a person wants and the UI now offers both as separate buttons. It only ever
 * NARROWS what happens: `'reveal'` can turn an open into a reveal, never a reveal into an
 * open, so the executable rule holds whatever the client asks for. The answer reports which
 * of the two actually happened (`mode: 'open' | 'reveal'`), so a click on "Open on computer"
 * for a `.sh` can say it was shown in the file manager instead of silently doing something
 * else than the button said.
 */
export async function handleAgentReveal(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (!isDesktop()) { sendError(res, 403, 'desktop_only', 'Available only in the desktop app.'); return; }

  let target = '';
  let forceReveal = false;
  let revealSession = '';
  let projectOnly = false;
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { path?: unknown; mode?: unknown; session?: unknown; scope?: unknown };
    if (typeof body.path === 'string') target = body.path;
    if (typeof body.session === 'string') revealSession = sanitizeUuid(body.session);
    // Anything other than the one recognised narrowing word means "decide for me" — an
    // unknown mode must not be able to widen this route, and defaulting to `open` is the
    // behaviour every existing caller already has.
    forceReveal = body.mode === 'reveal';
    // A card's "Show in Finder": narrows only (a project file, no link, never opened).
    projectOnly = body.scope === 'project';
  } catch { /* invalid body → the empty-path guard below */ }

  if (!target) { sendError(res, 400, 'missing_path', 'A "path" is required.'); return; }

  // A transcript names files the way the AGENT writes them, which is not the same thing as
  // a path that resolves: project-relative, absolute, or — the 07-28 report — a `../..`
  // climb that lands nowhere. `resolveChatReference` reads it as a name and finds the file
  // it actually means, which is what makes this button open something rather than nothing.
  // Reaching a file outside the project is this route's whole purpose (that is the escape
  // hatch for what `/agent/file` may never serve), so `outside` is not a refusal here — the
  // open-vs-reveal split below is, and it is unchanged.
  const wt = contextRoot ? await sessionWorktreeRoot(contextRoot, projectRootOf(contextRoot), revealSession || null) : null;
  const inWt = wt ? resolveChatReference(wt, contextRoot, target) : null;
  const ref = inWt && !inWt.missing && !inWt.outside
    ? inWt
    : resolveChatReference(contextRoot ? projectRootOf(contextRoot) : null, contextRoot, target);
  if (!ref || ref.missing) {
    sendError(res, 404, 'not_found', `Not found: ${ref?.abs ?? target}`);
    return;
  }
  target = ref.abs;
  if (projectOnly) {
    // By REAL path: the project, its brain or the session's worktree; a link itself is refused.
    let allowed = false;
    try {
      if (!lstatSync(target).isSymbolicLink()) {
        const real = realpathSync.native(target);
        const roots = contextRoot ? [projectRootOf(contextRoot), contextRoot, ...(wt ? [wt] : [])] : [];
        allowed = roots.some((root) => isInside(realpathSync.native(root), real));
      }
    } catch { /* unreadable → refused */ }
    if (!allowed) { sendError(res, 403, 'outside_project', 'Not a file of this project.'); return; }
    forceReveal = true;
  }
  let st: ReturnType<typeof statSync>;
  try { st = statSync(target); } catch { sendError(res, 404, 'not_found', `Not found: ${target}`); return; }

  // Two modes, and the distinction is the whole safety story:
  //   • a FOLDER, or a file type we know is inert to view (media + plain text/docs) → hand it
  //     to the default app, which is what the user means by "just open it";
  //   • anything else → REVEAL it in the file manager instead of opening it. A `.sh`,
  //     `.command`, `.pkg` or `.app` named in a transcript must never be launched by a click
  //     in a chat bubble; showing the user where it sits gives them the same reach with none
  //     of the risk.
  const ext = extname(target).toLowerCase();
  const inertToView = !!AGENT_FILE_MEDIA_CONTENT_TYPE[ext] || REVEAL_SAFE_DOC_EXT.has(ext);
  const openDirectly = !forceReveal && (st.isDirectory() || inertToView);

  const opener = process.platform === 'darwin'
    ? { cmd: 'open', args: openDirectly ? [target] : ['-R', target] }
    : process.platform === 'win32'
      ? { cmd: 'explorer', args: openDirectly ? [target] : [`/select,${target}`] }
      : { cmd: 'xdg-open', args: [openDirectly ? target : dirname(target)] };
  try {
    spawn(opener.cmd, opener.args, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  } catch {
    sendError(res, 500, 'open_failed', 'The system opener could not be started.');
    return;
  }
  sendJson(res, 200, { opened: true, mode: openDirectly ? 'open' : 'reveal' });
}
