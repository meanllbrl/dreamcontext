/**
 * A Stop while the prompt hook still runs (a Codex or Gemini recall judge takes up to 30 s): it is
 * answered at once, the turn ends without reaching the agent, and the hook is asked to stop. In the
 * queue it waited for the hook, past the server's 5 s watchdog, which then ended the whole chat.
 */
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import * as Effect from 'effect/Effect';
import type { AppContext } from '../../../src/lib/t3-bridge/stdio.js';
import { cliHookRunner } from '../../../src/lib/t3-bridge/context.js';
import { runBridgeStdio } from '../../../src/lib/t3-bridge/stdio.js';
import type { ClientFactory } from '../../../src/lib/t3-bridge/session.js';
import { loadFixture, policyFor, replayFactory } from './replay-harness.js';

const until = async (p: () => boolean, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!p()) { if (Date.now() > end) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 20)); }
};

describe('Stop during the prompt hook', () => {
  it('is acknowledged at once, ends the turn and every message queued behind it, and sends nothing to the agent', async () => {
    const f = loadFixture('tool_call_read_only_on_request');
    const asked: string[] = [];
    const brain = {
      session: async () => undefined,
      drain: async () => undefined,
      prompt: (text: string, _thread: string, signal?: AbortSignal) => new Promise<AppContext[]>((resolve) => {
        asked.push(text);
        signal?.addEventListener('abort', () => resolve([]), { once: true });
      }),
    };
    const input = new PassThrough();
    const out: Record<string, unknown>[] = [];
    let buf = '';
    const done = runBridgeStdio(
      { tool: 'codex', cwd: f.workspace, model: f.model, mode: 'bypassPermissions', paneId: 'pane-stop-in-hook' },
      {
        input, env: {}, home: mkdtempSync(join(tmpdir(), 'dc-stop-hook-')), brain,
        clientFactory: replayFactory(f.transcript), runtimePolicyOverride: policyFor(f),
        write: (l) => { buf += l; let n; while ((n = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, n)) as Record<string, unknown>); buf = buf.slice(n + 1); } },
      },
    );
    const user = (text: string): void => { input.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`); };
    await until(() => out.some((x) => x.dc_ready));
    user('first');
    await until(() => asked.length === 1);
    user('second, queued');
    const t = Date.now();
    input.write(`${JSON.stringify({ type: 'control_request', request_id: 'stop-1', request: { subtype: 'interrupt' } })}\n`);
    await until(() => out.some((x) => x.type === 'result'));
    expect(Date.now() - t).toBeLessThan(1_500);
    expect(out.find((x) => x.type === 'control_response')).toMatchObject({ response: { subtype: 'success', request_id: 'stop-1' } });
    expect(out.filter((x) => x.type === 'result')).toMatchObject([{ result: 'Interrupted', terminal_reason: 'aborted' }]);
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toEqual(['first']);
    // The chat goes on: the next message asks the hook again.
    user('third');
    await until(() => asked.length === 2);
    expect(asked[1]).toBe('third');
    input.write(`${JSON.stringify({ type: 'control_request', request_id: 'stop-2', request: { subtype: 'interrupt' } })}\n`);
    await until(() => out.filter((x) => x.type === 'result').length === 2);
    input.end();
    await done;
  }, 40_000);

  /** A Codex chat over a replayed client; `sent` gets every `turn/start` payload. */
  const chat = (brain: Record<string, unknown>) => {
    const f = loadFixture('tool_call_read_only_on_request');
    const sent: string[] = [];
    const inner = replayFactory(f.transcript);
    const clientFactory: ClientFactory = {
      open: (o) => Effect.map(inner.open(o), (client) => ({
        ...client,
        request: ((m: string, p: unknown) => { if (m === 'turn/start') sent.push(JSON.stringify(p)); return (client.request as (m: string, p: unknown) => unknown)(m, p); }) as typeof client.request,
      })),
    };
    const input = new PassThrough();
    const out: Record<string, unknown>[] = [];
    let buf = '';
    const done = runBridgeStdio(
      { tool: 'codex', cwd: f.workspace, model: f.model, mode: 'bypassPermissions', paneId: 'pane-stop-chat' },
      {
        input, env: {}, home: mkdtempSync(join(tmpdir(), 'dc-stop-chat-')), brain: { drain: async () => undefined, session: async () => undefined, ...brain } as never,
        clientFactory, runtimePolicyOverride: policyFor(f),
        write: (l) => { buf += l; let n; while ((n = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, n)) as Record<string, unknown>); buf = buf.slice(n + 1); } },
      },
    );
    const user = (text: string): void => { input.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`); };
    const stop = (id: string): void => { input.write(`${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'interrupt' } })}\n`); };
    return { sent, out, user, stop, end: async () => { input.end(); await done; } };
  };
  const results = (out: Record<string, unknown>[]) => out.filter((x) => x.type === 'result' && x.result === 'Interrupted');

  it('is answered at once while the message still waits for the session hook, and its own hook never starts', async () => {
    const asked: string[] = [];
    let open = (): void => undefined;
    const c = chat({ session: () => new Promise<void>((r) => { open = r; }), prompt: async (t: string) => { asked.push(t); return []; } });
    await until(() => c.out.some((x) => x.dc_ready));
    c.user('first');
    c.stop('s1');
    await until(() => results(c.out).length === 1, 1_500);
    expect(c.out.find((x) => x.type === 'control_response')).toMatchObject({ response: { subtype: 'success', request_id: 's1' } });
    open();
    c.user('second');
    await until(() => c.sent.length === 1);
    expect(asked).toEqual(['second']);
    expect(c.sent[0]).toContain('first');
    expect(results(c.out)).toHaveLength(1);
    await c.end();
  }, 40_000);

  it('the next turn carries every stopped message and what their hooks had printed, and a queued /effort still counts', async () => {
    let n = 0;
    const c = chat({
      prompt: (_t: string, _th: string, signal?: AbortSignal) => {
        const mine = ++n;
        return mine > 2 ? Promise.resolve([]) : new Promise<AppContext[]>((r) => { signal?.addEventListener('abort', () => r([{ key: 'dreamcontext-prompt', text: `CARRIED-${mine}` }]), { once: true }); });
      },
    });
    await until(() => c.out.some((x) => x.dc_ready));
    c.user('WORDS-1');
    await until(() => n === 1);
    c.user('/effort high');
    c.stop('s1');
    await until(() => JSON.stringify(c.out).includes('Set effort level to high'));
    c.user('WORDS-2');
    await until(() => n === 2);
    c.stop('s2');
    await until(() => results(c.out).length === 2);
    c.user('now go');
    await until(() => c.sent.length === 1);
    for (const w of ['WORDS-1', 'CARRIED-1', 'WORDS-2', 'CARRIED-2']) expect(c.sent[0]).toContain(w);
    expect(c.sent[0]).not.toContain('/effort');
    await c.end();
  }, 40_000);

  it.skipIf(process.platform === 'win32')('the real runner asks the hook to stop (SIGTERM), never kills it outright', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-stop-run-'));
    const cli = join(dir, 'hook.cjs');
    writeFileSync(cli, `const fs = require('fs'); process.on('SIGTERM', () => { fs.writeFileSync('cleaned', ''); fs.writeSync(1, 'taken once'); process.exit(0); }); fs.writeFileSync('up', ''); setInterval(() => {}, 1000);`);
    chmodSync(cli, 0o755);
    const stop = new AbortController();
    const run = cliHookRunner(process.execPath, cli)('user-prompt-submit', {}, { cwd: dir, env: process.env, timeoutMs: 20_000, signal: stop.signal });
    await until(() => existsSync(join(dir, 'up')));
    stop.abort();
    expect(await run).toBe('taken once');
    expect(existsSync(join(dir, 'cleaned'))).toBe(true);
    // Past its own time limit it is asked the same way, so what it has still arrives.
    expect(await cliHookRunner(process.execPath, cli)('user-prompt-submit', {}, { cwd: dir, env: process.env, timeoutMs: 3_000 })).toBe('taken once');
  }, 40_000);
});
