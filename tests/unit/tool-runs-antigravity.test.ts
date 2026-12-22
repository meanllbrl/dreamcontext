/**
 * Row 17, 18, 21, 29, 30, 34, 36: what runs without a chat knows Antigravity, under a fake HOME.
 * An Antigravity account is picked from its own store, a manifest keeps `tool: antigravity`, the
 * approval card names each tool's reach, a bridge chat is an agent for the owner guard, a Codex or
 * Antigravity prompt is judged by Haiku first and by the tool's own model without Claude, and its transcripts count in usage.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { antigravityProfileDir } from '../../src/lib/antigravity-accounts.js';
import { sandboxDirFor, writeClaudeAccounts } from '../../src/lib/claude-accounts.js';
import { pickToolRunAccount, toolRunAccountArg } from '../../src/lib/automations/codex-account.js';
import { runAccountIdOk, toolFieldsOf } from '../../src/lib/automations/store.js';
import { agentGuardRefuses, isAgentSession } from '../../src/lib/owner-guard-cli.js';
import { agentSessionId, inAgentSession } from '../../src/lib/session-id.js';
import { setHookTool } from '../../src/lib/hook-tool.js';
import { TOOL_JUDGE_ENV, judgeFor } from '../../src/cli/commands/hook.js';
import { killLiveJudges, liveJudgeCount, runJudge, type JudgeCall } from '../../src/lib/recall-judge.js';
import { forgetThread } from '../../src/lib/t3-bridge/run.js';
import { withEphemeralThreads, type ClientFactory } from '../../src/lib/t3-bridge/session.js';
import { recordThreadTurn } from '../../src/lib/t3-bridge/instance-threads.js';
import { sessionToolAccount } from '../../src/lib/session-id.js';
import { TOOL_HOOK_RESERVE_MS, haikuEnv, judgeMissed, ownJudgeOpts, promptTool, toolJudgeCause, toolJudgeDeadline, toolJudgeOpts } from '../../src/lib/recall-tool-judge.js';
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
  it('a Codex or Gemini chat has no judge by default; a Claude chat keeps Haiku', () => {
    for (const tool of ['codex', 'antigravity'] as const) {
      setHookTool(tool);
      expect(judgeFor('haiku', {})).toBeNull();
      expect(judgeFor('haiku', { [TOOL_JUDGE_ENV]: '0' })).toBeNull();
      expect(judgeFor('haiku', { [TOOL_JUDGE_ENV]: '1' })).toBe(tool);
    }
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
    const brain = new BrainContext({ cwd: home, env: {}, tool: 'antigravity', account: 'acct-2', run: async (_n, input, o) => { seen.push(input); waits.push(o.timeoutMs); return ''; } });
    await brain.prompt('hello', 't1');
    await new BrainContext({ cwd: home, env: {}, tool: 'codex', run: async (_n, _i, o) => { waits.push(o.timeoutMs); return ''; } }).prompt('hello', 't2');
    // Only Gemini's hook may wait longer than 15 s: its judge needs it.
    expect(waits).toEqual([30_000, 15_000]);
    expect(seen[0]).toMatchObject({ hook_event_name: 'UserPromptSubmit', dc_tool: 'antigravity', dc_account: 'acct-2' });
  });

  it('both tools take one path: the read-only ask on their own model', async () => {
    const before = process.env.DREAMCONTEXT_CLI;
    process.env.DREAMCONTEXT_CLI = '/x/dreamcontext.js';
    try {
      for (const [tool, model] of [['codex', 'gpt-6-luna'], ['antigravity', 'gemini-helium-low']] as const) {
        const o = await ownJudgeOpts(tool);
        const c = o.commandFor!('PROMPT');
        expect(c.file).not.toMatch(/claude/);
        expect(c.args.join(' ')).toContain('--surface ask --prompt-file=-');
        expect(c.args.join(' ')).not.toContain('PROMPT');
        expect(c.stdin).toBe('PROMPT');
        expect(c.args[c.args.indexOf('--model') + 1]).toBe(model);
        expect(c.args).toContain('--ephemeral');
        expect(c.args).not.toContain('--account');
        const second = (await ownJudgeOpts(tool, 'acct-2')).commandFor!('P').args;
        expect(second[second.indexOf('--account') + 1]).toBe('acct-2');
        expect(c.args.includes('antigravity')).toBe(tool === 'antigravity');
        expect(o.parse!('{"result":"{}","is_error":false}')).toMatchObject({ ok: true, text: '{}' });
        expect(o.parse!('{"result":"x","is_error":true,"dc_limit":{}}')).toMatchObject({ ok: false, error: 'rate limited' });
        expect(o.parse!('nothing')).toMatchObject({ ok: false, sawResult: false });
        expect(o.parse!('{"usage":{"input_tokens":1}')).toMatchObject({ sawResult: false });
      }
    } finally {
      if (before === undefined) delete process.env.DREAMCONTEXT_CLI; else process.env.DREAMCONTEXT_CLI = before;
    }
  });

  it('the judge stops before the bridge kills the hook, counted from the hook start', () => {
    expect(toolJudgeDeadline('codex', 100_000, 2_000)).toBe(98_000 + 15_000 - TOOL_HOOK_RESERVE_MS.codex);
    expect(toolJudgeDeadline('antigravity', 100_000, 2_000)).toBe(98_000 + 30_000 - TOOL_HOOK_RESERVE_MS.antigravity);
  });

  it('a command in a bridge chat knows its account; anywhere else there is none', () => {
    expect(sessionToolAccount({ DREAMCONTEXT_AGENT_TOOL: 'codex', DREAMCONTEXT_AGENT_ACCOUNT: 'acct-2' })).toBe('acct-2');
    expect(sessionToolAccount({ DREAMCONTEXT_AGENT_TOOL: 'codex', DREAMCONTEXT_AGENT_ACCOUNT: '' })).toBeNull();
    expect(sessionToolAccount({ DREAMCONTEXT_AGENT_ACCOUNT: 'acct-2' })).toBeNull();
  });

  it('a refusal the run states keeps its reason', () => {
    expect(toolJudgeCause('{}', 'Antigravity is signed out. Sign in from the model picker')).toBe('not signed in');
    expect(toolJudgeCause('{}', 'unexpected status 401 Unauthorized: Missing bearer')).toBe('not signed in');
    expect(toolJudgeCause('{"dc_capacity":{}}', 'x')).toBe('rate limited');
    expect(toolJudgeCause('{}', 'Run `dreamcontext install --tool codex --global` once')).toMatch(/^could not start: run `dreamcontext install/);
    expect(toolJudgeCause('{}', '')).toBe('no result');
  });

  // The judge as a real child: it prints its answer, then takes its time to close and clean up.
  const child = (js: string) => ({ graceful: true, cwd: home, commandFor: () => ({ file: process.execPath, args: ['-e', js], stdin: '' }), parse: (s: string) => ({ ok: s.includes('ANSWER'), text: s.trim(), costUsd: 0, sawResult: s.includes('ANSWER') || s.includes('NO'), isError: false, ...(s.includes('NO') ? { error: 'not signed in' } : {}) }) });

  it.skipIf(process.platform === 'win32')('an answer counts when printed, and the child still cleans up after it', async () => {
    const mark = join(home, 'cleaned');
    const t = Date.now();
    const r = await runJudge('p', Date.now() + 20_000, child(`console.log('ANSWER'); setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(mark)}, ''); }, 1500)`));
    expect(r).toMatchObject({ outcome: 'answered', text: 'ANSWER' });
    expect(existsSync(mark)).toBe(false);
    while (!existsSync(mark) && Date.now() - t < 15_000) await new Promise((x) => setTimeout(x, 50));
    expect(existsSync(mark)).toBe(true);
  }, 30_000);

  it.skipIf(process.platform === 'win32')('a late judge is asked to stop, so it cleans up; a stated refusal keeps its cause', async () => {
    const mark = join(home, 'stopped');
    const t = Date.now();
    const r = await runJudge('p', Date.now() + 3_000, child(`process.on('SIGTERM', () => { require('fs').writeFileSync(${JSON.stringify(mark)}, ''); process.exit(0); }); setInterval(() => {}, 1000)`));
    expect(r.outcome).toBe('timeout');
    while (!existsSync(mark) && Date.now() - t < 15_000) await new Promise((x) => setTimeout(x, 50));
    expect(existsSync(mark)).toBe(true);
    expect(await runJudge('p', Date.now() + 20_000, child(`console.log('NO'); process.exitCode = 1`))).toMatchObject({ outcome: 'failed', cause: 'not signed in' });
  }, 40_000);

  it.skipIf(process.platform === 'win32')('a caller that ends early asks its tool judge to stop, so it still cleans up', async () => {
    const mark = join(home, 'cut');
    const up = join(home, 'up');
    const run = runJudge('p', Date.now() + 20_000, child(`process.on('SIGTERM', () => { require('fs').writeFileSync(${JSON.stringify(mark)}, ''); process.exit(0); }); require('fs').writeFileSync(${JSON.stringify(up)}, ''); setInterval(() => {}, 1000)`));
    const until = async (f: string) => { const t = Date.now(); while (!existsSync(f) && Date.now() - t < 15_000) await new Promise((x) => setTimeout(x, 50)); };
    await until(up);
    killLiveJudges();
    expect(liveJudgeCount()).toBe(0);
    await until(mark);
    expect(existsSync(mark)).toBe(true);
    await run;
  }, 40_000);

  it('an ephemeral Codex run asks for a thread that is never stored, and changes no other request', async () => {
    const sent: unknown[] = [];
    const client = { request: (m: string, p: unknown) => { sent.push([m, p]); return Effect.succeed({}); }, raw: 'raw' };
    const c = await Effect.runPromise(withEphemeralThreads({ open: () => Effect.succeed(client) } as unknown as ClientFactory).open({} as never) as Effect.Effect<typeof client>);
    c.request('thread/start', { model: 'm' });
    c.request('turn/start', { threadId: 't' });
    expect(sent).toEqual([['thread/start', { model: 'm', ephemeral: true }], ['turn/start', { threadId: 't' }]]);
    expect(c.raw).toBe('raw');
  });

  it('an ephemeral Gemini run removes its own stored session and no other', () => {
    const id = '01a29c00-a3ad-7032-a9e5-c819d25c1916';
    const conv = join(antigravityProfileDir('acct-2', home), 'antigravity-acp', 'conversations');
    mkdirSync(conv, { recursive: true });
    for (const f of [`${id}.db`, `${id}.db-wal`, 'other.db']) writeFileSync(join(conv, f), '');
    recordThreadTurn(id, home, 'user', 'words', home, 'acct-2');
    const record = join(home, '.dreamcontext', 't3', 'threads', `${id}.jsonl`);
    expect(existsSync(record)).toBe(true);
    forgetThread(id, 'acct-2', home);
    expect([existsSync(join(conv, `${id}.db`)), existsSync(join(conv, `${id}.db-wal`)), existsSync(join(conv, 'other.db')), existsSync(record)]).toEqual([false, false, true, false]);
  });

  it("Haiku judges first; the tool's own model where Claude is not here or Haiku failed, never after a timeout", async () => {
    const turn = async (haiku: Partial<JudgeCall> | null, own: Partial<JudgeCall> = {}, left = 10_000) => {
      const ran: string[] = [];
      const j = toolJudgeOpts('codex', 'acct-2', {
        haiku: () => (haiku ? { MARK: 'haiku' } : null),
        own: async (_t, account) => { expect(account).toBe('acct-2'); return { model: 'own' }; },
        call: async (_p, _d, o) => {
          const isHaiku = o?.env?.MARK === 'haiku';
          ran.push(isHaiku ? 'haiku' : 'own');
          return { outcome: 'answered', text: '{}', usd: 0, ms: 1, ...(isHaiku ? haiku : own) } as JudgeCall;
        },
      });
      const r = await j.run('p', Date.now() + left);
      return { ran, by: j.ranBy(), outcome: r.outcome, cause: r.cause, j };
    };
    expect(await turn({})).toMatchObject({ ran: ['haiku'], by: 'claude', outcome: 'answered' });
    expect(await turn(null)).toMatchObject({ ran: ['own'], by: 'codex', outcome: 'answered' });
    for (const cause of ['claude not found on PATH', 'claude not signed in', 'rate limited', 'claude exited 1']) {
      expect(await turn({ outcome: 'failed', cause })).toMatchObject({ ran: ['haiku', 'own'], by: 'codex', outcome: 'answered' });
    }
    expect(await turn({ outcome: 'timeout' })).toMatchObject({ ran: ['haiku'], by: 'claude', outcome: 'timeout' });
    expect(await turn({ outcome: 'failed', cause: 'rate limited' }, {}, 500)).toMatchObject({ ran: ['haiku'], by: 'claude', cause: 'rate limited' });
    // Neither can run: the own model's cause stands, so the model-free rule answers.
    expect(await turn({ outcome: 'failed', cause: 'rate limited' }, { outcome: 'failed', cause: 'not signed in' }))
      .toMatchObject({ ran: ['haiku', 'own'], by: 'codex', outcome: 'failed', cause: 'not signed in' });
    // A retry in the same turn (an unreadable answer) stays with the judge that ran.
    const again = await turn({ outcome: 'failed', cause: 'x' });
    await again.j.run('p', Date.now() + 10_000);
    expect(again.ran).toEqual(['haiku', 'own', 'own']);
  });

  it("Haiku runs on the chat's Claude account, else on the start account, never on an owner-only one", () => {
    const h = mkdtempSync(join(tmpdir(), 'dc-haiku-env-'));
    try {
      expect(haikuEnv({ PATH: '/bin' }, h)).toBeNull();
      expect(haikuEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'k' }, h)).toMatchObject({ ANTHROPIC_API_KEY: 'k' });
      expect(haikuEnv({ CLAUDE_CONFIG_DIR: '/chat', DREAMCONTEXT_X: '1' }, h)).toMatchObject({ CLAUDE_CONFIG_DIR: '/chat' });
      const acct = (id: string, more: object) => ({ id, accountUuid: id, email: `${id}@x.y`, organizationUuid: 'o', organizationName: 'o', tier: 'max', configDir: sandboxDirFor(id, h), preferred: false, ...more });
      const signIn = (id: string) => { mkdirSync(sandboxDirFor(id, h), { recursive: true }); writeFileSync(join(sandboxDirFor(id, h), '.claude.json'), '{"oauthAccount":{"accountUuid":"u"}}'); };
      signIn('one'); signIn('two');
      writeClaudeAccounts([acct('two', {}), acct('one', { preferred: true })], h);
      expect(haikuEnv({}, h)?.CLAUDE_CONFIG_DIR).toBe(sandboxDirFor('one', h));
      writeClaudeAccounts([acct('two', {}), acct('one', { preferred: true, ownerOnly: true })], h);
      expect(haikuEnv({}, h)?.CLAUDE_CONFIG_DIR).toBe(sandboxDirFor('two', h));
      writeClaudeAccounts([acct('one', { preferred: true, ownerOnly: true })], h);
      expect(haikuEnv({}, h)).toBeNull();
      writeClaudeAccounts([acct('gone', { preferred: true })], h);
      expect(haikuEnv({}, h)).toBeNull();
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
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
