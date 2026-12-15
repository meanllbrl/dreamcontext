import { Command } from 'commander';
import { ensureContextRoot } from '../../lib/context-path.js';
import { dirname } from 'node:path';
import { success, error, warn, info, header } from '../../lib/format.js';
import { readSetupConfig, updateSetupConfig, readBrainLocal } from '../../lib/setup-config.js';
import { runBrainSync, type SyncResult } from '../../lib/git-sync/sync-engine.js';
import { largeDataLine } from '../../lib/apps/data-share.js';
import { runTeamFetch } from '../../lib/git-sync/team-fetch.js';
import {
  resolveMode,
  resolveBrainSyncEnabled,
  ensureFullRepoGitignore,
  resolveBrainSyncToken,
  healStaleBrainConfig,
} from '../../lib/git-sync/brain-repo.js';
import { scrubStagedFiles, summarizeScrub } from '../../lib/git-sync/scrub.js';
import { strictWarns } from '../../lib/agents/agent-sync.js';
import { adoptBrainAnchor } from '../../lib/outward-sync-gate.js';
import { classifySyncError } from '../../lib/git-sync/failure.js';
import { isPerProjectToken } from '../../lib/git-sync/token-fallback.js';
import * as git from '../../lib/git-sync/git.js';
import { GitSyncError } from '../../lib/git-sync/git.js';

/** `dreamcontext brain …` — see `skill-sync/references/merge-rules.md` for the full contract. */
export function registerBrainCommand(program: Command): void {
  const brain = program
    .command('brain')
    .description('Cloud collaboration — sync the whole project (code + brain) to your GitHub origin');

  brain
    .command('status')
    .description('Show sync mode, remote, sync state, and the resolved cloud-sync switch')
    .action(() => {
      const contextRoot = ensureContextRoot();
      const projectRoot = dirname(contextRoot);
      // Self-heal the pre-b45adb4 stale combo (enabled:true + in-tree) so the CLI
      // reports the same honest state the dashboard does (see healStaleBrainConfig).
      const config = healStaleBrainConfig(projectRoot, readSetupConfig(projectRoot));
      const mode = resolveMode(config);
      const enabledResolution = resolveBrainSyncEnabled(projectRoot, config);
      const local = readBrainLocal(projectRoot);

      console.log(header('Brain Sync Status'));
      info(`Cloud sync: ${enabledResolution.enabled ? 'ON' : 'OFF'} (${enabledResolution.source})`);
      info(`Mode: ${mode === 'full-repo' ? 'full-repo (whole project → origin)' : 'in-tree (commit-only, never pushes)'}`);
      if (mode === 'full-repo') {
        const remote = git.isGitRepo(projectRoot) ? git.getRemoteUrl(projectRoot, 'origin') : null;
        info(`Remote: ${remote ?? '(no origin configured)'}`);
      }
      info(`Merge in progress: ${git.isGitRepo(projectRoot) && git.hasMergeHead(projectRoot) ? 'yes' : 'no'}`);
      info(`Pending team-merge handoff: ${local.pendingAgentMerge ? 'yes' : 'no'}`);
      if (local.pulledUpdates) info(`Last pull merged ${local.pulledUpdates} update(s).`);
    });

  brain
    .command('adopt')
    .description('Make THIS folder the brain\'s home for outward syncs (after you moved the project on purpose; a copy never syncs on its own)')
    .action(() => {
      const projectRoot = dirname(ensureContextRoot());
      success(`Outward syncs (brain repo, task board) now run from ${adoptBrainAnchor(projectRoot)}.`);
    });

  brain
    .command('enable')
    .description('Turn cloud sync ON — sync the whole project (code + brain) to your GitHub origin')
    .action(() => {
      const contextRoot = ensureContextRoot();
      const projectRoot = dirname(contextRoot);
      const config = readSetupConfig(projectRoot);
      const origin = git.isGitRepo(projectRoot) ? git.getRemoteUrl(projectRoot, 'origin') : null;
      updateSetupConfig(projectRoot, {
        brainRepo: { ...(config?.brainRepo ?? {}), mode: 'full-repo', enabled: true, autoSync: true },
      });
      // Gitignore-first: exclude machine-local brain state + secrets before the
      // first whole-project sync can stage them.
      ensureFullRepoGitignore(projectRoot, config?.taskBackend);
      if (!origin) {
        warn('Cloud sync enabled, but this project has no GitHub `origin` yet.');
        info('Add one (`git remote add origin …`) — the next sync will push the whole project there.');
      } else {
        success('Cloud sync enabled (whole project → origin).');
      }
    });

  brain
    .command('disable')
    .description('Turn cloud sync OFF — the brain is still committed in-tree locally, never pushed')
    .action(() => {
      const contextRoot = ensureContextRoot();
      const projectRoot = dirname(contextRoot);
      const config = readSetupConfig(projectRoot);
      updateSetupConfig(projectRoot, {
        brainRepo: { ...(config?.brainRepo ?? {}), mode: 'in-tree', enabled: false },
      });
      success('Cloud sync disabled (brain still committed in-tree locally).');
    });

  brain
    .command('scrub')
    .description('Dry-run the scrub gate against the current staged tree')
    .action(() => {
      const contextRoot = ensureContextRoot();
      const projectRoot = dirname(contextRoot);
      const hits = scrubStagedFiles(projectRoot);
      const { blocks, warns } = summarizeScrub(hits);
      if (blocks.length === 0 && warns.length === 0) {
        success('Scrub: clean — no hits in staged content.');
        return;
      }
      for (const b of blocks) error(`BLOCK ${b.excerpt}`);
      for (const w of warns) warn(`WARN  ${w.excerpt}`);
      if (blocks.length > 0) process.exitCode = 1;
    });

  // Hidden: the dashboard's team-fetch worker. The server spawns this as a CHILD
  // process (POST /api/brain/team/fetch) so the synchronous git wrapper never blocks
  // the server's event loop — a slow remote used to freeze every launcher request
  // for the whole fetch. Prints one JSON document; never meant for humans.
  brain
    .command('team-fetch', { hidden: true })
    .description('(internal) Pull-only team fetch across registered vaults, JSON out — the dashboard server\'s off-loop worker')
    .option('--vault <name>', 'Only this registered vault')
    .option('--json', 'Machine output (always on)')
    .action(async (opts: { vault?: string }) => {
      const results = await runTeamFetch({ vault: opts.vault });
      process.stdout.write(JSON.stringify({ results }) + '\n');
    });

  brain
    .command('sync')
    .description('Fetch/merge/commit/push the whole project (or in-tree commit-only when cloud sync is off)')
    .option('--pull-only', 'Only pull team content in — never pushes')
    .option('--push-only', 'Only stage/scrub/commit/push local changes')
    .option('--strict', 'Treat WARN-tier scrub hits as blocking too')
    .option('--continue', 'Commit an in-progress agent-resolved merge')
    .option('--resume', 'Attended redo of a pull-only-deferred handoff')
    .option('--headless', 'Nobody watches: a note a teammate also changed is merged here (nothing dropped); one that cannot be is backed out to a clean tree and waits for /dream-sync')
    .option('--json', 'One JSON line instead of text: {"action","note"} (the desktop server\'s background sync reads it)')
    .action(async (opts: { pullOnly?: boolean; pushOnly?: boolean; strict?: boolean; continue?: boolean; resume?: boolean; json?: boolean; headless?: boolean }) => {
      if (opts.continue && opts.resume) {
        error('--continue and --resume are mutually exclusive.');
        process.exitCode = 1;
        return;
      }
      if ((opts.continue || opts.resume) && (opts.pullOnly || opts.pushOnly)) {
        error('--continue/--resume cannot be combined with --pull-only/--push-only.');
        process.exitCode = 1;
        return;
      }

      const contextRoot = ensureContextRoot();
      const syncMode: 'auto' | 'pull-only' | 'push-only' = opts.pullOnly ? 'pull-only' : opts.pushOnly ? 'push-only' : 'auto';

      try {
        const result = await runBrainSync({
          cwd: contextRoot,
          mode: syncMode,
          strict: opts.strict,
          continue: opts.continue,
          resume: opts.resume,
          headless: opts.headless,
          autoResolve: opts.headless,
        });
        if (opts.json) console.log(JSON.stringify({ action: result.action, note: jsonNote(result) }));
        else renderBrainSyncResult(result);
        if (result.action === 'invalid-flag' || result.action === 'blocked-scrub' || result.action === 'app-data-held' || result.action === 'session-files-held') process.exitCode = 1;
      } catch (err) {
        const projectRoot = dirname(contextRoot);
        if (opts.json) {
          console.log(JSON.stringify({ action: 'error', note: (err as Error).message ?? String(err) }));
          process.exitCode = 1;
          return;
        }
        if (err instanceof GitSyncError) {
          error(err.message);
        } else {
          error(`Brain sync failed: ${(err as Error).message}`);
        }
        // Tier-aware guidance: a stale per-project token still shadowing the
        // signed-in account is the usual cause of a persistent auth/permission
        // failure — name it so the user fixes the right thing.
        const failure = classifySyncError((err as Error).message, undefined, {
          perProjectToken: isPerProjectToken(resolveBrainSyncToken(projectRoot)),
        });
        if ((failure.kind === 'auth' || failure.kind === 'permission') && isPerProjectToken(resolveBrainSyncToken(projectRoot))) {
          warn(failure.message);
        }
        process.exitCode = 1;
      }
    });
}

/**
 * Where a scrub stop sits: the first hit that stopped it, as `file:line (rule)`, never the text.
 * The background sync keeps it, so a stop that repeats is told with its place (2026-11-25).
 */
export function scrubStopPlace(scrub: SyncResult['scrub']): string | null {
  const hit = scrub.blocks[0] ?? strictWarns(scrub.warns)[0];
  return hit ? `${hit.file}:${hit.line} (${hit.rule})` : null;
}

/** The `--json` note: the sync's own, and for a scrub stop its place too. */
function jsonNote(result: SyncResult): string | null {
  if (result.action !== 'blocked-scrub') return result.note ?? null;
  const place = scrubStopPlace(result.scrub);
  return [result.note, place ? `Stopped at ${place}.` : null].filter(Boolean).join(' ') || null;
}

/** Shared renderer — also used by `sleep done`'s brain-sync integration. */
export function renderBrainSyncResult(result: SyncResult): void {
  switch (result.action) {
    case 'noop':
      info('Brain sync: nothing to do.');
      break;
    case 'pushed':
      success('Brain sync: pushed.');
      break;
    case 'pulled':
      success(`Brain sync: pulled${result.pulledUpdates ? ` (${result.pulledUpdates} update(s) merged in)` : ''}.`);
      break;
    case 'skipped-in-tree':
      info('Brain sync: committed (in-tree — never pushes).');
      break;
    case 'disabled':
      info(result.note ?? 'Brain sync: cloud sync is off for this project.');
      break;
    case 'locked':
      warn('Brain sync: another sync is already running.');
      break;
    case 'no-remote':
      warn(result.note ?? 'Brain sync: no git remote (origin) configured yet.');
      break;
    case 'blocked-scrub':
      error('Brain sync BLOCKED: staged/dirty content contains something that looks like a secret.');
      for (const b of [...result.scrub.blocks, ...strictWarns(result.scrub.warns)]) warn(`  ${b.file}:${b.line} ${b.excerpt}`);
      if (result.note) warn(result.note);
      break;
    case 'awaiting-agent':
    case 'already-awaiting-agent':
      warn('Brain sync paused on a team merge — run /dream-sync to reconcile (it will resume or continue as needed).');
      break;
    case 'invalid-flag':
      error(result.note ?? 'Invalid flag combination.');
      break;
    case 'app-data-held':
      error(result.note ?? 'Brain sync: the push waits, a commit holds app data.');
      break;
    case 'session-files-held':
      error(result.note ?? 'Brain sync: the push waits, a commit carries this Mac\'s session files.');
      break;
    default:
      info(`Brain sync: ${result.action}.`);
  }
  // Surface the stale-per-project-token self-heal on ANY successful outcome (the
  // note isn't printed by the success/pushed/pulled cases above).
  if (result.healedStaleProjectToken && result.note) info(result.note);
  for (const r of result.appData?.restored ?? []) {
    if (r.paths.length) info(`${r.slug}: ${r.paths.length} team file${r.paths.length === 1 ? '' : 's'} shared before this Mac approved ${r.paths.length === 1 ? 'is' : 'are'} now here.`);
    const two = r.twoVersions?.length ?? 0;
    if (two) warn(`${r.slug}: ${two} file${two === 1 ? '' : 's'} on this Mac differ${two === 1 ? 's' : ''} from the team's copy shared before you approved. Both versions are kept and nothing is sent until you pick one (dreamcontext apps data ${r.slug}).`);
  }
  for (const l of result.appData?.large ?? []) warn(largeDataLine(l.name, l.bytes));
  // The boards travel even while a team merge waits (board-exchange.ts).
  const b = result.boards;
  if (b?.error) warn(`Boards: not exchanged (${b.error}).`);
  else if (b?.stopped === 'no-session') warn('Boards: not exchanged (no GitHub sign-in; sign in from Settings in the app).');
  else if (b) {
    if (b.trashed) info(`Boards: ${b.trashed} board(s) your team deleted went to this Mac's board trash.`);
    info(`Boards: ${b.sent} file(s) sent, ${b.received} received${b.waiting ? `, ${b.waiting} left for the next full sync` : ''}.`);
    if (b.note) warn(b.note);
  }
}
