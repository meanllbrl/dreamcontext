/**
 * The recall judge of a Codex or Gemini (Antigravity) chat. Haiku judges first wherever Claude is installed
 * and signed in; the tool's own small model, on that tool's own account, judges where Haiku cannot
 * (owner, 2026-12-22). Measured that day on his Mac at a load of 14 to 43, 6 prompts each: Haiku answered inside
 * Codex's 15 s limit 5 times and Gemini's 30 s limit 6 times, Codex's own model 2 times and Gemini's 2 times.
 * Both tools take one path: the same judge prompt, the existing `ask` run (read-only, no brain, no MCP) and
 * the same reading of its answer; a row of {@link TOOL_JUDGES} is all that differs.
 */
import { homedir } from 'node:os';
import { accountEnvFor, listClaudeAccounts, resolveConfigDir } from './claude-accounts.js';
import { sandboxHasIdentity } from './claude-account-sandbox.js';
import { claudeSignedIn } from './claude-signed-in.js';
import { callDir, claudeEnv, JUDGE_MIN_MS, runJudge, type RunJudgeOpts } from './recall-judge.js';
import { SPAWNED_ENV } from './session-origin.js';
import { promptHookTimeoutMs } from './t3-bridge/hook-timeouts.js';

export type ToolJudge = 'codex' | 'antigravity';
/** Whose turn is judged, and who judged it: `claude` is Haiku, the others are that tool's own small model. */
export type JudgeTool = 'claude' | ToolJudge;

/**
 * - codex: `gpt-6-luna`, the cheapest current Codex model ("fast and affordable", `dreamcontext models`).
 * - antigravity: `gemini-helium-low`. Google dropped the Flash name: Hydrogen is the high-efficiency
 *   (Flash) tier of Gemini 4 and Helium its successor at the same price (OpenRouter catalogue, 2026-12-22);
 *   Antigravity lists no model called Flash any more. The effort is part of a Gemini id.
 */
export const TOOL_JUDGES: Readonly<Record<ToolJudge, { model: string; effort?: string; name: string }>> = {
  codex: { model: 'gpt-6-luna', effort: 'low', name: 'Codex judge' },
  antigravity: { model: 'gemini-helium-low', name: 'Gemini judge' },
};

/** The judge's name in the recall header. */
export const judgeName = (judge: JudgeTool): string => (judge === 'claude' ? 'Haiku' : TOOL_JUDGES[judge].name);

/**
 * The tool a prompt hook runs for. The bridge runs `--format codex` for an Antigravity chat too and names
 * the real tool in the input's `dc_tool`; without it, the format is the tool.
 */
export function promptTool(format: string | null, input: Record<string, unknown>): ToolJudge | null {
  if (format === null) return null;
  return format === 'antigravity' || input.dc_tool === 'antigravity' ? 'antigravity' : 'codex';
}

/**
 * Kept back from the bridge's hook timeout for what the hook still does after its judge (the BM25 fallback,
 * printing). Measured under load: up to 2.5 s. Codex answers near its limit, so it keeps the smaller one.
 */
export const TOOL_HOOK_RESERVE_MS: Readonly<Record<ToolJudge, number>> = { codex: 3_000, antigravity: 4_000 };

/**
 * Epoch ms a tool's judge must finish by. The bridge kills a prompt hook at {@link promptHookTimeoutMs}
 * and the turn then loses what the hook had not printed yet, so the judge stops before that.
 */
export function toolJudgeDeadline(judge: ToolJudge, now: number = Date.now(), uptimeMs: number = process.uptime() * 1000): number {
  return now - uptimeMs + promptHookTimeoutMs(judge) - TOOL_HOOK_RESERVE_MS[judge];
}

/** A judge's working folder: its own (the Gemini agent writes its hook files into it), never the Claude judge's empty one. */
const TOOL_JUDGE_DIR = 'dreamcontext-tool-judge-calls';

/** What a refused or failed run said, as a short cause; the first three are lasting (hook.ts: the model-free rule answers). */
export function toolJudgeCause(stdout: string, text: string): string {
  if (/"dc_(limit|capacity)"/.test(stdout)) return 'rate limited';
  if (/signed out|not (signed|logged) in|sign in|401 unauthori[sz]ed/i.test(text)) return 'not signed in';
  if (/install --tool codex --global/.test(text)) return 'could not start: run `dreamcontext install --tool codex --global` once';
  if (/needs Node|could not load|did not start/i.test(text)) return `could not start: ${text.slice(0, 40)}`;
  return text.trim().slice(0, 60) || 'no result';
}

/** The causes of a judge that cannot run at all here (as opposed to one that failed this once). */
export const JUDGE_CANNOT_RUN = /not found|not signed in|rate limited|could not start/;

/** A tool chat's judge for `decide`; `ranBy` names the judge that really ran (read after the decision). */
export interface ToolJudgeOpts {
  run: typeof runJudge;
  ranBy: () => JudgeTool;
}

/**
 * The env Haiku runs with in a tool's chat, or null when Claude is not signed in here. The chat's own Claude
 * account when its env names one; else the register's start account (`claude` alone would take the machine's
 * default login, which may be signed out). The register's pick skips an account kept for the owner alone: a routine runs here too.
 */
export function haikuEnv(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): NodeJS.ProcessEnv | null {
  if (env.CLAUDE_CONFIG_DIR) return claudeEnv(env);
  try {
    const all = listClaudeAccounts(home);
    if (all.length === 0) return claudeSignedIn(home, env) ? claudeEnv(env) : null;
    const open = all.filter((a) => !a.ownerOnly);
    const pick = open.find((a) => a.preferred) ?? open[0];
    if (!pick) return null;
    const dir = resolveConfigDir(pick.id, home);
    return sandboxHasIdentity(dir, home) ? { ...claudeEnv(env), ...accountEnvFor(dir, home) } : null;
  } catch {
    return null;
  }
}

/**
 * Haiku first; when it is not here or fails, the tool's own model judges the same prompt inside the same
 * deadline. Never after a timeout: no time is left. When neither answers, the caller falls to keyword matches.
 */
export function toolJudgeOpts(
  judge: ToolJudge, account?: string | null,
  deps: { call?: typeof runJudge; haiku?: () => NodeJS.ProcessEnv | null; own?: typeof ownJudgeOpts } = {},
): ToolJudgeOpts {
  const call = deps.call ?? runJudge;
  const ownRun = async (prompt: string, deadlineAt: number) => call(prompt, deadlineAt, await (deps.own ?? ownJudgeOpts)(judge, account));
  let by: JudgeTool | null = null;
  return {
    ranBy: () => by ?? judge,
    run: async (prompt, deadlineAt) => {
      // A second try in the same turn (an unreadable answer) stays with the judge that ran.
      if (by === judge) return ownRun(prompt, deadlineAt);
      const env = (deps.haiku ?? haikuEnv)();
      if (env) {
        by = 'claude';
        const r = await call(prompt, deadlineAt, { env });
        if (r.outcome !== 'failed' || deadlineAt - Date.now() < JUDGE_MIN_MS) return r;
      }
      by = judge;
      return ownRun(prompt, deadlineAt);
    },
  };
}

/**
 * How `runJudge` calls this tool's own model and reads its answer: one read-only run on `account` (the chat's own;
 * absent = the tool's primary) that leaves no session behind. The ask path loads the adapter registry
 * (~470 modules), so it is imported here, only when that model really judges.
 */
export async function ownJudgeOpts(judge: ToolJudge, account?: string | null): Promise<RunJudgeOpts> {
  const { askCommand, readAskOutput } = await import('./cross-tool-ask.js');
  const { model, effort } = TOOL_JUDGES[judge];
  let cwd: string | undefined;
  try { cwd = callDir(TOOL_JUDGE_DIR); } catch { /* no temp folder: runJudge reports the failed start */ }
  return {
    graceful: true,
    ...(cwd ? { cwd } : {}),
    // The run is a session of its own, never one of the owner's.
    env: { ...claudeEnv(), [SPAWNED_ENV]: 'other' },
    commandFor: (prompt) => {
      const c = askCommand({ tool: judge, write: false, model, ...(effort ? { effort } : {}), ...(account ? { account } : {}), ephemeral: true, promptOnStdin: true, cwd: cwd ?? '', prompt }, prompt);
      if ('error' in c) throw new Error(c.error);
      return { ...c, stdin: prompt };
    },
    parse: (stdout) => {
      const d = readAskOutput(stdout);
      if (!d) return { ok: false, text: '', costUsd: 0, sawResult: false, isError: false, error: 'no_result' };
      const ok = !d.isError && !!d.text;
      return { ok, text: d.text, costUsd: 0, sawResult: true, isError: d.isError, ...(ok ? {} : { error: toolJudgeCause(stdout, d.text) }) };
    },
  };
}

/** The runner words its causes for claude; under another tool the program is that tool's. */
export const judgeCause = (judge: JudgeTool, cause: string): string => cause.replace(/\bclaude\b/g, judge);

/** Why a turn's judge gave no answer, for the header (no parentheses or commas: hook-latency.ts parses it). */
export function judgeMissed(judge: JudgeTool, outcome: string, cause?: string): string {
  const why = outcome === 'judge_timeout' || outcome === 'judge_no_time' || outcome === 'judge_late' ? 'too slow'
    : outcome === 'judge_unusable' ? 'unreadable answer'
      : judgeCause(judge, cause ?? 'failed').replace(/[(),]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
  return `${judgeName(judge)}: ${why}`;
}
