/**
 * The per-tool model probes (model-listesi-abonelik plan, G1-G5, AC7, AC9): a fake child stands
 * in for `claude` and `codex app-server`. What is asserted is what the probe WRITES (one
 * initialize line, never a user message), its argv (no MCP, no session file, no settings), the
 * account env it launches with, and how each answer or failure is read.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setProbeSpawnerForTests, type ProbeSpawner } from '../../src/lib/model-probes/proc.js';
import {
  CLAUDE_INIT_LINE, CLAUDE_PROBE_ARGS, claudeProbeEnv, claudeRowsFromInit, probeClaudeModels,
} from '../../src/lib/model-probes/claude.js';
import { codexFloor, codexProbeLaunch, codexRowsFromList, probeCodexModels } from '../../src/lib/model-probes/codex.js';

/** The models[] Claude Code 2.1.332 answered on this Mac, 2026-11-29 (trimmed). */
const CLAUDE_MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' },
  { value: 'claude-opus-4-6', resolvedModel: 'claude-opus-4-6', displayName: 'Opus 4.6', supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
];

let home: string;
let calls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv; stdin: string[] }[];
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-probe-test-')); calls = []; });
afterEach(() => { setProbeSpawnerForTests(null); rmSync(home, { recursive: true, force: true }); });

/** A fake child that runs `script` (node) with each stdin line as `m`; it records what it got. */
function fake(script: string): ProbeSpawner {
  return (cmd, args, o) => {
    const rec = { cmd, args, env: o.env, stdin: [] as string[] };
    calls.push(rec);
    const src = `let buf='';process.stdin.on('data',(d)=>{buf+=d;let n;while((n=buf.indexOf('\\n'))>=0){const line=buf.slice(0,n);buf=buf.slice(n+1);const m=JSON.parse(line);process.stderr.write('');(function(m){${script}})(m);}});`;
    const child = spawn(process.execPath, ['-e', src], { cwd: o.cwd, env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'pipe'] });
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = ((chunk: string, ...rest: unknown[]) => { rec.stdin.push(String(chunk).trim()); return (write as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof child.stdin.write;
    return child;
  };
}

const out = (o: unknown): string => `process.stdout.write(${JSON.stringify(JSON.stringify(o) + '\n')});`;

describe('Claude probe', () => {
  it('G1/G2: writes exactly one initialize line, with no hooks, MCP or prompt, and runs with no MCP, settings or session file', async () => {
    const success = { type: 'control_response', response: { subtype: 'success', request_id: CLAUDE_INIT_LINE.request_id, response: {
      // A command description that says "rate limit" is free text in a good answer (AC7).
      commands: [{ name: 'usage', description: 'Show your plan usage and rate limit status' }],
      models: CLAUDE_MODELS, account: { email: 'someone@example.com', organization: 'Org', subscriptionType: 'Claude Max' }, claude_code_version: '2.1.332',
    } } };
    setProbeSpawnerForTests(fake(`${out({ type: 'system', subtype: 'hook_started' }).replace('hook_started', 'status')}${out(success)}`));
    const r = await probeClaudeModels('default', home, { timeoutMs: 5000 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.stdin).toEqual([JSON.stringify(CLAUDE_INIT_LINE)]);
    const line = JSON.parse(calls[0]!.stdin[0]!);
    expect(line.request).toEqual({ subtype: 'initialize' });
    expect(calls[0]!.args).toEqual([...CLAUDE_PROBE_ARGS]);
    expect(calls[0]!.args).toContain('--strict-mcp-config');
    expect(calls[0]!.args).toContain('--no-session-persistence');
    expect(calls[0]!.args).not.toContain('--mcp-config');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.toolVersion).toBe('2.1.332');
    expect(r.subscription).toBe('Claude Max');
    // G5: no email or organisation anywhere in what the catalog would keep.
    expect(JSON.stringify(r)).not.toMatch(/someone@example\.com|"Org"/);
  });

  it('C1: alias rows are current with the CLI label, default marks its row, exact ids are Legacy, efforts per model', () => {
    const rows = claudeRowsFromInit(CLAUDE_MODELS);
    expect(rows.map((r) => r.id)).toEqual(['opus', 'fable', 'sonnet', 'haiku', 'claude-haiku-4-5-20251001', 'claude-opus-4-6']);
    const opus = rows.find((r) => r.id === 'opus')!;
    expect(opus).toMatchObject({ label: 'Opus 5.5', resolvedId: 'claude-opus-5-5', isDefault: true, legacy: false });
    expect(rows.filter((r) => r.isDefault)).toHaveLength(1);
    expect(rows.find((r) => r.id === 'claude-opus-4-6')).toMatchObject({ legacy: true, efforts: ['low', 'medium', 'high', 'max'] });
    expect(rows.find((r) => r.id === 'claude-haiku-4-5-20251001')).toMatchObject({ legacy: true, efforts: [], label: 'Haiku 4.5' });
  });

  it('AC3: a new version the CLI names is the label, with no rebuild', () => {
    const rows = claudeRowsFromInit([{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', supportedEffortLevels: ['high'] }]);
    expect(rows[0]).toMatchObject({ id: 'opus', label: 'Opus 5.6', resolvedId: 'claude-opus-5-6' });
  });

  it('AC7: "No capacity available" in a non-success response is a capacity failure', async () => {
    const err = { type: 'control_response', response: { subtype: 'error', request_id: CLAUDE_INIT_LINE.request_id, error: 'No capacity available for this model' } };
    setProbeSpawnerForTests(fake(out(err)));
    expect(await probeClaudeModels('default', home, { timeoutMs: 5000 })).toEqual({ ok: false, error: 'capacity' });
  });

  it('AC7: a sign-in notice on stderr before exit is signed-out; silence is a timeout; zero models is a bad answer', async () => {
    setProbeSpawnerForTests(fake(`process.stderr.write('Not logged in · Please run /login\\n'); process.exit(1);`));
    expect(await probeClaudeModels('default', home, { timeoutMs: 5000 })).toEqual({ ok: false, error: 'signed-out' });
    setProbeSpawnerForTests(fake(''));
    expect(await probeClaudeModels('default', home, { timeoutMs: 300 })).toEqual({ ok: false, error: 'timeout' });
    const empty = { type: 'control_response', response: { subtype: 'success', request_id: CLAUDE_INIT_LINE.request_id, response: { models: [{ value: 'bad id with spaces' }] } } };
    setProbeSpawnerForTests(fake(out(empty)));
    expect(await probeClaudeModels('default', home, { timeoutMs: 5000 })).toEqual({ ok: false, error: 'bad-answer' });
  });

  it('G3: the machine account never inherits a CLAUDE_CONFIG_DIR (absent, not merely undefined)', () => {
    const env = claudeProbeEnv('default', home, { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/somewhere/else' });
    expect('CLAUDE_CONFIG_DIR' in env).toBe(false);
    // Account #0 registered under its own id resolves to the real home too.
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'claude-accounts.json'), JSON.stringify({ accounts: [{ id: 'acct-zero', configDir: null, preferred: true }] }));
    const env0 = claudeProbeEnv('acct-zero', home, { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/somewhere/else' });
    expect('CLAUDE_CONFIG_DIR' in env0).toBe(false);
  });
});

describe('Codex probe', () => {
  const PAGE1 = { data: [
    { id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
    { id: 'secret', model: 'secret', displayName: 'Hidden', hidden: true, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
  ], nextCursor: 'p2' };
  const PAGE2 = { data: [
    { id: 'gpt-5.6-terra', model: 'gpt-5.6-terra', displayName: 'GPT-5.6-Terra', hidden: false, isDefault: false, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }] },
  ], nextCursor: null };
  const server = `
    if (m.method === 'initialize') ${out({ jsonrpc: '2.0', id: 1, result: { userAgent: 'codex_cli_rs/0.164.0 (Mac OS)' } })}
    if (m.method === 'model/list' && !m.params.cursor) ${out({ jsonrpc: '2.0', id: 2, result: PAGE1 })}
    if (m.method === 'model/list' && m.params.cursor === 'p2') ${out({ jsonrpc: '2.0', id: 3, result: PAGE2 })}
  `;

  it('G1: initialize, initialized, then model/list pages, nothing else; hidden rows dropped, ultra kept', async () => {
    setProbeSpawnerForTests(fake(server));
    const r = await probeCodexModels('primary', home, { timeoutMs: 5000 });
    expect(calls[0]!.stdin.map((l) => JSON.parse(l).method)).toEqual(['initialize', 'initialized', 'model/list', 'model/list']);
    expect(calls[0]!.args.slice(-3)).toEqual(['-c', 'mcp_servers={}', 'app-server']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.toolVersion).toBe('0.164.0');
    expect(r.models.map((m) => m.id)).toEqual(['gpt-6-luna', 'gpt-5.6-terra']);
    expect(r.models[0]).toMatchObject({ isDefault: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' });
    expect(r.models[1]!.efforts).toContain('ultra');
  });

  it('AC7: a JSON-RPC error that names a rate limit is capacity; a hidden-only list is a bad answer', async () => {
    setProbeSpawnerForTests(fake(`if (m.method === 'initialize') ${out({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'rate limit reached (429)' } })}`));
    expect(await probeCodexModels('primary', home, { timeoutMs: 5000 })).toEqual({ ok: false, error: 'capacity' });
    expect(codexRowsFromList([{ id: 'x', model: 'x', hidden: true }])).toEqual([]);
  });

  it('G3: #0 drops an inherited CODEX_HOME; another account runs on its own home with the file store', () => {
    const p = codexProbeLaunch('primary', home, { PATH: '/usr/bin', CODEX_HOME: '/elsewhere' });
    expect('CODEX_HOME' in p.env).toBe(false);
    const a = codexProbeLaunch('acct-2', home, { PATH: '/usr/bin' });
    expect(a.env.CODEX_HOME).toBe(join(home, '.dreamcontext', 'codex-accounts', 'acct-2'));
    expect(a.args).toEqual(['-c', 'cli_auth_credentials_store="file"', '-c', 'mcp_servers={}', 'app-server']);
  });

  it('D7: the offline floor is the account\'s own models_cache.json, with Codex\'s fetch time', () => {
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(join(home, '.codex', 'models_cache.json'), JSON.stringify({ fetched_at: '2026-11-29T10:00:00Z', models: [{ slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', supported_reasoning_levels: [{ effort: 'high' }] }] }));
    const f = codexFloor('primary', home);
    expect(f).toMatchObject({ source: 'tool-cache', checkedAt: Date.parse('2026-11-29T10:00:00Z') });
    expect(f.models.map((m) => m.id)).toEqual(['gpt-6-luna']);
  });
});
