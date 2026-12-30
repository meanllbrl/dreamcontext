/**
 * Every Slack Web API call of dreamcontext (slack-uye-botlari C4 O1). The server's Slack hub, the
 * app lifecycle (create, update, delete by manifest), the OAuth exchange and the CLI's routine
 * sender all come here; a drift test fails on any `slack.com/api` outside this file.
 *
 * A token is only ever an `Authorization` header (or, for the OAuth exchange and the configuration
 * token's rotation, a form field Slack requires): never in a URL, a log or an error message.
 * Everything sent passes `slackText` (escaped, secrets and the home path removed) and goes only as
 * one of `SLACK_KINDS`, with the sending agent's OWN bot token. Only an agent's own words
 * (`room-say`, `routine-post`) keep their mentions; a system line (`room-line`) never pings.
 */
import { createHash } from 'node:crypto';
import {
  SLACK_CHANNEL_RE, SLACK_KINDS, SLACK_TS_RE, type SlackChannel, type SlackKind,
} from './contract.js';
import { slackNameKey, slackText, splitSlack } from './format.js';
import type { SlackMessageLike } from './events.js';
import { tsAfter } from './store.js';

/** A channel's members by name are read again after this (a name lookup for `@Name`). */
const SLACK_NAMES_TTL_MS = 60 * 60 * 1000;
/** After Slack refused a name lookup, it is tried again after this. */
const SLACK_NAMES_RETRY_MS = 5 * 60 * 1000;
/** The kinds that carry an agent's own words: its mentions reach people (owner 2026-12-21). */
const SLACK_SPEAKING_KINDS: readonly SlackKind[] = ['room-say', 'routine-post'];

/** At most this many pages (200 each) of one catch-up window; past it the read fails, never halves. */
const SLACK_READ_PAGES = 50;

const API = 'https://slack.com/api/';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string | FormData; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown>; arrayBuffer?(): Promise<ArrayBuffer> }>;

/** Slack's own file host: the only place a file is uploaded to or downloaded from. */
const SLACK_FILES_URL_RE = /^https:\/\/files\.slack\.com\/[^\s]*$/;

/** A Slack file's id, as a message and `files.info` name it. */
export const SLACK_FILE_ID_RE = /^F[A-Z0-9]{2,20}$/;
/** `files.info` codes that mean this app may not see the file. */
const SLACK_FILE_REFUSED: ReadonlySet<string> = new Set(['access_denied', 'no_permission', 'not_allowed', 'file_not_visible', 'not_visible', 'team_access_not_granted']);

/** Why a shared file could not be read: `missing_scope` = the app was added before `files:read`;
 *  `not_ready` = it is there but has not come yet (the only one worth another try). */
export type SlackReadError = 'missing_scope' | 'too_large' | 'gone' | 'no_access' | 'not_ready' | 'failed';

/** `files.info`'s file, the fields read here. */
interface SlackFileObject {
  name?: string; mimetype?: string; size?: number; mode?: string; is_external?: boolean;
  url_private_download?: string; url_private?: string; channels?: string[]; groups?: string[];
  shares?: { public?: Record<string, { ts?: string; thread_ts?: string }[]>; private?: Record<string, { ts?: string; thread_ts?: string }[]> };
}

/** A file as Slack has it now: `channels` it is shared in, and each share's message and thread. */
export interface SlackFileInfo {
  id: string; name: string; mimetype: string; size: number; url: string;
  channels: string[];
  places: { channel: string; threads: string[] }[];
}

/** Why a file did not go into Slack: `missing_scope` = an install made before the files scopes. */
export type SlackFileError = 'missing_scope' | 'too_large' | 'failed';
/** A refused upload: the kind, and Slack's own code (tokens scrubbed) when it gave one. */
export type SlackUploadResult = { ok: true } | { ok: false; error: SlackFileError; detail?: string };

/** A spoken summary (a `dream-voice` block) in Slack: an audio file Slack plays in place; a bot has
 *  no voice-note kind. A room's `room say` and a routine's result upload it under this name. */
export const SLACK_VOICE_FILE = 'voice-summary.ogg';

/** Why an upload did not land, in plain words (a room's `room say` and a routine's result read the same). */
export function slackUploadWhy(r: Exclude<SlackUploadResult, { ok: true }>, appName: string): string {
  if (r.error === 'missing_scope') return `the Slack app "${appName}" was added before it could post files (no files:write): the owner presses "Add to Slack again" on it in Settings › Slack, once`;
  if (r.error === 'too_large') return 'the file is too large for Slack';
  return `Slack refused the upload${r.detail ? ` (${r.detail})` : ''}`;
}

/** What `sendParts` did (see there). */
export type SlackSent = { ok: true; sent: number; ts?: string } | { ok: false; error: string; sent: number; unknown: boolean; piece: string; ts?: string };

/** Errors after which Slack may still have taken the call: no answer, or its own failure, where Slack
 *  says part of the call may have succeeded. */
export const slackUnanswered = (error: string): boolean => /^(?:timeout|network|http_\d+|internal_error|fatal_error|service_unavailable|request_timeout)$/.test(error);

/** The name a file is uploaded under. */
export const slackUploadName = (name: string): string => name.replace(/[\r\n/\\]/g, '_').slice(0, 120) || 'file';

/** A message's letters and digits alone: Slack gives a text back with its own link marks, entities
 *  and `:emoji:` names, so only these compare. */
export function slackLetters(text: string): string {
  return text.replace(/<(?:https?:|mailto:)[^|>]*\|([^>]*)>/g, '$1').replace(/<([@#!][^|>]*)\|[^>]*>/g, '<$1>')
    .replace(/[0-9#*]\ufe0f?\u20e3|\p{Extended_Pictographic}/gu, ' ').replace(/&(?:amp|lt|gt);/g, ' ').replace(/:[a-z0-9_+-]+:/g, ' ')
    .normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

export interface SlackWebOptions {
  fetch?: FetchLike;
  /** Per call (ms). */
  timeoutMs?: number;
  /** The Mac's home folder, scrubbed from every text sent. */
  home?: string;
}

export type SlackResult<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; error: string };

/** A token never shows in what we keep or show. */
function scrubTokens(text: string): string {
  return String(text).replace(/\bx(?:ox[baprse]|app)[.-][A-Za-z0-9.-]{6,}/g, '<token>');
}

/**
 * Slack's error code, with the field it names when it names one: `invalid_manifest` alone says
 * nothing, `invalid_manifest:request_url` says Slack could not verify the event address.
 */
export function slackErrorText(json: Record<string, unknown>): string {
  const code = String(json.error ?? 'unknown_error');
  const errors = Array.isArray(json.errors) ? json.errors as { pointer?: unknown }[] : [];
  const pointer = errors.map((e) => (typeof e?.pointer === 'string' ? e.pointer : '')).find(Boolean);
  const field = pointer ? pointer.split('/').filter(Boolean).pop()?.replace(/[^a-z_]/gi, '').slice(0, 30) : '';
  return field ? `${code}:${field}` : code;
}

/** One page of `users.list`, the fields the name lookup reads. */
type SlackUserPage = { members?: { id?: string; name?: string; real_name?: string; deleted?: boolean; profile?: { display_name?: string; real_name?: string } }[]; response_metadata?: { next_cursor?: string } };
type SlackUser = NonNullable<SlackUserPage['members']>[number];

/** What `apps.manifest.create` returns that dreamcontext keeps. */
export interface CreatedApp {
  app_id: string;
  credentials: { client_id: string; client_secret: string; signing_secret: string };
}

/** What the OAuth exchange returns that dreamcontext keeps. */
export interface OAuthExchange {
  access_token: string;
  bot_user_id: string;
  app_id: string;
  team: { id: string; name?: string };
  authed_user: { id: string };
}

export class SlackWeb {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  readonly home: string | undefined;

  constructor(o: SlackWebOptions = {}) {
    this.fetchImpl = o.fetch ?? ((url, init) => fetch(url, init) as unknown as ReturnType<FetchLike>);
    this.timeoutMs = o.timeoutMs ?? 15_000;
    this.home = o.home;
  }

  /** One API method, form-encoded, the token in the header. One retry after a 429's wait (≤ 10 s). */
  async call<T = Record<string, unknown>>(method: string, token: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<SlackResult<T>> {
    if (!/^[a-z]+(?:\.[a-zA-Z0-9]+)+$/.test(method)) return { ok: false, error: 'bad_method' };
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) body.set(k, String(v));
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' };
    // No token: a method that carries its own credentials in the form (oauth.v2.access, tooling.tokens.rotate).
    if (token) headers.Authorization = `Bearer ${token}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(API + method, {
          method: 'POST',
          headers,
          body: body.toString(),
          signal: ctl.signal,
        });
        if (res.status === 429 && attempt === 0) {
          const wait = Math.min(10, Number(res.headers.get('retry-after') ?? '1') || 1);
          await new Promise((r) => setTimeout(r, wait * 1000));
          continue;
        }
        const json = await res.json().catch(() => null) as Record<string, unknown> | null;
        if (!json || typeof json !== 'object') return { ok: false, error: `http_${res.status}` };
        if (json.ok !== true) return { ok: false, error: scrubTokens(slackErrorText(json)).slice(0, 80) };
        return json as { ok: true } & T;
      } catch (err) {
        return { ok: false, error: (err as Error).name === 'AbortError' ? 'timeout' : 'network' };
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: false, error: 'ratelimited' };
  }

  /** A token's own ids: team, user. */
  async authTest(token: string): Promise<SlackResult<{ team_id: string; team: string; user_id: string; user?: string }>> {
    return this.call('auth.test', token);
  }

  /**
   * The bot scopes this token was actually granted (Slack's `x-oauth-scopes` header on any call),
   * or null when Slack did not answer. An app made before a scope joined SLACK_BOT_SCOPES keeps its
   * old grant until the owner allows it again: the manifest alone never adds a scope to a token.
   */
  async grantedScopes(botToken: string): Promise<string[] | null> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(API + 'auth.test', { method: 'POST', headers: { Authorization: `Bearer ${botToken}` }, body: '', signal: ctl.signal });
      const json = await res.json().catch(() => null) as { ok?: unknown } | null;
      const h = res.headers.get('x-oauth-scopes');
      if (!json || json.ok !== true || h === null) return null;
      return h.split(',').map((x) => x.trim()).filter(Boolean);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ── The app lifecycle (the owner's configuration token) ──

  /** One agent's app made from its manifest (C3 H3: no event block yet). */
  async manifestCreate(cfgToken: string, manifest: object): Promise<SlackResult<CreatedApp>> {
    return this.call<CreatedApp>('apps.manifest.create', cfgToken, { manifest: JSON.stringify(manifest) });
  }

  /** The app's manifest replaced (adds the event URL; re-enables events after Slack disabled them). */
  async manifestUpdate(cfgToken: string, appId: string, manifest: object): Promise<SlackResult> {
    return this.call('apps.manifest.update', cfgToken, { app_id: appId, manifest: JSON.stringify(manifest) });
  }

  /**
   * The app's icon (`apps.icon.set`, the configuration token; only for an app this token's
   * manager created). `png` is 512 to 2000 px square. Multipart, so not through `call`.
   */
  async iconSet(cfgToken: string, appId: string, png: Uint8Array): Promise<SlackResult> {
    const form = new FormData();
    form.set('app_id', appId);
    form.set('file', new Blob([Uint8Array.from(png)], { type: 'image/png' }), 'icon.png');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(API + 'apps.icon.set', { method: 'POST', headers: { Authorization: `Bearer ${cfgToken}` }, body: form, signal: ctl.signal });
      const json = await res.json().catch(() => null) as Record<string, unknown> | null;
      if (!json || typeof json !== 'object') return { ok: false, error: `http_${res.status}` };
      if (json.ok !== true) return { ok: false, error: scrubTokens(slackErrorText(json)).slice(0, 80) };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).name === 'AbortError' ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** The app removed from the workspace (Remove from Slack, Disconnect, a deleted member). */
  async manifestDelete(cfgToken: string, appId: string): Promise<SlackResult> {
    return this.call('apps.manifest.delete', cfgToken, { app_id: appId });
  }

  /** A new configuration token pair for the refresh token (single flight in `config-token.ts`). */
  async rotateConfigToken(refresh: string): Promise<SlackResult<{ token: string; refresh_token: string; exp: number; team_id?: string; user_id?: string }>> {
    return this.call('tooling.tokens.rotate', '', { refresh_token: refresh });
  }

  /** The Allow's code exchanged for the agent's bot token (C3 I3). */
  async oauthAccess(clientId: string, clientSecret: string, code: string, redirectUri: string): Promise<SlackResult<OAuthExchange>> {
    return this.call<OAuthExchange>('oauth.v2.access', '', { client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri });
  }

  /** A user's name, workspace and whether they are a bot. */
  async userInfo(botToken: string, user: string): Promise<SlackResult<{ user: { name?: string; real_name?: string; team_id?: string; is_bot?: boolean; is_restricted?: boolean; is_ultra_restricted?: boolean; is_stranger?: boolean; deleted?: boolean; profile?: { display_name?: string; real_name?: string } } }>> {
    return this.call('users.info', botToken, { user });
  }

  /** The channels the app is in (public and private), at most 1000. */
  async channels(botToken: string): Promise<SlackResult<{ channels: SlackChannel[] }>> {
    const out: SlackChannel[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const r = await this.call<{ channels?: { id: string; name?: string; is_archived?: boolean }[]; response_metadata?: { next_cursor?: string } }>(
        'users.conversations', botToken, { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, cursor },
      );
      if (!r.ok) return r;
      for (const c of r.channels ?? []) if (SLACK_CHANNEL_RE.test(c.id) && !c.is_archived) out.push({ id: c.id, name: String(c.name ?? c.id).slice(0, 80) });
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    return { ok: true, channels: out };
  }

  /**
   * Every page of a window: Slack answers a page at a time, so a window is read whole or the read
   * fails (`too_long` past SLACK_READ_PAGES); a catch-up never takes a part for the whole.
   */
  private async pages(method: string, botToken: string, params: Record<string, string | number | boolean | undefined>): Promise<SlackResult<{ messages: SlackMessageLike[] }>> {
    const out: SlackMessageLike[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < SLACK_READ_PAGES; page++) {
      const r = await this.call<{ messages?: SlackMessageLike[]; has_more?: boolean; response_metadata?: { next_cursor?: string } }>(method, botToken, { ...params, limit: 200, inclusive: false, cursor });
      if (!r.ok) return r;
      out.push(...(r.messages ?? []));
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) return { ok: true, messages: out };
    }
    return { ok: false, error: 'too_long' };
  }

  /** A channel's newest page (thread parents only, each with its `latest_reply`); `whole` = the
   *  channel holds nothing older. */
  async recent(botToken: string, channel: string): Promise<SlackResult<{ messages: SlackMessageLike[]; whole: boolean }>> {
    const r = await this.call<{ messages?: SlackMessageLike[]; response_metadata?: { next_cursor?: string } }>('conversations.history', botToken, { channel, limit: 200 });
    if (!r.ok) return r;
    return { ok: true, messages: r.messages ?? [], whole: !r.response_metadata?.next_cursor };
  }

  /** A channel's messages in (`oldest`, `latest`] (thread parents only), oldest first. */
  async history(botToken: string, channel: string, oldest: string, latest?: string): Promise<SlackResult<{ messages: SlackMessageLike[] }>> {
    const r = await this.pages('conversations.history', botToken, { channel, oldest, latest });
    if (!r.ok) return r;
    return { ok: true, messages: r.messages.sort((a, b) => (tsAfter(String(a.ts), String(b.ts)) ? 1 : -1)) };
  }

  /** A thread's replies in (`oldest`, `latest`], oldest first (the parent included by Slack, filtered by the caller). */
  async replies(botToken: string, channel: string, ts: string, oldest: string, latest?: string): Promise<SlackResult<{ messages: SlackMessageLike[] }>> {
    const r = await this.pages('conversations.replies', botToken, { channel, ts, oldest, latest });
    if (!r.ok) return r;
    return { ok: true, messages: r.messages.sort((a, b) => (tsAfter(String(a.ts), String(b.ts)) ? 1 : -1)) };
  }

  /** One reaction (by its Slack name, no colons) on a channel message; false when it did not land
   *  (an app installed before `reactions:write` gets `missing_scope`). One already there counts. */
  async react(botToken: string, channel: string, ts: string, name: string): Promise<boolean> {
    if (!SLACK_CHANNEL_RE.test(channel) || !SLACK_TS_RE.test(ts) || !/^[a-z0-9_+-]{1,64}$/.test(name)) return false;
    const r = await this.call('reactions.add', botToken, { channel, timestamp: ts, name });
    return r.ok || (!r.ok && r.error === 'already_reacted');
  }

  /** Each channel's members by name, kept SLACK_NAMES_TTL_MS (in memory only). */
  private readonly namesCache = new Map<string, { at: number; names: Map<string, string> }>();

  /**
   * A channel's members by name (lower-cased → user id): display name, real name, handle, and the
   * first word of each, so `@Mehmet` finds Mehmet Aslan. A name two members share is dropped
   * (never the wrong person). Slack not answering = no names: `@Name` then stays plain text.
   */
  async channelNames(botToken: string, channel: string): Promise<Map<string, string>> {
    const key = `${createHash('sha256').update(botToken).digest('hex').slice(0, 16)} ${channel}`;
    const hit = this.namesCache.get(key);
    if (hit && Date.now() - hit.at < SLACK_NAMES_TTL_MS) return hit.names;
    const names = new Map<string, string>();
    const members = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < SLACK_READ_PAGES; page++) {
      const r = await this.call<{ members?: string[]; response_metadata?: { next_cursor?: string } }>('conversations.members', botToken, { channel, limit: 1000, cursor });
      if (!r.ok) return this.noNames(key);
      for (const m of r.members ?? []) members.add(m);
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    const seen = new Map<string, Set<string>>();
    const add = (name: unknown, id: string) => {
      if (typeof name !== 'string') return;
      const full = slackNameKey(name);
      if (!full) return;
      for (const k of new Set([full, full.split(' ')[0]])) (seen.get(k) ?? seen.set(k, new Set()).get(k)!).add(id);
    };
    const found = new Set<string>();
    cursor = undefined;
    for (let page = 0; page < SLACK_READ_PAGES; page++) {
      const r: SlackResult<SlackUserPage> = await this.call<SlackUserPage>('users.list', botToken, { limit: 200, cursor });
      if (!r.ok) return this.noNames(key);
      for (const u of r.members ?? []) {
        if (!u.id || !members.has(u.id)) continue;
        found.add(u.id);
        if (u.deleted) continue;
        for (const n of [u.profile?.display_name, u.profile?.real_name, u.real_name, u.name]) add(n, u.id);
      }
      cursor = r.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    // A member users.list does not list (another workspace in a Slack Connect channel) is read one by
    // one: a name it shares must still count as shared. Not readable = no names at all, never a guess.
    for (const id of members) {
      if (found.has(id)) continue;
      const r = await this.userInfo(botToken, id);
      if (!r.ok) return this.noNames(key);
      const u = r.user as SlackUser;
      if (u.deleted) continue;
      for (const n of [u.profile?.display_name, u.profile?.real_name, u.real_name, u.name]) add(n, id);
    }
    for (const [k, ids] of seen) if (ids.size === 1) names.set(k, [...ids][0]);
    this.namesCache.set(key, { at: Date.now(), names });
    return names;
  }

  /** Slack refused the lookup (an older install, a rate limit): no names, and no new try for a while,
   *  so every message with an `@` does not wait on Slack again. */
  private noNames(key: string): Map<string, string> {
    const names = new Map<string, string>();
    this.namesCache.set(key, { at: Date.now() - SLACK_NAMES_TTL_MS + SLACK_NAMES_RETRY_MS, names });
    return names;
  }

  /**
   * THE one way a message goes into Slack. `kind` must be one of SLACK_KINDS and goes only to a
   * channel (C…/G…), never a DM. The text is escaped and scrubbed here, whatever the caller did
   * (an agent's own words keep their mentions, `SLACK_SPEAKING_KINDS`).
   * `botToken` is the sending agent's own: it posts under that agent's own app name and photo.
   */
  async send(kind: SlackKind, botToken: string, channel: string, text: string, o: { thread?: string } = {}): Promise<boolean> {
    return (await this.sendParts(kind, botToken, channel, text, o)).ok;
  }

  /**
   * {@link send} with what Slack answered: the first message's `ts` (its link), and for a send that
   * stopped half way how many of its messages are in the channel (`sent`; `from` continues there)
   * and the one that did not get a yes. `unknown`: Slack did not answer, so it may be in the channel.
   */
  async sendParts(kind: SlackKind, botToken: string, channel: string, text: string, o: { thread?: string; from?: number } = {}): Promise<SlackSent> {
    const none = (error: string): SlackSent => ({ ok: false, error, sent: o.from ?? 0, unknown: false, piece: '' });
    if (!(SLACK_KINDS as readonly string[]).includes(kind)) return none('bad_kind');
    if (!SLACK_CHANNEL_RE.test(channel)) return none('bad_channel');
    if (o.thread !== undefined && !SLACK_TS_RE.test(o.thread)) return none('bad_thread');
    // An agent's own words may tag people (`<@U…>`, `@Name` of a channel member); a system line never.
    const speaking = SLACK_SPEAKING_KINDS.includes(kind);
    const names = speaking && /(^|[^\p{L}\p{N}_@.])@[\p{L}\p{N}]/u.test(text) ? await this.channelNames(botToken, channel) : undefined;
    const pieces = splitSlack(slackText(text, { ...(this.home ? { home: this.home } : {}), mentions: speaking, broadcast: kind === 'room-say', ...(names ? { names } : {}) }));
    if (!pieces.length) return none('empty');
    let first: string | undefined;
    for (let i = o.from ?? 0; i < pieces.length; i++) {
      const r = await this.call<{ ts?: string }>('chat.postMessage', botToken, {
        channel, text: pieces[i], thread_ts: o.thread, unfurl_links: false, unfurl_media: false,
      });
      if (!r.ok) return { ok: false, error: r.error, sent: i, unknown: slackUnanswered(r.error), piece: pieces[i], ...(first ? { ts: first } : {}) };
      first ??= typeof r.ts === 'string' ? r.ts : undefined;
    }
    return { ok: true, sent: pieces.length, ...(first ? { ts: first } : {}) };
  }

  /** The address of one message, or null (never a reason to call a sent message unsent). */
  async permalink(botToken: string, channel: string, ts: string): Promise<string | null> {
    if (!SLACK_CHANNEL_RE.test(channel) || !SLACK_TS_RE.test(ts)) return null;
    const r = await this.call<{ permalink?: string }>('chat.getPermalink', botToken, { channel, message_ts: ts });
    return r.ok && typeof r.permalink === 'string' && /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.slack\.com\//i.test(r.permalink) ? r.permalink : null;
  }

  /**
   * Is this message of the bot (its text, or a file by name) in the channel since `since` (ms)? For
   * a send Slack never answered: its `ts`, `null` = not there, `undefined` = could not be told.
   */
  async findOwn(botToken: string, botUserId: string, channel: string, what: { text: string } | { file: string }, since: number): Promise<string | null | undefined> {
    const want = 'text' in what ? slackLetters(what.text) : '';
    if (!botUserId || ('text' in what && !want)) return undefined;
    // Half a minute early: this Mac's clock and Slack's are not the same.
    const r = await this.history(botToken, channel, `${Math.floor(since / 1000) - 30}.000000`);
    if (!r.ok) return undefined;
    const hit = r.messages.filter((m) => m.user === botUserId).reverse()
      .find((m) => ('text' in what ? slackLetters(m.text ?? '') === want : (m.files ?? []).some((f) => f.name === what.file)));
    return hit?.ts ?? null;
  }

  /**
   * A file into a channel's thread (slack-oda-gorunum), Slack's external upload: an upload URL for
   * the name and size, the bytes posted to it, then the upload completed into `channel`/`thread`.
   * Channels only, like `send`. Needs `files:write`; an install made before it answers
   * `missing_scope`, which the caller turns into a plain line.
   */
  async uploadFile(botToken: string, channel: string, file: { name: string; data: Uint8Array; contentType?: string }, o: { thread?: string } = {}): Promise<SlackUploadResult> {
    if (!SLACK_CHANNEL_RE.test(channel)) return { ok: false, error: 'failed' };
    if (o.thread !== undefined && !SLACK_TS_RE.test(o.thread)) return { ok: false, error: 'failed' };
    if (!file.data.length) return { ok: false, error: 'failed' };
    const name = slackUploadName(file.name);
    const got = await this.call<{ upload_url?: string; file_id?: string }>('files.getUploadURLExternal', botToken, { filename: name, length: file.data.length });
    if (!got.ok) return { ok: false, error: got.error.startsWith('missing_scope') ? 'missing_scope' : 'failed', detail: got.error };
    if (typeof got.upload_url !== 'string' || !SLACK_FILES_URL_RE.test(got.upload_url) || typeof got.file_id !== 'string') return { ok: false, error: 'failed', detail: 'no_upload_url' };
    const form = new FormData();
    form.set('file', new Blob([Uint8Array.from(file.data)], { type: file.contentType ?? 'application/octet-stream' }), name);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Math.max(this.timeoutMs, 60_000));
    try {
      const res = await this.fetchImpl(got.upload_url, { method: 'POST', headers: {}, body: form, signal: ctl.signal });
      if (!res.ok) return { ok: false, error: 'failed', detail: `upload_http_${res.status}` };
    } catch (err) {
      return { ok: false, error: 'failed', detail: (err as Error).name === 'AbortError' ? 'upload_timeout' : 'upload_network' };
    } finally {
      clearTimeout(timer);
    }
    const done = await this.call('files.completeUploadExternal', botToken, {
      files: JSON.stringify([{ id: got.file_id, title: name }]), channel_id: channel, thread_ts: o.thread,
    });
    if (!done.ok) return { ok: false, error: done.error.startsWith('missing_scope') ? 'missing_scope' : 'failed', detail: done.error };
    return { ok: true };
  }

  /**
   * What Slack says about a file now (`files.info`, `files:read`): its size, address and where it is
   * shared. The one place that tells a missing scope from a deleted file: the file host answers both
   * with a web page or a bare status.
   */
  async fileInfo(botToken: string, id: string): Promise<{ ok: true; file: SlackFileInfo } | { ok: false; error: SlackReadError }> {
    if (!SLACK_FILE_ID_RE.test(id)) return { ok: false, error: 'gone' };
    const r = await this.call<{ file?: SlackFileObject }>('files.info', botToken, { file: id });
    if (!r.ok) {
      const code = r.error.split(':')[0];
      if (code === 'missing_scope') return { ok: false, error: 'missing_scope' };
      if (code === 'file_not_found' || code === 'file_deleted') return { ok: false, error: 'gone' };
      if (SLACK_FILE_REFUSED.has(code)) return { ok: false, error: 'no_access' };
      return { ok: false, error: 'failed' };
    }
    const f = r.file;
    if (!f || typeof f !== 'object') return { ok: false, error: 'failed' };
    if (f.mode === 'tombstone' || f.mode === 'hidden_by_limit') return { ok: false, error: 'gone' };
    // A link to another service (Google Drive, …): Slack holds no bytes of it.
    if (f.mode === 'external' || f.is_external === true) return { ok: false, error: 'no_access' };
    const url = typeof f.url_private_download === 'string' ? f.url_private_download : typeof f.url_private === 'string' ? f.url_private : '';
    const places: SlackFileInfo['places'] = [];
    for (const kind of [f.shares?.public, f.shares?.private]) {
      for (const [channel, at] of Object.entries(kind ?? {})) {
        for (const s of Array.isArray(at) ? at : []) places.push({ channel, threads: [s?.thread_ts, s?.ts].filter((x): x is string => typeof x === 'string') });
      }
    }
    const channels = [...new Set([...(f.channels ?? []), ...(f.groups ?? []), ...places.map((p) => p.channel)].filter((c) => typeof c === 'string'))];
    return {
      ok: true,
      file: {
        id, name: String(f.name ?? id).slice(0, 120), mimetype: String(f.mimetype ?? ''), size: typeof f.size === 'number' ? f.size : 0,
        url: SLACK_FILES_URL_RE.test(url) ? url : '', channels, places,
      },
    };
  }

  /**
   * A file someone shared, read with the agent's bot token (`files:read`). Only from Slack's file
   * host, at most `maxBytes`. Slack answers a refused read with its sign-in PAGE and status 200, so
   * a web page counts as the file only when it is exactly as long as Slack says the file is (an
   * HTML report is a file too, 2026-12-23). Whatever does not come is explained by `files.info`:
   * `not_ready` = the file is there but its bytes are not, or Slack did not answer: try again.
   */
  async readFile(botToken: string, f: { id: string; url: string; size: number }, maxBytes: number): Promise<{ ok: true; data: Buffer } | { ok: false; error: SlackReadError }> {
    if (f.size > maxBytes) return { ok: false, error: 'too_large' };
    const first = f.url ? await this.download(botToken, f.url, maxBytes) : null;
    if (first?.ok && (!first.page || first.data.length === f.size)) return { ok: true, data: first.data };
    if (first && !first.ok && first.error === 'too_large') return { ok: false, error: 'too_large' };
    const info = await this.fileInfo(botToken, f.id);
    if (!info.ok) return { ok: false, error: info.error === 'failed' ? 'not_ready' : info.error };
    if (info.file.size > maxBytes) return { ok: false, error: 'too_large' };
    // An edited snippet has another length than its message said.
    if (first?.ok && info.file.size > 0 && first.data.length === info.file.size) return { ok: true, data: first.data };
    if (info.file.url && info.file.url !== f.url) {
      const again = await this.download(botToken, info.file.url, maxBytes);
      if (again.ok && (!again.page || again.data.length === info.file.size)) return { ok: true, data: again.data };
      if (!again.ok && again.error === 'too_large') return { ok: false, error: 'too_large' };
    }
    return { ok: false, error: 'not_ready' };
  }

  /** One read of Slack's file host. `page`: the answer is a web page (the file, or Slack's sign-in). */
  private async download(botToken: string, url: string, maxBytes: number): Promise<{ ok: true; data: Buffer; page: boolean } | { ok: false; error: 'too_large' | 'failed' }> {
    if (!SLACK_FILES_URL_RE.test(url)) return { ok: false, error: 'failed' };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Math.max(this.timeoutMs, 60_000));
    try {
      const res = await this.fetchImpl(url, { method: 'GET', headers: { Authorization: `Bearer ${botToken}` }, signal: ctl.signal });
      if (!res.ok || !res.arrayBuffer) return { ok: false, error: 'failed' };
      const len = Number(res.headers.get('content-length') ?? '0');
      if (len > maxBytes) return { ok: false, error: 'too_large' };
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > maxBytes) return { ok: false, error: 'too_large' };
      if (!data.length) return { ok: false, error: 'failed' };
      return { ok: true, data, page: /text\/html/i.test(res.headers.get('content-type') ?? '') };
    } catch {
      return { ok: false, error: 'failed' };
    } finally {
      clearTimeout(timer);
    }
  }
}
