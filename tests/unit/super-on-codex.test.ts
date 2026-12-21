/** Track T W4: a Super Agent's delegated child on Codex, and the terminal on an account. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { delegateArgs } from '../../dashboard/src/components/sleepy/super/superHandover';
import { parseJob } from '../../src/lib/super/jobs.js';
import { codexLeanMcpArgs, codexStrictArgs, parseCodexMcpList } from '../../src/lib/t3-bridge/launch.js';
import { runT3Headless } from '../../src/lib/t3-bridge/run.js';
import { leanServerCommand } from '../../src/lib/super/lean-exec.js';
import { serverBehindLine } from '../../src/cli/commands/super.js';
import { codexHookCommand } from '../../src/lib/t3-bridge/codex-user-gate.js';
import { codexEnvGateGap, codexEnvGateReady } from '../../src/lib/t3-bridge/env-gate.js';
import { HEADLESS_ENVELOPES } from '../../src/lib/t3-bridge/headless-envelope.js';
import { bridgeChatScript } from '../../src/lib/t3-bridge/spawn.js';
import { codexExecLine } from '../../src/server/routes/agent-terminal.js';
import { codexTerminalEnv } from '../../src/lib/codex-accounts.js';

describe('a delegated job on Codex', () => {
  it('carries the tool from the verb to the window, and only a real tool', () => {
    const ok = parseJob({ prompt: 'Do it', tool: 'codex' });
    expect('job' in ok && ok.job.tool).toBe('codex');
    const plain = parseJob({ prompt: 'Do it' });
    expect('job' in plain && plain.job.tool).toBeUndefined();
    expect(parseJob({ prompt: 'Do it', tool: 'other' })).toEqual({ error: 'tool must be claude, codex or antigravity' });
    const agy = parseJob({ prompt: 'Do it', tool: 'antigravity' });
    expect('job' in agy && agy.job.tool).toBe('antigravity');
    const ad = delegateArgs({ prompt: 'Do it', tool: 'antigravity' });
    expect(ad.ok && ad.tool).toBe('antigravity');
    const d = delegateArgs({ prompt: 'Do it', tool: 'codex' });
    expect(d.ok && d.tool).toBe('codex');
    const none = delegateArgs({ prompt: 'Do it', tool: 'x' });
    expect(none.ok && none.tool).toBeUndefined();
  });

  it('never puts a token on a command line: the server starts from the 0600 file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-lean-'));
    const path = join(dir, 'lean.json');
    writeFileSync(path, JSON.stringify({ mcpServers: {
      slack: { command: 'npx', args: ['slack-mcp', '--key=SECRET-ARG'], env: { TOKEN: 'SECRET-ENV' } },
      remote: { url: 'https://example.test/mcp' },
      'bad name': { command: 'x' },
    } }));
    const out = codexLeanMcpArgs(path, { node: '/n', cli: '/c' });
    expect(out).toContain('mcp_servers.slack.command');
    expect(out).toContain('lean-exec');
    expect(out).not.toContain('SECRET');
    expect(out).not.toContain('npx');
    expect(out).not.toContain('remote');
    expect(out).not.toContain('bad name');
    expect(codexLeanMcpArgs(join(dir, 'missing.json'), { node: '/n', cli: '/c' })).toBe('');
    expect(leanServerCommand(path, 'slack')).toEqual({ command: 'npx', args: ['slack-mcp', '--key=SECRET-ARG'], env: { TOKEN: 'SECRET-ENV' } });
    expect(leanServerCommand(path, 'constructor')).toBeNull();
    expect(leanServerCommand(path, 'remote')).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  it('puts the subset before the variadic roots', () => {
    const script = bridgeChatScript({ tool: 'codex', model: 'gpt-5.6-terra', effort: '', mode: 'auto', pane: '11111111-2222-4333-8444-555555555555', resume: '', briefingArg: [], node: '/n', cli: '/c', mcpConfig: '/tmp/lean.json', extraRoots: ['/r'] })!;
    expect(script.indexOf('--mcp-config')).toBeGreaterThan(0);
    expect(script.indexOf('--mcp-config')).toBeLessThan(script.indexOf('--extra-root'));
  });

  it('keeps an OpenRouter id on Codex (live run 21 Dec: it was dropped for the default model), never on Claude', () => {
    const base = { effort: '', mode: 'auto', pane: '', resume: '', briefingArg: [], node: '/n', cli: '/c' };
    expect(bridgeChatScript({ ...base, tool: 'codex', model: 'deepseek/deepseek-v4.1-flash-1214' })).toContain('"--model" "deepseek/deepseek-v4.1-flash-1214"');
    expect(bridgeChatScript({ ...base, tool: 'claude', model: 'deepseek/deepseek-v4.1-flash-1214' })).not.toContain('deepseek');
  });
});

describe('a narrow Codex surface', () => {
  it('switches off every server Codex lists but its own, and web search', () => {
    const stdio = { type: 'stdio', command: '/opt/outer/bin/outer' };
    const listed = parseCodexMcpList(JSON.stringify([{ name: 'outer', enabled: true, transport: stdio }, { name: 'slack', enabled: true, transport: stdio }, { name: 'dreamcontext', enabled: true, transport: stdio }]));
    const out = codexStrictArgs(listed, ['dreamcontext', 'slack'])!;
    expect(out).toContain('mcp_servers.outer.enabled=false');
    expect(out).not.toContain('mcp_servers.slack');
    expect(out).not.toContain('mcp_servers.dreamcontext');
    expect(out).toContain('web_search');
    expect(HEADLESS_ENVELOPES.sleep.strict && HEADLESS_ENVELOPES.light.strict).toBe(true);
    // Owner 2026-11-26: a Super child gets the project's MCP set, on Codex too.
    expect(HEADLESS_ENVELOPES['super-child'].strict).toBeFalsy();
  });

  // A plugin's server (the ChatGPT app's cua_repl) is not in config.toml: `enabled=false` alone
  // made a table with no transport and codex-cli 0.164 refused to start ("invalid transport").
  it('switches a server off with the transport Codex listed, and leaves one already off alone', () => {
    const listed = parseCodexMcpList(JSON.stringify([
      { name: 'cua_repl', enabled: true, transport: { type: 'stdio', command: '/Apps/Chat.app/node', args: ['x'] } },
      { name: 'remote', enabled: true, transport: { type: 'streamable_http', url: 'https://mcp.example.test/mcp' } },
      { name: 'codex_app', enabled: false, transport: { type: 'stdio', command: '/plugins/launch' } },
    ]))!;
    const out = codexStrictArgs(listed, [])!;
    expect(out).toContain('mcp_servers.cua_repl.command="/Apps/Chat.app/node"');
    expect(out.indexOf('mcp_servers.cua_repl.command')).toBeLessThan(out.indexOf('mcp_servers.cua_repl.enabled=false'));
    expect(out).toContain('mcp_servers.remote.url="https://mcp.example.test/mcp"');
    expect(out).toContain('mcp_servers.remote.enabled=false');
    expect(out).not.toContain('codex_app');
  });

  it('refuses rather than leave a server on', () => {
    const on = (name: string) => ({ name, enabled: true, command: '/bin/x' });
    expect(codexStrictArgs(null, [])).toBeNull();
    expect(parseCodexMcpList('not json')).toBeNull();
    expect(parseCodexMcpList('[{"x":1}]')).toBeNull();
    // `-c` cannot address a dotted name (checked on codex-cli 0.164).
    expect(codexStrictArgs([on('my.server')], [])).toBeNull();
    expect(codexStrictArgs([on('my.server')], ['my.server'])).toContain('web_search');
    // On, with no transport to name: a switch-off would break Codex's config, so the run is refused.
    expect(codexStrictArgs([{ name: 'bare', enabled: true }], [])).toBeNull();
    // An absent `enabled` reads as on.
    expect(parseCodexMcpList('[{"name":"a"}]')).toEqual([{ name: 'a', enabled: true }]);
  });

  it('a strict surface whose servers cannot be read never starts Codex', async () => {
    const lines: string[] = [];
    const code = await runT3Headless({ cwd: tmpdir(), prompt: 'x', surface: 'light' }, { write: (l) => lines.push(l), env: {}, home: mkdtempSync(join(tmpdir(), 'dc-lean-')), brain: null, envGate: true, listMcp: () => null });
    expect(code).toBe(1);
    expect(lines.join('')).toContain('could not be switched off');
  });

  it('runs unattended only when Codex itself says the gate is live', () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-lean-'));
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'dc-lean-')));
    mkdirSync(join(home, '.codex'));
    mkdirSync(join(cwd, '.codex'));
    expect(codexEnvGateReady(cwd, home)).toBe(false);
    expect(codexEnvGateGap(cwd, home)).toMatch(/not on this Mac yet/);
    writeFileSync(join(cwd, '.codex', 'hooks.json'), '{"hooks":{"PreToolUse":[{"command":"dreamcontext hook pre-tool-use --format codex"}]}}');
    const says = (trustStatus: string, enabled = true) => () => [{ result: { data: [{ hooks: [{ key: 'k', eventName: 'preToolUse', handlerType: 'command', command: codexHookCommand('pre-tool-use'), source: 'project', sourcePath: join(cwd, '.codex', 'hooks.json'), enabled, currentHash: 'h', trustStatus }] }] } }];
    expect(codexEnvGateGap(cwd, home, () => true, null, says('trusted'))).toBeNull();
    // An edited hook, one Codex never trusted, one switched off, and hooks off altogether.
    for (const rpc of [says('modified'), says('untrusted'), says('trusted', false), () => [{ result: { data: [{ hooks: [] }] } }]]) expect(codexEnvGateGap(cwd, home, () => true, null, rpc)).toMatch(/approved here/);
    expect(codexEnvGateGap(cwd, home, () => true, null, () => null)).toMatch(/did not answer/);
    // An older global CLI refuses `--format`: Codex would go on with no gate.
    expect(codexEnvGateReady(cwd, home, () => false, null, says('trusted'))).toBe(false);
    expect(codexEnvGateGap(cwd, home, () => false, null, says('trusted'))).toMatch(/did not answer/);
  });
});

describe('the Codex terminal', () => {
  it('stays sandboxed whatever the chat was, and resumes its thread', () => {
    const line = codexExecLine({ model: 'gpt-5.6-terra', effort: 'high', resume: '019a0000-0000-7000-8000-000000000001', signedInFile: false, promptArg: '' });
    expect(line).toBe(`exec codex -m gpt-5.6-terra -c 'model_reasoning_effort="high"' -s workspace-write -a on-request resume 019a0000-0000-7000-8000-000000000001`);
    expect(line).not.toContain('dangerously');
  });

  it('runs on the account home, and #0 stays as it is', () => {
    const home = '/h';
    expect(codexTerminalEnv('', home)).toEqual({ env: {}, pre: [] });
    expect(codexTerminalEnv('primary', home)).toEqual({ env: {}, pre: [] });
    expect(codexTerminalEnv('../x', home)).toEqual({ env: {}, pre: [] });
    const acct = codexTerminalEnv('acct1', home);
    expect(acct.env.CODEX_HOME).toContain(join('codex-accounts', 'acct1'));
    expect(acct.pre).toContain('cli_auth_credentials_store="file"');
  });
});

describe('a delegate against an older server', () => {
  it('says so only when the running server is behind this CLI', () => {
    expect(serverBehindLine('0.36.11', '0.36.12')).toContain('runs 0.36.11, the installed dreamcontext is 0.36.12');
    expect(serverBehindLine('0.36.12', '0.36.12')).toBeNull();
    expect(serverBehindLine('0.36.13', '0.36.12')).toBeNull();
    expect(serverBehindLine(null, '0.36.12')).toBeNull();
  });
});
