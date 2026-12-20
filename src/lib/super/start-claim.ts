/**
 * One start per delegated job (field 2026-11-30, 02:45): one `super delegate --job sleep`
 * answered `pending`; the window opened it late (recorded at 23:46:41Z), which dropped its
 * `starting` entry, and the same job delegated again one second later passed every check: two
 * children ran one sleep. A start is claimed here, at ONE layer, by two keys:
 *
 *  - the JOB (`jobKey`: `sleep` for a sleep job, else a hash of its prompt): held in memory from
 *    the call's check until the call ends (by then the child is recorded with the same key, or
 *    the start is pending in `startingJobs`, matched by the same key until its late answer is
 *    handled); the recorded key keeps it while the child runs.
 *  - the CHILD's conversation id the server names (`childId`): exactly one of the window's spawn
 *    or the server's own start without a window takes it, whichever comes first; the other one
 *    is refused (a late window never opens a second copy, the fallback never twins the window's).
 *
 * In memory: a claim lives as long as the server that holds the wait. Synchronous check-and-set,
 * so no await can slip between a check and its claim.
 */
import { createHash } from 'node:crypto';

/** The record's `jobKey` shape: `sleep`, or 16 hex of the prompt's hash. */
export const JOB_KEY_RE = /^(?:sleep|[0-9a-f]{16})$/;

/** The job's identity: a sleep job is one per Super whatever its words; else its prompt. */
export function jobKeyOf(job: { prompt: string; sleep?: boolean }): string {
  if (job.sleep) return 'sleep';
  return createHash('sha256').update(job.prompt.trim()).digest('hex').slice(0, 16);
}

const jobClaims = new Map<string, Set<string>>();

/** Claim `jobKey` for this super (`key`); false when a call for the same job is in flight. */
export function claimJob(key: string, jobKey: string): boolean {
  const set = jobClaims.get(key) ?? new Set<string>();
  if (set.has(jobKey)) return false;
  set.add(jobKey);
  jobClaims.set(key, set);
  return true;
}

export function releaseJob(key: string, jobKey: string): void {
  const set = jobClaims.get(key);
  if (!set) return;
  set.delete(jobKey);
  if (!set.size) jobClaims.delete(key);
}

export type ChildClaimant = 'window' | 'headless';
interface ChildClaim { by: ChildClaimant | null; until: number; sleep: boolean }
const childClaims = new Map<string, ChildClaim>();

function prune(now: number): void {
  for (const [id, c] of childClaims) if (c.until <= now) childClaims.delete(id);
}

/**
 * A delegate named `childId` for its child: until `until`, one start may take it. `sleep` marks
 * a `delegate --job sleep` child, read by its spawn before its record lands (plan
 * baslangic-baglami D1: a sleep child opens with the full snapshot and today's tools).
 */
export function expectDelegatedChild(childId: string, until: number, now = Date.now(), o: { sleep?: boolean } = {}): void {
  prune(now);
  childClaims.set(childId, { by: null, until, sleep: o.sleep === true });
}

/** Was `childId` delegated as a sleep job? Read from the pending claim only (no disk). */
export function delegatedChildIsSleep(childId: string): boolean {
  return !!childId && childClaims.get(childId)?.sleep === true;
}

/**
 * Take `childId` for `by`. True when it is not a delegated child (nothing to guard), still free,
 * or already this claimant's (a reconnect); false when the other start took it first.
 */
export function claimDelegatedChild(childId: string, by: ChildClaimant, now = Date.now()): boolean {
  const c = childClaims.get(childId);
  if (!c || c.until <= now) return true;
  if (c.by === null) { c.by = by; return true; }
  return c.by === by;
}

/** Who took `childId` (null: free, or not a delegated child). */
export function delegatedChildClaimant(childId: string): ChildClaimant | null {
  const c = childClaims.get(childId);
  return c && c.until > Date.now() ? c.by : null;
}

/** Test seam. */
export function _resetStartClaimsForTests(): void {
  jobClaims.clear();
  childClaims.clear();
}
