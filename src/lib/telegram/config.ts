/**
 * Where a Telegram binding lives, and how it is read and written safely.
 *
 *   ~/.dreamcontext/telegram/<scope>/<target>/   0700
 *     bot.json      0600  BotBinding (the token; hub-written; bindingHash)
 *     poll.json     0600  PollState (offset, rings, journal: no message text)
 *     turns.json    0600  TurnsFile (refs that route back: no message text)
 *     forward.json  0600  ForwardFile (routines whose results the member bot sends)
 *   ~/.dreamcontext/telegram/manager/bot.json      the device-level manager (X2)
 *   ~/.dreamcontext/telegram/managed-history.json  adoption rows (AA2)
 *
 * `<scope>` = sha256(realpath contextRoot)[:16] for a project, `global` for a global member.
 * Never in a project or the brain. Every read refuses a symlink anywhere from the telegram
 * folder down to the file, a hardlinked file, and anything whose realpath leaves the folder
 * (lstat + realpath containment). Writes are atomic (exclusive temp + rename) at 0600 in 0700
 * folders. A bot.json whose bindingHash does not match was not written by the hub: the caller
 * disables the binding (`readBinding` → `tamper`). Named residual: a same-user process can read
 * the token, as with every 0600 secret on the machine.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import {
  POLL_RING_SIZE, TELEGRAM_MANAGER_DIR, TELEGRAM_SCOPE_RE, TELEGRAM_TARGET_RE, TELEGRAM_TOKEN_RE,
  type BotBinding, type BoundGroup, type ForwardFile, type JournalEntry, JOURNAL_MSG_MAX_CHARS, type ManagedHistoryFile, type ManagedHistoryRow,
  type PollState, type TelegramScope, type TelegramTarget, type TurnsFile,
} from './contract.js';
import { keyPath, realPath } from '../real-path.js';
import type { RoomLang } from './room-lines.js';
import { readJob, type RoomJob } from '../access/job.js';
import { failedCheck, isGrantId, isMessageDomain, readCheck, readYes, type Check, type GrantId, type MessageDomain, type Yes } from '../access/domains.js';

export type ConfigFile = 'bot.json' | 'poll.json' | 'turns.json' | 'forward.json';

/** `~/.dreamcontext/telegram`. */
export function telegramBase(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'telegram');
}

/** The scope of a project: sha256 of its context root's realpath, first 16 hex. */
export function scopeOfContextRoot(contextRoot: string): TelegramScope {
  let real = contextRoot;
  try { real = keyPath(contextRoot); } catch { /* not there yet: the literal path */ }
  return createHash('sha256').update(real).digest('hex').slice(0, 16);
}

export function isValidScope(scope: string): boolean {
  return TELEGRAM_SCOPE_RE.test(scope);
}
export function isValidTarget(target: string): boolean {
  return TELEGRAM_TARGET_RE.test(target) && target !== TELEGRAM_MANAGER_DIR;
}
export function isValidToken(token: unknown): token is string {
  return typeof token === 'string' && TELEGRAM_TOKEN_RE.test(token);
}

/** The folder of one binding; throws on a scope or target that could climb or collide. */
export function bindingDir(scope: TelegramScope, target: TelegramTarget, home: string = homedir()): string {
  if (!isValidScope(scope)) throw new Error('invalid telegram scope');
  if (!isValidTarget(target)) throw new Error('invalid telegram target');
  return join(telegramBase(home), scope, target);
}
export function managerDir(home: string = homedir()): string {
  return join(telegramBase(home), TELEGRAM_MANAGER_DIR);
}

// ─── Redaction ──────────────────────────────────────────────────────────────

/** A token anywhere in a string (a `bot<token>/` URL segment included). */
const TOKEN_ANYWHERE = /\d{5,}:[A-Za-z0-9_-]{30,}/g;

/** Removes every token-shaped substring (and the exact `token`, if given). For logs and errors:
 *  a Bot API URL carries the token in its path. */
export function redactToken(text: string, token?: string): string {
  let out = String(text);
  if (token) out = out.split(token).join('<token>');
  return out.replace(TOKEN_ANYWHERE, '<token>');
}

// ─── Safe read / atomic write ───────────────────────────────────────────────

export type ReadRefusal = 'absent' | 'symlink' | 'not_file' | 'hardlink' | 'outside' | 'invalid';

/** Every path component from the telegram base down to `file`, each lstat'ed: none may be a
 *  symlink, every folder a folder. */
function checkChain(base: string, file: string): ReadRefusal | null {
  if (!(file === base || file.startsWith(base + sep))) return 'outside';
  const parts = file.slice(base.length).split(sep).filter(Boolean);
  let cur = base;
  const chain = [base, ...parts.map((p) => (cur = join(cur, p)))];
  for (let i = 0; i < chain.length; i++) {
    let st;
    try { st = lstatSync(chain[i]); } catch { return 'absent'; }
    if (st.isSymbolicLink()) return 'symlink';
    const last = i === chain.length - 1;
    if (!last && !st.isDirectory()) return 'not_file';
    if (last && !st.isFile()) return 'not_file';
    if (last && st.nlink > 1) return 'hardlink';
  }
  try {
    const realBase = realPath(base);
    const real = realPath(file);
    if (!real.startsWith(realBase + sep)) return 'outside';
  } catch { return 'absent'; }
  return null;
}

/** Reads a JSON file under the telegram folder, refusing symlinks, hardlinks and escapes. The
 *  file is opened O_NOFOLLOW and its fstat must be the file checked. */
export function readTelegramJson(file: string, home: string = homedir()): { ok: true; value: unknown } | { ok: false; reason: ReadRefusal } {
  return readJsonUnder(telegramBase(home), file);
}

/** {@link readTelegramJson} under another `~/.dreamcontext/<folder>` base (the access store, the
 *  Slack app): the same refusals (symlink, hardlink, escape), the same O_NOFOLLOW open. */
export function readJsonUnder(base: string, file: string): { ok: true; value: unknown } | { ok: false; reason: ReadRefusal } {
  const refused = checkChain(base, file);
  if (refused) return { ok: false, reason: refused };
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return { ok: false, reason: 'symlink' }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink > 1) return { ok: false, reason: 'hardlink' };
    const raw = readFileSync(fd, 'utf-8');
    try { return { ok: true, value: JSON.parse(raw) }; } catch { return { ok: false, reason: 'invalid' }; }
  } finally {
    closeSync(fd);
  }
}

/** Creates (or tightens) every folder from the base down to `dir` at 0700, refusing a symlink. */
function ensureDir(dir: string, home: string, base: string = telegramBase(home)): void {
  const dreamcontext = join(home, '.dreamcontext');
  mkdirSync(dreamcontext, { recursive: true });
  if (!(dir === base || dir.startsWith(base + sep))) throw new Error('telegram path outside its folder');
  let cur = base;
  const parts = dir.slice(base.length).split(sep).filter(Boolean);
  for (const p of [null, ...parts]) {
    if (p) cur = join(cur, p);
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('telegram folder is not a plain folder');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      mkdirSync(cur, { mode: 0o700 });
    }
    chmodSync(cur, 0o700);
  }
}

/** A 0700 folder chain under `base` (refusing a symlink on the way). */
export function ensureDirUnder(base: string, dir: string, home: string = homedir()): void {
  ensureDir(dir, home, base);
}

/** Writes JSON atomically at 0600: an exclusive temp file beside it, then rename (a symlink at
 *  the destination is replaced, never followed). */
export function writeTelegramJson(file: string, value: unknown, home: string = homedir()): void {
  writeJsonUnder(telegramBase(home), file, value, home);
}

/** {@link writeTelegramJson} under another `~/.dreamcontext/<folder>` base: 0700 folders, 0600
 *  file, an exclusive temp file and a rename. */
export function writeJsonUnder(base: string, file: string, value: unknown, home: string = homedir()): void {
  const dir = file.slice(0, file.lastIndexOf(sep));
  ensureDir(dir, home, base);
  const tmp = join(dir, `.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, file);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* gone */ }
    throw err;
  }
}

// ─── bot.json ───────────────────────────────────────────────────────────────

const HASH_DOMAIN = 'dreamcontext-telegram-binding-v1\n';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The hash the hub writes into bot.json: over every field except the hash itself. */
export function bindingHashOf(binding: Omit<BotBinding, 'bindingHash'> | BotBinding): string {
  const { bindingHash: _drop, ...rest } = binding as BotBinding;
  return createHash('sha256').update(HASH_DOMAIN + canonical(rest)).digest('hex');
}

function isBinding(v: unknown): v is BotBinding {
  if (!v || typeof v !== 'object') return false;
  const b = v as Record<string, unknown>;
  return b.v === 1 && isValidToken(b.token)
    && Number.isSafeInteger(b.botId) && Number.isSafeInteger(b.chatId) && Number.isSafeInteger(b.userId)
    && typeof b.botUsername === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(b.botUsername)
    && typeof b.boundAt === 'string' && typeof b.bindingHash === 'string'
    && (b.managed === undefined || typeof b.managed === 'boolean')
    && (b.managerBotId === undefined || Number.isSafeInteger(b.managerBotId))
    && (b.groups === undefined || validGroups(b.groups));
}

/** A binding's groups (tg-grup C2): negative safe integer ids, unique, a short title, a date. */
export function validGroups(v: unknown): v is BoundGroup[] {
  if (!Array.isArray(v)) return false;
  const seen = new Set<number>();
  for (const g of v as unknown[]) {
    if (!g || typeof g !== 'object') return false;
    const r = g as Record<string, unknown>;
    if (!Number.isSafeInteger(r.chatId) || (r.chatId as number) >= 0 || seen.has(r.chatId as number)) return false;
    if (typeof r.title !== 'string' || r.title.length > 64 || typeof r.boundAt !== 'string') return false;
    seen.add(r.chatId as number);
  }
  return true;
}

// ─── rooms/<chatId>.json (tg-grup C2) ───────────────────────────────────────

/** A room's key: a Telegram group's chat id (negative), or `slack-<channel id>` for a Slack
 *  channel the agent answers in (slack-izin-profili C3). The two can never collide. */
export type RoomKey = number | `slack-${string}`;
export const SLACK_ROOM_KEY_RE = /^slack-[CG][A-Z0-9]{2,30}$/;

/** One group request: the member's words kept only until it closes (C2). */
export interface RoomRequest {
  id: string;
  status: 'open' | 'held' | 'approved' | 'refused' | 'done';
  /** The Super it goes to on Onayla: `main` or a member's own. */
  superId: string;
  /** Telegram: the sender's numeric id; Slack: 0 (the person is `personId`). */
  authorId: number;
  authorLabel: string;
  /** Every stored word of the turn's addressed message(s); '' once closed. */
  words: string;
  summary: string;
  at: number;
  /** The owner's card for it (his private chat), once sent. */
  cardMessageId?: number;
  /** The owner asked it himself in the group: his message was the approval, no card went. */
  own?: true;
  /** The person who asked (`tg:<id>` | `slack:<team>:<user>`), slack-izin-profili D7. */
  personId?: string;
  /** G0, izin-genis C5: the owner's yes and what it rests on. `press`: he pressed the card that showed
   *  these words (the Telegram handler after its presser check, or the Mac with the owner key);
   *  `line` / `grant`: no card went, a line he typed or his grants cover it (rule 2juqp6yltw), written
   *  only by the room runner's own check. Tested again before every use (`yesStands`); void when this
   *  file was changed from outside. */
  yes?: Yes;
  /** What the check found in these words. Absent, from before or from outside: failed. */
  check?: Check;
  /** The domains his press opened for this one request (never written to the profile). */
  once?: MessageDomain[];
  /** What the open card's "Hep yap" grants. */
  grants?: GrantId[];
  /** The room was told it started (a reaction or a line): said once, over tries and restarts. */
  started?: true;
  /** An own request only: ONLY what he typed or said (no forward, quote, replied-to or shared
   *  message, no file line), for the owner-words ledger; gone once delivered. */
  ownWords?: string;
  /** sha256 of the last say's parts (text, voice, file names): the same say again is refused. */
  saidHash?: string;
  /** A Slack request's thread (`thread_ts ?? ts`): its answer lands there. */
  thread?: string;
  /** The asker's message id (Telegram `message_id`, Slack `ts`): the working reaction goes on it. */
  msgId?: string;
  /** A question the room agent could not answer: the room hears it was passed on, not that it started. */
  unanswered?: true;
  /** `room say` parts that already landed (`text`, `voice`, a file's name): a retry of the parts
   *  that did not land never posts these twice. */
  said?: string[];
  /** The thread so far (its untagged messages and their files), data for the turn; '' or gone once closed. */
  context?: string;
  /** The language of the asker's words: what the room's fixed lines about it are written in. */
  lang?: RoomLang;
  /** The files its message(s) carried, by the carrier's id (Slack `F…`): what `super room file` may
   *  fetch for it whoever asked. */
  files?: { id: string; name: string }[];
  /** A Slack request that starts a job (izin-varsayilan C6): what continues it in its thread, and
   *  his yes for it. Written only by the room runner; void when this file was changed from outside. */
  job?: RoomJob;
  /** The request whose job this one continues; it starts none of its own. */
  of?: string;
}

export interface RoomFile {
  v: 1;
  chatId: RoomKey;
  /** The room's old shared conversation: always read as null (slack-izin-profili G3a: each person
   *  has their own, in `sessions`; a shared one is never adopted as one person's). */
  sessionId: string | null;
  requests: RoomRequest[];
  /** The group was told once that the owner's own answers here are seen by everyone in it
   *  (inceleme kalibrasyonu 2026-11-25: one notice, never a lock on his tools). */
  ownNoticed?: true;
  /** Each person's own room conversation (`--resume`), by person id. Absent until first use. */
  sessions?: Record<string, string>;
  /** People told once in this room that they get no answer (a silenced person). */
  silentTold?: string[];
  /** The room was told once that a channel answer is seen by everyone in it. */
  publicNoticed?: true;
  /** The language last known to be written in this room: what a line that answers no message
   *  (admin gained or lost) is written in. A message that does not tell leaves it as it is. */
  lang?: RoomLang;
}

export const ROOM_REQUEST_ID_RE = /^[a-z0-9]{10}$/;
const PERSON_ID_SHAPE = /^(?:tg:\d{1,20}|slack:[TE][A-Z0-9]{2,20}:[UW][A-Z0-9]{2,20})$/;
const SESSION_ID_SHAPE = /^[0-9a-f-]{36}$/i;

function roomsDir(scope: TelegramScope, target: TelegramTarget, home: string): string {
  return join(bindingDir(scope, target, home), 'rooms');
}

function checkedRoom(key: RoomKey): string {
  if (typeof key === 'string') {
    if (!SLACK_ROOM_KEY_RE.test(key)) throw new Error('invalid room key');
    return key;
  }
  if (!Number.isSafeInteger(key) || key >= 0) throw new Error('invalid group id');
  return String(key);
}

/** `rooms/<chatId>.json` beside `bot.json` (a Slack channel: `rooms/slack-<id>.json`). */
export function roomFile(scope: TelegramScope, target: TelegramTarget, chatId: RoomKey, home: string = homedir()): string {
  return join(roomsDir(scope, target, home), `${checkedRoom(chatId)}.json`);
}

function isRoomFile(v: unknown, chatId: RoomKey): v is RoomFile & { roomHash?: string } {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  const sessions = r.sessions;
  return r.v === 1 && r.chatId === chatId && (r.sessionId === null || typeof r.sessionId === 'string') && Array.isArray(r.requests)
    && (r.ownNoticed === undefined || r.ownNoticed === true)
    && (r.publicNoticed === undefined || r.publicNoticed === true)
    && (r.lang === undefined || r.lang === 'tr' || r.lang === 'en')
    && (sessions === undefined || (!!sessions && typeof sessions === 'object' && !Array.isArray(sessions)
      && Object.entries(sessions as Record<string, unknown>).every(([k, x]) => PERSON_ID_SHAPE.test(k) && typeof x === 'string' && SESSION_ID_SHAPE.test(x))))
    && (r.silentTold === undefined || (Array.isArray(r.silentTold) && (r.silentTold as unknown[]).every((x) => typeof x === 'string' && PERSON_ID_SHAPE.test(x))))
    && (r.requests as unknown[]).every((q) => {
      const x = q as Record<string, unknown> | null;
      return !!x && typeof x.id === 'string' && ROOM_REQUEST_ID_RE.test(x.id)
        && ['open', 'held', 'approved', 'refused', 'done'].includes(String(x.status))
        && typeof x.superId === 'string' && Number.isSafeInteger(x.authorId) && typeof x.authorLabel === 'string'
        && typeof x.words === 'string' && typeof x.summary === 'string' && typeof x.at === 'number'
        && (x.own === undefined || x.own === true)
        && (x.personId === undefined || (typeof x.personId === 'string' && PERSON_ID_SHAPE.test(x.personId)))
        && (x.thread === undefined || (typeof x.thread === 'string' && /^\d{1,12}\.\d{1,8}$/.test(x.thread)))
        && (x.msgId === undefined || typeof x.msgId === 'string')
        && (x.unanswered === undefined || x.unanswered === true)
        && (x.context === undefined || typeof x.context === 'string')
        && (x.lang === undefined || x.lang === 'tr' || x.lang === 'en')
        && (x.files === undefined || (Array.isArray(x.files) && (x.files as unknown[]).every((f) => !!f && typeof (f as { id?: unknown }).id === 'string' && typeof (f as { name?: unknown }).name === 'string')))
        && (x.ownWords === undefined || typeof x.ownWords === 'string')
        && (x.saidHash === undefined || (typeof x.saidHash === 'string' && /^[0-9a-f]{64}$/.test(x.saidHash)));
    });
}

/** The hash this process last wrote for each room file (slack-izin-profili G0). A file whose hash
 *  is not this one was written by someone else: every `own`, `yes` and `check` in it is void. */
const roomHashes = new Map<string, string>();

/** Tests only: forget what this process wrote (a restart). */
export function _resetRoomMemory(): void { roomHashes.clear(); }

function roomHashOf(room: RoomFile): string {
  return createHash('sha256').update(JSON.stringify(room)).digest('hex');
}

/** The room's record; a fresh one when it is absent or unreadable (a refusal never widens anything:
 *  it only forgets the room's conversation and its requests). A record this process did not write
 *  (its hash is not the one in memory, or not its own) keeps its requests but loses every `own`,
 *  `yes`, `check` and job: it fails toward the owner's card, never past it. The first read after a start
 *  adopts a file whose own hash is right, so a restart keeps a yes (the rule of `people.json`). */
export function readRoom(scope: TelegramScope, target: TelegramTarget, chatId: RoomKey, home: string = homedir()): RoomFile {
  const file = roomFile(scope, target, chatId, home);
  const r = readTelegramJson(file, home);
  if (!r.ok || !isRoomFile(r.value, chatId)) return { v: 1, chatId, sessionId: null, requests: [] };
  const { roomHash, ...room } = r.value;
  room.sessionId = null;
  const known = roomHashes.get(file);
  const own = typeof roomHash === 'string' && roomHash === roomHashOf({ ...room, sessionId: (r.value as RoomFile).sessionId }) && (known === undefined || known === roomHash);
  if (own && known === undefined && typeof roomHash === 'string') roomHashes.set(file, roomHash);
  for (const q of room.requests) {
    // From before izin-genis: that press or list said nothing about what the check found.
    delete (q as { pressed?: unknown }).pressed;
    delete (q as { domains?: unknown }).domains;
    if (q.check !== undefined) q.check = own ? readCheck(q.check) : failedCheck();
    const yes = own ? readYes(q.yes) : undefined;
    if (yes) q.yes = yes; else delete q.yes;
    const job = own ? readJob(q.job) : undefined;
    if (job) q.job = job; else delete q.job;
    if (!own || typeof q.of !== 'string' || !ROOM_REQUEST_ID_RE.test(q.of)) delete q.of;
    if (!own) { delete q.own; delete q.once; }
    if (q.once !== undefined) q.once = Array.isArray(q.once) ? q.once.filter(isMessageDomain) : [];
    if (q.grants !== undefined) q.grants = Array.isArray(q.grants) ? q.grants.filter(isGrantId) : [];
  }
  return room;
}

export function writeRoom(scope: TelegramScope, target: TelegramTarget, room: RoomFile, home: string = homedir()): void {
  const file = roomFile(scope, target, room.chatId, home);
  const { roomHash: _drop, ...clean } = room as RoomFile & { roomHash?: string };
  const roomHash = roomHashOf(clean);
  writeTelegramJson(file, { ...clean, roomHash }, home);
  roomHashes.set(file, roomHash);
}

/**
 * The room agent's working folder `rooms/<chatId>/cwd/`: created EMPTY at 0700 and never written by
 * the hub. Under `dontAsk` the working folder is readable whatever the allow rules say, so an empty
 * one leaves the allow rules the only way in (quick-memory.ts `quickRunDir`). Its shim folder
 * `rooms/<chatId>/bin/` sits beside it, never inside; so does the generated `mcp.json` of the data
 * tools the owner ticked (slack-izin-profili D9), never inside the cwd.
 */
export function roomDirs(scope: TelegramScope, target: TelegramTarget, chatId: RoomKey, home: string = homedir()): { cwd: string; bin: string; base: string } {
  const base = join(roomsDir(scope, target, home), checkedRoom(chatId));
  ensureDir(join(base, 'cwd'), home);
  ensureDir(join(base, 'bin'), home);
  return { cwd: join(base, 'cwd'), bin: join(base, 'bin'), base };
}

/** Does any room record of this agent still hold the request? A removed group's record is gone;
 *  one whose bot is only not connected yet is still here. Unreadable folder: true (nobody can tell). */
export function roomRecordHolds(scope: TelegramScope, target: TelegramTarget, requestId: string, home: string = homedir()): boolean {
  let names: string[];
  const dir = roomsDir(scope, target, home);
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch (err) { return (err as NodeJS.ErrnoException).code !== 'ENOENT'; }
  return names.some((n) => {
    const r = readTelegramJson(join(dir, n), home);
    return r.ok && Array.isArray((r.value as RoomFile | null)?.requests) && (r.value as RoomFile).requests.some((q) => q?.id === requestId);
  });
}

/** A group's room goes: its record and its folders. */
export function removeRoom(scope: TelegramScope, target: TelegramTarget, chatId: RoomKey, home: string = homedir()): void {
  const dir = roomsDir(scope, target, home);
  const key = checkedRoom(chatId);
  for (const p of [join(dir, `${key}.json`), join(dir, key)]) {
    try {
      const st = lstatSync(p);
      if (st.isSymbolicLink() || st.isFile()) unlinkSync(p);
      else rmSync(p, { recursive: true, force: true });
    } catch { /* gone */ }
  }
  roomHashes.delete(join(dir, `${key}.json`));
}

export type BindingRead =
  | { ok: true; binding: BotBinding }
  | { ok: false; reason: ReadRefusal | 'tamper' };

function readBindingFile(file: string, home: string): BindingRead {
  const r = readTelegramJson(file, home);
  if (!r.ok) return r;
  if (!isBinding(r.value)) return { ok: false, reason: 'invalid' };
  if (bindingHashOf(r.value) !== r.value.bindingHash) return { ok: false, reason: 'tamper' };
  return { ok: true, binding: r.value };
}

/** The shared binding reader: hub, tick and runner all go through it (W6). `tamper` = the file
 *  was not written by the hub; the caller disables the binding and never sends with it. */
export function readBinding(scope: TelegramScope, target: TelegramTarget, home: string = homedir()): BindingRead {
  return readBindingFile(join(bindingDir(scope, target, home), 'bot.json'), home);
}
export function readManagerBinding(home: string = homedir()): BindingRead {
  return readBindingFile(join(managerDir(home), 'bot.json'), home);
}

/** Stamps the hash and writes bot.json (hub only). Returns what was written: the hub keeps
 *  `bindingHash` in memory and compares it on every read (a rewrite with a fresh valid hash by
 *  another process is caught there). */
export function writeBinding(scope: TelegramScope, target: TelegramTarget, fields: Omit<BotBinding, 'bindingHash' | 'v'>, home: string = homedir()): BotBinding {
  if (!isValidToken(fields.token)) throw new Error('invalid telegram token');
  const unhashed = { v: 1 as const, ...fields };
  const binding: BotBinding = { ...unhashed, bindingHash: bindingHashOf(unhashed) };
  writeTelegramJson(join(bindingDir(scope, target, home), 'bot.json'), binding, home);
  return binding;
}
/**
 * A fresh binding for the SAME bot, chat and owner (a pairing anew, a managed bot re-adopted)
 * keeps the groups he permitted: the bot is still in them and their rooms are still on disk
 * (tg-grup C2). A different bot, chat or owner keeps none (its folder, rooms included, is gone).
 */
export function withKeptGroups<F extends Omit<BotBinding, 'bindingHash' | 'v'>>(scope: TelegramScope, target: TelegramTarget, fields: F, home: string = homedir()): F {
  const prev = readBinding(scope, target, home);
  if (!prev.ok || !prev.binding.groups?.length) return fields;
  const b = prev.binding;
  if (b.botId !== fields.botId || b.chatId !== fields.chatId || b.userId !== fields.userId) return fields;
  return { ...fields, groups: b.groups };
}
export function writeManagerBinding(fields: Omit<BotBinding, 'bindingHash' | 'v'>, home: string = homedir()): BotBinding {
  if (!isValidToken(fields.token)) throw new Error('invalid telegram token');
  const unhashed = { v: 1 as const, ...fields };
  const binding: BotBinding = { ...unhashed, bindingHash: bindingHashOf(unhashed) };
  writeTelegramJson(join(managerDir(home), 'bot.json'), binding, home);
  return binding;
}

/** Removes one binding's whole folder (bot, poll, turns, forward). A symlinked folder is
 *  unlinked as a link, never followed. */
export function removeBindingDir(scope: TelegramScope, target: TelegramTarget, home: string = homedir()): void {
  const dir = bindingDir(scope, target, home);
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink()) { unlinkSync(dir); return; }
  } catch { return; }
  rmSync(dir, { recursive: true, force: true });
}
export function removeManager(home: string = homedir()): void {
  const dir = managerDir(home);
  try {
    if (lstatSync(dir).isSymbolicLink()) { unlinkSync(dir); return; }
  } catch { return; }
  rmSync(dir, { recursive: true, force: true });
  try { unlinkSync(managedHistoryPath(home)); } catch { /* none */ }
}

/** Every binding folder on this Mac (Settings list, the duplicate-bot check). Unreadable or
 *  tampered ones are listed with their refusal so the caller can show them disabled. */
export function listBindings(home: string = homedir()): { scope: TelegramScope; target: TelegramTarget; read: BindingRead }[] {
  const base = telegramBase(home);
  const out: { scope: TelegramScope; target: TelegramTarget; read: BindingRead }[] = [];
  let scopes: string[] = [];
  try {
    if (lstatSync(base).isSymbolicLink()) return out;
    scopes = readdirSync(base);
  } catch { return out; }
  for (const scope of scopes) {
    if (!isValidScope(scope)) continue;
    let targets: string[] = [];
    try {
      if (!lstatSync(join(base, scope)).isDirectory()) continue;
      targets = readdirSync(join(base, scope));
    } catch { continue; }
    for (const target of targets) {
      if (!isValidTarget(target)) continue;
      out.push({ scope, target, read: readBinding(scope, target, home) });
    }
  }
  return out;
}

// ─── poll.json, turns.json, forward.json ────────────────────────────────────

const ring = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n) => Number.isSafeInteger(n)).slice(-POLL_RING_SIZE) : []);

/** A kept message: a plain object, small enough (`JOURNAL_MSG_MAX_CHARS` as JSON). */
function journalMsgOk(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  try { return JSON.stringify(v).length <= JOURNAL_MSG_MAX_CHARS; } catch { return false; }
}

function journalOf(v: unknown): JournalEntry[] {
  if (!Array.isArray(v)) return [];
  const kinds = new Set(['text', 'media', 'callback', 'command', 'rate-note']);
  const out: JournalEntry[] = [];
  for (const e of v) {
    if (!e || typeof e !== 'object') continue;
    const j = e as Record<string, unknown>;
    if (!Number.isSafeInteger(j.updateId) || !kinds.has(j.kind as string) || typeof j.at !== 'number') continue;
    out.push({
      updateId: j.updateId as number,
      kind: j.kind as JournalEntry['kind'],
      written: j.written === true,
      at: j.at as number,
      ...(typeof j.ref === 'string' && /^[0-9a-z]{6}$/.test(j.ref) ? { ref: j.ref } : {}),
      ...(typeof j.chatRegistryId === 'string' && j.chatRegistryId.length <= 200 ? { chatRegistryId: j.chatRegistryId } : {}),
      ...(journalMsgOk(j.msg) ? { msg: j.msg as Record<string, unknown> } : {}),
      ...(j.kind === 'rate-note' && typeof j.askId === 'string' && /^[0-9a-f]{16}$/.test(j.askId) ? { askId: j.askId } : {}),
    });
  }
  return out.slice(-POLL_RING_SIZE);
}

export const EMPTY_POLL: PollState = { v: 1, offset: 0, seenIds: [], notifiedIds: [], pending: [] };

/** poll.json, normalised: anything malformed is dropped, never trusted (only notices can follow). */
export function readPollState(dir: string, home: string = homedir()): PollState {
  const r = readTelegramJson(join(dir, 'poll.json'), home);
  if (!r.ok || !r.value || typeof r.value !== 'object') return { ...EMPTY_POLL, seenIds: [], notifiedIds: [], pending: [] };
  const p = r.value as Record<string, unknown>;
  return {
    v: 1,
    offset: Number.isSafeInteger(p.offset) && (p.offset as number) >= 0 ? (p.offset as number) : 0,
    seenIds: ring(p.seenIds),
    notifiedIds: ring(p.notifiedIds),
    pending: journalOf(p.pending),
  };
}
export function writePollState(dir: string, state: PollState, home: string = homedir()): void {
  writeTelegramJson(join(dir, 'poll.json'), {
    v: 1,
    offset: state.offset,
    seenIds: state.seenIds.slice(-POLL_RING_SIZE),
    notifiedIds: state.notifiedIds.slice(-POLL_RING_SIZE),
    pending: journalOf(state.pending),
  }, home);
}

export function readTurns(dir: string, home: string = homedir()): TurnsFile {
  const r = readTelegramJson(join(dir, 'turns.json'), home);
  const list = r.ok && r.value && typeof r.value === 'object' ? (r.value as { turns?: unknown }).turns : null;
  if (!Array.isArray(list)) return { v: 1, turns: [] };
  const turns = list.filter((t): t is TurnsFile['turns'][number] => !!t && typeof t === 'object'
    && typeof (t as { ref?: unknown }).ref === 'string' && /^[0-9a-z]{6}$/.test((t as { ref: string }).ref)
    && Number.isSafeInteger((t as { updateId?: unknown }).updateId)
    && Number.isSafeInteger((t as { chatId?: unknown }).chatId)
    && typeof (t as { sessionId?: unknown }).sessionId === 'string'
    && typeof (t as { firstAt?: unknown }).firstAt === 'number');
  return { v: 1, turns };
}
export function writeTurns(dir: string, file: TurnsFile, home: string = homedir()): void {
  writeTelegramJson(join(dir, 'turns.json'), { v: 1, turns: file.turns }, home);
}

/** A bot's quiet-chat state (telegram-sade): its pinned agenda message and the night's results
 *  waiting for the morning, so a restart neither pins a second agenda nor loses a night result. */
export interface SadeFile {
  v: 1;
  pin?: { messageId: number; html: string };
  night?: { at: number; md: string }[];
}

export function readSade(dir: string, home: string = homedir()): SadeFile {
  const r = readTelegramJson(join(dir, 'sade.json'), home);
  const v = r.ok && r.value && typeof r.value === 'object' ? (r.value as Record<string, unknown>) : {};
  const pin = v.pin as { messageId?: unknown; html?: unknown } | undefined;
  const night = Array.isArray(v.night) ? v.night.filter((e): e is { at: number; md: string } => !!e && typeof e === 'object'
    && typeof (e as { at?: unknown }).at === 'number' && typeof (e as { md?: unknown }).md === 'string') : [];
  return {
    v: 1,
    ...(pin && Number.isSafeInteger(pin.messageId) && typeof pin.html === 'string' ? { pin: { messageId: pin.messageId as number, html: pin.html } } : {}),
    ...(night.length ? { night } : {}),
  };
}

export function writeSade(dir: string, file: SadeFile, home: string = homedir()): void {
  writeTelegramJson(join(dir, 'sade.json'), file, home);
}

export function readForward(dir: string, home: string = homedir()): ForwardFile {
  const r = readTelegramJson(join(dir, 'forward.json'), home);
  const list = r.ok && r.value && typeof r.value === 'object' ? (r.value as { routines?: unknown }).routines : null;
  if (!Array.isArray(list)) return { v: 1, routines: [] };
  return {
    v: 1,
    routines: list.filter((e): e is ForwardFile['routines'][number] => !!e && typeof e === 'object'
      && typeof (e as { projectKey?: unknown }).projectKey === 'string'
      && typeof (e as { slug?: unknown }).slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test((e as { slug: string }).slug)
      && typeof (e as { approvalHash?: unknown }).approvalHash === 'string'),
  };
}

// ─── managed-history.json (AA2, AB) ─────────────────────────────────────────

export function managedHistoryPath(home: string = homedir()): string {
  return join(telegramBase(home), 'managed-history.json');
}

function isHistoryRow(v: unknown): v is ManagedHistoryRow {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return typeof r.target === 'string' && isValidTarget(r.target) && typeof r.projectKey === 'string'
    && Number.isSafeInteger(r.botId) && Number.isSafeInteger(r.creatorId) && Number.isSafeInteger(r.managerBotId)
    && typeof r.botUsername === 'string' && typeof r.adoptedAt === 'string';
}

/** The adoption record: 0600, symlink refused (via `readTelegramJson`); malformed rows dropped. */
export function readManagedHistory(home: string = homedir()): ManagedHistoryFile {
  const r = readTelegramJson(managedHistoryPath(home), home);
  const rows = r.ok && r.value && typeof r.value === 'object' ? (r.value as { rows?: unknown }).rows : null;
  return { v: 1, rows: Array.isArray(rows) ? rows.filter(isHistoryRow) : [] };
}

/** Appends one owner-checked adoption (hub only). Rows for the same target and project with a
 *  DIFFERENT bot are dropped first (AB: re-binding a target to another bot). */
export function appendManagedHistory(row: ManagedHistoryRow, home: string = homedir()): void {
  const cur = readManagedHistory(home);
  const rows = cur.rows.filter((r) => !(r.target === row.target && r.projectKey === row.projectKey && r.botId !== row.botId));
  rows.push(row);
  writeTelegramJson(managedHistoryPath(home), { v: 1, rows }, home);
}
