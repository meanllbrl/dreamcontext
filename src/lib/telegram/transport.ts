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
import { both } from './both.js';
import type { RoomLang } from './room-lines.js';
import * as net from 'node:net';
import { TG_DOWNLOAD_MAX_BYTES, TG_UPLOAD_MAX_BYTES, type TgUserRef } from './contract.js';
import { redactToken } from './config.js';
import { redactSecrets, telegramHtmlToPlain } from './format.js';
import { mp4VideoParams } from './mp4-info.js';
import { fileKeyOf, type PhoneLedger } from './phone-ledger.js';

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

/** `same`: what the file was made from when its bytes vary per print (a page printed to PDF
 *  stamps its date): equal `same` = the same file for the phone ledger. Never sent to Telegram. */
export interface UploadFile { name: string; data: Buffer; contentType?: string; same?: string }

/** The uploads that put a file in the chat: each goes through the phone ledger (`uploadOnce`). */
const FILE_METHODS: ReadonlySet<string> = new Set(['sendPhoto', 'sendDocument', 'sendVideo', 'sendMediaGroup']);
/** A file asked for again this soon is the same send (a retry after a network error, a second
 *  door of one turn): nothing goes. Later, one short line answering the old message points at it. */
export const FILE_QUIET_MS = 10 * 60 * 1000;
const SINGLE: Record<string, { method: string; field: string }> = { photo: { method: 'sendPhoto', field: 'photo' }, video: { method: 'sendVideo', field: 'video' }, document: { method: 'sendDocument', field: 'document' } };

export interface TransportOptions {
  token: string;
  fetchImpl?: FetchLike;
  baseUrl?: string;
  /** Per request (not the long poll, which adds its own wait). */
  timeoutMs?: number;
}

const TEXT_FIELDS = ['text', 'caption'] as const;

/** What answers a file already in the chat (`pointAt`). */
const ABOVE = both({
  tr: { named: (name: string) => `↑ Yukarıda: ${name}`, files: (n: number) => (n > 1 ? `↑ Bu ${n} dosya yukarıda.` : '↑ Bu dosya yukarıda.') },
  en: { named: (name: string) => `↑ Above: ${name}`, files: (n: number) => (n > 1 ? `↑ These ${n} files are above.` : '↑ This file is above.') },
});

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

  /** The language of the bot's owner; the hub sets it (`activate`). */
  lang: () => RoomLang = () => 'en';

  constructor(opts: TransportOptions) {
    this.token = opts.token;
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.baseUrl = (opts.baseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    widenConnectAttempts();
  }

  /** The bot's phone ledger (phone-ledger.ts): every file upload reads it first, every send
   *  writes its message ids to it. Null = no ledger (a pairing bot, a test): files go as asked. */
  ledger: PhoneLedger | null = null;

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
    this.ledger?.noteSent(chat, ids);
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

  /** One multipart call: `files` are attached under their field names (≤ the one send limit, 49 MB, in total). A file
   *  upload (photo, document, video, album) without buttons goes through the phone ledger: a file
   *  already in the chat is not uploaded again (`uploadOnce`). */
  async upload<T = unknown>(method: string, params: Record<string, unknown>, files: Record<string, UploadFile>): Promise<T> {
    if (this.ledger && FILE_METHODS.has(method) && params.reply_markup === undefined && Number.isSafeInteger(Number(params.chat_id))) {
      return method === 'sendMediaGroup' ? this.albumOnce<T>(params, files) : this.uploadOnce<T>(method, params, files);
    }
    return this.uploadRaw<T>(method, params, files);
  }

  /**
   * One file, once in the chat (owner 2026-11-25: "fotoğraflar tekrar düşüyor"). The same file
   * (`fileKeyOf`) already there: inside {@link FILE_QUIET_MS} nothing goes and the old message is
   * the result (`reused`); later one silent line answers the old message ("↑ Yukarıda"), and only
   * when Telegram no longer has it is the file uploaded again. A second door uploading the same
   * file at the same moment waits for the first.
   */
  private async uploadOnce<T>(method: string, params: Record<string, unknown>, files: Record<string, UploadFile>): Promise<T> {
    const l = this.ledger!;
    const chat = Number(params.chat_id);
    // A document's thumbnail (`thumb`, rich-asks D8b) rides along: the file is the document.
    const entries = Object.entries(files).filter(([k]) => k !== 'thumb').map(([, f]) => f);
    if (entries.length !== 1) return this.uploadRaw<T>(method, params, files);
    const key = fileKeyOf(entries[0]);
    const flight = `${chat}\0${key}`;
    const before = l.inflight.get(flight);
    if (before) await before.catch(() => {});
    const had = l.file(chat, key);
    if (had) {
      const reused = { message_id: had.messageId, chat: { id: chat }, reused: true } as unknown as T;
      if (l.now() - had.at < FILE_QUIET_MS) return reused;
      if (await this.pointAt(chat, had.messageId, typeof params.caption === 'string' ? params.caption : '', 1)) return reused;
      l.forgetFile(chat, key);
    }
    const p = this.uploadRaw<T>(method, params, files);
    l.inflight.set(flight, p);
    try {
      const r = await p;
      const id = Number((r as { message_id?: unknown } | null)?.message_id);
      if (Number.isSafeInteger(id) && id > 0) l.noteFile(chat, key, id);
      return r;
    } finally {
      if (l.inflight.get(flight) === p) l.inflight.delete(flight);
    }
  }

  /** An album, each of its files once in the chat: the ones already there are left out (a later
   *  ask points at them with one line), the rest go as an album, or alone when one is left. The
   *  result lists a message per item, in order (a reused one is its old message). */
  private async albumOnce<T>(params: Record<string, unknown>, files: Record<string, UploadFile>): Promise<T> {
    const l = this.ledger!;
    const chat = Number(params.chat_id);
    const media = Array.isArray(params.media) ? (params.media as Record<string, unknown>[]) : [];
    const rows = media.map((m) => {
      const name = typeof m?.media === 'string' ? m.media.replace(/^attach:\/\//, '') : '';
      const f = files[name];
      return { m, name, f, key: f ? fileKeyOf(f) : null };
    });
    if (rows.some((r) => !r.f || !r.key)) return this.uploadRaw<T>('sendMediaGroup', params, files);
    for (const r of rows) { const b = l.inflight.get(`${chat}\0${r.key}`); if (b) await b.catch(() => {}); }
    const had = rows.map((r) => l.file(chat, r.key!));
    const now = l.now();
    const loud = rows.map((_, i) => i).filter((i) => had[i] && now - had[i]!.at >= FILE_QUIET_MS);
    if (loud.length && !(await this.pointAt(chat, had[loud[0]]!.messageId, '', loud.length))) {
      for (const i of loud) { l.forgetFile(chat, rows[i].key!); had[i] = null; }
    }
    const fresh = rows.map((_, i) => i).filter((i) => !had[i]);
    const out: { message_id: number; chat: { id: number }; reused?: true }[] = rows.map((_, i) => ({ message_id: had[i]?.messageId ?? 0, chat: { id: chat }, ...(had[i] ? { reused: true as const } : {}) }));
    if (!fresh.length) return out as unknown as T;
    const { media: _m, ...rest } = params;
    let p: Promise<unknown>;
    if (fresh.length === 1) {
      const r = rows[fresh[0]];
      const one = SINGLE[String(r.m.type)] ?? SINGLE.document;
      const { type: _t, media: _x, ...itemParams } = r.m;
      p = this.uploadRaw(one.method, { ...rest, ...itemParams }, { [one.field]: r.f! }).then((x) => [x]);
    } else {
      const sub: Record<string, UploadFile> = {};
      for (const i of fresh) sub[rows[i].name] = rows[i].f!;
      p = this.uploadRaw('sendMediaGroup', { ...rest, media: fresh.map((i) => rows[i].m) }, sub);
    }
    for (const i of fresh) l.inflight.set(`${chat}\0${rows[i].key}`, p);
    try {
      const sent = await p;
      const list = Array.isArray(sent) ? sent : [sent];
      fresh.forEach((i, j) => {
        const id = Number((list[j] as { message_id?: unknown } | undefined)?.message_id);
        if (Number.isSafeInteger(id) && id > 0) { out[i] = { message_id: id, chat: { id: chat } }; l.noteFile(chat, rows[i].key!, id); }
      });
      return out as unknown as T;
    } finally {
      for (const i of fresh) if (l.inflight.get(`${chat}\0${rows[i].key}`) === p) l.inflight.delete(`${chat}\0${rows[i].key}`);
    }
  }

  /** One silent line answering a file's old message, so a file asked for again is found where it
   *  is. False ONLY when Telegram no longer has that message (then the file goes again); any
   *  other failure (network, flood limit) is true: the file is in the chat, never uploaded twice. */
  private async pointAt(chat: number, messageId: number, captionHtml: string, n: number): Promise<boolean> {
    const name = captionHtml && captionHtml.length <= 200 && !captionHtml.includes('\n') ? captionHtml : '';
    const W = ABOVE[this.lang()];
    const html = name ? W.named(name) : W.files(n);
    return this.call('sendMessage', {
      chat_id: chat, text: html, parse_mode: 'HTML', disable_notification: true,
      reply_parameters: { message_id: messageId, allow_sending_without_reply: false },
    }).then(() => true, (err) => !(err instanceof TelegramError && err.code === 400 && /message to be replied not found|replied message not found|message not found|MESSAGE_ID_INVALID/i.test(err.message)));
  }

  private async uploadRaw<T = unknown>(method: string, params: Record<string, unknown>, files: Record<string, UploadFile>): Promise<T> {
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
  /** One emoji reaction by the bot on a message (replaces the bot's earlier one there). */
  setMessageReaction(chatId: number, messageId: number, emoji: string): Promise<unknown> {
    return this.call('setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji }] });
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
