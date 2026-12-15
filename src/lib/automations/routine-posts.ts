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
 */
import { homedir } from 'node:os';
import { bindingDir, readBinding, readTelegramJson, scopeOfContextRoot, writeTelegramJson } from '../telegram/config.js';
import { escapeHtml, redactSecrets } from '../telegram/format.js';
import { TelegramTransport, type TransportOptions } from '../telegram/transport.js';
import { memberScope } from '../agents/scope.js';
import { readSlackApps } from '../slack/store.js';
import { SlackWeb, type FetchLike } from '../slack/web.js';
import { ROUTINE_POST_RE } from './types.js';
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
  home?: string;
  fetchImpl?: TransportOptions['fetchImpl'];
  slackFetch?: FetchLike;
  log?: (line: string) => void;
}

const TELL_FILE = 'post-stale.json';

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
  let app: { name: string } | null = null;
  try {
    const where = memberScope(input.contextRoot, input.agent, home);
    const scope = where === 'global' ? 'global' : scopeOfContextRoot(input.contextRoot);
    const own = readSlackApps(scope, home).apps?.agents[input.agent];
    if (own?.state === 'installed') app = { name: own.name };
  } catch { return ''; }
  if (!app) return '';
  const places = input.post.filter((p) => p.startsWith('slack:'));
  return [
    `SLACK: you have your own Slack app, "${app.name}". A Slack MCP tool posts under the OWNER's own Slack account, in his name, never yours: do not use one to post this routine's result or to speak as yourself (only when the owner asked for a message sent as him).`,
    places.length
      ? `Your result reaches ${places.join(', ')} through your own app by itself when the run ends: just write it.`
      : `This routine posts to no Slack channel yet. To send its result through your own app, set it with \`dreamcontext automations edit ${input.slug} --post slack:<channel id>\` (the owner approves it on its card once); never post it with a Slack MCP tool meanwhile.`,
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

/** The closure that posts, or null when nothing goes (not ok, no summary, no target). */
export function buildRoutinePosts(input: RoutinePostInput): (() => Promise<void>) | null {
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
    const clean = redactSecrets(summary).slice(0, 3500);
    let slackRead: ReturnType<typeof readSlackApps> | null = null;
    let channels: { id: string; name: string }[] | null = null;
    const web = new SlackWeb({ ...(input.slackFetch ? { fetch: input.slackFetch } : {}), home });
    for (const entry of entries) {
      if (entry.startsWith('tg-group:')) {
        const chatId = Number(entry.slice('tg-group:'.length));
        const group = binding ? (binding.groups ?? []).find((g) => g.chatId === chatId) ?? null : null;
        if (!binding || !t || !group) {
          await tellOnce(t, binding, where, input.slug, entry, `«${title}» sonucu bir gruba artık gitmiyor: grup bu bota bağlı değil. Rutinin ayarından kaldırabilirsin.`, home);
          continue;
        }
        const html = `<b>${escapeHtml(title)}</b>\n${escapeHtml(clean)}`;
        try { await t.sendMessage(group.chatId, html, {}); } catch (err) { input.log?.(`routine post ${input.slug}: ${redactSecrets((err as Error).message).slice(0, 200)}`); }
        continue;
      }
      // slack:<channel>
      const channel = entry.slice('slack:'.length);
      slackRead ??= readSlackApps(scopeOfContextRoot(input.contextRoot), home);
      const own = slackRead.apps?.agents[input.agent ?? 'super'];
      const app = own?.state === 'installed' && own.botToken ? { botToken: own.botToken } : null;
      if (app && channels === null) { const r = await web.channels(app.botToken); channels = r.ok ? r.channels : []; }
      if (!app || !channels?.some((c) => c.id === channel)) {
        await tellOnce(t, binding, where, input.slug, entry, `«${title}» sonucu bir Slack kanalına artık gitmiyor: uygulama o kanalda değil ya da Slack bağlı değil.`, home);
        continue;
      }
      const ok = await web.send('routine-post', app.botToken, channel, `**${title}**\n${clean}`);
      if (!ok) input.log?.(`routine post ${input.slug}: Slack did not take the message`);
    }
  };
}
