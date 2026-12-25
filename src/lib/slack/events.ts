/**
 * Which Slack events an agent ever acts on (slack-uye-botlari C3 I2, D5). Pure: the hub passes each
 * signed event of ONE agent's app here and acts only on what comes back.
 *
 * - Only that app's events (`api_app_id`) of the Mac's workspace (`team_id`).
 * - Never a bot's message (any `bot_id`, an app's own user), an edit, a deletion or any other
 *   `subtype` (`thread_broadcast` is the one subtype taken), nor a `hidden` one; never a DM.
 * - A message that mentions THIS agent's bot, in a channel it is in and has not muted → its room.
 * - A message with no mention of this agent starts nothing, in a thread it answered too (owner
 *   2026-12-14); the thread's untagged messages reach the agent as context on its next mention.
 * - A message with files (`file_share`) is taken like any other; its files are listed.
 * - Until the owner installed his first agent (the workspace and owner are known), nothing.
 */
import { SLACK_CHANNEL_RE, SLACK_TEAM_RE, SLACK_TS_RE, SLACK_USER_RE, slackPerson } from './contract.js';

export interface SlackMessageLike {
  type?: string;
  subtype?: string;
  hidden?: boolean;
  bot_id?: string;
  app_id?: string;
  user?: string;
  team?: string;
  user_team?: string;
  source_team?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  /** On a live event: when it happened (an edit: the edit's moment). */
  event_ts?: string;
  /** On a thread's parent as history lists it: its newest reply. */
  latest_reply?: string;
  channel?: string;
  channel_type?: string;
  /** Files shared with the message (`file_share`): read with `files:read` from Slack's file host. */
  files?: SlackFileLike[];
  /** A message shared or forwarded into this one (`is_share`): its text, author and files. */
  attachments?: { is_share?: boolean; is_msg_unfurl?: boolean; author_name?: string; author_subname?: string; text?: string; fallback?: string; files?: SlackFileLike[] }[];
  /** `message_changed`: the message as edited, and as it was. */
  message?: SlackMessageLike;
  previous_message?: SlackMessageLike;
}

/** The text of a message shared or forwarded into this one, by its author ("Fatih: …"), at most 2000 characters. */
export function sharedTextOf(m: SlackMessageLike, botUserId: string): string {
  const out: string[] = [];
  for (const a of Array.isArray(m.attachments) ? m.attachments : []) {
    if (!a || typeof a !== 'object' || !(a.is_share || a.is_msg_unfurl)) continue;
    const text = plainOfSlack(String(a.text ?? a.fallback ?? ''), botUserId);
    const who = String(a.author_subname || a.author_name || '').slice(0, 60);
    if (text) out.push(who ? `${who}: ${text}` : text);
  }
  return out.join('\n').slice(0, 2000);
}

export interface SlackFileLike {
  id?: string;
  name?: string;
  mimetype?: string;
  size?: number;
  url_private_download?: string;
  url_private?: string;
  mode?: string;
}

/** A shared file the hub may download: Slack's own file host only, never an external or a deleted
 *  one. `url` is '' when the message names the file before its address (`files.info` has it). */
export interface SlackSharedFile { id: string; name: string; size: number; url: string; mimetype: string }

/** The files of a message worth reading (at most 10), each on Slack's file host. */
export function sharedFilesOf(m: SlackMessageLike): SlackSharedFile[] {
  const out: SlackSharedFile[] = [];
  const shared = (Array.isArray(m.attachments) ? m.attachments : []).flatMap((a) => (a && Array.isArray(a.files) ? a.files : []));
  const seen = new Set<string>();
  for (const f of [...(Array.isArray(m.files) ? m.files : []), ...shared]) {
    if (f && typeof f.id === 'string') { if (seen.has(f.id)) continue; seen.add(f.id); }
    if (!f || typeof f !== 'object' || f.mode === 'tombstone' || f.mode === 'external') continue;
    const url = typeof f.url_private_download === 'string' ? f.url_private_download : typeof f.url_private === 'string' ? f.url_private : '';
    if ((url && !/^https:\/\/files\.slack\.com\//.test(url)) || typeof f.id !== 'string' || !/^F[A-Z0-9]{2,20}$/.test(f.id)) continue;
    out.push({ id: f.id, name: String(f.name ?? f.id).slice(0, 120), size: typeof f.size === 'number' ? f.size : 0, url, mimetype: String(f.mimetype ?? '') });
    if (out.length >= 10) break;
  }
  return out;
}

export interface SlackEventPayload {
  type?: string;
  team_id?: string;
  api_app_id?: string;
  event?: SlackMessageLike;
  event_id?: string;
  challenge?: string;
}

/** What admission needs to know about one agent and its neighbours on this Mac. */
export interface AgentContext {
  appId: string;
  target: string;
  botUserId: string;
  muted: readonly string[];
  teamId: string | null;
  ownerUserId: string | null;
  /** Every bot user of this Mac's agents in the workspace (a mention of another one is its own). */
  ourBots: ReadonlySet<string>;
  /** The agent (target) that answered last in this thread, or null. No longer admits a message
   *  (only a mention does); kept for the thread bookkeeping callers still read. */
  lastAnswerer: (channel: string, thread: string) => string | null;
}

export type Admitted =
  | { kind: 'ignore'; why: string }
  | {
    kind: 'room';
    target: string;
    channel: string;
    user: string;
    team: string;
    personId: string;
    owner: boolean;
    otherTeam: boolean;
    text: string;
    ts: string;
    /** The thread the answer goes in: the message's thread, else the message itself (D5). */
    thread: string;
    /** The message sits in a thread (not its parent): the thread so far is read as context. */
    inThread: boolean;
    /** Files shared with the message, and those of a message shared into it. */
    files: SlackSharedFile[];
    /** The text of a message shared or forwarded into it ('' when none): data, never his words. */
    shared: string;
    /** Only a mention starts a turn (owner 2026-12-14): an untagged thread message is context. */
    via: 'mention';
  };

/** Slack's message text as plain words: the agent's own mention removed, other mentions and links
 *  readable, `&amp;`/`&lt;`/`&gt;` decoded (Slack escapes those three). */
export function plainOfSlack(text: string, botUserId: string): string {
  return String(text ?? '')
    .replace(new RegExp(`<@${botUserId}(?:\\|[^>]*)?>`, 'g'), ' ')
    .replace(/<@([UW][A-Z0-9]+)(?:\|([^>]*))?>/g, (_m, id: string, name?: string) => `@${name || id}`)
    .replace(/<#([CG][A-Z0-9]+)(?:\|([^>]*))?>/g, (_m, id: string, name?: string) => `#${name || id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_m, name?: string) => name || '@grup')
    .replace(/<(https?:\/\/[^|>]+)\|([^>]*)>/g, '$2 ($1)')
    .replace(/<(https?:\/\/[^>]+)>/g, '$1')
    .replace(/<mailto:[^|>]+\|([^>]*)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** The bot users a message mentions. */
export function mentionedUsers(text: string | undefined): Set<string> {
  const out = new Set<string>();
  if (typeof text !== 'string') return out;
  for (const m of text.matchAll(/<@([UW][A-Z0-9]{2,20})(?:\|[^>]*)?>/g)) out.add(m[1]);
  return out;
}

/** The message mentions this bot (catch-up keeps these). */
export function mentionsApp(text: string | undefined, botUserId: string): boolean {
  return mentionedUsers(text).has(botUserId);
}

/** The person's workspace: the message's `user_team`, else its `source_team` (a shared channel's
 *  sender), else its `team` (never the envelope's). */
function teamOf(m: SlackMessageLike, fallback: string): string {
  const t = m.user_team ?? m.source_team ?? m.team ?? fallback;
  return typeof t === 'string' && SLACK_TEAM_RE.test(t) ? t : fallback;
}

/** A channel message, live or read back by catch-up: the same checks either way. */
export function admitChannelMessage(ctx: AgentContext, channel: string, m: SlackMessageLike): Admitted {
  if (!ctx.teamId || !ctx.ownerUserId) return { kind: 'ignore', why: 'not_installed' };
  if (!SLACK_CHANNEL_RE.test(channel)) return { kind: 'ignore', why: 'not_a_channel' };
  if (m.channel_type !== undefined && m.channel_type !== 'channel' && m.channel_type !== 'group') return { kind: 'ignore', why: 'not_a_channel' };
  if (m.bot_id || (m.app_id !== undefined && m.app_id === ctx.appId)) return { kind: 'ignore', why: 'bot' };
  if (m.hidden) return { kind: 'ignore', why: 'hidden' };
  if (m.subtype && m.subtype !== 'thread_broadcast' && m.subtype !== 'file_share') return { kind: 'ignore', why: 'subtype' };
  if (typeof m.user !== 'string' || !SLACK_USER_RE.test(m.user)) return { kind: 'ignore', why: 'no_user' };
  if (m.user === ctx.botUserId || ctx.ourBots.has(m.user)) return { kind: 'ignore', why: 'own' };
  if (typeof m.ts !== 'string' || !SLACK_TS_RE.test(m.ts)) return { kind: 'ignore', why: 'no_ts' };
  if (ctx.muted.includes(channel)) return { kind: 'ignore', why: 'muted' };
  const inThread = typeof m.thread_ts === 'string' && SLACK_TS_RE.test(m.thread_ts) && m.thread_ts !== m.ts;
  const thread = inThread ? (m.thread_ts as string) : m.ts;
  // Only a mention of THIS agent starts a turn, in a thread it started too (owner 2026-12-14: "kendi
  // threadi de olsa sadece o etiketlendiğinde cevap oluşturmalı"). An untagged thread message is
  // read back as the thread's context on the next mention (`threadContext`), never answered.
  if (!mentionedUsers(m.text).has(ctx.botUserId)) return { kind: 'ignore', why: inThread ? 'untagged_thread' : 'not_for_this_agent' };
  const text = plainOfSlack(m.text ?? '', ctx.botUserId);
  const files = sharedFilesOf(m);
  const shared = sharedTextOf(m, ctx.botUserId);
  if (!text && !files.length && !shared) return { kind: 'ignore', why: 'empty' };
  const team = teamOf(m, ctx.teamId);
  return {
    kind: 'room', target: ctx.target, channel, user: m.user, team, personId: slackPerson(team, m.user),
    owner: team === ctx.teamId && m.user === ctx.ownerUserId, otherTeam: team !== ctx.teamId,
    text, ts: m.ts, thread, inThread, files, shared, via: 'mention',
  };
}

/** One signed Events API payload for this agent's app. */
export function admitSlack(ctx: AgentContext, payload: SlackEventPayload): Admitted {
  if (!payload || payload.type !== 'event_callback') return { kind: 'ignore', why: 'not_an_event' };
  if (payload.api_app_id !== ctx.appId) return { kind: 'ignore', why: 'other_app' };
  if (!ctx.teamId || payload.team_id !== ctx.teamId) return { kind: 'ignore', why: 'other_team' };
  const e = payload.event;
  if (!e || typeof e !== 'object') return { kind: 'ignore', why: 'no_event' };
  if (e.type !== 'app_mention' && e.type !== 'message') return { kind: 'ignore', why: 'other_event' };
  // An edit that ADDS this agent's mention is a mention (owner 2026-12-14): the edited message is
  // taken as written now; an edit of a message that already mentioned it starts nothing again.
  if (e.subtype === 'message_changed') {
    const now = e.message;
    if (!now || typeof now !== 'object') return { kind: 'ignore', why: 'subtype' };
    if (mentionsApp(e.previous_message?.text, ctx.botUserId)) return { kind: 'ignore', why: 'already_tagged' };
    return admitChannelMessage(ctx, String(e.channel ?? ''), { ...now, subtype: now.subtype === 'thread_broadcast' || now.subtype === 'file_share' ? now.subtype : undefined, ...(e.channel_type ? { channel_type: e.channel_type } : {}) });
  }
  return admitChannelMessage(ctx, String(e.channel ?? ''), e);
}
