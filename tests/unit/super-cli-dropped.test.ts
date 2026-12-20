/**
 * `dreamcontext super …` when the app takes the call and closes it without an answer (field
 * 2026-11-15: `delegate` said "the app is not reachable: socket hang up" while the worktree had
 * been made). A dropped call is `no_answer`, "it may have acted"; an app that is not there is
 * still `unreachable`.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Command } from 'commander';
import { callSuper, droppedOrUnreachable, registerSuperCommand } from '../../src/cli/commands/super.js';

let server: Server | null = null;
afterEach(async () => { await new Promise<void>((done) => (server ? server.close(() => done()) : done())); server = null; });

const env = (url: string) => ({ DREAMCONTEXT_WINDOW_URL: url, DREAMCONTEXT_WINDOW_TOKEN: 'a'.repeat(48) });

describe('super CLI, a dropped call', () => {
  it('a connection closed with no answer is no_answer and says to check state first', async () => {
    server = createServer((req) => { req.resume(); req.on('end', () => req.socket.destroy()); });
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
    const r = await callSuper('delegate', { prompt: 'x' }, env(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
    expect(r.status).toBe(0);
    expect(r.body.error).toBe('no_answer');
    expect(String(r.body.message)).toMatch(/may have acted.*super state/);
  });

  // Field 2026-12-02: `super delegate --prompt … --force` was still refused `already_running`:
  // the CLI sent --force only with --from, though the refusal says to pass it.
  it('delegate --prompt --force sends force to the app', async () => {
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    server = createServer((req, res) => {
      let data = '';
      req.on('data', (c) => { data += c; });
      req.on('end', () => {
        if (req.url?.startsWith('/api/super/v/')) bodies.push({ url: req.url, body: JSON.parse(data) as Record<string, unknown> });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ result: {} }));
      });
    });
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', () => done()));
    const saved = { url: process.env.DREAMCONTEXT_WINDOW_URL, token: process.env.DREAMCONTEXT_WINDOW_TOKEN, out: process.stdout.write, tool: process.env.DREAMCONTEXT_AGENT_TOOL };
    Object.assign(process.env, env(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      delete process.env.DREAMCONTEXT_AGENT_TOOL;
      for (const force of [true, false]) {
        const program = new Command();
        program.exitOverride();
        registerSuperCommand(program);
        await program.parseAsync(['node', 'dreamcontext', 'super', 'delegate', '--prompt', 'Same job.', '--model', 'sonnet', ...(force ? ['--force'] : [])]);
      }
      process.env.DREAMCONTEXT_AGENT_TOOL = 'codex';
      for (const cmd of [['delegate'], ['delegate', '--tool', 'claude', '--model', 'opus'], ['delegate', '--model', 'sonnet'], ['delegate', '--model', 'gpt-6.2-sol'], ['pool', 'add']]) {
        const program = new Command();
        program.exitOverride();
        registerSuperCommand(program);
        await program.parseAsync(['node', 'dreamcontext', 'super', ...cmd, '--prompt', 'New job.']);
      }
    } finally {
      if (saved.tool === undefined) delete process.env.DREAMCONTEXT_AGENT_TOOL;
      else process.env.DREAMCONTEXT_AGENT_TOOL = saved.tool;
      process.stdout.write = saved.out;
      for (const [k, v] of [['DREAMCONTEXT_WINDOW_URL', saved.url], ['DREAMCONTEXT_WINDOW_TOKEN', saved.token]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      process.exitCode = 0;
    }
    const delegates = bodies.filter((b) => b.url === '/api/super/v/delegate');
    expect(delegates.map((d) => d.body.force)).toEqual([true, undefined, undefined, undefined, undefined, undefined]);
    // A Codex lead's Claude model (the table's rows) is a Claude child; a Codex id, or none, stays on Codex.
    expect(delegates.map((d) => d.body.tool)).toEqual([undefined, undefined, 'codex', 'claude', undefined, 'codex']);
    expect(bodies.find(b => b.url === '/api/super/v/pool-add')?.body.tool).toBe('codex');
  });

  it('a refused connection is still unreachable', () => {
    const err = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' });
    expect(droppedOrUnreachable(err)).toMatchObject({ error: 'unreachable' });
  });
});
