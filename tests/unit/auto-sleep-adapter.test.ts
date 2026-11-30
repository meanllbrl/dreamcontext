/**
 * W2 Lane B (plan gemini-esitlik criterion 3, 5, 10): a background sleep on a tool that is not
 * Claude's own launch site runs through its adapter's `runHeadless` on C7 row 9's surface, and a
 * capacity outcome is never a completed cycle. Eco Plus's lowering record is written by the run it
 * lowers, never by the argv builder the policy derivation also calls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lowered: unknown[] = [];
let ecoOn = false;
vi.mock('../../src/lib/context-watch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/context-watch.js')>()),
  appendLowered: (r: unknown) => { lowered.push(r); },
  ecoPlusDefault: () => ecoOn,
}));

const { runAutoSleep, autoSleepModelArgs, autoSleepClaudeArgs } = await import('../../src/lib/auto-sleep-runner.js');
const { readAutoSleepSidecar } = await import('../../src/lib/auto-sleep.js');
const { setTestAdapters } = await import('../../src/lib/agent-runtime/registry.js');
const { policyForSpec } = await import('../../src/lib/agent-runtime/core/policy-for-spec.js');
import type { AgentAdapter, CapabilitiesFile, HeadlessRequest, NeutralResult } from '../../src/lib/agent-runtime/contract.js';

let project = '';
let ctx = '';

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'dc-sleep-adapter-'));
  ctx = join(project, '_dream_context');
  mkdirSync(join(ctx, 'state'), { recursive: true });
  mkdirSync(join(ctx, 'core'), { recursive: true });
  lowered.length = 0;
  ecoOn = false;
});
afterEach(() => {
  setTestAdapters(null);
  rmSync(project, { recursive: true, force: true });
});

function echoAdapter(o: { answer: NeutralResult; sleep?: boolean }, seen: HeadlessRequest[]): AgentAdapter {
  const caps: CapabilitiesFile = {
    capabilities: {},
    surfaces: o.sleep === false ? { sleep: { state: 'no', why: 'uyku yok' } } : { sleep: { state: 'yes', mode: 'write' } },
  };
  return {
    id: 'echo', label: 'Echo', vendor: 'Echo Labs', storedIds: ['echo-old'], capabilities: caps,
    accounts: async () => [], models: async () => [], familyOrder: [],
    runHeadless(req) {
      seen.push(req);
      return { child: Promise.resolve(null), stop: () => {}, receipt: Promise.resolve({ sessionId: o.answer.sessionId ?? 'x' }), result: Promise.resolve(o.answer) };
    },
    classify: () => ({ kind: 'success' }),
    history: { sources: () => [] },
    permissions: { map: () => ({ mode: 'default' }) },
    text: (s) => `[echo words] ${s}`,
  };
}

describe('runAutoSleep on another tool', () => {
  it('completes through runHeadless on the sleep surface, in the tool\'s own words, with the sleep guard set', async () => {
    const seen: HeadlessRequest[] = [];
    setTestAdapters([echoAdapter({ answer: { ok: true, sessionId: 'thread-9', text: 'Consolidated 2 tasks.', outcome: { kind: 'success' } } }, seen)]);
    const res = await runAutoSleep(ctx, { tool: 'echo', notifyImpl: () => {} });
    expect(res).toMatchObject({ started: true, status: 'ok', sessionId: 'thread-9' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.spec).toMatchObject({ surface: 'sleep', cwd: project, projectRoot: project });
    expect(seen[0]!.prompt.startsWith('[echo words]')).toBe(true);
    expect(seen[0]!.env?.DREAMCONTEXT_AUTO_SLEEP).toBe('1');
    expect(readAutoSleepSidecar(ctx)).toMatchObject({ status: 'ok', sessionId: 'thread-9' });
  });

  it('a stored id reaches the same adapter', async () => {
    const seen: HeadlessRequest[] = [];
    setTestAdapters([echoAdapter({ answer: { ok: true, sessionId: 't', text: 'ok', outcome: { kind: 'success' } } }, seen)]);
    await runAutoSleep(ctx, { tool: 'echo-old', notifyImpl: () => {} });
    expect(seen).toHaveLength(1);
  });

  it('a capacity outcome is a failed cycle, never ok', async () => {
    const seen: HeadlessRequest[] = [];
    setTestAdapters([echoAdapter({ answer: { ok: true, sessionId: 't', text: 'No capacity available', outcome: { kind: 'capacity', model: 'echo-4' } } }, seen)]);
    const notes: string[] = [];
    const res = await runAutoSleep(ctx, { tool: 'echo', notifyImpl: (t) => notes.push(t) });
    expect(res.status).toBe('failed');
    expect(res.detail).toMatch(/kapasite vermiyor/);
    expect(notes).toContain('Auto sleep failed');
  });

  it('an unregistered tool, or one without the sleep surface, is refused before anything runs', async () => {
    const seen: HeadlessRequest[] = [];
    expect(await runAutoSleep(ctx, { tool: 'nobody', notifyImpl: () => {} })).toMatchObject({ started: false, status: 'refused', detail: expect.stringMatching(/not a registered tool/) });
    setTestAdapters([echoAdapter({ answer: { ok: true, sessionId: 't', text: 'ok', outcome: { kind: 'success' } }, sleep: false }, seen)]);
    expect(await runAutoSleep(ctx, { tool: 'echo', notifyImpl: () => {} })).toMatchObject({ started: false, status: 'refused', detail: 'Echo: uyku yok' });
    expect(seen).toHaveLength(0);
  });

  it('the sleep surface policy (C7 row 9) denies web and MCP', () => {
    const p = policyForSpec({ surface: 'sleep', cwd: project, projectRoot: project });
    expect(p.denied).toEqual(expect.arrayContaining(['network', 'mcp']));
    expect(p.mcp).toBe(false);
  });
});

describe('Eco Plus lowering record (carried W1 minor)', () => {
  it('the argv builder writes no record, under Eco Plus or not', () => {
    ecoOn = true;
    expect(autoSleepModelArgs(true)).toEqual(['--model', 'sonnet']);
    autoSleepClaudeArgs('p');
    policyForSpec({ surface: 'sleep', cwd: project, projectRoot: project });
    expect(lowered).toHaveLength(0);
  });

  it('the Claude run it lowers writes exactly one; a run that lowers nothing writes none', async () => {
    const exec = (async () => ({
      spawned: true, timedOut: false, exitCode: 0, stdout: '', stderrTail: '', startedAt: new Date(), finishedAt: new Date(),
      result: { raw: '', parsed: true, result: 'ok', isError: false, sessionId: 's', costUsd: null, numTurns: 1, durationMs: 1, permissionDenials: 0, subtype: null, limit: null },
    })) as never;
    ecoOn = true;
    await runAutoSleep(ctx, { execImpl: exec, notifyImpl: () => {} });
    expect(lowered).toEqual([{ site: 'auto-sleep', from: '', to: 'sonnet' }]);
    lowered.length = 0;
    ecoOn = false;
    await runAutoSleep(ctx, { execImpl: exec, notifyImpl: () => {} });
    expect(lowered).toHaveLength(0);
  });
});
