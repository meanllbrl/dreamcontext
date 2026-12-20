/**
 * Criterion 12 (plan codex-her-yerde): a builder on Codex through the registered adapter's own
 * capability file (no test adapter): `builder spawn --tool codex` starts a tool-run helper and
 * records the received session at receipt, `builder wait` reads the result, and `builder fork
 * --tool codex` starts a fresh builder from the brief and says so (Codex has no prompt-cache fork).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builderLane, builderToolRun, builderWait, type SessionDeps } from '../../src/cli/commands/builder-sessions.js';
import { logPath, readRegistry, registryPath } from '../../src/lib/builder-spawn.js';
import { capability, getAdapter } from '../../src/lib/agent-runtime/index.js';
import type { HeadlessRequest, HeadlessRun, NeutralResult } from '../../src/lib/agent-runtime/contract.js';

const SLUG = 'demo-task';
let root = '';
let n = 0;

function deps(over: Partial<SessionDeps> = {}): SessionDeps & { launched: string[][]; printed: string[] } {
  const launched: string[][] = [];
  const printed: string[] = [];
  return {
    launched, printed,
    root: () => root,
    env: {},
    now: () => Date.parse('2026-12-13T10:00:00Z'),
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ps: () => '',
    launch: () => { throw new Error('a Codex lane never starts claude'); },
    launchTool: (args) => { launched.push(args); return 4343; },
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
  root = mkdtempSync(join(tmpdir(), 'dc-builder-codex-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  n = 0;
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('builder on Codex (the registered adapter)', () => {
  it('Codex declares the builder surface as running and no fork', () => {
    expect(getAdapter('codex')).not.toBeNull();
    expect(capability('codex', 'builder').state).not.toBe('no');
    expect(capability('codex', 'fork').state).toBe('no');
  });

  it('spawn --tool codex starts a tool-run helper and records the tool', async () => {
    const d = deps();
    expect(await builderLane(d, SLUG, 'w1-A', 'fresh', { owns: ['src/a.ts'], promptFile: brief(), tool: 'codex' })).toBe(0);
    const args = d.launched[0]!;
    expect(args.slice(0, 4)).toEqual(['builder', 'tool-run', SLUG, 'w1-A']);
    expect(args[args.indexOf('--tool') + 1]).toBe('codex');
    expect(readRegistry(registryPath(root, SLUG), SLUG).lanes['w1-A']).toMatchObject({ tool: 'codex', pid: 4343, kind: 'fresh' });
    expect(args).not.toContain('--permission-mode');
  });

  it('tool-run records the received thread at receipt and wait reads the result', async () => {
    const seen: HeadlessRequest[] = [];
    const r: NeutralResult = { ok: true, sessionId: '019b0000-0000-7000-8000-000000000001', text: '## w1-A report\nfiles changed: src/a.ts', outcome: { kind: 'success' } };
    const d = deps({
      runHeadless: (_tool: string, req: HeadlessRequest): HeadlessRun => {
        seen.push(req);
        return { child: Promise.resolve(null), stop: () => {}, receipt: Promise.resolve({ sessionId: r.sessionId! }), result: Promise.resolve(r) };
      },
    });
    await builderLane(d, SLUG, 'w1-A', 'fresh', { owns: ['src/a.ts'], promptFile: brief(), tool: 'codex' });
    const args = d.launched[d.launched.length - 1]!;
    const run = args[args.indexOf('--run') + 1]!;
    const promptFile = args[args.indexOf('--prompt-file') + 1]!;
    expect(await builderToolRun(d, SLUG, 'w1-A', { tool: 'codex', run, promptFile })).toBe(0);
    expect(seen[0]!.spec).toMatchObject({ surface: 'builder', cwd: root });
    expect(readRegistry(registryPath(root, SLUG), SLUG).lanes['w1-A']!.received).toBe(r.sessionId);
    const doc = d.printed.find((l) => l.startsWith('{'))!;
    writeFileSync(logPath(root, SLUG, 'w1-A'), `${doc}\n`);
    d.printed.length = 0;
    expect(await builderWait(d, SLUG, { lanes: 'w1-A' })).toBe(0);
    expect(d.printed[0]).toMatch(/^w1-A reported: ## w1-A report/);
  });

  it('fork --tool codex starts a fresh builder from the brief and says so', async () => {
    const d = deps();
    expect(await builderLane(d, SLUG, 'w1-B', 'fork', { owns: ['src/b.ts'], promptFile: brief(), tool: 'codex' })).toBe(0);
    expect(d.launched).toHaveLength(1);
    expect(d.printed.some((l) => l.includes('taze bir builder'))).toBe(true);
    expect(readRegistry(registryPath(root, SLUG), SLUG).lanes['w1-B']).toMatchObject({ kind: 'fresh', parent: null, tool: 'codex' });
  });
});
