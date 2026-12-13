import { realpathSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A read of Claude Code's own saved output must never stop on a permission card (owner
 * 2026-12-13, "şu tip sorular telefonu kitliyor": the Super sat 9 minutes on a card he could not
 * reach from his phone).
 *
 * The cause, measured on Claude Code 2.1.346: every app session runs with `CLAUDE_CONFIG_DIR` set
 * to an account home (`~/.dreamcontext/claude-accounts/<account>`) whose `projects` folder is a
 * LINK to `~/.claude/projects`, so transcripts stay in one place. Claude Code tells the model
 * "Output too large … saved to <account home>/projects/…/tool-results/<id>.txt", the link path.
 * A shell read it cannot prove read-only (`sed -n '50,$p' <that path>`) is judged an edit, the path
 * "resolves through a symlink to ~/.claude/…, a sensitive file outside the allowed working
 * directories", and it asks. Neither an allow rule, `additionalDirectories` nor a hook's allow
 * lifts that check, and auto mode refuses a hook's `updatedInput`. The same command on the real
 * path never asks (Claude's own tool-results folder), so the gate sends it back with that path.
 *
 * Returns the refusal (with the command rewritten to the real path), or null when the command
 * does not name the link path, the session has no account home, or `projects` is not a link.
 */
export function configLinkRefusal(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  real: (p: string) => string = realpathSync,
): string | null {
  if (process.platform === 'win32' || !command) return null;
  const home = (env.CLAUDE_CONFIG_DIR ?? '').replace(/\/+$/, '');
  if (!home.startsWith('/')) return null;
  const link = join(home, 'projects');
  if (!command.includes(`${link}/`)) return null;
  let target: string;
  try { target = real(link).replace(/\/+$/, ''); } catch { return null; }
  if (!target || target === link) return null;
  const rewritten = command.split(`${link}/`).join(`${target}/`);
  // A target that still holds the link path (`/tmp/x/projects` → `/private/tmp/x/projects`) would
  // refuse its own retry forever: let it through instead.
  if (rewritten.includes(`${link}/`)) return null;
  return [
    `Not run: ${link} is a link to ${target}, and a shell read through the link stops on a permission card the owner may not be able to reach.`,
    `It is the same file: run it again on the real path, exactly: ${rewritten}`,
    '(or open the file with the Read tool).',
  ].join(' ');
}
