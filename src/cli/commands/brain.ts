import { Command } from 'commander';
import { ensureContextRoot } from '../../lib/context-path.js';
import { dirname } from 'node:path';
import { success, error, warn, info, header } from '../../lib/format.js';
import { readSetupConfig, updateSetupConfig, readBrainLocal } from '../../lib/setup-config.js';
import { runBrainSync, type SyncResult } from '../../lib/git-sync/sync-engine.js';
import { largeDataLine } from '../../lib/apps/data-share.js';
import { readHeld } from '../../lib/git-sync/held-files.js';
import { isTake, settleHeld, showHeld, type Take } from '../../lib/git-sync/held-settle.js';
import { readSyncHealth, syncProblems } from '../../lib/git-sync/sync-health.js';
import { RUN_LIMIT_MS, startSyncWatchdog } from '../../lib/git-sync/sync-run.js';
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

/** `brain held …`: the files two people changed at the same place. The sleep agent settles them. */
function registerHeldCommands(brain: Command): void {
  const held = brain.command('held').description('Files two people changed at the same place: held on this Mac until the next sleep joins them');
  held
    .command('list')
    .description('Every held file: id, path, why, since when')
    .option('--json', 'JSON output')
    .action((opts: { json?: boolean }) => {
      const contextRoot = ensureContextRoot();
      let all;
      try { all = readHeld(contextRoot); } catch (err) { error((err as Error).message); process.exitCode = 1; return; }
      if (opts.json) { console.log(JSON.stringify(all.map(({ id, path, branch, since, reason, mineAt, teamAt }) => ({ id, path, branch, since, reason, mineAt, teamAt })), null, 2)); return; }
      if (!all.length) { info('No held files.'); return; }
      const why = { 'both-changed': 'two people changed the same place', 'kept-out': 'your copy holds a secret', busy: 'it was being written while the update landed' } as const;
      for (const h of all) info(`${h.id}  ${h.path}  ${why[h.reason]}  since ${h.since.slice(0, 10)}  (${h.branch})`);
    });
  held
    .command('show <id>')
    .description('Only the places in question of one held file\'s draft (written by `sleep start`)')
    .action((id: string) => {
      let r;
      try { r = showHeld(ensureContextRoot(), id); } catch (err) { r = { ok: false as const, why: (err as Error).message }; }
      if (r.ok) console.log(r.text);
      else { error(r.why); process.exitCode = 1; }
    });
  held
    .command('settle <id>')
    .description('Settle one held file: the edited draft, or one side as it is')
    .option('--draft', 'Take the draft you edited')
    .option('--take <side>', 'Take one side as it is: mine, team, or team-2 (one of several versions, as the draft numbers them)')
    .requiredOption('--how <line>', 'One line: how it was settled (the changelog shows it)')
    .action(async (id: string, opts: { draft?: boolean; take?: string; how: string }) => {
      if (opts.take !== undefined && !isTake(opts.take)) { error('--take must be mine, team or team-<n>.'); process.exitCode = 1; return; }
      let r;
      try { r = await settleHeld(ensureContextRoot(), id, { draft: opts.draft, take: opts.take as Take | undefined, how: opts.how }); } catch (err) { r = { ok: false as const, why: (err as Error).message }; }
      if (!r.ok) { error(r.why); process.exitCode = 1; return; }
      if (r.state === 'applied') success(`Settled ${id}.`);
      else if (r.state === 'waiting') info(`Decided ${id}: your copy was touched within the hour, so the next sync after a quiet hour writes it.`);
      else if (r.state === 'later') info(`Decided ${id}: a sync holds the brain and writes it.`);
      else info(`${id} changed since it was read, so it waits for the next sleep. Go on with the next file.`);
    });
}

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
      if (mode !== 'full-repo' || !git.isGitRepo(projectRoot)) return;
      const h = readSyncHealth(projectRoot);
      const n = (v: number | null): string => (v === null ? 'unknown' : String(v));
      info(`Lock: ${h.lock ? `${h.lock.text}${h.lock.stuck ? ' · STUCK' : ''}` : 'free'}`);
      info(`Last full sync: ${h.lastFullSyncAt ? new Date(h.lastFullSyncAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'never on this machine'}`);
      info(`To send: ${n(h.ahead)} commit(s) · to take: ${n(h.behind)} · unmerged files: ${n(h.unmerged)}`);
      info(`Held files: ${h.held === null ? 'unknown (a record cannot be read)' : h.held.count === 0 ? 'none' : `${h.held.count}, oldest ${h.held.oldest?.slice(0, 10)}${h.held.keptOut ? `, ${h.held.keptOut} with a secret on this Mac` : ''} (the next sleep joins them)`}`);
      info(`Originals kept for 30 days: ${h.kept}${h.leftovers ? ` · left by an older version: ${h.leftovers} file(s)` : ''}`);
      info(`Auto sleep: ${{ ok: 'on', off: 'off', consent: 'on, waits for its approval', stalled: 'on, but none ran for over a day' }[h.autoSleep]}`);
      for (const p of syncProblems(h)) warn(`${p.text} Fix: ${p.fix}`);
    });

  registerHeldCommands(brain);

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
      const results = await runTeamFetch({ vault: opts.vault, watch: (root) => startSyncWatchdog(root, 'team fetch', RUN_LIMIT_MS) });
      process.stdout.write(JSON.stringify({ results }) + '\n');
    });

  brain
    .command('sync')
    .description('Fetch/merge/commit/push the whole project (or in-tree commit-only when cloud sync is off)')
    .option('--pull-only', 'Only pull team content in — never pushes')
    .option('--push-only', 'Only stage/scrub/commit/push local changes')
    .option('--strict', 'Treat WARN-tier scrub hits as blocking too')
    .option('--continue', 'Commit an open team merge an older version left and you resolved')
    .option('--resume', 'Take up a team merge an older version backed out')
    .option('--headless', 'Nobody watches (the desktop app\'s background sync). Every sync behaves the same: what two people changed at the same place is held for the next sleep')
    .option('--json', 'One JSON line instead of text: {"action","note","held"} (the desktop server\'s background sync reads it)')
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

      startSyncWatchdog(contextRoot, 'brain sync', RUN_LIMIT_MS + 5 * 60_000);
      try {
        const result = await runBrainSync({
          cwd: contextRoot,
          mode: syncMode,
          strict: opts.strict,
          continue: opts.continue,
          resume: opts.resume,
        });
        if (opts.json) console.log(JSON.stringify({ action: result.action, note: jsonNote(result), ...(result.heldFiles ? { held: result.heldFiles } : {}) }));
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
      // A branch that waits, a pull that was skipped: the reason, never "nothing to do".
      info(`Brain sync: ${(!result.healedStaleProjectToken && result.note) || 'nothing to do.'}`);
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
      warn(`Brain sync: ${result.note ?? 'another sync is already running.'}`);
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
      warn(result.note ?? 'A team merge an older version left open may be in somebody\'s hands; run /dream-sync to finish it now.');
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
  if (result.held) info(`Brain sync: ${result.held} file${result.held === 1 ? '' : 's'} two people changed at the same place wait${result.held === 1 ? 's' : ''} for the next sleep, which joins them (dreamcontext brain held list).`);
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
