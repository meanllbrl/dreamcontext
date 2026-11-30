/**
 * A mode switch on a running Gemini chat (plan gemini-esitlik D10, C2 "Surface env"): the policy
 * rides the agent's process env, so the bridge refuses a live switch (the pane's fallback then
 * stops the old process and resumes the conversation), and the fresh process carries the new
 * policy: Auto, then Bypass, each turn under its own value. Real `runBridgeStdio`, T3's real
 * Antigravity driver, the vendored fake ACP agent (`acp-mock-agent.ts`).
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SURFACE_ENV, type SurfacePolicy } from '../../../src/lib/agent-runtime/contract.js';
import { baselineOf, parseSurfacePolicy } from '../../../src/lib/agent-runtime/core/surface-policy.js';
import { MODE_SWITCH_REOPENS, runBridgeStdio } from '../../../src/lib/t3-bridge/stdio.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const AGENT = join(ROOT, 'src/vendor/t3/apps/server/scripts/acp-mock-agent.ts');
const REGISTER = join(ROOT, 'scripts/t3-node-register.mjs');
const nodeMajor = Number(process.versions.node.split('.')[0]);

function fakeAgent(dir: string): string {
  const bin = join(dir, 'agy_acp_server.par');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" --import "${REGISTER}" "${AGENT}" "$@"\n`);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, 'localharness_external'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(dir, 'localharness_external'), 0o755);
  return bin;
}

describe.skipIf(nodeMajor < 22)('Gemini: a mode switch reopens the conversation with the new policy', () => {
  let dir: string;
  const saved = { ...process.env };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dc-agy-mode-'));
    process.env.T3_ACP_ANTIGRAVITY = '1';
    process.env.T3_ACP_REQUEST_LOG_PATH = join(dir, 'requests.ndjson');
  });
  afterEach(() => { process.env = { ...saved }; rmSync(dir, { recursive: true, force: true }); });

  function open(surface: SurfacePolicy, resume?: string) {
    const input = new PassThrough();
    const frames: Record<string, unknown>[] = [];
    const waiters: Array<{ test: (f: Record<string, unknown>) => boolean; done: (f: Record<string, unknown>) => void }> = [];
    const write = (line: string): void => {
      const f = JSON.parse(line) as Record<string, unknown>;
      frames.push(f);
      for (const w of [...waiters]) if (w.test(f)) { waiters.splice(waiters.indexOf(w), 1); w.done(f); }
    };
    const until = (test: (f: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
      const seen = frames.find(test);
      return seen ? Promise.resolve(seen) : new Promise((done) => { waiters.push({ test, done }); });
    };
    const cwd = join(dir, 'project');
    mkdirSync(cwd, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, [SURFACE_ENV]: '{"forged":true}' };
    const done = runBridgeStdio(
      { tool: 'antigravity', cwd, model: '', mode: surface.unlisted === 'allow' ? 'bypassPermissions' : 'auto', paneId: 'pane-mode', binaryPath: fakeAgent(dir), surface, ...(resume ? { resume } : {}) },
      { input, write, env, home: dir },
    );
    const turn = async (text: string) => {
      const before = frames.filter((f) => f.type === 'result').length;
      input.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
      return until(() => frames.filter((f) => f.type === 'result').length > before);
    };
    return { input, frames, until, turn, env, done };
  }

  it('Auto, then Bypass: the live switch is refused, the reopened process carries the new policy', async () => {
    const auto = baselineOf('auto', 'interactive', 'chat');
    const a = open(auto);
    const thread = String((await a.until((f) => f.type === 'system' && f.subtype === 'dc_thread')).session_id);
    // The inherited value is overwritten with this session's own policy.
    expect(parseSurfacePolicy(a.env[SURFACE_ENV])).toEqual(auto);
    await a.turn('first');
    a.input.write(`${JSON.stringify({ type: 'control_request', request_id: 'pm-1', request: { subtype: 'set_permission_mode', mode: 'bypassPermissions' } })}\n`);
    const ack = await a.until((f) => f.type === 'control_response' && (f.response as { request_id?: unknown })?.request_id === 'pm-1');
    expect(ack.response).toMatchObject({ subtype: 'error', error: MODE_SWITCH_REOPENS });
    // The old process stops.
    a.input.end();
    await a.done;

    const bypass = baselineOf('bypassPermissions', 'interactive', 'chat');
    const b = open(bypass, thread);
    await b.until((f) => f.type === 'system' && f.subtype === 'dc_thread');
    expect(parseSurfacePolicy(b.env[SURFACE_ENV])).toEqual(bypass);
    const r = await b.turn('second');
    expect(r.type).toBe('result');
    b.input.end();
    expect(await b.done).toBe(0);
  }, 60_000);

  it('two sessions at once each carry their own policy', async () => {
    const light = { ...baselineOf('auto', 'interactive', 'chat'), surface: 'light' };
    const chat = baselineOf('auto', 'interactive', 'chat');
    const x = open(light);
    const y = open(chat);
    await Promise.all([x.until((f) => f.subtype === 'dc_thread'), y.until((f) => f.subtype === 'dc_thread')]);
    expect(parseSurfacePolicy(x.env[SURFACE_ENV]).surface).toBe('light');
    expect(parseSurfacePolicy(y.env[SURFACE_ENV]).surface).toBe('chat');
    x.input.end(); y.input.end();
    await Promise.all([x.done, y.done]);
  }, 60_000);
});
