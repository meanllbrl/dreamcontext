/**
 * C3, the zero-feature-change proof (plan gemini-esitlik criterion 3): a third adapter, `echo`,
 * that no file under `src/` or `dashboard/src` knows, injected in-process into the TEST registry
 * (`setTestAdapters`), passes the C2 fake cases and is then met by the features through the
 * contract alone:
 *
 *  1. it appears in `GET /api/agent-runtime/tools` (the route's handler, called in-process);
 *  2. a chat turn on it gets a `result` frame over the real chat WS (`attachAgentChat` on an
 *     in-process server; the pane opens through the adapter's `startChat`, its process real);
 *  3. an automation run on it completes through the runner (`runAutomation`);
 *  4. the auto-sleep runner, called in-process with `tool: 'echo'`, completes;
 *  5. its session is returned by `history read` (the real command, through commander) and by
 *     `super read`'s neutral reader (`neutralChildRead`, the route's path for a non-Claude child);
 *  6. it receives its surface policy from core and computes none: every run's policy equals
 *     `policyForSpec(spec)` of the spec it was handed, and its source holds no policy maker.
 *
 * Fake HOME and a fictional project; nothing spawns a tool.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { Command } from 'commander';
import WebSocket from 'ws';
import { attachAgentChat } from '../../src/server/routes/agent-chat.js';
import { addVault } from '../../src/lib/vaults.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getAdapter, listAdapters, policyForSpec, setTestAdapters } from '../../src/lib/agent-runtime/index.js';
import { handleAgentRuntimeTools } from '../../src/server/routes/agent-runtime.js';
import { runAutomation } from '../../src/lib/automations/runner.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { approveAutomation } from '../../src/lib/automations/registry.js';
import { runAutoSleep } from '../../src/lib/auto-sleep-runner.js';
import { registerHistoryCommand } from '../../src/cli/commands/history.js';
import { neutralChildRead } from '../../src/server/routes/super.js';
import { ECHO_CAPACITY_RE, ECHO_CHAT_MJS, createEchoAdapter, type EchoHandle } from '../fixtures/adapters/echo/index.js';
import { runAdapterContract } from './agent-adapter.contract.js';

const ROOT = join(__dirname, '..', '..');

// ─── C2 fake, the cases that apply to an adapter with no real agent behind it ─────────
// Every adapter-level case applies: echo has no ACP process, so none needs skipping. The
// session-level cases (question card, sub-agent briefing, real resume) are the C6 live run's.
runAdapterContract('echo', () => {
  const h = createEchoAdapter();
  setTestAdapters([h.adapter]);
  return h.adapter;
}, 'fake', {
  fixtures: {
    capacity: { text: 'ECHO NO CAPACITY FOR echo-big.', model: 'echo-big' },
    limit: { text: 'ECHO LIMIT REACHED.' },
  },
});

// ─── The six observations ─────────────────────────────────────────────────────────────

describe('C3: a third adapter, no feature file knowing it', () => {
  let home: string;
  let project: string;
  let ctx: string;
  let echo: EchoHandle;
  const saved = { HOME: process.env.HOME, DESKTOP: process.env.DREAMCONTEXT_DESKTOP, cwd: process.cwd() };
  let automationSession = '';

  beforeAll(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-echo-home-')));
    // A fictional project.
    project = join(home, 'projects', 'lumen-notes');
    ctx = join(project, '_dream_context');
    mkdirSync(join(ctx, 'state'), { recursive: true });
    mkdirSync(join(ctx, 'core'), { recursive: true });
    process.env.HOME = home;
    echo = createEchoAdapter({ home: () => home });
    setTestAdapters([echo.adapter]);
  });
  afterAll(() => {
    setTestAdapters(null);
    process.chdir(saved.cwd);
    if (saved.HOME === undefined) delete process.env.HOME; else process.env.HOME = saved.HOME;
    if (saved.DESKTOP === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = saved.DESKTOP;
    rmSync(home, { recursive: true, force: true });
  });

  it('is in the registry under its id and its stored id, after the compiled adapters', () => {
    expect(listAdapters().at(-1)?.id).toBe('echo');
    expect(getAdapter('echo-old')?.id).toBe('echo');
    expect(listAdapters().slice(0, -1).map((a) => a.id)).not.toContain('echo');
  });

  it('1. appears in GET /api/agent-runtime/tools, from the route handler', async () => {
    process.env.DREAMCONTEXT_DESKTOP = '1';
    let status = 0;
    let body = '';
    const res = {
      writeHead(code: number) { status = code; return this; },
      setHeader() { return this; },
      end(b?: string) { body = b ?? ''; return this; },
    } as unknown as ServerResponse;
    const req = { method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage;
    await handleAgentRuntimeTools(req, res);
    expect(status).toBe(200);
    const tools = (JSON.parse(body) as { tools: Array<{ id: string; label: string; ready: boolean; storedIds: string[]; capabilities: Record<string, { state: string }>; models: Array<{ id: string }> }> }).tools;
    const row = tools.find((t) => t.id === 'echo');
    expect(row).toMatchObject({ label: 'Echo', ready: true, storedIds: ['echo-old'] });
    expect(row!.capabilities.automation).toEqual({ state: 'yes' });
    expect(row!.capabilities.fork?.state).toBe('no');
    expect(row!.models.map((m) => m.id)).toEqual(['echo-big', 'echo-small']);
    expect(tools.map((t) => t.id)).toEqual(listAdapters().map((a) => a.id));
  }, 20_000);

  // The real chat socket: `attachAgentChat` on an in-process HTTP server, a loopback client from
  // this very origin, `?tool=echo`. The chat server knows the tool only through the registry: it
  // opens the pane because the adapter has `startChat` (W4 pin P4), spawns the process it names
  // (`chat.mjs`, real), and relays its frames.
  it('2. a chat turn on it gets a `result` frame over the chat WS', async () => {
    process.env.DREAMCONTEXT_DESKTOP = '1';
    addVault('lumen-notes', project, home);
    const server = createServer();
    attachAgentChat(server);
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
    const port = (server.address() as AddressInfo).port;
    const origin = `http://127.0.0.1:${port}`;
    const before = echo.chats.length;
    const frames: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/agent/chat?vault=lumen-notes&sessionId=${randomUUID()}&tool=echo`, { headers: { Origin: origin } });
    try {
      ws.on('message', (d) => { try { frames.push(JSON.parse(String(d)) as Record<string, unknown>); } catch { /* not json */ } });
      await new Promise<void>((ok, no) => {
        ws.once('open', () => ok());
        ws.once('error', (e) => no(e));
        ws.once('unexpected-response', (_q, r) => no(new Error(`socket refused: HTTP ${r.statusCode}`)));
      });
      ws.send(JSON.stringify({ type: 'user', text: 'hello lumen' }));
      let result: Record<string, unknown> | undefined;
      for (const end = Date.now() + 20_000; Date.now() < end && !result;) {
        result = frames.find((f) => f.type === 'result');
        if (!result) await new Promise((r) => setTimeout(r, 100));
      }
      expect(result, `frames: ${JSON.stringify(frames).slice(0, 600)}`).toBeTruthy();
      expect(result!.is_error).not.toBe(true);
      expect(String(result!.result)).toContain('hello lumen');
      const said = frames.filter((f) => f.type === 'assistant')
        .flatMap((f) => ((f.message as { content?: Array<{ type: string; text?: string }> } | undefined)?.content ?? []))
        .filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      expect(said).toContain('Echo: ');
      // The pane went through the adapter's startChat, with core's policy for its spec.
      const opened = echo.chats.slice(before);
      expect(opened).toHaveLength(1);
      expect(opened[0]!.o.policy).toEqual(policyForSpec(opened[0]!.spec));
      expect(opened[0]!.process.args[0]).toBe(ECHO_CHAT_MJS);
    } finally {
      ws.close();
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  }, 30_000);

  it('3. an automation run on it completes through the runner', async () => {
    const NOW = new Date('2026-11-30T09:00:00.000Z');
    const before = echo.seen.length;
    const m = createAutomation(ctx, { slug: 'lumen-digest', title: 'Lumen digest', days: 'daily', at: '09:00', prompt: 'Write the Lumen Notes digest.', tool: 'echo' as never });
    approveAutomation(project, m, NOW, home);
    const spawnImpl = (() => { throw new Error('no Claude spawn for another tool'); }) as never;
    const out = await runAutomation(ctx, 'lumen-digest', { now: () => NOW, home, spawnImpl, notify: () => {}, log: () => {} });
    expect(out.status).toBe('ok');
    const run = echo.seen.slice(before).find((s) => s.req.spec.surface === 'automation');
    expect(run).toBeTruthy();
    expect(out.sessionId).toBe(run!.sessionId);
    automationSession = out.sessionId!;
    expect(automationSession).toMatch(/^echo-/);
  }, 20_000);

  it('4. the auto-sleep runner, called with tool echo, completes', async () => {
    const before = echo.seen.length;
    const res = await runAutoSleep(ctx, { tool: 'echo', notifyImpl: () => {} });
    expect(res).toMatchObject({ started: true, status: 'ok' });
    const run = echo.seen.slice(before).find((s) => s.req.spec.surface === 'sleep');
    expect(run?.req.spec).toMatchObject({ surface: 'sleep', cwd: project, projectRoot: project });
    expect(res.sessionId).toBe(run!.sessionId);
  }, 20_000);

  it('5a. `history read` returns its session, the real command through commander', async () => {
    expect(automationSession).not.toBe('');
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { printed.push(a.map(String).join(' ')); });
    const exit = process.exitCode;
    try {
      process.chdir(project);
      const program = new Command();
      program.exitOverride();
      registerHistoryCommand(program);
      await program.parseAsync(['history', 'read', automationSession], { from: 'user' });
      expect(process.exitCode ?? 0).toBe(0);
    } finally {
      log.mockRestore();
      process.exitCode = exit;
      process.chdir(saved.cwd);
    }
    const out = printed.join('\n');
    expect(out).toContain(`Echo session ${automationSession}, in ${project}`);
    expect(out).toContain('Write the Lumen Notes digest.');
    expect(out).toMatch(/assistant: # Echo/);
  });

  it('5a. `history list` names it with its tool', async () => {
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { printed.push(a.map(String).join(' ')); });
    try {
      process.chdir(project);
      const program = new Command();
      program.exitOverride();
      registerHistoryCommand(program);
      await program.parseAsync(['history', 'list', '--tool', 'echo', '--json'], { from: 'user' });
    } finally {
      log.mockRestore();
      process.chdir(saved.cwd);
    }
    const doc = JSON.parse(printed.join('\n')) as { sessions: Array<{ id: string; tool: string; cwd: string }> };
    expect(doc.sessions.map((s) => [s.id, s.tool])).toContainEqual([automationSession, 'echo']);
    expect(doc.sessions.every((s) => s.cwd === project)).toBe(true);
  });

  it('5b. `super read` returns its session through the neutral reader', () => {
    const tail = neutralChildRead(ctx, automationSession, false, { home });
    expect(tail?.reply).toBe(false);
    expect(tail?.text).toContain('Done: ');
    const reply = neutralChildRead(ctx, automationSession, true, { home });
    expect(reply?.reply).toBe(true);
    expect(reply?.text).toContain('# Echo');
    expect(reply?.text).toContain('Done: ');
    // Another project's reader never sees it (S3).
    const other = join(home, 'projects', 'other-notes', '_dream_context');
    mkdirSync(other, { recursive: true });
    expect(neutralChildRead(other, automationSession, true, { home })).toBeNull();
  });

  it('6. it receives its policy from core and computes none', () => {
    expect(echo.seen.length).toBeGreaterThanOrEqual(2);
    for (const s of echo.seen.filter((x) => x.argv.length)) {
      // The run was handed the spec, never a policy …
      expect(s.argv.join(' ')).not.toMatch(/--permission-mode|--allowedTools|--disallowedTools/);
      expect(s.spec).toEqual(s.req.spec);
      // … and the policy its process ran under is core's for that spec, mapped by the adapter.
      expect(s.policy).toEqual(policyForSpec(s.req.spec));
      expect(s.mode).toEqual((echo.adapter.permissions.map(s.policy!) as { mode: string }).mode);
    }
    const sleep = echo.seen.find((s) => s.req.spec.surface === 'sleep')!;
    expect(sleep.policy!.denied).toEqual(expect.arrayContaining(['network', 'mcp']));
    // The adapter's source makes no policy: no Table A, no derivation, no Claude flag.
    const src = readFileSync(join(ROOT, 'tests', 'fixtures', 'adapters', 'echo', 'index.ts'), 'utf-8');
    expect(src).not.toMatch(/\b(?:baselineOf|policyOf|TABLE_A|shortPolicy|claudeSurfaceArgv|parseSurfacePolicy)\b/);
  });

  it('a capacity reply on it is never an ok run', async () => {
    const capped = createEchoAdapter({ home: () => home, reply: () => 'ECHO NO CAPACITY FOR echo-big.' });
    setTestAdapters([capped.adapter]);
    try {
      const res = await runAutoSleep(ctx, { tool: 'echo', notifyImpl: () => {} });
      expect(res.status).toBe('failed');
      expect(ECHO_CAPACITY_RE.test('ECHO NO CAPACITY FOR echo-big.')).toBe(true);
    } finally {
      setTestAdapters([echo.adapter]);
    }
  }, 20_000);

  it('no file under src/ or dashboard/src knows it', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p); continue; }
        if (!/\.(?:ts|tsx|mts|mjs|js|json)$/.test(n)) continue;
        const s = readFileSync(p, 'utf-8');
        if (/Echo Labs|echo-old|fixtures\/adapters\/echo|createEchoAdapter/.test(s)) hits.push(relative(ROOT, p));
      }
    };
    walk(join(ROOT, 'src'));
    walk(join(ROOT, 'dashboard', 'src'));
    expect(hits).toEqual([]);
  });
});
