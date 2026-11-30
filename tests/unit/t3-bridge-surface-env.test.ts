/**
 * The surface env and the start rule (plan gemini-esitlik D18, C5, S1; W1 Lane B):
 *  - the bridge and `t3-run` write DREAMCONTEXT_SURFACE on every start, always overwriting an
 *    inherited value, so a `dreamcontext ask` started from a chat runs under its own policy;
 *  - two sessions at once each carry their own value;
 *  - a malformed value reads as SHORT_READ_POLICY;
 *  - a Gemini start whose gate hook could not be set up is refused, except an interactive full
 *    Bypass, which starts at `default` with the notice;
 *  - MCP servers are offered on Gemini only when the policy has `mcp: true`;
 *  - `t3-run --prompt-file` reads `~/` and relative paths, and says which file it could not read.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SHORT_READ_POLICY, SURFACE_ENV, type SurfacePolicy } from '../../src/lib/agent-runtime/contract.js';
import { baselineOf, parseSurfacePolicy } from '../../src/lib/agent-runtime/core/surface-policy.js';
import { antigravityProfileDir } from '../../src/lib/antigravity-accounts.js';
import { geminiReadOnlyText, readOnlyAllows, runPolicy, runT3Headless } from '../../src/lib/t3-bridge/run.js';
import { GEMINI_GATE_LOSS_NOTICE, bridgePolicy, gateStartRule, instanceOffersMcp, runBridgeStdio } from '../../src/lib/t3-bridge/stdio.js';
import { bridgeToolOf, readPromptFile } from '../../src/cli/commands/t3-chat.js';
import { loadFixture, policyFor, replayFactory } from './t3-bridge/replay-harness.js';

const FORGED = JSON.stringify({ ...SHORT_READ_POLICY, surface: 'chat', run: 'interactive', write: { scope: 'any', allow: [] }, shell: { base: 'all', allow: [] }, network: true, mcp: true, unlisted: 'allow' });

describe('DREAMCONTEXT_SURFACE is always overwritten (t3-run)', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-surface-env-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  const codexRun = async (surface: 'automation' | 'light', env: NodeJS.ProcessEnv): Promise<void> => {
    const f = loadFixture('tool_call_read_only_on_request');
    await runT3Headless(
      { cwd: f.workspace, prompt: f.prompt, surface, model: f.model },
      // `listMcp`: a strict surface (light) asks Codex which servers exist; none here.
      { write: () => undefined, env, home, brain: null, envGate: true, listMcp: () => [], clientFactory: replayFactory(f.transcript), runtimePolicyOverride: policyFor(f) },
    );
  };

  it('an inherited (forged) value is replaced by the run\'s own policy, computed from its flags', async () => {
    const env: NodeJS.ProcessEnv = { [SURFACE_ENV]: FORGED };
    await codexRun('light', env);
    const set = parseSurfacePolicy(env[SURFACE_ENV]);
    expect(set).toEqual({ ...SHORT_READ_POLICY, surface: 'light' });
    expect(env[SURFACE_ENV]).not.toBe(FORGED);
  }, 40_000);

  it('two runs at once each carry their own value', async () => {
    const a: NodeJS.ProcessEnv = {};
    const b: NodeJS.ProcessEnv = { [SURFACE_ENV]: FORGED };
    await Promise.all([codexRun('light', a), codexRun('automation', b)]);
    const pa = parseSurfacePolicy(a[SURFACE_ENV]);
    const pb = parseSurfacePolicy(b[SURFACE_ENV]);
    expect(pa.surface).toBe('light');
    expect(pb.surface).toBe('automation');
    expect(pa).not.toEqual(pb);
    expect(pb).toEqual(runPolicy({ surface: 'automation', cwd: loadFixture('tool_call_read_only_on_request').workspace }));
  }, 60_000);

  it('a malformed or out-of-schema value reads as SHORT_READ_POLICY', () => {
    expect(parseSurfacePolicy('{not json')).toEqual(SHORT_READ_POLICY);
    expect(parseSurfacePolicy(JSON.stringify({ surface: 'chat' }))).toEqual(SHORT_READ_POLICY);
    expect(parseSurfacePolicy(undefined)).toEqual(SHORT_READ_POLICY);
  });

  it('a short surface run computes SHORT_READ_POLICY, never a chat value', () => {
    for (const surface of ['ask', 'light', 'approval-question', 'board-quick'] as const) {
      expect(runPolicy({ surface, cwd: '/tmp/project' }), surface).toEqual({ ...SHORT_READ_POLICY, surface });
    }
  });
});

describe('the bridge policy and its MCP offer', () => {
  it('a start with no policy given is the chat row of its mode (SHORT_READ_POLICY until W2 derives chat)', () => {
    const p = bridgePolicy({ mode: 'auto', cwd: '/tmp/project' });
    expect(p.surface).toBe('chat');
    expect(parseSurfacePolicy(JSON.stringify(p))).toEqual(p);
    const given = baselineOf('bypassPermissions', 'interactive', 'chat');
    expect(bridgePolicy({ mode: 'auto', cwd: '/tmp/project', surface: given })).toBe(given);
  });

  it('Gemini offers MCP servers only when the given policy has mcp: true', () => {
    const on = baselineOf('bypassPermissions', 'interactive', 'chat');
    const off = baselineOf('auto', 'interactive', 'chat');
    expect(instanceOffersMcp({ surface: on }, on)).toBe(true);
    expect(instanceOffersMcp({ surface: off }, off)).toBe(false);
    expect(instanceOffersMcp({ surface: SHORT_READ_POLICY }, SHORT_READ_POLICY)).toBe(false);
    const sleep = runPolicy({ surface: 'sleep', cwd: '/tmp/project' });
    expect(instanceOffersMcp({ surface: sleep }, sleep)).toBe(false);
    // No policy handed in (an older server's line): the short policy, so no MCP (W2).
    expect(instanceOffersMcp({}, SHORT_READ_POLICY)).toBe(false);
  });
});

describe('S1: no gate, no start (one exception)', () => {
  const lost = { ok: false as const, reason: 'the profile folder is not a plain folder' };
  const rule = (policy: SurfacePolicy, unattended = false) => gateStartRule({ gate: lost, policy, fullBypass: policy.write.scope === 'any' && policy.unlisted === 'allow' && !policy.readDeny && !policy.denied.length, unattended, label: 'Antigravity' });

  it('refuses every run kind whose gate is missing: chat at Auto and at default, a Super child, a headless step', () => {
    for (const p of [baselineOf('auto', 'interactive', 'chat'), baselineOf('default', 'interactive', 'card-chat'), baselineOf('auto', 'supervised', 'super-child'), baselineOf('bypassPermissions', 'supervised', 'super-child'), baselineOf('bypassPermissions', 'headless', 'task-step'), SHORT_READ_POLICY]) {
      const r = rule(p);
      expect('refuse' in r, `${p.surface} ${p.run}`).toBe(true);
      if ('refuse' in r) expect(r.refuse).toContain('write gate could not be set up');
    }
  });

  it('starts an interactive full Bypass at default, with the notice; never when unattended', () => {
    const bypass = baselineOf('bypassPermissions', 'interactive', 'chat');
    expect(rule(bypass)).toEqual({ degrade: true, notice: GEMINI_GATE_LOSS_NOTICE });
    expect('refuse' in rule(bypass, true)).toBe(true);
    expect(GEMINI_GATE_LOSS_NOTICE).toBe("Gemini'nin kapısı kurulamadı: okumalar ve web serbest, her düzenleme ve komut sana sorulur.");
    expect(GEMINI_GATE_LOSS_NOTICE).not.toContain('—');
  });

  it('a set-up gate changes nothing', () => {
    expect(gateStartRule({ gate: { ok: true }, policy: SHORT_READ_POLICY, fullBypass: false, label: 'Antigravity' })).toEqual({ degrade: false, notice: null });
    expect(gateStartRule({ gate: null, policy: SHORT_READ_POLICY, fullBypass: false, label: 'Codex' })).toEqual({ degrade: false, notice: null });
  });

  describe('through the bridge', () => {
    let home: string;
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), 'dc-gate-missing-'));
      // The profile's `config` is a file: the gate hook cannot be written.
      const profile = antigravityProfileDir('primary', home);
      mkdirSync(profile, { recursive: true });
      writeFileSync(join(profile, 'config'), 'not a folder');
    });
    afterEach(() => { rmSync(home, { recursive: true, force: true }); });

    it('a chat at Auto is refused before any agent starts, with the reason', async () => {
      const frames: Record<string, unknown>[] = [];
      const cwd = join(home, 'project');
      mkdirSync(cwd, { recursive: true });
      const input = new PassThrough();
      const code = await runBridgeStdio(
        { tool: 'antigravity', cwd, model: '', mode: 'auto', paneId: 'p', surface: baselineOf('auto', 'interactive', 'chat') },
        { input, write: (l) => frames.push(JSON.parse(l) as Record<string, unknown>), env: {}, home },
      );
      expect(code).toBe(1);
      const result = frames.find((f) => f.type === 'result')!;
      expect(String(result.result)).toContain('write gate could not be set up');
    });
  });
});

describe('Gemini read-only runs enforce their policy (D18)', () => {
  const scope = (policy: SurfacePolicy) => ({ tool: 'antigravity' as const, policy, env: { PATH: '/usr/bin:/bin' }, places: ['/tmp/project'], cwd: '/tmp/project' });

  it('a short surface reads inside the working folder only, never a credential, and runs no command', () => {
    const s = scope(SHORT_READ_POLICY);
    expect(readOnlyAllows('Read', { file_path: '/tmp/project/README.md' }, s)).toBe(true);
    expect(readOnlyAllows('Grep', { pattern: 'x' }, s)).toBe(true);
    expect(readOnlyAllows('Read', { file_path: '/tmp/other/README.md' }, s)).toBe(false);
    expect(readOnlyAllows('Read', { file_path: '/tmp/project/.env' }, s)).toBe(false);
    expect(readOnlyAllows('Bash', { command: 'cat README.md' }, s)).toBe(false);
    expect(readOnlyAllows('Edit', { file_path: '/tmp/project/a' }, s)).toBe(false);
    expect(readOnlyAllows('mcp__dreamcontext', {}, s)).toBe(false);
    expect(geminiReadOnlyText(SHORT_READ_POLICY)).not.toMatch(/\bgit\b/);
  });

  it('a reads policy runs the read set, never git, and nothing with a PATH an agent could write', () => {
    const reads = baselineOf('auto', 'headless', 'automation');
    const s = scope(reads);
    expect(readOnlyAllows('Bash', { command: 'cat README.md' }, s)).toBe(true);
    expect(readOnlyAllows('Bash', { command: 'git status' }, s)).toBe(false);
    expect(readOnlyAllows('Bash', { command: '/usr/bin/git log' }, s)).toBe(false);
    expect(readOnlyAllows('Bash', { command: 'cat README.md' }, { ...s, env: { PATH: '/tmp/project/bin:/usr/bin' } })).toBe(false);
    expect(readOnlyAllows('Bash', { command: 'cat README.md' }, { ...s, env: { PATH: ':/usr/bin' } })).toBe(false);
  });

  it('a read is judged where it really is: a link in the working folder to a credential folder is refused', () => {
    const root = mkdtempSync(join(tmpdir(), 'dc-read-real-'));
    try {
      const project = join(root, 'project');
      const fakeHome = join(root, 'home');
      mkdirSync(join(fakeHome, '.aws'), { recursive: true });
      writeFileSync(join(fakeHome, '.aws', 'credentials'), 'x');
      mkdirSync(join(root, 'elsewhere'), { recursive: true });
      writeFileSync(join(root, 'elsewhere', 'notes.md'), 'x');
      mkdirSync(project, { recursive: true });
      symlinkSync(join(fakeHome, '.aws'), join(project, 'aws-link'));
      symlinkSync(join(root, 'elsewhere'), join(project, 'out-link'));
      writeFileSync(join(project, 'README.md'), 'x');
      const policy: SurfacePolicy = { ...SHORT_READ_POLICY, readDeny: { homeDirs: [join(fakeHome, '.aws')], homeFiles: [], anywhere: ['**/.env*'] } };
      const s = { tool: 'antigravity' as const, policy, env: { PATH: '/usr/bin:/bin' }, places: [project], cwd: project };
      expect(readOnlyAllows('Read', { file_path: join(project, 'README.md') }, s)).toBe(true);
      // Inside the folder by spelling, a credential folder by location: refused by the deny.
      expect(readOnlyAllows('Read', { file_path: join(project, 'aws-link', 'credentials') }, s)).toBe(false);
      // The same with read: anywhere, where only the deny stands.
      expect(readOnlyAllows('Read', { file_path: join(project, 'aws-link', 'credentials') }, { ...s, policy: { ...policy, read: 'anywhere' } })).toBe(false);
      // Inside by spelling, outside by location: refused by the read-cwd rule.
      expect(readOnlyAllows('Read', { file_path: join(project, 'out-link', 'notes.md') }, s)).toBe(false);
      expect(readOnlyAllows('LS', { path: join(project, 'out-link') }, s)).toBe(false);
      // An absolute glob is the search's root.
      expect(readOnlyAllows('Glob', { pattern: `${join(fakeHome, '.aws')}/**` }, s)).toBe(false);
      // P3: a search over a folder holding a link into a denied place is refused (the one tree
      // check counts the link as denied, whatever the pattern); a clean folder is searched.
      expect(readOnlyAllows('Glob', { pattern: `${project}/**/*.md` }, s)).toBe(false);
      mkdirSync(join(project, 'docs'));
      writeFileSync(join(project, 'docs', 'a.md'), 'x');
      expect(readOnlyAllows('Glob', { pattern: `${join(project, 'docs')}/**/*.md` }, s)).toBe(true);
      // Every place the call names is judged, not only its first key.
      expect(readOnlyAllows('Grep', { pattern: 'x', path: join(project, 'docs'), SearchPath: join(fakeHome, '.aws') }, s)).toBe(false);
      expect(readOnlyAllows('Grep', { pattern: 'x', glob: `${join(root, 'elsewhere')}/*.md` }, s)).toBe(false);
      // A read tool whose path cannot be found is refused (S9).
      expect(readOnlyAllows('Read', {}, s)).toBe(false);
      expect(readOnlyAllows('Read', { file_path: 42 }, s)).toBe(false);
      expect(readOnlyAllows('Grep', null, s)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('an allow rule never admits git on Gemini (R1), by name or by a path', () => {
    const p = { ...baselineOf('auto', 'headless', 'task-step'), shell: { base: 'none' as const, allow: ['git diff', 'git'] } };
    const s = scope(p);
    expect(readOnlyAllows('Bash', { command: 'git diff' }, s)).toBe(false);
    expect(readOnlyAllows('Bash', { command: 'git status' }, s)).toBe(false);
    expect(readOnlyAllows('Bash', { command: '/usr/bin/git diff' }, s)).toBe(false);
  });

  it('an allowed prefix admits exactly one plain command', () => {
    const p = { ...baselineOf('auto', 'headless', 'task-step'), shell: { base: 'none' as const, allow: ['dreamcontext tasks deliver'] } };
    const s = scope(p);
    expect(readOnlyAllows('Bash', { command: 'dreamcontext tasks deliver t1' }, s)).toBe(true);
    expect(readOnlyAllows('Bash', { command: 'dreamcontext tasks deliver t1; touch x' }, s)).toBe(false);
    expect(readOnlyAllows('Bash', { command: '/usr/local/bin/dreamcontext tasks deliver t1' }, s)).toBe(false);
  });

  it('Codex keeps its read-only rule unchanged (D7)', () => {
    expect(readOnlyAllows('Bash', { command: 'git status' })).toBe(true);
    expect(readOnlyAllows('Read', { file_path: '/anywhere' })).toBe(true);
  });
});

describe('t3-run and t3-chat flags', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-prompt-file-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  it('--tool gemini is the alias of antigravity', () => {
    expect(bridgeToolOf('gemini')).toBe('antigravity');
    expect(bridgeToolOf('antigravity')).toBe('antigravity');
    expect(bridgeToolOf('codex')).toBe('codex');
  });

  it('--prompt-file reads an absolute, a ~/ and a relative path, and names the file it cannot read', () => {
    writeFileSync(join(home, 'turn.txt'), 'Say OK.');
    expect(readPromptFile(join(home, 'turn.txt'))).toEqual({ prompt: 'Say OK.' });
    expect(readPromptFile('~/turn.txt', { home })).toEqual({ prompt: 'Say OK.' });
    expect(readPromptFile('turn.txt', { cwd: home })).toEqual({ prompt: 'Say OK.' });
    const missing = readPromptFile('~/nope.txt', { home });
    expect('error' in missing && missing.error).toContain(join(home, 'nope.txt'));
    expect('error' in missing && missing.error).toContain('ENOENT');
    writeFileSync(join(home, 'empty.txt'), '  \n');
    expect('error' in readPromptFile(join(home, 'empty.txt'))).toBe(true);
  });
});
