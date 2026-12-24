/**
 * The git errors of the sync, in a file of their own: `git.ts` starts git through `sync-run.ts`,
 * which needs these classes, so neither can own them without an import circle.
 */

/** A remote's address can carry a password or a token, and an error is shown and stored: it says the
 *  address without them. */
const withoutLogin = (text: string): string =>
  text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(\S+)/gi, (_all, scheme: string, rest: string) => scheme + rest.slice(rest.lastIndexOf('@') + 1).replace(/[?#].*$/, ''));

export class GitSyncError extends Error {
  readonly stderr?: string;
  constructor(message: string, stderr?: string) {
    super(withoutLogin(message));
    this.name = 'GitSyncError';
    if (stderr !== undefined) this.stderr = withoutLogin(stderr);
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
