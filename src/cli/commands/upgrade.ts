import { onAppRuntime } from '../../lib/app-cli-path.js';
import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { globalTeamProjectRoot } from '../../lib/global-team/home.js';
import { existsSync } from 'node:fs';
import chalk from 'chalk';
import { confirm } from '@inquirer/prompts';
import { dreamcontextVersion } from '../../lib/manifest.js';
import { readVersionCache, writeVersionCache } from '../../lib/version-check.js';
import { resolveContextRoot } from '../../lib/context-path.js';
import { listVaults, type Vault } from '../../lib/vaults.js';
import { acquireProjectUpdatesLock, diskBusyReason, releaseProjectUpdatesLock } from '../../lib/project-catch-up.js';
import { appUpdatesItself, readAppManifest } from './app.js';
import {
  npmInstallCommand,
  pathWithNode,
  resolveNpmTarget,
  targetCliEntry,
  upgradedCliCommand,
  type NpmTarget,
} from '../../lib/npm-target.js';
import {
  buildNotifierApp,
  inspectNotifier,
  type BuildNotifierResult,
  type NotifierState,
} from '../../lib/automations/notifier.js';

// ─── Types ──────────────────────────────────────────────────────────────────

/** Injectable installer for testing — receives the same args as execFileSync npm. */
export type Installer = (args: string[]) => void;

/** Result of refreshing one project. */
export interface ProjectUpdateResult {
  vault: Vault;
  ok: boolean;
  error?: string;
}

export interface UpgradeOpts {
  /** Injected installer; defaults to execFileSync('npm', ['install', '-g', 'dreamcontext@latest']) */
  installer?: Installer;
  /** Injected latest-version source for --check; defaults to a live `npm view` */
  latestVersion?: () => string | null;
  /** Injected live latest-version source for --check; takes precedence over latestVersion */
  liveLatest?: () => string | null;
  /** Non-interactive: refresh every registered project without prompting. */
  yes?: boolean;
  /** Injected vault lister (testing); defaults to listVaults(). */
  vaultLister?: () => Vault[];
  /** Injected per-project updater (testing); defaults to spawning the upgraded CLI's `update --yes`. */
  projectUpdater?: (vault: Vault) => ProjectUpdateResult;
  /** Injected confirm prompt (testing); defaults to an interactive y/N. */
  confirmAll?: (count: number) => Promise<boolean>;
  /** Injected desktop-app install check (testing); defaults to readAppManifest() !== null. */
  appInstalledCheck?: () => boolean;
  /** Injected desktop-app updater (testing); defaults to spawning the upgraded CLI's `app update`. */
  appUpdater?: () => { ok: boolean; error?: string };
  /** Injected "this is the desktop app's own CLI" check (testing); defaults to {@link onAppRuntime}. */
  appRuntime?: () => boolean;
  /** Injected "the app updates itself" check (testing); defaults to {@link appOwnsItsUpdate}. */
  appSelfUpdating?: () => boolean;
  /** Injected notifier state (testing); defaults to inspectNotifier(). MUST be
   *  injected by tests — the real one reads the developer's own ~/.dreamcontext. */
  notifierState?: () => NotifierState;
  /** Injected notifier rebuild (testing); defaults to buildNotifierApp(). MUST
   *  be injected by tests: the real one COMPILES AND REPLACES the bundle in the
   *  developer's home, which a unit test must never do. */
  notifierBuilder?: () => BuildNotifierResult;
}

// ─── Default implementations ─────────────────────────────────────────────────

/** The global install this upgrade writes to (src/lib/npm-target.ts), read once per process. */
let cachedTarget: NpmTarget | null | undefined;
function upgradeTarget(): NpmTarget | null {
  if (cachedTarget === undefined) cachedTarget = resolveNpmTarget(targetCliEntry());
  return cachedTarget;
}

function defaultInstaller(args: string[]): void {
  const target = upgradeTarget();
  if (target) console.log(chalk.dim(`  into ${target.prefix} (the install this dreamcontext runs from)`));
  const cmd = npmInstallCommand(args, target);
  execFileSync(cmd.file, cmd.args, { stdio: 'inherit', env: { ...process.env, PATH: pathWithNode() } });
}

/** The upgraded CLI running `subArgs`: itself by path when the install is known, else npx. */
function upgradedCli(subArgs: string[]): { file: string; args: string[] } {
  if (onAppRuntime() && process.argv[1]) return { file: process.execPath, args: [process.argv[1], ...subArgs] };
  return upgradedCliCommand(subArgs, upgradeTarget()) ?? { file: 'npx', args: ['dreamcontext', ...subArgs] };
}

/**
 * Inside the desktop app, a published Developer ID release updates itself (the in-app updater,
 * desktop/src-tauri/src/updater.rs): downloading it here as well would race that updater for
 * the same bundle. A local build, or a run from a terminal, still updates the app here.
 */
function appOwnsItsUpdate(): boolean {
  if (process.env.DREAMCONTEXT_DESKTOP !== '1') return false;
  const installed = readAppManifest();
  return installed !== null && appUpdatesItself(installed);
}

/**
 * Refresh one project's installed files using the NEWLY upgraded global CLI.
 *
 * We cannot call the update logic in-process — this process is still the OLD
 * version. Spawning the freshly-installed CLI by path (`node <entry> update
 * --yes`, or `npx dreamcontext update --yes` when the install is unknown) in the
 * vault directory runs the new binary's update flow (skill + agents + hooks + packs +
 * references). `--yes` skips the stale-file delete prompts so it is unattended.
 * Never throws — failures are captured per-vault so one bad project does not
 * abort the rest.
 */
function defaultProjectUpdater(vault: Vault): ProjectUpdateResult {
  if (!existsSync(vault.path)) {
    return { vault, ok: false, error: 'project folder no longer exists' };
  }
  try {
    const cmd = upgradedCli(['update', '--yes']);
    execFileSync(cmd.file, cmd.args, {
      cwd: vault.path,
      stdio: 'inherit',
      env: { ...process.env, PATH: pathWithNode() },
    });
    return { vault, ok: true };
  } catch (e) {
    // `update` exits non-zero when it refused to do anything (no installed
    // platform) or blew up mid-refresh, and this is where that lands. Report the
    // code, not execFileSync's "Command failed: npx dreamcontext update --yes" —
    // the child inherited this terminal, so its own message is already on
    // screen and the summary line only has to point back at it.
    const status = (e as { status?: unknown }).status;
    if (typeof status === 'number') {
      return { vault, ok: false, error: `update exited ${status} — see its output above` };
    }
    return { vault, ok: false, error: (e as Error).message };
  }
}

async function defaultConfirmAll(count: number): Promise<boolean> {
  return confirm({
    message: `Also refresh ${count} registered dreamcontext project(s) to the new version?`,
    default: true,
  });
}

/**
 * Update the installed desktop app using the NEWLY upgraded global CLI (spawns
 * `npx dreamcontext app update`). Never throws — a failed app update never
 * aborts the rest of the upgrade.
 */
function defaultAppUpdater(): { ok: boolean; error?: string } {
  try {
    const cmd = upgradedCli(['app', 'update']);
    execFileSync(cmd.file, cmd.args, { stdio: 'inherit', env: { ...process.env, PATH: pathWithNode() } });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

function projectRootForCache(): string {
  // resolveContextRoot() returns _dream_context/ path; the version cache lives
  // under the project root (parent of _dream_context/).
  const contextDir = resolveContextRoot();
  return contextDir ? dirname(contextDir) : process.cwd();
}

/**
 * Fetch the latest dreamcontext version live from npm for `--check`.
 * Runs `npm view dreamcontext version` (5s timeout), validates the output looks
 * like a semver, and returns null on ANY failure (offline, npm missing, timeout,
 * malformed output). Never throws.
 *
 * On success, best-effort writes the version cache so the in-session update
 * nudge benefits from the fresh value. A cache-write failure never breaks
 * `--check` (writeVersionCache already swallows its own errors).
 */
function defaultLiveLatest(): string | null {
  let latest: string | null = null;
  try {
    const raw = execFileSync('npm', ['view', 'dreamcontext', 'version'], {
      env: { ...process.env, PATH: pathWithNode() },
      timeout: 5_000,
      encoding: 'utf-8',
    });
    const trimmed = (typeof raw === 'string' ? raw : '').trim();
    if (/^\d+\.\d+/.test(trimmed)) latest = trimmed;
  } catch {
    return null;
  }

  if (latest !== null) {
    // Best-effort cache warm — must never break --check.
    try {
      const root = projectRootForCache();
      const existing = readVersionCache(root);
      writeVersionCache(root, {
        checkedAt: Date.now(),
        latestCli: latest,
        ttlHours: existing?.ttlHours ?? 24,
      });
    } catch {
      // cache warm is best-effort; ignore
    }
  }

  return latest;
}

// ─── Desktop app refresh ──────────────────────────────────────────────────────

/**
 * If the macOS desktop app is installed, bring it to the latest release too — so
 * `dreamcontext upgrade` is the single command that updates the CLI, the app,
 * and every project. Gated like the project refresh: silent skip when the app
 * isn't installed; auto with `--yes`; do-it in an interactive TTY; hint-only in
 * a non-interactive run without `--yes` (never download unattended in CI/tests).
 */
async function maybeUpdateApp(opts?: UpgradeOpts): Promise<void> {
  const installed = (opts?.appInstalledCheck ?? (() => readAppManifest() !== null))();
  if (!installed) return;
  if ((opts?.appSelfUpdating ?? appOwnsItsUpdate)()) {
    console.log(chalk.dim('The desktop app updates itself in-app; not downloading it here.'));
    return;
  }

  const auto = opts?.yes === true;
  const interactive = process.stdin.isTTY === true;
  if (!auto && !interactive) {
    console.log(
      chalk.dim(
        'Tip: the desktop app is installed — run `dreamcontext upgrade --yes` (or `dreamcontext app update`) to update it too.',
      ),
    );
    return;
  }

  console.log(chalk.cyan('\n↻ Updating the desktop app…'));
  const result = (opts?.appUpdater ?? defaultAppUpdater)();
  if (result.ok) console.log(chalk.green('✓ Desktop app updated.'));
  else console.log(chalk.yellow(`  ⚠ Desktop app update skipped: ${result.error ?? 'failed'}`));
}

// ─── Cross-project refresh ────────────────────────────────────────────────────

/**
 * After the CLI itself is upgraded, offer to refresh EVERY registered project so
 * the whole machine moves to the new version in one step — the CLI does the
 * fan-out, not the agent. Gated so it is safe and unattended:
 *  - no registered vaults → nothing to do.
 *  - `--yes` → refresh all without asking.
 *  - interactive TTY → ask once ("refresh all N projects?").
 *  - non-interactive without `--yes` → print a hint and refresh nothing
 *    (never spawn updates unattended in a script/CI/test run).
 */
/** The Global team's home rides with the projects (plan ekip-penceresi-v2 C5 G4): its hooks are
 *  what makes it ready, so a release that adds a gate refreshes it too. Never listed elsewhere. */
function withGlobalTeamHome(vaults: Vault[]): Vault[] {
  const root = globalTeamProjectRoot();
  return existsSync(join(root, '_dream_context')) ? [...vaults, { name: 'Global team', path: root }] : vaults;
}

async function maybeUpdateAllProjects(opts?: UpgradeOpts): Promise<void> {
  const vaults = (opts?.vaultLister ?? (() => withGlobalTeamHome(listVaults())))();
  if (vaults.length === 0) return;

  const auto = opts?.yes === true;
  // An injected confirm makes the prompt path reachable in tests; otherwise a
  // real prompt only makes sense at an interactive TTY.
  const canPrompt = process.stdin.isTTY === true || opts?.confirmAll !== undefined;

  if (!auto && !canPrompt) {
    console.log(
      chalk.dim(
        `Tip: ${vaults.length} registered project(s) were not refreshed. ` +
          'Run `dreamcontext upgrade --yes` to refresh them all, or `dreamcontext update` in each.',
      ),
    );
    return;
  }

  let proceed = auto;
  if (!proceed) {
    const confirmFn = opts?.confirmAll ?? defaultConfirmAll;
    proceed = await confirmFn(vaults.length);
  }
  if (!proceed) {
    console.log(chalk.dim('Skipped refreshing other projects. Run `dreamcontext update` in any project later.'));
    return;
  }

  // The app's automatic catch-up shares this lock, so two `update`s never meet in one project.
  // If it holds it now, it is already on the job and its next check covers the new version.
  const locked = !opts?.projectUpdater;
  if (locked && !acquireProjectUpdatesLock()) {
    console.log(chalk.dim('The desktop app is updating projects right now; it will bring them to this version.'));
    return;
  }
  const updater = opts?.projectUpdater ?? defaultProjectUpdater;
  const results: ProjectUpdateResult[] = [];
  try {
    for (const vault of vaults) {
      // The same wait as the automatic catch-up; the app's next check picks these up.
      const wait = existsSync(vault.path) ? diskBusyReason(vault.path, Date.now()) : null;
      if (wait) {
        console.log(chalk.dim(`\n  ${vault.name} waits: ${wait}. Its files follow at the next app check or \`dreamcontext update\` there.`));
        results.push({ vault, ok: false, error: wait });
        continue;
      }
      console.log(chalk.cyan(`\n↻ Refreshing ${chalk.bold(vault.name)} (${vault.path})...`));
      results.push(updater(vault));
    }
  } finally {
    if (locked) releaseProjectUpdatesLock();
  }

  const ok = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log(chalk.green(`✓ Refreshed ${ok.length}/${results.length} project(s).`));
  for (const f of failed) {
    console.log(chalk.yellow(`  ⚠ ${f.vault.name}: ${f.error ?? 'update failed'}`));
  }
}

// ─── Core logic (exported for testing) ───────────────────────────────────────

/**
 * Rebuild the automations notifier bundle when it is installed but was built by
 * an older dreamcontext.
 *
 * `upgrade`'s whole job is "bring this machine current", and the notifier was
 * the one installed artifact it did not reach: the bundle is compiled ONLY by
 * `automations install`, so before this, a fix to the applet shipped to npm and
 * then sat there — every machine that had already installed automations kept
 * running the old applet forever, with nothing anywhere saying so. A notifier
 * bug outliving its own fix is the failure this closes.
 *
 * Deliberately narrow on both sides. It never INSTALLS a notifier for someone
 * who has not opted into automations (absent bundle ⇒ do nothing), and it never
 * rebuilds one that is already current (so a normal upgrade stays silent). Both
 * conditions come from `inspectNotifier`, the same state `install --check`
 * reports. Failure is reported, never thrown: a notifier that could not be
 * rebuilt must not fail the CLI upgrade that was the actual point of the
 * command.
 */
function maybeRefreshNotifier(opts?: UpgradeOpts): void {
  const state = (opts?.notifierState ?? inspectNotifier)();
  if (!state.supported || !state.bundlePresent || state.scriptCurrent) return;
  console.log(chalk.cyan('\n↻ Refreshing the automations notifier…'));
  const built = (opts?.notifierBuilder ?? buildNotifierApp)();
  if (built.built) {
    console.log(chalk.green('✓ Notifier rebuilt — it was compiled by an older dreamcontext.'));
  } else {
    console.log(chalk.yellow(`  ⚠ Notifier refresh skipped: ${built.reason ?? 'failed'}`));
    console.log(chalk.dim('    run `dreamcontext automations install` to rebuild it.'));
  }
}

export async function runUpgrade(
  check: boolean,
  opts?: UpgradeOpts,
): Promise<void> {
  const installer = opts?.installer ?? defaultInstaller;

  if (check) {
    const current = dreamcontextVersion();
    // Pick the first DEFINED source FUNCTION, then call it ONCE. Do NOT chain
    // source VALUES with `??` — an injected `latestVersion: () => null` must be
    // used as-is (its null result → "unknown"), not fall through to a live npm
    // call. This preserves the existing offline-injection --check tests.
    const source = opts?.liveLatest ?? opts?.latestVersion ?? defaultLiveLatest;
    const latest = source();
    if (latest === null) {
      console.log(`dreamcontext ${current} (latest unknown — run without --check to refresh)`);
    } else {
      console.log(`dreamcontext current: ${current}  latest: ${latest}`);
    }
    return;
  }

  // Default: install latest. (Synchronous, before any await — existing
  // un-awaited tests assert the installer fired by this point.)
  if ((opts?.appRuntime ?? onAppRuntime)()) {
    // The app carries its CLI and updates itself; npm's copy is older and would get in its way.
    console.log('This dreamcontext comes with the desktop app, which updates it. Nothing is installed from npm.');
  } else {
    console.log(chalk.cyan('Installing dreamcontext@latest via npm...'));
    // npm install -g dreamcontext@latest — trusted package published by the project owner
    installer(['install', '-g', 'dreamcontext@latest']);
    console.log('');
    console.log(chalk.green('CLI upgraded.'));
  }

  // One command brings the whole machine current: the CLI (above), the desktop
  // app (if installed), then every registered project — so the user never has to
  // run `app update` / `update` by hand (or ask the agent to).
  await maybeUpdateApp(opts);
  await maybeUpdateAllProjects(opts);
  maybeRefreshNotifier(opts);

  console.log(chalk.dim('\nIn each project, the new files take effect next session (hooks re-read them).'));
}

// ─── Command registration ─────────────────────────────────────────────────────

export function registerUpgradeCommand(program: Command): void {
  program
    .command('upgrade')
    .description('Upgrade the dreamcontext CLI, then offer to refresh every registered project to match')
    .option('--check', 'Print current vs latest version and exit without installing')
    .option('-y, --yes', 'Refresh every registered project without prompting (non-interactive)')
    .action(async (options: { check?: boolean; yes?: boolean }, _cmd?: Command, opts?: UpgradeOpts) => {
      await runUpgrade(Boolean(options.check), { ...opts, yes: options.yes });
    });
}
