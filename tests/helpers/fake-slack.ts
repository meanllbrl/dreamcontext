/**
 * A fake Slack for tests (slack-uye-botlari): never the real Slack. `fetch` answers the Web API
 * methods `src/lib/slack/web.ts` calls, as one workspace holding several apps (one per agent):
 * `apps.manifest.create|update|delete`, `tooling.tokens.rotate`, `oauth.v2.access`, and the bot
 * methods, each answered for the app whose bot token called it. An update that adds a request URL
 * sends Slack's signed `url_verification` to the ingress (real HTTP to 127.0.0.1) and fails when
 * the challenge is not echoed, as Slack does. `event(...)` posts a signed event the same way.
 * Every call is recorded with its parsed form body.
 */
import { request } from 'node:http';
import type { FetchLike } from '../../src/lib/slack/web.js';
import type { SlackMessageLike } from '../../src/lib/slack/events.js';
import { SLACK_BOT_SCOPES } from '../../src/lib/slack/contract.js';
import { signSlack } from '../../src/lib/slack/signing.js';

export const CFG_ACCESS = (n = 1) => `xoxe.xoxp-1-${'A'.repeat(20)}${n}`;
export const CFG_REFRESH = (n = 1) => `xoxe-1-${'B'.repeat(20)}${n}`;

export interface SlackCall { method: string; token: string; params: Record<string, string> }

export interface FakeApp {
  appId: string;
  clientId: string;
  clientSecret: string;
  signingSecret: string;
  manifest: Record<string, unknown>;
  botUserId: string;
  botToken: string | null;
  /** The channels this app's bot is in. */
  channels: { id: string; name: string }[];
}

export class FakeSlack {
  calls: SlackCall[] = [];
  team = { id: 'T0ACME', name: 'Acme' };
  /** The user who presses Allow. */
  installer = 'U0DENIZ';
  apps = new Map<string, FakeApp>();
  users: Record<string, { name: string; team?: string; /** More of what Slack says about them (`is_restricted`, `is_bot`, …). */ is?: Record<string, unknown> }> = {};
  /** conversations.history per channel (any app reads the same channel). */
  history: Record<string, SlackMessageLike[]> = {};
  /** conversations.replies per `<channel>:<thread>`. */
  replies: Record<string, SlackMessageLike[]> = {};
  refuse = new Map<string, string>();
  /** The next call of a method gets no answer: Slack took it (`landed`) or never saw it (`dropped`). */
  loseAnswer = new Map<string, 'landed' | 'dropped'>();
  /** Posts and files an app sends are in the channel's history, as in Slack. */
  keepPosts = false;
  /** The bot scopes Slack says a token holds (`x-oauth-scopes`); null = every scope the app asks for. */
  granted: string[] | null = null;
  pageSize = 200;
  failOnPage = new Set<string>();
  failAlways = new Map<string, string>();
  /** Where the ingress listens (`http://127.0.0.1:<port>`): the Slack host's requests go there. */
  ingress: string | null = null;
  /** Sign requests with a wrong secret (a forger). */
  forge = false;
  cfgN = 1;
  /** The Slack host does not answer yet (a fresh DNS record): an update adding a request URL fails as Slack's does. */
  hostDown = false;
  /** Slack takes the event address without sending a `url_verification` (seen live, 2026-12-14). */
  noChallenge = false;
  /** apps.icon.set: the bytes each app was given. */
  icons = new Map<string, number>();
  private n = 0;
  private codes = new Map<string, string>();

  /** The bot user and channel of a new app, assigned in creation order. */
  nextBotUsers = ['U0BOTA', 'U0BOTB', 'U0BOTC', 'U0BOTD'];

  private inWindow(m: SlackMessageLike, p: Record<string, string>): boolean {
    return Number(m.ts) > Number(p.oldest ?? 0) && (p.latest === undefined || Number(m.ts) <= Number(p.latest));
  }

  private page(p: Record<string, string>, all: SlackMessageLike[]): Record<string, unknown> {
    const at = Number(p.cursor ?? 0);
    const more = at + this.pageSize < all.length;
    return { ok: true, messages: all.slice(at, at + this.pageSize), has_more: more, response_metadata: { next_cursor: more ? String(at + this.pageSize) : '' } };
  }

  appOfToken(token: string): FakeApp | null {
    for (const a of this.apps.values()) if (a.botToken && a.botToken === token) return a;
    return null;
  }

  appByName(name: string): FakeApp | null {
    for (const a of this.apps.values()) if ((a.manifest.display_information as { name: string }).name === name) return a;
    return null;
  }

  /** Files on Slack's file host by URL (a download with a bot token reads them; `files:read`). */
  fileBytes: Record<string, Buffer> = {};
  /** What the file host calls a file's type, by URL (default a picture). */
  fileType: Record<string, string> = {};
  /** `files.info` by id. A file with bytes but no entry here answers as shared nowhere. */
  fileInfo: Record<string, Record<string, unknown>> = {};
  /** Bytes posted to an upload URL, by that URL. */
  uploaded: Record<string, number> = {};
  /** The same uploads as their bytes, in order. */
  uploadedFiles: { name: string; type: string; data: Buffer }[] = [];

  fetch: FetchLike = async (url, init) => {
    if (url.startsWith('https://files.slack.com/')) {
      if (init.method === 'POST') {
        const file = init.body instanceof FormData ? init.body.get('file') : null;
        this.uploaded[url] = file instanceof Blob ? file.size : 0;
        if (file instanceof File) this.uploadedFiles.push({ name: file.name, type: file.type, data: Buffer.from(await file.arrayBuffer()) });
        this.calls.push({ method: 'upload', token: '', params: { url } });
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
      }
      const token = String(init.headers.Authorization ?? '').replace(/^Bearer /, '');
      this.calls.push({ method: 'download', token, params: { url } });
      const data = this.fileBytes[url];
      if (this.refuse.get('files:read') || !this.appOfToken(token)) return { ok: true, status: 200, headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? 'text/html' : null) }, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
      if (!data) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
      return { ok: true, status: 200, headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? this.fileType[url] ?? 'image/png' : null) }, json: async () => ({}), arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer };
    }
    const method = url.replace('https://slack.com/api/', '');
    const token = String(init.headers.Authorization ?? '').replace(/^Bearer /, '');
    const form = typeof FormData !== 'undefined' && init.body instanceof FormData ? init.body : null;
    const params: Record<string, string> = form
      ? Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string') as [string, string][])
      : Object.fromEntries(new URLSearchParams((init.body as string | undefined) ?? ''));
    this.calls.push({ method, token, params });
    const lost = this.loseAnswer.get(method);
    if (lost) {
      this.loseAnswer.delete(method);
      if (lost === 'landed') await this.answer(method, token, params);
      throw new Error('socket hang up');
    }
    if (method === 'apps.icon.set') {
      const file = form?.get('file');
      const a = this.apps.get(params.app_id);
      if (!this.cfgOk(token)) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: 'invalid_auth' }) };
      if (!a || !(file instanceof Blob)) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: a ? 'invalid_arguments' : 'app_not_found' }) };
      this.icons.set(a.appId, file.size);
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) };
    }
    const json = await this.answer(method, token, params);
    const scopes = this.appOfToken(token) ? (this.granted ?? [...SLACK_BOT_SCOPES]).join(',') : null;
    return { ok: true, status: 200, headers: { get: (n: string) => (n.toLowerCase() === 'x-oauth-scopes' ? scopes : null) }, json: async () => json };
  };

  private cfgOk(token: string): boolean { return token === CFG_ACCESS(this.cfgN); }

  private async answer(method: string, token: string, p: Record<string, string>): Promise<Record<string, unknown>> {
    const refused = this.refuse.get(method);
    if (refused) return { ok: false, error: refused };
    const always = this.failAlways.get(`${method}:${p.channel}:${p.ts}`) ?? this.failAlways.get(`${method}:${p.channel}`) ?? this.failAlways.get(method);
    if (always) return { ok: false, error: always };
    if (p.cursor && this.failOnPage.has(method)) { this.failOnPage.delete(method); return { ok: false, error: 'ratelimited' }; }
    switch (method) {
      case 'tooling.tokens.rotate': {
        if (p.refresh_token !== CFG_REFRESH(this.cfgN)) return { ok: false, error: 'invalid_refresh_token' };
        this.cfgN++;
        return { ok: true, token: CFG_ACCESS(this.cfgN), refresh_token: CFG_REFRESH(this.cfgN), exp: Math.floor(Date.now() / 1000) + 12 * 3600, team_id: this.team.id, user_id: this.installer };
      }
      case 'apps.manifest.create': {
        if (!this.cfgOk(token)) return { ok: false, error: 'invalid_auth' };
        const manifest = JSON.parse(p.manifest) as Record<string, unknown>;
        const name = (manifest.display_information as { name: string }).name;
        if (this.appByName(name)) return { ok: false, error: 'invalid_manifest: app name taken' };
        const k = ++this.n;
        const appId = `A0AGENT${k}`;
        const a: FakeApp = {
          appId, clientId: `11111${k}.22222${k}`, clientSecret: `${'c'.repeat(31)}${k}`, signingSecret: `${'5'.repeat(31)}${k}`,
          manifest, botUserId: this.nextBotUsers.shift() ?? `U0BOT${k}`, botToken: null, channels: [],
        };
        this.apps.set(appId, a);
        return { ok: true, app_id: appId, credentials: { client_id: a.clientId, client_secret: a.clientSecret, signing_secret: a.signingSecret } };
      }
      case 'apps.manifest.update': {
        if (!this.cfgOk(token)) return { ok: false, error: 'invalid_auth' };
        const a = this.apps.get(p.app_id);
        if (!a) return { ok: false, error: 'app_not_found' };
        const manifest = JSON.parse(p.manifest) as { settings?: { event_subscriptions?: { request_url?: string } } };
        const newName = (manifest as { display_information?: { name?: string } }).display_information?.name;
        const holder = newName ? this.appByName(newName) : undefined;
        if (holder && holder.appId !== a.appId) return { ok: false, error: 'invalid_manifest: app name taken' };
        const reqUrl = manifest.settings?.event_subscriptions?.request_url;
        if (reqUrl && this.hostDown) return { ok: false, error: 'invalid_manifest', errors: [{ message: 'Couldn\'t verify the request URL', pointer: '/settings/event_subscriptions/request_url' }] };
        if (reqUrl && !this.noChallenge) {
          const challenge = `ch${++this.n}`;
          const r = await this.post(reqUrl, a, { type: 'url_verification', token: 'x', challenge });
          if (r.status !== 200 || !r.body.includes(challenge)) return { ok: false, error: 'invalid_manifest: request_url_not_verified' };
        }
        a.manifest = manifest as Record<string, unknown>;
        return { ok: true };
      }
      case 'apps.manifest.delete': {
        if (!this.cfgOk(token)) return { ok: false, error: 'invalid_auth' };
        if (!this.apps.delete(p.app_id)) return { ok: false, error: 'app_not_found' };
        return { ok: true };
      }
      case 'oauth.v2.access': {
        const a = [...this.apps.values()].find((x) => x.clientId === p.client_id);
        if (!a || a.clientSecret !== p.client_secret) return { ok: false, error: 'invalid_client' };
        const want = this.codes.get(p.code);
        if (want !== a.appId) return { ok: false, error: 'invalid_code' };
        this.codes.delete(p.code);
        a.botToken = `xoxb-${a.appId.toLowerCase()}-${'7'.repeat(12)}-abcdefghijklmnopqrstuvwx`;
        return { ok: true, access_token: a.botToken, bot_user_id: a.botUserId, app_id: a.appId, team: { id: this.team.id, name: this.team.name }, authed_user: { id: this.installer } };
      }
      case 'auth.test': {
        const a = this.appOfToken(token);
        return a ? { ok: true, team_id: this.team.id, team: this.team.name, user_id: a.botUserId } : { ok: false, error: 'invalid_auth' };
      }
      case 'users.info': {
        const u = this.users[p.user];
        return u ? { ok: true, user: { name: u.name, team_id: u.team ?? this.team.id, profile: { display_name: u.name }, ...u.is } } : { ok: false, error: 'user_not_found' };
      }
      case 'users.conversations': {
        const a = this.appOfToken(token);
        return a ? { ok: true, channels: a.channels, response_metadata: { next_cursor: '' } } : { ok: false, error: 'invalid_auth' };
      }
      case 'conversations.history': return this.page(p, (this.history[p.channel] ?? []).filter((m) => this.inWindow(m, p)).sort((x, y) => Number(y.ts) - Number(x.ts)));
      case 'conversations.replies': return this.page(p, (this.replies[`${p.channel}:${p.ts}`] ?? []).filter((m) => m.ts === p.ts || this.inWindow(m, p)));
      case 'reactions.add': return this.apps.size ? { ok: true } : { ok: false, error: 'invalid_auth' };
      case 'chat.postMessage': {
        const a = this.appOfToken(token);
        if (!a) return { ok: false, error: 'invalid_auth' };
        if (!a.channels.some((c) => c.id === p.channel)) return { ok: false, error: 'not_in_channel' };
        const ts = this.keepPosts ? `${Math.floor(Date.now() / 1000)}.${String(++this.n).padStart(6, '0')}` : `${1733300000 + ++this.n}.000100`;
        if (this.keepPosts) (this.history[p.channel] ??= []).push({ type: 'message', user: a.botUserId, text: p.text, ts });
        return { ok: true, ts };
      }
      case 'chat.getPermalink': {
        if (!this.appOfToken(token)) return { ok: false, error: 'invalid_auth' };
        return { ok: true, permalink: `https://acme.slack.com/archives/${p.channel}/p${p.message_ts.replace('.', '')}` };
      }
      case 'files.info': {
        if (!this.appOfToken(token)) return { ok: false, error: 'invalid_auth' };
        if (this.refuse.get('files:read')) return { ok: false, error: 'missing_scope' };
        const f = this.fileInfo[p.file];
        return f ? { ok: true, file: { id: p.file, ...f } } : { ok: false, error: 'file_not_found' };
      }
      case 'files.getUploadURLExternal': {
        if (!this.appOfToken(token)) return { ok: false, error: 'invalid_auth' };
        const id = `F0UP${++this.n}`;
        return { ok: true, upload_url: `https://files.slack.com/upload/v1/${id}`, file_id: id };
      }
      case 'files.completeUploadExternal': {
        const a = this.appOfToken(token);
        if (!a) return { ok: false, error: 'invalid_auth' };
        if (!a.channels.some((c) => c.id === p.channel_id)) return { ok: false, error: 'not_in_channel' };
        const files = JSON.parse(p.files) as { id: string; title: string }[];
        if (this.keepPosts) (this.history[p.channel_id] ??= []).push({ type: 'message', user: a.botUserId, text: '', ts: `${Math.floor(Date.now() / 1000)}.${String(++this.n).padStart(6, '0')}`, files: files.map((f) => ({ id: f.id, name: f.title })) as SlackMessageLike['files'] });
        return { ok: true, files };
      }
      default: return { ok: false, error: 'unknown_method' };
    }
  }

  /** The Allow pressed on an authorize URL: Slack's redirect, with a fresh code (as the browser would follow it). */
  allow(authorizeUrl: string): string {
    const u = new URL(authorizeUrl);
    const a = [...this.apps.values()].find((x) => x.clientId === u.searchParams.get('client_id'));
    if (!a) throw new Error('unknown client');
    const code = `code${++this.n}abcdef`;
    this.codes.set(code, a.appId);
    const back = new URL(u.searchParams.get('redirect_uri') ?? '');
    back.searchParams.set('code', code);
    back.searchParams.set('state', u.searchParams.get('state') ?? '');
    return back.toString();
  }

  /** A request to the Slack host, routed to the ingress (path kept). */
  async hit(url: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
    if (!this.ingress) throw new Error('no ingress');
    const u = new URL(url);
    const target = new URL(u.pathname + u.search, this.ingress);
    return new Promise((resolve, reject) => {
      const req = request(target, { method: o.method ?? 'GET', headers: { ...(o.headers ?? {}), ...(o.body !== undefined ? { 'Content-Length': String(Buffer.byteLength(o.body)) } : {}) } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8'), headers: res.headers }));
      });
      req.on('error', reject);
      if (o.body !== undefined) req.write(o.body);
      req.end();
    });
  }

  /** A signed POST as Slack sends it. */
  async post(url: string, a: FakeApp, payload: unknown, tsOverride?: string): Promise<{ status: number; body: string }> {
    const body = JSON.stringify(payload);
    const t = tsOverride ?? String(Math.floor(Date.now() / 1000));
    const sig = signSlack(this.forge ? 'f'.repeat(32) : a.signingSecret, t, body);
    return this.hit(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Slack-Request-Timestamp': t, 'X-Slack-Signature': sig }, body });
  }

  /** One event to one app (its events URL), signed with its secret. */
  async event(appId: string, event: Record<string, unknown>, env: Record<string, unknown> = {}): Promise<{ status: number; body: string }> {
    const a = this.apps.get(appId);
    if (!a) throw new Error('unknown app');
    const reqUrl = (a.manifest as { settings?: { event_subscriptions?: { request_url?: string } } }).settings?.event_subscriptions?.request_url;
    if (!reqUrl) throw new Error('app has no request url');
    return this.post(reqUrl, a, { type: 'event_callback', team_id: this.team.id, api_app_id: appId, event_id: `Ev${++this.n}`, event, ...env });
  }

  /** A channel message as Slack sends it to every app whose bot is in that channel (mentions also as `app_mention`). */
  async say(channel: string, m: SlackMessageLike): Promise<void> {
    for (const a of [...this.apps.values()]) {
      if (!a.botToken || !a.channels.some((c) => c.id === channel)) continue;
      await this.event(a.appId, { type: 'message', channel_type: 'channel', channel, ...m });
      if (typeof m.text === 'string' && m.text.includes(`<@${a.botUserId}>`)) await this.event(a.appId, { type: 'app_mention', channel, ...m });
    }
  }

  /** Files completed into a channel: who, where, which thread, the title. */
  uploads(): { app: string | null; channel: string; thread?: string; title: string }[] {
    return this.calls.filter((c) => c.method === 'files.completeUploadExternal').map((c) => ({ app: this.appOfToken(c.token)?.appId ?? null, channel: c.params.channel_id, thread: c.params.thread_ts, title: (JSON.parse(c.params.files) as { title: string }[])[0]?.title ?? '' }));
  }

  posts(): { app: string | null; channel: string; text: string; thread?: string }[] {
    return this.calls.filter((c) => c.method === 'chat.postMessage').map((c) => ({ app: this.appOfToken(c.token)?.appId ?? null, channel: c.params.channel, text: c.params.text, thread: c.params.thread_ts }));
  }
}
