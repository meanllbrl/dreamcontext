/**
 * W2 Lane C (plan gemini-esitlik D4, D15, S3): `dreamcontext history`'s helpers and the history
 * readers made neutral. Fake HOME only, fictional projects; no CLI is spawned.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { knownSecretValues, parseSince, renderRecord } from '../../src/cli/commands/history.js';
import { CODEX_LIST_MAX, codexDroppedNote, codexHistory, codexRolloutsDropped, listCodexRollouts } from '../../src/lib/agent-runtime/adapters/codex/history.js';
import { readSession } from '../../src/lib/agent-runtime/core/history.js';
import { readTeammateTranscript } from '../../src/lib/headless-teammate.js';
import { upsertSessionOnStop, type SleepState } from '../../src/lib/sleep-consolidation.js';
import { findTranscriptBySessionId, neutralTranscriptRoots, transcriptCwdFallback } from '../../src/lib/transcript-locate.js';
import { listTranscriptFiles } from '../../src/lib/transcript-sessions.js';
import { stopRegistryTool } from '../../src/cli/commands/hook.js';

let home: string;
let project: string;
const GEMINI_ID = '0b2f7c1e-6a4d-4e8f-9c3b-5d1a2e7f9a10';
const CLAUDE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const geminiDir = (): string => join(home, '.dreamcontext', 't3', 'transcripts');
const line = (o: Record<string, unknown>): string => JSON.stringify(o);

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-history-')));
  project = join(home, 'projects', 'fictional-shop');
  mkdirSync(project, { recursive: true });
  mkdirSync(geminiDir(), { recursive: true });
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('history list|read helpers', () => {
  it('reads --since as an ISO date or a span back from now', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    expect(parseSince('3d', now)).toBe(now - 3 * 86_400_000);
    expect(parseSince('12h', now)).toBe(now - 12 * 3_600_000);
    expect(parseSince('2026-11-01', now)).toBe(Date.parse('2026-11-01'));
    expect(parseSince('soon', now)).toBeNull();
  });

  it('renders who spoke and every tool call', () => {
    expect(renderRecord(line({ type: 'user', timestamp: '2026-11-30T10:00:00.000Z', message: { role: 'user', content: 'fix the cart' } })))
      .toEqual(['[2026-11-30T10:00:00Z] user: fix the cart']);
    const out = renderRecord(line({ type: 'assistant', message: { role: 'assistant', content: [
      { type: 'text', text: 'Done.' }, { type: 'tool_use', name: 'Edit', input: { file_path: '/p/cart.ts' } },
      { type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'no such file' }] },
    ] } }));
    expect(out).toEqual(['assistant: Done.', 'tool Edit {"file_path":"/p/cart.ts"}', 'result (error): no such file']);
    expect(renderRecord('not json')).toEqual([]);
  });

  it('feeds only secret-named env values of 8+ characters to the second redaction step', () => {
    expect(knownSecretValues({ DREAMCONTEXT_SUPER_TOKEN: 'fictional-window-token-1', PATH: '/usr/bin', SHORT_TOKEN: 'abc', HOME: '/h' }))
      .toEqual(['fictional-window-token-1']);
  });

  it('reads a Gemini session with its tool calls, redacted, a commit SHA kept', () => {
    const sha = 'a3f1c9e2b7d4058e6f1a2b3c4d5e6f7a8b9c0d1e';
    writeFileSync(join(geminiDir(), `${GEMINI_ID}.jsonl`), [
      line({ type: 'user', sessionId: GEMINI_ID, cwd: project, tool: 'gemini', message: { role: 'user', content: `deploy ${sha}` } }),
      line({ type: 'assistant', sessionId: GEMINI_ID, cwd: project, tool: 'gemini', message: { role: 'assistant', content: [
        { type: 'tool_use', name: 'Bash', input: { command: 'curl -H "Authorization: Bearer abcdefghijklmnop1234" https://example.invalid' } },
      ] } }),
    ].join('\n') + '\n');
    const r = readSession(GEMINI_ID, { projectRoot: project, home });
    expect(r?.tool).toBe('gemini');
    const shown = r!.text.split('\n').flatMap(renderRecord);
    expect(shown.some((l) => l.startsWith('tool Bash'))).toBe(true);
    expect(r!.text).toContain(sha);
    expect(r!.text).not.toContain('abcdefghijklmnop1234');
    // Another project's reader never sees it.
    expect(readSession(GEMINI_ID, { projectRoot: join(home, 'projects', 'other-shop'), home })).toBeNull();
  });
});

describe('the readers find a Gemini transcript like a Claude one', () => {
  it('finds both by id, and fills an old Gemini transcript\'s folder from the thread registry', () => {
    const claudeDir = join(home, '.claude', 'projects', '-x-fictional-shop');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, `${CLAUDE_ID}.jsonl`), `${line({ type: 'user', cwd: project, message: { role: 'user', content: 'hi' } })}\n`);
    writeFileSync(join(geminiDir(), `${GEMINI_ID}.jsonl`), `${line({ type: 'user', message: { role: 'user', content: 'old, no cwd' } })}\n`);
    expect(findTranscriptBySessionId([CLAUDE_ID], home)).toBe(join(claudeDir, `${CLAUDE_ID}.jsonl`));
    expect(findTranscriptBySessionId([GEMINI_ID], home)).toBe(join(geminiDir(), `${GEMINI_ID}.jsonl`));
    expect(findTranscriptBySessionId(['../etc/passwd'], home)).toBeNull();
    expect(neutralTranscriptRoots(home)).toEqual(expect.arrayContaining([realpathSync(join(home, '.claude', 'projects')), realpathSync(geminiDir())]));

    expect(transcriptCwdFallback(GEMINI_ID, join(geminiDir(), `${GEMINI_ID}.jsonl`), home)).toBeNull();
    mkdirSync(join(home, '.dreamcontext', 't3', 'threads'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 't3', 'threads', `${GEMINI_ID}.jsonl`), `${line({ cwd: project, account: 'primary' })}\n`);
    expect(transcriptCwdFallback(GEMINI_ID, join(geminiDir(), `${GEMINI_ID}.jsonl`), home)).toBe(project);
  });

  it('the teammate reader reads a Gemini builder\'s transcript, and still refuses a link', () => {
    writeFileSync(join(geminiDir(), `${GEMINI_ID}.jsonl`), `${line({ type: 'assistant', cwd: project, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } })}\n`);
    expect(readTeammateTranscript(GEMINI_ID, home)?.raw).toContain('"ok"');
    const outside = join(home, 'outside.jsonl');
    writeFileSync(outside, 'x\n');
    const linked = '1b2f7c1e-6a4d-4e8f-9c3b-5d1a2e7f9a11';
    symlinkSync(outside, join(geminiDir(), `${linked}.jsonl`));
    expect(readTeammateTranscript(linked, home)).toBeNull();
  });

  it('Past chats list a Gemini session of this project only when asked, with its tool', () => {
    writeFileSync(join(geminiDir(), `${GEMINI_ID}.jsonl`), `${line({ type: 'user', cwd: project, message: { role: 'user', content: 'hi' } })}\n`);
    const other = '2b2f7c1e-6a4d-4e8f-9c3b-5d1a2e7f9a12';
    writeFileSync(join(geminiDir(), `${other}.jsonl`), `${line({ type: 'user', cwd: join(home, 'projects', 'other-shop'), message: { role: 'user', content: 'hi' } })}\n`);
    expect(listTranscriptFiles(project, home).files).toEqual([]);
    const files = listTranscriptFiles(project, home, { otherTools: true }).files;
    expect(files.map((f) => [f.id, f.tool])).toEqual([[GEMINI_ID, 'gemini']]);
  });
});

describe('sleep records the tool', () => {
  const empty: SleepState = {
    debt: 0, last_sleep: null, last_sleep_summary: null, sleep_started_at: null,
    last_consolidated_at: null, sessions_since_last_sleep: 0, sessions: [],
    bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [],
    compaction_log: [], recall_mode: 'hybrid', consolidation_depth: null,
    pendingMigrationNotices: [],
  } as unknown as SleepState;
  const stop = { session_id: 's', transcript_path: null, stopped_at: '2026-11-30T00:00:00.000Z', last_assistant_message: null, change_count: 1, tool_count: 1, score: 2, task_slugs: [] };

  it('keeps the registry id, and a later Stop that knows none keeps it', () => {
    const first = upsertSessionOnStop(empty, { ...stop, tool: 'gemini' });
    expect(first.sessions[0]!.tool).toBe('gemini');
    expect(upsertSessionOnStop(first, stop).sessions[0]!.tool).toBe('gemini');
  });

  it('maps the hook\'s stored tool word to a registry id', () => {
    expect(stopRegistryTool('antigravity')).toBe('gemini');
    expect(stopRegistryTool('codex')).toBe('codex');
    expect(stopRegistryTool(null)).toBe('claude');
  });
});

describe('the Codex list cap says what it left out', () => {
  it('counts the rollouts past the cap and names them', () => {
    const src = join(home, '.codex', 'sessions');
    const day = join(src, '2026', '11', '30');
    mkdirSync(day, { recursive: true });
    for (let i = 0; i < 3; i += 1) writeFileSync(join(day, `rollout-2026-11-30T10-0${i}-00-3b2f7c1e-6a4d-4e8f-9c3b-5d1a2e7f9a1${i}.jsonl`), '{}\n');
    expect(listCodexRollouts(src, 2)).toHaveLength(2);
    expect(codexRolloutsDropped()).toBe(1);
    expect(codexDroppedNote()).toContain('listelenmeyen 1 eski Codex oturumu');
    expect(codexHistory.dropped()).toBe(codexDroppedNote());
    expect(listCodexRollouts(src)).toHaveLength(3);
    expect(codexRolloutsDropped()).toBe(0);
    expect(CODEX_LIST_MAX).toBeGreaterThan(3);
  });
});
