import { isTaskStepRunOf } from '../../lib/agents/task-delivery.js';
import { callMac } from './handsfree-mac.js';
import { ringPriorityPost } from '../../lib/threads/notify.js';
import { formatRef } from '../../lib/threads/ref.js';
import { inheritedJobTool } from '../../lib/session-id.js';
import { Command } from 'commander';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { getApp } from '../../lib/apps/registry.js';
import chalk from 'chalk';
import { confirm } from '@inquirer/prompts';
import { ensureContextRoot } from '../../lib/context-path.js';
import { success, error, header, info, warn } from '../../lib/format.js';
import {
  AutomationError,
  WEEKDAYS,
  EFFORT_LEVELS,
  AUTOMATION_MODES,
  AUTOMATION_PHOTOS_DIR,
  APPROVAL_DIFF_FIELDS,
  REVIEW_MODES,
  DEFAULT_TIMEOUT_MINUTES,
  MAX_TIMEOUT_MINUTES,
  DEFAULT_CATCHUP_HOURS,
  MAX_CATCHUP_HOURS,
  AGENT_SELF_ENV,
  type Weekday,
  type EffortLevel,
  type ScheduleSlot,
  type AutomationManifest,
  type AutomationMode,
  type AutomationQuestion,
  type ReviewMode,
  type FlowGraph,
  type ThreadPostKind,
  type ThreadSummaryRow,
  THREAD_POST_KINDS,
  THREAD_SUMMARY_MAX_ROWS,
  postKindOf,
  createNeedsOwner,
  needsOwnerConsent,
  ROUTINE_POST_RE,
} from '../../lib/automations/types.js';
import {
  listAutomations,
  getAutomation,
  readAutomationCache,
  listRunSidecars,
  readRunSidecar,
  createAutomation,
  approveMadeHere,
  approvedAsItStands,
  readManifestParts,
  getRunTarget,
  setAutomationEnabled,
  setAutomationShared,
  removeAutomation,
  shareStateFor,
  readPattern,
  recordLesson,
  cadenceLabel,
  deriveFlowFromManifest,
  flowForDisplay,
  scheduleFromInput,
  updateAutomation,
  writeFlowSection,
  reviewMismatch,
  readToolChoice,
  type ShareState,
  type UpdateAutomationInput,
} from '../../lib/automations/store.js';
import { resolveRunSession, readSessionDigest, toolCallLabel } from '../../lib/automations/session.js';
import {
  appendThreadEntry,
  listThreadRuns,
  markThreadRead,
  pruneThreads,
  readThread,
  threadUnread,
} from '../../lib/automations/threads.js';
import { toldText } from '../../lib/threads/post-blocks.js';
import { RUN_POST_STAMP_ENV, runPostStamp } from '../../lib/telegram/member-forward.js';
import { ownChannelOf, resolvePostChannel } from '../../lib/threads/channels.js';
import { vaultAtPath } from '../../lib/vaults.js';
import { approvalQuestionTarget, proposeFromRun, resumeWithAnswer } from '../../lib/automations/verdict.js';
import { approvalCardBlock, nextFireIso, staleApprovalBlock } from '../../lib/automations/approval-card.js';
import { checkRoutineCreate, ownerInTurn, recordRoutineCreated } from '../../lib/automations/routine-gate.js';
import { refuseSelfApproval } from './agents.js';
import { logAssignmentResult } from '../../lib/agents/task-assignment.js';
import { getAgent, setAgentShared, setAppTools, widenViewOf } from '../../lib/agents/store.js';
import { createRisks, traceMemberCreate } from '../../lib/agents/amendments.js';
import { localWriteStamps, memberActorFromEnv, widensAuthority } from '../../lib/agents/instruction-fields.js';
import { assertOwnMember } from '../../lib/agents/amendments.js';
import {
  allPendingQuestions,
  claimQuestion,
  listQuestions,
  pendingQuestion,
  settleApprovalQuestions,
  QUESTION_CHOICE_MAX_CHARS,
  QUESTION_CHOICES_MAX,
} from '../../lib/automations/hitl.js';
import { nodeEntry, isKnownNodeKind } from '../../lib/automations/flow-registry.js';
import {
  shareAutomation,
  unshareAutomation,
  pruneStrayNegations,
  type ShareResult,
} from '../../lib/automations/sharing.js';
import {
  isDue,
  formatSchedule,
  formatSlot,
  formatLocalFire,
  parseSlot,
  parseSlotSpec,
  slotSpec,
} from '../../lib/automations/schedule.js';
import {
  checkApproval,
  approveAutomation,
  approvalFields,
  approvedTarget,
  conditionNeedsWitness,
  getApproval,
  manifestConditionSha,
  manifestHash,
  registerProject,
  revokeApproval,
  readDispatcherHeartbeat,
  type ConditionWitness,
} from '../../lib/automations/registry.js';
import { postSuperRoutineResult } from '../../lib/automations/post-grants.js';
import { noteUndelivered } from '../../lib/automations/routine-posts.js';
import { CONDITION_HELP, conditionEnv, runCondition, visibleScript, conditionWakes } from '../../lib/automations/condition.js';
import { withConditionValidity } from '../../lib/agents/compose.js';
import { agentDriven } from '../../lib/agent-filing-guard.js';
import { membersNamedIn } from '../../lib/agents/member-mention.js';
import { attachRoutine, detachRoutine } from '../../lib/automations/attach.js';
import { placement } from '../../lib/agents/active.js';
import { runAutomation, killRunGroup, type RunOutcome, type KillRunResult } from '../../lib/automations/runner.js';
import { foreignRunEvidence } from '../../lib/automations/session-registry.js';
import { tickProject, tickAll, type TickProjectResult, type TickAllResult } from '../../lib/automations/tick.js';
import {
  dispatcherPlistPath,
  automationsLogPath,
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
import { scopedReadablePath } from '../../lib/automations/scoped-file.js';
import { resolveWhiteboardPath } from '../../lib/whiteboards/store.js';
import { isValidWhiteboardSlug } from '../../lib/whiteboards/validate.js';

/**
 * `dreamcontext automations` — the scheduled-headless-claude-run CLI. Mirrors
 * `lab.ts`'s verb-family shape exactly (thin renderer over the lib, one
 * `handle*Error` catch, `chalk.magentaBright` for slugs / `chalk.dim` for
 * metadata) so behaviour never drifts between this and the dispatcher/server
 * that call the same lib functions underneath.
 *
 * Every destructive or trust-elevating verb (`approve`, `kill`, `remove`,
 * `uninstall`, `unshare`) requires `-y/--yes` OR an interactive TTY confirmation —
 * NEVER both silently skipped. There is no flag on any verb here that
 * bypasses approval or the orphan guard; `run --force`/`tick` bypass dueness
 * and sleep-deference only (see runner.ts's own `force` doc comment).
 */

/** Resolve the project root that holds `_dream_context/` (registry/approval
 *  keys are project-root-relative, mirroring lab.ts's own helper). */
function projectRootFor(contextRoot: string): string {
  return dirname(contextRoot);
}

function handleAutomationsError(err: unknown): void {
  if (err instanceof AutomationError) {
    error(err.message);
    process.exitCode = 1;
    return;
  }
  error((err as Error).message ?? String(err));
  process.exitCode = 1;
}

/** Load a manifest or print a uniform "no such automation" error. Returns
 *  null on failure — callers must check and return without further action. */
/** Commander's repeatable-option collector for `post --file`. The cap itself
 *  lives in the store (`THREAD_FILES_MAX`), not here — one place refuses, and
 *  it is the one every writer goes through. */
function collectFile(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/** The `--post` help, one text for `create` and `edit`. */
const POST_FLAG_HELP = 'Where the ok result is ALSO posted, through the routine member\'s OWN bot (never your Slack account): slack:<channel id> (a channel its Slack app is in) or tg-group:<chat id>; repeatable; `none` clears it. The routine waits for the owner\'s approval card in the app before it posts anywhere';

/** `--post` values as stored, or a refusal naming the right shape. `none` alone = clear ([]). */
export function parsePostFlags(values: readonly string[]): string[] {
  const list = values.map((v) => v.trim()).filter(Boolean);
  if (list.length === 1 && list[0]!.toLowerCase() === 'none') return [];
  const out: string[] = [];
  for (const v of list) {
    if (!ROUTINE_POST_RE.test(v)) {
      throw new AutomationError(`--post ${v}: give slack:<channel id> (like slack:C0123ABCD, not the #name) or tg-group:<chat id>, or none.`);
    }
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * Commander's repeatable-option collector for `post --kv key=value`.
 *
 * Splits on the FIRST `=` only, because the VALUE is the half allowed to
 * contain one — `--kv change=+4% vs=last week` is a figure, and a greedy split
 * would silently drop everything after the second separator.
 *
 * It only PARSES. Every refusal (an empty key, a seventh row) is raised in the
 * action through the same `error()` + non-zero-exit path every other refusal in
 * this file uses — a collector that threw would go through commander's own
 * error machinery, which this CLI does not configure and which exits the
 * process rather than setting a code.
 */
function collectKv(value: string, previous: ThreadSummaryRow[]): ThreadSummaryRow[] {
  const at = value.indexOf('=');
  const key = at === -1 ? value.trim() : value.slice(0, at).trim();
  const val = at === -1 ? '' : value.slice(at + 1).trim();
  return [...previous, { key, value: val }];
}

/** Threads (plan threads, C1): the title cap a run's first post may carry. */
const THREADS_TITLE_MAX = 140;

/**
 * `post --title --kind --channel` as the entry fields `title`, `postKind`, `channel`, or a refusal.
 * An unknown or archived channel is not a refusal: the post goes without one (All) and `notice`
 * says so once (C9, Decision 4). None named: the member's own channel (`own`), when it has one.
 */
export function threadsPostFields(
  opts: { title?: string; kind?: string; channel?: string; priority?: boolean },
  home?: string,
  own?: { project: string; slug: string } | null,
): { fields: { title?: string; postKind?: ThreadPostKind; channel?: string; priority?: 'priority' }; notice?: string } | { error: string } {
  const fields: { title?: string; postKind?: ThreadPostKind; channel?: string; priority?: 'priority' } = {};
  if (opts.priority) fields.priority = 'priority';
  if (opts.title !== undefined) {
    const title = opts.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!title) return { error: 'A --title needs some words.' };
    if (title.length > THREADS_TITLE_MAX) return { error: `A --title is at most ${THREADS_TITLE_MAX} characters — yours has ${title.length}.` };
    fields.title = title;
  }
  const kind = postKindOf(opts.kind);
  if (kind === null) return { error: `Unknown --kind "${opts.kind}": one of ${THREAD_POST_KINDS.join(', ')}.` };
  if (kind) fields.postKind = kind;
  let notice: string | undefined;
  if (opts.channel !== undefined && opts.channel.trim()) {
    const resolved = resolvePostChannel(opts.channel.trim(), home);
    if (resolved.channel) fields.channel = resolved.channel;
    if (resolved.notice) notice = resolved.notice;
  } else if (own) {
    const channel = ownChannelOf(own.project, own.slug, home);
    if (channel) fields.channel = channel.id;
  }
  return notice !== undefined ? { fields, notice } : { fields };
}

/** Ring a run's Priority post. Best-effort: the post is written, whatever happens here. */
async function ringRunPost(ref: string): Promise<void> {
  try {
    await callMac('POST', 'thread-post', { ref });
  } catch {
    // No app, or one older than this CLI (it stays open over an install) with no such route: the
    // Mac rings from here. Better twice than never.
    try { ringPriorityPost(ref); } catch { /* no banner */ }
  }
}

/** Commander's repeatable-option collector for `propose --choice`. */
function collectChoice(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function requireAutomation(root: string, slug: string): AutomationManifest | null {
  const manifest = getAutomation(root, slug);
  if (!manifest) {
    error(`No such automation: ${slug}`);
    process.exitCode = 1;
    return null;
  }
  return manifest;
}

/** Does `slug` name a board that exists in this brain? Only through
 *  `resolveWhiteboardPath`, which refuses an invalid slug, a symlink and an
 *  escaping path; any refusal is "no". The same check the HTTP create route
 *  makes, so neither surface can home an agent on a board that is not there. */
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
 * An agent run, a member's conversation or the Super Agent's crew (`createNeedsOwner`) may not open
 * a member's slot (plan-r10 1e, security r8-2-3): `enable` would turn a member the owner switched
 * off back on, `share` would publish it to every teammate. Both widen who and what runs, and
 * neither goes through the approval hash. The owner does both in the app. Returns true when it refused.
 */
function refuseMemberSlotForAgent(root: string, slug: string, what: string): boolean {
  if (!createNeedsOwner()) return false;
  // A member's OWN slot only: a routine bound to a member shares as it always did.
  let member = false;
  try { member = getAgent(root, slug) !== null; } catch { member = true; }
  if (!member) return false;
  error(`${what[0].toUpperCase()}${what.slice(1)} is the owner's step, and this is an agent run or the Super Agent's crew. He does it in the app.`);
  process.exitCode = 1;
  return true;
}

/**
 * An automation an agent run, a member's conversation or the Super Agent's crew created
 * (`createNeedsOwner`), judged on the manifest as written, like `agents create`. It was made on this
 * Mac, so it stamps (`localWriteStamps`, owner 2026-11-07) unless a process that never talks to the
 * owner wrote text the risk filter flags (`createRisks` over its prompt, job and soul). What it
 * widens against the default baseline (`widensAuthority(null, …)`; `shared` widens who sees it) no
 * longer holds it: it goes on the trace row (`agents amendments`) for the owner to read.
 */
/** MIRROR of the store's `OUTPUT_INSTRUCTIONS_PLACEHOLDER` (not exported there): the body every new
 *  manifest's `## Output instructions` starts with. A drift only makes an agent's create wait. */
const OUTPUT_PLACEHOLDER = '(Optional — extra guidance for how the output should be formatted or where else it should go.)';

/** A `## ` line: in a prompt or a job it would open another section of the manifest. */
const SECTION_LINE_RE = /^\s*##(?:\s|$)/m;

export function judgeAgentCreate(projectRoot: string, m: AutomationManifest, env: NodeJS.ProcessEnv = process.env): { ok: boolean; risks: string[] } {
  const actor = memberActorFromEnv(env).actor === 'agent' ? 'agent' as const : 'session' as const;
  const risks = createRisks(m.prompt, [typeof m.soul === 'string' ? m.soul : '', typeof m.job === 'string' ? m.job : ''].join('\n'));
  // A `## ` line in the prompt file opens another section of the manifest (output instructions, a
  // flow): text an agent may not author unseen.
  if (SECTION_LINE_RE.test(m.prompt)) risks.push('a section heading in the prompt');
  const { flow: _flow, ...view } = widenViewOf(m);
  // The scaffold's own placeholder is no destination: it is what every new manifest starts with.
  if (typeof view.outputInstructions === 'string' && view.outputInstructions.trim() === OUTPUT_PLACEHOLDER) view.outputInstructions = '';
  const widened = widensAuthority(null, view, actor);
  if (m.shared) widened.push('shared');
  const ok = localWriteStamps(actor, risks);
  traceMemberCreate(projectRoot, { member: m.slug, by: actor, risks, widened, waits: !ok });
  return { ok, risks };
}

/** The risk filter over a routine's `## Job` an agent wrote at create: everything in it is new. */
function jobRisks(job: string): string[] {
  const risks = createRisks(job, '');
  if (SECTION_LINE_RE.test(job)) risks.push('a section heading in the job');
  return risks;
}

/**
 * What `create` says when the automation waits for the owner (an agent run or the Super Agent's
 * crew created it, `createNeedsOwner`): it is NOT approved, nothing runs before his yes, and the
 * card that gets it is the next thing to write. The card names only the slug: the app reads the
 * rest from the manifest, so the owner approves what the file says, not a summary of it. Never a
 * command: this output is read by the very session that may not approve.
 */
function printOwnerApprovalCard(slug: string, risks: readonly string[] = []): void {
  const why = risks.length > 0 ? ` Its text has ${risks.join(', ')}, which this Mac never approves unseen.` : '';
  warn(`Not approved yet: nothing runs until the owner approves it. You cannot approve it yourself.${why}`);
  console.log('  Put this card in your reply to the owner, as it is. He approves or rejects it there with one tap,');
  console.log('  and you get an event with its state and next run time. (The AI Team page works too.)');
  console.log('');
  console.log(approvalCardBlock(slug));
  console.log('');
}

/**
 * `automations create --agent`: a JOB bound to an existing agent. The agent must
 * already be approved here for conversation; identity flags do not apply (they
 * are the agent's). The store approves the new automation on this machine —
 * `approvePair` for a same-slug pair, its one caller.
 */
function createBoundFromFlags(
  root: string,
  slug: string,
  /** The owner consented to this write: his terminal, or his yes on a `propose --routine`. */
  stamp: boolean,
  opts: { title: string; slot: string[]; days?: string; at?: string; mode?: string; timeout?: string; catchup?: string;
    disabled?: boolean; shared?: boolean; notify?: boolean; review?: string; agent?: string; job?: string; app?: string; appTools?: string;
    condition?: string | false; wakeWhen?: string; model?: string; effort?: string; post?: string[] },
): AutomationManifest | null {
  try {
    const agentSlug = (opts.agent ?? '').trim();
    const agentTarget = getRunTarget(root, agentSlug, 'agent');
    if (!agentTarget) throw new AutomationError(`There is no agent "${agentSlug}" in this project. See \`dreamcontext agents list\`.`);
    const projectRoot = projectRootFor(root);
    if (!checkApproval(projectRoot, agentTarget, undefined, 'identity').approved) {
      throw new AutomationError(`${agentTarget.agentTitle || agentTarget.title} is not approved on this machine. Approve it on the AI Team page first.`);
    }
    // `--mode call`: the member's on-call routine (no schedule; Run now or `automations run`).
    const onCall = opts.mode !== undefined && parseModeFlag(opts.mode) === 'call';
    const slotSpecs = opts.slot ?? [];
    if (onCall && (slotSpecs.length > 0 || opts.days || opts.at)) {
      throw new AutomationError('An on-call routine has no schedule: drop --slot/--days/--at, or drop --mode call.');
    }
    assertOneScheduleForm(slotSpecs, opts);
    if (!onCall && slotSpecs.length === 0 && (!opts.days || !opts.at)) {
      throw new AutomationError('A routine needs --slot (repeatable) or --days and --at, or --mode call for one that runs only when called.');
    }
    // Made on this Mac, so approved as written (`localWriteStamps`, owner 2026-11-07): only a risky
    // job from a process that never talks to the owner (an agent run, the Super Agent's crew) waits.
    const risks = stamp ? [] : jobRisks(opts.job ?? '');
    // The routine's own model and effort (a cheap model for one small job): stored and used on every
    // run, never dropped. Checked before anything is written.
    const effort = parseEffortFlag(opts.effort);
    const model = opts.model?.trim() || null;
    if (model?.toLowerCase() === 'member') throw new AutomationError('--model member: leave --model out and the routine runs on its member\'s model.');
    const post = parsePostFlags(opts.post ?? []);
    const actor = memberActorFromEnv().actor === 'agent' ? 'agent' as const : 'session' as const;
    const approveNow = stamp || localWriteStamps(actor, risks);
    registerProject(projectRoot);
    const manifest = createAutomation(root, {
      slug,
      title: opts.title,
      agent: agentSlug,
      job: opts.job ?? '',
      mode: onCall ? 'call' : 'sched',
      days: parseDaysFlag(opts.days ?? 'daily'),
      at: opts.at ?? '09:00',
      slots: !onCall && slotSpecs.length > 0 ? parseSlotFlags(slotSpecs, new Date()) : undefined,
      timeoutMinutes: opts.timeout ? Number(opts.timeout) : undefined,
      catchupHours: opts.catchup ? Number(opts.catchup) : undefined,
      enabled: !opts.disabled,
      shared: !!opts.shared,
      notify: opts.notify,
      review: opts.review as ReviewMode | undefined,
      model,
      effort,
      ...(post.length ? { post } : {}),
      ...appOption(root, opts.app),
      ...appToolsOption(opts.appTools),
      ...createConditionInput(opts),
    }, approveNow ? { approve: { now: new Date(), witness: terminalWitness() } } : {});
    // What really happened: a condition nobody here witnessed waits (C2).
    const stampedNow = approveNow && checkApproval(projectRoot, manifest, undefined, 'run').approved;
    success(`Automation created: automations/${manifest.slug}.md, a ${onCall ? 'routine you call' : 'routine'} of the member "${agentSlug}"${stampedNow ? ' (approved on this machine)' : ''}.`);
    // Made by an agent, the crew or a session: traced like `agents create`, whether it stamped or
    // waits, with what it widened (it runs on a schedule), so the owner reads it on the member's page.
    if (!stamp) {
      traceMemberCreate(projectRoot, {
        member: agentSlug, routine: manifest.slug, by: actor, risks, widened: onCall ? (opts.shared ? ['shared'] : []) : opts.shared ? ['mode', 'shared'] : ['mode'], waits: !approveNow,
      });
    }
    if (manifest.model || manifest.effort) console.log(chalk.dim(`  Runs on ${manifest.model ?? 'its member\'s model'}${manifest.effort ? ` (${manifest.effort})` : ''}.`));
    if (!approveNow) printOwnerApprovalCard(manifest.slug, risks);
    else if (!stampedNow) printPostWait(root, manifest) || printConditionState(root, manifest);
    if (opts.shared) printPublishedPaths(manifest.slug, shareWithAgent(root, manifest.slug, agentSlug));
    return manifest;
  } catch (err) {
    handleAutomationsError(err);
    return null;
  }
}

/**
 * `edit --condition|--no-condition|--wake-when`: write it, then re-stamp only a target that was
 * approved before, only when nothing but this patch moved (the re-read hash is the pre-image plus
 * the patch), and only with the owner's own terminal as the condition's witness. Otherwise the
 * change waits for his card and its schedule pauses (a Super or Telegram one always waits).
 */
function editCondition(root: string, slug: string, cond: { condition?: string | null; conditionWake?: boolean }): void {
  const projectRoot = projectRootFor(root);
  const before = getAutomation(root, slug);
  if (!before) throw new AutomationError(`No such automation: ${slug}`);
  if (before.runKind === 'agent' || before.mode === 'call') {
    throw new AutomationError(`"${slug}" is an agent you only call: a condition belongs to a routine with a schedule.`);
  }
  const wasApproved = checkApproval(projectRoot, before, undefined, 'run').approved;
  const nextCondition = cond.condition === undefined ? before.condition : cond.condition ?? undefined;
  const wake = cond.condition === null ? true : cond.conditionWake ?? before.conditionWake !== false;
  const expected = { ...before, condition: nextCondition, conditionWake: nextCondition && !wake ? (false as const) : undefined, conditionError: undefined };
  const after = updateAutomation(root, slug, cond);
  // A Super turn or a Telegram outflow is approved only on his page or by his Super (consent):
  // a terminal cannot give that, so such a change is never re-stamped here; it waits for his card.
  const restamp = wasApproved && !needsOwnerConsent(after)
    && manifestHash(withConditionValidity(expected as AutomationManifest)) === manifestHash(after);
  if (restamp) approveMadeHere(root, after, new Date(), undefined, undefined, terminalWitness());
  // What is said is what the registry now holds, never what the stamp call returned.
  const approvedNow = checkApproval(projectRoot, after, undefined, 'run').approved;
  success(after.condition
    ? `"${slug}" checks its condition first (${after.conditionWake === false ? 'wakes when NOT true' : 'wakes when true'})${approvedNow ? ' (approved on this machine)' : ''}.`
    : `"${slug}" has no condition now: every scheduled fire wakes its agent${approvedNow ? ' (approved on this machine)' : ''}.`);
  if (!approvedNow) {
    warn(`  The change waits for the owner: he approves it on its card. ${untilApproved(projectRoot, after)}`);
    console.log(approvalCardBlock(slug));
  }
}

/** What `edit` changes on a routine in one write. */
interface RoutineEditFlags {
  title?: string; job?: string; prompt?: string; promptFile?: string;
  slot?: string[]; days?: string; at?: string; mode?: string;
  model?: string; effort?: string; post?: string[];
}

const hasRoutineEdit = (o: RoutineEditFlags): boolean =>
  [o.title, o.job, o.prompt, o.promptFile, o.days, o.at, o.mode, o.model, o.effort].some((v) => v !== undefined)
  || !!o.slot?.length || !!o.post?.length;

/** `edit`'s schedule and mode flags as store input, refused with what to type instead. */
function scheduleEditOf(slug: string, before: AutomationManifest, o: RoutineEditFlags): Pick<UpdateAutomationInput, 'mode' | 'slots'> {
  const specs = o.slot ?? [];
  assertOneScheduleForm(specs, o);
  if ((o.days === undefined) !== (o.at === undefined)) throw new AutomationError('--days and --at go together.');
  const mode = o.mode === undefined ? undefined : parseModeFlag(o.mode);
  const slots: ScheduleSlot[] | undefined = specs.length > 0
    ? parseSlotFlags(specs, new Date())
    : o.days !== undefined ? [{ kind: 'weekly', days: parseDaysFlag(o.days), at: o.at ?? '' }] : undefined;
  if (slots) scheduleFromInput({ slots });
  if (mode === 'call' && slots) throw new AutomationError('An on-call routine has no schedule: drop --slot/--days/--at, or drop --mode call.');
  if (mode === 'call' && before.condition) {
    throw new AutomationError(`"${slug}" has a condition, and a routine you only call has no scheduled fire to check it on: remove it first with --no-condition.`);
  }
  if (slots && !mode && before.mode === 'call') throw new AutomationError(`"${slug}" runs only when you call it: add --mode sched to put it on this schedule.`);
  if (mode === 'sched' && !slots && !before.schedule) throw new AutomationError('--mode sched needs --slot (repeatable) or --days and --at.');
  return { ...(mode ? { mode } : {}), ...(slots ? { slots } : {}) };
}

/** `--job`, `--prompt` and `--prompt-file` as store input. A routine of a member has a job, never a
 *  prompt of its own: the prompt is the member's, for every routine it has. */
function textEditOf(slug: string, member: string | null, o: RoutineEditFlags): Pick<UpdateAutomationInput, 'job' | 'prompt'> {
  if (o.prompt !== undefined && o.promptFile !== undefined) throw new AutomationError('--prompt and --prompt-file are the same field: pass one.');
  const prompt = o.promptFile !== undefined ? readPromptFile(o.promptFile) : o.prompt;
  if (member !== null && prompt !== undefined) {
    throw new AutomationError(`"${slug}" is a routine of "${member}", and the prompt is that member's, for every routine it has. Change what this routine asks with --job "…"; the member itself with \`dreamcontext agents edit ${member} --prompt "…"\`.`);
  }
  if (member === null && o.job !== undefined) {
    throw new AutomationError(`"${slug}" is its own member, so it has a prompt and no separate job: use --prompt "…" or --prompt-file <path>.`);
  }
  if (prompt !== undefined && !prompt.trim()) throw new AutomationError('The prompt cannot be empty: it is what the run does.');
  for (const [name, text] of [['prompt', prompt], ['job', o.job]] as const) {
    if (text !== undefined && SECTION_LINE_RE.test(text)) {
      throw new AutomationError(`The new ${name} has a line that starts with "## ", which would start another section of the file. Use "### " instead.`);
    }
  }
  return { ...(prompt !== undefined ? { prompt } : {}), ...(o.job !== undefined ? { job: o.job } : {}) };
}

/** What a routine does while its change waits: the runner's own answer (`approvedTarget`), so nobody
 *  believes an old job is stopped while it still fires. */
function untilApproved(projectRoot: string, after: AutomationManifest): string {
  const view = approvedTarget(projectRoot, after, undefined, 'run');
  // A Super turn never falls back to its last approved version (runner.ts).
  if (!view.pending || after.target === 'super') return 'Until then its schedule does not fire.';
  if (!after.enabled) return 'It is switched off, so nothing runs on its schedule meanwhile.';
  if (after.mode === 'call' || view.manifest.mode === 'call') return 'Until then it runs only when called, on its last approved version.';
  if (manifestConditionSha(after) !== manifestConditionSha(view.manifest)) return 'Until then its schedule does not fire; Run now runs its last approved version.';
  return `Until then its last approved version keeps running on its schedule. To stop it now: \`dreamcontext automations disable ${after.slug}\`.`;
}

/** Before and after of what an edit moved. A text shows only its lines that differ, never cut. */
function printRoutineChanges(before: AutomationManifest, after: AutomationManifest): void {
  const row = (label: string, a: string, b: string): void => {
    if (a !== b) console.log(`  ${label}: ${a} → ${b}`);
  };
  const text = (label: string, a: string, b: string): void => {
    if (a.trim() === b.trim()) return;
    const x = a.trim().split('\n');
    const y = b.trim().split('\n');
    let head = 0;
    while (head < x.length && head < y.length && x[head] === y[head]) head += 1;
    let tail = 0;
    while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail += 1;
    console.log(`  ${label}:`);
    for (const [name, lines] of [['before', x], ['after', y]] as const) {
      const part = lines.slice(head, lines.length - tail).join('\n').trim();
      console.log(`    ${name}: ${part ? part.replace(/\n/g, '\n      ') : '(none)'}`);
    }
  };
  row('title', before.title, after.title);
  row('schedule', cadenceLabel(before), cadenceLabel(after));
  row('model', before.model ?? 'default', after.model ?? 'default');
  row('effort', before.effort ?? 'default', after.effort ?? 'default');
  row('posts to', before.post?.join(', ') || 'nowhere', after.post?.join(', ') || 'nowhere');
  text('prompt', before.prompt, after.prompt);
  text('job', before.job ?? '', after.job ?? '');
}

/**
 * `edit --title|--job|--prompt|--slot|--days/--at|--mode|--model|--effort|--post`: a routine changed
 * in place, in one write, never by delete and recreate (its history and thread stay).
 *
 * What it does, when it may run alone (`mode`), and nothing else here, is judged like the app's own
 * save: only the owner's own hand stamps it. So a new job, prompt or mode written while an agent
 * drives this process waits for his card, whatever other flag rides along. A model or effort change
 * stays stamped as before, and a schedule or title was never part of the approval. Re-stamped only
 * when it was approved before, nothing but this patch moved, and it posts nowhere (`needsOwnerConsent`).
 */
function editRoutine(root: string, slug: string, opts: RoutineEditFlags): void {
  const projectRoot = projectRootFor(root);
  const before = getAutomation(root, slug);
  if (!before) throw new AutomationError(`No such automation: ${slug}`);
  if (before.runKind === 'agent') {
    throw new AutomationError(`"${slug}" is a member, not a routine: change it with \`dreamcontext agents edit ${slug} …\`.`);
  }
  // A member's routine (its own file names the member) keeps its own model; a legacy file is its own member.
  const parts = readManifestParts(before.path);
  const member = parts.kind === 'bound' ? getAgent(root, parts.job.agent) : null;
  // A process of one member edits that member's routines only, as `agents edit`.
  assertOwnMember(memberActorFromEnv().self, member?.slug ?? before.agent ?? slug);
  const toMember = (v: string | undefined): boolean => v !== undefined && v.trim().toLowerCase() === 'member';
  if (!member && (toMember(opts.model) || toMember(opts.effort))) {
    throw new AutomationError(`"${slug}" is its own member: "member" means nothing here. Give a model, or "" for the default.`);
  }
  const model = opts.model === undefined ? undefined : toMember(opts.model) ? null : opts.model.trim() || null;
  const effort = opts.effort === undefined ? undefined : toMember(opts.effort) || !opts.effort.trim() ? null : parseEffortFlag(opts.effort);
  const post = opts.post?.length ? parsePostFlags(opts.post) : undefined;
  const text = textEditOf(slug, parts.kind === 'bound' ? parts.job.agent : null, opts);
  const when = scheduleEditOf(slug, before, opts);
  const wasApproved = checkApproval(projectRoot, before, undefined, 'run').approved;
  const expected: AutomationManifest = {
    ...before,
    ...(model !== undefined ? { model: model ?? member?.model ?? null } : {}),
    ...(effort !== undefined ? { effort: effort ?? member?.effort ?? null } : {}),
    ...(post !== undefined ? { post: post.length ? post : undefined } : {}),
    ...(text.prompt !== undefined ? { prompt: text.prompt } : {}),
    ...(typeof text.job === 'string' ? { job: text.job } : {}),
    ...(when.mode ? { mode: when.mode } : {}),
  };
  const after = updateAutomation(root, slug, {
    ...(opts.title !== undefined ? { title: opts.title } : {}),
    ...text,
    ...when,
    ...(post !== undefined ? { post } : {}),
    ...(model !== undefined ? (member ? { ownModel: model } : { model }) : {}),
    ...(effort !== undefined ? (member ? { ownEffort: effort } : { effort }) : {}),
  });
  // Compared on what was hashed, so a flag that repeats the current value asks for nothing.
  const instructionMoved = manifestHash({ ...before, prompt: after.prompt, job: after.job, mode: after.mode }) !== manifestHash(before);
  const restamp = wasApproved && !needsOwnerConsent(after) && manifestHash(expected) === manifestHash(after)
    && !(instructionMoved && agentDriven());
  if (restamp) approveMadeHere(root, after, new Date());
  const approvedNow = checkApproval(projectRoot, after, undefined, 'run').approved;
  const runsOn = `${after.model ?? 'the default model'}${after.effort ? ` (${after.effort})` : ''}`;
  success(`"${slug}" saved: runs on ${runsOn}${after.post?.length ? `, and posts its result to ${after.post.join(', ')}` : ''}${approvedNow ? ' (approved on this machine)' : ''}.`);
  printRoutineChanges(before, after);
  if (!approvedNow && !printPostWait(root, after)) {
    warn(`  The change waits for the owner: he approves it on its card. ${untilApproved(projectRoot, after)}`);
    console.log(approvalCardBlock(slug));
  }
}

/** The schedule flags a create was given, as they would be typed again. */
function scheduleFlagsOf(o: { slot?: string[]; days?: string; at?: string; mode?: string }): string {
  if (o.mode !== undefined && o.mode.trim().toLowerCase() === 'call') return '--mode call';
  if (o.slot?.length) return o.slot.map((s) => `--slot ${JSON.stringify(s)}`).join(' ');
  if (o.days || o.at) return `--days ${o.days ?? 'daily'} --at ${o.at ?? '09:00'}`;
  return '--slot mon-fri@09:00';
}

/**
 * `automations create` WITHOUT `--agent` makes a NEW AI Team member (owner 2026-11-17: an agent
 * that forgot `--agent` gave his member a duplicate). Refused, with the exact command to run
 * instead, when the title or the prompt names an existing member (whoever runs it), and when an
 * agent session (Claude, Codex, the brain MCP, a run, the Super's crew) did not ask for a member.
 * `--new-member` is that ask, and passes both. The owner typing a create that names no member in
 * his own terminal makes a member as before. True when it refused.
 */
function refuseUnmeantMember(
  root: string,
  slug: string,
  opts: { title: string; promptFile?: string; slot?: string[]; days?: string; at?: string; mode?: string; newMember?: boolean },
): boolean {
  let prompt = '';
  if (opts.promptFile && existsSync(opts.promptFile)) {
    try { prompt = readFileSync(opts.promptFile, 'utf-8'); } catch { prompt = ''; }
  }
  const named = membersNamedIn(root, [opts.title ?? '', prompt]);
  const sched = scheduleFlagsOf(opts);
  const suggest = (member: string): string =>
    `  dreamcontext automations create ${slug} --agent ${member} --title ${JSON.stringify(opts.title ?? '')} --job "<what this routine asks of it>" ${sched}`;
  if (named.length > 0 && !opts.newMember) {
    const m = named[0];
    error(`This would make a NEW AI Team member, and its ${m.via === 'path' ? 'text names the file of' : 'text names'} the member "${m.slug}" (${m.title}). New work in an existing member's field is that member's routine:`);
    console.error(suggest(m.slug));
    console.error(chalk.dim(`  The job holds only what this routine asks; ${m.title}'s own prompt and soul come with it. Already made one by mistake? \`dreamcontext automations edit <slug> --agent ${m.slug}\`.`));
    console.error(chalk.dim('  A genuinely separate member that merely mentions it: add --new-member.'));
    process.exitCode = 1;
    return true;
  }
  if (!opts.newMember && agentDriven()) {
    error('Without --agent this makes a NEW AI Team member (its own face on the AI Team page). Say which you mean:');
    console.error('  an existing member\'s work (see `dreamcontext agents list`):');
    console.error(suggest('<member>'));
    console.error(`  a genuinely new member: the same command with --new-member, or \`dreamcontext agents create ${slug} --title "…" --prompt "…"\` and then its routine.`);
    process.exitCode = 1;
    return true;
  }
  return false;
}

/**
 * `edit --agent <member>` / `edit --no-agent`: re-attach in place (`attachRoutine` / `detachRoutine`).
 * The hash moves, so the routine waits for the owner's card, unless it was approved before, its
 * member is approved here, and this is the owner's own chat or terminal (the rule a create
 * follows: made here, by him). A Super turn or a Telegram outflow always waits for his card.
 */
function editMember(root: string, slug: string, agent: string | false, newMember: boolean): void {
  const projectRoot = projectRootFor(root);
  if (agent === false && !newMember && agentDriven()) {
    throw new AutomationError(`Detaching makes "${slug}" a NEW AI Team member. Add --new-member if that is what the owner wants.`);
  }
  const target = typeof agent === 'string' ? agent.trim() : '';
  if (agent !== false && !target) throw new AutomationError('--agent needs a member slug. See `dreamcontext agents list`.');
  const before = getAutomation(root, slug);
  const wasApproved = before ? checkApproval(projectRoot, before, undefined, 'run').approved : false;
  const result = agent === false ? detachRoutine(root, slug) : attachRoutine(root, slug, target);
  const after = result.after;
  const memberTarget = agent === false ? null : getRunTarget(root, target, 'agent');
  const memberOk = agent === false || (!!memberTarget && checkApproval(projectRoot, memberTarget, undefined, 'identity').approved);
  if (wasApproved && memberOk && !createNeedsOwner() && !needsOwnerConsent(after)) {
    approveMadeHere(root, after, new Date(), undefined, undefined, terminalWitness());
  }
  const approvedNow = checkApproval(projectRoot, after, undefined, 'run').approved;
  success(agent === false
    ? `"${slug}" is its own member now (its prompt: the member's prompt, then the job)${approvedNow ? ' (approved on this machine)' : ''}.`
    : `"${slug}" is a routine of "${target}" now: same schedule, history and thread; its prompt is the job${approvedNow ? ' (approved on this machine)' : ''}.`);
  if (result.dropped.length) {
    info(agent === false
      ? `  Not carried over from the member: ${result.dropped.join(', ')}.`
      : `  Left behind with the old file (the member's own are used now): ${result.dropped.join(', ')}.`);
  }
  if (!approvedNow) {
    warn(wasApproved
      ? `  It waits for the owner: he approves it on its card. ${untilApproved(projectRoot, after)}`
      : '  It was not approved before and is not now: the owner approves it on its card.');
    console.log(approvalCardBlock(slug));
  }
}

/** A create's condition flags (`--no-condition` means nothing on a create). */
function createConditionInput(o: { condition?: string | false; wakeWhen?: string }): { condition?: string; conditionWake?: boolean } {
  const f = conditionFlags(o);
  return {
    ...(typeof f.condition === 'string' ? { condition: f.condition } : {}),
    ...(f.conditionWake !== undefined ? { conditionWake: f.conditionWake } : {}),
  };
}

/** `--app`: only an app registered to THIS project, so a job cannot name a brief that is not there. */
/** `--app-tools a/b,c/d`: checked in the store's write path (`<app>/<tool>`). */
function appToolsOption(raw: string | undefined): { appTools?: string[] } {
  if (raw === undefined) return {};
  const list = raw.split(',').map((x) => x.trim()).filter(Boolean);
  return list.length ? { appTools: list } : {};
}

function appOption(root: string, slug: string | undefined): { app?: string } {
  if (slug === undefined) return {};
  const app = slug.trim();
  if (!getApp(homedir(), projectRootFor(root), app)) {
    throw new AutomationError(`There is no app "${app}" in this project. See \`dreamcontext apps list\`.`);
  }
  return { app };
}

/**
 * Second layer behind the run's permission rules: while a run carries
 * `AGENT_SELF_ENV`, the verbs that write as an agent (`post`, `learn`,
 * `propose`) only accept that agent's own slug, so a scoped run cannot speak
 * in, rewrite the pattern of, or stop another agent. Unset ⇒ a human at a
 * terminal, nothing to check. Any other value, empty included, refuses: the
 * runner never sets an empty one, so it is not a value to trust. Returns true
 * when it refused, so the caller returns without acting.
 */
export function refuseOtherAgent(slug: string, verb: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const self = env[AGENT_SELF_ENV];
  if (self === undefined || self === slug) return false;
  error(`This run is the agent "${self}". It can only ${verb} for itself, not for "${slug}".`);
  process.exitCode = 1;
  return true;
}

/** One transcript item, one terminal line. A session replay is for scanning
 *  what happened, so a wrapped 2,000-character assistant turn would bury the
 *  tool call after it. */
function truncateLine(s: string, max = 120): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** Signal-0 liveness probe — the exact semantics `killRunGroup`'s internal
 *  probe uses (no throw, or EPERM ⇒ alive; ESRCH ⇒ dead), reimplemented here
 *  only because that probe is a private detail of runner.ts, not exported.
 *  Read-only: NEVER sends a real signal. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

/** `--days daily|mon,wed` → the `'daily' | Weekday[]` shape `createAutomation`
 *  expects. Final schedule validity (a real weekday list, a parseable `--at`)
 *  is still enforced by `validateAutomationForWrite` — this only rejects an
 *  unrecognized day token so the error names the actual bad token, rather
 *  than falling through to `validateAutomationForWrite`'s generic message. */
function parseDaysFlag(value: string): 'daily' | Weekday[] {
  // Through the schedule parser, so `--days` accepts exactly what a manifest's
  // `days:` does (ranges like mon-fri included) and there is one rule set.
  const r = parseSlot({ days: value, at: '00:00' });
  if ('error' in r || r.slot.kind !== 'weekly') {
    throw new AutomationError(
      `--days: invalid days "${value}" — use "daily", a comma list of ${WEEKDAYS.join(',')}, or a range like mon-fri.`,
    );
  }
  return r.slot.days;
}

/** Commander's repeatable collector for `--slot` / `--add`. */
function collectSlot(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/** `--slot` values → validated slots, naming the bad one. `now` anchors an
 *  `Nw:` slot that gave no date to the current week. */
function parseSlotFlags(specs: string[], now: Date): ScheduleSlot[] {
  return specs.map((spec, i) => {
    const r = parseSlotSpec(spec, now);
    if ('error' in r) throw new AutomationError(`--slot ${specs.length > 1 ? `#${i + 1} ` : ''}${r.error}`);
    return r.slot;
  });
}

/** `--slot` and `--days`/`--at` both set the schedule: one form at a time (create and edit). */
function assertOneScheduleForm(slotSpecs: readonly string[], o: { days?: string; at?: string }): void {
  if (slotSpecs.length > 0 && (o.days || o.at)) {
    throw new AutomationError('--slot and --days/--at both set the schedule — use --slot for every time, or --days/--at for one.');
  }
}

/** `--prompt-file` (create and edit). */
function readPromptFile(path: string): string {
  if (!existsSync(path)) throw new AutomationError(`--prompt-file not found: ${path}`);
  return readFileSync(path, 'utf-8');
}

/** "next: Mon 2026-09-28 16:30" for an enabled scheduled agent, else null. */
function nextFireLabel(m: AutomationManifest, now: Date, projectRoot: string): string | null {
  // A fire still owed (its time passed, not run yet) is the next one: `nextFireIso`.
  const next = nextFireIso(m, now, { projectRoot });
  return next ? formatLocalFire(new Date(next)) : null;
}

/** `--mode <sched|call>` → a validated {@link AutomationMode}. Same boundary
 *  discipline as `parseDaysFlag`/`parseEffortFlag`: reject the actual bad
 *  token here rather than letting the store's lenient READ path quietly turn a
 *  typo into `'sched'` — a `--mode cal` that silently scheduled the agent is
 *  the opposite of what was asked for. */
function parseModeFlag(value: string | undefined): AutomationMode {
  if (value === undefined) return 'sched';
  const trimmed = value.trim().toLowerCase();
  if (!(AUTOMATION_MODES as readonly string[]).includes(trimmed)) {
    throw new AutomationError(`--mode: invalid mode "${value}" — use one of ${AUTOMATION_MODES.join(', ')}.`);
  }
  return trimmed as AutomationMode;
}

/** `--effort <level>` → a validated `EffortLevel`, or `null` when omitted.
 *  Mirrors `parseDaysFlag`'s pattern exactly: validate at the CLI boundary and
 *  throw an `AutomationError` naming the actual bad token, rather than
 *  passing an unchecked string through to `createAutomation` and relying on
 *  the store's own (differently-worded) strict check. */
function parseEffortFlag(value: string | undefined): EffortLevel | null {
  if (value === undefined) return null;
  const trimmed = value.trim().toLowerCase();
  if (!(EFFORT_LEVELS as readonly string[]).includes(trimmed)) {
    throw new AutomationError(`--effort: invalid level "${value}" — must be one of: ${EFFORT_LEVELS.join(', ')}.`);
  }
  return trimmed as EffortLevel;
}

/**
 * S3 — auto-repair the UNSAFE drift direction (a private automation whose
 * negation lines are still on disk, so its content actually leaves the
 * machine while the user believes it is private) at every human-facing
 * touchpoint (`list`, `show`, `create` call this). NEVER called from the
 * runner or `tick` — the scheduled path must stay cheap and must never
 * mutate repo files on its own; only a human-invoked CLI command may.
 *
 * `pruneStrayNegations` is itself a no-op for any slug that has no stray
 * negation, so passing every currently-private slug is safe and idempotent —
 * there is no need to pre-filter by `shareStateFor` first (which would cost
 * one extra read per manifest for no benefit: the removal itself is already
 * cheap and exact). Returns the lines actually removed so the caller can
 * print them — repair is announced, never silent.
 */
function repairStrayNegations(root: string): string[] {
  const privateSlugs = listAutomations(root)
    .filter((m) => !m.shared)
    .map((m) => m.slug);
  if (privateSlugs.length === 0) return [];
  return pruneStrayNegations(root, privateSlugs);
}

/** Inline badge + an optional loud warning line for one automation's
 *  {@link ShareState}. `drifted-ignore-only` is included for completeness
 *  (defence in depth) even though every call site runs
 *  {@link repairStrayNegations} first, which should already have resolved it
 *  back to `private` by the time this renders. */
function describeShareState(state: ShareState, slug: string): { badge: string; warning: string | null } {
  switch (state) {
    case 'private':
      return { badge: chalk.dim('private'), warning: null };
    case 'shared':
      return { badge: chalk.cyan('shared'), warning: null };
    case 'drifted-flag-only':
      return {
        badge: chalk.yellow('shared (NOT actually published)'),
        warning: `"${slug}" is flagged shared but nothing is actually published — run \`dreamcontext automations share ${slug}\` to fix.`,
      };
    case 'drifted-ignore-only':
      return {
        badge: chalk.yellow('private (drift just repaired)'),
        warning: `"${slug}" was flagged private but was still publishing — the stray entry was just removed above.`,
      };
    case 'tracked-despite-private':
      return {
        badge: chalk.red('TRACKED despite private'),
        warning:
          `"${slug}" is flagged private but its manifest is already tracked by git — .gitignore cannot untrack ` +
          `a path git already has. From the brain root: \`git rm --cached automations/${slug}.md\`.`,
      };
  }
}

/** Printed after `share <slug>` or `create --shared` actually publishes a
 *  slug — names every path that now leaves the machine, and the teammate
 *  reminder, so a user never has to guess what "shared" touches. */
function printPublishedPaths(slug: string, result: ShareResult): void {
  success(`"${slug}" will publish to the synced brain.`);
  console.log(chalk.dim(`  manifest: automations/${slug}.md`));
  console.log(chalk.dim(`  cache: automations/cache/${slug}.json`));
  console.log(chalk.dim(`  output: automations/output/${slug}/*`));
  if (result.repairedOrdering) {
    warn('  a broken .gitignore ordering was repaired first so existing shares stay effective.');
  }
  warn(`A teammate who pulls this must still \`dreamcontext automations approve ${slug}\` before it runs on their machine.`);
}

/**
 * The non-retroactive warning `unshare` must print VERBATIM before it ever
 * asks for confirmation — this warning IS the entire justification for the
 * verb existing at all: `unshare` can only stop FUTURE publishing, never
 * undo what already left. A single exported constant means the CLI's
 * printed text and the integration test's literal-string assertion can never
 * silently drift apart.
 */
export function unshareWarningLines(slug: string): string[] {
  return [
    `"${slug}" will no longer be published from this machine.`,
    'This does NOT unpublish what was already pushed — the manifest, its cache, and its',
    'outputs remain in git history on the remote and on every machine that pulled them.',
    'Removing the negation lines only stops FUTURE changes from publishing.',
    'To remove them from history you must rewrite it (`git filter-repo`) and force-push,',
    'and every teammate must re-clone. If the prompt or an output contained something',
    'sensitive, treat it as disclosed.',
  ];
}

function printRunOutcome(outcome: RunOutcome): void {
  const label = `${outcome.slug}: ${outcome.status}`;
  const suffix = outcome.error ? ` — ${outcome.error}` : '';
  if (outcome.status === 'ok') {
    success(label);
    if (outcome.outputPath) console.log(chalk.dim(`  output: ${outcome.outputPath}`));
  } else if (outcome.status === 'unclear') {
    // It ran and published, but never said whether its job worked: not a success to report.
    warn(`${label}${suffix}`);
    if (outcome.outputPath) console.log(chalk.dim(`  output: ${outcome.outputPath}`));
  } else if (outcome.status === 'condition-false') {
    // Its condition answered this fire: nothing ran, and that is no failure.
    console.log(`${outcome.slug}: condition not met — no agent ran`);
  } else if (outcome.status === 'blocked' || outcome.status === 'deferred' || outcome.status === 'orphaned') {
    warn(`${label}${suffix}`);
    process.exitCode = 1;
  } else {
    error(`${label}${suffix}`);
    process.exitCode = 1;
  }
  if (outcome.denials > 0) warn(`  ${outcome.denials} permission denial(s) during this run.`);
}


/** `--condition` / `--no-condition` / `--wake-when` as store input. */
function conditionFlags(o: { condition?: string | false; wakeWhen?: string }): { condition?: string | null; conditionWake?: boolean } {
  const out: { condition?: string | null; conditionWake?: boolean } = {};
  if (o.condition === false) out.condition = null;
  else if (typeof o.condition === 'string') out.condition = o.condition;
  if (o.wakeWhen !== undefined) {
    const w = o.wakeWhen.trim().toLowerCase();
    if (w !== 'true' && w !== 'false') throw new AutomationError('--wake-when takes true (wake when the script is true) or false (wake when it is not).');
    out.conditionWake = w === 'true';
  }
  return out;
}

/** The witness the owner's own terminal gives a condition: none while an agent drives this process. */
function terminalWitness(): ConditionWitness | undefined {
  return agentDriven(process.env) ? undefined : { kind: 'owner-terminal' };
}

/** What a write says about a condition: approved here, or waiting for the owner's card. */
/**
 * A routine that posts its result to a group or channel (`post`) waits for the owner's own approval
 * in the app (`needsOwnerConsent`): said plainly, with his card, so nobody thinks it already posts.
 * True when it printed.
 */
function printPostWait(root: string, m: AutomationManifest): boolean {
  if (!m.post?.length) return false;
  if (checkApproval(projectRootFor(root), m, undefined, 'run').approved) return false;
  warn(`  It posts its result to ${m.post.join(', ')} through ${m.agent ? `the member's own bot` : 'its own bot'} once the owner approves it on its card (AI Team page). ${untilApproved(projectRootFor(root), m)}`);
  console.log(approvalCardBlock(m.slug));
  return true;
}

function printConditionState(root: string, m: AutomationManifest): void {
  if (!m.condition) return;
  if (checkApproval(projectRootFor(root), m, undefined, 'run').approved) return;
  warn(`  Its condition script waits for the owner: he approves it on its card, where he reads the script.`);
  console.log(approvalCardBlock(m.slug));
}

/**
 * Share an automation and, for a split one, the agent it runs as: a shared job
 * whose agent stays private reaches a teammate as a job with no agent. The agent
 * is published AND flagged `shared`, in one step, so the Agents page never reads
 * a published agent as private. A legacy file names itself and has no agent
 * file, so it shares alone. Sharing only: `unshare` never unshares the agent,
 * since another automation may run as it.
 */
function shareWithAgent(root: string, slug: string, agent: string): ShareResult {
  if (!getAgent(root, agent)) return shareAutomation(root, slug);
  const result = shareAutomation(root, slug, { agent });
  setAgentShared(root, agent, true);
  return result;
}

// ─── Questions (human-in-the-loop) ──────────────────────────────────────────

/** Mirrors `SELF_APPROVAL_ENVS` in ./agents.ts (not exported there): a Claude
 *  session or an agent run, the shells `refuseSelfApproval` refuses. Only decides
 *  what a listing PRINTS; the refusal itself stays `refuseSelfApproval`. */
function isSelfApprovalShell(env: NodeJS.ProcessEnv): boolean {
  // Any agent-driven shell, Codex and brain-MCP included (kosullu-otomasyon), is pointed at the page.
  return agentDriven(env) || [AGENT_SELF_ENV].some((k) => env[k] !== undefined);
}

/**
 * Kind-specific label + the answer this kind actually accepts, so a rendered
 * question never reads as one interchangeable queue — see hitl.ts's module
 * doc on why `approval` and `flow-hitl` are answered differently: one is a
 * trust decision about the manifest itself, the other is the run asking
 * about its own work.
 */
function describeQuestionKind(q: AutomationQuestion, env: NodeJS.ProcessEnv = process.env): { label: string; hint: string } {
  if (q.kind === 'approval') {
    return {
      label: chalk.red(`APPROVAL NEEDED — the ${q.target === 'agent' ? 'agent' : 'manifest'} changed since it was last approved`),
      // Inside a Claude session or an agent run, the approve line would be one
      // shell line from approving itself: name the page instead (A12).
      hint: isSelfApprovalShell(env)
        ? `answer it on the ${q.target === 'agent' ? 'Agents' : 'Automations'} page in the dashboard`
        : `dreamcontext automations answer ${q.id} approve${chalk.dim(' (or: reject)')}`,
    };
  }
  return {
    label: chalk.cyan('mid-run question — the run stopped to ask'),
    hint: `dreamcontext automations answer ${q.id} "<your answer>"`,
  };
}

/**
 * Case/whitespace-insensitive decisions an `'approval'` question accepts —
 * mirrors `handleAutomationsQuestionAnswer`'s `APPROVAL_DECISIONS` in
 * `src/server/routes/automations.ts` EXACTLY (not imported: that route does
 * not export it, and this file must not depend on `src/server/`). A CLOSED
 * set: free text is refused rather than interpreted, because a human typing
 * "no, this looks wrong" must never be read as consent.
 */
const APPROVAL_DECISIONS: Record<string, boolean> = { approve: true, yes: true, reject: false, no: false };

/**
 * Answer an `'approval'` question — the sha256 tripwire's own gate wearing a
 * CLI face. Mirrors `handleAutomationsQuestionAnswer`'s `'approval'` branch:
 * an explicit decision only, and approving NEVER resumes the asking session
 * (it ran read-only and is discarded either way) — it calls
 * `approveAutomation` and starts a FRESH run through the exact same
 * `runAutomation` primitive `automations run` uses, never a second spawn
 * path. Rejecting claims and records the decision so the same diff is not
 * re-asked forever, but approves nothing and starts nothing.
 */
async function answerApprovalQuestion(root: string, question: AutomationQuestion, answerText: string): Promise<void> {
  // The manifest the question was about — for an agent call target, the AGENT,
  // never a same-slug automation that `getAutomation` would return.
  const manifest = approvalQuestionTarget(root, question);

  const decision = answerText.trim().toLowerCase();
  if (!(decision in APPROVAL_DECISIONS)) {
    error(`An approval question takes an explicit decision, not free text — answer must be one of: ${Object.keys(APPROVAL_DECISIONS).join(', ')}.`);
    process.exitCode = 1;
    return;
  }
  // Only APPROVING needs the manifest. A reject must close the question even when
  // its agent or automation is gone, or nothing could ever clear it.
  if (APPROVAL_DECISIONS[decision] && !manifest) {
    error(question.target === 'agent'
      ? `The agent "${question.slug}" no longer exists, so there is nothing to approve. Reject the question to close it.`
      : `Automation not found: ${question.slug}`);
    process.exitCode = 1;
    return;
  }
  // Approving is the owner's step: refused (before anything is claimed) inside a
  // Claude session or an agent run, like `automations approve` and `agents approve`.
  // Rejecting stays open — it grants nothing.
  if (APPROVAL_DECISIONS[decision] && refuseSelfApproval(process.env)) return;
  // A condition is approved only where the owner reads the script (C2): never through a question.
  if (APPROVAL_DECISIONS[decision] && manifest && conditionNeedsWitness(manifest, getApproval(projectRootFor(root), manifest.slug, undefined, manifest.runKind === 'agent' ? 'agent' : 'automation'))) {
    error(`"${question.slug}" has a condition script: approve it on its card in the chat or on the AI Team page, where you read the script.`);
    process.exitCode = 1;
    return;
  }

  const claim = claimQuestion(root, question, answerText, 'cli');
  if (!claim.claimed) {
    error(claim.reason);
    process.exitCode = 1;
    return;
  }

  if (!APPROVAL_DECISIONS[decision] || !manifest) {
    // REJECTED. Recorded and done — no approval, no run. The manifest is left
    // exactly as unapproved as it was; the next fire refuses through the SAME
    // sha256 tripwire, never through a side door opened here.
    warn(`"${question.slug}" — rejected. Nothing was approved and nothing ran.`);
    return;
  }

  // An agent target writes the agent's own grant, exactly what `agents approve` writes.
  approveAutomation(projectRootFor(root), manifest, new Date());
  success(`"${question.slug}" approved.`);
  const now = new Date();
  if (question.target === 'agent') {
    // The agent re-runs only with the task its run carried: a bare re-run of a
    // call target has no ask to answer.
    if (!question.task) {
      info('It did not run again: the run that asked carried no task to repeat. Ask it again.');
      return;
    }
    const task = question.task;
    const outcome = await runAutomation(root, question.slug, {
      force: true, fireAt: now, now: () => now, host: 'cli', target: 'agent', task,
    });
    logAssignmentResult(root, task.slug, { slug: question.slug, title: manifest.agentTitle || manifest.title }, {
      status: outcome.status, outputPath: outcome.outputPath, runId: now.toISOString(),
    });
    printRunOutcome(outcome);
    return;
  }
  const outcome = await runAutomation(root, question.slug, { force: true, fireAt: now, now: () => now, host: 'cli' });
  printRunOutcome(outcome);
}

/**
 * Answer a `'flow-hitl'` question — an already-approved run stopped
 * mid-flight to ask about its own work, so free text is the correct and only
 * shape of answer. `resumeWithAnswer` is the ONE path every channel (HTTP,
 * CLI) uses for this, and it re-checks the kind itself before
 * touching anything.
 */
async function answerFlowHitlQuestion(root: string, question: AutomationQuestion, answerText: string): Promise<void> {
  // A yes here can set up a routine (`create --answer`): it is the owner's, never the crew's.
  if (createNeedsOwner()) {
    error('Answering a question an agent asked is the owner\'s step, and this is an agent run or the Super Agent\'s crew. He answers it in the app.');
    process.exitCode = 1;
    return;
  }
  const outcome = await resumeWithAnswer(root, question, answerText, 'cli');
  if (outcome.status === 'refused') {
    error(outcome.error ?? 'that question could not be answered');
    process.exitCode = 1;
    return;
  }
  if (outcome.status !== 'ok') {
    warn(outcome.error ?? outcome.status);
    process.exitCode = 1;
    return;
  }
  success(`"${question.slug}" answered.`);
  if (outcome.result) {
    console.log('');
    console.log(outcome.result.split('\n').map((l) => `  ${l}`).join('\n'));
  }
}

// ─── Flow graphs ─────────────────────────────────────────────────────────────

/**
 * Concrete problems in a flow graph, named plainly: an unknown node kind, a
 * dangling edge, or a cycle. Kind knowledge comes from `isKnownNodeKind`
 * (flow-registry.ts) — never a second mapping. Pure; never throws.
 */
function validateFlowGraph(graph: FlowGraph): string[] {
  const problems: string[] = [];
  const ids = new Set(graph.nodes.map((n) => n.id));

  for (const node of graph.nodes) {
    if (!isKnownNodeKind(node.kind)) {
      problems.push(`unknown node kind "${node.kind}" (${node.id}) — this build does not recognise it; it would pass through the run unexecuted`);
    }
  }

  for (const edge of graph.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      problems.push(`dangling edge ${edge.from} → ${edge.to} — one side names a node that is not in this graph`);
    }
  }

  const stranded = findCycle(graph);
  if (stranded.length > 0) {
    problems.push(`cycle involving: ${stranded.join(', ')} — a run would still execute every node once, in manifest order for these`);
  }

  return problems;
}

/**
 * Kahn's algorithm; returns the node ids still unvisited once the queue
 * drains — exactly the ones on (or downstream of) a cycle. Edges naming a
 * missing node are ignored here (already reported separately as dangling).
 */
function findCycle(graph: FlowGraph): string[] {
  const ids = new Set(graph.nodes.map((n) => n.id));
  const indegree = new Map(graph.nodes.map((n) => [n.id, 0]));
  const outgoing = new Map<string, string[]>(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    outgoing.get(e.from)!.push(e.to);
    indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  }
  const queue = graph.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  const seen = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of outgoing.get(id) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  return graph.nodes.filter((n) => !seen.has(n.id)).map((n) => n.id);
}

function printTickProjectResult(result: TickProjectResult): void {
  console.log(header('Tick'));
  if (result.considered === 0) {
    console.log(chalk.dim('  (no automations)'));
    return;
  }
  for (const v of result.verdicts) {
    console.log(`  ${chalk.magentaBright(v.slug)}: ${v.verdict}`);
  }
}

function printTickAllResult(result: TickAllResult): void {
  console.log(header('Tick — all registered projects'));
  if (result.projects.length === 0 && result.missing.length === 0) {
    console.log(chalk.dim('  (no projects registered)'));
    return;
  }
  for (const p of result.projects) {
    console.log(`  ${p.projectRoot}`);
    if (p.verdicts.length === 0) {
      console.log(chalk.dim('    (no automations)'));
      continue;
    }
    for (const v of p.verdicts) console.log(`    ${chalk.magentaBright(v.slug)}: ${v.verdict}`);
  }
  for (const m of result.missing) warn(`  registered project's _dream_context/ is missing, skipped: ${m}`);
}

function printInstallCheck(check: InstallCheck): void {
  console.log(header('Dispatcher check'));
  console.log(`  resolved bin: ${check.resolved.bin ?? chalk.red('(none — install would refuse)')}`);
  console.log(`  running bin: ${check.runningBin ?? '(unknown)'}`);
  console.log(`  mismatch: ${check.mismatch ? chalk.red('true') : 'false'}`);
  console.log(`  wrapper: ${check.wrapperPresent ? (check.wrapperCurrent ? 'present, current' : chalk.red('present, STALE')) : chalk.dim('absent')}`);
  console.log(`  plist: ${check.plistPresent ? (check.plistCurrent ? 'present, current' : chalk.red('present, STALE')) : chalk.dim('absent')}`);
  // STALE on its own is a status word with no verdict and no way out — the
  // notifier block below tells you what to do about its own staleness, and
  // this one did not, which reads as a fault on a dispatcher that is in fact
  // ticking fine. Say both halves: stale here is not broken (the wrapper
  // re-resolves the CLI by itself when the saved path stops working — see
  // `resolveDispatcherTarget`'s fallback), and reinstalling is how the files
  // stop being stale.
  if ((check.wrapperPresent && !check.wrapperCurrent) || (check.plistPresent && !check.plistCurrent)) {
    console.log(chalk.dim('    STALE is not broken — a tick still re-resolves the CLI on its own;'));
    console.log(chalk.dim('    re-run `dreamcontext automations install` to regenerate from the current target.'));
  }
  console.log(`  bootstrapped: ${check.bootstrapped}`);
  console.log(`  log: ${check.logPath} (${check.logSizeBytes} bytes)`);

  // Raw heartbeat timestamps only — deliberately NO staleness verdict. A
  // healthy tick that runs several due automations sequentially can
  // legitimately take longer than any flat threshold would tolerate, and a
  // laptop asleep at fire time is an expected StartInterval miss, not a dead
  // dispatcher — a synthesized "stale" verdict here would be exactly the
  // reflexive-distrust failure the approval design argues against elsewhere.
  const hb = readDispatcherHeartbeat();
  console.log(`  last tick started: ${hb.lastTickStartedAt ?? '(never)'}`);
  console.log(
    `  last tick completed: ${hb.lastTickCompletedAt ?? '(never)'}` +
      (hb.lastTickDurationMs !== null ? ` (${hb.lastTickDurationMs}ms)` : ''),
  );

  // Notifier state, reported the same way as the heartbeat: facts, no verdict.
  // Whether macOS has GRANTED notification permission is deliberately NOT
  // claimed — that lives in a container this process cannot read, and an
  // unauthorised notification is filed silently rather than erroring, so any
  // guess here would be exactly the kind of confident-and-wrong signal that
  // made this problem hard to find in the first place.
  const n = inspectNotifier();
  if (!n.supported) {
    console.log(`  notifier: ${chalk.dim('n/a (macOS only)')}`);
  } else if (n.bundlePresent) {
    // Currency is reported for the SAME reason the wrapper and plist report it,
    // and it was missing here: the bundle is rebuilt only by `automations
    // install`, so a CLI upgrade that changes the applet leaves the old one
    // running with nothing to say so — a notifier fix that outlives its own fix.
    console.log(`  notifier: present${n.scriptCurrent ? ', current' : ''} at ${n.bundlePath}`);
    if (!n.scriptCurrent) {
      warn('  the installed notifier is STALE — it was built by an older dreamcontext.');
      console.log(chalk.dim('    re-run `dreamcontext automations install` to rebuild it.'));
    }
    if (n.queuedPayloads > 0) {
      console.log(chalk.dim(`    ${n.queuedPayloads} queued payload(s) not yet drained`));
    }
    console.log(chalk.dim('    if notifications never appear, allow "dreamcontext" in System Settings > Notifications'));
  } else {
    console.log(`  notifier: ${chalk.dim('absent')} — automations fall back to a generic system icon`);
    if (!n.iconPackaged) console.log(chalk.dim('    (assets/notify-icon.icns missing from this install)'));
  }
}

/** Only newly created standalone jobs inherit the Codex chat. Bound jobs use their member. */
export function newAutomationTool(
  opts: { tool?: string; account?: string },
  env: NodeJS.ProcessEnv = process.env,
): { tool?: string; account?: string } {
  const requested = opts.tool ?? inheritedJobTool(env);
  if (requested === '' || opts.account === '') throw new AutomationError('Tool and account names cannot be empty.');
  const { tool, account } = readToolChoice({ tool: requested, account: opts.account });
  if (account && !tool) throw new AutomationError('--account requires --tool codex or --tool gemini.');
  return tool ? { tool, ...(account ? { account } : {}) } : {};
}

export function registerAutomationsCommand(program: Command): void {
  const automations = program
    .command('automations')
    .description('Scheduled and on-call agent runs');

  automations
    .command('create')
    .argument('<slug>', 'Kebab-case automation slug (e.g. eod-digest)')
    .description('Scaffold a new automation manifest. Approved on the spot: made on this Mac, by you, your Super Agent or a member. Only risky text an agent run wrote waits for the owner\'s yes (a card in the chat, or the AI Team page)')
    .requiredOption('--title <title>', 'Automation title')
    // Deliberately NOT `requiredOption` any more: an on-call agent has no
    // schedule, and demanding a placeholder one would write a lie into the
    // manifest that `list` and the card would then have to print. Required for
    // `--mode sched` (the default) by an explicit check in the action below,
    // so the refusal names the mode rather than a missing flag.
    .option(
      '--slot <spec>',
      'A fire slot, repeatable (union): mon-fri@16:30, 2w:mon@10:00, month:1,15,last@09:00, month:1st-mon@09:30, cron:30 9 * * 1',
      collectSlot,
      [],
    )
    .option('--days <daily|mon,wed>', 'One-slot shorthand: "daily", a comma list of weekdays or a range (with --at)')
    .option('--at <HH:MM>', 'One-slot shorthand: time, 24h local (e.g. 18:00) (with --days)')
    .option('--mode <sched|call>', 'sched = runs on its schedule (default); call = no schedule, runs only when you call it')
    .option('--photo <path>', `Agent photo, brain-relative under ${AUTOMATION_PHOTOS_DIR}/ (default: initials)`)
    .option('--tool <tool>', 'For a new agent: claude, codex or gemini. Defaults to Codex in Codex chats, otherwise Claude.')
    .option('--account <id>', 'Pin the selected tool to an account instead of choosing at run time')
    .option('--model <model>', 'Model override (see dreamcontext models); with --agent, this routine\'s own model (its member keeps its own)')
    .option('--effort <level>', `Reasoning effort: ${EFFORT_LEVELS.join('|')}; with --agent, this routine's own`)
    .option('--post <place>', POST_FLAG_HELP, collectFile, [])
    .option('--timeout <minutes>', `Timeout in minutes, 1-${MAX_TIMEOUT_MINUTES} (default ${DEFAULT_TIMEOUT_MINUTES})`)
    .option('--catchup <hours>', `Catch-up window in hours, 1-${MAX_CATCHUP_HOURS} (default ${DEFAULT_CATCHUP_HOURS})`)
    .option('--prompt-file <path>', 'Read the ## Prompt body from this file instead of the scaffold stub')
    .option('--disabled', 'Create disabled (enabled: false)')
    .option('--shared', 'Publish this automation (manifest, cache, output) to the synced brain — private by default')
    .option('--no-notify', 'Stay silent when a scheduled run finishes (notifies on completion by default)')
    .option('--no-learning', 'Do not keep a pattern — the run reads no notes and records no lessons (learns by default)')
    .option(
      '--review <mode>',
      `Stop and ask a human before the work takes effect: ${REVIEW_MODES.join('|')} (default off)`,
    )
    .option('--whiteboard <board>', 'Home this agent on a whiteboard (its slug): where its work shows and its card lives')
    .option('--board-only', 'With --whiteboard: limit it to that board (scope: board): no Bash, node, MCP or .env')
    .option('--app <slug>', 'This job belongs to an app of this project: its run carries the app\'s brief')
    .option('--app-tools <refs>', 'App tools this job may run to CHANGE something while nobody watches, comma-separated <app>/<tool> (approved with the job)')
    .option('--agent <slug>', 'The member this routine belongs to (see `dreamcontext agents list`): the file holds only the job. New work in an existing member\'s field is ALWAYS its routine; with --mode call it runs only when called')
    .option('--job <text>', 'With --agent: what this routine asks of the member, on top of its prompt')
    .option('--new-member', 'Without --agent: yes, this makes a NEW AI Team member (an agent session must say so; refused anyway when the text names an existing member)')
    .option('--condition <script>', `A shell script each scheduled fire runs first, with no model. ${CONDITION_HELP} Combine checks inside the script (&&, ||, !). Its stdout reaches the agent as data. Approved by the owner on its card when an agent writes it`)
    .option('--wake-when <true|false>', 'With --condition: wake the agent when the script is true (exit 0, the default) or when it is NOT true (exit 1)')
    .option(
      '--answer <question-id>',
      'Inside a run: the routine proposal (`propose --routine`) the owner answered with its first choice',
    )
    .action((slug: string, opts: {
      title: string; slot: string[]; days?: string; at?: string; mode?: string; photo?: string; model?: string;
      tool?: string; account?: string;
      effort?: string; timeout?: string;
      catchup?: string; promptFile?: string; disabled?: boolean; shared?: boolean; notify?: boolean;
      learning?: boolean; review?: string; whiteboard?: string; boardOnly?: boolean; agent?: string; job?: string; answer?: string; app?: string; appTools?: string;
      condition?: string | false; wakeWhen?: string; newMember?: boolean; post?: string[];
    }) => {
      const root = ensureContextRoot();
      if (opts.agent === undefined && refuseUnmeantMember(root, slug, opts)) return;
      // A run sets up a routine only on the owner's yes (see routine-gate.ts). Checked before
      // anything is parsed or written; a person at a terminal passes straight through.
      const gate = checkRoutineCreate(root, { agent: opts.agent, answer: opts.answer });
      if (!gate.ok) {
        error(gate.reason);
        process.exitCode = 1;
        return;
      }
      // The owner's own chat or terminal, or his yes on a `propose --routine`, stamps outright. What an
      // agent run or the Super Agent's crew creates is judged on what was written (`judgeAgentCreate`,
      // `jobRisks`): made on this Mac, so it stamps unless a background process wrote risky text.
      const stamp = !createNeedsOwner() || gate.question !== null;
      if (opts.agent !== undefined && (opts.tool !== undefined || opts.account !== undefined)) {
        error('A routine uses its existing agent’s tool and account (its own --model and --effort are fine). Drop --tool and --account.');
        process.exitCode = 1;
        return;
      }
      if (opts.agent !== undefined) {
        const created = createBoundFromFlags(root, slug, stamp, opts);
        if (created) recordRoutineCreated(root, gate, created);
        return;
      }
      try {
        // Checked first, before anything is parsed or written: the same two
        // refusals, in the same order, as the HTTP create route. The store
        // re-checks the shape on write; only a caller can check existence.
        const whiteboard = opts.whiteboard?.trim() || null;
        if (opts.whiteboard !== undefined && !whiteboard) {
          throw new AutomationError('--whiteboard needs a board slug, for example control-panel.');
        }
        if (whiteboard && !isValidWhiteboardSlug(whiteboard)) {
          throw new AutomationError(`Invalid whiteboard "${whiteboard}": it must be a whiteboard slug.`);
        }
        if (whiteboard && !boardExists(root, whiteboard)) {
          throw new AutomationError(
            `There is no whiteboard "${whiteboard}" in this project. See \`dreamcontext whiteboard list\`.`,
          );
        }
        const mode = parseModeFlag(opts.mode);
        const slotSpecs = opts.slot ?? [];
        assertOneScheduleForm(slotSpecs, opts);
        if (mode !== 'call' && slotSpecs.length === 0 && (!opts.days || !opts.at)) {
          throw new AutomationError(
            'A scheduled agent needs --slot (repeatable) or --days and --at. Pass --mode call for an agent that runs only when you call it.',
          );
        }
        const slots = mode !== 'call' && slotSpecs.length > 0 ? parseSlotFlags(slotSpecs, new Date()) : undefined;
        const days = parseDaysFlag(opts.days ?? 'daily');
        const effort = parseEffortFlag(opts.effort);
        const post = parsePostFlags(opts.post ?? []);
        let prompt: string | undefined;
        if (opts.promptFile) {
          prompt = readPromptFile(opts.promptFile);
        }
        const choice = newAutomationTool(opts);
        if (choice.tool && whiteboard) throw new AutomationError('Whiteboard agents require --tool claude.');
        let manifest = createAutomation(root, {
          ...choice,
          slug,
          title: opts.title,
          mode,
          photo: opts.photo ?? null,
          days,
          at: opts.at ?? '09:00',
          slots,
          model: opts.model ?? null,
          effort,
          timeoutMinutes: opts.timeout ? Number(opts.timeout) : undefined,
          catchupHours: opts.catchup ? Number(opts.catchup) : undefined,
          prompt,
          enabled: !opts.disabled,
          shared: !!opts.shared,
          // Commander sets `notify: false` for `--no-notify` and leaves it
          // `true` otherwise, so pass it through rather than coercing — `!!` here
          // would be identical today but would silently flip the default if the
          // flag were ever renamed to a plain `--notify`.
          notify: opts.notify,
          // Same Commander shape as `notify`. Written EXPLICITLY into every new
          // manifest rather than left to the read default, which is false — see
          // the field's comment in types.ts for why those two differ.
          learning: opts.learning,
          // Validated in the store's strict write path, so a typo'd mode is a
          // refusal here rather than a gate the owner believes they installed.
          review: opts.review as ReviewMode | undefined,
          whiteboard,
          ...(opts.boardOnly ? { boardOnly: true } : {}),
          ...appOption(root, opts.app),
          ...appToolsOption(opts.appTools),
          ...(post.length ? { post } : {}),
          ...createConditionInput(opts),
        });

        // Every fresh automation gets a `## Flow` block that actually
        // describes what it does — derived from what was just written,
        // never an empty canvas, and NEVER a default `hitl` node: a `hitl`
        // node makes the run stop and ask instead of publish, so drawing one
        // by default would turn every newly created automation into one
        // that never delivers anything. `deriveFlowFromManifest` only draws
        // one when `review` is not `off`, i.e. only when `--review` was
        // actually passed. Written BEFORE the auto-approval below, so the
        // hash the reviewer sees in `show`/`approve` covers the exact flow
        // they are shown.
        manifest = writeFlowSection(root, manifest.slug, deriveFlowFromManifest(manifest));

        const projectRoot = projectRootFor(root);
        registerProject(projectRoot);
        // An agent's create goes through the same door as `agents create`: made on this Mac, so it
        // stamps, unless a background process wrote risky text (`judgeAgentCreate`).
        const judged = stamp || !createNeedsOwner() ? null : judgeAgentCreate(projectRoot, manifest);
        const wantsStamp = stamp || (judged?.ok ?? false);
        // A condition stamps only with the owner's own terminal as its witness (C2); else it waits.
        // What the registry now holds: a routine that posts (consent) or a condition nobody witnessed waits.
        const stamped = wantsStamp && approveMadeHere(root, manifest, new Date(), undefined, undefined, terminalWitness())
          && approvedAsItStands(root, manifest);

        success(`Automation created: automations/${manifest.slug}.md${stamped ? ' (approved on this machine)' : ''}.`);
        if (!wantsStamp) printOwnerApprovalCard(manifest.slug, judged?.risks ?? []);
        else if (!stamped) printPostWait(root, manifest) || printConditionState(root, manifest);
        if (manifest.whiteboard) {
          console.log(chalk.dim(`  Home board: ${manifest.whiteboard}. Every run is scoped to that board.`));
        }
        console.log(chalk.dim('  Private by default — nothing publishes unless you `automations share` it. No secrets'));
        console.log(chalk.dim('  in the manifest either way: a SHARED automation\'s outputs are brain-synced, and the'));
        console.log(chalk.dim('  pre-push scrub blocks credential-SHAPED strings, but PII/hostnames/bespoke tokens'));
        console.log(chalk.dim('  pass through, and `sleep done` auto-pushes when brain sync is on.'));
        if (!existsSync(dispatcherPlistPath())) {
          warn('The launchd dispatcher is not installed — run `dreamcontext automations install` so this can fire on schedule.');
        }
        // `run --force` never bypasses approval: offered only when it would actually run.
        console.log(chalk.dim(stamped
          ? `  Edit its ## Prompt / ## Output instructions, then \`dreamcontext automations run ${manifest.slug} --force\` to test it live.`
          : '  Once the owner approves it, `run --force` tests it live.'));

        if (opts.shared) {
          const result = shareWithAgent(root, manifest.slug, manifest.agent);
          printPublishedPaths(manifest.slug, result);
        }

        const repaired = repairStrayNegations(root);
        for (const line of repaired) {
          warn(`Auto-repaired: removed stray sharing entry "${line}" — that automation is flagged private.`);
        }
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('list')
    .description('List automations with schedule, approval, and last-run status')
    .option('--json', 'Emit as JSON')
    .option('--agent <slug>', "Only this AI Team member's own automations (it and its routines)")
    .action((opts: { json?: boolean; agent?: string }) => {
      const root = ensureContextRoot();
      const projectRoot = projectRootFor(root);

      const repaired = repairStrayNegations(root);
      for (const line of repaired) {
        warn(`Auto-repaired: removed stray sharing entry "${line}" — that automation is flagged private.`);
      }

      const manifests = listAutomations(root).filter((m) => !opts.agent || m.agent === opts.agent);

      if (opts.json) {
        const now = new Date();
        const rows = manifests.map((m) => ({
          ...m,
          nextFireAt: nextFireIso(m, now, { projectRoot }),
          cache: readAutomationCache(root, m.slug),
          approved: checkApproval(projectRoot, m, undefined, 'run').approved,
          shareState: shareStateFor(root, m),
        }));
        console.log(JSON.stringify(rows, null, 2));
        return;
      }

      console.log(header('Automations'));
      if (manifests.length === 0) {
        console.log(chalk.dim('  (none yet — dreamcontext automations create <slug> --title "..." --slot daily@18:00)'));
        return;
      }
      const now = new Date();
      for (const m of manifests) {
        const cache = readAutomationCache(root, m.slug);
        const approval = checkApproval(projectRoot, m, undefined, 'run');
        const enabledBadge = m.enabled ? '' : chalk.dim(' (disabled)');
        const approvalBadge = approval.approved ? '' : chalk.red(` ⚠ ${approval.reason}`);
        const statusBit = cache?.status ? ` · last: ${cache.status}` : ' · never run';
        const { badge, warning } = describeShareState(shareStateFor(root, m), m.slug);
        // `cadenceLabel`, not `formatSchedule`: an on-call agent genuinely has
        // no schedule, and printing "no schedule" next to it would report a
        // deliberate choice as a malformed manifest.
        const next = nextFireLabel(m, now, projectRoot);
        const cadence = m.scheduleError && m.mode !== 'call' ? chalk.red(cadenceLabel(m)) : cadenceLabel(m);
        const conditionBadge = m.condition || m.conditionError ? (m.conditionError ? chalk.red(' ⧖ condition (invalid)') : ' ⧖ condition') : '';
        console.log(`  ${chalk.magentaBright(m.slug)} — ${m.title} · ${cadence}${next ? ` · next ${next}` : ''}${conditionBadge}${enabledBadge}${statusBit}${approvalBadge} · ${badge}`);
        if (warning) warn(`    ${warning}`);
      }
    });

  automations
    .command('show')
    .argument('<slug>', 'Automation slug')
    .description('Show one automation\'s manifest, cache, approval, and orphan state')
    .option('--json', 'Emit as JSON')
    .option('--history <n>', 'Number of history entries to show (default 5)')
    .action((slug: string, opts: { json?: boolean; history?: string }) => {
      const root = ensureContextRoot();
      const projectRoot = projectRootFor(root);

      const repaired = repairStrayNegations(root);
      for (const line of repaired) {
        warn(`Auto-repaired: removed stray sharing entry "${line}" — that automation is flagged private.`);
      }

      const manifest = requireAutomation(root, slug);
      if (!manifest) return;

      const cache = readAutomationCache(root, slug);
      const approval = checkApproval(projectRoot, manifest, undefined, 'run');
      const sidecar = readRunSidecar(root, slug);
      const shareState = shareStateFor(root, manifest);
      const historyLimit = opts.history ? Number(opts.history) : 5;

      if (opts.json) {
        console.log(JSON.stringify({
          manifest,
          nextFireAt: nextFireIso(manifest, new Date(), { projectRoot }),
          cache,
          approved: approval.approved,
          approvalReason: approval.approved ? null : approval.reason,
          // The last run's error is a refusal for want of an approval it has now: history only.
          lastErrorStale: staleApprovalBlock(cache, approval.approved),
          sidecar,
          shareState,
        }, null, 2));
        return;
      }

      console.log(header(`Automation: ${slug}`));
      console.log(`  title: ${manifest.title}`);
      console.log(`  runs: ${cadenceLabel(manifest)}`);
      if (manifest.mode !== 'call' && manifest.schedule && manifest.schedule.slots.length > 1) {
        manifest.schedule.slots.forEach((slot, i) => {
          console.log(chalk.dim(`    slot ${i + 1}: ${formatSlot(slot)}  (--slot "${slotSpec(slot)}")`));
        });
      }
      {
        const next = nextFireLabel(manifest, new Date(), projectRoot);
        if (next) console.log(`  next fire: ${next}`);
      }
      console.log(`  enabled: ${manifest.enabled}`);
      if (manifest.condition || manifest.conditionError) {
        console.log(`  condition: ${manifest.conditionWake === false ? 'wakes the agent when the script is NOT true (exit 1)' : 'wakes the agent when the script is true (exit 0)'}`);
        if (manifest.condition) console.log(visibleScript(manifest.condition, '    '));
        if (manifest.conditionError) console.log(chalk.red(`    invalid, it never fires: ${manifest.conditionError}`));
      }
      // Only when set: an ordinary agent has no board, and a "(none)" line on
      // every agent would read as something missing. A board that has gone
      // away (deleted, or not synced here yet) is called out: the spawn refuses it.
      if (manifest.whiteboard) {
        console.log(
          `  whiteboard: ${manifest.whiteboard}${boardExists(root, manifest.whiteboard)
            ? chalk.dim(' · runs scoped to this board')
            : chalk.red(' · board not found, runs are refused')}`,
        );
      }
      console.log(`  tool: ${manifest.tool ?? 'claude'}${manifest.account ? ' · ' + manifest.account : ''}`);
      console.log(`  model: ${manifest.model ?? '(default)'}`);
      console.log(`  effort: ${manifest.effort ?? '(default)'}`);
      console.log(`  timeout: ${manifest.timeoutMinutes}m · catchup: ${manifest.catchupHours}h`);
      console.log(`  notify: ${manifest.notify ? 'on completion' : chalk.dim('off')}`);
      {
        const pattern = readPattern(manifest);
        const learned = pattern.lessons.length;
        const playbook = pattern.playbook ? 'playbook' : null;
        const parts = [playbook, learned > 0 ? `${learned} lesson${learned === 1 ? '' : 's'}` : null].filter(Boolean);
        console.log(
          `  learning: ${manifest.learning
            ? `on${parts.length > 0 ? ` · ${parts.join(', ')}` : chalk.dim(' · nothing learned yet')}`
            : chalk.dim('off')}`,
        );
        if (manifest.learning && pattern.lessons.length > 0) {
          console.log('  pattern:');
          for (const lesson of pattern.lessons.slice(0, 3)) {
            console.log(chalk.dim(`    [${lesson.date}] ${lesson.text}`));
          }
          if (pattern.lessons.length > 3) {
            console.log(chalk.dim(`    … ${pattern.lessons.length - 3} more in automations/${slug}.md`));
          }
        }
      }
      {
        // Live-computed from the question store, the same primitive the
        // dashboard's own summary reads (`server/routes/automations.ts`'s
        // `summarize`) — covers BOTH an `approval` diff asking to be trusted
        // and a `flow-hitl` node asking mid-run, and the two read
        // differently (see `describeQuestionKind`).
        const question = pendingQuestion(root, slug);
        console.log(
          `  review: ${manifest.review === 'off'
            ? chalk.dim('off — this automation acts without a human verdict')
            : manifest.review === 'output'
              ? 'output — every document waits for your verdict'
              : 'agent — the run decides when to stop and ask'}`,
        );
        const mismatch = reviewMismatch(manifest);
        if (mismatch) warn(`  ${mismatch}`);
        // Rendered right under the mode, not buried in the history: this is the
        // reason the automation is not running, and a `show` that made you infer
        // that from an `awaiting-review` history entry would be hiding the lede.
        if (question) {
          const { label, hint } = describeQuestionKind(question);
          warn(`  ${label} — "${truncateLine(question.question, 100)}" (id ${question.id})`);
          console.log(chalk.dim(`    it will not run again until you answer — ${hint}`));
        }
      }
      console.log(`  approval: ${approval.approved ? chalk.green('approved') : chalk.red(`NOT approved (${approval.reason})`)}`);
      if (!approval.approved && approval.reason === 'never-approved') {
        console.log(chalk.dim('    the owner approves it in its chat card or on the AI Team page'));
      }
      {
        const { badge, warning } = describeShareState(shareState, slug);
        console.log(`  sharing: ${badge}`);
        if (shareState === 'shared') {
          console.log(chalk.dim(`    published: automations/${slug}.md, automations/cache/${slug}.json, automations/output/${slug}/*`));
        }
        if (warning) warn(`  ${warning}`);
      }

      if (cache) {
        if (staleApprovalBlock(cache, approval.approved)) {
          // The last attempt was refused for want of the approval it has now: history, not an
          // error of this automation. Nothing has run since; the next fire is the first real run.
          console.log(`  last run: ${chalk.dim(`none since approval (an attempt at ${cache.lastRunAt ?? '?'} was refused before it)`)}`);
        } else {
          console.log(`  last run: ${cache.lastRunAt ?? '(never)'} · status: ${cache.status ?? '—'}`);
          if (cache.error) console.log(chalk.red(`  error: ${cache.error}`));
        }
        const recent = cache.history.slice(0, historyLimit);
        if (recent.length > 0) {
          console.log('  history:');
          for (const ev of recent) {
            console.log(`    ${ev.firedAt} — ${ev.status}${ev.error ? `: ${ev.error}` : ''}`);
          }
        }
      } else {
        console.log(chalk.dim(`  (never run — \`dreamcontext automations run ${slug} --force\`)`));
      }

      // Read-only orphan-liveness line. Gated on the RUNNER also being dead
      // (not just "a sidecar exists") — a sidecar with an ALIVE runner means a
      // legitimate run is simply in progress right now, and suggesting `kill`
      // there would be the exact footgun this whole subsystem's "never guess
      // a target" design argues against. This is a narrower, safer condition
      // than a literal two-way split on group-liveness alone.
      if (sidecar) {
        const groupAlive = isAlive(sidecar.childPgid);
        const runnerAlive = isAlive(sidecar.runnerPid);
        if (!groupAlive) {
          console.log(chalk.dim(`  stale run record (child group no longer alive) — pgid ${sidecar.childPgid}, started ${sidecar.startedAt}`));
        } else if (!runnerAlive) {
          warn(`a previous run's child group (pgid ${sidecar.childPgid}, started ${sidecar.startedAt}) is still alive — \`dreamcontext automations kill ${slug}\``);
        } else {
          console.log(chalk.dim(`  currently running (pgid ${sidecar.childPgid}, started ${sidecar.startedAt}) — not an orphan, leave it to finish.`));
        }
      }
    });

  automations
    .command('flow')
    .argument('<slug>', 'Automation slug')
    .description("Print this automation's flow graph — its own ## Flow block, or the one implied by its schedule/prompt/review mode")
    .option('--json', 'Emit the graph (and any problems found) as JSON')
    .action((slug: string, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const manifest = requireAutomation(root, slug);
      if (!manifest) return;

      const derived = manifest.flow === null;
      const graph = flowForDisplay(manifest);
      const problems = validateFlowGraph(graph);

      if (opts.json) {
        console.log(JSON.stringify({ flow: graph, derived, problems }, null, 2));
        if (problems.length > 0) process.exitCode = 1;
        return;
      }

      console.log(header(`Flow: ${slug}`));
      console.log(chalk.dim(derived
        ? '  derived — this manifest has no ## Flow block; this is what its schedule/prompt/review mode imply.'
        : "  this automation's own ## Flow block."));
      console.log(chalk.dim(`  ${graph.nodes.length} node(s), ${graph.edges.length} edge(s)`));
      console.log('');
      for (const node of graph.nodes) {
        const entry = nodeEntry(node.kind);
        console.log(`  ${entry.glyph} ${node.id} — ${entry.describe(node)}`);
      }
      if (graph.edges.length > 0) {
        console.log('');
        console.log(chalk.dim('  edges:'));
        for (const e of graph.edges) {
          console.log(chalk.dim(`    ${e.from} → ${e.to}${e.label ? ` (${e.label})` : ''}`));
        }
      }
      console.log('');
      if (problems.length > 0) {
        for (const p of problems) warn(`  ${p}`);
        process.exitCode = 1;
      } else {
        success('  no problems found.');
      }
    });

  automations
    .command('pattern')
    .argument('<slug>', 'Automation slug')
    .description('Show what this automation has learned — its playbook and lesson ledger')
    .option('--json', 'Emit as JSON')
    .action((slug: string, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const manifest = requireAutomation(root, slug);
      if (!manifest) return;
      const pattern = readPattern(manifest);

      if (opts.json) {
        console.log(JSON.stringify({ slug, learning: manifest.learning, ...pattern }, null, 2));
        return;
      }

      console.log(header(`Pattern: ${slug}`));
      if (!manifest.learning) {
        console.log(chalk.dim('  learning is off — nothing reads or writes this pattern.'));
      }
      if (pattern.playbook) {
        console.log(pattern.playbook.split('\n').map((l) => `  ${l}`).join('\n'));
        console.log('');
      }
      if (pattern.lessons.length === 0) {
        console.log(chalk.dim('  No lessons recorded yet.'));
        return;
      }
      console.log(`  ${chalk.dim(`Lessons (${pattern.lessons.length}, newest first, every one kept)`)}`);
      for (const lesson of pattern.lessons) {
        console.log(`    ${chalk.dim(`[${lesson.date}]`)} ${lesson.text}`);
      }
    });

  automations
    .command('learn')
    .argument('<slug>', 'Automation slug')
    .description('Record what a run learned into this automation\'s pattern (the run calls this itself)')
    .option('--lesson <text>', 'One line: what you learned that makes the next run more accurate')
    .option('--playbook <text>', 'Replace the standing playbook (how this job is best done)')
    .option('--playbook-file <path>', 'Read the playbook from a file instead')
    .action((slug: string, opts: { lesson?: string; playbook?: string; playbookFile?: string }) => {
      if (refuseOtherAgent(slug, 'learn')) return;
      const root = ensureContextRoot();
      try {
        const manifest = requireAutomation(root, slug);
        if (!manifest) return;
        // Refusing when learning is off is the honest answer, not pedantry: a
        // pattern nothing ever reads is a file that quietly accumulates while
        // the operator believes the automation is improving.
        if (!manifest.learning) {
          warn(`"${slug}" has learning off — nothing would ever read this pattern.`);
          console.log(chalk.dim(`  Set \`learning: true\` in automations/${slug}.md, then re-approve (it is a hashed field).`));
          process.exitCode = 1;
          return;
        }
        let playbook = opts.playbook;
        if (opts.playbookFile) {
          if (!existsSync(opts.playbookFile)) {
            throw new AutomationError(`--playbook-file not found: ${opts.playbookFile}`);
          }
          // A board agent may run `learn <self>`; its playbook lands in the synced
          // manifest, so the file must come from its own writable folders.
          playbook = readFileSync(scopedReadablePath(root, opts.playbookFile, '--playbook-file'), 'utf-8');
        }
        const updated = recordLesson(root, slug, { lesson: opts.lesson, playbook });
        const pattern = readPattern(updated);
        success(`Pattern updated for "${slug}".`);
        if (opts.lesson) {
          console.log(chalk.dim(`  lessons: ${pattern.lessons.length} (none is dropped; each is its own line)`));
        }
        if (playbook !== undefined) console.log(chalk.dim('  playbook rewritten.'));
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('propose')
    .argument('<slug>', 'Automation slug')
    .description('Stop and ask a human before acting (a run calls this about itself; it cannot be called by hand)')
    .option('--title <text>', 'What you are proposing, in a few words')
    .option('--summary <text>', 'One line for the notification banner (default: the body\'s first line)')
    .option('--body <text>', 'What the human judges: the proposed document, or what you want to do next')
    .option('--body-file <path>', 'Read the body from a file instead')
    .option(
      '--choice <text>',
      `An option the human can press (repeatable, max ${QUESTION_CHOICES_MAX}, ${QUESTION_CHOICE_MAX_CHARS} chars each)`,
      collectChoice,
      [],
    )
    .option(
      '--routine',
      'Propose a scheduled routine for yourself; the first choice sets it up (works in a conversation even with review off)',
    )
    .action((slug: string, opts: { title?: string; summary?: string; body?: string; bodyFile?: string; choice: string[]; routine?: boolean }) => {
      if (refuseOtherAgent(slug, 'propose')) return;
      const root = ensureContextRoot();
      try {
        const manifest = requireAutomation(root, slug);
        if (!manifest) return;
        // Refusing under `review: off` is the same honesty as `learn` refusing
        // when learning is off: a proposal nobody is watching for is a run
        // that stops and waits forever, and this automation's manifest says
        // plainly that it does not do that.
        //
        // The one exception is a ROUTINE proposed in a conversation turn: the owner
        // started this turn by typing, so they are watching for the answer, and a
        // routine is never set up without one (`create --answer`).
        const conversationRoutine = !!opts.routine
          && ownerInTurn(root, slug, process.env.DREAMCONTEXT_AUTOMATION_RUN);
        // A task job's step is watched too: its task waits on the owner (AI Team v2 C1-5).
        const taskStepQuestion = isTaskStepRunOf(root, slug);
        if (manifest.review === 'off' && !conversationRoutine && !taskStepQuestion) {
          warn(`"${slug}" has review off — a proposal would be created that nothing is watching for.`);
          console.log(chalk.dim(`  Set \`review: agent\` in automations/${slug}.md, then re-approve (it is a hashed field).`));
          console.log(chalk.dim('  That applies to --choice too: buttons nobody is watching for are still nobody watching.'));
          process.exitCode = 1;
          return;
        }
        // The caps are enforced in `parseChoices` (hitl.ts) for every producer
        // and every reader, and that floor TRUNCATES silently — correct for a
        // file synced from a teammate, wrong for a run typing a command right
        // now. So the CLI refuses instead: a run that believes it offered five
        // options and got four should be told, not quietly corrected.
        const choices = opts.choice.map((c) => c.trim()).filter(Boolean);
        if (choices.length > QUESTION_CHOICES_MAX) {
          error(`A question offers at most ${QUESTION_CHOICES_MAX} choices — you gave ${choices.length}.`);
          process.exitCode = 1;
          return;
        }
        const tooLong = choices.find((c) => c.length > QUESTION_CHOICE_MAX_CHARS);
        if (tooLong) {
          error(`A choice is at most ${QUESTION_CHOICE_MAX_CHARS} characters — "${tooLong}" is ${tooLong.length}.`);
          process.exitCode = 1;
          return;
        }
        let body = opts.body;
        if (opts.bodyFile) {
          if (!existsSync(opts.bodyFile)) throw new AutomationError(`--body-file not found: ${opts.bodyFile}`);
          // Same rule as `learn --playbook-file`: the body is stored in the brain.
          body = readFileSync(scopedReadablePath(root, opts.bodyFile, '--body-file'), 'utf-8');
        }
        if (!opts.title?.trim() || !body?.trim()) {
          error('A proposal needs both --title and --body (or --body-file).');
          process.exitCode = 1;
          return;
        }
        if (opts.routine && choices.length === 0) {
          error('A routine proposal needs --choice: the first one sets the routine up.');
          process.exitCode = 1;
          return;
        }
        const result = proposeFromRun(root, slug, {
          title: opts.title, summary: opts.summary, body,
          ...(choices.length > 0 ? { choices } : {}),
          ...(opts.routine ? { routine: true } : {}),
        });
        if (!result.ok) {
          error(result.reason);
          process.exitCode = 1;
          return;
        }
        success(`Proposal recorded for "${slug}" — waiting for a human verdict.`);
        console.log(chalk.dim(`  card ${result.card.id}`));
        if (result.card.choices.length > 0) {
          console.log(chalk.dim(`  choices: ${result.card.choices.join(' · ')}`));
        }
        console.log(chalk.dim('  Stop here. Your session stays on disk; the verdict resumes it.'));
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  // ── The channel ───────────────────────────────────────────────────────────
  //
  // `post` is the ONLY way anything reaches an agent's channel on the agent's
  // own behalf. It is deliberately an explicit verb the run calls, not a
  // summary derived from its transcript: a derived summary posts on every run
  // whether or not there was anything to say, and the whole value of the
  // channel is that an unremarkable run stays silent.

  automations
    .command('post')
    .argument('<slug>', 'Automation slug')
    .argument('<text>', 'What is IMPORTANT about this run, in skimmable markdown (one list item per line)')
    .description('Post to this automation\'s channel (a run calls this about itself)')
    .option('--file <path>', 'Brain-relative path to attach (repeatable, max 4): it also goes to the routine\'s places (Slack, Telegram) with the text, so put the text and every file in ONE post; a file that does not go is named with why', collectFile, [])
    .option('--kv <pair>', `A key=value summary row (repeatable, max ${THREAD_SUMMARY_MAX_ROWS})`, collectKv, [])
    .option('--run <id>', 'The run this belongs to (default: this run, from the environment)')
    .option('--title <text>', `Threads: the post's title, plain text (at most ${THREADS_TITLE_MAX} characters; the run's first post only)`)
    .option('--kind <kind>', `Threads: what it is, ${THREAD_POST_KINDS.join('|')} (the run's first post only)`)
    .option('--channel <id>', 'Threads: the channel it belongs to (`dreamcontext threads channels`); none fits: leave it out (All)')
    .option('--priority', 'Threads: it rings once on his phone and Mac. Only for a plan or proposal that waits for his yes, something broken in production or money, a deadline today')
    .action(async (slug: string, text: string, opts: { file: string[]; kv: ThreadSummaryRow[]; run?: string; title?: string; kind?: string; channel?: string; priority?: boolean }) => {
      if (refuseOtherAgent(slug, 'post')) return;
      const root = ensureContextRoot();
      try {
        const manifest = requireAutomation(root, slug);
        if (!manifest) return;
        if (!text.trim()) {
          error('A post needs something to say.');
          process.exitCode = 1;
          return;
        }
        // The summary is FIGURES, and both halves have to be there for a row to
        // mean anything — `--kv wau` names a number it never gives. Refused
        // here rather than dropped, so a run that believes it reported a figure
        // is told that it did not.
        const blank = opts.kv.find((row) => !row.key || !row.value);
        if (blank) {
          error(`A --kv row needs both halves: "${blank.key}${blank.value ? `=${blank.value}` : ''}" is missing one.`);
          process.exitCode = 1;
          return;
        }
        // Refused LOUDLY rather than left to the store's own cap: a run that
        // thinks it posted seven rows and got six has been lied to about what
        // the human will read.
        if (opts.kv.length > THREAD_SUMMARY_MAX_ROWS) {
          error(`A summary carries at most ${THREAD_SUMMARY_MAX_ROWS} rows — you gave ${opts.kv.length}.`);
          process.exitCode = 1;
          return;
        }
        // A file that is not there is refused before anything is written: a post that lists it
        // would read as sent, in the thread and in every place the result goes.
        const missing = opts.file.map((f) => f.trim()).filter((f) => f && !existsSync(resolve(root, f)));
        if (missing.length) {
          error(`No such file: ${missing.join(', ')} (a --file path is relative to the brain folder, _dream_context/).`);
          process.exitCode = 1;
          return;
        }
        // Resolution order: what you were told, then what your environment
        // knows, then the newest run already in the channel. The env vars are
        // HINTS — the slug is still a required positional and is still
        // validated, so a forged or leaked variable buys nothing.
        const runId =
          opts.run?.trim() ||
          process.env.DREAMCONTEXT_AUTOMATION_RUN?.trim() ||
          listThreadRuns(root, slug, 1)[0]?.runId ||
          '';
        if (!runId) {
          // Inventing a run id here would put the post in a thread no run will
          // ever close, which reads to the human as an agent talking to itself.
          error(`No run to post to. "${slug}" has no runs in its channel yet — pass --run <fired-at ISO> if you mean a specific one.`);
          process.exitCode = 1;
          return;
        }
        // Threads (plan threads, C3): --title/--kind/--channel ride the run's FIRST agent entry,
        // which is what the feed reads as the post. Refused before anything is written.
        // A follow-up drops these fields anyway, so only the first agent entry can be refused
        // for a bad --title or --kind.
        const wantsThreadFields = opts.title !== undefined || opts.kind !== undefined || opts.priority === true
          || (opts.channel !== undefined && opts.channel.trim() !== '');
        const firstAgentEntry = !readThread(root, slug, { runId }).some((e) => e.kind === 'agent');
        const project = vaultAtPath(projectRootFor(root))?.name;
        const threadFields: ReturnType<typeof threadsPostFields> = firstAgentEntry
          ? threadsPostFields(opts, undefined, project ? { project, slug: manifest.agent || slug } : null)
          : { fields: {} };
        if ('error' in threadFields) {
          error(threadFields.error);
          process.exitCode = 1;
          return;
        }
        // A post from the run's own child is stamped with the run's key (plan Y3, AA3): only the
        // parent runner, which minted the key, can verify it; nothing else forwards.
        const stampKey = process.env[RUN_POST_STAMP_ENV];
        const ownRun = !!stampKey && runId === process.env.DREAMCONTEXT_AUTOMATION_RUN?.trim();
        const entry = appendThreadEntry(root, slug, {
          runId,
          kind: 'agent',
          text,
          files: opts.file,
          ...(opts.kv.length > 0 ? { summary: opts.kv } : {}),
          via: 'cli',
          ...(firstAgentEntry ? threadFields.fields : {}),
          ...(ownRun ? { runStamp: (id: string, hash: string) => runPostStamp(stampKey!, id, hash) } : {}),
        });
        success(`Posted to "${slug}".`);
        if (wantsThreadFields && !firstAgentEntry) {
          console.log(chalk.dim('  --title, --kind, --channel and --priority apply to the run\'s first post only: this one is a follow-up in its thread.'));
        } else if (firstAgentEntry && threadFields.notice) {
          console.error(threadFields.notice);
        }
        console.log(chalk.dim(`  run ${runId} · entry ${entry.id}`));
        if (entry.files?.length) console.log(chalk.dim(`  files: ${entry.files.join(', ')}`));
        if (entry.summary?.length) {
          console.log(chalk.dim(`  summary: ${entry.summary.map((r) => `${r.key}=${r.value}`).join(' · ')}`));
        }
        // The app rings it (his phone is only reachable from there); with the app closed, the Mac does.
        if (entry.priority === 'priority' && project) await ringRunPost(formatRef(project, slug, runId));
        // Retention is ANNOUNCED, never silent — the same rule the answered-
        // question prune follows. A channel that quietly loses its history is
        // indistinguishable from one that was never written to.
        const pruned = pruneThreads(root, slug);
        if (pruned > 0) console.log(chalk.dim(`  pruned ${pruned} day file${pruned === 1 ? '' : 's'} past retention.`));
        // slack-uye-botlari C5: a Super routine's handed-over fire also reaches its places, once,
        // with the post's files. What did not land is said here AND in the thread, never only "sent".
        const outward = await postSuperRoutineResult(root, manifest, text, { ...(entry.files?.length ? { files: entry.files } : {}) });
        if (outward.outcome === 'sent') {
          const missed = noteUndelivered(root, slug, runId, outward.report, 'cli');
          for (const r of outward.report) {
            if (r.text && !r.notSent.length) console.log(chalk.dim(`  also sent to ${r.place}${r.sent.length ? ` with ${r.sent.join(', ')}` : ''}.`));
          }
          for (const line of missed) console.error(chalk.yellow(`  ${line}`));
          if (missed.length) process.exitCode = 1;
        } else if (outward.outcome === 'spent') {
          console.error(chalk.yellow("  not sent to this routine's places: this run's result already went out with an earlier post (one post per run). Put the text and every --file in ONE post."));
          if (entry.files?.length) process.exitCode = 1;
        } else if (outward.outcome === 'failed') {
          console.error(chalk.yellow(`  not sent to this routine's places: ${outward.why ?? 'no cause was reported'}`));
          process.exitCode = 1;
        }
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('thread')
    .argument('<slug>', 'Automation slug')
    .description('Read an automation\'s channel — every run, or one run\'s thread')
    .option('--run <id>', 'Only this run')
    .option('--limit <n>', 'Show at most N entries (newest kept)')
    .option('--json', 'Emit as JSON')
    .action((slug: string, opts: { run?: string; limit?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      try {
        const manifest = requireAutomation(root, slug);
        if (!manifest) return;
        const limit = opts.limit ? Number.parseInt(opts.limit, 10) : undefined;
        if (opts.limit !== undefined && (!Number.isFinite(limit) || (limit as number) <= 0)) {
          error('--limit takes a positive whole number.');
          process.exitCode = 1;
          return;
        }
        const all = readThread(root, slug, { limit, runId: opts.run });
        const unread = threadUnread(root, slug);

        if (opts.json) {
          console.log(JSON.stringify({ slug, entries: all, unread }, null, 2));
          return;
        }

        console.log(header(`#${slug}${opts.run ? ` · run ${opts.run}` : ''}`));
        if (all.length === 0) {
          console.log(chalk.dim(opts.run ? '  That run has no entries.' : '  No runs yet — the first fire opens this channel.'));
          return;
        }
        let lastRun = '';
        for (const e of all) {
          if (e.runId !== lastRun) {
            console.log(chalk.dim(`  ── run ${e.runId}`));
            lastRun = e.runId;
          }
          const when = e.at.slice(11, 16);
          const who = e.kind === 'agent' ? chalk.bold(manifest.title) : e.kind === 'user' ? chalk.bold(e.via === 'app' ? `the app ${e.app ?? ''}` : 'you') : chalk.dim('·');
          const body = e.kind === 'system' ? chalk.dim(e.text) : toldText(e);
          console.log(`  ${chalk.dim(when)} ${who} ${body}`);
          if (e.files?.length) console.log(chalk.dim(`         ${e.files.join(', ')}`));
        }
        if (unread.count > 0) console.log(chalk.dim(`\n  ${unread.count} unread on this machine — \`dreamcontext automations read ${slug}\` clears it.`));
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('read')
    .argument('<slug>', 'Automation slug')
    .description('Mark this automation\'s channel read on this machine')
    .option('--up-to <id>', 'Mark read only up to this entry id (default: everything)')
    .action((slug: string, opts: { upTo?: string }) => {
      const root = ensureContextRoot();
      try {
        const manifest = requireAutomation(root, slug);
        if (!manifest) return;
        const entries = readThread(root, slug);
        const target = opts.upTo?.trim() || entries[entries.length - 1]?.id;
        if (!target) {
          console.log(chalk.dim(`  "${slug}" has nothing to read.`));
          return;
        }
        // Monotonic by construction in the store — an older id is ignored
        // rather than rewinding the watermark, the same refusal `ackAttention`
        // makes. The watermark is per MACHINE and never synced.
        markThreadRead(root, slug, target);
        const after = threadUnread(root, slug);
        success(`Marked "${slug}" read on this machine.`);
        if (after.count > 0) console.log(chalk.dim(`  ${after.count} still unread (newer than ${target}).`));
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('questions')
    .argument('[slug]', 'Automation slug (omit to list every question awaiting an answer)')
    .description('List questions awaiting a human answer — an approval diff to trust, or a run that stopped mid-flight to ask')
    .action((slug: string | undefined) => {
      const root = ensureContextRoot();

      let open: AutomationQuestion[];
      if (slug) {
        const manifest = requireAutomation(root, slug);
        if (!manifest) return;
        // Every open one: a same-slug pair can have one per target.
        open = listQuestions(root, slug).filter((q) => q.state === 'pending');
      } else {
        // No slug ⇒ every open question, project-wide. This is the answer to
        // "what am I holding up?", and it must work with no arguments, because
        // the person asking it has just been told by a snapshot that something
        // is waiting and does not necessarily know which automation.
        open = allPendingQuestions(root);
      }

      if (open.length === 0) {
        console.log(chalk.dim(slug ? `  "${slug}" has nothing awaiting an answer.` : '  Nothing is waiting for an answer.'));
        return;
      }

      console.log(header(`Awaiting your answer (${open.length})`));
      for (const q of open) {
        const { label, hint } = describeQuestionKind(q);
        console.log(`  ${chalk.bold(q.slug)} — ${label}`);
        console.log(`    ${truncateLine(q.question, 160)}`);
        if (q.choices.length > 0) console.log(chalk.dim(`    choices: ${q.choices.join(' | ')}`));
        console.log(chalk.dim(`    ${q.createdAt} · id ${q.id} · ${hint}`));
      }
    });

  automations
    .command('answer')
    .argument('<id>', 'Question id — `dreamcontext automations questions` lists what is open')
    .argument('<answer>', 'Your answer — free text for a mid-run question; approve/yes/reject/no for an approval question')
    .description('Answer a question a run is waiting on')
    .action(async (id: string, answerText: string) => {
      const root = ensureContextRoot();
      const question = allPendingQuestions(root).find((q) => q.id === id);
      if (!question) {
        error('That question is not open — it may have been answered elsewhere, or the id is wrong (`dreamcontext automations questions` lists what is open).');
        process.exitCode = 1;
        return;
      }
      if (!answerText.trim()) {
        error('An answer cannot be empty.');
        process.exitCode = 1;
        return;
      }
      try {
        if (question.kind === 'approval') {
          await answerApprovalQuestion(root, question, answerText);
        } else {
          await answerFlowHitlQuestion(root, question, answerText);
        }
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('session')
    .argument('<slug>', 'Automation slug')
    .description('Show the session for a run, including turns, tool calls and errors')
    .option('--run <n>', 'Which run, newest first (default: the most recent one that has a session)')
    .option('--path', 'Print only the transcript path')
    .option('--json', 'Emit the parsed session as JSON')
    .option('-n, --limit <n>', 'Number of transcript items to show (default 40)')
    .action((slug: string, opts: { run?: string; path?: boolean; json?: boolean; limit?: string }) => {
      const root = ensureContextRoot();
      const manifest = requireAutomation(root, slug);
      if (!manifest) return;

      const cache = readAutomationCache(root, slug);
      const runNumber = opts.run ? Number(opts.run) : undefined;
      if (runNumber !== undefined && (!Number.isInteger(runNumber) || runNumber < 1)) {
        error('--run must be a positive integer (1 = most recent).');
        process.exitCode = 1;
        return;
      }
      const resolved = resolveRunSession(cache, { runNumber, slug, projectRoot: dirname(root) });
      if (!resolved) {
        if (runNumber !== undefined) {
          // An explicitly-named run that does not exist is a user error, and
          // exits like every other "no such thing" here (requireAutomation).
          // "Never run at all" is not — it is a true, unremarkable answer.
          error(`No run #${runNumber} for "${slug}" — \`dreamcontext automations show ${slug}\` lists its history.`);
          process.exitCode = 1;
          return;
        }
        console.log(chalk.dim(`  "${slug}" has never run.`));
        return;
      }

      if (opts.path) {
        if (resolved.transcriptPath) console.log(resolved.transcriptPath);
        else process.exitCode = 1;
        return;
      }

      const digest = resolved.transcriptPath ? readSessionDigest(resolved.transcriptPath) : null;

      if (opts.json) {
        console.log(JSON.stringify({
          slug,
          runNumber: resolved.runNumber,
          event: resolved.event,
          sessionId: resolved.sessionId,
          transcriptPath: resolved.transcriptPath,
          digest,
        }, null, 2));
        return;
      }

      const ev = resolved.event;
      console.log(header(`Session: ${slug} · run #${resolved.runNumber}`));
      console.log(`  fired: ${ev.firedAt} · status: ${ev.status}`);
      if (ev.error) console.log(chalk.red(`  error: ${ev.error}`));
      console.log(`  session: ${resolved.sessionId ?? chalk.dim('(no session recorded)')}`);
      if (ev.costUsd !== null || ev.numTurns !== null) {
        const bits = [
          ev.numTurns !== null ? `${ev.numTurns} turns` : null,
          ev.costUsd !== null ? `$${ev.costUsd.toFixed(4)}` : null,
          ev.permissionDenials > 0 ? chalk.yellow(`${ev.permissionDenials} permission denials`) : null,
        ].filter(Boolean);
        if (bits.length > 0) console.log(`  ${bits.join(' · ')}`);
      }

      if (!resolved.transcriptPath) {
        // A missing transcript is normal, not a fault: `claude` writes one only
        // once a session has produced a turn, and nothing in dreamcontext owns
        // that file's lifetime.
        console.log(chalk.dim('  transcript: unavailable on this Mac.'));
        if (ev.outputPath) console.log(chalk.dim(`  output document: ${ev.outputPath}`));
        return;
      }
      console.log(chalk.dim(`  transcript: ${resolved.transcriptPath}`));
      if (!digest) {
        console.log(chalk.dim('  transcript could not be read.'));
        return;
      }
      const toolSummary = Object.entries(digest.toolCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([name, n]) => `${name}×${n}`)
        .join(' ');
      console.log(`  ${digest.toolCalls} tool calls${toolSummary ? ` (${toolSummary})` : ''}${digest.toolErrors > 0 ? chalk.yellow(` · ${digest.toolErrors} failed`) : ''}`);

      // A non-numeric --limit must fall back to the default, not become NaN —
      // `slice(-NaN)` is `slice(0)`, which silently dumps the whole transcript.
      const parsedLimit = Number(opts.limit);
      const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.floor(parsedLimit) : 40;
      const shown = digest.items.slice(-limit);
      if (shown.length < digest.items.length) {
        console.log(chalk.dim(`  … ${digest.items.length - shown.length} earlier items hidden (--limit ${digest.items.length} for all)`));
      }
      console.log('');
      for (const item of shown) {
        if (item.kind === 'user') {
          console.log(chalk.dim(`  › ${truncateLine(item.text ?? '')}`));
        } else if (item.kind === 'text') {
          console.log(`  ${truncateLine(item.text ?? '')}`);
        } else if (item.kind === 'thinking') {
          console.log(chalk.dim(`  ~ ${truncateLine(item.text ?? '')}`));
        } else if (item.kind === 'tool') {
          const mark = item.status === 'error' ? chalk.red('✗') : chalk.dim('·');
          console.log(`  ${mark} ${chalk.cyan(toolCallLabel(item))}`);
        }
      }
    });

  automations
    .command('run')
    .argument('<slug>', 'Automation slug')
    .description('Run one automation now — dueness and sleep-deference bypassed only with --force')
    .option('-f, --force', 'Bypass dueness and sleep-deference. Never bypasses approval or the orphan guard.')
    .action(async (slug: string, opts: { force?: boolean }) => {
      const root = ensureContextRoot();
      const manifest = requireAutomation(root, slug);
      if (!manifest) return;

      try {
        const now = new Date();
        let fireAt = now;
        // An ON-CALL agent has no schedule to be due against — `run` IS the
        // call, so gating it on dueness would make the only way to use one a
        // `--force`, and train the owner to reach for that flag by habit on
        // scheduled agents too. `--force` keeps its real meaning: overriding a
        // schedule that says not yet.
        if (!opts.force && manifest.mode !== 'call') {
          const cache = readAutomationCache(root, slug);
          const due = isDue(manifest.schedule, cache?.lastFireAt ?? null, now, manifest.catchupHours, manifest.mode);
          if (!due.due) {
            warn(`"${slug}" is not due right now (${due.reason}) — pass --force to run anyway.`);
            process.exitCode = 1;
            return;
          }
          fireAt = due.fireAt ?? now;
        }
        // Only the due-check branch is a scheduled fire (its condition runs first); --force and a
        // call are a human asking, which always gets the agent.
        const scheduled = !opts.force && manifest.mode !== 'call';
        const outcome = await runAutomation(root, slug, { force: opts.force, fireAt, now: () => now, host: 'cli', ...(scheduled ? { scheduledFire: true as const } : {}) });
        printRunOutcome(outcome);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('tick')
    .argument('[slug]', 'Tick only this automation (dueness-gated, current project) — omit for the whole project')
    .description('Simulate a dispatcher tick: evaluate dueness and run whatever is due (never forces)')
    .option('-a, --all', 'Tick every project registered on this machine')
    .option('--json', 'Emit the tick result as JSON')
    .action(async (slug: string | undefined, opts: { all?: boolean; json?: boolean }) => {
      if (opts.all) {
        // Machine-scoped: iterates the registry at ~/.dreamcontext/automations.json,
        // never the current project. MUST succeed from ANY cwd — including
        // one with no _dream_context/ at all — because this is exactly how
        // the generated launchd wrapper invokes it (§1.1): the real
        // dispatcher runs with no project directory whatsoever. Deliberately
        // resolved BEFORE any ensureContextRoot() call below, which throws
        // when no brain is found in cwd — that throw is correct for every
        // OTHER verb in this file, but --all must never reach it.
        try {
          const result = await tickAll({ log: opts.json ? undefined : (l) => console.log(chalk.dim(`  ${l}`)) });
          if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
          printTickAllResult(result);
        } catch (err) {
          handleAutomationsError(err);
        }
        return;
      }

      // Everything below operates on THIS project, so a brain is required —
      // matches every other project-scoped verb in this file (create/list/
      // show/run/enable/disable/approve/kill/remove), which all call this
      // unguarded so a missing brain bubbles to main()'s own top-level
      // handler with its existing "_dream_context/ not found" message.
      const root = ensureContextRoot();
      const projectRoot = projectRootFor(root);

      try {
        if (slug) {
          const manifest = requireAutomation(root, slug);
          if (!manifest) return;

          // Mirror tickProject's own per-manifest decision procedure EXACTLY
          // (tick.ts, frozen/out of scope for this file) — same
          // enabled-before-dueness order, same verdict wording, same log
          // lines. This command's whole purpose is to simulate what a real
          // tick would do for one slug, so it must never decide differently
          // than tickProject would for that same slug — in particular, a
          // disabled automation must never reach isDue/runAutomation at all.
          if (!manifest.enabled) {
            if (opts.json) { console.log(JSON.stringify({ slug, verdict: 'disabled' }, null, 2)); return; }
            console.log(`  ${chalk.magentaBright(slug)}: disabled`);
            return;
          }

          const now = new Date();
          const cache = readAutomationCache(root, slug);
          const due = isDue(manifest.schedule, cache?.lastFireAt ?? null, now, manifest.catchupHours, manifest.mode);
          if (!due.due) {
            if (opts.json) { console.log(JSON.stringify({ slug, verdict: due.reason }, null, 2)); return; }
            console.log(`  ${chalk.magentaBright(slug)}: ${due.reason}`);
            return;
          }

          const logFn = opts.json ? undefined : (l: string) => console.log(chalk.dim(`  ${l}`));
          logFn?.(`[automations] ${slug} is due (fire ${due.fireAt?.toISOString() ?? 'unknown'}) — running`);
          const outcome = await runAutomation(root, slug, { fireAt: due.fireAt ?? now, now: () => now, host: 'cli', log: logFn, scheduledFire: true });
          logFn?.(`[automations] ${slug} finished: ${outcome.status}`);
          if (opts.json) { console.log(JSON.stringify(outcome, null, 2)); return; }
          printRunOutcome(outcome);
          return;
        }

        const result = await tickProject(projectRoot, {});
        if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
        printTickProjectResult(result);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('schedule')
    .argument('<slug>', 'Automation slug')
    .description("Show or edit an automation's fire slots and catch-up window — no YAML editing, no re-approval (neither is approval-hashed)")
    .option('--slot <spec>', 'Replace every slot with these (repeatable): mon-fri@16:30, 2w:mon@10:00, month:last@09:00, cron:…', collectSlot, [])
    .option('--add <spec>', 'Add a slot, keeping the others (repeatable)', collectSlot, [])
    .option('--remove <n>', 'Remove slot n (1-based, as numbered by this command), repeatable', collectSlot, [])
    .option('--days <daily|mon,wed>', 'One-slot shorthand, with --at: replace the schedule with one weekly slot')
    .option('--at <HH:MM>', 'One-slot shorthand, with --days')
    .option('--catchup <hours>', `How long after a missed slot it may still run, in hours, 1-${MAX_CATCHUP_HOURS} (default ${DEFAULT_CATCHUP_HOURS})`)
    .option('--json', 'Emit the resulting schedule as JSON')
    .action((slug: string, opts: {
      slot: string[]; add: string[]; remove: string[]; days?: string; at?: string; catchup?: string; json?: boolean;
    }) => {
      const root = ensureContextRoot();
      try {
        const manifest = requireAutomation(root, slug);
        if (!manifest) return;
        const now = new Date();
        const editingSlots = opts.slot.length > 0 || opts.add.length > 0 || opts.remove.length > 0 || !!opts.days || !!opts.at;
        const editingCatchup = opts.catchup !== undefined;
        const editing = editingSlots || editingCatchup;

        let catchupHours: number | undefined;
        if (editingCatchup) {
          const n = Number(opts.catchup);
          if (!Number.isInteger(n) || n < 1 || n > MAX_CATCHUP_HOURS) {
            throw new AutomationError(`--catchup ${opts.catchup}: give whole hours between 1 and ${MAX_CATCHUP_HOURS}.`);
          }
          catchupHours = n;
        }

        let updated = manifest;
        if (editing && manifest.mode === 'call') {
          throw new AutomationError(`"${slug}" is on-call — it has no schedule to edit. Put it on one with \`dreamcontext automations edit ${slug} --mode sched --slot "mon-fri@09:00"\`.`);
        }
        if (editingSlots) {
          if ((opts.days || opts.at) && (opts.slot.length > 0 || opts.add.length > 0 || opts.remove.length > 0)) {
            throw new AutomationError('--days/--at replace the whole schedule with one slot — do not combine them with --slot, --add or --remove.');
          }
          if (opts.slot.length > 0 && (opts.add.length > 0 || opts.remove.length > 0)) {
            throw new AutomationError('--slot replaces every slot — use it alone, or use --add/--remove to change the current ones.');
          }
          let slots: ScheduleSlot[];
          if (opts.days || opts.at) {
            if (!opts.days || !opts.at) throw new AutomationError('--days and --at go together.');
            slots = [{ kind: 'weekly', days: parseDaysFlag(opts.days), at: opts.at }];
          } else if (opts.slot.length > 0) {
            slots = parseSlotFlags(opts.slot, now);
          } else {
            if (manifest.schedule === null) {
              throw new AutomationError(
                `"${slug}" has no valid schedule${manifest.scheduleError ? ` (${manifest.scheduleError})` : ''} — set one with --slot.`,
              );
            }
            const current = manifest.schedule.slots;
            const drop = new Set(opts.remove.map((raw) => {
              const n = Number(raw);
              if (!Number.isInteger(n) || n < 1 || n > current.length) {
                throw new AutomationError(`--remove ${raw}: there is no slot ${raw} (this agent has ${current.length}).`);
              }
              return n - 1;
            }));
            slots = [...current.filter((_, i) => !drop.has(i)), ...parseSlotFlags(opts.add, now)];
            if (slots.length === 0) {
              throw new AutomationError('That would leave no slots — a scheduled agent needs at least one. Use --slot to replace them instead.');
            }
          }
          // Validated by the store's one schedule validator on the way in.
          scheduleFromInput({ slots });
          updated = updateAutomation(root, slug, { slots, catchupHours });
        } else if (editingCatchup) {
          updated = updateAutomation(root, slug, { catchupHours });
        }

        if (opts.json) {
          console.log(JSON.stringify({
            slug,
            schedule: updated.schedule,
            catchupHours: updated.catchupHours,
            label: cadenceLabel(updated),
            nextFireAt: nextFireIso(updated, now, { projectRoot: projectRootFor(root) }),
          }, null, 2));
          return;
        }

        console.log(header(`Schedule: ${slug}`));
        if (updated.mode === 'call') {
          console.log('  When you call it — no schedule.');
          return;
        }
        if (updated.schedule === null) {
          warn(`  ${cadenceLabel(updated)}`);
          return;
        }
        updated.schedule.slots.forEach((slot, i) => {
          console.log(`  ${i + 1}. ${formatSlot(slot)}  ${chalk.dim(`--slot "${slotSpec(slot)}"`)}`);
        });
        const next = nextFireLabel(updated, now, projectRootFor(root));
        console.log(next ? `  next fire: ${next}` : chalk.dim(updated.enabled ? '  no upcoming fire' : '  disabled — no upcoming fire'));
        console.log(`  catch-up: ${updated.catchupHours}h after a missed slot`);
        if (editing) success(`Schedule saved: ${cadenceLabel(updated)}, catch-up ${updated.catchupHours}h (no re-approval needed).`);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('edit')
    .argument('<slug>', 'Automation or AI Team member slug')
    .description("Change a routine in place (its history and thread stay): title, job or prompt, schedule, mode, model, condition, app tools. The owner's approval card asks again when an agent changes what it does")
    .option('--title <text>', 'Its new title')
    .option('--job <text>', "A member's routine: what it asks of the member (replaces the whole job)")
    .option('--prompt <text>', 'An automation that is its own member: its whole new prompt')
    .option('--prompt-file <path>', 'The same, read from a file')
    .option('--slot <spec>', 'Replace every slot with these (repeatable): mon-fri@16:30, 2w:mon@10:00, month:last@09:00, cron:…', collectSlot, [])
    .option('--days <daily|mon,wed>', 'One-slot shorthand, with --at: replace the schedule with one weekly slot')
    .option('--at <HH:MM>', 'One-slot shorthand, with --days')
    .option('--mode <sched|call>', 'sched = runs on its schedule (needs one); call = no schedule, runs only when you call it')
    .option('--app-tools <refs>', 'The full list, comma-separated <app>/<tool> ("" clears it). A member keeps it in its call settings (what dc.team.ask and super team ask may run)')
    .option('--condition <script>', `Set the routine's condition script. ${CONDITION_HELP}`)
    .option('--no-condition', 'Remove the condition: every scheduled fire wakes the agent again')
    .option('--wake-when <true|false>', 'Wake the agent when the condition is true (exit 0, the default) or when it is NOT true (exit 1)')
    .option('--agent <member>', 'Make this automation a routine of an existing member, in place: schedule, history and thread stay; its prompt becomes the job. It waits for the owner\'s card unless he approved it before and this is his own chat or terminal')
    .option('--no-agent', 'Detach a routine from its member: it becomes its own AI Team member (an agent session adds --new-member)')
    .option('--new-member', 'With --no-agent: yes, it becomes a new AI Team member')
    .option('--model <model>', 'A routine\'s own model (a cheap one for a small job); "member" runs it on its member\'s model again. Edit in place: never delete and recreate a routine to change it')
    .option('--effort <level>', `A routine's own reasoning effort: ${EFFORT_LEVELS.join('|')}, or "member"`)
    .option('--post <place>', POST_FLAG_HELP, collectFile, [])
    .action((slug: string, opts: RoutineEditFlags & { appTools?: string; condition?: string | false; wakeWhen?: string; agent?: string | false; newMember?: boolean }) => {
      const root = ensureContextRoot();
      try {
        const cond = conditionFlags(opts);
        const routine = hasRoutineEdit(opts);
        if (opts.agent !== undefined) {
          if (opts.appTools !== undefined || cond.condition !== undefined || cond.conditionWake !== undefined || routine) {
            throw new AutomationError('--agent / --no-agent is an edit of its own: change the rest in a second edit.');
          }
          editMember(root, slug, opts.agent, !!opts.newMember);
          return;
        }
        if (opts.appTools === undefined && cond.condition === undefined && cond.conditionWake === undefined && !routine) {
          throw new AutomationError('Nothing to change: pass --title, --job, --prompt, --prompt-file, --slot, --days/--at, --mode, --model, --effort, --post, --agent, --no-agent, --app-tools, --condition, --no-condition or --wake-when.');
        }
        if (routine) editRoutine(root, slug, opts);
        if (opts.appTools !== undefined) {
          const list = String(opts.appTools ?? '').split(',').map((x) => x.trim()).filter(Boolean);
          const out = setAppTools(root, slug, list);
          const what = out.kind === 'member' ? `member "${slug}"` : `"${slug}"`;
          success(list.length ? `${what} may run: ${out.appTools.join(', ')}.` : `${what} runs no changing app tool unattended now.`);
          info('A tool removed stops at once. A tool added runs only after the owner approves the change on its card (AI Team page, or the Automations page).');
        }
        if (cond.condition !== undefined || cond.conditionWake !== undefined) editCondition(root, slug, cond);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('condition')
    .argument('<slug>', 'Automation slug')
    .description('Print the APPROVED condition script of a routine; --run executes it once and prints true / false / error and its output (no agent starts, nothing is recorded). Test a draft in your own shell')
    .option('--run', 'Execute the approved condition once')
    .action(async (slug: string, opts: { run?: boolean }) => {
      const root = ensureContextRoot();
      const projectRoot = projectRootFor(root);
      const manifest = requireAutomation(root, slug);
      if (!manifest) return;
      try {
        const view = approvedTarget(projectRoot, manifest, undefined, 'run');
        if (!view.verdict.approved) {
          error(view.verdict.reason === 'not_owner'
            ? `"${slug}" belongs to ${view.verdict.owner}: only its owner runs its condition.`
            : `"${slug}" has no approved condition here: the owner approves it on its card in the chat or on the AI Team page.`);
          process.exitCode = 1;
          return;
        }
        const m = view.manifest;
        if (!m.condition) {
          info(`"${slug}" has no approved condition: every scheduled fire wakes its agent.`);
          return;
        }
        console.log(`condition (${m.conditionWake === false ? 'wakes when NOT true' : 'wakes when true'}):`);
        console.log(visibleScript(m.condition, '  '));
        if (view.pending) warn('  A newer condition waits for the owner\'s approval; this is the one that runs until then.');
        if (!opts.run) return;
        const placed = placement(root, m.agent || slug, m.owner ?? null);
        if (!placed.here) {
          error(`"${slug}" runs on ${placed.name}: bring it here on the AI Team page to run its condition on this machine.`);
          process.exitCode = 1;
          return;
        }
        const sha = manifestConditionSha(m);
        if (!sha || view.verdict.entry.conditionWitnessed !== sha) {
          error(`"${slug}"'s condition is not approved by you: approve it on its card, where you read the script.`);
          process.exitCode = 1;
          return;
        }
        const result = await runCondition(m.condition, { cwd: projectRoot, env: conditionEnv({ slug, fireAt: new Date() }) });
        const wakes = result.verdict !== 'error' && conditionWakes(result.verdict, m.conditionWake !== false);
        console.log(`${result.verdict}${result.verdict === 'error' ? `: ${result.reason ?? ''}` : wakes ? ' — the agent would wake' : ' — the agent would not wake'}`);
        if (result.data) console.log(result.data);
        if (result.stderrTail.trim()) console.log(chalk.dim(result.stderrTail.trim()));
        if (result.verdict === 'error') process.exitCode = 1;
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('enable')
    .argument('<slug>', 'Automation slug')
    .description('Enable an automation (tick will consider it again)')
    .action((slug: string) => {
      const root = ensureContextRoot();
      if (refuseMemberSlotForAgent(root, slug, 'turning a member back on')) return;
      try {
        setAutomationEnabled(root, slug, true);
        success(`"${slug}" enabled.`);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('disable')
    .argument('<slug>', 'Automation slug')
    .description('Disable an automation (tick skips it; approval untouched)')
    .action((slug: string) => {
      const root = ensureContextRoot();
      try {
        setAutomationEnabled(root, slug, false);
        success(`"${slug}" disabled.`);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('share')
    .argument('<slug>', 'Automation slug')
    .description('Publish this automation (manifest, cache, output) to the synced brain — private by default')
    .action((slug: string) => {
      const root = ensureContextRoot();
      const manifest = requireAutomation(root, slug);
      if (!manifest) return;
      if (refuseMemberSlotForAgent(root, slug, 'sharing a member')) return;

      try {
        setAutomationShared(root, slug, true);
        const result = shareWithAgent(root, slug, manifest.agent);
        printPublishedPaths(slug, result);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('unshare')
    .argument('<slug>', 'Automation slug')
    .description('Stop publishing this automation from this machine — NOT retroactive, see the warning')
    .option('-y, --yes', 'Skip the interactive confirmation')
    .action(async (slug: string, opts: { yes?: boolean }) => {
      const root = ensureContextRoot();
      const manifest = requireAutomation(root, slug);
      if (!manifest) return;

      console.log(header(`Unshare: ${slug}`));
      for (const line of unshareWarningLines(slug)) warn(line);

      if (!opts.yes) {
        if (!process.stdin.isTTY) {
          error(`Refusing to unshare "${slug}" non-interactively without --yes.`);
          process.exitCode = 1;
          return;
        }
        const confirmed = await confirm({ message: `Stop publishing "${slug}" from this machine?`, default: false });
        if (!confirmed) {
          warn('Not unshared.');
          return;
        }
      }

      try {
        setAutomationShared(root, slug, false);
        const result = unshareAutomation(root, slug);
        success(`"${slug}" will no longer publish from this machine.`);
        for (const line of result.removed) console.log(chalk.dim(`  removed: ${line}`));
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('approve')
    .argument('<slug>', 'Automation slug')
    .description('Review and approve an automation to run on this machine')
    .option('-y, --yes', 'Skip the interactive confirmation')
    .action(async (slug: string, opts: { yes?: boolean }) => {
      // Before anything is read: a Claude session or an agent run never approves.
      if (refuseSelfApproval(process.env)) return;
      const root = ensureContextRoot();
      const projectRoot = projectRootFor(root);
      const manifest = requireAutomation(root, slug);
      if (!manifest) return;

      try {
        const verdict = checkApproval(projectRoot, manifest, undefined, 'run');
        if (verdict.approved) {
          success(`"${slug}" is already approved (${verdict.entry.approvedAt}) — nothing has changed since.`);
          return;
        }

        // A Super turn or a Telegram outflow is approved only on his AI Team page or by his own
        // Super's `super schedule` (super-rutin C2): a terminal cannot prove who is typing.
        if (needsOwnerConsent(manifest)) {
          error(`"${slug}" sends its work to the Super, to Telegram, or to a group or Slack channel (post): approve it on the AI Team page in the app.`);
          process.exitCode = 1;
          return;
        }

        console.log(header(`Approve: ${slug}`));
        if (verdict.reason === 'payload-format-changed') {
          warn('The approval format itself changed — this is not a normal manifest edit. Re-review in full.');
        } else if (verdict.reason === 'manifest-changed') {
          warn(`"${slug}" was edited since it was last approved — review every field below before approving.`);
        }

        // The registry stores only a sha256 of the hashed fields — never
        // their PRIOR values — so there is no persisted "old" text to diff
        // against. Rather than fabricate a changed/unchanged mark this data
        // cannot support, every review shows the CURRENT value of every
        // hashed field, every time. This is the more conservative of the two:
        // reviewing only the prompt is exactly the reflexive-approval failure
        // this command exists to prevent (a `timeoutMinutes` or `outputDir`
        // change hiding behind "the prompt looks the same") — showing every
        // field in full cannot miss a change in any of them.
        const fields = approvalFields(manifest);
        const shownHash = manifestHash(manifest);
        for (const key of APPROVAL_DIFF_FIELDS) {
          const value = fields[key];
          console.log(chalk.dim(`  ${key}:`));
          // An object field (the `## Flow` graph) is printed as JSON: `String()` gave the
          // reviewer "[object Object]" for a field the hash covers, i.e. nothing to review.
          if (key === 'condition' && typeof value === 'string' && value) {
            // The script runs as a plain shell command on this Mac: every line, hidden characters shown.
            console.log(visibleScript(value, '    '));
            console.log(chalk.dim('    (runs as a plain shell command on this Mac, with your permissions and the internet, outside the agent\'s limits)'));
            continue;
          }
          const shown = value === null || value === ''
            ? chalk.dim('(none)')
            : typeof value === 'object' ? JSON.stringify(value, null, 2).replace(/\n/g, '\n    ') : String(value);
          console.log(`    ${shown}`);
        }

        // The duplicate-run warning. Approval is machine-local and shared
        // automations have no cross-machine coordination, so approving one that
        // already runs on a teammate's machine runs it HERE TOO. Advisory only
        // — duplication may be wanted — but it must never happen unwittingly.
        const mismatch = reviewMismatch(manifest);
        if (mismatch) warn(mismatch);

        const foreign = foreignRunEvidence(root, manifest);
        if (foreign && foreign.count > 0) {
          warn(
            `This shared automation already runs on another machine: ${foreign.count} recent run${foreign.count === 1 ? '' : 's'} in its synced history ` +
              `did not happen here${foreign.lastAt ? ` (last: ${foreign.lastAt})` : ''}.`,
          );
          warn('Approving it here runs it on THIS machine too — duplicated, not moved.');
        }

        if (!opts.yes) {
          if (!process.stdin.isTTY) {
            error(`Refusing to approve "${slug}" non-interactively without --yes.`);
            process.exitCode = 1;
            return;
          }
          const confirmed = await confirm({ message: `Approve "${slug}" to run on this machine?`, default: false });
          if (!confirmed) {
            warn('Not approved.');
            return;
          }
        }

        // The manifest printed above is what was shown: its hash is the condition's witness (C2).
        approveAutomation(projectRoot, manifest, new Date(), undefined, undefined, agentDriven(process.env) ? undefined : { kind: 'shown', hash: shownHash });
        settleApprovalQuestions(root, slug);
        success(`"${slug}" approved.`);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('kill')
    .argument('<slug>', 'Automation slug')
    .description('Kill a previous run\'s orphaned process group, read from its sidecar (never guesses with pgrep/pkill)')
    .option('-y, --yes', 'Skip the interactive confirmation')
    .option('--force', 'Kill even if the sidecar is old enough that its pgid may have been recycled')
    .action(async (slug: string, opts: { yes?: boolean; force?: boolean }) => {
      const root = ensureContextRoot();
      if (!getAutomation(root, slug)) {
        error(`No such automation: ${slug}`);
        process.exitCode = 1;
        return;
      }

      const inFlight = listRunSidecars(root, slug);
      if (!inFlight.length) {
        success(`"${slug}": no in-flight or orphaned run recorded — nothing to kill.`);
        return;
      }
      // A member can run several turns at once: each is shown, confirmed and killed by itself.
      for (const sidecar of inFlight) {

      const groupAlive = isAlive(sidecar.childPgid);
      const runnerAlive = isAlive(sidecar.runnerPid);
      const ageMs = Date.now() - Date.parse(sidecar.startedAt);
      const ageMin = Number.isFinite(ageMs) ? Math.round(ageMs / 60_000) : null;

      console.log(header(`Kill: ${slug}`));
      console.log(`  process group: ${sidecar.childPgid}`);
      console.log(`  started: ${sidecar.startedAt}${ageMin !== null ? ` (${ageMin}m ago)` : ''}`);
      console.log(`  group alive: ${groupAlive}`);
      console.log(`  recorded runner alive: ${runnerAlive}`);
      if (!groupAlive) {
        console.log(chalk.dim('  the process group is already gone — this will just clear the stale record.'));
      }

      if (!opts.yes) {
        if (!process.stdin.isTTY) {
          error(`Refusing to kill "${slug}"'s process group non-interactively without --yes.`);
          process.exitCode = 1;
          return;
        }
        const confirmed = await confirm({ message: `SIGKILL process group ${sidecar.childPgid}?`, default: false });
        if (!confirmed) {
          warn('Not killed.');
          continue;
        }
      }

      const result: KillRunResult = killRunGroup(root, slug, { force: opts.force, slot: sidecar.slot ?? '' });
      if (!result.found) {
        success(`"${slug}": the run finished or the record cleared on its own — nothing to kill.`);
        continue;
      }
      if (result.refusedReason) {
        error(result.refusedReason);
        process.exitCode = 1;
        continue;
      }
      if (result.killed) {
        success(`"${slug}": process group ${result.childPgid} killed and cleared.`);
      } else {
        warn(`"${slug}": not killed.`);
      }
      }
    });

  automations
    .command('remove')
    .argument('<slug>', 'Automation slug')
    .description('Delete an automation manifest and its machine-local cache/lock/sidecar (approval revoked too)')
    .option('-y, --yes', 'Skip the interactive confirmation')
    .option('--purge-output', 'Also delete this automation\'s output directory')
    .action(async (slug: string, opts: { yes?: boolean; purgeOutput?: boolean }) => {
      const root = ensureContextRoot();
      const projectRoot = projectRootFor(root);
      if (!getAutomation(root, slug)) {
        error(`No such automation: ${slug}`);
        process.exitCode = 1;
        return;
      }

      if (!opts.yes) {
        if (!process.stdin.isTTY) {
          error(`Refusing to remove "${slug}" non-interactively without --yes.`);
          process.exitCode = 1;
          return;
        }
        const confirmed = await confirm({
          message: `Delete automation "${slug}"${opts.purgeOutput ? ' AND its output directory' : ''}? This cannot be undone.`,
          default: false,
        });
        if (!confirmed) {
          warn('Not removed.');
          return;
        }
      }

      try {
        removeAutomation(root, slug, { purgeOutput: opts.purgeOutput });
        revokeApproval(projectRoot, slug);
        // Rule 5 — remove also unshares, leaving no stray negations behind.
        // Called unconditionally (not gated on the manifest's last-read
        // `shared` value): the manifest is already deleted by this point, so
        // there is nothing left to trust for that flag anyway, and
        // `unshareAutomation` is a safe no-op when no negation exists.
        const shareResult = unshareAutomation(root, slug);
        for (const line of shareResult.removed) console.log(chalk.dim(`  removed sharing entry: ${line}`));
        success(`"${slug}" removed.`);
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('install')
    .description('Install the launchd dispatcher (ticks every minute)')
    .option('--check', 'Inspect only — writes nothing')
    .option('-f, --force', 'Install even if the resolved CLI does not match the one running this command')
    .action(async (opts: { check?: boolean; force?: boolean }) => {
      try {
        if (opts.check) {
          const check = await inspectDispatcher();
          printInstallCheck(check);
          return;
        }
        const result = await installDispatcher({ force: opts.force });
        for (const w of result.warnings) warn(w);
        if (result.method === 'none' && !result.bootstrapped) {
          process.exitCode = 1;
          return;
        }
        success(`Dispatcher installed (${result.method}) — logs at ${result.check.logPath}`);

        // Notifier setup rides `install` rather than the run path: building a
        // bundle means osacompile + codesign + lsregister, which has no business
        // running while an automation is trying to finish. A failure here is not
        // fatal — runs fall back to a generic system icon and still notify.
        const built = buildNotifierApp();
        if (!built.built) {
          warn(`Branded notifications unavailable (${built.reason}) — runs will notify with a generic system icon.`);
        } else {
          success('Notifier installed — automations will notify as "dreamcontext".');
          // Prime the permission prompt NOW, while a human is watching. macOS
          // does not error on an unauthorised notification: it files it away
          // invisibly, so without this step the first real failure of an
          // unattended run is a notification that never appears and never
          // explains itself.
          notifyViaBundle('dreamcontext', 'Notifications are set up. Allow them if macOS just asked.', undefined, {
            sound: NOTIFY_SOUND_OK,
          });
          console.log(chalk.dim('  A test notification was sent. If macOS asked for permission, choose Allow —'));
          console.log(chalk.dim('  until you do, notifications are filed silently and never appear on screen.'));
          // Allowing notifications and hearing them are two different switches,
          // and the second one is easy to spend an afternoon on: the sound IS
          // attached to the notification, macOS just declines to play it.
          console.log(chalk.dim('  Sound is a separate switch: System Settings > Notifications > dreamcontext'));
          console.log(chalk.dim('  > "Play sound for notifications". Allowing alerts does not turn it on.'));
        }
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('uninstall')
    .description('Remove the launchd dispatcher (registry approvals are left untouched)')
    .option('-y, --yes', 'Skip the interactive confirmation')
    .action(async (opts: { yes?: boolean }) => {
      if (!opts.yes) {
        if (!process.stdin.isTTY) {
          error('Refusing to uninstall the dispatcher non-interactively without --yes.');
          process.exitCode = 1;
          return;
        }
        const confirmed = await confirm({ message: 'Remove the automations dispatcher?', default: false });
        if (!confirmed) {
          warn('Not removed.');
          return;
        }
      }
      try {
        const result = await uninstallDispatcher();
        const n = removeNotifierApp();
        success(`Dispatcher removed (booted out: ${result.bootedOut}, plist removed: ${result.removedPlist}, wrapper removed: ${result.removedWrapper}).`);
        if (n.removedBundle) {
          success(`Notifier removed${n.removedPayloads > 0 ? ` (${n.removedPayloads} undrained payload(s) discarded)` : ''}.`);
          // Said plainly instead of quietly left behind: the grant is not ours
          // to revoke, so the honest move is to point at where it lives.
          console.log(chalk.dim('  macOS keeps its own notification permission for "dreamcontext" —'));
          console.log(chalk.dim('  remove it in System Settings > Notifications if you want it gone too.'));
        }
      } catch (err) {
        handleAutomationsError(err);
      }
    });

  automations
    .command('logs')
    .description('Tail the dispatcher log')
    .option('-n, --lines <n>', 'Number of lines to show', '50')
    .action((opts: { lines?: string }) => {
      const logPath = automationsLogPath();
      if (!existsSync(logPath)) {
        console.log(chalk.dim(`  (no log yet — ${logPath})`));
        return;
      }
      const n = Number(opts.lines) || 50;
      const lines = readFileSync(logPath, 'utf-8').split('\n').filter((l) => l.length > 0);
      console.log(header(`Automations log (last ${n} lines) — ${logPath}`));
      for (const line of lines.slice(-n)) console.log(`  ${line}`);
    });
}
