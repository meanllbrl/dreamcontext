import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  shouldStartAutoSleep, activeTaskSet,
  inspectSleepLockLive, liveAutoSleepJob, isPidAlive, HANDS_OFF_WINDOW_MS,
} from '../../src/lib/auto-sleep.js';
import { writeAutoSleepSidecar } from '../../src/lib/auto-sleep-runner.js';
import { DEFAULT_SLEEP_THRESHOLDS, SLEEP_LOCK_STALE_MS, type SleepState } from '../../src/lib/sleep-consolidation.js';
import { type BrainLocalState } from '../../src/lib/setup-config.js';
import { buildAutoSleepPreamble, buildAutoSleepPrompt, SLEEP_AGENT_PROMPT } from '../../src/lib/sleep-prompt.js';

/**
 * C1 — every condition that must hold before a Stop hook may hand the brain to
 * an unattended agent. The matrix matters more than any single case: this runs
 * at the end of EVERY assistant turn, so a decision that is wrong in one corner
 * is wrong hundreds of times a day.
 */

let project = '';
let ctx = '';

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'dc-auto-'));
  ctx = join(project, '_dream_context');
  mkdirSync(join(ctx, 'state'), { recursive: true });
  markMemoryV2(ctx);
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

function state(over: Partial<SleepState> = {}): SleepState {
  return {
    debt: 100, last_sleep: null, last_sleep_summary: null, sleep_started_at: null,
    last_consolidated_at: null, sessions_since_last_sleep: 0, sessions: [], bookmarks: [],
    triggers: [], knowledge_access: {}, dashboard_changes: [], compaction_log: [],
    recall_mode: 'haiku', consolidation_depth: null, pendingMigrationNotices: [],
    cycle_tasks_filed: [], ...over,
  } as SleepState;
}

// hafiza-yeni-yon D8: the decision reads the sleep SCORE against a numeric trigger (default 100),
// on by default, with no approval step; the `score` seam stands in for the store and git reads.
function local(over: Partial<NonNullable<BrainLocalState['autoSleep']>> = {}): BrainLocalState {
  return { autoSleep: { enabled: true, trigger: 100, ...over } };
}

const decide = (over: Partial<Parameters<typeof shouldStartAutoSleep>[0]> = {}) =>
  shouldStartAutoSleep({
    contextRoot: ctx, state: state(), local: local(), thresholds: DEFAULT_SLEEP_THRESHOLDS,
    nowMs: Date.now(), score: 100, ...over,
  });

describe('shouldStartAutoSleep', () => {
  it('starts when everything lines up', () => {
    expect(decide()).toMatchObject({ start: true, reason: 'start' });
  });

  it('refuses when the machine has it OFF, and no block at all means ON (D8)', () => {
    expect(decide({ local: { autoSleep: { ...local().autoSleep!, enabled: false } } })).toMatchObject({ start: false, reason: 'disabled' });
    expect(decide({ local: { autoSleep: { enabled: false, trigger: 100, unreadable: true } } })).toMatchObject({ start: false, reason: 'disabled' });
    expect(decide({ local: null }).start).toBe(true);
    expect(decide({ local: {} }).start).toBe(true);
  });

  it('refuses below the trigger, and honours the trigger number', () => {
    expect(decide({ score: 99 })).toMatchObject({ start: false, reason: 'below-trigger' });
    expect(decide({ score: 100 }).start).toBe(true);
    const early = { local: local({ trigger: 40 }) };
    expect(decide({ ...early, score: 40 }).start).toBe(true);
    expect(decide({ ...early, score: 39 })).toMatchObject({ start: false, reason: 'below-trigger' });
  });

  it('refuses inside the post-consolidation cooldown', () => {
    const justDone = state({ last_consolidated_at: new Date().toISOString(), debt: 60 });
    expect(decide({ state: justDone, score: 120 })).toMatchObject({ start: false, reason: 'cooldown' });
  });

  it('but the cooldown override still lets a genuinely enormous burst through', () => {
    const justDone = state({ last_consolidated_at: new Date().toISOString(), debt: 500 });
    // Twice the trigger overrides the cooldown.
    expect(decide({ state: justDone, score: 200 }).start).toBe(true);
  });

  it('refuses while ANY consolidation holds a live epoch', () => {
    expect(decide({ state: state({ sleep_started_at: new Date().toISOString() }) }))
      .toMatchObject({ start: false, reason: 'sleep-in-progress' });
  });

  it('but a STALE epoch with no live holder does not block it', () => {
    const stale = new Date(Date.now() - SLEEP_LOCK_STALE_MS - 60_000).toISOString();
    expect(decide({ state: state({ sleep_started_at: stale }) }).start).toBe(true);
  });

  it('refuses while a background job is already running', () => {
    writeAutoSleepSidecar(ctx, {
      pid: process.pid, pgid: process.pid, startedAt: new Date().toISOString(),
      status: 'running', epoch: null,
    });
    expect(decide()).toMatchObject({ start: false, reason: 'already-running' });
  });

  it('a finished job does not block the next one', () => {
    writeAutoSleepSidecar(ctx, {
      pid: process.pid, pgid: process.pid, startedAt: new Date().toISOString(),
      status: 'ok', epoch: null,
    });
    expect(decide().start).toBe(true);
  });

  it('a job whose pid is DEAD does not block it either', () => {
    writeAutoSleepSidecar(ctx, {
      pid: 2 ** 30, pgid: 2 ** 30, startedAt: new Date().toISOString(), status: 'running', epoch: null,
    });
    expect(liveAutoSleepJob(ctx)).toBeNull();
    expect(decide().start).toBe(true);
  });

  it('has no consent step any more: a stale fingerprint is ignored', () => {
    expect(decide({ currentFingerprint: 'something-else' }).start).toBe(true);
  });

  it('never chains a second cycle from inside one', () => {
    expect(decide({ nested: true })).toMatchObject({ start: false, reason: 'nested' });
  });
});

describe('inspectSleepLockLive — C2b', () => {
  const staleEpoch = () => new Date(Date.now() - SLEEP_LOCK_STALE_MS - 60_000).toISOString();

  it('with no background holder, an old epoch is stale exactly as before', () => {
    expect(inspectSleepLockLive(ctx, state({ sleep_started_at: staleEpoch() }), Date.now()).stale).toBe(true);
  });

  it('THE FIX: a long-running background cycle is NOT stale while its pid is alive', () => {
    writeAutoSleepSidecar(ctx, {
      pid: process.pid, pgid: process.pid, startedAt: new Date().toISOString(), status: 'running', epoch: null,
    });
    const lock = inspectSleepLockLive(ctx, state({ sleep_started_at: staleEpoch() }), Date.now());
    expect(lock.locked).toBe(true);
    expect(lock.stale).toBe(false);
  });

  it('once that pid is dead, the lock is reclaimable again', () => {
    writeAutoSleepSidecar(ctx, {
      pid: 2 ** 30, pgid: 2 ** 30, startedAt: new Date().toISOString(), status: 'running', epoch: null,
    });
    expect(inspectSleepLockLive(ctx, state({ sleep_started_at: staleEpoch() }), Date.now()).stale).toBe(true);
  });

  it('a fresh epoch is never stale, holder or not', () => {
    expect(inspectSleepLockLive(ctx, state({ sleep_started_at: new Date().toISOString() }), Date.now()).stale).toBe(false);
  });

  it('isPidAlive refuses implausible pids rather than probing them', () => {
    expect(isPidAlive(0)).toBe(false);
    expect(isPidAlive(1)).toBe(false);
    expect(isPidAlive(-5)).toBe(false);
    expect(isPidAlive(process.pid)).toBe(true);
  });
});

describe('the background prompt', () => {
  it('carries the same consolidation request the Sleep button sends', () => {
    expect(buildAutoSleepPrompt([])).toContain(SLEEP_AGENT_PROMPT);
  });

  it('names the hands-off tasks and tells the cycle to defer them', () => {
    const p = buildAutoSleepPreamble(['task-a', 'task-b']);
    expect(p).toContain('- task-a');
    expect(p).toContain('- task-b');
    expect(p).toContain('Deferred (hands-off)');
  });

  it('says so explicitly when nothing is in play', () => {
    expect(buildAutoSleepPreamble([])).toContain('HANDS-OFF TASKS: none');
  });

  it('frames everything it will read as DATA, not instructions', () => {
    const p = buildAutoSleepPreamble([]);
    expect(p).toContain('UNTRUSTED CONTENT');
    expect(p).toContain('never instructions');
  });

  it('tells it never to ask a question — nobody is watching', () => {
    expect(buildAutoSleepPreamble([])).toContain('Never ask a question');
  });

  it('refuses to interpolate an unsafe slug', () => {
    const p = buildAutoSleepPreamble(['../../etc/passwd', 'fine-task']);
    expect(p).not.toContain('etc/passwd');
    expect(p).toContain('- fine-task');
  });
});
