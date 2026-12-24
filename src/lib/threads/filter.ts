/**
 * THE feed filter (C2): which posts a channel, the Unreads toggle and the All filters show. Pure and
 * import-free on purpose: the server filters `GET /api/threads?…` with it and the dashboard filters
 * the All list it already holds with it, so a channel opens at once and never shows a different set.
 */

export interface FeedFilters {
  /** A channel id; absent or `all`: every post. */
  channel?: string;
  unread?: boolean;
  priority?: boolean;
  /** A vault name. */
  project?: string;
  /** An author slug (`_super` included), an author kind, `<kind>:<slug>`, or `agent:<slug>` (the
   *  agent, whichever automation it ran as); any of them may end `@<project>` to name one project's. */
  from?: string;
}

/** What the filter reads of a post (the server's and the dashboard's `FeedPost` both fit). */
export interface FilterablePost {
  channel: string | null;
  unread: boolean;
  priority: string;
  project: string;
  author: { kind: string; slug: string; agent?: string };
}

export function matchesFeedFilters(p: FilterablePost, f: FeedFilters | undefined): boolean {
  if (!f) return true;
  if (f.channel && f.channel !== 'all' && p.channel !== f.channel) return false;
  if (f.unread && !p.unread) return false;
  if (f.priority && p.priority !== 'priority') return false;
  if (f.project && p.project !== f.project) return false;
  if (f.from && !fromMatches(p, f.from)) return false;
  return true;
}

/** The author filter. `agent:<slug>` is the agent behind a post: a member or global agent by its
 *  slug, and every run of an automation that calls it (the From menu's one row per agent). */
function fromMatches(p: FilterablePost, from: string): boolean {
  const at = from.indexOf('@');
  const who = at < 0 ? from : from.slice(0, at);
  if (at >= 0 && p.project !== from.slice(at + 1)) return false;
  const a = p.author;
  if (who.startsWith('agent:')) return a.kind !== 'super' && a.kind !== 'owner' && (a.agent ?? a.slug) === who.slice(6);
  return a.slug === who || a.kind === who || `${a.kind}:${a.slug}` === who;
}
