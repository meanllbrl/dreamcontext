/**
 * Holding the brain lock: the lock itself (`sync-run.ts`) joined with what every holder does first,
 * finishing a stopped run's landing (`side-merge.ts`). Every holder comes through here. It is a
 * module of its own because `git.ts` stands on `sync-run.ts` and the merge stands on `git.ts`.
 */
import { recoverSync } from './side-merge.js';
import { holdRun, tryHold, type SyncRunMeta, type SyncRunOutcome } from './sync-run.js';

/** {@link holdRun}: wait as `meta` allows, recover, then `fn` under the lock. */
export function withSyncRun<T>(contextRoot: string, meta: SyncRunMeta, fn: () => Promise<T> | T): Promise<SyncRunOutcome<T>> {
  return holdRun(contextRoot, meta, recoverSync, fn);
}

/** {@link tryHold}: one try, never a wait. Null: the brain is busy, try again later. */
export function tryHoldSync<T>(contextRoot: string, meta: SyncRunMeta, fn: () => T): { value: T } | null {
  return tryHold(contextRoot, meta, recoverSync, fn);
}
