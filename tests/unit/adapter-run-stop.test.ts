/**
 * W2 fix round, P1 (class adapter-run-outlives-its-timeout-and-stop): an adapter's headless run
 * leads its own process group, exposes `child`, and `stop()` kills the whole group. A caller's
 * timeout really stops it: the fake `t3-run` here and the grandchild it starts are gone after.
 *
 * The fake is a plain Node script standing in for `dreamcontext t3-run` (it never answers).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCodexHeadless } from '../../src/lib/agent-runtime/adapters/codex/index.js';
import { geminiRunArgs, runGeminiHeadless } from '../../src/lib/agent-runtime/adapters/gemini/index.js';
import { decodeSurfaceSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { executeOnAdapter } from '../../src/lib/automations/runner.js';
import type { HeadlessChild, SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';

const posix = process.platform !== 'win32';
let dir = '';
const spec = (surface: string, extra: Partial<SurfaceSpec> = {}): SurfaceSpec => ({ surface, cwd: dir, projectRoot: dir, ...extra });

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};
const until = async (ok: () => boolean, ms = 8_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return ok();
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-adapter-stop-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** A `t3-run` that never answers, and starts a grandchild in its group; both write their pids. */
function hangingCli(): string {
  const cli = join(dir, 'fake-cli.mjs');
  const kid = join(dir, 'kid.pid');
  writeFileSync(cli, [
    "import { spawn } from 'node:child_process';",
    "import { writeFileSync } from 'node:fs';",
    `const k = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });`,
    `writeFileSync(${JSON.stringify(kid)}, String(k.pid));`,
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  return cli;
}

describe.runIf(posix)('a timed-out adapter run is stopped, its whole group with it', () => {
  it('executeOnAdapter stops the run at its budget: the run and its grandchild are gone', async () => {
    const cli = hangingCli();
    let child: HeadlessChild | null = null;
    const ex = await executeOnAdapter('codex', { spec: spec('automation'), prompt: 'never answers', cwd: dir }, {
      timeoutMs: 400,
      run: (_tool, req) => runCodexHeadless(req, { node: process.execPath, cli }),
      onChild: (c) => { child = c; },
    });
    expect(ex.timedOut).toBe(true);
    expect(child).not.toBeNull();
    const c = child as unknown as HeadlessChild;
    expect(c.pgid).toBe(c.pid);
    expect(await until(() => !alive(c.pid))).toBe(true);
    const kidFile = join(dir, 'kid.pid');
    expect(await until(() => existsSync(kidFile))).toBe(true);
    const kid = Number(readFileSync(kidFile, 'utf-8'));
    expect(await until(() => !alive(kid))).toBe(true);
  }, 20_000);

  it('stop() is idempotent and the result says it was stopped', async () => {
    const run = runCodexHeadless({ spec: spec('automation'), prompt: 'x', cwd: dir }, { node: process.execPath, cli: hangingCli() });
    const c = await run.child;
    expect(c?.pid).toBeGreaterThan(1);
    run.stop('owner');
    run.stop('again');
    const r = await run.result;
    expect(r).toMatchObject({ ok: false, outcome: { kind: 'error', text: 'stopped: owner' } });
    expect(await until(() => !alive(c!.pid))).toBe(true);
  }, 20_000);
});

describe('Gemini: stop reaches the running rung, and every rung carries the spec (P2)', () => {
  it('stop signals the rung\'s group and the result is stopped', async () => {
    const signals: Array<[number, string]> = [];
    let release!: () => void;
    const run = runGeminiHeadless({ spec: spec('automation'), prompt: 'x', cwd: dir }, {
      kill: (pid, sig) => { signals.push([pid, sig]); release(); },
      runOnce: (_args, o) => new Promise((res) => { o.onSpawn?.(4321); release = () => res({ stdout: '', stderr: '', code: null }); }),
    });
    expect(await run.child).toEqual({ pid: 4321, pgid: posix ? 4321 : null });
    run.stop('timeout');
    const r = await run.result;
    expect(r.outcome).toEqual({ kind: 'error', text: 'stopped: timeout' });
    expect(signals[0]).toEqual([posix ? -4321 : 4321, 'SIGTERM']);
  });

  it('the t3-run argv carries --surface-spec before --extra-root, and it decodes back to the spec', () => {
    const s = spec('task-step', { step: 'review', level: 'balanced', addDirs: ['/tmp/linked'] });
    const args = geminiRunArgs({ spec: s, prompt: 'p', cwd: dir }, { model: '', resume: null });
    const at = args.indexOf('--surface-spec');
    expect(at).toBeGreaterThan(0);
    expect(decodeSurfaceSpec(args[at + 1])).toEqual(s);
    expect(args.indexOf('--extra-root')).toBeGreaterThan(at);
    expect(args.slice(args.indexOf('--extra-root') + 1)).toEqual(['/tmp/linked']);
  });

  it('ranTools and denials ride the result', async () => {
    const run = runGeminiHeadless({ spec: spec('automation'), prompt: 'x', cwd: dir }, {
      runOnce: async () => ({
        stdout: JSON.stringify({ type: 'result', result: 'Usage Limit Reached', is_error: true, session_id: 't', dc_limit: {}, dc_ran_tools: ['Edit'], permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'npm -v' } }] }),
        stderr: '', code: 1,
      }),
    });
    const r = await run.result;
    expect(r.outcome.kind).toBe('limit');
    expect(r.ranTools).toEqual(['Edit']);
    expect(r.denials).toEqual([{ tool: 'Bash', input: { command: 'npm -v' } }]);
  });
});
