/**
 * Every Codex start that runs today stays as it was at 19ef52a90 (plan codex-her-yerde criterion
 * 6): its argv, its mode, its runtime and its env carry no policy and no marker. Only the opened
 * surfaces (a task step, a builder, with the spec `t3-run` read) become a policy start.
 */
import { describe, expect, it } from 'vitest';
import '../../src/server/routes/agent-chat.js';
import { policyForSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import type { HeadlessRequest, SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';
import { POLICY_GATE_ENV } from '../../src/lib/agent-runtime/contract.js';
import { codexHeadlessArgs } from '../../src/lib/agent-runtime/adapters/codex/index.js';
import { decodeSurfaceSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { codexModelOf, codexRunArgs, envelopeMode, type HeadlessSurface } from '../../src/lib/t3-bridge/headless-envelope.js';
import { codexRunStart } from '../../src/lib/t3-bridge/run.js';
import { isCodexPolicyStart, withPolicyMarker } from '../../src/lib/t3-bridge/stdio.js';
import { codexRuntimePolicy } from '../../src/lib/t3-bridge/policy.js';
import { BridgeSession } from '../../src/lib/t3-bridge/session.js';
import { runCardEnv } from '../../src/server/runs/registry.js';
import { withoutPolicyMarker } from '../../src/server/routes/agent-terminal.js';

const cwd = '/tmp/fictional-project';
const spec = (surface: string, o: Partial<SurfaceSpec> = {}): SurfaceSpec => ({ surface, cwd, projectRoot: cwd, ...o });
const req = (surface: string, o: Partial<SurfaceSpec> = {}): HeadlessRequest => ({
  spec: spec(surface, { addDirs: ['/tmp/extra-a', '/tmp/extra-b'], ...o }), prompt: '-starts with a dash', cwd, model: 'gpt-5-codex', effort: 'medium', account: 'acc-1', resume: 'thread-1',
});

/** The argv `runCodexHeadless` built at 19ef52a90, for every surface. */
const before = (r: HeadlessRequest, surface: HeadlessSurface): string[] => codexRunArgs({
  surface, prompt: r.prompt, model: codexModelOf(r.model), effort: r.effort ?? null,
  account: r.account ?? null, resume: r.resume ?? null, extraRoots: r.spec.addDirs ?? [],
});

const TODAY: HeadlessSurface[] = ['automation', 'agent', 'light', 'verdict', 'sleep', 'super-child', 'peer', 'ask', 'ask-write'];

describe('today\'s Codex headless starts (criterion 6)', () => {
  it('the argv is byte for byte the old one, with no --surface-spec', () => {
    for (const s of TODAY) {
      const args = codexHeadlessArgs(req(s), s);
      expect(args, s).toEqual(before(req(s), s));
      expect(args, s).not.toContain('--surface-spec');
    }
  });
  it('their run is never a policy start and keeps its envelope row\'s mode, with or without a policy', () => {
    for (const s of TODAY) {
      const row = envelopeMode(s, 'codex') ?? 'none';
      const p = policyForSpec(spec(s));
      expect(codexRunStart('codex', { surface: s }, p, row), s).toEqual({ policyStart: false, mode: row });
      expect(codexRunStart('codex', { surface: s, policy: p }, p, row), s).toEqual({ policyStart: false, mode: row });
    }
  });
  it('Antigravity never takes the Codex start', () => {
    const p = policyForSpec(spec('task-step', { level: 'balanced', step: 'work' }));
    expect(codexRunStart('antigravity', { surface: 'task-step', policy: p }, p, 'auto')).toEqual({ policyStart: false, mode: 'auto' });
  });
});

describe('the opened headless surfaces', () => {
  it('a task step and a builder name their whole spec, --extra-root last', () => {
    for (const s of ['task-step', 'builder'] as HeadlessSurface[]) {
      const r = req(s, { level: 'balanced', step: 'work' });
      const args = codexHeadlessArgs(r, s);
      const at = args.indexOf('--surface-spec');
      expect(at, s).toBeGreaterThan(0);
      expect(decodeSurfaceSpec(args[at + 1])).toEqual(r.spec);
      expect(args.slice(-3)).toEqual(['--extra-root', '/tmp/extra-a', '/tmp/extra-b']);
      expect(args.filter((a) => a === '--extra-root')).toHaveLength(1);
    }
  });
  it('a task step whose spec t3-run read is a policy start at its mapped mode; without the read spec it is today\'s run', () => {
    const p = policyForSpec(spec('task-step', { level: 'balanced', step: 'work' }));
    expect(codexRunStart('codex', { surface: 'task-step', policy: p }, p, 'auto')).toEqual({ policyStart: true, mode: 'auto' });
    expect(codexRunStart('codex', { surface: 'task-step' }, p, 'auto')).toEqual({ policyStart: false, mode: 'auto' });
  });
  it('a headless start never gets full access', () => {
    const p = { ...policyForSpec(spec('builder')), read: 'anywhere' as const, readDeny: null, write: { scope: 'any' as const, allow: [] }, shell: { base: 'all' as const, allow: [] }, network: true, mcp: true, subagents: true, denied: [], unlisted: 'allow' as const, run: 'interactive' as const };
    const out = codexRunStart('codex', { surface: 'builder', policy: p }, p, 'auto');
    expect(out).toEqual({ policyStart: true, mode: 'auto' });
  });
  it('a policy with a read deny is refused, so the runner ends the step', () => {
    const p = { ...policyForSpec(spec('task-step', { level: 'balanced', step: 'work' })), readDeny: { homeDirs: ['.ssh'], homeFiles: [], anywhere: [] } };
    expect(codexRunStart('codex', { surface: 'task-step', policy: p }, p, 'auto')).toHaveProperty('refused');
  });
});

describe('the run marker (D7)', () => {
  it('only an explicit Codex policy start carries it', () => {
    const surface = policyForSpec(spec('task-step', { level: 'balanced', step: 'work' }));
    expect(isCodexPolicyStart({ tool: 'codex', surface, policyStart: true })).toBe(true);
    expect(isCodexPolicyStart({ tool: 'codex', surface })).toBe(false);
    expect(isCodexPolicyStart({ tool: 'codex', policyStart: true })).toBe(false);
    expect(isCodexPolicyStart({ tool: 'antigravity', surface, policyStart: true })).toBe(false);
  });
  it('an inherited marker is dropped on every other start, and set on a policy start', () => {
    const env = { PATH: '/usr/bin', [POLICY_GATE_ENV]: '1' } as NodeJS.ProcessEnv;
    expect(withPolicyMarker(env, false)).not.toHaveProperty(POLICY_GATE_ENV);
    expect(withPolicyMarker({ PATH: '/usr/bin' }, true)[POLICY_GATE_ENV]).toBe('1');
    expect(env[POLICY_GATE_ENV]).toBe('1');
  });
  it('a Terminal pane and a run card never carry it', () => {
    expect(withoutPolicyMarker({ PATH: '/usr/bin', [POLICY_GATE_ENV]: '1' })).toEqual({ PATH: '/usr/bin' });
    expect(runCardEnv({ PATH: '/usr/bin', [POLICY_GATE_ENV]: '1' }, {})).not.toHaveProperty(POLICY_GATE_ENV);
  });
});

describe('today\'s Codex runtime', () => {
  it('a Codex session with no policy runs the old runtime for every mode', () => {
    const Make = BridgeSession as unknown as new (opts: unknown) => { policy: () => unknown };
    for (const mode of ['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan']) {
      const s = new Make({ tool: 'codex', cwd, model: '', mode, paneId: 'p', emit: () => undefined, extraRoots: ['/tmp/extra-a'] });
      expect(s.policy(), mode).toEqual(codexRuntimePolicy({ mode, cwd, extraRoots: ['/tmp/extra-a'], privateTmp: null }));
    }
  });
});
