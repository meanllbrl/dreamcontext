/**
 * The git errors of the sync, in a file of their own: `git.ts` starts git through `sync-run.ts`,
 * which needs these classes, so neither can own them without an import circle.
 */

export class GitSyncError extends Error {
  constructor(message: string, public readonly stderr?: string) {
    super(message);
    this.name = 'GitSyncError';
  }
}

/** A git call (or the whole sync) went over its time limit. Its run is failed from here on. */
export class GitTimeoutError extends GitSyncError {
  constructor(message: string, readonly stage: string, readonly command: string, readonly file: string | null) {
    super(message);
    this.name = 'GitTimeoutError';
  }
}

/** Another process took this run's lock over: it may not touch the repo any more. */
export class SyncLockLost extends GitSyncError {
  constructor(message = 'Another sync took over the brain lock of this one; it stopped without touching anything more.') {
    super(message);
    this.name = 'SyncLockLost';
  }
}
