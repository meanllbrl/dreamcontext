import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heavyLockPath, heavyRepoDir } from './builder-tools.js';
import { fastQueueDir, heavyQueueDir, heavySlotQueueDir } from './heavy-acquire.js';
import { HEAVY_CANCELLED_EXIT, checkoutId, dropTickets, type Ticket } from './heavy-queue.js';

export { HEAVY_CANCELLED_EXIT };

/**
 * Every heavy step of a repo that is waiting or running, by id, and the one way to stop one:
 * `builder heavy --cancel <id|mine>`. Before it (2026-12-13) a child that had to give up a check
 * killed its processes by hand, and a killed waiter left its place parked in the line for 15 min.
 *
 * A job is a file in the repo's `dc-checks` folder (every worktree of one repo shares it, so the
 * Super can stop a child's job by its id): a detached runner's (`--detach`, kept after it ends so
 * `--wait` reads its exit) and a foreground `builder heavy` or `builder test` call's (dropped when
 * it ends). Cancelling stops the job's whole process tree (SIGTERM, then SIGKILL after a grace),
 * so its machine slot and checkout lock are free (their holder is dead), and drops its place in
 * every line.
 */

export const checksDir = (cwd: string): string => join(heavyRepoDir(cwd), 'dc-checks');
export const CHECK_ID = /^h[0-9a-z]{6,24}$/;
export const newCheckId = (): string => `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** How long a cancelled job gets to end on SIGTERM before what is left of its tree is killed. */
export const CANCEL_GRACE_MS = 5_000;

export interface CheckState {
  id: string;
  pid: number;
  state: 'started' | 'done';
  command: string;
  log: string;
  at: string;
  exit?: number;
  /** Its checkout's heavy lock: the checkout it came from, and where its own line is. */
  lock?: string;
  /** Its place in the lines (`jobKey`): dropped on a cancel. */
  ticket?: string;
  /** What it is, in the queue's own words (`safeLabel`): never the command. */
  label?: string;
  /** A foreground call: its file goes when it ends. */
  foreground?: boolean;
  /** A cancel is under way: written BEFORE the job is signalled, so the job itself, and a `--wait` on
   *  it, read its end as cancelled (exit {@link HEAVY_CANCELLED_EXIT}), never as a red or a death. */
  cancelRequested?: boolean;
  cancelled?: boolean;
}

export function writeCheckState(cwd: string, s: CheckState): void {
  try {
    mkdirSync(checksDir(cwd), { recursive: true });
    const p = join(checksDir(cwd), `${s.id}.json`);
    writeFileSync(`${p}.${process.pid}.tmp`, `${JSON.stringify(s)}\n`);
    renameSync(`${p}.${process.pid}.tmp`, p);
  } catch { /* the caller reads a missing state as "not started" */ }
}

export function readCheckState(cwd: string, id: string): CheckState | null {
  try {
    const s = JSON.parse(readFileSync(join(checksDir(cwd), `${id}.json`), 'utf-8')) as CheckState;
    return s?.id === id && Number.isInteger(s.pid) ? s : null;
  } catch { return null; }
}

export function dropCheckState(cwd: string, id: string): void {
  try { rmSync(join(checksDir(cwd), `${id}.json`), { force: true }); } catch { /* gone */ }
}

/** Has a cancel been asked for this job? Read by the job when a signal ends it. */
export function isCancelRequested(cwd: string, id: string): boolean {
  const s = readCheckState(cwd, id);
  return s?.cancelRequested === true || s?.cancelled === true;
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException)?.code === 'EPERM'; } };

/**
 * A foreground job's record for as long as `run` lasts: what makes it listable and cancellable.
 * A process killed outright leaves its file behind; a dead pid reads as ended ({@link liveJobs}).
 */
export async function asForegroundJob<T>(cwd: string, job: { command: string; ticket: string; label: string }, run: (cancelled: () => boolean) => Promise<T>): Promise<T> {
  const id = newCheckId();
  writeCheckState(cwd, { id, pid: process.pid, state: 'started', command: job.command, log: '', at: new Date().toISOString(), lock: heavyLockPath(cwd), ticket: job.ticket, label: job.label, foreground: true });
  try { return await run(() => isCancelRequested(cwd, id)); } finally { dropCheckState(cwd, id); }
}

/** The repo's jobs that are waiting or running now (a started record with a live pid), oldest first. */
export function liveJobs(cwd: string, isAlive: (pid: number) => boolean = alive): CheckState[] {
  let names: string[];
  try { names = readdirSync(checksDir(cwd)); } catch { return []; }
  const out: CheckState[] = [];
  for (const n of names) {
    const m = /^(h[0-9a-z]{6,24})\.json$/.exec(n);
    if (!m) continue;
    const s = readCheckState(cwd, m[1]);
    if (!s || s.state !== 'started') continue;
    if (isAlive(s.pid)) { out.push(s); continue; }
    // A foreground call killed outright: nothing else will drop its file.
    if (s.foreground) dropCheckState(cwd, s.id);
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Every pid in the tree under `root`, root first, from a `ps -A -o pid=,ppid=,…` table. Read
 * BEFORE the root is signalled: once it dies its children are re-parented and the tree is lost.
 */
export function processTree(psText: string, root: number): number[] {
  const kids = new Map<number, number[]>();
  for (const line of psText.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s/.exec(line);
    if (!m) continue;
    const [pid, ppid] = [Number(m[1]), Number(m[2])];
    kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const out: number[] = [];
  const todo = [root];
  while (todo.length > 0) {
    const p = todo.shift()!;
    if (out.includes(p)) continue;
    out.push(p);
    todo.push(...(kids.get(p) ?? []));
  }
  return out;
}

/** Is `pid` still a dreamcontext `builder` process? A recycled pid is never signalled. */
function isBuilderProcess(psText: string, pid: number): boolean {
  const row = psText.split('\n').find((l) => new RegExp(`^\\s*${pid}\\s`).test(l));
  return row !== undefined && /\bbuilder\s+(?:heavy|test)\b/.test(row);
}

export interface CancelDeps {
  /** `ps -A -o pid=,ppid=,etime=,command=`. */
  ps: () => string;
  /** The machine's slot folder: its lines hold the job's places. */
  slotDir: string;
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  alive?: (pid: number) => boolean;
  sleep?: (ms: number) => Promise<void>;
  graceMs?: number;
  now?: () => number;
}

export interface CancelResult {
  /** The jobs stopped: their id, label and how many processes their tree had. */
  stopped: Array<{ id: string; label: string; processes: number }>;
  /** Places dropped that had no live waiter (parked), beyond the stopped jobs' own. */
  parked: Ticket[];
  /** Why nothing could be done, when the target is wrong. */
  error?: string;
}

/**
 * Stop a job by its id, or every job of this checkout (`mine`): its process tree, then its
 * places in every line. A job of another checkout of the same repo is stopped by its id only.
 */
export async function cancelHeavy(cwd: string, target: string, d: CancelDeps): Promise<CancelResult> {
  const kill = d.kill ?? ((pid, sig) => { process.kill(pid, sig); });
  const isAlive = d.alive ?? alive;
  const sleep = d.sleep ?? ((ms) => new Promise<void>((r) => { setTimeout(r, ms); }));
  const now = d.now ?? Date.now;
  const lock = heavyLockPath(cwd);
  const mine = checkoutId(lock);
  let jobs: CheckState[];
  if (target === 'mine') {
    jobs = liveJobs(cwd, isAlive).filter((s) => s.lock !== undefined && checkoutId(s.lock) === mine);
  } else {
    if (!CHECK_ID.test(target)) return { stopped: [], parked: [], error: `"${target}" is not a job id (h…, from "builder queue"), nor "mine"` };
    const s = readCheckState(cwd, target);
    if (!s) return { stopped: [], parked: [], error: `no job ${target} in this repo` };
    if (s.state === 'done' || !isAlive(s.pid)) return { stopped: [], parked: [], error: `job ${target} already ended${s.exit !== undefined ? ` (exit ${s.exit})` : ''}` };
    jobs = [s];
  }
  const table = d.ps();
  const trees = jobs.map((s) => (isBuilderProcess(table, s.pid) ? processTree(table, s.pid) : []));
  // A live pid that is no longer a builder process (recycled): the job ended long ago without its
  // record. Nothing is signalled; the record is closed so it is not listed again.
  jobs.forEach((s, i) => {
    if (trees[i].length > 0) return;
    if (s.foreground) dropCheckState(cwd, s.id);
    else writeCheckState(cwd, { ...s, state: 'done', exit: s.exit ?? HEAVY_CANCELLED_EXIT, cancelled: true });
  });
  if (target !== 'mine' && trees[0].length === 0) return { stopped: [], parked: [], error: `job ${target} already ended (its pid now belongs to another process)` };
  // The mark first: the job reads it when the signal lands, and ends as cancelled, not red.
  jobs.forEach((s, i) => {
    if (trees[i].length === 0) return;
    const cur = readCheckState(cwd, s.id) ?? s;
    if (cur.state === 'started') writeCheckState(cwd, { ...cur, cancelRequested: true });
  });
  jobs.forEach((s, i) => { if (trees[i].length > 0) { try { kill(s.pid, 'SIGTERM'); } catch { /* gone */ } } });
  // Each job ends its own check on SIGTERM (its group, its records, its slot); what is left after the grace is killed.
  const all = trees.flat();
  const until = now() + (d.graceMs ?? CANCEL_GRACE_MS);
  while (all.some(isAlive) && now() < until) await sleep(200);
  for (const pid of all) { if (isAlive(pid)) { try { kill(pid, 'SIGKILL'); } catch { /* gone */ } } }
  const stopped: CancelResult['stopped'] = [];
  jobs.forEach((s, i) => {
    if (trees[i].length === 0) return;
    if (s.foreground) dropCheckState(cwd, s.id);
    else if (readCheckState(cwd, s.id)?.exit !== 0) writeCheckState(cwd, { ...s, state: 'done', exit: HEAVY_CANCELLED_EXIT, cancelled: true }); // one that ended green first keeps its green
    stopped.push({ id: s.id, label: s.label ?? 'a check', processes: trees[i].length });
  });
  // The places go only now: a waiter killed in line parks its ticket on the way out.
  const keys = new Set(jobs.map((s) => s.ticket).filter((k): k is string => k !== undefined));
  const dirs = [...new Set([lock, ...jobs.map((s) => s.lock).filter((l): l is string => l !== undefined)])].map(heavyQueueDir);
  dirs.push(heavySlotQueueDir(d.slotDir), fastQueueDir(d.slotDir));
  const dropped = dropTickets(dirs, (t) => keys.has(t.key) || (target === 'mine' && t.checkout === mine && (t.parked === true || !isAlive(t.pid))), now());
  return { stopped, parked: dropped.filter((t) => !keys.has(t.key)) };
}
