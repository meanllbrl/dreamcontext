/**
 * Settings › Slack and a member's Slack section (slack-uye-botlari C4 O2). Page-called,
 * vault-scoped (`/api/slack…`): the desktop page only, never a run's window token, never the phone
 * (`deny(SECRET)` rows in route-policy).
 *
 * Every change (save the configuration token, Add to Slack, mute or unmute a channel, Remove from
 * Slack, Disconnect) needs the desktop, loopback and the owner key (`fromOwnerPage`). A `GET`
 * returns names, states, channels and the owner's Slack name: never a token or a secret. App
 * creates run one at a time.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { isDesktop } from '../desktop.js';
import { isCrossSiteRequest, isLoopback, isLoopbackHostHeader } from './agent-spawn-shared.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { slackHubs, type SlackHubs } from '../slack/hub.js';
import { listBindings, scopeOfContextRoot } from '../../lib/telegram/config.js';
import {
  SLACK_CHANNEL_RE, SLACK_TARGET_RE, agentViewOf, type SlackAgentStatus, type SlackHostView, type SlackStatusView,
} from '../../lib/slack/contract.js';
import { hasOldSlackApp, listSlackScopes, readSlackApps, readSlackConfig, removeSlackScope } from '../../lib/slack/store.js';
import { configAccess, forgetSlackConfig, saveConfigToken } from '../../lib/slack/config-token.js';
import { setMuted, setUpAgentApp } from '../../lib/slack/apps.js';
import { slackAgentName } from '../../lib/slack/manifest.js';
import { slackIconPng, slackIconSource } from '../../lib/slack/icon.js';
import { vaultNameForContextRoot } from '../../lib/app-link.js';
import { agentDisplayName } from '../../lib/agent-identity.js';
import { findContainedVaultLogo } from '../../lib/vault-logo.js';
import { statSync } from 'node:fs';
import { SlackWeb } from '../../lib/slack/web.js';
import { getAgent } from '../../lib/agents/store.js';
import type { Router } from '../router.js';

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string) => Promise<void>;

const fromRun = (req: IncomingMessage) => req.headers['x-dreamcontext-window-token'] !== undefined;

function pageReadOk(req: IncomingMessage): boolean {
  return isDesktop() && isLoopback(req) && isLoopbackHostHeader(req) && !isCrossSiteRequest(req) && !fromRun(req);
}
const ownerOk = (req: IncomingMessage) => !fromRun(req) && isDesktop() && isLoopback(req) && fromOwnerPage(req);

function refuseOwner(req: IncomingMessage, res: ServerResponse, why: string): void {
  sendError(res, 403, 'owner_key_required', ownerRefusalMessage(req, why));
}

/** The project as the app shows it (its registered name, e.g. "dreamcontext"), else its folder's. */
const projectNameOf = (contextRoot: string): string => vaultNameForContextRoot(contextRoot) ?? basename(dirname(contextRoot));

/** The project's main agent as the page draws it: the same name Slack gets, and its logo. */
function projectViewOf(contextRoot: string): SlackStatusView['project'] {
  const logo = findContainedVaultLogo(contextRoot);
  let logoStamp: number | null = null;
  if (logo) { try { logoStamp = Math.round(statSync(logo.path).mtimeMs); } catch { logoStamp = null; } }
  return { name: agentDisplayName({ target: 'super', projectName: projectNameOf(contextRoot) }), logo: !!logo, logoStamp };
}

/** The Slack host's state, from the hooks the server wires (lease keeper). */
export interface SlackHostHooks {
  view(): SlackHostView;
  /** The host wanted (config token saved) or let go (Disconnect). */
  want(on: boolean): void;
  /** Try again now: a fresh start of the host, no backoff wait (optional for older wiring). */
  retry?(): Promise<void>;
}
let hostHooks: SlackHostHooks | null = null;
export function configureSlackHost(h: SlackHostHooks | null): void { hostHooks = h; }
const hostView = (): SlackHostView => hostHooks?.view() ?? { available: false, up: false, why: 'no_address' };

/** One create at a time (Slack's manifest API and the app limit). */
let createChain: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const next = createChain.then(fn, fn);
  createChain = next.catch(() => undefined);
  return next;
}

function hubOrNull(): SlackHubs | null { return slackHubs(); }

async function agentsOf(scope: string, hub: SlackHubs | null): Promise<SlackAgentStatus[]> {
  const out: SlackAgentStatus[] = [];
  for (const [target, a] of Object.entries(readSlackApps(scope).apps?.agents ?? {})) {
    const channels = a.state === 'installed' && hub ? await hub.channelsOf(scope, target).catch(() => null) : null;
    const missing = a.state === 'installed' && hub ? await hub.missingScopes(scope, target).catch(() => null) : null;
    out.push({ ...agentViewOf(target, a), channels, ...(missing?.length ? { missingScopes: missing } : {}) });
  }
  return out;
}

const status: Handler = async (req, res, _p, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'Slack settings are shown in the Mac app only.'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const cfg = readSlackConfig();
  const apps = readSlackApps(scope);
  const body: SlackStatusView = {
    connected: !!cfg.config?.cfg,
    tamper: cfg.tamper || apps.tamper,
    workspace: cfg.config?.team?.name ?? null,
    ownerLabel: cfg.config?.ownerLabel ?? null,
    host: hostView(),
    oldApp: hasOldSlackApp(),
    agents: await agentsOf(scope, hubOrNull()),
    project: projectViewOf(contextRoot),
  };
  sendJson(res, 200, body);
};

/** The configuration token pair, checked with Slack before anything is kept (D1). */
const config: Handler = async (req, res) => {
  if (!ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app connects Slack.'); return; }
  if (!hostView().available) { sendError(res, 409, 'no_address', 'This Mac has no dreamcontext address, so Slack cannot reach it.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const access = typeof body?.access === 'string' ? body.access : '';
  const refresh = typeof body?.refresh === 'string' ? body.refresh : '';
  const hub = hubOrNull();
  const r = await saveConfigToken(hub?.web ?? new SlackWeb(), access, refresh);
  if (!r.ok) { sendError(res, 400, r.error, 'Slack did not accept this configuration token.'); return; }
  hostHooks?.want(true);
  sendJson(res, 200, { ok: true });
};

/**
 * "Add to Slack" (C3 H3): create the agent's app if it has none, point its events at the Slack
 * host (Slack's ok sets it), and return the authorize URL the page opens.
 */
const add: Handler = async (req, res, _p, contextRoot) => {
  if (!ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app adds an agent to Slack.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const target = typeof body?.target === 'string' ? body.target : '';
  if (!SLACK_TARGET_RE.test(target)) { sendError(res, 400, 'bad_body', 'Body must name the agent (target).'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const hub = hubOrNull();
  if (!hub) { sendError(res, 503, 'slack_unavailable', 'Slack works only in the Mac app.'); return; }
  const host = hub.host();
  const hv = hostView();
  if (!host || !hv.available) { sendError(res, 409, 'no_address', 'This Mac has no dreamcontext address, so Slack cannot reach it.'); return; }
  if (!hv.up) { sendError(res, 409, hv.why === 'refused' ? 'host_refused' : 'host_starting', 'The Slack address is not up yet. Try again in a minute.'); return; }
  let memberName: string | null = null;
  if (target !== 'super') {
    const m = getAgent(contextRoot, target);
    if (!m) { sendError(res, 404, 'unknown_agent', 'No such agent in this project.'); return; }
    memberName = m.title || target;
  }
  const project = projectNameOf(contextRoot);
  const r = await oneAtATime(async () => {
    const token = await configAccess(hub.web);
    if (!token) return { ok: false as const, error: 'reconnect', stage: 'create' as const };
    return setUpAgentApp({
      web: hub.web, cfgToken: token, scope, target, host,
      name: slackAgentName({ target, memberName, projectName: project }),
      clashName: slackAgentName({ target, memberName, projectName: project, clash: true }),
      icon: () => slackIconPng(slackIconSource(contextRoot, target)),
    });
  });
  if (!r.ok) {
    // Slack's own code (tokens scrubbed by SlackWeb), so a refusal is never a silent "did not work".
    console.error(`[slack] Add to Slack for ${target} stopped at ${r.stage}: ${r.error}`);
    sendError(res, 409, r.error, `Slack refused at ${r.stage} (${r.error}).`);
    return;
  }
  const url = hub.authorizeUrl(scope, target);
  if (!url) { sendError(res, 409, 'not_ready', 'The app is not ready for Allow yet. Try again.'); return; }
  sendJson(res, 200, { ok: true, url });
};

/** A channel kept quiet, or let speak again (D5). */
const mute: Handler = async (req, res, _p, contextRoot) => {
  if (!ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app changes where an agent answers.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const target = typeof body?.target === 'string' ? body.target : '';
  const channel = typeof body?.channel === 'string' ? body.channel : '';
  const muted = body?.muted;
  if (!SLACK_TARGET_RE.test(target) || !SLACK_CHANNEL_RE.test(channel) || typeof muted !== 'boolean') { sendError(res, 400, 'bad_body', 'Body must be { target, channel, muted }.'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const hub = hubOrNull();
  // Muting stops the room first: a turn in flight sees `live()` false after this.
  if (muted && hub) {
    const rooms = hub.tg.rooms;
    if (rooms) for (const c of hub.carriersOf(scope, target)) if (c.key === `slack-${channel}`) rooms.stopRoom(c);
  }
  const was = readSlackApps(scope).apps?.agents[target]?.muted.includes(channel);
  if (!muted && was) hub?.unmuted(scope, target, channel);
  if (!setMuted(scope, target, channel, muted)) { sendError(res, 404, 'unknown_agent', 'This agent is not in Slack.'); return; }
  sendJson(res, 200, { ok: true });
};

/** Remove from Slack (D11): the agent's app deleted. */
const remove: Handler = async (req, res, _p, contextRoot) => {
  if (!ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app removes an agent from Slack.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const target = typeof body?.target === 'string' ? body.target : '';
  if (!SLACK_TARGET_RE.test(target)) { sendError(res, 400, 'bad_body', 'Body must name the agent (target).'); return; }
  const hub = hubOrNull();
  if (!hub) { sendError(res, 503, 'slack_unavailable', 'Slack works only in the Mac app.'); return; }
  const r = await hub.deleteApp(scopeOfContextRoot(contextRoot), target);
  if (!r.ok) { sendError(res, 409, r.error, `Slack refused (${r.error}).`); return; }
  sendJson(res, 200, { ok: true });
};

/** Disconnect (D11): every app on this Mac deleted, the configuration token forgotten. */
const disconnect: Handler = async (req, res) => {
  if (!ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app disconnects Slack.'); return; }
  const hub = hubOrNull();
  const failed: string[] = [];
  if (hub) {
    hub.stopAllRooms();
    for (const scope of listSlackScopes()) {
      for (const target of Object.keys(readSlackApps(scope).apps?.agents ?? {})) {
        const r = await hub.deleteApp(scope, target);
        if (!r.ok) failed.push(target);
      }
    }
  }
  if (failed.length) { sendError(res, 409, 'reconnect', 'Some apps could not be deleted in Slack. Reconnect and try again.'); return; }
  for (const scope of listSlackScopes()) removeSlackScope(scope);
  forgetSlackConfig();
  hostHooks?.want(false);
  sendJson(res, 200, { ok: true });
};

/** Try again (Settings › Slack): starts the Slack address anew now and answers with its state. */
const retryHost: Handler = async (req, res) => {
  if (!ownerOk(req)) { refuseOwner(req, res, 'Only the owner\'s own click in the app restarts the Slack address.'); return; }
  if (!readSlackConfig().config?.cfg) { sendError(res, 409, 'not_connected', 'Slack is not connected on this Mac.'); return; }
  if (!hostView().available) { sendError(res, 409, 'no_address', 'This Mac has no dreamcontext address, so Slack cannot reach it.'); return; }
  // The pass runs on; the page polls the state, so the answer never waits on a 90 s probe.
  void hostHooks?.retry?.().catch(() => undefined);
  sendJson(res, 200, { host: hostView() });
};

/** The routine dialog's places (C5): this project's bound Telegram groups and the agent's channels. */
const targets: Handler = async (req, res, _p, contextRoot) => {
  if (!pageReadOk(req)) { sendError(res, 403, 'owner_page_only', 'Shown in the Mac app only.'); return; }
  const scope = scopeOfContextRoot(contextRoot);
  const target = new URL(req.url ?? '/', 'http://x').searchParams.get('target') ?? 'super';
  const groups: { chatId: number; title: string; bot: string }[] = [];
  for (const b of listBindings()) {
    if ((b.scope !== scope && b.scope !== 'global') || !b.read.ok) continue;
    for (const g of b.read.binding.groups ?? []) groups.push({ chatId: g.chatId, title: g.title, bot: b.target });
  }
  // The routine's agent's own channels (its app posts there). null = in Slack but the list could not be read.
  let channels: { id: string; name: string }[] | null = [];
  const app = SLACK_TARGET_RE.test(target) ? readSlackApps(scope).apps?.agents[target] : undefined;
  if (app?.state === 'installed') { const hub = hubOrNull(); channels = hub ? await hub.channelsOf(scope, target).catch(() => null) : null; }
  sendJson(res, 200, { groups, channels, agent: target, inSlack: app?.state === 'installed' });
};

export function registerSlackRoutes(router: Router): void {
  router.get('/api/slack/targets', targets);
  router.post('/api/slack/config', config);
  router.post('/api/slack/add', add);
  router.post('/api/slack/mute', mute);
  router.post('/api/slack/remove', remove);
  router.post('/api/slack/disconnect', disconnect);
  router.post('/api/slack/host/retry', retryHost);
  router.get('/api/slack', status);
}
