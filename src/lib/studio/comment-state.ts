/**
 * Where a Studio comment stands, one rule for the CLI, the server's rows and the screen (report of
 * 2026-12-23: any new version made every sent comment read "Done"). A version settles only the
 * comments it NAMES, and never one whose question to the owner is unanswered. Nothing here closes
 * a comment: only `resolvedAt` does. Pure, so the dashboard imports it too.
 */

type By = 'owner' | 'agent' | 'guest';

/** What the rule reads of a comment. */
export interface StateComment {
  id: string;
  by?: By;
  at: string;
  resolvedAt?: string;
  /** When it was last reopened: a "not done yet", so versions before it settle nothing. */
  reopenedAt?: string;
  /** `ownerAnswer`: the agent wrote down what the owner answered in chat. */
  replies: readonly { by: By; at: string; ownerAnswer?: boolean }[];
}

/** What the rule reads of a version. */
export interface StateVersion { n: number; at: string; comment?: string; comments?: readonly string[] }

/**
 * `closed`: resolved. `done`: a version that names it landed after the last word to the agent.
 * `waiting`: the agent wrote last, the owner's answer is next. `open`: still the agent's to take up.
 */
export type CommentState = { state: 'closed' | 'waiting' | 'open' } | { state: 'done'; by: number };

/** Every comment a version names (`comment` alone on versions made before `comments`). */
export function namedComments(v: Pick<StateVersion, 'comment' | 'comments'>): string[] {
  const list = Array.isArray(v.comments) ? v.comments : [];
  return [...new Set([...(v.comment ? [v.comment] : []), ...list])];
}

const ms = (iso: string) => Date.parse(iso) || 0;

export function commentState(c: StateComment, versions: readonly StateVersion[]): CommentState {
  if (c.resolvedAt) return { state: 'closed' };
  // The thread as words, the comment itself the first; an answer the agent noted down is the owner's.
  const words = [{ by: c.by ?? 'owner', at: ms(c.at) }, ...c.replies.map((r) => ({ by: r.ownerAnswer ? 'owner' : r.by, at: ms(r.at) }))];
  const lastHuman = Math.max(0, ms(c.reopenedAt ?? ''), ...words.filter((w) => w.by !== 'agent').map((w) => w.at));
  const unanswered = words.filter((w) => w.by === 'agent' && w.at > lastHuman);
  for (const v of versions) {
    const landed = ms(v.at);
    if (landed < lastHuman || !namedComments(v).includes(c.id)) continue;
    // The agent wrote before this version and the owner has not answered: still his to answer.
    if (unanswered.some((w) => w.at < landed)) continue;
    return { state: 'done', by: v.n };
  }
  return { state: unanswered.length ? 'waiting' : 'open' };
}

/** A sent batch: how many are settled (done or closed), and which the agent still has to take up. */
export function batchProgress(ids: readonly string[], comments: readonly StateComment[], versions: readonly StateVersion[]): { total: number; done: number; left: string[] } {
  const out = { total: 0, done: 0, left: [] as string[] };
  for (const c of comments) {
    if (!ids.includes(c.id)) continue;
    out.total += 1;
    const s = commentState(c, versions).state;
    if (s === 'done' || s === 'closed') out.done += 1;
    else if (s === 'open') out.left.push(c.id);
  }
  return out;
}
