import { promises as fsp } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLinkedRepoRegistry } from '../linked-repos.js';
import { diskUsage, oldTestTmp } from './disk-leftovers.js';
import { applyBranchPrune, planBranchPrune } from './branch-prune.js';
import type { BranchPruneResult } from './branch-prune.js';
import { applySweep, machineGuards, planSweep, readSuperRecords, runningUses } from './worktree-sweep.js';
import type { SweepPlan, SweepResult } from './worktree-sweep.js';
import { superWorktreeRoot } from './store.js';

/**
 * Leftovers clean themselves (owner, 2026-12-20, the disk full for the third time: "bunu
 * dreamcontext best practice haline getir"). The machine round, with no button and no question:
 *
 *  1. the full `super clean` sweep, applied (worktree-sweep.ts): ended children's and stale
 *     worktrees, git-ignored build output of idle ones, our test temp and run scratch;
 *  2. old branches (branch-prune.ts): home ones deleted, unmerged old ones bundled then deleted.
 *
 * It runs every {@link AUTO_CLEAN_EVERY_MS} while a server is up, and at once (at most every
 * {@link LOW_RECHECK_MS}) when free space falls under {@link LOW_FREE_BYTES}. One round per Mac at
 * a time (a lock folder), whichever server holds it. What went is one line in
 * `~/.dreamcontext/logs/auto-clean.log` and in `~/.dreamcontext/auto-clean.json` (`super state`
 * machine reads it). Every guard of the sweep holds: in use, live or asking child, uncommitted
 * changes, commits on no other ref, the global CLI's target.
 */

const MIN = 60_000;
export const AUTO_CLEAN_EVERY_MS = 60 * MIN;
/** Under this much free space a round runs now. */
export const LOW_FREE_BYTES = 20 * 1024 ** 3;
/** Low space re-runs at most this often (a round that freed nothing must not loop). */
export const LOW_RECHECK_MS = 10 * MIN;
/** The server looks this often whether a round is due. */
export const AUTO_CLEAN_TICK_MS = 5 * MIN;
/** A lock older than this is a crashed round's. */
const LOCK_STALE_MS = 3 * 60 * MIN;
/** Run scratch older than this is a leftover (a running measurement's is younger, or in use). */
export const SCRATCH_MIN_AGE_MS = 24 * 60 * MIN;

/** THE known root for measurement, benchmark, eval and verify scratch (scripts/lib/scratch.mjs). */
export const RUN_SCRATCH_DIR = 'dreamcontext-runs';
export const runScratchRoot = (tmp: string = tmpdir()): string => join(tmp, RUN_SCRATCH_DIR);

const statePath = (home: string) => join(home, '.dreamcontext', 'auto-clean.json');
const logPath = (home: string) => join(home, '.dreamcontext', 'logs', 'auto-clean.log');
const lockPath = (home: string) => join(home, '.dreamcontext', 'auto-clean.lock');

export interface AutoCleanRecord {
  at: number;
  trigger: 'hourly' | 'low-space' | 'manual';
  line: string;
  bytesFreed: number;
  freeBefore: number | null;
  freeAfter: number | null;
  /** The round threw; `line` says why. */
  failed?: boolean;
}

async function dirsOlderThan(dir: string, age: number, now: number): Promise<string[]> {
  let names: string[];
  try {
    const st = await fsp.lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return [];
    names = await fsp.readdir(dir);
  } catch { return []; }
  const out: string[] = [];
  for (const n of names) {
    const p = join(dir, n);
    try {
      const st = await fsp.lstat(p);
      if (st.isSymbolicLink()) continue;
      if (now - st.mtimeMs >= age) out.push(p);
    } catch { /* raced */ }
  }
  return out;
}

/**
 * Run scratch left behind, older than a day: the known root's runs, and the memory bench's
 * `scratch/` and `clones/` (its keep note names them safe: rebuilt per run). Never the bench's
 * frozen data itself.
 */
export async function oldRunScratch(home: string = homedir(), tmp: string = tmpdir(), now = Date.now()): Promise<string[]> {
  const out = await dirsOlderThan(runScratchRoot(tmp), SCRATCH_MIN_AGE_MS, now);
  const frozen = join(home, '.dreamcontext', 'eval-frozen');
  let epochs: string[] = [];
  try { epochs = await fsp.readdir(frozen); } catch { /* none */ }
  for (const e of epochs) {
    try { const st = await fsp.lstat(join(frozen, e)); if (st.isSymbolicLink() || !st.isDirectory()) continue; } catch { continue; }
    for (const sub of ['scratch', 'clones']) out.push(...await dirsOlderThan(join(frozen, e, sub), SCRATCH_MIN_AGE_MS, now));
  }
  return out;
}

/** Branch → why a live or asking child still needs it (every vault's records). */
export function heldBranches(records: ReturnType<typeof readSuperRecords>['records'], live: ReadonlyMap<string, string> = new Map()): Map<string, string> {
  const held = new Map<string, string>();
  for (const { vault, state } of records) {
    const st = state as { children?: Record<string, { branch?: unknown; lastBranch?: unknown; movedTo?: unknown; endedAt?: unknown }>; queue?: Array<{ sessionId?: unknown; state?: unknown }> };
    const open = new Set((st.queue ?? []).filter((q) => q && q.state !== 'done' && typeof q.sessionId === 'string').map((q) => q.sessionId as string));
    for (const [sid, ch] of Object.entries(st.children ?? {})) {
      if (!ch) continue;
      const why = typeof ch.endedAt !== 'number' ? `child ${sid} of ${vault} is not ended` : open.has(sid) ? `child ${sid} of ${vault} has an open question` : live.has(sid) ? live.get(sid)! : null;
      if (!why) continue;
      for (const b of [ch.branch, ch.lastBranch, ch.movedTo]) if (typeof b === 'string' && b) held.set(b, why);
    }
  }
  return held;
}

export async function freeBytes(path: string): Promise<number | null> {
  try { const s = await fsp.statfs(path); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;

export function autoCleanLine(s: SweepResult, plan: SweepPlan, b: BranchPruneResult | null, scratchFolders = 0): string {
  const gone = new Set(s.removed);
  const removedWt = plan.items.filter((i) => i.category !== 'build-output' && i.category !== 'test-tmp' && gone.has(i.path)).length;
  const stripped = plan.items.filter((i) => i.category === 'build-output' && gone.has(i.path)).length;
  const tmpCount = plan.items.filter((i) => i.category === 'test-tmp').reduce((n, i) => n + (i.remove ?? []).filter((p) => gone.has(p)).length, 0) + scratchFolders;
  const parts = [`${gb(s.bytesFreed)} freed`, `${removedWt} worktrees removed`, `${stripped} build outputs stripped`, `${tmpCount} temp folders`];
  if (b) parts.push(`${b.deleted.length} branches deleted (${b.backedUp.length} bundled first)`);
  const failed = s.failed.length + (b?.failed.length ?? 0);
  if (failed) parts.push(`${failed} kept on recheck`);
  return parts.join(', ');
}

export interface AutoCleanDeps {
  home?: string;
  tmp?: string;
  /** The vault whose Super record the sweep writes child removals into (any registered vault). */
  contextRoot: string;
  /** Worktree → why a chat this server runs holds it. */
  liveWorktrees?: ReadonlyMap<string, string>;
  /** Child session → why it runs right now (its branch is held). */
  liveChildren?: ReadonlyMap<string, string>;
  installedSha?: string | null;
  trigger?: AutoCleanRecord['trigger'];
  now?: number;
}

/** One machine round: sweep applied, branches pruned, the line recorded. Never throws. */
export async function autoCleanRound(o: AutoCleanDeps): Promise<AutoCleanRecord | null> {
  const home = o.home ?? homedir();
  const tmp = o.tmp ?? tmpdir();
  const wtRoot = superWorktreeRoot(home);
  try {
    const freeBefore = await freeBytes(home);
    const take = () => machineGuards(wtRoot, o.contextRoot, home, o.liveWorktrees ?? new Map());
    const { guards, warnings, root } = await take();
    const plan = await planSweep({ root, guards, testTmp: await oldTestTmp(tmp, o.now), warnings, now: o.now });
    const sweep = await applySweep(plan, (await take()).guards, { contextRoot: o.contextRoot, home, now: o.now });
    // Run scratch: listed and checked against running processes right before it goes (review r1).
    const scratchGone = await removeIdleScratch(home, tmp, o.now);
    sweep.bytesFreed += scratchGone.bytes;
    // Branches: every linked repo of this Mac, and every repo a swept worktree belonged to.
    const repos = new Set<string>(Object.values(readLinkedRepoRegistry(home)));
    for (const i of plan.items) if (i.repo) repos.add(i.repo);
    const { records, unsure } = readSuperRecords(o.contextRoot, home);
    let branches: BranchPruneResult | null = null;
    if (!unsure) {
      const bplan = await planBranchPrune({ repos: [...repos], held: heldBranches(records, o.liveChildren), now: o.now, installedSha: o.installedSha });
      branches = await applyBranchPrune(bplan, { home, now: o.now });
    }
    const freeAfter = await freeBytes(home);
    const rec: AutoCleanRecord = {
      at: o.now ?? Date.now(), trigger: o.trigger ?? 'manual', line: autoCleanLine(sweep, plan, branches, scratchGone.removed.length),
      bytesFreed: sweep.bytesFreed, freeBefore, freeAfter,
    };
    await writeRecord(home, rec);
    return rec;
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    console.warn(`[super] auto-clean failed: ${message}`);
    // Recorded too, so the next try waits its turn instead of re-running every tick.
    const rec: AutoCleanRecord = { at: o.now ?? Date.now(), trigger: o.trigger ?? 'manual', line: `failed: ${message.slice(0, 300)}`, bytesFreed: 0, freeBefore: null, freeAfter: null, failed: true };
    await writeRecord(home, rec).catch(() => undefined);
    return rec;
  }
}

/** Real spelling of a path (lsof reports real paths: /private/var vs /var on macOS). */
const realOf = async (p: string) => fsp.realpath(p).catch(() => p);

/**
 * Remove idle run scratch, each folder checked against the running processes right before it goes
 * (both sides in their real spelling). A listing that fails removes nothing.
 */
export async function removeIdleScratch(home: string, tmp: string, now?: number): Promise<{ removed: string[]; bytes: number }> {
  const candidates = await oldRunScratch(home, tmp, now);
  if (!candidates.length) return { removed: [], bytes: 0 };
  const roots = [tmp, join(home, '.dreamcontext', 'eval-frozen')];
  const lists = await Promise.all(roots.map(async (r) => runningUses(r, await realOf(r)).catch(() => ({ inUse: null, commands: [] as string[] }))));
  if (lists.some((l) => l.inUse === null)) return { removed: [], bytes: 0 };
  const inUse = lists.flatMap((l) => l.inUse ?? []);
  const cmds = lists.flatMap((l) => l.commands);
  const sizes = await diskUsage(candidates, 600_000);
  const removed: string[] = [];
  let bytes = 0;
  for (const p of candidates) {
    const real = await realOf(p);
    const used = (q: string) => inUse.some((u) => u === q || u.startsWith(q + '/')) || cmds.some((c) => c.includes(q));
    if (used(real) || used(p)) continue;
    // Still idle right now (a run that reused the folder touched it since the listing).
    try { const st = await fsp.lstat(p); if (st.isSymbolicLink() || (now ?? Date.now()) - st.mtimeMs < SCRATCH_MIN_AGE_MS) continue; } catch { continue; }
    await fsp.rm(p, { recursive: true, force: true });
    removed.push(p);
    bytes += sizes.get(p) ?? 0;
  }
  return { removed, bytes };
}

async function writeRecord(home: string, rec: AutoCleanRecord): Promise<void> {
  await fsp.mkdir(join(home, '.dreamcontext', 'logs'), { recursive: true });
  const free = rec.freeAfter === null ? '' : `, ${gb(rec.freeAfter)} free now`;
  await fsp.appendFile(logPath(home), `${new Date(rec.at).toISOString()} ${rec.trigger}: ${rec.line}${free}\n`);
  const tmpFile = `${statePath(home)}.${process.pid}.tmp`;
  await fsp.writeFile(tmpFile, JSON.stringify(rec, null, 2) + '\n');
  await fsp.rename(tmpFile, statePath(home));
}

/** The last round on this Mac (any server, any process), for `super state` machine. */
export async function lastAutoClean(home: string = homedir()): Promise<AutoCleanRecord | null> {
  try {
    const r = JSON.parse(await fsp.readFile(statePath(home), 'utf-8')) as AutoCleanRecord;
    return typeof r?.at === 'number' && typeof r.line === 'string' ? r : null;
  } catch { return null; }
}

/** Low space runs again early only when it can help: the last round freed this much, or free
 *  space fell this much since it (review r1: a round that frees nothing must not loop). */
export const LOW_HELP_BYTES = 1024 ** 3;

/** Is a round due? Pure. */
export function autoCleanDue(last: Pick<AutoCleanRecord, 'at' | 'bytesFreed' | 'freeAfter' | 'failed'> | null, free: number | null, now: number): AutoCleanRecord['trigger'] | null {
  const since = last === null ? Infinity : now - last.at;
  if (since >= AUTO_CLEAN_EVERY_MS) return 'hourly';
  // A round that failed waits for the hourly one, low space or not (no retry loop).
  if (free !== null && free < LOW_FREE_BYTES && since >= LOW_RECHECK_MS && !last?.failed) {
    const helped = !last || last.bytesFreed >= LOW_HELP_BYTES || last.freeAfter === null || free < last.freeAfter - LOW_HELP_BYTES;
    if (helped) return 'low-space';
  }
  return null;
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; } };

/** The one-round-per-Mac lock: a folder made atomically, holding its owner's pid. One whose owner
 *  is gone, or older than {@link LOCK_STALE_MS}, is a crashed round's and is taken over. */
async function takeLock(home: string, now: number): Promise<boolean> {
  const p = lockPath(home);
  const mine = async () => { await fsp.writeFile(join(p, 'pid'), String(process.pid)).catch(() => undefined); return true; };
  try { await fsp.mkdir(p); return mine(); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return false;
  }
  try {
    const st = await fsp.stat(p);
    const pid = Number((await fsp.readFile(join(p, 'pid'), 'utf-8').catch(() => '')).trim());
    const gone = Number.isInteger(pid) && pid > 0 && !alive(pid);
    if (!gone && now - st.mtimeMs < LOCK_STALE_MS) return false;
    await fsp.rm(p, { recursive: true, force: true });
    await fsp.mkdir(p);
    return mine();
  } catch { return false; }
}

let running = false;

/** One round under the one-per-Mac lock. 'busy': a round runs here or in another process. */
export async function lockedRound(o: AutoCleanDeps): Promise<AutoCleanRecord | null | 'busy'> {
  if (running) return 'busy';
  const home = o.home ?? homedir();
  running = true;
  if (!(await takeLock(home, o.now ?? Date.now()))) { running = false; return 'busy'; }
  try {
    const rec = await autoCleanRound(o);
    if (rec) console.log(`[super] auto-clean (${o.trigger ?? 'manual'}): ${rec.line}`);
    return rec;
  } finally {
    await fsp.rm(lockPath(home), { recursive: true, force: true }).catch(() => undefined);
    running = false;
  }
}

/** Run a round when one is due; skipped while one runs here or in another process. */
export async function maybeAutoClean(o: Omit<AutoCleanDeps, 'trigger' | 'contextRoot'> & { contextRoot: () => string | null | Promise<string | null> }): Promise<AutoCleanRecord | null> {
  if (running) return null;
  const home = o.home ?? homedir();
  const now = o.now ?? Date.now();
  const last = await lastAutoClean(home);
  const trigger = autoCleanDue(last, await freeBytes(home), now);
  if (!trigger) return null;
  const contextRoot = await o.contextRoot();
  if (!contextRoot) return null;
  const r = await lockedRound({ ...o, contextRoot, trigger });
  return r === 'busy' ? null : r;
}

// ─── `super clean` as a background job ──────────────────────────────────────────

/**
 * Field 2026-12-20: the dry run over 93 worktrees (58 GB) outlived the request and the app hung up
 * on the CLI (socket hang up), twice. So `super clean` only STARTS the job and answers at once; the
 * job writes its result to {@link cleanJobPath}, which `super clean --result` reads locally (any
 * session, no server, no Super gate).
 */
export const cleanJobPath = (home: string = homedir()): string => join(home, '.dreamcontext', 'super-clean.json');

export interface CleanJobFile {
  state: 'running' | 'done' | 'failed' | 'interrupted';
  apply: boolean;
  pid?: number;
  startedAt: number;
  finishedAt?: number;
  result?: unknown;
  error?: string;
}

let cleanJob: Promise<void> | null = null;

async function writeJob(home: string, j: CleanJobFile): Promise<void> {
  await fsp.mkdir(join(home, '.dreamcontext'), { recursive: true });
  const t = `${cleanJobPath(home)}.${process.pid}.tmp`;
  await fsp.writeFile(t, JSON.stringify(j, null, 2) + '\n');
  await fsp.rename(t, cleanJobPath(home));
}

/** Start the job unless one runs in this process; never awaited by the caller. */
export async function startCleanJob(o: { apply: boolean; run: () => Promise<unknown>; home?: string; now?: number }): Promise<{ started: boolean; file: string }> {
  const home = o.home ?? homedir();
  const file = cleanJobPath(home);
  if (cleanJob) return { started: false, file };
  const startedAt = o.now ?? Date.now();
  // Taken synchronously: a second call while this one writes finds it (review r1).
  let release!: () => void;
  cleanJob = new Promise<void>((r) => { release = r; });
  try {
    await writeJob(home, { state: 'running', apply: o.apply, startedAt, pid: process.pid });
  } catch (err) { cleanJob = null; release(); throw err; }
  void (async () => {
    try {
      const result = await o.run();
      await writeJob(home, { state: 'done', apply: o.apply, startedAt, finishedAt: Date.now(), result });
    } catch (err) {
      await writeJob(home, { state: 'failed', apply: o.apply, startedAt, finishedAt: Date.now(), error: (err as Error)?.message ?? String(err) }).catch(() => undefined);
    }
  })().finally(() => { cleanJob = null; release(); });
  return { started: true, file };
}

/** Tests only: wait for the running job. */
export async function _cleanJobSettled(): Promise<void> { await cleanJob; }

export async function readCleanJob(home: string = homedir()): Promise<CleanJobFile | null> {
  let j: CleanJobFile;
  try { j = JSON.parse(await fsp.readFile(cleanJobPath(home), 'utf-8')) as CleanJobFile; } catch { return null; }
  // A job whose server died mid-run never finishes: said, not shown as running forever.
  if (j.state === 'running' && typeof j.pid === 'number' && !alive(j.pid)) return { ...j, state: 'interrupted' };
  return j;
}

let timer: ReturnType<typeof setInterval> | null = null;

/**
 * The automatic rounds are OFF by default (stable cut 2026-12-21: they delete branches and their
 * first round and before/after disk measure have not run yet); `DREAMCONTEXT_AUTO_CLEAN=on` (or `1`)
 * turns them on. `super clean` by hand is unaffected.
 */
export function autoCleanOn(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.DREAMCONTEXT_AUTO_CLEAN;
  return v === '1' || v === 'on';
}

/** The server's clock: looks every {@link AUTO_CLEAN_TICK_MS}, unref'd; nothing while {@link autoCleanOn} is false. */
export function startAutoClean(o: Parameters<typeof maybeAutoClean>[0] | (() => Parameters<typeof maybeAutoClean>[0]), env: NodeJS.ProcessEnv = process.env): void {
  if (timer || !autoCleanOn(env)) return;
  const tick = () => { void maybeAutoClean(typeof o === 'function' ? o() : o).catch(() => undefined); };
  timer = setInterval(tick, AUTO_CLEAN_TICK_MS);
  timer.unref?.();
  // The first look a minute after start: the start-up janitor round goes first.
  setTimeout(tick, MIN).unref?.();
}

/** Tests only. */
export function _stopAutoClean(): void { if (timer) clearInterval(timer); timer = null; running = false; }
