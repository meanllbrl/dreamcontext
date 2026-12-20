/**
 * A Super verb that starts work answers in a few seconds (plan delegate-hiz, owner 2026-12-17).
 *
 * Measured on the owner's Mac: a `super delegate --worktree dreamcontext` call sat 2 min 48 s in the
 * Super's turn, and the window's own answer took 0.1 s of it. The rest was the worktree (`git
 * worktree add` 9 s on a repo with 87 worktrees) and its node_modules clones (12 s + 15 s), longer on
 * a loaded Mac. While a tool call runs the Super cannot answer the owner, and three jobs ran one
 * after another.
 *
 * So `delegate` and `resume` run against a captured response. When they finish within the budget,
 * their own answer goes out unchanged. When they do not, the Super hears `started: "starting"` with
 * the step it is on, the work goes on in the background (`super state` lists it under `starting`),
 * and a start that ends in anything but a running child with its card comes back as a
 * `start-failed` event.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ServerResponse } from 'node:http';

/** Where a detached start is: the step `super state` and the early answer name. */
export type StartStep = 'checks' | 'worktree' | 'opening' | 'starting_without_window' | 'checking_live' | 'recording' | 'reopening';

/** One start the Super was answered `starting` for, until it ends. */
export interface DetachedStart {
  id: string;
  verb: 'delegate' | 'resume';
  /** The record's key (superKey): whose `super state` lists it. */
  key: string;
  since: number;
  step: StartStep;
  brief?: string;
  child?: string;
  worktree?: string;
  branch?: string;
}

const steps = new AsyncLocalStorage<DetachedStart>();
const running = new Map<string, DetachedStart>();

/** The default budget: a delegate with no worktree answers in well under it (window ~0.1 s). */
export const DETACH_MS = 3_000;
let override: number | null = null;

/** How long a start may hold the Super's call before it goes on in the background; 0 = never. */
export function detachMs(): number {
  if (override !== null) return override;
  const v = Number(process.env.DREAMCONTEXT_DELEGATE_DETACH_MS);
  return process.env.DREAMCONTEXT_DELEGATE_DETACH_MS !== undefined && Number.isInteger(v) && v >= 0 ? v : DETACH_MS;
}

/** Test seam (null = the env, else the shipped value). */
export function _setDetachMsForTests(ms: number | null): void { override = ms; }

/** Mark the step the current start is on (a no-op outside a tracked start). */
export function startStep(step: StartStep, where?: { worktree?: string; branch?: string }): void {
  const t = steps.getStore();
  if (!t) return;
  t.step = step;
  if (where?.worktree) t.worktree = where.worktree;
  if (where?.branch) t.branch = where.branch;
}

/** The starts still running in the background for one record. */
export function detachedStarts(key: string): DetachedStart[] {
  return [...running.values()].filter((t) => t.key === key);
}

/** What a captured verb wrote. */
export interface Captured { status: number; body: string }

/** A response that only records what the verb wrote. */
function captureSink(out: Captured): ServerResponse {
  const sink = {
    headersSent: false,
    writeHead: (st: number) => { out.status = st; sink.headersSent = true; return sink; },
    setHeader: () => sink,
    getHeader: () => undefined,
    end: (b?: unknown) => { out.body = typeof b === 'string' ? b : Buffer.isBuffer(b) ? b.toString('utf-8') : ''; return sink; },
  };
  return sink as unknown as ServerResponse;
}

/** The JSON a captured answer holds (`{}` when none). */
export function capturedJson(c: Captured): Record<string, unknown> {
  try { const j = JSON.parse(c.body || '{}') as unknown; return j && typeof j === 'object' ? j as Record<string, unknown> : {}; } catch { return {}; }
}

/**
 * Run `verb` against a captured response; the real `res` gets its answer when it ends within
 * `ms`, else `early(track)` at once and `late(captured, track)` when the work ends. `run` must not
 * throw (the caller turns a throw into its own refusal on the sink it is given).
 */
export async function runDetachable(o: {
  res: ServerResponse;
  ms: number;
  track: Omit<DetachedStart, 'since' | 'step'>;
  run: (sink: ServerResponse) => Promise<void>;
  forward: (res: ServerResponse, c: Captured) => void;
  early: (res: ServerResponse, t: DetachedStart) => void;
  late: (c: Captured, t: DetachedStart) => Promise<void>;
}): Promise<void> {
  const out: Captured = { status: 0, body: '' };
  const track: DetachedStart = { ...o.track, since: Date.now(), step: 'checks' };
  const work = steps.run(track, () => o.run(captureSink(out)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<'slow'>((done) => { timer = setTimeout(() => done('slow'), o.ms); timer.unref?.(); });
  const first = await Promise.race([work.then(() => 'done' as const, () => 'done' as const), slow]);
  if (timer) clearTimeout(timer);
  if (first === 'done') { o.forward(o.res, out); return; }
  running.set(track.id, track);
  o.early(o.res, track);
  void work.catch(() => undefined).then(() => o.late(out, track)).catch(() => undefined).finally(() => { running.delete(track.id); });
}

/**
 * Did a captured `delegate`/`resume` end in a running child the owner can see? Anything else (a
 * refusal, `started: false` or `unverified`, a card that did not open) is the Super's to hear.
 * A `pending` start is not: the window's late answer records it or pools it by itself.
 */
export function startLanded(c: Captured): boolean {
  const j = capturedJson(c);
  if (c.status !== 200 || j.ok !== true) return false;
  const r = (j.result ?? {}) as Record<string, unknown>;
  if (r.pending === true) return true;
  if (r.started === false || r.started === 'unverified') return false;
  // `resumed: false, running: true`: it already ran and was taken back, which is landed.
  if (r.resumed === false && r.running !== true) return false;
  return r.card !== 'not_opened';
}
