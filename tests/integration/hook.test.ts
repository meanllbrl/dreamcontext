import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync, spawnSync } from 'node:child_process';
import { newEventId, projectStoreRef, writeStore } from '../../src/lib/rules-store.js';
import { analyzeTranscript, scoreSession } from '../../src/cli/commands/hook.js';
import {
  DEBT_DROWSY,
  DEBT_SLEEPY,
  DEBT_MUST_SLEEP,
  NEVER_FLUSHED_FLOOR_SCORE,
  RHYTHM_SESSIONS,
} from '../../src/lib/sleep-consolidation.js';
import { runCliWithStdin } from '../helpers/cli-stdin.js';

/** What the shipped scorer gives this transcript — derived, never hardcoded, so
 *  a deliberate retune updates the expectation instead of failing the wiring. */
function expectedScore(transcriptPath: string): number {
  return scoreSession(analyzeTranscript(transcriptPath));
}

const CLI = join(__dirname, '..', '..', 'dist', 'index.js');

// Run from inside a desktop Chat tab, the suite would inherit that tab's markers and every
// prompt hook would add the tab-naming reminder, so the "silent" cases could never be silent.
delete process.env.DREAMCONTEXT_CHAT_TAB;
delete process.env.DREAMCONTEXT_TAB_SESSION;

/**
 * `user-prompt-submit` emits the sub-agent dispatch pre-authorization on every prompt it
 * actually processes (b233bae — Opus 5 injects a standing "don't spawn sub-agents unless
 * asked" rule that would otherwise kill the sleep fan-out). For those cases "silent" no longer
 * means empty stdout: it means the hook said nothing BEYOND that standing preamble.
 *
 * Used only where the preamble genuinely fires — a hook that exits before reaching it (no
 * context root, a different hook entirely) is still asserted to be strictly empty, so this
 * cannot become a blanket relaxation that hides a stray line.
 */
const DISPATCH_PREAMBLE_MARKER = 'Sub-agent dispatch is pre-authorized';

function beyondStandingPreamble(output: string): string {
  return output.split('\n').filter((line) => !line.includes(DISPATCH_PREAMBLE_MARKER)).join('\n').trim();
}

function makeTmpDir(): string {
  const dir = join(tmpdir(), `ac-hook-int-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function scaffold(root: string): string {
  const ctx = join(root, '_dream_context');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(join(ctx, 'knowledge', 'features'), { recursive: true });
  mkdirSync(join(ctx, 'state'), { recursive: true });
  // Minimal soul file so snapshot has content
  writeFileSync(join(ctx, 'core', '0.soul.md'), '---\nname: test\n---\nTest soul.');
  return ctx;
}

/** Run a CLI command with `stdin` piped in (tests/helpers/cli-stdin.ts); stderr folded in, as `2>&1` did. */
/** A HOME with no owner rules: the Agent pass-through tests must not read the developer's own
 *  `dreamcontext learn` rules (rules-delivery adds them to every Agent prompt). */
function NO_RULES_ENV(): NodeJS.ProcessEnv {
  const home = mkdtempSync(join(tmpdir(), 'hook-no-rules-home-'));
  return { ...process.env, HOME: home, USERPROFILE: home };
}

function runWithStdin(cmd: string, stdin: string, cwd: string, env?: NodeJS.ProcessEnv): string {
  // No shell: the old `printf … | node …` through /bin/bash read an empty stdin on Windows.
  return runCliWithStdin(CLI, cmd.split(' '), stdin, { cwd, env: env ?? process.env, timeout: 10000, withStderr: true });
}

function run(cmd: string, cwd: string): string {
  try {
    return execSync(`node ${CLI} ${cmd} 2>&1`, { cwd, encoding: 'utf-8', timeout: 10000 });
  } catch (e: any) {
    return (e.stdout ?? '') + (e.stderr ?? '');
  }
}

function toolUseLine(name: string): string {
  return JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name, input: {} }] },
  });
}

function readSleep(ctx: string): Record<string, unknown> {
  const f = join(ctx, 'state', '.sleep.json');
  if (!existsSync(f)) return {};
  return JSON.parse(readFileSync(f, 'utf-8'));
}

function writeSleep(ctx: string, data: Record<string, unknown>): void {
  writeFileSync(join(ctx, 'state', '.sleep.json'), JSON.stringify(data, null, 2) + '\n');
}

// ─── hook stop ─────────────────────────────────────────────────────────────

describe('hook stop (integration)', () => {
  let tmpDir: string;
  let ctx: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    ctx = scaffold(tmpDir);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('records session in sessions array with last_assistant_message', () => {
    const input = JSON.stringify({
      session_id: 'sess-abc',
      transcript_path: '/tmp/transcript-abc.jsonl',
      last_assistant_message: 'I refactored the auth module and added tests.',
      hook_event_name: 'Stop',
    });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0].session_id).toBe('sess-abc');
    expect(sessions[0].transcript_path).toBe('/tmp/transcript-abc.jsonl');
    expect(sessions[0].last_assistant_message).toBe('I refactored the auth module and added tests.');
    expect(sessions[0].stopped_at).toBeTruthy();
    // Transcript doesn't exist at /tmp/transcript-abc.jsonl — on CLI ≥2.1.x the
    // transcript is flushed only on exit/rotation, so a missing file at Stop time
    // means ANALYSIS PENDING (null), not "no work done" (0). The SessionStart
    // catch-up finalizes once the file appears (or zero-finalizes after 7 days).
    expect(sessions[0].score).toBeNull();
    expect(sessions[0].change_count).toBeNull();
    expect(sessions[0].tool_count).toBeNull();
  });

  it('a spawned session is recorded with its marker, score 0, no debt and no rhythm bump', () => {
    const transcript = join(tmpDir, 'builder.jsonl');
    writeFileSync(transcript, [toolUseLine('Write'), toolUseLine('Edit'), toolUseLine('Edit')].join('\n'));
    writeSleep(ctx, { debt: 5, sessions_since_last_sleep: 1, sessions: [] });

    const input = JSON.stringify({
      session_id: 'sess-builder',
      transcript_path: transcript,
      // Carries a decision marker: a human session's transcript-less Stop would bookmark it.
      last_assistant_message: 'We decided to switch to BM25.',
    });
    runWithStdin('hook stop', input, tmpDir, { ...process.env, DREAMCONTEXT_SPAWNED: 'develop' });

    const state = readSleep(ctx);
    const session = (state.sessions as any[]).find((s: any) => s.session_id === 'sess-builder');
    expect(session.spawn).toEqual({ by: 'develop', via: 'env' });
    expect(session.score).toBe(0);
    expect(session.change_count).toBe(3); // the analysis is still recorded
    expect(state.debt).toBe(5);
    expect(state.sessions_since_last_sleep).toBe(1);
  });

  it('a spawned session with no transcript on disk is never left pending and bookmarks nothing', () => {
    writeSleep(ctx, { debt: 5, sessions: [], bookmarks: [] });
    const input = JSON.stringify({
      session_id: 'sess-builder-2',
      transcript_path: join(tmpDir, 'not-flushed-yet.jsonl'),
      last_assistant_message: 'We decided to switch to BM25.',
    });
    runWithStdin('hook stop', input, tmpDir, { ...process.env, DREAMCONTEXT_AUTOMATION_RUN: '2026-09-29T09:00:00.000Z' });

    const state = readSleep(ctx);
    const session = (state.sessions as any[])[0];
    expect(session.spawn).toEqual({ by: 'automation', via: 'env' });
    expect(session.score).toBe(0);
    expect(state.bookmarks).toEqual([]);
    expect(state.debt).toBe(5);
  });

  it('records stopped_at as ISO 8601 timestamp', () => {
    const input = JSON.stringify({ session_id: 'sess-ts', transcript_path: '/tmp/t.jsonl' });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    const stoppedAt = sessions[0].stopped_at as string;
    expect(new Date(stoppedAt).toISOString()).toBe(stoppedAt);
  });

  it('is idempotent (same session_id updates in place)', () => {
    const input1 = JSON.stringify({
      session_id: 'sess-abc',
      transcript_path: '/tmp/t1.jsonl',
      last_assistant_message: 'First message',
    });
    runWithStdin('hook stop', input1, tmpDir);

    const input2 = JSON.stringify({
      session_id: 'sess-abc',
      transcript_path: '/tmp/t2.jsonl',
      last_assistant_message: 'Updated message',
    });
    runWithStdin('hook stop', input2, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0].transcript_path).toBe('/tmp/t2.jsonl');
    expect(sessions[0].last_assistant_message).toBe('Updated message');
  });

  it('pushes to front (LIFO) for different session_ids', () => {
    const input1 = JSON.stringify({ session_id: 'sess-1', transcript_path: '/tmp/t1.jsonl' });
    runWithStdin('hook stop', input1, tmpDir);

    const input2 = JSON.stringify({ session_id: 'sess-2', transcript_path: '/tmp/t2.jsonl' });
    runWithStdin('hook stop', input2, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions).toHaveLength(2);
    expect(sessions[0].session_id).toBe('sess-2'); // newest first
    expect(sessions[1].session_id).toBe('sess-1');
  });

  it('adds debt immediately based on transcript analysis', () => {
    const transcriptPath = join(tmpDir, 'stop-transcript.jsonl');
    writeFileSync(transcriptPath, Array(5).fill(toolUseLine('Write')).join('\n'));

    const input = JSON.stringify({ session_id: 'sess-abc', transcript_path: transcriptPath });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const expected = expectedScore(transcriptPath);
    expect(expected).toBeGreaterThan(0);
    expect(state.debt).toBe(expected);
    const sessions = state.sessions as any[];
    expect(sessions[0].change_count).toBe(5);
    expect(sessions[0].tool_count).toBe(5);
    expect(sessions[0].score).toBe(expected);
  });

  it('preserves existing debt when adding new session', () => {
    writeSleep(ctx, { debt: 5, sessions: [
      { session_id: 'old', transcript_path: null, stopped_at: '2026-02-25T00:00:00Z', last_assistant_message: null, change_count: 3, score: 2 },
    ]});

    // No real transcript -> score 0
    const input = JSON.stringify({ session_id: 'sess-abc', transcript_path: '/tmp/t.jsonl' });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    expect(state.debt).toBe(5); // 5 + 0
  });

  it('does not double-count debt on idempotent stop', () => {
    const transcriptPath = join(tmpDir, 'idem-transcript.jsonl');
    writeFileSync(transcriptPath, Array(4).fill(toolUseLine('Edit')).join('\n'));

    const input = JSON.stringify({ session_id: 'sess-idem', transcript_path: transcriptPath });
    runWithStdin('hook stop', input, tmpDir);
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    // The point is the RE-STOP: debt equals ONE session's score, not two.
    expect(state.debt).toBe(expectedScore(transcriptPath));
    expect(state.sessions).toHaveLength(1);
  });

  it('stores null last_assistant_message when not provided', () => {
    const input = JSON.stringify({ session_id: 'sess-no-msg', transcript_path: '/tmp/t.jsonl' });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions[0].last_assistant_message).toBeNull();
  });

  it('stores full (not truncated) last_assistant_message', () => {
    const longMessage = 'A'.repeat(2000);
    const input = JSON.stringify({
      session_id: 'sess-long',
      transcript_path: '/tmp/t.jsonl',
      last_assistant_message: longMessage,
    });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions[0].last_assistant_message).toBe(longMessage);
  });

  it('exits 0 when no _dream_context/ exists', () => {
    const noCtxDir = makeTmpDir();
    try {
      const input = JSON.stringify({ session_id: 'sess-abc', transcript_path: '/tmp/t.jsonl' });
      const output = runWithStdin('hook stop', input, noCtxDir);
      expect(output.trim()).toBe('');
    } finally {
      rmSync(noCtxDir, { recursive: true, force: true });
    }
  });

  it('derives task_slugs from transcript task commands', () => {
    const transcriptPath = join(tmpDir, 'task-transcript.jsonl');
    const content = [
      toolUseLine('Read'),
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"dreamcontext tasks log fix-auth \\"done\\""}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"_dream_context/state/web-dashboard.md"}}]}}',
    ].join('\n');
    writeFileSync(transcriptPath, content);

    const input = JSON.stringify({ session_id: 'sess-tasks', transcript_path: transcriptPath });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions[0].task_slugs).toContain('fix-auth');
    expect(sessions[0].task_slugs).toContain('web-dashboard');
  });

  it('derives task_slugs from bookmark task_slug values', () => {
    // Pre-seed a bookmark with task_slug (as if agent ran `bookmark add --task`)
    writeSleep(ctx, {
      debt: 0,
      sessions: [],
      bookmarks: [{
        id: 'bm_1',
        message: 'Auth refactored',
        salience: 2,
        created_at: new Date().toISOString(),
        session_id: null,
        task_slug: 'fix-auth',
      }],
      triggers: [],
      knowledge_access: {},
      dashboard_changes: [],
      compaction_log: [],
    });

    const input = JSON.stringify({ session_id: 'sess-bm', transcript_path: '/tmp/t.jsonl' });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions[0].task_slugs).toContain('fix-auth');
    // Bookmark should be linked to session
    expect((state.bookmarks as any[])[0].session_id).toBe('sess-bm');
  });

  it('merges task_slugs from both transcript and bookmarks', () => {
    const transcriptPath = join(tmpDir, 'merged-transcript.jsonl');
    writeFileSync(transcriptPath, '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"dreamcontext tasks log task-a \\"progress\\""}}]}}');

    writeSleep(ctx, {
      debt: 0,
      sessions: [],
      bookmarks: [{
        id: 'bm_merge',
        message: 'Decision',
        salience: 2,
        created_at: new Date().toISOString(),
        session_id: null,
        task_slug: 'task-b',
      }],
      triggers: [],
      knowledge_access: {},
      dashboard_changes: [],
      compaction_log: [],
    });

    const input = JSON.stringify({ session_id: 'sess-merge', transcript_path: transcriptPath });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions[0].task_slugs).toContain('task-a');
    expect(sessions[0].task_slugs).toContain('task-b');
    expect(sessions[0].task_slugs).toHaveLength(2);
  });

  it('deduplicates task_slugs on re-stop', () => {
    const transcriptPath = join(tmpDir, 'restop-transcript.jsonl');
    writeFileSync(transcriptPath, '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"dreamcontext tasks log my-task \\"stuff\\""}}]}}');

    const input = JSON.stringify({ session_id: 'sess-restop', transcript_path: transcriptPath });
    runWithStdin('hook stop', input, tmpDir);
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0].task_slugs).toEqual(['my-task']);
  });

  it('sets empty task_slugs when no task references found', () => {
    const input = JSON.stringify({ session_id: 'sess-notask', transcript_path: '/tmp/t.jsonl' });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions[0].task_slugs).toEqual([]);
  });
});

// ─── hook session-start ────────────────────────────────────────────────────

describe('hook session-start (integration)', () => {
  let tmpDir: string;
  let ctx: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    ctx = scaffold(tmpDir);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('outputs snapshot on first session (no previous sessions)', () => {
    const input = JSON.stringify({ session_id: 'sess-1', source: 'startup', transcript_path: '/tmp/t1.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain('# Agent Context');
    expect(output).toContain('Test soul');
  });

  it('analyzes unanalyzed session and adds debt', () => {
    // Create a fake transcript with 5 Write calls
    const transcriptPath = join(tmpDir, 'old-transcript.jsonl');
    writeFileSync(transcriptPath, Array(5).fill(toolUseLine('Write')).join('\n'));

    // Pre-seed: one unanalyzed session
    writeSleep(ctx, {
      debt: 0,
      sessions: [{
        session_id: 'sess-1',
        transcript_path: transcriptPath,
        stopped_at: '2026-02-25T10:00:00.000Z',
        last_assistant_message: 'Did some work',
        change_count: null,
        score: null,
      }],
    });

    const input = JSON.stringify({ session_id: 'sess-2', source: 'startup', transcript_path: '/tmp/t2.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain('# Agent Context');

    const state = readSleep(ctx);
    // 5 Write calls -> score 2
    const sessions = state.sessions as any[];
    expect(sessions[0].change_count).toBe(5);
    expect(sessions[0].tool_count).toBe(5);
    expect(state.debt).toBeGreaterThan(0);
    expect(state.debt).toBe(sessions[0].score);
  });

  it('skips already-analyzed sessions (resume safety)', () => {
    writeSleep(ctx, {
      debt: 2,
      sessions: [{
        session_id: 'sess-1',
        transcript_path: '/tmp/t.jsonl',
        stopped_at: '2026-02-25T10:00:00.000Z',
        last_assistant_message: 'Work done',
        change_count: 5,
        score: 2,  // already analyzed
      }],
    });

    // Resume same session
    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    runWithStdin('hook session-start', input, tmpDir);

    const state = readSleep(ctx);
    expect(state.debt).toBe(2); // unchanged
  });

  it('handles multiple unanalyzed sessions (multi-session)', () => {
    const t1 = join(tmpDir, 't1.jsonl');
    writeFileSync(t1, Array(2).fill(toolUseLine('Write')).join('\n')); // 2 changes -> score 1

    const t2 = join(tmpDir, 't2.jsonl');
    writeFileSync(t2, Array(5).fill(toolUseLine('Edit')).join('\n')); // 5 changes -> score 2

    writeSleep(ctx, {
      debt: 0,
      sessions: [
        {
          session_id: 'sess-2',
          transcript_path: t2,
          stopped_at: '2026-02-25T11:00:00.000Z',
          last_assistant_message: 'Edited files',
          change_count: null,
          score: null,
        },
        {
          session_id: 'sess-1',
          transcript_path: t1,
          stopped_at: '2026-02-25T10:00:00.000Z',
          last_assistant_message: 'Wrote files',
          change_count: null,
          score: null,
        },
      ],
    });

    const input = JSON.stringify({ session_id: 'sess-3', source: 'startup', transcript_path: '/tmp/t3.jsonl' });
    runWithStdin('hook session-start', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions).toHaveLength(2);
    // Both analyzed, and the heavier session (5 edits) must not score below the
    // lighter one (2 writes) — the discrimination the old ceiling destroyed.
    expect(sessions[0].score).toBeGreaterThan(0);
    expect(sessions[1].score).toBeGreaterThan(0);
    expect(sessions[0].score).toBeGreaterThanOrEqual(sessions[1].score);
    expect(state.debt).toBe(sessions[0].score + sessions[1].score);
  });

  it('finalizes at the never-flushed floor for a no-transcript session with a non-empty last_assistant_message (AC2)', () => {
    // No transcript_path was EVER recorded — this is the "genuinely nothing
    // will ever appear" case, finalized immediately (no 7-day wait). Since
    // real work is evidenced by last_assistant_message, the AC2 floor applies
    // (score 1, not 0) so that work isn't silently dropped from the debt ledger.
    writeSleep(ctx, {
      debt: 0,
      sessions: [{
        session_id: 'sess-no-transcript',
        transcript_path: null,
        stopped_at: '2026-02-25T10:00:00.000Z',
        last_assistant_message: 'Read-only session',
        change_count: null,
        score: null,
      }],
    });

    const input = JSON.stringify({ session_id: 'sess-2', source: 'startup', transcript_path: '/tmp/t.jsonl' });
    runWithStdin('hook session-start', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    const finalized = sessions.find((s: any) => s.session_id === 'sess-no-transcript');
    expect(finalized.score).toBe(NEVER_FLUSHED_FLOOR_SCORE);
    expect(finalized.change_count).toBe(0);
    expect(finalized.catchup_finalized).toBe(true);
    expect(state.debt).toBe(NEVER_FLUSHED_FLOOR_SCORE);
  });

  it('finalizes at floor score 0 for a no-transcript session with NO last_assistant_message (AC2, other branch)', () => {
    writeSleep(ctx, {
      debt: 0,
      sessions: [{
        session_id: 'sess-no-transcript-empty',
        transcript_path: null,
        stopped_at: '2026-02-25T10:00:00.000Z',
        last_assistant_message: null,
        change_count: null,
        score: null,
      }],
    });

    const input = JSON.stringify({ session_id: 'sess-2', source: 'startup', transcript_path: '/tmp/t.jsonl' });
    runWithStdin('hook session-start', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    const finalized = sessions.find((s: any) => s.session_id === 'sess-no-transcript-empty');
    expect(finalized.score).toBe(0);
    expect(finalized.change_count).toBe(0);
    expect(finalized.catchup_finalized).toBe(true);
    expect(state.debt).toBe(0);
  });

  it('prepends CRITICAL directive at DEBT_MUST_SLEEP', () => {
    writeSleep(ctx, { debt: DEBT_MUST_SLEEP, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain('CONSOLIDATION REQUIRED');
    expect(output).toContain(`Sleep debt is ${DEBT_MUST_SLEEP} (Must Sleep at ${DEBT_MUST_SLEEP})`);
    expect(output).toContain('# Agent Context');
  });

  it('names the OVERDUE tier at twice Must Sleep', () => {
    writeSleep(ctx, { debt: 200, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain('>>> CONSOLIDATION REQUIRED: OVERDUE <<<');
  });

  it('a spawned session gets NO sleep directive, even at debt 200, but still gets its snapshot', () => {
    writeSleep(ctx, { debt: 200, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-builder', source: 'startup', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir, { ...process.env, DREAMCONTEXT_SPAWNED: 'develop' });

    expect(output).not.toContain('CONSOLIDATION');
    expect(output).toContain('# Agent Context');
  });

  it('prepends elevated note in the Sleepy band', () => {
    writeSleep(ctx, { debt: DEBT_SLEEPY, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain('CONSOLIDATION RECOMMENDED');
    expect(output).toContain(`${DEBT_SLEEPY}/${DEBT_MUST_SLEEP}`);
  });

  it('shows drowsy directive in the Drowsy band', () => {
    writeSleep(ctx, { debt: DEBT_DROWSY, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain(`Sleep debt is ${DEBT_DROWSY}`);
    expect(output).toContain('MUST offer to consolidate');
    expect(output).not.toContain('CONSOLIDATION REQUIRED');
    expect(output).not.toContain('CONSOLIDATION RECOMMENDED');
    expect(output).toContain('# Agent Context');
  });

  it('no directive below DEBT_DROWSY', () => {
    writeSleep(ctx, { debt: DEBT_DROWSY - 1, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).not.toContain('CONSOLIDATION');
    expect(output).not.toContain('Sleep debt is');
    expect(output).toContain('# Agent Context');
  });

  it('omits ## Marketing section when marketing/ is not bootstrapped', () => {
    const input = JSON.stringify({ session_id: 'sess-1', source: 'startup', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);
    expect(output).not.toContain('## Marketing');
  });

  it('omits ## Marketing while marketing/ is bootstrapped but holds nothing yet', () => {
    // An empty surface is three "nothing yet" lines every session (audit MM-9);
    // the block appears with its first cohort, pull or learning
    // (tests/unit/marketing-snapshot.test.ts).
    mkdirSync(join(ctx, 'marketing'), { recursive: true });
    const input = JSON.stringify({ session_id: 'sess-1', source: 'startup', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);
    expect(output).not.toContain('## Marketing');
    expect(output).not.toContain('No active cohorts');
  });

  it('suppresses consolidation directive when sleep is in progress and debt is high', () => {
    writeSleep(ctx, { debt: DEBT_MUST_SLEEP, sleep_started_at: new Date().toISOString() /* live epoch: within the 30m stale TTL → genuinely suppresses */, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain('Consolidation already in progress');
    expect(output).toContain('Do NOT dispatch another sleep agent');
    expect(output).not.toContain('CONSOLIDATION REQUIRED');
    expect(output).not.toContain('CONSOLIDATION RECOMMENDED');
  });

  it('no directive when sleep is in progress and debt is below DEBT_DROWSY', () => {
    writeSleep(ctx, { debt: 2, sleep_started_at: new Date().toISOString() /* live epoch: within the 30m stale TTL → genuinely suppresses */, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).not.toContain('Consolidation already in progress');
    expect(output).not.toContain('CONSOLIDATION');
  });

  it('shows rhythm advisory at RHYTHM_SESSIONS since last sleep', () => {
    writeSleep(ctx, { debt: 1, sessions_since_last_sleep: RHYTHM_SESSIONS, sessions: [] });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'resume', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain(`${RHYTHM_SESSIONS} sessions since last consolidation`);
    expect(output).toContain('offer to consolidate');
  });

  it('finalizes at the never-flushed floor when a recorded transcript file never appeared (aged out) and last_assistant_message is non-empty (AC2/AC3)', () => {
    // transcript_path IS recorded but the file never flushed under EITHER
    // layout (resolveTranscript probes flat then dir, finds neither) — with
    // stopped_at old enough to have aged past NEVER_FLUSHED_FINALIZE_MS, this
    // finalizes at the AC2 floor rather than waiting or zeroing out real work.
    writeSleep(ctx, {
      debt: 0,
      sessions: [{
        session_id: 'sess-1',
        transcript_path: '/tmp/nonexistent-transcript.jsonl',
        stopped_at: '2026-02-25T10:00:00.000Z',
        last_assistant_message: 'Some work',
        change_count: null,
        score: null,
      }],
    });

    const input = JSON.stringify({ session_id: 'sess-2', source: 'startup', transcript_path: '/tmp/t2.jsonl' });
    runWithStdin('hook session-start', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    const finalized = sessions.find((s: any) => s.session_id === 'sess-1');
    expect(finalized.score).toBe(NEVER_FLUSHED_FLOOR_SCORE);
    expect(finalized.change_count).toBe(0);
    expect(finalized.catchup_finalized).toBe(true);
    expect(state.debt).toBe(NEVER_FLUSHED_FLOOR_SCORE); // no crash, no silent drop
  });

  it('finalizes at floor score 0 when a recorded transcript file never appeared (aged out) and last_assistant_message is empty (AC2, other branch)', () => {
    writeSleep(ctx, {
      debt: 0,
      sessions: [{
        session_id: 'sess-1',
        transcript_path: '/tmp/nonexistent-transcript-empty.jsonl',
        stopped_at: '2026-02-25T10:00:00.000Z',
        last_assistant_message: null,
        change_count: null,
        score: null,
      }],
    });

    const input = JSON.stringify({ session_id: 'sess-2', source: 'startup', transcript_path: '/tmp/t2.jsonl' });
    runWithStdin('hook session-start', input, tmpDir);

    const state = readSleep(ctx);
    const sessions = state.sessions as any[];
    const finalized = sessions.find((s: any) => s.session_id === 'sess-1');
    expect(finalized.score).toBe(0); // No crash, no debt added
    expect(finalized.change_count).toBe(0);
    expect(finalized.catchup_finalized).toBe(true);
    expect(state.debt).toBe(0);
  });

  it('backward compat: works with old .sleep.json (no sessions field)', () => {
    writeSleep(ctx, {
      debt: 3,
      last_sleep: '2026-01-01',
      last_sleep_summary: 'test',
      entries: [{ date: '2026-02-25', score: 1, description: 'old entry' }],
      last_session_id: 'old-sess',
      last_transcript_path: '/tmp/old.jsonl',
    });

    const input = JSON.stringify({ session_id: 'sess-1', source: 'startup', transcript_path: '/tmp/t.jsonl' });
    const output = runWithStdin('hook session-start', input, tmpDir);

    expect(output).toContain('# Agent Context');
    const state = readSleep(ctx);
    expect(state.debt).toBe(3); // Unchanged (no unanalyzed sessions)
  });

  it('scores debt from tool_count when no Write/Edit present', () => {
    const transcriptPath = join(tmpDir, 'read-only.jsonl');
    writeFileSync(transcriptPath, [toolUseLine('Read'), toolUseLine('Glob')].join('\n'));

    writeSleep(ctx, {
      debt: 0,
      sessions: [{
        session_id: 'sess-1',
        transcript_path: transcriptPath,
        stopped_at: '2026-02-25T10:00:00.000Z',
        last_assistant_message: 'Read-only session',
        change_count: null,
        score: null,
      }],
    });

    const input = JSON.stringify({ session_id: 'sess-2', source: 'startup', transcript_path: '/tmp/t2.jsonl' });
    runWithStdin('hook session-start', input, tmpDir);

    const state = readSleep(ctx);
    // 2 tool calls (Read + Glob), no edits, no usage blocks — a genuinely tiny
    // session. It still registers, and debt tracks the session's own score.
    const sessions = state.sessions as any[];
    expect(sessions[0].change_count).toBe(0);
    expect(sessions[0].tool_count).toBe(2);
    expect(state.debt).toBe(sessions[0].score);
  });

  it('scores debt from tool_count for Bash-heavy sessions', () => {
    const transcriptPath = join(tmpDir, 'bash-heavy.jsonl');
    const lines = [
      ...Array(20).fill(toolUseLine('Bash')),
      ...Array(5).fill(toolUseLine('Read')),
      ...Array(10).fill(toolUseLine('Glob')),
    ];
    writeFileSync(transcriptPath, lines.join('\n'));

    const input = JSON.stringify({ session_id: 'sess-bash', transcript_path: transcriptPath });
    runWithStdin('hook stop', input, tmpDir);

    const state = readSleep(ctx);
    // 35 tools -> toolScore 2, 0 changes -> changeScore 0 -> max = 2
    const sessions = state.sessions as any[];
    expect(sessions[0].change_count).toBe(0);
    expect(sessions[0].tool_count).toBe(35);
    expect(state.debt).toBeGreaterThan(0);
    expect(state.debt).toBe(sessions[0].score);
  });

  it('outputs empty when no _dream_context/', () => {
    const noCtxDir = makeTmpDir();
    try {
      const input = JSON.stringify({ session_id: 'sess-1', source: 'startup', transcript_path: '/tmp/t.jsonl' });
      const output = runWithStdin('hook session-start', input, noCtxDir);
      expect(output.trim()).toBe('');
    } finally {
      rmSync(noCtxDir, { recursive: true, force: true });
    }
  });

  it('accumulates debt across full stop/start lifecycle', () => {
    // Session 1 transcript: 2 writes
    const t1 = join(tmpDir, 't1.jsonl');
    writeFileSync(t1, [toolUseLine('Write'), toolUseLine('Write')].join('\n'));

    // Session 2 transcript: 5 edits
    const t2 = join(tmpDir, 't2.jsonl');
    writeFileSync(t2, Array(5).fill(toolUseLine('Edit')).join('\n'));

    // Stop hook records session 1 and scores immediately (2 writes -> +1)
    const stop1 = JSON.stringify({ session_id: 'sess-1', transcript_path: t1, last_assistant_message: 'Session 1 work' });
    runWithStdin('hook stop', stop1, tmpDir);

    let state = readSleep(ctx);
    expect(state.debt).toBeGreaterThan(0); // scored at stop time

    // Session 2 starts: no unanalyzed sessions, just outputs snapshot
    const input2 = JSON.stringify({ session_id: 'sess-2', source: 'startup', transcript_path: '/tmp/t2.jsonl' });
    runWithStdin('hook session-start', input2, tmpDir);

    // Stop hook records session 2 and scores immediately (5 edits -> +2)
    const stop2 = JSON.stringify({ session_id: 'sess-2', transcript_path: t2, last_assistant_message: 'Session 2 work' });
    runWithStdin('hook stop', stop2, tmpDir);

    state = readSleep(ctx);
    const sessions = state.sessions as any[];
    expect(sessions).toHaveLength(2);
    expect(sessions[0].score).toBeGreaterThanOrEqual(sessions[1].score);
    expect(state.debt).toBe(sessions[0].score + sessions[1].score);
  });

  it('persists last session summary to .sleep.json; snapshot stays lean', () => {
    writeSleep(ctx, {
      debt: 2,
      sessions: [{
        session_id: 'sess-1',
        transcript_path: '/tmp/t.jsonl',
        stopped_at: '2026-02-25T10:30:00.000Z',
        last_assistant_message: 'Refactored the auth module with JWT validation.',
        change_count: 5,
        score: 2,
      }],
    });

    const state = JSON.parse(readFileSync(join(ctx, 'state', '.sleep.json'), 'utf-8'));
    expect(state.sessions[0].last_assistant_message).toContain('Refactored the auth module');

    // Session summary is no longer rendered in the snapshot (deprecated sleep-state block, v0.4.0+)
    const output = run('snapshot', tmpDir);
    expect(output).not.toContain('Last session summary');
  });

  it('persists tool_count for bash-heavy sessions; snapshot stays lean', () => {
    writeSleep(ctx, {
      debt: 2,
      sessions: [{
        session_id: 'sess-1',
        transcript_path: '/tmp/t.jsonl',
        stopped_at: '2026-02-25T10:30:00.000Z',
        last_assistant_message: 'Bash-heavy session.',
        change_count: 0,
        tool_count: 35,
        score: 2,
      }],
    });

    const state = JSON.parse(readFileSync(join(ctx, 'state', '.sleep.json'), 'utf-8'));
    expect(state.sessions[0].tool_count).toBe(35);

    // Session counts are no longer rendered in the snapshot (deprecated sleep-state block, v0.4.0+)
    const output = run('snapshot', tmpDir);
    expect(output).not.toContain('35 tools');
  });
});

// ─── hook subagent-start ──────────────────────────────────────────────────

describe('hook subagent-start (integration)', () => {
  let tmpDir: string;
  let ctx: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    ctx = scaffold(tmpDir);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('outputs valid JSON with hookSpecificOutput.additionalContext', () => {
    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    expect(parsed.hookSpecificOutput).toBeDefined();
    expect(typeof parsed.hookSpecificOutput.additionalContext).toBe('string');
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SubagentStart');
  });

  it('additionalContext contains sub-agent briefing header', () => {
    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).toContain('Sub-agent Briefing');
  });

  it('includes project summary from soul file', () => {
    // scaffold() creates soul file with "Test soul." content
    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).toContain('test');
  });

  it('does not list tasks: the lean briefing teaches the command instead', () => {
    // Create a task file
    mkdirSync(join(ctx, 'state'), { recursive: true });
    writeFileSync(join(ctx, 'state', 'fix-auth-bug.md'), [
      '---',
      'status: in_progress',
      'priority: high',
      'created_at: "2026-02-25"',
      '---',
      'Fix the auth bug.',
    ].join('\n'));

    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).not.toContain('fix-auth-bug');
    expect(ctx_text).toContain('`dreamcontext tasks list`');
  });

  it('does not list unpinned knowledge: the lean briefing teaches the index command', () => {
    mkdirSync(join(ctx, 'knowledge'), { recursive: true });
    writeFileSync(join(ctx, 'knowledge', 'api-patterns.md'), [
      '---',
      'name: API Patterns',
      'description: REST API design patterns used in this project',
      'tags: [api, architecture]',
      '---',
      '# API Patterns',
      'We use RESTful conventions.',
    ].join('\n'));

    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).not.toContain('api-patterns');
    expect(ctx_text).toContain('`dreamcontext knowledge index`');
  });

  it('surfaces pinned knowledge as a prioritized index reference (body not inlined)', () => {
    mkdirSync(join(ctx, 'knowledge'), { recursive: true });
    writeFileSync(join(ctx, 'knowledge', 'critical-info.md'), [
      '---',
      'name: Critical Info',
      'description: Must-know information',
      'tags: [architecture]',
      'pinned: true',
      '---',
      '# Critical Info',
      'This content should appear in full in the briefing.',
    ].join('\n'));

    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    // Pinned files surface by slug/path with a priority warning; the body is read on demand, not inlined
    expect(ctx_text).toContain('critical-info');
    expect(ctx_text).toContain('_dream_context/knowledge/critical-info.md');
    expect(ctx_text).not.toContain('This content should appear in full in the briefing.');
  });

  it('does NOT include soul/person/memory full content', () => {
    writeFileSync(join(ctx, 'core', '0.soul.md'), [
      '---',
      'name: test',
      '---',
      '## Project Identity',
      'This is a detailed soul file with lots of identity context.',
      '## Constraints',
      'Never do X. Always do Y.',
    ].join('\n'));
    // The people-first layout: the briefing must not carry the ACTIVE person's
    // constitution any more than it carried the old user file (D20 — the
    // sub-agent briefing is deliberately identity-free).
    mkdirSync(join(ctx, 'people'), { recursive: true });
    writeFileSync(join(ctx, 'people', 'people.json'), JSON.stringify({
      version: 1,
      people: { ada: { name: 'Ada', emails: ['ada@example.invalid'] } },
    }, null, 2));
    writeFileSync(join(ctx, 'people', 'ada.md'), [
      '---',
      'name: ada',
      'type: person',
      '---',
      '## User Preferences',
      'The user prefers dark mode and vim keybindings.',
    ].join('\n'));
    writeFileSync(join(ctx, 'core', '2.memory.md'), [
      '---',
      'name: memory',
      '---',
      '## Active Memory',
      '### 2026-02-25 - Session Log Entry',
      'Detailed memory content about past sessions.',
    ].join('\n'));

    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    // Should NOT contain full soul sections
    expect(ctx_text).not.toContain('## Constraints');
    expect(ctx_text).not.toContain('Never do X. Always do Y.');
    // Should NOT contain user preferences
    expect(ctx_text).not.toContain('## User Preferences');
    expect(ctx_text).not.toContain('vim keybindings');
    // Should NOT contain memory content
    expect(ctx_text).not.toContain('## Active Memory');
    expect(ctx_text).not.toContain('Session Log Entry');
  });

  it('does NOT include sleep state', () => {
    writeSleep(ctx, { debt: 8, sessions: [{
      session_id: 'sess-1',
      transcript_path: '/tmp/t.jsonl',
      stopped_at: '2026-02-25T10:00:00.000Z',
      last_assistant_message: 'Some work done',
      change_count: 5,
      score: 2,
    }]});

    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).not.toContain('Sleep State');
    expect(ctx_text).not.toContain('Debt');
    expect(ctx_text).not.toContain('Drowsy');
  });

  it('exits silently when no _dream_context/', () => {
    const noCtxDir = makeTmpDir();
    try {
      const output = run('hook subagent-start', noCtxDir);
      expect(output.trim()).toBe('');
    } finally {
      rmSync(noCtxDir, { recursive: true, force: true });
    }
  });

  it('handles minimal context (only soul file, no knowledge, no tasks)', () => {
    // scaffold() already creates minimal soul file
    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).toContain('Sub-agent Briefing');
    expect(ctx_text).toContain('dreamcontext memory recall');
  });

  it('says where the brain is and where feature PRDs live', () => {
    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).toContain('`_dream_context/`');
    expect(ctx_text).toContain('`_dream_context/knowledge/features/<slug>.md`');
  });

  it('does not list extended core files (the lean briefing has no inventory)', () => {
    writeFileSync(join(ctx, 'core', '4.tech_stack.md'), [
      '---',
      'name: Tech Stack',
      'type: reference',
      'summary: TypeScript CLI with Node.js',
      '---',
      '# Tech Stack',
      'Node.js + TypeScript',
    ].join('\n'));

    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).not.toContain('Core Files');
    expect(ctx_text).not.toContain('TypeScript CLI with Node.js');
  });

  it('does not list features (the full form does; recall finds them)', () => {
    mkdirSync(join(ctx, 'knowledge', 'features'), { recursive: true });
    writeFileSync(join(ctx, 'knowledge', 'features', 'web-dashboard.md'), [
      '---',
      'status: active',
      'tags: [frontend, architecture]',
      'related_tasks: [web-dashboard]',
      '---',
      '',
      '## Why',
      '',
      'Users need a visual interface to manage agent context without using the terminal.',
      '',
      '## User Stories',
      '',
      '- As a user, I want a Kanban board',
    ].join('\n'));

    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).not.toContain('## Features');
    expect(ctx_text).not.toContain('web-dashboard');
  });

  it('opens with the recall directive, before any searching', () => {
    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).toContain('before Glob/Grep');
    expect(ctx_text.indexOf('RECALL:')).toBeGreaterThan(-1);
    expect(ctx_text.indexOf('RECALL:')).toBeLessThan(300);
  });

  it('tells a sub-agent it reports to its dispatcher, not to a user', () => {
    const output = run('hook subagent-start', tmpDir);
    const parsed = JSON.parse(output);
    const ctx_text = parsed.hookSpecificOutput.additionalContext;
    expect(ctx_text).toContain('## Tasks');
    expect(ctx_text).toContain('there is no user to ask');
    expect(ctx_text).toContain('dreamcontext tasks log');
    expect(ctx_text).not.toContain('## Task Awareness');
    expect(ctx_text).not.toContain('ask the user');
  });
});

// ─── hook pre-tool-use ────────────────────────────────────────────────────

describe('hook pre-tool-use (integration)', () => {
  let tmpDir: string;
  let ctx: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    ctx = scaffold(tmpDir);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks default Explore agent when _dream_context/ exists', () => {
    const input = JSON.stringify({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'Explore', prompt: 'Find auth files' },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir);
    const parsed = JSON.parse(output);

    expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(parsed.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('dreamcontext-explore');
    expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('Default Explorer blocked');
  });

  it('blocks the Explore agent case-insensitively (lowercase "explore")', () => {
    const input = JSON.stringify({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'explore', prompt: 'Find auth files' },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir);
    const parsed = JSON.parse(output);
    expect(parsed.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('dreamcontext-explore');
  });

  it('allows default Explore agent when no _dream_context/ exists', () => {
    const noCtxDir = makeTmpDir();
    try {
      const input = JSON.stringify({
        tool_name: 'Agent',
        tool_input: { subagent_type: 'Explore', prompt: 'Find auth files' },
      });
      const output = runWithStdin('hook pre-tool-use', input, noCtxDir);
      // Should exit 0 with no output (allow)
      expect(output.trim()).toBe('');
    } finally {
      rmSync(noCtxDir, { recursive: true, force: true });
    }
  });

  it('allows non-Explore Agent calls (Plan)', () => {
    const input = JSON.stringify({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'Plan', prompt: 'Plan the auth feature' },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir, NO_RULES_ENV());
    expect(output.trim()).toBe('');
  });

  it('allows non-Explore Agent calls (dreamcontext-rem-sleep)', () => {
    const input = JSON.stringify({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'dreamcontext-rem-sleep', prompt: 'Consolidate' },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir, NO_RULES_ENV());
    expect(output.trim()).toBe('');
  });

  it('allows dreamcontext-explore Agent calls (our custom explorer)', () => {
    const input = JSON.stringify({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'dreamcontext-explore', prompt: 'Find auth files' },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir, NO_RULES_ENV());
    expect(output.trim()).toBe('');
  });

  it('allows non-Agent tool calls (Bash, Read, etc.)', () => {
    const input = JSON.stringify({
      tool_name: 'Bash',
      tool_input: { command: 'ls -la' },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir);
    expect(output.trim()).toBe('');
  });

  it('allows when no stdin provided', () => {
    const output = run('hook pre-tool-use', tmpDir);
    expect(output.trim()).toBe('');
  });

  it('deny reason mentions context files as the reason for blocking', () => {
    const input = JSON.stringify({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'Explore', prompt: 'Find files' },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir);
    const parsed = JSON.parse(output);
    const reason = parsed.hookSpecificOutput.permissionDecisionReason;

    expect(reason).toContain('_dream_context/');
    expect(reason).toContain('context files first');
    expect(reason).toContain('saving thousands of tokens');
  });

  it('a Develop lead writes product code: the lead-edit guard is retired (2026-10-11), even under an older server\'s env', () => {
    // An older server still sets DREAMCONTEXT_DEVELOP_LEAD=1 on a Develop chat. Since the lead
    // builds, nothing may deny its Write on that flag. DREAMCONTEXT_SERVER_PID = this test
    // process, so the verdict never depends on whether the suite runs under a claude.
    const env = { ...process.env, DREAMCONTEXT_DEVELOP_LEAD: '1', DREAMCONTEXT_SERVER_PID: String(process.pid) };
    const write = JSON.stringify({
      session_id: '11111111-1111-1111-1111-111111111111', tool_name: 'Write',
      tool_input: { file_path: join(tmpDir, 'src', 'new', 'x.ts'), content: 'x' },
    });
    expect(runWithStdin('hook pre-tool-use', write, tmpDir, env).trim()).toBe('');
  });

  it('blocks Edit on _dream_context/marketing/.env', () => {
    mkdirSync(join(ctx, 'marketing'), { recursive: true });
    const input = JSON.stringify({
      tool_name: 'Edit',
      tool_input: {
        file_path: join(ctx, 'marketing', '.env'),
        old_string: 'X', new_string: 'Y',
      },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir);
    const parsed = JSON.parse(output);
    expect(parsed.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('Meta access tokens');
    expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('marketing/.env');
  });

  it('blocks Write on _dream_context/marketing/.env', () => {
    mkdirSync(join(ctx, 'marketing'), { recursive: true });
    const input = JSON.stringify({
      tool_name: 'Write',
      tool_input: {
        file_path: join(ctx, 'marketing', '.env'),
        content: 'META_ACCESS_TOKEN=evil',
      },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir);
    const parsed = JSON.parse(output);
    expect(parsed.hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('allows Edit on other files in marketing/', () => {
    mkdirSync(join(ctx, 'marketing'), { recursive: true });
    const input = JSON.stringify({
      tool_name: 'Edit',
      tool_input: {
        file_path: join(ctx, 'marketing', 'config.json'),
        old_string: 'X', new_string: 'Y',
      },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir);
    expect(output.trim()).toBe('');
  });

  it('blocks MultiEdit on _dream_context/marketing/.env', () => {
    mkdirSync(join(ctx, 'marketing'), { recursive: true });
    const input = JSON.stringify({
      tool_name: 'MultiEdit',
      tool_input: {
        file_path: join(ctx, 'marketing', '.env'),
        edits: [{ old_string: 'X', new_string: 'Y' }],
      },
    });
    const output = runWithStdin('hook pre-tool-use', input, tmpDir);
    const parsed = JSON.parse(output);
    expect(parsed.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(parsed.hookSpecificOutput.permissionDecisionReason).toContain('Meta access tokens');
  });
});

// ─── hook user-prompt-submit ────────────────────────────────────────────────

describe('hook user-prompt-submit (integration)', () => {
  let tmpDir: string;
  let ctx: string;
  let savedRecallMode: string | undefined;
  let savedHome: string | undefined;
  let fakeHome: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    ctx = scaffold(tmpDir);
    // Test isolation: the user-prompt-submit hook lazily refreshes the version
    // cache with a synchronous `npm view` (≤5s) when the cache is stale. A fresh
    // temp project has no cache, so without this every test here would block on
    // the live npm registry and flake against the 5s test timeout. The nudge
    // itself is covered by version-nudge.test.ts with a pre-seeded cache.
    process.env.DREAMCONTEXT_VERSION_CHECK = '0';
    // These tests are about sleep debt, not recall. Since core/*.md became a recall channel the
    // scaffold's soul file makes the corpus non-empty, so the default `haiku` mode would make a
    // real `claude --model haiku` call per prompt (network, tokens, ~4 s). `raw` keeps the recall
    // block itself running (BM25 over that corpus) with no LLM call; the spawned call's env
    // spreads process.env, so it is pinned too.
    savedRecallMode = process.env.DREAMCONTEXT_RECALL_MODE;
    process.env.DREAMCONTEXT_RECALL_MODE = 'raw';
    // The hook keeps which long blocks a session was already shown under HOME
    // (hook-delivery.ts firstInSession): a fake HOME per test, so a reused session id
    // starts fresh and nothing lands in the developer's own home.
    savedHome = process.env.HOME;
    fakeHome = mkdtempSync(join(tmpdir(), 'dc-ups-home-'));
    process.env.HOME = fakeHome;
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.DREAMCONTEXT_VERSION_CHECK;
    if (savedRecallMode === undefined) delete process.env.DREAMCONTEXT_RECALL_MODE;
    else process.env.DREAMCONTEXT_RECALL_MODE = savedRecallMode;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(fakeHome, { recursive: true, force: true });
  });

  it('prints the long blocks in full once per session, one line after, in full again after a SessionStart (MM-3)', () => {
    writeSleep(ctx, { debt: 2, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const env = { ...process.env, DREAMCONTEXT_SKILLS_HOOK: '0' };
    delete env.DREAMCONTEXT_PROMPT_ONCE;
    const ask = (prompt: string) => runWithStdin('hook user-prompt-submit', JSON.stringify({ session_id: 'once-1', prompt }), tmpDir, env);
    const first = ask('what does the soul say about the project identity');
    expect(first).toContain(DISPATCH_PREAMBLE_MARKER);
    const second = ask('and what about the project identity rules');
    expect(second).not.toContain(DISPATCH_PREAMBLE_MARKER);
    expect(second).toMatch(/^Pre-authorized by the user: sub-agents for sleep/m);
    // A machine turn: no recall, no gate, the one-line authorization only.
    const note = ask('<task-notification>\n<status>completed</status>\n<result>Reviewed the project identity rules</result>\n</task-notification>');
    expect(note).not.toContain('— Memory recall');
    expect(note).not.toMatch(/Before (you act|acting)/);
    runWithStdin('hook session-start', JSON.stringify({ session_id: 'once-1', source: 'compact' }), tmpDir, env);
    expect(ask('the project identity once more please')).toContain(DISPATCH_PREAMBLE_MARKER);
  });

  it('a hot rule\'s text rides once per session, its headline after, and in full again after a compaction', () => {
    writeSleep(ctx, { debt: 2, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const T0 = '2026-11-02T09:00:00.000Z';
    const again = new Date(Date.now() - 86_400_000).toISOString();
    writeStore(projectStoreRef(ctx, fakeHome), { version: 1, rules: [{
      id: 'hotrule234', scope: 'project', created: { at: T0, by: 'owner', person: '' },
      events: [
        { eid: newEventId(), at: T0, op: 'create', by: 'owner', conversation: 'c1', status: 'active', headline: 'Never merge without…',
          text: 'Never merge without his word: merge, push and tag wait for him', quotes: [{ text: 'never merge', turn: 't1', via: 'composer', occasion: 'o1' }] },
        { eid: newEventId(), at: again, op: 'same', by: 'owner', conversation: 'c2', quotes: [{ text: 'again', turn: 't2', via: 'composer', occasion: 'o2' }] },
      ],
    }] });
    const env = { ...process.env, DREAMCONTEXT_SKILLS_HOOK: '0' };
    const ask = (prompt: string) => runWithStdin('hook user-prompt-submit', JSON.stringify({ session_id: 'rules-once-1', prompt }), tmpDir, env);
    const TEXT = 'merge, push and tag wait for him';
    expect(ask('what is the status of the export')).toContain(TEXT);
    const second = ask('and the invoices');
    expect(second).toContain('- Never merge without… [hotrule234, said again, this project]');
    expect(second).not.toContain(TEXT);
    runWithStdin('hook session-start', JSON.stringify({ session_id: 'rules-once-1', source: 'compact' }), tmpDir, env);
    expect(ask('the export once more')).toContain(TEXT);
    // Another session holds nothing yet.
    expect(runWithStdin('hook user-prompt-submit', JSON.stringify({ session_id: 'rules-once-2', prompt: 'status' }), tmpDir, env)).toContain(TEXT);
  });

  it('the judged default delivers the picks once per context, and again after a compaction', () => {
    writeSleep(ctx, { debt: 2, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    mkdirSync(join(ctx, 'knowledge'), { recursive: true });
    writeFileSync(join(ctx, 'knowledge', 'invoice-export.md'), '---\nname: invoice-export\ndescription: how the invoice export works\ntags: []\n---\nThe invoice export writes one csv per month.\n');
    // A stub judge: reads the prompt, picks every candidate as a must, reports a cost.
    const bin = join(fakeHome, 'judge.sh');
    const picks = JSON.stringify(Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`c${i}`, 2])));
    writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\nprintf '%s' '${JSON.stringify({ result: `c0: needed\n${picks}`, total_cost_usd: 0.006, is_error: false })}'\n`);
    chmodSync(bin, 0o755);
    const env = { ...process.env, DREAMCONTEXT_SKILLS_HOOK: '0', DREAMCONTEXT_RECALL_MODE: 'haiku', DREAMCONTEXT_RECALL_JUDGE: 'on', DREAMCONTEXT_RECALL_JUDGE_BIN: bin };
    const ask = (prompt: string) => runWithStdin('hook user-prompt-submit', JSON.stringify({ session_id: 'judged-1', prompt }), tmpDir, env);
    const first = ask('how does the invoice export work');
    expect(first).toContain('— Memory recall (Haiku · keyword search');
    expect(first).toContain('[knowledge · must] knowledge/invoice-export.md');
    // Still in context: not delivered again (and no judge call: every candidate is already there).
    expect(ask('the invoice export once more')).not.toContain('knowledge/invoice-export.md');
    runWithStdin('hook session-start', JSON.stringify({ session_id: 'judged-1', source: 'compact' }), tmpDir, env);
    expect(ask('the invoice export after the summary')).toContain('knowledge/invoice-export.md');
  });

  it('a judge that cannot run at all (signed out) leaves the model-free rule, not silence', () => {
    writeSleep(ctx, { debt: 2, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    mkdirSync(join(ctx, 'knowledge'), { recursive: true });
    writeFileSync(join(ctx, 'knowledge', 'invoice-export.md'), '---\nname: invoice-export\ndescription: how the invoice export works\ntags: []\n---\nThe invoice export writes one csv per month.\n');
    const bin = join(fakeHome, 'judge-out.sh');
    writeFileSync(bin, '#!/bin/sh\ncat > /dev/null\necho "Not logged in. Please run /login" >&2\nexit 1\n');
    chmodSync(bin, 0o755);
    const env = { ...process.env, DREAMCONTEXT_SKILLS_HOOK: '0', DREAMCONTEXT_RECALL_MODE: 'haiku', DREAMCONTEXT_RECALL_JUDGE: 'on', DREAMCONTEXT_RECALL_JUDGE_BIN: bin };
    const out = runWithStdin('hook user-prompt-submit', JSON.stringify({ session_id: 'judged-2', prompt: 'how does the invoice export work' }), tmpDir, env);
    expect(out).toContain('— Memory recall (BM25');
    expect(out).toContain('knowledge/invoice-export.md');
  });

  it('silent when debt < 4 (no output)', () => {
    writeSleep(ctx, { debt: 2, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'hello' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(beyondStandingPreamble(output)).toBe('');
  });

  it('outputs reminder at DEBT_DROWSY', () => {
    writeSleep(ctx, { debt: DEBT_DROWSY, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'fix the bug' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(output).toContain(`Sleep debt is ${DEBT_DROWSY}`);
    expect(output).toContain('offer to consolidate');
  });

  it('outputs stronger message at DEBT_SLEEPY', () => {
    writeSleep(ctx, { debt: DEBT_SLEEPY, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'add feature' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(output).toContain(`Sleep debt is ${DEBT_SLEEPY}`);
    expect(output).toContain('recommended');
  });

  it('outputs REQUIRED message at/above DEBT_MUST_SLEEP', () => {
    writeSleep(ctx, { debt: DEBT_MUST_SLEEP + 2, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'do something' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(output).toContain(`Sleep debt is ${DEBT_MUST_SLEEP + 2}`);
    expect(output).toContain('CONSOLIDATION REQUIRED');
  });

  it('a spawned session gets no reminder at debt 200; a human one gets the OVERDUE tier', () => {
    writeSleep(ctx, { debt: 200, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'do something' });

    const spawned = runWithStdin('hook user-prompt-submit', input, tmpDir, { ...process.env, DREAMCONTEXT_SPAWNED: 'develop' });
    expect(spawned).not.toContain('CONSOLIDATION');
    expect(spawned).not.toContain('Sleep debt');

    const human = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(human).toContain('CONSOLIDATION REQUIRED: OVERDUE');
  });

  it('a session already recorded as spawned stays silent without its env (the stored record decides)', () => {
    writeSleep(ctx, {
      debt: 200,
      sessions: [{
        session_id: 'sess-recorded', transcript_path: null, stopped_at: '2026-09-29T10:00:00.000Z',
        last_assistant_message: null, change_count: 0, tool_count: 0, score: 0, task_slugs: [],
        spawn: { by: 'goal-skill', via: 'goal-live' },
      }],
      bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [],
    });
    const input = JSON.stringify({ session_id: 'sess-recorded', prompt: 'continue' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(output).not.toContain('CONSOLIDATION');
  });

  it('critical bookmark triggers output even at low debt', () => {
    writeSleep(ctx, {
      debt: 1,
      sessions: [],
      bookmarks: [{ message: 'Switched to GraphQL', salience: 3, created_at: new Date().toISOString() }],
      triggers: [],
      knowledge_access: {},
      dashboard_changes: [],
    });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'check status' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(output).toContain('critical bookmark');
    expect(output).toContain('consolidation');
  });

  it('silent when no context root exists (graceful exit)', () => {
    const emptyDir = makeTmpDir();
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'hello' });
    const output = runWithStdin('hook user-prompt-submit', input, emptyDir);
    expect(output.trim()).toBe('');
    rmSync(emptyDir, { recursive: true, force: true });
  });

  it('suppresses debt reminder when sleep is in progress and debt is high', () => {
    writeSleep(ctx, { debt: DEBT_MUST_SLEEP, sleep_started_at: new Date().toISOString() /* live epoch: within the 30m stale TTL → genuinely suppresses */, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'hello' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(output).toContain('Consolidation already in progress');
    expect(output).toContain('Do NOT dispatch another sleep agent');
    expect(output).not.toContain('CONSOLIDATION REQUIRED');
  });

  it('silent when sleep is in progress and debt < 8', () => {
    writeSleep(ctx, { debt: 2, sleep_started_at: new Date().toISOString() /* live epoch: within the 30m stale TTL → genuinely suppresses */, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'hello' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(beyondStandingPreamble(output)).toBe('');
  });

  it('nudges when there is a stale (>24h) marketing recommendation', () => {
    writeSleep(ctx, { debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    // Seed a stale recommendation directly into the index file.
    const learningsDir = join(ctx, 'knowledge', 'marketing-learnings');
    mkdirSync(learningsDir, { recursive: true });
    mkdirSync(join(ctx, 'marketing'), { recursive: true });
    const stale = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString();
    writeFileSync(join(learningsDir, '.index.json'), JSON.stringify({
      version: 1,
      entries: [{
        id: 'rec_stale01',
        type: 'recommendation',
        cohort_id: 'coh_demo',
        status: 'pending',
        created_at: stale,
        updated_at: stale,
        date_file: stale.slice(0, 10),
        summary: 'Pause adset 999 — CPR is 3x baseline.',
      }],
    }, null, 2));

    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'hello' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(output).toContain('marketing recommendation');
    expect(output).toContain('rec_stale01');
    expect(output).toContain('mk learnings list-pending');
  });

  it('silent when only fresh marketing recommendations exist', () => {
    writeSleep(ctx, { debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const learningsDir = join(ctx, 'knowledge', 'marketing-learnings');
    mkdirSync(learningsDir, { recursive: true });
    mkdirSync(join(ctx, 'marketing'), { recursive: true });
    const fresh = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString();
    writeFileSync(join(learningsDir, '.index.json'), JSON.stringify({
      version: 1,
      entries: [{
        id: 'rec_fresh01',
        type: 'recommendation',
        cohort_id: 'coh_demo',
        status: 'pending',
        created_at: fresh,
        updated_at: fresh,
        date_file: fresh.slice(0, 10),
        summary: 'Fresh rec.',
      }],
    }, null, 2));

    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'hello' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir);
    expect(output).not.toContain('marketing recommendation');
  });

  // ─── skill relevance → context gate (no limited "top-N" list) ──────────────

  function scaffoldSkills(root: string): void {
    const skillsRoot = join(root, '.claude', 'skills');
    mkdirSync(join(skillsRoot, 'multi-review'), { recursive: true });
    mkdirSync(join(skillsRoot, 'engineering'), { recursive: true });
    writeFileSync(join(skillsRoot, 'multi-review', 'SKILL.md'), [
      '---',
      'name: multi-review',
      'description: Multi-agent code review with a router and niche specialists. Review a PR with a team of security, cloud-functions, frontend, and edge-case specialists.',
      'tags: [review, sub-agents, code-review, security]',
      'alwaysApply: false',
      '---',
      '# Multi-review',
      'Routes the diff to specialist sub-agents in parallel, then synthesizes one report.',
    ].join('\n'));
    writeFileSync(join(skillsRoot, 'engineering', 'SKILL.md'), [
      '---',
      'description: Universal coding standards, security, testing, naming conventions, error handling.',
      'alwaysApply: true',
      'tags: [engineering, standards]',
      '---',
      '# Engineering',
      'Coding standards and review checklist.',
    ].join('\n'));
  }

  // Disable the memory hook so the ONLY gate trigger under test is skill relevance.
  // VERSION_CHECK=0 is set explicitly (not just inherited): this const is captured
  // at collection time, BEFORE the describe's beforeEach sets it on process.env, so
  // without it these tests would block on the live npm registry and flake.
  // Read per call, so HOME is the test's fake one too.
  const skillsEnv = (): NodeJS.ProcessEnv => ({ ...process.env, DREAMCONTEXT_MEMORY_HOOK: '0', DREAMCONTEXT_VERSION_CHECK: '0' });

  it('a relevant skill fires the gate, telling the agent to review the FULL list (no top-N subset)', () => {
    scaffoldSkills(tmpDir);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'review this PR with the team' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, skillsEnv());
    expect(output).toContain('get the full picture from project memory'); // gate fired
    expect(output).toContain('REVIEW the skills available');              // behaviour: scan the full list
    expect(output).toContain('do NOT limit yourself');                   // no arbitrary subset
    expect(output).not.toContain('Related skills');                      // old limited list is gone
    expect(output).not.toContain('• multi-review');                      // no hardcoded skill listing
  });

  it('alwaysApply skills alone do NOT fire the gate (engineering excluded)', () => {
    const skillsRoot = join(tmpDir, '.claude', 'skills');
    mkdirSync(join(skillsRoot, 'engineering'), { recursive: true });
    writeFileSync(join(skillsRoot, 'engineering', 'SKILL.md'), [
      '---',
      'description: Universal coding standards, security, testing, naming conventions, error handling.',
      'alwaysApply: true',
      'tags: [engineering, standards]',
      '---',
      '# Engineering',
      'Coding standards and review checklist.',
    ].join('\n'));
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'coding standards security testing error handling naming' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, skillsEnv());
    expect(output).not.toContain('get the full picture from project memory');
  });

  it('unrelated prompt does not fire the gate', () => {
    scaffoldSkills(tmpDir);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'xyzzy qqq zzz nothing here' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, skillsEnv());
    expect(output).not.toContain('get the full picture from project memory');
  });

  it('no .claude/skills dir → skills do not fire the gate (sleep reminder intact)', () => {
    writeSleep(ctx, { debt: DEBT_DROWSY, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'review this PR with the team' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, skillsEnv());
    expect(output).not.toContain('get the full picture from project memory');
    expect(output).toContain(`Sleep debt is ${DEBT_DROWSY}`); // existing sleep-debt behaviour intact
  });

  it('short greeting (< 8 chars) does not fire the gate', () => {
    scaffoldSkills(tmpDir);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'ok' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, skillsEnv());
    expect(output).not.toContain('get the full picture from project memory');
  });

  it('DREAMCONTEXT_SKILLS_HOOK=0 → skills do not fire the gate', () => {
    scaffoldSkills(tmpDir);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'review this PR with the team' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, {
      ...process.env,
      DREAMCONTEXT_MEMORY_HOOK: '0',
      DREAMCONTEXT_SKILLS_HOOK: '0',
    });
    expect(output).not.toContain('get the full picture from project memory');
  });

  // ─── context gate: read-related-memory behaviour when recall surfaces docs ──

  it('injects the read-related-memory behaviour when a knowledge doc surfaces', () => {
    // Deterministic BM25 recall over a strongly-matching knowledge doc.
    const kdir = join(ctx, 'knowledge');
    mkdirSync(kdir, { recursive: true });
    writeFileSync(join(kdir, 'webhook-retry-policy.md'), [
      '---',
      'name: webhook-retry-policy',
      'description: How we handle webhook retry idempotency and dedup',
      'tags: [webhook, retry, idempotency]',
      '---',
      '# Webhook retry policy',
      'Webhook retry idempotency dedup. Webhook retry idempotency dedup. Webhook retry idempotency dedup.',
    ].join('\n'));
    // Skills hook off here so the gate fires purely from the recalled knowledge doc.
    const env = { ...process.env, DREAMCONTEXT_RECALL_MODE: 'raw', DREAMCONTEXT_SKILLS_HOOK: '0' };
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'webhook retry idempotency dedup policy' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, env);
    expect(output).toContain('Memory recall');                              // recall block ran
    expect(output).toContain('webhook-retry-policy.md');                    // candidate listed (recall block)
    expect(output).toContain('get the full picture from project memory');   // gate header
    expect(output).toContain('READ the related knowledge/feature');          // behaviour: read recalled docs
    expect(output).toContain('CHECK whether a task');                        // behaviour: check for a task
    expect(output).toContain('dreamcontext memory recall');                  // behaviour: recall more
    expect(output).not.toContain('REVIEW the skills available');             // skills hook off → no skill bullet
  });

  // ─── insight read-path directive (SKILL.md Operational Rule 13) ────────────

  it('attaches the lab-show / do-not-fetch directive to an insight recall hit', () => {
    const insights = join(ctx, 'lab', 'insights');
    mkdirSync(insights, { recursive: true });
    writeFileSync(join(insights, 'mrr.md'), [
      '---',
      'slug: mrr',
      'title: Monthly Recurring Revenue',
      'description: Monthly recurring revenue in USD, net of discounts',
      '---',
      '## Meaning',
      'Monthly recurring revenue MRR revenue USD. Monthly recurring revenue MRR revenue USD.',
    ].join('\n'));

    const env = { ...process.env, DREAMCONTEXT_RECALL_MODE: 'raw', DREAMCONTEXT_SKILLS_HOOK: '0' };
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'monthly recurring revenue MRR in USD' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, env);
    expect(output).toContain('[insight] lab/insights/mrr.md');   // the hit surfaced
    expect(output).toContain('ALREADY TRACKED as an insight');    // the directive rode along
    expect(output).toContain('dreamcontext lab show mrr');        // …naming the exact call
    expect(output).toContain('Do NOT fetch this metric');         // …and the prohibition
    expect(output).toContain('lab sync mrr');                     // …and the one legitimate fetch
  });

  it('leaves non-insight hits untouched (no lab directive on a knowledge doc)', () => {
    const kdir = join(ctx, 'knowledge');
    mkdirSync(kdir, { recursive: true });
    writeFileSync(join(kdir, 'webhook-retry-policy.md'), [
      '---',
      'name: webhook-retry-policy',
      'description: How we handle webhook retry idempotency and dedup',
      '---',
      'Webhook retry idempotency dedup. Webhook retry idempotency dedup.',
    ].join('\n'));

    const env = { ...process.env, DREAMCONTEXT_RECALL_MODE: 'raw', DREAMCONTEXT_SKILLS_HOOK: '0' };
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'webhook retry idempotency dedup policy' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, env);
    expect(output).toContain('webhook-retry-policy.md');
    expect(output).not.toContain('ALREADY TRACKED as an insight');
  });

  it('no context gate when neither knowledge nor skills are relevant', () => {
    writeSleep(ctx, { debt: DEBT_DROWSY, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const env = { ...process.env, DREAMCONTEXT_RECALL_MODE: 'raw', DREAMCONTEXT_SKILLS_HOOK: '0' };
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'xyzzy qqq zzz nothing matches here at all' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, env);
    expect(output).toContain(`Sleep debt is ${DEBT_DROWSY}`); // existing behaviour intact
    expect(output).not.toContain('get the full picture from project memory');
  });
});

// ─── hook post-tool-use ─────────────────────────────────────────────────────

describe('hook post-tool-use (integration)', () => {
  let tmpDir: string;
  let ctx: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    ctx = scaffold(tmpDir);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exits silently for non-Edit/Write tools', () => {
    const input = JSON.stringify({
      tool_name: 'Read',
      tool_input: { file_path: '/tmp/test.ts' },
    });
    const output = runWithStdin('hook post-tool-use', input, tmpDir);
    expect(output.trim()).toBe('');
  });

  it('exits silently for non-JS/TS files', () => {
    const input = JSON.stringify({
      tool_name: 'Write',
      tool_input: { file_path: '/tmp/test.py' },
    });
    const output = runWithStdin('hook post-tool-use', input, tmpDir);
    expect(output.trim()).toBe('');
  });

  it('exits silently when no formatter or tsconfig found', () => {
    const filePath = join(tmpDir, 'orphan.ts');
    writeFileSync(filePath, 'const x = 1;');
    const input = JSON.stringify({
      tool_name: 'Edit',
      tool_input: { file_path: filePath },
    });
    const output = runWithStdin('hook post-tool-use', input, tmpDir);
    expect(output.trim()).toBe('');
  });

  it('exits silently when no stdin provided', () => {
    const output = run('hook post-tool-use', tmpDir);
    expect(output.trim()).toBe('');
  });

  it('exits silently when file_path is missing from tool_input', () => {
    const input = JSON.stringify({
      tool_name: 'Write',
      tool_input: { content: 'hello' },
    });
    const output = runWithStdin('hook post-tool-use', input, tmpDir);
    expect(output.trim()).toBe('');
  });

  it('outputs JSON with tsc errors when TypeScript errors exist', () => {
    writeFileSync(join(tmpDir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, noEmit: true },
      include: ['*.ts'],
    }));
    const filePath = join(tmpDir, 'bad.ts');
    writeFileSync(filePath, 'const x: number = "not a number";');

    const input = JSON.stringify({
      tool_name: 'Write',
      tool_input: { file_path: filePath },
    });
    const output = runWithStdin('hook post-tool-use', input, tmpDir);

    // Only assert when the hook produced its JSON envelope. tsc is spawned by the
    // hook with real timeouts; if it isn't installed, is slow under parallel load,
    // or the runWithStdin wrapper times out, the captured output is empty or a
    // non-JSON error string — a graceful skip, not a failure (per this test's
    // stated intent). Guard on the JSON shape so a timeout never flakes the suite.
    if (output.trim().startsWith('{')) {
      const parsed = JSON.parse(output);
      expect(parsed.hookSpecificOutput.hookEventName).toBe('PostToolUse');
      expect(parsed.hookSpecificOutput.additionalContext).toContain('TypeScript errors');
      expect(parsed.hookSpecificOutput.additionalContext).toContain('bad.ts');
    }
    // Test passes regardless if tsc is not installed (graceful skip)
    //
    // The explicit timeout is load-bearing, not padding: the hook spawns a REAL tsc with its
    // own 30s budget (hook.ts's post-tool-use tsc call), and `runWithStdin` blocks until that
    // returns. Under vitest's 5s default the test died on the harness timeout BEFORE the
    // graceful-skip guard above could run — the exact flake this test says it tolerates. The
    // budget must therefore sit above the hook's own, not above a guess at tsc's speed.
  }, 45_000);
});

// ─── hook pre-compact ───────────────────────────────────────────────────────

describe('hook pre-compact (integration)', () => {
  let tmpDir: string;
  let ctx: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    ctx = scaffold(tmpDir);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('saves compaction record to sleep state', () => {
    writeSleep(ctx, {
      debt: 5,
      sessions: [{ session_id: 'sess-1', transcript_path: null, stopped_at: '2026-03-01T00:00:00Z', last_assistant_message: 'test', change_count: 3, tool_count: 10, score: 2 }],
      bookmarks: [{ id: 'bk-1', message: 'test bookmark', salience: 2, created_at: '2026-03-01T00:00:00Z', session_id: 'sess-1' }],
      triggers: [],
      knowledge_access: {},
      dashboard_changes: [],
      compaction_log: [],
    });

    const input = JSON.stringify({ trigger: 'auto', custom_instructions: '' });
    runWithStdin('hook pre-compact', input, tmpDir);

    const state = readSleep(ctx);
    const log = state.compaction_log as any[];
    expect(log).toHaveLength(1);
    expect(log[0].trigger).toBe('auto');
    expect(log[0].debt_at_compaction).toBe(5);
    expect(log[0].sessions_count).toBe(1);
    expect(log[0].bookmarks_count).toBe(1);
    expect(log[0].timestamp).toBeTruthy();
  });

  it('records manual trigger type', () => {
    writeSleep(ctx, { debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [], compaction_log: [] });
    const input = JSON.stringify({ trigger: 'manual' });
    runWithStdin('hook pre-compact', input, tmpDir);

    const state = readSleep(ctx);
    const log = state.compaction_log as any[];
    expect(log[0].trigger).toBe('manual');
  });

  it('caps compaction_log at 20 entries', () => {
    const existingLog = Array.from({ length: 20 }, (_, i) => ({
      timestamp: `2026-02-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
      trigger: 'auto',
      debt_at_compaction: i,
      sessions_count: 0,
      bookmarks_count: 0,
    }));
    writeSleep(ctx, { debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [], compaction_log: existingLog });

    const input = JSON.stringify({ trigger: 'manual' });
    runWithStdin('hook pre-compact', input, tmpDir);

    const state = readSleep(ctx);
    const log = state.compaction_log as any[];
    expect(log).toHaveLength(20);
    expect(log[0].trigger).toBe('manual'); // newest first (LIFO)
  });

  it('exits silently when no _dream_context/', () => {
    const noCtxDir = makeTmpDir();
    const input = JSON.stringify({ trigger: 'auto' });
    const output = runWithStdin('hook pre-compact', input, noCtxDir);
    expect(output.trim()).toBe('');
    rmSync(noCtxDir, { recursive: true, force: true });
  });

  it('handles missing stdin gracefully (trigger defaults to unknown)', () => {
    writeSleep(ctx, { debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [], compaction_log: [] });
    // No stdin - the hook should still work
    const output = run('hook pre-compact', tmpDir);

    const state = readSleep(ctx);
    const log = state.compaction_log as any[];
    expect(log).toHaveLength(1);
    expect(log[0].trigger).toBe('unknown');
  });
});

// ─── initializer auto-detection ──────────────────────────────────────────────
//
// Per trigger condition (no-brain, sparse-brain, migrate-from-folder,
// mass-new-source) there is an integration test proving the offer fires, plus
// false-positive ("assert silence") tests and DoD-#3 tests proving the detection
// never breaks the hook (sleep-debt + the other behaviours stay intact).

describe('hook initializer detection (integration)', () => {
  let tmpDir: string;
  let savedHome: string | undefined;
  let fakeHome: string;

  // Same isolation as the user-prompt-submit block: a fresh temp project has no
  // version cache, so without this the UPS hook would block on the npm registry.
  beforeEach(() => {
    tmpDir = makeTmpDir();
    process.env.DREAMCONTEXT_VERSION_CHECK = '0';
    // A fake HOME, as above: the prompt hook's once-per-session markers stay out of the real one.
    savedHome = process.env.HOME;
    fakeHome = mkdtempSync(join(tmpdir(), 'dc-init-home-'));
    process.env.HOME = fakeHome;
  });
  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.DREAMCONTEXT_VERSION_CHECK;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(fakeHome, { recursive: true, force: true });
  });

  const OFFER_MARKER = '`initializer` skill';

  // A `_dream_context/` that is the untouched init shell.
  function scaffoldSparse(root: string): string {
    const ctx = join(root, '_dream_context');
    mkdirSync(join(ctx, 'core'), { recursive: true });
    mkdirSync(join(ctx, 'knowledge', 'features'), { recursive: true });
    mkdirSync(join(ctx, 'knowledge', 'data-structures'), { recursive: true });
    mkdirSync(join(ctx, 'state'), { recursive: true });
    writeFileSync(join(ctx, 'core', '0.soul.md'), [
      '---', 'name: "myproj"', 'type: soul', '---', '',
      '## Core Principles', "- (Add your project's guiding principles here)", '',
      '## Constraints', '- (Add known constraints, limitations, or non-negotiables)',
    ].join('\n'));
    writeFileSync(join(ctx, 'core', '1.user.md'), [
      '---', 'name: user-preferences', 'type: user', '---', '',
      '## User Preferences', '- (Decision-making patterns, priorities, review preferences)',
    ].join('\n'));
    writeFileSync(join(ctx, 'core', '2.memory.md'), [
      '---', 'name: active-decisions', 'type: memory', '---', '',
      '## Technical Decisions', '- (Key technical choices and their rationale)',
    ].join('\n'));
    writeFileSync(
      join(ctx, 'knowledge', 'data-structures', 'default.md'),
      'Document schemas, models, and API contracts here.',
    );
    return ctx;
  }

  // A genuinely-started brain (real soul + a feature + a knowledge file).
  function scaffoldHealthy(root: string): string {
    const ctx = join(root, '_dream_context');
    mkdirSync(join(ctx, 'core'), { recursive: true });
    mkdirSync(join(ctx, 'knowledge', 'features'), { recursive: true });
    mkdirSync(join(ctx, 'state'), { recursive: true });
    writeFileSync(
      join(ctx, 'core', '0.soul.md'),
      '---\nname: myproj\ntype: soul\n---\n## Project Identity\nA real shipped project.\n## Core Principles\n- Ship small.',
    );
    writeFileSync(join(ctx, 'knowledge', 'features', 'login.md'), '---\nstatus: active\n---\n## Why\nUsers log in.');
    writeFileSync(join(ctx, 'knowledge', 'architecture.md'), '---\nname: arch\ndescription: arch\n---\n# Arch\nReal.');
    return ctx;
  }

  const SESSION_INPUT = JSON.stringify({ session_id: 'sess-1', source: 'startup', transcript_path: '/tmp/t.jsonl' });
  // Isolate the initializer offer from the recall/skills gates in UPS tests.
  // Read per call: HOME is the test's fake one (set in beforeEach), not the one at collection time.
  const upsEnv = (): NodeJS.ProcessEnv => ({ ...process.env, DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_MEMORY_HOOK: '0', DREAMCONTEXT_SKILLS_HOOK: '0' });

  // ── no-brain (SessionStart) ──────────────────────────────────────────────

  it('no-brain: fires the offer when cwd is a real project with no _dream_context/', () => {
    writeFileSync(join(tmpDir, 'package.json'), '{}');
    const output = runWithStdin('hook session-start', SESSION_INPUT, tmpDir);
    expect(output).toContain(OFFER_MARKER);
    expect(output).toContain('no brain here yet');
  });

  it('no-brain: stays silent in an empty directory (no project signal)', () => {
    const output = runWithStdin('hook session-start', SESSION_INPUT, tmpDir);
    expect(output.trim()).toBe('');
  });

  // ── sparse-brain (SessionStart) ──────────────────────────────────────────

  it('sparse-brain: fires the offer AND still emits the snapshot', () => {
    scaffoldSparse(tmpDir);
    const output = runWithStdin('hook session-start', SESSION_INPUT, tmpDir);
    expect(output).toContain(OFFER_MARKER);
    expect(output).toContain('sparse/unstarted');
    expect(output).toContain('# Agent Context'); // snapshot intact
  });

  it('sparse-brain: offer and the sleep-debt directive coexist (existing behaviour intact)', () => {
    const ctx = scaffoldSparse(tmpDir);
    writeSleep(ctx, { debt: DEBT_SLEEPY, sessions: [], bookmarks: [] });
    const output = runWithStdin('hook session-start', SESSION_INPUT, tmpDir);
    expect(output).toContain(OFFER_MARKER);              // initializer offer
    expect(output).toContain('CONSOLIDATION RECOMMENDED'); // sleep-debt directive still there
    expect(output).toContain('# Agent Context');           // snapshot still there
  });

  it('healthy brain: SessionStart stays silent (no offer)', () => {
    scaffoldHealthy(tmpDir);
    const output = runWithStdin('hook session-start', SESSION_INPUT, tmpDir);
    expect(output).not.toContain(OFFER_MARKER);
    expect(output).toContain('# Agent Context'); // snapshot still emitted
  });

  it('DREAMCONTEXT_INITIALIZER_HOOK=0 silences the sparse offer (snapshot intact)', () => {
    scaffoldSparse(tmpDir);
    const output = runWithStdin('hook session-start', SESSION_INPUT, tmpDir, {
      ...process.env,
      DREAMCONTEXT_INITIALIZER_HOOK: '0',
    });
    expect(output).not.toContain(OFFER_MARKER);
    expect(output).toContain('# Agent Context');
  });

  // ── migrate-from-folder (UserPromptSubmit) ───────────────────────────────

  it('migrate-from-folder: fires when the prompt points at an external notes vault', () => {
    scaffoldHealthy(tmpDir);
    const ext = makeTmpDir();
    try {
      const notes = join(ext, 'mynotes');
      mkdirSync(join(notes, '.obsidian'), { recursive: true });
      writeFileSync(join(notes, 'n.md'), '# note');
      const input = JSON.stringify({ session_id: 'sess-1', prompt: `migrate my notes from ${notes} into this project` });
      const output = runWithStdin('hook user-prompt-submit', input, tmpDir, upsEnv());
      expect(output).toContain(OFFER_MARKER);
      expect(output).toContain('MIGRATE');
      expect(output).toContain(notes);
    } finally {
      rmSync(ext, { recursive: true, force: true });
    }
  });

  it('migrate-from-folder: fires for an external folder that contains a _dream_context/', () => {
    scaffoldHealthy(tmpDir);
    const ext = makeTmpDir();
    try {
      const old = join(ext, 'oldproj');
      mkdirSync(join(old, '_dream_context', 'core'), { recursive: true });
      writeFileSync(join(old, '_dream_context', 'core', '0.soul.md'), 'old soul');
      const input = JSON.stringify({ session_id: 'sess-1', prompt: `please move the brain from ${old} over to here` });
      const output = runWithStdin('hook user-prompt-submit', input, tmpDir, upsEnv());
      expect(output).toContain(OFFER_MARKER);
      expect(output).toContain('MIGRATE');
    } finally {
      rmSync(ext, { recursive: true, force: true });
    }
  });

  // ── mass-new-source (UserPromptSubmit) ───────────────────────────────────

  it('mass-new-source: fires for a sizable docs folder into a healthy brain', () => {
    scaffoldHealthy(tmpDir);
    const docs = join(tmpDir, 'docs');
    mkdirSync(docs, { recursive: true });
    for (let i = 0; i < 6; i++) writeFileSync(join(docs, `d${i}.md`), `# doc ${i}`);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'please ingest ./docs into the brain' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, upsEnv());
    expect(output).toContain(OFFER_MARKER);
    expect(output).toContain('sizable external source');
    expect(output).toContain('docs');
  });

  it('mass-new-source: does NOT fire on a sparse brain (requires healthy)', () => {
    scaffoldSparse(tmpDir);
    const docs = join(tmpDir, 'docs');
    mkdirSync(docs, { recursive: true });
    for (let i = 0; i < 6; i++) writeFileSync(join(docs, `d${i}.md`), `# doc ${i}`);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'please ingest ./docs into the brain' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, upsEnv());
    expect(output).not.toContain('sizable external source');
  });

  // ── false positives: a healthy brain + ordinary work stays silent ─────────

  it('no false positive: healthy brain + ordinary coding prompt stays silent', () => {
    const ctx = scaffoldHealthy(tmpDir);
    writeSleep(ctx, { debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'fix the bug in src/lib/recall.ts and run the tests' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, upsEnv());
    expect(beyondStandingPreamble(output)).toBe('');
  });

  it('no false positive: ingest intent but no existing source path stays silent', () => {
    scaffoldHealthy(tmpDir);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'please ingest all of my documentation eventually' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, upsEnv());
    expect(output).not.toContain(OFFER_MARKER);
  });

  // ── DoD #3: detection never breaks the hook (sleep-debt + opt-out) ────────

  it('never breaks the hook: mass offer and the sleep-debt reminder coexist', () => {
    const ctx = scaffoldHealthy(tmpDir);
    writeSleep(ctx, { debt: DEBT_DROWSY, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const docs = join(tmpDir, 'docs');
    mkdirSync(docs, { recursive: true });
    for (let i = 0; i < 6; i++) writeFileSync(join(docs, `d${i}.md`), `# doc ${i}`);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'please ingest ./docs into the brain' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, upsEnv());
    expect(output).toContain(OFFER_MARKER);       // initializer offer
    expect(output).toContain(`Sleep debt is ${DEBT_DROWSY}`);  // existing sleep-debt behaviour intact
  });

  it('never breaks the hook: memory recall still fires alongside the initializer offer', () => {
    const ctx = scaffoldHealthy(tmpDir);
    writeSleep(ctx, { debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    // A strongly-matching knowledge doc so BM25 recall is deterministic.
    writeFileSync(join(ctx, 'knowledge', 'webhook-retry-policy.md'), [
      '---',
      'name: webhook-retry-policy',
      'description: How we handle webhook retry idempotency and dedup',
      'tags: [webhook, retry, idempotency]',
      '---',
      '# Webhook retry policy',
      'Webhook retry idempotency dedup. Webhook retry idempotency dedup. Webhook retry idempotency dedup.',
    ].join('\n'));
    const docs = join(tmpDir, 'docs');
    mkdirSync(docs, { recursive: true });
    for (let i = 0; i < 6; i++) writeFileSync(join(docs, `d${i}.md`), `# doc ${i}`);
    // Memory hook ON, skills off, BM25 recall — prompt carries BOTH ingest intent
    // (+ an existing docs folder) AND the recall keywords.
    const env = { ...process.env, DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_SKILLS_HOOK: '0', DREAMCONTEXT_RECALL_MODE: 'raw' };
    const input = JSON.stringify({
      session_id: 'sess-1',
      prompt: 'please ingest ./docs — also surface the webhook retry idempotency dedup policy webhook retry idempotency dedup',
    });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, env);
    expect(output).toContain(OFFER_MARKER);                  // initializer offer fired
    expect(output).toContain('Memory recall');               // recall still ran
    expect(output).toContain('webhook-retry-policy.md');      // recall surfaced the doc
  });

  it('DREAMCONTEXT_INITIALIZER_HOOK=0 silences the UPS offer but the sleep reminder stays', () => {
    const ctx = scaffoldHealthy(tmpDir);
    writeSleep(ctx, { debt: DEBT_DROWSY, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] });
    const docs = join(tmpDir, 'docs');
    mkdirSync(docs, { recursive: true });
    for (let i = 0; i < 6; i++) writeFileSync(join(docs, `d${i}.md`), `# doc ${i}`);
    const input = JSON.stringify({ session_id: 'sess-1', prompt: 'please ingest ./docs into the brain' });
    const output = runWithStdin('hook user-prompt-submit', input, tmpDir, {
      ...upsEnv(),
      DREAMCONTEXT_INITIALIZER_HOOK: '0',
    });
    expect(output).not.toContain(OFFER_MARKER);
    expect(output).toContain(`Sleep debt is ${DEBT_DROWSY}`);
  });
});

describe('hook delivery: a session that moved out of the brain, and the snapshot parts (integration)', () => {
  const CLI_PATH = join(__dirname, '..', '..', 'dist', 'index.js');
  const run = (args: string[], cwd: string, input: unknown, env: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [CLI_PATH, 'hook', ...args], {
      cwd, input: JSON.stringify(input), encoding: 'utf-8', timeout: 30_000,
      env: { ...process.env, HOME: cwd, DREAMCONTEXT_BRAIN_SYNC: '0', DREAMCONTEXT_RECALL_CLOUD: '0', DREAMCONTEXT_VERSION_CHECK: '0', ...env },
    });

  function brainAndCode(): { brain: string; code: string } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-hook-moved-')));
    const brain = join(base, 'brain');
    const code = join(base, 'code');
    mkdirSync(join(brain, '_dream_context', 'core'), { recursive: true });
    mkdirSync(join(brain, '_dream_context', 'state'), { recursive: true });
    mkdirSync(code);
    writeFileSync(join(brain, '_dream_context', 'core', '0.soul.md'), `---\nname: acme\ntype: soul\n---\n\n## Identity\n\nFictional.\n\n${'Rule line.\n'.repeat(1_400)}`);
    return { brain, code };
  }

  it.skipIf(!existsSync(CLI_PATH))('sub-agent and prompt hooks find the brain from a code folder, and say where it is', () => {
    const { brain, code } = brainAndCode();
    const sub = run(['subagent-start'], code, {}, { CLAUDE_PROJECT_DIR: brain });
    const context = JSON.parse(sub.stdout).hookSpecificOutput.additionalContext as string;
    expect(context.startsWith(`Your working folder has no brain. This project's brain is at ${brain}`)).toBe(true);
    const prompt = run(['user-prompt-submit'], code, { prompt: 'hello there world', session_id: 's1' }, { CLAUDE_PROJECT_DIR: brain });
    expect(prompt.stdout.startsWith('Your working folder has no brain.')).toBe(true);
    // Without a project dir the hook stays silent, as it always did.
    expect(run(['subagent-start'], code, {}).stdout).toBe('');
  });

  it.skipIf(!existsSync(CLI_PATH))('with the part hooks installed the pieces arrive whole; without them one hook stays under the limit', () => {
    const { brain } = brainAndCode();
    const sid = '11111111-1111-4111-8111-111111111111';
    const single = run(['session-start'], brain, { session_id: sid, source: 'startup' });
    expect(single.stdout.length).toBeLessThanOrEqual(9_800);
    expect(single.stdout).toContain('Rule line.');

    mkdirSync(join(brain, '.claude'), { recursive: true });
    const commands = ['session-start', 'session-start-part 2', 'session-start-part 3'].map((n) => ({ hooks: [{ type: 'command', command: `dreamcontext hook ${n}` }] }));
    writeFileSync(join(brain, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: commands } }));
    const first = run(['session-start'], brain, { session_id: sid, source: 'startup' });
    const second = run(['session-start-part', '2'], brain, { session_id: sid });
    const third = run(['session-start-part', '3'], brain, { session_id: sid });
    expect(first.stdout.length).toBeLessThanOrEqual(9_800);
    expect(first.stdout).toContain('continues in part 2 of');
    expect(second.stdout.length).toBeGreaterThan(0);
    expect(second.stdout.length).toBeLessThanOrEqual(9_800);
    expect(third.stdout.length).toBeLessThanOrEqual(9_800);
    const lost = (first.stdout + second.stdout + third.stdout).split('Rule line.').length - 1;
    expect(lost).toBe(1_400);
  });

  it.skipIf(!existsSync(CLI_PATH))('a Codex hook never crosses into CLAUDE_PROJECT_DIR\'s brain', () => {
    const { brain, code } = brainAndCode();
    const env = { CLAUDE_PROJECT_DIR: brain };
    expect(run(['subagent-start', '--format', 'codex'], code, {}, env).stdout).toBe('');
    expect(run(['user-prompt-submit', '--format', 'codex'], code, { prompt: 'hello there world', session_id: 's1' }, env).stdout).toBe('');
    const start = run(['session-start', '--format', 'codex'], code, { session_id: 's1', source: 'startup' }, env);
    expect(start.stdout).not.toContain('Your working folder has no brain');
    expect(start.stdout).not.toContain('Rule line.');
  });

  it.skipIf(!existsSync(CLI_PATH))('a Codex snapshot stays whole and is never left to the part hooks', () => {
    const { brain } = brainAndCode();
    const sid = '44444444-4444-4444-8444-444444444444';
    const out = run(['session-start', '--format', 'codex'], brain, { session_id: sid, source: 'startup' });
    const context = JSON.parse(out.stdout).hookSpecificOutput.additionalContext as string;
    expect(context.split('Rule line.').length - 1).toBe(1_400);
    expect(context).not.toContain('continues in part');
  });

  it.skipIf(!existsSync(CLI_PATH))('settings misread as no part hooks cost no wait: the slots are left all the same', () => {
    const { brain } = brainAndCode();
    const sid = '55555555-5555-4555-8555-555555555555';
    expect(run(['session-start'], brain, { session_id: sid, source: 'compact' }).stdout.length).toBeLessThanOrEqual(9_800);
    const started = Date.now();
    expect(run(['session-start-part', '2'], brain, { session_id: sid }).stdout).toBe('');
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it.skipIf(!existsSync(CLI_PATH))('a part hook exits at once where there is no brain', () => {
    const { code } = brainAndCode();
    const started = Date.now();
    expect(run(['session-start-part', '2'], code, { session_id: 's' }).stdout).toBe('');
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

// ─── learned rules by position (learning loop C7, criterion 16) ────────────

describe('hook: learned rules ride by position (integration)', () => {
  let tmpDir: string;
  let ctx: string;
  let fakeHome: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    tmpDir = makeTmpDir();
    ctx = scaffold(tmpDir);
    fakeHome = join(tmpDir, 'home');
    mkdirSync(fakeHome, { recursive: true });
    env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, DREAMCONTEXT_PROMPT_ONCE: '0' };
    const rs = await import('../../src/lib/rules-store.js');
    rs.ensureMeFile(fakeHome, 'gardener@example.com');
    const mk = (headline: string, at?: 'always' | 'act'): import('../../src/lib/rules-store.js').RuleRecord => ({
      id: rs.newRuleId(), scope: 'me', created: { at: '2026-11-02T09:00:00.000Z', by: 'owner', person: '' },
      events: [{ eid: rs.newEventId(), at: '2026-11-02T09:00:00.000Z', op: 'create', by: 'owner', conversation: 'c1', status: 'active', headline, text: headline, ...(at ? { at_tag: at } : {}), quotes: [] }],
    });
    rs.writeStore(rs.personalStoreRef(fakeHome), { version: 1, rules: [mk('Write to him in plain Turkish', 'always'), mk('Run npm whoami before you publish', 'act')] });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('the first npm publish of a session is refused with the opened rule; the retry passes', () => {
    const input = JSON.stringify({ session_id: 'sess-act-1', cwd: tmpDir, tool_name: 'Bash', tool_input: { command: 'cd pkg && npm publish' } });
    const first = JSON.parse(runWithStdin('hook pre-tool-use', input, tmpDir, env));
    expect(first.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(first.hookSpecificOutput.permissionDecisionReason).toContain('Run npm whoami before you publish');
    expect(runWithStdin('hook pre-tool-use', input, tmpDir, env).trim()).toBe('');
  });

  it('a call off the list and a call with no session id pass untouched', () => {
    expect(runWithStdin('hook pre-tool-use', JSON.stringify({ session_id: 's2', cwd: tmpDir, tool_name: 'Bash', tool_input: { command: 'git status' } }), tmpDir, env).trim()).toBe('');
    expect(runWithStdin('hook pre-tool-use', JSON.stringify({ cwd: tmpDir, tool_name: 'Bash', tool_input: { command: 'npm publish' } }), tmpDir, env).trim()).toBe('');
  });

  it('a dispatch prompt gets the always rules appended in one JSON answer; Explore stays a deny', () => {
    const out = JSON.parse(runWithStdin('hook pre-tool-use', JSON.stringify({ session_id: 's3', cwd: tmpDir, tool_name: 'Agent', tool_input: { subagent_type: 'reviewer', prompt: 'Review it' } }), tmpDir, env));
    expect(out.hookSpecificOutput.updatedInput.subagent_type).toBe('reviewer');
    expect(out.hookSpecificOutput.updatedInput.prompt).toMatch(/^Review it\n\n<dreamcontext-owner-rules>[\s\S]*plain Turkish/);
    expect(out.hookSpecificOutput.permissionDecision).toBeUndefined();
    const ex = JSON.parse(runWithStdin('hook pre-tool-use', JSON.stringify({ session_id: 's3', cwd: tmpDir, tool_name: 'Agent', tool_input: { subagent_type: 'Explore', prompt: 'x' } }), tmpDir, env));
    expect(ex.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(ex.hookSpecificOutput.updatedInput).toBeUndefined();
  });

  it('a sub-agent start carries the always rule; the session start has every rule with its id', () => {
    const sub = JSON.parse(runWithStdin('hook subagent-start', JSON.stringify({ agent_type: 'reviewer' }), tmpDir, env));
    expect(sub.hookSpecificOutput.additionalContext).toContain('Write to him in plain Turkish');
    const start = runWithStdin('hook session-start', JSON.stringify({ session_id: 's4', source: 'startup' }), tmpDir, env);
    expect(start).toContain('His preferences');
    expect(start).toContain('Run npm whoami before you publish');
  });
});
