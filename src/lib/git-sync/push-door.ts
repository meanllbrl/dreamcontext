/**
 * THE ONE DOOR a commit of the brain leaves this Mac through (2026-12-23): `sync`, `--push-only`,
 * `--continue`, the retry after a refused push, and the boards' own exchange. A test reads the
 * sources and fails on any other `git push` (`tests/unit/git-sync-push-door.test.ts`).
 *
 * No push leaves without a scan of exactly the commits the remote does not have. What it has is
 * asked of the very address the push goes to, now ({@link git.remoteHas}); `refs/remotes/` is a
 * memory of an address that may be another one today, or of a branch deleted there since. A commit
 * the answer does not cover counts as unsent and is read. No answer: nothing is sent.
 */

import * as git from './git.js';
import type { GitSyncError } from './git-errors.js';
import { scrubCommitRange, summarizeScrub, type ScrubHit } from './scrub.js';

interface Scrub { blocks: ScrubHit[]; warns: ScrubHit[] }

export interface Leaving<S> {
  cwd: string;
  remote: string;
  branch: string;
  /** Runs a networked git call with the credentials it needs. */
  network: <T>(fn: (env: NodeJS.ProcessEnv) => T) => Promise<T>;
  /** The remote's commit of this branch that everything up to here was computed on (null: it has none). */
  onto: string | null;
  /** The commit to send. Null: there is none. */
  commit: () => string | null;
  /** THE ONE RULE for files two people changed (`unproven` in `held-files.ts`): non-null where the commit
   *  would put a version of the team's out of sight that nobody is known to have seen. No caller goes without. */
  proven: (what: git.Unsent) => S | null;
  /** The caller's own gates over what is about to leave. Non-null stops it. */
  gate?: (what: git.Unsent) => S | null;
  /** Which hits stop a push, and what the caller makes of them. */
  blocks: (scrub: Scrub) => boolean;
  found: (scrub: Scrub, what: git.Unsent) => S;
  /** Right before it goes. */
  sending?: () => void;
  io?: { remoteHas: typeof git.remoteHas; push: typeof git.push; scrubCommitRange: typeof scrubCommitRange };
}

export type Left<S> =
  | { state: 'sent'; scrub: Scrub }
  | { state: 'stopped'; stop: S }
  | { state: 'nothing' }
  /** The branch there is not the one this was computed on: fetch, and look at everything again. */
  | { state: 'moved' }
  | { state: 'refused'; error: GitSyncError };

/** Send one commit by its id: one that somebody makes meanwhile waits for the next sync. THROWS when
 *  the remote or git does not answer; nothing has left then. */
export async function sendCommit<S>(o: Leaving<S>): Promise<Left<S>> {
  const io = o.io ?? { remoteHas: git.remoteHas, push: git.push, scrubCommitRange };
  const there = await o.network((env) => io.remoteHas(o.cwd, o.remote, o.branch, env));
  if (there.sameAddress && there.team !== o.onto) return { state: 'moved' };
  const tip = o.commit();
  if (!tip) return { state: 'nothing' };
  // A push address of its own: what counts is what THAT place has of the branch, if it is known here.
  const team = there.sameAddress ? o.onto : there.team && git.isAncestor(o.cwd, there.team, tip) ? there.team : null;
  const what: git.Unsent = { tip, team, has: there.has };
  const stop = o.gate?.(what) ?? o.proven(what);
  if (stop !== null) return { state: 'stopped', stop };
  const scrub = summarizeScrub(io.scrubCommitRange(o.cwd, what));
  if (o.blocks(scrub)) return { state: 'stopped', stop: o.found(scrub, what) };
  o.sending?.();
  try {
    await o.network((env) => { io.push(o.cwd, o.remote, o.branch, env, tip); });
  } catch (e) {
    return { state: 'refused', error: e as GitSyncError };
  }
  return { state: 'sent', scrub };
}
