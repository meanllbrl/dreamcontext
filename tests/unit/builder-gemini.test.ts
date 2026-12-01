/**
 * W2 Lane B (plan gemini-esitlik D12, criterion 12): a builder on a tool that is not Claude's own
 * launch site starts as a detached `builder tool-run` helper that runs the turn through the
 * adapter, records the session it RECEIVED in builders.json at receipt, and leaves a result
 * document `builder wait` reads. A fork on a tool with no prompt-cache fork starts a fresh builder
 * and says so. Claude builders are untouched (their argv tests stay as they are).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  builderLane, builderResultDoc, builderResume, builderToolRun, builderWait, type SessionDeps,
} from '../../src/cli/commands/builder-sessions.js';
import { logPath, readRegistry, registryPath } from '../../src/lib/builder-spawn.js';
import { setTestAdapters } from '../../src/lib/agent-runtime/registry.js';
import { fallbackFrame } from '../../src/lib/agent-runtime/core/fallback.js';
import type { AgentAdapter, CapabilitiesFile, HeadlessRequest, HeadlessRun, NeutralResult } from '../../src/lib/agent-runtime/contract.js';

const SLUG = 'demo-task';
let root = '';
let n = 0;

function echoAdapter(o: { builder?: boolean; fork?: boolean } = {}): AgentAdapter {
  const caps: CapabilitiesFile = {
    capabilities: { fork: o.fork ? { state: 'yes' } : { state: 'no', why: 'prompt cache yok; taze builder' } },
    surfaces: o.builder === false ? { builder: { state: 'no', why: 'builder yok' } } : { builder: { state: 'yes', mode: 'write' } },
  };
  return {
    id: 'echo', label: 'Echo', vendor: 'Echo Labs', storedIds: [], capabilities: caps,
    accounts: async () => [], models: async () => [], familyOrder: [],
    runHeadless: () => { throw new Error('the helper runs the turn, never the lane command'); },
    classify: () => ({ kind: 'success' }),
    history: { sources: () => [] },
    permissions: { map: () => ({ mode: 'default' }) },
    text: (s) => s,
  };
}

function deps(over: Partial<SessionDeps> = {}): SessionDeps & { launched: string[][]; printed: string[] } {
  const launched: string[][] = [];
  const printed: string[] = [];
  return {
    launched, printed,
    root: () => root,
    env: {},
    now: () => Date.parse('2026-11-30T10:00:00Z'),
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ps: () => '',
    launch: () => { throw new Error('a tool lane never starts claude'); },
    launchTool: (args) => { launched.push(args); return 4242; },
    logTask: async () => undefined,
    goalLive: () => undefined,
    sleep: async () => undefined,
    runCheck: async () => 0,
    print: (l) => { printed.push(l); },
    printErr: (l) => { printed.push(`ERR ${l}`); },
    ...over,
  };
}

const brief = (): string => {
  const f = join(root, 'brief.md');
  writeFileSync(f, 'Build the thing.');
  return f;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dc-builder-tool-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  n = 0;
});
afterEach(() => {
  setTestAdapters(null);
  rmSync(root, { recursive: true, force: true });
});

describe('builder spawn --tool', () => {
  it('starts a tool-run helper, records the tool and its run id, and names no Claude flag', async () => {
    setTestAdapters([echoAdapter()]);
    const d = deps();
    expect(await builderLane(d, SLUG, 'w1-A', 'fresh', { owns: ['src/a.ts'], promptFile: brief(), tool: 'echo' })).toBe(0);
    const args = d.launched[0]!;
    expect(args.slice(0, 4)).toEqual(['builder', 'tool-run', SLUG, 'w1-A']);
    expect(args[args.indexOf('--tool') + 1]).toBe('echo');
    const rec = readRegistry(registryPath(root, SLUG), SLUG).lanes['w1-A']!;
    expect(rec).toMatchObject({ tool: 'echo', pid: 4242, kind: 'fresh' });
    expect(args[args.indexOf('--run') + 1]).toBe(rec.sid);
    expect(args).not.toContain('--permission-mode');
    // The brief is in a file the helper reads, framed as this lane.
    expect(readFileSync(args[args.indexOf('--prompt-file') + 1]!, 'utf-8')).toMatch(/^You are builder w1-A of task demo-task\.\n\nBuild the thing\.$/);
  });

  it('an unregistered tool, or one without the builder surface, is refused before anything starts', async () => {
    const d = deps();
    await expect(builderLane(d, SLUG, 'w1-A', 'fresh', { owns: ['src/a.ts'], promptFile: brief(), tool: 'nobody' })).rejects.toThrow(/not a registered tool/);
    setTestAdapters([echoAdapter({ builder: false })]);
    await expect(builderLane(d, SLUG, 'w1-A', 'fresh', { owns: ['src/a.ts'], promptFile: brief(), tool: 'echo' })).rejects.toThrow(/Echo cannot run a builder: builder yok/);
    expect(d.launched).toHaveLength(0);
  });
});

describe('builder fork --tool on a tool with no fork', () => {
  it('starts a fresh builder from the brief, with no base needed, and says so', async () => {
    setTestAdapters([echoAdapter()]);
    const d = deps();
    expect(await builderLane(d, SLUG, 'w1-B', 'fork', { owns: ['src/b.ts'], promptFile: brief(), tool: 'echo' })).toBe(0);
    expect(d.launched).toHaveLength(1);
    expect(d.printed.some((l) => l.includes("Echo'da çatal yok (prompt cache yok; taze builder)") && l.includes('taze bir builder'))).toBe(true);
    expect(readRegistry(registryPath(root, SLUG), SLUG).lanes['w1-B']).toMatchObject({ kind: 'fresh', parent: null, tool: 'echo' });
    for (const l of d.printed) expect(l).not.toContain('—');
  });
});

describe('builder tool-run', () => {
  async function spawnLane(d: ReturnType<typeof deps>): Promise<{ run: string; promptFile: string }> {
    await builderLane(d, SLUG, 'w1-A', 'fresh', { owns: ['src/a.ts'], promptFile: brief(), tool: 'echo' });
    const args = d.launched[d.launched.length - 1]!;
    return { run: args[args.indexOf('--run') + 1]!, promptFile: args[args.indexOf('--prompt-file') + 1]! };
  }

  const answering = (r: NeutralResult, seen: HeadlessRequest[] = []) => (_tool: string, req: HeadlessRequest): HeadlessRun => {
    seen.push(req);
    return { child: Promise.resolve(null), stop: () => {}, receipt: Promise.resolve({ sessionId: r.sessionId ?? 'none' }), result: Promise.resolve(r) };
  };

  it('records the received session at receipt and prints the result wait reads as reported', async () => {
    setTestAdapters([echoAdapter()]);
    const seen: HeadlessRequest[] = [];
    const d = deps({ runHeadless: answering({ ok: true, sessionId: 'thread-77', text: '## w1-A report\nfiles changed: src/a.ts', outcome: { kind: 'success' } }, seen) });
    const { run, promptFile } = await spawnLane(d);
    expect(await builderToolRun(d, SLUG, 'w1-A', { tool: 'echo', run, promptFile })).toBe(0);
    expect(seen[0]!.spec).toMatchObject({ surface: 'builder', cwd: root, projectRoot: root });
    expect(readRegistry(registryPath(root, SLUG), SLUG).lanes['w1-A']!.received).toBe('thread-77');
    // The document lands in the lane's log (here: printed), and `wait` reads it.
    const doc = d.printed.find((l) => l.startsWith('{'))!;
    writeFileSync(logPath(root, SLUG, 'w1-A'), `${doc}\n`);
    d.printed.length = 0;
    expect(await builderWait(d, SLUG, { lanes: 'w1-A' })).toBe(0);
    expect(d.printed[0]).toMatch(/^w1-A reported: ## w1-A report/);
    expect(d.printed[0]).toContain('session thread-77');
  });

  it('a capacity refusal is never a reported lane', () => {
    const frame = fallbackFrame({ reason: 'capacity', from: { model: 'echo-4', effort: null }, to: null, ranTools: ['Edit'] });
    const doc = builderResultDoc({ ok: true, sessionId: 't', text: '', outcome: { kind: 'capacity', model: 'echo-4' }, fallback: frame }, { id: 'echo', label: 'Echo', vendor: 'Echo Labs' });
    expect(doc).toMatchObject({ subtype: 'error_during_execution', is_error: true, dc_fallback: frame });
    expect(String(doc.result)).toMatch(/kapasite vermiyor; tur araç çalıştırdığı için yeniden denenmedi/);
    const limit = builderResultDoc({ ok: false, sessionId: 't', text: '', outcome: { kind: 'limit', resetsAt: null } }, { id: 'echo', label: 'Echo', vendor: 'Echo Labs' });
    expect(String(limit.result)).toMatch(/^usage limit: /);
  });

  it('a run id that no longer owns the lane records nothing', async () => {
    setTestAdapters([echoAdapter()]);
    const d = deps({ runHeadless: answering({ ok: true, sessionId: 'thread-1', text: 'x', outcome: { kind: 'success' } }) });
    const { promptFile } = await spawnLane(d);
    await builderToolRun(d, SLUG, 'w1-A', { tool: 'echo', run: '00000000-0000-4000-8000-999999999999', promptFile });
    expect(readRegistry(registryPath(root, SLUG), SLUG).lanes['w1-A']!.received).toBeUndefined();
  });

  it('resume continues the received session on a fresh helper run; with none received it refuses', async () => {
    setTestAdapters([echoAdapter()]);
    const d = deps({ runHeadless: answering({ ok: true, sessionId: 'thread-5', text: 'x', outcome: { kind: 'success' } }) });
    const msg = join(root, 'fix.md');
    writeFileSync(msg, 'Fix the failing test.');
    const { run, promptFile } = await spawnLane(d);
    await expect(builderResume(d, SLUG, 'w1-A', { messageFile: msg })).rejects.toThrow(/never received a session/);
    await builderToolRun(d, SLUG, 'w1-A', { tool: 'echo', run, promptFile });
    expect(await builderResume(d, SLUG, 'w1-A', { messageFile: msg })).toBe(0);
    const args = d.launched[d.launched.length - 1]!;
    expect(args[args.indexOf('--resume') + 1]).toBe('thread-5');
    const rec = readRegistry(registryPath(root, SLUG), SLUG).lanes['w1-A']!;
    expect(rec.round).toBe(2);
    expect(args[args.indexOf('--run') + 1]).toBe(rec.sid);
    expect(rec.sid).not.toBe(run);
  });
});
