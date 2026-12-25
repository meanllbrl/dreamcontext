/**
 * A fake Telegram Bot API for hub tests: a FetchLike that serves the methods the hub calls and
 * records every outbound request. Updates are queued per token and served from `offset`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FetchLike } from '../../src/lib/telegram/transport.js';

export interface SentCall { token: string; method: string; params: Record<string, unknown>; result?: { message_id: number } }

export class FakeTelegram {
  calls: SentCall[] = [];
  private queues = new Map<string, Record<string, unknown>[]>();
  private nextUpdate = 1000;
  private nextMessage = 1;
  bots = new Map<string, { id: number; username: string }>();
  webhook = '';
  files = new Map<string, Buffer>();
  /** Every file uploaded in a multipart call: its method, form field, file name and bytes. */
  uploads: { method: string; field: string; name: string; bytes: Buffer }[] = [];
  /** Methods that answer an error: method → error_code. */
  failing = new Map<string, number>();
  /** Methods that fail exactly once more each (method → error_code), then work. */
  failOnce = new Map<string, number>();
  /** The description a `failing` method answers with (Telegram's own words), else 'failed'. */
  failText = new Map<string, string>();
  /** The description a `failOnce` error carries (method → Telegram's words), default "failed once". */
  failOnceWhy = new Map<string, string>();
  /** File ids whose download is slow (ms). */
  slowFiles = new Map<string, number>();
  /** Methods that answer this many ms late (any method but getUpdates). */
  slowMethods = new Map<string, number>();
  /** sendMessage calls whose text contains the key answer this many ms late. */
  slowSends = new Map<string, number>();
  /** sendMessage texts in the order they ANSWERED (what the phone shows), not the order sent. */
  delivered: string[] = [];
  /** Tokens whose bot reads every group message (privacy mode off). Default: privacy mode on. */
  readsAll = new Set<string>();
  /** The bot's status per group chat id for getChatMember (default 'member'). */
  memberStatus = new Map<number, string>();
  /** getMe's `can_manage_bots` per token (Bot Management Mode); a token not here omits the field. */
  canManage = new Map<string, boolean>();
  /** Tokens whose next sendMessage answers 400 "chat not found" (a new bot before the owner's /start). */
  failNextSend = new Set<string>();

  addBot(token: string, username: string): void {
    this.bots.set(token, { id: Number(token.split(':')[0]), username });
  }

  push(token: string, update: Record<string, unknown>): number {
    const id = this.nextUpdate++;
    const q = this.queues.get(token) ?? [];
    q.push({ update_id: id, ...update });
    this.queues.set(token, q);
    return id;
  }

  sent(method = 'sendMessage'): SentCall[] { return this.calls.filter((c) => c.method === method); }
  /** With `TG_FRAMES_DIR` set, the chat's calls of a scenario as JSON, to draw it as a phone frame
   *  (the before/after frames of a Telegram change). A no-op otherwise. */
  dump(name: string): void {
    const dir = process.env.TG_FRAMES_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(this.calls.map((c) => ({ method: c.method, params: c.params, result: c.result })), null, 1));
  }
  texts(): string[] { return this.sent().map((c) => String(c.params.text)); }

  fetch: FetchLike = async (url, init) => {
    const m = /\/(file\/)?bot([^/]+)\/(.+)$/.exec(url);
    if (!m) return res(404, { ok: false, error_code: 404, description: 'no' });
    const [, file, token, method] = m;
    if (file) {
      const slow = this.slowFiles.get(method);
      if (slow) await new Promise((r) => setTimeout(r, slow));
      const data = this.files.get(method) ?? Buffer.from('x');
      return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.length) as ArrayBuffer, headers: { get: () => String(data.length) } };
    }
    let params: Record<string, unknown> = {};
    if (typeof init?.body === 'string') params = JSON.parse(init.body);
    else if (init?.body instanceof FormData) {
      for (const [k, v] of init.body.entries()) {
        params[k] = typeof v === 'string' ? v : '[file]';
        if (typeof v !== 'string') this.uploads.push({ method, field: k, name: (v as File).name ?? '', bytes: Buffer.from(await (v as Blob).arrayBuffer()) });
      }
    }
    if (method !== 'getUpdates') this.calls.push({ token, method, params });
    const slowMethod = method !== 'getUpdates' ? this.slowMethods.get(method) : undefined;
    // A late answer honours the caller's abort (its timeout), as a real fetch does.
    if (slowMethod) await new Promise<void>((r, j) => {
      const t = setTimeout(r, slowMethod);
      init?.signal?.addEventListener('abort', () => { clearTimeout(t); j(new Error('aborted')); });
    });
    const bot = this.bots.get(token);
    if (!bot) return res(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    const fail = this.failing.get(method);
    if (fail) return res(fail, { ok: false, error_code: fail, description: this.failText.get(method) ?? 'failed' });
    const once = this.failOnce.get(method);
    if (once) { this.failOnce.delete(method); return res(once, { ok: false, error_code: once, description: this.failOnceWhy.get(method) ?? 'failed once' }); }
    switch (method) {
      case 'getMe': return ok({
        id: bot.id, is_bot: true, username: bot.username, first_name: bot.username, can_read_all_group_messages: this.readsAll.has(token),
        ...(this.canManage.has(token) ? { can_manage_bots: this.canManage.get(token) } : {}),
      });
      case 'getChatMember': return ok({ status: this.memberStatus.get(Number(params.chat_id)) ?? 'member', user: { id: Number(params.user_id) } });
      case 'getWebhookInfo': return ok({ url: this.webhook });
      case 'getUpdates': {
        const offset = Number(params.offset ?? 0);
        const q = (this.queues.get(token) ?? []).filter((u) => Number(u.update_id) >= offset);
        this.queues.set(token, q);
        if (!q.length) await new Promise((r) => setTimeout(r, 5));
        return ok(q.slice(0, 100));
      }
      case 'sendMessage': {
        if (this.failNextSend.delete(token)) return res(400, { ok: false, error_code: 400, description: 'Bad Request: chat not found' });
        const text = String(params.text ?? '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        const call = this.calls[this.calls.length - 1];
        const late = [...this.slowSends].find(([k]) => text.includes(k))?.[1];
        if (late) await new Promise((r) => setTimeout(r, late));
        const result = { message_id: this.nextMessage++, chat: { id: params.chat_id }, text };
        call.result = result;
        this.delivered.push(text);
        return ok(result);
      }
      // A file lands as a message, as on Telegram (the phone ledger keeps its id); an album is one per item.
      case 'sendPhoto': case 'sendDocument': case 'sendVideo': {
        const call = this.calls[this.calls.length - 1];
        const result = { message_id: this.nextMessage++, chat: { id: params.chat_id } };
        call.result = result;
        return ok(result);
      }
      case 'sendMediaGroup': {
        const media = Array.isArray(params.media) ? params.media : typeof params.media === 'string' ? JSON.parse(params.media) as unknown[] : [];
        return ok(media.map(() => ({ message_id: this.nextMessage++, chat: { id: params.chat_id } })));
      }
      case 'getFile': return ok({ file_id: params.file_id, file_size: this.files.get(String(params.file_id))?.length ?? 1, file_path: String(params.file_id) });
      case 'getManagedBotToken': case 'replaceManagedBotToken': return ok({ token: `${params.user_id ?? params.bot_user_id}:NEWTOKENNEWTOKENNEWTOKENNEWTOKEN12` });
      default: return ok(true);
    }
  };
}

function ok(result: unknown) { return res(200, { ok: true, result }); }
function res(status: number, body: unknown) {
  return { ok: status === 200, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => null } };
}

/** A message's Telegram date: now, in whole seconds, stamped when it is sent, as Telegram does.
 *  A poller's start drain drops what was sent before its start (H10), so an update dated in the
 *  past (`date: 1`) and pushed right after a bind is lost whenever that drain runs late under
 *  load. Give an old date only to a message meant to be drained. */
export const sentAt = (): number => Math.floor(Date.now() / 1000);

/** A private message from `userId`. */
export function textUpdate(userId: number, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { message: { message_id: Math.floor(Math.random() * 1e6), date: sentAt(), chat: { id: userId, type: 'private' }, from: { id: userId, is_bot: false, username: 'owner' }, text, ...extra } };
}
