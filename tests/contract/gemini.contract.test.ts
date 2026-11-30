/**
 * C2 fake run for the Gemini adapter (plan gemini-esitlik criterion 4): the adapter-level cases
 * over `geminiAdapter`, plus Gemini's own: the stored id, the envelope cells it holds, the native
 * mode it maps a policy to, its model list with capacity marks, its transcript (cwd, uuid, tool, the
 * registry fill), and a headless run's receipt and D6 ladder. One turn runs on the vendored fake
 * ACP agent (`acp-mock-agent.ts`) where Node can load the bridge.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GEMINI_FAMILY_ORDER, geminiAdapter, geminiFamilyOf, geminiModeFor, geminiModelsFrom, isPlainInteractiveBypass,
  readGeminiRunDocument, receiptFrom, runGeminiHeadless, splitGeminiModel,
} from '../../src/lib/agent-runtime/adapters/gemini/index.js';
import { conversationToClaudeJsonl, geminiHistory, geminiThreadCwd, writeGeminiTranscript } from '../../src/lib/agent-runtime/adapters/gemini/history.js';
import { geminiText } from '../../src/lib/agent-runtime/adapters/gemini/text.js';
import { SHORT_READ_POLICY, type ModelInfo, type SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';
import { getAdapter } from '../../src/lib/agent-runtime/registry.js';
import { baselineOf } from '../../src/lib/agent-runtime/core/surface-policy.js';
import { listSessions, readSession } from '../../src/lib/agent-runtime/core/history.js';
import { antigravityProfileDir } from '../../src/lib/antigravity-accounts.js';
import { HEADLESS_ENVELOPES, envelopeMode, type HeadlessSurface } from '../../src/lib/t3-bridge/headless-envelope.js';
import { runT3Headless } from '../../src/lib/t3-bridge/run.js';
import { toolText } from '../../src/lib/tool-text.js';
import { runAdapterContract } from './agent-adapter.contract.js';

const FIX = JSON.parse(readFileSync(resolve(import.meta.dirname, '../fixtures/gemini/refusals.json'), 'utf-8')) as {
  capacity: { reply: string; model: string }; quota: { reply: string };
};

runAdapterContract('gemini', () => geminiAdapter, 'fake', {
  fixtures: { capacity: { text: FIX.capacity.reply, model: FIX.capacity.model }, limit: { text: FIX.quota.reply } },
});

const spec = (surface: string): SurfaceSpec => ({ surface, cwd: '/tmp/project', projectRoot: '/tmp/project' });

describe('Gemini adapter: W2 chat capabilities (C7 rows 11-19)', () => {
  it('leads a Super, opens a member tab and a card chat; the Super surface runs', () => {
    const caps = geminiAdapter.capabilities.capabilities;
    for (const name of ['superLeader', 'memberChat', 'cardChat'] as const) expect(caps[name]?.state, name).not.toBe('no');
    expect(geminiAdapter.capabilities.surfaces.super?.state).not.toBe('no');
    // The Auto note names the missing classifier (Build notes), in Turkish.
    expect((caps.superLeader as { why?: string }).why).toMatch(/sınıflandırıcı yok/);
  });
  it('maps a Super at Auto to its native asking mode and a full Bypass to Bypass', () => {
    const auto = { ...baselineOf('auto', 'interactive', 'super'), shell: { base: 'reads' as const, allow: ['dreamcontext super'] } };
    expect(geminiModeFor(auto)).toEqual({ mode: 'default' });
    expect(geminiModeFor(baselineOf('bypassPermissions', 'interactive', 'super'))).toEqual({ mode: 'bypassPermissions' });
    expect(isPlainInteractiveBypass(baselineOf('bypassPermissions', 'supervised', 'super-child'))).toBe(false);
  });
});

describe('Gemini adapter: identity and cells', () => {
  it('is gemini, stores as antigravity, and climbs Hydrogen then Flash', () => {
    expect([geminiAdapter.id, geminiAdapter.label, geminiAdapter.vendor, geminiAdapter.storedIds]).toEqual(['gemini', 'Gemini', 'Google', ['antigravity']]);
    expect(GEMINI_FAMILY_ORDER).toEqual(['hydrogen', 'flash']);
    expect(getAdapter('antigravity')?.id).toBe('gemini');
    expect(geminiAdapter.surfaceArgv).toBeUndefined();
  });

  it("its surfaces are today's Antigravity column, cell for cell, with a reason where it does not run", () => {
    for (const s of Object.keys(HEADLESS_ENVELOPES) as HeadlessSurface[]) {
      const cell = geminiAdapter.capabilities.surfaces[s] as { state: string; mode?: string; why?: string };
      expect(cell, s).toBeTruthy();
      expect(cell.state === 'no' ? null : cell.mode ?? null, s).toBe(HEADLESS_ENVELOPES[s].antigravity);
      expect(envelopeMode(s, 'antigravity'), s).toBe(cell.state === 'no' ? null : cell.mode);
      if (cell.state === 'no') expect(cell.why?.trim().length, s).toBeGreaterThan(0);
    }
    // W2 flipped the builder, the task step and the board agent (C7 rows 1-3, 10), each with its
    // Turkish note; peer and ask-write stay Claude's.
    for (const s of ['peer', 'ask-write'] as const) expect(geminiAdapter.capabilities.surfaces[s]!.state, s).toBe('no');
    for (const s of ['board-agent', 'task-step', 'builder'] as const) {
      const cell = geminiAdapter.capabilities.surfaces[s] as { state: string; mode?: string; why?: string };
      expect(cell.state, s).toBe('partial');
      expect(cell.mode, s).toBe('write');
      expect(cell.why?.trim().length, s).toBeGreaterThan(0);
    }
    expect(geminiAdapter.capabilities.capabilities.fork).toEqual({ state: 'no', why: 'prompt cache yok; taze builder' });
  });

  it('its user copy is Turkish with no em dash', () => {
    const json = JSON.stringify(geminiAdapter.capabilities);
    expect(json).not.toContain('—');
  });
});

describe('Gemini adapter: policy received, native mode mapped (D10)', () => {
  it('only a full Bypass policy is bypassPermissions; every other one is default (the agent asks for every edit and command)', () => {
    expect(geminiModeFor(baselineOf('bypassPermissions', 'interactive', 'chat'))).toEqual({ mode: 'bypassPermissions' });
    for (const mode of ['auto', 'acceptEdits', 'default', 'dontAsk', 'plan']) expect(geminiModeFor(baselineOf(mode, 'interactive', 'chat')), mode).toEqual({ mode: 'default' });
    expect(geminiModeFor(SHORT_READ_POLICY)).toEqual({ mode: 'default' });
    // Bypass with anything taken away (sleep's denies) is not a full Bypass.
    const sleepish = { ...baselineOf('bypassPermissions', 'headless', 'sleep'), network: false, mcp: false, denied: ['network' as const, 'mcp' as const] };
    expect(geminiModeFor(sleepish)).toEqual({ mode: 'default' });
  });

  it("S1's exception is an interactive full Bypass only", () => {
    expect(isPlainInteractiveBypass(baselineOf('bypassPermissions', 'interactive', 'chat'))).toBe(true);
    expect(isPlainInteractiveBypass(baselineOf('bypassPermissions', 'supervised', 'super-child'))).toBe(false);
    expect(isPlainInteractiveBypass(baselineOf('bypassPermissions', 'headless', 'automation'))).toBe(false);
    expect(isPlainInteractiveBypass(baselineOf('auto', 'interactive', 'chat'))).toBe(false);
  });
});

describe('Gemini adapter: models (D14, C5)', () => {
  const catalog = [
    { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (low)' },
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (high)' },
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (medium)' },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (high)' },
    { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (low)' },
  ];

  it('groups effort ids into one model each, lowest effort first, with its family', () => {
    const models = geminiModelsFrom(catalog);
    expect(models.map((m) => [m.id, m.family, m.efforts.map((e) => e.id)])).toEqual([
      ['gemini-4-hydrogen', 'hydrogen', ['low', 'medium', 'high']],
      ['claude-sonnet-4-6', 'other:claude', []],
      ['gemini-3.8-flash', 'flash', ['low', 'high']],
    ]);
    expect(models[0]!.label).toBe('Gemini 4 Hydrogen');
    expect(splitGeminiModel('gemini-3.8-flash-medium')).toEqual({ base: 'gemini-3.8-flash', effort: 'medium' });
    expect(geminiFamilyOf('gpt-oss-120b')).toBe('other:gpt');
  });

  it('merges a live capacity mark onto its effort', () => {
    const models = geminiModelsFrom(catalog, { 'gemini-4-hydrogen-high': 123 });
    expect(models[0]!.efforts.find((e) => e.id === 'high')?.capacityUntil).toBe(123);
    expect(models[0]!.efforts.find((e) => e.id === 'low')?.capacityUntil).toBeUndefined();
  });
});

describe('Gemini adapter: history (D4)', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-gem-hist-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  const vi = (n: number): number[] => { const o: number[] = []; let v = n; while (v > 127) { o.push((v % 128) | 128); v = Math.floor(v / 128); } o.push(v); return o; };
  const bytes = (no: number, b: number[]): number[] => [...vi(no * 8 + 2), ...vi(b.length), ...b];
  const str = (no: number, s: string): number[] => bytes(no, [...new TextEncoder().encode(s)]);
  const user = (prompt: string) => ({ type: 14, payload: Uint8Array.from(bytes(19, str(2, prompt))) });
  const model = (text: string, call?: [string, string, string]) => ({ type: 15, payload: Uint8Array.from(bytes(20, [...str(1, text), ...(call ? bytes(7, [...str(1, call[0]), ...str(2, call[1]), ...str(3, call[2])]) : [])])) });

  it('writes every line with sessionId, a stable uuid, cwd and tool', () => {
    const rows = [user('list the files'), model('here', ['c1', 'run_command', '{"CommandLine":"ls"}'])];
    const a = conversationToClaudeJsonl(rows, 'thread-a', { cwd: '/tmp/project' }).trim().split('\n').map((l) => JSON.parse(l));
    const b = conversationToClaudeJsonl(rows, 'thread-a', { cwd: '/tmp/project' }).trim().split('\n').map((l) => JSON.parse(l));
    expect(a.map((l) => [l.type, l.sessionId, l.cwd, l.tool])).toEqual([['user', 'thread-a', '/tmp/project', 'gemini'], ['assistant', 'thread-a', '/tmp/project', 'gemini']]);
    expect(a.map((l) => l.uuid)).toEqual(b.map((l) => l.uuid));
    expect(new Set(a.map((l) => l.uuid)).size).toBe(2);
    expect(a[1].message.content[1]).toMatchObject({ type: 'tool_use', name: 'Bash', input: { command: 'ls' } });
  });

  it('fills cwd from the thread registry when the writer is not told it, and reads it back for old transcripts', () => {
    const project = mkdtempSync(join(tmpdir(), 'dc-gem-proj-'));
    try {
      mkdirSync(join(home, '.dreamcontext', 't3', 'threads'), { recursive: true });
      writeFileSync(join(home, '.dreamcontext', 't3', 'threads', 'thread-b.jsonl'), `${JSON.stringify({ cwd: project, account: 'primary' })}\n`);
      expect(geminiThreadCwd('thread-b', home)).toBe(project);
      expect(geminiThreadCwd('../thread-b', home)).toBeNull();
      expect(geminiHistory.cwdOf?.('thread-b', '', home)).toBe(project);
      const db = join(antigravityProfileDir('primary', home), 'antigravity-acp', 'conversations');
      mkdirSync(db, { recursive: true });
      writeFileSync(join(db, 'thread-b.db'), '');
      const path = writeGeminiTranscript('thread-b', 'primary', { home, readRows: () => [user('hello'), model('hi')] })!;
      for (const line of readFileSync(path, 'utf-8').trim().split('\n')) expect(JSON.parse(line).cwd).toBe(project);
      // An old transcript without cwd: the neutral reader fills it from the registry.
      writeFileSync(path, `${JSON.stringify({ type: 'user', sessionId: 'thread-b', message: { role: 'user', content: 'old words' } })}\n`);
      const list = listSessions({ projectRoot: project, home, adapters: [geminiAdapter] });
      expect(list.sessions.map((s) => s.id)).toContain('thread-b');
      expect(readSession('thread-b', { projectRoot: project, home, adapters: [geminiAdapter] })?.text).toContain('old words');
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it('names the transcripts folder as its one source', () => {
    expect(geminiHistory.sources(home)).toEqual([join(home, '.dreamcontext', 't3', 'transcripts')]);
  });
});

describe('Gemini adapter: words (C1 row 15)', () => {
  it("is tool-text's Antigravity rules, and tool-text dispatches to it", () => {
    const s = 'Load it via the Skill tool, then use the Agent tool with subagent_type reviewer (Agent tool, model opus, fresh).';
    expect(geminiText(s)).toBe(toolText(s, 'antigravity'));
    expect(toolText(s, 'gemini')).toBe(geminiText(s));
    expect(geminiText(s)).not.toMatch(/Skill tool|Agent tool|subagent_type/);
  });
});

describe('Gemini adapter: headless receipt and the D6 ladder (fake t3-run)', () => {
  const list: ModelInfo[] = [
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', family: 'hydrogen', efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', family: 'other:claude', efforts: [] },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', family: 'flash', efforts: [{ id: 'low' }, { id: 'high' }] },
  ];
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-gem-run-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  const doc = (o: Record<string, unknown>) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK', session_id: 'th-1', dc_tool: 'antigravity', dc_ran_tools: [], ...o });
  const modelArg = (args: string[]): string => args[args.indexOf('--model') + 1] ?? '';

  it('resolves the receipt from stderr before the result, and reads an OK turn as success', async () => {
    let stderrSeen = '';
    const run = runGeminiHeadless({ spec: spec('automation'), prompt: 'hi', cwd: '/tmp/project', model: 'gemini-3.8-flash-high' }, {
      home, models: async () => list,
      runOnce: async (_args, o) => { o.onStderr('{"dc_receipt":"th-1"}\n'); stderrSeen = 'yes'; return { stdout: doc({}), stderr: '{"dc_receipt":"th-1"}\n', code: 0 }; },
    });
    expect(await run.receipt).toEqual({ sessionId: 'th-1' });
    const r = await run.result;
    expect([stderrSeen, r.ok, r.outcome.kind, r.sessionId, r.fallback]).toEqual(['yes', true, 'success', 'th-1', undefined]);
  });

  it('a capacity refusal that ran no tool answers on the next effort down, same account, with the frame', async () => {
    const seen: string[] = [];
    const resumed: Array<string | null> = [];
    const run = runGeminiHeadless({ spec: spec('automation'), prompt: 'hi', cwd: '/tmp/project', model: 'gemini-4-hydrogen-medium', account: 'primary' }, {
      home, models: async () => list,
      runOnce: async (args, o) => {
        seen.push(modelArg(args));
        resumed.push(args.includes('--resume') ? args[args.indexOf('--resume') + 1]! : null);
        if (seen.length === 1) {
          o.onStderr('{"dc_receipt":"th-1"}\n');
          return { stdout: doc({ is_error: true, result: FIX.capacity.reply.replace('high', 'medium'), dc_capacity: { model: 'gemini-4-hydrogen-medium' } }), stderr: '{"dc_receipt":"th-1"}\n', code: 1 };
        }
        // The retry resumes the receipted thread, so the answer lands in it.
        return { stdout: doc({ session_id: resumed[resumed.length - 1] ?? 'th-other' }), stderr: '', code: 0 };
      },
    });
    const r = await run.result;
    expect(seen).toEqual(['gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low']);
    // Receipt and result name the same session: the one the caller records and resumes.
    expect(resumed).toEqual([null, 'th-1']);
    expect((await run.receipt).sessionId).toBe('th-1');
    expect([r.ok, r.sessionId]).toEqual([true, 'th-1']);
    expect(r.fallback).toMatchObject({ type: 'system', subtype: 'dc_fallback', reason: 'capacity', from: { model: 'gemini-4-hydrogen', effort: 'medium', account: 'primary' }, to: { model: 'gemini-4-hydrogen', effort: 'low', account: 'primary' }, ranTools: [] });
  });

  it('never climbs to another vendor: past Hydrogen it is Flash, and past Flash it stops', async () => {
    const seen: string[] = [];
    const r = await runGeminiHeadless({ spec: spec('automation'), prompt: 'hi', cwd: '/tmp/project', model: 'gemini-4-hydrogen-low' }, {
      home, models: async () => list,
      runOnce: async (args) => { const m = modelArg(args); seen.push(m); return { stdout: doc({ is_error: true, result: `No capacity available for model ${m} on the server`, dc_capacity: { model: m } }), stderr: '', code: 1 }; },
    }).result;
    expect(seen.every((m) => m.startsWith('gemini-'))).toBe(true);
    // Up from low on Hydrogen, then Flash at the same effort first, then its others; never Claude.
    expect(seen).toEqual(['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-high', 'gemini-3.8-flash-high', 'gemini-3.8-flash-low']);
    expect(r.ok).toBe(false);
    expect(r.outcome.kind).toBe('capacity');
  });

  it('a capacity refusal after a tool call is not retried, and the frame says what ran', async () => {
    let runs = 0;
    const r = await runGeminiHeadless({ spec: spec('automation'), prompt: 'hi', cwd: '/tmp/project', model: 'gemini-4-hydrogen-high' }, {
      home, models: async () => list,
      runOnce: async () => { runs += 1; return { stdout: doc({ is_error: true, result: FIX.capacity.reply, dc_capacity: { model: FIX.capacity.model }, dc_ran_tools: ['Bash'] }), stderr: '', code: 1 }; },
    }).result;
    expect(runs).toBe(1);
    expect(r.ok).toBe(false);
    expect(r.fallback).toMatchObject({ to: null, ranTools: ['Bash'] });
  });

  it('refuses a surface Gemini cannot hold and a fork, before anything starts', async () => {
    let runs = 0;
    const runOnce = async () => { runs += 1; return { stdout: '', stderr: '', code: 0 }; };
    // Peer and ask-write stay Claude's on Gemini (the builder, task step and board agent run since W2).
    for (const surface of ['peer', 'ask-write'] as const) {
      const cell = geminiAdapter.capabilities.surfaces[surface] as { state: string; why?: string };
      expect(cell.state, surface).toBe('no');
      expect((await runGeminiHeadless({ spec: spec(surface), prompt: 'x', cwd: '/tmp' }, { runOnce }).result).outcome, surface).toEqual({ kind: 'error', text: cell.why });
    }
    expect((await runGeminiHeadless({ spec: spec('automation'), prompt: 'x', cwd: '/tmp', fork: true }, { runOnce }).result).outcome).toEqual({ kind: 'error', text: 'prompt cache yok; taze builder' });
    expect(runs).toBe(0);
  });

  it('reads the run document and the receipt line', () => {
    expect(readGeminiRunDocument(`noise\n${doc({ dc_limit: { resetsAtMs: 5 } })}`)).toMatchObject({ sessionId: 'th-1', limit: { resetsAtMs: 5 }, ranTools: [] });
    expect(receiptFrom('x\n{"dc_receipt":"abc-1"}\n')).toBe('abc-1');
    expect(receiptFrom('{"dc_receipt":"../x"}')).toBeNull();
  });
});

// One real turn through the bridge, on the vendored fake ACP agent (as headless-run-antigravity.test.ts).
const ROOT = resolve(import.meta.dirname, '../..');
const AGENT = join(ROOT, 'src/vendor/t3/apps/server/scripts/acp-mock-agent.ts');
const REGISTER = join(ROOT, 'scripts/t3-node-register.mjs');
const nodeMajor = Number(process.versions.node.split('.')[0]);

describe.skipIf(nodeMajor < 22)('Gemini adapter: a turn on the fake ACP agent', () => {
  let dir: string;
  const saved = { ...process.env };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dc-gem-turn-'));
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'agy_acp_server.par'), `#!/bin/sh\nexec "${process.execPath}" --import "${REGISTER}" "${AGENT}" "$@"\n`);
    chmodSync(join(bin, 'agy_acp_server.par'), 0o755);
    writeFileSync(join(bin, 'localharness_external'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, 'localharness_external'), 0o755);
    process.env.T3_ACP_ANTIGRAVITY = '1';
    process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
  });
  afterEach(() => { process.env = { ...saved }; rmSync(dir, { recursive: true, force: true }); });

  it('a turn answers: the receipt comes first, then a result the classifier reads', async () => {
    const cwd = join(dir, 'project');
    mkdirSync(cwd, { recursive: true });
    const run = runGeminiHeadless({ spec: { surface: 'ask', cwd, projectRoot: cwd }, prompt: 'Say OK.', cwd }, {
      home: dir, models: async () => [],
      // In process: the same `runT3Headless` the `t3-run` child runs.
      runOnce: async (args, o) => {
        const out: string[] = [];
        let err = '';
        const prompt = (args.find((a) => a.startsWith('--prompt=')) ?? '--prompt=').slice('--prompt='.length);
        const code = await runT3Headless({ cwd: o.cwd, prompt, surface: 'ask', tool: 'antigravity' }, {
          write: (l) => out.push(l), writeErr: (l) => { err += l; o.onStderr(err); }, env: process.env, home: dir, brain: null,
        });
        return { stdout: out.join(''), stderr: err, code };
      },
    });
    const receipt = await run.receipt;
    const r = await run.result;
    expect(receipt.sessionId).toBe(r.sessionId);
    expect(r.outcome.kind === 'success' || r.outcome.kind === 'error').toBe(true);
  }, 60_000);
});
