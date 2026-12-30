/**
 * Runs the two access judges (slack-izin-profili D10, G5): one `claude -p` each, in an EMPTY 0700
 * temp folder removed at once, with no tool, no settings, no MCP, no window token and no
 * agent-chat mark. 60 s each; a timeout, a failed spawn or an answer out of shape is tried ONCE
 * more (one hiccup is not a card), then it has failed: scope outside, egress to the owner.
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
  EGRESS_FAILED, EGRESS_SCHEMA, JUDGE_TIMEOUT_MS, SCOPE_FAILED, SCOPE_SCHEMA, egressSystem, egressUser, fileBlocks, judgeArgs, judgeInput, judgeRoom, parseEgress, parseScope, scopeSystem, scopeUser,
  type EgressResult, type JudgeBlock, type JudgeFile, type JudgeJob, type JudgeLine, type ScopeResult,
} from '../../lib/access/judge.js';

/** `jobs`: this person's running jobs in this thread, newest first; the answer names one by number. */
export interface ScopeAsk { person: string; lines: readonly JudgeLine[]; words: string; jobs?: readonly JudgeJob[] }
/** `files`: what the draft carries, as the judge can read it (`judgeFiles`). `lang`: the owner's, for
 *  the `why` his draft card shows (Turkish when absent). */
export interface EgressAsk extends Omit<ScopeAsk, 'jobs'> { draft: string; files?: readonly JudgeFile[]; once?: string; lang?: 'tr' | 'en' }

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

async function runOnce(args: string[], stdin: string, deps: JudgeRunDeps): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), 'dc-access-judge-'));
  try {
    const exec = deps.exec ?? executeClaudeDetached;
    const r = await exec(args, { cwd: dir, timeoutMs: deps.timeoutMs ?? JUDGE_TIMEOUT_MS, env: judgeEnv(deps), guard: 'flag', stdin });
    if (!r.spawned || r.timedOut) return null;
    return r.stdout;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One question to a judge: its answer, tried once more when it gave none, else null. */
async function runJudge<T>(q: { system: string; schema: object; content: JudgeBlock[] }, parse: (stdout: string) => T | null, deps: JudgeRunDeps): Promise<T | null> {
  const args = judgeArgs(q);
  const stdin = judgeInput(q.content);
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await runOnce(args, stdin, deps);
    const answer = out === null ? null : parse(out);
    if (answer) return answer;
  }
  return null;
}

/** The real judges (`claude -p`, sonnet, low effort). */
export function claudeJudge(deps: JudgeRunDeps = {}): AccessJudge {
  return {
    async scope(a) {
      const nonce = randomBytes(6).toString('hex');
      const jobs = a.jobs ?? [];
      if (judgeRoom(a.words, ...jobs.flatMap((j) => [j.asked, j.last ?? ''])) < 0) return SCOPE_FAILED;
      return await runJudge({ system: scopeSystem(jobs.length > 0), schema: SCOPE_SCHEMA, content: [{ type: 'text', text: scopeUser({ ...a, nonce }) }] }, (out) => parseScope(out, jobs.length), deps) ?? SCOPE_FAILED;
    },
    async egress(a) {
      const nonce = randomBytes(6).toString('hex');
      const files = a.files ?? [];
      if (judgeRoom(a.words, a.draft, ...files.map((f) => (f.kind === 'text' ? f.text : ''))) < 0) return EGRESS_FAILED;
      const content: JudgeBlock[] = [{ type: 'text', text: egressUser({ ...a, nonce }) }, ...fileBlocks(files, nonce)];
      return await runJudge({ system: egressSystem(a.lang), schema: EGRESS_SCHEMA, content }, parseEgress, deps) ?? EGRESS_FAILED;
    },
  };
}

/** A judge's answer bounded by time, its second try included: one that hangs past it fails closed. */
export async function judged<T>(work: Promise<T>, failed: T, ms = 2 * JUDGE_TIMEOUT_MS + 10_000): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(failed), ms); timer.unref?.(); });
  try { return await Promise.race([work.catch(() => failed), late]); } finally { if (timer) clearTimeout(timer); }
}
