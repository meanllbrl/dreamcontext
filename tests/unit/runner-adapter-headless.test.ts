/**
 * W2 Lane B (plan gemini-esitlik D12, D5, D6): a headless run on a tool that is not Claude's own
 * launch site goes through its adapter's `runHeadless`, with the run's full surface spec, and its
 * neutral result is read back so a capacity or limit outcome is never an ok run.
 *
 * The adapter here is a test-registry one (`setTestAdapters`): no runner file names it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  executeOnAdapter, fallbackLine, headlessAdapterOf, neutralToClaudeResult, outcomeReason, runsOnOwnLaunchSite,
  surfaceRefusal, taskStepSpecOf,
} from '../../src/lib/automations/runner.js';
import { setTestAdapters } from '../../src/lib/agent-runtime/registry.js';
import { fallbackFrame } from '../../src/lib/agent-runtime/core/fallback.js';
import { levelPermissionArgs } from '../../src/lib/agents/permission.js';
import { runGeminiHeadless } from '../../src/lib/agent-runtime/adapters/gemini/index.js';
import type { AgentAdapter, CapabilitiesFile, HeadlessRequest, NeutralResult } from '../../src/lib/agent-runtime/contract.js';

const CAPS: CapabilitiesFile = {
  capabilities: { fork: { state: 'no', why: 'fork yok' }, runHeadless: { state: 'yes' } },
  surfaces: {
    automation: { state: 'yes', mode: 'write' }, agent: { state: 'yes', mode: 'write' }, 'task-step': { state: 'yes', mode: 'write' },
    sleep: { state: 'yes', mode: 'write' }, builder: { state: 'yes', mode: 'write' }, 'board-agent': { state: 'no', why: 'pano yok' },
  },
};

/** An adapter no feature file knows: it answers with whatever `answer` returns, and records each request. */
function echoAdapter(answer: (req: HeadlessRequest) => NeutralResult | Promise<NeutralResult>, seen: HeadlessRequest[] = []): AgentAdapter {
  return {
    id: 'echo', label: 'Echo', vendor: 'Echo Labs', storedIds: [], capabilities: CAPS,
    accounts: async () => [], models: async () => [], familyOrder: ['echo'],
    runHeadless(req) {
      seen.push(req);
      const result = Promise.resolve(answer(req));
      const receipt = result.then((r) => { if (!r.sessionId) throw new Error('no session'); return { sessionId: r.sessionId }; });
      receipt.catch(() => undefined);
      return { receipt, result, child: Promise.resolve(null), stop: () => {} };
    },
    classify: () => ({ kind: 'success' }),
    history: { sources: () => [] },
    permissions: { map: () => ({ mode: 'default' }) },
    text: (s) => s.replace(/the Agent tool/g, 'echo_agent'),
  };
}

const spec = { surface: 'automation', cwd: '/tmp/p', projectRoot: '/tmp/p' };

afterEach(() => setTestAdapters(null));

describe('which launch a stored tool takes', () => {
  it('Claude and no tool keep Claude\'s own launch site; a registered other tool goes to its adapter', () => {
    setTestAdapters([echoAdapter(() => ({ ok: true, sessionId: 's', text: 'x', outcome: { kind: 'success' } }))]);
    expect(runsOnOwnLaunchSite(null)).toBe(true);
    expect(runsOnOwnLaunchSite('claude')).toBe(true);
    expect(headlessAdapterOf('claude')).toBeNull();
    expect(headlessAdapterOf('echo')?.id).toBe('echo');
    // A stored id resolves too: `antigravity` is the Gemini adapter.
    expect(headlessAdapterOf('antigravity')?.id).toBe('gemini');
    expect(runsOnOwnLaunchSite('nobody')).toBe(false);
    expect(headlessAdapterOf('nobody')).toBeNull();
  });

  it('a surface the adapter does not declare is refused with its reason', () => {
    setTestAdapters([echoAdapter(() => ({ ok: true, sessionId: 's', text: 'x', outcome: { kind: 'success' } }))]);
    expect(surfaceRefusal('echo', 'automation')).toBe('');
    expect(surfaceRefusal('echo', 'board-agent')).toBe('pano yok');
    expect(surfaceRefusal('echo', 'peer')).toMatch(/not declared/);
  });
});

describe('executeOnAdapter', () => {
  it('runs the turn through runHeadless with the spec, records the receipt, and reads success as ok', async () => {
    const seen: HeadlessRequest[] = [];
    setTestAdapters([echoAdapter(() => ({ ok: true, sessionId: 'thread-1', text: 'Done.', outcome: { kind: 'success' } }), seen)]);
    const receipts: string[] = [];
    const ex = await executeOnAdapter('echo', { spec, prompt: 'go', cwd: '/tmp/p', account: 'acct-1' }, { timeoutMs: 5_000, onReceipt: (s) => receipts.push(s) });
    await Promise.resolve();
    expect(seen[0]!.spec.surface).toBe('automation');
    expect(seen[0]!.account).toBe('acct-1');
    expect(receipts).toEqual(['thread-1']);
    expect(ex.spawned).toBe(true);
    expect(ex.exitCode).toBe(0);
    expect(ex.result).toMatchObject({ parsed: true, isError: false, result: 'Done.', sessionId: 'thread-1', limit: null });
  });

  it('a capacity outcome is never ok, and its reason is the D6 line', async () => {
    const frame = fallbackFrame({ reason: 'capacity', from: { model: 'echo-4', effort: 'high', account: 'a' }, to: null, ranTools: [] });
    setTestAdapters([echoAdapter(() => ({ ok: true, sessionId: 'thread-2', text: 'No capacity available for model echo-4', outcome: { kind: 'capacity', model: 'echo-4' }, fallback: frame }))]);
    const ex = await executeOnAdapter('echo', { spec, prompt: 'go', cwd: '/tmp/p' }, { timeoutMs: 5_000 });
    expect(ex.result!.isError).toBe(true);
    expect(ex.exitCode).toBe(1);
    expect(ex.stderrTail).toBe('echo-4 (high) şu an Echo Labs tarafında kapasite vermiyor; denenecek başka model kalmadı.');
    expect(ex.fallback).toEqual(frame);
  });

  it('a limit outcome carries the limit the account gate reads', async () => {
    setTestAdapters([echoAdapter(() => ({ ok: true, sessionId: 't', text: 'Usage Limit Reached', outcome: { kind: 'limit', resetsAt: 1_000 } }))]);
    const ex = await executeOnAdapter('echo', { spec, prompt: 'go', cwd: '/tmp/p' }, { timeoutMs: 5_000 });
    expect(ex.result!.isError).toBe(true);
    expect(ex.result!.limit).toEqual({ window: 'unknown', resetsAtMs: 1_000, via: 'syntheticText' });
  });

  it('an unregistered tool starts nothing and says so', async () => {
    const ex = await executeOnAdapter('nobody', { spec, prompt: 'go', cwd: '/tmp/p' }, { timeoutMs: 5_000 });
    expect(ex.spawned).toBe(false);
    expect(ex.stderrTail).toMatch(/not a registered tool/);
  });

  it('past its budget the run is stopped (P1) and is a timeout with no result', async () => {
    setTestAdapters([echoAdapter(() => ({ ok: true, sessionId: 's', text: 'x', outcome: { kind: 'success' } }))]);
    const stops: string[] = [];
    const ex = await executeOnAdapter('echo', { spec, prompt: 'go', cwd: '/tmp/p' }, {
      timeoutMs: 20,
      // A run that answers only when stopped, as P1 says `stop` must make it.
      run: () => {
        let done!: (r: NeutralResult) => void;
        const result = new Promise<NeutralResult>((res) => { done = res; });
        return {
          receipt: Promise.resolve({ sessionId: 's' }), result, child: Promise.resolve({ pid: 999_999, pgid: 999_999 }),
          stop: (why) => { stops.push(why ?? ''); done({ ok: false, sessionId: 's', text: '', outcome: { kind: 'error', text: `stopped: ${why}` } }); },
        };
      },
    });
    expect(stops).toEqual(['timeout']);
    expect(ex.timedOut).toBe(true);
    expect(ex.result).toBeNull();
  });

  it('hands the child and its stop to the caller the moment it exists', async () => {
    setTestAdapters([echoAdapter(() => ({ ok: true, sessionId: 's', text: 'x', outcome: { kind: 'success' } }))]);
    const seen: Array<{ pid: number; pgid: number | null }> = [];
    let stopped = '';
    await executeOnAdapter('echo', { spec, prompt: 'go', cwd: '/tmp/p' }, {
      timeoutMs: 5_000,
      run: () => ({
        receipt: Promise.resolve({ sessionId: 's' }),
        result: new Promise<NeutralResult>((res) => { setTimeout(() => res({ ok: true, sessionId: 's', text: 'x', outcome: { kind: 'success' } }), 10); }),
        child: Promise.resolve({ pid: 4242, pgid: 4242 }),
        stop: (why) => { stopped = why ?? ''; },
      }),
      onChild: (c, stop) => { seen.push(c); stop('owner'); },
    });
    expect(seen).toEqual([{ pid: 4242, pgid: 4242 }]);
    expect(stopped).toBe('owner');
  });

  it('a limit after a tool ran carries ranTools, so the next account never re-runs it', async () => {
    setTestAdapters([echoAdapter(() => ({ ok: false, sessionId: 't', text: '', outcome: { kind: 'limit', resetsAt: null }, ranTools: ['Edit'], costUsd: 0.5, denials: [{ tool: 'Bash', input: { command: 'npm -v' } }] }))]);
    const ex = await executeOnAdapter('echo', { spec, prompt: 'go', cwd: '/tmp/p' }, { timeoutMs: 5_000 });
    expect(ex.ranTools).toEqual(['Edit']);
    expect(ex.result).toMatchObject({ costUsd: 0.5, permissionDenials: 1, deniedCalls: [{ tool: 'Bash' }] });
  });
});

describe('the neutral result and its words', () => {
  it('success only when the outcome is success, whatever `ok` said', () => {
    expect(neutralToClaudeResult({ ok: true, sessionId: 's', text: 'x', outcome: { kind: 'capacity', model: 'm' } }).isError).toBe(true);
    expect(neutralToClaudeResult({ ok: true, sessionId: 's', text: 'x', outcome: { kind: 'success' } }).isError).toBe(false);
  });

  it('a ladder that answered on another rung, and one that stopped after a tool ran', () => {
    const took = fallbackFrame({ reason: 'capacity', from: { model: 'gemini-4-hydrogen', effort: 'high' }, to: { model: 'gemini-3.8-flash', effort: 'high' } });
    expect(fallbackLine(took, 'Google', 'tr')).toBe('gemini-4-hydrogen (high) şu an Google tarafında kapasite vermiyor; bu tur gemini-3.8-flash (high) ile cevaplandı.');
    const stopped = fallbackFrame({ reason: 'capacity', from: { model: 'gemini-4-hydrogen', effort: null }, to: null, ranTools: ['Bash', 'Edit'] });
    expect(fallbackLine(stopped, 'Google', 'tr')).toMatch(/yeniden denenmedi \(çalışanlar: Bash, Edit\)/);
    expect(outcomeReason({ kind: 'signed-out' }, { label: 'Echo', vendor: 'Echo Labs' }, null, 'tr')).toMatch(/oturum açık değil/);
    for (const line of [fallbackLine(took, 'G', 'tr'), fallbackLine(stopped, 'G', 'tr'), fallbackLine(took, 'G', 'en')]) expect(line).not.toContain('—');
  });

  it('a task step\'s step and level come off the level argv the host built', () => {
    expect(taskStepSpecOf(levelPermissionArgs('balanced', 'work'), false)).toEqual({ step: 'work', level: 'balanced' });
    expect(taskStepSpecOf(levelPermissionArgs('balanced', 'rework'), true)).toEqual({ step: 'rework', level: 'balanced' });
    expect(taskStepSpecOf(levelPermissionArgs('balanced', 'review'), false)).toEqual({ step: 'review', level: 'balanced' });
    expect(taskStepSpecOf(levelPermissionArgs('free', 'review'), true)).toEqual({ step: 'review', level: 'free' });
    expect(taskStepSpecOf(levelPermissionArgs('free', 'work'), false)).toEqual({ step: 'work', level: 'free' });
  });
});

describe('D6 on Gemini: a refused turn that ran a tool is not retried', () => {
  it('one run only, and the frame stops with what ran', async () => {
    const runs: string[][] = [];
    const run = runGeminiHeadless({ spec, prompt: 'go', cwd: '/tmp/p', model: 'gemini-4-hydrogen-high' }, {
      node: '/n', cli: '/cli',
      runOnce: async (args) => {
        runs.push(args);
        return { stdout: JSON.stringify({ type: 'result', result: 'No capacity available for model gemini-4-hydrogen-high on the server', is_error: true, session_id: 'th-1', dc_capacity: { model: 'gemini-4-hydrogen-high' }, dc_ran_tools: ['Bash'] }), stderr: '{"dc_receipt":"th-1"}\n', code: 1 };
      },
      models: async () => [
        { id: 'gemini-4-hydrogen', label: 'H', family: 'hydrogen', efforts: [{ id: 'low' }, { id: 'high' }] },
        { id: 'gemini-3.8-flash', label: 'F', family: 'flash', efforts: [{ id: 'high' }] },
      ],
      home: '/tmp/no-such-home-for-marks',
    });
    const r = await run.result;
    expect(runs).toHaveLength(1);
    expect(r.ok).toBe(false);
    expect(r.outcome.kind).toBe('capacity');
    expect(r.fallback?.to).toBeNull();
    expect(r.fallback?.ranTools).toEqual(['Bash']);
  });
});

describe('criterion 3: a third adapter stored on a manifest completes an automation', () => {
  it('createAutomation stores it, the store reads it back, and runAutomation runs it through runHeadless', async () => {
    const { mkdirSync, mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createAutomation, getAutomation, readAutomationCache } = await import('../../src/lib/automations/store.js');
    const { approveAutomation } = await import('../../src/lib/automations/registry.js');
    const { runAutomation } = await import('../../src/lib/automations/runner.js');
    const projectRoot = mkdtempSync(join(tmpdir(), 'dc-echo-run-'));
    const contextRoot = join(projectRoot, '_dream_context');
    mkdirSync(contextRoot, { recursive: true });
    const home = mkdtempSync(join(tmpdir(), 'dc-echo-home-'));
    const NOW = new Date('2026-11-30T09:00:00.000Z');
    const seen: HeadlessRequest[] = [];
    try {
      setTestAdapters([echoAdapter(() => ({ ok: true, sessionId: 'echo-thread', text: '# Echo\n\nDone.\n\nRUN OK', outcome: { kind: 'success' } }), seen)]);
      const m = createAutomation(contextRoot, { slug: 'echo-digest', title: 'Echo digest', days: 'daily', at: '09:00', prompt: 'Write it.', tool: 'echo' as never });
      expect(getAutomation(contextRoot, 'echo-digest')?.tool).toBe('echo');
      approveAutomation(projectRoot, m, NOW, home);
      const spawnImpl = (() => { throw new Error('no runner spawn for another tool'); }) as never;
      const out = await runAutomation(contextRoot, 'echo-digest', { now: () => NOW, home, spawnImpl, notify: () => {}, log: () => {} });
      expect(out.status).toBe('ok');
      expect(out.sessionId).toBe('echo-thread');
      expect(seen).toHaveLength(1);
      expect(seen[0]!.spec.surface).toBe('automation');
      expect(seen[0]!.account).toBeUndefined();
      expect(readAutomationCache(contextRoot, 'echo-digest')?.history[0]?.status).toBe('ok');
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
