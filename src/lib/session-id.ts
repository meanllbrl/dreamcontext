/**
 * Which agent session a CLI command runs in, whatever the tool (row 29). Claude Code exports
 * `CLAUDE_CODE_SESSION_ID`; a Codex chat's shell has `CODEX_THREAD_ID` (measured on a real turn,
 * 2026-11-02, with `CODEX_SESSION_ID` beside it); every bridge chat, Codex or Antigravity, has
 * `DREAMCONTEXT_AGENT_TOOL` (stdio.ts). Under a bridge tool `CLAUDE_CODE_SESSION_ID` is not the
 * chat's own: it is whatever the server's parent had (the same real turn carried this lead's id),
 * so it is never read there.
 *
 * The id becomes part of file names and records, so anything that is not a plain id is refused.
 */
import { isOpenRouterId } from './model-id.js';
const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

const safe = (raw: string | undefined): string | null => {
  const v = (raw ?? '').trim();
  return v && SAFE_ID.test(v) && v !== '.' && v !== '..' ? v : null;
};

/** The bridge tool this command runs under, or null on Claude and in a terminal. */
export function sessionTool(env: NodeJS.ProcessEnv = process.env): 'codex' | 'antigravity' | null {
  const t = env.DREAMCONTEXT_AGENT_TOOL;
  return t === 'codex' || t === 'antigravity' ? t : null;
}

/** The account of the bridge chat this command runs under (stdio.ts), or null: the tool's primary, Claude, a terminal. */
export function sessionToolAccount(env: NodeJS.ProcessEnv = process.env): string | null {
  return sessionTool(env) ? safe(env.DREAMCONTEXT_AGENT_ACCOUNT) : null;
}

/**
 * The tool a NEW job started from this command inherits when none is named: a Codex chat's new
 * standalone automations (b4a10d27f) stay on Codex (Super jobs: {@link delegateJobTool}); every other
 * session (Claude, Antigravity, a terminal) names none, so the job takes the default.
 */
export function inheritedJobTool(env: NodeJS.ProcessEnv = process.env): 'codex' | undefined {
  return sessionTool(env) === 'codex' ? 'codex' : undefined;
}

/**
 * The tool a NEW Super job takes when `--tool` names none (owner uzjy4r + y8aona, 2026-12-20): a
 * Claude model named for it is a Claude child on every lead; otherwise a Codex or Gemini lead's job
 * stays on its own tool (a Mac where Claude is off). Claude and a terminal name none.
 */
export function delegateJobTool(env: NodeJS.ProcessEnv = process.env, model?: string): 'codex' | 'antigravity' | undefined {
  if (model !== undefined && isClaudeModelName(model)) return undefined;
  // An OpenRouter model runs on Codex on every lead (plan openrouter-modeller D9).
  if (model !== undefined && isOpenRouterId(model)) return 'codex';
  return sessionTool(env) ?? undefined;
}

/** A Claude model as a job names it: an alias (`opus`, `sonnet[1m]`) or a full `claude-…` id. */
export function isClaudeModelName(model: string): boolean {
  return /^(?:opus|sonnet|haiku|fable)(?:\[[^\]]*\])?$|^claude-[a-z0-9.\-[\]]+$/i.test(model.trim());
}

/** Where the awake caller's own transcript is kept: which store, under which id. */
export type SessionTranscriptRef =
  | { store: 'codex-rollout'; id: string }
  | { store: 'claude-projects'; id: string | undefined };

/**
 * The awake caller's own transcript, by store (filing-basis reads it). Antigravity keeps none the
 * shell can name (null). A Codex chat, or a bare Codex shell (a thread and no Claude session),
 * is its rollout; a Codex chat with no id is null. Everything else is Claude's projects JSONL under
 * `CLAUDE_CODE_SESSION_ID` (unchecked here: the reader refuses an unsafe id).
 */
export function sessionTranscriptRef(env: NodeJS.ProcessEnv = process.env): SessionTranscriptRef | null {
  const tool = sessionTool(env);
  if (tool === 'antigravity') return null;
  if (tool === 'codex' || (env.CODEX_THREAD_ID && !env.CLAUDE_CODE_SESSION_ID)) {
    const id = tool === 'codex' ? agentSessionId(env) : env.CODEX_THREAD_ID;
    return id ? { store: 'codex-rollout', id } : null;
  }
  return { store: 'claude-projects', id: env.CLAUDE_CODE_SESSION_ID };
}

/**
 * This session's id, or null. Codex: its thread. Antigravity has no id of its own in the shell
 * that is known; the chat tab's (`DREAMCONTEXT_TAB_SESSION`) stands in when the app set one.
 */
export function agentSessionId(env: NodeJS.ProcessEnv = process.env): string | null {
  const tool = sessionTool(env);
  if (tool === 'codex') return safe(env.CODEX_THREAD_ID) ?? safe(env.DREAMCONTEXT_TAB_SESSION);
  if (tool === 'antigravity') return safe(env.DREAMCONTEXT_TAB_SESSION);
  return safe(env.CLAUDE_CODE_SESSION_ID);
}

/**
 * True when an agent, not the owner at a terminal, runs this command. A bridge chat is an agent
 * even when it has no id to give: before this, a Codex or Antigravity chat read as the owner.
 */
export function inAgentSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return sessionTool(env) !== null || !!(env.CLAUDE_CODE_SESSION_ID ?? '').trim();
}
