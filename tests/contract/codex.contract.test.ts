/**
 * C2 fake run for the Codex adapter (plan gemini-esitlik criterion 4, D7): the adapter-level
 * cases over `codexAdapter`, plus the relocation's own checks: the same envelope cells as before,
 * the same refusals, and a run document read as the runners read it. Nothing is spawned.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listCodexRollouts } from '../../src/lib/agent-runtime/adapters/codex/history.js';
import { listSessions, readSession } from '../../src/lib/agent-runtime/core/history.js';
import {
  classifyCodex, codexAdapter, codexModeFor, readRunDocument, runCodexHeadless,
} from '../../src/lib/agent-runtime/adapters/codex/index.js';
import { SHORT_READ_POLICY } from '../../src/lib/agent-runtime/contract.js';
import { CODEX_READ_DENY_REFUSAL } from '../../src/lib/agent-runtime/adapters/codex/verbs.js';
import { policyForSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { baselineOf } from '../../src/lib/agent-runtime/core/surface-policy.js';
import { HEADLESS_ENVELOPES, envelopeMode, type HeadlessSurface } from '../../src/lib/t3-bridge/headless-envelope.js';
import { codexRuntimePolicy } from '../../src/lib/t3-bridge/policy.js';
import { runAdapterContract } from './agent-adapter.contract.js';

const LIMIT = "You've hit your usage limit. Upgrade to Pro or try again in 3 days 2 hours.";

runAdapterContract('codex', () => codexAdapter, 'fake', { fixtures: { limit: { text: LIMIT } } });

describe('Codex adapter: relocated, not upgraded (D7)', () => {
  it('is codex, with no stored alias and a family order', () => {
    expect([codexAdapter.id, codexAdapter.label, codexAdapter.storedIds, codexAdapter.familyOrder]).toEqual(['codex', 'Codex', [], ['gpt']]);
    expect(codexAdapter.surfaceArgv).toBeUndefined();
  });

  it("its capabilities.json surfaces are today's Codex column, cell for cell", () => {
    for (const s of Object.keys(HEADLESS_ENVELOPES) as HeadlessSurface[]) {
      const cell = codexAdapter.capabilities.surfaces[s] as { state: string; mode?: string; why?: string };
      expect(cell, s).toBeTruthy();
      expect(cell.state === 'no' ? null : cell.mode ?? null, s).toBe(HEADLESS_ENVELOPES[s].codex);
      expect(envelopeMode(s, 'codex'), s).toBe(HEADLESS_ENVELOPES[s].codex);
    }
  });

  it('maps a policy to a sandbox mode that is never full access, and refuses read denies', () => {
    expect(codexModeFor(SHORT_READ_POLICY)).toEqual({ refused: CODEX_READ_DENY_REFUSAL });
    for (const mode of ['bypassPermissions', 'auto', 'acceptEdits', 'default', 'dontAsk', 'plan']) {
      const got = codexModeFor(baselineOf(mode, 'headless', 'automation'));
      expect('mode' in got, mode).toBe(true);
      if ('mode' in got) expect(codexRuntimePolicy({ mode: got.mode, cwd: '/tmp/project' }).runtimeMode, mode).not.toBe('full-access');
    }
    expect(codexModeFor(baselineOf('default', 'headless'))).toEqual({ mode: 'default' });
    expect(codexModeFor(policyForSpec({ surface: 'automation', cwd: '/p', projectRoot: '/p' }))).toEqual({ mode: 'auto' });
  });

  it('classifies its limit sentence whole, and a quote of it as success', () => {
    expect(classifyCodex({ text: LIMIT, exitCode: 0 }).kind).toBe('limit');
    expect(classifyCodex({ text: `Earlier it said "${LIMIT}"; the work is below.`, exitCode: 0 }).kind).toBe('success');
    expect(classifyCodex({ text: '', exitCode: 1, stderr: 'boom' })).toEqual({ kind: 'error', text: 'boom' });
  });

  it('reads the t3-run document after shell noise, its limit included', () => {
    const doc = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK', session_id: '0b7f6c1e-1111-4222-8333-444455556666', dc_tool: 'codex' });
    expect(readRunDocument(`hello from zsh\n${doc}\n`)).toMatchObject({ result: 'OK', isError: false, sessionId: '0b7f6c1e-1111-4222-8333-444455556666', dcLimit: null });
    const limited = JSON.stringify({ type: 'result', is_error: true, result: LIMIT, session_id: null, dc_limit: { resetsAtMs: 5 } });
    expect(readRunDocument(limited)?.dcLimit).toEqual({ resetsAtMs: 5 });
  });

  it('refuses before spawning: a Claude-only surface, a fork, no Node', async () => {
    const spec = (surface: string) => ({ surface, cwd: '/p', projectRoot: '/p' });
    const board = await runCodexHeadless({ spec: spec('board-agent'), prompt: 'x', cwd: '/p' }, { node: null }).result;
    expect(board.outcome).toEqual({ kind: 'error', text: 'Pano ajanı kimlik bilgisi okuma yasağı taşır; Codex\'te bu yasağı yalnız kanca tutabilir, o yüzden Claude\'da çalışır.' });
    const fork = await runCodexHeadless({ spec: spec('automation'), prompt: 'x', cwd: '/p', fork: true }, { node: null }).result;
    expect(fork.outcome.kind).toBe('error');
    const noNode = await runCodexHeadless({ spec: spec('automation'), prompt: 'x', cwd: '/p' }, { node: null, cli: '/x/cli.js' }).result;
    expect(noNode.outcome).toEqual({ kind: 'error', text: 'Codex needs Node 22.16 or newer on this Mac.' });
    expect(await runCodexHeadless({ spec: spec('chat'), prompt: 'x', cwd: '/p' }).result).toMatchObject({ ok: false });
  });
});

describe('Codex history.list: the dated rollout layout core cannot walk', () => {
  it('lists every rollout under YYYY/MM/DD, newest day first, and core reads it with its cwd', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-codex-home-')));
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-codex-proj-')));
    try {
      const source = join(home, '.codex', 'sessions');
      const older = '0b7f6c1e-1111-4222-8333-444455556666';
      const newer = '0B7F6C1E-AAAA-4BBB-8CCC-DDDDEEEEFFFF';
      const write = (day: string[], id: string) => {
        const dir = join(source, ...day);
        mkdirSync(dir, { recursive: true });
        const ts = '2026-11-30T10:00:00.000Z';
        writeFileSync(join(dir, `rollout-2026-11-30T10-00-00-${id}.jsonl`), [
          JSON.stringify({ timestamp: ts, type: 'session_meta', payload: { id, cwd: project } }),
          JSON.stringify({ timestamp: ts, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'list the files' }] } }),
          JSON.stringify({ timestamp: ts, type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: 'ls' } }),
        ].join('\n') + '\n');
        return dir;
      };
      const oldDir = write(['2026', '11', '29'], older);
      write(['2026', '11', '30'], newer);
      // Not rollouts: a plain file, a folder that is no date, a bad id.
      writeFileSync(join(oldDir, 'notes.jsonl'), '{}\n');
      mkdirSync(join(source, 'archive'), { recursive: true });
      writeFileSync(join(source, 'archive', `rollout-x-${older}.jsonl`), '{}\n');
      writeFileSync(join(oldDir, 'rollout-x-not-a-uuid.jsonl'), '{}\n');
      if (process.platform !== 'win32') symlinkSync(oldDir, join(source, '2026', '11', '28'));

      const listed = listCodexRollouts(source);
      expect(listed.map((r) => r.id)).toEqual([newer.toLowerCase(), older]);
      expect(listed.every((r) => r.path.startsWith(source))).toBe(true);
      expect(listCodexRollouts(source, 1)).toHaveLength(1);
      expect(listCodexRollouts(join(home, 'missing'))).toEqual([]);
      expect(codexAdapter.history.list).toBeDefined();

      const sessions = listSessions({ projectRoot: project, home, adapters: [codexAdapter] }).sessions;
      expect(sessions.map((x) => [x.id, x.tool, x.cwd]).sort()).toEqual([[older, 'codex', project], [newer.toLowerCase(), 'codex', project]].sort());
      const read = readSession(older, { projectRoot: project, home, adapters: [codexAdapter] });
      expect(read?.cwd).toBe(project);
      expect(read?.text).toContain('list the files');
      expect(read?.text).toContain('"tool_use"');
      expect(readSession('../x', { projectRoot: project, home, adapters: [codexAdapter] })).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    }
  });
});
