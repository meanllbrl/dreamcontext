/**
 * W2 review Minor (plan gemini-esitlik P1): a timed-out `ask` on a tool that is not Claude's own
 * launch site STOPS the adapter's run and then waits for it to close, bounded past the adapter's
 * SIGTERM-to-SIGKILL grace. The adapter's SIGKILL follow-up timer is unref'd, so an `ask` that
 * answered and exited right after `stop()` would leave only SIGTERM sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askStopWaitMs, runAsk } from '../../src/lib/cross-tool-ask.js';
import { setTestAdapters } from '../../src/lib/agent-runtime/registry.js';
import { STOP_GRACE_MS, stoppedText, type AgentAdapter, type HeadlessRun, type NeutralResult } from '../../src/lib/agent-runtime/contract.js';

let dir = '';

/** A fake run: it answers only when stopped, `closeAfterMs` later (null = never closes). */
function slowAdapter(closeAfterMs: number | null, seen: { stops: string[]; closedAt: number | null }): AgentAdapter {
  return {
    id: 'echo', label: 'Echo', vendor: 'Echo Labs', storedIds: [],
    capabilities: { capabilities: {}, surfaces: { ask: { state: 'yes', mode: 'default' } } },
    accounts: async () => [], models: async () => [], familyOrder: [],
    runHeadless: (): HeadlessRun => {
      let close: (r: NeutralResult) => void = () => undefined;
      const result = new Promise<NeutralResult>((res) => { close = res; });
      return {
        receipt: new Promise(() => undefined),
        result,
        child: Promise.resolve({ pid: 4242, pgid: 4242 }),
        stop: (reason) => {
          seen.stops.push(reason ?? '');
          if (closeAfterMs === null) return;
          setTimeout(() => {
            seen.closedAt = Date.now();
            close({ ok: false, sessionId: null, text: '', outcome: { kind: 'error', text: stoppedText(reason) } });
          }, closeAfterMs);
        },
      };
    },
    classify: () => ({ kind: 'success' }),
    history: { sources: () => [] },
    permissions: { map: () => ({ mode: 'default' }) },
    text: (s) => s,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ask-stop-'));
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  setTestAdapters(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('ask on an adapter, past its timeout (P1)', () => {
  it('waits past the SIGTERM grace: the wait outlasts STOP_GRACE_MS', () => {
    expect(askStopWaitMs()).toBeGreaterThan(STOP_GRACE_MS);
  });

  it('stops the run, then answers only once the stopped run has closed', async () => {
    const seen = { stops: [] as string[], closedAt: null as number | null };
    setTestAdapters([slowAdapter(STOP_GRACE_MS, seen)]);
    let answered: Awaited<ReturnType<typeof runAsk>> | null = null;
    const p = runAsk({ tool: 'echo', prompt: 'p', cwd: dir, timeoutMs: 1_000 }, { env: {} }).then((r) => { answered = r; return r; });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.stops).toEqual(['timeout']);
    // SIGTERM is out; the group may still be alive until the SIGKILL grace ends: no answer yet.
    expect(answered).toBeNull();

    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS - 1);
    expect(answered).toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    const r = await p;
    expect(seen.closedAt).not.toBeNull();
    expect(r).toMatchObject({ ok: false, tool: 'echo', sessionId: null, error: 'no answer after 1s' });
    // The stop's own text never replaces the timeout answer.
    expect(r.error).not.toContain('stopped:');
  });

  it('a run that never closes still answers, bounded past the grace', async () => {
    const seen = { stops: [] as string[], closedAt: null as number | null };
    setTestAdapters([slowAdapter(null, seen)]);
    let answered = false;
    const p = runAsk({ tool: 'echo', prompt: 'p', cwd: dir, timeoutMs: 1_000 }, { env: {} }).then((r) => { answered = true; return r; });

    await vi.advanceTimersByTimeAsync(1_000 + askStopWaitMs() - 1);
    expect(seen.stops).toEqual(['timeout']);
    expect(answered).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const r = await p;
    expect(r).toMatchObject({ ok: false, error: 'no answer after 1s' });
  });
});
