/**
 * Threads (plan threads, W2): the pure half of the window. Types mirrored from the server's
 * `src/lib/threads/feed.ts` (the dashboard cannot import across the bundle boundary), and every
 * decision the window draws from them: labels, the hand-off line, the day and New dividers, the
 * mention tokens the chat Composer writes, the channel name rules. No React, no fetch: the tests
 * drive these for real.
 */

import type { PeerMention } from '../../lib/agentComposer';
import { mentionWords } from './threadsBody';
import { parseRefTokens, stripTokens } from '../sleepy/chat/composerRefs';
import type { AgentFace } from '../../../../src/lib/agents/figure.js';

// ─── Wire types (mirrors of src/lib/threads/feed.ts and src/lib/automations/types.ts) ────────

export type ThreadEntryKind = 'system' | 'agent' | 'user';
export type ThreadHandoffEvent = 'queued' | 'on-it' | 'answered' | 'refused';
export type ThreadPostKind = 'report' | 'announcement' | 'routine';
export type ThreadPostPriority = 'normal' | 'priority';
export type HandoffIntent = 'job' | 'fyi';

export interface ThreadHandoff { id: string; target: string; intent: HandoffIntent }

export interface ThreadEntry {
  id: string;
  runId: string;
  kind: ThreadEntryKind;
  event?: string;
  at: string;
  text: string;
  /** An older version cut the text when it saved it: the rest is gone. */
  cut?: true;
  files?: string[];
  summary?: { key: string; value: string }[];
  via: string;
  title?: string;
  priority?: ThreadPostPriority;
  postKind?: ThreadPostKind;
  channel?: string;
  replyTo?: string;
  handoff?: string;
  handoffs?: ThreadHandoff[];
  /** His message's own id, as its box made it: the row he saw as he sent it is this one. */
  sayId?: string;
  /** Phone only: hand-offs to a project not on this phone (left out of `handoffs`). */
  handedAway?: number;
}

/** `owner`: his own channel message. */
export type FeedAuthorKind = 'super' | 'member' | 'global' | 'run' | 'owner';
export interface FeedAuthor {
  kind: FeedAuthorKind;
  slug: string;
  name: string;
  /** A run's agent slug (the agent its automation calls); absent otherwise and from an older server. */
  agent?: string;
  /** A run's agent is a global agent (its own posts are kind `global`); absent: a member, or an older server. */
  agentGlobal?: true;
  /** No real agent behind it (a scheduled job of the Super, a deleted agent): the phone's Super row. */
  noAgent?: true;
  /** Its face, the one the Team page draws (absent for the Super, and from an older server). */
  face?: AgentFace;
  /** Its photo: the agent slug `/api/agents/:slug/photo` serves and the file's stamp. */
  photo?: { slug: string; stamp: number };
  /** The Super's project logo stamp (`/api/project-logo`). */
  logo?: number;
}
/** `failed`: a hidden hand-off line that was refused (it reached no one; never says where). */
export interface FeedHidden { hidden: true; line: string; failed?: true }

export interface FeedReply {
  hidden?: false;
  ref: string;
  project: string;
  author: FeedAuthor;
  id: string;
  at: string;
  text: string;
  files?: string[];
  handoff?: string;
  entries: ThreadEntry[];
}

export type FeedHandedState = 'sent' | ThreadHandoffEvent;
export interface FeedHanded {
  hidden?: false;
  id: string;
  target: string;
  intent: HandoffIntent;
  at: string;
  state: FeedHandedState;
  line?: string;
  stateAt?: string;
  /** Its agent was busy when it came: what it waits behind ('' = not said here). */
  behind?: string;
  /** The agent it was handed to is gone. */
  noAgent?: true;
  events: { event: ThreadHandoffEvent; at: string; line: string; id: string }[];
}

export interface FeedPost {
  ref: string;
  project: string;
  author: FeedAuthor;
  source: 'post' | 'run';
  title: string;
  body: string;
  /** An older version cut the body when it saved it. */
  cut?: true;
  files?: string[];
  priority: ThreadPostPriority;
  postKind: ThreadPostKind | null;
  channel: string | null;
  channelArchived: boolean;
  at: string;
  unread: boolean;
  replies: (FeedReply | FeedHidden)[];
  handed: (FeedHanded | FeedHidden)[];
  /** His own words and a run's later agent entries under the post (counted with replies). */
  said?: { kind: 'owner' | 'agent'; at: string; text?: string; sayId?: string; cut?: true }[];
  /** His own channel message's own id. */
  sayId?: string;
  last: string;
  lastId: string;
  run?: { slug: string; runId: string };
  /** That run stopped to ask him and still waits for his answer (told for a `noAgent` run). */
  runWaits?: true;
  /** The title is only the body's first line cut short: the row draws no title line. */
  titleInBody?: true;
  /** The project his attached things were saved in, when it is not the post's. */
  attachedIn?: string;
  /** The owner's name in this project when known; absent: "You". */
  ownerName?: string;
}

export interface FeedResult { posts: FeedPost[]; failed: string[] }

export interface ChannelSummary {
  id: string;
  name: string;
  purpose: string;
  archived: boolean;
  /** When he opened it (ISO). Optional: a server from before it was sent. */
  createdAt?: string;
  unread: number;
  /** The AI Team member it belongs to (absent: no one, or an older server). */
  member?: ChannelOwner;
}

/** Whose channel it is, as the server says it now (`feed.ts` `channelOwnerOf`): `off` is there but
 *  cannot take a message, `gone` was removed, `away` is in a project not on this phone. */
export interface ChannelOwner {
  state: 'ready' | 'off' | 'gone' | 'away';
  target?: string;
  project?: string;
  slug?: string;
  name?: string;
  face?: AgentFace;
  photo?: { slug: string; stamp: number };
}

/** The owner's face and name beside a channel, or null when it has none to show. */
export function channelOwnerFace(owner: ChannelOwner | undefined): RowAuthor | null {
  if (!owner?.name || owner.state === 'gone' || owner.state === 'away') return null;
  const { short } = nameAndJob(owner.name);
  return {
    name: short, tint: tintSlot(owner.name), initials: initials(short), project: owner.project,
    ...(owner.face ? { face: owner.face } : {}), ...(owner.photo ? { photo: owner.photo } : {}),
  };
}

/** The channel box's hint: who answers a message with no `@`, or that no one does (pure). */
export function channelHint(channel: Pick<ChannelSummary, 'name' | 'member'> | null, short: boolean, t: Translate): string {
  const owner = channel?.member;
  const key = !owner ? 'threads.channel.placeholder' : `threads.channel.owner.${owner.state}`;
  return t(short ? `${key}Short` : key)
    .replace('{where}', channel ? `#${channel.name}` : t('threads.all'))
    .replace('{name}', owner?.name ? nameAndJob(owner.name).short : '');
}

/** The members a channel can belong to, out of the `@` picker's rows: everyone but the Supers. */
export function memberChoices(rows: readonly MentionRow[], query: string): MentionRow[] {
  const q = query.trim().toLocaleLowerCase();
  return rows.filter((r) => r.kind !== 'super' && !!r.project
    && (!q || `${r.name} ${r.project} ${r.token}`.toLocaleLowerCase().includes(q)));
}

/** A channel's member by name; a global agent (in many projects) with the one it answers in. */
export function memberLabel(name: string, target: string | undefined, project: string | null | undefined): string {
  return target?.startsWith('global:') && project ? `${name} · ${project}` : name;
}

/** A picked row as the server takes it: `member:<project>/<slug>`, `global:<slug>` in its project. */
export function memberOfRow(row: Pick<MentionRow, 'target' | 'project'>): { project: string; slug: string } {
  return { project: row.project ?? '', slug: row.target.slice(row.target.lastIndexOf(row.target.startsWith('global:') ? ':' : '/') + 1) };
}

export interface UnreadSummary { count: number; priority: boolean; channels: ChannelSummary[] }

export interface ThreadDetail {
  post: FeedPost;
  entries: ThreadEntry[];
  replies: (FeedReply | FeedHidden)[];
  handed: (FeedHanded | FeedHidden)[];
  /** A run post: his messages that still wait behind the run's turn (entry ids). */
  waiting?: string[];
}

export type TargetKind = 'super' | 'member' | 'global';
export type TargetGroup = 'thread' | 'super' | 'team' | 'global';
export interface ThreadTarget {
  target: string;
  kind: TargetKind;
  name: string;
  project: string | null;
  group: TargetGroup;
  available: boolean;
  reason?: string;
  /** Its face as the app draws it elsewhere (an older server sends none). */
  face?: AgentFace;
  photo?: { slug: string; stamp: number };
  logo?: number;
}

export interface FeedFilterState {
  unreadOnly: boolean;
  priorityOnly: boolean;
  /** An author filter (`_super`, a slug, a kind or `<kind>:<slug>`), or null. */
  from: string | null;
  /** A project (vault) name, or null. */
  project: string | null;
}

export const EMPTY_FILTERS: FeedFilterState = { unreadOnly: false, priorityOnly: false, from: null, project: null };

/** The channel column's selection: All, or a channel id. */
export type ChannelSel = 'all' | string;

// ─── Guards ─────────────────────────────────────────────────────────────────

export function isHidden(x: FeedReply | FeedHanded | FeedHidden): x is FeedHidden {
  return (x as FeedHidden).hidden === true;
}

// ─── Query strings ──────────────────────────────────────────────────────────

/** `GET /threads?…` for a selection and filters (the client path, no `/api`). */
export function feedPath(sel: ChannelSel, f: FeedFilterState): string {
  const q = new URLSearchParams();
  if (sel !== 'all') q.set('channel', sel);
  if (f.unreadOnly) q.set('unread', '1');
  if (f.priorityOnly) q.set('priority', '1');
  if (f.project) q.set('project', f.project);
  if (f.from) q.set('from', f.from);
  const s = q.toString();
  return s ? `/threads?${s}` : '/threads';
}

/** `GET /threads/:ref`: the ref is one path segment, encoded whole (it holds colons). */
export function detailPath(ref: string): string {
  return `/threads/${encodeURIComponent(ref)}`;
}

export function targetsPath(ref: string): string {
  return `/threads/targets?ref=${encodeURIComponent(ref)}`;
}

// ─── Labels ─────────────────────────────────────────────────────────────────

export type Translate = (key: string) => string;

/** The author's "from" words beside the name: the project, "<project> team" for a member, and
 *  "Global team" for a global agent (drawing 2). */
export function authorFrom(author: FeedAuthor, project: string, t: Translate): string {
  if (author.kind === 'global') return t('threads.from.global');
  if (author.kind === 'member') return t('threads.from.team').replace('{project}', project);
  return project;
}

/** A Threads author as a row's face and words: the face the app already gives it (a member's
 *  photo or figure, the Super's project logo under the gem), else the gem for the Super and
 *  initials on a stable tint for everyone else. */
export function rowAuthor(author: FeedAuthor, project: string, t: Translate): RowAuthor {
  // His own channel message wears his face, as his lines under a post do.
  if (author.kind === 'owner') return { name: author.name, owner: true, tint: 0, initials: initials(author.name), project };
  return {
    name: author.name,
    gem: author.kind === 'super',
    from: authorFrom(author, project, t),
    tint: tintSlot(author.name),
    initials: initials(author.name),
    project,
    ...(author.face ? { face: author.face } : {}),
    ...(author.photo ? { photo: author.photo } : {}),
    ...(author.logo !== undefined ? { logo: author.logo } : {}),
  };
}

export interface RowAuthor {
  name: string;
  gem?: boolean;
  owner?: boolean;
  from?: string;
  tint: number;
  initials: string;
  /** The project the face is read from. */
  project?: string;
  face?: AgentFace;
  photo?: { slug: string; stamp: number };
  logo?: number;
}

/** The owner as his own lines show him: his name when the server knows it, else "You". */
export function ownerAuthor(post: Pick<FeedPost, 'ownerName'> | null | undefined, t: Translate): RowAuthor {
  const name = post?.ownerName?.trim() || t('threads.you');
  return { name, owner: true, tint: 0, initials: initials(name) };
}

/** One or two letters for an avatar with no photo. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** A stable avatar tint slot (0-7) for a name, so one agent keeps one colour everywhere. */
export function tintSlot(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % 8;
}

// ─── Time ───────────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');

export function hhmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Local `YYYY-MM-DD` of an ISO stamp. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "Today", "Yesterday" or the date, for a day divider. */
export function dayLabel(iso: string, now: Date, t: Translate, locale = 'en'): string {
  const day = localDay(iso);
  if (day === localDay(now.toISOString())) return t('threads.day.today');
  const y = new Date(now.getTime());
  y.setDate(y.getDate() - 1);
  if (day === localDay(y.toISOString())) return t('threads.day.yesterday');
  const d = new Date(iso);
  try { return d.toLocaleDateString(locale, { day: 'numeric', month: 'long' }); } catch { return day; }
}

/** "3 December" for a channel's opening day, or null when the stamp is missing or unreadable. */
export function openedOn(iso: string | undefined, locale = 'en'): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try { return d.toLocaleDateString(locale, { day: 'numeric', month: 'long' }); } catch { return localDay(iso); }
}

/** "Last reply today at 14:31" / "yesterday at 19:12" / "on 3 December at 09:10". */
export function lastReplyLabel(iso: string, now: Date, t: Translate, locale = 'en'): string {
  const day = localDay(iso);
  const y = new Date(now.getTime());
  y.setDate(y.getDate() - 1);
  const when = day === localDay(now.toISOString())
    ? t('threads.when.today')
    : day === localDay(y.toISOString())
      ? t('threads.when.yesterday')
      : (() => { try { return new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long' }); } catch { return day; } })();
  return t('threads.lastReply').replace('{when}', when).replace('{time}', hhmm(iso));
}

// ─── The stream: oldest first, day dividers, the New line ───────────────────

export type StreamItem =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'new'; key: string }
  | { kind: 'post'; key: string; post: FeedPost };

/**
 * The feed as Slack draws a channel: oldest at the top and newest at the bottom (format
 * decision, 5 Dec), a day divider at each new day, and ONE red "New" line above the first unread
 * post. The server answers newest first, so this reverses.
 *
 * `newRef` pins the "New" line above that post (the feed holds it where it was when he opened
 * Threads, so rows going read as he sees them never move it under him); undefined: above the
 * first unread post; null: no line.
 */
export function streamItems(posts: readonly FeedPost[], now: Date, t: Translate, locale = 'en', newRef?: string | null): StreamItem[] {
  const ordered = [...posts].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const out: StreamItem[] = [];
  let lastDay = '';
  let newDrawn = false;
  for (const post of ordered) {
    const day = localDay(post.at);
    if (day !== lastDay) {
      out.push({ kind: 'day', key: `day:${day}`, label: dayLabel(post.at, now, t, locale) });
      lastDay = day;
    }
    if (!newDrawn && (newRef === undefined ? post.unread : post.ref === newRef)) {
      out.push({ kind: 'new', key: 'new' });
      newDrawn = true;
    }
    out.push({ kind: 'post', key: post.ref, post });
  }
  return out;
}

/** The oldest unread post's ref (where the "New" line goes), or null. */
export function firstUnreadRef(posts: readonly FeedPost[]): string | null {
  let best: FeedPost | null = null;
  for (const p of posts) if (p.unread && (!best || p.at < best.at)) best = p;
  return best ? best.ref : null;
}

/** Where the "New" line stands now: `kept`, the post it was put above, while the list has it; that post
 *  gone (the same report posted again the same day folds the older one), the first unread one. */
export function newLineRef(kept: string | null, posts: readonly FeedPost[]): string | null {
  return kept !== null && posts.some((p) => p.ref === kept) ? kept : firstUnreadRef(posts) ?? kept;
}

/** What the feed's seen-tracker watches: every unread row's ref and newest entry, in one string
 *  that changes exactly when that set does. */
export function unreadSignature(posts: readonly FeedPost[]): string {
  return posts.filter((p) => p.unread).map((p) => `${p.ref}@${p.lastId}`).sort().join('|');
}

/**
 * An Unreads-only list keeps the rows he already saw in this view (now read) until he leaves
 * it, so a post never vanishes from under his eyes when its read mark lands (pure). `held` is
 * every post this view has drawn; `seen` the refs it counted as seen.
 */
export function withSeenHeld(posts: readonly FeedPost[], held: ReadonlyMap<string, FeedPost>, seen: ReadonlySet<string>): FeedPost[] {
  const have = new Set(posts.map((p) => p.ref));
  const extra: FeedPost[] = [];
  for (const [ref, p] of held) if (!have.has(ref) && seen.has(ref)) extra.push({ ...p, unread: false });
  return extra.length > 0 ? [...posts, ...extra] : [...posts];
}

// ─── Replies under a post (the feed's footer) ───────────────────────────────

export interface ReplyFoot { count: number; faces: string[]; lastAt: string | null }

/** "N replies" with up to two faces and the last reply's time. A hidden line counts for nobody
 *  (C2: never counted) and shows no face. */
export function replyFoot(post: FeedPost, you = 'You'): ReplyFoot {
  const shown = post.replies.filter((r): r is FeedReply => !isHidden(r));
  // Every message under the post, the same set `threadsReplyCount` counts in the thread.
  const msgs = [
    ...shown.map((r) => ({ at: r.at, name: r.author.name })),
    ...(post.said ?? []).map((x) => ({ at: x.at, name: x.kind === 'owner' ? you : post.author.name })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const faces: string[] = [];
  for (const m of [...msgs].reverse()) {
    if (!faces.includes(m.name)) faces.push(m.name);
    if (faces.length === 2) break;
  }
  const lastAt = msgs.length ? msgs[msgs.length - 1].at : null;
  return { count: msgs.length, faces, lastAt };
}

// ─── Hand-off line ──────────────────────────────────────────────────────────

/** The display name of a target id, from the picker's rows when known. */
export function targetName(target: string, targets: readonly ThreadTarget[] = []): string {
  const hit = targets.find((x) => x.target === target);
  if (hit) return hit.project && hit.kind !== 'global' ? `${hit.name} · ${hit.project}` : hit.name;
  if (target.startsWith('super:')) return `Super Agent · ${target.slice(6)}`;
  if (target.startsWith('member:')) {
    const rest = target.slice(7);
    const slash = rest.indexOf('/');
    return slash < 0 ? rest : `${rest.slice(slash + 1)} · ${rest.slice(0, slash)}`;
  }
  if (target.startsWith('global:')) return target.slice(7);
  return target;
}

/**
 * "Handed to Super Agent · Harbor as a job · on it 14:02 · answered 14:20" (criterion 8). Each
 * state event is one part with its own time; a refusal carries its line ("refused: Harbor's Super
 * Agent is off").
 */
export function handedLine(h: FeedHanded, t: Translate, targets: readonly ThreadTarget[] = []): string {
  const head = t(h.intent === 'fyi' ? 'threads.handed.fyi' : 'threads.handed.job').replace('{name}', targetName(h.target, targets));
  const parts = [head];
  // Its agent has it and has not begun: what it waits behind, or that it starts now.
  if (h.state === 'queued') parts.push(h.behind ? t('threads.handed.waits').replace('{what}', () => h.behind ?? '') : t(h.behind === undefined ? 'threads.handed.starting' : 'threads.handed.waitsTurn'));
  for (const e of h.events) {
    if (e.event === 'queued') continue;
    if (e.event === 'refused') parts.push(e.line ? `${t('threads.handed.refused')}: ${e.line}` : t('threads.handed.refused'));
    else parts.push(`${t(e.event === 'on-it' ? 'threads.handed.onIt' : 'threads.handed.answered')} ${hhmm(e.at)}`);
  }
  return parts.join(' · ');
}

// ─── Mentions (the chat Composer's `@` picker) ──────────────────────────────

/** A picker row: the token the Composer writes into the draft (`@<token>`, no spaces), its
 *  human words under it, and the target id it stands for. */
export interface MentionRow {
  token: string;
  target: string;
  label: string;
  where: string;
  available: boolean;
  reason?: string;
  kind: TargetKind;
  name: string;
  /** How a posted message draws this mention (drawing 3): "Super Agent · Harbor", "Doc". */
  display: string;
  /** The project it belongs to (a Super's, a member's), null for a global agent with none. */
  project?: string | null;
  /** The heading it is listed under in the picker. */
  heading: string;
  /** Its name without its job ("Fisher" of "Fisher · Test hakemi"). */
  short: string;
  /** The quiet words beside the name: its job, or its project where the heading does not say it. */
  beside: string;
  face?: AgentFace;
  photo?: { slug: string; stamp: number };
  logo?: number;
}

/** Token-safe: the Composer's `@` token is everything up to whitespace. */
function tokenPart(s: string): string {
  return s.trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}._-]/gu, '');
}

/** "Fisher · Test hakemi" or "Dwight - Compliance Manager" as name and job (the first " · ", else
 *  the first " - "); a name with neither has no job. Only the picker's row: the token stays. */
export function nameAndJob(name: string): { short: string; job: string } {
  for (const sep of [' · ', ' - ']) {
    const i = name.indexOf(sep);
    if (i > 0 && name.slice(i + sep.length).trim()) return { short: name.slice(0, i).trim(), job: name.slice(i + sep.length).trim() };
  }
  return { short: name, job: '' };
}

/** The order tokens are given in: this thread, Super Agents, team members, the global team.
 *  Stable inside a group. */
const GROUP_ORDER: Record<TargetGroup, number> = { thread: 0, super: 1, team: 2, global: 3 };

/**
 * The targets as the Composer's mention rows, ordered, each with a unique token. A Super is
 * `@SuperAgent-<project>`, a member `@<name>` (with `-<project>` only when two share a name), a
 * global agent `@<name>`. `where` is the line under it: "Harbor's Super Agent · wakes even when
 * Harbor is closed", "Release checks · dreamcontext team", "Global team, runs in <project>".
 */
export function mentionRows(targets: readonly ThreadTarget[], t: Translate, near: MentionNear = {}): MentionRow[] {
  const sorted = [...targets].sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group]);
  const nameCount = new Map<string, number>();
  for (const x of sorted) if (x.kind !== 'super') nameCount.set(tokenPart(x.name).toLowerCase(), (nameCount.get(tokenPart(x.name).toLowerCase()) ?? 0) + 1);
  const used = new Set<string>();
  const out: MentionRow[] = [];
  const recent = near.recent ?? [];
  for (const x of sorted) {
    const lately = x.group !== 'thread' && recent.includes(x.target);
    const home = x.kind === 'global' ? t('threads.from.global') : x.project ?? '';
    const heading = x.group === 'thread' ? t('threads.mention.group.thread') : lately ? t('threads.mention.group.recent') : home;
    const { short, job } = nameAndJob(x.name);
    let token = x.kind === 'super'
      ? `SuperAgent-${tokenPart(x.project ?? '')}`
      : (nameCount.get(tokenPart(x.name).toLowerCase()) ?? 0) > 1 && x.project
        ? `${tokenPart(x.name)}-${tokenPart(x.project)}`
        : tokenPart(x.name);
    if (!token) token = tokenPart(x.target);
    let unique = token;
    for (let i = 2; used.has(unique.toLowerCase()); i++) unique = `${token}${i}`;
    used.add(unique.toLowerCase());
    const where = !x.available && x.reason
      ? x.reason
      : x.kind === 'super'
        ? t('threads.mention.superWhere').replace(/\{project\}/g, x.project ?? '')
        : x.kind === 'global'
          ? (x.project ? t('threads.mention.globalWhere').replace('{project}', x.project) : t('threads.from.global'))
          : t('threads.from.team').replace('{project}', x.project ?? '');
    const thread = x.group === 'thread' ? ` · ${t('threads.mention.inThread')}` : '';
    out.push({
      token: unique, target: x.target, label: x.name, where: `${where}${thread}`, available: x.available, ...(x.reason ? { reason: x.reason } : {}),
      kind: x.kind, name: x.name, display: x.kind === 'super' && x.project ? `${x.name} · ${x.project}` : x.name, project: x.project,
      heading, short, beside: x.group === 'thread' || lately || x.kind === 'super' ? home : job,
      ...(x.face ? { face: x.face } : {}), ...(x.photo ? { photo: x.photo } : {}), ...(x.logo !== undefined ? { logo: x.logo } : {}),
    });
  }
  // Tokens are given in the fixed group order above (a token never changes with what is near);
  // the picker then shows the nearest first.
  return byNearness(out, sorted, near);
}

/** What makes a target near: the post's own project, and who he named last (newest first). */
export interface MentionNear { project?: string | null; recent?: readonly string[] }

/**
 * The picker's order, nearest first (Slack's @ menu): whoever is in this thread, then whoever he
 * named lately (newest first), then the post's own project (its Super, then its team), then
 * everyone else in the fixed order (Super Agents, team members, the global team). Stable inside
 * each rank; `groupPeerMentions` then keeps each heading's rows together.
 */
function byNearness(rows: MentionRow[], targets: readonly ThreadTarget[], near: MentionNear): MentionRow[] {
  const group = new Map(targets.map((x) => [x.target, x.group]));
  const recent = near.recent ?? [];
  const rank = (r: MentionRow): number => {
    if (group.get(r.target) === 'thread') return 0;
    const i = recent.indexOf(r.target);
    if (i >= 0) return 1 + i / (recent.length + 1);
    if (near.project && r.kind !== 'global' && r.project === near.project) return 2 + (r.kind === 'super' ? 0 : 0.5);
    return 3 + GROUP_ORDER[group.get(r.target) ?? 'global'];
  };
  return rows.map((r, i) => ({ r, i, k: rank(r) })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.r);
}

const RECENT_KEY = 'dc.threads.mentionRecent';
/** How many recent names the picker remembers (a storage bound, not a display cap). */
const RECENT_KEEP = 24;

/** The targets he named lately, newest first (this browser only). */
export function readRecentMentions(store: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): string[] {
  try {
    const v = JSON.parse(store?.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

/** Remember the targets a sent message named, newest first. */
export function rememberMentions(targets: readonly string[], store: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): void {
  if (!store || targets.length === 0) return;
  const next = [...targets, ...readRecentMentions(store).filter((x) => !targets.includes(x))].slice(0, RECENT_KEEP);
  try { store.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* private mode: no memory */ }
}

/** Every mention row named in `text` as `@<token>` outside code (case-insensitive, whole token),
 *  in order, each target once. */
export function mentionsIn(text: string, rows: readonly MentionRow[]): MentionRow[] {
  const out: MentionRow[] = [];
  for (const word of mentionWords(text)) {
    const row = rows.find((r) => r.token.toLowerCase() === word.toLowerCase());
    if (row && !out.some((o) => o.target === row.target)) out.push(row);
  }
  return out;
}

/**
 * What `say` carries for a message: the mentions with the chosen intent, and why it must not go.
 * `refused` is a named target that cannot take it; `unknown` is an `@word` that names no one
 * here, or any `@word` at all while the targets are not loaded (`loaded` false). Either one
 * stops the send and keeps the draft: a name that resolves to nobody must never fall through to
 * the post's author as a plain reply.
 */
export function sayMentions(text: string, rows: readonly MentionRow[], intent: HandoffIntent, loaded = true):
  { mentions: { target: string; intent: HandoffIntent }[]; refused: MentionRow | null; unknown?: string } {
  const words = mentionWords(text);
  const stray = words.find((w) => !loaded || !rows.some((r) => r.token.toLowerCase() === w.toLowerCase()));
  if (stray !== undefined) return { mentions: [], refused: null, unknown: stray };
  const named = mentionsIn(text, rows);
  const refused = named.find((r) => !r.available) ?? null;
  return { mentions: named.filter((r) => r.available).map((r) => ({ target: r.target, intent })), refused };
}

/**
 * The intent the Send ▾ menu chose, bound to the MESSAGE it was chosen for (the draft as it stood
 * at the press), never to "the next send": the Composer may hold the send for an upload, and a
 * ref reset after the press would be read back as `job` by then. A press on an empty box binds
 * nothing (there is no message), and a binding older than {@link PENDING_INTENT_MS} is dropped.
 */
export interface PendingIntent { intent: HandoffIntent; draft: string; at: number }
export const PENDING_INTENT_MS = 60_000;

export function bindIntent(intent: HandoffIntent, draft: string, now: number): PendingIntent | null {
  const text = draft.trim();
  return intent === 'job' || !text ? null : { intent, draft: text, at: now };
}

/** His own words in a draft, chip by chip (pure): a chip's token leaves as other text (a quote as
 *  its `> ...` lines, a picture as its path), so only the words around it can be found again. */
function draftWords(draft: string): string[] {
  const out: string[] = [];
  let at = 0;
  for (const s of [...parseRefTokens(draft), null]) {
    const part = stripTokens(draft.slice(at, s ? s.start : draft.length)).trim();
    if (part) out.push(part);
    if (s) at = s.end;
  }
  return out;
}

/** The intent a sent text carries: the bound one when this is the message it was bound to. */
export function intentFor(text: string, pending: PendingIntent | null, now: number): HandoffIntent {
  return pending && now - pending.at <= PENDING_INTENT_MS && draftWords(pending.draft).every((w) => text.includes(w)) ? pending.intent : 'job';
}

/** The message he just sent from a feed's own box, once the list holds it (pure). `before`: the ref
 *  already sent when this view of the feed opened (another channel's send, an earlier visit's): the
 *  view opens at its "New" line and that message moves nothing. */
export function justSentRef(sent: string | null, before: string | null, posts: readonly Pick<FeedPost, 'ref'>[]): string | null {
  return sent && sent !== before && posts.some((p) => p.ref === sent) ? sent : null;
}

/** The longest text one message of his carries (the server's `OWNER_TEXT_MAX_CHARS`): a long voice
 *  note goes whole. */
export const SAY_TEXT_MAX = 65536;

/** The words for a refused `say`, by the route's error code (never its English). */
export function sayErrorKey(err: unknown): string {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
  const known: Record<string, string> = {
    owner_page_only: 'threads.say.ownerOnly',
    unknown_post: 'threads.say.notFound',
    phone_unavailable: 'threads.say.phone',
    body_too_long: 'threads.say.tooLong',
    invalid_files: 'threads.say.files',
    reply_unavailable: 'threads.say.noReply',
    not_your_thread: 'threads.say.notYours',
    global_home: 'threads.say.globalHome',
  };
  return known[code] ?? 'threads.say.failed';
}

// ─── Channels ───────────────────────────────────────────────────────────────

export const CHANNEL_NAME_MAX = 40;
export const CHANNEL_PURPOSE_MAX = 120;

/** The C9 rules the dialog checks before the server does: one line, no control characters,
 *  within the cap. Returns an i18n key or null. */
export function channelNameError(name: string): string | null {
  const v = name.trim();
  if (!v) return 'threads.dialog.nameEmpty';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(v)) return 'threads.dialog.nameControl';
  if (v.length > CHANNEL_NAME_MAX) return 'threads.dialog.nameLong';
  return null;
}

export function channelPurposeError(purpose: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(purpose)) return 'threads.dialog.purposeControl';
  if (purpose.trim().length > CHANNEL_PURPOSE_MAX) return 'threads.dialog.purposeLong';
  return null;
}

/** A channel the owner sees typed: lower case, spaces as dashes (Slack's look); the server keeps
 *  the name as given. */
export function channelDisplay(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-');
}

/** The channel a post shows under, or null (All only): an unknown or archived id reads as none. */
export function postChannel(post: FeedPost, channels: readonly ChannelSummary[]): ChannelSummary | null {
  if (!post.channel) return null;
  const c = channels.find((x) => x.id === post.channel);
  return c && !c.archived ? c : null;
}

/** The All row's count and the Archived row's count. */
export function columnCounts(summary: UnreadSummary | undefined): { all: number; archived: number } {
  if (!summary) return { all: 0, archived: 0 };
  return { all: summary.count, archived: summary.channels.filter((c) => c.archived).length };
}

/** The cached summary with a channel just created in it, so the window can open it on this very
 *  render (the refetch that follows brings the server's own copy). Pure. */
export function withCreatedChannel(summary: UnreadSummary | undefined, ch: { id: string; name: string; purpose: string; createdAt?: string }): UnreadSummary {
  const row: ChannelSummary = { id: ch.id, name: ch.name, purpose: ch.purpose, archived: false, unread: 0, ...(ch.createdAt ? { createdAt: ch.createdAt } : {}) };
  const base = summary ?? { count: 0, priority: false, channels: [] };
  return { ...base, channels: [...base.channels.filter((c) => c.id !== ch.id), row] };
}

/** The selected channel went away: this window saw it in a summary before, and it is not in this
 *  one. An id never seen (a channel just created, its summary still on the way) is not "gone". */
export function selectionGone(sel: ChannelSel, channels: readonly ChannelSummary[], seen: ReadonlySet<string>): boolean {
  return sel !== 'all' && seen.has(sel) && !channels.some((c) => c.id === sel);
}

/**
 * A file a post names, as the path its OWN project's viewers read (project-root relative, the
 * notation chat chips use). A post's attachment is stored brain-relative (`handoff.cleanFiles`:
 * `automations/output/x.mp4`) or already with `_dream_context/` in front; a path in the body is
 * written project-relative like in chat. `fromBody` says which: an attachment always lives in
 * the brain, a body path only when it says so. Containment is the server's: the file routes read
 * inside that project's folder only (lexical + realpath, no symlink out).
 */
export function threadFilePath(path: string, fromBody = false): string {
  const p = path.trim().replace(/^\.\//, '');
  if (fromBody || p.startsWith('_dream_context/') || p.startsWith('/') || p.startsWith('~')) return p;
  return `_dream_context/${p}`;
}

/** Where the Threads widget sends a tap (threads-widget T5): one post, or the feed with Unreads on. */
export type ThreadsTarget = { kind: 'post'; ref: string } | { kind: 'unread' };

const POST_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const POST_AUTHOR = /^(_super|_owner|[a-z0-9](?:[a-z0-9]|-(?!-))*)$/;

/** A post ref's shape, `<project>:<author>:<ISO stamp>` (src/lib/threads/ref-shape.ts), no store. */
export function isPostRefShape(ref: unknown): ref is string {
  if (typeof ref !== 'string' || ref.length > 400 || /[\n\r\0]/.test(ref)) return false;
  const a = ref.indexOf(':');
  const b = a > 0 ? ref.indexOf(':', a + 1) : -1;
  if (a <= 0 || b <= a + 1) return false;
  const vault = ref.slice(0, a);
  const author = ref.slice(a + 1, b);
  const id = ref.slice(b + 1);
  return vault === vault.trim() && POST_AUTHOR.test(author) && !author.endsWith('-') && POST_STAMP.test(id) && !Number.isNaN(Date.parse(id));
}

/**
 * The target a Home Screen tap put in the address (`#threads/post/<encoded ref>` or
 * `#threads/unread`), or null. A ref that is not a ref's shape opens Unreads, never a guess.
 */
export function threadsTargetFromHash(hash: string): ThreadsTarget | null {
  if (hash === '#threads/unread') return { kind: 'unread' };
  const m = /^#threads\/post\/([A-Za-z0-9%._~!*'()-]{1,1200})$/.exec(hash);
  if (!m) return null;
  let ref: string;
  try { ref = decodeURIComponent(m[1]); } catch { return { kind: 'unread' }; }
  return isPostRefShape(ref) ? { kind: 'post', ref } : { kind: 'unread' };
}

/** The phone's stacked steps (390 px, telefon A): the feed (its channels a chip strip on top, no
 *  channel screen of their own), or one thread. */
export type PhoneStep = 'feed' | 'thread';

/** Where the phone's back button goes from a step; null = leave Threads. */
export function phoneBack(step: PhoneStep): PhoneStep | null {
  return step === 'thread' ? 'feed' : null;
}

/** The phone's channel chips: All, then every open channel, each with its unread count (zero
 *  draws nothing). An archived channel has no chip. */
export function phoneChannelChips(summary: UnreadSummary | undefined, allLabel: string): { key: string; label: string; count?: number }[] {
  const channels = (summary?.channels ?? []).filter((c) => !c.archived);
  const all = columnCounts(summary).all;
  return [
    { key: 'all', label: allLabel, ...(all > 0 ? { count: all } : {}) },
    ...channels.map((c) => ({ key: c.id, label: channelDisplay(c.name), ...(c.unread > 0 ? { count: c.unread } : {}) })),
  ];
}

// ─── The drawer row ─────────────────────────────────────────────────────────

/** What the drawer row shows (Decision 1, criterion 1): the unread count when there is one, and
 *  the warning tint only while a Priority post is unread. */
export function threadsRowState(summary: { count: number; priority: boolean } | null): { count: number | null; hot: boolean } {
  if (!summary || summary.count <= 0) return { count: null, hot: false };
  return { count: summary.count, hot: summary.priority };
}

/** What a screen reader hears for a count (never colour alone): "Threads, 4 unread, a Priority
 *  post among them". The warning tint is the same fact, drawn. */
export function threadsCountLabel(label: string, state: { count: number | null; hot: boolean }, t: Translate): string {
  if (state.count === null) return label;
  const n = t('threads.aria.unread').replace('{n}', String(state.count));
  return state.hot ? `${label}, ${n}, ${t('threads.aria.priority')}` : `${label}, ${n}`;
}

// ─── Filters ────────────────────────────────────────────────────────────────

/**
 * The From ▾ id of a post's author: one per AGENT, never one per automation (owner 8 Dec: Doc,
 * Doc, Muse x3). A run files under the agent its automation calls; a member and its runs are one
 * row in their project; a global agent is one row everywhere; each project's Super is its own.
 * The server reads the same ids (`fromMatches`).
 */
export function fromId(post: Pick<FeedPost, 'author' | 'project'>): { id: string; project: string | null } {
  const a = post.author;
  if (a.kind === 'global') return { id: `agent:${a.slug}`, project: null };
  if (a.kind === 'member' || (a.kind === 'run' && a.agent)) return { id: `agent:${a.agent ?? a.slug}@${post.project}`, project: post.project };
  return { id: `${a.kind}:${a.slug}@${post.project}`, project: post.project };
}

/** The From ▾ and Project ▾ options, from the posts the feed holds. Each agent once; its project
 *  is named only when two different rows would read the same (the Super always names its own). */
export function filterOptions(posts: readonly FeedPost[]): { from: { id: string; label: string }[]; project: { id: string; label: string }[] } {
  const from = new Map<string, { name: string; project: string | null; super: boolean }>();
  const project = new Map<string, string>();
  for (const p of posts) {
    const { id, project: where } = fromId(p);
    if (!from.has(id)) from.set(id, { name: p.author.name, project: where, super: p.author.kind === 'super' });
    if (!project.has(p.project)) project.set(p.project, p.project);
  }
  const named = new Map<string, number>();
  for (const r of from.values()) named.set(r.name, (named.get(r.name) ?? 0) + 1);
  const fromRows = [...from.entries()].map(([id, r]) => ({
    id,
    label: r.project && (r.super || (named.get(r.name) ?? 0) > 1) ? `${r.name} · ${r.project}` : r.name,
  }));
  const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
  return { from: fromRows.sort(byLabel), project: [...project.entries()].map(([id, label]) => ({ id, label })).sort(byLabel) };
}

// ─── Channel writes ─────────────────────────────────────────────────────────

/** The words for a refused channel write, by the route's error code (never its English): 409
 *  `channel_exists` shows inline in the dialog. */
export function channelErrorKey(err: unknown): string {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
  if (code === 'channel_exists') return 'threads.dialog.exists';
  if (code === 'not_found') return 'threads.dialog.notFound';
  if (code === 'invalid') return 'threads.dialog.invalid';
  if (code === 'owner_page_only') return 'threads.dialog.ownerOnly';
  if (code === 'unknown_member') return 'threads.dialog.memberUnknown';
  return 'threads.dialog.failed';
}

// ─── The picker rows as the Composer's mention shape ────────────────────────

export function rowsAsPeerMentions(rows: readonly MentionRow[]): PeerMention[] {
  return rows.map((r) => ({
    vault: r.token,
    agent: r.target,
    whatItIs: r.where,
    group: r.heading,
    // Found by the agent's name and its project as well as its token: "@doc" finds "Doc", "@har"
    // a Harbor row.
    aliases: [r.name, ...(r.project ? [r.project] : []), ...(r.kind === 'super' ? [r.where] : [])],
  }));
}

// ─── A thread under its post ────────────────────────────────────────────────

/** One line of a thread under its post, in time order. */
export type ThreadsLine =
  | { kind: 'owner'; key: string; at: string; text: string; went?: OwnerWent }
  | { kind: 'agent'; key: string; at: string; text: string; cut?: true; files?: string[] }
  | { kind: 'reply'; key: string; at: string; reply: FeedReply }
  | { kind: 'handed'; key: string; at: string; handed: FeedHanded }
  | { kind: 'hidden'; key: string; line: string };

/**
 * Where his words went when they carry no hand-off line of their own. `run`: a plain reply under a
 * run's post resumes that run (no hand-off is recorded, the run itself takes it), `answered` once
 * the run said something after it. `away`: handed to a project not on this phone (the phone hides
 * where; its answer lives there). `nowhere`: words that reached no one (an older record).
 */
export type OwnerWent = { to: 'run'; answered: boolean; /** It waits behind the turn the run is in. */ waits?: true } | { to: 'away' } | { to: 'nowhere' };

/**
 * Everything under a post as one timeline: the owner's own words (`user` entries), a run's later
 * agent entries, reply posts (each in its OWN author's name, C2), and the hand-off lines. A line
 * from a project not on this phone is a muted, bodyless line at the end and never counts.
 */
export function threadsLines(detail: ThreadDetail): ThreadsLine[] {
  const timed: Exclude<ThreadsLine, { kind: 'hidden' }>[] = [];
  const hidden: ThreadsLine[] = [];
  const firstAgent = detail.entries.find((e) => e.kind === 'agent');
  const opener = detail.post.author.kind === 'owner' ? detail.entries[0] : undefined;
  for (const e of detail.entries) {
    if (e === opener) continue;
    if (e.kind === 'user' && e.text.trim()) {
      const handed = (e.handoffs ?? []).length > 0;
      const went: OwnerWent | undefined = handed ? undefined
        : (e.handedAway ?? 0) > 0 ? { to: 'away' }
        : detail.post.source === 'run'
          ? { to: 'run', answered: detail.entries.some((x) => x.kind === 'agent' && x.id > e.id) && !detail.waiting?.includes(e.id), ...(detail.waiting?.includes(e.id) ? { waits: true as const } : {}) }
          : { to: 'nowhere' };
      timed.push({ kind: 'owner', key: e.sayId ?? e.id, at: e.at, text: e.text, ...(went ? { went } : {}) });
    }
    else if (e.kind === 'agent' && e !== firstAgent && detail.post.source === 'run') timed.push({ kind: 'agent', key: e.id, at: e.at, text: e.text, ...(e.cut ? { cut: true as const } : {}), ...(e.files ? { files: e.files } : {}) });
  }
  detail.replies.forEach((r, i) => {
    if (isHidden(r)) hidden.push({ kind: 'hidden', key: `hr${i}`, line: r.line });
    else timed.push({ kind: 'reply', key: r.ref, at: r.at, reply: r });
  });
  detail.handed.forEach((h, i) => {
    if (isHidden(h)) hidden.push({ kind: 'hidden', key: `hh${i}`, line: h.line });
    else timed.push({ kind: 'handed', key: h.id, at: h.at, handed: h });
  });
  timed.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  // A hidden line says nothing about which or how many: the same words twice (an answer and its
  // hand-off line) read as noise, so each distinct line shows once.
  const once = hidden.filter((h, i) => h.kind === 'hidden' && hidden.findIndex((x) => x.kind === 'hidden' && x.line === h.line) === i);
  return [...timed, ...once];
}

/** The line under his words that went to no hand-off: who took them, or that no one did. */
export function ownerWentLine(went: OwnerWent, authorName: string, t: Translate): string {
  if (went.to === 'nowhere') return t('threads.went.nowhere');
  if (went.to === 'away') return t('threads.went.away');
  if (went.waits) return t('threads.went.runWaits').replace('{name}', authorName);
  return t(went.answered ? 'threads.went.runAnswered' : 'threads.went.run').replace('{name}', authorName);
}

/** The state class of that line: red only for words that truly reached no one. */
export function ownerWentState(went: OwnerWent): 'refused' | 'answered' | 'queued' {
  if (went.to === 'nowhere') return 'refused';
  return went.to === 'run' && went.answered ? 'answered' : 'queued';
}

/** How many replies the "N replies" rule names: every message under the post, never a hand-off
 *  line or a hidden one. */
export function threadsReplyCount(lines: readonly ThreadsLine[]): number {
  return lines.filter((l) => l.kind === 'owner' || l.kind === 'agent' || l.kind === 'reply').length;
}

/** Is the feed in front of him, so a row on screen counts as seen (pure)? Not while Threads is in
 *  the background, a phone thread is laid over the feed, or a desktop window at most
 *  {@link THREAD_OVERLAY_PX} wide shows the open thread over it (threads.css). */
export const THREAD_OVERLAY_PX = 900;
export function feedInFront(v: { shown: boolean; phone: boolean; step: string; openRef: string | null; narrow: boolean }): boolean {
  if (!v.shown) return false;
  if (v.phone) return v.step === 'feed';
  return !(v.openRef && v.narrow);
}

/** Does this render open a new Threads view (pure)? Threads came to the front, or he pressed it
 *  again while it was there (`nonce`): the feed's "New" line and held rows start fresh. */
export function isNewView(prev: { shown: boolean; nonce: number }, now: { shown: boolean; nonce: number }): boolean {
  return now.shown && (!prev.shown || prev.nonce !== now.nonce);
}

/** Does this press bring him back to where he left Threads (pure)? From another page or a
 *  restart, with no post or Unreads named: a notice or a link always wins. The Mac and the phone. */
export function comesBack(v: { target: ThreadsTarget | null; wasFront: boolean }): boolean {
  return !v.target && !v.wasFront;
}

/**
 * Is the channel he comes back to a dead end (pure, owner 26 Dec: Threads opened on an empty channel
 * while two others held new posts)? Only when it holds no post at all and something elsewhere is
 * unread; in every other case his last place stands.
 */
export function nothingHere(channel: string | null, posts: readonly Pick<FeedPost, 'channel'>[], summary: Pick<UnreadSummary, 'count'>): boolean {
  return channel !== null && channel !== 'all' && summary.count > 0 && !posts.some((p) => p.channel === channel);
}

/** The view as last told (pure). A press counts once Threads is in front: on a phone its number rises
 *  a moment before the tab comes, and what it names must still be there to win. */
export function viewNow(prev: { shown: boolean; nonce: number }, now: { shown: boolean; nonce: number }): { shown: boolean; nonce: number } {
  return { shown: now.shown, nonce: now.shown ? now.nonce : prev.nonce };
}

/** The unread summary less the posts that just went read (pure; the refetch brings the server's). */
export function withSeenCounted(u: UnreadSummary | undefined, went: readonly { channel: string | null }[]): UnreadSummary | undefined {
  if (!u) return u;
  const per = new Map<string, number>();
  for (const w of went) if (w.channel) per.set(w.channel, (per.get(w.channel) ?? 0) + 1);
  return {
    ...u,
    count: Math.max(0, u.count - went.length),
    channels: u.channels.map((c) => (per.has(c.id) ? { ...c, unread: Math.max(0, c.unread - (per.get(c.id) ?? 0)) } : c)),
  };
}
