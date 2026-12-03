/**
 * Every Slack Web API call of dreamcontext (slack-izin-profili S3). The server's Slack hub and the
 * CLI's routine sender both come here; a drift test fails on any `slack.com/api` outside this file.
 *
 * A token is only ever an `Authorization` header: never in a URL, a log or an error message.
 * Everything sent passes `slackText` (escaped, secrets and the home path removed) and goes only as
 * one of `SLACK_KINDS`.
 */
import {
  SLACK_CHANNEL_RE, SLACK_KINDS, SLACK_TS_RE, type SlackChannel, type SlackKind,
} from './contract.js';
import { slackText, splitSlack } from './format.js';
import type { SlackMessageLike } from './events.js';
import { tsAfter } from './store.js';

/** At most this many pages (200 each) of one catch-up window; past it the read fails, never halves. */
const SLACK_READ_PAGES = 50;

const API = 'https://slack.com/api/';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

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
  return String(text).replace(/\bx(?:ox[baprs]|app)-[A-Za-z0-9-]{6,}/g, '<token>');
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
    if (!/^[a-z]+(?:\.[a-zA-Z]+)+$/.test(method)) return { ok: false, error: 'bad_method' };
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) body.set(k, String(v));
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(API + method, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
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
        if (json.ok !== true) return { ok: false, error: scrubTokens(String(json.error ?? 'unknown_error')).slice(0, 80) };
        return json as { ok: true } & T;
      } catch (err) {
        return { ok: false, error: (err as Error).name === 'AbortError' ? 'timeout' : 'network' };
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: false, error: 'ratelimited' };
  }

  /** The bot token's own ids (S1): team, bot user, bot. */
  async authTest(botToken: string): Promise<SlackResult<{ team_id: string; team: string; user_id: string; bot_id: string }>> {
    return this.call('auth.test', botToken);
  }

  /** The app a bot belongs to (its `app_id`). */
  async botInfo(botToken: string, botId: string): Promise<SlackResult<{ bot: { app_id?: string; name?: string } }>> {
    return this.call('bots.info', botToken, { bot: botId });
  }

  /** A Socket Mode URL (the app token, `connections:write`). */
  async connectionsOpen(appToken: string): Promise<SlackResult<{ url: string }>> {
    return this.call('apps.connections.open', appToken);
  }

  /** A user's name, workspace and whether they are a bot. */
  async userInfo(botToken: string, user: string): Promise<SlackResult<{ user: { name?: string; real_name?: string; team_id?: string; is_bot?: boolean; profile?: { display_name?: string; real_name?: string } } }>> {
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

  /**
   * THE one way a message goes into Slack. `kind` must be one of SLACK_KINDS; a room kind and a
   * routine post go only to a channel (C…/G…), a DM line only to a DM (D…). The text is escaped and
   * scrubbed here, whatever the caller did. `as` is the agent's name (chat:write.customize).
   */
  async send(kind: SlackKind, botToken: string, channel: string, text: string, o: { thread?: string; as?: { username?: string; icon_emoji?: string } } = {}): Promise<boolean> {
    if (!(SLACK_KINDS as readonly string[]).includes(kind)) return false;
    const dm = kind === 'dm-line';
    if (dm ? !/^D[A-Z0-9]{2,30}$/.test(channel) : !SLACK_CHANNEL_RE.test(channel)) return false;
    if (o.thread !== undefined && !SLACK_TS_RE.test(o.thread)) return false;
    const pieces = splitSlack(slackText(text, { ...(this.home ? { home: this.home } : {}) }));
    if (!pieces.length) return false;
    for (const piece of pieces) {
      const r = await this.call('chat.postMessage', botToken, {
        channel, text: piece, thread_ts: o.thread, unfurl_links: false, unfurl_media: false,
        username: o.as?.username ? o.as.username.slice(0, 80) : undefined,
        icon_emoji: o.as?.icon_emoji && /^:[a-z0-9_+-]{1,40}:$/.test(o.as.icon_emoji) ? o.as.icon_emoji : undefined,
      });
      if (!r.ok) return false;
    }
    return true;
  }
}
