/**
 * The verdict engine — what happens when a human answers a question.
 *
 * `resumeWithAnswer` resumes the claude session that WROTE the proposal. That
 * is the single decision the whole HITL design rests on, ported from a sibling project's
 * Concierge (where the drafting session travels with the card and every steer
 * `--resume`s it): because answering means "keep going" rather than "execute
 * what this card is carrying", a question never has to hold an action, and the
 * feature adds no capability on top of the `bypassPermissions` the approved
 * prompt already bought.
 *
 * Two orderings in this file are load-bearing and pull in opposite directions;
 * both are honoured, and the boundary between them is precise:
 *
 *   - The answer is persisted BEFORE the resume spawns, so a crash in that
 *     window cannot replay the act.
 *   - A resume that never SPAWNED reopens the question, because provably
 *     nothing was carried out and the human's tap is owed a retry.
 *   - A resume that spawned and then failed does NOT reopen it. An agent that
 *     ran for a while may have done half the work; re-answering would act
 *     twice. The failure is recorded ON the question instead, so it can never
 *     be mistaken for a clean success.
 *
 * The review-card half of this file (`resumeWithVerdict`, `applySteer`, and
 * everything they alone depended on) is retired: every surface that could
 * answer a card is gone (the CLI's `review` verb, the dashboard queue, the
 * server routes, the old per-routine Telegram channel), so `resumeWithAnswer` is now the ONE path an
 * answer takes, whatever channel it arrived through.
 */
import { assertNotAppChat } from '../apps/chat-store.js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { approvedTarget } from './registry.js';
import { pickToolRunAccount, toolRunAccountArg } from './codex-account.js';
import { getAdapter } from '../agent-runtime/index.js';
import { codexModelOf, codexRunArgs, type HeadlessTool } from '../t3-bridge/headless-envelope.js';
import { cliAwarePath } from './cli-path.js';
import { claudeAwarePath } from '../claude-path.js';
import { bridgeNode } from '../t3-bridge/node-floor.js';
import { linkedWritableRoots } from '../t3-bridge/roots.js';
import { homedir } from 'node:os';
import { win32PowerShell } from '../proc.js';
import { effectivePattern } from '../agents/agent-sync.js';
import { buildOwnerBlock, type OwnerRef } from '../agents/owner-block.js';
import { buildWatchBlock, headlessCaps, type SessionCaps } from '../agents/watch-block.js';
import { RUN_MEMBER_ENV, sessionMember } from '../agents/session-member.js';
import { SLACK_AS_OWNER_ENV, asksOwnName } from '../slack/as-owner.js';
import { acquireFileLock, releaseFileLock } from '../file-lock.js';
import { accountEnvFor } from '../claude-accounts.js';
import { ensureSandbox } from '../claude-account-sandbox.js';
import { automationAccountWithoutProbe, pickAutomationAccount, withoutOwnerOnly, type AutomationAccount } from './account.js';
import { appendThreadEntry, listThreadRuns } from './threads.js';
import { latestBoundSession, onlyTaskSessions, readAutomationSession, retireAutomationSession, sessionForRun, sessionNamesRun, taskBindingOf } from './session-registry.js';
import { queueTaskAnswer, taskOfAnySession, taskSessionRefusal, waitingClaimFor } from '../agents/task-starter.js';
import {
  backfillQuestionSession,
  canResume as canResumeQuestion,
  claimQuestion,
  createQuestion,
  noteResolution as noteQuestionResolution,
  pendingQuestion,
  pendingQuestionFor,
  pendingQuestionOfRun,
  refreshQuestion,
  reopenQuestion,
  runKindOf,
} from './hitl.js';
import {
  clearRunSidecar,
  listRunSidecars,
  listRunSlots,
  getAutomation,
  getRunTarget,
  lockPathFor,
  readRunSidecar,
  runSlotKey,
  slotLockPath,
  writeRunSidecar,
} from './store.js';
import {
  executeClaudeDetached,
  executeOnAdapter,
  headlessAdapterOf,
  pickRunAccount,
  runAccountArg,
  runsOnOwnLaunchSite,
  surfaceRefusal,
  extractNotificationSummary,
  sanitizeAutomationPrompt,
  SKIMMABLE_MARKDOWN,
  THREAD_BLOCKS,
  askClause,
  routineClause,
  buildBoardTurn,
  buildPatternBlock,
  buildTurnLearningDirective,
  markerNonce,
  newTurnNonce,
  spawnModel,
  type ClaudeExecution,
  type SpawnImpl,
  type TurnBoardContext,
} from './runner.js';
import { LIGHT_JOB_BLOCK, lightRunArgs } from './light-run.js';
import {
  boardLimitReason,
  boardScopeArgs,
  openBoardArgs,
  prepareScopePaths,
  resolveSpawnScope,
  scopeEnv,
  type BoardScope,
  type ScopePaths,
} from './board-scope.js';
import {
  REVIEW_BODY_MAX_CHARS,
  type AutomationManifest,
  type AutomationQuestion,
  type BoardTurnInput,
  type SettableReviewChannel,
  type SpawnModelOverride,
} from './types.js';

/** The reader's WHY for an `is_error` envelope: the result's own opening line,
 *  never the flag itself — "is_error: true" tells a person nothing. */
function errorReason(result: string | null): string {
  return extractNotificationSummary(result ?? '') || 'The session ended with an error and gave no reason.';
}

// ─── The propose guard ──────────────────────────────────────────────────────

export type AncestryProbe = (pid: number) => number[] | null;

/** Hop cap for {@link defaultAncestryProbe}: a real chain is a handful deep, and a
 *  cycle in a racing `ps` snapshot must not spin. */
const ANCESTRY_MAX_HOPS = 64;

/** `pid ppid` per line, like `ps -axo pid=,ppid=`. */
const WIN_PROCESS_TABLE = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.ParentProcessId }";

/**
 * The caller's ancestor pids, nearest first (parent, grandparent, …), stopping
 * before pid 1.
 *
 * Needed alongside the pgid because a process group is NOT inherited through
 * Claude Code's Bash tool: it runs every command in a fresh group (measured —
 * the tool's shell leads its own pgid, its parent is the `claude` process), so
 * the `dreamcontext` a run invokes never shares the run's pgid. Parentage does
 * survive that, and it is kernel-maintained: a process cannot make itself a
 * descendant of a run it was not spawned by. One `ps` for the whole table, and
 * null — a refusal, like the pgid probe — when it cannot answer.
 */
export function defaultAncestryProbe(pid: number): number[] | null {
  let out: string;
  try {
    // Windows has no `ps`: the same `pid ppid` table comes from CIM. Windows never reparents an
    // orphan, so a dead parent's pid can be reused; the chain must still contain the run's
    // recorded child pid, so a false admit needs that exact pid reused as an ancestor.
    out = process.platform === 'win32'
      ? execFileSync(win32PowerShell(), ['-NoProfile', '-NonInteractive', '-Command', WIN_PROCESS_TABLE], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 15_000,
        maxBuffer: 16 * 1024 * 1024,
      })
      : execFileSync('ps', ['-axo', 'pid=,ppid='], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 16 * 1024 * 1024,
      });
  } catch {
    return null;
  }
  const parentOf = new Map<number, number>();
  for (const line of out.split('\n')) {
    const [a, b] = line.trim().split(/\s+/).map((n) => Number.parseInt(n, 10));
    if (Number.isInteger(a) && Number.isInteger(b)) parentOf.set(a, b);
  }
  if (!parentOf.has(pid)) return null;
  const chain: number[] = [];
  let cur = parentOf.get(pid);
  while (cur !== undefined && cur > 1 && chain.length < ANCESTRY_MAX_HOPS && !chain.includes(cur)) {
    chain.push(cur);
    cur = parentOf.get(cur);
  }
  return chain;
}

export interface ProposeInput {
  title: string;
  summary?: string;
  body: string;
  /**
   * The options the human may press, when the run wants a decision rather than prose.
   * Empty or omitted ⇒ a free-text answer, which is what every producer did before
   * this existed. Sanitised and capped by `parseChoices` in `hitl.ts`
   * (`QUESTION_CHOICES_MAX` × `QUESTION_CHOICE_MAX_CHARS`) — the CLI refuses an
   * over-cap list loudly rather than letting the silent truncation stand, because a
   * run that believes it offered five options and got four should be told.
   */
  choices?: string[];
  /** A conversation turn proposing a scheduled routine (`propose --routine`). */
  routine?: boolean;
}

/**
 * `card` for the CLI's sake, unchanged since before this module retired the
 * review-card store: `src/cli/commands/automations.ts`'s `propose` verb reads
 * `result.card.id` and is not this task's file to touch. What it now holds is
 * an {@link AutomationQuestion}, not a `ReviewCard` — a proposal is a question
 * like any other from here on, just one a RUNNING agent asked on its own
 * behalf instead of the runner asking on the manifest's.
 */
export type ProposeResult =
  | { ok: true; card: AutomationQuestion }
  | { ok: false; reason: string };

/**
 * Create a question ON BEHALF OF A RUNNING RUN — the `automations propose` verb.
 *
 * THE GUARD: the caller must be the run's own descendant — the run's child pid
 * (recorded in this automation's run sidecar) must be among its ancestors.
 * Parentage is kernel-maintained: a process cannot make itself a descendant of
 * a run it was not spawned by. So it admits the run's own calls and rejects a
 * human's shell, another project's run, and any other process on the machine.
 *
 * NOT the process group, in either direction (measured 2026-09-29):
 *  - too strict: Claude Code's Bash tool runs each command in a FRESH group, so
 *    the `dreamcontext` the agent invokes never shares the run's pgid — every
 *    real `propose` from a run was refused that way;
 *  - too loose: a process that double-forks out of the run and is reparented to
 *    launchd KEEPS the run's pgid, so a group check admits a daemon that has
 *    left the run. Ancestry breaks at the reparent and refuses it.
 *
 * Why it needs to be this strong: an answer resumes the session id the
 * question names. A planted question is therefore a request to run an arbitrary
 * conversation with `bypassPermissions` on the operator's tap — the exact thing
 * the approval tripwire exists to prevent, arriving by a different door.
 *
 * `kind: 'flow-hitl'`, always — never `'approval'`. The guard above already
 * proves the caller IS this automation's own, already-approved, already-running
 * session, which is exactly the condition {@link QUESTION_KINDS} requires before
 * an answer may resume it. An `'approval'` question is reserved for the
 * manifest-diff ask the runner raises on an UNAPPROVED manifest (step 6.5 of
 * `runAutomation`) — a call this guard can never reach, since it requires a live
 * sidecar for an approved run in the first place.
 */
export function proposeFromRun(
  contextRoot: string,
  slug: string,
  input: ProposeInput,
  opts: { ancestryProbe?: AncestryProbe; callerPid?: number; nowISO?: string; sessionId?: string | null } = {},
): ProposeResult {
  const inFlight = listRunSidecars(contextRoot, slug);
  if (!inFlight.length) {
    return { ok: false, reason: `no run of "${slug}" is in flight — \`propose\` is for a run to call about itself` };
  }
  const ancestors = (opts.ancestryProbe ?? defaultAncestryProbe)(opts.callerPid ?? process.pid);
  if (ancestors === null) {
    // Fail CLOSED. An unverifiable caller is exactly the case this guard exists
    // for; treating "could not check" as "must be fine" would make the guard
    // decorative on any machine where the probe happens to break.
    return { ok: false, reason: 'could not verify the calling process — refusing to record a proposal' };
  }
  // The caller's own run among this member's parallel turns.
  const sidecar = inFlight.find((s) => ancestors.includes(s.childPid));
  if (!sidecar) {
    return {
      ok: false,
      reason: `\`propose\` may only be called from inside "${slug}"'s own run (run pid ${inFlight[0].childPid})`,
    };
  }
  // This run's target only: the other half of a same-slug pair may be waiting on its own. A
  // parallel turn holds only its own run: a sibling's open question is not in its way.
  const open = sidecar.slot
    ? pendingQuestionOfRun(contextRoot, slug, sidecar.fireAt)
    : pendingQuestionFor(contextRoot, slug, runKindOf(contextRoot, slug, sidecar.target === 'agent' ? 'agent' : undefined));
  if (open) {
    return { ok: false, reason: `"${slug}" already has a question awaiting an answer (${open.id})` };
  }
  const question = createQuestion(contextRoot, {
    slug,
    runFiredAt: sidecar.fireAt,
    kind: 'flow-hitl',
    // From the run's own sidecar, never the caller: a task run on a same-slug
    // pair is the agent, and its answer must resume the agent.
    ...(sidecar.target === 'agent' ? { target: 'agent' as const } : {}),
    // Not taken from the caller: a run knows its own id, but accepting it here
    // would hand the guard's whole point back as an argument. Resolved from the
    // run's cache record by the caller that has one (the CLI passes it
    // explicitly from the run event) — see `backfillQuestionSession` for the
    // common case where it is not known yet at propose time.
    sessionId: opts.sessionId ?? null,
    channel: 'chat',
    question: [input.title, input.summary, input.body]
      .map((s) => s?.trim())
      .filter((s): s is string => Boolean(s))
      .join('\n\n'),
    // Passed through, never trusted: `parseChoices` strips control characters,
    // truncates each label and caps the count on the way into the record.
    choices: input.choices ?? [],
    ...(input.routine ? { proposes: 'routine' as const } : {}),
    nowISO: opts.nowISO,
  });
  return { ok: true, card: question };
}

// ─── The resume preamble ────────────────────────────────────────────────────

const COMMON_FRAME = [
  'This is a scheduled dreamcontext automation resuming after a HUMAN REVIEWED the proposal you made.',
  'NO user is available now: do not ask anything, finish autonomously.',
].join(' ');

/** Fence the human's words so they read as a quoted correction rather than as
 *  more of the framing above them. Ordered AFTER the verdict, the same way the
 *  pattern is ordered after the approved prompt. */
function fenceCorrection(text: string): string {
  return ['--- THE HUMAN\'S CORRECTION (verbatim) ---', text.trim(), '--- END CORRECTION ---'].join('\n');
}

// ─── The resume runs under the SAME guards a scheduled run does ─────────────
//
// A verdict resume spawns a detached `claude --resume` child with
// bypassPermissions — the same kind of process `runAutomation` spawns, and
// therefore owed the same two protections:
//
//   1. NO SIDECAR ⇒ an untrackable orphan. If the process driving the resume
//      dies, the detached child group survives with no record anywhere, and
//      `automations kill <slug>` — which reads the sidecar — can never find it.
//      This is precisely the failure the sidecar-before-await contract exists
//      to prevent, and it does not stop mattering because the spawn came from a
//      human's tap instead of a timer.
//   2. NO LOCK ⇒ two claude processes in one session. A resume holds its
//      conversation's slot, so turns of one session queue and sessions of one
//      member run side by side. A scheduled fire may run beside an answer's
//      resume: each has its own session and its own output file.

/** A conversation's turn holding its slot. */
interface HeldTurn { lockPath: string; slot: string; sessionId: string }

/**
 * Is the turn this conversation must wait for still going? `run` names a thread: only that run
 * counts, so a sibling's turn is no reason to wait. Without one (a message to the member's latest
 * session) the exclusive run counts whatever it is, the behaviour every such caller always had.
 */
function conversationBusy(contextRoot: string, m: AutomationManifest, nowMs: number, run?: string): boolean {
  if (run && listRunSlots(contextRoot, m.slug).some((s) => s.run === run)) return true;
  const lock = lockPathFor(contextRoot, m.slug);
  if (run) {
    // The exclusive lock says which run holds it; only a lock from an older build leaves it to
    // the sidecar. A dead holder holds nothing back from a conversation of its own.
    const holder = exclusiveHolder(lock);
    if (holder?.dead || (holder?.run && holder.run !== run)) return false;
    const side = readRunSidecar(contextRoot, m.slug, '');
    if (!holder?.run && side && side.fireAt !== run) return false;
  }
  if (!acquireFileLock(lock, nowMs, m.timeoutMinutes * 60_000 + 300_000, { verifyPidLiveness: true })) return true;
  releaseFileLock(lock);
  return false;
}

/** Who holds the exclusive lock, as its file says. Null when free or unreadable. */
function exclusiveHolder(lock: string): { run: string | null; dead: boolean } | null {
  try {
    const info = JSON.parse(readFileSync(lock, 'utf-8')) as { pid?: unknown; run?: unknown };
    let dead = false;
    if (typeof info.pid === 'number') {
      try { process.kill(info.pid, 0); } catch (err) { dead = (err as NodeJS.ErrnoException)?.code === 'ESRCH'; }
    }
    return { run: typeof info.run === 'string' ? info.run : null, dead };
  } catch {
    return null;
  }
}

/** Take one conversation's slot, once what it waits for ended and its session is known. Same
 *  staleness window and liveness probe `runAutomation` uses. */
function acquireTurn(contextRoot: string, m: AutomationManifest, nowMs: number, sessionId: string, run?: string): HeldTurn | null {
  if (conversationBusy(contextRoot, m, nowMs, run)) return null;
  const slot = runSlotKey(`session:${sessionId}`);
  const lockPath = slotLockPath(contextRoot, m.slug, slot);
  const staleMs = m.timeoutMinutes * 60_000 + 300_000;
  const meta = run ? { run } : undefined;
  return acquireFileLock(lockPath, nowMs, staleMs, { verifyPidLiveness: true, ...(meta ? { meta } : {}) }) ? { lockPath, slot, sessionId } : null;
}

/** Release the slot and clear ITS sidecar, only when this invocation wrote it: a still-live orphan
 *  from some other runner keeps its only record. Mirrors `runAutomation`'s finally. */
function releaseTurn(contextRoot: string, slug: string, turn: HeldTurn): void {
  releaseFileLock(turn.lockPath);
  const current = readRunSidecar(contextRoot, slug, turn.slot);
  if (current && current.runnerPid === process.pid) clearRunSidecar(contextRoot, slug, turn.slot);
}

/** {@link acquireTurn}, waiting up to `opts.lockWaitMs`. Zero (the default) is a single attempt.
 *  `sessionOf` is asked at each attempt: the run a follow-up waits behind binds its session as it
 *  ends. `'no-session'`: nothing is running and there is no session to resume. */
async function acquireTurnWaiting(
  contextRoot: string,
  m: AutomationManifest,
  nowFn: () => Date,
  opts: VerdictOptions,
  sessionOf: () => string | null,
): Promise<HeldTurn | 'busy' | 'no-session'> {
  const waitMs = Math.max(0, opts.lockWaitMs ?? 0);
  const pollMs = Math.max(1, opts.lockPollMs ?? 2_000);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let waited = 0;
  for (;;) {
    const now = nowFn().getTime();
    const free = !conversationBusy(contextRoot, m, now, opts.run);
    const sessionId = free ? sessionOf() : null;
    if (free && !sessionId) return 'no-session';
    const turn = sessionId ? acquireTurn(contextRoot, m, now, sessionId, opts.run) : null;
    if (turn) {
      opts.onLockAcquired?.();
      return turn;
    }
    if (waited >= waitMs) return 'busy';
    await sleep(pollMs);
    waited += pollMs;
  }
}

const LOCK_BUSY_REASON =
  'a run for this automation is still in progress — nothing was changed, try again in a moment';

/** `scopeArgs` (from `boardScopeArgs`) replace `--permission-mode bypassPermissions` for a
 *  home-board agent; absent, the argv is byte-for-byte what it always was. */
export function buildResumeArgs(
  m: AutomationManifest,
  sessionId: string,
  prompt: string,
  scopeArgs?: readonly string[] | null,
  /** The owner's temporary model for this one message (`spawnModel`); absent everywhere
   *  but a reply the owner typed with one picked. */
  override?: SpawnModelOverride | null,
): string[] {
  // A light job's envelope beats every other (`buildClaudeArgs`), on a resumed session too.
  const permission = override?.light ? lightRunArgs(m) : scopeArgs ? [...scopeArgs] : ['--permission-mode', 'bypassPermissions'];
  assertNotAppChat(sessionId);
  const args = ['--resume', sessionId, '-p', prompt, ...permission, '--output-format', 'json'];
  // Same envelope the run was approved with — a verdict must not quietly grant
  // a bigger model or a higher effort than the hash covers. The one exception is
  // the owner picking one for the message they are typing right now. Eco Plus may LOWER it
  // (plan eco-plus D3: the manifest model read as `saved`; costs only a cache miss).
  const { model, effort } = spawnModel(m, override);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  return args;
}

/**
 * `board` is the whiteboard the message came from (an agent card), when it came from one: an
 * attached agent's turn then carries that board's index. A home-board agent always gets its
 * own board, whatever this says.
 */
export interface VerdictOptions extends BoardTurnInput {
  now?: () => Date;
  /** Machine-local home holding the automation session bindings. Injectable so
   *  no test reaches the developer's real ~/.dreamcontext. */
  home?: string;
  spawnImpl?: SpawnImpl;
  killImpl?: (pid: number, signal: NodeJS.Signals | 0) => void;
  log?: (line: string) => void;
  /** Overrides the manifest's timeout. Used by nothing in production — a
   *  verdict resume is bounded by the same envelope the run was approved with. */
  timeoutMinutes?: number;
  /**
   * Where this resume's final message is DELIVERED, which is the only thing the
   * preamble has to say differently. Default `'direct'` (the reply goes straight back
   * to whoever sent the message) so every existing caller is byte-for-byte unchanged.
   */
  surface?: 'direct' | 'thread';
  /**
   * The two run-binding HINTS, and NOTHING else.
   *
   * Deliberately NOT a `Record<string, string>`: `executeClaudeDetached` merges the
   * caller's env LAST over `process.env` (runner.ts), into a child running under
   * `bypassPermissions`. An open record would therefore let a caller set `PATH`,
   * `CLAUDE_CONFIG_DIR`, `NODE_OPTIONS` or `HOME` on that child. Typing the two keys
   * makes the dangerous call unrepresentable rather than merely unwise — and
   * `spawnSessionResume` filters by name as well, so the type is the documentation
   * and the filter is the guard.
   */
  env?: { DREAMCONTEXT_AUTOMATION_SLUG?: string; DREAMCONTEXT_AUTOMATION_RUN?: string };
  /**
   * How long a message may WAIT for the run lock before it gives up, in ms. Default 0:
   * refuse at once (the caller says so and the human re-sends).
   *
   * A thread reply waits instead. The owner answers a question and types a follow-up
   * seconds later; the answer's resume holds the lock, and refusing the follow-up in 0s
   * ("still in progress, try again") put a failure into the channel for a message that
   * only needed to take its turn. Queued behind the lock, it runs the moment the turn
   * ahead of it ends.
   */
  lockWaitMs?: number;
  /** Poll interval while waiting for the lock. Injectable for tests. */
  lockPollMs?: number;
  /** The wait itself. Injectable so a test does not sleep in real time. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * The thread run this message continues. It then reaches THAT run's session (`sessionForRun`),
   * waits only behind that run, and only that run's open question stands in its way. Absent: the
   * member's latest session.
   */
  run?: string;
  /** Called once, the moment this message stops WAITING and holds the run lock. A queued
   *  thread reply uses it to tell the reader "queued" from "being read". */
  onLockAcquired?: () => void;
  /** The owner's temporary model for this message (AI Team). Validated by the route against
   *  the model list; applied to this resume's argv only. */
  override?: SpawnModelOverride | null;
}

/** What answering a question produced. */
export interface QuestionOutcome {
  question: AutomationQuestion;
  status: 'ok' | 'failed' | 'timeout' | 'not-spawned' | 'refused';
  /** Null on `ok`. On `refused` this is the reason nothing was attempted. */
  error: string | null;
  /** The agent's final message after the answer resumed it. */
  result: string | null;
}

/** The board and references of a turn, each preceded by a blank line, for a preamble. */
function boardParts(turn: TurnBoardContext): string[] {
  return [turn.board, turn.refs].filter(Boolean).flatMap((block) => ['', block]);
}

/** A resume's board-only envelope: null for any other agent. */
export interface ResumeScope {
  scope: BoardScope;
  paths: ScopePaths;
}

/** A board-only resume that Claude Code denied a step: the named reason, else null. */
function boardDenial(m: AutomationManifest, resume: ResumeScope | null, denials: number): string | null {
  return resume && denials > 0 ? boardLimitReason(m.agentTitle || m.title, m.agent || m.slug) : null;
}

/**
 * The target a resume runs: the agent's CALL target when the asking run recorded
 * one (a task run on a same-slug pair resumes the agent, never the slug's job),
 * else what `getAutomation` resolves — exactly what a question recorded before
 * the field existed always resumed.
 */
function resumeTarget(contextRoot: string, slug: string, recorded?: 'agent'): AutomationManifest | null {
  return recorded === 'agent' ? getRunTarget(contextRoot, slug, 'agent') : getAutomation(contextRoot, slug);
}

/**
 * The manifest an `approval` question asks the owner to trust — the one every
 * answer path must approve. Same resolution as a flow question's resume: an
 * agent call target recorded `target: 'agent'`, and for a same-slug pair
 * `getAutomation` would hand back the AUTOMATION, whose fields were never shown.
 */
export function approvalQuestionTarget(contextRoot: string, question: AutomationQuestion): AutomationManifest | null {
  return resumeTarget(contextRoot, question.slug, question.target);
}

/**
 * Re-decide the envelope under the lock, right before the spawn: the manifest re-read from
 * disk (a queued message may have waited minutes), approval re-checked (for every agent: the
 * Telegram and answer paths never checked it), the board resolved and its folders prepared.
 * A refusal means nothing spawns.
 */
function resolveResumeScope(
  contextRoot: string,
  slug: string,
  opts: VerdictOptions,
  /** The target the asking run recorded (`AutomationQuestion.target`). */
  recorded?: 'agent',
): { ok: true; manifest: AutomationManifest; resume: ResumeScope | null; home: BoardScope | null } | { ok: false; reason: string } {
  const raw = resumeTarget(contextRoot, slug, recorded);
  if (!raw) return { ok: false, reason: `no such automation: ${slug}` };
  // A change waiting for the owner's card resumes on the last approved text (`approvedTarget`).
  const manifest = approvedTarget(dirname(contextRoot), raw, opts.home, 'run').manifest;
  // Strict 'run' use: a resume EXECUTES the target (an agent's call target included),
  // so a binding's identity-only approval never lets it resume.
  const scoped = resolveSpawnScope(contextRoot, manifest, opts.home, 'run');
  if (!scoped.ok) return { ok: false, reason: scoped.reason };
  // The home board as a presentation surface: what the turn shows, whatever the envelope.
  const home = scoped.homeBoard ? { board: scoped.homeBoard, self: manifest.slug } : null;
  if (!scoped.scope) return { ok: true, manifest, resume: null, home };
  const prepared = prepareScopePaths(contextRoot, scoped.scope);
  if (!prepared.ok) return { ok: false, reason: `could not limit it to its board: ${prepared.reason}` };
  return { ok: true, manifest, resume: { scope: scoped.scope, paths: prepared.paths }, home };
}

// ─── Questions ───────────────────────────────────────────────────────────────
//
// `resumeWithAnswer` is the ONE path an answer takes, whatever channel it
// arrived through — the HTTP route and the CLI verb both land here. That
// placement is the whole point of R1: the CLI does not go through the server
// (`cli/commands/automations.ts` imports this module directly), so a refusal
// living in the HTTP handler would guard only one of the doors.

/**
 * THE KIND GATE. An `approval` question must never be resumed.
 *
 * `buildResumeArgs` hardcodes `--permission-mode bypassPermissions`, and at the
 * moment an `approval` question exists the manifest is BY DEFINITION unapproved
 * — that is what the question is asking about. Resuming it would let an
 * unapproved manifest bootstrap its own elevated execution, which is precisely
 * the attack the sha256 tripwire exists to prevent, arriving through a door the
 * tripwire does not watch.
 *
 * Answering one "yes" calls `approveAutomation` and starts a FRESH run; the
 * question's own session is discarded, never continued. That work belongs to the
 * caller — this function's job is to make the wrong path impossible rather than
 * merely undocumented.
 */
const APPROVAL_QUESTION_REFUSAL =
  'an approval question is answered by approving the manifest, not by resuming its session';

function buildAnswerPreamble(q: AutomationQuestion, answer: string, turn?: TurnBoardContext | null): string {
  if (turn) {
    // A board turn: the board and its references are DATA, so the human's answer moves to
    // the very end, fenced with this turn's nonce, where nothing on the board can follow it.
    const n = markerNonce(turn.nonce);
    return [
      COMMON_FRAME,
      '',
      `A human answered the question you stopped to ask (${q.id}: "${q.question}"). Their ANSWER is the last block below.`,
      'Continue the job accordingly, and do not ask the same thing again. Your final message is recorded',
      'as what actually happened, so state the RESULT plainly: what you did, and anything that did not go',
      'as expected.',
      ...boardParts(turn),
      '',
      `--- THE HUMAN'S ANSWER (verbatim)${n} ---`,
      answer.trim(),
      `--- END ANSWER${n} ---`,
    ].join('\n');
  }
  return [
    COMMON_FRAME,
    '',
    `A human answered the question you stopped to ask (${q.id}: "${q.question}").`,
    '',
    fenceCorrection(answer),
    '',
    'That text is their ANSWER. Continue the job accordingly, and do not ask the same thing again.',
    'Your final message is recorded as what actually happened, so state the RESULT plainly: what you',
    'did, and anything that did not go as expected.',
  ].join('\n');
}

/**
 * Was this session ever opened as a chat tab on this machine?
 *
 * Condition (b) of the retention rule. The roster is the vault's own
 * `state/.agent-sessions.json`, which this module already has a `contextRoot`
 * for — read directly rather than through the server route that owns it, since
 * `src/lib` must not depend on `src/server`.
 *
 * A MISSING roster means no tab was ever opened, which is the common case on a
 * machine that answers from a thread or the CLI — so it correctly reports false
 * and the binding retires. A CORRUPT roster reports false too, and that is the
 * deliberate trade: the cost is one session that cannot be reopened as a tab
 * (its output document still exists), against the cost of a standing
 * `bypassPermissions` grant nobody asked for. Never throws.
 */
function sessionIsInTabRoster(contextRoot: string, sessionId: string): boolean {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(contextRoot, 'state', '.agent-sessions.json'), 'utf-8'));
    const entries = Array.isArray(raw) ? raw : Array.isArray((raw as { sessions?: unknown })?.sessions) ? (raw as { sessions: unknown[] }).sessions : [];
    return entries.some((e) => e && typeof e === 'object' && (e as { sessionId?: unknown }).sessionId === sessionId);
  } catch {
    return false;
  }
}

/**
 * Retire a binding once it is provably done with — the capability-lifetime rule.
 *
 * The card store this replaces dropped its binding the instant a card stopped
 * being pending, because "a resolvable session is a capability, and it should
 * not outlive the decision it existed for". This store cannot do that: it is
 * deliberately plural, so a thread can talk to the latest run and the app can
 * reopen past ones as tabs. But retiring NOTHING would leave an automation that
 * fires daily with ~90 simultaneously resumable sessions — a widening of the old
 * model rather than a port of it.
 *
 * So: retire only when the question is settled AND nobody kept the tab. If they
 * did keep it, the lifetime hands off to the roster, which is machine-local,
 * user-visible, and already what tab restore reads — rather than staying an
 * indefinite grant.
 */
function retireIfDone(contextRoot: string, q: AutomationQuestion, sessionId: string, home: string): void {
  // A task step's session is resumed by its host for the task's next step (a second question in
  // the same session must still resolve): never retired here.
  if (taskBindingOf(sessionId, home)) return;
  const latest = refreshQuestion(contextRoot, q);
  // (a) settled, with nothing further pending for this automation.
  if (!latest || latest.state === 'pending') return;
  if (pendingQuestion(contextRoot, q.slug)) return;
  // (b) never opened as a chat tab.
  if (sessionIsInTabRoster(contextRoot, sessionId)) return;
  // (c) NOT the agent's latest session. The thread's reply box talks to
  // `latestBoundSession`, so retiring it leaves the conversation the owner is standing in
  // with nothing to reach ("no session to talk to yet" right after he answered). The
  // auto-opened chat tab used to keep it alive by accident, through (b); with that gone,
  // this is the rule said out loud. Older sessions still retire, so the grant stays one
  // live conversation per agent, not one per run.
  if (latestBoundSession(q.slug, home) === sessionId) return;
  // (d) its thread still takes follow-ups: each run keeps its conversation until the TTL.
  if (sessionNamesRun(q.slug, sessionId, home)) return;
  retireAutomationSession(q.slug, sessionId, home);
}

/**
 * Answer a question and resume the session that asked it.
 *
 * The same two orderings this file's header describes: the lock is taken
 * BEFORE the claim (resolving something we then cannot act on would burn the
 * human's answer), and the answer is persisted BEFORE the spawn (a crash in
 * that window must not replay the act). A resume that never SPAWNED reopens
 * the question, because provably nothing happened; one that spawned and then
 * failed does not, because it may have done half the work.
 */
export async function resumeWithAnswer(
  contextRoot: string,
  question: AutomationQuestion,
  answer: string,
  via: SettableReviewChannel,
  opts: VerdictOptions = {},
): Promise<QuestionOutcome> {
  const nowFn = opts.now ?? (() => new Date());
  const home = opts.home ?? homedir();

  // THE KIND GATE, first and unconditional — before the manifest is read, before
  // disk is touched, before anything can decide otherwise.
  if (question.kind !== 'flow-hitl') {
    return { question, status: 'refused', error: APPROVAL_QUESTION_REFUSAL, result: null };
  }

  // NULs only - an answer is prose, and its spaces and newlines are the
  // human's, not noise to flatten (same reasoning as sanitizeAutomationPrompt).
  const text = answer.replace(/\u0000/g, '').trim();
  if (!text) {
    return { question, status: 'refused', error: 'an empty answer resolves nothing', result: null };
  }

  const manifest = resumeTarget(contextRoot, question.slug, question.target);
  if (!manifest) {
    return { question, status: 'refused', error: `no such automation: ${question.slug}`, result: null };
  }

  // Disk is the authority, not the caller's copy — several surfaces can each be
  // holding one they believe is pending.
  const current = refreshQuestion(contextRoot, question);
  if (!current) {
    return { question, status: 'refused', error: 'this question no longer exists', result: null };
  }
  question = current;
  // Re-checked after the fresh read: the kind is what the FILE says now, and a
  // stale in-memory copy is exactly what the gate above cannot rely on alone.
  if (question.kind !== 'flow-hitl') {
    return { question, status: 'refused', error: APPROVAL_QUESTION_REFUSAL, result: null };
  }
  if (question.state !== 'pending') {
    return { question, status: 'refused', error: `this question was already ${question.state}`, result: null };
  }

  // THE MACHINE-LOCAL BINDING IS THE AUTHORITY, never `question.sessionId` — a
  // question is a file in the project directory, so what it names is an
  // assertion by whoever wrote it. Only the runner records a binding.
  const sessionId = question.sessionId ? readAutomationSession(question.slug, question.sessionId, home) : null;
  if (!sessionId) {
    return {
      question,
      status: 'refused',
      error: canResumeQuestion(question)
        ? 'this question is not registered on this machine — it cannot be resumed here'
        : 'the run that asked this left no session to reply to',
      result: null,
    };
  }

  // A TASK STEP's session resumes only through its task host (C1-14). With no claim waiting on
  // the owner (the task was unassigned, cancelled or deleted), the answer is refused up front.
  const taskOwner = taskOfAnySession(contextRoot, sessionId, opts.home);
  if (taskOwner && !waitingClaimFor(contextRoot, taskOwner.taskId, sessionId, opts.home)) {
    return { question, status: 'refused', error: taskSessionRefusal(contextRoot, taskOwner.taskId), result: null };
  }

  // Behind the run that asked, whatever else this member is running.
  const turnOpts: VerdictOptions = { ...opts, run: question.runFiredAt };
  const turn = await acquireTurnWaiting(contextRoot, manifest, nowFn, turnOpts, () => sessionId);
  if (typeof turn === 'string') {
    return { question, status: 'refused', error: LOCK_BUSY_REASON, result: null };
  }

  let resume: ResumeScope | null = null;
  let queuedForTask = false;
  try {
    // BEFORE the claim: a refusal here must leave the question pending, since nothing ran.
    const envelope = resolveResumeScope(contextRoot, question.slug, opts, question.target);
    if (!envelope.ok) return { question, status: 'refused', error: envelope.reason, result: null };
    resume = envelope.resume;
    // References expand fresh for the prompt; the ANSWER on record is the display text, so
    // no surface ever shows a raw `dcref:` token.
    const { turn: boardTurn, display } = buildBoardTurn(contextRoot, resume?.scope ?? envelope.home, opts.board, text);
    const answerText = display ?? text;

    const claim = claimQuestion(contextRoot, question, answerText, via, nowFn().toISOString());
    if (!claim.claimed) {
      return { question: claim.question ?? question, status: 'refused', error: claim.reason, result: null };
    }
    const claimed = claim.question;

    // The task branch, AFTER the claim (the question leaves `pending`, so the drain's open-question
    // skip no longer holds the step) and BEFORE any spawn: the answer is stored and the step
    // re-queued; the host resumes the same session at the next drain. A refused re-queue keeps the
    // answer on record, never reopens the question.
    if (taskOwner) {
      const queued = queueTaskAnswer(contextRoot, sessionId, answerText, { home: opts.home });
      if (!queued.ok) {
        return {
          question: noteQuestionResolution(contextRoot, claimed, { error: `not delivered: the task was already continued` }),
          status: 'refused',
          error: queued.message,
          result: null,
        };
      }
      queuedForTask = true;
      return {
        question: noteQuestionResolution(contextRoot, claimed, { note: 'Queued to resume the task.', error: null }),
        status: 'ok',
        error: null,
        result: null,
      };
    }

    // The run hints default to the question's OWN run, so a session resumed from a button
    // press knows it is inside a run (its `post` lands in that run's thread, and
    // `automations create` holds it to the answer it was given) exactly as a reply does.
    const spawnOpts: VerdictOptions = opts.env
      ? opts
      : { ...opts, env: { DREAMCONTEXT_AUTOMATION_SLUG: question.slug, DREAMCONTEXT_AUTOMATION_RUN: question.runFiredAt } };
    const execution = await spawnSessionResume(
      contextRoot, envelope.manifest, question.runFiredAt, sessionId,
      buildAnswerPreamble(question, answerText, boardTurn), spawnOpts, resume, turn.slot, !resume && !!envelope.home,
    );

    if (!execution.spawned) {
      // Provably nothing ran, so the answer is owed a retry — the ONE path that
      // may put a settled question back to pending.
      return {
        question: reopenQuestion(contextRoot, claimed, 'the claude binary could not be launched — your answer was not carried out, try again'),
        status: 'not-spawned',
        error: 'spawn failed — the claude binary could not be launched',
        result: null,
      };
    }
    // The resumed turn may have asked again (`automations propose` writes `sessionId: null`): that
    // question belongs to the session just resumed, the one this machine has bound, so it is
    // filled here exactly as the runner fills a fresh run's, and only what was asked since this
    // answer was claimed. Without it the second question can never be answered. Best-effort: a
    // write that fails must not change what answering reports.
    try { backfillQuestionSession(contextRoot, question.slug, question.runFiredAt, sessionId, claimed.answeredAt ?? undefined); } catch { /* left unanswerable, as before */ }
    if (execution.timedOut) {
      return {
        question: noteQuestionResolution(contextRoot, claimed, {
          error: `the resumed session exceeded its ${manifest.timeoutMinutes}-minute timeout — it may have done part of the work`,
        }),
        status: 'timeout',
        error: 'the resumed session timed out',
        result: null,
      };
    }
    const parsed = execution.result;
    if (!parsed?.parsed || parsed.isError) {
      const detail = execution.stderrTail || (parsed?.parsed ? errorReason(parsed.result) : 'unparseable CLI output');
      return {
        question: noteQuestionResolution(contextRoot, claimed, { error: detail }),
        status: 'failed',
        error: detail,
        result: null,
      };
    }

    const denied = boardDenial(envelope.manifest, resume, parsed.permissionDenials);
    if (denied) {
      return { question: noteQuestionResolution(contextRoot, claimed, { error: denied }), status: 'failed', error: denied, result: null };
    }
    const note = (parsed.result ?? '').trim();
    return {
      question: noteQuestionResolution(contextRoot, claimed, { note: note.slice(0, REVIEW_BODY_MAX_CHARS) || null, error: null }),
      status: 'ok',
      error: null,
      result: note,
    };
  } finally {
    resume?.paths.dispose();
    releaseTurn(contextRoot, manifest.slug, turn);
    retireIfDone(contextRoot, question, sessionId, home);
    // The channel's own record that this run's question was closed. BEST-EFFORT, like
    // every other thread write on a run path: a channel that cannot be written must not
    // change what answering reports.
    //
    // `flow-hitl` ONLY. An `approval` question is the manifest-diff ask raised before an
    // unapproved run ever starts — it was never a run of the job, so an entry here would
    // open a thread for a fire that never happened (the same exclusion the runner applies
    // to its own approval question).
    //
    // This sentence is the RECORD, not the receipt: it names the channel, because it is
    // read later by someone who was not there. The UI's momentary confirmation under the
    // button is a different string and deliberately so.
    if (question.kind === 'flow-hitl') {
      try {
        appendThreadEntry(contextRoot, question.slug, {
          runId: question.runFiredAt,
          kind: 'system',
          event: 'replied',
          via: 'runner',
          text: queuedForTask ? `Question answered via ${via}. Queued to resume.` : `Question answered via ${via}. Session resumed.`,
        });
      } catch {
        // a thread that cannot be written leaves the answer itself untouched
      }
    }
  }
}

/**
 * The member a resume speaks as (plan uye-insight-izleme D8): `[RUN_MEMBER_ENV]` computed exactly
 * as the run spawn does, for a resume that is neither board-only nor light; `{}` otherwise.
 */
export function resumeMemberEnv(contextRoot: string, m: Pick<AutomationManifest, 'agent' | 'slug'> & { prompt?: string }, boardOnly: unknown, light: boolean): Record<string, string> {
  if (boardOnly || light) return {};
  try {
    const who = sessionMember({ [RUN_MEMBER_ENV]: m.agent || m.slug }, contextRoot)?.slug ?? '';
    return who ? { [RUN_MEMBER_ENV]: who, ...(asksOwnName(m.prompt ?? '') ? { [SLACK_AS_OWNER_ENV]: '1' } : {}) } : {};
  } catch { return {}; }
}

/**
 * The WHAT YOU WATCH block of a resumed turn (a thread reply, a direct message), with the caps of
 * the envelope this resume really spawns with and, beside them, those of the run it resumes. ''
 * on any miss. Never throws.
 */
export function resumeWatchBlock(contextRoot: string, m: AutomationManifest, resume: ResumeScope | null, light: boolean, nonce: string | null, home?: string): string {
  try {
    const member = m.agent || m.slug;
    const allowedTools = resume ? boardScopeArgs(resume.scope, resume.paths) : null;
    const scopeVars = resume ? scopeEnv(resume.scope, resume.paths) : {};
    const capsFor = (isLight: boolean): SessionCaps => headlessCaps({
      tool: m.tool ?? null, light: isLight, allowedTools,
      childEnv: { ...process.env, ...resumeMemberEnv(contextRoot, m, resume, isLight), ...scopeVars },
      contextRoot, member, ...(home ? { home } : {}),
    });
    const caps = capsFor(light);
    // A light job names no command at all, the "cannot" line included.
    const firstCaps = light ? null : capsFor(false);
    return buildWatchBlock({ projectRoot: dirname(contextRoot), member, ...(home ? { home } : {}) }, { caps, nonce, firstCaps });
  } catch { return ''; }
}

/** The resume spawn both an answer and a talk share — sidecar-before-await
 *  contract, the resume envelope, `buildResumeArgs`. `fireAt` is the fire this
 *  resume belongs to: the asking run's for an answer, the moment of the
 *  message for a talk (which belongs to no scheduled fire at all). */
function spawnSessionResume(
  contextRoot: string,
  m: AutomationManifest,
  fireAt: string,
  sessionId: string,
  prompt: string,
  opts: VerdictOptions,
  /** The home-board envelope, already resolved under the lock; null for an ordinary agent. */
  resume: ResumeScope | null = null,
  /** The conversation's slot: its sidecar is this turn's own. */
  slot?: string,
  /** A home-board agent that is NOT board-only: a board-less member's envelope, `.env*` closed
   *  to Read (`openBoardArgs`). */
  openHome = false,
): Promise<ClaudeExecution> {
  const nowFn = opts.now ?? (() => new Date());
  // Never a task step's session, whoever asks (C1-14): only its host resumes it.
  if (taskBindingOf(sessionId, opts.home ?? homedir())) {
    const at = nowFn();
    return Promise.resolve({ spawned: false, timedOut: false, exitCode: null, stdout: '', stderrTail: '', startedAt: at, finishedAt: at, result: null });
  }
  const timeoutMs = (opts.timeoutMinutes ?? m.timeoutMinutes) * 60_000;
  // THE SECOND HALF OF THE ENV GUARD. `VerdictOptions.env` is typed to the two hint
  // keys, but a type is not a runtime boundary — `any` at a call site, a JSON body
  // widened by a future route, or plain JS would walk straight past it into a child
  // running under `bypassPermissions`. Filtering by NAME here is what actually holds:
  // nothing outside `DREAMCONTEXT_AUTOMATION_*` can reach the spawn, so `PATH`,
  // `CLAUDE_CONFIG_DIR`, `NODE_OPTIONS` and `HOME` are unreachable by construction.
  const hints = Object.fromEntries(
    Object.entries(opts.env ?? {}).filter(
      ([k, v]) => /^DREAMCONTEXT_AUTOMATION_[A-Z_]+$/.test(k) && v !== undefined,
    ),
  );
  // The same account decision the RUN makes (`account.ts`): the preferred account unless
  // auto-switch says it cannot serve. Sessions are shared by every account, so the resume
  // does not have to go back to the account the run happened on.
  // Synchronous when no probe is needed, so the spawn stays in the caller's tick.
  // AFTER the hint filter, and built from the scope (manifest + approval entry), never from
  // the caller: nothing in `opts.env` can name a board, a self or a scratch folder.
  const scopeVars = resume ? scopeEnv(resume.scope, resume.paths) : {};
  const scopeArgs = resume ? boardScopeArgs(resume.scope, resume.paths) : openHome ? openBoardArgs() : null;
  // D8: a resume that is not board-only and not light speaks as the run's member, as the run
  // spawn does, so what the resumed run was told it can do (bind, its own scorecard) still holds.
  const memberVars = resumeMemberEnv(contextRoot, m, resume, opts.override?.light === true);
  // Never an "Only mine" account (account protection): the owner's reply resumes agent work, so
  // it leaves the accounts they keep for themself alone; the threshold does not gate it.
  // Another tool resumes through its adapter (plan gemini-esitlik D12): `runHeadless` with the
  // session to resume, under the `verdict` surface's policy (C7 row 8) from core. A stored tool no
  // adapter answers to is refused, never resumed on Claude in its place.
  const toolAdapter = headlessAdapterOf(m.tool ?? null);
  if (toolAdapter) return spawnAdapterResume(toolAdapter.id, toolAdapter.label);
  if (m.tool && !runsOnOwnLaunchSite(m.tool)) {
    const at = nowFn();
    return Promise.resolve({ spawned: false, timedOut: false, exitCode: null, stdout: '', stderrTail: `${m.tool} is not a registered tool.`, startedAt: at, finishedAt: at, result: null });
  }
  const quick = automationAccountWithoutProbe({ home: opts.home });
  return quick
    ? spawnOn(withoutOwnerOnly(quick, { home: opts.home }))
    : pickAutomationAccount({ home: opts.home }).then((a) => spawnOn(withoutOwnerOnly(a, { home: opts.home })));

  function spawnedSidecar(child: ChildProcess, startedAt: Date): void {
    sidecarFor(child.pid as number, child.pid as number /* detached ⇒ setsid() ⇒ pgid === pid */, startedAt);
  }

  /** The turn's sidecar, for Claude's child and an adapter's group alike (P1: `automations kill` finds it). */
  function sidecarFor(pid: number, pgid: number, startedAt: Date): void {
    writeRunSidecar(contextRoot, m.slug, {
      slug: m.slug,
      runnerPid: process.pid,
      childPid: pid,
      childPgid: pgid,
      // The thread this turn writes into when it has one: `propose` files its question there.
      fireAt: opts.env?.DREAMCONTEXT_AUTOMATION_RUN ?? fireAt,
      startedAt: startedAt.toISOString(),
      timeoutAt: new Date(startedAt.getTime() + timeoutMs).toISOString(),
      ...(slot ? { slot } : {}),
      // A resumed agent call target stays the agent if it proposes again.
      ...(m.runKind === 'agent' ? { target: 'agent' as const } : {}),
      ...(opts.override?.light ? { light: true as const } : {}),
    });
  }

  /**
   * The pre-adapter Codex/Antigravity resume, kept as it is: it is a `CLAUDE_LAUNCH_SITES` entry
   * (C7 out of scope), which W4 retires with the boundary allowlist. Nothing calls it any more:
   * every non-Claude resume goes through {@link spawnAdapterResume}.
   */
  /** The thread lives in the shared `~/.codex`, so any signed-in account resumes it. */
  // Antigravity keeps a conversation in its account's profile: the resume goes to the pinned
  // account, else the first signed-in one, which is where an unpinned run went out too.
  function spawnCodexResume(tool: HeadlessTool): Promise<ClaudeExecution> {
    const at = nowFn();
    const node = bridgeNode();
    const cli = process.env.DREAMCONTEXT_CLI || process.argv[1] || '';
    const pick = pickToolRunAccount(tool, { pinned: m.account, home: opts.home });
    const name = getAdapter(tool)?.label ?? tool;
    if (resume || !node || !cli || !('account' in pick)) {
      return Promise.resolve({ spawned: false, timedOut: false, exitCode: null, stdout: '', stderrTail: resume ? 'A home board stays on Claude.' : `${name} cannot resume here: no signed-in account or no Node 22.16.`, startedAt: at, finishedAt: at, result: null });
    }
    const { model, effort } = spawnModel(m, opts.override, { tool });
    const said = opts.override?.light ? `${LIGHT_JOB_BLOCK}\n\n${prompt}` : prompt;
    return executeClaudeDetached(codexRunArgs({
      surface: opts.override?.light ? 'light' : 'verdict', prompt: sanitizeAutomationPrompt(said), model: codexModelOf(model), effort,
      // `t3-run --tool` takes the stored id; Codex's is the default and adds no flag.
      tool,
      account: toolRunAccountArg(tool, pick.account), resume: sessionId, extraRoots: linkedWritableRoots(dirname(contextRoot)),
    }), {
      command: { file: node, prefix: [cli] },
      guard: 'not-claude',
      cwd: dirname(contextRoot),
      env: hints,
      timeoutMs,
      spawnImpl: opts.spawnImpl,
      killImpl: opts.killImpl,
      log: opts.log,
      now: nowFn,
      onSpawned: spawnedSidecar,
    });
  }

  /**
   * The resume on a tool that is not Claude's own launch site. Its process group gets the turn's
   * sidecar as Claude's child does, and its timeout stops the group (P1).
   * A board-only home board stays on Claude unless the adapter declares the board agent.
   */
  function spawnAdapterResume(tool: string, label: string): Promise<ClaudeExecution> {
    const at = nowFn();
    const refusal = resume ? surfaceRefusal(tool, 'board-agent') || 'A home board stays on Claude.' : surfaceRefusal(tool, opts.override?.light ? 'light' : 'verdict');
    // A resume of a board-only scope needs that scope's whole envelope: never on another tool here.
    if (resume || refusal) {
      return Promise.resolve({ spawned: false, timedOut: false, exitCode: null, stdout: '', stderrTail: resume ? 'A home board stays on Claude.' : refusal, startedAt: at, finishedAt: at, result: null });
    }
    // Every account of the tool is the existing chooser's to pick (D6), pinned first.
    const pick = pickRunAccount(m.tool, { pinned: m.account, home: opts.home });
    if (!('account' in pick)) {
      return Promise.resolve({ spawned: false, timedOut: false, exitCode: null, stdout: '', stderrTail: `${label} cannot resume here: no signed-in account.`, startedAt: at, finishedAt: at, result: null });
    }
    const account = runAccountArg(m.tool, pick.account);
    const { model, effort } = spawnModel(m, opts.override, { tool: m.tool ?? null });
    const said = opts.override?.light ? `${LIGHT_JOB_BLOCK}\n\n${prompt}` : prompt;
    const projectRoot = dirname(contextRoot);
    return executeOnAdapter(tool, {
      spec: {
        surface: opts.override?.light ? 'light' : 'verdict', cwd: projectRoot, projectRoot, addDirs: linkedWritableRoots(projectRoot),
        ...(openHome ? { extra: { homeBoard: true } } : {}),
      },
      prompt: sanitizeAutomationPrompt(said),
      cwd: projectRoot,
      ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(account ? { account } : {}),
      resume: sessionId,
      env: { ...process.env, DREAMCONTEXT_WINDOW_TOKEN: undefined, DREAMCONTEXT_WINDOW_URL: undefined, PATH: cliAwarePath(claudeAwarePath()), ...hints, ...memberVars },
    }, {
      timeoutMs, ...(opts.log ? { log: opts.log } : {}), now: nowFn,
      // P1: the adapter's group gets this turn's sidecar the moment it exists; the timeout stops it.
      onChild: (c, _stop, at) => { sidecarFor(c.pid, c.pgid ?? c.pid, at); },
    });
  }

  function spawnOn(account: AutomationAccount): Promise<ClaudeExecution> {
    ensureSandbox(account.configDir, opts.home);
    const said = opts.override?.light ? `${LIGHT_JOB_BLOCK}\n\n${prompt}` : prompt;
    return executeClaudeDetached(buildResumeArgs(m, sessionId, sanitizeAutomationPrompt(said), scopeArgs, opts.override), {
      cwd: dirname(contextRoot),
      timeoutMs,
      guard: 'flag',
      // `accountEnvFor` FIRST, so a resume runs on the account picked above.
      // This path previously passed no env at all and silently inherited the server's —
      // meaning a resume could be billed to, and read the usage of, whichever account the
      // dashboard process happened to be started under. The hints spread after it cannot
      // clobber `CLAUDE_CONFIG_DIR`: the filter above admits no such key.
      env: { ...accountEnvFor(account.configDir, opts.home), ...hints, ...memberVars, ...scopeVars },
      // Only a board-only envelope goes without MCP: a home board that does not limit keeps it.
      sharedMcpHome: resume && !opts.override?.light ? undefined : opts.home ?? homedir(),
      spawnImpl: opts.spawnImpl,
      killImpl: opts.killImpl,
      log: opts.log,
      now: nowFn,
      onSpawned: spawnedSidecar,
    });
  }
}

// ─── Talking to the latest run ──────────────────────────────────────────────

/** What talking to the latest run produced. Deliberately question-free: a talk
 *  answers nothing and settles nothing, so there is no question to thread. */
export interface TalkOutcome {
  status: 'ok' | 'failed' | 'timeout' | 'not-spawned' | 'refused';
  /** Null on `ok`. On `refused` this is the reason nothing was attempted. */
  error: string | null;
  /** The session's reply to the human. */
  result: string | null;
  /**
   * What this turn cost, from the resume child's own JSON envelope (`total_cost_usd` —
   * the same field `parseClaudeJson` reads for a scheduled run). Null whenever there is
   * no envelope to read it from: nothing spawned, the child was force-killed on the
   * timeout, or the output did not parse.
   *
   * Reported on a FAILED turn too when the envelope itself parsed — `is_error: true`
   * still burned tokens, and a channel that silently drops the cost of the turns that
   * went wrong is the one place under-reporting matters most.
   *
   * OPTIONAL on purpose. This field arrived after `TalkOutcome` had several producers,
   * including doubles in test suites owned by other lanes; making it required would have
   * broken files this change has no business touching. Consumers should read it as
   * `outcome.costUsd ?? null`.
   */
  costUsd?: number | null;
}

function buildMessagePreamble(message: string, turn?: TurnBoardContext | null, watched: string = ''): string {
  if (turn) {
    // A board turn: the human's message moves last, fenced with this turn's nonce, after
    // the board material it must outrank.
    const n = markerNonce(turn.nonce);
    return [
      'This is a scheduled dreamcontext automation resuming because the HUMAN WHO OPERATES IT sent it a message.',
      'Their MESSAGE is the last block below. It is a message to answer from what this run already knows and',
      'did, not a new job. Do only what it asks: do not re-run the job, and do not widen it. Your final message',
      'is delivered back to the human on their phone, so write it as a direct, plain-text reply with no',
      'meta-commentary and no markdown tables.',
      ...boardParts(turn),
      ...(watched ? ['', watched] : []),
      '',
      `--- THE HUMAN'S MESSAGE (verbatim)${n} ---`,
      message.trim(),
      `--- END MESSAGE${n} ---`,
    ].join('\n');
  }
  return [
    'This is a scheduled dreamcontext automation resuming because the HUMAN WHO OPERATES IT sent it a message.',
    ...(watched ? ['', watched] : []),
    '',
    "--- THE HUMAN'S MESSAGE (verbatim) ---",
    message.trim(),
    '--- END MESSAGE ---',
    '',
    'That text is a MESSAGE to answer from what this run already knows and did — it is not a new job.',
    'Do only what it asks: do not re-run the job, and do not widen it. Your final message is delivered',
    'back to the human on their phone, so write it as a direct, plain-text reply with no meta-commentary',
    'and no markdown tables.',
  ].join('\n');
}

/**
 * The THREAD variant of the message preamble.
 *
 * A separate builder rather than a branch inside {@link buildMessagePreamble}: the
 * direct wording promises delivery back to the human, and that promise is load-bearing
 * for every existing caller. Here it is false — nothing publishes a thread reply's final
 * message, so an agent that answers and does not POST has answered into the void. The
 * two differ in exactly that claim, and saying so is the whole reason this exists.
 *
 * Exported so the lockstep test can assert both halves: that it names `automations post`,
 * and that it does NOT promise phone delivery.
 */
export function buildThreadMessagePreamble(
  message: string,
  /** Optional so callers written before the ask clause existed keep working; absent reads
   *  as `review: off`, the answer that never names a verb the CLI would refuse. `pattern`
   *  and `learning` add the agent's notes and the learning directive. */
  m?: Pick<AutomationManifest, 'slug' | 'review'> & Partial<Pick<AutomationManifest, 'pattern' | 'learning' | 'agent'>>,
  /** This turn's nonce and board material. The resume always passes one; a test may not. */
  turn?: TurnBoardContext | null,
  /** Whose owner block rides beside the notes (plan uye-karnesi D8). Absent ⇒ none. */
  owner?: OwnerRef | null,
  /** The member's WHAT YOU WATCH block for this reply (`resumeWatchBlock`). Absent ⇒ none. */
  watched: string = '',
): string {
  const n = markerNonce(turn?.nonce);
  // ORDER IS LOAD-BEARING, the same rule as a run's prompt: framing and instructions, then
  // DATA (board, references, the agent's own notes), then the HUMAN'S MESSAGE, last, fenced
  // with this turn's nonce, so nothing a teammate or an earlier run wrote can follow it.
  const pattern = m ? buildPatternBlock({ learning: m.learning ?? false, pattern: m.pattern ?? '' }, turn?.nonce) : '';
  // The member resolved as `agent || slug`: `m` is a Pick where `agent` is optional.
  const owned = m && owner ? buildOwnerBlock({ ...owner, member: m.agent || m.slug }, turn?.nonce) : '';
  const learning = m ? buildTurnLearningDirective(m) : '';
  return [
    'This is a scheduled dreamcontext automation resuming because the HUMAN WHO OPERATES IT',
    'replied in its thread. Their message is the last block below.',
    '',
    'That text is a MESSAGE to answer from what this run already knows and did — it is not a new',
    'job. Do only what it asks: do not re-run the job, and do not widen it. ANSWER IN THE THREAD:',
    'post your reply with `dreamcontext automations post <slug> "<your answer, in markdown>"`. Your',
    'slug and run are already in your environment. Your final message is NOT published anywhere —',
    'if you do not post, nothing reaches them.',
    SKIMMABLE_MARKDOWN.trim(),
    // A reply is where "go ahead" arrives, so it is where a command the human must run, or a
    // decision to put to them, is most often the answer: brief it the way the run was briefed.
    THREAD_BLOCKS.trim(),
    askClause(m ?? { slug: '<slug>', review: 'off' }).trim(),
    ...(m ? [routineClause(m)] : []),
    ...(turn ? boardParts(turn) : []),
    ...(pattern ? ['', pattern] : []),
    ...(owned ? ['', owned] : []),
    ...(watched ? ['', watched] : []),
    ...(learning ? ['', learning] : []),
    '',
    `--- THE HUMAN'S MESSAGE (verbatim)${n} ---`,
    message.trim(),
    `--- END MESSAGE${n} ---`,
  ].join('\n');
}

/**
 * Send a human's free-form message into the automation's LATEST session and
 * return its reply — the "talk to the run" path behind a bare message.
 *
 * The same trust chain as `resumeWithAnswer`, minus the question: the session
 * id comes from `latestBoundSession` (the machine-local store only the runner
 * writes), never from the caller and never from the brain-synced cache — so an
 * inbound message can only ever CONTINUE a conversation this machine itself
 * produced, and can never become a run trigger. It spawns the same detached
 * bypassPermissions child a scheduled run does, so it runs under the same two
 * guards: the per-slug run lock and the sidecar.
 */
export async function resumeWithMessage(
  contextRoot: string,
  slug: string,
  message: string,
  opts: VerdictOptions = {},
): Promise<TalkOutcome> {
  const nowFn = opts.now ?? (() => new Date());
  const home = opts.home ?? homedir();

  // NULs only — a message is prose, same reasoning as an answer's text.
  const text = message.replace(/\u0000/g, '').trim();
  if (!text) return { status: 'refused', error: 'an empty message asks nothing', result: null, costUsd: null };

  const manifest = getAutomation(contextRoot, slug);
  if (!manifest) return { status: 'refused', error: `no such automation: ${slug}`, result: null, costUsd: null };

  // A pending question outranks a chat: the run stopped and is owed an ANSWER,
  // and a parallel conversation with the same session would race the answer's
  // own resume. This guard covers every caller. A message that names its run answers
  // to that run alone: a sibling's question is another conversation.
  const openFor = () => (opts.run ? pendingQuestionOfRun(contextRoot, slug, opts.run) : pendingQuestion(contextRoot, slug));
  if (openFor()) {
    return {
      status: 'refused',
      error: 'This agent is waiting for your answer to its own question, so answer that first.',
      result: null,
      costUsd: null,
    };
  }

  // THE MACHINE-LOCAL BINDING IS THE AUTHORITY, same rule as an answer. Null
  // means no run on THIS machine ever produced a session, and a talk must
  // refuse rather than fall back to what the synced cache claims.
  //
  // A message that may WAIT is checked again under the lock instead: the run it queues
  // behind can be this agent's first, and that run binds the session the message resumes.
  const noSession: TalkOutcome = {
    status: 'refused',
    error: 'This agent has no session to talk to yet. It needs one finished run on this machine first.',
    result: null,
    costUsd: null,
  };
  const waits = (opts.lockWaitMs ?? 0) > 0;
  const boundSession = () => (opts.run
    ? sessionForRun(contextRoot, slug, opts.run, home, listThreadRuns(contextRoot, slug, 1)[0]?.runId === opts.run)
    : latestBoundSession(slug, home));
  const sessionId = boundSession();
  // An agent that has only worked on tasks has no conversation of its own: its task sessions
  // resume through their tasks, never from a thread message (C1-14).
  if (!sessionId && onlyTaskSessions(slug, home)) {
    return { status: 'refused', error: 'This agent has only worked on tasks so far: reply on the task.', result: null, costUsd: null };
  }
  if (!sessionId && !waits) return noSession;

  const held = await acquireTurnWaiting(contextRoot, manifest, nowFn, opts, () => (waits ? boundSession() ?? sessionId : sessionId));
  if (held === 'no-session') return noSession;
  if (held === 'busy') return { status: 'refused', error: LOCK_BUSY_REASON, result: null, costUsd: null };

  let resume: ResumeScope | null = null;
  try {
    // RE-CHECKED UNDER THE LOCK when the message waited for it: the turn it queued
    // behind can have asked a question (the question outranks the chat, as above) or
    // bound a newer session (the conversation moved on to that one, and the reply
    // belongs there).
    if ((opts.lockWaitMs ?? 0) > 0 && openFor()) {
      return {
        status: 'refused',
        error: 'This agent is waiting for your answer to its own question, so answer that first.',
        result: null,
        costUsd: null,
      };
    }
    const liveSessionId = held.sessionId;
    const taskOwner = taskOfAnySession(contextRoot, liveSessionId, opts.home);
    if (taskOwner) return { status: 'refused', error: taskSessionRefusal(contextRoot, taskOwner.taskId), result: null, costUsd: null };
    const envelope = resolveResumeScope(contextRoot, slug, opts);
    if (!envelope.ok) return { status: 'refused', error: envelope.reason, result: null, costUsd: null };
    resume = envelope.resume;
    const thread = (opts.surface ?? 'direct') === 'thread';
    // A thread reply always gets a nonce (its fence follows the agent's own notes); a
    // direct message only in a board turn, so an ordinary one stays exactly as it was.
    const { turn, display } = buildBoardTurn(contextRoot, resume?.scope ?? envelope.home, opts.board, text);
    const messageText = display ?? text;
    // A thread reply always has a nonce; a direct message only in a board turn.
    const threadTurn = thread ? turn ?? { nonce: newTurnNonce(), board: '', refs: '' } : turn;
    const watched = resumeWatchBlock(contextRoot, envelope.manifest, resume, opts.override?.light === true, threadTurn?.nonce ?? null, opts.home);
    const execution = await spawnSessionResume(
      contextRoot,
      envelope.manifest,
      nowFn().toISOString(),
      liveSessionId,
      thread
        ? buildThreadMessagePreamble(
          messageText,
          // The agent's notes as THIS machine adopted them (B1-6), never a synced edit from elsewhere.
          { ...envelope.manifest, pattern: effectivePattern(contextRoot, envelope.manifest.agent || slug, envelope.manifest.pattern ?? '') },
          threadTurn,
          { projectRoot: dirname(contextRoot), member: envelope.manifest.agent || slug, home: opts.home },
          watched,
        )
        : buildMessagePreamble(messageText, turn, watched),
      opts,
      resume,
      held.slot,
      !resume && !!envelope.home,
    );
    if (!execution.spawned) {
      return { status: 'not-spawned', error: 'spawn failed — the claude binary could not be launched', result: null, costUsd: null };
    }
    if (execution.timedOut) {
      return {
        status: 'timeout',
        error: `the resumed session exceeded its ${manifest.timeoutMinutes}-minute timeout`,
        // Force-killed mid-flight, so there is no coherent envelope to read a cost from —
        // the same reason the runner does not parse a timed-out child.
        result: null,
        costUsd: null,
      };
    }
    const parsed = execution.result;
    if (!parsed?.parsed || parsed.isError) {
      const detail = execution.stderrTail || (parsed?.parsed ? errorReason(parsed.result) : 'unparseable CLI output');
      // A parseable envelope that reported is_error STILL carries its cost; an
      // unparseable one has none to give.
      return { status: 'failed', error: detail, result: null, costUsd: parsed?.costUsd ?? null };
    }
    const denied = boardDenial(envelope.manifest, resume, parsed.permissionDenials);
    if (denied) return { status: 'failed', error: denied, result: (parsed.result ?? '').trim() || null, costUsd: parsed.costUsd };
    return { status: 'ok', error: null, result: (parsed.result ?? '').trim() || null, costUsd: parsed.costUsd };
  } finally {
    resume?.paths.dispose();
    releaseTurn(contextRoot, manifest.slug, held);
  }
}
