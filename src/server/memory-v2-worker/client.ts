import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { reclaimDeadHolderLock } from '../../lib/file-lock.js';
import { memoryV2LockPath } from '../../lib/memory-version.js';
import { autoSleepLockPath } from '../../lib/auto-sleep-runner.js';
import { activateMemoryV2, stoppedMessage, type ActivateResult } from '../../lib/memory-v2-activate.js';
import type { ActivateArgs, FromWorker, ToWorker } from './protocol.js';

/**
 * The server's side of the activation worker (plan hafiza-v2-ayar C5): fork one child per press,
 * hand it the press, wait for its one answer, under a hard cap. On the child's exit (any way) the
 * press's two locks are reclaimed when their holder is dead, so a killed press never blocks the next.
 */

/** A press over this is stopped (measured: a real brain moves in seconds). */
export const MEMORY_V2_WORKER_HARD_CAP_MS = 10 * 60_000;
/** The child must say `ready` within this. */
const READY_MS = 20_000;

export type MemoryV2Runner = (args: ActivateArgs) => Promise<ActivateResult>;

let runnerOverride: MemoryV2Runner | null = null;
/** Test seam: how a press runs (null = the worker child). */
export function setMemoryV2Runner(r: MemoryV2Runner | null): void { runnerOverride = r; }

let entryOverride: string | null = null;
/** Test seam: the worker file to fork. Pass null to restore the bundled sibling. */
export function setMemoryV2WorkerEntry(path: string | null): void { entryOverride = path; }

function entryPath(): string {
  if (entryOverride !== null) return entryOverride;
  // Bundled, this module lives in dist/cli.js and the worker beside it (tsup entry `memory-v2-worker`).
  return fileURLToPath(new URL('./memory-v2-worker.js', import.meta.url));
}

const stopped = (why: string): ActivateResult => ({ ok: false, code: 'failed', message: stoppedMessage(why) });

/** Reclaim the press's locks when the process holding them is gone (the worker's own pid). */
export function reclaimPressLocks(root: string): void {
  try { reclaimDeadHolderLock(memoryV2LockPath(root)); } catch { /* left to the age rule */ }
  try { reclaimDeadHolderLock(autoSleepLockPath(root)); } catch { /* left to the age rule */ }
}

/** Run one press. Never rejects. */
export function runMemoryV2Press(args: ActivateArgs, hardCapMs = MEMORY_V2_WORKER_HARD_CAP_MS): Promise<ActivateResult> {
  if (runnerOverride) return runnerOverride(args).catch((e: unknown) => stopped(e instanceof Error ? e.name : 'error'));
  const entry = entryPath();
  // Unbundled (a source checkout under tsx): no worker file. The press runs here instead; its
  // file work then shares the event loop for its few seconds, as every CLI command does.
  if (!existsSync(entry)) {
    return activateMemoryV2(args.root, { by: args.by, press: args.press, ...(args.home ? { home: args.home } : {}), ...(args.now ? { now: new Date(args.now) } : {}) })
      .catch((e: unknown) => stopped(e instanceof Error ? e.name : 'error'));
  }
  return new Promise((done) => {
    let settled = false;
    let result: ActivateResult | null = null;
    const env: NodeJS.ProcessEnv = { ...process.env, DC_MEMORY_V2_WORKER: '1' };
    delete env.NODE_OPTIONS;
    let proc: ReturnType<typeof fork>;
    try {
      proc = fork(entry, [], { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced', env });
    } catch (e) {
      done(stopped(`the worker could not start: ${(e as Error).name}`));
      return;
    }
    const finish = (r: ActivateResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(readyTimer);
      clearTimeout(capTimer);
      done(r);
    };
    if (proc.stderr) createInterface({ input: proc.stderr }).on('line', (line) => { process.stderr.write(`[memory-v2-worker] ${line}\n`); });
    const kill = (): void => { try { proc.kill('SIGKILL'); } catch { /* gone */ } };
    const readyTimer = setTimeout(() => { kill(); }, READY_MS);
    const capTimer = setTimeout(() => { kill(); }, hardCapMs);
    proc.on('message', (m: FromWorker) => {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'ready') {
        clearTimeout(readyTimer);
        const msg: ToWorker = { t: 'activate', args };
        try { proc.send(msg); } catch { kill(); }
      } else if (m.t === 'result') {
        result = m.result;
      }
    });
    proc.on('exit', () => {
      // The worker's pid is gone: anything it still held is reclaimable now.
      reclaimPressLocks(args.root);
      finish(result ?? stopped('the worker stopped before it answered'));
    });
    proc.on('error', () => {
      if (proc.exitCode === null && proc.signalCode === null && proc.pid === undefined) {
        finish(stopped('the worker could not start'));
      }
    });
  });
}
