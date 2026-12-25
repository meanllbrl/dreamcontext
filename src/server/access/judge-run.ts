/**
 * Runs the two access judges (slack-izin-profili D10, G5): one `claude -p` each, in an EMPTY 0700
 * temp folder removed at once, with no tool, no settings, no MCP, no window token and no
 * agent-chat mark. 60 s each; a timeout, a failed spawn or an answer out of shape fails closed
 * (scope: outside; egress: fail).
 *
 * The judges are their own injected dependency of the room runner (never the room's `exec`), so a
 * test stubs them without touching the room agent's calls.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeClaudeDetached, type ClaudeExecution, type ClaudeExecOptions } from '../../lib/automations/runner.js';
import { accountEnvFor, resolveConfigDir } from '../../lib/claude-accounts.js';
import { ensureSandbox } from '../../lib/claude-account-sandbox.js';
import { chatSpawnAccount } from '../../lib/automations/account.js';
import { AGENT_CHAT_ENV } from '../../lib/automations/types.js';
import {
  EGRESS_FAILED, EGRESS_SCHEMA, JUDGE_TIMEOUT_MS, SCOPE_FAILED, SCOPE_SCHEMA, egressSystem, egressUser, judgeArgs, parseEgress, parseScope, scopeSystem, scopeUser,
  type EgressResult, type JudgeLine, type ScopeResult,
} from '../../lib/access/judge.js';

export interface ScopeAsk { person: string; lines: readonly JudgeLine[]; words: string }
/** `lang`: the owner's, for the `why` his draft card shows (Turkish when absent). */
export interface EgressAsk extends ScopeAsk { draft: string; once?: string; lang?: 'tr' | 'en' }

/** What the room runner asks of the judges. Both never throw; both fail closed. */
export interface AccessJudge {
  scope(a: ScopeAsk): Promise<ScopeResult>;
  egress(a: EgressAsk): Promise<EgressResult>;
}

export interface JudgeRunDeps {
  exec?: (args: string[], opts: ClaudeExecOptions) => Promise<ClaudeExecution>;
  env?: () => Record<string, string | undefined>;
  timeoutMs?: number;
}

function judgeEnv(deps: JudgeRunDeps): Record<string, string | undefined> {
  let env: Record<string, string | undefined>;
  if (deps.env) env = deps.env();
  else {
    const dir = resolveConfigDir(chatSpawnAccount().id ?? null);
    ensureSandbox(dir);
    env = accountEnvFor(dir);
  }
  // Nobody's chat: no window key, no agent-chat mark, no Super verb.
  return { ...env, DREAMCONTEXT_WINDOW_TOKEN: undefined, DREAMCONTEXT_WINDOW_URL: undefined, [AGENT_CHAT_ENV]: undefined };
}

async function runJudge(args: string[], deps: JudgeRunDeps): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), 'dc-access-judge-'));
  try {
    const exec = deps.exec ?? executeClaudeDetached;
    const r = await exec(args, { cwd: dir, timeoutMs: deps.timeoutMs ?? JUDGE_TIMEOUT_MS, env: judgeEnv(deps), guard: 'flag' });
    if (!r.spawned || r.timedOut) return null;
    return r.stdout;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The real judges (`claude -p`, sonnet, low effort). */
export function claudeJudge(deps: JudgeRunDeps = {}): AccessJudge {
  return {
    async scope(a) {
      const nonce = randomBytes(6).toString('hex');
      const out = await runJudge(judgeArgs({ system: scopeSystem(), user: scopeUser({ ...a, nonce }), schema: SCOPE_SCHEMA }), deps);
      return out === null ? SCOPE_FAILED : parseScope(out);
    },
    async egress(a) {
      const nonce = randomBytes(6).toString('hex');
      const out = await runJudge(judgeArgs({ system: egressSystem(a.lang), user: egressUser({ ...a, nonce }), schema: EGRESS_SCHEMA }), deps);
      return out === null ? EGRESS_FAILED : parseEgress(out);
    },
  };
}

/** A judge's answer bounded by time: a judge that hangs past its deadline fails closed. */
export async function judged<T>(work: Promise<T>, failed: T, ms = JUDGE_TIMEOUT_MS + 5_000): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(failed), ms); timer.unref?.(); });
  try { return await Promise.race([work.catch(() => failed), late]); } finally { if (timer) clearTimeout(timer); }
}
