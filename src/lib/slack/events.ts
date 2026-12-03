/**
 * Which Slack events the agents ever act on (slack-izin-profili S2, D3, D4). Pure: the hub passes
 * every Socket Mode envelope's payload here and acts only on what comes back.
 *
 * - Only this app's events of this workspace (`api_app_id`, `team_id`).
 * - Never a bot's message (any `bot_id`, the app's own user), an edit, a deletion or any other
 *   `subtype` (a mention broadcast to the channel from a thread, `thread_broadcast`, is the one
 *   subtype taken), nor a `hidden` one.
 * - A mention in a channel ticked for an agent that is ON → that agent's room. An unticked channel,
 *   or an agent switched off: nothing. Until the owner is paired, no room message at all.
 * - Any DM → only the pairing check (or one fixed line); never a turn.
 */
import {
  SLACK_CHANNEL_RE, SLACK_TEAM_RE, SLACK_TS_RE, SLACK_USER_RE, agentOfChannel, slackPerson, type SlackApp,
} from './contract.js';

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
    /** The thread the answer goes in: the message's thread, else the message itself (D4). */
    thread: string;
  }
  | { kind: 'dm'; channel: string; user: string; team: string; text: string };

/** Slack's message text as plain words: the app's own mention removed, other mentions and links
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

/** The message mentions the app (catch-up reads whole channels and keeps only these). */
export function mentionsApp(text: string | undefined, botUserId: string): boolean {
  return typeof text === 'string' && new RegExp(`<@${botUserId}(?:\\|[^>]*)?>`).test(text);
}

/** The person's workspace: the message's `user_team`, else its `team` (never the envelope's). */
function teamOf(m: SlackMessageLike, fallback: string): string {
  const t = m.user_team ?? m.team ?? fallback;
  return typeof t === 'string' && SLACK_TEAM_RE.test(t) ? t : fallback;
}

/** A channel message, live or read back by catch-up: the same checks either way. */
export function admitChannelMessage(app: SlackApp, channel: string, m: SlackMessageLike): Admitted {
  if (!SLACK_CHANNEL_RE.test(channel)) return { kind: 'ignore', why: 'not_a_channel' };
  if (m.bot_id || m.app_id === app.appId) return { kind: 'ignore', why: 'bot' };
  if (m.hidden) return { kind: 'ignore', why: 'hidden' };
  if (m.subtype && m.subtype !== 'thread_broadcast') return { kind: 'ignore', why: 'subtype' };
  if (typeof m.user !== 'string' || !SLACK_USER_RE.test(m.user)) return { kind: 'ignore', why: 'no_user' };
  if (m.user === app.botUserId) return { kind: 'ignore', why: 'own' };
  if (typeof m.ts !== 'string' || !SLACK_TS_RE.test(m.ts)) return { kind: 'ignore', why: 'no_ts' };
  if (!app.ownerUserId) return { kind: 'ignore', why: 'not_paired' };
  const target = agentOfChannel(app, channel);
  if (!target) return { kind: 'ignore', why: 'unticked' };
  if (!app.agents[target]?.on) return { kind: 'ignore', why: 'agent_off' };
  const team = teamOf(m, app.teamId);
  const text = plainOfSlack(m.text ?? '', app.botUserId);
  if (!text) return { kind: 'ignore', why: 'empty' };
  const thread = typeof m.thread_ts === 'string' && SLACK_TS_RE.test(m.thread_ts) ? m.thread_ts : m.ts;
  return {
    kind: 'room', target, channel, user: m.user, team, personId: slackPerson(team, m.user),
    owner: team === app.teamId && m.user === app.ownerUserId, otherTeam: team !== app.teamId,
    text, ts: m.ts, thread,
  };
}

/** One Socket Mode `events_api` payload. */
export function admitSlack(app: SlackApp, payload: SlackEventPayload): Admitted {
  if (!payload || payload.type !== 'event_callback') return { kind: 'ignore', why: 'not_an_event' };
  if (payload.api_app_id !== app.appId) return { kind: 'ignore', why: 'other_app' };
  if (payload.team_id !== app.teamId) return { kind: 'ignore', why: 'other_team' };
  const e = payload.event;
  if (!e || typeof e !== 'object') return { kind: 'ignore', why: 'no_event' };
  if (e.type === 'app_mention') return admitChannelMessage(app, String(e.channel ?? ''), e);
  if (e.type === 'message' && e.channel_type === 'im') {
    if (e.bot_id || e.app_id === app.appId || e.hidden || e.subtype) return { kind: 'ignore', why: 'bot' };
    if (typeof e.user !== 'string' || !SLACK_USER_RE.test(e.user) || e.user === app.botUserId) return { kind: 'ignore', why: 'no_user' };
    if (typeof e.channel !== 'string' || !/^D[A-Z0-9]{2,30}$/.test(e.channel)) return { kind: 'ignore', why: 'not_a_dm' };
    return { kind: 'dm', channel: e.channel, user: e.user, team: teamOf(e, app.teamId), text: plainOfSlack(e.text ?? '', app.botUserId) };
  }
  return { kind: 'ignore', why: 'other_event' };
}

/** `bagla <code>` (any case, extra spaces) → the code; anything else → null. */
export function pairingCodeOf(text: string): string | null {
  const m = /^\s*ba[gğ]la\s+([A-Za-z2-7]{20,40})\s*$/iu.exec(String(text ?? ''));
  return m ? m[1].toUpperCase() : null;
}
