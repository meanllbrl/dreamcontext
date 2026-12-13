/**
 * Each agent's own Slack app, made and kept by dreamcontext (slack-uye-botlari D1, C1 S1, C3 H3).
 * THE one writer of `<scope>/apps.json`: a record is written only after a create the owner's press
 * started; its bot token only by the OAuth exchange (`recordInstall`, called by the ingress's I3).
 *
 * "Add to Slack" is one press: create (no event block) → record (`created`) → update with the
 * event URL → Slack's signed `url_verification` reaches the ingress → `url-set` → the authorize URL.
 */
import { homedir } from 'node:os';
import {
  SLACK_APP_ID_RE, SLACK_CHANNEL_RE, SLACK_CLIENT_ID_RE, SLACK_SECRET_RE, SLACK_TARGET_RE, type SlackAgentApp, type SlackAppState,
} from './contract.js';
import { listSlackScopes, readSlackApps, writeSlackApps } from './store.js';
import { slackAgentManifest, slackHostUrls } from './manifest.js';
import type { SlackWeb } from './web.js';

function appsOf(scope: string, home: string): Record<string, SlackAgentApp> {
  const r = readSlackApps(scope, home);
  if (r.tamper) throw new Error('slack apps untrusted');
  return { ...(r.apps?.agents ?? {}) };
}

function put(scope: string, agents: Record<string, SlackAgentApp>, home: string): void {
  writeSlackApps(scope, { v: 2, agents }, home);
}

/** One agent's app, or null. */
export function agentApp(scope: string, target: string, home: string = homedir()): SlackAgentApp | null {
  return readSlackApps(scope, home).apps?.agents[target] ?? null;
}

/** An app by its id, across every project on this Mac (the ingress's lookup). */
export function findSlackApp(appId: string, home: string = homedir()): { scope: string; target: string; app: SlackAgentApp } | null {
  if (!SLACK_APP_ID_RE.test(appId)) return null;
  for (const scope of listSlackScopes(home)) {
    const r = readSlackApps(scope, home);
    for (const [target, app] of Object.entries(r.apps?.agents ?? {})) if (app.appId === appId) return { scope, target, app };
  }
  return null;
}

/** Every installed agent of a project. */
export function installedAgents(scope: string, home: string = homedir()): { target: string; app: SlackAgentApp }[] {
  return Object.entries(readSlackApps(scope, home).apps?.agents ?? {}).filter(([, a]) => a.state === 'installed').map(([target, app]) => ({ target, app }));
}

/** A created app's record, secrets and all (state `created`). */
export function recordCreated(scope: string, target: string, c: { appId: string; clientId: string; clientSecret: string; signingSecret: string; name: string }, home: string = homedir()): void {
  if (!SLACK_TARGET_RE.test(target)) throw new Error('invalid target');
  if (!SLACK_APP_ID_RE.test(c.appId) || !SLACK_CLIENT_ID_RE.test(c.clientId) || !SLACK_SECRET_RE.test(c.clientSecret) || !SLACK_SECRET_RE.test(c.signingSecret)) throw new Error('slack answered with ids this app cannot keep');
  const agents = appsOf(scope, home);
  agents[target] = { appId: c.appId, clientId: c.clientId, clientSecret: c.clientSecret, signingSecret: c.signingSecret, name: c.name, state: 'created', botUserId: null, botToken: null, muted: [] };
  put(scope, agents, home);
}

/** Slack verified the app's event URL (the ingress saw the signed challenge). */
export function markUrlSet(scope: string, target: string, home: string = homedir()): void {
  const agents = appsOf(scope, home);
  const a = agents[target];
  if (!a || a.state !== 'created') return;
  agents[target] = { ...a, state: 'url-set' };
  put(scope, agents, home);
}

/** The OAuth exchange's bot token (C3 I3, the only caller). */
export function recordInstall(scope: string, target: string, botToken: string, botUserId: string, home: string = homedir()): void {
  const agents = appsOf(scope, home);
  const a = agents[target];
  if (!a || (a.state !== 'url-set' && a.state !== 'installed')) throw new Error('app not ready for install');
  agents[target] = { ...a, state: 'installed', botToken, botUserId };
  put(scope, agents, home);
}

/** A channel kept quiet (D5) or let speak again. */
export function setMuted(scope: string, target: string, channel: string, muted: boolean, home: string = homedir()): boolean {
  if (!SLACK_CHANNEL_RE.test(channel)) return false;
  const agents = appsOf(scope, home);
  const a = agents[target];
  if (!a) return false;
  const set = new Set(a.muted);
  if (muted) set.add(channel); else set.delete(channel);
  agents[target] = { ...a, muted: [...set] };
  put(scope, agents, home);
  return true;
}

/** The record forgotten (after the app was deleted in Slack, or a refused first install). */
export function dropAgentApp(scope: string, target: string, home: string = homedir()): void {
  const agents = appsOf(scope, home);
  if (!agents[target]) return;
  delete agents[target];
  put(scope, agents, home);
}

export type CreateResult = { ok: true; appId: string; clientId: string } | { ok: false; error: string; stage: 'create' | 'update' | 'verify' };

/**
 * Create (once, with a name-clash retry), record, point the event URL at the Slack host, and wait
 * until the ingress saw Slack's signed challenge (`url-set`). An app that already exists picks up
 * where it stopped.
 */
export async function setUpAgentApp(o: {
  web: SlackWeb; cfgToken: string; scope: string; target: string; name: string; clashName: string; host: string;
  home?: string; verifyWaitMs?: number; sleep?: (ms: number) => Promise<void>;
}): Promise<CreateResult> {
  const home = o.home ?? homedir();
  const urls = slackHostUrls(o.host);
  let app = agentApp(o.scope, o.target, home);
  if (!app) {
    let made = await o.web.manifestCreate(o.cfgToken, slackAgentManifest(o.name, urls));
    let name = o.name;
    if (!made.ok && /name|taken|exists|duplicate/i.test(made.error) && o.clashName !== o.name) {
      name = o.clashName;
      made = await o.web.manifestCreate(o.cfgToken, slackAgentManifest(name, urls));
    }
    if (!made.ok) return { ok: false, error: made.error, stage: 'create' };
    try {
      recordCreated(o.scope, o.target, { appId: made.app_id, clientId: made.credentials.client_id, clientSecret: made.credentials.client_secret, signingSecret: made.credentials.signing_secret, name }, home);
    } catch {
      await o.web.manifestDelete(o.cfgToken, made.app_id).catch(() => undefined);
      return { ok: false, error: 'bad_app', stage: 'create' };
    }
    app = agentApp(o.scope, o.target, home);
    if (!app) return { ok: false, error: 'not_kept', stage: 'create' };
  }
  if (app.state === 'created') {
    const up = await o.web.manifestUpdate(o.cfgToken, app.appId, slackAgentManifest(app.name, urls, urls.events(app.appId)));
    if (!up.ok) return { ok: false, error: up.error, stage: 'update' };
    // Slack verifies the URL during the update; the ingress marks it. Wait a little for the mark.
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const until = Date.now() + (o.verifyWaitMs ?? 10_000);
    while (agentApp(o.scope, o.target, home)?.state === 'created' && Date.now() < until) await sleep(200);
    if (agentApp(o.scope, o.target, home)?.state === 'created') return { ok: false, error: 'url_not_verified', stage: 'verify' };
  }
  const now = agentApp(o.scope, o.target, home);
  if (!now) return { ok: false, error: 'not_kept', stage: 'verify' };
  return { ok: true, appId: now.appId, clientId: now.clientId };
}

/** The state a page may show. */
export function stateOf(scope: string, target: string, home: string = homedir()): SlackAppState | null {
  return agentApp(scope, target, home)?.state ?? null;
}
