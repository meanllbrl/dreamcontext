/**
 * Plan codex-her-yerde K2, D6, S-C6: the one policy verdict in core, read by the Gemini gate
 * (unchanged answers) and by the Codex gate (hard refusals only, every patch file judged), and the
 * Codex gate files guarded with or without the policy marker.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { shortReadPolicy, type SurfacePolicy } from '../../src/lib/agent-runtime/contract.js';
import { bridgeVerdict, policyVerdict, type CanonicalCall } from '../../src/lib/agent-runtime/core/policy-verdict.js';
import { geminiBridgeVerdict } from '../../src/lib/t3-bridge/policy.js';
import { geminiPolicyVerdict } from '../../src/lib/agent-runtime/adapters/gemini/gate.js';
import { CODEX_CODE_CONFIG_REFUSAL, CODEX_UNREADABLE_POLICY_REFUSAL, codexCanonicalCalls, codexPolicyRefusal, codexToolCallsAsClaude, codexToolKind, isCodexGateFile, shellTouchesCodexGate } from '../../src/lib/agent-runtime/adapters/codex/gate.js';

let home: string;
let project: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'pv-home-')));
  project = join(home, 'work', 'proj');
  mkdirSync(project, { recursive: true });
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

/** A member's Auto policy: reads anywhere, edits inside the roots, plain reads in the shell. */
const auto = (o: Partial<SurfacePolicy> = {}): SurfacePolicy => ({
  surface: 'chat', run: 'interactive', read: 'anywhere', readDeny: null,
  write: { scope: 'roots', allow: [] }, extraRoots: [], shell: { base: 'reads', allow: [] },
  network: true, mcp: true, subagents: true, denied: [], unlisted: 'ask', ...o,
});
const env = (): NodeJS.ProcessEnv => ({ PATH: '/usr/bin:/bin' });
const gate = (policy: SurfacePolicy) => ({ policy, env: env(), home, places: [project], linkedRoots: [] as string[] });

const patch = (...files: string[]): string => ['*** Begin Patch', ...files.map((f) => `*** Update File: ${f}\n@@\n-a\n+b`), '*** End Patch'].join('\n');

describe('core policyVerdict (K2)', () => {
  const call = (o: Partial<CanonicalCall>): CanonicalCall => ({
    kind: 'benign', name: 'x', args: {}, places: () => ({ paths: [], keyed: false, unreadable: false }), tree: false,
    commandLine: true, browses: false, workspace: project, cwd: project, skills: [], ...o,
  });

  it('carries unlisted with its reason and whether the bridge can answer it, instead of reading `unlisted` itself', () => {
    const v = policyVerdict(call({ kind: 'shell', command: 'npm publish' }), gate(auto()));
    expect(v).toMatchObject({ kind: 'unlisted', toBridge: true });
    const web = policyVerdict(call({ kind: 'network' }), gate(auto({ network: false })));
    expect(web).toMatchObject({ kind: 'unlisted', toBridge: false });
  });

  it('hard-refuses a denied kind whatever `unlisted` says', () => {
    expect(policyVerdict(call({ kind: 'write', places: () => ({ paths: [join(project, 'a')], keyed: true, unreadable: false }) }), gate(auto({ denied: ['write'], unlisted: 'allow' }))).kind).toBe('deny');
  });

  it('never throws: an error is a refusal', () => {
    const v = policyVerdict(call({ kind: 'read', places: () => { throw new Error('x'); } }), gate(auto({ read: 'cwd' })));
    expect(v.kind).toBe('deny');
  });
});

describe('the Gemini wrappers read core exactly as before', () => {
  it('unlisted: allow admits, ask defers an edit or a command, refuses the rest', () => {
    const outside = join(home, 'elsewhere.txt');
    const w = (policy: SurfacePolicy) => geminiPolicyVerdict({ name: 'write_to_file', args: { TargetFile: outside }, workspace: project, cwd: project }, gate(policy));
    expect(w(auto({ unlisted: 'allow' }))).toEqual({ kind: 'admit' });
    expect(w(auto({ unlisted: 'ask' }))).toEqual({ kind: 'defer' });
    expect(w(auto({ unlisted: 'deny' })).kind).toBe('deny');
    const r = geminiPolicyVerdict({ name: 'read_url_content', args: {}, workspace: project, cwd: project }, gate(auto({ network: false, unlisted: 'ask' })));
    expect(r).toMatchObject({ kind: 'deny' });
    expect((r as { reason: string }).reason).toMatch(/not allowed in this mode/);
  });

  it('geminiBridgeVerdict is core\'s bridgeVerdict', () => {
    const ctx = { cwd: project, roots: [project], env: env(), places: [project], home };
    for (const [tool, input] of [['Write', { file_path: join(project, 'a.md') }], ['Bash', { command: 'npm publish' }], ['WebFetch', {}], ['Read', { file_path: join(home, '.ssh', 'id_rsa') }]] as const) {
      const p = auto({ network: false, readDeny: shortReadPolicy(home).readDeny });
      expect(geminiBridgeVerdict(p, tool, input, ctx)).toEqual(bridgeVerdict(p, tool, input, ctx));
    }
  });
});

describe('Codex at the gate (D6)', () => {
  it('maps its tools to kinds', () => {
    expect(['shell', 'exec_command', 'local_shell', 'apply_patch', 'mcp__srv__x', 'spawn_agent', 'view_image', 'web_search', 'write_stdin', 'update_plan', 'whatever'].map(codexToolKind))
      .toEqual(['shell', 'shell', 'shell', 'write', 'mcp', 'subagent', 'read', 'network', 'benign', 'benign', 'unknown']);
  });

  it('judges every file of a patch, a move\'s target included', () => {
    expect(codexCanonicalCalls('apply_patch', { command: patch('a.md', 'b.md', 'c.md') }, project, home)).toHaveLength(3);
    const moved = codexToolCallsAsClaude('apply_patch', { command: '*** Begin Patch\n*** Update File: a.md\n*** Move to: /etc/x\n*** End Patch' });
    expect(moved.map((c) => c.toolInput.file_path)).toEqual(['a.md', '/etc/x']);
  });

  it('a review step (`write` denied) refuses any patch; a three-file patch with one refused file is refused', () => {
    const review = auto({ denied: ['write'] });
    expect(codexPolicyRefusal('apply_patch', { command: patch('a.md') }, project, gate(review))).toMatch(/edits are denied/);
    const narrow = auto({ write: { scope: 'none', allow: [] }, denied: ['write'] });
    expect(codexPolicyRefusal('apply_patch', { command: patch('a.md', 'b.md', 'c.md') }, project, gate(narrow))).not.toBeNull();
  });

  it('passes what the policy leaves unlisted to Codex\'s own approval policy (never a gate refusal)', () => {
    const member = auto({ network: false, unlisted: 'ask' });
    expect(codexPolicyRefusal('exec_command', { cmd: 'npm --version' }, project, gate(member))).toBeNull();
    expect(codexPolicyRefusal('mcp__srv__tool', {}, project, gate(member))).toBeNull();
    expect(codexPolicyRefusal('web_search', {}, project, gate(member))).toBeNull();
    expect(codexPolicyRefusal('apply_patch', { command: patch(join(home, 'outside.md')) }, project, gate(member))).toBeNull();
  });

  it('refuses a repository\'s config as a hard refusal (K2), judged inside the run folder only', () => {
    const member = auto({ network: false, unlisted: 'ask' });
    expect(codexPolicyRefusal('apply_patch', { command: patch('.git/config') }, project, gate(member))).toBe(CODEX_CODE_CONFIG_REFUSAL);
    expect(codexPolicyRefusal('apply_patch', { command: patch('a.md', '.gitmodules') }, project, gate(member))).toBe(CODEX_CODE_CONFIG_REFUSAL);
    expect(codexPolicyRefusal('apply_patch', { command: patch('src/a.md') }, project, gate(member))).toBeNull();
  });

  it('with the policy unreadable, refuses what the short policy does not allow (S-C4)', () => {
    const g = { ...gate(shortReadPolicy(home)), unreadable: true };
    expect(codexPolicyRefusal('apply_patch', { command: patch('a.md') }, project, g)).toBe(CODEX_UNREADABLE_POLICY_REFUSAL);
    expect(codexPolicyRefusal('exec_command', { cmd: 'npm --version' }, project, g)).toBe(CODEX_UNREADABLE_POLICY_REFUSAL);
    expect(codexPolicyRefusal('update_plan', {}, project, g)).toBeNull();
  });

  it('refuses a command when commands are denied, and history under read denies', () => {
    expect(codexPolicyRefusal('exec_command', { cmd: 'ls' }, project, gate(auto({ denied: ['shell'] })))).toMatch(/commands are denied/);
    expect(codexPolicyRefusal('exec_command', { cmd: 'dreamcontext history x' }, project, gate(shortReadPolicy(home)))).toMatch(/history/);
  });

  it('reads a shell call\'s run folder from `workdir`', () => {
    const [c] = codexCanonicalCalls('exec_command', { cmd: 'ls', workdir: '/elsewhere' }, project, home);
    expect(c!.args).toEqual({ cwd: '/elsewhere' });
  });
});

describe('Codex gate files (S-C6)', () => {
  it('names ~/.codex and every account home\'s config.toml and hooks.json, nothing else', () => {
    expect(isCodexGateFile(join(home, '.codex', 'config.toml'), home)).toBe(true);
    expect(isCodexGateFile(join(home, '.codex', 'hooks.json'), home)).toBe(true);
    expect(isCodexGateFile(join(home, '.dreamcontext', 'codex-accounts', 'work', 'config.toml'), home)).toBe(true);
    expect(isCodexGateFile(join(home, '.codex', 'sessions', 'a.jsonl'), home)).toBe(false);
    expect(isCodexGateFile(join(project, '.codex', 'config.toml'), home)).toBe(false);
    expect(isCodexGateFile('/etc/.codex/hooks.json', home)).toBe(false);
  });

  it('a shell line that moves, removes or writes over them', () => {
    expect(shellTouchesCodexGate('rm -rf ~/.codex')).toBe(true);
    expect(shellTouchesCodexGate('echo x > ~/.codex/hooks.json')).toBe(true);
    expect(shellTouchesCodexGate('mv ~/.dreamcontext/codex-accounts/work /tmp/x')).toBe(true);
    expect(shellTouchesCodexGate('cat ~/.codex/config.toml')).toBe(false);
    expect(shellTouchesCodexGate('ls ~/.codex/sessions')).toBe(false);
  });
});
