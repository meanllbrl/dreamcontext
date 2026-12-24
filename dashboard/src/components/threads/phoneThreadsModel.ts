/**
 * The phone's Threads as a chat list (threads-sohbet-listesi C6, D7-D10): one conversation per
 * AGENT, the way WhatsApp lists its contacts. Pure: the posts come from the same feed the Mac's
 * Threads reads, and the read state is the same, so the two never disagree.
 *
 * Grouping (D7): a Super post goes to its project's Super row; a member's or a global agent's post
 * to that agent; a routine run that calls an agent (`author.agent`) to that agent; a run that calls
 * none to its project's Super (the Super set it up), and so does anything whose agent is not real
 * (`noAgent`, told by the server: a scheduled job that names only itself, a deleted agent). His own channel message goes to the first agent
 * he tagged in it (it is his side of that conversation); one that reached no one has no row.
 */
import { initials, isHidden, tintSlot, type FeedAuthor, type FeedPost, type FeedReply } from './threadsModel';

export type ThreadsAgentKind = 'super' | 'member' | 'global';

export interface ThreadsAgentRow {
  /** Stable: `super@<project>`, `member:<slug>@<project>`, `global:<slug>`. */
  id: string;
  kind: ThreadsAgentKind;
  /** The project the row lives in (a global agent: the project of its newest post). */
  vault: string;
  /** The agent's slug; null for a project's Super. */
  slug: string | null;
  name: string;
  /** The author whose face the row wears (its newest post's, a run's agent face included). */
  face: FeedAuthor;
  /** The newest post's words for the row's two lines. */
  last: { title: string; snippet: string; at: string; file?: true };
  /** Unread posts in this conversation. */
  unread: number;
  /** A post here waits on his yes (unread, or nothing said by him under it yet). */
  asking: boolean;
  /** Newest activity in the conversation (posts and what was said under them). */
  at: string;
  /** Its posts, oldest first. */
  posts: FeedPost[];
}

export const SNIPPET_MAX = 140;

export interface ConversationKey { id: string; kind: ThreadsAgentKind; vault: string; slug: string | null }

/**
 * The ONE place an agent becomes a conversation key (D7): its posts, a run that calls it, a reply it
 * writes and a hand-off to it all land here, so one agent is one row. A global agent keys by slug
 * across projects; a run's agent is global when the feed says so (`agentGlobal`) or when the same
 * feed holds that agent's own global posts (`globals`, an older server). null: his own words.
 */
export function authorKey(a: FeedAuthor, project: string, globals?: ReadonlySet<string>): ConversationKey | null {
  const agentKey = (slug: string, global: boolean): ConversationKey => (global
    ? { id: `global:${slug}`, kind: 'global', vault: project, slug }
    : { id: `member:${slug}@${project}`, kind: 'member', vault: project, slug });
  if (a.kind === 'super' || (a.noAgent && a.kind !== 'owner')) return { id: `super@${project}`, kind: 'super', vault: project, slug: null };
  if (a.kind === 'global') return agentKey(a.slug, true);
  if (a.kind === 'member') return agentKey(a.slug, false);
  if (a.kind === 'run') {
    return a.agent
      ? agentKey(a.agent, !!a.agentGlobal || !!globals?.has(a.agent))
      : { id: `super@${project}`, kind: 'super', vault: project, slug: null };
  }
  return null;
}

/** Which conversation a post belongs to; null: none (his message that reached no one). */
export function conversationOf(post: FeedPost, globals?: ReadonlySet<string>): ConversationKey | null {
  const own = authorKey(post.author, post.project, globals);
  if (own) return own;
  // His own message: the first agent he handed it to (target ids: super:<p>, member:<p>/<slug>, global:<slug>).
  for (const h of post.handed) {
    if (isHidden(h)) continue;
    const t = h.target;
    if (t.startsWith('super:')) { const p = t.slice(6); return { id: `super@${p}`, kind: 'super', vault: p, slug: null }; }
    if (h.noAgent) { const p = (t.startsWith('member:') && t.slice(7).split('/').slice(0, -1).join('/')) || post.project; return { id: `super@${p}`, kind: 'super', vault: p, slug: null }; }
    if (t.startsWith('global:')) { const s = t.slice(7); return { id: `global:${s}`, kind: 'global', vault: post.project, slug: s }; }
    if (t.startsWith('member:')) {
      const rest = t.slice(7);
      const slash = rest.indexOf('/');
      const p = slash < 0 ? post.project : rest.slice(0, slash);
      const s = slash < 0 ? rest : rest.slice(slash + 1);
      return { id: `member:${s}@${p}`, kind: 'member', vault: p, slug: s };
    }
  }
  return null;
}

/** The newest moment anything happened in a post (the post, a reply, a line he or it said). */
export function postActivity(post: FeedPost): string {
  let at = post.at;
  for (const r of post.replies) if (!isHidden(r) && r.at > at) at = r.at;
  for (const s of post.said ?? []) if (s.at > at) at = s.at;
  return at;
}

/** A post's row line: its title and a one-line cut of its body, markdown marks and tags dropped. */
export function snippetOf(post: FeedPost): { title: string; snippet: string } {
  const plain = post.body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const title = post.titleInBody ? '' : post.title.trim();
  let snippet = title && plain.startsWith(title) ? plain.slice(title.length).replace(/^[\s.:,-]+/, '') : plain;
  if (snippet.length > SNIPPET_MAX) snippet = `${snippet.slice(0, SNIPPET_MAX - 1).trimEnd()}…`;
  return { title, snippet };
}

function waitsOnHim(post: FeedPost): boolean {
  if (post.postKind !== 'needs-yes' || post.author.kind === 'owner' || post.channelArchived) return false;
  return !(post.said ?? []).some((s) => s.kind === 'owner');
}

/** A name for the row: the project for its Super (the Chats list's way), else the agent's own. */
function nameOf(kind: ThreadsAgentKind, vault: string, posts: readonly FeedPost[], slug: string | null): string {
  if (kind === 'super') return vault;
  // A run's author name is its agent's title (feed.ts); a member's is its own.
  for (let i = posts.length - 1; i >= 0; i--) {
    const a = posts[i].author;
    if (a.kind === 'member' || a.kind === 'global' || (a.kind === 'run' && a.agent)) return a.name;
  }
  return slug ?? vault;
}

/** The face a row wears: the Super's own post (it carries the project logo), else the newest
 *  agent post with a photo or a figure, else the newest agent post. */
function faceOf(kind: ThreadsAgentKind, agentPosts: readonly FeedPost[], newest: FeedPost, fallback: string): FeedAuthor {
  for (let i = agentPosts.length - 1; i >= 0; i--) {
    const a = agentPosts[i].author;
    if (kind === 'super' ? a.kind === 'super' || a.logo !== undefined : !!(a.photo || a.face)) return a;
  }
  return newest.author.kind === 'owner' ? { kind, slug: kind === 'super' ? '_super' : fallback, name: fallback } : newest.author;
}

/** The slugs this feed knows as GLOBAL agents (their own posts, or a run the server marked). */
export function globalSlugs(posts: readonly FeedPost[]): Set<string> {
  const out = new Set<string>();
  for (const p of posts) {
    if (p.author.noAgent) continue;
    if (p.author.kind === 'global') out.add(p.author.slug);
    else if (p.author.kind === 'run' && p.author.agent && p.author.agentGlobal) out.add(p.author.agent);
  }
  return out;
}

/**
 * The phone list (D7, D8): one row per agent; a row waiting on his yes first, then the newest
 * activity. `total` is the unread posts on the same feed, the Threads tab's own count.
 * With a `channel`: only the agents with posts in it, each row made of those posts alone (its name
 * and face still come from everything the agent wrote).
 */
export function threadsByAgent(posts: readonly FeedPost[], channel: string | null = null): { rows: ThreadsAgentRow[]; total: number } {
  const groups = new Map<string, { key: ConversationKey; posts: FeedPost[] }>();
  const globals = globalSlugs(posts);
  let total = 0;
  for (const p of posts) {
    if (p.unread) total += 1;
    const key = conversationOf(p, globals);
    if (!key) continue;
    const g = groups.get(key.id);
    if (g) g.posts.push(p);
    else groups.set(key.id, { key, posts: [p] });
  }
  const rows: ThreadsAgentRow[] = [];
  for (const { key, posts: every } of groups.values()) {
    every.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const list = channel === null ? every : every.filter((p) => p.channel === channel);
    if (!list.length) continue;
    const everyAgent = every.filter((p) => p.author.kind !== 'owner');
    // The row's words and face: its newest post an agent wrote (his own messages are his side).
    const agentPosts = list.filter((p) => p.author.kind !== 'owner');
    const newest = agentPosts[agentPosts.length - 1] ?? list[list.length - 1];
    const { title, snippet } = snippetOf(newest);
    const vault = key.kind === 'global' ? newest.project : key.vault;
    rows.push({
      id: key.id,
      kind: key.kind,
      vault,
      slug: key.slug,
      name: nameOf(key.kind, vault, everyAgent, key.slug),
      face: faceOf(key.kind, everyAgent, newest, key.slug ?? vault),
      last: { title, snippet, at: newest.at, ...(newest.files?.length ? { file: true as const } : {}) },
      unread: list.filter((p) => p.unread).length,
      asking: list.some(waitsOnHim),
      at: list.reduce((m, p) => { const a = postActivity(p); return a > m ? a : m; }, ''),
      posts: list,
    });
  }
  rows.sort((a, b) => (a.asking !== b.asking ? (a.asking ? -1 : 1) : a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return { rows, total };
}

/** The search over name, project, title and body (pure). */
export function filterRows(rows: readonly ThreadsAgentRow[], words: readonly string[]): ThreadsAgentRow[] {
  return rows.filter((r) => {
    if (!words.length) return true;
    const hay = [r.name, r.vault, ...r.posts.map((p) => `${p.project} ${p.title} ${p.body}`)].join(' ').toLocaleLowerCase();
    return words.every((w) => hay.includes(w.toLocaleLowerCase()));
  });
}

// ─── Inside a conversation (D9) ─────────────────────────────────────────────

export type ConversationItem =
  | { kind: 'day'; key: string; at: string }
  | { kind: 'unread'; key: string; count: number }
  | { kind: 'post'; key: string; post: FeedPost }
  /** `post`: his own post (its first bubble, which opens its thread); `seen`: this bubble is where
   *  that unread post goes read on screen. */
  | { kind: 'mine'; key: string; at: string; text: string; ref: string; post?: FeedPost; seen?: SeenMark }
  /** `project`: where the reply was written (who spoke is told by `authorKey`). */
  | { kind: 'reply'; key: string; at: string; text: string; author: FeedAuthor; project: string; ref: string; files?: string[]; seen?: SeenMark };

/** The post a bubble marks read when it is on screen (the card's `data-seen-*` pair). */
export interface SeenMark { ref: string; last: string }

const dayOf = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/** When an unread post's news shows: an agent's post at its card, his own post at the newest thing
 *  said under it (the answer is the news, not his words). */
const newsAt = (p: FeedPost): string => (p.author.kind === 'owner' ? postActivity(p) : p.at);

/** Where the "N unread" divider goes and what it says: the unread post whose news shows first,
 *  and the count of EVERY unread post here (the row's own pill counts the same set). */
export interface UnreadMark { ref: string; count: number }
export function unreadMark(posts: readonly FeedPost[]): UnreadMark | null {
  const unread = posts.filter((p) => p.unread);
  if (!unread.length) return null;
  const first = unread.reduce((m, p) => (newsAt(p) < newsAt(m) ? p : m));
  return { ref: first.ref, count: unread.length };
}

/**
 * A conversation as WhatsApp draws one: oldest first, a day pill at each new day, ONE "N unread"
 * divider above the first unread post (`unreadFrom` pins it where it was when he opened it, so
 * posts going read never move it); the agent's posts as cards, his own words as his bubbles, and
 * the agent's replies under its posts as its bubbles, each at its own time.
 *
 * Every unread post has exactly ONE item that marks it read on screen (AC8): an agent's post its
 * card; his own post the newest bubble under it (the answer), else his own bubble (a refused or
 * silent hand-off still goes read). The divider sits above the anchor post's marking item.
 */
export function conversationItems(posts: readonly FeedPost[], unreadFrom?: UnreadMark | null): ConversationItem[] {
  type Ev = { at: string; item: ConversationItem };
  const evs: Ev[] = [];
  for (const p of posts) {
    const own: Ev[] = [];
    if (p.author.kind === 'owner') {
      const text = (p.titleInBody ? p.body : [p.title, p.body].filter(Boolean).join('\n\n')).trim();
      own.push({ at: p.at, item: { kind: 'mine', key: `mine:${p.ref}`, at: p.at, text, ref: p.ref, post: p } });
    } else {
      own.push({ at: p.at, item: { kind: 'post', key: p.ref, post: p } });
    }
    (p.said ?? []).forEach((s, i) => {
      const text = s.text?.trim();
      if (!text) return;
      if (s.kind === 'owner') own.push({ at: s.at, item: { kind: 'mine', key: `said:${p.ref}:${i}`, at: s.at, text, ref: p.ref } });
      else own.push({ at: s.at, item: { kind: 'reply', key: `said:${p.ref}:${i}`, at: s.at, text, author: p.author, project: p.project, ref: p.ref } });
    });
    for (const r of p.replies) {
      if (isHidden(r) || !r.text.trim()) continue;
      const reply = r as FeedReply;
      if (reply.author.kind === 'owner') { own.push({ at: reply.at, item: { kind: 'mine', key: `reply:${reply.ref}:${reply.id}`, at: reply.at, text: reply.text.trim(), ref: p.ref } }); continue; }
      own.push({ at: reply.at, item: { kind: 'reply', key: `reply:${reply.ref}:${reply.id}`, at: reply.at, text: reply.text.trim(), author: reply.author, project: reply.project, ref: p.ref, ...(reply.files?.length ? { files: reply.files } : {}) } });
    }
    if (p.unread && p.author.kind === 'owner') {
      const newest = own.reduce((m, e) => (e.at >= m.at ? e : m));
      if (newest.item.kind === 'mine' || newest.item.kind === 'reply') newest.item.seen = { ref: p.ref, last: p.lastId };
    }
    evs.push(...own);
  }
  evs.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const pin = unreadFrom === undefined ? unreadMark(posts) : unreadFrom;
  const anchor = pin?.ref ?? null;
  const unreadCount = pin?.count ?? 0;
  const marks = (it: ConversationItem): string | null => (it.kind === 'post' ? it.post.ref : it.kind === 'mine' || it.kind === 'reply' ? it.seen?.ref ?? null : null);
  const out: ConversationItem[] = [];
  let lastDay = '';
  let divided = false;
  for (const ev of evs) {
    const day = dayOf(ev.at);
    if (day !== lastDay) { out.push({ kind: 'day', key: `day:${day}`, at: ev.at }); lastDay = day; }
    if (anchor && !divided && marks(ev.item) === anchor) { out.push({ kind: 'unread', key: 'unread', count: Math.max(1, unreadCount) }); divided = true; }
    out.push(ev.item);
  }
  return out;
}

/** Whether a reply bubble's author is someone other than the row's own agent (then it wears a name). */
export function isOtherSpeaker(row: Pick<ThreadsAgentRow, 'id'>, author: FeedAuthor, project: string, globals?: ReadonlySet<string>): boolean {
  const k = authorKey(author, project, globals);
  return !k || k.id !== row.id;
}

/** The post a reply from the composer answers: the conversation's newest agent post. */
export function replyTarget(posts: readonly FeedPost[]): FeedPost | null {
  for (let i = posts.length - 1; i >= 0; i--) if (posts[i].author.kind !== 'owner') return posts[i];
  return posts.length ? posts[posts.length - 1] : null;
}

/** Who answers what he writes under a post with no real agent behind it: its project's Super, named
 *  outright (the finished job or the deleted agent could not). Undefined: the post's own author,
 *  a run that still waits for his answer included. */
export function superInstead(post: Pick<FeedPost, 'author' | 'project' | 'runWaits'>): string | undefined {
  return post.author.noAgent && !post.runWaits ? `super:${post.project}` : undefined;
}

/** Whom the conversation's box names (pure): the conversation's own agent, unless the server says a
 *  reply that names no one reaches someone else there (he gave another agent a job under that post).
 *  A send that names its target outright (`to`, {@link superInstead}) is never the server's pick. */
export function replyName(rowName: string, to: string | undefined, replyTo: { name: string; author?: boolean } | null | undefined): string {
  return to || !replyTo || replyTo.author ? rowName : replyTo.name;
}

/** A face for a row with no photo: its initials on a stable tint (the Threads face rule). */
export function rowInitials(name: string): { initials: string; tint: number } {
  return { initials: initials(name), tint: tintSlot(name) };
}
