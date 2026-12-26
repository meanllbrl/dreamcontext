import { execFile, execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, rmSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, win32, resolve } from 'node:path';
import { GitSyncError } from './git-errors.js';
import { gitHasSparse, inSideDir, rethrowBroken, runGit, runGitBuffer, type RunGitOptions } from './sync-run.js';

export { GitSyncError } from './git-errors.js';

/**
 * Thin, testable git wrapper: every call goes through `runGit` (`sync-run.ts`), which gives it a
 * time limit and, inside a sync, the lock's lease. All functions take an explicit `cwd`, never
 * shell-interpolate, and parse multi-path output NUL-safely. A function that reads a failure as
 * "nothing there" never does so inside a sync that timed out or lost its lock (`rethrowBroken`).
 *
 * Networked functions (`fetch`/`push`/`clone`) accept a caller-supplied `env`
 * and are only ever called inside `withGitCredentials` (credentials.ts) —
 * they never embed a token in the URL or argv (S1).
 *
 * Throws a typed `GitSyncError` (git stderr attached) for anything that isn't
 * an expected operational outcome the caller already branches on (e.g. a
 * missing ref). Never swallows — loud fail per engineering standards.
 */

/** Every networked call passes this to disable any persisted credential helper (e.g. osxkeychain) — F. */
export const CREDENTIAL_HELPER_DISABLE_ARGS = ['-c', 'credential.helper='];

/**
 * Transport hardening for `clone` (S1). `protocol.ext.allow=never` refuses git's
 * `ext::` transport, which would otherwise run an ARBITRARY shell command for a
 * URL like `ext::sh -c "…"`. `clone` is the ONLY networked call that takes a
 * team-writable URL (the linked-repos feature), so this lives on the clone argv
 * (verified: git.clone has zero other callers). Paired with a `--` end-of-options
 * terminator so a leading-dash URL/dest can never be read as a git flag.
 */
export const SAFE_TRANSPORT_ARGS = ['-c', 'protocol.ext.allow=never'];

const run = (cwd: string, args: string[], opts?: RunGitOptions): string => runGit(cwd, args, opts);

/** `--sparse` for `add` and `rm` in the side merge's folder, where most files are not checked out. */
const sparse = (cwd: string): string[] => (inSideDir(cwd) && gitHasSparse() ? ['--sparse'] : []);

/**
 * One LOCAL git read off the event loop: its trimmed stdout, or null on any failure (non-zero
 * exit, missing git, not a repo, timeout). For request paths the dashboard polls, where a
 * synchronous `run` would stall every HTTP request and WebSocket frame while git starts.
 */
export function readAsync(cwd: string, args: string[], timeoutMs = 5_000): Promise<string | null> {
  return new Promise((done) => {
    execFile('git', args, { cwd, encoding: 'utf-8', timeout: timeoutMs }, (err, stdout) => {
      if (err) { done(null); return; }
      done(String(stdout).trim() || null);
    });
  });
}

/**
 * {@link getRemoteUrl}, off the event loop. One fork: outside a repo `remote get-url` fails
 * on its own, so no `isGitRepo` probe in front of it.
 */
export function getRemoteUrlAsync(cwd: string, name: string): Promise<string | null> {
  return readAsync(cwd, ['remote', 'get-url', name]);
}

/** Ceiling for one networked fetch/ls-remote — bounded, never a hung dashboard. */
export const NETWORK_OP_TIMEOUT_MS = 2 * 60 * 1000;
/** Pushes move more data — a higher ceiling, still bounded. */
export const PUSH_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * What {@link gitAvailable} needs from the machine, injectable for tests. Each leg is
 * one cheap question; none of them may start `/usr/bin/git` on its own.
 */
export interface GitProbe {
  platform: NodeJS.Platform;
  /** Absolute path of the `git` the PATH resolves, or null. Reads the filesystem only. */
  resolveGit(): string | null;
  /** macOS: are the Command Line Tools installed (`xcode-select -p` exits 0)? */
  cltInstalled(): boolean;
  /** Does `git --version` succeed? The only leg that runs git itself. */
  gitRuns(): boolean;
}

/**
 * The PATH lookup a shell would do, as a pure filesystem walk (no spawn).
 *
 * Windows has no exec bit and no bare `git`: the shell tries the PATHEXT names, so this does too
 * (`.exe` first, the only one `execFile` can start without a shell), and only checks it is a file.
 * `platform`/`isFile` are injectable for tests.
 */
export function resolveOnPath(
  cmd: string,
  pathValue: string = process.env.PATH ?? process.env.Path ?? '',
  platform: NodeJS.Platform = process.platform,
  isFile: (p: string) => boolean = (p) => { try { return statSync(p).isFile(); } catch { return false; } },
): string | null {
  if (platform === 'win32') {
    for (const raw of pathValue.split(win32.delimiter)) {
      const dir = raw.trim().replace(/^"(.*)"$/, '$1');
      if (!dir) continue;
      for (const name of [`${cmd}.exe`, `${cmd}.cmd`, `${cmd}.bat`]) {
        const candidate = win32.join(dir, name);
        if (isFile(candidate)) return candidate;
      }
    }
    return null;
  }
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, cmd);
    try {
      const st = statSync(candidate);
      if (st.isFile() && (st.mode & 0o111) !== 0) return candidate;
    } catch {
      /* not here — keep looking */
    }
  }
  return null;
}

/**
 * macOS: are Apple's Command Line Tools installed? `xcode-select -p` only prints a path
 * and never opens the install dialog, so it is safe to ask at any time. Always false
 * off macOS, where the question does not exist.
 */
export function commandLineToolsInstalled(): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('xcode-select', ['-p'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

const defaultGitProbe: GitProbe = {
  platform: process.platform,
  resolveGit: () => resolveOnPath('git'),
  cltInstalled: commandLineToolsInstalled,
  gitRuns: () => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore', timeout: 10_000 });
      return true;
    } catch {
      return false;
    }
  },
};

/**
 * Is git usable here?
 *
 * On a Mac without the Command Line Tools, `/usr/bin/git` is Apple's stub: running
 * it (even `git --version`) pops the "install the command line developer tools"
 * dialog. Every capabilities poll and readiness probe used to trigger that dialog on
 * a fresh Mac. So on macOS, when the PATH resolves to the stub, the tools are
 * checked first with `xcode-select -p` and git is only run once they exist. A git
 * from somewhere else (Homebrew) is run as before.
 */
export function gitAvailable(probe: GitProbe = defaultGitProbe): boolean {
  const resolved = probe.resolveGit();
  if (!resolved) return false;
  // A yes is kept while git is the same file (its size and mtime): the capabilities poll asked
  // `xcode-select -p` and `git --version` synchronously on every call, 30-60 ms each of the
  // server's only thread under load. A no is asked again, so an install is seen at once.
  const memo = probe === defaultGitProbe ? gitStamp(resolved) : null;
  if (memo && gitYes === memo) return true;
  if (probe.platform === 'darwin' && resolved === '/usr/bin/git' && !probe.cltInstalled()) return false;
  const ok = probe.gitRuns();
  if (memo) gitYes = ok ? memo : null;
  return ok;
}

let gitYes: string | null = null;
function gitStamp(path: string): string | null {
  try { const st = statSync(path); return `${path}:${st.size}:${st.mtimeMs}`; } catch { return null; }
}

export function isGitRepo(cwd: string): boolean {
  try {
    return run(cwd, ['rev-parse', '--is-inside-work-tree']).trim() === 'true';
  } catch {
    rethrowBroken();
    return false;
  }
}

export function initRepo(cwd: string): void {
  run(cwd, ['init']);
}

export function currentSha(cwd: string): string | null {
  try {
    return run(cwd, ['rev-parse', 'HEAD']).trim();
  } catch {
    rethrowBroken();
    return null;
  }
}

/**
 * The checked-out branch name, or null on a detached HEAD / non-repo.
 * `full-repo` mode syncs the WHOLE project repo on whatever branch the user is
 * actually on — never assume `main` there (a teammate may be on a feature
 * branch). Uses `symbolic-ref` (not `rev-parse --abbrev-ref`) so it returns the
 * real branch name even on an UNBORN branch (a fresh repo with zero commits,
 * where `rev-parse --abbrev-ref HEAD` degrades to the literal `HEAD`).
 * `in-tree` only commits locally and never calls this.
 */
export function currentBranch(cwd: string): string | null {
  try {
    const branch = run(cwd, ['symbolic-ref', '--short', 'HEAD']).trim();
    return branch && branch !== 'HEAD' ? branch : null;
  } catch {
    rethrowBroken();
    return null;
  }
}

export function addRemote(cwd: string, name: string, url: string): void {
  run(cwd, ['remote', 'add', name, url]);
}

export function setRemoteUrl(cwd: string, name: string, url: string): void {
  run(cwd, ['remote', 'set-url', name, url]);
}

export function getRemoteUrl(cwd: string, name: string): string | null {
  try {
    return run(cwd, ['remote', 'get-url', name]).trim();
  } catch {
    rethrowBroken();
    return null;
  }
}

/**
 * Absolute path of the work-tree root enclosing `cwd`, or null when not in a
 * repo. `isGitRepo` can't distinguish "is its own repo" from "is nested inside
 * some other repo's work tree" — callers that are about to mutate remotes or
 * the index need this to know WHICH repo they'd be touching.
 */
export function repoToplevel(cwd: string): string | null {
  try {
    const top = run(cwd, ['rev-parse', '--show-toplevel']).trim();
    // git answers `C:/Users/…` on Windows; every path it is compared to there is native
    // (`C:\Users\…`), so it is normalised. Unchanged elsewhere.
    return process.platform === 'win32' && top ? resolve(top) : top;
  } catch {
    rethrowBroken();
    return null;
  }
}

export function removeRemote(cwd: string, name: string): void {
  run(cwd, ['remote', 'remove', name]);
}

/**
 * The configured git identity (local or global), or nulls. NEVER throws — an
 * absent identity, a missing `git`, or a non-repo `cwd` is an ordinary state
 * here, not a failure: `people-resolve`'s git-email rung and `init`'s
 * first-person seeding both simply fall through when there is nothing to read.
 * Each field resolves independently (a repo can have `user.email` and no
 * `user.name`). Blank values normalize to null.
 */
export function readGitIdentity(cwd: string): { name: string | null; email: string | null } {
  // One process for both: callers ask on the server's one thread. A key set in several files is
  // listed once per file, the winning one last.
  const out: { name: string | null; email: string | null } = { name: null, email: null };
  try {
    for (const pair of run(cwd, ['config', '-z', '--get-regexp', '^user\\.(name|email)$']).split('\0')) {
      const cut = pair.indexOf('\n');
      if (cut < 0) continue;
      out[pair.slice(0, cut) === 'user.name' ? 'name' : 'email'] = pair.slice(cut + 1).trim() || null;
    }
  } catch {
    rethrowBroken(); // neither is set, or not readable
  }
  return out;
}

/** True when `user.name`/`user.email` resolve (local or global config). */
export function hasGitIdentity(cwd: string): boolean {
  try {
    const email = run(cwd, ['config', 'user.email']).trim();
    const name = run(cwd, ['config', 'user.name']).trim();
    return email.length > 0 && name.length > 0;
  } catch {
    rethrowBroken();
    return false;
  }
}

/** Networked. Must be called with the env from `withGitCredentials`. */
export function fetch(cwd: string, remote: string, branch: string, env: NodeJS.ProcessEnv): void {
  run(cwd, [...CREDENTIAL_HELPER_DISABLE_ARGS, 'fetch', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { env, timeoutMs: NETWORK_OP_TIMEOUT_MS });
}

/**
 * Every branch of `remote` read again, the ones it no longer has forgotten. What `refs/remotes/`
 * says is then what that remote has today: a new address, or a branch deleted there, leaves old
 * marks behind, and a commit under one of them would count as sent.
 */
export function fetchAll(cwd: string, remote: string, env: NodeJS.ProcessEnv): void {
  run(cwd, [...CREDENTIAL_HELPER_DISABLE_ARGS, 'fetch', '--prune', '--no-tags', remote, `+refs/heads/*:refs/remotes/${remote}/*`], { env, timeoutMs: NETWORK_OP_TIMEOUT_MS });
}

/**
 * Networked (ls-remote). True iff `branch` exists on `remote` — false for a
 * freshly created, ref-less repo. Must be called with the env from
 * `withGitCredentials` for private https remotes. Throws on network/auth
 * failure (an unreachable remote is NOT "empty").
 */
export function remoteBranchExists(cwd: string, remote: string, branch: string, env: NodeJS.ProcessEnv): boolean {
  const out = run(cwd, [...CREDENTIAL_HELPER_DISABLE_ARGS, 'ls-remote', '--heads', remote, branch], { env, timeoutMs: NETWORK_OP_TIMEOUT_MS });
  return out.trim().length > 0;
}

/**
 * Networked. What the address a push of `remote` goes to has NOW: every branch's commit, asked of the
 * address itself, never of `refs/remotes/`. `team`: its commit of `branch`, or null. `sameAddress`:
 * a fetch reads the same place (no `pushurl` of its own). With several push addresses only what each
 * of them has counts. THROWS when one does not answer.
 */
export function remoteHas(cwd: string, remote: string, branch: string, env: NodeJS.ProcessEnv): { team: string | null; has: string[]; sameAddress: boolean } {
  // Every address with git's own rewriting done: `<name>\t<address> (fetch|push)`, a partial clone's
  // filter after it.
  const all = run(cwd, ['remote', '-v']).split('\n').map((l) => /^(\S+)\t(.+) \((fetch|push)\)(?: \[[^\]]*\])?$/.exec(l));
  const addresses = (use: string): string[] => all.flatMap((m) => (m && m[1] === remote && m[3] === use ? [m[2]!] : []));
  const to = addresses('push');
  if (!to.length) throw new GitSyncError(`This project has no remote called ${remote}.`);
  const sameAddress = to.length === 1 && to[0] === addresses('fetch')[0];
  const answers = (sameAddress ? [remote] : to).map((at) => {
    const heads = new Map<string, string>();
    for (const l of run(cwd, [...CREDENTIAL_HELPER_DISABLE_ARGS, 'ls-remote', '--heads', at], { env, timeoutMs: NETWORK_OP_TIMEOUT_MS }).split('\n')) {
      const m = /^([0-9a-f]{40,64})\t(\S+)$/.exec(l);
      if (m) heads.set(m[2]!, m[1]!);
    }
    return heads;
  });
  const [first, ...rest] = answers.map((a) => new Set(a.values()));
  return { team: answers[0]?.get(`refs/heads/${branch}`) ?? null, has: [...(first ?? [])].filter((c) => rest.every((r) => r.has(c))), sameAddress };
}

/** Networked. Must be called with the env from `withGitCredentials`. Only `sendCommit` calls it. */
export function push(cwd: string, remote: string, branch: string, env: NodeJS.ProcessEnv, commit: string): void {
  // By its id: `HEAD` could move between the gate and the push. Nothing beside it, whatever this
  // Mac's git settings add to a push: a tag or a submodule's commits were read by no gate.
  run(cwd, [...CREDENTIAL_HELPER_DISABLE_ARGS, 'push', '--no-follow-tags', '--recurse-submodules=no', remote, `${commit}:refs/heads/${branch}`], { env, timeoutMs: PUSH_TIMEOUT_MS });
}

/**
 * Networked. Must be called with the env from `withGitCredentials`. `dest` must
 * not yet exist. Transport-hardened (S1): `protocol.ext.allow=never` refuses the
 * `ext::` RCE transport, and the `--` terminator stops any leading-dash `url`/
 * `dest` being parsed as a flag. The caller (`cloneLinkedRepo`) additionally
 * rebuilds `url` into a canonical `https://github.com/…` form BEFORE it reaches
 * here, so a raw team-writable string never lands on this argv.
 */
export function clone(url: string, dest: string, env: NodeJS.ProcessEnv): void {
  run(process.cwd(), [...CREDENTIAL_HELPER_DISABLE_ARGS, ...SAFE_TRANSPORT_ARGS, 'clone', '--', url, dest], { env, timeoutMs: CLONE_TIMEOUT_MS });
}

/** Safety ceiling for a full clone — big repos over slow links, not runaway hangs. */
/** A clone's ceiling (plan ilk-acilis D8: 30 min; after it the UI offers the latest version only). */
export const CLONE_TIMEOUT_MS = 30 * 60 * 1000;
/** Grace period after SIGTERM before escalating to SIGKILL on a wedged git child. */
const CLONE_HARD_KILL_GRACE_MS = 10_000;

/** A running background clone: await `promise`, or `cancel()` to abort it. */
export interface CloneHandle {
  promise: Promise<void>;
  /** Abort the clone (SIGTERM). The promise rejects with a GitSyncError. */
  cancel: () => void;
}

/**
 * Streaming async `clone` for the long-lived dashboard server (launcher
 * clone-from-GitHub). Identical hardened argv to {@link clone} plus
 * `--progress` (git only emits progress to stderr when it looks like a tty
 * unless forced); `spawn` (not `execFileSync`) so a multi-minute clone never
 * blocks the server's event loop — the sync variant would freeze every
 * dashboard window until the clone finished. `onProgress` receives raw stderr
 * chunks (git's live "Receiving objects: 42%…" lines) so the UI can show real
 * progress. Same `withGitCredentials` contract: callers must pass the askpass
 * env. Cancelable: `cancel()` SIGTERMs the child — git removes the directory
 * it created when a clone is interrupted.
 */
export interface CloneStreamingOptions {
  /** `--depth 1 --single-branch`: the latest version only. */
  shallow?: boolean;
  /** Override of {@link CLONE_TIMEOUT_MS}. */
  timeoutMs?: number;
}

/** How a clone ended when it did not succeed: read by the caller to name the reason. */
export type CloneEnd = 'timeout' | 'cancelled' | 'failed';

/** A clone's failure, with how it ended. */
export class CloneError extends GitSyncError {
  constructor(message: string, readonly end: CloneEnd, stderr?: string) {
    super(message, stderr);
  }
}

export function cloneStreaming(
  url: string,
  dest: string,
  env: NodeJS.ProcessEnv,
  onProgress?: (chunk: string) => void,
  opts: CloneStreamingOptions = {},
): CloneHandle {
  const timeoutMs = opts.timeoutMs ?? CLONE_TIMEOUT_MS;
  const child = spawn(
    'git',
    [
      ...CREDENTIAL_HELPER_DISABLE_ARGS, ...SAFE_TRANSPORT_ARGS, 'clone', '--progress',
      ...(opts.shallow === true ? ['--depth', '1', '--single-branch'] : []),
      '--', url, dest,
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let canceled = false;
  let timedOut = false;
  let stderrTail = '';
  let hardKill: ReturnType<typeof setTimeout> | undefined;
  const onChunk = (chunk: Buffer) => {
    const text = chunk.toString('utf-8');
    stderrTail = (stderrTail + text).slice(-4000);
    onProgress?.(text);
  };
  child.stdout?.on('data', onChunk);
  child.stderr?.on('data', onChunk);

  // Termination shared by BOTH the timeout guard and the user `cancel()`:
  // SIGTERM first — git traps it and removes the partial clone directory (the
  // cleanup contract the retry path relies on; a bare SIGKILL would strand a
  // half-written dest that then blocks every retry at planGitHubClone's
  // dest-exists gate). Then SIGKILL after a grace period if git ignores the
  // TERM — without this escalation a wedged git (e.g. blocked in a network
  // read on a stalled connection) never fires 'close', the promise never
  // settles, and the caller's dest lock leaks forever.
  const terminate = () => {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
    if (hardKill) return; // escalation already armed
    hardKill = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, CLONE_HARD_KILL_GRACE_MS);
    (hardKill as unknown as { unref?: () => void }).unref?.();
  };

  const promise = new Promise<void>((resolvePromise, reject) => {
    const guard = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    (guard as unknown as { unref?: () => void }).unref?.();

    child.on('error', (err) => {
      clearTimeout(guard);
      if (hardKill) clearTimeout(hardKill);
      reject(new GitSyncError(`git clone failed to start: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(guard);
      if (hardKill) clearTimeout(hardKill);
      if (code === 0 && !canceled && !timedOut) {
        resolvePromise();
        return;
      }
      // A user cancel and a timeout must read differently: the caller silently
      // resets on cancel but must SHOW a timeout.
      const detail = timedOut
        ? `Clone timed out after ${Math.round(timeoutMs / 60000)} minutes.`
        : canceled
          ? 'Clone was canceled.'
          : stderrTail.trim() || `git clone exited with code ${code}`;
      const end: CloneEnd = timedOut ? 'timeout' : canceled ? 'cancelled' : 'failed';
      reject(new CloneError(`git clone failed: ${detail}`, end, stderrTail || undefined));
    });
  });

  return {
    promise,
    cancel: () => {
      canceled = true;
      terminate();
    },
  };
}

export function mergeBase(cwd: string, a: string, b: string): string | null {
  try {
    return run(cwd, ['merge-base', a, b]).trim();
  } catch {
    rethrowBroken();
    return null;
  }
}

export function revParse(cwd: string, ref: string): string | null {
  try {
    return run(cwd, ['rev-parse', ref]).trim();
  } catch {
    rethrowBroken();
    return null;
  }
}

export function revListCount(cwd: string, range: string): number {
  try {
    const n = parseInt(run(cwd, ['rev-list', '--count', range]).trim(), 10);
    return Number.isFinite(n) ? n : 0;
  } catch {
    rethrowBroken();
    return 0;
  }
}

/** Reentrancy guard primitive (C3) — a merge is mid-flight iff `.git/MERGE_HEAD` exists. */
export function hasMergeHead(cwd: string): boolean {
  const dotGit = join(cwd, '.git');
  if (existsSync(join(dotGit, 'MERGE_HEAD'))) return true;
  // A plain repo top: its `.git` folder answered. Anything else (a nested brain below the top, a
  // linked worktree whose `.git` is a FILE pointing at its own git dir): ask git where it is.
  try { if (statSync(dotGit).isDirectory()) return false; } catch { /* no .git here */ }
  const p = gitPathFor(cwd, 'MERGE_HEAD');
  return !!p && existsSync(p);
}

/**
 * Uncommitted changes — modified TRACKED files AND new (untracked, non-ignored)
 * files. Drives both the auto-mode "is there local work to commit" check and
 * pull-only's dirty-tree checkpoint decision. Untracked files are included
 * deliberately: a newly-created knowledge file is exactly the kind of local
 * edit that must be committed/checkpointed too (an already-ignored file never
 * shows up here regardless — `git status` never lists ignored paths without
 * `--ignored`).
 *
 * `pathspecs` (absolute or cwd-relative) scopes the status to those paths.
 * Returned entries stay exactly as git prints them: relative to the REPO
 * TOP-LEVEL, not to `cwd` — callers below a repo root translate themselves.
 */
export function statusPorcelainTracked(cwd: string, pathspecs?: string[], o: { /** Not `folder/` for a folder of new files. */ everyFile?: boolean } = {}): string[] {
  let raw: string;
  try {
    const args = ['status', '--porcelain', '-z', ...(o.everyFile ? ['--untracked-files=all'] : [])];
    if (pathspecs && pathspecs.length > 0) args.push('--', ...pathspecs);
    raw = run(cwd, args);
  } catch {
    rethrowBroken();
    return [];
  }
  if (!raw) return [];
  return raw.split('\0').filter((e) => e.length > 0).map((e) => e.slice(3).trim());
}

/**
 * Stage every change in the repo. `excludes` are `:(exclude)` pathspecs (app-veri-ortak K5: the
 * brain's `apps/` is never staged by the general stage); with them the positive spec is `:/`, the
 * whole repo from its top, exactly what a bare `git add -A` takes.
 */
export function stageAll(cwd: string, excludes: string[] = []): void {
  if (!excludes.length) { run(cwd, ['add', '-A']); return; }
  addAllExcept(cwd, [':/'], excludes);
}

/** Stage only a path scope (used for `in-tree` mode — must never touch the rest of the code repo). */
export function stagePath(cwd: string, relPath: string, excludes: string[] = []): void {
  if (!excludes.length) { run(cwd, ['add', '-A', '--', relPath]); return; }
  addAllExcept(cwd, [relPath], excludes);
}

/** `:(top,icase,exclude)x` → `:(top,icase)x`; `:(exclude)x` → `x`: the folder an exclusion names. */
function keptOf(exclude: string): string {
  const m = exclude.match(/^:\(([^)]*)\)([\s\S]*)$/);
  if (!m) return exclude.replace(/^:!/, '');
  const magic = m[1].split(',').filter((x) => x && x !== 'exclude');
  return magic.length ? `:(${magic.join(',')})${m[2]}` : m[2];
}

/** The plain path an exclusion names (no magic), lower-cased, for comparing git's report. */
function plainOf(exclude: string): string {
  return exclude.replace(/^:\([^)]*\)/, '').replace(/^:!/, '').replace(/\/+$/, '').toLowerCase();
}

/**
 * `git add -A -- <positive> <excludes>`, the index entries under the excluded folders kept EXACTLY
 * as they were (app-veri-ortak K5: the general stage never touches the brain's `apps/`; a
 * force-added tracked entry is neither refreshed nor dropped).
 *
 * Two facts of real git (2.50) shape it. (1) An exclusion naming an IGNORED folder (`/apps/` is
 * ignored in both privacy layers) makes `git add` print "The following paths are ignored…" and
 * exit 1, though it staged everything else and left that folder alone. That report, and only
 * that report about the excluded folders, is not a failure; any other error still throws (the
 * report is read under LC_ALL=C). (2) Belt and braces: the entries under the excluded folders are
 * read before and after; any difference is put back (`update-index -z --index-info`), so the
 * invariant holds whatever git did.
 */
function addAllExcept(cwd: string, positive: string[], excludes: string[]): void {
  const kept = excludes.map(keptOf);
  // Read and restore from the repo top: `ls-files` and `--index-info` speak top-relative paths there.
  const top = topLevel(cwd) ?? cwd;
  const before = indexEntries(top, kept);
  try {
    run(cwd, ['-c', 'advice.addIgnoredFile=false', 'add', '-A', '--', ...positive, ...excludes], { env: { ...process.env, LC_ALL: 'C' } });
  } catch (err) {
    if (!onlyIgnoredReportOf(err, excludes)) throw err;
  }
  const after = indexEntries(top, kept);
  const key = (e: IndexEntry) => `${e.mode} ${e.sha} ${e.stage}`;
  const was = new Map<string, string[]>();
  for (const e of before) was.set(e.path, [...(was.get(e.path) ?? []), key(e)]);
  const now = new Map<string, string[]>();
  for (const e of after) now.set(e.path, [...(now.get(e.path) ?? []), key(e)]);
  const changed = [...new Set([...was.keys(), ...now.keys()])].filter((p) => (was.get(p) ?? []).sort().join('|') !== (now.get(p) ?? []).sort().join('|'));
  if (!changed.length) return;
  const zero = '0'.repeat(before[0]?.sha.length ?? after[0]?.sha.length ?? 40);
  const lines: string[] = [];
  for (const p of changed) lines.push(`0 ${zero}\t${p}`);
  for (const e of before) if (changed.includes(e.path)) lines.push(`${e.mode} ${e.sha} ${e.stage}\t${e.path}`);
  updateIndexInfo(top, lines);
}

/** Is this `git add` failure ONLY the "paths are ignored" report, about the excluded folders? */
function onlyIgnoredReportOf(err: unknown, excludes: string[]): boolean {
  const text = String((err as GitSyncError).stderr ?? '').trim();
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !/^The following paths are ignored by one of your \.gitignore files:$/.test(lines[0])) return false;
  const listed = lines.slice(1).filter((l) => !/^hint:/i.test(l));
  if (!listed.length) return false;
  const folders = excludes.map(plainOf);
  // git prints the paths relative to `cwd` (a nested brain's project folder): matched by suffix.
  return listed.every((l) => {
    const p = l.replace(/\/+$/, '').toLowerCase();
    return folders.some((f) => p === f || f.endsWith(`/${p}`) || p.startsWith(`${f}/`));
  });
}

/**
 * Commit staged changes. `author`, when given, sets BOTH author and committer
 * via env (the `dreamcontext-sync` fallback tier — a commit never fails on a
 * missing git identity). Returns the new commit sha, or `null` when there was
 * nothing to commit (never throws for that expected case).
 */
export function commit(
  cwd: string,
  message: string,
  author?: { name: string; email: string },
): string | null {
  const env = author
    ? {
        ...process.env,
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_COMMITTER_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
      }
    : undefined;
  try {
    run(cwd, ['commit', '--no-verify', '-m', message], { env });
  } catch (err) {
    const msg = (err as Error).message ?? '';
    // `no changes added`: every change was unstaged again (the agent staging pass held a secret).
    if (/nothing to commit|nothing added to commit|no changes added to commit/i.test(msg)) return null;
    throw err;
  }
  return currentSha(cwd);
}

/** Parse `git diff --name-only --diff-filter=U -z` — NUL-split conflicted paths. */
export function listConflictedFiles(cwd: string): string[] {
  let raw: string;
  try {
    raw = run(cwd, ['diff', '--name-only', '--diff-filter=U', '-z']);
  } catch {
    rethrowBroken();
    return [];
  }
  if (!raw) return [];
  return raw.split('\0').filter((p) => p.length > 0);
}

/** Read the 3 merge stages for a conflicted path via `git show :<stage>:<path>`. Missing stage ⇒ ''. */
export function readOursTheirsBase(cwd: string, path: string): { base: string; ours: string; theirs: string; /** A side is no UTF-8 text: joined as text its bytes would be lost. */ notText?: true } {
  let notText = false;
  const read = (stage: 1 | 2 | 3): string => {
    try {
      const bytes = runBuffer(cwd, ['show', `:${stage}:${path}`]);
      if (decodeText(bytes) === null) notText = true;
      return bytes.toString('utf-8');
    } catch {
      rethrowBroken();
      return '';
    }
  };
  const sides = { base: read(1), ours: read(2), theirs: read(3) };
  return notText ? { ...sides, notText } : sides;
}

/** These bytes as text, or null when they are a picture or an encoding UTF-8 cannot carry back. */
export function decodeText(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8000).includes(0)) return null;
  const text = bytes.toString('utf-8');
  return Buffer.from(text, 'utf-8').equals(bytes) ? text : null;
}

/** Stage a single resolved path (used by the semantic-merge resolver). */
export function addPath(cwd: string, relPath: string): void {
  run(cwd, ['add', ...sparse(cwd), '--', relPath]);
}

/**
 * Attempt a merge of `remoteRef` into HEAD. `clean:true` on a fast-forward
 * (nothing to commit — the ref just moved, nothing new to scrub) or an
 * auto-mergeable result (staged via `--no-commit`, NOT yet committed — the
 * caller must re-scrub the staged merge result before committing, since a
 * merge can reintroduce a secret with no textual conflict); `clean:false`
 * with the conflicted paths on a real conflict (merge left mid-flight,
 * `MERGE_HEAD` set). `conflicts` is EMPTY when git's rename detection asks about names, and not about the
 * text of a file: a folder that was moved (git lists no path), a file both sides moved apart (its old name
 * is listed, with neither side's text). Only the merge without rename detection has an answer to those.
 * Rethrows for any OTHER failure (e.g. no such ref).
 */
export function attemptMerge(cwd: string, remoteRef: string, opts: { noFf?: boolean; noRenames?: boolean } = {}): { clean: boolean; conflicts: string[] } {
  try {
    run(cwd, ['-c', 'rerere.enabled=false', 'merge', '--no-commit', '--no-edit', ...(opts.noFf ? ['--no-ff'] : []), ...(opts.noRenames ? ['-X', 'no-renames'] : []), remoteRef]);
    return { clean: true, conflicts: [] };
  } catch (err) {
    const conflicts = listConflictedFiles(cwd);
    if (!conflicts.length && (opts.noRenames || !mergeHeadSha(cwd))) throw err;
    const sided = new Set(run(cwd, ['ls-files', '-u', '-z']).split('\0').map((l) => /^\S+ \S+ [23]\t([\s\S]+)$/.exec(l)?.[1]));
    return { clean: false, conflicts: opts.noRenames || conflicts.every((p) => sided.has(p)) ? conflicts : [] };
  }
}

/** Best-effort abort of an in-progress merge, restoring a clean committed tree. */
export function abortMerge(cwd: string): void {
  try {
    run(cwd, ['merge', '--abort']);
  } catch {
    rethrowBroken();
    /* best-effort — if there's nothing to abort, the tree is already clean */
  }
}

// ─── Agent sync helpers (AI Team v2 B1: the staging pass, the pull-collision guard) ─────────

/** Every path staged right now (repo-relative), NUL-split. `[]` on any failure. */
export function stagedPaths(cwd: string, pathspecs: string[] = []): string[] {
  try {
    const args = ['diff', '--cached', '--name-only', '-z'];
    return run(cwd, pathspecs.length > 0 ? [...args, '--', ...pathspecs] : args).split('\0').filter((p) => p.length > 0);
  } catch {
    rethrowBroken();
    return [];
  }
}

/** Unstage one path: the index goes back to HEAD's version (or drops a new file). Best effort. */
export function restoreStaged(cwd: string, relPath: string): void {
  try {
    run(cwd, ['restore', '--staged', '--', relPath]);
  } catch {
    rethrowBroken();
    try { run(cwd, ['rm', '--cached', '--quiet', '--', relPath]); } catch { /* not staged at all */ }
  }
}

/** The object id of `relPath` in the index (`:path`) or in `rev` (`rev:path`), or null. */
export function blobId(cwd: string, spec: string): string | null {
  try {
    return run(cwd, ['rev-parse', '--verify', '--quiet', spec]).trim() || null;
  } catch {
    rethrowBroken();
    return null;
  }
}

/** The text of `spec` (`:path`, `HEAD:path`), or null when absent or unreadable. */
export function showSpec(cwd: string, spec: string): string | null {
  try {
    return run(cwd, ['show', spec]);
  } catch {
    rethrowBroken();
    return null;
  }
}

/** Paths ADDED between two commits (`HEAD...<remote>` from the merge base), repo-relative. */
export function addedPaths(cwd: string, range: string): string[] {
  try {
    return run(cwd, ['diff', '--name-only', '--diff-filter=A', '-z', range]).split('\0').filter((p) => p.length > 0);
  } catch {
    rethrowBroken();
    return [];
  }
}

/** Every path tracked in `rev`, repo-relative. `[]` on failure. */
export function treePaths(cwd: string, rev: string): string[] {
  try {
    return run(cwd, ['ls-tree', '-r', '-z', '--name-only', rev]).split('\0').filter((p) => p.length > 0);
  } catch {
    rethrowBroken();
    return [];
  }
}

/** The absolute path of a file inside the git dir (`info/exclude`), or null outside a repo. */
export function gitPathFor(cwd: string, name: string): string | null {
  try {
    const p = run(cwd, ['rev-parse', '--git-path', name]).trim();
    return p ? (isAbsolute(p) ? p : join(cwd, p)) : null;
  } catch {
    rethrowBroken();
    return null;
  }
}

/** The repo top-level, or null. */
export function topLevel(cwd: string): string | null {
  try {
    return run(cwd, ['rev-parse', '--show-toplevel']).trim() || null;
  } catch {
    rethrowBroken();
    return null;
  }
}

/** The author email of the commit that ADDED `relPath` (the oldest add), or null. */
export function addAuthorEmail(cwd: string, relPath: string): string | null {
  try {
    const out = run(cwd, ['log', '--diff-filter=A', '--format=%ae', '--', relPath]).trim().split('\n').filter(Boolean);
    return out.length > 0 ? out[out.length - 1].trim() : null;
  } catch {
    rethrowBroken();
    return null;
  }
}

/** The author email of the newest commit touching `relPath`, or null. */
export function lastAuthorEmail(cwd: string, relPath: string): string | null {
  try {
    return run(cwd, ['log', '-1', '--format=%ae', '--', relPath]).trim() || null;
  } catch {
    rethrowBroken();
    return null;
  }
}

/** Untracked files an ignore rule holds back, under `pathspecs` (repo-relative). `[]` on failure. */
export function ignoredUntracked(cwd: string, pathspecs: string[]): string[] {
  try {
    return run(cwd, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...pathspecs]).split('\0').filter((p) => p.length > 0);
  } catch {
    rethrowBroken();
    return [];
  }
}

/** `git add -f -- <path>`: stage one file past every ignore rule. Best effort. */
export function forceAddPath(cwd: string, relPath: string): void {
  try {
    run(cwd, ['add', '-f', '--', relPath]);
  } catch {
    rethrowBroken();
    // stays unstaged; the next pass tries again
  }
}

export interface RawEntry {
  path: string;
  /** Git file modes as printed (`100644`, `120000`, `160000`; `000000` = absent on that side). */
  oldMode: string;
  newMode: string;
  /** The object id on the new side (all zeros when absent there); set by {@link rawEntries}. */
  newSha?: string;
}

// ─── App data helpers (plan-veri K2: app data never enters git) ────────────────────────────

/** Every index entry under the pathspecs (repo-relative), NUL-split. THROWS when git cannot answer. */
export function indexPaths(cwd: string, pathspecs: string[]): string[] {
  return run(cwd, ['ls-files', '-z', '--cached', '--', ...pathspecs]).split('\0').filter((p) => p.length > 0);
}

/** Drop paths from the index only (the files stay on disk). THROWS when git cannot. */
export function removeFromIndex(cwd: string, pathspecs: string[]): void {
  run(cwd, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...pathspecs]);
}

/** {@link removeFromIndex} with `-f`: also drops an entry whose staged copy differs from both HEAD
 *  and the file (a live record staged a moment before it changed again). `--cached` never touches
 *  the work tree, so `-f` loses nothing on disk. THROWS when git cannot. */
export function removeFromIndexForce(cwd: string, pathspecs: string[]): void {
  run(cwd, ['rm', '--cached', '-f', '-r', '-q', '--ignore-unmatch', ...sparse(cwd), '--', ...pathspecs]);
}

/** Does git's ignore machinery exclude `relPath` (repo-relative)? A path whose last matching rule
 *  is a `!` negation is NOT ignored. Null when git cannot answer. */
export function isIgnored(cwd: string, relPath: string): boolean | null {
  try {
    const out = run(cwd, ['check-ignore', '--no-index', '-v', '-n', '--', relPath]).trim();
    const pattern = out.split('\t')[0].split(':').slice(2).join(':');
    return pattern.length > 0 && !pattern.startsWith('!');
  } catch {
    rethrowBroken();
    return null;
  }
}

/** One commit about to be sent, and what the remote has. */
export interface Unsent {
  tip: string;
  /** The remote's commit of this branch; null: it has no such branch. */
  team: string | null;
  /** Every commit the remote answered with: what they reach is there already. Nothing else is. */
  has: readonly string[];
}

/** What `rev-list` prints for the commits a push would send. One the remote named and this clone does
 *  not know covers nothing here. THROWS. */
export function unsent(cwd: string, what: Pick<Unsent, 'tip' | 'has'>, flags: string[] = []): string[] {
  const stdin = [what.tip, ...what.has.map((c) => `^${c}`)].map((l) => `${l}\n`).join('');
  return run(cwd, ['rev-list', '--ignore-missing', ...flags, '--stdin'], { stdin }).split('\n').filter(Boolean);
}

/**
 * Every changed path of `range` (`HEAD...<remote>`) with its modes on both sides, renames split
 * into a delete and an add. THROWS when git cannot answer: a caller guarding a pull must fail
 * closed, never read "nothing changed" from an error.
 */
export function rawEntries(cwd: string, range: string, pathspecs: string[] = []): RawEntry[] {
  const args = ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', range];
  const parts = run(cwd, pathspecs.length > 0 ? [...args, '--', ...pathspecs] : args).split('\0');
  const out: RawEntry[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const m = parts[i].match(/^:(\d{6}) (\d{6}) [0-9a-f]+ ([0-9a-f]+) /);
    if (!m) continue;
    const path = parts[i + 1];
    if (path) out.push({ path, oldMode: m[1], newMode: m[2], newSha: m[3] });
    i++;
  }
  return out;
}

/** Is `a` an ancestor of (or the same commit as) `b`? False on any failure. */
export function isAncestor(cwd: string, a: string, b: string): boolean {
  try {
    run(cwd, ['merge-base', '--is-ancestor', a, b]);
    return true;
  } catch {
    rethrowBroken();
    return false;
  }
}

/** Move HEAD to `ref`, the index and the work tree untouched (`reset --soft`). THROWS. */
export function softReset(cwd: string, ref: string): void {
  run(cwd, ['reset', '--soft', '-q', ref]);
}

/** Every path of `rev`'s tree under the pathspecs (pathspec magic allowed, unlike `ls-tree`).
 *  Run from the repo's top folder. THROWS when git cannot answer. */
export function treePathsMatching(cwd: string, rev: string, pathspecs: string[]): string[] {
  const empty = run(cwd, ['hash-object', '-t', 'tree', process.platform === 'win32' ? 'NUL' : '/dev/null']).trim();
  return run(cwd, ['diff', '--name-only', '-z', '--no-renames', empty, rev, '--', ...pathspecs]).split('\0').filter((p) => p.length > 0);
}

/** The blob id git would give the file at `absPath` (its filters applied), or null. */
export function hashFile(cwd: string, absPath: string): string | null {
  try {
    return run(cwd, ['hash-object', '--', absPath]).trim() || null;
  } catch {
    rethrowBroken();
    return null;
  }
}

/**
 * The changed paths of ONE commit against its first parent (a root commit against nothing), with
 * both modes, renames split. Run from the repo's top folder. THROWS when git cannot answer.
 */
export function commitEntries(cwd: string, commit: string, pathspecs: string[] = []): RawEntry[] {
  const args = ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', '--no-commit-id', '--root', '-m', '--first-parent', commit];
  const parts = run(cwd, pathspecs.length > 0 ? [...args, '--', ...pathspecs] : args).split('\0');
  const out: RawEntry[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const m = parts[i].match(/^:(\d{6}) (\d{6}) /);
    if (!m) continue;
    const path = parts[i + 1];
    if (path) out.push({ path, oldMode: m[1], newMode: m[2] });
    i++;
  }
  return out;
}

/**
 * The entries directly inside folder `dir` (repo-relative, '' = the top) of `rev`: their names and
 * modes (`040000` for a folder, `120000` for a symlink). Run from the repo's top folder. THROWS
 * when git cannot answer.
 */
export function treeChildren(cwd: string, rev: string, dir: string): { name: string; mode: string }[] {
  const out = run(cwd, dir ? ['ls-tree', '-z', rev, '--', `${dir}/`] : ['ls-tree', '-z', rev]);
  const children: { name: string; mode: string }[] = [];
  for (const line of out.split('\0')) {
    const tab = line.indexOf('\t');
    if (tab === -1) continue;
    children.push({ name: line.slice(tab + 1).split('/').pop() ?? '', mode: line.split(' ')[0] });
  }
  return children;
}

// ─── App data exchange helpers (app-veri-ortak K5) ─────────────────────────────────────────
// Every path below is repo-relative and passed as `:(top,literal)<path>`, so it means exactly
// that file wherever `cwd` sits inside the work tree and a `*` in a name is never a glob.

/** `:(top,literal)<path>`: one exact repo-relative path. */
export function exactSpec(repoPath: string): string {
  return `:(top,literal)${repoPath}`;
}

/** `update-index -z --index-info`: entries (`<mode> <sha> <stage>\t<path>`, mode 0 removes). THROWS. */
export function updateIndexInfo(cwd: string, lines: string[], env?: NodeJS.ProcessEnv): void {
  if (!lines.length) return;
  run(cwd, ['update-index', '-z', '--index-info'], { stdin: lines.map((l) => `${l}\0`).join(''), env, file: lines[0]!.split('\t')[1] });
}

function runBuffer(cwd: string, args: string[]): Buffer {
  return runGitBuffer(cwd, args);
}

/** Chunked so a long path list never exceeds the argv limit. */
function inChunks(paths: string[], fn: (chunk: string[]) => void): void {
  for (let i = 0; i < paths.length; i += 200) fn(paths.slice(i, i + 200));
}

/** `git add -f` of exact paths, past every ignore rule. THROWS when git cannot. */
export function forceAddExact(cwd: string, repoPaths: string[]): void {
  inChunks(repoPaths, (c) => run(cwd, ['add', '-f', '--', ...c.map(exactSpec)]));
}

/** `git rm --cached` of exact paths (the files stay on disk). THROWS when git cannot. */
export function removeCachedExact(cwd: string, repoPaths: string[]): void {
  inChunks(repoPaths, (c) => run(cwd, ['rm', '--cached', '-q', '--ignore-unmatch', '--', ...c.map(exactSpec)]));
}

export interface IndexEntry { path: string; mode: string; sha: string; stage: number }

/** Index entries under the pathspecs (`ls-files -s`). THROWS when git cannot answer. */
export function indexEntries(cwd: string, pathspecs: string[]): IndexEntry[] {
  const out: IndexEntry[] = [];
  for (const rec of run(cwd, ['ls-files', '-s', '-z', '--', ...pathspecs]).split('\0')) {
    const m = rec.match(/^(\d{6}) ([0-9a-f]+) (\d)\t([\s\S]+)$/);
    if (m) out.push({ mode: m[1], sha: m[2], stage: Number(m[3]), path: m[4] });
  }
  return out;
}

/** Tracked paths whose work-tree file differs from the index (deleted ones included). THROWS. */
export function changedInWorktree(cwd: string, pathspecs: string[]): string[] {
  return run(cwd, ['diff', '--name-only', '-z', '--no-renames', '--', ...pathspecs]).split('\0').filter((p) => p.length > 0);
}

/** Paths that differ between two revisions (or `a...b`), repo-relative. THROWS. */
export function diffNames(cwd: string, range: string, pathspecs: string[]): string[] {
  return run(cwd, ['diff', '--name-only', '-z', '--no-renames', range, '--', ...pathspecs]).split('\0').filter((p) => p.length > 0);
}

export interface IntroducedEntry { path: string; mode: string; sha: string; deleted: boolean }

/**
 * What ONE commit introduces: `diff-tree -r -c --root`, so a merge lists only the paths its result
 * differs from EVERY parent in (the resolution), a plain commit its own changes. The result side's
 * mode and blob. THROWS when git cannot answer.
 */
export function introducedEntries(cwd: string, commit: string, pathspecs: string[] = []): IntroducedEntry[] {
  const args = ['diff-tree', '-r', '-c', '-z', '--raw', '--no-abbrev', '--no-renames', '--no-commit-id', '--root', commit];
  const parts = run(cwd, pathspecs.length > 0 ? [...args, '--', ...pathspecs] : args).split('\0');
  const out: IntroducedEntry[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const meta = parts[i];
    if (!meta.startsWith(':')) continue;
    const colons = meta.match(/^:+/)![0].length;
    const fields = meta.slice(colons).split(' ');
    // `colons` parents: modes = parents + 1 (the result last), then as many shas, then status.
    const modes = fields.slice(0, colons + 1);
    const shas = fields.slice(colons + 1, colons * 2 + 2);
    const status = fields[colons * 2 + 2] ?? '';
    const path = parts[i + 1];
    i++;
    if (!path) continue;
    const mode = modes[modes.length - 1] ?? '000000';
    out.push({ path, mode, sha: shas[shas.length - 1] ?? '', deleted: mode === '000000' || status.startsWith('D') });
  }
  return out;
}

/** A blob's size in bytes (`cat-file -s`). THROWS. */
export function blobSize(cwd: string, sha: string): number {
  const n = parseInt(run(cwd, ['cat-file', '-s', sha]).trim(), 10);
  if (!Number.isFinite(n)) throw new GitSyncError(`cat-file -s ${sha}: not a number`);
  return n;
}

/** The bytes of a blob (`<sha>` or `<rev>:<path>`), or null when absent. */
export function readBlob(cwd: string, spec: string): Buffer | null {
  try {
    return runBuffer(cwd, ['cat-file', 'blob', spec]);
  } catch {
    rethrowBroken();
    return null;
  }
}

/** A blob's bytes as a checkout would write them at `repoPath` (line endings, LFS). THROWS. */
export function filteredBlob(cwd: string, sha: string, repoPath: string): Buffer {
  return runBuffer(cwd, ['cat-file', '--filters', `--path=${repoPath}`, sha]);
}

/**
 * The first `n` bytes of a blob, never more in memory: git is stopped once they arrived, so a
 * blob of any size is read the same. Null when git cannot read it.
 */
export function readBlobHead(cwd: string, sha: string, n = 16): Buffer | null {
  try {
    return runGitBuffer(cwd, ['cat-file', 'blob', sha], { headBytes: n });
  } catch {
    rethrowBroken();
    return null;
  }
}

/**
 * Write the blob `spec` (`<sha>` or `<rev>:<path>`) into the NEW file `absFile` (created `wx`,
 * mode 0600), streamed by git straight into it: no size bound and nothing held in memory.
 * THROWS when the file cannot be made or git fails (the partial file is removed).
 */
export function writeBlobToFile(cwd: string, spec: string, absFile: string): void {
  const fd = openSync(absFile, 'wx', 0o600);
  try {
    runGitBuffer(cwd, ['cat-file', 'blob', spec], { stdoutFd: fd });
  } catch (err) {
    try { rmSync(absFile, { force: true }); } catch { /* never made */ }
    throw err;
  } finally {
    closeSync(fd);
  }
}

export interface LongTreeEntry { path: string; mode: string; type: string; sha: string; size: number }

/** Every entry under `dir/` of `rev`, recursively, with sizes (`ls-tree -r -l`). THROWS. */
export function treeEntriesLong(cwd: string, rev: string, dir: string): LongTreeEntry[] {
  const out: LongTreeEntry[] = [];
  for (const rec of run(cwd, ['ls-tree', '-r', '-l', '-z', '--full-tree', rev, '--', `${dir}/`]).split('\0')) {
    const m = rec.match(/^(\d{6}) (\w+) ([0-9a-f]+)\s+(-|\d+)\t([\s\S]+)$/);
    if (m) out.push({ mode: m[1], type: m[2], sha: m[3], size: m[4] === '-' ? 0 : Number(m[4]), path: m[5] });
  }
  return out;
}

/** `git checkout <rev> -- <exact paths>`: index AND work tree back to `rev`. THROWS. */
export function checkoutExact(cwd: string, rev: string, repoPaths: string[]): void {
  inChunks(repoPaths, (c) => run(cwd, ['checkout', rev, '--', ...c.map(exactSpec)]));
}

/** A conflicted path's stages present in the index (1 base, 2 ours, 3 theirs). THROWS. */
export function unmergedStages(cwd: string, repoPath: string): number[] {
  return indexEntries(cwd, [exactSpec(repoPath)]).map((e) => e.stage).filter((s) => s > 0);
}

/** Resolve one conflicted path to one side: `checkout --ours|--theirs` then `add`. THROWS. */
export function takeSide(cwd: string, repoPath: string, side: 'ours' | 'theirs'): void {
  run(cwd, ['checkout', `--${side}`, '--', exactSpec(repoPath)]);
  run(cwd, ['add', '-f', ...sparse(cwd), '--', exactSpec(repoPath)]);
}

/** The sha MERGE_HEAD names, or null when no merge is open (git-dir aware, worktrees included). */
export function mergeHeadSha(cwd: string): string | null {
  try {
    return run(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).trim() || null;
  } catch {
    rethrowBroken();
    return null;
  }
}

/**
 * The index entries under `pathspecs` back to HEAD's (a staged add drops out, a staged change is
 * undone, a HEAD entry stays): `git reset -q HEAD -- <specs>`; with no HEAD yet, every entry goes.
 * The work tree is never touched. THROWS when git cannot.
 */
export function resetIndexToHead(cwd: string, pathspecs: string[]): void {
  if (currentSha(cwd)) run(cwd, ['reset', '-q', 'HEAD', '--', ...pathspecs]);
  else removeFromIndexForce(cwd, pathspecs);
}

/** `git merge --abort`, its failure reported (never swallowed). THROWS. */
export function abortMergeStrict(cwd: string): void {
  run(cwd, ['merge', '--abort']);
}

/** This repo's configured `user.email` (local, else global), or null. */
export function configuredEmail(cwd: string): string | null {
  try {
    return run(cwd, ['config', 'user.email']).trim() || null;
  } catch {
    rethrowBroken();
    return null;
  }
}
