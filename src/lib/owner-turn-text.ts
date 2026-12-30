/**
 * The tags of the blocks the APP writes into his message (regex source, one capture-free alternation).
 * ONE list for every reader of his words: the sleep packet below and the prompt hook's search
 * (team-roster.ts `promptOwnerText`). They had a list each, and `<dc-browser>` was only on this one: over
 * 4 days of real turns 21% of the hook's searches ran on the browser note (84% of the text, median).
 */
export const APP_BLOCK_TAGS = 'dreamcontext-[a-z-]+|dc-browser|owner-language|owner-voice|telegram-turn|super-(?:owed|ask-still-open|ask-closed|while-you-asked|agent-note|brief|undelivered|agenda-moved|owner-marks|team|tools|models)';

/**
 * Harness blocks that ride inside a typed user record: CLAUDE.md and hook reminders, slash
 * command echoes, local command output, the app's own context blocks, and the blocks the Super
 * Agent's server wraps around his message (`<owner-language>`, `<dc-browser>`, `<super-owed>`, …:
 * they used to fill a Super session's turn budget, so his own words were the part cut). Their
 * text is not the owner's, so the packet strips them and keeps what is left. Blocks that carry his
 * words (`<owner-relay>`, `<owner-block>`, `<owner-file-…>`) are kept.
 */
const INJECTED_BLOCK = new RegExp(`<(system-reminder|command-name|command-message|local-command-stdout|local-command-stderr|local-command-caveat|ide_[a-z_]+|${APP_BLOCK_TAGS})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`, 'g');
/** What the owner typed after a slash command: kept, as `/cmd <args>`. */
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/g;
/** A turn the server or the app wrote on the user role: never an owner ask. */
const MACHINE_PREFIX = /^\[(super events|super recap|super handover|super fresh|delegated-session event|dreamcontext server)\]/;

/** What the owner wrote in a turn's text, or the machine kind when none of it is theirs. */
export function cleanTurn(text: string): { text: string } | { machine: string } {
  const trimmed = text.trim();
  const prefix = MACHINE_PREFIX.exec(trimmed);
  if (prefix) return { machine: prefix[1] };
  // A sub-agent's completion ping (its full report rides inside): the harness's, never the owner's.
  if (/<task-notification\b/i.test(trimmed)) return { machine: 'task notification' };
  const command = /<command-name>\s*([^<\s]+)\s*<\/command-name>/.exec(trimmed);
  // The arguments of a slash command are what the owner typed (`/develop fix the login bug`):
  // they stay, prefixed with the command, while the echo tags around them go.
  const withArgs = trimmed.replace(COMMAND_ARGS, (_m, args: string) => {
    const a = args.trim();
    return a ? ` ${command ? `${command[1]} ` : ''}${a} ` : ' ';
  });
  const rest = withArgs.replace(INJECTED_BLOCK, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!rest) return { machine: command ? `command ${command[1]}` : 'harness block' };
  if (MACHINE_PREFIX.test(rest)) return { machine: MACHINE_PREFIX.exec(rest)![1] };
  if (rest === 'Tool loaded.' || /^\[Image: original \d+x\d+, displayed at \d+x\d+\./.test(rest) && !rest.includes('\n')) return { machine: 'tool notice' };
  if (/^(?:The previous turn was cut off by a Claude usage limit,|\[dreamcontext\] The app was restarted while you were|\[dreamcontext\] Your session ended while your background work|\[dreamcontext\] The app closed your session to free memory|\[dreamcontext\] This session is at ~\d+k context tokens)/.test(rest)) return { machine: 'session notice' };
  return { text: rest };
}

/** The owner's words a mid-turn message carried (`attachment{type:'queued_command'}`), or null. */
export function queuedCommandText(rec: Record<string, unknown>): string | null {
  const att = rec.attachment as { type?: unknown; prompt?: unknown } | undefined;
  if (rec.type !== 'attachment' || !att || att.type !== 'queued_command') return null;
  const p = att.prompt;
  const blocks = typeof p === 'string' ? [p] : Array.isArray(p)
    ? p.map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
    : [];
  const text = blocks.map((t) => t.trim()).filter(Boolean).join('\n').trim();
  return text || null;
}
