/**
 * "When every account is out → Continue at reset" (Settings → Models → a tool → Limit rules).
 *
 * A chat that hit the wall on every account of its tool is told when the earliest window
 * reopens (`all_exhausted`, `earliestResetAt`). Under the tool's `continue` rule
 * (`account-rules.ts`, never the default) the pane arms ONE timer for that reset plus a minute;
 * when it fires the chat goes on by itself, but only if the pane is still alive, idle, and the
 * owner has not written since it was armed. Any owner message cancels it, and so does closing
 * the pane. Under `stop` nothing is ever armed.
 *
 * Kept free of the route so its three guarantees (arm, cancel, fire) are tested on their own.
 */

/** The margin after the reported reset: a window reported as reopening at T is not always open at T. */
export const RESUME_GRACE_MS = 60_000;

/** What the chat is told when it goes on by itself. */
export const RESET_CONTINUE_TEXT =
  'The usage limit that stopped this chat has reset. '
  + 'Continue exactly where you stopped; do not redo finished work.';

export interface ResumeAtResetDeps {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** The pane's child is still running. */
  alive: () => boolean;
  /** No turn is running and no account switch is pending. */
  idle: () => boolean;
  /** Increases with every owner message the pane sends. */
  ownerSeq: () => number;
}

export interface ResumeAtReset {
  /** Arm for `until` (epoch ms). Replaces an earlier arming. False when `until` is unusable. */
  arm: (until: number, fire: () => void) => boolean;
  cancel: () => void;
  armed: () => boolean;
  /** When the armed timer fires (epoch ms), or null when nothing is armed. */
  firesAt: () => number | null;
}

export function createResumeAtReset(deps: ResumeAtResetDeps): ResumeAtReset {
  let handle: unknown = null;
  let at: number | null = null;
  const cancel = (): void => {
    if (handle !== null) deps.clearTimer(handle);
    handle = null;
    at = null;
  };
  return {
    arm(until, fire) {
      cancel();
      if (!Number.isFinite(until) || until <= 0) return false;
      const seq = deps.ownerSeq();
      const delay = Math.max(0, until + RESUME_GRACE_MS - deps.now());
      at = deps.now() + delay;
      handle = deps.setTimer(() => {
        handle = null;
        at = null;
        if (!deps.alive() || !deps.idle() || deps.ownerSeq() !== seq) return;
        fire();
      }, delay);
      return true;
    },
    cancel,
    armed: () => handle !== null,
    firesAt: () => at,
  };
}

/**
 * Does a pane go on by itself at the reset? A Super Agent and its children always do (owner
 * rule, 2026-11-27: a usage limit never makes work wait; nativeminds' Super sat stopped past its
 * 17:10 reset until he typed): they work while he is away, which is the whole point of them. A
 * chat he drives follows its tool's "When every account is out" rule (`stop` by default).
 */
export function continuesAtReset(pane: { superWork: boolean; rule: 'stop' | 'continue' | undefined }): boolean {
  return pane.superWork || pane.rule === 'continue';
}

/**
 * The longest a pane with no window is kept alive only to resume at its reset. A Super or a child
 * whose window is closed (or that never had one) is ended after a quiet spell; while it is armed
 * to resume within this long, that end waits for the resume instead, so a 5-hour wall goes on by
 * itself with nobody at the Mac. A STATED wall further off (a weekly one) does not hold a process
 * for days: it is ended as before, and nothing resumes it until a turn or event wakes the Super.
 * A wall known only by guess re-arms ~20 minutes out each time, so it is held until it opens.
 */
export const RESUME_HOLD_MAX_MS = 6 * 3_600_000;

/** Keep a quiet pane with no window alive because its resume is due soon? */
export function holdsForResume(firesAt: number | null, now: number): boolean {
  return firesAt !== null && firesAt - now <= RESUME_HOLD_MAX_MS;
}

/**
 * Arm on a refusal's reset? Only a reset the API stated, except for Super work, which arms on an
 * estimated one too: at the fire the account is decided again (a wall the records still hold
 * re-arms and sends nothing). Each guess costs at most one refused turn, which records the wall
 * again and re-arms, so a wall known only by guess is tried about every 20 minutes until it opens.
 */
export function armsOnRefusal(refusal: { estimated?: boolean }, superWork: boolean): boolean {
  return !refusal.estimated || superWork;
}
