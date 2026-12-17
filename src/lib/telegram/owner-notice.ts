/**
 * An agent's notice to the owner's PRIVATE Telegram chat (`dreamcontext notify --owner`, owner
 * 2026-12-17: a reminder or a report has to reach him wherever he is, whatever he last wrote to).
 *
 * Runs in the caller's process (an agent's shell, a routine run), so it works with the app quit.
 * The bot: the member's own when it has one bound, else the project's Super bot (the same choice as
 * a routine's post, `routine-posts.ts`); a member bot that cannot send (blocked, revoked token, error) falls back to the project's bot. It goes to the binding's paired private chat: no "he wrote
 * this bot last" condition. A binding the hub did not write (tamper) is never used.
 */
import { homedir } from 'node:os';
import { memberScope } from '../agents/scope.js';
import { readBinding, scopeOfContextRoot } from './config.js';
import { escapeHtml, redactSecrets } from './format.js';
import { TelegramTransport, type TransportOptions } from './transport.js';

export interface OwnerNoticeInput {
  contextRoot: string;
  /** The member this process speaks as, or null for the project's main agent. */
  member: string | null;
  title: string;
  body: string;
  home?: string;
  fetchImpl?: TransportOptions['fetchImpl'];
}

export type OwnerNoticeResult = { sent: true; bot: string } | { sent: false; why: string };

export async function sendOwnerNotice(input: OwnerNoticeInput): Promise<OwnerNoticeResult> {
  const home = input.home ?? homedir();
  const project = scopeOfContextRoot(input.contextRoot);
  const tried: Array<{ scope: string; target: string }> = [];
  if (input.member) {
    const where = memberScope(input.contextRoot, input.member, home);
    if (where) tried.push({ scope: where === 'global' ? 'global' : project, target: input.member });
  }
  tried.push({ scope: project, target: 'super' });
  let tamper = false;
  let refused: string | null = null;
  for (const where of tried) {
    const b = readBinding(where.scope, where.target, home);
    if (!b.ok) { if (b.reason === 'tamper') tamper = true; continue; }
    const binding = b.binding;
    const t = new TelegramTransport({ token: binding.token, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}), timeoutMs: 15_000 });
    const body = redactSecrets(input.body.trim()).slice(0, 3500);
    const html = `<b>${escapeHtml(redactSecrets(input.title.trim()).slice(0, 200))}</b>${body ? `\n${escapeHtml(body)}` : ''}`;
    try {
      await t.sendMessage(binding.chatId, html, {});
      return { sent: true, bot: `@${binding.botUsername}` };
    } catch (err) {
      // A blocked bot, a revoked token or any send error: try the next bot (the project's), report the first refusal if all fail.
      refused ??= `Telegram refused it (${redactSecrets((err as Error)?.message ?? 'error').slice(0, 160)})`;
    }
  }
  if (refused) return { sent: false, why: refused };
  return { sent: false, why: tamper ? 'the bot file was not written by the app; nothing sent' : 'no Telegram bot is connected to this project' };
}
