/**
 * The owner's App Configuration Token (slack-uye-botlari D1, C1 S1): pasted once in Settings ›
 * Slack, kept 0600 in `~/.dreamcontext/slack/config.json`, used only to create, update or delete
 * the agents' apps (installed bots run on their own bot tokens). THE one writer of `config.json`.
 *
 * Slack's configuration token lasts 12 hours; it is renewed with its refresh token when it has
 * ended or ends within SLACK_CONFIG_RENEW_MS, once at a time per process (single flight); the new
 * pair is written before the old one is dropped.
 */
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import {
  SLACK_CONFIG_ACCESS_RE, SLACK_CONFIG_REFRESH_RE, SLACK_CONFIG_RENEW_MS, SLACK_TEAM_RE, SLACK_USER_RE, type SlackConfig,
} from './contract.js';
import { readSlackConfig, writeSlackConfig, forgetConfigFile } from './store.js';
import type { SlackWeb } from './web.js';

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** A fresh 8-letter base32 host key (the App host shape). */
export function mintHostKey(): string {
  const bytes = randomBytes(8);
  let out = '';
  for (const b of bytes) out += B32[b & 31];
  return out;
}

/** The config as it is, or a fresh one (with a new host key) when there is none yet. */
function current(home: string): SlackConfig {
  const r = readSlackConfig(home);
  if (r.config) return r.config;
  return { v: 2, team: null, ownerUserId: null, ownerLabel: null, cfg: null, hostKey: mintHostKey() };
}

export type ConfigSave = { ok: true } | { ok: false; error: string };

/**
 * The pasted pair checked with Slack by renewing it once (which also tells us when it ends), then
 * kept. The workspace a token belongs to must be the one already connected, when there is one.
 */
export async function saveConfigToken(web: SlackWeb, access: string, refresh: string, home: string = homedir(), now: () => number = Date.now): Promise<ConfigSave> {
  const a = String(access ?? '').trim();
  const r = String(refresh ?? '').trim();
  if (!SLACK_CONFIG_ACCESS_RE.test(a)) return { ok: false, error: 'bad_config_token' };
  if (!SLACK_CONFIG_REFRESH_RE.test(r)) return { ok: false, error: 'bad_refresh_token' };
  const rot = await web.rotateConfigToken(r);
  if (!rot.ok) return { ok: false, error: rot.error };
  if (!SLACK_CONFIG_ACCESS_RE.test(rot.token) || !SLACK_CONFIG_REFRESH_RE.test(rot.refresh_token) || typeof rot.exp !== 'number') return { ok: false, error: 'bad_rotation' };
  const cfg = current(home);
  if (cfg.team && rot.team_id && rot.team_id !== cfg.team.id) return { ok: false, error: 'other_workspace' };
  writeSlackConfig({ ...cfg, cfg: { access: rot.token, refresh: rot.refresh_token, exp: rot.exp * 1000 } }, home);
  void now;
  return { ok: true };
}

const inflight = new Map<string, Promise<string | null>>();

/**
 * A configuration token good for the next few minutes, renewed first when needed (single flight per
 * home); null = none saved, or Slack refused the renewal ("Reconnect Slack").
 */
export function configAccess(web: SlackWeb, home: string = homedir(), now: () => number = Date.now): Promise<string | null> {
  const running = inflight.get(home);
  if (running) return running;
  const p = (async (): Promise<string | null> => {
    const r = readSlackConfig(home);
    const c = r.config;
    if (!c || !c.cfg) return null;
    if (c.cfg.exp - now() > SLACK_CONFIG_RENEW_MS) return c.cfg.access;
    const rot = await web.rotateConfigToken(c.cfg.refresh);
    if (!rot.ok || !SLACK_CONFIG_ACCESS_RE.test(rot.token) || !SLACK_CONFIG_REFRESH_RE.test(rot.refresh_token) || typeof rot.exp !== 'number') return null;
    // Read again: the file is the truth (another writer in this process may have moved it).
    const fresh = readSlackConfig(home).config ?? c;
    writeSlackConfig({ ...fresh, cfg: { access: rot.token, refresh: rot.refresh_token, exp: rot.exp * 1000 } }, home);
    return rot.token;
  })().finally(() => { inflight.delete(home); });
  inflight.set(home, p);
  return p;
}

/** The host key of this Mac (minted and kept on first ask). */
export function slackHostKey(home: string = homedir()): string {
  const r = readSlackConfig(home);
  if (r.config) return r.config.hostKey;
  if (r.tamper) throw new Error('slack config untrusted');
  const fresh = current(home);
  writeSlackConfig(fresh, home);
  return fresh.hostKey;
}

export type OwnerCheck = { ok: true; first: boolean } | { ok: false; error: 'other_workspace' | 'other_user' | 'no_config' };

/**
 * An install's workspace and installer against the Mac's (C3 I3): the first install sets both;
 * every later one must match. Only the OAuth exchange calls this.
 */
export function claimOwner(team: { id: string; name: string }, userId: string, label: string | null, home: string = homedir()): OwnerCheck {
  if (!SLACK_TEAM_RE.test(team.id) || !SLACK_USER_RE.test(userId)) return { ok: false, error: 'other_user' };
  const r = readSlackConfig(home);
  const c = r.config;
  if (!c) return { ok: false, error: 'no_config' };
  if (c.team && c.team.id !== team.id) return { ok: false, error: 'other_workspace' };
  if (c.ownerUserId && c.ownerUserId !== userId) return { ok: false, error: 'other_user' };
  if (c.team && c.ownerUserId) return { ok: true, first: false };
  writeSlackConfig({ ...c, team: { id: team.id, name: String(team.name ?? '').slice(0, 120) || team.id }, ownerUserId: userId, ownerLabel: label ? label.slice(0, 120) : null }, home);
  return { ok: true, first: true };
}

/** Disconnect: the configuration token, workspace and owner go; the host key stays. */
export function forgetSlackConfig(home: string = homedir()): void {
  const r = readSlackConfig(home);
  const hostKey = r.config?.hostKey ?? mintHostKey();
  forgetConfigFile(home);
  writeSlackConfig({ v: 2, team: null, ownerUserId: null, ownerLabel: null, cfg: null, hostKey }, home);
}
