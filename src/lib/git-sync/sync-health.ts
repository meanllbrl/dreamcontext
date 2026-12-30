/**
 * How the sync stands on this Mac (C9): one read for `brain status`, `doctor`, the snapshot and the
 * paused row, so a sync that stopped can never look like a quiet one (2026-12-23: a brain sat 7 days
 * with a stuck lock, an open merge and a paused auto-sleep, and no screen said so).
 *
 * Local reads only, 5 seconds each. What git does not answer reads null ("unknown"), never "fine".
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readBrainLocal, resolveAutoSleep } from '../setup-config.js';
import { isMemoryV2 } from '../memory-version.js';
import type { SleepState } from '../../cli/commands/sleep.js';
import { currentSleepScore } from '../auto-sleep.js';
import { currentAutoSleepFingerprint } from '../memory-v1/auto-sleep.js';
import { readConflictReport } from './conflict-report.js';
import { foreignHeldPaths, heldOn, heldPaths, keptRoot, readHeld, type HeldFile, type WaitingFile } from './held-files.js';
import { describeHolder, judgeLock, processInfo, readSyncLock, runGit, syncDir } from './sync-run.js';

const READ_LIMIT_MS = 5_000;
export const NOT_THROUGH_MS = 24 * 60 * 60_000;

export interface SyncHealth {
  /** Who holds the brain lock. `stuck`: a living holder over its limit. */
  lock: { pid: number; ageMs: number; stage: string | null; stuck: boolean; oldApp: boolean; text: string } | null;
  lastFullSyncAt: number | null;
  ahead: number | null;
  behind: number | null;
  /** Unmerged files in the project's folder. */
  unmerged: number | null;
  /** A merge an older version left open or backed out. */
  oldMerge: boolean;
  held: { count: number; oldest: string | null; keptOut: number } | null;
  /** Originals kept for 30 days. */
  kept: number;
  /** Files an older version's waiting merge left behind. */
  leftovers: number;
  autoSleep: 'ok' | 'off' | 'consent' | 'stalled';
  /** Something waits for a sync: changes to send, commits to take, a stuck lock. Null: unknown. */
  waits: boolean | null;
}

const env = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0' });

function ask(cwd: string, args: string[]): string | null {
  try { return runGit(cwd, args, { timeoutMs: READ_LIMIT_MS, env: env() }); } catch { return null; }
}

const count = (raw: string | null): number | null => {
  const n = raw === null ? NaN : Number(raw.trim());
  return Number.isFinite(n) ? n : null;
};

interface GitFacts { ahead: number | null; behind: number | null; unmerged: number | null; dirty: number | null; held: HeldFile[] | null }

function gitFacts(projectRoot: string): GitFacts {
  const contextRoot = join(projectRoot, '_dream_context');
  const top = ask(projectRoot, ['rev-parse', '--show-toplevel'])?.trim() || null;
  const branch = top ? ask(top, ['symbolic-ref', '-q', '--short', 'HEAD'])?.trim() || null : null;
  let held: HeldFile[] | null = null;
  let mine = new Set<string>();
  try {
    const all = readHeld(contextRoot);
    held = heldOn(all, branch);
    mine = new Set([...heldPaths(held), ...(top && all.length > held.length ? foreignHeldPaths(contextRoot, top, branch) : [])]);
  } catch { held = null; }
  if (!top || !branch) return { ahead: null, behind: null, unmerged: null, dirty: null, held };
  const status = ask(top, ['status', '--porcelain', '--no-renames', '-z', ...(mine.size ? ['--untracked-files=all'] : [])]);
  const rows = status === null ? null : status.split('\0').filter((r) => r.length > 3);
  const remote = `refs/remotes/origin/${branch}`;
  return {
    ahead: count(ask(top, ['rev-list', '--count', `${remote}..HEAD`])),
    behind: count(ask(top, ['rev-list', '--count', `HEAD..${remote}`])),
    unmerged: rows === null ? null : rows.filter((r) => /^(DD|AU|UD|UA|DU|AA|UU)/.test(r)).length,
    // A held file waits for the next sleep, not for a sync.
    dirty: rows === null ? null : rows.filter((r) => !mine.has(r.slice(3))).length,
    held,
  };
}

function lockOf(contextRoot: string, now: number): SyncHealth['lock'] {
  const l = readSyncLock(contextRoot);
  if (!l) return null;
  const v = judgeLock(l, processInfo(l.pid), now, -1);
  // A dead holder's lock is no trouble: the next sync takes it at once.
  if (v.do === 'take') return null;
  const since = l.startedAt ?? l.at;
  const over = l.leaseUntil !== undefined ? now > l.leaseUntil + 60_000 : v.do === 'take-after-look' || !!(v.do === 'refuse' && v.oldApp);
  return { pid: l.pid, ageMs: Math.max(0, now - since), stage: l.stage ?? null, stuck: over, oldApp: v.do === 'refuse' && !!v.oldApp, text: describeHolder(l, now) };
}

/** The files that wait for a decision on this branch, for a notice. Null: the list cannot be read. */
export function waitingFiles(projectRoot: string): WaitingFile[] | null {
  try {
    const all = readHeld(join(projectRoot, '_dream_context'));
    if (!all.length) return [];
    const branch = ask(projectRoot, ['symbolic-ref', '-q', '--short', 'HEAD'])?.trim();
    return branch ? heldOn(all, branch).map(({ path, reason }) => ({ path, reason })) : null;
  } catch { return null; }
}

/** Does anything wait for a sync here (D10)? A held file does not. Null: git did not answer. */
export function waitsToSync(projectRoot: string, now = Date.now()): boolean | null {
  return waits(gitFacts(projectRoot), lockOf(join(projectRoot, '_dream_context'), now));
}

function waits(g: GitFacts, lock: SyncHealth['lock']): boolean | null {
  if (lock?.stuck || (g.dirty ?? 0) > 0 || (g.ahead ?? 0) > 0 || (g.behind ?? 0) > 0) return true;
  return g.dirty === null ? null : false;
}

function autoSleepState(projectRoot: string, now: number): SyncHealth['autoSleep'] {
  const contextRoot = join(projectRoot, '_dream_context');
  try {
    const local = readBrainLocal(projectRoot);
    if (!isMemoryV2(contextRoot)) {
      const cfg = local?.autoSleep as { enabled?: boolean; approvedFingerprint?: string } | undefined;
      if (!cfg?.enabled) return 'off';
      return cfg.approvedFingerprint === currentAutoSleepFingerprint(projectRoot) ? 'ok' : 'consent';
    }
    const auto = resolveAutoSleep(local);
    if (!auto.enabled) return 'off';
    const state = JSON.parse(readFileSync(join(contextRoot, 'state', '.sleep.json'), 'utf-8')) as SleepState;
    const last = Date.parse(state.last_consolidated_at ?? '');
    if (!Number.isFinite(last) || now - last < NOT_THROUGH_MS) return 'ok';
    return currentSleepScore(contextRoot, state, new Date(now)).score > auto.trigger ? 'stalled' : 'ok';
  } catch { return 'ok'; }
}

function keptCount(contextRoot: string): number {
  let n = 0;
  try { for (const day of readdirSync(keptRoot(contextRoot))) { try { n += readdirSync(join(keptRoot(contextRoot), day)).length; } catch { /* not a folder */ } } } catch { /* none */ }
  return n;
}

export function readSyncHealth(projectRoot: string, now = Date.now()): SyncHealth {
  const contextRoot = join(projectRoot, '_dream_context');
  const local = readBrainLocal(projectRoot);
  const lock = lockOf(contextRoot, now);
  const g = gitFacts(projectRoot);
  let leftovers = 0;
  try { leftovers = readdirSync(syncDir(contextRoot)).filter((n) => n === 'report.json' || /\.(base|ours|theirs)\.md$/.test(n)).length; } catch { /* none */ }
  return {
    lock,
    lastFullSyncAt: local?.lastFullSyncAt ?? null,
    ahead: g.ahead, behind: g.behind, unmerged: g.unmerged,
    oldMerge: local?.pendingAgentMerge === true || ((g.unmerged ?? 0) > 0 && readConflictReport(contextRoot) !== null),
    held: g.held === null ? null : { count: g.held.length, oldest: g.held.map((h) => h.since).sort()[0] ?? null, keptOut: g.held.filter((h) => h.reason === 'kept-out').length },
    kept: keptCount(contextRoot),
    leftovers,
    autoSleep: autoSleepState(projectRoot, now),
    waits: waits(g, lock),
  };
}

export interface SyncProblem { code: 'lock' | 'old-merge' | 'auto-sleep' | 'not-through' | 'held-unreadable' | 'unmerged'; text: string; fix: string }

const days = (ms: number): string => (ms < 48 * 60 * 60_000 ? `${Math.round(ms / 3_600_000)} hours` : `${Math.floor(ms / 86_400_000)} days`);

/** What is wrong, each with the one command that settles it. Held files are never in it. */
export function syncProblems(h: SyncHealth, now = Date.now()): SyncProblem[] {
  const out: SyncProblem[] = [];
  if (h.lock?.stuck) {
    out.push({ code: 'lock', text: `The brain lock is stuck: ${h.lock.text}.`, fix: h.lock.oldApp ? 'Restart the dreamcontext app' : 'dreamcontext brain sync' });
  }
  if (h.oldMerge) out.push({ code: 'old-merge', text: `A team merge an older version left waits${h.unmerged ? ` (${h.unmerged} file${h.unmerged === 1 ? '' : 's'} unmerged)` : ''}.`, fix: 'dreamcontext brain sync' });
  else if (h.unmerged) out.push({ code: 'unmerged', text: `${h.unmerged} file${h.unmerged === 1 ? ' is' : 's are'} unmerged: a git merge is open in this folder, so nothing syncs.`, fix: 'git merge --continue' });
  if (h.held === null) out.push({ code: 'held-unreadable', text: 'The list of held files cannot be read, so nothing is sent.', fix: 'dreamcontext brain held list' });
  if (h.autoSleep === 'consent') out.push({ code: 'auto-sleep', text: 'Auto sleep is on but waits for its approval again, so no sleep starts.', fix: 'dreamcontext sleep auto on' });
  if (h.autoSleep === 'stalled') out.push({ code: 'auto-sleep', text: 'Auto sleep is on and the score is over its trigger, but no sleep ran for over a day.', fix: 'dreamcontext sleep start' });
  if (h.lastFullSyncAt !== null && now - h.lastFullSyncAt >= NOT_THROUGH_MS && h.waits === true) {
    out.push({ code: 'not-through', text: `The brain sync has not gone through for ${days(now - h.lastFullSyncAt)} and something waits.`, fix: 'dreamcontext brain sync' });
  }
  return out;
}

/**
 * The snapshot's one line (nothing on a healthy brain, nothing about held files): a stuck lock, an
 * older version's open merge, a stalled auto sleep, a sync not through for 24 hours. The cheap
 * reads first; git is asked only when one of them can matter. Never throws.
 */
export function syncSnapshotLine(projectRoot: string, now = Date.now()): string | null {
  try {
    const contextRoot = join(projectRoot, '_dream_context');
    const local = readBrainLocal(projectRoot);
    const late = typeof local?.lastFullSyncAt === 'number' && now - local.lastFullSyncAt >= NOT_THROUGH_MS;
    const auto = autoSleepState(projectRoot, now);
    const some = late || auto === 'consent' || auto === 'stalled' || local?.pendingAgentMerge === true
      || existsSync(join(syncDir(contextRoot), 'report.json')) || !!lockOf(contextRoot, now)?.stuck;
    if (!some) return null;
    const wanted = syncProblems(readSyncHealth(projectRoot, now), now).filter((p) => ['lock', 'old-merge', 'auto-sleep', 'not-through'].includes(p.code));
    return wanted.length ? `> ⚠ Brain sync: ${wanted.map((p) => `${p.text} Fix: ${p.fix.startsWith('dreamcontext') ? `\`${p.fix}\`` : p.fix}.`).join(' ')}` : null;
  } catch { return null; }
}
