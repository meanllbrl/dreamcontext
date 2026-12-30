/**
 * Session files (`SESSION_LOCAL_PATHSPECS`: sleep state, digests, peer mail) never sync. Up to 0.50.9
 * a pull whose update touched one set this Mac's copy aside outside the repo and put it back after
 * the merge. The merge is made in a side folder now and never writes there, so nothing is set aside
 * any more. What a killed sync of an older version left in `session-park` still goes back here.
 *
 * A copy goes back only over nothing, over the team's version or over our own bytes: anything else at
 * the path was written by this Mac since and is kept, the parked copy staying in the park folder.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { readLocalJson, updateLocalJson } from '../local-store.js';
import { moveFileAcross } from '../agents/agent-sync.js';
import * as git from './git.js';

const PARK_FILE = 'session-park.json';

export interface SessionPark {
  /** Absolute path the file came from (its on-disk case). */
  from: string;
  /** Absolute path of the parked copy. */
  backup: string;
  at: string;
  /** The blob the team's update puts at this path (null: it removes it), so the put-back can
   *  tell the team's version, which it replaces, from a newer write of this Mac, which it keeps. */
  incoming?: string | null;
}

interface ParkFile { pending: SessionPark[] }

const pendingOf = (cur: ParkFile): SessionPark[] => (Array.isArray(cur.pending) ? cur.pending : []);

function forget(projectRoot: string, backup: string, home?: string): void {
  updateLocalJson<ParkFile>(projectRoot, PARK_FILE, { pending: [] }, (cur) => ({ pending: pendingOf(cur).filter((p) => p.backup !== backup) }), home);
}

/** Is the file at `abs` the team's version of the path or the parked bytes themselves? */
function replaceable(abs: string, p: SessionPark): boolean {
  if (p.incoming) {
    const blob = git.hashFile(dirname(abs), abs);
    if (blob !== null && blob === p.incoming) return true;
  }
  try { return readFileSync(abs).equals(readFileSync(p.backup)); } catch { return false; }
}

/**
 * Put one parked copy back: over nothing, the team's version or our own bytes. Anything else at
 * the path (a newer write of this Mac, a link, a folder) stays, and the parked copy stays in the
 * park folder, out of the pending list. Never deletes either side.
 */
function putBack(projectRoot: string, p: SessionPark, home?: string): boolean {
  try {
    if (!existsSync(p.backup)) { forget(projectRoot, p.backup, home); return true; }
    mkdirSync(dirname(p.from), { recursive: true });
    let there: ReturnType<typeof lstatSync> | null = null;
    try { there = lstatSync(p.from); } catch { /* nothing there */ }
    if (there) {
      if (!there.isFile() || !replaceable(p.from, p)) { forget(projectRoot, p.backup, home); return true; }
      unlinkSync(p.from);
    }
    moveFileAcross(p.backup, p.from);
    forget(projectRoot, p.backup, home);
    return true;
  } catch {
    return false;
  }
}

/** A park a crashed sync left behind goes back first (every sync, under the brain lock). Never throws. */
export function restoreLeftoverSessionPark(contextRoot: string, home?: string): void {
  const projectRoot = dirname(contextRoot);
  try {
    for (const p of pendingOf(readLocalJson<ParkFile>(projectRoot, PARK_FILE, { pending: [] }, home))) putBack(projectRoot, p, home);
  } catch { /* the next sync tries again */ }
}
