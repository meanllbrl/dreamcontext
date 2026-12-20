import { Command } from 'commander';
import { dirname } from 'node:path';
import chalk from 'chalk';
import { resolveContextRoot } from '../../lib/context-path.js';
import {
  readSetupConfig,
  updateSetupConfig,
  resolveContextHandoff,
  CONTEXT_HANDOFF_MIN_NUDGE_AT,
  CONTEXT_HANDOFF_MIN_REMIND_EVERY,
} from '../../lib/setup-config.js';
import { PeopleStoreError, listPeople } from '../../lib/people-store.js';
import { applyClaudeAutoMemory } from '../../lib/claude-settings.js';
import { header, success, error, info, warn } from '../../lib/format.js';
import { promptInput } from '../../lib/prompt.js';
import { slugify } from '../../lib/id.js';
import {
  hasSecretsFile,
  maskToken,
  resolveClickUpToken,
  writeClickUpToken,
  writeGitHubToken,
} from '../../lib/task-backend/secrets.js';
import { ensureRemoteBackendGitignore } from '../../lib/task-backend/paths.js';
import { installTaskSyncHooks, uninstallTaskSyncHooks, hasManagedTaskSyncHooks } from '../../lib/task-backend/git-hooks.js';
import { createClickUpBackend, discoverClickUpLists } from '../../lib/task-backend/clickup.js';
import { createGitHubBackend, discoverGitHubRepos } from '../../lib/task-backend/github.js';
import { SyncLedger } from '../../lib/task-backend/sync-state.js';
import { clearProjectGitHubDemotion, resolveGitHubCredential } from '../../lib/git-sync/auth-store.js';
import { join } from 'node:path';
import { ecoModeDefault, setEcoModeDefault } from '../../lib/context-watch.js';
import { confirm, select } from '@inquirer/prompts';

/** Resolve the project root that holds `_dream_context/`, or null. */
function resolveProjectRoot(): string | null {
  const contextRoot = resolveContextRoot();
  return contextRoot ? dirname(contextRoot) : null;
}

/**
 * The roster line for `config show`. The roster lives in
 * `people/people.json` since 0.23.0, so this is a READ of the people store —
 * and a decorative one. Per D17's asymmetry, a corrupt roster degrades to a
 * named placeholder here rather than taking down `config show`, which is one of
 * the commands people run when they are already trying to work out what broke.
 * Returns null when there is no roster at all (solo vaults print nothing).
 */
function peopleLine(contextRoot: string | null): string | null {
  if (!contextRoot) return null;
  try {
    const roster = listPeople(contextRoot);
    return roster.length > 0 ? roster.map((p) => p.name).join(', ') : null;
  } catch (err) {
    if (err instanceof PeopleStoreError) return '<unreadable — run dreamcontext doctor>';
    throw err;
  }
}

function requireProjectRoot(): string | undefined {
  const projectRoot = resolveProjectRoot();
  if (!projectRoot) {
    error('Not inside a dreamcontext project.', 'Run `dreamcontext setup` first.');
    process.exitCode = 1;
    return undefined;
  }
  return projectRoot;
}

/**
 * Roster slugs for the `peopleIdentity` mapping checks. Advisory only — an
 * unreadable/absent roster degrades to "no roster", which simply skips the
 * "not on the roster" note. Mapping an external id is never blocked by the
 * state of people.json.
 */
function rosterSlugs(contextRoot: string | null): string[] {
  if (!contextRoot) return [];
  try {
    return listPeople(contextRoot).map((p) => p.slug);
  } catch (err) {
    if (err instanceof PeopleStoreError) return [];
    throw err;
  }
}

function printConfig(projectRoot: string): void {
  const cfg = readSetupConfig(projectRoot);
  const people = peopleLine(resolveContextRoot());
  console.log(header('dreamcontext config'));
  if (!cfg) {
    info('No config file yet. Run `dreamcontext setup` to create one.');
    return;
  }
  const products = cfg.multiProduct === false ? 'single (default)' : cfg.multiProduct.join(', ');
  console.log(`  Platforms:      ${chalk.white(cfg.platforms.join(', ') || '(none)')}`);
  console.log(`  Packs:          ${chalk.white(cfg.packs.join(', ') || '(none)')}`);
  console.log(`  Products:       ${chalk.white(products)}`);
  // Only surface a People line when a roster exists — single-person projects
  // (absent/empty roster) print nothing, keeping the output unchanged.
  if (people) {
    console.log(`  People:         ${chalk.white(people)}`);
  }
  console.log(
    `  Native memory:  ${cfg.disableNativeMemory
      ? chalk.green('disabled') + chalk.dim(' (dreamcontext owns project memory)')
      : chalk.yellow('enabled') + chalk.dim(" (Claude's native MEMORY.md is active)")}`,
  );
  // Task backend is an ADVANCED setting — its lines only appear once the
  // feature is in use; projects that never touched taskBackend keep the
  // exact pre-#11 output.
  if (cfg.taskBackend) {
    console.log(chalk.dim('\n  Advanced'));
    console.log(`  Task backend:   ${chalk.white(cfg.taskBackend)}`);
    if (cfg.taskBackend === 'clickup') {
      const resolved = resolveClickUpToken(projectRoot);
      const tokenLine = resolved
        ? chalk.green('present') + chalk.dim(` (${resolved.source === 'env' ? `env:${resolved.via}` : resolved.source === 'global' ? 'GitHub sign-in' : 'secrets file'}, ${maskToken(resolved.token)})`)
        : chalk.yellow('absent') + chalk.dim(' (set with `dreamcontext config clickup-token`)');
      console.log(`  ClickUp token:  ${tokenLine}`);
      if (cfg.clickup?.listId) {
        console.log(`  ClickUp list:   ${chalk.dim(cfg.clickup.listId)}`);
      }
    }
    if (cfg.taskBackend === 'github') {
      const resolved = resolveGitHubCredential({ projectRoot, purpose: 'tasks' });
      const tokenLine = resolved
        ? chalk.green('present') + chalk.dim(` (${resolved.source === 'env' ? `env:${resolved.via}` : resolved.source === 'global' ? 'GitHub sign-in' : 'this project\'s own token'}, ${maskToken(resolved.token)})`)
        : chalk.yellow('absent') + chalk.dim(' (sign in with GitHub in Settings → GitHub)');
      console.log(`  GitHub token:   ${tokenLine}`);
      if (cfg.github?.owner && cfg.github?.repo) {
        console.log(`  GitHub repo:    ${chalk.dim(`${cfg.github.owner}/${cfg.github.repo}`)}`);
      }
    }
  }
  // Context handoff (Eco mode) prints ALWAYS (unlike task backend): it is a billing-relevant
  // switch. The switch is this Mac's (every project, every session); the ladder is this vault's.
  const handoff = resolveContextHandoff(cfg.contextHandoff);
  console.log(
    `  Eco mode:       ${ecoModeDefault()
      ? chalk.green('on') + chalk.dim(` (this Mac, every project; firm at ${Math.round(handoff.nudgeAt / 1000)}k, severe at ${Math.round(handoff.hardAt / 1000)}k, remind every ${Math.round(handoff.remindEvery / 1000)}k)`)
      : chalk.yellow('off') + chalk.dim(' (this Mac, every project: `dreamcontext config context-handoff on`)')}`,
  );
  console.log(`  Setup version:  ${chalk.dim(cfg.setupVersion)}`);
}

export function registerConfigCommand(program: Command): void {
  const config = program
    .command('config')
    .description('View or change dreamcontext project configuration');

  config
    .command('show', { isDefault: true })
    .description('Print the current project configuration')
    .action(() => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;
      printConfig(projectRoot);
    });

  config
    .command('native-memory <state>')
    .description("Toggle Claude Code's native auto-memory: enable | disable (default state: disabled)")
    .action((state: string) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;

      const s = state.toLowerCase();
      const ENABLE = ['enable', 'on', 'true'];
      const DISABLE = ['disable', 'off', 'false'];
      if (!ENABLE.includes(s) && !DISABLE.includes(s)) {
        error(`Unknown state '${state}'.`, 'Use: dreamcontext config native-memory <enable|disable>');
        process.exitCode = 1;
        return;
      }

      const disableNativeMemory = DISABLE.includes(s);
      updateSetupConfig(projectRoot, { disableNativeMemory });
      const changed = applyClaudeAutoMemory(projectRoot, disableNativeMemory);

      if (disableNativeMemory) {
        success("Claude native memory disabled — dreamcontext owns project memory.");
      } else {
        success("Claude native memory enabled — running alongside dreamcontext.");
      }
      info(
        changed
          ? chalk.dim(`.claude/settings.json updated (autoMemoryEnabled: ${!disableNativeMemory}).`)
          : chalk.dim('.claude/settings.json already up to date.'),
      );
    });

  config
    .command('context-handoff <state>')
    .description("Eco mode, this Mac's one switch for every project: on | off (default: on); the flags set this vault's thresholds")
    .option('--nudge-at <tokens>', `Context tokens at which the FIRM nudge starts (min ${CONTEXT_HANDOFF_MIN_NUDGE_AT})`)
    .option('--hard-at <tokens>', `Context tokens at which the nudge turns SEVERE (min ${CONTEXT_HANDOFF_MIN_NUDGE_AT})`)
    .option('--remind-every <tokens>', `Token distance between repeat nudges (min ${CONTEXT_HANDOFF_MIN_REMIND_EVERY})`)
    .action((state: string, opts: { nudgeAt?: string; hardAt?: string; remindEvery?: string }) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;

      const s = state.toLowerCase();
      const ON = ['on', 'enable', 'true'];
      const OFF = ['off', 'disable', 'false'];
      if (!ON.includes(s) && !OFF.includes(s)) {
        error(`Unknown state '${state}'.`, 'Use: dreamcontext config context-handoff <on|off>');
        process.exitCode = 1;
        return;
      }

      // Typo guard at the WRITE boundary — `--nudge-at 200` is a slip, not a
      // preference, and a ladder that low would nudge on turn one forever. The
      // resolver deliberately does NOT clamp (see setup-config.ts); this is the
      // only place a human types the number, so this is the only place to refuse it.
      const parse = (raw: string | undefined, min: number, flag: string): number | null | undefined => {
        if (raw === undefined) return undefined;
        const n = Number(raw);
        if (!Number.isFinite(n) || !Number.isInteger(n) || n < min) {
          error(`${flag} must be an integer of at least ${min}.`, `Got '${raw}'.`);
          process.exitCode = 1;
          return null;
        }
        return n;
      };
      const nudgeAt = parse(opts.nudgeAt, CONTEXT_HANDOFF_MIN_NUDGE_AT, '--nudge-at');
      if (nudgeAt === null) return;
      const hardAt = parse(opts.hardAt, CONTEXT_HANDOFF_MIN_NUDGE_AT, '--hard-at');
      if (hardAt === null) return;
      const remindEvery = parse(opts.remindEvery, CONTEXT_HANDOFF_MIN_REMIND_EVERY, '--remind-every');
      if (remindEvery === null) return;

      // The switch is this Mac's Eco mode, the same key Settings → Chat → Eco mode writes: one
      // answer for every project and every session (owner 2026-11-22). Only the thresholds are
      // the vault's, merged so a tuned ladder is never lost.
      const enabled = ON.includes(s);
      if (!setEcoModeDefault(enabled)) {
        error('Could not save Eco mode.', '~/.dreamcontext/agent-ui.json could not be read or written; set it in Settings → Chat → Eco mode.');
        process.exitCode = 1;
        return;
      }
      const existing = readSetupConfig(projectRoot)?.contextHandoff ?? {};
      const next = {
        ...existing,
        ...(nudgeAt !== undefined ? { nudgeAt } : {}),
        ...(hardAt !== undefined ? { hardAt } : {}),
        ...(remindEvery !== undefined ? { remindEvery } : {}),
      };
      if (nudgeAt !== undefined || hardAt !== undefined || remindEvery !== undefined) {
        updateSetupConfig(projectRoot, { contextHandoff: next });
      }

      const r = resolveContextHandoff(next);
      if (enabled) {
        success(`Eco mode on — firm from ${Math.round(r.nudgeAt / 1000)}k, severe from ${Math.round(r.hardAt / 1000)}k, repeating every ${Math.round(r.remindEvery / 1000)}k.`);
        info(chalk.dim('Still a nudge, not a rule: the agent decides. Past the severe threshold it must tell you if it decides to keep going.'));
      } else {
        success('Eco mode off — no nudge, and the hooks do no extra work.');
      }
      info(chalk.dim("This is this Mac's one switch (Settings → Chat → Eco mode), for every project and every session. A chat's own ECO lamp, once clicked, changes only that chat."));
    });

  config
    .command('task-backend <backend>')
    .description('[Advanced] Switch the task backend: local | clickup | github (issue #11)')
    .action(async (backend: string) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;

      const b = backend.toLowerCase();
      if (b !== 'local' && b !== 'clickup' && b !== 'github') {
        error(`Unknown backend '${backend}'.`, 'Use: dreamcontext config task-backend <local|clickup|github>');
        process.exitCode = 1;
        return;
      }

      const isRemote = b === 'clickup' || b === 'github';

      if (isRemote) {
        // The mirror + sync state are derived files — gitignore them BEFORE
        // flipping the backend so nothing derived is ever committable.
        try {
          const added = ensureRemoteBackendGitignore(projectRoot);
          if (added.length > 0) {
            info(chalk.dim(`.gitignore updated (${added.length} entr${added.length === 1 ? 'y' : 'ies'} for the task mirror/sync state).`));
          }
        } catch (err) {
          error(`Could not update .gitignore: ${(err as Error).message}`, 'Fix .gitignore and retry — derived task files must never be committable.');
          process.exitCode = 1;
          return;
        }
      }

      updateSetupConfig(projectRoot, {
        taskBackend: b,
        cloudTaskManagement: isRemote,
      });
      success(`Task backend set to ${b}.`);
      if (b === 'local' && hasManagedTaskSyncHooks(projectRoot)) {
        // The hooks no-op safely on local, but leaving them is untidy.
        if (process.stdin.isTTY) {
          if (await confirm({ message: 'Remove the git sync hooks (post-commit/pre-push)?', default: true })) {
            const removed = uninstallTaskSyncHooks(projectRoot);
            if (removed.length > 0) info(chalk.dim(`git sync hooks removed: ${removed.join(', ')}.`));
          }
        } else {
          info(chalk.dim('git sync hooks are still installed (harmless no-ops on local). Remove with `dreamcontext tasks sync-hooks uninstall`.'));
        }
      }
      if (isRemote) {
        // Best-effort git triggers (post-commit/pre-push); they can never
        // fail or block git, and a non-dreamcontext hook is never clobbered.
        // Backend-generic — they no-op on local and drive sync on any remote.
        try {
          const hooks = installTaskSyncHooks(projectRoot);
          if (hooks.installed.length > 0) {
            info(chalk.dim(`git sync hooks installed: ${hooks.installed.join(', ')} (best-effort, never block git).`));
          }
        } catch { /* hooks are a convenience — never fail the switch */ }
      }

      if (b === 'clickup') {
        const token = resolveClickUpToken(projectRoot);
        const cfg = readSetupConfig(projectRoot);

        if (process.stdin.isTTY) {
          // Guided onboarding: token → connection test → pick the list from
          // the API (no id hunting) → provision fields → first sync.
          if (!token) {
            const key = (await promptInput({
              message: 'ClickUp API key (pk_…; goes to the gitignored secrets file — leave empty to add later):',
            })).trim();
            if (key) {
              try {
                writeClickUpToken(projectRoot, key);
                success(`ClickUp token stored (${maskToken(key)}).`);
              } catch (err) {
                error((err as Error).message);
              }
            } else {
              info(chalk.dim('No token saved. Add one later with `dreamcontext config clickup-token`.'));
            }
          }

          const liveToken = resolveClickUpToken(projectRoot);
          let connected = false;
          if (liveToken) {
            const contextRoot = join(projectRoot, '_dream_context');
            const probe = createClickUpBackend(contextRoot, readSetupConfig(projectRoot));
            const test = await probe.testConnection();
            if (test.ok) {
              success(`Connected to ClickUp as ${test.user}.`);
              connected = true;
            } else {
              error(`Connection test failed: ${test.error}`);
            }
          }

          // List picker — fetched from the API, no URL spelunking.
          let cfgNow = readSetupConfig(projectRoot);
          if (connected && !cfgNow?.clickup?.listId) {
            try {
              info(chalk.dim('Fetching your ClickUp workspaces…'));
              const lists = await discoverClickUpLists(liveToken!.token);
              if (lists.length > 0) {
                const picked = await select({
                  message: 'Which list should tasks sync to?',
                  choices: lists.map((l) => ({
                    value: l,
                    name: `${l.teamName} / ${l.spaceName}${l.folderName ? ` / ${l.folderName}` : ''} / ${chalk.bold(l.listName)}`,
                  })),
                  pageSize: Math.min(12, lists.length),
                });
                updateSetupConfig(projectRoot, {
                  clickup: {
                    teamId: picked.teamId,
                    spaceId: picked.spaceId,
                    listId: picked.listId,
                    changelogTarget: 'comments',
                  },
                });
                success(`Sync target: ${picked.teamName} / ${picked.spaceName} / ${picked.listName}.`);
              } else {
                info(chalk.dim('No lists visible to this token. Set one later with `dreamcontext config clickup-list`.'));
              }
            } catch (err) {
              error(`Could not list workspaces: ${(err as Error).message}`);
              info(chalk.dim('Set the target manually: `dreamcontext config clickup-list <teamId> <spaceId> <listId>`.'));
            }
            cfgNow = readSetupConfig(projectRoot);
          }

          // Provision + first sync — finish in a working state, not a TODO list.
          if (connected && cfgNow?.clickup?.listId) {
            const contextRoot = join(projectRoot, '_dream_context');
            const backend = createClickUpBackend(contextRoot, cfgNow);

            if (await confirm({ message: 'Create the recommended custom fields on the list (urgency, summary, RICE, …)?', default: true })) {
              const result = await backend.provisionRemote();
              if (result.created.length > 0) success(`Created remote fields: ${result.created.join(', ')}`);
              else console.log(chalk.dim('  All recommended fields already exist.'));
              if (result.backfilled > 0) console.log(chalk.dim(`  Backfilled ${result.backfilled} value(s).`));
              for (const e of result.errors) error(e);
            }

            const localCount = (await backend.list({ all: true })).length;
            const syncMsg = localCount > 0
              ? `Run the first sync now? ${localCount} local task(s) will be created in the list.`
              : 'Run the first sync now? (pulls any tasks already in the list)';
            if (await confirm({ message: syncMsg, default: true })) {
              const report = await backend.sync('both');
              if (report.skipped === 'held') {
                warn(`Task sync: skipped, ${report.heldReason}.`);
              } else if (report.errors.length > 0) {
                for (const e of report.errors) error(e);
              } else {
                success(`Synced: ${report.pushed + report.created} up, ${report.pulled} down${report.conflicts.length > 0 ? `, ${report.conflicts.length} conflict(s) preserved` : ''}.`);
              }
            }

            info(chalk.dim('Assignees: tag tasks `person:<slug>` (see `dreamcontext tasks members`) or pick one in the dashboard.'));
          }
        } else {
          // Non-interactive (scripts/CI): print the next steps instead.
          if (!token) {
            info(chalk.dim('No ClickUp token found. Add one with `dreamcontext config clickup-token`.'));
          }
          if (!cfg?.clickup?.listId) {
            info(chalk.dim('Set the ClickUp list with `dreamcontext config clickup-list <teamId> <spaceId> <listId>`.'));
          }
        }
      }

      if (b === 'github') {
        const token = resolveGitHubCredential({ projectRoot, purpose: 'tasks' });
        const cfg = readSetupConfig(projectRoot);

        if (process.stdin.isTTY) {
          // Guided onboarding parallels ClickUp: token → connection test → pick
          // owner/repo from the API (no id hunting) → provision dc:* labels.
          if (!token) {
            const key = (await promptInput({
              message: 'GitHub token (classic PAT with `repo`, or fine-grained with Issues + Metadata; goes to the gitignored secrets file — leave empty to add later):',
            })).trim();
            if (key) {
              try {
                writeGitHubToken(projectRoot, key);
                success(`GitHub token stored (${maskToken(key)}).`);
              } catch (err) {
                error((err as Error).message);
              }
            } else {
              info(chalk.dim('No token saved. Add one later with `dreamcontext config github-token`.'));
            }
          }

          const liveToken = resolveGitHubCredential({ projectRoot, purpose: 'tasks' });
          let connected = false;
          if (liveToken) {
            const contextRoot = join(projectRoot, '_dream_context');
            const probe = createGitHubBackend(contextRoot, readSetupConfig(projectRoot));
            const test = await probe.testConnection();
            if (test.ok) {
              success(`Connected to GitHub as ${test.user}.`);
              connected = true;
            } else {
              error(`Connection test failed: ${test.error}`);
            }
          }

          // Repo picker — fetched from the API, no owner/repo spelunking.
          let cfgNow = readSetupConfig(projectRoot);
          if (connected && !(cfgNow?.github?.owner && cfgNow?.github?.repo)) {
            try {
              info(chalk.dim('Fetching your GitHub repositories…'));
              const repos = await discoverGitHubRepos(liveToken!.token);
              if (repos.length > 0) {
                const picked = await select({
                  message: 'Which repository should tasks sync to?',
                  choices: repos.map((r) => ({
                    value: r,
                    name: chalk.bold(r.full_name),
                  })),
                  pageSize: Math.min(12, repos.length),
                });
                updateSetupConfig(projectRoot, {
                  github: {
                    owner: picked.owner,
                    repo: picked.name,
                    changelogTarget: 'comments',
                  },
                });
                success(`Sync target: ${picked.full_name}.`);
              } else {
                info(chalk.dim('No repositories visible to this token. Set one later with `dreamcontext config github-repo <owner> <repo>`.'));
              }
            } catch (err) {
              error(`Could not list repositories: ${(err as Error).message}`);
              info(chalk.dim('Set the target manually: `dreamcontext config github-repo <owner> <repo>`.'));
            }
            cfgNow = readSetupConfig(projectRoot);
          }

          // Provision the recommended dc:* labels — finish in a working state.
          if (connected && cfgNow?.github?.owner && cfgNow?.github?.repo) {
            const contextRoot = join(projectRoot, '_dream_context');
            const backend = createGitHubBackend(contextRoot, cfgNow);

            if (await confirm({ message: 'Create the recommended `dc:*` labels on the repo (sub-status, priority, urgency, …)?', default: true })) {
              const result = await backend.provisionRemote();
              if (result.created.length > 0) success(`Created labels: ${result.created.join(', ')}`);
              else console.log(chalk.dim('  All recommended labels already exist.'));
              for (const e of result.errors) error(e);
            }

            info(chalk.dim('Assignees: tag tasks `person:<slug>` (the person must be a repo collaborator) or pick one in the dashboard.'));
          }
        } else {
          // Non-interactive (scripts/CI): print the next steps instead.
          if (!token) {
            info(chalk.dim('No GitHub token found. Add one with `dreamcontext config github-token`.'));
          }
          if (!(cfg?.github?.owner && cfg?.github?.repo)) {
            info(chalk.dim('Set the GitHub repo with `dreamcontext config github-repo <owner> <repo>`.'));
          }
        }
      }
    });

  // D7 — REDIRECT, not an alias. The old command was a full-roster REPLACE
  // (`--clear` wrote `[]`); `people add` GROWS a roster and has no counterpart
  // for `--clear`, so forwarding would invert the semantics of a command people
  // have in their scripts. This reads its arguments only so commander parses
  // them, and writes NOTHING under any flag combination.
  config
    .command('people [names...]')
    .description('[Moved in 0.23.0] The roster now lives in people/people.json — use `dreamcontext people`')
    .option('--clear', '[Moved in 0.23.0] Use `dreamcontext people rm <slug>`')
    .action(() => {
      console.error(`${chalk.red('✖')} \`dreamcontext config people\` moved in 0.23.0.`);
      console.error(chalk.dim('  The roster now lives in _dream_context/people/people.json.'));
      console.error(chalk.dim('  Use: dreamcontext people list | people add <name> --email <e> | people rm <slug>'));
      process.exitCode = 1;
    });

  config
    .command('clickup-member <person> <memberId>')
    .description('[Advanced] Map a person from the roster to a ClickUp member id (assignee round-trip)')
    .option('--token-env <env>', "Env var holding this person's ClickUp API token")
    .action((person: string, memberId: string, opts: { tokenEnv?: string }) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;

      const slug = slugify(person);
      const cfg = readSetupConfig(projectRoot);
      const identity = { ...(cfg?.peopleIdentity ?? {}) };
      identity[slug] = {
        ...(identity[slug] ?? {}),
        clickupMemberId: memberId,
        ...(opts.tokenEnv ? { tokenEnv: opts.tokenEnv } : {}),
      };
      updateSetupConfig(projectRoot, { peopleIdentity: identity });
      success(`Mapped ${slug} → ClickUp member ${memberId}${opts.tokenEnv ? ` (token env: ${opts.tokenEnv})` : ''}.`);
      const roster = rosterSlugs(resolveContextRoot());
      if (roster.length > 0 && !roster.includes(slug)) {
        info(chalk.dim(`Note: '${slug}' is not on the people roster — add them with \`dreamcontext people add "${person}"\` for full multi-person support.`));
      }
    });

  config
    .command('github-login <person> <login>')
    .description('[Advanced] Map a person from the roster to their GitHub login (brain-repo commit-author attribution — C3)')
    .action((person: string, login: string) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;

      const slug = slugify(person);
      const cfg = readSetupConfig(projectRoot);
      const identity = { ...(cfg?.peopleIdentity ?? {}) };
      identity[slug] = { ...(identity[slug] ?? {}), githubLogin: login };
      updateSetupConfig(projectRoot, { peopleIdentity: identity });
      success(`Mapped ${slug} → GitHub login ${login}.`);
      const roster = rosterSlugs(resolveContextRoot());
      if (roster.length > 0 && !roster.includes(slug)) {
        info(chalk.dim(`Note: '${slug}' is not on the people roster — add them with \`dreamcontext people add "${person}"\` for full multi-person support.`));
      }
    });

  config
    .command('clickup-list <teamId> <spaceId> <listId>')
    .description('Set the ClickUp team/space/list the tasks sync against')
    .option('--migrate', 'When changing lists: reset the sync ledger so the next sync recreates every local task in the NEW list')
    .option('--keep', 'When changing lists: keep existing task mappings (tasks were moved in ClickUp itself)')
    .action(async (teamId: string, spaceId: string, listId: string, opts: { migrate?: boolean; keep?: boolean }) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;
      const contextRoot = join(projectRoot, '_dream_context');
      const existing = readSetupConfig(projectRoot)?.clickup ?? {};
      const ledger = new SyncLedger(contextRoot);
      const changingList = !!existing.listId && existing.listId !== listId && ledger.readMap().length > 0;

      let migrate = opts.migrate === true;
      if (changingList && !opts.migrate && !opts.keep) {
        if (process.stdin.isTTY) {
          migrate = await select({
            message: `The sync target is changing (${existing.listId} → ${listId}) and ${ledger.readMap().length} task(s) are mapped to the old list. What should happen?`,
            choices: [
              { value: true, name: 'Migrate — next sync recreates every local task in the NEW list (old list untouched)' },
              { value: false, name: 'Keep mappings — the tasks were moved within ClickUp itself' },
            ],
          });
        } else {
          error(
            `Changing the sync target would leave ${ledger.readMap().length} task mapping(s) pointing at the old list.`,
            'Re-run with --migrate (recreate tasks in the new list) or --keep (tasks were moved in ClickUp).',
          );
          process.exitCode = 1;
          return;
        }
      }

      if (changingList && migrate) {
        const { backupPath } = ledger.reset();
        info(chalk.dim(`Sync ledger reset${backupPath ? ` (old id-map backed up: ${backupPath})` : ''} — the next sync creates all local tasks in the new list.`));
      } else if (changingList) {
        info(chalk.dim('Task mappings kept — sync keeps updating the existing remote tasks by id.'));
      }

      updateSetupConfig(projectRoot, {
        clickup: { ...existing, teamId, spaceId, listId, changelogTarget: existing.changelogTarget ?? 'comments' },
      });
      success(`ClickUp target set: team ${teamId}, space ${spaceId}, list ${listId}.`);
    });

  config
    .command('clickup-token [token]')
    .description('Store a ClickUp API key in the gitignored secrets file (never .config.json)')
    .option('--user <name>', 'Scope the token to a person from the people roster')
    .action(async (token: string | undefined, opts: { user?: string }) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;

      let value = token;
      if (!value) {
        // Piped value (echo "$KEY" | dreamcontext config clickup-token) or prompt.
        if (!process.stdin.isTTY) {
          try {
            const { readFileSync } = await import('node:fs');
            value = readFileSync(0, 'utf-8').trim();
          } catch {
            value = '';
          }
        }
        if (!value) {
          value = (await promptInput({ message: 'ClickUp API key (pk_…):' })).trim();
        }
      }

      if (!value) {
        error('No token provided.');
        process.exitCode = 1;
        return;
      }

      const user = opts.user ? slugify(opts.user) : undefined;
      try {
        // writeClickUpToken guarantees the .gitignore entry exists BEFORE the
        // secrets file is written, and aborts if .gitignore can't be updated.
        writeClickUpToken(projectRoot, value, user);
      } catch (err) {
        error((err as Error).message);
        process.exitCode = 1;
        return;
      }

      success(
        user
          ? `ClickUp token stored for ${user} (${maskToken(value)}).`
          : `ClickUp token stored (${maskToken(value)}).`,
      );
      if (token) {
        // Passed as a CLI argument → it's now in shell history.
        info(chalk.dim('Tip: pipe it next time (`echo "$KEY" | dreamcontext config clickup-token`) to keep it out of shell history.'));
      }
      info(chalk.dim('Saved to _dream_context/state/.secrets.json (gitignored, mode 0600).'));
      if (!hasSecretsFile(projectRoot)) {
        // Defensive: should be unreachable — writeClickUpToken just wrote it.
        error('Secrets file missing after write — check filesystem permissions.');
        process.exitCode = 1;
      }
    });

  config
    .command('github-repo <owner> <repo>')
    .description('Set the GitHub owner/repo the tasks sync against')
    .action((owner: string, repo: string) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;
      const existing = readSetupConfig(projectRoot)?.github ?? {};
      updateSetupConfig(projectRoot, {
        github: { ...existing, owner: owner.trim(), repo: repo.trim(), changelogTarget: existing.changelogTarget ?? 'comments' },
      });
      success(`GitHub target set: ${owner.trim()}/${repo.trim()}.`);
    });

  config
    .command('github-token [token]')
    .description('Advanced: store a project-only GitHub token (the GitHub sign-in in Settings → GitHub is the normal way; this token overrides it for this project)')
    .option('--user <name>', 'Scope the token to a person from the people roster')
    .action(async (token: string | undefined, opts: { user?: string }) => {
      const projectRoot = requireProjectRoot();
      if (!projectRoot) return;

      let value = token;
      if (!value) {
        // Piped value (echo "$KEY" | dreamcontext config github-token) or prompt.
        if (!process.stdin.isTTY) {
          try {
            const { readFileSync } = await import('node:fs');
            value = readFileSync(0, 'utf-8').trim();
          } catch {
            value = '';
          }
        }
        if (!value) {
          value = (await promptInput({ message: 'GitHub token (classic PAT with `repo`, or fine-grained with Issues + Metadata):' })).trim();
        }
      }

      if (!value) {
        error('No token provided.');
        process.exitCode = 1;
        return;
      }

      const user = opts.user ? slugify(opts.user) : undefined;
      try {
        // writeGitHubToken guarantees the .gitignore entry exists BEFORE the
        // secrets file is written, and aborts if .gitignore can't be updated.
        writeGitHubToken(projectRoot, value, user);
        // A new token is a fresh start: an old demotion marker is about the old value.
        if (!user) clearProjectGitHubDemotion(projectRoot);
      } catch (err) {
        error((err as Error).message);
        process.exitCode = 1;
        return;
      }

      success(
        user
          ? `GitHub token stored for ${user} (${maskToken(value)}).`
          : `GitHub token stored (${maskToken(value)}).`,
      );
      if (token) {
        // Passed as a CLI argument → it's now in shell history.
        info(chalk.dim('Tip: pipe it next time (`echo "$KEY" | dreamcontext config github-token`) to keep it out of shell history.'));
      }
      info(chalk.dim('Saved to _dream_context/state/.secrets.json (gitignored, mode 0600).'));
      if (!hasSecretsFile(projectRoot)) {
        // Defensive: should be unreachable — writeGitHubToken just wrote it.
        error('Secrets file missing after write — check filesystem permissions.');
        process.exitCode = 1;
      }
    });
}
