/**
 * An old npm `dreamcontext` in the way of the desktop app's own CLI (owner 2026-12-23).
 *
 * The app ships its CLI; npm no longer gets releases. A Mac that once ran `npm install -g
 * dreamcontext` keeps that copy, and its shell finds it before the app's. Removing it by hand can
 * leave the Mac with no command at all: the app writes its launcher and PATH line only when no
 * global CLI exists. So the order here is fixed: launcher and PATH line in place, both proven in a
 * fresh login shell, only then the npm copy goes, then the fresh shell is asked again.
 *
 * Only the app's own CLI does this (Mac, `onAppRuntime`), only to copies OLDER than itself. A copy
 * as new or newer (a local tarball install) stays; with a linked checkout on the machine nothing
 * is touched. Never sudo: a folder that needs it gets the one command to run.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { ensureAppCliOnShellPath, onAppRuntime, type AppCliEnv } from './app-cli-path.js';
import { cliShimDir } from './automations/cli-path.js';
import { classifyCli } from './cli-precedence.js';
import { dreamcontextVersion } from './manifest.js';
import { cliPackageVersion, npmInstallCommand, resolveNpmTarget, type NpmTarget } from './npm-target.js';
import { realPath } from './real-path.js';
import { findTool, isExecutableFile, knownToolDirs, LOGIN_SCRIPT, parseLoginPath, systemToolDirs } from './tool-finder.js';
import { compareVersions } from './version-check.js';

export interface OldNpmCopy { version: string; target: NpmTarget }

export interface FindOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** The version a copy is compared with. Default: this CLI's own. */
  appVersion?: string;
  /** Folders outside the home (tests pass none). */
  system?: readonly string[];
  /** More folders to look in: the login shell's PATH. */
  extra?: readonly string[];
  /** The Node this CLI runs on; an npm beside it serves a prefix without its own. */
  execPath?: string;
}

/** Every npm copy older than the app's CLI, in every Node install, and a linked checkout if there
 *  is one. Reads folders, starts nothing. */
export function findOldNpmCopies(o: FindOptions = {}): { old: OldNpmCopy[]; checkout: string | null } {
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  const own = o.appVersion ?? dreamcontextVersion();
  const dirs = new Set([...(env.PATH ?? '').split(delimiter), ...(o.extra ?? []), ...knownToolDirs(home, env, o.system ?? systemToolDirs())]);
  const old = new Map<string, OldNpmCopy>();
  let checkout: string | null = null;
  for (const dir of dirs) {
    if (!isAbsolute(dir)) continue;
    const bin = join(dir, 'dreamcontext');
    if (!isExecutableFile(bin)) continue;
    let real: string;
    try { real = realPath(bin); } catch { continue; }
    const version = cliPackageVersion(real);
    if (!version) continue;
    const target = resolveNpmTarget(bin, { execPath: o.execPath });
    if (target) {
      if (compareVersions(version, own) < 0) old.set(target.entry, { version, target });
    } else if (classifyCli({ windows: false, home, entry: real, exec: process.execPath, pkgName: 'dreamcontext', record: null, installLocation: null }) === 'linked-checkout') {
      checkout = real;
    }
  }
  return { old: [...old.values()], checkout };
}

/** By the launcher's full path: an old copy may still answer the bare name. */
export const REMOVE_OLD_NPM_COMMAND = '~/.dreamcontext/bin/cli/dreamcontext doctor --remove-old-npm --yes';

/** The session-start line, or '' on every machine without an old copy in the way. Never throws. */
export function oldNpmNotice(o: FindOptions & AppCliEnv = {}): string {
  try {
    if (!onAppRuntime(o)) return '';
    const { old, checkout } = findOldNpmCopies(o);
    if (!old.length || checkout) return '';
    return `An old npm copy of dreamcontext (${old.map((c) => c.version).join(', ')}) is in the way of the app's ${o.appVersion ?? dreamcontextVersion()}. Tell the user in one plain sentence and, on their yes, run: ${REMOVE_OLD_NPM_COMMAND}`;
  } catch {
    return '';
  }
}

export interface RunResult { ok: boolean; output: string }

export interface RemoveOptions extends FindOptions, AppCliEnv {
  yes?: boolean;
  /** A script in a fresh login shell, as a new Terminal window would run it. */
  freshShell?: (script: string) => RunResult;
  run?: (file: string, args: string[], env: NodeJS.ProcessEnv) => RunResult;
  say?: (line: string) => void;
}

function spawned(file: string, args: string[], env: NodeJS.ProcessEnv, timeout: number): RunResult {
  const r = spawnSync(file, args, { env, encoding: 'utf-8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  return { ok: r.status === 0, output: `${r.stdout ?? ''}${r.status === 0 ? '' : r.stderr || r.error?.message || ''}` };
}

/** Nothing of this process's PATH goes in: what answers is what the shell files say. */
function defaultFreshShell(home: string, env: NodeJS.ProcessEnv): (script: string) => RunResult {
  const clean: NodeJS.ProcessEnv = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TERM: 'dumb' };
  for (const k of ['USER', 'LOGNAME', 'SHELL', 'LANG', 'ZDOTDIR']) if (env[k]) clean[k] = env[k];
  return (script) => spawned(env.SHELL || '/bin/zsh', ['-ilc', script], clean, 30_000);
}

/** The version line in a shell's output, which an rc file may have written to as well. */
const versionIn = (r: RunResult): string | null =>
  r.output.split('\n').map((l) => l.trim()).reverse().find((l) => /^\d+\.\d+\.\d+\S*$/.test(l)) ?? null;

const quoted = (s: string): string => (/^[A-Za-z0-9_/.@+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const uninstallLine = (c: OldNpmCopy): string => `npm uninstall -g dreamcontext --prefix ${quoted(c.target.prefix)}`;

function writable(c: OldNpmCopy): boolean {
  try {
    for (const p of [join(c.target.prefix, 'bin'), join(c.target.prefix, 'lib', 'node_modules')]) accessSync(p, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** `dreamcontext doctor --remove-old-npm`. Returns the exit code. */
export function removeOldNpmCopies(o: RemoveOptions = {}): number {
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  const own = o.appVersion ?? dreamcontextVersion();
  const say = o.say ?? ((l: string) => console.log(l));
  if (!onAppRuntime(o)) {
    say("Nothing was changed: only the dreamcontext Mac app's own command removes an old npm copy, and this is not it. With the app installed, run ~/.dreamcontext/bin/cli/dreamcontext doctor --remove-old-npm");
    return 0;
  }
  const fresh = o.freshShell ?? defaultFreshShell(home, env);
  const loginDirs = (): string[] => (parseLoginPath(fresh(LOGIN_SCRIPT).output) ?? '').split(delimiter).filter(Boolean);
  const { old, checkout } = findOldNpmCopies({ ...o, home, env, appVersion: own, extra: o.extra ?? loginDirs() });
  if (checkout) {
    say(`This Mac runs dreamcontext from a checkout (${checkout}). Nothing was changed.`);
    return 0;
  }
  if (!old.length) {
    say(`No npm copy older than the app's ${own}. Nothing was changed.`);
    return 0;
  }
  say(`Older than the app's ${own}:`);
  for (const c of old) say(`  ${c.version}  ${c.target.prefix}`);
  if (!o.yes) {
    say("Add --yes to put the app's own command in place, check it, and then remove these.");
    return 0;
  }

  const stop = (why: string): number => {
    say(`Stopped, and no npm copy was removed: ${why}`);
    return 1;
  };
  const dir = cliShimDir(home);
  const fix = ensureAppCliOnShellPath({ ...o, home, globalCli: '' });
  if (!fix) return stop("the app's own command could not be written. Move the app to Applications, open it from there and try again.");
  if (!fix.wrote.length && !fix.alreadyConfigured.length) return stop(`the shell file could not be changed. Add this line to it and try again: ${fix.line || dir}`);
  if (!loginDirs().includes(dir)) return stop(`a new Terminal does not have ${dir} on its PATH yet.`);
  const answers = versionIn(fresh(`${quoted(join(dir, 'dreamcontext'))} --version`));
  if (answers !== own) return stop(`the app's own command answered ${answers ?? 'nothing'} instead of ${own}.`);
  say(`The app's command works in a new Terminal (${own}).`);

  const run = o.run ?? ((file: string, args: string[], e: NodeJS.ProcessEnv) => spawned(file, args, e, 180_000));
  let left = 0;
  const removed: OldNpmCopy[] = [];
  for (const c of old) {
    const { prefix, npm } = c.target;
    if (!writable(c)) {
      left += 1;
      say(`${c.version} in ${prefix} needs an administrator. Run this yourself: sudo ${uninstallLine(c)}`);
      continue;
    }
    // The npm of that same install; a bare prefix has none, so any npm, pinned to the prefix.
    const found = npm === 'npm' ? findTool(['npm'], { home, env, loginPath: null, ...(o.system ? { system: o.system } : {}) }) : npm;
    if (!found) {
      left += 1;
      say(`No npm was found to remove ${c.version} in ${prefix}. Run this yourself: ${uninstallLine(c)}`);
      continue;
    }
    const itsNode = join(prefix, 'bin', 'node');
    const node = isExecutableFile(itsNode) ? itsNode : o.execPath ?? process.execPath;
    const cmd = npmInstallCommand(['uninstall', '-g', 'dreamcontext'], { ...c.target, npm: found }, node);
    const r = run(cmd.file, cmd.args, { ...env, PATH: [join(prefix, 'bin'), dirname(found), dirname(node), env.PATH].filter(Boolean).join(delimiter) });
    if (!r.ok || existsSync(c.target.entry)) {
      left += 1;
      const tail = r.output.trim().split('\n').slice(-3).join('\n  ');
      say(`npm did not remove ${c.version} in ${prefix}. Run this yourself: ${uninstallLine(c)}${tail ? `\n  ${tail}` : ''}`);
      continue;
    }
    removed.push(c);
    say(`Removed ${c.version} from ${prefix}.`);
  }

  const now = versionIn(fresh('dreamcontext --version'));
  if (now === own) {
    say(`Done: a new Terminal runs dreamcontext ${own}.${left ? ' An old copy is still on the disk (above).' : ''}`);
    return left ? 1 : 0;
  }
  say(`A new Terminal answers ${now ?? 'nothing'} instead of ${own}.`);
  for (const c of removed) say(`  To undo: npm install -g dreamcontext@${c.version} --prefix ${quoted(c.target.prefix)}`);
  return 1;
}
