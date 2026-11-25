/**
 * The Bot API over fetch: JSON calls, multipart uploads, capped downloads. `fetch` is injectable
 * (tests use a fake Telegram).
 *
 * Fences that hold for EVERY outbound call, so no caller can forget them:
 * - text and captions pass `redactSecrets` (which also scrubs the hands-free login token);
 * - `sendMessage` / `editMessageText` carry `link_preview_options: {is_disabled: true}`;
 * - the token never appears in an error, a log line or a thrown message (the URL carries it);
 * - HTML Telegram refuses (400 "can't parse entities") is resent once as the plain text it shows.
 */
import * as net from 'node:net';
import { TG_DOWNLOAD_MAX_BYTES, TG_UPLOAD_MAX_BYTES, type TgUserRef } from './contract.js';
import { redactToken } from './config.js';
import { redactSecrets, telegramHtmlToPlain } from './format.js';
import { mp4VideoParams } from './mp4-info.js';

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
  headers?: { get(name: string): string | null };
  body?: unknown;
}>;

export class TelegramError extends Error {
  constructor(
    readonly method: string,
    /** HTTP-ish code: Telegram's `error_code`, or 0 for a network failure. */
    readonly code: number,
    description: string,
    readonly retryAfter?: number,
  ) {
    super(`telegram ${method}: ${code} ${description}`);
    this.name = 'TelegramError';
  }
}

export interface TgFile { file_id: string; file_unique_id?: string; file_size?: number; file_path?: string }
export interface TgSentMessage { message_id: number; date?: number; chat: { id: number } }
export interface TgWebhookInfo { url: string; pending_update_count?: number }
export interface TgMe extends TgUserRef { can_join_groups?: boolean; can_manage_bots?: boolean; [k: string]: unknown }

/** The `getManagedBotToken` parameter naming the created bot. Sources disagree (`user_id` vs
 *  `bot_user_id`); `scripts/telegram-managed-spike.mjs` settles it on a real bot (X1a). */
export const MANAGED_BOT_TOKEN_PARAM = 'user_id';

export interface UploadFile { name: string; data: Buffer; contentType?: string }

export interface TransportOptions {
  token: string;
  fetchImpl?: FetchLike;
  baseUrl?: string;
  /** Per request (not the long poll, which adds its own wait). */
  timeoutMs?: number;
}

const TEXT_FIELDS = ['text', 'caption'] as const;

/** Text fields redacted; link previews off on every text message. */
export function fenceOutbound(method: string, params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...params };
  for (const f of TEXT_FIELDS) if (typeof out[f] === 'string') out[f] = redactSecrets(out[f] as string);
  if (Array.isArray(out.media)) {
    out.media = (out.media as Record<string, unknown>[]).map((m) => (typeof m?.caption === 'string' ? { ...m, caption: redactSecrets(m.caption) } : m));
  }
  if (method === 'sendMessage' || method === 'editMessageText') {
    out.link_preview_options = { is_disabled: true };
    delete out.disable_web_page_preview;
  }
  return out;
}

/** Telegram refused the HTML itself (400 "can't parse entities", an unsupported or unclosed tag). */
export function isParseError(err: unknown): boolean {
  return err instanceof TelegramError && err.code === 400 && /parse entities|unsupported start tag|can't find end|unexpected end tag|unclosed/i.test(err.message);
}

/** The same call as plain text: `parse_mode` gone, every HTML text and caption turned into what
 *  it shows. Null when the call carried no HTML (nothing to fall back to). */
export function plainParams(params: Record<string, unknown>): Record<string, unknown> | null {
  let changed = false;
  const out: Record<string, unknown> = { ...params };
  if (out.parse_mode === 'HTML') {
    delete out.parse_mode;
    for (const f of TEXT_FIELDS) if (typeof out[f] === 'string') out[f] = telegramHtmlToPlain(out[f] as string);
    changed = true;
  }
  if (Array.isArray(out.media)) {
    out.media = (out.media as Record<string, unknown>[]).map((m) => {
      if (m?.parse_mode !== 'HTML') return m;
      changed = true;
      const { parse_mode: _p, ...rest } = m;
      return typeof rest.caption === 'string' ? { ...rest, caption: telegramHtmlToPlain(rest.caption) } : rest;
    });
  }
  return changed ? out : null;
}

/**
 * How long one connection attempt may take before Node gives up on that address (slow links).
 *
 * Node's fetch connects with happy eyeballs (`autoSelectFamily`, on since Node 20): every
 * address but the last gets `autoSelectFamilyAttemptTimeout`, 250 ms by default, and is then
 * CLOSED, not raced. api.telegram.org answers with an IPv6 and an IPv4 address; behind a VPN
 * that drops IPv6 and adds ~500 ms (a Brazil exit, a phone hotspot), the IPv4 attempt is cut at
 * 250 ms before its handshake ends, the IPv6 one never answers, and every poll fails with
 * UND_ERR_CONNECT_TIMEOUT (measured: 10.5 s fail at 250 ms, 2.6 s success at 5 s; owner's
 * report 2026-11-25). A few seconds keeps a slow address. The cost: an address that silently
 * drops (a black-holed IPv6) now holds a NEW connection up to this long before the next one is
 * tried; one that refuses still fails at once, and kept-alive connections are not affected.
 */
export const TG_CONNECT_ATTEMPT_MS = 5_000;

/** Raises the process's per-address connect attempt to `ms` (never lowers it). Process-wide:
 *  Node's fetch takes no per-request socket options without the undici package. */
export function widenConnectAttempts(ms: number = TG_CONNECT_ATTEMPT_MS): void {
  const n = net as unknown as { getDefaultAutoSelectFamilyAttemptTimeout?: () => number; setDefaultAutoSelectFamilyAttemptTimeout?: (v: number) => void };
  if (typeof n.getDefaultAutoSelectFamilyAttemptTimeout !== 'function' || typeof n.setDefaultAutoSelectFamilyAttemptTimeout !== 'function') return;
  try { if (n.getDefaultAutoSelectFamilyAttemptTimeout() < ms) n.setDefaultAutoSelectFamilyAttemptTimeout(ms); } catch { /* an older Node: its default is fine */ }
}

export class TelegramTransport {
  private readonly token: string;
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(opts: TransportOptions) {
    this.token = opts.token;
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.baseUrl = (opts.baseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    widenConnectAttempts();
  }

  /** The bot id is the token's prefix: known without a request. */
  get botId(): number { return Number(this.token.split(':')[0]); }

  /** chat id → the newest message id this bot posted there (any `send*`: text, voice, picture,
   *  album). What sits below a question card (asks.ts: a card buried under later messages comes
   *  back to the bottom). Memory only. */
  private readonly lastSent = new Map<number, number>();

  /** The newest message id this bot posted in `chatId` since it started, or 0. */
  lastSentMessageId(chatId: number): number { return this.lastSent.get(chatId) ?? 0; }

  private noteSent(method: string, params: Record<string, unknown>, result: unknown): void {
    if (!method.startsWith('send')) return;
    const chat = Number(params.chat_id);
    if (!Number.isSafeInteger(chat)) return;
    const ids = (Array.isArray(result) ? result : [result]).map((m) => Number((m as { message_id?: unknown } | null)?.message_id)).filter((n) => Number.isSafeInteger(n) && n > 0);
    if (!ids.length) return;
    const top = Math.max(...ids);
    if (top > (this.lastSent.get(chat) ?? 0)) this.lastSent.set(chat, top);
  }

  private url(method: string): string { return `${this.baseUrl}/bot${this.token}/${method}`; }

  private sanitize(text: string): string { return redactToken(text, this.token); }

  private async request(method: string, init: { body: unknown; headers?: Record<string, string> }, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<unknown> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? this.timeoutMs);
    const onAbort = (): void => ctl.abort();
    opts.signal?.addEventListener('abort', onAbort);
    let res;
    try {
      res = await this.fetchImpl(this.url(method), { method: 'POST', headers: init.headers, body: init.body, signal: ctl.signal });
    } catch (err) {
      throw new TelegramError(method, 0, this.sanitize(ctl.signal.aborted ? 'aborted' : (err as Error)?.message ?? 'network error'));
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
    let body: unknown;
    try { body = await res.json(); } catch { throw new TelegramError(method, res.status, 'bad response'); }
    const b = body as { ok?: boolean; result?: unknown; error_code?: number; description?: string; parameters?: { retry_after?: number } };
    if (!res.ok || b.ok !== true) {
      throw new TelegramError(method, b.error_code ?? res.status, this.sanitize(String(b.description ?? 'error')).slice(0, 300), b.parameters?.retry_after);
    }
    return b.result;
  }

  /** One JSON call; every outbound fence applied. */
  async call<T = unknown>(method: string, params: Record<string, unknown> = {}, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    const send = async (p: Record<string, unknown>): Promise<T> => {
      const r = await this.request(method, { body: JSON.stringify(fenceOutbound(method, p)), headers: { 'content-type': 'application/json' } }, opts) as T;
      this.noteSent(method, p, r);
      return r;
    };
    try {
      return await send(params);
    } catch (err) {
      // A message is never lost to formatting: refused HTML goes again as the plain text it shows.
      const plain = isParseError(err) ? plainParams(params) : null;
      if (!plain) throw err;
      return send(plain);
    }
  }

  /** One multipart call: `files` are attached under their field names (≤ the one send limit, 49 MB, in total). */
  async upload<T = unknown>(method: string, params: Record<string, unknown>, files: Record<string, UploadFile>): Promise<T> {
    let total = 0;
    for (const f of Object.values(files)) total += f.data.length;
    if (total > TG_UPLOAD_MAX_BYTES) throw new TelegramError(method, 413, 'file too large');
    const send = async (p: Record<string, unknown>): Promise<T> => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fenceOutbound(method, p))) {
        if (v === undefined) continue;
        form.append(k, typeof v === 'string' ? v : JSON.stringify(v));
      }
      for (const [field, f] of Object.entries(files)) {
        form.append(field, new Blob([new Uint8Array(f.data)], { type: f.contentType ?? 'application/octet-stream' }), f.name);
      }
      const r = await this.request(method, { body: form }, { timeoutMs: Math.max(this.timeoutMs, 60_000) }) as T;
      this.noteSent(method, p, r);
      return r;
    };
    try {
      return await send(params);
    } catch (err) {
      const plain = isParseError(err) ? plainParams(params) : null;
      if (!plain) throw err;
      return send(plain);
    }
  }

  // ── Methods ──

  getMe(): Promise<TgMe> { return this.call('getMe'); }
  getWebhookInfo(): Promise<TgWebhookInfo> { return this.call('getWebhookInfo'); }

  getUpdates(params: { offset?: number; timeout?: number; allowed_updates?: readonly string[] }, signal?: AbortSignal): Promise<unknown[]> {
    const wait = (params.timeout ?? 0) * 1000;
    return this.call<unknown[]>('getUpdates', { ...params }, { signal, timeoutMs: wait + this.timeoutMs });
  }

  sendMessage(chatId: number, html: string, extra: Record<string, unknown> = {}): Promise<TgSentMessage> {
    return this.call('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', ...extra });
  }
  editMessageText(chatId: number, messageId: number, html: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    return this.call('editMessageText', { chat_id: chatId, message_id: messageId, text: html, parse_mode: 'HTML', ...extra });
  }
  sendChatAction(chatId: number, action: 'typing' | 'upload_photo' | 'upload_document' | 'record_voice' = 'typing'): Promise<unknown> {
    return this.call('sendChatAction', { chat_id: chatId, action });
  }
  /** A message's buttons replaced; `null` removes them. */
  editMessageReplyMarkup(chatId: number, messageId: number, keyboard: unknown[][] | null): Promise<unknown> {
    return this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) });
  }
  answerCallbackQuery(id: string, text?: string): Promise<unknown> {
    return this.call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) });
  }
  setMyCommands(commands: readonly { command: string; description: string }[]): Promise<unknown> {
    return this.call('setMyCommands', { commands });
  }
  sendPhoto(chatId: number, file: UploadFile, caption?: string): Promise<TgSentMessage> {
    return this.upload('sendPhoto', { chat_id: chatId, ...(caption ? { caption, parse_mode: 'HTML' } : {}) }, { photo: file });
  }
  /** A voice bubble: OGG/Opus only (another container arrives as a file). */
  sendVoice(chatId: number, file: UploadFile, extra: { caption?: string; duration?: number; replyTo?: number } = {}): Promise<TgSentMessage> {
    return this.upload('sendVoice', {
      chat_id: chatId,
      ...(extra.caption ? { caption: extra.caption, parse_mode: 'HTML' } : {}),
      ...(extra.duration ? { duration: extra.duration } : {}),
      ...(extra.replyTo ? { reply_parameters: { message_id: extra.replyTo, allow_sending_without_reply: true } } : {}),
    }, { voice: file });
  }
  sendDocument(chatId: number, file: UploadFile, caption?: string): Promise<TgSentMessage> {
    return this.upload('sendDocument', { chat_id: chatId, ...(caption ? { caption, parse_mode: 'HTML' } : {}) }, { document: file });
  }
  sendVideo(chatId: number, file: UploadFile, caption?: string): Promise<TgSentMessage> {
    return this.upload('sendVideo', { chat_id: chatId, ...mp4VideoParams(file.data), ...(caption ? { caption, parse_mode: 'HTML' } : {}) }, { video: file });
  }
  sendSticker(chatId: number, file: UploadFile): Promise<TgSentMessage> {
    return this.upload('sendSticker', { chat_id: chatId }, { sticker: file });
  }
  getFile(fileId: string): Promise<TgFile> { return this.call('getFile', { file_id: fileId }); }

  /** A file's bytes, refused past `cap` (20 MB: what a bot may download) before AND while reading. */
  async download(file: TgFile, cap: number = TG_DOWNLOAD_MAX_BYTES): Promise<Buffer> {
    if (typeof file.file_size === 'number' && file.file_size > cap) throw new TelegramError('download', 413, 'file too large');
    if (!file.file_path || !/^[A-Za-z0-9_./-]+$/.test(file.file_path) || file.file_path.includes('..')) {
      throw new TelegramError('download', 400, 'no file path');
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 120_000);
    // The timer covers the headers AND the body: a stalled body must time out, not hang.
    try {
      let res;
      try {
        res = await this.fetchImpl(`${this.baseUrl}/file/bot${this.token}/${file.file_path}`, { method: 'GET', signal: ctl.signal });
      } catch (err) {
        throw new TelegramError('download', 0, this.sanitize(ctl.signal.aborted ? 'timed out' : (err as Error)?.message ?? 'network error'));
      }
      if (!res.ok) throw new TelegramError('download', res.status, 'download failed');
      const declared = Number(res.headers?.get('content-length') ?? NaN);
      if (Number.isFinite(declared) && declared > cap) throw new TelegramError('download', 413, 'file too large');
      let buf: Buffer;
      try {
        buf = Buffer.from(await res.arrayBuffer());
      } catch (err) {
        throw new TelegramError('download', 0, this.sanitize(ctl.signal.aborted ? 'timed out' : (err as Error)?.message ?? 'network error'));
      }
      if (buf.length > cap) throw new TelegramError('download', 413, 'file too large');
      return buf;
    } finally {
      clearTimeout(timer);
    }
  }

  // ── Managed bots (X1, X6, Z4) ──

  /** The created bot's token (the manager's call). The result is a token: never logged. */
  async getManagedBotToken(botUserId: number, param: string = MANAGED_BOT_TOKEN_PARAM): Promise<string> {
    const r = await this.call<unknown>('getManagedBotToken', { [param]: botUserId });
    const token = typeof r === 'string' ? r : (r as { token?: unknown })?.token;
    if (typeof token !== 'string') throw new TelegramError('getManagedBotToken', 500, 'no token in result');
    return token;
  }

  /** Revokes the created bot's token and returns the new one (Kaldır discards it, X6). */
  async replaceManagedBotToken(botUserId: number, param: string = MANAGED_BOT_TOKEN_PARAM): Promise<string> {
    const r = await this.call<unknown>('replaceManagedBotToken', { [param]: botUserId });
    const token = typeof r === 'string' ? r : (r as { token?: unknown })?.token;
    if (typeof token !== 'string') throw new TelegramError('replaceManagedBotToken', 500, 'no token in result');
    return token;
  }
}
