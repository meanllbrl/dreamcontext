/**
 * A fake Slack Web API and Socket Mode for tests (slack-izin-profili W2): never the real Slack.
 * `fetch` answers the methods `src/lib/slack/web.ts` calls; `ws` hands out sockets a test drives
 * with `envelope(...)`. Every call is recorded with its parsed form body.
 */
import type { FetchLike } from '../../src/lib/slack/web.js';
import type { WsLike } from '../../src/server/slack/socket.js';
import type { SlackMessageLike } from '../../src/lib/slack/events.js';

export const SLACK_BOT_TOKEN = `xoxb-${'1'.repeat(12)}-${'2'.repeat(12)}-abcdefghijklmnopqrstuvwx`;
export const SLACK_APP_TOKEN = `xapp-1-A0APP-${'3'.repeat(12)}-${'f'.repeat(32)}`;

export class FakeSlackWs implements WsLike {
  sent: string[] = [];
  closed = false;
  private fns: Record<string, ((ev: { data?: unknown }) => void)[]> = {};
  constructor(readonly url: string) {}
  send(d: string): void { this.sent.push(d); }
  close(): void { this.closed = true; }
  addEventListener(type: string, fn: (ev: { data?: unknown }) => void): void { (this.fns[type] ??= []).push(fn); }
  emit(type: string, data?: unknown): void { for (const f of this.fns[type] ?? []) f({ data: typeof data === 'string' || data === undefined ? data : JSON.stringify(data) }); }
}

export interface SlackCall { method: string; token: string; params: Record<string, string> }

export class FakeSlack {
  calls: SlackCall[] = [];
  sockets: FakeSlackWs[] = [];
  team = { id: 'T0ACME', name: 'Acme' };
  bot = { userId: 'U0BOT', botId: 'B0BOT', appId: 'A0APP' };
  channels: { id: string; name: string }[] = [{ id: 'C0URUN', name: 'urun' }];
  users: Record<string, { name: string; team?: string }> = {};
  /** conversations.history per channel (newest first, as Slack answers). */
  history: Record<string, SlackMessageLike[]> = {};
  /** conversations.replies per `<channel>:<thread>`. */
  replies: Record<string, SlackMessageLike[]> = {};
  refuse = new Set<string>();
  /** Messages per history/replies page (Slack's `limit`); a smaller one makes a window span pages. */
  pageSize = 200;
  /** Methods that fail once on a page with a cursor (a read failing midway). */
  failOnPage = new Set<string>();
  /**
   * Calls that fail every time with this error until removed: keyed by `<method>`,
   * `<method>:<channel>` or `<method>:<channel>:<ts>` (one thread's replies).
   */
  failAlways = new Map<string, string>();
  private n = 0;

  /** (oldest, latest] as Slack reads a window. */
  private inWindow(m: SlackMessageLike, p: Record<string, string>): boolean {
    return Number(m.ts) > Number(p.oldest) && (p.latest === undefined || Number(m.ts) <= Number(p.latest));
  }

  /** One page of a window, with Slack's next_cursor while more remain. */
  private page(p: Record<string, string>, all: SlackMessageLike[]): Record<string, unknown> {
    const at = Number(p.cursor ?? 0);
    const more = at + this.pageSize < all.length;
    return { ok: true, messages: all.slice(at, at + this.pageSize), has_more: more, response_metadata: { next_cursor: more ? String(at + this.pageSize) : '' } };
  }

  fetch: FetchLike = async (url, init) => {
    const method = url.replace('https://slack.com/api/', '');
    const token = String(init.headers.Authorization ?? '').replace(/^Bearer /, '');
    const params = Object.fromEntries(new URLSearchParams(init.body ?? ''));
    this.calls.push({ method, token, params });
    const json = this.answer(method, params);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => json };
  };

  ws = (url: string): WsLike => { const w = new FakeSlackWs(url); this.sockets.push(w); return w; };

  private answer(method: string, p: Record<string, string>): Record<string, unknown> {
    if (this.refuse.has(method)) return { ok: false, error: 'invalid_auth' };
    const always = this.failAlways.get(`${method}:${p.channel}:${p.ts}`) ?? this.failAlways.get(`${method}:${p.channel}`) ?? this.failAlways.get(method);
    if (always) return { ok: false, error: always };
    if (p.cursor && this.failOnPage.has(method)) { this.failOnPage.delete(method); return { ok: false, error: 'ratelimited' }; }
    switch (method) {
      case 'auth.test': return { ok: true, team_id: this.team.id, team: this.team.name, user_id: this.bot.userId, bot_id: this.bot.botId };
      case 'bots.info': return { ok: true, bot: { app_id: this.bot.appId, name: 'dreamcontext' } };
      case 'apps.connections.open': return { ok: true, url: `wss://fake.slack/${++this.n}` };
      case 'users.info': {
        const u = this.users[p.user];
        return u ? { ok: true, user: { name: u.name, team_id: u.team ?? this.team.id, profile: { display_name: u.name } } } : { ok: false, error: 'user_not_found' };
      }
      case 'users.conversations': return { ok: true, channels: this.channels, response_metadata: { next_cursor: '' } };
      case 'conversations.history': return this.page(p, (this.history[p.channel] ?? []).filter((m) => this.inWindow(m, p)));
      case 'conversations.replies': return this.page(p, (this.replies[`${p.channel}:${p.ts}`] ?? []).filter((m) => m.ts === p.ts || this.inWindow(m, p)));
      case 'chat.postMessage': return { ok: true, ts: `${1733300000 + ++this.n}.000100` };
      default: return { ok: false, error: 'unknown_method' };
    }
  }

  /** The newest socket (after a hello the hub catches up). */
  get socket(): FakeSlackWs { return this.sockets[this.sockets.length - 1]; }

  hello(): void { this.socket.emit('message', { type: 'hello' }); }

  /** One Events API envelope on the newest socket. */
  envelope(event: Record<string, unknown>, env: Record<string, unknown> = {}): void {
    this.socket.emit('message', {
      type: 'events_api', envelope_id: `env-${++this.n}`,
      payload: { type: 'event_callback', team_id: this.team.id, api_app_id: this.bot.appId, event_id: `Ev${this.n}`, event, ...env },
    });
  }

  posts(): { channel: string; text: string; thread?: string; username?: string }[] {
    return this.calls.filter((c) => c.method === 'chat.postMessage').map((c) => ({ channel: c.params.channel, text: c.params.text, thread: c.params.thread_ts, username: c.params.username }));
  }
}
