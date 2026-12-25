import { reportGitHubAuthOutcome } from '../../lib/git-sync/auth-store.js';
import { githubErrorPayload } from '../../lib/git-sync/failure.js';
import { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readdirSync, statSync, createReadStream, readFileSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { parseJsonBody, sendJson, sendError } from '../middleware.js';
import { discoverVaultsAsync } from '../../lib/vault-discovery.js';
import {
  addVault,
  vaultAtPath,
  listVaults,
  removeVault,
  resolveVaultContextRoot,
  touchVault,
  VaultError,
  type Vault,
} from '../../lib/vaults.js';
import {
  listConnections,
  addConnection,
  removeConnection,
  type ConnectionDirection,
} from '../../lib/connections.js';
import { claudeAwarePath } from '../../lib/claude-path.js';
import { readSetupConfig, updateSetupConfig } from '../../lib/setup-config.js';
import { findVaultLogo, vaultLogoCandidates } from '../../lib/vault-logo.js';
import { sniffImageType, EXT_BY_IMAGE_TYPE } from '../../lib/image-sniff.js';
import { dreamcontextVersion } from '../../lib/manifest.js';
import { compareVersions } from '../../lib/version-check.js';
import { ensureCliInstalled, type EnsureCliResult } from '../../lib/ensure-cli.js';
import { probeFolder, findGitDir } from '../../lib/onboarding/folder.js';
import { cliInstallDeferred, isFixActive } from '../../lib/onboarding/readiness.js';
import { recordPendingGitInit } from '../../lib/onboarding/pending-git.js';
import type { FixId } from '../../lib/onboarding/types.js';
import {
  PLATFORM_CATALOG,
  DEFAULT_PLATFORMS,
  normalizePlatforms,
  ensurePlatformSelection,
  type PlatformId,
} from '../../lib/platforms.js';
import { detectInstalledPlatforms } from '../../lib/catalog.js';
import { insertToJsonArray } from '../../lib/json-file.js';
import { resolveAuthors } from '../../lib/people-resolve.js';
import { today } from '../../lib/id.js';
import { randomUUID } from 'node:crypto';
import { isDesktop } from '../desktop.js';
import { isPhoneSocket, macExposedVaults } from '../phone-origin.js';
import { SUPER_AGENT_DEFAULT } from '../../lib/model-facts.js';
import {
  listGitHubRepos,
  cloneGitHubRepo,
  planGitHubClone,
  resolveLauncherGitHubToken,
  registeredOriginKeys,
  foldCloneProgress,
  cloneFailReason,
  freeBytesAt,
  cloneNeedsBytes,
  BIG_REPO_KB,
  type CloneFailReason,
  type CloneGitHubRepoResult,
  type ClonePlan,
  type CloneProgress,
} from '../../lib/git-sync/github-browse.js';
import { CloneError } from '../../lib/git-sync/git.js';
import { clearPending, hadFiles, recordRegistration } from '../../lib/first-read.js';
import { defaultParent as projectsParent, ensureParentDir as ensureProjectParent, ParentDirError } from '../../lib/project-parent.js';
import { hasOwnerKey } from '../owner-key.js';
import { GitSyncError, gitAvailable, initRepo } from '../../lib/git-sync/git.js';
import { sanitizeModel, sanitizeEffort } from './agent-spawn-shared.js';
import { ApiError } from '../../lib/task-backend/api-adapter.js';
import { readSleepState } from '../../cli/commands/sleep.js';
import { SLEEP_ROSTER_CLAUSE } from '../../lib/sleep-prompt.js';
import { SLEEP_ROSTER_CLAUSE as SLEEP_ROSTER_CLAUSE_V1 } from '../../lib/memory-v1/sleep-prompt.js';
import { isMemoryV2 } from '../../lib/memory-version.js';
import { defaultAppUpdateSpawner, fetchLatestRelease, readAppManifest, readBundleVersion, resolveUpdateRelease, versionFromTag } from '../../cli/commands/app.js';
import { installInFlight, readAppUpdateCheck, writeAppUpdateCheck, type AppUpdateCheck } from '../../lib/app-update-check.js';
import { betaFeaturesOn, effectiveUpdateChannel, hasUpdateChannelRecord, isUpdateChannel, readUpdateChannel, setUpdateChannel } from '../../lib/update-channel.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { requireLocalDesktop, requireOwnerWindow } from './agent-spawn-shared.js';
import { getUpgradeRun, startUpgradeRun } from '../upgrade-job.js';
import { acquireProjectUpdatesLock, readProjectUpdatesRecord, releaseProjectUpdatesLock, type ProjectIssue, type ProjectUpdatesRecord } from '../../lib/project-catch-up.js';
import { readSelfUpdateRecord, selfUpdateDisabledBy, selfUpdateLogPath, selfUpdateMarkerOff, setSelfUpdateEnabled } from '../../lib/self-update.js';
import {
  consolidationDepth,
  inspectSleepLock,
  isDestructiveAllowed,
  type ConsolidationDepth,
} from '../../lib/sleep-consolidation.js';
import { appendEcoPlusHistory } from '../../lib/context-watch.js';
import { coerceThreadsPlace, type ThreadsPlace } from '../../lib/threads/place.js';

const execFileAsync = promisify(execFile);

/**
 * In-memory state of a background Claude run, keyed by run id. Started by the
 * Sleep consolidation route, which returns the id; the caller polls for state and
 * output. Purely ephemeral — lost on server restart.
 */
interface CaptureRun {
  state: 'running' | 'done' | 'error';
  /** User-facing: Claude's stdout response (live), or an error detail on failure. */
  output: string;
  /** Captured separately; surfaced only if the run fails (keeps the response clean). */
  stderr: string;
  startedAt: number;
  endedAt?: number;
}
const captureRuns = new Map<string, CaptureRun>();
const CAPTURE_RUN_TTL_MS = 10 * 60 * 1000; // forget a run 10 min after it ends
const CAPTURE_RUNS_MAX = 50;

/** Drop finished runs older than the TTL and cap the map size (oldest-first). */
function pruneCaptureRuns(): void {
  const now = Date.now();
  for (const [id, run] of captureRuns) {
    if (run.endedAt && now - run.endedAt > CAPTURE_RUN_TTL_MS) captureRuns.delete(id);
  }
  while (captureRuns.size > CAPTURE_RUNS_MAX) {
    const oldest = captureRuns.keys().next().value;
    if (oldest === undefined) break;
    captureRuns.delete(oldest);
  }
}

/**
 * Vault path → capture id of the Sleep consolidation currently running for that
 * vault. A consolidation is mutually exclusive per vault (it rewrites the shared
 * .sleep.json + core files); this in-process guard rejects a second desktop
 * Sleep BEFORE its agent has had a chance to stamp the .sleep.json lock — the
 * window two rapid clicks would otherwise race through. Cleared when the child
 * exits. (The .sleep.json lock itself is the cross-process backstop for
 * session-driven / CLI sleeps.)
 */
const sleepJobsInFlight = new Map<string, string>();

/**
 * GET /api/launcher/discover?root=<absPath> — find every dreamcontext project
 * under an absolute root and flag which are already registered (P1.1).
 *
 * Read-only and vault-agnostic (works in launcher mode). `root` must be an
 * absolute path that exists; anything else is a 400. Each result carries its
 * absolute project `path`, derived `name` (basename), and `registered` flag.
 */
export async function handleLauncherDiscover(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const root = url.searchParams.get('root');

  if (!root || !isAbsolute(root)) {
    sendError(res, 400, 'invalid_root', 'root must be an absolute path.');
    return;
  }
  const resolvedRoot = resolve(root);
  if (!existsSync(resolvedRoot)) {
    sendError(res, 400, 'invalid_root', `Path does not exist: ${resolvedRoot}`);
    return;
  }

  const registeredPaths = new Set(listVaults().map((v) => resolve(v.path)));
  const discovered = await discoverVaultsAsync(resolvedRoot);
  const projects = discovered.map((path) => ({
    name: basename(path),
    path,
    registered: registeredPaths.has(resolve(path)),
  }));

  sendJson(res, 200, { projects });
}

/**
 * The three registration doors (register, scaffold, clone) also write the one-time first-run
 * marker, so only the app's own window may call them: the owner window AND the shell's key (a
 * no-Origin local `curl` passes the window check, never the key). Sends the 403.
 */
function requireOwnerRegistration(req: IncomingMessage, res: ServerResponse): boolean {
  if (!requireOwnerWindow(req, res)) return false;
  if (!hasOwnerKey(req)) {
    sendError(res, 403, 'owner_page_only', 'Only this app\'s own window can add a project.');
    return false;
  }
  return true;
}

/**
 * POST /api/launcher/register — register a project directory as a vault (P1.2).
 *
 * Mutation; protected by the existing cross-site-Origin CSRF guard. STRICT-PICK:
 * only `name` and `path` are read off the body BY NAME — the body is never
 * spread. `addVault` validates the path exists and contains `_dream_context/`;
 * any rejection maps to 400. On success returns the updated vault list.
 */
export async function handleLauncherRegister(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  if (!requireOwnerRegistration(req, res)) return;
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }

  const name = body.name;
  if (typeof name !== 'string' || !name.trim()) {
    sendError(res, 400, 'invalid_name', 'name must be a non-empty string.');
    return;
  }

  const path = body.path;
  if (typeof path !== 'string' || !path.trim()) {
    sendError(res, 400, 'invalid_path', 'path must be a non-empty string.');
    return;
  }

  try {
    // C14a: the folder's "had files" fact and the registered count, before anything is written.
    const had = hadFiles(path.trim());
    const countBefore = listVaults().length;
    addVault(name.trim(), path.trim());
    recordRegistration(path.trim(), had, countBefore);
    sendJson(res, 200, { vaults: listVaults() });
  } catch (err) {
    if (err instanceof VaultError) {
      sendError(res, 400, 'invalid_vault', err.message);
      return;
    }
    console.error('[launcher] register failed:', err);
    sendError(res, 500, 'register_failed', 'Failed to register vault.');
  }
}

// ─── Scaffold (quiz onboarding) ────────────────────────────────────────────────

/** Typed failure for scaffold input/precondition violations (→ 400). */
export class ScaffoldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScaffoldError';
  }
}

/** Quiz answers collected by the launcher onboarding wizard. */
export interface ScaffoldAnswers {
  mode: 'new' | 'existing';
  name: string;
  description?: string;
  targetUser?: string;
  stack?: string;
  priority?: string;
  /** Absolute parent directory under which a NEW project folder is created. */
  parentDir?: string;
  /** Absolute path to an EXISTING folder to initialize in place. */
  projectPath?: string;
  /** Target agent platforms (e.g. ['claude']). Defaults to ['claude']. */
  platforms?: string[];
  /** Run `git init` in the project once it is set up (now, or when Git finishes installing). */
  gitInit?: boolean;
}

/** What happened to the "Track changes with Git" request. */
export interface ScaffoldGitResult {
  initialized: boolean;
  skipped?: 'no-git' | 'already-repo' | 'not-requested' | 'pending-git';
}

/**
 * The Git side of scaffolding, injectable so tests can pin each branch without a real
 * git, a real developer-tools probe or a real `~/.dreamcontext`.
 */
export interface ScaffoldGitDeps {
  gitAvailable: () => boolean;
  initRepo: (dir: string) => void;
  isFixActive: (id: FixId) => boolean;
  recordPendingGitInit: (path: string, home?: string) => boolean;
}

const defaultScaffoldGitDeps: ScaffoldGitDeps = {
  gitAvailable: () => gitAvailable(),
  initRepo,
  isFixActive,
  recordPendingGitInit,
};

/**
 * Runs a bundled-CLI subcommand in `cwd`. Injectable so tests can substitute a
 * fake that fabricates `_dream_context/` without spawning a real process.
 */
export type CliRunner = (args: string[], cwd: string) => Promise<void>;

/**
 * Production runner: invoke THIS dreamcontext CLI in a child process. We never
 * mutate the long-lived server's own `process.cwd()`; instead we spawn the CLI
 * with an explicit `cwd`. `execFile` (no shell) + an arg array means quiz values
 * are passed as argv, never interpolated into a command line — no shell injection.
 * The CLI entry is the same `dist/index.js` the desktop shell booted us with
 * (`process.argv[1]`), overridable via DREAMCONTEXT_CLI (matches the Rust shell).
 */
const defaultCliRunner: CliRunner = async (args, cwd) => {
  const cliEntry = process.env.DREAMCONTEXT_CLI || process.argv[1];
  if (!cliEntry) {
    throw new ScaffoldError('Could not locate the dreamcontext CLI entry to scaffold the project.');
  }
  await execFileAsync(process.execPath, [cliEntry, ...args], {
    cwd,
    timeout: 120_000,
    // Mark as an internal setup-driven invocation so `init` skips its
    // interactive "finish setup" offer and deprecation hints.
    env: { ...process.env, DREAMCONTEXT_SETUP_INTERNAL: '1' },
  });
};

/** A name usable both as a directory segment and a registry name. */
const SAFE_NAME_RE = /^[^/\\]+$/;

/**
 * Resolve the parent folder of a NEW project, creating it when it is missing but sits inside
 * the home folder, never through a symlink (C9, `project-parent.ts`). Anywhere else a missing
 * parent stays an error: onboarding never creates folders outside the user's home.
 */
function ensureParentDir(resolvedParent: string, home: string): void {
  try {
    ensureProjectParent(resolvedParent, home);
  } catch (err) {
    if (err instanceof ParentDirError) throw new ScaffoldError(err.message);
    throw err;
  }
}

/**
 * The "Track changes with Git" step, run after setup. Never spawns git unless Git is usable:
 * while the macOS developer tools are still installing, the request is recorded and the
 * `git init` happens later (see `pending-git.ts`).
 */
function applyGitInit(target: string, requested: boolean, deps: ScaffoldGitDeps, home: string): ScaffoldGitResult {
  if (!requested) return { initialized: false, skipped: 'not-requested' };
  if (findGitDir(target)) return { initialized: false, skipped: 'already-repo' };
  if (deps.gitAvailable()) {
    try {
      deps.initRepo(target);
      return { initialized: true };
    } catch (err) {
      console.error(`[launcher] git init failed in ${target}:`, err);
      return { initialized: false, skipped: 'no-git' };
    }
  }
  if (deps.isFixActive('git-install') && deps.recordPendingGitInit(target, home)) {
    return { initialized: false, skipped: 'pending-git' };
  }
  return { initialized: false, skipped: 'no-git' };
}

function isNonEmptyDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory() && readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * Create-or-initialize a project, then register it as a vault. Deterministic and
 * LLM-free: `init` (with the quiz answers as flags) scaffolds `_dream_context/`,
 * `setup` installs the platform integration (.claude/ skills, agents, hooks).
 * Idempotent: a folder that already has `_dream_context/` is registered as-is.
 */
export async function scaffoldProject(
  a: ScaffoldAnswers,
  runner: CliRunner = defaultCliRunner,
  home?: string,
  gitDeps: ScaffoldGitDeps = defaultScaffoldGitDeps,
): Promise<{ vault: Vault; vaults: Vault[]; git: ScaffoldGitResult }> {
  // NFC first: a Turkish name typed here and the same name read back from the macOS folder
  // panel must be the same folder and the same vault name.
  const name = (a.name ?? '').normalize('NFC').trim();
  if (!name) throw new ScaffoldError('name must be a non-empty string.');
  // C14a: the registered count before this registration (the first one writes the marker).
  const countBefore = listVaults(home).length;
  let had = false;

  // Resolve the target platforms: filter to known ids, default to ['claude'].
  const platforms: PlatformId[] = ensurePlatformSelection(normalizePlatforms(a.platforms ?? []));
  const platformArg = platforms.join(',');

  // Resolve the target directory per mode.
  let target: string;
  if (a.mode === 'new') {
    if (!SAFE_NAME_RE.test(name)) {
      throw new ScaffoldError('Project name must not contain path separators.');
    }
    if (name === '.' || name === '..') {
      throw new ScaffoldError('Project name is invalid.');
    }
    const parentDir = (a.parentDir ?? '').normalize('NFC').trim();
    if (!parentDir || !isAbsolute(parentDir)) {
      throw new ScaffoldError('parentDir must be an absolute path.');
    }
    const resolvedParent = resolve(parentDir);
    ensureParentDir(resolvedParent, home ?? homedir());
    target = resolve(resolvedParent, name);
    // Defense in depth: the resolved target must be a direct child of the parent
    // (guards against a name that slipped past SAFE_NAME_RE).
    if (target !== join(resolvedParent, name) || !target.startsWith(resolvedParent + sep)) {
      throw new ScaffoldError('Resolved project path escapes the parent directory.');
    }
    if (isNonEmptyDir(target) && !existsSync(join(target, '_dream_context'))) {
      throw new ScaffoldError(`A non-empty folder already exists at ${target}.`);
    }
    // "Had files" before dreamcontext writes anything (C14a): from the target when it exists.
    had = existsSync(target) ? hadFiles(target) : false;
    mkdirSync(target, { recursive: true });
  } else if (a.mode === 'existing') {
    const projectPath = (a.projectPath ?? '').normalize('NFC').trim();
    if (!projectPath || !isAbsolute(projectPath)) {
      throw new ScaffoldError('projectPath must be an absolute path.');
    }
    target = resolve(projectPath);
    if (!existsSync(target) || !statSync(target).isDirectory()) {
      throw new ScaffoldError(`Folder does not exist: ${target}`);
    }
    had = hadFiles(target);
  } else {
    throw new ScaffoldError("mode must be 'new' or 'existing'.");
  }

  // init scaffolds _dream_context/ — only needed when this folder is not already
  // a dreamcontext project.
  const alreadyProject = existsSync(join(target, '_dream_context'));
  if (!alreadyProject) {
    const initArgs = ['init', '--yes', '--platforms', platformArg, '--name', name];
    if (a.description?.trim()) initArgs.push('--description', a.description.trim());
    if (a.targetUser?.trim()) initArgs.push('--user', a.targetUser.trim());
    if (a.stack?.trim()) initArgs.push('--stack', a.stack.trim());
    if (a.priority?.trim()) initArgs.push('--priority', a.priority.trim());
    await runner(initArgs, target);
  }

  // setup installs/refreshes the platform integration (.claude skills, agents,
  // hooks) for the SELECTED platforms. Run it for both fresh and existing
  // projects: a fresh project needs it (init suppresses the interactive offer in
  // a non-TTY child); connecting an existing folder uses it to install the
  // platforms the user chose — idempotent and non-destructive.
  await runner(['setup', '--defaults', '--platforms', platformArg], target);

  const git = applyGitInit(target, a.gitInit === true, gitDeps, home ?? homedir());

  // addVault validates the path + _dream_context child and rejects dupes.
  const vault = addVault(name, target, home);
  recordRegistration(target, had, countBefore, home);
  return { vault, vaults: listVaults(home), git };
}

/**
 * POST /api/launcher/scaffold — create a NEW project or initialize an EXISTING
 * folder from quiz answers, then register it (P-onboarding). Mutation; protected
 * by the cross-site-Origin CSRF guard. STRICT-PICK: every field is read off the
 * body BY NAME — the body is never spread.
 */
export async function handleLauncherScaffold(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  if (!requireOwnerRegistration(req, res)) return;
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }

  const answers: ScaffoldAnswers = {
    mode: body.mode === 'existing' ? 'existing' : 'new',
    name: typeof body.name === 'string' ? body.name : '',
    description: typeof body.description === 'string' ? body.description : undefined,
    targetUser: typeof body.targetUser === 'string' ? body.targetUser : undefined,
    stack: typeof body.stack === 'string' ? body.stack : undefined,
    priority: typeof body.priority === 'string' ? body.priority : undefined,
    parentDir: typeof body.parentDir === 'string' ? body.parentDir : undefined,
    projectPath: typeof body.projectPath === 'string' ? body.projectPath : undefined,
    platforms: Array.isArray(body.platforms)
      ? body.platforms.filter((p: unknown): p is string => typeof p === 'string')
      : undefined,
    gitInit: body.gitInit === true,
  };

  try {
    const result = await scaffoldProject(answers);
    // Ensure a PATH-resolvable `dreamcontext` exists so the new project's
    // `npx dreamcontext hook …` calls work when opened in Claude Code. The
    // bundled app CLI is not on PATH; install from npm if missing. Best-effort —
    // the project is already created, so a CLI-install failure is reported, not thrown.
    // When onboarding already owns that install (a run in flight, or the checklist shows
    // it missing), it is left to the checklist rather than run a second time here.
    const cli: EnsureCliResult | { status: 'deferred' } = cliInstallDeferred()
      ? { status: 'deferred' }
      : await ensureCliInstalled();
    sendJson(res, 200, { ...result, cli });
  } catch (err) {
    if (err instanceof ScaffoldError || err instanceof VaultError) {
      sendError(res, 400, 'scaffold_failed', err.message);
      return;
    }
    console.error('[launcher] scaffold failed:', err);
    sendError(res, 500, 'scaffold_failed', 'Failed to set up the project.');
  }
}

/**
 * GET /api/launcher/detect?path=<absPath> — the folder facts the onboarding Project
 * step reads: tech stack ('' when nothing recognizable), brain state, whether it is
 * already a git repository, how many documents it holds, and writability. Read-only,
 * vault-agnostic and filesystem-only (never spawns git). A symlinked folder is refused.
 */
export async function handleLauncherDetect(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const path = url.searchParams.get('path');
  if (!path || !isAbsolute(path)) {
    sendError(res, 400, 'invalid_path', 'path must be an absolute path.');
    return;
  }
  // Filesystem only: probeFolder never spawns git, so probing a folder on a Mac without the
  // developer tools can never open Apple's install dialog.
  const folder = probeFolder(path);
  if (!folder.exists) {
    sendError(res, 400, 'invalid_path', `Path does not exist: ${folder.path}`);
    return;
  }
  if (folder.isSymlink) {
    sendError(res, 400, 'symlink_refused', 'That folder is a link to another place. Choose the real folder instead.');
    return;
  }
  sendJson(res, 200, {
    path: folder.path,
    name: folder.name,
    stack: folder.stack ?? '',
    hasContext: folder.brain !== 'missing',
    brain: folder.brain,
    isGitRepo: folder.isGitRepo,
    docs: folder.docs,
    writable: folder.writable,
    // Already a project here: its registered name (it may differ from the folder's), so the
    // window lands on THAT project, never on a name guessed from the folder.
    ...(() => { const v = vaultAtPath(folder.path); return v ? { registeredAs: v.name } : {}; })(),
  });
}

/**
 * GET /api/launcher/catalog — the choices the onboarding wizard offers: target
 * platforms (Claude, with the default ones flagged `recommended`). Read-only and
 * vault-agnostic (works in launcher mode). Skill packs are gone (2026-11-11): every
 * skill ships with the core, so there is nothing else to choose.
 */
export async function handleLauncherCatalog(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const recommended = new Set<string>(DEFAULT_PLATFORMS);
  const platforms = PLATFORM_CATALOG.map((p) => ({
    id: p.id,
    label: p.label,
    description: p.description,
    recommended: recommended.has(p.id),
  }));
  sendJson(res, 200, { platforms });
}

// ─── Clone from GitHub (launcher onboarding) ────────────────────────────────────
//
// The wizard's third mode: sign into GitHub (the existing /api/brain/auth
// device-flow/PAT surface), search your repos, clone one under a local parent
// dir, and have dreamcontext ready — terminal-free. Both routes are
// desktop-gated (the GitHub sign-in they depend on is desktop-only) and
// vault-agnostic (there IS no project yet). Token tiering is LAUNCHER tiering:
// global signed-in account → env — never per-project.

function desktopGate(res: ServerResponse): boolean {
  if (!isDesktop()) {
    sendError(res, 403, 'desktop_only', 'Clone from GitHub is only available in the desktop app.');
    return false;
  }
  return true;
}

/**
 * GET /api/launcher/github/repos?q=<query> — the signed-in user's repos
 * (newest-push first), optionally filtered by a substring query; an
 * `owner/repo`-shaped query additionally tries a direct lookup so any reachable
 * repo can be found by exact name. Read-only. 401 `no_token` when nobody is
 * signed in; a GitHub-rejected token maps to 401 `bad_token` so the UI can
 * steer to reconnect.
 */
export async function handleLauncherGithubRepos(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  if (!desktopGate(res)) return;
  const token = resolveLauncherGitHubToken();
  if (!token) {
    sendJson(res, 401, { error: 'no_token', ...githubErrorPayload('no_token') });
    return;
  }
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const query = url.searchParams.get('q') ?? '';
  try {
    // The registered projects' origins, read once for this list (never per repo, never git).
    const onThisMac = registeredOriginKeys(listVaults());
    const repos = await listGitHubRepos({ token: token.token, query, onThisMac });
    reportGitHubAuthOutcome({ source: token.source, fingerprint: token.fingerprint, kind: 'ok' });
    sendJson(res, 200, { repos });
  } catch (err) {
    if (err instanceof ApiError && err.kind === 'auth') {
      // C3: the sign-in's 401 raises the one reconnect flag; C5: one click fixes it.
      reportGitHubAuthOutcome({ source: token.source, fingerprint: token.fingerprint, kind: 'auth' });
      const gh = githubErrorPayload('auth', token.source);
      sendJson(res, 401, { error: 'bad_token', ...gh });
      return;
    }
    // A 403 is never the sign-in's fault: an SSO org, an org's OAuth-app approval, no access,
    // or a rate limit. It names its real cause and raises no reconnect flag (criterion 5).
    if (err instanceof ApiError && (err.kind === 'forbidden' || err.kind === 'rate_limited')) {
      const gh = githubErrorPayload(err.kind, token.source, err.message);
      sendJson(res, err.kind === 'rate_limited' ? 429 : 403, { error: err.kind, ...gh });
      return;
    }
    console.error('[launcher] github repos failed:', err);
    const detail = err instanceof Error ? err.message : 'unknown error';
    sendError(res, 502, 'github_error', `Could not list repositories: ${detail}`);
  }
}

// ── Background clone jobs (the wizard polls these for live progress) ──────────

/** What the wizard ultimately needs from a finished clone. */
interface CloneRunResult extends CloneGitHubRepoResult {
  /** Set when `hasContext` — the vault name the clone was registered under. */
  vaultName?: string;
  cli?: Awaited<ReturnType<typeof ensureCliInstalled>>;
}

interface CloneRun {
  state: 'running' | 'done' | 'error';
  /** Parsed from git's own lines ({@link foldCloneProgress}); never a made-up number. */
  progress: CloneProgress;
  /** git's raw output tail, CR-normalized ("Show details"). */
  tail: string;
  result?: CloneRunResult;
  /** User-facing failure text when state === 'error'. */
  error?: string;
  /** Why it failed (C10), when state === 'error'. */
  reason?: CloneFailReason;
  /** `no-space`: what the clone needs and what the disk has, in bytes. */
  space?: { neededBytes: number; freeBytes: number };
  /** GitHub's size of the repo (KB), when known. */
  sizeKb?: number;
  shallow: boolean;
  /** Abort handle: the git child while it runs, or the Git wait. */
  cancel?: () => void;
  /** Set by the cancel route so the terminal state reads as canceled, not failed. */
  canceled?: boolean;
  startedAt: number;
  endedAt?: number;
}

const cloneRuns = new Map<string, CloneRun>();
const CLONE_RUN_TTL_MS = 10 * 60 * 1000; // forget a run 10 min after it ends
const CLONE_RUNS_MAX = 20;
/** How long a clone waits for Apple's developer tools before it gives up (`git-missing`). */
const CLONE_GIT_WAIT_MS = 60 * 60 * 1000;
const CLONE_GIT_POLL_MS = 2_000;
/** Destinations with a clone in flight — a second clone into the same folder is a 409. */
const cloneDestsInFlight = new Map<string, string>();

/** Test seams: the clone job's outside world. */
export interface CloneJobDeps {
  gitAvailable: () => boolean;
  freeBytesAt: (path: string) => Promise<number | null>;
  repoSizeKb: (token: string, slug: { owner: string; repo: string }) => Promise<number | null>;
  clone: typeof cloneGitHubRepo;
  ensureCli: () => ReturnType<typeof ensureCliInstalled>;
  sleep: (ms: number) => Promise<void>;
}

const defaultCloneJobDeps: CloneJobDeps = {
  gitAvailable: () => gitAvailable(),
  freeBytesAt,
  repoSizeKb: async (token, slug) => {
    try {
      const repos = await listGitHubRepos({ token, query: `${slug.owner}/${slug.repo}` });
      const hit = repos.find((r) => r.fullName.toLowerCase() === `${slug.owner}/${slug.repo}`.toLowerCase());
      return hit?.sizeKb ?? null;
    } catch {
      return null;
    }
  },
  clone: cloneGitHubRepo,
  ensureCli: () => ensureCliInstalled(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};
let cloneJobDeps: CloneJobDeps = defaultCloneJobDeps;
/** Tests only: replace parts of the clone job's world (null restores the real one). */
export function setCloneJobDepsForTests(d: Partial<CloneJobDeps> | null): void {
  cloneJobDeps = d ? { ...defaultCloneJobDeps, ...d } : defaultCloneJobDeps;
}

/**
 * Drop finished runs older than the TTL and cap the map size (oldest-first).
 * A still-`running` run is NEVER evicted, whatever the pressure: its entry backs
 * both status polling AND the `cloneDestsInFlight` guard.
 */
function pruneCloneRuns(): void {
  const now = Date.now();
  for (const [id, run] of cloneRuns) {
    if (run.endedAt && now - run.endedAt > CLONE_RUN_TTL_MS) cloneRuns.delete(id);
  }
  if (cloneRuns.size <= CLONE_RUNS_MAX) return;
  for (const [id, run] of cloneRuns) {
    if (cloneRuns.size <= CLONE_RUNS_MAX) break;
    if (run.state !== 'running') cloneRuns.delete(id);
  }
}

/**
 * Register a fresh clone as a vault. The dest folder is guaranteed fresh (the clone plan never
 * picks an existing path), so the only possible VaultError is a NAME collision with some other
 * registered project — resolved by suffixing. Throws when even the suffixed candidates are taken.
 */
function registerClonedVault(name: string, path: string): string {
  let lastErr: unknown;
  for (const candidate of [name, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${name}-${n}`)]) {
    try {
      addVault(candidate, path);
      return candidate;
    } catch (err) {
      lastErr = err;
      if (!(err instanceof VaultError && /named .* already registered/i.test(err.message))) break;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Could not register the cloned project.');
}

const CLONE_FAIL_TEXT: Record<CloneFailReason, string> = {
  network: 'The connection dropped while downloading.',
  timeout: 'The download took longer than 30 minutes.',
  cancelled: 'Clone canceled.',
  'no-space': 'There is not enough free space on this Mac.',
  auth: 'GitHub refused access to this repository.',
  'git-missing': 'Git is not installed yet.',
  unknown: 'Failed to clone the repository.',
};

/** A dangling link answers false to existsSync; it still occupies the name. */
function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** Run one planned clone to its end: wait for Git, clone, register (a repo with a brain). */
async function runCloneJob(run: CloneRun, plan: ClonePlan, token: string): Promise<void> {
  const d = cloneJobDeps;
  let clonedPath: string | undefined;
  // True only once this job saw `plan.dest` absent right before git ran: the catch may delete
  // the folder only then. Anything else there (a project made during the Git wait, a Finder
  // folder) is the user's, and a destructive step never touches it (review r1).
  let ownsDest = false;
  let registeredAs: string | undefined;
  const fail = (reason: CloneFailReason, detail?: string) => {
    run.state = 'error';
    run.reason = reason;
    run.error = detail && reason === 'unknown' ? detail : CLONE_FAIL_TEXT[reason];
  };
  try {
    // C11: the clone never starts an installer; it waits, queued, until the git check turns ok.
    if (!d.gitAvailable()) {
      run.progress = { phase: 'waiting-git' };
      let stop = false;
      run.cancel = () => { stop = true; };
      const until = Date.now() + CLONE_GIT_WAIT_MS;
      while (!d.gitAvailable()) {
        if (stop || run.canceled) { fail('cancelled'); return; }
        if (Date.now() > until) { fail('git-missing'); return; }
        await d.sleep(CLONE_GIT_POLL_MS);
      }
      if (stop || run.canceled) { fail('cancelled'); return; }
      run.cancel = undefined;
    }
    if (existsSync(plan.dest) || isLink(plan.dest)) {
      fail('unknown', `A folder named ${basename(plan.dest)} appeared there while the clone waited. Pick another folder.`);
      return;
    }
    ownsDest = true;
    run.progress = { phase: 'receiving' };
    const cloned = await d.clone({
      plan,
      token,
      shallow: run.shallow,
      onProgress: (chunk) => {
        run.tail = (run.tail + chunk.replace(/\r/g, '\n')).slice(-4000);
        run.progress = foldCloneProgress(run.progress, chunk);
      },
      registerCancel: (cancel) => { run.cancel = cancel; },
    });
    clonedPath = cloned.path;
    const result: CloneRunResult = { ...cloned };
    if (cloned.hasContext) {
      // A repo with a brain registers now (C14a: the fact and the count before the write).
      const had = hadFiles(cloned.path);
      const countBefore = listVaults().length;
      result.vaultName = registerClonedVault(cloned.name, cloned.path);
      registeredAs = result.vaultName;
      recordRegistration(cloned.path, had, countBefore);
      result.cli = await d.ensureCli();
    }
    // Honor a cancel that landed ANY time during the async work above; undo all of it.
    if (run.canceled) {
      if (result.vaultName) {
        try { removeVault(result.vaultName); } catch { /* best-effort */ }
        clearPending(cloned.path);
      }
      try { rmSync(cloned.path, { recursive: true, force: true }); } catch { /* best-effort */ }
      fail('cancelled');
      return;
    }
    run.progress = { ...run.progress, phase: 'done', percent: 100 };
    run.result = result;
    run.state = 'done';
  } catch (err) {
    // A canceled or failed clone leaves no half folder (git cleans up on TERM; this is the net),
    // and no registration pointing at it. Only a folder this job created is removed.
    if (registeredAs) {
      try { removeVault(registeredAs); } catch { /* best-effort */ }
      clearPending(clonedPath ?? plan.dest);
    }
    if (ownsDest) {
      try { rmSync(clonedPath ?? plan.dest, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
    if (run.canceled) { fail('cancelled'); return; }
    if (err instanceof CloneError) {
      fail(cloneFailReason(err.end, err.stderr ?? err.message));
    } else {
      fail('unknown', err instanceof Error ? err.message : undefined);
    }
    console.error('[launcher] clone failed:', err);
  } finally {
    run.cancel = undefined;
    run.endedAt = Date.now();
  }
}

/**
 * POST /api/launcher/clone { repo, parent, shallow } — START a background clone of a GitHub repo
 * (plan ilk-acilis C10). STRICT-PICK: only `repo` (owner/name, or a github.com URL), `parent`
 * (absolute; created inside home when missing, C9) and `shallow` (boolean) are read; nothing
 * else reaches git, and argv is an array. Every guard runs synchronously (`planGitHubClone`) and
 * maps to 400. The free-space check runs before the job: short = a run that failed `no-space`
 * with both numbers. Owner window + key (the job may write the first-run marker).
 */
export async function handleLauncherClone(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  if (!desktopGate(res)) return;
  if (!requireOwnerRegistration(req, res)) return;
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
  const parent = typeof body.parent === 'string' ? body.parent.trim() : '';
  const shallow = body.shallow === true;
  if (!repo || !parent) {
    sendError(res, 400, 'invalid_body', 'repo and parent must be non-empty strings.');
    return;
  }
  const token = resolveLauncherGitHubToken();
  if (!token) {
    sendError(res, 401, 'no_token', 'Sign in with GitHub before cloning a repository.');
    return;
  }

  let plan: ClonePlan;
  try {
    plan = planGitHubClone(repo, parent);
  } catch (err) {
    if (err instanceof GitSyncError) {
      sendError(res, 400, 'clone_failed', err.message);
      return;
    }
    throw err;
  }
  const inFlightId = cloneDestsInFlight.get(plan.dest);
  if (inFlightId && cloneRuns.get(inFlightId)?.state === 'running') {
    sendError(res, 409, 'clone_in_progress', 'A clone into that folder is already running.');
    return;
  }

  pruneCloneRuns();
  const cloneId = randomUUID();
  const run: CloneRun = { state: 'running', progress: { phase: 'receiving' }, tail: '', shallow, startedAt: Date.now() };
  cloneRuns.set(cloneId, run);
  cloneDestsInFlight.set(plan.dest, cloneId);

  const sizeKb = await cloneJobDeps.repoSizeKb(token.token, plan.slug);
  if (sizeKb !== null) run.sizeKb = sizeKb;
  if (sizeKb !== null && !shallow) {
    const free = await cloneJobDeps.freeBytesAt(dirname(plan.dest));
    const needed = cloneNeedsBytes(sizeKb);
    if (free !== null && free < needed) {
      run.state = 'error';
      run.reason = 'no-space';
      run.error = CLONE_FAIL_TEXT['no-space'];
      run.space = { neededBytes: needed, freeBytes: free };
      run.endedAt = Date.now();
      cloneDestsInFlight.delete(plan.dest);
      sendJson(res, 200, { ok: true, cloneId });
      return;
    }
  }

  void runCloneJob(run, plan, token.token).finally(() => {
    if (cloneDestsInFlight.get(plan.dest) === cloneId) cloneDestsInFlight.delete(plan.dest);
  });
  sendJson(res, 200, { ok: true, cloneId });
}

/**
 * GET /api/launcher/clone/status?id=<cloneId> — poll a background clone: its state, the parsed
 * progress, git's tail, and (when done) the result; on failure the reason code (and the space
 * numbers for `no-space`); `offerShallow` when "Get the latest version only" should show (a
 * repo over 1 GB by GitHub's size, or after the timeout). Unknown id: `{ state: 'unknown' }`.
 */
export async function handleLauncherCloneStatus(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  if (!desktopGate(res)) return;
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const id = url.searchParams.get('id') ?? '';
  const run = id ? cloneRuns.get(id) : undefined;
  if (!run) {
    sendJson(res, 200, { state: 'unknown', progress: { phase: 'receiving' }, tail: '' });
    return;
  }
  const big = run.sizeKb !== undefined && run.sizeKb > BIG_REPO_KB;
  sendJson(res, 200, {
    state: run.state,
    progress: run.progress,
    tail: run.tail.trim(),
    result: run.result,
    error: run.error,
    reason: run.reason,
    space: run.space,
    sizeKb: run.sizeKb,
    shallow: run.shallow,
    offerShallow: !run.shallow && (big || run.reason === 'timeout'),
  });
}

/**
 * POST /api/launcher/clone/cancel — abort a running clone, or stop its wait for Git ("Stop
 * waiting" cancels the queue, never the installer). STRICT-PICK: only `id`. Idempotent.
 */
export async function handleLauncherCloneCancel(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  if (!desktopGate(res)) return;
  const body = await parseJsonBody(req);
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!id) {
    sendError(res, 400, 'invalid_body', 'id is required.');
    return;
  }
  const run = cloneRuns.get(id);
  if (!run || run.state !== 'running') {
    sendJson(res, 200, { ok: true, canceled: false });
    return;
  }
  run.canceled = true;
  try {
    run.cancel?.();
  } catch {
    /* child already gone — the close handler settles the run */
  }
  sendJson(res, 200, { ok: true, canceled: true });
}

// ─── Agent-surface UI settings persistence (~/.dreamcontext/agent-ui.json) ─────
//
// Same rationale as agent-ui.json: the app's per-launch loopback port resets
// localStorage, so the Agents (beta) preferences — feature on/off, restore-past-
// tabs, default agent, and the in-app open/close hotkey — are persisted here so
// they survive restarts. App-global (not vault-scoped): these are surface
// preferences, so every project window shares them. Vault-agnostic route.

type AgentUiDefaultAgent = 'claude';
type AgentUiRenderer = 'webgl' | 'dom';
interface AgentUiSettings {
  enabled: boolean;
  restoreTabs: boolean;
  defaultAgent: AgentUiDefaultAgent;
  autoTitle: boolean;
  hotkey: string;
  /** Terminal renderer: 'webgl' (GPU, smooth under heavy streams — default) or
   *  'dom' (native-text comfort rendering). Mirrors dashboard/src/lib/agentSettings. */
  renderer: AgentUiRenderer;
  /** Which surface a Claude session opens as: `true` = Chat (native chat UI — the
   *  DEFAULT since 0.22), `false` = Terminal (legacy embedded TUI). Mirrors
   *  dashboard/src/lib/agentSettings. */
  chatView: boolean;
  /** One-time marker that this blob has been through the 0.22 "Chat is the default
   *  screen" flip. A pre-flip blob carries `chatView:false` from the old opt-in default,
   *  so an explicit `false` only counts once this is set. Mirrors the dashboard. */
  screenMigrated: boolean;
  /** One-time marker that this blob has been through the auto-title default-ON flip: every
   *  earlier blob carries `autoTitle:false` from the old opt-in default, so an explicit
   *  `false` only counts once this is set. Mirrors the dashboard. */
  titleMigrated: boolean;
  /** Remembered default permission mode for Chat (BETA) sessions: 'auto' (the CLI's `auto`
   *  mode) or 'bypass' (bypassPermissions) — same mapping as permissionModeFor in
   *  agent-chat.ts. Mirrors dashboard/src/lib/agentSettings. */
  chatPermissionMode: 'auto' | 'bypass';
  /** Remembered default MODEL for a new Chat session, written by the composer's model+effort
   *  menu ("Set as default"). EMPTY STRING means "inherit whatever the Claude CLI itself
   *  defaults to" (`~/.claude/settings.json`, surfaced by /api/agent/model-config) — it is
   *  the resting value, not a missing one, so nothing is forced at launch until the user
   *  deliberately pins a model. Mirrors dashboard/src/lib/agentSettings. */
  chatDefaultModel: string;
  /** Remembered default EFFORT level for a new Chat session, same menu, same empty-string
   *  = inherit-the-CLI contract as chatDefaultModel. Mirrors dashboard/src/lib/agentSettings. */
  chatDefaultEffort: string;
  /** The tool a new chat opens on: '' = Claude (the resting value), `codex` = Codex. Saved with
   *  the default model. Mirrors dashboard/src/lib/agentSettings. */
  chatDefaultTool: '' | 'codex';
  /** Codex's own default model and effort, kept apart so a Codex id can never reach
   *  `claude --model`. '' = the Codex account's own. */
  codexDefaultModel: string;
  codexDefaultEffort: string;
  /** The Super Agent's tool (Track T W4). */
  superTool: '' | 'codex';
  /** The model picker's starred models, `<tool>:<model id>` (Track T W4), at most 24. */
  /** Which engine runs a Claude chat: `dreamcontext` (today's, the default) or `t3`, T3's Claude
   *  driver through the bridge (plan r5 §5, experimental). */
  claudeEngine: 'dreamcontext' | 't3';
  /** Light mode (Settings → Performance): 'auto' (on for ≤ 8 GB or on battery), 'on', 'off'.
   *  Mirrors dashboard/src/lib/agentSettings (the effective value is computed client-side). */
  lightMode: 'auto' | 'on' | 'off';
  /** Park idle chats under machine load (default true). */
  parkIdleChats: boolean;
  /** The Super Agent session's own model and effort (plan r4 D3, D12): `SUPER_AGENT_DEFAULT`
   *  (Opus · high) by default, never the chat default. Mirrors dashboard/src/lib/agentSettings. */
  superModel: string;
  superEffort: string;
  /** Spoken replies (the composer's speaker switch, `dashboard/src/lib/voice/readAloud.ts`):
   *  OFF by default, only an explicit `true` turns it on. Kept here because the app's origin
   *  changes every launch and a localStorage-only switch reset itself on every restart. */
  readAloud: boolean;
  /** Eco mode (Settings → Chat): the context hand-off nudge every NEW chat pane, in every
   *  project on this Mac, starts with. ON by default: only an explicit `false` turns it off.
   *  A pane's own composer switch still wins for that pane and never writes this. Read on the
   *  spawn path by `ecoModeDefault` (src/lib/context-watch.ts). Mirrors the dashboard. */
  ecoMode: boolean;
  /** Eco Plus (Settings → Chat → Tasarruf modu, plan eco-plus D1): most work on Sonnet. OFF by
   *  default; true only for an explicit `true` on a blob whose `ecoMode` is not `false`. Read on
   *  every spawn by `ecoPlusDefault` (src/lib/context-watch.ts). Mirrors the dashboard. */
  ecoPlus: boolean;
}
const AGENT_UI_DEFAULTS: AgentUiSettings = {
  enabled: true,
  restoreTabs: true,
  defaultAgent: 'claude',
  autoTitle: true,
  hotkey: 'Ctrl+A',
  renderer: 'webgl',
  chatView: true,
  screenMigrated: true,
  titleMigrated: true,
  chatPermissionMode: 'auto',
  chatDefaultModel: '',
  chatDefaultEffort: '',
  chatDefaultTool: '',
  codexDefaultModel: '',
  codexDefaultEffort: '',
  superTool: '',
  claudeEngine: 'dreamcontext',
  lightMode: 'auto',
  parkIdleChats: true,
  superModel: SUPER_AGENT_DEFAULT.model,
  superEffort: SUPER_AGENT_DEFAULT.effort,
  readAloud: false,
  ecoMode: true,
  ecoPlus: false,
};

function agentSettingsPath(): string {
  return join(homedir(), '.dreamcontext', 'agent-ui.json');
}

/**
 * Coerce an arbitrary parsed blob to a valid AgentUiSettings, filling defaults.
 *
 * This is the STRICT-PICK boundary for `POST /api/launcher/agent-settings` — the body is
 * untrusted and whatever survives here is what gets written to `~/.dreamcontext/agent-ui.json`
 * and handed back to every project window. Every field applies its own rule; nothing is
 * spread through from the caller.
 *
 * Exported for unit testing (same reason as `sanitizeRoster` in agent-sessions.ts): the two
 * chat defaults below are validation rules, and `tests/unit/agent-settings.test.ts` asserts
 * them against this function AND against the dashboard's mirror, so the pair cannot drift
 * on inspection alone.
 */
export function coerceAgentSettings(raw: Record<string, unknown>): AgentUiSettings {
  return {
    // Default-TRUE flags: only an explicit `false` turns them off (an absent key
    // must not silently disable the surface for someone upgrading).
    enabled: raw.enabled !== false,
    restoreTabs: raw.restoreTabs !== false,
    defaultAgent: raw.defaultAgent === 'claude' ? 'claude' : AGENT_UI_DEFAULTS.defaultAgent,
    // Tab auto-naming: default TRUE, but — same shape as `chatView` below — an explicit
    // `false` only counts on a blob past the flip, because the old opt-in default wrote
    // `autoTitle:false` into every earlier agent-ui.json.
    autoTitle: raw.titleMigrated === true ? raw.autoTitle !== false : true,
    hotkey: typeof raw.hotkey === 'string' && raw.hotkey.trim() ? raw.hotkey.trim() : AGENT_UI_DEFAULTS.hotkey,
    // Only an explicit 'dom' opts back into comfort rendering; anything else → GPU default.
    renderer: raw.renderer === 'dom' ? 'dom' : AGENT_UI_DEFAULTS.renderer,
    // Agent screen: default TRUE (Chat is the standard surface), but an explicit `false`
    // only counts on a blob that has been through the 0.22 flip — every pre-flip
    // agent-ui.json carries `chatView:false` from the old opt-in default, so honouring it
    // blindly would leave every existing user on the legacy terminal.
    chatView: raw.screenMigrated === true ? raw.chatView !== false : true,
    screenMigrated: true,
    titleMigrated: true,
    // Only an explicit 'bypass' opts into the caution mode; anything else → 'auto' default.
    chatPermissionMode: raw.chatPermissionMode === 'bypass' ? 'bypass' : 'auto',
    // The two chat defaults reuse the SPAWN-PATH gates rather than re-spelling their rules,
    // because that is where these values end up: whatever is stored here is later handed to
    // `claude --model` / `--effort` through a login-shell command string. One gate, so a
    // value that could not be spawned can never be persisted either. Both reject to '' —
    // which is not a failure state but the documented "inherit the CLI's own default".
    chatDefaultModel: sanitizeModel(typeof raw.chatDefaultModel === 'string' ? raw.chatDefaultModel : null),
    chatDefaultEffort: sanitizeEffort(typeof raw.chatDefaultEffort === 'string' ? raw.chatDefaultEffort : null),
    chatDefaultTool: raw.chatDefaultTool === 'codex' ? 'codex' : '',
    codexDefaultModel: sanitizeModel(typeof raw.codexDefaultModel === 'string' ? raw.codexDefaultModel : null),
    // D10: gated against the Codex model saved beside it (Codex lists its own levels, e.g. ultra).
    codexDefaultEffort: sanitizeEffort(typeof raw.codexDefaultEffort === 'string' ? raw.codexDefaultEffort : null, { tool: 'codex', model: typeof raw.codexDefaultModel === 'string' ? raw.codexDefaultModel : null }),
    superTool: raw.superTool === 'codex' ? 'codex' : '',
    // Only an explicit 't3' leaves today's engine.
    claudeEngine: raw.claudeEngine === 't3' ? 't3' : 'dreamcontext',
    // Only an explicit 'on' / 'off' pins Light mode; anything else is Auto.
    lightMode: raw.lightMode === 'on' || raw.lightMode === 'off' ? raw.lightMode : 'auto',
    // No `superAgent` key any more: the Super Agent is on for everyone (2026-10-29). An old
    // agent-ui.json's `superAgent:false` is not picked, so the next write drops it.
    // Default-TRUE: only an explicit `false` stops parking idle chats under load
    // (src/server/chat-park.ts reads the same rule straight from the file).
    parkIdleChats: raw.parkIdleChats !== false,
    // The super session's own pair: the spawn gates again, but an unusable value falls back to
    // the Super Agent's default (`SUPER_AGENT_DEFAULT`, Opus · high), never to "inherit". A saved
    // value is the owner's and is kept as it is.
    superModel: sanitizeModel(typeof raw.superModel === 'string' ? raw.superModel : null) || AGENT_UI_DEFAULTS.superModel,
    // D12 (plan codex-her-yerde): a saved Super tool keeps its own pair, gated against that tool's model.
    superEffort: sanitizeEffort(typeof raw.superEffort === 'string' ? raw.superEffort : null, { tool: String(raw.superTool ?? ''), model: typeof raw.superModel === 'string' ? raw.superModel : null }) || AGENT_UI_DEFAULTS.superEffort,
    // Default-FALSE: speech only when the owner turned it on.
    readAloud: raw.readAloud === true,
    // Default-TRUE: only an explicit `false` turns Eco mode off for new chats.
    ecoMode: raw.ecoMode !== false,
    // Default-FALSE, and Kapalı wins: `{ecoMode:false, ecoPlus:true}` reads as Kapalı.
    ecoPlus: raw.ecoPlus === true && raw.ecoMode !== false,
  };
}

/** The persisted blob as it is on disk right now, coerced (defaults if absent or unreadable). */
export function readAgentUiSettings(): AgentUiSettings {
  try {
    const p = agentSettingsPath();
    if (existsSync(p)) return coerceAgentSettings(JSON.parse(readFileSync(p, 'utf-8')) as Record<string, unknown>);
  } catch {
    /* fall back to defaults */
  }
  return { ...AGENT_UI_DEFAULTS };
}

/**
 * A FIELD merge (`{ merge: true, patch }`): the patch's fields over the file as it is NOW,
 * through the same strict coercer. This is what a window writes once it has hydrated, and the
 * one write a window makes for the picks it held while the saved settings could not be read
 * (owner decision 6, 2026-10-17): untouched fields keep the file's values, and two windows
 * catching up together cannot overwrite each other's fields. Exported for the unit test.
 */
export function mergeAgentSettings(current: AgentUiSettings, patch: Record<string, unknown>): AgentUiSettings {
  const picked: Record<string, unknown> = {};
  for (const k of Object.keys(AGENT_UI_DEFAULTS)) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) picked[k] = patch[k];
  }
  return coerceAgentSettings({ ...current, ...picked });
}

/** GET /api/launcher/agent-settings — persisted Agents-surface prefs (defaults if absent). */
export async function handleAgentSettingsGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  sendJson(res, 200, readAgentUiSettings());
}

/** POST /api/launcher/agent-settings — persist Agents-surface prefs. STRICT-PICK. A body of
 *  `{ merge: true, patch }` merges the patch's fields over the file (see mergeAgentSettings). */
export async function handleAgentSettingsSet(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const b = body as Record<string, unknown>;
  const before = readAgentUiSettings().ecoPlus;
  const settings = b.merge === true
    ? mergeAgentSettings(readAgentUiSettings(), b.patch && typeof b.patch === 'object' && !Array.isArray(b.patch) ? b.patch as Record<string, unknown> : {})
    : coerceAgentSettings(b);
  try {
    mkdirSync(join(homedir(), '.dreamcontext'), { recursive: true });
    writeFileSync(agentSettingsPath(), JSON.stringify(settings, null, 2) + '\n', 'utf-8');
    // Eco Plus periods for the Stats row: one line per real change, compared within this call.
    if (settings.ecoPlus !== before) appendEcoPlusHistory(settings.ecoPlus);
    sendJson(res, 200, settings);
  } catch (err) {
    console.error('[launcher] agent-settings write failed:', err);
    sendError(res, 500, 'write_failed', 'Failed to persist Agent settings.');
  }
}

// ─── Launcher UI preferences (~/.dreamcontext/launcher-ui.json) ────────────────
//
// Same rationale as agent-ui.json: the app picks a FRESH loopback
// port every launch, so the webview's origin changes and `localStorage` starts
// empty — a launcher preference kept only client-side is forgotten on every
// restart. That is exactly what happened to the Space/List choice: you pick
// Space, quit, reopen, and you are back in List.
//
// App-global, never vault-scoped: the launcher has no project pinned, so this
// cannot live in a vault's `state/`. Vault-agnostic route (`/api/launcher/*`).

/** Which surface the launcher window opens on. */
type LauncherView = 'space' | 'list';

interface LauncherUiSettings {
  view: LauncherView;
  /** Which shell the windows open in: today's (`classic`) or the Codex-style one (`new`).
   *  Read once per window by the dashboard's `lib/uxMode.ts`; absent = the default. */
  shell?: 'classic' | 'new';
  /** The new shell's window layout. Kept here, not in localStorage, because the desktop app
   *  picks a fresh loopback port (a fresh origin) every launch. */
  lastVault?: string | null;
  projectOrder?: string[];
  drawerExpanded?: string[];
  /** Projects hidden from the drawer (its folded "Hidden" group). */
  hiddenProjects?: string[];
  drawerWidth?: number;
  drawerOpen?: boolean;
  /** The Team list's dragged width (72 = photos only); the dashboard draws it. */
  teamListWidth?: number;
  /** The Threads thread panel's dragged width (0 = back to the default). */
  threadPanelWidth?: number;
  /** The list, filters and thread Threads was left on. */
  threadsPlace?: ThreadsPlace;
  /** Projects whose Team list hides teammates' members. */
  teamHideTeammates?: string[];
  /** The dashboard theme, kept app-global so dreamcontext App windows (their own processes and
   *  origins) follow it, also when no dashboard window is open (dreamcontext-apps plan r19). */
  theme?: 'light' | 'dark' | 'system';
}

/** List leads until Space has been CHOSEN — mirrors dashboard/src/lib/launcherPrefs.ts. */
const LAUNCHER_UI_DEFAULTS: LauncherUiSettings = { view: 'list' };

/** Mirrors dashboard/src/lib/launcherPrefs.ts (drift test: launcher-prefs.test.ts). */
export const MAX_LAYOUT_PROJECTS = 200;
export const DRAWER_WIDTH_MIN = 200;
export const DRAWER_WIDTH_MAX = 480;
/** Mirrors TEAM_LIST_COMPACT_W / TEAM_LIST_MAX in dashboard/src/components/aiteam/teamWindowModel.ts. */
export const TEAM_LIST_WIDTH_MIN = 72;
export const TEAM_LIST_WIDTH_MAX = 420;
/** Mirrors THREAD_PANEL_MIN in dashboard/src/components/threads/threadPanelWidth.ts. No upper bound:
 *  the window decides how wide the panel draws. */
export const THREAD_PANEL_WIDTH_MIN = 320;
const MAX_PROJECT_NAME = 256;

function launcherUiPath(): string {
  return join(homedir(), '.dreamcontext', 'launcher-ui.json');
}

/** A project name as `resolveRequestVault` accepts one: never path-shaped, no dots or NULs. */
function projectName(v: unknown): string | null {
  if (typeof v !== 'string' || !v || v.length > MAX_PROJECT_NAME) return null;
  return /[/\\:.\x00]/.test(v) ? null : v;
}

function projectNames(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const x of v) {
    const n = projectName(x);
    if (n && !out.includes(n)) out.push(n);
    if (out.length >= MAX_LAYOUT_PROJECTS) break;
  }
  return out;
}

/**
 * Coerce an untrusted blob. STRICT-PICK boundary for `POST /api/launcher/ui-settings`: nothing
 * is spread through from the caller, and ONLY the keys present come back (a key that fails its
 * rule is dropped, never defaulted). The POST merges this over the stored file, so a caller
 * that sends `{view}` never pins `shell`, and a default flip still reaches existing installs.
 */
export function coerceLauncherUiPartial(raw: Record<string, unknown>): Partial<LauncherUiSettings> {
  const out: Partial<LauncherUiSettings> = {};
  if (raw.view === 'space' || raw.view === 'list') out.view = raw.view;
  if (raw.shell === 'classic' || raw.shell === 'new') out.shell = raw.shell;
  if (raw.lastVault === null) out.lastVault = null;
  else if ('lastVault' in raw) { const n = projectName(raw.lastVault); if (n) out.lastVault = n; }
  const order = projectNames(raw.projectOrder);
  if (order) out.projectOrder = order;
  const expanded = projectNames(raw.drawerExpanded);
  if (expanded) out.drawerExpanded = expanded;
  const hidden = projectNames(raw.hiddenProjects);
  if (hidden) out.hiddenProjects = hidden;
  if (typeof raw.drawerWidth === 'number' && Number.isFinite(raw.drawerWidth)) {
    out.drawerWidth = Math.min(DRAWER_WIDTH_MAX, Math.max(DRAWER_WIDTH_MIN, Math.round(raw.drawerWidth)));
  }
  if (typeof raw.drawerOpen === 'boolean') out.drawerOpen = raw.drawerOpen;
  const hideMates = projectNames(raw.teamHideTeammates);
  if (hideMates) out.teamHideTeammates = hideMates;
  if (typeof raw.teamListWidth === 'number' && Number.isFinite(raw.teamListWidth)) {
    out.teamListWidth = Math.min(TEAM_LIST_WIDTH_MAX, Math.max(TEAM_LIST_WIDTH_MIN, Math.round(raw.teamListWidth)));
  }
  if (typeof raw.threadPanelWidth === 'number' && Number.isFinite(raw.threadPanelWidth)) {
    out.threadPanelWidth = raw.threadPanelWidth <= 0 ? 0 : Math.max(THREAD_PANEL_WIDTH_MIN, Math.round(raw.threadPanelWidth));
  }
  const place = coerceThreadsPlace(raw.threadsPlace);
  if (place) out.threadsPlace = place;
  if (raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system') out.theme = raw.theme;
  return out;
}

/** The dashboard theme as stored (dreamcontext App windows read it); `system` when unset. */
export function readLauncherTheme(): 'light' | 'dark' | 'system' {
  return readLauncherUiStored().theme ?? 'system';
}

/** The stored file, coerced; a missing file is `{}`. A corrupt one is copied to `.bad` (only the
 *  newest copy kept) and read as `{}`, so the next write repairs it. */
function readLauncherUiStored(): Partial<LauncherUiSettings> {
  const p = launcherUiPath();
  if (!existsSync(p)) return {};
  let text = '';
  try {
    text = readFileSync(p, 'utf-8');
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return coerceLauncherUiPartial(parsed as Record<string, unknown>);
  } catch {
    try { writeFileSync(`${p}.bad`, text, 'utf-8'); } catch { /* best effort */ }
    return {};
  }
}

/** Every OS window talks to this one server, so the read-merge-write is serialised here: two
 *  windows writing different keys at the same moment both land. */
let launcherUiChain: Promise<unknown> = Promise.resolve();
function withLauncherUiLock<T>(fn: () => T): Promise<T> {
  const run = launcherUiChain.then(fn, fn);
  launcherUiChain = run.catch(() => undefined);
  return run;
}

/**
 * The phone's project-chip drag written into the Mac's one `projectOrder` (telefon-proje-sirala):
 * a phone sees only the projects Mac mode serves (`allowed`), so it sends their order alone. The
 * served projects take the slots they already hold in the full order, in the phone's new order;
 * every other project keeps its exact place. A served name the full order lacks is appended
 * first, so the slots always match. Pure.
 */
export function mergeServedOrder(stored: readonly string[], sent: readonly string[], allowed: readonly string[]): string[] {
  const allow = new Set(allowed);
  const full = [...stored];
  for (const n of allowed) if (!full.includes(n)) full.push(n);
  const want = [...new Set(sent.filter((n) => allow.has(n)))];
  const queue = [...want, ...full.filter((n) => allow.has(n) && !want.includes(n))];
  return full.map((n) => (allow.has(n) ? queue.shift() ?? n : n)).slice(0, MAX_LAYOUT_PROJECTS);
}

/** What a phone socket may read of the settings: no project name beyond the ones it is served. */
function phoneLauncherUi(settings: LauncherUiSettings): Partial<LauncherUiSettings> {
  const served = new Set(macExposedVaults());
  const order = (settings.projectOrder ?? []).filter((n) => served.has(n));
  return {
    view: settings.view,
    ...(settings.shell ? { shell: settings.shell } : {}),
    ...(settings.theme ? { theme: settings.theme } : {}),
    ...(order.length ? { projectOrder: order } : {}),
  };
}

/** GET /api/launcher/ui-settings — the stored settings over the defaults. A phone socket gets
 *  only `{view, shell}` plus the order of the projects Mac mode serves it: the other layout
 *  fields name projects, and this route is phone-readable. */
export async function handleLauncherUiGet(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const settings: LauncherUiSettings = { ...LAUNCHER_UI_DEFAULTS, ...readLauncherUiStored() };
  sendJson(res, 200, isPhoneSocket(req) ? phoneLauncherUi(settings) : settings);
}

/** POST /api/launcher/ui-settings — merge the keys sent over the stored file. STRICT-PICK. */
export async function handleLauncherUiSet(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const patch = coerceLauncherUiPartial(body as Record<string, unknown>);
  try {
    const phone = isPhoneSocket(req);
    // A phone writes no other list of project names: it never sees them, so it must not replace them.
    if (phone) { delete patch.lastVault; delete patch.drawerExpanded; delete patch.hiddenProjects; delete patch.teamHideTeammates; }
    const merged = await withLauncherUiLock(() => {
      const stored = readLauncherUiStored();
      const next = { ...stored, ...patch };
      // A phone names only the projects it is served: their order lands in their own slots.
      if (phone && patch.projectOrder) next.projectOrder = mergeServedOrder(stored.projectOrder ?? [], patch.projectOrder, macExposedVaults());
      mkdirSync(join(homedir(), '.dreamcontext'), { recursive: true });
      const p = launcherUiPath();
      const tmp = `${p}.${process.pid}.${randomUUID()}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf-8');
      renameSync(tmp, p);
      return next;
    });
    const answer: LauncherUiSettings = { ...LAUNCHER_UI_DEFAULTS, ...merged };
    sendJson(res, 200, phone ? phoneLauncherUi(answer) : answer);
  } catch (err) {
    console.error('[launcher] ui-settings write failed:', err);
    sendError(res, 500, 'write_failed', 'Failed to persist launcher preferences.');
  }
}

// ─── Sleepy mascot video (desktop-only; bundled in the .app Resources) ─────────

const SLEEPY_MODES = new Set(['idle', 'sleepy', 'sleeps']);

/**
 * GET /api/sleepy/video?mode=idle|sleepy|sleeps — stream a bundled mascot clip
 * for the notch bar. Reads from DREAMCONTEXT_SLEEPY_DIR (set by the Tauri shell
 * to Resources/sleepy). Desktop-only: 404 when the env/dir/file is absent, so it
 * ships nothing to the npm CLI. Supports Range so WKWebView's <video> plays it.
 */
export async function handleSleepyVideo(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const mode = url.searchParams.get('mode') || 'idle';
  if (!SLEEPY_MODES.has(mode)) {
    sendError(res, 400, 'bad_mode', 'mode must be idle, sleepy, or sleeps.');
    return;
  }
  const dir = process.env.DREAMCONTEXT_SLEEPY_DIR;
  if (!dir) {
    res.writeHead(404);
    res.end();
    return;
  }
  const file = join(dir, `${mode}.mp4`);
  if (!existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  const size = statSync(file).size;
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    const start = m ? parseInt(m[1], 10) : 0;
    const end = m && m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1,
    });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': size });
    createReadStream(file).pipe(res);
  }
}

/**
 * GET /api/sleepy/anim?mode=idle|sleepy|sleeps — serve the bundled mascot as an
 * animated WebP. Unlike <video>, an <img> autoplays unconditionally in WKWebView
 * (which blocks muted <video> autoplay and offers no Tauri toggle to change it),
 * so the notch mascot animates without a play-button overlay. Desktop-only: 404
 * when the env/dir/file is absent. Whole-file (no Range needed for <img>).
 */
export async function handleSleepyAnim(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const mode = url.searchParams.get('mode') || 'idle';
  if (!SLEEPY_MODES.has(mode)) {
    sendError(res, 400, 'bad_mode', 'mode must be idle, sleepy, or sleeps.');
    return;
  }
  const dir = process.env.DREAMCONTEXT_SLEEPY_DIR;
  const file = dir ? join(dir, `${mode}.webp`) : '';
  if (!file || !existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  const size = statSync(file).size;
  res.writeHead(200, {
    'Content-Type': 'image/webp',
    'Content-Length': size,
    'Cache-Control': 'public, max-age=86400',
  });
  createReadStream(file).pipe(res);
}

/**
 * The SERVER half of a lockstep pair. The HTTP endpoint that used to call this
 * (`POST /api/launcher/capture` with `mode: 'sleep'`) went with the Sleepy notch bar
 * it shared, and the dashboard now runs a consolidation as a real chat session via
 * `dashboard/src/lib/sleepAgent.ts`. This stays because that mirror must not drift:
 * `tests/unit/sleep-subagent-dispatch.test.ts` pins the two texts to each other, and
 * the sub-agent fan-out clause below is the whole reason the pair exists.
 *
 * Build the headless-claude prompt for "Sleep" mode: run a full dreamcontext
 * memory consolidation for THIS project, autonomously, then report a short
 * summary. No user text involved, so nothing to injection-escape.
 *
 * The desktop Sleep button bypasses `dreamcontext sleep start`, so the caller
 * resolves the consolidation depth and passes it in. The prompt injects a
 * destructive-authorization line ONLY at `deep` (per `isDestructiveAllowed`);
 * at light/standard it injects an explicit non-destructive guard so the agent
 * never silently merges/summarize-replaces/deletes knowledge from this path.
 *
 * It also states the sub-agent fan-out in the user's own voice. Claude Code appends
 * "Do not call the AgentTool unless the user requested it" to every Opus 5 system
 * prompt, which outranks SKILL.md and collapsed sleep into inline specialist passes;
 * this prompt IS the user turn, so the request has to be here. Kept in lockstep with
 * the desktop `SLEEP_AGENT_PROMPT` by `tests/unit/sleep-subagent-dispatch.test.ts`.
 */
export function buildSleepPrompt(depth: ConsolidationDepth): string {
  const depthLine = sleepDepthLine(depth);
  return (
    `Think hard. Run a dreamcontext memory consolidation ("sleep") for THIS project ` +
    `now, fully autonomously: never ask a question; anything a person must decide ` +
    `becomes an alert record for them. Run \`dreamcontext sleep start --json\` ` +
    `(add --deep on a deep consolidation), then dispatch via the Agent tool ` +
    `${SLEEP_ROSTER_CLAUSE}, on the model \`sleep start\` prints for it and with the ` +
    `packet path it prints. ${depthLine} I am explicitly requesting that one sub-agent: ` +
    `do NOT run its review inline in your own context. Then close the cycle with ` +
    `\`dreamcontext sleep done "<one-paragraph summary>"\` plus the \`--checked\` and ` +
    `\`--alert\` lines the coordinator returns. When finished, reply with a ` +
    `SHORT GitHub-flavored Markdown summary (a few bullets) of what was consolidated. ` +
    `Keep it concise.`
  );
}

/** The depth line both versions of the sleep prompt carry. */
function sleepDepthLine(depth: ConsolidationDepth): string {
  return isDestructiveAllowed(depth)
    ? `This is a DEEP consolidation: you ARE authorized to perform destructive/expensive ` +
      `knowledge ops (merge-with-delete, summarize-and-replace still-valid detail, archive/` +
      `delete stale files) — but first copy any file you will merge/replace/delete to ` +
      `\`_dream_context/knowledge/.archive/<slug>-<YYYYMMDD>.md\` (create the dir if absent).`
    : `This is a ${depth.toUpperCase()} consolidation: do NOT merge, summarize-and-replace, ` +
      `or delete any knowledge. Only create/extend/retag/tick. If you spot merge or deletion ` +
      `candidates, FLAG them in your report instead of acting on them.`;
}

/** The sleep prompt for a project's memory: V1 (8a99127b4's text and roster) unless the brain is on V2. */
export function buildSleepPromptFor(contextRoot: string, depth: ConsolidationDepth): string {
  return isMemoryV2(contextRoot) ? buildSleepPrompt(depth) : buildSleepPromptV1(depth);
}

/** 8a99127b4's sleep prompt (memory V1): the four specialists in parallel, pinned by the V1 lockstep test. */
export function buildSleepPromptV1(depth: ConsolidationDepth): string {
  const depthLine = sleepDepthLine(depth);
  return (
    `Think hard. Run a dreamcontext memory consolidation ("sleep") for THIS project ` +
    `now, fully autonomously — do NOT ask any questions. Follow the project's ` +
    `dreamcontext sleep/consolidation flow: pin the epoch with \`dreamcontext sleep ` +
    `start\`, reconcile the task/changelog/knowledge/feature files to current truth ` +
    `as warranted (prefer updating existing entities over creating new ones), then ` +
    `close the cycle with \`dreamcontext sleep done "<one-paragraph summary>"\` ` +
    `(add --product-ran when sleep-product ran) to ` +
    `reset the debt. ${depthLine} I am explicitly requesting the sub-agent fan-out: ` +
    `dispatch the sleep specialists as PARALLEL sub-agents via the Agent tool ` +
    `(${SLEEP_ROSTER_CLAUSE_V1}), each on the model \`sleep start\` prints for it — ` +
    `do NOT run those passes inline in your own context. When finished, reply with a ` +
    `SHORT GitHub-flavored Markdown summary (a few bullets) of what was consolidated. ` +
    `Keep it concise.`
  );
}

/**
 * GET /api/launcher/defaults — absolute paths the onboarding quiz prefills with
 * (the user's home + a suggested `~/projects` parent). Read-only, vault-agnostic.
 */
export async function handleLauncherDefaults(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const home = homedir();
  // D6: an existing `projects` folder in any letter case, else `~/Projects` (created on use).
  const defaultParent = projectsParent(home);
  let defaultParentExists = false;
  try {
    defaultParentExists = statSync(defaultParent).isDirectory();
  } catch {
    defaultParentExists = false;
  }
  sendJson(res, 200, { home, defaultParent, defaultParentExists });
}

// ─── Per-project status (exists / update-needed) ────────────────────────────────
//
// The launcher dot is GREEN when a project's installed dreamcontext files are
// current, YELLOW when the project is behind the running CLI (its `setupVersion`
// is older than `dreamcontextVersion()`), and RED when the folder is gone. A yellow
// project is normally on its way: src/lib/project-catch-up.ts brings every project
// up to the installed CLI on its own, and `autoUpdate` says why one is still behind.

export interface VaultStatus {
  name: string;
  path: string;
  /** Folder still on disk? RED dot + removable when false. */
  exists: boolean;
  /** The project's recorded setup version ('0.0.0' when unknown / uninitialised). */
  setupVersion: string;
  /** The running CLI version the project would be brought up to by `update`. */
  latestVersion: string;
  /** True iff the folder exists AND setupVersion is behind latestVersion. */
  needsUpdate: boolean;
  /** Why the automatic update has not finished here; null while nothing is wrong. */
  autoUpdate: Pick<ProjectIssue, 'state' | 'reason'> | null;
  /** True iff the vault ships an identity mark (`_dream_context/assets/logo.*`) —
   *  the card builds the image URL itself via `/api/launcher/logo`. */
  logo: boolean;
  /** The logo file's mtime (ms), or null without one — rides the image URL as a
   *  cache-buster so a logo REPLACED from the launcher shows without a reload. */
  logoStamp: number | null;
  /**
   * ISO timestamp of the last launcher-initiated open, or null when the project
   * has never been opened from the launcher (or predates the field). The Space
   * view maps this onto orbital radius — recent projects sit near the centre.
   */
  lastOpenedAt: string | null;
}

/** Compute one vault's launcher status (pure-ish: reads disk, never throws). */
function computeVaultStatus(v: Vault, latest: string, issues: ProjectUpdatesRecord['issues'] = {}): VaultStatus {
  const exists = existsSync(resolve(v.path));
  let setupVersion = '0.0.0';
  if (exists) {
    try {
      const cfg = readSetupConfig(resolve(v.path));
      if (cfg) {
        setupVersion = cfg.setupVersion || '0.0.0';
      }
    } catch {
      /* leave defaults — a project we can't read is treated as up-to-date */
    }
  }
  const needsUpdate = exists && compareVersions(setupVersion, latest) < 0;
  // Whether the vault ships an identity mark (`_dream_context/assets/logo.*` — the same
  // file convention peer mail reads). A boolean, not bytes: the card builds the image URL
  // itself (`/api/launcher/logo`), and reporting it here spares N speculative 404s.
  const logoFile = exists ? findVaultLogo(join(resolve(v.path), '_dream_context')) : null;
  const issue = issues[resolve(v.path)];
  return {
    name: v.name,
    path: v.path,
    exists,
    setupVersion,
    latestVersion: latest,
    needsUpdate,
    autoUpdate: needsUpdate && issue ? { state: issue.state, reason: issue.reason } : null,
    logo: logoFile !== null,
    logoStamp: logoFile ? Math.round(logoFile.mtimeMs) : null,
    lastOpenedAt: typeof v.lastOpenedAt === 'string' ? v.lastOpenedAt : null,
  };
}

/**
 * GET /api/launcher/logo?vault=<name> — a registered vault's logo bytes, for `<img src>`.
 *
 * Vault-agnostic and gated only on REGISTRATION: unlike `/api/peer/logo` (which serves
 * ANOTHER vault's file and therefore rides the federation consent line), this serves the
 * user their own registry — the same trust level as `/launcher/status` printing every
 * project's path.
 */
export async function handleLauncherLogo(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const url = new URL(req.url ?? '', 'http://localhost');
  const name = (url.searchParams.get('vault') ?? '').trim();
  const vault = listVaults().find((v) => v.name === name);
  if (!vault) {
    sendError(res, 404, 'unknown_vault', `No registered vault "${name}".`);
    return;
  }
  const logo = findVaultLogo(join(resolve(vault.path), '_dream_context'));
  if (!logo) {
    sendError(res, 404, 'no_logo', `${vault.name} has no logo (assets/logo.png in its vault).`);
    return;
  }
  try {
    const bytes = readFileSync(logo.path);
    res.writeHead(200, {
      'Content-Type': logo.mime,
      'Content-Length': bytes.length,
      // A logo may be an SVG: navigated to directly it stays inert (no script, opaque origin).
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      // `ts` is the file's mtime (the status payload's `logoStamp`): a replaced logo gets a new
      // URL, so a stamped one is kept for good and never re-downloaded on a page change (owner
      // 2026-11-21). An unstamped request keeps the short TTL of the peer logo.
      'Cache-Control': url.searchParams.has('ts') ? 'private, max-age=31536000, immutable' : 'private, max-age=300',
    });
    res.end(bytes);
  } catch (err) {
    console.error('[launcher] logo read failed:', err);
    sendError(res, 500, 'logo_failed', 'Failed to read the logo.');
  }
}

/** A logo is an icon, not a photo shoot — 5 MB is already generous for a 128px mark. */
const MAX_LOGO_BYTES = 5 * 1024 * 1024;

/**
 * POST /api/launcher/logo?vault=<name> — SET a registered vault's logo from the launcher:
 * the picked file's bytes land as `_dream_context/assets/logo.<ext>`, which IS the whole
 * convention (`findVaultLogo`), so every surface that reads it — launcher cards, Space
 * chips, the chat `@` picker, peer rows, envoy avatars — picks it up with zero further
 * wiring.
 *
 * The image is identified by MAGIC BYTES, never the client's content-type: this route
 * writes into a vault the user will later commit, so only a verified raster
 * (png/jpeg/webp) is accepted and it gets its canonical extension. An SVG can still be
 * used by dropping the file in by hand; the upload path stays strict. Every other
 * `logo.*` candidate is deleted first — a stale `logo.png` would shadow a freshly
 * written `logo.webp` (candidate order is preference order).
 */
export async function handleLauncherLogoSet(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const url = new URL(req.url ?? '', 'http://localhost');
  const name = (url.searchParams.get('vault') ?? '').trim();
  const vault = listVaults().find((v) => v.name === name);
  if (!vault) {
    sendError(res, 404, 'unknown_vault', `No registered vault "${name}".`);
    return;
  }
  const root = resolve(vault.path);
  if (!existsSync(root)) {
    sendError(res, 400, 'vault_gone', `${vault.name}'s folder no longer exists on disk.`);
    return;
  }

  // Capped streaming read, same discipline as the agent-drop route: never buffer more
  // than the limit, so a huge upload cannot OOM the server.
  const buf = await new Promise<Buffer | null>((resolvePromise) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: Buffer | null) => { if (!done) { done = true; resolvePromise(v); } };
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_LOGO_BYTES) {
        sendError(res, 413, 'too_large', 'Logo exceeds the 5 MB limit.');
        req.destroy();
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
  if (!buf) return; // 413 already sent, or read error
  if (buf.length === 0) {
    sendError(res, 400, 'empty', 'No image data was received.');
    return;
  }

  // `logo.gif` is no candidate (`vault-logo.ts`): written, it would delete the old logo and
  // show nothing.
  const sniffed = sniffImageType(buf);
  if (!sniffed || sniffed === 'image/gif') {
    sendError(res, 400, 'not_an_image', 'The file is not a PNG, JPEG or WebP image.');
    return;
  }

  const contextRoot = join(root, '_dream_context');
  const assetsDir = join(contextRoot, 'assets');
  try {
    mkdirSync(assetsDir, { recursive: true });
    // Clear every candidate BEFORE writing, so the new file cannot be shadowed by an
    // old one earlier in the preference order.
    for (const candidate of vaultLogoCandidates(contextRoot)) {
      try { rmSync(candidate, { force: true }); } catch { /* a locked loser shouldn't abort the set */ }
    }
    writeFileSync(join(assetsDir, `logo${EXT_BY_IMAGE_TYPE[sniffed]}`), buf);
  } catch (err) {
    console.error('[launcher] logo write failed:', err);
    sendError(res, 500, 'write_failed', 'Could not write the logo into the vault.');
    return;
  }

  const logo = findVaultLogo(contextRoot);
  sendJson(res, 200, { ok: true, logo: logo !== null, logoStamp: logo ? Math.round(logo.mtimeMs) : null });
}

/**
 * POST /api/launcher/logo/remove?vault=<name> — REMOVE a registered vault's logo: every
 * `logo.*` candidate goes, so no shadowed file surfaces in its place. Only those fixed names
 * under a registered vault, never a path from the request.
 */
export async function handleLauncherLogoRemove(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const url = new URL(req.url ?? '', 'http://localhost');
  const name = (url.searchParams.get('vault') ?? '').trim();
  const vault = listVaults().find((v) => v.name === name);
  if (!vault) {
    sendError(res, 404, 'unknown_vault', `No registered vault "${name}".`);
    return;
  }
  const contextRoot = join(resolve(vault.path), '_dream_context');
  try {
    for (const candidate of vaultLogoCandidates(contextRoot)) rmSync(candidate, { force: true });
  } catch (err) {
    console.error('[launcher] logo remove failed:', err);
    sendError(res, 500, 'remove_failed', 'Could not remove the logo from the vault.');
    return;
  }
  sendJson(res, 200, { ok: true, logo: false, logoStamp: null });
}

/**
 * GET /api/launcher/status — per-vault freshness for the launcher cards. Read-only
 * and vault-agnostic (launcher mode). Each entry says whether the folder still
 * exists, the project's `setupVersion`, the running CLI version, and whether an
 * in-project `dreamcontext update` is warranted.
 */
export async function handleLauncherStatus(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const latest = dreamcontextVersion();
  const issues = readProjectUpdatesRecord()?.issues;
  const vaults = listVaults().map((v) => computeVaultStatus(v, latest, issues));
  sendJson(res, 200, { vaults, latestVersion: latest });
}

/**
 * POST /api/launcher/touch — stamp `lastOpenedAt` on a vault. The Space launcher
 * fires this when it opens a project window, so orbital radius (recency) reflects
 * real use. Mutation; behind the CSRF guard. STRICT-PICK: only `name` is read.
 * An unknown name is NOT an error — recency is decoration, and failing the open
 * flow over a bookkeeping write would be a bad trade.
 */
export async function handleLauncherTouch(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    sendError(res, 400, 'invalid_name', 'name must be a non-empty string.');
    return;
  }
  const touched = touchVault(name);
  sendJson(res, 200, { ok: true, touched });
}

/**
 * POST /api/launcher/unregister — drop a vault from the global registry (e.g. a
 * deleted project the launcher still shows). Mutation; behind the CSRF guard.
 * STRICT-PICK: only `name` is read. `removeVault` is idempotent and never throws,
 * so a stale/duplicate request still returns the (refreshed) list. Does NOT touch
 * the project folder — only the registry entry.
 */
export async function handleLauncherUnregister(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    sendError(res, 400, 'invalid_name', 'name must be a non-empty string.');
    return;
  }
  const path = listVaults().find((v) => v.name === name)?.path ?? null;
  const removed = removeVault(name);
  // D12: removing the first project turns the marker's `pending` null (the file stays).
  if (removed && path) clearPending(path);
  sendJson(res, 200, { removed, vaults: listVaults() });
}

/**
 * POST /api/launcher/update — run `dreamcontext update` inside a registered
 * project to refresh its installed skills/agents/hooks to the running CLI's
 * shipped version (the per-project counterpart to a CLI upgrade). Mutation;
 * behind the CSRF guard. STRICT-PICK: only `name` is read. Spawns the bundled
 * CLI in a child process with an explicit `cwd` (the same no-shell pattern as
 * scaffold) — the long-lived server never mutates its own `process.cwd()`.
 */
export async function handleLauncherUpdate(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    sendError(res, 400, 'invalid_name', 'name must be a non-empty string.');
    return;
  }
  const vault = listVaults().find((v) => v.name === name);
  if (!vault) {
    sendError(res, 400, 'unknown_vault', `No registered vault named "${name}".`);
    return;
  }
  const target = resolve(vault.path);
  if (!existsSync(target)) {
    sendError(res, 400, 'missing_vault', `Vault path no longer exists: ${target}`);
    return;
  }
  // The automatic catch-up and `upgrade` share this lock: two `update`s never meet in a project.
  if (!acquireProjectUpdatesLock()) {
    sendError(res, 409, 'update_running', 'Projects are being updated right now. Try again in a moment.');
    return;
  }
  try {
    // `update` now exits non-zero when it could not do its job (e.g. no
    // installed platform), which `defaultCliRunner` surfaces as a rejection.
    // Catch it HERE rather than letting it reach the outer handler: the child's
    // "Command failed: …" string is the worst available description of what went
    // wrong, and the status check below already distinguishes the two real
    // causes by name. Hold the message, diagnose first, report second.
    let updateError: string | null = null;
    try {
      await defaultCliRunner(['update'], target);
    } catch (err) {
      updateError = err instanceof Error ? err.message : 'unknown error';
    }
    const latest = dreamcontextVersion();
    const status = computeVaultStatus(vault, latest);
    // VERIFY, don't assume. A vault can also come out of a zero-exit `update`
    // still stale (a migration that did not finish), so the exit code alone —
    // in either direction — is not evidence about what happened here. Without
    // this check the launcher reports success, the dot stays yellow, and
    // "Update all" claims to have fixed projects it never touched.
    if (status.needsUpdate) {
      // Two very different causes, and guessing between them actively hurts.
      // This message used to assert the platform one unconditionally, so a fully
      // installed vault whose real blocker was a pinned migration got told to run
      // `install-skill` — advice that does not touch the actual problem, on the
      // command that historically stranded vaults by stamping past migrations.
      // `setupVersion` only advances on a fully-clean migration run, so on an
      // installed project a surviving drift IS a migration that did not finish.
      const detail = detectInstalledPlatforms(target).length === 0
        ? 'The project has no installed agent platform — run `dreamcontext install-skill` in it.'
        : 'Its agent platform is installed, so a migration did not complete — `setupVersion` '
          + 'stays pinned until one runs clean. Run `dreamcontext update` in the project to see '
          + 'which step failed, and `dreamcontext migrations pending` for work an agent still owes.';
      sendError(
        res,
        500,
        'update_incomplete',
        `Update ran but "${name}" is still on v${status.setupVersion} (expected v${latest}). ${detail}`,
      );
      return;
    }
    if (updateError !== null) {
      // Non-zero exit, yet the vault reads as current: something failed that
      // `setupVersion` does not measure (a pack refresh, a stale-file delete).
      // Report it — claiming success on a command that failed is the habit this
      // whole path exists to break.
      sendError(res, 500, 'update_failed', `Update failed: ${updateError}`);
      return;
    }
    sendJson(res, 200, { ok: true, status });
  } catch (err) {
    console.error('[launcher] update failed:', err);
    const detail = err instanceof Error ? err.message : 'unknown error';
    sendError(res, 500, 'update_failed', `Update failed: ${detail}`);
  } finally {
    releaseProjectUpdatesLock();
  }
}

// ─── Full-machine upgrade (CLI + desktop app + every project, in one job) ────────
//
// The header "Update available" badge triggers this. The job itself (`dreamcontext upgrade
// --yes` as ONE singleton background run) lives in src/server/upgrade-job.ts, shared with the
// desktop app's scheduled self-update so there is one upgrade path, not two.

/**
 * POST /api/launcher/upgrade — start (or no-op re-attach to) the one-shot full
 * upgrade. Mutation; behind the CSRF guard. Vault-agnostic. Returns immediately
 * with `{ ok, state: 'running' }`; progress is polled via `/upgrade/status`.
 */
export async function handleLauncherUpgrade(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const started = startUpgradeRun({ trigger: 'manual' });
  if ('error' in started) {
    sendError(res, 500, 'no_cli', 'Could not locate the dreamcontext CLI entry to upgrade.');
    return;
  }
  // Reflect the ACTUAL state: a synchronous spawn failure already flipped the run to 'error',
  // so don't hardcode 'running' (that made the badge show a spinner for one poll cycle before
  // /upgrade/status corrected it).
  sendJson(res, 200, { ok: started.run.state !== 'error', state: started.run.state });
}

/**
 * GET /api/launcher/upgrade/status — poll the background upgrade job. Returns
 * `idle` when none has run this server lifetime, else its live state + log tail.
 * Read-only, vault-agnostic.
 */
export async function handleLauncherUpgradeStatus(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const upgradeRun = getUpgradeRun();
  if (!upgradeRun) {
    sendJson(res, 200, { state: 'idle', output: '' });
    return;
  }
  sendJson(res, 200, { state: upgradeRun.state, output: upgradeRun.output.trim() });
}

// ─── Automatic dreamcontext updates (Settings → This machine) ──────────────────────

/** What Settings shows: the switch, what else turns it off, and the last recorded outcome. */
export function selfUpdateView(home?: string, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  return {
    // The switch is its marker alone; an env opt-out is reported beside it, never as its state
    // (reading it through selfUpdateDisabledBy hid the marker whenever a variable was set).
    enabled: !selfUpdateMarkerOff(home),
    disabledBy: selfUpdateDisabledBy(env, home),
    desktop: process.env.DREAMCONTEXT_DESKTOP === '1',
    record: readSelfUpdateRecord(home),
    logPath: selfUpdateLogPath(home),
  };
}

/** GET /api/launcher/self-update — the automatic-update switch and the last result. Read-only. */
export async function handleLauncherSelfUpdateGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  sendJson(res, 200, selfUpdateView());
}

/** POST /api/launcher/self-update `{ enabled }` — flip the switch (a marker file in
 *  ~/.dreamcontext). Mutation; behind the CSRF guard. */
export async function handleLauncherSelfUpdatePost(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (typeof body?.enabled !== 'boolean') {
    sendError(res, 400, 'invalid_body', '`enabled` must be true or false.');
    return;
  }
  setSelfUpdateEnabled(body.enabled);
  sendJson(res, 200, selfUpdateView());
}

// ─── Update channel (Settings → This machine → "Beta programı", plan npmsiz-beta C10) ──────

const SEMVER = /^\d+\.\d+\.\d+$/;
/** The newest stable release's version, asked of GitHub at most every 6 h; a failed or empty
 *  answer (null = not known) is asked again after 5 min, so one offline moment does not hide the
 *  "stays until stable catches up" line for 6 h. */
let stableCache: { version: string | null; at: number } | null = null;
let stableInFlight: Promise<void> | null = null;
const STABLE_TTL_MS = 6 * 60 * 60_000;
const STABLE_RETRY_MS = 5 * 60_000;
const STABLE_WAIT_MS = 3_000;

/** Tests only: forget the cached stable version. */
export function resetStableVersionCache(): void { stableCache = null; stableInFlight = null; }

async function latestStableVersion(fetchRelease: () => Promise<{ tag_name: string } | null>): Promise<string | null> {
  if (stableCache && Date.now() - stableCache.at < (stableCache.version ? STABLE_TTL_MS : STABLE_RETRY_MS)) return stableCache.version;
  stableInFlight ??= fetchRelease()
    .then((r) => { const v = r ? versionFromTag(r.tag_name) : null; stableCache = { version: v && SEMVER.test(v) ? v : null, at: Date.now() }; })
    .catch(() => { stableCache = { version: null, at: Date.now() }; })
    .finally(() => { stableInFlight = null; });
  // The Settings row never waits on a slow network: the line fills in on the next poll.
  await Promise.race([stableInFlight, new Promise((r) => setTimeout(r, STABLE_WAIT_MS))]);
  return stableCache?.version ?? null;
}

/** The running app's version: the shell says it; else the CLI-installed app's manifest. */
function runningAppVersion(env: NodeJS.ProcessEnv = process.env, home?: string): string | null {
  const v = env.DREAMCONTEXT_APP_VERSION ?? readAppManifest(home)?.version ?? null;
  return v && SEMVER.test(v) ? v : null;
}

/** The commit this bundle was built from (stamped by tsup); null when unstamped or malformed. */
function runningBuild(): string | null {
  const b = process.env.DREAMCONTEXT_BUILD_COMMIT;
  return typeof b === 'string' && /^[0-9a-f]{7,40}$/.test(b) ? b : null;
}

/** What the Beta row shows: the channel, and whether the build in place stays until stable passes it. */
export async function updateChannelView(opts: {
  home?: string; env?: NodeJS.ProcessEnv; fetchRelease?: () => Promise<{ tag_name: string } | null>;
} = {}): Promise<Record<string, unknown>> {
  const env = opts.env ?? process.env;
  const recorded = hasUpdateChannelRecord(opts.home) ? readUpdateChannel(opts.home) : null;
  const appVersion = runningAppVersion(env, opts.home);
  // Only off Beta does the stable version matter: it says why nothing installs yet, and with no
  // record it decides the channel (an app ahead of stable follows beta, as the updater does).
  const stableVersion = recorded !== 'beta' && appVersion
    ? await latestStableVersion(opts.fetchRelease ?? (() => fetchLatestRelease()))
    : null;
  const channel = effectiveUpdateChannel(recorded, appVersion, stableVersion, compareVersions);
  const staysUntilStable = channel === 'stable' && !!(appVersion && stableVersion && compareVersions(appVersion, stableVersion) > 0);
  // `version` is what the label names: the app's own, else this CLI's (a browser or terminal dashboard).
  const version = appVersion ?? dreamcontextVersion();
  // A newer bundle already on disk than the one running: an update landed, a restart finishes it.
  const manifest = readAppManifest(opts.home);
  const onDisk = manifest && existsSync(manifest.path) ? readBundleVersion(manifest.path) : null;
  const restartToFinish = !!(appVersion && onDisk && SEMVER.test(onDisk) && compareVersions(onDisk, appVersion) > 0);
  return {
    channel, appVersion, version, build: runningBuild(), stableVersion, staysUntilStable, desktop: env.DREAMCONTEXT_DESKTOP === '1',
    source: manifest?.source ?? null, lastCheck: readAppUpdateCheck(opts.home), restartToFinish, installedVersion: restartToFinish ? onDisk : null,
  };
}

/**
 * Settings › Software update's "Check for updates" and the app menu's "Check for Updates…": compare
 * the app on disk with its channel's newest release now. Newer → the install runs in a detached
 * `dreamcontext app update` (download, checksum, minisign, replace; never in the server's own
 * thread), which records its outcome; the card follows the record. A second click while one
 * install is on its way starts nothing.
 */
export async function runAppUpdateCheck(opts: {
  home?: string;
  resolve?: typeof resolveUpdateRelease;
  spawnUpdate?: () => void;
  now?: () => number;
} = {}): Promise<AppUpdateCheck> {
  const now = opts.now ?? Date.now;
  const prev = readAppUpdateCheck(opts.home);
  if (installInFlight(prev, now())) return prev!;
  const manifest = readAppManifest(opts.home);
  const running = (manifest && existsSync(manifest.path) && readBundleVersion(manifest.path)) || manifest?.version || dreamcontextVersion();
  const { channel, release } = await (opts.resolve ?? resolveUpdateRelease)(running, { home: opts.home });
  const published = release ? versionFromTag(release.tag_name) : null;
  const base = { checkedAt: now(), running, published, channel };
  let check: AppUpdateCheck;
  if (!published || !SEMVER.test(published)) {
    check = { ...base, published: null, state: 'error', message: `The ${channel} update feed could not be read. Check your connection and try again.` };
  } else if (compareVersions(running, published) >= 0) {
    check = { ...base, state: 'current' };
  } else if (!manifest) {
    check = { ...base, state: 'error', message: `${published} is out. This app was not installed through dreamcontext, so download it from the release page.` };
  } else {
    check = { ...base, state: 'installing' };
  }
  writeAppUpdateCheck(check, opts.home);
  if (check.state === 'installing') (opts.spawnUpdate ?? defaultAppUpdateSpawner)();
  return check;
}

/** POST /api/launcher/app-update-check: run the check now; answers the refreshed Settings view. */
export async function handleLauncherAppUpdateCheckPost(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  try {
    await runAppUpdateCheck();
  } catch (e) {
    sendError(res, 500, 'check_failed', (e as Error).message);
    return;
  }
  sendJson(res, 200, await updateChannelView());
}

/** GET /api/launcher/beta-features — `{ on }`: the beta-only surfaces are shown on this Mac (its
 *  update channel record says Beta; stable cut 2026-12-21). Read-only, the same switch the server's
 *  own beta-only routes read. */
export async function handleLauncherBetaFeaturesGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  sendJson(res, 200, { on: betaFeaturesOn() });
}

/** GET /api/launcher/update-channel — the Beta switch and what it means right now. Read-only. */
export async function handleLauncherUpdateChannelGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  sendJson(res, 200, await updateChannelView());
}

/**
 * POST /api/launcher/update-channel `{ channel: "stable" | "beta" }` — the owner's own click in
 * the desktop app only (`fromOwnerPage`: the shell's owner key). A loopback `curl` from an agent
 * passes the CSRF guard (no Origin), so without the key it could move the Mac to Beta.
 */
export async function handleLauncherUpdateChannelPost(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  if (!fromOwnerPage(req)) {
    sendError(res, 403, 'owner_page_only', ownerRefusalMessage(req, 'Only your own click in the dreamcontext app can change the update channel.'));
    return;
  }
  const body = await parseJsonBody(req);
  if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || !isUpdateChannel(body.channel)) {
    sendError(res, 400, 'invalid_body', '`channel` must be "stable" or "beta".');
    return;
  }
  try {
    setUpdateChannel(body.channel);
  } catch (e) {
    sendError(res, 409, 'not_written', (e as Error).message);
    return;
  }
  sendJson(res, 200, await updateChannelView());
}

/**
 * De-dup guard for concurrent relaunch arms. The desktop app is multi-window, and
 * the update relaunch banner mounts in EVERY window — so an upgrade can make N
 * windows each POST here within the same tick. Arming N detached `sleep 2; open`
 * children is wasteful (and races N `quitApp()`), so once one is armed we
 * report success for the rest without spawning again. Time-boxed (not a latch) so
 * a manual retry after a relaunch that failed to actually quit still works. The
 * value naturally resets to 0 on the fresh process after a successful relaunch.
 */
let lastRelaunchArmedAt = 0;
const RELAUNCH_ARM_TTL_MS = 10_000;

/**
 * POST /api/launcher/relaunch — relaunch the installed desktop app so a freshly
 * upgraded CLI/app bundle takes effect. Mutation; behind the CSRF guard.
 *
 * The frontend calls this, then closes its own window; closing the last window
 * quits the app, which tears down THIS server (via the parent-death watchdog +
 * Rust process-group reap). So we detach a `sleep 2 && open <app>` into its OWN
 * session (`detached` + `unref`) — a new process group that ESCAPES the reap —
 * which re-opens the swapped bundle after the old process has quit and released
 * it. No-op (reports `app_not_installed`) outside an installed app.
 */
export async function handleLauncherRelaunch(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const manifest = readAppManifest();
  const appPath = manifest?.path;
  if (!appPath || !existsSync(appPath)) {
    sendJson(res, 200, { ok: false, reason: 'app_not_installed' });
    return;
  }
  // Already armed by another window in the last few seconds → don't arm a second
  // `open`; the pending one will reopen the app for everyone. Report success.
  const now = Date.now();
  if (now - lastRelaunchArmedAt < RELAUNCH_ARM_TTL_MS) {
    sendJson(res, 200, { ok: true, alreadyArmed: true });
    return;
  }
  try {
    // `$0` is the bundle path positional — never interpolated into the string.
    const child = spawn('/bin/sh', ['-c', 'sleep 2; open "$0"', appPath], {
      detached: true,
      stdio: 'ignore',
    });
    lastRelaunchArmedAt = now;
    // Detached + unref'd: a LATE (async) spawn 'error' has no listener otherwise and would
    // crash this long-lived server as an uncaughtException. Best-effort relaunch — there's
    // nothing to recover once detached, so just swallow it (matches the upgrade child above).
    child.on('error', () => { /* relaunch failed; the user reopens the app manually */ });
    child.unref();
    sendJson(res, 200, { ok: true });
  } catch (err) {
    sendJson(res, 200, { ok: false, reason: err instanceof Error ? err.message : 'spawn failed' });
  }
}

// ─── Federation graph (cross-vault relationship network) ────────────────────────
//
// The launcher renders an interactive network of all registered vaults and the
// "reads" edges between them. A directed edge A→B means "A reads B" — A's
// `--connected` recall reaches into B's corpus. Per the federation model
// (federation-recall.ts), that holds iff A's connection to B has direction
// `out` or `both`. Drawing the wire IS the consent — there is no second opt-in
// on the target, so every edge the graph reports is a live one.

export interface FederationEdge {
  /** Reader vault name (the source of the "reads" arrow). */
  source: string;
  /** Source vault that is read. */
  target: string;
}

/**
 * GET /api/launcher/federation-graph — nodes (every registered vault, with its
 * launcher status) + directed "reads" edges derived from each vault's
 * `out`/`both` connections. Read-only and vault-agnostic. Reciprocal edges
 * (A→B and B→A) are both emitted; the frontend renders the pair as a two-way link.
 */
export async function handleLauncherFederationGraph(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const latest = dreamcontextVersion();
  const vaults = listVaults();
  const nodes = vaults.map((v) => computeVaultStatus(v, latest));
  const known = new Set(vaults.map((v) => v.name));

  const edges: FederationEdge[] = [];
  // Raw per-vault directions so the frontend can derive BOTH the live-read wires
  // (out/both) and the digest-sync wires ("to listens to from"
  // = from out/both->to AND to in/both->from).
  const connections: { from: string; to: string; direction: ConnectionDirection }[] = [];
  const seen = new Set<string>();
  for (const v of vaults) {
    if (!existsSync(resolve(v.path))) continue; // a dead vault can't host live edges
    const conns = listConnections(join(resolve(v.path), '_dream_context'));
    for (const c of conns) {
      if (!known.has(c.vault)) continue; // peer no longer registered
      if (c.status === 'stale') continue;
      connections.push({ from: v.name, to: c.vault, direction: c.direction });
      // A "reads" edge: this vault reaches across `out`/`both` peers.
      if (c.direction !== 'out' && c.direction !== 'both') continue;
      const key = `${v.name} ${c.vault}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: v.name, target: c.vault });
    }
  }

  sendJson(res, 200, { nodes, edges, connections, latestVersion: latest });
}

/**
 * POST /api/launcher/connection — create a "reads" edge from one vault to another
 * ("from reads to"), stored as an `out` connection on the FROM vault. Mutation;
 * behind the CSRF guard. STRICT-PICK: only `from` and `to` are read. Validation
 * (unknown peer, self-connect) maps to 400 via `addConnection`'s `VaultError`.
 */
export async function handleLauncherConnectionCreate(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const from = typeof body.from === 'string' ? body.from.trim() : '';
  const to = typeof body.to === 'string' ? body.to.trim() : '';
  if (!from || !to) {
    sendError(res, 400, 'invalid_body', 'from and to must be non-empty strings.');
    return;
  }
  const fromVault = listVaults().find((v) => v.name === from);
  if (!fromVault) {
    sendError(res, 400, 'unknown_vault', `No registered vault named "${from}".`);
    return;
  }
  const fromRoot = join(resolve(fromVault.path), '_dream_context');
  try {
    // Merge, don't clobber: if `from` already accepts `to` (`in`), adding the
    // read makes it `both` rather than overwriting the consent.
    const cur = dirToward(fromRoot, to);
    addConnection(fromRoot, from, to, addOut(cur?.dir ?? null), cur?.topics ?? null);
    sendJson(res, 200, { ok: true });
  } catch (err) {
    if (err instanceof VaultError) {
      sendError(res, 400, 'invalid_connection', err.message);
      return;
    }
    console.error('[launcher] connection create failed:', err);
    sendError(res, 500, 'connection_failed', 'Failed to create connection.');
  }
}

/**
 * POST /api/launcher/connection/remove — drop the "reads" edge from `from` to
 * `to`. Mutation; behind the CSRF guard. STRICT-PICK. `removeConnection` is
 * idempotent and never throws, so removing a non-existent edge still 200s.
 */
export async function handleLauncherConnectionRemove(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const from = typeof body.from === 'string' ? body.from.trim() : '';
  const to = typeof body.to === 'string' ? body.to.trim() : '';
  if (!from || !to) {
    sendError(res, 400, 'invalid_body', 'from and to must be non-empty strings.');
    return;
  }
  const fromVault = listVaults().find((v) => v.name === from);
  if (!fromVault) {
    sendError(res, 400, 'unknown_vault', `No registered vault named "${from}".`);
    return;
  }
  // resolveVaultContextRoot would re-validate the folder; we only need the path.
  const fromRoot = join(resolve(fromVault.path), '_dream_context');
  // Drop the A→B ordered relationship: remove A's `out` component (kills the
  // live read) AND B's `in` consent toward A (kills "B listens to A"). A's own
  // `in` toward B (a separate B→A relationship) is preserved.
  const a = dirToward(fromRoot, to);
  if (a) applyDir(fromRoot, from, to, dropOut(a.dir), a.topics);
  const toRoot = vaultRoot(to);
  if (toRoot) {
    const b = dirToward(toRoot, from);
    if (b) applyDir(toRoot, to, from, dropIn(b.dir), b.topics);
  }
  sendJson(res, 200, { ok: true, removed: true });
}

// ─── Direction algebra (out/in/both compose & decompose) ─────────────────────
// `out` = "I share to + read" the peer; `in` = "I accept the peer's digest".
// The launcher is cross-vault, so it can set BOTH sides of a consented sync in
// one action (a per-vault Settings panel can only edit its own side).
type Dir = 'out' | 'in' | 'both';
const addOut = (d: Dir | null): Dir => (d === 'in' || d === 'both' ? 'both' : 'out');
const addIn = (d: Dir | null): Dir => (d === 'out' || d === 'both' ? 'both' : 'in');
const dropOut = (d: Dir): Dir | null => (d === 'both' ? 'in' : d === 'in' ? 'in' : null);
const dropIn = (d: Dir): Dir | null => (d === 'both' ? 'out' : d === 'out' ? 'out' : null);

/** The vault's stored direction toward `peer` (+ its topics), or null. */
function dirToward(root: string, peer: string): { dir: Dir; topics: string[] | null } | null {
  const c = listConnections(root).find((x) => x.vault === peer);
  return c ? { dir: c.direction as Dir, topics: c.topics } : null;
}

/** Resolve a registered vault's `_dream_context` root, or null if unregistered. */
function vaultRoot(name: string): string | null {
  const v = listVaults().find((x) => x.name === name);
  return v ? join(resolve(v.path), '_dream_context') : null;
}

/** Set (or remove when `next` is null) `fromName`'s connection direction to `peer`. */
function applyDir(
  fromRoot: string,
  fromName: string,
  peer: string,
  next: Dir | null,
  topics: string[] | null,
): void {
  if (next === null) removeConnection(fromRoot, peer);
  else addConnection(fromRoot, fromName, peer, next, topics);
}

/**
 * POST /api/launcher/sync — establish a consented digest sync so `to` listens to
 * `from`'s changes: at sleep, `from` pushes its new knowledge into `to`'s inbox.
 * Sets BOTH sides atomically — `from`:out→to (share) AND `to`:in→from (consent).
 * Mutation; CSRF-guarded; STRICT-PICK (`from`, `to`). VaultError → 400.
 */
export async function handleLauncherSyncCreate(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const from = typeof body.from === 'string' ? body.from.trim() : '';
  const to = typeof body.to === 'string' ? body.to.trim() : '';
  if (!from || !to) {
    sendError(res, 400, 'invalid_body', 'from and to must be non-empty strings.');
    return;
  }
  const fromRoot = vaultRoot(from);
  const toRoot = vaultRoot(to);
  if (!fromRoot) {
    sendError(res, 400, 'unknown_vault', `No registered vault named "${from}".`);
    return;
  }
  if (!toRoot) {
    sendError(res, 400, 'unknown_vault', `No registered vault named "${to}".`);
    return;
  }
  try {
    const a = dirToward(fromRoot, to);
    addConnection(fromRoot, from, to, addOut(a?.dir ?? null), a?.topics ?? null);
    const b = dirToward(toRoot, from);
    addConnection(toRoot, to, from, addIn(b?.dir ?? null), b?.topics ?? null);
    sendJson(res, 200, { ok: true });
  } catch (err) {
    if (err instanceof VaultError) {
      sendError(res, 400, 'invalid_connection', err.message);
      return;
    }
    console.error('[launcher] sync create failed:', err);
    sendError(res, 500, 'sync_failed', 'Failed to enable sync.');
  }
}

/**
 * POST /api/launcher/sync/remove — stop `to` listening to `from` by dropping
 * `to`'s `in` consent toward `from`. Leaves `from`'s `out` (the live read) intact.
 * Idempotent; never throws. STRICT-PICK (`from`, `to`).
 */
export async function handleLauncherSyncRemove(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  _contextRoot: string | null,
): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.');
    return;
  }
  const from = typeof body.from === 'string' ? body.from.trim() : '';
  const to = typeof body.to === 'string' ? body.to.trim() : '';
  if (!from || !to) {
    sendError(res, 400, 'invalid_body', 'from and to must be non-empty strings.');
    return;
  }
  const toRoot = vaultRoot(to);
  if (toRoot) {
    const b = dirToward(toRoot, from);
    if (b) applyDir(toRoot, to, from, dropIn(b.dir), b.topics);
  }
  sendJson(res, 200, { ok: true });
}

