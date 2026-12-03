/**
 * The Slack carrier's shapes and limits (slack-izin-profili C3, D1-D5, S1-S4).
 *
 * One Slack app per project ("dreamcontext · <project>"), made from a prefilled manifest link; its
 * two tokens live only in `~/.dreamcontext/slack/<scope>/app.json` (0600, one writer: `store.ts`).
 * Each agent (the Super, an AI Team member) has its own switch and channels inside that one app,
 * and posts under its own name. An agent's Slack rides its Telegram bot (D2): his cards, his private
 * replies and the way into that agent's Super all go through that bot's binding.
 */

export const SLACK_BOT_TOKEN_RE = /^xoxb-[A-Za-z0-9-]{20,250}$/;
export const SLACK_APP_TOKEN_RE = /^xapp-[A-Za-z0-9-]{20,250}$/;
export const SLACK_TEAM_RE = /^[TE][A-Z0-9]{2,20}$/;
export const SLACK_USER_RE = /^[UW][A-Z0-9]{2,20}$/;
export const SLACK_APP_ID_RE = /^A[A-Z0-9]{2,20}$/;
export const SLACK_BOT_ID_RE = /^B[A-Z0-9]{2,20}$/;
/** A channel the app can answer in: public (C…) or private (G…). Never a DM (D…). */
export const SLACK_CHANNEL_RE = /^[CG][A-Z0-9]{2,30}$/;
/** A Slack message timestamp ("1733222333.000200"). */
export const SLACK_TS_RE = /^\d{9,11}\.\d{1,8}$/;
/** An agent inside the app: `super` or an AI Team member's slug (as a Telegram target). */
export const SLACK_TARGET_RE = /^[a-z0-9-]{1,64}$/;

/** The kinds of message the Slack side ever sends (S3). Anything else is refused by `slackSend`. */
export const SLACK_KINDS = ['room-say', 'room-line', 'routine-post', 'dm-line'] as const;
export type SlackKind = typeof SLACK_KINDS[number];

/** One Slack message's text at most (Slack takes more; long answers read better split). */
export const SLACK_TEXT_MAX = 3500;
/** How far back the catch-up reads after the socket was down (D5). */
export const SLACK_CATCHUP_MS = 24 * 60 * 60 * 1000;
/** A Slack user's display name is read again after a day. */
export const SLACK_LABEL_TTL_MS = 24 * 60 * 60 * 1000;
/** The pairing code (S2): 128 bits, base32, single use, 10 minutes; five wrong tries lock a sender. */
export const SLACK_PAIRING_TTL_MS = 10 * 60 * 1000;
export const SLACK_PAIRING_MAX_WRONG = 5;
export const SLACK_PAIRING_CODE_RE = /^[A-Z2-7]{26}$/;
export const SLACK_PAIRING_ID_RE = /^[A-Za-z0-9_-]{22}$/;

export interface SlackChannel { id: string; name: string }

export interface SlackAgent {
  /** The agent answers in Slack at all (off by default; ON needs the owner key and its Telegram bot). */
  on: boolean;
  /** The channels this agent answers in; a channel belongs to at most one agent. */
  channels: SlackChannel[];
}

export interface SlackApp {
  v: 1;
  botToken: string;
  appToken: string;
  teamId: string;
  teamName: string;
  appId: string;
  botUserId: string;
  botId: string;
  /** The owner's own Slack user, set only by his confirm on the Mac (S2). Until then nobody is answered. */
  ownerUserId: string | null;
  ownerLabel: string | null;
  agents: Record<string, SlackAgent>;
}

/** What a route may ever show of the app: no token. */
export type SlackAppView = Omit<SlackApp, 'botToken' | 'appToken'>;

export function viewOf(app: SlackApp): SlackAppView {
  const { botToken: _b, appToken: _a, ...rest } = app;
  return rest;
}

/**
 * The channel cursor (D5): the newest message seen per channel, the threads the app answered, and
 * the catch-up windows a failed read left unread. Catch-up covers only the time the socket was
 * down while the channel was live (its agent ON, the channel ticked): a channel becoming live
 * starts now, and a window whose read failed stays here until a read of it succeeds.
 */
export interface SlackCursor {
  v: 1;
  channels: Record<string, string>;
  /** `<channel>:<thread ts>` → when the app last answered in it (ms). */
  threads: Record<string, number>;
  /** channel → the window (from, to] a catch-up could not read yet (Slack ts). */
  gaps: Record<string, { from: string; to: string }>;
  /**
   * `<channel>:<message ts>` → when it was handed to a room turn (ms), kept past the catch-up
   * floor: THE once-per-message record. A window read again (a kept gap, overlapping the live
   * path, after a restart) never starts a second turn for a message already handed over.
   */
  handled: Record<string, number>;
  /**
   * channel → the moment it last became live (Slack ts): nothing at or before it is ever answered
   * by a catch-up, so a slow catch-up that began before an OFF/ON never brings back the off time.
   */
  starts: Record<string, string>;
}

export const emptyCursor = (): SlackCursor => ({ v: 1, channels: {}, threads: {}, gaps: {}, handled: {}, starts: {} });

/**
 * A channel read that will never succeed by trying again (the app is out of it, it is gone or
 * archived): catch-up drops its window and starts the channel now, so a later re-invite never
 * brings back a day of old mentions.
 */
export const SLACK_DEAD_CHANNEL_ERRORS: ReadonlySet<string> = new Set(['not_in_channel', 'channel_not_found', 'is_archived', 'missing_scope', 'not_authed', 'invalid_auth', 'account_inactive']);

/** A thread read that will never succeed (deleted or out of reach): the thread is dropped, the channel still read. */
export const SLACK_DEAD_THREAD_ERRORS: ReadonlySet<string> = new Set(['thread_not_found', ...SLACK_DEAD_CHANNEL_ERRORS]);

/** The agent a channel belongs to, or null. */
export function agentOfChannel(app: SlackApp, channel: string): string | null {
  for (const [target, a] of Object.entries(app.agents)) if (a.channels.some((c) => c.id === channel)) return target;
  return null;
}

/** A Slack person's id (D7): `slack:<team>:<user>`. */
export const slackPerson = (team: string, user: string): string => `slack:${team}:${user}`;

/** A Slack room's key under the agent's binding folder: cannot collide with a Telegram chat id. */
export const slackRoomKey = (channel: string): `slack-${string}` => `slack-${channel}`;
