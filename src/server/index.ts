import { markServerProcess } from '../lib/git-sync/sync-run.js';
import { handleChangesGet } from './routes/changes.js';
import { startTranscriptIndex } from './transcript-index.js';
import { handleAgentModelCatalog, handleAgentTools } from './routes/agent-tools.js';
import { handleAgentRuntimeTools } from './routes/agent-runtime.js';
import { handleOpenRouterConnect, handleOpenRouterConnected, handleOpenRouterDisconnect, handleOpenRouterModels } from './routes/openrouter.js';
import { ensureAppCliOnShellPath } from '../lib/app-cli-path.js';
import { handleAgentToolHandoff } from './routes/agent-tool-handoff.js';
import {
  handleCodexAccountsAdopt, handleCodexAccountsList, handleCodexAccountsLogin, handleCodexAccountsRefresh,
  handleCodexAccountsRemove, handleCodexAccountsReorder,
  instanceAccountsList, instanceAccountsLogin, instanceAccountsRefresh, instanceAccountsRemove, instanceAccountsReorder,
} from './routes/agent-tool-accounts.js';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { Router, type RouteHandler } from './router.js';
import { refreshAll, type CatalogTool } from '../lib/model-catalog.js';
import { timePhoneRequest } from '../lib/phone-request-log.js';
import { handleCors, isCrossSiteWrite, isOwnerCardWrite, refuseForeignFrame, sendError, macPhoneGate, macUpgradeRefusal, rejectMacUpgrade, setPhoneWidgetRows } from './middleware.js';
import { handleProjectLogo } from './routes/project-logo.js';
import { carriesCloudflareHeaders, isPhoneSocket, macExposedVaults, markPhoneSocket } from './phone-origin.js';
import { checkNetworkAuth, generateNetworkToken } from './network-auth.js';
import { remoteAccessEnabled } from './remote-access.js';
import { isAppServer, isDesktop } from './desktop.js';
import { wireSuperWake } from './headless-super.js';
import { isLoopback } from './routes/agent-spawn-shared.js';
import { assistantContextRoot, assistantExists, isAssistantVault } from '../lib/assistant/home.js';
import { globalTeamContextRoot, isGlobalTeamVault } from '../lib/global-team/home.js';
import { globalHomeIsReady, globalTeamRequestRefusal, handleGlobalTeamOpen } from './routes/global-team.js';
import { listThreadTargets } from '../lib/threads/handoff.js';
import { resumeWaitingReplies } from './automation-job.js';
import { armThreadsSinks, handleThreadsChannels, handleThreadsDetail, handleThreadsFeed, handleThreadsRead, handleThreadsSay, handleThreadsTargets, handleThreadsUnread } from './routes/threads.js';
import { declineAllProposals } from '../lib/assistant/proposals.js';
import {
  handleAssistantStatus, handleAssistantRollup, handleAssistantGlance, handleAssistantOwnerAnswer, handleAssistantDelegationDismiss, handleAssistantCreate, handleAssistantProfileGet, handleAssistantProfileSet,
  handleAssistantAvatarGet, handleAssistantAvatarSet, handleAssistantAvatarDelete, handleAssistantProposalsList, handleAssistantProposalDecide,
  handleAssistantWindowRegister, handleAssistantWindowRelease, handleAssistantWindowLookup, handleAssistantOpen, handleAssistantCommandBind, handleAssistantCommandClaim, handleAssistantCommandResult,
  handleAssistantProjects, handleAssistantSessions, handleAssistantWatch, handleAssistantBroadcast, handleAssistantUi, handleAssistantLook, handleAssistantApps, handleAssistantAppOpen, handleAssistantAppDo, handleAssistantAppShot,
  handleAssistantRecall, handleAssistantIndex, handleAssistantRead,
  handleAssistantInbox, handleAssistantInboxDismiss, handleAssistantInboxSeen, handleAssistantInboxMute, handleAssistantPresence,
} from './routes/assistant.js';
import { lookingAt, lookingAtSession, setSuperFinishBanner, wireNotchInbox } from '../lib/assistant/notch-inbox.js';
import { setOwnerQuestionSinks } from '../lib/super/owner-question.js';
import { notifyViaBundle } from '../lib/automations/notifier.js';
import { notchCovers } from '../lib/notch-state.js';
import { recordNotification } from '../lib/notification-log.js';
import { noteServerStopping, startSuperInbox } from '../lib/super/inbox.js';
import { startSuperSchedule } from './super-schedule.js';
import { startResumeWaker } from './resume-waker.js';
import { parkedSince } from './chat-park.js';
import { armSuperOutbox } from '../lib/super/outbox.js';
import { handleWindowCommand, handleWindowHello } from './routes/window-control.js';
import { handleChatPanelBrowser, handleChatPanelState, handlePanelVerb } from './routes/panel.js';
import { handleBrowserImportImport, handleBrowserImportRemove, handleBrowserImportSites, handleBrowserImportSources, handleBrowserImportState } from './routes/browser-import.js';
import { setWindowControlBase } from '../lib/window-control.js';
import { armSuperSuccession, startSuperAutoClean, handleSuperActivity, handleSuperDisable, handleSuperEnable, handleSuperEnd, handleSuperLayout, handleSuperRecap, handleSuperFresh, handleSuperSeen, handleSuperPad, handleSuperPadAdd, handleSuperLater, handleSuperBrowser, handleSuperPadRemove, handleSuperAgendaDay, handleSuperAgendaDays, handleSuperOpen, handleSuperMember, handleSuperOwedDrop, handleSuperStateGet, handleSuperVerb, handleSuperOwnerAnswer, handleSuperFirstReadGet, handleSuperFirstReadPost } from './routes/super.js';
import { closeAllPanelBrowsers, startPanelEndpoint, stopPanelEndpoint } from './panel-browser.js';
import { serveStatic } from './static.js';
import { handleHealthGet } from './routes/health.js';
import { setModelHost } from '../lib/embeddings/embedder.js';
import { startMemoClock } from '../lib/memo-clock.js';
import { recallWorkerHost, recallWorkerModelError, shutdownRecallWorker } from './recall-worker/client.js';
import { handleTasksList, handleTasksCreate, handleTasksGet, handleTasksReadiness, handleTasksObjection, handleTasksFilingApproval, handleTasksUpdate, handleTasksChangelog, handleTasksAssignAgent, handleTasksAgentAction, handleTasksInsert, handleTasksSyncStatus, handleTasksSync, handleTasksSyncJobStart, handleTasksSyncJobStatus, handleTasksSyncTest, handleTasksDelete, handleTasksMembers, handleTasksContainers, handleTasksProvision, handleTasksTokenStatus, handleTasksSetToken, handleTaskOverrides, handleTaskOverrideDocGet, handleTaskOverrideDocSave, handleTaskOverrideAddField, handleTaskOverrideRemoveField, handleTaskOverrideAddStatus, handleTaskOverrideRemoveStatus } from './routes/tasks.js';
import { handleTaskAssetsList, handleTaskAssetRaw, handleTaskAssetUpload } from './routes/task-assets.js';
import { handleSleepEvalLabelsGet, handleSleepEvalLabelsPost } from './routes/sleep-eval.js';
import { handleSleepGet, handleSleepUpdate, handleSleepAutoGet, handleSleepAutoPut, handleSleepAutoCancel, handleSleepSpecialistsGet } from './routes/sleep.js';
import {
  handleCoreList,
  handleCoreGet,
  handleCoreUpdate,
  handlePeopleList,
  handlePersonGet,
  handlePersonUpdate,
} from './routes/core.js';
import {
  handleKnowledgeList, handleKnowledgeGet, handleKnowledgeUpdate, handleKnowledgeAssets, handleKnowledgeCreate,
  handleKnowledgeTrashList, handleKnowledgeTrashRestore, handleKnowledgeBacklinks, handleKnowledgeBodyPut,
  handleKnowledgeMove, handleKnowledgeDelete,
} from './routes/knowledge.js';
import { handleChangelogGet, handleReleaseNamesGet, handleReleasesGet, handleUnreleasedGet, handleReleaseGet, handleReleasesCreate, handleReleasesUpdate, handleReleasesDelete, handleActiveVersionGet, handleActiveVersionSet } from './routes/changelog.js';
import { handleGraphGet, handleGraphContentGet } from './routes/graph.js';
import { handleCouncilList, handleCouncilGet, handleCouncilResearchGet } from './routes/council.js';
import { handleConfigGet, handleConfigUpdate } from './routes/config.js';
import { handleVaultsGet } from './routes/vaults.js';
import {
  handleLauncherDiscover,
  handleLauncherRegister,
  handleLauncherDetect,
  handleLauncherScaffold,
  handleLauncherDefaults,
  handleLauncherCatalog,
  handleLauncherStatus,
  handleLauncherLogo,
  handleLauncherLogoSet,
  handleLauncherLogoRemove,
  handleLauncherTouch,
  handleLauncherUnregister,
  handleLauncherUpdate,
  handleLauncherUpgrade,
  handleLauncherUpgradeStatus,
  handleLauncherSelfUpdateGet,
  handleLauncherUpdateChannelGet,
  handleLauncherBetaFeaturesGet,
  handleLauncherUpdateChannelPost,
  handleLauncherAppUpdateCheckPost,
  handleLauncherSelfUpdatePost,
  handleLauncherRelaunch,
  handleLauncherFederationGraph,
  handleLauncherConnectionCreate,
  handleLauncherConnectionRemove,
  handleLauncherSyncCreate,
  handleLauncherSyncRemove,
  handleLauncherGithubRepos,
  handleLauncherClone,
  handleLauncherCloneStatus,
  handleLauncherCloneCancel,
  handleSleepyVideo,
  handleSleepyAnim,
      handleAgentSettingsGet,
  handleAgentSettingsSet,
  handleLauncherUiGet,
  handleLauncherUiSet,
} from './routes/launcher.js';
import { handleBoardChatDelete, handleBoardChatPut, handleBoardChatsGet } from './routes/board-chats.js';
import { handleBrainSettingsGet, handleBrainSettingsPut, handleRoadmapPrefsGet, handleRoadmapPrefsPut, handleLabPrefsGet, handleLabPrefsPut, handleWhiteboardPrefsGet, handleWhiteboardPrefsPut, handleTeamDraftGet, handleTeamDraftPut } from './routes/ui-settings.js';
import {
  handleObjectivesList,
  handleObjectivesCreate,
  handleObjectivesUpdate,
  handleObjectivesDelete,
  handleObjectivesAddDependency,
  handleObjectivesRemoveDependency,
  handleRoadmapModel,
} from './routes/objectives.js';
import {
  handleRoadmapPriority,
  handleRoadmapScoringStart,
  handleRoadmapScoringStop,
  handleTaskSuggestionAccept,
  handleTaskSuggestionDismiss,
  handleTaskObjectivesMove,
  handleObjectiveSuggestionAccept,
  handleObjectiveSuggestionDismiss,
} from './routes/roadmap-priority.js';
import {
  handleLabList,
  handleLabShow,
  handleLabSync,
  handleLabSyncJobStart,
  handleLabSyncJobCurrent,
  handleLabTweaks,
  handleLabBinding,
  handleLabCredentialsGet,
  handleLabCredentialsSet,
} from './routes/lab.js';
import {
  handleLabBoardCreate,
  handleLabBoardDelete,
  handleLabBoardPut,
  handleLabBoardShow,
  handleLabBoardsList,
  handleLabBlockPut,
  handleLabBlockShow,
  handleLabBlocksList,
  handleLabCaches,
  handleLabExplorer,
} from './routes/lab-boards.js';
import { sweepBoardStaging } from '../lib/lab/boards.js';
import { removeLegacyTelegramFiles } from '../lib/telegram/legacy.js';
import { registerTelegramRoutes } from './routes/telegram.js';
import { registerAccessRoutes } from './routes/access.js';
import { registerMemoryVersionRoutes } from './routes/memory-version.js';
import { registerMemoryViewRoutes } from './routes/memory-view.js';
import { registerSlackRoutes } from './routes/slack.js';
import { startTelegramHub, stopTelegramHub } from './telegram/start.js';
import {
  handleAutomationsList,
  handleAutomationsRunStatus,
  handleAutomationsShow,
  handleAutomationsRunNow,
  handleAutomationsApprove,
  handleAutomationsReject,
  handleAutomationsCard,
  handleAutomationsSession,
  handleAutomationsEnable,
  handleAutomationsDisable,
  handleAutomationsDispatcherStatus,
  handleAutomationsDispatcherInstall,
  handleAutomationsDispatcherUninstall,
  handleAutomationsFlow,
  handleAutomationsQuestionsList,
  handleAutomationsQuestionAnswer,
  handleAutomationsQueue,
  handleAutomationsAttention,
  handleAutomationsAttentionAck,
  handleAutomationsThreads,
  handleAutomationsThreadsUnread,
  handleAutomationsThreadGet,
  handleAutomationsThreadRead,
  handleAutomationsThreadReply,
  handleAutomationsReplyJob,
  handleAutomationsCreate,
  handleAutomationsUpdate,
  handleAutomationsDelete,
  handleAutomationsPhotoGet,
  handleAutomationsPhotoUpload,
  handleAutomationsSay,
} from './routes/automations.js';
import {
  handleScorecardCheck, handleScorecardCriteria, handleScorecardDraft, handleScorecardFresh, handleScorecardGet, handleScorecardGoal, handleScorecardWatch,
  handleScorecardLessonUndo, handleScorecardLessonUse, handleScorecardMove, handleScorecardRate, handleScorecardVerdict,
} from './routes/agent-scorecard.js';
import { handleLearnedDrop, handleLearnedEdit, handleLearnedGet, handleLearnedKeep, handleLearnedRevert, handleLearnedUndo, handleMemberRules } from './routes/learned.js';
import {
  handleAgentsList,
  handleAgentsShow,
  handleAgentsCreate,
  handleLauncherGlobalAgents,
  handleLauncherGlobalAgentsCreate,
  handleAgentsUpdate,
  handleAgentsDelete,
  handleAgentsAmendmentRevert,
  handleAgentsAmendments,
  handleAgentsApprove,
  handleAgentsBoardScope,
  handleAgentsSetEnabled,
  handleAgentsPlace,
  handleAgentsSummary,
  handleAgentsPhotoGet, handleAgentsStage, handleAgentsHistory, handleAgentsMedia,
  handleAgentsPhotoUpload,
  handleAgentsPhotoRemove,
} from './routes/agents.js';
import { handleAgentPermissions, handleAgentPermissionRemove } from './routes/grants.js';
import {
  handleAgentSyncState,
  handleAgentSyncConfirm,
  handleAgentsInbox,
  handleAgentsInboxAction,
  handleAgentsBringHere,
} from './routes/agent-sync.js';
import {
  handleThesesList,
  handleThesesSummary,
  handleThesesCreate,
  handleThesesShow,
  handleThesesUpdate,
  handleThesesDelete,
  handleThesesAddPrediction,
  handleThesesAddEvidence,
  handleThesesSetStatus,
  handleThesesLink,
  handleThesesUnlink,
  handleThesesChangelog,
  handleThesesPromote,
  handleLearningEnable,
  handleLearningDisable,
} from './routes/theses.js';
import { handleBoardGet, handleBoardSharedPut, handleBoardLocalPut } from './routes/board.js';
import {
  handleWhiteboardsList, handleWhiteboardsCreate, handleWhiteboardGet, handleWhiteboardRev, handleWhiteboardDesign, handleWhiteboardDesignUsers,
  handleWhiteboardPut, handleWhiteboardDelete, handleWhiteboardDefault, handleWhiteboardRename,
  handleWhiteboardPages, handleWhiteboardTrashList, handleWhiteboardRestore,
  handleWhiteboardFilePost, handleWhiteboardFileGet, handleWhiteboardGroupRename,
  handleWhiteboardGroupOrderGet, handleWhiteboardGroupOrderPut, handleWhiteboardEmptyFolders,
  handleQuickEditStatus, handleQuickEditStart, handleQuickEditLast, handleQuickEditJob, handleQuickEditStop, handleQuickEditUndo,
  handleWhiteboardCommentsList,
  handleWhiteboardCommentAdd,
  handleWhiteboardCommentAction,
  handleWhiteboardGuestChanges,
  handleWhiteboardGuestUndo,
} from './routes/whiteboards.js';
import { handleChatHtmlKitGet } from './routes/chat-html-kit.js';
import { handleDesignChanges, handleDesignCover, handleDesignPage, handleDesignRev, handleDesignSeen, handleDesignSpecimen, handleDesignState, handleDesignThemes, handleDesignSystemInit, handleDesignFlowCreate } from './routes/design.js';
import { handleStudioAsset, handleStudioBrief, handleStudioCurrent, handleStudioFile, handleStudioFolders, handleStudioLayer, handleStudioLibrary, handleStudioRender, handleStudioThumb, handleStudioVersionFile, handleStudioVersionPath } from './routes/studio.js';
import {
  handleAgentCapabilities,
  handleOpenTerminal,
  handleOpenFullDiskAccess,
  handleAgentInstall,
  handleAgentInstallStatus,
  handleAgentPromptToken,
  handleAgentModelConfig,
  handleAgentSessionModel,
  handleAgentSessionStats,
  handleAgentGoalLive,
  handleAgentCouncilLive,
  attachAgentTerminal,
  ptyPresent,
} from './routes/agent-terminal.js';
import { handleOnboardingAgents, handleOnboardingFix, handleOnboardingGithubProbe, handleOnboardingFixCancel, handleOnboardingReadiness } from './routes/onboarding.js';
import { handleAgentStats, handleAgentStatsPrice } from './routes/agent-stats.js';
import { handleAgentUsageLimits } from './routes/agent-usage.js';
import { claimOwnedPort } from './owned-ports.js';
import { closeAllWebSessions } from './web-session-proxy.js';
import {
  handleAgentAccountsAdopt, handleAgentAccountsAutoSwitch,
  handleAgentAccountsSwitchPolicy, handleAgentAccountsList, handleAgentAccountsOwnerOnly, handleAgentAccountsAgentThreshold,
  handleAgentAccountsRulesGet,
  handleAgentAccountsRulesSet,
  handleAgentAccountsLogin, handleAgentAccountsRelogin, handleAgentAccountsPreferred, handleAgentAccountsRefresh,
  handleAgentAccountsReorder, handleAgentAccountsRemove,
} from './routes/agent-accounts.js';
import {
  handleMcpOverview, handleMcpCodex, handleMcpAntigravity, handleMcpCodexConnect, handleMcpCheck, handleMcpConnect, handleMcpConnectStatus, handleMcpConnectCancel,
  handleMcpServerSave, handleMcpServerRemove, handleMcpServerMove, handleMcpImport,
} from './routes/agent-mcp.js';
import {
  handleAgentMcpProjectGet, handleAgentMcpProjectAdopt, handleAgentMcpProjectRemove,
} from './routes/agent-mcp-project.js';
import { handleAgentTaskProgress, handleAgentSessionFacts } from './routes/agent-shelf.js';
import { handleAgentTeammates, handleAgentTeammateHistory } from './routes/agent-teammates.js';
import { handleAppMachine } from './routes/machine.js';
import { handleSuperPhoneAnswer, handleSuperPhonePermission, handleSuperPhoneQuestions } from './routes/super-phone-questions.js';
import { handleMacOwnerInput } from './mac-owner.js';
import { handleSuperReadGet, handleSuperReadPost } from './routes/super-read.js';
import { handleSuperStageGet, handleSuperStageLayout, handleSuperStageSeen, handleSuperWake, handleSuperStagePad, handleSuperStageLater } from './routes/super-remote.js';
import { attachAgentChat, handleAgentLiveChats, handleAgentChatHistory, handleAgentSlashCommands, handleAgentFile, handleAgentBoardAssets, handleAgentReveal, handleAgentGrant, handleAgentPhoneGrant, handleLoopbackGrantsGet, handleLoopbackGrantSet, handleWebSessionOpen, handleAgentBackgroundOutput } from './routes/agent-chat.js';
import { handleAgentChatSessions } from './routes/agent-chat-sessions.js';
import { handleAgentDrop, handleAgentDropPath } from './routes/agent-drop.js';
import { handleAgentPickPaths } from './routes/agent-pick.js';
import { handleNotificationsGet, handleNotifyPost } from './routes/notifications.js';
import { handleAgentSecret } from './routes/agent-secret.js';
import { attachPhoneRunTerminal, handleAgentCards, wireRunRegistry } from './routes/run-terminal.js';
import { CARD_ACTION_ROUTES, CARD_OWNER_ONLY_MESSAGE } from './routes/card-actions.js';
import { setOwnerCardRemindBanner } from '../lib/telegram/back-at-mac.js';
import { redactTicketUrl } from './card-ticket.js';
import {
  handleVoiceStt, handleVoiceTts, handleVoiceWarm, handleVoiceStatus, handleVoiceConfigPut, handleVoiceFocus, handleVoiceLog,
  handleVoiceRetranscribe,
  handleDictationStatus, handleDictationInstall,
} from './routes/agent-voice.js';
import { handleVoiceSummary, handleVoiceSummaryAudio } from './routes/voice-summary.js';
import { pruneTakes } from '../lib/voice/voiceLog.js';
import { handleTakeOpen, handleTakeChunk, handleTakeStatus, handleTakeFinish, handleTakeAudio, handleTakeDelete, handleTakesList, handleTakesSettle, handleTakeClaim, handleTakeDelivered, handleChipTakeKeep } from './routes/agent-voice-take.js';
import { handleAgentDownload } from './routes/agent-download.js';
import { handleAgentChatOf, handleAgentSessionsGet, handleAgentSessionsPut, handleAgentWindowOrderPut } from './routes/agent-sessions.js';
import { handleContextHandoffDefaultGet } from './routes/agent-handoff-default.js';
import { handleConnectionsList, handleConnectionsCreate, handleConnectionsDelete } from './routes/connections.js';
import { handlePeerList, handlePeerLogo, handlePeerMailList, handlePeerSend, handlePeerMailStatus } from './routes/peer.js';
import { handleFederationInboxGet, handleFederationSyncPost } from './routes/federation.js';
import { handleVersionCheckGet } from './routes/version-check.js';
import { handleTaxonomyGet } from './routes/taxonomy.js';
import { handleRecallGet, handleRecallPromptPost, handleRecallHaikuGet } from './routes/recall.js';
import { handleAgentWorkSelect } from './routes/agent-work.js';
import {
  handleBrainAuthDeviceStart,
  handleBrainAuthDevicePoll,
  handleBrainAuthStatus,
  handleBrainAuthToken,
  handleBrainAuthLogout,
  handleBrainAuthProjectToken,
} from './routes/brain-auth.js';
import {
  handleBrainStatus,
  handleBrainSync,
  handleBrainSettingsGet as handleBrainSyncSettingsGet,
  handleBrainSettingsPost as handleBrainSyncSettingsPost,
  handleBrainOriginCreate,
  handleBrainOriginPreview,
  handleBrainOriginAttach,
  handleBrainOriginUpdate,
  handleBrainOriginDetach,
  handleBrainScrubIgnore,
  handleBrainTeamUpdates,
  handleBrainTeamFetch,
} from './routes/brain.js';
import {
  handleLinkedReposList,
  handleLinkedReposLink,
  handleLinkedReposClone,
  handleLinkedReposUnlink,
} from './routes/linked-repos.js';
import { listVaults } from '../lib/vaults.js';
import { receiveOwnerKey } from './owner-key.js';
import {
  handleAppsList, handleAppsLaunchWindow, handleAppsRunning, handleAppsEmbedCheck, handleAppSay, handleAppChats, handleAppChatClose, handleAppChatTitle, handleAppLaunch, handleAppStop, handleAppStatus,
  handleAppLogs, handleAppSnapshot, handleAppCall, handleAppDelete, handleAppIcon, startAppsSweeper,
  handleAppMcpRequest, handleAppScheduleToggle,
  handleAppDataShare, handleAppSyncPause, handleAppSyncResume, recoverAppPullsAtStart, runAppReadTool, runAppReadBinary, appRuntimeOf,
} from './routes/apps.js';
import { handleWidgetConsent, handleWidgetInstall, handleWidgetPreview, handleWidgetRefresh, handleWidgetStatus, handleWidgetToggle } from './routes/apps-widget.js';
import { handleWidgetBoardGet, handleWidgetBoardOrder, handleWidgetBoardSize, handleDcInstall, handleDcToggle, handleWidgetGalleryGet, phoneWidgetRows, startLabWidgetTicker, stopLabWidgetTicker } from './apps/widget-board.js';
import { setWidgetAddress, startWidgetService, stopWidgetService, syncWidgets, widgetImage, widgetInstallPage, widgetOnHashes, widgetSummary } from './apps/widget-service.js';
import { AppHostStore } from './shares/app-hosts.js';
import { createAppHostListener, type AppHostListener } from './shares/app-host-listener.js';
import { createAppHostRoot, exposedProjects, OPEN_WAIT_MS, type AppHostRoot } from './shares/app-host-root.js';
import { configureFixedShares, restoreFixedShares } from './shares/registry.js';
import { appsHomeDir, configureAppHostHooks } from './routes/apps.js';
import { gatewayFor } from './apps/gateway.js';
import { appIconSource } from '../lib/apps/icon-source.js';
import { listApps, projectOfRecord, updateApp } from '../lib/apps/registry.js';
import { readEdgeRecord } from '../lib/handsfree/mac/identity.js';
import { appHostname } from '../lib/handsfree/mac/edge-client.js';
import { probeReachable } from '../lib/handsfree/mac/tunnel.js';
import { SHARE_PROBE_HEADER, SHARE_PROBE_PATH } from '../lib/shares/edge/contract.js';
import { homedir } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';
import { closeAllGateways, configureGateways } from './apps/gateway.js';
import {
  handleSharedList, handleSharedWaiting, handleInstallStatus, handleSharedAccept, handleInstallPreview, handleInstall, handleTrashList, handleTrashRestore,
  handlePublishGrant, handlePublishGrantCheck, handleAppConfigSuggest, handleSharePeople, handleShareInvite, handlePublish, handleAppStore, handleAppConfigGet, handleAppConfigSet, handleAppLogoSet, handleAppLogoReset, handleUpdateCheck, handleUpdateUndo,
  handleUpdateApply, handleAutoUpdate, handleDetach, handleUninstall,
} from './routes/apps-share.js';
import { handleAppRequestCard, handleAppRequestCreate, handleAppRequestLogo, handleAppRequestReceipt, handleAppRequestShown, handleAppRequestStatus, handleAppRequestWaiting } from './routes/apps-requests.js';
import { setAppRequestDelivery } from '../lib/apps/share/app-request.js';
import { relayCommand } from '../lib/assistant/relay.js';
import { isSuperManaged } from '../lib/super/inbox.js';
import './apps/gateway-w3.js';
import { existingRuntime, onOwnerStopChange, stopAllRuntimes } from '../lib/apps/supervisor.js';
import { closeMcpClients } from '../lib/apps/mcp-bridge.js';
import { readLauncherTheme } from './routes/launcher.js';
import { startParentDeathWatch, startVersionDriftWatch, startUpgradeReadyWatch, registerShutdownHandler, killTrackedChildren, publishDesktopServer } from './lifecycle.js';
import { startOrphanSweep } from './orphan-sweep.js';
import { handleEarlierCopy, handleEarlierCopyClose } from './routes/earlier-copy.js';
import { sweepEnded } from '../lib/super/worktree-sweep.js';
import { superWorktreeRoot } from '../lib/super/store.js';
import { startTaskJobLoop } from './task-job-loop.js';
import { startSchedulerWatch } from './scheduler-watch.js';
import { startClaudeUpdateJob } from './claude-update-job.js';
import { readyVersionOnDisk, startSelfUpdateJob } from './self-update-job.js';
import { startCodexEnsureJob } from './codex-ensure-job.js';
import { warmLoginPath } from '../lib/tool-finder.js';
import { warmBridgeNodeProbes } from '../lib/t3-bridge/node-floor.js';
import { startProjectCatchUpJob } from './project-catch-up-job.js';
import { startBrainAutoSyncJob } from './brain-auto-sync-job.js';
import { configureMacListener, configurePhoneAppOpen, macSession, registerHandsfreeMacRoutes, verifyAppHostProbeSeam, writeMacServerHint } from './routes/handsfree-mac.js';
import { registerShareRoutes } from './routes/shares.js';
import { registerShareEdgeRoutes } from './routes/shares-edge.js';
import { edgeCopies } from '../lib/shares/edge/publish.js';
import { closeAllShares, sweepShareDirs } from './shares/registry.js';
import { sweepLaunchSettings } from '../lib/claude-launch.js';
import { setThermalSource } from '../lib/voice/whisperPressure.js';
import { authFor, handleHandsfreeLogin, handleHandsfreeLogout, macHandsfreeAuth, onDeviceRevoked, onKeptDevicesChanged } from './handsfree-auth.js';
import { handleHandsfreePhone, handlePhonePages } from './handsfree-login.js';
import { handleAdminShutdown } from './routes/admin.js';
import { dreamcontextVersion, readDreamcontextVersionFromDisk } from '../lib/manifest.js';
import { prepareDashboardEnv } from '../lib/session-origin.js';

export interface ServerOptions {
  port: number;
  /** The pinned vault context root, or null in launcher mode (vault resolved per-request). */
  contextRoot: string | null;
  open: boolean;
  /** Network interface to bind. Defaults to loopback (127.0.0.1). */
  host?: string;
}

/**
 * Exported for tests: route ORDER is load-bearing (first match wins), so the
 * only honest way to assert `/api/core/people` is not swallowed by
 * `/api/core/:filename` is to match against the real router.
 */
export function buildRouter(): Router {
  const router = new Router();

  // Health
  router.get('/api/health', handleHealthGet);
  router.get('/api/changes', handleChangesGet);

  // Hands-free. The phone's sign-in/out: the Mac store on a Mac-mode phone socket (`authFor`);
  // the desktop has no device store, so 404 there.
  router.post('/api/handsfree/login', async (req, res) => {
    if (!authFor(req)) { sendError(res, 404, 'not_found', 'No route: POST /api/handsfree/login'); return; }
    await handleHandsfreeLogin(req, res);
  });
  router.post('/api/handsfree/logout', async (req, res) => {
    if (!authFor(req)) { sendError(res, 404, 'not_found', 'No route: POST /api/handsfree/logout'); return; }
    handleHandsfreeLogout(req, res);
  });
  router.get('/api/handsfree/phone', handleHandsfreePhone);
  // Mac mode (hands-free from this laptop through a tunnel): the main listener's panel routes.
  registerHandsfreeMacRoutes(router);
  // Live links: one app or one board over its own quick tunnel (src/server/routes/shares.ts).
  registerShareRoutes(router);
  // The board copy on the owner's Cloudflare account (plan tahta-uyku-kopya C1-WIRE).
  registerShareEdgeRoutes(router);
  // Telegram bindings (W2): page-called under /api/telegram, Rust-called under their own prefixes.
  registerTelegramRoutes(router);
  // People & permissions (slack-izin-profili C2): page-called, vault-scoped.
  registerAccessRoutes(router);
  registerSlackRoutes(router);
  // Memory version (plan hafiza-v2-ayar C5): the Settings card's read, its one-way press and its chat claim.
  registerMemoryVersionRoutes(router);
  // The new memory seen and written in the app (plan hafiza-v2-arayuz D12).
  registerMemoryViewRoutes(router);
  // Version-skew heal: ensure-dashboard shuts a stale server down through this.
  router.post('/api/admin/shutdown', handleAdminShutdown);

  // Tasks
  router.get('/api/tasks', handleTasksList);
  router.post('/api/tasks', handleTasksCreate);
  // Sync routes are registered BEFORE :slug — first match wins.
  router.get('/api/tasks/sync-status', handleTasksSyncStatus);
  router.post('/api/tasks/sync', handleTasksSync);
  router.post('/api/tasks/sync-jobs', handleTasksSyncJobStart);
  router.get('/api/tasks/sync-jobs/current', handleTasksSyncJobStatus);
  router.post('/api/tasks/sync-test', handleTasksSyncTest);
  router.get('/api/tasks/members', handleTasksMembers);
  router.get('/api/tasks/containers', handleTasksContainers);
  router.post('/api/tasks/provision', handleTasksProvision);
  router.get('/api/tasks/token-status', handleTasksTokenStatus);
  router.post('/api/tasks/token', handleTasksSetToken);
  router.get('/api/task-overrides', handleTaskOverrides);
  router.get('/api/task-overrides/doc', handleTaskOverrideDocGet);
  router.put('/api/task-overrides/doc', handleTaskOverrideDocSave);
  router.post('/api/task-overrides/fields', handleTaskOverrideAddField);
  router.delete('/api/task-overrides/fields/:key', handleTaskOverrideRemoveField);
  router.post('/api/task-overrides/statuses', handleTaskOverrideAddStatus);
  router.delete('/api/task-overrides/statuses/:key', handleTaskOverrideRemoveStatus);
  // Attachments (state/assets/<slug>/, local): before the generic :slug matchers.
  router.get('/api/tasks/:slug/assets', handleTaskAssetsList);
  router.get('/api/tasks/:slug/assets/raw', handleTaskAssetRaw);
  router.post('/api/tasks/:slug/assets', handleTaskAssetUpload);
  router.get('/api/tasks/:slug', handleTasksGet);
  router.get('/api/tasks/:slug/readiness', handleTasksReadiness);
  router.delete('/api/tasks/:slug', handleTasksDelete);
  router.patch('/api/tasks/:slug', handleTasksUpdate);
  router.post('/api/tasks/:slug/changelog', handleTasksChangelog);
  // The priority board: accept/dismiss the agent's suggestion, move one objective link.
  router.post('/api/tasks/:slug/suggestion/accept', handleTaskSuggestionAccept);
  router.post('/api/tasks/:slug/suggestion/dismiss', handleTaskSuggestionDismiss);
  router.post('/api/tasks/:slug/objectives/move', handleTaskObjectivesMove);
  // Assign to agent: sets `agent:`, applies the status rule, starts the agent's
  // call-target run with the task as data (409 when it is not approved to run).
  router.post('/api/tasks/:slug/assign-agent', handleTasksAssignAgent);
  router.post('/api/tasks/:slug/agent-action', handleTasksAgentAction);
  router.post('/api/tasks/:slug/objection', handleTasksObjection);
  router.post('/api/tasks/:slug/filing-approval', handleTasksFilingApproval);
  router.post('/api/tasks/:slug/insert', handleTasksInsert);

  // Sleep
  router.get('/api/sleep', handleSleepGet);
  router.patch('/api/sleep', handleSleepUpdate);
  // Registered through the standard router — never hand-wired around it — so
  // the global cross-site-write guard applies to the two mutating verbs.
  router.get('/api/sleep/specialists', handleSleepSpecialistsGet);
  router.get('/api/sleep/auto', handleSleepAutoGet);
  router.put('/api/sleep/auto', handleSleepAutoPut);
  router.post('/api/sleep/auto/cancel', handleSleepAutoCancel);
  // The sleep-eval labelling deck on the Tasks screen (tmp/sleep-eval/labels.json).
  router.get('/api/sleep-eval/labels', handleSleepEvalLabelsGet);
  router.post('/api/sleep-eval/labels', handleSleepEvalLabelsPost);

  // Core
  router.get('/api/core', handleCoreList);
  // People routes are registered BEFORE `/api/core/:filename` — first match
  // wins, so otherwise `/api/core/people` is swallowed as a core FILE named
  // "people" and answers 404 instead of the roster.
  router.get('/api/core/people', handlePeopleList);
  router.get('/api/core/people/:slug', handlePersonGet);
  router.put('/api/core/people/:slug', handlePersonUpdate);
  router.get('/api/core/:filename', handleCoreGet);
  router.put('/api/core/:filename', handleCoreUpdate);

  // Knowledge — `*slug` is a rest param so subdir-qualified slugs work
  // (e.g. data-structures/default, products/lina).
  router.get('/api/knowledge', handleKnowledgeList);
  // Embedded-image resolver for Excalidraw boards — registered before the
  // catch-all `*slug` GET so it isn't shadowed (distinct `knowledge-assets`
  // prefix, but keep it explicit).
  router.get('/api/knowledge-assets/*slug', handleKnowledgeAssets);
  // Notebook writes (C3-C6, C10). The trash and backlinks routes are registered BEFORE the
  // catch-all `*slug` routes: first match wins (a root page named `trash` is reserved, and a
  // slug ending in `/backlinks` is shadowed by the backlinks route).
  router.post('/api/knowledge', handleKnowledgeCreate);
  router.get('/api/knowledge/trash', handleKnowledgeTrashList);
  router.post('/api/knowledge/trash/:id/restore', handleKnowledgeTrashRestore);
  router.get('/api/knowledge/*slug/backlinks', handleKnowledgeBacklinks);
  router.put('/api/knowledge/*slug/body', handleKnowledgeBodyPut);
  router.post('/api/knowledge/*slug/move', handleKnowledgeMove);
  router.get('/api/knowledge/*slug', handleKnowledgeGet);
  router.patch('/api/knowledge/*slug', handleKnowledgeUpdate);
  router.delete('/api/knowledge/*slug', handleKnowledgeDelete);

  // Recall — local BM25 search across the brain (powers the Sleepy view).
  // The /haiku variant adds intent-aware, LLM-filtered recall for Ask mode.
  router.get('/api/recall/haiku', handleRecallHaikuGet);
  router.get('/api/recall', handleRecallGet);
  // The prompt hook's hybrid recall, run on this server's warm model (loopback only).
  router.post('/api/recall/prompt', handleRecallPromptPost);

  // Brain cloud-sync — GitHub sign-in (app-global) + per-vault brain repo ops.
  // The `/auth` and `/team` prefixes are vault-agnostic (see VAULT_AGNOSTIC_PREFIXES);
  // everything else is header-resolved vault-scoped. Static `device/*` segments are
  // registered explicitly (no param matcher shadows them). Thin over M1 in-process fns.
  router.post('/api/brain/auth/device/start', handleBrainAuthDeviceStart);
  router.post('/api/brain/auth/device/poll', handleBrainAuthDevicePoll);
  router.get('/api/brain/auth/status', handleBrainAuthStatus);
  router.post('/api/brain/auth/token', handleBrainAuthToken);
  router.post('/api/brain/auth/logout', handleBrainAuthLogout);
  router.post('/api/brain/auth/project-token', handleBrainAuthProjectToken);
  router.delete('/api/brain/auth/project-token', handleBrainAuthProjectToken);
  router.get('/api/brain/team/updates', handleBrainTeamUpdates);
  router.post('/api/brain/team/fetch', handleBrainTeamFetch);
  router.get('/api/brain/status', handleBrainStatus);
  router.post('/api/brain/sync', handleBrainSync);
  router.get('/api/brain/settings', handleBrainSyncSettingsGet);
  router.post('/api/brain/settings', handleBrainSyncSettingsPost);
  router.post('/api/brain/origin/create', handleBrainOriginCreate);
  router.post('/api/brain/origin/preview', handleBrainOriginPreview);
  router.post('/api/brain/origin/attach', handleBrainOriginAttach);
  router.post('/api/brain/origin/update', handleBrainOriginUpdate);
  router.post('/api/brain/origin/detach', handleBrainOriginDetach);
  router.post('/api/brain/scrub/ignore', handleBrainScrubIgnore);

  // Linked repos — the shared brain governs bare code repos (products) with no
  // `_dream_context/` of their own. Vault-scoped (header-resolved, NOT vault-
  // agnostic), desktop-gated. Thin over the in-process `linked-repos.ts` fns.
  router.get('/api/linked-repos', handleLinkedReposList);
  router.post('/api/linked-repos/link', handleLinkedReposLink);
  router.post('/api/linked-repos/clone', handleLinkedReposClone);
  router.post('/api/linked-repos/unlink', handleLinkedReposUnlink);

  // Graph
  router.get('/api/graph', handleGraphGet);
  router.get('/api/graph/content', handleGraphContentGet);

  // Council
  router.get('/api/council', handleCouncilList);
  router.get('/api/council/:debateId', handleCouncilGet);
  router.get('/api/council/:debateId/:personaSlug/research/:researchSlug', handleCouncilResearchGet);

  // Config
  router.get('/api/config', handleConfigGet);
  router.patch('/api/config', handleConfigUpdate);

  // Launcher (vault-agnostic): discover candidate vaults, register one, detect
  // tech stack for the quiz, and scaffold a new/existing project (onboarding).
  // dreamcontext Apps (src/server/routes/apps.ts). launch-window and running are vault-agnostic
  // (the app runner calls them, VAULT_AGNOSTIC_PREFIXES); the rest act on the request's project.
  router.get('/api/apps', handleAppsList);
  router.post('/api/apps/launch-window', handleAppsLaunchWindow);
  router.get('/api/apps/running', handleAppsRunning);
  router.post('/api/apps/embed-check', handleAppsEmbedCheck);
  // Shared apps (src/server/routes/apps-share.ts): the fixed paths first.
  router.get('/api/apps/shared', handleSharedList);
  router.get('/api/apps/shared/waiting', handleSharedWaiting);
  router.get('/api/apps/install/status', handleInstallStatus);
  router.post('/api/apps/shared/accept', handleSharedAccept);
  router.post('/api/apps/install/preview', handleInstallPreview);
  router.post('/api/apps/install', handleInstall);
  router.get('/api/apps/trash', handleTrashList);
  router.post('/api/apps/trash/restore', handleTrashRestore);
  // An agent's request for an app action (app-onay-karti C3): before the `:slug` routes.
  router.post('/api/apps/requests', handleAppRequestCreate);
  router.get('/api/apps/requests/waiting', handleAppRequestWaiting);
  router.get('/api/apps/requests/card/:proposal', handleAppRequestCard);
  router.post('/api/apps/requests/card/:proposal/shown', handleAppRequestShown);
  router.post('/api/apps/requests/card/:proposal/receipt', handleAppRequestReceipt);
  router.get('/api/apps/requests/:id/logo', handleAppRequestLogo);
  router.get('/api/apps/requests/:id', handleAppRequestStatus);
  router.post('/api/apps/:slug/publish/grant/check', handlePublishGrantCheck);
  router.post('/api/apps/:slug/publish/grant', handlePublishGrant);
  router.get('/api/apps/:slug/store', handleAppStore);
  router.post('/api/apps/:slug/publish', handlePublish);
  router.get('/api/apps/:slug/config/suggest', handleAppConfigSuggest);
  router.get('/api/apps/:slug/config', handleAppConfigGet);
  router.get('/api/apps/:slug/share/people', handleSharePeople);
  router.post('/api/apps/:slug/share/invite', handleShareInvite);
  router.post('/api/apps/:slug/config', handleAppConfigSet);
  router.post('/api/apps/:slug/logo', handleAppLogoSet);
  router.post('/api/apps/:slug/logo/reset', handleAppLogoReset);
  router.post('/api/apps/:slug/update/check', handleUpdateCheck);
  router.post('/api/apps/:slug/update/undo', handleUpdateUndo);
  router.post('/api/apps/:slug/update', handleUpdateApply);
  router.post('/api/apps/:slug/auto-update', handleAutoUpdate);
  router.post('/api/apps/:slug/detach', handleDetach);
  router.post('/api/apps/:slug/uninstall', handleUninstall);
  router.post('/api/apps/:slug/launch', handleAppLaunch);
  router.post('/api/apps/:slug/say', handleAppSay);
  router.get('/api/apps/:slug/chats', handleAppChats);
  router.post('/api/apps/:slug/chats/close', handleAppChatClose);
  router.post('/api/apps/:slug/chats/title', handleAppChatTitle);
  router.post('/api/apps/:slug/stop', handleAppStop);
  router.get('/api/apps/:slug/status', handleAppStatus);
  router.get('/api/apps/:slug/logs', handleAppLogs);
  router.get('/api/apps/:slug/icon', handleAppIcon);
  router.post('/api/apps/:slug/snapshot', handleAppSnapshot);
  router.post('/api/apps/:slug/call', handleAppCall);
  // Phone widgets (telefon-widget r2): on is the owner's tap, off any local caller.
  router.get('/api/apps/:slug/widget', handleWidgetStatus);
  router.post('/api/apps/:slug/widget', handleWidgetToggle);
  router.post('/api/apps/:slug/widget/install', handleWidgetInstall);
  router.post('/api/apps/:slug/widget/refresh', handleWidgetRefresh);
  router.post('/api/apps/:slug/widget/preview', handleWidgetPreview);
  router.post('/api/apps/:slug/widget/consent', handleWidgetConsent);
  // The phone's Widgets board (widget-ekleme-2 C2): every source, vault-agnostic.
  router.get('/api/widgets/board', handleWidgetBoardGet);
  router.post('/api/widgets/board', handleWidgetBoardOrder);
  router.post('/api/widgets/size', handleWidgetBoardSize);
  router.get('/api/widgets/gallery', handleWidgetGalleryGet);
  router.post('/api/widgets/dc', handleDcToggle);
  router.post('/api/widgets/dc/install', handleDcInstall);
  router.post('/api/apps/:slug/mcp-request', handleAppMcpRequest);
  router.post('/api/apps/:slug/schedules/:id', handleAppScheduleToggle);
  // Team data (app-veri-ortak K3, K7): the owner's consent, and a team pull's pause.
  router.post('/api/apps/:slug/data-share', handleAppDataShare);
  router.post('/api/apps/:slug/sync-pause', handleAppSyncPause);
  router.delete('/api/apps/:slug/sync-pause', handleAppSyncResume);
  router.delete('/api/apps/:slug', handleAppDelete);

  router.get('/api/launcher/discover', handleLauncherDiscover);
  router.get('/api/launcher/detect', handleLauncherDetect);
  router.get('/api/launcher/defaults', handleLauncherDefaults);
  router.get('/api/launcher/catalog', handleLauncherCatalog);
  router.post('/api/launcher/register', handleLauncherRegister);
  // This machine's global agents (D1): listed and created from the launcher, no project needed.
  router.get('/api/launcher/global-agents', handleLauncherGlobalAgents);
  router.post('/api/launcher/global-agents', handleLauncherGlobalAgentsCreate);

  // The dreamcontext Assistant (vault-agnostic; every route self-gates — see routes/assistant.ts).
  router.get('/api/assistant/status', handleAssistantStatus);
  router.get('/api/assistant/rollup', handleAssistantRollup);
  router.get('/api/assistant/glance', handleAssistantGlance);
  router.post('/api/assistant/answer', handleAssistantOwnerAnswer);
  router.post('/api/assistant/delegations/dismiss', handleAssistantDelegationDismiss);
  // The notch inbox: finished chats, automation posts and runs, account notices (notch-inbox.ts).
  wireNotchInbox();
  // The Super Agent's reply while handed over is also a banner a click routes to its stage.
  // A member's reply comes with sound (plan r4 D6); main's own stays silent.
  // The notch draws that reply as a row, so an open notch holds the banner back (notchShows).
  // The same poster carries news the notch does not show (an account move): `notchShows` false.
  setSuperFinishBanner((title, body, link, sound, notchShows = true) => { if (isDesktop()) notifyViaBundle(title, body, undefined, { link, notchShows, ...(sound ? { sound } : {}) }); });
  // A question the Super Agent puts to the owner reaches him whatever page the window shows.
  // The notch glance lists the queue head. While the notch is on screen no banner is posted,
  // the history row still is, and this says `held`: not a channel in `via` (he may not have
  // looked), and the window's job bar posts no banner of its own for it (`serverBannered`).
  const ownerBanner = (title: string, body: string, link: string | null): boolean | 'held' => {
    if (!isDesktop()) return false;
    if (notchCovers(true)) { recordNotification({ title: title.replace(/[\r\n]+/g, ' '), body, link, file: null }); return 'held'; }
    return notifyViaBundle(title, body, undefined, { link });
  };
  setOwnerQuestionSinks({
    presence: () => ({ vault: lookingAt(), session: lookingAtSession() }),
    banner: ownerBanner,
  });
  // Telegram's "Mac'e dönünce hatırlat" (sahip-karti-yerinde K7) rings through the same path.
  setOwnerCardRemindBanner(ownerBanner);
  router.get('/api/assistant/inbox', handleAssistantInbox);
  router.post('/api/assistant/inbox/dismiss', handleAssistantInboxDismiss);
  router.post('/api/assistant/inbox/seen', handleAssistantInboxSeen);
  router.post('/api/assistant/inbox/mute', handleAssistantInboxMute);
  router.post('/api/assistant/presence', handleAssistantPresence);
  router.post('/api/assistant/create', handleAssistantCreate);
  router.get('/api/assistant/profile', handleAssistantProfileGet);
  router.post('/api/assistant/profile', handleAssistantProfileSet);
  router.get('/api/assistant/avatar', handleAssistantAvatarGet);
  router.post('/api/assistant/avatar', handleAssistantAvatarSet);
  router.delete('/api/assistant/avatar', handleAssistantAvatarDelete);
  router.get('/api/assistant/proposals', handleAssistantProposalsList);
  router.post('/api/assistant/proposals/:id', handleAssistantProposalDecide);
  router.post('/api/assistant/windows', handleAssistantWindowRegister);
  router.post('/api/assistant/windows/release', handleAssistantWindowRelease);
  router.get('/api/assistant/windows', handleAssistantWindowLookup);
  router.post('/api/assistant/open', handleAssistantOpen);
  router.post('/api/assistant/commands/:id/bind', handleAssistantCommandBind);
  router.post('/api/assistant/commands/:id/claim', handleAssistantCommandClaim);
  router.post('/api/assistant/commands/:id/result', handleAssistantCommandResult);
  router.get('/api/assistant/projects', handleAssistantProjects);
  router.get('/api/assistant/sessions', handleAssistantSessions);
  router.get('/api/assistant/watch', handleAssistantWatch);
  router.get('/api/assistant/recall', handleAssistantRecall);
  router.get('/api/assistant/index', handleAssistantIndex);
  router.get('/api/assistant/read', handleAssistantRead);
  router.post('/api/assistant/broadcast', handleAssistantBroadcast);
  router.post('/api/assistant/ui/:verb', handleAssistantUi);
  // A project chat's agent drives its own window (dreamcontext window …); token-gated per chat.
  router.post('/api/window/:verb', handleWindowCommand);
  router.get('/api/window/hello', handleWindowHello);
  // A normal chat's right panel (dreamcontext present): token-gated per chat; the window's doors.
  router.post('/api/panel/v/:verb', handlePanelVerb);
  router.get('/api/chat-panel/state', handleChatPanelState);
  router.post('/api/chat-panel/browser', handleChatPanelBrowser);
  // The owner's logins from his own Chrome (plan chrome-cookie-aktar C2): owner page only; the
  // shell posts /import itself after reading the Keychain and decrypting (no key ever arrives).
  router.get('/api/browser-import/sources', handleBrowserImportSources);
  router.get('/api/browser-import/state', handleBrowserImportState);
  router.post('/api/browser-import/sites', handleBrowserImportSites);
  router.post('/api/browser-import/import', handleBrowserImportImport);
  router.post('/api/browser-import/remove', handleBrowserImportRemove);
  // The project's Super Agent (Chat hand-over). Its own verbs are token-gated to the vault's
  // recorded super session; the owner's routes answer only this machine's desktop window.
  router.post('/api/super/v/:verb', handleSuperVerb);
  router.get('/api/super/state', handleSuperStateGet);
  // The owner answers one item in place from his bar or the Super chat card (uye-bildirim K5, G4).
  router.post('/api/super/owner-answer', handleSuperOwnerAnswer);
  router.post('/api/super/enable', handleSuperEnable);
  router.get('/api/super/first-read', handleSuperFirstReadGet);
  router.post('/api/super/first-read', handleSuperFirstReadPost);
  router.post('/api/super/disable', handleSuperDisable);
  router.post('/api/super/layout', handleSuperLayout);
  router.post('/api/super/activity', handleSuperActivity);
  router.post('/api/super/recap', handleSuperRecap);
  router.post('/api/super/fresh', handleSuperFresh);
  router.post('/api/super/end', handleSuperEnd);
  router.post('/api/super/seen', handleSuperSeen);
  router.post('/api/super/owed/drop', handleSuperOwedDrop);
  router.post('/api/super/pad', handleSuperPad);
  router.post('/api/super/pad/add', handleSuperPadAdd);
  router.post('/api/super/later', handleSuperLater);
  router.post('/api/super/browser', handleSuperBrowser);
  router.post('/api/super/pad/remove', handleSuperPadRemove);
  router.get('/api/super/agenda-day', handleSuperAgendaDay);
  router.get('/api/super/agenda-days', handleSuperAgendaDays);
  router.post('/api/super/open', handleSuperOpen);
  router.post('/api/super/member', handleSuperMember);
  // The Global team's home: prepared (and repaired) on every open from the side menu.
  router.post('/api/global-team/open', handleGlobalTeamOpen);
  // Threads (plan threads C4): one place every agent posts to the owner, across projects. Fixed
  // paths before `:ref`; vault-agnostic (VAULT_AGNOSTIC_PREFIXES). The queue's hand-off events
  // land as `system` lines in the post (armed once).
  armThreadsSinks();
  router.get('/api/threads', handleThreadsFeed);
  router.get('/api/threads/unread', handleThreadsUnread);
  router.get('/api/threads/targets', handleThreadsTargets);
  router.post('/api/threads/read', handleThreadsRead);
  router.post('/api/threads/say', handleThreadsSay);
  router.post('/api/threads/channels', handleThreadsChannels);
  router.get('/api/threads/:ref', handleThreadsDetail);
  router.post('/api/assistant/look', handleAssistantLook);
  router.post('/api/assistant/apps', handleAssistantApps);
  router.post('/api/assistant/app-open', handleAssistantAppOpen);
  router.post('/api/assistant/app-do', handleAssistantAppDo);
  router.post('/api/assistant/app-shot', handleAssistantAppShot);
  router.post('/api/launcher/scaffold', handleLauncherScaffold);
  router.get('/api/launcher/agent-settings', handleAgentSettingsGet);
  router.post('/api/launcher/agent-settings', handleAgentSettingsSet);
  // Launcher window preferences (Space vs List) — kept out of localStorage
  // because the desktop app's loopback port, and so its origin, changes every launch.
  router.get('/api/launcher/ui-settings', handleLauncherUiGet);
  router.post('/api/launcher/ui-settings', handleLauncherUiSet);
  // Launcher project status (green/yellow/red) + per-project update + the
  // cross-vault federation "reads" graph (nodes, edges, connect/disconnect).
  router.get('/api/launcher/status', handleLauncherStatus);
  // `<img src>`-fetched vault logo for the launcher cards / Space chips —
  // registration is the only gate (the user's own registry, not a peer's file).
  router.get('/api/launcher/logo', handleLauncherLogo);
  // SET a vault's logo from the launcher (magic-byte-verified raster → assets/logo.<ext>).
  // Mutation; behind the CSRF guard like every launcher POST.
  router.post('/api/launcher/logo', handleLauncherLogoSet);
  router.post('/api/launcher/logo/remove', handleLauncherLogoRemove);
  router.post('/api/launcher/touch', handleLauncherTouch);
  router.post('/api/launcher/unregister', handleLauncherUnregister);
  router.post('/api/launcher/update', handleLauncherUpdate);
  router.post('/api/launcher/upgrade', handleLauncherUpgrade);
  router.get('/api/launcher/upgrade/status', handleLauncherUpgradeStatus);
  router.get('/api/launcher/self-update', handleLauncherSelfUpdateGet);
  router.post('/api/launcher/self-update', handleLauncherSelfUpdatePost);
  router.get('/api/launcher/update-channel', handleLauncherUpdateChannelGet);
  router.get('/api/launcher/beta-features', handleLauncherBetaFeaturesGet);
  router.post('/api/launcher/update-channel', handleLauncherUpdateChannelPost);
  router.post('/api/launcher/app-update-check', handleLauncherAppUpdateCheckPost);
  router.post('/api/launcher/relaunch', handleLauncherRelaunch);
  router.get('/api/launcher/federation-graph', handleLauncherFederationGraph);
  router.post('/api/launcher/connection', handleLauncherConnectionCreate);
  router.post('/api/launcher/connection/remove', handleLauncherConnectionRemove);
  router.post('/api/launcher/sync', handleLauncherSyncCreate);
  router.post('/api/launcher/sync/remove', handleLauncherSyncRemove);
  router.get('/api/launcher/github/repos', handleLauncherGithubRepos);
  router.post('/api/launcher/clone', handleLauncherClone);
  router.get('/api/launcher/clone/status', handleLauncherCloneStatus);
  router.post('/api/launcher/clone/cancel', handleLauncherCloneCancel);
  router.get('/api/sleepy/video', handleSleepyVideo);
  router.get('/api/sleepy/anim', handleSleepyAnim);

  // Agent terminal — real interactive Claude Code in the vault (desktop-only).
  // /capabilities is vault-agnostic; /open-terminal needs the active vault.
  // The embedded terminal itself is a WebSocket upgrade (see attachAgentTerminal),
  // not a router route.
  router.get('/api/agent/capabilities', handleAgentCapabilities);
  // Model/effort options + the user's CLI defaults, and a session's current model (from its
  // transcript). Vault-agnostic — they read the Claude CLI's own state, not the vault.
  router.get('/api/agent/model-config', handleAgentModelConfig);
  // The tools a chat can run on (Track T): read from disk, agnostic like model-config.
  router.get('/api/agent/tools', handleAgentTools);
  // Each tool's models per account (Settings > Models): agnostic like model-config.
  router.get('/api/agent/model-catalog', handleAgentModelCatalog);
  // Every registered adapter as data (plan gemini-esitlik C5): tools, capabilities, accounts, models.
  router.get('/api/agent-runtime/tools', handleAgentRuntimeTools);
  // OpenRouter models (plan openrouter-modeller C3): search, connect, disconnect; never the key.
  router.get('/api/openrouter/models', handleOpenRouterModels);
  router.get('/api/openrouter/connected', handleOpenRouterConnected);
  router.post('/api/openrouter/connected', handleOpenRouterConnect);
  router.delete('/api/openrouter/connected', handleOpenRouterDisconnect);
  router.post('/api/agent/tool-handoff', handleAgentToolHandoff);
  // The account's 5-hour + weekly caps, from Claude Code's own cache. Vault-agnostic for
  // the same reason model-config is: it reads the user's install, not a project.
  router.get('/api/agent/usage-limits', handleAgentUsageLimits);
  router.get('/api/agent/stats', handleAgentStats);
  router.post('/api/agent/stats/price', handleAgentStatsPrice);
  // Multi-account. Vault-agnostic for the same reason usage-limits is: these read and write
  // the user's Claude installs, not any project's brain.
  router.get('/api/agent/accounts', handleAgentAccountsList);
  router.post('/api/agent/accounts/adopt', withModelRefresh('claude', handleAgentAccountsAdopt));
  router.post('/api/agent/accounts/login', withModelRefresh('claude', handleAgentAccountsLogin));
  router.post('/api/agent/accounts/relogin', withModelRefresh('claude', handleAgentAccountsRelogin));
  router.post('/api/agent/accounts/preferred', handleAgentAccountsPreferred);
  router.post('/api/agent/accounts/reorder', handleAgentAccountsReorder);
  router.post('/api/agent/accounts/refresh', handleAgentAccountsRefresh);
  router.post('/api/agent/accounts/remove', withModelRefresh('claude', handleAgentAccountsRemove));
  router.post('/api/agent/accounts/auto-switch', handleAgentAccountsAutoSwitch);
  router.post('/api/agent/accounts/switch-policy', handleAgentAccountsSwitchPolicy);
  router.post('/api/agent/accounts/owner-only', handleAgentAccountsOwnerOnly);
  router.post('/api/agent/accounts/agent-threshold', handleAgentAccountsAgentThreshold);
  router.get('/api/agent/accounts/rules', handleAgentAccountsRulesGet);
  router.post('/api/agent/accounts/rules', handleAgentAccountsRulesSet);
  // Per-tool accounts (Track T W2): Codex's, each route with its Claude twin's guard.
  router.get('/api/agent/accounts/codex', handleCodexAccountsList);
  router.post('/api/agent/accounts/codex/login', withModelRefresh('codex', handleCodexAccountsLogin));
  router.post('/api/agent/accounts/codex/adopt', withModelRefresh('codex', handleCodexAccountsAdopt));
  router.post('/api/agent/accounts/codex/remove', withModelRefresh('codex', handleCodexAccountsRemove));
  router.post('/api/agent/accounts/codex/reorder', handleCodexAccountsReorder);
  router.post('/api/agent/accounts/codex/refresh', handleCodexAccountsRefresh);
  router.get('/api/agent/accounts/antigravity', instanceAccountsList('antigravity'));
  router.post('/api/agent/accounts/antigravity/login', withModelRefresh('antigravity', instanceAccountsLogin('antigravity')));
  router.post('/api/agent/accounts/antigravity/remove', withModelRefresh('antigravity', instanceAccountsRemove('antigravity')));
  router.post('/api/agent/accounts/antigravity/reorder', instanceAccountsReorder('antigravity'));
  router.post('/api/agent/accounts/antigravity/refresh', instanceAccountsRefresh('antigravity'));
  // Settings → MCP (task mcp-management): every server × every Claude account, the probes that
  // fill it, a sign-in per account, and the store edits. Owner window only, reads included.
  // `/mcp` in Chat talks to its OWN process over the chat socket instead (agent-chat.ts).
  router.get('/api/agent/mcp/overview', handleMcpOverview);
  router.get('/api/agent/mcp/codex', handleMcpCodex);
  router.get('/api/agent/mcp/antigravity', handleMcpAntigravity);
  router.post('/api/agent/mcp/codex/connect', handleMcpCodexConnect);
  router.post('/api/agent/mcp/check', handleMcpCheck);
  router.post('/api/agent/mcp/connect', handleMcpConnect);
  router.get('/api/agent/mcp/connect/:ticket', handleMcpConnectStatus);
  router.delete('/api/agent/mcp/connect/:ticket', handleMcpConnectCancel);
  router.post('/api/agent/mcp/server', handleMcpServerSave);
  router.post('/api/agent/mcp/server/remove', handleMcpServerRemove);
  router.post('/api/agent/mcp/server/move', handleMcpServerMove);
  router.post('/api/agent/mcp/import', handleMcpImport);
  // Settings → MCP servers: the repo's `.mcp.json`, the only scope a TEAM can share.
  router.get('/api/agent/mcp/project', handleAgentMcpProjectGet);
  router.post('/api/agent/mcp/project/adopt', handleAgentMcpProjectAdopt);
  router.post('/api/agent/mcp/project/remove', handleAgentMcpProjectRemove);
  // Light mode's Auto reads the machine (memory, battery). Vault-agnostic: no project state.
  router.get('/api/app/machine', handleAppMachine);
  router.get('/api/agent/session-model', handleAgentSessionModel);
  router.get('/api/agent/session-stats', handleAgentSessionStats);
  router.get('/api/agent/chat-history', handleAgentChatHistory);
  // Every chat child running in this process (names, never paths): the phone drawer's
  // "Mac'te açık" section. Gated by isAgentRequest like its neighbours.
  router.get('/api/agent/live-chats', handleAgentLiveChats);
  // Why a chat waits after a server died hard, and the owner's one button for it.
  router.get('/api/agent/earlier-copy', handleEarlierCopy);
  router.post('/api/agent/earlier-copy/close', handleEarlierCopyClose);
  router.get('/api/agent/chat-of', handleAgentChatOf);
  // The request project's own logo, for the phone's Super rows (`<img>`, `?vault=`).
  router.get('/api/project-logo', handleProjectLogo);
  router.get('/api/agent/super-questions', handleSuperPhoneQuestions);
  router.post('/api/agent/super-answer', handleSuperPhoneAnswer);
  router.post('/api/agent/super-permission', handleSuperPhonePermission);
  // He wrote or answered a card on this Mac's page: "back at the Mac" (server/mac-owner.ts).
  router.post('/api/mac-owner/input', handleMacOwnerInput);
  router.get('/api/agent/super-read', handleSuperReadGet);
  router.post('/api/agent/super-read', handleSuperReadPost);
  // The remote screen's Super stage (read and arrange only; the Mac window stays the bridge).
  router.get('/api/agent/super-stage', handleSuperStageGet);
  router.post('/api/agent/super-stage/layout', handleSuperStageLayout);
  router.post('/api/agent/super-stage/seen', handleSuperStageSeen);
  // The phone starts a handed-over project's Super that runs no process (the Mac's own headless start).
  router.post('/api/agent/super-wake', handleSuperWake);
  router.post('/api/agent/super-stage/pad', handleSuperStagePad);
  router.post('/api/agent/super-stage/later', handleSuperStageLater);
  // The project's cached `/` list, for composers with no chat process (the #agents channel).
  router.get('/api/agent/slash-commands', handleAgentSlashCommands);
  // Every past conversation of THIS project, for the surface's "Past chats" picker —
  // registered before the bare /chat-history above only in reading order; they are
  // distinct exact paths.
  router.get('/api/agent/chat-sessions', handleAgentChatSessions);
  // The live output of a background shell, read straight off the CLI's own task-output file
  // (server-derived path) so the Chat view can show it for zero model tokens.
  router.get('/api/agent/bg-output', handleAgentBackgroundOutput);
  // Chat (BETA) file preview: read one file under the active vault's PROJECT root (never
  // `_dream_context/`-scoped like `graph/content`) — the slide-over/lightbox surfaces.
  router.get('/api/agent/file', handleAgentFile);
  // The embedded images of an Excalidraw board named in chat, so the transcript can DRAW it.
  router.get('/api/agent/board-assets', handleAgentBoardAssets);
  // Hand a file the transcript can't render (outside the project root) to the OS.
  router.post('/api/agent/reveal', handleAgentReveal);
  // The user allowing ONE named file outside the project root to be shown inline.
  router.post('/api/agent/grant', handleAgentGrant);
  router.post('/api/agent/phone-grant', handleAgentPhoneGrant);
  router.get('/api/agent/loopback-grants', handleLoopbackGrantsGet);
  router.post('/api/agent/loopback-grant', handleLoopbackGrantSet);
  router.post('/api/agent/web-session', handleWebSessionOpen);
  router.get('/api/agent/goal-live', handleAgentGoalLive);
  // Headless teammates: registered/launched `claude -p` runs, read off their own transcripts.
  router.get('/api/agent/teammates', handleAgentTeammates);
  router.get('/api/agent/teammate-history', handleAgentTeammateHistory);
  router.get('/api/agent/council-live', handleAgentCouncilLive);
  // The chat's pinned shelf: run progress counted off the task file's own acceptance
  // criteria, and the branch/worktree this session acts on. VAULT-SCOPED — both read one
  // project's brain, so neither goes in VAULT_AGNOSTIC_PREFIXES.
  router.get('/api/agent/task-progress', handleAgentTaskProgress);
  router.get('/api/agent/session-facts', handleAgentSessionFacts);
  router.post('/api/agent/open-terminal', handleOpenTerminal);
  router.post('/api/agent/open-full-disk-access', handleOpenFullDiskAccess);
  // In-app prerequisite installer (Claude CLI / node-pty) — vault-agnostic.
  router.post('/api/agent/install', handleAgentInstall);
  router.get('/api/agent/install/status', handleAgentInstallStatus);
  // First-run onboarding: the machine readiness report, and one fix at a time as a run polled
  // through /api/agent/install/status. Vault-agnostic; fix + cancel are desktop + this machine only.
  router.get('/api/onboarding/readiness', handleOnboardingReadiness);
  router.post('/api/onboarding/fix', handleOnboardingFix);
  router.post('/api/onboarding/fix/cancel', handleOnboardingFixCancel);
  router.post('/api/onboarding/agents', handleOnboardingAgents);
  router.get('/api/onboarding/github-probe', handleOnboardingGithubProbe);
  // Hand off an initial prompt of ANY size to a terminal session about to be opened: POST the
  // text, get a token, put the token (not the text) in the WS upgrade URL. Names its own vault
  // in the body and validates it there, so it is vault-agnostic at the router level.
  router.post('/api/agent/prompt', handleAgentPromptToken);
  // Image drop → write under the active vault's temp dir (desktop-gated, vault-scoped:
  // NOT vault-agnostic, so it resolves contextRoot from the X-Dreamcontext-Vault header).
  router.post('/api/agent/drop', handleAgentDrop);
  // A picture picked with the composer's "Attach files…": copied into the same drop dir.
  router.post('/api/agent/drop-path', handleAgentDropPath);
  // The composer's picker in a separate process (osascript): the browser dashboard's only real
  // picker, and the desktop's fallback when AppKit refuses its own panel. Owner window only.
  router.post('/api/agent/pick-paths', (req, res, params, root) => handleAgentPickPaths(req, res, params, root));
  // The app's own routable banners + the machine's banner history (the Notifications
  // window). Desktop-gated like /drop; VAULT-AGNOSTIC — the history belongs to the
  // machine and a link names its own vault.
  router.get('/api/notifications', handleNotificationsGet);
  router.post('/api/notify', handleNotifyPost);
  // A credential typed into the Chat surface's secret card → written straight into the
  // project's `.env` by the SERVER, so it never travels through the agent or the
  // transcript. Vault-SCOPED (the .env belongs to the project named in the header), and
  // NOT desktop-gated — see the route's header for why.
  router.post('/api/agent/secret', handleAgentSecret);
  // A chat's run/secret card records (plan I1): what the Mac card and the phone page match against.
  router.get('/api/agent/cards', handleAgentCards);
  // The owner's card actions wherever he is (sahip-karti-yerinde K4): the ws ticket, a checklist's
  // submit, Not needed, and what the slot draws. Owner page only (Gate G1); vault-agnostic (the
  // RECORD names its project).
  for (const r of CARD_ACTION_ROUTES) router[r.method](r.path, r.handler);
  // Assistant mode's two audio legs. Desktop-gated, and the ONLY routes in this server
  // that spend money — hence the server-side concurrency and rate caps in
  // `lib/voice/limits.ts` rather than a client-side limit that a direct POST walks past.
  //
  // CLASSIFICATION AGAINST `VAULT_AGNOSTIC_PREFIXES` (below), stated because the list is a
  // prefix match and a route nobody classified gets whichever answer its path happens to
  // collide with. `/stt` is vault-SCOPED — local whisper is primed with the vocabulary out
  // of the vault's brain, so the request has to say which vault it means. `/tts`, `/status`
  // and `/config` are vault-AGNOSTIC: speech reads no project state, and the key and the
  // preferences belong to the MACHINE, not to any one project.
  router.post('/api/agent/voice/stt', handleVoiceStt);
  // The phone's live take (owner 2026-12-05: a voice message is never lost, whatever its
  // length): appended while it is recorded, kept as a file, transcribed in parts. Vault-scoped.
  router.post('/api/agent/voice/take', handleTakeOpen);
  router.post('/api/agent/voice/chip-take', handleChipTakeKeep);
  router.put('/api/agent/voice/take/:ref/chunk', handleTakeChunk);
  router.get('/api/agent/voice/take/:ref', handleTakeStatus);
  router.post('/api/agent/voice/take/:ref/finish', handleTakeFinish);
  router.get('/api/agent/voice/take/:ref/audio', handleTakeAudio);
  router.delete('/api/agent/voice/take/:ref', handleTakeDelete);
  // The desktop app's own unfinished takes (offered in their chat after a quit): never the phone's.
  router.get('/api/agent/voice/takes', handleTakesList);
  router.post('/api/agent/voice/takes/settle', handleTakesSettle);
  router.post('/api/agent/voice/take/:ref/claim', handleTakeClaim);
  router.post('/api/agent/voice/take/:ref/delivered', handleTakeDelivered);
  router.post('/api/agent/voice/tts', handleVoiceTts);
  // A `dream-voice` block as a voice message (Mac and phone): made once, stored, played by ranges.
  router.post('/api/agent/voice/summary', handleVoiceSummary);
  router.get('/api/agent/voice/summary/:id/audio', handleVoiceSummaryAudio);
  router.post('/api/agent/voice/warm', handleVoiceWarm);
  // A chat's agent retranscribes a take it received (`dreamcontext voice retry`). Vault-
  // agnostic: the vault is the one the caller's window token names, never a `?vault=`.
  router.post('/api/agent/voice/retranscribe', handleVoiceRetranscribe);
  // What the notch did with a reply (opened, peeked, folded): one line in voice.jsonl.
  // Vault-agnostic: it writes the machine's own log, no project's brain.
  router.post('/api/agent/voice/log', handleVoiceLog);
  // Who owns the speaker, and what was paused or ducked to give it to them. Vault-agnostic:
  // it reads the machine's audio state and no project's brain.
  router.post('/api/agent/voice/focus', handleVoiceFocus);
  router.get('/api/agent/voice/status', handleVoiceStatus);
  // Local dictation's engine + model: installed from Settings / the Assistant setup.
  router.get('/api/agent/voice/dictation', handleDictationStatus);
  router.post('/api/agent/voice/dictation', handleDictationInstall);
  router.put('/api/agent/voice/config', handleVoiceConfigPut);
  // An export the PAGE produced (a `dream-html` PNG/HTML) written into ~/Downloads, so the
  // surface can name the file it just made and offer to reveal it. Vault-agnostic: it
  // writes to the user's home, not into any project's brain. Desktop-gated.
  router.post('/api/agent/download', handleAgentDownload);
  // Per-vault session roster (titles + layout) so renamed tabs survive a reload
  // (desktop-gated, vault-scoped — same posture as /drop above).
  router.get('/api/agent/sessions', handleAgentSessionsGet);
  router.put('/api/agent/sessions', handleAgentSessionsPut);
  router.put('/api/agent/sessions/window-order', handleAgentWindowOrderPut);
  router.get('/api/agent/context-handoff-default', handleContextHandoffDefaultGet);

  // Vaults + federation connections (issue #25 P2)
  router.get('/api/vaults', handleVaultsGet);
  router.get('/api/connections', handleConnectionsList);
  router.post('/api/connections', handleConnectionsCreate);
  router.delete('/api/connections/:vault', handleConnectionsDelete);

  // Peer mail — the write half of federation (see routes/peer.ts on why a mail
  // write is allowed in a route where a digest write is not). The LIVE path is
  // not here: it runs over /api/agent/chat?vault=<peer>.
  router.get('/api/peer/peers', handlePeerList);
  // `<img src>`-fetched (browser sends no headers), so the self vault rides the
  // standard GET `?vault=` param and the peer's name in `?peer=`.
  router.get('/api/peer/logo', handlePeerLogo);
  router.get('/api/peer/mail', handlePeerMailList);
  router.post('/api/peer/send', handlePeerSend);
  router.post('/api/peer/mail/:id/status', handlePeerMailStatus);

  // Federation inbox (read-only) + sync PREVIEW (dry-run by construction, P3.8).
  router.get('/api/federation/inbox', handleFederationInboxGet);
  router.post('/api/federation/sync', handleFederationSyncPost);

  // Brain (graph) UI settings — persisted per-project so they survive the
  // desktop app's per-launch loopback port change (which wipes localStorage).
  router.get('/api/brain-settings', handleBrainSettingsGet);
  router.put('/api/brain-settings', handleBrainSettingsPut);

  // Roadmap toolbar preferences (filters/sort/view-type/properties/search) —
  // per-machine, persisted so they survive the same loopback-port localStorage wipe.
  router.get('/api/roadmap-prefs', handleRoadmapPrefsGet);
  router.put('/api/roadmap-prefs', handleRoadmapPrefsPut);

  // Lab (Insights) board preferences (per-group card order + collapsed groups) —
  // per-machine, persisted for the same reason.
  router.get('/api/lab-prefs', handleLabPrefsGet);
  router.put('/api/lab-prefs', handleLabPrefsPut);

  // Whiteboard page memory (open tabs + groups, last board, viewports, agent panel) —
  // per-machine, persisted for the same reason.
  router.get('/api/whiteboard-prefs', handleWhiteboardPrefsGet);
  router.put('/api/whiteboard-prefs', handleWhiteboardPrefsPut);
  router.get('/api/team-draft', handleTeamDraftGet);
  router.put('/api/team-draft', handleTeamDraftPut);
  // This Mac's board chats (whiteboard quick edit cards, C5).
  router.get('/api/board-chats', handleBoardChatsGet);
  router.put('/api/board-chats/:id', handleBoardChatPut);
  router.delete('/api/board-chats/:id', handleBoardChatDelete);

  // Roadmap computed model (progress, forecast, member tasks, warnings).
  router.get('/api/roadmap', handleRoadmapModel);
  // The priority board (Lanes / Map): ONE payload, plus the scoring marker.
  router.get('/api/roadmap/priority', handleRoadmapPriority);
  router.post('/api/roadmap/scoring/start', handleRoadmapScoringStart);
  router.post('/api/roadmap/scoring/stop', handleRoadmapScoringStop);

  // Objectives — the PO-authored OKR roadmap write path (list + create + edit).
  router.get('/api/objectives', handleObjectivesList);
  router.post('/api/objectives', handleObjectivesCreate);
  router.patch('/api/objectives/:slug', handleObjectivesUpdate);
  router.delete('/api/objectives/:slug', handleObjectivesDelete);
  router.post('/api/objectives/:slug/dependencies', handleObjectivesAddDependency);
  router.delete('/api/objectives/:slug/dependencies/:to', handleObjectivesRemoveDependency);
  router.post('/api/objectives/:slug/suggestion/accept', handleObjectiveSuggestionAccept);
  router.post('/api/objectives/:slug/suggestion/dismiss', handleObjectiveSuggestionDismiss);

  // Lab (analytics insights) — same sync engine the CLI uses. Router.match
  // filters by HTTP METHOD first, so POST /api/lab/sync can never be captured by
  // GET /api/lab/:slug — but GET /api/lab/credentials MUST be registered before
  // GET /api/lab/:slug (first match wins within a method). No route ever
  // returns a credential value — /api/lab/credentials carries key names only.
  router.get('/api/lab', handleLabList);
  router.post('/api/lab/sync', handleLabSync);
  // Bulk sync runs as a SERVER-owned job — a full board takes minutes and the
  // 30s socket timeout below would kill it mid-flight if the request waited.
  router.post('/api/lab/sync-jobs', handleLabSyncJobStart);
  router.get('/api/lab/sync-jobs/current', handleLabSyncJobCurrent);
  router.get('/api/lab/credentials', handleLabCredentialsGet);
  router.post('/api/lab/credentials', handleLabCredentialsSet);
  // Boards, the bulk cache read and the block library (Insights v2). Their
  // first segments are reserved insight slugs; they MUST precede /api/lab/:slug.
  router.get('/api/lab/boards', handleLabBoardsList);
  router.post('/api/lab/boards', handleLabBoardCreate);
  router.get('/api/lab/boards/:slug', handleLabBoardShow);
  router.put('/api/lab/boards/:slug', handleLabBoardPut);
  router.delete('/api/lab/boards/:slug', handleLabBoardDelete);
  router.get('/api/lab/caches', handleLabCaches);
  router.get('/api/lab/explorer/:slug', handleLabExplorer);
  router.get('/api/lab/blocks', handleLabBlocksList);
  router.get('/api/lab/blocks/:slug', handleLabBlockShow);
  router.put('/api/lab/blocks/:slug', handleLabBlockPut);
  router.get('/api/lab/:slug', handleLabShow);
  router.patch('/api/lab/:slug/tweaks', handleLabTweaks);
  router.patch('/api/lab/:slug/binding', handleLabBinding);

  // Automations (scheduled headless claude jobs) — same store/registry/runner
  // engine the CLI uses. `/runs` MUST precede `/:slug` (first match wins within
  // a method) so it is never captured as a slug named "runs". `run`/`approve`
  // are POSTs against an already-local manifest — no prompt travels over HTTP;
  // approval, the sleep-lock deferral, and the orphan guard are all enforced
  // inside `runAutomation`, not in these handlers.
  // Agents — their own entity: identity, approval, usage. Every summary is
  // computed from `listAgentTargets`. Each `/:slug/<verb>` has a unique literal
  // suffix, so only the bare collection/`:slug` pair needs ordering, and those
  // differ by method or segment count.
  router.get('/api/agents', handleAgentsList);
  router.post('/api/agents', handleAgentsCreate);
  // Agent sync (B1): literal segments BEFORE `/:slug`, which would otherwise capture them.
  // A member's past work (uye-gecmis-is C3): its hook asks this server's warm index (loopback only).
  router.post('/api/agents/work/select', handleAgentWorkSelect);
  router.get('/api/agents/sync', handleAgentSyncState);
  router.post('/api/agents/sync/confirm', handleAgentSyncConfirm);
  router.get('/api/agents/inbox', handleAgentsInbox);
  router.post('/api/agents/inbox/:id', handleAgentsInboxAction);
  router.get('/api/agents/:slug', handleAgentsShow);
  router.post('/api/agents/:slug/bring-here', handleAgentsBringHere);
  router.post('/api/agents/:slug/update', handleAgentsUpdate);
  // A member's Permissions (uye-bildirim K3): its saved rules, removed by the owner only.
  router.get('/api/agents/:slug/permissions', handleAgentPermissions);
  router.post('/api/agents/:slug/permissions/remove', handleAgentPermissionRemove);
  router.post('/api/agents/:slug/delete', handleAgentsDelete);
  router.post('/api/agents/:slug/approve', handleAgentsApprove);
  router.post('/api/agents/:slug/board-scope', handleAgentsBoardScope);
  // The Ekip list's on/off switch (plan-r10 1d): owner page only, never re-approves.
  router.post('/api/agents/:slug/enabled', handleAgentsSetEnabled);
  router.post('/api/agents/:slug/place', handleAgentsPlace);
  router.post('/api/agents/:slug/summary', handleAgentsSummary);
  router.get('/api/agents/:slug/photo', handleAgentsPhotoGet);
  router.get('/api/agents/:slug/stage', handleAgentsStage);
  router.get('/api/agents/:slug/history', handleAgentsHistory);
  // What one member made (plan uye-medya-gecmisi C2).
  router.get('/api/agents/:slug/media', handleAgentsMedia);
  // The member scorecard (plan uye-karnesi C5).
  router.get('/api/agents/:slug/scorecard', handleScorecardGet);
  router.post('/api/agents/:slug/scorecard/rate', handleScorecardRate);
  router.post('/api/agents/:slug/scorecard/move', handleScorecardMove);
  router.post('/api/agents/:slug/scorecard/criteria', handleScorecardCriteria);
  router.post('/api/agents/:slug/scorecard/verdict', handleScorecardVerdict);
  router.post('/api/agents/:slug/scorecard/lessons/:id/undo', handleScorecardLessonUndo);
  router.post('/api/agents/:slug/scorecard/lessons/:id/use', handleScorecardLessonUse);
  router.post('/api/agents/:slug/scorecard/goal', handleScorecardGoal);
  router.post('/api/agents/:slug/scorecard/watch', handleScorecardWatch);
  router.post('/api/agents/:slug/scorecard/check', handleScorecardCheck);
  router.post('/api/agents/:slug/scorecard/draft', handleScorecardDraft);
  router.post('/api/agents/:slug/scorecard/fresh', handleScorecardFresh);
  router.get('/api/agents/:slug/amendments', handleAgentsAmendments);
  router.post('/api/agents/:slug/amendments/:id/revert', handleAgentsAmendmentRevert);
  router.post('/api/agents/:slug/photo', handleAgentsPhotoUpload);
  router.post('/api/agents/:slug/photo/remove', handleAgentsPhotoRemove);
  router.get('/api/automations', handleAutomationsList);
  // Create is a POST on the COLLECTION, so it shares no shape with any `/:slug`
  // route and needs no ordering care. Unlike `run`/`approve` a prompt DOES
  // travel in this body — and then gets approved on this machine by the same
  // primitive the CLI's `create` calls. See the handler's own comment: the
  // tripwire exists to catch a manifest changing under the owner, not to stop
  // the owner writing one at their own keyboard.
  router.post('/api/automations', handleAutomationsCreate);
  router.get('/api/automations/runs', handleAutomationsRunStatus);
  // `dispatcher` is the machine-local scheduler switch — the dashboard half of
  // `automations install`. Same ordering constraint as `runs`: it MUST precede
  // `/:slug` or it is captured as a slug named "dispatcher". Installing writes
  // a launchd plist, so it is a POST and nothing but `force` travels in its
  // body; it grants no execution rights on its own (every automation still
  // needs its own machine-local approval before the dispatcher will run it).
  router.get('/api/automations/dispatcher', handleAutomationsDispatcherStatus);
  router.post('/api/automations/dispatcher/install', handleAutomationsDispatcherInstall);
  router.post('/api/automations/dispatcher/uninstall', handleAutomationsDispatcherUninstall);
  // `questions` and `queue` join `runs` and `dispatcher` above the `/:slug`
  // param route for the same reason, and the answer route is keyed by
  // QUESTION id rather than slug: the board's question is "what am I holding
  // up", which spans automations — this replaces the retired `/review` +
  // `/review/:id` pair (the review-card store they read is being repointed
  // to the question store everywhere; `review.ts` itself does not go away
  // until every importer has moved).
  router.get('/api/automations/questions', handleAutomationsQuestionsList);
  router.post('/api/automations/questions/:id', handleAutomationsQuestionAnswer);
  router.get('/api/automations/queue', handleAutomationsQueue);
  // `attention` joins the literal sub-paths above `/:slug` for the same
  // ordering reason. Read + ack are split so a read never consumes: the app
  // acks only once the tabs are actually open, so closing it mid-open replays
  // the same window rather than swallowing it.
  router.get('/api/automations/attention', handleAutomationsAttention);
  router.post('/api/automations/attention/ack', handleAutomationsAttentionAck);
  // The #agents feed. Literal `threads`, so it goes above `/:slug` with the
  // rest — and its read/ack is split for the same reason attention's is: a
  // poll that consumed unread would clear a badge for a window nobody was
  // looking at.
  router.get('/api/automations/threads/unread', handleAutomationsThreadsUnread);
  router.get('/api/automations/threads', handleAutomationsThreads);
  router.post('/api/automations/threads/read', handleAutomationsThreadRead);
  router.post('/api/automations/threads/say', handleAutomationsSay);
  // Literal `reply-job`, so it goes above `/:slug` with the rest — registered after a
  // param route it would be read as a slug named "reply-job" and 404 every poll.
  router.get('/api/automations/reply-job/:id', handleAutomationsReplyJob);
  // Before `/:slug` — a literal sub-path registered after a param route is
  // swallowed by it, the same ordering constraint `runs` above documents.
  router.get('/api/automations/:slug/thread', handleAutomationsThreadGet);
  router.post('/api/automations/:slug/thread/reply', handleAutomationsThreadReply);
  router.get('/api/automations/:slug/session', handleAutomationsSession);
  router.get('/api/automations/:slug', handleAutomationsShow);
  router.post('/api/automations/:slug/run', handleAutomationsRunNow);
  router.post('/api/automations/:slug/approve', handleAutomationsApprove);
  router.post('/api/automations/:slug/reject', handleAutomationsReject);
  router.get('/api/automations/:slug/card', handleAutomationsCard);
  // The learned-rule card (learning loop C9): no list route and no page, only the card's own.
  router.get('/api/learned/:id', handleLearnedGet);
  router.post('/api/learned/:id/undo', handleLearnedUndo);
  router.post('/api/learned/:id/keep', handleLearnedKeep);
  router.post('/api/learned/:id/drop', handleLearnedDrop);
  router.post('/api/learned/:id/edit', handleLearnedEdit);
  router.post('/api/learned/:id/revert/:eid', handleLearnedRevert);
  router.get('/api/agents/:slug/rules', handleMemberRules);
  router.post('/api/automations/:slug/enable', handleAutomationsEnable);
  router.post('/api/automations/:slug/disable', handleAutomationsDisable);
  // Distinct segment-count SHAPES from the bare `/:slug` routes above (see the
  // theses comment below) — registration order relative to `/:slug` is not
  // load-bearing for these, only relative to one another (never ambiguous:
  // each has a unique literal suffix).
  // Agent identity: edit, delete, and the photo. Same distinct-shape note as
  // `flow` below — each carries a unique literal suffix, so only
  // their order relative to one another would ever matter, and it doesn't.
  // `delete` is a POST on purpose: `index.ts`'s cross-site write guard is
  // written against state-changing POSTs, and reaching for a prettier verb
  // that slips past a central security check is a bad trade.
  router.post('/api/automations/:slug/update', handleAutomationsUpdate);
  router.post('/api/automations/:slug/delete', handleAutomationsDelete);
  router.get('/api/automations/:slug/photo', handleAutomationsPhotoGet);
  router.post('/api/automations/:slug/photo', handleAutomationsPhotoUpload);
  router.get('/api/automations/:slug/flow', handleAutomationsFlow);

  // Theses (proactive learning layer, opt-in via learning.enabled). Read
  // routes (list/show) work regardless of the flag — they surface `enabled`
  // so the dashboard renders the off-state. Sub-resource paths under
  // `/:slug/...` are distinct segment-count SHAPES from the bare `/:slug`
  // routes (Router matches full-pattern regex, not prefix), so registration
  // order between the two groups is not load-bearing — still listed
  // most-specific-first for readability, mirroring the lab/objectives discipline.
  router.get('/api/theses/summary', handleThesesSummary);
  router.get('/api/theses', handleThesesList);
  router.post('/api/theses', handleThesesCreate);
  router.post('/api/theses/:slug/predictions', handleThesesAddPrediction);
  router.post('/api/theses/:slug/evidence', handleThesesAddEvidence);
  router.post('/api/theses/:slug/status', handleThesesSetStatus);
  router.post('/api/theses/:slug/links', handleThesesLink);
  router.delete('/api/theses/:slug/links/:kind/:target', handleThesesUnlink);
  router.post('/api/theses/:slug/changelog', handleThesesChangelog);
  router.post('/api/theses/:slug/promote', handleThesesPromote);
  router.get('/api/theses/:slug', handleThesesShow);
  router.patch('/api/theses/:slug', handleThesesUpdate);
  router.delete('/api/theses/:slug', handleThesesDelete);
  router.post('/api/learning/enable', handleLearningEnable);
  router.post('/api/learning/disable', handleLearningDisable);

  // Tasks-board preferences (saved views) — split persistence:
  //   shared → overrides/board.json (version-controlled, "save for all")
  //   local  → state/board.local.json (git-ignored, "save for yourself")
  router.get('/api/board', handleBoardGet);

  // The Chat `dream-html` kit's optional per-vault brand override. Read-only by design —
  // see the route module for why there is deliberately no write path.
  router.get('/api/chat/html-kit', handleChatHtmlKitGet);
  router.put('/api/board/shared', handleBoardSharedPut);
  router.put('/api/board/local', handleBoardLocalPut);

  // Whiteboards — editable Excalidraw boards under whiteboards/<slug>/. `default`, `pages`, `trash` and `:slug/rev` before
  // `:slug` (first match wins); every write goes through the store's lock + merge.
  // The Design tab (C5): one summary of the project's design system, flows and archive.
  router.get('/api/design/state', handleDesignState);
  router.get('/api/design/rev', handleDesignRev);
  router.get('/api/design/page/:slug/:card', handleDesignPage);
  router.get('/api/design/cover/:slug/:card', handleDesignCover);
  router.get('/api/design/specimen/:master', handleDesignSpecimen);
  router.get('/api/design/themes', handleDesignThemes);
  router.get('/api/design/changes/:flow', handleDesignChanges);
  router.post('/api/design/seen', handleDesignSeen);
  router.post('/api/design/system', handleDesignSystemInit);
  router.post('/api/design/flows', handleDesignFlowCreate);
  // Studio (plan studio-video C7, C9): the Library, one asset, its files, render, layers, briefs (no generation of its own: Claude makes it in chat).
  router.get('/api/studio/library', handleStudioLibrary);
  router.get('/api/studio/assets/:slug', handleStudioAsset);
  router.get('/api/studio/assets/:slug/v/:n', handleStudioVersionFile);
  router.get('/api/studio/assets/:slug/path', handleStudioVersionPath);
  router.get('/api/studio/assets/:slug/thumb/:n', handleStudioThumb);
  router.get('/api/studio/assets/:slug/file', handleStudioFile);
  router.post('/api/studio/assets/:slug/render', handleStudioRender);
  router.post('/api/studio/assets/:slug/layers/:id', handleStudioLayer);
  router.post('/api/studio/brief', handleStudioBrief);
  router.post('/api/studio/assets/:slug/folders', handleStudioFolders);
  router.post('/api/studio/assets/:slug/current', handleStudioCurrent);
  router.get('/api/whiteboards', handleWhiteboardsList);
  router.post('/api/whiteboards', handleWhiteboardsCreate);
  router.get('/api/whiteboards/default', handleWhiteboardDefault);
  router.get('/api/whiteboards/pages', handleWhiteboardPages);
  router.get('/api/whiteboards/trash', handleWhiteboardTrashList);
  router.get('/api/whiteboards/quick-edit/status', handleQuickEditStatus);
  router.post('/api/whiteboards/trash/:id/restore', handleWhiteboardRestore);
  router.post('/api/whiteboards/groups/rename', handleWhiteboardGroupRename);
  router.get('/api/whiteboards/groups/order', handleWhiteboardGroupOrderGet);
  router.put('/api/whiteboards/groups/order', handleWhiteboardGroupOrderPut);
  router.post('/api/whiteboards/groups/empty', handleWhiteboardEmptyFolders);
  router.get('/api/whiteboards/:slug/rev', handleWhiteboardRev);
  router.get('/api/whiteboards/:slug/design', handleWhiteboardDesign);
  router.get('/api/whiteboards/:slug/design-users', handleWhiteboardDesignUsers);
  router.get('/api/whiteboards/:slug/comments', handleWhiteboardCommentsList);
  router.post('/api/whiteboards/:slug/comments', handleWhiteboardCommentAdd);
  router.post('/api/whiteboards/:slug/comments/:id', handleWhiteboardCommentAction);
  router.post('/api/whiteboards/:slug/quick-edit', handleQuickEditStart);
  router.get('/api/whiteboards/:slug/quick-edit/last', handleQuickEditLast);
  router.get('/api/whiteboards/:slug/quick-edit/:job', handleQuickEditJob);
  router.post('/api/whiteboards/:slug/quick-edit/:job/stop', handleQuickEditStop);
  router.post('/api/whiteboards/:slug/quick-edit/:edit/undo', handleQuickEditUndo);
  router.get('/api/whiteboards/:slug/guest-changes', handleWhiteboardGuestChanges);
  router.post('/api/whiteboards/:slug/guest-undo', handleWhiteboardGuestUndo);
  router.post('/api/whiteboards/:slug/files/:id', handleWhiteboardFilePost);
  router.get('/api/whiteboards/:slug/files/:id', handleWhiteboardFileGet);
  router.get('/api/whiteboards/:slug', handleWhiteboardGet);
  router.put('/api/whiteboards/:slug', handleWhiteboardPut);
  router.patch('/api/whiteboards/:slug', handleWhiteboardRename);
  router.delete('/api/whiteboards/:slug', handleWhiteboardDelete);

  // Version check
  router.get('/api/version-check', handleVersionCheckGet);

  // Taxonomy
  router.get('/api/taxonomy', handleTaxonomyGet);

  // Changelog / Releases
  router.get('/api/changelog', handleChangelogGet);
  router.get('/api/releases/names', handleReleaseNamesGet);
  router.get('/api/releases', handleReleasesGet);
  router.get('/api/releases/unreleased', handleUnreleasedGet);
  // Active planning version ("current sprint"). Static `/active` segments must be
  // registered before the `:version` matcher so they are not captured by it.
  router.get('/api/releases/active', handleActiveVersionGet);
  router.put('/api/releases/active', handleActiveVersionSet);
  router.get('/api/releases/:version', handleReleaseGet);
  router.post('/api/releases', handleReleasesCreate);
  router.patch('/api/releases/:version', handleReleasesUpdate);
  router.delete('/api/releases/:version', handleReleasesDelete);

  return router;
}

/**
 * API path prefixes that do NOT need a vault — they work in launcher mode.
 *
 * `/api/window` is here because its token, not a vault, names the target: it routes down ONE
 * chat's socket (lib/window-control.ts). The CLI sends no vault header and the desktop server
 * pins none, so gating it on a vault refused every `dreamcontext window …` with `no_vault`.
 * `/api/super/v` (the Super Agent's verbs) is here for the same reason; the owner's
 * `/api/super/*` routes are not — the window names its vault.
 */
const VAULT_AGNOSTIC_PREFIXES = ['/api/health', '/api/changes', '/api/window', '/api/panel/v', '/api/shares', '/api/super/v', '/api/handsfree', '/api/admin/shutdown', '/api/vaults', '/api/launcher', '/api/sleepy', '/api/agent/capabilities', '/api/agent/install', '/api/agent/card-ticket', '/api/agent/cards', '/api/onboarding', '/api/agent/prompt', '/api/agent/download', '/api/agent/pick-paths', '/api/agent/model-config', '/api/agent/model-catalog', '/api/agent/tools', '/api/agent-runtime/tools', '/api/agent/usage-limits', '/api/agent/stats', '/api/agent/accounts', '/api/agent/session-model', '/api/agent/session-stats', '/api/agent/voice/tts', '/api/agent/voice/status', '/api/agent/voice/config', '/api/agent/voice/warm', '/api/agent/voice/retranscribe', '/api/agent/voice/log', '/api/agent/voice/dictation', '/api/agent/voice/focus', '/api/brain/auth', '/api/brain/team', '/api/assistant', '/api/notifications', '/api/notify', '/api/app/machine', '/api/apps/launch-window', '/api/apps/running', '/api/apps/embed-check', '/api/apps/requests/card', '/api/telegram-pairing', '/api/telegram-forward', '/api/telegram-creation', '/api/telegram-readopt', '/api/telegram-group', '/api/agent/voice/summary', '/api/telegram-manager', '/api/mac-owner', '/api/global-team', '/api/threads', '/api/widgets'];

/**
 * D4: adding, signing in or removing an account re-asks that tool's model lists right after the
 * handler answered (forced, in the background), so the pickers follow the new account at once.
 */
function withModelRefresh(tool: CatalogTool, handler: RouteHandler): RouteHandler {
  return async (req, res, params, contextRoot) => {
    try { await handler(req, res, params, contextRoot); } finally {
      // Only an account change the handler accepted re-asks the lists: a refused request
      // (its guard answered 4xx) changes no account and may not force probes past RETRY_MS.
      if (res.statusCode < 400) refreshAll([tool]).catch(() => { /* the earlier lists stand */ });
    }
  };
}

export function isVaultAgnostic(pathname: string): boolean {
  return VAULT_AGNOSTIC_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(p + '/'),
  );
}

export type ApiVaultGate =
  | { ok: true; root: string | null }
  | { ok: false; status: number; error: string; message: string };

/**
 * Which context root an API request runs against, or why it is refused. The header (or a GET's
 * `?vault=`) wins; otherwise the server's pinned root; a vault-bound route with neither is
 * refused, and the refusal says what was missing and how to supply it.
 */
export function apiVaultGate(req: IncomingMessage, pathname: string, pinnedRoot: string | null): ApiVaultGate {
  if (isPhoneSocket(req)) return phoneVaultGate(req, pathname);
  const hv = resolveRequestVault(req);
  if (hv === 'INVALID') return { ok: false, status: 400, error: 'invalid_vault', message: 'Unknown or invalid vault.' };
  if (hv === 'FORBIDDEN') return { ok: false, status: 403, error: 'assistant_local_only', message: 'This is only reachable from this machine\'s desktop app.' };
  // G3 (plan ekip-penceresi-v2 C5): on the Global team's home a GET is served against the home's
  // own brain (it writes only under the home's root), any other method only from its write list.
  if (hv && isGlobalTeamVault(requestedVaultName(req)) && !isVaultAgnostic(pathname)) {
    const refused = globalTeamRequestRefusal(req.method, pathname);
    if (refused) return { ok: false, ...refused };
  }
  const root = hv ?? pinnedRoot;
  if (!isVaultAgnostic(pathname) && root == null) {
    return {
      ok: false, status: 400, error: 'no_vault',
      message: `No vault selected: ${pathname} works on a project, the request named none (x-dreamcontext-vault header) and this server has none pinned. Open the project in the app, or pass its registered name (\`dreamcontext vaults list\`) in that header.`,
    };
  }
  return { ok: true, root };
}

/**
 * Which vault a request is ASKING for, by name — before the registry is consulted.
 *
 * The header is the normal channel, but a whole class of request can't send one: a
 * subresource the BROWSER fetches. `<img src>`, `<video src>` and `<audio src>` carry no
 * custom headers, so in launcher mode (nothing pinned server-side) every inline image and
 * every clip in Chat answered 400 `no_vault` — the media was never missing, the request
 * just had no way to say where to look. A `?vault=<name>` query param on GET closes that
 * gap, the same way the chat/terminal WebSocket upgrade already carries its vault (the
 * browser's WS API can't set headers either).
 *
 * GET only, and deliberately so: a query param rides along on any cross-site navigation or
 * form post, so letting one pick the vault for a MUTATING request would hand out the vault
 * selector for free. Reads stay safe because the value is never used as a path — see
 * {@link resolveRequestVault}, which accepts an exact registered NAME and nothing else.
 */
export function requestedVaultName(req: Pick<IncomingMessage, 'headers' | 'method' | 'url'>): string | null {
  const h = req.headers['x-dreamcontext-vault'];
  if (typeof h === 'string' && h) return h;
  if ((req.method || 'GET').toUpperCase() !== 'GET') return null;
  try {
    return new URL(req.url || '/', 'http://localhost').searchParams.get('vault') || null;
  } catch { return null; }
}

/**
 * AC16 — the projects chosen at start. On a phone socket an API request runs against a CHOSEN
 * project, never the server's pinned root. Every vault the request names (the header, and
 * `?vault=` on ANY method) must be chosen, else 403; when both are named they must agree. A
 * request naming none runs against the one chosen project, or, when several are chosen, is
 * 400 `phone_vault_required` on a vault-scoped route (the phone SPA always names its project);
 * a vault-agnostic route then runs without a root. Nothing chosen (Mac mode off) = 403.
 */
export function phoneVaultGate(req: Pick<IncomingMessage, 'headers' | 'method' | 'url'>, pathname = ''): ApiVaultGate {
  const exposed = macExposedVaults();
  const registered = new Map(listVaults().map((x) => [x.name, x.path]));
  const chosen = exposed.filter((n) => registered.has(n));
  if (!chosen.length) return { ok: false, status: 403, error: 'phone_unavailable', message: 'Hands-free is not serving a project.' };
  const header = req.headers['x-dreamcontext-vault'];
  let query: string | null = null;
  try { query = new URL(req.url || '/', 'http://localhost').searchParams.get('vault'); } catch { /* unparseable: no vault named */ }
  const named = [...new Set([typeof header === 'string' ? header : null, query].filter((n): n is string => !!n))];
  if (named.some((n) => !chosen.includes(n))) {
    return { ok: false, status: 403, error: 'phone_unavailable', message: 'Hands-free does not serve that project.' };
  }
  if (named.length > 1) return { ok: false, status: 400, error: 'invalid_vault', message: 'The request names two different projects.' };
  const name = named[0] ?? (chosen.length === 1 ? chosen[0] : null);
  if (!name) {
    if (isVaultAgnostic(pathname)) return { ok: true, root: null };
    return { ok: false, status: 400, error: 'phone_vault_required', message: 'Several projects are open on the phone: name one (x-dreamcontext-vault).' };
  }
  return { ok: true, root: join(registered.get(name)!, '_dream_context') };
}

/**
 * STRICT per-request vault resolver. Reads the vault NAME ({@link requestedVaultName})
 * and resolves it to a context root WITHOUT any filesystem-path fallback.
 *
 * Deliberately does NOT call `resolveVaultContextRoot`, which `resolve()`s an
 * unknown arg as a path — a traversal vector when the value comes off a header.
 * Here only an EXACT registered vault NAME is accepted; anything path-shaped or
 * unknown returns 'INVALID' so the caller can answer 400.
 *
 * - no/empty name    → null  (fall back to the server's pinned contextRoot)
 * - path-shaped name → 'INVALID'
 * - unknown name     → 'INVALID'
 * - registered name  → join(vault.path, '_dream_context')
 */
export function resolveRequestVault(req: IncomingMessage): string | null | 'INVALID' | 'FORBIDDEN' {
  const h = requestedVaultName(req);
  if (!h) return null;
  // The dreamcontext Assistant's HIDDEN vault: the reused ChatPane on `__assistant__` needs the
  // generic REST surface (history, attachments, file preview, voice), but ONLY from this
  // machine's desktop app. A network-token holder on a `--host` bind is refused outright.
  if (isAssistantVault(h)) {
    // Desktop + loopback only (a phone socket is never loopback).
    if (!isLoopback(req) || !isDesktop()) return 'FORBIDDEN';
    return assistantExists() ? assistantContextRoot() : 'INVALID';
  }
  // The Global team's home (plan ekip-penceresi-v2 C5): the same reserved-vault rule, and it is
  // present only while READY (G4): a half-made or out-of-date home is INVALID until reopened.
  if (isGlobalTeamVault(h)) {
    if (isPhoneSocket(req) || !isLoopback(req) || !isDesktop()) return 'FORBIDDEN';
    return globalHomeIsReady() ? globalTeamContextRoot() : 'INVALID';
  }
  // Reject anything path-shaped or containing null bytes / dots.
  if (/[/\\:.\x00]/.test(h)) return 'INVALID';
  const v = listVaults().find((x) => x.name === h);
  if (!v) return 'INVALID';
  return join(v.path, '_dream_context');
}

/** Where the dashboard build this CLI ships lives (`dist/dashboard`). */
export function getDashboardDir(): string {
  const __dirname = fileURLToPath(new URL('.', import.meta.url));
  // In dist: dist/dashboard/ is sibling to dist/index.js
  return resolve(__dirname, 'dashboard');
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start'
    : 'xdg-open';
  exec(`${cmd} ${url}`);
}

/**
 * Hosts to print in the tokenized-URL banner for a network-exposed bind.
 * A wildcard bind enumerates the machine's external IPv4 addresses so the
 * printed URLs are actually reachable from another device; a specific bind
 * is shown as-is.
 */
function listNetworkHosts(host: string): string[] {
  if (host !== '0.0.0.0' && host !== '::') return [host];
  const hosts: string[] = [];
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) hosts.push(addr.address);
    }
  }
  return hosts.length > 0 ? hosts : [host];
}

// ─── The request handler both listeners share ───────────────────────────────

export interface RequestHandlerCtx {
  /** Runs first; true = the request may proceed, false = the gate has answered. */
  gate: (req: IncomingMessage, res: ServerResponse) => boolean;
  router: Router;
  dashboardDir: string;
  contextRoot: string | null;
}

/**
 * The HTTP handler: gate → API router (vault gate) → phone pages → static SPA.
 * The main listener and Mac mode's phone listener share everything but the gate.
 */
export function makeRequestHandler(ctx: RequestHandlerCtx): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { gate, router, dashboardDir, contextRoot } = ctx;
  return async (req, res) => {
    try {
      if (!gate(req, res)) return;

      const url = new URL(req.url || '/', `http://${req.headers.host}`);
      const method = req.method || 'GET';

      // API routes
      if (url.pathname.startsWith('/api/')) {
        const match = router.match(method, url.pathname);
        if (match) {
          // Resolve the per-request vault from the strict header resolver.
          const vaultGate = apiVaultGate(req, url.pathname, contextRoot);
          if (!vaultGate.ok) {
            sendError(res, vaultGate.status, vaultGate.error, vaultGate.message);
            return;
          }
          const effRoot = vaultGate.root;
          // Vault-agnostic routes ignore the context root; cast keeps the
          // handler signature satisfied while the null is harmless there.
          await match.handler(req, res, match.params, effRoot as string);
        } else {
          sendError(res, 404, 'not_found', `No route: ${method} ${url.pathname}`);
        }
        return;
      }

      // The phone's login, service worker and offline page (a Mac-mode phone socket); the SW
      // and the offline page are 404 elsewhere.
      if (handlePhonePages(req, res, url)) return;

      // Static files (dashboard SPA)
      serveStatic(req, res, dashboardDir);
    } catch (err) {
      // Log the real error server-side; return a generic body so internal
      // paths / exception details never leak to the browser (defense in depth).
      // The phone listener never logs a query string (it can carry a session, a resume id or a
      // one-time login token).
      // Nor does an agent terminal's URL (a card ticket rides in it, K4).
      const shown = isPhoneSocket(req) ? (req.url ?? '/').split('?')[0]
        : (req.url ?? '/').startsWith('/api/agent/terminal') ? redactTicketUrl(req.url) : (req.url ?? '/');
      console.error(`[server] unhandled error: ${req.method ?? 'GET'} ${shown}`, err);
      sendError(res, 500, 'internal_error', 'Internal server error');
    }
  };
}

/**
 * The laptop's own gate (main listener): Mac mode's backstop first — a request
 * carrying a Cloudflare edge header came through a tunnel and reaches nothing here — then the
 * network token (non-loopback binds), CORS and the cross-site write guard, as before.
 */
export function mainLaptopGate(req: IncomingMessage, res: ServerResponse, networkToken: string | null): boolean {
  if (carriesCloudflareHeaders(req)) {
    sendError(res, 403, 'forbidden', 'This address is not reachable through a tunnel.');
    return false;
  }
  if (networkToken && !checkNetworkAuth(req, res, networkToken)) return false;
  // Clickjacking / frame redirect: a foreign frame never loads anything from this origin.
  if (refuseForeignFrame(req, res)) return false;
  // Handle CORS preflight
  if (handleCors(req, res)) return false;
  // CSRF defense: reject state-changing requests from a cross-site origin.
  if (isCrossSiteWrite(req)) {
    // An owner card write with no owner proof reads the card's one line (K4).
    if (isOwnerCardWrite(req)) sendError(res, 403, 'owner_only', CARD_OWNER_ONLY_MESSAGE);
    else sendError(res, 403, 'forbidden', 'Cross-site request blocked.');
    return false;
  }
  return true;
}

/** Refuse an upgrade before ANY upgrade listener sees it: wraps `server.emit`. */
function guardUpgrades(server: Server, refusal: (req: IncomingMessage) => number | null, reject: (socket: Duplex, code: number) => void): void {
  const emit = server.emit.bind(server) as (event: string | symbol, ...args: unknown[]) => boolean;
  server.emit = ((event: string | symbol, ...args: unknown[]) => {
    if (event === 'upgrade') {
      const code = refusal(args[0] as IncomingMessage);
      if (code !== null) {
        reject(args[1] as Duplex, code);
        return true;
      }
    }
    return emit(event, ...args);
  }) as typeof server.emit;
}

/**
 * Mac mode's backstop on the MAIN listener: a tunnel accidentally pointed at this port reaches
 * nothing. Every upgrade carrying a Cloudflare edge header is refused before any upgrade
 * listener (the PTY's has no Origin check) can see it — the HTTP half is in `mainLaptopGate`.
 */
export function attachMainListenerBackstop(server: Server): void {
  guardUpgrades(server, (req) => (carriesCloudflareHeaders(req) ? 403 : null), rejectUpgradePlain);
}

function rejectUpgradePlain(socket: Duplex, code: number): void {
  socket.write(`HTTP/1.1 ${code} ${code === 401 ? 'Unauthorized' : 'Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

// ─── Mac mode's phone listener ──────────────────────────────────────────────

/** What the phone listener reuses from the running main server. */
let mainServer: { server: Server; router: Router; dashboardDir: string; contextRoot: string | null } | null = null;

/** Tests only: the pieces a phone listener needs, without a full dashboard boot. */
export function setMainServerForTests(next: { server: Server; router: Router; dashboardDir: string; contextRoot: string | null } | null): void {
  mainServer = next;
}

interface PhoneListener { server: Server; port: number; sockets: Set<Duplex> }
let phoneListener: PhoneListener | null = null;

/** The phone listener's port while it runs, else null. */
export function phoneListenerPort(): number | null {
  return phoneListener?.port ?? null;
}

/**
 * Start Mac mode's phone listener: its own http.Server on 127.0.0.1 (`port` 0 = random), in
 * THIS process so the phone can adopt the claude children the desktop already runs. Every
 * socket it accepts is marked a phone socket before a byte is read; every request passes
 * {@link macPhoneGate}; every upgrade passes {@link macUpgradeRefusal} first, and only the chat
 * upgrade listener and a run card's narrow terminal are attached (plan H8: `/api/agent/run-terminal`
 * reads only `session` + `card`, re-checks the device session and the record's exposed project,
 * and spawns only a pending record's argv or attaches to its run). Never a free PTY
 * (`attachAgentTerminal`), the Assistant or the browser mirror.
 */
export async function startPhoneListener(opts: { port?: number } = {}): Promise<{ port: number }> {
  if (phoneListener) return { port: phoneListener.port };
  if (!mainServer) throw new Error('startPhoneListener: the dashboard server is not running');
  const main = mainServer;
  const sockets = new Set<Duplex>();
  // G6: dreamcontext's own Home Screen rows on this host (widget-ekleme-2).
  setPhoneWidgetRows(phoneWidgetRows);
  const server = createServer(makeRequestHandler({
    // Every phone request is timed into ~/.dreamcontext/logs/phone-requests.log (phone-request-log.ts).
    gate: (req, res) => { timePhoneRequest(req, res); return macPhoneGate(req, res, (m, p) => main.router.match(m, p)); },
    router: main.router,
    dashboardDir: main.dashboardDir,
    contextRoot: main.contextRoot,
  }));
  server.on('connection', (socket) => {
    markPhoneSocket(socket);
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  guardUpgrades(server, (req) => macUpgradeRefusal(req), rejectMacUpgrade);
  const mainAddress = main.server.address();
  const mainPort = mainAddress && typeof mainAddress === 'object' ? mainAddress.port : 0;
  // The window-control base stays the MAIN server's port: that is where the agent's CLI calls.
  attachAgentChat(server, { networkToken: null, windowControlPort: mainPort });
  attachPhoneRunTerminal(server);
  server.setTimeout(30000);
  const port = await new Promise<number>((resolvePort, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      const a = server.address();
      resolvePort(a && typeof a === 'object' ? a.port : 0);
    });
  });
  // Its port is ours while it listens: no web card may load it (T1).
  const release = claimOwnedPort(port);
  server.once('close', release);
  phoneListener = { server, port, sockets };
  return { port };
}

/** Stop the phone listener: close it, end every connection — upgraded chat sockets included. */
export async function stopPhoneListener(): Promise<void> {
  const pl = phoneListener;
  if (!pl) return;
  phoneListener = null;
  const closed = new Promise<void>((r) => pl.server.close(() => r()));
  pl.server.closeAllConnections?.();
  for (const s of pl.sockets) { try { s.destroy(); } catch { /* gone */ } }
  pl.sockets.clear();
  await closed;
}

export function startDashboardServer(options: ServerOptions): Promise<void> {
  receiveOwnerKey();
  // Before anything can spawn a pane: drop any inherited spawn marker (a server launched from a
  // builder or automation must not zero a human pane's sleep debt) and stamp this server's pid
  // as the hooks' ancestry boundary. Unpinned panes get no per-tab env, so without this the
  // nested-claude walk runs past the server and reads a human pane as nested when the server
  // itself was started from inside a Claude Code session.
  prepareDashboardEnv(process.env, process.pid);
  // On the app's own Node (a Mac with no npm): `dreamcontext` on the Terminal's PATH with no click.
  const appCli = ensureAppCliOnShellPath();
  if (appCli?.refused || (appCli && !appCli.wrote.length && !appCli.alreadyConfigured.length)) {
    console.warn(`[setup] dreamcontext could not be put on the Terminal's PATH; add by hand: ${appCli.line || appCli.dir}`);
  }
  const { port, contextRoot, open, host = '127.0.0.1' } = options;
  // Where a chat's CLI calls the window verbs, known BEFORE anything can spawn a chat: the boot
  // below (team mail, the outbox, the schedule, the resume waker) may start a Super before the
  // listen, and a chat spawned with no base never gets its window key (field 2026-12-20: every
  // `super` verb said not_a_chat after an app restart). The app always passes its port.
  if (port > 0) setWindowControlBase(`http://127.0.0.1:${port}`);
  const router = buildRouter();
  const dashboardDir = getDashboardDir();

  // Every window hangs on this process's event loop: no sync call here ever waits for the brain.
  markServerProcess();

  // A crashed board materialize can leave `lab/.boards-staging-<pid>-*`
  // behind; remove those whose pid is dead (never waits on the board lock).
  if (contextRoot) {
    try {
      sweepBoardStaging(contextRoot);
    } catch (err) {
      console.warn(`[lab] board staging sweep failed: ${(err as Error).message}`);
    }
  }

  // Network exposure (--host beyond loopback) is opt-in; when it's on, gate
  // every non-loopback request behind a per-process token so LAN neighbors
  // (shared wifi, offices, cafés) can't reach the unauthenticated API.
  const loopbackBind = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const networkToken = loopbackBind ? null : generateNetworkToken();

  return new Promise((resolvePromise, reject) => {
    const server = createServer(makeRequestHandler({
      gate: (req, res) => mainLaptopGate(req, res, networkToken),
      router,
      dashboardDir,
      contextRoot,
    }));
    mainServer = { server, router, dashboardDir, contextRoot };
    configureMacListener({ start: () => startPhoneListener(), stop: () => stopPhoneListener() });

    attachMainListenerBackstop(server);

    // Agent terminal: bridge a WebSocket to a node-pty running real Claude Code.
    // Self-gates (desktop + loopback + node-pty present); a no-op otherwise.
    attachAgentTerminal(server);
    // Run cards are server-owned processes (plan H4): the registry spawns through node-pty with
    // the same login-shell argv, and reports what it runs (desktop only: the phone never spawns
    // a free terminal, and a run card needs the PTY machinery).
    if (isDesktop()) void wireRunRegistry().catch(() => { /* no node-pty: run cards stay Copy-only */ });
    // Agent Chat (beta): bridge a WebSocket to a headless stream-json `claude` process.
    // Self-gates (desktop + loopback, or a token-bearing tailnet peer when remote access is
    // on); a no-op otherwise. The token rides in because a WS upgrade has no ServerResponse
    // to run the usual `checkNetworkAuth` against — it checks the predicate itself.
    attachAgentChat(server, { networkToken });

    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`Port ${port} is already in use. Try --port <number>`));
      } else {
        reject(err);
      }
    });

    server.setTimeout(30000);

    const onListening = () => {
      // The dashboard's own port: no web card may load it (T1). Released when it closes.
      {
        const a = server.address();
        if (a && typeof a === 'object') {
          server.once('close', claimOwnedPort(a.port));
          // Where a chat's CLI calls the window verbs: known from the listen on, not only from a
          // window's first socket, so a Super the server starts with no window (headless-super.ts:
          // Telegram while the app's window is hidden) gets its window token like any other.
          setWindowControlBase(`http://127.0.0.1:${a.port}`);
        }
      }
      const shownHost = host === '127.0.0.1' ? 'localhost' : host;
      const url = `http://${shownHost}:${port}`;
      console.log(`\n  Dashboard: ${url}\n`);
      if (networkToken) {
        console.log(`  WARNING: bound to ${host} — the dashboard is reachable from your network.`);
        console.log('  Other devices must use a tokenized URL (sets a cookie on first visit):');
        for (const lanHost of listNetworkHosts(host)) {
          console.log(`    http://${lanHost}:${port}/?token=${networkToken}`);
        }
        console.log('');
        if (remoteAccessEnabled()) {
          console.log('  REMOTE ACCESS IS ON — a token-bearing device on your tailnet');
          console.log('  (100.64.0.0/10) can open Agent Chat and run claude on this machine.');
          console.log('');
        }
      }
      // Remote access without a network-exposed bind is a misconfiguration that LOOKS like it
      // worked: no token is minted, so the gate can never pass and the phone just gets 403s.
      // Say so here rather than letting it read as "the feature is broken".
      if (!networkToken && remoteAccessEnabled()) {
        console.log(`  NOTE: DREAMCONTEXT_REMOTE=1 is set but the bind is loopback (${host}),`);
        console.log('  so nothing is reachable remotely. Re-run with --host <your tailnet IP>.');
        console.log('');
      }
      console.log('  Press Ctrl+C to stop.\n');

      if (open) {
        openBrowser(url);
      }

      let shuttingDown = false;
      let stopClaudeUpdate: (() => void) | undefined;
      let stopSelfUpdate: (() => void) | undefined;
      let stopProjectCatchUp: (() => void) | undefined;
      let stopBrainAutoSync: (() => void) | undefined;
      // dreamcontext App windows find this server through ~/.dreamcontext/desktop-server.json
      // (desktop/app-runner). Self-gates to the app-owned desktop server on macOS.
      let unpublishDesktopServer: () => void = () => {};
      let stopAppsSweeper: () => void = () => {};
      {
        const a = server.address();
        if (a && typeof a === 'object') {
          unpublishDesktopServer = publishDesktopServer(a.port);
          // dreamcontext Apps: each app's gateway proxies /__dc/api to THIS server and router.
          configureGateways({ dashboardPort: a.port, router, theme: readLauncherTheme });
          stopAppsSweeper = startAppsSweeper();
          // Phone widgets: Apps whose widget is on stay awake while this server runs (owner, 2 Dec).
          // Only the desktop app's own server: a terminal `dreamcontext dashboard` beside it would open a
          // second tunnel and a second backend of the same App on the same data.
          const startWidgets = (): void => {
            // Insight widgets keep their insights synced at their TTL while this server runs (D7).
            startLabWidgetTicker();
            startWidgetServiceNow();
          };
          const startWidgetServiceNow = (): void => startWidgetService({
            runTool: async (rec, tool, params) => {
              const r = await runAppReadTool(rec, tool, params);
              return r.ok ? { ok: true, status: r.status, text: r.text } : { ok: false, code: r.code, message: r.message };
            },
            fetchImage: (rec, path) => runAppReadBinary(rec, path),
            hold: (rec) => appRuntimeOf(rec).acquireShare(),
            // Only looks: a check never brings back a runtime a removal just forgot.
            holder: (rec) => existingRuntime(rec.hash) ?? null,
          });
          // App hosts (app-sabit-pwa): the desktop server on macOS. The widget service starts once the
          // first App host set is decided, so a widget App already on its permanent host opens no quick tunnel (W-ADDR).
          // A second server of this Mac (an agent's `dashboard`) leaves all of it to the app, and the
          // app's timed jobs, wakes and bots too (every `isAppServer()` below).
          if (!isAppServer()) {
            if (isDesktop()) console.log('  [app] the phone, timed jobs, Telegram and Slack are left to the app: this server was not started by it');
          } else if (process.platform === 'darwin') {
            void bootAppHosts(dashboardDir)
              .catch((err) => console.warn(`[app-hosts] boot failed: ${(err as Error).message}`))
              .finally(startWidgets);
          } else startWidgets();
          // A team pull of app data this Mac left half done is finished first (K5, under the brain lock).
          recoverAppPullsAtStart();
        }
      }
      const shutdown = () => {
        if (shuttingDown) return; // SIGTERM + watchdog can both fire; reap once
        shuttingDown = true;
        // Every child this stop ends is a park, never a real exit: their cards for the owner stay
        // open across the relaunch (K2, kart-alta-yapisma-2).
        noteServerStopping();
        console.log('\n  Shutting down...');
        // Reap spawned children (chat `claude` groups, agent-terminal PTYs) FIRST and
        // synchronously. Each chat child is its own process group, so the desktop shell's
        // signal to this server's group never reaches it, and the shell SIGKILLs this server
        // 1.5 s after its SIGTERM: anything left for after an await below (the Mac-mode stop
        // can take seconds) was skipped, and the children lived on under launchd, writing
        // beside the next server's resumed copy. A SIGKILL from the parent still skips this;
        // the resume of its conversation then waits for such a leftover (orphan-chats.ts).
        killTrackedChildren();
        // The recall worker goes too (its `disconnect` and the shell's group signal back this up).
        shutdownRecallWorker();
        // The Super panel's Chrome: its own process group only (C2).
        closeAllPanelBrowsers();
        stopPanelEndpoint();
        // Live links first (before the app runtimes and gateways they hold): every share's
        // cloudflared is killed (SIGKILL after 3 s), awaited below inside the 5 s exit.
        const sharesDone = closeAllShares('shutdown').catch(() => undefined);
        void stopWidgetService().catch(() => undefined);
        stopLabWidgetTicker();
        unpublishDesktopServer();
        stopAppsSweeper();
        stopAllRuntimes();
        void closeMcpClients().catch(() => {});
        void closeAllGateways();
        stopClaudeUpdate?.();
        stopSelfUpdate?.();
        stopProjectCatchUp?.();
        stopBrainAutoSync?.();
        // Telegram: every poll loop stops and lets go of its token's lock NOW, so a relaunch
        // within the lock's stale window is never deaf.
        stopTelegramHub();
        // Mac mode: a graceful shutdown is a Return — the tunnel closes, phones are signed out,
        // sleep and Low Power Mode are restored. Bounded by the 5 s exit below.
        const macStopped = isDesktop() && macSession().isOn() ? macSession().stop({ shutdown: true }).catch(() => undefined) : Promise.resolve();
        // Then the lease keeper drops the lease and the App host listener closes (C2); no fixed
        // share's `open` flag changes (D15: the next boot reopens them).
        // The phone link (plan telefon-handsfree-ayir C1) stops its listener and own tunnel; it lands
        // and releases nothing: the phone reconnects at the next boot.
        const linkStopped = macStopped.then(() => (isDesktop() ? macSession().phoneLink().shutdown() : undefined)).catch(() => undefined);
        const macDone = linkStopped.then(() => stopAppHosts()).catch(() => undefined);
        void Promise.all([macDone, sharesDone]).finally(() => {
          // A child tracked while the Mac-mode stop ran is reaped too (no-op otherwise).
          killTrackedChildren();
          // Nothing the owner has not approved is sent: pending Assistant proposals are declined.
          declineAllProposals();
          // The web cards' session proxies (their ports were claimed as owned).
          void closeAllWebSessions();
          server.close(() => process.exit(0));
        });
        setTimeout(() => process.exit(1), 5000);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      // Desktop only: don't outlive the Tauri shell. Covers the force-quit / crash
      // / dev-rebuild paths where the shell's Rust exit handler never runs.
      startParentDeathWatch(shutdown);
      // POST /api/admin/shutdown routes here (registered now that shutdown exists).
      registerShutdownHandler(shutdown);
      // Exit when an upgrade replaces the package under this process — a
      // long-lived server must never serve a NEW bundle with an OLD route
      // table ("No route: POST /api/tasks/token"). The next session-start's
      // ensure-dashboard spawns the new version.
      startVersionDriftWatch(dreamcontextVersion(), readDreamcontextVersionFromDisk, (diskVersion) => {
        console.log(`\n  dreamcontext was updated to v${diskVersion} — restarting the dashboard server is required. Exiting; the next session (or \`dreamcontext dashboard\`) starts the new version.`);
        shutdown();
      });
      // Desktop counterpart: the app is excluded from the self-exit above (it would
      // blank a live window with nothing to respawn it), so instead FLAG the on-disk
      // upgrade — GET /api/health surfaces it and the dashboard bundle offers to relaunch
      // the app onto the new version. Self-gates to DREAMCONTEXT_DESKTOP=1.
      // While the shell runs its bundled copy (newer than the global CLI, desktop/src-tauri
      // src/cli_choice.rs), the copy on disk never changes: the GLOBAL install is what the
      // self-update moves, so a global strictly newer than this process is an upgrade too.
      startUpgradeReadyWatch(dreamcontextVersion(), () => readyVersionOnDisk());
      startOrphanSweep();
      // Live links are memory-only: what a dead server left in ~/.dreamcontext/shares goes.
      try { sweepShareDirs(); } catch { /* best-effort */ }
      // The edge copies a dead server of this install left on Cloudflare (D5, D15): records first.
      void edgeCopies.reconcile().catch(() => undefined);
      // The launcher's settings files unused for 30 days (plan tahta-uyku-kopya D12).
      try { sweepLaunchSettings(); } catch { /* best-effort */ }
      // Voice takes older than 24 h (or past 200 MB) go now, not at the next take.
      pruneTakes();
      // The retired per-routine Telegram channel's token files: deleted once, here.
      try { removeLegacyTelegramFiles(); } catch { /* best-effort */ }
      // The Telegram hub (and Slack behind it): one poll per bound bot. The app's own server only.
      if (isAppServer()) void startTelegramHub().catch((err) => console.warn(`[telegram] hub failed to start: ${(err as Error).message}`));
      // Task jobs: settle what died and start what is due, now and every minute (C1-3).
      startTaskJobLoop();
      // A scheduler that died or was taken over is put back and told, never left silent. Only by the
      // server the app started: two watches would repair twice and tell twice.
      if (isAppServer()) startSchedulerWatch();
      // Mac mode lives in the desktop server: the CLI finds it through this hint, and a state
      // left `on` by a crashed server is repaired now (orphan tunnel, sleep, LPM, devices).
      if (isAppServer() && process.platform === 'darwin') {
        const a = server.address();
        if (a && typeof a === 'object') writeMacServerHint(a.port);
        void macSession().recoverOnBoot().catch((err) => console.warn(`[handsfree-mac] boot recovery failed: ${(err as Error).message}`));
        // Dictation unloads its model while the Mac is hot: the governor's reading, no new probe.
        setThermalSource(() => (macSession().isOn() ? macSession().thermalState() : null));
      }
      // Headless claude spawns never run the CLI's TUI-only updater; this does. Self-gates to desktop.
      stopClaudeUpdate = startClaudeUpdateJob();
      // The CLI itself: upgraded from the app (launch + every 6 h), not only from a Claude
      // prompt, then every project refreshed. Self-gates to the app-owned desktop server.
      stopSelfUpdate = startSelfUpdateJob();
      startCodexEnsureJob();
      // Asked now, in the background, so no request has to wait for a login shell.
      void warmLoginPath();
      // A bridge Node's `--version` per candidate, asked now off the request thread (it was the
      // first tools poll's 300+ ms stall when the server's own Node is under the floor).
      void warmBridgeNodeProbes().catch(() => undefined);
      // Who he can write to in Threads, read once now: the first post he opens finds the list ready.
      setTimeout(() => { void listThreadTargets().catch(() => undefined); }, 5_000).unref();
      // Every registered project follows the CLI on disk, however that CLI got there.
      stopProjectCatchUp = startProjectCatchUpJob();
      // A project whose sleep does not come still reaches the team: a full brain sync once it is a
      // day old and no agent works there. Self-gates to the app-owned desktop server.
      stopBrainAutoSync = startBrainAutoSyncJob();
    };
    // An approved app request: one "[app onayı]" line into the requester's own chat (D10). A
    // Super child is the Super's to steer: its CLI wait carries the grant instead.
    setAppRequestDelivery(async (chat, text) => {
      if (isSuperManaged(chat.sessionId)) return true;
      return (await relayCommand('send', { sessionId: chat.sessionId, vault: chat.vault, text })).ok;
    });
    // The Super Agent's in-memory index and inbox come up BEFORE the server listens, so before
    // any chat can register (plan-r7 D16): a handed-over child's first question is already
    // kept out of the notch, and children the window restores get their re-adoption grace.
    // A parked child is not coming back on its own: it gets no re-adoption grace.
    // A stopped Super holding team mail is started by the server with no window (owner
    // 2026-11-22): the app's own server only, the same server the Telegram wake runs in.
    // Wired before the inbox boots, so team mail held from before a restart is woken by its first pump.
    wireSuperWake({ wake: isAppServer() });
    // Recall's models, sharp and the warm recall data run in the recall worker, which exits when
    // idle (plan hafiza-sureci C6); the server's own recall memos go on one release clock (C5).
    setModelHost(recallWorkerHost, recallWorkerModelError);
    startMemoClock();
    // Transcript lookups answer cold folders from an index built off the request path (plan
    // yeniden-indirme-kok C1): no request probes ~17,000 project folders synchronously.
    startTranscriptIndex();
    // The panel browser's lazy door (super-sag-panel C3): up before any Super spawn writes its argv.
    void startPanelEndpoint().catch(() => { /* the Super then spawns without the panel attach */ });
    // What he said under a run that was still waiting when the last server stopped goes on (the app's server;
    // any other one only when the Agents channel feed is read).
    if (isAppServer()) for (const v of listVaults()) { try { resumeWaitingReplies(join(v.path, '_dream_context')); } catch { /* the Agents page tries again */ } }
    void startSuperInbox(listVaults().map((v) => join(v.path, '_dream_context')), { parked: (sid) => parkedSince(sid) !== null, repair: isAppServer() })
      .catch((err) => console.warn(`[super] boot failed: ${(err as Error).message}`))
      .then(() => {
        armSuperSuccession();
        // The rest is once per Mac: another server knows none of the app's live chats, so it would
        // run their timed jobs again, drop their waiting messages and take their worktrees for unused.
        if (!isAppServer()) return;
        // Queued super sends a relaunch must not lose (lib/super/outbox.ts).
        armSuperOutbox();
        // Leftovers clean themselves (auto-clean.ts): hourly, at once on low space, no button.
        startSuperAutoClean();
        // D14: one ended-child janitor round per vault at start (then hourly from the tidy clock),
        // one vault after another, never awaited: removes ended children's clean worktrees, keeps
        // every branch, gives back what is home.
        void (async () => {
          for (const v of listVaults()) await sweepEnded({ root: superWorktreeRoot(), contextRoot: join(v.path, '_dream_context'), trigger: 'start' });
        })().catch((err) => console.warn(`[super] start-up worktree janitor failed: ${(err as Error).message}`));
        // The Super automations' fires (super-rutin): one deliverer per Mac.
        startSuperSchedule({ log: (l) => console.warn(l) });
        // Limit-stopped Super work goes on at its reset, after a restart too (resume-waker.ts).
        startResumeWaker({ log: (l) => console.warn(l) });
      })
      .finally(() => {
        // The terminal's native part loads now, before any request: the first page's capabilities
        // check loaded it inside its answer and held every other request behind it.
        if (isDesktop()) ptyPresent();
        server.listen(port, host, onListening);
      });
  });
}

// ─── App hosts (app-sabit-pwa): the composition root ────────────────────────
//
// One lease keeper (`macSession().leaseKeeper()`), one App host store, one App host listener and
// the one App host root, wired here and nowhere else. Boot order (C2, lane B): the keeper's crash
// record first, then the App host listener (up for the whole process before any App host is
// leased), then the open fixed shares come back, then the set is decided. Every input's change
// event (store writes, share open/close/renew, a device revoked or kept, the exposed projects, the
// owner's Stop and Start, a widget turned on or off, an App removed) reaches the root.

/** The App host set's pieces, live while this server runs on a Mac desktop. */
interface AppHostsRuntime {
  root: AppHostRoot;
  listener: AppHostListener;
  offs: Array<() => void>;
  shutdown: () => Promise<void>;
}

let appHostsRuntime: AppHostsRuntime | null = null;

/** The exposed projects are re-read this often (a hands-free start or stop changes them, D3 b). */
const EXPOSURE_CHECK_MS = 1_000;
/** The first App host set is awaited at most this long before the widget service starts. */
const FIRST_SET_WAIT_MS = 15_000;

/** The dreamcontext icon an App with no logo gets (C6 icon routes), read once. */
function dreamcontextIcon(dashboardDir: string): Buffer | null {
  try { return readFileSync(join(dashboardDir, 'icons', 'icon-512.png')); } catch { return null; }
}

/** Every registered project whose folder exists (D18's default exposure). */
function registeredProjects(): string[] {
  return listVaults().filter((v) => existsSync(v.path)).map((v) => v.name);
}

/** Wire the App hosts (desktop on macOS only). Resolves once the first App host set was handed to the keeper (bounded). */
async function bootAppHosts(dashboardDir: string): Promise<void> {
  const home = homedir();
  const appsHome = appsHomeDir();
  const log = (line: string): void => console.warn(line);
  const keeper = macSession().leaseKeeper();
  await keeper.recoverOnBoot();
  let root: AppHostRoot | null = null;
  const store = new AppHostStore({ home: () => home, now: () => Date.now(), onChange: () => root?.schedule() });
  const appOf = (hash: string) => listApps(appsHome).find((a) => a.hash === hash) ?? null;
  const auth = () => macHandsfreeAuth().store;
  const icon = dreamcontextIcon(dashboardDir);
  let probeNonce: string | null = null;
  const listener = createAppHostListener({
    store,
    // routedHosts, not hosts: the keeper's own probe of a starting lease must pass G-HOST.
    liveHosts: () => new Set(keeper.routedHosts().map((h) => h.toLowerCase())),
    macSlug: () => readEdgeRecord(home)?.slug ?? null,
    probeNonce: () => probeNonce,
    stoppedByOwner: (hash) => root?.stopped(hash) ?? !!appOf(hash)?.stoppedByOwner,
    appExposed: (hash) => root?.exposed(hash) ?? false,
    touchDevice: (id) => {
      try { auth().touchDevice(id); } catch (e) { log(`[app-hosts] the owner's device was not touched: ${(e as Error).message}`); }
    },
    deviceKept: (id) => auth().isKeptDeviceHash(id),
    appName: (hash) => appOf(hash)?.name ?? null,
    // The App's own icon (owner logo, else its manifest icon): the phone's home screen shows it.
    logoPath: (hash) => { const rec = appOf(hash); return rec ? appIconSource(appsHome, rec) : null; },
    defaultIcon: () => icon,
    widgetSummary,
    widgetImage,
    widgetInstallPage,
    serveGuest: async (hash, req, res, ctx) => {
      const rec = appOf(hash);
      if (!rec) { req.resume(); res.writeHead(410, { 'Content-Length': '0' }); res.end(); return; }
      await (await gatewayFor(appRuntimeOf(rec))).serveGuest(req, res, ctx);
    },
    upgradeGuest: async (hash, req, sock, head, ctx) => {
      const rec = appOf(hash);
      if (!rec) { sock.destroy(); return; }
      (await gatewayFor(appRuntimeOf(rec))).upgradeGuest(req, sock, head, ctx);
    },
    now: () => Date.now(),
    log,
  });
  await listener.start();
  await keeper.setAppListener({ port: listener.port, probeHeader: SHARE_PROBE_HEADER, setProbeNonce: (n) => { probeNonce = n; } });

  const verifyProbe = verifyAppHostProbeSeam();
  const r = createAppHostRoot({
    store,
    keeper,
    apps: () => listApps(appsHome),
    projectOf: (rec) => projectOfRecord(appsHome, rec)?.vault ?? null,
    projectExposed: (name) => exposedProjects(macExposedVaults(), registeredProjects)(name),
    widgetOn: () => widgetOnHashes(appsHome, listApps(appsHome)),
    keptDevices: () => auth().keptDeviceHashes(),
    phoneHold: (rec) => appRuntimeOf(rec).acquirePhone(),
    // The phone's open is the owner's (a kept device): it starts the App like his Open on the Mac.
    ownerOpen: (rec) => {
      const next = rec.stoppedByOwner ? updateApp(appsHome, rec.projectRoot, rec.slug, { stoppedByOwner: false }) ?? rec : rec;
      const rt = appRuntimeOf(next);
      // Held while it comes up, so a sweep between this start and the phone's first request does not stop it.
      rt.holdForLaunch();
      void rt.ensureRunning();
      return next;
    },
    holder: (rec) => existingRuntime(rec.hash) ?? null,
    cutInvalid: (key) => listener.cutInvalid(key),
    probeHost: verifyProbe ?? ((host, budgetMs) => (probeNonce
      ? probeReachable(`https://${host}`, probeNonce, { header: SHARE_PROBE_HEADER, path: SHARE_PROBE_PATH, budgetMs, stepMs: 250 })
      : Promise.resolve(false))),
    now: () => Date.now(),
    log,
  });
  root = r;

  configureFixedShares({
    store,
    available: () => { const st = keeper.state(); return st.available && st.phase !== 'retrying' && st.lastError !== 'edge_full'; },
    hasAddress: () => keeper.available(),
    poolFull: () => Object.keys(keeper.state().refused).length > 0,
    refusal: (key) => keeper.refusal(key),
    capReached: (appHash) => store.list().filter((x) => x.appHash !== appHash && x.share?.open && !r.stopped(x.appHash)).length >= keeper.liveCap(),
    originOf: (key) => { const edge = readEdgeRecord(home); return edge ? `https://${appHostname(edge.slug, key)}` : null; },
    hostLive: (key) => keeper.appHost(key) !== null,
    retrying: () => { const st = keeper.state(); return st.phase === 'retrying' || st.lastError !== null; },
    edgeOutdated: () => keeper.edgeWithoutAppHosts(),
    cutInvalid: (key) => { listener.cutInvalid(key); },
    cutGuests: (key) => { listener.cutGuests(key); },
    changed: () => r.schedule(),
    appOf: (hash) => {
      const rec = appOf(hash);
      const vault = rec ? projectOfRecord(appsHome, rec)?.vault : null;
      return rec && vault ? { vault, slug: rec.slug } : null;
    },
  });
  configureAppHostHooks({
    canOpen: () => keeper.available(),
    // The root hears it first: its warm-key mint must not write the record back before unregister.
    removed: (hash) => { r.appRemoved(hash); const key = store.remove(hash); if (key) listener.cutInvalid(key); },
  });
  configurePhoneAppOpen((hash, deviceId, lang) => r.openForPhone(hash, deviceId, lang));
  setWidgetAddress({
    liveHost: (hash) => r.liveHostOf(hash),
    widgetsChanged: (hashes) => {
      for (const h of hashes) { try { store.ensureKey(h); } catch (e) { log(`[app-hosts] no host key for a widget App: ${(e as Error).message}`); } }
      r.schedule();
    },
    prepare: (hash) => r.waitLive(hash, OPEN_WAIT_MS),
  });

  let exposure = macExposedVaults();
  const exposureTimer = setInterval(() => {
    const now = macExposedVaults();
    if (now === exposure) return;
    exposure = now;
    // A project left (or joined) the exposed set: owner sessions there change state (C5).
    r.cutAll();
    r.schedule();
  }, EXPOSURE_CHECK_MS);
  exposureTimer.unref?.();
  let lastLiveCap = keeper.liveCap();
  const offs: Array<() => void> = [
    () => clearInterval(exposureTimer),
    onDeviceRevoked((deviceHash) => {
      for (const key of store.revokeDevice(deviceHash)) listener.cutInvalid(key);
      r.schedule();
    }),
    onKeptDevicesChanged(() => { r.cutAll(); r.schedule(); }),
    onOwnerStopChange((hash, stopped) => r.ownerStopChanged(hash, stopped)),
    // A widget's quick address follows whether its App's permanent host is live (W-ADDR).
    keeper.on('hostsChanged', () => {
      void syncWidgets();
      // The edge's allowance moved the cap (C4): the App host set is cut again at the new one.
      const cap = keeper.liveCap();
      if (cap !== lastLiveCap) { lastLiveCap = cap; r.schedule(); }
    }),
  ];

  // Widget Apps of an earlier run get their host key before the first decision (W-D3).
  for (const h of widgetOnHashes(appsHome, listApps(appsHome))) {
    try { store.ensureKey(h); } catch (e) { log(`[app-hosts] no host key for a widget App: ${(e as Error).message}`); }
  }
  // D15: every App whose fixed share was open opens again on its own.
  restoreFixedShares();
  appHostsRuntime = {
    root: r,
    listener,
    offs,
    shutdown: async () => {
      for (const off of offs) { try { off(); } catch { /* gone */ } }
      r.stop();
      configurePhoneAppOpen(null);
      setWidgetAddress(null);
      // The lease drops (the App hosts go dark, the off page shows); `open` flags stay (D15).
      await keeper.shutdown().catch((e) => log(`[app-hosts] the lease did not drop: ${(e as Error).message}`));
      await listener.close().catch(() => undefined);
    },
  };
  await Promise.race([r.recompute(), new Promise((res) => { const t = setTimeout(res, FIRST_SET_WAIT_MS); t.unref?.(); })]);
}

/** Server shutdown: after the hands-free stop, the keeper and the App host listener go. */
function stopAppHosts(): Promise<void> {
  const rt = appHostsRuntime;
  appHostsRuntime = null;
  return rt ? rt.shutdown() : Promise.resolve();
}
