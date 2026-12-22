import { homedir } from 'node:os';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { readSetupConfig, readBrainLocal, writeBrainLocal, type SetupConfig } from '../setup-config.js';
import * as git from './git.js';
import { outwardSyncBlocked } from '../outward-sync-gate.js';
import { APP_DATA_HELD_NOTE, APP_DATA_PULL_NOTE, appDataInPushRange, appsExcludeSpec, dropStagedAppData, incomingAppData, underApps } from '../apps/data-stage.js';
import {
  afterAppDataPush, finishAppPulls, largeSharedApps, pendingSharedAppFiles, prepareAppPull, recoverAppPullsHeld, restoreTeamFiles, settleAppPulls, stageOutbound,
  type ExchangeCtx, type RestoredApp,
} from '../apps/data-exchange.js';
import { pauseForSync, resumeAfterSync } from '../apps/client.js';
import { backupAppData } from '../apps/data-backup.js';
import { brainPrefix } from '../agents/agent-sync.js';
import { SESSION_FILES_HELD_NOTE, SESSION_FILES_PULL_NOTE, SUPER_RECORD_PULL_NOTE, dropMachineLocalFromPushRange, incomingSuperRecords, machineLocalInPushRange, sessionChanges, superStagePass } from '../super/pull-guard.js';
import { parkSessionFiles, restoreLeftoverSessionPark, restoreSessionPark, settleSessionMerge, underSleepStateLock } from './session-merge.js';
import { GitSyncError } from './git.js';
import { scrubStagedFiles, scrubCommitRange, summarizeScrub, type ScrubHit } from './scrub.js';
import { resolveConflicts } from './semantic-merge.js';
import { commandsDir, syncPatternShims } from '../patterns.js';
import { writeConflictReport, readConflictReport, clearConflictReport, setReportCodeConflicts } from './conflict-report.js';
import { autoMergeable, hasConflictMarkers, keepBothMarkedSides, mergeProse, validMarkdown } from './auto-merge.js';
import { exchangeBoards, type BoardExchangeResult } from './board-exchange.js';
import {
  resolveBrainSyncToken,
  resolveMode,
  resolveBrainSyncEnabled,
  acquireBrainLock,
  releaseBrainLock,
  ensureFullRepoGitignore,
  FALLBACK_AUTHOR,
} from './brain-repo.js';
import { withGitCredentials } from './credentials.js';
import {
  demoteProjectGitHubToken,
  readGlobalGitHubCredential,
  readGlobalGitHubLogin,
  reportGitHubAuthOutcome,
  type GitHubCredential,
} from './auth-store.js';
import { GitHubAuthSession } from './token-fallback.js';
import { mapLoginToPerson } from '../task-backend/identity.js';
import { getPerson } from '../people-store.js';
import {
  agentStagePass,
  applyAgentPrivacy,
  detectReplacedManifests,
  guardPullCollisions,
  heldSecretPaths,
  pendingOwnAgentFiles,
  resolvePendingRestores,
  strictWarns,
} from '../agents/agent-sync.js';
import { currentLogin } from '../agents/owner.js';

/**
 * The sync-engine orchestrator — single entry point (`runBrainSync`) for
 * `sleep done`, `/dream-sync`, the session-start background pull, and the
 * dashboard. Implements the full v3.2/v3.3 contract from
 * `skill-sync/references/merge-rules.md`.
 */

const REMOTE_NAME = 'origin';
const DEFAULT_BRANCH = 'main';
/** git's canonical empty-tree sha — the base for scrubbing a never-pushed branch's whole tree. */
const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MERGE_COMMIT_MESSAGE = 'chore(brain): merge team updates';
const AGENT_MERGE_COMMIT_MESSAGE = 'chore(brain): merge team updates (agent-resolved)';
const AUTO_MERGE_COMMIT_MESSAGE = 'chore(brain): merge team updates (auto-merged, nobody waiting)';

/**
 * Commit-message copy differs by mode: `in-tree` commits only the brain
 * (`_dream_context/`), so `chore(brain): …` reads true; `full-repo` syncs the
 * WHOLE project folder, so a `(brain)` scope would be misleading — it uses a
 * plain `chore: … (dreamcontext sync)` message instead.
 */
function syncCommitMessage(ctx: Ctx): string {
  return ctx.mode === 'full-repo' ? 'chore: sync project (dreamcontext)' : 'chore(brain): sync';
}
function autoCheckpointMessage(ctx: Ctx): string {
  return ctx.mode === 'full-repo'
    ? 'chore: checkpoint local edits before team merge (dreamcontext)'
    : 'chore(brain): auto-checkpoint local edits before team merge';
}

export type SyncAction =
  | 'noop'
  | 'pushed'
  | 'pulled'
  | 'merged'
  | 'blocked-scrub'
  | 'awaiting-agent'
  | 'already-awaiting-agent'
  | 'locked'
  | 'skipped-in-tree'
  | 'no-remote'
  | 'invalid-flag'
  | 'disabled'
  /** full-repo only: the working repo is on a detached HEAD — refuse (never push onto `main`). */
  | 'detached-head'
  /** A merge is mid-flight that dreamcontext did NOT start (the user's own `git merge`/`rebase`). */
  | 'user-merge-in-progress'
  /** full-repo only: a real code file conflicts — defer to the human's editor, never semantically merge. */
  | 'code-conflict'
  /** A commit to push holds app data (`_dream_context/apps/`, plan-veri): the push waits. */
  | 'app-data-held'
  /** A commit to push carries a Super or session file: the push waits (2026-11-07). */
  | 'session-files-held';

export interface SyncOptions {
  /** Absolute path to `_dream_context/` (what `ensureContextRoot()` returns). */
  cwd: string;
  mode: 'auto' | 'pull-only' | 'push-only';
  strict?: boolean;
  /**
   * A human/agent is watching (dashboard button, dashboard auto-open pull, CLI).
   * Foreground pull-only keeps WARN-tier scrub hits NON-blocking (only real
   * secrets block); the truly headless session-start background pull leaves this
   * unset and keeps its unconditional effective-strict "any hit blocks" gate.
   */
  foreground?: boolean;
  /**
   * Nobody watches (the desktop server's 24-hour sync): a team merge that needs /dream-sync is
   * backed out to a clean tree and marked pending (`--resume` redoes it attended), exactly as
   * the headless pull does; a full sync never leaves the owner's repo mid-merge unattended.
   */
  headless?: boolean;
  /**
   * Nobody can run /dream-sync now (the post-sleep child, the daily background sync, the
   * session-start pull): prose a teammate also changed is merged here ({@link mergeProse}: a
   * model, else git's line union, never dropping a side) and the sync goes on. A merge such a
   * sync left waiting earlier (an open merge with its report, or `pendingAgentMerge`) is finished
   * the same way (owner, 2026-11-25: teammates stuck on a sleep's merge had left the team).
   */
  autoResolve?: boolean;
  /** Commit an IN-PROGRESS merge (requires `MERGE_HEAD`). */
  continue?: boolean;
  /** ATTENDED redo of a pull-only-deferred handoff (requires `pendingAgentMerge && !MERGE_HEAD`). */
  resume?: boolean;
  /**
   * The dashboard's on-open auto-pull sets this when the user has disabled
   * "auto-checkpoint on open": pull-only then REFUSES to touch a dirty tree
   * (no WIP auto-commit) and returns a `noop` with guidance instead. Manual
   * syncs never set it — they always checkpoint so nothing is lost.
   */
  noCheckpoint?: boolean;
  /** The home of this Mac's per-machine app state (tests; default the user's home). */
  home?: string;
}

export interface SyncResult {
  action: SyncAction;
  scrub: { blocks: ScrubHit[]; warns: ScrubHit[] };
  commitSha?: string;
  pushed?: boolean;
  pulledUpdates?: number;
  conflicts?: string[];
  /** full-repo `code-conflict`: the real code files git couldn't auto-merge, for the human. */
  codeConflicts?: string[];
  /** A dirty tree was auto-committed ("checkpoint") before a pull-only merge. */
  checkpointed?: boolean;
  /** The checkpoint commit sha — surfaced so the user can trivially undo it (`git reset --soft <sha>^`). */
  checkpointSha?: string;
  /** Conflict report path (repo-relative), when one was written. */
  report?: string;
  /** C7: a merge/pull touched task-referencing files under a remote task backend. */
  needsTaskSync?: boolean;
  /** Human-facing guidance (flag-misuse notes, disabled notice, etc). CLI renders via `error()`/`warn()`. */
  note?: string;
  /**
   * App data after this sync: the team's files a late approval had missed, brought back
   * (`restoreTeamFiles`), and every app whose shared data is LARGE (a warning, never a refusal).
   */
  appData?: { restored: RestoredApp[]; large: { slug: string; name: string; bytes: number }[] };
  /**
   * The sync detected a STALE per-project GitHub token that was shadowing the
   * signed-in account, transparently fell back to the global token, and removed
   * the stale project token. Surfaced so the CLI/dashboard can tell the user what
   * self-healed. Never carries any token value.
   */
  healedStaleProjectToken?: boolean;
  /**
   * The team merge waits (for /dream-sync or the human) yet the boards travelled anyway
   * ({@link exchangeBoards}): what went out, what came in, what is left to the normal sync.
   * `error` when the board exchange itself failed; the sync's own outcome stands either way.
   */
  boards?: BoardExchangeResult & { error?: string };
  /** Brain files a waiting team merge left for /dream-sync (sleep), by count. */
  awaitingSleep?: number;
}

const EMPTY_SCRUB = { blocks: [] as ScrubHit[], warns: [] as ScrubHit[] };

/**
 * Whether a scrub result should gate a commit: BLOCK hits always do; WARN
 * hits only escalate to blocking when `--strict` is set (per the plan's
 * contract — "warns are non-blocking unless --strict"). Headless pull-only
 * has its own unconditional effective-strict check and does not use this.
 */
function isBlockingScrub(scrub: { blocks: ScrubHit[]; warns: ScrubHit[] }, strict: boolean): boolean {
  // WARN hits under agents/ and automations/ are reported, never counted toward strict (B1, M3).
  return scrub.blocks.length > 0 || (strict && strictWarns(scrub.warns).length > 0);
}

/** Injectable dependencies — tests supply a fake `git` module + fakes for the rest. */
export interface SyncEngineDeps {
  git: typeof git;
  resolveConflicts: typeof resolveConflicts;
  scrubStagedFiles: typeof scrubStagedFiles;
  /** Pre-push gate over a commit RANGE — scrubs commits that skipped the staged-commit gate. */
  scrubCommitRange: typeof scrubCommitRange;
  resolveBrainSyncToken: typeof resolveBrainSyncToken;
  withGitCredentials: typeof withGitCredentials;
  acquireBrainLock: typeof acquireBrainLock;
  releaseBrainLock: typeof releaseBrainLock;
  /** C3 (M3): who is signed into dreamcontext right now (global auth-store), if anyone. */
  readGlobalGitHubLogin: typeof readGlobalGitHubLogin;
  /** Stale-per-project-token self-heal: the signed-in global token to fall back to. */
  readGlobalGitHubCredential: () => GitHubCredential | null;
  /** Stale-per-project-token self-heal: demote (never delete) the shadowing per-project `github.token`. */
  demoteProjectGitHubToken: typeof demoteProjectGitHubToken;
  /** C3: the one writer of the sign-in's reconnect flag (tests inject a recorder). */
  reportGitHubAuthOutcome?: typeof reportGitHubAuthOutcome;
  /** M3: the staging pass that holds back agent files carrying a secret (after every stage). */
  agentStagePass: typeof agentStagePass;
  /** B1-2: park untracked local agent files a pull would overwrite, before the merge. */
  guardPullCollisions: typeof guardPullCollisions;
  /** B1-2: bring parked files back (renamed once the merge committed) at the end of every sync. */
  resolvePendingRestores: typeof resolvePendingRestores;
  /** B1-2: this machine's ignored agent files the staging pass will force-add (agent sync confirmed). */
  pendingOwnAgentFiles: typeof pendingOwnAgentFiles;
  /** app-veri-ortak K5: the push gate's back door (a commit introducing app data this Mac may not send). */
  appDataInPushRange: typeof appDataInPushRange;
  /** app-veri-ortak K5: the pull gate's back door (incoming app data that may not come in). */
  incomingAppData: typeof incomingAppData;
  /** app-veri-ortak K5, the exchange layer: OUTBOUND (the only way app data enters the index). */
  stageOutbound: typeof stageOutbound;
  /** Where stageOutbound did not run: what got staged under apps/ by hand comes out again. */
  dropStagedAppData: typeof dropStagedAppData;
  /** Its dry run, for `dirtyPaths`. */
  pendingSharedAppFiles: typeof pendingSharedAppFiles;
  /** Before a NEW merge: pull records, pause, backup, park (K7). */
  prepareAppPull: typeof prepareAppPull;
  /** Right after the merge: the decision, into the records. */
  settleAppPulls: typeof settleAppPulls;
  /** Once no MERGE_HEAD: apply or put back, remove the records. */
  finishAppPulls: typeof finishAppPulls;
  /** Crash recovery, with the brain lock held (before the "merge in progress" guard). */
  recoverAppPullsHeld: typeof recoverAppPullsHeld;
  /** After a push reached the remote: delivered tombstones go. */
  afterAppDataPush: typeof afterAppDataPush;
  /** Before the stage: the team's files a late approval missed come back from HEAD (B1). */
  restoreTeamFiles: typeof restoreTeamFiles;
  /** After the sync: apps whose shared data is over the LARGE warning line. */
  largeSharedApps: typeof largeSharedApps;
  /** Stop/resume an app's running backend through the server (wave 1 client). */
  pauseForSync: typeof pauseForSync;
  resumeAfterSync: typeof resumeAfterSync;
  /** The `before-team-pull` backup. */
  backupAppData: typeof backupAppData;
  /** The pull gate for Super Agent records (they never sync). */
  incomingSuperRecords: typeof incomingSuperRecords;
  /** What the team's update does to this Mac's session files (sleep state, digests, peer mail). */
  sessionChanges: typeof sessionChanges;
  /** The merge's defuse around them: park this Mac's copies, settle the index, put them back. */
  parkSessionFiles: typeof parkSessionFiles;
  settleSessionMerge: typeof settleSessionMerge;
  restoreSessionPark: typeof restoreSessionPark;
  restoreLeftoverSessionPark: typeof restoreLeftoverSessionPark;
  /** The push gate for a Super or session file in a commit the push would send. */
  machineLocalInPushRange: typeof machineLocalInPushRange;
  /** A brain repo's repair for it: the unpushed commits become one without those files. */
  dropMachineLocalFromPushRange: typeof dropMachineLocalFromPushRange;
  /** The sleep-state lock held over the park window. */
  underSleepStateLock: typeof underSleepStateLock;
  /** An unattended sync's merge of one prose file both sides changed (model, else line union). */
  mergeProse: typeof mergeProse;
  /** Regenerate the files sync derives from brain sources (pattern shims); returns the absolute
   *  paths it wrote or removed. */
  regenerateDerived: (projectRoot: string, contextRoot: string) => string[];
}

const defaultDeps: SyncEngineDeps = {
  git,
  resolveConflicts,
  regenerateDerived: (projectRoot, contextRoot) => {
    const r = syncPatternShims(projectRoot, contextRoot);
    return [...r.written, ...r.removed].map((name) => join(commandsDir(projectRoot), name));
  },
  scrubStagedFiles,
  scrubCommitRange,
  resolveBrainSyncToken,
  withGitCredentials,
  acquireBrainLock,
  releaseBrainLock,
  readGlobalGitHubLogin,
  readGlobalGitHubCredential: () => readGlobalGitHubCredential(),
  demoteProjectGitHubToken,
  reportGitHubAuthOutcome,
  agentStagePass,
  guardPullCollisions,
  resolvePendingRestores,
  pendingOwnAgentFiles,
  appDataInPushRange,
  incomingAppData,
  stageOutbound,
  dropStagedAppData,
  pendingSharedAppFiles,
  prepareAppPull,
  settleAppPulls,
  finishAppPulls,
  recoverAppPullsHeld,
  afterAppDataPush,
  restoreTeamFiles,
  largeSharedApps,
  pauseForSync,
  resumeAfterSync,
  backupAppData,
  incomingSuperRecords,
  sessionChanges,
  parkSessionFiles,
  settleSessionMerge,
  restoreSessionPark,
  restoreLeftoverSessionPark,
  machineLocalInPushRange,
  dropMachineLocalFromPushRange,
  underSleepStateLock,
  mergeProse,
};

/** The exchange layer's view of this sync (app-veri-ortak K5). */
function pullCtx(ctx: Ctx): ExchangeCtx {
  return { gitCwd: ctx.gitCwd, contextRoot: ctx.contextRoot, projectRoot: ctx.projectRoot, home: ctx.home };
}

/** The brain's prefix in its repo, once per sync (null outside git). */
function appsPrefix(ctx: Ctx): string | null {
  if (ctx.appsPrefixCache === undefined) {
    try { ctx.appsPrefixCache = brainPrefix(ctx.gitCwd, ctx.contextRoot); } catch { ctx.appsPrefixCache = null; }
  }
  return ctx.appsPrefixCache;
}

/**
 * Uncommitted changes, plus this machine's own agent files waiting to be force-added: an ignored
 * file never shows in `git status`, so without them a confirmed machine would never send them.
 * App data (app-veri-ortak K5): a tracked `apps/` path counts only when the exchange layer would
 * send it now (`pendingSharedAppFiles`, its dry run, which also brings a first share in). A held,
 * missing, unapproved or team-only file never makes the tree dirty.
 */
function dirtyPaths(ctx: Ctx): string[] {
  // A file held back for a secret is not a change to send (it would read dirty on every sync).
  const held = heldSecretPaths(ctx.contextRoot);
  const prefix = appsPrefix(ctx);
  const tracked = ctx.d.git.statusPorcelainTracked(ctx.gitCwd).filter((p) => prefix === null || !underApps(prefix, p));
  return [...tracked, ...ctx.d.pendingOwnAgentFiles(ctx.gitCwd, ctx.contextRoot), ...ctx.d.pendingSharedAppFiles(pullCtx(ctx))]
    .filter((p) => !held.has(p));
}

/**
 * Stage for a sync commit: everything (or the brain only, in-tree) EXCEPT the brain's `apps/`
 * (app-veri-ortak K5: the general stage never touches app data, so its index entries stay what
 * they were: HEAD's, or an open merge's own result; nothing is reset), then the agent staging
 * pass (M3) unstages agent and automation files that carry a secret, then the exchange layer
 * force-adds this Mac's shared app data (full-repo only, never during an open merge). ONE helper
 * every stage site calls.
 */
function stageForSync(ctx: Ctx, scope: 'all' | 'brain' = 'all'): void {
  const ex = appsExcludeSpec(ctx.gitCwd, ctx.contextRoot);
  const excludes = ex ? [ex] : [];
  if (scope === 'brain') ctx.d.git.stagePath(ctx.gitCwd, '_dream_context', excludes);
  else ctx.d.git.stageAll(ctx.gitCwd, excludes);
  ctx.d.agentStagePass(ctx.gitCwd, ctx.contextRoot);
  // In-tree brains stage no app data (their commits are the code repo's; no pull gate runs there).
  // App data stays in the index only through stageOutbound's own add: wherever it did not run
  // (in-tree, another scope, sync off), what got staged under apps/ by hand comes out again. Never
  // during an open merge: its apps/ entries are the merge's own result.
  const outbound = ctx.mode === 'full-repo' && scope === 'all' ? ctx.d.stageOutbound(pullCtx(ctx)) : null;
  if (!outbound?.ran && !ctx.d.git.hasMergeHead(ctx.gitCwd)) {
    ctx.d.dropStagedAppData(ctx.gitCwd, ctx.contextRoot, { keepHead: ctx.mode === 'full-repo', home: ctx.home });
  }
  // The Super Agent's record and session rosters, and every session file (sleep state, digests,
  // peer mail), never enter a sync commit, whatever a pulled `.gitignore` says or an old install
  // committed (2026-11-03 and 2026-11-07 leaks): out of the index again.
  superStagePass(ctx.gitCwd, ctx.contextRoot);
}

interface Ctx {
  d: SyncEngineDeps;
  contextRoot: string;
  gitCwd: string;
  projectRoot: string;
  config: SetupConfig | null;
  /** Resolved sync mode — drives branch + commit-message copy. */
  mode: 'in-tree' | 'full-repo';
  /** Remote branch to fetch/merge/push. `main` for in-tree (unused — never pushes); the CURRENT branch for full-repo. */
  branch: string;
  /** `origin/${branch}` — the remote-tracking ref to merge from. */
  remoteRef: string;
  /** `--strict`: escalate WARN-tier scrub hits to blocking on every gated commit path. */
  strict: boolean;
  /** A human/agent is present (see SyncOptions.foreground) — relaxes pull-only's headless scrub gate. */
  foreground: boolean;
  /** Nobody watches (SyncOptions.headless): a deferred team merge is backed out, never left open. */
  headless: boolean;
  /** SyncOptions.autoResolve, unless DREAMCONTEXT_BRAIN_AUTO_MERGE=0. */
  autoResolve: boolean;
  /** Disable the pull-only dirty-tree auto-checkpoint (the on-open "don't touch my WIP" preference). */
  noCheckpoint: boolean;
  /** The home whose `~/.dreamcontext/apps/*` state the app data exchange reads and writes. */
  home: string;
  /** {@link appsPrefix}'s memo. */
  appsPrefixCache?: string | null;
  /** What {@link autoResolveOpenMerge} merged in this run, for the result's note. */
  autoNote?: string;
  /** The ONE model budget of this whole sync (recovery, merge, push-retry re-merge share it). */
  autoDeadline?: number;
  /**
   * The active token session for THIS run — set by whichever sync function first
   * resolves a token. Carries the stale-per-project-token self-heal state so
   * `runBrainSync` can stamp `healedStaleProjectToken` onto the final result.
   */
  session?: GitHubAuthSession;
}

/** Human-facing copy for a full-repo code conflict — names the file + how to finish. */
function codeConflictNote(paths: string[]): string {
  const first = paths[0] ?? 'a code file';
  const more = paths.length > 1 ? ` (+${paths.length - 1} more)` : '';
  return `Code conflict in ${first}${more} — the team changed it too. Resolve it in your editor, commit the merge, then run sync again.`;
}

function computeNeedsTaskSync(config: SetupConfig | null, paths: string[]): boolean {
  if (config?.taskBackend !== 'github' && config?.taskBackend !== 'clickup') return false;
  return paths.some((p) => {
    const norm = p.replace(/^_dream_context\//, '');
    return norm === 'state/.active-version.json' || norm === 'core/CHANGELOG.json' || /^state\/[^/]+\.md$/.test(norm);
  });
}

/**
 * C3 (M3): if the signed-in GitHub login maps to a roster person, the commit
 * reflects THEM — regardless of the local git identity. Layered ON TOP of the
 * M1 tiering (never a prerequisite): no login, no mapping, or no config simply
 * falls through to `undefined` here and `authorFor` proceeds exactly as M1
 * always has.
 */
function personAuthorFor(ctx: Ctx): { name: string; email: string } | undefined {
  const login = ctx.d.readGlobalGitHubLogin();
  if (!login) return undefined;
  const slug = mapLoginToPerson(login, ctx.config);
  if (!slug) return undefined;
  // Display name from the roster (0.23.0: `people/people.json`, not the retired
  // `config.people`). A corrupt roster must never block a commit — this only
  // decorates the author line, so it degrades to the slug (D17's read-path half).
  let displayName = slug;
  try {
    displayName = getPerson(ctx.contextRoot, slug)?.name ?? slug;
  } catch {
    displayName = slug;
  }
  return { name: displayName, email: `${login}@users.noreply.github.com` };
}

function authorFor(ctx: Ctx): { name: string; email: string } | undefined {
  return personAuthorFor(ctx) ?? (ctx.d.git.hasGitIdentity(ctx.gitCwd) ? undefined : FALLBACK_AUTHOR);
}

/**
 * Resolve the brain sync token and wrap it in a `GitHubAuthSession` (the
 * stale-per-project-token self-heal), storing it on the ctx so `runBrainSync`
 * can read the heal flag. Returns null when NO token is configured at all (the
 * caller returns the `no-remote` "no token" outcome). Reuses an existing session
 * on the ctx so a fetch that already healed carries the global token into the push.
 */
function resolveTokenSession(ctx: Ctx): GitHubAuthSession | null {
  if (ctx.session) return ctx.session;
  const token: GitHubCredential | null = ctx.d.resolveBrainSyncToken(ctx.projectRoot);
  if (!token) return null;
  const report = ctx.d.reportGitHubAuthOutcome ?? reportGitHubAuthOutcome;
  const session = new GitHubAuthSession(token, 'brain', ctx.projectRoot, {
    withGitCredentials: ctx.d.withGitCredentials,
    readGlobalGitHubCredential: ctx.d.readGlobalGitHubCredential,
    demoteProjectGitHubToken: ctx.d.demoteProjectGitHubToken,
    reportGitHubAuthOutcome: (o) => report(o),
  });
  ctx.session = session;
  return session;
}

const NO_TOKEN_NOTE = 'No GitHub token found for the brain repo: sign in with GitHub in Settings → GitHub.';

/** Human-facing note when a stale per-project token was self-healed mid-sync. */
const HEALED_STALE_TOKEN_NOTE =
  'Cloud sync now uses your GitHub sign-in.';

/**
 * Stamp the stale-per-project-token heal onto a returned result. No-op when
 * nothing healed. Appends (never clobbers) any existing note. Applied once,
 * centrally, in `runBrainSync` — every successful entry-point result flows through it.
 */
function applyHealInfo(ctx: Ctx, result: SyncResult): SyncResult {
  if (!ctx.session?.healedStaleProjectToken) return result;
  return {
    ...result,
    healedStaleProjectToken: true,
    note: result.note ? `${result.note} ${HEALED_STALE_TOKEN_NOTE}` : HEALED_STALE_TOKEN_NOTE,
  };
}

/**
 * Did this sync leave the branch in step with the remote: a push that landed, or a full sync
 * with nothing to send or take? A noop with a note is a skip ("could not check …"), not a sync.
 * What `lastFullSyncAt` stamps, which the desktop server's 24-hour sync reads.
 */
export function inStepWithRemote(opts: Pick<SyncOptions, 'mode' | 'continue' | 'resume'>, result: Pick<SyncResult, 'action' | 'note'>): boolean {
  if (result.action === 'pushed') return true;
  return result.action === 'noop' && !result.note && opts.mode === 'auto' && !opts.continue && !opts.resume;
}

/** Single entry point. Never throws for operational outcomes — a persistent push failure is the one true programmer-facing GitSyncError. */
export async function runBrainSync(opts: SyncOptions, depsOverride: Partial<SyncEngineDeps> = {}): Promise<SyncResult> {
  const d: SyncEngineDeps = { ...defaultDeps, ...depsOverride };
  const contextRoot = opts.cwd;
  const projectRoot = dirname(contextRoot);

  const config = readSetupConfig(projectRoot);

  const enabledResolution = resolveBrainSyncEnabled(projectRoot, config, d.git);
  if (!enabledResolution.enabled) {
    return {
      action: 'disabled',
      scrub: EMPTY_SCRUB,
      note: 'Cloud sync is off for this project. Enable it with `dreamcontext brain enable` or in Settings.',
    };
  }

  // A copied brain (or sync switched off) never pushes to the real brain repo.
  const held = outwardSyncBlocked(projectRoot);
  if (held) {
    return { action: 'disabled', scrub: EMPTY_SCRUB, note: `Brain sync: skipped, ${held}.` };
  }

  const mode = resolveMode(config);
  // Both modes operate on the whole project repo at the project root — the brain
  // lives inside it at `_dream_context/`.
  const gitCwd = projectRoot;

  if (!d.git.isGitRepo(gitCwd)) {
    return {
      action: 'no-remote',
      scrub: EMPTY_SCRUB,
      note: 'No git repository found for this project. Run `git init` and add a GitHub `origin` first.',
    };
  }

  // `full-repo` syncs whatever branch the user is on (never assume `main` — a
  // teammate could be on a feature branch). A DETACHED HEAD (`currentBranch` →
  // null) has no branch to push: refuse LOUDLY rather than fall back to `main`
  // (which would push the detached HEAD's commits onto the team's `main`).
  // `in-tree` only commits locally, so its branch value is unused.
  let branch = DEFAULT_BRANCH;
  if (mode === 'full-repo') {
    const live = d.git.currentBranch(gitCwd);
    if (!live) {
      return {
        action: 'detached-head',
        scrub: EMPTY_SCRUB,
        note: "You're on a detached HEAD — check out a branch before syncing the whole project.",
      };
    }
    branch = live;
  }

  const ctx: Ctx = {
    d, contextRoot, gitCwd, projectRoot, config, mode, branch,
    remoteRef: `${REMOTE_NAME}/${branch}`,
    strict: !!opts.strict,
    foreground: !!opts.foreground,
    headless: !!opts.headless,
    autoResolve: !!opts.autoResolve && process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE !== '0',
    noCheckpoint: !!opts.noCheckpoint,
    home: opts.home ?? homedir(),
  };

  // full-repo stages the WHOLE project (`git add -A` at the root), so the
  // project's own `.gitignore` MUST exclude machine-local brain state + secrets
  // BEFORE anything is staged — else the sync lock (and worse, secrets) get
  // committed and pushed. Gitignore-first, on every sync, defensively.
  if (mode === 'full-repo') ensureFullRepoGitignore(projectRoot, config?.taskBackend);
  // This machine's private agent files stay out of git until its owner confirms agent sync HERE
  // (`.git/info/exclude`, machine-local), whatever the pulled `.gitignore` says.
  applyAgentPrivacy(contextRoot);

  // In-tree NEVER syncs/merges with a remote — commit-only, always scrubbed
  // (S2). It bypasses the reentrancy guard entirely: that machinery exists
  // for the full-repo merge lifecycle, which in-tree never enters, and gating
  // on an unrelated in-progress CODE-repo merge would be a false positive.
  if (mode === 'in-tree') {
    if (!d.acquireBrainLock(contextRoot)) return { action: 'locked', scrub: EMPTY_SCRUB };
    try {
      return commitInTree(ctx);
    } finally {
      d.releaseBrainLock(contextRoot);
    }
  }

  // The brain lock comes FIRST (app-veri-ortak K5): crash recovery of app pulls runs only while
  // this process holds it, and it must run before the "merge in progress" guard (our own crashed
  // merge is aborted there, so the guard then sees a clean tree). Every early return of the guard
  // below releases it in `finally`.
  if (!d.acquireBrainLock(contextRoot)) return { action: 'locked', scrub: EMPTY_SCRUB };
  try {
    const recovered = d.recoverAppPullsHeld(pullCtx(ctx));
    // Under the lock and BEFORE the outbound stage: the team's files a late approval missed come
    // back, and a file of mine that differs from the team's at a just-approved path is held as two
    // versions, so the stage never sends it over the team's copy.
    const restored = ctx.mode === 'full-repo' ? d.restoreTeamFiles(pullCtx(ctx)) : [];
    let result = await guardedSync(ctx, opts);
    // A team merge that waits does not hold the boards back (owner, 2026-11-18).
    if (opts.mode === 'auto' && !opts.continue && !opts.resume && BOARDS_TRAVEL_WHEN.has(result.action)) {
      result = await withBoards(ctx, result);
    }
    if (inStepWithRemote(opts, result)) {
      try { writeBrainLocal(projectRoot, { lastFullSyncAt: Date.now() }); } catch { /* the 24-hour sync just runs once more */ }
    }
    // After the merge settled: a LARGE app gets its warning. Neither step ever stops the sync.
    if (ctx.mode === 'full-repo') {
      const large = d.largeSharedApps(pullCtx(ctx));
      if (restored.length || large.length) result = { ...result, appData: { restored, large } };
    }
    if (!recovered.notes.length) return result;
    return { ...result, note: [result.note, ...recovered.notes].filter(Boolean).join(' ') };
  } finally {
    d.releaseBrainLock(contextRoot);
  }
}

/** The waiting outcomes after which the boards still travel on their own. */
const BOARDS_TRAVEL_WHEN: ReadonlySet<SyncAction> = new Set<SyncAction>(['awaiting-agent', 'already-awaiting-agent', 'code-conflict']);

/**
 * The boards' own exchange beside a team merge that waits, under the sync's brain lock. Never
 * changes the sync's outcome: a failure is reported on `boards.error`.
 */
async function withBoards(ctx: Ctx, result: SyncResult): Promise<SyncResult> {
  const awaitingSleep = readConflictReport(ctx.contextRoot)?.deferred.length ?? 0;
  const prefix = appsPrefix(ctx);
  const session = resolveTokenSession(ctx);
  if (prefix === null) return { ...result, awaitingSleep };
  // No GitHub sign-in: the boards cannot travel, and the button says why (never "up to date").
  if (!session) return { ...result, awaitingSleep, boards: { sent: 0, received: 0, waiting: 0, stopped: 'no-session' } };
  try {
    const boards = await exchangeBoards({
      gitCwd: ctx.gitCwd,
      contextRoot: ctx.contextRoot,
      prefix,
      remote: REMOTE_NAME,
      branch: ctx.branch,
      network: (fn) => session.run(fn),
      author: authorFor(ctx),
      blocksPush: (scrub) => isBlockingScrub(scrub, ctx.strict),
    });
    return { ...result, awaitingSleep, boards };
  } catch (err) {
    const message = err instanceof GitSyncError ? err.message.split('\n')[0]! : 'The boards could not be exchanged.';
    return { ...result, awaitingSleep, boards: { sent: 0, received: 0, waiting: 0, error: message } };
  }
}

/**
 * The git host refused the push for a file over its per-file size limit (GitHub: GH001, 100 MB).
 * Returns the repo path it named (or '' when it named none); null when this is another failure.
 * Pure: reads the error text only.
 */
export function hostFileSizeRefusal(text: string): string | null {
  if (!/GH001|exceeds GitHub's file size limit|Large files detected/i.test(text)) return null;
  const m = text.match(/File (.+?) is [\d.]+ ?[KMG]i?B; this exceeds/i);
  return m ? m[1].trim() : '';
}

/**
 * The sync's error for {@link hostFileSizeRefusal}: the file, why, and the way out. The way out
 * takes the file out of EVERY unpushed commit (one may sit under a merge the sync made): the
 * unpushed commits become one on top of `remoteRef`, without that file.
 */
export function hostFileSizeNote(path: string, remoteRef = 'origin/main'): string {
  const which = path ? `${path} is` : 'A file in an unpushed commit is';
  const rm = path ? `git rm --cached -- "${path}"` : 'git rm --cached -- <that file>';
  return `Push refused by GitHub: ${which} over 100 MB, and GitHub refuses any single file this big (its limit, not dreamcontext's). Nothing of the brain can go until that file leaves every unpushed commit: git reset --soft ${remoteRef}, then ${rm}, then git commit -m "brain sync", and sync again (the file stays on disk). Keep it in a local folder or split it.`;
}

/** The reentrancy guard and the sync itself, under the brain lock {@link runBrainSync} holds. */
async function guardedSync(ctx: Ctx, opts: SyncOptions): Promise<SyncResult> {
  const { d, gitCwd, contextRoot, projectRoot } = ctx;
  // ── Reentrancy guard — 5-clause precedence (v3.2) ──────────────────────
  const hasMerge = d.git.hasMergeHead(gitCwd);
  const brainLocal = readBrainLocal(projectRoot);
  const pending = brainLocal.pendingAgentMerge === true;

  if (opts.continue && !hasMerge) {
    return {
      action: 'invalid-flag',
      scrub: EMPTY_SCRUB,
      note: 'No merge in progress to continue. If a team update is waiting, run `dreamcontext brain sync --resume` (or /dream-sync).',
    };
  }
  if (opts.resume && hasMerge) {
    return { action: 'invalid-flag', scrub: EMPTY_SCRUB, note: 'A merge is already in progress — run `dreamcontext brain sync --continue`.' };
  }
  if (opts.resume && !pending) {
    return { action: 'invalid-flag', scrub: EMPTY_SCRUB, note: 'No pending team-merge handoff to resume.' };
  }

  if (hasMerge && !opts.continue) {
    // An in-progress merge that dreamcontext STARTED always leaves a conflict
    // report; the user's OWN unrelated `git merge`/`rebase` (common in full-repo,
    // where gitCwd is the project root) leaves none. Telling the user to run
    // /dream-sync on their own merge would be wrong — there's nothing for the
    // agent to resolve. Distinguish the two by the report's presence.
    const report = readConflictReport(contextRoot);
    if (!report) {
      return {
        action: 'user-merge-in-progress',
        scrub: EMPTY_SCRUB,
        note: 'Finish your in-progress git merge first, then run sync again.',
      };
    }
    // A full-repo CODE conflict left in the tree for the human — never an agent job. An older
    // version left generated files there too (a pattern's command shim): those are settled first,
    // so a merge stuck only on them finishes by itself instead of stopping at the same place again.
    if (report.codeConflicts && report.codeConflicts.length > 0) {
      const still = settleDerivedInOpenMerge(ctx, report.codeConflicts);
      if (still.length > 0) {
        return {
          action: 'code-conflict',
          scrub: EMPTY_SCRUB,
          conflicts: still,
          codeConflicts: still,
          report: 'state/.brain-merge/report.json',
          note: codeConflictNote(still),
        };
      }
      // Only generated files held it: with no prose left either, the merge is committed now.
      if (d.git.listConflictedFiles(gitCwd).length === 0) {
        const done = await autoResolveOpenMerge(ctx, opts.mode === 'pull-only' && !ctx.foreground, { fresh: true });
        if (!done.ok) return { action: 'already-awaiting-agent', scrub: EMPTY_SCRUB, note: done.note };
        if (done.result) return done.result;
        ctx.autoNote = done.note;
      }
    }
    // Nobody can run /dream-sync now: finish the merge an earlier sync left open (an old
    // post-sleep sync did, unwatched), then sync as usual. Left as found when it cannot be.
    // (Already committed above when only generated files held it.)
    if (d.git.hasMergeHead(gitCwd)) {
      if (!ctx.autoResolve) {
        return { action: 'already-awaiting-agent', scrub: EMPTY_SCRUB, note: 'A team merge is awaiting resolution — run /dream-sync to reconcile.' };
      }
      const auto = await autoResolveOpenMerge(ctx, opts.mode === 'pull-only' && !ctx.foreground);
      if (!auto.ok) return { action: 'already-awaiting-agent', scrub: EMPTY_SCRUB, note: auto.note };
      if (auto.result) return auto.result;
      ctx.autoNote = auto.note;
    }
  } else if (pending && !hasMerge && !opts.resume) {
    if (!ctx.autoResolve) {
      return { action: 'already-awaiting-agent', scrub: EMPTY_SCRUB, note: 'A team merge is awaiting resolution — run /dream-sync to reconcile.' };
    }
    // A merge an unwatched sync backed out earlier: this sync's own merge redoes it (and merges
    // the prose on the spot), so the old handoff and its report go first.
    clearConflictReport(contextRoot);
    writeBrainLocal(projectRoot, { pendingAgentMerge: false });
  }

  if (!hasMerge && !pending && readConflictReport(contextRoot)) {
    clearConflictReport(contextRoot);
  }

  // Session files a crashed sync parked go back first, whatever this sync goes on to do (a pull
  // may not come for days); under the brain lock, so never another sync's live park.
  d.restoreLeftoverSessionPark(contextRoot);
  let result: SyncResult;
  if (opts.continue) result = await continueMerge(ctx);
  else if (opts.resume) result = await resumeHandoff(ctx);
  else if (opts.mode === 'pull-only') result = await pullOnlySync(ctx);
  else if (opts.mode === 'push-only') result = await pushOnlySync(ctx);
  else result = await autoSync(ctx);
  if (ctx.autoNote) result = { ...result, note: [ctx.autoNote, result.note].filter(Boolean).join(' ') };
  // Parked agent files come back at the end of EVERY sync call (renamed once a merge committed).
  const restored = await d.resolvePendingRestores(gitCwd, contextRoot);
  if (restored.length > 0) result = { ...result, note: [result.note, ...restored].filter(Boolean).join(' ') };
  detectReplacedManifests(contextRoot);
  // App pulls a sync function left behind (its merge ended after the wrapper's own finish, e.g.
  // a re-merge): swept here; an open merge keeps them (finishAppPull checks MERGE_HEAD itself).
  d.finishAppPulls(pullCtx(ctx));
  // Stamp the stale-per-project-token self-heal (if it fired) onto the result.
  return applyHealInfo(ctx, result);
}

// ─── in-tree: commit-only, never pushes ─────────────────────────────────────

function commitInTree(ctx: Ctx): SyncResult {
  const { d, gitCwd } = ctx;
  stageForSync(ctx, 'brain');
  const hits = d.scrubStagedFiles(gitCwd, { pathPrefix: '_dream_context/' });
  const scrub = summarizeScrub(hits);
  if (isBlockingScrub(scrub, ctx.strict)) return { action: 'blocked-scrub', scrub };

  const sha = d.git.commit(gitCwd, 'chore(brain): sync (in-tree)', authorFor(ctx));
  if (!sha) return { action: 'noop', scrub };
  return { action: 'skipped-in-tree', scrub, commitSha: sha };
}

// ─── shared: merge + defer-or-resolve a conflict set ────────────────────────

interface MergeOutcome {
  result: SyncResult | null; // non-null ⇒ caller should return this immediately (awaiting-agent / blocked-scrub)
  needsTaskSync: boolean;
}

interface MergeAndMaybeDeferOpts {
  abortOnDefer: boolean;
  markPendingOnDefer: boolean;
  /**
   * Headless pull-only: ANY scrub hit (even WARN) blocks, regardless of
   * `ctx.strict` — same "no human eye" reasoning as pull-only's own
   * pre-merge dirty-scrub (amendment 4). Foreground callers (auto,
   * `--resume`, the push-retry re-merge) leave this unset and fall back to
   * `ctx.strict`.
   */
  effectiveStrict?: boolean;
}

/**
 * Re-scrub whatever the merge just staged (or committed, for a git-internal
 * fast-forward — nothing to scrub there since nothing new is staged) BEFORE
 * it is allowed to land: a merge can reintroduce a secret with no textual
 * conflict at all. Returns a `blocked-scrub` outcome on a blocking hit;
 * otherwise commits the merge and returns null (caller proceeds to push).
 */
function scrubAndCommitMerge(ctx: Ctx, effectiveStrict: boolean, message: string): SyncResult | null {
  const { d, gitCwd } = ctx;
  if (d.git.hasMergeHead(gitCwd)) regenerateDerivedFiles(ctx);
  const hits = d.scrubStagedFiles(gitCwd);
  const scrub = summarizeScrub(hits);
  const strict = effectiveStrict || ctx.strict;
  if (isBlockingScrub(scrub, strict)) {
    // Unlike an "awaiting-agent" content conflict (which auto mode
    // deliberately leaves in progress for /dream-sync's --continue), a
    // security block must never sit around in a live merge in ANY mode —
    // abort immediately so nothing sensitive lingers staged/mid-merge.
    d.git.abortMerge(gitCwd);
    return { action: 'blocked-scrub', scrub, note: 'The merge result contains something that looks sensitive — review and run `dreamcontext brain sync` manually.' };
  }
  d.git.commit(gitCwd, message, authorFor(ctx));
  return null;
}

/**
 * A merge about to be committed: the files dreamcontext generates from brain sources (pattern
 * shims under `.claude/commands/`) are rewritten from the MERGED sources and staged, so a side
 * the resolver took for a `derived` conflict (or a pattern both teammates changed) never lands
 * out of step with its source. full-repo only (in-tree mode syncs `_dream_context/` alone).
 * Never throws: a shim it cannot write is regenerated at the next session start.
 */
function regenerateDerivedFiles(ctx: Ctx): void {
  if (ctx.mode !== 'full-repo') return;
  try {
    for (const abs of ctx.d.regenerateDerived(ctx.projectRoot, ctx.contextRoot)) {
      const rel = relative(ctx.gitCwd, abs).replace(/\\/g, '/');
      if (rel.startsWith('..') || isAbsolute(rel)) continue;
      try { ctx.d.git.addPath(ctx.gitCwd, rel); } catch { /* an untracked shim removed: nothing to stage */ }
    }
  } catch {
    // Left as merged; the session-start shim sync settles it.
  }
}

/**
 * Fold a `mergeAndMaybeDefer` outcome into the caller's result. Never let the
 * caller's own PRE-merge `scrub` clobber a `blocked-scrub` outcome's OWN
 * hits — those are the actual reason it blocked, not the (possibly empty)
 * pre-merge value.
 */
function withMergeOutcome(result: SyncResult, preMergeScrub: { blocks: ScrubHit[]; warns: ScrubHit[] }): SyncResult {
  return result.action === 'blocked-scrub' ? result : { ...result, scrub: preMergeScrub };
}

/**
 * Fetch `origin/main` only if it exists on the remote; returns whether it does.
 * A brand-new attached repo has NO refs at all — a blind `git fetch origin
 * main` there dies with `couldn't find remote ref main`, killing every sync
 * before the first commit/push can ever happen. Callers treat `false` as
 * "nothing to pull/merge" and (in pushing modes) proceed to bootstrap `main`.
 */
async function fetchRemoteIfExists(ctx: Ctx, session: GitHubAuthSession): Promise<boolean> {
  const { d, gitCwd } = ctx;
  return session.run(async (env) => {
    const exists = d.git.remoteBranchExists(gitCwd, REMOTE_NAME, ctx.branch, env);
    if (exists) d.git.fetch(gitCwd, REMOTE_NAME, ctx.branch, env);
    return exists;
  });
}

/**
 * EVERY new merge goes through here (app-veri-ortak K7, the async wrapper `prepareAppPull`):
 * `autoSync`, `pullOnlySync`, `resumeHandoff` and the re-merge in `pushWithRetry`. The pull gate's
 * back door first (incoming app data that may not come in stops the pull, nothing changed); then
 * the exchange layer writes the pull records, stops the running backends, backs up and parks;
 * the synchronous merge; the decision (`settleAppPulls`, disk and index untouched); and in
 * `finally` the finish, which applies the plan or puts the park back once MERGE_HEAD is gone
 * (an aborted merge included; a merge left open for the agent keeps its records).
 */
async function mergeWithAppPull(ctx: Ctx, opts: MergeAndMaybeDeferOpts): Promise<MergeOutcome> {
  const { d, gitCwd, contextRoot } = ctx;
  const incomingApps = d.incomingAppData(gitCwd, contextRoot, ctx.remoteRef);
  if (incomingApps === null || incomingApps.length > 0) {
    const note = incomingApps === null
      ? 'Skipped the pull: could not check whether the team\'s update carries app data that may not come in. It is retried at the next sync.'
      : `${APP_DATA_PULL_NOTE} (${incomingApps.slice(0, 3).join(', ')}${incomingApps.length > 3 ? ` +${incomingApps.length - 3}` : ''})`;
    return { result: { action: 'noop', scrub: EMPTY_SCRUB, note }, needsTaskSync: false };
  }
  const pc = pullCtx(ctx);
  const serverOpts = { cwd: ctx.projectRoot, home: ctx.home };
  const prep = await d.prepareAppPull(pc, ctx.remoteRef, {
    pause: (slug) => d.pauseForSync(slug, serverOpts),
    resume: (slug) => d.resumeAfterSync(slug, serverOpts),
    backup: d.backupAppData,
  });
  if (!prep.ok) return { result: { action: 'noop', scrub: EMPTY_SCRUB, note: prep.note }, needsTaskSync: false };
  try {
    const out = mergeAndMaybeDefer(ctx, opts);
    if (prep.hashes.length) d.settleAppPulls(pc, prep.hashes);
    return out;
  } finally {
    if (prep.hashes.length) {
      const fin = d.finishAppPulls(pc, prep.hashes);
      for (const slug of prep.paused) {
        if (fin.finished.includes(slug)) await d.resumeAfterSync(slug, serverOpts).catch(() => false);
      }
    }
  }
}

/**
 * {@link mergeWithAppPull} for every sync that makes a new merge. An unattended sync
 * (`ctx.autoResolve`) merges the prose it would have left for /dream-sync on the spot
 * ({@link autoResolveOpenMerge}) and goes on; only when that fails does the caller's defer
 * (abort, pending) apply, as before. Attended syncs are unchanged.
 */
async function mergeResolving(ctx: Ctx, opts: MergeAndMaybeDeferOpts): Promise<MergeOutcome> {
  if (!ctx.autoResolve) return mergeWithAppPull(ctx, opts);
  const out = await mergeWithAppPull(ctx, { ...opts, abortOnDefer: false, markPendingOnDefer: false });
  if (out.result?.action !== 'awaiting-agent') return out;
  const auto = await autoResolveOpenMerge(ctx, !!opts.effectiveStrict, { fresh: true });
  if (auto.ok) {
    if (auto.result) return { result: auto.result, needsTaskSync: out.needsTaskSync };
    ctx.autoNote = auto.note;
    return { result: null, needsTaskSync: out.needsTaskSync };
  }
  // Not merged here: the caller's defer, exactly as before. A backed-out merge finishes its app
  // pulls (the park goes back) and the backends it paused start again.
  if (opts.abortOnDefer) {
    ctx.d.git.abortMerge(ctx.gitCwd);
    const fin = ctx.d.finishAppPulls(pullCtx(ctx));
    for (const slug of fin.finished) await ctx.d.resumeAfterSync(slug, { cwd: ctx.projectRoot, home: ctx.home }).catch(() => false);
  }
  if (opts.markPendingOnDefer) writeBrainLocal(ctx.projectRoot, { pendingAgentMerge: true });
  return { result: { ...out.result, note: auto.note }, needsTaskSync: out.needsTaskSync };
}

/**
 * An open merge whose report lists code conflicts (a foreground sync of an older version left it):
 * the ones that are generated files (`derived`) take a side now and leave the report. Returns the
 * code conflicts still the owner's. A report whose files are no longer unmerged (settled by hand,
 * merge not yet committed) is returned as it was.
 */
function settleDerivedInOpenMerge(ctx: Ctx, codePaths: string[]): string[] {
  const { d, gitCwd, contextRoot } = ctx;
  if (ctx.mode !== 'full-repo') return codePaths;
  try {
    const unmerged = new Set(d.git.listConflictedFiles(gitCwd));
    const open = codePaths.filter((p) => unmerged.has(p));
    if (open.length === 0) return codePaths;
    const res = d.resolveConflicts(gitCwd, open, { fullRepo: true, contextRoot });
    if (!res.derived || res.derived.length === 0) return codePaths;
    const settled = new Set(res.derived);
    const still = codePaths.filter((p) => !settled.has(p));
    setReportCodeConflicts(contextRoot, still);
    return still;
  } catch {
    return codePaths;
  }
}

type AutoResolveOutcome ={ ok: true; result: SyncResult | null; note?: string } | { ok: false; note: string };

/**
 * An open merge an attended sync left is somebody's live /dream-sync (or hand) work for this long;
 * an unattended sync finishes only one older than this (the stuck ones older versions left are
 * days old).
 */
export const STALE_OPEN_MERGE_MS = 12 * 60 * 60 * 1000;

/** The whole auto-merge's time (model calls); past it the line union merges what is left. Well
 *  under the daily sync's 10-minute cap, so it never dies mid-merge. */
export const AUTO_MERGE_BUDGET_MS = 4 * 60 * 1000;

/** git writes a conflicted file just before the report: one changed a minute later was written into. */
function editedSince(abs: string, startedAt: number): boolean {
  try { return statSync(abs).mtimeMs > startedAt + 60_000; } catch { return false; }
}

/**
 * Finish an OPEN merge whose only unmerged files are markdown prose dreamcontext deferred (its
 * report lists them; {@link autoMergeable}): every merge is computed first, from git's stages, and
 * only when all succeed and no file changed on disk meanwhile are they written and staged. A file a
 * person already settled by hand (no markers left, different from this machine's side) is kept as
 * written. Then the same re-scrub and commit as every merge ({@link scrubAndCommitMerge}), the
 * report cleared, the handoff flag down. `ok: false` writes nothing: JSON, scripts, binaries, code,
 * app data, a merge an attended sync opened less than {@link STALE_OPEN_MERGE_MS} ago (`fresh`
 * unset), or a file neither merge could write leave the merge exactly as it was.
 */
async function autoResolveOpenMerge(ctx: Ctx, effectiveStrict: boolean, o: { fresh?: boolean } = {}): Promise<AutoResolveOutcome> {
  const { d, gitCwd, contextRoot, projectRoot } = ctx;
  const waitNote = 'run /dream-sync in this project to finish the team merge.';
  try {
    const report = readConflictReport(contextRoot);
    if (!report) return { ok: false, note: `A team merge waits and its report is gone: ${waitNote}` };
    if (report.codeConflicts && report.codeConflicts.length > 0) return { ok: false, note: codeConflictNote(report.codeConflicts) };
    if (!o.fresh && Date.now() - (report.startedAt ?? 0) < STALE_OPEN_MERGE_MS) {
      return { ok: false, note: `A team merge was opened here recently and may be in hand: ${waitNote}` };
    }
    const classOf = new Map(report.deferred.map((x) => [x.path, x.class] as const));
    const left = d.git.listConflictedFiles(gitCwd);
    const other = left.filter((p) => { const c = classOf.get(p); return c === undefined || !autoMergeable(p, c); });
    if (other.length > 0) {
      return { ok: false, note: `A team merge waits on ${other[0]}${other.length > 1 ? ` (+${other.length - 1} more)` : ''}, which is not a note dreamcontext merges by itself: ${waitNote}` };
    }
    const deadlineAt = (ctx.autoDeadline ??= Date.now() + AUTO_MERGE_BUDGET_MS);
    const startedAt = report.startedAt ?? 0;
    const read = (rel: string): string | null => { try { return readFileSync(join(gitCwd, rel), 'utf-8'); } catch { return null; } };
    // Phase 1: every merge, nothing written.
    const plan: { rel: string; seen: string | null; content: string | null; way?: 'model' | 'union' }[] = [];
    for (const rel of left) {
      const seen = read(rel);
      const sides = d.git.readOursTheirsBase(gitCwd, rel);
      if (seen !== null && !hasConflictMarkers(seen) && seen !== sides.ours) {
        plan.push({ rel, seen, content: null });
        continue;
      }
      // Written into since the merge opened (an old open merge only): git's stages no longer hold
      // all of it, so the file itself is kept, both marked sides and every later line.
      if (!o.fresh && seen !== null && editedSince(join(gitCwd, rel), startedAt)) {
        const kept = keepBothMarkedSides(seen);
        if (!validMarkdown(kept)) return { ok: false, note: `${rel} was edited during the team merge: ${waitNote}` };
        plan.push({ rel, seen, content: kept, way: 'union' });
        continue;
      }
      const m = await d.mergeProse({ path: rel, ...sides }, { deadlineAt });
      if (!m) return { ok: false, note: `Could not merge ${rel} here: ${waitNote}` };
      plan.push({ rel, seen, content: m.content, way: m.way });
    }
    // A file someone changed while the merges ran is theirs: nothing is written.
    if (plan.some((x) => read(x.rel) !== x.seen)) return { ok: false, note: `A note of the team merge changed while it was being merged: ${waitNote}` };
    // Phase 2: write and stage.
    for (const x of plan) {
      if (x.content !== null) writeFileSync(join(gitCwd, x.rel), x.content, 'utf-8');
      d.git.addPath(gitCwd, x.rel);
    }
    const blocked = scrubAndCommitMerge(ctx, effectiveStrict, AUTO_MERGE_COMMIT_MESSAGE);
    if (blocked) return { ok: true, result: blocked };
    clearConflictReport(contextRoot);
    writeBrainLocal(projectRoot, { pendingAgentMerge: false });
    // The merge is committed: its app pulls finish now, as `--continue` does.
    const fin = d.finishAppPulls(pullCtx(ctx));
    for (const slug of fin.finished) await d.resumeAfterSync(slug, { cwd: ctx.projectRoot, home: ctx.home }).catch(() => false);
    const merged = plan.filter((x) => x.content !== null).map((x) => x.rel);
    const union = plan.filter((x) => x.way === 'union').length;
    const n = merged.length;
    const note = n === 0
      ? undefined
      : `Merged ${n} note${n === 1 ? '' : 's'} a teammate also changed (${merged.slice(0, 3).join(', ')}${n > 3 ? ` +${n - 3}` : ''})${union > 0 ? `; ${union} kept both versions line by line for the next sleep to tidy` : ''}. Nothing either side wrote was dropped.`;
    return { ok: true, result: null, note };
  } catch (err) {
    return { ok: false, note: `Could not finish the team merge here (${(err as Error).message ?? err}): ${waitNote}` };
  }
}

/** Attempt `attemptMerge`; on conflict, resolve deterministically and defer the rest to the agent. */
function mergeAndMaybeDefer(ctx: Ctx, opts: MergeAndMaybeDeferOpts): MergeOutcome {
  const { d, gitCwd, contextRoot } = ctx;
  // B1-2: incoming NEW agent files landing where this machine holds an untracked one of the same
  // name park the local one first (moved, so git never refuses the merge).
  // A Super Agent record never comes in either: a pulled member record could start that Super
  // on this Mac with a job a teammate wrote. A guard that cannot answer stops too.
  const incomingSuper = d.incomingSuperRecords(gitCwd, contextRoot, ctx.remoteRef);
  if (incomingSuper === null || incomingSuper.length > 0) {
    return { result: { action: 'noop', scrub: EMPTY_SCRUB, note: incomingSuper === null ? 'Skipped the pull: could not check whether the team\'s update carries a Super Agent record. It is retried at the next sync.' : SUPER_RECORD_PULL_NOTE }, needsTaskSync: false };
  }
  // Another Mac's session files never land here and this Mac's are never overwritten (2026-11-07:
  // its sleep state held the owner's Super lines). The pull does not stop for them, since an old
  // install changes its tracked copy on every sync: the merge is defused around them instead
  // (`session-merge.ts`). A guard that cannot answer stops the pull.
  const sessions = d.sessionChanges(gitCwd, contextRoot, ctx.remoteRef);
  if (sessions === null) {
    return { result: { action: 'noop', scrub: EMPTY_SCRUB, note: 'Skipped the pull: could not check what the team\'s update does to this Mac\'s session files. It is retried at the next sync.' }, needsTaskSync: false };
  }
  if (sessions.length === 0) return mergeParked(ctx, opts, sessions);
  // Park, merge, settle and put back under the sleep-state lock: a Stop hook waits instead of
  // writing into the window (edge-case review r2).
  return d.underSleepStateLock(contextRoot, () => {
    const parks = d.parkSessionFiles(gitCwd, contextRoot, sessions);
    if (parks === null) return { result: { action: 'noop', scrub: EMPTY_SCRUB, note: SESSION_FILES_PULL_NOTE }, needsTaskSync: false };
    try {
      return mergeParked(ctx, opts, sessions);
    } finally {
      d.restoreSessionPark(contextRoot, parks);
    }
  });
}

/** {@link mergeAndMaybeDefer} once this Mac's session files are parked. */
function mergeParked(ctx: Ctx, opts: MergeAndMaybeDeferOpts, sessions: ReturnType<typeof sessionChanges> & object): MergeOutcome {
  const { d, gitCwd, contextRoot, projectRoot, config } = ctx;
  const guard = d.guardPullCollisions(gitCwd, contextRoot, ctx.remoteRef);
  if (!guard.ok) return { result: { action: 'noop', scrub: EMPTY_SCRUB, note: guard.note }, needsTaskSync: false };
  let mergeResult: { clean: boolean; conflicts: string[] };
  try {
    mergeResult = d.git.attemptMerge(gitCwd, ctx.remoteRef);
  } catch (err) {
    // Surface git's rawest failure mode with an actionable message: a repo
    // created on GitHub WITH a README/gitignore shares no ancestry with the
    // local brain. Auto-merging unrelated histories is never safe under the
    // S6 trust model, so this stays an error — but a human-readable one.
    if (err instanceof Error && /unrelated histories/i.test(err.message)) {
      throw new GitSyncError(
        'The brain and its remote have unrelated histories — the remote already contains content that did not come from this brain (e.g. a README added when the repo was created). Attach an EMPTY repo or an existing brain repo, or reconcile the histories manually.',
      );
    }
    throw err;
  }
  // Every session path leaves the index (a modify/delete conflict on one included) and what the
  // merge wrote there comes off the disk; this Mac's parked copies go back in `finally` above.
  if (sessions.length > 0) {
    const settled = d.settleSessionMerge(gitCwd, contextRoot, sessions);
    if (!mergeResult.clean) {
      const rest = mergeResult.conflicts.filter((c) => !settled.has(c.toLowerCase()));
      mergeResult = { clean: rest.length === 0, conflicts: rest };
    }
  }

  if (mergeResult.clean) {
    // A pure fast-forward already advanced the ref (nothing staged, nothing
    // to scrub/commit — `commit()` no-ops on "nothing to commit"). A REAL
    // clean auto-merge is staged via `--no-commit`, NOT yet committed — it
    // must clear the same re-scrub gate as every other merge-commit path.
    const blocked = scrubAndCommitMerge(ctx, !!opts.effectiveStrict, MERGE_COMMIT_MESSAGE);
    return { result: blocked, needsTaskSync: false };
  }

  const prefix = appsPrefix(ctx);
  const resolution = d.resolveConflicts(gitCwd, mergeResult.conflicts, {
    fullRepo: ctx.mode === 'full-repo',
    // App data first, before prose: the team's copy into index and disk (K5 `app-data` lane).
    ...(prefix !== null ? { appsPrefix: `${prefix}apps/` } : {}),
    contextRoot,
    login: currentLogin(),
    remoteSha: d.git.revParse(gitCwd, 'MERGE_HEAD') ?? undefined,
  });
  const needsTaskSync = computeNeedsTaskSync(config, resolution.resolved);

  // CODE conflict (full-repo, a file outside `_dream_context/`): git's semantic
  // 3-way merge must NEVER touch source — leave its native markers for the human.
  // Foreground (a human just triggered/opened the sync): leave the merge in
  // progress so they resolve in their editor + commit. Headless background pull:
  // abort to a clean tree (never break a working tree with no one watching) — the
  // next foreground sync re-surfaces it with markers.
  if (resolution.deferredToHuman.length > 0) {
    const codePaths = resolution.deferredToHuman.map((x) => x.path);
    if (ctx.foreground) {
      // Record BOTH the code files (human) AND any coincident brain-prose files
      // (agent) — a merge can conflict on both at once. Dropping the prose entries
      // would strand them in the tree with markers and no record for /dream-sync or
      // the user, risking a silently-wrong hand-resolution (the exact loss the
      // agent-merge path exists to prevent). The human resolves everything, but the
      // report stays truthful.
      writeConflictReport(contextRoot, {
        remoteRef: ctx.remoteRef,
        resolvedByCli: resolution.resolved,
        deferred: resolution.deferredToAgent.map((x) => {
          const snap = d.git.readOursTheirsBase(gitCwd, x.path);
          return { path: x.path, class: x.class, reason: 'overlapping edits to same section', ...snap };
        }),
        codeConflicts: codePaths,
      });
    } else {
      d.git.abortMerge(gitCwd);
    }
    return {
      result: {
        action: 'code-conflict',
        scrub: EMPTY_SCRUB,
        conflicts: codePaths,
        codeConflicts: codePaths,
        report: ctx.foreground ? 'state/.brain-merge/report.json' : undefined,
        note: codeConflictNote(codePaths),
        needsTaskSync,
      },
      needsTaskSync,
    };
  }

  if (resolution.deferredToAgent.length > 0) {
    writeConflictReport(contextRoot, {
      remoteRef: ctx.remoteRef,
      resolvedByCli: resolution.resolved,
      deferred: resolution.deferredToAgent.map((x) => {
        const snap = d.git.readOursTheirsBase(gitCwd, x.path);
        return { path: x.path, class: x.class, reason: 'overlapping edits to same section', ...snap };
      }),
    });
    if (opts.abortOnDefer) d.git.abortMerge(gitCwd);
    if (opts.markPendingOnDefer) writeBrainLocal(projectRoot, { pendingAgentMerge: true });
    return {
      result: {
        action: 'awaiting-agent',
        scrub: EMPTY_SCRUB,
        conflicts: mergeResult.conflicts,
        report: 'state/.brain-merge/report.json',
        needsTaskSync,
      },
      needsTaskSync,
    };
  }

  // All-deterministic: the resolved paths (plus anything the merge itself
  // auto-staged cleanly) are re-scrubbed before the commit — same invariant.
  const blocked = scrubAndCommitMerge(ctx, !!opts.effectiveStrict, MERGE_COMMIT_MESSAGE);
  return { result: blocked, needsTaskSync };
}

// ─── push with the C4 non-fast-forward retry loop ───────────────────────────

async function pushWithRetry(
  ctx: Ctx,
  scrub: { blocks: ScrubHit[]; warns: ScrubHit[] },
  session?: GitHubAuthSession,
): Promise<SyncResult> {
  const { d, gitCwd } = ctx;
  // Reuse the caller's session (so a fetch that already healed carries the global
  // token into the push); otherwise resolve one now (`--push-only`, `--continue`).
  const s = session ?? resolveTokenSession(ctx);
  if (!s) {
    return { action: 'no-remote', scrub, note: NO_TOKEN_NOTE };
  }

  // The one door every push goes through (autoSync, push-only, --continue, resume): a commit of
  // the range whose tree holds app data holds the push. A gate that cannot answer holds it too.
  const appDataHeld = (): SyncResult | null => {
    let hit: string | null;
    try { hit = d.appDataInPushRange(gitCwd, ctx.contextRoot, ctx.remoteRef, { home: ctx.home }); } catch { hit = 'unknown'; }
    return hit ? { action: 'app-data-held', scrub, note: `${APP_DATA_HELD_NOTE} (${hit === 'unknown' ? 'git could not answer' : hit})` } : null;
  };
  // The same door for a Super or session file in a commit made outside the sync (2026-11-07).
  // Repaired once when the unpushed commits are the brain's own: they become one without those
  // files (an old install's checkpoints would otherwise hold every sync). Code commits are never
  // squashed: the push waits for the owner.
  const sessionFilesHeld = (): SyncResult | null => {
    let hit: string | null;
    try { hit = d.machineLocalInPushRange(gitCwd, ctx.contextRoot, ctx.remoteRef); } catch { hit = 'unknown'; }
    if (hit && hit !== 'unknown') {
      try {
        if (d.dropMachineLocalFromPushRange(gitCwd, ctx.contextRoot, ctx.remoteRef, authorFor(ctx))) hit = d.machineLocalInPushRange(gitCwd, ctx.contextRoot, ctx.remoteRef);
      } catch { hit = 'unknown'; }
    }
    return hit ? { action: 'session-files-held', scrub, note: SESSION_FILES_HELD_NOTE } : null;
  };
  const held = appDataHeld() ?? sessionFilesHeld();
  if (held) return held;

  // A rejection is presumed non-fast-forward, except the host's per-file size refusal: no merge
  // fixes that, so it ends the sync with the file and the way out (never "non-fast-forward twice").
  const tryPush = async (): Promise<boolean> => {
    try {
      await s.run(async (env) => {
        d.git.push(gitCwd, REMOTE_NAME, ctx.branch, env);
      });
      return true;
    } catch (e) {
      const text = `${(e as Error)?.message ?? ''}\n${(e as GitSyncError)?.stderr ?? ''}`;
      const big = hostFileSizeRefusal(text);
      if (big !== null) throw new GitSyncError(hostFileSizeNote(big, ctx.remoteRef), (e as GitSyncError)?.stderr);
      return false;
    }
  };

  if (await tryPush()) { d.afterAppDataPush(pullCtx(ctx)); return { action: 'pushed', scrub, pushed: true }; }

  // Rejected (presumed non-FF): fetch → merge → retry ONCE. But non-FF only
  // makes sense when the remote branch exists — a failed push to an EMPTY
  // remote failed for some other reason (auth, protection, network), and the
  // fetch would just die with `couldn't find remote ref main` on top of it.
  const remoteExists = await fetchRemoteIfExists(ctx, s);
  if (!remoteExists) {
    throw new GitSyncError('Push to the empty brain remote failed — check the token has Contents read/write on that repo and the remote URL is correct.');
  }
  const outcome = await mergeResolving(ctx, { abortOnDefer: ctx.headless, markPendingOnDefer: ctx.headless });
  if (outcome.result) return outcome.result;
  const heldAfterMerge = appDataHeld() ?? sessionFilesHeld();
  if (heldAfterMerge) return heldAfterMerge;

  if (await tryPush()) { d.afterAppDataPush(pullCtx(ctx)); return { action: 'pushed', scrub, pushed: true }; }

  throw new GitSyncError('Push rejected (non-fast-forward) twice — the remote is still ahead after a merge + one retry. Run `dreamcontext brain sync` again or resolve manually.');
}

// ─── auto (full-repo: fetch → merge → commit → push) ────────────────────────

async function autoSync(ctx: Ctx): Promise<SyncResult> {
  const { d, gitCwd } = ctx;
  const session = resolveTokenSession(ctx);
  if (!session) return { action: 'no-remote', scrub: EMPTY_SCRUB, note: NO_TOKEN_NOTE };

  // Empty remote (freshly attached, zero commits): nothing to fetch/merge —
  // fall through to the commit+push half, which bootstraps `main` (push is
  // `HEAD:main`, and `commit` on an unborn HEAD creates the root commit).
  const remoteExists = await fetchRemoteIfExists(ctx, session);

  const aheadCount = remoteExists ? d.git.revListCount(gitCwd, `HEAD..${ctx.remoteRef}`) : 0;
  // Commits we have that the remote does NOT — e.g. a merge the HUMAN finished
  // natively after resolving a full-repo code conflict, or any locally-committed
  // work never pushed. Without this the next sync would noop and silently strand
  // those commits (the tree is clean, the remote isn't ahead) — they must go out.
  const localAhead = remoteExists ? d.git.revListCount(gitCwd, `${ctx.remoteRef}..HEAD`) : 0;
  const dirty = dirtyPaths(ctx);
  // Empty remote + existing local commits (e.g. attach right after a detach):
  // there's nothing to fetch OR commit, but the branch still has to be born.
  const needsBootstrapPush = !remoteExists && !!d.git.currentSha(gitCwd);

  if (aheadCount === 0 && localAhead === 0 && dirty.length === 0 && !needsBootstrapPush) return { action: 'noop', scrub: EMPTY_SCRUB };

  let scrub = EMPTY_SCRUB;
  if (dirty.length > 0) {
    stageForSync(ctx);
    const hits = d.scrubStagedFiles(gitCwd);
    scrub = summarizeScrub(hits);
    if (isBlockingScrub(scrub, ctx.strict)) return { action: 'blocked-scrub', scrub };
    const sha = d.git.commit(gitCwd, syncCommitMessage(ctx), authorFor(ctx));
    // Every change was held back (the agent staging pass): nothing to send, nothing to fetch.
    if (sha === null && remoteExists && aheadCount === 0 && localAhead === 0) return { action: 'noop', scrub };
  }

  let needsTaskSync = false;
  if (aheadCount > 0) {
    const outcome = await mergeResolving(ctx, { abortOnDefer: ctx.headless, markPendingOnDefer: ctx.headless });
    if (outcome.result) return withMergeOutcome(outcome.result, scrub);
    needsTaskSync = outcome.needsTaskSync;
  }

  // Final pre-push gate (the scrub is MANDATORY before ANY push, never bypassed).
  // The dirty-commit path above scrubs only THIS run's staging; commits made outside
  // it — a human-finished full-repo code-conflict merge, or any locally-ahead work —
  // would otherwise reach the remote unscrubbed. Scrub everything about to be pushed.
  if (remoteExists && localAhead > 0) {
    const rangeScrub = summarizeScrub(d.scrubCommitRange(gitCwd, `${ctx.remoteRef}..HEAD`));
    if (isBlockingScrub(rangeScrub, ctx.strict)) return { action: 'blocked-scrub', scrub: rangeScrub };
    if (rangeScrub.blocks.length > 0 || rangeScrub.warns.length > 0) scrub = rangeScrub;
  }

  const pushResult = await pushWithRetry(ctx, scrub, session);
  return { ...pushResult, needsTaskSync: needsTaskSync || pushResult.needsTaskSync };
}

// ─── pull-only — content delivery, safe headless (P2/C6, amendment 4) ──────

async function pullOnlySync(ctx: Ctx): Promise<SyncResult> {
  const { d, gitCwd, projectRoot } = ctx;
  const session = resolveTokenSession(ctx);
  if (!session) return { action: 'no-remote', scrub: EMPTY_SCRUB, note: NO_TOKEN_NOTE };

  // Pull-only NEVER pushes — an empty remote simply has nothing to deliver.
  // The first push happens via auto/push-only (or the attach-time bootstrap).
  if (!(await fetchRemoteIfExists(ctx, session))) {
    return { action: 'noop', scrub: EMPTY_SCRUB, note: 'Remote brain repo is empty — nothing to pull yet. Run `dreamcontext brain sync` to push the first commit.' };
  }

  const beforeSha = d.git.currentSha(gitCwd);
  const aheadCount = d.git.revListCount(gitCwd, `HEAD..${ctx.remoteRef}`);
  if (aheadCount === 0) return { action: 'noop', scrub: EMPTY_SCRUB };

  const dirty = dirtyPaths(ctx);
  let scrub = EMPTY_SCRUB;
  let checkpointSha: string | undefined;
  if (dirty.length > 0) {
    // Auto-checkpoint disabled (the on-open "don't touch my WIP" preference): skip
    // the pull entirely rather than auto-commit uncommitted work. Nothing is lost —
    // the manual sidebar sync (which always checkpoints) is one click away.
    if (ctx.noCheckpoint) {
      return {
        action: 'noop',
        scrub: EMPTY_SCRUB,
        note: 'You have uncommitted local edits and auto-checkpoint-on-open is off — skipped the pull so your WIP is untouched. Sync from the sidebar when ready.',
      };
    }
    stageForSync(ctx);
    const hits = d.scrubStagedFiles(gitCwd);
    scrub = summarizeScrub(hits);
    // Headless (background session-start pull, `foreground` unset) has no human
    // eye, so it stays effective-strict — ANY hit (even WARN) blocks. Foreground
    // callers (the dashboard's auto-open pull + manual button) have a human
    // present, so only real secrets (BLOCK) stop them; absolute-path WARNs —
    // common across a whole code repo in `full-repo` mode — stay non-blocking.
    const blocks = ctx.foreground ? scrub.blocks.length > 0 : scrub.blocks.length > 0 || strictWarns(scrub.warns).length > 0;
    if (blocks) {
      return {
        action: 'blocked-scrub',
        scrub,
        note: 'Your local edits contain something that looks sensitive — review and run sync manually.',
      };
    }
    // The auto-checkpoint commit is deliberately identifiable (its own message)
    // and trivially undoable (`git reset --soft <sha>^`) — surfaced via checkpointSha.
    checkpointSha = d.git.commit(gitCwd, autoCheckpointMessage(ctx), authorFor(ctx)) ?? undefined;
  }

  const outcome = await mergeResolving(ctx, { abortOnDefer: true, markPendingOnDefer: true, effectiveStrict: !ctx.foreground });
  if (outcome.result) return withMergeOutcome(outcome.result, scrub);

  const afterSha = d.git.currentSha(gitCwd);
  const pulledUpdates = beforeSha && afterSha ? d.git.revListCount(gitCwd, `${beforeSha}..${afterSha}`) : aheadCount;
  // C2 (M3): pull-only is the BACKGROUND path (session-start's detached spawn)
  // — it must never auto-run the task backend sync itself (best-effort,
  // non-blocking, no stdio). Persist the signal so the NEXT session-start can
  // surface the "refresh your task mirrors" instruction instead.
  writeBrainLocal(projectRoot, {
    lastFetchAt: Date.now(),
    pulledUpdates,
    pendingAgentMerge: false,
    needsTaskSync: outcome.needsTaskSync,
  });

  return { action: 'pulled', scrub, pulledUpdates, needsTaskSync: outcome.needsTaskSync, checkpointed: !!checkpointSha, checkpointSha };
}

// ─── push-only ───────────────────────────────────────────────────────────────

async function pushOnlySync(ctx: Ctx): Promise<SyncResult> {
  const { d, gitCwd } = ctx;
  stageForSync(ctx);
  const hits = d.scrubStagedFiles(gitCwd);
  let scrub = summarizeScrub(hits);
  if (isBlockingScrub(scrub, ctx.strict)) return { action: 'blocked-scrub', scrub };
  d.git.commit(gitCwd, syncCommitMessage(ctx), authorFor(ctx));

  // Mandatory pre-push gate over EVERYTHING being pushed — not just this run's staged
  // changes. Pre-existing local-ahead commits (e.g. a human-finished full-repo
  // code-conflict merge) never hit the staged scrub above; without this, `brain sync
  // --push-only` on a clean tree would push them unscrubbed. Range from the
  // locally-known remote ref (or the empty tree, for a never-pushed branch) to HEAD.
  const base = d.git.revParse(gitCwd, ctx.remoteRef) ? ctx.remoteRef : EMPTY_TREE_SHA;
  const rangeScrub = summarizeScrub(d.scrubCommitRange(gitCwd, `${base}..HEAD`));
  if (isBlockingScrub(rangeScrub, ctx.strict)) return { action: 'blocked-scrub', scrub: rangeScrub };
  if (rangeScrub.blocks.length > 0 || rangeScrub.warns.length > 0) scrub = rangeScrub;

  return pushWithRetry(ctx, scrub);
}

// ─── --continue: commit an IN-PROGRESS merge (guard clause 2's sole path) ──

async function continueMerge(ctx: Ctx): Promise<SyncResult> {
  const { d, gitCwd, contextRoot, projectRoot } = ctx;
  regenerateDerivedFiles(ctx);
  stageForSync(ctx);
  const hits = d.scrubStagedFiles(gitCwd);
  const scrub = summarizeScrub(hits);
  if (isBlockingScrub(scrub, ctx.strict)) return { action: 'blocked-scrub', scrub };

  d.git.commit(gitCwd, AGENT_MERGE_COMMIT_MESSAGE, authorFor(ctx));
  // The merge is committed (no MERGE_HEAD): its app pulls finish now, BEFORE pushWithRetry, so a
  // re-merge there never opens a new record while the old one stands (K7). `continueMerge` is
  // never wrapped: it makes no new merge, the records and plans were written when it was made.
  const fin = d.finishAppPulls(pullCtx(ctx));
  for (const slug of fin.finished) await d.resumeAfterSync(slug, { cwd: ctx.projectRoot, home: ctx.home }).catch(() => false);

  const pushResult = await pushWithRetry(ctx, scrub);
  if (pushResult.action === 'pushed') {
    clearConflictReport(contextRoot);
    writeBrainLocal(projectRoot, { pendingAgentMerge: false });
  }
  return pushResult;
}

// ─── --resume: attended redo of a pull-only-deferred handoff (v3.2) ────────

async function resumeHandoff(ctx: Ctx): Promise<SyncResult> {
  const { d, gitCwd, contextRoot, projectRoot } = ctx;

  // Pre-clear the OLD report — it described an aborted merge, about to be superseded.
  clearConflictReport(contextRoot);

  const session = resolveTokenSession(ctx);
  if (!session) return { action: 'no-remote', scrub: EMPTY_SCRUB, note: NO_TOKEN_NOTE };

  // A pending handoff implies origin/main was fetched before; guard the
  // re-fetch anyway (the remote could have been force-emptied since) and
  // merge against the locally-known ref.
  await fetchRemoteIfExists(ctx, session);

  // FOREGROUND flow: WARN stays non-blocking here UNLESS --strict is set
  // (a human/agent is present, so it's not effective-strict like headless pull-only).
  const dirty = dirtyPaths(ctx);
  const scrub = EMPTY_SCRUB;
  if (dirty.length > 0) {
    stageForSync(ctx);
    const hits = d.scrubStagedFiles(gitCwd);
    const s = summarizeScrub(hits);
    if (isBlockingScrub(s, ctx.strict)) return { action: 'blocked-scrub', scrub: s };
    d.git.commit(gitCwd, syncCommitMessage(ctx), authorFor(ctx));
  }

  // Leave the merge IN PROGRESS on a re-defer (classic auto behavior) — do NOT abort here.
  const outcome = await mergeResolving(ctx, { abortOnDefer: false, markPendingOnDefer: false });
  if (outcome.result) return withMergeOutcome(outcome.result, scrub);

  const pushResult = await pushWithRetry(ctx, scrub, session);
  if (pushResult.action === 'pushed') {
    writeBrainLocal(projectRoot, { pendingAgentMerge: false });
  }
  return pushResult;
}
