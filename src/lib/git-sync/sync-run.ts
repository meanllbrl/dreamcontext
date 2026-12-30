/**
 * The sync run (C1, C2): the one owner of a sync's time. Every git call of a sync starts here, with
 * a limit; the brain lock is held here, with a lease that says until when its holder may be silent;
 * and every stage leaves a line in a log that survives a kill.
 *
 * Why (2026-12-23): a sync is ~60 synchronous git calls and most had no limit. `execFileSync` with
 * `input` feeds the child over a socket pair, and on macOS the child's sleeping `read()` is now and
 * then never woken at the end (13 of 6,000 calls), so a sync hung for good while its living pid
 * held the lock for 8 days and nobody outside could say where it stood.
 *
 *  - {@link runGit}: the only way sync code starts git. Bytes for git go through a file opened as
 *    stdin, never through `input`. A timeout fails the whole run: every later call of it throws, so
 *    a swallowed timeout can never read as "no conflicts" or "nothing staged".
 *  - {@link holdRun} (callers use `withSyncRun` of `sync-hold.ts`): take the lock, wait for a dead run's git child, recover a half landing,
 *    then work. {@link tryHoldSync} is the same for the two synchronous holders, and never waits.
 *  - {@link startSyncWatchdog}: in a CLI sync process only, a worker thread that ends the process
 *    when the main thread is stuck in a call that never returns.
 */

import { spawnSync, execFileSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import { localDir } from '../local-store.js';
import { GitSyncError, GitTimeoutError, SyncLockLost } from './git-errors.js';

// ─── limits (D7: 10 to 100 times the measured normal, so only a real hang meets them) ─────────

export const LOCAL_LIMIT_MS = 60_000;
export const HEAVY_LIMIT_MS = 5 * 60_000;
export const FETCH_LIMIT_MS = 2 * 60_000;
export const PUSH_LIMIT_MS = 5 * 60_000;
/** A whole sync. */
export const RUN_LIMIT_MS = 60 * 60_000;
/** `sleep sync-after`: the brain sync and the task sync together. */
export const SYNC_AFTER_LIMIT_MS = 2 * 60 * 60_000;
/** One app's pause or backup. */
export const APP_STEP_LIMIT_MS = 15 * 60_000;
/** The lease outlives the call it covers by this much. */
const LEASE_MARGIN_MS = 60_000;
/** No honest lease reaches further than the longest step from now. */
const MAX_LEASE_MS = APP_STEP_LIMIT_MS + LEASE_MARGIN_MS;
/** A holder that is not a sync process (the desktop server) keeps the lock this long past its lease. */
export const FOREIGN_GRACE_MS = 10 * 60_000;
/** The second look before a living holder loses the lock; also how long a leftover git lock must rest. */
export const SECOND_LOOK_MS = 10_000;
const MAX_BUFFER = 256 * 1024 * 1024;

const HEAVY = new Set(['add', 'commit', 'merge', 'read-tree', 'status', 'checkout', 'checkout-index', 'worktree', 'diff', 'reset']);
/** Commands that write the index, the files or a ref: they announce themselves (the git child). */
const WRITES = new Set(['add', 'commit', 'merge', 'read-tree', 'update-ref', 'update-index', 'rm', 'reset', 'restore', 'checkout', 'checkout-index', 'worktree', 'submodule', 'fetch', 'push']);

/** The subcommand of an argv (`-c x=y` pairs skipped). */
export function gitSubcommand(args: readonly string[]): string {
  let i = 0;
  while (args[i] === '-c' || args[i] === '-C') i += 2;
  return args[i] ?? '';
}

function limitFor(args: readonly string[], asked?: number): number {
  const sub = gitSubcommand(args);
  const base = asked ?? (sub === 'push' ? PUSH_LIMIT_MS : sub === 'fetch' || sub === 'ls-remote' ? FETCH_LIMIT_MS : HEAVY.has(sub) ? HEAVY_LIMIT_MS : LOCAL_LIMIT_MS);
  // Tests lower every limit through the environment (it reaches a CLI child too).
  const cap = Number(process.env.DREAMCONTEXT_SYNC_LIMIT_MS);
  return Number.isFinite(cap) && cap > 0 ? Math.min(base, cap) : base;
}

// ─── the lock file ─────────────────────────────────────────────────────────────────────────────

export interface LockInfo {
  pid: number;
  /** When it was taken. `pid` and `at` keep their old meaning: an older CLI still respects the lock. */
  at: number;
  runId?: string;
  startedAt?: number;
  leaseUntil?: number;
  stage?: string;
  command?: string;
  file?: string | null;
  kind?: string;
  /** A dead run's leftovers (its git lock files) are still to be cleared, from this time on. */
  cleanFrom?: number;
}

/** Enough for every field; the file keeps one size, so a reader never sees a half-shortened text. */
const LOCK_BYTES = 2048;

export function syncDir(contextRoot: string): string {
  return join(contextRoot, 'state', '.brain-merge');
}
export function syncLockPath(contextRoot: string): string {
  return join(syncDir(contextRoot), '.lock');
}
/**
 * Everything the sync later ACTS on: the held files and their decisions, the landing record, the
 * announced git child, what a cut run left. In the checkout's own git folder (`.git/dreamcontext-sync/`,
 * a linked worktree's own), for two reasons. No commit can write there, while a file under `state/`
 * can arrive in a teammate's (`git add -f` beats every ignore line), and one that names bytes to
 * write or a process to end must not. And it is where the files it speaks of are: moved or copied
 * with the folder, never left behind under an old path. The brain's folder keeps the lock (an older
 * version looks for it there), the log and the originals.
 */
export function syncStateDir(contextRoot: string): string {
  const projectRoot = dirname(contextRoot);
  const gitDir = gitDirOf(projectRoot);
  return gitDir ? join(gitDir, 'dreamcontext-sync') : join(localDir(projectRoot), 'brain-sync');
}
/** The git folder of the checkout `dir` is in, read without a git process; null outside one. */
function gitDirOf(dir: string): string | null {
  // As git goes up: from the real folder, so a link to a project and the project are one checkout.
  let at = resolve(dir);
  try { at = realpathSync(at); } catch { /* not made yet */ }
  for (; ; at = dirname(at)) {
    const p = join(at, '.git');
    try {
      if (statSync(p).isDirectory()) return p;
      const m = /^gitdir: (.+?)\s*$/.exec(readFileSync(p, 'utf-8'));
      if (m) return resolve(at, m[1]!);
    } catch { /* one folder up */ }
    if (dirname(at) === at) return null;
  }
}
/** {@link syncStateDir}, made 0700. */
export function ensureSyncStateDir(contextRoot: string): string {
  const dir = syncStateDir(contextRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
export function gitChildPath(contextRoot: string): string {
  return join(syncStateDir(contextRoot), 'git-child.json');
}
export function syncLogPath(contextRoot: string): string {
  return join(syncDir(contextRoot), 'sync-run.log');
}
export function landingJournalPath(contextRoot: string): string {
  return join(syncStateDir(contextRoot), 'run.json');
}
/** A failed run whose clean-up did not end: from when its git lock files date. */
export function leftoverPath(contextRoot: string): string {
  return join(syncStateDir(contextRoot), 'leftover.json');
}

/**
 * A folder in the brain the sync writes or deletes in, made when missing. A teammate can commit a
 * link at any step of the way, so every one is looked at: nothing goes through a link.
 */
export function ownFolder(contextRoot: string, ...parts: string[]): string {
  let dir = contextRoot;
  for (const part of parts) {
    dir = join(dir, part);
    try { mkdirSync(dir, { mode: 0o700 }); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; }
    if (!lstatSync(dir).isDirectory()) throw new GitSyncError(`${dir} is a link or a file, not a folder: the brain sync writes nothing there.`);
  }
  return dir;
}

function ensureSyncDir(contextRoot: string): void {
  ownFolder(contextRoot, 'state', '.brain-merge');
  ensureSyncStateDir(contextRoot);
}

export function parseLock(text: string): LockInfo | null {
  try {
    const v = JSON.parse(text) as Partial<LockInfo>;
    if (typeof v.pid !== 'number' || !Number.isFinite(v.pid) || typeof v.at !== 'number') return null;
    return v as LockInfo;
  } catch {
    return null;
  }
}

/** Who holds the brain lock, or null (nobody, or a file nobody can read). Never throws. */
export function readSyncLock(contextRoot: string): LockInfo | null {
  try { return parseLock(readFileSync(syncLockPath(contextRoot), 'utf-8')); } catch { return null; }
}

function lockText(info: LockInfo): string {
  const fit = (s: string | null | undefined): string | null | undefined => (typeof s === 'string' ? s.replace(/[\r\n]+/g, ' ').slice(0, 300) : s);
  const text = JSON.stringify({ ...info, stage: fit(info.stage), command: fit(info.command), file: fit(info.file) });
  const buf = Buffer.from(text, 'utf-8');
  return buf.length < LOCK_BYTES ? `${text}${' '.repeat(LOCK_BYTES - 1 - buf.length)}\n` : `${JSON.stringify({ ...info, file: null, command: undefined })}\n`;
}

// ─── who a pid is ──────────────────────────────────────────────────────────────────────────────

export interface ProcInfo { alive: boolean; startedAt: number | null; command: string | null }

/** Is `pid` alive, when did it start, what is it? Unknown parts are null, never guessed. */
export function processInfo(pid: number): ProcInfo {
  try { process.kill(pid, 0); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return { alive: false, startedAt: null, command: null };
  }
  if (process.platform === 'win32') return { alive: true, startedAt: null, command: null };
  try {
    const out = execFileSync('ps', ['-ww', '-o', 'lstart=,command=', '-p', String(pid)], {
      encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000, env: { ...process.env, LC_ALL: 'C' },
    }).trim();
    // `Tue Dec 23 14:30:01 2026 node cli.js brain sync`
    const m = /^(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+([\s\S]*)$/.exec(out);
    if (!m) return { alive: out !== '', startedAt: null, command: out || null };
    const at = Date.parse(m[1]);
    return { alive: true, startedAt: Number.isFinite(at) ? at : null, command: m[2] };
  } catch {
    return { alive: true, startedAt: null, command: null };
  }
}

/** The CLI processes whose whole work is a sync: only these may ever be ended by a taker. */
const SYNC_COMMAND_RE = /\b(?:brain\s+sync|brain\s+team-fetch|sleep\s+sync-after)\b/;

export type LockVerdict =
  | { do: 'take' }
  | { do: 'take-after-look'; end: boolean }
  | { do: 'refuse'; oldApp?: boolean };

/** The table of C2: what a taker does with the lock it found. Pure. */
export function judgeLock(lock: LockInfo, proc: ProcInfo, nowMs: number, selfPid = process.pid): LockVerdict {
  const since = lock.startedAt ?? lock.at;
  if (!proc.alive) return { do: 'take' };
  // `ps` prints whole seconds. A pid that started after the lock was taken belongs to another program.
  if (proc.startedAt !== null && proc.startedAt > since + 2_000) return { do: 'take' };
  const isSync = lock.pid !== selfPid && proc.command !== null && SYNC_COMMAND_RE.test(proc.command);
  // Times no sync writes (a lock file that came from elsewhere): it holds nothing.
  if (since > nowMs + LEASE_MARGIN_MS || (lock.leaseUntil ?? 0) > nowMs + MAX_LEASE_MS) return { do: 'take-after-look', end: false };
  if (lock.leaseUntil === undefined) {
    if (nowMs - lock.at <= RUN_LIMIT_MS) return { do: 'refuse' };
    return isSync ? { do: 'take-after-look', end: true } : { do: 'refuse', oldApp: true };
  }
  if (nowMs <= lock.leaseUntil) return { do: 'refuse' };
  if (isSync) return { do: 'take-after-look', end: true };
  return nowMs > lock.leaseUntil + FOREIGN_GRACE_MS ? { do: 'take-after-look', end: false } : { do: 'refuse' };
}

/** Why the lock could not be had, for a person: pid, since when, stage, command. */
export function describeHolder(lock: LockInfo | null, nowMs = Date.now()): string {
  if (!lock) return 'another sync is already running';
  const min = Math.max(0, Math.round((nowMs - (lock.startedAt ?? lock.at)) / 60_000));
  const since = new Date(lock.startedAt ?? lock.at).toISOString().slice(0, 16).replace('T', ' ');
  const at = lock.stage ? `, at ${lock.stage}${lock.command ? ` (git ${lock.command}${lock.file ? ` ${lock.file}` : ''})` : ''}` : '';
  return `another sync holds the brain: pid ${lock.pid}, since ${since} UTC (${min} min)${at}`;
}

// ─── the run ───────────────────────────────────────────────────────────────────────────────────

interface Held {
  contextRoot: string;
  runId: string;
  kind: string;
  lockPath: string;
  /** Opened at the take. A taker renames the file away, so a late write goes to the old one. */
  fd: number;
  info: LockInfo;
  deadline: number;
  lost: SyncLockLost | null;
  /** A folder of this run where git runs with its own settings (the side merge). */
  sideDir: string | null;
  /** A git of this run was ended by a limit or a signal: it may have left its lock files. */
  cut: boolean;
}

interface Scope { held: Held; failed: GitTimeoutError | null; stage: string }

const als = new AsyncLocalStorage<Scope>();

let serverProcess = false;
/** The desktop server: its event loop serves every window, so no sync call there ever waits. */
export function markServerProcess(): void { serverProcess = true; }
export function isServerProcess(): boolean { return serverProcess; }

/** Inside a run: its id, else null. */
export function currentRunId(): string | null {
  return als.getStore()?.held.runId ?? null;
}

/** The error that ended the run this code belongs to, or null while it is healthy (or there is none). */
export function runBroken(): GitSyncError | null {
  const s = als.getStore();
  return s ? s.held.lost ?? s.failed : null;
}

/** For a `catch` that reads a git failure as "nothing there": inside a broken run it never does. */
export function rethrowBroken(): void {
  const e = runBroken();
  if (e) throw e;
}

function writeLease(held: Held, patch: Partial<LockInfo>): void {
  held.info = { ...held.info, ...patch };
  try { writeSync(held.fd, lockText(held.info), 0, 'utf-8'); } catch { /* the next check sees it */ }
}

function stillMine(held: Held): boolean {
  return readSyncLock(held.contextRoot)?.runId === held.runId;
}

/** Before every step of a run: the lock is still mine and the whole run is inside its limit. */
function checkRun(scope: Scope, stage: string, command: string, file: string | null): void {
  const { held } = scope;
  if (held.lost) throw held.lost;
  if (scope.failed) throw scope.failed;
  if (!stillMine(held)) {
    held.lost = new SyncLockLost();
    logSync(held.contextRoot, `${held.runId} stopped at ${stage}: its lock was taken over`);
    throw held.lost;
  }
  if (Date.now() > held.deadline) {
    scope.failed = new GitTimeoutError(`The brain sync ran over its ${Math.round(RUN_LIMIT_MS / 60_000)} minute limit at ${stage} (ETIMEDOUT)`, stage, command, file);
    logSync(held.contextRoot, `${held.runId} over the whole limit at ${stage}`);
    throw scope.failed;
  }
}

/** Name the stage the run is in: the lock file and the log carry it. No-op outside a run. */
export function setStage(stage: string): void {
  const s = als.getStore();
  if (!s || s.stage === stage) return;
  s.stage = stage;
  writeLease(s.held, { stage });
  logSync(s.held.contextRoot, `${s.held.runId} ${s.held.kind}: ${stage}`);
}

/** Before a long step that is not git (a model merge, an app's pause or backup). No-op outside a run. */
export function extendLease(stage: string, limitMs: number): void {
  const s = als.getStore();
  if (!s) return;
  checkRun(s, stage, '', null);
  s.stage = stage;
  writeLease(s.held, { stage, command: undefined, file: null, leaseUntil: Date.now() + limitMs + LEASE_MARGIN_MS });
}

/** One line of the caller's own in the run log. No-op outside a run. */
export function logStep(line: string): void {
  const s = als.getStore();
  if (s) logSync(s.held.contextRoot, `${s.held.runId} ${line}`);
}

/**
 * Run `fn` in a scope of its own under the same lock: what times out in it fails it alone (the
 * board exchange beside a waiting merge), and it starts healthy even when the run around it failed
 * (the clean-up). Outside a run: `fn` as it is.
 */
export function inFreshScope<T>(stage: string, fn: () => T): T {
  const s = als.getStore();
  if (!s) return fn();
  return als.run({ held: s.held, failed: null, stage }, fn);
}

/** `dir` (a real path) belongs to this run's side merge: git there gets {@link sideArgs}. Null ends it. */
export function setSideDir(dir: string | null): void {
  const s = als.getStore();
  if (s) s.held.sideDir = dir;
  else looseSideDir = dir;
}
let looseSideDir: string | null = null;

/** Is `cwd` inside the side merge's folder? */
export function inSideDir(cwd: string): boolean {
  const dir = als.getStore()?.held.sideDir ?? looseSideDir;
  if (!dir) return false;
  const c = resolve(cwd);
  return c === dir || c.startsWith(dir + sep);
}

let sparseOk: boolean | null = null;
/** git 2.34 and later keep a sparse index entry out of `add` unless told `--sparse`; an older git
 *  gets a full side folder instead (slower, the same result). */
export function gitHasSparse(): boolean {
  if (sparseOk === null) {
    const m = /(\d+)\.(\d+)/.exec(String(spawnSync('git', ['--version'], { encoding: 'utf-8', timeout: LOCAL_LIMIT_MS }).stdout ?? ''));
    sparseOk = !!m && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 34));
  }
  return sparseOk;
}

/** The side folder's settings, as arguments: `git sparse-checkout set` would change the project's own config. */
function sideArgs(cwd: string, args: string[]): string[] {
  if (!inSideDir(cwd)) return args;
  return ['-c', `core.sparseCheckout=${gitHasSparse()}`, '-c', 'core.sparseCheckoutCone=false', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args];
}

const gitEnv = (env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv => ({ ...(env ?? process.env), GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' });

// ─── the one door to git ───────────────────────────────────────────────────────────────────────

export interface RunGitOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** A file opened as the child's stdin. */
  stdinFile?: string;
  /** Bytes for the child's stdin: written to a private temp file first, never piped (D8). */
  stdin?: string | Buffer;
  /** An open descriptor the child's stdout goes to (a blob streamed to disk). */
  stdoutFd?: number;
  /** Stop after this many bytes of output and return them (a blob's head). */
  headBytes?: number;
  /** Exit codes up to this one are an answer, not a failure (`merge-file`: the conflict count). */
  okUpTo?: number;
  /** What the call is about, for the lock file and the log. */
  file?: string;
}

/**
 * The announcing wrapper: write who I am, look whether the lock still carries my run, then become
 * git. A taker replaces the lock first and reads the announcement second, so either this shell sees
 * the new lock (exit 125, nothing written) or the taker sees this process.
 */
const CHILD_WRAPPER = 'printf \'{"pid":%s,"runId":"%s","at":%s}\\n\' "$$" "$3" "$4" > "$1" || exit 125; grep -q "\\"runId\\":\\"$3\\"" "$2" 2>/dev/null || exit 125; shift 4; exec git "$@"';

function fileOf(args: readonly string[], opts: RunGitOptions): string | null {
  if (opts.file) return opts.file;
  const dd = args.indexOf('--');
  if (dd !== -1 && args[dd + 1]) return args[dd + 1]!;
  const last = args[args.length - 1] ?? '';
  return ['show', 'cat-file', 'rev-parse', 'hash-object'].includes(gitSubcommand(args)) ? last : null;
}

/** git's own words without an address in them (a remote URL can carry a name or a token). */
function redact(text: string): string {
  return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>').replace(/\s+/g, ' ').trim().slice(0, 300);
}

export function runGitBuffer(cwd: string, args: string[], opts: RunGitOptions = {}): Buffer {
  const scope = als.getStore();
  const command = gitSubcommand(args);
  const file = fileOf(args, opts);
  const limit = limitFor(args, opts.timeoutMs);
  const stage = scope?.stage ?? 'git';
  if (scope) {
    checkRun(scope, stage, command, file);
    writeLease(scope.held, { stage, command, file, leaseUntil: Date.now() + limit + LEASE_MARGIN_MS });
  }
  let tmp: string | null = null;
  let inFd: number | null = null;
  const t0 = Date.now();
  try {
    let stdinFile = opts.stdinFile;
    if (opts.stdin !== undefined) {
      tmp = join(tmpdir(), `dreamcontext-git-in-${process.pid}-${randomBytes(6).toString('hex')}`);
      writeFileSync(tmp, opts.stdin, { mode: 0o600, flag: 'wx' });
      stdinFile = tmp;
    }
    if (stdinFile) inFd = openSync(stdinFile, 'r');
    const wrap = scope && WRITES.has(command) && process.platform !== 'win32';
    const argv = wrap
      ? ['-c', CHILD_WRAPPER, 'dc-git', gitChildPath(scope.held.contextRoot), scope.held.lockPath, scope.held.runId, String(t0), ...sideArgs(cwd, args)]
      : sideArgs(cwd, args);
    const r = spawnSync(wrap ? '/bin/sh' : 'git', argv, {
      cwd,
      env: gitEnv(opts.env),
      stdio: [inFd ?? 'ignore', opts.stdoutFd ?? 'pipe', 'pipe'],
      maxBuffer: opts.headBytes ? Math.max(opts.headBytes, 64 * 1024) : MAX_BUFFER,
      timeout: limit,
      // A git in the middle of a transfer may shrug off SIGTERM.
      killSignal: 'SIGKILL',
    });
    const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ETIMEDOUT') {
      const err = new GitTimeoutError(`git ${args.join(' ')} timed out after ${Math.round(limit / 1000)}s (ETIMEDOUT)`, stage, command, file);
      if (scope) {
        scope.failed = err;
        scope.held.cut = true;
        logSync(scope.held.contextRoot, `${scope.held.runId} TIMEOUT at ${stage}: git ${command} ${file ?? ''} after ${limit} ms`);
      }
      throw err;
    }
    if (scope && r.signal && WRITES.has(command)) scope.held.cut = true;
    if (scope && wrap && r.status === 125) {
      if (!stillMine(scope.held)) { scope.held.lost = new SyncLockLost(); throw scope.held.lost; }
      throw new GitSyncError(`git ${command} did not start: the sync's own folder could not be written.`);
    }
    const out = (r.stdout as Buffer | null) ?? Buffer.alloc(0);
    if (opts.headBytes !== undefined && code === 'ENOBUFS') return out.subarray(0, opts.headBytes);
    if (r.error || r.status === null || r.status > (opts.okUpTo ?? 0)) {
      const stderr = r.stderr ? String(r.stderr) : '';
      // git writes some expected outcomes (`commit`'s "nothing to commit") to stdout: kept in the
      // message, callers match on it. An output over the buffer is an error, never an empty answer.
      const detail = code === 'ENOBUFS' ? 'its output is over 256 MB' : stderr.trim() || out.toString('utf-8').trim() || r.error?.message || `exit ${r.status ?? r.signal}`;
      if (scope && WRITES.has(command)) logSync(scope.held.contextRoot, `${scope.held.runId} ${stage}: git ${command} ${file ?? ''} exit ${r.status ?? r.signal ?? code}: ${redact(detail)}`);
      throw new GitSyncError(`git ${args.join(' ')} failed: ${detail}`, stderr || undefined);
    }
    if (scope && Date.now() - t0 > 1_000) logSync(scope.held.contextRoot, `${scope.held.runId} ${stage}: git ${command} ${file ?? ''} took ${Date.now() - t0} ms`);
    return opts.headBytes !== undefined ? out.subarray(0, opts.headBytes) : out;
  } finally {
    if (inFd !== null) closeSync(inFd);
    if (tmp) { try { unlinkSync(tmp); } catch { /* never made */ } }
  }
}

/** The only way sync code starts git: its stdout as text. Throws a {@link GitSyncError}. */
export function runGit(cwd: string, args: string[], opts: RunGitOptions = {}): string {
  return runGitBuffer(cwd, args, opts).toString('utf-8');
}

// ─── the log (D11) ─────────────────────────────────────────────────────────────────────────────

const LOG_MAX_BYTES = 1024 * 1024;

/** One dated line in `state/.brain-merge/sync-run.log`; at 1 MB it rotates, 3 files are kept. Never throws. */
export function logSync(contextRoot: string, line: string): void {
  const p = syncLogPath(contextRoot);
  try {
    let size = 0;
    try { const st = lstatSync(p); if (!st.isFile()) return; size = st.size; } catch { /* first line */ }
    if (size > LOG_MAX_BYTES) {
      try { renameSync(`${p}.1`, `${p}.2`); } catch { /* none yet */ }
      try { renameSync(p, `${p}.1`); } catch { /* raced */ }
    }
    appendFileSync(p, `${new Date().toISOString()} ${line.replace(/[\r\n]+/g, ' ')}\n`, { mode: 0o600 });
  } catch { /* the log is never a reason to stop */ }
}

// ─── taking the lock ───────────────────────────────────────────────────────────────────────────

export interface SyncRunMeta {
  /** What holds it (`sync auto`, `held settle`, …), shown to whoever finds the lock. */
  kind: string;
  /** Wait this long for a healthy holder to finish (default: not at all). */
  waitMs?: number;
  /** May this process sit out the second look and a dead run's git? Default: not in the server. */
  mayWait?: boolean;
  /** Tests: the clock's waits. */
  lookMs?: number;
}

export interface LockRefused { ok: false; holder: LockInfo | null; note: string }

/** A lock over its lease seen by a process that may not wait: the second look is its next try. */
const firstLooks = new Map<string, { text: string; at: number }>();

const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

function endProcess(pid: number): void {
  // Its git children first (they would go on writing), then itself.
  try {
    const out = execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 });
    for (const l of out.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (m && Number(m[2]) === pid && isGitCommand(m[3])) { try { process.kill(Number(m[1]), 'SIGKILL'); } catch { /* gone */ } }
    }
  } catch { /* the announced child is handled by its own record */ }
  try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
}

/** `git …`, `/usr/bin/git …` or our wrapper. */
export function isGitCommand(command: string | null): boolean {
  if (!command) return false;
  return /^(?:\S*\/)?git(?:\s|$)/.test(command) || /^(?:\S*\/)?sh -c [\s\S]*\bdc-git\b/.test(command);
}

/** The announced git child of the run `runId`, when it is PROVEN to be that git and still runs. */
export function liveGitChild(contextRoot: string, runId: string | undefined, probe: (pid: number) => ProcInfo = processInfo): number | null {
  if (!runId) return null;
  let c: { pid?: unknown; runId?: unknown; at?: unknown };
  try { c = JSON.parse(readFileSync(gitChildPath(contextRoot), 'utf-8')) as typeof c; } catch { return null; }
  if (typeof c.pid !== 'number' || c.pid === process.pid || c.runId !== runId || typeof c.at !== 'number') return null;
  const p = probe(c.pid);
  // Unknown is "not ours": after a restart the number can belong to any program of his.
  if (!p.alive || p.startedAt === null || !isGitCommand(p.command)) return null;
  // `at` was taken just before the start; `ps` prints whole seconds, a loaded Mac starts it late.
  return p.startedAt <= c.at + 5_000 ? c.pid : null;
}

function create(contextRoot: string, meta: SyncRunMeta, cleanFrom: number | undefined): Held | null {
  ensureSyncDir(contextRoot);
  const lockPath = syncLockPath(contextRoot);
  const runId = randomBytes(8).toString('hex');
  const now = Date.now();
  const info: LockInfo = { pid: process.pid, at: now, runId, startedAt: now, leaseUntil: now + LOCAL_LIMIT_MS + LEASE_MARGIN_MS, stage: 'start', file: null, kind: meta.kind, ...(cleanFrom !== undefined ? { cleanFrom } : {}) };
  const tmp = `${lockPath}.${runId}.new`;
  let fd = openSync(tmp, 'wx+', 0o600);
  try {
    writeSync(fd, lockText(info), 0, 'utf-8');
    // A link refuses an existing name and shows the whole file at once.
    try { linkSync(tmp, lockPath); } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      closeSync(fd);
      if (code === 'EEXIST') return null;
      // A disk without hard links: the exclusive create.
      try { fd = openSync(lockPath, 'wx+', 0o600); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return null;
        throw e;
      }
      writeSync(fd, lockText(info), 0, 'utf-8');
    }
  } finally {
    try { unlinkSync(tmp); } catch { /* never made */ }
  }
  return { contextRoot, runId, kind: meta.kind, lockPath, fd, info, deadline: now + RUN_LIMIT_MS, lost: null, sideDir: null, cut: false };
}

type Attempt =
  | { got: Held; dead: LockInfo | null; movedTo: string | null; ended: boolean }
  | { refused: LockInfo | null; oldApp?: boolean }
  | { look: string; info: LockInfo };

/** One try at the lock. `looked`: the exact text of a first look at least {@link SECOND_LOOK_MS} old. */
function attempt(contextRoot: string, meta: SyncRunMeta, looked: string | null): Attempt {
  const lockPath = syncLockPath(contextRoot);
  const fresh = create(contextRoot, meta, undefined);
  if (fresh) return { got: fresh, dead: null, movedTo: null, ended: false };
  let text: string;
  try { text = readFileSync(lockPath, 'utf-8'); } catch { return { refused: null }; }
  const info = parseLock(text);
  let ended = false;
  if (!info) {
    // Nobody can read who holds it: taken once it is old, as ever.
    try { if (Date.now() - statSync(lockPath).mtimeMs <= HEAVY_LIMIT_MS) return { refused: null }; } catch { return { refused: null }; }
  } else {
    const v = judgeLock(info, processInfo(info.pid), Date.now());
    if (v.do === 'refuse') return { refused: info, oldApp: v.oldApp };
    if (v.do === 'take-after-look') {
      if (looked !== text) return { look: text, info };
      if (v.end) { endProcess(info.pid); ended = true; }
    }
  }
  // The old lock moves aside first; when it is not the one judged, it goes back and this taker loses.
  const moved = `${lockPath}.${randomBytes(6).toString('hex')}.old`;
  try { renameSync(lockPath, moved); } catch { return { refused: info }; }
  let same = false;
  try { same = readFileSync(moved, 'utf-8') === text; } catch { same = false; }
  if (!same) {
    try { linkSync(moved, lockPath); } catch { /* a third one took it: the moved holder stops at its next call */ }
    try { unlinkSync(moved); } catch { /* gone */ }
    return { refused: info };
  }
  const got = create(contextRoot, meta, info ? Math.min(info.cleanFrom ?? Infinity, info.startedAt ?? info.at) : 0);
  if (!got) { try { unlinkSync(moved); } catch { /* gone */ } return { refused: info }; }
  logSync(contextRoot, `${got.runId} ${meta.kind}: took over ${info ? describeHolder(info) : 'an unreadable lock'}`);
  return { got, dead: info, movedTo: moved, ended };
}

/**
 * The one end of every run. What it could not clean (a git ended by a limit, a landing cut) is
 * written down BEFORE the lock goes, whoever failed: the work, a scope of its own, or the opening
 * recovery. Without it the next sync would take the leftover `index.lock` for somebody else's.
 */
function drop(held: Held): void {
  if (!held.lost && (held.cut || existsSync(landingJournalPath(held.contextRoot)))) markLeftover(held);
  try {
    if (stillMine(held)) unlinkSync(held.lockPath);
  } catch { /* gone */ }
  try {
    const c = JSON.parse(readFileSync(gitChildPath(held.contextRoot), 'utf-8')) as { runId?: string };
    if (c.runId === held.runId) unlinkSync(gitChildPath(held.contextRoot));
  } catch { /* none */ }
  try { closeSync(held.fd); } catch { /* closed */ }
}

/** From when this run's git lock files can date, or an earlier run's nobody cleared yet. */
function markLeftover(held: Held): void {
  const at = leftoverPath(held.contextRoot);
  let from = Math.min(held.info.cleanFrom ?? Infinity, held.info.startedAt ?? held.info.at);
  try { const had = (JSON.parse(readFileSync(at, 'utf-8')) as { from?: unknown }).from; if (typeof had === 'number') from = Math.min(from, had); } catch { /* none */ }
  try { writeFileSync(at, JSON.stringify({ from }), { mode: 0o600 }); } catch { /* the lock file carries it for a kill */ }
}

/**
 * The dead lock back where it was: this process may not wait for that run's git, or for its
 * leftovers, to settle. The next taker finds the same dead lock and knows what to clear.
 */
function giveBack(got: Held, movedTo: string): void {
  try { closeSync(got.fd); } catch { /* closed */ }
  try { renameSync(movedTo, got.lockPath); } catch { /* the next taker finds none */ }
}

const refusal = (holder: LockInfo | null, oldApp?: boolean): LockRefused => ({
  ok: false,
  holder,
  note: oldApp
    ? `The brain lock has been held for over an hour by an older version of the app (pid ${holder?.pid}). Restart the app.`
    : `${describeHolder(holder).replace(/^a/, 'A')}.`,
});

async function acquire(contextRoot: string, meta: SyncRunMeta): Promise<{ ok: true; held: Held; movedTo: string | null } | LockRefused> {
  const mayWait = meta.mayWait ?? !serverProcess;
  const lookMs = meta.lookMs ?? SECOND_LOOK_MS;
  const until = Date.now() + (meta.waitMs ?? 0);
  let looked: string | null = null;
  for (;;) {
    const a: Attempt = attempt(contextRoot, meta, looked);
    if ('got' in a) {
      if (a.dead && a.movedTo) {
        const settled = await settleChild(contextRoot, a.dead, a.ended, mayWait);
        if (!settled) { giveBack(a.got, a.movedTo); return refusal(a.dead); }
      }
      return { ok: true, held: a.got, movedTo: a.movedTo };
    }
    if ('look' in a) {
      if (!mayWait) {
        const first = firstLooks.get(contextRoot);
        if (first?.text === a.look && Date.now() - first.at >= lookMs) { looked = a.look; firstLooks.delete(contextRoot); continue; }
        if (first?.text !== a.look) firstLooks.set(contextRoot, { text: a.look, at: Date.now() });
        return refusal(a.info);
      }
      await pause(lookMs);
      looked = a.look;
      continue;
    }
    if (Date.now() >= until) return refusal(a.refused, a.oldApp);
    await pause(250);
  }
}

/** Wait until the dead run's announced git is gone (at most its own limit), then end it. False: may not wait. */
async function settleChild(contextRoot: string, dead: LockInfo, ended: boolean, mayWait: boolean): Promise<boolean> {
  const until = ended ? 0 : dead.leaseUntil ?? 0;
  for (;;) {
    const pid = liveGitChild(contextRoot, dead.runId);
    if (pid === null) return true;
    if (Date.now() >= until) {
      logSync(contextRoot, `ending git ${pid} of the dead run ${dead.runId}`);
      try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      if (!mayWait) return false;
    } else if (!mayWait) return false;
    await pause(150);
  }
}

// ─── holding it ────────────────────────────────────────────────────────────────────────────────

export type SyncRunOutcome<T> = { ok: true; value: T } | LockRefused;

export type RecoverOutcome = { done: true } | { done: false; waitMs: number };
/** Finishes a stopped run's landing (`side-merge.ts` `recoverSync`). Handed in, never imported here: git.ts
 *  stands on this module, and the merge stands on git.ts. */
export type Recover = (contextRoot: string, o: { cleanFrom?: number }) => RecoverOutcome;

const BUSY_CLEANING = 'An earlier sync was stopped a moment ago and its leftovers are still settling. It is retried in a moment.';

/**
 * Hold the brain lock and work: the lock, a dead run's git child waited for, a half landing
 * finished (`recover`), then `fn`. Refused: who holds it. A run that failed (a timeout)
 * is cleaned up in a fresh scope, still under its lock; one that lost its lock touches nothing more.
 */
export async function holdRun<T>(contextRoot: string, meta: SyncRunMeta, recover: Recover, fn: () => Promise<T> | T): Promise<SyncRunOutcome<T>> {
  const got = await acquire(contextRoot, meta);
  if (!got.ok) return got;
  const { held, movedTo } = got;
  let gaveBack = false;
  const mayWait = meta.mayWait ?? !serverProcess;
  const scope: Scope = { held, failed: null, stage: 'start' };
  try {
    return await als.run(scope, async (): Promise<SyncRunOutcome<T>> => {
      logSync(contextRoot, `${held.runId} ${meta.kind}: started, pid ${process.pid}`);
      if (!(await recoverWaiting(held, recover, mayWait))) { gaveBack = !!movedTo; if (movedTo) giveBack(held, movedTo); return { ok: false, holder: null, note: BUSY_CLEANING }; }
      if (movedTo) removeQuietly(movedTo);
      try {
        const value = await fn();
        if (held.lost ?? scope.failed) throw held.lost ?? scope.failed;
        logSync(contextRoot, `${held.runId} ${meta.kind}: done`);
        return { ok: true, value };
      } catch (err) {
        const why = held.lost ?? scope.failed ?? err;
        logSync(contextRoot, `${held.runId} ${meta.kind}: stopped at ${scope.stage}: ${redact((why as Error)?.message ?? String(why))}`);
        if (!held.lost && (held.cut || scope.failed || existsSync(landingJournalPath(contextRoot)))) {
          writeLease(held, { cleanFrom: Math.min(held.info.cleanFrom ?? Infinity, held.info.startedAt ?? held.info.at) });
          try { await inFreshScope('recovery', () => recoverWaiting(held, recover, true)); } catch (e) {
            logSync(contextRoot, `${held.runId} recovery left for the next sync: ${redact((e as Error).message)}`);
          }
        }
        throw why;
      }
    });
  } finally {
    if (!gaveBack) { drop(held); if (movedTo) removeQuietly(movedTo); }
  }
}

/** `recover`, sitting out the rest a leftover git lock file needs. False: not allowed to wait. */
async function recoverWaiting(held: Held, recover: Recover, mayWait: boolean): Promise<boolean> {
  for (;;) {
    const r = recover(held.contextRoot, { cleanFrom: held.info.cleanFrom });
    if (r.done) {
      held.cut = false;
      if (held.info.cleanFrom !== undefined) { const { cleanFrom: _c, ...rest } = held.info; held.info = rest; writeLease(held, {}); }
      return true;
    }
    if (!mayWait) return false;
    await pause(Math.min(r.waitMs, SECOND_LOOK_MS));
  }
}

/**
 * {@link holdRun} for the synchronous holders (`apps/data-exchange.ts`), which run on the
 * desktop server's loop: one try, never a wait. Null: the brain is busy, try again later.
 */
export function tryHold<T>(contextRoot: string, meta: SyncRunMeta, recover: Recover, fn: () => T): { value: T } | null {
  const first = firstLooks.get(contextRoot);
  const a = attempt(contextRoot, meta, first && Date.now() - first.at >= (meta.lookMs ?? SECOND_LOOK_MS) ? first.text : null);
  if ('look' in a) {
    if (first?.text !== a.look) firstLooks.set(contextRoot, { text: a.look, at: Date.now() });
    return null;
  }
  if (!('got' in a)) return null;
  const held = a.got;
  if (a.dead && a.movedTo) {
    if (liveGitChild(contextRoot, a.dead.runId) !== null) { giveBack(held, a.movedTo); return null; }
  }
  const scope: Scope = { held, failed: null, stage: 'start' };
  let gaveBack = false;
  try {
    return als.run(scope, () => {
      if (!recover(contextRoot, { cleanFrom: held.info.cleanFrom }).done) {
        if (a.movedTo) { giveBack(held, a.movedTo); gaveBack = true; }
        return null;
      }
      if (a.movedTo) removeQuietly(a.movedTo);
      const value = fn();
      if (held.lost ?? scope.failed) throw held.lost ?? scope.failed;
      return { value };
    });
  } finally {
    if (!gaveBack) { drop(held); if (a.movedTo) removeQuietly(a.movedTo); }
  }
}

// ─── the watchdog (CLI sync processes only) ────────────────────────────────────────────────────

const WATCHDOG = `
const { workerData: d } = require('node:worker_threads');
const fs = require('node:fs');
const cp = require('node:child_process');
let last = Date.now(), slept = 0, seen = 0, extra = 0;
const t0 = Date.now();
setInterval(() => {
  const now = Date.now();
  let l = null;
  try { l = JSON.parse(fs.readFileSync(d.lock, 'utf8')); } catch {}
  const mine = l && l.pid === process.pid && typeof l.leaseUntil === 'number';
  // The Mac slept: neither limit counts that time.
  if (now - last > d.tick * 10 + 5000) { slept += now - last; if (mine) { seen = l.leaseUntil; extra = now - last; } }
  last = now;
  let why = null;
  if (now - t0 - slept > d.total) why = 'over its whole limit';
  else if (mine && now > l.leaseUntil + (l.leaseUntil === seen ? extra : 0) + d.grace) why = 'over its lease';
  if (!why) return;
  const at = l && mine ? ' at ' + l.stage + (l.command ? ' (git ' + l.command + ' ' + (l.file || '') + ')' : '') : '';
  try { fs.appendFileSync(d.log, new Date().toISOString() + ' watchdog: pid ' + process.pid + ' ' + d.kind + ' ended, ' + why + at + '\\n', { mode: 0o600 }); } catch {}
  try {
    for (const row of cp.execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 5000 }).split('\\n')) {
      const m = /^\\s*(\\d+)\\s+(\\d+)\\s+(\\S+)/.exec(row);
      if (m && Number(m[2]) === process.pid && /(^|\\/)git$/.test(m[3])) { try { process.kill(Number(m[1]), 'SIGKILL'); } catch {} }
    }
  } catch {}
  process.kill(process.pid, 'SIGKILL');
}, d.tick);
`;

/**
 * End this process when it is stuck, whatever it waits for: a worker thread's timer still runs
 * while the main thread is blocked in a synchronous call. Never in the desktop server. Best effort.
 * Returns what stops it.
 */
export function startSyncWatchdog(contextRoot: string, kind: string, totalMs: number, o: { tickMs?: number; graceMs?: number } = {}): () => void {
  if (serverProcess) return () => {};
  const envTotal = Number(process.env.DREAMCONTEXT_SYNC_TOTAL_MS);
  try {
    ensureSyncDir(contextRoot);
    const w = new Worker(WATCHDOG, {
      eval: true,
      workerData: {
        lock: syncLockPath(contextRoot), log: syncLogPath(contextRoot), kind,
        total: Number.isFinite(envTotal) && envTotal > 0 ? envTotal : totalMs,
        tick: o.tickMs ?? (envTotal > 0 ? 200 : 5_000), grace: o.graceMs ?? LEASE_MARGIN_MS,
      },
    });
    w.on('error', () => { /* no watchdog: the per-call limits still hold */ });
    w.unref();
    return () => { void w.terminate(); };
  } catch { return () => {}; }
}

/** Remove a leftover of the run's own (`rm -rf`, never throws). */
export function removeQuietly(path: string): void {
  try { rmSync(path, { recursive: true, force: true }); } catch { /* the next run */ }
}
