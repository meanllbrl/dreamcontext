/**
 * The Slack app's file (slack-izin-profili S1): `~/.dreamcontext/slack/<scope>/app.json`, 0600 in
 * 0700 folders, outside the brain. ONE writer ({@link writeSlackApp}); its hash is checked against
 * its own content and against what this process last wrote, so a file someone else wrote is never
 * adopted (the Slack side then answers nobody). The channel cursor lives apart in `cursor.json`.
 * Tokens leave this module only toward `web.ts`; no route returns them.
 */
import { createHash } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonUnder, writeJsonUnder } from '../telegram/config.js';
import {
  SLACK_APP_ID_RE, SLACK_APP_TOKEN_RE, SLACK_BOT_ID_RE, SLACK_BOT_TOKEN_RE, SLACK_CHANNEL_RE, SLACK_TARGET_RE, SLACK_TEAM_RE,
  SLACK_TS_RE, SLACK_USER_RE, emptyCursor, type SlackAgent, type SlackApp, type SlackCursor,
} from './contract.js';

/** A project's scope (as Telegram's): 16 hex. Slack has no global scope (one app per project). */
export const SLACK_SCOPE_RE = /^[0-9a-f]{16}$/;

export function slackBase(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'slack');
}

function scopeDir(scope: string, home: string): string {
  if (!SLACK_SCOPE_RE.test(scope)) throw new Error('invalid slack scope');
  return join(slackBase(home), scope);
}

export const slackAppFile = (scope: string, home: string = homedir()): string => join(scopeDir(scope, home), 'app.json');
export const slackCursorFile = (scope: string, home: string = homedir()): string => join(scopeDir(scope, home), 'cursor.json');

const HASH_DOMAIN = 'dreamcontext-slack-app-v1\n';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function slackAppHash(app: SlackApp): string {
  return createHash('sha256').update(HASH_DOMAIN + canonical(app)).digest('hex');
}

function isAgent(v: unknown): v is SlackAgent {
  const a = v as Record<string, unknown> | null;
  return !!a && typeof a.on === 'boolean' && Array.isArray(a.channels) && a.channels.length <= 200
    && (a.channels as unknown[]).every((c) => {
      const x = c as Record<string, unknown> | null;
      return !!x && typeof x.id === 'string' && SLACK_CHANNEL_RE.test(x.id) && typeof x.name === 'string' && x.name.length <= 80;
    });
}

function isApp(v: unknown): v is SlackApp & { hash?: string } {
  const a = v as Record<string, unknown> | null;
  if (!a || a.v !== 1) return false;
  if (typeof a.botToken !== 'string' || !SLACK_BOT_TOKEN_RE.test(a.botToken)) return false;
  if (typeof a.appToken !== 'string' || !SLACK_APP_TOKEN_RE.test(a.appToken)) return false;
  if (typeof a.teamId !== 'string' || !SLACK_TEAM_RE.test(a.teamId) || typeof a.teamName !== 'string') return false;
  if (typeof a.appId !== 'string' || !SLACK_APP_ID_RE.test(a.appId)) return false;
  if (typeof a.botUserId !== 'string' || !SLACK_USER_RE.test(a.botUserId)) return false;
  if (typeof a.botId !== 'string' || !SLACK_BOT_ID_RE.test(a.botId)) return false;
  if (a.ownerUserId !== null && (typeof a.ownerUserId !== 'string' || !SLACK_USER_RE.test(a.ownerUserId))) return false;
  if (a.ownerLabel !== null && typeof a.ownerLabel !== 'string') return false;
  if (!a.agents || typeof a.agents !== 'object' || Array.isArray(a.agents)) return false;
  const seen = new Set<string>();
  for (const [t, ag] of Object.entries(a.agents as Record<string, unknown>)) {
    if (!SLACK_TARGET_RE.test(t) || !isAgent(ag)) return false;
    // A channel belongs to at most one agent (D2).
    for (const c of ag.channels) { if (seen.has(c.id)) return false; seen.add(c.id); }
  }
  return true;
}

/** What this process last wrote, per file. */
const written = new Map<string, string>();

export type SlackAppRead =
  | { app: SlackApp; tamper: false }
  | { app: null; tamper: boolean };

/** The app (null when absent or untrusted). Never throws. */
export function readSlackApp(scope: string, home: string = homedir()): SlackAppRead {
  let file: string;
  try { file = slackAppFile(scope, home); } catch { return { app: null, tamper: false }; }
  const r = readJsonUnder(slackBase(home), file);
  if (!r.ok) return { app: null, tamper: r.reason !== 'absent' };
  if (!isApp(r.value)) return { app: null, tamper: true };
  const { hash, ...body } = r.value;
  const app = body as SlackApp;
  const known = written.get(file);
  if (typeof hash !== 'string' || hash !== slackAppHash(app) || (known !== undefined && known !== hash)) return { app: null, tamper: true };
  if (known === undefined) written.set(file, hash);
  return { app, tamper: false };
}

/** THE one writer of app.json. */
export function writeSlackApp(scope: string, app: SlackApp, home: string = homedir()): void {
  if (!isApp(app)) throw new Error('invalid slack app');
  const file = slackAppFile(scope, home);
  const clean: SlackApp = {
    v: 1, botToken: app.botToken, appToken: app.appToken, teamId: app.teamId, teamName: app.teamName.slice(0, 80),
    appId: app.appId, botUserId: app.botUserId, botId: app.botId, ownerUserId: app.ownerUserId, ownerLabel: app.ownerLabel,
    agents: app.agents,
  };
  const hash = slackAppHash(clean);
  writeJsonUnder(slackBase(home), file, { ...clean, hash }, home);
  written.set(file, hash);
}

/** Disconnect: the app's folder (tokens, cursor) is removed. */
export function removeSlackApp(scope: string, home: string = homedir()): void {
  const dir = scopeDir(scope, home);
  written.delete(join(dir, 'app.json'));
  rmSync(dir, { recursive: true, force: true });
}

/** Every project scope with an app file (the server starts one Slack hub per scope). */
export function listSlackScopes(home: string = homedir()): string[] {
  try { return readdirSync(slackBase(home)).filter((s) => SLACK_SCOPE_RE.test(s)); } catch { return []; }
}

export function readCursor(scope: string, home: string = homedir()): SlackCursor {
  let file: string;
  try { file = slackCursorFile(scope, home); } catch { return emptyCursor(); }
  const r = readJsonUnder(slackBase(home), file);
  if (!r.ok) return emptyCursor();
  const v = r.value as Partial<SlackCursor> | null;
  if (!v || v.v !== 1 || !v.channels || typeof v.channels !== 'object' || !v.threads || typeof v.threads !== 'object') return emptyCursor();
  const out = emptyCursor();
  for (const [c, ts] of Object.entries(v.channels)) if (SLACK_CHANNEL_RE.test(c) && typeof ts === 'string' && SLACK_TS_RE.test(ts)) out.channels[c] = ts;
  for (const [k, at] of Object.entries(v.threads)) {
    const [c, ts] = k.split(':');
    if (c && ts && SLACK_CHANNEL_RE.test(c) && SLACK_TS_RE.test(ts) && typeof at === 'number') out.threads[k] = at;
  }
  if (v.gaps && typeof v.gaps === 'object') {
    for (const [c, g] of Object.entries(v.gaps)) {
      if (SLACK_CHANNEL_RE.test(c) && g && typeof g.from === 'string' && typeof g.to === 'string' && SLACK_TS_RE.test(g.from) && SLACK_TS_RE.test(g.to)) out.gaps[c] = { from: g.from, to: g.to };
    }
  }
  if (v.handled && typeof v.handled === 'object') {
    for (const [k, at] of Object.entries(v.handled)) {
      const [c, ts] = k.split(':');
      if (c && ts && SLACK_CHANNEL_RE.test(c) && SLACK_TS_RE.test(ts) && typeof at === 'number') out.handled[k] = at;
    }
  }
  if (v.starts && typeof v.starts === 'object') {
    for (const [c, ts] of Object.entries(v.starts)) if (SLACK_CHANNEL_RE.test(c) && typeof ts === 'string' && SLACK_TS_RE.test(ts)) out.starts[c] = ts;
  }
  return out;
}

export function writeCursor(scope: string, cursor: SlackCursor, home: string = homedir()): void {
  writeJsonUnder(slackBase(home), slackCursorFile(scope, home), cursor, home);
}

/**
 * THE way the cursor changes: read it fresh, apply one change, write it back, so a change never
 * writes back a copy read before another one (a live advance during a catch-up's awaits).
 * Best effort: the cursor is a help, never a gate.
 */
export function updateCursor(scope: string, change: (cur: SlackCursor) => void, home: string = homedir()): void {
  try {
    const cur = readCursor(scope, home);
    change(cur);
    writeCursor(scope, cur, home);
  } catch { /* next time */ }
}

/** A Slack timestamp for a moment in ms ("1733222333.000000"). */
export function tsOf(ms: number): string {
  return `${Math.floor(ms / 1000)}.000000`;
}

/**
 * Channels that just became live (their agent switched ON, or ticked while it is ON) start now:
 * what was said while they were off or unticked is never answered later by a catch-up.
 */
export function startChannelsNow(scope: string, channels: readonly string[], nowMs: number, home: string = homedir()): void {
  if (!channels.length) return;
  updateCursor(scope, (cur) => {
    for (const c of channels) { cur.channels[c] = tsOf(nowMs); cur.starts[c] = tsOf(nowMs); delete cur.gaps[c]; }
  }, home);
}

/** Two Slack timestamps compared as numbers ("1733222333.000200"). */
export function tsAfter(a: string, b: string): boolean {
  const [as, af = '0'] = a.split('.');
  const [bs, bf = '0'] = b.split('.');
  if (Number(as) !== Number(bs)) return Number(as) > Number(bs);
  return Number(af.padEnd(8, '0')) > Number(bf.padEnd(8, '0'));
}
