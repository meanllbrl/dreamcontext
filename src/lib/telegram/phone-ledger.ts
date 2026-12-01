/**
 * The phone ledger ("Telefon defteri", owner 2026-11-25: "telegramda hala fotoğraflar tekrar
 * düşüyor"): ONE lasting record, per bot and chat, of what the bot put in the chat.
 *
 * Why: nine send paths each kept their own memory of what went (a turn's file claims, a notice's
 * day, a prompt's request id), all in memory and most for one turn only. A retry after a network
 * error, a second door, a restart: each forgot, and the same picture went again.
 *
 * What it holds, per chat (`defter.json` in the binding's folder, machine-local like every
 * Telegram file, read and written through the Telegram store's symlink-refusing helpers):
 *  - `files`: a file's content key (sha256 of what it was made from, else its bytes) → the message
 *    that carries it. The transport reads it before every upload (transport.ts `uploadOnce`): a
 *    file already in the chat is never uploaded again.
 *  - `units`: a unit (a question, a job's status) → its messages, so a reply to any of them finds
 *    its unit after a restart (`unitOfMessage`).
 *  - `once`: a line that goes at most once in a window (a notice: once a day), with when it went.
 *  - `last`: the newest message id the bot posted.
 * Entries older than {@link KEEP_MS} are dropped on write; each map is capped by age, oldest first.
 *
 * Claims (`claim`/`unclaim`) are the in-flight half: a key taken while its send is on its way, so
 * two doors racing send once. They live in memory on purpose: a Telegram button lives only as
 * long as the server process, so a prompt must go again after a restart.
 */
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readTelegramJson, writeTelegramJson } from './config.js';

/** How long the ledger remembers a file, a unit or a once-line. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** A map holds at most this many entries per chat (the oldest go first). */
export const MAX_ENTRIES = 1000;
export const LEDGER_FILE = 'defter.json';

export type UnitKind = 'question' | 'status' | 'prompt' | 'answer';

interface FileEntry { m: number; at: number }
/** A unit's messages, and for a job's status the event lines folded into it (`n`), so a restart
 *  does not forget them. */
interface UnitEntry { kind: UnitKind; m: number[]; at: number; n?: string[] }
interface ChatBook {
  last: number;
  files: Record<string, FileEntry>;
  units: Record<string, UnitEntry>;
  once: Record<string, number>;
}
interface LedgerFile { v: 1; chats: Record<string, ChatBook> }

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const KINDS: ReadonlySet<string> = new Set(['question', 'status', 'prompt', 'answer']);

function emptyBook(): ChatBook { return { last: 0, files: {}, units: {}, once: {} }; }

/** One chat's book as written, every entry checked (a hand-edited one is dropped, never trusted). */
function bookOf(v: unknown): ChatBook {
  const b = emptyBook();
  if (!isObj(v)) return b;
  if (isId(v.last)) b.last = v.last;
  if (isObj(v.files)) for (const [k, e] of Object.entries(v.files)) if (isObj(e) && isId(e.m) && typeof e.at === 'number') b.files[k] = { m: e.m, at: e.at };
  if (isObj(v.units)) {
    for (const [k, e] of Object.entries(v.units)) {
      if (!isObj(e) || typeof e.kind !== 'string' || !KINDS.has(e.kind) || !Array.isArray(e.m) || typeof e.at !== 'number') continue;
      const m = e.m.filter(isId);
      if (!m.length) continue;
      const u: UnitEntry = { kind: e.kind as UnitKind, m, at: e.at };
      if (Array.isArray(e.n)) { const n = e.n.filter((x): x is string => typeof x === 'string'); if (n.length) u.n = n; }
      b.units[k] = u;
    }
  }
  if (isObj(v.once)) for (const [k, at] of Object.entries(v.once)) if (typeof at === 'number') b.once[k] = at;
  return b;
}

/** Keeps the newest `MAX_ENTRIES` entries younger than `KEEP_MS`. */
function pruned<T>(map: Record<string, T>, atOf: (t: T) => number, now: number): Record<string, T> {
  const live = Object.entries(map).filter(([, t]) => now - atOf(t) < KEEP_MS);
  live.sort((a, b) => atOf(b[1]) - atOf(a[1]));
  return Object.fromEntries(live.slice(0, MAX_ENTRIES));
}

/** What an uploaded file is, for "already in the chat": its `same` (what it was made from, when
 *  its bytes vary per print) else its bytes. */
export function fileKeyOf(f: { data: Buffer; same?: string }): string {
  return createHash('sha256').update(f.same !== undefined ? `same\0${f.same}` : f.data).digest('hex').slice(0, 32);
}

export class PhoneLedger {
  private book: LedgerFile | null = null;
  private readonly claims = new Set<string>();
  /** `${chat}\0${fileKey}` → the upload carrying it right now (a second door waits for it). */
  readonly inflight = new Map<string, Promise<unknown>>();

  constructor(readonly path: string | null, private readonly home: string = homedir(), readonly now: () => number = Date.now) {}

  /** The ledger of one binding folder (a fresh object per call: the hub keeps one per binding). */
  static forDir(dir: string, home: string = homedir(), now: () => number = Date.now): PhoneLedger {
    return new PhoneLedger(join(dir, LEDGER_FILE), home, now);
  }

  /** A ledger that writes nothing (tests, a pairing bot). */
  static memory(now: () => number = Date.now): PhoneLedger { return new PhoneLedger(null, homedir(), now); }

  private load(): LedgerFile {
    if (this.book) return this.book;
    const out: LedgerFile = { v: 1, chats: {} };
    if (this.path) {
      const r = readTelegramJson(this.path, this.home);
      const chats = r.ok && isObj(r.value) && isObj((r.value as { chats?: unknown }).chats) ? (r.value as { chats: Record<string, unknown> }).chats : {};
      for (const [chat, b] of Object.entries(chats)) if (/^-?\d+$/.test(chat)) out.chats[chat] = bookOf(b);
    }
    this.book = out;
    return out;
  }

  private chat(chatId: number): ChatBook {
    const all = this.load();
    const k = String(chatId);
    return (all.chats[k] ??= emptyBook());
  }

  private save(): void {
    const all = this.load();
    const now = this.now();
    for (const b of Object.values(all.chats)) {
      b.files = pruned(b.files, (e) => e.at, now);
      b.units = pruned(b.units, (e) => e.at, now);
      b.once = pruned(b.once, (at) => at, now);
    }
    if (!this.path) return;
    // Best-effort: a ledger that cannot be written still answers from memory for this run.
    try { writeTelegramJson(this.path, all, this.home); } catch { /* kept in memory */ }
  }

  // ── Messages ──

  /** Message ids the bot just posted in this chat. */
  noteSent(chatId: number, ids: readonly number[]): void {
    const top = Math.max(0, ...ids.filter(isId));
    if (!top) return;
    const b = this.chat(chatId);
    if (top <= b.last) return;
    b.last = top;
    // `last` alone changes on every send: written with the next file or unit, never by itself.
  }

  lastSent(chatId: number): number { return this.chat(chatId).last; }

  // ── Files ──

  /** The message that already carries this file in the chat (inside `KEEP_MS`), or null. */
  file(chatId: number, key: string): { messageId: number; at: number } | null {
    const e = this.chat(chatId).files[key];
    return e && this.now() - e.at < KEEP_MS ? { messageId: e.m, at: e.at } : null;
  }

  noteFile(chatId: number, key: string, messageId: number): void {
    if (!isId(messageId)) return;
    this.chat(chatId).files[key] = { m: messageId, at: this.now() };
    this.save();
  }

  /** A file's message is gone (Telegram refused a reply to it): it may be uploaded again. */
  forgetFile(chatId: number, key: string): void {
    const b = this.chat(chatId);
    if (!b.files[key]) return;
    delete b.files[key];
    this.save();
  }

  // ── Units ──

  /** A unit's messages: added to what it had (a question's album, then its message). */
  noteUnit(chatId: number, unit: string, kind: UnitKind, messageIds: readonly number[]): void {
    const ids = messageIds.filter(isId);
    if (!ids.length) return;
    const b = this.chat(chatId);
    const had = b.units[unit];
    const same = had?.kind === kind ? had : undefined;
    b.units[unit] = { kind, m: [...new Set([...(same?.m ?? []), ...ids])], at: this.now(), ...(same?.n ? { n: same.n } : {}) };
    this.save();
  }

  /** A unit's own state (a job's status: its folded event lines). */
  unitState(chatId: number, unit: string): { notes: string[] } | null {
    const e = this.chat(chatId).units[unit];
    return e ? { notes: [...(e.n ?? [])] } : null;
  }

  /** Writes a unit's own state; a unit with no messages yet has none. */
  setUnitState(chatId: number, unit: string, s: { notes: readonly string[] }): void {
    const e = this.chat(chatId).units[unit];
    if (!e) return;
    const n = s.notes.filter((x) => typeof x === 'string');
    if (n.length) e.n = [...n]; else delete e.n;
    this.save();
  }

  unit(chatId: number, unit: string): { kind: UnitKind; messageIds: number[] } | null {
    const e = this.chat(chatId).units[unit];
    return e ? { kind: e.kind, messageIds: [...e.m] } : null;
  }

  dropUnit(chatId: number, unit: string): void {
    const b = this.chat(chatId);
    if (!b.units[unit]) return;
    delete b.units[unit];
    this.save();
  }

  /** The unit a message belongs to (a reply to an old message finds its question), newest first. */
  unitOfMessage(chatId: number, messageId: number, kind?: UnitKind): string | null {
    if (!isId(messageId)) return null;
    let best: { unit: string; at: number } | null = null;
    for (const [unit, e] of Object.entries(this.chat(chatId).units)) {
      if (kind && e.kind !== kind) continue;
      if (e.m.includes(messageId) && (!best || e.at > best.at)) best = { unit, at: e.at };
    }
    return best?.unit ?? null;
  }

  // ── Once-lines ──

  /** Takes this line for the window: true = it may go now (and is marked as gone). A send that
   *  then fails gives it back (`unOnce`). */
  once(chatId: number, key: string, windowMs: number): boolean {
    const b = this.chat(chatId);
    const at = b.once[key];
    if (at !== undefined && this.now() - at < windowMs) return false;
    b.once[key] = this.now();
    this.save();
    return true;
  }

  unOnce(chatId: number, key: string): void {
    const b = this.chat(chatId);
    if (b.once[key] === undefined) return;
    delete b.once[key];
    this.save();
  }

  // ── In-flight claims (memory: they die with the process, as its buttons do) ──

  claim(chatId: number, key: string): boolean {
    const k = `${chatId}\0${key}`;
    if (this.claims.has(k)) return false;
    this.claims.add(k);
    if (this.claims.size > 2000) this.claims.delete(this.claims.values().next().value as string);
    return true;
  }

  unclaim(chatId: number, key: string): void { this.claims.delete(`${chatId}\0${key}`); }
}
