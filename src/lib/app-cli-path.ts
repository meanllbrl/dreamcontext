/**
 * `dreamcontext` on PATH with no click, when the desktop app runs on its own Node (plan
 * npmsiz-beta C1; fresh-Mac gaps a and b, 2026-11-15).
 *
 * A Mac with no npm has no `dreamcontext` anywhere until the app writes its launcher
 * (`~/.dreamcontext/bin/cli/dreamcontext`, naming the bundle's node and entry). The setup's
 * "Make it available in Terminal" row did that only when clicked, so a new Terminal, the Claude
 * Code hooks (`command -v dreamcontext … || npx`, and a fresh Mac has no npx) and the Claude the
 * app's own terminal opens all missed it. Now:
 *  - at server start on the app runtime, when the machine has NO global CLI (the shell passes
 *    the one it found as DREAMCONTEXT_GLOBAL_CLI): the launcher is written and its folder put on
 *    the shell's rc PATH (the same writer and marker as that setup row). With a global npm CLI
 *    present (the bundle merely newer) the rc is left alone: a permanent line there would shadow
 *    that CLI in every Terminal and outlive an npm update or the app's removal (review r1);
 *  - every Claude the app spawns on the app runtime gets the launcher folder on its PATH, so
 *    its hooks find the CLI even before the rc is read (or when the rc could not be written).
 * Anywhere else (a global npm CLI, a dev checkout) nothing changes. Never throws.
 */
import { homedir } from 'node:os';
import { isAppRuntimeNode } from './onboarding/platform.js';
import { cliAwarePath, cliShimDir } from './automations/cli-path.js';
import { dreamcontextVersion } from './manifest.js';
import { cliPackageVersion, resolveNpmTarget } from './npm-target.js';
import { compareVersions } from './version-check.js';
import { CLI_RC_MARKER, ensureDirOnShellPath, type ShellPathFix } from './claude-path.js';

export interface AppCliEnv {
  execPath?: string;
  entry?: string | undefined;
  home?: string;
  platform?: NodeJS.Platform;
  /** The global CLI the shell found (DREAMCONTEXT_GLOBAL_CLI); set = not a fresh machine. */
  globalCli?: string;
  /** The app CLI's version (tests). */
  appVersion?: string;
}

/** Is this process the desktop app's own CLI on its own Node (Mac)? */
export function onAppRuntime(o: AppCliEnv = {}): boolean {
  if ((o.platform ?? process.platform) === 'win32') return false;
  return isAppRuntimeNode(o.execPath ?? process.execPath, o.home ?? homedir());
}

/** `base` with the app's launcher folder on it when this process is the app runtime; else `base`. */
export function appRuntimePath(base: string, o: AppCliEnv = {}): string {
  if (!onAppRuntime(o)) return base;
  return cliAwarePath(base, {
    execPath: o.execPath ?? process.execPath,
    entry: 'entry' in o ? o.entry : process.argv[1],
    ...(o.home ? { home: o.home } : {}),
  });
}

/**
 * What a login-shell line starts with when an OLDER npm copy is the machine's `dreamcontext`: the
 * app runs its own newer CLI, but the shell's startup files put npm's folder first again, so every
 * hook and command of a chat ran the old one. Set inside the line, after those files ran. `''` in
 * every other case: a linked checkout, a copy as new or newer, no global CLI, not the app runtime.
 * Never throws.
 */
export function appCliLead(o: AppCliEnv = {}): string {
  try {
    if (!onAppRuntime(o)) return '';
    const target = resolveNpmTarget('globalCli' in o ? o.globalCli : process.env.DREAMCONTEXT_GLOBAL_CLI);
    const version = target && cliPackageVersion(target.entry);
    if (!version || compareVersions(version, o.appVersion ?? dreamcontextVersion()) >= 0) return '';
    // Base '' so the launcher is always (re)written for THIS node and entry.
    const dir = appRuntimePath('', o).split(':')[0] ?? '';
    if (!dir.includes('/.dreamcontext/bin/') || /["$`\\\n\r]/.test(dir)) return '';
    return `export PATH="${dir}:$PATH"; `;
  } catch {
    return '';
  }
}

/**
 * At server start: write the launcher and put its folder on the rc PATH. `null` when this is
 * not the app runtime or the launcher could not be written (nothing is added to the rc then).
 */
export function ensureAppCliOnShellPath(
  o: AppCliEnv & { addToShellPath?: (dir: string, marker: string) => ShellPathFix } = {},
): ShellPathFix | null {
  if (!onAppRuntime(o)) return null;
  const globalCli = 'globalCli' in o ? o.globalCli : process.env.DREAMCONTEXT_GLOBAL_CLI;
  if (globalCli && globalCli.trim()) return null;
  try {
    const home = o.home ?? homedir();
    const dir = cliShimDir(home);
    // Base '' so the launcher is always (re)written for THIS node and entry.
    const path = appRuntimePath('', { ...o, home });
    if (!path.split(':').includes(dir)) return null;
    return (o.addToShellPath ?? ensureDirOnShellPath)(dir, CLI_RC_MARKER);
  } catch {
    return null;
  }
}
