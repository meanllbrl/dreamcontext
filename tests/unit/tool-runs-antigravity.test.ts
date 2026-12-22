/**
 * Row 17, 18, 21, 29, 30, 34, 36: what runs without a chat knows Antigravity, under a fake HOME.
 * An Antigravity account is picked from its own store, a manifest keeps `tool: antigravity`, the
 * approval card names each tool's reach, a bridge chat is an agent for the owner guard, a Codex or
 * Antigravity prompt hook never calls Claude for recall, and its transcripts count in usage.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { antigravityProfileDir } from '../../src/lib/antigravity-accounts.js';
import { pickToolRunAccount, toolRunAccountArg } from '../../src/lib/automations/codex-account.js';
import { runAccountIdOk, toolFieldsOf } from '../../src/lib/automations/store.js';
import { agentGuardRefuses, isAgentSession } from '../../src/lib/owner-guard-cli.js';
import { agentSessionId, inAgentSession } from '../../src/lib/session-id.js';
import { setHookTool } from '../../src/lib/hook-tool.js';
import { judgeFor } from '../../src/cli/commands/hook.js';
import { TOOL_HOOK_RESERVE_MS, judgeMissed, promptTool, toolJudgeDeadline, toolJudgeOpts } from '../../src/lib/recall-tool-judge.js';
import { BrainContext } from '../../src/lib/t3-bridge/context.js';
import { ledgerRoots } from '../../src/lib/usage-ledger.js';
import { codexRunArgs } from '../../src/lib/t3-bridge/headless-envelope.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-agy-runs-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); setHookTool(null); });

const signIn = (id: string) => {
  const acp = join(antigravityProfileDir(id, home), 'antigravity-acp');
  mkdirSync(acp, { recursive: true });
  writeFileSync(join(acp, 'acp_token.json'), '{}');
};

describe('an Antigravity run picks an Antigravity account', () => {
  it('none signed in: no account, so the run says so instead of going out', () => {
    expect(pickToolRunAccount('antigravity', { home })).toEqual({ none: true });
  });

  it('the first signed-in account, and no --account for it', () => {
    signIn('primary');
    expect(pickToolRunAccount('antigravity', { home })).toEqual({ account: 'primary' });
    expect(pickToolRunAccount('antigravity', { home, unattended: true })).toEqual({ account: 'primary' });
    expect(toolRunAccountArg('antigravity', 'primary')).toBeNull();
    expect(toolRunAccountArg('antigravity', 'acct-2')).toBe('acct-2');
    expect(codexRunArgs({ surface: 'automation', prompt: 'p', tool: 'antigravity', account: toolRunAccountArg('antigravity', 'acct-2') }))
      .toEqual(['t3-run', '--surface', 'automation', '--prompt=p', '--tool', 'antigravity', '--account', 'acct-2']);
  });

  it('a pinned account that is not signed in is never swapped for another', () => {
    signIn('primary');
    expect(pickToolRunAccount('antigravity', { home, pinned: 'acct-gone' })).toEqual({ none: true });
  });
});

describe('a manifest keeps its tool', () => {
  it('reads antigravity and its account, and nothing it does not know', () => {
    expect(toolFieldsOf({ tool: 'antigravity', account: 'acct-2' })).toEqual({ tool: 'antigravity', account: 'acct-2' });
    expect(toolFieldsOf({ tool: 'antigravity', account: 'primary' })).toEqual({ tool: 'antigravity' });
    expect(toolFieldsOf({ tool: 'codex' })).toEqual({ tool: 'codex' });
    expect(toolFieldsOf({ tool: 'opencode' })).toEqual({});
    expect(runAccountIdOk('antigravity', '../x')).toBe(false);
  });
});

describe('the session a command runs in', () => {
  it('Claude: its id; Codex: its thread, never a stray Claude id; Antigravity: an agent with no id', () => {
    expect(agentSessionId({ CLAUDE_CODE_SESSION_ID: 'c1' })).toBe('c1');
    expect(agentSessionId({ DREAMCONTEXT_AGENT_TOOL: 'codex', CODEX_THREAD_ID: 't-1', CLAUDE_CODE_SESSION_ID: 'lead' })).toBe('t-1');
    expect(agentSessionId({ DREAMCONTEXT_AGENT_TOOL: 'antigravity', CLAUDE_CODE_SESSION_ID: 'lead' })).toBeNull();
    expect(agentSessionId({ DREAMCONTEXT_AGENT_TOOL: 'codex', CODEX_THREAD_ID: '../../etc' })).toBeNull();
    expect(inAgentSession({ DREAMCONTEXT_AGENT_TOOL: 'antigravity' })).toBe(true);
    expect(inAgentSession({})).toBe(false);
  });

  it('the owner guard refuses a Codex or Antigravity chat as it refuses a Claude one', () => {
    for (const env of [{ DREAMCONTEXT_AGENT_TOOL: 'codex' }, { DREAMCONTEXT_AGENT_TOOL: 'antigravity' }, { CLAUDE_CODE_SESSION_ID: 'c1' }]) {
      expect(isAgentSession(env)).toBe(true);
      expect(agentGuardRefuses({ reach: 3 }, { reach: 5 }, false, false, env)).toBe(true);
    }
    expect(agentGuardRefuses({ reach: 3 }, { reach: 5 }, false, false, {})).toBe(false);
  });
});

describe('recall under another tool', () => {
  it('each tool is judged by its own model, with no flag; Haiku only on Claude', () => {
    setHookTool('codex');
    expect(judgeFor('haiku', {})).toBe('codex');
    setHookTool('antigravity');
    expect(judgeFor('haiku', {})).toBe('antigravity');
    setHookTool(null);
    expect(judgeFor('haiku', {})).toBe('claude');
  });

  it('only the haiku mode is judged, and DREAMCONTEXT_RECALL_JUDGE=off turns every judge off', () => {
    for (const tool of ['codex', 'antigravity', null] as const) {
      setHookTool(tool);
      expect(judgeFor('raw', {})).toBeNull();
      expect(judgeFor('off', {})).toBeNull();
      expect(judgeFor('haiku', { DREAMCONTEXT_RECALL_JUDGE: 'off' })).toBeNull();
    }
    setHookTool(null);
  });

  it("the bridge's `--format codex` hook of a Gemini chat is Gemini's, never Codex's", () => {
    expect(promptTool('codex', { dc_tool: 'antigravity' })).toBe('antigravity');
    expect(promptTool('codex', { dc_tool: 'codex' })).toBe('codex');
    expect(promptTool('codex', {})).toBe('codex');
    expect(promptTool('antigravity', {})).toBe('antigravity');
    expect(promptTool(null, { dc_tool: 'codex' })).toBeNull();
  });

  it('the bridge names its tool to the prompt hook', async () => {
    const seen: Record<string, unknown>[] = [];
    const waits: number[] = [];
    const brain = new BrainContext({ cwd: home, env: {}, tool: 'antigravity', run: async (_n, input, o) => { seen.push(input); waits.push(o.timeoutMs); return ''; } });
    await brain.prompt('hello', 't1');
    await new BrainContext({ cwd: home, env: {}, tool: 'codex', run: async (_n, _i, o) => { waits.push(o.timeoutMs); return ''; } }).prompt('hello', 't2');
    // Only Gemini's hook may wait longer than 15 s: its judge needs it.
    expect(waits).toEqual([30_000, 15_000]);
    expect(seen[0]).toMatchObject({ hook_event_name: 'UserPromptSubmit', dc_tool: 'antigravity' });
  });

  it('both tools take one path: the read-only ask on their own model, never claude', async () => {
    const before = process.env.DREAMCONTEXT_CLI;
    process.env.DREAMCONTEXT_CLI = '/x/dreamcontext.js';
    try {
      for (const [tool, model] of [['codex', 'gpt-6-luna'], ['antigravity', 'gemini-helium-low']] as const) {
        const o = await toolJudgeOpts(tool);
        const c = o.commandFor!('PROMPT');
        expect(c.file).not.toMatch(/claude/);
        expect(c.args.join(' ')).toContain('--surface ask --prompt=PROMPT');
        expect(c.args[c.args.indexOf('--model') + 1]).toBe(model);
        expect(c.args.includes('antigravity')).toBe(tool === 'antigravity');
        expect(o.parse!('{"result":"{}","is_error":false}')).toMatchObject({ ok: true, text: '{}' });
        expect(o.parse!('{"result":"x","is_error":true,"dc_limit":{}}')).toMatchObject({ ok: false, error: 'usage limit' });
        expect(o.parse!('nothing')).toMatchObject({ ok: false, sawResult: false });
      }
    } finally {
      if (before === undefined) delete process.env.DREAMCONTEXT_CLI; else process.env.DREAMCONTEXT_CLI = before;
    }
  });

  it('the judge stops before the bridge kills the hook, counted from the hook start', () => {
    expect(toolJudgeDeadline('codex', 100_000, 2_000)).toBe(98_000 + 15_000 - TOOL_HOOK_RESERVE_MS);
    expect(toolJudgeDeadline('antigravity', 100_000, 2_000)).toBe(98_000 + 30_000 - TOOL_HOOK_RESERVE_MS);
  });

  it('the header names the judge that gave no answer and why', () => {
    expect(judgeMissed('antigravity', 'judge_timeout')).toBe('Gemini judge: too slow');
    expect(judgeMissed('codex', 'judge_failed', 'claude exited 1')).toBe('Codex judge: codex exited 1');
    expect(judgeMissed('codex', 'judge_failed', 'a (b), c')).not.toMatch(/[(),]/);
  });
});

describe('usage', () => {
  it('reads the Antigravity transcripts as their own tool', () => {
    const dir = join(home, '.dreamcontext', 't3', 'transcripts');
    mkdirSync(dir, { recursive: true });
    expect(ledgerRoots(home).find((r) => r.tool === 'antigravity')?.dir).toContain(join('.dreamcontext', 't3', 'transcripts'));
  });
});
