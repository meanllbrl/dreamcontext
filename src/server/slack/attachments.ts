/**
 * What a tagged Slack message brings its agent (slack-oda-gorunum, owner 2026-12-14: "dosya ses
 * kaydı video ne varsa etiketlendiğinde görebilmeli"): every file on it and on a message shared
 * into it, saved where a Telegram file lands (`writeDrop`, `_dream_context/tmp/agent-drops/`) and
 * named by its path the way a Telegram file is; an audio clip also heard (the Telegram voice path);
 * and, in a thread, the thread so far (its untagged messages and their files) as context.
 *
 * Reading a file needs the app's `files:read` scope: an install made before it answers
 * `missing_scope`, said once to the thread as a plain line by the caller.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeDrop } from '../../lib/telegram/inbound.js';
import { TG_UPLOAD_MAX_BYTES } from '../../lib/telegram/contract.js';
import { plainOfSlack, sharedFilesOf, sharedTextOf, type SlackMessageLike, type SlackSharedFile } from '../../lib/slack/events.js';
import { tsAfter } from '../../lib/slack/store.js';
import type { SlackWeb } from '../../lib/slack/web.js';

export const SLACK_DROP_PREFIX = 'slack-';
/** The largest file read from Slack (the same bound a file sent out keeps). */
export const SLACK_FILE_MAX_BYTES = TG_UPLOAD_MAX_BYTES;
/** The thread so far, newest kept: a quality bound on the context, never a count of messages. */
export const SLACK_THREAD_CONTEXT_MAX_CHARS = 8000;

/** The plain line the thread hears when the app may not read files (an install before `files:read`). */
export const SLACK_NO_FILES_LINE = 'Bu mesajdaki dosyaları açamadım: uygulamanın dosya izni yok. Ayarlar › Slack\'ten bu ajanı yeniden ekle (Add to Slack), sonra tekrar etiketle.';

/** The plain line the thread hears when the app may not post files (an install before `files:write`). */
export const SLACK_NO_UPLOAD_LINE = 'Dosyayı buraya koyamadım: uygulamanın dosya gönderme izni yok. Ayarlar › Slack\'ten bu ajanı yeniden ekle (Add to Slack).';

export interface GatherDeps {
  web: Pick<SlackWeb, 'downloadFile' | 'replies'>;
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
}

const AUDIO_EXT = /\.(m4a|mp3|ogg|oga|opus|wav|aac|webm|mp4)$/i;

function isAudio(f: SlackSharedFile): boolean {
  return /^audio\//i.test(f.mimetype) || (/^video\/(mp4|webm)$/i.test(f.mimetype) && /^audio_message|^Audio clip/i.test(f.name));
}

function extOf(f: SlackSharedFile): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(f.name);
  if (m) return `.${m[1].toLowerCase()}`;
  const byType: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'application/pdf': '.pdf', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/webm': '.webm' };
  return byType[f.mimetype.toLowerCase()] ?? '.bin';
}

/**
 * Each file saved and named: its path on its own line (as a Telegram file is), an audio clip's
 * words before it (`🎙 …`), and a file that could not be read as a short line that says so.
 */
export async function savedFileLines(d: GatherDeps, files: readonly SlackSharedFile[]): Promise<{ lines: string[]; missingScope: boolean }> {
  const lines: string[] = [];
  let missingScope = false;
  for (const f of files) {
    const hit = d.saved?.get(f.id);
    if (hit && existsSync(hit.path)) { if (hit.heard) lines.push(`🎙 ${hit.heard}`); lines.push(hit.path); continue; }
    if (f.size > SLACK_FILE_MAX_BYTES) { lines.push(`(${f.name}: 49 MB'tan büyük, açılmadı)`); continue; }
    const got = await d.web.downloadFile(d.botToken, f.url, SLACK_FILE_MAX_BYTES);
    if (!got.ok) {
      if (got.error === 'missing_scope') missingScope = true;
      lines.push(`(${f.name}: ${got.error === 'too_large' ? "49 MB'tan büyük" : got.error === 'missing_scope' ? 'dosya izni yok' : 'indirilemedi'}, açılmadı)`);
      continue;
    }
    const name = `${SLACK_DROP_PREFIX}${d.now()}-${randomBytes(4).toString('hex')}${extOf(f)}`;
    const w = writeDrop(d.contextRoot, got.data, name, SLACK_DROP_PREFIX, 'Slack');
    if (!w.ok) { lines.push(`(${f.name}: ${w.line})`); continue; }
    let heard = '';
    if (d.transcribe && (isAudio(f) || (AUDIO_EXT.test(name) && /^audio\//i.test(f.mimetype)))) {
      heard = await d.transcribe(w.path).then((t) => (t ?? '').trim()).catch(() => '');
      if (heard) lines.push(`🎙 ${heard}`);
    }
    lines.push(w.path);
    if (d.saved) {
      d.saved.set(f.id, { path: w.path, heard });
      if (d.saved.size > 500) { const first = d.saved.keys().next().value; if (first !== undefined) d.saved.delete(first); }
    }
  }
  return { lines, missingScope };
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
  const blocks: string[] = [];
  let missingScope = false;
  for (const m of kept) {
    const block = await messageBlock(d, m);
    missingScope ||= block.missingScope;
    if (block.text) blocks.push(block.text);
  }
  return { text: blocks.join('\n'), missingScope };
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
