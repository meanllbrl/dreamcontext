import { readFileSync, statSync } from 'node:fs';
import { settledMtime } from './file-identity.js';
import { join } from 'node:path';
import { listClaudeAccounts } from './claude-accounts.js';

/** A line of a shell profile exporting a Claude key or token (`export CLAUDE_CODE_OAUTH_TOKEN=…`). */
const SIGN_IN_EXPORT_RE = /^\s*(?:export\s+)?(?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|CLAUDE_CODE_USE_FOUNDRY)=\S/m;

/** The last `~/.claude.json` reading, by its mtime and size: the file can be megabytes and the
 *  delegate route asks on every start. */
let claudeJsonSeen: { path: string; mtimeMs: number; size: number; login: boolean } | null = null;

/**
 * Is Claude signed in on this Mac? Read by the tools block (whether Claude has a line that
 * says ready and a column) and by the recall judge of another tool's chat; false only when nothing says it is (review r4, r5): no key or token in
 * the environment or exported in a shell profile (API key, auth token, a `claude setup-token`
 * token, Bedrock/Vertex/Foundry), no account register, and a `~/.claude.json` that is missing, or
 * parsed whole with no `oauthAccount`. A file that cannot be read or parsed (Claude rewrites it while chats run) counts
 * as signed in.
 */
export function claudeSignedIn(home: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const set = (k: string) => !!(env[k] ?? '').trim();
  if (['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some(set)) return true;
  try { if (listClaudeAccounts(home).length) return true; } catch { return true; }
  // The desktop app's server does not source the shell profile; a Claude child started from a
  // login shell does. A key or token exported there is a sign-in (review r5).
  for (const rc of ['.zshrc', '.zprofile', '.zshenv', '.bash_profile', '.bashrc', '.profile']) {
    try { if (SIGN_IN_EXPORT_RE.test(readFileSync(join(home, rc), 'utf-8'))) return true; } catch { /* no such file */ }
  }
  const path = join(home, '.claude.json');
  let st;
  try { st = statSync(path); } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; }
  if (claudeJsonSeen && claudeJsonSeen.path === path && claudeJsonSeen.mtimeMs === st.mtimeMs && claudeJsonSeen.size === st.size) return claudeJsonSeen.login;
  const mtimeMs = settledMtime(st.mtimeMs);
  try {
    const j = JSON.parse(readFileSync(path, 'utf-8')) as { oauthAccount?: unknown };
    const login = !!j.oauthAccount && typeof j.oauthAccount === 'object';
    claudeJsonSeen = { path, mtimeMs, size: st.size, login };
    return login;
  } catch { return true; }
}
