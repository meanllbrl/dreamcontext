/**
 * What a tagged Slack message brings its agent (slack-oda-gorunum, owner 2026-12-14: "dosya ses
 * kaydı video ne varsa etiketlendiğinde görebilmeli"): every file on it and on a message shared
 * into it, saved where a Telegram file lands (`writeDrop`, `_dream_context/tmp/agent-drops/`) and
 * named by its path the way a Telegram file is; an audio clip also heard (the Telegram voice path);
 * and, in a thread, the thread so far (its untagged messages and their files) as context.
 *
 * A file is waited for a bounded time; one that comes later follows as a new turn of the same request
 * (`late`, 2026-12-23: a turn that ran before its file was read as "there is no file").
 *
 * Reading a file needs the app's `files:read` scope: an install made before it answers
 * `missing_scope`, said once to the thread as a plain line by the caller.
 */
import { both } from '../../lib/telegram/both.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeDrop } from '../../lib/telegram/inbound.js';
import { TG_UPLOAD_MAX_BYTES } from '../../lib/telegram/contract.js';
import { plainOfSlack, sharedFilesOf, sharedTextOf, type SlackMessageLike, type SlackSharedFile } from '../../lib/slack/events.js';
import { tsAfter } from '../../lib/slack/store.js';
import type { SlackReadError, SlackWeb } from '../../lib/slack/web.js';

export const SLACK_DROP_PREFIX = 'slack-';
/** The largest file read from Slack (the same bound a file sent out keeps). */
export const SLACK_FILE_MAX_BYTES = TG_UPLOAD_MAX_BYTES;
/** The thread so far, newest kept: a quality bound on the context, never a count of messages. */
export const SLACK_THREAD_CONTEXT_MAX_CHARS = 8000;

export interface GatherDeps {
  /** The asker's language: what a line about a file that did not come is written in. */
  lang: RoomLang;
  web: Pick<SlackWeb, 'readFile' | 'replies'>;
  botToken: string;
  botUserId: string;
  /** The project's `_dream_context` root, where drops land. */
  contextRoot: string;
  /** Audio → its words (the Telegram hub's `transcribeVoice`); absent = not heard. */
  transcribe?: (path: string) => Promise<string>;
  /** A person's name as the room shows it. */
  label: (user: string, team: string) => Promise<string>;
  teamId: string;
  now: () => number;
  /** Files already saved, by Slack file id (a thread read again on the next tag reuses them). */
  saved?: Map<string, { path: string; heard: string }>;
  /** One download at a time, the message's files and the thread's together: side by side they
   *  share the line, and several large ones all run into their own time limit. */
  downloads: Lane;
  /** One clip heard at a time, for the same reason. */
  hearing: Lane;
  /** How long files are waited for (default SLACK_FILE_WAIT). */
  wait?: FileWait;
  /** When this turn stops waiting (epoch ms): one bound for the message's and the thread's files. */
  until?: number;
  /** Files still on their way when the wait ended put their lines here. */
  late?: Promise<LateFile>[];
}

/** Runs what it is given one after another, in order. */
export type Lane = <T>(fn: () => Promise<T>) => Promise<T>;
export function oneAtATime(): Lane {
  let last: Promise<unknown> = Promise.resolve();
  return (fn) => {
    const next = last.then(fn);
    last = next.catch(() => undefined);
    return next;
  };
}

/** `turnMs`: the turn waits this long for its files. `giveUpMs`: a late file is tried this long. */
export interface FileWait { turnMs: number; giveUpMs: number; retryMs: number }
export const SLACK_FILE_WAIT: FileWait = { turnMs: 20_000, giveUpMs: 10 * 60_000, retryMs: 1000 };
/** A file that came (or failed for good) after its turn went. */
export interface LateFile { name: string; lines: string[]; missingScope: boolean }

const AUDIO_EXT = /\.(m4a|mp3|ogg|oga|opus|wav|aac|webm|mp4)$/i;

function isAudio(f: SlackSharedFile): boolean {
  return /^audio\//i.test(f.mimetype) || (/^video\/(mp4|webm)$/i.test(f.mimetype) && /^audio_message|^Audio clip/i.test(f.name));
}

function extOf(f: SlackSharedFile): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(f.name);
  if (m) return `.${m[1].toLowerCase()}`;
  const byType: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'application/pdf': '.pdf', 'application/zip': '.zip', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/webm': '.webm' };
  return byType[f.mimetype.toLowerCase()] ?? '.bin';
}

/** Why a file is not on the Mac, and the one step that fixes it: read by the AGENT (its turn, `super
 *  room file`) and passed on, never posted to the room as is. In the asker's language. */
export const SLACK_FILE_WHY = both<Record<SlackReadError | 'not_saved', string>>({
  tr: {
    missing_scope: 'dosya izni yok, açılmadı; sahip Ayarlar › Slack\'te bu ajan için "Add to Slack"e bir kez basmalı',
    too_large: "49 MB'tan büyük, açılmadı; küçültülüp yeniden gönderilmeli ya da bağlantısı yazılmalı",
    gone: 'Slack\'ten silinmiş, açılmadı; yeniden gönderilmeli',
    no_access: 'uygulama bu dosyayı göremiyor, açılmadı; dosya bu kanala doğrudan yüklenmeli',
    not_ready: 'Slack dosyayı vermedi, indirilemedi; biraz sonra yeniden dene',
    failed: 'indirilemedi; biraz sonra yeniden dene',
    not_saved: "Mac'e yazılamadı",
  },
  en: {
    missing_scope: 'no file permission, not opened; the owner presses "Add to Slack" for this agent in Settings › Slack, once',
    too_large: 'larger than 49 MB, not opened; send a smaller one or write its link',
    gone: 'deleted from Slack, not opened; send it again',
    no_access: 'the app cannot see this file, not opened; upload the file straight into this channel',
    not_ready: 'Slack did not hand the file over, not downloaded; try again shortly',
    failed: 'not downloaded; try again shortly',
    not_saved: 'could not be written to the Mac',
  },
});
const COMING = both({
  tr: 'hâlâ iniyor; inince yolu bu isteğin yeni bir mesajıyla kendiliğinden gelir, dosya yok deme',
  en: 'still downloading; its path arrives by itself in a new message of this request, do not say there is no file',
});

export type FetchedFile = { ok: true; path: string; heard: string } | { ok: false; error: SlackReadError | 'not_saved'; why: string };
type Got = { ok: true; path: string; heard?: string } | { ok: false; error: SlackReadError | 'not_saved'; why: string };

/** One read of a file and its place on the Mac (a file already saved is reused). */
async function saveOnce(d: GatherDeps, f: SlackSharedFile): Promise<Got> {
  const hit = d.saved?.get(f.id);
  if (hit && existsSync(hit.path)) return { ok: true, path: hit.path, heard: hit.heard };
  const got = await d.web.readFile(d.botToken, f, SLACK_FILE_MAX_BYTES);
  if (!got.ok) return { ok: false, error: got.error, why: SLACK_FILE_WHY[d.lang][got.error] };
  const w = writeDrop(d.contextRoot, got.data, `${SLACK_DROP_PREFIX}${d.now()}-${randomBytes(4).toString('hex')}${extOf(f)}`, SLACK_DROP_PREFIX, 'Slack', d.lang);
  return w.ok ? { ok: true, path: w.path } : { ok: false, error: 'not_saved', why: w.line };
}

/** A saved file's words when it is audio, and the file remembered for the next read of the thread. */
async function heardOf(d: GatherDeps, f: SlackSharedFile, got: Extract<Got, { ok: true }>): Promise<FetchedFile> {
  let heard = got.heard ?? '';
  if (got.heard === undefined && d.transcribe && (isAudio(f) || (AUDIO_EXT.test(got.path) && /^audio\//i.test(f.mimetype)))) {
    const transcribe = d.transcribe;
    heard = await d.hearing(() => transcribe(got.path)).then((t) => (t ?? '').trim()).catch(() => '');
  }
  if (d.saved) {
    d.saved.set(f.id, { path: got.path, heard });
    if (d.saved.size > 500) { const first = d.saved.keys().next().value; if (first !== undefined) d.saved.delete(first); }
  }
  return { ok: true, path: got.path, heard };
}

/** One file by the agent's own request (`super room file`): read once, saved, heard. */
export async function fetchSlackFile(d: GatherDeps, f: SlackSharedFile): Promise<FetchedFile> {
  const got = await saveOnce(d, f);
  return got.ok ? heardOf(d, f, got) : got;
}

/** The file read again until it comes, a real reason ends it, or `giveUpMs` passed. */
async function saveUntil(d: GatherDeps, f: SlackSharedFile, wait: FileWait): Promise<Got> {
  const end = Date.now() + wait.giveUpMs;
  for (let pause = wait.retryMs; ; pause = Math.min(pause * 2, 30_000)) {
    // The pause below is outside the lane: a file not ready yet never holds up the next one.
    const got = await d.downloads(() => saveOnce(d, f)).catch((): Got => ({ ok: false, error: 'failed', why: SLACK_FILE_WHY[d.lang].failed }));
    if (got.ok || (got.error !== 'not_ready' && got.error !== 'failed') || Date.now() + pause > end) return got;
    await new Promise<void>((r) => { setTimeout(r, pause).unref?.(); });
  }
}

const shownName = (f: SlackSharedFile): string => f.name.replace(/[\r\n]+/g, ' ');

function linesOf(f: SlackSharedFile, r: FetchedFile): string[] {
  if (!r.ok) return [`(${shownName(f)} · ${f.id}: ${r.why})`];
  return [...(r.heard ? [`🎙 ${r.heard}`] : []), r.path];
}

/**
 * Each file saved and named: its path on its own line (as a Telegram file is), an audio clip's
 * words before it (`🎙 …`), and a file that could not be read as a line with the real reason. The
 * files come one after another and the turn waits for them until `d.until`; one still on its way then
 * is said to be coming, and its own lines go to `d.late` (a later turn of the same request).
 */
export async function savedFileLines(d: GatherDeps, files: readonly SlackSharedFile[]): Promise<{ lines: string[]; missingScope: boolean }> {
  const wait = d.wait ?? SLACK_FILE_WAIT;
  const until = d.until ?? Date.now() + wait.turnMs;
  let missingScope = false;
  const each = await Promise.all(files.map(async (f) => {
    const saving = saveUntil(d, f, wait);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inTime = await Promise.race([
      saving,
      new Promise<null>((r) => { timer = setTimeout(() => r(null), Math.max(0, until - Date.now())); }),
    ]);
    clearTimeout(timer);
    if (!inTime && d.late) {
      d.late.push(saving.then(async (got) => ({ name: shownName(f), lines: linesOf(f, got.ok ? await heardOf(d, f, got) : got), missingScope: !got.ok && got.error === 'missing_scope' })));
      return [`(${shownName(f)} · ${f.id}: ${COMING[d.lang]})`];
    }
    const got = inTime ?? await saving;
    if (!got.ok && got.error === 'missing_scope') missingScope = true;
    return linesOf(f, got.ok ? await heardOf(d, f, got) : got);
  }));
  return { lines: each.flat(), missingScope };
}

/**
 * The thread before `beforeTs` (its parent and replies, oldest first, every author, the agent's own
 * answers too), each message as `Name: words`, its files saved and named under it. Newest kept
 * within SLACK_THREAD_CONTEXT_MAX_CHARS. '' when the thread has nothing before it or cannot be read.
 */
export async function threadContext(d: GatherDeps, channel: string, thread: string, beforeTs: string): Promise<{ text: string; missingScope: boolean }> {
  const r = await d.web.replies(d.botToken, channel, thread, '0', beforeTs).catch(() => null);
  if (!r || !r.ok) return { text: '', missingScope: false };
  const before = r.messages.filter((m) => typeof m.ts === 'string' && tsAfter(beforeTs, m.ts) && m.subtype !== 'message_deleted' && !m.hidden);
  // Trimmed on the words first (newest kept), so only the kept messages' files are ever read.
  const kept: SlackMessageLike[] = [];
  let total = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    const n = (before[i].text ?? '').length + sharedTextOf(before[i], d.botUserId).length + 40;
    if (kept.length && total + n > SLACK_THREAD_CONTEXT_MAX_CHARS) break;
    kept.unshift(before[i]);
    total += n;
  }
  const blocks = await Promise.all(kept.map((m) => messageBlock(d, m)));
  return { text: blocks.map((b) => b.text).filter(Boolean).join('\n'), missingScope: blocks.some((b) => b.missingScope) };
}

async function messageBlock(d: GatherDeps, m: SlackMessageLike): Promise<{ text: string; missingScope: boolean }> {
  const own = m.user === d.botUserId || !!m.bot_id;
  const who = own ? 'Ajan (sen)' : typeof m.user === 'string' ? await d.label(m.user, String(m.user_team ?? m.team ?? d.teamId)).catch(() => m.user as string) : 'Biri';
  const words = plainOfSlack(m.text ?? '', d.botUserId).slice(0, 1500);
  const shared = sharedTextOf(m, d.botUserId);
  const files = own ? { lines: [], missingScope: false } : await savedFileLines(d, sharedFilesOf(m));
  const parts = [words, shared ? `(paylaşılan mesaj) ${shared}` : '', ...files.lines].filter(Boolean);
  return { text: parts.length ? `${who}: ${parts.join('\n  ')}` : '', missingScope: files.missingScope };
}

/** A non-owner's files, named only (never read before the owner's word, like Telegram's room). */
export function fileNameLines(files: readonly SlackSharedFile[]): string[] {
  return files.map((f) => `(paylaştığı dosya: ${f.name.replace(/[\r\n]+/g, ' ')})`);
}
