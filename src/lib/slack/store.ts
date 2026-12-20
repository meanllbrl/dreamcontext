/**
 * The Slack identity store (slack-uye-botlari C1 S1).
 *
 * - `~/.dreamcontext/slack/config.json` (0600): the workspace, the owner, the App Configuration
 *   Token and the Slack host key. One writer: `config-token.ts` (through {@link writeSlackConfig}).
 * - `~/.dreamcontext/slack/<scope>/apps.json` (0600): each agent's own app. One writer: `apps.ts`
 *   (through {@link writeSlackApps}); the bot token is written only by the OAuth exchange.
 * - `~/.dreamcontext/slack/<scope>/cursor-<target>.json`: each agent's catch-up cursor (a help,
 *   never a gate).
 *
 * Reader model (one reader for every process: the server, the routine tick, `automations post`):
 * each file carries a domain-separated hash of its own canonical content; a read checks the shape
 * field by field and the hash against the content; a process adopts the hash on its first read,
 * and from then on a file whose hash differs from the one it holds (and did not write itself) reads
 * as tamper: no owner, nothing installed, never adopted (it fails toward the owner's card). Named
 * residual, as for `bot.json`: a same-user process planting a well-formed file before this
 * process's first read is adopted.
 *
 * Secrets leave this module only toward `web.ts`; no route returns them.
 */
import { createHash } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonUnder, writeJsonUnder } from '../telegram/config.js';
import {
  SLACK_APP_ID_RE, SLACK_BOT_TOKEN_RE, SLACK_CHANNEL_RE, SLACK_CLIENT_ID_RE, SLACK_CONFIG_ACCESS_RE, SLACK_CONFIG_REFRESH_RE,
  SLACK_HOST_KEY_RE, SLACK_SECRET_RE, SLACK_TARGET_RE, SLACK_TEAM_RE, SLACK_TS_RE, SLACK_USER_RE, emptyCursor,
  type SlackAgentApp, type SlackApps, type SlackConfig, type SlackCursor,
} from './contract.js';

/** A project's scope (as Telegram's): 16 hex. */
export const SLACK_SCOPE_RE = /^[0-9a-f]{16}$/;

export function slackBase(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'slack');
}

function scopeDir(scope: string, home: string): string {
  if (!SLACK_SCOPE_RE.test(scope)) throw new Error('invalid slack scope');
  return join(slackBase(home), scope);
}

export const slackConfigFile = (home: string = homedir()): string => join(slackBase(home), 'config.json');
export const slackAppsFile = (scope: string, home: string = homedir()): string => join(scopeDir(scope, home), 'apps.json');
export function slackCursorFile(scope: string, target: string, home: string = homedir()): string {
  if (!SLACK_TARGET_RE.test(target)) throw new Error('invalid slack target');
  return join(scopeDir(scope, home), `cursor-${target}.json`);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const hashOf = (domain: string, body: unknown): string => createHash('sha256').update(`${domain}\n${canonical(body)}`).digest('hex');
const CONFIG_DOMAIN = 'dreamcontext-slack-config-v2';
const APPS_DOMAIN = 'dreamcontext-slack-apps-v2';

const isStr = (v: unknown): v is string => typeof v === 'string';

function isConfig(v: unknown): v is SlackConfig & { hash?: string } {
  const c = v as Record<string, unknown> | null;
  if (!c || c.v !== 2) return false;
  if (!isStr(c.hostKey) || !SLACK_HOST_KEY_RE.test(c.hostKey)) return false;
  const team = c.team as Record<string, unknown> | null;
  if (team !== null && (!team || !isStr(team.id) || !SLACK_TEAM_RE.test(team.id) || !isStr(team.name) || team.name.length > 120)) return false;
  if (c.ownerUserId !== null && (!isStr(c.ownerUserId) || !SLACK_USER_RE.test(c.ownerUserId))) return false;
  if (c.ownerLabel !== null && (!isStr(c.ownerLabel) || c.ownerLabel.length > 120)) return false;
  const cfg = c.cfg as Record<string, unknown> | null;
  if (cfg !== null && (!cfg || !isStr(cfg.access) || !SLACK_CONFIG_ACCESS_RE.test(cfg.access) || !isStr(cfg.refresh)
    || !SLACK_CONFIG_REFRESH_RE.test(cfg.refresh) || typeof cfg.exp !== 'number')) return false;
  return true;
}

function isAgentApp(v: unknown): v is SlackAgentApp {
  const a = v as Record<string, unknown> | null;
  if (!a) return false;
  if (!isStr(a.appId) || !SLACK_APP_ID_RE.test(a.appId)) return false;
  if (!isStr(a.clientId) || !SLACK_CLIENT_ID_RE.test(a.clientId)) return false;
  if (!isStr(a.clientSecret) || !SLACK_SECRET_RE.test(a.clientSecret)) return false;
  if (!isStr(a.signingSecret) || !SLACK_SECRET_RE.test(a.signingSecret)) return false;
  if (!isStr(a.name) || !a.name || a.name.length > 80) return false;
  if (a.state !== 'created' && a.state !== 'url-set' && a.state !== 'installed') return false;
  if (a.botUserId !== null && (!isStr(a.botUserId) || !SLACK_USER_RE.test(a.botUserId))) return false;
  if (a.botToken !== null && (!isStr(a.botToken) || !SLACK_BOT_TOKEN_RE.test(a.botToken))) return false;
  // Installed means a bot token and its user, from our exchange; anything else is never installed.
  if (a.state === 'installed' && (a.botToken === null || a.botUserId === null)) return false;
  if (!Array.isArray(a.muted) || a.muted.length > 500 || !(a.muted as unknown[]).every((c) => isStr(c) && SLACK_CHANNEL_RE.test(c))) return false;
  return true;
}

function isApps(v: unknown): v is SlackApps & { hash?: string } {
  const a = v as Record<string, unknown> | null;
  if (!a || a.v !== 2 || !a.agents || typeof a.agents !== 'object' || Array.isArray(a.agents)) return false;
  const ids = new Set<string>();
  for (const [t, ag] of Object.entries(a.agents as Record<string, unknown>)) {
    if (!SLACK_TARGET_RE.test(t) || !isAgentApp(ag)) return false;
    if (ids.has(ag.appId)) return false;
    ids.add(ag.appId);
  }
  return true;
}

/** The hash each process holds per file: adopted on first read, set on every write. */
const held = new Map<string, string>();

/** Tests: forget what this process holds (a "fresh process"). */
export function forgetHeldSlackHashes(): void { held.clear(); }

function readHashed<T>(file: string, home: string, valid: (v: unknown) => v is T & { hash?: string }, domain: string): { value: T | null; tamper: boolean } {
  const r = readJsonUnder(slackBase(home), file);
  if (!r.ok) return { value: null, tamper: r.reason !== 'absent' };
  if (!valid(r.value)) return { value: null, tamper: true };
  const { hash, ...body } = r.value as T & { hash?: string };
  const known = held.get(file);
  if (typeof hash !== 'string' || hash !== hashOf(domain, body) || (known !== undefined && known !== hash)) return { value: null, tamper: true };
  if (known === undefined) held.set(file, hash);
  return { value: body as T, tamper: false };
}

function writeHashed(file: string, home: string, domain: string, body: object): void {
  const hash = hashOf(domain, body);
  writeJsonUnder(slackBase(home), file, { ...body, hash }, home);
  held.set(file, hash);
}

export type SlackConfigRead = { config: SlackConfig; tamper: false } | { config: null; tamper: boolean };

/** The Mac's Slack configuration (null when absent or untrusted). Never throws. */
export function readSlackConfig(home: string = homedir()): SlackConfigRead {
  const r = readHashed<SlackConfig>(slackConfigFile(home), home, isConfig, CONFIG_DOMAIN);
  return r.value ? { config: r.value, tamper: false } : { config: null, tamper: r.tamper };
}

/** THE one writer of config.json (called only by `config-token.ts`). */
export function writeSlackConfig(config: SlackConfig, home: string = homedir()): void {
  if (!isConfig(config)) throw new Error('invalid slack config');
  const clean: SlackConfig = {
    v: 2, team: config.team ? { id: config.team.id, name: config.team.name.slice(0, 120) } : null,
    ownerUserId: config.ownerUserId, ownerLabel: config.ownerLabel ? config.ownerLabel.slice(0, 120) : null,
    cfg: config.cfg ? { access: config.cfg.access, refresh: config.cfg.refresh, exp: config.cfg.exp } : null,
    hostKey: config.hostKey,
  };
  writeHashed(slackConfigFile(home), home, CONFIG_DOMAIN, clean);
}

export type SlackAppsRead = { apps: SlackApps; tamper: false } | { apps: null; tamper: boolean };

/** A project's agents' apps (null when absent or untrusted: nothing installed). Never throws. */
export function readSlackApps(scope: string, home: string = homedir()): SlackAppsRead {
  let file: string;
  try { file = slackAppsFile(scope, home); } catch { return { apps: null, tamper: false }; }
  const r = readHashed<SlackApps>(file, home, isApps, APPS_DOMAIN);
  return r.value ? { apps: r.value, tamper: false } : { apps: null, tamper: r.tamper };
}

/** THE one writer of apps.json (called only by `apps.ts`). */
export function writeSlackApps(scope: string, apps: SlackApps, home: string = homedir()): void {
  if (!isApps(apps)) throw new Error('invalid slack apps');
  const agents: Record<string, SlackAgentApp> = {};
  for (const [t, a] of Object.entries(apps.agents)) {
    agents[t] = {
      appId: a.appId, clientId: a.clientId, clientSecret: a.clientSecret, signingSecret: a.signingSecret, name: a.name.slice(0, 80),
      state: a.state, botUserId: a.botUserId, botToken: a.botToken, muted: [...new Set(a.muted)],
    };
  }
  writeHashed(slackAppsFile(scope, home), home, APPS_DOMAIN, { v: 2, agents });
}

/** Disconnect of one project: its apps, cursors and old one-app files go. */
export function removeSlackScope(scope: string, home: string = homedir()): void {
  const dir = scopeDir(scope, home);
  for (const k of [...held.keys()]) if (k.startsWith(dir)) held.delete(k);
  rmSync(dir, { recursive: true, force: true });
}

/** Disconnect of the Mac: the configuration token goes, the host key stays (the address keeps its name). */
export function forgetConfigFile(home: string = homedir()): void {
  held.delete(slackConfigFile(home));
}

/** Every project scope with a Slack folder. */
export function listSlackScopes(home: string = homedir()): string[] {
  try { return readdirSync(slackBase(home)).filter((s) => SLACK_SCOPE_RE.test(s)); } catch { return []; }
}

/** An old one-app install (3 Dec, Socket Mode) left its `app.json`: never adopted, named once on the page. */
export function hasOldSlackApp(home: string = homedir()): boolean {
  for (const s of listSlackScopes(home)) {
    try { if (readdirSync(join(slackBase(home), s)).includes('app.json')) return true; } catch { /* next */ }
  }
  return false;
}

// ── Each agent's cursor ──

export function readCursor(scope: string, target: string, home: string = homedir()): SlackCursor {
  let file: string;
  try { file = slackCursorFile(scope, target, home); } catch { return emptyCursor(); }
  const r = readJsonUnder(slackBase(home), file);
  if (!r.ok) return emptyCursor();
  const v = r.value as Partial<SlackCursor> | null;
  if (!v || v.v !== 1 || !v.channels || typeof v.channels !== 'object' || !v.threads || typeof v.threads !== 'object') return emptyCursor();
  const out = emptyCursor();
  const tsKey = (k: string): boolean => { const [c, ts] = k.split(':'); return !!c && !!ts && SLACK_CHANNEL_RE.test(c) && SLACK_TS_RE.test(ts); };
  for (const [c, ts] of Object.entries(v.channels)) if (SLACK_CHANNEL_RE.test(c) && isStr(ts) && SLACK_TS_RE.test(ts)) out.channels[c] = ts;
  for (const [k, at] of Object.entries(v.threads)) if (tsKey(k) && typeof at === 'number') out.threads[k] = at;
  if (v.gaps && typeof v.gaps === 'object') {
    for (const [c, g] of Object.entries(v.gaps)) {
      if (SLACK_CHANNEL_RE.test(c) && g && isStr(g.from) && isStr(g.to) && SLACK_TS_RE.test(g.from) && SLACK_TS_RE.test(g.to)) out.gaps[c] = { from: g.from, to: g.to };
    }
  }
  if (v.handled && typeof v.handled === 'object') for (const [k, at] of Object.entries(v.handled)) if (tsKey(k) && typeof at === 'number') out.handled[k] = at;
  if (v.starts && typeof v.starts === 'object') for (const [c, ts] of Object.entries(v.starts)) if (SLACK_CHANNEL_RE.test(c) && isStr(ts) && SLACK_TS_RE.test(ts)) out.starts[c] = ts;
  return out;
}

export function writeCursor(scope: string, target: string, cursor: SlackCursor, home: string = homedir()): void {
  writeJsonUnder(slackBase(home), slackCursorFile(scope, target, home), cursor, home);
}

/** THE way a cursor changes: read fresh, apply one change, write back. Best effort. */
export function updateCursor(scope: string, target: string, change: (cur: SlackCursor) => void, home: string = homedir()): void {
  try {
    const cur = readCursor(scope, target, home);
    change(cur);
    writeCursor(scope, target, cur, home);
  } catch { /* next time */ }
}

/** A Slack timestamp for a moment in ms ("1733222333.000000"). */
export function tsOf(ms: number): string {
  return `${Math.floor(ms / 1000)}.000000`;
}

/** Two Slack timestamps compared as numbers ("1733222333.000200"). */
export function tsAfter(a: string, b: string): boolean {
  const [as, af = '0'] = a.split('.');
  const [bs, bf = '0'] = b.split('.');
  if (Number(as) !== Number(bs)) return Number(as) > Number(bs);
  return Number(af.padEnd(8, '0')) > Number(bf.padEnd(8, '0'));
}
