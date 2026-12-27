import type { IncomingMessage, ServerResponse } from 'node:http';
import { scheduleVerb } from '../super-schedule.js';
import { appendOpenLog } from '../../lib/window-open-log.js';
import { capturedJson, detachMs, detachedStarts, runDetachable, startLanded, startStep, type Captured, type DetachedStart } from '../super-detach.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { GATE_SOCKET_MS, gatePages, type PageCheckSummary } from '../report-gate.js';
import { openAgentTab, panelBrowserOp } from '../panel-browser.js';
import { claudeConversationExists, isCrossSiteRequest, isLoopback, isSameOriginStrict, mintPrompt, requireLocalDesktop } from './agent-spawn-shared.js';
import { superConversationTool } from '../../lib/super/start-tool.js';
import {
  WINDOW_TOKEN_HEADER, identityOf, pushFrame, sendSuperCommand, sendWindowCommand, superTokenOfSession, windowDeadline, windowGone, windowHasNoTab, windowHolds, windowLacksChild, type WindowIdentity, type WindowResult,
} from '../../lib/window-control.js';
import { callerToken } from '../window-keys.js';
import { PhoneHeldError, SuperStoreRefused, isReservedId, keyOfRef, listMemberSupers, memberOfSuperId, memberTeamCardId, okMember, parseSuperId, parseSuperKey, phoneHeld, readSuperState, superIdOfMember, superKey, superRecordPath, superHoldingChild, superOfChild, superOfEnded, superOfSession, superWorktreeRoot } from '../../lib/super/store.js';
import { registerOwnerCardWaker, type OwnerReceiptTarget } from '../owner-receipts.js';
import { JOB_RISKS, MAIN_MEMBER_CARD_REF, poolWakeFailed, type JobContext, type JobRisk, type OwnerWakeOutcome } from '../../lib/super/types.js';
import { askedWords, asksForEffort, childPolicy, quoteWithin, FABLE_WORD_RE, type PolicyAllowedBy, type PolicyVerdict } from '../../lib/model-facts.js';
import { ownerPictureOk } from '../../lib/t3-bridge/pictures.js';
import { forgetChildParking, isResuming, noteChildParking, ownerCardLiveEdge, setBootChildReopener, setCutChildResumer, setSuperToolResolver } from '../../lib/super/inbox.js';
import { ownerBrief } from '../../lib/super/owner-brief.js';
import { batchHasFirstReadDone, closeMemberRequestDraft, isCardItem, moveCardReceipts, ownerCardItemsLeft } from '../../lib/super/inbox.js';
import { firstReadLockHeld, mintCrewTicket, mintFirstReadTicket, noteDelegating, releaseFirstReadLock, takeFirstReadLock, vaultDelegating } from '../../lib/super/delegating.js';
import { crewToolRefusal, narrowestMode } from '../../lib/super/member-crew.js';
import {
  CONTAINER_KINDS, CONTAINER_SHAPES, imagesInPreviews, presentCards, groupPresentCards, CONTAINER_SIZES, MAX_ASK_OPTION, MAX_ASK_OPTIONS, MAX_BRIEF, MAX_CONTAINERS, MAX_FLOAT, MAX_OWNER_TEXT,
  MAX_LIVE_CHILDREN, MAX_POOL, MAX_POOL_BYTES, MAX_POOL_PROMPT, MAX_PRESENT, MAX_READ_BYTES, SUPER_FRAME_CUE,
  MAX_TITLE, MIN_GROUP_CARDS, MSG_REF_RE, msgRef, SUPER_SLUG_RE, OWED_ID_RE, MAX_REQUEST_RESULT, MAX_REQUEST_TEXT, MAX_OPEN_REQUESTS, QUEUE_ID_RE, parseWorkOrigin, SESSION_ID_RE, SUPER_VERBS, TASK_SLUG_RE, TEAM_JOB_ID_RE, applyGroupOp, askLine, askPointsAway, askSpecFromLegacy, askSummary, cleanAskOptions, cleanAskSpec, cleanGroupName,
  AGENDA_REF, MAX_PAD, PAD_ID_RE, PAD_SECTIONS, PAD_STATUSES, cleanPadText, nextPadId, atLeastSize, defaultShape, defaultSizeFor, dissolveGroups, floatCount, isMediaKind, isPageKind, leaveGroups, minSizeFor, viewWithout,
  MAX_ASK_PICTURES, MAX_ASK_READS, MAX_FILMSTRIP, PRESENT_LAYOUTS, isReadKind, applyOwnerViewFields, layoutFits, layoutRule, readOwnerViewFields, sameCardSet, type PresentLayout,
  PRESENT_ITEM_ID_RE, QUEUE_STEP_OPS, notePresentLayout, ownerQueueStep, passOwnerShown, queueCards, viewCards, withdrawPresent, type QueueStepOp, type SuperView,
  type AskShow, type ContainerKind, type ContainerShape, type PreviewImage, type ContainerSize, type PadSection, type PadStatus, type PadRef, type SuperAskSpec, type SuperChild, type SuperPadItem, type SuperPoolItem, type SuperQueueItem, type SuperId, type SuperState, type SuperWorkOrigin, type SuperStateView, type SuperTeamJob, type SuperVerb, type TeamJobConclusion,
} from '../../lib/super/types.js';
import { armTeamJobWatches, askOwnerToApprove, cancelTeamJob, chainPreamble, chainTurns, closeSettledApprovals, memberRoot, newTeamJobId, waitingFollowUps, noteTeamJobEnd, noteTeamJobPosts, recordTeamFollowUp, recordTeamJob, setTeamFollowUpNote, setTeamJobWatcher, setTeamLiveSource, settleTeamJob, teamJobAnswer, teamJobEnding, teamJobOwed, teamJobStatus, teamJobTrailing, teamJobUnsaid, teamPostsDue, teamProgressRead, type RequestChildFact, type LiveSayJob, type TeamFollowUpNote } from '../../lib/super/team.js';
import { collectTeam, memberCallState, teamFit, type TeamMember } from '../../lib/agents/team-roster.js';
import { modelHost } from '../../lib/embeddings/embedder.js';
import { callRecallWorker } from '../recall-worker/client.js';
import { ensureMemberSuper } from '../../lib/super/member-birth.js';
import { isReservedVaultName, listVaults, vaultAtPath } from '../../lib/vaults.js';
import { isGlobalHomePath } from '../../lib/global-team/home.js';
import { agentModelChoices, parseModelOverride } from '../../lib/agents/model-choices.js';
import { LIGHT_DEFAULT_EFFORT, LIGHT_DEFAULT_MODEL, wouldStickToSession } from '../../lib/automations/light-run.js';
import { spawnModel } from '../../lib/automations/runner.js';
import type { SpawnModelOverride } from '../../lib/automations/types.js';
import { replyToAgent, sayToAgent, type SayResult } from './automations.js';
import { runChatSession } from '../../lib/automations/run-chat.js';
import { pendingQuestion, pendingQuestionOfRun } from '../../lib/automations/hitl.js';
import { agentActivity, automationJobById, currentReplyJob, runIsActive, whenReplySettles, whenRunSettles } from '../automation-job.js';
import { getAutomation } from '../../lib/automations/store.js';
import { both } from '../../lib/telegram/both.js';
import { ownerLangOf } from '../../lib/super/owner-lang.js';
import { isGlobalAgentHere, memberScope } from '../../lib/agents/scope.js';
import { AmendmentRefused, amendMember, approvedTargets } from '../../lib/agents/amendments.js';
import { ownSlackApp } from '../../lib/slack/own-app.js';
import { quoteHere, quoteTypedHere } from '../../lib/owner-quote.js';
import { findRelayedTurn } from '../../lib/super/owner-relay.js';
import { isNotOwnerError } from '../../lib/agents/owner.js';
import { AutomationError } from '../../lib/automations/types.js';
import { checkApproval, registerProject } from '../../lib/automations/registry.js';
import { laneIntentAt, raiseLaneIntentToFull, writeLaneIntent } from '../../lib/lane-intent.js';
import { boardFactLine, opsBlock, readOpsCard } from '../../lib/ops-card.js';
import { cardKey, REPEATED_NOTE, shellAteField, shellAteMessage } from '../../lib/super/ask-card.js';
import { LaterError, laterKeyOf, laterKeys, setLater } from '../../lib/super/later.js';
import { startChildHeadless } from '../headless-child.js';
import { claimDelegatedChild, claimJob, expectDelegatedChild, jobKeyOf, releaseJob } from '../../lib/super/start-claim.js';
import { HEADLESS_START_MS } from '../headless-super.js';
import {
  agendaMissing, openShellCount, containerIdFor, ensureAgendaCard, ensureMemberCards, ensureChatContainer, minimiseAgendaCard, showAgendaCard, newQueueId, noteOwnerActivity, noteOwnerBatch, noteResuming, pumpSuper, setRow, startFailedDraft, startFailedEventDraft, superOpenBatch, takeStartError, expectChild,
  ownerHead, sendPromisedResult, type PromisedResult, superQueueHead, superSanitizeOpts, superVaultName, superView, writeSuper, noteSuperEscalation, permissionGoesToSuper, permissionToOwner,
} from '../../lib/super/inbox.js';
import { ownerQuestionReach, settleOwnerReach } from '../../lib/super/owner-question.js';
import { memberAskReach, pinnedMemberCard, planQuestion, superAnsweredFirst } from '../../lib/super/inbox.js';
import { answerByServer, answerOwnerItem, memberMirrorTarget, ownerItemCall, serverDelivers } from '../../lib/super/answer.js';
import { allowByOwnerWords } from '../../lib/super/owner-consent.js';
import { getAgent } from '../../lib/agents/store.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { noteOthersJob } from '../../lib/slack/as-owner.js';
import type { GrantedStep } from '../../lib/super/owner-step.js';
import type { OwnerAnswerRequest, OwnerAnswerResult } from '../../lib/super/types.js';
import { superLanguageOf, superPushMark, superPushedSince } from '../../lib/super/inbox.js';
import { dropOwed, freshInFlight, isMainWork, isSuperEventTurn, recallOthersTurn, superOthersTurn, noteMemberOff, memberTurnOrigin, noteMemberToMain, noteRequestDone, openRequests, retireMemberSuper, setMemberTitleSource, superOwnerMsgAt, superOwnerMsgEntry, superOwnerMsgRef, superOwnerMsgWords, superRoomSaid, superTurnOrigin, sweepOrphanFresh } from '../../lib/super/inbox.js';
import { linkStepCard, owedClock, ownerMessageGist, settleAsks } from '../../lib/super/owed.js';
import { WHERE_TARGETS, isWhereTarget, whereBriefLine, type WhereTarget } from '../../lib/super/where.js';
import { taskDecisionsBlock } from '../../lib/super/task-decisions.js';
import { MAX_OUTWARD, RULE_GONE_LINE, RULE_ID_RE, isCardGrant, isRuleGrant, messageCovers, othersJobLine, outwardLine, ruleCovers, type OutwardGrant } from '../../lib/super/outward.js';
import { cardGrant, claimStep, releaseStep, stepCard, type AskStep, type GrantClaim } from '../../lib/super/step-card.js';
import { betaFeaturesOn } from '../../lib/update-channel.js';

/** Test seam: the beta switch for the step card (null = the Mac's own update channel). */
let stepCardBeta: (() => boolean) | null = null;
export function _setStepCardBetaForTests(f: (() => boolean) | null): void { stepCardBeta = f; }
/** The one-tap step card (K4) is on the Beta channel only (stable cut 2026-12-21). */
const stepCardOn = (): boolean => (stepCardBeta ? stepCardBeta() : betaFeaturesOn());
const STEP_CARD_BETA_ONLY = 'step cards are on the Beta channel only; this Mac is on stable. Ask him in words to name the exact step; his own message naming it grants it (`delegate --outward "<step>" --origin <ref>`)';
import { locateRule } from './learned.js';
import { isRotating } from '../../lib/super/fresh-session.js';
import { clearReadMarks } from '../../lib/super/read-marks.js';
import { linkLineRef, ownerLine, padDoneNeedsReached, padJobOver, unlinkIfJobOver, padRolledOff, padStale, padStatus, withPadStatus, withoutTwins } from '../../lib/super/pad.js';
import { tryOwnerMark } from '../../lib/super/owner-marks.js';
import { agendaDays, agendaDoneOn, okDay, localDay } from '../../lib/super/pad-archive.js';
import { hasOwnerKey } from '../owner-key.js';
import { brainHasLink, clearPending, FIRST_READ_PROMPT, firstReadEligible, firstReadPluginDir, serverCanStartClaude, writeFirstReadClaim } from '../../lib/first-read.js';
import { pickedAgents } from '../../lib/agent-pick.js';
import { getReadiness } from '../../lib/onboarding/readiness.js';
import { serverProbeContext } from '../install-runs.js';
import { readUsageLimits, type UsageLimitsResponse } from '../../lib/claude-usage.js';
import { resolveConfigDir } from '../../lib/claude-accounts.js';
import { childDefaultEffort } from '../../lib/model-facts.js';
import { JOB_EFFORTS as EFFORTS, JOB_MODES as MODES, firstLine, oneLine, parseJob, promptHash, type Job } from '../../lib/super/jobs.js';
import { checkMigrationDue, clearMigrationStarting, isMigrationStarting, migrationChildBrief, migrationChildPrompt, noteMigrationStarting, openMigrationWork, readDueMigrations } from '../../lib/super/migration-event.js';
import { adoptChat, adoptableChats, disableSuper, enableSuper, ownFormerChild, reclaimFormerChild } from '../../lib/super/handover.js';
import { findLiveChat, holdChatEnding, stopLiveChat } from './agent-chat-live.js';
import { stageMediaFrame } from '../../lib/super/phone-mirror.js';
import { imageAspects, setAspect } from '../../lib/super/image-aspect.js';
import { askShowState, recordAskShow } from '../../lib/super/ask-show.js';
import { askWarning, findingFirstRefusal, planReportRefusal } from '../../lib/super/ask-summary.js';
import { offCardReferences, offCardRefusal } from '../../lib/card-standalone.js';
import { NODE_SRC_FS, openImageCards, resolvePreviewImages, type SrcFs } from '../../lib/super/ask-show-src.js';
import {
  CLAUDE_SESSIONS_MEANS, delegationAllowed, vaultLiveChildren, lightModeNow, machineNotes, machineRoom, readCapacityFactsForState, type CapacityFacts,
} from '../../lib/super/capacity.js';
import { childMcpNeedingSignIn, connectorOnAccount, knownChildMcp, unknownMcpNames } from '../../lib/super/lean-mcp.js';
import { listClaudeAccounts } from '../../lib/claude-accounts.js';
import { readStatusCache } from '../../lib/mcp-live.js';
import {
  MERGE_RETURNS_MS, WorktreeRefused, bounded, childCheckout, createChildWorktree, discardFreshWorktree, git, mergeChildren, reattachChildWorktree, removeChildWorktree, seedChildDepsInBackground, repoOfWorktree,
  worktreeStatus, plannedChildWorktree, type CreatedWorktree, type MergeChild,
} from '../../lib/super/worktrees.js';
import { pendingReturns, runningStamp } from '../../lib/super/returns.js';
import { renderReturnsPage } from '../../lib/super/returns-page.js';
import { resolveLinkedRepos } from '../../lib/linked-repos.js';
import { DEFAULT_READ_BYTES, readLastReply, readTail, renderNeutralRead, renderTail } from '../../lib/super/transcript-tail.js';
import { capability, codexStartModel, defaultToolId, getAdapter, readSession, resolveToolId } from '../../lib/agent-runtime/index.js';
import { resolveAgentSession } from '../../lib/agent-session-map.js';
import { knownSecretValues } from '../../cli/commands/history.js';
import { MIN_CHILD_PREFIX, expandChildRefs } from '../../lib/super/child-ref.js';
import { validateSuperWebUrl } from '../../lib/super/web-url.js';
import { IMAGE_EXT_RE, PDF_EXT_RE, VIDEO_EXT_RE, ownerFileTarget } from '../../lib/super/owner-file.js';
import { ownedLoopbackPorts } from '../owned-ports.js';
import { constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { BOARD_EXT_RE, boardRerouteNote, designRefOf, exportRerouteNote, groupDesignRefs, projectFileHead, whiteboardOfExportPicture } from '../../lib/super/board-ref.js';
import { insightPath } from '../../lib/lab/store.js';
import type { SuperContainer } from '../../lib/super/types.js';
import { boardCard, shownNote, type BoardCard } from '../../lib/whiteboards/board-card.js';
import { rememberShown } from '../../lib/whiteboards/design-changes.js';
import { boardCardFields } from '../../lib/whiteboards/design-shown.js';
import { DEFAULT_WHITEBOARD, ensureDefaultWhiteboard, listWhiteboards, resolveWhiteboardPath } from '../../lib/whiteboards/store.js';
import { noteDismissed } from '../../lib/super/proactive.js';
import { RECORD_FULL_MESSAGE, cardCounts, cardOutcome, makeRoom, noCardWarnings, roomPossible } from '../../lib/super/room.js';
import { childIsLive, foldLiveForRoom, isLiveChatCard, liveFoldRoom } from '../../lib/super/live.js';
import { PERMISSION_FULL_CAP, activityOf, crewHandle, dropOwnerWait, getChat, onChatChange, pendingRequest, pendingRequestIds, earlierTextHead, thoughtInTurn, wroteInTurn } from '../../lib/assistant/chat-registry.js';
import { superAllowRefusal } from '../../lib/shell-wipe-guard.js';
import { permissionResponse, questionResponse, superAnswerPicks } from '../../lib/super/request-answer.js';
import { noteSuperSend } from '../../lib/super/owner-wait.js';
import { wrapUntrusted } from '../../lib/assistant/autonomy.js';
import { liveTranscriptPath } from '../../lib/transcript-locate.js';
import { lastMainChainContext, readHandoffRecord, resolveHandoffFor } from '../../lib/context-watch.js';
import { newWorkLead } from '../../lib/super/send-rotation.js';
import { sanitizeModel } from '../../lib/claude-args.js';
import { asCatalogTool, modelRefusal } from '../../lib/model-catalog.js';
import { connectedModels, wordsNameModel as wordsNameOpenRouter } from '../../lib/openrouter/catalog.js';
import { isOpenRouterEngine, isOpenRouterId, toolForModelId } from '../../lib/model-id.js';
import { familiesNamedIn } from '../../lib/model-pick.js';
import { accountsWithRoom, claudeNearLimit, readyOtherTools } from '../../lib/super/tool-headroom.js';
import { openRouterGate, ownToolHere, rerouteClaude, reroutedSuffix, settleModel, type OtherTool } from '../../lib/super/model-route.js';
import { END_PARK_CONTEXT, findParkable, parkChat, parkedSince, type ParkOutcome } from '../chat-park.js';
import { findChildShells, signalShells, type ClosedShell, type FoundShells } from '../child-shells.js';
import { readLimitSignal } from '../../lib/claude-limit-signal.js';
import { SUCCESSOR_STOP_TEXT, ownershipWarnings, succeedChild } from '../../lib/super/succession.js';
import { addToOutbox, keepFirstPrompt, serverKeptWaits } from '../../lib/super/outbox.js';
import { cachedLeftovers, defaultPlaces, diskUsage, forgetLeftovers, scanTestTmp } from '../../lib/super/disk-leftovers.js';
import { heldBranches, lastAutoClean, lockedRound, oldRunScratch, startAutoClean, startCleanJob } from '../../lib/super/auto-clean.js';
import { planBranchPrune } from '../../lib/super/branch-prune.js';
import { readLinkedRepoRegistry } from '../../lib/linked-repos.js';
import { listVaults as listAllVaults } from '../../lib/vaults.js';
import { claimForRemoval, holdForResume, machineGuards, noteWorkBranch, planSweep, publicPlan, readSuperRecords, removingWorktrees, sweepEnded } from '../../lib/super/worktree-sweep.js';
import { RemovalFailed, pendingRemoval, removeWorktreeDurably } from '../../lib/super/worktree-removal.js';
import { readMachineFacts } from './machine.js';
import { homedir, tmpdir } from 'node:os';
import { picturesToPull, planImageGroup, type ImageChain, type ImageGroupPlan } from '../../lib/super/image-group.js';
import { ensureTidy, keepOwnerLooked, noteSeenClick, retireClockFrom, retireKeep, seenClickAt, touchCards, touchedAt, viewShows, type RetireLive, type TidyIo } from '../../lib/super/tidy.js';
import { titleFromBrief } from '../../lib/super/remote-view.js';
import { ledgerPath, readLedger, testMinutesToday, type LedgerRow, type TestMinutes } from '../../lib/run-ledger.js';
import { noteStageVerb, STAGE_VERBS, type StageVerbEvent } from '../../lib/super/stage-events.js';
import { padMove } from '../../lib/super/pad-move.js';
import { wireMemberRuns } from '../member-runs.js';
import { realPath } from '../../lib/real-path.js';
import { briefText, briefingBlock } from '../../lib/rules-delivery.js';
import { threadChannelVerb, threadPostVerb, threadReplyVerb } from '../../lib/threads/handoff.js';
import { resolvePostRef } from '../../lib/threads/ref.js';
import { openPostJobs } from '../../lib/super/inbox.js';
import { readAsset } from '../../lib/studio/asset.js';
import { SLACK_FILE_ID_RE } from '../../lib/slack/web.js';

/**
 * The Super Agent's routes (task chat-gets-a-super-agent-mode…, plan-r7 D4).
 *
 * TWO DOORS, two kinds of caller:
 *
 *  - `POST /api/super/v/:verb` — the super agent's own verbs (`dreamcontext super <verb>`).
 *    Loopback first, then the per-chat window token, and the token must belong to THE vault's
 *    recorded super session, spawned in `super` mode. A basic chat's token, another vault's
 *    super token, a child's token: all refused. Vault-agnostic like `/api/window`: the token
 *    names the vault.
 *
 *  - `GET /api/super/state`, `POST /api/super/enable|disable|layout|activity|recap|open` — the
 *    OWNER's window. Desktop app + loopback + loopback Host (`requireLocalDesktop`), refused
 *    as a cross-site request (a foreign `Origin` or `Sec-Fetch-Site: cross-site`), and denied
 *    on the phone/tunnel surface by the route policy. Vault-bound: the window names its vault.
 *
 * These checks bind dreamcontext's OWN verbs. The super agent's shell is a chat's shell like
 * any other (D15, the stated limit): nothing here pretends otherwise.
 *
 * Child text reaching the agent (`state`'s briefs and last lines, `read`) is fenced with
 * `wrapUntrusted` (D10).
 */

type Params = Record<string, string>;

const MAX_TEXT = 100_000;
const SLUG_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
/** How long `super delegate` waits for the window's answer before it answers the agent. */
let delegateAnswerMs = 30_000;
/**
 * How long past that the window may still open the child, and the server still records it when
 * it does (field 2026-11-15: a hidden window on a loaded Mac in Low Power Mode answered too late
 * three times in a row; each start was thrown away and its worktree removed, so the Super
 * delegated the same job again and again). The window refuses the frame after this. When it
 * ends with no child, the server starts the child itself, without a window (field 2026-11-25:
 * load 71 on 8 cores, swap full, seven starts waited five minutes each and fell to the pool);
 * so it is two minutes, not five: past it the window is too busy to be worth waiting for.
 */
const DELEGATE_LATE_MS = 2 * 60_000;
let delegateLateMs = DELEGATE_LATE_MS;
/** `super open <kind> <ref…>` takes at most this many refs at once. */
const MAX_OPEN_REFS = 12;
/** How long past the frame's `deadline` the server still waits for the window's answer. */
let delegateGraceMs = 5_000;
/**
 * How long past the end of the late wait's deadline the server still looks for the child before
 * it starts one itself. The window may accept the frame in its last second and spawn the child a
 * while later on a loaded Mac (end review r1): that child must be seen first, never twinned.
 */
const DELEGATE_LOOKUP_MARGIN_MS = 20_000;
let delegateMarginMs = DELEGATE_LOOKUP_MARGIN_MS;
/**
 * How long a window's answer naming its child waits for that child to be really running (it
 * registered with the live-chat registry) before `delegate` says `started: true` (field
 * 2026-11-25: the Super told the owner "started" for seven starts that never opened). Past it
 * the answer says `started: 'unverified'`, never "started". 0 = no check (the test suite's
 * default, `DREAMCONTEXT_DELEGATE_LIVE_MS=0`, since its fake windows spawn nothing).
 */
let delegateLiveOverride: number | null = null;
function delegateLiveMs(): number {
  if (delegateLiveOverride !== null) return delegateLiveOverride;
  const v = Number(process.env.DREAMCONTEXT_DELEGATE_LIVE_MS);
  return Number.isInteger(v) && v >= 0 ? v : 8_000;
}
/**
 * How long a job the server can start itself (no `--tool`, not the first read, not a hand-over)
 * waits for the window before the server starts it without one (owner, 2026-11-30: "pencere
 * bekleme şimdi başla"). Measured in window-open.log over 763 answers: a visible window answers
 * in 11 ms at the median (p90 260 ms); a HIDDEN one is suspended by WebKit, its frame is read
 * only when the page wakes (`gotAt` = the answer's own second), 36 s to 284 s later. Waiting past
 * a few seconds only waits on that sleep; the window adopts the started child's card when it wakes.
 */
const DELEGATE_QUICK_MS = 4_000;
let delegateQuickMs = DELEGATE_QUICK_MS;
/** The quick wait's grace: the answer of a frame the window took before its deadline in transit. */
const DELEGATE_QUICK_GRACE_MS = 1_500;
let delegateQuickGraceMs = DELEGATE_QUICK_GRACE_MS;
/** Off only in tests of the late wait itself (a `--tool` job and the first read still take it). */
let delegateQuickOn = true;
/** Test seam: the delegate waits (null = the shipped values). `quickMs` defaults to `answerMs`;
 *  `quick: false` sends every job down the late wait. */
export function _setDelegateWaitsForTests(w: { answerMs: number; graceMs: number; lateMs: number; liveMs?: number; marginMs?: number; quickMs?: number; quickGraceMs?: number; quick?: boolean } | null): void {
  delegateQuickOn = w?.quick ?? true;
  delegateQuickMs = w ? w.quickMs ?? w.answerMs : DELEGATE_QUICK_MS;
  delegateQuickGraceMs = w ? w.quickGraceMs ?? w.graceMs : DELEGATE_QUICK_GRACE_MS;
  delegateAnswerMs = w?.answerMs ?? 30_000;
  delegateGraceMs = w?.graceMs ?? 5_000;
  delegateLateMs = w?.lateMs ?? DELEGATE_LATE_MS;
  delegateLiveOverride = w?.liveMs ?? null;
  delegateMarginMs = w ? w.marginMs ?? 0 : DELEGATE_LOOKUP_MARGIN_MS;
}

/** A start the window has not answered yet but may still open (`delegate_pending`). */
/** `until`: the clock the agent is told; `holdUntil`: how long it really blocks the same job (it
 *  outlasts the late answer's handling, a headless start included, and goes when that ends:
 *  dropStarting). `jobKey`: the job however it is worded (start-claim.ts). */
interface StartingJob { prompt: string; jobKey: string; fromRow?: string; since: number; until: number; holdUntil: number; migration?: string[] }
/** Per super (superKey): the starts still pending. In memory: they live as long as the wait does. */
const startingJobs = new Map<string, StartingJob[]>();
function startingOf(key: string, prompt: string, fromRow: string | undefined, now = Date.now(), jobKey?: string): StartingJob | null {
  return (startingJobs.get(key) ?? []).find((j) => j.holdUntil > now && (j.prompt === prompt || (!!jobKey && j.jobKey === jobKey) || (!!fromRow && j.fromRow === fromRow))) ?? null;
}
/** The pending starts of one super (they count against its cap while they wait). */
function startingCount(key: string, now = Date.now()): number {
  return (startingJobs.get(key) ?? []).filter((j) => j.holdUntil > now).length;
}
/** Every super's pending starts in one vault (main's key is the vault root). */
function vaultStarting(root: string, now = Date.now()): number {
  const main = superKey(root);
  let n = 0;
  for (const [k, list] of startingJobs) if (k === main || k.startsWith(`${main}\u0000`)) n += list.filter((j) => j.holdUntil > now).length;
  return n;
}
function dropStarting(key: string, j: StartingJob): void {
  const left = (startingJobs.get(key) ?? []).filter((x) => x !== j);
  if (left.length) startingJobs.set(key, left); else startingJobs.delete(key);
}
/** "23:41", the local clock an agent reads to the owner. */
function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
/**
 * How long a `delegate` call's socket may sit silent. The server closes an idle socket at 30 s
 * (index.ts `server.setTimeout`), but this route legitimately waits longer before its first byte:
 * the worktree (git, up to a minute a command) plus the window's 30 s and the grace. Under that
 * cap the CLI got "socket hang up" with the worktree made and no child recorded (field
 * 2026-11-15, twice in a row). Its own waits bound it, so this is only a backstop.
 */
export const DELEGATE_SOCKET_MS = 5 * 60_000;

/** The vault's registered name for a context root (the chat registry's own fallback otherwise). */
export function vaultNameOf(contextRoot: string): string {
  return superVaultName(contextRoot);
}

// D12 (plan codex-her-yerde): the tool a Super's conversation lives in, on every view (REST and push).
setSuperToolResolver((root, session) => superConversationTool(root, session, claudeConversationExists, homedir()));

/** The view the window gets: `superView`, which carries the conversation's tool (D12). */
export function superStateView(contextRoot: string, state: SuperState): SuperStateView {
  return superView(contextRoot, state);
}

/** Why a store read failed, as the route's answer. */
function storeRefusal(res: ServerResponse, err: unknown): void {
  if (err instanceof PhoneHeldError) { refusePhoneHeld(res); return; }
  if (err instanceof SuperStoreRefused) { sendError(res, 409, 'super_state_refused', err.message); return; }
  if (err instanceof WorktreeRefused) { sendJson(res, 409, { ok: false, error: err.code, message: err.message, ...err.details }); return; }
  sendError(res, 500, 'super_state_unreadable', 'The Super Agent state could not be read.');
}

/** What `delivered: "queued"` means, said in the answer itself (owner 2026-11-08, Acme): the
 *  Super read "queued" as "it has it" and told the owner "I passed this to the plan job" while
 *  the message sat behind the child's open question until he answered it. Last in the answer, so
 *  a `tail` of it still shows this line. */
export const SEND_QUEUED_WAITS = 'NOT read yet: the child is stopped on an open question or permission card, and your message goes in only after that card is answered. Never tell the owner the job has it or works on it: say it waits until that card is answered. A question the brief and the project settle: answer it yourself with `dreamcontext super answer`; a permission handed to you: `dreamcontext super allow`. Your message goes in right after.';
/** A message the server keeps is this child's next turn: its row stays `working` until that turn
 *  ran, so its idle start is never read as `done` with the reply it gave before. Not on a child
 *  whose resume has not written it back yet (ended, gone): that write reads the outbox itself. */
function markKeptTurn(x: SuperChild): void {
  if (x.endedAt === undefined && x.row !== 'gone' && x.row !== 'done') x.resuming = Date.now();
}
/** The same for a child whose resume is still on its way. */
export const SEND_RESUMING_WAITS = 'NOT read yet: the child is still coming back from its resume. Your message is kept and goes in by itself once it is up; do not send it again (only if an event=start-failed says the resume failed: resume it, then send it again). Never tell the owner the job has it yet.';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const refuse = (res: ServerResponse, status: number, error: string, message: string, extra: Record<string, unknown> = {}) =>
  sendJson(res, status, { ok: false, error, message, ...extra });

/** 409 phone_held: a remote screen (the hands-free phone or a remote computer) holds this chat or
 *  is opening it. The Mac window must hold every child, so it is not touched until the owner
 *  takes it back to the Mac ("Buraya al"). */
function refusePhoneHeld(res: ServerResponse): void {
  refuse(res, 409, 'phone_held', 'Uzaktaki ekranda açık: Mac\'te Buraya al, sonra devret (a remote screen holds this chat; the owner takes it back to the Mac first)');
}

/** 409 needs_reached: a line tied to a job is closed only with what is now true for him
 *  (pad.ts padDoneNeedsReached). The job's state is named so the super reads it before it says. */
function refuseNeedsReached(res: ServerResponse, p: SuperPadItem): void {
  refuse(res, 409, 'needs_reached', `"${p.text}" is tied to a job (child=${p.for}): its job ending is not his outcome. Read what the job brought; only if what the line says is now really true for him, close it with \`super note done ${p.id} --reached "<what is true for him now>"\`. It could not be done, or it goes on? \`super note keep ${p.id}\` (or \`drop\` and say so in your answer).`, { note: p.id });
}

/** The live children's chat cards among these cards and these groups' cards (live.ts). */
function liveCards(s: SuperState, ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const g = s.groups.find((x) => x.id === id);
    for (const cid of g ? g.cards : [id]) {
      const k = s.containers.find((x) => x.id === cid);
      if (k && isLiveChatCard(s, k) && !out.includes(cid)) out.push(cid);
    }
  }
  return out;
}

/**
 * `super close --group <id>` / `--all-groups [--others]`: close the cards of one group, of every
 * group, or of the groups in Others. A live job's card (live.ts) is skipped and stays; closing a
 * chat card is the single `super close` (the child keeps running, `super end` ends it). A group
 * whose cards all close goes with them; one left with a single card dissolves into it (the store).
 */
async function closeGroupCards(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse): Promise<void> {
  const all = b.allGroups === true;
  if (all && b.group !== undefined) { refuse(res, 400, 'invalid_args', 'name one group, or --all-groups, not both'); return; }
  if (!all && b.others === true) { refuse(res, 400, 'invalid_args', '--others goes with --all-groups'); return; }
  let groups = c.state.groups;
  if (all) {
    if (b.others === true) groups = groups.filter((g) => g.place === 'others');
  } else {
    const g = typeof b.group === 'string' ? groups.find((x) => x.id === b.group) : undefined;
    if (!g) { refuse(res, 404, 'unknown_container', `no such group: ${String(b.group)} (\`dreamcontext super state\` lists them)`); return; }
    groups = [g];
  }
  const ids = [...new Set(groups.flatMap((g) => g.cards))].filter((id) => c.state.containers.some((k) => k.id === id));
  // A member's own card stays, like a live job's (plan r4 G1): the call is not refused for it.
  const pinned = ids.filter((id) => c.state.containers.some((k) => k.id === id && k.kind === 'member'));
  const skipped = [...liveCards(c.state, ids), ...pinned];
  const closing = ids.filter((id) => !skipped.includes(id));
  if (!all && !closing.length && skipped.length) { refuseLive(res, skipped, 'closed'); return; }
  if (closing.length) {
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const gone = new Set(closing);
      s.containers = s.containers.filter((x) => !gone.has(x.id));
      s.view = viewWithout(s.view, gone);
    });
  }
  ok(res, { closed: closing, skipped, groups: groups.map((g) => g.id) });
}

/**
 * 403 pinned_card (plan r4 G1): a member stage's own cards (Rutinler, Talimatlar, Üye) are the
 * owner's. No agent verb moves, resizes, groups, ungroups, halves or closes one; a group id stands
 * for its cards. True = refused (the answer is sent).
 */
function refusePinned(c: Pick<SuperCaller, 'state'>, ids: readonly string[], res: ServerResponse): boolean {
  const expanded = ids.flatMap((id) => c.state.groups.find((g) => g.id === id)?.cards ?? [id]);
  const hit = pinnedMemberCard(c.state, expanded);
  if (!hit) return false;
  refuse(res, 403, 'pinned_card', `${hit} is one of the member's own cards: they are the owner's, never moved, resized, grouped or closed by an agent. Leave them as they are`, { card: hit });
  return true;
}

/** 409 live_child: a live job's card stays a floating card (owner 2026-10-23). */
function refuseLive(res: ServerResponse, cards: readonly string[], what: string): void {
  refuse(res, 409, 'live_child', `${cards.join(', ')} ${cards.length === 1 ? 'is a job that still runs' : 'are jobs that still run'} (working, asking, stuck or waiting on the owner): a live job's card stays on the stage, never ${what}. It may go once the job is done; the stage makes room for live jobs itself`, { cards });
}

// ─── The agent's door ────────────────────────────────────────────────────────

export interface SuperCaller {
  /** The calling chat's live window token (its own socket). */
  token: string;
  who: WindowIdentity;
  /** Which super's record this caller reads and writes (the token's, plan-r10 1). */
  superId: SuperId;
  state: SuperState;
}

/** What `openCards` reads of its caller: the agent's token and session play no part in a card. The
 *  owner's door is main's (absent superId). */
export type OpenCaller = Pick<SuperCaller, 'state'> & { who: Pick<WindowIdentity, 'contextRoot'>; superId?: SuperId };

/** The super a caller's writes go to: its own, never another's. */
const callerSuper = (c: { superId?: SuperId }): SuperId => c.superId ?? 'main';

/** The question about a build's branches that did not come back to dev (`super merge returns`). */
const RETURNS_LINES = both({
  tr: {
    title: (topic: string) => `Kesim ${topic} → dev'e dönüş`,
    question: (n: number) => `${n} dal dev'e dönmedi, hepsine taslak PR açayım mı?`,
    header: "Dev'e dönüş",
    description: "Bu dallar kurulu sürümde var ama dev'de yok; bir sonraki dev kesimi onları düşürür. Numaralı liste rapor kartında.",
    all: 'Hepsine aç',
    allWhat: (n: number) => `Bir alt ajan ${n} dalı push eder; açık PR'ı olmayan her biri için dev'e taslak PR açar.`,
    pick: 'Seçeyim',
    pickWhat: 'Notuna numaraları yaz (ör. 1, 3); yalnız onlara PR açılır.',
    notNow: 'Şimdi değil',
    notNowWhat: 'Hiçbir şey yapılmaz; aynı liste yeniden sorulmaz.',
  },
  en: {
    title: (topic: string) => `Build ${topic} → back to dev`,
    question: (n: number) => (n === 1 ? '1 branch did not come back to dev, shall I open a draft PR for it?' : `${n} branches did not come back to dev, shall I open a draft PR for all of them?`),
    header: 'Back to dev',
    description: 'These branches are in the installed version but not in dev; the next build from dev drops them. The numbered list is on the report card.',
    all: 'Open for all',
    allWhat: (n: number) => `A sub-agent pushes ${n === 1 ? 'the branch' : `the ${n} branches`} and opens a draft PR to dev for each one without an open PR.`,
    pick: 'Let me choose',
    pickWhat: 'Write the numbers in your note (e.g. 1, 3); a PR is opened only for those.',
    notNow: 'Not now',
    notNowWhat: 'Nothing is done; the same list is not asked again.',
  },
});

/** A chat POSITIVELY held by another super of the caller's vault (plan-r10 1). Unknown or
 *  unresolved: false, so every other check keeps its order and answer. */
function heldByAnotherSuper(c: { superId?: SuperId; who: { contextRoot: string } }, holder: { root: string; superId: SuperId } | null): boolean {
  return !!holder && holder.root === resolve(c.who.contextRoot) && holder.superId !== callerSuper(c);
}

/** Whose child `id` (whole, or its first 8+ characters) is when another Super holds it, in words
 *  for the refusal; null when no other Super's record names it. */
function otherHolder(c: { superId?: SuperId; who: { contextRoot: string } }, id: string): string | null {
  const holder = superHoldingChild(id, MIN_CHILD_PREFIX);
  if (!holder) return null;
  if (holder.root !== resolve(c.who.contextRoot)) return 'a Super Agent of another project';
  if (holder.superId === callerSuper(c)) return null;
  const member = memberOfSuperId(holder.superId);
  return member === null ? 'the project\'s own Super Agent' : `AI Team member "${member}"'s Super`;
}
const otherSuperText = (whose: string): string => `that chat belongs to ${whose}; only that Super can reach it (yours: \`dreamcontext super state\`)`;

/** How `openCards` speaks: the one thing that differs between the agent's door and the owner's. */
export interface OpenDoor {
  full(res: ServerResponse, s: Pick<SuperState, 'containers' | 'groups'>, limit: 'stage' | 'record'): void;
  done(res: ServerResponse, result: unknown, state: SuperState): void;
}

/** The request ids a child holds open of one kind, safe to name outside a fence. */
function openRequestIds(child: string, permission: boolean): string[] {
  const chat = getChat(child);
  return pendingRequestIds(chat).filter((id) => {
    const p = pendingRequest(chat, id);
    return !!p && p.isPermission === permission && /^[A-Za-z0-9_.:-]{1,120}$/.test(id);
  });
}

const openRequestsNote = (noun: string, ids: string[]): string =>
  ids.length ? `its open ${noun}${ids.length > 1 ? 's are' : ' is'} ${ids.join(', ')}` : `it has no open ${noun}`;

/**
 * The request a Super named by either id its event line carries: the request id (`question=` /
 * `request=`) or the queue item's (`item=q-…`), which resolves to that item's request. An id that
 * is neither of this child's is refused by name, never as stale (field 2026-12-14: a queue id read
 * "not asking any more" while the child was asking, and a release sat blocked 50 minutes).
 */
function namedRequest(c: SuperCaller, child: string, given: string, permission: boolean, res: ServerResponse): string | null {
  const item = c.state.queue.find((q) => q.id === given && q.sessionId === child && (q.kind === 'question' || q.kind === 'permission'));
  if (item?.requestId) return item.requestId;
  if (pendingRequest(getChat(child), given) || c.state.queue.some((q) => q.sessionId === child && q.requestId === given)) return given;
  const noun = permission ? 'permission request' : 'question';
  refuse(res, 404, permission ? 'unknown_request' : 'unknown_question', `not a ${noun} id of this child; ${openRequestsNote(noun, openRequestIds(child, permission))}`);
  return null;
}

/**
 * Answer a child's AskUserQuestion with option labels and/or free text, as the window's card
 * does (the window first, the server itself when no window answers), then close every queue item
 * on that request. Refuses on `res` and returns null when it cannot; the caller says ok.
 */
async function answerChild(c: SuperCaller, child: string, requestId: string, choices: string[], text: string | undefined, res: ServerResponse): Promise<{ byServer: boolean } | null> {
  if (phoneHeld(child)) { refusePhoneHeld(res); return null; }
  const pq = pendingRequest(getChat(child), requestId);
  const asking = getChat(child)?.status === 'asking';
  // FAIL CLOSED (D7): only the plain question the registry names right now. A permission is
  // the owner's alone, whoever asks; anything else is stale.
  if (pq && pq.requestId === requestId && pq.isPermission) {
    refuse(res, 403, 'permission_refused', 'a permission request is not a question: a Bypass child\'s permission is answered with `dreamcontext super allow <child> <request> [--deny --why <text>]`; any other permission is the owner\'s alone');
    return null;
  }
  if (!asking || !pq || pq.requestId !== requestId || pq.isPermission || pq.toolName !== 'AskUserQuestion') {
    const open = openRequestIds(child, false).filter((id) => id !== requestId);
    refuse(res, 409, 'stale_request', `that child is not asking this question any more${open.length ? `; ${openRequestsNote('question', open)}` : ''}`);
    return null;
  }
  // A label the card does not offer is refused HERE, by name, before any window or the server's
  // fallback (field 2026-11-22: "Devam" for "Devam (önerilen)" came back as `no_window`, so the
  // Super read a delivery failure and went on to `super send`).
  const picks = pq.questions ? superAnswerPicks(pq.questions, choices, text) : null;
  if (picks && !picks.ok) {
    const labels = pq.questions!.map((q, i) => `${pq.questions!.length > 1 ? `question ${i + 1}: ` : ''}${q.options.map((o) => `"${o.label}"`).join(' | ')}`).join('; ');
    // The labels are the child's own text: fenced (D10), cut BEFORE the fence so it stays whole.
    refuse(res, 400, picks.error, `that answer does not fit the card; give the option label exactly as it reads, or --text for words of your own. The card's options: ${wrapUntrusted(vaultNameOf(c.who.contextRoot), labels.slice(0, 1500))}`);
    return null;
  }
  const r = await sendSuperCommand(c.token, 'answer', { child, requestId, choices, ...(text ? { text } : {}), deadline: windowDeadline() });
  // No window answered: the server answers the card itself, built as the window builds it.
  const byServer = serverDelivers(r, () => answerByServer(vaultNameOf(c.who.contextRoot), child, requestId, (req) => questionResponse(req, choices, text)));
  if (!r.ok && !byServer) { refuse(res, r.error === 'no_window' ? 409 : 200, r.error, 'the window did not answer the child'); return null; }
  await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
    for (const q of s.queue) if (q.sessionId === child && q.requestId === requestId && q.kind === 'question') q.state = 'done';
  });
  return { byServer };
}

export type SuperVerbHandler = (caller: SuperCaller, body: Record<string, unknown>, res: ServerResponse) => Promise<void>;

/**
 * Who may call an agent verb: a live window token whose chat is the vault's recorded super
 * session and runs in `super` mode. Sends the refusal itself; null = refused.
 */
export async function authorizeSuperAgent(req: IncomingMessage, res: ServerResponse): Promise<SuperCaller | null> {
  if (!isLoopback(req)) { sendError(res, 403, 'super_local_only', 'The Super Agent is only reachable from this machine.'); return null; }
  const token = await callerToken(req, res, 'only the Super Agent running in a dreamcontext chat can use these verbs (or that chat has ended)');
  if (!token) return null;
  const who = identityOf(token);
  if (!who || who.mode !== 'super') { sendError(res, 403, 'not_the_super_agent', 'only the project\'s Super Agent can use `dreamcontext super`'); return null; }
  // The record is the TOKEN's super (plan-r10 1): a member's Super reads and writes its own record
  // only, never main's or another member's. A member gone from the project is no super: 404.
  const superId = who.superId ?? 'main';
  const member = memberOfSuperId(superId);
  if (member !== null && !memberKnown(who.contextRoot, member)) {
    sendError(res, 404, 'unknown_member', `no AI Team member "${member}" in this project`);
    return null;
  }
  let state: SuperState;
  try {
    state = await readSuperState(who.contextRoot, superId, superSanitizeOpts());
  } catch (err) { storeRefusal(res, err); return null; }
  // `state.session` is the window's PIN id (plan gemini-esitlik D11), and so is the token's
  // `sessionId` (agent-chat.ts mints it with `chatRegistryId`, the pin): one rule for every tool. A
  // Claude Super's pin is its first conversation id; a Gemini Super's is its pane id, whose native
  // thread the bridge's tab map holds. This stays the only gate for every Super verb.
  if (!state.session || state.session !== who.sessionId) {
    sendError(res, 403, 'not_the_super_agent', member === null ? 'this chat is not the project\'s recorded Super Agent' : 'this chat is not that member\'s recorded Super');
    return null;
  }
  // The chat may be one an earlier server left working (window-keys.ts): whose turn it is in.
  recallOthersTurn(who.sessionId, [who.sessionId]);
  return { token, who, superId, state };
}

/**
 * A member's Super starts or resumes work only while the member is ready (on, the owner's,
 * approved): a member waiting for its approval card never spawns (review, Wave 2). False = refused.
 */
function requireMemberReady(c: Pick<SuperCaller, 'superId' | 'who'>, res: ServerResponse): boolean {
  // Absent means main, as everywhere a super id is optional.
  const member = memberOfSuperId(c.superId ?? 'main');
  if (member === null) return true;
  let state: string;
  try { state = memberCallState(c.who.contextRoot, member).state; } catch { state = 'missing'; }
  if (state === 'ready') return true;
  const why = state === 'needs-approval' ? "waiting for the owner's approval" : state === 'off' ? 'turned off' : 'not available';
  refuse(res, 409, 'member_not_ready', `AI Team member "${member}" is ${why}: nothing new starts until it is ready`, { state });
  return false;
}

/** A member slot this project has (an agent manifest, project or global): its record may exist. */
export function memberKnown(contextRoot: string, slug: string, home?: string): boolean {
  try { return memberCallState(contextRoot, slug, home).state !== 'missing'; } catch { return false; }
}

/**
 * A verb body that names a super (`superId`, plan-r10 1) must name the caller's own: 400 for a
 * malformed one, 403 for another super's (a member token never reaches main's record, nor main's
 * a member's). Sends the refusal; false = refused.
 */
export function callerOwnsSuper(c: Pick<SuperCaller, 'superId'>, body: Record<string, unknown>, res: ServerResponse): boolean {
  if (body.superId === undefined) return true;
  const named = parseSuperId(body.superId);
  if (named === null) { refuse(res, 400, 'invalid_args', 'superId is `main` or `m:<member slug>`'); return false; }
  if (named !== c.superId) { refuse(res, 403, 'not_your_super', 'a Super reads and writes only its own record'); return false; }
  return true;
}

/** A recorded child of the caller's vault, or the refusal sent. */
/** Own keys only: a caller-given id never reaches Object.prototype (`__proto__`, `constructor`). */
const hasChild = (state: SuperState, id: string): boolean =>
  !isReservedId(id) && Object.prototype.hasOwnProperty.call(state.children, id);

/**
 * `super read` through the neutral reader (plan gemini-esitlik D15): a child whose transcript is
 * not a Claude file. Its pane's tab map names its native thread; the reader takes that, else the
 * child's own id. Null when the reader finds nothing it may serve (S3: id, path, project checked).
 */
export function neutralChildRead(root: string, child: string, reply: boolean, o: { home?: string; bytes?: number } = {}): ReturnType<typeof renderNeutralRead> | null {
  const projectRoot = dirname(root);
  let linkedRoots: string[] = [];
  try { linkedRoots = resolveLinkedRepos(projectRoot, o.home).filter((r) => r.present && r.path).map((r) => r.path as string); } catch { linkedRoots = []; }
  let thread = '';
  try { thread = resolveAgentSession(root, child); } catch { thread = ''; }
  for (const id of [...new Set([thread, child].filter(Boolean))]) {
    let read: ReturnType<typeof readSession> = null;
    // S3 step 2: the same known secret values `history read` redacts (criterion 11).
    try { read = readSession(id, { projectRoot, linkedRoots, secrets: knownSecretValues(), ...(o.home ? { home: o.home } : {}) }); } catch { read = null; }
    if (read) return renderNeutralRead(read.text, { reply, ...(o.bytes ? { bytes: o.bytes } : {}) });
  }
  return null;
}

function childArg(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse): string | null {
  const child = str(b.child);
  if (!child || !SESSION_ID_RE.test(child) || !hasChild(c.state, child)) {
    const whose = child ? otherHolder(c, child) : null;
    if (whose) { refuse(res, 409, 'other_super', otherSuperText(whose)); return null; }
    refuse(res, 404, 'unknown_child', 'name one of your children (`dreamcontext super state` lists them)');
    return null;
  }
  return child;
}

function requireHandedOver(c: SuperCaller, res: ServerResponse): boolean {
  if (c.state.enabled) return true;
  refuse(res, 409, 'not_handed_over', 'the owner has taken the screen back; you wait until the next hand-over');
  return false;
}

/** A container ref, validated for its kind (D10: a web URL is https on another host). */
/** A container ref, validated for its kind against a record (the agent's `open` and the owner's
 *  `layout` both run it). */
export function refForState(state: SuperState, kind: ContainerKind, raw: unknown): { ref: string } | { error: string } {
  return refFor({ state } as SuperCaller, kind, raw);
}

function refFor(c: Pick<SuperCaller, 'state'>, kind: ContainerKind, raw: unknown): { ref: string } | { error: string } {
  const ref = typeof raw === 'string' ? raw.trim() : '';
  // The agenda is one card: its ref is implied (`super open agenda`).
  if (kind === 'agenda') return !ref || ref === AGENDA_REF ? { ref: AGENDA_REF } : { error: `the agenda is one card: open it with no ref (or "${AGENDA_REF}")` };
  if (!ref) return { error: 'ref is required' };
  switch (kind) {
    case 'chat':
      return hasChild(c.state, ref) ? { ref } : { error: 'a chat container shows one of your children: give its session id' };
    case 'browser':
      return hasChild(c.state, ref) ? { ref } : { error: 'a browser container shows one of your children\'s live browser: give its session id' };
    case 'team': {
      // Any job of a member opens THAT member's one card, which shows its current root (plan-r10 1b).
      const job = c.state.team.find((j) => j.id === ref);
      if (!job) return { error: 'a team container shows one of your AI Team jobs: give its job id (`super state` lists them)' };
      return { ref: memberRoot(c.state, job.member)?.id ?? job.id };
    }
    case 'web': {
      const w = validateSuperWebUrl(ref, ownedLoopbackPorts());
      return w.ok
        ? { ref: w.href }
        : { error: `a web container shows an https page, a dev server on localhost (never this app's own ports) or a project file (${w.reason})` };
    }
    case 'image':
    case 'pdf':
    case 'video': {
      // One path rule for every media card; the bytes come only through `/agent/file`, which
      // serves the project root and nothing outside it.
      const what = kind === 'image' ? 'an image' : kind === 'pdf' ? 'a PDF' : 'a video';
      if (ref.length > 1024 || ref.startsWith('/') || ref.includes('\\') || ref.split('/').some((s) => s === '..' || s === '' || s === '.')) {
        return { error: `${what} is a project-relative path with no ".." steps` };
      }
      if (kind === 'pdf') return PDF_EXT_RE.test(ref) ? { ref } : { error: 'a PDF is a .pdf file' };
      if (kind === 'video') return VIDEO_EXT_RE.test(ref) ? { ref } : { error: 'a video is a .mp4, .m4v, .mov or .webm file' };
      return IMAGE_EXT_RE.test(ref) ? { ref } : { error: 'an image is a .png, .jpg, .gif, .webp or .svg file' };
    }
    case 'whiteboard':
      // The window's own rule for a whiteboard's slug (`whiteboardPath` in SuperContainer.tsx).
      return /^[a-z0-9][a-z0-9-]{0,80}$/.test(ref) ? { ref } : { error: 'a whiteboard container names its slug (lowercase letters, digits and dashes)' };
    case 'board':
      // Any project-relative path (a `_dream_context/…` or `.hidden/…` one too, refused by the
      // slug rule until 2026-10-29), ending in a board extension.
      if (ref.length > 1024 || ref.startsWith('/') || ref.includes('\\') || ref.split('/').some((s) => s === '..' || s === '.' || s === '')) {
        return { error: 'a board container names a board file, project-relative (no ".." steps)' };
      }
      return BOARD_EXT_RE.test(ref) ? { ref } : { error: 'a board is a .excalidraw.md file (a dreamcontext whiteboard opens with `super open whiteboard <slug>`)' };
    case 'studio':
      // A Studio asset's slug (an image or a video in Studio): the card is its viewer.
      return /^[a-z0-9][a-z0-9-]{0,160}$/.test(ref) ? { ref } : { error: 'a studio card names a Studio asset slug (`dreamcontext studio list`)' };
    case 'task':
      // Any slug `tasks create` can write (task-slug.ts), not the generic 200-character ref.
      return TASK_SLUG_RE.test(ref) ? { ref } : { error: 'a task container names its slug (lowercase letters, digits and dashes)' };
    default:
      if (!SLUG_REF_RE.test(ref) || ref.split('/').some((s) => s === '..' || s === '.' || s === '')) return { error: `a ${kind} container names its slug` };
      return { ref };
  }
}

/**
 * A card's look from a verb: `shape` takes a size preset (small|medium|large|wide) or an old
 * shape (square|tall, recorded only); `size` is the same preset under its own name. Both given
 * and naming different sizes is refused rather than guessed.
 */
function shapeOrSize(b: Record<string, unknown>): { shape?: ContainerShape; size?: ContainerSize } | { error: string } {
  const all = [...CONTAINER_SIZES, ...CONTAINER_SHAPES].join(' | ');
  const raw = str(b.shape);
  const rawSize = str(b.size);
  let shape: ContainerShape | undefined;
  let size: ContainerSize | undefined;
  if (raw) {
    if ((CONTAINER_SHAPES as readonly string[]).includes(raw)) shape = raw as ContainerShape;
    else if ((CONTAINER_SIZES as readonly string[]).includes(raw)) size = raw as ContainerSize;
    else return { error: `shape must be one of ${all}` };
  }
  if (rawSize) {
    if (!(CONTAINER_SIZES as readonly string[]).includes(rawSize)) return { error: `size must be one of ${CONTAINER_SIZES.join(' | ')}` };
    if (size && size !== rawSize) return { error: '--shape and --size name different sizes; give one' };
    size = rawSize as ContainerSize;
  }
  return { ...(shape ? { shape } : {}), ...(size ? { size } : {}) };
}

function containerArg(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse): string | null {
  const id = str(b.container);
  if (!id || !c.state.containers.some((k) => k.id === id)) {
    refuse(res, 404, 'unknown_container', 'no such container (`dreamcontext super state` lists them)');
    return null;
  }
  return id;
}

/** Keys a verb adds to whatever its answer turns out to be (plan model-bilgisi C4: `rerouted`, `warning`). */
const replyExtra = new WeakMap<ServerResponse, Record<string, unknown>>();
const ok = (res: ServerResponse, result: unknown) => {
  const x = replyExtra.get(res);
  sendJson(res, 200, { ok: true, result: x && result && typeof result === 'object' && !Array.isArray(result) ? { ...result, ...x } : result });
};

/** A card or a group the record holds, by id (`super stack|float` take either). */
function targetArg(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse): { id: string; group: boolean } | null {
  const id = str(b.container);
  if (id && c.state.groups.some((g) => g.id === id)) return { id, group: true };
  if (id && c.state.containers.some((k) => k.id === id)) return { id, group: false };
  refuse(res, 404, 'unknown_container', 'no such card or group (`dreamcontext super state` lists them)');
  return null;
}

/** A new group's id: never a container id (those start with their kind). */
function newGroupId(): string {
  return `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * The 409 for a card that does not fit, naming WHICH limit refused it (owner 2026-10-23: a
 * "stage full" read as a lie on a half-empty screen). Two limits, both in `super state`'s
 * `cards`: the STAGE, at most MAX_FLOAT top-level floating items (a group is one, Others none;
 * a side-by-side or presented view draws the floating cards in Others but they still count), and
 * the RECORD, at most MAX_CONTAINERS cards of any place, after the oldest finished ones retired.
 */
function tooMany(res: ServerResponse, s: Pick<SuperState, 'containers' | 'groups'>, limit: 'stage' | 'record'): void {
  const counts = cardCounts(s);
  const freeFloat = Math.max(0, MAX_FLOAT - counts.floating);
  const freeTotal = Math.max(0, MAX_CONTAINERS - counts.total);
  refuse(res, 409, 'too_many_containers',
    limit === 'record'
      ? `${RECORD_FULL_MESSAGE}. \`super close\` a card the owner no longer needs, then open again`
      : `the stage is full: ${counts.floating} of ${MAX_FLOAT} floating cards or groups (a group counts once, Others not at all; `
        + 'in a side-by-side or presented view the floating cards are drawn in Others and still count). '
        + '`super stack` finished or idle ones into Others first (never close a card to make room)',
    { limit, ...counts, freeFloat, freeTotal });
}

/** The agent's door: `too_many_containers` spells out the limit, a success is the plain result. */
const AGENT_DOOR: OpenDoor = { full: tooMany, done: (res, result) => ok(res, result) };

/**
 * The owner's 409 for a card that does not fit: one code per limit, because `RequestError` carries
 * no `limit` to the window, and the window words the reason itself (in his language).
 */
function ownerTooMany(res: ServerResponse, s: Pick<SuperState, 'containers' | 'groups'>, limit: 'stage' | 'record'): void {
  const counts = cardCounts(s);
  if (limit === 'record') { refuse(res, 409, 'record_full', RECORD_FULL_MESSAGE, { limit, ...counts }); return; }
  refuse(res, 409, 'stage_full', `the stage is full: ${counts.floating} of ${MAX_FLOAT} floating cards or groups`, { limit, ...counts });
}

/** The owner's window applies the state in the answer: his request may have no socket to push on. */
const ownerDoor = (contextRoot: string): OpenDoor => ({
  full: ownerTooMany,
  done: (res, result, state) => sendJson(res, 200, { ok: true, result, state: superStateView(contextRoot, state) }),
});

/** A Studio asset the vault really has (`super open studio <slug>`, owner 9 Dec #4). */
function studioAssetExists(contextRoot: string, slug: string): boolean {
  try { return !!readAsset(contextRoot, slug); } catch { return false; }
}

/** An insight the vault really has (a card naming none would draw an empty tile). */
function insightExists(contextRoot: string, slug: string): boolean {
  try { return existsSync(insightPath(contextRoot, slug)); } catch { return false; }
}

/** A regular file under the project root (what `/agent/file` serves a board card from). */
function projectFileExists(projectRoot: string, rel: string): boolean {
  try { return statSync(join(projectRoot, rel)).isFile(); } catch { return false; }
}

/**
 * A picture, PDF or clip card draws a file that must be there (field 2026-11-15: four `--present`
 * cards over paths that lived only in a child's worktree, each reading "isn't there any more").
 * Null when the project holds it as a real file inside its root (a symlink must resolve inside,
 * as `/agent/file` serves); else the refusal text, which names the path and, when a live child's
 * worktree has the same relative path, says where it is.
 */
function missingMediaMessage(c: Pick<SuperCaller, 'state'>, projectRoot: string, rel: string): string | null {
  const real = (p: string): string | null => { try { return realpathSync(p); } catch { return null; } };
  const root = real(projectRoot);
  const target = real(join(projectRoot, rel));
  if (root && target && (target === root || target.startsWith(root + sep))) {
    try { if (statSync(target).isFile()) return null; } catch { /* falls to the message */ }
  }
  const within = !!target && !!root && target.startsWith(root + sep);
  if (target && !within) return `${rel} resolves outside this project (a symlink): copy the file under _dream_context/tmp/ and open that copy`;
  const isFile = (p: string): boolean => { try { return statSync(p).isFile(); } catch { return false; } };
  const found = Object.values(c.state.children ?? {}).filter((ch) => ch.worktree && isFile(join(ch.worktree, rel)));
  const where = found.length
    ? `; found in ${found.map((ch) => `${ch.brief ? `${ch.brief} (${ch.sessionId})` : ch.sessionId}'s worktree`).join(' and ')}: copy it under _dream_context/tmp/ first, then open the copy`
    : '';
  return `no file ${rel} in this project: a picture, PDF or video card draws an existing file, project-relative${where}`;
}

/** A whiteboard the vault really has: its card reads `whiteboards/<slug>/<slug>.excalidraw.md`,
 *  and a slug naming none drew "couldn't be read" with no way to tell why (owner 2026-10-27). */
function whiteboardExists(contextRoot: string, slug: string): boolean {
  try { resolveWhiteboardPath(contextRoot, slug); return true; } catch { return false; }
}

/** The refusal for a missing board names the ones that exist, so the next try can be right. */
function unknownWhiteboardMessage(contextRoot: string, slug: string): string {
  const have = listWhiteboards(contextRoot).map((w) => w.slug);
  const shown = have.slice(0, 12).join(', ') + (have.length > 12 ? `, … (${have.length})` : '');
  return `no whiteboard named ${slug} in this project${have.length ? ` (it has: ${shown})` : ' (it has none)'}; `
    + 'create it first (`dreamcontext whiteboard create "<name>"`) or open it once its board is written';
}

/** `delegate` calls in flight per SUPER live in lib/super/delegating.ts (the chat spawn reads them
 *  to mark a member's first child before its record lands). */

/** The vault-wide live count the ceiling reads (every super record of the vault); tests swap it. */
let readVaultLive: (root: string) => Promise<number> = (root) => vaultLiveChildren(root, Date.now(), superSanitizeOpts());
export function setVaultLiveForTest(fn: ((root: string) => Promise<number>) | null): void {
  readVaultLive = fn ?? ((root) => vaultLiveChildren(root, Date.now(), superSanitizeOpts()));
}


/** K10: a delegated child pins the dev server it starts, so its site card opens by itself (S1). */
export const DEV_SERVER_LINE = 'If you start a dev server, pin its url (a `dream-view` pin) so the owner sees the site.';

/**
 * Per child: today's minutes its worktree spent queued for and running checks (plan C6), read
 * from the repo's shared run ledger, each ledger read once. null when it cannot be read.
 */
function childTestMinutes(now: number): (worktree: string, branch?: string) => TestMinutes | null {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const ledgers = new Map<string, LedgerRow[]>();
  return (worktree, branch) => {
    try {
      if (!existsSync(worktree)) return null;
      const path = ledgerPath(worktree);
      let rows = ledgers.get(path);
      if (!rows) { rows = readLedger(path); ledgers.set(path, rows); }
      return testMinutesToday(rows, { toplevel: realPath(worktree), ...(branch ? { branch } : {}) }, day.getTime(), now);
    } catch {
      return null;
    }
  };
}

/** What a child hears when the owner asks for full verification of a fast job. */
export const FULL_VERIFY_MESSAGE = 'Your worktree\'s lane was raised to full (the owner asked for full verification, tam doğrula, or you asked your Super after the fast lane refused a step). Your worktree\'s lane is full now: take the same diff through the whole chain (dreamcontext builder lane, then the review it names and the project\'s own QA), fix what it finds, and report.';

/**
 * Make a child's worktree lane full (`update --full`, `resume --full`, plan sirket-yavaslik D4b):
 * only ever up, written from the repo side. null = done; otherwise why not, and the child hears
 * nothing.
 */
async function raiseToFull(c: SuperCaller, child: string): Promise<{ error: string; message: string } | null> {
  const ch = c.state.children[child];
  const root = c.who.contextRoot;
  if (!ch?.worktree) return { error: 'no_worktree', message: 'that child has no worktree of its own, so there is no lane to raise; delegate the full check as a new job' };
  if (!existsSync(ch.worktree)) return { error: 'no_worktree', message: `that child's worktree ${ch.worktree} is gone; delegate the full check as a new job` };
  const repo = await repoOfWorktree(dirname(root), ch.worktree);
  if (!repo) return { error: 'no_worktree', message: `${ch.worktree} is not a worktree of a linked repo any more` };
  try {
    raiseLaneIntentToFull(repo.path, ch.worktree, { superId: c.superId, child, contextRoot: root });
  } catch (err) {
    return { error: 'lane_not_written', message: `the lane could not be written: ${(err as Error).message.slice(0, 200)}` };
  }
  return null;
}

/**
 * What a child is told before its job (plan sirket-yavaslik D10): the ops card as data, and the
 * lane its worktree records. The line is for the child to read; the code reads only the file in
 * the worktree's git folder. Empty when there is neither.
 */
export function childFacts(root: string, worktree: string | undefined, lane: 'fast' | 'full' | undefined): string {
  let block: string | null = null;
  let boardLine: string | null = null;
  try {
    const card = readOpsCard(root, worktree ? { worktree } : {});
    block = opsBlock(card);
    // D2: after the end marker, outside the block's cut; only when the card names a board.
    boardLine = boardFactLine(card);
  } catch { block = null; }
  const laneLine = lane === 'fast'
    ? 'Lane: fast (a look or copy change; `dreamcontext builder lane` confirms it from the diff, money never takes it). If it refuses a browser or verify step, ask your Super for the full lane (it runs `super update <you> --full`); never send the owner a run card for it.'
    : lane === 'full' ? 'Lane: full (the owner asked for full verification).' : null;
  const parts = [block, boardLine, laneLine].filter((x): x is string => !!x);
  return parts.length ? `${parts.join('\n\n')}\n\n` : '';
}

export function worktreePreamble(w: Pick<CreatedWorktree, 'path' | 'branch' | 'repo'>, outward?: OutwardGrant): string {
  const merge = outward && !isRuleGrant(outward) && !!outward.merge;
  return `You work in your own git worktree: ${w.path} (branch ${w.branch}, repo ${w.repo}). `
    + 'cd there first, then work and commit only there; if that folder is missing, do no work anywhere else: say so and stop. '
    + (merge ? 'Never merge locally; merge only as the next line says.'
      : outward ? 'Never merge into another branch; push only as the next line says.' : 'Never push and never merge into another branch.');
}

/** The ops card's staging host (S2 b), or null. */
function stagingHostOf(root: string): string | null {
  try { const u = readOpsCard(root)?.staging_url; return u ? new URL(u).host : null; } catch { return null; }
}

/** His standing rule `id`, only when its status is exactly `active` (S1): its quoted words, or null. */
export function activeRuleWords(root: string, id: string): string | null {
  if (!RULE_ID_RE.test(id)) return null;
  try {
    const found = locateRule(root, id);
    if (!found || found.view.status !== 'active' || found.view.moved_to) return null;
    const said = found.view.sayings.map((x) => x.text).filter((t): t is string => typeof t === 'string' && t.trim() !== '');
    const words = said.join(' / ').trim();
    if (!words) return null;
    return words.length > MAX_OUTWARD ? `${words.slice(0, MAX_OUTWARD - 1)}…` : words;
  } catch { return null; }
}

/** C7: a `rule` grant is checked again when its child starts; a rule no longer active grants nothing. */
function liveGrant(root: string, o: OutwardGrant | undefined): { grant?: OutwardGrant; gone?: true } {
  if (!o) return {};
  if (!isRuleGrant(o)) return { grant: o };
  const words = activeRuleWords(root, o.rule);
  return words !== null && ruleCovers(o.step, words, stagingHostOf(root)).ok ? { grant: o } : { gone: true };
}

/** `--outward "<step>"` (on `delegate` and `pool add`): refused unless it names a message of HIS
 *  (`origin`, his turn's or `--origin`) the record holds (a ref from a child, a page or a guess is
 *  no word of his). Checked once, here; the grant then lives with its job (outward.ts). Absent =
 *  no grant; present but empty, several lines or too long = refused, never read as none. */
function outwardGrant(c: SuperCaller, b: Record<string, unknown>, ref: string | undefined): { grant?: OutwardGrant; claim?: GrantClaim } | { error: string; message: string } {
  if (b.outward === undefined || b.outward === null) {
    if (b.rule !== undefined && b.rule !== null) return { error: 'invalid_args', message: '--rule goes with --outward "<step>": the staging step his standing rule covers' };
    if (b.card !== undefined && b.card !== null) return { error: 'invalid_args', message: '--card goes with --outward "<the exact command the card showed>": without it the job would start with no grant' };
    return {};
  }
  if (typeof b.outward !== 'string' || /[\r\n]/.test(b.outward) || !oneLine(b.outward)) return { error: 'invalid_args', message: '--outward is one non-empty line: the push, PR or deploy his message named' };
  const step = oneLine(b.outward);
  if (step.length > MAX_OUTWARD) return { error: 'invalid_args', message: `--outward is at most ${MAX_OUTWARD} characters: the step alone, the job goes in the prompt` };
  const why = 'a push, PR or deploy is the owner\'s word only: ';
  // K4: a step card he approved (`super ask --approve`): his recorded answer on it grants exactly its command.
  if (b.card !== undefined && b.card !== null) {
    if (!stepCardOn()) return { error: 'beta_only', message: STEP_CARD_BETA_ONLY };
    if (b.rule !== undefined && b.rule !== null) return { error: 'invalid_args', message: '--card and --rule are two sources: give one' };
    const id = typeof b.card === 'string' ? b.card.trim() : '';
    if (!QUEUE_ID_RE.test(id)) return { error: 'invalid_args', message: '--card <id> names your step card (the item `super ask --approve` answered)' };
    const r = cardGrant(c.state, id, step);
    return 'error' in r ? r : { grant: r.grant, claim: { kind: 'card', id } };
  }
  // K4: a member's child, given the step its request carries (`team ask --outward`): exactly that
  // step, to ONE child (the claim is taken when the job is recorded).
  if (c.superId !== 'main' && typeof b.for === 'string' && b.rule === undefined) {
    const reqItem = c.state.queue.find((q) => q.id === b.for && q.kind === 'request' && q.state !== 'done');
    if (reqItem?.outward && reqItem.outward.step === step) {
      if (reqItem.outwardUsed !== undefined) return { error: 'outward_needs_owner', message: CLAIM_TAKEN };
      return { grant: reqItem.outward, claim: { kind: 'request', id: reqItem.id } };
    }
  }
  // D5: one of his ACTIVE standing rules covers a staging step (S1, S2): never a merge, never prod.
  if (b.rule !== undefined && b.rule !== null) {
    const id = typeof b.rule === 'string' ? b.rule.trim() : '';
    if (!RULE_ID_RE.test(id)) return { error: 'invalid_args', message: '--rule <id> names one of his rules (`dreamcontext learned list`)' };
    const words = activeRuleWords(c.who.contextRoot, id);
    if (words === null) return { error: 'outward_needs_owner', message: `${why}rule ${id} is not one of his active standing rules; give --origin <ref> of HIS message that named it, or \`super ask\` him` };
    const v = ruleCovers(step, words, stagingHostOf(c.who.contextRoot));
    if (!v.ok) return { error: v.error, message: v.message };
    return { grant: { source: 'rule', step, rule: id, words } };
  }
  if (!ref) return { error: 'outward_needs_owner', message: `${why}give --origin <ref> of HIS message that named it, or --rule <id> of his active standing rule for a staging step; no message of his asked for it: \`super ask\` him first` };
  const words = ownerMessageGist(c.state, ref);
  const thisTurn = ownersTurn(c) && !!c.state.session && superOwnerMsgRef(c.state.session) === ref;
  // Somebody else's channel request has a ref too: it is never his word (izin-varsayilan).
  if (words === null && (c.state.owed?.some((d) => d.others && (d.ref === ref || d.parts?.includes(ref))) || (thisTurn && othersTurn(c)))) {
    return { error: 'outward_needs_owner', message: `${why}ref ${ref} is somebody else's request: \`super ask --approve "<command>"\` him` };
  }
  if (words === null && !thisTurn) return { error: 'outward_needs_owner', message: `${why}no message of his has ref ${ref}; name the one that asked for it, or \`super ask\` him` };
  // D13: a merge only in the one shape and only when his words name merging.
  const v = messageCovers(step, words ?? (thisTurn && c.state.session ? superOwnerMsgWords(c.state.session) : null));
  if (!v.ok) return { error: v.error, message: v.message };
  return { grant: { step, ref, ...(words ? { words } : {}), ...(v.merge ? { merge: v.merge } : {}) } };
}

const CLAIM_TAKEN = 'that approval already went to a job: one card (or one request), one step; ask him again for another';

/** Take a grant's step card (or a member request's step) for ONE job, inside the record's locked
 *  write, so two calls at once never both pass (K4). The stamp, or null when already taken. */
async function takeClaim(root: string, superId: SuperId, claim: GrantClaim | undefined): Promise<number | null | undefined> {
  if (!claim) return undefined;
  let stamp: number | null = null;
  await writeSuper(root, superId, (s) => { stamp = claimStep(s, claim); });
  return stamp;
}

/** A job refused after it took the claim, with no record carrying the grant: the claim goes back. */
async function giveBackClaim(root: string, superId: SuperId, claim: GrantClaim | undefined, stamp: number | null | undefined): Promise<void> {
  if (!claim || typeof stamp !== 'number') return;
  await writeSuper(root, superId, (s) => releaseStep(s, claim, stamp));
}

/** What a view shows of a grant: its source and limits, the step fenced (never his words). */
function outwardView(vault: string, o: OutwardGrant): Record<string, unknown> {
  if (isCardGrant(o)) return { source: 'card', card: o.card, by: o.by, step: wrapUntrusted(vault, o.step), ...(o.merge ? { merge: o.merge } : {}) };
  return isRuleGrant(o)
    ? { source: 'rule', rule: o.rule, step: wrapUntrusted(vault, o.step) }
    : { source: 'msg', ref: o.ref, step: wrapUntrusted(vault, o.step), ...(o.merge ? { merge: o.merge } : {}) };
}

/** `super state`'s MCP part: the names `delegate --mcp` can grant, and among them the ones that
 *  need the owner's sign-in (`mcpSignIn`, from the accounts' last live readings): a child given
 *  one cannot use it, so that job waits on the owner, never on another delegate. */
function mcpRows(root: string): { mcpServers: string[]; mcpConnectors?: Array<{ name: string; connector: string; accounts?: string[] }>; mcpConnectorsDo?: string; mcpSignIn?: string[]; mcpSignInDo?: string } {
  const { local, connectors, read } = knownChildMcp(dirname(root));
  const names = [...local.keys(), ...connectors.keys()];
  let signIn: string[] = [];
  try { signIn = childMcpNeedingSignIn(names, connectors, readStatusCache()); } catch { /* names only */ }
  // A connector is the Claude ACCOUNT's: named with the accounts known to have it whenever a
  // configured account is not (its list lacks it, or was never read), so a child on another
  // account is never promised it (owner 2026-11-14).
  let roster: string[] = [];
  try { roster = listClaudeAccounts().map((a) => a.id); } catch { /* the recorded accounts */ }
  if (!roster.length) roster = ['default'];
  const rows = [...connectors.values()].map((c) => {
    const on = roster.filter((id) => connectorOnAccount(c, id, read) === 'yes');
    return { name: c.alias, connector: c.name, ...(on.length < roster.length ? { accounts: on } : {}) };
  });
  return {
    mcpServers: names,
    ...(rows.length ? {
      mcpConnectors: rows,
      mcpConnectorsDo: 'claude.ai connectors of the owner\'s Claude account: a Claude child has them already; name one a job depends on by its short name (`--mcp notion`); Claude children only (a Codex or Antigravity child cannot have them), and only on an account that has it (`accounts`, when not every account does)',
    } : {}),
    ...(signIn.length ? { mcpSignIn: signIn, mcpSignInDo: 'only the owner can sign these in: tell him once (Settings → MCP → Connect, or claude.ai for a connector), and hold the job until he has' } : {}),
  };
}

/** `--mcp`: every name must be one of the user's MCP servers for this project (D14). The 400
 *  names the known ones so the agent can fix its call; names only, never a config. */
function mcpRefused(root: string, job: Job, res: ServerResponse): boolean {
  if (!job.mcp?.length) return false;
  const { all: known, local, connectors } = knownChildMcp(dirname(root));
  // A claude.ai connector belongs to the Claude account: said, never dropped in silence.
  const claudeOnly = job.tool ? job.mcp.filter((n) => connectors.has(n) && !local.has(n)) : [];
  if (claudeOnly.length) {
    const one = claudeOnly.length === 1;
    refuse(res, 400, 'claude_only_mcp', `${claudeOnly.join(', ')} ${one ? 'is a claude.ai connector' : 'are claude.ai connectors'}: only a Claude child can use ${one ? 'it' : 'them'}, not ${getAdapter(job.tool)?.label ?? job.tool}. Delegate this job without --tool, or without ${one ? 'it' : 'them'}`);
    return true;
  }
  const missing = unknownMcpNames(job.mcp, known);
  if (!missing.length) return false;
  refuse(res, 400, 'unknown_mcp', `no MCP server named ${missing.join(', ')}; this project has: ${[...known.keys()].join(', ') || 'none'}`, { known: [...known.keys()] });
  return true;
}

/** The stage's own tidying (tidy.ts) reads and writes the record the way every verb does. */
const TIDY_IO: TidyIo = {
  read: (root) => readSuperState(root, superSanitizeOpts()),
  write: (root, fn) => writeSuper(root, fn),
  retire: { live: (root, sid) => retireLive(root, sid), end: (root, sids) => retireChildren(root, sids) },
  // D14: the ended-child janitor, hourly per vault (never on the first tick: start-up just ran it).
  janitor: (root) => sweepEnded({ root: superWorktreeRoot(), contextRoot: root, trigger: 'hourly' }),
};

/**
 * Leftovers clean themselves (auto-clean.ts): the full sweep and the branch prune, hourly and at
 * once on low space, with no button. Every vault's live chats hold their worktrees and branches.
 */
export function startSuperAutoClean(): void {
  startAutoClean(() => {
    const roots = listAllVaults().map((v) => join(v.path, '_dream_context')).filter((r) => existsSync(r));
    const liveWorktrees = new Map<string, string>();
    const liveChildren = new Map<string, string>();
    return {
      installedSha: runningStamp()?.sha ?? null,
      liveWorktrees, liveChildren,
      contextRoot: async () => {
        for (const r of roots) {
          try {
            const st = await readSuperState(r, superSanitizeOpts());
            for (const [sid, ch] of Object.entries(st.children)) {
              if (!isLiveChat(sid)) continue;
              liveChildren.set(sid, `child ${sid} runs right now`);
              if (ch.worktree) liveWorktrees.set(ch.worktree, `child ${sid} runs right now`);
            }
          } catch { /* no Super record in that vault */ }
        }
        return roots[0] ?? null;
      },
    };
  });
}

/** The super's last `open image|pdf|video`, per vault and kind (image-group.ts): the next one of
 *  that kind within the window joins its group. In memory: a restart only ends a chain. */
const imageChains = new Map<string, ImageChain>();
/** One chain per vault and media kind (`open` below); a question's pictures follow the picture one. */
const imageChainKey = (root: string): string => `${root}\0image`;

/** The file seam the picture-question check reads through (tests swap it). */
let askShowFs: SrcFs = NODE_SRC_FS;
export function setAskShowFsForTest(fs: SrcFs | null): void { askShowFs = fs ?? NODE_SRC_FS; }

/**
 * A picture question's cards, read before its write (task a-picture-question…, D1): `--show`
 * named cards (any but the agenda), else the option previews' project pictures, nothing else
 * (owner 2026-11-17: no time guess). `off` = `--no-show`. Null: refused (the answer is sent).
 */
interface AskShowPrep {
  off: boolean;
  show: string[];
  previews: { ref: string; label: string }[];
  skipped: string[];
  aspects: Map<string, number | undefined>;
}
async function prepareAskShow(
  c: SuperCaller, b: Record<string, unknown>, res: ServerResponse, images: readonly PreviewImage[], base: string, child?: string,
): Promise<AskShowPrep | null> {
  const none: AskShowPrep = { off: true, show: [], previews: [], skipped: [], aspects: new Map() };
  if (b.noShow === true) return none;
  const project = dirname(c.who.contextRoot);
  let show: string[] = [];
  if (b.show !== undefined) {
    const raw = Array.isArray(b.show) ? b.show : [];
    if (!raw.length || raw.length > MAX_ASK_PICTURES || raw.some((x) => typeof x !== 'string')) {
      refuse(res, 400, 'invalid_args', `--show names 1-${MAX_ASK_PICTURES} cards`);
      return null;
    }
    show = [...new Set(raw as string[])];
    for (const id of show) {
      const k = c.state.containers.find((x) => x.id === id);
      if (!k) { refuse(res, 404, 'unknown_container', `no such container: ${id} (\`dreamcontext super state\` lists them)`); return null; }
      if (k.kind === 'agenda') { refuse(res, 400, 'invalid_args', 'the agenda is never shown for a question'); return null; }
    }
  }
  const { found, skipped } = show.length ? { found: [], skipped: [] } : await resolvePreviewImages(project, base, images, askShowFs);
  // Every picture the question shows, its shape read now (image-aspect.ts). Only what the
  // question names (--show, its option previews): no time guess (owner 2026-11-17).
  const refs = [
    ...found.map((f) => f.ref),
    ...c.state.containers.filter((k) => k.kind === 'image' && show.includes(k.id)).map((k) => k.ref),
  ];
  const aspects = refs.length ? await imageAspects(project, refs) : new Map<string, number | undefined>();
  // A tidy pass racing the write never moves what the question is about to show.
  touchCards(c.who.contextRoot, show);
  return { off: false, show, previews: found, skipped, aspects };
}

/** Inside the question's write: open or pick its cards and record them (ask-show.ts). */
function applyAskShow(
  s: SuperState, item: string, prep: AskShowPrep, root: string, now: number, child?: string,
): { ids: string[]; via: AskShow['via']; opened: string[]; fresh: string[]; cut: number; chain: ImageChain | null } | null {
  if (prep.off) return null;
  const inOthers = (id: string) => {
    const k = s.containers.find((x) => x.id === id);
    return !!k && k.kind === 'image' && (k.place === 'others' || s.groups.some((g) => g.cards.includes(id) && g.place === 'others'));
  };
  // Only the cards the question itself names are its own (owner 2026-11-17: "eski alakasız bir
  // sunum dosyası yanda açılıyor"): `--show`, else its option previews. No fallback on pictures
  // opened in the last minutes: those may be another job's.
  let ids: string[];
  let via: AskShow['via'];
  let opened: string[] = [];
  let cut = 0;
  let chain: ImageChain | null = null;
  let fresh: string[];
  if (prep.show.length) {
    via = 'show';
    ids = prep.show.filter((id) => s.containers.some((k) => k.id === id && k.kind !== 'agenda'));
    // What this write brings back from Others reaches the phone once (an `open` already sent
    // the rest); every named picture goes back with the question (putBack keeps the owner's).
    fresh = ids.filter(inOthers);
    opened = ids;
  } else if (prep.previews.length) {
    via = 'preview';
    const r = openImageCards(s, prep.previews.map((p) => ({ ref: p.ref, ...(p.label ? { title: p.label } : {}), aspect: prep.aspects.get(p.ref) })),
      { ...(child ? { forChild: child } : {}), now, chain: imageChains.get(imageChainKey(root)) });
    ids = r.ids; opened = r.made; cut = r.cut; chain = r.chain;
    fresh = [...opened];
  } else {
    return { ids: [], via: 'show', opened: [], fresh: [], cut: 0, chain: null };
  }
  for (const k of s.containers) if (ids.includes(k.id)) setAspect(k, prep.aspects);
  if (ids.length) recordAskShow(s, item, ids, opened, via);
  return { ids, via, opened, fresh, cut, chain };
}

/** The cards a question named with `--show` that are there to be READ (`isReadKind`): the
 *  report cards its card points at. Pictures stay the picture question's own presentation. */
function readCardsOf(s: SuperState, shown: ReturnType<typeof applyAskShow>): string[] {
  if (!shown || shown.via !== 'show') return [];
  return shown.ids.filter((id) => s.containers.some((k) => k.id === id && isReadKind(k.kind))).slice(0, MAX_ASK_READS);
}

/** What the agent is told when the owner's own current arrangement kept a question's cards off
 *  his screen (types.ts ownerViewHeld): plainly, so it never claims they are in front of him. */
export const OWNER_KEPT_NOTE = 'NOT on his screen: the owner arranged his stage himself a moment ago, so it stays. Do not say it is on screen; tell him where it is (the card\'s title, on the stage or in Others) so he can open it.';
/** A present that kept the owner's layout for the same cards: they ARE shown, in his layout. */
export const OWNER_LAYOUT_NOTE = 'Shown, in the layout the owner picked for these same cards (his layout stays).';
/** A presentation that joined the queue behind the one the owner is looking at (task
 *  super-sahnesinde-sunum-sirasi, AC1): it is NOT on his screen yet. */
export function queuedNote(at: number, of: number, phone = false): string {
  // The owner reads this chat on his phone right now (owner 2026-12-12, "mobilde panonun açık
  // olmadığını unutmamak lazım"): the Mac's queue means nothing to him there, so it is not named.
  if (phone) return 'He is reading this chat on his phone now: the pictures show under your answer there as real previews, one tap opens them full screen. Say they are under this answer (e.g. "cevabın altında, dokununca tam ekran açılır"). Never mention a queue, waiting, or the Mac\'s screen.';
  return `In the Mac stage's presentation queue (${at}/${of}): the Mac keeps the presentation he is looking at, so it is NOT on the Mac's screen yet. Under your answer its pictures already show (on his phone as real previews, one tap opens them full screen). Say they are under this answer; on the Mac they come up when he moves on. Never say they are on screen.`;
}
/**
 * Where a page `super open` put is for the owner, and what the Super may say about it (owner
 * 2026-12-06: the Super said "rapor ekranında açık" while his panel still showed the tab he had
 * opened). His window keeps a tab he picked himself, so even a page put side by side may wait
 * beside it, with a dot: the server never knows it is in front of him, and never says so.
 */
export function pageWhere(view: SuperView, card: string, waits: { at: number; of: number } | null, phone = false): Record<string, unknown> {
  // On his phone the page is a card under the answer, whatever the Mac's panel shows.
  if (phone) return { tab: viewCards(view).includes(card) ? 'side' : 'waiting', note: 'He is reading this chat on his phone now: the page is a card under your answer there, one tap opens it. Say that (e.g. "cevabın altında, dokununca açılır"). Never mention a tab, a queue or the Mac\'s screen.' };
  if (viewCards(view).includes(card)) {
    return { tab: 'side', note: 'Opened as its own tab on his side panel. If he is on a tab he picked himself, it waits beside it with a dot; one click opens it, and so does the chip under your answer. Say it is in a tab beside his (e.g. "yanda kendi sekmesinde, bir tıkla açılır"), never that it is open in front of him.' };
  }
  return { tab: 'waiting', ...(waits ? { at: waits.at, of: waits.of } : {}), note: 'NOT on his screen: what he looks at stays. It waits as its own tab beside his, with a dot; one click opens it, and so does the chip under your answer. Say exactly that, never that it is open.' };
}

/** The reply's `presented` part for a present that waits (`queued`), or nothing when shown.
 *  `cards`: what waits, named, since the reply's view is the presentation still on screen (the
 *  chat's turn record reads them, dashboard turnCards.ts, to scroll to this answer on its step). */
function queuedPart(r: { shown: boolean; at: number; of: number }, cards?: readonly string[], phone = false): Record<string, unknown> {
  return r.shown ? {} : { queued: { at: r.at, of: r.of, ...(cards?.length ? { cards: [...cards] } : {}), note: queuedNote(r.at, r.of, phone) } };
}

/** A phone (or another remote screen) watches this Super Agent's chat right now: its mirrors. */
function phoneWatching(state: SuperState): boolean {
  if (!state.session) return false;
  return (findLiveChat(state.session)?.mirrorCount?.() ?? 0) > 0;
}

/** Every top-level key a `super present` reply may carry: its view, the owner's kept layout and
 *  its note, the queue it joined, and where the push went (reportWindow). The chat's turn record
 *  MIRRORS it (dashboard turnCards.ts PRESENT_REPLY_KEYS, drift-tested): a key added here and not
 *  there makes every such answer lose its cards. */
export const PRESENT_REPLY_KEYS = ['view', 'kept', 'note', 'queued', 'window', 'windowNote'] as const;

/** A picture question whose pictures wait in the presentation queue: where, and the note. */
function queuedAskPart(state: SuperState, item: string): Record<string, unknown> {
  const q = state.presentQueue;
  const i = (q?.items ?? []).findIndex((x) => x.ask === item);
  if (!q || i < 0) return {};
  return { queued: { at: q.seen + i + 1, of: q.seen + q.items.length }, note: queuedNote(q.seen + i + 1, q.seen + q.items.length, phoneWatching(state)) };
}

/** After the write: the picture chain, the phone's strip, and what the agent is told (D9). */
function finishAskShow(
  c: SuperCaller, state: SuperState, item: string, prep: AskShowPrep, r: ReturnType<typeof applyAskShow>,
): Record<string, unknown> {
  // A repeat `queue ask --no-show` leaves an earlier entry of the item as it was: say its state.
  if (prep.off) return askShowState(state, item) === 'none' ? { cards: [], state: 'none', reason: 'no_show' } : { cards: state.askShows?.find((e) => e.item === item)?.cards ?? [], state: askShowState(state, item) };
  if (r?.chain) imageChains.set(imageChainKey(c.who.contextRoot), r.chain);
  // New pictures reach a phone watching this Super Agent once, as `open` sends them (D7).
  const fresh = (r?.fresh ?? []).map((id) => state.containers.find((k) => k.id === id)).filter((k): k is SuperState['containers'][number] => !!k && k.kind === 'image');
  if (fresh.length && state.session) {
    const frame = stageMediaFrame(fresh.map((k) => ({ ref: k.ref, ...(k.title ? { title: k.title } : {}) })));
    if (frame) findLiveChat(state.session)?.mirrorFrame?.(frame);
  }
  const st = askShowState(state, item);
  return {
    cards: r?.ids ?? [], ...(r?.ids.length ? { via: r.via } : {}), state: st,
    ...(st === 'skipped' ? { reason: 'owner_layout', note: OWNER_KEPT_NOTE } : {}),
    ...(st === 'queued' ? queuedAskPart(state, item) : {}),
    ...(r?.cut ? { cut: r.cut } : {}),
    ...(prep.skipped.length ? { skipped: prep.skipped } : {}),
  };
}

/** D6 (C4): an open question's content key, from the card it stored (every `super ask` stores its spec). */
/** Case and spacing folded, for the D6 twin checks of `queue ask` and `team ask`. */
const foldCard = (t: string): string => t.toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim();

function openAskKey(q: Pick<SuperQueueItem, 'ask' | 'ownerText'>): string | null {
  return q.ask ? cardKey(q.ask) : null;
}

/** Pool rows a `delegate --from` is starting right now, per vault: a second claim is refused. */
const claims = new Map<string, Set<string>>();

/** A task link names a real task: `state/<slug>.md`, a plain file (a symlink refused). */
async function taskFileOk(contextRoot: string, slug: string): Promise<boolean> {
  if (!TASK_SLUG_RE.test(slug)) return false;
  try {
    const st = await fsp.lstat(join(contextRoot, 'state', `${slug}.md`));
    return st.isFile() && !st.isSymbolicLink();
  } catch { return false; }
}

const newPoolId = () => `p-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;

/**
 * Keep a job in the pool (plan r4 D9): the same prompt is pooled once (the row is reused), a
 * full pool (MAX_POOL rows or MAX_POOL_BYTES) keeps nothing. Returns the row's id, or why not.
 */
async function keepInPool(root: string, job: Job, extra: { held?: boolean; note?: string; outward?: OutwardGrant; others?: boolean; workOrigin?: SuperWorkOrigin; context: JobContext | undefined }, id: SuperId = 'main'): Promise<{ id: string; reused: boolean } | { error: 'pool_full' | 'too_large' }> {
  if (Buffer.byteLength(job.prompt, 'utf-8') > MAX_POOL_PROMPT) return { error: 'too_large' };
  const hash = promptHash(job.prompt);
  let out: { id: string; reused: boolean } | { error: 'pool_full' | 'too_large' } = { error: 'pool_full' };
  const state = await writeSuper(root, id, (s) => {
    const have = s.pool.find((p) => p.hash === hash);
    // The same job again: a grant his message made now rides the row it already has.
    if (have) {
      if (extra.held) { have.held = true; delete have.woken; delete have.wakeAfter; } if (extra.outward) have.outward = extra.outward; if (extra.others) have.others = true; if (extra.workOrigin) have.workOrigin = extra.workOrigin;
      // C11: the new acceptance's context replaces the old one's (never a mix of two turns).
      if (extra.context) have.context = extra.context; else delete have.context;
      out = { id: have.id, reused: true }; return;
    }
    if (s.pool.length >= MAX_POOL) { out = { error: 'pool_full' }; return; }
    const row: SuperPoolItem = {
      id: newPoolId(), title: job.title, prompt: job.prompt, hash, createdAt: Date.now(),
      ...(extra.note ? { note: extra.note } : {}),
      ...(job.task ? { task: job.task } : {}),
      ...(job.target ? { target: job.target } : {}),
      ...(job.step ? { step: job.step } : {}),
      ...(job.mode !== 'basic' ? { mode: job.mode } : {}),
      ...(job.model ? { model: job.model } : {}), ...(job.effort ? { effort: job.effort } : {}),
      ...(job.worktree ? { worktree: job.worktree } : {}), ...(job.slug ? { slug: job.slug } : {}), ...(job.base ? { base: job.base } : {}),
      ...(job.mcp ? { mcp: job.mcp } : {}),
      ...(job.tool ? { tool: job.tool } : {}),
      ...(job.laneIntent ? { laneIntent: job.laneIntent } : {}),
      ...(job.sleep ? { sleep: true as const } : {}),
      ...(extra.held ? { held: true } : {}),
      ...(extra.outward ? { outward: extra.outward } : {}),
      ...(extra.others ? { others: true as const } : {}),
      ...(extra.workOrigin ? { workOrigin: extra.workOrigin } : {}),
      ...(extra.context ? { context: extra.context } : {}),
      ...(job.migration?.length ? { migration: job.migration } : {}),
    };
    if (Buffer.byteLength(JSON.stringify([...s.pool, row]), 'utf-8') > MAX_POOL_BYTES) { out = { error: 'pool_full' }; return; }
    s.pool.push(row);
    out = { id: row.id, reused: false };
  });
  // What the store kept is the truth: a row its caps dropped was not kept.
  if ('id' in out && !state.pool.some((p) => p.id === (out as { id: string }).id)) return { error: 'pool_full' };
  return out;
}

/**
 * Whose work a started child does: what `--for` names, else the pool row's own origin when it
 * starts from one (the job keeps the request it was held for, owner 2026-11-15), else the turn's.
 * Pure.
 */
export function startOrigin(named: SuperWorkOrigin | undefined, fromRow: Pick<SuperPoolItem, 'workOrigin'> | undefined, turn: SuperWorkOrigin | undefined): SuperWorkOrigin | undefined {
  return named ?? fromRow?.workOrigin ?? turn;
}

/** The pool as the agent reads it: what it wrote is fenced like every other stored line. */
function poolRows(vault: string, pool: readonly SuperPoolItem[]): Array<Record<string, unknown>> {
  return pool.map((p) => {
    const { prompt, hash: _hash, woken: _woken, wakeAfter: _wakeAfter, title, note, outward, ...rest } = p;
    return {
      ...rest,
      title: wrapUntrusted(vault, title),
      ...(note ? { note: wrapUntrusted(vault, note) } : {}),
      ...(outward ? { outward: outwardView(vault, outward) } : {}),
      promptBytes: Buffer.byteLength(prompt, 'utf-8'),
    };
  });
}

/** Start `job` as a child (the cap, the worktree, the window), or keep it in the pool when the
 *  cap holds it. `fromRow` is the pool row it came from: removed in the same write that records
 *  the child, kept on any refusal, marked `maybeStarted` when the window did not confirm. */
/** {@link codexStartModel}, only when `super resume` would accept it back (sanitizeModel). */
function safeCodexStartModel(): string {
  try {
    const m = codexStartModel();
    return sanitizeModel(m) === m ? m : '';
  } catch { return ''; }
}

/**
 * The live child that already works in this worktree (its path or its `super/<slug>` branch), or
 * null: one worktree, one live session. `except` is the child being resumed. Two sessions writing
 * the same tree overwrote each other (21 Kas: a restart resume and a new child briefed into the
 * same worktree), so a second one is refused and names the first.
 */
function liveChildInWorktree(s: Pick<SuperState, 'children' | 'queue'>, where: { path?: string; branch?: string }, except?: string): string | null {
  const samePath = (a?: string) => !!a && !!where.path && normalize(a) === normalize(where.path);
  for (const [sid, ch] of Object.entries(s.children)) {
    if (sid === except) continue;
    if (!samePath(ch.worktree) && !(where.branch && ch.branch === where.branch)) continue;
    if (isLiveChat(sid) || childIsLive(s, sid)) return sid;
  }
  return null;
}

/** 409 `worktree_busy`: the worktree already has a live child; the way on is that child, never a second one. */
function refuseWorktreeBusy(res: ServerResponse, holder: string, where: { path?: string; branch?: string }, verb: 'delegate' | 'resume'): void {
  refuse(res, 409, 'worktree_busy',
    `child ${holder} already works in ${where.path ?? where.branch}; a second session there would overwrite it. Message it with \`dreamcontext super send ${holder} "<text>"\`, or \`dreamcontext super end ${holder}\` first (it must be idle), then ${verb} again`,
    { worktreeBusy: true, child: holder, ...(where.path ? { worktree: where.path } : {}), ...(where.branch ? { branch: where.branch } : {}) });
}

/** What a server-started delegate adds (plan ilk-acilis C15): never set by an agent verb. */
interface DelegateExtra {
  /** Never pooled: the held branch refuses, and a start that never opens keeps nothing. */
  noPool?: boolean;
  /** The job as the pool keeps it: before the default fill and the reroute (plan model-bilgisi),
   *  which are decisions for this start only; a `--from` settles them again at its own start. */
  poolForm?: Job;
  /** The project's first read: its own ticket rides the frame, the child is marked. */
  firstRead?: boolean;
  /** Called once where the child's start is recorded (in time or late), with its start error. */
  onRecorded?: (sid: string, startError: string | null) => void;
  /** Called once when a late wait ends with no child. */
  onLateEmpty?: () => void;
  /** C11: what the job was accepted with (origin, pictures, policy). */
  context?: JobContext;
}

/** C10: `--risk <kind>`, the closed set; absent = none. */
function riskArg(b: Record<string, unknown>): { risk?: JobRisk } | { error: string } {
  if (b.risk === undefined || b.risk === null || b.risk === '') return {};
  return typeof b.risk === 'string' && (JOB_RISKS as readonly string[]).includes(b.risk) ? { risk: b.risk as JobRisk } : { error: `--risk is one of ${JOB_RISKS.join(' | ')}` };
}
/** C10: his words a job's settings may rest on (S1: only what the server recorded). */
function jobWords(ctx: JobContext | undefined, extra?: { words: string } | null, quoted?: { words: string } | null): string[] {
  return [ctx?.origin?.words, ...(ctx?.policy?.grants ?? []).map((g) => g.words), extra?.words, quoted?.words].filter((w): w is string => !!w);
}
const OWNER_WORDS_UNVERIFIED = 'those words are not in his message of this turn, nor in a message of his you still owe an answer, nor typed in this chat: copy them exactly from his message, or drop the effort';
/**
 * `--owner-words "<quote>"`: his words, repeated by the Super, as the grant for an effort or model
 * the plan refuses. They count only when they are his: inside this turn's message, inside a message
 * of his the Super still owes an answer, or typed in this Super's chat (the owner-words ledger).
 * Never trusted as given. No flag: `{}`.
 */
function ownerWordsArg(c: SuperCaller, b: Record<string, unknown>): { grant?: { ref: string; words: string; at: number }; asks?: boolean; error?: string } {
  if (b.ownerWords === undefined || b.ownerWords === null || b.ownerWords === '') return {};
  if (typeof b.ownerWords !== 'string') return { error: '--owner-words is his exact words, as text' };
  const quote = b.ownerWords.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (quote.length < 8) return { error: '--owner-words is his exact words, as text' };
  // Only a quote that itself asks for the effort (or names Fable) can be the grant; any other piece of his message proves nothing.
  // …or names a model (plan model-bilgisi D8: his word lets a model the table calls weak run).
  if (!asksForEffort(quote) && !FABLE_WORD_RE.test(quote.toLowerCase()) && !namesAModel(quote)) return { error: '--owner-words must be the part of his message that asks for the higher effort, or names Fable or the model' };
  const sid = c.state.session;
  const entry = sid ? superOwnerMsgEntry(sid) : null;
  const debts = (c.state.owed ?? []).filter((d) => d.kind === 'msg').map((d) => d.gist ?? '');
  const found = (entry && quoteWithin(quote, entry.full)) || debts.some((g) => quoteWithin(quote, g))
    || quoteTypedHere(quote, { keys: [c.who.sessionId, sid].filter((k): k is string => !!k) });
  if (!found) return { error: 'owner_words_unverified' };
  // Only a quote asking for the effort (or naming Fable) lifts the effort gate; one that only names a model lets that model through the weak check.
  return { grant: { ref: msgRef(quote), words: quote, at: Date.now() }, asks: asksForEffort(quote) || FABLE_WORD_RE.test(quote.toLowerCase()) };
}
/** Does a quote name a model: an id (`gpt-6-luna`, `gemini-…`, `claude-…`), a family of the model
 *  table, or an OpenRouter model connected here (its id, name or a word only it matches, D8)? */
function namesAModel(quote: string): boolean {
  return familiesNamedIn(quote).length > 0 || /(?<![a-z0-9])(?:gpt|gemini|claude)-[a-z0-9.-]+/i.test(quote)
    || connectedModels().some((m) => wordsNameOpenRouter(quote, m.id, undefined, (id) => ownToolHere(id)));
}
/** The claude.ai connectors among `--mcp` names: a job needing one is tied to Claude. */
function claudeOnlyMcp(root: string, names: readonly string[]): boolean {
  if (!names.length) return false;
  try {
    const { local, connectors } = knownChildMcp(dirname(root));
    return names.some((n) => connectors.has(n) && !local.has(n));
  } catch { return false; }
}
/** C10: his message of this turn (or the `--origin` one) as a possible grant. */
function turnGrant(c: SuperCaller, ref: string | undefined): { ref: string; words: string; at: number } | null {
  if (!ref) return null;
  const ctx = resolveJobContext(c, ref);
  return ctx?.origin && ctx.origin.words ? { ref, words: ctx.origin.words, at: ctx.origin.at } : null;
}
/** C10, C11: the context with the verdict that allowed its settings written in. */
function withPolicy(ctx: JobContext | undefined, v: Extract<PolicyVerdict, { ok: true }>, grant: { ref: string; words: string; at: number } | null): JobContext {
  const base: JobContext = ctx ? { ...ctx } : { pictures: [] };
  const grants = [...(base.policy?.grants ?? [])];
  if (v.allowedBy === 'words' && grant && !grants.some((g) => g.ref === grant.ref)) grants.push(grant);
  base.policy = { model: v.model, effort: v.effort, ...(v.risk ? { risk: v.risk } : {}), allowedBy: v.allowedBy, grants: grants.slice(-4) };
  return base;
}

/** C8: his earlier messages' pictures count back this far from the origin. */
const PICTURE_WINDOW_MS = 10 * 60_000;

/**
 * C8, C11: the context a job is accepted with, from the message `ref` it answers: this turn's
 * entry (before its debt lands) or the debt whose ref or part is `ref`; its pictures plus those of
 * his `msg` debts in [its arrival − 10 min, its arrival). Never a picture he sent after it. No ref,
 * or one no message of his has: undefined (no pictures).
 */
export function resolveJobContext(c: Pick<SuperCaller, 'state'>, ref: string | undefined): JobContext | undefined {
  if (!ref) return undefined;
  const sid = c.state.session;
  const entry = sid ? superOwnerMsgEntry(sid) : null;
  const msgs = (c.state.owed ?? []).filter((d) => d.kind === 'msg');
  const debt = msgs.find((d) => d.ref === ref || (d.parts ?? []).includes(ref));
  let at: number | undefined; let words = ''; let own: string[] = [];
  if (entry && (entry.ref === ref || entry.parts.includes(ref))) {
    at = entry.at; words = entry.words; own = entry.pictures;
    // The gist stops at 300 chars; an ask for depth or Fable that comes later in his message still counts.
    const asked = entry.full.length > words.length ? askedWords(entry.full) : '';
    if (asked && !quoteWithin(asked, words)) words = `${words} … ${asked}`;
  }
  else if (debt) { at = debt.at; words = debt.gist; own = debt.pictures ?? []; }
  if (at === undefined) return undefined;
  const from = at - PICTURE_WINDOW_MS;
  const before = msgs.filter((d) => d !== debt && d.at >= from && d.at < at!).sort((x, y) => x.at - y.at).flatMap((d) => d.pictures ?? []);
  const pictures = [...new Set([...own, ...before])].slice(0, 8);
  return { origin: { ref, at, words: words.slice(0, 480) }, pictures };
}

/** D8: copy his pictures into `tmp/super-prompts/<name>/ref/` (S3 checked again; never through a link). */
function copyRefPictures(root: string, name: string, pictures: readonly string[]): { paths: string[]; missing: number } {
  const out: string[] = [];
  let missing = 0;
  const base = join(root, 'tmp', 'super-prompts');
  const dir = join(base, name, 'ref');
  try {
    for (const p of [join(root, 'tmp'), base, join(base, name), dir]) {
      try { if (lstatSync(p).isSymbolicLink()) return { paths: [], missing: pictures.length }; } catch { /* made below */ }
    }
    mkdirSync(dir, { recursive: true });
  } catch { return { paths: [], missing: pictures.length }; }
  pictures.forEach((src, i) => {
    if (!ownerPictureOk(src, root)) { missing++; return; }
    const ext = extname(src).toLowerCase() === '.jpeg' ? '.jpg' : extname(src).toLowerCase();
    const dest = join(dir, `ref-${i + 1}${ext}`);
    try {
      try { lstatSync(dest); rmSync(dest, { force: true }); } catch { /* none yet */ }
      copyFileSync(src, dest, fsConstants.COPYFILE_EXCL);
      out.push(dest);
    } catch { missing++; }
  });
  return { paths: out, missing };
}

/** D8, D9: the child's lines for its reference pictures (none: empty, the prompt unchanged). */
export function referenceLines(r: { paths: string[]; missing: number }): string {
  const gone = r.missing ? ` ${r.missing === 1 ? '1 picture was' : `${r.missing} pictures were`} no longer there.` : '';
  if (!r.paths.length) return gone ? `${gone.trim()}\n\n` : '';
  return `${REFERENCE_LINE_HEAD} ${r.paths.join(', ')}.${gone}\n\n${REFERENCE_PAIRS_LINE}\n\n`;
}
export const REFERENCE_LINE_HEAD = 'Reference pictures from his messages (match them exactly unless his words say otherwise):';
export const REFERENCE_PAIRS_LINE = "End with result screenshots at the reference's width, `result-<n>.png` beside `ref/`, and list the pairs in your report.";

/** The child's worktree runs the full lane (a `--full` delegate, `resume|update --full`, or a broken intent file, read as full). */
function childLaneFull(ch: SuperChild): boolean {
  return !!ch.worktree && laneIntentAt(ch.worktree)?.intent === 'full';
}

/** C10: the mode and effort a child already runs and what allowed it, for a later change that does not raise it. */
function childPrior(ch: SuperChild): { mode: string; effort?: string; allowedBy?: PolicyAllowedBy } {
  return { mode: ch.mode ?? 'basic', ...(ch.effort ? { effort: ch.effort } : {}), ...(ch.context?.policy?.allowedBy ? { allowedBy: ch.context.policy.allowedBy } : {}) };
}

/** C3: the delegating Super chat's keys (its pin id and the record's session), plus a `--succeeds`
 *  predecessor's own `delegatedBy`, deduped, at most 8. */
function delegatedByKeys(c: SuperCaller, s: SuperState, succeeds?: string): string[] {
  const keys = [c.who.sessionId, s.session, ...(succeeds ? s.children[succeeds]?.delegatedBy ?? [] : [])]
    .filter((k): k is string => typeof k === 'string' && k !== '' && k.length <= 200);
  return [...new Set(keys)].slice(0, 8);
}

async function delegateJob(c: SuperCaller, res: ServerResponse, root: string, jobIn: Job, fromRow: SuperPoolItem | undefined, succeeds?: string, noteText?: string, origin?: string, workOrigin?: SuperWorkOrigin, outwardIn?: OutwardGrant, extra: DelegateExtra = {}): Promise<void> {
  // C7: a standing rule's grant is checked again as its child starts (pool start, `--succeeds`,
  // the carried grant); a rule no longer active grants nothing and the child is told so.
  const checked = liveGrant(root, outwardIn);
  const outward = checked.grant;
  const ruleGone = checked.gone === true;
  // Whose job it is stays with it: a kept row and the child it succeeds hand it on.
  const others = othersTurn(c) || fromRow?.others === true || (succeeds !== undefined && c.state.children[succeeds]?.others === true);
  // No effort named: a default by mode, never the owner's global one (often xhigh). It is
  // recorded on the pool row and the child, so `super state` and `resume` show the real value.
  // A tool whose effort rides in the model id (its `effort` capability is `emulated`: Gemini's
  // `-high`) gets none of ours.
  // No --model: the tool's own default (an Antigravity account's choice included); the model it
  // really runs on reaches the record from its first `system/init` (agent-chat.ts noteChildModel).
  // An OpenRouter id runs on its engine whatever path set it (review r1 edge-cases-2): a job that
  // names no tool takes it; one that names another tool is refused, never started on Claude.
  const engine = toolForModelId(jobIn.model);
  if (engine && jobIn.tool && jobIn.tool !== engine) { refuse(res, 400, 'model_tool_mismatch', `${jobIn.model} is an OpenRouter model: it runs on Codex (--tool codex)`); return; }
  if (engine && !jobIn.tool) jobIn = { ...jobIn, tool: engine };
  const job: Job = jobIn.effort || (!!jobIn.tool && capability(jobIn.tool, 'effort').state === 'emulated') ? jobIn : { ...jobIn, effort: childDefaultEffort(jobIn.mode) };
  // One worktree, one live session: refused before anything is made, pooled or counted.
  if (job.worktree) {
    const planned = plannedChildWorktree({ projectRoot: dirname(root), repo: job.worktree, slug: job.slug });
    const holder = planned ? liveChildInWorktree(c.state, planned, succeeds) : null;
    if (planned && holder) { refuseWorktreeBusy(res, holder, planned, 'delegate'); return; }
  }
  // D11: the cap is the ONLY hold on a NEW delegation (calls in flight count too). The
  // machine's facts never hold (owner, 2026-10-21): `super state` shows them as information.
  // The vault-wide count is read FIRST (its records); no await between the cap check and the
  // in-flight count, or parallel delegates all pass.
  const vaultLive = await readVaultLive(root).catch(() => 0);
  const dKey = superKey(root, c.superId);
  const inFlight = noteDelegating(dKey, 0) + startingCount(dKey);
  const room = delegationAllowed(c.state, Date.now(), vaultLive + vaultDelegating(root) + vaultStarting(root));
  const ownFull = room.live + inFlight >= room.max;
  if (ownFull || room.bound === 'vault') {
    const facts = ownFull
      ? { held: true, live: room.live + inFlight, max: room.max, reason: 'cap' }
      : { held: true, live: room.vaultLive, max: room.vaultMax, reason: 'vault_cap' };
    const running = ownFull
      ? `${room.live + inFlight} children are running (at most ${room.max})`
      : `${room.vaultLive} children are running in this project across every Super (at most ${room.vaultMax} together)`;
    if (extra.noPool) {
      refuse(res, 409, 'held', `${running}; nothing was kept`, { ...facts, kept: false });
      return;
    }
    if (fromRow) {
      // A grant given with this start stays with the row, so the later start still has it.
      // A member's job the cap refused waits on it from here: its next free slot wakes the member.
      const waits = c.superId !== 'main';
      if (waits || (outward && fromRow.outward !== outward)) {
        await writeSuper(root, c.superId, (s) => {
          const p = s.pool.find((x) => x.id === fromRow.id);
          if (!p) return;
          if (outward) p.outward = outward;
          if (waits) { p.held = true; delete p.woken; delete p.wakeAfter; }
        });
      }
      refuse(res, 409, 'held', `${running}; the job stays in the pool as ${fromRow.id}`, { ...facts, pooled: fromRow.id });
      return;
    }
    // A job that is NOT kept is never `held` (soru-azaltma open note, 2026-11-19): `held` reads
    // "it waits its turn", and the Super told him so for a job that was gone. Its own code says
    // it did not start and was not kept.
    const notKept = { ...facts, held: false, kept: false };
    // A hand-over is not pooled: the pool keeps no successor, and the old child keeps the work.
    if (succeeds) {
      refuse(res, 409, 'not_kept', `${running}; the hand-over was NOT kept and did NOT start: delegate it again when a slot frees, or ask the owner`, notKept);
      return;
    }
    // Capacity keeps the job (D9), bounded: the same prompt once, a full pool keeps nothing.
    const kept = await keepInPool(root, extra.poolForm ?? job, { held: true, ...(outward ? { outward } : {}), others, ...(workOrigin ? { workOrigin } : {}), context: extra.context }, c.superId);
    if ('error' in kept) {
      refuse(res, 409, kept.error === 'too_large' ? 'not_kept' : 'pool_full', `${running}; the job did NOT start and was NOT kept (${kept.error === 'too_large' ? 'its prompt is over 16 KB' : 'the pool is full'}): delegate it again when a slot frees, or ask the owner`, notKept);
      return;
    }
    refuse(res, 409, 'held', `${running}; the job is kept in the pool as ${kept.id}: start it with \`dreamcontext super delegate --from ${kept.id}\` when a slot frees`, { ...facts, pooled: kept.id, reused: kept.reused, kept: true });
    return;
  }
  // A member's child on Codex or Antigravity never runs wider than the member: refused before
  // anything starts when the tool has no mode that narrow (security, end review).
  const crewSlug = memberOfSuperId(c.superId);
  const toolWhy = crewSlug ? crewToolRefusal(job.tool, narrowestMode('bypassPermissions', root, [crewSlug])) : null;
  if (toolWhy) { refuse(res, 409, 'tool_too_wide', toolWhy); return; }
  /** The delegate's own job reference (its crew ticket names it). */
  const sid0 = newQueueId();
  /** The child's conversation id, named by the server: the window opens the child under it, so a
   *  child whose answer was lost is found exactly (`landLate`), never by its prompt. */
  const childId = randomUUID();
  // Kept before anything is made: a job of somebody else whose mark is lost would run unasked.
  if (others && !noteOthersJob(childId, grantedStep(outward))) { refuse(res, 500, 'mark_failed', MARK_FAILED); return; }
  noteDelegating(dKey, 1);
  // Started in the owner's own turn (not an event turn), or named his message (`--origin`): he
  // waits on its result (`awaited`).
  const awaited = ownersTurn(c) || !!origin;
  // The answer can come later than the server's 30 s idle cap (DELEGATE_SOCKET_MS).
  if (typeof res.setTimeout === 'function') res.setTimeout(DELEGATE_SOCKET_MS);
  let wt: CreatedWorktree | null = null;
  /** True once the child is recorded with `wt`: from then on the worktree is the child's. */
  let handedOver = false;
  /** Set when the window did not answer in time and the start waits for its late answer. */
  let pending: StartingJob | null = null;
  /** The first prompt and when it went (the record step keeps it for a restart). */
  let sentAt = 0;
  let firstPrompt = '';
  try {
    if (job.worktree) {
      startStep('worktree');
      // Its node_modules are seeded in the background (plan delegate-hiz): the child starts now.
      wt = await createChildWorktree({ projectRoot: dirname(root), repo: job.worktree, slug: job.slug, base: job.base, seedLater: true });
      // The lane's one home (plan sirket-yavaslik D3): written before the child hears of the
      // worktree. The brain is registered so a worktree's reader may accept its contextRoot.
      if (job.laneIntent) {
        try { registerProject(dirname(root)); } catch { /* already registered, or the registry is unreadable: the card is then not read */ }
        writeLaneIntent(wt.repoPath, wt.path, { intent: job.laneIntent, base: wt.base, contextRoot: root, superId: c.superId, child: sid0 });
      }
    }
    // The window refuses the frame after `deadline` (epoch ms); the server waits that long
    // plus a grace, so a child the window opens is (almost always) answered in time. A frame
    // that may still have opened a child never loses its worktree (review W2 #1).
    // Taken BEFORE the frame: the child's first turn is written after this, so it counts as arrived.
    sentAt = Date.now();
    // The window may act until the late wait runs out (delegateLateMs); the agent hears at
    // delegateAnswerMs + grace either way.
    // A hand-over gets no late wait: landing minutes later it would end the old child from a
    // record read when the call came in (the owner may have taken that chat meanwhile).
    // A job the server can start itself waits a few seconds, then starts without the window
    // (`quick`); it gets no late wait, so a window that wakes past its deadline opens nothing.
    // A `--tool` job and the first read ride only on the window's spawn: they keep the late wait.
    const quick = delegateQuickOn && !succeeds && !job.tool && !extra.firstRead;
    const answerMs = quick ? Math.min(delegateQuickMs, delegateAnswerMs) : delegateAnswerMs;
    const graceMs = quick ? Math.min(delegateQuickGraceMs, delegateGraceMs) : delegateGraceMs;
    const lateMs = succeeds || quick ? 0 : delegateLateMs;
    const deadline = sentAt + answerMs + lateMs;
    // D8, D9: his reference pictures, copied for this child (S3 checked again at the copy).
    const refs = extra.context?.pictures.length ? copyRefPictures(root, job.slug && /^[a-z0-9][a-z0-9-]{0,60}$/.test(job.slug) ? job.slug : fromRow?.id ?? sid0, extra.context.pictures) : null;
    firstPrompt = `${wt ? `${worktreePreamble(wt, outward)}\n\n` : ''}${outward ? `${outwardLine(outward)}\n\n` : ruleGone ? `${RULE_GONE_LINE}\n\n` : ''}${refs ? referenceLines(refs) : ''}${DEV_SERVER_LINE}\n\n${childFacts(root, wt?.path, job.laneIntent)}${job.prompt}\n\n${whereBriefLine(job.target)}`;
    // K3: the task's decision ledger rides whole, never a brief's summary of it.
    if (job.task) { const ledger = taskDecisionsBlock(root, vaultNameOf(root), job.task); if (ledger) firstPrompt = `${firstPrompt}\n\n${ledger}`; }
    if (others) firstPrompt = `${firstPrompt}\n\n${othersJobLine(!!outward)}`;
    // His rules for this job ride at the end of the first prompt (plan hiz-kural-cocuklara D2): his
    // general rules, the member's own, and every project rule the brief is about. Any error: none.
    try {
      const slug = memberOfSuperId(c.superId);
      const scope = slug ? memberScope(root, slug) : null;
      const block = briefingBlock(root, briefText(root, job.prompt), { member: slug && scope ? { slug, scope } : null });
      if (block) firstPrompt = `${firstPrompt}\n\n${block}`;
    } catch { /* the prompt as it was */ }
    // From here exactly one of the window's spawn and the server's own start takes `childId`
    // (start-claim.ts), until past the last moment the server could still start it itself.
    expectDelegatedChild(childId, deadline + 3 * delegateGraceMs + delegateMarginMs + HEADLESS_START_MS, Date.now(), { sleep: job.sleep === true });
    // The first prompt's single-use token, minted HERE (field 2026-12-16: a hidden window's own
    // request for it failed, "Failed to fetch", and no child opened): the window opens the child
    // with no request of its own. A prompt the store refuses rides as before.
    // It lives as long as the window may still open the child (its deadline, plus the margin to the
    // upgrade), so a window that wakes late never opens a child whose token ran out.
    startStep('opening', wt ? { worktree: wt.path, branch: wt.branch } : undefined);
    const minted = mintPrompt(c.who.vault, firstPrompt, deadline - Date.now() + delegateGraceMs + HEADLESS_START_MS);
    const r = await sendSuperCommand(c.token, 'delegate', {
      prompt: firstPrompt,
      ...('token' in minted ? { promptToken: minted.token } : {}),
      mode: job.mode, model: job.model ?? '', effort: job.effort ?? '', brief: job.brief, title: job.title, deadline, childId,
      // The child runs LEAN (D14): only these of the user's MCP servers ([] = none).
      mcp: job.mcp ?? [],
      ...(job.tool ? { tool: job.tool } : {}),
      // The account the server chose for it (a reroute or a default fill: it offers the model and has room).
      ...(job.tool && job.account ? { account: job.account } : {}),
      // A member Super's child (plan-r10 1): a one-time `crewTicket` the window passes on the
      // child's connection, which ties it to EXACTLY this super from its first spawn (the
      // `memberCrew` hint beside it only narrows). Main's frame carries neither, unchanged.
      ...(memberOfSuperId(c.superId) ? { memberCrew: memberOfSuperId(c.superId), crewTicket: mintCrewTicket(root, c.superId, sid0, Date.now(), deadline - Date.now() + delegateGraceMs) } : {}),
      // The first read (C15a): its one-time ticket in the same field; the window binds it to the
      // child, whose spawn the server then decides (auto, no MCP). `firstRead` only labels it.
      ...(extra.firstRead && c.superId === 'main' ? { crewTicket: mintFirstReadTicket(root, Date.now(), deadline - Date.now() + delegateGraceMs), firstRead: true } : {}),
    }, { timeoutMs: answerMs + graceMs, ...(lateMs > 0 ? { late: { lateMs: lateMs + delegateGraceMs + delegateMarginMs, onLate: (lr) => { void landLate(lr); } } } : {}) });
    const sid = sessionIdOf(r);
    appendOpenLog('delegate_answer', { superId: c.superId, ms: Date.now() - sentAt, ok: r.ok, ...(r.ok ? { child: sid ?? null, ...windowTiming(r.result) } : { error: r.error, sent: r.sent }) });
    // Written and not answered in a few seconds, or answered `expired` (it read the frame between
    // its deadline and the server's grace, and opened nothing): either way no window child.
    if (quick && !r.ok && ((r.error === 'no_window' && r.sent === true) || r.error === 'expired')) {
      // The window sleeps (hidden), so the server
      // starts the child now, under the id it named. Past the frame's deadline the window opens
      // nothing; one that began opening it just before owns `childId` and is recorded instead
      // (one check-and-take, start-claim.ts). The window adopts this child's card when it wakes.
      if (findLiveChat(childId) || !claimDelegatedChild(childId, 'headless')) {
        appendOpenLog('delegate_quick_found', { superId: c.superId, child: childId, live: !!findLiveChat(childId) });
        handedOver = true;
        const rec = await recordStart(childId);
        ok(res, rec.started === false ? rec : { ...rec, ...(await liveCheck(childId)) });
        return;
      }
      startStep('starting_without_window');
      const h = await startChildHeadless({ contextRoot: root, sessionId: childId, prompt: firstPrompt, mode: job.mode, model: job.model, effort: job.effort, mcp: job.mcp ?? [], tool: job.tool, member: memberOfSuperId(c.superId), sleep: job.sleep === true });
      appendOpenLog('delegate_headless', { superId: c.superId, quick: true, waitedMs: Date.now() - sentAt, ok: h.ok, ...(h.ok ? { child: h.sessionId } : { why: h.why }) });
      if (h.ok && SESSION_ID_RE.test(h.sessionId)) {
        handedOver = true;
        const rec = await recordStart(h.sessionId);
        ok(res, { ...rec, ...(rec.started === false ? {} : { started: true }), headless: true });
        return;
      }
      // No child can exist: the window is past its deadline and the id is the server's. The
      // fresh worktree goes back; the job waits in the pool with the reason, never lost silently.
      if (wt) await discardFreshWorktree(wt).catch(() => undefined);
      const why = `The window did not answer in ${Math.round((answerMs + graceMs) / 1000)} s and the start without a window failed (${String(h.ok ? 'no session id' : h.why).slice(0, 120)}). Start it again with --from.`;
      if (fromRow) {
        await writeSuper(root, c.superId, (s) => { const row = s.pool.find((x) => x.id === fromRow.id); if (row) row.note = why; }).catch(() => undefined);
        refuse(res, 409, 'not_started', `NOT STARTED: ${why}`, { from: fromRow.id });
        return;
      }
      const kept = await keepInPool(root, extra.poolForm ?? job, { note: why, ...(outward ? { outward } : {}), others, ...(workOrigin ? { workOrigin } : {}), context: extra.context }, c.superId);
      refuse(res, 409, 'not_started', `NOT STARTED: ${why}${'error' in kept ? ' It was NOT kept (the pool is full or the prompt is over 16 KB): delegate it again.' : ` It waits in the pool as ${kept.id}.`}`, 'error' in kept ? {} : { pooled: kept.id });
      return;
    }
    if (!r.ok && r.error === 'no_window' && r.sent === true && lateMs > 0) {
      // Written and not answered in time: the window is slow, not gone. The start is kept (its
      // worktree too) and recorded by itself when the window opens it (`landLate`); the agent is
      // told so in plain words, never asked to delegate it again.
      // Until the late wait ends (deadline + 2 graces + the margin): no gap in which the same job
      // could be delegated again while this one may still open.
      const until = deadline + 2 * delegateGraceMs + delegateMarginMs;
      pending = { prompt: job.prompt, jobKey: jobKeyOf(job), ...(fromRow ? { fromRow: fromRow.id } : {}), since: sentAt, until, holdUntil: until + HEADLESS_START_MS + 3 * delegateGraceMs, ...(job.migration?.length ? { migration: job.migration } : {}) };
      if (job.migration?.length) noteMigrationStarting(root, pending.holdUntil);
      startingJobs.set(dKey, [...(startingJobs.get(dKey) ?? []), pending]);
      // From here the start counts against the cap as a pending start (startingCount), and no
      // longer as a delegate in flight: that count marks every lean child spawned meanwhile.
      noteDelegating(dKey, -1);
      handedOver = true;
      if (fromRow) {
        await writeSuper(root, c.superId, (s) => {
          const p = s.pool.find((x) => x.id === fromRow.id);
          if (!p) return;
          p.maybeStarted = true;
          if (wt) { p.startedIn = wt.path; p.startedBranch = wt.branch; }
        }).catch(() => undefined);
      }
      // What happens if it never opens, said truly: only a job the pool can keep waits there.
      const poolable = !!fromRow || Buffer.byteLength(job.prompt, 'utf-8') <= MAX_POOL_PROMPT;
      // Field 2026-11-25: "the start is NOT lost" read as "started", and the Super told the owner
      // so for seven starts that never opened. The answer now says first that it did NOT start.
      const headlessable = !job.tool && !extra.firstRead;
      const fallback = headlessable
        ? `If the window has not opened it by ${clock(pending.until)}, the server starts it itself without a window (its card appears when the window shows) and \`super state\` lists it; only if that start fails too ${poolable ? 'it waits in the pool with the reason (a full pool keeps nothing: then delegate it again)' : 'delegate it again (a prompt over 16 KB is not kept in the pool)'}.`
        : poolable ? `If it has not opened by ${clock(pending.until)}, it waits in the pool with the reason (a full pool keeps nothing: then delegate it again).` : `If it has not opened by ${clock(pending.until)}, delegate it again (a prompt over 16 KB is not kept in the pool).`;
      ok(res, {
        started: false, pending: true, until: pending.until, ...(wt ? { worktree: wt.path, branch: wt.branch } : {}), ...(fromRow ? { from: fromRow.id } : {}),
        do: `NOT STARTED YET: the Mac is slow to open the chat (the window did not answer in ${Math.round((delegateAnswerMs + delegateGraceMs) / 1000)} s). Never tell the owner it started: say it is waiting to open. When the window opens it, it is recorded by itself and shows in \`dreamcontext super state\`. Do not delegate this job again before ${clock(pending.until)}. ${fallback}`,
      });
      return;
    }
    // No window to send the frame to at all (the app's window closed): the server starts the
    // child itself, with the same fields (plan sirket-yavaslik D12). Not a hand-over: its old
    // child keeps the work until a window is there.
    // Only a window that is really gone: one reconnecting opens the tab itself (AC14).
    if (!r.ok && r.error === 'no_window' && r.sent === false && !succeeds && windowGone(c.token) && claimDelegatedChild(childId, 'headless')) {
      const h = await startChildHeadless({ contextRoot: root, sessionId: childId, prompt: firstPrompt, mode: job.mode, model: job.model, effort: job.effort, mcp: job.mcp ?? [], tool: job.tool, member: memberOfSuperId(c.superId), sleep: job.sleep === true, ...(extra.firstRead ? { firstRead: true } : {}) });
      appendOpenLog('delegate_headless', { superId: c.superId, ok: h.ok, ...(h.ok ? { child: h.sessionId } : { why: h.why }) });
      if (h.ok && SESSION_ID_RE.test(h.sessionId)) { const rec = await recordStart(h.sessionId); ok(res, { ...rec, ...(rec.started === false ? {} : { started: true }), headless: true }); return; }
    }
    if (!r.ok || typeof sid !== 'string' || !SESSION_ID_RE.test(sid)) {
      // Unconfirmed: the window timed out (it may still have opened the child) or answered
      // without a session id. The worktree stays; the agent checks before delegating again.
      // Discard ONLY when no child can exist: the window refused (its own error), or the frame
      // never reached a window (`sent: false`). A frame that was sent and not answered — a
      // timeout, or the super process ending under it — may have opened a child (M4).
      const unconfirmed = r.ok || (r.error === 'no_window' && r.sent !== false);
      if (unconfirmed) {
        // No child is recorded, so nothing would ever clean this worktree up: one nobody has
        // touched yet (its branch still at its base, nothing in it) goes back, its branch too
        // (owner, 2026-11-15: an orphan worktree after each failed delegate). A child the window
        // did open past its answer finds no folder and says so; one that wrote in it keeps it.
        const discarded = wt ? await discardFreshWorktree(wt).then(() => !existsSync(wt!.path)).catch(() => false) : false;
        // The folder can go while `branch -D` fails: the slug is free again only with both gone.
        const branchLeft = wt && discarded ? (await git(wt.repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${wt.branch}`])).code === 0 : false;
        const keptWt = wt && !discarded ? wt : null;
        if (fromRow) {
          await writeSuper(root, c.superId, (s) => {
            const p = s.pool.find((x) => x.id === fromRow.id);
            if (!p) return;
            p.maybeStarted = true;
            if (keptWt) { p.startedIn = keptWt.path; p.startedBranch = keptWt.branch; }
          });
        }
        refuse(res, 409, 'delegate_unconfirmed', 'the window did not confirm the child in time; it may still have opened. Check `dreamcontext super state` before delegating again'
          + (keptWt ? `; the worktree ${keptWt.path} (${keptWt.branch}) is kept: something already wrote in it` : wt ? (branchLeft ? `; its fresh worktree was removed, its branch ${wt.branch} is still there` : `; its fresh worktree and branch ${wt.branch} were removed, so the same --slug works again`) : ''),
          keptWt ? { worktree: keptWt.path, branch: keptWt.branch } : wt ? { worktreeRemoved: wt.path } : {});
        return;
      }
      // Refused by the window, or never sent (no socket): no child was told about the worktree.
      if (wt) await discardFreshWorktree(wt).catch(() => undefined);
      refuse(res, r.error === 'no_window' ? 409 : 502, r.error, r.error === 'no_window'
        ? 'no window is showing the Super Agent right now'
        : 'the window could not open the child chat');
      return;
    }
    // The window named its child: "started" only once that child is really running.
    const recorded = await recordStart(sid);
    ok(res, recorded.started === false ? recorded : { ...recorded, ...(await liveCheck(sid)) });
  } catch (err) {
    // A throw before any child was told about the worktree (the send, a store write) leaves it
    // no owner: a fresh one goes back with its branch, like a refusal.
    if (wt && !handedOver) await discardFreshWorktree(wt).catch(() => undefined);
    if (err instanceof WorktreeRefused) { refuse(res, 409, err.code, err.message, err.details); return; }
    storeRefusal(res, err);
  } finally {
    // A pending start was taken off already (it counts as pending until it lands or gives up).
    if (!pending) noteDelegating(dKey, -1);
  }

  /** Record the child the window opened as `sid` (in time, or late) and build the answer. */
  async function recordStart(sid: string): Promise<Record<string, unknown>> {
    let container: string | null = null;
    let noted: SuperPadItem | 'full' | null = null;
    let startError: string | null = null;
    // A Codex child with no --model runs the account's default (the bridge starts it on exactly
    // this, main.ts): named in the record now, so its card says the model before any turn.
    // Its own `system/init` corrects it if Codex reports another (agent-chat.ts noteChildModel).
    startStep('recording');
    // The chat may have opened under an id of its own.
    const unmarked = others && sid !== childId && !noteOthersJob(sid, grantedStep(outward));
    const recordModel = job.model || (job.tool && resolveToolId(job.tool) === resolveToolId('codex') ? safeCodexStartModel() : '');
    // The window opened a child that was told about the worktree: it is that child's now, even if
    // the record below fails (a store error never takes a running child's folder away).
    handedOver = true;
    const after = await writeSuper(root, c.superId, (s) => {
      const now = Date.now();
      s.children[sid] = {
        sessionId: sid, brief: job.brief || job.title, adopted: false, startedAt: now, row: 'working', rowAt: now,
        ...(job.mode !== 'basic' ? { mode: job.mode } : {}), ...(recordModel ? { model: recordModel } : {}), ...(job.effort ? { effort: job.effort } : {}),
        ...(job.mcp ? { mcp: job.mcp } : {}),
        ...(job.tool ? { tool: job.tool } : {}),
        ...(wt ? { worktree: wt.path, branch: wt.branch, repo: wt.repo } : {}),
        ...(job.task ? { task: job.task } : {}),
        ...(job.target ? { target: job.target } : {}),
        ...(job.step ? { step: job.step } : {}),
        ...(job.sleep ? { sleep: true as const } : {}),
        jobKey: jobKeyOf(job),
        ...(awaited ? { awaited: true as const } : {}),
        ...(awaited && origin ? { origin } : {}),
        ...(workOrigin ? { workOrigin } : {}),
        ...(outward ? { outward } : {}),
        ...(others ? { others: true as const } : {}),
        ...(extra.firstRead ? { firstRead: true as const } : {}),
        delegatedBy: delegatedByKeys(c, s, succeeds),
        ...(extra.context ? { context: extra.context } : {}),
        ...(job.migration?.length ? { migration: job.migration } : {}),
      };
      startError = takeStartError(sid);
      if (startError) startFailedDraft(s, sid, startError, now);
      delete s.notes[sid];
      // A successor that never started takes nothing over: the old child keeps its work.
      const heir = succeeds && !startError ? succeeds : undefined;
      container = (heir ? succeedChild(s, heir, sid, { brief: job.brief }) : null) ?? ensureChatContainer(s, sid, job.title, true);
      // Havuz → Çalışıyor in ONE write: the row leaves the pool as the child enters the list.
      if (fromRow && !startError) s.pool = s.pool.filter((p) => p.id !== fromRow.id);
      // One job, one owner: the agenda lines about the old child follow its successor (the old
      // one is ended, which would otherwise close a line whose work goes on).
      if (heir) s.pad = s.pad?.map((p) => (p.for === heir ? { ...p, for: sid } : p));
      // Its agenda line, in the same write: Now, and it follows this child from here on.
      if (noteText) noted = putPadNote(s, 'now', noteText, sid);
      // ajanda-filtre C1: the owner message this job answers starts the line's thread.
      const pair = noted && noted !== 'full' ? ownerPair(c, origin) : undefined;
      if (pair && noted && noted !== 'full') {
        linkLineRef(s, { note: noted.id }, pair);
        noted = s.pad?.find((p) => p.id === (noted as SuperPadItem).id) ?? noted;
      }
    }, {
      // A failing day archive on a full pad takes this line out again (store.ts): `noteRefused`.
      onPadRefused: (ids) => { if (noted && noted !== 'full' && ids.includes(noted.id)) noted = 'full'; },
    });
    // The first read's claim is written exactly here (C15 step 4), by the caller's hook.
    try { extra.onRecorded?.(sid, startError); } catch (err) { console.warn(`[super] ${sid}: after-start step failed: ${(err as Error).message}`); }
    // A member's child is tracked by its own super's inbox (Wave 2 step A2), never main's.
    if (startError) void pumpSuper(root, c.superId); else if (c.superId === 'main') expectChild(root, sid);
    // Somebody else's job that could not be marked never goes on running unasked.
    if (unmarked) {
      const end = await endChild({ ...c, state: after }, sid, true);
      return { sessionId: sid, started: false, ended: end.ended, startError: MARK_FAILED };
    }
    // Its first prompt is kept until a turn of its own is on disk: a restart before then gives it
    // the job again, never a bare "continue" (field 2026-11-13). Keyed like the send route's outbox.
    // Only a Claude child: its transcript is the witness that the prompt landed (a missing one
    // means nothing landed). Another tool's rollout is not read here, so a kept prompt could never
    // be seen to arrive and would be sent again after any restart (end review r1).
    if (!startError && !job.tool) {
      try { await keepFirstPrompt(superKey(root, c.superId), sid, firstPrompt, sentAt); } catch (err) {
        console.warn(`[super] ${sid}: its first prompt was not kept for a restart: ${(err as Error).message}`);
      }
    }
    // The cards the old child left open moved to this one in that write (succession.ts): what the
    // owner already did for them is held for this child now (sahip-karti-yerinde K2).
    if (succeeds && !startError) {
      const refs = after.queue.filter((q) => q.sessionId === sid && isCardItem(q) && q.card?.childId === succeeds && q.state !== 'done').map((q) => q.card!.cardRef);
      if (refs.length) { try { moveCardReceipts(c.superId, succeeds, sid, refs); } catch { /* the store keeps them under the old child */ } }
    }
    const predecessor = succeeds && !startError ? await retirePredecessor(c, succeeds) : null;
    // A job that looks like a ready AI Team member's field: a warning, never a block (owner,
    // 2026-10-29). Not for a pool job: it was judged when it was kept.
    const hint = fromRow ? null : await delegateTeamHint(root, job, sid);
    // A named server that needs the owner's sign-in: a warning, never a block (the child may
    // still do the rest of the job), so the agent asks him instead of delegating it again.
    let signIn: string[] = [];
    try { signIn = job.mcp?.length ? childMcpNeedingSignIn(job.mcp, knownChildMcp(dirname(root)).connectors, readStatusCache()) : []; } catch { /* no warning */ }
    // A child with no card is said out loud (`card: 'not_opened'`), never a quiet null.
    return {
      sessionId: sid, ...cardOutcome(container, sid, after), ...(startError ? { started: false, startError: wrapUntrusted(vaultNameOf(root), startError) } : {}), ...(wt ? { worktree: wt.path, branch: wt.branch } : {}), ...(fromRow ? { from: fromRow.id } : {}),
      ...(hint ? { teamHint: hint } : {}),
      ...(signIn.length ? { mcpSignIn: signIn, mcpSignInDo: `${signIn.join(', ')} needs the owner's sign-in (Settings → MCP → Connect); the child cannot use it until then. Tell him once; never delegate the job again hoping it appears` } : {}),
      ...(predecessor ? { predecessor } : {}),
      ...(noted === 'full' ? { note: null, noteRefused: `pad_full: the agenda holds ${MAX_PAD} notes` } : noted ? { note: noted } : {}),
    };
  }

  /**
   * The window's answer after the agent was told `pending`: a child is recorded exactly as an
   * answer in time records it; no child (the window refused, or never answered by the end of the
   * late wait) puts the job in the pool with the reason in plain words, its untouched worktree
   * removed, so nothing is lost and nothing is left behind.
   */
  async function landLate(lr: WindowResult): Promise<void> {
    const p = pending;
    try {
      const lsid = sessionIdOf(lr);
      appendOpenLog('delegate_late', { superId: c.superId, ms: Date.now() - (p?.since ?? Date.now()), ok: lr.ok, ...(lr.ok ? { child: lsid ?? null, ...windowTiming(lr.result) } : { error: lr.error }) });
      if (lr.ok && lsid && SESSION_ID_RE.test(lsid)) { await recordStart(lsid); return; }
      // The window was too slow (no answer by the end of the late wait, or it got the frame past
      // its deadline and refused it): the server starts the child itself, without a window, and
      // the window adopts its card when it opens (field 2026-11-25). A child the window DID open
      // whose answer was lost runs under the id the server named (`childId`): recorded, never a twin.
      let triedHeadless = false;
      if (!lr.ok && (lr.error === 'late_timeout' || lr.error === 'expired')) {
        // One check-and-take, no await between (start-claim.ts): a window that began opening the
        // child (its spawn took `childId`) owns it, even before its process is up; then the
        // server never starts a second one, and a window later than this is refused its spawn.
        if (findLiveChat(childId) || !claimDelegatedChild(childId, 'headless')) {
          appendOpenLog('delegate_late_found', { superId: c.superId, child: childId, error: lr.error, live: !!findLiveChat(childId) });
          await recordStart(childId);
          return;
        }
        // Not the first read: its ticket (auto, never bypass) rides only on the window's spawn.
        if (!job.tool && !extra.firstRead) {
          // Still "starting" while it comes up: it counts against the cap, and the same job
          // delegated meanwhile is refused `starting`, never started twice.
          if (p) { p.until = Date.now() + HEADLESS_START_MS + delegateGraceMs; p.holdUntil = Math.max(p.holdUntil, p.until); }
          if (p && job.migration?.length) noteMigrationStarting(root, p.holdUntil);
          triedHeadless = true;
          const h = await startChildHeadless({ contextRoot: root, sessionId: childId, prompt: firstPrompt, mode: job.mode, model: job.model, effort: job.effort, mcp: job.mcp ?? [], tool: job.tool, member: memberOfSuperId(c.superId), sleep: job.sleep === true });
          appendOpenLog('delegate_late_headless', { superId: c.superId, ok: h.ok, ...(h.ok ? { child: h.sessionId } : { why: h.why }) });
          if (h.ok && SESSION_ID_RE.test(h.sessionId)) { await recordStart(h.sessionId); return; }
        }
      }
      // The window said no (its own error): no child exists. No answer at all, or one without a
      // session id: one may, so a worktree something wrote in is kept and the row stays marked.
      const sure = !lr.ok && lr.error !== 'late_timeout';
      const discarded = wt ? await discardFreshWorktree(wt).then(() => !existsSync(wt!.path)).catch(() => false) : false;
      const keptWt = wt && !discarded ? wt : null;
      const why = lateWhy(lr, triedHeadless);
      if (extra.noPool) {
        extra.onLateEmpty?.();
      } else if (fromRow) {
        await writeSuper(root, c.superId, (s) => {
          const row = s.pool.find((x) => x.id === fromRow.id);
          if (!row) return;
          row.note = why;
          if (sure && !keptWt) { delete row.maybeStarted; delete row.startedIn; delete row.startedBranch; poolWakeFailed(row); }
          else if (keptWt) { row.maybeStarted = true; row.startedIn = keptWt.path; row.startedBranch = keptWt.branch; }
        });
      } else {
        const kept = await keepInPool(root, extra.poolForm ?? job, { note: why, ...(outward ? { outward } : {}), others, ...(workOrigin ? { workOrigin } : {}), context: extra.context }, c.superId);
        // Not kept (a prompt over 16 KB, a full pool): the agent was told to delegate it again.
        if ('error' in kept) appendOpenLog('delegate_late_lost', { superId: c.superId, why: kept.error, error: lr.ok ? 'no_session_id' : lr.error });
      }
    } catch (err) {
      appendOpenLog('delegate_late_error', { superId: c.superId, error: (err as Error).message });
    } finally {
      if (p) dropStarting(dKey, p);
      // A migration start has landed (a child, or the pool) or is lost: either way not starting.
      if (job.migration?.length) clearMigrationStarting(root);
    }
  }
}

/** What `delegate --migration` may not be combined with: the server builds the whole job. */
const MIGRATION_REFUSED_ARGS = ['prompt', 'from', 'worktree', 'slug', 'succeeds', 'mcp', 'tool'] as const;

/** What a migration start answers: the verb's own status and JSON body (one result sink, C5). */
export interface MigrationChildResult { status: number; json: Record<string, unknown> }

/**
 * The main Super as a server-side caller (plan hafiza-v2-ayar D7): the record's session, its live
 * window token and identity. Null when the main Super is off or no window holds it now.
 */
export async function mainSuperCaller(root: string): Promise<SuperCaller | null> {
  let state: SuperState;
  try { state = await readSuperState(root, superSanitizeOpts()); } catch { return null; }
  if (!state.enabled || !state.session) return null;
  const token = superTokenOfSession(state.session);
  const who = token ? identityOf(token) : null;
  if (!token || !who || who.mode !== 'super') return null;
  if (resolve(who.contextRoot) !== resolve(root)) return null;
  return { token, who, superId: 'main', state };
}

/**
 * The core of `super delegate --migration` (task her-ozellik-eski-kullaniciyi-..., C4), returning
 * its answer instead of writing it: the Super's verb (`delegateMigration`) writes it to the HTTP
 * response, and the server starts the memory V2 settle session with it after a press (plan
 * hafiza-v2-ayar D7), with a caller built from the main Super's session (`mainSuperCaller`).
 * Main Super only. The server re-reads due work from the installed CLI, refuses while a migration
 * child is live, starting or held (`migration_busy`) or when nothing is due (`no_migration_due`),
 * and starts ONE child in this project (no worktree, Develop) whose prompt it builds from a constant
 * plus the due ids. Nothing the Super typed reaches the child's prompt. `server`: started by the
 * server, not in a Super turn, so no owner message is its origin.
 */
export async function startMigrationChild(root: string, c: SuperCaller, b: Record<string, unknown> = {}, opts: { server?: boolean } = {}): Promise<MigrationChildResult> {
  let status = 0;
  let json: Record<string, unknown> = {};
  const sink = {
    writeHead: (st: number) => { status = st; return sink; },
    setHeader: () => sink,
    end: (body?: string) => { try { json = JSON.parse(body ?? '{}') as Record<string, unknown>; } catch { json = {}; } },
  } as unknown as ServerResponse;
  await migrationStart(c, b, sink, root, opts.server === true);
  return { status: status || 500, json };
}

async function migrationStart(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse, root: string, server: boolean): Promise<void> {
  if (c.superId !== 'main') { refuse(res, 403, 'main_only', 'only the project\'s Super Agent starts the migration session'); return; }
  const mixed = MIGRATION_REFUSED_ARGS.filter((k) => b[k] !== undefined && b[k] !== false && b[k] !== '');
  if (mixed.length) { refuse(res, 400, 'invalid_args', `--migration builds the whole job; drop ${mixed.map((k) => `--${k}`).join(', ')}`); return; }
  const due = await readDueMigrations(root);
  if (!due.length) { refuse(res, 409, 'no_migration_due', 'no migration work is waiting in this project (`dreamcontext migrations pending` is empty)'); return; }
  // Read the record fresh: the call's snapshot may predate a start that just landed.
  const fresh = await readSuperState(root, superSanitizeOpts());
  const open = openMigrationWork(fresh);
  if (open || isMigrationStarting(root)) {
    const what = open?.child ? `the migration child ${open.child} is still running` : open?.pooled ? `the migration job ${open.pooled} waits in the pool (start it with \`super delegate --from ${open.pooled}\`)` : 'a migration child is starting right now';
    refuse(res, 409, 'migration_busy', `${what}; one migration session at a time`, { ...(open?.child ? { child: open.child } : {}), ...(open?.pooled ? { pooled: open.pooled } : {}) });
    return;
  }
  const parsed = parseJob({ prompt: migrationChildPrompt(due), brief: migrationChildBrief(due), mode: 'develop', model: b.model, effort: b.effort });
  if ('error' in parsed) { refuse(res, 400, 'invalid_args', parsed.error); return; }
  if (jobModelRefused(parsed.job, res)) return;
  const job: Job = { ...parsed.job, migration: due.map((d) => d.id) };
  const note = b.note === undefined ? undefined : cleanPadText(b.note);
  if (note === '') { refuse(res, 400, 'invalid_args', '--note is one line of text'); return; }
  const origin: { ref?: string; error?: string } = server ? {} : jobOrigin(c, b);
  if (origin.error) { refuse(res, 400, 'invalid_args', origin.error); return; }
  // Marked starting with no await since the busy check: a second call refuses `migration_busy`.
  noteMigrationStarting(root, Date.now() + delegateAnswerMs + delegateLateMs + 2 * delegateGraceMs + delegateMarginMs);
  try {
    await delegateJob(c, res, root, job, undefined, undefined, note, origin.ref, undefined, undefined);
  } finally {
    // Still pending in the window (landLate clears it), else the record or the pool covers it now.
    if (!(startingJobs.get(superKey(root, c.superId)) ?? []).some((j) => j.migration?.length && j.holdUntil > Date.now())) clearMigrationStarting(root);
  }
}

/** `super delegate --migration`: the Super's verb, a thin wrapper over {@link startMigrationChild}. */
async function delegateMigration(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse, root: string): Promise<void> {
  const r = await startMigrationChild(root, c, b);
  sendJson(res, r.status, r.json);
}

/**
 * Is the child the window named really running? Waits up to {@link delegateLiveMs} for it to
 * register with the live-chat registry. `started: true` only then; else `started: 'unverified'`
 * with what to tell the owner (never "started"). No check configured: nothing is added.
 */
async function liveCheck(sid: string): Promise<Record<string, unknown>> {
  const ms = delegateLiveMs();
  if (ms <= 0) return {};
  startStep('checking_live');
  const end = Date.now() + ms;
  while (!findLiveChat(sid) && Date.now() < end) {
    await new Promise((r) => { const t = setTimeout(r, 200); t.unref?.(); });
  }
  if (findLiveChat(sid)) return { started: true };
  appendOpenLog('delegate_not_live', { child: sid, ms });
  return {
    started: 'unverified',
    do: `The window opened the tab but the chat was not running after ${Math.round(ms / 1000)} s. Do not tell the owner it started: say it is opening. Check \`dreamcontext super state\` before saying more; never delegate it again.`,
  };
}

/** The session id a window's `delegate` answer names, if any. */
function sessionIdOf(r: WindowResult): string | undefined {
  const sid = r.ok && r.result && typeof r.result === 'object' ? (r.result as { sessionId?: unknown }).sessionId : undefined;
  return typeof sid === 'string' ? sid : undefined;
}

/** What the window says about its own timing (`got`: when the frame reached it; `hidden`). */
function windowTiming(result: unknown): Record<string, unknown> {
  const o = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  return {
    ...(typeof o.got === 'number' && Number.isFinite(o.got) ? { gotAt: new Date(o.got).toISOString() } : {}),
    ...(typeof o.hidden === 'boolean' ? { hidden: o.hidden } : {}),
  };
}

/** The pool note of a start that never opened, in plain words. */
function lateWhy(lr: WindowResult, triedHeadless = false): string {
  if (lr.ok) return 'The window answered without naming the chat it opened; check `super state` before starting it again.';
  if (lr.error === 'late_timeout') return `The Mac never opened this chat (no answer from the window in time, likely too busy)${triedHeadless ? ', and the start without a window did not come up either' : ''}. It may still have opened late: check \`super state\`, then start it again with --from <id> --force.`;
  if (lr.error === 'expired') return 'The window got the start too late and did not open it; start it again with --from.';
  if (lr.error === 'tabs_full') return 'The window has no room for another tab; close one, then start it again with --from.';
  return `The window could not open the chat (${String(lr.error).slice(0, 60)}); start it again with --from.`;
}

/** `super state`'s `members`: the AI Team as `super team ask` judges it, names and fields fenced. */
function teamMembersRow(root: string, vault: string): { members?: Array<Record<string, string>> } {
  let members: TeamMember[] = [];
  try { members = collectTeam(root); } catch { members = []; }
  if (!members.length) return {};
  return { members: members.map((m) => ({ slug: m.slug, title: wrapUntrusted(vault, m.title), state: m.state, role: wrapUntrusted(vault, m.role) })) };
}

/** How long the `delegate` answer waits for the worker's `teamFit` before it goes without a hint. */
export const TEAM_HINT_DEADLINE_MS = 1_500;

/**
 * The `delegate` answer's warning when the job falls in a ready member's field (`teamFit`). The
 * server asks its recall worker (the corpus lives there, plan hafiza-sureci C4) and never waits
 * longer than {@link TEAM_HINT_DEADLINE_MS}: no answer is no hint.
 */
export async function delegateTeamHint(root: string, job: Job, child: string): Promise<string | null> {
  const text = `${job.brief}\n${job.prompt.slice(0, 2_000)}`;
  let fit: { slug: string; title: string; role: string } | null;
  if (modelHost() !== null) {
    try {
      fit = await callRecallWorker('teamFit', { root, text }, { deadlineMs: TEAM_HINT_DEADLINE_MS }) as typeof fit;
    } catch {
      fit = null;
    }
  } else {
    fit = teamFit(root, text);
  }
  if (!fit) return null;
  return `${wrapUntrusted(vaultNameOf(root), `${fit.title}: ${fit.role}`)} (\`${fit.slug}\`) may own this field. A small read of one source is yours, not a member's; a diagnosis, draft, send or several sources is its job: then \`dreamcontext super end ${child}\` and \`dreamcontext super team ask ${fit.slug} "<the job>"\``;
}

/** A queue item as the agent reads it: its child-derived text fenced (D10), the escalated
 *  owner text and the brief an `ended` item copies from the child's card. */
function fenceQueueItem(vault: string, q: SuperState['queue'][number]): SuperState['queue'][number] {
  return {
    ...q,
    ...(q.ownerText ? { ownerText: wrapUntrusted(vault, q.ownerText) } : {}),
    ...(q.brief ? { brief: wrapUntrusted(vault, q.brief) } : {}),
  };
}

const WAKE_TRIES = 24;
let wakePollMs = 500;
/** Test seam: how long `send` waits between asks while a woken child comes up. */
export function _setSendWakePollForTests(ms: number | null): void { wakePollMs = ms ?? 500; }

/** The super is in the owner's own turn (not a server-opened event turn): what it does is his. */
function ownersTurn(c: SuperCaller): boolean {
  return !!c.state.session && !isSuperEventTurn(c.state.session);
}
/** The running turn works on somebody else's request, or on what came of one. */
function othersTurn(c: SuperCaller): boolean {
  return !!c.state.session && superOthersTurn(c.state.session);
}
/** The step a grant approved, as the gate of a job somebody else asked for reads it (owner-step.ts). */
const grantedStep = (o: OutwardGrant | undefined): { granted?: GrantedStep } => (o ? { granted: { step: o.step, exact: isCardGrant(o) || isRuleGrant(o) } } : {});

const MARK_FAILED = 'this work is somebody else\'s and that could not be written down on this Mac (is the disk full?): nothing was started or sent';
/** A child got words in a turn that works for somebody else: the job is theirs too, marked before the
 *  words go in, so its first call already meets the gate. Words the Super sends in the owner's own turn
 *  never take the mark back: he may only have asked how it goes. */
async function markWhoseJob(c: SuperCaller, child: string): Promise<boolean> {
  const ch = c.state.children[child];
  if (!ch || !othersTurn(c)) return true;
  if (!noteOthersJob(child, grantedStep(ch.outward))) return false;
  await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { const x = s.children[child]; if (x) x.others = true; })
    .catch((err) => console.warn(`[super] could not mark whose job ${child} is: ${(err as Error).message}`));
  return true;
}

/** The owner message a job started now answers: `--origin <ref>` when given (a job the super
 *  starts for him outside his turn), else the message of the turn this command runs in. An
 *  event turn has none. `error` for a malformed flag. */
function jobOrigin(c: SuperCaller, b: Record<string, unknown>): { ref?: string; error?: string } {
  if (b.origin !== undefined && b.origin !== null && b.origin !== '') {
    return typeof b.origin === 'string' && MSG_REF_RE.test(b.origin) ? { ref: b.origin } : { error: '--origin is a message ref: six characters from its <owner-msg ref="…">' };
  }
  return ownersTurn(c) && c.state.session ? { ref: superOwnerMsgRef(c.state.session) } : {};
}

/** The owner message an agenda line (`note add`) is about: `--origin <ref>` when given, else the
 *  message the line's job (`--for`) answers, else none. Never the turn's message by itself: the
 *  Super adds lines while answering other things (ajanda-baglar). */
function noteOrigin(c: SuperCaller, b: Record<string, unknown>, forChild: string | undefined): { pair?: PadRef; error?: string } {
  if (b.origin !== undefined && b.origin !== null && b.origin !== '') {
    const o = jobOrigin(c, b);
    return o.error ? { error: o.error } : { pair: ownerPair(c, o.ref) };
  }
  if (forChild === undefined) return {};
  const ch = c.state.children[forChild];
  const ref = ch?.origin ?? ch?.context?.origin?.ref;
  if (!ref || !MSG_REF_RE.test(ref)) return {};
  // The job's accepted message carries when it arrived (C11): the filter then finds it exactly.
  const at = ch?.context?.origin?.ref === ref ? ch.context.origin.at : undefined;
  return { pair: typeof at === 'number' && Number.isFinite(at) ? { ref, at } : ownerPair(c, ref) };
}

/** ajanda-filtre C1: the owner message `ref` as an agenda line links it: the ref plus when it
 *  ARRIVED. His current turn's message carries its arrival (inbox.ts `superOwnerMsgAt`); a
 *  `--origin` (or `note link`) outside his turn takes the open debt's time for that message,
 *  else now: the filter reads a pair no message fits as "linked after it arrived" and takes the
 *  newest message with that ref before it (lineThread.ts; field 2026-11-20). */
function ownerPair(c: SuperCaller, ref: string | undefined): PadRef | undefined {
  if (!ref || !MSG_REF_RE.test(ref)) return undefined;
  const sid = c.state.session;
  const turnAt = sid && superOwnerMsgRef(sid) === ref ? superOwnerMsgAt(sid) : undefined;
  if (turnAt !== undefined) return { ref, at: turnAt };
  const debt = (c.state.owed ?? []).find((o) => o.kind === 'msg' && !o.closed && (o.ref === ref || (o.parts ?? []).includes(ref)));
  return { ref, at: debt?.at ?? Date.now() };
}

/** His word reached the child (`send`, `resume` in his turn): its next result is his again, and
 *  answers the message he wrote in this turn. */
/** The owner-turn facts a job is tied to, read when the call came in (plan delegate-hiz: a resume
 *  that goes on in the background ends after the Super's turn, maybe in his NEXT message's turn). */
interface CallTurn { owners: boolean; ref?: string; named?: string }
function callTurn(c: SuperCaller, b: Record<string, unknown> = {}): CallTurn {
  const named = b.origin !== undefined ? jobOrigin(c, b).ref : undefined;
  const owners = ownersTurn(c);
  const ref = c.state.session ? superOwnerMsgRef(c.state.session) : undefined;
  return { owners, ...(ref ? { ref } : {}), ...(named ? { named } : {}) };
}

async function markOwnersJob(c: SuperCaller, child: string, b: Record<string, unknown> = {}, at: CallTurn = callTurn(c, b)): Promise<void> {
  // `--origin <ref>` names his message even outside his turn (work sent from an event turn).
  const named = at.named;
  if (!named && !at.owners) return;
  const origin = named ?? at.ref;
  // Set inside the write, never from the caller's snapshot: a `gone` settled since may have cleared it.
  await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
    const x = s.children[child];
    if (!x) return;
    x.awaited = true;
    if (origin) x.origin = origin; else delete x.origin;
    // ajanda-filtre C1: his message moved this job; every line about it links it.
    const pair = ownerPair(c, origin);
    if (pair) linkLineRef(s, { child }, pair);
  })
    // His message already went in: a record that could not be written must not refuse (and resend) it.
    .catch((err) => console.warn(`[super] could not mark ${child} as the owner's job: ${(err as Error).message}`));
}

/** `super resume` for `child`, as the verb itself answers it: the refusal, or how it came back
 *  (with its card outcome, so a card that could not open is not lost on the way). */
/** THE wake core (`super resume`'s own handler: its window `resume` command, its transcript check
 *  and its live-children cap), run in-process. Shared by `super send`'s wake and the owner-card
 *  wake (sahip-karti-yerinde K6), which runs it as the server, never as a Super verb call. */
async function resumeCore(c: SuperCaller, body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  let status = 0;
  let json: Record<string, unknown> = {};
  const sink = {
    writeHead: (s: number) => { status = s; return sink; },
    setHeader: () => sink,
    end: (b?: string) => { try { json = JSON.parse(b ?? '{}') as Record<string, unknown>; } catch { json = {}; } },
  } as unknown as ServerResponse;
  await SUPER_VERB_HANDLERS.resume(c, body, sink);
  return { status, json };
}

async function wakeChild(c: SuperCaller, child: string): Promise<
  { ok: false; status: number; error: string; message: string } | { ok: true; notOpened?: Record<string, unknown> }> {
  const { status, json } = await resumeCore(c, { child });
  if (json.ok === true) {
    const r = (json.result ?? {}) as Record<string, unknown>;
    return r.card === 'not_opened' ? { ok: true, notOpened: { card: r.card, container: null, cardError: r.cardError } } : { ok: true };
  }
  const error = typeof json.error === 'string' ? json.error : 'not_woken';
  const why = typeof json.message === 'string' ? json.message : 'it could not be reopened';
  return { ok: false, status: status >= 400 ? status : 409, error, message: `that child is parked and could not be woken (${error}): ${why}` };
}

/**
 * `wakeForOwnerCard` (sahip-karti-yerinde K6): reopen a parked or gone child for the result of
 * the OWNER's proven action on its card, through the window of the Super that owns it (main's or
 * a member's), with `super resume`'s own core: the same window command, transcript check and
 * live-children cap (the owner's action never bypasses the cap: under memory pressure an extra
 * process is exactly the cost). A server primitive: no Super verb, CLI or window command reaches
 * it. Every `held:*` keeps the receipt; its clearing edge retries (inbox.ts `retryHeldOwnerCards`).
 */
export async function wakeChildForOwnerCard(t: OwnerReceiptTarget): Promise<OwnerWakeOutcome> {
  const child = t.childId;
  const key = keyOfRef(superOfChild(child)) ?? keyOfRef(superOfEnded(child));
  // No record this server indexes holds it: nothing is decided, the receipt stays held.
  if (!key || parseSuperKey(key).superId !== t.childRecordId) return 'held:no_window';
  let state: SuperState;
  try { state = await readSuperState(key, superSanitizeOpts()); } catch { return 'held:no_window'; }
  const ch = state.children[child];
  if (!ch || ch.endedAt !== undefined) return 'ended';
  if (isLiveChat(child)) return 'live';
  if (phoneHeld(child)) return 'held:phone';
  const token = state.enabled && state.session ? superTokenOfSession(state.session) : null;
  const who = token ? identityOf(token) : null;
  if (!token || !who) return 'held:no_window';
  const superId = parseSuperKey(key).superId;
  // `force`: the owner's own chat may be woken for his own card result.
  const { json } = await resumeCore({ token, who, superId, state }, { child, force: true });
  if (json.ok === true) {
    const r = (json.result ?? {}) as Record<string, unknown>;
    return r.running === true ? 'live' : 'woken';
  }
  const error = typeof json.error === 'string' ? json.error : '';
  if (error === 'held') return 'held:cap';
  if (error === 'phone_held') return 'held:phone';
  return 'held:no_window';
}
registerOwnerCardWaker(wakeChildForOwnerCard);

/**
 * Write one agenda line into `s`; `forChild` links a Now line to its job (pad.ts). The same line
 * in the same section is the same note (a retried call writes nothing; a link given now is
 * added). A full pad gives up its oldest finished line first; with none, nothing is written.
 */
function putPadNote(s: SuperState, asked: PadSection, text: string, forChild?: string): SuperPadItem | 'full' {
  const pad = [...(s.pad ?? [])];
  // A Waiting line about a running job waits on the job, not on him (owner 2026-11-27): it is
  // stored as a Now line about it that turns into Waiting when the job ends (pad.ts settlePad).
  const later = asked === 'waiting' && !!forChild;
  const section: PadSection = later ? 'now' : asked;
  // His own Waiting line is never taken over: it stays his.
  const same = pad.find((p) => p.text === text && (p.section === section || (later && p.section === 'waiting' && !ownerLine(p))));
  if (same) {
    if (!forChild || (same.for === forChild && (!later || same.then === 'waiting'))) return same;
    // The same Waiting line given its job now: it sits with that job again until it ends.
    const { by: _b, why: _w, toldAt: _t, askedAt: _a, ...rest } = same;
    const linked: SuperPadItem = later ? { ...rest, section: 'now', for: forChild, then: 'waiting', at: Date.now() } : { ...(same.by === 'auto' ? rest : same), for: forChild };
    s.pad = pad.map((p) => (p.id === same.id ? linked : p));
    return linked;
  }
  if (pad.length >= MAX_PAD) {
    const oldest = pad.findIndex((p) => p.section === 'done');
    if (oldest < 0) return 'full';
    pad.splice(oldest, 1);
  }
  const next = nextPadId(pad, s.padSeq);
  const now = Date.now();
  const note: SuperPadItem = { id: next.id, section, text, at: now, bornAt: now, ...(forChild ? { for: forChild } : {}), ...(later ? { then: 'waiting' as const } : {}) };
  // A line for after the job says what comes next, not the work going on: it replaces no twin.
  s.pad = [...(forChild && !later ? withoutTwins(pad, text) : pad), note];
  s.padSeq = next.seq;
  return note;
}

export async function addPadNote(root: string, section: PadSection, text: string, forChild?: string, id: SuperId = 'main', pair?: PadRef): Promise<SuperPadItem | 'full'> {
  let out: SuperPadItem | 'full' = 'full';
  await writeSuper(root, id, (s) => {
    const put = putPadNote(s, section, text, forChild);
    // ajanda-filtre C1: the owner message of this turn moved this line (new or the same line).
    if (put !== 'full' && pair) linkLineRef(s, { note: put.id }, pair);
    out = put === 'full' ? put : s.pad?.find((p) => p.id === put.id) ?? put;
  }, {
    onPadRefused: (ids) => { if (out !== 'full' && ids.includes(out.id)) out = 'full'; },
  });
  return out;
}

/** The owner writes his own line (`POST /api/super/pad/add`): ALWAYS a new line (never the
 *  same-text match, so his add never takes over a Super line), Not started, `author: 'owner'`
 *  (and `by: 'owner'`, so an older server after a rollback still keeps its hands off). A full pad
 *  gives up its oldest finished line first (archived in its day); with none, nothing is written. */
function putOwnerLine(s: SuperState, text: string, now: number): SuperPadItem | 'full' {
  const pad = [...(s.pad ?? [])];
  if (pad.length >= MAX_PAD) {
    const oldest = pad.findIndex((p) => p.section === 'done');
    if (oldest < 0) return 'full';
    pad.splice(oldest, 1);
  }
  const next = nextPadId(pad, s.padSeq);
  const note: SuperPadItem = { id: next.id, section: 'now', stage: 'todo', text, at: now, bornAt: now, author: 'owner', by: 'owner' };
  s.pad = [...pad, note];
  s.padSeq = next.seq;
  return note;
}

/**
 * Every ref an http(s) address (never a project file): each opens as a tab of the owner's panel
 * browser. Null when any is not an address or the browser could not take one (then the caller
 * opens cards, as before).
 */
async function openWebAsTabs(contextRoot: string, rawRefs: unknown[]): Promise<string[] | null> {
  const hrefs: string[] = [];
  for (const raw of rawRefs) {
    const w = validateSuperWebUrl(typeof raw === 'string' ? raw.trim() : '', ownedLoopbackPorts());
    if (!w.ok || w.kind !== 'url') return null;
    if (!hrefs.includes(w.href)) hrefs.push(w.href);
  }
  const root = dirname(contextRoot);
  for (const [n, href] of hrefs.entries()) {
    const r = await openAgentTab(root, href);
    // The first one failing leaves nothing half done; a later one is reported as what opened.
    if (!r.ok) return n === 0 ? null : hrefs.slice(0, n);
  }
  return hrefs;
}

/**
 * What opens a card, whoever asks (`SUPER_VERB_HANDLERS.open`, `SUPER_OWNER_HANDLERS.open`): one
 * body, so the same ask makes the same record from either door. The door decides only how the
 * answer is spoken.
 */
async function openCards(c: OpenCaller, b: Record<string, unknown>, res: ServerResponse, door: OpenDoor = AGENT_DOOR): Promise<void> {
  // One ref (`ref`) or several of one kind (`refs`, at most MAX_OPEN_REFS), optionally put in
  // ONE named group (`group`): the owner asked to see a set of things (S8, AC11b). All or
  // nothing, in one locked write. Only NEW refs need room: a ref already on the record is
  // the same card (brought back from Others), and a group is one floating item.
  let kind = str(b.kind);
  const openable = CONTAINER_KINDS.filter((k) => k !== 'member');
  if (!kind || !(CONTAINER_KINDS as readonly string[]).includes(kind)) { refuse(res, 400, 'invalid_args', `kind must be one of ${openable.join(' | ')}`); return; }
  // A member's own cards are placed by its stage (plan r4 K3): never opened by a verb.
  if (kind === 'member') { refuse(res, 400, 'invalid_args', 'the member\'s cards are placed by the stage; they are always there'); return; }
  const look = shapeOrSize(b);
  if ('error' in look) { refuse(res, 400, 'invalid_args', look.error); return; }
  const { shape: shapeArg, size: sizeArg } = look;
  let rawRefs: unknown[] = Array.isArray(b.refs) ? b.refs : [b.ref];
  if (!rawRefs.length || rawRefs.length > MAX_OPEN_REFS) { refuse(res, 400, 'invalid_args', `name 1 to ${MAX_OPEN_REFS} refs of one kind`); return; }
  if (b.card !== undefined && typeof b.card !== 'boolean') { refuse(res, 400, 'invalid_args', 'card is true or false'); return; }
  // An address an agent opens for the owner goes into his browser panel as a tab (owner
  // 2026-11-27: "neden bizim browser'da açmadı bir tab olarak"). Project files stay cards; `--card`
  // asks for the old web card; a browser that cannot start falls back to the card.
  if (kind === 'web' && door === AGENT_DOOR && b.card !== true && callerSuper(c) === 'main') {
    const tabbed = await openWebAsTabs(c.who.contextRoot, rawRefs);
    if (tabbed) { ok(res, { browserTabs: tabbed, note: 'opened in the owner\'s browser panel, one tab per address (pass --card for a separate web card)' }); return; }
  }
  // A whiteboard named through `board` (its slug, folder or file) opens as the whiteboard it
  // is (board-ref.ts, 2026-10-29: a `board <slug>` card read "not in this project yet" forever).
  let note: string | undefined;
  // The screens an agent names of a design (`<flow>/<screen>`, plan tasarimi-dogru-ac C1): one card
  // per flow holds them, whatever kind it was spelled with.
  const named = new Map<string, string[]>();
  const nameScreens = (all: readonly { slug: string; key: string | null }[]) => {
    for (const [slug, keys] of groupDesignRefs(all)) named.set(slug, keys);
    // Labels came one per screen named: a flow's card takes the first one given for it.
    const given: unknown[] | null = Array.isArray(b.titles) && b.titles.length <= all.length ? b.titles : null;
    rawRefs = [...named.keys()];
    if (given?.every((x) => typeof x === 'string')) b = { ...b, titles: rawRefs.map((slug) => given.find((x, i) => all[i].slug === slug && String(x).trim()) ?? '') };
  };
  const contextDir = basename(c.who.contextRoot);
  const parsed = rawRefs.map((r) => (typeof r === 'string' ? designRefOf(r, contextDir) : null));
  if (kind === 'studio') {
    // An image or a video keeps today's meaning; anything else a design is named by opens as its screens.
    const asset = rawRefs.map((r) => typeof r === 'string' && studioAssetExists(c.who.contextRoot, r.trim()));
    const flows = parsed.map((r, i) => (!asset[i] && r && whiteboardExists(c.who.contextRoot, r.slug) ? r : null));
    if (flows.every((x): x is NonNullable<typeof x> => !!x)) {
      kind = 'whiteboard';
      nameScreens(flows);
    } else if (flows.some(Boolean)) {
      refuse(res, 400, 'invalid_ref', 'designs and Studio images or videos mixed in one open: open the screens with `super open studio <flow>/<screen> …` and the images on their own');
      return;
    }
  } else if (kind === 'whiteboard') {
    // A ref that is no board's name stays as it came: `refFor` refuses it in its own words.
    if (parsed.every((x): x is NonNullable<typeof x> => !!x)) nameScreens(parsed);
  } else if (kind === 'board') {
    if (parsed.every((x): x is NonNullable<typeof x> => !!x)) {
      kind = 'whiteboard';
      nameScreens(parsed);
      note = boardRerouteNote([...named.keys()]);
    } else if (parsed.some(Boolean)) {
      refuse(res, 400, 'invalid_ref', 'whiteboards and board files mixed in one open: open the whiteboards with `super open whiteboard <slug>` and the files with `super open board <path>`');
      return;
    }
  }
  // A picture that is a board's export opens the live board (2026-12-01, owner: "neden boardu
  // açmıyor da png açıyor"): the owner sees the board itself, and its card still reaches
  // Telegram as the board's pictures (cards.ts). Only the agent's door; the owner's own open
  // of a picture stays the picture.
  let fromExport = false;
  if (kind === 'image' && door === AGENT_DOOR) {
    const projectRoot = dirname(c.who.contextRoot);
    const slugs = rawRefs.map((r) => {
      if (typeof r !== 'string') return null;
      const head = projectFileHead(projectRoot, r.trim());
      return head ? whiteboardOfExportPicture(head, r.trim(), (s) => whiteboardExists(c.who.contextRoot, s)) : null;
    });
    if (slugs.every((x): x is string => !!x)) {
      const unique = [...new Set(slugs)];
      kind = 'whiteboard';
      rawRefs = unique;
      note = exportRerouteNote(unique);
      // Media-only flags have no meaning on a board card; one label still names it.
      const label = str(b.title) ?? (Array.isArray(b.titles) && typeof b.titles[0] === 'string' ? b.titles[0] : undefined);
      // `--present` stays: the board is shown as the picture would have been.
      b = { ...b, titles: undefined, for: undefined, group: b.group === false ? undefined : b.group, title: unique.length === 1 ? label : undefined };
      fromExport = true;
    } else if (slugs.some(Boolean)) {
      const boards = [...new Set(slugs.filter((x): x is string => !!x))];
      refuse(res, 400, 'invalid_ref', `some of these pictures are exports of whiteboard ${boards.join(', ')}: open the board itself with \`super open whiteboard ${boards[0]}\` and the other pictures with \`super open image\``);
      return;
    }
  }
  // `--titles "a|b|c"`: one label per ref, in order (an empty one leaves that card's label).
  const rawTitles: unknown[] = Array.isArray(b.titles) ? b.titles : [];
  if (rawTitles.length > rawRefs.length || rawTitles.some((t) => typeof t !== 'string')) { refuse(res, 400, 'invalid_args', 'titles: at most one label per ref, in the refs\' order'); return; }
  const refs: string[] = [];
  const titles = new Map<string, string>();
  for (const [i, raw] of rawRefs.entries()) {
    const r = refFor(c, kind as ContainerKind, raw);
    if ('error' in r) { refuse(res, 400, 'invalid_ref', r.error); return; }
    if (kind === 'studio' && !studioAssetExists(c.who.contextRoot, r.ref)) { refuse(res, 404, 'unknown_studio_asset', `no Studio image, video or design named ${r.ref} (\`dreamcontext studio list\`, \`dreamcontext design status\`)`); return; }
    if (kind === 'insight' && !insightExists(c.who.contextRoot, r.ref)) { refuse(res, 404, 'unknown_insight', `no insight named ${r.ref} (\`dreamcontext insight list\`)`); return; }
    // The default board is made on first ask, as the whiteboards page makes it.
    if (kind === 'whiteboard' && r.ref === DEFAULT_WHITEBOARD.slug) await ensureDefaultWhiteboard(c.who.contextRoot).catch(() => {});
    if (kind === 'whiteboard' && !whiteboardExists(c.who.contextRoot, r.ref)) { refuse(res, 404, 'unknown_whiteboard', (note ? 'read as a whiteboard: ' : '') + unknownWhiteboardMessage(c.who.contextRoot, r.ref)); return; }
    // A board file that is not there would draw a card retrying "not in this project yet" forever.
    if (kind === 'board' && !projectFileExists(dirname(c.who.contextRoot), r.ref)) {
      refuse(res, 404, 'unknown_board', `no file ${r.ref} in this project: a board card draws an existing .excalidraw.md file, project-relative (a dreamcontext whiteboard opens with \`super open whiteboard <slug>\`)`);
      return;
    }
    // A media file that is not there would draw an empty "isn't there any more" card (and present it).
    if (kind === 'image' || kind === 'pdf' || kind === 'video') {
      const gone = missingMediaMessage(c, dirname(c.who.contextRoot), r.ref);
      if (gone) { refuse(res, 404, 'unknown_file', gone); return; }
    }
    if (!refs.includes(r.ref)) refs.push(r.ref);
    const t = oneLine(String(rawTitles[i] ?? '')).slice(0, MAX_TITLE).trim();
    if (t && !titles.has(r.ref)) titles.set(r.ref, t);
  }
  // What each whiteboard card opens at: a design's screens, or a place on a plain board.
  const at = str(b.at)?.trim() || undefined;
  if (b.at !== undefined && (!at || kind !== 'whiteboard' || refs.length !== 1)) { refuse(res, 400, 'invalid_args', '--at names a place on ONE plain whiteboard (kind whiteboard): an element id, a tag or a section title'); return; }
  const boards = new Map<string, Extract<BoardCard, { ok: true }>>();
  if (kind === 'whiteboard') {
    for (const ref of refs) {
      const card = await boardCard(c.who.contextRoot, ref, { keys: named.get(ref), at });
      if (!card.ok) { refuse(res, 404, at ? 'unknown_place' : 'unknown_screen', card.message); return; }
      // His own reopen of a card he closed: the same screens with the same marks, not a new look.
      const again = door !== AGENT_DOOR && refs.length === 1 ? boardCardFields(b) : {};
      boards.set(ref, again.design && card.design ? { ...card, design: again.design } : again.focus && !card.design ? { ...card, focus: again.focus } : card);
    }
  }
  if (b.asIs !== undefined && typeof b.asIs !== 'boolean') { refuse(res, 400, 'invalid_args', 'asIs is true or false'); return; }
  // An agent's page is looked at before the owner sees it (report-gate.ts); his own open never is.
  let checked: PageCheckSummary | undefined;
  if (kind === 'web' && door === AGENT_DOOR && b.asIs !== true) {
    if (typeof res.setTimeout === 'function') res.setTimeout(GATE_SOCKET_MS);
    const gate = await gatePages(c.who.contextRoot, refs);
    if (!gate.ok) { sendJson(res, 409, gate.body); return; }
    checked = gate.check;
    // `present` asks first when its pages go with other files: nothing of the set opens on a refusal.
    if (b.checkOnly === true) { ok(res, { ...(checked ? { check: checked } : {}) }); return; }
  }
  const title = refs.length === 1 && str(b.title) ? oneLine(str(b.title) as string).slice(0, MAX_TITLE) : undefined;
  const titleOf = (ref: string): string | undefined => title ?? titles.get(ref);
  /** The card's own content, replaced whole at every open: the set and its marks are the open's. */
  const setBoard = (k: SuperContainer, ref: string): void => {
    const card = boards.get(ref);
    if (!card) return;
    if (card.design) k.design = card.design; else delete k.design;
    if (card.focus) k.focus = card.focus; else delete k.focus;
    if (!k.title && card.design && card.title) k.title = card.title.slice(0, MAX_TITLE);
  };
  const groupName = str(b.group) ? cleanGroupName(b.group) : '';
  if (str(b.group) && !groupName) { refuse(res, 400, 'invalid_args', 'a group needs a name'); return; }
  // `--no-group`: the cards stand alone and the picture chain ends here.
  const noGroup = b.group === false;
  // `--for <child>`: pictures, PDFs or clips shown for that child's job, which go to Others once
  // the job moves on (tidy.ts). Media cards only, and only one of the super's children.
  const forChild = str(b.for);
  if (b.for !== undefined && !isMediaKind(kind as ContainerKind)) { refuse(res, 400, 'invalid_args', '--for links media only (kind image, pdf or video)'); return; }
  if (b.for !== undefined && (!forChild || !SESSION_ID_RE.test(forChild) || !hasChild(c.state, forChild))) {
    refuse(res, 404, 'unknown_child', '--for names none of your children (`dreamcontext super state` lists them)');
    return;
  }
  // `--present` (owner 2026-10-29: "why do you create the group but not present it"): media
  // shown as a result open AND present in the same write, laid out as `present` lays them.
  if (b.present !== undefined && typeof b.present !== 'boolean') { refuse(res, 400, 'invalid_args', 'present is true or false'); return; }
  const presentNow = b.present === true;
  if (presentNow && !isMediaKind(kind as ContainerKind) && !fromExport) { refuse(res, 400, 'invalid_args', '--present opens media only (kind image, pdf or video); other cards: `super present <card…>`'); return; }
  // A team card is its member's one card (plan-r10 1b), whatever job of it was named.
  const ids = refs.map((ref) => (kind === 'team' ? memberTeamCardId(c.state.team.find((j) => j.id === ref)?.member ?? ref) : containerIdFor(kind, ref)));
  // A live job is never opened into a group: its card floats on its own (live.ts).
  if (groupName && kind === 'chat') {
    const live = refs.filter((ref) => childIsLive(c.state, ref)).map((ref) => containerIdFor('chat', ref));
    if (live.length) { refuseLive(res, live, 'in a group'); return; }
  }
  const root = c.who.contextRoot;
  const now = Date.now();
  // One chain per vault and media kind: a PDF opened between two pictures leaves their chain be.
  const chainKey = kind === 'image' ? imageChainKey(root) : `${root}\0${kind}`;
  // Pictures opened together are one group (image-group.ts): 2+ in one call, or one call after
  // another within IMAGE_CHAIN_MS. Decided against the record inside the locked write.
  const auto = (s: SuperState): ImageGroupPlan =>
    isMediaKind(kind as ContainerKind) && !groupName && !noGroup ? planImageGroup(s, ids, refs, imageChains.get(chainKey), now, forChild, kind as ContainerKind) : null;
  // `before`: the record as it stood before a pull (below): what floated, and on its own, then.
  const plan = (s: SuperState, before: SuperState = s): { fits: boolean; limit: 'stage' | 'record'; fresh: number; fold: number; groupId: string | null; name: string; cards: string[] } => {
    const fresh = ids.filter((id) => !s.containers.some((k) => k.id === id)).length;
    const a = auto(s);
    const target = groupName ? s.groups.find((g) => g.name === groupName) : a && 'join' in a ? s.groups.find((g) => g.id === a.join) : undefined;
    // A named group resting in Others comes back to the stage: one more floating item.
    let addFloat = groupName ? (target && target.place === 'float' ? 0 : 1) : fresh;
    if (a) {
      // A picture group counts net: the group (unless it already floats) minus each picked card
      // that floated on its own until now (the lone previous picture, a re-opened one).
      // A pulled picture was no item of its own: its group still stands where it was.
      const grouped = new Set(before.groups.flatMap((g) => g.cards));
      const loose = ('join' in a ? a.cards : a.make.cards)
        .filter((id) => !grouped.has(id) && before.containers.some((k) => k.id === id && k.place === 'float')).length;
      addFloat = ('join' in a && target?.place === 'float' ? 0 : 1) - loose;
    }
    // The record counts what is left once its oldest finished cards retire (room.ts).
    const record = roomPossible(s, fresh, ids);
    // Over the cap: live jobs' chats fold into the Running group first (live.ts), so a card the
    // owner must see never waits on a stage full of running jobs. Other cards: `super stack`.
    const over = addFloat <= 0 ? 0 : floatCount(before) + addFloat - MAX_FLOAT;
    const fold = over > 0 && liveFoldRoom(before, ids) >= over ? over : 0;
    const stage = over <= 0 || fold > 0;
    const r = { fits: record && stage, limit: (record ? 'stage' : 'record') as 'stage' | 'record', fresh, fold };
    if (groupName) return { ...r, groupId: target?.id ?? newGroupId(), name: groupName, cards: ids };
    if (a && 'join' in a) return { ...r, groupId: a.join, name: '', cards: a.cards };
    if (a) return { ...r, groupId: newGroupId(), name: a.make.name, cards: a.make.cards };
    return { ...r, groupId: null, name: '', cards: ids };
  };
  // A picture shown again for a job leaves a group of another job's (or turned-down) pictures
  // first, to go with this job's new set (image-group.ts `picturesToPull`).
  const pull = (s: SuperState): SuperState => {
    if (isMediaKind(kind as ContainerKind) && !groupName) { const out = picturesToPull(s, ids, forChild); if (out.length) leaveGroups(s, out); }
    return s;
  };
  const first = plan(pull(structuredClone(c.state)), c.state);
  if (!first.fits) { door.full(res, c.state, first.limit); return; }
  let refusedBy: 'stage' | 'record' = 'record';
  let refused = false;
  let groupId: string | null = null;
  let autoGrouped = false;
  // Cards whose size the owner chose: the agent's size is not written (decided inside the
  // locked write, so an owner resize landing meanwhile still wins).
  let kept: string[] = [];
  // `--present`: whether the owner's own layout for these same cards was kept, and whether it
  // is on his screen or waits in the queue (presentCards).
  let layoutKept = false;
  let presented: { shown: boolean; at: number; of: number } = { shown: true, at: 1, of: 1 };
  // A page that could not take his panel: where it waits (queueCards).
  let pageWaits: { at: number; of: number } | null = null;
  // Touched before the write too, so a tidy pass racing it never moves what is being opened.
  touchCards(root, ids.filter((id) => c.state.containers.some((k) => k.id === id)));
  // A picture's shape, read from its header before the write (image-aspect.ts): re-read every
  // time, so a mockup overwritten at the same path gets its new shape.
  const aspects = kind === 'image' ? await imageAspects(dirname(root), refs) : new Map<string, number | undefined>();
  // The child `--for` named left the record meanwhile (an ended one past the history cap):
  // refused, never opened unlinked as if for its job.
  let childGone = false;
  const state = await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
    if (forChild && !hasChild(s, forChild)) { childGone = true; return; }
    const check = plan(pull(structuredClone(s)), s);
    if (!check.fits) { refused = true; refusedBy = check.limit; return; }
    const p = plan(pull(s));
    makeRoom(s, p.fresh, ids);
    // Decided on the record as it stood before the pull (`check`), as the stage check was.
    if (check.fold) foldLiveForRoom(s, check.fold, ids);
    groupId = p.groupId;
    autoGrouped = !!p.groupId && !groupName;
    kept = [];
    refs.forEach((ref, i) => {
      const have = s.containers.find((k) => k.id === ids[i]);
      if (have) {
        // Re-opening brings it back from Others and keeps the owner's drop position.
        if (shapeArg) have.shape = shapeArg;
        if (have.sizeBy === 'owner') { if (sizeArg) kept.push(have.id); }
        else {
          // A page is never sized under large by an agent (owner 2026-10-22).
          const next = atLeastSize(sizeArg ?? have.size ?? 'small', minSizeFor(have.kind));
          if (next === 'small') delete have.size; else have.size = next;
        }
        have.place = 'float';
        // A minimised agenda the agent opens is shown, not left in its pill (end review r1).
        delete have.min;
        if (titleOf(ref)) have.title = titleOf(ref);
        // Shown again: for the job named now, else still for the one it was shown for.
        if (forChild && s.children[forChild]) { have.forChild = forChild; have.forAt = now; }
        else if (have.forChild) have.forAt = now;
        setAspect(have, aspects);
        setBoard(have, ref);
        return;
      }
      // Its kind's opening size (the agenda, a clip, a PDF: defaultSizeFor), unless a size is named.
      const size = atLeastSize(sizeArg ?? defaultSizeFor(kind as ContainerKind), minSizeFor(kind as ContainerKind));
      s.containers.push({
        id: ids[i], kind: kind as ContainerKind, ref,
        shape: shapeArg ?? defaultShape(kind as ContainerKind),
        ...(size !== 'small' ? { size } : {}),
        place: 'float', ...(titleOf(ref) ? { title: titleOf(ref) } : {}),
        ...(forChild && s.children[forChild] ? { forChild, forAt: now } : {}),
        ...(kind === 'image' && aspects.get(ref) !== undefined ? { aspect: aspects.get(ref) } : {}),
      });
      setBoard(s.containers[s.containers.length - 1], ref);
    });
    // A page the agent opens is shown side by side at once (owner 2026-10-22: "if it adds a
    // web page as a card it should show it side by side, directly"): the first one named,
    // never inside a group, never over a presentation, and over a half page only when that
    // shows another page the agent put there (a chat, a picture, or a page HE put side by side
    // stays: owner 2026-12-06, "benim önceden açtığım rapor var hala").
    const shownNow = s.view.mode === 'half' ? s.containers.find((k) => k.id === s.view.card) : undefined;
    if (!groupId && isPageKind(kind as ContainerKind)
      && (s.view.mode === 'float' || (s.view.mode === 'half' && s.view.by !== 'owner' && (!shownNow || isPageKind(shownNow.kind))))) {
      s.view = { mode: 'half', card: ids[0] };
      // Its waiting tab from an earlier open passes: never two tabs of the same page.
      if (s.presentQueue) s.presentQueue.items = s.presentQueue.items.filter((x) => !(x.cards.length === 1 && x.cards[0] === ids[0]));
    }
    // A page that could not take his panel (his chat or picture stays side by side, a
    // presentation is on) never just floats out of sight: it waits as its own tab beside his,
    // with a dot, one click opens it (owner 2026-12-06).
    if (!groupId && !presentNow && isPageKind(kind as ContainerKind) && !viewCards(s.view).includes(ids[0])) {
      pageWaits = queueCards(s, [ids[0]], now);
    }
    // The cards design's own group mutation: a card leaves any other group (a group left
    // with one card dissolves when the record is settled).
    if (groupId) {
      applyGroupOp(s, { id: groupId, cards: p.cards, name: p.name });
      // The group is what the stage draws: it floats, wherever it rested.
      const g = s.groups.find((x) => x.id === groupId);
      if (g) g.place = 'float';
    }
    // `--present`: the group they went into is shown whole (as `super present <group>`), else
    // the cards opened; no layout named, so the cards pick it.
    if (presentNow) {
      const g = groupId ? s.groups.find((x) => x.id === groupId) : undefined;
      const shown = g ? groupPresentCards(g, s.containers) : ids.slice(0, MAX_FILMSTRIP);
      const r = presentCards(s, shown);
      layoutKept = r.kept;
      presented = r;
    }
    // The picture chain: the next image open within the window joins where this one went.
    if (isMediaKind(kind as ContainerKind)) {
      if (noGroup) imageChains.delete(chainKey);
      else imageChains.set(chainKey, { at: now, card: ids[0], group: s.groups.find((g) => g.cards.includes(ids[0]))?.id ?? null });
    }
  });
  if (childGone) { refuse(res, 404, 'unknown_child', '--for names none of your children (`dreamcontext super state` lists them)'); return; }
  if (refused) { door.full(res, state, refusedBy); return; }
  const made = ids.map((id) => state.containers.find((k) => k.id === id)).filter((k): k is NonNullable<typeof k> => !!k);
  if (made.length !== ids.length) { door.full(res, state, 'record'); return; }
  // The set an agent put in front of him is what "shown last" means (design-changes.ts).
  const notes: string[] = note ? [note] : [];
  for (const [ref, card] of boards) {
    if (!card.design || door !== AGENT_DOOR) continue;
    rememberShown(root, ref, card.design.screens);
    notes.push(shownNote(ref, card.design.screens, card.source));
  }
  // Opened by the super: touched now (tidy.ts), the group it went into too.
  touchCards(root, groupId ? [...ids, groupId] : ids);
  const group = groupId ? state.groups.find((g) => g.id === groupId) : undefined;
  // The phone has no stage: a picture opened here reaches a phone watching this Super Agent as
  // a strip in its chat (lib/super/phone-mirror.ts stageMediaFrame). Never the holder.
  if (kind === 'image' && state.session) {
    const frame = stageMediaFrame(made.map((k) => ({ ref: k.ref, ...(k.title ? { title: k.title } : {}) })));
    if (frame) findLiveChat(state.session)?.mirrorFrame?.(frame);
  }
  door.done(res, { container: made[0], containers: made, ...(group ? { group } : {}), ...(group && autoGrouped ? { autoGroup: true } : {}), ...(kept.length ? { kept } : {}), view: state.view,
    ...(presentNow && presented.shown && state.view.mode === 'present' ? { presented: { cards: state.view.cards, ...(state.view.layout ? { layout: state.view.layout } : {}), ...(layoutKept ? { kept: 'owner_layout', note: OWNER_LAYOUT_NOTE } : {}) } } : {}),
    ...(presentNow ? queuedPart(presented, ids, phoneWatching(state)) : {}),
    ...(isPageKind(kind as ContainerKind) && !groupId && !presentNow ? { where: pageWhere(state.view, ids[0], pageWaits, phoneWatching(state)) } : {}),
    ...(checked ? { check: checked } : {}),
    ...(notes.length ? { kind, note: notes.join('. ') } : {}) }, state);
}

/** Each verb's work. */
/**
 * `--for <itemId|owner>` (plan-r10 1): whose work a member Super's child or question is: the
 * owner's, or one of its open `request` items (main Super's work, `main:<item>`). The project's own
 * Super has one audience and takes no `--for`. Absent = no origin named (the issuing turn's, A2).
 */
function workForArg(c: Pick<SuperCaller, 'superId' | 'state'>, b: Record<string, unknown>):
  { origin?: SuperWorkOrigin } | { error: string; status: number; message: string } {
  if (b.for === undefined) return {};
  const raw = str(b.for);
  if (c.superId === 'main') return { error: 'invalid_args', status: 400, message: '--for is a member Super\'s flag: the project\'s Super Agent works for the owner' };
  if (raw === 'owner') return { origin: 'owner' };
  const item = raw ? c.state.queue.find((q) => q.id === raw && q.kind === 'request') : undefined;
  if (!item) return { error: 'unknown_item', status: 404, message: '--for names `owner` or one of your requests (`dreamcontext super state`)' };
  if (item.state === 'done') return { error: 'already_done', status: 409, message: 'that request is already closed' };
  const origin = parseWorkOrigin(`main:${item.id}`);
  return origin ? { origin } : { error: 'unknown_item', status: 404, message: 'that request cannot be named' };
}

/**
 * THE switch of `super team ask`. Live since Wave 3 (the window, or with no window the server's wake, spawns a member's Super when its
 * record holds `pending` items): `request` = a request in the member's OWN Super (plan-r10 1), shown
 * on its stage as "Super Agent'tan", closed by its `super team done`. `say` = the Wave 1 headless
 * chain, kept only for tests of that machinery: in-flight Wave 1 headless team jobs keep their own
 * card and watch (`checkTeamJob`) until they end (plan-r10 5), whatever this says, and routines,
 * apps and CLI `agents say` never came through here (plan-r10 4).
 */
export const TEAM_ASK_ROUTE: 'request' | 'say' = 'request';
let teamAskRoute: 'request' | 'say' = TEAM_ASK_ROUTE;
/** Tests pick a route explicitly; null puts TEAM_ASK_ROUTE back. */
export function setTeamAskRouteForTest(route: 'request' | 'say' | null): void { teamAskRoute = route ?? TEAM_ASK_ROUTE; }

// A member's name for its announce and its event lines (inbox.ts), read from its manifest.
setMemberTitleSource((root, slug) => {
  try { return memberCallState(root, slug).manifest?.title || slug; } catch { return slug; }
});

/**
 * `super team ask` (plan-r10 1, Wave 2): a `request` item in the MEMBER's own Super queue. The
 * member is judged on EVERY request the way `sayToAgent` judges it (missing 404, a colleague's 403,
 * off 409 `say_disabled`, waiting for its card 409 `say_unapproved`): nothing is queued then. Its
 * record is born on the first request; the 21st open request is 429 `member_queue_full`. Main's
 * record gets a team job naming the request: the member's ONE card reads the member's record.
 */
/**
 * A member's request text with what binds it (K1, K3): the place he wants the result and the
 * task's whole decision ledger. A ledger that would push the request past MAX_REQUEST_TEXT is
 * named by its path instead, never cut silently. Exported for tests.
 */
export function teamJobText(root: string, vault: string, text: string, target: WhereTarget | undefined, task: string | undefined): string {
  const parts = [text];
  if (target) parts.push(whereBriefLine(target));
  if (task) {
    const ledger = taskDecisionsBlock(root, vault, task);
    const pointer = `The owner's decisions for task ${task} bind this job: read _dream_context/state/${task}.md, section "Constraints & Decisions", before you start.`;
    if (ledger) parts.push(parts.join('\n\n').length + ledger.length + 2 <= MAX_REQUEST_TEXT ? ledger : pointer);
  }
  return parts.join('\n\n');
}

/** One job he gave a member under a post, for the Super Agent: his words are fenced like any text. */
function postJobLine(vault: string, q: SuperQueueItem): string {
  return `- ${q.thread!.ref} (${q.acceptedAt !== undefined || q.state === 'delivered' ? 'working on it' : 'waiting'}): ${wrapUntrusted(vault, oneLine(q.owner?.own ?? '').slice(0, 300))}`;
}

/** What he gave this project's members under their posts and is still open: `super state` shows it
 *  before the Super Agent hands the same work out. */
async function postJobsOf(root: string, vault: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const slug of await listMemberSupers(root)) {
    let s: SuperState;
    try { s = await readSuperState(root, superIdOfMember(slug), superSanitizeOpts()); } catch { continue; }
    for (const q of openPostJobs(s)) {
      out.push({
        member: slug, post: q.thread!.ref, item: q.id, since: q.createdAt,
        status: q.acceptedAt !== undefined || q.state === 'delivered' ? 'working' : 'waiting',
        said: wrapUntrusted(vault, oneLine(q.owner?.own ?? '').slice(0, 300)),
      });
    }
  }
  return out;
}

async function teamAskRequest(
  c: SuperCaller, b: Record<string, unknown>, res: ServerResponse, member: string, text: string,
  originRef: string | undefined, light: boolean, override: SpawnModelOverride | null, bind: { target?: WhereTarget; task?: string; post?: string | null } = {}, outward?: OutwardGrant, claim?: GrantClaim,
): Promise<void> {
  const root = c.who.contextRoot;
  const vault = vaultNameOf(root);
  let call: ReturnType<typeof memberCallState>;
  try { call = memberCallState(root, member); } catch (err) {
    refuse(res, 409, 'say_refused', wrapUntrusted(vault, (err as Error).message));
    return;
  }
  if (call.state === 'missing') {
    await closeApprovalsFor(root, member);
    refuse(res, 404, 'unknown_member', `no AI Team member "${member}" in this project (\`dreamcontext agents list\`)`);
    return;
  }
  if (call.state === 'not_owner') { refuse(res, 403, 'not_owner', 'this member belongs to a teammate and is read-only here'); return; }
  if (call.state === 'off') {
    await closeApprovalsFor(root, member);
    refuse(res, 409, 'say_disabled', wrapUntrusted(vault, `${call.manifest?.title || member} is turned off. Tell the owner; he turns it on.`));
    return;
  }
  if (call.state === 'needs-approval') {
    const ownerText = `${member} waits for its one approval card (on its stage, and in "Üyeleri yönet"), so the Super Agent cannot give it a job. Open the card there, then tell the Super Agent.`;
    let item: string | null = null;
    await writeSuper(root, c.superId, (s) => { item = askOwnerToApprove(s, member, ownerText); });
    refuse(res, 409, 'say_unapproved', `${wrapUntrusted(vault, `${member} is not approved on this machine.`)} You cannot approve it: the owner does, on its approval card (its stage, or "Üyeleri yönet"). His queue strip asks him now; give the job again once he says so.`, { item });
    return;
  }
  const born = await ensureMemberSuper(root, member, undefined, { stopSuper: stopMemberSuper });
  if (!born.ok) { refuse(res, born.status, born.error, born.message); return; }
  const memberId = born.superId;
  if (openRequests(born.state) >= MAX_OPEN_REQUESTS) {
    refuse(res, 429, 'member_queue_full', `${member} already has ${MAX_OPEN_REQUESTS} open jobs from you; wait until it closes some`);
    return;
  }
  // One yes, one job (owner 26 Dec): he may have given this work under the member's post already. Which
  // post this job comes from is the Super's to say, never guessed from the words.
  const underPosts = openPostJobs(born.state);
  if (underPosts.length && bind.post === undefined) {
    refuse(res, 409, 'post_jobs_open', `${member} is already on what the owner gave it under its posts in Threads (below), so nothing was sent. The same work: ask again with \`--post <ref>\`, and it joins that job. Other work: \`--post none\`, and it starts beside.\n${underPosts.map((q) => postJobLine(vault, q)).join('\n')}`,
      { postJobs: underPosts.map((q) => ({ ref: q.thread!.ref, item: q.id })) });
    return;
  }
  const joined = bind.post ? underPosts.find((q) => q.thread!.ref === bind.post) : undefined;
  let settings: { model: string | null; effort: string | null } = { model: null, effort: null };
  try { settings = call.manifest ?? settings; } catch { /* its own pick stands */ }
  const used = spawnModel(settings as Parameters<typeof spawnModel>[0], override);
  const requestId = newQueueId();
  // His message this job answers (C5): only as THIS Super's conversation recorded it in the ledger.
  const relayed = originRef && c.state.session ? findRelayedTurn(originRef, c.state.session) : null;
  let queued = false;
  let repeatedReq: string | null = null;
  const sameText = foldCard(text);
  // One card, one step (K4): taken in the record's lock before the request carries it.
  const stamp = await takeClaim(root, c.superId, claim);
  if (stamp === null) { refuse(res, 409, 'outward_needs_owner', CLAIM_TAKEN); return; }
  await writeSuper(root, memberId, (s) => {
    // D6: the same job to the same member, still open, is that job: never a second one.
    const twin = s.queue.find((q) => q.kind === 'request' && q.global !== true && q.state !== 'done' && typeof q.text === 'string' && foldCard(q.text) === sameText);
    if (twin) { repeatedReq = twin.id; return; }
    if (!s.session || openRequests(s) >= MAX_OPEN_REQUESTS) return;
    s.queue.push({
      id: requestId, sessionId: s.session, kind: 'request', state: 'pending', createdAt: Date.now(), text,
      ...(relayed ? { owner: relayed } : {}),
      ...(bind.post ? { post: bind.post } : {}),
      ...(outward ? { outward } : {}),
      ...(othersTurn(c) ? { others: true as const } : {}),
      ...(override?.model ? { model: override.model } : {}), ...(override?.effort ? { effort: override.effort } : {}),
      ...(light ? { light: true as const } : {}),
    });
    queued = true;
  });
  if (!queued) await giveBackClaim(root, c.superId, claim, stamp);
  if (repeatedReq) {
    const job = c.state.team.find((j) => j.request === repeatedReq);
    ok(res, { ...(job ? { job: job.id } : {}), member, request: repeatedReq, id: repeatedReq, repeated: true, note: 'that job is already open with this member: nothing was sent again' });
    return;
  }
  if (!queued) { refuse(res, 429, 'member_queue_full', `${member} already has ${MAX_OPEN_REQUESTS} open jobs from you`); return; }
  // The member's ONE conversation (plan-r10 1b): its request root, when it has one, is followed up
  // on the same card; a Wave 1 headless root keeps its own card job and this one starts the chain.
  const chainRoot = memberRoot(c.state, member);
  const followUp = chainRoot?.request ? chainRoot : null;
  const job: SuperTeamJob = {
    id: newTeamJobId(), member, runId: new Date().toISOString(), jobKind: 'run', queued: false,
    brief: oneLine(str(b.brief) ?? firstLine(text, MAX_BRIEF)).slice(0, MAX_BRIEF), startedAt: Date.now(),
    request: requestId, open: true,
    ...(bind.target ? { target: bind.target } : {}), ...(bind.task ? { task: bind.task } : {}), ...(bind.post ? { post: bind.post } : {}),
    ...(followUp ? { followUpOf: followUp.id, by: 'super' as const } : {}),
    ...(used.model ? { model: used.model } : {}), ...(used.effort ? { effort: used.effort } : {}), ...(light ? { light: true as const } : {}),
    ...(ownersTurn(c) || originRef ? { awaited: true as const } : {}),
    ...(originRef ? { origin: originRef } : {}),
    ...(othersTurn(c) ? { others: true as const } : {}),
  };
  await writeSuper(root, c.superId, (s) => recordTeamJob(s, job));
  void pumpSuper(root, memberId);
  ok(res, {
    job: job.id, member, request: requestId, queued: true, status: 'queued',
    ...(joined ? { joined: joined.id, note: 'the member is already on this work from the owner\'s own words under that post: this joins it, nothing is started a second time' } : {}),
    // Whether his message rides to the member as his own words (`<owner-relay>`), and why not.
    ...(originRef ? { relayed: !!relayed, ...(relayed ? {} : { relay: 'his message was not found in this Super\'s conversation (a ref from an earlier session finds none): the member reads your text only' }) } : {}),
    ...(job.model ? { model: job.model } : {}), ...(job.effort ? { effort: job.effort } : {}), ...(light ? { light: true } : {}),
  });
}

/**
 * A member Super's question about main's request (plan-r10 1): its ask stays in its own queue
 * (closed by main's reply) and a `question` item lands in MAIN's queue on the request's team job;
 * nothing reaches the owner.
 */
async function askMainSuper(c: SuperCaller, res: ServerResponse, spec: SuperAskSpec, text: string, audience: `main:${string}`): Promise<void> {
  const root = c.who.contextRoot;
  const slug = memberOfSuperId(c.superId);
  const requestId = audience.slice('main:'.length);
  const req = c.state.queue.find((q) => q.id === requestId && q.kind === 'request' && q.state !== 'done');
  if (!slug || !req) { refuse(res, 404, 'unknown_item', 'that request is not open in your queue'); return; }
  const main = await readSuperState(root, 'main', superSanitizeOpts());
  const job = main.team.find((j) => j.request === requestId && j.member === slug);
  if (!main.enabled || !main.session || !job) { refuse(res, 409, 'no_super', 'the Super Agent that gave this job is not running; ask the owner (`--for owner`)'); return; }
  const session = c.state.session as string;
  const askId = newQueueId();
  await writeSuper(root, c.superId, (s) => {
    s.queue.push({ id: askId, sessionId: session, kind: 'ask', state: 'pending', createdAt: Date.now(), ownerText: text, ask: spec, workOrigin: audience, ...(othersTurn(c) ? { others: true as const } : {}) });
  });
  let added = false;
  await writeSuper(root, 'main', (s) => {
    if (!s.enabled || !s.session || !s.team.some((j) => j.id === job.id)) return;
    s.queue.push({ id: newQueueId(), sessionId: s.session, kind: 'question', state: 'pending', createdAt: Date.now(), team: job.id, answers: askId, text });
    added = true;
  });
  if (added) void pumpSuper(root);
  ok(res, { item: askId, asked: true, audience: 'main', reached: added });
}

/**
 * `super team answer <item>` on a `member` mirror: the member's own `super ask` gets the Super
 * Agent's answer as a `reply` in its queue (its words, never the owner's: a member that needs HIS
 * word keeps waiting for it on his card). A child's question, a permission or a card only he can
 * act on is his: refused with where it waits.
 */
async function answerMemberMirror(c: SuperCaller, res: ServerResponse, mirror: SuperQueueItem, text: string, after: string | null): Promise<void> {
  if (mirror.state === 'done') { refuse(res, 409, 'already_done', 'that question is already answered'); return; }
  if (mirror.of !== 'ask' || !mirror.member || !mirror.answers) {
    refuse(res, 409, 'owner_only', 'only the owner answers this one (a child\'s question, a permission or a card only he can act on): it waits on his bar (a permission or a card only he can act on is also on Telegram while he is away; the question of a job never is). Tell him in one line which member waits and why');
    return;
  }
  const root = c.who.contextRoot;
  const memberId = superIdOfMember(mirror.member);
  // `--after` needs the job of the member's ask: its request from main, and main's team job of it.
  let link: { child: string; team: string; request: string } | null = null;
  if (after !== null) {
    let request = '';
    try {
      const ms = await readSuperState(root, memberId, superSanitizeOpts());
      const ask = ms.queue.find((q) => q.id === mirror.answers && q.kind === 'ask');
      request = ask?.workOrigin?.startsWith('main:') ? ask.workOrigin.slice('main:'.length) : '';
    } catch { request = ''; }
    const job = request ? c.state.team.find((j) => j.member === mirror.member && j.request === request) : undefined;
    if (!job) { refuse(res, 409, 'not_your_job', '--after links a child to a job you gave this member; this question is not about one. Answer without --after and tell it the result yourself when it comes'); return; }
    const child = afterChildRefusal(c, res, after);
    if (!child) return;
    link = { child, team: job.id, request };
  }
  let replied = false;
  await writeSuper(root, memberId, (s) => {
    const ask = s.queue.find((q) => q.id === mirror.answers && q.kind === 'ask' && q.state !== 'done');
    if (!s.session || !ask) return;
    // The Super's words, never marked the owner's (a reply `workOrigin: 'owner'` is his own answer).
    s.queue.push({
      id: newQueueId(), sessionId: s.session, kind: 'reply', state: 'pending', createdAt: Date.now(),
      text: text.slice(0, MAX_REQUEST_TEXT), answers: ask.id, ...(ask.workOrigin && ask.workOrigin !== 'owner' ? { workOrigin: ask.workOrigin } : {}),
      ...(link ? { promise: 'after' as const } : {}),
    });
    if (link) markAwaitsMain(s, link.request);
    replied = true;
  });
  if (!replied) { refuse(res, 409, 'already_done', 'the member\'s question is already closed'); return; }
  // Answered inside its window: it never rings on any surface (K9).
  superAnsweredFirst(mirror.id, mirror.answers);
  await writeSuper(root, c.superId, (s) => {
    const q = s.queue.find((x) => x.id === mirror.id); if (q) q.state = 'done';
    if (link) linkChildReport(s, link.child, { member: mirror.member as string, request: link.request, team: link.team, at: Date.now() });
  });
  void pumpSuper(root, memberId);
  ok(res, { item: mirror.id, answered: true, member: mirror.member, ...(link ? { after: link.child } : {}) });
}

/**
 * `team answer --after <child>` (uye-bekleme-haber, owner 2026-12-05): the child whose result the
 * answer promises. One of main's own children that still runs, and not already promised to
 * another job; else refused (the answer is not sent), and null.
 */
function afterChildRefusal(c: SuperCaller, res: ServerResponse, after: string): string | null {
  const ch = after ? c.state.children[after] : undefined;
  if (!after || !ch || after === c.state.session) { refuse(res, 404, 'unknown_child', `--after names one of your children (\`dreamcontext super state\`); nothing was sent`); return null; }
  if (ch.endedAt !== undefined || ch.row === 'done' || ch.row === 'stuck') {
    refuse(res, 409, 'child_finished', 'that child already finished: put its result in the answer itself (`super read <child>`), without --after; nothing was sent');
    return null;
  }
  if (ch.reportTo) { refuse(res, 409, 'already_linked', `that child's result is already promised to ${ch.reportTo.member}'s job; nothing was sent`); return null; }
  return after;
}

/** The member's request waits on main's child from now (its turn ending is no stall). */
function markAwaitsMain(s: SuperState, request: string): void {
  const req = s.queue.find((q) => q.id === request && q.kind === 'request' && q.state !== 'done');
  if (req) req.awaitsMain = Date.now();
}

function linkChildReport(s: SuperState, child: string, to: { member: string; request: string; team: string; at: number }): void {
  const ch = s.children[child];
  if (ch && !ch.reportTo) ch.reportTo = to;
}

/** The project a `super project` call names: its registered name, or its folder (`~/` allowed). */
function projectOfArg(arg: string, home: string = homedir()): { name: string; contextRoot: string } | null {
  const vaults = listVaults(home);
  const named = vaults.find((v) => v.name === arg) ?? vaults.find((v) => v.name.toLowerCase() === arg.toLowerCase());
  const path = arg === '~' ? home : arg.startsWith('~/') ? join(home, arg.slice(2)) : arg;
  const v = named ?? (isAbsolute(path) ? vaultAtPath(path, vaults) : undefined);
  if (!v || isReservedVaultName(v.name) || isGlobalHomePath(v.path, home)) return null;
  const contextRoot = join(v.path, '_dream_context');
  return existsSync(contextRoot) ? { name: v.name, contextRoot } : null;
}

/**
 * `super project <project> <job>` (owner 14 Dec: "global team'deki agent neden iş yapamıyor veya
 * paslayamıyor"): a global member's OWN chat in the Global team runs the owner's job in a project
 * without him moving. The job is a `request` in the member's own Super IN THAT PROJECT (born like a
 * `team ask` does it), so it runs with that project's brain, tools and helpers, woken with no
 * window; its `team done` comes back to the Global chat as a `project-result` event. Nothing to
 * approve beyond what the member already needs in that project.
 */
async function projectAskVerb(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse): Promise<void> {
  const slug = memberOfSuperId(c.superId);
  if (!slug || !isGlobalHomePath(dirname(c.who.contextRoot))) {
    refuse(res, 403, 'global_only', 'only a global member\'s own chat in the Global team starts a job in a project this way; inside a project, do the work here (`super delegate`)');
    return;
  }
  const arg = typeof b.project === 'string' ? b.project.trim() : '';
  const text = typeof b.text === 'string' ? b.text : '';
  if (!arg) { refuse(res, 400, 'invalid_args', 'name the project (its name in the side menu, or its folder)'); return; }
  if (!text.trim()) { refuse(res, 400, 'invalid_args', 'write the job'); return; }
  if (text.length > MAX_REQUEST_TEXT) {
    refuse(res, 400, 'text_too_long', `the job is ${text.length} characters; at most ${MAX_REQUEST_TEXT} reach the project, so nothing was sent. Shorten it to what the job needs`);
    return;
  }
  const project = projectOfArg(arg);
  if (!project) {
    const names = listVaults().filter((v) => !isReservedVaultName(v.name)).map((v) => v.name);
    refuse(res, 404, 'unknown_project', `no project "${arg.slice(0, 80)}" on this Mac. Its projects: ${names.join(', ') || '(none)'}`);
    return;
  }
  const root = project.contextRoot;
  // A project agent (or automation) with this slug shadows the global member there: the job would
  // run as that other agent and its result would come back here as this member's.
  if (!isGlobalAgentHere(root, slug)) {
    refuse(res, 409, 'slug_taken', `${project.name} has its own agent named "${slug}", so you cannot run there as yourself; nothing was started. Tell the owner in one sentence`);
    return;
  }
  const born = await ensureMemberSuper(root, slug, undefined, { stopSuper: stopMemberSuper });
  if (!born.ok) {
    const why = born.error === 'member_unapproved'
      ? `you wait for your approval card in ${project.name} (its Team page): tell the owner in one sentence, nothing was started`
      : born.error === 'member_off' ? `you are turned off in ${project.name}: tell the owner, nothing was started` : born.message;
    refuse(res, born.status, born.error, why);
    return;
  }
  const memberId = born.superId;
  const picked = parseModelOverride(b, agentModelChoices());
  if (!picked.ok) { refuse(res, 400, 'invalid_args', picked.message); return; }
  const requestId = newQueueId();
  const sameText = foldCard(text);
  let queued = false;
  let repeated: string | null = null;
  let full = false;
  await writeSuper(root, memberId, (s) => {
    // The same job, still open there, is that job: never a second one.
    const twin = s.queue.find((q) => q.kind === 'request' && q.global === true && q.state !== 'done' && typeof q.text === 'string' && foldCard(q.text) === sameText);
    if (twin) { repeated = twin.id; return; }
    if (!s.session) return;
    if (openRequests(s) >= MAX_OPEN_REQUESTS) { full = true; return; }
    s.queue.push({
      id: requestId, sessionId: s.session, kind: 'request', state: 'pending', createdAt: Date.now(), text, global: true, ...(othersTurn(c) ? { others: true as const } : {}),
      ...(picked.override?.model ? { model: picked.override.model } : {}), ...(picked.override?.effort ? { effort: picked.override.effort } : {}),
    });
    queued = true;
  });
  if (repeated) { ok(res, { project: project.name, member: slug, request: repeated, repeated: true, note: 'that job is already open there: nothing was sent again; its result comes to this chat' }); return; }
  if (full) { refuse(res, 429, 'member_queue_full', `you already have ${MAX_OPEN_REQUESTS} open jobs in ${project.name}; wait until one closes`); return; }
  if (!queued) { refuse(res, 409, 'member_unborn', `your chat in ${project.name} could not be started`); return; }
  void pumpSuper(root, memberId);
  ok(res, {
    project: project.name, member: slug, request: requestId, status: 'started',
    note: `it runs now in ${project.name}, as you, with that project's brain, tools and helpers. Tell the owner in one sentence that it started there; its result comes back to this chat by itself (event=project-result)`,
  });
}

/** Verbs only the project's own Super may run, and verbs only a member's Super may run. */
const MAIN_ONLY_VERBS: Partial<Record<SuperVerb, { error: string; message: string }>> = {
  'team-ask': { error: 'member_cannot_assign', message: 'a member\'s Super does not give other members work: tell whoever gave you this job what it needs' },
  'team-answer': { error: 'main_only', message: 'only the project\'s Super Agent answers a member\'s question' },
  adopt: { error: 'main_only', message: 'a member\'s Super never adopts a chat: open your own children with `super delegate`' },
  schedule: { error: 'main_only', message: 'only the project\'s Super Agent sets the owner\'s scheduled jobs' },
  'thread-channel': { error: 'main_only', message: 'only the project\'s Super Agent, or the owner, opens a channel or says whose it is' },
  'team-cancel': { error: 'main_only', message: 'only the project\'s Super Agent cancels a job it gave a member; you close yours with `super team done`' },
};
const MEMBER_ONLY_VERBS: Partial<Record<SuperVerb, { error: string; message: string }>> = {
  'team-done': { error: 'member_only', message: 'only a member\'s Super closes the request it was given' },
  'team-tell': { error: 'member_only', message: 'only an AI Team member tells the Super Agent something this way; you are the Super Agent' },
  'project-ask': { error: 'global_only', message: 'only a global member\'s own chat in the Global team starts a job in a project this way; here, do the work yourself (`super delegate`) or give it to a member (`super team ask`)' },
};

/** Why `superId` may not run `verb` (403), or null. */
export function superVerbRefusal(superId: SuperId, verb: SuperVerb): { error: string; message: string } | null {
  return (superId === 'main' ? MEMBER_ONLY_VERBS[verb] : MAIN_ONLY_VERBS[verb]) ?? null;
}

export const SUPER_VERB_HANDLERS: Record<SuperVerb, SuperVerbHandler> = {
  // Threads (plan threads C3): a Super posts, and answers under a post, into ITS OWN vault only.
  'thread-post': async (c, b, res) => {
    const out = await threadPostVerb(c, b);
    if (out.ok) ok(res, out.result); else refuse(res, out.status, out.error, out.message);
  },
  'thread-reply': async (c, b, res) => {
    const out = await threadReplyVerb(c, b);
    if (out.ok) ok(res, out.result); else refuse(res, out.status, out.error, out.message);
  },
  'thread-channel': async (c, b, res) => {
    const out = threadChannelVerb(c, b);
    if (out.ok) ok(res, out.result); else refuse(res, out.status, out.error, out.message);
  },
  'team-done': async (c, b, res) => {
    // A member's Super closes a `request` main Super gave it (plan-r10 1): `done` + its result, once.
    // Main's one event line about it is Wave 2 step A2.
    const id = str(b.item);
    const result = typeof b.result === 'string' ? b.result.trim() : '';
    if (!id || !QUEUE_ID_RE.test(id)) { refuse(res, 404, 'unknown_item', 'name one of your requests (`dreamcontext super state`)'); return; }
    if (!result) { refuse(res, 400, 'invalid_args', 'write the result in a few lines'); return; }
    const have = c.state.queue.find((q) => q.id === id && q.kind === 'request');
    if (!have) { refuse(res, 404, 'unknown_item', 'name one of your requests (`dreamcontext super state`)'); return; }
    if (have.state === 'done') { refuse(res, 409, 'already_done', 'that request is already closed'); return; }
    let closed = false;
    let already = false;
    await writeSuper(c.who.contextRoot, c.superId, (s) => {
      const q = s.queue.find((x) => x.id === id && x.kind === 'request');
      if (!q) return;
      if (q.state === 'done') { already = true; return; }
      // Its questions to main close with it: a later ask to main is never stuck on ask_open.
      closed = closeMemberRequestDraft(s, id, result);
    });
    if (already) { refuse(res, 409, 'already_done', 'that request is already closed'); return; }
    if (!closed) { refuse(res, 404, 'unknown_item', 'that request is gone'); return; }
    // Main Super hears it once: one event line with the result (its card turns done).
    const slug = memberOfSuperId(c.superId);
    if (slug) await noteRequestDone(c.who.contextRoot, slug, id, result.slice(0, MAX_REQUEST_RESULT)).catch(() => false);
    ok(res, { item: id, closed: true });
  },
  'team-tell': async (c, b, res) => {
    // A member starts a message to the project's Super Agent (owner 2026-11-19): one event line on
    // main, its text the member's (fenced there), never an instruction and never the owner's words.
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!text) { refuse(res, 400, 'invalid_args', 'write what the Super Agent should know'); return; }
    const slug = memberOfSuperId(c.superId);
    if (!slug) { refuse(res, 403, 'member_only', 'only an AI Team member tells the Super Agent something this way'); return; }
    const forItem = b.for === undefined || b.for === null || b.for === '' ? undefined : str(b.for);
    if (forItem !== undefined && (!forItem || !QUEUE_ID_RE.test(forItem) || !c.state.queue.some((q) => q.id === forItem && q.kind === 'request'))) {
      refuse(res, 404, 'unknown_item', '--for names one of the Super Agent\'s requests to you (`dreamcontext super state`); leave it out for anything else');
      return;
    }
    // The owner's own turn of his conversation with this member: he asked it to pass this on.
    const ownerAsked = ownersTurn(c) && !!c.state.session && memberTurnOrigin(c.state.session) === 'owner';
    const told = await noteMemberToMain(c.who.contextRoot, slug, text, { ...(forItem ? { forRequest: forItem } : {}), ownerAsked, others: othersTurn(c) });
    if (told === 'super_off') { refuse(res, 409, 'super_off', 'the project\'s Super Agent is not running: tell the owner yourself, in your own chat'); return; }
    if (told === 'unknown_item') { refuse(res, 404, 'unknown_item', 'the Super Agent no longer holds that job; leave --for out'); return; }
    ok(res, { told: true, ...(forItem ? { for: forItem } : {}), ...(ownerAsked ? { ownerAsked: true } : {}) });
  },
  'project-ask': async (c, b, res) => {
    await projectAskVerb(c, b, res);
  },
  'team-answer': async (c, b, res) => {
    // Main Super answers a member's question about a job it gave (plan-r10 1): the question lands in
    // main's queue and the answer goes back as a `reply` item. Both halves are Wave 2 step A2; until
    // then no member question exists in main's queue, so every item is unknown here.
    const id = str(b.item);
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!id || !QUEUE_ID_RE.test(id)) { refuse(res, 404, 'unknown_item', 'name a member\'s question in your queue (`dreamcontext super state`)'); return; }
    if (!text) { refuse(res, 400, 'invalid_args', 'write the answer'); return; }
    // Same line as `team ask`: the member's queue keeps MAX_REQUEST_TEXT, so a longer answer is
    // refused whole, never cut on its way.
    if (text.length > MAX_REQUEST_TEXT) {
      refuse(res, 400, 'text_too_long', `the answer is ${text.length} characters; at most ${MAX_REQUEST_TEXT} reach a member, so nothing was sent. Put the long part in a file and answer with its path`);
      return;
    }
    // A member's question to the OWNER, mirrored into this queue (owner 2026-11-10): the Super may
    // answer it like a child's, as its own words; what only he decides stays his.
    // `--after <child>`: the child of yours whose result this answer promises (uye-bekleme-haber).
    const after = b.after === undefined || b.after === null || b.after === '' ? null : (str(b.after) ?? '');
    const mirror = c.state.queue.find((q) => q.id === id && q.kind === 'member');
    if (mirror) { await answerMemberMirror(c, res, mirror, text, after); return; }
    const item = c.state.queue.find((q) => q.id === id && q.kind === 'question' && !!q.team && !!q.answers);
    const job = item ? c.state.team.find((j) => j.id === item.team && !!j.request) : undefined;
    if (!item || !job) { refuse(res, 404, 'unknown_item', 'no member question with that id waits in your queue'); return; }
    if (item.state === 'done') { refuse(res, 409, 'already_done', 'that question is already answered'); return; }
    const child = after === null ? null : afterChildRefusal(c, res, after);
    if (after !== null && !child) return;
    const root = c.who.contextRoot;
    const memberId = superIdOfMember(job.member);
    const request = job.request as string;
    let replied = false;
    // The reply goes to the MEMBER's queue (never a user message there); main's question closes.
    await writeSuper(root, memberId, (s) => {
      if (!s.session) return;
      s.queue.push({
        id: newQueueId(), sessionId: s.session, kind: 'reply', state: 'pending', createdAt: Date.now(),
        text: text.slice(0, MAX_REQUEST_TEXT), answers: item.answers as string, workOrigin: `main:${request}`,
        ...(child ? { promise: 'after' as const } : {}),
      });
      if (child) markAwaitsMain(s, request);
      replied = true;
    });
    if (!replied) { refuse(res, 409, 'member_gone', 'that member has no Super record any more'); return; }
    await writeSuper(root, c.superId, (s) => {
      const q = s.queue.find((x) => x.id === id); if (q) q.state = 'done';
      if (child) linkChildReport(s, child, { member: job.member, request, team: job.id, at: Date.now() });
    });
    void pumpSuper(root, memberId);
    ok(res, { item: id, answered: true, member: job.member, ...(child ? { after: child } : {}) });
  },
  state: async (c, _b, res) => {
    const root = c.who.contextRoot;
    const vault = vaultNameOf(root);
    const now = Date.now();
    const children: Record<string, Record<string, unknown>> = {};
    const status: Array<Record<string, unknown>> = [];
    const testsOf = childTestMinutes(now);
    for (const [sid, ch] of Object.entries(c.state.children)) {
      const e = getChat(sid);
      // Open background shells (stopped, silent and server ones never count): `background` while
      // its row has not settled; once its done went, the status is the plain activity and the
      // count stays on the line (owner 2026-12-03: a finished child read `background` for good).
      const bgCount = openShellCount(e, now);
      const live = liveChildStatus(ch, e ? activityOf(e, now) : null, parkedSince(sid) !== null, bgCount > 0 && ch.row !== 'done');
      const { line: last, limit } = childLastLine(e?.lastAssistantText ?? [], live);
      const bgSince = bgCount > 0 && e?.lastTurn ? Date.parse(e.lastTurn.endedAt) : Number.NaN;
      const row = {
        status: live,
        // Its turn ended, its background work did not (super-sessiz-kalmaz D3a): how many and since when.
        ...(bgCount > 0 && live !== 'gone' && live !== 'ended' && live !== 'parked' ? { background: { count: bgCount, ...(Number.isFinite(bgSince) ? { since: owedClock(bgSince) } : {}) } } : {}),
        // What it runs on: the tool (absent in the record = Claude) and the model its own
        // `system/init` reported, else the one it was started with (`default`: not known yet).
        tool: ch.tool ?? defaultToolId(),
        model: ch.model ?? 'default',
        ...(ch.endedAt !== undefined ? { endedAt: ch.endedAt } : {}),
        elapsedMs: Math.max(0, now - ch.startedAt),
        lastLine: last ? wrapUntrusted(vault, last.length > 600 ? `${last.slice(0, 600)}…` : last) : '',
        ...(last.length > 600 ? { lastLineCut: `cut at 600 of ${last.length} characters; the whole reply: dreamcontext super read ${sid}` } : {}),
        ...(limit ? { limit: wrapUntrusted(vault, limit) } : {}),
        // What it asks right now, from its own process (the registry), so the Super can settle
        // it with `super answer <child> <requestId> <option>` whatever the queue says.
        asking: askingRow(e, vault),
        // Today's checks in its worktree: minutes waiting in line and running, and full runs past a red on purpose.
        ...(ch.worktree ? { testsToday: testsOf(ch.worktree, ch.branch) } : {}),
      };
      // The live row rides on the child itself; `status[]` stays for older readers.
      children[sid] = { ...ch, brief: ch.brief ? wrapUntrusted(vault, ch.brief) : '', ...(ch.startError ? { startError: wrapUntrusted(vault, ch.startError) } : {}), ...(ch.outward ? { outward: outwardView(vault, ch.outward) } : {}), ...row };
      status.push({ sessionId: sid, ...row, ...(ch.worktree ? { worktree: ch.worktree, branch: ch.branch } : {}) });
    }
    let machine: unknown = null;
    let facts: CapacityFacts | null = null;
    try { facts = await readCapacityFactsForState(); } catch { facts = null; }
    // The largest leftovers on disk (last measurement; the next one runs in the background).
    if (facts) {
      const left = cachedLeftovers(() => defaultPlaces([dirname(root)]));
      // Folder names under a worktree are a child's to choose: fenced like every child string (D10).
      const leftovers = left.top.map((r) => ({ ...r, path: wrapUntrusted(vault, r.path) }));
      // `notes`: the lines the machine crossed, information only (owner, 2026-10-21): they never
      // hold a delegate and owe the owner no message.
      const light = await lightModeNow(facts, readMachineFacts);
      const notes = machineNotes(machineRoom(facts, { lightMode: light.on }), light, facts.heat);
      // The last automatic clean on this Mac (auto-clean.ts): what went, in one line.
      const auto = await lastAutoClean();
      const autoClean = auto ? { at: auto.at, trigger: auto.trigger, line: auto.line, freeAfter: auto.freeAfter } : null;
      machine = { ...facts, claudeSessionsMeans: CLAUDE_SESSIONS_MEANS, notes, leftovers, leftoversMeasuredAt: left.measuredAt, autoClean };
    }
    // Container titles can be child text (an adopted chat's tab title or last reply): fenced
    // like every other child-derived string (D10).
    const containers = c.state.containers.map((k) => (k.title ? { ...k, title: wrapUntrusted(vault, k.title) } : k));
    const fenceQ = (q: SuperState['queue'][number]) => fenceQueueItem(vault, q);
    const settled = await settleApprovals(root, c.state);
    const head = superQueueHead(settled);
    const team = settled.team.map((j) => teamJobRow(root, vault, j));
    const running = (sid: string) => {
      const st = (children[sid] as { status?: unknown } | undefined)?.status;
      return st !== 'ended' && st !== 'gone' && st !== 'parked';
    };
    // A running child the owner cannot see (no card) is a warning on the super's next look.
    const warnings = [...ownershipWarnings(settled, running), ...noCardWarnings(settled, running)];
    // `teamLive` is the owner window's (member text, unfenced): the agent reads each team job's
    // status and last line from `team` below, fenced (D10).
    // His hand marks are heard only in the fenced block on his next message (owner-marks.ts).
    // `teamToday` and `runningNow` are the owner window's too (member text, his words). `later` stays (filtered by the clock): a
    // line he put off is not chased.
    const { teamLive: _ownerOnly, teamToday: _ownerToday, runningNow: _runningNow, ownerMarks: _marks, ownerMarkSeq: _markSeq, ...view } = superStateView(root, settled) as ReturnType<typeof superStateView> & Pick<SuperState, 'ownerMarks' | 'ownerMarkSeq'>;
    // A line no job keeps true, unchanged for PAD_STALE_MS (pad.ts): keep it or close it. An
    // earlier day's Done line is gone even before the next write drops it.
    const pad = (view.pad ?? []).filter((p) => !padRolledOff(p, now)).map((p) => (padStale(p, now) ? { ...p, stale: true, staleMin: Math.floor((now - p.at) / 60_000) } : p));
    const stalePad = pad.filter((p) => 'stale' in p).map((p) => p.id);
    // Starts still going on in the background (plan delegate-hiz): the step each is on.
    const postJobs = c.superId === 'main' ? await postJobsOf(root, vault) : [];
    const starting = detachedStarts(superKey(root, c.superId)).map((t) => ({
      start: t.id, verb: t.verb, step: t.step, sinceMs: now - t.since,
      ...(t.brief ? { brief: wrapUntrusted(vault, t.brief) } : {}), ...(t.child ? { child: t.child } : {}),
      ...(t.worktree ? { worktree: t.worktree, branch: t.branch } : {}),
    }));
    ok(res, {
      ...view, children, ...(starting.length ? { starting } : {}), ...(view.pad ? { pad } : {}),
      ...(stalePad.length ? { padStale: { ids: stalePad, do: '`super note keep <id>` if it still holds, else `super note done|drop <id>`' } } : {}), containers, queue: settled.queue.map(fenceQ), status,
      head: head ? fenceQ(head) : null, machine, limits: { maxChildren: MAX_LIVE_CHILDREN },
      // Both card limits, counted the way `open` counts them (its 409 names which one refused).
      cards: cardCounts(settled), pool: poolRows(vault, settled.pool), team,
      // The owner's own jobs to members, given under their posts in Threads: never hand the same work
      // out again (`team ask --post <ref>` joins one).
      ...(postJobs.length ? { postJobs } : {}), ...(warnings.length ? { warnings } : {}),
      // The AI Team the super gives jobs to (team-roster.ts, the same reading as `team ask`): its
      // names and fields are a shared brain's text, fenced. Omitted when there is none.
      ...teamMembersRow(root, vault),
      // The MCP servers `delegate --mcp` can grant (D14): names only, each one the narrow
      // [a-z0-9_-] shape (a name of any other shape is never listed, so nothing here is prose).
      ...mcpRows(root),
    });
  },

  delegate: async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    if (!requireMemberReady(c, res)) return;
    const root = c.who.contextRoot;
    if (b.migration !== undefined && b.migration !== false) { await delegateMigration(c, b, res, root); return; }
    // `--from <pool id>`: the job the pool kept, exactly as it was kept (plan r4 D9).
    const fromId = str(b.from);
    const fromRow = fromId ? c.state.pool.find((p) => p.id === fromId) : undefined;
    if (fromId && !fromRow) { refuse(res, 404, 'unknown_pool_item', 'no such pool job (`dreamcontext super pool list`)'); return; }
    // A start still pending (the window may open it any moment): never a second child for it.
    const startingPrompt = fromRow ? fromRow.prompt : typeof b.prompt === 'string' ? b.prompt : '';
    const still = b.force === true ? null : startingOf(superKey(root, c.superId), startingPrompt, fromRow?.id);
    if (still) {
      refuse(res, 409, 'starting', `this job is already starting: the window is slow to open it and it is recorded by itself when it does, by ${clock(still.until)}. Wait and check \`dreamcontext super state\`; do not delegate it again`, { until: still.until });
      return;
    }
    if (fromRow?.maybeStarted && b.force !== true) {
      refuse(res, 409, 'maybe_started', 'an earlier start of this job went unconfirmed and it may be running: check `dreamcontext super state` first, then pass --force to start it anyway');
      return;
    }
    const parsed = parseJob(fromRow ? { ...fromRow, brief: fromRow.title } : b);
    if ('error' in parsed) { refuse(res, 400, 'invalid_args', parsed.error); return; }
    // D6: a model no signed-in account of the tool offers is refused at the ask; a pooled row
    // was checked when it was added, and a saved value is never refused later (D9).
    if (!fromRow && jobModelRefused(parsed.job, res)) return;
    // A held migration job keeps its marker onto the child (the server wrote it on the row).
    const job: Job = fromRow?.migration?.length ? { ...parsed.job, migration: fromRow.migration } : parsed.job;
    if (job.task && !(await taskFileOk(root, job.task))) { refuse(res, 404, 'unknown_task', `no task "${job.task}" in this project (state/<slug>.md)`); return; }
    if (mcpRefused(root, job, res)) return;
    // One job, one owner: the child this one takes the work over from (succession.ts).
    const succeeds = str(b.succeeds);
    if (succeeds !== undefined && (!SESSION_ID_RE.test(succeeds) || !hasChild(c.state, succeeds) || succeeds === c.state.session)) {
      refuse(res, 404, 'unknown_child', '--succeeds names none of your children (`dreamcontext super state` lists them)');
      return;
    }
    // The owner's own chat is never taken over: its card would move while it keeps running.
    if (succeeds !== undefined && c.state.children[succeeds].adopted) {
      refuse(res, 409, 'adopted', 'that is the owner\'s own chat; it hands its work on only when he says so');
      return;
    }
    // The project's first read runs isolated from the folder's own settings; a successor would not.
    if (succeeds !== undefined && c.state.children[succeeds].firstRead === true) {
      refuse(res, 409, 'first_read', 'the project\'s first read hands its work to no one; let it finish, or stop it and delegate anew');
      return;
    }
    // `--note "<line>"`: its Now line on the agenda, linked to the child it starts (pad.ts).
    let note = b.note === undefined ? undefined : cleanPadText(b.note);
    if (note === '') { refuse(res, 400, 'invalid_args', '--note is one line of text'); return; }
    const origin = jobOrigin(c, b);
    if (origin.error) { refuse(res, 400, 'invalid_args', origin.error); return; }
    // ajanda-baglar: a job that answers his message always gets its agenda line (its title when
    // no --note), so his later messages about it have a line to tie to; nothing hangs on a flag
    // the Super must remember (field 2026-11-26: two jobs after a handoff had none). A successor
    // takes its predecessor's lines; a sleep job is the Super's own.
    if (note === undefined && origin.ref && succeeds === undefined && !job.sleep) note = cleanPadText(job.title) || undefined;
    // `--outward "<step>"`: the push, PR or deploy HIS message named (owner, 2026-11-12). Checked
    // here; else the grant the job already carries: its pool row's, or the child it succeeds.
    const named = outwardGrant(c, b, origin.ref);
    if ('error' in named) { refuse(res, 400, named.error, named.message); return; }
    const outward = named.grant ?? fromRow?.outward ?? (succeeds !== undefined ? c.state.children[succeeds]?.outward : undefined);
    const workFor = workForArg(c, b);
    if ('error' in workFor) { refuse(res, workFor.status, workFor.error, workFor.message); return; }
    // With no brief of its own, the successor's card keeps the old one's title.
    if (succeeds && !job.brief && c.state.children[succeeds].brief) job.title = c.state.children[succeeds].brief.slice(0, MAX_TITLE);
    const claimKey = superKey(root, c.superId);
    const claimed = claims.get(claimKey) ?? new Set<string>();
    // One start per job (start-claim.ts), checked and taken with no await between: a call for the
    // same job in flight, a start still pending (re-read here: the check above came before awaits)
    // or, below, a child of the record that still runs it. Field 2026-11-30: a pending start that
    // the window opened late dropped its `starting` entry, and the same job delegated a second
    // later started a twin.
    const jobKey = jobKeyOf(job);
    if (fromId && claimed.has(fromId)) { refuse(res, 409, 'claimed', 'that pool job is being started right now'); return; }
    const pendingNow = b.force === true ? null : startingOf(claimKey, startingPrompt, fromRow?.id, Date.now(), jobKey);
    if (pendingNow || !claimJob(claimKey, jobKey)) {
      refuse(res, 409, 'starting', `this job is already starting${pendingNow ? `: the window is slow to open it and it is recorded by itself when it does, by ${clock(pendingNow.until)}` : ' (another delegate for it is in flight)'}. Wait and check \`dreamcontext super state\`; do not delegate it again`, pendingNow ? { until: pendingNow.until } : {});
      return;
    }
    if (fromId) {
      claimed.add(fromId);
      claims.set(claimKey, claimed);
    }
    try {
      if (b.force !== true) {
        // Read fresh: the call's snapshot may predate a start that just landed (the record is
        // written before the pending entry is dropped, and that entry outlasts the late answer's
        // handling, so one of the two always shows it).
        const fresh = await readSuperState(root, c.superId, superSanitizeOpts());
        // An ended child holds no job: a process running it again is the owner's own chat
        // (ownersChat), never the Super's worker (field 2026-12-02: a forced end that came back
        // refused every delegate of its job, --force too).
        const twin = Object.entries(fresh.children).find(([sid, ch]) => sid !== succeeds && ch.endedAt === undefined && (ch.jobKey ?? (ch.sleep ? 'sleep' : undefined)) === jobKey && (isLiveChat(sid) || childIsLive(fresh, sid)));
        if (twin) {
          refuse(res, 409, 'already_running', `child ${twin[0]} already runs this job${job.sleep ? ' (one sleep at a time)' : ''}: message it with \`dreamcontext super send ${twin[0]} "<text>"\`, or wait for it; pass --force only to run the same job twice on purpose`, { child: twin[0] });
          return;
        }
      }
      // A member's child does the work of the turn that started it unless `--for` names another.
      const childOrigin = startOrigin(workFor.origin, fromRow, c.superId !== 'main' && c.state.session ? superTurnOrigin(c.state.session) : undefined);
      // C11: an explicit --origin resolves anew; else the row's or the predecessor's; else this turn's.
      const explicit = b.origin !== undefined && b.origin !== null && b.origin !== '';
      let context = explicit ? resolveJobContext(c, origin.ref)
        : fromRow ? fromRow.context
        : succeeds !== undefined ? c.state.children[succeeds]?.context
        : resolveJobContext(c, origin.ref);
      // C10: the model and effort from the job's facts. A pool row or a predecessor made before
      // this build (no context) starts as today; a successor naming none takes the old one's.
      const pred = succeeds !== undefined ? c.state.children[succeeds] : undefined;
      if (pred && !str(b.model) && pred.model) {
        // An inherited OpenRouter model brings its engine (Codex); a successor told another tool
        // keeps that tool and its own default model instead (review r1 edge-cases-2).
        const engine = toolForModelId(pred.model);
        if (!engine) job.model = pred.model;
        else if (!job.tool || job.tool === engine) { job.model = pred.model; job.tool = engine; }
      }
      if (pred && !str(b.effort) && pred.effort) job.effort = pred.effort;
      // A wrong --risk is refused on every path, the trusted ones too.
      const rk = riskArg(b);
      if ('error' in rk) { refuse(res, 400, 'invalid_args', rk.error); return; }
      const trusted = fromRow ? !explicit : pred ? (!!pred.context?.policy && pred.context.policy.model === job.model && pred.context.policy.effort === (job.effort ?? pred.context.policy.effort)) || (!pred.context && !str(b.model) && !str(b.effort)) : false;
      const ow = ownerWordsArg(c, b);
      if (ow.error) { refuse(res, 400, ow.error === 'owner_words_unverified' ? 'owner_words_unverified' : 'invalid_args', ow.error === 'owner_words_unverified' ? OWNER_WORDS_UNVERIFIED : ow.error); return; }
      // Plan model-bilgisi C4: his word, the default fill, the weak-model check, the reroute; on
      // every path (a `--from` pool row too), before the policy and the existing checks run on the result.
      let poolForm: Job | undefined;
      const extraKeys: Record<string, unknown> = {};
      const crewSlug = memberOfSuperId(c.superId);
      const routeIn = () => ({
        model: job.model, effort: job.effort, mode: job.mode,
        risk: rk.risk ?? context?.policy?.risk, worktree: !!job.worktree, words: jobWords(context, null, ow.grant),
        claudeOnly: job.sleep === true || claudeOnlyMcp(root, job.mcp ?? []),
        ready: readyOtherTools, claudeNear: !job.tool && claudeNearLimit(),
        rooms: (t: Parameters<typeof accountsWithRoom>[0]) => accountsWithRoom(t),
        refused: (t: OtherTool, m: string) => modelRefusal(t, m) ?? (crewSlug ? crewToolRefusal(t, narrowestMode('bypassPermissions', root, [crewSlug])) : null),
      });
      if (succeeds === undefined) {
        const settled = settleModel({ tool: job.tool as OtherTool | undefined, ...routeIn() });
        if (!settled.ok) { refuse(res, 400, settled.error, settled.message); return; }
        if (settled.filled) { poolForm = { ...job }; extraKeys.filled = settled.filled; }
        if (settled.model) job.model = settled.model;
        if (settled.effort) job.effort = settled.effort;
        if (settled.account) job.account = settled.account;
        if (settled.warning) extraKeys.warning = settled.warning;
      } else if (str(b.model) && job.model && job.model !== pred?.model) {
        // A successor on a model the call names: the same OpenRouter gate (D8).
        const gate = openRouterGate(job.model, jobWords(context, null, ow.grant));
        if (gate) { refuse(res, 400, gate.error, gate.message); return; }
      }
      if (!trusted && !(fromRow && !fromRow.context && !explicit)) {
        const v = childPolicy({ tool: job.tool, mode: job.mode, model: job.model, effort: job.effort, risk: rk.risk ?? pred?.context?.policy?.risk, full: b.full === true || job.laneIntent === 'full' || (!!pred && childLaneFull(pred)), ownerAsked: !!ow.asks, ...(pred ? { prior: childPrior(pred) } : {}) }, jobWords(context, null, ow.grant));
        if (!v.ok) { refuse(res, 400, v.error, v.message); return; }
        if (!v.skipped) { job.model = v.model; job.effort = v.effort; context = withPolicy(context, v, ow.grant ?? (context?.origin ? { ref: context.origin.ref, words: context.origin.words, at: context.origin.at } : null)); }
      }
      // D6 after Claude's policy passed the job, and only when a window can open the moved child now.
      if (succeeds === undefined && !job.tool && windowHolds(c.token)) {
        const moved = rerouteClaude(routeIn());
        if (moved?.rerouted) {
          poolForm = { ...job };
          job.tool = moved.tool;
          if (moved.model) job.model = moved.model;
          if (moved.dropEffort) delete job.effort;
          if (moved.effort) job.effort = moved.effort;
          if (moved.account) job.account = moved.account;
          const tail = reroutedSuffix(moved.rerouted.to, moved.rerouted.why);
          job.title = `${job.title.slice(0, Math.max(0, MAX_TITLE - tail.length))}${tail}`;
          if (job.brief) job.brief = `${job.brief}${tail}`;
          extraKeys.rerouted = moved.rerouted;
        }
      }
      if (Object.keys(extraKeys).length) replyExtra.set(res, extraKeys);
      // One card, one step (K4): the grant is taken in the record's lock before the job is recorded.
      const claim = named.grant ? named.claim : undefined;
      const stamp = await takeClaim(root, c.superId, claim);
      if (stamp === null) { refuse(res, 409, 'outward_needs_owner', CLAIM_TAKEN); return; }
      await delegateJob(c, res, root, job, fromRow, succeeds, note, origin.ref, childOrigin, outward, { context, ...(poolForm ? { poolForm } : {}) });
      if (res.statusCode >= 400) await giveBackClaim(root, c.superId, claim, stamp);
    } finally {
      // Released whatever happened (r2-E5): a refusal leaves the row for the next try.
      releaseJob(claimKey, jobKey);
      if (fromId) { claimed.delete(fromId); if (!claimed.size) claims.delete(claimKey); }
    }
  },

  open: (c, b, res) => openCards(c, b, res),

  shape: async (c, b, res) => {
    const id = containerArg(c, b, res);
    if (!id) return;
    if (refusePinned(c, [id], res)) return;
    const look = shapeOrSize(b);
    if ('error' in look) { refuse(res, 400, 'invalid_args', look.error); return; }
    if (!look.shape && !look.size) { refuse(res, 400, 'invalid_args', `shape must be one of ${[...CONTAINER_SIZES, ...CONTAINER_SHAPES].join(' | ')}`); return; }
    // The owner's size wins: decided inside the locked write, never against the snapshot.
    let ownerSized = false;
    let drawn: ContainerSize | undefined;
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const k = s.containers.find((x) => x.id === id);
      if (!k) return;
      if (look.size && k.sizeBy === 'owner') { ownerSized = true; return; }
      if (look.shape) k.shape = look.shape;
      if (look.size) {
        const next = atLeastSize(look.size, minSizeFor(k.kind));
        if (next === 'small') delete k.size; else k.size = next;
        drawn = next;
      }
    });
    if (ownerSized) { refuse(res, 409, 'owner_sized', 'the owner chose this card\'s size; leave it as it is'); return; }
    // The size written: a page is never under large (it says so rather than pretending).
    ok(res, { container: id, ...(look.shape ? { shape: look.shape } : {}), ...(drawn ? { size: drawn } : {}) });
  },

  half: async (c, b, res) => {
    // `--off` (no card): back to the floating stage.
    if (b.container === null || b.container === undefined || b.container === '') {
      await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { s.view = { mode: 'float' }; });
      ok(res, { view: { mode: 'float' } });
      return;
    }
    const id = containerArg(c, b, res);
    if (!id) return;
    if (refusePinned(c, [id], res)) return;
    // A side by side the OWNER set himself stays (owner 2026-12-06): the card waits as its own
    // tab beside his, with a dot (queueCards), and the answer says so.
    let waits: { at: number; of: number } | null = null;
    const state = await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const k = s.containers.find((x) => x.id === id);
      if (!k) return;
      k.place = 'float';
      if (s.view.mode === 'half' && s.view.by === 'owner') { if (s.view.card !== id) waits = queueCards(s, [id]); return; }
      s.view = { mode: 'half', card: id };
      if (s.presentQueue) s.presentQueue.items = s.presentQueue.items.filter((x) => !(x.cards.length === 1 && x.cards[0] === id));
    });
    ok(res, { view: state.view, ...(state.containers.some((k) => k.id === id) ? { where: pageWhere(state.view, id, waits, phoneWatching(state)) } : {}) });
  },

  present: async (c, b, res) => {
    const raw = Array.isArray(b.containers) ? b.containers : [];
    if (raw.length === 0) {
      await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { withdrawPresent(s); });
      ok(res, { view: { mode: 'float' } });
      return;
    }
    // A named layout (task super-sahnesinde-adli-sunum-duzenleri…): omitted = the cards pick it.
    const asked = b.layout === undefined || b.layout === null ? undefined : b.layout;
    if (asked !== undefined && !(typeof asked === 'string' && (PRESENT_LAYOUTS as readonly string[]).includes(asked))) {
      refuse(res, 400, 'invalid_args', `layout is one of: ${PRESENT_LAYOUTS.join(', ')}`);
      return;
    }
    // A group (`grp-…`) stands for its cards (owner 2026-10-27: "open every picture of the
    // group at once"): `super present <group>` lays the whole group out.
    const named = raw.flatMap((x) => {
      const g = typeof x === 'string' ? c.state.groups.find((y) => y.id === x) : undefined;
      return g ? groupPresentCards(g, c.state.containers) : [x];
    });
    if (named.length > MAX_FILMSTRIP && !(raw.length === 1 && named.length)) {
      refuse(res, 400, 'invalid_args', `present shows at most ${MAX_FILMSTRIP} cards (a filmstrip); every other layout at most ${MAX_PRESENT}`);
      return;
    }
    const ids: string[] = [];
    for (const x of named.slice(0, MAX_FILMSTRIP)) {
      const id = typeof x === 'string' ? x : '';
      if (!id || !c.state.containers.some((k) => k.id === id)) {
        refuse(res, 404, 'unknown_container', 'no such container (`dreamcontext super state` lists them)');
        return;
      }
      if (!ids.includes(id)) ids.push(id);
    }
    const layout = asked as PresentLayout | undefined;
    if (layout && !layoutFits(layout, ids.map((id) => c.state.containers.find((k) => k.id === id)!))) {
      refuse(res, 400, 'invalid_args', layoutRule(layout));
      return;
    }
    let kept = false;
    let presented: { shown: boolean; at: number; of: number } = { shown: true, at: 1, of: 1 };
    // The presented pictures' shapes, read before the write (image-aspect.ts).
    const aspects = await imageAspects(dirname(c.who.contextRoot),
      c.state.containers.filter((k) => k.kind === 'image' && ids.includes(k.id)).map((k) => k.ref));
    const state = await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      for (const k of s.containers) if (ids.includes(k.id)) setAspect(k, aspects);
      // A group presented whole comes out of Others: leaving the presentation finds it on the stage.
      for (const g of s.groups) if (raw.includes(g.id)) g.place = 'float';
      // One present (types.ts `presentCards`): the owner's same-set pick and a question the same
      // cards show stay; other cards are a new presentation, queued while he looks at one.
      const r = presentCards(s, ids, layout);
      kept = r.kept;
      presented = r;
    });
    ok(res, { view: state.view, ...(kept ? { kept: 'owner_layout', note: OWNER_LAYOUT_NOTE } : {}), ...queuedPart(presented, ids, phoneWatching(state)) });
  },

  stack: async (c, b, res) => {
    const t = targetArg(c, b, res);
    if (!t) return;
    const id = t.id;
    if (refusePinned(c, [id], res)) return;
    const live = liveCards(c.state, [id]);
    if (live.length) { refuseLive(res, live, 'in Others'); return; }
    if (t.group) {
      await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
        const g = s.groups.find((x) => x.id === id);
        if (!g) return;
        g.place = 'others';
        s.view = viewWithout(s.view, new Set(g.cards));
      });
      ok(res, { group: id, place: 'others' });
      return;
    }
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      // A card stacked on its own leaves its group.
      leaveGroups(s, [id]);
      const k = s.containers.find((x) => x.id === id);
      // In Others, not also in the agenda's pill: one place at a time.
      if (k) { k.place = 'others'; delete k.min; }
      // A stacked card leaves the half page or the presentation it was in.
      s.view = viewWithout(s.view, new Set([id]));
    });
    ok(res, { container: id, place: 'others' });
  },

  float: async (c, b, res) => {
    const t = targetArg(c, b, res);
    if (!t) return;
    const id = t.id;
    if (refusePinned(c, [id], res)) return;
    if (t.group) {
      await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { const g = s.groups.find((x) => x.id === id); if (g) { g.place = 'float'; delete g.pos; } });
      ok(res, { group: id, place: 'float' });
      return;
    }
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      leaveGroups(s, [id]);
      const k = s.containers.find((x) => x.id === id);
      if (!k) return;
      // The agent never positions a card: floating again means placed automatically.
      k.place = 'float';
      delete k.pos;
      delete k.min;
    });
    ok(res, { container: id, place: 'float' });
  },

  close: async (c, b, res) => {
    // A group's cards, or every group's (`--group <id>`, `--all-groups [--others]`): the finished
    // ones close, a live job's card stays where it is.
    if (b.group !== undefined || b.allGroups === true) { await closeGroupCards(c, b, res); return; }
    if (typeof b.container === 'string' && c.state.groups.some((g) => g.id === b.container)) {
      refuse(res, 400, 'invalid_args', 'a group is not closed: `super ungroup` it, or close its cards');
      return;
    }
    const id = containerArg(c, b, res);
    if (!id) return;
    if (refusePinned(c, [id], res)) return;
    // The agenda is never closed: it collapses to its pill in the bottom-left corner (owner
    // 2026-10-22 23:44); the owner's pill or the centre's Agenda button brings it back.
    if (c.state.containers.some((x) => x.id === id && x.kind === 'agenda')) {
      await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { if (minimiseAgendaCard(s)) s.view = viewWithout(s.view, new Set([id])); });
      ok(res, { closed: id, minimised: true });
      return;
    }
    // The store drops a closed card from the view (half → float; a presentation keeps the rest).
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { s.containers = s.containers.filter((x) => x.id !== id); });
    ok(res, { closed: id });
  },

  group: async (c, b, res) => {
    // Cards put together as one tile (owner decision 2026-10-20). A group id among them: the
    // cards join it (and --name renames it). Otherwise two or more cards make a new group that
    // stands where the first of them stands.
    const raw = Array.isArray(b.containers) ? b.containers : [];
    const name = typeof b.name === 'string' ? b.name : undefined;
    if (raw.length > MAX_CONTAINERS + 1 || raw.some((x) => typeof x !== 'string')) { refuse(res, 400, 'invalid_args', 'name the cards (and at most one group) to put together'); return; }
    const ids = [...new Set(raw as string[])];
    const groupIds = ids.filter((id) => c.state.groups.some((g) => g.id === id));
    const cards = ids.filter((id) => !groupIds.includes(id));
    for (const id of cards) {
      if (!c.state.containers.some((k) => k.id === id)) { refuse(res, 404, 'unknown_container', `no such card: ${id} (\`dreamcontext super state\` lists them)`); return; }
    }
    if (groupIds.length > 1) { refuse(res, 400, 'invalid_args', 'name at most one group; `super ungroup` the other first'); return; }
    if (refusePinned(c, ids, res)) return;
    const live = liveCards(c.state, cards);
    if (live.length) { refuseLive(res, live, 'in a group'); return; }
    let id = groupIds[0];
    if (!id) {
      if (cards.length < MIN_GROUP_CARDS) { refuse(res, 400, 'invalid_args', `a group needs at least ${MIN_GROUP_CARDS} cards`); return; }
      id = newGroupId();
    } else if (!cards.length && !name) { refuse(res, 400, 'invalid_args', 'name cards to add to the group, or --name to rename it'); return; }
    const state = await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { applyGroupOp(s, { id, cards, name }); s.view = viewWithout(s.view, new Set(cards)); });
    const made = state.groups.find((g) => g.id === id);
    if (!made) { refuse(res, 409, 'not_grouped', 'the cards could not be grouped (closed meanwhile?)'); return; }
    ok(res, { group: made });
  },

  ungroup: async (c, b, res) => {
    // A group id dissolves the group (its cards float again where it stood); a card id takes
    // that card out of its group.
    const raw = Array.isArray(b.targets) ? b.targets : [];
    if (!raw.length || raw.length > MAX_CONTAINERS || raw.some((x) => typeof x !== 'string')) { refuse(res, 400, 'invalid_args', 'name a group, or cards to take out of their group'); return; }
    const ids = [...new Set(raw as string[])];
    for (const id of ids) {
      if (!c.state.groups.some((g) => g.id === id) && !c.state.containers.some((k) => k.id === id)) {
        refuse(res, 404, 'unknown_container', `no such card or group: ${id}`);
        return;
      }
    }
    if (refusePinned(c, ids, res)) return;
    const state = await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      dissolveGroups(s, ids.filter((id) => s.groups.some((g) => g.id === id)));
      leaveGroups(s, ids);
    });
    ok(res, { ungrouped: ids, groups: state.groups });
  },

  brief: async (c, b, res) => {
    const child = childArg(c, b, res);
    if (!child) return;
    const line = ownerBrief(oneLine(typeof b.line === 'string' ? b.line : '')).slice(0, MAX_BRIEF);
    if (!line) { refuse(res, 400, 'invalid_args', 'the reminder line is empty'); return; }
    // `--task <slug>` links the row to a task (it never replaces the task).
    const task = str(b.task);
    if (task && !(await taskFileOk(c.who.contextRoot, task))) { refuse(res, 404, 'unknown_task', `no task "${task}" in this project (state/<slug>.md)`); return; }
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const ch = s.children[child];
      if (!ch) return;
      const was = ch.brief;
      ch.brief = line;
      if (task) ch.task = task;
      // A card titled from the old brief follows the new one (as a resume would re-title it): an
      // old brief never lingers as a title, where the remote stage could no longer tell it apart.
      for (const k of s.containers) if (k.kind === 'chat' && k.ref === child && titleFromBrief(k.title, was)) k.title = line.slice(0, MAX_TITLE);
    });
    ok(res, { child, brief: line, ...(task ? { task } : {}) });
  },

  read: async (c, b, res) => {
    // A team job's id (`team-…`): the member's whole answer (team.ts `teamJobAnswer`), fenced.
    const teamId = str(b.child);
    if (teamId && TEAM_JOB_ID_RE.test(teamId)) {
      const j = c.state.team.find((x) => x.id === teamId);
      if (!j) { refuse(res, 404, 'unknown_team', 'no such team job (`dreamcontext super state` lists them under `team`)'); return; }
      const root = c.who.contextRoot;
      const live = liveSayJob(root, j);
      let text = '';
      // While it runs or waits, the facts of THIS job (super-sessiz-kalmaz D3b); after, its answer.
      // A request whose children all stopped without the member closing it (its Super was not
      // running when they finished, 2026-11-21 Doc) is not "running": what those children wrote
      // last is the job's answer so far, ahead of a queued line.
      const kids = j.request ? await requestChildren(root, j) : [];
      const childLive = kids.some((k) => !!getChat(k.sid));
      let progress = '';
      try { progress = teamProgressRead(root, j, Date.now(), kids) ?? ''; } catch { progress = ''; }
      if (progress && (!j.request || childLive)) text = progress;
      if (!text) { try { text = teamJobAnswer(root, j, live); } catch { text = ''; } }
      if (!text && j.request) text = await requestChildrenReplies(root, j);
      if (!text) text = progress;
      ok(res, {
        team: j.id, member: j.member, status: teamJobStatus(root, j, live).status,
        text: wrapUntrusted(vaultNameOf(root), text || '(no answer from the member yet)'),
      });
      return;
    }
    const child = childArg(c, b, res);
    if (!child) return;
    const root = c.who.contextRoot;
    const raw = typeof b.bytes === 'number' && Number.isFinite(b.bytes) && b.bytes > 0;
    const want = raw ? Math.min(b.bytes as number, MAX_READ_BYTES) : DEFAULT_READ_BYTES;
    const path = liveTranscriptPath(root, child);
    if (!path) {
      // A child on another tool (Gemini, Codex): its transcript through the neutral reader (D15),
      // by the native thread its pane's tab map recorded, else its own id. The reader checks the id,
      // the path and that the session ran in this project or a linked repo, and redacts.
      const neutral = neutralChildRead(root, child, !raw, { bytes: want });
      if (neutral) {
        ok(res, {
          child, reply: neutral.reply, status: childStatus(child),
          ...(neutral.stoppedBy ? { stoppedAfter: 'usage limit or API error' } : {}),
          text: wrapUntrusted(vaultNameOf(root), neutral.text || '(nothing readable at the end of this transcript)'),
        });
        return;
      }
      const never = c.state.children[child]?.startError;
      refuse(res, 404, 'no_transcript', never ? wrapUntrusted(vaultNameOf(root), `that child never started: ${never}`) : 'that child has no transcript yet');
      return;
    }
    try {
      // The default is the child's last reply, whole; `--bytes` asks for the raw tail.
      if (!raw) {
        const reply = await readLastReply(path);
        if (reply.text) {
          ok(res, {
            child, reply: true, status: childStatus(child), at: reply.at, size: reply.size,
            // The child stopped on a usage limit or an API error after this reply.
            ...(reply.stoppedBy ? { stoppedAfter: 'usage limit or API error' } : {}),
            text: wrapUntrusted(vaultNameOf(root), reply.text),
          });
          return;
        }
      }
      const tail = await readTail(path, want);
      const text = renderTail(tail);
      ok(res, {
        child, bytesRead: tail.bytesRead, size: tail.size, truncated: tail.truncated,
        text: wrapUntrusted(vaultNameOf(root), text || '(nothing readable at the end of this transcript)'),
      });
    } catch {
      refuse(res, 404, 'no_transcript', 'that child\'s transcript could not be read');
    }
  },

  answer: async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const child = childArg(c, b, res);
    if (!child) return;
    const given = str(b.requestId);
    if (!given || given.length > 200) { refuse(res, 400, 'invalid_args', 'name the question id'); return; }
    const choices = Array.isArray(b.choices)
      ? (b.choices as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim() && x.length <= 500).slice(0, 8)
      : [];
    const text = typeof b.text === 'string' && b.text.trim() ? b.text.slice(0, MAX_OWNER_TEXT) : undefined;
    if (!choices.length && !text) { refuse(res, 400, 'invalid_args', 'give an option label or --text'); return; }
    // A phone-held chat is refused before its id is read, as `allow` does: the remote screen holds
    // its requests, so an id the Mac cannot see is no "unknown question".
    if (phoneHeld(child)) { refusePhoneHeld(res); return; }
    const requestId = namedRequest(c, child, given, false, res);
    if (!requestId) return;
    const r = await answerChild(c, child, requestId, choices, text, res);
    if (r) ok(res, { child, requestId, answered: true, ...(r.byServer ? { via: 'server' } : {}) });
  },

  // His written answer to one of his open questions (owner 2026-12-09: "yazılı cevap veriyorum,
  // super o sorunun cevaplandığını anlayıp soruyu kapatsın"): the Super read his message against
  // the question beside it (`<super-ask-still-open>`) and judged that it answers it. Its own `ask`
  // closes everywhere; a child's question gets his words as its answer, then closes. Never a
  // permission, a member's item or anything else: those have their own verbs.
  'queue-answer': async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const id = str(b.item);
    const item = id ? c.state.queue.find((q) => q.id === id) : undefined;
    if (!item || !id) { refuse(res, 404, 'unknown_item', 'no such queue item (`dreamcontext super queue list`)'); return; }
    const text = typeof b.text === 'string' ? b.text.trim().slice(0, MAX_OWNER_TEXT) : '';
    if (!text) { refuse(res, 400, 'invalid_args', 'give his answer, in his own words'); return; }
    if (item.kind !== 'ask' && item.kind !== 'question') {
      refuse(res, 403, 'not_a_question', item.kind === 'member'
        ? 'a member\'s question is answered with `super team answer <item> "<answer>"`'
        : 'only a question to him (your own `super ask`, a child\'s question) is answered with his words; a permission is his alone, anything else closes with `super queue done`');
      return;
    }
    if (item.state === 'done') { refuse(res, 409, 'already_closed', 'that question is closed already: nothing waits on it'); return; }
    if (item.kind === 'question') {
      if (!item.requestId) { refuse(res, 409, 'stale_request', 'that child is not asking this question any more'); return; }
      if (!hasChild(c.state, item.sessionId)) { refuse(res, 403, 'not_your_child', 'only a question of one of your own children'); return; }
      const r = await answerChild(c, item.sessionId, item.requestId, [], text, res);
      if (!r) return;
      await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { settleAsks(s, [id]); });
      void pumpSuper(c.who.contextRoot, callerSuper(c));
      ok(res, { item: id, answered: true, child: item.sessionId, ...(r.byServer ? { via: 'server' } : {}) });
      return;
    }
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const q = s.queue.find((x) => x.id === id);
      if (!q || q.kind !== 'ask' || q.state === 'done') return;
      for (const r of Object.values(s.returnsAsked ?? {})) if (r.askId === id && r.answer === undefined) r.answer = 'done';
      q.state = 'done';
      settleAsks(s, [id]);
    });
    void pumpSuper(c.who.contextRoot, callerSuper(c));
    ok(res, { item: id, answered: true });
  },

  // His message was about something else: the question beside it stays open, decided (it no
  // longer holds his message's debt). Nothing else changes; the card still waits on him.
  'queue-keep': async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const id = str(b.item);
    const item = id ? c.state.queue.find((q) => q.id === id) : undefined;
    if (!item || !id) { refuse(res, 404, 'unknown_item', 'no such queue item (`dreamcontext super queue list`)'); return; }
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { settleAsks(s, [id]); });
    ok(res, { item: id, kept: item.state !== 'done' });
  },

  // A Bypass child's residual permission, answered by its Super (task super-bypass-taki…). The
  // Super of THAT child only (the door above), on the request the child holds open right now,
  // still the Super's to decide (not escalated to the owner). Any other permission: the owner's.
  allow: async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const child = str(b.child);
    if (!child || !SESSION_ID_RE.test(child) || !hasChild(c.state, child)) {
      const whose = child ? otherHolder(c, child) : null;
      refuse(res, 403, 'not_your_child', whose ? otherSuperText(whose) : 'only a permission of one of your own children (`dreamcontext super state` lists them)');
      return;
    }
    const given = str(b.requestId);
    if (!given || given.length > 200) { refuse(res, 400, 'invalid_args', 'name the permission request id'); return; }
    if (phoneHeld(child)) { refusePhoneHeld(res); return; }
    const chat = getChat(child);
    // The live chat must be this project's too (the record alone is a same-user file).
    if (chat && chat.vault !== vaultNameOf(c.who.contextRoot)) {
      refuse(res, 403, 'not_your_child', 'only a permission of one of your own children (`dreamcontext super state` lists them)');
      return;
    }
    const requestId = namedRequest(c, child, given, true, res);
    if (!requestId) return;
    const pq = pendingRequest(chat, requestId);
    if (!chat || !pq || !pq.isPermission) {
      refuse(res, 409, 'stale_request', 'that child is not asking this permission any more');
      return;
    }
    if (!permissionGoesToSuper(chat, pq)) {
      refuse(res, 403, 'owner_only', 'this child does not run in Bypass: its permissions are the owner\'s alone');
      return;
    }
    const item = c.state.queue.find((q) => q.kind === 'permission' && q.sessionId === child && q.requestId === requestId && q.toSuper && q.state !== 'done');
    if (!item) { refuse(res, 409, 'escalated', 'that permission is the owner\'s now (escalated, or past your time to decide): he answers it'); return; }
    const deny = b.deny === true;
    // Incident 2026-11-25: an allowed heredoc held its own end line and an example `rm` of the
    // home folder ran. Such a command is never the Super's to allow: deny it or hand it to the owner.
    // A command cut past the cap is not read whole, so it is not allowed either.
    const unsafe = deny ? null
      : (pq.fullText ?? '').length > PERMISSION_FULL_CAP ? 'this command was cut short, so it was not read whole'
        : superAllowRefusal(pq.fullText ?? pq.text);
    if (unsafe) {
      refuse(res, 403, 'unsafe_command', `${unsafe}: never allow it, even into the temp folder. Deny it (\`super allow <child> <request> --deny --why "<reason>"\`) or hand it to the owner (\`super queue ask <item> "<why>"\`)`);
      return;
    }
    const why = oneLine(typeof b.why === 'string' ? b.why : '').slice(0, 300);
    const behavior = deny ? 'deny' : 'allow';
    const message = deny ? `Denied by the Super Agent${why ? `: ${why}` : '.'}` : undefined;
    const r = await sendSuperCommand(c.token, 'allow', {
      child, requestId, behavior, ...(message ? { message } : {}), deadline: windowDeadline(),
    });
    // No window answered (an app in the background, field 2026-11-13): the server answers the
    // request the child still holds open itself (`serverDelivers`).
    const byServer = serverDelivers(r, () => answerByServer(vaultNameOf(c.who.contextRoot), child, requestId, (req) => permissionResponse(req, behavior, message)));
    if (!r.ok && !byServer) { refuse(res, r.error === 'no_window' ? 409 : 200, r.error, 'the window did not answer the child'); return; }
    // The caller's own record (a member's Super closes its own child's item, never main's).
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      for (const q of s.queue) if (q.kind === 'permission' && q.sessionId === child && q.requestId === requestId) q.state = 'done';
    });
    void pumpSuper(superKey(c.who.contextRoot, callerSuper(c)));
    ok(res, { child, requestId, answered: behavior, ...(byServer ? { via: 'server' } : {}) });
  },

  send: async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const child = childArg(c, b, res);
    if (!child) return;
    // A child another super now holds is never this one's to write to (plan-r10 1).
    if (heldByAnotherSuper(c, superOfChild(child))) { refuse(res, 409, 'other_super', otherSuperText(otherHolder(c, child) ?? 'another Super')); return; }
    if (c.state.children[child].endedAt !== undefined && !isLiveChat(child) && !isResuming(child)) {
      refuse(res, 409, 'ended', 'that child was ended; `dreamcontext super resume <child>` reopens the same conversation');
      return;
    }
    let text = typeof b.text === 'string' ? b.text : '';
    if (!text.trim()) { refuse(res, 400, 'invalid_args', 'text is required'); return; }
    if (text.length > MAX_TEXT) { refuse(res, 400, 'invalid_args', 'text is too long'); return; }
    const originArg = jobOrigin(c, b);
    if (originArg.error) { refuse(res, 400, 'invalid_args', originArg.error); return; }
    if (phoneHeld(child)) { refusePhoneHeld(res); return; }
    // Told once, with the first words that make the job somebody else's.
    if (othersTurn(c) && !c.state.children[child].others) text = `${text}\n\n${othersJobLine(!!c.state.children[child].outward)}`;
    if (!await markWhoseJob(c, child)) { refuse(res, 500, 'mark_failed', MARK_FAILED); return; }
    // A parked child has no process: one command wakes it (`resume`), then the message goes in.
    // The Super Agent never resumes by hand (field 2026-10-21: send, resume, sleep, send again).
    let woke = false;
    // A woken child whose card could not open says so in this answer too (task super-kart-kaydi).
    let notOpened: Record<string, unknown> | undefined;
    // A resume of it is still on its way (`started: "starting"`): the words ride on that one. A
    // second resume beside it was refused by the cap or lost the race for the conversation, and
    // the message with it. Still not up after a few seconds: kept on disk, sent once it is.
    for (let i = 0; !isLiveChat(child) && isResuming(child) && i < WAKE_TRIES; i++) await new Promise((done) => setTimeout(done, wakePollMs));
    if (!isLiveChat(child) && isResuming(child)) {
      await addToOutbox(superKey(c.who.contextRoot, c.superId), child, text, Date.now(), { server: true });
      const sentAt = Date.now();
      await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { const x = s.children[child]; if (x) { x.sentAt = sentAt; markKeptTurn(x); } })
        .catch((err) => console.warn(`[super] could not stamp ${child}'s send: ${(err as Error).message}`));
      await markOwnersJob(c, child, b);
      ok(res, { child, delivered: 'queued', waits: SEND_RESUMING_WAITS });
      return;
    }
    if (!isLiveChat(child)) {
      const w = await wakeChild(c, child);
      if (!w.ok) { refuse(res, w.status, w.error, w.message); return; }
      notOpened = w.notOpened;
      woke = true;
    }
    // Through the window, as an owner message into the child's own tab (so it reaches the
    // child's `writeOwnerTurn`, and its hand-over note rides with it). Noted as the Super's own:
    // it answers no wait the child has on the owner (owner-wait.ts).
    noteSuperSend(child, text);
    // New work on a big idle child (super-cocuk-tasarruf D2): one hand-off-first line the window
    // puts ahead of the text only when it delivers a new turn; read after a wake, from the pane's
    // CURRENT conversation. `--keep` sends the text alone.
    const lead = sendLeadFor(c.who.contextRoot, child, c.state.children[child], b.keep === true);
    // `deadline`: a window that wakes after the server gave up refuses it (the fallback below).
    const sendArgs = () => ({ tab: child, text, deadline: windowDeadline(), ...(lead ? { lead } : {}) });
    let r = await sendWindowCommand(c.token, 'send', sendArgs(), { noted: true });
    // The window still draws the tab as parked, or the resumed process is not up yet: it answers
    // "not running" until it is. Wake it (once) and ask again for a few seconds.
    // A child the SERVER runs is never woken for it (field 2026-12-16: a hidden window drew a
    // working child's tab as not running and every send was refused): its words go in from the
    // server below, as when no window answers.
    // Nor is a woken one waited for once it runs and the window has no tab for it at all.
    for (let i = 0; !r.ok && windowLacksChild(r.error) && !(isLiveChat(child) && (!woke || windowHasNoTab(r.error))) && i < WAKE_TRIES; i++) {
      if (!woke) {
        const w = await wakeChild(c, child);
        if (!w.ok) { refuse(res, w.status, w.error, w.message); return; }
        notOpened = w.notOpened;
        woke = true;
      } else {
        await new Promise((done) => setTimeout(done, wakePollMs));
      }
      r = await sendWindowCommand(c.token, 'send', sendArgs(), { noted: true });
    }
    // No window answered (field 2026-11-13: the app in the background): a running child gets the
    // words straight from the server, as the server's own turn, never the owner's.
    // The lead rides here only when the registry reads the child idle at this moment (a new turn).
    let serverLead = false;
    // The same for a window with a stale tab of it, or none: the server's registry is the truth
    // about processes, never the window's tabs.
    const byServer = serverDelivers(r, () => {
      if (!isLiveChat(child)) return false;
      const e = getChat(child);
      serverLead = !!lead && !!e && activityOf(e) === 'idle';
      return !!crewHandle(child)?.sendServerTurn(serverLead ? `${lead}\n\n${text}` : text);
    });
    if (!r.ok && !byServer) { refuse(res, r.error === 'no_window' ? 409 : 200, r.error, 'the message did not reach the child'); return; }
    // The window says how: 'steered' (into the running turn), 'queued' (behind an open
    // question or permission card) or 'sent' (a new turn). The server's own turn is 'sent', or
    // 'queued' when the child holds a request open: the CLI reads it only after that request.
    const how = r.ok ? (r.result as { delivered?: unknown } | undefined)?.delivered
      : pendingRequestIds(getChat(child)).length ? 'queued' : 'sent';
    // Queued in the window's memory: also kept on disk, so a relaunch cannot lose it (outbox.ts).
    // The server's own turn is already in the CLI's stdin: kept nowhere else, or it goes in twice.
    if (how === 'queued' && r.ok) await addToOutbox(superKey(c.who.contextRoot, c.superId), child, text).catch((err) => console.warn(`[super outbox] could not keep a queued send: ${(err as Error).message}`));
    // The job moved on: the pictures shown for it before now go to Others (tidy.ts).
    const sentAt = Date.now();
    // The message already went in: a stamp that could not be written must not refuse (and resend) it.
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { const x = s.children[child]; if (x) x.sentAt = sentAt; })
      .catch((err) => console.warn(`[super] could not stamp ${child}'s send: ${(err as Error).message}`));
    await markOwnersJob(c, child, b);
    const led = byServer ? serverLead : r.ok && (r.result as { lead?: unknown } | undefined)?.lead === true;
    ok(res, { child, delivered: typeof how === 'string' ? how : true, ...(byServer ? { via: 'server' } : {}), ...(woke ? { woke: true } : {}), ...(notOpened ?? {}), ...(how === 'queued' ? { waits: SEND_QUEUED_WAITS } : {}), ...(led ? { lead: true } : {}) });
  },

  'queue-list': async (c, _b, res) => {
    // An item escalated by the server carries the CHILD's question as its owner text: fenced.
    const vault = vaultNameOf(c.who.contextRoot);
    const fence = (q: SuperState['queue'][number]) => fenceQueueItem(vault, q);
    const state = await settleApprovals(c.who.contextRoot, c.state);
    const head = superQueueHead(state);
    ok(res, { queue: state.queue.map(fence), head: head ? fence(head) : null });
  },

  'queue-ask': async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const id = str(b.item);
    const item = id ? c.state.queue.find((q) => q.id === id) : undefined;
    if (!item) { refuse(res, 404, 'unknown_item', 'no such queue item (`dreamcontext super queue list`)'); return; }
    if (item.kind === 'permission') {
      // A Bypass child's permission the Super was handed (`toSuper`): `queue ask` hands it to the
      // owner (head, notch, phone), with the Super's words. Any other permission is his already.
      if (!item.toSuper || item.state === 'done') { refuse(res, 403, 'permission_item', 'a permission is shown to the owner from the child\'s own request; you cannot caption or close it'); return; }
      // His card shows the child's own request, never your words (D7): say why in your turn's text.
      if (!(await permissionToOwner(superKey(c.who.contextRoot, callerSuper(c)), item.id))) { refuse(res, 409, 'stale_request', 'that permission is no longer open, or the owner has it already'); return; }
      void pumpSuper(superKey(c.who.contextRoot, callerSuper(c)));
      ok(res, { item: id, escalated: true, permission: true, note: 'It is his now: his bar, the notch and his phone show the child\'s own request. Tell him in one line why it is his to decide.' });
      return;
    }
    if (item.kind !== 'question') { refuse(res, 400, 'not_a_question', 'only a child\'s question can be escalated'); return; }
    if (item.team) {
      // Never forwarded (plan-r10 1): a member's own Super asking about the job main gave it is
      // main's to answer; a Wave 1 headless run's question is the owner's, on that member's card.
      const ofRequest = c.state.team.some((j) => j.id === item.team && !!j.request);
      refuse(res, 400, 'team_question', ofRequest
        ? 'this member\'s Super asks YOU about the job you gave it: answer with `dreamcontext super team answer <item> "<answer>"`; if only the owner can say, ask him with your own `super ask`'
        : 'an AI Team member\'s question is the owner\'s to answer on that member\'s card; tell him in your reply which member asks what');
      return;
    }
    if (item.state === 'done') { refuse(res, 409, 'stale_request', 'that question is already answered'); return; }
    const text = oneLine(typeof b.text === 'string' ? b.text : '').slice(0, MAX_OWNER_TEXT);
    if (!text) { refuse(res, 400, 'invalid_args', 'write the question for the owner'); return; }
    // D7: a `$` the shell ate in his caption.
    const ate = shellAteField({ questions: [{ question: text, options: [] }] });
    if (ate) { refuse(res, 400, 'shell_ate_text', shellAteMessage('text'), { field: 'text' }); return; }
    // D6: the same caption on a question already his is that card, never a second send or prep.
    if (item.state === 'escalated' && item.superAsked && foldCard(item.ownerText ?? '') === foldCard(text)) {
      ok(res, { item: id, id, repeated: true, note: REPEATED_NOTE });
      return;
    }
    // Its pictures (task a-picture-question…): `--show`, the child's own option previews (read
    // against its worktree, or the project); nothing else is guessed.
    const child = item.sessionId;
    const pq = pendingRequest(getChat(child), item.requestId);
    const images = pq && !pq.isPermission ? pq.images ?? [] : [];
    // Your words caption the child's own card: what they point at must be on one or the other.
    const childCard = pq && !pq.isPermission ? pq.questions?.[0] : undefined;
    const offCard = offCardReferences(
      { questions: [{
        question: text,
        ...(childCard ? { description: childCard.question, options: childCard.options } : {}),
      }] },
      { shows: Array.isArray(b.show) && b.show.length > 0 && b.noShow !== true },
    );
    if (offCard.length) { refuse(res, 400, 'off_card', offCardRefusal(offCard)); return; }
    // A plan child's question goes to him whole: a report card of the plan, or not at all yet.
    const childMode = planQuestion(c.state, child) ? 'plan' : c.state.children[child]?.mode;
    const readShown = b.noShow === true || !Array.isArray(b.show) ? 0
      : (b.show as unknown[]).filter((id) => c.state.containers.some((k) => k.id === id && isReadKind(k.kind))).length;
    const noReport = planReportRefusal(childMode, readShown);
    if (noReport) { refuse(res, 400, 'plan_report_missing', noReport); return; }
    // The finding first (owner 2026-12-02): his card never comes before what it rests on.
    const noFinding = c.state.session ? findingGate(c.state.session) : null;
    if (noFinding) { refuse(res, 400, 'finding_missing', noFinding); return; }
    const prep = await prepareAskShow(c, b, res, images, c.state.children[child]?.worktree ?? dirname(c.who.contextRoot), child);
    if (!prep) return;
    // Asked inside an event turn: that turn renders in full for the owner (D8).
    const batch = c.state.session ? superOpenBatch(c.state.session) : null;
    const now = Date.now();
    let shown: ReturnType<typeof applyAskShow> = null;
    const state = await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const q = s.queue.find((x) => x.id === id);
      if (q && q.kind === 'question' && q.state !== 'done') {
        q.state = 'escalated';
        q.superAsked = true;
        q.superAskedAt = now;
        q.ownerText = text;
        if (batch) { q.batch = batch; noteOwnerBatch(s, batch); }
        shown = applyAskShow(s, q.id, prep, c.who.contextRoot, now, s.children[child] ? child : undefined);
      }
    });
    const show = finishAskShow(c, state, id as string, prep, shown);
    // What reached the owner, told as it is (owner-question.ts): a Telegram copy counts only once
    // it LANDED, so its send is waited for (bounded). Only a question he has seen makes the
    // turn's end no second ping; one nobody saw keeps the reply's own notch row.
    await settleOwnerReach(id as string);
    const reach = ownerQuestionReach(state, id as string);
    if (reach.reached) noteSuperEscalation(c.who.sessionId);
    const head = ownerHead(state);
    ok(res, { item: id, escalated: true, waiting: head?.id !== id, ...reach, show });
  },

  'queue-done': async (c, b, res) => {
    const id = str(b.item);
    const item = id ? c.state.queue.find((q) => q.id === id) : undefined;
    if (!item) { refuse(res, 404, 'unknown_item', 'no such queue item (`dreamcontext super queue list`)'); return; }
    if (item.kind === 'permission') { refuse(res, 403, 'permission_item', 'a permission is closed only by the owner\'s answer'); return; }
    // A member waiting on him closes when the member's own item closes (syncMemberMirrors), never
    // by a Super verb: said, with what IS yours, so nothing is closed in silence (end review r1).
    if (item.kind === 'member') {
      refuse(res, 403, 'member_item', item.of === 'ask'
        ? 'a member\'s question closes when it is answered: answer it with `super team answer <item> "<answer>"` if what the owner told you settles it, else it waits on his bar'
        : 'this waits on the owner (his bar, his Telegram, the member\'s page) and closes when he answers it there: tell him in one line which member waits and why');
      return;
    }
    // An owner wait the Super closes (he did it another way) is answered: it never comes back.
    if (item.kind === 'owner' && item.wait) dropOwnerWait(item.sessionId, item.wait.kind, item.wait.id, item.card ? { postingSession: item.card.postingSession } : {});
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const q = s.queue.find((x) => x.id === id);
      if (!q || q.kind === 'permission') return;
      // A cut's returns card the Super closes counts as answered (D16): only this route writes "done".
      if (q.kind === 'ask' && q.state !== 'done') for (const r of Object.values(s.returnsAsked ?? {})) if (r.askId === id && r.answer === undefined) r.answer = 'done';
      q.state = 'done';
    });
    // A card's result still held leaves with it, its typed secret too (sahip-karti-yerinde K6):
    // `super queue done` closes a card, it never acts on one.
    if (item.card) await ownerCardItemsLeft(superKey(c.who.contextRoot, callerSuper(c)), [item]).catch(() => undefined);
    void pumpSuper(c.who.contextRoot, callerSuper(c));
    ok(res, { item: id, done: true });
  },

  // One of HIS permissions, passed on a message he wrote (owner 2026-11-15: "Neden izini buradan
  // veremedim"): the server checks the ref against what IT saw him type in this chat, never the
  // Super's word (owner-consent.ts). Refused: anything outward, several waiting with none named.
  'queue-allow': async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const id = str(b.item);
    if (!id || !QUEUE_ID_RE.test(id)) { refuse(res, 400, 'invalid_args', 'name the queue item (`dreamcontext super queue list`)'); return; }
    const ref = str(b.ownerRef);
    if (!ref || !MSG_REF_RE.test(ref)) { refuse(res, 400, 'invalid_args', '--owner-ref is the six-character ref of HIS message (its <owner-msg ref="…">)'); return; }
    if (!c.state.session) { refuse(res, 409, 'not_handed_over', 'no Super session holds this record'); return; }
    const root = c.who.contextRoot;
    const r = await allowByOwnerWords(root, { superId: callerSuper(c), session: c.state.session, queue: c.state.queue }, { item: id, ref, deny: b.deny === true }, {
      mirror: memberMirrorTarget,
      call: ownerItemCall,
      answer: answerOwnerItem,
      memberName: (slug) => { try { return getAgent(root, slug)?.title?.trim() || null; } catch { return null; } },
    });
    if (!r.ok) {
      const status = r.error === 'unknown_item' ? 404 : r.error === 'stale_request' ? 409 : 403;
      refuse(res, status, r.error, r.message, r.pending ? { pending: r.pending } : {});
      return;
    }
    if (!r.answer.ok) { refuse(res, r.answer.error === 'no_window' ? 409 : 403, r.answer.error, r.answer.message); return; }
    void pumpSuper(root, callerSuper(c));
    ok(res, { item: id, answered: r.behavior, outcome: r.answer.outcome });
  },

  'pool-add': async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const root = c.who.contextRoot;
    // The migration marker is the server's alone (`delegate --migration` at the cap keeps it).
    if (b.migration !== undefined) { refuse(res, 400, 'invalid_args', 'a migration job is started with `super delegate --migration`, never pooled by hand'); return; }
    const parsed = parseJob(b);
    if ('error' in parsed) { refuse(res, 400, 'invalid_args', parsed.error); return; }
    const job = parsed.job;
    if (jobModelRefused(job, res)) return;
    if (Buffer.byteLength(job.prompt, 'utf-8') > MAX_POOL_PROMPT) { refuse(res, 400, 'too_large', `a pooled prompt is at most ${MAX_POOL_PROMPT} bytes`); return; }
    if (job.task && !(await taskFileOk(root, job.task))) { refuse(res, 404, 'unknown_task', `no task "${job.task}" in this project (state/<slug>.md)`); return; }
    if (mcpRefused(root, job, res)) return;
    const note = oneLine(str(b.note) ?? '').slice(0, MAX_BRIEF);
    // A later wave his message named a push, PR or deploy for: checked now, kept on the row.
    const origin = jobOrigin(c, b);
    if (origin.error) { refuse(res, 400, 'invalid_args', origin.error); return; }
    const named = outwardGrant(c, b, origin.ref);
    if ('error' in named) { refuse(res, 400, named.error, named.message); return; }
    let context = resolveJobContext(c, origin.ref);
    const rk = riskArg(b);
    if ('error' in rk) { refuse(res, 400, 'invalid_args', rk.error); return; }
    const ow = ownerWordsArg(c, b);
    if (ow.error) { refuse(res, 400, ow.error === 'owner_words_unverified' ? 'owner_words_unverified' : 'invalid_args', ow.error === 'owner_words_unverified' ? OWNER_WORDS_UNVERIFIED : ow.error); return; }
    const v = childPolicy({ tool: job.tool, mode: job.mode, model: job.model, effort: job.effort, risk: rk.risk, full: b.full === true || job.laneIntent === 'full', ownerAsked: !!ow.asks }, jobWords(context, null, ow.grant));
    if (!v.ok) { refuse(res, 400, v.error, v.message); return; }
    if (!v.skipped) { job.model = v.model; job.effort = v.effort; context = withPolicy(context, v, ow.grant ?? (context?.origin ? { ref: context.origin.ref, words: context.origin.words, at: context.origin.at } : null)); }
    const stamp = await takeClaim(root, c.superId, named.claim);
    if (stamp === null) { refuse(res, 409, 'outward_needs_owner', CLAIM_TAKEN); return; }
    const kept = await keepInPool(root, job, { note, ...(named.grant ? { outward: named.grant } : {}), others: othersTurn(c), context }, c.superId);
    if ('error' in kept) await giveBackClaim(root, c.superId, named.claim, stamp);
    if ('error' in kept) { refuse(res, 409, 'pool_full', `the pool is full (at most ${MAX_POOL} jobs, ${MAX_POOL_BYTES / 1024} KB); the job was NOT kept`); return; }
    ok(res, { pooled: kept.id, reused: kept.reused });
  },

  'pool-remove': async (c, b, res) => {
    const id = str(b.id);
    if (!id || !c.state.pool.some((p) => p.id === id)) { refuse(res, 404, 'unknown_pool_item', 'no such pool job (`dreamcontext super pool list`)'); return; }
    if (claims.get(c.who.contextRoot)?.has(id)) { refuse(res, 409, 'claimed', 'that pool job is being started right now'); return; }
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { s.pool = s.pool.filter((p) => p.id !== id); });
    ok(res, { removed: id });
  },

  'pool-list': async (c, _b, res) => {
    ok(res, { pool: poolRows(vaultNameOf(c.who.contextRoot), c.state.pool) });
  },

  // ── The owner's scheduled jobs (super-rutin C4): main only, its own record only ──
  'room-say': async (c, b, res) => {
    // tg-grup G8: only the Super the owner's Onayla went to posts, once, to a still-bound group.
    const request = str(b.request);
    const text = typeof b.text === 'string' ? b.text : '';
    if (!request) { refuse(res, 400, 'invalid_args', 'name the group request (its id is in the turn that brought it)'); return; }
    // Files the result attaches: absolute paths (the CLI resolves them), read by the runner.
    const files = b.files === undefined ? [] : b.files;
    if (!Array.isArray(files) || files.length > 10 || !files.every((f) => typeof f === 'string' && isAbsolute(f))) { refuse(res, 400, 'invalid_args', 'files: up to 10 absolute paths'); return; }
    const rooms = (await import('../telegram/hub.js')).telegramHub()?.rooms;
    if (!rooms) { refuse(res, 503, 'telegram_unavailable', 'Telegram works only in the Mac app'); return; }
    const r = await rooms.say({ root: resolve(c.who.contextRoot), superId: c.superId }, request, text, files as string[]);
    if (!r.ok) { refuse(res, r.status, r.error, r.message); return; }
    // Said whole (or it waits on the owner's draft card, his step now): the channel's results the
    // Super had when it ran this are told. A part that did not go keeps them owed.
    // One answer in a job settles what its person wrote in it before, too.
    if (!r.notSent?.length) for (const id of rooms.settledBy(request)) await superRoomSaid(c.who.contextRoot, c.superId, id, c.state.owedSeq ?? 0);
    // A member's result the egress judge did not pass (slack-izin-profili G1b): nothing reached
    // the room; the owner holds it as a draft card.
    // The runner's whole answer (RoomSayResult, owner-facing only): what went, what an earlier say
    // already put there, and each part that did not go with its reason. Passed whole, so a field
    // the runner adds never stops here again (owner 2026-12-14: a bare notSent with no reason).
    const { ok: _ok, ...said } = r;
    ok(res, said);
  },
  'room-post': async (c, b, res) => {
    // Whose turn it is decides, never what the text says: only a turn the server proved the owner
    // typed. Somebody else's request (whatever their profile allows), text that was only forwarded
    // or quoted, and a turn the server opened are refused.
    const sid = c.state.session;
    const turn = sid ? superOwnerMsgEntry(sid) : null;
    if (!turn?.own) { refuse(res, 403, 'not_owner_turn', 'Nothing was sent: a post to another channel goes only in a turn of the owner\'s own request (their message here, on Telegram or in a Slack channel). This turn is not one: answer a request in its own place with `super room say`, or ask the owner.'); return; }
    const channel = str(b.channel);
    const text = typeof b.text === 'string' ? b.text : '';
    if (!channel) { refuse(res, 400, 'invalid_args', 'name the channel (#name or its id)'); return; }
    const files = b.files === undefined ? [] : b.files;
    if (!Array.isArray(files) || files.length > 10 || !files.every((f) => typeof f === 'string' && isAbsolute(f))) { refuse(res, 400, 'invalid_args', 'files: up to 10 absolute paths'); return; }
    const rooms = (await import('../telegram/hub.js')).telegramHub()?.rooms;
    const slack = (await import('../slack/hub.js')).slackHubs();
    if (!rooms || !slack) { refuse(res, 503, 'slack_unavailable', 'Slack works only in the Mac app'); return; }
    const root = resolve(c.who.contextRoot);
    const own = ownSlackApp(root, memberOfSuperId(c.superId) ?? 'super');
    if (!own) { refuse(res, 409, 'no_slack_app', 'Nothing was sent: you have no Slack app of your own. The owner adds it in Settings › Slack ("Add to Slack").'); return; }
    const at = await slack.postPlace(own.scope, own.target, channel);
    if (!at.ok) { refuse(res, at.status, at.error, at.message); return; }
    const r = await rooms.post(root, at.place, `${turn.ref}:${turn.at}`, text, files as string[]);
    if (!r.ok) { refuse(res, r.status, r.error, r.message); return; }
    const { ok: _ok, ...said } = r;
    ok(res, said);
  },
  'room-file': async (c, b, res) => {
    const request = str(b.request);
    const file = str(b.file);
    if (!request || !file || !SLACK_FILE_ID_RE.test(file)) { refuse(res, 400, 'invalid_args', 'name the request and the Slack file id (F…), both are in the turn that brought it'); return; }
    const rooms = (await import('../telegram/hub.js')).telegramHub()?.rooms;
    if (!rooms) { refuse(res, 503, 'slack_unavailable', 'Slack works only in the Mac app'); return; }
    const r = await rooms.fetchFile({ root: resolve(c.who.contextRoot), superId: c.superId }, request, file);
    if (!r.ok) { refuse(res, r.status, r.error, r.message); return; }
    ok(res, { name: r.name, path: r.path, ...(r.heard ? { heard: r.heard } : {}) });
  },
  schedule: async (c, b, res) => {
    if (c.superId !== 'main') { refuse(res, 403, 'main_only', 'only the project\'s Super Agent sets the owner\'s scheduled jobs'); return; }
    if (!callerOwnsSuper(c, b, res)) return;
    const r = await scheduleVerb(c.who.contextRoot, b);
    if (!r.ok) { refuse(res, r.status, r.error, r.message); return; }
    ok(res, r.result);
  },

  // ── The owner's agenda: the super's own notepad (owner 2026-10-22 19:15) ──
  'note-add': async (c, b, res) => {
    const section = str(b.section);
    if (!section || !(PAD_SECTIONS as readonly string[]).includes(section)) { refuse(res, 400, 'invalid_args', `section must be one of ${PAD_SECTIONS.join(' | ')}`); return; }
    const text = cleanPadText(b.text);
    if (!text) { refuse(res, 400, 'invalid_args', 'a note is one line of text'); return; }
    // `--for <child>`: the line is about that job and follows it (pad.ts). A Now line, or a
    // Waiting one: what he does once that job ends (it sits with the job until then).
    const forChild = str(b.for);
    if (forChild !== undefined) {
      if (section !== 'now' && section !== 'waiting') { refuse(res, 400, 'invalid_args', '--for links a Now or Waiting line to its job; `note add done` does not take it'); return; }
      if (!SESSION_ID_RE.test(forChild) || !hasChild(c.state, forChild) || forChild === c.state.session) {
        refuse(res, 404, 'unknown_child', '--for names none of your children (`dreamcontext super state` lists them)');
        return;
      }
      // The owner's own chat settles after every turn of his: a line on it would come and go.
      if (c.state.children[forChild].adopted) { refuse(res, 409, 'adopted', 'that is the owner\'s own chat; note it without --for'); return; }
      // A job already over would close the line in the same write.
      const over = padJobOver(c.state, forChild);
      if (over) { refuse(res, 409, 'job_over', `that job is ${over}; a line about work that goes on: \`super note add now "<line>"\` without --for`); return; }
    }
    // ajanda-baglar (owner 2026-11-26, "maddelere tıkladığımda asla düzgün filtre olmuyor"): a line
    // links ONLY the message it is about, never the turn's message by default. A line added while
    // answering an unrelated message took that message (yz1zil on n1475/n1476), so pressing it
    // showed the wrong talk. Named by `--origin`, else the job's own message (`--for`), else none.
    const origin = noteOrigin(c, b, forChild);
    if (origin.error) { refuse(res, 400, 'invalid_args', origin.error); return; }
    const added = await addPadNote(c.who.contextRoot, section as PadSection, text, forChild, c.superId, origin.pair);
    if (added === 'full') { refuse(res, 409, 'pad_full', `the agenda holds ${MAX_PAD} notes: \`super note done|drop <id>\` or \`super note clear\` first`); return; }
    ok(res, { note: added });
  },

  'note-link': async (c, b, res) => {
    // The Super ties messages it judged to be about a line (his follow-up with a second example):
    // each ref joins the line's thread, so pressing the line shows it and its answers.
    const id = str(b.id);
    const refs = Array.isArray(b.refs) ? b.refs : [];
    if (!refs.length || !refs.every((r) => typeof r === 'string' && MSG_REF_RE.test(r))) {
      refuse(res, 400, 'invalid_args', 'name his messages by ref: six characters each, from their <owner-msg ref="…">');
      return;
    }
    if (!id || !(c.state.pad ?? []).some((p) => p.id === id)) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    const pairs = [...new Set(refs as string[])].map((r) => ownerPair(c, r)).filter((p): p is PadRef => !!p);
    let note: SuperPadItem | null = null;
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      for (const pair of pairs) linkLineRef(s, { note: id }, pair);
      note = s.pad?.find((p) => p.id === id) ?? null;
    });
    if (!note) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    ok(res, { note });
  },

  'note-unlink': async (c, b, res) => {
    // ajanda-baglar: a wrong tie (his message on a line it is not about, by a slip or an older
    // build's turn default) is taken off, so pressing the line no longer shows it. Every pair of
    // each named ref goes; refs the line does not hold are reported, never an error.
    const id = str(b.id);
    const refs = Array.isArray(b.refs) ? b.refs : [];
    if (!refs.length || !refs.every((r) => typeof r === 'string' && MSG_REF_RE.test(r))) {
      refuse(res, 400, 'invalid_args', 'name his messages by ref: six characters each, from their <owner-msg ref="…">');
      return;
    }
    if (!id || !(c.state.pad ?? []).some((p) => p.id === id)) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    const drop = new Set(refs as string[]);
    let note: SuperPadItem | null = null;
    let missing: string[] = [];
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      s.pad = (s.pad ?? []).map((p) => {
        if (p.id !== id) return p;
        const have = p.refs ?? [];
        missing = [...drop].filter((r) => !have.some((x) => x.ref === r));
        const kept = have.filter((x) => !drop.has(x.ref));
        const { refs: _r, ...rest } = p;
        note = kept.length ? { ...rest, refs: kept } : rest;
        return note;
      });
    });
    if (!note) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    ok(res, { note, ...(missing.length ? { notLinked: missing } : {}) });
  },

  'note-keep': async (c, b, res) => {
    // A Now line that still holds: stamped now, so it is not stale for another PAD_STALE_MS.
    const id = str(b.id);
    if (!id || !(c.state.pad ?? []).some((p) => p.id === id)) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    const left = b.left === undefined ? '' : cleanPadText(b.left);
    if (b.left !== undefined && !left) { refuse(res, 400, 'invalid_args', '--left is one line: what is left, and who does it'); return; }
    let note: SuperPadItem | null = null;
    let needs: SuperPadItem | null = null;
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      s.pad = (s.pad ?? []).map((p) => {
        if (p.id !== id) return p;
        // Its job ended: kept only with what is left, so finished work never reads as unstarted.
        if (!left && !p.left && !ownerLine(p) && p.section === 'now' && p.for && p.then !== 'waiting' && padJobOver(s, p.for)) { needs = p; return p; }
        // Kept by the Super: a line the server moved is its own now (like `note done`), so the
        // "moved by itself" notice is never told again; the owner's hand mark stays.
        const { toldAt: _t, askedAt: _a, by, why: _w, ...rest } = p;
        note = { ...unlinkIfJobOver(s, rest), ...(by === 'owner' ? { by } : {}), ...(left ? { left } : {}), at: Date.now() };
        return note;
      });
    });
    if (needs) { refuse(res, 409, 'needs_left', `The job of "${(needs as SuperPadItem).text}" has ended. Something is left? \`super note keep ${id} --left "<what is left, who does it>"\`. Nothing is left? \`super note done ${id} --reached "<what is true for him now>"\`.`); return; }
    ok(res, { note });
  },

  'note-done': async (c, b, res) => {
    const id = str(b.id);
    if (!id || !(c.state.pad ?? []).some((p) => p.id === id)) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    const reached = b.reached === undefined ? '' : cleanPadText(b.reached);
    if (b.reached !== undefined && !reached) { refuse(res, 400, 'invalid_args', '--reached is one line: what is now true for him'); return; }
    let note: SuperPadItem | null = null;
    let needs: SuperPadItem | null = null;
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const have = (s.pad ?? []).find((p) => p.id === id);
      if (!have) return;
      // Checked inside the write, on the line as it stands now (a concurrent write may have moved it).
      if (!reached && padDoneNeedsReached(have)) { needs = have; return; }
      // Done goes to the end of the pad (the newest finished line), stamped now. The super moved
      // it itself: no longer the server's or the owner's move.
      const { by: _b, why: _w, toldAt: _t, askedAt: _a, reached: had, ...mine } = have;
      const said = reached || (have.section === 'done' ? had : undefined);
      note = { ...mine, ...(have.section === 'done' ? {} : { section: 'done' as const, at: Date.now() }), ...(said ? { reached: said } : {}) };
      s.pad = [...(s.pad ?? []).filter((p) => p.id !== id), note];
    });
    if (needs) { refuseNeedsReached(res, needs); return; }
    if (!note) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    ok(res, { note });
  },

  'note-drop': async (c, b, res) => {
    const id = str(b.id);
    if (!id || !(c.state.pad ?? []).some((p) => p.id === id)) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => { s.pad = (s.pad ?? []).filter((p) => p.id !== id); });
    ok(res, { dropped: id });
  },

  'note-status': async (c, b, res) => {
    // One of the five statuses (pad.ts padStatus): `section` + `stage` stay the stored truth.
    const id = str(b.id);
    const status = str(b.status);
    if (!status || !(PAD_STATUSES as readonly string[]).includes(status)) { refuse(res, 400, 'invalid_args', `status must be one of ${PAD_STATUSES.join(' | ')}`); return; }
    if (!id || !(c.state.pad ?? []).some((p) => p.id === id)) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    const reached = status === 'done' && b.reached !== undefined ? cleanPadText(b.reached) : '';
    if (b.reached !== undefined && !reached) { refuse(res, 400, 'invalid_args', status === 'done' ? '--reached is one line: what is now true for him' : '--reached goes with done only'); return; }
    let note: SuperPadItem | null = null;
    let needs: SuperPadItem | null = null;
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const have = (s.pad ?? []).find((p) => p.id === id);
      if (!have) return;
      if (status === 'done' && !reached && padDoneNeedsReached(have)) { needs = have; return; }
      // The super set it itself: no longer the server's move. His own line keeps `by: 'owner'`.
      // A line already Done keeps the words it was closed with; one leaving Done drops them.
      const { why: _w, toldAt: _t, askedAt: _a, by, reached: had, ...mine } = have;
      const said = reached || (status === 'done' && have.section === 'done' ? had : undefined);
      note = { ...unlinkIfJobOver(s, withPadStatus(mine, status as PadStatus, Date.now())), ...(ownerLine(have) && by ? { by } : {}), ...(said ? { reached: said } : {}) };
      s.pad = [...(s.pad ?? []).filter((p) => p.id !== id), note];
    });
    if (needs) { refuseNeedsReached(res, needs); return; }
    if (!note) { refuse(res, 404, 'unknown_note', 'no such note (`dreamcontext super state` lists the pad)'); return; }
    ok(res, { note });
  },

  'note-clear': async (c, b, res) => {
    const section = str(b.section);
    if (section && !(PAD_SECTIONS as readonly string[]).includes(section)) { refuse(res, 400, 'invalid_args', `section must be one of ${PAD_SECTIONS.join(' | ')}`); return; }
    let cleared = 0;
    await writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const pad = s.pad ?? [];
      // His own lines stay: `note clear` is the Super's sweep of its own lines (pad.ts ownerLine).
      const keep = pad.filter((p) => ownerLine(p) || (section ? p.section !== section : false));
      cleared = pad.length - keep.length;
      s.pad = keep;
    });
    ok(res, { cleared, ...(section ? { section } : {}) });
  },

  ask: (c, b, res) => askOwner(c, b, res),

  'returns-ask': (c, b, res) => returnsAsk(c, b, res),

  merge: async (c, b, res) => {
    const root = c.who.contextRoot;
    const ids = Array.isArray(b.children) ? (b.children as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    if (!ids.length) { refuse(res, 400, 'invalid_args', 'name the children to merge'); return; }
    if (b.base !== undefined && typeof b.base !== 'string') { refuse(res, 400, 'invalid_args', 'base must be a ref'); return; }
    // Each child's checkout from git (K7, D15): a live worktree as before, an ended child whose
    // worktree the janitor removed through its branch in its recorded repo.
    const members: MergeChild[] = [];
    let repo: { name: string; path: string } | null = null;
    try {
      for (const id of ids) {
        const ch = hasChild(c.state, id) ? c.state.children[id] : undefined;
        if (!ch) { refuse(res, 404, 'unknown_child', `${id} is not one of your children`); return; }
        const co = await childCheckout(dirname(root), ch, { removing: removingWorktrees() });
        if (!co.branch) { refuse(res, 409, 'no_branch', `${id} has no worktree branch`); return; }
        if (!co.repo) { refuse(res, 409, 'worktree_not_listed', `${id}: ${co.why ?? 'no linked repo holds its branch'}`); return; }
        // Its work is not on the branch the record names: never merge that branch in its place.
        if (co.elsewhere) { refuse(res, 409, co.elsewhere.kind === 'detached' ? 'detached' : 'work_elsewhere', `child ${id}: ${co.elsewhere.message}`, { child: id, where: co.elsewhere.where }); return; }
        if (repo && co.repo.path !== repo.path) { refuse(res, 409, 'mixed_repos', 'every child merged together must work in the same repo'); return; }
        repo = co.repo;
        members.push(co.worktree
          ? { sessionId: id, worktree: co.worktree, branch: ch.branch ?? co.branch }
          : { sessionId: id, branch: co.branch });
      }
      if (!repo) { refuse(res, 409, 'worktree_not_listed', 'no linked repo found'); return; }
      ok(res, await mergeChildren({
        projectRoot: dirname(root), repo: repo.name, children: members, topic: b.into,
        ...(b.base !== undefined ? { base: b.base } : {}),
        // K2: what of the topic is not back in remote dev, against the running CLI's build.
        returns: (repoPath, topic) => pendingReturns(repoPath, topic),
      }));
    } catch (err) {
      if (err instanceof WorktreeRefused) { refuse(res, 409, err.code, err.message, err.details); return; }
      throw err;
    }
  },

  'worktree-list': async (c, _b, res) => {
    const root = c.who.contextRoot;
    const kids = Object.entries(c.state.children).filter(([, ch]) => ch.worktree || ch.branch);
    const read = new Array<Record<string, unknown> | null | undefined>(kids.length);
    const row = async (sid: string, ch: SuperChild): Promise<Record<string, unknown> | null> => {
      const removal = removalState(root, sid, ch);
      const co = await childCheckout(dirname(root), ch, { removing: removingWorktrees() });
      if (!co.branch) return null;
      // A dal-yalnız child: its branch only, merged and resumed from it (D15).
      const st = co.repo && co.worktree ? await worktreeStatus(co.repo.path, co.worktree, co.branch) : { listed: false, dirty: null, merged: null };
      return { child: sid, worktree: co.worktree, branch: co.branch, repo: co.repo?.name ?? null, ...st, ...(co.why ? { why: co.why } : {}), ...(co.elsewhere ? { elsewhere: co.elsewhere.message } : {}), ...removal };
    };
    // Under load git is slow and the socket closes at 30 s (field 2026-12-24): read several at a
    // time, and past the budget answer with what was read, saying which were not.
    const until = Date.now() + worktreeWaits.listMs;
    let next = 0;
    let over = false;
    const worker = async () => {
      while (!over && next < kids.length && Date.now() < until) {
        const i = next++;
        try { read[i] = await row(...kids[i]); }
        catch (err) { read[i] = { child: kids[i][0], unread: true, why: String((err as Error)?.message ?? err).slice(0, 300) }; }
      }
    };
    await bounded(() => Promise.all(Array.from({ length: 6 }, worker)), worktreeWaits.listMs);
    over = true;
    const rows = kids.flatMap(([sid, ch], i) => {
      const r = read[i];
      if (r === null) return [];
      return [r ?? { child: sid, worktree: ch.worktree ?? null, branch: ch.lastBranch ?? ch.branch ?? null, repo: ch.repo ?? null, unread: true, ...removalState(root, sid, ch) }];
    });
    const unread = rows.filter((r) => r.unread).length;
    ok(res, { worktrees: rows, ...(unread ? { partial: true, note: `PARTIAL: ${unread} of ${rows.length} rows are marked unread (git did not answer in time); their fields are the record's, not git's. Ask again when the Mac is less busy.` } : {}) });
  },

  clean: async (c, b, res) => {
    const root = c.who.contextRoot;
    // A DRY RUN unless the caller says `apply: true`. Either way a BACKGROUND job (field
    // 2026-12-20: the sweep of 93 worktrees outlived the request, socket hang up twice): this
    // answers at once, the job writes ~/.dreamcontext/super-clean.json, `super clean --result`
    // reads it. `--apply` is one automatic round now (auto-clean.ts): sweep and branches.
    const apply = b.apply === true;
    const wtRoot = superWorktreeRoot();
    // This server's own view of a child is the freshest: a chat it runs is live, whatever the
    // record says yet.
    const live = new Map<string, string>();
    const liveKids = new Map<string, string>();
    for (const [sid, ch] of Object.entries(c.state.children)) {
      if (!isLiveChat(sid)) continue;
      liveKids.set(sid, `child ${sid} runs right now`);
      if (ch.worktree) live.set(ch.worktree, `child ${sid} runs right now`);
    }
    const installedSha = runningStamp()?.sha ?? null;
    const dry = async () => {
      const { guards, warnings, root: realRoot } = await machineGuards(wtRoot, root, homedir(), live);
      const testTmp = await scanTestTmp(tmpdir());
      const plan = await planSweep({ root: realRoot, guards, testTmp: testTmp.remove, testTmpUnsure: testTmp.unsure, warnings });
      // Run scratch a round would remove (each folder re-checked against running processes then).
      const scratch = await oldRunScratch(homedir(), tmpdir());
      // The branches a round would delete (home) or bundle then delete (old, unmerged).
      const repos = new Set<string>(Object.values(readLinkedRepoRegistry(homedir())));
      for (const i of plan.items) if (i.repo) repos.add(i.repo);
      const { records, unsure } = readSuperRecords(root, homedir());
      const branches = unsure ? { items: [], kept: [], warnings: [unsure] } : await planBranchPrune({ repos: [...repos], held: heldBranches(records, liveKids), installedSha });
      return { dryRun: true, ...publicPlan(plan), runScratch: { count: scratch.length }, branches: { items: branches.items, keptCount: branches.kept.length, warnings: branches.warnings } };
    };
    const wet = async () => {
      const r = await lockedRound({ contextRoot: root, liveWorktrees: live, liveChildren: liveKids, installedSha, trigger: 'manual' });
      forgetLeftovers();
      if (r === 'busy') return { dryRun: false, busy: true, message: 'an automatic clean round is running right now; its line lands in super state machine.autoClean' };
      return { dryRun: false, ...(r ?? { failed: true }) };
    };
    const job = await startCleanJob({ apply, run: apply ? wet : dry });
    ok(res, {
      started: job.started, apply, resultFile: job.file,
      message: job.started
        ? `started in the background; read the result with: dreamcontext super clean --result`
        : 'a clean job is already running; read it with: dreamcontext super clean --result',
      lastAutoClean: await lastAutoClean(),
    });
  },

  'worktree-remove': async (c, b, res) => {
    const child = childArg(c, b, res);
    if (!child) return;
    const root = c.who.contextRoot;
    const k = removalKey(root, child);
    let job = removeJobs.get(k);
    if (!job) {
      const fresh: RemoveJob = { done: Promise.resolve(null as never), path: c.state.children[child].worktree ?? null, branch: c.state.children[child].branch ?? null };
      removeFailures.delete(k);
      removeJobs.set(k, fresh);
      fresh.done = removeChild(c, child, fresh)
        .then((r) => {
          if (r.status !== 200) removeFailures.set(k, r.message);
          return r;
        }, (err: unknown): RemoveOutcome => {
          const message = String((err as Error)?.message ?? err).slice(0, 400);
          removeFailures.set(k, message);
          return { status: 500, error: 'git_failed', message };
        })
        .finally(() => removeJobs.delete(k));
      job = fresh;
    }
    // The deletion goes on whatever this request does: past the wait, say it is running.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race([job.done, new Promise<null>((done) => { timer = setTimeout(() => done(null), worktreeWaits.removeMs); })]);
    clearTimeout(timer);
    if (!r) {
      const deleting = !!job.path && pendingRemoval(job.path);
      ok(res, {
        child, state: deleting ? 'removing' : 'checking', removing: job.path, branchKept: job.branch,
        do: `${deleting ? 'DELETING in the background; it finishes on its own' : 'still CHECKING the worktree; it is deleted in the background if it passes'}. Do not repeat it: \`dreamcontext super worktree list\` shows \`removing\` while it runs, \`removeFailed\` if it did not go.`,
      });
      return;
    }
    if (r.status !== 200) { refuse(res, r.status, r.error, r.message, r.details ?? {}); return; }
    ok(res, { child, state: 'removed', removed: r.removed, branchKept: r.branchKept });
  },

  end: async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    const force = b.force === true;
    if (b.idle === true) {
      // `--idle`: the list first; `--idle --yes` ends every one of them.
      const now = Date.now();
      const rows = Object.entries(c.state.children)
        .filter(([, ch]) => ch.endedAt === undefined)
        .map(([sid, ch]) => ({ sid, ch, status: childStatus(sid, now) }))
        .filter((r) => r.status === 'idle' || r.status === 'gone');
      const list = (r: typeof rows[number]) => ({ child: r.sid, status: r.status, brief: wrapUntrusted(vaultNameOf(c.who.contextRoot), r.ch.brief) });
      const mine = rows.filter((r) => !r.ch.adopted);
      const owners = rows.filter((r) => r.ch.adopted);
      if (b.yes !== true) {
        ok(res, {
          idle: mine.map(list), ownersChats: owners.map(list),
          next: mine.length ? 'run `dreamcontext super end --idle --yes` to end these (the owner\'s own chats stay)' : 'nothing idle to end',
        });
        return;
      }
      const results = [];
      for (const r of mine) results.push(await endChild(c, r.sid, false));
      ok(res, endAnswer(results));
      return;
    }
    const raw = Array.isArray(b.children) ? b.children : typeof b.child === 'string' ? [b.child] : [];
    const ids = [...new Set(raw.filter((x): x is string => typeof x === 'string'))];
    if (!ids.length || ids.length > MAX_CONTAINERS * 2) { refuse(res, 400, 'invalid_args', 'name the children to end (or --idle)'); return; }
    for (const id of ids) {
      if (!SESSION_ID_RE.test(id) || !hasChild(c.state, id)) {
        const whose = otherHolder(c, id);
        if (whose) { refuse(res, 409, 'other_super', otherSuperText(whose)); return; }
        refuse(res, 404, 'unknown_child', `${id.slice(0, 80)} is not one of your children (\`dreamcontext super state\` lists them)`);
        return;
      }
    }
    const results = [];
    for (const id of ids) results.push(await endChild(c, id, force));
    if (results.length === 1 && !results[0].ended) {
      const r = results[0];
      refuse(res, 409, r.reason ?? 'refused', r.message ?? 'the child was not ended', { refused: true, ended: false, child: r.child, ...(r.background ? { background: r.background } : {}) });
      return;
    }
    ok(res, endAnswer(results));
  },

  resume: async (c, b, res) => {
    if (!requireHandedOver(c, res)) return;
    if (!requireMemberReady(c, res)) return;
    // A child of its own the record pruned into history (a hand-over while a relaunch had cut it):
    // back first, still its own (never the owner's): a running one as a running child, a stopped one
    // as an ended child the usual resume reopens (field 2026-12-08).
    // His turn as the call came in: the resume may end after it (plan delegate-hiz).
    const turnAtCall = callTurn(c, b);
    const asked = str(b.child);
    if (asked && SESSION_ID_RE.test(asked) && ownFormerChild(c.state, asked)) {
      const running = isLiveChat(asked);
      if (running && phoneHeld(asked)) { refusePhoneHeld(res); return; }
      c.state = await writeSuper(c.who.contextRoot, c.superId, (s) => { reclaimFormerChild(s, asked, running); });
    }
    const child = childArg(c, b, res);
    if (!child) return;
    if (b.full === true) {
      // "Tam doğrula" on a finished or parked child: the worktree's lane becomes full, the child
      // comes back the usual way, then it hears to take the same diff through the whole chain.
      const why = await raiseToFull(c, child);
      if (why) { refuse(res, 409, why.error, why.message); return; }
      const back = await resumeCore(c, { ...b, full: undefined });
      if (back.json.ok !== true) { refuse(res, back.status >= 400 ? back.status : 409, String(back.json.error ?? 'not_resumed'), `the lane is full now, but the child did not come back: ${String(back.json.message ?? '')}`); return; }
      await SUPER_VERB_HANDLERS.send(c, { child, text: FULL_VERIFY_MESSAGE }, res);
      return;
    }
    const originArg = jobOrigin(c, b);
    if (originArg.error) { refuse(res, 400, 'invalid_args', originArg.error); return; }
    const root = c.who.contextRoot;
    const ch = c.state.children[child];
    // The owner's own chat, like `end`, `update` and `adopt`: reopened (or made a child again
    // while it runs) only on his word.
    if (ownersChat(child, ch) && b.force !== true) {
      refuse(res, 409, 'adopted', 'that is the owner\'s own chat; reopen it only when he asks, with --force');
      return;
    }
    if (phoneHeld(child)) { refusePhoneHeld(res); return; }
    if (isLiveChat(child)) {
      // Ended yet running: the owner reopened it, and on his word it is a child again (his).
      // Its card: brought back for an ended one, made for one that somehow has none.
      let container: string | null = null;
      const after = await writeSuper(root, c.superId, (s) => {
        const x = s.children[child];
        if (!x) return;
        if (phoneHeld(child)) throw new PhoneHeldError(child);
        // A new run only when it was ended: a resume of a child that runs on keeps the owner's hold.
        const wasEnded = x.endedAt !== undefined;
        if (wasEnded) { delete x.endedAt; x.adopted = true; }
        container = ensureChatContainer(s, child, x.brief, wasEnded);
      });
      await markOwnersJob(c, child, b, turnAtCall);
      ok(res, { child, resumed: false, running: true, ...cardOutcome(container, child, after) });
      return;
    }
    // One worktree, one live session: a child parked in a worktree another live child works in
    // stays parked. Only this verb: a restart's window restore and 'continue' turns do not pass here.
    if (ch.worktree || ch.branch) {
      const holder = liveChildInWorktree(c.state, { path: ch.worktree, branch: ch.branch }, child);
      if (holder) { refuseWorktreeBusy(res, holder, { path: ch.worktree, branch: ch.branch }, 'resume'); return; }
    }
    const mode = str(b.mode) ?? ch.mode ?? 'basic';
    if (!(MODES as readonly string[]).includes(mode)) { refuse(res, 400, 'invalid_args', `mode must be one of ${MODES.join(' | ')}`); return; }
    const model = str(b.model) ?? ch.model;
    if (model && !sanitizeModel(model)) { refuse(res, 400, 'invalid_args', 'model is not a model id'); return; }
    // D6 on a model the call names; the child's own saved model is never refused (D9).
    const askedModel = str(b.model);
    if (askedModel && modelRefusedFor(ch.tool, askedModel, res)) return;
    let effort = str(b.effort) ?? ch.effort;
    if (effort && !(EFFORTS as readonly string[]).includes(effort)) { refuse(res, 400, 'invalid_args', `effort must be one of ${EFFORTS.join(' | ')}`); return; }
    // C10 when the call changes a setting (a child made before this build, resumed as it was, never).
    let policyCtx: JobContext | undefined;
    if (!ch.adopted && (str(b.mode) || str(b.model) || str(b.effort))) {
      const rk = riskArg(b);
      if ('error' in rk) { refuse(res, 400, 'invalid_args', rk.error); return; }
      const ow = ownerWordsArg(c, b);
      if (ow.error) { refuse(res, 400, ow.error === 'owner_words_unverified' ? 'owner_words_unverified' : 'invalid_args', ow.error === 'owner_words_unverified' ? OWNER_WORDS_UNVERIFIED : ow.error); return; }
      const grant = ow.grant ?? turnGrant(c, originArg.ref);
      if (askedModel && askedModel !== ch.model) {
        const gate = openRouterGate(askedModel, jobWords(ch.context, grant));
        if (gate) { refuse(res, 400, gate.error, gate.message); return; }
      }
      const v = childPolicy({ tool: ch.tool, mode, model, effort, risk: rk.risk ?? ch.context?.policy?.risk, full: childLaneFull(ch), ownerAsked: !!ow.asks, prior: childPrior(ch) }, jobWords(ch.context, grant),
        { lowerOnModeSwitch: !!str(b.mode) && !str(b.effort) && mode !== (ch.mode ?? 'basic'), modelKept: true });
      if (!v.ok) { refuse(res, 400, v.error, v.message); return; }
      if (!v.skipped) { effort = v.effort; policyCtx = withPolicy(ch.context, v, grant); }
    }
    // A resumed child is a live child again: the same cap as a delegate.
    const room = delegationAllowed(c.state, Date.now(), (await readVaultLive(c.who.contextRoot).catch(() => 0)) + vaultDelegating(c.who.contextRoot) + vaultStarting(c.who.contextRoot));
    // Starts still in flight in this Super count too (plan delegate-hiz: none of them blocks its turn).
    const inFlightNow = noteDelegating(superKey(root, c.superId), 0) + startingCount(superKey(root, c.superId));
    if (!room.ok || room.live + inFlightNow >= room.max) {
      const own = room.bound === 'own' || room.ok;
      refuse(res, 409, 'held', own
        ? `${room.live + inFlightNow} children are running or starting (at most ${room.max}); end one first`
        : `${room.vaultLive} children are running in this project across every Super (at most ${room.vaultMax} together); end one first`,
      { held: true, live: own ? room.live + inFlightNow : room.vaultLive, max: own ? room.max : room.vaultMax, ...(own ? {} : { reason: 'vault_cap' }) });
      return;
    }
    if (!liveTranscriptPath(root, child)) { refuse(res, 404, 'no_transcript', 'that child has no transcript to resume'); return; }
    // A dal-yalnız child (its clean worktree removed after its end, D15): the worktree comes back
    // at the path its conversation is keyed by, on its branch, before the window reopens it (K7).
    // Not possible (branch checked out elsewhere, gone): it starts without one and says so.
    let reattached: { worktree: string; branch: string; repo: string } | null = null;
    let worktreeNote: string | undefined;
    // Its new process is this resume's doing, never the owner reopening it (inbox noteChatStarted).
    noteResuming(child, true);
    // In flight it counts against the cap like a delegate (plan delegate-hiz: the Super no longer
    // waits for it, so the next delegate or resume of the same turn must see it).
    const resumeKey = superKey(root, c.superId);
    noteDelegating(resumeKey, 1);
    // Held before its checkout is read, until the record says it runs: the janitor leaves it.
    holdForResume(child, true);
    try {
    if (ch.branch || ch.lastBranch) {
      const co = await childCheckout(dirname(root), ch, { removing: removingWorktrees() });
      // A detached worktree is still listed: the session reopens in it, nothing to say.
      if (co.elsewhere?.kind === 'moved' && ch.worktree && pendingRemoval(ch.worktree)) {
        refuse(res, 409, 'removing', `${ch.worktree} is still being removed: resume it again once \`super worktree list\` no longer shows it`);
        return;
      }
      if (co.elsewhere?.kind === 'moved') worktreeNote = `resumed without re-attaching super/*: ${co.elsewhere.message}`;
      else if (!co.elsewhere && !co.worktree && co.branch) {
        startStep('worktree');
        const r = await reattachChildWorktree({ projectRoot: dirname(root), child: ch, removing: removingWorktrees(), seedLater: true });
        // Never a child on top of a removal: what it wrote there would be deleted with it.
        if ('why' in r && ch.worktree && (removingWorktrees().has(ch.worktree) || pendingRemoval(ch.worktree))) {
          refuse(res, 409, 'removing', `${r.why}; ${ch.worktree} is still being removed: resume it again once \`super worktree list\` no longer shows it`);
          return;
        }
        if ('why' in r) worktreeNote = `resumed without its worktree: ${r.why}`;
        else reattached = r;
      } else if (co.worktree && co.branch && co.repo) {
        // Kept, but the janitor may have stripped its node_modules: they come back in the
        // background (plan delegate-hiz); a heavy step it runs meanwhile waits for them.
        seedChildDepsInBackground(co.repo.path, co.worktree, co.branch);
      }
    }
    startStep('reopening');
    const r = await reopenChild(c.token, { root, superId: c.superId, child, mode, model, effort, brief: ch.brief, mcp: ch.mcp ?? [], tool: ch.tool, sleep: ch.sleep === true });
      if (!r.ok) { refuse(res, r.error === 'no_window' ? 409 : 502, r.error, 'the window could not reopen the child'); return; }
      // What the window ACTUALLY started it with: a parked tab comes back as it was parked, so
      // the record holds that, never a request the window did not apply. An older window that
      // reports nothing: the request.
      const used = usedSettings(r.result, { mode, model, effort });
      let container: string | null = null;
      let startError: string | null = null;
      // A kept line or message is its next turn: working until that turn runs, never `done` before.
      const goesOn = await serverKeptWaits(resumeKey, child).catch(() => false);
      const after = await writeSuper(root, c.superId, (s) => {
        const x = s.children[child];
        if (!x) return;
        if (phoneHeld(child)) throw new PhoneHeldError(child);
        delete x.endedAt;
        setRow(x, 'working');
        if (goesOn) x.resuming = Date.now();
        // The re-attached worktree goes back into the record (the grant index reads it there).
        if (reattached) { x.worktree = reattached.worktree; x.repo ??= reattached.repo; }
        startError = takeStartError(child);
        if (startError) startFailedDraft(s, child, startError);
        if (used.mode === 'basic') delete x.mode; else x.mode = used.mode;
        if (used.model) x.model = used.model; else if (used.reported) delete x.model;
        if (used.effort) x.effort = used.effort; else if (used.reported) delete x.effort;
        // C10: the record holds what was actually used.
        if (policyCtx?.policy) x.context = { ...policyCtx, policy: { ...policyCtx.policy, model: used.model ?? policyCtx.policy.model, effort: used.effort ?? policyCtx.policy.effort } };
        container = ensureChatContainer(s, child, x.brief, true);
      });
      // A `super send` kept between that read and this write found the child still ended, so it
      // could not mark it itself.
      if (!startError && !goesOn && await serverKeptWaits(resumeKey, child).catch(() => false)) {
        await writeSuper(root, c.superId, (s) => { const x = s.children[child]; if (x) markKeptTurn(x); });
      }
      if (startError) void pumpSuper(root, c.superId); else if (!isLiveChat(child)) expectChild(root, child);
      await markOwnersJob(c, child, b, turnAtCall);
      const asked = { mode: str(b.mode), model: str(b.model), effort: str(b.effort) };
      const ignored = (['mode', 'model', 'effort'] as const).filter((k) => asked[k] && asked[k] !== used[k]);
      ok(res, {
        child, resumed: !startError, ...(startError ? { started: false, startError: wrapUntrusted(vaultNameOf(root), startError) } : {}), mode: used.mode, ...(used.model ? { model: used.model } : {}), ...(used.effort ? { effort: used.effort } : {}),
        ...cardOutcome(container, child, after),
        ...(ignored.length ? { note: `it came back as it was parked (${ignored.join(', ')} unchanged); \`super update\` changes that` } : {}),
        ...(reattached ? { worktree: reattached.worktree, branch: reattached.branch } : {}),
        ...(worktreeNote ? { worktreeNote } : {}),
      });
    } finally {
      noteDelegating(resumeKey, -1);
      noteResuming(child, false);
      holdForResume(child, false);
    }
  },

  update: async (c, b, res) => {
    // A RUNNING child, through the window's own `model`, `effort` and `mode` verbs into its tab
    // (the super's token, the child's limits: a delegate's modes, model ids and efforts).
    if (!requireHandedOver(c, res)) return;
    const child = childArg(c, b, res);
    if (!child) return;
    if (b.full === true) {
      // `--full` is a change on its own: the lane only ever goes up, and the child is told.
      if (str(b.mode) || str(b.model) || str(b.effort)) { refuse(res, 400, 'invalid_args', 'run --full on its own, then --mode, --model or --effort in a second call'); return; }
      const why = await raiseToFull(c, child);
      if (why) { refuse(res, 409, why.error, why.message); return; }
      await SUPER_VERB_HANDLERS.send(c, { child, text: FULL_VERIFY_MESSAGE }, res);
      return;
    }
    const ch = c.state.children[child];
    const mode = str(b.mode);
    if (mode && !(MODES as readonly string[]).includes(mode)) { refuse(res, 400, 'invalid_args', `mode must be one of ${MODES.join(' | ')}`); return; }
    const model = str(b.model);
    if (model && !sanitizeModel(model)) { refuse(res, 400, 'invalid_args', 'model is not a model id'); return; }
    if (model && modelRefusedFor(ch?.tool, model, res)) return;
    const effort = str(b.effort);
    if (effort && !(EFFORTS as readonly string[]).includes(effort)) { refuse(res, 400, 'invalid_args', `effort must be one of ${EFFORTS.join(' | ')}`); return; }
    if (!mode && !model && !effort) { refuse(res, 400, 'invalid_args', 'name what changes: --mode, --model or --effort'); return; }
    if (ch.endedAt !== undefined) {
      refuse(res, 409, 'ended', 'that child was ended; `dreamcontext super resume <child>` with the same flags reopens it with them');
      return;
    }
    if (!isLiveChat(child)) {
      refuse(res, 409, 'not_running', 'that child is not running; `dreamcontext super resume <child>` with the same flags reopens it with them');
      return;
    }
    if (ch.adopted && b.force !== true) {
      refuse(res, 409, 'adopted', 'that is the owner\'s own chat; change it only when he asks, with --force');
      return;
    }
    // C10 on the settings the call leaves (his chats are outside the policy). A mode switch that
    // keeps an effort nothing allows for the new mode lowers it, as its own step before the respawn.
    let effortStep = effort;
    let policyCtx: JobContext | undefined;
    if (!ch.adopted) {
      const originArg = jobOrigin(c, b);
      if (originArg.error) { refuse(res, 400, 'invalid_args', originArg.error); return; }
      const rk = riskArg(b);
      if ('error' in rk) { refuse(res, 400, 'invalid_args', rk.error); return; }
      const ow = ownerWordsArg(c, b);
      if (ow.error) { refuse(res, 400, ow.error === 'owner_words_unverified' ? 'owner_words_unverified' : 'invalid_args', ow.error === 'owner_words_unverified' ? OWNER_WORDS_UNVERIFIED : ow.error); return; }
      const grant = ow.grant ?? turnGrant(c, originArg.ref);
      const nextMode = mode ?? ch.mode ?? 'basic';
      // Plan model-bilgisi D8: a model the table calls weak for the work this child now does, unless his word names it.
      if (model || mode) {
        const weak = settleModel({
          tool: ch.tool as OtherTool | undefined, model: model ?? ch.model, effort: effort ?? ch.effort, mode: nextMode,
          risk: rk.risk ?? ch.context?.policy?.risk, worktree: !!ch.worktree, words: jobWords(ch.context, grant),
          keptModel: !model || model === ch.model,
          claudeOnly: true, ready: () => [], claudeNear: false, rooms: (t) => accountsWithRoom(t), refused: () => null,
        });
        if (!weak.ok) { refuse(res, 400, weak.error, weak.message); return; }
        if (weak.warning) replyExtra.set(res, { warning: weak.warning });
      }
      const v = childPolicy({ tool: ch.tool, mode: nextMode, model: model ?? ch.model, effort: effort ?? ch.effort, risk: rk.risk ?? ch.context?.policy?.risk, full: b.full === true || childLaneFull(ch), ownerAsked: !!ow.asks, prior: childPrior(ch) },
        jobWords(ch.context, grant), { lowerOnModeSwitch: !!mode && !effort && nextMode !== (ch.mode ?? 'basic'), modelKept: true });
      if (!v.ok) { refuse(res, 400, v.error, v.message); return; }
      if (!v.skipped) {
        if (v.effortLowered) effortStep = v.effort;
        policyCtx = withPolicy(ch.context, v, grant);
      }
    }
    // Model and effort first: they apply in place, and a mode change then respawns the chat
    // carrying them (a mode sent first would leave the next verb naming a tab being replaced).
    const steps: Array<{ verb: 'model' | 'effort' | 'mode'; args: Record<string, unknown> }> = [];
    if (model) steps.push({ verb: 'model', args: { tab: child, model } });
    if (effortStep) steps.push({ verb: 'effort', args: { tab: child, level: effortStep } });
    if (mode) steps.push({ verb: 'mode', args: { tab: child, mode } });
    const applied: Record<string, unknown> = {};
    const record = () => writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
      const x = s.children[child];
      if (!x) return;
      if ('model' in applied && model) x.model = model;
      if ('effort' in applied && effortStep) x.effort = effortStep;
      if ('mode' in applied && mode) { if (mode === 'basic') delete x.mode; else x.mode = mode; }
      if (policyCtx && Object.keys(applied).length === steps.length) x.context = policyCtx;
    });
    for (const step of steps) {
      const r = await sendWindowCommand(c.token, step.verb, step.args);
      // A mode is the process's launch: with no tab to restart it in, the server restarts the child
      // here, on every setting the call names at once (an effort sent live first would start a
      // turn, and a busy child is never restarted).
      if (!r.ok && mode && windowHasNoTab(r.error)) {
        if (Object.keys(applied).length) await record();
        const why = await restartForMode(c, child, { ...b, ...(effortStep ? { effort: effortStep } : {}) }, mode);
        if (why) { refuse(res, why.status, why.error, why.message, { child, applied }); return; }
        for (const s of steps) applied[s.verb] ??= { via: 'server', restarted: true };
        break;
      }
      // The window does not hold this running child: the server switches its process itself.
      if (!r.ok && windowLacksChild(r.error) && step.verb !== 'mode'
        && crewHandle(child)?.applySetting?.(step.verb === 'model' ? { model: model as string } : { effort: effortStep as string })) {
        applied[step.verb] = { via: 'server' };
        continue;
      }
      if (!r.ok) {
        if (Object.keys(applied).length) await record();
        refuse(res, 409, r.error === 'no_window' ? 'no_window' : 'window_refused', r.error === 'no_window'
          ? 'no window is showing the Super Agent right now'
          : `the window did not change its ${step.verb}: ${oneLine(r.error).slice(0, 200)}`, { child, applied });
        return;
      }
      applied[step.verb] = r.result ?? true;
    }
    await record();
    ok(res, { child, applied, ...(effortStep && effortStep !== effort ? { note: `effort lowered to ${effortStep}: nothing allows a higher one for develop (\`--risk\`, \`--full\` or his words)` } : {}) });
  },

  adopt: async (c, b, res) => {
    // An open chat of THIS project becomes a child mid-hand-over. Every chat the super did not
    // start is the owner's, so it is adopted only on his word (`--force`); the super's own
    // session, another mode's chat, another vault's and a closed one never.
    if (!requireHandedOver(c, res)) return;
    const root = c.who.contextRoot;
    const sid = str(b.chat);
    const vault = vaultNameOf(root);
    if (!sid || !SESSION_ID_RE.test(sid) || isReservedId(sid) || sid === c.state.session) {
      refuse(res, 404, 'unknown_chat', 'name an open chat of this project by its session id (`dreamcontext window state` lists them)');
      return;
    }
    // Another super's session or child is never this one's (plan-r10 1): refused, never taken over.
    const owner = superOfChild(sid) ?? superOfSession(sid);
    if (heldByAnotherSuper(c, owner)) {
      refuse(res, 409, 'other_super', 'that chat belongs to another Super (a member\'s, or the project\'s own); it is never adopted');
      return;
    }
    const have = hasChild(c.state, sid) ? c.state.children[sid] : undefined;
    if (have && have.endedAt === undefined) { ok(res, { child: sid, adopted: false, already: true }); return; }
    if (adoptableChats([sid], vault).length !== 1) {
      if (have) { refuse(res, 409, 'ended', 'that child was ended; `dreamcontext super resume <child>` reopens it'); return; }
      refuse(res, 404, 'unknown_chat', 'not an open chat of this project (an Assistant, a Super Agent or a closed chat is never adopted)');
      return;
    }
    // A child this Super started that was pruned into its history (never the owner's adopted
    // chat): its own, taken back without his word (field 2026-12-08).
    const own = ownFormerChild(c.state, sid);
    // Not a running child of yours: a chat you never started, or an ended child he reopened.
    if (b.force !== true && !own) {
      refuse(res, 409, 'owners_chat', 'that is the owner\'s own chat; adopt it only when he asks, with --force');
      return;
    }
    // A chat a remote screen holds (or is opening) is never adopted: nothing is written.
    if (phoneHeld(sid)) { refusePhoneHeld(res); return; }
    const brief = oneLine(str(b.brief) ?? '').slice(0, MAX_BRIEF);
    let container: string | null = null;
    const after = await writeSuper(root, c.superId, (s) => {
      if (phoneHeld(sid)) throw new PhoneHeldError(sid);
      container = adoptChat(s, sid, brief, Date.now(), own);
    });
    void pumpSuper(root, c.superId);
    // Its live edge now (K6): its crew handle has been up since its spawn, so what is held goes in.
    void ownerCardLiveEdge(sid).catch(() => undefined);
    ok(res, { child: sid, adopted: true, ...(own ? { own: true } : {}), ...cardOutcome(container, sid, after) });
  },

  'team-amend': async (c, b, res) => {
    // A member's instructions, corrected. Only a recorded Super session reaches this door
    // (`authorizeSuperAgent`): a child, a member's run and a terminal are refused above. The
    // project's Super corrects any member; a member's own Super corrects ITSELF only, from the
    // owner's feedback in its chat (owner 2026-11-15), `own_member_only` for another. Text fields
    // only; anything else in the body is ignored, so no field of a member's reach can ride.
    if (!requireHandedOver(c, res)) return;
    const root = c.who.contextRoot;
    const member = str(b.member);
    if (!member || !okMember(member)) {
      refuse(res, 404, 'unknown_member', 'name a member of this project\'s AI Team by its slug (`dreamcontext agents list`)');
      return;
    }
    const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
    try {
      const a = amendMember(root, {
        member, why: text(b.why) ?? '', prompt: text(b.prompt), soul: text(b.soul), job: text(b.job), routine: str(b.routine), session: c.who.sessionId,
        self: memberOfSuperId(c.superId), quote: text(b.quote),
        // G1 (D13): his words typed in THIS Super's conversation, relays included.
        ...(text(b.quote) ? { ownerQuote: quoteHere(text(b.quote)!, { keys: [c.who.sessionId].filter((k): k is string => !!k) }) } : {}),
      });
      ok(res, {
        receipt: `AMENDED ${a.id}${a.waits ? ' waits' : ''}`,
        amendment: a.id,
        changed: a.changes.map((x) => (x.routine ? `${x.routine}:${x.field}` : x.field)),
        approved: approvedTargets(root, member),
        // Applied and stamped even when flagged (the owner talks to Super, plan-r10 1e); the trace
        // row names what the risk filter saw, and he can take it back.
        ...(a.risks?.length ? { flagged: a.risks } : {}),
        ...(a.waits ? { waits: 'card' } : {}),
      });
    } catch (err) {
      if (err instanceof AmendmentRefused) { refuse(res, err.status, err.code, wrapUntrusted(vaultNameOf(root), err.message)); return; }
      if (isNotOwnerError(err)) { refuse(res, 403, 'not_owner', wrapUntrusted(vaultNameOf(root), err.message)); return; }
      if (err instanceof AutomationError) { refuse(res, 400, 'invalid_args', wrapUntrusted(vaultNameOf(root), err.message)); return; }
      throw err;
    }
  },

  'team-cancel': async (c, b, res) => {
    // `super team cancel <job>` (Acme 2026-11-21: a deleted member's job read "working" for 16
    // days and nothing could close it): the Super closes a job it gave, open or never ended. Its
    // member's request closes with it when its record holds one; nothing is deleted.
    const id = str(b.job);
    const root = c.who.contextRoot;
    const j = id && TEAM_JOB_ID_RE.test(id) ? c.state.team.find((x) => x.id === id) : undefined;
    if (!j) { refuse(res, 404, 'unknown_team', 'name one of your team jobs (`dreamcontext super state` lists them under `team`)'); return; }
    const why = oneLine(typeof b.why === 'string' ? b.why : '').slice(0, MAX_BRIEF);
    // A headless run still going would end unheard: its member's work goes on, so it ends first.
    if (!j.request && (sayJobRuns(liveSayJob(root, j)) || runIsActive(agentActivity(root, j.member), j.runId))) {
      refuse(res, 409, 'still_running', 'its member\'s run is still going: wait for its ending (its event comes by itself)');
      return;
    }
    let cancelled = false;
    await writeSuper(root, c.superId, (s) => {
      if (cancelTeamJob(s, j.id)) cancelled = true;
      // A child result promised to this job (`team answer --after`) is owed to nobody now.
      if (cancelled) for (const ch of Object.values(s.children)) if (ch.reportTo?.team === j.id) delete ch.reportTo;
    });
    if (!cancelled) { refuse(res, 409, 'already_closed', 'that job already ended: its done or stuck was told'); return; }
    // The member's own request closes too (with what waits on it). A member already working on it
    // hears the cancel as its own event, so it stops; what it already did it tells main itself.
    let requestClosed = false;
    let memberTold = false;
    const memberId = superIdOfMember(j.member);
    if (j.request && existsSync(superRecordPath(root, memberId))) {
      const request = j.request;
      const line = why ? `Cancelled by the Super Agent: ${why}` : 'Cancelled by the Super Agent.';
      try {
        await writeSuper(root, memberId, (s) => {
          const q = s.queue.find((x) => x.id === request && x.kind === 'request');
          const started = !!q && (q.state === 'delivered' || q.acceptedAt !== undefined);
          if (!closeMemberRequestDraft(s, request, line)) return;
          requestClosed = true;
          if (!started || !s.session) return;
          s.queue.push({ id: newQueueId(), sessionId: s.session, kind: 'reply', state: 'pending', createdAt: Date.now(), text: `${j.brief}. ${line}`.slice(0, MAX_REQUEST_TEXT), workOrigin: `main:${request}`, cancels: true });
          memberTold = true;
        });
      } catch { /* main's job is closed; the member's record keeps its request */ }
      if (memberTold) void pumpSuper(root, memberId);
    }
    void pumpSuper(root);
    ok(res, { job: j.id, member: j.member, cancelled: true, ...(j.request ? { requestClosed, memberTold } : {}) });
  },

  'team-ask': async (c, b, res) => {
    // A job for one of THIS project's AI Team members: a `request` in the member's OWN Super
    // (`teamAskRequest`, live since Wave 3), its one conversation and main's one card for it
    // (plan-r10 1, 1b; owner i74xj5: "aynı üyeye tek konuşma, tek kart"). The Wave 1 headless
    // chain below (`replyToAgent` / `sayToAgent`) runs only when a test selects the `say` route.
    if (!requireHandedOver(c, res)) return;
    const root = c.who.contextRoot;
    const vault = vaultNameOf(root);
    const member = str(b.member);
    if (!member || !okMember(member)) {
      refuse(res, 404, 'unknown_member', 'name a member of this project\'s AI Team by its slug (`dreamcontext agents list`)');
      return;
    }
    const text = typeof b.text === 'string' ? b.text : '';
    if (!text.trim()) { refuse(res, 400, 'invalid_args', 'write the job for the member'); return; }
    // The member's queue keeps at most MAX_REQUEST_TEXT of a request (store.ts `cap`): a longer
    // job would reach it head-only, without a word. Refused whole instead, with the way through.
    if (text.length > MAX_REQUEST_TEXT) {
      refuse(res, 400, 'text_too_long', `the job is ${text.length} characters; at most ${MAX_REQUEST_TEXT} reach a member, so nothing was sent. Write the long part to a file (\`_dream_context/tmp/super-prompts/<slug>/brief.md\`) and give the member a short job naming that path`);
      return;
    }
    const origin = jobOrigin(c, b);
    if (origin.error) { refuse(res, 400, 'invalid_args', origin.error); return; }
    // K1, K3: where he wants its result, and the task whose decision ledger it carries.
    const target = str(b.target);
    if (target !== undefined && !isWhereTarget(target)) { refuse(res, 400, 'invalid_args', `--target must be one of ${WHERE_TARGETS.join(' | ')}`); return; }
    const task = str(b.task);
    if (task !== undefined && !(await taskFileOk(root, task))) { refuse(res, 404, 'unknown_task', `no task "${task}" in this project (state/<slug>.md)`); return; }
    // The post it comes from (`none` = no post): the one link to what he said under it.
    const postArg = str(b.post);
    const post = postArg === undefined ? undefined : postArg === 'none' ? null : postArg;
    if (post && !resolvePostRef(post)) { refuse(res, 404, 'unknown_post', 'name a post by its ref (`<project>:<author>:<stamp>`), or `none`'); return; }
    // Refused before anything starts, queues or reaches the thread. `model` / `effort` are this
    // job's alone: they ride its spawn, never the member's file, and no hash sees them.
    const light = b.light === true;
    const picked = parseModelOverride(b, agentModelChoices());
    if (!picked.ok) { refuse(res, 400, 'invalid_args', picked.message); return; }
    const override: SpawnModelOverride | null = light
      ? { model: picked.override?.model ?? LIGHT_DEFAULT_MODEL, effort: picked.override?.effort ?? LIGHT_DEFAULT_EFFORT, light: true }
      : picked.override && { ...picked.override, oneJob: true as const };
    // Live (plan-r10 1, Wave 3): a request in the member's OWN Super. The headless say chain below
    // is reached only when a test selects it (`setTeamAskRouteForTest('say')`).
    // K4: an outward step the owner approved rides the job to the member (its message, rule or step card).
    const named = outwardGrant(c, b, origin.ref);
    if ('error' in named) { refuse(res, 400, named.error, named.message); return; }
    if (named.grant && teamAskRoute !== 'request') { refuse(res, 400, 'invalid_args', '--outward rides a request to the member only'); return; }
    if (teamAskRoute === 'request') {
      // The member reads the composed text (target line, ledger): that is what must fit, never cut by the store.
      const full = teamJobText(root, vault, text, target as WhereTarget | undefined, task);
      if (full.length > MAX_REQUEST_TEXT) {
        refuse(res, 400, 'text_too_long', `the job with its target line and the task's decisions is ${full.length} characters; at most ${MAX_REQUEST_TEXT} reach a member, so nothing was sent. Write the long part to a file (\`_dream_context/tmp/super-prompts/<slug>/brief.md\`) and give the member a short job naming that path`);
        return;
      }
      await teamAskRequest(c, b, res, member, full, origin.ref, light, override, { ...(target ? { target: target as WhereTarget } : {}), ...(task ? { task } : {}), ...(post !== undefined ? { post } : {}) }, named.grant, named.claim);
      return;
    }
    // The member's conversation: its chain root, continued when it can be (`continueBlock`).
    const chain = memberRoot(c.state, member);
    let r: SayResult | null = null;
    let continued = false;
    if (chain && continueBlock(root, c.state, chain, member, light, override) === null) {
      const rr = replyToAgent(root, { slug: member, runId: chain.runId, text, via: 'super', ...(override ? { override } : {}) });
      if (rr.ok) { r = rr; continued = true; }
      // The machine is full: the same 429 a fresh run would get, nothing queued.
      else if (rr.code === 'say_at_limit') { refuse(res, 429, rr.code, rr.message); return; }
      // Any other refusal (busy one-off, not bound, a question, a stale run): a fresh root below.
    }
    if (!r) {
      // A new root on the member's card opens with where the conversation stood.
      const preamble = chain ? chainPreamble(root, chain) : '';
      const sayText = preamble && preamble.length + text.length <= TEAM_SAY_MAX ? `${preamble}${text}` : text;
      r = sayToAgent(root, { slug: member, text: sayText, via: 'super', ...(override ? { override } : {}) });
    }
    if (!r.ok) {
      if (r.code === 'not_found' || r.code === 'say_disabled') {
        // Gone or turned off: an approval question about it no longer waits on the owner.
        await closeApprovalsFor(root, member);
      }
      if (r.code === 'not_found') {
        refuse(res, 404, 'unknown_member', `no AI Team member "${member}" in this project (\`dreamcontext agents list\`)`);
        return;
      }
      if (r.code === 'say_unapproved') {
        // A member waits for approval only when its ONE card does (a synced or widening change,
        // plan-r10 1e): a local member never gets here. His strip points him at that card.
        const ownerText = `${member} waits for its one approval card (on its stage, and in "Üyeleri yönet"), so the Super Agent cannot give it a job. Open the card there, then tell the Super Agent.`;
        let item: string | null = null;
        await writeSuper(root, c.superId, (s) => { item = askOwnerToApprove(s, member, ownerText); });
        refuse(res, 409, 'say_unapproved', `${wrapUntrusted(vault, r.message)} You cannot approve it: the owner does, on its approval card (its stage, or "Üyeleri yönet"). His queue strip asks him now; give the job again once he says so.`, { item });
        return;
      }
      // Its title can ride the refusal (a shared brain's text): fenced.
      refuse(res, r.status, r.code, wrapUntrusted(vault, r.message));
      return;
    }
    const out = r.body as { runId?: unknown; entryId?: unknown; queued?: unknown; job?: { id?: unknown; kind?: unknown } };
    const runId = continued && chain ? chain.runId : typeof out.runId === 'string' ? out.runId : new Date().toISOString();
    // What it runs on, for its record and card. The job already started: a failed read costs the
    // member's half of that record, never the record.
    let settings: { model: string | null; effort: string | null } = { model: null, effort: null };
    try { settings = memberCallState(root, member).manifest ?? settings; } catch { /* its own pick stands */ }
    const used = spawnModel(settings as Parameters<typeof spawnModel>[0], override);
    const job: SuperTeamJob = {
      id: newTeamJobId(),
      member,
      runId,
      ...(used.model ? { model: used.model } : {}),
      ...(used.effort ? { effort: used.effort } : {}),
      ...(light ? { light: true as const } : {}),
      ...(typeof out.entryId === 'string' ? { entryId: out.entryId } : {}),
      jobKind: continued || out.job?.kind === 'reply' ? 'reply' : 'run',
      ...(typeof out.job?.id === 'string' ? { jobId: out.job.id } : {}),
      queued: out.queued === true,
      brief: oneLine(str(b.brief) ?? firstLine(text, MAX_BRIEF)).slice(0, MAX_BRIEF),
      startedAt: Date.now(),
      // Asked for in the owner's own turn (or for his message, `--origin`): he waits on its
      // result, and every result of it links under that message.
      ...(ownersTurn(c) || origin.ref ? { awaited: true as const } : {}),
      ...(origin.ref ? { origin: origin.ref } : {}),
      // Its ending is owed to the super until its done or stuck is told (watched until then).
      open: true,
      // The same member again: its conversation goes on, on its one card, and it is Super's
      // follow-up, never the owner's words (`teamItemLines`).
      ...(continued && chain ? { followUpOf: chain.id, by: 'super' as const } : {}),
    };
    await writeSuper(root, c.superId, (s) => recordTeamJob(s, job));
    if (job.jobKind === 'reply' && job.jobId) recordReplyEnding(root, job.id, job.jobId);
    // A run's ending is in its thread and run cache already: the write queues its event for the
    // super and pushes the window, so the job's card turns done or failed without a poll.
    if (job.jobKind === 'run' && job.jobId) void whenRunSettles(job.jobId)?.then(() => teamJobSettled(root, job.id)).catch(() => { /* best-effort */ });
    ok(res, {
      job: job.id, member, runId, queued: job.queued, status: job.queued ? 'queued' : 'running',
      ...(continued ? { continued: true, root: chain!.id } : {}),
      ...(job.model ? { model: job.model } : {}), ...(job.effort ? { effort: job.effort } : {}), ...(light ? { light: true } : {}),
    });
  },
};

/** The longest text a fresh say takes (`sayToAgent`'s own cap): a preamble that would push the ask
 *  over it is left out, never the ask. */
const TEAM_SAY_MAX = 2000;
/** A member's conversation rotates to a fresh run (same card) after this many turns. */
export const TEAM_CHAIN_MAX_TURNS = 20;
/** At most this many follow-ups wait behind the conversation's turn: one more starts beside it. */
export const TEAM_CHAIN_MAX_WAITING = 2;

/**
 * Why a member's conversation cannot be continued by this ask, or null when it can (plan-r10 1b):
 * the root must be resumable or still running, with NO question of the owner's waiting (Super's
 * words must never become his answer), not light (root or ask), with an override that would not
 * stick to its session, under 20 turns and under 2 waiting follow-ups. Exported for tests.
 */
export function continueBlock(
  root: string, s: Pick<SuperState, 'team'>, chain: SuperTeamJob, member: string, light: boolean, override: SpawnModelOverride | null,
): string | null {
  if (light || chain.light) return 'light';
  let manifest: Parameters<typeof wouldStickToSession>[0] | null = null;
  try { manifest = memberCallState(root, member).manifest ?? null; } catch { manifest = null; }
  if (!manifest) return 'missing';
  if (wouldStickToSession(manifest, override)) return 'override_sticks';
  try {
    if (pendingQuestionOfRun(root, member, chain.runId) || pendingQuestion(root, member)) return 'question_pending';
  } catch { return 'question_pending'; }
  if (chainTurns(s, chain) >= TEAM_CHAIN_MAX_TURNS) return 'turns';
  if (waitingFollowUps(root, s, chain) >= TEAM_CHAIN_MAX_WAITING) return 'waiting';
  let resumable = false;
  try { resumable = runChatSession(root, member, chain.runId)?.resumable === true; } catch { resumable = false; }
  if (!resumable && !runIsActive(agentActivity(root, member), chain.runId)) return 'not_resumable';
  return null;
}

/** The say path's own job for a team job is still in flight (running, or a reply waiting). */
function sayJobRuns(live: LiveSayJob | null): boolean {
  return !!live && live.status === 'running';
}

/** A team job as the agent reads it: its live status and last line (the member's text, fenced). */
function teamJobRow(root: string, vault: string, j: SuperTeamJob): Record<string, unknown> {
  const live = teamJobStatus(root, j, liveSayJob(root, j));
  return {
    ...j,
    brief: j.brief ? wrapUntrusted(vault, j.brief) : '',
    status: live.status,
    lastLine: live.lastLine ? wrapUntrusted(vault, live.lastLine) : '',
  };
}

/** A reply job's delivery window in ms (`deliveredAt`/`endedAt` of a team job). */
function replyTimes(r: { deliveredAt?: string; finishedAt: string | null }): { deliveredAt?: number; endedAt?: number } {
  const from = r.deliveredAt ? Date.parse(r.deliveredAt) : NaN;
  const to = r.finishedAt ? Date.parse(r.finishedAt) : NaN;
  return { ...(Number.isFinite(from) ? { deliveredAt: from } : {}), ...(Number.isFinite(to) ? { endedAt: to } : {}) };
}

/** When a reply job settles, its ending goes into the team job: the say path forgets it an hour
 *  later (or with a restart), and the member's thread cannot tell it from the busy turn's. */
function recordReplyEnding(root: string, teamJobId: string, replyJobId: string): void {
  void whenReplySettles(replyJobId)?.then((r) => teamJobSettled(root, teamJobId, (s) => settleTeamJob(s, teamJobId, {
    outcome: r.status === 'ok' ? 'done' : 'failed', ...replyTimes(r),
  }))).catch(() => { /* the record is best-effort; a settled job without it reads failed */ });
}

/** A team job's say job settled: its ending becomes ONE event for the super (`noteTeamJobEnd`),
 *  delivered by the pump like a child's, and the write repaints its card. */
async function teamJobSettled(root: string, teamJobId: string, record?: (s: SuperState) => void, concluded?: TeamJobConclusion): Promise<void> {
  let added = false;
  await writeSuper(root, (s) => {
    record?.(s);
    const j = s.team.find((x) => x.id === teamJobId);
    if (j) added = noteTeamJobEnd(root, s, teamJobId, liveSayJob(root, j), Date.now(), concluded);
  });
  if (added) void pumpSuper(root);
}

/** How often a team job whose ending is still owed is re-read. */
export const TEAM_JOB_WATCH_MS = 15_000;
/** One watch per (vault, job) whose ending is still owed to the super. */
const jobWatches = new Map<string, ReturnType<typeof setInterval>>();
/** What one tick saw that only a second tick in a row may conclude (a file mid-rewrite, a lock
 *  between its release and the resume's last write): per (vault, job). */
const suspect = new Map<string, 'gone' | 'lost'>();

/**
 * A team job whose ending (done or stuck) is still owed to the super (`open`). The say path's
 * settle is the fast path; this watch catches everything it cannot: a question the run asked, a
 * SECOND question its resumed turn asks, the owner answering in AI Team, the CLI or Telegram (a
 * resume the super never starts), a last thread entry written late, a restart. Each tick asks the
 * subject (the member's question store and thread) and writes only when something moved. Armed
 * from the record (`armTeamJobWatches`: boot, attach, every write), with no time limit: it dies
 * when the job's done or stuck is told, the job leaves the record, or the super is off.
 */
function watchTeamJob(root: string, teamJobId: string): void {
  const key = `${root}\u0000${teamJobId}`;
  if (jobWatches.has(key) || unsaidRead.has(key)) return;
  const t = setInterval(() => {
    void checkTeamJob(root, teamJobId)
      // An ending told stops this watch; the record may still want the late-post one.
      .then((keep) => { if (!keep) { stop(); void readSuperState(root, superSanitizeOpts()).then((s) => armTeamJobWatches(root, s)); } }, (err) => {
        console.warn(`[super] team job ${teamJobId}: its ending could not be checked: ${(err as Error).message}`);
      });
  }, TEAM_JOB_WATCH_MS);
  t.unref?.();
  // Only this watch's own key: a newer watch for the job is never dropped by an older tick.
  const stop = () => { clearInterval(t); if (jobWatches.get(key) === t) { jobWatches.delete(key); suspect.delete(key); } };
  jobWatches.set(key, t);
}

/** One watch tick: settle the job when its ending moved; false once nothing is owed any more.
 *  Exported for tests. */
export async function checkTeamJob(root: string, teamJobId: string): Promise<boolean> {
  const s = await readSuperState(root, superSanitizeOpts());
  const j = s.team.find((x) => x.id === teamJobId);
  if (!j || !s.enabled || !s.session) return false;
  const key = `${root}\u0000${teamJobId}`;
  // A request job: its member's own Super tells its ending. The one ending only this watch sees is
  // its member gone from the AI Team (on a second tick in a row): stuck, told once, final.
  if (j.request) {
    if (!teamJobOwed(j)) return false;
    if (memberScope(root, j.member) !== null) { suspect.delete(key); return true; }
    if (suspect.get(key) !== 'gone') { suspect.set(key, 'gone'); return true; }
    suspect.delete(key);
    await teamJobSettled(root, teamJobId, undefined, 'gone');
    return false;
  }
  // An old record never owed an event (before `open`): nobody waits for its ending, so it is never
  // told; a member gone or a turn lost only stops it reading "running". Read once per process.
  if (teamJobUnsaid(j)) return settleUnsaid(root, j, key);
  // Its ending was told: only a late post can still come.
  if (!teamJobOwed(j)) {
    if (!teamJobTrailing(j)) return false;
    if (teamPostsDue(root, s, j)) await teamJobPosted(root, teamJobId);
    return true;
  }
  const live = liveSayJob(root, j);
  const end = teamJobEnding(root, j, live);
  // Two endings only the watch can see, each on a second tick in a row: the member is gone (the
  // say path's own resolver finds it neither in the project nor among this machine's global agents;
  // absent, never merely unreadable), or nothing runs the job and none of its endings was written
  // (its turn lost with the server: no lock held, no say job in memory).
  const seen = memberScope(root, j.member) === null ? 'gone'
    : end.kind === null && !runIsActive(agentActivity(root, j.member), j.runId) && !sayJobRuns(live) ? 'lost'
    : null;
  if (seen && suspect.get(key) === seen) {
    suspect.delete(key);
    await teamJobSettled(root, teamJobId, undefined, seen);
    // A lost turn is read once more inside the write, and an ending that landed (a question asked
    // again) keeps the job owed: the next tick asks the record, never this one's guess.
    return seen === 'lost';
  }
  if (seen) suspect.set(key, seen); else suspect.delete(key);
  const standing = s.queue.some((q) => q.team === teamJobId && q.kind === 'question' && q.state === 'pending');
  const moved = end.kind === null ? standing
    : end.kind === 'question' ? j.told !== 'question' || j.toldQuestion !== end.question?.id
    : true;
  if (!moved) {
    // It said something and goes on: that answer is the super's now, not at the run's end.
    if (teamPostsDue(root, s, j)) await teamJobPosted(root, teamJobId);
    return true;
  }
  await teamJobSettled(root, teamJobId);
  return end.kind === null || end.kind === 'question';
}

/** The last reply of each of a member's children that worked on main's request `j.request`
 *  (`workOrigin: main:<request>`), newest first, each headed by its brief; '' when none wrote one. */
async function requestChildrenReplies(root: string, j: SuperTeamJob): Promise<string> {
  let m: SuperState;
  try { m = await readSuperState(root, superIdOfMember(j.member), superSanitizeOpts()); } catch { return ''; }
  const kids = Object.values(m.children)
    .filter((ch) => ch.workOrigin === `main:${j.request}`)
    .sort((a, b) => b.startedAt - a.startedAt);
  const parts: string[] = [];
  let used = 0;
  for (const ch of kids) {
    const path = liveTranscriptPath(root, ch.sessionId);
    if (!path) continue;
    let reply = '';
    try { reply = (await readLastReply(path)).text; } catch { reply = ''; }
    if (!reply) continue;
    const part = `The member has not closed this job; its child (${ch.brief}) wrote last:\n\n${reply}`;
    if (used + part.length > MAX_READ_BYTES) continue;
    parts.push(part);
    used += part.length;
  }
  return parts.join('\n\n---\n\n');
}

/** Old records already read this process (`teamJobUnsaid`): never watched again until a restart. */
const unsaidRead = new Set<string>();

/** One tick of an old record's read: its thread ended it (nothing to do), or, on a second tick in
 *  a row, its member is gone or nothing runs it: concluded quietly (no event), so its card and
 *  `super state` read failed. False once it is settled either way. */
async function settleUnsaid(root: string, j: SuperTeamJob, key: string): Promise<boolean> {
  const live = liveSayJob(root, j);
  // Ended in its thread (done or failed): that ending stands, whatever became of its member.
  const status = teamJobStatus(root, j, live).status;
  if (status === 'done' || status === 'failed') { suspect.delete(key); unsaidRead.add(key); return false; }
  const seen = memberScope(root, j.member) === null ? 'gone'
    : teamJobEnding(root, j, live).kind === null && !runIsActive(agentActivity(root, j.member), j.runId) && !sayJobRuns(live) ? 'lost'
    : null;
  // Still running (its run holds the member), or asking: it keeps its watch.
  if (!seen) return true;
  if (suspect.get(key) !== seen) { suspect.set(key, seen); return true; }
  suspect.delete(key);
  unsaidRead.add(key);
  await writeSuper(root, (s) => {
    const x = s.team.find((y) => y.id === j.id);
    if (x && teamJobUnsaid(x)) x.concluded = seen;
  });
  return false;
}

/** A post no ending carries becomes its own event. */
async function teamJobPosted(root: string, teamJobId: string): Promise<void> {
  let added = false;
  await writeSuper(root, (s) => { added = noteTeamJobPosts(root, s, teamJobId); });
  if (added) void pumpSuper(root);
}

/** The owner's reply on a job's own run: a job of its own, so it ends like one (`recordReplyEnding`). */
const noteFollowUp: TeamFollowUpNote = (root, reply) => {
  void (async () => {
    let made: SuperTeamJob | null = null;
    await writeSuper(root, (s) => { made = recordTeamFollowUp(root, s, reply); });
    if (made) recordReplyEnding(root, (made as SuperTeamJob).id, reply.jobId);
  })().catch((err) => console.warn(`[super] the owner's reply to ${reply.member} was not recorded: ${(err as Error).message}`));
};

/** Close the open approval questions about one member (it is gone or turned off). */
async function closeApprovalsFor(root: string, member: string): Promise<void> {
  try { await writeSuper(root, (s) => { closeSettledApprovals(s, (m) => m !== member); }); } catch { /* best-effort */ }
}

/**
 * Re-check every open approval question against the member itself: approved since (the owner did
 * it in AI Team and never said so), turned off, or deleted. Closed ones leave the strip, so they no
 * longer hold later escalations behind them. Writes only when something closed.
 */
async function settleApprovals(root: string, state: SuperState): Promise<SuperState> {
  const open = state.queue.filter((q) => q.kind === 'approval' && q.state !== 'done' && q.member);
  if (!open.length) return state;
  const waiting = new Map<string, boolean>();
  for (const q of open) {
    const member = q.member as string;
    if (waiting.has(member)) continue;
    let still = true;
    try {
      const m = getAutomation(root, member);
      still = !!m && m.enabled && !checkApproval(dirname(root), m, undefined, 'run').approved;
    } catch { still = true; }
    waiting.set(member, still);
  }
  if ([...waiting.values()].every(Boolean)) return state;
  try {
    return await writeSuper(root, (s) => { closeSettledApprovals(s, (m) => waiting.get(m) ?? true); });
  } catch { return state; }
}

// The window's view reads each team card's status through the same live jobs (team.ts imports no
// server code).
setTeamLiveSource(liveSayJob);
wireMemberRuns();
setTeamJobWatcher(watchTeamJob);
setTeamFollowUpNote(noteFollowUp);

/** The say path's own job for a team job, while it is in memory. */
function liveSayJob(root: string, j: SuperTeamJob): LiveSayJob | null {
  if (!j.jobId) return null;
  if (j.jobKind === 'reply') {
    const r = currentReplyJob(j.jobId);
    return r ? { kind: 'reply', status: r.status, phase: r.phase, ...replyTimes(r) } : null;
  }
  const run = automationJobById(root, j.jobId);
  return run ? { kind: 'run', status: run.status } : null;
}

/** A child's registry status right now; `gone` when nothing runs it. */
function childStatus(sid: string, now = Date.now()): string {
  const e = getChat(sid);
  return e ? activityOf(e, now) : 'gone';
}

/** The member's children doing main's request `j.request` (its record's `main:<req>` work). */
async function requestChildren(root: string, j: SuperTeamJob): Promise<RequestChildFact[]> {
  if (!j.request) return [];
  let s: SuperState;
  try { s = await readSuperState(root, superIdOfMember(j.member), superSanitizeOpts()); } catch { return []; }
  const out: RequestChildFact[] = [];
  for (const [sid, ch] of Object.entries(s.children)) {
    if (ch.endedAt !== undefined || ch.workOrigin !== `main:${j.request}`) continue;
    const texts = getChat(sid)?.lastAssistantText ?? [];
    out.push({ sid, ...(ch.row ? { row: ch.row } : {}), since: ch.workingSince ?? ch.startedAt, last: texts[texts.length - 1] ?? '' });
  }
  return out;
}

/** What `super state` says a child is: the registry's activity while a process runs it, else
 *  `ended` (super end), `parked` (its tab is dormant) or `gone`. Never null. An idle child whose
 *  background work still holds it (`backgroundBusy`) is `background`, never idle (D3a: a reviewer
 *  running in the background read as idle, and the Super nudged a child that was never stuck). */
export function liveChildStatus(ch: Pick<SuperChild, 'endedAt'>, activity: string | null, parked: boolean, background = false): string {
  if (activity === 'idle' && background) return 'background';
  if (activity && activity !== 'gone') return activity;
  if (ch.endedAt !== undefined) return 'ended';
  return parked ? 'parked' : 'gone';
}

const isLimitBanner = (t: string): boolean =>
  readLimitSignal({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: t }] } }) !== null;

/**
 * The newest line worth showing, never a usage-limit banner (field 2026-10-21: after an account
 * switch the old "session limit" line read as a stuck child). The banner is reported as `limit`
 * only while it is the newest text and nothing runs: a chat that moved on is not limited.
 */
export function childLastLine(texts: readonly string[], status: string): { line: string; limit: string | null } {
  const newest = texts[texts.length - 1] ?? '';
  const line = [...texts].reverse().find((t) => t && !isLimitBanner(t)) ?? '';
  const limit = newest && isLimitBanner(newest) && status !== 'working' && status !== 'starting' ? newest : null;
  return { line, limit };
}

/**
 * The `[dreamcontext]` hand-off-first line for new work sent to this child, or null
 * (send-rotation.ts `newWorkLead`): Eco on for its pane, a Claude child, its current
 * conversation at or past the child ladder's first rung, no record already rotating. Never throws.
 */
export function sendLeadFor(contextRoot: string, child: string, ch: { tool?: string; task?: string } | undefined, keep: boolean): string | null {
  try {
    if (keep) return null;
    const tool = ch?.tool ?? defaultToolId();
    if (resolveToolId(tool) !== defaultToolId()) return null;
    const ladder = resolveHandoffFor(contextRoot, dirname(contextRoot), child, { child: true });
    if (!ladder.enabled) return null;
    const path = liveTranscriptPath(contextRoot, child);
    const ctx = path ? lastMainChainContext(path) : null;
    const task = typeof ch?.task === 'string' && /^[a-z0-9][a-z0-9-]{0,200}$/.test(ch.task) ? ch.task : null;
    return newWorkLead({ enabled: ladder.enabled, ctx, ladder, keep, task, tool, record: readHandoffRecord(contextRoot, child) });
  } catch {
    return null;
  }
}

/** A child's open request as `super state` shows it: the newest one its process waits on, with
 *  a question's words and option labels (fenced: a child's strings, D10). */
function askingRow(e: ReturnType<typeof getChat>, vault: string): Record<string, unknown> | null {
  const pq = e?.status === 'asking' ? e.pendingQuestion : null;
  if (!pq) return null;
  // The ones raised before it wait too (a batch of parallel calls): their ids, so none is hidden.
  const earlier = (e?.earlierPending ?? []).map((p) => ({ requestId: p.requestId, kind: p.isPermission ? 'permission' : 'question' }));
  const more = earlier.length ? { alsoWaiting: earlier } : {};
  if (pq.isPermission) return { requestId: pq.requestId, kind: 'permission', ...more };
  const words = [pq.text, ...pq.options.map((o, i) => `${i + 1}. ${o}`)].filter(Boolean).join('\n');
  return { requestId: pq.requestId, kind: 'question', ...(words ? { question: wrapUntrusted(vault, words) } : {}), ...more };
}

function isLiveChat(sid: string): boolean {
  return childStatus(sid) !== 'gone';
}

/** The owner's own chat: adopted (at hand-over, by `super adopt`, or reopened by him), or an
 *  ended child running again that no `super resume` started (he reopened it before the record
 *  caught up). Ending, changing, reopening or adopting it takes his word (`--force`). */
function ownersChat(sid: string, ch: SuperChild): boolean {
  return ch.adopted || (ch.endedAt !== undefined && isLiveChat(sid));
}

/** D6/C2: refuse (400 `unknown_model`, naming the offered ids) a model no signed-in account of
 *  the child's tool offers. With no good answer yet only the shape check ran. */
function modelRefusedFor(tool: string | undefined, model: string, res: ServerResponse): boolean {
  const on = asCatalogTool(tool) ?? 'claude';
  const why = modelRefusal(on, model);
  if (!why) return false;
  // An OpenRouter id on Codex is refused only when it is not connected here: say so by its code.
  refuse(res, 400, isOpenRouterEngine(on) && isOpenRouterId(model) ? 'model_not_connected' : 'unknown_model', why);
  return true;
}

function jobModelRefused(job: Job, res: ServerResponse): boolean {
  return job.model ? modelRefusedFor(job.tool, job.model, res) : false;
}

/** The mode, model and effort a window's `resume` answer says it used, else the request. */
function usedSettings(result: unknown, asked: { mode: string; model?: string; effort?: string }):
  { mode: string; model?: string; effort?: string; reported: boolean } {
  const r = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  if (typeof r.mode !== 'string' || !(MODES as readonly string[]).includes(r.mode)) return { ...asked, reported: false };
  const model = typeof r.model === 'string' && r.model && sanitizeModel(r.model) ? r.model : undefined;
  const effort = typeof r.effort === 'string' && (EFFORTS as readonly string[]).includes(r.effort) ? r.effort : undefined;
  return { mode: r.mode, model, effort, reported: true };
}

const END_REFUSALS: Partial<Record<ParkOutcome, string>> = {
  busy: 'it is still working: wait for its turn to end (an idle event comes), or pass --force only if the owner asked',
  asking: 'it waits on a question or a permission: settle that first, or pass --force only if the owner asked',
  focused: 'the owner is looking at or typing in that chat right now; leave it to him',
  exempt: 'that chat is never ended this way (the Assistant, the Super Agent or a phone holds it)',
  queued: 'messages still wait in its composer queue and would be lost; let them run, or pass --force only if the owner asked',
  refused: 'the window refused to close it',
  no_answer: 'the window did not answer in time; check `dreamcontext super state` and try once more',
};

/** An idle child's window to leave on stdin EOF before it is cut. A forced end gives none. */
const END_EXIT_GRACE_MS = 2000;

/** `end`'s answer for several children: a refusal is never silent, `refused` lists them and `notEnded` + `warning` say so. */
function endAnswer(results: EndResult[]): Record<string, unknown> {
  const refused = results.filter((x) => !x.ended);
  // The background shells an end closed, each by its command and the pid it signalled.
  const closed = results.filter((x) => x.ended && x.closedShells?.length).map((x) => ({ child: x.child, shells: x.closedShells }));
  return {
    ended: results.filter((x) => x.ended).map((x) => x.child), refused,
    ...(closed.length ? { closedShells: closed } : {}),
    ...(refused.length ? { notEnded: true, warning: `${refused.length} child${refused.length === 1 ? ' was' : 'ren were'} NOT ended (${refused.map((x) => `${x.child}: ${x.reason ?? 'refused'}`).join('; ')}): they still run` } : {}),
  };
}

interface EndResult { child: string; ended: boolean; reason?: string; message?: string; background?: number; noProcess?: boolean; closedShells?: ClosedShell[] }

/**
 * End one recorded child: park it with `end` (the window closes the tab, so no relaunch brings it
 * back; the transcript stays), stop its process, and only once that process is gone record it
 * ended: its card goes, its open queue items close, a done `ended` item records who, when and its
 * last brief. Closing the tab alone only drains: a running turn goes on for up to
 * CLOSE_LINGER_MS (field 2026-10-31: "ended" twice while the child kept editing its worktree).
 * A child whose window never answers (a socket the page abandoned, field 2026-12-04) is ended
 * without it when it is idle, or forced: the chat process drains itself (agent-chat.ts
 * `endUnanswered`) and its tab, if any, stays showing the exit. A child with no process is only recorded (a dormant tab of it is closed by the window when the
 * record arrives).
 */
async function endChild(c: SuperCaller, sid: string, force: boolean): Promise<EndResult> {
  // Held as ending from before the park until the record says ended (holdChatEnding): the closed
  // tab is never reopened by the window in between.
  const release = holdChatEnding(sid);
  try { return await endChildHeld(c, sid, force); } finally { release(); }
}

async function endChildHeld(c: SuperCaller, sid: string, force: boolean): Promise<EndResult> {
  const ch = c.state.children[sid];
  if (!ch || sid === c.state.session) return { child: sid, ended: false, reason: 'unknown_child', message: 'not one of your children' };
  if (ch.endedAt !== undefined && !isLiveChat(sid)) return { child: sid, ended: true, reason: 'already' };
  if (ownersChat(sid, ch) && !force) {
    return { child: sid, ended: false, reason: 'adopted', message: 'that is the owner\'s own chat; end it only when he asks, with --force' };
  }
  let noProcess = false;
  let found: FoundShells = { closed: [], targets: [] };
  if (isLiveChat(sid)) {
    // Its background shells (owner 2026-12-03): found in ITS process tree now, before the park
    // (an exited `claude` orphans them out of that tree), closed once the end goes through. Every
    // one it did not stop itself, silent or a server too: nothing it started outlives it.
    if (!force) {
      const shells = (getChat(sid)?.backgroundShells ?? []).filter((x) => !x.stopped);
      found = findChildShells(findParkable(sid)?.pid, shells);
    }
    const outcome = await parkChat(sid, 'super-end', { end: true, force }, END_PARK_CONTEXT).catch((): ParkOutcome => 'refused');
    if (outcome === 'background') {
      // Only a background AGENT refuses an end now (the process's roster, else the window's: it
      // also sees agents the CLI does not track); its shells are closed by the end itself.
      const n = findParkable(sid)?.backgroundAgents?.() ?? 0;
      return {
        child: sid, ended: false, reason: 'background', ...(n ? { background: n } : {}),
        message: `${n ? `${n} background agent${n === 1 ? '' : 's'} still run` : 'an agent it started (a headless teammate) still runs'} in it and would die; wait for it, or pass --force only if the owner asked`,
      };
    }
    const closing = outcome === 'parked' || outcome === 'drained' || outcome === 'already';
    if (!closing && !(force && outcome === 'no_answer')) {
      return { child: sid, ended: false, reason: outcome, message: END_REFUSALS[outcome] ?? 'the child was not ended' };
    }
    // A shell whose process was no longer the same one is not signalled: it is listed without a pid
    // (it ends with the child), never as closed by a signal it did not get.
    const signalled = await signalShells(found.targets, { expect: found.args });
    found = { ...found, closed: found.closed.map((x) => (x.pid !== null && !signalled.has(x.pid) ? { ...x, pid: null } : x)) };
    if (!await stopLiveChat(sid, { graceMs: force ? 0 : END_EXIT_GRACE_MS })) {
      // Its shells were already closed: say which, even though the child itself was not ended.
      return { child: sid, ended: false, reason: 'still_running', message: 'its process survived the kill and it was not recorded as ended; check `dreamcontext super state` and try once more', ...(found.closed.length ? { closedShells: found.closed } : {}) };
    }
  } else {
    noProcess = true;
  }
  await recordEnded(superKey(c.who.contextRoot, c.superId), sid);
  return { child: sid, ended: true, ...(noProcess ? { noProcess } : {}), ...(found.closed.length ? { closedShells: found.closed } : {}) };
}

/**
 * `super update --mode` on a running child no window holds: its process stops between turns and
 * the same conversation comes back on the new mode through `super resume`'s own core. It is a
 * PARK, never an end: the record is not closed, so its open cards, held results and a promised
 * reply stay its own. Null when it came back; a refusal leaves it running, or parked and resumable.
 */
async function restartForMode(c: SuperCaller, child: string, body: Record<string, unknown>, mode: string): Promise<{ status: number; error: string; message: string } | null> {
  const later = (error: string, why: string) => ({ status: 409, error, message: `its mode changes only between turns: ${why}` });
  if (!liveTranscriptPath(c.who.contextRoot, child)) return later('no_transcript', 'it has not started its first turn yet');
  // An end closes the child's own shells; a mode change must not, so any background work waits.
  const p = findParkable(child);
  if (!p) return later('busy', 'it is still starting or stopping; try again in a moment');
  if (p.backgroundTasks() > 0) return later('background', 'background work still runs in it and would die');
  const release = holdChatEnding(child);
  let stopped = false;
  try {
    noteChildParking(child);
    const outcome = await parkChat(child, 'super-mode', { end: true }, END_PARK_CONTEXT).catch((): ParkOutcome => 'refused');
    if (outcome !== 'parked' && outcome !== 'drained' && outcome !== 'already') return later(outcome, END_REFUSALS[outcome] ?? 'it was not stopped');
    if (!await stopLiveChat(child, { graceMs: END_EXIT_GRACE_MS })) return later('still_running', 'its process did not stop; check `dreamcontext super state`');
    stopped = true;
  } finally {
    release();
    if (!stopped) forgetChildParking(child);
  }
  const back = await resumeCore(c, body);
  if (back.json.ok === true) return null;
  return {
    status: back.status >= 400 ? back.status : 409, error: String(back.json.error ?? 'not_resumed'),
    message: `it was stopped to change its mode and did not come back: ${String(back.json.message ?? '')}; run \`dreamcontext super resume ${child} --mode ${mode}\``,
  };
}

/**
 * End the child a successor took over from (`super delegate --succeeds`). Idle: ended now, like
 * `super end`. Still busy or asking: told to stop at once (steered into its turn, or at the first
 * opening after its card), and `super state` warns until it is ended.
 */
async function retirePredecessor(c: SuperCaller, sid: string): Promise<{ child: string; ended: boolean; reason?: string; told?: string | boolean }> {
  const r = await endChild(c, sid, false);
  if (r.ended) return { child: sid, ended: true };
  // The owner's own chat, or one he is looking at, is never told to stop by the agent.
  if (!isLiveChat(sid) || r.reason === 'adopted' || r.reason === 'focused') return { child: sid, ended: false, reason: r.reason };
  noteSuperSend(sid, SUCCESSOR_STOP_TEXT);
  const sent = await sendWindowCommand(c.token, 'send', { tab: sid, text: SUCCESSOR_STOP_TEXT, deadline: windowDeadline() }, { noted: true }).catch(() => null);
  if (sent && !sent.ok && serverDelivers(sent, () => !!crewHandle(sid)?.sendServerTurn(SUCCESSOR_STOP_TEXT))) return { child: sid, ended: false, reason: r.reason, told: 'sent' };
  const how = sent?.ok ? (sent.result as { delivered?: unknown } | undefined)?.delivered : undefined;
  return { child: sid, ended: false, reason: r.reason, told: typeof how === 'string' ? how : !!sent?.ok };
}

/**
 * A succeeded child that was busy at the handoff is ended at its next idle (end review: it was
 * only warned about). Armed once at boot, beside the outbox.
 */
let successionArmed: (() => void) | null = null;
export function armSuperSuccession(): void {
  if (successionArmed) return;
  successionArmed = onChatChange(({ entry, from }) => {
    if (entry.status !== 'idle' || from === 'idle') return;
    const root = keyOfRef(superOfChild(entry.sessionId));
    if (root) void endSucceededChild(root, entry.sessionId).catch(() => undefined);
  });
}

export async function endSucceededChild(contextRoot: string, sid: string): Promise<boolean> {
  const s = await readSuperState(contextRoot, superSanitizeOpts());
  const ch = s.children[sid];
  if (!ch?.succeededBy || ch.endedAt !== undefined || ch.adopted) return false;
  const release = holdChatEnding(sid);
  try {
    const outcome = await parkChat(sid, 'super-end', { end: true }, END_PARK_CONTEXT).catch((): ParkOutcome => 'refused');
    if (outcome !== 'parked' && outcome !== 'drained' && outcome !== 'already') return false;
    await recordEnded(contextRoot, sid);
    return true;
  } finally { release(); }
}

/** Tests only. */
export function _resetSuperSuccession(): void {
  successionArmed?.();
  successionArmed = null;
}

/** What the registry knows of a child's process, for the retire clock (tidy.ts). */
function retireLive(contextRoot: string, sid: string): RetireLive {
  return { status: childStatus(sid), ownerAt: Math.max(findParkable(sid)?.focusedAt() ?? 0, seenClickAt(contextRoot, sid)) };
}

/**
 * The tidy clock's retire half (tidy.ts `planRetire`): end each finished, told, untouched child
 * the way `super end` does. Every child is checked again on a fresh read before its process is
 * closed, the park primitive keeps its own refusals (a turn, a question, background work, the
 * owner's focus or draft in the window), and the record is written only if it is still due
 * under the lock. Returns the children ended.
 */
export async function retireChildren(contextRoot: string, sids: readonly string[]): Promise<string[]> {
  const due = (s: SuperState, sid: string) =>
    retireKeep(s, sid, (id) => touchedAt(contextRoot, id), retireLive(contextRoot, sid), Date.now(), retireClockFrom(contextRoot)) === null;
  const ended: string[] = [];
  for (const sid of sids) {
    if (!due(await readSuperState(contextRoot, superSanitizeOpts()), sid)) continue;
    if (isLiveChat(sid)) {
      const release = holdChatEnding(sid);
      try {
        const outcome = await parkChat(sid, 'super-retire', { end: true }, END_PARK_CONTEXT).catch((): ParkOutcome => 'refused');
        if (outcome !== 'parked' && outcome !== 'drained' && outcome !== 'already') continue;
        // Its tab is closed now: recorded like `super end`, never left half ended.
        if (await recordEnded(contextRoot, sid)) ended.push(sid);
      } finally { release(); }
      continue;
    }
    if (await recordEnded(contextRoot, sid, (s) => due(s, sid))) ended.push(sid);
  }
  return ended;
}

/** The finding-first refusal for a Super's question to the owner, naming which way it failed
 *  (thinking only, text of an earlier turn, or none), else null. */
function findingGate(session: string): string | null {
  return findingFirstRefusal(wroteInTurn(session), thoughtInTurn(session), earlierTextHead(session));
}

/**
 * The super agent's OWN question to the owner (plan r4 D7): never about a permission, one open
 * at a time, its options drawn and sent exactly as validated here. `super ask` and `super returns
 * ask` (K8) both go through it: `o.onQueued` runs once the ask is really queued (never on a
 * refusal), `o.extra` rides on the answer.
 */
async function askOwner(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse, o: { onQueued?: (id: string) => Promise<void>; extra?: (id: string) => Record<string, unknown>; serverReport?: true } = {}): Promise<void> {
  if (!requireHandedOver(c, res)) return;
  const session = c.state.session as string;
  // A member's Super names whose work the question is about (`--for <item|owner>`, plan-r10 1);
  // its routing by audience is Wave 2 step A2.
  const askFor = workForArg(c, b);
  if ('error' in askFor) { refuse(res, askFor.status, askFor.error, askFor.message); return; }
  // K2: the last-step debt this card asks him about; it must be open, and is linked as the card opens.
  const step = str(b.step);
  if (step !== undefined && !(c.state.owed ?? []).some((d) => d.id === step && d.kind === 'step' && d.closed === undefined)) {
    refuse(res, 404, 'unknown_step', '--step names no open last-step debt (a kind=step line\'s owed=<id>)');
    return;
  }
  // Its audience (plan-r10 1): a member's question goes where the turn's work came from (`--for`
  // overrides): the owner, or main Super for a request it gave. One open ask per audience.
  const audience = c.superId === 'main' ? 'owner' : (askFor.origin ?? superTurnOrigin(session));
  const toMain = isMainWork(audience);
  // A member's question asked in HIS own conversation with it (the turn is his message's, not
  // work the Super Agent gave): his alone, never routed through the Super Agent (owner 2026-11-15).
  const ownerTalk = c.superId !== 'main' && !toMain && memberTurnOrigin(session) === 'owner';
  // An ask he put in Later holds no new one (C13): two may be open, one of them put off.
  const laterNow = laterKeys(c.state);
  const askOpen = (q: SuperState['queue'][number]) => q.kind === 'ask' && q.state !== 'done' && isMainWork(q.workOrigin) === toMain;
  const openAsk = c.state.queue.find((q) => askOpen(q) && !laterNow.has(laterKeyOf(q)));
  const putOff = c.state.queue.filter((q) => askOpen(q) && laterNow.has(laterKeyOf(q)));
  // AskUserQuestion's own shape (`super ask --json`, the flags), or the old text + options.
  let spec: SuperAskSpec;
  if (b.ask !== undefined) {
    const r = cleanAskSpec(b.ask);
    if (!r.ok) { refuse(res, 400, 'invalid_ask', r.error); return; }
    spec = r.spec;
  } else {
    const raw = typeof b.text === 'string' ? askLine(b.text) : '';
    if (!raw) { refuse(res, 400, 'invalid_args', 'write the question for the owner'); return; }
    if (raw.length > MAX_OWNER_TEXT) { refuse(res, 400, 'invalid_args', `the question is at most ${MAX_OWNER_TEXT} characters`); return; }
    const legacy = cleanAskOptions(b.options);
    if (!legacy) {
      refuse(res, 400, 'invalid_options', `at most ${MAX_ASK_OPTIONS} options, each one line of 1-${MAX_ASK_OPTION} characters, no duplicates (a longer label is refused, never cut)`);
      return;
    }
    spec = askSpecFromLegacy(raw, legacy);
  }
  // K4: `--approve "<command>"`: the card shows the exact command and its FIRST option approves it;
  // his answer is recorded on the card by the server (step-card.ts), never by the Super.
  let approveStep: AskStep | undefined;
  if (b.approve !== undefined && b.approve !== null) {
    if (!stepCardOn()) { refuse(res, 403, 'beta_only', STEP_CARD_BETA_ONLY); return; }
    // A member's question to the Super Agent approves nothing: a step card goes to the owner.
    if (toMain) { refuse(res, 400, 'invalid_step', 'a step card is the owner\'s: ask it with `--for owner`'); return; }
    const r = stepCard(spec, b.approve, superLanguageOf(c.who.contextRoot, c.superId, c.state));
    if (!r.ok) { refuse(res, 400, r.error, r.message); return; }
    spec = r.spec;
    approveStep = r.step;
  }
  // A card stands alone on the phone and in Telegram (owner 2026-12-15): one that points "above"
  // or "in the tab" carries what it points at in its body, or it is refused naming the fix.
  const away = askPointsAway(spec);
  if (away) { refuse(res, 400, 'ask_points_away', away); return; }
  // D7: a `$` the shell ate (`$6,99` arrived as `,99`): refused, naming the field (after --json too).
  const ate = shellAteField(spec);
  if (ate) { refuse(res, 400, 'shell_ate_text', shellAteMessage(ate), { field: ate }); return; }
  // D6 (C4): the same card again is the open card, never a second one, and no second --show prep.
  const key = cardKey(spec);
  const sameOpen = !!openAsk && openAskKey(openAsk) === key;
  // The same card as one he put off is not a second card: it is that one, put off.
  const samePutOff = putOff.find((q) => openAskKey(q) === key);
  if (samePutOff) {
    const until = c.state.later?.find((e) => e.key === laterKeyOf(samePutOff))?.until ?? Date.now();
    ok(res, { item: samePutOff.id, id: samePutOff.id, repeated: true, note: `${REPEATED_NOTE} He put this question off until ${new Date(until).toTimeString().slice(0, 5)}: it comes back to him then. Do not ask it again, in other words either.` });
    return;
  }
  if (openAsk && (sameOpen && toMain)) { ok(res, { item: openAsk.id, id: openAsk.id, repeated: true, note: REPEATED_NOTE }); return; }
  if (openAsk && !sameOpen) {
    // Owner 2026-11-11: only a tap or a message about the card closes it; name it, and how to
    // close it once he has moved on, so a card he left open never blocks the next question.
    refuse(res, 409, 'ask_open', toMain ? 'you already have a question open with the Super Agent; wait for its answer' : `you already have a question open with the owner (${openAsk.id}): wait for his answer, or if he answered it in other words or said to drop it, close it with \`dreamcontext super queue done ${openAsk.id}\``);
    return;
  }
  // A card read cold carries what it points at (owner 2026-11-08: "örnek yok ama örnekteki
  // gibi diyor"); only an explicit --show of the cards it means stands in for that.
  const offCard = offCardReferences(spec, { shows: Array.isArray(b.show) && b.show.length > 0 && b.noShow !== true });
  if (offCard.length) { refuse(res, 400, 'off_card', offCardRefusal(offCard)); return; }
  // The finding first (owner 2026-12-02): a card to HIM never comes before what it rests on. A
  // question to the Super Agent is not his; a server-written card carries its own report.
  if (!toMain && !o.serverReport && !sameOpen) {
    const noFinding = findingGate(session);
    if (noFinding) { refuse(res, 400, 'finding_missing', noFinding); return; }
  }
  const { ownerText: raw, options } = askSummary(spec);
  if (toMain) { await askMainSuper(c, res, spec, raw, audience as `main:${string}`); return; }
  // Its pictures (task a-picture-question…): `--show`, else the option previews; nothing else.
  // The same card already open (D6): no prep; the write below confirms it is still open, and
  // if it was answered meanwhile the new card gets its prep and one more try (never pictureless).
  let prep: AskShowPrep | null = null;
  if (!sameOpen) {
    prep = await prepareAskShow(c, b, res, imagesInPreviews(spec.questions), dirname(c.who.contextRoot));
    if (!prep) return;
  }
  const batch = superOpenBatch(session);
  const id = newQueueId();
  const now = Date.now();
  let pushed = false;
  let repeated: string | null = null;
  let needPrep = false;
  let shown: ReturnType<typeof applyAskShow> = null;
  const write = () => writeSuper(c.who.contextRoot, callerSuper(c), (s) => {
    // Refused by a question already open: no card is opened, nothing mirrors (D6).
    // One open ask per audience (plan-r10 1): a member's question to main Super never holds his.
    const laterW = laterKeys(s);
    const open = s.queue.find((q) => q.kind === 'ask' && q.state !== 'done' && !isMainWork(q.workOrigin) && !laterW.has(laterKeyOf(q)));
    if (open) { if (openAskKey(open) === key) repeated = open.id; return; }
    if (!prep) { needPrep = true; return; }
    s.queue.push({
      id, sessionId: session, kind: 'ask', state: 'escalated', ownerText: raw, createdAt: now, ...(othersTurn(c) ? { others: true as const } : {}),
      ...(options.length ? { options } : {}), ...(batch ? { batch } : {}), ask: spec,
      ...(approveStep ? { step: approveStep } : {}),
      ...(askFor.origin ? { workOrigin: askFor.origin } : {}),
      ...(ownerTalk ? { ownerTalk: true as const } : {}),
    });
    pushed = true;
    if (step) linkStepCard(s, step, id);
    noteOwnerBatch(s, batch ?? undefined);
    shown = applyAskShow(s, id, prep, c.who.contextRoot, now);
    // The report cards it shows: his card points at them, "To read: <card> →" (owner 2026-10-30).
    const read = readCardsOf(s, shown);
    if (read.length) {
      const item = s.queue.find((q) => q.id === id);
      if (item) item.read = read;
    }
  });
  let state = await write();
  if (needPrep && !repeated) {
    prep = await prepareAskShow(c, b, res, imagesInPreviews(spec.questions), dirname(c.who.contextRoot));
    if (!prep) return;
    needPrep = false;
    state = await write();
  }
  if (repeated) { ok(res, { item: repeated, id: repeated, repeated: true, note: REPEATED_NOTE }); return; }
  if (!pushed || !prep) { refuse(res, 409, 'ask_open', 'you already have a question open with the owner: wait for his answer, or if he said to drop it, close it with `dreamcontext super queue done <ask id>` (`super state`) and ask again'); return; }
  // The record's queue was full: the store dropped it (its cards are put back on the next write).
  if (!state.queue.some((q) => q.id === id)) { refuse(res, 409, 'queue_full', 'the owner\'s queue is full; close answered items (`super queue done`) and ask again'); return; }
  const show = finishAskShow(c, state, id, prep, shown);
  // Its turn's end is no second ping once the question reached him (owner-question.ts); a
  // Telegram copy counts only once it landed, so its send is waited for (bounded).
  await settleOwnerReach(id);
  const reach = ownerQuestionReach(state, id);
  if (reach.reached) noteSuperEscalation(session);
  const head = ownerHead(state);
  // A start/approve question with no report card, or a preview that is a text to read: sent
  // anyway, the Super is told (owner 2026-10-29, 2026-10-30).
  const warning = askWarning(spec, state.queue.find((q) => q.id === id)?.read?.length ?? 0);
  // A member's Super: what really carries it is main's bar (its mirror), Super first (K8, K9).
  const via = callerSuper(c) !== 'main' && !toMain
    ? await memberAskReach(superKey(c.who.contextRoot, callerSuper(c)), state, id).catch(() => null) : null;
  const told = via ? { ...reach, note: via.note, mirrored: via.mirrored, ...(via.superFirst ? { superFirst: true } : {}), ...(via.mirrored ? { reached: true } : {}) } : reach;
  if (o.onQueued) await o.onQueued(id);
  ok(res, { item: id, asked: true, waiting: head?.id !== id, ...told, show, ...(warning ? { warning } : {}), ...(o.extra ? o.extra(id) : {}) });
}

/**
 * `super returns ask --topic <t>` (K8, D16): the server computes the cut's returns, writes the
 * Turkish report page, opens it as a card and asks the owner ONE fixed card through the same
 * path as `super ask`. The same list (`key`) answered before is never asked again, from any
 * session; `returnsAsked[t]` is written only once the ask is really queued.
 */
async function returnsAsk(c: SuperCaller, b: Record<string, unknown>, res: ServerResponse): Promise<void> {
  if (!requireHandedOver(c, res)) return;
  const topic = str(b.topic);
  if (!topic || !SUPER_SLUG_RE.test(topic)) { refuse(res, 400, 'invalid_args', '--topic is the cut\'s topic (a-z, 0-9, -): super/<topic>'); return; }
  const root = c.who.contextRoot;
  const branch = `super/${topic}`;
  const repos = resolveLinkedRepos(dirname(root)).filter((r) => r.present && r.path).map((r) => ({ name: r.name, path: r.path as string }));
  let repo: { name: string; path: string } | undefined;
  const named = str(b.repo);
  if (named) {
    repo = repos.find((r) => r.name === named);
    if (!repo) { refuse(res, 404, 'unknown_repo', `no linked repo named ${named} on this machine`); return; }
  } else {
    const holders: Array<{ name: string; path: string }> = [];
    for (const r of repos) if ((await git(r.path, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0) holders.push(r);
    if (holders.length !== 1) {
      refuse(res, 409, holders.length ? 'ambiguous_repo' : 'unknown_topic', holders.length
        ? `${branch} is in several linked repos (${holders.map((h) => h.name).join(', ')}): name one with --repo`
        : `no linked repo has ${branch}`);
      return;
    }
    repo = holders[0];
  }
  const report = await bounded(() => pendingReturns(repo!.path, branch), MERGE_RETURNS_MS);
  if (!('key' in report)) { refuse(res, 502, 'returns_failed', `the returns of ${branch} could not be read: ${report.error}`); return; }
  if (!report.awaiting.length) { ok(res, { nothing: true, topic, key: report.key, ...(report.error ? { devError: report.error } : {}) }); return; }
  const prev = c.state.returnsAsked?.[topic];
  if (prev && prev.key === report.key && prev.answer !== undefined) {
    refuse(res, 409, 'returns_asked', `this list of ${branch} was already asked (${prev.askId}) and answered: "${prev.answer}". Act on that answer; a changed list is asked again`, { askId: prev.askId, answer: prev.answer, key: report.key });
    return;
  }
  // A question already open with the owner: refused before the page or its card exist (askOwner
  // refuses it too; this keeps a refused ask from leaving a stray report card on the stage).
  const laterR = laterKeys(c.state);
  const open = c.state.queue.find((q) => q.kind === 'ask' && q.state !== 'done' && !isMainWork(q.workOrigin) && !laterR.has(laterKeyOf(q)));
  if (open) { refuse(res, 409, 'ask_open', `you already have a question open with the owner (${open.id}): wait for his answer, or close it with \`dreamcontext super queue done ${open.id}\` and ask again`); return; }
  // The report page, then its card: the same open path as `super open web <file>`.
  const say = RETURNS_LINES[ownerLangOf({ root, id: callerSuper(c) })];
  const rel = `${basename(root)}/tmp/super/returns-${topic}.html`;
  await fsp.mkdir(join(root, 'tmp', 'super'), { recursive: true });
  await fsp.writeFile(join(root, 'tmp', 'super', `returns-${topic}.html`), renderReturnsPage(topic, report), 'utf-8');
  let opened: string | null = null;
  await openCards(c, { kind: 'web', ref: rel, title: say.title(topic) }, res, {
    full: tooMany,
    done: (_res, result) => { opened = (result as { container?: { id?: string } }).container?.id ?? null; },
  });
  if (!opened) { if (!res.headersSent && !res.writableEnded) refuse(res, 500, 'card_not_opened', 'the report card could not be opened'); return; }
  const n = report.awaiting.length;
  const spec = {
    title: say.title(topic),
    source: 'returns',
    questions: [{
      question: say.question(n),
      header: say.header,
      description: say.description,
      multiSelect: false,
      options: [
        { label: say.all, description: say.allWhat(n) },
        { label: say.pick, description: say.pickWhat },
        { label: say.notNow, description: say.notNowWhat },
      ],
    }],
  };
  const fresh: SuperCaller = { ...c, state: await readSuperState(root, callerSuper(c), superSanitizeOpts()) };
  const key = report.key;
  // Its finding is the server's own (the card's description and its report): no turn text needed.
  await askOwner(fresh, { ask: spec, show: [opened] }, res, {
    serverReport: true,
    onQueued: async (askId) => {
      await writeSuper(root, callerSuper(c), (s) => { s.returnsAsked = { ...(s.returnsAsked ?? {}), [topic]: { key, at: Date.now(), askId } }; });
    },
    extra: (askId) => ({ askId, card: opened, key, branches: report.awaiting.map((g, i) => `${i + 1}. ${g.name}`) }),
  });
}

/** Record a child ended (the agent's `super end`, the owner's card close and the retire clock
 *  share it): its card goes, its open queue items close, a done `ended` item records who, when
 *  and its last brief. `guard` (the retire clock): written only while it still holds. */
async function recordEnded(contextRoot: string, sid: string, guard?: (s: SuperState) => boolean): Promise<boolean> {
  const now = Date.now();
  let done = false;
  /** The card items the end closes (sahip-karti-yerinde K2): their held results go to the Super. */
  let endedCards: SuperQueueItem[] = [];
  let worktree: string | undefined;
  let promised: PromisedResult | null = null;
  await writeSuper(contextRoot, (s) => {
    const x = s.children[sid];
    if (!x || (guard && !guard(s))) return;
    done = true;
    worktree = x.worktree;
    // A result it owed a member (`team answer --after`) is kept now: no done of it will come.
    if (x.reportTo) {
      const e = getChat(sid);
      promised = { member: x.reportTo.member, request: x.reportTo.request, child: sid, event: x.row === 'done' || x.toldEnd !== undefined ? 'done' : 'gone', text: (e?.lastAssistantText[e.lastAssistantText.length - 1] ?? '').trim() };
      delete x.reportTo;
    }
    x.endedAt = now;
    // Its job-list row rests in done (Bitti), never stuck or gone.
    setRow(x, 'done', undefined, now);
    const cards = s.containers.filter((k) => k.kind === 'chat' && k.ref === sid).map((k) => k.id);
    if (cards.length) {
      leaveGroups(s, cards);
      s.containers = s.containers.filter((k) => !cards.includes(k.id));
    }
    // A card it still waited on the owner for closes with it (K2): the end names it, its slot
    // says the child was ended and the Super has the result.
    const open = s.queue.filter((q) => q.sessionId === sid && q.state !== 'done' && isCardItem(q));
    endedCards = open.map((q) => ({ ...q }));
    for (const q of open) q.delivery = 'ended';
    // Nothing of it is open any more (a forced end may have left a question or permission).
    for (const q of s.queue) if (q.sessionId === sid && q.state !== 'done') q.state = 'done';
    delete s.notes[sid];
    const named = open.map((q) => `${q.wait!.kind} card "${q.wait!.id}"${q.ownerText ? `: ${q.ownerText}` : ''}`).join('; ');
    s.queue.push({ id: newQueueId(), sessionId: sid, kind: 'ended', state: 'done', createdAt: now, brief: x.brief, ...(named ? { ownerText: `It still waited on the owner for: ${named}`.slice(0, MAX_OWNER_TEXT) } : {}) });
  });
  // What the owner already did for those cards (a result held, not yet taken): the Super has it,
  // its kept form only; the receipts and their full forms leave with the item.
  // `contextRoot` is the record's own key here (a root names main, a member's key its record).
  if (endedCards.length) await ownerCardItemsLeft(contextRoot, endedCards).catch(() => undefined);
  const kept = promised as PromisedResult | null;
  if (kept) await sendPromisedResult(parseSuperKey(contextRoot).root, kept).catch(() => false);
  // K5: its clean worktree goes now (the branch stays); never awaited, never thrown to the end.
  if (done && worktree) void sweepEnded({ root: superWorktreeRoot(), contextRoot: parseSuperKey(contextRoot).root, only: worktree, trigger: 'end' });
  return done;
}

/** The verbs whose slow part (worktree, deps, the window) goes on in the background (plan delegate-hiz). */
const DETACHABLE_VERBS = new Set<SuperVerb>(['delegate', 'resume']);

/** What the Super is told when its start goes on in the background. `until`: past it, a start that
 *  is neither `starting` nor a child is gone (a server restart drops the background work silently). */
export function startingDo(until: number): string {
  return `STARTING in the background (its worktree or window is slow): do NOT wait for it and do NOT delegate it again. Send your other jobs now and end your turn; it shows under \`starting\` in \`dreamcontext super state\` until its child runs, then as a child with its card. If it does not end in a running child, an event=start-failed tells you; if by ${clock(until)} it is neither under \`starting\` nor a child in \`super state\` (the app restarted meanwhile), it did not start: delegate it again (a pool job: \`--from\`; a resume: resume it again). Tell the owner it is starting, never that it runs.`;
}
/** The longest a background start may take before its `until` (the delegate socket's own backstop). */
const STARTING_UNTIL_MS = DELEGATE_SOCKET_MS;

/** A start that went on in the background and did not land, in one plain line for the Super. */
function startFailedText(t: DetachedStart, cap: Captured): string {
  const j = capturedJson(cap);
  const r = (j.result && typeof j.result === 'object' ? j.result : {}) as Record<string, unknown>;
  const what = t.verb === 'resume' ? `resume of child ${t.child ?? '?'}` : `delegate ${t.brief ? `"${t.brief}"` : `(start ${t.id})`}`;
  const s = (v: unknown) => (typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v)).slice(0, 600);
  if (cap.status === 0) return `The ${what} ended without an answer; check \`dreamcontext super state\` before starting it again.`;
  if (j.ok !== true) return `The ${what} did NOT start: ${s(j.error)}: ${s(j.message)}${j.pooled ? ` It is kept in the pool as ${s(j.pooled)}.` : ''}`;
  const sid = s(r.sessionId ?? r.child);
  if (r.started === false || r.resumed === false) return `The ${what} opened child ${sid}, but it did not start: ${s(r.startError)}`;
  if (r.started === 'unverified') return `The ${what}: child ${sid}: ${s(r.do)}`;
  if (r.card === 'not_opened') {
    const ce = (r.cardError ?? {}) as Record<string, unknown>;
    return `The ${what}: child ${sid} runs, but its card did not open: ${s(ce.message)} ${s(ce.todo)}`;
  }
  return `The ${what} ended: ${s(r)}`;
}

/**
 * What a start that DID land still told in its answer (review r3): the Super read these in the
 * blocking answer and must still hear them when the answer came in the background. Null when none.
 */
function startNotesText(t: DetachedStart, cap: Captured): string | null {
  const j = capturedJson(cap);
  if (j.ok !== true) return null;
  const r = (j.result && typeof j.result === 'object' ? j.result : {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 600);
  const notes: string[] = [];
  if (r.pending === true) notes.push(s(r.do));
  if (r.worktreeNote) notes.push(`Worktree: ${s(r.worktreeNote)}`);
  if (r.mcpSignInDo) notes.push(s(r.mcpSignInDo));
  const pred = r.predecessor as Record<string, unknown> | undefined;
  if (pred && pred.ended === false) notes.push(`Its predecessor was NOT ended: ${s(pred)}`);
  if (r.noteRefused) notes.push(`Agenda line not written: ${s(r.noteRefused)}`);
  if (r.teamHint) notes.push(`Team hint: ${s(r.teamHint)}`);
  if (r.rerouted) notes.push(`Moved: ${s(r.rerouted)}`);
  if (r.filled) notes.push(`Model: ${s(r.filled)}`);
  if (r.warning) notes.push(`Warning: ${s(r.warning)}`);
  if (r.note && typeof r.note === 'string' && t.verb === 'resume') notes.push(s(r.note));
  if (!notes.length) return null;
  const what = t.verb === 'resume' ? `resume of child ${t.child ?? '?'}` : `delegate ${t.brief ? `"${t.brief}"` : `(start ${t.id})`}`;
  const sid = r.sessionId ?? r.child;
  return `The ${what} ${r.pending === true ? 'is still opening' : `started${sid ? ` (child ${s(sid)})` : ''}`}, and its answer says: ${notes.join(' | ')}`;
}

/**
 * `delegate` and `resume` answer within `detachMs()` (plan delegate-hiz): their own answer when they
 * end in time, else `started: "starting"` with the step, and the rest goes on in the background.
 * The work keeps every guard it had (claims, the cap's in-flight count, the twin check) until it
 * really ends; a start that does not land comes back as a `start-failed` event.
 */
async function detachableVerb(verb: 'delegate' | 'resume', c: SuperCaller, b: Record<string, unknown>, res: ServerResponse): Promise<void> {
  const root = c.who.contextRoot;
  const brief = str(b.brief)?.slice(0, 200);
  const planned = verb === 'delegate' && b.worktree !== undefined ? plannedChildWorktree({ projectRoot: dirname(root), repo: b.worktree, slug: b.slug }) : null;
  const child = verb === 'resume' ? str(b.child) : undefined;
  /** The handler's own answer: its extras (rerouted, filled, warning) are known before the slow step. */
  let sinkRef: ServerResponse | null = null;
  await runDetachable({
    res,
    ms: detachMs(),
    track: { id: newQueueId(), verb, key: superKey(root, c.superId), ...(brief ? { brief } : {}), ...(child ? { child } : {}), ...(planned ? { worktree: planned.path, branch: planned.branch } : {}) },
    run: async (sink) => {
      sinkRef = sink;
      try { await SUPER_VERB_HANDLERS[verb](c, b, sink); } catch (err) { if (!sink.headersSent) storeRefusal(sink, err); }
    },
    forward: (r, cap) => { if (cap.status) sendJson(r, cap.status, capturedJson(cap)); else sendError(r, 500, 'no_answer', 'the verb ended without an answer'); },
    early: (r, t) => {
      appendOpenLog('start_detached', { superId: c.superId, verb, start: t.id, step: t.step });
      const until = t.since + STARTING_UNTIL_MS;
      ok(r, { ...(sinkRef ? replyExtra.get(sinkRef) : {}), started: 'starting', start: t.id, step: t.step, until, ...(t.worktree ? { worktree: t.worktree, branch: t.branch } : {}), ...(t.child ? { child: t.child } : {}), do: startingDo(until) });
    },
    late: async (cap, t) => {
      const landed = startLanded(cap);
      appendOpenLog('start_detached_end', { superId: c.superId, verb, start: t.id, ms: Date.now() - t.since, status: cap.status, landed });
      // A start that landed with notes still tells them (review r3); one whose child got a start
      // error already has its own `stuck` event.
      const r0 = (capturedJson(cap).result ?? {}) as Record<string, unknown>;
      const text = landed ? startNotesText(t, cap) : r0.startError ? null : startFailedText(t, cap);
      if (!text) return;
      let added = false;
      await writeSuper(root, c.superId, (s) => { added = startFailedEventDraft(s, text); });
      if (added) void pumpSuper(root, c.superId);
    },
  });
}

/** How long `worktree remove` and `worktree list` wait before answering with what they have: both
 *  under the server's 30 s socket limit. Exported so tests shorten them. */
export const worktreeWaits = { removeMs: 15_000, listMs: 20_000 };

type RemoveOutcome =
  | { status: 200; removed: string; branchKept: string }
  | { status: 409 | 500; error: string; message: string; details?: Record<string, unknown> };
interface RemoveJob { done: Promise<RemoveOutcome>; path: string | null; branch: string | null }
/** Removals this process is running, and why the last one of a child did not go. */
const removeJobs = new Map<string, RemoveJob>();
const removeFailures = new Map<string, string>();
const removalKey = (root: string, child: string) => `${root}\n${child}`;

/** What `worktree list` says about a child's removal. */
function removalState(root: string, sid: string, ch: SuperChild): Record<string, unknown> {
  const k = removalKey(root, sid);
  if (removeJobs.has(k)) return { removing: true };
  const failed = removeFailures.get(k);
  const half = !!ch.worktree && pendingRemoval(ch.worktree);
  return { ...(half ? { halfRemoved: ch.worktree, do: 'run `super worktree remove` again to finish it' } : {}), ...(failed ? { removeFailed: failed } : {}) };
}

/** The whole of `worktree remove`, apart from its request. */
async function removeChild(c: SuperCaller, child: string, job: RemoveJob): Promise<RemoveOutcome> {
  const root = c.who.contextRoot;
  const ch = c.state.children[child];
  try {
    const co = await childCheckout(dirname(root), ch, { removing: removingWorktrees() });
    // Started earlier and cut off: the record of that start says so, and it is finished.
    const half = ch.worktree && pendingRemoval(ch.worktree) ? ch.worktree : null;
    // A listed worktree on a detached HEAD is still its worktree: removeChildWorktree's own rule
    // (D13) decides whether its commits are kept elsewhere.
    const wt = half ?? co.worktree ?? (co.elsewhere?.kind === 'detached' ? co.elsewhere.where : null);
    if (!wt || !co.branch) return { status: 409, error: 'no_branch', message: 'that child has no worktree' };
    if (!co.repo) return { status: 409, error: 'worktree_not_listed', message: `${wt} is not a worktree of a linked repo` };
    job.path = wt;
    job.branch = co.branch;
    const resumed = { status: 409 as const, error: 'resumed', message: 'that child is being resumed; its worktree stays' };
    const unclaim = claimForRemoval(child, wt);
    if (!unclaim) return resumed;
    try {
      // Read again after the claim: a resume that finished since the request began is running in it.
      const nowChild = (await readSuperState(root, c.superId)).children[child];
      if (ch.endedAt !== undefined && nowChild && nowChild.endedAt === undefined) return resumed;
      if (half) {
        await removeWorktreeDurably({ repoPath: co.repo.path, path: wt });
      } else {
        // Before (D15): the record learns the branch the worktree is on, as the janitor's removal does.
        if (co.liveBranch) await writeSuper(root, c.superId, (s) => { const x = s.children[child]; if (x) noteWorkBranch(x, co.liveBranch); });
        await removeChildWorktree({ repoPath: co.repo.path, worktree: wt, branch: co.branch });
      }
    } finally { unclaim(); }
    // K5: the worktree goes from the record, never the branch.
    await writeSuper(root, c.superId, (s) => { const x = s.children[child]; if (x && x.worktree === wt) delete x.worktree; });
    return { status: 200, removed: wt, branchKept: co.branch };
  } catch (err) {
    if (err instanceof WorktreeRefused) return { status: 409, error: err.code, message: err.message, details: err.details };
    if (err instanceof RemovalFailed) return { status: 409, error: err.code, message: err.message };
    throw err;
  }
}

/** POST /api/super/v/:verb */
export async function handleSuperVerb(req: IncomingMessage, res: ServerResponse, params: Params): Promise<void> {
  const caller = await authorizeSuperAgent(req, res);
  if (!caller) return;
  const verb = params.verb as SuperVerb;
  if (!(SUPER_VERBS as readonly string[]).includes(verb)) {
    sendError(res, 404, 'unknown_verb', `No super verb "${params.verb}". Verbs: ${SUPER_VERBS.join(', ')}.`);
    return;
  }
  const raw = (await parseJsonBody(req)) ?? {};
  if (!callerOwnsSuper(caller, raw as Record<string, unknown>, res)) return;
  // Main-only and member-only verbs (plan-r10 1): refused by WHO calls, before anything runs.
  const roleRefusal = superVerbRefusal(caller.superId, verb);
  if (roleRefusal) { refuse(res, 403, roleRefusal.error, roleRefusal.message); return; }
  // The turn that tells the owner the first read's result writes one message and starts no work (C16).
  if (FIRST_READ_BARRED_VERBS.has(verb) && batchHasFirstReadDone(caller.state, superOpenBatch(caller.who.sessionId))) {
    refuse(res, 403, 'first_read_turn', 'This turn tells the owner the first read\'s result: write him one short message; starting work waits for his answer.');
    return;
  }
  // A child may be named by the first characters of its id (child-ref.ts); resolved once, here.
  const expanded = expandChildRefs(caller.state, verb, raw as Record<string, unknown>);
  if ('error' in expanded) {
    const { error, message, matches } = expanded.error;
    refuse(res, error === 'ambiguous_child' ? 409 : 404, error, message, matches ? { matches } : {});
    return;
  }
  const body = expanded.body;
  // A screen verb's reply says whether the owner's window got the change (owner 2026-11-14): FIRST,
  // so it rewrites the body the watchers below read.
  if (SCREEN_VERBS.has(verb)) reportWindow(res, caller.state.session, superPushMark());
  const cue = CUED_VERBS.has(verb) ? captureOk(res) : null;
  const staged = STAGE_VERBS.has(verb) ? (cue ?? captureOk(res)) : null;
  ensureTidy(caller.who.contextRoot, TIDY_IO);
  try {
    if (DETACHABLE_VERBS.has(verb) && detachMs() > 0) await detachableVerb(verb as 'delegate' | 'resume', caller, body as Record<string, unknown>, res);
    else await SUPER_VERB_HANDLERS[verb](caller, body as Record<string, unknown>, res);
  } catch (err) {
    if (!res.headersSent) storeRefusal(res, err);
  }
  // AC16: the window shows what the verb did (a card flying out of the centre, a fade, a pulse)
  // and may play a short sound. Pushed after the verb's own state push, on the super chat's socket.
  const result = cue?.();
  if (result !== undefined) pushFrame(caller.token, { subtype: SUPER_FRAME_CUE, verb, ids: cueIds(body as Record<string, unknown>, result) });
  // The Super's own stage change, for the Telegram presenter (plan L1); never the owner's layout.
  if (staged && staged() !== undefined) {
    noteStageVerb({ vault: caller.who.vault, contextRoot: caller.who.contextRoot, sessionId: caller.who.sessionId, superId: caller.superId, verb: verb as StageVerbEvent['verb'], ids: cueIds(body as Record<string, unknown>, staged()) });
  }
}

/** The verbs that start work, refused in the first read's result turn (C16). Exported for tests. */
// `resume` and `send` restart or feed a child: a second read, the work C16 keeps for his answer.
export const FIRST_READ_BARRED_VERBS = new Set<SuperVerb>(['delegate', 'pool-add', 'team-ask', 'schedule', 'resume', 'send']);

/** The verbs that change what the owner's window shows: each reply names `window`. */
const SCREEN_VERBS = new Set<SuperVerb>(['open', 'half', 'present', 'stack', 'float', 'close', 'group', 'ungroup', 'shape']);

/** What `window` says, and the line that goes with a change no window got. */
export const WINDOW_SENT = 'sent';
export const WINDOW_NONE = 'none';
export const WINDOW_NONE_NOTE = 'No window holds the Super Agent: the record changed, the owner\'s screen did not. It shows it when his window opens the Super Agent again.';

/**
 * Add `window` to a screen verb's successful reply: `sent` when the record's push after this verb
 * reached a window socket, `none` (with a note) when it reached none. A verb that wrote nothing
 * (a refusal, a no-op) is left as it was. The reply was a silent success before: `super present`
 * answered its view while the owner's screen never moved (field 2026-11-14).
 */
export function reportWindow(res: ServerResponse, session: string | null | undefined, mark: number): void {
  let head: unknown[] | null = null;
  const writeHead = res.writeHead.bind(res) as (...a: unknown[]) => ServerResponse;
  const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
  (res as unknown as { writeHead: (...a: unknown[]) => ServerResponse }).writeHead = (...a: unknown[]) => { head = a; return res; };
  (res as unknown as { end: (...a: unknown[]) => ServerResponse }).end = (...a: unknown[]) => {
    const h = head ?? [];
    head = null;
    const sent = superPushedSince(session, mark);
    if (Number(h[0]) === 200 && typeof a[0] === 'string' && sent !== null) {
      try {
        const j = JSON.parse(a[0]) as { ok?: unknown; result?: unknown };
        if (j.ok === true && j.result && typeof j.result === 'object' && !Array.isArray(j.result)) {
          const result = { ...(j.result as Record<string, unknown>), window: sent ? WINDOW_SENT : WINDOW_NONE, ...(sent ? {} : { windowNote: WINDOW_NONE_NOTE }) };
          const out = JSON.stringify({ ...j, result });
          const headers = { ...((h[1] as Record<string, string | number> | undefined) ?? {}), 'Content-Length': Buffer.byteLength(out) };
          writeHead(h[0], headers);
          return end(out, ...a.slice(1));
        }
      } catch { /* not ours to change: sent as it came */ }
    }
    if (h.length) writeHead(...h);
    return end(...a);
  };
}

/** The verbs the window gives a visible cue (AC16). */
const CUED_VERBS = new Set<SuperVerb>(['delegate', 'open', 'half', 'present', 'stack', 'float', 'close', 'group', 'ungroup', 'merge', 'answer']);

/** Watch a response: returns the `result` of a 200 `{ok:true}` answer, undefined otherwise. */
function captureOk(res: ServerResponse): () => unknown {
  let status = 0;
  let body = '';
  const writeHead = res.writeHead.bind(res) as (...a: unknown[]) => ServerResponse;
  const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
  (res as unknown as { writeHead: (...a: unknown[]) => ServerResponse }).writeHead = (...a: unknown[]) => { status = Number(a[0]); return writeHead(...a); };
  (res as unknown as { end: (...a: unknown[]) => ServerResponse }).end = (...a: unknown[]) => { if (typeof a[0] === 'string') body = a[0]; return end(...a); };
  return () => {
    if (status !== 200 || !body) return undefined;
    try {
      const j = JSON.parse(body) as { ok?: unknown; result?: unknown };
      return j.ok === true ? (j.result ?? null) : undefined;
    } catch { return undefined; }
  };
}

/** The cards a verb touched, for its cue: ids named in the request or returned in the result. */
function cueIds(body: Record<string, unknown>, result: unknown): string[] {
  const ids = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === 'string' && v.length <= 60) ids.add(v);
    else if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { id?: unknown }).id === 'string') ids.add((v as { id: string }).id);
  };
  const scan = (o: unknown) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    const r = o as Record<string, unknown>;
    for (const k of ['container', 'closed', 'group']) add(r[k]);
    for (const k of ['containers', 'targets']) if (Array.isArray(r[k])) for (const x of r[k] as unknown[]) add(x);
  };
  scan(body);
  scan(result);
  return [...ids].slice(0, MAX_CONTAINERS);
}

// ─── The owner's door ────────────────────────────────────────────────────────

/**
 * The owner's layout gestures applied to a draft of the record (the inline body of the owner's
 * `layout` door, shared with the remote stage's door, super-remote.ts): a drop (`pos`), a card
 * stacked or brought back (`place`), a size, a close, groups, the agenda, and — only from a
 * gesture that changes it — the view. Mutates and returns `s`; never writes a response.
 * The caller has checked that `cards` and `closed` are lists of at most MAX_CONTAINERS.
 */
export function applyOwnerLayout(s: SuperState, body: Record<string, unknown>): SuperState {
  const cards = body.cards === undefined ? [] : body.cards as unknown[];
  const closed = body.closed === undefined ? [] : body.closed as unknown[];
  const touch = Array.isArray(body.touch) ? (body.touch as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, MAX_CONTAINERS + 1) : [];
  const view = body.view;
  const ownerView = readOwnerViewFields(body);
  // Groups (2026-10-20): `leave` takes cards out of their group, `group` puts cards in one (a
  // new id makes it, standing where its first card stands), `ungroup` dissolves. A `cards`
  // entry may name a group: a drop, Others or back, the same as a card.
  const leave = Array.isArray(body.leave) ? (body.leave as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, MAX_CONTAINERS) : [];
  const ungroup = Array.isArray(body.ungroup) ? (body.ungroup as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, MAX_CONTAINERS) : [];
  const g = body.group && typeof body.group === 'object' && !Array.isArray(body.group) ? body.group as Record<string, unknown> : null;
  const groupOp = g && typeof g.id === 'string' && Array.isArray(g.cards)
    ? { id: g.id, cards: (g.cards as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, MAX_CONTAINERS), name: typeof g.name === 'string' ? g.name : undefined }
    : null;
  // Cards that leave what the view shows: to Others (a group's cards with it), closed,
  // grouped or resized (owner 2026-10-22: a presented card moved to Others stayed presented).
  const unshown = new Set<string>();
  // What he arranges here (a card taken out of a group: that group, which he had open) and
  // what a view he sets shows, he looked at: a picture whose job moved on is his now
  // (tidy.ts), decided before a regroup or a dissolve can hide the group it was in. A view
  // he only ends is not a look (the super's own side by side is not his).
  const cardIds = (cards as unknown[]).map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>).id : undefined)).filter((x): x is string => typeof x === 'string');
  const leftFrom = s.groups.filter((g) => g.cards.some((id) => leave.includes(id))).map((g) => g.id);
  keepOwnerLooked(s, [...touch, ...cardIds, ...(groupOp ? [groupOp.id, ...groupOp.cards] : []), ...leave, ...leftFrom, ...ungroup, ...viewShows(view).slice(0, MAX_CONTAINERS)]);
  // A live job's card the OWNER puts away (Others, a group) stays there until that run is
  // done; one he brings back is the stage's again (live.ts).
  const now = Date.now();
  const hold = (ids: readonly string[], on: boolean) => {
    for (const id of ids) {
      const k = s.containers.find((x) => x.id === id);
      if (!k || k.kind !== 'chat') continue;
      if (on && childIsLive(s, k.ref)) k.heldAt = now; else if (!on) delete k.heldAt;
    }
  };
  if (leave.length) { leaveGroups(s, leave); hold(leave, false); }
  // Main's Scorecard (plan super-yildiz D8): his head chip names it; made here on his open, like
  // the agenda, never seeded on main's record by any other write. A member's is always there.
  const scorecardId = containerIdFor('member', MAIN_MEMBER_CARD_REF);
  if (!s.member && !s.containers.some((x) => x.id === scorecardId)
    && (cards as unknown[]).some((raw) => !!raw && typeof raw === 'object' && (raw as { id?: unknown }).id === scorecardId)) ensureMemberCards(s, 'main');
  for (const raw of cards as unknown[]) {
    const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    const k = p && typeof p.id === 'string' ? (s.containers.find((x) => x.id === p.id) ?? s.groups.find((x) => x.id === p.id)) : undefined;
    if (!p || !k) continue;
    if (p.place === 'others') for (const id of 'kind' in k ? [k.id] : k.cards) unshown.add(id);
    // He brings a picture (or a group) back from Others: it is his now, whether or not its
    // job moved on yet (tidy.ts): the idle clock is its rule.
    if (p.place === 'float' && k.place === 'others') {
      k.keptBy = 'owner';
      for (const id of 'kind' in k ? [k.id] : k.cards) {
        const pic = s.containers.find((x) => x.id === id);
        if (pic) { delete pic.forChild; delete pic.forAt; }
      }
    }
    if ('kind' in k && p.size !== undefined) unshown.add(k.id);
    if (p.place === 'float' || p.place === 'others') {
      k.place = p.place;
      // Floating his group back keeps it whole: its live cards stay his, in it.
      if (p.place === 'others') hold('kind' in k ? [k.id] : k.cards, true);
      else if ('kind' in k) hold([k.id], false);
    }
    if (p.pos === null) delete k.pos;
    else if (p.pos && typeof p.pos === 'object') k.pos = p.pos as { x: number; y: number };
    // The owner's size (a card only; a group is always one tile): his choice, which no agent
    // verb overrides; `null` hands it back (small, and the agent may size it again).
    if ('kind' in k && p.size === null) { delete k.size; delete k.sizeBy; }
    else if ('kind' in k && typeof p.size === 'string' && (CONTAINER_SIZES as readonly string[]).includes(p.size)) {
      if (p.size === 'small') delete k.size; else k.size = p.size as ContainerSize;
      k.sizeBy = 'owner';
    }
    // The card the owner moved last is drawn on top: it goes to the end of the list.
    if (p.order === 'last' && 'kind' in k) s.containers = [...s.containers.filter((x) => x !== k), k];
  }
  if (groupOp) { applyGroupOp(s, groupOp); hold(groupOp.cards, true); for (const id of groupOp.cards) unshown.add(id); }
  // The one card the owner may (re)open here: the super's agenda (owner 2026-10-22), from
  // the centre's head after he closed it, put it in Others or grouped it: out of its group,
  // floating (his ask; MAX_FLOAT binds only what an agent opens).
  if (body.agenda === 'open') ensureAgendaCard(s, { bring: true, owner: true });
  if (ungroup.length) dissolveGroups(s, ungroup);
  const gone = new Set((closed as unknown[]).filter((x): x is string => typeof x === 'string'));
  // A member's own cards are never closed (plan r4 K3): a close naming one is ignored for it.
  for (const k of s.containers) if (k.kind === 'member') gone.delete(k.id);
  // The agenda never leaves the stage (owner 2026-10-22 23:44): its close, or the owner's
  // minimise, collapses it to the pill in the bottom-left corner.
  const agendaId = s.containers.find((x) => x.kind === 'agenda')?.id;
  if (body.agenda === 'min' || (agendaId && gone.has(agendaId))) {
    const id = minimiseAgendaCard(s);
    if (id) { gone.delete(id); unshown.add(id); }
  }
  for (const id of gone) unshown.add(id);
  s.view = viewWithout(s.view, unshown);
  if (gone.size) {
    // The owner's "no" to an automatic card: not reopened automatically for a while (G5).
    noteDismissed(s, s.containers.filter((x) => gone.has(x.id)), Date.now());
    s.containers = s.containers.filter((x) => !gone.has(x.id));
  }
  // The store sanitizes what this produced: positions clamped, a view naming no card → float.
  // The owner's view is his: it never carries the server's "put here on its own" mark.
  if (view !== undefined) {
    s.view = view as SuperState['view'];
    // His marks on a presentation travel only as the set-guarded fields below; a question's
    // presentation is no longer one once he sets the view himself.
    if (s.view && typeof s.view === 'object') {
      const raw = s.view as unknown as Record<string, unknown>;
      for (const k of ['auto', 'layoutBy', 'chat', 'ask', 'by', 'ownerAt'] as const) delete raw[k];
      // A side by side or a presentation he sets is his, stamped with when: it keeps a picture
      // question off the stage only while it is his current intent (types.ts ownerViewHeld).
      if (raw.mode === 'half' || raw.mode === 'present') { raw.by = 'owner'; raw.ownerAt = Date.now(); }
    }
  }
  // Closing a queued presentation he is looking at passes it and opens the next (AC2).
  const q = s.presentQueue;
  let step = readQueueStep(body);
  if (!step && ownerView.exit && q?.showing && s.view.mode === 'present' && q.items[0]?.id === q.showing) {
    const shown = s.view.cards ?? [];
    const ex = ownerView.exit;
    if (sameCardSet(shown, ex.cards) || sameCardSet(shown.filter((id) => !ex.closing.includes(id)), ex.cards)) {
      step = { op: 'next', item: q.showing };
      delete ownerView.exit;
    }
  }
  // The layout he picked, the chat bar, leaving: each only on the cards he saw (plan-r2 R2-E3).
  s.view = applyOwnerViewFields(s.view, ownerView, Date.now());
  // A layout picked on a queued item is that item's own (D8): the queue does not move.
  if (ownerView.presentLayout) notePresentLayout(s);
  // His queue gesture, on the item his window showed (D2, AC2, AC5).
  if (step) ownerQueueStep(s, step.op, step.item);
  // A set he presents himself is seen: its waiting item leaves (never back as a dotted tab).
  if (view !== undefined) passOwnerShown(s);
  return s;
}

/** The owner's queue gesture in a layout body: `{ op: next|leave|resume|drop|show|clear, item: pq… }`. */
export function readQueueStep(body: Record<string, unknown>): { op: QueueStepOp; item: string } | null {
  const v = body.queue;
  const r = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  if (!r || !(QUEUE_STEP_OPS as readonly unknown[]).includes(r.op) || typeof r.item !== 'string' || !PRESENT_ITEM_ID_RE.test(r.item)) return null;
  return { op: r.op as QueueStepOp, item: r.item };
}


/** Desktop app, this machine, a loopback Host, and this very origin (port included, T0):
 *  not a cross-site request and not a page on another loopback port. Sends the 403. */
export function requireSuperOwner(req: IncomingMessage, res: ServerResponse): boolean {
  if (!requireLocalDesktop(req, res)) return false;
  if (isCrossSiteRequest(req) || !isSameOriginStrict(req)) {
    sendError(res, 403, 'forbidden', 'The Super Agent hand-over only answers this machine\'s own window.');
    return false;
  }
  return true;
}

/**
 * The owner looked at finished jobs in the agenda (task super-agent-ajandasi-…): each entry
 * names a child and the finish key his window SHOWED (`at`), so a result that finished again
 * after that frame stays new. Shared by the owner's `seen` door and the remote stage's.
 */
export function ownerSeenMarks(body: Record<string, unknown>): { marks: Array<{ id: string; at: number }> } | { error: string } {
  const raw = body.children;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CONTAINERS) {
    return { error: `children must be a list of 1 to ${MAX_CONTAINERS} { id, at }` };
  }
  const marks: Array<{ id: string; at: number }> = [];
  for (const x of raw as unknown[]) {
    const o = x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : null;
    const at = o && typeof o.at === 'number' && Number.isFinite(o.at) && o.at >= 0 ? o.at : NaN;
    if (!o || typeof o.id !== 'string' || !SESSION_ID_RE.test(o.id) || !Number.isFinite(at)) {
      return { error: 'each entry is { id: <child session id>, at: <the finish time shown> }' };
    }
    marks.push({ id: o.id, at: Math.min(at, Date.now()) });
  }
  return { marks };
}

/** Only ever raises `seenAt` (stamping when, `seenMarkedAt`); unknown children are ignored. */
export function applyOwnerSeen(s: SuperState, marks: ReadonlyArray<{ id: string; at: number }>): SuperState {
  for (const m of marks) {
    const ch = hasChild(s, m.id) ? s.children[m.id] : undefined;
    if (ch && !(ch.seenAt !== undefined && ch.seenAt >= m.at)) { ch.seenAt = m.at; ch.seenMarkedAt = Date.now(); }
  }
  return s;
}

/** GET /api/super/state — the vault's record, for the window's first paint (pushed after). */
export async function handleSuperStateGet(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!requireSuperOwner(req, res)) return;
  const superId = ownerSuperId(req, res, contextRoot);
  if (!superId) return;
  ensureTidy(contextRoot, TIDY_IO);
  try {
    let state = await readSuperState(contextRoot, superId, superSanitizeOpts());
    // The agenda is always on a shown stage (owner 2026-10-22 23:44): a record without one gets
    // it at its default place on this load.
    // A write that fails never fails the load: the window gets what was read.
    if (agendaMissing(state)) {
      try { state = await writeSuper(contextRoot, superId, (s) => { if (agendaMissing(s)) showAgendaCard(s); }); } catch (err) {
        console.warn(`[super] ${contextRoot}: the agenda was not put on the stage: ${(err as Error).message}`);
      }
    }
    sendJson(res, 200, superStateView(contextRoot, await settleApprovals(contextRoot, state)));
  } catch (err) { storeRefusal(res, err); }
}

export type SuperOwnerVerb = 'enable' | 'disable' | 'layout' | 'activity' | 'recap' | 'end' | 'fresh' | 'seen' | 'pad' | 'pad-add' | 'pad-remove' | 'open' | 'member' | 'owed' | 'later';
export type SuperOwnerHandler = (req: IncomingMessage, res: ServerResponse, contextRoot: string, body: Record<string, unknown>, superId: SuperId) => Promise<void>;

/** The kinds the owner names himself; a file comes as `{ path }`, a chat or a job is the agent's. */
const OWNER_OPEN_KINDS: readonly string[] = ['web', 'knowledge', 'task', 'insight', 'whiteboard'] satisfies ContainerKind[];

/** The owner's verbs (D17 hand-over/take-back, D9 layout, D7 lease, D13 recap). */
export const SUPER_OWNER_HANDLERS: Record<SuperOwnerVerb, SuperOwnerHandler> = {
  // His "Gerek yok" on an unanswered line (owed.ts): the owner's door only; the Super has no verb
  // that closes a debt.
  owed: async (_req, res, contextRoot, body, superId) => {
    const id = typeof body.id === 'string' && OWED_ID_RE.test(body.id) ? body.id : null;
    if (!id) { sendError(res, 400, 'invalid_args', 'id is an unanswered line\'s id (o<n>)'); return; }
    if (!(await dropOwed(contextRoot, superId, id))) { sendError(res, 404, 'not_found', 'no such unanswered line is open'); return; }
    sendJson(res, 200, { dropped: id });
  },
  member: async (_req, res, contextRoot, body, superId) => {
    // The owner opens a member and sends (plan-r10 1): its Super's record is born now (or read),
    // so the window spawns the chat with THIS session id and the upgrade gate accepts it. An
    // unapproved, turned-off or missing member gets no record (409 / 404).
    const slug = typeof body.slug === 'string' ? body.slug : '';
    const r = await ensureMemberSuper(contextRoot, slug, undefined, { stopSuper: stopMemberSuper });
    if (!r.ok) { sendError(res, r.status, r.error, r.message); return; }
    sendJson(res, 200, { superId: r.superId, session: r.session, born: r.born, state: superStateView(contextRoot, r.state) });
  },
  enable: async (_req, res, contextRoot, body, superId) => {
    // A member's Super has no hand-over: "enable" is its birth (or its record as it stands).
    const slug = memberOfSuperId(superId);
    if (slug) {
      const r = await ensureMemberSuper(contextRoot, slug, undefined, { stopSuper: stopMemberSuper });
      if (!r.ok) { sendError(res, r.status, r.error, r.message); return; }
      sendJson(res, 200, { session: r.session, state: superStateView(contextRoot, r.state), skipped: [] });
      return;
    }
    const { session, state, skipped } = await enableSuper(contextRoot, body);
    sendJson(res, 200, { session, state: superStateView(contextRoot, state), skipped });
  },
  disable: async (_req, res, contextRoot, _body, superId) => {
    // A member's Super goes off: its record says so, its live chat stops, its keys die.
    const offSlug = memberOfSuperId(superId);
    if (offSlug) {
      const state = await stopMemberSuper(contextRoot, offSlug);
      sendJson(res, 200, { state: superStateView(contextRoot, state) });
      return;
    }
    const state = await disableSuper(contextRoot);
    // Read marks live as long as the hand-over: a failed delete must not fail the take-back.
    await clearReadMarks(contextRoot).catch(() => {});
    // The phone talked to the Super Agent only while it was handed over: its mirrors go now,
    // whether or not the window keeps the parked child alive. A remote screen watched the
    // children only while handed over too: their watch-only mirrors go, and a reconnect is
    // decided as an ordinary open again.
    if (state.session) findLiveChat(state.session)?.closeMirrors?.();
    for (const sid of Object.keys(state.children)) findLiveChat(sid)?.closeMirrors?.();
    sendJson(res, 200, { state: superStateView(contextRoot, state) });
  },
  open: async (_req, res, contextRoot, body, superId) => {
    // The owner opens a card himself: exactly `{ kind, ref }` or `{ path }` goes on to the agent's
    // `open`, so where it lands, its size and its group are the agent's rules, not his gesture.
    // No `group`, `for`, `present`, `shape`, `size`, `refs` or titles, and no owner stamp.
    const state = await readSuperState(contextRoot, superId, superSanitizeOpts());
    if (!state.enabled) { refuse(res, 409, 'not_handed_over', 'the Super Agent is not handed over'); return; }
    const c: OpenCaller = { who: { contextRoot }, state, superId };
    if (body.path !== undefined) {
      if (body.kind !== undefined || typeof body.path !== 'string' || !body.path.trim()) {
        refuse(res, 400, 'invalid_args', 'give { kind, ref } or { path: <text> }, not both');
        return;
      }
      const target = ownerFileTarget(dirname(contextRoot), body.path);
      if ('error' in target) { refuse(res, target.error === 'unknown_file' ? 404 : 400, target.error, 'this file does not open as a card'); return; }
      await openCards(c, { kind: target.kind, ref: target.ref }, res, ownerDoor(contextRoot));
      return;
    }
    if (typeof body.kind !== 'string' || !OWNER_OPEN_KINDS.includes(body.kind)) {
      refuse(res, 400, 'invalid_args', `kind must be one of ${OWNER_OPEN_KINDS.join(' | ')}`);
      return;
    }
    await openCards(c, { kind: body.kind, ref: body.ref }, res, ownerDoor(contextRoot));
  },
  layout: async (_req, res, contextRoot, body, superId) => {
    // The owner's gestures as a PATCH, applied inside the locked write (plan-r8 F3): a drop
    // (`pos`), a card stacked or brought back (`place`), a close, and — only from a gesture
    // that changes it — the view. It never replaces the list, so an agent `open`, `close`,
    // `half` or a delegated child's card landing between the window's last push and this POST
    // survives it. Unknown ids are ignored; the owner never creates a card here.
    const cards = body.cards === undefined ? [] : body.cards;
    const closed = body.closed === undefined ? [] : body.closed;
    if (!Array.isArray(cards) || !Array.isArray(closed) || cards.length > MAX_CONTAINERS || closed.length > MAX_CONTAINERS) {
      sendError(res, 400, 'invalid_body', `cards and closed must be lists of at most ${MAX_CONTAINERS}`);
      return;
    }
    // The owner looks at these (a group's panel and the cards it shows, a card full screen; his
    // window reports it on open, while open and on close): touched now (tidy.ts). A group and
    // its cards: at most one more id than the record holds cards.
    const touch = Array.isArray(body.touch) ? (body.touch as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, MAX_CONTAINERS + 1) : [];
    if (touch.length) touchCards(contextRoot, touch);
    // A look alone writes only when it makes pictures his: it arrives after their job moved on.
    if (Object.keys(body).every((k) => k === 'touch')) {
      const seen = await readSuperState(contextRoot, superId, superSanitizeOpts());
      const state = keepOwnerLooked(structuredClone(seen), touch).length
        ? await writeSuper(contextRoot, superId, (s) => { keepOwnerLooked(s, touch); })
        : seen;
      sendJson(res, 200, { state: superStateView(contextRoot, state) });
      return;
    }
    const state = await writeSuper(contextRoot, superId, (s) => { applyOwnerLayout(s, body); });
    sendJson(res, 200, { state: superStateView(contextRoot, state) });
  },
  activity: async (_req, res, contextRoot, _body, superId) => {
    await noteOwnerActivity(superKey(contextRoot, superId));
    sendJson(res, 200, { ok: true });
  },
  end: async (_req, res, contextRoot, body, superId) => {
    // The owner closed a child's card with "end the session": his window already closed the tab
    // (his own click, so an adopted chat or a running one is his to end); this records it the
    // way `super end` does, so the card goes and no relaunch brings the tab back.
    const child = typeof body.child === 'string' ? body.child : '';
    const current = await readSuperState(contextRoot, superId, superSanitizeOpts());
    if (!SESSION_ID_RE.test(child) || !hasChild(current, child) || child === current.session) {
      sendError(res, 404, 'unknown_child', 'not a child of this project\'s Super Agent');
      return;
    }
    await recordEnded(superKey(contextRoot, superId), child);
    sendJson(res, 200, { state: superStateView(contextRoot, await readSuperState(contextRoot, superId, superSanitizeOpts())) });
  },
  seen: async (_req, res, contextRoot, body, superId) => {
    const marks = ownerSeenMarks(body);
    if ('error' in marks) { sendError(res, 400, 'invalid_body', marks.error); return; }
    const state = await writeSuper(contextRoot, superId, (s) => { applyOwnerSeen(s, marks.marks); });
    // The retire clock (tidy.ts) counts from his click: `seenAt` holds the finish key he saw,
    // not when he looked.
    noteSeenClick(contextRoot, marks.marks.map((m) => m.id));
    sendJson(res, 200, { state: superStateView(contextRoot, state) });
  },
  pad: async (req, res, contextRoot, body, superId) => {
    // The owner set an agenda line's status by hand (the card's circle, Done, Put back):
    // `by: 'owner'`, so the server never moves it again (pad.ts; pattern: the agent must not undo
    // what the owner did). `{ id, status }` (five values) or the older `{ id, section: now|done }`.
    // A mark for his next message only when the request is proven his (owner-marks.ts).
    const id = typeof body.id === 'string' ? body.id : '';
    const status = (PAD_STATUSES as readonly unknown[]).includes(body.status) ? body.status as PadStatus
      : body.section === 'done' ? 'done' : body.section === 'now' ? 'in-progress' : null;
    if (!PAD_ID_RE.test(id) || !status) { sendError(res, 400, 'invalid_body', `give { id: <note id>, status: ${PAD_STATUSES.join(' | ')} }`); return; }
    // The same move Telegram's /gundem Bitti makes (pad-move.ts).
    const { found, state } = await padMove(contextRoot, id, status, superId, { mark: !!req?.headers && hasOwnerKey(req) });
    if (!found || !state) { sendError(res, 404, 'unknown_note', 'This line is closed and saved in its day.'); return; }
    sendJson(res, 200, { state: superStateView(contextRoot, state) });
  },
  // Later (task bekleyen-sonra C4): he puts a Waiting on you row off until a time, or brings it
  // back. Main's page only, with the shell's key; a member's question never goes (D3/D8).
  later: async (req, res, contextRoot, body, superId) => {
    if (!fromOwnerPage(req)) { sendJson(res, 403, { ok: false, error: 'owner_page_only', message: ownerRefusalMessage(req, 'Only the app\'s own window can put a row off.') }); return; }
    if (superId !== 'main') { sendError(res, 400, 'invalid_args', 'Later lives on the main Super only.'); return; }
    const key = typeof body.key === 'string' ? body.key : '';
    const clear = body.clear === true;
    const until = clear ? null : typeof body.until === 'number' ? body.until : NaN;
    try {
      const state = await setLater(contextRoot, key, until);
      sendJson(res, 200, { ok: true, state: superStateView(contextRoot, state) });
    } catch (err) {
      if (err instanceof LaterError) { sendError(res, 400, err.code, err.message); return; }
      storeRefusal(res, err);
    }
  },
  'pad-add': async (req, res, contextRoot, body, superId) => {
    // His own line (C6): only from the app's own page with the shell's key.
    if (!fromOwnerPage(req)) { sendJson(res, 403, { ok: false, error: 'owner_page_only', message: ownerRefusalMessage(req, 'Only the app\'s own window can add a line.') }); return; }
    const text = cleanPadText(body.text);
    if (!text) { sendError(res, 400, 'invalid_body', 'a line is one line of text'); return; }
    let note: SuperPadItem | 'full' = 'full';
    const now = Date.now();
    const state = await writeSuper(contextRoot, superId, (s) => {
      note = putOwnerLine(s, text, now);
      if (note !== 'full') tryOwnerMark(s, { key: `pad:${note.id}`, kind: 'pad-add', text, to: 'not-started', at: now });
    }, { onPadRefused: (ids) => { if (note !== 'full' && ids.includes(note.id)) note = 'full'; } });
    if (note === 'full') { sendJson(res, 409, { ok: false, error: 'pad_full', message: 'Agenda is full: close a line first.' }); return; }
    sendJson(res, 200, { note, state: superStateView(contextRoot, state) });
  },
  'pad-remove': async (req, res, contextRoot, body, superId) => {
    // His own OPEN line only: a Done line is history and goes to its day; a Super line closes with Done.
    if (!fromOwnerPage(req)) { sendJson(res, 403, { ok: false, error: 'owner_page_only', message: ownerRefusalMessage(req, 'Only the app\'s own window can remove a line.') }); return; }
    const id = typeof body.id === 'string' ? body.id : '';
    if (!PAD_ID_RE.test(id)) { sendError(res, 400, 'invalid_body', 'give { id: <note id> }'); return; }
    let why: 'unknown_note' | 'not_owner' | 'not_open' | null = 'unknown_note';
    const state = await writeSuper(contextRoot, superId, (s) => {
      const have = (s.pad ?? []).find((p) => p.id === id);
      if (!have) return;
      if (!ownerLine(have)) { why = 'not_owner'; return; }
      if (have.section === 'done') { why = 'not_open'; return; }
      why = null;
      s.pad = (s.pad ?? []).filter((p) => p.id !== id);
      tryOwnerMark(s, { key: `pad:${id}`, kind: 'pad-remove', text: have.text, from: padStatus(have), at: Date.now() });
    });
    if (why === 'unknown_note') { sendError(res, 404, 'unknown_note', 'This line is closed and saved in its day.'); return; }
    if (why === 'not_owner') { sendError(res, 409, 'not_owner', 'Only a line you added can be removed; close this one with Done.'); return; }
    if (why === 'not_open') { sendError(res, 409, 'not_open', 'A finished line stays in its day.'); return; }
    sendJson(res, 200, { removed: id, state: superStateView(contextRoot, state) });
  },
  recap: async (_req, res, contextRoot, _body, superId) => {
    const current = await readSuperState(contextRoot, superId, superSanitizeOpts());
    if (!current.enabled || !current.session || current.away.events < 1) { sendJson(res, 200, { queued: false }); return; }
    let queued = false;
    await writeSuper(contextRoot, superId, (s) => {
      if (!s.enabled || !s.session || s.away.events < 1) return;
      if (!s.queue.some((q) => q.kind === 'recap' && q.state === 'pending')) {
        s.queue.push({ id: newQueueId(), sessionId: s.session, kind: 'recap', state: 'pending', createdAt: Date.now(), ...(typeof s.away.since === 'number' ? { awaySince: s.away.since } : {}) });
      }
      s.away = { since: null, events: 0 };
      queued = true;
    });
    if (queued) void pumpSuper(contextRoot, superId);
    sendJson(res, 200, { queued });
  },
  fresh: async (_req, res, contextRoot, _body, superId) => {
    // The owner's "New session": ONE solo `[super fresh]` turn in which the super writes its
    // handoff file; its pane then rotates into a fresh session on the same stage (inbox.ts,
    // agent-chat.ts, super/fresh-session.ts). Children, pool, cards and queue stay.
    let current = await readSuperState(contextRoot, superId, superSanitizeOpts());
    const session = current.session;
    if (!current.enabled || !session || !findLiveChat(session)) {
      sendError(res, 409, 'off', 'the Super Agent is not running here');
      return;
    }
    if (isRotating(session)) {
      sendError(res, 409, 'rotating', 'a fresh session is already opening');
      return;
    }
    // A leftover from before a restart frees the button; one still on its way refuses a second.
    current = await sweepOrphanFresh(superKey(contextRoot, superId), current);
    if (freshInFlight(superKey(contextRoot, superId), current)) {
      sendError(res, 409, 'rotating', 'a fresh session is already on its way');
      return;
    }
    let queued = false;
    await writeSuper(contextRoot, superId, (s) => {
      if (!s.enabled || s.session !== session || s.queue.some((q) => q.kind === 'fresh' && q.state === 'pending')) return;
      s.queue.push({ id: newQueueId(), sessionId: session, kind: 'fresh', state: 'pending', createdAt: Date.now() });
      queued = true;
    });
    if (queued) void pumpSuper(contextRoot, superId);
    // The owner's New session is a main Super session entry: due migration work gets its event.
    if (queued && superId === 'main') void checkMigrationDue(contextRoot);
    sendJson(res, 200, { queued });
  },
};

/**
 * Which super an owner route acts on (plan-r10 1, lane R's `?superId=m%3A<slug>`): absent = main,
 * exactly as before; malformed 400; a member this project has no manifest of 404. A request that
 * carries a window token is an agent's, never the owner's window: 403. Sends the refusal; null = refused.
 */
export function ownerSuperId(req: IncomingMessage, res: ServerResponse, contextRoot: string): SuperId | null {
  if (req.headers[WINDOW_TOKEN_HEADER] !== undefined) { sendError(res, 403, 'forbidden', 'An agent\'s window token never reaches the owner\'s Super routes.'); return null; }
  let raw: string | null = null;
  try { raw = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('superId'); } catch { raw = null; }
  const id = parseSuperId(raw ?? undefined);
  if (id === null) { sendError(res, 400, 'invalid_super', 'superId is `main` or `m:<member slug>`'); return null; }
  const slug = memberOfSuperId(id);
  if (slug && !memberKnown(contextRoot, slug)) { sendError(res, 404, 'unknown_member', `no AI Team member "${slug}" in this project`); return null; }
  return id;
}

/**
 * G5 (plan ekip-penceresi-v2 C5): a GLOBAL member turned off stops its member Super in EVERY root
 * that holds a record for it: each registered project and the Global team's home. Off in one
 * project = off everywhere, as the manifest already says. Never throws; each root is its own try.
 */
export async function stopGlobalMemberEverywhere(slug: string, home?: string): Promise<string[]> {
  const { listVaults } = await import('../../lib/vaults.js');
  const { globalTeamContextRoot } = await import('../../lib/global-team/home.js');
  const { listMemberSupers } = await import('../../lib/super/store.js');
  const roots = new Set<string>([...listVaults(home).map((v) => join(v.path, '_dream_context')), globalTeamContextRoot(home)]);
  const stopped: string[] = [];
  for (const root of roots) {
    try {
      if (!existsSync(root)) continue;
      if (!(await listMemberSupers(root)).includes(slug)) continue;
      await stopMemberSuper(root, slug);
      stopped.push(root);
    } catch (err) { console.warn(`[super] ${slug}: its Super in ${root} did not stop: ${(err as Error).message}`); }
  }
  return stopped;
}

/**
 * A member's Super off (the owner's switch, or `POST /api/agents/:slug/enabled` false): its record
 * says so; main hears ONCE per open request that it waits, undelivered (its card then reads failed:
 * turned off); its live chat AND its live children stop; its in-memory keys die, but its index
 * entry stays (`enabled: false`), so a respawn of one of its children is still its crew.
 */
export async function stopMemberSuper(contextRoot: string, slug: string): Promise<SuperState> {
  const id = superIdOfMember(slug);
  // Its owner's hand marks go with it (owner-marks.ts), as main's in `disableSuper`.
  const state = await writeSuper(contextRoot, id, (s) => { s.enabled = false; delete s.ownerMarks; });
  await noteMemberOff(contextRoot, slug, state);
  const live = [...(state.session ? [state.session] : []), ...Object.keys(state.children).filter((sid) => state.children[sid].endedAt === undefined)];
  for (const sid of live) {
    try { findLiveChat(sid)?.closeMirrors?.(); } catch { /* best-effort */ }
    // The same stop every other path uses (the process group, the transcript stays resumable).
    await stopLiveChat(sid).catch(() => false);
  }
  retireMemberSuper(contextRoot, slug, { keepIndex: true });
  return state;
}

function ownerRoute(verb: SuperOwnerVerb) {
  return async (req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> => {
    if (!requireSuperOwner(req, res)) return;
    const superId = ownerSuperId(req, res, contextRoot);
    if (!superId) return;
    const body = (await parseJsonBody(req)) ?? {};
    ensureTidy(contextRoot, TIDY_IO);
    try {
      await SUPER_OWNER_HANDLERS[verb](req, res, contextRoot, body as Record<string, unknown>, superId);
    } catch (err) {
      if (!res.headersSent) storeRefusal(res, err);
    }
  };
}

/** The HTTP status an owner answer's refusal is sent with. */
function answerStatus(r: Extract<OwnerAnswerResult, { ok: false }>): number {
  return r.error === 'owner_page_only' ? 403 : r.error === 'already_answered' ? 409 : r.error === 'not_found' ? 404
    : r.error === 'no_window' || r.error === 'not_offered' || r.error === 'changed' ? 409 : 400;
}

/**
 * POST /api/super/owner-answer (uye-bildirim K5, G4): the owner answers ONE item from his bar or
 * the Super chat card, in place. Every kind, but only from the app's own page with the shell's
 * owner key (`fromOwnerPage`): a plain browser on this Mac gets the refusal line and falls back to
 * Open. Any grant is built from the STORED item (`answerOwnerItem`), never from this body.
 */
export async function handleSuperOwnerAnswer(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!requireSuperOwner(req, res)) return;
  if (!fromOwnerPage(req)) {
    sendJson(res, 403, { ok: false, error: 'owner_page_only', message: ownerRefusalMessage(req, 'Only the app\'s own window can answer this; open the item there.') });
    return;
  }
  const b = (await parseJsonBody(req)) ?? {};
  const via = b.via === 'bar' || b.via === 'chat' || b.via === 'member-chat' ? b.via : 'bar';
  // What the surface drew, compared with what would run (answerOwnerItem): only two strings pass.
  const sh = b.shown && typeof b.shown === 'object' ? b.shown as Record<string, unknown> : null;
  const shown = sh && typeof sh.tool === 'string' && typeof sh.input === 'string' && sh.tool.length <= 200 && sh.input.length <= 64 * 1024 ? { tool: sh.tool, input: sh.input } : undefined;
  const body: OwnerAnswerRequest = {
    record: typeof b.record === 'string' ? b.record : '', item: typeof b.item === 'string' ? b.item : '', answer: b.answer as OwnerAnswerRequest['answer'], via,
    ...(shown ? { shown } : {}),
  };
  let r: OwnerAnswerResult;
  try { r = await answerOwnerItem(contextRoot, body); } catch (err) {
    if (!res.headersSent) storeRefusal(res, err);
    return;
  }
  if (r.ok) { sendJson(res, 200, r); return; }
  sendJson(res, answerStatus(r), r);
}

export const handleSuperEnable = ownerRoute('enable');
export const handleSuperDisable = ownerRoute('disable');
export const handleSuperLayout = ownerRoute('layout');
export const handleSuperActivity = ownerRoute('activity');
export const handleSuperRecap = ownerRoute('recap');
export const handleSuperEnd = ownerRoute('end');
export const handleSuperFresh = ownerRoute('fresh');
export const handleSuperSeen = ownerRoute('seen');
export const handleSuperPad = ownerRoute('pad');
export const handleSuperPadAdd = ownerRoute('pad-add');
export const handleSuperLater = ownerRoute('later');
export const handleSuperPadRemove = ownerRoute('pad-remove');

/**
 * GET /api/super/agenda-day?date=YYYY-MM-DD (C4): one day of the agenda. "Done that day" is the
 * one read rule (pad-archive.ts `agendaDoneOn`); "Started that day, still open" is the live pad's
 * open lines born that day. The Super is resolved as the pad routes resolve it.
 */
export async function handleSuperAgendaDay(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!requireSuperOwner(req, res)) return;
  const superId = ownerSuperId(req, res, contextRoot);
  if (!superId) return;
  const date = new URL(req.url ?? '/', 'http://x').searchParams.get('date');
  if (!okDay(date)) { sendError(res, 400, 'invalid_date', 'date is a day, YYYY-MM-DD'); return; }
  try {
    const state = await readSuperState(contextRoot, superId, superSanitizeOpts());
    const pad = state.pad ?? [];
    const done = await agendaDoneOn(contextRoot, superId, date, pad);
    const open = pad.filter((p) => p.section !== 'done' && localDay(p.bornAt ?? p.at) === date);
    sendJson(res, 200, { date, done, open });
  } catch (err) { storeRefusal(res, err); }
}
/** GET /api/super/agenda-days: the days that have a file, newest first (the agenda's search). */
export async function handleSuperAgendaDays(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!requireSuperOwner(req, res)) return;
  const superId = ownerSuperId(req, res, contextRoot);
  if (!superId) return;
  try { sendJson(res, 200, { days: await agendaDays(contextRoot, superId) }); } catch (err) { storeRefusal(res, err); }
}
export const handleSuperOpen = ownerRoute('open');
export const handleSuperMember = ownerRoute('member');
export const handleSuperOwedDrop = ownerRoute('owed');

// ─── The first read (plan ilk-acilis C15) ─────────────────────────────────────────

/** Why a first read did not start, as the window says it (C17). */
export type FirstReadRefusal = 'not_eligible' | 'claude_not_ready' | 'super_off' | 'limited' | 'cap_full' | 'in_flight' | 'no_window' | 'failed' | 'not_isolated';

/** The 1 h ceiling past which a usage reading is too old to refuse on. */
const USAGE_READ_CEILING_MS = 60 * 60_000;

/** Pure: is the account limited now? Any fresh window at 100% or more that has not reset, or one
 *  the CLI reports locked. No reading (or a stale one) = not limited. */
export function usageLimitedNow(u: Pick<UsageLimitsResponse, 'limits' | 'fetchedAtMs'>, now: number): boolean {
  if (u.fetchedAtMs === null || now - u.fetchedAtMs > USAGE_READ_CEILING_MS) return false;
  return u.limits.some((l) => l.resetsAt > now && (l.percent >= 100 || !!l.lockedReason));
}

/** The world the first-read route reads, injectable for tests. */
export interface FirstReadDeps {
  eligible: (root: string) => boolean;
  claudeReady: () => Promise<boolean>;
  usage: () => Pick<UsageLimitsResponse, 'limits' | 'fetchedAtMs'>;
  now: () => number;
  /** Can the read run isolated here (the app's plugin, no link inside the brain)? */
  isolated: (root: string) => boolean;
  /** How long a landing start waits for the Super's chat to come up, and how often it looks. */
  landingWaitMs: number;
  landingPollMs: number;
}

const defaultFirstReadDeps: FirstReadDeps = {
  eligible: (root) => firstReadEligible(root),
  claudeReady: async () => {
    const picked = pickedAgents();
    if (picked && !picked.includes('claude')) return false;
    const report = await getReadiness(serverProbeContext('desktop'));
    return serverCanStartClaude(report);
  },
  usage: () => readUsageLimits(resolveConfigDir(null)),
  now: Date.now,
  isolated: (root) => firstReadPluginDir() !== null && !brainHasLink(root),
  // Under the window's own request deadline (25 s), with room for the delegate's answer.
  landingWaitMs: 12_000,
  landingPollMs: 500,
};
let firstReadDeps: FirstReadDeps = defaultFirstReadDeps;
/** Tests only. */
export function setFirstReadDepsForTests(d: Partial<FirstReadDeps> | null): void {
  firstReadDeps = d ? { ...defaultFirstReadDeps, ...d } : defaultFirstReadDeps;
}

/** The lock's length (C15 step 2): the whole window a late start may still land in. */
function firstReadLockMs(): number {
  return delegateAnswerMs + delegateLateMs + 2 * delegateGraceMs;
}

/** The project's name as the card says it. */
function projectTitle(root: string): string {
  return basename(root).slice(0, 60) || 'this project';
}

/** Owner window + the shell's key: a no-Origin `curl` passes the window check, never the key. */
function requireFirstReadOwner(req: IncomingMessage, res: ServerResponse): boolean {
  if (!requireSuperOwner(req, res)) return false;
  if (!hasOwnerKey(req)) {
    sendJson(res, 403, { ok: false, error: 'owner_page_only', message: 'Only the app\'s own window can do this.' });
    return false;
  }
  return true;
}

/**
 * GET /api/super/first-read: `{ pending }` only (is the offer up for this project?), never the
 * marker's path. POST: start the read (C15), from the Start reading click or the onboarding
 * landing's one start; the only body field read is `trigger: "landing"`. Main's Super only;
 * vault-scoped.
 */
export async function handleSuperFirstReadGet(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!requireFirstReadOwner(req, res)) return;
  const root = dirname(contextRoot);
  let pending = false;
  try { pending = firstReadDeps.eligible(root); } catch { pending = false; }
  // `starting`: a start is in flight (the lock), its child not recorded yet. A window that
  // showed "Reading started" for a pending start falls back to the offer only when neither a
  // claim nor a start in flight remains (review r1: a late start that never opened).
  sendJson(res, 200, { pending, starting: firstReadLockHeld(contextRoot) });
}

export async function handleSuperFirstReadPost(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!requireFirstReadOwner(req, res)) return;
  // `trigger: "landing"` (Next work K4): the onboarding landing's one start, the same route and
  // checks as the click; it only waits for the Super's chat, which the landing has just started.
  // Any other value, or none, is the click.
  let body: Record<string, unknown> = {};
  try { body = ((await parseJsonBody(req)) ?? {}) as Record<string, unknown>; } catch { body = {}; }
  const r = await startFirstRead(contextRoot, body.trigger === 'landing' ? 'landing' : 'click');
  sendJson(res, r.ok ? 200 : 409, r);
}

export type FirstReadStart =
  | { ok: true; child?: string; pending?: true }
  | { ok: false; error: FirstReadRefusal; message: string };

const FIRST_READ_WORDS: Record<FirstReadRefusal, string> = {
  not_eligible: 'This project is not offered a first read.',
  claude_not_ready: 'Claude is not ready on this Mac yet.',
  super_off: 'The Super Agent is not running in this project yet.',
  limited: 'Your plan\'s usage limit is reached for now.',
  cap_full: 'Too many jobs are running right now.',
  in_flight: 'A first read is already running.',
  no_window: 'The app window did not open the reading.',
  failed: 'The reading could not start.',
  not_isolated: 'The reading cannot run apart from this folder\'s own settings here.',
};

const refusal = (error: FirstReadRefusal): FirstReadStart => ({ ok: false, error, message: FIRST_READ_WORDS[error] });

/** C15, in order: every refusal writes nothing; the claim is written where the start is recorded. */
export async function startFirstRead(contextRoot: string, trigger: 'click' | 'landing' = 'click'): Promise<FirstReadStart> {
  const root = dirname(contextRoot);
  const d = firstReadDeps;
  // 1. Refusals, each writing nothing.
  let eligible = false;
  try { eligible = d.eligible(root); } catch { eligible = false; }
  if (!eligible) return refusal('not_eligible');
  // Every first read runs isolated (N1); one that cannot does not start, and the offer stays.
  let isolated = false;
  try { isolated = d.isolated(root); } catch { isolated = false; }
  if (!isolated) return refusal('not_isolated');
  if (!(await d.claudeReady().catch(() => false))) return refusal('claude_not_ready');
  // The Super's chat token is minted by its spawn, after the landing's quiet hand-over resolved:
  // a landing start waits for it (bounded); a click finds it there.
  const superUp = async (): Promise<{ state: SuperState; token: string; who: NonNullable<ReturnType<typeof identityOf>> } | null> => {
    let st: SuperState;
    try { st = await readSuperState(contextRoot, 'main', superSanitizeOpts()); } catch { return null; }
    const tk = st.enabled && st.session ? superTokenOfSession(st.session) : null;
    const id = tk ? identityOf(tk) : null;
    return tk && id ? { state: st, token: tk, who: id } : null;
  };
  let up = await superUp();
  for (const until = d.now() + (trigger === 'landing' ? d.landingWaitMs : 0); !up && d.now() < until;) {
    await new Promise((r) => setTimeout(r, d.landingPollMs));
    up = await superUp();
  }
  if (!up) return refusal('super_off');
  const { state, token, who } = up;
  if (usageLimitedNow(d.usage(), d.now())) return refusal('limited');
  const live = Object.values(state.children).some((ch) => ch.firstRead === true && ch.endedAt === undefined && ch.row !== 'done' && ch.row !== 'gone' && ch.row !== 'stuck');
  if (live || firstReadLockHeld(contextRoot)) return refusal('in_flight');
  // 2. The in-process lock.
  if (!takeFirstReadLock(contextRoot, firstReadLockMs())) return refusal('in_flight');
  appendOpenLog('first_read_start', { trigger });
  // 3. The delegate core, captured (no HTTP reply of its own), never pooled.
  let status = 0;
  let json: Record<string, unknown> = {};
  const sink = {
    writeHead: (s: number) => { status = s; return sink; },
    setHeader: () => sink,
    setTimeout: () => sink,
    end: (b?: string) => { try { json = JSON.parse(b ?? '{}') as Record<string, unknown>; } catch { json = {}; } },
    headersSent: false,
  } as unknown as ServerResponse;
  const title = `Reading ${projectTitle(root)}`;
  const job: Job = { prompt: FIRST_READ_PROMPT, title, brief: title, mode: 'basic', model: 'opus', effort: 'medium', mcp: [] };
  let recorded = false;
  const extra: DelegateExtra = {
    noPool: true,
    firstRead: true,
    onRecorded: (sid, startError) => {
      recorded = true;
      // 4. The claim, once, only for a child that started; the marker's pending goes with it.
      if (!startError) {
        try { writeFirstReadClaim(root, sid); } catch (err) { console.warn(`[super] first read ${sid}: the claim was not written: ${(err as Error).message}`); }
        clearPending(root);
      }
      releaseFirstReadLock(contextRoot);
    },
    onLateEmpty: () => releaseFirstReadLock(contextRoot),
  };
  try {
    await delegateJob({ token, who, superId: 'main', state }, sink, contextRoot, job, undefined, undefined, undefined, undefined, undefined, undefined, extra);
  } catch {
    releaseFirstReadLock(contextRoot);
    return refusal('failed');
  }
  if (status === 200 && json.ok === true) {
    const result = (json.result ?? {}) as Record<string, unknown>;
    if (result.pending === true) return { ok: true, pending: true };
    const child = typeof result.sessionId === 'string' ? result.sessionId : undefined;
    if (result.started === false) return refusal('failed');
    return { ok: true, ...(child ? { child } : {}) };
  }
  const error = typeof json.error === 'string' ? json.error : '';
  // 5. Every other outcome writes nothing and releases the lock; an unconfirmed start keeps it
  //    until it expires (a child that lands late still writes the claim through step 4).
  if (error !== 'delegate_unconfirmed' && !recorded) releaseFirstReadLock(contextRoot);
  if (error === 'held' || error === 'pool_full') return refusal('cap_full');
  if (error === 'no_window' || error === 'delegate_unconfirmed') return refusal('no_window');
  return refusal('failed');
}

/**
 * The server's own resume of a child whose process ended while its own background work ran
 * (owner 2026-11-23: three children ended mid-job overnight, their work died with them, and the
 * owner heard each as `gone`). The same checks as `super resume` (a live process, its transcript,
 * the worktree's one live session, the live-children cap), the same start (the window, or the
 * server itself when no window is there). False = not reopened: the Super hears a `gone` that
 * says the work was cut (inbox CUT_LINE), never a result.
 */
export async function resumeCutChild(key: string, child: string): Promise<boolean> {
  // Main's children only: a member's child's arrival is watched on main's record (expectChild),
  // so a reopen that never came would leave its row working for good. It gets `gone background=cut`.
  return (await reopenRecordedChild(key, child, { members: false })) === 'ok';
}

/**
 * The server's own reopen of a child that a usage limit stopped, at its reset (resume-record.ts,
 * server/resume-waker.ts): the same checks and start as {@link resumeCutChild}, for a member's
 * Super's child too. `ok` = live or coming up (its pane re-arms from the record and continues);
 * `retry` = not now (the cap, a busy worktree, the phone, a start that failed); `drop` = never
 * (ended, the owner's own chat, gone from the record, no conversation, the Super off).
 */
export function resumeChildAtReset(key: string, child: string): Promise<'ok' | 'retry' | 'drop'> {
  return reopenRecordedChild(key, child, { members: true });
}

/**
 * THE reopen of a recorded child's conversation (`super resume` and the server's own reopens):
 * the window's `resume` command, else the server's own start without a window.
 *
 * Field 2026-12-04: `super resume` on two headless children answered `no_window` ("the window
 * could not reopen the child") while the app was open. Its window was HIDDEN: WebKit suspends the
 * page, the frame is written (`sent: true`) and read minutes later, and only a window with NO
 * socket (`sent: false`) fell back to the server's start. Like a delegate (`quick`), a resume the
 * server can start itself now waits a few seconds for the window, then starts it; the frame
 * carries a deadline, so a window that wakes past it opens nothing (`expired`).
 * A `--tool` child rides only on the window's spawn: it keeps the long wait.
 */
async function reopenChild(token: string | null, o: {
  root: string; superId: SuperId; child: string; mode: string; model?: string; effort?: string; brief: string; mcp: string[]; tool?: string; sleep?: boolean;
}): Promise<WindowResult> {
  const quick = delegateQuickOn && !o.tool;
  const answerMs = Math.min(delegateQuickMs, delegateAnswerMs);
  const sentAt = Date.now();
  const r: WindowResult = token
    ? await sendSuperCommand(token, 'resume', {
      child: o.child, mode: o.mode, model: o.model ?? '', effort: o.effort ?? '', title: o.brief,
      ...(quick ? { deadline: sentAt + answerMs } : {}),
    }, quick ? { timeoutMs: answerMs + Math.min(delegateQuickGraceMs, delegateGraceMs) } : {})
    : { ok: false, error: 'no_window', sent: false };
  if (r.ok) return r;
  // No window at all (plan sirket-yavaslik D12), or one asleep past the quick wait.
  const noWindow = r.error === 'no_window' && r.sent === false && (!token || windowGone(token));
  const asleep = quick && ((r.error === 'no_window' && r.sent === true) || r.error === 'expired');
  if (!noWindow && !asleep) return r;
  // The window began reopening it just before its deadline: that process is the child.
  if (isLiveChat(o.child)) return { ok: true, result: undefined };
  const h = await startChildHeadless({ contextRoot: o.root, resumeId: o.child, mode: o.mode, model: o.model, effort: o.effort, mcp: o.mcp, tool: o.tool, member: memberOfSuperId(o.superId), sleep: o.sleep === true });
  appendOpenLog('resume_headless', { superId: o.superId, child: o.child.slice(0, 8), waitedMs: Date.now() - sentAt, window: r.error, sent: r.sent ?? null, ok: h.ok, ...(h.ok ? {} : { why: h.why }) });
  return h.ok ? { ok: true, result: undefined } : r;
}

async function reopenRecordedChild(key: string, child: string, opts: { members: boolean }): Promise<'ok' | 'retry' | 'drop'> {
  if (isLiveChat(child)) return 'ok';
  const { root, superId } = parseSuperKey(key);
  if (superId !== 'main' && !opts.members) return 'drop';
  const state = await readSuperState(root, superId, superSanitizeOpts()).catch(() => null);
  if (!state) return 'retry';
  const ch = state.children[child];
  // The owner's own chat (adopted) is never reopened by the server: his "Stop" rule holds.
  if (!state.enabled || !ch || ch.endedAt !== undefined || ch.adopted) return 'drop';
  if (!liveTranscriptPath(root, child)) return 'drop';
  if (phoneHeld(child)) return 'retry';
  if ((ch.worktree || ch.branch) && liveChildInWorktree(state, { path: ch.worktree, branch: ch.branch }, child)) return 'retry';
  const live = (await readVaultLive(root).catch(() => 0)) + vaultDelegating(root) + vaultStarting(root);
  if (!delegationAllowed(state, Date.now(), live).ok) return 'retry';
  const token = state.session ? superTokenOfSession(state.session) : null;
  const mode = ch.mode ?? 'basic';
  noteResuming(child, true);
  try {
    const r = await reopenChild(token, { root, superId, child, mode, model: ch.model, effort: ch.effort, brief: ch.brief, mcp: ch.mcp ?? [], tool: ch.tool, sleep: ch.sleep === true });
    if (!r.ok) return 'retry';
    if (superId === 'main' && !isLiveChat(child)) expectChild(root, child);
    return 'ok';
  } catch {
    return 'retry';
  } finally {
    noteResuming(child, false);
  }
}
setCutChildResumer(resumeCutChild);
setBootChildReopener(resumeChildAtReset);

/**
 * POST /api/super/browser (super-sag-panel C6, G1): the owner drives the Super panel's browser.
 * Only the app's own window (`fromOwnerPage`), before anything in the body is read; the project is
 * the request's own, never a body field. Its own route, never under `/api/super/v/:verb`, so no
 * agent token reaches it. Input bodies are never logged or echoed.
 */
export async function handleSuperBrowser(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string): Promise<void> {
  if (!fromOwnerPage(req)) {
    sendJson(res, 403, { ok: false, error: 'owner_page_only', message: ownerRefusalMessage(req, 'Only the app\'s own window can use this browser.') });
    return;
  }
  const body = ((await parseJsonBody(req)) ?? {}) as Record<string, unknown>;
  const r = await panelBrowserOp(dirname(contextRoot), body);
  sendJson(res, r.status, r.body);
}
