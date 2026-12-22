/**
 * How long one MCP tool call may run in a session dreamcontext starts (slowness audit, unit 8).
 *
 * ── Why ──────────────────────────────────────────────────────────────────────────────────
 * Claude Code waits on an MCP tool call with no practical end by default: measured on the work
 * Mac, 3 Slack `users_search` calls held their sessions 9,539 min and a KB call 1,409 min, and a
 * Super sat locked behind them for hours; on this Mac a call to a server that never answers was
 * still open after 10 min. Claude Code reads a per-call limit from the `MCP_TOOL_TIMEOUT` env
 * (ms), and a server's own `timeout` field (ms) overrides it for that server ("Hard wall-clock
 * limit per call; progress notifications do not extend it", CLI 2.1.337). Measured with that
 * fake server: with the limit set the call ends with "timed out after 8s" and the same turn
 * goes on.
 *
 * ── Where ────────────────────────────────────────────────────────────────────────────────
 * In the PROCESS ENV of every Claude dreamcontext starts, never in its `--settings` file: the
 * launcher module (`claude-launch.ts`, the one way to start Claude) sets the default on its own
 * process when that process has none, and every spawn passes `process.env` on. That is the
 * lowest place Claude Code reads it from, so whatever the owner set himself wins without our
 * reading it (measured: a settings `env` value beats a process env value):
 *  1. a server's own `timeout` field in its MCP definition (Settings → MCP, or `~/.claude.json`);
 *  2. `env.MCP_TOOL_TIMEOUT` in ANY Claude settings file: managed, the caller's `--settings`,
 *     the project's `.claude/settings(.local).json`, the user's `~/.claude/settings.json`;
 *  3. an `export MCP_TOOL_TIMEOUT=…` in his shell profile, on the paths that start Claude
 *     through a login shell (chats, terminals): its profile runs after the env is inherited.
 *     A start that runs the binary directly (automations, builder sessions) in an app opened
 *     from the Finder never reads the profile, so a lasting override belongs in
 *     `~/.claude/settings.json` `env`, which every path honours;
 *  4. `MCP_TOOL_TIMEOUT` in the env the app or CLI itself was started with;
 *  5. {@link DEFAULT_MCP_TOOL_TIMEOUT_MS}.
 * Codex already ends a call after its own 60 s default; a server's `timeout` reaches it as
 * `tool_timeout_sec` (`codex-mcp.ts`).
 */

/** The env Claude Code reads the per-call limit from, in milliseconds. */
export const MCP_TOOL_TIMEOUT_ENV = 'MCP_TOOL_TIMEOUT';

/** Five minutes: far past an honest lookup (seconds), short of the hours a hung one cost. */
export const DEFAULT_MCP_TOOL_TIMEOUT_MS = 5 * 60_000;

/** Claude Code ignores a limit under one second; so does this file. */
const MIN_MS = 1000;

/** A limit in ms from an env or settings value, or null when it is not a whole number >= 1000
 *  of at most 9 digits (the shape Claude Code's own settings-env check takes). */
export function parseTimeoutMs(raw: unknown): number | null {
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n >= MIN_MS ? n : null;
}

/**
 * Give `env` (the launcher's own process env) the default limit when it holds no usable one. A
 * valid value already there is the owner's and stays; one Claude Code would ignore (`5m`, `0`)
 * would leave the call unbounded, so it is replaced. Returns the value now in force.
 */
export function applyMcpToolTimeoutDefault(env: NodeJS.ProcessEnv = process.env): number {
  const own = parseTimeoutMs(env[MCP_TOOL_TIMEOUT_ENV]);
  if (own !== null) return own;
  env[MCP_TOOL_TIMEOUT_ENV] = String(DEFAULT_MCP_TOOL_TIMEOUT_MS);
  return DEFAULT_MCP_TOOL_TIMEOUT_MS;
}

/** A server's own `timeout` (ms) as Codex's `tool_timeout_sec`, or null when it sets none. */
export function serverToolTimeoutSec(def: Record<string, unknown>): number | null {
  const ms = parseTimeoutMs(def.timeout);
  return ms === null ? null : Math.ceil(ms / 1000);
}
