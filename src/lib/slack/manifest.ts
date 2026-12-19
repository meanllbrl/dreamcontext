/**
 * One agent's Slack app manifest (slack-uye-botlari C4). Every agent (a project's Super, each AI
 * Team member) is its own app, made by `apps.manifest.create` with NO event block (Slack would
 * verify a request URL before the app exists here), then updated with the event URL on the Slack
 * host (C3 H3). Mentions in channels only: no DMs (messages tab off), no interactivity, no Socket
 * Mode, no token rotation.
 */
import { agentDisplayName } from '../agent-identity.js';
import { SLACK_BOT_EVENTS, SLACK_BOT_SCOPES } from './contract.js';

/** Slack's limit for an app's name. */
const NAME_MAX = 35;

/**
 * An agent's app name as Slack shows it (owner 2026-12-13): a project's main agent IS the project,
 * so its app carries the project's name as the app shows it (the registered name, "dreamcontext",
 * never the folder's "dreamcontext-brain"), and no name says "Super"; a member is its own name.
 * On a name clash a member becomes "<name> (<project>)", the project "<project> agent".
 */
export function slackAgentName(o: { target: string; memberName?: string | null; projectName: string; clash?: boolean }): string {
  const clean = (s: string) => String(s ?? '').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim();
  const project = clean(o.projectName) || 'dreamcontext';
  // The name every surface gives this agent (`agent-identity.ts`), cleaned for Slack.
  let name = o.target === 'super' ? project : (clean(agentDisplayName({ target: o.target, memberName: o.memberName, projectName: project })) || 'Agent');
  if (o.clash) name = o.target === 'super' ? `${project} agent` : `${name} (${project})`;
  return name.length > NAME_MAX ? name.slice(0, NAME_MAX).trimEnd() : name;
}

/** The Slack host's paths an app is pointed at (made by `slackHostUrls`, never by hand). */
export interface SlackHostUrls { events: (appId: string) => string; oauth: string }

export function slackHostUrls(host: string): SlackHostUrls {
  return { events: (appId) => `https://${host}/slack/events/${appId}`, oauth: `https://${host}/slack/oauth` };
}

/** The OAuth return of one app (a sub-path of the registered redirect URL). */
export const slackOAuthReturn = (host: string, appId: string): string => `https://${host}/slack/oauth/${appId}`;

/**
 * The manifest. `eventsUrl` absent = the create form (no event block); present = the update that
 * adds the request URL and the bot events (also the re-enable after Slack disabled them).
 */
export function slackAgentManifest(name: string, urls: SlackHostUrls, eventsUrl?: string): Record<string, unknown> {
  const settings: Record<string, unknown> = {
    interactivity: { is_enabled: false },
    org_deploy_enabled: false,
    socket_mode_enabled: false,
    token_rotation_enabled: false,
  };
  if (eventsUrl) settings.event_subscriptions = { request_url: eventsUrl, bot_events: [...SLACK_BOT_EVENTS] };
  return {
    display_information: { name, description: 'A dreamcontext agent. Mention it in a channel it is in.' },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: false, messages_tab_read_only_enabled: false },
      bot_user: { display_name: name, always_online: true },
    },
    oauth_config: { redirect_urls: [urls.oauth], scopes: { bot: [...SLACK_BOT_SCOPES] } },
    settings,
  };
}
