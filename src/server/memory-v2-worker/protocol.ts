/**
 * The memory V2 activation worker's wire (plan hafiza-v2-ayar C5, D6). A press runs
 * `activateMemoryV2` in its own child process: its synchronous file work (backup copy, tagging
 * pass) never blocks the server's event loop, and a killed worker's locks carry its own pid, so
 * the server reclaims them by pid liveness. Parent and worker talk over the fork IPC channel only.
 */
import type { ActivateResult } from '../../lib/memory-v2-activate.js';

export interface ActivateArgs {
  /** The brain's `_dream_context/` directory. */
  root: string;
  by: string;
  press: string;
  home?: string;
  /** ISO time of the press. */
  now?: string;
}

/** Parent to worker. */
export type ToWorker = { t: 'activate'; args: ActivateArgs } | { t: 'shutdown' };

/** Worker to parent. */
export type FromWorker =
  | { t: 'ready'; pid: number }
  | { t: 'result'; result: ActivateResult };

export function isActivateArgs(v: unknown): v is ActivateArgs {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  return typeof a.root === 'string' && a.root.length > 0
    && typeof a.by === 'string'
    && typeof a.press === 'string' && /^[a-z0-9]{1,40}$/.test(a.press)
    && (a.home === undefined || typeof a.home === 'string')
    && (a.now === undefined || typeof a.now === 'string');
}
