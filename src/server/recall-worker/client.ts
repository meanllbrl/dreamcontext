import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { EmbedModelStatus, ModelHost } from '../../lib/embeddings/embedder.js';
import {
  recallWorkerBuildId,
  type FromWorker,
  type RecallWorkerErrorCode,
  type RecallWorkerOp,
  type ToWorker,
} from './protocol.js';

/**
 * The server's half of the recall worker (plan hafiza-sureci C2): spawns the worker on the first
 * call, queues calls until it says `ready`, gives every call its caller's deadline, kills a worker
 * that hangs, and shuts it down after a quiet spell so its memory goes back to the system.
 *
 * Rules (the plan's invariants):
 *   - At most one worker takes calls. A worker sent `shutdown` gets no new call and lives at most
 *     2 s more.
 *   - A deadline only lets the CALLER go (`timeout`); the call keeps counting until the worker
 *     answers or dies, and while one is overdue on an op this worker has answered before, every
 *     new short call is `worker_unavailable` at once, so a hung worker cannot stack a request's
 *     serial calls past its socket limit (an op still on its cold load is not stuck).
 *   - A short call past the hard ceiling (60 s), or a long job silent for 60 s, kills the worker.
 *   - Three unexpected exits in 120 s pause the worker for 5 min. A shutdown we sent and a refused
 *     build never count.
 */

export class RecallWorkerError extends Error {
  readonly code: RecallWorkerErrorCode;
  constructor(code: RecallWorkerErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'RecallWorkerError';
    this.code = code;
  }
}

export interface CallOpts {
  /** The caller's own budget (C2 table); the caller is answered `timeout` once it passes. */
  deadlineMs: number;
  onProgress?: (value: unknown) => void;
  /** A long job (index build, model download): no hard ceiling, but it must report progress. */
  long?: boolean;
}

export type RecallWorkerDownReason = 'version_mismatch' | 'crash_loop' | 'entry_missing';

interface Pending {
  id: number;
  op: RecallWorkerOp;
  args: unknown;
  long: boolean;
  sent: boolean;
  /** The caller was answered (result, error or its deadline). */
  answered: boolean;
  /** Its deadline passed before the worker answered. */
  overdue: boolean;
  lastProgressAt: number;
  resolve: (v: unknown) => void;
  reject: (e: RecallWorkerError) => void;
  onProgress?: (value: unknown) => void;
  timers: ReturnType<typeof setTimeout>[];
  /** Epoch ms its caller stops waiting (a short call with a deadline): the worker skips it after that. */
  notAfter?: number;
}

interface Worker {
  proc: ChildProcess;
  ready: boolean;
  /** The ops it has answered once: past their cold load (models, corpus), so an overdue one now means stuck. */
  warmOps: Set<RecallWorkerOp>;
  exited: boolean;
  /** We asked it to go (idle, server stop, refused build): its exit is not a crash. */
  leaving: boolean;
  pending: Map<number, Pending>;
  readyTimer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_TIMINGS = {
  hardCapMs: 60_000,
  longSilenceMs: 60_000,
  readyMs: 15_000,
  shutdownGraceMs: 2_000,
  crashWindowMs: 120_000,
  crashLimit: 3,
  crashPauseMs: 5 * 60_000,
  idleTickMs: 60_000,
};
let timings = { ...DEFAULT_TIMINGS };

/** Test seam: shorter clocks. Pass null to restore the defaults. */
export function _setRecallWorkerTimings(t: Partial<typeof DEFAULT_TIMINGS> | null): void {
  timings = t === null ? { ...DEFAULT_TIMINGS } : { ...timings, ...t };
}

/** Quiet time before the worker is shut down: DC_RECALL_IDLE_MS (verify), else 30 min. */
export function recallIdleMs(): number {
  const raw = Number(process.env.DC_RECALL_IDLE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 30 * 60_000;
}

let entryOverride: string | null = null;
/** Test seam: the worker file to fork. Pass null to restore the bundled sibling. */
export function setRecallWorkerEntry(path: string | null): void {
  entryOverride = path;
}

function entryPath(): string {
  if (entryOverride !== null) return entryOverride;
  // Verify only: a server started with the worker pointed at nothing (the "worker down" step of C8).
  if (process.env.DC_VERIFY === '1' && process.env.DC_RECALL_WORKER_ENTRY) return process.env.DC_RECALL_WORKER_ENTRY;
  // Bundled, this module lives in dist/cli.js and the worker beside it (tsup entry `recall-worker`).
  return fileURLToPath(new URL('./recall-worker.js', import.meta.url));
}

let current: Worker | null = null;
let nextId = 1;
let inFlight = 0;
let longJobs = 0;
let lastUsedAt = 0;
let down: { reason: RecallWorkerDownReason; until: number | null } | null = null;
let crashes: number[] = [];
let idleTimer: ReturnType<typeof setInterval> | null = null;

const now = (): number => performance.now();

/** What the health route and tests read. */
export function recallWorkerState(): {
  pid: number | null;
  ready: boolean;
  inFlight: number;
  longJobs: number;
  lastUsedAt: number;
  down: RecallWorkerDownReason | null;
} {
  return {
    pid: current?.proc.pid ?? null,
    ready: current?.ready ?? false,
    inFlight,
    longJobs,
    lastUsedAt,
    down: downReason(),
  };
}

function downReason(): RecallWorkerDownReason | null {
  if (down && down.until !== null && now() >= down.until) {
    down = null;
    crashes = [];
  }
  return down?.reason ?? null;
}

/**
 * Run `op` in the worker. Rejects with {@link RecallWorkerError}: `worker_unavailable` (no worker
 * can take it now), `worker_exited` (it died with the call), `timeout` (the caller's deadline),
 * or the worker's own `bad_args`, `unknown_op`, `op_failed`.
 */
export function callRecallWorker(op: RecallWorkerOp, args: unknown, opts: CallOpts): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const long = opts.long === true;
    const w = acquire();
    if (w === null) { reject(new RecallWorkerError('worker_unavailable')); return; }
    // An overdue call of an op this worker has answered before means it is stuck: a short call fails
    // fast instead of queueing behind it. An op it has never answered is still on its cold load (the
    // first shortlist after a spawn loads e5, nano and the corpus past its 5 s; a board image first
    // loads only sharp): new calls wait for that load within their own deadline, as the in-process
    // server once did; the hard ceiling still ends a hung cold worker.
    if (!long && [...w.pending.values()].some((p) => p.overdue && w.warmOps.has(p.op))) {
      reject(new RecallWorkerError('worker_unavailable'));
      return;
    }
    const p: Pending = {
      id: nextId++, op, args, long, sent: false, answered: false, overdue: false,
      lastProgressAt: now(), resolve, reject, onProgress: opts.onProgress, timers: [],
    };
    w.pending.set(p.id, p);
    if (long) longJobs++; else inFlight++;
    lastUsedAt = now();
    if (Number.isFinite(opts.deadlineMs) && opts.deadlineMs > 0) {
      if (!long) p.notAfter = Date.now() + opts.deadlineMs;
      p.timers.push(setTimeout(() => {
        if (p.answered) return;
        p.answered = true;
        p.overdue = true;
        reject(new RecallWorkerError('timeout'));
      }, opts.deadlineMs));
    }
    if (!long) {
      p.timers.push(setTimeout(() => { kill(w); }, timings.hardCapMs));
    } else {
      const watch = setInterval(() => {
        if (now() - p.lastProgressAt >= timings.longSilenceMs) { clearInterval(watch); kill(w); }
      }, Math.min(10_000, timings.longSilenceMs));
      p.timers.push(watch as unknown as ReturnType<typeof setTimeout>);
    }
    if (w.ready) send(w, p);
  });
}

/** The worker that takes calls now, spawned if there is none; null when none may run. */
function acquire(): Worker | null {
  if (downReason() !== null && down!.reason !== 'entry_missing') return null;
  if (current && !current.exited && !current.leaving) return current;
  const entry = entryPath();
  if (!existsSync(entry)) { down = { reason: 'entry_missing', until: null }; return null; }
  if (down?.reason === 'entry_missing') down = null;
  try {
    current = spawnWorker(entry);
  } catch (err) {
    console.error(`[recall-worker] could not start: ${(err as Error).name}`);
    noteCrash();
    current = null;
  }
  return current;
}

function spawnWorker(entry: string): Worker {
  const env: NodeJS.ProcessEnv = { ...process.env, DC_RECALL_WORKER: '1' };
  delete env.NODE_OPTIONS;
  const proc = fork(entry, [], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    serialization: 'advanced',
    env,
  });
  const w: Worker = { proc, ready: false, warmOps: new Set(), exited: false, leaving: false, pending: new Map(), readyTimer: null };
  // Read until the process ends, also after we let go of the handle.
  if (proc.stderr) {
    createInterface({ input: proc.stderr }).on('line', (line) => { process.stderr.write(`[recall-worker] ${line}\n`); });
  }
  proc.on('message', (m: FromWorker) => { onMessage(w, m); });
  proc.on('exit', () => { onExit(w); });
  proc.on('error', () => { if (proc.exitCode === null && proc.signalCode === null && proc.pid === undefined) onExit(w); });
  w.readyTimer = setTimeout(() => {
    w.readyTimer = null;
    if (!w.ready && !w.exited) kill(w);
  }, timings.readyMs);
  startIdleTimer();
  return w;
}

function send(w: Worker, p: Pending): void {
  if (p.sent) return;
  p.sent = true;
  const msg: ToWorker = { t: 'call', id: p.id, op: p.op, args: p.args, ...(p.notAfter !== undefined ? { notAfter: p.notAfter } : {}) };
  try { w.proc.send(msg); } catch { kill(w); }
}

function onMessage(w: Worker, m: FromWorker): void {
  if (!m || typeof m !== 'object') return;
  if (m.t === 'ready') {
    if (w.readyTimer) { clearTimeout(w.readyTimer); w.readyTimer = null; }
    const own = recallWorkerBuildId();
    // A worker from another build (an npm update replaced the file under this server): never used.
    if (own !== null && m.buildId !== own) {
      down = { reason: 'version_mismatch', until: null };
      console.error('[recall-worker] refused: the worker file is from another build (restart the app)');
      leave(w);
      return;
    }
    w.ready = true;
    for (const p of w.pending.values()) send(w, p);
    return;
  }
  const p = w.pending.get(m.id);
  if (!p) return;
  if (m.t === 'progress') {
    p.lastProgressAt = now();
    try { p.onProgress?.(m.value); } catch { /* a progress reader never breaks the call */ }
    return;
  }
  if (m.t !== 'result') return;
  w.warmOps.add(p.op);
  finish(w, p);
  if (p.answered) return;
  p.answered = true;
  if (m.ok) p.resolve(m.value);
  else p.reject(new RecallWorkerError(m.code, m.message));
}

/** A call leaves the books: when the worker answers or dies, never at the caller's deadline. */
function finish(w: Worker, p: Pending): void {
  if (!w.pending.delete(p.id)) return;
  for (const t of p.timers) { clearTimeout(t); clearInterval(t as unknown as ReturnType<typeof setInterval>); }
  if (p.long) longJobs--; else inFlight--;
  lastUsedAt = now();
}

function onExit(w: Worker): void {
  if (w.exited) return;
  w.exited = true;
  if (w.readyTimer) { clearTimeout(w.readyTimer); w.readyTimer = null; }
  if (current === w) current = null;
  for (const p of [...w.pending.values()]) {
    const wasSent = p.sent;
    finish(w, p);
    if (p.answered) continue;
    p.answered = true;
    p.reject(new RecallWorkerError(wasSent && w.ready ? 'worker_exited' : 'worker_unavailable'));
  }
  if (!w.leaving) noteCrash();
  if (current === null) stopIdleTimer();
}

function noteCrash(): void {
  const t = now();
  crashes = crashes.filter((c) => t - c < timings.crashWindowMs);
  crashes.push(t);
  if (crashes.length >= timings.crashLimit) {
    down = { reason: 'crash_loop', until: t + timings.crashPauseMs };
    console.error(`[recall-worker] exited ${crashes.length} times in ${Math.round(timings.crashWindowMs / 1000)} s: paused for ${Math.round(timings.crashPauseMs / 60_000)} min`);
  }
}

/** SIGKILL: a hang. Its exit counts as a crash (it was not asked to go). */
function kill(w: Worker): void {
  if (w.exited) return;
  if (current === w) current = null;
  try { w.proc.kill('SIGKILL'); } catch { /* already gone */ }
}

/** Ask it to go: `shutdown`, then SIGKILL after the grace. Never counted as a crash. */
function leave(w: Worker): void {
  if (current === w) current = null;
  if (w.exited || w.leaving) return;
  w.leaving = true;
  try { w.proc.send({ t: 'shutdown' } satisfies ToWorker); } catch { /* channel closed: the kill below */ }
  const t = setTimeout(() => { if (!w.exited) { try { w.proc.kill('SIGKILL'); } catch { /* gone */ } } }, timings.shutdownGraceMs);
  t.unref?.();
}

/** One idle check (exported for tests): shut the worker down after the quiet window. */
export function recallWorkerIdleTick(): boolean {
  const w = current;
  if (!w || !w.ready || inFlight > 0 || longJobs > 0) return false;
  if (now() - lastUsedAt < recallIdleMs()) return false;
  leave(w);
  stopIdleTimer();
  return true;
}

function startIdleTimer(): void {
  if (idleTimer !== null) return;
  idleTimer = setInterval(() => { recallWorkerIdleTick(); }, Math.min(timings.idleTickMs, recallIdleMs()));
  idleTimer.unref?.();
}

function stopIdleTimer(): void {
  if (idleTimer === null) return;
  clearInterval(idleTimer);
  idleTimer = null;
}

/** Server stop: the worker is told to go now (the shell's group signal and `disconnect` back this up). */
export function shutdownRecallWorker(): void {
  stopIdleTimer();
  if (current) leave(current);
}

/** Test seam: forget every worker, counter and pause (kills a live worker). */
export function _resetRecallWorker(): void {
  if (current && !current.exited) { try { current.proc.kill('SIGKILL'); } catch { /* gone */ } }
  current = null;
  inFlight = 0;
  longJobs = 0;
  lastUsedAt = 0;
  down = null;
  crashes = [];
  stopIdleTimer();
  timings = { ...DEFAULT_TIMINGS };
}

// ── the model host (C3): the server's model calls, answered by the worker ────────────────────────

/** The e5 and nano calls' deadline: under the task-filing route's 30 s socket. */
export const MODEL_CALL_DEADLINE_MS = 20_000;

/** An embed op's answer: the vectors, or null with the worker's model-load error code. */
export interface EmbedAnswer<T> { v: T | null; err: string | null }

let lastModelError: string | null = null;
/** The worker's last model-load failure (null after a success): shown on the Settings card. */
export function recallWorkerModelError(): string | null {
  return lastModelError;
}

async function embedCall<T>(op: RecallWorkerOp, args: unknown, onProgress?: (v: unknown) => void): Promise<T | null> {
  try {
    const a = await callRecallWorker(op, args, { deadlineMs: MODEL_CALL_DEADLINE_MS, onProgress }) as EmbedAnswer<T>;
    // The Settings card shows the e5 model: a nano answer never clears or sets its error.
    if (op !== 'nanoEmbedQuery') lastModelError = a.v === null ? a.err : null;
    return a.v;
  } catch {
    return null; // no worker, a timeout or an exit: the caller's "model not available" path
  }
}

export const recallWorkerHost: ModelHost = {
  embedQuery: (text) => embedCall<Float32Array>('embedQuery', { text }),
  embedPassages: (texts, onProgress) => embedCall<Float32Array[]>('embedPassages', { texts }, onProgress
    ? (v) => { const p = v as { done: number; total: number }; onProgress(p.done, p.total); }
    : undefined),
  nanoEmbedQuery: (text, home) => embedCall<Float32Array>('nanoEmbedQuery', { text, home }),
  async modelDownload(onProgress) {
    const status = await callRecallWorker('modelDownload', {}, {
      deadlineMs: Number.POSITIVE_INFINITY,
      long: true,
      onProgress: (v) => onProgress(v as EmbedModelStatus),
    });
    return status as EmbedModelStatus;
  },
};
