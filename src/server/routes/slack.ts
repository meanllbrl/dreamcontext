/**
 * Slack setup routes (slack-izin-profili S4, D1-D3). Page-called, vault-scoped (`/api/slack…`):
 * the desktop page only, never a run's window token.
 *
 * Saving the tokens, confirming the pairing, ticking a channel and turning an agent ON need the
 * desktop, loopback and the owner key (`fromOwnerPage`); switching OFF, unticking and disconnecting
 * are keyless (less leaves). No route ever returns a token.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { isDesktop } from '../desktop.js';
import { isCrossSiteRequest, isLoopback, isLoopbackHostHeader } from './agent-spawn-shared.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { fromPageHeaders } from './telegram.js';
import { telegramHub } from '../telegram/hub.js';
import { slackHubs, type SlackHub } from '../slack/hub.js';
import { listBindings, readBinding, scopeOfContextRoot } from '../../lib/telegram/config.js';
import {
  SLACK_APP_TOKEN_RE, SLACK_BOT_TOKEN_RE, SLACK_CHANNEL_RE, SLACK_TARGET_RE, SLACK_USER_RE, SLACK_PAIRING_ID_RE,
  agentOfChannel, viewOf, type SlackApp,
} from '../../lib/slack/contract.js';
import { readSlackApp, removeSlackApp, startChannelsNow, writeSlackApp } from '../../lib/slack/store.js';
import { slackAppName, slackManifestLink, slackManifestYaml } from '../../lib/slack/manifest.js';
import { SlackWeb } from '../../lib/slack/web.js';
import type { Router } from '../router.js';

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string) => Promise<void>;

const fromRun = (req: IncomingMessage) => req.headers['x-dreamcontext-window-token'] !== undefined;

function pageReadOk(req: IncomingMessage): boolean {
  return isDesktop() && isLoopback(req) && isLoopbackHostHeader(req) && !isCrossSiteRequest(req) && !fromRun(req);
}
const keylessOk = (req: IncomingMessage) => !fromRun(req) && fromPageHeaders(req);
const ownerOk = (req: IncomingMessage) => !fromRun(req) && isDesktop() && isLoopback(req) && fromOwnerPage(req);

function refuseOwner(req: IncomingMessage, res: ServerResponse, why: string): void {
  sendError(res, 403, 'owner_key_required', ownerRefusalMessage(req, why));
}

const projectNameOf = (contextRoot: string) => basename(dirname(contextRoot));

/** The scope's hub; null when the Mac app's server is not running Telegram (Slack rides it). */
function hubOf(contextRoot: string): SlackHub | null {
  return slackHubs()?.of(scopeOfContextRoot(contextRoot)) ?? null;
}

/** The agent has a Telegram bot bound (D2): this project's, or a global member's. */
export function hasTelegramBot(scope: string, target: string): boolean {
  try { if (readBinding(scope, target).ok) return true; } catch { /* invalid target */ }
  try { return readBinding('global', target).ok; } catch { return false; }
}

const status: Handler = async (req, res, _p, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'Slack settings are shown in the Mac app only.'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const target = new URL(req.url ?? '/', 'http://x').searchParams.get('target');
  const r = readSlackApp(scope);
  const hub = hubOf(contextRoot);
  const channels = r.app && hub ? await hub.channelList() : null;
  sendJson(res, 200, {
    app: r.app ? viewOf(r.app) : null,
    tamper: r.tamper,
    state: hub?.state ?? 'idle',
    channels,
    manifestLink: slackManifestLink(projectNameOf(contextRoot)),
    // How people mention the app ("@<name>"), for the page's invite hint.
    appName: slackAppName(projectNameOf(contextRoot)),
    ...(target && SLACK_TARGET_RE.test(target) ? { target, bot: hasTelegramBot(scope, target) } : {}),
  });
};

const manifest: Handler = async (req, res, _p, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'Slack settings are shown in the Mac app only.'); return; }
  sendJson(res, 200, { link: slackManifestLink(projectNameOf(contextRoot)), yaml: slackManifestYaml(projectNameOf(contextRoot)) });
};

/** The two tokens, checked with Slack before anything is kept (S1, S4). */
const tokens: Handler = async (req, res, _p, contextRoot) => {
  if (!ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app connects Slack.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const botToken = typeof body?.botToken === 'string' ? body.botToken.trim() : '';
  const appToken = typeof body?.appToken === 'string' ? body.appToken.trim() : '';
  if (!SLACK_BOT_TOKEN_RE.test(botToken)) { sendError(res, 400, 'bad_bot_token', 'The Bot User OAuth Token starts with xoxb-.'); return; }
  if (!SLACK_APP_TOKEN_RE.test(appToken)) { sendError(res, 400, 'bad_app_token', 'The App-Level Token starts with xapp-.'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const hub = hubOf(contextRoot);
  const web = hub?.web ?? new SlackWeb();
  const auth = await web.authTest(botToken);
  if (!auth.ok) { sendError(res, 400, 'bot_token_refused', `Slack did not accept the bot token (${auth.error}).`); return; }
  const info = await web.botInfo(botToken, auth.bot_id);
  const appId = info.ok ? info.bot.app_id ?? '' : '';
  if (!appId) { sendError(res, 400, 'app_unknown', 'Slack did not say which app this bot belongs to.'); return; }
  const conn = await web.connectionsOpen(appToken);
  if (!conn.ok) { sendError(res, 400, 'app_token_refused', `Slack did not accept the app token (${conn.error}). It needs the connections:write scope.`); return; }
  const was = readSlackApp(scope).app;
  const same = was && was.teamId === auth.team_id && was.appId === appId;
  const app: SlackApp = {
    v: 1, botToken, appToken, teamId: auth.team_id, teamName: String(auth.team ?? '').slice(0, 80), appId,
    botUserId: auth.user_id, botId: auth.bot_id,
    // Another workspace or another app: the old owner and agents never carry over.
    ownerUserId: same ? was.ownerUserId : null, ownerLabel: same ? was.ownerLabel : null,
    agents: same ? was.agents : {},
  };
  try { writeSlackApp(scope, app); } catch { sendError(res, 400, 'bad_app', 'Slack answered with ids this app cannot keep.'); return; }
  hub?.restart();
  sendJson(res, 200, { ok: true, app: viewOf(app) });
};

const pairingMint: Handler = async (req, res, _p, contextRoot) => {
  if (!keylessOk(req)) { sendError(res, 403, 'owner_page_only', 'Only the app\'s own page pairs Slack.'); return; }
  const hub = hubOf(contextRoot);
  if (!hub || !readSlackApp(hub.scope).app) { sendError(res, 409, 'not_connected', 'Connect the Slack app first.'); return; }
  sendJson(res, 200, hub.pairing.mint());
};

const pairingPreview: Handler = async (req, res, params, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'Slack settings are shown in the Mac app only.'); return; }
  if (!SLACK_PAIRING_ID_RE.test(params.id ?? '')) { sendError(res, 400, 'bad_id', 'Malformed id.'); return; }
  const hub = hubOf(contextRoot);
  const app = hub ? readSlackApp(hub.scope).app : null;
  const p = hub?.pairing.preview(params.id) ?? null;
  sendJson(res, 200, { pending: p ? { userId: p.userId, label: p.label, teamName: app?.teamName ?? '' } : null, live: !!hub?.pairing.current() });
};

const pairingConfirm: Handler = async (req, res, params, contextRoot) => {
  if (!ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app pairs his Slack.'); return; }
  if (!SLACK_PAIRING_ID_RE.test(params.id ?? '')) { sendError(res, 400, 'bad_id', 'Malformed id.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const userId = typeof body?.userId === 'string' ? body.userId : '';
  if (!SLACK_USER_RE.test(userId)) { sendError(res, 400, 'bad_body', 'Body must be { userId }.'); return; }
  const hub = hubOf(contextRoot);
  if (!hub) { sendError(res, 503, 'slack_unavailable', 'Slack works only in the Mac app.'); return; }
  const app = readSlackApp(hub.scope).app;
  if (!app) { sendError(res, 409, 'not_connected', 'Connect the Slack app first.'); return; }
  const r = hub.pairing.confirm(params.id, userId);
  if (r.result !== 'ok') { sendError(res, 409, r.result, 'This pairing is no longer valid: make a new code.'); return; }
  writeSlackApp(hub.scope, { ...app, ownerUserId: r.pending.userId, ownerLabel: r.pending.label });
  sendJson(res, 200, { ok: true, ownerLabel: r.pending.label });
};

/**
 * One agent's switch or one channel (D2). ON and ticking need the owner key; OFF and unticking are
 * keyless and stop the agent's rooms at once. ON needs the agent's Telegram bot; a channel belongs
 * to one agent.
 */
const agent: Handler = async (req, res, _p, contextRoot) => {
  if (!keylessOk(req)) { sendError(res, 403, 'owner_page_only', 'Only the app\'s own page changes Slack.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const target = typeof body?.target === 'string' ? body.target : '';
  if (!SLACK_TARGET_RE.test(target)) { sendError(res, 400, 'bad_body', 'Body must name the agent (target).'); return; }
  const on = typeof body?.on === 'boolean' ? body.on : undefined;
  const channel = typeof body?.channel === 'string' ? body.channel : undefined;
  const tick = typeof body?.tick === 'boolean' ? body.tick : undefined;
  if (on === undefined && (channel === undefined || tick === undefined)) { sendError(res, 400, 'bad_body', 'Body must be { target, on } or { target, channel, tick }.'); return; }
  if (channel !== undefined && !SLACK_CHANNEL_RE.test(channel)) { sendError(res, 400, 'bad_body', 'Malformed channel.'); return; }
  const widens = on === true || tick === true;
  if (widens && !ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app lets an agent answer in Slack.'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const app = readSlackApp(scope).app;
  if (!app) { sendError(res, 409, 'not_connected', 'Connect the Slack app first.'); return; }
  const hub = hubOf(contextRoot);
  const cur = app.agents[target] ?? { on: false, channels: [] };
  const next = { on: cur.on, channels: [...cur.channels] };
  const stopped: string[] = [];
  if (on !== undefined) {
    if (on && !hasTelegramBot(scope, target)) { sendError(res, 409, 'telegram_bot_required', 'Önce Telegram botunu bağla.'); return; }
    if (on && !app.ownerUserId) { sendError(res, 409, 'not_paired', 'Pair your own Slack user first.'); return; }
    next.on = on;
    if (!on) stopped.push(...next.channels.map((c) => c.id));
  }
  if (channel !== undefined && tick !== undefined) {
    if (tick) {
      const owner = agentOfChannel(app, channel);
      if (owner && owner !== target) { sendError(res, 409, 'channel_taken', `This channel already belongs to ${owner}.`); return; }
      const list = hub ? await hub.channelList(true) : null;
      const found = list?.find((c) => c.id === channel);
      if (!found) { sendError(res, 409, 'not_in_channel', 'Invite the app to this channel in Slack first.'); return; }
      if (!next.channels.some((c) => c.id === channel)) next.channels.push({ id: found.id, name: found.name });
    } else {
      next.channels = next.channels.filter((c) => c.id !== channel);
      stopped.push(channel);
    }
  }
  // Stop the rooms BEFORE the file says off: a turn in flight sees `live()` false after this.
  const rooms = telegramHub()?.rooms;
  if (hub && rooms) for (const c of hub.carriersOf(target)) if (stopped.includes(String(c.key).slice('slack-'.length))) rooms.stopRoom(c);
  const agents = { ...app.agents };
  if (!next.on && !next.channels.length) delete agents[target];
  else agents[target] = next;
  // A channel that becomes live here (its agent ON and it ticked) starts now: a later catch-up
  // never answers what was said while it was off or unticked.
  const wasLive = new Set(cur.on ? cur.channels.map((c) => c.id) : []);
  startChannelsNow(scope, next.on ? next.channels.map((c) => c.id).filter((c) => !wasLive.has(c)) : [], Date.now());
  writeSlackApp(scope, { ...app, agents });
  sendJson(res, 200, { ok: true, agent: agents[target] ?? { on: false, channels: [] } });
};

const disconnect: Handler = async (req, res, _p, contextRoot) => {
  if (!keylessOk(req)) { sendError(res, 403, 'owner_page_only', 'Only the app\'s own page changes Slack.'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const hub = hubOf(contextRoot);
  const rooms = telegramHub()?.rooms;
  if (hub && rooms) for (const c of hub.carriers()) rooms.stopRoom(c);
  hub?.stop();
  hub?.pairing.void();
  removeSlackApp(scope);
  sendJson(res, 200, { ok: true });
};

/** The routine dialog's places (C5): this project's bound Telegram groups and the app's channels. */
const targets: Handler = async (req, res, _p, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'Shown in the Mac app only.'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const groups: { chatId: number; title: string; bot: string }[] = [];
  for (const b of listBindings()) {
    if ((b.scope !== scope && b.scope !== 'global') || !b.read.ok) continue;
    for (const g of b.read.binding.groups ?? []) groups.push({ chatId: g.chatId, title: g.title, bot: b.target });
  }
  const hub = hubOf(contextRoot);
  // null = connected but Slack's list could not be read: the dialog then calls a ticked channel
  // "couldn't check", never "the app left" (no app connected: nothing to post to, so []).
  const channels = readSlackApp(scope).app ? (hub ? await hub.channelList() : null) : [];
  sendJson(res, 200, { groups, channels });
};

export function registerSlackRoutes(router: Router): void {
  router.get('/api/slack/manifest', manifest);
  router.get('/api/slack/targets', targets);
  router.post('/api/slack/tokens', tokens);
  router.post('/api/slack/pairing', pairingMint);
  router.get('/api/slack/pairing/:id', pairingPreview);
  router.post('/api/slack/pairing/:id/confirm', pairingConfirm);
  router.post('/api/slack/agent', agent);
  router.post('/api/slack/disconnect', disconnect);
  router.get('/api/slack', status);
}
