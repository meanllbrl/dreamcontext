import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveGitHubCredential, type GitHubCredential } from './auth-store.js';
import { readBrainLocal, readSetupConfig, updateSetupConfig, writeBrainLocal, type SetupConfig } from '../setup-config.js';
import * as git from './git.js';
import { ensureGitignoreEntries } from '../gitignore.js';

/**
 * Brain-sync resolve + local-artifact + lock + token resolver. The brain always
 * lives inside the code repo (`_dream_context/`); cloud sync pushes the WHOLE
 * project (`full-repo` mode) to the project's own `origin`, or commits locally
 * only (`in-tree`). After any clone/pull, local-only artifacts stay gitignored.
 */

/** M1 author-tiering fallback — a commit never fails on a missing git identity. */
export const FALLBACK_AUTHOR = { name: 'dreamcontext-sync', email: 'noreply@dreamcontext.local' };

// ─── D. Token resolution — resolveBrainSyncToken ────────────────────────────

/**
 * The brain sync credential: C1 (`resolveGitHubCredential`, auth-store.ts) for purpose
 * `brain`. This project's own token (unless demoted for brain sync) → the app's sign-in →
 * env. Kept as a named entry point because the sync engine injects it.
 */
export function resolveBrainSyncToken(projectRoot: string): GitHubCredential | null {
  return resolveGitHubCredential({ projectRoot, purpose: 'brain' });
}

// ─── A/B. Mode resolution ────────────────────────────────────────────────────

export function resolveMode(config: SetupConfig | null | undefined): 'in-tree' | 'full-repo' {
  return config?.brainRepo?.mode === 'full-repo' ? 'full-repo' : 'in-tree';
}

// ─── Stale-config self-heal — healStaleBrainConfig ──────────────────────────

/**
 * Migrate the pre-b45adb4 config-model drift: a project with
 * `brainRepo: { enabled: true, mode: 'in-tree' }` renders DISHONESTLY — Settings
 * reads `enabled:true` ("sync on + connected repo") while the sidebar reads the
 * MODE (`in-tree` → `hasRemote:false` → "Set up team sync"), and `in-tree` never
 * pushes, so sync is effectively OFF despite the "on" UI. That combo is a legacy
 * artifact: the old toggle wrote only `enabled` and a separate `/api/brain/scope`
 * endpoint flipped `mode` independently; when the `separate` mode was removed
 * (b45abd4) no migration was written. Current code can't PRODUCE this state
 * (enable sets `full-repo`, disable sets `in-tree` atomically), but old configs
 * still carry it.
 *
 * The heal, run idempotently on the dashboard/CLI status read path:
 *  - origin EXISTS → PROMOTE to `full-repo` (what "enabled" means today — the only
 *    pushing mode), lay the gitignore-first machine-local excludes, and persist.
 *    The UI now honestly shows on + connected + actually syncing. This is exactly
 *    the side-effect the master toggle's "enable" already performs.
 *  - no origin → COERCE `enabled:false`, so the toggle renders an honest OFF
 *    (full-repo can't push without an origin, so "on" would still be a lie).
 *
 * Touches ONLY the exact stale combo — every other config (disabled, already
 * `full-repo`, no `brainRepo`) is returned untouched, so a healthy config never
 * triggers a git lookup or a write. Returns the (possibly rewritten) config so
 * the caller reads truth on the same request.
 */
export function healStaleBrainConfig(
  projectRoot: string,
  config: SetupConfig | null,
  gitModule: Pick<typeof git, 'isGitRepo' | 'getRemoteUrl'> = git,
): SetupConfig | null {
  const brainRepo = config?.brainRepo;
  // The dishonest combo is EXACTLY explicit `enabled:true` with a non-pushing
  // mode. Anything else is already honest — short-circuit (no git, no write).
  if (!config || !brainRepo || brainRepo.enabled !== true || brainRepo.mode === 'full-repo') {
    return config;
  }

  let origin: string | null = null;
  try {
    origin = gitModule.isGitRepo(projectRoot) ? gitModule.getRemoteUrl(projectRoot, 'origin') : null;
  } catch {
    origin = null;
  }

  if (origin) {
    // Promote to the only functional pushing mode — mirrors the master toggle's
    // "enable" (full-repo + autoSync + gitignore-first). Preserve an explicit
    // autoSync opt-out if one somehow exists; default it on like `enable` does.
    const next = updateSetupConfig(projectRoot, {
      brainRepo: { ...brainRepo, mode: 'full-repo', enabled: true, autoSync: brainRepo.autoSync ?? true },
    });
    ensureFullRepoGitignore(projectRoot, config.taskBackend);
    return next;
  }

  // No origin — full-repo can't push, so honor the truth: render the toggle OFF.
  return updateSetupConfig(projectRoot, {
    brainRepo: { ...brainRepo, mode: 'in-tree', enabled: false },
  });
}

// ─── v3.3 master switch — resolveBrainSyncEnabled ───────────────────────────

export interface EnabledResolution {
  enabled: boolean;
  source: 'explicit' | 'derived-github-connected' | 'derived-unconnected';
}

/**
 * Explicit `brainRepo.enabled` always wins. Absent ⇒ derived default: ON iff
 * the project is already GitHub-connected (code repo's `origin` remote is a
 * github.com URL, OR `taskBackend==='github'`); OFF otherwise (new/unconnected
 * projects stay off until the user turns it on via Settings or
 * `dreamcontext brain enable`).
 */
export function resolveBrainSyncEnabled(
  projectRoot: string,
  config: SetupConfig | null | undefined,
  gitModule: Pick<typeof git, 'isGitRepo' | 'getRemoteUrl'> = git,
): EnabledResolution {
  const explicit = config?.brainRepo?.enabled;
  if (typeof explicit === 'boolean') return { enabled: explicit, source: 'explicit' };

  let originIsGithub = false;
  try {
    if (gitModule.isGitRepo(projectRoot)) {
      const url = gitModule.getRemoteUrl(projectRoot, 'origin');
      originIsGithub = !!url && /github\.com/i.test(url);
    }
  } catch {
    originIsGithub = false;
  }

  const taskBackendGithub = config?.taskBackend === 'github';
  const connected = originIsGithub || taskBackendGithub;
  return { enabled: connected, source: connected ? 'derived-github-connected' : 'derived-unconnected' };
}

// ─── C. Tracked-vs-local — buildBrainGitignore ──────────────────────────────

/**
 * The brain folder's own `_dream_context/.gitignore` (written on first setup by
 * `ensureLocalOnlyArtifacts` when absent). Tracks core/, knowledge/, overrides/,
 * and the shared config; everything else is per-machine/session state that must
 * never sync. Table lives verbatim in `skill-sync/references/merge-rules.md`.
 */
export const BRAIN_LOCAL_GITIGNORE_ENTRIES: readonly string[] = [
    'state/.secrets.json',
    // Which task THIS session is on. Machine-local by nature, and load-bearing
    // since `bookmark add` reads it as an implicit `--task`: a synced one would
    // file a teammate's bookmarks against whatever task someone else had open.
    'state/.active-task',
    'state/.sleep.json',
    // Another Mac's lines set aside from it (`super/sleep-foreign.ts`), and its temp files.
    'state/.sleep.json.*',
    'state/.sleep-history.json',
    'state/.sleep-runs.jsonl',
    'state/.handoff-log.jsonl',
    'state/.agent-sessions.json',
    // The phone's copy of the roster and both rosters' atomic-write temp files: per machine.
    'state/.agent-sessions.*',
    'state/.agent-session-map/',
    'state/.session-titles.json',
    'state/.session-digests/',
    'state/.conflicts/',
    'state/.brain-merge/',
    'state/.version-check.json',
    'state/.auto-upgrade.json',
    'state/.brain-local.json',
    'state/.tool-handoff/',
    // Letters between THIS Mac's projects (peer mail) and the retired Sleepy chat's messages: what
    // a session here said, never the team's (2026-11-07, `super/pull-guard.ts`).
    'state/.peer-mail/',
    'state/.sleepy-chat.json',
    'state/.lab-prefs.json',
    'state/.whiteboard-prefs.json',
    'state/.team-draft.json',
    // This Mac's board chats (whiteboard quick edit cards) and their atomic-write/lock leftovers.
    'state/.board-chats.json',
    'state/.board-chats.json.*',
    // The Super Agent's hand-over state: this machine's live sessions, layout and queue.
    'state/.super-agent.json',
    // Its atomic-write temp files (a crash leaves one behind with the whole record in it) and a
    // foreign record set aside on this Mac (`super/store.ts`).
    'state/.super-agent.json.*',
    // The Super Agent's own handoff file (its sessions and worktrees on this machine), and every
    // AI Team member's Super record, read marks and handoff (`state/.super/members/`, plan-r10 1).
    'state/.super/',
    // A running session's id, per machine (automations/run-session.ts).
    'state/.run-sessions/',
    // Lab freshness checks are per machine (an unchanged probe must never dirty
    // the synced cache), and a board materialize staging dir is transient.
    'state/.lab-freshness.json',
    'lab/.boards-staging-*/',
    'state/.tasks-map.json',
    'state/.tasks-sync.*',
    'state/.tasks-queue.json',
    // The roster's cross-process write lock — live PID state. `people/people.json`
    // and every `people/<slug>.md` DO sync; only the lock is machine-local (a
    // synced lock would read as "held" by a foreign PID on every clone).
    'people/.people.lock',
    // Per-file task write locks + the background-sleep lock and its job sidecar.
    // All three are LIVE PID STATE: a synced lock reads as held by a foreign PID
    // on every clone, exactly the `people/.people.lock` precedent above. NOTE
    // `state/.task-tombstones.json` AND `state/.task-declined.json` are
    // deliberately ABSENT — both are brain content and MUST sync: without the
    // first, a teammate's next cycle re-files a task somebody here deliberately
    // consolidated away; without the second, it re-files an idea somebody here
    // deliberately declined before it ever became a task.
    'state/.locks/',
    'state/.auto-sleep.lock',
    'state/.auto-sleep.json',
    '.obsidian/',
    'tmp/',
    '**/.env',
    '**/.DS_Store',
    // Lab (analytics insights) credentials — insights + cache DO sync (deny-list
    // gitignore); only the credential file is excluded. lab/scripts/*.env is
    // already covered by the **/.env entry above. The tracked example file
    // (key names only, never values) is re-allowed so teammates can see which
    // credentials an insight needs.
    'lab/credentials.json',
    'lab/credentials.*',
    '!lab/credentials.example.json',
    // A rule store's last good copy (rules-store.ts): this Mac's, never the team's. New ones go to
    // `state/.rules-bak/` (its own `.gitignore` too); an older CLI writes them beside the store.
    'state/.rules-bak/',
    'core/RULES.json.bak',
    'people/*/rules.json.bak',
    'agents/*.rules.json.bak',
];

export function buildBrainGitignore(taskBackend?: SetupConfig['taskBackend']): string {
  const lines: string[] = [
    '# Generated by dreamcontext.',
    '# This tracks core/, knowledge/, overrides/, and the shared config —',
    '# everything else here is local machine/session state and must never sync.',
    '',
    ...BRAIN_LOCAL_GITIGNORE_ENTRIES,
  ];
  if (taskBackend && taskBackend !== 'local') {
    lines.push(
      '',
      '# Tasks are a local mirror under a remote task backend — issues/ClickUp are source of truth.',
      'state/*.md',
    );
  }
  return `${lines.join('\n')}\n`;
}

// ─── full-repo mode: machine-local brain excludes at the PROJECT root ────────

/**
 * The project's own `tmp/`, where agents leave trial files, reports and pictures: scratch of this Mac
 * (2026-12-26: 483 files waited to go out with one project's first sync). An ignore line never takes
 * out what git already has, so a file shared before stays shared. `/tmp/*`, not `/tmp/`: a project
 * can let a folder of it through with `!/tmp/reports/`.
 */
const PROJECT_SCRATCH_ENTRY = '/tmp/*';

/** The project's `.gitignore` already lets something of its `tmp/` through: its own rule stands. */
function sharesOwnTmp(projectRoot: string): boolean {
  try { return /^!\/?tmp\//m.test(readFileSync(join(projectRoot, '.gitignore'), 'utf-8')); } catch { return false; }
}

/**
 * In `full-repo` mode the WHOLE project folder is staged (`git add -A` at the
 * project root), so the project's OWN `.gitignore` must exclude the machine-local
 * brain runtime and secrets under `_dream_context/`. Without this, `git add -A`
 * would commit-and-push the sync lock (`state/.brain-merge/.lock`) — poisoning
 * every clone with a foreign live PID that reads as "locked" — and, far worse,
 * secrets. `_dream_context/state/.tasks-map.json` is DELIBERATELY absent: the
 * stable slug↔remoteId map is meant to sync.
 */
export const FULL_REPO_LOCAL_GITIGNORE_ENTRIES = [
  // Secrets — never sync, regardless of anything else.
  '_dream_context/state/.secrets.json',
  '_dream_context/**/.env',
  // Machine-local brain runtime — per-machine; must never sync (merge churn, or
  // in the sync lock's case, cross-machine lock contention).
  '_dream_context/state/.brain-merge/',
  '_dream_context/state/.brain-local.json',
  // A conversation's text waiting for its new tab (the model picker's cross-tool switch).
  '_dream_context/state/.tool-handoff/',
  // Per-session pointer at the task in hand; `bookmark add` uses it as an
  // implicit `--task`, so a synced one would misfile a teammate's bookmarks.
  '_dream_context/state/.active-task',
  '_dream_context/state/.sleep.json',
  '_dream_context/state/.sleep.json.*',
  '_dream_context/state/.sleep-history.json',
  '_dream_context/state/.sleep-runs.jsonl',
  '_dream_context/state/.handoff-log.jsonl',
  '_dream_context/state/.agent-sessions.json',
  '_dream_context/state/.agent-sessions.*',
  '_dream_context/state/.agent-session-map/',
  '_dream_context/state/.session-titles.json',
  '_dream_context/state/.session-digests/',
  '_dream_context/state/.conflicts/',
  '_dream_context/state/.version-check.json',
  '_dream_context/state/.auto-upgrade.json',
  '_dream_context/state/.peer-mail/',
  '_dream_context/state/.sleepy-chat.json',
  '_dream_context/state/.lab-prefs.json',
  '_dream_context/state/.whiteboard-prefs.json',
  '_dream_context/state/.team-draft.json',
  '_dream_context/state/.board-chats.json',
  '_dream_context/state/.board-chats.json.*',
  '_dream_context/state/.super-agent.json',
  '_dream_context/state/.super-agent.json.*',
  // Covers the member Super records too (`state/.super/members/`, plan-r10 1).
  '_dream_context/state/.super/',
  '_dream_context/state/.run-sessions/',
  '_dream_context/state/.lab-freshness.json',
  '_dream_context/lab/.boards-staging-*/',
  '_dream_context/state/.tasks-sync.lock',
  '_dream_context/state/.tasks-sync.json',
  '_dream_context/state/.tasks-queue.json',
  // Roster write lock — live PID state, same reasoning as the sync lock above.
  // The roster itself and the constitutions are DELIBERATELY absent: they sync.
  '_dream_context/people/.people.lock',
  // Task write locks + the background-sleep lock and job sidecar — live PID
  // state. `state/.task-tombstones.json` and `state/.task-declined.json` are
  // deliberately absent: both are brain content and sync.
  '_dream_context/state/.locks/',
  '_dream_context/state/.auto-sleep.lock',
  '_dream_context/state/.auto-sleep.json',
  '_dream_context/tmp/',
  // A Develop run's logs, review packets and check output (`tmp/develop/<run>/`, the recipe writes it
  // at the project root): scratch of this Mac, never the project's (2026-11-25: 488 files, 91 MB of
  // audio among them, waited to go out of one project). Rooted: a `tmp/develop/` of the owner's own
  // deeper in the tree is his.
  '/tmp/develop/',
  PROJECT_SCRATCH_ENTRY,
  // Lab analytics credentials — the example (key names only) still syncs.
  '_dream_context/lab/credentials.json',
  '_dream_context/lab/credentials.*',
  '!_dream_context/lab/credentials.example.json',
  // Rule stores' last good copies: per machine (rules-store.ts; an older CLI writes them beside the store).
  '_dream_context/state/.rules-bak/',
  '_dream_context/core/RULES.json.bak',
  '_dream_context/people/*/rules.json.bak',
  '_dream_context/agents/*.rules.json.bak',
];

/**
 * Idempotently ensure the project-root `.gitignore` excludes every machine-local
 * brain artifact + secret (full-repo mode). Adds the derived task-mirror
 * (`state/*.md`) exclude only under a remote task backend. Returns the entries
 * newly added (empty when already covered). Best-effort — a read-only gitignore
 * must never break a sync.
 */
export function ensureFullRepoGitignore(projectRoot: string, taskBackend?: SetupConfig['taskBackend']): string[] {
  const entries = FULL_REPO_LOCAL_GITIGNORE_ENTRIES.filter((e) => e !== PROJECT_SCRATCH_ENTRY || !sharesOwnTmp(projectRoot));
  if (taskBackend && taskBackend !== 'local') entries.push('_dream_context/state/*.md');
  try {
    return ensureGitignoreEntries(projectRoot, entries, {
      comment: 'dreamcontext full-repo sync — machine-local brain state + secrets (never sync)',
    });
  } catch {
    return [];
  }
}

// ─── Local-only artifacts (folded index-guard, P3) ──────────────────────────

/**
 * Ensure the brain folder's `_dream_context/.gitignore` exists so local-only
 * artifacts (secrets, per-machine state) are never staged. Best-effort — a
 * read-only gitignore must not break anything.
 */
export function ensureLocalOnlyArtifacts(
  contextRoot: string,
  taskBackend?: SetupConfig['taskBackend'],
  gitModule: typeof git = git,
): void {
  const gitignorePath = join(contextRoot, '.gitignore');
  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, buildBrainGitignore(taskBackend), 'utf-8');
  }
  void gitModule; // reserved for a future "assert nothing local-only is staged" check
}

/**
 * Bring an EXISTING brain `.gitignore` up to today's machine-local list (2026-11-03: a brain set up
 * by an older version never got `state/.super-agent.json`, so a code repo with the brain inside
 * pushed the owner's Super record to GitHub, and a friend's clone opened his last question).
 * `ensureLocalOnlyArtifacts` writes the file only when absent; this appends what is missing, so it
 * runs on every `dreamcontext update` (migration 0.40.2). Absent file: the full canonical one.
 * Returns the entries added. A symlinked or non-file `.gitignore` is refused (throws).
 */
export function ensureBrainGitignore(contextRoot: string, taskBackend?: SetupConfig['taskBackend']): string[] {
  const gitignorePath = join(contextRoot, '.gitignore');
  let st: ReturnType<typeof lstatSync> | null = null;
  try { st = lstatSync(gitignorePath); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (st === null) {
    // `wx`: never through a link planted between the check and the write.
    writeFileSync(gitignorePath, buildBrainGitignore(taskBackend), { encoding: 'utf-8', flag: 'wx' });
    return [...BRAIN_LOCAL_GITIGNORE_ENTRIES];
  }
  if (!st.isFile()) throw new Error(`.gitignore at ${gitignorePath} is not a regular file`);
  const have = new Set(readFileSync(gitignorePath, 'utf-8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
  const missing = BRAIN_LOCAL_GITIGNORE_ENTRIES.filter((e) => !have.has(e));
  if (missing.length === 0) return [];
  // A negation above a pattern appended below it stops working (git reads the last match), so a
  // negation of ours goes below again whenever anything is appended.
  const negations = BRAIN_LOCAL_GITIGNORE_ENTRIES.filter((e) => e.startsWith('!') && !missing.includes(e));
  return ensureGitignoreEntries(contextRoot, missing, {
    comment: 'dreamcontext: machine-local state added on update (never sync)',
  }).concat(appendLines(gitignorePath, negations));
}

/** Append `lines` (already present or not) at the end of a plain file. Returns them. */
function appendLines(path: string, lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  const current = readFileSync(path, 'utf-8');
  writeFileSync(path, `${current}${current.endsWith('\n') ? '' : '\n'}${lines.join('\n')}\n`, 'utf-8');
  return [...lines];
}

// Re-exported for CLI/tests convenience (avoids importing setup-config.js separately just for this).
export function currentTaskBackend(projectRoot: string): SetupConfig['taskBackend'] {
  return readSetupConfig(projectRoot)?.taskBackend;
}
