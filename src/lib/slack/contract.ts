/**
 * The Slack carrier's shapes and limits (slack-uye-botlari C1-C4).
 *
 * Every agent (a project's Super, each AI Team member) is its OWN Slack app, created by dreamcontext
 * through Slack's manifest API with the owner's App Configuration Token, installed by his one Allow
 * (OAuth v2), and reached over HTTP events through ONE signed-only Slack host per Mac. Secrets live
 * only in `~/.dreamcontext/slack/config.json` (the configuration token, the workspace, the owner) and
 * `~/.dreamcontext/slack/<scope>/apps.json` (each agent's app), 0600, one writer each.
 */

export const SLACK_BOT_TOKEN_RE = /^xoxb-[A-Za-z0-9-]{20,250}$/;
/** The App Configuration Token Slack's "Your apps" page generates (access, then its refresh). */
export const SLACK_CONFIG_ACCESS_RE = /^xoxe\.xoxp-[A-Za-z0-9-]{20,400}$/;
export const SLACK_CONFIG_REFRESH_RE = /^xoxe-[A-Za-z0-9-]{20,400}$/;
export const SLACK_TEAM_RE = /^[TE][A-Z0-9]{2,20}$/;
export const SLACK_USER_RE = /^[UW][A-Z0-9]{2,20}$/;
export const SLACK_APP_ID_RE = /^A[A-Z0-9]{2,20}$/;
/** A Slack app's OAuth client id ("1234567890.1234567890"). */
export const SLACK_CLIENT_ID_RE = /^\d{4,20}\.\d{4,20}$/;
/** A client or signing secret (hex as Slack mints them). */
export const SLACK_SECRET_RE = /^[a-f0-9]{16,64}$/;
/** A channel the app can answer in: public (C…) or private (G…). Never a DM (D…). */
export const SLACK_CHANNEL_RE = /^[CG][A-Z0-9]{2,30}$/;
/** A Slack message timestamp ("1733222333.000200"). */
export const SLACK_TS_RE = /^\d{9,11}\.\d{1,8}$/;
/** An agent: `super` or an AI Team member's slug (as a Telegram target). */
export const SLACK_TARGET_RE = /^[a-z0-9-]{1,64}$/;
/** The Slack host's own key: 8 base32 letters, the App host shape (`APP_KEY_RE`). */
export const SLACK_HOST_KEY_RE = /^[a-z2-7]{8}$/;

/** The kinds of message the Slack side ever sends (C4 O1). Anything else is refused by `send`. */
export const SLACK_KINDS = ['room-say', 'room-line', 'routine-post'] as const;
export type SlackKind = typeof SLACK_KINDS[number];

/** One Slack message's text at most (Slack takes more; long answers read better split). */
export const SLACK_TEXT_MAX = 3500;
/** How far back the catch-up reads after the Mac was away (D4). */
export const SLACK_CATCHUP_MS = 24 * 60 * 60 * 1000;
/** A Slack user's display name is read again after a day. */
export const SLACK_LABEL_TTL_MS = 24 * 60 * 60 * 1000;
/** The configuration token is renewed when it ends within this (single flight). */
export const SLACK_CONFIG_RENEW_MS = 10 * 60 * 1000;
/** An OAuth state lives this long and is used once (C3 I3). */
export const SLACK_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/** The bot scopes every agent's app asks for (C4). */
export const SLACK_BOT_SCOPES = ['app_mentions:read', 'channels:history', 'groups:history', 'chat:write', 'users:read', 'channels:read', 'groups:read', 'reactions:write', 'files:write', 'files:read'] as const;
/** The bot events, added with the request URL by the update after create (C3 H3). */
export const SLACK_BOT_EVENTS = ['app_mention', 'message.channels', 'message.groups'] as const;

export interface SlackChannel { id: string; name: string }

/** Where an agent's app is in its life (C1 S1): made, its event URL verified, installed by Allow. */
export type SlackAppState = 'created' | 'url-set' | 'installed';

/** The Mac's one Slack configuration (C1 S1). */
export interface SlackConfig {
  v: 2;
  /** The workspace, set by the first install (every later install must match). */
  team: { id: string; name: string } | null;
  /** The owner's own Slack user: the installer of the first install. */
  ownerUserId: string | null;
  ownerLabel: string | null;
  /** The App Configuration Token (null after Disconnect keeps the host key). */
  cfg: { access: string; refresh: string; exp: number } | null;
  /** The Slack host's own key, minted once per Mac. */
  hostKey: string;
}

/** One agent's own Slack app (C1 S1). Secrets never leave the store and `web.ts`. */
export interface SlackAgentApp {
  appId: string;
  clientId: string;
  clientSecret: string;
  signingSecret: string;
  /** The app's name as Slack shows it. */
  name: string;
  state: SlackAppState;
  /** Written only by the OAuth exchange (C3 I3). */
  botUserId: string | null;
  botToken: string | null;
  /** Channels the agent is in but kept quiet (D5). */
  muted: string[];
}

export interface SlackApps {
  v: 2;
  agents: Record<string, SlackAgentApp>;
}

/** What a route may ever show of an agent's app: no secret. */
export interface SlackAgentView {
  target: string;
  name: string;
  appId: string;
  state: SlackAppState;
  botUserId: string | null;
  muted: string[];
}

export function agentViewOf(target: string, a: SlackAgentApp): SlackAgentView {
  return { target, name: a.name, appId: a.appId, state: a.state, botUserId: a.botUserId, muted: [...a.muted] };
}

/**
 * One agent's channel cursor (D4): the newest message seen per channel, the threads it answered
 * (and when), the windows a failed read left unread, and the once-per-message record.
 */
export interface SlackCursor {
  v: 1;
  channels: Record<string, string>;
  /** `<channel>:<thread ts>` → when this agent last answered in it (ms). */
  threads: Record<string, number>;
  /** channel → the window (from, to] a catch-up could not read yet (Slack ts). */
  gaps: Record<string, { from: string; to: string }>;
  /** `<channel>:<message ts>` → when it was handed to a room turn (ms). THE once record. */
  handled: Record<string, number>;
  /** channel → the moment it last became live (Slack ts): nothing at or before it is answered. */
  starts: Record<string, string>;
}

export const emptyCursor = (): SlackCursor => ({ v: 1, channels: {}, threads: {}, gaps: {}, handled: {}, starts: {} });

/** A channel read that will never succeed by trying again: catch-up drops its window. */
export const SLACK_DEAD_CHANNEL_ERRORS: ReadonlySet<string> = new Set(['not_in_channel', 'channel_not_found', 'is_archived', 'missing_scope', 'not_authed', 'invalid_auth', 'account_inactive']);

/** A thread read that will never succeed (deleted or out of reach): the thread is dropped, the channel still read. */
export const SLACK_DEAD_THREAD_ERRORS: ReadonlySet<string> = new Set(['thread_not_found', ...SLACK_DEAD_CHANNEL_ERRORS]);

/** A Slack person's id (D7): `slack:<team>:<user>`. */
export const slackPerson = (team: string, user: string): string => `slack:${team}:${user}`;

/** A Slack room's key under the agent's binding folder: cannot collide with a Telegram chat id. */
export const slackRoomKey = (channel: string): `slack-${string}` => `slack-${channel}`;

/** A Slack agent's link key (cards, registry): never a Telegram binding key. */
export const slackAgentKey = (scope: string, target: string): string => `slack:${scope}:${target}`;

/** The Slack host as a page shows it (C3 H1): whether this Mac can have it, and whether it is up. */
export interface SlackHostView {
  /** This Mac has a dreamcontext.app address (registered, no own domain). */
  available: boolean;
  /** The host is live through the tunnel now. */
  up: boolean;
  /**
   * Why it is not up: `no_address`, `refused`, `starting` (on its way, within the start budget),
   * `failed` (a named failure, or no answer within {@link SLACK_HOST_START_BUDGET_MS}), or null.
   */
  why: 'no_address' | 'refused' | 'starting' | 'failed' | null;
  /** The step a start is on (`address` → `tunnel` → `check`); null when up or not wanted. */
  step?: 'address' | 'tunnel' | 'check' | null;
  /** When this start began (ms since epoch); null when not wanted. */
  since?: number | null;
  /** The failure in words the page names; `slow` = no failure, but past the start budget. */
  error?: 'no_room' | 'edge_unreachable' | 'rate_limited' | 'edge_full' | 'lease_unreachable' | 'tunnel_failed' | 'slow' | 'other' | null;
}

/**
 * A start that reached neither up nor a named failure in this long says so on the page (`slow`).
 * The probe alone may take 90 s (a fresh DNS record routes in about a minute), so three minutes.
 */
export const SLACK_HOST_START_BUDGET_MS = 3 * 60_000;

/** The Slack page's view of the keeper's Slack host state (pure; `now` for tests). */
export function slackHostViewOf(
  s: { up: boolean; refused: boolean; step: 'address' | 'tunnel' | 'check' | null; since: number | null; error: Exclude<SlackHostView['error'], 'slow' | undefined> },
  now: number,
): SlackHostView {
  if (s.up) return { available: true, up: true, why: null, step: null, since: s.since, error: null };
  if (s.refused) return { available: true, up: false, why: 'refused', step: s.step, since: s.since, error: null };
  // Wanted by the config but never handed to the keeper (its key could not be read): no clock runs, so say it.
  if (s.since === null) return { available: true, up: false, why: 'failed', step: null, since: null, error: 'other' };
  const error = s.error ?? (s.since !== null && now - s.since > SLACK_HOST_START_BUDGET_MS ? 'slow' : null);
  return { available: true, up: false, why: error ? 'failed' : 'starting', step: s.step, since: s.since, error };
}

/** One agent as a route returns it: never a secret. `channels` only for an installed agent (null = Slack did not answer). */
export interface SlackAgentStatus extends SlackAgentView {
  channels: SlackChannel[] | null;
  /** An installed app's SLACK_BOT_SCOPES its token was never granted (made before they joined):
   *  the row offers "Add to Slack again". Empty or absent = nothing missing (or Slack did not say). */
  missingScopes?: string[];
}

/** `GET /api/slack`: the Mac's connection and this project's agents. */
export interface SlackStatusView {
  /** A configuration token is saved. */
  connected: boolean;
  /** A file was changed by something else: nothing in it is trusted. */
  tamper: boolean;
  workspace: string | null;
  ownerLabel: string | null;
  host: SlackHostView;
  /** An old one-app install (3 Dec) is still in the workspace: delete it in Slack. */
  oldApp: boolean;
  agents: SlackAgentStatus[];
  /**
   * The project's main agent as Slack names and draws it (`agent-identity.ts`): the project's
   * registered name and whether it has a logo (its stamp busts the image cache). Never "Super".
   */
  project: { name: string; logo: boolean; logoStamp: number | null };
}
