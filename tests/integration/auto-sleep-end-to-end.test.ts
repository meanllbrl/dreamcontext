import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runCliWithStdin } from '../helpers/cli-stdin.js';

/**
 * Workstream C through the REAL binary. The Stop hook fires at the end of every
 * assistant turn, so "does it dispatch, and does it ever dispatch when it
 * shouldn't?" is not a question to answer by reading the code.
 *
 * The spawn itself is neutralised by pointing PATH at a stub `claude` that just
 * records that it was called — this proves the DECISION and the wiring without
 * spending a real model run on every test.
 */

const CLI = join(__dirname, '..', '..', 'dist', 'index.js');
let root = '';
let ctx = '';
let binDir = '';

function cli(args: string, env: NodeJS.ProcessEnv = {}): string {
  try {
    return execSync(`node ${CLI} ${args} 2>&1`, {
      cwd: root, encoding: 'utf-8', timeout: 30000,
      env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH}`, ...env },
    });
  } catch (e: any) {
    return (e.stdout ?? '') + (e.stderr ?? '');
  }
}

function stopHook(env: NodeJS.ProcessEnv = {}): string {
  const input = JSON.stringify({
    session_id: '11111111-1111-1111-1111-111111111111',
    transcript_path: '/nonexistent.jsonl',
    last_assistant_message: 'done',
  });
  return runCliWithStdin(CLI, ['hook', 'stop'], input, {
    cwd: root, timeout: 30000, withStderr: true,
    env: { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH}`, ...env },
  });
}

function setDebt(debt: number, over: Record<string, unknown> = {}): void {
  writeFileSync(join(ctx, 'state', '.sleep.json'), JSON.stringify({
    debt, last_sleep: null, last_sleep_summary: null, sleep_started_at: null,
    last_consolidated_at: null, sessions_since_last_sleep: 0, sessions: [], bookmarks: [],
    triggers: [], knowledge_access: {}, dashboard_changes: [], compaction_log: [],
    recall_mode: 'haiku', consolidation_depth: null, pendingMigrationNotices: [],
    cycle_tasks_filed: [], ...over,
  }, null, 2));
}

/**
 * The sleep score (hafiza-yeni-yon D8) counts sessions on this Mac since its last sleep, not the old
 * debt number: `n` finished sessions with no live write of their own score n x 3.24.
 */
function sessions(n: number): Array<Record<string, unknown>> {
  return Array.from({ length: n }, (_, i) => ({
    session_id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
    transcript_path: null, stopped_at: new Date(Date.now() - (n - i) * 60_000).toISOString(),
    last_assistant_message: null, change_count: 1, tool_count: 1, score: 3, task_slugs: [],
  }));
}
/** A score of about 130: over the default trigger (100), under the cooldown override (200). */
const OVER_TRIGGER = 40;

/**
 * Did a background dispatcher actually start?
 *
 * The SIDECAR is the signal, not the stub binary: `executeClaudeDetached`
 * resolves the real `claude` by path rather than through PATH, so a PATH stub
 * proves nothing. The sidecar is written synchronously at spawn and is the
 * artifact the rest of the system keys off, which makes it the honest assertion.
 */
function waitForDispatch(ms = 6000): boolean {
  const sidecar = join(ctx, 'state', '.auto-sleep.json');
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (existsSync(sidecar)) return true;
    try { execSync('sleep 0.1'); } catch { /* ignore */ }
  }
  return false;
}

/** Nothing real must survive a test — a dispatched cycle is a live claude. */
function stopAnyRun(): void {
  try {
    execSync(`node ${CLI} sleep auto cancel --yes`, { cwd: root, timeout: 20000, stdio: 'ignore' });
  } catch { /* nothing was running */ }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-auto-e2e-'));
  ctx = join(root, '_dream_context');
  cli('init --yes --name "T" --description "d" --stack "Node" --priority "p"');
  // V2's auto sleep (on by default, numeric trigger): a V1 brain keeps 8a99127b4's (plan hafiza-v2-ayar).
  writeMemoryV2Mark(ctx, { by: 'test' });
  binDir = mkdtempSync(join(tmpdir(), 'dc-bin-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(binDir, { recursive: true, force: true });
});

describe('sleep auto on/off/status (D8, D20: on by default, numeric trigger, no approval)', () => {
  it('is ON by default at trigger 100 and says so', () => {
    const status = cli('sleep auto status');
    expect(status).toContain('On');
    expect(status).toContain('starts when the score reaches 100');
    expect(status).not.toContain('Off.');
  });

  it('turns on with a numeric trigger and stores no approval', () => {
    const out = cli('sleep auto on --trigger 80');
    expect(out).toContain('Auto sleep ON');
    expect(out).toContain('the score reaches 80');
    expect(cli('sleep auto status')).toContain('starts when the score reaches 80');
    const local = JSON.parse(readFileSync(join(ctx, 'state', '.brain-local.json'), 'utf8'));
    expect(local.autoSleep).toMatchObject({ enabled: true, trigger: 80 });
    expect(local.autoSleep).not.toHaveProperty('approvedFingerprint');
  });

  it('reads an old trigger name as its number', () => {
    expect(cli('sleep auto on --trigger sleepy')).toContain('the score reaches 67');
  });

  it('refuses an unknown trigger', () => {
    expect(cli('sleep auto on --trigger whenever')).toContain('must be');
  });

  it('turns off, writing {enabled: false}', () => {
    expect(cli('sleep auto off')).toContain('Auto sleep OFF');
    expect(cli('sleep auto status')).toContain('Off.');
    const local = JSON.parse(readFileSync(join(ctx, 'state', '.brain-local.json'), 'utf8'));
    expect(local.autoSleep.enabled).toBe(false);
  });

  it('a settings change never pauses it (no approval to go stale)', () => {
    cli('sleep auto on');
    cli('sleep config set max-new-tasks 2');
    const status = cli('sleep auto status');
    expect(status).not.toContain('PAUSED');
    expect(status).toContain('starts when the score reaches 100');
  });
});

describe('the Stop hook trigger', () => {
  const sidecar = () => join(ctx, 'state', '.auto-sleep.json');

  afterEach(() => stopAnyRun());

  it('does NOT dispatch while auto sleep is off, however high the score', () => {
    cli('sleep auto off');
    setDebt(500, { sessions: sessions(OVER_TRIGGER) });
    stopHook();
    expect(existsSync(sidecar())).toBe(false);
  });

  it('does NOT dispatch below the trigger', () => {
    setDebt(10, { sessions: sessions(3) });
    stopHook();
    expect(existsSync(sidecar())).toBe(false);
  });

  it('does NOT read the old debt number: debt 500 with no sessions is a score of 0', () => {
    setDebt(500);
    stopHook();
    expect(existsSync(sidecar())).toBe(false);
  });

  it('DISPATCHES over the trigger on a fresh brain: on by default, no approval step', () => {
    setDebt(0, { sessions: sessions(OVER_TRIGGER) });
    const st = cli('sleep auto status --json');
    expect(JSON.parse(st.slice(st.indexOf('{'))).score).toBeGreaterThanOrEqual(100);
    stopHook();
    expect(waitForDispatch()).toBe(true);
    // And it recorded a real job rather than an empty shell. `failed` is the same dispatch on a
    // machine with no claude (a CI runner): the login shell exits at once, which races this read.
    const job = JSON.parse(readFileSync(sidecar(), 'utf8'));
    expect(['running', 'failed']).toContain(job.status);
    expect(Number.isInteger(job.pid)).toBe(true);
  });

  it('a settings change does not stop it (no consent to go stale)', () => {
    cli('sleep config set max-new-tasks 2');
    setDebt(0, { sessions: sessions(OVER_TRIGGER) });
    stopHook();
    expect(waitForDispatch()).toBe(true);
  });

  it('does NOT dispatch from inside a background cycle: no chaining', () => {
    setDebt(0, { sessions: sessions(OVER_TRIGGER) });
    stopHook({ DREAMCONTEXT_AUTO_SLEEP: '1' });
    expect(existsSync(sidecar())).toBe(false);
  });

  it('does NOT dispatch while a consolidation already holds the epoch', () => {
    setDebt(0, { sessions: sessions(OVER_TRIGGER), sleep_started_at: new Date().toISOString() });
    stopHook();
    expect(existsSync(sidecar())).toBe(false);
  });

  it('does NOT dispatch inside the cooldown below twice the trigger', () => {
    setDebt(0, { sessions: sessions(OVER_TRIGGER), last_consolidated_at: new Date().toISOString() });
    stopHook();
    expect(existsSync(sidecar())).toBe(false);
  });
});

describe('the nag silence, through the real hook (D8, D11)', () => {
  const promptHook = () => {
    const input = JSON.stringify({ session_id: '11111111-1111-1111-1111-111111111111', prompt: 'hi' });
    return runCliWithStdin(CLI, ['hook', 'user-prompt-submit'], input, { cwd: root, timeout: 30000 });
  };
  const sessionStart = () => {
    const input = JSON.stringify({ session_id: '22222222-2222-2222-2222-222222222222', source: 'startup' });
    return runCliWithStdin(CLI, ['hook', 'session-start'], input, { cwd: root, timeout: 30000 });
  };

  it('never asks for a sleep, at any score, on or off', () => {
    setDebt(500, { sessions: sessions(OVER_TRIGGER) });
    for (const out of [promptHook(), sessionStart()]) {
      expect(out).not.toContain('CONSOLIDATION');
      expect(out).not.toContain('Auto sleep is ON');
      expect(out).not.toContain('Auto-sleep is off');
    }
    cli('sleep auto off');
    expect(promptHook()).not.toContain('CONSOLIDATION');
  });

  it('with auto sleep off, session start says one plain line and the prompt hook says nothing', () => {
    cli('sleep auto off');
    setDebt(500, { sessions: sessions(OVER_TRIGGER) });
    expect(sessionStart()).toContain('Auto-sleep is off on this machine; no sleep has run yet.');
    expect(promptHook()).not.toContain('Auto-sleep is off');
  });
});

describe('the lock and sidecar are machine-local', () => {
  it('a fresh brain gitignores the lock paths but not the tombstones', () => {
    const gi = join(ctx, '.gitignore');
    if (!existsSync(gi)) return;
    const body = readFileSync(gi, 'utf8');
    expect(body).toContain('state/.auto-sleep.json');
    expect(body).toContain('state/.locks/');
    expect(body).not.toContain('.task-tombstones.json');
  });
});
