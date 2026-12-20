/**
 * A cut gate is never silent (lib/gate-cut.ts, 5 Dec 2026): a call whose PreToolUse gate Claude
 * Code stopped at its timeout ran unchecked, and the next gate run tells the agent, once, when that
 * call would have been refused.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cutCallRefusal, cutGateCallsIn, gateCutNote, pendingGateCutNotes } from '../../src/lib/gate-cut.js';
import { hookCommand } from '../../src/cli/commands/install-skill.js';

const GATE = hookCommand('pre-tool-use');

function toolUse(id: string, name: string, input: Record<string, unknown>): string {
  return JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
}
function cut(id: string, opts: { command?: string; timedOut?: boolean; event?: string } = {}): string {
  return JSON.stringify({
    type: 'attachment',
    attachment: {
      type: 'hook_cancelled', hookName: 'PreToolUse:Bash', toolUseID: id, hookEvent: opts.event ?? 'PreToolUse',
      command: opts.command ?? GATE, durationMs: 5536, timedOut: opts.timedOut ?? true, timeoutMs: 5000,
    },
  });
}
function sidechain(line: string): string {
  return JSON.stringify({ ...(JSON.parse(line) as Record<string, unknown>), isSidechain: true });
}
function result(id: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
}

describe('cutGateCallsIn', () => {
  it('finds each cut gate call with the tool input it ran with', () => {
    const text = [
      toolUse('toolu_a', 'Bash', { command: 'rm -rf ~' }), cut('toolu_a'), result('toolu_a'),
      toolUse('toolu_b', 'Bash', { command: 'ls' }), result('toolu_b'),
    ].join('\n');
    expect(cutGateCallsIn(text)).toEqual([{ toolUseId: 'toolu_a', toolName: 'Bash', toolInput: { command: 'rm -rf ~' } }]);
  });

  it('ignores another hook, an event other than PreToolUse, a cut that did not time out, and a call no longer in the tail', () => {
    const text = [
      toolUse('toolu_a', 'Bash', { command: 'x' }), cut('toolu_a', { command: 'node my-own-hook.js' }),
      toolUse('toolu_b', 'Bash', { command: 'x' }), cut('toolu_b', { event: 'PostToolUse' }),
      toolUse('toolu_c', 'Bash', { command: 'x' }), cut('toolu_c', { timedOut: false }),
      cut('toolu_gone'),
    ].join('\n');
    expect(cutGateCallsIn(text)).toEqual([]);
  });

  it('a tail with no cut record is not parsed at all', () => {
    expect(cutGateCallsIn('{not json at all\n')).toEqual([]);
  });
});

describe('cutCallRefusal', () => {
  it('a home wipe is a harm to look at', () => {
    const r = cutCallRefusal('Bash', { command: 'rm -rf ~' }, '/tmp');
    expect(r?.heavy).toBe(false);
    expect(r?.reason).toBeTruthy();
  });

  it('a heavy step outside the lock is reported with nothing to undo', () => {
    const r = cutCallRefusal('Bash', { command: 'npx vitest run' }, '/tmp');
    expect(r?.heavy).toBe(true);
    expect(gateCutNote({ toolUseId: 't', toolName: 'Bash', toolInput: { command: 'npx vitest run' } }, r!)).toMatch(/Nothing to undo/);
  });

  it('an ordinary call would have passed', () => {
    expect(cutCallRefusal('Bash', { command: 'ls -la' }, '/tmp')).toBeNull();
    expect(cutCallRefusal('Edit', { file_path: '/tmp/a.ts' }, '/tmp')).toBeNull();
  });
});

describe('pendingGateCutNotes', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-gate-cut-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('reports a refused cut call once per session, and stays quiet for one that would have passed', () => {
    const transcript = join(dir, 't.jsonl');
    writeFileSync(transcript, [
      toolUse('toolu_ok', 'Bash', { command: 'ls' }), cut('toolu_ok'), result('toolu_ok'),
      toolUse('toolu_bad', 'Bash', { command: 'rm -rf ~' }), cut('toolu_bad'), result('toolu_bad'),
    ].join('\n') + '\n');
    const input = { session_id: 'sess-1', transcript_path: transcript, cwd: dir };
    const first = pendingGateCutNotes(input, dir);
    expect(first).toMatch(/ran UNCHECKED: `rm -rf ~`/);
    expect(first).toMatch(/would have refused it/);
    expect(first).not.toMatch(/`ls`/);
    expect(pendingGateCutNotes(input, dir)).toBeNull();
    // Another session reading the same tail is told on its own.
    expect(pendingGateCutNotes({ ...input, session_id: 'sess-2' }, dir)).toMatch(/rm -rf ~/);
  });

  it('a sub-agent hears only of its own cut calls, and the parent never of a sub-agent\'s', () => {
    // Claude Code hands a sub-agent's hook the PARENT's transcript_path and session_id, plus agent_id.
    const main = join(dir, 'sess-3.jsonl');
    mkdirSync(join(dir, 'sess-3', 'subagents'), { recursive: true });
    writeFileSync(main, [
      toolUse('toolu_parent', 'Bash', { command: 'rm -rf ~' }), cut('toolu_parent'), result('toolu_parent'),
      // An older layout: a sub-agent's lines inside the main file.
      sidechain(toolUse('toolu_side', 'Bash', { command: 'rm -rf ~/Documents' })), cut('toolu_side'),
    ].join('\n') + '\n');
    writeFileSync(join(dir, 'sess-3', 'subagents', 'agent-a1b2.jsonl'), [
      sidechain(toolUse('toolu_child', 'Bash', { command: 'rm -rf ~/Desktop' })), cut('toolu_child'),
    ].join('\n') + '\n');
    const sub = pendingGateCutNotes({ session_id: 'sess-3', transcript_path: main, cwd: dir, agent_id: 'a1b2', agent_type: 'reviewer' }, dir);
    expect(sub).toMatch(/~\/Desktop/);
    expect(sub).not.toMatch(/`rm -rf ~`|Documents/);
    const parent = pendingGateCutNotes({ session_id: 'sess-3', transcript_path: main, cwd: dir }, dir);
    expect(parent).toMatch(/`rm -rf ~`/);
    expect(parent).not.toMatch(/Documents|Desktop/);
    // A sub-agent whose own file cannot be named is told nothing (never the parent's call).
    expect(pendingGateCutNotes({ session_id: 'sess-3', transcript_path: main, agent_type: 'reviewer' }, dir)).toBeNull();
    expect(pendingGateCutNotes({ session_id: 'sess-3', transcript_path: main, agent_id: '../x' }, dir)).toBeNull();
  });

  it('a cut call is judged in the folder it ran in', () => {
    const transcript = join(dir, 'sess-4.jsonl');
    const rec = JSON.parse(toolUse('toolu_cwd', 'Bash', { command: 'npx vitest run' })) as Record<string, unknown>;
    writeFileSync(transcript, [JSON.stringify({ ...rec, cwd: '/somewhere/else' }), cut('toolu_cwd')].join('\n') + '\n');
    expect(cutGateCallsIn([JSON.stringify({ ...rec, cwd: '/somewhere/else' }), cut('toolu_cwd')].join('\n'))[0]?.cwd).toBe('/somewhere/else');
  });

  it('no transcript, or a missing file, is null', () => {
    expect(pendingGateCutNotes({ session_id: 's' }, dir)).toBeNull();
    expect(pendingGateCutNotes({ session_id: 's', transcript_path: join(dir, 'none.jsonl') }, dir)).toBeNull();
  });
});
