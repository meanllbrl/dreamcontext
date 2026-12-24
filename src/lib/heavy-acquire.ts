import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FAST_SLOTS,
  HEAT_RECHECK_MS,
  HEAVY_DEFAULT_WAIT_S,
  acquireFastSlot,
  acquireHeavy,
  LIMIT_WHYS,
  fastSlotPaths,
  fastSlotsHeld,
  heavySlotPaths,
  heavySlotsHeld,
  isHardStop,
  runningByProject,
  limitOfReading,
  machineStepLimit,
  stepsHeld,
  type HeavyHold,
  type LimitReading,
  type LimitWhy,
} from './builder-tools.js';
import { lightStepsAllowed, readHeavyLimit } from './heat.js';
import type { WaitParts } from './run-ledger.js';
import { HEAVY_CANCELLED_EXIT, QUEUE_KEEP_MS, QueuePlace, checkoutId, fastSlotLimit, ordered, projectId, readTickets, ticketRow, type QueueLine } from './heavy-queue.js';

/**
 * The heavy lock as `builder heavy` and `builder test` take it, with the one message both print
 * when nothing ran: the limit and its cause (`./heat.ts`: heat, memory, load), the
 * machine's slots, or this checkout's lock, whichever the wait actually ran out on.
 */

/** Wait while very hot and no --max-wait was given: a wait plus a slowed run stays under the
 *  Bash tool's 600 s cap. */
export const HEAVY_HOT_WAIT_S = 100;

export interface HeavyAcquireOpts {
  cwd: string;
  lockPath: string;
  slotDir: string;
  /** Seconds the caller asked for (`--max-wait`); undefined = the default for the heat. */
  maxWaitS?: number;
  /** The machine's heavy-step limit right now (tests inject it): a bare number, or a reading with its cause. */
  heavyLimit?: () => Promise<number | LimitReading>;
  ps: () => string;
  /** This check's place in line. Absent: no queue, the lock is raced as it always was. */
  job?: {
    key: string; size: number; label: string; line: QueueLine; shared?: boolean;
    /** False while the step cannot run now (its browser slot is busy): it then holds no one back. */ ready?: () => boolean;
    /** Its project and checkout (default: read from `cwd` and `lockPath`): the fair turn's unit, and what a cancel finds. */
    project?: string; checkout?: string;
  };
  /** A line for the waiter, printed as it starts waiting and every {@link WAIT_NOTE_MS}. */
  note?: (line: string) => void;
  /** With a bare-number reader only: may light steps go on although the limit is 1 (no hard stop)? Tests inject it. */
  lightOk?: () => Promise<boolean>;
  /** Was this job cancelled (`builder heavy --cancel`)? A signal in line then ends it with {@link HEAVY_CANCELLED_EXIT}. */
  cancelled?: () => boolean;
}

export const WAIT_NOTE_MS = 60_000;

export const heavyQueueDir = (lockPath: string): string => `${lockPath}.queue`;
export const fastQueueDir = (slotDir: string): string => join(slotDir, 'fast-queue');
/**
 * The machine's heavy-slot line. Each checkout has its own lock, so the waiters for a slot are
 * many checkouts (worktrees of one repo included): without a line the slot went to whoever polled
 * first, and smaller-first, the kept place and the age rule were lost across worktrees. A check
 * enters it only once it holds its checkout's lock, so a busy worktree never blocks the line.
 */
export const heavySlotQueueDir = (slotDir: string): string => join(slotDir, 'heavy-queue');

export interface HeavyAcquired {
  held: HeavyHold | null;
  /** The line it really went through: a fast job falls back to heavy while the Mac is very hot. */
  line?: QueueLine;
  /** Seconds it waited for (held) or gave up after (null). */
  waitS: number;
  /** Why nothing ran, when `held` is null. */
  busy: string | null;
  /** Where the wait went, for the ledger (`waitWhy`). */
  waits?: WaitParts;
}

/** One limit reading as the line uses it: the limit, its cause when the reader names one, and whether it is a hard stop. */
interface Reading { limit: number; why?: LimitWhy; hardStop: boolean }

/**
 * Read the limit once. A reading with a cause decides the hard stop itself (one reading, never a
 * second probe that could disagree); a bare number at 1 asks `lightOk`. A thrown read falls back
 * to the machine's static room with no cause: never "calm" on a guess.
 */
async function readOnce(o: HeavyAcquireOpts): Promise<Reading> {
  let raw: unknown;
  try { raw = await (o.heavyLimit ?? readHeavyLimit)(); } catch { return { limit: machineStepLimit(), hardStop: false }; }
  const limit = limitOfReading(raw);
  const named = raw !== null && typeof raw === 'object' ? (raw as { why?: unknown }).why : undefined;
  const why = (LIMIT_WHYS as readonly unknown[]).includes(named) ? named as LimitWhy : undefined;
  if (why) return { limit, why, hardStop: limit <= 1 && isHardStop(why) };
  let light = false;
  if (limit <= 1) { try { light = await (o.lightOk ?? lightStepsAllowed)(); } catch { light = false; } }
  return { limit, hardStop: limit <= 1 && !light };
}

/** The limit fields of a ledger row, from one reading. */
function limitParts(r: Reading): Pick<WaitParts, 'limit' | 'limitWhy'> {
  return r.why ? { limit: r.limit, limitWhy: r.why } : { limit: r.limit };
}

export async function acquireHeavyReporting(opts: HeavyAcquireOpts): Promise<HeavyAcquired> {
  // Every ticket and slot names its project (the fair turn across projects) and its checkout (a cancel).
  const o: HeavyAcquireOpts = opts.job
    ? { ...opts, job: { ...opts.job, project: opts.job.project ?? projectId(opts.cwd), checkout: opts.job.checkout ?? checkoutId(opts.lockPath) } }
    : opts;
  const first = await readOnce(o);
  const waitS = o.maxWaitS ?? (first.limit === 1 ? HEAVY_HOT_WAIT_S : HEAVY_DEFAULT_WAIT_S);
  const started = Date.now();
  let fastMs = 0;
  let fellBack = false;
  // Outside a hard stop a light step has its own budget: the fast line, against fast holders only.
  if (o.job?.line === 'fast' && !first.hardStop) {
    const r = await tryFast(o, o.job, first, waitS);
    fastMs = Date.now() - started;
    if (!r.hot) return { held: r.held, line: 'fast', waitS, busy: r.busy, waits: { lockMs: 0, slotFullMs: 0, slotLineMs: 0, ...limitParts(r.reading), fastMs } };
    fellBack = true; // a hard stop came while it waited: whatever was read before is out of date
  }
  const queued = Date.now();
  const shared = o.job?.shared === true;
  const place = o.job && !shared ? QueuePlace.enter(heavyQueueDir(o.lockPath), o.job, Date.now()) : null;
  const meta = o.job?.project ? { project: o.job.project } : undefined;
  const tell = waitNotes(o, place, o.lockPath, 'heavy');
  let entry: Reading | null = fellBack ? null : first; // after a fall-back the limit is read afresh
  let cur: Reading = first;
  let repoLocked = false;
  let slotPlace: QueuePlace | null = null;
  let slotNotes: (now: number) => void = () => {};
  const waits: WaitParts = { lockMs: 0, slotFullMs: 0, slotLineMs: 0, ...limitParts(first), fastMs };
  let tick = queued;
  const undoPark = parkOnSignal(() => { place?.park(Date.now()); (slotPlace as QueuePlace | null)?.park(Date.now()); }, cancelExit(o));
  const held = await acquireHeavy(o.cwd, {
    waitMs: Math.max(0, waitS * 1000 - (Date.now() - started)),
    slotDir: o.slotDir,
    repoLock: o.lockPath,
    // The entry reading is the one just taken; later rechecks read afresh. The limit, its cause and
    // the hard stop always come from one reading.
    limit: async () => {
      if (entry !== null) { cur = entry; entry = null; } else cur = await readOnce(o);
      return cur.limit;
    },
    noRepoLock: shared,
    meta,
    onLimit: () => { waits.limit = cur.limit; if (cur.why) waits.limitWhy = cur.why; else delete waits.limitWhy; },
    // Outside a hard stop the light line runs on its own budget: a heavy step is not held back by
    // light ones. At a hard stop the whole machine is one budget (owner, 2026-11-29).
    held: () => (cur.hardStop ? stepsHeld(o.slotDir) : heavySlotsHeld(o.slotDir)),
    onRepoLock: () => {
      repoLocked = true;
      tick = Date.now();
      waits.lockMs = tick - queued;
      if (o.job) {
        slotPlace = QueuePlace.enter(heavySlotQueueDir(o.slotDir), o.job, Date.now(), () => runningByProject(heavySlotPaths(o.slotDir)));
        slotNotes = waitNotes(o, slotPlace, null, 'heavy slot', () => (cur.why && LIMIT_CAUSE[cur.why] ? `; ${LIMIT_CAUSE[cur.why]}, so at most ${cur.limit} heavy at once` : ''));
      }
    },
    turn: place ? (now) => { const mine = turnOf(place, now, o.job?.ready); if (!mine) tell(now); return mine; } : undefined,
    onSlot: () => { slotPlace?.leave(); },
    slotTurn: o.job ? (now, free) => {
      if (free > 0) waits.slotLineMs += now - tick; else waits.slotFullMs += now - tick;
      tick = now;
      if (!slotPlace) return true;
      const mine = turnOf(slotPlace, now, o.job?.ready, free);
      if (!mine || free <= 0) slotNotes(now); // the first in line waits too while the machine is full
      return mine;
    } : undefined,
  });
  undoPark();
  if (held) {
    place?.leave();
    return { held, line: 'heavy', waitS, busy: null, waits };
  }
  // The wait ran out before the lock came: all of it was the lock's.
  if (!repoLocked) waits.lockMs = Date.now() - queued;
  place?.park(Date.now());
  (slotPlace as QueuePlace | null)?.park(Date.now());
  const why = busyMessage(o, { waitS, reading: cur, repoLocked });
  const kept = place ?? (slotPlace as QueuePlace | null);
  return { held: null, line: 'heavy', waitS, busy: kept ? `${why}${keptPlace(kept)}` : `${why} Run the same command again.`, waits };
}

const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as const;

/**
 * While a check waits in line, a kill (the agent's Bash timeout sends SIGTERM) parks its places
 * first, so the same command takes them back: no waiter dies leaving a ghost. Returns the undo.
 */
export function parkOnSignal(park: () => void, exitCode: () => number | undefined = () => undefined): () => void {
  const hs = (Object.keys(SIGNALS) as (keyof typeof SIGNALS)[]).map((sig) => {
    const h = () => {
      try { park(); } catch { /* the place is a courtesy */ }
      let code: number | undefined;
      try { code = exitCode(); } catch { code = undefined; }
      process.exit(code ?? 128 + SIGNALS[sig]);
    };
    process.once(sig, h);
    return [sig, h] as const;
  });
  return () => { for (const [sig, h] of hs) process.off(sig, h); };
}

/** A waiter stopped by `builder heavy --cancel` says so and exits as cancelled; any other signal keeps its code. */
function cancelExit(o: HeavyAcquireOpts): () => number | undefined {
  return () => {
    if (!o.cancelled?.()) return undefined;
    o.note?.('CANCELLED in line (builder heavy --cancel): nothing ran, its place is dropped');
    return HEAVY_CANCELLED_EXIT;
  };
}

/** Its turn, and whether the step could use it: a step that cannot run now says so and stops holding the line. The turn is asked either way: it is the heartbeat. */
function turnOf(place: QueuePlace, now: number, ready: (() => boolean) | undefined, room: number = 1): boolean {
  const mine = place.myTurn(now, room);
  let can = true;
  try { can = ready?.() ?? true; } catch { can = true; }
  place.setBlocked(!can, now);
  return mine && can;
}

/** `hot`: a hard stop came while waiting, the job goes to the one heavy line. `reading`: the last one taken. */
async function tryFast(o: HeavyAcquireOpts, job: NonNullable<HeavyAcquireOpts['job']>, first: Reading, waitS: number): Promise<{ held: HeavyHold | null; hot: boolean; busy: string | null; reading: Reading }> {
  const place = QueuePlace.enter(fastQueueDir(o.slotDir), job, Date.now(), () => runningByProject(fastSlotPaths(o.slotDir)));
  const tell = waitNotes(o, place, null, 'fast');
  let cur = first;
  let hot = false;
  let readAt = Date.now();
  const limit = (): number => {
    if (Date.now() - readAt >= HEAT_RECHECK_MS) {
      readAt = Date.now();
      void readOnce(o).then((r) => { cur = r; }, () => {});
    }
    const n = fastSlotLimit(cur.hardStop);
    hot = n === 0;
    return n;
  };
  const undoPark = parkOnSignal(() => place.park(Date.now()), cancelExit(o));
  const held = await acquireFastSlot({
    waitMs: waitS * 1000, paths: fastSlotPaths(o.slotDir), limit,
    // The fast line's own budget: only fast holders count (a heavy step never holds a light one back).
    room: () => FAST_SLOTS - fastSlotsHeld(o.slotDir),
    meta: job.project ? { project: job.project } : undefined,
    turn: (now) => { const mine = place.myTurn(now); if (!mine) tell(now); return mine; },
  });
  undoPark();
  if (held || hot) { place.leave(); return { held, hot, busy: null, reading: cur }; }
  place.park(Date.now());
  return { held: null, hot: false, busy: `all fast slots of this machine stayed busy for ${waitS}s, held by ${fastHolders(o.slotDir, o.ps)}; NOTHING ran.${keptPlace(place)}`, reading: cur };
}

/** Who holds the machine's heavy slots: every repo and worktree together. */
function heavyHolders(slotDir: string, ps: () => string): string {
  return heavySlotPaths(slotDir).filter(heavySlotsHeldAt).map((p) => holderOf(p, ps)).join(', ') || 'nobody now';
}

function fastHolders(slotDir: string, ps: () => string): string {
  return fastSlotPaths(slotDir).filter((p) => existsSync(p)).map((p) => holderOf(p, ps)).join(', ') || 'nobody now';
}

/** Where the waiter stands, in words it can act on: who is ahead, and who holds the lock. */
function standing(place: QueuePlace, lockPath: string | null, o: HeavyAcquireOpts): string {
  const now = Date.now();
  const { position, ahead } = place.spot(now);
  const rows = ahead.slice(0, 3).map((t, i) => ticketRow(t, i, now)).join('; ');
  const holder = lockPath ? `; lock held by ${holderOf(lockPath, o.ps)}` : '';
  return `place ${position} in line${rows ? `, ahead: ${rows}` : ''}${holder}`;
}

function waitNotes(o: HeavyAcquireOpts, place: QueuePlace | null, lockPath: string | null, line: QueueLine | 'heavy slot', cause: () => string = () => ''): (now: number) => void {
  let next = 0;
  return (now) => {
    if (!place || !o.note || now < next) return;
    next = now + WAIT_NOTE_MS;
    o.note(`waiting in the ${line} line: ${standing(place, lockPath, o)}${cause()}`);
  };
}

function keptPlace(place: QueuePlace): string {
  const { position, ahead } = place.spot(Date.now());
  const rows = ahead.slice(0, 3).map((t) => t.label).join('; ');
  return ` Your place is KEPT for ${Math.round(QUEUE_KEEP_MS / 60_000)} min (place ${position}${rows ? `, ahead: ${rows}` : ''}): the same command from this checkout takes it back, so do other work first and read "builder queue" before you come back.`;
}

/** What `builder queue` prints: each line's waiters in the order they will run. */
export function queueReport(lockPath: string, slotDir: string, ps: () => string, nowMs: number = Date.now()): string[] {
  const out = [
    `heavy lock (this checkout): ${existsSync(lockPath) ? holderOf(lockPath, ps) : 'free'}`,
    `heavy slots: ${heavyHolders(slotDir, ps)}`,
    `fast slots: ${fastHolders(slotDir, ps)}`,
  ];
  const lines: Array<[string, string, Record<string, number>]> = [
    ['heavy', heavyQueueDir(lockPath), {}],
    ['heavy slot', heavySlotQueueDir(slotDir), runningByProject(heavySlotPaths(slotDir))],
    ['fast', fastQueueDir(slotDir), runningByProject(fastSlotPaths(slotDir))],
  ];
  for (const [line, dir, running] of lines) {
    const all = ordered(readTickets(dir, nowMs), nowMs, running);
    out.push(`${line} line: ${all.length === 0 ? 'empty' : `${all.length} waiting or parked`}`);
    all.forEach((t, i) => out.push(`  ${ticketRow(t, i, nowMs)}`));
  }
  return out;
}

const LIMIT_CAUSE: Record<LimitWhy, string> = {
  heat: 'macOS reports serious or critical heat',
  memory: 'macOS reports critical memory pressure',
  saturated: 'the 1-minute load is past twice the cores',
  tight: 'macOS warns that memory is short',
  busy: 'the 1-minute load is past the cores',
  calm: '',
};

function busyMessage(o: HeavyAcquireOpts, r: { waitS: number; reading: Reading; repoLocked: boolean }): string {
  if (!r.repoLocked) {
    return `the heavy lock is held by ${holderOf(o.lockPath, o.ps)} and stayed busy for ${r.waitS}s; NOTHING ran.`;
  }
  const { limit, why, hardStop } = r.reading;
  // A bare-number reader names no cause: a hard stop is heat or memory, anything else the slots.
  const cause = why ? LIMIT_CAUSE[why] : hardStop ? 'macOS reports critical heat or memory pressure' : '';
  if (limit === 1 && cause) {
    const paths = hardStop ? [...heavySlotPaths(o.slotDir), ...fastSlotPaths(o.slotDir)] : heavySlotPaths(o.slotDir);
    const slot = paths.find((p) => heavySlotsHeldAt(p));
    const what = hardStop ? 'one step at a time (light checks included)' : 'one heavy step at a time';
    return `${cause}, so this machine runs ${what}; slot held by ${slot ? holderOf(slot, o.ps) : 'another check'} for ${r.waitS}s; NOTHING ran.`;
  }
  const holders = heavySlotPaths(o.slotDir).filter((p) => existsSync(p)).map((p) => holderOf(p, o.ps)).join(', ');
  return `all ${limit} heavy slots of this machine stayed busy for ${r.waitS}s${cause ? ` (${cause}, so at most ${limit})` : ''} (other checkouts' checks${holders ? `: ${holders}` : ''}); NOTHING ran.`;
}

/** Does a live process hold this one slot file? */
function heavySlotsHeldAt(path: string): boolean {
  try {
    const { pid } = JSON.parse(readFileSync(path, 'utf-8')) as { pid?: unknown };
    if (typeof pid !== 'number') return true;
    try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException)?.code !== 'ESRCH'; }
  } catch {
    return false;
  }
}

export function holderOf(lockPath: string, ps: () => string): string {
  try {
    const { pid } = JSON.parse(readFileSync(lockPath, 'utf-8')) as { pid?: number };
    if (typeof pid !== 'number') return 'another check';
    const row = ps().split('\n').find((l) => new RegExp(`^\\s*${pid}\\s`).test(l));
    const command = row?.replace(/^\s*\d+\s+\d+\s+\S+\s+/, '').trim();
    return `pid ${pid}${command ? ` (${command.slice(0, 120)})` : ''}`;
  } catch {
    return 'another check';
  }
}
