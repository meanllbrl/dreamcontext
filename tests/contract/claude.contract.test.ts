/**
 * C2 fake run for the Claude adapter (plan gemini-esitlik criterion 4): the adapter-level cases
 * over `claudeAdapter`, plus the headless turn on a recorded synthetic `claude -p` document
 * (tests/fixtures/claude), with the executor injected so no `claude` starts.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeAdapter, claudeModeFor } from '../../src/lib/agent-runtime/adapters/claude/index.js';
import { classifyClaude } from '../../src/lib/agent-runtime/adapters/claude/outcome.js';
import {
  NO_CLAUDE_EXEC, claudeHeadlessArgv, readClaudeDocument, runClaudeHeadless, setClaudeHeadlessExec, type ClaudeHeadlessExec,
} from '../../src/lib/agent-runtime/adapters/claude/spawn.js';
import { SURFACE_PROMPT } from '../../src/lib/agent-runtime/adapters/claude/surface-argv.js';
import type { HeadlessRequest } from '../../src/lib/agent-runtime/contract.js';
import { policyForSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { policyOf, runKindOf } from '../../src/lib/agent-runtime/core/surface-policy.js';
import { builderArgv } from '../../src/lib/builder-spawn.js';
import { runAdapterContract } from './agent-adapter.contract.js';

const LIMIT = "You've hit your session limit · resets 9:40pm (Europe/Istanbul)";
const OK_STREAM = readFileSync('tests/fixtures/claude/headless-ok.stream.jsonl', 'utf8');
const LIMIT_DOC = readFileSync('tests/fixtures/claude/headless-limit.json', 'utf8');
const ID = '22222222-3333-4444-8555-666666666666';
const SPEC = { surface: 'builder', cwd: '/work/fictional-project', projectRoot: '/work/fictional-project' };

runAdapterContract('claude', () => claudeAdapter, 'fake', { fixtures: { limit: { text: LIMIT } } });

describe('Claude adapter: identity and capabilities', () => {
  it('is claude, every capability and surface yes', () => {
    expect([claudeAdapter.id, claudeAdapter.vendor, claudeAdapter.storedIds]).toEqual(['claude', 'Anthropic', []]);
    for (const v of [...Object.values(claudeAdapter.capabilities.capabilities), ...Object.values(claudeAdapter.capabilities.surfaces)]) expect(v.state).toBe('yes');
  });
  it('is the only adapter that builds a surface argv (C1 row 18)', () => {
    expect(typeof claudeAdapter.surfaceArgv).toBe('function');
  });
  it('text() is the identity', () => {
    expect(claudeAdapter.text('the Agent tool with subagent_type X')).toBe('the Agent tool with subagent_type X');
  });
});

describe('Claude classifier (D5)', () => {
  it('reads the limit reply whole, with its reset', () => {
    const now = new Date('2026-11-30T12:00:00').getTime();
    const got = classifyClaude({ text: LIMIT, exitCode: 0 }, now);
    expect(got.kind).toBe('limit');
    expect(got.kind === 'limit' && typeof got.resetsAt === 'number' && got.resetsAt > now).toBe(true);
    expect(classifyClaude({ text: 'Claude AI usage limit reached|1764500000' }).kind).toBe('limit');
  });
  it('a reply that quotes the limit is success', () => {
    expect(classifyClaude({ text: `The log said "${LIMIT}" yesterday; here is the work.`, exitCode: 0 }).kind).toBe('success');
  });
  it('signed out, and a failed exit', () => {
    expect(classifyClaude({ text: 'Invalid API key · Please run /login', exitCode: 1 }).kind).toBe('signed-out');
    expect(classifyClaude({ text: '', exitCode: 2, stderr: 'boom' })).toEqual({ kind: 'error', text: 'boom' });
  });
});

describe('Claude runHeadless (D12): the receipt before the turn', () => {
  afterEach(() => setClaudeHeadlessExec(null));
  const req = (extra?: Record<string, unknown>): HeadlessRequest => ({ spec: { ...SPEC, ...(extra ? { extra } : {}) }, prompt: 'Build lane C.', cwd: SPEC.cwd });

  it("runs the surface's own builder argv, byte for byte, and reads the pinned id as the receipt", () => {
    const argv = builderArgv('Build lane C.', { kind: 'new', sessionId: ID }, { model: 'opus', effort: 'medium' });
    expect(claudeHeadlessArgv(req(), () => ID)).toEqual({ argv, sessionId: ID });
  });
  it('an argv a caller hands in is never run (the policy is computed from the builder)', () => {
    const got = claudeHeadlessArgv(req({ argv: ['--permission-mode', 'bypassPermissions', '-p', 'x'] }), () => ID);
    expect(got.argv).toEqual(builderArgv('Build lane C.', { kind: 'new', sessionId: ID }, { model: 'opus', effort: 'medium' }));
    expect(got.argv).not.toContain('bypassPermissions');
  });
  it.each(['builder', 'automation', 'verdict', 'sleep'])('%s: the launched argv reads as the same policy policyForSpec gives', (surface) => {
    const spec = { ...SPEC, surface };
    const { argv } = claudeHeadlessArgv({ spec, prompt: 'Build lane C.', cwd: SPEC.cwd, resume: ID, model: 'sonnet', effort: 'high' }, () => ID);
    expect(policyOf(argv, runKindOf(surface, spec), surface)).toEqual(policyForSpec(spec));
  });
  it('pins a new --session-id when the argv has none', () => {
    const got = claudeHeadlessArgv({ ...req(), spec: { ...SPEC, surface: 'automation' } }, () => ID);
    expect(got.sessionId).toBe(ID);
    expect(got.argv.slice(-2)).toEqual(['--session-id', ID]);
    expect(got.argv).toContain('Build lane C.');
    expect(got.argv).not.toContain(SURFACE_PROMPT);
  });
  it('a resume keeps its id; a fork gets a new one', () => {
    const resumed = claudeHeadlessArgv({ spec: { ...SPEC, surface: 'verdict' }, prompt: 'x', cwd: SPEC.cwd, resume: ID }, () => 'new-id');
    expect(resumed.sessionId).toBe(ID);
    expect(resumed.argv.slice(0, 2)).toEqual(['--resume', ID]);
    const fork = claudeHeadlessArgv({ ...req(), resume: ID, fork: true }, () => 'new-id');
    expect(fork).toEqual({ argv: builderArgv('Build lane C.', { kind: 'fork', from: ID, sessionId: 'new-id' }, { model: 'opus', effort: 'medium' }), sessionId: 'new-id' });
  });
  it('a recorded stream-json turn: receipt at once, result OK', async () => {
    const seen: string[][] = [];
    const exec: ClaudeHeadlessExec = async (argv, o) => {
      seen.push(argv);
      expect(o.env?.DREAMCONTEXT_WINDOW_TOKEN).toBeUndefined();
      return { exitCode: 0, stdout: OK_STREAM };
    };
    const run = runClaudeHeadless({ ...req(), env: { DREAMCONTEXT_WINDOW_TOKEN: 'w' } }, { exec, newId: () => ID });
    expect(await run.receipt).toEqual({ sessionId: ID });
    const r = await run.result;
    expect(r).toMatchObject({ ok: true, text: 'OK', outcome: { kind: 'success' } });
    expect(seen).toHaveLength(1);
  });
  it('a limit document is a limit, never ok', async () => {
    const run = runClaudeHeadless(req(), { exec: async () => ({ exitCode: 1, stdout: LIMIT_DOC }) });
    const r = await run.result;
    expect(r.ok).toBe(false);
    expect(r.outcome.kind).toBe('limit');
  });
  it('with no executor wired, nothing starts and the reason is given', async () => {
    const r = await runClaudeHeadless(req(), { exec: null }).result;
    expect(r.outcome).toEqual({ kind: 'error', text: NO_CLAUDE_EXEC });
  });
  it('reads the json document after noise', () => {
    expect(readClaudeDocument(`login shell says hi\n${LIMIT_DOC}`)?.sessionId).toBe('11111111-2222-4333-8444-666666666666');
    expect(readClaudeDocument('nothing')).toBeNull();
  });
});

describe('Claude permissions.map: the mode its own policy reads as', () => {
  it('maps the derived policies back to their Claude modes', () => {
    const p = (extra: Record<string, unknown>, surface: string, more: Record<string, unknown> = {}) => policyForSpec({ ...SPEC, surface, ...more, extra });
    expect(claudeModeFor(p({}, 'automation'))).toEqual({ mode: 'bypassPermissions' });
    expect(claudeModeFor(p({}, 'task-step', { level: 'balanced', step: 'work' }))).toEqual({ mode: 'auto' });
    expect(claudeModeFor(p({}, 'builder'))).toEqual({ mode: 'acceptEdits' });
  });
});
