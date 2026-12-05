import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, win32 } from 'node:path';
import { claudeBinDirs, ensureClaudeOnShellPath, claudePathExportLine } from './claude-path.js';
import { FLAG_EXTRA_DENY, SHARE_EDGE_DENY } from './claude-settings.js';
import { applyMcpToolTimeoutDefault } from './mcp-timeout.js';
import { win32AbsolutePathDirs } from './proc.js';
import { findTool } from './tool-finder.js';

// A per-call MCP tool limit for every Claude this process starts: set on its own env, which each
// spawn passes on, so a hung server ends its call, never the session, and any limit the owner set
// in a Claude settings file or his shell profile still wins (mcp-timeout.ts). Here, at load,
// because a caller may copy process.env before it asks for a command.
applyMcpToolTimeoutDefault();

/**
 * The ONE place dreamcontext gets a command that runs Claude Code (plan tahta-uyku-kopya D12).
 *
 * Every start passes a {@link SpawnGuard}, checked here at run time against the argv it is given.
 * A guard that does not hold throws {@link SpawnGuardError} and nothing starts. The guard never
 * changes what a caller asks for; it only adds: a `flag` start gets ONE `--settings <path>` whose
 * file holds the caller's own settings plus {@link SHARE_EDGE_DENY}, so no Claude session that
 * dreamcontext starts can read the owner's Cloudflare key, whatever its tools or permission mode.
 *
 * The binary resolvers live here and nowhere else (the sweep test, `claude-launch-sweep.test.ts`,
 * fails on a resolver import or a `claude` literal in a start position anywhere else in `src/`).
 * Every start site is listed in `claude-launch-sites.ts`.
 *
 * Kinds:
 *  - `none`: no model turn. argv[0] is `auth`, `update`, `--version` or `--help`, and argv has no
 *    prompt or session flag.
 *  - `scoped`: a model turn with no tools at all (`--tools ''`).
 *  - `flag`: every other Claude session. Deny entries only narrow, so this is safe for every
 *    session, `bypassPermissions` included. No hook entry is added.
 *  - `not-claude`: the `opts.command` branch of a run that starts Codex or Antigravity: holds only
 *    when the file's basename is not `claude`, and leaves argv untouched.
 */

export type SpawnGuard = 'none' | 'scoped' | 'flag' | 'not-claude';
export const SPAWN_GUARDS: readonly SpawnGuard[] = ['none', 'scoped', 'flag', 'not-claude'];

export class SpawnGuardError extends Error {
  constructor(readonly guard: string, message: string) {
    super(`Claude start refused (${guard}): ${message}`);
    this.name = 'SpawnGuardError';
  }
}

const NONE_SUBCOMMANDS = new Set(['auth', 'update', '--version', '-v', '--help', '-h']);
const SESSION_FLAGS = new Set(['-p', '--print', '--resume', '-r', '--continue', '-c']);

/** True when `argv` carries `--tools ''` (the flag followed by an empty value, or `--tools=`). */
function hasNoTools(argv: readonly string[]): boolean {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--tools' && argv[i + 1] === '') return true;
    if (argv[i] === '--tools=') return true;
  }
  return false;
}

function hasSettings(argv: readonly string[]): boolean {
  return argv.some((a) => a === '--settings' || a.startsWith('--settings='));
}

function isClaudeBasename(file: string): boolean {
  const base = file.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  return base === 'claude' || base === 'claude.exe' || base === 'claude.cmd';
}

/**
 * Throw {@link SpawnGuardError} unless `guard` holds for `argv` (and, for `not-claude`, `file`).
 * Exported for the vendor helper's copy and the tests; callers use {@link claudeCommand}.
 */
export function checkSpawnGuard(guard: SpawnGuard, argv: readonly string[], file?: string): void {
  if (!SPAWN_GUARDS.includes(guard)) throw new SpawnGuardError(String(guard), 'unknown guard');
  if (!Array.isArray(argv) || argv.some((a) => typeof a !== 'string')) throw new SpawnGuardError(guard, 'argv must be strings');
  switch (guard) {
    case 'none':
      if (!NONE_SUBCOMMANDS.has(argv[0] ?? '')) throw new SpawnGuardError(guard, `argv[0] must be auth, update, --version or --help (got ${JSON.stringify(argv[0] ?? '')})`);
      if (argv.some((a) => SESSION_FLAGS.has(a))) throw new SpawnGuardError(guard, 'a prompt or session flag needs a model-turn guard');
      return;
    case 'scoped':
      if (!hasNoTools(argv)) throw new SpawnGuardError(guard, "a scoped start must carry --tools ''");
      return;
    case 'flag':
      if (hasSettings(argv)) throw new SpawnGuardError(guard, 'argv already carries --settings; pass the caller settings through the settings option');
      return;
    case 'not-claude':
      if (typeof file !== 'string' || !file) throw new SpawnGuardError(guard, 'a not-claude start needs its own file');
      if (isClaudeBasename(file)) throw new SpawnGuardError(guard, 'a not-claude start cannot run claude');
      return;
  }
}

// ─── The settings file of a `flag` start ─────────────────────────────────────

/** `~/.dreamcontext/claude-launch/`: content-addressed settings files, 0600 in a 0700 folder. */
export function launchSettingsDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'claude-launch');
}

/** The deny entries (SHARE_EDGE_DENY + FLAG_EXTRA_DENY) merged beside the caller's own (order kept, dedup). Never replaces. */
export function withShareEdgeDeny(settings: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(settings ?? {}) };
  const perms = out.permissions && typeof out.permissions === 'object' && !Array.isArray(out.permissions)
    ? { ...(out.permissions as Record<string, unknown>) } : {};
  const deny = Array.isArray(perms.deny) ? (perms.deny as unknown[]).filter((d): d is string => typeof d === 'string') : [];
  for (const d of [...SHARE_EDGE_DENY, ...FLAG_EXTRA_DENY]) if (!deny.includes(d)) deny.push(d);
  perms.deny = deny;
  out.permissions = perms;
  return out;
}

/**
 * A settings path the launcher can hand on. POSIX: anything but NUL and line breaks, since a
 * shell line never carries the path's text unquoted: our own spawns pass it by env reference
 * ({@link LAUNCH_SETTINGS_ENV}) and Terminal.app's line single-quotes it ({@link shellWord}), so a
 * HOME with a space or `$(` works. win32 (Git Bash, cmd): no quote, `$`, backtick, `%` or `!`.
 */
function shellSafePath(p: string): boolean {
  return process.platform === 'win32' ? /^[A-Za-z]:[\\/][^"$`%!\r\n\0]*$/u.test(p) : /^\/[^\r\n\0]*$/.test(p);
}

/**
 * The env variable a login-shell line names instead of the settings path's text, the same way
 * the MCP stores ride (`$DREAMCONTEXT_MCP_CFG_n`): HOME's text never enters a `-c` string.
 */
export const LAUNCH_SETTINGS_ENV = 'DREAMCONTEXT_LAUNCH_SETTINGS';

function ownedRegular0600(path: string): boolean {
  const st = lstatSync(path);
  if (!st.isFile() || st.isSymbolicLink()) return false;
  if (process.platform === 'win32') return true;
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
  return (st.mode & 0o777) === 0o600;
}

/**
 * Write (or reuse) the settings file for `content` and return its path. A failure throws: a
 * `flag` start never runs without its file. Reuse checks lstat (regular, own, 0600) and the bytes;
 * a mismatch is rewritten atomically. The mtime is touched on reuse so the 30-day sweep keeps it.
 */
export function writeLaunchSettings(content: string, home: string = homedir()): string {
  const dir = launchSettingsDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dst = lstatSync(dir);
  if (dst.isSymbolicLink() || !dst.isDirectory()) throw new SpawnGuardError('flag', 'the launch settings folder is not a plain folder');
  if (process.platform !== 'win32' && (dst.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  const name = `${createHash('sha256').update(content, 'utf8').digest('hex')}.json`;
  const path = join(dir, name);
  if (!shellSafePath(path)) throw new SpawnGuardError('flag', 'the launch settings path is not shell-safe');
  try {
    if (existsSync(path) && ownedRegular0600(path) && readFileSync(path, 'utf8') === content) {
      const now = new Date();
      try { utimesSync(path, now, now); } catch { /* the sweep may then take it after 30 days; it is rewritten on next use */ }
      return path;
    }
  } catch { /* rewritten below */ }
  const tmp = join(dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    // A symlink at `path` is replaced by the rename itself (rename never follows the target).
    renameSync(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* gone */ }
    throw new SpawnGuardError('flag', `the settings file could not be written (${(e as Error).message})`);
  }
  return path;
}

/** Boot: unlink regular `<64 hex>.json` files unused for 30 days. Follows no link, enters no folder. */
export function sweepLaunchSettings(home: string = homedir(), now: number = Date.now(), maxAgeMs = 30 * 86_400_000): number {
  const dir = launchSettingsDir(home);
  let removed = 0;
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return 0;
  } catch { return 0; }
  for (const name of readdirSync(dir)) {
    if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
    const p = join(dir, name);
    try {
      const st = lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (now - st.mtimeMs < maxAgeMs) continue;
      rmSync(p, { force: true });
      removed++;
    } catch { /* next */ }
  }
  return removed;
}

// ─── The binary ──────────────────────────────────────────────────────────────

const BIN_NAMES = ['claude'];

/** Absolute path to an installed `claude`, from the known install folders (uncached), or null. */
function findClaudeBin(): string | null {
  if (process.platform === 'win32') {
    return resolveWin32ClaudeBin({ env: process.env, home: homedir(), exists: existsSync, listDir: safeReaddir });
  }
  for (const dir of claudeBinDirs()) {
    for (const name of BIN_NAMES) {
      const bin = join(dir, name);
      if (existsSync(bin)) return bin;
    }
  }
  // An `npm install -g` under a version manager. Folder reads only: this runs on hot paths.
  return findTool(BIN_NAMES, { path: '', loginPath: null, system: [] });
}

export interface Win32ClaudeProbe {
  env: NodeJS.ProcessEnv;
  home: string;
  exists: (p: string) => boolean;
  listDir: (dir: string) => string[];
}

function safeReaddir(dir: string): string[] {
  try { return readdirSync(dir); } catch { return []; }
}

/**
 * Absolute path to a spawnable `claude.exe` on Windows, or null. PATH first (an existing `claude`
 * always wins), then the known install folders. A `claude.cmd` npm shim is followed to the
 * `bin\claude.exe` it wraps; one without that target is skipped.
 */
function resolveWin32ClaudeBin(probe: Win32ClaudeProbe): string | null {
  const { env, home, exists, listDir } = probe;
  const local = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
  const roaming = env.APPDATA || win32.join(home, 'AppData', 'Roaming');
  const dirs = [...new Set([
    ...win32AbsolutePathDirs(env),
    win32.join(home, '.local', 'bin'),
    win32.join(roaming, 'npm'),
    win32.join(local, 'Microsoft', 'WinGet', 'Links'),
  ])];
  for (const dir of dirs) {
    const exe = win32.join(dir, 'claude.exe');
    if (exists(exe)) return exe;
    if (exists(win32.join(dir, 'claude.cmd'))) {
      const wrapped = win32.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (exists(wrapped)) return wrapped;
    }
  }
  const packages = win32.join(local, 'Microsoft', 'WinGet', 'Packages');
  for (const name of listDir(packages).filter((n) => n.startsWith('Anthropic.ClaudeCode_')).sort()) {
    const exe = win32.join(packages, name, 'claude.exe');
    if (exists(exe)) return exe;
  }
  return null;
}

/**
 * What win32 spawns when no `claude.exe` was found: the native installer's absolute location,
 * never the bare name (libuv looks in the child's working folder first, so a committed
 * `claude.exe` would run); this path fails ENOENT instead.
 */
function win32ClaudeFallback(home: string = process.env.USERPROFILE || homedir()): string {
  return win32.join(home, '.local', 'bin', 'claude.exe');
}

/** The installer's own target (`~/.local/bin/claude`), checked right after an install. */
function localBinClaude(home: string = homedir()): string {
  return process.platform === 'win32' ? win32ClaudeFallback(home) : join(home, '.local', 'bin', 'claude');
}

/** True when a `claude` is installed in a known folder (presence checks; starts nothing). */
export function claudeInstalled(): boolean {
  return findClaudeBin() !== null;
}

/**
 * The path shown on the onboarding facts line (starts nothing). On win32 the probe is the
 * caller's (its env and folder reads); elsewhere the known install folders.
 */
export function claudeBinForDisplay(probe?: Win32ClaudeProbe): string | null {
  if (probe) return resolveWin32ClaudeBin(probe);
  return findClaudeBin();
}

/**
 * `base` PATH with the folder of a discovered `claude` APPENDED when it isn't already there
 * (appended, never prepended: an existing `claude` earlier on PATH keeps winning). A PATH string
 * starts nothing.
 */
export function claudeAwarePath(base: string = process.env.PATH ?? ''): string {
  const bin = findClaudeBin();
  if (!bin) return base;
  const dir = dirname(bin);
  const entries = base.split(delimiter).filter(Boolean);
  if (entries.includes(dir)) return base;
  return [...entries, dir].join(delimiter);
}

/**
 * Finish a Claude Code install: find the binary in the known folders and put its folder on the
 * user's shell PATH. Idempotent and non-throwing; the message is what the caller shows.
 */
export function fixClaudeShellPath(): { ok: boolean; message: string } {
  const bin = findClaudeBin();
  if (!bin) {
    return {
      ok: false,
      message:
        "Couldn't find the claude binary in the usual install locations, so PATH was left alone. " +
        'Add its directory to your shell profile by hand, then reopen the app.',
    };
  }
  const dir = dirname(bin);
  const fix = ensureClaudeOnShellPath(dir);
  if (fix.wrote.length) {
    return { ok: true, message: `Added ${dir} to your PATH in ${fix.wrote.join(', ')} — open a new terminal to pick it up.` };
  }
  if (fix.alreadyConfigured.length) {
    return { ok: true, message: `${dir} is already on your PATH in ${fix.alreadyConfigured.join(', ')}.` };
  }
  return {
    ok: false,
    message: `Couldn't write your shell profile. Run this once, in your terminal:\n  echo '${claudePathExportLine(dir)}' >> ~/.zshrc`,
  };
}

// ─── claudeCommand ───────────────────────────────────────────────────────────

export interface ClaudeCommandOptions {
  /** `flag` only: the caller's own settings, merged with the deny entries into the one file. */
  settings?: Record<string, unknown>;
  /**
   * How the binary is named:
   *  - `spawn` (default): an absolute binary when found; else win32's installer path, or on POSIX
   *    the user's login shell running `exec claude "$@"` (the shell resolves it).
   *  - `direct`: an absolute binary when found, else the bare word (win32: the installer path).
   *    For callers that build their own login-shell fallback around it.
   *  - `word`: the bare word `claude`, resolved by the PATH of the shell line the caller builds.
   *  - `local-bin`: the installer's target `~/.local/bin/claude` (right after an install).
   */
  bin?: 'spawn' | 'direct' | 'word' | 'local-bin';
  /** `not-claude` only: the file the caller runs instead of claude. */
  file?: string;
  /** HOME for the settings folder (tests). */
  home?: string;
  /** Shell for the POSIX login-shell fallback (tests). */
  shell?: string;
}

export interface ClaudeCommand {
  file: string;
  args: string[];
  /** The `--settings` path a `flag` start carries, else null. */
  settingsPath: string | null;
  /** False when no binary was found and the command relies on a shell or a fallback path. */
  resolved: boolean;
  /** The guarded Claude argv alone (no shell wrapper): what a shell line quotes after the binary. */
  argv: string[];
}

/**
 * The only way in dreamcontext to get a command that runs Claude. `guard` is required (a call
 * without one does not compile) and checked at run time against `argv`: when it does not hold,
 * {@link SpawnGuardError} is thrown and the caller starts nothing.
 *
 * `flag` inserts `--settings <path>` at the FRONT of argv (before the prompt and any variadic
 * `--mcp-config`), the same place for every start, so a builder fork's argv shape is stable.
 */
export function claudeCommand(guard: SpawnGuard, argv: readonly string[], opts: ClaudeCommandOptions = {}): ClaudeCommand {
  if (guard === 'not-claude') {
    checkSpawnGuard(guard, argv, opts.file);
    return { file: opts.file as string, args: [...argv], settingsPath: null, resolved: true, argv: [...argv] };
  }
  checkSpawnGuard(guard, argv);
  let guarded = [...argv];
  let settingsPath: string | null = null;
  if (guard === 'flag') {
    settingsPath = writeLaunchSettings(JSON.stringify(withShareEdgeDeny(opts.settings)), opts.home);
    guarded = ['--settings', settingsPath, ...guarded];
  } else if (opts.settings !== undefined) {
    throw new SpawnGuardError(guard, 'only a flag start carries settings');
  }
  const mode = opts.bin ?? 'spawn';
  if (mode === 'word') return { file: 'claude', args: guarded, settingsPath, resolved: true, argv: guarded };
  if (mode === 'local-bin') {
    const bin = localBinClaude(opts.home);
    return { file: bin, args: guarded, settingsPath, resolved: existsSync(bin), argv: guarded };
  }
  const bin = findClaudeBin();
  if (bin) return { file: bin, args: guarded, settingsPath, resolved: true, argv: guarded };
  if (process.platform === 'win32') return { file: win32ClaudeFallback(), args: guarded, settingsPath, resolved: false, argv: guarded };
  if (mode === 'direct') return { file: 'claude', args: guarded, settingsPath, resolved: false, argv: guarded };
  return {
    file: opts.shell ?? (process.env.SHELL || '/bin/zsh'),
    args: ['-ilc', 'exec claude "$@"', 'claude', ...guarded],
    settingsPath, resolved: false, argv: guarded,
  };
}

/** POSIX single-quote a word unless it is plainly safe. */
export function shellWord(s: string): string {
  return /^[A-Za-z0-9_/.,:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * A POSIX shell line that runs Claude through the launcher: `claude <guarded argv>`, each word
 * quoted. The binary is the bare word `claude` (the shell's PATH resolves it) unless `bin` says
 * otherwise. Same guard and settings rules as {@link claudeCommand}.
 */
export function claudeShellLine(guard: Exclude<SpawnGuard, 'not-claude'>, argv: readonly string[], opts: ClaudeCommandOptions = {}): { line: string; settingsPath: string | null } {
  const cmd = claudeCommand(guard, argv, { ...opts, bin: opts.bin ?? 'word' });
  if (cmd.file !== 'claude' && !cmd.resolved && opts.bin !== 'local-bin') {
    // A login-shell fallback is itself a shell; a line never nests one.
    return { line: ['claude', ...cmd.argv].map(shellWord).join(' '), settingsPath: cmd.settingsPath };
  }
  return { line: [cmd.file, ...cmd.args].map(shellWord).join(' '), settingsPath: cmd.settingsPath };
}

/**
 * For a login-shell line our own spawn runs: the guarded argv with the settings path replaced by
 * `$DREAMCONTEXT_LAUNCH_SETTINGS`, plus the env that holds it. The caller quotes each word the way
 * its line already does (double quotes keep the reference expanding); nothing else changes.
 */
export function settingsByEnvRef(cmd: Pick<ClaudeCommand, 'argv' | 'settingsPath'>): { argv: string[]; env: Record<string, string> } {
  if (!cmd.settingsPath) return { argv: [...cmd.argv], env: {} };
  const at = cmd.argv.indexOf(cmd.settingsPath);
  if (at < 1 || cmd.argv[at - 1] !== '--settings') throw new SpawnGuardError('flag', 'the settings path is not where the launcher put it');
  const argv = [...cmd.argv];
  argv[at] = `$${LAUNCH_SETTINGS_ENV}`;
  return { argv, env: { [LAUNCH_SETTINGS_ENV]: cmd.settingsPath } };
}

/** Tests only: the resolvers, which no `src/` file outside this one may import (sweep rule 1). */
export const launchInternals = { findClaudeBin, resolveWin32ClaudeBin, win32ClaudeFallback, localBinClaude };

/** Touch an existing settings file's mtime (a resume keeps reading it). */
export function touchLaunchSettings(path: string): void {
  try { const now = new Date(); if (statSync(path).isFile()) utimesSync(path, now, now); } catch { /* gone */ }
}
