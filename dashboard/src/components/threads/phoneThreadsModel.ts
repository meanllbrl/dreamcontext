/**
 * The phone's Threads tab, Slack's way (threads-telefon-slack C1-C3): the home's rows and counts
 * (`homeModel`), the posts of the place he opened (`placePosts`: a channel, Unreads, All posts,
 * Sent, one agent), the search (`searchPosts`), and one conversation per AGENT. Pure: the posts come
 * from the same feed the Mac's Threads reads, and the read state is the same, so the two never disagree.
 *
 * Grouping (D7): a Super post goes to its project's Super row; a member's or a global agent's post
 * to that agent; a routine run that calls an agent (`author.agent`) to that agent; a run that calls
 * none to its project's Super (the Super set it up), and so does anything whose agent is not real
 * (`noAgent`, told by the server: a scheduled job that names only itself, a deleted agent). His own channel message goes to the first agent
 * he tagged in it (it is his side of that conversation); one that reached no one has no row.
 */
import { foldCase, highlight } from '../sleepy/phoneList';
import {
  channelDisplay, initials, isHidden, localDay, openQuestions, postChannel, questionStates, stillAsks, tintSlot,
  type ChannelSummary, type FeedAuthor, type FeedPost, type FeedReply, type QuestionState, type UnreadSummary,
} from './threadsModel';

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
  /** A post here still waits on his yes (`questionStates`). */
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

/** A post's body as plain words: markdown marks and tags dropped, on one line. */
export function plainBody(post: Pick<FeedPost, 'body'>): string {
  return post.body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A post's row line: its title and a one-line cut of its body. */
export function snippetOf(post: FeedPost): { title: string; snippet: string } {
  const plain = plainBody(post);
  const title = post.titleInBody ? '' : post.title.trim();
  let snippet = title && plain.startsWith(title) ? plain.slice(title.length).replace(/^[\s.:,-]+/, '') : plain;
  if (snippet.length > SNIPPET_MAX) snippet = `${snippet.slice(0, SNIPPET_MAX - 1).trimEnd()}…`;
  return { title, snippet };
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
 * One row per agent (D7), newest activity first. `total` is the unread posts on the same feed, the
 * Threads tab's own count.
 */
export function threadsByAgent(posts: readonly FeedPost[], states: ReadonlyMap<string, QuestionState> = questionStates(posts)): { rows: ThreadsAgentRow[]; total: number } {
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
  for (const { key, posts: list } of groups.values()) {
    list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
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
      name: nameOf(key.kind, vault, agentPosts, key.slug),
      face: faceOf(key.kind, agentPosts, newest, key.slug ?? vault),
      last: { title, snippet, at: newest.at, ...(newest.files?.length ? { file: true as const } : {}) },
      unread: list.filter((p) => p.unread).length,
      asking: list.some((p) => stillAsks(p, states)),
      at: list.reduce((m, p) => { const a = postActivity(p); return a > m ? a : m; }, ''),
      posts: list,
    });
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return { rows, total };
}

// ─── The home (C1) ──────────────────────────────────────────────────────────

/** A direct line to an agent. `badge`: its unread posts that count on no channel (D2); `unread` is
 *  every unread post in the conversation, what its New line counts. */
export interface HomeDm extends ThreadsAgentRow { badge: number }
export interface HomeChannel { id: string; name: string; unread: number }
export interface HomeModel {
  /** Every question that waits on his yes, newest first. */
  asks: FeedPost[];
  /** Agents with a badge, newest activity first; an agent here is not drawn again in `dms`. */
  unreadDms: HomeDm[];
  /** Every open channel, in the server's order (as on the Mac). */
  channels: HomeChannel[];
  dms: HomeDm[];
  /** null: the request that holds it has not answered, so nothing is claimed. */
  tiles: { unread: number | null; today: number | null; onIt: number | null };
}

/**
 * The home's rows and counts. ONE unread post has ONE badge (D2): in an open channel it counts on
 * that channel; with no channel, or in an archived or unknown one, on its agent's row. So the badges
 * add up to the unread posts that have a row (his message that reached no one has none: it shows in
 * Unreads and All posts only). While the feed is on its way (`posts` null) the channels stand with
 * the summary's own counts.
 */
export function homeModel(
  posts: readonly FeedPost[] | null, summary: UnreadSummary | undefined,
  states?: ReadonlyMap<string, QuestionState>, now: Date = new Date(),
): HomeModel {
  const list = posts ?? [];
  const known = summary?.channels ?? [];
  // Before the summary comes, a channel's own post is still a channel's, never an agent's badge.
  const inChannel = (p: FeedPost): boolean => (summary ? postChannel(p, known) !== null : !!p.channel && !p.channelArchived);
  const asked = states ?? questionStates(list);
  const { rows, total } = threadsByAgent(list, asked);
  const dms = rows.map((r): HomeDm => ({ ...r, badge: r.posts.filter((p) => p.unread && !inChannel(p)).length }));
  const perChannel = new Map<string, number>();
  for (const p of list) if (p.unread && p.channel) perChannel.set(p.channel, (perChannel.get(p.channel) ?? 0) + 1);
  const today = localDay(now.toISOString());
  return {
    asks: openQuestions(list, asked),
    unreadDms: dms.filter((d) => d.badge > 0),
    channels: known.filter((c) => !c.archived).map((c) => ({ id: c.id, name: channelDisplay(c.name), unread: posts ? perChannel.get(c.id) ?? 0 : c.unread })),
    dms: dms.filter((d) => d.badge === 0),
    tiles: { unread: posts ? total : summary?.count ?? null, today: posts && list.filter((p) => localDay(p.at) === today).length, onIt: posts && onItCount(list) },
  };
}

/** The jobs he handed out in his own messages that are not answered yet. */
export function onItCount(posts: readonly FeedPost[]): number {
  let n = 0;
  for (const p of posts) {
    if (p.author.kind !== 'owner') continue;
    for (const h of p.handed) if (!isHidden(h) && h.intent === 'job' && (h.state === 'sent' || h.state === 'queued' || h.state === 'on-it')) n += 1;
  }
  return n;
}

// ─── A place: what he opened from the home (C2) ─────────────────────────────

export type ThreadsPlace = { kind: 'channel'; id: string } | { kind: 'unreads' } | { kind: 'all' } | { kind: 'sent' } | { kind: 'agent'; id: string };

/**
 * The posts of a place, a slice of the one LIVE All feed. Unreads: the posts unread now plus the
 * ones this visit already showed (`kept`), so a post that went read, or that he answered, stays
 * where it was and shows its new reply until he leaves.
 */
export function placePosts(posts: readonly FeedPost[], place: ThreadsPlace, kept: ReadonlySet<string> = new Set()): FeedPost[] {
  switch (place.kind) {
    case 'channel': return posts.filter((p) => p.channel === place.id);
    case 'unreads': return posts.filter((p) => p.unread || kept.has(p.ref));
    case 'sent': return posts.filter((p) => p.author.kind === 'owner');
    case 'agent': { const globals = globalSlugs(posts); return posts.filter((p) => conversationOf(p, globals)?.id === place.id); }
    default: return [...posts];
  }
}

// ─── The search (C3) ────────────────────────────────────────────────────────

/** Does this text hold every word? Both sides folded (`foldCase`: İ, I and ı are one letter). */
export function matchesWords(text: string, words: readonly string[]): boolean {
  const hay = foldCase(text);
  return words.every((w) => hay.includes(foldCase(w)));
}

/** The posts that hold every word in their title, body, author, project or channel, newest first. */
export function searchPosts(posts: readonly FeedPost[], words: readonly string[], channels: readonly ChannelSummary[] = []): FeedPost[] {
  if (!words.length) return [];
  const names = new Map(channels.map((c) => [c.id, c.name]));
  return posts
    .filter((p) => matchesWords([p.title, p.body, p.author.name, p.project, p.channel ? `#${names.get(p.channel) ?? p.channel}` : ''].join(' '), words))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** How much of the body a result keeps in front of the first hit. */
const HIT_LEAD = 30;
/** A result's body line: cut so that the first hit is in the two lines it draws. */
export function hitSnippet(post: FeedPost, words: readonly string[]): string {
  const { snippet } = snippetOf(post);
  if (!words.length || highlight(snippet.slice(0, 60), words).some((r) => r.hit)) return snippet;
  const plain = plainBody(post);
  const runs = highlight(plain, words);
  if (!runs.some((r) => r.hit)) return snippet;
  let at = 0;
  for (const r of runs) { if (r.hit) break; at += r.text.length; }
  let from = Math.max(0, at - HIT_LEAD);
  if (from > 0) { const gap = plain.indexOf(' ', from); if (gap >= 0 && gap < at) from = gap + 1; }
  const cut = plain.slice(from, from + SNIPPET_MAX).trimEnd();
  return `${from > 0 ? '…' : ''}${cut}${from + SNIPPET_MAX < plain.length ? '…' : ''}`;
}

/** The chat of the agent that wrote something: its project and slug (null: the project's Super);
 *  null for his own words. */
export function chatOf(author: FeedAuthor, project: string, globals?: ReadonlySet<string>): { vault: string; slug: string | null } | null {
  const k = authorKey(author, project, globals);
  return k ? { vault: k.vault, slug: k.slug } : null;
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
 * A conversation in one stream: oldest first, a day divider at each new day, ONE New line above the
 * first unread post (`unreadFrom` pins it where it was when he opened it, so posts going read never
 * move it); the agent's posts, his own words, and the replies under its posts, each a row at its
 * own time.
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

/** The post a reply from the composer answers: the conversation's newest agent post. */
export function replyTarget(posts: readonly FeedPost[]): FeedPost | null {
  for (let i = posts.length - 1; i >= 0; i--) if (posts[i].author.kind !== 'owner') return posts[i];
  return posts.length ? posts[posts.length - 1] : null;
}

/** Who answers what he writes under a post with no real agent behind it: its project's Super, named
 *  outright (the finished job or the deleted agent could not). Undefined: the post's own author,
 *  a run that still waits for his answer included. An agent he gave a job under that post keeps the
 *  reply: `replyTo` is the server's answer, and one that is not the post's author wins. */
export function superInstead(post: Pick<FeedPost, 'author' | 'project' | 'runWaits'>, replyTo?: { author?: boolean } | null): string | undefined {
  return post.author.noAgent && !post.runWaits && !(replyTo && !replyTo.author) ? `super:${post.project}` : undefined;
}

/** Both reply boxes' route (pure). `targets` is the server's answer about the post, undefined until
 *  it arrives (or when it failed). Until then a post with no real agent behind it cannot say who a
 *  reply reaches, so a reply that names no one is held, never handed to the Super on a guess. */
export function replyRoute(post: Pick<FeedPost, 'author' | 'project' | 'runWaits'>, targets: { replyTo?: { author?: boolean } | null } | undefined): { to: string | undefined; holds: boolean } {
  if (!targets) return { to: undefined, holds: !!post.author.noAgent && !post.runWaits };
  return { to: superInstead(post, targets.replyTo), holds: false };
}

/** Whom the conversation's box names (pure): the conversation's own agent, unless the server says a
 *  reply that names no one reaches someone else there (he gave another agent a job under that post).
 *  A send that names its target outright (`to`, {@link superInstead}) is never the server's pick. */
export function replyName(rowName: string, to: string | undefined, replyTo: { name: string; author?: boolean } | null | undefined): string {
  return to || !replyTo || replyTo.author ? rowName : replyTo.name;
}

/** What Yes and No bring, in the post's own words, and the rest of its body. */
export interface YesNoMeans { yes: string; no: string; rest: string }

const ANSWER = '(yes|evet|no|hayır|HAYIR)';
/** `Yes: …`, `**Yes:** …`, `**Yes**: …` and a line that is bold as a whole; a list mark is let go. */
const MEANS = [
  new RegExp(`^(?:[-*]\\s+)?\\*\\*${ANSWER}(?:\\s*:\\s*\\*\\*|\\*\\*\\s*:)\\s*(\\S.*)$`, 'i'),
  new RegExp(`^(?:[-*]\\s+)?\\*\\*${ANSWER}\\s*:\\s*((?:(?!\\*\\*).)+)\\*\\*$`, 'i'),
  new RegExp(`^(?:[-*]\\s+)?${ANSWER}\\s*:\\s*(\\S.*)$`, 'i'),
];

function meaning(line: string | undefined): { yes: boolean; says: string } | null {
  for (const form of MEANS) {
    const m = form.exec(line?.trim() ?? '');
    if (m) return { yes: /^(yes|evet)$/i.test(m[1]!), says: m[2]!.trim() };
  }
  return null;
}

/** The two lines a question ends with ("Yes: …", then "No: …", as the posting prompt teaches).
 *  Anything else is null: the body stays as written, and nothing is made up. */
export function yesNoMeans(body: string): YesNoMeans | null {
  const lines = body.replace(/\r\n?/g, '\n').trimEnd().split('\n');
  const no = meaning(lines.pop());
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  const yes = meaning(lines.pop());
  if (!yes?.yes || !no || no.yes) return null;
  return { yes: yes.says, no: no.says, rest: lines.join('\n').trimEnd() };
}

/** A face for a row with no photo: its initials on a stable tint (the Threads face rule). */
export function rowInitials(name: string): { initials: string; tint: number } {
  return { initials: initials(name), tint: tintSlot(name) };
}
