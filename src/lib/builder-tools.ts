import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cpus, homedir, loadavg, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { acquireFileLock, releaseFileLock } from './file-lock.js';
import { resolvedSpawnSpec } from './win-cmd.js';

/**
 * The pieces behind `dreamcontext builder …`: what a headless `claude -p` builder and the
 * orchestrator that spawned it need so builders stop choking one machine and stop ending
 * their run with a check still in flight.
 *
 * Paid for on 2026-10-04: three builders each ran the full suite and both type-checks at
 * once (load average 50-107 on 8 cores, an integration suite that is green on a quiet
 * machine went red on 29 timeouts). Two of them hit the Bash tool's 600 s ceiling, the tool
 * moved the command to the background, and the builder ended its turn "waiting": in
 * `claude -p` the process exits with the turn, so it looked hung for 39 minutes and closed
 * with no report, leaving the type-checker running as an orphan.
 *
 * Everything here is pure or takes its world as an argument, so the tests never touch a real
 * process table, lock or load average.
 */

/**
 * Set on every builder's `claude -p`: Claude Code then never backgrounds a command, neither
 * on request (`run_in_background`) nor when it hits its timeout. A slow check is killed and
 * reported as timed out, which the builder can see and act on, instead of being moved out of
 * a session that is about to exit. Verified against claude 2.1.285: same 5 s timeout, with the
 * variable "Exit code 143 / Command timed out after 5s", without it "moved to the background".
 */
export const BUILDER_NO_BACKGROUND_ENV = 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1';

// ─── load ────────────────────────────────────────────────────────────────────

export interface MachineLoad {
  cores: number;
  load1: number;
  /** The 1-minute load average is above the core count. */
  busy: boolean;
  /** The 1-minute load average is above twice the core count (2026-11-21: load 124 on 8 cores). */
  saturated?: boolean;
}

/** Read from Node, not `uptime`: no locale (a Turkish `3,41` parsed as `3`), no `nproc`. */
export function machineLoad(read: { loadavg: () => number[]; cores: () => number } = {
  loadavg, cores: () => cpus().length,
}): MachineLoad {
  const cores = Math.max(1, read.cores());
  const load1 = read.loadavg()[0] ?? 0;
  return { cores, load1, busy: load1 > cores, saturated: load1 > 2 * cores };
}

export function formatLoad(l: MachineLoad): string {
  return `cores ${l.cores} load1 ${l.load1.toFixed(2)} ${l.saturated ? 'busy saturated' : l.busy ? 'busy' : 'quiet'}`;
}

/**
 * Why the heavy limit is what it is at one reading: the machine's own room (`calm`), a load past
 * the cores (`busy`, at most {@link HEAVY_SLOT_FLOOR}), past twice the cores (`saturated`, 1), no
 * memory for one more step without swapping (`tight`, 1), or a hard stop (`heat`, `memory`: 1, the whole machine, light steps included).
 */
export type LimitWhy = 'calm' | 'busy' | 'saturated' | 'tight' | 'heat' | 'memory';
export const LIMIT_WHYS: readonly LimitWhy[] = ['calm', 'busy', 'saturated', 'tight', 'heat', 'memory'];
export interface LimitReading { limit: number; why: LimitWhy }

/** A hard stop: the whole machine runs one step, light steps included (owner, 2026-11-29). */
export function isHardStop(why: LimitWhy | undefined): boolean {
  return why === 'heat' || why === 'memory';
}

// ─── orphans ─────────────────────────────────────────────────────────────────

export interface OrphanCheck { pid: number; etime: string; command: string }

/** The checkers a builder runs. A dev server or a watcher the owner started is never one. */
const CHECK_TOOL = /(?:^|[/\s])(?:tsc|vitest|jest)(?:\s|$)/;

/**
 * Type-checkers and test runners of THIS repo whose parent is gone (re-parented to pid 1):
 * what a builder's auto-backgrounded check leaves behind when its session exits. Parses
 * `ps -A -o pid=,ppid=,etime=,command=`. A check with a live parent (a terminal, a running
 * builder, another session) is never listed. On Linux with a sub-reaper an orphan may be
 * re-parented elsewhere and is then simply not found.
 */
export function findOrphanChecks(psText: string, repoRoot: string): OrphanCheck[] {
  const root = resolve(repoRoot).replace(/\/+$/, '');
  const out: OrphanCheck[] = [];
  for (const line of psText.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const [, pid, ppid, etime, command] = m;
    if (ppid !== '1') continue;
    if (!command.includes(`${root}/`) || !command.includes('node_modules')) continue;
    if (!CHECK_TOOL.test(command)) continue;
    out.push({ pid: Number(pid), etime, command: command.trim() });
  }
  return out;
}

export interface OrphanServer { pid: number; pgid: number; etime: string; command: string }

/** A verify harness's servers (scripts/verify/lib/app.mjs): its API (source or dist) and its Vite. */
const HARNESS_SERVER = [
  /(?:src\/cli\/index\.ts|dist\/index\.js) dashboard --no-open -p \d+\s*$/,
  /dashboard\/node_modules\/\.bin\/vite\b.*--strictPort/,
];

/** `ps` etime (`dd-hh:mm:ss`, `hh:mm:ss`, `mm:ss`) in seconds; null when it is none of those. */
export function etimeSeconds(etime: string): number | null {
  const m = /^(?:(?:(\d+)-)?(\d{1,2}):)?(\d{1,2}):(\d{2})$/.exec(etime.trim());
  if (!m) return null;
  const [d, h, mi, s] = [m[1], m[2], m[3], m[4]].map((x) => Number(x ?? 0));
  if (h > 23 || mi > 59 || s > 59) return null;
  return ((d * 24 + h) * 60 + mi) * 60 + s;
}

/** Orphan servers are only these old: a harness run never lasts this long, a live one is never hit. */
export const ORPHAN_SERVER_MIN_AGE_S = 7200;

/**
 * Verify-harness servers whose script is gone, machine-wide, every repo and worktree together
 * (a removed worktree's too): parent pid 1, older than `minAgeS`, and the command is one of the
 * harness's two shapes. Parses `ps -A -o pid=,ppid=,pgid=,etime=,command=`. The Mac app's own
 * server (`--port … --launcher`, a live parent) never matches. Malformed rows never count.
 */
export function findOrphanServers(psText: string, minAgeS: number = ORPHAN_SERVER_MIN_AGE_S): OrphanServer[] {
  const out: OrphanServer[] = [];
  for (const line of psText.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const [, pid, ppid, pgid, etime, command] = m;
    if (ppid !== '1') continue;
    const age = etimeSeconds(etime);
    if (age === null || age < minAgeS) continue;
    if (!HARNESS_SERVER.some((re) => re.test(command))) continue;
    out.push({ pid: Number(pid), pgid: Number(pgid), etime, command: command.trim() });
  }
  return out;
}

/** The process table with process groups, for {@link findOrphanServers} (a separate read: `listProcesses`' columns stay as its parsers expect). */
export function listProcessGroups(): string {
  return execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,etime=,command='], { encoding: 'utf-8', maxBuffer: 16 * 1024 * 1024 });
}

/** The working tree's top level (a linked worktree's own root), or the cwd outside git. */
export function repoToplevel(cwd: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || cwd;
  } catch {
    return cwd;
  }
}

export function listProcesses(): string {
  return execFileSync('ps', ['-A', '-o', 'pid=,ppid=,etime=,command='], { encoding: 'utf-8', maxBuffer: 16 * 1024 * 1024 });
}

// ─── heavy lock ──────────────────────────────────────────────────────────────

/** `builder heavy`'s exit code when the lock stayed busy and nothing ran (EX_TEMPFAIL). */
export const HEAVY_LOCK_BUSY_EXIT = 75;
/** Long enough to sit behind one or two type-checks, short of the Bash tool's 600 s cap. */
/** One agent Bash call is cut at 120 s: a wait that fits in it. A longer wait parks or detaches (builder heavy). */
export const HEAVY_DEFAULT_WAIT_S = 100;

/**
 * One heavy check at a time per CHECKOUT, shared by every builder and the orchestrator working
 * in it. Lives in this checkout's own git dir (`.git` for the main checkout, the same path the
 * lock always had there; `.git/worktrees/<name>` for a linked worktree), so two worktrees of one
 * repo no longer wait for each other: each has its own node_modules, and the machine's
 * {@link machineHeavySlots} are what bound the load (measured 2026-11-01: the repo-wide lock
 * cut the machine's two slots to one for a whole day). Outside git, a per-path file in the OS
 * temp dir. Its line (`<lock>.queue`) sits beside it.
 */
export function heavyLockPath(cwd: string, gitDir: () => string | null = () => gitPathOf(cwd, '--git-dir')): string {
  const own = gitDir();
  if (own) return join(resolve(cwd, own), 'dc-heavy.lock'); // resolve: git prints D:/x on Windows
  const key = createHash('sha256').update(resolve(cwd)).digest('hex').slice(0, 16);
  return join(tmpdir(), `dc-heavy-${key}.lock`);
}

/**
 * Where the repo-wide run records live (`dc-run-ledger.jsonl`, `dc-run-budget.json`): the git
 * common dir, so every worktree of one repo writes ONE ledger and ONE repeat budget. Outside
 * git, the OS temp dir.
 */
export function heavyRepoDir(cwd: string, gitCommonDir: () => string | null = () => gitPathOf(cwd, '--git-common-dir')): string {
  const common = gitCommonDir();
  if (common) return resolve(cwd, common); // resolve: git prints D:/x on Windows, the OS spells D:\\x
  return tmpdir();
}

// ─── machine-wide heavy slots (orchestration plan r5 D12) ─────────────────────────────────

/**
 * Slot files that may exist: a safety cap, never the limit. The limit is {@link machineHeavySlots},
 * read from the machine each time a check asks. Owner, 2026-11-01: a stronger Mac gets more on its
 * own, with no code change and no setting.
 */
export const HEAVY_SLOT_CAP = 16;
/** The least the machine's own numbers may give; only critical heat or memory goes under it. */
export const HEAVY_SLOT_FLOOR = 2;
/** A test run or build fans out over several cores. */
const CORES_PER_SLOT = 2;
/** The whole machine's share per check, and the room a new check needs right now. */
const TOTAL_GB_PER_SLOT = 4;
/** 2 -> 1.5 (owner, 2026-11-29: the line waited with the Mac idle enough). Measured here: 4 GB free = 2 slots either way; it matters below 4 GB. */
export const FREE_GB_PER_SLOT = 1.5;

export interface MachineRoom { cores?: number; totalGb?: number; availGb?: number | null; held?: number }

/**
 * How many heavy checks this machine takes right now: half its cores, a quarter of its memory in
 * GB, and what is running plus what the free memory has room for, whichever is least, between
 * {@link HEAVY_SLOT_FLOOR} and {@link HEAVY_SLOT_CAP}. Without a free-memory reading the live term
 * drops out: a failed probe never slows a check.
 */
export function machineHeavySlots(m: MachineRoom = {}): number {
  const cores = m.cores ?? cpus().length;
  const totalGb = m.totalGb ?? totalmem() / 1024 ** 3;
  const live = m.availGb == null ? Infinity : (m.held ?? 0) + m.availGb / FREE_GB_PER_SLOT;
  const n = Math.floor(Math.min(cores / CORES_PER_SLOT, totalGb / TOTAL_GB_PER_SLOT, live));
  return Math.min(HEAVY_SLOT_CAP, Math.max(HEAVY_SLOT_FLOOR, n));
}

/**
 * Heavy steps the machine runs at once on a calm reading: its own room ({@link machineHeavySlots}),
 * the 12-20 Nov layout (2026-12-05, slowness audit: the fixed cap of 2 from 2026-11-21 made simple
 * jobs wait 15 min each). The 2026-11-21 symptom (load 124, six steps at once) is guarded by the
 * load levels in `./heat.ts` instead: a busy load gives at most 2, a saturated one 1.
 */
export function machineStepLimit(m: MachineRoom = {}): number {
  return machineHeavySlots(m);
}

/** A slot (or repo lock) past this age whose pid is gone is reclaimed; a live holder never is. */
export const HEAVY_LOCK_STALE_MS = 5_000;

/** Where the machine's slot files live: `~/.dreamcontext/heavy/slot-<n>.lock`. */
export function heavySlotDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'heavy');
}

export function heavySlotPaths(dir: string): string[] {
  return Array.from({ length: HEAVY_SLOT_CAP }, (_, i) => join(dir, `slot-${i}.lock`));
}

/** The machine's fast slots, for a short check (`./heavy-queue.ts` decides which). */
export const FAST_SLOTS = 2;

export function fastSlotPaths(dir: string): string[] {
  return Array.from({ length: FAST_SLOTS }, (_, i) => join(dir, `fast-${i}.lock`));
}

/** How many heavy slots a LIVE process holds right now (a dead holder's file does not count). */
export function heavySlotsHeld(dir: string): number {
  return liveHolders(heavySlotPaths(dir));
}

/** How many fast slots a LIVE process holds right now. */
export function fastSlotsHeld(dir: string): number {
  return liveHolders(fastSlotPaths(dir));
}

/** Every step running on the machine now: heavy slots and fast slots together. */
export function stepsHeld(dir: string): number {
  return liveHolders(heavySlotPaths(dir)) + liveHolders(fastSlotPaths(dir));
}

/** Live holders of these slot files by the project their lock names (`meta.project`); a holder
 *  that names none (an older CLI, `shots`) counts for nobody. Feeds the line's fair turn. */
export function runningByProject(paths: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of paths) {
    try {
      const { pid, project } = JSON.parse(readFileSync(p, 'utf-8')) as { pid?: unknown; project?: unknown };
      if (typeof project !== 'string' || typeof pid !== 'number') continue;
      try { process.kill(pid, 0); } catch (err) { if ((err as NodeJS.ErrnoException)?.code === 'ESRCH') continue; }
      out[project] = (out[project] ?? 0) + 1;
    } catch { /* no file: free */ }
  }
  return out;
}

function liveHolders(paths: string[]): number {
  let n = 0;
  for (const p of paths) {
    try {
      const { pid } = JSON.parse(readFileSync(p, 'utf-8')) as { pid?: unknown };
      if (typeof pid !== 'number') { n += 1; continue; }
      try { process.kill(pid, 0); n += 1; } catch (err) { if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') n += 1; }
    } catch { /* no file: free */ }
  }
  return n;
}

export interface HeavyHold {
  /** The machine slot taken (a path under {@link heavySlotDir}). */
  slot: string;
  /** Release the slot, then the repo lock (the reverse of the order they were taken). */
  release: () => void;
}

/** While waiting for a slot, the heat limit is read again at most this often. */
export const HEAT_RECHECK_MS = 20_000;

/**
 * Take this checkout's heavy lock, THEN one of the machine's slots, all within `waitMs` together.
 * Always in that order and released in reverse, so two callers never hold each other's half (no
 * deadlock). Slots are tried in a loop, each once per poll, with pid liveness (that is what makes
 * the short stale age safe). Null = nothing is held and nothing may run (the caller's exit 75).
 *
 * How many slots may be busy at once is `limit()` (default: `./heat.ts`: 1 at serious or critical heat,
 * critical memory pressure, a saturated load or tight memory, at most {@link HEAVY_SLOT_FLOOR} under a busy load, else
 * {@link machineStepLimit}), read at entry and at most every {@link HEAT_RECHECK_MS} while waiting. A slot is
 * taken only while `held()` is under L (default: heavy and fast steps together), and only among slots [0, L). A held slot is never revoked. Accepted race: a caller that read L=2 up
 * to 20 s earlier can take slot-1 while another runs on slot-0 under L=1; the next read converges.
 */
export async function acquireHeavy(cwd: string, opts: {
  waitMs: number; slotDir: string; pollMs?: number; now?: () => number; repoLock?: string;
  limit?: () => Promise<number | LimitReading>;
  /** Every limit read (after clamping), so the caller can name the heat when the wait runs out. */
  onLimit?: (n: number) => void;
  /** Called once the repo lock is taken (the wait that runs out after it was the slots'). */
  onRepoLock?: () => void;
  /** The line's order: the repo lock is only tried on this caller's turn (lib/heavy-queue.ts). */
  turn?: (nowMs: number) => boolean;
  /** The machine's slot line: once the checkout lock is held, a slot is only tried on this turn
   *  (`free` slots open = the first `free` waiters in that line may go). */
  slotTurn?: (nowMs: number, free: number) => boolean;
  /** Called the moment a slot is taken, before anything else can poll: the holder leaves the
   *  slot line at once, or a waiter polling in between reads it as still ahead. */
  onSlot?: () => void;
  /** Tests and type-checks: no turn on the checkout, only a machine slot. */
  noRepoLock?: boolean;
  /** Steps the machine runs now, against the limit. Default: heavy and fast slots together (a hard stop's count). Outside a hard stop the light line has its own budget, so `builder heavy` passes heavy holders only (else a stream of light steps would hold it back for ever). */
  held?: () => number;
  /** Written into the slot file it takes (its project, for the line's fair turn). */
  meta?: Record<string, string>;
}): Promise<HeavyHold | null> {
  const now = opts.now ?? Date.now;
  const pollMs = opts.pollMs ?? 1000;
  const deadline = now() + Math.max(0, opts.waitMs);
  const repoLock = opts.repoLock ?? heavyLockPath(cwd);
  const limitOf = opts.limit ?? (async () => (await import('./heat.js')).currentHeavyLimit());
  const readLimit = async (): Promise<number> => {
    let n: number;
    try { n = limitOfReading(await limitOf()); } catch { n = machineStepLimit(); }
    try { opts.onLimit?.(n); } catch { /* informational */ }
    return n;
  };
  let limit = await readLimit();
  let readAt = now();
  const dropRepoLock = () => { if (!opts.noRepoLock) releaseFileLock(repoLock); };
  for (;;) {
    if (opts.noRepoLock) break;
    if ((opts.turn?.(now()) ?? true) && acquireFileLock(repoLock, now(), HEAVY_LOCK_STALE_MS, { verifyPidLiveness: true })) break;
    if (now() >= deadline) return null;
    await new Promise((r) => { setTimeout(r, pollMs); });
  }
  try { opts.onRepoLock?.(); } catch { /* informational */ }
  for (;;) {
    if (now() - readAt >= HEAT_RECHECK_MS) { limit = await readLimit(); readAt = now(); }
    // `held` decides the budget: by default every step, a running short check included.
    const free = limit - (opts.held?.() ?? stepsHeld(opts.slotDir));
    // Asked on every poll, a full machine included: asking is the waiter's heartbeat in the line.
    const mine = opts.slotTurn?.(now(), free) ?? true;
    if (free > 0 && mine) {
      for (const slot of heavySlotPaths(opts.slotDir).slice(0, limit)) {
        if (acquireFileLock(slot, now(), HEAVY_LOCK_STALE_MS, { verifyPidLiveness: true, meta: opts.meta })) {
          try { opts.onSlot?.(); } catch { /* the line is a courtesy */ }
          return { slot, release: () => { releaseFileLock(slot); dropRepoLock(); } };
        }
      }
    }
    if (now() >= deadline) { dropRepoLock(); return null; }
    await new Promise((r) => { setTimeout(r, pollMs); });
  }
}

/**
 * A fast slot, machine-wide, and no repo lock: a short check does not stand behind a long one.
 * `limit()` is read every poll (`fastSlotLimit`); 0 ends the wait (very hot: the caller falls back
 * to the one heavy line). Null = nothing is held.
 */
export async function acquireFastSlot(opts: {
  waitMs: number; paths: string[]; limit: () => number; turn: (nowMs: number) => boolean; pollMs?: number; now?: () => number;
  /** Steps the machine may still start (its step limit minus every heavy AND fast step running);
   *  a slot is only tried while this is above 0. Default: no machine budget (tests of the line). */
  room?: () => number;
  /** Written into the slot file it takes (its project, for the line's fair turn). */
  meta?: Record<string, string>;
}): Promise<HeavyHold | null> {
  const now = opts.now ?? Date.now;
  const deadline = now() + Math.max(0, opts.waitMs);
  for (;;) {
    const limit = opts.limit();
    if (limit <= 0) return null;
    // The turn is asked on every poll, a full machine included: it is the waiter's heartbeat.
    if (opts.turn(now()) && (opts.room?.() ?? 1) > 0) {
      for (const slot of opts.paths.slice(0, limit)) {
        if (acquireFileLock(slot, now(), HEAVY_LOCK_STALE_MS, { verifyPidLiveness: true, meta: opts.meta })) {
          return { slot, release: () => { releaseFileLock(slot); } };
        }
      }
    }
    if (now() >= deadline) return null;
    await new Promise((r) => { setTimeout(r, opts.pollMs ?? 500); });
  }
}

/** A limit the lock may use: an integer in [1, HEAVY_SLOT_CAP]; junk reads as the machine's static room (no free-memory term). */
export function clampHeavyLimit(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return machineStepLimit();
  return Math.min(HEAVY_SLOT_CAP, Math.max(1, Math.floor(n)));
}

/** A limit reader's answer, a bare number (tests, older callers) or a reading with its cause. */
export function limitOfReading(r: unknown): number {
  return clampHeavyLimit(r !== null && typeof r === 'object' ? (r as { limit?: unknown }).limit : r);
}

function gitPathOf(cwd: string, which: '--git-dir' | '--git-common-dir'): string | null {
  try {
    return execFileSync('git', ['rev-parse', which], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * How the command is spawned: argv as given, or — when a single argument holds the whole
 * line (`builder heavy -- "npx tsc --noEmit"`) — through the shell. On Windows `npm`, `npx` and
 * `pnpm` are `.cmd` files spawn cannot start bare (ENOENT, read as 127): the argv goes through
 * the one launcher helper (`win-cmd.ts`), looked up on PATH and escaped for cmd.exe.
 */
export function heavySpawnPlan(
  argv: string[],
  platform: NodeJS.Platform = process.platform,
  o: { path?: string; env?: NodeJS.ProcessEnv; isFile?: (p: string) => boolean } = {},
): { file: string; args: string[]; shell: boolean; windowsVerbatimArguments?: boolean } | null {
  if (argv.length === 0 || !argv[0]) return null;
  if (argv.length === 1 && /\s/.test(argv[0])) return { file: argv[0], args: [], shell: true };
  if (platform === 'win32') return { ...resolvedSpawnSpec(argv[0], argv.slice(1), { platform, ...o }), shell: false };
  return { file: argv[0], args: argv.slice(1), shell: false };
}

// ─── report sentinel ─────────────────────────────────────────────────────────

export type BuilderReportVerdict = 'reported' | 'unfinished' | 'stopped' | 'missing';

export interface BuilderReport {
  verdict: BuilderReportVerdict;
  /** One line for the orchestrator: the run's own subtype or the line that decided it. */
  detail: string;
}

export const TASK_ID_RE = /^[A-Za-z0-9._-]{1,40}$/;

/** The last line of a run that ended on a promise instead of a result. */
const UNFINISHED = /\b(?:waiting (?:for|on)|still running|(?:is|are) (?:still )?running|i'?ll (?:pick (?:it )?up|continue|report|check back)|will (?:report|continue|pick up) (?:back )?(?:when|once)|once (?:it|they|that|these) (?:finish|complete|report)|moved to the background)/i;

/**
 * The run's result object out of a `claude -p --output-format json` file. The file may hold
 * one object (goal-skill's `> Tn-r1.json`) or a log a Develop builder appends to across
 * resumes, with stderr mixed in: the LAST result object wins.
 */
export function lastResultObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const whole = JSON.parse(trimmed) as unknown;
    if (whole && typeof whole === 'object' && !Array.isArray(whole)) return whole as Record<string, unknown>;
  } catch { /* not one object: scan the lines */ }
  const lines = trimmed.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try {
      const o = JSON.parse(line) as unknown;
      if (o && typeof o === 'object' && (o as { type?: unknown }).type === 'result') return o as Record<string, unknown>;
    } catch { /* a stderr line that happens to start with { */ }
  }
  return null;
}

const oneLine = (s: string, max = 160) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * Did this builder finish? `reported`: the final message opens with `## <TaskId> report` and
 * does not end on a promise. `unfinished`: the run ended cleanly without that (it ended its
 * turn with a check in flight, or never wrote the report). `stopped`: the run itself errored
 * (usage limit, max turns, API error). `missing`: no result yet (still running, or it crashed
 * before writing one).
 */
export function classifyBuilderResult(fileText: string | null, taskId: string): BuilderReport {
  const run = fileText == null ? null : lastResultObject(fileText);
  if (!run) return { verdict: 'missing', detail: 'no result object (still running, or it crashed before writing one)' };
  const subtype = typeof run.subtype === 'string' ? run.subtype : 'unknown';
  const result = typeof run.result === 'string' ? run.result : '';
  if (run.is_error === true || subtype !== 'success') {
    return { verdict: 'stopped', detail: `${subtype}${result ? `: ${oneLine(result)}` : ''}` };
  }
  const lines = result.split('\n').map((l) => l.trim()).filter(Boolean);
  const first = lines[0] ?? '';
  const last = lines[lines.length - 1] ?? '';
  const id = taskId.replace(/[.]/g, '\\.');
  const sentinel = new RegExp(`^#{2}\\s+${id}\\s+report\\b`, 'i');
  if (!sentinel.test(first)) return { verdict: 'unfinished', detail: oneLine(last || '(empty final message)') };
  if (UNFINISHED.test(last)) return { verdict: 'unfinished', detail: oneLine(last) };
  return { verdict: 'reported', detail: oneLine(first) };
}

// ─── machine-wide browser slots (plan sirket-yavaslik D7) ─────────────────────────────────

/**
 * At most this many browser runs at once on the machine, every repo together. Measured
 * 2026-11-21 on the company Mac: 663 browser minutes a day, many runs side by side on one machine.
 */
export const BROWSER_SLOTS = 2;

export function browserSlotPaths(dir: string): string[] {
  return Array.from({ length: BROWSER_SLOTS }, (_, i) => join(dir, `browser-slot-${i}.lock`));
}

/**
 * Take one of the machine's browser slots, waiting up to `waitMs`. A browser run holds a heavy slot
 * AND one of these. Returns its release, or null when none came free in time (the caller exits 75
 * with its place kept, like any heavy wait).
 */
/** Browser slots no live process holds right now (a peek: nothing is taken). */
export function browserSlotsFree(dir: string): number {
  return BROWSER_SLOTS - liveHolders(browserSlotPaths(dir));
}

export async function acquireBrowserSlot(opts: { slotDir: string; waitMs: number; pollMs?: number; now?: () => number }): Promise<(() => void) | null> {
  const now = opts.now ?? Date.now;
  const deadline = now() + Math.max(0, opts.waitMs);
  for (;;) {
    for (const slot of browserSlotPaths(opts.slotDir)) {
      if (acquireFileLock(slot, now(), HEAVY_LOCK_STALE_MS, { verifyPidLiveness: true })) return () => { releaseFileLock(slot); };
    }
    if (now() >= deadline) return null;
    await new Promise((r) => { setTimeout(r, opts.pollMs ?? 500); });
  }
}
