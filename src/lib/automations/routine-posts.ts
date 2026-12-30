/**
 * A routine's result posted to a bound Telegram group and/or a Slack channel (slack-izin-profili
 * D13, C5). Runs in whatever process ran the routine (the CLI tick, the server).
 *
 * Only an `ok` run's published summary goes; a failure, a question and an approval stay private.
 * The `post` list is part of the approved manifest (hashed, with the owner's consent), and each
 * entry is checked again at send time:
 * - `tg-group:<id>`: the routine's own bot (its member's bot, else the project's Super bot), read
 *   through the hash-checked binding reader; the group must still be in `binding.groups`. This is
 *   the one group sender outside the hub (the drift test names it, kind `routine-post`).
 * - `slack:<channel>`: the routine's agent's OWN Slack app (its member's, else the project's
 *   Super's; hash-checked), a channel that bot is still in, through `web.ts` (kind `routine-post`).
 * A target that is gone is skipped, and the owner is told once in his private chat.
 *
 * The post's files (`automations post --file`: a PDF, a picture, a clip, a zip) go with the text, through
 * the same reader `room say --file` uses (`readRoomFiles`) and the same Slack upload
 * (`SlackWeb.uploadFile`). What did not go is never silent: the closure returns, place by place,
 * what landed and why the rest did not, and `noteUndelivered` writes that into the run's thread.
 */
import { causeFromError, voiceFailureWhy, type FailCause } from '../failure-cause.js';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { bindingDir, readBinding, readRoom, readTelegramJson, scopeOfContextRoot, writeTelegramJson } from '../telegram/config.js';
import { both } from '../telegram/both.js';
import { ownerLangOf } from '../super/owner-lang.js';
import { superIdOfMember } from '../super/store.js';
import { escapeHtml, redactSecrets } from '../telegram/format.js';
import { TelegramTransport, type TransportOptions } from '../telegram/transport.js';
import { memberScope } from '../agents/scope.js';
import { ownSlackApp } from '../slack/own-app.js';
import { readSlackApps } from '../slack/store.js';
import { SLACK_VOICE_FILE, SlackWeb, slackUploadWhy, type FetchLike } from '../slack/web.js';
import { voiceAnswer } from '../telegram/voice-block.js';
import { voiceCaptionHtml } from '../telegram/system-lines.js';
import { readRoomFiles } from '../telegram/room-files.js';
import { appendThreadEntry } from './threads.js';
import { ROUTINE_POST_RE, type ThreadVia } from './types.js';
import { postInBareWords, shortMarkdown } from '../threads/post-blocks.js';
import type { UploadFile } from '../telegram/transport.js';
import type { BotBinding } from '../telegram/contract.js';

export interface RoutinePostInput {
  contextRoot: string;
  slug: string;
  title: string;
  /** The routine's member, or null for a plain routine (the Super bot). */
  agent: string | null;
  post: readonly string[];
  status: string;
  /** The run's published headline (what its `ok` entry carries). */
  summary: string | null;
  /** The post's files, brain-relative (as a thread entry stores them). */
  files?: readonly string[];
  home?: string;
  fetchImpl?: TransportOptions['fetchImpl'];
  /** The Mac's voice for a `dream-voice` block (tests); default: the server's `speakSummary`. */
  speak?: (text: string) => Promise<{ ok: true; ogg: Buffer; seconds: number } | { ok: false; reason: string }>;
  slackFetch?: FetchLike;
  log?: (line: string) => void;
}

const TELL_FILE = 'post-stale.json';

/** The longest result a group or a channel gets. */
const OUTWARD_MAX = 3500;
const SHORTENED = both({ tr: '(Kısaltıldı, tamamı dreamcontext\'te.)', en: '(Shortened, the whole text is in dreamcontext.)' });

/** Told to the owner once when a place he picked takes the result no more. */
const STALE_LINES = both({
  tr: {
    group: (title: string) => `«${title}» sonucu bir gruba artık gitmiyor: grup bu bota bağlı değil. Rutinin ayarından kaldırabilirsin.`,
    channel: (title: string) => `«${title}» sonucu bir Slack kanalına artık gitmiyor: uygulama o kanalda değil ya da Slack bağlı değil.`,
  },
  en: {
    group: (title: string) => `The result of «${title}» no longer goes to a group: the group is not connected to this bot. You can remove it in the routine's settings.`,
    channel: (title: string) => `The result of «${title}» no longer goes to a Slack channel: the app is not in that channel, or Slack is not connected.`,
  },
});

/** What one place got: the text, the files that landed, and each file that did not, with why. */
export interface RoutinePlaceResult {
  /** `Slack #urun` / `Telegram group "Ürün ekibi"`. */
  place: string;
  text: boolean;
  /** Why the text did not go (only when `text` is false). */
  textWhy?: string;
  sent: string[];
  notSent: { name: string; why: string }[];
}

/** One line per place that missed something ("Slack #urun: the text went; rapor.pdf did not go: ..."). */
export function undeliveredLines(report: readonly RoutinePlaceResult[]): string[] {
  const out: string[] = [];
  for (const r of report) {
    if (r.text && !r.notSent.length) continue;
    const parts = [
      r.text ? 'the text went' : `the text did not go${r.textWhy ? ` (${r.textWhy})` : ''}`,
      ...(r.sent.length ? [`${r.sent.join(', ')} went`] : []),
      ...r.notSent.map((f) => `${f.name} did not go: ${f.why}`),
    ];
    out.push(`${r.place}: ${parts.join('; ')}`);
  }
  return out;
}

/** What went wrong outward, written into the run's thread as a follow-up of its post, so the post
 *  itself says it (never only a log line). Nothing is written when everything landed. */
export function noteUndelivered(contextRoot: string, slug: string, runId: string, report: readonly RoutinePlaceResult[], via: ThreadVia): string[] {
  const lines = undeliveredLines(report);
  if (!lines.length || !runId) return lines;
  try {
    appendThreadEntry(contextRoot, slug, { runId, kind: 'agent', text: `Not everything reached its places:\n${lines.map((l) => `- ${l}`).join('\n')}`, via });
  } catch { /* the CLI and the log still say it */ }
  return lines;
}

/** The post's files read once, each on its own (one bad file never stops the others). */
function readPostFiles(contextRoot: string, files: readonly string[]): { ok: { file: UploadFile; photo: boolean }[]; bad: { name: string; why: string }[] } {
  const ok: { file: UploadFile; photo: boolean }[] = [];
  const bad: { name: string; why: string }[] = [];
  const brain = resolve(contextRoot);
  for (const rel of [...new Set(files)]) {
    const r = readRoomFiles([resolve(brain, rel)], { projectRoot: dirname(brain), mediaRoots: [], brain, brainMedia: true });
    if (r.ok) ok.push(...r.files.map((f) => ({ file: f.file, photo: f.photo })));
    else bad.push({ name: rel.split('/').pop() || rel, why: r.message });
  }
  return { ok, bad };
}

/** The routine's bot: its member's own, else the project's Super bot (as the private forward). */
function botOf(input: RoutinePostInput, home: string): { scope: string; target: string } {
  const project = scopeOfContextRoot(input.contextRoot);
  if (input.agent) {
    const where = memberScope(input.contextRoot, input.agent, home);
    const scope = where === 'global' ? 'global' : project;
    const own = where ? readBinding(scope, input.agent, home) : null;
    if (own && (own.ok || own.reason !== 'absent')) return { scope, target: input.agent };
  }
  return { scope: project, target: 'super' };
}

/**
 * The run's SLACK block, for a member that has its own Slack app: a Slack MCP tool (the owner's
 * connector) posts as the OWNER, in his name, so the run is told that before it reaches for one, and
 * where its result goes through its OWN bot instead (`post`). '' for a member with no Slack app.
 */
export function slackIdentityBlock(input: { contextRoot: string; slug: string; agent: string | null; post: readonly string[]; home?: string }): string {
  if (!input.agent) return '';
  const home = input.home ?? homedir();
  const app = ownSlackApp(input.contextRoot, input.agent, home)?.app;
  if (!app) return '';
  const places = input.post.filter((p) => p.startsWith('slack:'));
  return [
    `SLACK: you have your own Slack app, "${app.name}". A Slack MCP tool posts under the OWNER's own Slack account, in his name, never yours: do not use one to post this routine's result or to speak as yourself. One that writes is stopped before it runs, unless this routine's approved prompt asks for a message in the owner's own name, in any wording.`,
    places.length
      ? `Your result reaches ${places.join(', ')} through your own app by itself when the run ends: just write it.`
      : `This routine posts to no Slack channel yet. To send its result through your own app, set it with \`dreamcontext automations edit ${input.slug} --post slack:<channel id>\` (the owner approves it on its card once); never post it with a Slack MCP tool meanwhile.`,
    'In your chat, when the owner asks you to write to another channel once, `dreamcontext super room post <#channel> "<text>"` posts it through your own app; it is not for a run.',
  ].join(' ');
}

/** "<routine> sonucu artık <yere> gitmiyor": once per routine and target, in his private chat. */
async function tellOnce(t: TelegramTransport | null, binding: BotBinding | null, where: { scope: string; target: string }, slug: string, entry: string, line: string, home: string): Promise<void> {
  if (!t || !binding) return;
  let file: string;
  try { file = `${bindingDir(where.scope, where.target, home)}/${TELL_FILE}`; } catch { return; }
  const r = readTelegramJson(file, home);
  const told = r.ok && Array.isArray((r.value as { told?: unknown }).told) ? ((r.value as { told: unknown[] }).told.filter((x) => typeof x === 'string') as string[]) : [];
  const key = `${slug} ${entry}`;
  if (told.includes(key)) return;
  try { await t.sendMessage(binding.chatId, escapeHtml(line), {}); } catch { return; }
  try { writeTelegramJson(file, { told: [...told, key].slice(-200) }, home); } catch { /* told again next time */ }
}

/** The closure that posts and says what landed where, or null when nothing goes (not ok, no
 *  summary, no target). */
export function buildRoutinePosts(input: RoutinePostInput): (() => Promise<RoutinePlaceResult[]>) | null {
  if (input.status !== 'ok') return null;
  const summary = (input.summary ?? '').trim();
  const entries = input.post.filter((e) => ROUTINE_POST_RE.test(e));
  if (!summary || !entries.length) return null;
  const home = input.home ?? homedir();
  return async () => {
    const where = botOf(input, home);
    const b = readBinding(where.scope, where.target, home);
    // A binding someone else wrote is never used (tamper): nothing is sent, not even the notice.
    const binding = b.ok ? b.binding : null;
    if (!b.ok && b.reason === 'tamper') { input.log?.(`routine post ${input.slug}: bot.json not written by the hub; nothing sent`); }
    const t = binding ? new TelegramTransport({ token: binding.token, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}), timeoutMs: 15_000 }) : null;
    const title = (input.title || input.slug).slice(0, 120);
    const lang = ownerLangOf({ root: input.contextRoot, id: where.target === 'super' ? 'main' : superIdOfMember(where.target) });
    // A `dream-voice` block is spoken (as in his private chat and a room's `room say`), never sent as
    // its raw fence: a voice note in a group, an audio file in Slack; when it cannot be made or does
    // not land, its words go as text and the report names it.
    const split = voiceAnswer(summary);
    // Telegram takes 4096 characters: a longer result goes as a short form that says so. Its chat blocks
    // are told in words, here as everywhere outside the app.
    const whole = redactSecrets(postInBareWords(split.text));
    const clean = whole.length > OUTWARD_MAX ? `${shortMarkdown(whole, OUTWARD_MAX)}\n\n${SHORTENED[lang]}` : whole;
    const spoken = split.voice?.text.trim() ? { title: redactSecrets(split.voice.title ?? '').trim(), text: redactSecrets(split.voice.text).trim() } : null;
    const spokenText = spoken ? (spoken.title ? `${spoken.title}\n${spoken.text}` : spoken.text) : '';
    let ogg: Promise<{ ok: true; ogg: Buffer; seconds: number } | { ok: false; reason: string; why?: FailCause[] }> | null = null;
    const voiceOf = () => (ogg ??= (async () => {
      try {
        if (input.speak) return await input.speak(spoken!.text);
        const { speakSummary } = await import('../../server/voice-speak.js');
        return await speakSummary(spoken!.text, { home, signal: AbortSignal.timeout(120_000) });
      } catch (e) { return { ok: false as const, reason: 'failed', why: [causeFromError(e, { what: 'the voice' })] }; }
    })());
    const VOICE = 'the voice summary';
    let slackRead: ReturnType<typeof readSlackApps> | null = null;
    let channels: { id: string; name: string }[] | null = null;
    const web = new SlackWeb({ ...(input.slackFetch ? { fetch: input.slackFetch } : {}), home });
    const files = readPostFiles(input.contextRoot, input.files ?? []);
    const report: RoutinePlaceResult[] = [];
    const err = (e: unknown) => redactSecrets((e as Error)?.message ?? String(e)).slice(0, 200);
    for (const entry of entries) {
      if (entry.startsWith('tg-group:')) {
        const chatId = Number(entry.slice('tg-group:'.length));
        const group = binding ? (binding.groups ?? []).find((g) => g.chatId === chatId) ?? null : null;
        if (!binding || !t || !group) {
          const why = 'the group is no longer bound to this bot';
          report.push({ place: `Telegram group ${chatId}`, text: false, textWhy: why, sent: [], notSent: [...files.ok.map((f) => ({ name: f.file.name, why })), ...files.bad] });
          await tellOnce(t, binding, where, input.slug, entry, STALE_LINES[lang].group(title), home);
          continue;
        }
        const r: RoutinePlaceResult = { place: `Telegram group "${group.title}"`, text: true, sent: [], notSent: [...files.bad] };
        const html = `<b>${escapeHtml(title)}</b>\n${escapeHtml(clean)}`;
        try { await t.sendMessage(group.chatId, html, {}); } catch (e) { r.text = false; r.textWhy = `Telegram refused it (${err(e)})`; input.log?.(`routine post ${input.slug}: ${err(e)}`); }
        if (spoken) {
          const v = await voiceOf();
          let why = v.ok ? '' : `its words went as text: ${voiceFailureWhy(v)}`;
          if (v.ok) {
            try { await t.sendVoice(group.chatId, { name: 'ozet.ogg', data: v.ogg, contentType: 'audio/ogg' }, { caption: voiceCaptionHtml(spoken, readRoom(where.scope, where.target, chatId, home).lang ?? lang), duration: Math.round(v.seconds) }); r.sent.push(VOICE); }
            catch (e) { why = `Telegram refused it (${err(e)}); its words went as text`; }
          }
          if (why) {
            r.notSent.push({ name: VOICE, why });
            try { await t.sendMessage(group.chatId, escapeHtml(spokenText), {}); } catch { /* named above */ }
          }
        }
        // As a room's file goes (`room-file`): a picture as a photo, else (or if the photo is refused) a document.
        for (const f of files.ok) {
          try {
            if (f.photo) { try { await t.sendPhoto(group.chatId, f.file); r.sent.push(f.file.name); continue; } catch { /* as a document */ } }
            await t.sendDocument(group.chatId, f.file);
            r.sent.push(f.file.name);
          } catch (e) { r.notSent.push({ name: f.file.name, why: `Telegram refused the file (${err(e)})` }); }
        }
        report.push(r);
        continue;
      }
      // slack:<channel>
      const channel = entry.slice('slack:'.length);
      slackRead ??= readSlackApps(scopeOfContextRoot(input.contextRoot), home);
      const own = slackRead.apps?.agents[input.agent ?? 'super'];
      const app = own?.state === 'installed' && own.botToken ? { botToken: own.botToken, name: own.name } : null;
      if (app && channels === null) { const r = await web.channels(app.botToken); channels = r.ok ? r.channels : []; }
      const ch = channels?.find((c) => c.id === channel) ?? null;
      if (!app || !ch) {
        const why = 'the app is not in that channel or Slack is not connected';
        report.push({ place: `Slack ${channel}`, text: false, textWhy: why, sent: [], notSent: [...files.ok.map((f) => ({ name: f.file.name, why })), ...files.bad] });
        await tellOnce(t, binding, where, input.slug, entry, STALE_LINES[lang].channel(title), home);
        continue;
      }
      const r: RoutinePlaceResult = { place: `Slack #${ch.name}`, text: true, sent: [], notSent: [...files.bad] };
      if (!await web.send('routine-post', app.botToken, channel, `**${title}**\n${clean}`)) {
        r.text = false; r.textWhy = 'Slack did not take the message';
        input.log?.(`routine post ${input.slug}: Slack did not take the message`);
      }
      // A spoken summary: an audio file, the way a room's `room say` uploads it.
      if (spoken) {
        const v = await voiceOf();
        let why = v.ok ? '' : `its words went as text: ${voiceFailureWhy(v)}`;
        if (v.ok) {
          const u = await web.uploadFile(app.botToken, channel, { name: SLACK_VOICE_FILE, data: v.ogg, contentType: 'audio/ogg' });
          if (u.ok) r.sent.push(VOICE);
          else why = `${slackUploadWhy(u, app.name)}; its words went as text`;
        }
        if (why) {
          r.notSent.push({ name: VOICE, why });
          await web.send('routine-post', app.botToken, channel, spokenText).catch(() => false);
        }
      }
      // The same upload `room say --file` uses (slack-oda-gorunum, `files:write`).
      for (const f of files.ok) {
        const u = await web.uploadFile(app.botToken, channel, f.file);
        if (u.ok) r.sent.push(f.file.name);
        else r.notSent.push({ name: f.file.name, why: slackUploadWhy(u, app.name) });
      }
      report.push(r);
    }
    for (const line of undeliveredLines(report)) input.log?.(`routine post ${input.slug}: ${line}`);
    return report;
  };
}
