/**
 * Which Slack events an agent ever acts on (slack-uye-botlari C3 I2, D5). Pure: the hub passes each
 * signed event of ONE agent's app here and acts only on what comes back.
 *
 * - Only that app's events (`api_app_id`) of the Mac's workspace (`team_id`).
 * - Never a bot's message (any `bot_id`, an app's own user), an edit, a deletion or any other
 *   `subtype` (`thread_broadcast` is the one subtype taken), nor a `hidden` one; never a DM.
 * - A message that mentions THIS agent's bot, in a channel it is in and has not muted → its room.
 * - A message in a thread with no mention of any of this Mac's agents → the agent that answered
 *   last in that thread (D5), and only that one.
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
  text?: string;
  ts?: string;
  thread_ts?: string;
  channel?: string;
  channel_type?: string;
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
  /** The agent (target) that answered last in this thread, or null. */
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
    /** It came by a mention, or as a follow-up in this agent's thread. */
    via: 'mention' | 'follow';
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

/** The person's workspace: the message's `user_team`, else its `team` (never the envelope's). */
function teamOf(m: SlackMessageLike, fallback: string): string {
  const t = m.user_team ?? m.team ?? fallback;
  return typeof t === 'string' && SLACK_TEAM_RE.test(t) ? t : fallback;
}

/** A channel message, live or read back by catch-up: the same checks either way. */
export function admitChannelMessage(ctx: AgentContext, channel: string, m: SlackMessageLike): Admitted {
  if (!ctx.teamId || !ctx.ownerUserId) return { kind: 'ignore', why: 'not_installed' };
  if (!SLACK_CHANNEL_RE.test(channel)) return { kind: 'ignore', why: 'not_a_channel' };
  if (m.channel_type !== undefined && m.channel_type !== 'channel' && m.channel_type !== 'group') return { kind: 'ignore', why: 'not_a_channel' };
  if (m.bot_id || (m.app_id !== undefined && m.app_id === ctx.appId)) return { kind: 'ignore', why: 'bot' };
  if (m.hidden) return { kind: 'ignore', why: 'hidden' };
  if (m.subtype && m.subtype !== 'thread_broadcast') return { kind: 'ignore', why: 'subtype' };
  if (typeof m.user !== 'string' || !SLACK_USER_RE.test(m.user)) return { kind: 'ignore', why: 'no_user' };
  if (m.user === ctx.botUserId || ctx.ourBots.has(m.user)) return { kind: 'ignore', why: 'own' };
  if (typeof m.ts !== 'string' || !SLACK_TS_RE.test(m.ts)) return { kind: 'ignore', why: 'no_ts' };
  if (ctx.muted.includes(channel)) return { kind: 'ignore', why: 'muted' };
  const inThread = typeof m.thread_ts === 'string' && SLACK_TS_RE.test(m.thread_ts) && m.thread_ts !== m.ts;
  const thread = inThread ? (m.thread_ts as string) : m.ts;
  const mentioned = mentionedUsers(m.text);
  let via: 'mention' | 'follow';
  if (mentioned.has(ctx.botUserId)) via = 'mention';
  else if (inThread && ![...mentioned].some((u) => ctx.ourBots.has(u)) && ctx.lastAnswerer(channel, thread) === ctx.target) via = 'follow';
  else return { kind: 'ignore', why: 'not_for_this_agent' };
  const text = plainOfSlack(m.text ?? '', ctx.botUserId);
  if (!text) return { kind: 'ignore', why: 'empty' };
  const team = teamOf(m, ctx.teamId);
  return {
    kind: 'room', target: ctx.target, channel, user: m.user, team, personId: slackPerson(team, m.user),
    owner: team === ctx.teamId && m.user === ctx.ownerUserId, otherTeam: team !== ctx.teamId,
    text, ts: m.ts, thread, via,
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
  return admitChannelMessage(ctx, String(e.channel ?? ''), e);
}
