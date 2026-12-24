import { homedir } from 'node:os';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
import { brainPrefix, holdsSecret } from '../agents/agent-sync.js';
import { SESSION_FILES_HELD_NOTE, SUPER_RECORD_PULL_NOTE, dropMachineLocalFromPushRange, incomingSuperRecords, joinPushRange, machineLocalInPushRange, superStagePass } from '../super/pull-guard.js';
import { restoreLeftoverSessionPark } from './session-merge.js';
import { GitSyncError } from './git-errors.js';
import { entryContent, foreignHeldPaths, gateBranch, heldDiff, heldOn, heldPaths, keepBytes, makeHolds, pruneKept, putFile, holdOldText, holdUnproven, readHeld, recheckHolds, refreshHolds, treeEntries, unproven, type HeldFile, type NewHold } from './held-files.js';
import { applyDecisions } from './held-settle.js';
import { carriesMachineLocal, closeSide, dropMachineLocal, landMerge, openSide, settleUnmerged, takeTeamEntries, type Side } from './side-merge.js';
import { withSyncRun } from './sync-hold.js';
import { APP_STEP_LIMIT_MS, extendLease, inFreshScope, logStep, logSync, rethrowBroken, setStage } from './sync-run.js';
import { sendCommit } from './push-door.js';
import { scrubStagedFiles, scrubCommitRange, summarizeScrub, type ScrubHit } from './scrub.js';
import { resolveConflicts } from './semantic-merge.js';
import { commandsDir, syncPatternShims } from '../patterns.js';
import { readConflictReport, clearConflictReport, retireReport, setReportCodeConflicts } from './conflict-report.js';
import { autoMergeable, hasConflictMarkers, keepBothMarkedSides, mergeProse, validMarkdown } from './auto-merge.js';
import { exchangeBoards, type BoardExchangeResult } from './board-exchange.js';
import {
  resolveBrainSyncToken,
  resolveMode,
  resolveBrainSyncEnabled,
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
  parkConflictCopy,
  pendingOwnAgentFiles,
  resolvePendingRestores,
  strictWarns,
} from '../agents/agent-sync.js';
import { currentLogin } from '../agents/owner.js';
import { ensureAppsMergeAttributes } from '../apps/data-dir.js';

/**
 * The sync-engine orchestrator — single entry point (`runBrainSync`) for
 * `sleep done`, `/dream-sync`, the session-start background pull, and the
 * dashboard, all in one behaviour (`skill-sync/references/merge-rules.md`):
 *
 *   fetch → settle and refresh the held files → checkpoint → the held gate → the merge, made in a
 *   side folder (`side-merge.ts`) → landed in one step → the checked commit is pushed by its id.
 *
 * No sync ever ends in a waiting merge (2026-12-23): a file two people changed at the same place is
 * held (`held-files.ts`) and the next sleep settles it (`held-settle.ts`).
 */

const REMOTE_NAME = 'origin';
const DEFAULT_BRANCH = 'main';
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
  /** Commit an IN-PROGRESS merge (requires `MERGE_HEAD`). */
  continue?: boolean;
  /** Take up a team merge an older version backed out (requires `pendingAgentMerge && !MERGE_HEAD`). */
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
  /** Brain files a merge an older version left open still waits on, by count. */
  awaitingSleep?: number;
  /** Files two people changed at the same place, kept as they are on this Mac until the next sleep joins them. */
  held?: number;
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
  /** The brain lock, a dead run's leftovers cleared and a half landing finished before the work. */
  withSyncRun: typeof withSyncRun;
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
  /** Session files an older version's cut pull set aside go back. */
  restoreLeftoverSessionPark: typeof restoreLeftoverSessionPark;
  /** The push gate for a Super or session file in a commit the push would send. */
  machineLocalInPushRange: typeof machineLocalInPushRange;
  /** A brain repo's repair for it: the unpushed commits become one without those files. */
  dropMachineLocalFromPushRange: typeof dropMachineLocalFromPushRange;
  /** Its repair for a secret only an earlier unpushed version has. */
  joinPushRange: typeof joinPushRange;
  /** Does the remote commit carry a session or Super file? */
  carriesMachineLocal: typeof carriesMachineLocal;
  /** Held files (C6, C7): the decisions sleep made, the holds of this branch, the held gate. */
  applyDecisions: typeof applyDecisions;
  refreshHolds: typeof refreshHolds;
  recheckHolds: typeof recheckHolds;
  /** The one rule the push door asks, and the hold of what it stopped. */
  unproven: typeof unproven;
  holdUnproven: typeof holdUnproven;
  holdOldText: typeof holdOldText;
  foreignHeldPaths: typeof foreignHeldPaths;
  gateBranch: typeof gateBranch;
  heldDiff: typeof heldDiff;
  /** The merge made in a side folder, and its landing (C3, C4). */
  openSide: typeof openSide;
  closeSide: typeof closeSide;
  dropMachineLocal: typeof dropMachineLocal;
  takeTeamEntries: typeof takeTeamEntries;
  settleUnmerged: typeof settleUnmerged;
  landMerge: typeof landMerge;
  /** The merge of one prose file both sides changed (model, else line union, never dropping a side). */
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
  withSyncRun,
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
  restoreLeftoverSessionPark,
  machineLocalInPushRange,
  dropMachineLocalFromPushRange,
  joinPushRange,
  carriesMachineLocal,
  applyDecisions,
  refreshHolds,
  recheckHolds,
  unproven,
  holdUnproven,
  holdOldText,
  foreignHeldPaths,
  gateBranch,
  heldDiff,
  openSide,
  closeSide,
  dropMachineLocal,
  takeTeamEntries,
  settleUnmerged,
  landMerge,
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
 * missing, unapproved or team-only file never makes the tree dirty. Neither does a file two people
 * changed ({@link Ctx.leftOut}): mine waits on this disk for the next sleep.
 */
function dirtyPaths(ctx: Ctx): string[] {
  // A file held back for a secret is not a change to send (it would read dirty on every sync).
  const held = heldSecretPaths(ctx.contextRoot);
  const prefix = appsPrefix(ctx);
  // With something left out, git names every new file: a folder of new files as one entry would hide it.
  const tracked = ctx.d.git.statusPorcelainTracked(ctx.gitCwd, undefined, { everyFile: ctx.leftOut.size > 0 }).filter((p) => prefix === null || !underApps(prefix, p));
  return [...tracked, ...ctx.d.pendingOwnAgentFiles(ctx.gitCwd, ctx.contextRoot), ...ctx.d.pendingSharedAppFiles(pullCtx(ctx))]
    .filter((p) => !held.has(p) && !ctx.leftOut.has(p));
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
  // A held file is not this checkpoint's (C6): its index entry stays the branch's, whoever staged it.
  const out = [...ctx.leftOut];
  for (let i = 0; i < out.length; i += 200) ctx.d.git.resetIndexToHead(ctx.gitCwd, out.slice(i, i + 200).map(git.exactSpec));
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
  /** Merge notes here (a model, else the line union). DREAMCONTEXT_BRAIN_AUTO_MERGE=0: they are held. */
  mergeNotes: boolean;
  /** Disable the pull-only dirty-tree auto-checkpoint (the on-open "don't touch my WIP" preference). */
  noCheckpoint: boolean;
  /** The home whose `~/.dreamcontext/apps/*` state the app data exchange reads and writes. */
  home: string;
  /** {@link appsPrefix}'s memo. */
  appsPrefixCache?: string | null;
  /** The holds of this branch, read again after every fetch. */
  holds: HeldFile[];
  /** Paths no checkpoint takes: the held ones, and another branch's held text still on this disk. */
  leftOut: Set<string>;
  /** Merged prose of this run by its three texts: a landing that starts again never asks twice. */
  prose: Map<string, string | null>;
  /** What was merged or held in this run, for the result's note. */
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
    mergeNotes: process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE !== '0',
    holds: [],
    leftOut: new Set(),
    prose: new Map(),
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
    const r = await d.withSyncRun(contextRoot, { kind: 'commit' }, () => commitInTree(ctx));
    return r.ok ? r.value : { action: 'locked', scrub: EMPTY_SCRUB, note: r.note };
  }

  // The brain lock comes FIRST (app-veri-ortak K5): crash recovery of app pulls runs only while
  // this process holds it, and it must run before the "merge in progress" guard (our own crashed
  // merge is aborted there, so the guard then sees a clean tree).
  const run = await d.withSyncRun(contextRoot, { kind: opts.continue ? 'sync --continue' : `sync ${opts.mode}` }, async () => {
    const recovered = d.recoverAppPullsHeld(pullCtx(ctx));
    // Under the lock and BEFORE the outbound stage: the team's files a late approval missed come
    // back, and a file of mine that differs from the team's at a just-approved path is held as two
    // versions, so the stage never sends it over the team's copy.
    const restored = ctx.mode === 'full-repo' ? d.restoreTeamFiles(pullCtx(ctx)) : [];
    let result = await guardedSync(ctx, opts);
    // A merge an older version left open does not hold the boards back (owner, 2026-11-18).
    if (opts.mode === 'auto' && !opts.continue && !opts.resume && BOARDS_TRAVEL_WHEN.has(result.action)) {
      result = await inFreshScope('boards', () => withBoards(ctx, result));
    }
    if (inStepWithRemote(opts, result)) {
      try { writeBrainLocal(projectRoot, { lastFullSyncAt: Date.now() }); } catch { /* the 24-hour sync just runs once more */ }
    }
    // After the merge settled: a LARGE app gets its warning. Neither step ever stops the sync.
    if (ctx.mode === 'full-repo') {
      const large = d.largeSharedApps(pullCtx(ctx));
      if (restored.length || large.length) result = { ...result, appData: { restored, large } };
    }
    const all = readHeld(contextRoot);
    const held = heldOn(all, branch);
    if (held.length) result = { ...result, held: held.length };
    pruneKept(contextRoot, all);
    if (!recovered.notes.length) return result;
    return { ...result, note: [result.note, ...recovered.notes].filter(Boolean).join(' ') };
  });
  return run.ok ? run.value : { action: 'locked', scrub: EMPTY_SCRUB, note: run.note };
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
      note: 'No merge in progress to continue: run `dreamcontext brain sync`.',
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
    // A code conflict an older version left in the tree. It left generated files there too (a pattern's command shim): those are settled first,
    // so a merge stuck only on them finishes by itself instead of stopping at the same place again.
    if (report.codeConflicts && report.codeConflicts.length > 0) {
      const still = settleDerivedInOpenMerge(ctx, report.codeConflicts);
      if (still.length > 0 && !isStale(report)) {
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
        const done = await finishOldMerge(ctx, opts.mode === 'pull-only' && !ctx.foreground, { now: true });
        if (!done.ok) return { action: 'already-awaiting-agent', scrub: EMPTY_SCRUB, note: done.note };
        if (done.result) return done.result;
      }
    }
    // An older version left this merge open: finished here, then the sync goes on (C12).
    // (Already committed above when only generated files held it.)
    if (d.git.hasMergeHead(gitCwd)) {
      const old = await finishOldMerge(ctx, opts.mode === 'pull-only' && !ctx.foreground);
      if (!old.ok) return { action: 'already-awaiting-agent', scrub: EMPTY_SCRUB, note: old.note };
      if (old.result) return old.result;
    }
  } else if (pending && !hasMerge) {
    // An older version's sync backed this merge out: this sync's own merge makes it again.
    writeBrainLocal(projectRoot, { pendingAgentMerge: false });
    logSync(contextRoot, 'a team merge an older version had backed out is made again');
  }

  // What an older version's waiting merge wrote for its agent goes to kept/, once no merge is open.
  if (!d.git.hasMergeHead(gitCwd)) retireReport(contextRoot);

  // Session files a crashed sync parked go back first, whatever this sync goes on to do (a pull
  // may not come for days); under the brain lock, so never another sync's live park.
  d.restoreLeftoverSessionPark(contextRoot);
  let result: SyncResult;
  if (opts.continue) result = await continueMerge(ctx);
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

/**
 * An old open merge, settled in the project folder itself ({@link finishOldMerge}): re-scrubbed and
 * committed. A merge can bring a secret with no textual conflict at all, so a blocking hit stops it
 * and nothing sensitive stays mid-merge. Null: committed.
 */
function scrubAndCommitMerge(ctx: Ctx, effectiveStrict: boolean, message: string): SyncResult | null {
  const { d, gitCwd } = ctx;
  if (d.git.hasMergeHead(gitCwd)) regenerateDerivedFiles(ctx);
  const scrub = summarizeScrub(d.scrubStagedFiles(gitCwd));
  if (isBlockingScrub(scrub, effectiveStrict || ctx.strict)) {
    d.git.abortMerge(gitCwd);
    return { action: 'blocked-scrub', scrub, note: MERGE_SCRUB_NOTE };
  }
  d.git.commit(gitCwd, message, authorFor(ctx));
  return null;
}

/** Why a push waits when no file on disk has a secret, and the way out. */
function pastSecretNote(file: string, remoteRef: string | null): string {
  const why = `Nothing was pushed: an earlier version of ${file}, in a commit not pushed yet, has something that looks like a secret. The file is clean now, but the commits would carry it.`;
  return remoteRef
    ? `${why} Make them one: git reset --soft ${remoteRef}, then git commit -m "work", and sync again.`
    : `${why} Take it out of the history before the first push (git rebase -i --root, or git commit-tree for a fresh start), and sync again.`;
}

const MERGE_SCRUB_NOTE = 'The merge result contains something that looks sensitive — review and run `dreamcontext brain sync` manually.';

/**
 * A merge about to be committed: the files dreamcontext generates from brain sources (pattern
 * shims under `.claude/commands/`) are rewritten from the MERGED sources and staged, so a side
 * the resolver took for a `derived` conflict (or a pattern both teammates changed) never lands
 * out of step with its source. full-repo only (in-tree mode syncs `_dream_context/` alone).
 * Never throws: a shim it cannot write is regenerated at the next session start.
 */
function regenerateDerivedFiles(ctx: Ctx, at: { top: string; projectRoot: string; contextRoot: string } = { top: ctx.gitCwd, projectRoot: ctx.projectRoot, contextRoot: ctx.contextRoot }): void {
  if (ctx.mode !== 'full-repo') return;
  try {
    for (const abs of ctx.d.regenerateDerived(at.projectRoot, at.contextRoot)) {
      const rel = relative(at.top, abs).replace(/\\/g, '/');
      if (rel.startsWith('..') || isAbsolute(rel)) continue;
      try { ctx.d.git.addPath(at.top, rel); } catch { rethrowBroken(); /* an untracked shim removed: nothing to stage */ }
    }
  } catch {
    rethrowBroken();
    // Left as merged; the session-start shim sync settles it.
  }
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
  setStage('fetch');
  return session.run(async (env) => {
    const exists = d.git.remoteBranchExists(gitCwd, REMOTE_NAME, ctx.branch, env);
    if (exists) d.git.fetch(gitCwd, REMOTE_NAME, ctx.branch, env);
    // The first push of this branch: what it sends is measured against everything `origin` has.
    else d.git.fetchAll(gitCwd, REMOTE_NAME, env);
    return exists;
  });
}

/** T, the remote commit of this branch as last fetched, or null (the remote has no such branch). */
const teamCommit = (ctx: Ctx): string | null => ctx.d.git.revParse(ctx.gitCwd, ctx.remoteRef);

/** Where the repo starts: held paths and the landing speak paths from there. */
const topOf = (ctx: Ctx): string => ctx.d.git.topLevel(ctx.gitCwd) ?? ctx.gitCwd;

/**
 * After every fetch and before every checkpoint (C6, C7): the holds of this branch read again
 * against T, what sleep decided is applied, and what no checkpoint may take is known.
 */
function readHolds(ctx: Ctx, team: string | null): void {
  const { d, contextRoot } = ctx;
  if (ctx.mode !== 'full-repo') return;
  const top = topOf(ctx);
  d.refreshHolds(contextRoot, top, ctx.branch, team);
  d.applyDecisions(contextRoot);
  loadHolds(ctx);
}

function loadHolds(ctx: Ctx): void {
  ctx.holds = heldOn(readHeld(ctx.contextRoot), ctx.branch);
  ctx.leftOut = new Set([...heldPaths(ctx.holds), ...ctx.d.foreignHeldPaths(ctx.contextRoot, topOf(ctx), ctx.branch)]);
}

/** The branch left the one this sync works on: nothing more is written. */
const switchedResult = (ctx: Ctx, scrub = EMPTY_SCRUB): SyncResult => ({
  action: 'noop', scrub, note: `You switched away from ${ctx.branch} while it was syncing, so the sync stopped there. Nothing of it was written here; the next sync goes on.`,
});

interface Checkpoint { stop: SyncResult | null; scrub: { blocks: ScrubHit[]; warns: ScrubHit[] }; sha: string | null }

interface CheckpointHow {
  message: string;
  /** Which hits stop this commit. */
  blocks: (scrub: { blocks: ScrubHit[]; warns: ScrubHit[] }) => boolean;
  blockedNote?: string;
}

/**
 * This Mac's edits become one commit, scrubbed; then the held gate (C6), whether or not anything
 * was dirty: a commit somebody made with a held file in it is put right before anything leaves.
 */
function checkpoint(ctx: Ctx, team: string | null, how: CheckpointHow, dirty = dirtyPaths(ctx)): Checkpoint {
  const { d, gitCwd } = ctx;
  setStage('checkpoint');
  let scrub: Checkpoint['scrub'] = EMPTY_SCRUB;
  let sha: string | null = null;
  if (dirty.length > 0) {
    stageForSync(ctx);
    scrub = summarizeScrub(d.scrubStagedFiles(gitCwd));
    if (how.blocks(scrub)) return { stop: { action: 'blocked-scrub', scrub, ...(how.blockedNote ? { note: how.blockedNote } : {}) }, scrub, sha };
    sha = d.git.commit(gitCwd, how.message, authorFor(ctx));
  }
  gateHeld(ctx, team);
  return { stop: null, scrub, sha };
}

/** A held file got a version here that the remote's branch never had: nothing of this branch is
 *  written, merged or sent until sleep joined the file. */
function branchWaits(ctx: Ctx, path: string): SyncResult {
  const secret = ctx.holds.some((h) => heldPaths([h]).includes(path) && holdsSecret(join(topOf(ctx), h.path), h.path));
  return { action: 'noop', scrub: EMPTY_SCRUB, note: `${ctx.branch} waits: ${path} is held here, and this branch got another version of it that is only on this Mac. ${secret ? 'The file holds something that looks like a secret: take that out, then the next sleep joins them.' : 'The next sleep joins them, then the sync goes on.'} Nothing is lost.` };
}

function gateHeld(ctx: Ctx, team: string | null): void {
  if (ctx.mode === 'full-repo' && ctx.d.holdOldText(ctx.contextRoot, topOf(ctx), ctx.branch, team)) loadHolds(ctx);
  if (!ctx.holds.length || ctx.holds.some((h) => h.unsure)) return;
  const fixed = ctx.d.gateBranch(topOf(ctx), ctx.branch, team, ctx.holds, authorFor(ctx));
  if (fixed) logStep('the held gate put the team\'s version back on the branch');
}

/** How often a landing may find the folder changed and start again; then such a file is held. */
const LANDING_STARTS = 3;

interface TeamTaken { result: SyncResult | null; needsTaskSync: boolean }

/**
 * Take the team's update in: merge it in the side folder, land it in one step, and start again from
 * the checkpoint when somebody edited or committed meanwhile. Every sync that brings something in
 * goes through here. `result` non-null: the caller returns it.
 */
async function takeTeam(ctx: Ctx, team: string, how: CheckpointHow, effectiveStrict: boolean): Promise<TeamTaken> {
  const { d, gitCwd } = ctx;
  let needsTaskSync = false;
  for (let start = 1; ; start++) {
    if (d.git.currentBranch(gitCwd) !== ctx.branch) return { result: switchedResult(ctx), needsTaskSync };
    if (start > 1) {
      const again = checkpoint(ctx, team, how, ctx.noCheckpoint ? [] : undefined);
      if (again.stop) return { result: again.stop, needsTaskSync };
    }
    const head = d.git.revParse(gitCwd, 'HEAD');
    if (!head || d.git.isAncestor(gitCwd, team, head)) return { result: null, needsTaskSync };
    const out = await mergeAndLand(ctx, head, team, effectiveStrict, ctx.noCheckpoint || start > LANDING_STARTS);
    needsTaskSync = needsTaskSync || out.needsTaskSync;
    if (out.result || out.landed) return { result: out.result, needsTaskSync };
    if (out.why === 'switched') return { result: switchedResult(ctx), needsTaskSync };
    // A commit after commit from somebody else at the same moment is the one thing that can go on.
    if (start > 2 * LANDING_STARTS) throw new GitSyncError('The team\'s update could not land: the branch or its files kept changing. The next sync takes it in.');
  }
}

interface MergeLanded { result: SyncResult | null; landed: boolean; why?: 'edited' | 'moved' | 'switched'; needsTaskSync: boolean }

async function mergeAndLand(ctx: Ctx, head: string, team: string, effectiveStrict: boolean, holdBusy: boolean): Promise<MergeLanded> {
  const { d, gitCwd, contextRoot } = ctx;
  const stop = (note: string): MergeLanded => ({ result: { action: 'noop', scrub: EMPTY_SCRUB, note }, landed: false, needsTaskSync: false });
  // Also where the branch would only move forward: what came in then would pass for shown to sleep.
  const unsure = ctx.holds.find((h) => h.unsure);
  if (unsure) return { result: branchWaits(ctx, unsure.path), landed: false, needsTaskSync: false };
  // The pull gates first, with nothing changed: app data that may not come in, a Super Agent's
  // record (it could start that Super on this Mac with a job a teammate wrote).
  const incomingApps = d.incomingAppData(gitCwd, contextRoot, ctx.remoteRef);
  if (incomingApps === null) return stop('Skipped the pull: could not check whether the team\'s update carries app data that may not come in. It is retried at the next sync.');
  if (incomingApps.length > 0) return stop(`${APP_DATA_PULL_NOTE} (${incomingApps.slice(0, 3).join(', ')}${incomingApps.length > 3 ? ` +${incomingApps.length - 3}` : ''})`);
  const incomingSuper = d.incomingSuperRecords(gitCwd, contextRoot, ctx.remoteRef);
  if (incomingSuper === null) return stop('Skipped the pull: could not check whether the team\'s update carries a Super Agent record. It is retried at the next sync.');
  if (incomingSuper.length > 0) return stop(SUPER_RECORD_PULL_NOTE);

  // Nothing of mine to merge: the branch simply moves to the team's commit. No new commit, so two
  // idle clones end on the same one and stay there. A team commit that carries a session file (an
  // old install) is merged instead, without it.
  let made: SideMade = { target: team, holds: [], parks: [], needsTaskSync: false };
  if (!d.git.isAncestor(gitCwd, head, team) || d.carriesMachineLocal(gitCwd, contextRoot, team)) {
    const out = await mergeInSide(ctx, head, team, effectiveStrict);
    if ('blocked' in out) return { result: out.blocked, landed: false, needsTaskSync: false };
    made = out;
  }
  const needsTaskSync = made.needsTaskSync;

  // Right before the landing (app-veri-ortak K7): pull records, the running backends stopped, a
  // backup, the park; and in `finally` the finish, which applies the plan or puts the park back.
  setStage('app data');
  const pc = pullCtx(ctx);
  const serverOpts = { cwd: ctx.projectRoot, home: ctx.home };
  const prep = await d.prepareAppPull(pc, ctx.remoteRef, {
    // Each may take minutes without one git call: the lock says so, or it would read as stuck.
    pause: (slug) => { extendLease(`pausing ${slug}`, APP_STEP_LIMIT_MS); return d.pauseForSync(slug, serverOpts); },
    resume: (slug) => { extendLease(`resuming ${slug}`, APP_STEP_LIMIT_MS); return d.resumeAfterSync(slug, serverOpts); },
    backup: (...a) => { extendLease('app backup', APP_STEP_LIMIT_MS); return d.backupAppData(...a); },
  });
  if (!prep.ok) return stop(prep.note);
  try {
    // B1-2: an incoming NEW agent file landing where this Mac holds an untracked one of the same
    // name parks mine first.
    const guard = d.guardPullCollisions(gitCwd, contextRoot, ctx.remoteRef);
    if (!guard.ok) return stop(guard.note);
    const landed = d.landMerge({
      gitCwd, contextRoot, branch: ctx.branch, head, target: made.target, team, holds: made.holds,
      keptOut: heldSecretPaths(contextRoot), holdBusy, home: ctx.home, message: MERGE_COMMIT_MESSAGE, author: authorFor(ctx),
    });
    if (!landed.landed) return { result: null, landed: false, why: landed.why, needsTaskSync };
    for (const x of made.parks) parkConflictCopy(contextRoot, x.path, x.content, team);
    if (prep.hashes.length) d.settleAppPulls(pc, prep.hashes);
    loadHolds(ctx);
    if (made.note) ctx.autoNote = made.note;
    return { result: null, landed: true, needsTaskSync };
  } finally {
    if (prep.hashes.length) {
      const fin = d.finishAppPulls(pc, prep.hashes);
      for (const slug of prep.paused) {
        if (fin.finished.includes(slug)) await d.resumeAfterSync(slug, serverOpts).catch(() => false);
      }
    }
  }
}

interface SideMade { target: string; holds: NewHold[]; parks: { path: string; content: string }[]; needsTaskSync: boolean; note?: string }

/**
 * The merge itself (C3), in the side folder: the resolvers, the notes, and what is still unmerged
 * held; then the scrub and the merge commit. The project's folder is not touched. A name neither
 * side has (a rename or a folder in the way) makes it once more without rename detection.
 */
async function mergeInSide(ctx: Ctx, head: string, team: string, effectiveStrict: boolean): Promise<SideMade | { blocked: SyncResult }> {
  const { d, gitCwd, contextRoot } = ctx;
  setStage('merge');
  // The line that keeps git from text-merging app data is in place before any merge.
  if (ensureAppsMergeAttributes(gitCwd, contextRoot) === 'failed') {
    return { blocked: { action: 'noop', scrub: EMPTY_SCRUB, note: 'Skipped the pull: the line that keeps git from text-merging app data could not be written to .git/info/attributes. It is retried at the next sync.' } };
  }
  const prefix = appsPrefix(ctx);
  const apps = prefix === null ? null : `${prefix}apps/`;
  for (const noRenames of [false, true]) {
    const side = d.openSide(gitCwd, contextRoot, head);
    try {
      try {
        d.git.attemptMerge(side.dir, team, { noFf: true, noRenames });
      } catch (err) {
        // A repo created on GitHub WITH a README/gitignore shares no ancestry with the local
        // brain. Merging unrelated histories is never safe under the S6 trust model.
        if (err instanceof Error && /unrelated histories/i.test(err.message)) {
          throw new GitSyncError(
            'The brain and its remote have unrelated histories — the remote already contains content that did not come from this brain (e.g. a README added when the repo was created). Attach an EMPTY repo or an existing brain repo, or reconcile the histories manually.',
          );
        }
        throw err;
      }
      d.dropMachineLocal(side);
      d.takeTeamEntries(side, team, heldPaths(ctx.holds));
      const parks: SideMade['parks'] = [];
      const conflicts = d.git.listConflictedFiles(side.dir);
      let resolved: string[] = [];
      let note: string | undefined;
      if (conflicts.length > 0) {
        const r = d.resolveConflicts(side.dir, conflicts, {
          fullRepo: ctx.mode === 'full-repo',
          // App data first, before prose: the team's copy into index and disk (K5 `app-data` lane).
          ...(apps !== null ? { appsPrefix: apps } : {}),
          contextRoot, login: currentLogin(), remoteSha: team,
          park: (path, content) => { parks.push({ path, content }); },
        });
        resolved = r.resolved;
        note = await mergeNotes(ctx, side, r.deferredToAgent);
      }
      const rest = d.settleUnmerged(side, head, team, { noRenames, appsPrefix: apps });
      if (rest.again) continue;
      setStage('merge');
      regenerateDerivedFiles(ctx, { top: side.dir, projectRoot: side.projectRoot, contextRoot: side.contextRoot });
      const scrub = summarizeScrub(d.scrubStagedFiles(side.dir));
      if (isBlockingScrub(scrub, effectiveStrict || ctx.strict)) return { blocked: { action: 'blocked-scrub', scrub, note: MERGE_SCRUB_NOTE } };
      const target = d.git.commit(side.dir, note ? AUTO_MERGE_COMMIT_MESSAGE : MERGE_COMMIT_MESSAGE, authorFor(ctx));
      if (!target) throw new GitSyncError('The team merge could not be committed.');
      const wrong = d.heldDiff(side.dir, target, ctx.holds);
      if (wrong.length) throw new GitSyncError(`The team merge does not carry the team's version of ${wrong[0]}, which is held here.`);
      return { target, holds: rest.holds, parks, needsTaskSync: computeNeedsTaskSync(ctx.config, resolved), ...(note ? { note } : {}) };
    } finally {
      d.closeSide(side);
    }
  }
  throw new GitSyncError('The team merge could not be settled.');
}

/** The whole merge of notes (model calls) in one sync, starting again included; past it the line
 *  union merges what is left. */
export const AUTO_MERGE_BUDGET_MS = 4 * 60 * 1000;

/** One note both sides changed, merged once per run; null: neither merge could write it. */
async function mergeOneNote(ctx: Ctx, path: string, sides: { base: string; ours: string; theirs: string }): Promise<string | null> {
  const key = [path, sides.base, sides.ours, sides.theirs].join('\0');
  const had = ctx.prose.get(key);
  if (had !== undefined) return had;
  const m = await ctx.d.mergeProse({ path, ...sides }, { deadlineAt: (ctx.autoDeadline ??= Date.now() + AUTO_MERGE_BUDGET_MS) });
  ctx.prose.set(key, m?.content ?? null);
  return m?.content ?? null;
}

/**
 * The notes the resolvers left (the same section changed on both sides): merged in the side folder,
 * both originals kept for 30 days. One that cannot be stays unmerged and is held. Returns the note
 * for the result.
 */
async function mergeNotes(ctx: Ctx, side: Side, left: { path: string; class: Parameters<typeof autoMergeable>[1] }[]): Promise<string | undefined> {
  if (!ctx.mergeNotes) return undefined;
  const merged: string[] = [];
  for (const x of left) {
    if (!autoMergeable(x.path, x.class)) continue;
    const sides = ctx.d.git.readOursTheirsBase(side.dir, x.path);
    if (sides.ours === '' || sides.theirs === '') continue; // deleted on one side: sleep's
    setStage('notes');
    const content = await mergeOneNote(ctx, x.path, sides);
    if (content === null) continue;
    for (const [label, text] of [['mine', sides.ours], ['team', sides.theirs]] as const) keepBytes(ctx.contextRoot, x.path, label, Buffer.from(text, 'utf-8'));
    writeFileSync(join(side.dir, x.path), content, 'utf-8');
    ctx.d.git.addPath(side.dir, x.path);
    merged.push(x.path);
  }
  return mergedNote(merged);
}

function mergedNote(merged: string[]): string | undefined {
  const n = merged.length;
  return n === 0 ? undefined : `Merged ${n} note${n === 1 ? '' : 's'} a teammate also changed (${merged.slice(0, 3).join(', ')}${n > 3 ? ` +${n - 3}` : ''}). Nothing either side wrote was dropped.`;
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
    rethrowBroken();
    return codePaths;
  }
}

type OldMergeOutcome = { ok: true; result: SyncResult | null } | { ok: false; note: string };

/**
 * An open merge is somebody's live work for this long; a sync finishes only one older than this
 * (the stuck ones older versions left are days old).
 */
export const STALE_OPEN_MERGE_MS = 12 * 60 * 60 * 1000;

const isStale = (report: { startedAt?: number }): boolean => Date.now() - (report.startedAt ?? 0) >= STALE_OPEN_MERGE_MS;

/** git writes a conflicted file just before the report: one changed a minute later was written into. */
function editedSince(abs: string, startedAt: number): boolean {
  try { return statSync(abs).mtimeMs > startedAt + 60_000; } catch { return false; }
}

/**
 * Finish a merge an OLDER version left open in the project folder (C12), whatever it waits on: a
 * file somebody settled by hand (no markers left, different from my side) is kept as written, the
 * resolvers and the note merge take what they can, and the rest is held. My side of a held file is
 * written from the index first, so "mine" is never a text with markers; a marked file somebody
 * wrote into goes to `kept/` before that. Then the usual scrub and commit. `ok: false` leaves the
 * merge as it was: one opened less than {@link STALE_OPEN_MERGE_MS} ago (`now` unset) may be in
 * somebody's hands.
 */
async function finishOldMerge(ctx: Ctx, effectiveStrict: boolean, o: { now?: boolean } = {}): Promise<OldMergeOutcome> {
  const { d, gitCwd, contextRoot, projectRoot } = ctx;
  const waitNote = 'run /dream-sync in this project to finish the team merge.';
  const report = readConflictReport(contextRoot);
  if (!report) return { ok: false, note: `A team merge waits and its report is gone: ${waitNote}` };
  if (!o.now && !isStale(report)) return { ok: false, note: `A team merge was opened here recently and may be in hand: ${waitNote}` };
  setStage('old merge');
  const top = topOf(ctx);
  const startedAt = report.startedAt ?? 0;
  const read = (rel: string): string | null => { try { return readFileSync(join(top, rel), 'utf-8'); } catch { return null; } };
  const team = d.git.mergeHeadSha(gitCwd);
  const head = d.git.revParse(gitCwd, 'HEAD');
  if (!team || !head) return { ok: false, note: `git does not name the open team merge: ${waitNote}` };

  // Settled by hand: kept as written.
  const open: string[] = [];
  for (const rel of d.git.listConflictedFiles(gitCwd)) {
    const seen = read(rel);
    if (seen !== null && !seen.includes('\0') && !hasConflictMarkers(seen) && seen !== d.git.readOursTheirsBase(gitCwd, rel).ours) {
      d.git.addPath(top, rel);
      logStep(`old merge: ${rel} kept as it was settled by hand`);
    } else open.push(rel);
  }

  // The notes: every merge first, nothing written until all are made.
  const classOf = new Map(report.deferred.map((x) => [x.path, x.class] as const));
  const plan: { rel: string; seen: string | null; content: string }[] = [];
  const rest: string[] = [];
  for (const rel of open) {
    const cls = classOf.get(rel);
    const seen = read(rel);
    if (d.git.readOursTheirsBase(gitCwd, rel).notText || (seen !== null && git.decodeText(readFileSync(join(top, rel))) === null)) { rest.push(rel); continue; }
    if (!ctx.mergeNotes || cls === undefined || !autoMergeable(rel, cls)) { rest.push(rel); continue; }
    // Written into since the merge opened: git's stages no longer hold all of it, so the file
    // itself is kept, both marked sides and every later line.
    if (!o.now && seen !== null && editedSince(join(top, rel), startedAt)) {
      const kept = keepBothMarkedSides(seen);
      if (validMarkdown(kept)) plan.push({ rel, seen, content: kept }); else rest.push(rel);
      continue;
    }
    const sides = d.git.readOursTheirsBase(gitCwd, rel);
    const content = sides.ours === '' || sides.theirs === '' ? null : await mergeOneNote(ctx, rel, sides);
    if (content === null) rest.push(rel); else plan.push({ rel, seen, content });
  }
  // A file someone changed while the merges ran is theirs: nothing is written.
  if (plan.some((x) => read(x.rel) !== x.seen)) return { ok: false, note: `A note of the team merge changed while it was being merged: ${waitNote}` };
  for (const x of plan) {
    const sides = d.git.readOursTheirsBase(gitCwd, x.rel);
    for (const [label, text] of [['mine', sides.ours], ['team', sides.theirs]] as const) keepBytes(contextRoot, x.rel, label, Buffer.from(text, 'utf-8'));
    writeFileSync(join(top, x.rel), x.content, 'utf-8');
    d.git.addPath(top, x.rel);
  }

  // What this version's resolvers settle by themselves, then the holds.
  const prefix = appsPrefix(ctx);
  const apps = prefix === null ? null : `${prefix}apps/`;
  const edited = new Set(rest.filter((rel) => editedSince(join(top, rel), startedAt)));
  for (const rel of edited) keepBytes(contextRoot, rel, 'marked', readFileSync(join(top, rel)));
  if (rest.length) {
    d.resolveConflicts(gitCwd, rest, { fullRepo: ctx.mode === 'full-repo', ...(apps !== null ? { appsPrefix: apps } : {}), contextRoot, login: currentLogin(), remoteSha: team });
    d.settleUnmerged({ dir: top }, head, team, {
      noRenames: true, appsPrefix: apps,
      first: (holds) => {
        for (const h of holds) writeMine(top, head, h);
        makeHolds(contextRoot, top, ctx.branch, team, holds);
        if (holds.length) logStep(`old merge: ${holds.length} file${holds.length === 1 ? '' : 's'} held for the next sleep`);
      },
    });
  }
  const blocked = scrubAndCommitMerge(ctx, effectiveStrict, plan.length ? AUTO_MERGE_COMMIT_MESSAGE : MERGE_COMMIT_MESSAGE);
  if (blocked) return { ok: true, result: blocked };
  logStep('old merge: committed');
  retireReport(contextRoot);
  writeBrainLocal(projectRoot, { pendingAgentMerge: false });
  // The merge is committed: its app pulls finish now, as `--continue` does.
  const fin = d.finishAppPulls(pullCtx(ctx));
  for (const slug of fin.finished) await d.resumeAfterSync(slug, { cwd: ctx.projectRoot, home: ctx.home }).catch(() => false);
  ctx.autoNote = mergedNote(plan.map((x) => x.rel));
  loadHolds(ctx);
  return { ok: true, result: null };
}

/**
 * My side of one held file on the disk again, under my own name, as it was before that merge. The
 * index still says "unmerged": a kill here leaves the merge open, never my text over the team's.
 */
function writeMine(top: string, head: string, h: NewHold): void {
  if (h.newPath && h.newPath !== h.path) rmSync(join(top, h.newPath), { force: true });
  const mine = treeEntries(top, head, [h.path]).get(h.path) ?? null;
  if (mine?.mode === '160000') return;
  if (mine) putFile(top, h.path, entryContent(top, h.path, mine)); else rmSync(join(top, h.path), { force: true });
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

  // This sync's gates, over the very commit the door is about to send. One that cannot answer holds it.
  const appDataHeld = (what: git.Unsent): SyncResult | null => {
    let hit: string | null;
    try { hit = d.appDataInPushRange(gitCwd, ctx.contextRoot, what, { home: ctx.home }); } catch { hit = 'unknown'; }
    return hit ? { action: 'app-data-held', scrub, note: `${APP_DATA_HELD_NOTE} (${hit === 'unknown' ? 'git could not answer' : hit})` } : null;
  };
  // The same for a Super or session file in a commit made outside the sync (2026-11-07).
  // Repaired once when the unpushed commits are the brain's own: they become one without those
  // files (an old install's checkpoints would otherwise hold every sync). Code commits are never
  // squashed: the push waits for the owner.
  let repaired = false;
  const sessionFilesHeld = (what: git.Unsent): SyncResult | 'again' | null => {
    let hit: string | null;
    try {
      hit = d.machineLocalInPushRange(gitCwd, ctx.contextRoot, what);
      if (hit && !repaired) {
        repaired = true;
        if (d.dropMachineLocalFromPushRange(gitCwd, ctx.contextRoot, what.team, authorFor(ctx))) return 'again';
      }
    } catch { hit = 'unknown'; }
    return hit ? { action: 'session-files-held', scrub, note: SESSION_FILES_HELD_NOTE } : null;
  };
  // The held gate, strict: at every held path exactly what the team has (C6).
  const heldGate = (what: git.Unsent): SyncResult | null => {
    // Asked again now: somebody may have merged by hand since this sync read the holds.
    if (ctx.holds.length) { d.recheckHolds(ctx.contextRoot, topOf(ctx), ctx.branch); loadHolds(ctx); }
    const unsure = ctx.holds.find((h) => h.unsure);
    if (unsure) return branchWaits(ctx, unsure.path);
    const wrong = ctx.holds.length ? d.heldDiff(topOf(ctx), what.tip, ctx.holds) : [];
    if (wrong.length) throw new GitSyncError(`Nothing was pushed: ${wrong[0]} was committed here while the team's version of it waits for the next sleep. The next sync puts it right.`);
    return null;
  };
  let heldNow = false;
  const proven = (what: git.Unsent): SyncResult | 'again' | null => {
    if (ctx.mode !== 'full-repo') return null;
    const news = d.unproven(ctx.contextRoot, topOf(ctx), ctx.branch, what.team, what.tip);
    if (!news.length) return null;
    if (heldNow) throw new GitSyncError(`Nothing was pushed: the team's version of ${news[0]!.path} is not known to have been seen here. The next sync looks at it again.`);
    heldNow = true;
    d.holdUnproven(ctx.contextRoot, topOf(ctx), ctx.branch, what.team, news);
    loadHolds(ctx);
    gateHeld(ctx, what.team);
    return 'again';
  };
  let joined = false;
  const secretFound = (range: { blocks: ScrubHit[]; warns: ScrubHit[] }, what: git.Unsent): SyncResult | 'again' => {
    const stop: SyncResult = { action: 'blocked-scrub', scrub: range };
    const now = { blocks: range.blocks.filter((h) => !h.past), warns: range.warns.filter((h) => !h.past) };
    if (isBlockingScrub(now, ctx.strict)) return stop;
    // Only an earlier version has it: no file is wrong any more, the commits are. One of a file
    // still held stops the push (C6); once sleep settled it, it is a file like any other.
    const stillHeld = [...range.blocks, ...range.warns].some((h) => h.past && heldPaths(ctx.holds).includes(h.file));
    if (!stillHeld && !joined && d.joinPushRange(gitCwd, ctx.contextRoot, what.team, what.tip, authorFor(ctx))) {
      joined = true;
      logStep('an earlier version with a secret in it was left out: the unpushed commits became one');
      return 'again';
    }
    return { ...stop, note: pastSecretNote((range.blocks.find((h) => h.past) ?? range.warns.find((h) => h.past))?.file ?? 'a file', what.team ? ctx.remoteRef : null) };
  };

  /** True: the remote has it. 'moved': this was not computed on what the remote has now. 'refused': not a fast-forward. */
  const pushOnce = async (): Promise<true | 'moved' | 'refused' | SyncResult> => {
    for (;;) {
      if (d.git.currentBranch(gitCwd) !== ctx.branch) return switchedResult(ctx, scrub);
      const out = await sendCommit<SyncResult | 'again'>({
        cwd: gitCwd, remote: REMOTE_NAME, branch: ctx.branch, network: (fn) => s.run(async (env) => fn(env)),
        onto: teamCommit(ctx),
        commit: () => d.git.revParse(gitCwd, 'HEAD'),
        proven,
        gate: (what) => appDataHeld(what) ?? sessionFilesHeld(what) ?? heldGate(what),
        blocks: (range) => isBlockingScrub(range, ctx.strict),
        found: secretFound,
        sending: () => setStage('push'),
        io: { remoteHas: d.git.remoteHas, push: d.git.push, scrubCommitRange: d.scrubCommitRange },
      });
      if (out.state === 'nothing') return { action: 'noop', scrub };
      if (out.state === 'moved') return 'moved';
      if (out.state === 'stopped') { if (out.stop === 'again') continue; return out.stop; }
      if (out.state === 'sent') {
        if (out.scrub.blocks.length > 0 || out.scrub.warns.length > 0) scrub = out.scrub;
        return true;
      }
      rethrowBroken();
      // A rejection is presumed non-fast-forward, except the host's per-file size refusal: no merge
      // fixes that, so it ends the sync with the file and the way out (never "non-fast-forward twice").
      const big = hostFileSizeRefusal(`${out.error?.message ?? ''}\n${out.error?.stderr ?? ''}`);
      if (big !== null) throw new GitSyncError(hostFileSizeNote(big, ctx.remoteRef), out.error?.stderr);
      return 'refused';
    }
  };
  let needsTaskSync = false;
  // `--push-only` and `--continue` come without a fetch, so they read the remote first: what is held
  // and what is sent are judged by what it has now. The others do it when the remote moved, or
  // refused the push (presumed non-FF): fetch → merge → once more.
  let last: 'moved' | 'refused' | null = session ? null : 'moved';
  for (let round = 0; ; round++) {
    if (last !== null) {
      const team = await fetchRemoteIfExists(ctx, s) ? teamCommit(ctx) : null;
      // Non-FF only makes sense when the remote branch exists: an EMPTY remote that refused a push
      // did it for some other reason (auth, protection, network).
      if (!team && last === 'refused') throw new GitSyncError('Push to the empty brain remote failed — check the token has Contents read/write on that repo and the remote URL is correct.');
      readHolds(ctx, team);
      gateHeld(ctx, team);
      if (team) {
        const taken = await takeTeam(ctx, team, syncCheckpoint(ctx), false);
        if (taken.result) return taken.result;
        needsTaskSync = needsTaskSync || taken.needsTaskSync;
      }
    }
    const out = await pushOnce();
    if (out === true) {
      d.afterAppDataPush(pullCtx(ctx));
      return { action: 'pushed', scrub, pushed: true, ...(needsTaskSync ? { needsTaskSync } : {}) };
    }
    if (typeof out === 'object') return out;
    if (round === 1) throw new GitSyncError('Push rejected (non-fast-forward) twice — the remote is still ahead after a merge + one retry. Run `dreamcontext brain sync` again or resolve manually.');
    last = out;
  }
}

/** The checkpoint of a sync that pushes: only a real secret stops it (and every hit under --strict). */
const syncCheckpoint = (ctx: Ctx): CheckpointHow => ({ message: syncCommitMessage(ctx), blocks: (scrub) => isBlockingScrub(scrub, ctx.strict) });

// ─── auto (full-repo: fetch → merge → commit → push) ────────────────────────

async function autoSync(ctx: Ctx): Promise<SyncResult> {
  const { d, gitCwd } = ctx;
  const session = resolveTokenSession(ctx);
  if (!session) return { action: 'no-remote', scrub: EMPTY_SCRUB, note: NO_TOKEN_NOTE };

  // Empty remote (freshly attached, zero commits): nothing to fetch/merge —
  // fall through to the commit+push half, which bootstraps `main` (`commit` on an unborn HEAD
  // creates the root commit).
  const remoteExists = await fetchRemoteIfExists(ctx, session);
  const team = remoteExists ? teamCommit(ctx) : null;
  readHolds(ctx, team);

  const cp = checkpoint(ctx, team, syncCheckpoint(ctx));
  if (cp.stop) return cp.stop;
  let scrub = cp.scrub;

  const aheadCount = remoteExists ? d.git.revListCount(gitCwd, `HEAD..${ctx.remoteRef}`) : 0;
  // Commits we have that the remote does NOT: this checkpoint, or locally-committed work never
  // pushed. Without this the next sync would noop and silently strand those commits.
  const localAhead = remoteExists ? d.git.revListCount(gitCwd, `${ctx.remoteRef}..HEAD`) : 0;
  // Empty remote + existing local commits (e.g. attach right after a detach): the branch still has
  // to be born.
  if (aheadCount === 0 && localAhead === 0 && (remoteExists || !d.git.currentSha(gitCwd))) return { action: 'noop', scrub };

  let needsTaskSync = false;
  if (aheadCount > 0 && team) {
    const taken = await takeTeam(ctx, team, syncCheckpoint(ctx), false);
    if (taken.result) return { ...taken.result, scrub: taken.result.action === 'blocked-scrub' ? taken.result.scrub : scrub };
    needsTaskSync = taken.needsTaskSync;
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
  const team = teamCommit(ctx);
  readHolds(ctx, team);

  const beforeSha = d.git.currentSha(gitCwd);
  const aheadCount = d.git.revListCount(gitCwd, `HEAD..${ctx.remoteRef}`);
  if (aheadCount === 0 || !team) return { action: 'noop', scrub: EMPTY_SCRUB };

  const dirty = dirtyPaths(ctx);
  // Auto-checkpoint disabled (the on-open "don't touch my WIP" preference): skip
  // the pull entirely rather than auto-commit uncommitted work. Nothing is lost —
  // the manual sidebar sync (which always checkpoints) is one click away.
  if (dirty.length > 0 && ctx.noCheckpoint) {
    return {
      action: 'noop',
      scrub: EMPTY_SCRUB,
      note: 'You have uncommitted local edits and auto-checkpoint-on-open is off — skipped the pull so your WIP is untouched. Sync from the sidebar when ready.',
    };
  }
  // The auto-checkpoint commit is deliberately identifiable (its own message)
  // and trivially undoable (`git reset --soft <sha>^`) — surfaced via checkpointSha.
  const how: CheckpointHow = {
    message: autoCheckpointMessage(ctx),
    // Headless (background session-start pull, `foreground` unset) has no human
    // eye, so it stays effective-strict — ANY hit (even WARN) blocks. Foreground
    // callers (the dashboard's auto-open pull + manual button) have a human
    // present, so only real secrets (BLOCK) stop them; absolute-path WARNs —
    // common across a whole code repo in `full-repo` mode — stay non-blocking.
    blocks: (scrub) => scrub.blocks.length > 0 || (!ctx.foreground && strictWarns(scrub.warns).length > 0),
    blockedNote: 'Your local edits contain something that looks sensitive — review and run sync manually.',
  };
  const cp = checkpoint(ctx, team, how, dirty);
  if (cp.stop) return cp.stop;
  const scrub = cp.scrub;
  const checkpointSha = cp.sha ?? undefined;

  const taken = await takeTeam(ctx, team, how, !ctx.foreground);
  if (taken.result) return { ...taken.result, scrub: taken.result.action === 'blocked-scrub' ? taken.result.scrub : scrub };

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
    needsTaskSync: taken.needsTaskSync,
  });

  return { action: 'pulled', scrub, pulledUpdates, needsTaskSync: taken.needsTaskSync, checkpointed: !!checkpointSha, checkpointSha };
}

// ─── push-only ───────────────────────────────────────────────────────────────

async function pushOnlySync(ctx: Ctx): Promise<SyncResult> {
  const team = teamCommit(ctx);
  readHolds(ctx, team);
  const cp = checkpoint(ctx, team, syncCheckpoint(ctx));
  if (cp.stop) return cp.stop;
  return pushWithRetry(ctx, cp.scrub);
}

// ─── --continue: commit an IN-PROGRESS merge (guard clause 2's sole path) ──

async function continueMerge(ctx: Ctx): Promise<SyncResult> {
  const { d, gitCwd, contextRoot, projectRoot } = ctx;
  setStage('continue');
  loadHolds(ctx);
  regenerateDerivedFiles(ctx);
  stageForSync(ctx);
  const hits = d.scrubStagedFiles(gitCwd);
  const scrub = summarizeScrub(hits);
  if (isBlockingScrub(scrub, ctx.strict)) return { action: 'blocked-scrub', scrub };

  d.git.commit(gitCwd, AGENT_MERGE_COMMIT_MESSAGE, authorFor(ctx));
  gateHeld(ctx, teamCommit(ctx));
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
