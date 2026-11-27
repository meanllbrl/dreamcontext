import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, win32 } from 'node:path';
import { win32AbsolutePathDirs } from './proc.js';

/**
 * Finding `claude` when the shell can't — and the one-line rc export that fixes
 * it for good.
 *
 * Claude Code does NOT live in npm's global bin any more: both `npm install -g
 * @anthropic-ai/claude-code` and the official `install.sh` land the real binary
 * in `~/.local/bin`, a directory that is not on a default macOS/Linux PATH. The
 * documented last step of an install is the echo:
 *
 *     echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
 *
 * Skip it and `claude` exists on disk while every `$SHELL -ilc 'exec claude …'`
 * spawn we make (capabilities probe, embedded terminal, chat, sleepy capture,
 * tab titling) reports "command not found" — the whole agent surface stays
 * greyed out behind a CLI that IS installed. That is precisely what the in-app
 * installer used to leave behind: it ran the npm install and stopped.
 *
 * Two halves live here, and both are needed:
 *  • The binary resolvers (`claude-launch.ts`, the one launcher, D12) — resolve the
 *    binary from the known install locations so our own spawns work IMMEDIATELY,
 *    with no rc edit and no shell restart. Only the folder list lives here.
 *  • `ensureClaudeOnShellPath()` — perform the missing echo, idempotently and in
 *    a marked block, so the user's OWN terminals (and the "Open in Terminal"
 *    hand-off, which we don't control the env of) find it too.
 *
 * Windows has no login shell and no rc file, so only the first half applies: the resolver
 * returns an absolute `claude.exe` (PATH, npm's global bin, WinGet) and every spawn hands argv
 * straight to it. A `.cmd` shim is never returned: spawning one without a shell throws EINVAL,
 * so the shim is resolved to the `claude.exe` it wraps instead.
 */


/** Comment header written above the export so the block is recognisable + greppable. */
export const RC_MARKER = '# dreamcontext: Claude Code CLI on PATH';

/**
 * Directories Claude Code is known to install into, most-likely first. These are
 * probed only as a FALLBACK — a `claude` already resolvable on the user's PATH
 * always wins, so a hand-rolled/dev build is never shadowed by one of these.
 */
export function claudeBinDirs(): string[] {
  const home = homedir();
  const dirs = [
    join(home, '.local', 'bin'),    // native installer + where the npm package migrates to
    join(home, '.claude', 'local'), // legacy `claude migrate-installer` target
    join(home, '.bun', 'bin'),
    dirname(process.execPath),      // npm global bin, when we run on the user's own node
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  return [...new Set(dirs)].filter((d) => d && d !== '/' && d !== '.');
}

export type { Win32ClaudeProbe } from './claude-launch.js';
/** The PATH and shell-rc helpers that call the resolver live with it, in the launcher (D12). */
export { claudeAwarePath, fixClaudeShellPath } from './claude-launch.js';

/** The PATH of `env` as Windows directories (any key case: `Path`), unquoted, absolute only: a
 *  relative entry would make the lookup depend on the working folder (see lib/proc.ts). */
function win32PathDirs(env: NodeJS.ProcessEnv): string[] {
  return win32AbsolutePathDirs(env);
}

/** First `<PATH dir>\<name>` that exists, for tools (npm.cmd, dreamcontext.cmd) the shell would find. */
export function whichOnPathWin32(
  names: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = existsSync,
): string | null {
  for (const dir of win32PathDirs(env)) {
    for (const name of names) {
      const p = win32.join(dir, name);
      if (exists(p)) return p;
    }
  }
  return null;
}

/** Result of attempting the echo. `wrote` empty + `alreadyConfigured` empty means it failed. */
export interface ShellRcFix {
  /** Directory that was put on PATH. */
  dir: string;
  /** The exact line written — also what the user should add by hand if we couldn't. */
  line: string;
  /** Rc files actually appended to. */
  wrote: string[];
  /** Rc files that already referenced `dir` (nothing to do). */
  alreadyConfigured: string[];
}

/**
 * Which rc file(s) a login shell of `shell` actually reads. We spawn with `-ilc`
 * (interactive login), so the interactive rc is what matters for US; the login
 * profile is extended too where it exists so the user's own terminal agrees.
 */
function rcTargets(shell: string): string[] {
  const home = homedir();
  const name = basename(shell || '');
  if (name === 'fish') return [join(home, '.config', 'fish', 'config.fish')];
  if (name === 'bash') {
    const files = [join(home, '.bashrc')];
    // A macOS login bash reads ~/.bash_profile and frequently does NOT source
    // ~/.bashrc. Extend it too — but only if it already exists: creating one
    // would silently shadow an existing ~/.bash_login / ~/.profile.
    const profile = join(home, '.bash_profile');
    if (existsSync(profile)) files.push(profile);
    return files;
  }
  // zsh is also the empty-$SHELL default, matching every spawn site's `|| '/bin/zsh'`.
  if (name === 'zsh' || !name) return [join(home, '.zshrc')];
  return [join(home, '.profile')]; // sh/dash/ksh/unknown — the POSIX fallback
}

/** `$HOME`-relative form of `dir`, or null when it lives outside the home directory. */
function homeRelative(dir: string): string | null {
  const home = homedir();
  return dir.startsWith(`${home}/`) ? `$HOME/${dir.slice(home.length + 1)}` : null;
}

/** The export statement, in the syntax of `shell`. */
export function claudePathExportLine(dir: string, shell: string = process.env.SHELL || '/bin/zsh'): string {
  const ref = homeRelative(dir) ?? dir;
  return basename(shell) === 'fish'
    ? `set -gx PATH "${ref}" $PATH`
    : `export PATH="${ref}:$PATH"`;
}

/** Comment header above the managed Node folders' PATH line (the desktop app / install.sh layout). */
export const NODE_RC_MARKER = '# dreamcontext: Node.js on PATH';
/** Comment header above the global dreamcontext CLI folder's PATH line. */
export const CLI_RC_MARKER = '# dreamcontext: dreamcontext CLI on PATH';

/**
 * Characters that may never reach a shell startup file. The line is written as
 * `export PATH="<dir>:$PATH"`, so anything that is live inside double quotes
 * (`"`, `$`, backtick, backslash) or that ends the line (CR, LF, NUL) would let
 * a folder name run code in every future shell. Such a folder is refused, never
 * escaped: the caller falls back to the manual step.
 */
const UNSAFE_RC_CHARS = /["$`\\\n\r\0]/;

/** Result of {@link ensureDirOnShellPath}: `refused` set means nothing was written. */
export type ShellPathFix = ShellRcFix & { refused?: 'unsafe-chars' };

/**
 * Append `export PATH="<dir>:$PATH"` (fish: `set -gx PATH "<dir>" $PATH`) under
 * `marker` to the user's shell rc, so `dir` is on PATH in every future shell.
 *
 * - NFC-normalised first, so a Turkish folder name (`Öğretmen`) is written in
 *   one canonical byte form whatever form the caller got it in.
 * - Refuses a folder containing a character from {@link UNSAFE_RC_CHARS}.
 * - Idempotent: an rc that already mentions `dir` (literally or as `$HOME/…`) is
 *   left completely alone, so repeated installs never stack duplicate entries.
 * - Non-throwing: an unwritable rc comes back absent from both lists and the
 *   caller shows the manual command instead.
 */
export function ensureDirOnShellPath(
  dirIn: string,
  marker: string,
  shell: string = process.env.SHELL || '/bin/zsh',
): ShellPathFix {
  const dir = dirIn.normalize('NFC');
  if (UNSAFE_RC_CHARS.test(dir) || UNSAFE_RC_CHARS.test(marker)) {
    return { dir, line: '', wrote: [], alreadyConfigured: [], refused: 'unsafe-chars' };
  }
  const line = claudePathExportLine(dir, shell);
  const homeRef = homeRelative(dir);
  const fix: ShellPathFix = { dir, line, wrote: [], alreadyConfigured: [] };

  for (const file of rcTargets(shell)) {
    try {
      const existing = existsSync(file) ? readFileSync(file, 'utf-8') : '';
      const normalized = existing.normalize('NFC');
      if (normalized.includes(dir) || (homeRef && normalized.includes(homeRef))) {
        fix.alreadyConfigured.push(file);
        continue;
      }
      mkdirSync(dirname(file), { recursive: true }); // fish's ~/.config/fish may not exist yet
      const gap = existing && !existing.endsWith('\n') ? '\n' : '';
      appendFileSync(file, `${gap}\n${marker}\n${line}\n`, 'utf-8');
      fix.wrote.push(file);
    } catch {
      /* unwritable — reported by absence from both lists; caller falls back to the manual hint */
    }
  }
  return fix;
}

/**
 * The missing echo for Claude Code: put `dir` (where `claude` lives) on the
 * user's shell PATH. A thin wrapper over {@link ensureDirOnShellPath} under the
 * Claude marker, kept for its existing callers.
 */
export function ensureClaudeOnShellPath(
  dir: string,
  shell: string = process.env.SHELL || '/bin/zsh',
): ShellPathFix {
  return ensureDirOnShellPath(dir, RC_MARKER, shell);
}
