import { syncRoutineNeeds } from '../../lib/super/inbox.js';
import { isCodexAccountId } from '../../lib/t3-bridge/accounts.js';
import { telegramHub } from '../telegram/hub.js';
import { deleteRoutine } from '../member-delete.js';
import { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { sendJson, sendError, parseJsonBody } from '../middleware.js';
import { conditionFacts, sendIfConditionUnseen, shownWitness } from './condition-witness.js';
import { refuseNotOwner, sendIfNotOwner } from './owner-guard.js';
import { refuseUnlessOwnerPage } from '../owner-page.js';
import { approvalCardFacts, nextFireIso, staleApprovalBlock } from '../../lib/automations/approval-card.js';
import { approveAsOwner, rejectAsOwner } from '../automation-decision.js';
import { foreignOwner, ownerLabel } from '../../lib/agents/owner.js';
import { globalAgentExists, isGlobalAgentHere } from '../../lib/agents/scope.js';
import { memberCallState } from '../../lib/agents/team-roster.js';
import {
  getAutomation,
  listAutomations,
  readAutomationCache,
  readPattern,
  setAutomationEnabled,
  deriveFlowFromManifest,
  flowForDisplay,
  createAutomation,
  updateAutomation,
  type UpdateAutomationInput,
  checkReviewPatch,
  removeAutomation,
  writeFlowSection,
  automationPhotosDir,
  photoRelPathFor,
  resolveAutomationPhoto,
  resolveMemberPhoto,
  cadenceLabel,
  isSafeAutomationSlug,
  automationPath,
  getRunTarget,
  pathOccupied,
  readManifestParts, readToolChoice, approveMadeHere } from '../../lib/automations/store.js';
import { getAgent, removeAgent } from '../../lib/agents/store.js';
import { ownerEdit } from '../../lib/agents/amendments.js';
import { agentKeyOf, readManifestFrontmatter } from '../../lib/agents/slot.js';
import { faceOf, parseFace, type AgentFace } from '../../lib/agents/figure.js';
import type { AgentIdentityPatch } from '../../lib/agents/types.js';
import { agentModelChoices, parseModelOverride } from '../../lib/agents/model-choices.js';
import { runLeavesNoSession, wouldStickToSession } from '../../lib/automations/light-run.js';
import { listRunSidecars } from '../../lib/automations/store.js';
import type { AppRunBrief } from '../../lib/apps/brief.js';
import { resolveRunSession, readSessionDigest } from '../../lib/automations/session.js';
import { foreignRunEvidence, readAutomationSession } from '../../lib/automations/session-registry.js';
import { describePendingChange, type PendingChangeInfo } from '../../lib/agents/pending-change.js';
import { scheduleTwins } from '../../lib/super/schedule-job.js';
import { SCHEDULE_SLUG_PREFIX } from '../../lib/super/schedule-limit.js';
import {
  approvalFields,
  changedApprovalFields,
  approvedTarget, checkApproval, getApproval,
  renderApprovalReview,
  approveAutomation,
  ConditionNeedsWitness,
  conditionNeedsWitness,
  manifestHash,
  listRegisteredProjects,
  registerProject,
  revokeApproval,
  readDispatcherHeartbeat,
} from '../../lib/automations/registry.js';
import {
  inspectDispatcher,
  installDispatcher,
  uninstallDispatcher,
  type InstallCheck,
} from '../../lib/automations/launchd.js';
import {
  buildNotifierApp,
  inspectNotifier,
  notifyViaBundle,
  removeNotifierApp,
  NOTIFY_SOUND_OK,
} from '../../lib/automations/notifier.js';
import { formatSchedule, nextFire } from '../../lib/automations/schedule.js';
import { sniffImageType, EXT_BY_IMAGE_TYPE } from '../../lib/image-sniff.js';
import { photoVersion, photoVersionOf } from '../../lib/agents/photo-version.js';
import { imagePreview, previewSizeFor } from '../image-preview.js';
import { MAX_PHOTO_BYTES, storeAgentPhoto, type ReceivedPhoto } from '../../lib/agents/photo.js';
export { storeAgentPhoto };
export type { ReceivedPhoto };
import { allPendingQuestions, claimQuestion, pendingQuestion, pendingQuestionOfRun, settleApprovalQuestions } from '../../lib/automations/hitl.js';
import { approvalQuestionTarget, resumeWithAnswer } from '../../lib/automations/verdict.js';
import { queuedFire, type QueuedFire } from '../../lib/automations/queue.js';
import { ackAttention, attentionRuns, attentionWatermark } from '../../lib/automations/attention.js';
import { buildFeed, readRunAnswer, threadReplies, threadRootId } from '../../lib/automations/feed.js';
import {
  announceTurn, appendThreadEntry, listThreadRuns, markThreadRead, newThreadEntryId, readThread, threadUnread,
} from '../../lib/automations/threads.js';
import { latestBoundSession, sessionForRun } from '../../lib/automations/session-registry.js';
import { offerableSession, phoneRunItems } from '../../lib/automations/run-chat.js';
import { isPhoneSocket } from '../phone-origin.js';
import { MAX_LIVE_CHILDREN } from '../../lib/super/types.js';
import { noteTeamFollowUp } from '../../lib/super/team.js';
import { findTranscriptBySessionId } from '../../lib/transcript-locate.js';
import { resolveWhiteboardPath } from '../../lib/whiteboards/store.js';
import { isValidWhiteboardSlug } from '../../lib/whiteboards/validate.js';
import { noteMacOwnerInput } from '../mac-owner.js';
import { expandBoardRefs } from '../../lib/whiteboards/board-refs.js';
import {
  startAutomationJob, currentAutomationJob, runningAutomationJobs,
  startAutomationReplyJob, currentReplyJob, reconcileReplyThreads,
  agentActivity,
  agentActivities,
  freshFireAt,
  liveTurnCount,
  runIsActive,
} from '../automation-job.js';

/** The feed's hard ceiling. A channel is read from the bottom: a window past
 *  this is scrollback nobody reaches, and the poll that refreshes it every
 *  few seconds pays for every message it carries. */
const FEED_MAX_MESSAGES = 200;
/** What an App's one line to an agent may carry. His own words have `OWNER_TEXT_MAX_CHARS`. */
const SAY_MAX_CHARS = 2000;
import {
  AutomationError,
  AUTOMATION_MODES,
  DEFAULT_AGENT_AUTONOMY,
  EFFORT_LEVELS,
  MAX_TIMEOUT_MINUTES,
  WEEKDAYS,
  type AutomationCache,
  type AutomationManifest,
  type AutomationMode,
  type AutomationQuestion,
  type EffortLevel,
  type FlowGraph,
  type RunKind,
  type ScheduleSlot,
  type SpawnModelOverride,
  type ThreadEntry,
  type Weekday,
  OWNER_TEXT_MAX_CHARS,
  postOf,
} from '../../lib/automations/types.js';
import { fromOwnerPage } from './assistant.js';

/** Does `slug` name a board that exists in this brain? Only through
 *  `resolveWhiteboardPath`, which refuses an invalid slug, a symlink and an
 *  escaping path; any refusal is "no". */
function boardExists(contextRoot: string, slug: string): boolean {
  if (!isValidWhiteboardSlug(slug)) return false;
  try {
    resolveWhiteboardPath(contextRoot, slug);
    return true;
  } catch {
    return false;
  }
}

/**
 * The `board` a say or reply names. Absent, null or empty ⇒ no board. Present ⇒ it must
 * be a board that exists here; `undefined` means it does not, and the caller answers
 * `400 bad_board`. It is passed on, never trusted: the runner decides what a turn may see
 * of it (a home agent always gets its own board, whatever this says).
 */
function readBoard(contextRoot: string, v: unknown): string | null | undefined {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') return undefined;
  const board = v.trim();
  return boardExists(contextRoot, board) ? board : undefined;
}

/** What a human reads back for a message carrying `dcref:wb/…` tokens: each one as
 *  `[title]`. The thread stores this; the run re-expands the raw text fresh. */
function displayText(contextRoot: string, text: string): string {
  const shown = expandBoardRefs(contextRoot, text, randomBytes(3).toString('hex')).display;
  // Titles can make it longer than what he typed: past the ceiling his own text is kept instead.
  return shown.length > OWNER_TEXT_MAX_CHARS ? text : shown;
}

/**
 * `/api/automations*` — the dashboard's read + "run now" + approve surface
 * over the same store/registry/runner engine the CLI uses, so behaviour never
 * drifts between CLI and UI (mirrors `routes/lab.ts`).
 *
 * Security is INHERITED from `index.ts`, never re-implemented here: the
 * network-auth gate for non-loopback binds, CORS preflight, and the CSRF block
 * on cross-site state-changing requests all run before a request reaches any
 * handler in this file.
 *
 * `handleAutomationsRunNow` accepts NO body at all — it never even reads the
 * request stream. The slug names an already-approved-or-not local manifest;
 * approval, the sleep-lock deferral, and the orphan guard are enforced INSIDE
 * `runAutomation` (via `startAutomationJob`). There is no path here, or
 * anywhere in the runner, that executes a prompt supplied over HTTP.
 */

interface AutomationSummary {
  slug: string;
  title: string;
  /** The agent this target runs as (its own slug for an unsplit file or an agent's call target). */
  agent: string;
  /** That agent's display name. */
  agentTitle: string;
  /** The automation's `## Job` — what it asks of its agent on top of the agent's prompt. */
  job: string;
  /** `'agent'` for an agent's own call target, which this list still carries (threads, run
   *  history); the Automations page shows only `'automation'` rows. */
  runKind: RunKind;
  /** See `AutomationMode` — `'call'` agents show no pause switch and are never
   *  fired by the dispatcher. */
  mode: AutomationMode;
  /** True when this agent has a photo that actually resolves and exists RIGHT
   *  NOW (`resolveAutomationPhoto`), not merely a `photo` string in its
   *  frontmatter. The card renders initials when this is false, so the manifest
   *  never gets to promise a picture the photo route would then refuse. The raw
   *  path is deliberately NOT on the wire: the client fetches the bytes from
   *  `GET /api/automations/:slug/photo` and has no use for a filesystem path. */
  hasPhoto: boolean;
  /** That photo's version (`photoVersion`), for the address the face asks; null without one. */
  photoVersion: string | null;
  enabled: boolean;
  schedule: AutomationManifest['schedule'];
  scheduleLabel: string;
  /** Which slot is broken, when the manifest's schedule does not parse. */
  scheduleError: string | null;
  /** The earliest upcoming fire across every slot (ISO), or null when the
   *  agent is on-call, paused, or has no valid schedule. */
  nextFireAt: string | null;
  /** What this agent DOES, in the owner's own words — its `## Prompt`, capped.
   *  The dialog writes the prompt from the plain-language description, so the
   *  prompt IS the description and there is no second field to drift from it. */
  description: string;
  /** `scheduleLabel` for a scheduled agent, 'When you call it' for an on-call
   *  one. One server-side string so the card, the profile popover and the CLI
   *  can never word an agent's cadence differently. */
  cadenceLabel: string;
  /** Its figure: the face stamped on its file, else the bare hash of its slug. */
  face: AgentFace;
  model: string | null;
  /** On the summary (not only the detail) because the Edit dialog prefills
   *  from the LIST — opening it must not have to fetch the manifest first, or
   *  the form flashes a default effort the owner never chose. */
  effort: AutomationManifest['effort'];
  /** Which tool it runs on, and the Codex account it is pinned to (null = chosen per run). */
  tool: string;
  account: string | null;
  timeoutMinutes: number;
  catchupHours: number;
  approved: boolean;
  approvalReason: string | null;
  /** Approved, running on its last approved text, while a newer version waits for the owner's card. */
  changeWaits: boolean;
  /** What waits, said by name (onay-paneli D8): only while a change waits, never for a
   *  teammate's read-only routine. */
  pendingChange: PendingChangeInfo | null;
  /** Copies of one Super schedule's job (onay-paneli C2): the first slug of the group, sorted;
   *  null for a routine with no copy. */
  twinGroup: string | null;
  cache: AutomationCacheSummary | null;
  review: AutomationManifest['review'];
  /** The agent's home board, or null. Approval-hashed; on the summary so the
   *  Agents page and a board's cards can tell a board agent apart without a
   *  second fetch. */
  whiteboard: string | null;
  /** The question holding this automation, if any (either an unanswered
   *  approval-diff ask or an in-flow HITL stop) — the board badges off this.
   *  Repointed from the retired review-card store to `hitl.ts`'s question
   *  store; the field is named for what it now holds. */
  pendingQuestion: PendingQuestionSummary | null;
}

/**
 * The open question, as a CARD needs it — not just its id.
 *
 * This used to be a bare `pendingQuestionId: string | null`, which let the
 * board badge "waiting for your verdict" and nothing else: the question's own
 * words were reachable only from `GET /automations/questions`, which only
 * `ChatPane` calls — i.e. only AFTER the run's chat is open. So the one screen
 * that told you a verdict was owed could not tell you what was being asked,
 * and the screen that could was behind the thing you were trying to reach.
 *
 * `sessionId` is the other half, and it is the field that makes "open chat"
 * work at all: the conversation to resume is the one that ASKED, which is not
 * the newest history row. A gate that refuses without spawning records
 * `sessionId: null`, and it re-records on every tick, so by the time a human
 * looks the newest rows are all session-less refusals stacked on top of the
 * run that actually holds the question.
 */
interface PendingQuestionSummary {
  id: string;
  kind: 'approval' | 'flow-hitl';
  /** The scheduled fire the asking run answered for — the honest "when" for a
   *  chat opened from this question, since the asking run may no longer be in
   *  the bounded history at all. */
  runFiredAt: string;
  /** What the run is asking, in its own words. */
  question: string;
  /** The answers offered. Empty ⇒ free text. */
  choices: string[];
  /** The conversation that asked, when it is safe to offer. Null in two cases,
   *  and the caller must not conflate them with "no question":
   *   - an `'approval'` question — that session ran read-only and is discarded
   *     whether or not it is approved (`hitl.ts` forces the field null);
   *   - a question whose session THIS machine never bound — see
   *     `summarizeQuestion`. The question is still shown; only the resume is
   *     withheld. */
  sessionId: string | null;
  createdAt: string;
}

interface AutomationCacheSummary {
  status: AutomationCache['status'];
  lastRunAt: string | null;
  lastFireAt: string | null;
  durationMs: number | null;
  error: string | null;
  outputPath: string | null;
}

function cacheSummary(cache: AutomationCache | null, approvedNow: boolean): AutomationCacheSummary | null {
  if (!cache) return null;
  // A refusal for want of the approval it has now is history, not this automation's state: the
  // card would read "blocked" and print the old error under an approved agent (owner 2026-11-01).
  const stale = staleApprovalBlock(cache, approvedNow);
  return {
    status: stale ? null : cache.status,
    lastRunAt: cache.lastRunAt,
    lastFireAt: cache.lastFireAt,
    durationMs: cache.durationMs,
    error: stale ? null : cache.error,
    outputPath: cache.outputPath,
  };
}

function summarize(projectRoot: string, contextRoot: string, m: AutomationManifest, twins?: Map<string, string>): AutomationSummary {
  // The runner's own question (`approvedTarget`): a change waiting for the owner's card leaves the
  // routine running on its last approved text, so it reads approved and says a change waits.
  const view = approvedTarget(projectRoot, m, undefined, 'run');
  const approval = view.verdict;
  // As the agents list says it (agents.ts): a waiting change, never a teammate's read-only file.
  const waiting = view.pending !== null || (!approval.approved && approval.reason === 'manifest-changed');
  const readOnly = !approval.approved && approval.reason === 'not_owner';
  const photo = resolveMemberPhoto(contextRoot, m.agent || m.slug, m.photo);
  const twinsOf = m.slug.startsWith(SCHEDULE_SLUG_PREFIX) ? (twins ?? scheduleTwins(listAutomations(contextRoot))) : null;
  return {
    slug: m.slug,
    title: m.title,
    agent: m.agent || m.slug,
    agentTitle: m.agentTitle || m.title,
    job: m.job ?? '',
    runKind: m.runKind,
    enabled: m.enabled,
    schedule: m.schedule,
    scheduleLabel: formatSchedule(m.schedule),
    scheduleError: m.scheduleError ?? null,
    // The earliest fire across every slot. Server-computed so the card and the
    // CLI's `list` can never disagree about when an agent next runs.
    // A fire still owed (its time passed, the run not done) is the next one, not tomorrow's.
    nextFireAt: nextFireIso(m, new Date(), { projectRoot }),
    mode: m.mode,
    hasPhoto: photo !== null,
    photoVersion: photoVersion(photo),
    description: m.prompt.trim().slice(0, DESCRIPTION_MAX_CHARS),
    cadenceLabel: cadenceLabel(m),
    face: faceOf(m.slug, m.path ? parseFace(readManifestFrontmatter(m.path)?.data.face) : null),
    model: m.model,
    effort: m.effort,
    tool: m.tool ?? 'claude',
    account: m.account ?? null,
    timeoutMinutes: m.timeoutMinutes,
    catchupHours: m.catchupHours,
    approved: approval.approved,
    approvalReason: approval.approved ? null : approval.reason,
    changeWaits: view.pending !== null,
    pendingChange: waiting && !readOnly ? describePendingChange(contextRoot, m, view.pending !== null) : null,
    twinGroup: twinsOf?.get(m.slug) ?? null,
    cache: cacheSummary(readAutomationCache(contextRoot, m.slug), approval.approved),
    review: m.review,
    whiteboard: m.whiteboard ?? null,
    // Live-computed from the question store, NOT from `cache.status`, for the
    // same reason `approved` is live-computed rather than read off the last
    // attempt: `cache.status` reflects the last RUN, so it still reads
    // `awaiting-review`/`awaiting-approval` after a human answers and goes
    // stale until the next tick — and it reads `ok` on the run that CREATED
    // the question, which is the state most in need of a badge.
    pendingQuestion: summarizeQuestion(pendingQuestion(contextRoot, m.slug)),
  };
}

/**
 * Trim a stored question to what a card renders + reaches. Deliberately drops
 * `answer`/`answeredAt`/`steers`/`channelRefs`: a PENDING question has none of
 * them, and shipping empty fields invites a reader to bind to them.
 *
 * `sessionId` is withheld unless THIS machine's runner bound it. A question
 * record lives inside the brain and is kept out of git only by a `.gitignore`
 * line the runner re-ensures best-effort — see `attention.ts`'s `locallyBound`
 * for the full reasoning and for why the WS resume gate does not cover this
 * source. A pulled-in question file must not hand a client a resumable
 * `bypassPermissions` uuid, so the machine-local binding is checked before the
 * field is ever put on the wire. The question itself still renders: the reader
 * should see what a teammate's automation is asking; they just get no button
 * that resumes a conversation this machine never had.
 */
function summarizeQuestion(q: AutomationQuestion | null): PendingQuestionSummary | null {
  if (!q) return null;
  return {
    id: q.id,
    kind: q.kind,
    runFiredAt: q.runFiredAt,
    question: q.question,
    choices: q.choices,
    sessionId: offerableSession(q.slug, q.sessionId),
    createdAt: q.createdAt,
  };
}

/** GET /api/automations — list every automation with its approval + cache state. */
export async function handleAutomationsList(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const projectRoot = dirname(contextRoot);
    const all = listAutomations(contextRoot);
    const twins = scheduleTwins(all);
    const automations = all.map((m) => summarize(projectRoot, contextRoot, m, twins));
    // An absolute path of this Mac stays home.
    sendJson(res, 200, { automations: isPhoneSocket(req) ? automations.map((a) => (a.cache ? { ...a, cache: { ...a.cache, outputPath: null } } : a)) : automations });
  } catch {
    sendError(res, 500, 'list_failed', 'Failed to read automations.');
  }
}

/**
 * GET /api/automations/runs — poll the project's newest "run now" job (a running one
 * first). Slots are per agent now; the per-agent view rides on the feed (`runSlots`).
 * MUST be registered before `/api/automations/:slug` — `runs` would otherwise
 * be captured as a slug.
 */
export async function handleAutomationsRunStatus(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    sendJson(res, 200, { job: currentAutomationJob(contextRoot) });
  } catch {
    sendError(res, 500, 'run_status_failed', 'Failed to read the current run job.');
  }
}

/** The run cache for a phone: its output paths are absolute paths of this Mac. */
function phoneCache(cache: ReturnType<typeof readAutomationCache>): ReturnType<typeof readAutomationCache> {
  if (!cache) return cache;
  const history = Array.isArray(cache.history) ? cache.history.map((e) => ({ ...e, outputPath: null })) : cache.history;
  return { ...cache, history, ...('outputPath' in cache ? { outputPath: null } : {}) } as typeof cache;
}

/** GET /api/automations/:slug — full manifest + approval state + cache (incl. run history). */
export async function handleAutomationsShow(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const manifest = getAutomation(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    const projectRoot = dirname(contextRoot);
    const approval = checkApproval(projectRoot, manifest, undefined, 'run');
    sendJson(res, 200, {
      automation: {
        slug: manifest.slug,
        title: manifest.title,
        enabled: manifest.enabled,
        schedule: manifest.schedule,
        scheduleLabel: formatSchedule(manifest.schedule),
        model: manifest.model,
        // `effort` belongs here for the same reason `model` does: this payload is
        // what the dashboard's full-field approval review renders, and approve MUST
        // show every APPROVAL_DIFF_FIELDS entry, never a subset — a reviewer who
        // cannot see a hashed field approves a manifest whose changed field is
        // invisible to them. Ordered between `model` and `timeoutMinutes` to mirror
        // canonicalApprovalPayload.
        effort: manifest.effort,
        timeoutMinutes: manifest.timeoutMinutes,
        catchupHours: manifest.catchupHours,
        outputDir: manifest.outputDir,
        // Hashed, so it rides here for exactly the reason `effort` does: a
        // reviewer approving from the dashboard must see every field the hash
        // covers. This one carries the most weight of any of them — it is the
        // switch that lets the run read notes it wrote itself.
        learning: manifest.learning,
        // Hashed too, and the one field on this list a reviewer is most likely
        // to be losing rather than gaining: `agent → off` on a synced manifest
        // means a human gate someone was relying on has been deleted.
        review: manifest.review,
        // Hashed, and it can carry the same loss in a different shape: deleting
        // a `hitl` node from the graph removes a human gate exactly as editing
        // `review` back to `off` does. Sent raw (null when the manifest has
        // none) — the canvas derives a display graph for that case itself, but
        // the REVIEW must show what was actually hashed, which is nothing.
        flow: manifest.flow,
        // Hashed, and LAST in APPROVAL_DIFF_FIELDS: whether this agent is confined to
        // one board. A reviewer must see a confinement appear, move or disappear.
        whiteboard: manifest.whiteboard ?? null,
        // Hashed when non-empty, and LAST in APPROVAL_DIFF_FIELDS: the automation's
        // `## Job`, what it asks of its agent on top of the agent's prompt.
        job: manifest.job,
        // Hashed when non-empty, and LAST in APPROVAL_DIFF_FIELDS: the agent's
        // `## Soul`, how it works. A reviewer approving here must see it.
        soul: manifest.soul,
        // Hashed when not `balanced`, and LAST in APPROVAL_DIFF_FIELDS: how much its agent
        // decides alone, which is the permission mode of its sessions.
        autonomy: manifest.autonomy ?? DEFAULT_AGENT_AUTONOMY,
        // Hashed when named: the review shows what a light job of it may call.
        readTools: manifest.readTools ?? [],
        // Hashed off Claude: which vendor reads the prompt.
        tool: manifest.tool ?? 'claude',
        // Hashed when set: which app's brief the run gets.
        app: manifest.app ?? '',
        // Hashed when true, LAST: `scope: board`, limited to its home board.
        boardOnly: manifest.boardOnly === true,
        // Hashed when named, LAST: the app tools a run may change things with while nobody watches.
        appTools: manifest.appTools ?? [],
        // Hashed when set, LAST (super-rutin): a turn of the Super itself, and where the result goes.
        target: manifest.target ?? '',
        reply: manifest.reply ?? '',
        // Hashed when non-empty, LAST (slack-izin-profili C5): the groups and channels the ok summary
        // is also posted to. A reviewer must see a group or channel appear.
        post: manifest.post ?? [],
        // Hashed when set, LAST (kosullu-otomasyon): the script a scheduled fire runs before any
        // agent wakes, and which verdict wakes it. The reviewer reads the whole script here.
        condition: manifest.condition ?? null,
        conditionWake: manifest.conditionWake !== false,
        conditionError: manifest.conditionError ?? null,
        prompt: manifest.prompt,
        outputInstructions: manifest.outputInstructions,
        // NOT hashed and deliberately so (it changes every run), but shown:
        // "what has this automation learned" is unanswerable from the prompt
        // alone, and an unreviewable input the operator cannot even READ would
        // be the worst of both worlds.
        pattern: readPattern(manifest),
      },
      approved: approval.approved,
      approvalReason: approval.approved ? null : approval.reason,
      // Rides the same payload the approve screen renders, for the same reason
      // every hashed field does: the reviewer must see it BEFORE consenting. A
      // shared manifest whose synced history holds runs this machine never
      // performed is already running elsewhere, and approving it here runs it
      // duplicated. null ⇒ private manifest, no evidence either way.
      foreignRuns: foreignRunEvidence(contextRoot, manifest),
      // Every hashed field as the `field: value` lines the CLI's approve prints (the same
      // renderer the agent profile's review uses): what Approve grants, in one readable block.
      review: renderApprovalReview(approvalFields(manifest)),
      // The hash of exactly what this payload rendered: Approve sends it back as `shownHash`, so a
      // condition is stamped only when the disk still holds what the owner read (C2).
      manifestHash: manifestHash(manifest),
      // The fields the one approval card names (plan-r10 1e); null when nothing waits.
      changedFields: changedApprovalFields(dirname(contextRoot), manifest),
      cache: isPhoneSocket(req) ? phoneCache(readAutomationCache(contextRoot, manifest.slug)) : readAutomationCache(contextRoot, manifest.slug),
    });
  } catch {
    sendError(res, 500, 'show_failed', 'Failed to read the automation.');
  }
}

/**
 * GET /api/automations/:slug/session[?run=N] — what the headless claude session
 * for a run actually DID: its turns, tool calls, and failures.
 *
 * Read-only, and it reads a file OUTSIDE the project root
 * (`~/.claude/projects/…`) — but never a caller-supplied path. The only input
 * is `run`, an integer index into this automation's own recorded history; the
 * session id comes from that record, and the path is derived from the id by
 * scanning claude's own projects directory. There is no request field that can
 * name a file, so path traversal has no surface here to begin with.
 *
 * MUST be registered before `/api/automations/:slug` for the same reason
 * `runs` is — otherwise the sub-path is swallowed as a slug.
 */
export async function handleAutomationsSession(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const manifest = getAutomation(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    const url = new URL(req.url ?? '', 'http://localhost');
    const rawRun = url.searchParams.get('run');
    const runNumber = rawRun === null ? undefined : Number(rawRun);
    if (runNumber !== undefined && (!Number.isInteger(runNumber) || runNumber < 1)) {
      sendError(res, 400, 'bad_run', 'run must be a positive integer (1 = most recent).');
      return;
    }
    const resolved = resolveRunSession(readAutomationCache(contextRoot, manifest.slug), { runNumber, slug: manifest.slug, projectRoot: dirname(contextRoot) });
    if (!resolved) {
      sendJson(res, 200, { session: null });
      return;
    }
    // A missing transcript is a normal state, not an error: claude writes one
    // only once a session has produced a turn, and a run that never reached a
    // session has no id at all. The client renders the difference.
    // The cache is synced: its id opens a transcript only when this machine bound it to this slug.
    const sessionId = resolved.transcriptPath && resolved.sessionId
      ? readAutomationSession(manifest.slug, resolved.sessionId) : null;
    const transcriptPath = sessionId ? resolved.transcriptPath : null;
    const digest = transcriptPath ? readSessionDigest(transcriptPath) : null;
    const phone = isPhoneSocket(req);
    sendJson(res, 200, {
      session: {
        runNumber: resolved.runNumber,
        firedAt: resolved.event.firedAt,
        status: resolved.event.status,
        error: resolved.event.error,
        costUsd: resolved.event.costUsd,
        numTurns: resolved.event.numTurns,
        permissionDenials: resolved.event.permissionDenials,
        // An absolute path of this Mac: a phone reads the document through the thread.
        outputPath: phone ? null : resolved.event.outputPath,
        sessionId,
        transcriptPath: phone ? null : transcriptPath,
        items: phone ? phoneRunItems(digest?.items ?? []) : digest?.items ?? [],
        toolCounts: digest?.toolCounts ?? {},
        toolCalls: digest?.toolCalls ?? 0,
        toolErrors: digest?.toolErrors ?? 0,
      },
    });
  } catch {
    sendError(res, 500, 'session_failed', 'Failed to read the run session.');
  }
}

/**
 * POST /api/automations/:slug/run — start (or adopt) a "run now" job. Reads
 * NOTHING from the request body — the automation's own manifest is the only
 * source of the prompt that will run, and `runAutomation` re-checks approval,
 * the sleep lock, and the orphan guard itself. A missing/unsafe slug 404s
 * before any job is created.
 */
export async function handleAutomationsRunNow(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const manifest = getAutomation(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    if (refuseNotOwner(res, manifest)) return;
    const { job, started } = startAutomationJob(contextRoot, params.slug);
    sendJson(res, 200, { job, started });
  } catch {
    sendError(res, 500, 'run_failed', 'Failed to start the automation run.');
  }
}

/**
 * POST /api/automations/:slug/approve — record approval of the manifest as it
 * stands right now (the same primitive the CLI's `approve -y` calls after the
 * human reviews every hashed field; rendering that diff is a dashboard-side
 * concern against the fields already exposed by `GET /api/automations/:slug`).
 *
 * The OWNER's page only (`refuseUnlessOwnerPage`): an agent that set an automation up
 * must not grant it by calling this route the way the CLI's `approve` already refuses it.
 *
 * Body (all optional, sent by the chat card): `enable: true` turns a disabled automation on
 * with the same yes (the card's "Approve and turn on"; `enabled` is not hashed, so the grant
 * stands), and `sessionId` names the chat the card sits in, so a Super Agent hears the decision
 * as an event. Answers the card's facts and `told: true` when a super event was queued.
 */
export async function handleAutomationsApprove(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (refuseUnlessOwnerPage(req, res, 'approves an automation')) return;
  try {
    const manifest = getAutomation(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    if (refuseNotOwner(res, manifest)) return;
    const body = (await parseJsonBody(req)) ?? {};
    // A condition is stamped only on the hash the owner was shown (kosullu-otomasyon C2): the card
    // sends `shownHash`, and a disk that moved since he looked refuses with 409, stamping nothing.
    // It proves the hash is fresh, not who sent it: the owner-page check above is the boundary.
    const witness = shownWitness(res, manifest, body);
    if (witness === null) return;
    // THE owner's yes, the one body the Telegram card calls too (automation-decision.ts).
    let out;
    try {
      out = await approveAsOwner(contextRoot, manifest, { witness, enable: body.enable === true, sessionId: body.sessionId });
    } catch (err) {
      if (sendIfConditionUnseen(res, err)) return;
      throw err;
    }
    sendJson(res, 200, { slug: manifest.slug, approval: out.entry, card: out.card, told: out.told });
  } catch (err) {
    if (sendIfNotOwner(res, err)) return;
    sendError(res, 500, 'approve_failed', 'Failed to approve the automation.');
  }
}

/**
 * POST /api/automations/:slug/reject — the owner's NO on an automation's approval card. Any
 * approval it had here is withdrawn, and it is turned off (`enabled` is not hashed), so it neither runs nor asks again
 * on every fire. The file stays: deleting is the AI Team page's explicit step, never a side
 * effect of a tap. The owner's page only, like approving: the decision is reported to the Super
 * Agent in his name.
 */
export async function handleAutomationsReject(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (refuseUnlessOwnerPage(req, res, 'rejects an automation')) return;
  try {
    const manifest = getAutomation(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    if (refuseNotOwner(res, manifest)) return;
    const body = (await parseJsonBody(req)) ?? {};
    // THE owner's no, the one body the Telegram card calls too (automation-decision.ts).
    const out = await rejectAsOwner(contextRoot, manifest, { sessionId: body.sessionId });
    sendJson(res, 200, { slug: manifest.slug, card: out.card, told: out.told });
  } catch (err) {
    if (sendIfNotOwner(res, err)) return;
    sendError(res, 500, 'reject_failed', 'Failed to reject the automation.');
  }
}

/**
 * GET /api/automations/:slug/card — what the chat's approval card shows (`approvalCardFacts`):
 * read from the manifest, never from the block the agent wrote. `owned: false` for a
 * teammate's automation, which is read-only here (no buttons).
 */
export async function handleAutomationsCard(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const manifest = getAutomation(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    sendJson(res, 200, { card: approvalCardFacts(dirname(contextRoot), manifest), owned: foreignOwner(manifest) === null });
  } catch {
    sendError(res, 500, 'card_failed', 'Failed to read the automation.');
  }
}

/**
 * POST /api/automations/:slug/enable | /disable — flip the manifest's own
 * `enabled` switch (the CLI's `automations enable|disable`, same primitive).
 *
 * `enabled` is deliberately NOT one of the approval-hashed fields, and this
 * write must keep it that way: `setAutomationEnabled` goes through
 * `updateFrontmatterFields`, which rewrites frontmatter only and never touches
 * the body — so `## Prompt` / `## Output instructions`, the two hashed body
 * sections, come back byte-identical and an approved automation stays
 * approved across a toggle. (The response re-summarizes through the same
 * `checkApproval` the list route uses, so a regression here would show up as
 * an automation that goes `blocked` the moment it is toggled.)
 *
 * Enabling is NOT a trust elevation: a disabled automation that is flipped on
 * still cannot run until it is approved on this machine, and still cannot fire
 * on a schedule until the dispatcher is installed.
 */
async function setEnabled(
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
  enabled: boolean,
): Promise<void> {
  const verb = enabled ? 'enable' : 'disable';
  try {
    const current = getAutomation(contextRoot, params.slug);
    if (!current) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    if (refuseNotOwner(res, current)) return;
    const updated = setAutomationEnabled(contextRoot, params.slug, enabled);
    sendJson(res, 200, { automation: summarize(dirname(contextRoot), contextRoot, updated) });
  } catch (err) {
    if (err instanceof AutomationError) {
      sendError(res, 400, `${verb}_rejected`, err.message);
      return;
    }
    console.error(`[automations] ${verb} failed:`, err);
    sendError(res, 500, `${verb}_failed`, `Failed to ${verb} the automation.`);
  }
}

// ─── Flow graph ──────────────────────────────────────────────────────────────

/**
 * GET /api/automations/:slug/flow — the canvas source. An automation authored
 * with a `## Flow` block returns it verbatim (`derived: false`); one authored
 * before the flow feature existed (or that never added a block) gets a graph
 * DERIVED from its own schedule/model/review fields (`derived: true`) so the
 * canvas is never empty. `deriveFlowFromManifest` is pure and never writes —
 * the manifest's own `flow` stays `null` either way.
 */
export async function handleAutomationsFlow(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const manifest = getAutomation(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    const flow: FlowGraph = flowForDisplay(manifest);
    sendJson(res, 200, { flow, derived: manifest.flow === null });
  } catch {
    sendError(res, 500, 'flow_failed', 'Failed to read the automation flow.');
  }
}

// ─── Questions (human-in-the-loop) ──────────────────────────────────────────

/**
 * GET /api/automations/questions — every question awaiting an answer, across
 * all automations, oldest first. Deliberately project-wide (unlike the
 * `:slug`-gated routes below): the board's question is "what am I holding
 * up?", not "does this particular automation have one open" — this is the
 * dashboard's own board, not a per-automation bot.
 */
export async function handleAutomationsQuestionsList(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    sendJson(res, 200, { questions: allPendingQuestions(contextRoot) });
  } catch {
    sendError(res, 500, 'questions_list_failed', 'Failed to read the questions queue.');
  }
}

/** Case/whitespace-insensitive decisions an `'approval'` question accepts.
 *  Deliberately a CLOSED set — see the doc comment on the branch below for why
 *  free text is never enough here, unlike `'flow-hitl'`. */
const APPROVAL_DECISIONS = { approve: true, yes: true, reject: false, no: false } as const;

/**
 * POST /api/automations/questions/:id — answer one question.
 *
 * Body is `{ answer: string }`. Branches on `question.kind` (S1), and the two
 * branches are NOT interchangeable — deliberately not just in WHAT they do,
 * but in WHAT COUNTS AS AN ANSWER:
 *
 *  - `'approval'` — the manifest changed since it was last approved, and the
 *    question is asking whether to trust it as it now stands. This is the
 *    sha256 tripwire's own gate wearing a dashboard face, so it takes an
 *    EXPLICIT decision (`approve`/`yes`/`reject`/`no`, case/whitespace
 *    insensitive) and nothing else — free text is rejected with a 400, never
 *    interpreted. The alternative (treat any non-empty string as consent)
 *    would convert "no, this looks wrong" into an approval: worse than no
 *    gate at all, because the human believes they refused. Approving NEVER
 *    resumes the asking session (that session ran read-only and is discarded
 *    either way) — it calls `approveAutomation` and starts a FRESH run
 *    through `startAutomationJob`, the exact same primitive `POST /:slug/run`
 *    uses, so there is exactly one spawn path for a dashboard-initiated run,
 *    not two. Rejecting claims and records the decision (so the question
 *    stops being pending and the same diff is not re-asked forever) but
 *    approves nothing and starts nothing — the manifest stays exactly as
 *    unapproved as it was, and the automation's own approval gate (not this
 *    route) decides what happens on the next fire. `claimQuestion` gates the
 *    race either way (two taps a second apart must not double-decide).
 *  - `'flow-hitl'` — an already-approved run stopped mid-flight to ask a
 *    question ABOUT ITS OWN WORK, not about whether to trust it, so free text
 *    is the correct and only shape of answer. `resumeWithAnswer` is the one
 *    path every channel (HTTP, CLI) uses for this, and it re-checks
 *    the kind itself before touching anything — this route's branch is a
 *    nicer early exit for the wrong kind, not the defense. Do not fold this
 *    branch back into the one above: the two kinds disagree about whether
 *    prose is ever an acceptable answer, and that disagreement is the point.
 */
export async function handleAutomationsQuestionAnswer(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const question = allPendingQuestions(contextRoot).find((q) => q.id === params.id);
    if (!question) {
      sendError(res, 404, 'not_found', 'That question is not open — it may have been answered elsewhere.');
      return;
    }
    // A teammate's agent asks nothing here, and nobody here answers for it.
    const asked = getAutomation(contextRoot, question.slug);
    if (asked && refuseNotOwner(res, asked)) return;
    const body = await parseJsonBody(req);
    const answer = typeof body?.answer === 'string' ? body.answer : '';
    if (!answer.trim()) {
      sendError(res, 400, 'bad_request', 'answer must be a non-empty string.');
      return;
    }

    if (question.kind === 'approval') {
      // The manifest the question was about — for an agent call target, the
      // AGENT, never a same-slug automation that `getAutomation` would return.
      const manifest = approvalQuestionTarget(contextRoot, question);
      const decision = answer.trim().toLowerCase() as keyof typeof APPROVAL_DECISIONS;
      if (!(decision in APPROVAL_DECISIONS)) {
        sendError(
          res,
          400,
          'bad_request',
          `An approval question takes an explicit decision, not free text — answer must be one of: ${Object.keys(APPROVAL_DECISIONS).join(', ')}.`,
        );
        return;
      }
      // Approving is the owner's, from his page: the run that asked must not answer itself.
      if (APPROVAL_DECISIONS[decision] && refuseUnlessOwnerPage(req, res, 'approves an automation')) return;
      // Only APPROVING needs the manifest. A reject must close the question even
      // when its agent or automation is gone, or nothing could ever clear it.
      if (APPROVAL_DECISIONS[decision] && !manifest) {
        sendError(res, 404, 'not_found', question.target === 'agent'
          ? `The agent "${question.slug}" no longer exists, so there is nothing to approve. Reject the question to close it.`
          : `Automation not found: ${question.slug}`);
        return;
      }
      // A condition is approved only where the owner reads the script (C2): never through a
      // question. Refused before the claim, so the question stays open for a reject.
      if (APPROVAL_DECISIONS[decision] && manifest && conditionNeedsWitness(manifest, getApproval(dirname(contextRoot), manifest.slug, undefined, manifest.runKind === 'agent' ? 'agent' : 'automation'))) {
        sendError(res, 409, 'condition_unseen', `"${question.slug}" has a condition script: approve it on its card in the chat or on the AI Team page, where you read the script.`);
        return;
      }
      const claim = claimQuestion(contextRoot, question, answer, 'dashboard');
      if (!claim.claimed) {
        sendError(res, 409, 'refused', claim.reason);
        return;
      }
      if (!APPROVAL_DECISIONS[decision] || !manifest) {
        // REJECTED. Recorded and done — no approval, no run. The manifest is
        // left exactly as unapproved as it was; the next fire refuses through
        // the SAME sha256 tripwire, never through a side door opened here.
        sendJson(res, 200, { question: claim.question, status: 'ok', error: null, result: null, approved: false });
        return;
      }
      // APPROVED. The exact primitive `handleAutomationsApprove` uses, then
      // the exact primitive `handleAutomationsRunNow` uses — never a second
      // spawn path. An agent target writes the agent's own grant, exactly what
      // the Agents page's Approve writes.
      approveAutomation(dirname(contextRoot), manifest, new Date(), undefined, 'owner-page');
      if (question.target === 'agent') {
        // The agent re-runs only with the task its run carried: a bare re-run of
        // a call target has no ask to answer.
        if (!question.task) {
          sendJson(res, 200, {
            question: claim.question,
            status: 'ok',
            error: null,
            result: 'Approved. It did not run again: the run that asked carried no task to repeat. Ask it again.',
            approved: true,
            job: null,
            started: false,
          });
          return;
        }
        const { job, started } = startAutomationJob(contextRoot, question.slug, {
          text: '',
          fireAt: new Date(),
          task: question.task,
          target: 'agent',
        });
        sendJson(res, 200, { question: claim.question, status: 'ok', error: null, result: null, approved: true, job, started });
        return;
      }
      const { job, started } = startAutomationJob(contextRoot, question.slug);
      sendJson(res, 200, {
        question: claim.question,
        status: 'ok',
        error: null,
        result: null,
        approved: true,
        job,
        started,
      });
      return;
    }

    // Marked BEFORE the resume: whatever the agent posts from here on is this turn's.
    const since = newThreadEntryId();
    const outcome = await resumeWithAnswer(contextRoot, question, answer, 'dashboard');
    // The answer card is left the moment it is sent; the turn it starts can run for
    // minutes and end with the post the owner was waiting for. That post gets a banner.
    if (outcome.status === 'ok') announceTurn(contextRoot, question.slug, since, outcome.result);
    if (outcome.status === 'refused') {
      // 409, not 500: the question was answered elsewhere, or cannot be
      // answered this way. That is a legitimate state the UI must render.
      sendError(res, 409, 'refused', outcome.error ?? 'that question could not be answered');
      return;
    }
    sendJson(res, 200, {
      question: outcome.question,
      status: outcome.status,
      error: outcome.error,
      result: outcome.result,
    });
  } catch (err) {
    if (sendIfNotOwner(res, err)) return;
    console.error('[automations] question answer failed:', err);
    sendError(res, 500, 'question_failed', 'Failed to answer the question.');
  }
}

// ─── Queue (machine-local, deferred fires) ──────────────────────────────────

/**
 * GET /api/automations/queue — every fire waiting for this project's lock to
 * clear (D9). Read-only: `queuedFire` is a lookup, never `drainQueue`, which
 * would clear entries a GET must not have the side effect of consuming.
 */
export async function handleAutomationsQueue(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const projectRoot = dirname(contextRoot);
    const queue = listAutomations(contextRoot)
      .map((m) => queuedFire(projectRoot, m.slug))
      .filter((q): q is QueuedFire => q !== null);
    sendJson(res, 200, { queue });
  } catch {
    sendError(res, 500, 'queue_failed', 'Failed to read the automations queue.');
  }
}

export async function handleAutomationsEnable(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // A member's slot is turned back on by the owner only, in the app (plan-r10 1e): an agent that
  // reaches this route must not reopen a member he switched off.
  let member = false;
  try { member = getAgent(contextRoot, params.slug) !== null; } catch { member = false; }
  if (member && refuseUnlessOwnerPage(req, res, 'turns a member back on')) return;
  await setEnabled(res, params, contextRoot, true);
}

export async function handleAutomationsDisable(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  await setEnabled(res, params, contextRoot, false);
}

// ─── Create / edit / delete an agent, and its photo ──────────────────────────
//
// These are the FIRST routes in this file that write a manifest, so the
// security stance stated at the top of the file needs one addition rather than
// a restatement: nothing here lets a request choose a PATH. The slug is a
// client-supplied string, which is exactly why every one of these handlers
// runs it through `isSafeAutomationSlug` before it reaches a path join, and the
// photo's filename is derived from the uploaded bytes' magic number plus that
// validated slug — never from a filename, a content-type header, or anything
// else the client sends.
//
// The PROMPT is still never supplied over HTTP in the sense the file header
// means: a prompt written here lands in a manifest, and that manifest is then
// approved on THIS machine by the same `approveAutomation` primitive the CLI
// calls. A person sitting at this Mac authoring their own agent is the entire
// trust model — the tripwire exists to catch a manifest changing UNDER them
// (a teammate's sync, a hand edit), not to stop them writing one.

/** How much of an agent's prompt a card shows. Bounded because the list
 *  endpoint is polled and a prompt has no length limit — the dialog holds the
 *  whole thing, this is the preview. */
const DESCRIPTION_MAX_CHARS = 600;

/** True when `incoming` is exactly the list preview of a LONGER `current` prompt — see the
 *  update route. Exported for its unit test. */
export function isPreviewTruncation(incoming: string, current: string): boolean {
  const full = current.trim();
  return full.length > DESCRIPTION_MAX_CHARS && incoming.trim() === full.slice(0, DESCRIPTION_MAX_CHARS).trim();
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** A client-supplied mode, or `undefined` when absent. Throws on a value that
 *  is present and wrong, rather than silently falling back to `'sched'` — a
 *  dialog that sends garbage has a bug, and scheduling an agent the owner
 *  asked to be on-call is the wrong way to find out. */
function readMode(v: unknown): AutomationMode | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string' && (AUTOMATION_MODES as readonly string[]).includes(v)) return v as AutomationMode;
  throw new AutomationError(`Invalid mode — must be one of: ${AUTOMATION_MODES.join(', ')}.`);
}


function readEffort(v: unknown): EffortLevel | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v === 'string' && (EFFORT_LEVELS as readonly string[]).includes(v)) return v as EffortLevel;
  throw new AutomationError(`Invalid effort — must be one of: ${EFFORT_LEVELS.join(', ')}.`);
}

/** `days` off the wire: `'daily'` or an array of weekdays. Every token is
 *  checked here so the error names the bad day rather than the whole schedule. */
function readDays(v: unknown): 'daily' | Weekday[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (v === 'daily') return 'daily';
  if (!Array.isArray(v)) throw new AutomationError('Invalid days — use "daily" or a list of weekdays.');
  const days = v.map((d) => String(d).trim().toLowerCase());
  const bad = days.filter((d) => !(WEEKDAYS as readonly string[]).includes(d));
  if (bad.length > 0) throw new AutomationError(`Invalid weekday(s): ${bad.join(', ')}.`);
  if (days.length === 0) throw new AutomationError('Pick at least one day, or switch the agent to on-call.');
  return days as Weekday[];
}

/** `slots` off the wire: a list of slot objects. Shape-checked only — every
 *  rule lives in the store's `scheduleFromInput`, which both routes reach. */
function readSlots(v: unknown): ScheduleSlot[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new AutomationError('Invalid slots — expected a list.');
  if (v.length === 0) throw new AutomationError('Add at least one time, or switch the agent to on-call.');
  return v as ScheduleSlot[];
}

/**
 * "Where should the result go?" (slack-izin-profili C5): absent leaves it, an array replaces it
 * ([] clears it). Unknown entries are dropped by the store's own reader.
 */
function readPost(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw new AutomationError('Invalid post: expected a list of groups and channels.');
  return postOf(v);
}

/** A save that adds a group or channel the result was not posted to before (more leaves the Mac). */
function postWidens(before: readonly string[] | undefined, next: readonly string[] | undefined): boolean {
  return !!next && next.some((p) => !(before ?? []).includes(p));
}

/**
 * The condition script of an APP's create. Only the gateway names an app, so a body without one
 * (the dashboard's) that carries a condition is refused, never silently dropped: his save there
 * shows no script. The store checks the script itself, and approves nothing: with no witness the
 * routine waits for the owner's card (kosullu-otomasyon C2).
 */
function readAppCondition(body: Record<string, unknown>, app: string | undefined): { condition?: string; conditionWake?: boolean } {
  const { condition, conditionWake } = body;
  const hasScript = condition !== undefined && condition !== null;
  const hasWake = conditionWake !== undefined && conditionWake !== null;
  if (!hasScript && !hasWake) return {};
  if (!app) {
    throw new AutomationError('A condition cannot be set here: only an app\'s backend (dc.automations.create) or "dreamcontext automations create --condition" sets one.');
  }
  if (!hasScript) throw new AutomationError('conditionWake needs a condition.');
  if (typeof condition !== 'string') throw new AutomationError('Invalid condition: expected a shell script as text.');
  if (hasWake && typeof conditionWake !== 'boolean') throw new AutomationError('Invalid conditionWake: expected true or false.');
  return { condition, ...(hasWake ? { conditionWake: conditionWake as boolean } : {}) };
}

function readTimeout(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1 || n > MAX_TIMEOUT_MINUTES) {
    throw new AutomationError(`timeout_minutes must be between 1 and ${MAX_TIMEOUT_MINUTES}.`);
  }
  return n;
}

/**
 * Turn a title into a slug the store will accept.
 *
 * The result is still handed to `isSafeAutomationSlug` inside
 * `createAutomation` — this is a convenience, not the gate. It exists so the
 * dialog can send a title and let ONE implementation derive the slug, rather
 * than the browser and the server each having their own idea of what
 * "Daily insight digest" becomes and quietly disagreeing.
 */
function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * Record approval of a just-written manifest on THIS machine.
 *
 * The exact pairing `automations create` uses (`registerProject` then
 * `approveAutomation`), and it is deliberately duplicated here rather than
 * pulled into the store: `updateAutomation` must not grant trust on its own
 * (see its doc comment), so the grant belongs to each local write SURFACE,
 * where a human is demonstrably present and the button says what it is doing.
 *
 * Registering the project is not incidental — a brand-new brain has no entry
 * in `~/.dreamcontext/automations.json`, so without it the dispatcher would
 * tick and never look here, and the owner's first agent would silently never
 * fire.
 */
function approveHere(contextRoot: string, manifest: AutomationManifest): boolean {
  const projectRoot = dirname(contextRoot);
  registerProject(projectRoot);
  // The agent an unsplit file also is gets the same stamp: one file, one approval (`approveMadeHere`).
  // Every caller is behind `refuseUnlessOwnerPage`: his save is his consent (super-rutin C2).
  // A condition the dialog never showed is not witnessed by the save: it waits for its card (C2).
  return approveMadeHere(contextRoot, manifest, new Date(), undefined, 'owner-page');
}

/**
 * `approveHere`, unless the save would approve a soul nobody on this Mac has
 * seen. The Automations dialog never shows the agent's `## Soul`, so a target
 * that was NOT approved before this write (a teammate's synced soul edit made it
 * `manifest-changed`) and now carries a soul is left unapproved: the owner goes
 * through the review, which renders the `soul:` line. Since plan-r10 1e the same holds
 * for ANY field a sync moved: only a target approved before the write is stamped.
 * Returns whether it stamped.
 */
function approveUnlessUnseenSoul(contextRoot: string, before: AutomationManifest | null, after: AutomationManifest): boolean {
  // Only what was approved as it stood before this save is stamped again (plan-r10 1e): a target
  // that was NOT approved (a teammate's synced change, of any field, or one waiting on the owner's
  // card) is never stamped by a later local save, soul or not. The owner settles it on the one
  // card, which names the fields that moved. Everything else this save wrote is his: it stamps.
  const wasApproved = before !== null && checkApproval(dirname(contextRoot), before, undefined, 'run').approved;
  if (!wasApproved) return false;
  return approveHere(contextRoot, after);
}

/** POST /api/automations — create an agent and approve it on this machine. */
export async function handleAutomationsCreate(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (refuseUnlessOwnerPage(req, res, 'creates an automation approved on this machine')) return;
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'bad_body', 'Expected a JSON body.');
    return;
  }
  await createFromBody(res, contextRoot, body);
}

/**
 * The create behind `POST /api/automations` and the app gateway's `/__dc/automations`. `app` is
 * a PARAMETER and never read from the body: the gateway stamps its own slug, and the dashboard
 * route has no way to name one.
 */
export async function createFromBody(
  res: ServerResponse,
  contextRoot: string,
  body: Record<string, unknown>,
  app?: string,
): Promise<void> {
  try {
    const appFields = { ...(app ? { app } : {}), ...readAppCondition(body, app) };
    const title = (str(body.title) ?? '').trim();
    if (!title) throw new AutomationError('Give the agent a name.');
    if (body.agent !== undefined) {
      await createBoundFromBody(res, contextRoot, body, title, appFields);
      return;
    }
    const prompt = (str(body.prompt) ?? '').trim();
    if (!prompt) throw new AutomationError('Describe what the agent should do — that description is its prompt.');

    const mode = readMode(body.mode) ?? 'sched';
    const slug = (str(body.slug) ?? '').trim() || slugifyTitle(title);
    if (!isSafeAutomationSlug(slug)) {
      throw new AutomationError(`"${title}" does not make a usable name — try plain letters and numbers.`);
    }
    if (getAutomation(contextRoot, slug)) {
      throw new AutomationError(`An agent called "${slug}" already exists.`);
    }
    // A board agent's home board must exist BEFORE anything is written: an agent
    // homed on a missing board could never act anywhere (it fails closed).
    const whiteboard = (str(body.whiteboard) ?? '').trim() || null;
    if (body.whiteboard !== undefined && body.whiteboard !== null && typeof body.whiteboard !== 'string') {
      throw new AutomationError('Invalid whiteboard: expected a board slug.');
    }
    if (whiteboard && !isValidWhiteboardSlug(whiteboard)) {
      throw new AutomationError(`Invalid whiteboard "${whiteboard}": it must be a whiteboard slug.`);
    }
    if (whiteboard && !boardExists(contextRoot, whiteboard)) {
      throw new AutomationError(`There is no whiteboard "${whiteboard}" in this project.`);
    }

    let manifest = createAutomation(contextRoot, {
      slug,
      title,
      mode,
      // The photo is uploaded SEPARATELY, after the manifest exists, because
      // its filename is `<slug>.<ext>` and the slug is only settled here. The
      // client posts the bytes to the photo route next; a failure there leaves
      // an agent with initials, never a half-written manifest.
      photo: null,
      days: readDays(body.days) ?? 'daily',
      at: str(body.at) ?? '09:00',
      slots: readSlots(body.slots),
      model: str(body.model) ?? null,
      effort: readEffort(body.effort) ?? null,
      ...(!whiteboard && readToolChoice(body).tool ? { tool: readToolChoice(body).tool!, account: readToolChoice(body).account ?? null } : {}),
      timeoutMinutes: readTimeout(body.timeoutMinutes),
      prompt,
      whiteboard,
      ...appFields,
    });
    // Same ordering as the CLI's create: the flow is derived and written
    // BEFORE approval, so the hash granted covers the exact manifest on disk.
    manifest = writeFlowSection(contextRoot, manifest.slug, deriveFlowFromManifest(manifest));
    approveHere(contextRoot, manifest);

    sendJson(res, 200, { automation: summarize(dirname(contextRoot), contextRoot, manifest) });
  } catch (err) {
    if (sendIfNotOwner(res, err)) return;
    if (err instanceof AutomationError) {
      sendError(res, 400, 'invalid', err.message);
      return;
    }
    console.error('[automations] create failed', err);
    sendError(res, 500, 'create_failed', 'Failed to create the agent.');
  }
}

/**
 * The new-format create: a JOB bound to an existing agent (`body.agent`), with an
 * optional `## Job`. The agent must already be approved on this machine for
 * conversation (`'identity'`): an automation is a way to RUN an agent's prompt,
 * and nobody approves a prompt by scheduling it. The store's `createAutomation`
 * approves it here (the pair's own `approvePair` for a same-slug pair — its ONE
 * caller), so the route never writes the registry itself. Identity fields in the
 * body are ignored: they are the agent's, edited on the AI Team page.
 */
async function createBoundFromBody(
  res: ServerResponse,
  contextRoot: string,
  body: Record<string, unknown>,
  title: string,
  appFields: { app?: string; condition?: string; conditionWake?: boolean } = {},
): Promise<void> {
  const agentSlug = typeof body.agent === 'string' ? body.agent.trim() : '';
  if (!isSafeAutomationSlug(agentSlug)) throw new AutomationError('Pick the agent this automation runs as.');
  const agentTarget = getRunTarget(contextRoot, agentSlug, 'agent');
  if (!agentTarget) {
    sendError(res, 404, 'unknown_agent', `There is no agent "${agentSlug}" in this project.`);
    return;
  }
  const projectRoot = dirname(contextRoot);
  if (!checkApproval(projectRoot, agentTarget, undefined, 'identity').approved) {
    sendError(res, 409, 'agent_unapproved',
      `${agentTarget.agentTitle || agentTarget.title} is not approved on this machine. Approve it on the AI Team page first.`);
    return;
  }
  const slug = (str(body.slug) ?? '').trim() || slugifyTitle(title);
  if (!isSafeAutomationSlug(slug)) {
    throw new AutomationError(`"${title}" does not make a usable name — try plain letters and numbers.`);
  }
  if (getRunTarget(contextRoot, slug, 'automation')) {
    throw new AutomationError(`An automation called "${slug}" already exists.`);
  }
  // The app's own words; the store's sentence is also the CLI's.
  if (globalAgentExists(slug)) throw new AutomationError(`"${slug}" is already the name of one of your teammates in all projects.`);
  registerProject(projectRoot);
  const manifest = createAutomation(contextRoot, {
    slug,
    title,
    agent: agentSlug,
    job: (str(body.job) ?? '').trim(),
    mode: 'sched',
    days: readDays(body.days) ?? 'daily',
    at: str(body.at) ?? '09:00',
    slots: readSlots(body.slots),
    timeoutMinutes: readTimeout(body.timeoutMinutes),
    ...appFields,
  }, { approve: { now: new Date() } });
  sendJson(res, 200, { automation: summarize(projectRoot, contextRoot, manifest) });
}

/** The agent a new-format automation file is bound to, or null for an unsplit
 *  (legacy) file, an unreadable one, or no file at all. */
function boundAgentOf(contextRoot: string, slug: string): string | null {
  const fm = readManifestFrontmatter(automationPath(contextRoot, slug));
  if (!fm) return null;
  const key = agentKeyOf(fm.data);
  return key.kind === 'agent' ? key.slug : null;
}

/**
 * POST /api/automations/:slug/update — edit an agent and RE-approve it here.
 *
 * Re-approval is the point of the button's wording ("Save and re-approve on
 * this Mac"): `prompt`, `model`, `effort` and `timeoutMinutes` are all
 * approval-hashed, so an edit necessarily changes the hash and would otherwise
 * leave the agent blocked until someone approved it by hand. The person who
 * just typed the new prompt is the person the tripwire would be asking.
 */
export async function handleAutomationsUpdate(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (refuseUnlessOwnerPage(req, res, 'edits an automation and re-approves it')) return;
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'bad_body', 'Expected a JSON body.');
    return;
  }
  try {
    const current = params.slug && isSafeAutomationSlug(params.slug) ? getAutomation(contextRoot, params.slug) : null;
    if (!current) {
      sendError(res, 404, 'not_found', `Agent not found: ${params.slug}`);
      return;
    }
    // The list's `description` IS the prompt cut to DESCRIPTION_MAX_CHARS, and an edit dialog
    // that seeded its field from it saved that preview back as the prompt and re-approved it
    // (2026-09-30: a 6,700-character manifest cut mid-word). Any client still built that way
    // is refused here, before a byte is written: a prompt that is exactly the preview of a
    // longer one is a truncation, never an edit.
    const incoming = str(body.prompt);
    if (incoming !== undefined && isPreviewTruncation(incoming, current.prompt)) {
      sendError(res, 409, 'prompt_truncated',
        'This save would replace the prompt with its first 600 characters. Reopen the agent so the full prompt loads, then save again.');
      return;
    }
    // A new group or channel for the result needs the owner's own click (the key only his windows
    // hold); dropping one does not. Checked before anything is written.
    const post = readPost(body.post);
    if (postWidens(current.post, post) && !fromOwnerPage(req)) {
      sendError(res, 403, 'owner_key_required', 'Only the owner\'s own click in the app sends a routine\'s result to a group or channel.');
      return;
    }
    const model = body.model === undefined ? undefined : (str(body.model) ?? null);
    const effort = readEffort(body.effort);
    const { tool, account } = readToolChoice(body);
    // `job` is the automation's own `## Job`: absent leaves it, null or blank removes it. The
    // store refuses it for anything but an automation that picks an agent.
    if (body.job !== undefined && body.job !== null && typeof body.job !== 'string') {
      sendError(res, 400, 'invalid', 'Invalid job: expected text.');
      return;
    }
    const job = body.job === undefined ? undefined : str(body.job) ?? null;
    // Refused before the identity half is written and re-stamped (`updateSplitTarget`).
    checkReviewPatch(str(body.review));
    // His save is his consent (owner 2026-11-07: nothing made on this Mac asks), a widening one and
    // another tool included. Only a target approved as it stood before the save is stamped
    // (`approveUnlessUnseenSoul`): a teammate's change waiting for its card stays waiting.
    // Read BEFORE any write: whether the target was approved decides whether this
    // save may approve a soul the dialog never showed (see approveUnlessUnseenSoul).
    const before = getRunTarget(contextRoot, params.slug, 'automation');
    const agentSlug = current.runKind === 'agent' ? current.slug : boundAgentOf(contextRoot, params.slug);
    if (agentSlug) {
      const { manifest, stamped } = updateSplitTarget(contextRoot, current, agentSlug, body, { model, effort, prompt: str(body.prompt), job, tool, account }, before);
      sendJson(res, 200, {
        automation: summarize(dirname(contextRoot), contextRoot, manifest),
        ...(stamped ? {} : { needsApproval: true }),
      });
      return;
    }
    const manifest = updateAutomation(contextRoot, params.slug, {
      title: str(body.title),
      mode: readMode(body.mode),
      slots: readSlots(body.slots),
      days: readDays(body.days),
      at: str(body.at),
      model,
      effort,
      ...(tool !== undefined ? { tool } : {}),
      ...(account !== undefined ? { account } : {}),
      timeoutMinutes: readTimeout(body.timeoutMinutes),
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      review: str(body.review) as UpdateAutomationInput['review'],
      prompt: str(body.prompt),
      job,
      // The dialog's "Telegram'a da gelsin" tick / "Cevap nereye" (super-rutin).
      reply: str(body.reply) as UpdateAutomationInput['reply'],
      // "Where should the result go?" (slack-izin-profili C5).
      post,
    });
    const stamped = approveUnlessUnseenSoul(contextRoot, before, manifest);
    sendJson(res, 200, {
      automation: summarize(dirname(contextRoot), contextRoot, manifest),
      ...(stamped ? {} : { needsApproval: true }),
    });
  } catch (err) {
    if (sendIfNotOwner(res, err)) return;
    if (err instanceof AutomationError) {
      sendError(res, 400, 'invalid', err.message);
      return;
    }
    console.error('[automations] update failed', err);
    sendError(res, 500, 'update_failed', 'Failed to save the agent.');
  }
}

/**
 * An edit of a split target. The identity half (prompt, model, effort; the title
 * too for an agent's own call target) goes through `withRestamp`, which
 * re-approves exactly what was directly approved before and is still what the
 * edit produced — the agent's call target and every automation that runs as it.
 * The job half (title, schedule, timeout, enabled, its `## Job`) is the automation file's own,
 * and the automation the owner just saved is re-approved here. An agent's call
 * settings are never edited: an agent you only call takes identity edits only.
 */
function updateSplitTarget(
  contextRoot: string,
  current: AutomationManifest,
  agentSlug: string,
  body: Record<string, unknown>,
  identityIn: {
    model: string | null | undefined;
    effort: EffortLevel | null | undefined;
    prompt: string | undefined;
    job: string | null | undefined;
    tool: string | null | undefined;
    account: string | null | undefined;
  },
  /** The automation target as read before this save, or null. */
  before: AutomationManifest | null,
): { manifest: AutomationManifest; stamped: boolean } {
  const projectRoot = dirname(contextRoot);
  // Refused before the identity half writes anything: an agent you only call has no job.
  if (current.runKind === 'agent' && identityIn.job !== undefined) {
    throw new AutomationError('A job belongs to an automation that picks an agent. This one has no job of its own.');
  }
  // A routine with its own model or effort (a cheap model for one job) keeps the dialog's edit of
  // it as its own: it never becomes the member's for every other routine.
  const parts = current.runKind === 'automation' ? (() => { try { return readManifestParts(current.path); } catch { return null; } })() : null;
  const ownJob = parts?.kind === 'bound' ? parts.job : null;
  const ownModel = ownJob?.model && identityIn.model !== undefined ? identityIn.model : undefined;
  const ownEffort = ownJob?.effort && identityIn.effort !== undefined ? identityIn.effort : undefined;
  const identity: AgentIdentityPatch = {};
  if (identityIn.prompt !== undefined) identity.prompt = identityIn.prompt;
  if (identityIn.model !== undefined && ownModel === undefined) identity.model = identityIn.model;
  if (identityIn.effort !== undefined && ownEffort === undefined) identity.effort = identityIn.effort;
  if (identityIn.tool !== undefined) identity.tool = identityIn.tool;
  if (identityIn.account !== undefined) identity.account = identityIn.account;
  if (current.runKind === 'agent' && str(body.title) !== undefined) identity.title = str(body.title);
  // The owner's own edit: stamped as before and traced (`agents amendments`), so he can take it back.
  // His save is his consent, a new tool included (`consent`): this is an owner-page route.
  if (Object.keys(identity).length > 0) ownerEdit(contextRoot, agentSlug, identity, { consent: true, why: 'edited in the automation dialog' });

  if (current.runKind === 'agent') {
    const target = getRunTarget(contextRoot, current.slug, 'agent');
    if (!target) throw new AutomationError(`Agent not found: ${current.slug}`);
    return { manifest: target, stamped: checkApproval(projectRoot, target, undefined, 'run').approved };
  }
  const manifest = updateAutomation(contextRoot, current.slug, {
    title: str(body.title),
    mode: readMode(body.mode),
    slots: readSlots(body.slots),
    days: readDays(body.days),
    at: str(body.at),
    timeoutMinutes: readTimeout(body.timeoutMinutes),
    enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
    review: str(body.review) as UpdateAutomationInput['review'],
    job: identityIn.job,
    post: readPost(body.post),
    ...(ownModel !== undefined ? { ownModel } : {}),
    ...(ownEffort !== undefined ? { ownEffort } : {}),
  });
  return { manifest, stamped: approveUnlessUnseenSoul(contextRoot, before, manifest) };
}

/**
 * POST /api/automations/:slug/delete — remove the manifest, its cache, its
 * lock/sidecar and its photo, and revoke this machine's approval.
 *
 * POST rather than DELETE deliberately: `index.ts`'s cross-site write guard is
 * written against state-changing POSTs, and a verb that slips past a central
 * security check to read more nicely is a bad trade.
 *
 * Revoking approval is not tidiness. A slug can come BACK — re-created here, or
 * synced in from a teammate — and a stale grant keyed by that slug would mean
 * the new manifest arrived pre-trusted without anyone reading it.
 */
export async function handleAutomationsDelete(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const target = isSafeAutomationSlug(params.slug) ? getAutomation(contextRoot, params.slug) : null;
    if (!target) {
      sendError(res, 404, 'not_found', `Agent not found: ${params.slug}`);
      return;
    }
    if (target.runKind === 'agent') {
      // No automation file: the slug is an agent you only call. Deleting it is
      // deleting the AGENT, under the agents store's own revoke rule.
      const removed = removeAgent(contextRoot, params.slug);
      if (!removed.removed) {
        sendError(res, 409, 'agent_in_use', `This agent still runs ${removed.usedBy.join(', ')}. Delete those automations first.`);
        return;
      }
      sendJson(res, 200, { ok: true, slug: params.slug });
      return;
    }
    // An unsplit member's own manifest IS the member: deleting it here would skip the member
    // delete's dry run, blockers, trash copy and Super retirement. That road is /agents/:slug/delete.
    if (getAgent(contextRoot, params.slug)?.implicit) {
      sendError(res, 409, 'member_own_manifest', 'This automation is the member itself. Delete the member from its stage instead.');
      return;
    }
    const boundTo = boundAgentOf(contextRoot, params.slug);
    // Remove + revoke, the one helper the member delete uses too (plan r4 F2). A split
    // automation: only ITS record goes; its agent stays, its own approval untouched. A registry
    // that could not be rewritten must not turn a completed delete into an error the user would
    // retry against a slug that no longer exists (the manifest, the part that runs, is gone).
    let refused = false;
    deleteRoutine(contextRoot, params.slug, (err) => {
      if (sendIfNotOwner(res, err)) { refused = true; return; }
      console.error('[automations] delete: could not revoke approval', err);
    });
    if (refused) return;
    if (boundTo) {
      sendJson(res, 200, { ok: true, slug: params.slug, agentKept: getAgent(contextRoot, boundTo) ? boundTo : null });
      return;
    }
    sendJson(res, 200, { ok: true, slug: params.slug });
  } catch (err) {
    if (sendIfNotOwner(res, err)) return;
    if (err instanceof AutomationError) {
      sendError(res, 400, 'invalid', err.message);
      return;
    }
    console.error('[automations] delete failed', err);
    sendError(res, 500, 'delete_failed', 'Failed to delete the agent.');
  }
}

/**
 * POST /api/automations/:slug/photo — raw image bytes in, `<slug>.<ext>` out.
 *
 * Modelled on `/api/agent/drop`, and hardened the same way, because it is the
 * one place in this file where a request body becomes a FILE inside the brain:
 *
 *  - the body is capped PER CHUNK while streaming, so an oversized upload is
 *    refused mid-flight rather than buffered into memory first;
 *  - the type comes from MAGIC BYTES, never the `Content-Type` header — a
 *    header saying `image/png` over a shell script would otherwise write a
 *    `.png` that is not one;
 *  - SVG is not in the allow-list (`sniffImageType` has no SVG branch), for
 *    the reason stated in `agent-chat.ts`: an SVG can carry `<script>`, and
 *    this file IS served back to the dashboard;
 *  - the written path is `<photos dir>/<validated slug><derived ext>` — every
 *    component constructed here, none of it client-chosen.
 *
 * Writing the manifest's `photo` key is part of the same request: an uploaded
 * file no manifest points at would be a leak of disk with no owner.
 */
export async function handleAutomationsPhotoUpload(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const slug = params.slug;
  const target = isSafeAutomationSlug(slug) ? getAutomation(contextRoot, slug) : null;
  if (!target) {
    sendError(res, 404, 'not_found', `Agent not found: ${slug}`);
    return;
  }
  if (refuseNotOwner(res, target)) return;
  // A global agent's photo shows in every project: changed on the Mac only, as its own route says.
  if (isPhoneSocket(req) && isGlobalAgentHere(contextRoot, target.agent || slug)) {
    sendError(res, 403, 'phone_unavailable', 'Teammates in all projects are changed on the Mac itself.');
    return;
  }
  const image = await receivePhoto(req, res);
  if (!image) return;
  try {
    // The photo is the AGENT's (`automations/photos/<agent-slug>.<ext>`): a bound
    // automation's upload lands on the agent it runs as.
    const rel = storeAgentPhoto(contextRoot, target.agent || slug, image);
    // `photo` is not approval-hashed, so this write cannot block the agent —
    // which is why it does not re-approve and does not need to.
    const manifest = updateAutomation(contextRoot, slug, { photo: rel });
    warmPhotoThumb(resolveMemberPhoto(contextRoot, target.agent || slug, rel));
    telegramHub()?.refreshIdentity(target.agent || slug);
    sendJson(res, 200, { automation: summarize(dirname(contextRoot), contextRoot, manifest) });
  } catch (err) {
    if (sendIfNotOwner(res, err)) return;
    if (err instanceof AutomationError) {
      sendError(res, 400, 'invalid', err.message);
      return;
    }
    console.error('[automations] photo upload failed', err);
    sendError(res, 500, 'photo_failed', 'Failed to save the photo.');
  }
}

/**
 * Read a photo upload, capped per chunk, typed by MAGIC BYTES only. Null when a
 * refusal (413, 400 empty, 415 type) has already been sent.
 */
export async function receivePhoto(req: IncomingMessage, res: ServerResponse): Promise<ReceivedPhoto | null> {
  const buf = await readCappedBody(req, res, MAX_PHOTO_BYTES);
  if (!buf) return null; // 413 already sent, or the stream errored
  if (buf.length === 0) {
    sendError(res, 400, 'empty', 'No image data was received.');
    return null;
  }
  const type = sniffImageType(buf);
  if (!type) {
    sendError(res, 415, 'unsupported_type', 'That file is not a PNG, JPEG, GIF or WebP image.');
    return null;
  }
  return { buf, ext: EXT_BY_IMAGE_TYPE[type] };
}

/**
 * GET /api/automations/:slug/photo — the bytes, or a 404.
 *
 * Reads through `resolveAutomationPhoto`, which is the ONLY reason this route
 * cannot be turned into an arbitrary file reader: the manifest is synced
 * markdown whose `photo` string a teammate or a hand edit controls, and that
 * gate refuses anything not sitting directly inside the photos directory. A
 * 404 here is what the card renders initials for.
 *
 * How long it may be kept: see `sendPhotoFile`.
 */
export async function handleAutomationsPhotoGet(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const manifest = isSafeAutomationSlug(params.slug) ? getAutomation(contextRoot, params.slug) : null;
    await sendPhotoFile(res, manifest ? resolveMemberPhoto(contextRoot, manifest.agent || manifest.slug, manifest.photo) : null, req);
  } catch {
    sendError(res, 404, 'no_photo', 'This agent has no photo.');
  }
}

/** The short side of the small copy a face asks for (`thumb=`): twice the largest face (96 px). */
export const FACE_THUMB_PX = 256;

/** Make the small copy now (an upload), so the first face that asks finds it. Best effort. */
export function warmPhotoThumb(abs: string | null): void {
  if (!abs) return;
  try { void imagePreview(abs, statSync(abs), FACE_THUMB_PX).catch(() => { /* made on the first ask */ }); } catch { /* gone */ }
}

/** Serve a photo already resolved through `resolveAutomationPhoto` (the only
 *  gate that keeps a synced `photo` string from naming an arbitrary file), or 404.
 *
 *  An address that names the file's own version (`v`: `photoVersion`, or the phone's stamp, its
 *  mtime) is kept for good: the lists give a replaced photo a new address, so a face seen once is
 *  drawn with no request (owner 2026-12-26: faces fell back to their figures on a loaded Mac,
 *  because each drawing asked again). Any other address, a stale version included, revalidates:
 *  `no-cache` + an ETag of the file's mtime and size. Always `private`: a photo is never stored by
 *  a shared cache (the tunnel's edge).
 *
 *  `thumb`: a small copy, made once per file version (image-preview.ts); the original when there
 *  is none to make (already small, animated, no `sips`). */
export async function sendPhotoFile(res: ServerResponse, abs: string | null, req?: IncomingMessage): Promise<void> {
  const type = abs ? PHOTO_CONTENT_TYPE[extname(abs).toLowerCase()] : undefined;
  if (!abs || !type) {
    // No photo, or a file with an extension outside the allow-list, which can only have arrived
    // by a hand edit: serve nothing rather than guess a content type.
    sendError(res, 404, 'no_photo', 'This agent has no photo.');
    return;
  }
  const st = statSync(abs);
  const version = photoVersionOf(st);
  const q = new URL(req?.url ?? '/', 'http://x').searchParams;
  const v = q.get('v');
  const cache = v !== null && (v === version || v === String(Math.round(st.mtimeMs)))
    ? 'private, max-age=31536000, immutable' : 'private, no-cache';
  const px = previewSizeFor(q.get('thumb'));
  const small = px ? await imagePreview(abs, st, px) : null;
  const etag = `"${version}${small ? `-t${px}` : ''}"`;
  if (req?.headers?.['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': cache });
    res.end();
    return;
  }
  const bytes = await readFile(small?.abs ?? abs);
  res.writeHead(200, {
    'Content-Type': small?.type ?? type,
    'Content-Length': bytes.length,
    'Cache-Control': cache,
    ETag: etag,
  });
  res.end(bytes);
}

/** The extensions this route will hand back, and as what. Derived from the
 *  same magic-byte allow-list the upload uses, so the two can never disagree
 *  about which types exist. */
const PHOTO_CONTENT_TYPE: Record<string, string> = {
  ...Object.fromEntries(Object.entries(EXT_BY_IMAGE_TYPE).map(([mime, ext]) => [ext, mime])),
  '.jpeg': 'image/jpeg',
};

/**
 * Stream a request body with a PER-CHUNK cap — the same shape as
 * `agent-drop.ts`'s reader and for the same reason: a
 * buffer-then-check would let an oversized upload allocate first and be
 * refused afterwards, which is not a cap at all.
 */
export function readCappedBody(req: IncomingMessage, res: ServerResponse, max: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: Buffer | null) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        sendError(res, 413, 'too_large', `The photo exceeds the ${Math.round(max / (1024 * 1024))} MB limit.`);
        req.destroy();
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}

// ─── Dispatcher (the machine-local scheduler switch) ─────────────────────────

/**
 * What the dashboard needs to answer one question — "is the scheduler on for
 * this machine, and does it cover this project?" — plus the two states that
 * make an installed dispatcher a liar: a STALE install (the CLI moved, so the
 * baked wrapper points somewhere else) and a project that was never registered
 * (manifests exist, the dispatcher ticks, but never looks here — the shape a
 * teammate-synced `automations/` directory arrives in).
 */
interface DispatcherView {
  /** macOS-only in v1; Linux cron is a later backend behind the same seam. */
  supported: boolean;
  platform: string;
  /** Both halves on disk AND booted into launchd — anything less never fires. */
  installed: boolean;
  /** Installed AND byte-current: re-rendering now would reproduce both files. */
  current: boolean;
  bootstrapped: boolean;
  plistPresent: boolean;
  plistCurrent: boolean;
  wrapperPresent: boolean;
  wrapperCurrent: boolean;
  /** The dispatcher would run a DIFFERENT `dreamcontext` than this server. */
  mismatch: boolean;
  resolvedBin: string | null;
  runningBin: string | null;
  logPath: string;
  logSizeBytes: number;
  /** Is THIS project in the machine-local registry the dispatcher walks? */
  projectRegistered: boolean;
  lastTickStartedAt: string | null;
  lastTickCompletedAt: string | null;
  notifier: { supported: boolean; present: boolean; current: boolean };
}

function dispatcherView(check: InstallCheck, contextRoot: string): DispatcherView {
  const installed = check.plistPresent && check.wrapperPresent && check.bootstrapped;
  const notifier = inspectNotifier();
  const heartbeat = readDispatcherHeartbeat();
  return {
    supported: process.platform === 'darwin' || process.platform === 'win32',
    platform: process.platform,
    installed,
    current: installed && check.plistCurrent && check.wrapperCurrent,
    bootstrapped: check.bootstrapped,
    plistPresent: check.plistPresent,
    plistCurrent: check.plistCurrent,
    wrapperPresent: check.wrapperPresent,
    wrapperCurrent: check.wrapperCurrent,
    mismatch: check.mismatch,
    resolvedBin: check.resolved.bin,
    runningBin: check.runningBin,
    logPath: check.logPath,
    logSizeBytes: check.logSizeBytes,
    projectRegistered: listRegisteredProjects().includes(dirname(contextRoot)),
    lastTickStartedAt: heartbeat.lastTickStartedAt,
    lastTickCompletedAt: heartbeat.lastTickCompletedAt,
    notifier: {
      supported: notifier.supported,
      present: notifier.bundlePresent,
      current: notifier.bundlePresent && notifier.scriptCurrent,
    },
  };
}

/**
 * GET /api/automations/dispatcher — read-only scheduler state. Writes nothing
 * (`inspectDispatcher` is the same read-only primitive `install --check` uses).
 *
 * MUST be registered before `/api/automations/:slug` for the same reason
 * `/runs` is — a literal sub-path registered after a param route is swallowed
 * by it.
 */
export async function handleAutomationsDispatcherStatus(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    sendJson(res, 200, { dispatcher: dispatcherView(await inspectDispatcher(), contextRoot) });
  } catch (err) {
    console.error('[automations] dispatcher status failed:', err);
    sendError(res, 500, 'dispatcher_status_failed', 'Failed to inspect the automations dispatcher.');
  }
}

/**
 * POST /api/automations/dispatcher/install — turn the scheduler on for this
 * machine. The dashboard half of `dreamcontext automations install`.
 *
 * This does NOT weaken the feature's "ships completely disabled, opt-in only"
 * stance — it adds a second surface for the SAME explicit human opt-in, and
 * nothing about what runs changes: every automation still needs its own
 * machine-local SHA256 approval before the dispatcher will execute it, and the
 * approval tripwire, sleep deference and orphan guard all still live inside
 * the runner. What this route can do is exactly what a user sitting at the CLI
 * can do; it accepts no path, no prompt and no schedule from the request.
 *
 * The only body field is `force`, which mirrors `install --force`: it overrides
 * a resolution MISMATCH (the dispatcher would bake in a different
 * `dreamcontext` than the one serving this request). Without it, a mismatch
 * writes nothing and comes back as a warning for the human to decide on —
 * the same soft refusal the CLI gives.
 *
 * `registerProject` is called here but NOT by the CLI's `install`, deliberately:
 * the CLI registers at `automations create`, which is the only way a manifest
 * reaches disk through it. A dashboard user can be looking at manifests that
 * arrived over brain sync from a teammate, where nothing local ever registered
 * this project — so the dispatcher would tick forever and never look here.
 * Registration is idempotent and carries no execution rights of its own.
 */
export async function handleAutomationsDispatcherInstall(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const body = await parseJsonBody(req);
    const force = body?.force === true;
    const result = await installDispatcher({ force });

    // `installed` is read off the same view the response embeds, so the flag can
    // never contradict the state next to it — and it means "this will actually
    // fire", not "some bytes were written". Two paths write files and still fire
    // nothing: the soft mismatch refusal (writes nothing at all) and a
    // `launchctl bootstrap` that failed after both files landed. Both must come
    // back as NOT installed, with the reason in `warnings`.
    const view = dispatcherView(result.check, contextRoot);
    const installed = view.installed;
    if (installed) registerProject(dirname(contextRoot));

    // The notifier rides install for the same reason it does in the CLI:
    // building a bundle means osacompile + codesign + lsregister, which has no
    // business running while an automation is trying to finish. A failure is
    // never fatal — runs fall back to a generic system icon and still notify.
    let notifierBuilt = false;
    let notifierReason: string | null = null;
    if (installed) {
      const built = buildNotifierApp();
      notifierBuilt = built.built;
      notifierReason = built.built ? null : built.reason;
      if (built.built) {
        // Prime macOS's permission prompt NOW, while a human is at the screen
        // and has just clicked something. macOS does not error on an
        // unauthorised notification — it files it away invisibly, so without
        // this the first real failure of an unattended run is a notification
        // that never appears and never explains itself.
        notifyViaBundle('dreamcontext', 'Notifications are set up. Allow them if macOS just asked.', undefined, {
          sound: NOTIFY_SOUND_OK,
        });
      }
    }

    sendJson(res, 200, {
      installed,
      method: result.method,
      warnings: result.warnings,
      notifier: { built: notifierBuilt, reason: notifierReason },
      dispatcher: view,
    });
  } catch (err) {
    if (err instanceof AutomationError) {
      // Unsupported platform / unresolvable CLI — a refusal with a reason the
      // user can act on, not a server fault.
      sendError(res, 400, 'install_rejected', err.message);
      return;
    }
    console.error('[automations] dispatcher install failed:', err);
    sendError(res, 500, 'install_failed', 'Failed to install the automations dispatcher.');
  }
}

/**
 * POST /api/automations/dispatcher/uninstall — turn the scheduler back off.
 * Boots the agent out and deletes the plist + wrapper; approvals, manifests and
 * run history are all left untouched (uninstall removes the scheduler, not the
 * automations), exactly as the CLI verb does.
 */
export async function handleAutomationsDispatcherUninstall(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const result = await uninstallDispatcher();
    const notifier = removeNotifierApp();
    sendJson(res, 200, {
      bootedOut: result.bootedOut,
      removedPlist: result.removedPlist,
      removedWrapper: result.removedWrapper,
      removedNotifier: notifier.removedBundle,
      dispatcher: dispatcherView(await inspectDispatcher(), contextRoot),
    });
  } catch (err) {
    if (err instanceof AutomationError) {
      sendError(res, 400, 'uninstall_rejected', err.message);
      return;
    }
    console.error('[automations] dispatcher uninstall failed:', err);
    sendError(res, 500, 'uninstall_failed', 'Failed to remove the automations dispatcher.');
  }
}


/**
 * GET /api/automations/attention — the runs that want a human and have not
 * been shown on this machine yet, oldest first, plus the current watermark.
 *
 * READ-ONLY BY DESIGN. It does not advance the watermark; `POST .../ack` does,
 * once the client has actually opened the tabs. A read that consumed would
 * lose the entire window whenever the app was closed or refreshed mid-open,
 * which is the exact moment this exists to cover.
 *
 * Project-wide, like `/questions` and for the same reason: the question a user
 * has when their app opens is "what happened overnight", not "did this one
 * automation need me".
 */
export async function handleAutomationsAttention(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const projectRoot = dirname(contextRoot);
    const since = attentionWatermark(projectRoot);
    // The poll reads the routines' facts for the owner's bar too (uye-bildirim K7): what waits on
    // him lands in the Super's queue as a `routine` item, its one writer being syncRoutineNeeds.
    void syncRoutineNeeds(contextRoot).catch(() => { /* the next poll or sweep reads them again */ });
    sendJson(res, 200, { runs: attentionRuns(contextRoot, since), watermark: since });
  } catch {
    sendError(res, 500, 'attention_failed', 'Failed to read runs needing attention.');
  }
}

/**
 * POST /api/automations/attention/ack — mark everything up to `upTo` as shown.
 *
 * Body is `{ upTo: string }` (an ISO timestamp, normally the newest `at` the
 * client just opened). The advance is MONOTONIC inside `ackAttention`: an
 * older mark than the one on disk is ignored, so two windows acking out of
 * order cannot rewind the watermark and re-open tabs the user already dealt
 * with.
 *
 * This grants nothing and starts nothing — it only ever narrows what a future
 * read returns.
 */
export async function handleAutomationsAttentionAck(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const body = await parseJsonBody(req);
    const upTo = typeof body?.upTo === 'string' ? body.upTo : '';
    if (!upTo || !Number.isFinite(Date.parse(upTo))) {
      sendError(res, 400, 'bad_watermark', 'Body must be { upTo: <ISO timestamp> }.');
      return;
    }
    const projectRoot = dirname(contextRoot);
    ackAttention(projectRoot, upTo);
    sendJson(res, 200, { watermark: attentionWatermark(projectRoot) });
  } catch {
    sendError(res, 500, 'attention_ack_failed', 'Failed to record the watermark.');
  }
}

// ─── The channel ───────────────────────────────────────────────────────────

/**
 * GET /api/automations/threads — the whole `#agents` feed.
 *
 * One message per RUN across every agent, plus the per-slug unread counts the
 * filter chips and the sidebar badge read. MUST be registered before
 * `/api/automations/:slug` — `threads` would otherwise be captured as a slug,
 * the same rule `runs` and `questions` already follow.
 *
 * Reading this NEVER consumes unread. The watermark advances only through the
 * explicit ack below, for the reason `attention` splits the two: a poll that
 * marked things read would clear a badge for a window nobody was looking at.
 */
export async function handleAutomationsThreads(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    // THE RECONCILE CALL SITE. There is no "project opened" lifecycle in this server —
    // `contextRoot` is resolved per request — so the first threads-overview request for a
    // vault in a new process IS that vault's boot. Memoized per contextRoot inside, so the
    // 15-second poll pays for it exactly once; awaited so a restart's "outcome unknown"
    // note is already in the payload the client is about to render.
    await reconcileReplyThreads(contextRoot);
    const url = new URL(req.url ?? '', 'http://localhost');
    const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, FEED_MAX_MESSAGES) : FEED_MAX_MESSAGES;
    // THE RUN SLOTS ride on the feed, one per agent with a run in flight — started
    // from another tab, by "run now", or by an @mention — so the channel knows who is
    // busy without a second poll of its own. Only running jobs: a settled one is not a
    // reason to refuse anything. Scheduler fires and reply turns are not here; the
    // per-slug run lock settles those.
    const runSlots = Object.fromEntries(runningAutomationJobs(contextRoot).map((j) => [
      j.slug, { runId: j.runId ?? null, startedAt: j.startedAt },
    ]));
    // WHO IS WORKING, from each agent's run lock: every turn, whatever started it. This is
    // what the channel and the thread draw as "working"; `runSlots` stays the narrower
    // "which run did this server start" the run-now poll needs.
    const working = agentActivities(contextRoot);
    sendJson(res, 200, { ...buildFeed(contextRoot, { limit }), runSlots, working });
  } catch {
    sendError(res, 500, 'feed_failed', 'Failed to read the agents channel.');
  }
}

/**
 * GET /api/automations/threads/unread → `{ unread, working }`: the rail's badge without the feed's
 * messages (plan yeniden-indirme-kok C3). `working`: a run holds a slot or an agent is mid-turn,
 * which is when the badge polls fast.
 */
export async function handleAutomationsThreadsUnread(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    await reconcileReplyThreads(contextRoot);
    const feed = buildFeed(contextRoot, { limit: 1 });
    const working = runningAutomationJobs(contextRoot).length > 0 || Object.keys(agentActivities(contextRoot)).length > 0;
    sendJson(res, 200, { unread: feed.unreadTotal, working }, req);
  } catch {
    sendError(res, 500, 'feed_failed', 'Failed to read the agents channel.');
  }
}

/**
 * GET /api/automations/:slug/thread?run=<fired-at> — one run's thread, in id
 * order, for the panel that opens from a message.
 *
 * Omitting `run` returns the agent's whole channel — the CLI's `thread` verb
 * without a run, over HTTP.
 */
export async function handleAutomationsThreadGet(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const manifest = getAutomation(contextRoot, params.slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${params.slug}`);
      return;
    }
    const url = new URL(req.url ?? '', 'http://localhost');
    const runId = url.searchParams.get('run') ?? undefined;
    const entries = readThread(contextRoot, params.slug, { runId });
    // The open question this run is stopped on, JOINED here rather than stored on an
    // entry — `choices[]` and `state` live on the question file and would go stale the
    // moment it was answered. The panel renders it inline so answering happens in place
    // instead of sending the reader to another surface.
    const open = allPendingQuestions(contextRoot).find(
      (q) => q.slug === params.slug
        && q.kind === 'flow-hitl'
        && (runId === undefined || q.runFiredAt === runId),
    );
    // The run's whole document — the detail behind the one line the feed shows.
    // Only for a single run: the whole-channel read has no one document to attach.
    const answer = runId === undefined ? null : readRunAnswer(contextRoot, params.slug, runId);
    // THE SAME COUNT the feed row prints, from the same function — the panel's
    // divider and the thread line under the message cannot disagree. `rootId`
    // is the entry the panel draws as the root, so it is not listed again.
    const replies = runId === undefined ? null : threadReplies(entries, answer !== null);
    sendJson(res, 200, {
      slug: params.slug,
      title: manifest.title,
      runId: runId ?? null,
      entries,
      question: open ? { id: open.id, text: open.question, choices: open.choices } : null,
      answer,
      rootId: runId === undefined ? null : threadRootId(entries),
      replyCount: replies?.count ?? 0,
      lastReplyAt: replies?.lastAt ?? null,
      unread: threadUnread(contextRoot, params.slug),
      // What the agent is doing right now, so the thread can say "working" and mark the
      // reader's queued messages. Whole-agent, not per run: the panel compares `runId`.
      working: agentActivity(contextRoot, params.slug),
    });
  } catch {
    sendError(res, 500, 'thread_failed', 'Failed to read that thread.');
  }
}

/**
 * POST /api/automations/threads/read — advance this machine's read watermark.
 *
 * Body is `{ slug, upToId }`. The advance is MONOTONIC inside
 * `markThreadRead`: an older id than the one on disk is ignored, so two
 * windows acking out of order cannot rewind the mark and re-badge messages the
 * user already read.
 *
 * Grants nothing and starts nothing — it only ever narrows what a future read
 * returns, which is why it needs no capability beyond being a local write.
 */
export async function handleAutomationsThreadRead(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const body = await parseJsonBody(req);
    const slug = typeof body?.slug === 'string' ? body.slug : '';
    const upToId = typeof body?.upToId === 'string' ? body.upToId : '';
    if (!slug || !upToId) {
      sendError(res, 400, 'bad_read', 'Body must be { slug, upToId }.');
      return;
    }
    if (!getAutomation(contextRoot, slug)) {
      sendError(res, 404, 'not_found', `Automation not found: ${slug}`);
      return;
    }
    markThreadRead(contextRoot, slug, upToId);
    sendJson(res, 200, { unread: threadUnread(contextRoot, slug) });
  } catch {
    sendError(res, 500, 'thread_read_failed', 'Failed to record the read mark.');
  }
}

/** This run is in flight and leaves no session (`runLeavesNoSession`): nothing can follow it. */
function onOneOffJob(contextRoot: string, manifest: AutomationManifest, runId: string): boolean {
  return runningAutomationJobs(contextRoot).some((j) => j.slug === manifest.slug && j.runId === runId && runLeavesNoSession(manifest, j.override))
    || listRunSidecars(contextRoot, manifest.slug).some((s) => s.fireAt === runId && s.noSession === true);
}

/** Who is calling an agent by name: a person typing right now, or the Super Agent handing a
 *  member a job while the owner has handed the Chat screen over (`super team ask`). */
/** `telegram`: the owner wrote from the member's own bot (W2, plan "Members"). */
export type SayVia = 'dashboard' | 'assistant' | 'super' | 'telegram';

/**
 * An app asking one of its project's agents to do something. Reaches `sayFromApp` only from the
 * server's own paths (`/__dc/team/say`, `POST /api/apps/:slug/say`), never from a say body.
 */
export function sayFromApp(
  contextRoot: string,
  input: { slug: string; text: string; app: AppRunBrief },
): SayResult {
  const slug = input.slug.trim();
  const text = input.text.trim();
  if (!slug || !text) return sayRefusal(400, 'bad_say', 'Body must be { member, text }.');
  if (text.length > SAY_MAX_CHARS) return sayRefusal(400, 'say_too_long', `Keep it under ${SAY_MAX_CHARS} characters.`);
  try {
    // The agent's CALL target, never `memberCallState`: that reads the slot, where a same-named
    // automation stands in front of the agent, and an app must not fire a scheduled job.
    const manifest = getRunTarget(contextRoot, slug, 'agent');
    if (!manifest) return sayRefusal(404, 'not_found', `There is no agent "${slug}" in this project.`);
    if (isUnsplitScheduled(contextRoot, slug)) {
      return sayRefusal(409, 'say_unsplit', `${manifest.title} is one scheduled job, not a member an app can call. Make it a team member first.`);
    }
    if (!manifest.enabled) return sayRefusal(409, 'say_disabled', `${manifest.title} is turned off. Turn it on to call it.`);
    // The runner's own question: a change waiting for the card leaves it callable on its approved text.
    const verdict = approvedTarget(dirname(contextRoot), manifest, undefined, 'run').verdict;
    if (!verdict.approved && verdict.reason === 'not_owner') {
      return sayRefusal(403, 'not_owner', `${manifest.agentTitle || manifest.title} belongs to ${ownerLabel(verdict.owner)}, so it is read-only here.`);
    }
    if (!verdict.approved) {
      return sayRefusal(409, 'say_unapproved', `${manifest.title} is not approved to run on this machine yet. Approve it on the AI Team page, then ask again.`);
    }
    // ── synchronous from here to the job start, as in `sayToAgent` ──
    // Always a fresh run in its own session, beside whatever the agent is doing: a bound session
    // is the owner's conversation, not the app's. Its `runId` is this request's alone.
    const full = atLiveLimit();
    if (full) return full;
    const fireAt = freshFireAt(contextRoot, slug);
    const runId = fireAt.toISOString();
    const ask = appendThreadEntry(contextRoot, slug, { runId, kind: 'user', text: displayText(contextRoot, text), via: 'app', app: input.app.slug, now: fireAt });
    const { job, started } = startAutomationJob(contextRoot, slug, { text, fireAt, target: 'agent', app: input.app });
    return { ok: true, status: 200, body: { job: { ...job, kind: 'run' }, started, runId, entryId: ask.id, slug } };
  } catch (err) {
    if (err instanceof AutomationError) return sayRefusal(400, 'say_refused', err.message);
    throw err;
  }
}

/** A legacy file that is its own scheduled job: its agent has no call target of its own. */
function isUnsplitScheduled(contextRoot: string, slug: string): boolean {
  const path = automationPath(contextRoot, slug);
  if (!pathOccupied(path)) return false;
  try {
    const parts = readManifestParts(path);
    return parts.kind === 'legacy' && parts.legacy.mode !== 'call';
  } catch {
    return false;
  }
}

export type SayResult =
  | { ok: true; status: 200; body: Record<string, unknown> }
  | { ok: false; status: 400 | 403 | 404 | 409 | 429; code: string; message: string };

const sayRefusal = (status: 400 | 403 | 404 | 409 | 429, code: string, message: string): SayResult =>
  ({ ok: false, status, code, message });

/** The one bound on parallel work, machine-wide and never per member: refused before anything
 *  reaches a thread. Null while there is room. */
function atLiveLimit(): SayResult | null {
  return liveTurnCount() >= MAX_LIVE_CHILDREN
    ? sayRefusal(429, 'say_at_limit', `${MAX_LIVE_CHILDREN} jobs are already running. Try again when one finishes.`)
    : null;
}

/**
 * Call ONE agent by name: the body of `POST /threads/say`, shared with the Assistant's
 * `agent` verb so both keep the same refusals in the same order (disabled, then
 * unapproved). A member at work is no refusal: this is a new question in its own session. `via` is the thread entry's provenance; `board` is the
 * whiteboard the message came from, checked to exist and passed on to the run.
 *
 * SYNCHRONOUS ON PURPOSE: the thread write and the job start must not be split by an
 * `await` (see `handleAutomationsSay`). An `AutomationError` becomes a
 * `400 say_refused`; anything else throws to the caller.
 */
export function sayToAgent(
  contextRoot: string,
  input: {
    slug: string; text: string; via: SayVia; board?: string | null;
    /** The owner's temporary model for this message, already validated against the
     *  model list (`parseModelOverride`). It reaches this message's spawn only. */
    override?: SpawnModelOverride | null;
  },
): SayResult {
  const slug = input.slug.trim();
  const text = input.text.trim();
  const via = input.via;
  if (!slug || !text) return sayRefusal(400, 'bad_say', 'Body must be { slug, text }.');
  if (text.length > OWNER_TEXT_MAX_CHARS) {
    return sayRefusal(400, 'say_too_long', `Keep it under ${OWNER_TEXT_MAX_CHARS} characters.`);
  }
  const board = readBoard(contextRoot, input.board);
  if (board === undefined) return sayRefusal(400, 'bad_board', 'That whiteboard does not exist in this project.');
  try {
    // ONE reading of the member (team-roster.ts `memberCallState`): the Super Agent's team list
    // and this verb judge the same slot the same way, so they can never disagree.
    //
    // The approval is checked HERE as well as inside the runner, and not as a duplicate: the
    // runner's check stops the run, this one stops the MESSAGE. Without it an
    // unapproved agent leaves the owner's words sitting in the channel under
    // an answer that is only ever going to be "it is not approved".
    const call = memberCallState(contextRoot, slug);
    const manifest = call.manifest;
    if (call.state === 'missing' || !manifest) return sayRefusal(404, 'not_found', `Automation not found: ${slug}`);
    if (call.state === 'off') {
      return sayRefusal(409, 'say_disabled', `${manifest.title} is turned off. Turn it on to call it.`);
    }
    const verdict = call.verdict!;
    if (!verdict.approved && verdict.reason === 'not_owner') {
      return sayRefusal(403, 'not_owner', `${manifest.agentTitle || manifest.title} belongs to ${ownerLabel(verdict.owner)}, so it is read-only here: only its owner talks to it.`);
    }
    if (!verdict.approved) {
      return sayRefusal(
        409, 'say_unapproved',
        `${manifest.title} is not approved on this machine yet. Approve it, then ask again.`,
      );
    }
    // The thread keeps what a human reads (`[title]` for each dragged element); the run
    // gets the RAW text and expands it fresh, so it reads each element as it is now.
    const shown = displayText(contextRoot, text);
    const boardOpt = board ? { board } : {};
    const overrideOpt = input.override ? { override: input.override } : {};
    // ── synchronous from here to the job start ──
    // Every new message is its own job: its own run id, its own session, started now, however
    // much this member is already doing, a scheduled member too (it reads its recent thread). A
    // follow-up in an existing conversation is a reply (`POST /:slug/thread/reply`), and only
    // that queues, behind its own conversation.
    const full = atLiveLimit();
    if (full) return full;
    const fireAt = freshFireAt(contextRoot, slug);
    const runId = fireAt.toISOString();

    const ask = appendThreadEntry(contextRoot, slug, { runId, kind: 'user', text: shown, via, now: fireAt });
    const { job, started } = startAutomationJob(contextRoot, slug, { text, fireAt, ...boardOpt, ...overrideOpt });
    // Unreachable (an ask always starts), and handled anyway: the ask is already on
    // disk at this point, so a job that was NOT started would leave it in the channel
    // with nothing coming, and that message would read "running" for ever.
    if (!started) {
      appendThreadEntry(contextRoot, slug, {
        runId, kind: 'system', event: 'skipped', via,
        text: 'It did not run. This agent was already running.',
      });
    }
    return { ok: true, status: 200, body: { job: { ...job, kind: 'run' }, started, runId, entryId: ask.id, slug, mode: manifest.mode } };
  } catch (err) {
    if (err instanceof AutomationError) return sayRefusal(400, 'say_refused', err.message);
    throw err;
  }
}

/**
 * POST /api/automations/threads/say — the `#agents` composer, and an agent card on a
 * whiteboard. Call ONE agent by name with a message, and post that message into the
 * channel as the thing its run answers.
 *
 * Body is `{ slug, text, board? }`. MUST be registered before `/api/automations/:slug`
 * for the same reason `threads` is.
 *
 * THIS IS THE ONE PLACE A REQUEST BODY REACHES A RUN'S PROMPT, and the
 * sibling `POST /:slug/run` documents that it deliberately does not. The
 * difference is what the two carry: `run` replays stored, approved
 * configuration, so a body there would be an edit nobody reviewed, while this
 * route carries a sentence a person is typing right now — authorisation in the
 * present tense. `runAutomation` still re-checks approval, the sleep lock and
 * the orphan guard, and the ask lands in the prompt fenced and labelled as
 * speech (`buildAskBlock`), never as the job description.
 *
 * The body's optional `model` / `effort` (the AI Team's temporary model) is the SECOND
 * present-tense input, for the same reason: the owner picking a model for the message they
 * are sending. It is checked against the model list (`parseModelOverride`, 400 `bad_model`),
 * reaches this message's spawn only, and is never written to the manifest, so the approved
 * envelope of every scheduled fire stays exactly what was approved.
 *
 * ORDER MATTERS AND THERE IS NO `await` INSIDE IT. The thread write and the job
 * start run as one synchronous block (`sayToAgent`), so a question can never sit in
 * the channel with nothing answering it. The ask is written FIRST so it is the run's opening
 * entry — the feed keys the exchange on that, and it is also what makes the
 * message appear the instant the composer's request returns instead of on the
 * next poll.
 */
export async function handleAutomationsSay(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const body = await parseJsonBody(req);
    const picked = parseModelOverride(body, agentModelChoices());
    if (!picked.ok) {
      sendError(res, 400, 'bad_model', picked.message);
      return;
    }
    const result = sayToAgent(contextRoot, {
      slug: typeof body?.slug === 'string' ? body.slug : '',
      text: typeof body?.text === 'string' ? body.text : '',
      via: 'dashboard',
      board: body?.board as string | null | undefined,
      override: picked.override,
    });
    // A member chat typed on this Mac: back at the Mac (lib/telegram/back-at-mac.ts).
    if (result.ok && typeof body?.text === 'string') noteMacOwnerInput(req, body.text);
    if (result.ok) sendJson(res, result.status, result.body);
    else sendError(res, result.status, result.code, result.message);
  } catch {
    sendError(res, 500, 'say_failed', 'Failed to send that to the channel.');
  }
}

/**
 * Continue ONE run's own conversation: the body of `POST /:slug/thread/reply`, shared with the
 * Super Agent's `team ask` (plan-r10 1b) so both keep the same refusals in the same order.
 *
 *  - `via` is stamped on the thread entry: Super's words are never filed as the owner's;
 *  - it checks the machine-wide live limit (`atLiveLimit`, 429 `say_at_limit`), the owner's reply
 *    included (a deliberate change: the reply route never asked it);
 *  - it never ANSWERS a question on purpose: a caller that must not answer (Super) checks the run
 *    has none pending before it calls (`answers` says whether this reply did).
 *
 * SYNCHRONOUS ON PURPOSE, like `sayToAgent`: the thread write and the job start are one block.
 */
export function replyToAgent(
  contextRoot: string,
  input: {
    slug: string; runId: string; text: string; via: SayVia; board?: string | null;
    override?: SpawnModelOverride | null;
    /** From a Threads box: the message's own id, kept with its entry. */
    sayId?: string;
  },
): SayResult {
  const slug = input.slug;
  const manifest = getAutomation(contextRoot, slug);
  if (!manifest) return sayRefusal(404, 'not_found', `Automation not found: ${slug}`);
  // The runner's own question: a change waiting for the card leaves it working on its approved text.
  const verdict = approvedTarget(dirname(contextRoot), manifest, undefined, 'run').verdict;
  if (!verdict.approved && verdict.reason === 'not_owner') {
    return sayRefusal(403, 'not_owner', `${manifest.agentTitle || manifest.title} belongs to ${ownerLabel(verdict.owner)}, so it is read-only here.`);
  }
  if (!manifest.enabled) return sayRefusal(409, 'reply_disabled', `${manifest.title} is turned off. Turn it on to reply.`);
  if (!verdict.approved) return sayRefusal(409, 'reply_unapproved', `${manifest.title} is not approved on this machine yet. Approve it, then reply again.`);
  const text = input.text.replace(/\0/g, '').trim();
  if (!text) return sayRefusal(400, 'bad_text', 'A reply needs something to say.');
  if (text.length > OWNER_TEXT_MAX_CHARS) return sayRefusal(400, 'bad_text', `Keep it under ${OWNER_TEXT_MAX_CHARS} characters.`);

  // `runId` becomes BOTH a thread grouping key and a `DREAMCONTEXT_AUTOMATION_RUN` env
  // value on a bypassPermissions child, so it is validated for shape AND for identity.
  const runId = input.runId.trim();
  const parsed = new Date(runId);
  if (!runId || Number.isNaN(parsed.getTime()) || parsed.toISOString() !== runId) {
    return sayRefusal(400, 'bad_run', 'That run id is not a timestamp this channel wrote.');
  }
  // THIS RUN'S OWN CONVERSATION, and this is a correctness rule rather than a convenience
  // one: an agent has several conversations at once, so the reply reaches the session of
  // the run it was typed under (`sessionForRun`), and the words can never be filed under one
  // thread while reaching another. An older run that names no session, and is not in flight,
  // has nothing to continue.
  const newest = listThreadRuns(contextRoot, slug, 1)[0]?.runId ?? null;
  if (newest !== runId && !sessionForRun(contextRoot, slug, runId, undefined, false) && !runIsActive(agentActivity(contextRoot, slug), runId)) {
    return sayRefusal(409, 'stale_run', 'This conversation moved on. Reply on the newest run.');
  }
  // THE MACHINE-LOCAL BINDING IS THE AUTHORITY. Null means no run on THIS machine ever
  // produced a session, so nothing here could carry the reply — and a reply that will
  // never execute must not be left in the channel looking delivered.
  // A run in flight is the exception: it is about to bind the session this reply queues for.
  if (onOneOffJob(contextRoot, manifest, runId)) {
    return sayRefusal(409, 'say_busy', `${manifest.title} is on a one-off job. Try again when it finishes.`);
  }
  if (!latestBoundSession(slug) && !agentActivity(contextRoot, slug)) {
    return sayRefusal(409, 'not_bound', `${manifest.title} has no session to talk to yet. It needs one finished run on this machine first.`);
  }
  // A pending `flow-hitl` question is NOT a refusal: the reply is its answer
  // (`startAutomationReplyJob` routes it through `resumeWithAnswer`). Only the
  // manifest-diff `approval` ask still refuses, because it takes a decision, not prose.
  if (pendingQuestion(contextRoot, slug)?.kind === 'approval') {
    return sayRefusal(409, 'question_pending', `${manifest.title} is waiting for you to approve its changes, so answer that first.`);
  }
  // No up-front "still running" refusal either: the job WAITS for this conversation and
  // delivers the reply the moment the turn ahead of it ends.
  const full = atLiveLimit();
  if (full) return full;

  const superWords = input.via === 'super';
  // An answer to a question its run waits on is that job's own turn, already watched. Super's
  // words never answer one (`noAnswer`).
  const answers = !superWords && pendingQuestionOfRun(contextRoot, slug, runId) !== null;
  // ── synchronous from here to the job start ──
  // The thread stores what a human reads; the resume re-expands the raw text fresh.
  const entry = appendThreadEntry(contextRoot, slug, { runId, kind: 'user', text: displayText(contextRoot, text), via: input.via, ...(input.sayId ? { sayId: input.sayId } : {}) });
  const job = startAutomationReplyJob(contextRoot, slug, {
    runId, text, entryId: entry.id, ...(input.board ? { board: input.board } : {}),
    ...(input.override ? { override: input.override } : {}),
    // Super's words are never the owner's answer, not even to a question asked while they wait.
    ...(superWords ? { noAnswer: true } : {}),
  });
  return {
    ok: true, status: 200,
    body: { entry, job: { id: job.id, status: job.status, kind: 'reply', phase: job.phase }, answers, runId, entryId: entry.id, slug, queued: job.phase === 'waiting' },
  };
}

/**
 * POST /api/automations/:slug/thread/reply — a human's reply into one run's own session.
 *
 * Body is `{ text, runId, board? }`. Answers `202 { entry, job }` and lets the client poll
 * `reply-job/:id`: the resume spawns a detached child that may run for the automation's
 * whole timeout, and holding an HTTP socket open for that is not a thing to do.
 *
 * THE ORDER OF THE REFUSALS IS LOAD-BEARING, and the first three are not decoration:
 * `resumeWithMessage` re-checks neither `enabled` nor APPROVAL, and what it spawns is a
 * `bypassPermissions` child on an approved manifest's session. So a reply to an agent
 * whose approval has since been revoked would otherwise run with the authority of the
 * approval it no longer has. The same two rungs guard `handleAutomationsSay` above, for
 * the same reason and in the same order.
 *
 * Every refusal after those carries the SERVER'S OWN SENTENCE — the strings in
 * `verdict.ts` are already written for a human to read, and a generic "failed" here would
 * be strictly less true.
 */
export async function handleAutomationsThreadReply(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const slug = params.slug;
    const manifest = getAutomation(contextRoot, slug);
    if (!manifest) {
      sendError(res, 404, 'not_found', `Automation not found: ${slug}`);
      return;
    }
    if (refuseNotOwner(res, manifest)) return;
    if (!manifest.enabled) {
      sendError(res, 409, 'reply_disabled', `${manifest.title} is turned off. Turn it on to reply.`);
      return;
    }
    if (!approvedTarget(dirname(contextRoot), manifest, undefined, 'run').verdict.approved) {
      sendError(
        res, 409, 'reply_unapproved',
        `${manifest.title} is not approved on this machine yet. Approve it, then reply again.`,
      );
      return;
    }

    const body = await parseJsonBody(req);
    const text = typeof body?.text === 'string' ? body.text.replace(/\0/g, '').trim() : '';
    if (!text) {
      sendError(res, 400, 'bad_text', 'A reply needs something to say.');
      return;
    }
    if (text.length > OWNER_TEXT_MAX_CHARS) {
      sendError(res, 400, 'bad_text', `Keep it under ${OWNER_TEXT_MAX_CHARS} characters.`);
      return;
    }
    const board = readBoard(contextRoot, body?.board);
    if (board === undefined) {
      sendError(res, 400, 'bad_board', 'That whiteboard does not exist in this project.');
      return;
    }
    // The temporary model, as on `say`: this reply's resume only, never the manifest.
    const picked = parseModelOverride(body, agentModelChoices());
    if (!picked.ok) {
      sendError(res, 400, 'bad_model', picked.message);
      return;
    }

    const runId = typeof body?.runId === 'string' ? body.runId.trim() : '';
    const r = replyToAgent(contextRoot, {
      slug, runId, text, via: 'dashboard',
      ...(board ? { board } : {}),
      ...(picked.override ? { override: picked.override } : {}),
    });
    if (!r.ok) {
      sendError(res, r.status, r.code, r.message);
      return;
    }
    // His reply in a member chat, typed on this Mac: back at the Mac (lib/telegram/back-at-mac.ts).
    noteMacOwnerInput(req, text);
    const out = r.body as { entry: ThreadEntry; job: { id: string; status: string }; answers: boolean };
    // The owner's own words on a team job's run: the Super Agent hears them (route-only; Super's
    // own follow-up is recorded once by `team-ask`).
    if (!out.answers) noteTeamFollowUp(contextRoot, { member: slug, runId, entryId: out.entry.id, jobId: out.job.id, text: out.entry.text });
    sendJson(res, 202, { entry: out.entry, job: { id: out.job.id, status: out.job.status } });
  } catch (err) {
    if (err instanceof AutomationError) {
      sendError(res, 400, 'reply_refused', err.message);
      return;
    }
    sendError(res, 500, 'reply_failed', 'Failed to deliver that reply.');
  }
}

/**
 * GET /api/automations/reply-job/:id — poll one reply turn.
 *
 * A 404 is TERMINAL for the client, not a retry: it means this server no longer knows
 * the job, which happens when the process restarted mid-reply. The poller stops and says
 * delivery is unknown rather than spinning against an id nothing will ever answer; the
 * thread itself is closed by reconciliation on the next overview request.
 *
 * MUST be registered above `/api/automations/:slug` — `reply-job` would otherwise be
 * captured as a slug, the same ordering rule `runs`, `questions` and `threads` follow.
 */
export async function handleAutomationsReplyJob(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  _contextRoot: string,
): Promise<void> {
  const job = currentReplyJob(params.id ?? '');
  if (!job) {
    sendError(res, 404, 'job_unknown', 'That reply is no longer being tracked on this machine.');
    return;
  }
  sendJson(res, 200, { job });
}
